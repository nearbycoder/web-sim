import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { IDBFactory } from 'fake-indexeddb'
import { primaryDex, unpackAPK } from '../../runtime/android/package.mjs'
import { byId, metrics } from '../../runtime/devices.mjs'
import { androidTools, buildAndroid } from '../build/android.mjs'
import { buildIOS, iosTools } from '../build/ios.mjs'
import { getTemplate, root, work } from '../host/project.mjs'

const project = await getTemplate('focus')
const exec = promisify(execFile)

test('Focus provides native SwiftUI and Kotlin sources under one app ID', () => {
  assert.deepEqual(project.app, { name: 'Focus', id: 'dev.websim.focus' })
  assert.match(project.ios['ContentView.swift'], /struct ContentView: View/)
  assert.doesNotMatch(Object.values(project.ios).join('\n'), /@main/)
  assert.match(project.android['MainActivity.kt'], /class MainActivity : Activity\(\)/)
  assert.match(project.android['AndroidManifest.xml'], /android:minSdkVersion="23"/)
  assert.match(project.android['AndroidManifest.xml'], /android:targetSdkVersion="35"/)
})

// Only the checked-in Focus files go through this local test adapter.
async function compile(platform) {
  const scratch = join(work, 'focus')
  await mkdir(scratch, { recursive: true })
  const dir = await mkdtemp(join(scratch, 'test-'))
  try {
    const build = platform === 'ios' ? buildIOS : buildAndroid
    return await build({
      dir, app: project.app, files: project[platform],
      run: (command, args, { cwd, env, timeoutMs }) =>
        exec(command, args, { cwd, timeout: timeoutMs, env: { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir, ...env } }),
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// Run the real UI bridges with controllable wall time and monotonic time.
// Large jumps deliver one late wakeup, like returning from the background.
async function preview(platform, build) {
  const ios = platform === 'ios'
  const name = ios ? 'swiftsource' : 'dex'
  const program = buildSync({
    entryPoints: [join(root, 'web', name + '.ts')], format: 'iife', globalName: 'host', bundle: true, write: false,
  }).outputFiles[0].text
  const start = Date.UTC(2026, 2, 1, 12)
  let time = 1000, serial = 0, guest, numbers = [], counters
  const pending = new Map()
  function advance(ms, deliver = true) {
    time += ms
    if (!deliver) return
    for (let i = 0; i < 32; i++) {
      const due = [...pending].find(([, job]) => job.time <= time)
      if (!due) return
      pending.delete(due[0])
      due[1].callback()
    }
    assert.fail('timer scheduled unbounded immediate work')
  }
  const timers = {
    setTimeout(callback, delay = 0) { pending.set(++serial, { callback, time: time + delay }); return serial },
    clearTimeout(id) { pending.delete(id) },
  }
  const noop = () => {}
  const context = new Proxy({
    globalAlpha: 1,
    measureText: value => ({ width: value.length * 8 }),
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    fillText(value) { if (/^\d+$/.test(value)) numbers.push(Number(value)) },
  }, { get: (obj, key) => obj[key] ?? noop })
  const realm = {
    TextEncoder, TextDecoder, Uint8Array, WebAssembly, ArrayBuffer, DataView, AbortController, crypto, queueMicrotask,
    indexedDB: new IDBFactory(), sessionStorage: { getItem: () => 'focus-preview' },
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [start + time])) }
      static now() { return start + time }
    },
    performance: { now: () => time }, window: timers, ...timers,
    document: { createElement: () => ({ getContext: () => context, setAttribute: noop, remove: noop }) },
  }
  const { bytes, manifest } = build
  const app = ios ? manifest : (await unpackAPK(bytes)).app
  assert.equal(app.bundle, project.app.id)
  assert.equal(app.title, project.app.name)
  if (ios) realm.fetch = async path => {
    assert.equal(path, '/builds/' + manifest.id + '/app.wasm')
    return { ok: true, arrayBuffer: () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }
  }
  const host = runInNewContext(program + ';host', realm)
  const prefs = { save(value) { this.snapshot = value.slice() }, invalid: () => assert.fail('invalid preferences') }
  async function open() {
    guest?.dispose()
    const ready = Promise.withResolvers()
    const device = byId.get(ios ? 'iphone-15-pro' : 'pixel-7')
    const launch = {
      app, device, display: metrics(device), mount: { append: noop }, ready: ready.resolve, source: noop, log: noop,
      frame() { counters = numbers; numbers = [] },
      notice: assert.fail, error: assert.fail, home: assert.fail,
    }
    guest = ios ? host.swiftsource(launch) : host.dexActivity(launch, primaryDex(bytes), undefined, prefs)
    await ready.promise
    advance(0)
  }
  await open()
  return {
    open, advance, close: () => guest.dispose(),
    check(...expected) {
      const { text } = guest.inspect()
      for (const value of expected) assert.ok(text.includes(value), 'Missing ' + value + ' in ' + JSON.stringify(text))
    },
    counts: (...values) => assert.deepEqual(counters, values),
    selected(name) {
      const selected = guest.inspect().controls.filter(c => c.label.endsWith(', selected'))
      assert.equal(selected.length, 1)
      assert.ok(selected[0].label.startsWith(name), selected[0].label)
    },
    tap(label, disabled = false) {
      const control = guest.inspect().controls.find(c => c.label.startsWith(label))
      assert.ok(control, 'Missing ' + label)
      assert.equal(!!control.disabled, disabled, label)
      const point = { x: control.x + control.width / 2, y: control.y + control.height / 2 }
      guest.touch('down', point)
      guest.touch('up', point)
      advance(0)
    },
    resize(id, open, rotated) {
      const device = byId.get(id)
      const display = metrics(device, open, rotated)
      guest.resize(device, display)
      const { controls } = guest.inspect()
      assert.equal(controls.length, 5)
      for (const { label, x, y, width, height } of controls) {
        assert.ok(x >= 0 && y >= 0 && x + width <= display.px && y + height <= display.py, id + ' clips ' + label)
        assert.ok(height * display.height / display.py >= 44, id + ' undersizes ' + label)
      }
    },
  }
}

async function exercise(t, platform) {
  const build = await compile(platform)
  assert.equal(build.filename, platform === 'ios' ? 'Focus.wasm' : 'Focus.apk')
  const ui = await preview(platform, build)
  t.after(ui.close)
  ui.check('25:00', 'Ready', 'Start focus')
  ui.selected('Focus')
  ui.counts(0, 0, 0)
  ui.tap('Long break')
  ui.selected('Long break')
  ui.check('15:00', 'Start break')
  ui.tap('Start break')
  ui.tap('Focus,', true)
  ui.advance(61_250)
  ui.check('13:59', 'Resting')
  ui.tap('Pause')
  ui.advance(30_000)
  ui.tap('Resume')
  ui.advance(750)
  ui.check('13:58')
  ui.tap('Reset')
  ui.advance(900_000)
  ui.check('15:00', 'Ready')
  ui.counts(0, 0, 0)

  ui.tap('Focus,')
  ui.tap('Start focus')
  ui.advance(1000)
  ui.check('24:59', 'Focusing')
  ui.advance(149_000)
  ui.tap('Pause')
  ui.check('22:30', 'Paused')
  ui.advance(600_000)
  await ui.open()
  ui.check('22:30', 'Resume')
  ui.tap('Resume')
  ui.advance(1_349_000)
  ui.check('00:01')
  ui.counts(0, 0, 0)
  ui.advance(1000)
  ui.check('00:00', 'Complete')
  ui.counts(1, 25, 0)

  ui.tap('Short break')
  ui.selected('Short break')
  ui.check('05:00')
  ui.tap('Start break')
  ui.advance(120_000)
  await ui.open()
  ui.check('03:00', 'Resting')
  const profiles = platform === 'ios'
    ? [['iphone-4'], ['iphone-4', false, true], ['ipad-pro-13-m5', false, true]]
    : [['galaxy-s24', false, true], ['galaxy-z-fold8', true], ['pixel-tablet']]
  for (const profile of profiles) {
    ui.resize(...profile)
    ui.check('03:00', 'Pause', 'Reset')
  }
  ui.advance(240_000)
  ui.check('00:00', 'Complete')
  ui.counts(1, 25, 1)
  await ui.open()
  ui.advance(900_000)
  ui.counts(1, 25, 1)

  // A tap can arrive before a throttled app receives its final timer callback.
  ui.tap('Start break')
  ui.advance(300_100, false)
  ui.tap('Reset')
  ui.check('00:00', 'Complete')
  ui.advance(1000)
  ui.counts(1, 25, 2)
}

const android = await androidTools()
test('Focus runs its SwiftUI timer and saves progress in WASI', {
  skip: !(await iosTools()).swift, timeout: 120_000,
}, t => exercise(t, 'ios'))
test('Focus runs its Kotlin timer and saves progress in the Android runtime', {
  skip: !android.available || !android.kotlin, timeout: 120_000,
}, t => exercise(t, 'android'))
