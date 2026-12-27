import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { androidDevices, debugAndroid, deployAndroid } from '../device/android.mjs'
import {
  checkBadging, deviceWork, installFailure, readDevices, runAdb, sdk,
} from '../device/android/adb.mjs'
import { breakpointArgs } from '../device/android/debugger.mjs'

const app = { id: 'dev.websim.deviceprobe', name: 'Studio Device Probe' }
const serial = 'emulator-5682'

test('ADB discovery only offers authorized, online, unambiguous USB devices and emulators', () => {
  const listing = [
    '* daemon started successfully',
    'List of devices attached',
    'ABC123    device usb:1-4 product:shiba model:Pixel_8_Pro device:shiba transport_id:2',
    'emulator-5682\tdevice product:sdk model:Studio_Test transport_id:3',
    'ABC_unknown    device',
    'waiting   unauthorized usb:1-1',
    'offline123 offline',
    'boot  recovery',
    '????????  no permissions',
    '10.0.0.2:5555   device',
    'adb-wifi_1._adb-tls-connect._tcp.  device',
    'duplicate device transport_id:4',
    'duplicate device transport_id:5',
    '-s    device',
    '',
  ].join('\r\n')
  assert.deepEqual(readDevices(listing), [
    { id: 'ABC123', name: 'Pixel 8 Pro', emulator: false },
    { id: serial, name: 'Studio Test', emulator: true },
    { id: 'ABC_unknown', name: 'ABC_unknown', emulator: false },
  ])
  assert.deepEqual(readDevices('List of devices attached\n\n'), [])
})

test('aapt2 metadata must identify the selected debuggable APK and a safe launcher component', () => {
  const badge = [
    "package: name='dev.websim.deviceprobe' versionCode='1'",
    "application: label='Probe' icon=''",
    'application-debuggable',
    "launchable-activity: name='dev.websim.deviceprobe.MainActivity' label=''",
  ].join('\n')
  assert.equal(checkBadging(badge, app.id), app.id + '/' + app.id + '.MainActivity')
  assert.equal(checkBadging(badge.replace('MainActivity', 'Outer$Inner'), app.id),
    app.id + '/' + app.id + '.Outer\\$Inner')
  assert.throws(() => checkBadging(badge, 'dev.websim.other'), /package does not match/)
  assert.throws(() => checkBadging(badge.replace('application-debuggable', ''), app.id), /debuggable/)
  for (const bad of [';echo', 'bad/Activity', 'bad name', '$(cmd)', 'A|B', 'A&', 'bad\nname'])
    assert.throws(() => checkBadging(badge.replace('MainActivity', bad), app.id), /launcher activity/)
  assert.match(installFailure('Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE]').message, /signing key.*data/)
  assert.match(installFailure('INSTALL_FAILED_VERSION_DOWNGRADE').message, /version code/)
})

test('deployment and debugging reject invalid targets and pre-cancelled jobs before invoking any tool', async () => {
  const options = { app, device: serial, bytes: new Uint8Array([1]), onEvent: () => {} }
  for (const invoke of [deployAndroid, debugAndroid]) {
    for (const device of [undefined, null, {}, '', '-d', 'ABC;id', 'a b', 'emulator-5682\n', 'localhost:5555'])
      await assert.rejects(invoke({ ...options, device }), /Choose a connected/)
    for (const id of ['a', 'dev..app', 'dev.1', 'dev.bad;id', 'dev.app/Tester', 'dev.$(id)', 'dev.app\n'])
      await assert.rejects(invoke({ ...options, app: { ...app, id } }), /application ID/)
    await assert.rejects(invoke({ ...options, signal: AbortSignal.abort() }), { name: 'AbortError' })
  }
  await assert.rejects(deployAndroid({ ...options, bytes: new Uint8Array() }), /Build an Android APK/)
  await assert.rejects(debugAndroid({ ...options, onEvent: undefined }), /event handler/)
})

test('breakpoint arguments preserve file and line, deduplicate hits and reject malformed source locations', () => {
  const first = { path: 'MainActivity.java', line: 10 }
  const second = { path: 'dev/websim/MainActivity.java', line: 10 }
  assert.deepEqual(breakpointArgs([first, second, first, { ...first, line: 20 }]),
    [first.path, '10', second.path, '10', first.path, '20'])
  for (const path of ['../X.java', '/X.java', 'X\\Y.java', 'A;id.java', '@file.java', '-arg.java', 'X.xml', undefined])
    assert.throws(() => breakpointArgs([{ ...first, path }]), /source path/)
  for (const line of [0, -1, '1', 1.5, NaN, Infinity, 2 ** 31])
    assert.throws(() => breakpointArgs([{ ...first, line }]), /line number/)
  assert.throws(() => breakpointArgs(Array(257).fill(first)), /256/)
})

// Opt in with WEB_SIM_STUDIO_ANDROID_EMULATOR=1. Only copy the AVD hardware
// profile. The emulator creates fresh storage inside the test's own directory.
async function startEmulator(dir, signal) {
  const id = 'studio-' + randomUUID()
  const avd = join(dir, 'avd'), home = join(dir, 'home')
  await mkdir(join(avd, 'WebSim.avd'), { recursive: true })
  await mkdir(home)
  await copyFile(new URL('../../.work/android-avd/WebSim.avd/config.ini', import.meta.url),
    join(avd, 'WebSim.avd', 'config.ini'))
  await writeFile(join(avd, 'WebSim.ini'), 'avd.ini.encoding=UTF-8\npath=' + join(avd, 'WebSim.avd') + '\ntarget=android-35\n')
  assert.doesNotMatch(await runAdb(['devices'], signal), /^emulator-5682\s/m, 'Test emulator port already occupied')
  const emulator = spawn(join(sdk, 'emulator', 'emulator'), [
    '@WebSim', '-id', id, '-read-only', '-no-snapshot', '-no-window', '-port', '5682',
    '-no-audio', '-no-boot-anim', '-no-metrics', '-camera-front', 'none', '-camera-back', 'none', '-gpu', 'swiftshader',
  ], {
    cwd: dir, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ANDROID_AVD_HOME: avd, ANDROID_EMULATOR_HOME: home, ANDROID_HOME: sdk,
      ANDROID_SDK_ROOT: sdk, TMPDIR: dir, XDG_CACHE_HOME: home },
  })
  let log = '', exited = false
  const data = chunk => { log = (log + chunk).slice(-2048) }
  emulator.stdout.on('data', data)
  emulator.stderr.on('data', data)
  emulator.on('error', data)
  const finished = new Promise(resolve => emulator.once('close', () => { exited = true; resolve() }))
  const stop = async () => {
    if (exited) return
    // Kill only the child we launched, never whichever device now has this serial.
    emulator.kill('SIGTERM')
    const timer = setTimeout(() => emulator.kill('SIGKILL'), 10000)
    await finished
    clearTimeout(timer)
  }
  const adb = (...args) => runAdb(['-s', serial, ...args], signal)
  try {
    const deadline = Date.now() + 150000
    while (Date.now() < deadline && !exited) {
      await delay(750, undefined, { signal })
      if (!(await androidDevices()).some(d => d.id === serial && d.emulator)) continue
      assert.equal((await adb('emu', 'avd', 'id')).split(/\r?\n/)[0], id, 'Unexpected emulator identity')
      if (await adb('shell', 'getprop', 'sys.boot_completed') !== '1') continue
      if (await adb('shell', 'settings', 'get', 'secure', 'user_setup_complete') !== '1') continue
      await adb('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP')
      await adb('shell', 'wm', 'dismiss-keyguard')
      return { adb, stop }
    }
    assert.fail('WebSim test emulator failed to boot.\n' + log)
  } catch (error) {
    await stop()
    throw error
  }
}

const main = 'MainActivity.java'
const helper = 'dev/websim/deviceprobe/Counter.java'
const files = {
  'AndroidManifest.xml': '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="dev.websim.deviceprobe">' +
    '<application android:theme="@android:style/Theme.Material.Light.NoActionBar">' +
    '<activity android:name=".MainActivity" android:exported="true"><intent-filter>' +
    '<action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/>' +
    '</intent-filter></activity></application></manifest>',
  [main]: [
    'package dev.websim.deviceprobe;',
    'import android.app.Activity;',
    'import android.os.Bundle;',
    'import android.view.View;',
    'import android.widget.TextView;',
    'import android.content.SharedPreferences;',
    'public final class MainActivity extends Activity {',
    '    @Override public void onCreate(Bundle state) {',
    '        super.onCreate(state);',
    '        TextView label = new TextView(this);',
    '        label.setText("Tap \\"here\\"\\n☀");',
    '        label.setOnClickListener(new View.OnClickListener() {',
    '            public void onClick(View sender) {',
    '                String text = label.getText().toString();',
    '                SharedPreferences prefs = getSharedPreferences("test", MODE_PRIVATE);',
    '                int before = prefs.getInt("count", 0);',
    '                int next = before + 1;',
    '                String title = Counter.title(text, next);',
    '                prefs.edit().putInt("count", next).commit();',
    '                label.setText(title);',
    '            }',
    '        });',
    '        setContentView(label);',
    '    }',
    '}',
  ].join('\n'),
  [helper]: [
    'package dev.websim.deviceprobe;',
    'final class Counter {',
    '    static String title(String text, int count) {',
    '        return text + " " + count;',
    '    }',
    '}',
  ].join('\n'),
}

function lineOf(path, pattern) {
  const index = files[path].split('\n').findIndex(line => line.includes(pattern))
  assert.notEqual(index, -1)
  return { path, line: index + 1 }
}

async function tapProbe(adb) {
  // On a fresh boot, ActivityManager may finish am start while the lock
  // screen is still animating out. Wait for the actual target to be visible.
  const tree = '/data/local/tmp/studio-device-probe.xml'
  let ui
  for (let n = 0; n < 5; n++) {
    await adb('shell', 'uiautomator', 'dump', tree)
    ui = await adb('shell', 'cat', tree)
    const view = ui.match(/<node [^>]+>/g)?.find(node =>
      node.includes('package="' + app.id + '"') && node.includes('clickable="true"') && node.includes('class="android.widget.TextView"'))
    const bounds = view?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
    if (bounds) {
      const [left, top, right, bottom] = bounds.slice(1).map(Number)
      return adb('shell', 'input', 'tap', String((left + right) >> 1), String((top + bottom) >> 1))
    }
  }
  assert.fail('The probe app was not visible on the test emulator. ' + ui?.slice(-1200))
}

test('isolated Android emulator deploys, hits real tap breakpoints, steps, detaches and keeps app data', {
  skip: process.env.WEB_SIM_STUDIO_ANDROID_EMULATOR !== '1', timeout: 240000,
}, async t => {
  const { buildAndroid } = await import('../build/android.mjs')
  const { isolatedRunner } = await import('../build/runner.mjs')
  await mkdir(deviceWork, { recursive: true, mode: 0o700 })
  const dir = await mkdtemp(join(deviceWork, 'emulator-'))
  const build = join(dir, 'build')
  let emulator, session
  try {
    await mkdir(build)
    const { bytes } = await buildAndroid({ dir: build, files, app, run: isolatedRunner(build), signal: t.signal })
    emulator = await startEmulator(dir, t.signal)
    const { adb } = emulator
    const options = { device: serial, app, signal: t.signal }
    const tap = () => tapProbe(adb)
    const forwards = async () => (await adb('forward', '--list')).split('\n').filter(line => line.startsWith(serial + ' '))
    const breakpoint = lineOf(main, 'int next =')
    const other = lineOf(helper, 'return text')
    const events = new EventEmitter()
    const history = []
    const onEvent = event => {
      history.push([event.type, event.message, event.path, event.line])
      events.emit(event.type, event)
    }
    const expect = async (type, act) => {
      const signal = AbortSignal.any([t.signal, AbortSignal.timeout(30000)])
      try {
        const [[event]] = await Promise.all([once(events, type, { signal }), act()])
        return event
      } catch (error) {
        const focus = (await adb('shell', 'dumpsys', 'window').catch(() => '')).match(/mCurrentFocus=.*$/m)?.[0]
        throw new Error('Waiting for ' + type + ', ' + focus + '. Previous events: ' + JSON.stringify(history), { cause: error })
      }
    }
    const savedCount = async count => {
      for (let tries = 0; tries < 20; tries++) {
        const prefs = await adb('shell', 'run-as', app.id, 'cat', 'shared_prefs/test.xml').catch(() => '')
        if (prefs.includes('name="count" value="' + count + '"')) return
        await delay(100)
      }
      assert.fail('Expected saved count ' + count + ' after detaching')
    }

    await assert.rejects(deployAndroid({ ...options, app: { ...app, id: 'dev.websim.other' }, bytes }), /package does not match/)
    await assert.rejects(debugAndroid({ ...options, onEvent }), /Open dev\.websim\.deviceprobe/)
    assert.match((await deployAndroid({ ...options, bytes })).detail, /emulator-5682/)
    await expect('ready', async () => {
      session = await debugAndroid({ ...options, breakpoints: [breakpoint, other], onEvent })
    })
    await assert.rejects(session.command('resume\nstop'), /Unknown Android debugger command/)
    assert.deepEqual(await forwards(), [])
    const hit = await expect('paused', tap)
    assert.deepEqual([hit.path, hit.line], [main, breakpoint.line])
    assert.match(hit.stack[0], /MainActivity\$1\.onClick/)
    assert.equal(hit.thread, 'main')
    assert.ok(hit.threads.includes('main'))
    assert.equal(hit.locals.before, '0')
    assert.equal(JSON.parse(hit.locals.text), 'Tap "here"\n☀')
    const step = await expect('paused', () => session.command('step'))
    assert.deepEqual([step.path, step.line], [main, breakpoint.line + 1])
    assert.equal(step.locals.next, '1')
    const inner = await expect('paused', () => session.command('resume'))
    assert.deepEqual([inner.path, inner.line], [helper, other.line])
    assert.equal(inner.locals.count, '1')
    assert.match(inner.stack[1], /onClick/)
    await expect('end', () => session.command('stop'))
    await savedCount(1)

    // An update must leave private app storage intact. Abort while stopped and
    // prove that it releases the VM by observing the rest of the click handler.
    await deployAndroid({ ...options, bytes })
    const controller = new AbortController()
    session = await debugAndroid({ ...options, breakpoints: [breakpoint], onEvent, signal: controller.signal })
    assert.equal((await expect('paused', () => session.command('pause'))).thread, 'main')
    await expect('running', () => session.command('resume'))
    assert.equal((await expect('paused', tap)).locals.before, '1')
    await expect('end', () => controller.abort())
    await savedCount(2)
    assert.deepEqual(await forwards(), [])
  } finally {
    await session?.command('stop')
    await emulator?.stop()
    await rm(dir, { recursive: true, force: true })
  }
})
