import assert from 'node:assert/strict'
import test from 'node:test'
import 'fake-indexeddb/auto'
import { androidSQLite } from '../../runtime/android/sqlite.mjs'
import { pack } from '../../runtime/http-protocol.mjs'
import { encode } from '../../runtime/records.mjs'
import { openAppStorage } from '../../web/storage.mjs'
import { createTransport, createWebSocket } from '../../web/transport.mjs'
import { inspectStorage, networkEntry } from '../ui/inspector.ts'

const app = { bundle: 'dev.websim.daymark', revision: 'build-1', engine: 'IPA' }
const apk = { ...app, engine: 'APK' }
const encoder = new TextEncoder()
const bytes = text => encoder.encode(text)
const values = result => Object.fromEntries(result.rows.map(row => [row.key, row.value]))

// Audit both the inspector's metadata probe and the real storage API. An
// empty field name is the existing scope marker used by openAppStorage.
function audit(t) {
  const store = IDBObjectStore.prototype
  const reads = ['getKey', 'get'].map(name => t.mock.method(store, name))
  const forbidden = ['add', 'put', 'clear', 'delete', 'getAll', 'getAllKeys', 'openCursor', 'openKeyCursor']
    .map(name => t.mock.method(store, name, () => { throw new Error('Unexpected ' + name) }))
  t.after(() => { for (const method of forbidden) assert.equal(method.mock.callCount(), 0) })
  return (allowed, loaded) => {
    const names = method => method.mock.calls.map(call => call.arguments[0][1]).filter(Boolean)
    assert.ok(names(reads[0]).every(name => allowed.includes(name)))
    assert.deepEqual(names(reads[1]), loaded)
  }
}

function session(t, profile) {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  const getItem = t.mock.fn(key => key === 'web-sim.profile' ? profile : null)
  const setItem = t.mock.fn()
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: { getItem, setItem } })
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'sessionStorage', old)
    else delete globalThis.sessionStorage
    assert.equal(setItem.mock.callCount(), 0)
    assert.ok(getItem.mock.calls.every(call => call.arguments[0] === 'web-sim.profile'))
  })
}

test('an absent tab or database is never initialized for inspection', async t => {
  session(t, null)
  const db = new IDBFactory(), old = globalThis.indexedDB
  globalThis.indexedDB = db
  t.after(() => { globalThis.indexedDB = old })
  const open = t.mock.method(db, 'open')
  for (const profile of [undefined, 'unused']) assert.deepEqual((await inspectStorage(app, profile)).rows, [])
  assert.equal(open.mock.callCount(), 0)
  assert.deepEqual(await db.databases(), [])
})

test('a database removed after the inventory check is never recreated', async t => {
  const db = new IDBFactory(), old = globalThis.indexedDB
  globalThis.indexedDB = db
  t.after(() => { globalThis.indexedDB = old })
  const inventory = db.databases.bind(db)
  t.mock.method(db, 'databases', async () => [{ name: 'web-sim-state', version: 1 }])
  const result = await inspectStorage(app, 'unused')
  assert.deepEqual(result.rows, [])
  assert.match(result.notes.join(' '), /unavailable/)
  assert.deepEqual(await inventory(), [])
})

test('missing fields, another profile, bundle or revision never initialize a scope or read guest records', async t => {
  const id = crypto.randomUUID(), disk = await openAppStorage(id, app)
  await disk.save({ keychain: ['private'], cookies: ['private'], dexKeystore: bytes('private') })
  const check = audit(t), generate = t.mock.method(crypto.subtle, 'generateKey')
  for (const [build, profile] of [[app, id], [apk, id], [app, 'other'], [{ ...app, bundle: 'other' }, id],
    [{ ...app, revision: 'other' }, id], [{ ...app, revision: undefined }, id], [{ ...app, engine: 'Unity' }, id]]) {
    assert.deepEqual((await inspectStorage(build, profile)).rows, [])
  }
  check(['preferences', 'files', 'dexPreferences'], [])
  assert.equal(generate.mock.callCount(), 0)
})

test('IPA projects only common settings, file sizes and table names for this exact tab and revision', async t => {
  const id = crypto.randomUUID(), disk = await openAppStorage(id, app)
  session(t, id)
  const sqlite = encode({
    tables: new Map([['items', { name: 'Items', rows: [{ vals: ['sensitive row'] }] }],
      ['alice', { name: 'Alice', rows: [] }],
      ['access_tokens', { name: 'access_tokens', rows: [] }]]),
    indexes: new Map(), views: new Map(), pragmas: { user_version: 1n }, format: 'web-sim.sqlite/1',
  })
  await disk.save({
    preferences: [['total', 3], ['day-2026-12-20', 1], ['theme', 'dark'], ['darkMode', true],
      ['password', 'sensitive'], ['secret', 1], ['phone', 12345], ['color', 'Bearer sensitive'],
      ['theme', { nested: ['sensitive'] }], ['mode', bytes('sensitive')], ['count', Infinity]],
    files: [['file:///guest/Documents/state.json', bytes('sensitive text'), 123],
      ['file:///guest/Library/Application%20Support/notes.sqlite', sqlite, 123],
      ['/guest/Documents/auth.json', bytes('sensitive')], ['/guest/Documents/a@b.test.txt', bytes('sensitive')],
      ['/guest/Documents/Alice.jpg', bytes('sensitive')],
      ['file:///guest/Documents/../hidden.txt', bytes('sensitive')], ['/host/private.txt', bytes('sensitive')]],
    keychain: ['sensitive'], cookies: ['sensitive'], swiftData: { rows: ['sensitive'] }, dexPreferences: bytes('sensitive'),
  })
  await (await openAppStorage(id, { ...app, revision: 'other' })).save({ preferences: [['total', 10]] })
  const check = audit(t)
  const result = await inspectStorage(app)
  check(['preferences', 'files'], ['preferences', 'files'])
  assert.deepEqual(values(result), {
    total: '3', 'day-2026-12-20': '1', theme: 'dark', darkMode: 'true',
    'File · Documents/state.json': '14 B',
    'Database · Library/Application Support/notes.sqlite': sqlite.length + ' B',
    'Tables · notes.sqlite': 'Items',
    'File · #1.jpg': '9 B',
  })
  assert.doesNotMatch(JSON.stringify(result), /sensitive|access_tokens|password|private\.txt|alice/i)
})

test('inspection follows the preview revision at call time and never caches a cleared snapshot', async t => {
  const id = crypto.randomUUID(), disk = await openAppStorage(id, app)
  const active = { ...app }
  await disk.save({ preferences: [['count', 2]] })
  const pending = inspectStorage(active, id)
  active.revision = 'different'
  assert.deepEqual(values(await pending), { count: '2' })
  await disk.clear()
  const check = audit(t)
  assert.deepEqual((await inspectStorage(app, id)).rows, [])
  check(['preferences', 'files'], [])
})

test('unknown database formats have sizes only and are never treated as text', async () => {
  const id = crypto.randomUUID(), disk = await openAppStorage(id, app)
  await disk.save({ files: [
    ['/guest/Documents/test.sqlite', bytes('sensitive')],
    ['/guest/Documents/notes.db', bytes('SQLite format 3\0sensitive')],
    ['/guest/Documents/plain.txt', bytes('CREATE TABLE tasks (sensitive TEXT)')],
  ] })
  const result = await inspectStorage(app, id)
  assert.equal(result.rows.length, 3)
  assert.ok(result.rows.every(row => /^\d+ B$/.test(row.value)))
  assert.match(result.notes.join(' '), /Table names are unavailable/)
  assert.doesNotMatch(JSON.stringify(result), /sensitive|tasks/)
})

test('SwiftUI AppStorage parses only the Studio preferences file and decodes only recognized keys', async t => {
  const id = crypto.randomUUID(), disk = await openAppStorage(id, app)
  const value = input => btoa(JSON.stringify(input))
  const data = bytes(JSON.stringify({
    'checklist/day': value(1), theme: value('dark'), active: value(false), mode: value('sensitive'),
    token: value('private'), name: value('Alice'), password: value('hidden'), color: 'invalid...',
  }))
  await disk.save({ files: new Map([
    ['studio-preferences.json', data],
    ['folder', new Map([['studio-preferences.json', bytes(JSON.stringify({ score: value(56) }))]])],
  ]) })
  const decode = t.mock.method(globalThis, 'atob')
  const result = await inspectStorage({ ...app, engine: 'Swift' }, id)
  assert.equal(values(result)['AppStorage / checklist/day'], '1')
  assert.equal(values(result)['AppStorage / theme'], 'dark')
  assert.equal(values(result)['AppStorage / active'], 'false')
  assert.doesNotMatch(JSON.stringify(result), /sensitive|Alice|password|token|score|AppStorage \/ color/i)
  const calls = decode.mock.calls.map(call => call.arguments[0])
  for (const hidden of ['private', 'Alice', 'hidden', 56]) assert.ok(!calls.includes(value(hidden)))
})

test('Swift source walks only /data metadata and Compose reads only saved preferences', async t => {
  const id = crypto.randomUUID(), disk = await openAppStorage(id, app)
  await disk.save({
    files: new Map([['folder', new Map([['state.bin', bytes('hidden text')]])],
      ['keychain', new Map([['data.bin', bytes('hidden')]])], ['../outside.txt', bytes('hidden')]]),
    preferences: [['theme', 'light'], ['volume', '0.25'], ['username', 'hidden'], ['locale', 'fr']],
  })
  const check = audit(t)
  assert.deepEqual(values(await inspectStorage({ ...app, engine: 'Swift' }, id)), { 'File · /data/folder/state.bin': '11 B' })
  assert.deepEqual(values(await inspectStorage({ ...app, engine: 'Compose' }, id)), {
    theme: 'light', volume: '0.25', locale: 'fr',
  })
  check(['files', 'preferences'], ['files', 'preferences'])
})

// Emit all three little-endian SharedPreferences layouts. The DEX runtime
// uses a separate field for keys, so that field must never be loaded here.
function snapshot(version, files = [], bundle = apk.bundle) {
  const parts = [], payload = []
  const word = n => {
    const part = Buffer.alloc(8)
    part.writeBigUInt64LE(BigInt.asUintN(64, BigInt(n)))
    parts.push(part)
  }
  const inline = data => parts.push(data, Buffer.alloc((-data.length) & 7))
  const text = value => { word(value.length); inline(Buffer.from(value, 'utf16le')) }
  word(version)
  if (version === 3) word(files.reduce((n, file) => n + (file.data?.length ?? 0), 0))
  word(2)
  text('daymark'); word(8)
  text('day-20807'); word(1); word(7)
  text('total'); word(1); word(0xfffffff9)
  text('volume'); word(3); word(0x3e800000)
  text('enabled'); word(4); word(1)
  text('score'); word(2); word(-2)
  text('theme'); word(5); text('light')
  text('colors'); word(6); word(2); text('sensitive'); word(65536)
  text('refresh_token'); word(5); text('sensitive')
  text('credentials'); word(1); text('total'); word(1); word(999)
  if (version > 1) {
    text(bundle); word(15); word(0); word(files.length)
    for (const { parent, name, data } of files) {
      word(parent); text(name); word(data ? 6 : 15); word(0); word(data?.length ?? 0)
      if (data) {
        if (version === 3) payload.push(data)
        else inline(data)
      }
    }
  }
  return Uint8Array.from(Buffer.concat([...parts, ...payload]))
}

// Generate a real, isolated SQLite page image in memory without Android SDK
// tools, a filesystem database, or a running preview.
function sqliteImage() {
  const memory = new Uint8Array(512 * 1024)
  const runtime = androidSQLite(() => ({ bytes: memory, sqlite_progress: () => 0 }))
  const api = runtime.imports
  try {
    assert.equal(api.sqlite_open(1, 0, 0, 262144, 256, 128), 0)
    for (const sql of ['CREATE TABLE tasks(title TEXT)', "INSERT INTO tasks VALUES('sensitive row')",
      'CREATE TABLE credentials(value TEXT)', 'CREATE VIEW summary AS SELECT * FROM tasks']) {
      memory.set(Buffer.from(sql, 'utf16le'))
      assert.equal(api.sqlite_prepare(1, 0, sql.length), 0)
      assert.equal(api.sqlite_control(1, 'step'), 101)
      api.sqlite_control(1, 'finish', 0, 0)
    }
    const length = api.sqlite_control(1, 'serialize', 262144, 262144)
    return memory.slice(262144, 262144 + length)
  } finally { runtime.close() }
}

const expected = {
  'daymark / day-20807': '7', 'daymark / total': '-7', 'daymark / volume': '0.25',
  'daymark / enabled': 'true', 'daymark / score': '-2', 'daymark / theme': 'light', 'daymark / colors': '2 items',
}

for (const version of [1, 2, 3]) test('APK v' + version + ' reads committed preferences and bounded file metadata', async t => {
  const id = crypto.randomUUID(), disk = await openAppStorage(id, apk)
  const sqlite = sqliteImage()
  const data = version === 3 ? new Uint8Array(262145) : bytes('sensitive')
  const record = snapshot(version, [
    { parent: 0, name: 'files' }, { parent: 1, name: 'state.json', data },
    { parent: 1, name: 'encrypted.bin', data: bytes('sensitive') },
    { parent: 0, name: 'databases' }, { parent: 4, name: 'notes.db', data: sqlite },
    ...(version === 2 ? [{ parent: 0, name: 'cache' }, { parent: 6, name: 'old.txt', data: bytes('stale') }] : []),
  ])
  await disk.save({ dexPreferences: record, dexKeystore: bytes('sensitive'), cookies: ['sensitive'],
    preferences: [['total', 99]], files: [['/guest/other.json', bytes('sensitive')]] })
  const check = audit(t)
  const result = await inspectStorage(apk, id)
  check(['dexPreferences'], ['dexPreferences'])
  assert.deepEqual(values(result), version === 1 ? expected : {
    ...expected, 'File · files/state.json': data.length + ' B',
    'Database · databases/notes.db': sqlite.length + ' B', 'Tables · notes.db': 'tasks',
  })
  assert.doesNotMatch(JSON.stringify(result), /sensitive|encrypted|token|credentials|summary|999|stale/i)
})

test('malformed and mismatched snapshots never return partial preferences or parser errors', async () => {
  const id = crypto.randomUUID(), disk = await openAppStorage(id, apk)
  for (const record of [snapshot(1).slice(0, -8), snapshot(2, [], 'another.bundle'), snapshot(2, [{ parent: 42, name: 'bad' }]),
    snapshot(2, [{ parent: 0, name: 'dup' }, { parent: 0, name: 'dup' }]),
    snapshot(2, [{ parent: 0, name: 'first' }, { parent: 0, name: 'second' }, { parent: 1, name: 'orphan' }]),
    snapshot(3, [{ parent: 0, name: 'too-small.db', data: bytes('small') }]),
    new Uint8Array(8).fill(255), snapshot(3, [{ parent: 0, name: 'file.bin', data: new Uint8Array(262145) }]).slice(0, -1)]) {
    await disk.save({ dexPreferences: record })
    const result = await inspectStorage(apk, id)
    assert.deepEqual(result.rows, [])
    assert.match(result.notes.join(' '), /invalid format/)
    assert.doesNotMatch(result.notes.join(' '), /another\.bundle|RangeError|TypeError/)
  }
})

test('denied storage and excessive counts produce bounded, safe summaries', async t => {
  const id = crypto.randomUUID(), disk = await openAppStorage(id, app)
  await disk.save({ preferences: Array.from({ length: 110 }, (_, i) => ['day-' + i, 1]) })
  const result = await inspectStorage(app, id)
  assert.equal(result.rows.length, 100)
  assert.match(result.notes.join(' '), /100/)
  t.mock.method(indexedDB, 'databases', async () => { throw new Error('sensitive error') })
  const denied = await inspectStorage(app, id)
  assert.deepEqual(denied.rows, [])
  assert.match(denied.notes.join(' '), /unavailable/)
  assert.doesNotMatch(JSON.stringify(denied), /sensitive/)
})

test('actual transport and socket diagnostics work without a destination or a network connection', async t => {
  const events = [], log = (...args) => events.push(args)
  const request = createTransport({
    profile: 'test', app, log, store: { load: async () => ({ cookies: [] }) },
    fetcher: async () => new Response(pack({ status: 201, headers: {} }, bytes('test'))),
  })
  t.after(() => request.close())
  await request({ method: 'POST', url: 'https://example.test/private?q=sensitive', headers: { Authorization: 'sensitive' } })
  createWebSocket({ log, WebSocketImpl: class {} })({ url: 'wss://example.test/private?q=sensitive' })
  const [response, socket] = events.map(args => networkEntry(...args))
  assert.equal(response.method, 'POST')
  assert.equal(response.status, '201')
  assert.match(response.detail, /^\d+ ms · 4 B$/)
  assert.equal(response.url, 'Destination hidden')
  assert.deepEqual(networkEntry('ios.network.response', events[0][1]), response)
  assert.deepEqual(socket, { method: 'WSS', url: 'Destination hidden', status: 'Opening', detail: 'WebSocket' })
  assert.equal(networkEntry('ios.network.request', { method: 'GET', transport: 'pending' }).status, 'Pending')
  assert.equal(networkEntry('network.response', { method: 'GET', error: -1009 }).status, 'Error -1009')
})

test('network entries discard userinfo, paths, queries, fragments, headers, bodies and arbitrary diagnostic text', () => {
  const input = {
    method: 'get', url: 'https://alice:sensitive@example.test:9443/sensitive?token=sensitive#sensitive',
    status: 204, ms: 20, bytes: 0, error: 'sensitive', credentials: 'sensitive', transport: 'sensitive',
    get headers() { assert.fail('Read headers') }, get body() { assert.fail('Read a body') },
  }
  assert.deepEqual(networkEntry('network.response', input), {
    method: 'GET', url: 'https://example.test:9443', status: '204', detail: '20 ms · 0 B',
  })
  for (const url of ['?token=sensitive', 'data:text/plain,sensitive', 'https://secret-token.example.test/path',
    'https://[', { toString() { assert.fail('Coerced object') } }]) {
    const invalid = { method: 'GET', url, status: 'sensitive', ms: 'sensitive', bytes: [], error: { private: true } }
    assert.deepEqual(networkEntry('network.response', invalid), {
      method: 'GET', url: 'Destination hidden', status: 'Response', detail: '',
    })
  }
  for (const kind of ['ios.frame', 'ios.authentication.result', 'network.storage', 'other.network.response']) {
    assert.equal(networkEntry(kind, input), null)
  }
  for (const data of [null, 'sensitive', { method: 'GET sensitive' }, { get method() { assert.fail('Read getter') } },
    new Proxy({}, { getOwnPropertyDescriptor() { throw new Error('sensitive') } })]) {
    assert.equal(networkEntry('network.response', data), null)
  }
})
