import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import makeAndroidSqliteCore from '../runtime/wasm/android-sqlite-core.mjs'
import { androidSQLite } from '../runtime/android/sqlite.mjs'

const root = new URL('../', import.meta.url)
const read = path => readFileSync(new URL(path, root), 'utf8')

test('android-sqlite-core is a pure zero-unsafe Blood engine with zero host imports', () => {
  const source = read('blood/android-sqlite-core/src/lib.blood')
  const manifest = read('blood/android-sqlite-core/package.blood')
  const abi = JSON.parse(read('blood/android-sqlite-core/abi.json'))
  const generated = read('runtime/wasm/android-sqlite-core.mjs')
  assert.ok(!/std\.Unsafe|\bextern\b/.test(source), 'Blood core must stay zero-unsafe with no externs')
  assert.ok(!/ld_flags/.test(manifest), 'Blood core must not declare wasm-only ld_flags')
  assert.deepEqual(abi.imports, [])
  assert.ok(!/std\.Unsafe|\bextern\b/.test(read('blood/android-sqlite-core/src/lib_tests.blood')))
  assert.match(generated, /^\/\/ Generated from blood\/android-sqlite-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module should contain encoded Wasm')
  const wasm = new WebAssembly.Module(Buffer.from(encoded[1], 'base64'))
  assert.deepEqual(WebAssembly.Module.imports(wasm), [])
  for (const spec of abi.exports) {
    assert.equal(typeof makeAndroidSqliteCore()[spec.name], 'function', `missing export ${spec.name}`)
  }
  const sqlite = read('runtime/android/sqlite.mjs')
  assert.match(sqlite, /from '\.\.\/wasm\/android-sqlite-core\.mjs'/)
  for (const fn of ['statement_kind', 'normalize_bind_kind', 'column_operation', 'control_operation', 'error_class']) {
    assert.ok(sqlite.includes(fn), `runtime/android/sqlite.mjs should use ${fn}`)
  }
})

test('Wasm core classifies statements, extracts tables and normalizes identifiers and arguments', () => {
  const core = makeAndroidSqliteCore()
  assert.equal(core.blood, true)
  assert.equal(core.bytes.byteLength, 1048576)
  assert.equal(core.sql_limit(0), 1048576)
  assert.equal(core.sql_limit(3), 999)
  assert.equal(core.sql_limit(5), 65535)
  assert.equal(core.sql_has_nul('SELECT 1'), false)
  assert.equal(core.sql_has_nul('SELECT \0 1'), true)

  const kinds = {
    '': 'EMPTY',
    '  -- comment\n/* block */': 'EMPTY',
    'SELECT 1': 'SELECT',
    "SELECT 'FROM' AS x": 'SELECT',
    'WITH cte AS (SELECT 1) SELECT * FROM cte': 'SELECT',
    'WITH RECURSIVE c(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM c WHERE x<3) DELETE FROM t': 'DELETE',
    'EXPLAIN QUERY PLAN SELECT 1': 'SELECT',
    'VALUES(1),(2)': 'SELECT',
    'INSERT INTO t VALUES(1)': 'INSERT',
    'INSERT OR REPLACE INTO t VALUES(1)': 'INSERT',
    'REPLACE INTO t VALUES(1)': 'INSERT',
    'UPDATE t SET a=1': 'UPDATE',
    'DELETE FROM t WHERE a=1': 'DELETE',
    'PRAGMA user_version=7': 'PRAGMA',
    'CREATE TABLE t(a)': 'DDL',
    'CREATE UNIQUE INDEX i ON t(a)': 'DDL',
    'ALTER TABLE t ADD COLUMN b': 'DDL',
    'DROP TABLE IF EXISTS t': 'DDL',
    'BEGIN IMMEDIATE TRANSACTION': 'BEGIN',
    'START TRANSACTION': 'BEGIN',
    'COMMIT TRANSACTION': 'COMMIT',
    'END': 'COMMIT',
    'ROLLBACK TO SAVEPOINT s': 'ROLLBACK',
    "ATTACH DATABASE ':memory:' AS aux": 'OTHER',
  }
  for (const [sql, expected] of Object.entries(kinds)) {
    assert.equal(core.classify_statement(sql), expected, sql)
    assert.equal(core.statement_kind_name(core.statement_kind(sql)), expected, sql)
  }
  assert.equal(core.statement_kind_name(99), 'EMPTY')
  assert.equal(core.statement_is_write(2), true)
  assert.equal(core.statement_is_write(1), false)
  assert.equal(core.statement_is_transaction(7), true)
  assert.equal(core.statement_is_transaction(5), false)

  assert.equal(core.statement_table('SELECT * FROM Users WHERE x=1'), 'users')
  assert.equal(core.statement_table('SELECT * FROM main."Users" AS u JOIN posts p ON p.u=u.id'), 'main.users')
  assert.equal(core.statement_table('WITH c AS (SELECT * FROM hidden) SELECT * FROM "Main"."Orders"'), 'main.orders')
  assert.equal(core.statement_table('INSERT OR IGNORE INTO main.notes VALUES(1)'), 'main.notes')
  assert.equal(core.statement_table('REPLACE INTO notes VALUES(1)'), 'notes')
  assert.equal(core.statement_table('UPDATE OR FAIL "Items" SET a=1'), 'items')
  assert.equal(core.statement_table('DELETE FROM [Main].[Items] WHERE a=1'), 'main.items')
  assert.equal(core.statement_table('CREATE TEMP TABLE IF NOT EXISTS "Notes"(a)'), 'notes')
  assert.equal(core.statement_table('CREATE UNIQUE INDEX IF NOT EXISTS idx_notes ON notes(a)'), 'idx_notes')
  assert.equal(core.statement_table('DROP TABLE IF EXISTS main.notes'), 'main.notes')
  assert.equal(core.statement_table('ALTER TABLE notes ADD COLUMN b'), 'notes')
  assert.equal(core.statement_table('PRAGMA user_version'), '')
  assert.equal(core.statement_table('SELECT 1'), '')

  assert.equal(core.normalize_identifier('  "Main"  '), 'main')
  assert.equal(core.normalize_identifier('`Odd``Name`'), 'odd`name')
  assert.equal(core.normalize_identifier('[User Id]'), 'user id')
  assert.equal(core.normalize_identifier("'Quoted''Value'"), "quoted'value")
  assert.equal(core.normalize_table(' Main . "Users" '), 'main.users')
  assert.equal(core.normalize_table_name('[main].[User Data]'), 'main.user data')
  assert.equal(core.table_basename('main."User Data"'), 'user data')
  assert.equal(core.normalize_column('t.S'), 's')
  assert.equal(core.normalize_column('"t"."S"'), 's')
  assert.equal(core.normalize_column('main . "User Data" . "Odd.Name"'), 'odd.name')
  assert.equal(core.normalize_column('""'), '')
  assert.equal(core.column_name_matches('S', 't.S'), true)
  assert.equal(core.column_name_matches('"Odd Name"', 'odd name'), true)
  assert.equal(core.column_name_matches('s', 't.b'), false)

  assert.equal(core.bind_parameter_count('SELECT 1'), 0)
  assert.equal(core.bind_parameter_count('SELECT \'?\' AS q, "?" AS c -- :hidden'), 0)
  assert.equal(core.bind_parameter_count('SELECT ?, ?, ?'), 3)
  assert.equal(core.bind_parameter_count('SELECT ?, ?2, ?'), 3)
  assert.equal(core.bind_parameter_count('SELECT ?5'), 5)
  assert.equal(core.bind_parameter_count('SELECT ?1000'), 1000)
  assert.equal(core.bind_parameter_count('SELECT :a, @a, :a, :b'), 3)
  assert.equal(core.bind_parameter_count('SELECT :a, :b, :a'), 2)
  assert.equal(core.bind_parameter_count('SELECT $name, $name, $other'), 2)
  assert.equal(core.bind_parameter_count('SELECT ?1, :a, ?, $b'), 4)
  assert.equal(core.bind_parameter_valid(1, 3), true)
  assert.equal(core.bind_parameter_valid(0, 3), false)
  assert.equal(core.bind_parameter_valid(4, 3), false)
  assert.equal(core.normalize_bind_index(2, 3), 2)
  assert.equal(core.normalize_bind_index(4, 3), 0)
  assert.equal(core.bind_args_fit(999), true)
  assert.equal(core.bind_args_fit(1000), false)
  assert.equal(core.normalize_bind_kind(5), 5)
  assert.equal(core.normalize_bind_kind(0), 0)
  assert.equal(core.bind_kind_name(3), 'text')
  assert.equal(core.bind_kind_name(9), 'invalid')
})

test('Wasm core maps column/control operations, cursor windows and error codes', () => {
  const core = makeAndroidSqliteCore()
  const ops = {
    type: 1, int64: 2, double: 3, name: 4, error: 5, text: 6, blob: 7,
    android_type: 8, field_type: 8, error_name: 9, error_code_name: 9,
    error_class: 10, statement_kind: 11, statement_table: 12,
  }
  for (const [op, expected] of Object.entries(ops)) assert.equal(core.column_operation(op), expected, op)
  assert.equal(core.column_operation('INT64'), 2)
  assert.equal(core.column_operation('unknown'), 0)
  assert.equal(core.column_operation_name(10), 'error_class')
  assert.equal(core.column_operation_name(99), 'unknown')
  const controls = {
    close: 1, limit: 2, step: 3, readonly: 4, parameters: 5, columns: 6, changes: 7,
    rowid: 8, autocommit: 9, data_version: 10, finish: 11, load_chunk: 12,
    finish_load: 13, serialize: 14, serialize_chunk: 15, statement_kind: 16,
  }
  for (const [op, expected] of Object.entries(controls)) assert.equal(core.control_operation(op), expected, op)
  assert.equal(core.control_operation('unknown'), 0)
  assert.equal(core.control_operation_name(15), 'serialize_chunk')

  assert.equal(core.column_type_code(1), 1)
  assert.equal(core.column_type_code(2), 2)
  assert.equal(core.column_type_code(3), 3)
  assert.equal(core.column_type_code(4), 4)
  assert.equal(core.column_type_code(5), 0)
  assert.equal(core.column_type_code(99), 0)
  assert.equal(core.column_type_name(5), 'null')
  assert.equal(core.field_type_name(4), 'blob')
  assert.equal(core.field_type_name(9), 'unknown')
  assert.equal(core.column_value_fits(3, 65535, 1048576), true)
  assert.equal(core.column_value_fits(3, 65536, 1048576), false)
  assert.equal(core.column_value_fits(4, 262144, 1048576), true)
  assert.equal(core.column_value_fits(4, 262145, 1048576), false)

  assert.equal(core.cursor_reset(), 0)
  assert.equal(core.cursor_columns(), 0)
  assert.equal(core.cursor_rows(), 0)
  assert.equal(core.cursor_position(), 0xffffffff)
  assert.equal(core.cursor_cell_type(0, 0), 0xffffffff)
  assert.equal(core.cursor_move(0), false)
  assert.equal(core.cursor_set_columns(4), 0)
  assert.equal(core.cursor_set_columns(257), 18)
  assert.equal(core.cursor_add_row(4), 1)
  assert.equal(core.cursor_add_row(4), 2)
  assert.equal(core.cursor_add_row(5), 0)
  assert.equal(core.cursor_set_columns(2), 21)
  assert.equal(core.cursor_put_int(0, 0, 9223372036854775806n), true)
  assert.equal(core.cursor_put_double(0, 1, 0xbfc0000000000000n), true)
  assert.equal(core.cursor_put_text(0, 2, 'héllo'), true)
  assert.equal(core.cursor_put_blob(0, 3, new Uint8Array([0, 255, 127, 128])), true)
  assert.equal(core.cursor_put_null(1, 0), true)
  assert.equal(core.cursor_put_text(1, 1, 'x'), true)
  assert.equal(core.cursor_put_int(1, 2, 7n), true)
  assert.equal(core.cursor_put_null(1, 3), true)
  assert.equal(core.cursor_put_int(2, 0, 1), false)
  assert.equal(core.cursor_cell_type(0, 0), 1)
  assert.equal(core.cursor_cell_type(0, 1), 2)
  assert.equal(core.cursor_cell_type(0, 2), 3)
  assert.equal(core.cursor_cell_type(0, 3), 4)
  assert.equal(core.cursor_cell_type(1, 0), 0)
  assert.equal(core.cursor_cell_double(0, 1), Number(0xbfc0000000000000n))
  assert.equal(core.cursor_cell_length(0, 2), 6)
  assert.equal(core.cursor_cell_length(0, 3), 4)
  assert.equal(core.cursor_cell_text(0, 2), 'héllo')
  assert.equal(core.cursor_cell_length(1, 1), 1)
  assert.equal(core.cursor_move(1), true)
  assert.equal(core.cursor_position(), 1)
  assert.equal(core.cursor_move(2), false)
  assert.equal(core.cursor_position(), 0xffffffff)
  assert.ok(core.cursor_window_bytes() > 0 && core.cursor_window_bytes() <= 1048576)
  assert.equal(core.cursor_put_text(1, 3, 'replaced'), true)
  assert.equal(core.cursor_cell_text(1, 3), 'replaced')

  assert.equal(core.error_primary(2067), 19)
  assert.equal(core.error_is_error(0), false)
  assert.equal(core.error_is_error(100), false)
  assert.equal(core.error_is_error(101), false)
  assert.equal(core.error_is_error(1), true)
  assert.equal(core.error_retryable(5), true)
  assert.equal(core.error_retryable(6), true)
  assert.equal(core.error_retryable(1), false)
  assert.equal(core.error_code_name(0), 'SQLITE_OK')
  assert.equal(core.error_code_name(1), 'SQLITE_ERROR')
  assert.equal(core.error_code_name(25), 'SQLITE_RANGE')
  assert.equal(core.error_code_name(2067), 'SQLITE_CONSTRAINT_UNIQUE')
  assert.equal(core.error_code_name(1234), 'SQLITE_UNKNOWN')
  assert.equal(core.error_class(0), '')
  assert.equal(core.error_class(19), 'Landroid/database/sqlite/SQLiteConstraintException;')
  assert.equal(core.error_class(2067), 'Landroid/database/sqlite/SQLiteConstraintException;')
  assert.equal(core.error_class(5), 'Landroid/database/sqlite/SQLiteDatabaseLockedException;')
  assert.equal(core.error_class(8), 'Landroid/database/sqlite/SQLiteReadOnlyDatabaseException;')
  assert.equal(core.error_class(11), 'Landroid/database/sqlite/SQLiteDatabaseCorruptException;')
  assert.equal(core.error_class(26), 'Landroid/database/sqlite/SQLiteDatabaseCorruptException;')
  assert.equal(core.error_class(13), 'Landroid/database/sqlite/SQLiteFullException;')
  assert.equal(core.error_class(14), 'Landroid/database/sqlite/SQLiteCantOpenDatabaseException;')
  assert.equal(core.error_class(18), 'Landroid/database/sqlite/SQLiteBlobTooBigException;')
  assert.equal(core.error_class(25), 'Landroid/database/sqlite/SQLiteBindOrColumnIndexOutOfRangeException;')
  assert.equal(core.error_class(9), 'Landroid/os/OperationCanceledException;')
  assert.equal(core.error_class(1), 'Landroid/database/sqlite/SQLiteException;')
  assert.equal(core.error_default_message(5), 'database is locked')
  assert.equal(core.error_default_message(25), 'Bind index out of range')
  assert.equal(core.error_default_message(101), 'No rows')
  assert.equal(core.error_message(1, 'custom detail'), 'custom detail')
  assert.equal(core.error_message(1, 'not an error'), 'SQL logic error')
  assert.equal(core.error_message(25, ''), 'Bind index out of range')
})

test('runtime/android/sqlite.mjs delegates classification, mapping and error translation to the Blood core', () => {
  const bytes = new Uint8Array(512 * 1024)
  const text = new Uint16Array(bytes.buffer)
  let length = 0
  const task = androidSQLite(() => ({
    bytes,
    sqlite_progress: () => 0,
    allocate_utf16(n) { length = n; return 1 },
    utf16_start: () => 65536,
  }))
  const host = task.imports
  assert.equal(host.sqlite_open(1, 0, 0, 262144, 256, 128), 0)
  const control = (op, a = 0, b = 0) => host.sqlite_control(1, op, a, b)
  const putSql = sql => {
    for (let i = 0; i < sql.length; i++) text[i] = sql.charCodeAt(i)
    return host.sqlite_prepare(1, 0, sql.length)
  }
  const readText = () => String.fromCharCode(...text.subarray(32768, 32768 + length))
  const columnText = (op, limit = 1024) => {
    const ref = host.sqlite_column(1, 0, op, 0, limit)
    return ref ? readText() : ''
  }
  assert.equal(putSql('CREATE TABLE "Users"(id INTEGER PRIMARY KEY, name TEXT)'), 0)
  assert.equal(host.sqlite_column(1, 0, 'statement_kind', 0, 0), 6) // DDL
  assert.equal(control('statement_kind'), 6)
  assert.equal(columnText('statement_table'), 'users')
  assert.equal(host.sqlite_column(1, 0, 'android_type', 0, 0), 0) // DDL has no column
  assert.equal(control('step'), 101)
  assert.equal(control('finish', 8, 1), 0)

  assert.equal(putSql('SELECT * FROM main."Users"'), 0)
  assert.equal(host.sqlite_column(1, 0, 'statement_kind', 0, 0), 1) // SELECT
  assert.equal(columnText('statement_table'), 'main.users')
  assert.equal(control('finish', 8, 1), 0)

  assert.equal(putSql('SELECT 1, 1.5, \'x\', x\'00\', NULL'), 0)
  assert.equal(control('step'), 100)
  const rawTypes = []
  const androidTypes = []
  for (let i = 0; i < 5; i++) {
    rawTypes.push(host.sqlite_column(1, i, 'type', 0, 0))
    androidTypes.push(host.sqlite_column(1, i, 'android_type', 0, 0))
  }
  assert.deepEqual(rawTypes, [1, 2, 3, 4, 5])
  assert.deepEqual(androidTypes, [1, 2, 3, 4, 0])
  assert.equal(control('finish', 8, 1), 0)

  assert.equal(putSql('SELECT * FROM missing_table'), 1)
  assert.equal(host.sqlite_column(1, 0, 'error_name', 0, 1024), 1)
  assert.equal(readText(), 'SQLITE_ERROR')
  assert.equal(host.sqlite_column(1, 0, 'error_class', 0, 1024), 1)
  assert.equal(readText(), 'Landroid/database/sqlite/SQLiteException;')

  assert.equal(putSql('SELECT ?'), 0)
  assert.equal(host.sqlite_bind(1, 99, 5, 0, 0), 25)
  assert.equal(host.sqlite_column(1, 0, 'error_class', 0, 1024), 1)
  assert.equal(readText(), 'Landroid/database/sqlite/SQLiteBindOrColumnIndexOutOfRangeException;')
  assert.equal(control('finish', 8, 1), 0)
  assert.throws(() => control('bogus'), /Unknown SQLite operation/)
  task.close()
})
