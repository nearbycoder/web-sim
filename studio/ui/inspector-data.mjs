import { decode } from '../../runtime/records.mjs'

const MiB = 1024 * 1024
const encoder = new TextEncoder()
const utf16 = new TextDecoder('utf-16le', { ignoreBOM: true })
const utf8 = new TextDecoder()

function check(ok) {
  if (!ok) throw new Error('Unsupported saved record.')
}

/**
 * Read the committed wire format in oil/dex/40-preferences.oil. Only names,
 * selected scalar values and file spans leave the reader. Validate the full
 * layout before publishing any of them. No VM, guest restore, or file I/O.
 * @param {Uint8Array} bytes
 * @param {string} bundle
 * @param {(key:string, store:string) => boolean} include
 * @returns {{preferences:{store:string,key:string,input:unknown}[], files:{path:string,bytes:Uint8Array}[]}}
 */
export function androidSnapshot(bytes, bundle, include) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const preferences = [], files = []
  let cursor = 0, end = bytes.length
  function take(size) {
    const at = cursor
    cursor += size
    check(cursor <= end)
    return at
  }
  function word(max) {
    const n = Number(view.getBigUint64(take(8), true))
    check(n <= max)
    return n
  }
  function text(limit = 160, nullable = false) {
    const n = word(65536)
    if (n === 65536) { check(nullable); return null }
    const start = take(Math.ceil(n / 4) * 8)
    return n <= limit ? utf16.decode(bytes.subarray(start, start + 2 * n)) : null
  }
  function primitive(tag, show) {
    if (tag === 5) return text(show ? 16 : -1)
    if (tag === 6) {
      const count = word(4096)
      for (let i = 0; i < count; i++) text(-1, true)
      return { count }
    }
    check(tag >= 1 && tag <= 4)
    const at = take(8)
    if (tag === 2) return show ? view.getBigInt64(at, true) : null
    check(view.getUint32(at + 4, true) === 0)
    if (tag === 1) return show ? view.getInt32(at, true) : null
    if (tag === 3) return show ? view.getFloat32(at, true) : null
    const flag = view.getUint32(at, true)
    check(flag <= 1)
    return flag === 1
  }

  const version = word(3)
  check(version >= 1)
  // v1 is preferences only. v2 stores padded inline files. v3 places all
  // payloads back-to-back after the metadata, without alignment padding.
  const bulk = version === 3 ? word(8 * MiB) : 0
  end -= bulk
  check((version !== 3 || bulk > 0) && end >= cursor && end <= MiB && end % 8 === 0)
  const stores = word(4095)
  for (let i = 0; i < stores; i++) {
    const store = text(272), count = word(40000)
    check(count > 0)
    for (let j = 0; j < count; j++) {
      const key = text(40, true)
      const show = store !== null && key !== null && include(key, store)
      const input = primitive(word(6), show)
      if (show) preferences.push({ store, key, input })
    }
  }
  if (version > 1) {
    check(text(bundle.length) === bundle && (word(15) & 1))
    check(view.getBigInt64(take(8), true) >= 0n) // modification time
    const count = word(512), directories = new Map([[0, '']]), seen = new Set()
    let used = 0, padded = 0
    for (let i = 1; i <= count; i++) {
      const ordinal = word(i - 1), name = text(255), directory = word(15) & 1
      check(view.getBigInt64(take(8), true) >= 0n)
      const size = word((bulk || 262144) - used)
      // Only the current chain of ancestors can be a parent in preorder.
      for (const index of directories.keys()) if (index > ordinal) directories.delete(index)
      const parent = directories.get(ordinal)
      check(parent !== undefined && name && !/[\/\0]/.test(name) && name !== '.' && name !== '..')
      check(encoder.encode(name).length <= 255 && !(bulk && !ordinal && name === 'cache'))
      const path = parent ? parent + '/' + name : name
      check(path.length <= 4096 && !seen.has(path) && (!directory || size === 0))
      seen.add(path)
      if (directory) directories.set(i, path)
      else {
        const span = Math.ceil(size / 8) * 8
        const start = bulk ? end + used : take(span)
        if (!path.startsWith('cache/')) files.push({ path, bytes: bytes.subarray(start, start + size) })
        used += size
        padded += span
      }
    }
    if (bulk) check(used === bulk && (bulk > 262144 || end - 8 + padded > MiB))
  }
  check(cursor === end)
  return { preferences, files }
}

// Use the same isolated SQLite Wasm as DEX, with an in-memory copy and a
// fixed query against the schema. Never run guest SQL or query a user table.
async function sqliteNames(bytes) {
  check(bytes.length <= 262144)
  const { androidSQLite } = await import('../../runtime/android/sqlite.mjs')
  const words = new Uint16Array(128)
  let length = 0, budget = 256
  const host = {
    bytes,
    sqlite_progress: () => --budget <= 0 ? 1 : 0,
    allocate_utf16(n) { length = n; return 1 },
    utf16_start: () => 0,
  }
  const runtime = androidSQLite(() => host)
  const sql = "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*' LIMIT 64"
  const api = runtime.imports
  try {
    check(api.sqlite_open(1, 0, bytes.length, 262144, 256, 512) === 0)
    host.bytes = new Uint8Array(words.buffer)
    for (let i = 0; i < sql.length; i++) words[i] = sql.charCodeAt(i)
    check(api.sqlite_prepare(1, 0, sql.length) === 0 && api.sqlite_control(1, 'readonly') === 1)
    const names = []
    let code
    while ((code = api.sqlite_control(1, 'step')) === 100) {
      if (api.sqlite_column(1, 0, 'text', 0, 32)) names.push(String.fromCharCode(...words.subarray(0, length)))
    }
    check(code === 101)
    return names
  } finally { runtime.close() }
}

/** @param {Uint8Array} bytes @param {boolean} ipa @returns {Promise<string[]>} */
export async function databaseTables(bytes, ipa) {
  if (utf8.decode(bytes.subarray(0, 16)) === 'SQLite format 3\0') return sqliteNames(bytes)
  // iOS stores a tagged Web Sim record instead of an SQLite page image.
  // Check the format marker before decoding, then project only table names.
  check(ipa && bytes.length >= 4 && bytes.length <= MiB)
  const end = 4 + new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true)
  check(end <= bytes.length && utf8.decode(bytes.subarray(Math.max(4, end - 64), end)).includes('"web-sim.sqlite/1"'))
  const record = decode(Uint8Array.from(bytes).buffer)
  check(record?.format === 'web-sim.sqlite/1' && record.tables instanceof Map)
  const names = []
  for (const [key, table] of record.tables) {
    if (typeof key === 'string' && typeof table?.name === 'string' && table.name.toLowerCase() === key) names.push(table.name)
    if (names.length >= 64) break
  }
  return names
}
