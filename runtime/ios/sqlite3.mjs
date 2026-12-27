// Oil owns statement parsing and execution, connection state, guest imports,
// and publication of versioned records. The JS boundary supplies dynamic
// values, synchronous re-entry, the records codec and ARM64 memory access.
import { oilRefs } from '../oil-refs.mjs'
import { encode, decode } from '../records.mjs'
import makeSqlite from '../wasm/sqlite.mjs'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export const SQLITE_OK = 0
export const SQLITE_ERROR = 1
export const SQLITE_INTERNAL = 2
export const SQLITE_PERM = 3
export const SQLITE_ABORT = 4
export const SQLITE_BUSY = 5
export const SQLITE_LOCKED = 6
export const SQLITE_NOMEM = 7
export const SQLITE_READONLY = 8
export const SQLITE_INTERRUPT = 9
export const SQLITE_IOERR = 10
export const SQLITE_CORRUPT = 11
export const SQLITE_NOTFOUND = 12
export const SQLITE_FULL = 13
export const SQLITE_CANTOPEN = 14
export const SQLITE_SCHEMA = 17
export const SQLITE_TOOBIG = 18
export const SQLITE_CONSTRAINT = 19
export const SQLITE_CONSTRAINT_CHECK = 275
export const SQLITE_CONSTRAINT_FOREIGNKEY = 787
export const SQLITE_CONSTRAINT_NOTNULL = 1299
export const SQLITE_CONSTRAINT_PRIMARYKEY = 1555
export const SQLITE_CONSTRAINT_UNIQUE = 2067
export const SQLITE_MISMATCH = 20
export const SQLITE_MISUSE = 21
export const SQLITE_RANGE = 25
export const SQLITE_NOTADB = 26
export const SQLITE_ROW = 100
export const SQLITE_DONE = 101

export const SQLITE_INTEGER = 1
export const SQLITE_FLOAT = 2
export const SQLITE_TEXT = 3
export const SQLITE_BLOB = 4
export const SQLITE_NULL = 5

export const SQLITE_OPEN_READONLY = 0x00000001
export const SQLITE_OPEN_READWRITE = 0x00000002
export const SQLITE_OPEN_CREATE = 0x00000004
export const SQLITE_OPEN_URI = 0x00000040
export const SQLITE_OPEN_MEMORY = 0x00000080

export class SqliteError extends Error {
  constructor(code, message, extendedCode = code) {
    super(message || sqlValue(() => sqlite.error_text(code & 0xff)) || 'SQLite error')
    this.name = 'SqliteError'
    this.code = code & 0xff
    this.extendedCode = extendedCode
  }
}

const INT64_MIN = -(1n << 63n)
const INT64_MAX = (1n << 63n) - 1n

const realBits = new DataView(new ArrayBuffer(8))

const { refs, pin, call: sqlCall, value: sqlValue, access, methods } = oilRefs()
const sqlite = makeSqlite({
  ...access, ...methods,
  mark: () => refs.length,
  reset: n => { refs.length = n },
  release_to: (mark, i) => {
    const value = refs[i]
    refs.length = mark
    return pin(value)
  },

  // These calls return to Oil within the active reference frame. No handle
  // is retained by the host after an outer call returns or throws.
  nested_expression: (parser, minimum) => sqlite.parse_expression(parser, minimum),
  nested_query: parser => sqlite.parse_query(parser),
  nested_columns: (db, query) => sqlite.infer_columns(db, query),
  eval_nested: (...args) => sqlite.evaluate(...args),
  run_select: (...args) => sqlite.query_ast(...args),

  // Zero handles become explicit nulls in rows, parameters and results.
  // Define own result fields even for aliases such as "__proto__".
  database_object: () => pin(Object.create(SqliteDatabase.prototype)),
  statement_object: () => pin(Object.create(SqliteStatement.prototype)),
  is_object: i => !!refs[i] && typeof refs[i] === 'object',
  own: (i, key) => Object.hasOwn(refs[i], refs[key]),
  set_key: (i, key, v) => Object.defineProperty(refs[i], refs[key], {
    value: refs[v] ?? null, enumerable: true, writable: true, configurable: true,
  }),
  append: (arr, v) => refs[arr].push(refs[v] ?? null),
  replace: (arr, index, v) => { refs[arr][index] = refs[v] ?? null },
  new_set: () => pin(new Set()),
  is_map: i => refs[i] instanceof Map,
  new_weak_map: () => pin(new WeakMap()),
  map_set: (i, key, value) => refs[i].set(refs[key], refs[value] ?? null),
  copy_map: i => pin(new Map(refs[i])),
  merge_maps: (main, temp) => pin(new Map([...refs[main], ...refs[temp]])),
  clone_value: i => pin(structuredClone(refs[i])),

  // Preserve integer and floating-point payloads across the Oil ABI.
  integer_bits: i => refs[i],
  float_bits(i) {
    realBits.setFloat64(0, refs[i])
    return realBits.getBigUint64(0)
  },
  signed_cell: slot => pin(BigInt.asIntN(64, sqlite.cells[slot])),
  real_cell: slot => pin(realCells[slot]),
  is_integer64: i => typeof refs[i] === 'bigint',
  is_number: i => typeof refs[i] === 'number',
  is_whole: i => Number.isInteger(refs[i]),
  is_finite: i => Number.isFinite(refs[i]),
  is_nan: i => Number.isNaN(refs[i]),
  fits_int64: i => refs[i] >= INT64_MIN && refs[i] <= INT64_MAX,
  bigint_value: i => pin(BigInt(refs[i])),
  number_value: i => pin(Number(refs[i])),
  sql_boolean: b => pin(b ? 1n : 0n),
  abs_value: i => pin(Math.abs(refs[i])),
  negate: i => pin(-refs[i]),
  less_than: (a, b) => refs[a] < refs[b],
  add_numbers: (a, b) => pin(refs[a] + refs[b]),
  subtract_numbers: (a, b) => pin(refs[a] - refs[b]),
  multiply_integers: (a, b) => pin(refs[a] * refs[b]),
  divide_integers: (a, b) => pin(refs[a] / refs[b]),
  remainder_integers: (a, b) => pin(refs[a] % refs[b]),

  format2: access.format,
  format3: access.format,
  characters: i => pin(Array.from(refs[i])),
  code_point: (i, n) => refs[i].codePointAt(n) ?? 0,
  from_codepoint: c => pin(String.fromCodePoint(c)),
  upper: i => pin(refs[i].toUpperCase()),
  ascii_lower: i => pin(refs[i].replace(/[A-Z]+/g, word => word.toLowerCase())),
  replace_text: (i, from, to) => pin(refs[i].split(refs[from]).join(refs[to])),
  strip_space: i => pin(refs[i].replace(/\s+/g, '')),
  nul_string: () => pin('\0'),
  utf8_size: i => encoder.encode(refs[i]).length,
  utf8_encode: i => pin(encoder.encode(refs[i])),
  utf8_decode: i => pin(decoder.decode(refs[i])),
  is_buffer: i => refs[i] instanceof ArrayBuffer,
  is_bytes: i => refs[i] instanceof Uint8Array,
  byte_buffer: n => pin(new Uint8Array(n)),
  word_buffer: n => pin(new Uint32Array(n)),
  buffer_copy(i) {
    const bytes = refs[i]
    return pin(new Uint8Array(bytes instanceof ArrayBuffer ? bytes.slice(0) : bytes))
  },
  element_at: (i, n) => refs[i][n],
  set_element: (i, index, b) => { refs[i][index] = b },
  hex_bytes: i => pin(refs[i].toHex?.() ?? Array.from(refs[i], b => b.toString(16).padStart(2, '0')).join('')),
  utc_date: i => {
    const date = i ? new Date(refs[i]) : new Date()
    return Number.isNaN(date.getTime()) ? 0 : pin(date)
  },

  // Foundation paths, file dates and the shared typed-record codec.
  decode_uri: i => {
    try { return pin(decodeURIComponent(refs[i])) } catch { return i }
  },
  path_component: i => pin(encodeURIComponent(refs[i])
    .replace(/%(?:3A|40|2B|2C|3B|3D)/gi, code => decodeURIComponent(code))),
  uri_mode: i => pin(new URLSearchParams(refs[i]).get('mode')),
  modified_at: () => pin(Date.now()),
  encode_record: i => pin(encode(refs[i])),
  decode_record(i) {
    const bytes = refs[i]
    const buffer = bytes.byteOffset || bytes.byteLength !== bytes.buffer.byteLength
      ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : bytes.buffer
    try { return pin(decode(buffer)) } catch { return 0 }
  },

  // Scalar registers, byte copies and synchronous guest callbacks.
  vm_pointer: (g, index) => refs[g].x(index),
  vm_word: (g, index) => Number(BigInt.asUintN(32, refs[g].reg(index))),
  vm_int64: (g, index) => pin(BigInt.asIntN(64, refs[g].reg(index))),
  vm_double: g => pin(refs[g].double(0)),
  vm_ret: (g, n) => refs[g].ret(n),
  vm_ret32: (g, n) => refs[g].ret(BigInt.asUintN(64, BigInt(n | 0))),
  vm_ret64: (g, i) => refs[g].ret(BigInt.asUintN(64, refs[i] ?? 0n)),
  vm_ret_double: (g, i) => refs[g].double(0, refs[i]),
  vm_alloc: (g, n) => refs[g].alloc(n),
  vm_put: (g, ptr, value) => refs[g].put(ptr, value),
  vm_string: (g, ptr) => pin(ptr ? refs[g].string(ptr) : ''),
  vm_read: (g, ptr, n) => pin(refs[g].read(ptr, n)),
  vm_copy(g, i, terminate) {
    const bytes = refs[i]
    const buf = terminate ? new Uint8Array(bytes.length + 1) : bytes
    if (terminate) buf.set(bytes)
    const ptr = refs[g].alloc(buf.length)
    refs[g].write(ptr, buf)
    return ptr
  },
  vm_callback(g, ptr, arg, n, values, names) {
    const [result] = refs[g].call(ptr, [arg, n, values, names])
    return BigInt.asIntN(32, result) !== 0n
  },
  emit_row: (handler, row, columns) => (0, refs[handler])(refs[row], refs[columns]),

  rethrow: i => { throw refs[i] },
  raise: (code, i) => { throw new SqliteError(code, refs[i]) },
  fail: code => { throw new SqliteError(code) },
  sql_error: (message, detail) => { throw new SqliteError(SQLITE_ERROR, message + (refs[detail] ?? '')) },
})

const realCells = new Float64Array(sqlite.cells.buffer, sqlite.cells.byteOffset, sqlite.cells.length)

// Errors unwind Wasm before the host can retire a staged statement.
function execute(db, fn, ...args) {
  try {
    return sqlValue(fn, db, ...args)
  } catch (error) {
    sqlCall(sqlite.abort_statement, db)
    throw error
  }
}

export class SqliteDatabase {
  constructor(store = null, readOnly = false) {
    sqlCall((db, shared) => sqlite.init_database(db, shared, readOnly), this, store)
  }

  get store() {
    return sqlValue(sqlite.db_store, this)
  }

  setError(code, msg) {
    sqlCall((db, message) => sqlite.set_error(db, code, message), this, msg)
  }

  clearError() {
    sqlCall(sqlite.clear_error, this)
  }

  prepare(sql) {
    return sqlValue((db, source) => sqlite.prepare(db, source, false), this, sql) ?? null
  }

  exec(sql, onRow = null) {
    execute(this, sqlite.exec_sql, sql, onRow)
  }

  query(sql, params = []) {
    const stmt = sqlValue(sqlite.prepare_bound, this, sql, params)
    return stmt?.all() ?? []
  }

  run(sql, params = []) {
    const stmt = sqlValue(sqlite.prepare_bound, this, sql, params)
    const code = stmt?.step() ?? SQLITE_DONE
    return sqlValue((db, handle) => sqlite.run_result(db, handle, code), this, stmt)
  }

  close() {
    sqlCall(sqlite.close, this)
  }

  validateStmt(stmt) {
    sqlCall(sqlite.validate_statement, this, stmt)
  }

  inferColumns(stmt) {
    return sqlValue(sqlite.infer_columns, this, stmt)
  }

  executeAst(stmt, bindings, ctes = null, outerCtx = null) {
    return execute(this, sqlite.execute_ast, stmt, bindings, ctes, outerCtx)
  }

  evalExpr(expr, ctx, bindings, ctes = null) {
    return sqlValue(sqlite.eval_node, this, expr, ctx, bindings, ctes) ?? null
  }
}

function sqliteFailure(error) {
  return error instanceof SqliteError ? error : new SqliteError(SQLITE_ERROR, error?.message)
}

export class SqliteStatement {
  constructor(db, sql, parsed) {
    sqlCall(sqlite.init_statement, this, db, sql, parsed)
  }

  bind(index, value) {
    sqlCall(sqlite.bind, this, index, value)
  }

  bindAll(params) {
    sqlCall(sqlite.bind_all, this, params)
  }

  clearBindings() {
    sqlCall(sqlite.clear_bindings, this)
  }

  reset() {
    return sqlCall(sqlite.reset_statement, this)
  }

  step() {
    try {
      return sqlCall(sqlite.step_statement, this)
    } catch (error) {
      return sqlCall(sqlite.step_error, this, sqliteFailure(error))
    }
  }

  currentRow() {
    return sqlValue(sqlite.current_row, this) ?? null
  }

  all() {
    try {
      return sqlValue(sqlite.all_rows, this)
    } catch (error) {
      const failure = sqliteFailure(error)
      sqlCall(sqlite.step_error, this, failure)
      throw failure
    }
  }

  finalize() {
    sqlCall(sqlite.finalize, this)
  }
}

const operations = sqlValue(sqlite.registry)
export const sqlite3Symbols = new Set(operations.keys())

export function cleanupSqlite(guest) {
  sqlCall(sqlite.cleanup, guest)
}

export function sqlite3Import(guest, name) {
  const op = operations.get(name)
  if (!op) return false
  try {
    sqlCall(g => sqlite.dispatch(g, op), guest)
  } catch (error) {
    const recover = (g, failure) => sqlite.dispatch_error(g, op, failure, error instanceof SqliteError)
    if (!sqlCall(recover, guest, sqliteFailure(error))) throw error
  }
  return true
}
