import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import 'fake-indexeddb/auto'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import {
  SQLITE_BLOB, SQLITE_BUSY, SQLITE_CANTOPEN, SQLITE_CONSTRAINT, SQLITE_CORRUPT,
  SQLITE_DONE, SQLITE_ERROR, SQLITE_INTEGER, SQLITE_NOTADB, SQLITE_NULL, SQLITE_OK,
  SQLITE_OPEN_CREATE, SQLITE_OPEN_MEMORY, SQLITE_OPEN_READONLY, SQLITE_OPEN_READWRITE,
  SQLITE_OPEN_URI, SQLITE_READONLY, SQLITE_ROW,
} from '../runtime/ios/sqlite3.mjs'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { encode } from '../runtime/records.mjs'
import { IOSState, savedFields } from '../web/ios-state.mjs'
import { openAppStorage } from '../web/storage.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await loadUnicorn(MUnicorn)
const oil = await loadOil(await readFile('public/ios.wasm'))
const image = arm64Fixture(put => put(0x200, 0xd65f03c0))
const app = { bundle: 'local.sqlite', revision: '1' }
const path = '/guest/Library/Application Support/notes.sqlite'
const url = 'file:///guest/Library/Application%20Support/notes.sqlite'
const create = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE

// Exercise the ARM64 imports, Foundation file map and worker persistence
// together. A new guest only receives data read from encrypted storage.
async function launch(t, profile = crypto.randomUUID(), build = app) {
  const disk = await openAppStorage(profile, build)
  const storage = await disk.load(savedFields)
  const g = new Views(uc, image, { oil, storage, request: () => assert.fail('Unexpected network request') })
  t.after(() => g.close())
  const state = new IOSState(g, disk, e => assert.fail(e.kind))
  const call = (symbol, ...args) => g.call(g.symbol(symbol), args)[0]
  const sql = (name, ...args) => Number(call('_sqlite3_' + name, ...args))
  const send = (obj, sel, ...args) => Number(call('_objc_msgSend', obj, g.cstring(sel), ...args))
  function open(name = path, flags = create, expected = SQLITE_OK) {
    const output = g.alloc(8)
    assert.equal(sql('open_v2', g.cstring(name), output, flags, 0), expected)
    const db = g.ptr(output)
    assert.ok(db)
    if (expected !== SQLITE_OK) assert.equal(sql('errcode', db), expected)
    return db
  }
  function exec(db, statement, expected = SQLITE_OK) {
    const rc = sql('exec', db, g.cstring(statement), 0, 0, 0)
    assert.equal(rc, expected, rc === expected ? undefined : g.string(sql('errmsg', db)))
  }
  function prepare(db, statement) {
    const output = g.alloc(8)
    assert.equal(sql('prepare_v2', db, g.cstring(statement), 0xffffffff, output, 0), SQLITE_OK)
    return g.ptr(output)
  }
  function query(db, statement) {
    const stmt = prepare(db, statement)
    const rows = []
    let rc
    while ((rc = sql('step', stmt)) === SQLITE_ROW) {
      rows.push(Array.from({ length: sql('column_count', stmt) }, (_, col) => {
        const type = sql('column_type', stmt, col)
        if (type === SQLITE_NULL) return null
        if (type === SQLITE_INTEGER) return BigInt.asIntN(64, call('_sqlite3_column_int64', stmt, col))
        const ptr = sql(type === SQLITE_BLOB ? 'column_blob' : 'column_text', stmt, col)
        const n = sql('column_bytes', stmt, col)
        const bytes = n ? g.read(ptr, n) : new Uint8Array()
        return type === SQLITE_BLOB ? bytes : new TextDecoder().decode(bytes)
      }))
    }
    assert.equal(rc, SQLITE_DONE)
    assert.equal(sql('finalize', stmt), SQLITE_OK)
    return rows
  }
  return { g, disk, flush: () => state.flush(), sql, send, open, exec, prepare, query }
}

test('file databases retain schema, 64-bit IDs, blobs and prepared edits across worker saves', async t => {
  const profile = crypto.randomUUID()
  const a = await launch(t, profile)
  const db = a.open()
  a.exec(db, `
    BEGIN IMMEDIATE;
    CREATE TABLE items(id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT, data BLOB, weight REAL);
    INSERT INTO items VALUES(9007199254740993, 'draft', X'00ff7f', 2.75);
    ALTER TABLE items ADD COLUMN label TEXT DEFAULT 'ready';
    CREATE UNIQUE INDEX names ON items(body) WHERE body IS NOT NULL;
    CREATE VIEW reading AS SELECT id, body, data, weight, label FROM items;
    PRAGMA user_version=3;
    PRAGMA application_id=42;
    COMMIT;
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=6000;
  `)
  const stmt = a.prepare(db, 'UPDATE items SET body = ? WHERE id = 9007199254740993')
  const body = 'A note\0with ☃ and 📝'
  const bytes = new TextEncoder().encode(body)
  const ptr = a.g.alloc(bytes.length)
  a.g.write(ptr, bytes)
  assert.equal(a.sql('bind_text', stmt, 1, ptr, bytes.length, 0), SQLITE_OK)
  assert.equal(a.sql('step', stmt), SQLITE_DONE)
  assert.equal(a.sql('finalize', stmt), SQLITE_OK)
  await a.flush()
  const { files } = await a.disk.load(['files'])
  assert.equal(files.length, 1)
  assert.equal(files[0][0], url)
  assert.ok(files[0][1] instanceof Uint8Array && files[0][1].length > 0)
  assert.ok(files[0][2] > 0)
  const b = await launch(t, profile)
  const reopened = b.open('file://localhost/guest//Library/./Application%20Support/notes.sqlite?mode=rw',
    SQLITE_OPEN_READWRITE | SQLITE_OPEN_URI)
  assert.deepEqual(b.query(reopened, 'SELECT * FROM reading'), [
    [9007199254740993n, body, Uint8Array.of(0, 255, 127), '2.75', 'ready'],
  ])
  for (const [name, value] of Object.entries({
    user_version: 3n, application_id: 42n, journal_mode: 'wal', foreign_keys: 0n, busy_timeout: 0n,
  })) assert.deepEqual(b.query(reopened, 'PRAGMA ' + name), [[value]])
  assert.equal(b.g.files.changed, false)
  b.exec(reopened, "INSERT INTO items(body) SELECT body FROM items", SQLITE_CONSTRAINT)
  assert.equal(b.g.files.changed, false)
  b.exec(reopened, "INSERT INTO items(body,data) VALUES(NULL,X'')")
  await b.flush()
  const c = await launch(t, profile)
  const reader = c.open(path, SQLITE_OPEN_READONLY)
  assert.deepEqual(c.query(reader, 'SELECT id,body,data,label FROM items WHERE body IS NULL'),
    [[9007199254740994n, null, new Uint8Array(), 'ready']])
  c.exec(reader, 'DELETE FROM items', SQLITE_READONLY)
  c.exec(reader, 'PRAGMA user_version=8', SQLITE_READONLY)
  assert.equal(c.g.files.changed, false)
  const other = await launch(t, profile, { ...app, revision: '2' })
  other.open(path, SQLITE_OPEN_READONLY, SQLITE_CANTOPEN)
  await c.disk.clear()
  const cleared = await launch(t, profile)
  cleared.open(path, SQLITE_OPEN_READONLY, SQLITE_CANTOPEN)
})

test('only successful outer commits reach other connections, guest files and fresh VMs', async t => {
  const profile = crypto.randomUUID()
  const a = await launch(t, profile)
  const writer = a.open(), reader = a.open(url, SQLITE_OPEN_READWRITE)
  a.exec(writer, "CREATE TABLE data(v TEXT); INSERT INTO data VALUES('first')")
  await a.flush()
  const saved = a.g.files.get(url)
  a.exec(writer, "BEGIN IMMEDIATE; UPDATE data SET v='private'; PRAGMA user_version=8")
  assert.equal(a.sql('get_autocommit', writer), 0)
  assert.deepEqual(a.query(writer, 'SELECT * FROM data'), [['private']])
  assert.deepEqual(a.query(reader, 'SELECT * FROM data'), [['first']])
  a.exec(reader, 'BEGIN IMMEDIATE', SQLITE_BUSY)
  a.exec(reader, "UPDATE data SET v='race'", SQLITE_BUSY)
  a.exec(writer, 'BEGIN', SQLITE_ERROR)
  assert.equal(a.g.files.changed, false)
  // Saving a different file must not accidentally include uncommitted rows.
  a.g.files.set('/guest/Documents/plain', Uint8Array.of(5))
  await a.flush()
  const early = await launch(t, profile)
  const before = early.open(path, SQLITE_OPEN_READONLY)
  assert.deepEqual(early.query(before, 'SELECT * FROM data'), [['first']])
  assert.deepEqual(early.query(before, 'PRAGMA user_version'), [[0n]])
  a.exec(writer, 'ROLLBACK')
  assert.equal(a.g.files.get(url), saved)
  assert.equal(a.sql('get_autocommit', writer), 1)

  a.exec(writer, `
    SAVEPOINT first;
    UPDATE data SET v='committed';
    SAVEPOINT inner;
    DELETE FROM data;
    ROLLBACK TO inner;
    INSERT INTO data VALUES('discard');
    ROLLBACK TO inner;
    RELEASE inner;
  `)
  assert.equal(a.g.files.changed, false)
  assert.deepEqual(a.query(reader, 'SELECT * FROM data'), [['first']])
  a.exec(writer, 'RELEASE first')
  assert.deepEqual(a.query(reader, 'SELECT * FROM data'), [['committed']])
  assert.equal(a.g.files.changed, true)
  await a.flush()
  a.exec(writer, "BEGIN; INSERT INTO data VALUES('abandoned')")
  assert.equal(a.sql('close_v2', writer), SQLITE_OK)
  a.exec(reader, 'BEGIN IMMEDIATE; COMMIT')
  a.exec(reader, 'CREATE TABLE IF NOT EXISTS data(v TEXT); DELETE FROM data WHERE v IS NULL')
  assert.equal(a.g.files.changed, false)
  const after = await launch(t, profile)
  assert.deepEqual(after.query(after.open(), 'SELECT * FROM data'), [['committed']])
})

test('a stale read transaction cannot overwrite a newer committed database', async t => {
  const a = await launch(t)
  const writer = a.open(), reader = a.open()
  a.exec(writer, "CREATE TABLE data(v TEXT); INSERT INTO data VALUES('first')")
  a.exec(reader, 'BEGIN')
  assert.deepEqual(a.query(reader, 'SELECT * FROM data'), [['first']])
  a.exec(writer, "UPDATE data SET v='newer'")
  assert.deepEqual(a.query(reader, 'SELECT * FROM data'), [['first']])
  a.exec(reader, "UPDATE data SET v='stale'", SQLITE_BUSY)
  a.exec(reader, 'ROLLBACK')
  assert.deepEqual(a.query(reader, 'SELECT * FROM data'), [['newer']])
})

test('memory, scratch databases, and TEMP schema do not enter a restored store', async t => {
  const profile = crypto.randomUUID()
  const a = await launch(t, profile)
  for (const [name, flags] of [
    [':memory:', create], ['', create], ['/guest/tmp/a', create], ['/tmp/b', create],
    ['file:ephemeral?mode=memory', create | SQLITE_OPEN_URI], ['memory', create | SQLITE_OPEN_MEMORY],
  ]) {
    const db = a.open(name, flags)
    a.exec(db, 'CREATE TABLE scratch(item); INSERT INTO scratch VALUES (1)')
    a.sql('close', db)
  }
  assert.equal(a.g.files.size, 0)
  const db = a.open()
  a.exec(db, `
    CREATE TEMP TABLE draft(item);
    INSERT INTO draft VALUES('temporary');
    CREATE INDEX lookup ON draft(item);
    CREATE TEMP VIEW preview AS SELECT * FROM draft;
    CREATE TABLE kept AS SELECT * FROM draft;
  `)
  await a.flush()
  const b = await launch(t, profile)
  const next = b.open()
  assert.deepEqual(b.query(next, 'SELECT name FROM sqlite_master'), [['kept']])
  assert.deepEqual(b.query(next, 'SELECT * FROM kept'), [['temporary']])
})

test('FileManager copy, move, removal and replacement invalidate cached database files', async t => {
  const a = await launch(t)
  const { g, send } = a
  const fm = send(g.symbol('_OBJC_CLASS_$_NSFileManager'), 'defaultManager')
  const source = g.object('NSString', path)
  const copy = g.object('NSString', '/guest/Documents/copy.sqlite')
  const moved = g.object('NSString', '/guest/Documents/moved.sqlite')
  const db = a.open()
  a.exec(db, 'CREATE TABLE t(i); INSERT INTO t VALUES(7)')
  assert.equal(send(fm, 'fileExistsAtPath:', source), 1)
  assert.equal(send(fm, 'copyItemAtPath:toPath:error:', source, copy, 0), 1)
  assert.equal(send(fm, 'moveItemAtPath:toPath:error:', copy, moved, 0), 1)
  a.open('/guest/Documents/copy.sqlite', SQLITE_OPEN_READONLY, SQLITE_CANTOPEN)
  const other = a.open('/guest/Documents/moved.sqlite')
  assert.deepEqual(a.query(other, 'SELECT i FROM t'), [[7n]])
  a.exec(other, 'UPDATE t SET i=8')
  assert.deepEqual(a.query(db, 'SELECT i FROM t'), [[7n]])
  assert.equal(send(fm, 'removeItemAtPath:error:', source, 0), 1)
  a.exec(db, 'UPDATE t SET i=9', SQLITE_READONLY)
  assert.equal(send(fm, 'fileExistsAtPath:', source), 0)
  const fresh = a.open()
  assert.deepEqual(a.query(fresh, 'SELECT name FROM sqlite_master'), [])
  const foreign = Uint8Array.of(1,2,3,4,5,6)
  g.files.set(url, foreign)
  const failed = a.open(path, create, SQLITE_NOTADB)
  a.exec(failed, 'CREATE TABLE lost(n)', SQLITE_NOTADB)
  assert.equal(g.files.get(url), foreign)
  const damaged = encode({ format: 'web-sim.sqlite/1', tables: [] })
  g.files.set(url, damaged)
  a.open(path, create, SQLITE_CORRUPT)
  assert.equal(g.files.get(url), damaged)
  a.open('/guest/../app/Bundle.sqlite', create, SQLITE_CANTOPEN)
})

test('a failed RETURNING expression never leaks a write into a later commit', async t => {
  const profile = crypto.randomUUID()
  const a = await launch(t, profile)
  const db = a.open(), peer = a.open()
  a.exec(db, "CREATE TABLE edits(id INTEGER PRIMARY KEY, v TEXT); INSERT INTO edits(v) VALUES('first')")
  await a.flush()
  const original = a.g.files.get(url)
  for (const write of ["INSERT INTO edits(v) VALUES('no')", "UPDATE edits SET v='no'", 'DELETE FROM edits']) {
    a.exec(db, write + " RETURNING v LIKE 'a%' ESCAPE 'bad'", SQLITE_ERROR)
    for (const reader of [db, peer]) {
      assert.deepEqual(a.query(reader, 'SELECT * FROM edits'), [[1n, 'first']])
    }
    assert.equal(a.g.files.get(url), original)
    assert.equal(a.g.files.changed, false)
  }
  a.exec(db, "BEGIN; INSERT INTO edits(v) VALUES('second')")
  a.exec(db, "UPDATE edits SET v='no' RETURNING 'v' LIKE 'x' ESCAPE 'bad'", SQLITE_ERROR)
  a.exec(db, 'COMMIT')
  await a.flush()
  const b = await launch(t, profile)
  assert.deepEqual(b.query(b.open(), 'SELECT * FROM edits ORDER BY id'), [[1n, 'first'], [2n, 'second']])
})

test('TEMP objects belong only to their connection and never dirty the main guest file', async t => {
  const a = await launch(t)
  const writer = a.open(), peer = a.open()
  a.exec(writer, 'CREATE TABLE main_table(k INTEGER)')
  await a.flush()
  const bytes = a.g.files.get(url)
  a.exec(writer, `
    CREATE TABLE temp.cache(k TEXT);
    CREATE INDEX cache_key ON cache(k);
    CREATE TEMP VIEW temp_view AS SELECT * FROM cache;
    INSERT INTO cache VALUES('note');
    BEGIN; UPDATE cache SET k='discard'; ROLLBACK;
  `)
  assert.deepEqual(a.query(writer, 'SELECT * FROM temp_view'), [['note']])
  assert.deepEqual(a.query(writer, 'SELECT name FROM sqlite_master'), [['main_table']])
  const temporary = [['cache'], ['cache_key'], ['temp_view']]
  for (const schema of ['temp.sqlite_master', 'temp.sqlite_schema', 'sqlite_temp_master', 'sqlite_temp_schema']) {
    assert.deepEqual(a.query(writer, `SELECT name FROM ${schema} ORDER BY name`), temporary)
  }
  assert.deepEqual(a.query(peer, 'SELECT name FROM sqlite_temp_schema'), [])
  a.exec(peer, 'SELECT * FROM cache', SQLITE_ERROR)
  a.exec(peer, 'SELECT * FROM temp_view', SQLITE_ERROR)
  assert.equal(a.g.files.get(url), bytes)
  assert.equal(a.g.files.changed, false)
  a.exec(peer, 'INSERT INTO main_table VALUES(7)')
  assert.deepEqual(a.query(writer, 'SELECT * FROM main_table'), [[7n]])
  a.exec(writer, 'INSERT INTO main_table VALUES(8)')
  assert.deepEqual(a.query(writer, 'SELECT * FROM cache'), [['note']])
  assert.deepEqual(a.query(peer, 'SELECT * FROM main_table ORDER BY k'), [[7n], [8n]])
  a.exec(peer, 'SELECT * FROM cache', SQLITE_ERROR)
  assert.equal(a.sql('close', writer), SQLITE_OK)
  const reopened = a.open(path, SQLITE_OPEN_READONLY)
  a.exec(reopened, 'SELECT * FROM cache', SQLITE_ERROR)
  a.exec(reopened, 'CREATE TEMP TABLE tmp(k INTEGER); INSERT INTO tmp VALUES(42)')
  assert.deepEqual(a.query(reopened, 'SELECT * FROM tmp'), [[42n]])
  a.exec(reopened, 'DELETE FROM main_table', SQLITE_READONLY)
})

test('URI access modes, Foundation path spelling and partial unique index semantics survive reopening', async t => {
  const profile = crypto.randomUUID()
  const a = await launch(t, profile)
  const file = '/guest/Documents/Plan+Notes,☃:v1.sqlite'
  const canonical = 'file:///guest/Documents/Plan+Notes,%E2%98%83:v1.sqlite'
  const flags = create | SQLITE_OPEN_URI
  a.open(canonical + '?mode=rw', flags, SQLITE_CANTOPEN)
  a.open(canonical + '?mode=ro', flags, SQLITE_CANTOPEN)
  a.open(canonical + '?mode=invalid', flags, SQLITE_ERROR)
  assert.equal(a.g.files.size, 0)
  const db = a.open(canonical + '?mode=rwc', flags)
  a.exec(db, `
    CREATE TABLE keys(k TEXT, enabled INTEGER);
    CREATE UNIQUE INDEX live_keys ON keys(k COLLATE NOCASE) WHERE enabled = '1';
    INSERT INTO keys VALUES('Apple',1);
  `)
  assert.ok(a.g.files.has(canonical))
  await a.flush()
  const b = await launch(t, profile)
  const readOnly = b.open(canonical + '?mode=ro', flags)
  b.exec(readOnly, 'DELETE FROM keys', SQLITE_READONLY)
  const writer = b.open(file, SQLITE_OPEN_READWRITE)
  b.exec(writer, "INSERT INTO keys VALUES('APPLE',1)", SQLITE_CONSTRAINT)
  b.exec(writer, "INSERT INTO keys VALUES('APPLE',0)")
  assert.deepEqual(b.query(readOnly, 'SELECT * FROM keys ORDER BY enabled'), [['APPLE', 0n], ['Apple', 1n]])
  assert.equal(b.g.files.size, 1)
})

test('ARM64 prepare returns the UTF-8 tail before parsing a later invalid statement', async t => {
  const a = await launch(t)
  const db = a.open(':memory:')
  const first = " ; /* ; */ SELECT '📝;''x', ?3, :値, ?3, :値, ?;"
  const sql = a.g.cstring(first + ' SELECT !')
  const out = a.g.alloc(8), tail = a.g.alloc(8)
  assert.equal(a.sql('prepare_v2', db, sql, 0xffffffff, out, tail), SQLITE_OK)
  assert.equal(a.g.ptr(tail) - sql, new TextEncoder().encode(first).length)
  const stmt = a.g.ptr(out)
  assert.equal(a.sql('bind_parameter_count', stmt), 5)
  assert.equal(a.g.string(a.sql('bind_parameter_name', stmt, 3)), '?3')
  assert.equal(a.sql('bind_parameter_index', stmt, a.g.cstring('?3')), 3)
  assert.equal(a.sql('bind_parameter_index', stmt, a.g.cstring(':値')), 4)
  assert.equal(a.sql('bind_parameter_name', stmt, 5), 0)
  assert.equal(a.sql('step', stmt), SQLITE_ROW)
  assert.equal(a.g.string(a.sql('column_text', stmt, 0)), "📝;'x")
  assert.equal(a.sql('finalize', stmt), SQLITE_OK)
  assert.equal(a.sql('prepare_v2', db, a.g.ptr(tail), 0xffffffff, out, 0), SQLITE_ERROR)
  assert.equal(a.g.ptr(out), 0)
  a.exec(db, "CREATE TABLE t(v); INSERT INTO t VALUES('ok;'); INSERT INTO t VALUES('unterminated)", SQLITE_ERROR)
  assert.deepEqual(a.query(db, 'SELECT * FROM t'), [['ok;']])
})
