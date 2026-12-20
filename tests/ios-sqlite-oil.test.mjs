import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import {
  SQLITE_ABORT, SQLITE_CONSTRAINT, SQLITE_DONE, SQLITE_ERROR, SQLITE_MISUSE,
  SQLITE_OK, SQLITE_RANGE, SQLITE_ROW, SqliteDatabase, SqliteError, SqliteStatement,
  cleanupSqlite, sqlite3Import,
} from '../runtime/ios/sqlite3.mjs'
import { decode } from '../runtime/records.mjs'

// A synthetic VM for a file-backed connection. No guest app, worker, host
// filesystem or network is involved. Mutations use the real imported calls.
const path = '/guest/Library/docs.db'
const key = 'file://' + path

function open(t, files = new Map()) {
  const memory = new Map([[1, path]])
  let registers, result, next = 128
  const guest = {
    files, fileDates: new Map(),
    string: ptr => memory.get(ptr),
    put: (ptr, value) => memory.set(ptr, value),
    x: index => registers[index] ?? 0,
    alloc: size => (next += size),
    ret: code => { result = Number(code) },
  }
  function call(name, ...args) {
    registers = args
    result = undefined
    assert.equal(sqlite3Import(guest, '_sqlite3_' + name), true)
    return result
  }
  t.after(() => cleanupSqlite(guest))
  assert.equal(sqlite3Import(guest, '_unrelated'), false)
  assert.equal(guest._sqlite, undefined)
  assert.equal(call('open', 1, 2), SQLITE_OK)
  const handle = memory.get(2)
  const db = guest._sqlite.dbs.get(handle).db
  assert.ok(db instanceof SqliteDatabase)
  function exec(sql, expected = SQLITE_OK) {
    memory.set(3, sql)
    const code = call('exec', handle, 3, 0, 0, 0)
    assert.equal(code, expected, db.lastErrmsg)
    assert.equal(call('errcode', handle), expected)
  }
  return { db, exec, files }
}

const schema = `CREATE TABLE docs(id INTEGER PRIMARY KEY, tone TEXT COLLATE NOCASE UNIQUE, weight REAL, payload BLOB DEFAULT x'00ff');
INSERT INTO docs VALUES(9007199254740993, 'Rose', 1.25, x'00ff'), (2, 'Sky', NULL, NULL);
CREATE UNIQUE INDEX weights ON docs(weight) WHERE weight > 0;
CREATE VIEW reading AS SELECT id, tone, weight, payload FROM docs WHERE id > 0;
PRAGMA user_version=33;`

test('guest writes preserve the previous version-one record byte for byte', t => {
  const { db, exec, files } = open(t)
  exec(schema)
  const bytes = files.get(key)
  // Digest of this synthetic schema and rows from the original JS engine.
  assert.equal(createHash('sha256').update(bytes).digest('hex'),
    '2c2cd542c917ef551862c2475252f86e0f0da00f5d3553e6b689ad39fad7ffef')
  const { format, tables, views, indexes } = decode(bytes.slice().buffer)
  assert.equal(format, 'web-sim.sqlite/1')
  assert.deepEqual([...tables.keys()], ['docs'])
  assert.deepEqual([...views.keys()], ['reading'])
  assert.deepEqual([...indexes.keys()], ['weights'])

  // Record views can occupy part of a larger transfer buffer.
  const transfer = new Uint8Array(bytes.length + 13)
  transfer.set(bytes, 7)
  const reopened = open(t, new Map([[key, transfer.subarray(7, 7 + bytes.length)]]))
  const rows = db.query('SELECT * FROM reading ORDER BY id')
  assert.deepEqual(reopened.db.query('SELECT * FROM reading ORDER BY id'), rows)
  assert.deepEqual(rows[1], { id: 9007199254740993n, tone: 'Rose', weight: 1.25, payload: Uint8Array.of(0, 255) })
  reopened.exec("INSERT INTO docs(tone,weight) VALUES ('Blue',1.25)", SQLITE_CONSTRAINT)
  reopened.exec("INSERT INTO docs(tone,weight) VALUES ('Blue',-1)")
  assert.deepEqual(reopened.db.query("SELECT id, payload FROM reading WHERE tone='Blue'"),
    [{ id: 9007199254740994n, payload: Uint8Array.of(0, 255) }])
  assert.deepEqual(db.query('SELECT * FROM reading ORDER BY id'), rows)
})

test('failed writes, savepoint rollback and malformed SQL cannot publish partial records', t => {
  const { db, exec, files } = open(t)
  exec(schema)
  const committed = files.get(key)
  exec("BEGIN IMMEDIATE; INSERT INTO docs(tone) VALUES ('Green'); SAVEPOINT s")
  const before = db.query('SELECT * FROM docs ORDER BY id')
  const { lastInsertRowid, totalChanges } = db
  for (const [sql, code] of [
    ["INSERT INTO docs(tone) VALUES ('White'),('rOsE')", SQLITE_CONSTRAINT],
    ["UPDATE docs SET weight=2 WHERE tone <> 'Green'", SQLITE_CONSTRAINT],
    ["INSERT INTO docs(tone) VALUES ('Red') RETURNING missing_function()", SQLITE_ERROR],
    ["UPDATE docs SET tone='Pink' WHERE id=2 RETURNING missing_function()", SQLITE_ERROR],
    ['DELETE FROM docs RETURNING missing_function()', SQLITE_ERROR],
    ['CREATE UNIQUE INDEX fail ON docs(1)', SQLITE_CONSTRAINT],
  ]) {
    exec(sql, code)
    assert.equal(db.lastInsertRowid, lastInsertRowid)
    assert.equal(db.totalChanges, totalChanges)
    assert.deepEqual(db.query('SELECT * FROM docs ORDER BY id'), before)
    assert.equal(files.get(key), committed)
  }
  for (const sql of [
    'SELECT COUNT(ALL) FROM docs', 'SELECT 1e+', "SELECT X'F'", 'SELECT ?0', 'SELECT :',
    'CREATE TABLE broken(', 'CREATE UNIQUE INDEX incomplete ON docs(', 'ALTER TABLE docs ADD COLUMN',
    'UPDATE OR INVALID docs SET tone=NULL', 'UPDATE docs SET tone =', 'SELECT * FROM docs ORDER BY id NULLS',
    'INSERT INTO docs VALUES(', 'DELETE FROM docs WHERE (id=1', 'SELECT (CASE WHEN 1 THEN 2 END',
  ]) {
    exec(sql, SQLITE_ERROR)
    assert.equal(files.get(key), committed)
  }
  exec("UPDATE docs SET tone='Orange' WHERE id=2; SELECT ?0", SQLITE_ERROR)
  assert.deepEqual(db.query('SELECT tone FROM docs WHERE id=2'), [{ tone: 'Orange' }])
  exec('ROLLBACK TO s; RELEASE s')
  assert.deepEqual(db.query('SELECT * FROM docs ORDER BY id'), before)
  assert.equal(files.get(key), committed)
  exec('COMMIT')
  assert.notEqual(files.get(key), committed)
  assert.deepEqual(open(t, files).db.query('SELECT * FROM docs ORDER BY id'), before)
})

test('bindings, cached rows and nested callbacks do not leak across calls', () => {
  const db = new SqliteDatabase()
  db.exec(schema)
  const stmt = db.prepare('SELECT :tone AS "__proto__", ?2 AS data, :tone AS copy, ?3 AS missing')
  assert.ok(stmt instanceof SqliteStatement)
  assert.equal(stmt.paramCount, 3)
  const data = Uint8Array.of(7, 8, 9)
  stmt.bindAll({ tone: 'rain', '?2': data })
  data.fill(0)
  const [record] = stmt.all()
  assert.equal(Object.getPrototypeOf(record), Object.prototype)
  assert.equal(Object.hasOwn(record, '__proto__'), true)
  assert.equal(record.__proto__, 'rain')
  assert.equal(record.copy, 'rain')
  assert.equal(record.missing, null)
  assert.deepEqual(record.data, Uint8Array.of(7, 8, 9))
  record.data.fill(0)
  assert.deepEqual(stmt.all()[0].data, Uint8Array.of(7, 8, 9))
  const bytes = Buffer.from([1, 2, 3, 4])
  stmt.bind(2, bytes.subarray(1, 3))
  bytes.fill(0)
  assert.deepEqual(stmt.all()[0].data, Uint8Array.of(2, 3))
  const storage = Uint8Array.of(10, 20)
  stmt.bind(2, storage.buffer)
  storage.fill(0)
  assert.deepEqual(stmt.all()[0].data, Uint8Array.of(10, 20))
  assert.throws(() => stmt.bind(4, 1), { code: SQLITE_RANGE })
  stmt.clearBindings()
  assert.equal(stmt.reset(), SQLITE_OK)
  assert.equal(stmt.step(), SQLITE_ROW)
  assert.deepEqual(stmt.currentRow(), [null, null, null, null])
  assert.equal(stmt.step(), SQLITE_DONE)
  stmt.finalize()
  assert.throws(() => stmt.step(), { code: SQLITE_MISUSE })

  const failure = db.prepare('UPDATE docs SET tone=:tone WHERE id=2')
  failure.bind('tone', 'rose')
  assert.equal(failure.step(), SQLITE_CONSTRAINT)
  assert.equal(failure.reset(), SQLITE_CONSTRAINT)
  failure.bind('tone', 'Blue')
  assert.equal(failure.step(), SQLITE_DONE)
  const seen = []
  db.exec('SELECT id, tone FROM docs ORDER BY id', (row, columns) => {
    assert.deepEqual(columns, ['id', 'tone'])
    const [nested] = db.query('SELECT id, tone FROM docs WHERE id=?', [row[0]])
    assert.deepEqual([nested.id, nested.tone], row)
    assert.throws(() => db.run("INSERT INTO docs(tone) VALUES ('Blue')"), { code: SQLITE_CONSTRAINT })
    seen.push(row)
  })
  assert.deepEqual(seen, [[2n, 'Blue'], [9007199254740993n, 'Rose']])
  assert.throws(() => db.exec('SELECT id FROM docs; DROP TABLE docs', () => true),
    error => error instanceof SqliteError && error.code === SQLITE_ABORT)
  assert.deepEqual(db.query('SELECT count(*) AS n FROM docs'), [{ n: 2n }])
})

test('REAL text and shifts preserve extreme values through repeated statement resets', () => {
  const db = new SqliteDatabase()
  const cast = db.prepare('SELECT CAST(? AS TEXT) AS value')
  for (const [n, text] of [
    [Number.MIN_VALUE, '4.9406564584124654e-324'], [2 ** -1022, '2.2250738585072014e-308'],
    [1e-6, '1.0e-06'], [0.0001, '0.0001'], [0.1, '0.1'], [Math.PI, '3.1415926535897931'],
    [1 + Number.EPSILON, '1.0000000000000002'], [2 ** 53, '9007199254740992.0'],
    [1e17, '1.0e+17'], [Number.MAX_VALUE, '1.7976931348623157e+308'], [Infinity, 'Inf'],
  ]) {
    for (const sign of [1, -1]) {
      cast.bind(1, n * sign)
      assert.deepEqual(cast.all(), [{ value: (sign < 0 ? '-' : '') + text }])
    }
  }
  const shifts = db.prepare('SELECT ?1 << ?2 AS l, ?1 >> ?2 AS r, ~?1 AS complement')
  const min = -(1n << 63n)
  for (const n of [min, -3n, -1n, 0n, 1n, 3n, -min - 1n]) {
    for (const bits of [min, -65n, -64n, -63n, -1n, 0n, 1n, 63n, 64n, 65n, -min - 1n]) {
      const k = bits < -64n ? -64n : bits > 64n ? 64n : bits
      shifts.bindAll([n, bits])
      assert.deepEqual(shifts.all(), [{
        l: BigInt.asIntN(64, n << k), r: BigInt.asIntN(64, n >> k), complement: ~n,
      }])
    }
  }
})

test('mixed writes, savepoints, joins and typed predicates agree with SQLite', t => {
  const native = new DatabaseSync(':memory:')
  t.after(() => native.close())
  const db = new SqliteDatabase()
  const setup = `
    CREATE TABLE items(id INTEGER PRIMARY KEY, tag TEXT COLLATE NOCASE UNIQUE, n INTEGER, payload BLOB);
    CREATE TABLE counts(n INTEGER PRIMARY KEY, label TEXT);
    INSERT INTO counts VALUES(0, 'zero'), (1, 'one'), (2, 'two'), (3, 'three');
    CREATE VIEW labelled AS SELECT id, tag, n, label FROM items LEFT JOIN counts USING(n);
  `
  db.exec(setup)
  native.exec(setup)
  function compare(sql, ...params) {
    const nativeStmt = native.prepare(sql)
    nativeStmt.setReadBigInts(true)
    const expected = nativeStmt.all(...params).map(row => Object.values(row))
    const stmt = db.prepare(sql)
    stmt.bindAll(params)
    const actual = []
    let rc
    while ((rc = stmt.step()) === SQLITE_ROW) actual.push(stmt.currentRow())
    assert.equal(rc, SQLITE_DONE, db.lastErrmsg)
    assert.deepEqual(actual, expected, sql)
    stmt.finalize()
  }
  for (let i = 1; i <= 32; i++) {
    compare('INSERT INTO items VALUES(?,?,?,?) RETURNING id,tag,n,payload',
      BigInt(i), 'Tag ' + i, i % 7 === 0 ? null : BigInt(i % 4), Uint8Array.of(0, i, 255))
  }
  for (const [left, right] of [
    ['90071992547409933.0', 9007199254740993n], ['12.8e1', 10n], ['123e4', 10n],
    [118n, '2e1'], [118n, '.2e2'], [118n, '42.2e-2'], [Uint8Array.of(49, 50, 101, 50), 9n],
  ]) {
    compare('SELECT ? % ? AS remainder', left, right)
  }
  compare('SAVEPOINT a')
  compare('UPDATE items SET (tag,n)=(upper(tag),n+1) WHERE id=? RETURNING id,tag,n', 3n)
  compare("INSERT INTO items VALUES(40,'tag 12',74,NULL) ON CONFLICT(tag) DO UPDATE SET n=excluded.n RETURNING id,n")
  compare("INSERT OR REPLACE INTO items VALUES(1, 'tag 2', 5, NULL) RETURNING id,tag")
  compare('DELETE FROM items WHERE n IS NULL')
  compare('SELECT * FROM items ORDER BY id')
  compare('ROLLBACK TO a')
  compare('RELEASE a')
  compare("INSERT INTO items SELECT id+100, tag||'!', n, payload FROM items WHERE id < 4")
  compare('SELECT * FROM items ORDER BY id')
  for (const [column, argumentsToTry] of [
    ['id', [null, 3n, 3, '03', '3.0', '3a', 99n]],
    ['tag', [null, 'tag 4', 'TAG 2', 'Tag 2!', 2n, 2, Uint8Array.of(2)]],
    ['n', [null, -1n, 0n, '01', 2.5, 3, 4n]],
    ['payload', [null, 1n, '', Uint8Array.of(0, 1, 255), Uint8Array.of(0)]],
  ]) {
    for (const value of argumentsToTry) {
      for (const op of ['=', 'IS', '!=', '<', '>=']) {
        compare(`SELECT id,tag FROM items WHERE ${column} ${op} ? ORDER BY id`, value)
      }
    }
  }
  compare(`WITH q AS (SELECT id,tag,label FROM labelled WHERE id BETWEEN 2 AND 30)
    SELECT label,count(*) AS total,count(distinct tag) AS tags,sum(id) AS ids
    FROM q GROUP BY label HAVING count(*) > 2 ORDER BY label NULLS LAST`)
  compare(`SELECT id,tag,(SELECT label FROM counts WHERE counts.n=items.n) AS label
    FROM items WHERE id IN (1,2,7) ORDER BY tag`)
  compare(`SELECT id FROM items WHERE n=0 UNION SELECT id FROM items WHERE id<3
    ORDER BY id DESC LIMIT 5 OFFSET 1`)
})

test('unique lookups follow the staged row version through replace, upsert and rollback', t => {
  const { db, exec, files } = open(t)
  exec('CREATE TABLE t(id INTEGER PRIMARY KEY, label TEXT COLLATE NOCASE UNIQUE, v BLOB UNIQUE)')
  const insert = db.prepare('INSERT INTO t VALUES(?, ?, ?)')
  exec('BEGIN')
  for (let i = 0; i < 60; i++) {
    insert.bindAll([BigInt(i), 'tag ' + i, Uint8Array.of(i)])
    assert.equal(insert.step(), SQLITE_DONE)
    insert.reset()
  }
  exec('COMMIT')
  const saved = files.get(key)
  const reader = new SqliteDatabase(db.shared)
  const query = 'SELECT id,label,v FROM t ORDER BY id'
  const original = reader.query(query)
  exec(`
    BEGIN;
    SAVEPOINT s;
    INSERT INTO t VALUES(60, 'temp', X'3c');
    INSERT OR REPLACE INTO t VALUES(61, 'TAG 1', X'02');
    INSERT INTO t VALUES(3, 'new', X'ff') ON CONFLICT(id) DO UPDATE SET label=excluded.label;
    INSERT INTO t VALUES(62, 'TAG 3', NULL)
  `)
  assert.deepEqual(reader.query(query), original)
  assert.equal(files.get(key), saved)
  exec("INSERT INTO t VALUES(63, 'New', NULL)", SQLITE_CONSTRAINT)
  exec('ROLLBACK TO s; RELEASE s')
  assert.deepEqual(db.query(query), original)
  exec("INSERT INTO t VALUES(60, 'temp', X'3c'), (61, 'tag 1', NULL)", SQLITE_CONSTRAINT)
  assert.deepEqual(db.query(query), original)
  exec("INSERT INTO t VALUES(60, 'temp', X'3c')")
  exec("INSERT INTO t VALUES(61, 'tEMP', NULL)", SQLITE_CONSTRAINT)
  exec('COMMIT')
  const expected = [...original, { id: 60n, label: 'temp', v: Uint8Array.of(60) }]
  assert.deepEqual(reader.query(query), expected)
  assert.deepEqual(open(t, files).db.query(query), expected)
})

test('ordered results stay stable across the workspace boundary and nested SELECTs', () => {
  const db = new SqliteDatabase()
  db.exec('CREATE TABLE seq(i INTEGER); INSERT INTO seq VALUES(0)')
  for (let step = 1; step < 4096; step *= 2) {
    db.run('INSERT INTO seq SELECT i+? FROM seq', [BigInt(step)])
  }
  const stmt = db.prepare(`
    SELECT i FROM seq WHERE i < ?
    ORDER BY CASE WHEN i%5=0 THEN NULL ELSE i%7 END NULLS LAST, i%3 DESC
  `)
  const rank = i => i % 5 === 0 ? 7 : i % 7
  for (const size of [3366, 3367, 4096, 1, 0, 257]) {
    const expected = Array.from({ length: size }, (_, i) => i)
    expected.sort((a, b) => rank(a) - rank(b) || b % 3 - a % 3)
    stmt.bind(1, BigInt(size))
    assert.deepEqual(stmt.all().map(row => Number(row.i)), expected)
  }
  assert.deepEqual(db.query(`
    SELECT i FROM (SELECT i FROM seq ORDER BY i DESC LIMIT 3)
    ORDER BY (SELECT i%2) ASC, i ASC
  `), [{ i: 4094n }, { i: 4093n }, { i: 4095n }])
})

test('a circular view fails as a SQL error and does not block independent view references', () => {
  const db = new SqliteDatabase()
  db.exec(`
    CREATE TABLE t(i INTEGER);
    INSERT INTO t VALUES(1);
    CREATE VIEW a AS SELECT * FROM b;
    CREATE VIEW b AS SELECT * FROM a;
    CREATE VIEW valid AS SELECT * FROM t;
  `)
  assert.throws(() => db.exec('INSERT INTO t SELECT * FROM a'), {
    code: SQLITE_ERROR, message: /circularly defined/,
  })
  assert.deepEqual(db.query('SELECT x.i AS a, y.i AS b FROM valid x JOIN valid y USING(i)'), [{ a: 1n, b: 1n }])
})
