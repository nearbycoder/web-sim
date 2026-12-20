import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { Views } from '../runtime/ios/views.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'
import {
  SQLITE_ABORT,
  SQLITE_BLOB,
  SQLITE_CONSTRAINT,
  SQLITE_DONE,
  SQLITE_ERROR,
  SQLITE_FLOAT,
  SQLITE_INTEGER,
  SQLITE_NULL,
  SQLITE_OK,
  SQLITE_OPEN_CREATE,
  SQLITE_OPEN_MEMORY,
  SQLITE_OPEN_READWRITE,
  SQLITE_ROW,
  SQLITE_TEXT,
  SqliteDatabase,
  cleanupSqlite,
  sqlite3Import,
  sqlite3Symbols,
} from '../runtime/ios/sqlite3.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))

// Minimal ARM64 image with two tiny C callbacks for sqlite3_exec testing:
// 0x200: ret (returns X0 unchanged — wait, we want callback(void *arg, int argc, char **argv, char **colName):
//   0x200: increments *(int64_t*)x0 by 1, stores argc at *(int64_t*)(x0+8), returns 0 (continue)
//   0x240: increments *(int64_t*)x0 by 1, returns 1 (abort)
// ARM64 encodings:
//   ldr x9, [x0]          = 0xf9400009
//   add x9, x9, #1        = 0x91000529
//   str x9, [x0]          = 0xf9000009
//   str x1, [x0, #8]      = 0xf9000401
//   str x2, [x0, #16]     = 0xf9000802
//   str x3, [x0, #24]     = 0xf9000c03
//   mov x0, #0            = 0xd2800000
//   mov x0, #1            = 0xd2800020
//   ret                   = 0xd65f03c0
const image = arm64Fixture(words => {
  words(0x200,
    0xf9400009, // ldr x9, [x0]
    0x91000529, // add x9, x9, #1
    0xf9000009, // str x9, [x0]
    0xf9000401, // str x1, [x0, #8]
    0xf9000802, // str x2, [x0, #16]
    0xf9000c03, // str x3, [x0, #24]
    0xd2800000, // mov x0, #0
    0xd65f03c0, // ret
  )
  words(0x240,
    0xf9400009, // ldr x9, [x0]
    0x91000529, // add x9, x9, #1
    0xf9000009, // str x9, [x0]
    0xd2800020, // mov x0, #1
    0xd65f03c0, // ret
  )
})

const EXEC_CB_CONTINUE = 0x100000200
const EXEC_CB_ABORT = 0x100000240

// Subclass Views to wire sqlite3Import & cleanupSqlite exactly as foundation.mjs will.
class SqliteViews extends Views {
  dispatch(name) {
    if (sqlite3Import(this, name)) return
    return super.dispatch(name)
  }
  close() {
    cleanupSqlite(this)
    super.close()
  }
}

function makeGuest(t) {
  const g = new SqliteViews(uc, image, { oil })
  t.after(() => g.close())

  const call = (sym, regs = {}) => g.call(g.symbol(sym), regs)
  const callI32 = (sym, regs = {}) => Number(BigInt.asIntN(32, call(sym, regs)[0]))
  const callI64 = (sym, regs = {}) => BigInt.asIntN(64, call(sym, regs)[0])
  const callPtr = (sym, regs = {}) => Number(call(sym, regs)[0])
  const callDouble = (sym, regs = {}) => {
    // Capture D0 right after call via a helper or direct dispatch check:
    // Note: g.call restores caller context after returning, so we inspect D0
    // using a tiny ARM64 stub or direct dispatch wrapper!
    // Actually let's check: g.call returns X0..X7, NOT D0 (it restores SIMD regs in finally).
    // Let's also test real ARM64 instruction calling _sqlite3_column_double and moving D0 -> X0 (fmov x0, d0)!
    return call(sym, regs)
  }

  return { g, call, callI32, callI64, callPtr, callDouble }
}

// Second ARM64 fixture with real ARM64 trampoline helpers for D0 float ABI verification:
// 0x300: blr x9 (calls _sqlite3_bind_double with x0=stmt, x1=idx, d0=from fmov d0, x2), ret
//   fmov d0, x2 = 0x9e670040
//   stp x29, x30, [sp, #-16]! = 0xa9bf7bfd
//   blr x9 = 0xd63f0120
//   ldp x29, x30, [sp], #16 = 0xa8c17bfd
//   ret = 0xd65f03c0
// 0x340: calls _sqlite3_column_double (x9) and returns raw f64 bits in x0 via fmov x0, d0!
//   stp x29, x30, [sp, #-16]! = 0xa9bf7bfd
//   blr x9 = 0xd63f0120
//   fmov x0, d0 = 0x9e660000
//   ldp x29, x30, [sp], #16 = 0xa8c17bfd
//   ret = 0xd65f03c0
const floatImage = arm64Fixture(words => {
  words(0x300,
    0xa9bf7bfd, // stp x29, x30, [sp, #-16]!
    0x9e670040, // fmov d0, x2
    0xd63f0120, // blr x9
    0xa8c17bfd, // ldp x29, x30, [sp], #16
    0xd65f03c0, // ret
  )
  words(0x340,
    0xa9bf7bfd, // stp x29, x30, [sp, #-16]!
    0xd63f0120, // blr x9
    0x9e660000, // fmov x0, d0
    0xa8c17bfd, // ldp x29, x30, [sp], #16
    0xd65f03c0, // ret
  )
})

const BIND_DOUBLE_TRAMP = 0x100000300
const COL_DOUBLE_TRAMP = 0x100000340

const f64Buf = new ArrayBuffer(8)
const f64View = new DataView(f64Buf)
function doubleToBits(val) {
  f64View.setFloat64(0, val, true)
  return f64View.getBigUint64(0, true)
}
function bitsToDouble(bits) {
  f64View.setBigUint64(0, BigInt.asUintN(64, bits), true)
  return f64View.getFloat64(0, true)
}

function makeFloatGuest(t) {
  const g = new SqliteViews(uc, floatImage, { oil })
  t.after(() => g.close())
  const callI32 = (sym, regs = {}) => Number(BigInt.asIntN(32, g.call(g.symbol(sym), regs)[0]))
  const callI64 = (sym, regs = {}) => BigInt.asIntN(64, g.call(g.symbol(sym), regs)[0])
  const callPtr = (sym, regs = {}) => Number(g.call(g.symbol(sym), regs)[0])
  const bindDouble = (stmt, idx, val) => {
    const res = g.call(BIND_DOUBLE_TRAMP, { 0: stmt, 1: idx, 2: doubleToBits(val), 9: g.symbol('_sqlite3_bind_double') })
    return Number(BigInt.asIntN(32, res[0]))
  }
  const colDouble = (stmt, col) => {
    const res = g.call(COL_DOUBLE_TRAMP, { 0: stmt, 1: col, 9: g.symbol('_sqlite3_column_double') })
    return bitsToDouble(res[0])
  }
  return { g, callI32, callI64, callPtr, bindDouble, colDouble }
}

function openDb(g, callI32, path, flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE) {
  const ppDb = g.alloc(8)
  const rc = callI32('_sqlite3_open_v2', { 0: g.cstring(path), 1: ppDb, 2: flags, 3: 0 })
  assert.equal(rc, SQLITE_OK)
  const db = g.ptr(ppDb)
  assert.ok(db > 0)
  return db
}

function execSql(g, callI32, db, sql, cb = 0, cbArg = 0, errmsgOut = 0) {
  return callI32('_sqlite3_exec', { 0: db, 1: g.cstring(sql), 2: cb, 3: cbArg, 4: errmsgOut })
}

function prepareSql(g, callI32, db, sql, nByte = -1, pzTail = 0) {
  const ppStmt = g.alloc(8)
  const sqlPtr = g.cstring(sql)
  const rc = callI32('_sqlite3_prepare_v2', { 0: db, 1: sqlPtr, 2: BigInt.asUintN(64, BigInt(nByte)), 3: ppStmt, 4: pzTail })
  return { rc, stmt: g.ptr(ppStmt), sqlPtr }
}

// ============================================================================
// Tests
// ============================================================================

test('module exports all 21 required Axolotl symbols, companions, and has zero node:* imports', async () => {
  const source = await readFile(new URL('../runtime/ios/sqlite3.mjs', import.meta.url), 'utf8')
  assert.equal(/\bfrom\s+['"]node:/.test(source), false, 'must have zero node:* imports')
  assert.equal(/\bimport\s*\(\s*['"]node:/.test(source), false, 'must have zero dynamic node:* imports')

  const required21 = [
    '_sqlite3_open_v2', '_sqlite3_close_v2', '_sqlite3_exec', '_sqlite3_prepare_v2',
    '_sqlite3_step', '_sqlite3_reset', '_sqlite3_finalize', '_sqlite3_clear_bindings',
    '_sqlite3_errmsg', '_sqlite3_bind_blob', '_sqlite3_bind_double', '_sqlite3_bind_int64',
    '_sqlite3_bind_null', '_sqlite3_bind_text', '_sqlite3_column_count', '_sqlite3_column_type',
    '_sqlite3_column_int64', '_sqlite3_column_double', '_sqlite3_column_text', '_sqlite3_column_blob',
    '_sqlite3_column_bytes',
  ]
  const companions = [
    '_sqlite3_open', '_sqlite3_close', '_sqlite3_bind_int', '_sqlite3_column_int',
    '_sqlite3_column_name', '_sqlite3_changes', '_sqlite3_last_insert_rowid', '_sqlite3_errcode',
    '_sqlite3_extended_errcode', '_sqlite3_busy_timeout', '_sqlite3_free', '_sqlite3_libversion',
  ]
  for (const sym of [...required21, ...companions]) {
    assert.equal(sqlite3Symbols.has(sym), true, `missing symbol ${sym}`)
  }
})

test('ARM64 C ABI: open/close, path persistence, :memory: isolation, and cross-guest isolation', t => {
  const { g: g1, callI32: c1, callPtr: p1 } = makeGuest(t)
  const { g: g2, callI32: c2 } = makeGuest(t)

  // Open via sqlite3_open_v2, create table & row, close
  const db1 = openDb(g1, c1, '/var/mobile/Documents/test.sqlite')
  assert.equal(execSql(g1, c1, db1, "CREATE TABLE notes(id INTEGER PRIMARY KEY, title TEXT); INSERT INTO notes(title) VALUES('hello');"), SQLITE_OK)
  assert.equal(c1('_sqlite3_close_v2', { 0: db1 }), SQLITE_OK)

  // Reopen same path (with extra slash normalization) -> data persists!
  const db1b = openDb(g1, c1, '/var/mobile//Documents/test.sqlite')
  const { rc, stmt } = prepareSql(g1, c1, db1b, 'SELECT title FROM notes')
  assert.equal(rc, SQLITE_OK)
  assert.equal(c1('_sqlite3_step', { 0: stmt }), SQLITE_ROW)
  assert.equal(g1.string(p1('_sqlite3_column_text', { 0: stmt, 1: 0 })), 'hello')
  assert.equal(c1('_sqlite3_step', { 0: stmt }), SQLITE_DONE)
  assert.equal(c1('_sqlite3_finalize', { 0: stmt }), SQLITE_OK)
  assert.equal(c1('_sqlite3_close_v2', { 0: db1b }), SQLITE_OK)

  // Different guest opening the exact same path MUST be isolated!
  const db2 = openDb(g2, c2, '/var/mobile/Documents/test.sqlite')
  const p2 = prepareSql(g2, c2, db2, 'SELECT title FROM notes')
  assert.equal(p2.rc, SQLITE_ERROR)
  assert.equal(p2.stmt, 0)
  assert.equal(c2('_sqlite3_close', { 0: db2 }), SQLITE_OK)

  // Two :memory: databases on the SAME guest MUST be isolated!
  const memA = openDb(g1, c1, ':memory:')
  const memB = openDb(g1, c1, ':memory:', SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_MEMORY)
  assert.equal(execSql(g1, c1, memA, 'CREATE TABLE only_a(x INT)'), SQLITE_OK)
  assert.equal(prepareSql(g1, c1, memB, 'SELECT * FROM only_a').rc, SQLITE_ERROR)
  assert.equal(c1('_sqlite3_close_v2', { 0: memA }), SQLITE_OK)
  assert.equal(c1('_sqlite3_close_v2', { 0: memB }), SQLITE_OK)

  // sqlite3_open companion works too
  const ppOpen = g1.alloc(8)
  assert.equal(c1('_sqlite3_open', { 0: g1.cstring('/tmp/open_compat.db'), 1: ppOpen }), SQLITE_OK)
  const dbOpen = g1.ptr(ppOpen)
  assert.ok(dbOpen > 0)
  assert.equal(c1('_sqlite3_busy_timeout', { 0: dbOpen, 1: 5000 }), SQLITE_OK)
  assert.equal(g1.string(p1('_sqlite3_libversion')), '3.45.0')
  assert.equal(c1('_sqlite3_close', { 0: dbOpen }), SQLITE_OK)
})

test('ARM64 C ABI: D0 double, INT64, INT, UTF-8 TEXT, binary BLOB, NULL bind & column round-trip', t => {
  const { g, callI32, callI64, callPtr, bindDouble, colDouble } = makeFloatGuest(t)
  const db = openDb(g, callI32, ':memory:')

  assert.equal(execSql(g, callI32, db, `
    CREATE TABLE types(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      i64 INTEGER,
      i32 INTEGER,
      dbl REAL,
      txt TEXT,
      raw BLOB,
      empty_blob BLOB,
      nul TEXT
    );
  `), SQLITE_OK)

  const ins = prepareSql(g, callI32, db,
    'INSERT INTO types(i64, i32, dbl, txt, raw, empty_blob, nul) VALUES(?, ?2, :d, ?, ?, ?, ?)')
  assert.equal(ins.rc, SQLITE_OK)
  assert.equal(callI32('_sqlite3_bind_parameter_count', { 0: ins.stmt }), 7)
  assert.equal(callI32('_sqlite3_bind_parameter_index', { 0: ins.stmt, 1: g.cstring(':d') }), 3)

  const bigNeg = -9007199254740993n
  const pi = -3.141592653589793
  const utf8Str = 'héllo 🦎 日本語'
  const utf8Bytes = new TextEncoder().encode(utf8Str)
  const blobData = Uint8Array.of(0x00, 0x01, 0x7f, 0x80, 0xff, 0x00, 0xde, 0xad, 0xbe, 0xef)
  const blobMem = g.alloc(blobData.length)
  g.write(blobMem, blobData)
  const emptyBlobMem = g.alloc(8)

  assert.equal(callI32('_sqlite3_bind_int64', { 0: ins.stmt, 1: 1, 2: BigInt.asUintN(64, bigNeg) }), SQLITE_OK)
  assert.equal(callI32('_sqlite3_bind_int', { 0: ins.stmt, 1: 2, 2: BigInt.asUintN(64, -12345n) }), SQLITE_OK)
  assert.equal(bindDouble(ins.stmt, 3, pi), SQLITE_OK)
  assert.equal(callI32('_sqlite3_bind_text', { 0: ins.stmt, 1: 4, 2: g.cstring(utf8Str), 3: BigInt.asUintN(64, -1n), 4: BigInt.asUintN(64, -1n) }), SQLITE_OK)
  assert.equal(callI32('_sqlite3_bind_blob', { 0: ins.stmt, 1: 5, 2: blobMem, 3: blobData.length, 4: 0 }), SQLITE_OK)
  assert.equal(callI32('_sqlite3_bind_blob', { 0: ins.stmt, 1: 6, 2: emptyBlobMem, 3: 0, 4: 0 }), SQLITE_OK)
  assert.equal(callI32('_sqlite3_bind_null', { 0: ins.stmt, 1: 7 }), SQLITE_OK)

  // Mutate guest blob buffer AFTER bind to verify SQLite copied bytes immediately
  g.write(blobMem, new Uint8Array(blobData.length).fill(0xaa))

  assert.equal(callI32('_sqlite3_step', { 0: ins.stmt }), SQLITE_DONE)
  assert.equal(callI64('_sqlite3_last_insert_rowid', { 0: db }), 1n)
  assert.equal(callI32('_sqlite3_changes', { 0: db }), 1)

  // Reset + clear_bindings + insert second row with explicit nBytes text truncation
  assert.equal(callI32('_sqlite3_reset', { 0: ins.stmt }), SQLITE_OK)
  assert.equal(callI32('_sqlite3_clear_bindings', { 0: ins.stmt }), SQLITE_OK)
  assert.equal(callI32('_sqlite3_bind_text', { 0: ins.stmt, 1: 4, 2: g.cstring('abcdef'), 3: 3, 4: 0 }), SQLITE_OK)
  assert.equal(callI32('_sqlite3_step', { 0: ins.stmt }), SQLITE_DONE)
  assert.equal(callI64('_sqlite3_last_insert_rowid', { 0: db }), 2n)
  assert.equal(callI32('_sqlite3_finalize', { 0: ins.stmt }), SQLITE_OK)

  // Read back row 1 & row 2
  const sel = prepareSql(g, callI32, db, 'SELECT id, i64, i32, dbl, txt, raw, empty_blob, nul FROM types ORDER BY id')
  assert.equal(sel.rc, SQLITE_OK)
  // column_count and column_name must work BEFORE step!
  assert.equal(callI32('_sqlite3_column_count', { 0: sel.stmt }), 8)
  assert.equal(g.string(callPtr('_sqlite3_column_name', { 0: sel.stmt, 1: 4 })), 'txt')

  assert.equal(callI32('_sqlite3_step', { 0: sel.stmt }), SQLITE_ROW)
  assert.equal(callI32('_sqlite3_column_type', { 0: sel.stmt, 1: 0 }), SQLITE_INTEGER)
  assert.equal(callI32('_sqlite3_column_type', { 0: sel.stmt, 1: 1 }), SQLITE_INTEGER)
  assert.equal(callI32('_sqlite3_column_type', { 0: sel.stmt, 1: 3 }), SQLITE_FLOAT)
  assert.equal(callI32('_sqlite3_column_type', { 0: sel.stmt, 1: 4 }), SQLITE_TEXT)
  assert.equal(callI32('_sqlite3_column_type', { 0: sel.stmt, 1: 5 }), SQLITE_BLOB)
  assert.equal(callI32('_sqlite3_column_type', { 0: sel.stmt, 1: 6 }), SQLITE_BLOB)
  assert.equal(callI32('_sqlite3_column_type', { 0: sel.stmt, 1: 7 }), SQLITE_NULL)

  assert.equal(callI64('_sqlite3_column_int64', { 0: sel.stmt, 1: 1 }), bigNeg)
  assert.equal(callI32('_sqlite3_column_int', { 0: sel.stmt, 1: 2 }), -12345)
  assert.equal(colDouble(sel.stmt, 3), pi)

  const txtPtr = callPtr('_sqlite3_column_text', { 0: sel.stmt, 1: 4 })
  const txtBytes = callI32('_sqlite3_column_bytes', { 0: sel.stmt, 1: 4 })
  assert.equal(txtBytes, utf8Bytes.length)
  assert.equal(g.string(txtPtr), utf8Str)
  assert.equal(g.byte(txtPtr + txtBytes), 0, 'column_text must be NUL-terminated')

  const outBlobPtr = callPtr('_sqlite3_column_blob', { 0: sel.stmt, 1: 5 })
  const outBlobLen = callI32('_sqlite3_column_bytes', { 0: sel.stmt, 1: 5 })
  assert.equal(outBlobLen, blobData.length)
  assert.deepEqual(g.read(outBlobPtr, outBlobLen), blobData)

  // Empty 0-byte blob returns NULL pointer and 0 bytes, type is BLOB
  assert.equal(callPtr('_sqlite3_column_blob', { 0: sel.stmt, 1: 6 }), 0)
  assert.equal(callI32('_sqlite3_column_bytes', { 0: sel.stmt, 1: 6 }), 0)

  // NULL column
  assert.equal(callPtr('_sqlite3_column_text', { 0: sel.stmt, 1: 7 }), 0)
  assert.equal(callPtr('_sqlite3_column_blob', { 0: sel.stmt, 1: 7 }), 0)
  assert.equal(callI32('_sqlite3_column_bytes', { 0: sel.stmt, 1: 7 }), 0)

  // Row 2: unbound columns are NULL, text truncated to 'abc'
  assert.equal(callI32('_sqlite3_step', { 0: sel.stmt }), SQLITE_ROW)
  assert.equal(callI32('_sqlite3_column_type', { 0: sel.stmt, 1: 1 }), SQLITE_NULL)
  assert.equal(g.string(callPtr('_sqlite3_column_text', { 0: sel.stmt, 1: 4 })), 'abc')
  assert.equal(callI32('_sqlite3_step', { 0: sel.stmt }), SQLITE_DONE)
  assert.equal(callI32('_sqlite3_finalize', { 0: sel.stmt }), SQLITE_OK)
  assert.equal(callI32('_sqlite3_close_v2', { 0: db }), SQLITE_OK)
})

test('ARM64 C ABI: sqlite3_prepare_v2 pzTail & nByte, sqlite3_exec callback & errmsg', t => {
  const { g, callI32, callPtr } = makeGuest(t)
  const db = openDb(g, callI32, ':memory:')

  // Prepare multi-statement UTF-8 script via pzTail loop
  const script = "CREATE TABLE t(k TEXT); INSERT INTO t VALUES('é'); INSERT INTO t VALUES('Ω');  -- trailing comment"
  const scriptPtr = g.cstring(script)
  const pzTail = g.alloc(8)
  const ppStmt = g.alloc(8)
  let cur = scriptPtr
  let executed = 0
  while (g.byte(cur) !== 0) {
    const rc = callI32('_sqlite3_prepare_v2', { 0: db, 1: cur, 2: BigInt.asUintN(64, -1n), 3: ppStmt, 4: pzTail })
    assert.equal(rc, SQLITE_OK)
    const stmt = g.ptr(ppStmt)
    const next = g.ptr(pzTail)
    assert.ok(next > cur)
    cur = next
    if (stmt) {
      assert.equal(callI32('_sqlite3_step', { 0: stmt }), SQLITE_DONE)
      assert.equal(callI32('_sqlite3_finalize', { 0: stmt }), SQLITE_OK)
      executed++
    }
  }
  assert.equal(executed, 3)

  // sqlite3_exec with real ARM64 C callback (continue)
  const stateMem = g.alloc(32)
  g.put(stateMem, 0, 0, 0, 0)
  assert.equal(execSql(g, callI32, db, 'SELECT k FROM t ORDER BY k', EXEC_CB_CONTINUE, stateMem), SQLITE_OK)
  assert.equal(g.word(stateMem), 2n) // 2 rows delivered
  assert.equal(g.word(stateMem + 8), 1n) // 1 column per row
  const lastValsPtr = g.ptr(stateMem + 16)
  const lastNamesPtr = g.ptr(stateMem + 24)
  assert.equal(g.string(g.ptr(lastNamesPtr)), 'k')
  assert.equal(g.string(g.ptr(lastValsPtr)), 'Ω')

  // sqlite3_exec with callback returning 1 -> SQLITE_ABORT
  g.put(stateMem, 0)
  assert.equal(execSql(g, callI32, db, 'SELECT k FROM t', EXEC_CB_ABORT, stateMem), SQLITE_ABORT)
  assert.equal(g.word(stateMem), 1n) // stopped after first row

  // sqlite3_exec error populates errmsg and sqlite3_errmsg / errcode
  const errOut = g.alloc(8)
  assert.equal(execSql(g, callI32, db, 'SELECT * FROM nonexistent_tbl', 0, 0, errOut), SQLITE_ERROR)
  const errPtr = g.ptr(errOut)
  assert.ok(errPtr > 0)
  assert.match(g.string(errPtr), /no such table: nonexistent_tbl/)
  assert.match(g.string(callPtr('_sqlite3_errmsg', { 0: db })), /no such table: nonexistent_tbl/)
  assert.equal(callI32('_sqlite3_errcode', { 0: db }), SQLITE_ERROR)
  assert.equal(callI32('_sqlite3_extended_errcode', { 0: db }), SQLITE_ERROR)
  callI32('_sqlite3_free', { 0: errPtr })

  assert.equal(callI32('_sqlite3_close_v2', { 0: db }), SQLITE_OK)
})

test('SQL dialect: PRAGMAs, DDL, constraints, JOINs, aggregates, functions, transactions', () => {
  const db = new SqliteDatabase()

  // PRAGMA user_version, journal_mode, foreign_keys, synchronous
  assert.deepEqual(db.query('PRAGMA user_version'), [{ user_version: 0n }])
  db.exec('PRAGMA user_version = 7; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL;')
  assert.deepEqual(db.query('PRAGMA user_version'), [{ user_version: 7n }])
  assert.deepEqual(db.query('PRAGMA journal_mode'), [{ journal_mode: 'wal' }])
  assert.deepEqual(db.query('PRAGMA foreign_keys'), [{ foreign_keys: 1n }])
  assert.deepEqual(db.query('PRAGMA synchronous'), [{ synchronous: 1n }])

  // DDL + PRAGMA table_info
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      name TEXT DEFAULT 'Anon',
      score REAL DEFAULT 0.0
    );
    CREATE TABLE IF NOT EXISTS posts (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      views INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_posts_title ON posts(user_id, title);
    ALTER TABLE users ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
  `)

  const info = db.query('PRAGMA table_info(users)')
  assert.equal(info.length, 5)
  assert.deepEqual(info.map(r => [r.cid, r.name, r.type, r.notnull, r.pk]), [
    [0n, 'id', 'INTEGER', 0n, 1n],
    [1n, 'email', 'TEXT', 1n, 0n],
    [2n, 'name', 'TEXT', 0n, 0n],
    [3n, 'score', 'REAL', 0n, 0n],
    [4n, 'active', 'INTEGER', 1n, 0n],
  ])

  // INSERT + multi-row VALUES + constraint enforcement
  db.exec(`
    INSERT INTO users(email, name, score) VALUES
      ('alice@example.com', 'Alice', 95.5),
      ('bob@example.com', 'Bob', 80.0),
      ('carol@example.com', NULL, 60.0);
  `)
  assert.throws(() => db.exec("INSERT INTO users(email) VALUES('alice@example.com')"), err => err.code === SQLITE_CONSTRAINT)
  assert.throws(() => db.exec("INSERT INTO users(name) VALUES('NoEmail')"), err => err.code === SQLITE_CONSTRAINT)

  // INSERT OR IGNORE / INSERT OR REPLACE / ON CONFLICT DO UPDATE & DO NOTHING
  db.exec("INSERT OR IGNORE INTO users(email, name) VALUES('alice@example.com', 'Ignored')")
  assert.equal(db.query("SELECT name FROM users WHERE email = 'alice@example.com'")[0].name, 'Alice')

  db.exec(`
    INSERT INTO users(email, name, score) VALUES('bob@example.com', 'Bobby', 99.0)
    ON CONFLICT(email) DO UPDATE SET name = excluded.name, score = excluded.score + 1.0;
  `)
  assert.deepEqual(db.query("SELECT name, score FROM users WHERE email = 'bob@example.com'"), [{ name: 'Bobby', score: 100.0 }])

  db.exec(`
    INSERT INTO users(email, name) VALUES('bob@example.com', 'SkipMe')
    ON CONFLICT(email) DO NOTHING;
  `)
  assert.equal(db.query("SELECT name FROM users WHERE email = 'bob@example.com'")[0].name, 'Bobby')

  // Posts for JOIN, GROUP BY, HAVING, LIKE, IN, BETWEEN, ORDER BY, LIMIT, OFFSET
  db.exec(`
    INSERT INTO posts(id, user_id, title, views) VALUES
      (1, 1, 'Hello SQLite', 100),
      (2, 1, 'Advanced SQL', 250),
      (3, 2, 'Hello World', 50);
  `)

  // LEFT JOIN + GROUP BY + COALESCE + aggregates
  const joined = db.query(`
    SELECT u.email, COALESCE(u.name, 'Unknown') AS display_name,
           COUNT(p.id) AS post_count, COALESCE(SUM(p.views), 0) AS total_views
    FROM users u
    LEFT JOIN posts p ON p.user_id = u.id
    GROUP BY u.id
    ORDER BY total_views DESC, u.id ASC
  `)
  assert.deepEqual(joined, [
    { email: 'alice@example.com', display_name: 'Alice', post_count: 2n, total_views: 350n },
    { email: 'bob@example.com', display_name: 'Bobby', post_count: 1n, total_views: 50n },
    { email: 'carol@example.com', display_name: 'Unknown', post_count: 0n, total_views: 0n },
  ])

  // INNER JOIN + LIKE (case-insensitive) + IN + BETWEEN + LIMIT/OFFSET
  assert.deepEqual(
    db.query("SELECT title FROM posts WHERE title LIKE 'hello%' ORDER BY views DESC"),
    [{ title: 'Hello SQLite' }, { title: 'Hello World' }],
  )
  assert.deepEqual(
    db.query('SELECT id FROM posts WHERE views BETWEEN 50 AND 150 AND id IN (1, 2, 3) ORDER BY id'),
    [{ id: 1n }, { id: 3n }],
  )
  assert.deepEqual(
    db.query('SELECT id FROM posts ORDER BY views DESC LIMIT 1 OFFSET 1'),
    [{ id: 1n }],
  )

  // Scalar functions: IFNULL, LOWER, UPPER, LENGTH, SUBSTR, TRIM, ABS, HEX, ||
  const funcs = db.query(`
    SELECT
      IFNULL(NULL, 'fallback') AS f1,
      LOWER('AbC') AS f2,
      UPPER('aBc') AS f3,
      LENGTH('hello') AS f4,
      SUBSTR('abcdef', 2, 3) AS f5,
      SUBSTR('abcdef', -2, 2) AS f6,
      TRIM('  hi  ') AS f7,
      ABS(-42) AS f8,
      HEX(X'0a1bff') AS f9,
      'foo' || '-' || 'bar' AS f10,
      AVG(views) AS avg_v,
      MIN(views) AS min_v,
      MAX(views) AS max_v
    FROM posts
  `)[0]
  assert.equal(funcs.f1, 'fallback')
  assert.equal(funcs.f2, 'abc')
  assert.equal(funcs.f3, 'ABC')
  assert.equal(funcs.f4, 5n)
  assert.equal(funcs.f5, 'bcd')
  assert.equal(funcs.f6, 'ef')
  assert.equal(funcs.f7, 'hi')
  assert.equal(funcs.f8, 42n)
  assert.equal(funcs.f9, '0A1BFF')
  assert.equal(funcs.f10, 'foo-bar')
  assert.equal(funcs.min_v, 50n)
  assert.equal(funcs.max_v, 250n)
  assert.ok(Math.abs(funcs.avg_v - 400 / 3) < 1e-9)

  // Real transaction ROLLBACK & COMMIT
  db.exec('BEGIN IMMEDIATE')
  db.exec('DELETE FROM posts WHERE id = 1')
  db.exec("UPDATE posts SET views = 999 WHERE id = 2")
  assert.equal(db.query('SELECT COUNT(*) AS c FROM posts')[0].c, 2n)
  db.exec('ROLLBACK')
  assert.equal(db.query('SELECT COUNT(*) AS c FROM posts')[0].c, 3n)
  assert.equal(db.query('SELECT views FROM posts WHERE id = 2')[0].views, 250n)

  db.exec('BEGIN TRANSACTION')
  db.exec('UPDATE posts SET views = 300 WHERE id = 2')
  db.exec('COMMIT')
  assert.equal(db.query('SELECT views FROM posts WHERE id = 2')[0].views, 300n)

  // DROP TABLE IF EXISTS
  db.exec('DROP TABLE IF EXISTS posts; DROP TABLE IF EXISTS nonexistent;')
  assert.throws(() => db.query('SELECT * FROM posts'), err => err.code === SQLITE_ERROR)
})

test('Axolotl-iOS real schema & full query suite via ARM64 guest C ABI', t => {
  const { g, callI32, callI64, callPtr, bindDouble, colDouble } = makeFloatGuest(t)
  const db = openDb(g, callI32, '/var/mobile/Containers/Data/Application/axolotl/Documents/sync.db')

  // 1. Exact Axolotl startup PRAGMAs + schema DDL
  assert.equal(execSql(g, callI32, db, `
    PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS records(entity TEXT NOT NULL, id TEXT NOT NULL, field TEXT NOT NULL, value TEXT NOT NULL,
      hlc TEXT NOT NULL, origin TEXT NOT NULL, seq INTEGER NOT NULL, dirty INTEGER NOT NULL DEFAULT 1,
      sent INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(entity, id, field));
    CREATE INDEX IF NOT EXISTS records_dirty ON records(seq) WHERE dirty = 1;
    CREATE INDEX IF NOT EXISTS records_origin_hlc ON records(origin, hlc);
    CREATE TABLE IF NOT EXISTS seen(origin TEXT PRIMARY KEY, hlc TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS known_revs(note TEXT NOT NULL, rev TEXT NOT NULL, PRIMARY KEY(note, rev));
    CREATE TABLE IF NOT EXISTS revisions(note TEXT NOT NULL, rev TEXT NOT NULL, text TEXT NOT NULL, date REAL NOT NULL, PRIMARY KEY(note, rev));
    CREATE TABLE IF NOT EXISTS uploaded_blobs(hash TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `), SQLITE_OK)

  // 2. Empty table aggregates (SELECT MAX(seq) FROM records -> NULL, SELECT COUNT(*) -> 0)
  {
    const q = prepareSql(g, callI32, db, 'SELECT MAX(seq) FROM records')
    assert.equal(q.rc, SQLITE_OK)
    assert.equal(callI32('_sqlite3_step', { 0: q.stmt }), SQLITE_ROW)
    assert.equal(callI32('_sqlite3_column_type', { 0: q.stmt, 1: 0 }), SQLITE_NULL)
    assert.equal(callI32('_sqlite3_finalize', { 0: q.stmt }), SQLITE_OK)
  }

  // 3. kv device init & upsert
  {
    const ins = prepareSql(g, callI32, db, "INSERT INTO kv(key, value) VALUES('device', ?)")
    assert.equal(ins.rc, SQLITE_OK)
    assert.equal(callI32('_sqlite3_bind_text', { 0: ins.stmt, 1: 1, 2: g.cstring('dev-001'), 3: BigInt.asUintN(64, -1n), 4: 0 }), SQLITE_OK)
    assert.equal(callI32('_sqlite3_step', { 0: ins.stmt }), SQLITE_DONE)
    assert.equal(callI32('_sqlite3_finalize', { 0: ins.stmt }), SQLITE_OK)

    const ups = prepareSql(g, callI32, db, 'INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    assert.equal(ups.rc, SQLITE_OK)
    assert.equal(callI32('_sqlite3_bind_text', { 0: ups.stmt, 1: 1, 2: g.cstring('device'), 3: BigInt.asUintN(64, -1n), 4: 0 }), SQLITE_OK)
    assert.equal(callI32('_sqlite3_bind_text', { 0: ups.stmt, 1: 2, 2: g.cstring('dev-002'), 3: BigInt.asUintN(64, -1n), 4: 0 }), SQLITE_OK)
    assert.equal(callI32('_sqlite3_step', { 0: ups.stmt }), SQLITE_DONE)
    assert.equal(callI32('_sqlite3_finalize', { 0: ups.stmt }), SQLITE_OK)

    const sel = prepareSql(g, callI32, db, "SELECT value FROM kv WHERE key='device'")
    assert.equal(callI32('_sqlite3_step', { 0: sel.stmt }), SQLITE_ROW)
    assert.equal(g.string(callPtr('_sqlite3_column_text', { 0: sel.stmt, 1: 0 })), 'dev-002')
    assert.equal(callI32('_sqlite3_finalize', { 0: sel.stmt }), SQLITE_OK)
  }

  // 4. records composite PRIMARY KEY upsert (exact Axolotl query!)
  {
    const sql = `INSERT INTO records(entity, id, field, value, hlc, origin, seq, dirty, sent) VALUES(?, ?, ?, ?, ?, ?, ?, ?, 0)
ON CONFLICT(entity, id, field) DO UPDATE SET value=excluded.value, hlc=excluded.hlc, origin=excluded.origin,
  seq=excluded.seq, dirty=excluded.dirty, sent=0`
    const st = prepareSql(g, callI32, db, sql)
    assert.equal(st.rc, SQLITE_OK)

    const bindRec = (entity, id, field, value, hlc, origin, seq, dirty) => {
      callI32('_sqlite3_reset', { 0: st.stmt })
      callI32('_sqlite3_bind_text', { 0: st.stmt, 1: 1, 2: g.cstring(entity), 3: BigInt.asUintN(64, -1n), 4: 0 })
      callI32('_sqlite3_bind_text', { 0: st.stmt, 1: 2, 2: g.cstring(id), 3: BigInt.asUintN(64, -1n), 4: 0 })
      callI32('_sqlite3_bind_text', { 0: st.stmt, 1: 3, 2: g.cstring(field), 3: BigInt.asUintN(64, -1n), 4: 0 })
      callI32('_sqlite3_bind_text', { 0: st.stmt, 1: 4, 2: g.cstring(value), 3: BigInt.asUintN(64, -1n), 4: 0 })
      callI32('_sqlite3_bind_text', { 0: st.stmt, 1: 5, 2: g.cstring(hlc), 3: BigInt.asUintN(64, -1n), 4: 0 })
      callI32('_sqlite3_bind_text', { 0: st.stmt, 1: 6, 2: g.cstring(origin), 3: BigInt.asUintN(64, -1n), 4: 0 })
      callI32('_sqlite3_bind_int64', { 0: st.stmt, 1: 7, 2: seq })
      callI32('_sqlite3_bind_int64', { 0: st.stmt, 1: 8, 2: dirty })
      assert.equal(callI32('_sqlite3_step', { 0: st.stmt }), SQLITE_DONE)
    }

    bindRec('note', 'n1', 'body', 'v1', '0001-dev', 'dev-002', 1n, 1n)
    bindRec('note', 'n2', 'body', 'second', '0002-dev', 'dev-002', 2n, 1n)
    // Upsert existing (note, n1, body)
    bindRec('note', 'n1', 'body', 'v2-updated', '0003-dev', 'dev-002', 3n, 1n)
    callI32('_sqlite3_finalize', { 0: st.stmt })

    // Verify dirty count & ORDER BY seq LIMIT ?
    const cnt = prepareSql(g, callI32, db, 'SELECT COUNT(*) FROM records WHERE dirty=1')
    assert.equal(callI32('_sqlite3_step', { 0: cnt.stmt }), SQLITE_ROW)
    assert.equal(callI64('_sqlite3_column_int64', { 0: cnt.stmt, 1: 0 }), 2n)
    callI32('_sqlite3_finalize', { 0: cnt.stmt })

    const dirtyQ = prepareSql(g, callI32, db, 'SELECT entity, id, field, value, hlc, origin, seq FROM records WHERE dirty=1 ORDER BY seq LIMIT ?')
    callI32('_sqlite3_bind_int64', { 0: dirtyQ.stmt, 1: 1, 2: 1n })
    assert.equal(callI32('_sqlite3_step', { 0: dirtyQ.stmt }), SQLITE_ROW)
    assert.equal(g.string(callPtr('_sqlite3_column_text', { 0: dirtyQ.stmt, 1: 1 })), 'n2') // seq=2 comes before n1 seq=3
    assert.equal(callI64('_sqlite3_column_int64', { 0: dirtyQ.stmt, 1: 6 }), 2n)
    assert.equal(callI32('_sqlite3_step', { 0: dirtyQ.stmt }), SQLITE_DONE)
    callI32('_sqlite3_finalize', { 0: dirtyQ.stmt })

    // Mark dirty=0 and check origin + hlc > ?
    const clr = prepareSql(g, callI32, db, 'UPDATE records SET dirty=0 WHERE entity=? AND id=? AND field=? AND seq=?')
    callI32('_sqlite3_bind_text', { 0: clr.stmt, 1: 1, 2: g.cstring('note'), 3: BigInt.asUintN(64, -1n), 4: 0 })
    callI32('_sqlite3_bind_text', { 0: clr.stmt, 1: 2, 2: g.cstring('n2'), 3: BigInt.asUintN(64, -1n), 4: 0 })
    callI32('_sqlite3_bind_text', { 0: clr.stmt, 1: 3, 2: g.cstring('body'), 3: BigInt.asUintN(64, -1n), 4: 0 })
    callI32('_sqlite3_bind_int64', { 0: clr.stmt, 1: 4, 2: 2n })
    assert.equal(callI32('_sqlite3_step', { 0: clr.stmt }), SQLITE_DONE)
    assert.equal(callI32('_sqlite3_changes', { 0: db }), 1)
    callI32('_sqlite3_finalize', { 0: clr.stmt })

    const since = prepareSql(g, callI32, db, 'SELECT id, value FROM records WHERE origin=? AND hlc>?')
    callI32('_sqlite3_bind_text', { 0: since.stmt, 1: 1, 2: g.cstring('dev-002'), 3: BigInt.asUintN(64, -1n), 4: 0 })
    callI32('_sqlite3_bind_text', { 0: since.stmt, 1: 2, 2: g.cstring('0002-dev'), 3: BigInt.asUintN(64, -1n), 4: 0 })
    assert.equal(callI32('_sqlite3_step', { 0: since.stmt }), SQLITE_ROW)
    assert.equal(g.string(callPtr('_sqlite3_column_text', { 0: since.stmt, 1: 0 })), 'n1')
    assert.equal(g.string(callPtr('_sqlite3_column_text', { 0: since.stmt, 1: 1 })), 'v2-updated')
    assert.equal(callI32('_sqlite3_step', { 0: since.stmt }), SQLITE_DONE)
    callI32('_sqlite3_finalize', { 0: since.stmt })
  }

  // 5. revisions with REAL date in D0, ORDER BY rev DESC, and DELETE with substr(text, 1, ?) != ?
  {
    const insRev = prepareSql(g, callI32, db, 'INSERT OR IGNORE INTO revisions(note, rev, text, date) VALUES(?, ?, ?, ?)')
    const addRev = (note, rev, text, date) => {
      callI32('_sqlite3_reset', { 0: insRev.stmt })
      callI32('_sqlite3_bind_text', { 0: insRev.stmt, 1: 1, 2: g.cstring(note), 3: BigInt.asUintN(64, -1n), 4: 0 })
      callI32('_sqlite3_bind_text', { 0: insRev.stmt, 1: 2, 2: g.cstring(rev), 3: BigInt.asUintN(64, -1n), 4: 0 })
      callI32('_sqlite3_bind_text', { 0: insRev.stmt, 1: 3, 2: g.cstring(text), 3: BigInt.asUintN(64, -1n), 4: 0 })
      assert.equal(bindDouble(insRev.stmt, 4, date), SQLITE_OK)
      assert.equal(callI32('_sqlite3_step', { 0: insRev.stmt }), SQLITE_DONE)
    }
    addRev('n1', 'r1', '# KeepMe\nbody 1', 1700000001.25)
    addRev('n1', 'r2', '# DropMe\nbody 2', 1700000002.5)
    addRev('n1', 'r2', 'duplicate ignored', 1700000099.0)
    callI32('_sqlite3_finalize', { 0: insRev.stmt })

    const del = prepareSql(g, callI32, db, 'DELETE FROM revisions WHERE note=? AND substr(text, 1, ?) != ?')
    callI32('_sqlite3_bind_text', { 0: del.stmt, 1: 1, 2: g.cstring('n1'), 3: BigInt.asUintN(64, -1n), 4: 0 })
    callI32('_sqlite3_bind_int64', { 0: del.stmt, 1: 2, 2: 8n })
    callI32('_sqlite3_bind_text', { 0: del.stmt, 1: 3, 2: g.cstring('# KeepMe'), 3: BigInt.asUintN(64, -1n), 4: 0 })
    assert.equal(callI32('_sqlite3_step', { 0: del.stmt }), SQLITE_DONE)
    assert.equal(callI32('_sqlite3_changes', { 0: db }), 1)
    callI32('_sqlite3_finalize', { 0: del.stmt })

    const sel = prepareSql(g, callI32, db, 'SELECT rev, date, text FROM revisions WHERE note=? ORDER BY rev DESC')
    callI32('_sqlite3_bind_text', { 0: sel.stmt, 1: 1, 2: g.cstring('n1'), 3: BigInt.asUintN(64, -1n), 4: 0 })
    assert.equal(callI32('_sqlite3_step', { 0: sel.stmt }), SQLITE_ROW)
    assert.equal(g.string(callPtr('_sqlite3_column_text', { 0: sel.stmt, 1: 0 })), 'r1')
    assert.equal(colDouble(sel.stmt, 1), 1700000001.25)
    assert.equal(g.string(callPtr('_sqlite3_column_text', { 0: sel.stmt, 1: 2 })), '# KeepMe\nbody 1')
    assert.equal(callI32('_sqlite3_step', { 0: sel.stmt }), SQLITE_DONE)
    callI32('_sqlite3_finalize', { 0: sel.stmt })
  }

  // 6. known_revs + SELECT 1 FROM known_revs WHERE note=? AND rev=?
  {
    assert.equal(execSql(g, callI32, db, "INSERT OR IGNORE INTO known_revs(note, rev) VALUES('n1', 'r1')"), SQLITE_OK)
    const chk = prepareSql(g, callI32, db, 'SELECT 1 FROM known_revs WHERE note=? AND rev=?')
    callI32('_sqlite3_bind_text', { 0: chk.stmt, 1: 1, 2: g.cstring('n1'), 3: BigInt.asUintN(64, -1n), 4: 0 })
    callI32('_sqlite3_bind_text', { 0: chk.stmt, 1: 2, 2: g.cstring('r1'), 3: BigInt.asUintN(64, -1n), 4: 0 })
    assert.equal(callI32('_sqlite3_step', { 0: chk.stmt }), SQLITE_ROW)
    assert.equal(callI64('_sqlite3_column_int64', { 0: chk.stmt, 1: 0 }), 1n)
    callI32('_sqlite3_finalize', { 0: chk.stmt })
  }

  // 7. BEGIN IMMEDIATE + ROLLBACK via sqlite3_exec
  assert.equal(execSql(g, callI32, db, "BEGIN IMMEDIATE; INSERT OR IGNORE INTO uploaded_blobs(hash) VALUES('abc'); ROLLBACK;"), SQLITE_OK)
  {
    const q = prepareSql(g, callI32, db, 'SELECT hash FROM uploaded_blobs')
    assert.equal(callI32('_sqlite3_step', { 0: q.stmt }), SQLITE_DONE)
    callI32('_sqlite3_finalize', { 0: q.stmt })
  }

  assert.equal(callI32('_sqlite3_close_v2', { 0: db }), SQLITE_OK)
})

test('SQL edge cases: DISTINCT, INNER JOIN, HAVING, NULL logic, REPLACE, SAVEPOINT, subqueries, sqlite_master, atomicity, cleanupSqlite', t => {
  const db = new SqliteDatabase()
  db.exec(`
    CREATE TABLE items(id INTEGER PRIMARY KEY, tag TEXT, qty INTEGER, note TEXT);
    CREATE INDEX idx_items_tag ON items(tag);
    INSERT INTO items VALUES
      (1, 'a', 10, NULL),
      (2, 'a', 20, 'second'),
      (3, 'b', 5, 'third'),
      (4, 'b', 15, NULL);
  `)

  // DISTINCT + HAVING
  assert.deepEqual(db.query('SELECT DISTINCT tag FROM items ORDER BY tag'), [{ tag: 'a' }, { tag: 'b' }])
  assert.deepEqual(
    db.query('SELECT tag, SUM(qty) AS total FROM items GROUP BY tag HAVING SUM(qty) >= 25'),
    [{ tag: 'a', total: 30n }],
  )

  // IS NULL / IS NOT NULL + three-valued NULL logic
  assert.deepEqual(db.query('SELECT id FROM items WHERE note IS NULL ORDER BY id'), [{ id: 1n }, { id: 4n }])
  assert.deepEqual(db.query('SELECT id FROM items WHERE note IS NOT NULL ORDER BY id'), [{ id: 2n }, { id: 3n }])
  assert.deepEqual(db.query('SELECT (NULL = NULL) AS eq, (NULL IS NULL) AS is_n, (1 AND NULL) AS a1, (0 AND NULL) AS a0, (1 OR NULL) AS o1'), [
    { eq: null, is_n: 1n, a1: null, a0: 0n, o1: 1n },
  ])

  // INSERT OR REPLACE + multi-row atomicity rollback on constraint failure
  db.exec("INSERT OR REPLACE INTO items(id, tag, qty, note) VALUES(1, 'a', 99, 'replaced')")
  assert.equal(db.query('SELECT qty, note FROM items WHERE id = 1')[0].note, 'replaced')
  assert.throws(
    () => db.exec("INSERT INTO items(id, tag, qty) VALUES(10, 'x', 1), (1, 'dup', 2)"),
    err => err.code === SQLITE_CONSTRAINT,
  )
  // Row 10 must have been rolled back atomically when row 2 failed PK constraint!
  assert.deepEqual(db.query('SELECT id FROM items WHERE id = 10'), [])

  // INNER JOIN, IN subquery, EXISTS, CASE WHEN, CAST, UNION
  db.exec(`
    CREATE TABLE tags(name TEXT PRIMARY KEY, label TEXT);
    INSERT INTO tags VALUES('a', 'Alpha'), ('c', 'Gamma');
  `)
  assert.deepEqual(
    db.query("SELECT i.id, t.label FROM items i INNER JOIN tags t ON i.tag = t.name ORDER BY i.id"),
    [{ id: 1n, label: 'Alpha' }, { id: 2n, label: 'Alpha' }],
  )
  assert.deepEqual(
    db.query("SELECT id FROM items WHERE tag IN (SELECT name FROM tags) ORDER BY id"),
    [{ id: 1n }, { id: 2n }],
  )
  assert.deepEqual(
    db.query("SELECT CASE WHEN qty > 50 THEN 'big' ELSE 'small' END AS sz, CAST('42' AS INTEGER) AS n FROM items WHERE id = 1"),
    [{ sz: 'big', n: 42n }],
  )
  assert.deepEqual(
    db.query("SELECT name FROM tags WHERE EXISTS (SELECT 1 FROM items WHERE tag = 'a') UNION SELECT 'z' ORDER BY 1"),
    [{ name: 'a' }, { name: 'c' }, { name: 'z' }],
  )

  // sqlite_master discovery
  const masterTables = db.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
  assert.deepEqual(masterTables, [{ name: 'items' }, { name: 'tags' }])
  const masterIdx = db.query("SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name")
  assert.deepEqual(masterIdx, [{ name: 'idx_items_tag' }])

  // SAVEPOINT / ROLLBACK TO / RELEASE
  db.exec('BEGIN')
  db.exec("INSERT INTO tags VALUES('d', 'Delta')")
  db.exec('SAVEPOINT sp1')
  db.exec("INSERT INTO tags VALUES('e', 'Epsilon')")
  db.exec('ROLLBACK TO SAVEPOINT sp1')
  db.exec('RELEASE sp1')
  db.exec('COMMIT')
  assert.deepEqual(
    db.query("SELECT name FROM tags WHERE name IN ('d', 'e') ORDER BY name"),
    [{ name: 'd' }],
  )

  // ARM64: prepare_v2 nByte explicit slicing, empty SQL, and cleanupSqlite
  const { g, callI32 } = makeGuest(t)
  const dbPtr = openDb(g, callI32, '/tmp/cleanme.db')
  assert.equal(execSql(g, callI32, dbPtr, 'CREATE TABLE k(x INT); INSERT INTO k VALUES(1);'), SQLITE_OK)

  // Slice only "SELECT 1" (8 bytes) out of "SELECT 1; INVALID SYNTAX HERE"
  const sliced = prepareSql(g, callI32, dbPtr, 'SELECT 1; INVALID SYNTAX HERE', 8)
  assert.equal(sliced.rc, SQLITE_OK)
  assert.equal(callI32('_sqlite3_step', { 0: sliced.stmt }), SQLITE_ROW)
  assert.equal(callI32('_sqlite3_finalize', { 0: sliced.stmt }), SQLITE_OK)

  // Comment-only SQL -> rc=SQLITE_OK and *ppStmt=0
  const empty = prepareSql(g, callI32, dbPtr, '   -- just a comment\n  ')
  assert.equal(empty.rc, SQLITE_OK)
  assert.equal(empty.stmt, 0)

  // cleanupSqlite wipes per-guest persisted path stores
  cleanupSqlite(g)
  const dbReopen = openDb(g, callI32, '/tmp/cleanme.db')
  assert.equal(prepareSql(g, callI32, dbReopen, 'SELECT * FROM k').rc, SQLITE_ERROR)
  assert.equal(callI32('_sqlite3_close_v2', { 0: dbReopen }), SQLITE_OK)
})
