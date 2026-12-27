import assert from 'node:assert/strict'
import { createECDH, createHash, createHmac, createSign, createVerify, generateKeyPairSync, hkdfSync } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { Views } from '../runtime/ios/views.mjs'
import { Foundation } from '../runtime/ios/foundation.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'
import {
  SQLITE_CONSTRAINT, SQLITE_CONSTRAINT_UNIQUE, SQLITE_ERROR,
  SqliteDatabase,
} from '../runtime/ios/sqlite3.mjs'
import {
  createDeferred, createFail, createJust, createSubject, debouncePublisher,
  finishPublisher, flushCombineWaiters, mergePublishers, publishValue,
  sinkPublisher, zipPublishers,
} from '../runtime/ios/combine.mjs'
import {
  cryptoKitHostNames, hkdfDeriveKey, hmacSha256, hmacSha384, hmacSha512,
  isCryptoKitClass, p384Keypair, p384PublicKey, p384SharedSecret, p384Sign,
  p384SignatureFromDer, p384SignatureToDer, p384Verify, p521Keypair,
  p521PublicKey, p521SharedSecret, p521Sign, p521SignatureFromDer,
  p521SignatureToDer, p521Verify, sha256,
} from '../runtime/ios/cryptokit.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))
const image = arm64Fixture(words => words(0x200, 0xd65f03c0))
const enc = new TextEncoder()

function makeGuest(t, GuestClass = Views, options = {}) {
  const g = new GuestClass(uc, image, { oil, ...options })
  t.after(() => g.close())
  const str = s => g.object('NSString', s)
  const data = s => g.object('NSData', typeof s === 'string' ? enc.encode(s) : s)
  const val = ref => g.objects.get(ref)?.value
  const raw = (obj, selector, args = [], scalars = []) => {
    for (let i = 0; i < scalars.length; i++) g.double(i, scalars[i])
    const regs = { 0: obj, 1: g.cstring(selector), 21: 0 }
    for (let i = 0; i < args.length; i++) regs[2 + i] = args[i]
    return g.call(g.symbol('_objc_msgSend'), regs)
  }
  const send = (obj, selector, args = [], scalars = []) => Number(raw(obj, selector, args, scalars)[0])
  const swift = (symbol, regs = {}) => {
    const result = g.call(g.symbol(symbol), { 21: 0, ...regs })
    return { x0: Number(result[0]), x8: Number(result[8]) }
  }
  return { g, str, data, val, raw, send, swift }
}

const show = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? v.toString() : v)

// ============================================================================
// 21. SQLite UPSERT: conflict targets, excluded.* and optional WHERE guard
// ============================================================================

test('SQLite UPSERT parses conflict targets, excluded columns and WHERE guards on DO UPDATE', () => {
  const db = new SqliteDatabase()
  db.exec(`
    CREATE TABLE accounts(
      id INTEGER PRIMARY KEY,
      email TEXT UNIQUE,
      name TEXT,
      score INTEGER,
      note TEXT DEFAULT 'new'
    );
    CREATE UNIQUE INDEX uniq_name_age ON accounts(name COLLATE NOCASE, score) WHERE score > 0;
    INSERT INTO accounts(id,email,name,score,note) VALUES(1,'a@example.com','Ada',10,'seed');
  `)

  // Conflict on a named unique column: excluded.* supplies proposed values.
  const first = db.run(`
    INSERT INTO accounts(id,email,name,score,note) VALUES(2,'a@example.com','Ada Lovelace',20,'upgraded')
    ON CONFLICT(email) DO UPDATE SET
      name = excluded.name,
      score = excluded.score,
      note = accounts.note || ':' || excluded.note
    WHERE excluded.score > accounts.score
  `)
  assert.equal(first.changes, 1)
  assert.deepEqual(db.query('SELECT id,email,name,score,note FROM accounts'),
    [{ id: 1n, email: 'a@example.com', name: 'Ada Lovelace', score: 20n, note: 'seed:upgraded' }])

  // WHERE guard false leaves the existing row untouched.
  assert.equal(db.run(`
    INSERT INTO accounts(id,email,name,score) VALUES(1,'a@example.com','Ignored',5)
    ON CONFLICT(email) DO UPDATE SET name = excluded.name
    WHERE excluded.score > accounts.score
  `).changes, 0)
  assert.equal(db.query('SELECT name,score FROM accounts')[0].name, 'Ada Lovelace')

  // A different conflict target (id) chooses its own clause.
  db.run(`
    INSERT INTO accounts(id,email,name,score) VALUES(1,'other@example.com','By Id',99)
    ON CONFLICT(email) DO UPDATE SET name = excluded.name
    ON CONFLICT(id) DO UPDATE SET email = excluded.email, score = excluded.score
  `)
  assert.deepEqual(db.query('SELECT id,email,name,score FROM accounts'),
    [{ id: 1n, email: 'other@example.com', name: 'Ada Lovelace', score: 99n }])

  // DO NOTHING and a conflict-target upsert on the partial unique index.
  assert.equal(db.run("INSERT INTO accounts(id,email,name,score) VALUES(1,'x','X',1) ON CONFLICT DO NOTHING").changes, 0)
  db.run("INSERT INTO accounts(id,email,name,score) VALUES(7,'n@example.com','NoCase',7) ON CONFLICT(name,score) DO UPDATE SET note='first'")
  db.run("INSERT INTO accounts(id,email,name,score) VALUES(8,'n2@example.com','NoCase',7) ON CONFLICT(name,score) DO UPDATE SET note='dupe'")
  assert.deepEqual(db.query('SELECT id,note FROM accounts WHERE id=7'), [{ id: 7n, note: 'dupe' }])
  assert.equal(db.query('SELECT id FROM accounts WHERE id=8').length, 0)

  // Partial-index conflict target WHERE predicate participates in matching.
  assert.equal(db.run(`
    INSERT INTO accounts(id,email,name,score) VALUES(8,'p@example.com','Partial',0)
    ON CONFLICT(name,score) WHERE score > 0 DO UPDATE SET note='should-not-match'
  `).changes, 1)
  assert.throws(() => db.exec(`
    INSERT INTO accounts(id,email,name,score) VALUES(2,'q@example.com','Ada Lovelace',99)
    ON CONFLICT(name,score) WHERE score > 100 DO UPDATE SET note='mismatch'
  `), error => error.code === SQLITE_CONSTRAINT && error.extendedCode === SQLITE_CONSTRAINT_UNIQUE)

  // Upsert respects RETURNING with proposed excluded values.
  const returned = db.prepare(`
    INSERT INTO accounts(id,email,name,score) VALUES(9,'other@example.com','Returning',123)
    ON CONFLICT(email) DO UPDATE SET name = excluded.name, score = excluded.score
    RETURNING id,name,score
  `)
  assert.deepEqual(returned.all(), [{ id: 1n, name: 'Returning', score: 123n }])
  assert.ok(show(db.query('SELECT * FROM accounts')).includes('"Returning"'))
  db.close()
})

// ============================================================================
// 22. SQLite ALTER TABLE RENAME COLUMN / DROP COLUMN
// ============================================================================

test('SQLite ALTER TABLE RENAME COLUMN and DROP COLUMN keep schema, rows and indexes coherent', () => {
  const db = new SqliteDatabase()
  db.exec(`
    CREATE TABLE parents(id INTEGER PRIMARY KEY, code TEXT UNIQUE, label TEXT);
    CREATE TABLE children(id INTEGER PRIMARY KEY, parent_code TEXT REFERENCES parents(code), note TEXT);
    CREATE TABLE t(
      id INTEGER PRIMARY KEY,
      email TEXT UNIQUE,
      name TEXT,
      age INTEGER CHECK(age >= 0),
      CHECK(length(name) > 0)
    );
    CREATE UNIQUE INDEX uq_name_age ON t(name COLLATE NOCASE, age) WHERE age > 0;
    CREATE UNIQUE INDEX uq_email_lower ON t(lower(email));
    INSERT INTO parents VALUES(1,'A','Parent A');
    INSERT INTO children VALUES(10,'A','Child');
    INSERT INTO t VALUES(1,'a@example.com','Ada',31),(2,'b@example.com','Bob',0);
    PRAGMA foreign_keys=ON;
  `)

  // Rename a column: schema, row storage, CHECK expressions and indexes follow it.
  db.exec('ALTER TABLE t RENAME COLUMN name TO full_name')
  assert.deepEqual(db.query('PRAGMA table_info(t)').map(row => row.name), ['id', 'email', 'full_name', 'age'])
  assert.deepEqual(db.query('SELECT id,email,full_name,age FROM t ORDER BY id'), [
    { id: 1n, email: 'a@example.com', full_name: 'Ada', age: 31n },
    { id: 2n, email: 'b@example.com', full_name: 'Bob', age: 0n },
  ])
  // CHECK(length(name) > 0) was rewritten to the new column name.
  assert.throws(() => db.exec("INSERT INTO t(id,email,full_name,age) VALUES(3,'c@example.com','',5)"), {
    code: SQLITE_CONSTRAINT,
  })
  // Unique index on the renamed column + age still enforces uniqueness.
  assert.throws(() => db.exec("INSERT INTO t(id,email,full_name,age) VALUES(4,'d@example.com','ada',31)"), error =>
    error.code === SQLITE_CONSTRAINT && error.extendedCode === SQLITE_CONSTRAINT_UNIQUE)
  // Rename email with an expression index lower(email) and UNIQUE table constraint.
  db.exec('ALTER TABLE t RENAME COLUMN email TO contact')
  assert.throws(() => db.exec("INSERT INTO t(id,contact,full_name,age) VALUES(5,'A@EXAMPLE.COM','New',3)"), error =>
    error.code === SQLITE_CONSTRAINT && error.extendedCode === SQLITE_CONSTRAINT_UNIQUE)
  // FK references to a renamed parent column are updated.
  db.exec('ALTER TABLE parents RENAME COLUMN code TO parent_code')
  db.exec("INSERT INTO children VALUES(11,'A','Child A2')")
  assert.throws(() => db.exec("INSERT INTO children VALUES(12,'missing','Orphan')"), { code: SQLITE_CONSTRAINT })
  assert.deepEqual(db.query('SELECT c.parent_code FROM children c JOIN parents p ON p.parent_code=c.parent_code ORDER BY c.id'),
    [{ parent_code: 'A' }, { parent_code: 'A' }])

  // DROP COLUMN removes the column from rows, drops dependent indexes and checks.
  db.exec('ALTER TABLE t DROP COLUMN age')
  assert.deepEqual(db.query('PRAGMA table_info(t)').map(row => row.name), ['id', 'contact', 'full_name'])
  assert.deepEqual(db.query('SELECT * FROM t ORDER BY id'), [
    { id: 1n, contact: 'a@example.com', full_name: 'Ada' },
    { id: 2n, contact: 'b@example.com', full_name: 'Bob' },
  ])
  // The partial index depending on age is gone, while the email unique index remains.
  assert.deepEqual(db.query('PRAGMA index_list(t)').map(row => row.name).sort(), ['uq_email_lower'])
  db.exec("INSERT INTO t(id,contact,full_name) VALUES(8,'new@example.com','New')")
  assert.throws(() => db.exec("INSERT INTO t(id,contact,full_name) VALUES(9,'NEW@example.com','Other')"), error =>
    error.code === SQLITE_CONSTRAINT && error.extendedCode === SQLITE_CONSTRAINT_UNIQUE)
  db.close()
})

// ============================================================================
// 23. SQLite CREATE [UNIQUE] INDEX & DROP INDEX
// ============================================================================

test('SQLite CREATE UNIQUE INDEX enforces multi-column uniqueness with SQLITE_CONSTRAINT_UNIQUE and DROP INDEX removes it', () => {
  const db = new SqliteDatabase()
  db.exec(`
    CREATE TABLE records(id INTEGER PRIMARY KEY, tenant TEXT, slug TEXT, active INTEGER);
    CREATE UNIQUE INDEX uq_tenant_slug ON records(tenant, slug);
    CREATE UNIQUE INDEX uq_active_slug ON records(slug) WHERE active > 0;
    INSERT INTO records VALUES(1,'acme','home',1),(2,'acme','about',1);
  `)
  // NULL components never collide in a unique index.
  db.exec("INSERT INTO records VALUES(3,'acme',NULL,1),(4,'acme',NULL,1)")
  // Multi-column duplicate rejected with extended code UNIQUE.
  assert.throws(() => db.exec("INSERT INTO records VALUES(5,'acme','home',0)"), error =>
    error.code === SQLITE_CONSTRAINT && error.extendedCode === SQLITE_CONSTRAINT_UNIQUE &&
    error.message.includes('UNIQUE constraint failed'))
  // UPDATE collision rejected with extended code UNIQUE.
  assert.throws(() => db.exec("UPDATE records SET slug='home' WHERE id=2"), error =>
    error.code === SQLITE_CONSTRAINT && error.extendedCode === SQLITE_CONSTRAINT_UNIQUE)
  // Partial unique index only applies where its predicate is true.
  db.exec("INSERT INTO records VALUES(6,'other','home',0)")
  assert.throws(() => db.exec("INSERT INTO records VALUES(7,'other2','home',1)"), error =>
    error.code === SQLITE_CONSTRAINT && error.extendedCode === SQLITE_CONSTRAINT_UNIQUE)
  // DROP INDEX removes enforcement and missing drops error unless IF EXISTS.
  db.exec('DROP INDEX uq_tenant_slug')
  db.exec("INSERT INTO records VALUES(8,'acme','home',0)")
  db.exec('DROP INDEX IF EXISTS uq_tenant_slug')
  assert.throws(() => db.exec('DROP INDEX uq_tenant_slug'), { code: SQLITE_ERROR })
  // Index over existing duplicate rows fails cleanly.
  assert.throws(() => db.exec('CREATE UNIQUE INDEX bad_dupes ON records(tenant, slug)'), error =>
    error.code === SQLITE_CONSTRAINT && error.extendedCode === SQLITE_CONSTRAINT_UNIQUE)
  db.close()
})

// ============================================================================
// 24. SQLite CASE / COALESCE / IFNULL / NULLIF / IIF
// ============================================================================

test('SQLite CASE WHEN, simple CASE, COALESCE/IFNULL/NULLIF/IIF work in SELECT, WHERE and ORDER BY', () => {
  const db = new SqliteDatabase()
  db.exec(`
    CREATE TABLE metrics(id INTEGER PRIMARY KEY, bucket INTEGER, value INTEGER, label TEXT);
    INSERT INTO metrics VALUES
      (1, 1, NULL, 'one'),
      (2, 1, 5, NULL),
      (3, 2, 15, 'three'),
      (4, 2, -2, 'four'),
      (5, 3, 0, NULL);
  `)

  const rows = db.query(`
    SELECT id,
      CASE WHEN value IS NULL THEN 'missing'
           WHEN value > 10 THEN 'high'
           WHEN value > 0 THEN 'low'
           ELSE 'zero-or-neg' END AS band,
      CASE bucket WHEN 1 THEN 'first' WHEN 2 THEN 'second' ELSE 'rest' END AS group_name,
      CASE WHEN value IS NULL THEN NULL ELSE CASE WHEN value > 10 THEN 'nested-high' ELSE 'nested-low' END END AS nested,
      COALESCE(label, 'unknown-' || id) AS resolved,
      IFNULL(value, -1) AS filled,
      NULLIF(bucket, 2) AS non_two,
      IIF(value > 0, 'yes', 'no') AS positive
    FROM metrics
    ORDER BY CASE bucket WHEN 3 THEN 0 ELSE bucket END, CASE WHEN value IS NULL THEN 1 ELSE 0 END, id
  `)
  assert.deepEqual(rows, [
    { id: 5n, band: 'zero-or-neg', group_name: 'rest', nested: 'nested-low', resolved: 'unknown-5', filled: 0n, non_two: 3n, positive: 'no' },
    { id: 2n, band: 'low', group_name: 'first', nested: 'nested-low', resolved: 'unknown-2', filled: 5n, non_two: 1n, positive: 'yes' },
    { id: 1n, band: 'missing', group_name: 'first', nested: null, resolved: 'one', filled: -1n, non_two: 1n, positive: 'no' },
    { id: 3n, band: 'high', group_name: 'second', nested: 'nested-high', resolved: 'three', filled: 15n, non_two: null, positive: 'yes' },
    { id: 4n, band: 'zero-or-neg', group_name: 'second', nested: 'nested-low', resolved: 'four', filled: -2n, non_two: null, positive: 'no' },
  ])

  const filtered = db.query(`
    SELECT id FROM metrics
    WHERE CASE WHEN value IS NULL THEN 0 WHEN value <= 0 THEN 0 ELSE 1 END = 1
      AND COALESCE(label, 'row-' || id) NOT LIKE 'f%'
    ORDER BY id
  `)
  assert.deepEqual(filtered, [{ id: 2n }, { id: 3n }])
  assert.deepEqual(db.query("SELECT COALESCE(NULL,NULL) AS c, IFNULL(NULL,NULL) AS i, NULLIF(5,6) AS n1, NULLIF(5,5) AS n2"), [
    { c: null, i: null, n1: 5n, n2: null },
  ])
  db.close()
})

// ============================================================================
// 25. Combine debounce & delay
// ============================================================================

test('Combine debounce and delay deliver scheduler-backed timed output', t => {
  const { g, str, send } = makeGuest(t)
  g._combineNowMs = 1000
  // debounce resets its timer on each arrival.
  const input = createSubject(g, 'passthrough')
  const debounced = []
  sinkPublisher(g, debouncePublisher(g, input, 0.1), v => debounced.push(v))
  publishValue(g, input, 'a')
  g._combineNowMs = 1050
  publishValue(g, input, 'b')
  g._combineNowMs = 1100
  assert.equal(flushCombineWaiters(g, 1100), 0)
  assert.deepEqual(debounced, [])
  g._combineNowMs = 1200
  assert.equal(flushCombineWaiters(g, 1200), 1)
  assert.deepEqual(debounced, ['b'])

  // Delay via Objective-C selector (scheduler-backed).
  g._combineNowMs = 2000
  const source = createSubject(g, 'passthrough')
  const delayedPublisher = send(source, 'delayFor:scheduler:', [str('main')], [0.1])
  const values = [], completions = []
  const delayedToken = sinkPublisher(g, delayedPublisher, v => values.push(v), c => completions.push(c))
  publishValue(g, source, 'first')
  g._combineNowMs = 2050
  publishValue(g, source, 'second')
  assert.equal(flushCombineWaiters(g, 2099), 0)
  assert.deepEqual(values, [])
  assert.equal(flushCombineWaiters(g, 2100), 1)
  assert.deepEqual(values, ['first'])
  g._combineNowMs = 2150
  assert.equal(flushCombineWaiters(g, 2150), 1)
  assert.deepEqual(values, ['first', 'second'])
  finishPublisher(g, source)
  assert.deepEqual(completions, [])
  assert.equal(flushCombineWaiters(g, 2249), 0)
  g._combineNowMs = 2250
  assert.equal(flushCombineWaiters(g, 2250), 1)
  assert.deepEqual(completions, [{ type: 'finished' }])

  // Cancelling a delayed subscription clears all pending waiters.
  g._combineNowMs = 3000
  const cancelSource = createSubject(g, 'passthrough')
  const delayedCancel = send(cancelSource, 'delayFor:scheduler:', [str('main')], [0.25])
  const cancelledValues = []
  const cancelToken = sinkPublisher(g, delayedCancel, v => cancelledValues.push(v))
  publishValue(g, cancelSource, 'drop')
  g.objects.get(cancelToken).value.cancel()
  g._combineNowMs = 4000
  assert.equal(flushCombineWaiters(g, 4000), 0)
  assert.deepEqual(cancelledValues, [])
  g.objects.get(delayedToken).value.cancel()
})

// ============================================================================
// 26. Combine merge/MergeMany, zip, prepend and append
// ============================================================================

test('Combine merge(with:), MergeMany, zip, prepend and append compose multiple publishers and values', t => {
  const { g, str, send } = makeGuest(t)

  // merge(with:) / MergeMany.
  const a = createSubject(g, 'passthrough')
  const b = createSubject(g, 'passthrough')
  const c = createSubject(g, 'passthrough')
  const merged = []
  const mergedComp = []
  sinkPublisher(g, mergePublishers(g, a, b), v => merged.push(v), comp => mergedComp.push(comp))
  publishValue(g, a, 'a1')
  publishValue(g, b, 'b1')
  publishValue(g, a, 'a2')
  finishPublisher(g, a)
  assert.deepEqual(mergedComp, [])
  publishValue(g, b, 'b2')
  finishPublisher(g, b)
  assert.deepEqual(merged, ['a1', 'b1', 'a2', 'b2'])
  assert.deepEqual(mergedComp, [{ type: 'finished' }])

  const many = []
  const manySource = createSubject(g, 'passthrough')
  const m1 = createSubject(g, 'passthrough')
  const m2 = createSubject(g, 'passthrough')
  const manyPublisher = send(manySource, 'mergeMany:', [g.object('NSArray', [m1, m2])])
  sinkPublisher(g, manyPublisher, v => many.push(v))
  publishValue(g, m1, 'B')
  publishValue(g, m2, 'C')
  assert.deepEqual(many, ['B', 'C'])

  // zip(_:)
  const z1 = createSubject(g, 'passthrough')
  const z2 = createSubject(g, 'passthrough')
  const zipped = [], zippedComp = []
  sinkPublisher(g, zipPublishers(g, z1, z2), v => zipped.push(v), comp => zippedComp.push(comp))
  publishValue(g, z1, 1)
  publishValue(g, z1, 2)
  publishValue(g, z2, 'x')
  publishValue(g, z2, 'y')
  finishPublisher(g, z2)
  assert.deepEqual(zipped, [[1, 'x'], [2, 'y']])
  assert.deepEqual(zippedComp, [{ type: 'finished' }])

  // prepend(_:) / append(_:) with values.
  const src = createSubject(g, 'passthrough')
  const head = send(src, 'prepend:', [str('head')])
  const wrapped = send(head, 'append:', [str('tail')])
  const order = [], orderComp = []
  sinkPublisher(g, wrapped, v => order.push(v), comp => orderComp.push(comp))
  publishValue(g, src, 'middle')
  assert.deepEqual(order, ['head', 'middle'])
  finishPublisher(g, src)
  assert.deepEqual(order, ['head', 'middle', 'tail'])
  assert.deepEqual(orderComp, [{ type: 'finished' }])

  // prependPublisher: runs before upstream; appendPublisher: runs after upstream finishes.
  const first = createJust(g, 'first')
  const second = createSubject(g, 'passthrough')
  const prepared = send(second, 'prependPublisher:', [first])
  const appended = send(prepared, 'appendPublisher:', [createJust(g, 'last')])
  const composed = [], composedComp = []
  sinkPublisher(g, appended, v => composed.push(v), comp => composedComp.push(comp))
  assert.deepEqual(composed, ['first'])
  assert.deepEqual(composedComp, [])
  publishValue(g, second, 'body')
  finishPublisher(g, second)
  assert.deepEqual(composed, ['first', 'body', 'last'])
  assert.deepEqual(composedComp, [{ type: 'finished' }])

  // prependPublisher failure fails immediately without subscribing upstream.
  const failing = createFail(g, 'head-failed')
  const never = createSubject(g, 'passthrough')
  const failedComps = [], failedVals = []
  sinkPublisher(g, send(never, 'prependPublisher:', [failing]), v => failedVals.push(v), x => failedComps.push(x))
  assert.deepEqual(failedVals, [])
  assert.deepEqual(failedComps, [{ type: 'failure', error: 'head-failed' }])
})

// ============================================================================
// 27. Combine retry & timeout
// ============================================================================

test('Combine retry resubscribes on failures and timeout fails with custom error after silence', t => {
  const { g, str, send } = makeGuest(t)

  // Deferred creates a fresh failing publisher for the first two subscriptions.
  let attempts = 0
  const flaky = createDeferred(g, () => {
    attempts++
    return attempts < 3 ? createFail(g, `err-${attempts}`) : createJust(g, 'recovered')
  })
  const retried = send(flaky, 'retry:', [2])
  const vals = [], comps = []
  sinkPublisher(g, retried, v => vals.push(v), c => comps.push(c))
  assert.equal(attempts, 3)
  assert.deepEqual(vals, ['recovered'])
  assert.deepEqual(comps, [{ type: 'finished' }])

  // Exhausted retry forwards the last failure.
  let failures = 0
  const alwaysFails = createDeferred(g, () => {
    failures++
    return createFail(g, `fail-${failures}`)
  })
  const retryLimit = send(alwaysFails, 'retry:', [2])
  const exhaustedComps = []
  sinkPublisher(g, retryLimit, () => assert.fail('must not emit'), c => exhaustedComps.push(c))
  assert.equal(failures, 3)
  assert.deepEqual(exhaustedComps, [{ type: 'failure', error: 'fail-3' }])

  // Timeout fails with the supplied custom error after the interval of silence.
  g._combineNowMs = 5000
  const source = createSubject(g, 'passthrough')
  const timed = send(source, 'timeout:scheduler:customError:', [str('main'), str('timed-out')], [0.1])
  const timedVals = [], timedComps = []
  sinkPublisher(g, timed, v => timedVals.push(v), c => timedComps.push(c))
  publishValue(g, source, 'tick')
  g._combineNowMs = 5050
  publishValue(g, source, 'tock')
  assert.equal(flushCombineWaiters(g, 5149), 0)
  assert.deepEqual(timedComps, [])
  g._combineNowMs = 5150
  assert.equal(flushCombineWaiters(g, 5150), 1)
  assert.deepEqual(timedVals, ['tick', 'tock'])
  assert.deepEqual(timedComps, [{ type: 'failure', error: 'timed-out' }])

  // Completing before the timeout cancels the timer.
  g._combineNowMs = 6000
  const fast = createSubject(g, 'passthrough')
  const timedFast = send(fast, 'timeout:scheduler:customError:', [str('main'), str('late')], [0.1])
  const fastComps = []
  sinkPublisher(g, timedFast, () => {}, c => fastComps.push(c))
  finishPublisher(g, fast)
  g._combineNowMs = 7000
  assert.equal(flushCombineWaiters(g, 7000), 0)
  assert.deepEqual(fastComps, [{ type: 'finished' }])

  // Cancellation clears the timeout waiter.
  g._combineNowMs = 8000
  const cancelSource = createSubject(g, 'passthrough')
  const timedCancel = send(cancelSource, 'timeout:scheduler:customError:', [str('main'), str('late')], [0.1])
  const cancelToken = sinkPublisher(g, timedCancel, () => {})
  g.objects.get(cancelToken).value.cancel()
  g._combineNowMs = 9000
  assert.equal(flushCombineWaiters(g, 9000), 0)
})

// ============================================================================
// 28. CryptoKit P384/P521 ECDSA/ECDH + SHA384/SHA512 HMAC & HKDF
// ============================================================================

test('CryptoKit P384/P521 ECDSA and ECDH interoperate with Node crypto in raw and DER formats', () => {
  const message = enc.encode('web-sim wave8 P384/P521 message')
  for (const [name, kp, publicKey, shared, sign, verify, toDer, fromDer, curve, hash] of [
    ['P384', p384Keypair, p384PublicKey, p384SharedSecret, p384Sign, p384Verify,
      p384SignatureToDer, p384SignatureFromDer, 'secp384r1', 'SHA384'],
    ['P521', p521Keypair, p521PublicKey, p521SharedSecret, p521Sign, p521Verify,
      p521SignatureToDer, p521SignatureFromDer, 'secp521r1', 'SHA512'],
  ]) {
    const key = kp()
    const fieldBytes = name === 'P384' ? 48 : 66
    assert.equal(key.privateKey.length, fieldBytes)
    assert.equal(key.publicKey.length, fieldBytes * 2)
    assert.equal(key.x963PublicKey.length, fieldBytes * 2 + 1)
    assert.equal(key.compressedPublicKey.length, fieldBytes + 1)
    assert.equal(key.x963PrivateKey.length, fieldBytes * 3 + 1)
    assert.deepEqual(kp(key.privateKey).publicKey, key.publicKey)
    assert.deepEqual(kp(key.x963PrivateKey).publicKey, key.publicKey)
    for (const rep of [key.publicKey, key.x963PublicKey, key.compressedPublicKey]) {
      const parsed = publicKey(rep)
      assert.deepEqual(parsed.rawRepresentation, key.publicKey)
      assert.deepEqual(parsed.x963Representation, key.x963PublicKey)
      assert.deepEqual(parsed.compressedRepresentation, key.compressedPublicKey)
    }
    const raw = sign(message, key.privateKey)
    assert.equal(raw.length, fieldBytes * 2)
    const der = toDer(raw)
    assert.equal(der[0], 0x30)
    assert.deepEqual(fromDer(der), raw)
    assert.equal(verify(raw, message, key.publicKey), true)
    assert.equal(verify(der, message, key.x963PublicKey), true)
    assert.equal(verify(der, message, key.compressedPublicKey), true)
    assert.equal(verify(raw, enc.encode('tampered'), key.publicKey), false)
    const bad = Uint8Array.from(raw)
    bad[0] ^= 1
    assert.equal(verify(bad, message, key.publicKey), false)
    assert.throws(() => kp(new Uint8Array(fieldBytes)), /CryptoKitError/)
    assert.throws(() => publicKey(new Uint8Array(fieldBytes * 2)), /CryptoKitError/)

    // Interoperability with Node ECDSA.
    const pair = generateKeyPairSync('ec', { namedCurve: curve })
    const jwk = pair.privateKey.export({ format: 'jwk' })
    const nodePriv = Buffer.from(jwk.d, 'base64url')
    const nodePub = Buffer.concat([Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])
    const ourDer = sign(message, nodePriv, { format: 'der' })
    const verifier = createVerify(hash)
    verifier.update(message)
    assert.equal(verifier.verify(pair.publicKey, ourDer), true)
    const signer = createSign(hash)
    signer.update(message)
    assert.equal(verify(signer.sign(pair.privateKey), message, nodePub), true)

    // Prehashed digest signing matches verification against the raw message.
    const digest = createHash(hash.toLowerCase()).update(message).digest()
    const digestSig = sign(digest, key.privateKey, { prehash: false })
    assert.equal(verify(digestSig, message, key.publicKey), true)

    // ECDH interoperates with Node and is symmetric.
    const alice = kp(), bob = kp()
    const sharedAB = shared(alice.privateKey, bob.publicKey)
    const sharedBA = shared(bob.privateKey, alice.compressedPublicKey)
    assert.equal(sharedAB.length, fieldBytes)
    assert.deepEqual(sharedAB, sharedBA)
    const nodeEcdh = createECDH(curve)
    nodeEcdh.generateKeys()
    assert.deepEqual(shared(alice.privateKey, nodeEcdh.getPublicKey()),
      Uint8Array.from(nodeEcdh.computeSecret(alice.x963PublicKey)))
  }
})

test('CryptoKit SHA384/SHA512 HMAC & HKDF match Node and P384/P521 Swift/ObjC ABI works', t => {
  const message = enc.encode('hmac-hkdf wave8')
  for (const [alg, hmacFn, nodeAlg, keyLen] of [
    ['sha384', hmacSha384, 'sha384', 48],
    ['sha512', hmacSha512, 'sha512', 64],
  ]) {
    const key = enc.encode('secret-key')
    const expected = createHmac(nodeAlg, key).update(message).digest()
    assert.deepEqual(hmacFn(key, message), Uint8Array.from(expected))
    const derived = hkdfDeriveKey(key, enc.encode('salt'), enc.encode('info'), keyLen, alg)
    const nodeDerived = hkdfSync(nodeAlg, key, enc.encode('salt'), enc.encode('info'), keyLen)
    assert.deepEqual(derived, new Uint8Array(nodeDerived))
  }
  assert.equal(hmacSha384('k', 'data').length, 48)
  assert.notDeepEqual(hmacSha256('k', 'data'), hmacSha384('k', 'data'))

  const { g, data, send, val, swift } = makeGuest(t, Foundation)
  for (const name of [
    'P384SigningPrivateKey', 'P384SigningPublicKey', 'P384SigningECDSASignature',
    'P384KeyAgreementPrivateKey', 'P384KeyAgreementPublicKey',
    'P521SigningPrivateKey', 'P521SigningPublicKey', 'P521SigningECDSASignature',
    'P521KeyAgreementPrivateKey', 'P521KeyAgreementPublicKey',
  ]) assert.equal(isCryptoKitClass(name), true, name)
  assert.ok(cryptoKitHostNames.has('_$s9CryptoKit4P384O7SigningO10PrivateKeyV20compactRepresentableAESb_tcfC'))
  assert.ok(cryptoKitHostNames.has('_$s9CryptoKit4P521O7SigningO10PrivateKeyV20compactRepresentableAESb_tcfC'))

  for (const curve of ['P384', 'P521']) {
    const priv = swift(`_$s9CryptoKit4${curve}O7SigningO10PrivateKeyVAEycfC`).x0
    assert.ok(priv > 0)
    assert.equal(g.objName(priv), `${curve}SigningPrivateKey`)
    const pub = send(priv, 'publicKey')
    const payload = data(`signed-${curve}`)
    const sig = swift(
      `_$s9CryptoKit4${curve}O7SigningO10PrivateKeyV9signature3forAC14ECDSASignatureVx_tK10Foundation12DataProtocolRzlF`,
      { 0: payload, 20: priv },
    )
    assert.equal(sig.x8, 0)
    assert.equal(send(pub, 'isValidSignature:for:', [sig.x0, payload]), 1)
    assert.equal(send(pub, 'isValidSignature:for:', [sig.x0, data('wrong')]), 0)
    const rawSig = val(send(sig.x0, 'rawRepresentation'))
    assert.equal(rawSig.length, curve === 'P384' ? 96 : 132)

    const kaA = swift(`_$s9CryptoKit4${curve}O12KeyAgreementO10PrivateKeyVAEycfC`).x0
    const kaB = swift(`_$s9CryptoKit4${curve}O12KeyAgreementO10PrivateKeyVAEycfC`).x0
    const ssAB = swift(
      `_$s9CryptoKit4${curve}O12KeyAgreementO10PrivateKeyV015sharedSecretFromdE04withAA06SharedH0VAC06PublicG0V_tKF`,
      { 0: send(kaB, 'publicKey'), 20: kaA },
    )
    const ssBA = swift(
      `_$s9CryptoKit4${curve}O12KeyAgreementO10PrivateKeyV015sharedSecretFromdE04withAA06SharedH0VAC06PublicG0V_tKF`,
      { 0: send(kaA, 'publicKey'), 20: kaB },
    )
    assert.equal(ssAB.x8, 0)
    assert.deepEqual(val(send(ssAB.x0, 'rawRepresentation')), val(send(ssBA.x0, 'rawRepresentation')))
  }
})

// ============================================================================
// 29. Foundation NSRegularExpression capture groups & replacement templates
// ============================================================================

test('NSRegularExpression exposes capture groups and expands $n/\\n replacement templates', t => {
  const { g, str, send, val, raw } = makeGuest(t)
  const pattern = g.object('NSRegularExpression', /(a)(b)?/)
  const text = str('xab a!')

  // matchesInString:options:range: returns NSTextCheckingResult objects with ranges.
  const matches = val(send(pattern, 'matchesInString:options:range:', [text, 0, 0, 6]))
  assert.equal(matches.length, 2)
  assert.equal(send(matches[0], 'numberOfRanges'), 3)
  assert.equal(send(matches[1], 'numberOfRanges'), 3)
  const range = (result, index) => {
    const pair = raw(result, 'rangeAtIndex:', [index])
    return [BigInt(pair[0]), BigInt(pair[1])]
  }
  assert.deepEqual(range(matches[0], 0), [1n, 2n])
  assert.deepEqual(range(matches[0], 1), [1n, 1n])
  assert.deepEqual(range(matches[0], 2), [2n, 1n])
  assert.deepEqual(range(matches[1], 0), [4n, 1n])
  assert.deepEqual(range(matches[1], 1), [4n, 1n])
  assert.equal(range(matches[1], 2)[0], (1n << 63n) - 1n)
  assert.equal(range(matches[1], 2)[1], 0n)

  const first = send(pattern, 'firstMatchInString:options:range:', [text, 0, 0, 6])
  assert.ok(first > 0)
  assert.equal(send(first, 'numberOfRanges'), 3)
  assert.equal(send(g.object('NSRegularExpression', /(z)/), 'firstMatchInString:options:range:', [text, 0, 0, 6]), 0)

  // $1/$2 and \1/\0 replacement templates both expand; range limits are preserved.
  const dollar = val(send(pattern, 'stringByReplacingMatchesInString:options:range:withTemplate:',
    [text, 0, 0, 6, str('<$1/$2>')]))
  assert.equal(dollar, 'x<a/b> <a/>!')
  const backslash = val(send(pattern, 'stringByReplacingMatchesInString:options:range:withTemplate:',
    [text, 0, 0, 6, str('[\\1:\\0]')]))
  assert.equal(backslash, 'x[a:ab] [a:a]!')
  const subrange = val(send(pattern, 'stringByReplacingMatchesInString:options:range:withTemplate:',
    [text, 0, 1, 2, str('($&)')]))
  assert.equal(subrange, 'x(ab) a!')
  const whole = val(send(pattern, 'stringByReplacingMatchesInString:options:range:withTemplate:',
    [text, 0, 0, 6, str('$$\\0')]))
  assert.equal(whole, 'x$ab $a!')
})

// ============================================================================
// 30. Foundation ISO8601 fractional seconds & DateComponentsFormatter
// ============================================================================

test('NSISO8601DateFormatter fractional seconds and DateComponentsFormatter positional/abbreviated durations', t => {
  for (const GuestClass of [Foundation, Views]) {
    const { g, str, send, val, raw } = makeGuest(t, GuestClass, { locale: 'en-US', timeZone: 'UTC' })
    const targetMs = Date.UTC(2025, 2, 15, 14, 30, 45, 250)
    const targetRef = targetMs / 1000 - 978307200
    const date = g.object('NSDate', targetRef)

    const iso = g.object('NSISO8601DateFormatter')
    send(iso, 'setFormatOptions:', [1907 | 2048])
    assert.equal(val(send(iso, 'stringFromDate:', [date])), '2025-03-15T14:30:45.250Z')
    const parsed = send(iso, 'dateFromString:', [str('2025-03-15T14:30:45.250Z')])
    assert.ok(Math.abs(val(parsed) - targetRef) < 1e-9)
    const tokyo = send(g.object('NSTimeZone'), 'timeZoneWithName:', [str('Asia/Tokyo')])
    send(iso, 'setTimeZone:', [tokyo])
    assert.equal(val(send(iso, 'stringFromDate:', [date])), '2025-03-15T23:30:45.250+09:00')
    const parsedTokyo = send(iso, 'dateFromString:', [str('2025-03-15T23:30:45.250+09:00')])
    assert.ok(Math.abs(val(parsedTokyo) - targetRef) < 1e-9)
    send(iso, 'setTimeZone:', [send(g.object('NSTimeZone'), 'timeZoneWithName:', [str('UTC')])])
    send(iso, 'setFormatOptions:', [1907])
    assert.equal(val(send(iso, 'stringFromDate:', [date])), '2025-03-15T14:30:45Z')

    const fmt = g.object('NSDateComponentsFormatter')
    // Positional style: 1:05 and 1:01:05.
    send(fmt, 'setUnitsStyle:', [0])
    let result = raw(fmt, 'stringFromTimeInterval:', [], [65])
    assert.equal(val(Number(result[0])), '1:05')
    result = raw(fmt, 'stringFromTimeInterval:', [], [3665])
    assert.equal(val(Number(result[0])), '1:01:05')

    // Abbreviated style: 2h 15m, 1m 5s and unit masks.
    send(fmt, 'setUnitsStyle:', [1])
    result = raw(fmt, 'stringFromTimeInterval:', [], [8100])
    assert.equal(val(Number(result[0])), '2h 15m')
    result = raw(fmt, 'stringFromTimeInterval:', [], [65])
    assert.equal(val(Number(result[0])), '1m 5s')
    send(fmt, 'setAllowedUnits:', [32 | 64])
    result = raw(fmt, 'stringFromTimeInterval:', [], [8100])
    assert.equal(val(Number(result[0])), '2h 15m')
    send(fmt, 'setMaximumUnitCount:', [1])
    result = raw(fmt, 'stringFromTimeInterval:', [], [8100])
    assert.equal(val(Number(result[0])), '2h')

    // Short/full styles and date/components entry points.
    send(fmt, 'setMaximumUnitCount:', [0])
    send(fmt, 'setAllowedUnits:', [32 | 64 | 128])
    send(fmt, 'setUnitsStyle:', [2])
    result = raw(fmt, 'stringFromTimeInterval:', [], [8100])
    assert.equal(val(Number(result[0])), '2 hr, 15 min')
    send(fmt, 'setUnitsStyle:', [3])
    result = raw(fmt, 'stringFromTimeInterval:', [], [8100])
    assert.equal(val(Number(result[0])), '2 hours, 15 minutes')
    send(fmt, 'setUnitsStyle:', [1])
    const comps = g.object('NSDateComponents', { hour: 2, minute: 30, second: 5 })
    assert.equal(val(send(fmt, 'stringFromDateComponents:', [comps])), '2h 30m 5s')
    const from = g.object('NSDate', 1000)
    const to = g.object('NSDate', 4665)
    assert.equal(val(send(fmt, 'stringFromDate:toDate:', [from, to])), '1h 1m 5s')
  }
})
