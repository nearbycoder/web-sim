import { invokeGuestBlock, retainGuestBlock } from './services.mjs'

const APPLE_EPOCH_SEC = 978307200

const SWIFTDATA_CLASSES = new Set([
  // Predicate & Sort
  'NSPredicate',
  'NSCompoundPredicate',
  'NSComparisonPredicate',
  'NSSortDescriptor',
  // CoreData
  'NSPersistentContainer',
  'NSPersistentStoreDescription',
  'NSPersistentStoreCoordinator',
  'NSManagedObjectModel',
  'NSManagedObjectContext',
  'NSEntityDescription',
  'NSManagedObject',
  'NSManagedObjectID',
  'NSFetchRequest',
  // SwiftData
  'ModelContainer',
  'ModelConfiguration',
  'ModelContext',
  'FetchDescriptor',
  'SwiftDataModel',
  'SortDescriptor',
  'Predicate',
])

export const swiftDataHostNames = new Set([
  // SwiftData ModelConfiguration
  '_$s9SwiftData18ModelConfigurationVMa',
  '_$s9SwiftData18ModelConfigurationV_6schema20isStoredInMemoryOnly10allowsSaveACSSSg_AA6SchemaVSgS2btcfC',
  '_$s9SwiftData18ModelConfigurationV4nameSSvg',
  '_$s9SwiftData18ModelConfigurationV20isStoredInMemoryOnlySbvg',
  '_$s9SwiftData18ModelConfigurationV10allowsSaveSbvg',
  // SwiftData ModelContainer
  '_$s9SwiftData14ModelContainerCMa',
  '_$s9SwiftData14ModelContainerC3for14configurationsAcA15PersistentModel_pXp_AA0C13ConfigurationVdtKcfC',
  '_$s9SwiftData14ModelContainerC3for14configurationsACSayAA15PersistentModel_pXpG_SayAA0C13ConfigurationVGtKcfC',
  '_$s9SwiftData14ModelContainerC11mainContextAA0cE0Cvg',
  // SwiftData ModelContext
  '_$s9SwiftData12ModelContextCMa',
  '_$s9SwiftData12ModelContextCyAcA14ModelContainerCcfC',
  '_$s9SwiftData12ModelContextC6insertyyxAA15PersistentModelRzlF',
  '_$s9SwiftData12ModelContextC6deleteyyxAA15PersistentModelRzlF',
  '_$s9SwiftData12ModelContextC5fetchySayxGAA15FetchDescriptorVyxGKAA15PersistentModelRzlF',
  '_$s9SwiftData12ModelContextC10fetchCountySiAA15FetchDescriptorVyxGKAA15PersistentModelRzlF',
  '_$s9SwiftData12ModelContextC4saveyyKF',
  '_$s9SwiftData12ModelContextC8rollbackyyF',
  '_$s9SwiftData12ModelContextC10hasChangesSbvg',
  '_$s9SwiftData12ModelContextC15autosaveEnabledSbvg',
  '_$s9SwiftData12ModelContextC15autosaveEnabledSbvs',
  // SwiftData FetchDescriptor
  '_$s9SwiftData15FetchDescriptorVMa',
  '_$s9SwiftData15FetchDescriptorV9predicate6sortByACyxG10Foundation9PredicateVyxGSg_SayAF14SortDescriptorVyxGGtcfC',
  '_$s9SwiftData15FetchDescriptorV10fetchLimitSiSgvg',
  '_$s9SwiftData15FetchDescriptorV10fetchLimitSiSgvs',
  '_$s9SwiftData15FetchDescriptorV11fetchOffsetSiSgvg',
  '_$s9SwiftData15FetchDescriptorV11fetchOffsetSiSgvs',
  // CoreData Swift overlays
  '_$sSo21NSPersistentContainerC4nameABSS_tcfC',
  '_$sSo14NSFetchRequestC10entityNameAByxGSS_tcfC',
  '_$sSo11NSPredicateC6format13argumentArrayABSS_SayypGSgtcfC',
  '_$sSo16NSSortDescriptorC3key9ascendingABSSSg_SbtcfC',
])

export function isSwiftDataClass(name) {
  if (typeof name !== 'string' || !name.length) return false
  if (SWIFTDATA_CLASSES.has(name)) return true
  if (name.startsWith('SwiftData.') || name.startsWith('_TtC9SwiftData') || name.startsWith('_TtGC9SwiftData')) return true
  return false
}

// ============================================================================
// 1. Value Resolution, KeyPaths & Guest Boxing
// ============================================================================

function recordFieldMap(record) {
  if (!record || typeof record !== 'object') return null
  if (record.kind === 'managedObject' || record.kind === 'swiftDataModel') {
    return record.fields
  }
  return record
}

function resolveKeyPath(record, keyPath, g = null) {
  if (keyPath === 'SELF' || keyPath === 'self') return record
  if (record == null || !keyPath) return undefined
  const parts = String(keyPath).split('.')
  let cur = record
  for (let i = 0; i < parts.length; i++) {
    if (cur == null) return undefined
    if (typeof cur === 'number' && g?.objects?.has(cur)) {
      cur = g.objects.get(cur).value
    }
    const seg = parts[i]
    if (seg === '@count') {
      if (Array.isArray(cur) || typeof cur === 'string') return cur.length
      if (cur instanceof Set || cur instanceof Map) return cur.size
      if (typeof cur === 'object') return Object.keys(recordFieldMap(cur)).length
      return 0
    }
    if (seg === '@sum' || seg === '@avg' || seg === '@min' || seg === '@max') {
      const rest = parts.slice(i + 1).join('.')
      const list = Array.isArray(cur) ? cur : (cur instanceof Set ? [...cur] : null)
      if (!list) return undefined
      const nums = list
        .map(item => (rest ? resolveKeyPath(item, rest, g) : item))
        .map(v => (v instanceof Date ? v.getTime() : Number(v)))
        .filter(n => Number.isFinite(n))
      if (seg === '@sum') return nums.reduce((a, b) => a + b, 0)
      if (seg === '@avg') return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0
      if (seg === '@min') return nums.length ? Math.min(...nums) : undefined
      if (seg === '@max') return nums.length ? Math.max(...nums) : undefined
    }
    if (cur instanceof Map) {
      cur = cur.get(seg)
    } else if (typeof cur === 'object') {
      const fields = recordFieldMap(cur)
      if (fields && Object.prototype.hasOwnProperty.call(fields, seg)) {
        cur = fields[seg]
      } else if (Object.prototype.hasOwnProperty.call(cur, seg)) {
        cur = cur[seg]
      } else {
        return undefined
      }
    } else {
      return undefined
    }
    if (typeof cur === 'number' && g?.objects?.has(cur)) {
      const rec = g.objects.get(cur)
      if (rec?.name === 'NSString' || rec?.name === 'NSNumber' || rec?.name === 'NSData') {
        cur = rec.value
      } else if (rec?.name === 'NSDate') {
        cur = new Date((Number(rec.value) + APPLE_EPOCH_SEC) * 1000)
      } else if (rec?.name === 'NSNull') {
        cur = null
      } else if (rec?.value) {
        cur = rec.value
      }
    }
  }
  return cur
}

function unwrapGuestValue(g, ref) {
  if (typeof ref !== 'number') return ref
  if (ref === 0) return null
  const rec = g?.objects?.get(ref)
  if (!rec) return ref
  switch (rec.name) {
    case 'NSNull': return null
    case 'NSString': return rec.value
    case 'NSNumber': return rec.value
    case 'NSData': return rec.value instanceof Uint8Array ? rec.value.slice() : rec.value
    case 'NSDate': return new Date((Number(rec.value) + APPLE_EPOCH_SEC) * 1000)
    case 'NSURL': return rec.value
    case 'NSArray':
    case 'NSMutableArray':
    case 'NSSet':
    case 'NSMutableSet':
      return Array.isArray(rec.value) ? rec.value.map(v => unwrapGuestValue(g, v)) : []
    case 'NSDictionary':
    case 'NSMutableDictionary': {
      const out = Object.create(null)
      if (rec.value && typeof rec.value === 'object') {
        for (const k of Object.keys(rec.value)) out[k] = unwrapGuestValue(g, rec.value[k])
      }
      return out
    }
    case 'NSManagedObject':
    case 'SwiftDataModel':
      return rec.value
    default:
      return rec.value !== undefined ? rec.value : ref
  }
}

function wrapGuestValue(g, val) {
  if (val === null || val === undefined) return 0
  if (typeof val === 'number' && g?.objects?.has(val)) return val
  if (val && typeof val === 'object' && (val.kind === 'managedObject' || val.kind === 'swiftDataModel') && val.ref) {
    return val.ref
  }
  if (typeof val === 'string') return g.object('NSString', val)
  if (typeof val === 'number') return g.object('NSNumber', val)
  if (typeof val === 'boolean') return g.object('NSNumber', val ? 1 : 0)
  if (val instanceof Date) return g.object('NSDate', val.getTime() / 1000 - APPLE_EPOCH_SEC)
  if (val instanceof Uint8Array) return g.object('NSData', val.slice())
  if (Array.isArray(val)) return g.object('NSArray', val.map(v => wrapGuestValue(g, v)))
  if (typeof val === 'object') {
    const out = Object.create(null)
    for (const k of Object.keys(val)) out[k] = val[k]
    return g.object('NSDictionary', out)
  }
  return 0
}

function readGuestString(g, ptr) {
  if (!ptr) return ''
  const rec = g?.objects?.get(ptr)
  if (rec && typeof rec.value === 'string') return rec.value
  try { return g.string(ptr) } catch { return '' }
}

// ============================================================================
// 2. NSPredicate Lexer, Recursive-Descent Parser & Evaluator
// ============================================================================

const PREDICATE_AST_CACHE = new Map()

const KEYWORD_OPS = new Set([
  'CONTAINS', 'BEGINSWITH', 'ENDSWITH', 'LIKE', 'MATCHES', 'IN', 'BETWEEN',
])
const QUANTIFIERS = new Set(['ANY', 'SOME', 'ALL', 'NONE'])

function tokenizePredicate(format) {
  const tokens = []
  const src = String(format)
  const len = src.length
  let i = 0
  let argIndex = 0

  while (i < len) {
    const ch = src[i]
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i++
      continue
    }
    if (ch === '(') { tokens.push({ type: 'LPAREN' }); i++; continue }
    if (ch === ')') { tokens.push({ type: 'RPAREN' }); i++; continue }
    if (ch === '{') { tokens.push({ type: 'LBRACE' }); i++; continue }
    if (ch === '}') { tokens.push({ type: 'RBRACE' }); i++; continue }
    if (ch === '[') { tokens.push({ type: 'LBRACK' }); i++; continue }
    if (ch === ']') { tokens.push({ type: 'RBRACK' }); i++; continue }
    if (ch === ',') { tokens.push({ type: 'COMMA' }); i++; continue }

    // Logical symbols
    if (ch === '&' && src[i + 1] === '&') { tokens.push({ type: 'AND' }); i += 2; continue }
    if (ch === '|' && src[i + 1] === '|') { tokens.push({ type: 'OR' }); i += 2; continue }

    // Comparison symbols with optional [c]/[d]/[cd]/[dc] modifiers
    let symOp = null
    if (ch === '=' && src[i + 1] === '=') { symOp = '=='; i += 2 }
    else if (ch === '!' && src[i + 1] === '=') { symOp = '!='; i += 2 }
    else if (ch === '<' && src[i + 1] === '>') { symOp = '!='; i += 2 }
    else if (ch === '<' && src[i + 1] === '=') { symOp = '<='; i += 2 }
    else if (ch === '=' && src[i + 1] === '<') { symOp = '<='; i += 2 }
    else if (ch === '>' && src[i + 1] === '=') { symOp = '>='; i += 2 }
    else if (ch === '=' && src[i + 1] === '>') { symOp = '>='; i += 2 }
    else if (ch === '=') { symOp = '=='; i += 1 }
    else if (ch === '<') { symOp = '<'; i += 1 }
    else if (ch === '>') { symOp = '>'; i += 1 }
    if (symOp) {
      let flags = ''
      if (src[i] === '[') {
        const end = src.indexOf(']', i)
        if (end > i) {
          flags = src.slice(i + 1, end).toLowerCase()
          i = end + 1
        }
      }
      tokens.push({ type: 'OP', op: symOp, flags })
      continue
    }

    if (ch === '!') { tokens.push({ type: 'NOT' }); i++; continue }

    // Quoted strings ('...' or "...")
    if (ch === '\'' || ch === '"') {
      const quote = ch
      i++
      let val = ''
      while (i < len && src[i] !== quote) {
        if (src[i] === '\\' && i + 1 < len) {
          i++
          const esc = src[i]
          if (esc === 'n') val += '\n'
          else if (esc === 'r') val += '\r'
          else if (esc === 't') val += '\t'
          else val += esc
        } else {
          val += src[i]
        }
        i++
      }
      if (src[i] !== quote) throw new Error(`Unterminated string literal in NSPredicate: ${format}`)
      i++
      tokens.push({ type: 'LITERAL', value: val })
      continue
    }

    // Format placeholders (%@, %K, %d, %ld, %lld, %f, %s, %u, etc.)
    if (ch === '%') {
      if (src[i + 1] === '%') {
        tokens.push({ type: 'LITERAL', value: '%' })
        i += 2
        continue
      }
      const match = src.slice(i).match(/^%(lld|llu|ld|lu|lf|li|@|K|d|i|u|f|g|s|c|p)/)
      if (!match) throw new Error(`Unsupported placeholder in NSPredicate at index ${i}: ${format}`)
      const spec = match[1]
      i += match[0].length
      tokens.push({ type: 'PLACEHOLDER', spec, index: argIndex++ })
      continue
    }

    // Numbers (including negative numbers when preceded by start/operator/paren/brace/comma)
    const prev = tokens[tokens.length - 1]
    const unaryMinusOk = !prev || prev.type === 'OP' || prev.type === 'LPAREN' || prev.type === 'LBRACE' ||
      prev.type === 'LBRACK' || prev.type === 'COMMA' || prev.type === 'AND' || prev.type === 'OR' || prev.type === 'NOT'
    if ((ch >= '0' && ch <= '9') || (ch === '-' && unaryMinusOk && i + 1 < len && src[i + 1] >= '0' && src[i + 1] <= '9')) {
      const start = i
      if (src[i] === '-') i++
      while (i < len && src[i] >= '0' && src[i] <= '9') i++
      if (src[i] === '.' && i + 1 < len && src[i + 1] >= '0' && src[i + 1] <= '9') {
        i++
        while (i < len && src[i] >= '0' && src[i] <= '9') i++
      }
      if ((src[i] === 'e' || src[i] === 'E') && i + 1 < len) {
        let j = i + 1
        if (src[j] === '+' || src[j] === '-') j++
        if (j < len && src[j] >= '0' && src[j] <= '9') {
          i = j
          while (i < len && src[i] >= '0' && src[i] <= '9') i++
        }
      }
      tokens.push({ type: 'LITERAL', value: Number(src.slice(start, i)) })
      continue
    }

    // Identifiers, keywords, dotted keyPaths
    if (/[A-Za-z_$@]/.test(ch)) {
      const start = i
      while (i < len && /[A-Za-z0-9_$@.]/.test(src[i])) i++
      const raw = src.slice(start, i)
      const upper = raw.toUpperCase()
      if (upper === 'AND') { tokens.push({ type: 'AND' }); continue }
      if (upper === 'OR') { tokens.push({ type: 'OR' }); continue }
      if (upper === 'NOT') { tokens.push({ type: 'NOT' }); continue }
      if (upper === 'TRUEPREDICATE') { tokens.push({ type: 'CONST_BOOL', value: true }); continue }
      if (upper === 'FALSEPREDICATE') { tokens.push({ type: 'CONST_BOOL', value: false }); continue }
      if (upper === 'TRUE' || upper === 'YES') { tokens.push({ type: 'LITERAL', value: true }); continue }
      if (upper === 'FALSE' || upper === 'NO') { tokens.push({ type: 'LITERAL', value: false }); continue }
      if (upper === 'NIL' || upper === 'NULL') { tokens.push({ type: 'LITERAL', value: null }); continue }
      if (QUANTIFIERS.has(upper)) { tokens.push({ type: 'QUANTIFIER', quantifier: upper }); continue }
      if (KEYWORD_OPS.has(upper)) {
        let flags = ''
        if (src[i] === '[') {
          const end = src.indexOf(']', i)
          if (end > i) {
            flags = src.slice(i + 1, end).toLowerCase()
            i = end + 1
          }
        }
        tokens.push({ type: 'OP', op: upper, flags })
        continue
      }
      tokens.push({ type: 'KEYPATH', path: raw })
      continue
    }

    throw new Error(`Unexpected character '${ch}' in NSPredicate: ${format}`)
  }

  return tokens
}

function parsePredicateAST(format) {
  const key = String(format)
  if (PREDICATE_AST_CACHE.has(key)) return PREDICATE_AST_CACHE.get(key)
  const tokens = tokenizePredicate(key)
  let pos = 0

  const peek = () => tokens[pos]
  const consume = () => tokens[pos++]

  function parseExpr() { return parseOr() }

  function parseOr() {
    let left = parseAnd()
    while (peek()?.type === 'OR') {
      consume()
      left = { type: 'or', left, right: parseAnd() }
    }
    return left
  }

  function parseAnd() {
    let left = parseNot()
    while (peek()?.type === 'AND') {
      consume()
      left = { type: 'and', left, right: parseNot() }
    }
    return left
  }

  function parseNot() {
    if (peek()?.type === 'NOT') {
      consume()
      return { type: 'not', expr: parseNot() }
    }
    return parsePrimary()
  }

  function parsePrimary() {
    const tok = peek()
    if (!tok) throw new Error(`Unexpected end of NSPredicate: ${format}`)
    if (tok.type === 'LPAREN') {
      consume()
      const inner = parseExpr()
      if (peek()?.type !== 'RPAREN') throw new Error(`Missing ')' in NSPredicate: ${format}`)
      consume()
      return inner
    }
    if (tok.type === 'CONST_BOOL') {
      consume()
      return { type: 'const', value: tok.value }
    }
    let quantifier = null
    if (tok.type === 'QUANTIFIER') {
      quantifier = consume().quantifier
    }
    const lhs = parseValue()
    if (peek()?.type === 'OP') {
      const opTok = consume()
      const rhs = parseValue()
      return { type: 'compare', op: opTok.op, flags: opTok.flags || '', lhs, rhs, quantifier }
    }
    if (quantifier) {
      throw new Error(`Expected comparison operator after ${quantifier} in NSPredicate: ${format}`)
    }
    return { type: 'truthy', expr: lhs }
  }

  function parseValue() {
    const tok = peek()
    if (!tok) throw new Error(`Expected value in NSPredicate: ${format}`)
    if (tok.type === 'LITERAL') {
      consume()
      return { type: 'literal', value: tok.value }
    }
    if (tok.type === 'PLACEHOLDER') {
      consume()
      return { type: 'placeholder', spec: tok.spec, index: tok.index }
    }
    if (tok.type === 'KEYPATH') {
      consume()
      return { type: 'keypath', path: tok.path }
    }
    if (tok.type === 'LBRACE' || tok.type === 'LBRACK') {
      const closeType = tok.type === 'LBRACE' ? 'RBRACE' : 'RBRACK'
      consume()
      const items = []
      if (peek()?.type !== closeType) {
        items.push(parseValue())
        while (peek()?.type === 'COMMA') {
          consume()
          if (peek()?.type === closeType) break
          items.push(parseValue())
        }
      }
      if (peek()?.type !== closeType) throw new Error(`Unterminated collection literal in NSPredicate: ${format}`)
      consume()
      return { type: 'collection', items }
    }
    throw new Error(`Unexpected token '${tok.type}' in NSPredicate: ${format}`)
  }

  const ast = parseExpr()
  if (pos < tokens.length) {
    throw new Error(`Unexpected trailing token '${tokens[pos].type}' in NSPredicate: ${format}`)
  }
  if (PREDICATE_AST_CACHE.size >= 256) PREDICATE_AST_CACHE.clear()
  PREDICATE_AST_CACHE.set(key, ast)
  return ast
}

function normalizeString(str, flags) {
  let s = String(str)
  if (flags.includes('d')) s = s.normalize('NFD').replace(/\p{M}/gu, '')
  if (flags.includes('c')) s = s.toLowerCase()
  return s
}

function comparableScalar(v) {
  if (v instanceof Date) return v.getTime()
  if (typeof v === 'boolean') return v ? 1 : 0
  return v
}

function equalsWithFlags(a, b, flags) {
  if (a == null && b == null) return true
  if (a == null || b == null) return false
  if (typeof a === 'string' && typeof b === 'string') {
    return normalizeString(a, flags) === normalizeString(b, flags)
  }
  const ca = comparableScalar(a)
  const cb = comparableScalar(b)
  if (typeof ca === 'number' && typeof cb === 'number') return ca === cb
  return ca === cb
}

function compareOrdered(a, b, flags) {
  if (a == null || b == null) return null
  if (typeof a === 'string' && typeof b === 'string') {
    const na = normalizeString(a, flags)
    const nb = normalizeString(b, flags)
    return na < nb ? -1 : (na > nb ? 1 : 0)
  }
  const ca = comparableScalar(a)
  const cb = comparableScalar(b)
  if (typeof ca === 'number' && typeof cb === 'number') {
    if (Number.isNaN(ca) || Number.isNaN(cb)) return null
    return ca < cb ? -1 : (ca > cb ? 1 : 0)
  }
  return null
}

function likePatternToRegExp(pattern, flags) {
  const norm = normalizeString(pattern, flags)
  let re = '^'
  for (let i = 0; i < norm.length; i++) {
    const ch = norm[i]
    if (ch === '*') re += '.*'
    else if (ch === '?') re += '.'
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  re += '$'
  return new RegExp(re, flags.includes('c') ? 'is' : 's')
}

function evalComparisonOp(op, flags, lhs, rhs) {
  switch (op) {
    case '==':
      return equalsWithFlags(lhs, rhs, flags)
    case '!=':
      return !equalsWithFlags(lhs, rhs, flags)
    case '<': {
      const c = compareOrdered(lhs, rhs, flags)
      return c !== null && c < 0
    }
    case '<=': {
      const c = compareOrdered(lhs, rhs, flags)
      return c !== null && c <= 0
    }
    case '>': {
      const c = compareOrdered(lhs, rhs, flags)
      return c !== null && c > 0
    }
    case '>=': {
      const c = compareOrdered(lhs, rhs, flags)
      return c !== null && c >= 0
    }
    case 'CONTAINS': {
      if (lhs == null) return false
      if (Array.isArray(lhs)) return lhs.some(item => equalsWithFlags(item, rhs, flags))
      if (lhs instanceof Set) {
        for (const item of lhs) if (equalsWithFlags(item, rhs, flags)) return true
        return false
      }
      if (typeof lhs === 'string' && typeof rhs === 'string') {
        return normalizeString(lhs, flags).includes(normalizeString(rhs, flags))
      }
      return false
    }
    case 'BEGINSWITH': {
      if (typeof lhs !== 'string' || typeof rhs !== 'string') return false
      return normalizeString(lhs, flags).startsWith(normalizeString(rhs, flags))
    }
    case 'ENDSWITH': {
      if (typeof lhs !== 'string' || typeof rhs !== 'string') return false
      return normalizeString(lhs, flags).endsWith(normalizeString(rhs, flags))
    }
    case 'LIKE': {
      if (typeof lhs !== 'string' || typeof rhs !== 'string') return false
      const target = normalizeString(lhs, flags)
      return likePatternToRegExp(rhs, flags).test(target)
    }
    case 'MATCHES': {
      if (typeof lhs !== 'string' || typeof rhs !== 'string') return false
      try {
        const target = normalizeString(lhs, flags)
        const pattern = flags.includes('d') ? rhs.normalize('NFD').replace(/\p{M}/gu, '') : rhs
        const re = new RegExp(`^(?:${pattern})$`, flags.includes('c') ? 'i' : '')
        return re.test(target)
      } catch {
        return false
      }
    }
    case 'IN': {
      if (rhs == null) return false
      if (Array.isArray(rhs)) return rhs.some(item => equalsWithFlags(lhs, item, flags))
      if (rhs instanceof Set) {
        for (const item of rhs) if (equalsWithFlags(lhs, item, flags)) return true
        return false
      }
      if (typeof rhs === 'string' && typeof lhs === 'string') {
        return normalizeString(rhs, flags).includes(normalizeString(lhs, flags))
      }
      if (typeof rhs === 'object') {
        const key = String(lhs)
        return Object.prototype.hasOwnProperty.call(rhs, key)
      }
      return false
    }
    case 'BETWEEN': {
      if (lhs == null || !Array.isArray(rhs) || rhs.length < 2) return false
      const lo = compareOrdered(lhs, rhs[0], flags)
      const hi = compareOrdered(lhs, rhs[1], flags)
      return lo !== null && hi !== null && lo >= 0 && hi <= 0
    }
  }
  return false
}

function evalValueNode(node, record, args, g) {
  switch (node.type) {
    case 'literal':
      return node.value
    case 'keypath':
      return resolveKeyPath(record, node.path, g)
    case 'collection':
      return node.items.map(item => evalValueNode(item, record, args, g))
    case 'placeholder': {
      const raw = args && node.index < args.length ? args[node.index] : undefined
      const val = g ? unwrapGuestValue(g, raw) : raw
      switch (node.spec) {
        case 'K':
          return resolveKeyPath(record, String(val ?? ''), g)
        case 'd': case 'i': case 'ld': case 'lld': case 'li': case 'u': case 'lu': case 'llu':
          return val == null ? null : Math.trunc(Number(val))
        case 'f': case 'lf': case 'g':
          return val == null ? null : Number(val)
        case 's':
          return val == null ? null : String(val)
        default:
          return val
      }
    }
  }
  return undefined
}

function evalAST(node, record, args, g) {
  switch (node.type) {
    case 'const':
      return node.value
    case 'and':
      return evalAST(node.left, record, args, g) && evalAST(node.right, record, args, g)
    case 'or':
      return evalAST(node.left, record, args, g) || evalAST(node.right, record, args, g)
    case 'not':
      return !evalAST(node.expr, record, args, g)
    case 'truthy':
      return Boolean(evalValueNode(node.expr, record, args, g))
    case 'compare': {
      const lhs = evalValueNode(node.lhs, record, args, g)
      const rhs = evalValueNode(node.rhs, record, args, g)
      if (node.quantifier) {
        const items = Array.isArray(lhs) ? lhs : (lhs instanceof Set ? [...lhs] : [])
        if (node.quantifier === 'ANY' || node.quantifier === 'SOME') {
          return items.some(item => evalComparisonOp(node.op, node.flags, item, rhs))
        }
        if (node.quantifier === 'ALL') {
          return items.every(item => evalComparisonOp(node.op, node.flags, item, rhs))
        }
        if (node.quantifier === 'NONE') {
          return !items.some(item => evalComparisonOp(node.op, node.flags, item, rhs))
        }
      }
      return evalComparisonOp(node.op, node.flags, lhs, rhs)
    }
  }
  return false
}

export function evaluatePredicate(record, format, args = [], g = null) {
  if (typeof format === 'boolean') return format
  if (typeof format === 'function') return Boolean(format(record))
  if (format && typeof format === 'object') {
    if (format.kind === 'predicate') return evaluatePredicateState(format, record, g)
    if (typeof format.evaluate === 'function') return Boolean(format.evaluate(record))
  }
  if (typeof format !== 'string' || !format.trim()) return true
  const ast = parsePredicateAST(format)
  return evalAST(ast, record, args || [], g)
}

function evaluatePredicateState(pred, record, g = null) {
  if (!pred) return true
  if (pred.predicateKind === 'value') return Boolean(pred.constantValue)
  if (pred.predicateKind === 'function') return Boolean(pred.fn(record))
  if (pred.predicateKind === 'compound') {
    const subs = pred.subpredicates || []
    if (pred.compoundType === 0) { // NSNotPredicateType
      return subs.length ? !evaluatePredicateState(subs[0], record, g) : true
    }
    if (pred.compoundType === 1) { // NSAndPredicateType
      return subs.every(sub => evaluatePredicateState(sub, record, g))
    }
    if (pred.compoundType === 2) { // NSOrPredicateType
      return subs.some(sub => evaluatePredicateState(sub, record, g))
    }
    return true
  }
  return evalAST(pred.ast, record, pred.args || [], g)
}

function createPredicateObj(g, format, args = []) {
  const ast = parsePredicateAST(format)
  const state = {
    kind: 'predicate',
    predicateKind: 'format',
    format: String(format),
    args: Array.isArray(args) ? args.slice() : [],
    ast,
  }
  return g.object('NSPredicate', state)
}

function createValuePredicateObj(g, boolVal) {
  return g.object('NSPredicate', {
    kind: 'predicate',
    predicateKind: 'value',
    format: boolVal ? 'TRUEPREDICATE' : 'FALSEPREDICATE',
    constantValue: Boolean(boolVal),
  })
}

// ============================================================================
// 3. NSSortDescriptor & sortRecords
// ============================================================================

function compareByDescriptor(a, b, desc, g = null) {
  const key = desc?.key
  const ascending = desc?.ascending !== false
  const sel = desc?.selector || 'compare:'
  const va = key ? resolveKeyPath(a, key, g) : a
  const vb = key ? resolveKeyPath(b, key, g) : b

  let cmp = 0
  if (va == null && vb == null) {
    cmp = 0
  } else if (va == null) {
    cmp = -1
  } else if (vb == null) {
    cmp = 1
  } else if (typeof va === 'string' && typeof vb === 'string') {
    if (sel === 'caseInsensitiveCompare:' || sel === 'localizedCaseInsensitiveCompare:') {
      const la = va.toLowerCase(), lb = vb.toLowerCase()
      cmp = la < lb ? -1 : (la > lb ? 1 : 0)
    } else if (sel === 'localizedStandardCompare:') {
      cmp = va.localeCompare(vb, undefined, { numeric: true, sensitivity: 'base' })
    } else if (sel === 'localizedCompare:') {
      cmp = va.localeCompare(vb)
    } else {
      cmp = va < vb ? -1 : (va > vb ? 1 : 0)
    }
  } else {
    const ca = comparableScalar(va)
    const cb = comparableScalar(vb)
    if (typeof ca === 'number' && typeof cb === 'number') {
      cmp = ca < cb ? -1 : (ca > cb ? 1 : 0)
    } else {
      const sa = String(va), sb = String(vb)
      cmp = sa < sb ? -1 : (sa > sb ? 1 : 0)
    }
  }
  return ascending ? cmp : -cmp
}

export function sortRecords(records, descriptors, g = null) {
  if (!Array.isArray(records)) return []
  const out = records.slice()
  if (!Array.isArray(descriptors) || !descriptors.length) return out
  const normDescs = descriptors
    .map(d => (typeof d === 'number' && g?.objects?.has(d) ? g.objects.get(d).value : d))
    .filter(d => d && typeof d === 'object')
  if (!normDescs.length) return out
  out.sort((a, b) => {
    for (let i = 0; i < normDescs.length; i++) {
      const c = compareByDescriptor(a, b, normDescs[i], g)
      if (c !== 0) return c
    }
    return 0
  })
  return out
}

function createSortDescriptorObj(g, key, ascending = true, selector = null) {
  const state = {
    kind: 'sortDescriptor',
    key: key || null,
    ascending: Boolean(ascending),
    selector: selector || null,
  }
  return g.object('NSSortDescriptor', state)
}

// ============================================================================
// 4. Isolated Per-Guest Persistent Store + Snapshot / Restore
// ============================================================================

function ensureRootStore(g) {
  if (!g._swiftDataStore) {
    g._swiftDataStore = {
      containers: new Map(),
    }
  }
  return g._swiftDataStore
}

function ensureContainerStore(g, containerName = 'default', { inMemoryOnly = false } = {}) {
  const root = ensureRootStore(g)
  const key = String(containerName || 'default')
  let store = root.containers.get(key)
  if (!store) {
    store = {
      name: key,
      inMemoryOnly: Boolean(inMemoryOnly),
      nextId: 1,
      entities: new Map(), // entityName -> Map<id, { id, entity, fields }>
      loaded: false,
    }
    root.containers.set(key, store)
  }
  return store
}

function ensureEntityTable(containerStore, entityName) {
  const name = String(entityName || 'Entity')
  let table = containerStore.entities.get(name)
  if (!table) {
    table = new Map()
    containerStore.entities.set(name, table)
  }
  return table
}

function cloneFieldValue(val) {
  if (val === null || val === undefined || typeof val !== 'object') return val
  if (val instanceof Date) return new Date(val.getTime())
  if (val instanceof Uint8Array) return val.slice()
  if (val.kind === 'managedObject' || val.kind === 'swiftDataModel') return val
  if (Array.isArray(val)) return val.map(cloneFieldValue)
  const out = Object.create(null)
  for (const k of Object.keys(val)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
    out[k] = cloneFieldValue(val[k])
  }
  return out
}

function cloneFields(fields) {
  const out = Object.create(null)
  if (!fields || typeof fields !== 'object') return out
  for (const k of Object.keys(fields)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
    out[k] = cloneFieldValue(fields[k])
  }
  return out
}

function serializeValue(val) {
  if (val === null || val === undefined) return null
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return val
  if (val instanceof Date) return { __sdType: 'Date', ms: val.getTime() }
  if (val instanceof Uint8Array) return { __sdType: 'Bytes', data: Array.from(val) }
  if (val && typeof val === 'object' && (val.kind === 'managedObject' || val.kind === 'swiftDataModel')) {
    return { __sdType: 'Ref', entity: val.entityName, id: val.id }
  }
  if (Array.isArray(val)) return val.map(serializeValue)
  if (typeof val === 'object') {
    const out = {}
    for (const k of Object.keys(val)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
      out[k] = serializeValue(val[k])
    }
    return out
  }
  return null
}

function deserializeValue(val) {
  if (val === null || val === undefined) return val
  if (typeof val !== 'object') return val
  if (Array.isArray(val)) return val.map(deserializeValue)
  if (val.__sdType === 'Date' && typeof val.ms === 'number') return new Date(val.ms)
  if (val.__sdType === 'Bytes' && Array.isArray(val.data)) return Uint8Array.from(val.data)
  if (val.__sdType === 'Ref' && typeof val.entity === 'string') {
    return { __sdType: 'Ref', entity: val.entity, id: val.id }
  }
  const out = Object.create(null)
  for (const k of Object.keys(val)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
    out[k] = deserializeValue(val[k])
  }
  return out
}

export function snapshotSwiftData(g) {
  const root = g?._swiftDataStore
  const containers = {}
  if (root?.containers) {
    for (const [cName, cStore] of root.containers.entries()) {
      if (cStore.inMemoryOnly) continue
      const entities = {}
      for (const [eName, table] of cStore.entities.entries()) {
        const records = []
        for (const rec of table.values()) {
          records.push({
            id: rec.id,
            entity: eName,
            fields: serializeValue(rec.fields),
          })
        }
        entities[eName] = records
      }
      containers[cName] = {
        name: cName,
        nextId: cStore.nextId,
        entities,
      }
    }
  }
  return { version: 1, containers }
}

export function restoreSwiftData(g, data) {
  const root = { containers: new Map() }
  g._swiftDataStore = root
  if (!data || typeof data !== 'object' || !data.containers || typeof data.containers !== 'object') {
    return
  }
  for (const cName of Object.keys(data.containers)) {
    if (cName === '__proto__' || cName === 'constructor' || cName === 'prototype') continue
    const rawC = data.containers[cName]
    if (!rawC || typeof rawC !== 'object') continue
    const entities = new Map()
    let maxId = Number(rawC.nextId) || 1
    if (rawC.entities && typeof rawC.entities === 'object') {
      for (const eName of Object.keys(rawC.entities)) {
        if (eName === '__proto__' || eName === 'constructor' || eName === 'prototype') continue
        const list = Array.isArray(rawC.entities[eName]) ? rawC.entities[eName] : []
        const table = new Map()
        for (const item of list) {
          if (!item || typeof item !== 'object') continue
          const id = item.id
          if (typeof id === 'number' && id >= maxId) maxId = id + 1
          table.set(id, {
            id,
            entity: eName,
            fields: deserializeValue(item.fields) || Object.create(null),
          })
        }
        entities.set(eName, table)
      }
    }
    root.containers.set(cName, {
      name: cName,
      inMemoryOnly: false,
      nextId: maxId,
      entities,
      loaded: true,
    })
  }
}

// ============================================================================
// 5. CoreData Engine (Container, Context, Entity, ManagedObject, FetchRequest)
// ============================================================================

function createObjectIDObj(g, containerName, entityName, id, temporary = false) {
  const state = {
    kind: 'managedObjectID',
    containerName,
    entityName,
    id,
    temporary: Boolean(temporary),
    uri: `x-coredata://${encodeURIComponent(containerName)}/${encodeURIComponent(entityName)}/${temporary ? 't' : 'p'}${id}`,
  }
  return g.object('NSManagedObjectID', state)
}

function createEntityDescriptionObj(g, entityName, contextRef = 0) {
  const state = {
    kind: 'entityDescription',
    name: String(entityName || 'Entity'),
    context: contextRef || 0,
  }
  return g.object('NSEntityDescription', state)
}

function createManagedObject(g, entityName, contextState = null, persistedRecord = null, existingObj = 0) {
  const isPersisted = persistedRecord !== null
  const containerName = contextState?.store?.name || 'default'
  const id = isPersisted ? persistedRecord.id : (contextState ? contextState.nextTempId++ : 1)
  const fields = isPersisted ? cloneFields(persistedRecord.fields) : Object.create(null)
  const entityRef = createEntityDescriptionObj(g, entityName, contextState?.ref || 0)
  const objectIDRef = createObjectIDObj(g, containerName, entityName, id, !isPersisted)

  const state = {
    kind: 'managedObject',
    entityName: String(entityName || 'Entity'),
    entityRef,
    id,
    temporary: !isPersisted,
    objectIDRef,
    contextRef: contextState?.ref || 0,
    context: contextState || null,
    fields,
    isInserted: false,
    isUpdated: false,
    isDeleted: false,
    ref: 0,
  }
  const ref = existingObj || g.object('NSManagedObject', state)
  if (existingObj) g.objects.get(existingObj).value = state
  state.ref = ref
  return state
}

function createContextState(g, store, concurrencyType = 2, existingObj = 0) {
  const state = {
    kind: 'managedObjectContext',
    store,
    concurrencyType,
    nextTempId: 1,
    registered: new Map(), // `${entityName}:${id}` -> managedObjectState (persisted)
    inserted: new Set(),   // Set<managedObjectState>
    updated: new Set(),    // Set<managedObjectState>
    deleted: new Set(),    // Set<managedObjectState>
    ref: 0,
    coordinatorRef: 0,
  }
  const ref = existingObj || g.object('NSManagedObjectContext', state)
  if (existingObj) g.objects.get(existingObj).value = state
  state.ref = ref
  return state
}

function recordKey(entityName, id) {
  return `${entityName}\0${id}`
}

function contextInsertObject(ctx, mo) {
  if (!ctx || !mo) return
  mo.context = ctx
  mo.contextRef = ctx.ref
  mo.isDeleted = false
  ctx.deleted.delete(mo)
  if (mo.temporary) {
    mo.isInserted = true
    ctx.inserted.add(mo)
  } else {
    ctx.registered.set(recordKey(mo.entityName, mo.id), mo)
  }
}

function contextDeleteObject(ctx, mo) {
  if (!ctx || !mo) return
  mo.isDeleted = true
  if (ctx.inserted.has(mo)) {
    ctx.inserted.delete(mo)
    mo.isInserted = false
    mo.isUpdated = false
    return
  }
  ctx.updated.delete(mo)
  mo.isUpdated = false
  ctx.deleted.add(mo)
}

function contextMarkUpdated(ctx, mo) {
  if (!ctx || !mo || mo.isDeleted || mo.isInserted) return
  mo.isUpdated = true
  ctx.updated.add(mo)
}

function contextSave(g, ctx) {
  if (!ctx || !ctx.store) return true
  const store = ctx.store

  // 1. Insert new objects with permanent IDs (two-pass so cross-references see permanent IDs)
  const toInsert = [...ctx.inserted]
  for (const mo of toInsert) {
    const permId = store.nextId++
    mo.id = permId
    mo.temporary = false
    mo.isInserted = false
    mo.isUpdated = false
    mo.objectIDRef = createObjectIDObj(g, store.name, mo.entityName, permId, false)
    ctx.registered.set(recordKey(mo.entityName, permId), mo)
  }
  for (const mo of toInsert) {
    const table = ensureEntityTable(store, mo.entityName)
    table.set(mo.id, {
      id: mo.id,
      entity: mo.entityName,
      fields: cloneFields(mo.fields),
    })
  }
  ctx.inserted.clear()

  // 2. Persist updated objects
  for (const mo of [...ctx.updated]) {
    const table = ensureEntityTable(store, mo.entityName)
    if (table.has(mo.id)) {
      table.set(mo.id, {
        id: mo.id,
        entity: mo.entityName,
        fields: cloneFields(mo.fields),
      })
    }
    mo.isUpdated = false
  }
  ctx.updated.clear()

  // 3. Delete removed objects
  for (const mo of [...ctx.deleted]) {
    const table = ensureEntityTable(store, mo.entityName)
    table.delete(mo.id)
    ctx.registered.delete(recordKey(mo.entityName, mo.id))
  }
  ctx.deleted.clear()

  g.bumpMutation?.()
  return true
}

function contextRollback(ctx) {
  if (!ctx) return
  for (const mo of [...ctx.inserted]) {
    mo.isInserted = false
    mo.isUpdated = false
    mo.isDeleted = false
    mo.context = null
    mo.contextRef = 0
  }
  ctx.inserted.clear()

  for (const mo of [...ctx.updated]) {
    const persisted = ctx.store?.entities.get(mo.entityName)?.get(mo.id)
    if (persisted) {
      mo.fields = cloneFields(persisted.fields)
    }
    mo.isUpdated = false
  }
  ctx.updated.clear()

  for (const mo of [...ctx.deleted]) {
    mo.isDeleted = false
  }
  ctx.deleted.clear()
}

function contextReset(ctx) {
  if (!ctx) return
  for (const mo of ctx.registered.values()) {
    mo.context = null
    mo.contextRef = 0
  }
  for (const mo of ctx.inserted) {
    mo.context = null
    mo.contextRef = 0
    mo.isInserted = false
  }
  ctx.registered.clear()
  ctx.inserted.clear()
  ctx.updated.clear()
  ctx.deleted.clear()
}

function materializeContextObject(g, ctx, entityName, persistedRec) {
  const key = recordKey(entityName, persistedRec.id)
  let mo = ctx.registered.get(key)
  if (!mo) {
    mo = createManagedObject(g, entityName, ctx, persistedRec)
    ctx.registered.set(key, mo)
  } else if (!mo.isUpdated && !mo.isDeleted) {
    // Refresh from store if another context saved newer data
    mo.fields = cloneFields(persistedRec.fields)
  }
  return mo
}

function resolveRelationshipRefs(g, ctx, obj) {
  if (!obj || !obj.fields) return
  for (const k of Object.keys(obj.fields)) {
    const v = obj.fields[k]
    if (v && typeof v === 'object' && v.__sdType === 'Ref' && typeof v.entity === 'string') {
      const targetRec = ctx.store?.entities.get(v.entity)?.get(v.id)
      if (targetRec) {
        obj.fields[k] = materializeContextObject(g, ctx, v.entity, targetRec)
      }
    }
  }
}

function contextExecuteFetch(g, ctx, req) {
  if (!ctx || !req) return []
  const entityName = req.entityName || req.entity?.name || ''
  if (!entityName) return []
  const includePending = req.includesPendingChanges !== false
  const results = []
  const seenIds = new Set()

  // Persisted objects from store
  const table = ctx.store?.entities.get(entityName)
  if (table) {
    for (const persistedRec of table.values()) {
      const mo = materializeContextObject(g, ctx, entityName, persistedRec)
      resolveRelationshipRefs(g, ctx, mo)
      if (includePending && ctx.deleted.has(mo)) continue
      seenIds.add(mo.id)
      results.push(mo)
    }
  }

  // Unsaved inserted objects in this context
  if (includePending) {
    for (const mo of ctx.inserted) {
      if (mo.entityName === entityName && !mo.isDeleted) {
        results.push(mo)
      }
    }
  }

  // Filter by predicate
  let filtered = results
  if (req.predicate) {
    const predObj = typeof req.predicate === 'number' ? g.objects.get(req.predicate)?.value : req.predicate
    if (predObj) {
      filtered = results.filter(mo => evaluatePredicate(mo, predObj, req.predicateArgs || [], g))
    }
  }

  // Sort by sortDescriptors
  if (Array.isArray(req.sortDescriptors) && req.sortDescriptors.length > 0) {
    filtered = sortRecords(filtered, req.sortDescriptors, g)
  }

  // Apply fetchOffset & fetchLimit
  const offset = Math.max(0, Math.trunc(Number(req.fetchOffset) || 0))
  const limit = Math.max(0, Math.trunc(Number(req.fetchLimit) || 0))
  if (offset > 0 || limit > 0) {
    const end = limit > 0 ? offset + limit : undefined
    filtered = filtered.slice(offset, end)
  }

  return filtered
}

// ============================================================================
// 6. SwiftData Engine (ModelConfiguration, ModelContainer, ModelContext, FetchDescriptor)
// ============================================================================

export function createModelConfiguration(g, opts = {}) {
  const name = typeof opts === 'string' ? opts : (opts.name || 'default')
  const state = {
    kind: 'modelConfiguration',
    name,
    isStoredInMemoryOnly: Boolean(opts?.isStoredInMemoryOnly),
    allowsSave: opts?.allowsSave !== false,
    url: opts?.url || `file:///guest/Library/Application Support/${encodeURIComponent(name)}.store`,
  }
  const ref = g.object('ModelConfiguration', state)
  state.ref = ref
  return ref
}

export function createModelContainer(g, opts = {}) {
  let name = 'default'
  let inMemoryOnly = false
  let allowsSave = true
  let configurations = []
  let schema = []

  if (typeof opts === 'string') {
    name = opts
  } else if (opts && typeof opts === 'object') {
    if (Array.isArray(opts.schema)) schema = opts.schema.slice()
    if (Array.isArray(opts.configurations) && opts.configurations.length > 0) {
      configurations = opts.configurations.map(c =>
        typeof c === 'number' ? g.objects.get(c)?.value : c
      ).filter(Boolean)
      const first = configurations[0]
      if (first) {
        name = first.name || name
        inMemoryOnly = Boolean(first.isStoredInMemoryOnly)
        allowsSave = first.allowsSave !== false
      }
    } else if (opts.configuration) {
      const c = typeof opts.configuration === 'number' ? g.objects.get(opts.configuration)?.value : opts.configuration
      if (c) {
        configurations = [c]
        name = c.name || name
        inMemoryOnly = Boolean(c.isStoredInMemoryOnly)
        allowsSave = c.allowsSave !== false
      }
    }
    if (opts.name) name = opts.name
    if (opts.isStoredInMemoryOnly !== undefined) inMemoryOnly = Boolean(opts.isStoredInMemoryOnly)
    if (opts.allowsSave !== undefined) allowsSave = Boolean(opts.allowsSave)
  }

  const store = inMemoryOnly
    ? { name, inMemoryOnly: true, nextId: 1, entities: new Map(), loaded: true }
    : ensureContainerStore(g, name, { inMemoryOnly: false })

  const state = {
    kind: 'modelContainer',
    name,
    store,
    allowsSave,
    configurations,
    schema,
    mainContextRef: 0,
    ref: 0,
  }
  const ref = g.object('ModelContainer', state)
  state.ref = ref
  state.mainContextRef = createModelContext(g, ref)
  return ref
}

export function createSwiftDataModel(g, entityName, initialFields = {}) {
  const fields = cloneFields(initialFields)
  const state = {
    kind: 'swiftDataModel',
    entityName: String(entityName || 'Model'),
    id: null,
    temporary: true,
    fields,
    context: null,
    isInserted: false,
    isUpdated: false,
    isDeleted: false,
    ref: 0,
    get(key) { return state.fields[key] },
    set(key, value) {
      state.fields[key] = value
      if (state.context && !state.isInserted && !state.isDeleted) {
        state.isUpdated = true
        state.context.updated.add(state)
      }
    },
  }
  const ref = g.object('SwiftDataModel', state)
  state.ref = ref
  return ref
}

export function createFetchDescriptor(g, opts = {}) {
  const state = {
    kind: 'fetchDescriptor',
    entityName: opts.entityName || opts.model || opts.entity || '',
    predicate: opts.predicate ?? null,
    predicateArgs: Array.isArray(opts.predicateArgs) ? opts.predicateArgs.slice() : [],
    sortBy: Array.isArray(opts.sortBy) ? opts.sortBy.slice() : (Array.isArray(opts.sortDescriptors) ? opts.sortDescriptors.slice() : []),
    fetchLimit: opts.fetchLimit ?? 0,
    fetchOffset: opts.fetchOffset ?? 0,
    includePendingChanges: opts.includePendingChanges !== false,
    ref: 0,
  }
  const ref = g.object('FetchDescriptor', state)
  state.ref = ref
  return ref
}

function resolveSwiftDataModel(g, modelOrRef) {
  if (!modelOrRef) return null
  if (typeof modelOrRef === 'number') {
    const rec = g.objects.get(modelOrRef)?.value
    if (rec && (rec.kind === 'swiftDataModel' || rec.kind === 'managedObject')) return rec
    return null
  }
  if (modelOrRef.kind === 'swiftDataModel' || modelOrRef.kind === 'managedObject') return modelOrRef
  if (typeof modelOrRef === 'object') {
    const entityName = modelOrRef.entityName || modelOrRef._entity || modelOrRef.entity || 'Model'
    const fields = modelOrRef.fields && typeof modelOrRef.fields === 'object' ? modelOrRef.fields : modelOrRef
    const ref = createSwiftDataModel(g, entityName, fields)
    return g.objects.get(ref).value
  }
  return null
}

function materializeSwiftDataModel(g, ctx, entityName, persistedRec) {
  const key = recordKey(entityName, persistedRec.id)
  let model = ctx.registered.get(key)
  if (!model) {
    const ref = createSwiftDataModel(g, entityName, persistedRec.fields)
    model = g.objects.get(ref).value
    model.id = persistedRec.id
    model.temporary = false
    model.context = ctx
    ctx.registered.set(key, model)
  } else if (!model.isUpdated && !model.isDeleted) {
    model.fields = cloneFields(persistedRec.fields)
  }
  return model
}

export function createModelContext(g, containerOrRef) {
  const container = typeof containerOrRef === 'number'
    ? g.objects.get(containerOrRef)?.value
    : containerOrRef
  const store = container?.store || ensureContainerStore(g, 'default')
  const state = {
    kind: 'modelContext',
    containerRef: container?.ref || 0,
    container: container || null,
    store,
    allowsSave: container ? container.allowsSave !== false : true,
    autosaveEnabled: true,
    nextTempId: 1,
    registered: new Map(),
    inserted: new Set(),
    updated: new Set(),
    deleted: new Set(),
    ref: 0,
    get hasChanges() {
      return state.inserted.size > 0 || state.updated.size > 0 || state.deleted.size > 0
    },
    insert(modelOrRef) {
      const model = resolveSwiftDataModel(g, modelOrRef)
      if (!model) return null
      model.context = state
      model.isDeleted = false
      state.deleted.delete(model)
      if (model.temporary || model.id == null) {
        if (model.id == null) model.id = state.nextTempId++
        model.temporary = true
        model.isInserted = true
        state.inserted.add(model)
      } else {
        state.registered.set(recordKey(model.entityName, model.id), model)
      }
      return model
    },
    delete(modelOrRef) {
      const model = resolveSwiftDataModel(g, modelOrRef)
      if (!model) return
      model.isDeleted = true
      if (state.inserted.has(model)) {
        state.inserted.delete(model)
        model.isInserted = false
        model.isUpdated = false
        return
      }
      state.updated.delete(model)
      model.isUpdated = false
      state.deleted.add(model)
    },
    deleteWhere(entityName, predicate = null, args = []) {
      const matches = state.fetch({ entityName, predicate, predicateArgs: args })
      for (const m of matches) state.delete(m)
      return matches.length
    },
    fetch(descriptorOrRef) {
      const desc = typeof descriptorOrRef === 'number'
        ? g.objects.get(descriptorOrRef)?.value
        : descriptorOrRef
      if (!desc) return []
      const entityName = desc.entityName || desc.model || desc.entity || ''
      if (!entityName) return []
      const includePending = desc.includePendingChanges !== false
      const list = []

      const table = state.store?.entities.get(entityName)
      if (table) {
        for (const rec of table.values()) {
          const model = materializeSwiftDataModel(g, state, entityName, rec)
          if (includePending && state.deleted.has(model)) continue
          list.push(model)
        }
      }
      if (includePending) {
        for (const model of state.inserted) {
          if (model.entityName === entityName && !model.isDeleted) list.push(model)
        }
      }

      let filtered = list
      if (desc.predicate != null) {
        const pred = typeof desc.predicate === 'number'
          ? g.objects.get(desc.predicate)?.value
          : desc.predicate
        filtered = list.filter(m => evaluatePredicate(m, pred, desc.predicateArgs || [], g))
      }

      const sortBy = desc.sortBy || desc.sortDescriptors
      if (Array.isArray(sortBy) && sortBy.length > 0) {
        filtered = sortRecords(filtered, sortBy, g)
      }

      const offset = Math.max(0, Math.trunc(Number(desc.fetchOffset) || 0))
      const limit = Math.max(0, Math.trunc(Number(desc.fetchLimit) || 0))
      if (offset > 0 || limit > 0) {
        filtered = filtered.slice(offset, limit > 0 ? offset + limit : undefined)
      }
      return filtered
    },
    fetchCount(descriptorOrRef) {
      return state.fetch(descriptorOrRef).length
    },
    save() {
      if (!state.allowsSave) return false
      const toInsert = [...state.inserted]
      for (const model of toInsert) {
        const permId = state.store.nextId++
        model.id = permId
        model.temporary = false
        model.isInserted = false
        model.isUpdated = false
        state.registered.set(recordKey(model.entityName, permId), model)
      }
      for (const model of toInsert) {
        const table = ensureEntityTable(state.store, model.entityName)
        table.set(model.id, {
          id: model.id,
          entity: model.entityName,
          fields: cloneFields(model.fields),
        })
      }
      state.inserted.clear()

      for (const model of [...state.updated]) {
        const table = ensureEntityTable(state.store, model.entityName)
        if (table.has(model.id)) {
          table.set(model.id, {
            id: model.id,
            entity: model.entityName,
            fields: cloneFields(model.fields),
          })
        }
        model.isUpdated = false
      }
      state.updated.clear()

      for (const model of [...state.deleted]) {
        const table = ensureEntityTable(state.store, model.entityName)
        table.delete(model.id)
        state.registered.delete(recordKey(model.entityName, model.id))
      }
      state.deleted.clear()

      g.bumpMutation?.()
      return true
    },
    rollback() {
      for (const model of [...state.inserted]) {
        model.isInserted = false
        model.isUpdated = false
        model.isDeleted = false
        model.context = null
      }
      state.inserted.clear()
      for (const model of [...state.updated]) {
        const persisted = state.store?.entities.get(model.entityName)?.get(model.id)
        if (persisted) model.fields = cloneFields(persisted.fields)
        model.isUpdated = false
      }
      state.updated.clear()
      for (const model of [...state.deleted]) {
        model.isDeleted = false
      }
      state.deleted.clear()
    },
  }
  const ref = g.object('ModelContext', state)
  state.ref = ref
  return ref
}

// ============================================================================
// 7. Swift ABI Dispatch (`swiftDataImport`)
// ============================================================================

function writeOutOrRet(g, handle) {
  if (g.x(8)) g.put(g.x(8), handle)
  g.ret(handle)
}

export function swiftDataImport(g, name) {
  if (!name.startsWith('_$s9SwiftData') &&
      !name.startsWith('_$sSo21NSPersistentContainer') &&
      !name.startsWith('_$sSo14NSFetchRequest') &&
      !name.startsWith('_$sSo11NSPredicate') &&
      !name.startsWith('_$sSo16NSSortDescriptor')) {
    return false
  }

  // Metadata accessors
  if (name.endsWith('Ma')) {
    const key = name.slice(3, -2)
    const meta = typeof g.frameworkType === 'function' ? g.frameworkType('SwiftData.' + key, 0, 8) : g.alloc(64)
    g.ret(meta, 0)
    return true
  }

  // --- ModelConfiguration ---
  if (name.includes('18ModelConfigurationV')) {
    if (name.endsWith('cfC') || name.endsWith('cfc')) {
      const cfgName = typeof g.str === 'function' ? (g.str(0) || 'default') : 'default'
      const inMem = (g.x(3) & 1) !== 0
      const allowsSave = g.x(4) === 0 ? true : (g.x(4) & 1) !== 0
      writeOutOrRet(g, createModelConfiguration(g, { name: cfgName, isStoredInMemoryOnly: inMem, allowsSave }))
      return true
    }
    const raw = g.x(20)
    const cfg = g.objects.get(raw)?.value || (raw ? g.objects.get(g.ptr(raw))?.value : null)
    if (name.includes('4name') && name.endsWith('vg')) {
      if (typeof g.retPair === 'function') g.retPair(cfg?.name || 'default')
      else g.ret(g.object('NSString', cfg?.name || 'default'))
      return true
    }
    if (name.includes('20isStoredInMemoryOnly') && name.endsWith('vg')) {
      g.ret(cfg?.isStoredInMemoryOnly ? 1 : 0)
      return true
    }
    if (name.includes('10allowsSave') && name.endsWith('vg')) {
      g.ret(cfg?.allowsSave !== false ? 1 : 0)
      return true
    }
  }

  // --- ModelContainer ---
  if (name.includes('14ModelContainerC')) {
    if (name.endsWith('cfC') || name.endsWith('cfc')) {
      const cfgRef = g.x(1) || 0
      const ref = createModelContainer(g, cfgRef ? { configuration: cfgRef } : {})
      g.reg(21, 0n) // clear Swift error register
      g.ret(ref)
      return true
    }
    if (name.includes('11mainContext') && name.endsWith('vg')) {
      const container = g.objects.get(g.x(20))?.value
      g.ret(container?.mainContextRef || 0)
      return true
    }
  }

  // --- ModelContext ---
  if (name.includes('12ModelContextC')) {
    if (name.endsWith('cfC') || name.endsWith('cfc')) {
      g.ret(createModelContext(g, g.x(0)))
      return true
    }
    const ctx = g.objects.get(g.x(20))?.value
    if (!ctx) return true
    if (name.includes('6insert')) {
      ctx.insert(g.x(0))
      return true
    }
    if (name.includes('6delete')) {
      ctx.delete(g.x(0))
      return true
    }
    if (name.includes('10fetchCount')) {
      const desc = g.x(0) ? (g.objects.get(g.x(0))?.value || g.objects.get(g.ptr(g.x(0)))?.value) : null
      g.reg(21, 0n)
      g.ret(ctx.fetchCount(desc))
      return true
    }
    if (name.includes('5fetch')) {
      const desc = g.x(0) ? (g.objects.get(g.x(0))?.value || g.objects.get(g.ptr(g.x(0)))?.value) : null
      const items = ctx.fetch(desc).map(m => m.ref)
      g.reg(21, 0n)
      g.ret(g.object('NSArray', items))
      return true
    }
    if (name.includes('4save')) {
      ctx.save()
      g.reg(21, 0n)
      return true
    }
    if (name.includes('8rollback')) {
      ctx.rollback()
      return true
    }
    if (name.includes('10hasChanges') && name.endsWith('vg')) {
      g.ret(ctx.hasChanges ? 1 : 0)
      return true
    }
    if (name.includes('15autosaveEnabled') && name.endsWith('vg')) {
      g.ret(ctx.autosaveEnabled ? 1 : 0)
      return true
    }
    if (name.includes('15autosaveEnabled') && name.endsWith('vs')) {
      ctx.autosaveEnabled = (g.x(0) & 1) !== 0
      return true
    }
  }

  // --- FetchDescriptor ---
  if (name.includes('15FetchDescriptorV')) {
    if (name.endsWith('cfC') || name.endsWith('cfc')) {
      const predRef = g.x(0) || 0
      const sortRef = g.x(1) || 0
      const meta = g.x(2) || 0
      const entityName = meta && typeof g.typeAt === 'function' ? (g.typeAt(meta)?.name || 'Model') : 'Model'
      const sortBy = sortRef && Array.isArray(g.objects.get(sortRef)?.value) ? g.objects.get(sortRef).value : []
      writeOutOrRet(g, createFetchDescriptor(g, { entityName, predicate: predRef || null, sortBy }))
      return true
    }
    const raw = g.x(20)
    const desc = g.objects.get(raw)?.value || (raw ? g.objects.get(g.ptr(raw))?.value : null)
    if (name.includes('10fetchLimit') && name.endsWith('vg')) {
      g.ret(desc?.fetchLimit || 0, desc?.fetchLimit ? 0 : 1)
      return true
    }
    if (name.includes('10fetchLimit') && name.endsWith('vs')) {
      if (desc) desc.fetchLimit = g.x(1) ? 0 : Number(BigInt.asIntN(64, g.reg(0)))
      return true
    }
    if (name.includes('11fetchOffset') && name.endsWith('vg')) {
      g.ret(desc?.fetchOffset || 0, desc?.fetchOffset ? 0 : 1)
      return true
    }
    if (name.includes('11fetchOffset') && name.endsWith('vs')) {
      if (desc) desc.fetchOffset = g.x(1) ? 0 : Number(BigInt.asIntN(64, g.reg(0)))
      return true
    }
  }

  // --- CoreData Swift overlay initializers ---
  if (name.startsWith('_$sSo21NSPersistentContainerC4name')) {
    const cName = typeof g.str === 'function' ? g.str(0) : 'default'
    g.ret(createPersistentContainerObj(g, cName))
    return true
  }
  if (name.startsWith('_$sSo14NSFetchRequestC10entityName')) {
    const eName = typeof g.str === 'function' ? g.str(0) : ''
    g.ret(createFetchRequestObj(g, eName))
    return true
  }
  if (name.startsWith('_$sSo11NSPredicateC6format')) {
    const fmt = typeof g.str === 'function' ? g.str(0) : 'TRUEPREDICATE'
    const arrRef = g.x(2) || 0
    const args = arrRef ? unwrapGuestValue(g, arrRef) : []
    g.ret(createPredicateObj(g, fmt, Array.isArray(args) ? args : []))
    return true
  }
  if (name.startsWith('_$sSo16NSSortDescriptorC3key')) {
    const key = typeof g.str === 'function' ? g.str(0) : ''
    const asc = (g.x(2) & 1) !== 0
    g.ret(createSortDescriptorObj(g, key, asc))
    return true
  }

  return false
}

// ============================================================================
// 8. ObjC Message Dispatch (`swiftDataMessage`)
// ============================================================================

function createPersistentStoreDescObj(g, urlStr) {
  return g.object('NSPersistentStoreDescription', {
    kind: 'storeDescription',
    url: urlStr || 'file:///guest/Library/Application Support/default.sqlite',
    type: 'SQLite',
    readOnly: false,
    shouldAddStoreAsynchronously: false,
  })
}

function createPersistentContainerObj(g, name, existingObj = 0) {
  const cName = String(name || 'default')
  const store = ensureContainerStore(g, cName)
  const descUrl = `file:///guest/Library/Application Support/${encodeURIComponent(cName)}.sqlite`
  const state = {
    kind: 'persistentContainer',
    name: cName,
    store,
    viewContextRef: 0,
    descriptions: [createPersistentStoreDescObj(g, descUrl)],
    modelRef: g.object('NSManagedObjectModel', { kind: 'managedObjectModel', name: cName }),
    coordinatorRef: g.object('NSPersistentStoreCoordinator', { kind: 'persistentStoreCoordinator', store }),
  }
  const ref = existingObj || g.object('NSPersistentContainer', state)
  if (existingObj) g.objects.get(existingObj).value = state
  state.ref = ref
  return ref
}

function createFetchRequestObj(g, entityName, existingObj = 0) {
  const state = {
    kind: 'fetchRequest',
    entityName: String(entityName || ''),
    entity: null,
    predicate: 0,
    sortDescriptors: [],
    fetchLimit: 0,
    fetchOffset: 0,
    fetchBatchSize: 0,
    includesPendingChanges: true,
    returnsObjectsAsFaults: false,
  }
  const ref = existingObj || g.object('NSFetchRequest', state)
  if (existingObj) g.objects.get(existingObj).value = state
  state.ref = ref
  return ref
}

function readVariadicPredicateArgs(g, format) {
  const specs = []
  for (let i = 0; i < format.length; i++) {
    if (format[i] === '%') {
      if (format[i + 1] === '%') { i++; continue }
      const m = format.slice(i).match(/^%(lld|llu|ld|lu|lf|li|@|K|d|i|u|f|g|s|c|p)/)
      if (m) {
        specs.push(m[1])
        i += m[0].length - 1
      }
    }
  }
  if (!specs.length) return []
  const args = []
  // On ARM64 Darwin, variadic args after (self, _cmd, format) sit on stack at SP + 0, 8, ...
  // Also allow callers/tests to place args in X3..X7 if stack slot isn't populated.
  let sp = 0
  try { sp = g.x('SP') } catch { sp = 0 }
  for (let idx = 0; idx < specs.length; idx++) {
    const spec = specs[idx]
    let raw = undefined
    if (idx < 5) {
      try {
        const regVal = g.x(3 + idx)
        if (regVal !== 0) raw = regVal
      } catch {}
    }
    if (raw === undefined && sp) {
      try {
        const word = g.word(sp + idx * 8)
        raw = Number(word)
      } catch {}
    }
    if (spec === 'f' || spec === 'lf' || spec === 'g') {
      try {
        const dv = new DataView(new ArrayBuffer(8))
        if (sp) {
          dv.setBigUint64(0, g.word(sp + idx * 8), true)
          args.push(dv.getFloat64(0, true))
          continue
        }
      } catch {}
      args.push(Number(raw || 0))
    } else if (spec === 'd' || spec === 'i' || spec === 'ld' || spec === 'lld' || spec === 'u' || spec === 'lu' || spec === 'llu') {
      args.push(Number(raw || 0))
    } else {
      args.push(unwrapGuestValue(g, raw ?? 0))
    }
  }
  return args
}

export function swiftDataMessage(g, obj, selectorOrName, maybeSelector) {
  const hasExplicitName = arguments.length >= 4 && typeof maybeSelector === 'string'
  const name = hasExplicitName ? selectorOrName : g.objName(obj)
  const selector = hasExplicitName ? maybeSelector : selectorOrName

  if (!isSwiftDataClass(name)) return false

  if (selector === 'alloc') {
    const isClassRef = !g.objects.has(obj)
    g.ret(g.object(name, null, isClassRef ? obj : 0))
    return true
  }

  // --- NSPredicate & NSCompoundPredicate ---
  if (name === 'NSPredicate' || name === 'NSCompoundPredicate' || name === 'NSComparisonPredicate') {
    switch (selector) {
      case 'predicateWithFormat:': {
        const fmt = readGuestString(g, g.x(2))
        const args = readVariadicPredicateArgs(g, fmt)
        g.ret(createPredicateObj(g, fmt, args))
        return true
      }
      case 'predicateWithFormat:argumentArray:': {
        const fmt = readGuestString(g, g.x(2))
        const arrRef = g.x(3)
        const rawArr = arrRef ? g.objects.get(arrRef)?.value : []
        const args = Array.isArray(rawArr) ? rawArr.map(v => unwrapGuestValue(g, v)) : []
        g.ret(createPredicateObj(g, fmt, args))
        return true
      }
      case 'predicateWithValue:': {
        g.ret(createValuePredicateObj(g, Boolean(g.x(2))))
        return true
      }
      case 'andPredicateWithSubpredicates:':
      case 'orPredicateWithSubpredicates:': {
        const arr = g.objects.get(g.x(2))?.value
        const subs = Array.isArray(arr) ? arr.map(r => g.objects.get(r)?.value).filter(Boolean) : []
        const compoundType = selector.startsWith('and') ? 1 : 2
        g.ret(g.object('NSCompoundPredicate', {
          kind: 'predicate',
          predicateKind: 'compound',
          compoundType,
          subpredicates: subs,
          format: subs.map(s => `(${s.format || ''})`).join(compoundType === 1 ? ' AND ' : ' OR '),
        }))
        return true
      }
      case 'notPredicateWithSubpredicate:': {
        const sub = g.objects.get(g.x(2))?.value
        g.ret(g.object('NSCompoundPredicate', {
          kind: 'predicate',
          predicateKind: 'compound',
          compoundType: 0,
          subpredicates: sub ? [sub] : [],
          format: `NOT (${sub?.format || ''})`,
        }))
        return true
      }
      case 'evaluateWithObject:': {
        const pred = g.objects.get(obj)?.value
        const target = unwrapGuestValue(g, g.x(2))
        g.ret(evaluatePredicateState(pred, target, g) ? 1 : 0)
        return true
      }
      case 'predicateFormat': {
        const pred = g.objects.get(obj)?.value
        g.ret(g.object('NSString', pred?.format || ''))
        return true
      }
      case 'compoundPredicateType': {
        const pred = g.objects.get(obj)?.value
        g.ret(pred?.compoundType ?? 0)
        return true
      }
      case 'subpredicates': {
        const pred = g.objects.get(obj)?.value
        g.ret(g.object('NSArray', pred?.subpredicates || []))
        return true
      }
    }
    return false
  }

  // --- NSSortDescriptor ---
  if (name === 'NSSortDescriptor') {
    switch (selector) {
      case 'sortDescriptorWithKey:ascending:': {
        const key = readGuestString(g, g.x(2))
        const asc = Boolean(g.x(3))
        g.ret(createSortDescriptorObj(g, key, asc))
        return true
      }
      case 'sortDescriptorWithKey:ascending:selector:': {
        const key = readGuestString(g, g.x(2))
        const asc = Boolean(g.x(3))
        const sel = readGuestString(g, g.x(4))
        g.ret(createSortDescriptorObj(g, key, asc, sel))
        return true
      }
      case 'initWithKey:ascending:': {
        const key = readGuestString(g, g.x(2))
        const asc = Boolean(g.x(3))
        g.objects.get(obj).value = { kind: 'sortDescriptor', key, ascending: asc, selector: null }
        g.ret(obj)
        return true
      }
      case 'initWithKey:ascending:selector:': {
        const key = readGuestString(g, g.x(2))
        const asc = Boolean(g.x(3))
        const sel = readGuestString(g, g.x(4))
        g.objects.get(obj).value = { kind: 'sortDescriptor', key, ascending: asc, selector: sel }
        g.ret(obj)
        return true
      }
      case 'key': {
        const sd = g.objects.get(obj)?.value
        g.ret(sd?.key != null ? g.object('NSString', sd.key) : 0)
        return true
      }
      case 'ascending': {
        const sd = g.objects.get(obj)?.value
        g.ret(sd?.ascending ? 1 : 0)
        return true
      }
      case 'selector': {
        const sd = g.objects.get(obj)?.value
        g.ret(sd?.selector ? g.object('NSString', sd.selector) : 0)
        return true
      }
      case 'reversedSortDescriptor': {
        const sd = g.objects.get(obj)?.value
        g.ret(createSortDescriptorObj(g, sd?.key || null, !sd?.ascending, sd?.selector || null))
        return true
      }
      case 'compareObject:toObject:': {
        const sd = g.objects.get(obj)?.value
        const a = unwrapGuestValue(g, g.x(2))
        const b = unwrapGuestValue(g, g.x(3))
        const cmp = compareByDescriptor(a, b, sd, g)
        g.ret(BigInt.asUintN(64, BigInt(cmp < 0 ? -1 : (cmp > 0 ? 1 : 0))))
        return true
      }
    }
    return false
  }

  // --- NSPersistentStoreDescription ---
  if (name === 'NSPersistentStoreDescription') {
    if (selector === 'persistentStoreDescriptionWithURL:') {
      g.ret(createPersistentStoreDescObj(g, readGuestString(g, g.x(2))))
      return true
    }
    if (selector === 'initWithURL:') {
      g.objects.get(obj).value = { kind: 'storeDescription', url: readGuestString(g, g.x(2)), type: 'SQLite', readOnly: false }
      g.ret(obj)
      return true
    }
    const desc = g.objects.get(obj)?.value
    switch (selector) {
      case 'URL': g.ret(g.object('NSURL', desc?.url || '')); return true
      case 'setURL:': if (desc) desc.url = readGuestString(g, g.x(2)); return true
      case 'type': g.ret(g.object('NSString', desc?.type || 'SQLite')); return true
      case 'setType:': if (desc) desc.type = readGuestString(g, g.x(2)); return true
      case 'isReadOnly': g.ret(desc?.readOnly ? 1 : 0); return true
      case 'setReadOnly:': if (desc) desc.readOnly = Boolean(g.x(2)); return true
    }
    return false
  }

  // --- NSPersistentContainer ---
  if (name === 'NSPersistentContainer') {
    switch (selector) {
      case 'persistentContainerWithName:': {
        g.ret(createPersistentContainerObj(g, readGuestString(g, g.x(2))))
        return true
      }
      case 'initWithName:':
      case 'initWithName:managedObjectModel:': {
        g.ret(createPersistentContainerObj(g, readGuestString(g, g.x(2)), obj))
        return true
      }
      case 'name': {
        const c = g.objects.get(obj)?.value
        g.ret(g.object('NSString', c?.name || ''))
        return true
      }
      case 'viewContext': {
        const c = g.objects.get(obj)?.value
        if (!c) { g.ret(0); return true }
        if (!c.viewContextRef) {
          const ctx = createContextState(g, c.store, 2)
          ctx.coordinatorRef = c.coordinatorRef
          c.viewContextRef = ctx.ref
        }
        g.ret(c.viewContextRef)
        return true
      }
      case 'newBackgroundContext': {
        const c = g.objects.get(obj)?.value
        if (!c) { g.ret(0); return true }
        const ctx = createContextState(g, c.store, 1)
        ctx.coordinatorRef = c.coordinatorRef
        g.ret(ctx.ref)
        return true
      }
      case 'loadPersistentStoresWithCompletionHandler:': {
        const c = g.objects.get(obj)?.value
        const block = g.x(2)
        if (c) c.store.loaded = true
        const descRef = c?.descriptions?.[0] || createPersistentStoreDescObj(g, '')
        if (block) {
          invokeGuestBlock(g, retainGuestBlock(g, block), descRef, 0)
        }
        return true
      }
      case 'persistentStoreDescriptions': {
        const c = g.objects.get(obj)?.value
        g.ret(g.object('NSArray', [...(c?.descriptions || [])]))
        return true
      }
      case 'setPersistentStoreDescriptions:': {
        const c = g.objects.get(obj)?.value
        const arr = g.objects.get(g.x(2))?.value
        if (c && Array.isArray(arr)) c.descriptions = arr.slice()
        return true
      }
      case 'managedObjectModel': {
        g.ret(g.objects.get(obj)?.value?.modelRef || 0)
        return true
      }
      case 'persistentStoreCoordinator': {
        g.ret(g.objects.get(obj)?.value?.coordinatorRef || 0)
        return true
      }
    }
    return false
  }

  // --- NSManagedObjectContext ---
  if (name === 'NSManagedObjectContext') {
    if (selector === 'initWithConcurrencyType:' || selector === 'init') {
      const cType = selector === 'initWithConcurrencyType:' ? Number(g.x(2)) : 2
      const store = ensureContainerStore(g, 'default')
      const ctx = createContextState(g, store, cType, obj)
      g.ret(ctx.ref)
      return true
    }
    const ctx = g.objects.get(obj)?.value
    if (!ctx) return false
    switch (selector) {
      case 'concurrencyType':
        g.ret(ctx.concurrencyType ?? 2)
        return true
      case 'persistentStoreCoordinator':
        g.ret(ctx.coordinatorRef || 0)
        return true
      case 'setPersistentStoreCoordinator:': {
        const coordRef = g.x(2)
        ctx.coordinatorRef = coordRef
        const coord = g.objects.get(coordRef)?.value
        if (coord?.store) ctx.store = coord.store
        return true
      }
      case 'insertObject:': {
        const mo = g.objects.get(g.x(2))?.value
        if (mo) contextInsertObject(ctx, mo)
        return true
      }
      case 'deleteObject:': {
        const mo = g.objects.get(g.x(2))?.value
        if (mo) contextDeleteObject(ctx, mo)
        return true
      }
      case 'save:': {
        const errPtr = g.x(2)
        if (errPtr) g.put(errPtr, 0)
        const ok = contextSave(g, ctx)
        g.ret(ok ? 1 : 0)
        return true
      }
      case 'executeFetchRequest:error:': {
        const req = g.objects.get(g.x(2))?.value
        const errPtr = g.x(3)
        if (errPtr) g.put(errPtr, 0)
        const items = contextExecuteFetch(g, ctx, req).map(mo => mo.ref)
        g.ret(g.object('NSArray', items))
        return true
      }
      case 'countForFetchRequest:error:': {
        const req = g.objects.get(g.x(2))?.value
        const errPtr = g.x(3)
        if (errPtr) g.put(errPtr, 0)
        const count = contextExecuteFetch(g, ctx, req).length
        g.ret(count)
        return true
      }
      case 'hasChanges':
        g.ret((ctx.inserted.size > 0 || ctx.updated.size > 0 || ctx.deleted.size > 0) ? 1 : 0)
        return true
      case 'insertedObjects':
        g.ret(g.object('NSSet', [...ctx.inserted].map(mo => mo.ref)))
        return true
      case 'updatedObjects':
        g.ret(g.object('NSSet', [...ctx.updated].map(mo => mo.ref)))
        return true
      case 'deletedObjects':
        g.ret(g.object('NSSet', [...ctx.deleted].map(mo => mo.ref)))
        return true
      case 'registeredObjects':
        g.ret(g.object('NSSet', [...ctx.registered.values(), ...ctx.inserted].map(mo => mo.ref)))
        return true
      case 'rollback':
        contextRollback(ctx)
        return true
      case 'reset':
        contextReset(ctx)
        return true
      case 'performBlock:': {
        const block = retainGuestBlock(g, g.x(2))
        if (block) {
          if (Array.isArray(g.workQueue)) g.workQueue.push(() => invokeGuestBlock(g, block))
          else invokeGuestBlock(g, block)
        }
        return true
      }
      case 'performBlockAndWait:': {
        const block = retainGuestBlock(g, g.x(2))
        if (block) invokeGuestBlock(g, block)
        return true
      }
      case 'objectWithID:':
      case 'existingObjectWithID:error:': {
        const oid = g.objects.get(g.x(2))?.value
        const errPtr = selector === 'existingObjectWithID:error:' ? g.x(3) : 0
        if (errPtr) g.put(errPtr, 0)
        if (!oid) { g.ret(0); return true }
        const rec = ctx.store?.entities.get(oid.entityName)?.get(oid.id)
        if (rec) {
          g.ret(materializeContextObject(g, ctx, oid.entityName, rec).ref)
        } else {
          if (errPtr) g.put(errPtr, g.object('NSError', { domain: 'NSCocoaErrorDomain', code: 133000 }))
          g.ret(0)
        }
        return true
      }
    }
    return false
  }

  // --- NSEntityDescription ---
  if (name === 'NSEntityDescription') {
    switch (selector) {
      case 'entityForName:inManagedObjectContext:': {
        const entityName = readGuestString(g, g.x(2))
        const ctxRef = g.x(3) || 0
        g.ret(createEntityDescriptionObj(g, entityName, ctxRef))
        return true
      }
      case 'insertNewObjectForEntityForName:inManagedObjectContext:': {
        const entityName = readGuestString(g, g.x(2))
        const ctxRef = g.x(3) || 0
        const ctx = ctxRef ? g.objects.get(ctxRef)?.value : null
        const mo = createManagedObject(g, entityName, ctx)
        if (ctx) contextInsertObject(ctx, mo)
        g.ret(mo.ref)
        return true
      }
      case 'name': {
        const ent = g.objects.get(obj)?.value
        g.ret(g.object('NSString', ent?.name || ''))
        return true
      }
    }
    return false
  }

  // --- NSManagedObjectID ---
  if (name === 'NSManagedObjectID') {
    const oid = g.objects.get(obj)?.value
    switch (selector) {
      case 'URIRepresentation': g.ret(g.object('NSURL', oid?.uri || '')); return true
      case 'isTemporaryID': g.ret(oid?.temporary ? 1 : 0); return true
      case 'entity': g.ret(createEntityDescriptionObj(g, oid?.entityName || '')); return true
    }
    return false
  }

  // --- NSManagedObject ---
  if (name === 'NSManagedObject') {
    if (selector === 'initWithEntity:insertIntoManagedObjectContext:') {
      const entity = g.objects.get(g.x(2))?.value
      const ctxRef = g.x(3) || 0
      const ctx = ctxRef ? g.objects.get(ctxRef)?.value : null
      const mo = createManagedObject(g, entity?.name || 'Entity', ctx, null, obj)
      if (ctx) contextInsertObject(ctx, mo)
      g.ret(mo.ref)
      return true
    }
    if (selector === 'initWithContext:') {
      const ctxRef = g.x(2) || 0
      const ctx = ctxRef ? g.objects.get(ctxRef)?.value : null
      const mo = createManagedObject(g, name, ctx, null, obj)
      if (ctx) contextInsertObject(ctx, mo)
      g.ret(mo.ref)
      return true
    }
    const mo = g.objects.get(obj)?.value
    if (!mo) return false
    switch (selector) {
      case 'entity': g.ret(mo.entityRef); return true
      case 'objectID': g.ret(mo.objectIDRef); return true
      case 'managedObjectContext': g.ret(mo.contextRef || 0); return true
      case 'isDeleted': g.ret(mo.isDeleted ? 1 : 0); return true
      case 'isInserted': g.ret(mo.isInserted ? 1 : 0); return true
      case 'isUpdated': g.ret(mo.isUpdated ? 1 : 0); return true
      case 'valueForKey:':
      case 'primitiveValueForKey:': {
        const key = readGuestString(g, g.x(2))
        const val = key ? mo.fields[key] : undefined
        g.ret(wrapGuestValue(g, val))
        return true
      }
      case 'setValue:forKey:':
      case 'setPrimitiveValue:forKey:': {
        const valRef = g.x(2)
        const key = readGuestString(g, g.x(3))
        if (key) {
          mo.fields[key] = unwrapGuestValue(g, valRef)
          if (mo.context) contextMarkUpdated(mo.context, mo)
        }
        return true
      }
      case 'valueForKeyPath:': {
        const kp = readGuestString(g, g.x(2))
        const val = resolveKeyPath(mo, kp, g)
        g.ret(wrapGuestValue(g, val))
        return true
      }
      case 'setValue:forKeyPath:': {
        const valRef = g.x(2)
        const kp = readGuestString(g, g.x(3))
        if (kp) {
          const parts = kp.split('.')
          let cur = mo
          for (let i = 0; i < parts.length - 1; i++) {
            const fields = recordFieldMap(cur)
            if (!fields) { cur = null; break }
            if (fields[parts[i]] == null) fields[parts[i]] = Object.create(null)
            cur = fields[parts[i]]
          }
          if (cur) {
            const targetFields = recordFieldMap(cur)
            targetFields[parts[parts.length - 1]] = unwrapGuestValue(g, valRef)
            if (mo.context) contextMarkUpdated(mo.context, mo)
          }
        }
        return true
      }
      case 'changedValues': {
        const persisted = mo.temporary ? null : mo.context?.store?.entities.get(mo.entityName)?.get(mo.id)
        const diff = Object.create(null)
        for (const k of Object.keys(mo.fields)) {
          if (!persisted || persisted.fields[k] !== mo.fields[k]) diff[k] = mo.fields[k]
        }
        g.ret(g.object('NSDictionary', diff))
        return true
      }
      case 'committedValuesForKeys:': {
        const persisted = mo.temporary ? null : mo.context?.store?.entities.get(mo.entityName)?.get(mo.id)
        const keysRef = g.x(2)
        const out = Object.create(null)
        if (persisted) {
          const keys = keysRef ? unwrapGuestValue(g, keysRef) : Object.keys(persisted.fields)
          if (Array.isArray(keys)) {
            for (const k of keys) {
              if (Object.prototype.hasOwnProperty.call(persisted.fields, k)) out[k] = persisted.fields[k]
            }
          }
        }
        g.ret(g.object('NSDictionary', out))
        return true
      }
    }
    return false
  }

  // --- NSFetchRequest ---
  if (name === 'NSFetchRequest') {
    if (selector === 'fetchRequestWithEntityName:') {
      g.ret(createFetchRequestObj(g, readGuestString(g, g.x(2))))
      return true
    }
    if (selector === 'initWithEntityName:') {
      g.ret(createFetchRequestObj(g, readGuestString(g, g.x(2)), obj))
      return true
    }
    if (selector === 'init') {
      g.ret(createFetchRequestObj(g, '', obj))
      return true
    }
    const req = g.objects.get(obj)?.value
    if (!req) return false
    switch (selector) {
      case 'entityName': g.ret(g.object('NSString', req.entityName || '')); return true
      case 'setEntityName:': req.entityName = readGuestString(g, g.x(2)); return true
      case 'entity': g.ret(req.entity?.ref || (req.entityName ? createEntityDescriptionObj(g, req.entityName) : 0)); return true
      case 'setEntity:': {
        const ent = g.objects.get(g.x(2))?.value
        req.entity = ent || null
        if (ent?.name) req.entityName = ent.name
        return true
      }
      case 'predicate': g.ret(req.predicate || 0); return true
      case 'setPredicate:': req.predicate = g.x(2) || 0; return true
      case 'sortDescriptors': g.ret(g.object('NSArray', [...(req.sortDescriptors || [])])); return true
      case 'setSortDescriptors:': {
        const arr = g.objects.get(g.x(2))?.value
        req.sortDescriptors = Array.isArray(arr) ? arr.slice() : []
        return true
      }
      case 'fetchLimit': g.ret(req.fetchLimit || 0); return true
      case 'setFetchLimit:': req.fetchLimit = Math.max(0, Number(g.x(2)) || 0); return true
      case 'fetchOffset': g.ret(req.fetchOffset || 0); return true
      case 'setFetchOffset:': req.fetchOffset = Math.max(0, Number(g.x(2)) || 0); return true
      case 'fetchBatchSize': g.ret(req.fetchBatchSize || 0); return true
      case 'setFetchBatchSize:': req.fetchBatchSize = Math.max(0, Number(g.x(2)) || 0); return true
      case 'includesPendingChanges': g.ret(req.includesPendingChanges ? 1 : 0); return true
      case 'setIncludesPendingChanges:': req.includesPendingChanges = Boolean(g.x(2)); return true
      case 'returnsObjectsAsFaults': g.ret(req.returnsObjectsAsFaults ? 1 : 0); return true
      case 'setReturnsObjectsAsFaults:': req.returnsObjectsAsFaults = Boolean(g.x(2)); return true
    }
    return false
  }

  // --- SwiftData ObjC-style Messages (ModelConfiguration, ModelContainer, ModelContext, FetchDescriptor, SwiftDataModel) ---
  if (name === 'ModelConfiguration') {
    if (selector === 'initWithName:isStoredInMemoryOnly:allowsSave:') {
      const ref = createModelConfiguration(g, {
        name: readGuestString(g, g.x(2)) || 'default',
        isStoredInMemoryOnly: Boolean(g.x(3)),
        allowsSave: Boolean(g.x(4)),
      })
      g.objects.get(obj).value = g.objects.get(ref).value
      g.objects.get(obj).value.ref = obj
      g.ret(obj)
      return true
    }
    const cfg = g.objects.get(obj)?.value
    if (selector === 'name') { g.ret(g.object('NSString', cfg?.name || 'default')); return true }
    if (selector === 'isStoredInMemoryOnly') { g.ret(cfg?.isStoredInMemoryOnly ? 1 : 0); return true }
    if (selector === 'allowsSave') { g.ret(cfg?.allowsSave !== false ? 1 : 0); return true }
    return false
  }

  if (name === 'ModelContainer') {
    if (selector === 'containerWithName:' || selector === 'initWithName:') {
      const ref = createModelContainer(g, { name: readGuestString(g, g.x(2)) || 'default' })
      if (selector === 'initWithName:') {
        g.objects.get(obj).value = g.objects.get(ref).value
        g.objects.get(obj).value.ref = obj
        g.ret(obj)
      } else {
        g.ret(ref)
      }
      return true
    }
    if (selector === 'containerWithConfiguration:') {
      g.ret(createModelContainer(g, { configuration: g.x(2) }))
      return true
    }
    const c = g.objects.get(obj)?.value
    if (selector === 'mainContext') { g.ret(c?.mainContextRef || 0); return true }
    if (selector === 'name') { g.ret(g.object('NSString', c?.name || 'default')); return true }
    return false
  }

  if (name === 'ModelContext') {
    if (selector === 'initWithContainer:') {
      const ref = createModelContext(g, g.x(2))
      g.objects.get(obj).value = g.objects.get(ref).value
      g.objects.get(obj).value.ref = obj
      g.ret(obj)
      return true
    }
    const ctx = g.objects.get(obj)?.value
    if (!ctx) return false
    switch (selector) {
      case 'insert:': ctx.insert(g.x(2)); return true
      case 'delete:': ctx.delete(g.x(2)); return true
      case 'fetch:': {
        const items = ctx.fetch(g.x(2)).map(m => m.ref)
        g.ret(g.object('NSArray', items))
        return true
      }
      case 'fetchCount:': g.ret(ctx.fetchCount(g.x(2))); return true
      case 'save': g.ret(ctx.save() ? 1 : 0); return true
      case 'rollback': ctx.rollback(); return true
      case 'hasChanges': g.ret(ctx.hasChanges ? 1 : 0); return true
      case 'autosaveEnabled': g.ret(ctx.autosaveEnabled ? 1 : 0); return true
      case 'setAutosaveEnabled:': ctx.autosaveEnabled = Boolean(g.x(2)); return true
    }
    return false
  }

  if (name === 'FetchDescriptor') {
    if (selector === 'descriptorWithEntityName:') {
      g.ret(createFetchDescriptor(g, { entityName: readGuestString(g, g.x(2)) }))
      return true
    }
    const desc = g.objects.get(obj)?.value
    if (!desc) return false
    switch (selector) {
      case 'predicate': g.ret(desc.predicate || 0); return true
      case 'setPredicate:': desc.predicate = g.x(2) || 0; return true
      case 'sortBy': g.ret(g.object('NSArray', [...(desc.sortBy || [])])); return true
      case 'setSortBy:': {
        const arr = g.objects.get(g.x(2))?.value
        desc.sortBy = Array.isArray(arr) ? arr.slice() : []
        return true
      }
      case 'fetchLimit': g.ret(desc.fetchLimit || 0); return true
      case 'setFetchLimit:': desc.fetchLimit = Math.max(0, Number(g.x(2)) || 0); return true
      case 'fetchOffset': g.ret(desc.fetchOffset || 0); return true
      case 'setFetchOffset:': desc.fetchOffset = Math.max(0, Number(g.x(2)) || 0); return true
    }
    return false
  }

  if (name === 'SwiftDataModel') {
    const model = g.objects.get(obj)?.value
    if (!model) return false
    switch (selector) {
      case 'valueForKey:': {
        const key = readGuestString(g, g.x(2))
        g.ret(wrapGuestValue(g, key ? model.fields[key] : undefined))
        return true
      }
      case 'setValue:forKey:': {
        const val = unwrapGuestValue(g, g.x(2))
        const key = readGuestString(g, g.x(3))
        if (key) model.set(key, val)
        return true
      }
      case 'valueForKeyPath:': {
        g.ret(wrapGuestValue(g, resolveKeyPath(model, readGuestString(g, g.x(2)), g)))
        return true
      }
    }
    return false
  }

  return false
}
