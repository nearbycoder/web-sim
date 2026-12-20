// Pure JavaScript, browser-safe SQLite3 engine & ARM64 C ABI bridge for iOS guests.
// Zero node:* imports — safe for Chrome Web Workers and esbuild browser bundles.

const encoder = new TextEncoder()
const decoder = new TextDecoder()

// ============================================================================
// 1. SQLite3 Constants & Error Types
// ============================================================================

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
export const SQLITE_MISMATCH = 20
export const SQLITE_MISUSE = 21
export const SQLITE_RANGE = 25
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

const SQLITE_LIBVERSION = '3.45.0'
const SQLITE_LIBVERSION_NUMBER = 3045000

const ERRSTR_MAP = Object.freeze({
  [SQLITE_OK]: 'not an error',
  [SQLITE_ERROR]: 'SQL logic error',
  [SQLITE_ABORT]: 'query aborted',
  [SQLITE_BUSY]: 'database is locked',
  [SQLITE_NOMEM]: 'out of memory',
  [SQLITE_READONLY]: 'attempt to write a readonly database',
  [SQLITE_INTERRUPT]: 'interrupted',
  [SQLITE_CANTOPEN]: 'unable to open database file',
  [SQLITE_CONSTRAINT]: 'constraint failed',
  [SQLITE_MISMATCH]: 'datatype mismatch',
  [SQLITE_MISUSE]: 'bad parameter or other API misuse',
  [SQLITE_RANGE]: 'column index out of range',
  [SQLITE_ROW]: 'another row available',
  [SQLITE_DONE]: 'no more rows available',
})

export class SqliteError extends Error {
  constructor(code, message) {
    super(message || ERRSTR_MAP[code] || 'SQLite error')
    this.name = 'SqliteError'
    this.code = code
  }
}

// ============================================================================
// 2. SQLite Value Types, Affinity & Comparison
// ============================================================================

const INT64_MIN = -(1n << 63n)
const INT64_MAX = (1n << 63n) - 1n

function clampInt64(v) {
  if (v < INT64_MIN) return INT64_MIN
  if (v > INT64_MAX) return INT64_MAX
  return v
}

function sqlTypeOf(val) {
  if (val === null || val === undefined) return SQLITE_NULL
  const t = typeof val
  if (t === 'bigint') return SQLITE_INTEGER
  if (t === 'number') return Number.isNaN(val) ? SQLITE_NULL : SQLITE_FLOAT
  if (t === 'string') return SQLITE_TEXT
  if (val instanceof Uint8Array) return SQLITE_BLOB
  return SQLITE_TEXT
}

function normalizeJsValue(val) {
  if (val === null || val === undefined) return null
  if (typeof val === 'bigint') return clampInt64(val)
  if (typeof val === 'number') {
    if (Number.isNaN(val)) return null
    return val
  }
  if (typeof val === 'boolean') return val ? 1n : 0n
  if (typeof val === 'string') return val
  if (val instanceof Uint8Array) return val.slice()
  if (val instanceof ArrayBuffer) return new Uint8Array(val.slice(0))
  return String(val)
}

function formatSqliteFloat(n) {
  if (!Number.isFinite(n)) return n > 0 ? '9.0e999' : n < 0 ? '-9.0e999' : '0.0'
  if (Object.is(n, -0)) return '-0.0'
  const s = String(n)
  if (!s.includes('.') && !s.includes('e') && !s.includes('E')) return s + '.0'
  return s
}

function valueToString(val) {
  if (val === null || val === undefined) return null
  const t = typeof val
  if (t === 'string') return val
  if (t === 'bigint') return val.toString()
  if (t === 'number') return formatSqliteFloat(val)
  if (val instanceof Uint8Array) return decoder.decode(val)
  return String(val)
}

function valueToInt64(val) {
  if (val === null || val === undefined) return 0n
  const t = typeof val
  if (t === 'bigint') return val
  if (t === 'number') {
    if (!Number.isFinite(val)) return val > 0 ? INT64_MAX : INT64_MIN
    const tr = Math.trunc(val)
    if (tr >= Number(INT64_MAX)) return INT64_MAX
    if (tr <= Number(INT64_MIN)) return INT64_MIN
    return BigInt(tr)
  }
  const s = (val instanceof Uint8Array ? decoder.decode(val) : String(val)).trimStart()
  const m = /^[+-]?\d+/.exec(s)
  if (!m) return 0n
  try { return clampInt64(BigInt(m[0])) } catch { return 0n }
}

function valueToDouble(val) {
  if (val === null || val === undefined) return 0.0
  const t = typeof val
  if (t === 'number') return val
  if (t === 'bigint') return Number(val)
  const s = (val instanceof Uint8Array ? decoder.decode(val) : String(val)).trimStart()
  const m = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(s)
  if (!m) return 0.0
  const n = Number(m[0])
  return Number.isNaN(n) ? 0.0 : n
}

function valueToNumeric(val) {
  if (val === null || val === undefined) return null
  const t = typeof val
  if (t === 'bigint' || t === 'number') return val
  const s = (val instanceof Uint8Array ? decoder.decode(val) : String(val)).trim()
  if (!s) return 0n
  if (/^[+-]?\d+$/.test(s)) {
    try {
      const b = BigInt(s)
      if (b >= INT64_MIN && b <= INT64_MAX) return b
    } catch {}
  }
  const m = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(s)
  if (!m) return 0n
  const n = Number(m[0])
  if (!Number.isFinite(n)) return 0.0
  if (Number.isInteger(n) && !m[0].includes('.') && !/[eE]/.test(m[0])) {
    try {
      const b = BigInt(m[0])
      if (b >= INT64_MIN && b <= INT64_MAX) return b
    } catch {}
  }
  return n
}

function tryExactNumericString(s) {
  const trimmed = s.trim()
  if (!trimmed) return null
  if (/^[+-]?\d+$/.test(trimmed)) {
    try {
      const b = BigInt(trimmed)
      if (b >= INT64_MIN && b <= INT64_MAX) return b
    } catch {}
  }
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
    const n = Number(trimmed)
    if (Number.isFinite(n)) {
      if (Number.isSafeInteger(n) && !trimmed.includes('.') && !/[eE]/.test(trimmed)) return BigInt(n)
      return n
    }
  }
  return null
}

function determineAffinity(declaredType) {
  if (!declaredType) return 'BLOB'
  const u = declaredType.toUpperCase()
  if (u.includes('INT')) return 'INTEGER'
  if (u.includes('CHAR') || u.includes('CLOB') || u.includes('TEXT')) return 'TEXT'
  if (u.includes('BLOB')) return 'BLOB'
  if (u.includes('REAL') || u.includes('FLOA') || u.includes('DOUB')) return 'REAL'
  return 'NUMERIC'
}

function applyAffinity(val, affinity) {
  if (val === null || val === undefined || val instanceof Uint8Array) return val ?? null
  if (affinity === 'BLOB' || !affinity) return val
  if (affinity === 'TEXT') {
    if (typeof val === 'string') return val
    return valueToString(val)
  }
  if (affinity === 'REAL') {
    if (typeof val === 'number') return val
    if (typeof val === 'bigint') return Number(val)
    if (typeof val === 'string') {
      const parsed = tryExactNumericString(val)
      if (parsed !== null) return Number(parsed)
    }
    return val
  }
  if (affinity === 'INTEGER' || affinity === 'NUMERIC') {
    if (typeof val === 'bigint') return val
    if (typeof val === 'number') {
      if (Number.isFinite(val) && Number.isInteger(val) && val >= -9007199254740991 && val <= 9007199254740991) {
        return BigInt(val)
      }
      return val
    }
    if (typeof val === 'string') {
      const parsed = tryExactNumericString(val)
      if (parsed !== null) {
        if (typeof parsed === 'number' && Number.isInteger(parsed) && parsed >= -9007199254740991 && parsed <= 9007199254740991) {
          return BigInt(parsed)
        }
        return parsed
      }
    }
    return val
  }
  return val
}

function isTruthy(val) {
  if (val === null || val === undefined) return false
  const t = typeof val
  if (t === 'bigint') return val !== 0n
  if (t === 'number') return val !== 0 && !Number.isNaN(val)
  return valueToDouble(val) !== 0
}

function storageRank(val) {
  if (val === null || val === undefined) return 0
  const t = typeof val
  if (t === 'bigint' || t === 'number') return 1
  if (t === 'string') return 2
  if (val instanceof Uint8Array) return 3
  return 2
}

function compareBigIntAndNumber(bi, num) {
  if (Number.isNaN(num)) return 1
  if (num === Infinity) return -1
  if (num === -Infinity) return 1
  if (Number.isInteger(num)) {
    try {
      const bn = BigInt(num)
      return bi < bn ? -1 : bi > bn ? 1 : 0
    } catch {}
  }
  const f = Math.floor(num)
  const bf = BigInt(f)
  if (bi <= bf) return -1
  return 1
}

function compareBytes(a, b) {
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1
  }
  return a.length < b.length ? -1 : a.length > b.length ? 1 : 0
}

function compareStrings(a, b, nocase = false) {
  if (nocase) {
    // SQLite NOCASE only folds ASCII A-Z -> a-z
    const len = Math.min(a.length, b.length)
    for (let i = 0; i < len; i++) {
      let ca = a.charCodeAt(i)
      let cb = b.charCodeAt(i)
      if (ca >= 65 && ca <= 90) ca += 32
      if (cb >= 65 && cb <= 90) cb += 32
      if (ca !== cb) return ca < cb ? -1 : 1
    }
    return a.length < b.length ? -1 : a.length > b.length ? 1 : 0
  }
  if (a === b) return 0
  return a < b ? -1 : 1
}

function compareSqlValues(a, b, nocase = false) {
  const ra = storageRank(a)
  const rb = storageRank(b)
  if (ra !== rb) return ra < rb ? -1 : 1
  if (ra === 0) return 0
  if (ra === 1) {
    if (typeof a === 'bigint' && typeof b === 'bigint') {
      return a < b ? -1 : a > b ? 1 : 0
    }
    if (typeof a === 'number' && typeof b === 'number') {
      return a < b ? -1 : a > b ? 1 : 0
    }
    if (typeof a === 'bigint') return compareBigIntAndNumber(a, b)
    return -compareBigIntAndNumber(b, a)
  }
  if (ra === 2) return compareStrings(a, b, nocase)
  return compareBytes(a, b)
}

function sqlKeyString(val) {
  if (val === null || val === undefined) return 'N'
  const t = typeof val
  if (t === 'bigint') return 'I:' + val.toString()
  if (t === 'number') {
    if (Number.isInteger(val) && val >= -9007199254740991 && val <= 9007199254740991) {
      return 'I:' + BigInt(val).toString()
    }
    return 'F:' + val
  }
  if (t === 'string') return 'S:' + val.length + ':' + val
  if (val instanceof Uint8Array) {
    let hex = ''
    for (let i = 0; i < val.length; i++) hex += val[i].toString(16).padStart(2, '0')
    return 'B:' + hex
  }
  return 'S:' + String(val)
}

function sqlTupleKey(vals) {
  if (vals.length === 1) return sqlKeyString(vals[0])
  let out = ''
  for (let i = 0; i < vals.length; i++) {
    if (i > 0) out += '\x00'
    out += sqlKeyString(vals[i])
  }
  return out
}

function cloneSqlValue(v) {
  return v instanceof Uint8Array ? v.slice() : v
}

function matchLike(str, pattern, escapeChar = null) {
  // SQLite LIKE: ASCII case-insensitive, '%' = 0+ chars, '_' = 1 char
  const fold = c => (c >= 65 && c <= 90 ? c + 32 : c)
  const s = Array.from(str)
  const p = []
  const rawP = Array.from(pattern)
  for (let i = 0; i < rawP.length; i++) {
    const ch = rawP[i]
    if (escapeChar !== null && ch === escapeChar && i + 1 < rawP.length) {
      p.push({ kind: 'lit', ch: rawP[++i] })
    } else if (ch === '%') {
      if (p.length === 0 || p[p.length - 1].kind !== '%') p.push({ kind: '%' })
    } else if (ch === '_') {
      p.push({ kind: '_' })
    } else {
      p.push({ kind: 'lit', ch })
    }
  }
  let si = 0, pi = 0, starPi = -1, starSi = -1
  while (si < s.length) {
    if (pi < p.length) {
      const tok = p[pi]
      if (tok.kind === '_') {
        si++; pi++; continue
      }
      if (tok.kind === 'lit') {
        const sc = s[si], pc = tok.ch
        if (sc === pc || (sc.length === 1 && pc.length === 1 && fold(sc.charCodeAt(0)) === fold(pc.charCodeAt(0)))) {
          si++; pi++; continue
        }
      }
      if (tok.kind === '%') {
        starPi = pi++
        starSi = si
        continue
      }
    }
    if (starPi >= 0) {
      pi = starPi + 1
      si = ++starSi
    } else {
      return false
    }
  }
  while (pi < p.length && p[pi].kind === '%') pi++
  return pi === p.length
}

function matchGlob(str, pattern) {
  // Case-sensitive glob: '*' = 0+, '?' = 1, '[...]' = char class
  const s = Array.from(str), p = Array.from(pattern)
  const memo = new Map()
  function go(si, pi) {
    if (pi === p.length) return si === s.length
    const key = si * (p.length + 1) + pi
    if (memo.has(key)) return memo.get(key)
    let ok = false
    const ch = p[pi]
    if (ch === '*') {
      ok = go(si, pi + 1) || (si < s.length && go(si + 1, pi))
    } else if (ch === '?') {
      ok = si < s.length && go(si + 1, pi + 1)
    } else if (ch === '[') {
      let j = pi + 1
      let negate = false
      if (j < p.length && p[j] === '^') { negate = true; j++ }
      let matched = false
      if (si < s.length) {
        const sc = s[si]
        while (j < p.length && p[j] !== ']') {
          if (j + 2 < p.length && p[j + 1] === '-' && p[j + 2] !== ']') {
            if (sc >= p[j] && sc <= p[j + 2]) matched = true
            j += 3
          } else {
            if (sc === p[j]) matched = true
            j++
          }
        }
        if (j < p.length && p[j] === ']' && (negate ? !matched : matched)) {
          ok = go(si + 1, j + 1)
        }
      }
    } else {
      ok = si < s.length && s[si] === ch && go(si + 1, pi + 1)
    }
    memo.set(key, ok)
    return ok
  }
  return go(0, 0)
}

// ============================================================================
// 3. SQL Tokenizer (with exact character offsets for pzTail byte offset)
// ============================================================================

function tokenize(sql) {
  const tokens = []
  const n = sql.length
  let i = 0

  while (i < n) {
    const c = sql.charCodeAt(i)

    // Whitespace
    if (c === 32 || c === 9 || c === 10 || c === 13 || c === 12) {
      i++
      continue
    }

    // Line comment --
    if (c === 45 && i + 1 < n && sql.charCodeAt(i + 1) === 45) {
      i += 2
      while (i < n && sql.charCodeAt(i) !== 10) i++
      continue
    }

    // Block comment /* ... */
    if (c === 47 && i + 1 < n && sql.charCodeAt(i + 1) === 42) {
      i += 2
      while (i + 1 < n && !(sql.charCodeAt(i) === 42 && sql.charCodeAt(i + 1) === 47)) i++
      i = i + 1 < n ? i + 2 : n
      continue
    }

    const start = i

    // Blob literal X'...' or x'...'
    if ((c === 88 || c === 120) && i + 1 < n && sql.charCodeAt(i + 1) === 39) {
      i += 2
      let hex = ''
      while (i < n && sql.charCodeAt(i) !== 39) {
        hex += sql[i++]
      }
      if (i >= n) throw new SqliteError(SQLITE_ERROR, 'unterminated blob literal')
      i++ // closing '
      if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
        throw new SqliteError(SQLITE_ERROR, 'malformed hex blob literal')
      }
      const bytes = new Uint8Array(hex.length / 2)
      for (let k = 0; k < bytes.length; k++) {
        bytes[k] = parseInt(hex.slice(k * 2, k * 2 + 2), 16)
      }
      tokens.push({ type: 'BLOB', value: bytes, start, end: i })
      continue
    }

    // Single-quoted string literal
    if (c === 39) {
      i++
      let val = ''
      while (i < n) {
        if (sql.charCodeAt(i) === 39) {
          if (i + 1 < n && sql.charCodeAt(i + 1) === 39) {
            val += "'"
            i += 2
          } else {
            i++
            break
          }
        } else {
          val += sql[i++]
        }
      }
      tokens.push({ type: 'STRING', value: val, start, end: i })
      continue
    }

    // Double-quoted identifier
    if (c === 34) {
      i++
      let val = ''
      while (i < n) {
        if (sql.charCodeAt(i) === 34) {
          if (i + 1 < n && sql.charCodeAt(i + 1) === 34) {
            val += '"'
            i += 2
          } else {
            i++
            break
          }
        } else {
          val += sql[i++]
        }
      }
      tokens.push({ type: 'IDENT', value: val, quoted: '"', start, end: i })
      continue
    }

    // Backtick-quoted identifier
    if (c === 96) {
      i++
      let val = ''
      while (i < n) {
        if (sql.charCodeAt(i) === 96) {
          if (i + 1 < n && sql.charCodeAt(i + 1) === 96) {
            val += '`'
            i += 2
          } else {
            i++
            break
          }
        } else {
          val += sql[i++]
        }
      }
      tokens.push({ type: 'IDENT', value: val, quoted: '`', start, end: i })
      continue
    }

    // Bracket-quoted identifier [name]
    if (c === 91) {
      i++
      let val = ''
      while (i < n && sql.charCodeAt(i) !== 93) val += sql[i++]
      if (i >= n) throw new SqliteError(SQLITE_ERROR, 'unterminated bracket identifier')
      i++
      tokens.push({ type: 'IDENT', value: val, quoted: '[', start, end: i })
      continue
    }

    // Numeric literal (digits or leading dot followed by digit)
    if ((c >= 48 && c <= 57) || (c === 46 && i + 1 < n && sql.charCodeAt(i + 1) >= 48 && sql.charCodeAt(i + 1) <= 57)) {
      if (c === 48 && i + 1 < n && (sql.charCodeAt(i + 1) === 120 || sql.charCodeAt(i + 1) === 88)) {
        i += 2
        while (i < n && /[0-9a-fA-F]/.test(sql[i])) i++
        const raw = sql.slice(start, i)
        tokens.push({ type: 'INT', value: clampInt64(BigInt(raw)), start, end: i })
        continue
      }
      let isFloat = c === 46
      i++
      while (i < n && sql.charCodeAt(i) >= 48 && sql.charCodeAt(i) <= 57) i++
      if (!isFloat && i < n && sql.charCodeAt(i) === 46) {
        isFloat = true
        i++
        while (i < n && sql.charCodeAt(i) >= 48 && sql.charCodeAt(i) <= 57) i++
      }
      if (i < n && (sql.charCodeAt(i) === 101 || sql.charCodeAt(i) === 69)) {
        isFloat = true
        i++
        if (i < n && (sql.charCodeAt(i) === 43 || sql.charCodeAt(i) === 45)) i++
        while (i < n && sql.charCodeAt(i) >= 48 && sql.charCodeAt(i) <= 57) i++
      }
      const raw = sql.slice(start, i)
      if (isFloat) {
        tokens.push({ type: 'FLOAT', value: Number(raw), start, end: i })
      } else {
        try {
          const b = BigInt(raw)
          if (b >= INT64_MIN && b <= INT64_MAX) {
            tokens.push({ type: 'INT', value: b, start, end: i })
          } else {
            tokens.push({ type: 'FLOAT', value: Number(raw), start, end: i })
          }
        } catch {
          tokens.push({ type: 'FLOAT', value: Number(raw), start, end: i })
        }
      }
      continue
    }

    // Parameters: ?, ?NNN, :name, @name, $name
    if (c === 63) { // ?
      i++
      let numStr = ''
      while (i < n && sql.charCodeAt(i) >= 48 && sql.charCodeAt(i) <= 57) numStr += sql[i++]
      if (numStr.length > 0) {
        tokens.push({ type: 'PARAM', kind: '?N', index: parseInt(numStr, 10), start, end: i })
      } else {
        tokens.push({ type: 'PARAM', kind: '?', index: null, start, end: i })
      }
      continue
    }
    if (c === 58 || c === 64 || c === 36) { // : @ $
      const prefix = sql[i++]
      while (i < n && /[A-Za-z0-9_:$]/.test(sql[i])) i++
      const name = sql.slice(start, i)
      if (name.length === 1) throw new SqliteError(SQLITE_ERROR, `unexpected token '${prefix}'`)
      tokens.push({ type: 'PARAM', kind: 'named', name, start, end: i })
      continue
    }

    // Two-character operators
    if (i + 1 < n) {
      const two = sql.slice(i, i + 2)
      if (two === '!=' || two === '<>' || two === '<=' || two === '>=' || two === '==' || two === '||' || two === '<<' || two === '>>') {
        i += 2
        tokens.push({ type: 'OP', value: two, start, end: i })
        continue
      }
    }

    // Single-character punctuation / operators
    const ch = sql[i]
    if ('(),;.+-%/*=<>&|~'.includes(ch)) {
      i++
      tokens.push({ type: ch === ';' || ch === '(' || ch === ')' || ch === ',' || ch === '.' ? ch : 'OP', value: ch, start, end: i })
      continue
    }

    // Word (identifier or keyword)
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c >= 128) {
      i++
      while (i < n) {
        const cc = sql.charCodeAt(i)
        if ((cc >= 65 && cc <= 90) || (cc >= 97 && cc <= 122) || (cc >= 48 && cc <= 57) || cc === 95 || cc === 36 || cc >= 128) {
          i++
        } else {
          break
        }
      }
      const val = sql.slice(start, i)
      tokens.push({ type: 'WORD', value: val, upper: val.toUpperCase(), start, end: i })
      continue
    }

    throw new SqliteError(SQLITE_ERROR, `unrecognized token: "${ch}"`)
  }

  return tokens
}

// ============================================================================
// 4. SQL Recursive-Descent Parser
// ============================================================================

class SqlParser {
  constructor(sql, tokens, pos = 0) {
    this.sql = sql
    this.tokens = tokens
    this.pos = pos
    this.nextAutoParam = 1
    this.maxParam = 0
    this.namedParams = new Map()
    this.paramNames = new Map()
  }

  peek(offset = 0) {
    return this.tokens[this.pos + offset] || null
  }

  next() {
    return this.tokens[this.pos++] || null
  }

  eof() {
    return this.pos >= this.tokens.length
  }

  isKw(kw, offset = 0) {
    const t = this.peek(offset)
    return t !== null && t.type === 'WORD' && t.upper === kw
  }

  matchKw(kw) {
    if (this.isKw(kw)) {
      this.pos++
      return true
    }
    return false
  }

  expectKw(kw) {
    if (!this.matchKw(kw)) {
      const t = this.peek()
      throw new SqliteError(SQLITE_ERROR, `near "${t ? t.value : 'EOF'}": expected ${kw}`)
    }
  }

  match(type, val = null) {
    const t = this.peek()
    if (!t || t.type !== type) return false
    if (val !== null && t.value !== val) return false
    this.pos++
    return true
  }

  expect(type, val = null) {
    const t = this.peek()
    if (!t || t.type !== type || (val !== null && t.value !== val)) {
      throw new SqliteError(SQLITE_ERROR, `near "${t ? t.value : 'EOF'}": syntax error`)
    }
    this.pos++
    return t
  }

  parseIdent() {
    const t = this.peek()
    if (!t) throw new SqliteError(SQLITE_ERROR, 'unexpected end of input')
    if (t.type === 'IDENT' || t.type === 'WORD') {
      this.pos++
      return t.value
    }
    if (t.type === 'STRING') {
      this.pos++
      return t.value
    }
    throw new SqliteError(SQLITE_ERROR, `near "${t.value}": expected identifier`)
  }

  parseTableName() {
    const first = this.parseIdent()
    if (this.match('.')) {
      const second = this.parseIdent()
      return { schema: first.toLowerCase(), name: second }
    }
    return { schema: null, name: first }
  }

  registerParam(tok) {
    let idx
    if (tok.kind === '?') {
      idx = this.nextAutoParam++
    } else if (tok.kind === '?N') {
      idx = tok.index
      if (idx < 1) throw new SqliteError(SQLITE_ERROR, 'parameter index must be >= 1')
      if (idx >= this.nextAutoParam) this.nextAutoParam = idx + 1
    } else {
      if (this.namedParams.has(tok.name)) {
        idx = this.namedParams.get(tok.name)
      } else {
        idx = this.nextAutoParam++
        this.namedParams.set(tok.name, idx)
        this.paramNames.set(idx, tok.name)
      }
    }
    if (idx > this.maxParam) this.maxParam = idx
    return idx
  }

  parseStatement() {
    // Skip leading semicolons
    while (this.match(';')) {}
    if (this.eof()) return null

    const t = this.peek()
    if (t.type !== 'WORD') {
      throw new SqliteError(SQLITE_ERROR, `near "${t.value}": syntax error`)
    }

    let stmt
    switch (t.upper) {
      case 'PRAGMA': stmt = this.parsePragma(); break
      case 'BEGIN': stmt = this.parseBegin(); break
      case 'COMMIT':
      case 'END': stmt = this.parseCommit(); break
      case 'ROLLBACK': stmt = this.parseRollback(); break
      case 'SAVEPOINT': stmt = this.parseSavepoint(); break
      case 'RELEASE': stmt = this.parseRelease(); break
      case 'CREATE': stmt = this.parseCreate(); break
      case 'DROP': stmt = this.parseDrop(); break
      case 'ALTER': stmt = this.parseAlter(); break
      case 'INSERT':
      case 'REPLACE': stmt = this.parseInsert(); break
      case 'UPDATE': stmt = this.parseUpdate(); break
      case 'DELETE': stmt = this.parseDelete(); break
      case 'SELECT':
      case 'WITH':
      case 'VALUES': stmt = this.parseSelectCompound(); break
      case 'VACUUM':
      case 'ANALYZE':
      case 'REINDEX':
        this.pos++
        while (!this.eof() && this.peek().type !== ';') this.pos++
        stmt = { kind: 'NOOP' }
        break
      default:
        throw new SqliteError(SQLITE_ERROR, `near "${t.value}": syntax error`)
    }

    // Consume statement terminator or verify end
    let endCharPos
    if (this.match(';')) {
      endCharPos = this.tokens[this.pos - 1].end
    } else if (this.eof()) {
      endCharPos = this.sql.length
    } else {
      const extra = this.peek()
      throw new SqliteError(SQLITE_ERROR, `near "${extra.value}": syntax error`)
    }

    return {
      stmt,
      endCharPos,
      paramCount: this.maxParam,
      namedParams: this.namedParams,
      paramNames: this.paramNames,
    }
  }

  parsePragma() {
    this.expectKw('PRAGMA')
    const { name } = this.parseTableName()
    let hasValue = false
    let value = null
    let isCall = false
    if (this.match('OP', '=')) {
      hasValue = true
      value = this.parsePragmaValue()
    } else if (this.match('(')) {
      isCall = true
      hasValue = true
      value = this.parsePragmaValue()
      this.expect(')')
    }
    return { kind: 'PRAGMA', name: name.toLowerCase(), hasValue, isCall, value }
  }

  parsePragmaValue() {
    let sign = 1
    if (this.match('OP', '-')) sign = -1
    else if (this.match('OP', '+')) sign = 1
    const t = this.next()
    if (!t) throw new SqliteError(SQLITE_ERROR, 'expected pragma value')
    if (t.type === 'INT') return sign < 0 ? -t.value : t.value
    if (t.type === 'FLOAT') return sign < 0 ? -t.value : t.value
    if (t.type === 'STRING' || t.type === 'IDENT' || t.type === 'WORD') return t.value
    throw new SqliteError(SQLITE_ERROR, `invalid pragma value "${t.value}"`)
  }

  parseBegin() {
    this.expectKw('BEGIN')
    let mode = 'DEFERRED'
    if (this.matchKw('DEFERRED')) mode = 'DEFERRED'
    else if (this.matchKw('IMMEDIATE')) mode = 'IMMEDIATE'
    else if (this.matchKw('EXCLUSIVE')) mode = 'EXCLUSIVE'
    this.matchKw('TRANSACTION')
    return { kind: 'BEGIN', mode }
  }

  parseCommit() {
    this.next() // COMMIT or END
    this.matchKw('TRANSACTION')
    return { kind: 'COMMIT' }
  }

  parseRollback() {
    this.expectKw('ROLLBACK')
    this.matchKw('TRANSACTION')
    if (this.matchKw('TO')) {
      this.matchKw('SAVEPOINT')
      const name = this.parseIdent()
      return { kind: 'ROLLBACK_TO', name: name.toLowerCase() }
    }
    return { kind: 'ROLLBACK' }
  }

  parseSavepoint() {
    this.expectKw('SAVEPOINT')
    const name = this.parseIdent()
    return { kind: 'SAVEPOINT', name: name.toLowerCase() }
  }

  parseRelease() {
    this.expectKw('RELEASE')
    this.matchKw('SAVEPOINT')
    const name = this.parseIdent()
    return { kind: 'RELEASE', name: name.toLowerCase() }
  }

  parseCreate() {
    const startPos = this.peek().start
    this.expectKw('CREATE')
    const temp = this.matchKw('TEMP') || this.matchKw('TEMPORARY')
    const unique = this.matchKw('UNIQUE')

    if (this.matchKw('INDEX')) {
      const ifNotExists = this.matchIfNotExists()
      const { name: indexName } = this.parseTableName()
      this.expectKw('ON')
      const tableName = this.parseIdent()
      this.expect('(')
      const cols = []
      do {
        const colStart = this.pos
        const expr = this.parseExpr()
        const colName = expr.type === 'COL' && !expr.table ? expr.name : null
        if (this.matchKw('COLLATE')) this.parseIdent()
        let desc = false
        if (this.matchKw('DESC')) desc = true
        else this.matchKw('ASC')
        cols.push({ expr, colName, desc, pos: colStart })
      } while (this.match(','))
      this.expect(')')
      let where = null
      if (this.matchKw('WHERE')) where = this.parseExpr()
      const endPos = this.tokens[this.pos - 1]?.end ?? this.sql.length
      return {
        kind: 'CREATE_INDEX',
        unique,
        ifNotExists,
        name: indexName,
        tableName,
        cols,
        where,
        sql: this.sql.slice(startPos, endPos),
      }
    }

    if (this.matchKw('TABLE')) {
      const ifNotExists = this.matchIfNotExists()
      const { name: tableName } = this.parseTableName()
      if (this.matchKw('AS')) {
        const select = this.parseSelectCompound()
        const endPos = this.tokens[this.pos - 1]?.end ?? this.sql.length
        return { kind: 'CREATE_TABLE_AS', temp, ifNotExists, name: tableName, select, sql: this.sql.slice(startPos, endPos) }
      }
      this.expect('(')
      const columns = []
      const tableConstraints = []
      while (!this.eof() && !this.match(')')) {
        if (this.isTableConstraintStart()) {
          tableConstraints.push(this.parseTableConstraint())
        } else {
          columns.push(this.parseColumnDef())
        }
        if (!this.match(',')) {
          this.expect(')')
          break
        }
      }
      let withoutRowid = false
      let strict = false
      while (true) {
        if (this.matchKw('WITHOUT')) { this.expectKw('ROWID'); withoutRowid = true }
        else if (this.matchKw('STRICT')) { strict = true }
        else if (this.match(',')) continue
        else break
      }
      const endPos = this.tokens[this.pos - 1]?.end ?? this.sql.length
      return {
        kind: 'CREATE_TABLE',
        temp,
        ifNotExists,
        name: tableName,
        columns,
        tableConstraints,
        withoutRowid,
        strict,
        sql: this.sql.slice(startPos, endPos),
      }
    }

    if (this.matchKw('VIEW')) {
      const ifNotExists = this.matchIfNotExists()
      const { name: viewName } = this.parseTableName()
      this.expectKw('AS')
      const select = this.parseSelectCompound()
      const endPos = this.tokens[this.pos - 1]?.end ?? this.sql.length
      return { kind: 'CREATE_VIEW', ifNotExists, name: viewName, select, sql: this.sql.slice(startPos, endPos) }
    }

    throw new SqliteError(SQLITE_ERROR, `unsupported CREATE statement near "${this.peek()?.value ?? 'EOF'}"`)
  }

  matchIfNotExists() {
    if (this.matchKw('IF')) {
      this.expectKw('NOT')
      this.expectKw('EXISTS')
      return true
    }
    return false
  }

  matchIfExists() {
    if (this.matchKw('IF')) {
      this.expectKw('EXISTS')
      return true
    }
    return false
  }

  isTableConstraintStart() {
    const t = this.peek()
    if (!t || t.type !== 'WORD') return false
    const u = t.upper
    return u === 'PRIMARY' || u === 'UNIQUE' || u === 'CHECK' || u === 'FOREIGN' || u === 'CONSTRAINT'
  }

  parseTableConstraint() {
    if (this.matchKw('CONSTRAINT')) this.parseIdent()
    if (this.matchKw('PRIMARY')) {
      this.expectKw('KEY')
      const cols = this.parseIndexedColNames()
      this.skipConflictClause()
      return { type: 'PRIMARY_KEY', cols }
    }
    if (this.matchKw('UNIQUE')) {
      const cols = this.parseIndexedColNames()
      this.skipConflictClause()
      return { type: 'UNIQUE', cols }
    }
    if (this.matchKw('FOREIGN')) {
      this.expectKw('KEY')
      const cols = this.parseIndexedColNames()
      this.skipForeignKeyClause()
      return { type: 'FOREIGN_KEY', cols }
    }
    if (this.matchKw('CHECK')) {
      this.expect('(')
      const expr = this.parseExpr()
      this.expect(')')
      return { type: 'CHECK', expr }
    }
    throw new SqliteError(SQLITE_ERROR, `invalid table constraint near "${this.peek()?.value ?? 'EOF'}"`)
  }

  parseIndexedColNames() {
    this.expect('(')
    const cols = []
    do {
      const col = this.parseIdent()
      if (this.matchKw('COLLATE')) this.parseIdent()
      if (!this.matchKw('ASC')) this.matchKw('DESC')
      cols.push(col)
    } while (this.match(','))
    this.expect(')')
    return cols
  }

  skipConflictClause() {
    if (this.matchKw('ON')) {
      this.expectKw('CONFLICT')
      this.next() // ROLLBACK | ABORT | FAIL | IGNORE | REPLACE
    }
  }

  skipForeignKeyClause() {
    this.expectKw('REFERENCES')
    this.parseIdent()
    if (this.match('(')) {
      do { this.parseIdent() } while (this.match(','))
      this.expect(')')
    }
    while (true) {
      if (this.matchKw('ON')) {
        this.next() // DELETE | UPDATE
        if (this.matchKw('SET')) this.next() // NULL | DEFAULT
        else if (this.matchKw('NO')) this.expectKw('ACTION')
        else this.next() // CASCADE | RESTRICT
      } else if (this.matchKw('MATCH')) {
        this.parseIdent()
      } else if (this.matchKw('NOT')) {
        this.expectKw('DEFERRABLE')
        if (this.matchKw('INITIALLY')) this.next()
      } else if (this.matchKw('DEFERRABLE')) {
        if (this.matchKw('INITIALLY')) this.next()
      } else {
        break
      }
    }
  }

  parseColumnDef() {
    const name = this.parseIdent()
    let declaredType = ''
    const typeParts = []
    const COL_STOP = new Set([
      'CONSTRAINT', 'PRIMARY', 'NOT', 'NULL', 'UNIQUE', 'CHECK',
      'DEFAULT', 'COLLATE', 'REFERENCES', 'GENERATED', 'AS', 'AUTOINCREMENT',
    ])
    while (this.peek() && this.peek().type === 'WORD' && !COL_STOP.has(this.peek().upper)) {
      typeParts.push(this.next().value)
    }
    declaredType = typeParts.join(' ')
    if (declaredType && this.match('(')) {
      // Type size e.g. VARCHAR(255) or DECIMAL(10, 2)
      let depth = 1
      while (!this.eof() && depth > 0) {
        const tk = this.next()
        if (tk.type === '(') depth++
        else if (tk.type === ')') depth--
      }
    }

    const col = {
      name,
      type: declaredType,
      affinity: determineAffinity(declaredType),
      primaryKey: false,
      autoincrement: false,
      notNull: false,
      unique: false,
      hasDefault: false,
      defaultExpr: null,
      defaultText: null,
      collate: null,
    }

    while (this.peek() && this.peek().type !== ',' && this.peek().type !== ')') {
      if (this.matchKw('CONSTRAINT')) { this.parseIdent(); continue }
      if (this.matchKw('PRIMARY')) {
        this.expectKw('KEY')
        col.primaryKey = true
        if (!this.matchKw('ASC')) this.matchKw('DESC')
        this.skipConflictClause()
        if (this.matchKw('AUTOINCREMENT')) col.autoincrement = true
        continue
      }
      if (this.matchKw('AUTOINCREMENT')) {
        col.autoincrement = true
        continue
      }
      if (this.matchKw('NOT')) {
        this.expectKw('NULL')
        col.notNull = true
        this.skipConflictClause()
        continue
      }
      if (this.matchKw('NULL')) {
        continue
      }
      if (this.matchKw('UNIQUE')) {
        col.unique = true
        this.skipConflictClause()
        continue
      }
      if (this.matchKw('DEFAULT')) {
        col.hasDefault = true
        const dStart = this.peek()?.start ?? 0
        if (this.match('(')) {
          col.defaultExpr = this.parseExpr()
          this.expect(')')
        } else if (this.match('OP', '-')) {
          const lit = this.parseLiteralExpr()
          col.defaultExpr = { type: 'UNARY', op: '-', expr: lit }
        } else if (this.match('OP', '+')) {
          col.defaultExpr = this.parseLiteralExpr()
        } else {
          col.defaultExpr = this.parseLiteralExpr()
        }
        const dEnd = this.tokens[this.pos - 1]?.end ?? dStart
        col.defaultText = this.sql.slice(dStart, dEnd)
        continue
      }
      if (this.matchKw('CHECK')) {
        this.expect('(')
        this.parseExpr()
        this.expect(')')
        continue
      }
      if (this.matchKw('COLLATE')) {
        col.collate = this.parseIdent().toUpperCase()
        continue
      }
      if (this.isKw('REFERENCES')) {
        this.skipForeignKeyClause()
        continue
      }
      if (this.matchKw('GENERATED')) {
        this.matchKw('ALWAYS')
        this.expectKw('AS')
        this.expect('(')
        this.parseExpr()
        this.expect(')')
        if (!this.matchKw('STORED')) this.matchKw('VIRTUAL')
        continue
      }
      break
    }

    return col
  }

  parseLiteralExpr() {
    const t = this.next()
    if (!t) throw new SqliteError(SQLITE_ERROR, 'expected literal')
    if (t.type === 'INT' || t.type === 'FLOAT' || t.type === 'STRING' || t.type === 'BLOB') {
      return { type: 'LIT', value: t.value }
    }
    if (t.type === 'WORD') {
      if (t.upper === 'NULL') return { type: 'LIT', value: null }
      if (t.upper === 'TRUE') return { type: 'LIT', value: 1n }
      if (t.upper === 'FALSE') return { type: 'LIT', value: 0n }
      if (t.upper === 'CURRENT_TIMESTAMP' || t.upper === 'CURRENT_DATE' || t.upper === 'CURRENT_TIME') {
        return { type: 'SPECIAL', name: t.upper }
      }
    }
    throw new SqliteError(SQLITE_ERROR, `near "${t.value}": expected literal`)
  }

  parseDrop() {
    this.expectKw('DROP')
    if (this.matchKw('TABLE')) {
      const ifExists = this.matchIfExists()
      const { name } = this.parseTableName()
      return { kind: 'DROP_TABLE', ifExists, name }
    }
    if (this.matchKw('INDEX')) {
      const ifExists = this.matchIfExists()
      const { name } = this.parseTableName()
      return { kind: 'DROP_INDEX', ifExists, name }
    }
    if (this.matchKw('VIEW')) {
      const ifExists = this.matchIfExists()
      const { name } = this.parseTableName()
      return { kind: 'DROP_VIEW', ifExists, name }
    }
    throw new SqliteError(SQLITE_ERROR, `unsupported DROP near "${this.peek()?.value ?? 'EOF'}"`)
  }

  parseAlter() {
    this.expectKw('ALTER')
    this.expectKw('TABLE')
    const { name } = this.parseTableName()
    if (this.matchKw('ADD')) {
      this.matchKw('COLUMN')
      const col = this.parseColumnDef()
      return { kind: 'ALTER_ADD_COLUMN', tableName: name, col }
    }
    if (this.matchKw('RENAME')) {
      if (this.matchKw('TO')) {
        const newName = this.parseIdent()
        return { kind: 'ALTER_RENAME_TABLE', tableName: name, newName }
      }
      this.matchKw('COLUMN')
      const oldCol = this.parseIdent()
      this.expectKw('TO')
      const newCol = this.parseIdent()
      return { kind: 'ALTER_RENAME_COLUMN', tableName: name, oldCol, newCol }
    }
    if (this.matchKw('DROP')) {
      this.matchKw('COLUMN')
      const colName = this.parseIdent()
      return { kind: 'ALTER_DROP_COLUMN', tableName: name, colName }
    }
    throw new SqliteError(SQLITE_ERROR, `unsupported ALTER TABLE near "${this.peek()?.value ?? 'EOF'}"`)
  }

  parseInsert() {
    let conflictAction = 'ABORT'
    if (this.matchKw('REPLACE')) {
      conflictAction = 'REPLACE'
    } else {
      this.expectKw('INSERT')
      if (this.matchKw('OR')) {
        const act = this.next()
        if (!act || act.type !== 'WORD') throw new SqliteError(SQLITE_ERROR, 'expected conflict action')
        conflictAction = act.upper
      }
    }
    this.expectKw('INTO')
    const { name: tableName } = this.parseTableName()
    let alias = null
    if (this.matchKw('AS')) alias = this.parseIdent()

    let columns = null
    if (this.match('(')) {
      columns = []
      do {
        columns.push(this.parseIdent())
      } while (this.match(','))
      this.expect(')')
    }

    let values = null
    let select = null
    let defaultValues = false

    if (this.matchKw('DEFAULT')) {
      this.expectKw('VALUES')
      defaultValues = true
    } else if (this.matchKw('VALUES')) {
      values = []
      do {
        this.expect('(')
        const row = []
        if (!this.match(')')) {
          do {
            row.push(this.parseExpr())
          } while (this.match(','))
          this.expect(')')
        }
        values.push(row)
      } while (this.match(','))
    } else if (this.isKw('SELECT') || this.isKw('WITH')) {
      select = this.parseSelectCompound()
    } else {
      throw new SqliteError(SQLITE_ERROR, `near "${this.peek()?.value ?? 'EOF'}": expected VALUES or SELECT`)
    }

    const upserts = []
    while (this.matchKw('ON')) {
      this.expectKw('CONFLICT')
      let targetCols = null
      let targetWhere = null
      if (this.match('(')) {
        targetCols = []
        do {
          targetCols.push(this.parseIdent())
          if (this.matchKw('COLLATE')) this.parseIdent()
          if (!this.matchKw('ASC')) this.matchKw('DESC')
        } while (this.match(','))
        this.expect(')')
        if (this.matchKw('WHERE')) targetWhere = this.parseExpr()
      }
      this.expectKw('DO')
      if (this.matchKw('NOTHING')) {
        upserts.push({ targetCols, targetWhere, action: 'NOTHING' })
      } else {
        this.expectKw('UPDATE')
        this.expectKw('SET')
        const sets = this.parseSetAssignments()
        let where = null
        if (this.matchKw('WHERE')) where = this.parseExpr()
        upserts.push({ targetCols, targetWhere, action: 'UPDATE', sets, where })
      }
    }

    let returning = null
    if (this.matchKw('RETURNING')) {
      returning = this.parseSelectList()
    }

    return {
      kind: 'INSERT',
      conflictAction,
      tableName,
      alias,
      columns,
      values,
      select,
      defaultValues,
      upserts,
      returning,
    }
  }

  parseSetAssignments() {
    const sets = []
    do {
      if (this.match('(')) {
        const cols = []
        do { cols.push(this.parseIdent()) } while (this.match(','))
        this.expect(')')
        this.expect('OP', '=')
        const expr = this.parseExpr()
        sets.push({ cols, expr })
      } else {
        const col = this.parseIdent()
        this.expect('OP', '=')
        const expr = this.parseExpr()
        sets.push({ col, expr })
      }
    } while (this.match(','))
    return sets
  }

  parseUpdate() {
    this.expectKw('UPDATE')
    let conflictAction = 'ABORT'
    if (this.matchKw('OR')) {
      const act = this.next()
      if (!act || act.type !== 'WORD') throw new SqliteError(SQLITE_ERROR, 'expected conflict action')
      conflictAction = act.upper
    }
    const { name: tableName } = this.parseTableName()
    let alias = null
    if (this.matchKw('AS')) {
      alias = this.parseIdent()
    } else if (this.peek() && (this.peek().type === 'WORD' || this.peek().type === 'IDENT') && !this.isKw('SET')) {
      alias = this.parseIdent()
    }
    this.expectKw('SET')
    const sets = this.parseSetAssignments()
    let where = null
    if (this.matchKw('WHERE')) where = this.parseExpr()
    let orderBy = null
    if (this.isKw('ORDER')) orderBy = this.parseOrderBy()
    let limit = null
    if (this.isKw('LIMIT')) limit = this.parseLimit()
    let returning = null
    if (this.matchKw('RETURNING')) returning = this.parseSelectList()
    return { kind: 'UPDATE', conflictAction, tableName, alias, sets, where, orderBy, limit, returning }
  }

  parseDelete() {
    this.expectKw('DELETE')
    this.expectKw('FROM')
    const { name: tableName } = this.parseTableName()
    let alias = null
    if (this.matchKw('AS')) {
      alias = this.parseIdent()
    } else if (this.peek() && (this.peek().type === 'WORD' || this.peek().type === 'IDENT') &&
        !this.isKw('WHERE') && !this.isKw('ORDER') && !this.isKw('LIMIT') && !this.isKw('RETURNING')) {
      alias = this.parseIdent()
    }
    let where = null
    if (this.matchKw('WHERE')) where = this.parseExpr()
    let orderBy = null
    if (this.isKw('ORDER')) orderBy = this.parseOrderBy()
    let limit = null
    if (this.isKw('LIMIT')) limit = this.parseLimit()
    let returning = null
    if (this.matchKw('RETURNING')) returning = this.parseSelectList()
    return { kind: 'DELETE', tableName, alias, where, orderBy, limit, returning }
  }

  parseSelectCompound() {
    let ctes = null
    if (this.matchKw('WITH')) {
      this.matchKw('RECURSIVE')
      ctes = []
      do {
        const name = this.parseIdent()
        let cols = null
        if (this.match('(')) {
          cols = []
          do { cols.push(this.parseIdent()) } while (this.match(','))
          this.expect(')')
        }
        this.expectKw('AS')
        if (this.matchKw('NOT')) this.expectKw('MATERIALIZED')
        else this.matchKw('MATERIALIZED')
        this.expect('(')
        const query = this.parseSelectCompound()
        this.expect(')')
        ctes.push({ name, cols, query })
      } while (this.match(','))
    }

    let left = this.parseSelectCore()
    const compounds = []
    while (this.isKw('UNION') || this.isKw('INTERSECT') || this.isKw('EXCEPT')) {
      let op = this.next().upper
      if (op === 'UNION' && this.matchKw('ALL')) op = 'UNION ALL'
      const right = this.parseSelectCore()
      compounds.push({ op, right })
    }

    let orderBy = null
    if (this.isKw('ORDER')) orderBy = this.parseOrderBy()
    let limit = null
    if (this.isKw('LIMIT')) limit = this.parseLimit()

    if (!ctes && compounds.length === 0) {
      left.orderBy = orderBy
      left.limit = limit
      return left
    }

    return { kind: 'COMPOUND_SELECT', ctes, left, compounds, orderBy, limit }
  }

  parseSelectCore() {
    if (this.matchKw('VALUES')) {
      const rows = []
      do {
        this.expect('(')
        const row = []
        do { row.push(this.parseExpr()) } while (this.match(','))
        this.expect(')')
        rows.push(row)
      } while (this.match(','))
      return { kind: 'VALUES', rows }
    }

    this.expectKw('SELECT')
    let distinct = false
    if (this.matchKw('DISTINCT')) distinct = true
    else this.matchKw('ALL')

    const items = this.parseSelectList()
    let from = null
    if (this.matchKw('FROM')) {
      from = this.parseFromClause()
    }
    let where = null
    if (this.matchKw('WHERE')) {
      where = this.parseExpr()
    }
    let groupBy = null
    let having = null
    if (this.matchKw('GROUP')) {
      this.expectKw('BY')
      groupBy = []
      do { groupBy.push(this.parseExpr()) } while (this.match(','))
      if (this.matchKw('HAVING')) having = this.parseExpr()
    }

    return { kind: 'SELECT', distinct, items, from, where, groupBy, having, orderBy: null, limit: null }
  }

  parseSelectList() {
    const items = []
    do {
      if (this.match('OP', '*')) {
        items.push({ star: true, table: null })
      } else {
        const startPos = this.peek()?.start ?? 0
        // Check tbl.*
        if ((this.peek()?.type === 'WORD' || this.peek()?.type === 'IDENT') &&
            this.peek(1)?.type === '.' &&
            this.peek(2)?.type === 'OP' && this.peek(2)?.value === '*') {
          const table = this.next().value
          this.next() // .
          this.next() // *
          items.push({ star: true, table })
        } else {
          const expr = this.parseExpr()
          const endPos = this.tokens[this.pos - 1]?.end ?? startPos
          let alias = null
          if (this.matchKw('AS')) {
            alias = this.parseIdent()
          } else if (this.peek() && (this.peek().type === 'IDENT' ||
              (this.peek().type === 'WORD' && !SELECT_CLAUSE_STOP.has(this.peek().upper)))) {
            alias = this.parseIdent()
          }
          items.push({ star: false, expr, alias, rawText: this.sql.slice(startPos, endPos).trim() })
        }
      }
    } while (this.match(','))
    return items
  }

  parseFromClause() {
    let source = this.parseTableOrSubquery()
    const joins = []
    while (true) {
      let joinType = null
      if (this.match(',')) {
        joinType = 'CROSS'
      } else if (this.matchKw('CROSS')) {
        this.expectKw('JOIN')
        joinType = 'CROSS'
      } else if (this.matchKw('INNER')) {
        this.expectKw('JOIN')
        joinType = 'INNER'
      } else if (this.matchKw('LEFT')) {
        this.matchKw('OUTER')
        this.expectKw('JOIN')
        joinType = 'LEFT'
      } else if (this.matchKw('RIGHT')) {
        this.matchKw('OUTER')
        this.expectKw('JOIN')
        joinType = 'RIGHT'
      } else if (this.matchKw('JOIN')) {
        joinType = 'INNER'
      } else if (this.matchKw('NATURAL')) {
        if (this.matchKw('LEFT')) { this.matchKw('OUTER'); joinType = 'NATURAL_LEFT' }
        else { this.matchKw('INNER'); joinType = 'NATURAL_INNER' }
        this.expectKw('JOIN')
      } else {
        break
      }
      const right = this.parseTableOrSubquery()
      let on = null
      let using = null
      if (this.matchKw('ON')) {
        on = this.parseExpr()
      } else if (this.matchKw('USING')) {
        this.expect('(')
        using = []
        do { using.push(this.parseIdent()) } while (this.match(','))
        this.expect(')')
      }
      joins.push({ joinType, right, on, using })
    }
    return { base: source, joins }
  }

  parseTableOrSubquery() {
    if (this.match('(')) {
      const subquery = this.parseSelectCompound()
      this.expect(')')
      let alias = null
      if (this.matchKw('AS')) alias = this.parseIdent()
      else if (this.peek() && (this.peek().type === 'IDENT' ||
          (this.peek().type === 'WORD' && !FROM_ALIAS_STOP.has(this.peek().upper)))) {
        alias = this.parseIdent()
      }
      return { kind: 'SUBQUERY', subquery, alias }
    }
    const { name } = this.parseTableName()
    let alias = null
    if (this.matchKw('AS')) {
      alias = this.parseIdent()
    } else if (this.peek() && (this.peek().type === 'IDENT' ||
        (this.peek().type === 'WORD' && !FROM_ALIAS_STOP.has(this.peek().upper)))) {
      alias = this.parseIdent()
    }
    return { kind: 'TABLE', name, alias }
  }

  parseOrderBy() {
    this.expectKw('ORDER')
    this.expectKw('BY')
    const terms = []
    do {
      const expr = this.parseExpr()
      let desc = false
      if (this.matchKw('DESC')) desc = true
      else this.matchKw('ASC')
      let nullsFirst = null
      if (this.matchKw('NULLS')) {
        if (this.matchKw('FIRST')) nullsFirst = true
        else if (this.matchKw('LAST')) nullsFirst = false
      }
      terms.push({ expr, desc, nullsFirst })
    } while (this.match(','))
    return terms
  }

  parseLimit() {
    this.expectKw('LIMIT')
    const first = this.parseExpr()
    if (this.matchKw('OFFSET')) {
      const offset = this.parseExpr()
      return { count: first, offset }
    }
    if (this.match(',')) {
      const count = this.parseExpr()
      return { count, offset: first }
    }
    return { count: first, offset: null }
  }

  // --- Expression Parser (Precedence Climbing / Recursive Descent) ---

  parseExpr() { return this.parseOr() }

  parseOr() {
    let left = this.parseAnd()
    while (this.matchKw('OR')) {
      left = { type: 'BIN', op: 'OR', left, right: this.parseAnd() }
    }
    return left
  }

  parseAnd() {
    let left = this.parseNot()
    while (this.matchKw('AND')) {
      left = { type: 'BIN', op: 'AND', left, right: this.parseNot() }
    }
    return left
  }

  parseNot() {
    if (this.matchKw('NOT')) {
      return { type: 'UNARY', op: 'NOT', expr: this.parseNot() }
    }
    return this.parseComparison()
  }

  parseComparison() {
    let left = this.parseBitwise()
    while (true) {
      if (this.matchKw('IS')) {
        const neg = this.matchKw('NOT')
        if (this.matchKw('NULL')) {
          left = { type: 'IS_NULL', expr: left, not: neg }
        } else {
          left = { type: 'BIN', op: neg ? 'IS NOT' : 'IS', left, right: this.parseBitwise() }
        }
        continue
      }
      if (this.matchKw('ISNULL')) {
        left = { type: 'IS_NULL', expr: left, not: false }
        continue
      }
      if (this.matchKw('NOTNULL')) {
        left = { type: 'IS_NULL', expr: left, not: true }
        continue
      }
      // NOT IN / NOT LIKE / NOT GLOB / NOT BETWEEN
      if (this.isKw('NOT') && (this.isKw('IN', 1) || this.isKw('LIKE', 1) || this.isKw('GLOB', 1) || this.isKw('BETWEEN', 1))) {
        this.next() // NOT
        left = this.parsePostfixPred(left, true)
        continue
      }
      if (this.isKw('IN') || this.isKw('LIKE') || this.isKw('GLOB') || this.isKw('BETWEEN')) {
        left = this.parsePostfixPred(left, false)
        continue
      }
      const t = this.peek()
      if (t && t.type === 'OP' && (t.value === '=' || t.value === '==' || t.value === '!=' || t.value === '<>' ||
          t.value === '<' || t.value === '<=' || t.value === '>' || t.value === '>=')) {
        this.next()
        const op = t.value === '==' ? '=' : t.value === '<>' ? '!=' : t.value
        left = { type: 'BIN', op, left, right: this.parseBitwise() }
        continue
      }
      break
    }
    return left
  }

  parsePostfixPred(left, neg) {
    if (this.matchKw('IN')) {
      this.expect('(')
      if (this.isKw('SELECT') || this.isKw('WITH') || this.isKw('VALUES')) {
        const subquery = this.parseSelectCompound()
        this.expect(')')
        return { type: 'IN_SUBQUERY', expr: left, subquery, not: neg }
      }
      const list = []
      if (!this.match(')')) {
        do { list.push(this.parseExpr()) } while (this.match(','))
        this.expect(')')
      }
      return { type: 'IN_LIST', expr: left, list, not: neg }
    }
    if (this.matchKw('LIKE')) {
      const pattern = this.parseBitwise()
      let escape = null
      if (this.matchKw('ESCAPE')) escape = this.parseBitwise()
      return { type: 'LIKE', expr: left, pattern, escape, not: neg }
    }
    if (this.matchKw('GLOB')) {
      const pattern = this.parseBitwise()
      return { type: 'GLOB', expr: left, pattern, not: neg }
    }
    if (this.matchKw('BETWEEN')) {
      const low = this.parseBitwise()
      this.expectKw('AND')
      const high = this.parseBitwise()
      return { type: 'BETWEEN', expr: left, low, high, not: neg }
    }
    throw new SqliteError(SQLITE_ERROR, 'syntax error in predicate')
  }

  parseBitwise() {
    let left = this.parseAddSub()
    while (this.peek()?.type === 'OP' && (this.peek().value === '&' || this.peek().value === '|' ||
        this.peek().value === '<<' || this.peek().value === '>>')) {
      const op = this.next().value
      left = { type: 'BIN', op, left, right: this.parseAddSub() }
    }
    return left
  }

  parseAddSub() {
    let left = this.parseMulDiv()
    while (this.peek()?.type === 'OP' && (this.peek().value === '+' || this.peek().value === '-')) {
      const op = this.next().value
      left = { type: 'BIN', op, left, right: this.parseMulDiv() }
    }
    return left
  }

  parseMulDiv() {
    let left = this.parseConcat()
    while (this.peek()?.type === 'OP' && (this.peek().value === '*' || this.peek().value === '/' || this.peek().value === '%')) {
      const op = this.next().value
      left = { type: 'BIN', op, left, right: this.parseConcat() }
    }
    return left
  }

  parseConcat() {
    let left = this.parseCollate()
    while (this.peek()?.type === 'OP' && this.peek().value === '||') {
      this.next()
      left = { type: 'BIN', op: '||', left, right: this.parseCollate() }
    }
    return left
  }

  parseCollate() {
    let expr = this.parseUnary()
    while (this.matchKw('COLLATE')) {
      const collation = this.parseIdent().toUpperCase()
      expr = { type: 'COLLATE', expr, collation }
    }
    return expr
  }

  parseUnary() {
    const t = this.peek()
    if (t && t.type === 'OP' && (t.value === '-' || t.value === '+' || t.value === '~')) {
      this.next()
      return { type: 'UNARY', op: t.value, expr: this.parseUnary() }
    }
    return this.parsePrimary()
  }

  parsePrimary() {
    const t = this.peek()
    if (!t) throw new SqliteError(SQLITE_ERROR, 'unexpected end of expression')

    if (t.type === 'INT' || t.type === 'FLOAT' || t.type === 'STRING' || t.type === 'BLOB') {
      this.next()
      return { type: 'LIT', value: t.value }
    }

    if (t.type === 'PARAM') {
      this.next()
      return { type: 'PARAM', index: this.registerParam(t) }
    }

    if (t.type === '(') {
      this.next()
      if (this.isKw('SELECT') || this.isKw('WITH') || this.isKw('VALUES')) {
        const subquery = this.parseSelectCompound()
        this.expect(')')
        return { type: 'SUBQUERY', subquery }
      }
      const expr = this.parseExpr()
      if (this.match(',')) {
        const items = [expr]
        do { items.push(this.parseExpr()) } while (this.match(','))
        this.expect(')')
        return { type: 'ROW_VALUE', items }
      }
      this.expect(')')
      return expr
    }

    if (t.type === 'WORD') {
      if (t.upper === 'NULL') { this.next(); return { type: 'LIT', value: null } }
      if (t.upper === 'TRUE') { this.next(); return { type: 'LIT', value: 1n } }
      if (t.upper === 'FALSE') { this.next(); return { type: 'LIT', value: 0n } }
      if (t.upper === 'CURRENT_TIMESTAMP' || t.upper === 'CURRENT_DATE' || t.upper === 'CURRENT_TIME') {
        this.next()
        return { type: 'SPECIAL', name: t.upper }
      }
      if (t.upper === 'CASE') return this.parseCase()
      if (t.upper === 'CAST') return this.parseCast()
      if (t.upper === 'EXISTS') {
        this.next()
        this.expect('(')
        const subquery = this.parseSelectCompound()
        this.expect(')')
        return { type: 'EXISTS', subquery }
      }

      // Function call: WORD ( ... )
      if (this.peek(1)?.type === '(') {
        const fname = this.next().upper
        this.next() // (
        let star = false
        let distinct = false
        const args = []
        if (!this.match(')')) {
          if (this.match('OP', '*')) {
            star = true
            this.expect(')')
          } else {
            if (this.matchKw('DISTINCT')) distinct = true
            else this.matchKw('ALL')
            do { args.push(this.parseExpr()) } while (this.match(','))
            this.expect(')')
          }
        }
        let filter = null
        if (this.matchKw('FILTER')) {
          this.expect('(')
          this.expectKw('WHERE')
          filter = this.parseExpr()
          this.expect(')')
        }
        return { type: 'CALL', name: fname, args, star, distinct, filter }
      }
    }

    if (t.type === 'WORD' || t.type === 'IDENT') {
      this.next()
      if (this.match('.')) {
        const col = this.parseIdent()
        return { type: 'COL', table: t.value, name: col, quoted: t.quoted || null }
      }
      return { type: 'COL', table: null, name: t.value, quoted: t.quoted || null }
    }

    throw new SqliteError(SQLITE_ERROR, `near "${t.value}": syntax error`)
  }

  parseCase() {
    this.expectKw('CASE')
    let base = null
    if (!this.isKw('WHEN')) base = this.parseExpr()
    const whens = []
    while (this.matchKw('WHEN')) {
      const cond = this.parseExpr()
      this.expectKw('THEN')
      const result = this.parseExpr()
      whens.push({ cond, result })
    }
    let elseExpr = null
    if (this.matchKw('ELSE')) elseExpr = this.parseExpr()
    this.expectKw('END')
    return { type: 'CASE', base, whens, elseExpr }
  }

  parseCast() {
    this.expectKw('CAST')
    this.expect('(')
    const expr = this.parseExpr()
    this.expectKw('AS')
    const typeParts = []
    while (this.peek() && this.peek().type !== ')' && this.peek().type !== '(') {
      typeParts.push(this.next().value)
    }
    if (this.match('(')) {
      let depth = 1
      while (!this.eof() && depth > 0) {
        const tk = this.next()
        if (tk.type === '(') depth++
        else if (tk.type === ')') depth--
      }
    }
    this.expect(')')
    return { type: 'CAST', expr, targetType: typeParts.join(' ') }
  }
}

const SELECT_CLAUSE_STOP = new Set([
  'FROM', 'WHERE', 'GROUP', 'HAVING', 'ORDER', 'LIMIT', 'OFFSET',
  'UNION', 'INTERSECT', 'EXCEPT', 'INTO', 'SET', 'VALUES', 'ON',
  'JOIN', 'INNER', 'LEFT', 'RIGHT', 'CROSS', 'NATURAL', 'RETURNING',
])

const FROM_ALIAS_STOP = new Set([
  'WHERE', 'GROUP', 'HAVING', 'ORDER', 'LIMIT', 'OFFSET',
  'UNION', 'INTERSECT', 'EXCEPT', 'JOIN', 'INNER', 'LEFT',
  'RIGHT', 'CROSS', 'NATURAL', 'ON', 'USING', 'SET', 'VALUES',
])

// ============================================================================
// 5. Built-in SQL Functions & Aggregate Detection
// ============================================================================

const AGGREGATE_NAMES = new Set(['COUNT', 'SUM', 'TOTAL', 'AVG', 'GROUP_CONCAT'])

function isAggregateCall(expr) {
  if (!expr || expr.type !== 'CALL') return false
  if (AGGREGATE_NAMES.has(expr.name)) return true
  if ((expr.name === 'MIN' || expr.name === 'MAX') && expr.args.length === 1) return true
  return false
}

function exprHasAggregate(expr) {
  if (!expr) return false
  if (isAggregateCall(expr)) return true
  switch (expr.type) {
    case 'BIN': return exprHasAggregate(expr.left) || exprHasAggregate(expr.right)
    case 'UNARY':
    case 'IS_NULL':
    case 'COLLATE':
    case 'CAST': return exprHasAggregate(expr.expr)
    case 'CALL': return expr.args.some(exprHasAggregate)
    case 'CASE': return exprHasAggregate(expr.base) || expr.whens.some(w => exprHasAggregate(w.cond) || exprHasAggregate(w.result)) || exprHasAggregate(expr.elseExpr)
    case 'BETWEEN': return exprHasAggregate(expr.expr) || exprHasAggregate(expr.low) || exprHasAggregate(expr.high)
    case 'LIKE': return exprHasAggregate(expr.expr) || exprHasAggregate(expr.pattern) || exprHasAggregate(expr.escape)
    case 'GLOB': return exprHasAggregate(expr.expr) || exprHasAggregate(expr.pattern)
    case 'IN_LIST': return exprHasAggregate(expr.expr) || expr.list.some(exprHasAggregate)
    case 'IN_SUBQUERY': return exprHasAggregate(expr.expr)
    default: return false
  }
}

function formatUtcDate(d, mode) {
  const pad = (n, w = 2) => String(n).padStart(w, '0')
  const date = `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
  if (mode === 'CURRENT_DATE' || mode === 'DATE') return date
  if (mode === 'CURRENT_TIME' || mode === 'TIME') return time
  return `${date} ${time}`
}

function evalScalarFunction(name, args, conn) {
  switch (name) {
    case 'COALESCE':
      for (const a of args) if (a !== null && a !== undefined) return a
      return null
    case 'IFNULL':
      return args[0] !== null && args[0] !== undefined ? args[0] : (args[1] ?? null)
    case 'NULLIF':
      if (args.length < 2) return null
      if (args[0] === null) return null
      return args[1] !== null && compareSqlValues(args[0], args[1]) === 0 ? null : args[0]
    case 'IIF':
      return isTruthy(args[0]) ? (args[1] ?? null) : (args[2] ?? null)
    case 'LIKELY':
    case 'UNLIKELY':
      return args[0] ?? null
    case 'LOWER':
      return args[0] === null ? null : valueToString(args[0]).toLowerCase()
    case 'UPPER':
      return args[0] === null ? null : valueToString(args[0]).toUpperCase()
    case 'LENGTH': {
      const v = args[0]
      if (v === null || v === undefined) return null
      if (v instanceof Uint8Array) return BigInt(v.length)
      return BigInt(Array.from(valueToString(v)).length)
    }
    case 'OCTET_LENGTH': {
      const v = args[0]
      if (v === null || v === undefined) return null
      if (v instanceof Uint8Array) return BigInt(v.length)
      return BigInt(encoder.encode(valueToString(v)).length)
    }
    case 'SUBSTR':
    case 'SUBSTRING': {
      if (args.length < 2) throw new SqliteError(SQLITE_ERROR, 'wrong number of arguments to function substr()')
      if (args[0] === null || args[1] === null || (args.length >= 3 && args[2] === null)) return null
      const isBlob = args[0] instanceof Uint8Array
      const seq = isBlob ? args[0] : Array.from(valueToString(args[0]))
      const len = seq.length
      const startArg = Number(valueToInt64(args[1]))
      let p1
      if (startArg > 0) p1 = startArg - 1
      else if (startArg < 0) p1 = len + startArg
      else p1 = -1 // SQLite 0 is one position before index 1

      let from, to
      if (args.length < 3) {
        from = Math.max(0, p1)
        to = len
      } else {
        const countArg = Number(valueToInt64(args[2]))
        if (countArg < 0) {
          from = Math.max(0, p1 + countArg)
          to = Math.min(len, Math.max(0, p1))
        } else {
          from = Math.max(0, p1)
          to = Math.min(len, Math.max(0, p1 + countArg))
        }
      }
      if (from >= to) return isBlob ? new Uint8Array(0) : ''
      return isBlob ? seq.slice(from, to) : seq.slice(from, to).join('')
    }
    case 'TRIM':
    case 'LTRIM':
    case 'RTRIM': {
      if (args[0] === null || (args.length >= 2 && args[1] === null)) return null
      const chars = Array.from(valueToString(args[0]))
      const cut = new Set(args.length >= 2 ? Array.from(valueToString(args[1])) : [' '])
      let l = 0, r = chars.length
      if (name !== 'RTRIM') while (l < r && cut.has(chars[l])) l++
      if (name !== 'LTRIM') while (r > l && cut.has(chars[r - 1])) r--
      return chars.slice(l, r).join('')
    }
    case 'REPLACE': {
      if (args.length < 3 || args[0] === null || args[1] === null || args[2] === null) return null
      const s = valueToString(args[0])
      const from = valueToString(args[1])
      const to = valueToString(args[2])
      if (from === '') return s
      return s.split(from).join(to)
    }
    case 'INSTR': {
      if (args.length < 2 || args[0] === null || args[1] === null) return null
      const hay = valueToString(args[0])
      const needle = valueToString(args[1])
      const idx = hay.indexOf(needle)
      return idx < 0 ? 0n : BigInt(Array.from(hay.slice(0, idx)).length + 1)
    }
    case 'ABS': {
      const v = args[0]
      if (v === null || v === undefined) return null
      const num = valueToNumeric(v)
      if (typeof num === 'bigint') return num < 0n ? -num : num
      return Math.abs(num)
    }
    case 'ROUND': {
      if (args[0] === null || (args.length >= 2 && args[1] === null)) return null
      const n = valueToDouble(args[0])
      const digits = args.length >= 2 ? Math.max(0, Math.min(15, Number(valueToInt64(args[1])))) : 0
      const factor = Math.pow(10, digits)
      return Math.round(n * factor) / factor
    }
    case 'HEX': {
      const v = args[0]
      if (v === null || v === undefined) return ''
      const bytes = v instanceof Uint8Array ? v : encoder.encode(valueToString(v))
      let out = ''
      for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0').toUpperCase()
      return out
    }
    case 'UNHEX': {
      if (args[0] === null) return null
      const s = valueToString(args[0]).replace(/\s+/g, '')
      if (s.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(s)) return null
      const bytes = new Uint8Array(s.length / 2)
      for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16)
      return bytes
    }
    case 'ZEROBLOB': {
      const n = Math.max(0, Number(valueToInt64(args[0])))
      return new Uint8Array(n)
    }
    case 'TYPEOF': {
      const t = sqlTypeOf(args[0])
      if (t === SQLITE_NULL) return 'null'
      if (t === SQLITE_INTEGER) return 'integer'
      if (t === SQLITE_FLOAT) return 'real'
      if (t === SQLITE_TEXT) return 'text'
      return 'blob'
    }
    case 'QUOTE': {
      const v = args[0]
      if (v === null || v === undefined) return 'NULL'
      if (typeof v === 'bigint') return v.toString()
      if (typeof v === 'number') return formatSqliteFloat(v)
      if (v instanceof Uint8Array) {
        let h = ''
        for (let i = 0; i < v.length; i++) h += v[i].toString(16).padStart(2, '0').toUpperCase()
        return `X'${h}'`
      }
      return "'" + String(v).replace(/'/g, "''") + "'"
    }
    case 'UNICODE': {
      if (args[0] === null) return null
      const s = valueToString(args[0])
      if (!s.length) return null
      return BigInt(s.codePointAt(0))
    }
    case 'CHAR': {
      let s = ''
      for (const a of args) {
        if (a === null) continue
        const cp = Number(valueToInt64(a))
        if (cp >= 0 && cp <= 0x10ffff) s += String.fromCodePoint(cp)
      }
      return s
    }
    case 'MIN': {
      if (args.length === 0) return null
      let best = args[0]
      if (best === null) return null
      for (let i = 1; i < args.length; i++) {
        if (args[i] === null) return null
        if (compareSqlValues(args[i], best) < 0) best = args[i]
      }
      return best
    }
    case 'MAX': {
      if (args.length === 0) return null
      let best = args[0]
      if (best === null) return null
      for (let i = 1; i < args.length; i++) {
        if (args[i] === null) return null
        if (compareSqlValues(args[i], best) > 0) best = args[i]
      }
      return best
    }
    case 'SQLITE_VERSION':
      return SQLITE_LIBVERSION
    case 'LAST_INSERT_ROWID':
      return conn ? conn.lastInsertRowid : 0n
    case 'CHANGES':
      return conn ? BigInt(conn.changes) : 0n
    case 'TOTAL_CHANGES':
      return conn ? BigInt(conn.totalChanges) : 0n
    case 'DATETIME':
    case 'DATE':
    case 'TIME': {
      const arg = args.length > 0 ? valueToString(args[0]) : 'now'
      const d = !arg || arg.toLowerCase() === 'now' ? new Date() : new Date(arg)
      if (Number.isNaN(d.getTime())) return null
      return formatUtcDate(d, name)
    }
    case 'UNIXEPOCH': {
      const arg = args.length > 0 ? valueToString(args[0]) : 'now'
      const d = !arg || arg.toLowerCase() === 'now' ? new Date() : new Date(arg)
      if (Number.isNaN(d.getTime())) return null
      return BigInt(Math.floor(d.getTime() / 1000))
    }
    case 'STRFTIME': {
      if (args.length < 1 || args[0] === null) return null
      const fmt = valueToString(args[0])
      const arg = args.length > 1 ? valueToString(args[1]) : 'now'
      const d = !arg || arg.toLowerCase() === 'now' ? new Date() : new Date(arg)
      if (Number.isNaN(d.getTime())) return null
      const pad = (n, w = 2) => String(n).padStart(w, '0')
      return fmt.replace(/%(.)/g, (_, spec) => {
        switch (spec) {
          case 'Y': return pad(d.getUTCFullYear(), 4)
          case 'm': return pad(d.getUTCMonth() + 1)
          case 'd': return pad(d.getUTCDate())
          case 'H': return pad(d.getUTCHours())
          case 'M': return pad(d.getUTCMinutes())
          case 'S': return pad(d.getUTCSeconds())
          case 's': return String(Math.floor(d.getTime() / 1000))
          case '%': return '%'
          default: return '%' + spec
        }
      })
    }
    case 'PRINTF':
    case 'FORMAT': {
      if (args.length < 1 || args[0] === null) return null
      const fmt = valueToString(args[0])
      let ai = 1
      return fmt.replace(/%(%|[-+0 #]*\d*(?:\.\d+)?[diufegxXsc])/g, (m, spec) => {
        if (spec === '%') return '%'
        const v = ai < args.length ? args[ai++] : null
        const ch = spec[spec.length - 1]
        if (ch === 'd' || ch === 'i' || ch === 'u') return valueToInt64(v).toString()
        if (ch === 'f' || ch === 'e' || ch === 'g') return String(valueToDouble(v))
        if (ch === 'x') return (valueToInt64(v) & 0xffffffffn).toString(16)
        if (ch === 'X') return (valueToInt64(v) & 0xffffffffn).toString(16).toUpperCase()
        if (ch === 's') return v === null ? '' : valueToString(v)
        if (ch === 'c') return v === null ? '' : valueToString(v).slice(0, 1)
        return m
      })
    }
    default:
      throw new SqliteError(SQLITE_ERROR, `no such function: ${name}`)
  }
}

// ============================================================================
// 6. Database Storage & Execution Engine
// ============================================================================

class SqliteStore {
  constructor() {
    this.tables = new Map() // lowerName -> TableDef
    this.indexes = new Map() // lowerName -> IndexDef
    this.views = new Map() // lowerName -> { name, select, sql }
    this.pragmas = {
      user_version: 0n,
      journal_mode: 'delete',
      synchronous: 2n,
      foreign_keys: 0n,
      temp_store: 0n,
      cache_size: -2000n,
      page_size: 4096n,
      busy_timeout: 0n,
    }
  }

  snapshot() {
    const tables = new Map()
    for (const [k, tbl] of this.tables) {
      tables.set(k, {
        ...tbl,
        columns: tbl.columns.map(c => ({ ...c })),
        colIndex: new Map(tbl.colIndex),
        pkCols: [...tbl.pkCols],
        pkIdx: [...tbl.pkIdx],
        uniqueSets: tbl.uniqueSets.map(u => ({ ...u, cols: [...u.cols], idxs: [...u.idxs] })),
        rows: tbl.rows.map(r => ({ _rowid: r._rowid, vals: r.vals.map(cloneSqlValue) })),
      })
    }
    const indexes = new Map()
    for (const [k, idx] of this.indexes) indexes.set(k, { ...idx, cols: [...idx.cols] })
    const views = new Map(this.views)
    const pragmas = { ...this.pragmas }
    return { tables, indexes, views, pragmas }
  }

  restore(snap) {
    this.tables = snap.tables
    this.indexes = snap.indexes
    this.views = snap.views
    this.pragmas = snap.pragmas
  }
}

function buildTableDef(name, columns, tableConstraints, sql, withoutRowid = false, strict = false) {
  const colIndex = new Map()
  const cols = columns.map((c, idx) => {
    const lower = c.name.toLowerCase()
    if (colIndex.has(lower)) throw new SqliteError(SQLITE_ERROR, `duplicate column name: ${c.name}`)
    colIndex.set(lower, idx)
    return { ...c, lower }
  })

  let pkCols = []
  const uniqueSets = []

  for (const c of cols) {
    if (c.primaryKey) pkCols.push(c.name)
    if (c.unique) uniqueSets.push({ cols: [c.name], idxs: [colIndex.get(c.lower)] })
  }

  for (const tc of tableConstraints) {
    if (tc.type === 'PRIMARY_KEY') {
      pkCols = [...tc.cols]
    } else if (tc.type === 'UNIQUE') {
      const idxs = tc.cols.map(cn => {
        const i = colIndex.get(cn.toLowerCase())
        if (i === undefined) throw new SqliteError(SQLITE_ERROR, `no such column: ${cn}`)
        return i
      })
      uniqueSets.push({ cols: [...tc.cols], idxs })
    }
  }

  const pkIdx = pkCols.map(cn => {
    const i = colIndex.get(cn.toLowerCase())
    if (i === undefined) throw new SqliteError(SQLITE_ERROR, `no such column: ${cn}`)
    return i
  })

  // SQLite INTEGER PRIMARY KEY rule: exact single column with declared type INTEGER (case-insensitive)
  let rowidAliasIdx = -1
  if (!withoutRowid && pkIdx.length === 1) {
    const pkCol = cols[pkIdx[0]]
    if (pkCol.type.trim().toUpperCase() === 'INTEGER') {
      rowidAliasIdx = pkIdx[0]
    }
  }

  return {
    name,
    lower: name.toLowerCase(),
    columns: cols,
    colIndex,
    pkCols,
    pkIdx,
    rowidAliasIdx,
    uniqueSets,
    withoutRowid,
    strict,
    nextRowid: 1n,
    rows: [],
    sql,
  }
}

export class SqliteDatabase {
  constructor(store = null) {
    this.store = store || new SqliteStore()
    this.lastErrcode = SQLITE_OK
    this.lastErrmsg = 'not an error'
    this.changes = 0
    this.totalChanges = 0
    this.lastInsertRowid = 0n
    this.busyTimeout = 0
    this.txStack = [] // { name: string | null, snap, lastInsertRowid }
    this.closed = false
  }

  setError(code, msg) {
    this.lastErrcode = code
    this.lastErrmsg = msg || ERRSTR_MAP[code] || 'SQLite error'
  }

  clearError() {
    this.lastErrcode = SQLITE_OK
    this.lastErrmsg = 'not an error'
  }

  prepare(sql) {
    const tokens = tokenize(sql)
    const parser = new SqlParser(sql, tokens, 0)
    const parsed = parser.parseStatement()
    if (!parsed) return null
    return new SqliteStatement(this, sql, parsed)
  }

  exec(sql, onRow = null) {
    const tokens = tokenize(sql)
    let pos = 0
    while (pos < tokens.length) {
      while (pos < tokens.length && tokens[pos].type === ';') pos++
      if (pos >= tokens.length) break
      const parser = new SqlParser(sql, tokens, pos)
      const parsed = parser.parseStatement()
      pos = parser.pos
      if (!parsed) break
      const res = this.executeAst(parsed.stmt, new Map())
      if (onRow && res.rows.length > 0) {
        for (const row of res.rows) {
          const abort = onRow(row, res.columns)
          if (abort) throw new SqliteError(SQLITE_ABORT, 'query aborted')
        }
      }
    }
    this.clearError()
  }

  query(sql, params = []) {
    const stmt = this.prepare(sql)
    if (!stmt) return []
    stmt.bindAll(params)
    return stmt.all()
  }

  run(sql, params = []) {
    const stmt = this.prepare(sql)
    if (!stmt) return { changes: 0, lastInsertRowid: this.lastInsertRowid }
    stmt.bindAll(params)
    stmt.step()
    return { changes: this.changes, lastInsertRowid: this.lastInsertRowid }
  }

  close() {
    this.closed = true
  }

  // --- Statement Validation (for prepare_v2) ---

  validateStmt(stmt) {
    if (!stmt) return
    switch (stmt.kind) {
      case 'INSERT':
      case 'UPDATE':
      case 'DELETE': {
        const lower = stmt.tableName.toLowerCase()
        if (!this.store.tables.has(lower)) {
          throw new SqliteError(SQLITE_ERROR, `no such table: ${stmt.tableName}`)
        }
        break
      }
      case 'SELECT':
        this.validateFrom(stmt.from, new Set())
        break
      case 'COMPOUND_SELECT': {
        const cteNames = new Set()
        if (stmt.ctes) {
          for (const c of stmt.ctes) cteNames.add(c.name.toLowerCase())
        }
        if (stmt.left.kind === 'SELECT') this.validateFrom(stmt.left.from, cteNames)
        for (const comp of stmt.compounds) {
          if (comp.right.kind === 'SELECT') this.validateFrom(comp.right.from, cteNames)
        }
        break
      }
    }
  }

  validateFrom(from, cteNames) {
    if (!from) return
    const checkSource = src => {
      if (src.kind === 'TABLE') {
        const lower = src.name.toLowerCase()
        if (lower === 'sqlite_master' || lower === 'sqlite_schema' || cteNames.has(lower)) return
        if (!this.store.tables.has(lower) && !this.store.views.has(lower)) {
          throw new SqliteError(SQLITE_ERROR, `no such table: ${src.name}`)
        }
      }
    }
    checkSource(from.base)
    for (const j of from.joins) checkSource(j.right)
  }

  inferColumns(stmt) {
    if (!stmt) return []
    switch (stmt.kind) {
      case 'PRAGMA':
        return this.inferPragmaColumns(stmt)
      case 'SELECT':
        return this.inferSelectColumns(stmt, new Map())
      case 'COMPOUND_SELECT': {
        const ctes = new Map()
        if (stmt.ctes) {
          for (const c of stmt.ctes) ctes.set(c.name.toLowerCase(), c.cols || [])
        }
        return stmt.left.kind === 'SELECT'
          ? this.inferSelectColumns(stmt.left, ctes)
          : (stmt.left.rows[0]?.map((_, i) => `column${i + 1}`) ?? [])
      }
      case 'INSERT':
      case 'UPDATE':
      case 'DELETE':
        if (stmt.returning) {
          const tbl = this.store.tables.get(stmt.tableName.toLowerCase())
          return this.expandColumnNames(stmt.returning, tbl ? [{ alias: stmt.alias || tbl.name, columns: tbl.columns.map(c => c.name) }] : [])
        }
        return []
      default:
        return []
    }
  }

  inferPragmaColumns(stmt) {
    switch (stmt.name) {
      case 'table_info':
      case 'table_xinfo':
        return ['cid', 'name', 'type', 'notnull', 'dflt_value', 'pk']
      case 'index_list':
        return ['seq', 'name', 'unique', 'origin', 'partial']
      case 'integrity_check':
        return ['integrity_check']
      case 'wal_checkpoint':
        return ['busy', 'log', 'checkpointed']
      case 'journal_mode':
        return ['journal_mode']
      case 'user_version':
      case 'foreign_keys':
      case 'synchronous':
      case 'cache_size':
      case 'page_size':
      case 'temp_store':
      case 'busy_timeout':
        return stmt.hasValue ? [] : [stmt.name]
      default:
        return stmt.hasValue ? [] : [stmt.name]
    }
  }

  inferSelectColumns(stmt, cteCols) {
    const sources = []
    const addSrc = src => {
      if (src.kind === 'TABLE') {
        const lower = src.name.toLowerCase()
        const alias = src.alias || src.name
        if (lower === 'sqlite_master' || lower === 'sqlite_schema') {
          sources.push({ alias, columns: ['type', 'name', 'tbl_name', 'rootpage', 'sql'] })
        } else if (this.store.tables.has(lower)) {
          sources.push({ alias, columns: this.store.tables.get(lower).columns.map(c => c.name) })
        } else if (cteCols.has(lower)) {
          sources.push({ alias, columns: cteCols.get(lower) })
        }
      } else if (src.kind === 'SUBQUERY') {
        sources.push({ alias: src.alias || '', columns: this.inferColumns(src.subquery) })
      }
    }
    if (stmt.from) {
      addSrc(stmt.from.base)
      for (const j of stmt.from.joins) addSrc(j.right)
    }
    return this.expandColumnNames(stmt.items, sources)
  }

  expandColumnNames(items, sources) {
    const names = []
    for (const it of items) {
      if (it.star) {
        if (it.table) {
          const target = it.table.toLowerCase()
          const src = sources.find(s => s.alias.toLowerCase() === target)
          if (src) names.push(...src.columns)
        } else {
          for (const src of sources) names.push(...src.columns)
        }
      } else if (it.alias) {
        names.push(it.alias)
      } else if (it.expr.type === 'COL') {
        names.push(it.expr.name)
      } else {
        names.push(it.rawText || '?')
      }
    }
    return names
  }

  // --- Statement Execution ---

  executeAst(stmt, bindings, ctes = null) {
    switch (stmt.kind) {
      case 'NOOP':
        return { columns: [], rows: [] }
      case 'PRAGMA':
        return this.execPragma(stmt)
      case 'BEGIN':
        this.txStack.push({ name: null, snap: this.store.snapshot(), lastInsertRowid: this.lastInsertRowid })
        return { columns: [], rows: [] }
      case 'COMMIT':
        if (this.txStack.length > 0) this.txStack.length = 0
        return { columns: [], rows: [] }
      case 'ROLLBACK':
        if (this.txStack.length > 0) {
          const top = this.txStack[0]
          this.store.restore(top.snap)
          this.lastInsertRowid = top.lastInsertRowid
          this.txStack.length = 0
        }
        return { columns: [], rows: [] }
      case 'SAVEPOINT':
        this.txStack.push({ name: stmt.name, snap: this.store.snapshot(), lastInsertRowid: this.lastInsertRowid })
        return { columns: [], rows: [] }
      case 'RELEASE': {
        for (let i = this.txStack.length - 1; i >= 0; i--) {
          if (this.txStack[i].name === stmt.name) {
            this.txStack.splice(i)
            return { columns: [], rows: [] }
          }
        }
        throw new SqliteError(SQLITE_ERROR, `no such savepoint: ${stmt.name}`)
      }
      case 'ROLLBACK_TO': {
        for (let i = this.txStack.length - 1; i >= 0; i--) {
          if (this.txStack[i].name === stmt.name) {
            const entry = this.txStack[i]
            this.store.restore(entry.snap)
            this.lastInsertRowid = entry.lastInsertRowid
            // SQLite keeps the savepoint active with a fresh snapshot
            this.txStack.splice(i + 1)
            entry.snap = this.store.snapshot()
            return { columns: [], rows: [] }
          }
        }
        throw new SqliteError(SQLITE_ERROR, `no such savepoint: ${stmt.name}`)
      }
      case 'CREATE_TABLE':
        return this.execCreateTable(stmt)
      case 'CREATE_TABLE_AS':
        return this.execCreateTableAs(stmt, bindings)
      case 'CREATE_INDEX':
        return this.execCreateIndex(stmt)
      case 'CREATE_VIEW':
        return this.execCreateView(stmt)
      case 'DROP_TABLE':
        return this.execDropTable(stmt)
      case 'DROP_INDEX':
        return this.execDropIndex(stmt)
      case 'DROP_VIEW':
        return this.execDropView(stmt)
      case 'ALTER_ADD_COLUMN':
        return this.execAlterAddColumn(stmt)
      case 'ALTER_RENAME_TABLE':
        return this.execAlterRenameTable(stmt)
      case 'ALTER_RENAME_COLUMN':
        return this.execAlterRenameColumn(stmt)
      case 'ALTER_DROP_COLUMN':
        return this.execAlterDropColumn(stmt)
      case 'INSERT':
        return this.execInsert(stmt, bindings)
      case 'UPDATE':
        return this.execUpdate(stmt, bindings)
      case 'DELETE':
        return this.execDelete(stmt, bindings)
      case 'SELECT':
        return this.execSelect(stmt, bindings, ctes)
      case 'VALUES':
        return this.execValues(stmt, bindings)
      case 'COMPOUND_SELECT':
        return this.execCompoundSelect(stmt, bindings, ctes)
      default:
        throw new SqliteError(SQLITE_ERROR, `unsupported statement kind: ${stmt.kind}`)
    }
  }

  execPragma(stmt) {
    const p = this.store.pragmas
    switch (stmt.name) {
      case 'user_version':
        if (stmt.hasValue) {
          p.user_version = valueToInt64(stmt.value)
          return { columns: [], rows: [] }
        }
        return { columns: ['user_version'], rows: [[p.user_version]] }

      case 'journal_mode':
        if (stmt.hasValue) {
          const mode = String(stmt.value).toLowerCase()
          if (['delete', 'truncate', 'persist', 'memory', 'wal', 'off'].includes(mode)) {
            p.journal_mode = mode
          }
        }
        return { columns: ['journal_mode'], rows: [[p.journal_mode]] }

      case 'foreign_keys':
        if (stmt.hasValue) {
          const v = String(stmt.value).toUpperCase()
          p.foreign_keys = (v === 'ON' || v === 'TRUE' || v === 'YES' || valueToInt64(stmt.value) !== 0n) ? 1n : 0n
          return { columns: [], rows: [] }
        }
        return { columns: ['foreign_keys'], rows: [[p.foreign_keys]] }

      case 'synchronous':
        if (stmt.hasValue) {
          const v = String(stmt.value).toUpperCase()
          if (v === 'OFF') p.synchronous = 0n
          else if (v === 'NORMAL') p.synchronous = 1n
          else if (v === 'FULL') p.synchronous = 2n
          else if (v === 'EXTRA') p.synchronous = 3n
          else p.synchronous = valueToInt64(stmt.value)
          return { columns: [], rows: [] }
        }
        return { columns: ['synchronous'], rows: [[p.synchronous]] }

      case 'busy_timeout':
        if (stmt.hasValue) {
          p.busy_timeout = valueToInt64(stmt.value)
          this.busyTimeout = Number(p.busy_timeout)
        }
        return { columns: ['timeout'], rows: [[p.busy_timeout]] }

      case 'table_info':
      case 'table_xinfo': {
        const tblName = String(stmt.value ?? '').toLowerCase()
        const tbl = this.store.tables.get(tblName)
        const columns = ['cid', 'name', 'type', 'notnull', 'dflt_value', 'pk']
        if (!tbl) return { columns, rows: [] }
        const rows = tbl.columns.map((col, idx) => {
          const pkPos = tbl.pkIdx.indexOf(idx)
          return [
            BigInt(idx),
            col.name,
            col.type || '',
            col.notNull ? 1n : 0n,
            col.hasDefault ? col.defaultText : null,
            pkPos >= 0 ? BigInt(pkPos + 1) : 0n,
          ]
        })
        return { columns, rows }
      }

      case 'index_list': {
        const tblName = String(stmt.value ?? '').toLowerCase()
        const columns = ['seq', 'name', 'unique', 'origin', 'partial']
        const rows = []
        let seq = 0n
        for (const idx of this.store.indexes.values()) {
          if (idx.tableLower === tblName) {
            rows.push([seq++, idx.name, idx.unique ? 1n : 0n, 'c', idx.where ? 1n : 0n])
          }
        }
        return { columns, rows }
      }

      case 'integrity_check':
        return { columns: ['integrity_check'], rows: [['ok']] }

      case 'wal_checkpoint':
        return { columns: ['busy', 'log', 'checkpointed'], rows: [[0n, 0n, 0n]] }

      default:
        if (stmt.hasValue) {
          p[stmt.name] = normalizeJsValue(stmt.value)
          return { columns: [], rows: [] }
        }
        if (Object.hasOwn(p, stmt.name)) {
          return { columns: [stmt.name], rows: [[p[stmt.name]]] }
        }
        return { columns: [], rows: [] }
    }
  }

  execCreateTable(stmt) {
    const lower = stmt.name.toLowerCase()
    if (this.store.tables.has(lower)) {
      if (stmt.ifNotExists) return { columns: [], rows: [] }
      throw new SqliteError(SQLITE_ERROR, `table ${stmt.name} already exists`)
    }
    const tbl = buildTableDef(stmt.name, stmt.columns, stmt.tableConstraints, stmt.sql, stmt.withoutRowid, stmt.strict)
    this.store.tables.set(lower, tbl)
    return { columns: [], rows: [] }
  }

  execCreateTableAs(stmt, bindings) {
    const lower = stmt.name.toLowerCase()
    if (this.store.tables.has(lower)) {
      if (stmt.ifNotExists) return { columns: [], rows: [] }
      throw new SqliteError(SQLITE_ERROR, `table ${stmt.name} already exists`)
    }
    const res = this.executeAst(stmt.select, bindings)
    const cols = res.columns.map(name => ({
      name,
      type: '',
      affinity: 'BLOB',
      primaryKey: false,
      autoincrement: false,
      notNull: false,
      unique: false,
      hasDefault: false,
      defaultExpr: null,
      defaultText: null,
      collate: null,
    }))
    const tbl = buildTableDef(stmt.name, cols, [], stmt.sql)
    for (const r of res.rows) {
      tbl.rows.push({ _rowid: tbl.nextRowid++, vals: r.map(cloneSqlValue) })
    }
    this.store.tables.set(lower, tbl)
    return { columns: [], rows: [] }
  }

  execCreateIndex(stmt) {
    const lower = stmt.name.toLowerCase()
    const tableLower = stmt.tableName.toLowerCase()
    const tbl = this.store.tables.get(tableLower)
    if (!tbl) throw new SqliteError(SQLITE_ERROR, `no such table: ${stmt.tableName}`)
    if (this.store.indexes.has(lower)) {
      if (stmt.ifNotExists) return { columns: [], rows: [] }
      throw new SqliteError(SQLITE_ERROR, `index ${stmt.name} already exists`)
    }
    const colIdxs = stmt.cols.map(c => {
      if (c.colName) {
        const idx = tbl.colIndex.get(c.colName.toLowerCase())
        if (idx === undefined) throw new SqliteError(SQLITE_ERROR, `no such column: ${c.colName}`)
        return idx
      }
      return -1
    })
    const idxDef = {
      name: stmt.name,
      lower,
      tableName: tbl.name,
      tableLower,
      unique: stmt.unique,
      cols: stmt.cols,
      colIdxs,
      where: stmt.where,
      sql: stmt.sql,
    }
    // Validate existing rows if UNIQUE index
    if (idxDef.unique) {
      const seen = new Set()
      for (const r of tbl.rows) {
        const key = this.evalUniqueIndexKey(tbl, idxDef, r)
        if (key !== null) {
          if (seen.has(key)) throw new SqliteError(SQLITE_CONSTRAINT, `UNIQUE constraint failed: ${idxDef.name}`)
          seen.add(key)
        }
      }
    }
    this.store.indexes.set(lower, idxDef)
    return { columns: [], rows: [] }
  }

  execCreateView(stmt) {
    const lower = stmt.name.toLowerCase()
    if (this.store.views.has(lower)) {
      if (stmt.ifNotExists) return { columns: [], rows: [] }
      throw new SqliteError(SQLITE_ERROR, `view ${stmt.name} already exists`)
    }
    this.store.views.set(lower, { name: stmt.name, select: stmt.select, sql: stmt.sql })
    return { columns: [], rows: [] }
  }

  execDropTable(stmt) {
    const lower = stmt.name.toLowerCase()
    if (!this.store.tables.has(lower)) {
      if (stmt.ifExists) return { columns: [], rows: [] }
      throw new SqliteError(SQLITE_ERROR, `no such table: ${stmt.name}`)
    }
    this.store.tables.delete(lower)
    for (const [k, idx] of this.store.indexes) {
      if (idx.tableLower === lower) this.store.indexes.delete(k)
    }
    return { columns: [], rows: [] }
  }

  execDropIndex(stmt) {
    const lower = stmt.name.toLowerCase()
    if (!this.store.indexes.has(lower)) {
      if (stmt.ifExists) return { columns: [], rows: [] }
      throw new SqliteError(SQLITE_ERROR, `no such index: ${stmt.name}`)
    }
    this.store.indexes.delete(lower)
    return { columns: [], rows: [] }
  }

  execDropView(stmt) {
    const lower = stmt.name.toLowerCase()
    if (!this.store.views.has(lower)) {
      if (stmt.ifExists) return { columns: [], rows: [] }
      throw new SqliteError(SQLITE_ERROR, `no such view: ${stmt.name}`)
    }
    this.store.views.delete(lower)
    return { columns: [], rows: [] }
  }

  execAlterAddColumn(stmt) {
    const tbl = this.store.tables.get(stmt.tableName.toLowerCase())
    if (!tbl) throw new SqliteError(SQLITE_ERROR, `no such table: ${stmt.tableName}`)
    const lower = stmt.col.name.toLowerCase()
    if (tbl.colIndex.has(lower)) throw new SqliteError(SQLITE_ERROR, `duplicate column name: ${stmt.col.name}`)
    const col = { ...stmt.col, lower }
    const defVal = col.hasDefault ? applyAffinity(this.evalExpr(col.defaultExpr, null, new Map()), col.affinity) : null
    if (col.notNull && defVal === null && tbl.rows.length > 0) {
      throw new SqliteError(SQLITE_ERROR, 'Cannot add a NOT NULL column with default value NULL')
    }
    tbl.colIndex.set(lower, tbl.columns.length)
    tbl.columns.push(col)
    if (col.unique) tbl.uniqueSets.push({ cols: [col.name], idxs: [tbl.columns.length - 1] })
    for (const r of tbl.rows) r.vals.push(cloneSqlValue(defVal))
    return { columns: [], rows: [] }
  }

  execAlterRenameTable(stmt) {
    const oldLower = stmt.tableName.toLowerCase()
    const newLower = stmt.newName.toLowerCase()
    const tbl = this.store.tables.get(oldLower)
    if (!tbl) throw new SqliteError(SQLITE_ERROR, `no such table: ${stmt.tableName}`)
    if (this.store.tables.has(newLower)) throw new SqliteError(SQLITE_ERROR, `there is already another table or index with this name: ${stmt.newName}`)
    this.store.tables.delete(oldLower)
    tbl.name = stmt.newName
    tbl.lower = newLower
    this.store.tables.set(newLower, tbl)
    for (const idx of this.store.indexes.values()) {
      if (idx.tableLower === oldLower) {
        idx.tableLower = newLower
        idx.tableName = stmt.newName
      }
    }
    return { columns: [], rows: [] }
  }

  execAlterRenameColumn(stmt) {
    const tbl = this.store.tables.get(stmt.tableName.toLowerCase())
    if (!tbl) throw new SqliteError(SQLITE_ERROR, `no such table: ${stmt.tableName}`)
    const oldLower = stmt.oldCol.toLowerCase()
    const newLower = stmt.newCol.toLowerCase()
    const idx = tbl.colIndex.get(oldLower)
    if (idx === undefined) throw new SqliteError(SQLITE_ERROR, `no such column: ${stmt.oldCol}`)
    if (tbl.colIndex.has(newLower)) throw new SqliteError(SQLITE_ERROR, `duplicate column name: ${stmt.newCol}`)
    tbl.colIndex.delete(oldLower)
    tbl.colIndex.set(newLower, idx)
    tbl.columns[idx].name = stmt.newCol
    tbl.columns[idx].lower = newLower
    return { columns: [], rows: [] }
  }

  execAlterDropColumn(stmt) {
    const tbl = this.store.tables.get(stmt.tableName.toLowerCase())
    if (!tbl) throw new SqliteError(SQLITE_ERROR, `no such table: ${stmt.tableName}`)
    const lower = stmt.colName.toLowerCase()
    const idx = tbl.colIndex.get(lower)
    if (idx === undefined) throw new SqliteError(SQLITE_ERROR, `no such column: ${stmt.colName}`)
    tbl.columns.splice(idx, 1)
    tbl.colIndex.clear()
    tbl.columns.forEach((c, i) => tbl.colIndex.set(c.lower, i))
    tbl.pkIdx = tbl.pkIdx.filter(i => i !== idx).map(i => (i > idx ? i - 1 : i))
    if (tbl.rowidAliasIdx === idx) tbl.rowidAliasIdx = -1
    else if (tbl.rowidAliasIdx > idx) tbl.rowidAliasIdx--
    for (const r of tbl.rows) r.vals.splice(idx, 1)
    return { columns: [], rows: [] }
  }

  // --- Constraint Checking Helpers ---

  evalUniqueIndexKey(tbl, idxDef, row) {
    if (idxDef.where) {
      const ctx = makeSingleTableCtx(tbl, tbl.name, row)
      if (!isTruthy(this.evalExpr(idxDef.where, ctx, new Map()))) return null
    }
    const vals = []
    const ctx = makeSingleTableCtx(tbl, tbl.name, row)
    for (let i = 0; i < idxDef.cols.length; i++) {
      const ci = idxDef.colIdxs[i]
      const v = ci >= 0 ? row.vals[ci] : this.evalExpr(idxDef.cols[i].expr, ctx, new Map())
      if (v === null) return null // NULLs are distinct in UNIQUE indexes
      vals.push(v)
    }
    return sqlTupleKey(vals)
  }

  findConflicts(tbl, candidateRow, excludeRowObj = null) {
    const conflicts = [] // { rowIdx, cols: string[], kind: 'PK'|'UNIQUE' }

    // 1. Check rowid / INTEGER PRIMARY KEY uniqueness
    if (tbl.rowidAliasIdx >= 0) {
      for (let i = 0; i < tbl.rows.length; i++) {
        if (tbl.rows[i] === excludeRowObj) continue
        if (tbl.rows[i]._rowid === candidateRow._rowid) {
          conflicts.push({ rowIdx: i, cols: [tbl.columns[tbl.rowidAliasIdx].lower], kind: 'PK' })
        }
      }
    } else if (tbl.pkIdx.length > 0) {
      const candVals = tbl.pkIdx.map(ci => candidateRow.vals[ci])
      if (candVals.every(v => v !== null)) {
        const candKey = sqlTupleKey(candVals)
        const pkLower = tbl.pkIdx.map(ci => tbl.columns[ci].lower)
        for (let i = 0; i < tbl.rows.length; i++) {
          if (tbl.rows[i] === excludeRowObj) continue
          const rowVals = tbl.pkIdx.map(ci => tbl.rows[i].vals[ci])
          if (rowVals.every(v => v !== null) && sqlTupleKey(rowVals) === candKey) {
            conflicts.push({ rowIdx: i, cols: pkLower, kind: 'PK' })
          }
        }
      }
    }

    // 2. Check table/column UNIQUE constraints
    for (const u of tbl.uniqueSets) {
      const candVals = u.idxs.map(ci => candidateRow.vals[ci])
      if (candVals.some(v => v === null)) continue
      const candKey = sqlTupleKey(candVals)
      const uLower = u.idxs.map(ci => tbl.columns[ci].lower)
      for (let i = 0; i < tbl.rows.length; i++) {
        if (tbl.rows[i] === excludeRowObj) continue
        const rowVals = u.idxs.map(ci => tbl.rows[i].vals[ci])
        if (rowVals.some(v => v === null)) continue
        if (sqlTupleKey(rowVals) === candKey) {
          conflicts.push({ rowIdx: i, cols: uLower, kind: 'UNIQUE' })
        }
      }
    }

    // 3. Check UNIQUE indexes
    for (const idxDef of this.store.indexes.values()) {
      if (idxDef.tableLower !== tbl.lower || !idxDef.unique) continue
      const candKey = this.evalUniqueIndexKey(tbl, idxDef, candidateRow)
      if (candKey === null) continue
      const idxLower = idxDef.colIdxs.filter(ci => ci >= 0).map(ci => tbl.columns[ci].lower)
      for (let i = 0; i < tbl.rows.length; i++) {
        if (tbl.rows[i] === excludeRowObj) continue
        const rowKey = this.evalUniqueIndexKey(tbl, idxDef, tbl.rows[i])
        if (rowKey !== null && rowKey === candKey) {
          conflicts.push({ rowIdx: i, cols: idxLower, kind: 'UNIQUE' })
        }
      }
    }

    return conflicts
  }

  matchesUpsertTarget(upsert, conflictCols) {
    if (!upsert.targetCols) return true
    if (upsert.targetCols.length !== conflictCols.length) return false
    const want = new Set(upsert.targetCols.map(c => c.toLowerCase()))
    for (const c of conflictCols) if (!want.has(c)) return false
    return true
  }

  checkNotNull(tbl, vals) {
    for (let i = 0; i < tbl.columns.length; i++) {
      if (tbl.columns[i].notNull && vals[i] === null) {
        return tbl.columns[i].name
      }
    }
    return null
  }

  // --- INSERT Execution ---

  execInsert(stmt, bindings) {
    const tbl = this.store.tables.get(stmt.tableName.toLowerCase())
    if (!tbl) throw new SqliteError(SQLITE_ERROR, `no such table: ${stmt.tableName}`)

    let colIdxs
    if (stmt.columns) {
      colIdxs = stmt.columns.map(cn => {
        const idx = tbl.colIndex.get(cn.toLowerCase())
        if (idx === undefined) throw new SqliteError(SQLITE_ERROR, `table ${tbl.name} has no column named ${cn}`)
        return idx
      })
    } else if (stmt.defaultValues) {
      colIdxs = []
    } else {
      colIdxs = tbl.columns.map((_, i) => i)
    }

    let sourceRows
    if (stmt.defaultValues) {
      sourceRows = [[]]
    } else if (stmt.values) {
      sourceRows = stmt.values.map(rowExprs => {
        if (rowExprs.length !== colIdxs.length) {
          throw new SqliteError(SQLITE_ERROR, `${rowExprs.length} values for ${colIdxs.length} columns`)
        }
        return rowExprs.map(e => this.evalExpr(e, null, bindings))
      })
    } else {
      const selRes = this.executeAst(stmt.select, bindings)
      sourceRows = selRes.rows.map(r => {
        if (r.length !== colIdxs.length) {
          throw new SqliteError(SQLITE_ERROR, `${r.length} values for ${colIdxs.length} columns`)
        }
        return r
      })
    }

    // Snapshot table rows for statement-level atomicity
    const origRows = tbl.rows.map(r => ({ _rowid: r._rowid, vals: r.vals.map(cloneSqlValue) }))
    const origNextRowid = tbl.nextRowid
    let changeCount = 0
    const returnedRows = []

    try {
      for (const rawVals of sourceRows) {
        const vals = new Array(tbl.columns.length)
        const specified = new Uint8Array(tbl.columns.length)

        for (let i = 0; i < colIdxs.length; i++) {
          const ci = colIdxs[i]
          vals[ci] = applyAffinity(cloneSqlValue(rawVals[i]), tbl.columns[ci].affinity)
          specified[ci] = 1
        }

        for (let i = 0; i < tbl.columns.length; i++) {
          if (!specified[i]) {
            const col = tbl.columns[i]
            vals[i] = col.hasDefault
              ? applyAffinity(this.evalExpr(col.defaultExpr, null, bindings), col.affinity)
              : null
          }
        }

        // Assign rowid / INTEGER PRIMARY KEY
        let rowid
        if (tbl.rowidAliasIdx >= 0) {
          const pkVal = vals[tbl.rowidAliasIdx]
          if (pkVal === null) {
            rowid = tbl.nextRowid++
            vals[tbl.rowidAliasIdx] = rowid
          } else if (typeof pkVal === 'bigint') {
            rowid = pkVal
            if (rowid >= tbl.nextRowid) tbl.nextRowid = rowid + 1n
          } else {
            const conv = valueToInt64(pkVal)
            rowid = conv
            vals[tbl.rowidAliasIdx] = rowid
            if (rowid >= tbl.nextRowid) tbl.nextRowid = rowid + 1n
          }
        } else {
          rowid = tbl.nextRowid++
        }

        // Check NOT NULL
        const nullCol = this.checkNotNull(tbl, vals)
        if (nullCol !== null) {
          if (stmt.conflictAction === 'IGNORE') continue
          throw new SqliteError(SQLITE_CONSTRAINT, `NOT NULL constraint failed: ${tbl.name}.${nullCol}`)
        }

        const candidate = { _rowid: rowid, vals }
        const conflicts = this.findConflicts(tbl, candidate)

        if (conflicts.length > 0) {
          // Check ON CONFLICT clauses first
          let handled = false
          if (stmt.upserts && stmt.upserts.length > 0) {
            for (const up of stmt.upserts) {
              const matching = conflicts.find(c => this.matchesUpsertTarget(up, c.cols))
              if (!matching) continue
              handled = true
              if (up.action === 'NOTHING') break

              // DO UPDATE SET
              const existingRow = tbl.rows[matching.rowIdx]
              const upsertCtx = makeUpsertCtx(tbl, stmt.alias || tbl.name, existingRow, candidate)
              if (up.where && !isTruthy(this.evalExpr(up.where, upsertCtx, bindings))) {
                break
              }
              const updatedVals = existingRow.vals.map(cloneSqlValue)
              for (const s of up.sets) {
                if (s.cols) {
                  const rv = this.evalExpr(s.expr, upsertCtx, bindings)
                  const arr = Array.isArray(rv) ? rv : [rv]
                  for (let k = 0; k < s.cols.length; k++) {
                    const ci = tbl.colIndex.get(s.cols[k].toLowerCase())
                    if (ci === undefined) throw new SqliteError(SQLITE_ERROR, `no such column: ${s.cols[k]}`)
                    updatedVals[ci] = applyAffinity(cloneSqlValue(arr[k] ?? null), tbl.columns[ci].affinity)
                  }
                } else {
                  const ci = tbl.colIndex.get(s.col.toLowerCase())
                  if (ci === undefined) throw new SqliteError(SQLITE_ERROR, `no such column: ${s.col}`)
                  updatedVals[ci] = applyAffinity(cloneSqlValue(this.evalExpr(s.expr, upsertCtx, bindings)), tbl.columns[ci].affinity)
                }
              }
              const updNull = this.checkNotNull(tbl, updatedVals)
              if (updNull !== null) throw new SqliteError(SQLITE_CONSTRAINT, `NOT NULL constraint failed: ${tbl.name}.${updNull}`)
              const updatedRowid = tbl.rowidAliasIdx >= 0 ? valueToInt64(updatedVals[tbl.rowidAliasIdx]) : existingRow._rowid
              const updatedCandidate = { _rowid: updatedRowid, vals: updatedVals }
              const otherConflicts = this.findConflicts(tbl, updatedCandidate, existingRow)
              if (otherConflicts.length > 0) {
                throw new SqliteError(SQLITE_CONSTRAINT, `UNIQUE constraint failed: ${tbl.name}`)
              }
              existingRow._rowid = updatedRowid
              existingRow.vals = updatedVals
              changeCount++
              if (stmt.returning) returnedRows.push(existingRow)
              break
            }
          }

          if (handled) continue

          if (stmt.conflictAction === 'IGNORE') {
            continue
          }
          if (stmt.conflictAction === 'REPLACE') {
            const toRemove = new Set(conflicts.map(c => c.rowIdx))
            tbl.rows = tbl.rows.filter((_, idx) => !toRemove.has(idx))
            tbl.rows.push(candidate)
            this.lastInsertRowid = candidate._rowid
            changeCount++
            if (stmt.returning) returnedRows.push(candidate)
            continue
          }

          const c0 = conflicts[0]
          const kindStr = c0.kind === 'PK' ? 'PRIMARY KEY' : 'UNIQUE'
          throw new SqliteError(SQLITE_CONSTRAINT, `${kindStr} constraint failed: ${tbl.name}.${c0.cols.join(', ')}`)
        }

        tbl.rows.push(candidate)
        this.lastInsertRowid = candidate._rowid
        changeCount++
        if (stmt.returning) returnedRows.push(candidate)
      }
    } catch (err) {
      tbl.rows = origRows
      tbl.nextRowid = origNextRowid
      throw err
    }

    this.changes = changeCount
    this.totalChanges += changeCount
    if (stmt.returning) {
      return this.projectReturning(tbl, stmt.alias || tbl.name, stmt.returning, returnedRows, bindings)
    }
    return { columns: [], rows: [] }
  }

  // --- UPDATE Execution ---

  execUpdate(stmt, bindings) {
    const tbl = this.store.tables.get(stmt.tableName.toLowerCase())
    if (!tbl) throw new SqliteError(SQLITE_ERROR, `no such table: ${stmt.tableName}`)
    const alias = stmt.alias || tbl.name

    let targetIndices = []
    for (let i = 0; i < tbl.rows.length; i++) {
      const ctx = makeSingleTableCtx(tbl, alias, tbl.rows[i])
      if (!stmt.where || isTruthy(this.evalExpr(stmt.where, ctx, bindings))) {
        targetIndices.push(i)
      }
    }

    if (stmt.orderBy && targetIndices.length > 1) {
      const keyed = targetIndices.map(i => {
        const ctx = makeSingleTableCtx(tbl, alias, tbl.rows[i])
        return { i, keys: stmt.orderBy.map(o => this.evalExpr(o.expr, ctx, bindings)) }
      })
      keyed.sort((a, b) => compareOrderKeys(a.keys, b.keys, stmt.orderBy))
      targetIndices = keyed.map(k => k.i)
    }
    if (stmt.limit) {
      const lim = Number(valueToInt64(this.evalExpr(stmt.limit.count, null, bindings)))
      const off = stmt.limit.offset ? Math.max(0, Number(valueToInt64(this.evalExpr(stmt.limit.offset, null, bindings)))) : 0
      targetIndices = lim < 0 ? targetIndices.slice(off) : targetIndices.slice(off, off + lim)
    }

    const origRows = tbl.rows.map(r => ({ _rowid: r._rowid, vals: r.vals.map(cloneSqlValue) }))
    let changeCount = 0
    const returnedRows = []
    const removedRows = new Set()

    try {
      for (const rowIdx of targetIndices) {
        const row = tbl.rows[rowIdx]
        if (removedRows.has(row)) continue
        const ctx = makeSingleTableCtx(tbl, alias, row)
        const newVals = row.vals.map(cloneSqlValue)
        for (const s of stmt.sets) {
          if (s.cols) {
            const rv = this.evalExpr(s.expr, ctx, bindings)
            const arr = Array.isArray(rv) ? rv : [rv]
            for (let k = 0; k < s.cols.length; k++) {
              const ci = tbl.colIndex.get(s.cols[k].toLowerCase())
              if (ci === undefined) throw new SqliteError(SQLITE_ERROR, `no such column: ${s.cols[k]}`)
              newVals[ci] = applyAffinity(cloneSqlValue(arr[k] ?? null), tbl.columns[ci].affinity)
            }
          } else {
            const ci = tbl.colIndex.get(s.col.toLowerCase())
            if (ci === undefined) throw new SqliteError(SQLITE_ERROR, `no such column: ${s.col}`)
            newVals[ci] = applyAffinity(cloneSqlValue(this.evalExpr(s.expr, ctx, bindings)), tbl.columns[ci].affinity)
          }
        }
        const nullCol = this.checkNotNull(tbl, newVals)
        if (nullCol !== null) {
          if (stmt.conflictAction === 'IGNORE') continue
          throw new SqliteError(SQLITE_CONSTRAINT, `NOT NULL constraint failed: ${tbl.name}.${nullCol}`)
        }
        const newRowid = tbl.rowidAliasIdx >= 0 ? valueToInt64(newVals[tbl.rowidAliasIdx]) : row._rowid
        const candidate = { _rowid: newRowid, vals: newVals }
        const conflicts = this.findConflicts(tbl, candidate, row).filter(c => !removedRows.has(tbl.rows[c.rowIdx]))
        if (conflicts.length > 0) {
          if (stmt.conflictAction === 'IGNORE') continue
          if (stmt.conflictAction === 'REPLACE') {
            for (const c of conflicts) removedRows.add(tbl.rows[c.rowIdx])
          } else {
            throw new SqliteError(SQLITE_CONSTRAINT, `UNIQUE constraint failed: ${tbl.name}.${conflicts[0].cols.join(', ')}`)
          }
        }
        row._rowid = newRowid
        row.vals = newVals
        changeCount++
        if (stmt.returning) returnedRows.push(row)
      }
      if (removedRows.size > 0) {
        tbl.rows = tbl.rows.filter(r => !removedRows.has(r))
      }
    } catch (err) {
      tbl.rows = origRows
      throw err
    }

    this.changes = changeCount
    this.totalChanges += changeCount
    if (stmt.returning) {
      return this.projectReturning(tbl, alias, stmt.returning, returnedRows, bindings)
    }
    return { columns: [], rows: [] }
  }

  // --- DELETE Execution ---

  execDelete(stmt, bindings) {
    const tbl = this.store.tables.get(stmt.tableName.toLowerCase())
    if (!tbl) throw new SqliteError(SQLITE_ERROR, `no such table: ${stmt.tableName}`)
    const alias = stmt.alias || tbl.name

    let targetIndices = []
    for (let i = 0; i < tbl.rows.length; i++) {
      const ctx = makeSingleTableCtx(tbl, alias, tbl.rows[i])
      if (!stmt.where || isTruthy(this.evalExpr(stmt.where, ctx, bindings))) {
        targetIndices.push(i)
      }
    }

    if (stmt.orderBy && targetIndices.length > 1) {
      const keyed = targetIndices.map(i => {
        const ctx = makeSingleTableCtx(tbl, alias, tbl.rows[i])
        return { i, keys: stmt.orderBy.map(o => this.evalExpr(o.expr, ctx, bindings)) }
      })
      keyed.sort((a, b) => compareOrderKeys(a.keys, b.keys, stmt.orderBy))
      targetIndices = keyed.map(k => k.i)
    }
    if (stmt.limit) {
      const lim = Number(valueToInt64(this.evalExpr(stmt.limit.count, null, bindings)))
      const off = stmt.limit.offset ? Math.max(0, Number(valueToInt64(this.evalExpr(stmt.limit.offset, null, bindings)))) : 0
      targetIndices = lim < 0 ? targetIndices.slice(off) : targetIndices.slice(off, off + lim)
    }

    const delSet = new Set(targetIndices)
    const deletedRows = stmt.returning ? targetIndices.map(i => tbl.rows[i]) : null
    if (delSet.size > 0) {
      tbl.rows = tbl.rows.filter((_, i) => !delSet.has(i))
    }

    this.changes = delSet.size
    this.totalChanges += delSet.size
    if (stmt.returning) {
      return this.projectReturning(tbl, alias, stmt.returning, deletedRows, bindings)
    }
    return { columns: [], rows: [] }
  }

  projectReturning(tbl, alias, items, rows, bindings) {
    const columns = this.expandColumnNames(items, [{ alias, columns: tbl.columns.map(c => c.name) }])
    const out = rows.map(row => {
      const ctx = makeSingleTableCtx(tbl, alias, row)
      const projected = []
      for (const it of items) {
        if (it.star) {
          projected.push(...row.vals.map(cloneSqlValue))
        } else {
          projected.push(cloneSqlValue(this.evalExpr(it.expr, ctx, bindings)))
        }
      }
      return projected
    })
    return { columns, rows: out }
  }

  // --- SELECT / VALUES / COMPOUND Execution ---

  execValues(stmt, bindings) {
    const rows = stmt.rows.map(r => r.map(e => cloneSqlValue(this.evalExpr(e, null, bindings))))
    const colCount = rows[0]?.length ?? 0
    const columns = Array.from({ length: colCount }, (_, i) => `column${i + 1}`)
    return { columns, rows }
  }

  execCompoundSelect(stmt, bindings, outerCtes = null) {
    const ctes = new Map(outerCtes || [])
    if (stmt.ctes) {
      for (const cte of stmt.ctes) {
        const res = this.executeAst(cte.query, bindings, ctes)
        const cols = cte.cols || res.columns
        ctes.set(cte.name.toLowerCase(), { name: cte.name, columns: cols, rows: res.rows })
      }
    }

    const leftRes = this.executeAst(stmt.left, bindings, ctes)
    let columns = leftRes.columns
    let rows = leftRes.rows

    for (const comp of stmt.compounds) {
      const rightRes = this.executeAst(comp.right, bindings, ctes)
      if (rightRes.columns.length !== columns.length) {
        throw new SqliteError(SQLITE_ERROR, 'SELECTs to the left and right of compound operator do not have the same number of result columns')
      }
      if (comp.op === 'UNION ALL') {
        rows = rows.concat(rightRes.rows)
      } else if (comp.op === 'UNION') {
        const seen = new Set()
        const out = []
        for (const r of rows.concat(rightRes.rows)) {
          const k = sqlTupleKey(r)
          if (!seen.has(k)) { seen.add(k); out.push(r) }
        }
        rows = out
      } else if (comp.op === 'INTERSECT') {
        const rightKeys = new Set(rightRes.rows.map(sqlTupleKey))
        const seen = new Set()
        const out = []
        for (const r of rows) {
          const k = sqlTupleKey(r)
          if (rightKeys.has(k) && !seen.has(k)) { seen.add(k); out.push(r) }
        }
        rows = out
      } else if (comp.op === 'EXCEPT') {
        const rightKeys = new Set(rightRes.rows.map(sqlTupleKey))
        const seen = new Set()
        const out = []
        for (const r of rows) {
          const k = sqlTupleKey(r)
          if (!rightKeys.has(k) && !seen.has(k)) { seen.add(k); out.push(r) }
        }
        rows = out
      }
    }

    if (stmt.orderBy && rows.length > 1) {
      const colMap = new Map(columns.map((c, i) => [c.toLowerCase(), i]))
      const keyed = rows.map(r => {
        const keys = stmt.orderBy.map(o => {
          if (o.expr.type === 'LIT' && typeof o.expr.value === 'bigint') {
            const idx = Number(o.expr.value) - 1
            if (idx >= 0 && idx < r.length) return r[idx]
          }
          if (o.expr.type === 'COL' && !o.expr.table) {
            const idx = colMap.get(o.expr.name.toLowerCase())
            if (idx !== undefined) return r[idx]
          }
          const ctx = {
            sources: [{ alias: '', lowerAlias: '', colIndex: colMap, row: { _rowid: 0n, vals: r } }],
          }
          return this.evalExpr(o.expr, ctx, bindings)
        })
        return { r, keys }
      })
      keyed.sort((a, b) => compareOrderKeys(a.keys, b.keys, stmt.orderBy))
      rows = keyed.map(k => k.r)
    }

    if (stmt.limit) {
      rows = this.applyLimit(rows, stmt.limit, bindings)
    }

    return { columns, rows }
  }

  resolveTableSource(src, bindings, ctes) {
    if (src.kind === 'SUBQUERY') {
      const res = this.executeAst(src.subquery, bindings, ctes)
      const alias = src.alias || ''
      const colIndex = new Map()
      res.columns.forEach((c, i) => {
        const l = c.toLowerCase()
        if (!colIndex.has(l)) colIndex.set(l, i)
      })
      return {
        alias,
        lowerAlias: alias.toLowerCase(),
        columns: res.columns,
        colIndex,
        rows: res.rows.map((vals, i) => ({ _rowid: BigInt(i + 1), vals })),
      }
    }

    const lower = src.name.toLowerCase()
    const alias = src.alias || src.name

    if (lower === 'sqlite_master' || lower === 'sqlite_schema') {
      const columns = ['type', 'name', 'tbl_name', 'rootpage', 'sql']
      const colIndex = new Map(columns.map((c, i) => [c, i]))
      const rows = []
      let rid = 1n
      for (const tbl of this.store.tables.values()) {
        rows.push({ _rowid: rid++, vals: ['table', tbl.name, tbl.name, rid, tbl.sql] })
      }
      for (const idx of this.store.indexes.values()) {
        rows.push({ _rowid: rid++, vals: ['index', idx.name, idx.tableName, rid, idx.sql] })
      }
      for (const vw of this.store.views.values()) {
        rows.push({ _rowid: rid++, vals: ['view', vw.name, vw.name, 0n, vw.sql] })
      }
      return { alias, lowerAlias: alias.toLowerCase(), columns, colIndex, rows }
    }

    if (ctes && ctes.has(lower)) {
      const cte = ctes.get(lower)
      const colIndex = new Map()
      cte.columns.forEach((c, i) => {
        const l = c.toLowerCase()
        if (!colIndex.has(l)) colIndex.set(l, i)
      })
      return {
        alias,
        lowerAlias: alias.toLowerCase(),
        columns: cte.columns,
        colIndex,
        rows: cte.rows.map((vals, i) => ({ _rowid: BigInt(i + 1), vals })),
      }
    }

    if (this.store.views.has(lower)) {
      const vw = this.store.views.get(lower)
      const res = this.executeAst(vw.select, bindings, ctes)
      const colIndex = new Map()
      res.columns.forEach((c, i) => {
        const l = c.toLowerCase()
        if (!colIndex.has(l)) colIndex.set(l, i)
      })
      return {
        alias,
        lowerAlias: alias.toLowerCase(),
        columns: res.columns,
        colIndex,
        rows: res.rows.map((vals, i) => ({ _rowid: BigInt(i + 1), vals })),
      }
    }

    const tbl = this.store.tables.get(lower)
    if (!tbl) throw new SqliteError(SQLITE_ERROR, `no such table: ${src.name}`)
    return {
      alias,
      lowerAlias: alias.toLowerCase(),
      columns: tbl.columns.map(c => c.name),
      colIndex: tbl.colIndex,
      rows: tbl.rows,
    }
  }

  execSelect(stmt, bindings, ctes = null, outerCtx = null) {
    let sourceMetas = []
    let joinedRows = [] // Array<Array<Row>>

    if (!stmt.from) {
      joinedRows = [[]]
    } else {
      const baseSrc = this.resolveTableSource(stmt.from.base, bindings, ctes)
      sourceMetas.push(baseSrc)
      joinedRows = baseSrc.rows.map(r => [r])

      for (const join of stmt.from.joins) {
        const rightSrc = this.resolveTableSource(join.right, bindings, ctes)
        const rightNullRow = { _rowid: null, vals: new Array(rightSrc.columns.length).fill(null) }
        const leftNullRows = sourceMetas.map(m => ({ _rowid: null, vals: new Array(m.columns.length).fill(null) }))
        const prevMetas = sourceMetas
        sourceMetas = [...sourceMetas, rightSrc]

        // Build USING or NATURAL join predicate
        let usingCols = join.using
        if (join.joinType === 'NATURAL_INNER' || join.joinType === 'NATURAL_LEFT') {
          const leftCols = new Set()
          for (const m of prevMetas) for (const c of m.columns) leftCols.add(c.toLowerCase())
          usingCols = rightSrc.columns.filter(c => leftCols.has(c.toLowerCase()))
        }

        const nextRows = []
        const rightMatched = join.joinType === 'RIGHT' ? new Uint8Array(rightSrc.rows.length) : null

        for (const leftTuple of joinedRows) {
          let matched = false
          for (let ri = 0; ri < rightSrc.rows.length; ri++) {
            const rightRow = rightSrc.rows[ri]
            const tuple = [...leftTuple, rightRow]
            let ok = true
            if (usingCols && usingCols.length > 0) {
              for (const uc of usingCols) {
                const ucl = uc.toLowerCase()
                const rIdx = rightSrc.colIndex.get(ucl)
                let lVal = null
                for (let mi = prevMetas.length - 1; mi >= 0; mi--) {
                  const li = prevMetas[mi].colIndex.get(ucl)
                  if (li !== undefined) { lVal = leftTuple[mi].vals[li]; break }
                }
                const rVal = rIdx !== undefined ? rightRow.vals[rIdx] : null
                if (lVal === null || rVal === null || compareSqlValues(lVal, rVal) !== 0) {
                  ok = false
                  break
                }
              }
            } else if (join.on) {
              const ctx = makeJoinedCtx(sourceMetas, tuple, outerCtx)
              ok = isTruthy(this.evalExpr(join.on, ctx, bindings, ctes))
            }
            if (ok) {
              matched = true
              if (rightMatched) rightMatched[ri] = 1
              nextRows.push(tuple)
            }
          }
          if (!matched && (join.joinType === 'LEFT' || join.joinType === 'NATURAL_LEFT')) {
            nextRows.push([...leftTuple, rightNullRow])
          }
        }

        if (join.joinType === 'RIGHT') {
          for (let ri = 0; ri < rightSrc.rows.length; ri++) {
            if (!rightMatched[ri]) nextRows.push([...leftNullRows, rightSrc.rows[ri]])
          }
        }
        joinedRows = nextRows
      }
    }

    // Filter with WHERE
    let filtered = joinedRows
    if (stmt.where) {
      filtered = []
      for (const tuple of joinedRows) {
        const ctx = makeJoinedCtx(sourceMetas, tuple, outerCtx)
        if (isTruthy(this.evalExpr(stmt.where, ctx, bindings, ctes))) {
          filtered.push(tuple)
        }
      }
    }

    // Build result column names
    const columns = this.expandColumnNames(stmt.items, sourceMetas)

    // Detect aggregate query
    const hasAgg = stmt.groupBy !== null ||
      (stmt.having !== null && exprHasAggregate(stmt.having)) ||
      stmt.items.some(it => !it.star && exprHasAggregate(it.expr)) ||
      (stmt.orderBy !== null && stmt.orderBy.some(o => exprHasAggregate(o.expr)))

    let projectedEntries = [] // { row: SqlValue[], ctx, groupRows? }

    if (hasAgg) {
      let groups = []
      if (stmt.groupBy) {
        const groupMap = new Map()
        for (const tuple of filtered) {
          const ctx = makeJoinedCtx(sourceMetas, tuple, outerCtx)
          const gVals = stmt.groupBy.map(e => this.evalExpr(e, ctx, bindings, ctes))
          const key = sqlTupleKey(gVals)
          let grp = groupMap.get(key)
          if (!grp) {
            grp = []
            groupMap.set(key, grp)
            groups.push(grp)
          }
          grp.push(tuple)
        }
      } else {
        // Ungrouped aggregate ALWAYS yields 1 group (even on 0 rows!)
        groups = [filtered]
      }

      for (const grp of groups) {
        const repTuple = grp[0] || sourceMetas.map(m => ({ _rowid: null, vals: new Array(m.columns.length).fill(null) }))
        const ctx = makeJoinedCtx(sourceMetas, repTuple, outerCtx)
        ctx.groupRows = grp
        ctx.sourceMetas = sourceMetas
        if (stmt.having && !isTruthy(this.evalExpr(stmt.having, ctx, bindings, ctes))) {
          continue
        }
        const row = this.projectSelectItems(stmt.items, sourceMetas, repTuple, ctx, bindings, ctes)
        projectedEntries.push({ row, ctx })
      }
    } else {
      for (const tuple of filtered) {
        const ctx = makeJoinedCtx(sourceMetas, tuple, outerCtx)
        const row = this.projectSelectItems(stmt.items, sourceMetas, tuple, ctx, bindings, ctes)
        projectedEntries.push({ row, ctx })
      }
    }

    // DISTINCT before ORDER BY / LIMIT (or preserve sort keys)
    if (stmt.distinct) {
      const seen = new Set()
      projectedEntries = projectedEntries.filter(entry => {
        const k = sqlTupleKey(entry.row)
        if (seen.has(k)) return false
        seen.add(k)
        return true
      })
    }

    // ORDER BY
    if (stmt.orderBy && projectedEntries.length > 1) {
      const aliasMap = new Map()
      for (let i = 0; i < columns.length; i++) {
        const l = columns[i].toLowerCase()
        if (!aliasMap.has(l)) aliasMap.set(l, i)
      }
      const keyed = projectedEntries.map(entry => {
        const keys = stmt.orderBy.map(o => {
          if (o.expr.type === 'LIT' && typeof o.expr.value === 'bigint') {
            const idx = Number(o.expr.value) - 1
            if (idx >= 0 && idx < entry.row.length) return entry.row[idx]
          }
          // Check result column alias if unqualified COL doesn't match source or matches explicit alias
          if (o.expr.type === 'COL' && !o.expr.table) {
            const lower = o.expr.name.toLowerCase()
            // Explicit SELECT alias takes precedence if present
            const explicitAliasIdx = stmt.items.findIndex(it => !it.star && it.alias && it.alias.toLowerCase() === lower)
            if (explicitAliasIdx >= 0) return entry.row[explicitAliasIdx]
            // Otherwise try source columns first, then output column names
            const fromSrc = tryResolveColumn(entry.ctx, null, o.expr.name)
            if (fromSrc.found) return fromSrc.value
            const outIdx = aliasMap.get(lower)
            if (outIdx !== undefined) return entry.row[outIdx]
          }
          return this.evalExpr(o.expr, entry.ctx, bindings, ctes)
        })
        return { row: entry.row, keys }
      })
      keyed.sort((a, b) => compareOrderKeys(a.keys, b.keys, stmt.orderBy))
      projectedEntries = keyed.map(k => ({ row: k.row }))
    }

    let rows = projectedEntries.map(e => e.row)

    // LIMIT / OFFSET
    if (stmt.limit) {
      rows = this.applyLimit(rows, stmt.limit, bindings)
    }

    return { columns, rows }
  }

  projectSelectItems(items, sourceMetas, tuple, ctx, bindings, ctes) {
    const out = []
    for (const it of items) {
      if (it.star) {
        if (it.table) {
          const target = it.table.toLowerCase()
          for (let i = 0; i < sourceMetas.length; i++) {
            if (sourceMetas[i].lowerAlias === target) {
              out.push(...tuple[i].vals.map(cloneSqlValue))
              break
            }
          }
        } else {
          for (let i = 0; i < sourceMetas.length; i++) {
            out.push(...tuple[i].vals.map(cloneSqlValue))
          }
        }
      } else {
        out.push(cloneSqlValue(this.evalExpr(it.expr, ctx, bindings, ctes)))
      }
    }
    return out
  }

  applyLimit(rows, limit, bindings) {
    const countVal = this.evalExpr(limit.count, null, bindings)
    const count = countVal === null ? -1 : Number(valueToInt64(countVal))
    let offset = 0
    if (limit.offset) {
      const offVal = this.evalExpr(limit.offset, null, bindings)
      offset = offVal === null ? 0 : Math.max(0, Number(valueToInt64(offVal)))
    }
    if (count < 0) return offset > 0 ? rows.slice(offset) : rows
    return rows.slice(offset, offset + count)
  }

  // --- Expression Evaluation ---

  evalExpr(expr, ctx, bindings, ctes = null) {
    if (!expr) return null
    switch (expr.type) {
      case 'LIT':
        return expr.value instanceof Uint8Array ? expr.value.slice() : expr.value

      case 'SPECIAL':
        return formatUtcDate(new Date(), expr.name)

      case 'PARAM':
        return bindings.has(expr.index) ? cloneSqlValue(bindings.get(expr.index)) : null

      case 'COL': {
        const res = tryResolveColumn(ctx, expr.table, expr.name)
        if (res.found) return res.value
        if (expr.quoted === '"' && !expr.table) return expr.name
        throw new SqliteError(SQLITE_ERROR, `no such column: ${expr.table ? expr.table + '.' : ''}${expr.name}`)
      }

      case 'COLLATE':
        return this.evalExpr(expr.expr, ctx, bindings, ctes)

      case 'ROW_VALUE':
        return expr.items.map(it => this.evalExpr(it, ctx, bindings, ctes))

      case 'SUBQUERY': {
        const res = this.executeAst(expr.subquery, bindings, ctes)
        if (res.rows.length === 0) return null
        return res.rows[0][0] ?? null
      }

      case 'EXISTS': {
        const res = this.executeAst(expr.subquery, bindings, ctes)
        return res.rows.length > 0 ? 1n : 0n
      }

      case 'IS_NULL': {
        const v = this.evalExpr(expr.expr, ctx, bindings, ctes)
        const isNull = v === null || v === undefined
        return (expr.not ? !isNull : isNull) ? 1n : 0n
      }

      case 'UNARY': {
        const v = this.evalExpr(expr.expr, ctx, bindings, ctes)
        if (v === null) return null
        if (expr.op === 'NOT') return isTruthy(v) ? 0n : 1n
        if (expr.op === '+') return v
        if (expr.op === '-') {
          const num = valueToNumeric(v)
          return typeof num === 'bigint' ? -num : -num
        }
        if (expr.op === '~') return ~valueToInt64(v)
        return null
      }

      case 'BIN':
        return this.evalBinary(expr, ctx, bindings, ctes)

      case 'BETWEEN': {
        const v = this.evalExpr(expr.expr, ctx, bindings, ctes)
        const lo = this.evalExpr(expr.low, ctx, bindings, ctes)
        const hi = this.evalExpr(expr.high, ctx, bindings, ctes)
        const geLo = v === null || lo === null ? null : compareSqlValues(v, lo) >= 0
        const leHi = v === null || hi === null ? null : compareSqlValues(v, hi) <= 0
        let inRange
        if (geLo === false || leHi === false) inRange = false
        else if (geLo === true && leHi === true) inRange = true
        else inRange = null
        if (inRange === null) return null
        return (expr.not ? !inRange : inRange) ? 1n : 0n
      }

      case 'LIKE': {
        const v = this.evalExpr(expr.expr, ctx, bindings, ctes)
        const pat = this.evalExpr(expr.pattern, ctx, bindings, ctes)
        let esc = null
        if (expr.escape) {
          const ev = this.evalExpr(expr.escape, ctx, bindings, ctes)
          if (ev === null) return null
          const es = valueToString(ev)
          if (es.length !== 1) throw new SqliteError(SQLITE_ERROR, 'ESCAPE expression must be a single character')
          esc = es
        }
        if (v === null || pat === null) return null
        const matched = matchLike(valueToString(v), valueToString(pat), esc)
        return (expr.not ? !matched : matched) ? 1n : 0n
      }

      case 'GLOB': {
        const v = this.evalExpr(expr.expr, ctx, bindings, ctes)
        const pat = this.evalExpr(expr.pattern, ctx, bindings, ctes)
        if (v === null || pat === null) return null
        const matched = matchGlob(valueToString(v), valueToString(pat))
        return (expr.not ? !matched : matched) ? 1n : 0n
      }

      case 'IN_LIST': {
        if (expr.list.length === 0) return expr.not ? 1n : 0n
        const v = this.evalExpr(expr.expr, ctx, bindings, ctes)
        if (v === null) return null
        let sawNull = false
        for (const item of expr.list) {
          const iv = this.evalExpr(item, ctx, bindings, ctes)
          if (iv === null) { sawNull = true; continue }
          if (compareSqlValues(v, iv) === 0) return expr.not ? 0n : 1n
        }
        if (sawNull) return null
        return expr.not ? 1n : 0n
      }

      case 'IN_SUBQUERY': {
        const res = this.executeAst(expr.subquery, bindings, ctes)
        if (res.rows.length === 0) return expr.not ? 1n : 0n
        const v = this.evalExpr(expr.expr, ctx, bindings, ctes)
        if (v === null) return null
        let sawNull = false
        for (const r of res.rows) {
          const iv = r[0] ?? null
          if (iv === null) { sawNull = true; continue }
          if (compareSqlValues(v, iv) === 0) return expr.not ? 0n : 1n
        }
        if (sawNull) return null
        return expr.not ? 1n : 0n
      }

      case 'CASE': {
        if (expr.base) {
          const baseVal = this.evalExpr(expr.base, ctx, bindings, ctes)
          for (const w of expr.whens) {
            const wv = this.evalExpr(w.cond, ctx, bindings, ctes)
            if (baseVal !== null && wv !== null && compareSqlValues(baseVal, wv) === 0) {
              return this.evalExpr(w.result, ctx, bindings, ctes)
            }
          }
        } else {
          for (const w of expr.whens) {
            if (isTruthy(this.evalExpr(w.cond, ctx, bindings, ctes))) {
              return this.evalExpr(w.result, ctx, bindings, ctes)
            }
          }
        }
        return expr.elseExpr ? this.evalExpr(expr.elseExpr, ctx, bindings, ctes) : null
      }

      case 'CAST': {
        const v = this.evalExpr(expr.expr, ctx, bindings, ctes)
        if (v === null) return null
        const aff = determineAffinity(expr.targetType)
        if (aff === 'INTEGER') return valueToInt64(v)
        if (aff === 'REAL') return valueToDouble(v)
        if (aff === 'TEXT') return valueToString(v)
        if (aff === 'BLOB') return v instanceof Uint8Array ? v.slice() : encoder.encode(valueToString(v))
        return valueToNumeric(v)
      }

      case 'CALL': {
        if (isAggregateCall(expr)) {
          return this.evalAggregate(expr, ctx, bindings, ctes)
        }
        const args = expr.args.map(a => this.evalExpr(a, ctx, bindings, ctes))
        return evalScalarFunction(expr.name, args, this)
      }

      default:
        throw new SqliteError(SQLITE_ERROR, `unsupported expression type: ${expr.type}`)
    }
  }

  evalBinary(expr, ctx, bindings, ctes) {
    const op = expr.op

    // Three-valued logical AND / OR
    if (op === 'AND') {
      const lv = this.evalExpr(expr.left, ctx, bindings, ctes)
      if (lv !== null && !isTruthy(lv)) return 0n
      const rv = this.evalExpr(expr.right, ctx, bindings, ctes)
      if (rv !== null && !isTruthy(rv)) return 0n
      if (lv === null || rv === null) return null
      return 1n
    }
    if (op === 'OR') {
      const lv = this.evalExpr(expr.left, ctx, bindings, ctes)
      if (lv !== null && isTruthy(lv)) return 1n
      const rv = this.evalExpr(expr.right, ctx, bindings, ctes)
      if (rv !== null && isTruthy(rv)) return 1n
      if (lv === null || rv === null) return null
      return 0n
    }

    const lv = this.evalExpr(expr.left, ctx, bindings, ctes)
    const rv = this.evalExpr(expr.right, ctx, bindings, ctes)

    const nocase = (expr.left.type === 'COLLATE' && expr.left.collation === 'NOCASE') ||
      (expr.right.type === 'COLLATE' && expr.right.collation === 'NOCASE')

    // NULL-safe IS / IS NOT
    if (op === 'IS' || op === 'IS NOT') {
      let eq
      if (lv === null && rv === null) eq = true
      else if (lv === null || rv === null) eq = false
      else eq = compareSqlValues(lv, rv, nocase) === 0
      return (op === 'IS' ? eq : !eq) ? 1n : 0n
    }

    // All remaining binary operators propagate NULL
    if (lv === null || rv === null) return null

    if (op === '||') {
      return valueToString(lv) + valueToString(rv)
    }

    if (op === '=' || op === '!=' || op === '<' || op === '<=' || op === '>' || op === '>=') {
      const cmp = compareSqlValues(lv, rv, nocase)
      if (op === '=') return cmp === 0 ? 1n : 0n
      if (op === '!=') return cmp !== 0 ? 1n : 0n
      if (op === '<') return cmp < 0 ? 1n : 0n
      if (op === '<=') return cmp <= 0 ? 1n : 0n
      if (op === '>') return cmp > 0 ? 1n : 0n
      return cmp >= 0 ? 1n : 0n
    }

    // Bitwise operators always coerce to int64
    if (op === '&' || op === '|' || op === '<<' || op === '>>') {
      const a = valueToInt64(lv), b = valueToInt64(rv)
      if (op === '&') return a & b
      if (op === '|') return a | b
      if (op === '<<') return BigInt.asIntN(64, a << (b & 63n))
      return BigInt.asIntN(64, a >> (b & 63n))
    }

    // Arithmetic
    const ln = valueToNumeric(lv)
    const rn = valueToNumeric(rv)
    if (typeof ln === 'bigint' && typeof rn === 'bigint') {
      if (op === '+') return clampInt64(ln + rn)
      if (op === '-') return clampInt64(ln - rn)
      if (op === '*') return clampInt64(ln * rn)
      if (op === '/') return rn === 0n ? null : ln / rn
      if (op === '%') return rn === 0n ? null : ln % rn
    }
    const lf = Number(ln), rf = Number(rn)
    if (op === '+') return lf + rf
    if (op === '-') return lf - rf
    if (op === '*') return lf * rf
    if (op === '/') return rf === 0 ? null : lf / rf
    if (op === '%') return rf === 0 ? null : lf % rf
    return null
  }

  evalAggregate(expr, ctx, bindings, ctes) {
    const groupRows = ctx?.groupRows ?? []
    const sourceMetas = ctx?.sourceMetas ?? []
    const name = expr.name

    const evalGroupVals = () => {
      const vals = []
      const seen = expr.distinct ? new Set() : null
      for (const tuple of groupRows) {
        const rctx = makeJoinedCtx(sourceMetas, tuple, ctx?.outerCtx ?? null)
        if (expr.filter && !isTruthy(this.evalExpr(expr.filter, rctx, bindings, ctes))) continue
        if (expr.star) {
          vals.push(1n)
          continue
        }
        const v = this.evalExpr(expr.args[0], rctx, bindings, ctes)
        if (v === null) continue
        if (seen) {
          const k = sqlKeyString(v)
          if (seen.has(k)) continue
          seen.add(k)
        }
        vals.push(v)
      }
      return vals
    }

    if (name === 'COUNT') {
      if (expr.star) {
        if (!expr.filter) return BigInt(groupRows.length)
        let n = 0n
        for (const tuple of groupRows) {
          const rctx = makeJoinedCtx(sourceMetas, tuple, ctx?.outerCtx ?? null)
          if (isTruthy(this.evalExpr(expr.filter, rctx, bindings, ctes))) n++
        }
        return n
      }
      return BigInt(evalGroupVals().length)
    }

    if (name === 'SUM' || name === 'TOTAL') {
      const vals = evalGroupVals()
      if (vals.length === 0) return name === 'TOTAL' ? 0.0 : null
      let allInt = name === 'SUM'
      let sumInt = 0n
      let sumFloat = 0.0
      for (const v of vals) {
        const num = valueToNumeric(v)
        if (allInt && typeof num === 'bigint') {
          sumInt += num
        } else {
          if (allInt) { allInt = false; sumFloat = Number(sumInt) }
          sumFloat += Number(num)
        }
      }
      return allInt ? sumInt : sumFloat
    }

    if (name === 'AVG') {
      const vals = evalGroupVals()
      if (vals.length === 0) return null
      let sum = 0.0
      for (const v of vals) sum += valueToDouble(v)
      return sum / vals.length
    }

    if (name === 'MIN') {
      const vals = evalGroupVals()
      if (vals.length === 0) return null
      let best = vals[0]
      for (let i = 1; i < vals.length; i++) {
        if (compareSqlValues(vals[i], best) < 0) best = vals[i]
      }
      return best
    }

    if (name === 'MAX') {
      const vals = evalGroupVals()
      if (vals.length === 0) return null
      let best = vals[0]
      for (let i = 1; i < vals.length; i++) {
        if (compareSqlValues(vals[i], best) > 0) best = vals[i]
      }
      return best
    }

    if (name === 'GROUP_CONCAT') {
      const parts = []
      const seen = expr.distinct ? new Set() : null
      for (const tuple of groupRows) {
        const rctx = makeJoinedCtx(sourceMetas, tuple, ctx?.outerCtx ?? null)
        if (expr.filter && !isTruthy(this.evalExpr(expr.filter, rctx, bindings, ctes))) continue
        const v = this.evalExpr(expr.args[0], rctx, bindings, ctes)
        if (v === null) continue
        const sep = expr.args.length >= 2 ? valueToString(this.evalExpr(expr.args[1], rctx, bindings, ctes)) : ','
        const s = valueToString(v)
        if (seen) {
          if (seen.has(s)) continue
          seen.add(s)
        }
        parts.push({ s, sep: sep ?? ',' })
      }
      if (parts.length === 0) return null
      let out = parts[0].s
      for (let i = 1; i < parts.length; i++) out += parts[i].sep + parts[i].s
      return out
    }

    throw new SqliteError(SQLITE_ERROR, `unsupported aggregate function: ${name}`)
  }
}

// ============================================================================
// 7. Row Context & Column Resolution Helpers
// ============================================================================

function makeSingleTableCtx(tbl, alias, row) {
  return {
    sources: [{
      alias,
      lowerAlias: alias.toLowerCase(),
      tableLower: tbl.lower,
      colIndex: tbl.colIndex,
      row,
    }],
    outerCtx: null,
  }
}

function makeUpsertCtx(tbl, alias, existingRow, excludedRow) {
  return {
    sources: [
      {
        alias,
        lowerAlias: alias.toLowerCase(),
        tableLower: tbl.lower,
        colIndex: tbl.colIndex,
        row: existingRow,
      },
      {
        alias: 'excluded',
        lowerAlias: 'excluded',
        tableLower: 'excluded',
        colIndex: tbl.colIndex,
        row: excludedRow,
        qualifiedOnly: true,
      },
    ],
    outerCtx: null,
  }
}

function makeJoinedCtx(sourceMetas, tuple, outerCtx = null) {
  const sources = []
  for (let i = 0; i < sourceMetas.length; i++) {
    const m = sourceMetas[i]
    sources.push({
      alias: m.alias,
      lowerAlias: m.lowerAlias,
      tableLower: m.lowerAlias,
      colIndex: m.colIndex,
      row: tuple[i],
    })
  }
  return { sources, outerCtx }
}

function isRowidAliasName(lower) {
  return lower === 'rowid' || lower === '_rowid_' || lower === 'oid'
}

function tryResolveColumn(ctx, table, colName) {
  if (!ctx) return { found: false, value: null }
  const colLower = colName.toLowerCase()
  const tblLower = table ? table.toLowerCase() : null

  for (let cur = ctx; cur; cur = cur.outerCtx) {
    for (const s of cur.sources) {
      if (tblLower) {
        if (s.lowerAlias !== tblLower && s.tableLower !== tblLower) continue
        const idx = s.colIndex.get(colLower)
        if (idx !== undefined) return { found: true, value: s.row.vals[idx] }
        if (isRowidAliasName(colLower)) return { found: true, value: s.row._rowid }
      } else {
        if (s.qualifiedOnly) continue
        const idx = s.colIndex.get(colLower)
        if (idx !== undefined) return { found: true, value: s.row.vals[idx] }
      }
    }
    if (!tblLower && isRowidAliasName(colLower)) {
      for (const s of cur.sources) {
        if (!s.qualifiedOnly && s.row) return { found: true, value: s.row._rowid }
      }
    }
  }
  return { found: false, value: null }
}

function compareOrderKeys(aKeys, bKeys, orderBy) {
  for (let i = 0; i < orderBy.length; i++) {
    const av = aKeys[i], bv = bKeys[i]
    const desc = orderBy[i].desc
    const nullsFirst = orderBy[i].nullsFirst
    if (av === null && bv === null) continue
    if (av === null || bv === null) {
      const aNull = av === null
      if (nullsFirst === true) return aNull ? -1 : 1
      if (nullsFirst === false) return aNull ? 1 : -1
      // SQLite default: NULLs first in ASC, NULLs last in DESC
      return desc ? (aNull ? 1 : -1) : (aNull ? -1 : 1)
    }
    const cmp = compareSqlValues(av, bv)
    if (cmp !== 0) return desc ? -cmp : cmp
  }
  return 0
}

// ============================================================================
// 8. Prepared Statement Class
// ============================================================================

export class SqliteStatement {
  constructor(db, sql, parsed) {
    this.db = db
    this.sql = sql
    this.stmt = parsed.stmt
    this.endCharPos = parsed.endCharPos
    this.paramCount = parsed.paramCount
    this.namedParams = parsed.namedParams
    this.paramNames = parsed.paramNames
    this.bindings = new Map()
    this.columns = db.inferColumns(parsed.stmt)
    this.rows = null
    this.rowIdx = -1
    this.state = 'ready' // 'ready' | 'row' | 'done' | 'error'
    this.lastErr = SQLITE_OK
    this.finalized = false
    // Guest pointer caches (cleared on row advance / reset)
    this._colCache = new Map()
    this._colNamePtrs = new Map()
  }

  bind(index, value) {
    let idx = index
    if (typeof index === 'string') {
      idx = this.namedParams.get(index) ?? this.namedParams.get(':' + index) ?? 0
    }
    if (!Number.isInteger(idx) || idx < 1 || idx > this.paramCount) {
      throw new SqliteError(SQLITE_RANGE, 'column index out of range')
    }
    this.bindings.set(idx, normalizeJsValue(value))
  }

  bindAll(params) {
    if (Array.isArray(params)) {
      for (let i = 0; i < params.length; i++) this.bind(i + 1, params[i])
    } else if (params && typeof params === 'object') {
      for (const [k, v] of Object.entries(params)) this.bind(k, v)
    }
  }

  clearBindings() {
    this.bindings.clear()
  }

  reset() {
    const err = this.lastErr
    this.lastErr = SQLITE_OK
    this.state = 'ready'
    this.rows = null
    this.rowIdx = -1
    this._colCache.clear()
    return err
  }

  step() {
    if (this.finalized) throw new SqliteError(SQLITE_MISUSE, 'statement finalized')
    this._colCache.clear()

    if (this.state === 'ready') {
      try {
        const res = this.db.executeAst(this.stmt, this.bindings)
        this.columns = res.columns
        this.rows = res.rows
        this.db.clearError()
        if (this.rows.length > 0) {
          this.rowIdx = 0
          this.state = 'row'
          return SQLITE_ROW
        }
        this.state = 'done'
        return SQLITE_DONE
      } catch (err) {
        const code = err instanceof SqliteError ? err.code : SQLITE_ERROR
        const msg = err?.message || 'SQL logic error'
        this.db.setError(code, msg)
        this.lastErr = code
        this.state = 'error'
        return code
      }
    }

    if (this.state === 'row') {
      this.rowIdx++
      if (this.rowIdx < this.rows.length) {
        return SQLITE_ROW
      }
      this.state = 'done'
      return SQLITE_DONE
    }

    return SQLITE_DONE
  }

  currentRow() {
    if (this.state !== 'row' || !this.rows || this.rowIdx < 0 || this.rowIdx >= this.rows.length) return null
    return this.rows[this.rowIdx]
  }

  all() {
    const out = []
    this.reset()
    while (this.step() === SQLITE_ROW) {
      const row = this.currentRow()
      const obj = {}
      for (let i = 0; i < this.columns.length; i++) {
        const col = this.columns[i]
        if (col === '__proto__') Object.defineProperty(obj, col, { value: row[i], enumerable: true, writable: true, configurable: true })
        else obj[col] = row[i]
      }
      out.push(obj)
    }
    if (this.state === 'error') throw new SqliteError(this.lastErr, this.db.lastErrmsg)
    return out
  }

  finalize() {
    this.finalized = true
    this._colCache.clear()
    this._colNamePtrs.clear()
  }
}

// ============================================================================
// 9. Per-Guest State & ARM64 C ABI Helpers
// ============================================================================

function ensureSqliteState(g) {
  if (!g._sqlite) {
    g._sqlite = {
      pathStores: new Map(), // normalized path -> SqliteStore (persists across close/reopen on same guest)
      dbs: new Map(), // guest dbPtr -> { db, stmts: Set<stmtPtr>, errmsgCache: { msg, ptr } }
      stmts: new Map(), // guest stmtPtr -> { stmt, dbPtr }
      libversionPtr: 0,
      errstrPtrs: new Map(),
      emptyErrPtr: 0,
    }
  }
  return g._sqlite
}

export function cleanupSqlite(g) {
  if (!g?._sqlite) return
  for (const entry of g._sqlite.dbs.values()) entry.db.close()
  g._sqlite.dbs.clear()
  g._sqlite.stmts.clear()
  g._sqlite.pathStores.clear()
  g._sqlite.errstrPtrs.clear()
  g._sqlite = null
}

function i32Arg(g, regIdx) {
  return Number(BigInt.asIntN(32, g.reg(regIdx)))
}

function i64Arg(g, regIdx) {
  return BigInt.asIntN(64, g.reg(regIdx))
}

function retI32(g, val) {
  g.ret(BigInt.asUintN(64, BigInt(val | 0)))
}

function retI64(g, val) {
  g.ret(BigInt.asUintN(64, BigInt(val)))
}

function allocGuestCString(g, str) {
  const bytes = encoder.encode(str)
  const buf = new Uint8Array(bytes.length + 1)
  buf.set(bytes, 0)
  buf[bytes.length] = 0
  const ptr = g.alloc(buf.length)
  g.write(ptr, buf)
  return { ptr, byteLength: bytes.length }
}

function readGuestText(g, ptr, nBytes) {
  if (!ptr) return null
  if (nBytes < 0) return g.string(ptr)
  if (nBytes === 0) return ''
  const raw = g.read(ptr, nBytes)
  return decoder.decode(raw)
}

function readGuestSql(g, ptr, nByte) {
  if (!ptr) return { sql: '', rawBytes: new Uint8Array(0) }
  if (nByte < 0) {
    const sql = g.string(ptr)
    return { sql, rawBytes: encoder.encode(sql) }
  }
  if (nByte === 0) return { sql: '', rawBytes: new Uint8Array(0) }
  const raw = g.read(ptr, nByte)
  const nul = raw.indexOf(0)
  const slice = nul >= 0 ? raw.subarray(0, nul) : raw
  return { sql: decoder.decode(slice), rawBytes: slice }
}

function normalizeDbPath(filename, flags) {
  if (!filename || filename === ':memory:' || (flags & SQLITE_OPEN_MEMORY)) {
    return null // isolated in-memory database
  }
  let p = filename
  if (p.startsWith('file:')) {
    p = p.slice(5)
    const qIdx = p.indexOf('?')
    if (qIdx >= 0) {
      const query = p.slice(qIdx + 1)
      p = p.slice(0, qIdx)
      if (/(?:^|&)mode=memory(?:&|$)/.test(query)) return null
    }
    if (p.startsWith('//localhost/')) p = p.slice(11)
    else if (p.startsWith('///')) p = p.slice(2)
    try { p = decodeURIComponent(p) } catch {}
    if (!p || p === ':memory:') return null
  }
  // Normalize repeated slashes & trailing slash
  p = p.replace(/\/+/g, '/')
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1)
  return p
}

function openConnection(g, filename, ppDb, flags) {
  const state = ensureSqliteState(g)
  const normPath = normalizeDbPath(filename, flags)
  let store
  if (normPath === null) {
    store = new SqliteStore()
  } else {
    store = state.pathStores.get(normPath)
    if (!store) {
      store = new SqliteStore()
      state.pathStores.set(normPath, store)
    }
  }
  const db = new SqliteDatabase(store)
  const dbPtr = g.alloc(32)
  state.dbs.set(dbPtr, {
    db,
    stmts: new Set(),
    errmsgCache: { msg: null, ptr: 0 },
  })
  if (ppDb) g.put(ppDb, dbPtr)
  return SQLITE_OK
}

function prepareStatement(g, dbPtr, zSqlPtr, nByte, ppStmtPtr, pzTailPtr) {
  const state = ensureSqliteState(g)
  if (ppStmtPtr) g.put(ppStmtPtr, 0)
  const dbEntry = state.dbs.get(dbPtr)
  if (!dbEntry) return SQLITE_MISUSE

  const { sql } = readGuestSql(g, zSqlPtr, nByte)
  if (pzTailPtr) g.put(pzTailPtr, zSqlPtr ? zSqlPtr + encoder.encode(sql).length : 0)

  try {
    const tokens = tokenize(sql)
    const parser = new SqlParser(sql, tokens, 0)
    const parsed = parser.parseStatement()
    if (!parsed) {
      dbEntry.db.clearError()
      if (pzTailPtr && zSqlPtr) {
        g.put(pzTailPtr, zSqlPtr + encoder.encode(sql).length)
      }
      return SQLITE_OK
    }

    dbEntry.db.validateStmt(parsed.stmt)
    const stmt = new SqliteStatement(dbEntry.db, sql, parsed)
    const stmtPtr = g.alloc(32)
    state.stmts.set(stmtPtr, { stmt, dbPtr })
    dbEntry.stmts.add(stmtPtr)
    if (ppStmtPtr) g.put(ppStmtPtr, stmtPtr)
    if (pzTailPtr && zSqlPtr) {
      const tailByteOffset = encoder.encode(sql.slice(0, parsed.endCharPos)).length
      g.put(pzTailPtr, zSqlPtr + tailByteOffset)
    }
    dbEntry.db.clearError()
    return SQLITE_OK
  } catch (err) {
    const code = err instanceof SqliteError ? err.code : SQLITE_ERROR
    dbEntry.db.setError(code, err?.message || 'SQL logic error')
    return code
  }
}

function getColumnValue(state, stmtPtr, colIdx) {
  const entry = state.stmts.get(stmtPtr)
  if (!entry) return { found: false, val: null, stmt: null }
  const row = entry.stmt.currentRow()
  if (!row || colIdx < 0 || colIdx >= row.length) return { found: false, val: null, stmt: entry.stmt }
  return { found: true, val: row[colIdx], stmt: entry.stmt }
}

// ============================================================================
// 10. Exported Symbol Registry & Import Dispatcher
// ============================================================================

export const sqlite3Symbols = new Set([
  // Required 21 symbols (Axolotl-iOS & core SQLite3 C API)
  '_sqlite3_open_v2',
  '_sqlite3_close_v2',
  '_sqlite3_exec',
  '_sqlite3_prepare_v2',
  '_sqlite3_step',
  '_sqlite3_reset',
  '_sqlite3_finalize',
  '_sqlite3_clear_bindings',
  '_sqlite3_errmsg',
  '_sqlite3_bind_blob',
  '_sqlite3_bind_double',
  '_sqlite3_bind_int64',
  '_sqlite3_bind_null',
  '_sqlite3_bind_text',
  '_sqlite3_column_count',
  '_sqlite3_column_type',
  '_sqlite3_column_int64',
  '_sqlite3_column_double',
  '_sqlite3_column_text',
  '_sqlite3_column_blob',
  '_sqlite3_column_bytes',

  // Common companions
  '_sqlite3_open',
  '_sqlite3_close',
  '_sqlite3_prepare_v3',
  '_sqlite3_bind_int',
  '_sqlite3_bind_zeroblob',
  '_sqlite3_bind_zeroblob64',
  '_sqlite3_bind_parameter_count',
  '_sqlite3_bind_parameter_index',
  '_sqlite3_bind_parameter_name',
  '_sqlite3_column_int',
  '_sqlite3_column_name',
  '_sqlite3_data_count',
  '_sqlite3_changes',
  '_sqlite3_total_changes',
  '_sqlite3_last_insert_rowid',
  '_sqlite3_errcode',
  '_sqlite3_extended_errcode',
  '_sqlite3_errstr',
  '_sqlite3_busy_timeout',
  '_sqlite3_free',
  '_sqlite3_libversion',
  '_sqlite3_libversion_number',
  '_sqlite3_threadsafe',
  '_sqlite3_get_autocommit',
  '_sqlite3_db_handle',
  '_sqlite3_sql',
  '_sqlite3_stmt_readonly',
  '_sqlite3_stmt_busy',
  '_sqlite3_extended_result_codes',
  '_sqlite3_initialize',
  '_sqlite3_shutdown',
  '_sqlite3_config',
  '_sqlite3_interrupt',
])

export function sqlite3Import(g, name) {
  if (!sqlite3Symbols.has(name)) return false
  const state = ensureSqliteState(g)

  switch (name) {
    // --- Lifecycle ---
    case '_sqlite3_open': {
      const filename = g.x(0) ? g.string(g.x(0)) : ''
      const ppDb = g.x(1)
      retI32(g, openConnection(g, filename, ppDb, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE))
      return true
    }

    case '_sqlite3_open_v2': {
      const filename = g.x(0) ? g.string(g.x(0)) : ''
      const ppDb = g.x(1)
      const flags = i32Arg(g, 2)
      retI32(g, openConnection(g, filename, ppDb, flags))
      return true
    }

    case '_sqlite3_close':
    case '_sqlite3_close_v2': {
      const dbPtr = g.x(0)
      if (dbPtr) {
        const entry = state.dbs.get(dbPtr)
        if (entry) {
          for (const sp of entry.stmts) {
            const se = state.stmts.get(sp)
            if (se) se.stmt.finalize()
            state.stmts.delete(sp)
          }
          entry.stmts.clear()
          entry.db.close()
          state.dbs.delete(dbPtr)
        }
      }
      retI32(g, SQLITE_OK)
      return true
    }

    // --- Execution & Preparation ---
    case '_sqlite3_exec': {
      const dbPtr = g.x(0)
      const sqlPtr = g.x(1)
      const callbackPtr = g.x(2)
      const cbArg = g.x(3)
      const errmsgOutPtr = g.x(4)
      if (errmsgOutPtr) g.put(errmsgOutPtr, 0)
      const dbEntry = state.dbs.get(dbPtr)
      if (!dbEntry) {
        retI32(g, SQLITE_MISUSE)
        return true
      }
      const sql = sqlPtr ? g.string(sqlPtr) : ''
      try {
        const onRow = callbackPtr ? (row, cols) => {
          const n = cols.length
          const valsArrPtr = n > 0 ? g.alloc(n * 8) : 0
          const namesArrPtr = n > 0 ? g.alloc(n * 8) : 0
          for (let i = 0; i < n; i++) {
            const nameAlloc = allocGuestCString(g, cols[i])
            g.put(namesArrPtr + i * 8, nameAlloc.ptr)
            if (row[i] === null || row[i] === undefined) {
              g.put(valsArrPtr + i * 8, 0)
            } else {
              const valAlloc = allocGuestCString(g, valueToString(row[i]))
              g.put(valsArrPtr + i * 8, valAlloc.ptr)
            }
          }
          const res = g.call(callbackPtr, [cbArg, n, valsArrPtr, namesArrPtr])
          return Number(BigInt.asIntN(32, res[0])) !== 0
        } : null
        dbEntry.db.exec(sql, onRow)
        retI32(g, SQLITE_OK)
      } catch (err) {
        const code = err instanceof SqliteError ? err.code : SQLITE_ERROR
        const msg = err?.message || 'SQL logic error'
        dbEntry.db.setError(code, msg)
        if (errmsgOutPtr) {
          g.put(errmsgOutPtr, allocGuestCString(g, msg).ptr)
        }
        retI32(g, code)
      }
      return true
    }

    case '_sqlite3_prepare_v2':
    case '_sqlite3_prepare_v3': {
      const dbPtr = g.x(0)
      const zSql = g.x(1)
      const nByte = i32Arg(g, 2)
      // prepare_v3 has prepFlags at arg 3, ppStmt at 4, pzTail at 5
      const ppStmt = name === '_sqlite3_prepare_v3' ? g.x(4) : g.x(3)
      const pzTail = name === '_sqlite3_prepare_v3' ? g.x(5) : g.x(4)
      retI32(g, prepareStatement(g, dbPtr, zSql, nByte, ppStmt, pzTail))
      return true
    }

    case '_sqlite3_step': {
      const entry = state.stmts.get(g.x(0))
      if (!entry) { retI32(g, SQLITE_MISUSE); return true }
      retI32(g, entry.stmt.step())
      return true
    }

    case '_sqlite3_reset': {
      const entry = state.stmts.get(g.x(0))
      if (!entry) { retI32(g, SQLITE_OK); return true }
      retI32(g, entry.stmt.reset())
      return true
    }

    case '_sqlite3_finalize': {
      const stmtPtr = g.x(0)
      if (stmtPtr) {
        const entry = state.stmts.get(stmtPtr)
        if (entry) {
          entry.stmt.finalize()
          const dbEntry = state.dbs.get(entry.dbPtr)
          if (dbEntry) dbEntry.stmts.delete(stmtPtr)
          state.stmts.delete(stmtPtr)
        }
      }
      retI32(g, SQLITE_OK)
      return true
    }

    case '_sqlite3_clear_bindings': {
      const entry = state.stmts.get(g.x(0))
      if (!entry) { retI32(g, SQLITE_MISUSE); return true }
      entry.stmt.clearBindings()
      retI32(g, SQLITE_OK)
      return true
    }

    // --- Parameter Binding (1-indexed) ---
    case '_sqlite3_bind_null': {
      const entry = state.stmts.get(g.x(0))
      if (!entry) { retI32(g, SQLITE_MISUSE); return true }
      try {
        entry.stmt.bind(i32Arg(g, 1), null)
        retI32(g, SQLITE_OK)
      } catch (err) {
        retI32(g, err instanceof SqliteError ? err.code : SQLITE_RANGE)
      }
      return true
    }

    case '_sqlite3_bind_int': {
      const entry = state.stmts.get(g.x(0))
      if (!entry) { retI32(g, SQLITE_MISUSE); return true }
      try {
        entry.stmt.bind(i32Arg(g, 1), BigInt(i32Arg(g, 2)))
        retI32(g, SQLITE_OK)
      } catch (err) {
        retI32(g, err instanceof SqliteError ? err.code : SQLITE_RANGE)
      }
      return true
    }

    case '_sqlite3_bind_int64': {
      const entry = state.stmts.get(g.x(0))
      if (!entry) { retI32(g, SQLITE_MISUSE); return true }
      try {
        entry.stmt.bind(i32Arg(g, 1), i64Arg(g, 2))
        retI32(g, SQLITE_OK)
      } catch (err) {
        retI32(g, err instanceof SqliteError ? err.code : SQLITE_RANGE)
      }
      return true
    }

    case '_sqlite3_bind_double': {
      // ARM64 AAPCS64: double argument is in D0!
      const entry = state.stmts.get(g.x(0))
      if (!entry) { retI32(g, SQLITE_MISUSE); return true }
      try {
        const val = g.double(0)
        entry.stmt.bind(i32Arg(g, 1), Number.isNaN(val) ? null : val)
        retI32(g, SQLITE_OK)
      } catch (err) {
        retI32(g, err instanceof SqliteError ? err.code : SQLITE_RANGE)
      }
      return true
    }

    case '_sqlite3_bind_text': {
      const entry = state.stmts.get(g.x(0))
      if (!entry) { retI32(g, SQLITE_MISUSE); return true }
      const idx = i32Arg(g, 1)
      const ptr = g.x(2)
      const nBytes = i32Arg(g, 3)
      // x4 = destructor (SQLITE_STATIC=0 / SQLITE_TRANSIENT=-1), ignored since we copy immediately
      try {
        const val = ptr ? readGuestText(g, ptr, nBytes) : null
        entry.stmt.bind(idx, val)
        retI32(g, SQLITE_OK)
      } catch (err) {
        retI32(g, err instanceof SqliteError ? err.code : SQLITE_RANGE)
      }
      return true
    }

    case '_sqlite3_bind_blob': {
      const entry = state.stmts.get(g.x(0))
      if (!entry) { retI32(g, SQLITE_MISUSE); return true }
      const idx = i32Arg(g, 1)
      const ptr = g.x(2)
      const nBytes = i32Arg(g, 3)
      // x4 = destructor (ignored, exact byte copy performed)
      try {
        if (!ptr) {
          entry.stmt.bind(idx, null)
        } else if (nBytes < 0) {
          retI32(g, SQLITE_ERROR)
          return true
        } else {
          const bytes = nBytes === 0 ? new Uint8Array(0) : g.read(ptr, nBytes)
          entry.stmt.bind(idx, bytes)
        }
        retI32(g, SQLITE_OK)
      } catch (err) {
        retI32(g, err instanceof SqliteError ? err.code : SQLITE_RANGE)
      }
      return true
    }

    case '_sqlite3_bind_zeroblob':
    case '_sqlite3_bind_zeroblob64': {
      const entry = state.stmts.get(g.x(0))
      if (!entry) { retI32(g, SQLITE_MISUSE); return true }
      const n = name === '_sqlite3_bind_zeroblob64' ? Number(i64Arg(g, 2)) : i32Arg(g, 2)
      try {
        entry.stmt.bind(i32Arg(g, 1), new Uint8Array(Math.max(0, n)))
        retI32(g, SQLITE_OK)
      } catch (err) {
        retI32(g, err instanceof SqliteError ? err.code : SQLITE_RANGE)
      }
      return true
    }

    case '_sqlite3_bind_parameter_count': {
      const entry = state.stmts.get(g.x(0))
      retI32(g, entry ? entry.stmt.paramCount : 0)
      return true
    }

    case '_sqlite3_bind_parameter_index': {
      const entry = state.stmts.get(g.x(0))
      const pname = g.x(1) ? g.string(g.x(1)) : ''
      retI32(g, entry ? (entry.stmt.namedParams.get(pname) ?? 0) : 0)
      return true
    }

    case '_sqlite3_bind_parameter_name': {
      const entry = state.stmts.get(g.x(0))
      const idx = i32Arg(g, 1)
      const pname = entry?.stmt.paramNames.get(idx)
      g.ret(pname ? allocGuestCString(g, pname).ptr : 0)
      return true
    }

    // --- Column Accessors (0-indexed) ---
    case '_sqlite3_column_count': {
      const entry = state.stmts.get(g.x(0))
      retI32(g, entry ? entry.stmt.columns.length : 0)
      return true
    }

    case '_sqlite3_data_count': {
      const entry = state.stmts.get(g.x(0))
      const row = entry?.stmt.currentRow()
      retI32(g, row ? row.length : 0)
      return true
    }

    case '_sqlite3_column_name': {
      const entry = state.stmts.get(g.x(0))
      const col = i32Arg(g, 1)
      if (!entry || col < 0 || col >= entry.stmt.columns.length) {
        g.ret(0)
        return true
      }
      let ptr = entry.stmt._colNamePtrs.get(col)
      if (!ptr) {
        ptr = allocGuestCString(g, entry.stmt.columns[col]).ptr
        entry.stmt._colNamePtrs.set(col, ptr)
      }
      g.ret(ptr)
      return true
    }

    case '_sqlite3_column_type': {
      const { found, val } = getColumnValue(state, g.x(0), i32Arg(g, 1))
      retI32(g, found ? sqlTypeOf(val) : SQLITE_NULL)
      return true
    }

    case '_sqlite3_column_int': {
      const { found, val } = getColumnValue(state, g.x(0), i32Arg(g, 1))
      retI32(g, found ? Number(BigInt.asIntN(32, valueToInt64(val))) : 0)
      return true
    }

    case '_sqlite3_column_int64': {
      const { found, val } = getColumnValue(state, g.x(0), i32Arg(g, 1))
      retI64(g, found ? valueToInt64(val) : 0n)
      return true
    }

    case '_sqlite3_column_double': {
      const { found, val } = getColumnValue(state, g.x(0), i32Arg(g, 1))
      g.double(0, found ? valueToDouble(val) : 0.0)
      return true
    }

    case '_sqlite3_column_text': {
      const col = i32Arg(g, 1)
      const { found, val, stmt } = getColumnValue(state, g.x(0), col)
      if (!found || val === null || val === undefined) {
        g.ret(0)
        return true
      }
      const cacheKey = 't:' + col
      let cached = stmt._colCache.get(cacheKey)
      if (!cached) {
        const bytes = val instanceof Uint8Array ? val : encoder.encode(valueToString(val))
        const buf = new Uint8Array(bytes.length + 1)
        buf.set(bytes, 0)
        buf[bytes.length] = 0
        const ptr = g.alloc(buf.length)
        g.write(ptr, buf)
        cached = { ptr, byteLength: bytes.length }
        stmt._colCache.set(cacheKey, cached)
      }
      g.ret(cached.ptr)
      return true
    }

    case '_sqlite3_column_blob': {
      const col = i32Arg(g, 1)
      const { found, val, stmt } = getColumnValue(state, g.x(0), col)
      if (!found || val === null || val === undefined) {
        g.ret(0)
        return true
      }
      const cacheKey = 'b:' + col
      let cached = stmt._colCache.get(cacheKey)
      if (!cached) {
        const bytes = val instanceof Uint8Array ? val : encoder.encode(valueToString(val))
        if (bytes.length === 0) {
          cached = { ptr: 0, byteLength: 0 }
        } else {
          const ptr = g.alloc(bytes.length)
          g.write(ptr, bytes)
          cached = { ptr, byteLength: bytes.length }
        }
        stmt._colCache.set(cacheKey, cached)
      }
      g.ret(cached.ptr)
      return true
    }

    case '_sqlite3_column_bytes': {
      const col = i32Arg(g, 1)
      const { found, val } = getColumnValue(state, g.x(0), col)
      if (!found || val === null || val === undefined) {
        retI32(g, 0)
        return true
      }
      if (val instanceof Uint8Array) {
        retI32(g, val.length)
      } else {
        retI32(g, encoder.encode(valueToString(val)).length)
      }
      return true
    }

    // --- Error, Status & Metadata ---
    case '_sqlite3_errmsg': {
      const dbEntry = state.dbs.get(g.x(0))
      if (!dbEntry) {
        if (!state.emptyErrPtr) state.emptyErrPtr = allocGuestCString(g, 'out of memory').ptr
        g.ret(state.emptyErrPtr)
        return true
      }
      const msg = dbEntry.db.lastErrmsg || 'not an error'
      if (dbEntry.errmsgCache.msg !== msg) {
        dbEntry.errmsgCache = { msg, ptr: allocGuestCString(g, msg).ptr }
      }
      g.ret(dbEntry.errmsgCache.ptr)
      return true
    }

    case '_sqlite3_errcode':
    case '_sqlite3_extended_errcode': {
      const dbEntry = state.dbs.get(g.x(0))
      retI32(g, dbEntry ? dbEntry.db.lastErrcode : SQLITE_NOMEM)
      return true
    }

    case '_sqlite3_errstr': {
      const code = i32Arg(g, 0)
      let ptr = state.errstrPtrs.get(code)
      if (!ptr) {
        ptr = allocGuestCString(g, ERRSTR_MAP[code] || 'unknown error').ptr
        state.errstrPtrs.set(code, ptr)
      }
      g.ret(ptr)
      return true
    }

    case '_sqlite3_changes': {
      const dbEntry = state.dbs.get(g.x(0))
      retI32(g, dbEntry ? dbEntry.db.changes : 0)
      return true
    }

    case '_sqlite3_total_changes': {
      const dbEntry = state.dbs.get(g.x(0))
      retI32(g, dbEntry ? dbEntry.db.totalChanges : 0)
      return true
    }

    case '_sqlite3_last_insert_rowid': {
      const dbEntry = state.dbs.get(g.x(0))
      retI64(g, dbEntry ? dbEntry.db.lastInsertRowid : 0n)
      return true
    }

    case '_sqlite3_busy_timeout': {
      const dbEntry = state.dbs.get(g.x(0))
      const ms = i32Arg(g, 1)
      if (dbEntry) {
        dbEntry.db.busyTimeout = Math.max(0, ms)
        dbEntry.db.store.pragmas.busy_timeout = BigInt(dbEntry.db.busyTimeout)
      }
      retI32(g, SQLITE_OK)
      return true
    }

    case '_sqlite3_free': {
      return true
    }

    case '_sqlite3_libversion': {
      if (!state.libversionPtr) {
        state.libversionPtr = allocGuestCString(g, SQLITE_LIBVERSION).ptr
      }
      g.ret(state.libversionPtr)
      return true
    }

    case '_sqlite3_libversion_number': {
      retI32(g, SQLITE_LIBVERSION_NUMBER)
      return true
    }

    case '_sqlite3_threadsafe': {
      retI32(g, 1)
      return true
    }

    case '_sqlite3_get_autocommit': {
      const dbEntry = state.dbs.get(g.x(0))
      retI32(g, dbEntry && dbEntry.db.txStack.length > 0 ? 0 : 1)
      return true
    }

    case '_sqlite3_db_handle': {
      const entry = state.stmts.get(g.x(0))
      g.ret(entry ? entry.dbPtr : 0)
      return true
    }

    case '_sqlite3_sql': {
      const entry = state.stmts.get(g.x(0))
      g.ret(entry ? allocGuestCString(g, entry.stmt.sql).ptr : 0)
      return true
    }

    case '_sqlite3_stmt_readonly': {
      const entry = state.stmts.get(g.x(0))
      const k = entry?.stmt.stmt?.kind
      retI32(g, (k === 'SELECT' || k === 'COMPOUND_SELECT' || k === 'VALUES') ? 1 : 0)
      return true
    }

    case '_sqlite3_stmt_busy': {
      const entry = state.stmts.get(g.x(0))
      retI32(g, entry?.stmt.state === 'row' ? 1 : 0)
      return true
    }

    case '_sqlite3_extended_result_codes':
    case '_sqlite3_initialize':
    case '_sqlite3_shutdown':
    case '_sqlite3_config':
    case '_sqlite3_interrupt': {
      retI32(g, SQLITE_OK)
      return true
    }

    default:
      return false
  }
}
