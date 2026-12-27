import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { networkInterfaces, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { runAdb, deviceWork, sdk } from '../device/android/adb.mjs'
import { startEmulator } from '../device/emulator.mjs'

const image = 'system-images/android-35/google_apis/x86_64/'
const source = [
  'image.sysdir.1=' + image, 'hw.lcd.width=720', 'hw.lcd.height=1600', 'hw.audioInput=yes',
  'hw.camera.front=webcam0', 'disk.dataPartition.path=/original/userdata', 'kernel.path=/original/kernel',
  'sdcard.path=/original/sdcard', 'snapshot.present=yes',
].join('\n')

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'studio-emulator-test-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'sdk'), work = join(base, 'sessions'), profile = join(base, 'config.ini')
  await mkdir(join(root, image), { recursive: true })
  await writeFile(join(root, image, 'system.img'), 'image')
  await mkdir(join(root, 'emulator'))
  await writeFile(join(root, 'emulator', 'emulator'), '', { mode: 0o700 })
  await writeFile(profile, source)
  const children = [], commands = []
  const host = {
    root, work, profile,
    launch(binary, args, { env, cwd }) {
      const arg = name => args[args.indexOf(name) + 1]
      const child = Object.assign(new EventEmitter(), {
        args, env, cwd, id: 'emulator-' + arg('-port'), identity: arg('-id'),
        stdout: new EventEmitter(), stderr: new EventEmitter(), signals: [],
        kill(signal) {
          child.signals.push(signal)
          queueMicrotask(() => child.emit('close'))
        },
      })
      children.push(child)
      return child
    },
    async adb(args) {
      commands.push(args)
      if (args[0] === 'devices') return ['List of devices attached', 'emulator-5584 offline',
        ...children.map(c => c.id + '\tdevice')].join('\n')
      assert.equal(args[0], '-s')
      assert.ok(children.some(c => c.id === args[1]))
      assert.equal(args[2], 'shell')
      return '1'
    },
    async identify(sdkDir, home, id) {
      const child = children.find(c => c.cwd === join(home, '..'))
      assert.equal(root, sdkDir)
      assert.equal(id, child.id)
      return child.identity + '\r\nOK'
    },
  }
  function start(options) { return startEmulator(options, host) }
  return { host, start, children, commands }
}

if (process.argv.includes('--isolated-emulator')) {
  // All devices and the ADB daemon in this namespace disappear on exit.
  assert.equal(process.env.ANDROID_ADB_SERVER_PORT, '5097')
  assert.ok(Object.values(networkInterfaces()).flat().every(n => n.internal))
  assert.equal(await runAdb(['devices']), 'List of devices attached')
  const session = await startEmulator({ signal: AbortSignal.timeout(170000) })
  try {
    await session.check()
    const level = await runAdb(['-s', session.id, 'shell', 'getprop', 'ro.build.version.sdk'])
    assert.equal(session.name, 'WebSim · Android ' + level)
    console.log(session.name, session.id, 'verified on isolated ADB port 5097')
  } finally { await Promise.all([session.close(), session.close()]) }
  await assert.rejects(session.check(), /closed/)
  assert.deepEqual(await readdir(deviceWork), [])
} else if (process.platform === 'linux') {
  test('simultaneous sessions get different free ports, identities and private storage', async t => {
    const { host, start, children } = await fixture(t)
    const [a, b] = await Promise.all([start(), start()])
    t.after(() => Promise.all([a.close(), b.close()]))
    assert.notEqual(a.id, b.id)
    assert.notEqual(children[0].identity, children[1].identity)
    assert.notEqual(children[0].cwd, children[1].cwd)
    for (const child of children) {
      const port = Number(child.id.slice('emulator-'.length))
      assert.ok(port >= 5554 && port < 5584 && !(port % 2))
      for (const flag of ['-read-only', '-no-snapshot', '-no-window', '-no-metrics', '-no-audio'])
        assert.ok(child.args.includes(flag))
      for (const flag of ['-camera-front', '-camera-back'])
        assert.equal(child.args[child.args.indexOf(flag) + 1], 'none')
      assert.equal((await stat(child.cwd)).mode & 0o777, 0o700)
      const config = await readFile(join(child.env.ANDROID_AVD_HOME, 'WebSim.avd/config.ini'), 'utf8')
      assert.match(config, /hw.lcd.width=720/)
      assert.match(config, /hw.audioInput=no/)
      assert.doesNotMatch(config, /original|snapshot.present|webcam/)
    }
    await a.check()
    await Promise.all([a.close(), a.close()])
    await assert.rejects(a.check(), /closed/)
    await b.check()
    await b.close()
    assert.deepEqual(children.map(c => c.signals), [['SIGTERM'], ['SIGTERM']])
    assert.deepEqual(await readdir(host.work), [])
    assert.equal(await readFile(host.profile, 'utf8'), source)
  })

  test('rejects missing, redirected or ambiguous Android system images before launching', async t => {
    const { host, start, children, commands } = await fixture(t)
    for (const imagePath of ['/etc/', '../sdk/', 'system-images/android-35/../x86_64/', image + '\nimage.sysdir.1=' + image]) {
      await writeFile(host.profile, 'image.sysdir.1=' + imagePath)
      await assert.rejects(start(), /image/)
    }
    await writeFile(host.profile, source)
    const file = join(host.root, image, 'system.img')
    await rm(file)
    await assert.rejects(start(), /Install the Android SDK system image/)
    await symlink(host.profile, file)
    await assert.rejects(start(), /Install the Android SDK system image/)
    await rm(host.profile)
    await assert.rejects(start(), /STUDIO_AVD_PROFILE/)
    assert.deepEqual([children, commands], [[], []])
  })

  test('a serial reused by another device cannot receive boot commands or cleanup', async t => {
    const { host, start, children, commands } = await fixture(t)
    host.identify = async () => 'outside'
    await assert.rejects(start(), /another device/)
    assert.ok(commands.every(([cmd]) => cmd === 'devices'))
    assert.deepEqual(children[0].signals, ['SIGTERM'])
    assert.deepEqual(await readdir(host.work), [])
  })

  test('all occupied emulator slots fail before creating a new AVD or addressing any serial', async t => {
    const { host, start, children } = await fixture(t)
    host.adb = async args => {
      assert.deepEqual(args, ['devices'])
      return Array.from({ length: 16 }, (_, i) => 'emulator-' + (5554 + 2 * i) + '\toffline').join('\n')
    }
    await assert.rejects(start(), /No free Android emulator port/)
    assert.equal(children.length, 0)
    assert.deepEqual(await readdir(host.work), [])
  })

  test('a failing emulator reports diagnostics during boot and cleans up without signalling another process', async t => {
    const { host, start, children } = await fixture(t)
    const original = host.adb
    host.adb = async args => {
      if (!children.length) return original(args)
      children[0].stderr.emit('data', 'KVM unavailable')
      children[0].emit('close')
      return 'List of devices attached'
    }
    await assert.rejects(start(), /KVM unavailable/)
    assert.deepEqual(children[0].signals, [])
    assert.deepEqual(await readdir(host.work), [])
  })

  test('cancelling startup terminates only the child and removes its temporary AVD', async t => {
    const { host, start, children } = await fixture(t)
    const controller = new AbortController()
    host.identify = async () => { controller.abort(); return children[0].identity }
    await assert.rejects(start({ signal: controller.signal }), { name: 'AbortError' })
    assert.deepEqual(children[0].signals, ['SIGTERM'])
    assert.deepEqual(await readdir(host.work), [])
  })

  test('unexpected exits report a useful reason and invalidate the leased serial', async t => {
    const { host, start, children } = await fixture(t)
    const gone = Promise.withResolvers()
    const session = await start({ onExit: gone.resolve })
    children[0].identity = 'outside'
    await assert.rejects(session.check(), /another device/)
    children[0].stderr.emit('data', 'KVM stopped')
    children[0].emit('close')
    assert.match((await gone.promise).message, /KVM stopped/)
    await assert.rejects(session.check(), /KVM stopped/)
    assert.deepEqual(children[0].signals, [])
    assert.deepEqual(await readdir(host.work), [])
  })

  // WEB_SIM_STUDIO_EMULATOR=1 node --test studio/test/emulator.test.mjs
  test('boot and close a disposable SDK emulator with an isolated loopback ADB daemon', {
    skip: process.env.WEB_SIM_STUDIO_EMULATOR !== '1', timeout: 210000,
  }, async t => {
    const file = fileURLToPath(import.meta.url)
    const studio = fileURLToPath(new URL('../', import.meta.url))
    const config = process.env.STUDIO_AVD_PROFILE ? resolve(process.env.STUDIO_AVD_PROFILE)
      : fileURLToPath(new URL('../../.work/android-avd/WebSim.avd/config.ini', import.meta.url))
    const bind = [studio, sdk, config, process.execPath].flatMap(path => ['--ro-bind', path, path])
    const { stdout } = await promisify(execFile)('/usr/bin/bwrap', [
      '--die-with-parent', '--unshare-all', '--ro-bind', '/usr', '/usr',
      '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64',
      '--ro-bind-try', '/etc/ld.so.cache', '/etc/ld.so.cache', '--ro-bind-try', '/etc/hosts', '/etc/hosts',
      '--proc', '/proc', '--dev', '/dev', '--dev-bind', '/dev/kvm', '/dev/kvm', '--tmpfs', '/tmp',
      '--dir', '/tmp/home', ...bind, '--dir', deviceWork, '--chdir', studio,
      '--clearenv', '--setenv', 'PATH', '/usr/bin:/bin', '--setenv', 'LANG', 'C.UTF-8',
      '--setenv', 'HOME', '/tmp/home', '--setenv', 'ANDROID_HOME', sdk, '--setenv', 'ANDROID_ADB_SERVER_PORT', '5097',
      '--setenv', 'STUDIO_AVD_PROFILE', config,
      '--', process.execPath, file, '--isolated-emulator',
    ], { signal: t.signal, timeout: 200000 })
    t.diagnostic(stdout.trim())
  })
}
