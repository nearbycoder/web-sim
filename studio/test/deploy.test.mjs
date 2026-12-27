import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { on, once } from 'node:events'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { WebSocket } from 'ws'
import { deviceWork, listDevices, runAdb, sdk } from '../device/android/adb.mjs'
import { root, work } from '../host/project.mjs'

// WEB_SIM_STUDIO_DEPLOY=1 node --test studio/test/deploy.test.mjs
// Give Studio, ADB and the API 35 emulator a shared, private loopback device.
// Neither an existing ADB server nor physical USB devices are reachable here.
async function isolated(t) {
  await mkdir(work, { recursive: true, mode: 0o700 })
  const scratch = await mkdtemp(join(work, 'deploy-'))
  const jdk = process.env.JAVA_HOME || join(root, '.work/jdk')
  const inputs = [sdk, jdk, process.execPath, ...['node_modules', 'studio', 'scripts', 'runtime', 'package.json',
    '.work/android-avd/WebSim.avd/config.ini'].map(path => join(root, path))]
  try {
    const { stdout } = await promisify(execFile)('/usr/bin/bwrap', [
      '--unshare-all', '--new-session', '--die-with-parent', '--cap-drop', 'ALL',
      '--ro-bind', '/usr', '/usr', '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/lib', '/lib',
      '--symlink', 'usr/lib64', '/lib64', '--proc', '/proc',
      '--ro-bind-try', '/etc/ld.so.cache', '/etc/ld.so.cache', '--ro-bind-try', '/etc/localtime', '/etc/localtime',
      '--ro-bind-try', '/etc/java-21-openjdk', '/etc/java-21-openjdk', '--ro-bind-try', '/etc/hosts', '/etc/hosts',
      '--dev', '/dev', '--dev-bind', '/dev/kvm', '/dev/kvm', '--tmpfs', '/run', '--tmpfs', '/tmp',
      ...inputs.flatMap(path => ['--ro-bind', path, path]), '--bind', scratch, work,
      '--clearenv', '--setenv', 'HOME', '/tmp/home', '--dir', '/tmp/home',
      '--setenv', 'PATH', '/usr/bin:/bin', '--setenv', 'LANG', 'C.UTF-8',
      '--setenv', 'ANDROID_HOME', sdk, '--setenv', 'JAVA_HOME', jdk, '--chdir', root,
      '--setenv', 'WEB_SIM_STUDIO_DEPLOY', '1', '--', process.execPath, fileURLToPath(import.meta.url), '--isolated',
    ], { signal: t.signal, timeout: 290000, killSignal: 'SIGKILL' })
    t.diagnostic(stdout.trim())
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 2 })
  }
}

const port = '5588', serial = 'emulator-' + port
const adb = (...args) => runAdb(['-s', serial, ...args])

async function withEmulator(run) {
  const avd = join(deviceWork, 'avd'), profile = join(avd, 'WebSim.avd')
  await mkdir(profile, { recursive: true })
  await copyFile(join(root, '.work/android-avd/WebSim.avd/config.ini'), join(profile, 'config.ini'))
  await writeFile(join(avd, 'WebSim.ini'), 'avd.ini.encoding=UTF-8\npath=' + profile + '\ntarget=android-35\n')
  assert.equal(await runAdb(['devices']), 'List of devices attached')
  const id = 'studio-' + randomUUID()
  const emulator = spawn(join(sdk, 'emulator', 'emulator'), [
    '@WebSim', '-id', id, '-read-only', '-no-snapshot', '-no-window', '-port', port,
    '-no-audio', '-no-boot-anim', '-no-metrics', '-camera-front', 'none', '-camera-back', 'none', '-gpu', 'swiftshader',
  ], {
    cwd: deviceWork, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ANDROID_AVD_HOME: avd, ANDROID_EMULATOR_HOME: '/tmp/home/.android',
      ANDROID_SDK_ROOT: sdk, TMPDIR: deviceWork, XDG_CACHE_HOME: '/tmp/home' },
  })
  let log = '', exited = false
  const record = chunk => { log = (log + chunk).slice(-3000) }
  emulator.stdout.on('data', record)
  emulator.stderr.on('data', record)
  emulator.on('error', record)
  const finished = new Promise(resolve => emulator.once('close', () => { exited = true; resolve() }))
  const verify = async () => {
    assert.ok(!exited, 'Emulator stopped. ' + log)
    assert.equal((await adb('emu', 'avd', 'id')).split(/\r?\n/)[0], id)
  }
  try {
    const deadline = Date.now() + 165000
    while (!exited && Date.now() < deadline) {
      await delay(750)
      if (!(await listDevices()).some(d => d.id === serial && d.emulator)) continue
      await verify()
      if (await adb('shell', 'getprop', 'sys.boot_completed') !== '1') continue
      if (await adb('shell', 'settings', 'get', 'secure', 'user_setup_complete') !== '1') continue
      await adb('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP')
      await adb('shell', 'wm', 'dismiss-keyguard')
      return await run(verify)
    }
    assert.fail('WebSim emulator failed to boot. ' + log)
  } finally {
    if (!exited) {
      emulator.kill('SIGTERM')
      const timer = setTimeout(() => emulator.kill('SIGKILL'), 10000)
      await finished
      clearTimeout(timer)
    }
  }
}

// Use the rendered accessibility tree so no screen size or tap coordinates
// are baked into this test. Wait out any first-boot lock screen animations.
async function habit(app, status) {
  const tree = '/data/local/tmp/studio-daymark.xml'
  let ui
  for (let i = 0; i < 5; i++) {
    await adb('shell', 'uiautomator', 'dump', tree)
    ui = await adb('shell', 'cat', tree).catch(() => '')
    const row = ui.match(/<node [^>]+>/g)?.find(node => node.includes('package="' + app.id + '"') &&
      node.includes('clickable="true"') && node.includes('content-desc="Drink water, 8 glasses, ' + status + '"'))
    const bounds = row?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
    if (bounds) {
      const [left, top, right, bottom] = bounds.slice(1).map(Number)
      return [String((left + right) >> 1), String((top + bottom) >> 1)]
    }
  }
  assert.fail('Expected the Drink water row to be ' + status + '. ' + ui?.slice(-1200))
}

async function debug(origin, grant, project) {
  const path = 'MainActivity.java', source = project.android[path].split('\n')
  const line = source.findIndex(s => s.trim() === 'int mask = marks[selected];') + 1
  const stepLine = source.findIndex(s => s.trim() === 'if (sender == reset) {') + 1
  assert.ok(line > 0 && stepLine > line, 'Expected executable lines in Daymark.onClick')
  const tap = await habit(project.app, 'incomplete')
  const socket = new WebSocket(origin.replace('http:', 'ws:') + '/studio/debug', { origin, handshakeTimeout: 10000 })
  const send = (action, data) => socket.send(JSON.stringify({ action, ...data }))
  const events = on(socket, 'message', { close: ['close'], signal: AbortSignal.timeout(60000) })
  async function next(type) {
    for (;;) {
      const { value, done } = await events.next()
      assert.ok(!done, 'Debugger disconnected while waiting for ' + type)
      const event = JSON.parse(value[0].toString())
      if (event.type === 'log') continue
      assert.equal(event.type, type, event.message)
      return event
    }
  }
  try {
    await once(socket, 'open')
    send('attach', { grant, breakpoints: [{ path, line }] })
    await next('ready')
    assert.equal(await adb('forward', '--list'), '')
    await adb('shell', 'input', 'tap', ...tap)
    const hit = await next('paused')
    assert.deepEqual([hit.path, hit.line, hit.thread], [path, line, 'main'])
    assert.match(hit.stack[0], /MainActivity\.onClick/)
    assert.ok(hit.threads.includes('main'))
    assert.match(hit.locals.sender, /^android\.widget\.LinearLayout@/)
    send('step')
    await next('running')
    const step = await next('paused')
    assert.deepEqual([step.path, step.line, step.thread], [path, stepLine, 'main'])
    assert.equal(step.locals.mask, '0')
    send('resume')
    await next('running')
    await habit(project.app, 'complete')
    send('stop')
    await next('end')
    assert.equal(await adb('forward', '--list'), '')
    const prefs = await adb('shell', 'run-as', project.app.id, 'cat', 'shared_prefs/daymark.xml')
    assert.match(prefs, /<int name="day-\d+" value="1"/)
    console.log('Daymark installed on ' + serial + ', paused in ' + path + ' at line ' + line +
      ', stepped to ' + stepLine + ' with mask=0, resumed and saved Drink water as complete.')
  } finally {
    await events.return()
    socket.terminate()
  }
}

async function deploy() {
  assert.deepEqual(Object.keys(networkInterfaces()), ['lo'])
  assert.equal(existsSync('/dev/bus/usb'), false)
  const { startStudio } = await import('../server.mjs')
  const host = await startStudio({ port: 0, assets: new Map(), agent: false })
  const origin = 'http://127.0.0.1:' + host.port
  async function request(path, data, status = 200) {
    const response = await fetch(origin + '/studio/' + path, {
      redirect: 'error', method: data ? 'POST' : 'GET',
      headers: data && { origin, 'x-studio-action': '1', 'content-type': 'application/json' },
      body: JSON.stringify(data),
    })
    const result = await response.json()
    assert.equal(response.status, status, result.diagnostics || result.error || path)
    return result
  }
  try {
    const project = await request('template/daymark')
    const build = await request('build', { project, platform: 'android' })
    assert.equal(build.format, 'apk')
    assert.deepEqual(build.app, project.app)
    await withEmulator(async verify => {
      const { android } = await request('devices', {})
      assert.deepEqual(android.devices.map(d => [d.id, d.emulator]), [[serial, true]], android.detail)
      const target = { id: build.id, device: serial }
      await request('install', target, 403)
      await verify()
      const { grant, detail } = await request('install', { ...target, confirm: true })
      assert.ok(detail.includes(serial))
      assert.match(grant, /^[a-f0-9]{48}$/)
      await debug(origin, grant, project)
    })
  } finally {
    await host.close()
  }
}

const enabled = process.env.WEB_SIM_STUDIO_DEPLOY === '1'
if (enabled && process.argv[2] === '--isolated') await deploy()
else test('Studio builds, installs and debugs Daymark over HTTP and WebSocket on a disposable Android emulator',
  { skip: !enabled, timeout: 310000 }, isolated)
