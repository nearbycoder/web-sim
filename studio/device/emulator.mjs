// Start a fresh SDK virtual device. Only the process we spawned is ever
// signalled. An ADB serial can be reused by an entirely different process.
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, mkdir, mkdtemp, open, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { deviceWork, readDevices, runAdb, sdk } from './android/adb.mjs'

const defaultProfile = fileURLToPath(new URL('../../.work/android-avd/WebSim.avd/config.ini', import.meta.url))
const reserved = new Set()
const exec = promisify(execFile)
const tell = 'Create a WebSim AVD at .work/android-avd/WebSim.avd/config.ini or set STUDIO_AVD_PROFILE to its config.ini.'

async function readProfile(file, root) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch(() => { throw new Error(tell) })
  let text
  try {
    const info = await handle.stat()
    if (!info.isFile() || !info.size || info.size > 65536) throw new Error('Expected a regular WebSim AVD config.ini up to 64 KiB.')
    const buffer = Buffer.alloc(info.size)
    const { bytesRead } = await handle.read(buffer)
    if (bytesRead !== info.size || buffer.includes(0)) throw new Error('Invalid WebSim AVD configuration.')
    text = new TextDecoder('utf8', { fatal: true }).decode(buffer)
  } finally { await handle.close() }

  // Never copy a disk path, SD card, kernel override, snapshot or arbitrary
  // launch setting from the original AVD. Retain its display and CPU profile.
  const values = new Map()
  for (const line of text.split(/\r?\n/)) {
    const index = line.indexOf('=')
    if (index < 1) continue
    const key = line.slice(0, index).trim()
    if (key === 'image.sysdir.1' && values.has(key)) throw new Error('Ambiguous Android system image path.')
    values.set(key, line.slice(index + 1).trim())
  }
  const image = values.get('image.sysdir.1') ?? ''
  const match = /^system-images\/(android-\d+(?:\.\d+)?)\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+)\/?$/.exec(image)
  if (!match) throw new Error('Expected image.sysdir.1=system-images/android-<API>/<tag>/<ABI>/ in the WebSim AVD.')
  const [, target, tag, abi] = match
  const canonical = await realpath(root).catch(() => { throw new Error('Install the Android SDK and set ANDROID_HOME.') })
  const path = join(canonical, image, 'system.img')
  if (await realpath(path).catch(() => '') !== path || !(await stat(path)).isFile())
    throw new Error('Install the Android SDK system image ' + [target, tag, abi].join(' / ') + ' in the configured SDK.')
  const config = [
    'avd.ini.encoding=UTF-8', 'avd.name=WebSim', 'image.sysdir.1=' + image, 'target=' + target,
    'tag.id=' + tag, 'abi.type=' + abi, 'hw.cpu.arch=' + (abi === 'arm64-v8a' ? 'arm64' : abi),
    'hw.audioInput=no', 'hw.audioOutput=no', 'hw.camera.front=none', 'hw.camera.back=none',
    'hw.sdCard=no', 'hw.keyboard=yes', 'showDeviceFrame=no', 'fastboot.forceColdBoot=yes',
  ]
  for (const key of ['hw.cpu.ncore', 'hw.ramSize', 'hw.lcd.density', 'hw.lcd.width', 'hw.lcd.height', 'hw.lcd.depth', 'vm.heapSize']) {
    const value = values.get(key)
    if (/^\d{1,5}[MG]?$/.test(value)) config.push(key + '=' + value)
  }
  return { target, config: config.join('\n') + '\n' }
}

function listen(port) {
  return new Promise((resolve, reject) => {
    const server = createServer(socket => socket.destroy())
    server.once('error', reject)
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => resolve(server))
  })
}

// The emulator binds a console plus the adjacent ADB port. Reserve both
// while probing and keep the in-process reservation through final teardown.
async function claimPort(transports) {
  for (let port = 5584; port >= 5554; port -= 2) {
    if (reserved.has(port) || transports.has('emulator-' + port)) continue
    reserved.add(port)
    let consolePort, adbPort
    try {
      consolePort = await listen(port)
      adbPort = await listen(port + 1)
      return port
    } catch (error) {
      reserved.delete(port)
      if (error.code !== 'EADDRINUSE') throw error
    } finally {
      consolePort?.close()
      adbPort?.close()
    }
  }
  throw new Error('No free Android emulator port pair between 5554 and 5585.')
}

// The emulator console authenticates the adb *client* with a token under
// HOME. Use the disposable home for this command only. The ordinary ADB
// daemon and other clients continue to use their original environment.
async function consoleIdentity(root, home, id, signal) {
  try {
    const { stdout } = await exec(join(root, 'platform-tools', 'adb'), ['-s', id, 'emu', 'avd', 'id'], {
      timeout: 5000, signal, maxBuffer: 65536, env: { ...process.env, HOME: home },
    })
    return stdout.trim()
  } catch (cause) {
    signal.throwIfAborted()
    throw new Error('ADB could not verify the Studio emulator identity. Restart the disposable emulator.', { cause })
  }
}

export async function startEmulator({ signal, onExit } = {}, {
  root = sdk, work = deviceWork, profile = process.env.STUDIO_AVD_PROFILE || defaultProfile,
  launch = spawn, adb = runAdb, identify = consoleIdentity,
} = {}) {
  signal?.throwIfAborted()
  if (process.platform !== 'linux') throw new Error('The disposable Android emulator requires Linux.')
  const binary = join(root, 'emulator', 'emulator')
  const { target, config } = await readProfile(resolve(profile), root)
  await access(binary, constants.X_OK).catch(() => { throw new Error('Install the Android SDK Emulator and set ANDROID_HOME.') })
  await mkdir(work, { recursive: true, mode: 0o700 })
  const transports = await adb(['devices'], signal)
  const busy = new Set(transports.split(/\r?\n/).map(line => line.split(/\s+/)[0]))
  const port = await claimPort(busy)
  const id = 'emulator-' + port
  const identity = 'studio-' + randomUUID()
  const stopped = new AbortController()
  const finished = Promise.withResolvers()
  let dir, child, closing, timeout, ready = false, exited = false, log = ''
  const record = chunk => { log = (log + chunk).slice(-2048) }
  const kill = () => { if (child && !exited) child.kill('SIGKILL') }
  const close = () => closing ??= (async () => {
    stopped.abort(new Error('Studio emulator closed.'))
    try {
      if (child && !exited) {
        child.kill('SIGTERM')
        const force = setTimeout(kill, 10000)
        try { await finished.promise } finally { clearTimeout(force) }
      }
      if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 })
    } finally {
      process.off('exit', kill)
      reserved.delete(port)
    }
  })()
  const run = (args, abort) => adb(['-s', id, ...args], abort, 5000)
  async function verify(abort) {
    abort.throwIfAborted()
    const actual = await identify(root, join(dir, 'home'), id, abort)
    abort.throwIfAborted()
    if (actual.split(/\r?\n/)[0] !== identity)
      throw new Error('The emulator serial belongs to another device. Start a new Studio emulator.')
  }

  try {
    dir = await mkdtemp(join(work, 'emulator-'))
    const home = join(dir, 'home'), avd = join(dir, 'avd'), folder = join(avd, 'WebSim.avd')
    const user = join(home, '.android')
    await mkdir(user, { recursive: true, mode: 0o700 })
    await mkdir(folder, { recursive: true, mode: 0o700 })
    const write = (name, contents) => writeFile(name, contents, { flag: 'wx', mode: 0o600 })
    await write(join(folder, 'config.ini'), config)
    await write(join(avd, 'WebSim.ini'), 'avd.ini.encoding=UTF-8\npath=' + folder + '\ntarget=' + target + '\n')
    signal?.throwIfAborted()
    child = launch(binary, [
      '@WebSim', '-id', identity, '-port', String(port), '-read-only', '-no-snapshot', '-no-window',
      '-no-audio', '-no-boot-anim', '-no-metrics', '-camera-front', 'none', '-camera-back', 'none',
      '-gpu', 'swiftshader',
    ], {
      cwd: dir, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ANDROID_HOME: root, ANDROID_SDK_ROOT: root, ANDROID_AVD_HOME: avd,
        ANDROID_EMULATOR_HOME: user, ANDROID_USER_HOME: user, HOME: home, TMPDIR: dir, XDG_CACHE_HOME: home },
    })
    process.once('exit', kill)
    child.stdout.on('data', record)
    child.stderr.on('data', record)
    child.on('error', record)
    child.once('close', () => {
      exited = true
      finished.resolve()
      const error = new Error('The Studio emulator stopped. Check the Android SDK image and KVM access. ' + log.trim())
      stopped.abort(error)
      if (ready && !closing) void close().finally(() => onExit?.(error)).catch(() => {})
    })
    timeout = AbortSignal.timeout(165000)
    const boot = AbortSignal.any([stopped.signal, timeout, ...(signal ? [signal] : [])])
    for (;;) {
      boot.throwIfAborted()
      const list = await adb(['devices'], boot)
      if (!readDevices(list).some(device => device.id === id)) {
        await delay(750, undefined, { signal: boot })
        continue
      }
      await verify(boot)
      if (await run(['shell', 'getprop', 'sys.boot_completed'], boot) === '1' &&
          await run(['shell', 'settings', 'get', 'secure', 'user_setup_complete'], boot) === '1') break
      await delay(750, undefined, { signal: boot })
    }
    await verify(boot)
    await run(['shell', 'input', 'keyevent', 'KEYCODE_WAKEUP'], boot)
    await verify(boot)
    await run(['shell', 'wm', 'dismiss-keyguard'], boot)
    await verify(boot)
    boot.throwIfAborted()
    ready = true
    return { id, name: 'WebSim · Android ' + target.slice(8), close, check: () => verify(stopped.signal) }
  } catch (error) {
    const reason = stopped.signal.reason ?? error
    await close()
    signal?.throwIfAborted()
    if (timeout?.aborted) throw new Error('Studio emulator did not finish booting in 165 seconds. Check KVM and the AVD profile.')
    throw reason
  }
}
