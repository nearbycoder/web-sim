import assert from 'node:assert/strict'
import test from 'node:test'
import { SQLITE_CONSTRAINT, SQLITE_DONE, SQLITE_ROW, SqliteDatabase } from '../runtime/ios/sqlite3.mjs'

// Preserve storage classes and duplicate result columns, just as the guest
// observes them through sqlite3_column_*.
function rows(db, sql, args = []) {
  const stmt = db.prepare(sql)
  stmt.bindAll(args)
  const result = []
  let rc
  while ((rc = stmt.step()) === SQLITE_ROW) result.push(stmt.currentRow())
  assert.equal(rc, SQLITE_DONE, db.lastErrmsg)
  stmt.finalize()
  return result
}

test('operator precedence, bound parameter order and SQL three-valued logic', () => {
  const db = new SqliteDatabase()
  assert.deepEqual(rows(db, `
    SELECT 0 = 0 < 0, 1 IS NULL < 3, NOT 1 = 2 AND 3 = 3, 1 OR 0 AND 0,
           1 BETWEEN 3 = 3 AND 2, 2 BETWEEN 1 AND 2 = 1, 5 NOT BETWEEN 2 AND 4,
           3 + 2 * 2, -1 + 2 || 3, 'AND' || ' OR', :id BETWEEN ?2 AND ? AND :id = ?4
  `, [5n, 3n, 6n, 5n]), [[1n, 0n, 1n, 1n, 1n, 1n, 1n, 7n, 22n, 'AND OR', 1n]])
  assert.deepEqual(rows(db, `
    SELECT NULL IS NULL, NULL NOT NULL, NULL IS NOT TRUE, -3 IS TRUE, -3 IS 1,
           '0abc' IS FALSE, 0 IS NOT FALSE, NULL IS DISTINCT FROM NULL,
           2 IS NOT DISTINCT FROM 2, NULL NOT IN (), NULL IN (SELECT 1 WHERE 0),
           1 IN (NULL, 1), 1 NOT IN (NULL, 2), 3 BETWEEN NULL AND 1, 3 BETWEEN NULL AND 4
  `), [[1n, 0n, 1n, 1n, 0n, 1n, 0n, 0n, 1n, 1n, 0n, 1n, null, 0n, null]])

  const values = [0n, 2n, null]
  const and = [[0n, 0n, 0n], [0n, 1n, null], [0n, null, null]]
  const or = [[0n, 1n, null], [1n, 1n, 1n], [null, 1n, null]]
  const stmt = db.prepare('SELECT ?1 AND ?2 AS a, ?1 OR ?2 AS b, NOT ?1 AS c')
  for (const [i, x] of values.entries()) {
    for (const [j, y] of values.entries()) {
      stmt.bindAll([x, y])
      assert.deepEqual(stmt.all(), [{ a: and[i][j], b: or[i][j], c: [1n, 0n, null][i] }])
    }
  }
})

test('affinity and collation follow columns, CAST, aliases, joins, views and correlated subqueries', () => {
  const db = new SqliteDatabase()
  db.exec(`
    CREATE TABLE items(id INTEGER PRIMARY KEY, n NUMERIC, label TEXT COLLATE NOCASE, code TEXT, data BLOB);
    INSERT INTO items VALUES(1, 2, 'Zulu', '2', 2), (2, 1, 'apple', '01', 1), (3, NULL, NULL, '3', NULL);
    CREATE TABLE info(id TEXT, label TEXT);
    INSERT INTO info VALUES('01', 'zulu'), ('2', 'APPLE');
    CREATE VIEW named AS SELECT id, label AS title FROM items;
  `)
  assert.deepEqual(rows(db, `
    SELECT n = ?1, +n = ?1, code = n, code = data, code = +data, n IS ?1,
           n BETWEEN '1' AND '3', label IN ('zulu'), label IN ('zulu' COLLATE BINARY),
           CASE label WHEN 'zulu' THEN code END, CASE n WHEN ?1 THEN 'found' END
    FROM items WHERE id = '1'
  `, ['2']), [[1n, 0n, 1n, 0n, 1n, 1n, 1n, 1n, 0n, '2', 'found']])
  assert.deepEqual(rows(db, `
    SELECT CAST('1' AS NUMERIC) = '1', CAST(2 AS TEXT) = 2,
           'a' COLLATE BINARY = 'A' COLLATE NOCASE, 'ok  ' COLLATE RTRIM = 'ok',
           'Å' COLLATE NOCASE = 'å', '📝' > '\ue000', '01' IN (SELECT id FROM items),
           'zulu' IN (SELECT title FROM named), 'a' COLLATE NOCASE BETWEEN 'A' AND 'A'
  `), [[1n, 1n, 0n, 1n, 0n, 1n, 1n, 1n, 1n]])
  assert.deepEqual(rows(db, `
    SELECT id, EXISTS (SELECT 1 FROM info WHERE info.id = items.id),
           (SELECT label FROM info WHERE info.id = items.id),
           id IN (SELECT id FROM info WHERE items.label = info.label)
    FROM items ORDER BY id
  `), [[1n, 1n, 'zulu', 1n], [2n, 1n, 'APPLE', 1n], [3n, 0n, null, 0n]])
  assert.deepEqual(rows(db, 'SELECT items.id FROM items JOIN info USING(id,label) ORDER BY items.id'), [[1n], [2n]])
  assert.deepEqual(rows(db, `
    WITH q AS (SELECT * FROM named) SELECT id, title AS name FROM q ORDER BY name NULLS LAST
  `), [[2n, 'apple'], [1n, 'Zulu'], [3n, null]])
  assert.deepEqual(rows(db, 'SELECT id FROM items ORDER BY label COLLATE BINARY DESC NULLS FIRST'),
    [[3n], [2n], [1n]])
  assert.deepEqual(rows(db, 'SELECT label FROM items ORDER BY 1 DESC'), [['Zulu'], ['apple'], [null]])
})

test('tuple membership, SQL integer arithmetic and lazy branches retain NULL and type semantics', () => {
  const db = new SqliteDatabase()
  assert.deepEqual(rows(db, `
    SELECT (1,2) = (1,2), (1,2) = ('1',2), (1,NULL) IN ((1,2),(3,4)),
           (1,NULL) IN ((2,2),(3,4)), (1,NULL) IS (1,NULL), (NULL,2) = (1,3),
           (1,2) IN (VALUES (3,4),(1,2)), (2,NULL) > (1,3), (1,NULL) < (1,4)
  `), [[1n, 0n, null, 0n, 1n, 0n, 1n, 1n, null]])
  assert.deepEqual(rows(db, `
    SELECT 1 << -1, -1 << 64, 128 >> -4, -50 >> 80, -4 / 3, 1 / 0, 3.5 % 2,
           typeof(9223372036854775807 + 1), 9007199254740993 > 9007199254740992.0,
           CASE WHEN 1 THEN 7 ELSE abs(-9223372036854775807 - 1) END,
           coalesce(1, 'x' LIKE 'x' ESCAPE 'bad'), ifnull(2, 'x' LIKE 'x' ESCAPE 'bad'),
           iif(0, 'x' LIKE 'x' ESCAPE 'bad', 3)
  `), [[0n, 0n, 2048n, -1n, -1n, null, 1, 'real', 1n, 7n, 1n, 2n, 3n]])
})

test('a nested explicit COLLATE belongs to its entire operand but stops at subqueries', () => {
  const db = new SqliteDatabase()
  assert.deepEqual(rows(db, `
    SELECT iif(1, 'hi', 'x' COLLATE NOCASE) = 'Hi',
           iif(1, 'hi' COLLATE NOCASE, 3) BETWEEN NULL AND 'Hi',
           CASE WHEN 1 THEN 'hi' ELSE 'x' COLLATE NOCASE END = 'Hi',
           CAST('hi' COLLATE NOCASE || '' COLLATE BINARY AS TEXT) = 'Hi',
           ('hi' || '' COLLATE BINARY) = 'Hi' COLLATE NOCASE,
           lower('HI' COLLATE NOCASE) = 'Hi',
           (SELECT 'hi' COLLATE NOCASE) = 'Hi'
  `), [[1n, null, 1n, 1n, 0n, 1n, 0n]])
})

test('numeric casts keep SQLite storage classes, precision boundaries and signed zero', () => {
  const db = new SqliteDatabase()
  assert.deepEqual(rows(db, `
    SELECT CAST('3.0' AS NUMERIC), CAST(3.0 AS NUMERIC), CAST('4e2xxx' AS NUMERIC),
           CAST('2251799813685247.0' AS NUMERIC), CAST('2251799813685248.0' AS NUMERIC),
           -CAST(0.0 AS NUMERIC), -(+0.0), 0.0 * 1e999, CAST(-0.0 AS TEXT), CAST(1e-5 AS TEXT)
  `), [[3n, 3, 400n, 2251799813685247n, 2251799813685248, 0, -0, null, '0.0', '1.0e-05']])
  assert.deepEqual(rows(db, `
    SELECT CAST(1.1 AS TEXT), CAST(1.0e-2 / 3 AS TEXT), CAST(1.0 / 9 AS TEXT),
           CAST(-81029.7700022486 AS TEXT), CAST(1e17 AS TEXT), CAST(1e16 AS TEXT)
  `), [['1.1', '0.0033333333333333336', '0.1111111111111111', '-81029.770002248595', '1.0e+17', '10000000000000000.0']])
  const extremes = rows(db, 'SELECT CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT)',
    [Number.MIN_VALUE, 1e-310, Number.MAX_VALUE])
  assert.deepEqual(extremes, [['4.9406564584124654e-324', '9.9999999999999695e-311', '1.7976931348623157e+308']])
})

test('run reports failed writes and still accepts a successful RETURNING clause', () => {
  const db = new SqliteDatabase()
  db.exec('CREATE TABLE drafts(id INTEGER PRIMARY KEY, body TEXT NOT NULL)')
  const first = db.run('INSERT INTO drafts(body) VALUES (?) RETURNING id', ['first'])
  assert.deepEqual(first, { changes: 1, lastInsertRowid: 1n })
  assert.throws(() => db.run('INSERT INTO drafts(body) VALUES (?)', [null]), { code: SQLITE_CONSTRAINT })
  assert.deepEqual(rows(db, 'SELECT * FROM drafts'), [[1n, 'first']])
})

test('LIKE and GLOB match Unicode scalars, escaped wildcards and bracket classes without recursion', () => {
  const db = new SqliteDatabase()
  assert.deepEqual(rows(db, `
    SELECT 'a%' LIKE 'a🫧%' ESCAPE '🫧', 'a#' LIKE 'a#' ESCAPE '#',
           '☃📝' LIKE '__', '☃📝' GLOB '??', 'a' GLOB '[^]]', ']' GLOB '[]]',
           'Z' GLOB '[A-Z]', 'B' NOT GLOB '[a-z]', 'abc' LIKE 'a%' ESCAPE NULL,
           like('A%', 'abc'), glob('[a-z]*', 'a'), 'Å' LIKE 'å'
  `), [[1n, 0n, 1n, 1n, 1n, 1n, 1n, 1n, null, 1n, 1n, 0n]])
  db.exec('PRAGMA case_sensitive_like=ON')
  assert.deepEqual(rows(db, "SELECT 'A' LIKE 'a', ? GLOB '*📝'", ['x'.repeat(70_000) + '📝']), [[0n, 1n]])
  assert.throws(() => db.exec("SELECT 'x' LIKE 'x' ESCAPE 'bad'"), /single character/)
  assert.throws(() => db.query('SELECT 1 GLOB ?', ['?'.repeat(50_001)]), /pattern too complex/)
  assert.deepEqual(rows(db, "SELECT 'abc' LIKE 'a%'"), [[1n]])
})

test('declared and explicit collations agree across UNIQUE constraints, grouping, DISTINCT and aggregates', () => {
  const db = new SqliteDatabase()
  db.exec(`
    CREATE TABLE tags(id TEXT PRIMARY KEY COLLATE NOCASE, title TEXT UNIQUE COLLATE RTRIM, score INTEGER);
    INSERT INTO tags VALUES('A', 'one ', 1);
    INSERT INTO tags VALUES('a', 'other', 2) ON CONFLICT(id) DO UPDATE SET score=excluded.score;
  `)
  assert.deepEqual(rows(db, 'SELECT * FROM tags'), [['A', 'one ', 2n]])
  assert.throws(() => db.exec("INSERT INTO tags VALUES('b','one',3)"), /UNIQUE constraint/)
  db.exec(`
    CREATE TABLE codes(label TEXT COLLATE NOCASE, group_id, value TEXT);
    CREATE UNIQUE INDEX code_keys ON codes(group_id, value COLLATE NOCASE) WHERE group_id IS NOT NULL;
    INSERT INTO codes VALUES('Zulu', 'x', 'a'), ('apple', 'y', 'b'), ('zulu', NULL, 'a');
  `)
  assert.throws(() => db.exec("INSERT INTO codes VALUES('z','x','A')"), /UNIQUE constraint/)
  assert.deepEqual(rows(db, 'SELECT DISTINCT label FROM codes ORDER BY label'), [['apple'], ['Zulu']])
  assert.deepEqual(rows(db, 'SELECT label,COUNT(*) FROM codes GROUP BY label ORDER BY label'),
    [['apple', 1n], ['Zulu', 2n]])
  assert.deepEqual(rows(db, 'SELECT count(DISTINCT label), min(label), max(label) FROM codes'),
    [[2n, 'apple', 'Zulu']])
  assert.deepEqual(rows(db, 'SELECT DISTINCT label COLLATE BINARY FROM codes ORDER BY 1'),
    [['Zulu'], ['apple'], ['zulu']])
})

test('SQL tokens preserve quoted delimiters, signed hex values and reject malformed input', () => {
  const db = new SqliteDatabase()
  db.exec('CREATE TABLE [t;] ("a""b" TEXT, `c``d` INTEGER)')
  db.exec('INSERT INTO [t;] VALUES (\'hi\'\'\', 0xffffffffffffffff)')
  assert.deepEqual(rows(db, 'SELECT "a""b", `c``d`, 0x8000000000000000, .5e+2 FROM [t;]'),
    [["hi'", -1n, -9223372036854775808n, 50]])
  for (const term of ["'bad", '"bad', '`bad', '[bad', '0x', '1e+', '0x10000000000000000', '?0', '?32767', "x'abc'"]) {
    assert.throws(() => db.prepare('SELECT ' + term), undefined, term)
  }
  assert.throws(() => db.prepare('SELECT 1 BETWEEN 2 OR 3 AND 4'), /expected AND/)
})
