import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { Views } from '../runtime/ios/views.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'
import {
  SQLITE_CONSTRAINT,
  SQLITE_CONSTRAINT_CHECK,
  SQLITE_CONSTRAINT_FOREIGNKEY,
  SQLITE_OK,
  SQLITE_OPEN_CREATE,
  SQLITE_OPEN_READWRITE,
  SqliteDatabase,
  cleanupSqlite,
  sqlite3Import,
} from '../runtime/ios/sqlite3.mjs'
import {
  createModelConfiguration,
  createModelContainer,
  createSwiftDataModel,
  registerSwiftDataSchema,
  restoreSwiftData,
  snapshotSwiftData,
  swiftDataImport,
} from '../runtime/ios/swiftdata.mjs'
import {
  catchPublisher,
  combineHostNames,
  createDeferred,
  createEmpty,
  createFail,
  createFuture,
  createJust,
  createSubject,
  finishPublisher,
  flatMapPublisher,
  flushCombineWaiters,
  handleEventsPublisher,
  isCombineClass,
  mapErrorPublisher,
  mapPublisher,
  prefixPublisher,
  publishValue,
  replaceErrorPublisher,
  sinkPublisher,
  switchToLatestPublisher,
  throttlePublisher,
} from '../runtime/ios/combine.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))
const image = arm64Fixture(put => put(0x200, 0xd65f03c0))

function makeGuest(t, opts = {}) {
  const g = new Views(uc, image, { oil, ...opts })
  t.after(() => g.close())
  const send = (obj, selector, ...args) =>
    Number(g.call(g.symbol('_objc_msgSend'), [obj, g.cstring(selector), ...args])[0])
  return { g, send }
}

// ============================================================================
// 1. Foundation NSString Helpers (Unity IPA Launch Unblocker)
// ============================================================================

test('Foundation NSString helpers: stringByAppendingString:, prefixes/suffixes, casing, replace, componentsSeparatedByString:', t => {
  const { g, send } = makeGuest(t)
  const str = s => g.object('NSString', s)
  const strVal = ref => g.property(ref)

  // stringByAppendingString: (critical Unity IPA launch selector)
  const base = str('/var/mobile/Containers/Data/')
  const joined = send(base, 'stringByAppendingString:', str('Documents/il2cpp_data'))
  assert.equal(strVal(joined), '/var/mobile/Containers/Data/Documents/il2cpp_data')
  assert.equal(strVal(send(str('Hello, '), 'stringByAppendingString:', str('世界 🌍'))), 'Hello, 世界 🌍')
  assert.equal(strVal(send(str('solo'), 'stringByAppendingString:', str(''))), 'solo')

  // stringByAppendingPathExtension:
  assert.equal(strVal(send(str('/app/data/level1'), 'stringByAppendingPathExtension:', str('unity3d'))), '/app/data/level1.unity3d')
  assert.equal(strVal(send(str('/app/data/level1/'), 'stringByAppendingPathExtension:', str('bin'))), '/app/data/level1.bin')
  assert.equal(strVal(send(str('/app/data/level1'), 'stringByAppendingPathExtension:', str(''))), '/app/data/level1')

  // hasPrefix:, hasSuffix:, containsString:
  const sample = str('UnityFramework.framework')
  assert.equal(send(sample, 'hasPrefix:', str('Unity')), 1)
  assert.equal(send(sample, 'hasPrefix:', str('unity')), 0)
  assert.equal(send(sample, 'hasPrefix:', str('')), 0)
  assert.equal(send(sample, 'hasSuffix:', str('.framework')), 1)
  assert.equal(send(sample, 'hasSuffix:', str('.dylib')), 0)
  assert.equal(send(sample, 'hasSuffix:', str('')), 0)
  assert.equal(send(sample, 'containsString:', str('Frame')), 1)
  assert.equal(send(sample, 'containsString:', str('Missing')), 0)
  assert.equal(send(sample, 'containsString:', str('')), 0)

  // lowercaseString & uppercaseString
  assert.equal(strVal(send(str('Unity_iOS_AbC'), 'lowercaseString')), 'unity_ios_abc')
  assert.equal(strVal(send(str('Unity_iOS_AbC'), 'uppercaseString')), 'UNITY_IOS_ABC')

  // stringByReplacingOccurrencesOfString:withString:
  const replaced = send(
    str('a/b/c/b'),
    'stringByReplacingOccurrencesOfString:withString:',
    str('b'),
    str('XX'),
  )
  assert.equal(strVal(replaced), 'a/XX/c/XX')
  assert.equal(
    strVal(send(str('keep'), 'stringByReplacingOccurrencesOfString:withString:', str(''), str('Z'))),
    'keep',
  )

  // componentsSeparatedByString:
  const partsArr = send(str('alpha,beta,,gamma'), 'componentsSeparatedByString:', str(','))
  const parts = g.property(partsArr).map(ref => g.property(ref))
  assert.deepEqual(parts, ['alpha', 'beta', '', 'gamma'])
  const singleArr = send(str('whole'), 'componentsSeparatedByString:', str(''))
  assert.deepEqual(g.property(singleArr).map(ref => g.property(ref)), ['whole'])
})

// ============================================================================
// 2. SQLite CHECK & FOREIGN KEY Constraint Execution
// ============================================================================

test('SQLite CHECK constraints enforce column & table predicates, allow NULL, respect OR IGNORE, and roll back atomically', () => {
  const db = new SqliteDatabase()
  db.exec(`
    CREATE TABLE products (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL CHECK (length(name) >= 2),
      price REAL CONSTRAINT chk_price CHECK (price > 0),
      discount REAL DEFAULT 0,
      CONSTRAINT chk_margin CHECK (discount <= price)
    );
  `)

  // Valid row + NULL passes CHECK per SQLite 3-valued logic
  db.exec("INSERT INTO products(id, name, price, discount) VALUES (1, 'Widget', 25.0, 5.0)")
  db.exec("INSERT INTO products(id, name, price, discount) VALUES (2, 'Mystery', NULL, NULL)")
  assert.equal(db.query('SELECT COUNT(*) AS n FROM products')[0].n, 2n)

  // Column CHECK failure raises SQLITE_CONSTRAINT with extendedCode SQLITE_CONSTRAINT_CHECK
  assert.throws(
    () => db.exec("INSERT INTO products(id, name, price) VALUES (3, 'X', 10.0)"),
    err => err.code === SQLITE_CONSTRAINT && err.extendedCode === SQLITE_CONSTRAINT_CHECK && /CHECK constraint failed/.test(err.message),
  )
  assert.throws(
    () => db.exec("INSERT INTO products(id, name, price) VALUES (4, 'Free', 0)"),
    err => err.code === SQLITE_CONSTRAINT && err.extendedCode === SQLITE_CONSTRAINT_CHECK && err.message.includes('chk_price'),
  )
  // Table-level multi-column CHECK failure
  assert.throws(
    () => db.exec("INSERT INTO products(id, name, price, discount) VALUES (5, 'Loss', 10.0, 15.0)"),
    err => err.code === SQLITE_CONSTRAINT && err.extendedCode === SQLITE_CONSTRAINT_CHECK && err.message.includes('chk_margin'),
  )

  // Atomic multi-row INSERT rolls back earlier valid rows when a later row fails CHECK
  assert.throws(
    () => db.exec("INSERT INTO products(id, name, price) VALUES (10, 'Good', 50), (11, 'Bad', -1)"),
    err => err.code === SQLITE_CONSTRAINT && err.extendedCode === SQLITE_CONSTRAINT_CHECK,
  )
  assert.equal(db.query('SELECT COUNT(*) AS n FROM products')[0].n, 2n)

  // UPDATE CHECK failure leaves row unchanged
  assert.throws(
    () => db.exec('UPDATE products SET discount = 99 WHERE id = 1'),
    err => err.code === SQLITE_CONSTRAINT && err.extendedCode === SQLITE_CONSTRAINT_CHECK,
  )
  assert.equal(db.query('SELECT discount FROM products WHERE id = 1')[0].discount, 5.0)

  // INSERT OR IGNORE & UPDATE OR IGNORE skip failing CHECK rows
  db.exec("INSERT OR IGNORE INTO products(id, name, price) VALUES (20, 'OK', 12), (21, 'No', -5)")
  assert.deepEqual(db.query('SELECT id FROM products ORDER BY id').map(r => r.id), [1n, 2n, 20n])
  db.exec('UPDATE OR IGNORE products SET price = -10 WHERE id = 20')
  assert.equal(db.query('SELECT price FROM products WHERE id = 20')[0].price, 12.0)

  db.close()
})

test('SQLite FOREIGN KEY: parent validation, MATCH SIMPLE NULL, ON DELETE & ON UPDATE CASCADE/SET NULL/SET DEFAULT/RESTRICT, multi-level & composite FKs', () => {
  const db = new SqliteDatabase()
  db.exec(`
    CREATE TABLE orgs (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE teams (
      id INTEGER PRIMARY KEY,
      org_id INTEGER REFERENCES orgs(id) ON DELETE CASCADE ON UPDATE CASCADE,
      name TEXT
    );
    CREATE TABLE members (
      id INTEGER PRIMARY KEY,
      team_id INTEGER REFERENCES teams(id) ON DELETE CASCADE ON UPDATE CASCADE,
      mentor_id INTEGER REFERENCES members(id) ON DELETE SET NULL,
      name TEXT
    );
    CREATE TABLE audits (
      id INTEGER PRIMARY KEY,
      org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE RESTRICT ON UPDATE RESTRICT
    );
    CREATE TABLE tickets (
      id INTEGER PRIMARY KEY,
      org_id INTEGER DEFAULT 1 REFERENCES orgs(id) ON DELETE SET DEFAULT ON UPDATE SET DEFAULT,
      note TEXT
    );
  `)

  // PRAGMA foreign_keys is OFF by default -> orphan insert allowed
  db.exec("INSERT INTO teams(id, org_id, name) VALUES (999, 777, 'OrphanWhenOff')")
  db.exec('DELETE FROM teams WHERE id = 999')

  // Turn foreign keys ON
  db.exec('PRAGMA foreign_keys = ON')
  assert.equal(db.query('PRAGMA foreign_keys')[0].foreign_keys, 1n)

  // Seed parent orgs
  db.exec("INSERT INTO orgs(id, name) VALUES (1, 'FallbackOrg'), (2, 'Acme')")

  // Orphan INSERT fails with SQLITE_CONSTRAINT_FOREIGNKEY
  assert.throws(
    () => db.exec("INSERT INTO teams(id, org_id, name) VALUES (10, 999, 'Invalid')"),
    err => err.code === SQLITE_CONSTRAINT && err.extendedCode === SQLITE_CONSTRAINT_FOREIGNKEY,
  )
  // NULL FK passes (MATCH SIMPLE)
  db.exec("INSERT INTO teams(id, org_id, name) VALUES (10, NULL, 'Unassigned')")
  // Valid FK passes
  db.exec("INSERT INTO teams(id, org_id, name) VALUES (11, 2, 'Core')")
  db.exec("INSERT INTO members(id, team_id, mentor_id, name) VALUES (100, 11, NULL, 'Alice')")
  db.exec("INSERT INTO members(id, team_id, mentor_id, name) VALUES (101, 11, 100, 'Bob')")
  db.exec("INSERT INTO tickets(id, org_id, note) VALUES (500, 2, 'Migrate')")
  db.exec('INSERT INTO audits(id, org_id) VALUES (600, 2)')

  // UPDATE child to invalid parent fails
  assert.throws(
    () => db.exec('UPDATE teams SET org_id = 888 WHERE id = 11'),
    err => err.code === SQLITE_CONSTRAINT && err.extendedCode === SQLITE_CONSTRAINT_FOREIGNKEY,
  )

  // ON DELETE RESTRICT blocks deleting org 2 while audit row references it, and rolls back CASCADE/SET DEFAULT atomically!
  assert.throws(
    () => db.exec('DELETE FROM orgs WHERE id = 2'),
    err => err.code === SQLITE_CONSTRAINT && err.extendedCode === SQLITE_CONSTRAINT_FOREIGNKEY,
  )
  // Verify atomic rollback: org 2, team 11, members 100 & 101, ticket 500 still intact!
  assert.equal(db.query('SELECT COUNT(*) AS n FROM orgs WHERE id = 2')[0].n, 1n)
  assert.equal(db.query('SELECT COUNT(*) AS n FROM teams WHERE id = 11')[0].n, 1n)
  assert.equal(db.query('SELECT COUNT(*) AS n FROM members')[0].n, 2n)
  assert.equal(db.query('SELECT org_id FROM tickets WHERE id = 500')[0].org_id, 2n)

  // ON UPDATE RESTRICT blocks updating org 2's id while audit row references it
  assert.throws(
    () => db.exec('UPDATE orgs SET id = 20 WHERE id = 2'),
    err => err.code === SQLITE_CONSTRAINT && err.extendedCode === SQLITE_CONSTRAINT_FOREIGNKEY,
  )
  assert.equal(db.query('SELECT org_id FROM teams WHERE id = 11')[0].org_id, 2n)

  // Remove audit row -> ON UPDATE CASCADE (orgs -> teams) & ON UPDATE SET DEFAULT (tickets -> 1) both execute!
  db.exec('DELETE FROM audits WHERE id = 600')
  db.exec('UPDATE orgs SET id = 20 WHERE id = 2')
  assert.equal(db.query('SELECT org_id FROM teams WHERE id = 11')[0].org_id, 20n)
  assert.equal(db.query('SELECT org_id FROM tickets WHERE id = 500')[0].org_id, 1n)

  // ON DELETE SET NULL on self-referencing mentor_id
  db.exec('DELETE FROM members WHERE id = 100')
  assert.equal(db.query('SELECT mentor_id FROM members WHERE id = 101')[0].mentor_id, null)

  // Re-attach ticket 500 to org 20, then DELETE org 20:
  // -> teams 11 CASCADES -> members 101 CASCADES (3-level!) AND ticket 500 SET DEFAULT -> 1!
  db.exec('UPDATE tickets SET org_id = 20 WHERE id = 500')
  db.exec('DELETE FROM orgs WHERE id = 20')
  assert.deepEqual(db.query('SELECT id FROM orgs').map(r => r.id), [1n])
  assert.deepEqual(db.query('SELECT id FROM teams').map(r => r.id), [10n])
  assert.equal(db.query('SELECT COUNT(*) AS n FROM members')[0].n, 0n)
  assert.equal(db.query('SELECT org_id FROM tickets WHERE id = 500')[0].org_id, 1n)

  // Composite multi-column FOREIGN KEY + MATCH SIMPLE
  db.exec(`
    CREATE TABLE regions (country TEXT, code TEXT, PRIMARY KEY (country, code));
    CREATE TABLE offices (
      id INTEGER PRIMARY KEY,
      country TEXT,
      code TEXT,
      FOREIGN KEY (country, code) REFERENCES regions(country, code) ON DELETE CASCADE ON UPDATE CASCADE
    );
    INSERT INTO regions VALUES ('US', 'CA'), ('JP', 'TYO');
    INSERT INTO offices VALUES (1, 'US', 'CA'), (2, 'US', NULL);
  `)
  assert.throws(
    () => db.exec("INSERT INTO offices VALUES (3, 'US', 'NY')"),
    err => err.code === SQLITE_CONSTRAINT && err.extendedCode === SQLITE_CONSTRAINT_FOREIGNKEY,
  )
  db.exec("UPDATE regions SET code = 'SF' WHERE country = 'US' AND code = 'CA'")
  assert.equal(db.query('SELECT code FROM offices WHERE id = 1')[0].code, 'SF')
  db.exec("DELETE FROM regions WHERE country = 'US'")
  assert.deepEqual(db.query('SELECT id FROM offices').map(r => r.id), [2n])

  db.close()
})

test('SQLite ARM64 C ABI exposes SQLITE_CONSTRAINT_CHECK and SQLITE_CONSTRAINT_FOREIGNKEY via sqlite3_extended_errcode', t => {
  const { g } = makeGuest(t)
  const callI32 = (sym, regs = {}) => Number(BigInt.asIntN(32, g.call(g.symbol(sym), regs)[0]))
  const ppDb = g.alloc(8)
  assert.equal(
    callI32('_sqlite3_open_v2', { 0: g.cstring(':memory:'), 1: ppDb, 2: SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, 3: 0 }),
    SQLITE_OK,
  )
  const db = g.ptr(ppDb)

  const exec = sql => callI32('_sqlite3_exec', { 0: db, 1: g.cstring(sql), 2: 0, 3: 0, 4: 0 })
  assert.equal(exec('PRAGMA foreign_keys = ON; CREATE TABLE p(id INTEGER PRIMARY KEY, v INT CHECK(v > 0)); CREATE TABLE c(id INT, pid INT REFERENCES p(id));'), SQLITE_OK)

  // CHECK failure
  assert.equal(exec('INSERT INTO p VALUES (1, -5)'), SQLITE_CONSTRAINT)
  assert.equal(callI32('_sqlite3_errcode', { 0: db }), SQLITE_CONSTRAINT)
  assert.equal(callI32('_sqlite3_extended_errcode', { 0: db }), SQLITE_CONSTRAINT_CHECK)

  // FOREIGN KEY failure
  assert.equal(exec('INSERT INTO c VALUES (1, 42)'), SQLITE_CONSTRAINT)
  assert.equal(callI32('_sqlite3_errcode', { 0: db }), SQLITE_CONSTRAINT)
  assert.equal(callI32('_sqlite3_extended_errcode', { 0: db }), SQLITE_CONSTRAINT_FOREIGNKEY)

  assert.equal(callI32('_sqlite3_close_v2', { 0: db }), SQLITE_OK)
})

// ============================================================================
// 3. SwiftData Relationships (cascade / nullify / deny) & @Attribute(.unique)
// ============================================================================

test('SwiftData @Attribute(.unique): single & composite key upsert on save(), null non-collision, and update collision rejection', t => {
  const { g } = makeGuest(t)
  const container = createModelContainer(g, {
    name: 'UniqueStore',
    isStoredInMemoryOnly: true,
    schema: [
      { name: 'User', uniqueKeys: ['email'] },
      { name: 'TenantItem', uniqueKeys: [['tenant', 'slug']] },
    ],
  })
  const ctx = g.objects.get(g.objects.get(container).value.mainContextRef).value

  // Initial insert
  const u1 = ctx.insert(createSwiftDataModel(g, 'User', { email: 'ada@example.com', name: 'Ada', role: 'user' }))
  const uNull1 = ctx.insert(createSwiftDataModel(g, 'User', { email: null, name: 'Anon1' }))
  const uNull2 = ctx.insert(createSwiftDataModel(g, 'User', { email: null, name: 'Anon2' }))
  assert.equal(ctx.save(), true)
  const originalId = u1.id
  assert.equal(ctx.fetchCount({ entityName: 'User' }), 3) // nulls do NOT collide

  // Upsert via inserting a new model with the same unique email -> reuses existing ID!
  const u1Upsert = ctx.insert(createSwiftDataModel(g, 'User', { email: 'ada@example.com', name: 'Ada Lovelace', role: 'admin' }))
  assert.equal(ctx.save(), true)
  assert.equal(u1Upsert.id, originalId)
  assert.equal(ctx.fetchCount({ entityName: 'User' }), 3)
  const fetchedAda = ctx.fetch({ entityName: 'User', predicate: "email == 'ada@example.com'" })
  assert.equal(fetchedAda.length, 1)
  assert.equal(fetchedAda[0].fields.name, 'Ada Lovelace')
  assert.equal(fetchedAda[0].fields.role, 'admin')

  // Duplicate within the same save() batch collapses to 1 row
  ctx.insert(createSwiftDataModel(g, 'User', { email: 'bob@example.com', name: 'Bob v1' }))
  ctx.insert(createSwiftDataModel(g, 'User', { email: 'bob@example.com', name: 'Bob v2' }))
  assert.equal(ctx.save(), true)
  const bobs = ctx.fetch({ entityName: 'User', predicate: "email == 'bob@example.com'" })
  assert.equal(bobs.length, 1)
  assert.equal(bobs[0].fields.name, 'Bob v2')

  // Updating an existing user's unique key to collide with another existing user fails save()
  bobs[0].set('email', 'ada@example.com')
  assert.equal(ctx.save(), false)
  assert.equal(ctx.lastError?.code, 133021)
  ctx.rollback()

  // Composite unique key upsert
  const ti1 = ctx.insert(createSwiftDataModel(g, 'TenantItem', { tenant: 'acme', slug: 'home', version: 1 }))
  ctx.insert(createSwiftDataModel(g, 'TenantItem', { tenant: 'globex', slug: 'home', version: 1 }))
  assert.equal(ctx.save(), true)
  assert.equal(ctx.fetchCount({ entityName: 'TenantItem' }), 2)

  const ti1New = ctx.insert(createSwiftDataModel(g, 'TenantItem', { tenant: 'acme', slug: 'home', version: 2 }))
  assert.equal(ctx.save(), true)
  assert.equal(ti1New.id, ti1.id)
  assert.equal(ctx.fetchCount({ entityName: 'TenantItem' }), 2)
  assert.equal(ctx.fetch({ entityName: 'TenantItem', predicate: "tenant == 'acme'" })[0].fields.version, 2)
})

test('SwiftData @Relationship deleteRule: cascade (multi-level), nullify (to-one & to-many), and deny (with Swift ABI error)', t => {
  const { g } = makeGuest(t)
  const cfg = createModelConfiguration(g, { name: 'RelStore', isStoredInMemoryOnly: false })
  const container = createModelContainer(g, {
    configuration: cfg,
    schema: [
      {
        name: 'Workspace',
        relationships: {
          folders: { target: 'Folder', deleteRule: 'cascade', inverse: 'workspace' },
        },
      },
      {
        name: 'Folder',
        relationships: {
          workspace: { target: 'Workspace', deleteRule: 'nullify', inverse: 'folders' },
          notes: { target: 'Note', deleteRule: 'cascade', inverse: 'folder' },
        },
      },
      {
        name: 'Note',
        relationships: {
          folder: { target: 'Folder', deleteRule: 'nullify', inverse: 'notes' },
          author: { target: 'Author', deleteRule: 'nullify', inverse: 'notes' },
        },
      },
      {
        name: 'Author',
        relationships: {
          notes: { target: 'Note', deleteRule: 'nullify', inverse: 'author' },
        },
      },
      {
        name: 'Vault',
        relationships: {
          secrets: { target: 'Secret', deleteRule: 'deny', inverse: 'vault' },
        },
      },
      {
        name: 'Secret',
        relationships: {
          vault: { target: 'Vault', deleteRule: 'nullify', inverse: 'secrets' },
        },
      },
    ],
  })
  const ctxRef = g.objects.get(container).value.mainContextRef
  const ctx = g.objects.get(ctxRef).value

  // 1. Multi-level CASCADE: Workspace -> Folder -> Note
  const ws = ctx.insert(createSwiftDataModel(g, 'Workspace', { name: 'Work' }))
  const folder = ctx.insert(createSwiftDataModel(g, 'Folder', { name: 'Specs', workspace: ws }))
  const author = ctx.insert(createSwiftDataModel(g, 'Author', { name: 'Grace' }))
  const n1 = ctx.insert(createSwiftDataModel(g, 'Note', { title: 'Spec 1', folder, author }))
  const n2 = ctx.insert(createSwiftDataModel(g, 'Note', { title: 'Spec 2', folder, author }))
  ws.set('folders', [folder])
  folder.set('notes', [n1, n2])
  author.set('notes', [n1, n2])
  assert.equal(ctx.save(), true)

  // Snapshot -> restore into fresh guest hydrates SwiftData relationships (both to-one and to-many array!)
  const snap = JSON.parse(JSON.stringify(snapshotSwiftData(g)))
  const { g: g2 } = makeGuest(t)
  restoreSwiftData(g2, snap)
  const c2 = createModelContainer(g2, { name: 'RelStore' })
  registerSwiftDataSchema(g2, c2, {
    Author: { relationships: { notes: { target: 'Note', deleteRule: 'nullify', inverse: 'author' } } },
    Note: { relationships: { author: { target: 'Author', deleteRule: 'nullify', inverse: 'notes' } } },
  })
  const ctx2 = g2.objects.get(g2.objects.get(c2).value.mainContextRef).value
  const restoredNotes = ctx2.fetch({ entityName: 'Note', sortBy: [{ key: 'title', ascending: true }] })
  assert.equal(restoredNotes.length, 2)
  assert.equal(restoredNotes[0].fields.author.fields.name, 'Grace')
  const restoredAuthor = ctx2.fetch({ entityName: 'Author' })[0]
  assert.equal(restoredAuthor.fields.notes.length, 2)

  // 2. NULLIFY on Author delete -> notes survive with author === null!
  ctx2.delete(restoredAuthor)
  assert.equal(restoredNotes[0].fields.author, null)
  assert.equal(restoredNotes[1].fields.author, null)
  assert.equal(ctx2.save(), true)
  assert.equal(ctx2.fetchCount({ entityName: 'Author' }), 0)
  assert.equal(ctx2.fetchCount({ entityName: 'Note' }), 2)
  assert.equal(ctx2.fetch({ entityName: 'Note' })[0].fields.author, null)

  // 3. CASCADE delete on original guest: deleting Workspace cascades to Folder AND both Notes,
  // AND nullifies Author.notes array!
  ctx.delete(ws)
  // Pending fetch already reflects cascade before save
  assert.equal(ctx.fetchCount({ entityName: 'Workspace' }), 0)
  assert.equal(ctx.fetchCount({ entityName: 'Folder' }), 0)
  assert.equal(ctx.fetchCount({ entityName: 'Note' }), 0)
  assert.deepEqual(author.fields.notes, [])
  assert.equal(ctx.save(), true)
  assert.equal(ctx.fetchCount({ entityName: 'Workspace' }), 0)
  assert.equal(ctx.fetchCount({ entityName: 'Folder' }), 0)
  assert.equal(ctx.fetchCount({ entityName: 'Note' }), 0)
  assert.equal(ctx.fetchCount({ entityName: 'Author' }), 1)

  // 4. DENY rule: deleting Vault with live Secret is blocked on save() (and sets x21 error via Swift ABI!)
  const vault = ctx.insert(createSwiftDataModel(g, 'Vault', { label: 'Keys' }))
  const secret = ctx.insert(createSwiftDataModel(g, 'Secret', { value: 'top-secret', vault }))
  vault.set('secrets', [secret])
  assert.equal(ctx.save(), true)

  ctx.delete(vault)
  assert.equal(ctx.save(), false)
  assert.equal(ctx.lastError?.code, 1600)
  // Swift ABI ModelContext.save() also reports NSError in x21
  const regs = g.call(g.symbol('_$s9SwiftData12ModelContextC4saveyyKF'), { 20: ctxRef, 21: 0 })
  assert.ok(Number(regs[8]) > 0)
  assert.equal(g.property(Number(regs[8])).code, 1600)
  // Vault & Secret remain persisted in store
  assert.equal(ctx.fetchCount({ entityName: 'Vault', includePendingChanges: false }), 1)
  assert.equal(ctx.fetchCount({ entityName: 'Secret', includePendingChanges: false }), 1)

  // Deleting BOTH Secret and Vault allows save() to succeed!
  ctx.delete(secret)
  assert.equal(ctx.save(), true)
  assert.equal(ctx.fetchCount({ entityName: 'Vault' }), 0)
  assert.equal(ctx.fetchCount({ entityName: 'Secret' }), 0)
})

// ============================================================================
// 4. Combine Operators Parity
// ============================================================================

test('Combine: Future (eager, sync/async, failure, idempotent replay) & Deferred (lazy per-subscriber)', t => {
  const { g } = makeGuest(t)
  assert.equal(isCombineClass('Future'), true)
  assert.equal(isCombineClass('Deferred'), true)
  assert.ok(combineHostNames.has('_$s7Combine6FutureCMa'))
  assert.ok(combineHostNames.has('_$s7Combine8DeferredVMa'))

  // Future executes eagerly upon creation
  let eagerCalls = 0
  let savedPromise = null
  const asyncFut = createFuture(g, promise => {
    eagerCalls++
    savedPromise = promise
  })
  assert.equal(eagerCalls, 1)

  const aVals = [], aComps = [], bVals = [], bComps = []
  sinkPublisher(g, asyncFut, v => aVals.push(v), c => aComps.push(c))
  sinkPublisher(g, asyncFut, v => bVals.push(v), c => bComps.push(c))
  assert.deepEqual(aVals, [])
  savedPromise.success(42)
  savedPromise.success(99) // ignored (at most once)
  assert.deepEqual(aVals, [42])
  assert.deepEqual(bVals, [42])
  assert.deepEqual(aComps, [{ type: 'finished' }])

  // Late subscriber receives replayed value + finished immediately
  const lateVals = [], lateComps = []
  sinkPublisher(g, asyncFut, v => lateVals.push(v), c => lateComps.push(c))
  assert.deepEqual(lateVals, [42])
  assert.deepEqual(lateComps, [{ type: 'finished' }])
  assert.equal(eagerCalls, 1) // never re-runs executor

  // Synchronous failure Future + replay
  const failFut = createFuture(g, promise => promise({ type: 'failure', error: 'net-err' }))
  const fComps = []
  sinkPublisher(g, failFut, () => assert.fail('must not emit'), c => fComps.push(c))
  assert.deepEqual(fComps, [{ type: 'failure', error: 'net-err' }])

  // Deferred is lazy and invokes factory once per subscription
  let factoryCalls = 0
  const def = createDeferred(g, () => {
    factoryCalls++
    return createJust(g, `run-${factoryCalls}`)
  })
  assert.equal(factoryCalls, 0)
  const d1 = [], d2 = []
  sinkPublisher(g, def, v => d1.push(v))
  assert.equal(factoryCalls, 1)
  sinkPublisher(g, def, v => d2.push(v))
  assert.equal(factoryCalls, 2)
  assert.deepEqual(d1, ['run-1'])
  assert.deepEqual(d2, ['run-2'])
})

test('Combine: flatMap (unlimited & maxPublishers queuing, errors, cancellation) & switchToLatest', t => {
  const { g } = makeGuest(t)

  // flatMap unlimited interleaving
  const outer = createSubject(g, 'passthrough')
  const inners = new Map()
  const fm = flatMapPublisher(g, outer, key => {
    const s = createSubject(g, 'passthrough')
    inners.set(key, s)
    return s
  })
  const vals = [], comps = []
  sinkPublisher(g, fm, v => vals.push(v), c => comps.push(c))
  publishValue(g, outer, 'A')
  publishValue(g, outer, 'B')
  publishValue(g, inners.get('A'), 'a1')
  publishValue(g, inners.get('B'), 'b1')
  publishValue(g, inners.get('A'), 'a2')
  finishPublisher(g, outer)
  assert.deepEqual(comps, []) // still waiting for active inners
  finishPublisher(g, inners.get('A'))
  assert.deepEqual(comps, [])
  finishPublisher(g, inners.get('B'))
  assert.deepEqual(vals, ['a1', 'b1', 'a2'])
  assert.deepEqual(comps, [{ type: 'finished' }])

  // flatMap with maxPublishers: 1 queues outer values until active inner completes
  const qOuter = createSubject(g, 'passthrough')
  const spawned = []
  const qInners = []
  const fmSerial = flatMapPublisher(g, qOuter, 1, v => {
    spawned.push(v)
    const s = createSubject(g, 'passthrough')
    qInners.push(s)
    return s
  })
  const qVals = [], qComps = []
  sinkPublisher(g, fmSerial, v => qVals.push(v), c => qComps.push(c))
  publishValue(g, qOuter, 1)
  publishValue(g, qOuter, 2)
  publishValue(g, qOuter, 3)
  finishPublisher(g, qOuter)
  assert.deepEqual(spawned, [1]) // 2 and 3 are queued!
  publishValue(g, qInners[0], 'v1')
  finishPublisher(g, qInners[0])
  assert.deepEqual(spawned, [1, 2])
  publishValue(g, qInners[1], 'v2')
  finishPublisher(g, qInners[1])
  assert.deepEqual(spawned, [1, 2, 3])
  publishValue(g, qInners[2], 'v3')
  finishPublisher(g, qInners[2])
  assert.deepEqual(qVals, ['v1', 'v2', 'v3'])
  assert.deepEqual(qComps, [{ type: 'finished' }])

  // switchToLatest cancels previous inner when new inner arrives
  const swOuter = createSubject(g, 'passthrough')
  const sw = switchToLatestPublisher(g, swOuter)
  const swVals = [], swComps = []
  sinkPublisher(g, sw, v => swVals.push(v), c => swComps.push(c))
  const inner1 = createSubject(g, 'passthrough')
  const inner2 = createSubject(g, 'passthrough')
  publishValue(g, swOuter, inner1)
  publishValue(g, inner1, 'old-1')
  publishValue(g, swOuter, inner2)
  publishValue(g, inner1, 'stale-ignored') // inner1 was cancelled!
  publishValue(g, inner2, 'new-1')
  finishPublisher(g, swOuter)
  assert.deepEqual(swComps, []) // inner2 still open
  publishValue(g, inner2, 'new-2')
  finishPublisher(g, inner2)
  assert.deepEqual(swVals, ['old-1', 'new-1', 'new-2'])
  assert.deepEqual(swComps, [{ type: 'finished' }])
})

test('Combine: catch, replaceError, mapError, and handleEvents', t => {
  const { g } = makeGuest(t)

  // catch recovers from upstream failure using fallback publisher
  const src1 = createSubject(g, 'passthrough')
  const recovered = catchPublisher(g, src1, err => createJust(g, `recovered:${err}`))
  const rVals = [], rComps = []
  sinkPublisher(g, recovered, v => rVals.push(v), c => rComps.push(c))
  publishValue(g, src1, 'ok')
  finishPublisher(g, src1, 'boom')
  assert.deepEqual(rVals, ['ok', 'recovered:boom'])
  assert.deepEqual(rComps, [{ type: 'finished' }])

  // replaceError emits fallback value & finishes
  const src2 = createSubject(g, 'passthrough')
  const replaced = replaceErrorPublisher(g, src2, 'default-value')
  const repVals = [], repComps = []
  sinkPublisher(g, replaced, v => repVals.push(v), c => repComps.push(c))
  publishValue(g, src2, 'first')
  finishPublisher(g, src2, 'oops')
  assert.deepEqual(repVals, ['first', 'default-value'])
  assert.deepEqual(repComps, [{ type: 'finished' }])

  // mapError transforms failure error
  const mappedErr = mapErrorPublisher(g, createFail(g, 'raw-404'), err => `wrapped(${err})`)
  const mComps = []
  sinkPublisher(g, mappedErr, () => assert.fail('must not emit'), c => mComps.push(c))
  assert.deepEqual(mComps, [{ type: 'failure', error: 'wrapped(raw-404)' }])

  // handleEvents lifecycle hooks: normal completion does NOT trigger receiveCancel
  const log = []
  const src3 = createSubject(g, 'passthrough')
  const tracked = handleEventsPublisher(g, src3, {
    receiveSubscription: () => log.push('sub'),
    receiveRequest: () => log.push('req'),
    receiveOutput: v => log.push(`out:${v}`),
    receiveCompletion: c => log.push(`comp:${c.type}`),
    receiveCancel: () => log.push('cancel'),
  })
  const hVals = []
  sinkPublisher(g, tracked, v => hVals.push(v))
  publishValue(g, src3, 10)
  publishValue(g, src3, 20)
  finishPublisher(g, src3)
  assert.deepEqual(hVals, [10, 20])
  assert.deepEqual(log, ['sub', 'req', 'out:10', 'out:20', 'comp:finished'])

  // handleEvents explicit cancel fires receiveCancel
  const cancelLog = []
  const src4 = createSubject(g, 'passthrough')
  const trackedCancel = handleEventsPublisher(g, src4, {
    receiveOutput: v => cancelLog.push(`out:${v}`),
    receiveCancel: () => cancelLog.push('cancel'),
  })
  const token = sinkPublisher(g, trackedCancel, () => {})
  publishValue(g, src4, 1)
  g.objects.get(token).value.cancel()
  publishValue(g, src4, 2)
  assert.deepEqual(cancelLog, ['out:1', 'cancel'])
})

test('Combine: scheduler-backed throttle(for:scheduler:latest:) supports latest: true and latest: false and cancellation', t => {
  const { g } = makeGuest(t)
  g._combineNowMs = 1000

  // latest: true
  const sLatest = createSubject(g, 'passthrough')
  const tLatest = throttlePublisher(g, sLatest, 0.1, 'main', true)
  const latestVals = []
  const tok1 = sinkPublisher(g, tLatest, v => latestVals.push(v))

  publishValue(g, sLatest, 'a') // t=1000 -> emitted immediately, window [1000..1100]
  assert.deepEqual(latestVals, ['a'])
  g._combineNowMs = 1030
  publishValue(g, sLatest, 'b') // buffered
  g._combineNowMs = 1070
  publishValue(g, sLatest, 'c') // replaces 'b' (latest: true)
  assert.equal(flushCombineWaiters(g, 1099), 0)
  assert.deepEqual(latestVals, ['a'])

  // Window expires at t=1100 -> emits 'c', opens next window [1100..1200]
  g._combineNowMs = 1100
  assert.equal(flushCombineWaiters(g, 1100), 1)
  assert.deepEqual(latestVals, ['a', 'c'])

  // Nothing arrives during [1100..1200] -> window closes cleanly at t=1200
  g._combineNowMs = 1200
  assert.equal(flushCombineWaiters(g, 1200), 1)
  assert.deepEqual(latestVals, ['a', 'c'])

  // Next value at t=1500 emits immediately again!
  g._combineNowMs = 1500
  publishValue(g, sLatest, 'd')
  assert.deepEqual(latestVals, ['a', 'c', 'd'])
  g.objects.get(tok1).value.cancel()

  // latest: false (keeps FIRST value within throttle window!)
  g._combineNowMs = 2000
  const sFirst = createSubject(g, 'passthrough')
  const tFirst = throttlePublisher(g, sFirst, 0.1, 'main', false)
  const firstVals = []
  const tok2 = sinkPublisher(g, tFirst, v => firstVals.push(v))

  publishValue(g, sFirst, 'x1') // immediate
  g._combineNowMs = 2020
  publishValue(g, sFirst, 'x2') // kept (first in window)
  g._combineNowMs = 2060
  publishValue(g, sFirst, 'x3') // ignored (latest: false)
  g._combineNowMs = 2100
  assert.equal(flushCombineWaiters(g, 2100), 1)
  assert.deepEqual(firstVals, ['x1', 'x2'])

  // Cancel clears pending throttled value
  publishValue(g, sFirst, 'x4')
  g.objects.get(tok2).value.cancel()
  g._combineNowMs = 2250
  assert.equal(flushCombineWaiters(g, 2250), 0)
  assert.deepEqual(firstVals, ['x1', 'x2'])

  // Verify Swift ABI symbols are registered
  for (const sym of [
    '_$s7Combine9PublisherPAAE8throttle3for9scheduler6latestAA10PublishersO8ThrottleVy_xqd__G17SchedulerTimeType_6StrideQYd___qd__SbtAA0I0Rd__lF',
    '_$s7Combine9PublisherPAAE7flatMap13maxPublishers_AA0F0O04FlatD0Vy_qd__xGAA11SubscribersO6DemandV_qd__6OutputQzctAaBRd__7FailureQyd__AMRtzlF',
    '_$s7Combine9PublisherPAAE14switchToLatestAA10PublishersO06SwitchdE0Vy_6OutputQzxGyAA0B0AHRpz7FailureQyd__AIRtzlF',
    '_$s7Combine9PublisherPAAE5catchyAA10PublishersO5CatchVy_xqd__Gqd__7FailureQzclAaBRd__6OutputQyd__AJRtzlF',
    '_$s7Combine9PublisherPAAE12replaceError4withAA10PublishersO07ReplaceE0Vy_xG6OutputQz_tF',
    '_$s7Combine9PublisherPAAE8mapErroryAA10PublishersO03MapE0Vy_xqd__Gqd__7FailureQzcs0E0Rd__lF',
    '_$s7Combine9PublisherPAAE12handleEvents19receiveSubscription0E6Output0E10Completion0E6Cancel0E7RequestAA10PublishersO06HandleD0Vy_xGyAA0G0_pcSg_y0H0QzcSgyAA11SubscribersO0I0Oy_7FailureQzGcSgSgyycSgyAP6DemandVcSgtF',
  ]) {
    assert.equal(combineHostNames.has(sym), true, `missing Combine symbol ${sym}`)
  }
})
