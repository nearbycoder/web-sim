import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { join } from 'node:path'
import test from 'node:test'
import { encode } from 'fast-png'
import { sdk } from '../device/android/adb.mjs'
import { emulatorDisplay } from '../device/display.mjs'

const serial = 'emulator-5588'
const app = { id: 'dev.websim.daymark', name: 'Daymark' }
const focused = 'mCurrentFocus=Window{e8785be u0 dev.websim.daymark/dev.websim.daymark.MainActivity}'
const active = 'mFocusedApp=ActivityRecord{49a9da3 u0 dev.websim.daymark/.MainActivity t8}'
const foreground = '  ' + focused + '\r\n  ' + active + '\r\n'
const keyboard = 'mCurrentFocus=Window{2ddaccd u0 InputMethod}\n' + active
const ime = 'imeInputTarget=Window{e8785be u0 dev.websim.daymark/.MainActivity}'
const png = (width, height) => Buffer.from(encode({ width, height, data: new Uint8Array(width * height * 4) }))

// All transport calls are intercepted in memory. Do not enumerate or connect
// to any devices, even on a machine with Android SDK tools installed.
function fixture(t) {
  const controller = new AbortController()
  const { signal } = controller
  const mock = { dump: foreground, frame: png(101, 201), checks: 0, calls: [], events: [] }
  const emulator = {
    id: serial,
    async check() {
      mock.checks++
      return mock.verify?.(mock.checks)
    },
  }
  t.mock.method(childProcess, 'execFile', (file, args, options, done) => {
    assert.equal(file, join(sdk, 'platform-tools', 'adb'))
    assert.equal(mock.checks, mock.calls.length + 1, 'ownership must be checked before each command')
    assert.deepEqual(args.slice(0, 2), ['-s', serial])
    assert.equal(options.signal, signal)
    assert.equal(options.encoding, 'buffer')
    assert.ok(options.timeout > 0 && options.timeout <= 10000)
    assert.ok(options.maxBuffer > 0 && options.maxBuffer <= 16 * 1024 * 1024)
    assert.ok(!options.shell)
    const cmd = args.slice(2)
    mock.calls.push(cmd)
    if (mock.respond) return mock.respond(cmd, done)
    if (cmd[0] === 'exec-out') {
      assert.deepEqual(cmd, ['exec-out', 'screencap', '-p'])
      mock.afterCapture?.()
      return done(null, mock.frame)
    }
    if (cmd[1] === 'dumpsys') {
      assert.deepEqual(cmd, ['shell', 'dumpsys', 'window', 'displays'])
      return done(null, Buffer.from(mock.dump))
    }
    assert.deepEqual(cmd.slice(0, 2), ['shell', 'input'])
    mock.events.push(cmd.slice(2))
    done(null, Buffer.alloc(0))
  })
  return Object.assign(mock, { emulator, controller, display: emulatorDisplay({ emulator, app, signal }) })
}

test('only a checked emulator handle is eligible and malformed requests never reach ADB', async t => {
  const m = fixture(t)
  for (const emulator of [null, serial, { id: serial }, ...['ABC123', '-d', 'localhost:5555', 'emulator-0',
    'emulator-99999', 'emulator-5588\n', 'emulator-5588 -d'].map(id => ({ ...m.emulator, id }))]) {
    assert.throws(() => emulatorDisplay({ emulator, app }), { code: 'EMULATOR_OWNERSHIP' })
  }
  for (const id of ['dev.invalid$()', 'a', 'dev.app;input', 'dev.app/Main']) {
    assert.throws(() => emulatorDisplay({ emulator: m.emulator, app: { id } }), /application ID/)
  }
  const tap = { type: 'tap', x: 0, y: 1 }
  const swipe = { ...tap, type: 'swipe', toX: 0.5, toY: 0.3, duration: 300 }
  await assert.rejects(m.display.input(tap), { code: 'FRAME_REQUIRED' })
  for (const action of [
    null, 1, [], {}, 'tap', { ...tap, extra: 'unsafe' }, { ...swipe, toX: 1.01 }, { ...swipe, y: NaN },
    ...[-1, 1.1, NaN, Infinity, null, '0', [], '1;id'].map(x => ({ ...tap, x })),
    ...[0, 2001, 2.5, '200', null, undefined].map(duration => ({ ...swipe, duration })),
    ...['Home', 'Power', 'Tab\n', 'KEYCODE_HOME', '__proto__', 'ab', '1; id', 'A', '🥐', 3, []]
      .map(key => ({ type: 'key', key })),
    { type: 'key', key: 'Enter', code: 3 }, { type: 'text', value: 'sample' },
  ]) await assert.rejects(m.display.input(action), { code: 'INVALID_INPUT' })
  assert.equal(m.checks, 0)
  assert.deepEqual(m.calls, [])
})

test('frames are binary and gestures use pixel boundaries from the last successful capture', async t => {
  const m = fixture(t)
  const { frame, input } = m.display
  assert.deepEqual(await frame(), m.frame)
  await input({ type: 'tap', x: 0.55, y: 0.25 })
  await input({ type: 'swipe', x: 1, y: 0, toX: 0, toY: 1, duration: 300 })
  m.frame = png(200, 100)
  assert.deepEqual(await frame(), m.frame)
  await input({ type: 'tap', x: 1, y: 1 })
  await input({ type: 'tap', x: 0.5, y: 0.5 })
  assert.deepEqual(m.events, [
    ['tap', '55', '50'], ['swipe', '100', '0', '0', '200', '300'], ['tap', '199', '99'], ['tap', '100', '50'],
  ])
  assert.equal(m.checks, m.calls.length)
})

test('the focused app can receive only mapped numeric key events, including through its own IME', async t => {
  const m = fixture(t)
  m.dump = keyboard + '\n    ' + ime
  assert.deepEqual(await m.display.frame(), m.frame)
  m.dump = keyboard + '\n  ' + ime.replace('imeInputTarget', 'mImeInputTarget')
  const allowed = [
    ['Back', 4], ['Backspace', 67], ['Enter', 66], ['ArrowLeft', 21], ['Delete', 112],
    ['a', 29], ['z', 54], ['0', 7], ['9', 16], [' ', 62], [';', 74], ['@', 77],
  ]
  for (const [key] of allowed) await m.display.input({ type: 'key', key })
  assert.deepEqual(m.events, allowed.map(([, code]) => ['keyevent', String(code)]))
})

test('absent, ambiguous, foreign and system focus blocks all input and captures', async t => {
  const m = fixture(t)
  for (m.dump of [
    '', active, focused, foreground + focused, foreground + active,
    foreground.replace('u0', 'u10'), foreground.replace('dev.websim.daymark/', 'dev.websim.daymark.fake/'),
    foreground.replace('dev.websim.daymark/.', 'other.app/.'),
    foreground.replace(focused, 'mCurrentFocus=Window{e8785be u0 NotificationShade}'),
    foreground.replace(focused, 'mCurrentFocus=null'), keyboard,
    keyboard + '\n' + ime.replace('dev.websim.daymark', 'other.app'),
    keyboard + '\n' + ime + '\n' + ime.replace('imeInputTarget', 'mImeInputTarget'),
  ]) {
    await assert.rejects(m.display.frame(), { code: 'APP_NOT_FOREGROUND' })
    await assert.rejects(m.display.input({ type: 'key', key: 'Back' }), { code: 'APP_NOT_FOREGROUND' })
  }
  assert.ok(m.calls.every(cmd => cmd[1] === 'dumpsys'))
  m.dump = foreground
  await m.display.frame()
  m.afterCapture = () => { m.dump = 'mCurrentFocus=null' }
  await assert.rejects(m.display.frame(), { code: 'APP_NOT_FOREGROUND' })
  await assert.rejects(m.display.input({ type: 'tap', x: 0, y: 0 }), { code: 'FRAME_REQUIRED' })
  m.afterCapture = undefined
  m.dump = foreground
  assert.deepEqual(await m.display.frame(), m.frame)
})

test('ownership revocation is fatal between the focus query and the next command', async t => {
  const m = fixture(t)
  m.verify = count => { if (count === 2) throw new Error('AVD identity changed') }
  await assert.rejects(m.display.frame(), { code: 'EMULATOR_OWNERSHIP' })
  m.verify = undefined
  await assert.rejects(m.display.input({ type: 'key', key: 'Back' }), { code: 'EMULATOR_OWNERSHIP' })
  await assert.rejects(m.display.frame(), { code: 'EMULATOR_OWNERSHIP' })
  assert.equal(m.calls.length, 1)
  assert.equal(m.checks, 2)
})

test('changing the serial while checking never targets another device', async t => {
  const m = fixture(t)
  m.verify = () => { m.emulator.id = 'emulator-5590' }
  await assert.rejects(m.display.frame(), { code: 'EMULATOR_OWNERSHIP' })
  assert.deepEqual(m.calls, [])
})

test('a serial change while ADB responds discards the frame and ends access', async t => {
  const m = fixture(t)
  m.afterCapture = () => { m.emulator.id = 'emulator-5590' }
  await assert.rejects(m.display.frame(), { code: 'EMULATOR_OWNERSHIP' })
  m.emulator.id = serial
  await assert.rejects(m.display.frame(), { code: 'EMULATOR_OWNERSHIP' })
  assert.equal(m.calls.length, 2)
})

test('failed, malformed and truncated PNGs invalidate coordinates', async t => {
  const m = fixture(t)
  await m.display.frame()
  const original = m.frame
  const badCrc = Buffer.from(original)
  badCrc[30] ^= 1
  const huge = Buffer.from(original)
  huge.writeUInt32BE(9000, 16)
  for (m.frame of [Buffer.from('error'), original.subarray(0, -1), Buffer.concat([original, original]), badCrc, huge]) {
    await assert.rejects(m.display.frame(), { code: 'INVALID_FRAME' })
    await assert.rejects(m.display.input({ type: 'tap', x: 0, y: 0 }), { code: 'FRAME_REQUIRED' })
  }
  m.respond = (cmd, done) => cmd[0] === 'exec-out' ? done({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }) :
    done(null, Buffer.from(foreground))
  await assert.rejects(m.display.frame(), { code: 'INVALID_FRAME' })
})

test('ADB failure, timeout and cancellation avoid publishing tool output', async t => {
  const m = fixture(t)
  m.respond = (_, done) => done({ killed: true })
  await assert.rejects(m.display.frame(), { code: 'ADB_TIMEOUT' })
  m.respond = (_, done) => done(new Error('private contents'))
  await assert.rejects(m.display.frame(), e => e.code === 'ADB_ERROR' && !e.message.includes('private'))
  m.respond = (_, done) => { m.controller.abort(); done(new Error('ADB terminated')) }
  await assert.rejects(m.display.frame(), { name: 'AbortError' })
  await assert.rejects(m.display.input({ type: 'key', key: 'a' }), { name: 'AbortError' })
  assert.equal(m.calls.length, 3)
})

test('abort during an outstanding owner check cannot dispatch a command', async t => {
  const m = fixture(t)
  m.verify = () => new Promise(() => {})
  const request = m.display.frame()
  m.controller.abort()
  await assert.rejects(request, { name: 'AbortError' })
  assert.deepEqual(m.calls, [])
})
