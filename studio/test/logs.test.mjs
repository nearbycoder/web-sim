import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { join } from 'node:path'
import test from 'node:test'
import { sdk } from '../device/android/adb.mjs'
import { applicationLogs } from '../device/logs.mjs'

const id = 'dev.websim.daymark', serial = 'emulator-5584', uid = 10209
const entry = 'package:' + id + ' uid:' + uid
const command = ['shell', 'cmd', 'package', 'list', 'packages', '-U', '--user', '0']
const lookup = [...command, '-3', id], owners = [...command, '--uid', String(uid)]
const user = ['shell', 'run-as', id, 'id', '-u']
const logcat = ['exec-out', 'logcat', '-b', 'main', '-b', 'crash', '--uid=' + uid, '-B']

function record(message, { tag = 'Daymark', level = 4, owner = uid, buffer = 0 } = {}) {
  const payload = Buffer.concat([Buffer.from([level]), Buffer.from(tag + '\0' + message + '\0')])
  const head = Buffer.alloc(28)
  head.writeUInt16LE(payload.length, 0)
  head.writeUInt16LE(28, 2)
  for (const [i, value] of [2701, 2702, 123, 456000000, buffer, owner].entries())
    head.writeUInt32LE(value, 4 + 4 * i)
  return Buffer.concat([head, payload])
}

// Every ADB call is intercepted before any process can run.
function fixture(t) {
  const state = {
    checks: 0, calls: [], rows: entry, owners: entry, user: String(uid), bytes: record('hello'),
    emulator: { id: serial, async check() { state.checks++ } },
  }
  t.mock.method(childProcess, 'execFile', (binary, args, opts, done) => {
    assert.equal(binary, join(sdk, 'platform-tools', 'adb'))
    assert.equal(opts.encoding, 'buffer')
    assert.ok(!opts.shell && opts.signal && opts.timeout <= 5000 && opts.maxBuffer <= 1024 * 1024)
    assert.deepEqual(args.slice(0, 2), ['-s', serial])
    const cmd = args.slice(2)
    state.calls.push(cmd)
    if (cmd[0] === 'exec-out') {
      if (state.capture) return state.capture(cmd, done)
      return done(null, state.bytes)
    }
    const result = cmd[1] === 'run-as' ? state.user : cmd.includes('-3') ? state.rows : state.owners
    done(null, Buffer.from(result + '\r\n'))
  })
  state.logs = (options = {}) => applicationLogs({ app: { id }, emulator: state.emulator, ...options })
  state.denied = () => assert.rejects(state.logs(), error =>
    error.code === 'APP_LOGS_UNAVAILABLE' && !error.message.includes('PRIVATE'))
  return state
}

test('verified local snapshots include app and crash records without a live PID', async t => {
  const m = fixture(t)
  m.rows += '\npackage:' + id + '.sample uid:10208'
  m.bytes = Buffer.concat([
    record('started'),
    record('fatal exception\nline two', { buffer: 4, level: 6, tag: 'AndroidRuntime' }),
  ])
  assert.deepEqual(await m.logs(), { lines: [
    '00:02:03.456Z 2701:2702 I/Daymark: started',
    '00:02:03.456Z 2701:2702 E/AndroidRuntime: fatal exception',
    '00:02:03.456Z 2701:2702 E/AndroidRuntime: line two',
  ], truncated: false })
  assert.equal(m.checks, 2)
  assert.deepEqual(m.calls, [lookup, owners, user, [...logcat, '-d'], lookup, owners, user])
  m.bytes = Buffer.alloc(0)
  assert.deepEqual(await m.logs(), { lines: [], truncated: false })
})

test('invalid app IDs, physical devices, missing checks and cancelled requests never reach ADB', async t => {
  const m = fixture(t)
  for (const bad of ['dev.app;id', 'dev.app extra', 'dev.app\n', '-x', 'android', null])
    await assert.rejects(m.logs({ app: { id: bad } }))
  for (const emulator of [null, { id: serial }, { id: 'USB123', check() {} }, { id: 'emulator-5555', check() {} },
    { id: serial, check: () => false }, { id: serial, check: () => { throw Error('PRIVATE') } }])
    await assert.rejects(m.logs({ emulator }), { code: 'EMULATOR_OWNERSHIP' })
  await assert.rejects(m.logs({ signal: AbortSignal.abort() }), { name: 'AbortError' })
  assert.deepEqual(m.calls, [])
})

test('rejects non-app, shared, cross-user, ambiguous or mismatched identities before logcat', async t => {
  const m = fixture(t)
  for (const rows of ['', 'package:' + id + '.other uid:10209', entry + '\n' + entry, entry + ' extra',
    entry + '\npackage:' + id + '.other uid:10209', ...['0', '1000', '9999', '20000', '99001', '110209', '10209;id']
      .map(n => 'package:' + id + ' uid:' + n)]) {
    m.rows = rows
    await m.denied()
  }
  m.rows = entry
  for (const owner of ['', 'package:PRIVATE uid:10209', entry + '\npackage:other.app uid:10209', entry + '\n' + entry]) {
    m.owners = owner
    await m.denied()
  }
  m.owners = entry
  m.user = '10210'
  await m.denied()
  assert.ok(!m.calls.some(c => c.includes('logcat')))
})

test('rechecks app and emulator ownership before returning any data', async t => {
  const m = fixture(t)
  m.capture = (_, done) => {
    m.owners = entry + '\npackage:another.app uid:10209'
    done(null, record('PRIVATE'))
  }
  await m.denied()
  m.owners = entry
  m.capture = (_, done) => {
    m.emulator.check = async () => false
    done(null, record('PRIVATE'))
  }
  await assert.rejects(m.logs(), { code: 'EMULATOR_OWNERSHIP' })
})

test('drops the entire snapshot on unrelated, partial or malformed records and hides ADB output', async t => {
  const m = fixture(t)
  const oldFormat = record('PRIVATE')
  oldFormat.writeUInt16LE(24, 2)
  for (const invalid of [oldFormat, record('PRIVATE', { owner: 10210 }), record('PRIVATE', { buffer: 3 }),
    record('PRIVATE').subarray(0, -1), Buffer.from('PRIVATE: command failed')]) {
    m.bytes = Buffer.concat([record('safe'), invalid])
    await m.denied()
  }
  m.capture = (_, done) => done(new Error('PRIVATE'), record('PRIVATE'), 'PRIVATE')
  await m.denied()
})

test('keeps the most recent lines and caps total UTF-8 output and oversized transport reads', async t => {
  const m = fixture(t)
  m.bytes = Buffer.concat(Array.from({ length: 3200 }, (_, i) => record(String(i))))
  const result = await m.logs()
  assert.equal(result.truncated, true)
  assert.equal(result.lines.length, 120)
  assert.match(result.lines[0], /: 3080$/)
  assert.match(result.lines.at(-1), /: 3199$/)
  m.bytes = Buffer.concat(Array.from({ length: 60 }, () => record('漢'.repeat(1000))))
  const large = await m.logs()
  assert.ok(large.truncated && large.lines.length > 0)
  assert.ok(Buffer.byteLength(large.lines.join('\n')) <= 65536)
  m.capture = (cmd, done) => cmd.at(-1) === '-d'
    ? done({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }, record('PRIVATE'))
    : done(null, record('latest\x1b[0m'))
  const retry = await m.logs()
  assert.equal(retry.truncated, true)
  assert.match(retry.lines[0], /latest \[0m$/)
  assert.deepEqual(m.calls.filter(c => c[0] === 'exec-out').at(-1), [...logcat, '-t', '121'])
})

test('abort interrupts a stalled ownership check without touching the device', async t => {
  const m = fixture(t), controller = new AbortController()
  m.emulator.check = () => new Promise(() => {})
  const result = m.logs({ signal: controller.signal })
  controller.abort()
  await assert.rejects(result, { name: 'AbortError' })
  assert.deepEqual(m.calls, [])
})
