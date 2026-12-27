// Wave 9 seeded property & fuzzing suite for json-schema-core and code-diff-core.
// This file intentionally stays self-contained: every seed, reference model and
// case counter lives here so failures are reproducible from a single test file.
import assert from 'node:assert/strict'
import test from 'node:test'
import makeJsonSchemaCore from '../runtime/wasm/json-schema-core.mjs'
import makeCodeDiff from '../runtime/wasm/code-diff-core.mjs'

const jsonCore = makeJsonSchemaCore({})
const diffCore = makeCodeDiff({})

let jsonFuzzCases = 0
let diffFuzzCases = 0

function makeRng(seed) {
  let state = seed >>> 0
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state
  }
  return {
    next,
    int: max => (max <= 0 ? 0 : next() % max),
    float: () => next() / 0x100000000,
    chance: p => next() / 0x100000000 < p,
    pick: list => list[next() % list.length],
  }
}

const parse = text => JSON.parse(text)
const isPlainObject = value =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key)
const cloneJson = value => JSON.parse(JSON.stringify(value))

function deepJsonEqual(a, b) {
  if (a === null || b === null) return a === b
  if (typeof a !== typeof b) return false
  if (typeof a === 'number') return a === b
  if (typeof a !== 'object') return a === b
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    return a.length === b.length && a.every((item, i) => deepJsonEqual(item, b[i]))
  }
  const ak = Object.keys(a)
  const bk = Object.keys(b)
  return ak.length === bk.length &&
    ak.every(key => hasOwn(b, key) && deepJsonEqual(a[key], b[key]))
}

// ---------------------------------------------------------------------------
// JSON Core helpers

function extractCanonicalObjectKeys(text) {
  let index = 0
  const orders = []
  const skipWs = () => {
    while (index < text.length && (text[index] === ' ' || text[index] === '\t' || text[index] === '\n' || text[index] === '\r')) index++
  }
  const parseString = () => {
    const start = index
    index++
    while (index < text.length) {
      if (text[index] === '\\') {
        index += 2
        continue
      }
      if (text[index] === '"') {
        index++
        break
      }
      index++
    }
    return JSON.parse(text.slice(start, index))
  }
  const parseValue = () => {
    skipWs()
    const ch = text[index]
    if (ch === '"') {
      parseString()
      return
    }
    if (ch === '{') {
      index++
      const keys = []
      skipWs()
      if (text[index] === '}') {
        index++
        orders.push(keys)
        return
      }
      for (;;) {
        skipWs()
        keys.push(parseString())
        skipWs()
        index++ // colon
        parseValue()
        skipWs()
        if (text[index] === ',') {
          index++
          continue
        }
        if (text[index] === '}') {
          index++
          break
        }
        throw new Error(`bad canonical object at ${index}: ${text.slice(index, index + 20)}`)
      }
      orders.push(keys)
      return
    }
    if (ch === '[') {
      index++
      skipWs()
      if (text[index] === ']') {
        index++
        return
      }
      for (;;) {
        parseValue()
        skipWs()
        if (text[index] === ',') {
          index++
          continue
        }
        if (text[index] === ']') {
          index++
          break
        }
        throw new Error(`bad canonical array at ${index}: ${text.slice(index, index + 20)}`)
      }
      return
    }
    while (index < text.length && text[index] !== ',' && text[index] !== ']' && text[index] !== '}') index++
  }
  parseValue()
  skipWs()
  if (index !== text.length) throw new Error(`trailing canonical text at ${index}`)
  return orders
}

function escapeJcsString(text) {
  let out = '"'
  for (const ch of text) {
    const cp = ch.codePointAt(0)
    if (ch === '"') out += '\\"'
    else if (ch === '\\') out += '\\\\'
    else if (cp === 8) out += '\\b'
    else if (cp === 12) out += '\\f'
    else if (cp === 10) out += '\\n'
    else if (cp === 13) out += '\\r'
    else if (cp === 9) out += '\\t'
    else if (cp < 0x20) out += '\\u00' + cp.toString(16).padStart(2, '0')
    else out += ch
  }
  return out + '"'
}

function referenceCanonical(value) {
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return JSON.stringify(value)
  if (typeof value === 'string') return escapeJcsString(value)
  if (Array.isArray(value)) return '[' + value.map(referenceCanonical).join(',') + ']'
  const keys = Object.keys(value).sort()
  return '{' + keys.map(key => escapeJcsString(key) + ':' + referenceCanonical(value[key])).join(',') + '}'
}

const JSON_KEYS = [
  'a', 'b', 'c', 'z', '', '0', '1', '00', '\u0000', '\u001f', 'é', '€',
  '\uE000', '\uFFFF', '😀', '\u{10000}', 'a/b', 'm~n', 'q"', 's\\', '\n', ' ', '~0', '~1',
]
const JSON_STRINGS = [
  '', 'a', 'hello', '"', '\\', '/', '\n', '\t', '\u0000', '\u001f', 'é', '€',
  '😀', '\u{10000}', '中', 'a/b', 'm~n', 'e\u0301', 'x'.repeat(24),
]
const JSON_NUMBERS = [
  0, 1, -1, 2, 42, 1.5, -123.456, 1e-7, 1e21, 1e20, 5e-324, 333333333.33333329,
  9007199254740993, 1.7976931348623157e308, -0.000001, 1000000,
]

function randomJsonValue(rng, depth = 0) {
  if (depth > 3 || rng.chance(0.42)) {
    const t = rng.int(4)
    if (t === 0) return null
    if (t === 1) return rng.chance(0.5)
    if (t === 2) return rng.pick(JSON_NUMBERS)
    return rng.pick(JSON_STRINGS)
  }
  if (rng.chance(0.42)) {
    const length = rng.int(4)
    return Array.from({ length }, () => randomJsonValue(rng, depth + 1))
  }
  const object = {}
  const count = rng.int(5)
  for (let i = 0; i < count; i++) {
    object[rng.pick(JSON_KEYS)] = randomJsonValue(rng, depth + 1)
  }
  return object
}

const hexDigit = value => value.toString(16).toUpperCase().padStart(4, '0')

function encodeJsonString(text, rng, allowAstralEscapes = true) {
  let out = '"'
  for (const ch of text) {
    const cp = ch.codePointAt(0)
    if (ch === '"') out += '\\"'
    else if (ch === '\\') out += '\\\\'
    else if (ch === '/' && rng.chance(0.15)) out += '\\/'
    else if (cp === 8) out += rng.chance(0.5) ? '\\b' : '\\u0008'
    else if (cp === 12) out += rng.chance(0.5) ? '\\f' : '\\u000C'
    else if (cp === 10) out += rng.chance(0.5) ? '\\n' : '\\u000A'
    else if (cp === 13) out += rng.chance(0.5) ? '\\r' : '\\u000D'
    else if (cp === 9) out += rng.chance(0.5) ? '\\t' : '\\u0009'
    else if (cp < 0x20) out += '\\u' + cp.toString(16).padStart(4, '0')
    else if (cp > 0xFFFF) {
      if (allowAstralEscapes && rng.chance(0.5)) {
        const hi = Math.floor((cp - 0x10000) / 0x400) + 0xD800
        const lo = ((cp - 0x10000) % 0x400) + 0xDC00
        out += '\\u' + hexDigit(hi) + '\\u' + hexDigit(lo)
      } else {
        out += ch
      }
    } else if (cp >= 0x7F && rng.chance(0.3)) {
      out += '\\u' + hexDigit(cp)
    } else if (/[A-Za-z0-9]/.test(ch) && rng.chance(0.12)) {
      out += '\\u' + hexDigit(cp)
    } else {
      out += ch
    }
  }
  return out + '"'
}

function jsonWhitespace(rng) {
  return rng.pick(['', ' ', '  ', '\t', '\n', '\r\n', ' \t\r\n '])
}

function serializeJson(value, rng, allowAstralEscapes = true) {
  const ws = () => jsonWhitespace(rng)
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return JSON.stringify(value)
  if (typeof value === 'string') return encodeJsonString(value, rng, allowAstralEscapes)
  if (Array.isArray(value)) {
    const part = value.map(item => ws() + serializeJson(item, rng, allowAstralEscapes) + ws())
    return '[' + part.join(',') + ']'
  }
  const entries = Object.keys(value).map(key =>
    ws() + encodeJsonString(key, rng, allowAstralEscapes) + ws() + ':' + ws() +
    serializeJson(value[key], rng, allowAstralEscapes) + ws(),
  )
  return '{' + entries.join(',') + '}'
}


function mutationSafeValue(value, rng) {
  if (typeof value === 'number') return rng.pick([0, 1, -1, 2, 42, 1.5, -123.456, 100, 1000000, 0.000001])
  if (Array.isArray(value)) return value.map(item => mutationSafeValue(item, rng))
  if (isPlainObject(value)) {
    const out = {}
    for (const key of Object.keys(value)) out[key] = mutationSafeValue(value[key], rng)
    return out
  }
  return value
}
function pointerFor(tokens) {
  if (tokens.length === 0) return ''
  return '/' + tokens.map(token => String(token).replace(/~/g, '~0').replace(/\//g, '~1')).join('/')
}

function collectPaths(value, tokens = [], out = []) {
  out.push({ tokens, value })
  if (Array.isArray(value)) {
    value.forEach((item, i) => collectPaths(item, tokens.concat(String(i)), out))
  } else if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      collectPaths(value[key], tokens.concat(key), out)
    }
  }
  return out
}

function parseArrayToken(token) {
  if (token === '0') return 0
  if (!/^[1-9][0-9]*$/.test(token)) return null
  const value = Number(token)
  return Number.isSafeInteger(value) ? value : null
}

function getAt(root, tokens) {
  let cur = root
  for (const token of tokens) {
    if (Array.isArray(cur)) {
      if (token === '-') return { found: false, badIndex: false }
      const idx = parseArrayToken(token)
      if (idx === null) return { found: false, badIndex: true }
      if (idx >= cur.length) return { found: false, badIndex: false }
      cur = cur[idx]
    } else if (isPlainObject(cur)) {
      if (!hasOwn(cur, token)) return { found: false, badIndex: false }
      cur = cur[token]
    } else {
      return { found: false, badIndex: false }
    }
  }
  return { found: true, value: cur, badIndex: false }
}

function addAt(root, tokens, value) {
  if (tokens.length === 0) return { ok: true, root: cloneJson(value) }
  const parentLookup = getAt(root, tokens.slice(0, -1))
  if (!parentLookup.found) {
    return { ok: false, error: parentLookup.badIndex ? 'invalid_array_index' : 'path_not_found' }
  }
  const parent = parentLookup.value
  const token = tokens[tokens.length - 1]
  if (Array.isArray(parent)) {
    if (token === '-') {
      parent.push(cloneJson(value))
      return { ok: true, root }
    }
    const idx = parseArrayToken(token)
    if (idx === null) return { ok: false, error: 'invalid_array_index' }
    if (idx > parent.length) return { ok: false, error: 'array_index_out_of_range' }
    parent.splice(idx, 0, cloneJson(value))
    return { ok: true, root }
  }
  if (isPlainObject(parent)) {
    parent[token] = cloneJson(value)
    return { ok: true, root }
  }
  return { ok: false, error: 'parent_not_container' }
}

function replaceAt(root, tokens, value) {
  if (tokens.length === 0) return { ok: true, root: cloneJson(value) }
  const parentLookup = getAt(root, tokens.slice(0, -1))
  if (!parentLookup.found) {
    return { ok: false, error: parentLookup.badIndex ? 'invalid_array_index' : 'path_not_found' }
  }
  const parent = parentLookup.value
  const token = tokens[tokens.length - 1]
  if (Array.isArray(parent)) {
    const idx = parseArrayToken(token)
    if (idx === null) return { ok: false, error: 'invalid_array_index' }
    if (idx >= parent.length) return { ok: false, error: 'array_index_out_of_range' }
    parent[idx] = cloneJson(value)
    return { ok: true, root }
  }
  if (isPlainObject(parent)) {
    if (!hasOwn(parent, token)) return { ok: false, error: 'path_not_found' }
    parent[token] = cloneJson(value)
    return { ok: true, root }
  }
  return { ok: false, error: 'parent_not_container' }
}

function removeAt(root, tokens) {
  if (tokens.length === 0) return { ok: false, error: 'cannot_remove_root' }
  const parentLookup = getAt(root, tokens.slice(0, -1))
  if (!parentLookup.found) {
    return { ok: false, error: parentLookup.badIndex ? 'invalid_array_index' : 'path_not_found' }
  }
  const parent = parentLookup.value
  const token = tokens[tokens.length - 1]
  if (Array.isArray(parent)) {
    const idx = parseArrayToken(token)
    if (idx === null) return { ok: false, error: 'invalid_array_index' }
    if (idx >= parent.length) return { ok: false, error: 'array_index_out_of_range' }
    const removed = parent.splice(idx, 1)[0]
    return { ok: true, root, removed }
  }
  if (isPlainObject(parent)) {
    if (!hasOwn(parent, token)) return { ok: false, error: 'path_not_found' }
    const removed = parent[token]
    delete parent[token]
    return { ok: true, root, removed }
  }
  return { ok: false, error: 'parent_not_container' }
}

function isProperPrefix(a, b) {
  return a.length < b.length && a.every((token, i) => token === b[i])
}

// Independent RFC 6902 reference model. Every operation runs on a clone, so a
// failure can never leak a partially mutated document.
function applyOpRef(doc, op) {
  const root = cloneJson(doc)
  const path = op.path === '' ? [] : op.path.slice(1).split('/').map(t => t.replace(/~1/g, '/').replace(/~0/g, '~'))
  if (op.op === 'add') return addAt(root, path, op.value)
  if (op.op === 'replace') return replaceAt(root, path, op.value)
  if (op.op === 'remove') return removeAt(root, path)
  if (op.op === 'test') {
    const lookup = getAt(root, path)
    if (!lookup.found) return { ok: false, error: 'test_failed' }
    return deepJsonEqual(lookup.value, op.value)
      ? { ok: true, root }
      : { ok: false, error: 'test_failed' }
  }
  if (op.op === 'move' || op.op === 'copy') {
    const from = op.from === '' ? [] : op.from.slice(1).split('/').map(t => t.replace(/~1/g, '/').replace(/~0/g, '~'))
    const lookup = getAt(root, from)
    if (!lookup.found) return { ok: false, error: 'path_not_found' }
    if (op.op === 'move') {
      if (isProperPrefix(from, path)) return { ok: false, error: 'move_into_child' }
      const removed = removeAt(root, from)
      if (!removed.ok) return removed
      const movedValue = removed.removed === undefined ? lookup.value : removed.removed
      return addAt(removed.root, path, movedValue)
    }
    return addAt(root, path, lookup.value)
  }
  return { ok: false, error: 'unknown_operation' }
}

// ---------------------------------------------------------------------------
// Draft-07 reference validator for the subset implemented by json-schema-core.

function schemaTypeMatches(instance, type) {
  if (type === 'null') return instance === null
  if (type === 'boolean') return typeof instance === 'boolean'
  if (type === 'string') return typeof instance === 'string'
  if (type === 'array') return Array.isArray(instance)
  if (type === 'object') return isPlainObject(instance)
  if (type === 'number') return typeof instance === 'number' && Number.isFinite(instance)
  if (type === 'integer') return typeof instance === 'number' && Number.isInteger(instance)
  return false
}

function validateSchemaRef(instance, schema) {
  if (schema === true) return true
  if (schema === false) return false
  if (!isPlainObject(schema)) return false
  let ok = true

  if (hasOwn(schema, 'type')) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    if (!types.some(type => schemaTypeMatches(instance, type))) ok = false
  }
  if (hasOwn(schema, 'enum') && Array.isArray(schema.enum)) {
    if (!schema.enum.some(candidate => deepJsonEqual(instance, candidate))) ok = false
  }
  if (hasOwn(schema, 'const') && !deepJsonEqual(instance, schema.const)) ok = false

  if (isPlainObject(instance)) {
    if (hasOwn(schema, 'required') && Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (typeof key === 'string' && !hasOwn(instance, key)) ok = false
      }
    }
    const props = isPlainObject(schema.properties) ? schema.properties : null
    if (props) {
      for (const key of Object.keys(props)) {
        if (hasOwn(instance, key) && !validateSchemaRef(instance[key], props[key])) ok = false
      }
    }
    if (hasOwn(schema, 'additionalProperties')) {
      const additional = schema.additionalProperties
      for (const key of Object.keys(instance)) {
        if (props && hasOwn(props, key)) continue
        if (additional === false) ok = false
        else if (additional !== true && !validateSchemaRef(instance[key], additional)) ok = false
      }
    }
  }

  if (Array.isArray(instance)) {
    if (hasOwn(schema, 'items')) {
      const items = schema.items
      if (Array.isArray(items)) {
        const limit = Math.min(instance.length, items.length)
        for (let i = 0; i < limit; i++) {
          if (!validateSchemaRef(instance[i], items[i])) ok = false
        }
        if (hasOwn(schema, 'additionalItems')) {
          const additional = schema.additionalItems
          for (let i = limit; i < instance.length; i++) {
            if (additional === false) ok = false
            else if (additional !== true && !validateSchemaRef(instance[i], additional)) ok = false
          }
        }
      } else {
        for (const item of instance) {
          if (!validateSchemaRef(item, items)) ok = false
        }
      }
    }
    if (typeof schema.minItems === 'number' && instance.length < schema.minItems) ok = false
    if (typeof schema.maxItems === 'number' && instance.length > schema.maxItems) ok = false
  }

  if (typeof instance === 'string') {
    const length = [...instance].length
    if (typeof schema.minLength === 'number' && length < schema.minLength) ok = false
    if (typeof schema.maxLength === 'number' && length > schema.maxLength) ok = false
  }

  if (typeof instance === 'number') {
    if (typeof schema.minimum === 'number' && instance < schema.minimum) ok = false
    if (typeof schema.maximum === 'number' && instance > schema.maximum) ok = false
  }

  if (hasOwn(schema, 'allOf') && Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) if (!validateSchemaRef(instance, sub)) ok = false
  }
  if (hasOwn(schema, 'anyOf') && Array.isArray(schema.anyOf)) {
    if (!schema.anyOf.some(sub => validateSchemaRef(instance, sub))) ok = false
  }
  if (hasOwn(schema, 'oneOf') && Array.isArray(schema.oneOf)) {
    const matches = schema.oneOf.filter(sub => validateSchemaRef(instance, sub)).length
    if (matches !== 1) ok = false
  }
  return ok
}

function runSchemaCore(instance, schema) {
  return parse(jsonCore.json_schema_validate(JSON.stringify(instance), JSON.stringify(schema)))
}

function schemaBooleanCore(instance, schema) {
  return jsonCore.json_schema_valid(JSON.stringify(instance), JSON.stringify(schema))
}

// ===========================================================================
// json-schema-core: RFC 8259 validation

test('RFC 8259 validation agrees with JSON.parse on seeded valid and malformed documents', () => {
  const rng = makeRng(0x8259_0001)

  // Explicit valid/malformed/unicode/nested corpus first.
  const validCorpus = [
    '{}', '[]', '""', '"plain"', 'true', 'false', 'null', '-0', '0', '1.5e-3',
    '[1,true,null,"x",{"a":[]}]', ' \t\r\n 123 \n', '"\\u0000"',
    '"\\uD834\\uDD1E"', '"\\uD83D\\uDE00"', '"€😀"', '{"a":1,"a":2}',
    '1e308', '5e-324', '{"nested":{"a":[{"b":false}]}}',
    '[[[[[[[[[[0]]]]]]]]]]',
    '{"a":{"b":{"c":{"d":{"e":[1,2,{"f":"g"}]}}}}}',
    '{"a/b":{"m~n":[true,false,null]}}',
    '['.repeat(40) + ']'.repeat(40),
  ]
  const malformedCorpus = [
    '', '   ', '{', '}', '[', ']', '[1,]', '{"a":1,}', '{"a"}', '{"a":}',
    '{"a":1 "b":2}', '[1 2]', '{a:1}', "{'a':1}", '"unterminated',
    '"a\nb"', '"a\tb"', '"\\x"', '"\\u12"', '"\\u12G4"', '"\\uD834\\u12"',
    '"\\uD834\\u12G4"', '01', '-01', '+1', '.5', '1.', '1e',
    '1e+', 'NaN', 'Infinity', '-Infinity', 'undefined', 'tru', 'fals', 'nul',
    'truefalse', '{"a":1} extra', '\uFEFF{}', '\f', '\v', '1e',
    '{"a":1,"b":[1,2,3,],"c":4}', '[[[[[', ']]]]]', '{"":}', '{"a" 1}',
  ]
  for (const input of [...validCorpus, ...malformedCorpus]) {
    let parseOk = true
    try { JSON.parse(input) } catch { parseOk = false }
    assert.equal(jsonCore.json_validate(input), parseOk, `corpus agreement: ${JSON.stringify(input.slice(0, 80))}`)
    const report = parse(jsonCore.json_validate_report(input))
    assert.equal(report.ok, parseOk)
    assert.equal(report.valid, parseOk)
    if (!parseOk) {
      assert.equal(typeof report.error, 'string')
      assert.ok(report.error.length > 0)
      assert.ok(report.byte <= Buffer.byteLength(input, 'utf8'))
      assert.ok(report.line >= 1 && report.col >= 1)
    }
  }

  // Only BMP escapes / raw astral characters in malformed-mutation sources:
  // this avoids generating the engine's documented stricter rejects (lone
  // surrogate escapes and non-finite overflow) while still fuzzing escapes.
  const mutationChars = ['{', '}', '[', ']', ',', ':', '"', '\\', '/', 'x', 'y', 'w', ' ', '\n', '\t', '+', '-', '.']
  const validValueCount = 120
  for (let trial = 0; trial < validValueCount; trial++) {
    const value = randomJsonValue(rng, 0)
    const text = jsonWhitespace(rng) + serializeJson(value, rng, true) + jsonWhitespace(rng)
    let parseOk = true
    let parsed
    try { parsed = JSON.parse(text) } catch { parseOk = false }
    assert.equal(parseOk, true, `generated valid JSON parses: ${JSON.stringify(text.slice(0, 100))}`)
    assert.equal(jsonCore.json_validate(text), true, `generated valid JSON accepted: ${JSON.stringify(text.slice(0, 100))}`)
    assert.deepEqual(parsed, value)
    const report = parse(jsonCore.json_validate_report(text))
    assert.deepEqual(report, { ok: true, valid: true })
    jsonFuzzCases++

    // Mutate an ASCII/BMP-only representation to generate malformed variants.
    const source = serializeJson(mutationSafeValue(value, rng), rng, false)
    for (let mutation = 0; mutation < 2; mutation++) {
      let mutated = source
      const mode = rng.int(6)
      if (mutated.length === 0) {
        mutated = rng.pick(mutationChars)
      } else if (mode === 0) {
        const at = rng.int(mutated.length)
        mutated = mutated.slice(0, at) + mutated.slice(at + 1)
      } else if (mode === 1) {
        const at = rng.int(mutated.length + 1)
        mutated = mutated.slice(0, at) + rng.pick(mutationChars) + mutated.slice(at)
      } else if (mode === 2) {
        const at = rng.int(mutated.length)
        mutated = mutated.slice(0, at) + rng.pick(mutationChars) + mutated.slice(at + 1)
      } else if (mode === 3) {
        mutated = mutated.slice(0, rng.int(mutated.length + 1))
      } else if (mode === 4) {
        const at = rng.int(mutated.length)
        mutated = mutated.slice(0, at) + mutated[at] + mutated.slice(at)
      } else {
        const at = rng.int(Math.max(0, mutated.length - 1))
        if (at + 1 < mutated.length) {
          mutated = mutated.slice(0, at) + mutated[at + 1] + mutated[at] + mutated.slice(at + 2)
        }
      }
      let mutationParseOk = true
      try { JSON.parse(mutated) } catch { mutationParseOk = false }
      const engineOk = jsonCore.json_validate(mutated)
      assert.equal(
        engineOk,
        mutationParseOk,
        `mutation agreement trial=${trial} mutation=${mutation} text=${JSON.stringify(mutated.slice(0, 120))}`,
      )
      const mutationReport = parse(jsonCore.json_validate_report(mutated))
      assert.equal(mutationReport.ok, mutationParseOk)
      assert.equal(mutationReport.valid, mutationParseOk)
      if (!mutationParseOk) {
        assert.equal(typeof mutationReport.error, 'string')
        assert.ok(mutationReport.error.length > 0)
        assert.ok(mutationReport.byte <= Buffer.byteLength(mutated, 'utf8'))
        assert.ok(mutationReport.line >= 1 && mutationReport.col >= 1)
      }
      jsonFuzzCases++
    }
  }

  // Engine's documented stricter-than-JSON.parse rejections.
  for (const input of ['"\\uD800"', '"\\uDC00"', '"\\uD83D\\u0041"', '1e309', '-1e309', '['.repeat(300) + ']'.repeat(300)]) {
    assert.equal(jsonCore.json_validate(input), false, `stricter reject ${input}`)
    assert.equal(jsonCore.json_validate_report(input).includes('"ok":false'), true)
  }
  // Invalid UTF-8 byte sequences are rejected independently of JSON.parse.
  for (const bytes of [
    [34, 192, 175, 34], [34, 237, 160, 128, 34], [34, 244, 144, 128, 128, 34],
    [34, 128, 34], [255], [123, 34, 97, 34, 58, 34, 192, 175, 34, 125],
  ]) {
    assert.equal(jsonCore.json_validate(Uint8Array.from(bytes)), false, `invalid utf8 ${bytes}`)
  }
  assert.equal(jsonCore.json_validate(Uint8Array.from([34, 0xF0, 0x9F, 0x98, 0x80, 34])), true)
})

// ===========================================================================
// json-schema-core: RFC 8785 JCS

test('RFC 8785 canonicalization is idempotent, semantically equivalent and key-sorted', () => {
  const rng = makeRng(0x8785_0002)

  // RFC 8785 sample from the specification.
  const rfcSample = `{
    "numbers": [333333333.33333329, 1E30, 4.50, 2e-3, 0.000000000000000000000000001],
    "string": "\\u20ac$\\u000F\\nA'B\\"\\\\\\\\\\"/",
    "literals": [null, true, false]
  }`
  const expectedSample = '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"€$\\u000f\\nA\'B\\"\\\\\\\\\\"/"}'
  assert.equal(jsonCore.json_canonical(rfcSample), expectedSample)
  assert.equal(jsonCore.json_canonical(expectedSample), expectedSample)

  // UTF-16 code-unit key ordering, including astral vs BMP and escaped keys.
  const keyOrderInput = '{"\\uE000":1,"\\uD83D\\uDE00":2,"\\uD7FF":3,"\\uD800\\uDC00":4,"\\uFFFF":5,"a":6,"":7,"a\\u0000":8,"a":9,"1":10,"10":11,"2":12,"~":13,"/":14}'
  const keyOrderCanonical = jsonCore.json_canonical(keyOrderInput)
  assert.equal(keyOrderCanonical, referenceCanonical(JSON.parse(keyOrderInput)))
  assert.deepEqual(
    Object.keys(JSON.parse(keyOrderCanonical)).sort(),
    Object.keys(JSON.parse(keyOrderInput)).sort(),
  )

  const canonicalDocs = 120
  for (let trial = 0; trial < canonicalDocs; trial++) {
    const value = randomJsonValue(rng, 0)
    const text = jsonWhitespace(rng) + serializeJson(value, rng, true) + jsonWhitespace(rng)
    const parsed = JSON.parse(text)
    const canonical = jsonCore.json_canonical(text)
    const expected = referenceCanonical(parsed)
    assert.equal(canonical, expected, `canonical trial ${trial}`)
    // Idempotency: canonicalizing canonical output must be a fixed point.
    assert.equal(jsonCore.json_canonical(canonical), canonical, `idempotency trial ${trial}`)
    // Semantic equivalence: reparsing preserves the value.
    assert.deepEqual(JSON.parse(canonical), JSON.parse(text), `semantics trial ${trial}`)
    // Key ordering: every object literal in the canonical text is emitted
    // in ascending UTF-16 code unit order (inspected from the text itself so
    // JS integer-key enumeration order cannot mask a violation).
    for (const keys of extractCanonicalObjectKeys(canonical)) {
      for (let i = 1; i < keys.length; i++) {
        assert.ok(keys[i - 1] <= keys[i], `key order trial ${trial}: ${JSON.stringify(keys)}`)
      }
    }
    assert.equal(jsonCore.json_canonical(canonical), canonical)
    jsonFuzzCases++
  }

  // Number canonicalization fuzz across the full IEEE-754 normal range.
  const numberCases = 100
  for (let trial = 0; trial < numberCases; trial++) {
    const factor = rng.float() * 2 - 1
    const exponent = rng.int(620) - 310
    const value = factor * 10 ** exponent
    if (!Number.isFinite(value)) continue
    const text = JSON.stringify(value)
    assert.equal(jsonCore.json_canonical(text), JSON.stringify(value), `number trial ${trial} value=${value}`)
    jsonFuzzCases++
  }

  // Explicit escapes, -0, duplicate keys and invalid input diagnostics.
  assert.equal(jsonCore.json_canonical('-0'), '0')
  assert.equal(jsonCore.json_canonical('1.0'), '1')
  assert.equal(jsonCore.json_canonical('{"a":1,"a":2,"b":null}'), '{"a":2,"b":null}')
  assert.equal(jsonCore.json_canonical('"\\u001F\\b\\f\\n\\r\\t\\/\\"\\\\"'), '"\\u001f\\b\\f\\n\\r\\t/\\"\\\\"')
  const bad = parse(jsonCore.json_canonical('{"a":}'))
  assert.equal(bad.ok, false)
  assert.equal(bad.error, 'unexpected_token')
})

// ===========================================================================
// json-schema-core: RFC 6901 JSON Pointer

test('RFC 6901 JSON Pointer fuzz resolves ~0/~1 escapes, array indexes and missing paths', () => {
  const rng = makeRng(0x6901_0003)

  // RFC 6901 examples.
  const doc = {
    foo: ['bar', 'baz'],
    '': 0,
    'a/b': 1,
    'c%d': 2,
    'e^f': 3,
    'g|h': 4,
    'i\\j': 5,
    'k"l': 6,
    ' ': 7,
    'm~n': 8,
    nested: { nil: null },
    '😀': 'emoji',
  }
  const docText = JSON.stringify(doc)
  const examples = [
    ['', doc], ['/foo', ['bar', 'baz']], ['/foo/0', 'bar'], ['/foo/1', 'baz'],
    ['/', 0], ['/a~1b', 1], ['/c%d', 2], ['/e^f', 3], ['/g|h', 4], ['/i\\j', 5],
    ['/k"l', 6], ['/ ', 7], ['/m~0n', 8], ['/nested/nil', null], ['/😀', 'emoji'],
  ]
  for (const [pointer, expected] of examples) {
    const result = parse(jsonCore.json_pointer_get(docText, pointer))
    assert.deepEqual(result, { ok: true, found: true, value: expected }, `pointer ${pointer}`)
    assert.equal(jsonCore.json_pointer_has(docText, pointer), true)
  }
  assert.deepEqual(parse(jsonCore.json_pointer_get(docText, '/a~01b')), { ok: true, found: false })
  assert.deepEqual(parse(jsonCore.json_pointer_get(docText, '/foo/2')), { ok: true, found: false })
  for (const pointer of ['/foo/01', '/foo/-1', '/foo/+1']) {
    const result = parse(jsonCore.json_pointer_get(docText, pointer))
    assert.equal(result.ok, false)
    assert.equal(result.error, 'invalid_array_index')
    assert.equal(jsonCore.json_pointer_has(docText, pointer), false)
  }
  for (const pointer of ['foo', '/a~2b', '/a~', '#/foo', '/~']) {
    const result = parse(jsonCore.json_pointer_get(docText, pointer))
    assert.equal(result.ok, false)
    assert.equal(result.error, 'invalid_pointer')
    assert.equal(jsonCore.json_pointer_has(docText, pointer), false)
  }

  const rootKeys = ['a', 'a/b', 'm~n', '', '~0', '~1', '😀', 'q"', 's\\', '0']
  const pointerKeys = Array.from(new Set(rootKeys))
  const pointerTrials = 90
  for (let trial = 0; trial < pointerTrials; trial++) {
    const document = {}
    for (let i = 0; i < 3; i++) {
      const key = rng.pick(pointerKeys)
      if (!hasOwn(document, key)) document[key] = randomJsonValue(rng, 1)
    }
    document.arr = Array.from({ length: rng.int(5) }, () => randomJsonValue(rng, 1))
    document.nested = { 'x/y': { '~z': [randomJsonValue(rng, 1), { deep: true }] } }
    const text = JSON.stringify(document)
    const paths = collectPaths(document)

    // Random existing paths (root, arrays, objects, ~ and / escapes).
    for (let pickIndex = 0; pickIndex < 3; pickIndex++) {
      const path = rng.pick(paths)
      const pointer = pointerFor(path.tokens)
      const result = parse(jsonCore.json_pointer_get(text, pointer))
      assert.equal(result.ok, true, `trial ${trial} pointer ${pointer}`)
      assert.equal(result.found, true, `trial ${trial} found ${pointer}`)
      assert.deepEqual(result.value, path.value, `trial ${trial} value ${pointer}`)
      assert.equal(jsonCore.json_pointer_has(text, pointer), true, `trial ${trial} has ${pointer}`)
      jsonFuzzCases++
    }

    // Missing paths: missing object member, out-of-range array index, scalar.
    assert.deepEqual(parse(jsonCore.json_pointer_get(text, '/__missing__')), { ok: true, found: false })
    assert.equal(jsonCore.json_pointer_has(text, '/__missing__'), false)
    const arrayLen = document.arr.length
    const outPointer = `/arr/${arrayLen + 1}`
    assert.deepEqual(parse(jsonCore.json_pointer_get(text, outPointer)), { ok: true, found: false })
    assert.equal(jsonCore.json_pointer_has(text, outPointer), false)
    const objectPaths = paths.filter(p => isPlainObject(p.value))
    const objectPath = rng.pick(objectPaths)
    const deepMissing = pointerFor(objectPath.tokens.concat('__missing_child__'))
    assert.deepEqual(parse(jsonCore.json_pointer_get(text, deepMissing)), { ok: true, found: false })
    assert.equal(jsonCore.json_pointer_has(text, deepMissing), false)
    jsonFuzzCases++

    // Invalid array indexes and pointers.
    const badIndexPointer = pointerFor(['arr', rng.pick(['01', '00', '-1', '+1', '1x'])])
    const badIndex = parse(jsonCore.json_pointer_get(text, badIndexPointer))
    assert.equal(badIndex.ok, false)
    assert.equal(badIndex.error, 'invalid_array_index')
    assert.equal(jsonCore.json_pointer_has(text, badIndexPointer), false)
    const badPointer = rng.pick(['arr', '#/arr/0', '/a~2b', '/arr~', '/~', 'a/b'])
    const invalid = parse(jsonCore.json_pointer_get(text, badPointer))
    assert.equal(invalid.ok, false)
    assert.equal(invalid.error, 'invalid_pointer')
    assert.equal(jsonCore.json_pointer_has(text, badPointer), false)
    jsonFuzzCases++
  }

  // Malformed document parse propagation.
  const badDoc = parse(jsonCore.json_pointer_get('{bad', '/a'))
  assert.equal(badDoc.ok, false)
  assert.equal(badDoc.found, false)
  assert.equal(badDoc.error, 'expected_property_name')
  assert.equal(jsonCore.json_pointer_has('{bad', '/a'), false)
})

// ===========================================================================
// json-schema-core: RFC 6902 JSON Patch

test('RFC 6902 JSON Patch fuzz agrees with reference semantics and is atomic on failure', () => {
  const rng = makeRng(0x6902_0004)
  const operationKinds = ['add', 'remove', 'replace', 'move', 'copy', 'test']
  const seenOps = new Set()
  const keyPool = [
    'a', 'b', 'c', 'x', 'y', 'z', 'extra', 'new', 'arr', 'obj', 'a/b', 'm~n',
    '', '~key', 'q"', 's\\', '😀', '0',
  ]

  const randomPatchValue = (depth = 0) => {
    if (depth > 1 || rng.chance(0.62)) {
      const pick = rng.int(4)
      if (pick === 0) return null
      if (pick === 1) return rng.chance(0.5)
      if (pick === 2) return rng.int(21) - 10
      return rng.pick(['', 'a', 'b', 'text', 'é', '😀', 'a/b', 'm~n'])
    }
    if (rng.chance(0.5)) {
      return Array.from({ length: rng.int(3) }, () => randomPatchValue(depth + 1))
    }
    const object = {}
    const count = 1 + rng.int(2)
    for (let i = 0; i < count; i++) object[rng.pick(keyPool)] = randomPatchValue(depth + 1)
    return object
  }

  const randomPatchDoc = () => {
    const doc = {
      arr: [1, 'two', null, { x: 1 }],
      obj: { a: 1, 'a/b': { 'm~n': 2 }, list: ['x', 'y'] },
      n: rng.int(100),
      s: rng.pick(['', 'a', 'hello', '😀']),
      flag: rng.chance(0.5),
    }
    doc[rng.pick(['a', 'b', 'a/b', 'm~n', 'nested'])] = randomJsonValue(rng, 1)
    return doc
  }

  const buildOpOfKind = (state, kind) => {
    const paths = collectPaths(state)
    if (kind === 'test') {
      const path = rng.pick(paths)
      return { op: 'test', path: pointerFor(path.tokens), value: cloneJson(path.value) }
    }
    if (kind === 'replace') {
      const candidates = paths.filter(p => p.tokens.length > 0)
      const path = rng.chance(0.9) && candidates.length > 0 ? rng.pick(candidates) : rng.pick(paths)
      return { op: 'replace', path: pointerFor(path.tokens), value: randomPatchValue() }
    }
    if (kind === 'remove') {
      const candidates = paths.filter(p => p.tokens.length > 0)
      if (candidates.length === 0) return null
      const path = rng.pick(candidates)
      return { op: 'remove', path: pointerFor(path.tokens) }
    }
    if (kind === 'add') {
      const containers = paths.filter(p => Array.isArray(p.value) || isPlainObject(p.value))
      if (containers.length === 0) {
        return { op: 'add', path: '', value: randomPatchValue() }
      }
      const container = rng.pick(containers)
      let tokens
      if (Array.isArray(container.value)) {
        const token = rng.chance(0.2) ? '-' : String(rng.int(container.value.length + 1))
        tokens = container.tokens.concat(token)
      } else {
        tokens = container.tokens.concat(rng.pick(keyPool))
      }
      return { op: 'add', path: pointerFor(tokens), value: randomPatchValue() }
    }
    // move / copy
    const fromCandidates = paths.filter(p => p.tokens.length > 0)
    if (fromCandidates.length === 0) return null
    for (let attempt = 0; attempt < 18; attempt++) {
      const source = rng.pick(fromCandidates)
      let base = state
      if (kind === 'move') {
        const removed = removeAt(cloneJson(state), source.tokens)
        if (!removed.ok) continue
        base = removed.root
      }
      const basePaths = collectPaths(base)
      const containers = basePaths.filter(p =>
        (Array.isArray(p.value) || isPlainObject(p.value)) &&
        !isProperPrefix(source.tokens, p.tokens),
      )
      if (containers.length === 0) continue
      const container = rng.pick(containers)
      let destTokens
      if (Array.isArray(container.value)) {
        const token = rng.chance(0.2) ? '-' : String(rng.int(container.value.length + 1))
        destTokens = container.tokens.concat(token)
      } else {
        destTokens = container.tokens.concat(rng.pick(keyPool))
      }
      if (isProperPrefix(source.tokens, destTokens)) continue
      const op = {
        op: kind,
        from: pointerFor(source.tokens),
        path: pointerFor(destTokens),
      }
      const applied = applyOpRef(state, op)
      if (applied.ok) return op
    }
    return null
  }

  const buildPatch = (doc, length, forcedFirstKind) => {
    const ops = []
    let state = cloneJson(doc)
    for (let i = 0; i < length; i++) {
      let kind = i === 0 && forcedFirstKind ? forcedFirstKind : rng.pick(operationKinds)
      let op = null
      for (let attempt = 0; attempt < 24 && op === null; attempt++) {
        const candidate = buildOpOfKind(state, kind)
        if (candidate === null) {
          kind = rng.pick(operationKinds)
          continue
        }
        const applied = applyOpRef(state, candidate)
        if (applied.ok) {
          op = candidate
          state = applied.root
        } else {
          kind = rng.pick(operationKinds)
        }
      }
      if (op === null) {
        op = { op: 'test', path: '', value: cloneJson(state) }
        state = applyOpRef(state, op).root
      }
      ops.push(op)
      seenOps.add(op.op)
    }
    return { ops, state }
  }

  const patchTrials = 100
  for (let trial = 0; trial < patchTrials; trial++) {
    const doc = randomPatchDoc()
    const forced = trial < operationKinds.length ? operationKinds[trial] : null
    const { ops, state: expected } = buildPatch(doc, 1 + rng.int(4), forced)
    const raw = jsonCore.json_patch_apply(JSON.stringify(doc), JSON.stringify(ops))
    const result = parse(raw)
    assert.equal(result.ok, true, `trial ${trial} ops=${JSON.stringify(ops)} result=${raw}`)
    assert.deepEqual(result.result, expected, `trial ${trial} reference mismatch ops=${JSON.stringify(ops)}`)
    // Determinism: applying the same patch twice yields identical output.
    assert.equal(jsonCore.json_patch_apply(JSON.stringify(doc), JSON.stringify(ops)), raw)
    jsonFuzzCases++
  }
  assert.deepEqual([...seenOps].sort(), [...operationKinds].sort(), 'all six patch operations exercised')

  // Failure atomicity fuzz: valid prefix, then a failing operation before more
  // operations that must never run.
  const failureKinds = ['test_failed', 'remove_missing', 'move_into_child', 'invalid_pointer', 'unknown_operation', 'remove_root']
  const failureTrials = 90
  for (let trial = 0; trial < failureTrials; trial++) {
    const doc = randomPatchDoc()
    const prefixLength = rng.int(3)
    const { ops: prefix, state } = buildPatch(doc, prefixLength, null)
    const paths = collectPaths(state)
    const applicable = []

    if (isPlainObject(state)) {
      applicable.push('test_failed', 'remove_missing', 'invalid_pointer', 'unknown_operation', 'remove_root')
    } else if (Array.isArray(state)) {
      applicable.push('remove_missing', 'invalid_pointer', 'unknown_operation', 'remove_root')
    } else {
      applicable.push('invalid_pointer', 'unknown_operation', 'remove_root')
    }
    const nonRoot = paths.filter(p => p.tokens.length > 0)
    if (nonRoot.length > 0 && isPlainObject(state)) applicable.push('move_into_child')
    if (isPlainObject(state) || Array.isArray(state)) applicable.push('move_into_child')
    const failKind = rng.pick([...new Set(applicable)])
    let failingOp
    if (failKind === 'test_failed') {
      const path = rng.pick(paths)
      failingOp = { op: 'test', path: pointerFor(path.tokens), value: `__wrong_${rng.next()}__` }
    } else if (failKind === 'remove_missing') {
      if (isPlainObject(state)) {
        failingOp = { op: 'remove', path: pointerFor([`missing_${rng.next()}`]) }
      } else if (Array.isArray(state)) {
        failingOp = { op: 'remove', path: pointerFor([String(state.length + 1)]) }
      } else {
        failingOp = { op: 'remove', path: '/missing' }
      }
    } else if (failKind === 'move_into_child') {
      let source = nonRoot.length > 0 ? rng.pick(nonRoot) : { tokens: ['__missing_root_child__'] }
      if (nonRoot.length === 0 && isPlainObject(state)) {
        // Pick any real top-level key as the move source.
        const keys = Object.keys(state)
        if (keys.length > 0) source = { tokens: [keys[0]] }
      }
      failingOp = {
        op: 'move',
        from: pointerFor(source.tokens),
        path: pointerFor(source.tokens.concat('child')),
      }
      // If the source does not exist, this is still a clean failure (and
      // usually path_not_found), so either way the patch must reject.
    } else if (failKind === 'invalid_pointer') {
      failingOp = rng.pick([
        { op: 'add', path: 'bad', value: 1 },
        { op: 'copy', from: 'bad', path: '/a' },
        { op: 'replace', path: '/a~2b', value: 1 },
      ])
    } else if (failKind === 'unknown_operation') {
      failingOp = { op: 'frobnicate', path: '', value: 1 }
    } else {
      failingOp = { op: 'remove', path: '' }
    }
    const ops = [...prefix, failingOp, { op: 'add', path: '/__after_failure__', value: true }]
    const result = parse(jsonCore.json_patch_apply(JSON.stringify(doc), JSON.stringify(ops)))
    assert.equal(result.ok, false, `trial ${trial} should fail kind=${failKind} ops=${JSON.stringify(ops)}`)
    assert.equal(result.index, prefixLength, `trial ${trial} failure index ops=${JSON.stringify(ops)}`)
    assert.equal(typeof result.error, 'string')
    assert.ok(result.error.length > 0)
    assert.equal('result' in result, false, `trial ${trial} must not emit partial result`)
    // Applying the valid prefix alone still succeeds and leaves the original
    // document untouched (the failed patch had no observable partial effect).
    const prefixResult = parse(jsonCore.json_patch_apply(JSON.stringify(doc), JSON.stringify(prefix)))
    assert.equal(prefixResult.ok, true)
    assert.deepEqual(prefixResult.result, state)
    jsonFuzzCases++
  }

  // Fixed parse/validation error paths.
  assert.equal(parse(jsonCore.json_patch_apply('{bad', '[]')).error, 'invalid_document_json')
  const badPatch = parse(jsonCore.json_patch_apply('{}', '[bad'))
  assert.equal(badPatch.ok, false)
  assert.equal(badPatch.error, 'invalid_patch_json')
  assert.equal(badPatch.parseError, 'unexpected_token')
  assert.equal(parse(jsonCore.json_patch_apply('{}', '{}')).error, 'patch_not_array')
  assert.equal(parse(jsonCore.json_patch_apply('{}', '[1]')).error, 'operation_not_object')
})

// ===========================================================================
// json-schema-core: Draft-07 validation

test('Draft-07 schema validation fuzz matches reference model for nested constraints and combinators', () => {
  const rng = makeRng(0x07D7_0005)
  const samplePool = ['a', 'b', 'c', 'é', '€', '😀', '中', 'e\u0301', '']
  const expectedNumbers = [0, 1, 2, 3, 4, 5, -1, -2, 1.5]

  const randomSmallValue = (depth = 0) => {
    if (depth > 2 || rng.chance(0.58)) {
      const pick = rng.int(5)
      if (pick === 0) return null
      if (pick === 1) return rng.chance(0.5)
      if (pick === 2) return rng.pick(expectedNumbers)
      return rng.pick(samplePool)
    }
    if (rng.chance(0.45)) {
      return Array.from({ length: rng.int(4) }, () => randomSmallValue(depth + 1))
    }
    const object = {}
    const count = rng.int(4)
    for (let i = 0; i < count; i++) {
      object[rng.pick(['a', 'b', 'c', 'x', 'id', 'name', 'a/b', 'm~n'])] = randomSmallValue(depth + 1)
    }
    return object
  }

  const stringOfCodepoints = length => {
    let out = ''
    while ([...out].length < length) out += rng.pick(samplePool)
    const chars = [...out]
    return chars.slice(0, length).join('')
  }

  const checkSchema = (instance, schema, label) => {
    const report = runSchemaCore(instance, schema)
    const expected = validateSchemaRef(instance, schema)
    assert.equal(report.valid, expected, `${label} report valid: ${JSON.stringify({ instance, schema })}`)
    assert.equal(schemaBooleanCore(instance, schema), expected, `${label} bool valid`)
    if (expected) {
      assert.deepEqual(report.errors, [], `${label} errors array`)
    } else {
      assert.ok(report.errors.length > 0, `${label} errors must explain rejection`)
      for (const error of report.errors) {
        assert.equal(typeof error.path, 'string')
        assert.equal(typeof error.keyword, 'string')
        assert.equal(typeof error.message, 'string')
        assert.ok(error.keyword.length > 0)
      }
    }
    jsonFuzzCases++
  }

  const buildObjectSchema = () => {
    const lo = rng.int(9) - 4
    const hi = lo + 1 + rng.int(16)
    const minLen = rng.int(4)
    const maxLen = minLen + 1 + rng.int(4)
    const enums = rng.pick([['a', 'b'], ['x', 'y', 'z'], ['red', 'green', 'blue']])
    const minTags = rng.int(2)
    const maxTags = minTags + 1 + rng.int(3)
    const minFlags = rng.int(2)
    const maxFlags = minFlags + 1 + rng.int(3)
    const addProp = rng.pick([true, false, { type: 'string' }])
    const metaAdd = rng.pick([true, false, { type: 'string' }])
    return {
      values: { lo, hi, minLen, maxLen, enums, minTags, maxTags, minFlags, maxFlags, addProp, metaAdd },
      schema: {
        type: 'object',
        required: ['id', 'name'],
        properties: {
          id: { type: 'integer', minimum: lo, maximum: hi },
          name: { type: 'string', minLength: minLen, maxLength: maxLen },
          tags: {
            type: 'array',
            items: { type: 'string', enum: enums },
            minItems: minTags,
            maxItems: maxTags,
          },
          meta: {
            type: 'object',
            properties: {
              flag: { type: 'boolean' },
              nested: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
            },
            additionalProperties: metaAdd,
          },
          score: {
            anyOf: [{ type: 'number', minimum: lo, maximum: hi }, { type: 'null' }],
          },
          kind: {
            oneOf: [{ const: enums[0] }, { enum: enums.slice(1) }],
          },
          flags: {
            allOf: [{ type: 'array' }, { minItems: minFlags, maxItems: maxFlags }],
            items: { type: 'boolean' },
          },
        },
        additionalProperties: addProp,
      },
    }
  }

  const sampleObjectInstance = (built) => {
    const { lo, hi, minLen, maxLen, enums, minTags, maxTags, minFlags, maxFlags, addProp, metaAdd } = built.values
    const id = lo + rng.int(hi - lo + 1)
    const name = stringOfCodepoints(minLen + rng.int(maxLen - minLen + 1))
    const tags = Array.from({ length: minTags + rng.int(maxTags - minTags + 1) }, () => rng.pick(enums))
    const meta = {
      flag: rng.chance(0.5),
      nested: rng.chance(0.5) ? rng.int(9) - 2 : null,
    }
    if (metaAdd === true) meta.extra = rng.pick(['ok', 1, null])
    else if (isPlainObject(metaAdd)) meta.extra = rng.pick(['s', 'longer'])
    const score = rng.chance(0.5) ? lo + rng.int(hi - lo + 1) : null
    const kind = rng.pick(enums)
    const flags = Array.from({ length: minFlags + rng.int(maxFlags - minFlags + 1) }, () => rng.chance(0.5))
    const instance = { id, name, tags, meta, score, kind, flags }
    if (addProp === true) instance.extra = randomSmallValue(1)
    else if (isPlainObject(addProp)) instance.extra = rng.pick(['allowed', 'string'])
    return instance
  }

  // 55 object-schema trials: one valid and one guaranteed-invalid instance.
  for (let trial = 0; trial < 55; trial++) {
    const built = buildObjectSchema()
    const valid = sampleObjectInstance(built)
    checkSchema(valid, built.schema, `object valid ${trial}`)

    // Sometimes drop optional keys; still valid.
    if (trial % 3 === 0) {
      const minimal = { id: valid.id, name: valid.name }
      checkSchema(minimal, built.schema, `object minimal valid ${trial}`)
    }

    const { lo, hi, minLen, maxLen, enums, minTags, maxTags, minFlags, maxFlags, addProp } = built.values
    const mutations = [
      draft => { delete draft.id },
      draft => { draft.id = 'not-an-integer' },
      draft => { draft.id = lo - 1 },
      draft => { draft.id = hi + 1 },
      draft => { draft.id = 1.5 },
      draft => { draft.name = stringOfCodepoints(maxLen + 1) },
      draft => { draft.name = 123 },
      draft => { draft.name = stringOfCodepoints(Math.max(0, minLen - 1)) + (minLen === 0 ? '' : '\u0000').slice(0, 0) },
      draft => { draft.tags = [...draft.tags, '__invalid_enum__'] },
      draft => { draft.tags = minTags > 0 ? [] : Array.from({ length: maxTags + 1 }, () => rng.pick(enums)) },
      draft => { draft.tags = Array.from({ length: maxTags + 1 }, () => rng.pick(enums)) },
      draft => { draft.meta.flag = 'not-boolean' },
      draft => { draft.meta.nested = 'not-int-or-null' },
      draft => { draft.score = 'not-number-or-null' },
      draft => { draft.score = hi + 5 },
      draft => { draft.kind = '__not-in-enum__' },
      draft => { draft.flags = [...draft.flags, 'not-boolean'] },
      draft => { draft.flags = minFlags > 0 ? [] : Array.from({ length: maxFlags + 1 }, () => true) },
    ]
    if (addProp === false) mutations.push(draft => { draft.extra = 123 })
    else if (isPlainObject(addProp)) mutations.push(draft => { draft.extra = { not: 'string' } })
    // The short-name mutation only fails when minLen > 0; otherwise swap it out.
    const usable = mutations.filter((_, index) => index !== 7 || minLen > 0)
    const mutation = rng.pick(usable)
    const invalid = cloneJson(valid)
    mutation(invalid)
    assert.equal(validateSchemaRef(invalid, built.schema), false, `mutation must invalidate trial ${trial}`)
    checkSchema(invalid, built.schema, `object invalid ${trial}`)
  }

  // 40 array/anyOf trials and 30 tuple/additionalItems trials.
  const arraySchema = () => ({
    type: 'array',
    minItems: rng.int(2),
    maxItems: 2 + rng.int(3),
    items: {
      anyOf: [
        {
          type: 'object',
          required: ['x'],
          properties: { x: { type: 'integer', minimum: -3, maximum: 3 } },
          additionalProperties: false,
        },
        { type: 'string', minLength: 1, maxLength: 4 },
        { type: 'null' },
        { type: 'number', minimum: 0, maximum: 10 },
      ],
    },
  })
  const validAnyOfItem = () => {
    const pick = rng.int(4)
    if (pick === 0) return { x: rng.int(7) - 3 }
    if (pick === 1) return stringOfCodepoints(1 + rng.int(4))
    if (pick === 2) return null
    return rng.int(11)
  }
  const invalidAnyOfItem = () => {
    const pick = rng.int(5)
    if (pick === 0) return { x: 99 }
    if (pick === 1) return { x: 1, extra: true }
    if (pick === 2) return stringOfCodepoints(5)
    if (pick === 3) return 11
    return true
  }
  for (let trial = 0; trial < 40; trial++) {
    const schema = arraySchema()
    const length = schema.minItems + rng.int(schema.maxItems - schema.minItems + 1)
    const valid = Array.from({ length }, () => validAnyOfItem())
    checkSchema(valid, schema, `array anyOf valid ${trial}`)
    const invalid = cloneJson(valid)
    if (invalid.length > 0) invalid[rng.int(invalid.length)] = invalidAnyOfItem()
    else invalid.push(invalidAnyOfItem())
    // Ensure the invalid array still respects bounds but violates items.
    checkSchema(invalid, schema, `array anyOf invalid ${trial}`)
    const tooMany = Array.from({ length: schema.maxItems + 1 }, () => validAnyOfItem())
    checkSchema(tooMany, schema, `array too long ${trial}`)
    if (schema.minItems > 0) {
      checkSchema([], schema, `array too short ${trial}`)
    }
  }

  for (let trial = 0; trial < 30; trial++) {
    const additional = rng.pick([false, { type: 'boolean' }, true, { type: 'string' }])
    const schema = {
      type: 'array',
      items: [{ type: 'string', minLength: 1 }, { type: 'integer', minimum: 0, maximum: 5 }],
      additionalItems: additional,
    }
    const prefix = [stringOfCodepoints(1 + rng.int(3)), rng.int(6)]
    const extras = Array.from({ length: rng.int(3) }, () =>
      additional === true ? randomSmallValue(0) :
        isPlainObject(additional) && additional.type === 'boolean' ? rng.chance(0.5) :
          additional === false ? randomSmallValue(0) : stringOfCodepoints(1 + rng.int(3)),
    )
    checkSchema([...prefix, ...extras], schema, `tuple valid ${trial}`)
    const badPrefix = rng.pick([[5, 1], ['ok', 'no'], [''], [stringOfCodepoints(2), 9]])
    checkSchema(badPrefix, schema, `tuple bad prefix ${trial}`)
    if (additional !== true) {
      const badExtra = additional === false
        ? [...prefix, 'extra']
        : additional.type === 'boolean'
          ? [...prefix, 'not-boolean']
          : [...prefix, 42]
      checkSchema(badExtra, schema, `tuple bad extra ${trial}`)
    }
  }

  // 30 fully randomized recursive schema/instance pairs.
  const randomSchema = (depth = 0) => {
    if (depth >= 2 || rng.chance(0.22)) return rng.pick([true, false])
    const schema = {}
    if (rng.chance(0.55)) {
      schema.type = rng.chance(0.25)
        ? [rng.pick(['string', 'number', 'null']), rng.pick(['boolean', 'array', 'object'])]
        : rng.pick(['null', 'boolean', 'string', 'number', 'integer', 'array', 'object'])
    }
    if (rng.chance(0.25)) {
      schema.enum = Array.from({ length: 1 + rng.int(3) }, () => randomSmallValue(1))
    }
    if (rng.chance(0.15)) schema.const = randomSmallValue(1)
    if (rng.chance(0.35)) {
      schema.minimum = rng.int(10) - 5
      if (rng.chance(0.5)) schema.maximum = schema.minimum + 1 + rng.int(9)
    }
    if (rng.chance(0.35)) {
      schema.minLength = rng.int(4)
      if (rng.chance(0.5)) schema.maxLength = schema.minLength + rng.int(4)
    }
    if (rng.chance(0.35)) {
      schema.minItems = rng.int(3)
      if (rng.chance(0.5)) schema.maxItems = schema.minItems + rng.int(3)
      if (rng.chance(0.5)) {
        schema.items = rng.chance(0.3)
          ? [randomSchema(depth + 1), randomSchema(depth + 1)]
          : randomSchema(depth + 1)
        if (Array.isArray(schema.items)) {
          schema.additionalItems = rng.pick([true, false, randomSchema(depth + 1)])
        }
      }
    }
    if (depth === 0 && rng.chance(0.4)) {
      schema.required = Array.from({ length: 1 + rng.int(2) }, () => rng.pick(['a', 'b', 'c']))
      schema.properties = {
        a: randomSchema(depth + 1),
        b: randomSchema(depth + 1),
        c: randomSchema(depth + 1),
      }
      if (rng.chance(0.8)) schema.additionalProperties = rng.pick([true, false, randomSchema(depth + 1)])
    }
    const comb = rng.int(4)
    if (depth === 0 && comb > 0) {
      const key = comb === 1 ? 'allOf' : comb === 2 ? 'anyOf' : 'oneOf'
      schema[key] = Array.from({ length: 1 + rng.int(2) }, () => randomSchema(depth + 1))
    }
    return schema
  }
  for (let trial = 0; trial < 30; trial++) {
    const schema = randomSchema(0)
    const instance = randomSmallValue(0)
    checkSchema(instance, schema, `random schema ${trial}`)
  }
})

// ===========================================================================
// code-diff-core helpers

function splitLines(text) {
  if (text === '') return []
  const out = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') {
      out.push({ text: text.slice(start, i), hasNewline: true })
      start = i + 1
    }
  }
  if (start < text.length) out.push({ text: text.slice(start), hasNewline: false })
  return out
}

function lcsLength(a, b) {
  const same = (x, y) => x.text === y.text && x.hasNewline === y.hasNewline
  let prev = new Uint32Array(b.length + 1)
  let cur = new Uint32Array(b.length + 1)
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      cur[j] = same(a[i - 1], b[j - 1])
        ? prev[j - 1] + 1
        : Math.max(prev[j], cur[j - 1])
    }
    const swap = prev
    prev = cur
    cur = swap
    cur.fill(0)
  }
  return prev[b.length]
}

const DIFF_LINE_POOL = [
  'a', 'b', 'c', 'd', 'e', '', '', 'x y', '  indented', '\tTabbed',
  '--- not a header', '+++ still content', '@@ fake hunk', '\\ no newline marker',
  'unicode 😀', '~tilde', 'longer line with words', '0',
]

function randomFileText(rng, maxLines = 12) {
  const count = rng.int(maxLines + 1)
  if (count === 0) return { lines: [], text: '' }
  const lines = Array.from({ length: count }, () => rng.pick(DIFF_LINE_POOL))
  const eol = rng.chance(0.22) ? '\r\n' : '\n'
  const trailing = rng.chance(0.75)
  return { lines, text: lines.join(eol) + (trailing ? eol : '') }
}

function markerKindRef(line) {
  if (line.length < 7) return ''
  const ch = line[0]
  if (ch !== '<' && ch !== '=' && ch !== '>') return ''
  for (let i = 1; i < 7; i++) if (line[i] !== ch) return ''
  if (line.length > 7) {
    const rest = line[7]
    if (rest !== ' ' && rest !== '\t' && rest !== '\r') return ''
  }
  return ch === '<' ? 'start' : ch === '=' ? 'separator' : 'end'
}

function scanConflictsRef(text) {
  const lines = splitLines(text)
  const markers = []
  let conflicts = 0
  let complete = 0
  let malformed = 0
  let unclosed = 0
  let state = 0
  for (let i = 0; i < lines.length; i++) {
    const kind = markerKindRef(lines[i].text)
    if (!kind) continue
    markers.push({ kind, line: i + 1 })
    if (kind === 'start') {
      conflicts++
      if (state !== 0) malformed++
      state = 1
    } else if (kind === 'separator') {
      if (state === 1) state = 2
      else malformed++
    } else {
      if (state === 2) {
        complete++
        state = 0
      } else {
        malformed++
        if (state === 1) state = 0
      }
    }
  }
  if (state !== 0) unclosed = 1
  return { conflicts, complete, malformed, unclosed, markerCount: markers.length, markers }
}

// ===========================================================================
// code-diff-core tests

test('Myers diff -> unified diff -> apply_patch round-trips seeded files across contexts 0,1,3,5', () => {
  const rng = makeRng(0x0D1F_0006)
  const trials = 85
  const contexts = [0, 1, 3, 5]
  for (let trial = 0; trial < trials; trial++) {
    const oldFile = randomFileText(rng, 13)
    const newFile = randomFileText(rng, 13)
    const oldLines = splitLines(oldFile.text)
    const newLines = splitLines(newFile.text)
    const lcs = lcsLength(oldLines, newLines)
    const expectedEdits = oldLines.length + newLines.length - 2 * lcs

    for (const context of contexts) {
      const patch = diffCore.unified_diff(oldFile.text, newFile.text, context, `a/f${trial}`, `b/f${trial}`)
      const result = parse(diffCore.apply_patch(oldFile.text, patch))
      assert.equal(result.ok, true, `trial=${trial} ctx=${context} patch=${JSON.stringify(patch)}`)
      assert.equal(result.text, newFile.text, `trial=${trial} ctx=${context} reconstruction`)
      if (oldFile.text === newFile.text) assert.equal(patch, '')
      else assert.ok(patch.startsWith(`--- a/f${trial}\n+++ b/f${trial}\n`))
      diffFuzzCases++
    }

    const stats = parse(diffCore.line_diff(oldFile.text, newFile.text, 3))
    assert.equal(stats.added + stats.removed, expectedEdits, `trial=${trial} minimal edit script`)
    assert.equal(stats.unchanged, lcs, `trial=${trial} unchanged count`)
    assert.equal(stats.changed, oldFile.text !== newFile.text, `trial=${trial} changed flag`)
  }
})

test('patch round-trip covers empty, single-line, no-trailing-newline and CRLF edge files', () => {
  const rng = makeRng(0x0D1F_0007)
  const texts = [
    '', '\n', '\r\n', 'a', 'a\n', 'a\r\n', 'a\nb', 'a\nb\n', 'a\r\nb', 'a\r\nb\r\n',
    '\n\n', 'same', 'same\n', 'a\n\n', 'a\nb\nc', 'a\nb\nc\n',
  ]
  for (const oldText of texts) {
    for (const newText of texts) {
      for (const context of [0, 1, 3, 5]) {
        const patch = diffCore.unified_diff(oldText, newText, context, 'old', 'new')
        const result = parse(diffCore.apply_patch(oldText, patch))
        assert.equal(result.ok, true, `edge ${JSON.stringify(oldText)} -> ${JSON.stringify(newText)} ctx=${context} patch=${JSON.stringify(patch)}`)
        assert.equal(result.text, newText, `edge reconstruction ${JSON.stringify(oldText)} -> ${JSON.stringify(newText)} ctx=${context}`)
        diffFuzzCases++
      }
    }
  }

  // Explicit single-line / no-newline marker checks.
  const single = diffCore.unified_diff('single', 'single\n', 0, 'a', 'b')
  assert.equal(single, '--- a\n+++ b\n@@ -1,1 +1,1 @@\n-single\n\\ No newline at end of file\n+single\n')
  assert.equal(parse(diffCore.apply_patch('single', single)).text, 'single\n')
  const noNlA = diffCore.unified_diff('one\ntwo', 'one\nTWO', 1, 'a', 'b')
  assert.ok(noNlA.includes('\\ No newline at end of file'))
  assert.equal(parse(diffCore.apply_patch('one\ntwo', noNlA)).text, 'one\nTWO')
  assert.deepEqual(parse(diffCore.apply_patch('base\n', '')), { ok: true, text: 'base\n' })
  assert.deepEqual(parse(diffCore.apply_patch('base\n', '--- a\n+++ b\n')), { ok: true, text: 'base\n' })
  assert.deepEqual(parse(diffCore.apply_patch('', '--- a\n+++ b\n@@ -0,0 +1,1 @@\n+created\n')), {
    ok: true, text: 'created\n',
  })
  assert.deepEqual(parse(diffCore.apply_patch('removed\n', '--- a\n+++ b\n@@ -1,1 +0,0 @@\n-removed\n')), {
    ok: true, text: '',
  })

  // Seeded CRLF file diff round-trips preserve CR bytes exactly.
  for (let trial = 0; trial < 40; trial++) {
    const oldFile = randomFileText(rng, 10)
    const newFile = randomFileText(rng, 10)
    const crlfOld = oldFile.text.replace(/\r\n|\r|\n/g, '\r\n')
    const crlfNew = newFile.text.replace(/\r\n|\r|\n/g, '\r\n')
    for (const context of [0, 1, 3]) {
      const patch = diffCore.unified_diff(crlfOld, crlfNew, context, 'a', 'b')
      const result = parse(diffCore.apply_patch(crlfOld, patch))
      assert.equal(result.ok, true)
      assert.equal(result.text, crlfNew, `crlf trial ${trial} ctx ${context}`)
      diffFuzzCases++
    }
  }
})

test('CRLF normalization fuzz is exact, idempotent and compatible with diffing', () => {
  const rng = makeRng(0x0D1F_0008)
  assert.equal(diffCore.normalize_line_endings('one\r\ntwo\rthree\nfour\r\n'), 'one\ntwo\nthree\nfour\n')
  assert.equal(diffCore.normalize_line_endings('plain\n'), 'plain\n')
  assert.equal(diffCore.normalize_line_endings(''), '')
  const normalizedOnce = diffCore.normalize_line_endings('a\r\nb\rc\r\n')
  assert.equal(diffCore.normalize_line_endings(normalizedOnce), normalizedOnce)

  const eols = ['\n', '\r\n', '\r']
  for (let trial = 0; trial < 70; trial++) {
    const lines = Array.from({ length: rng.int(9) }, () => rng.pick(DIFF_LINE_POOL))
    let text = ''
    for (const line of lines) text += line + rng.pick(eols)
    if (rng.chance(0.3) && text.length > 0) text = text.replace(/\r?\n|\r$/, '')
    const expected = text.replace(/\r\n|\r/g, '\n')
    const actual = diffCore.normalize_line_endings(text)
    assert.equal(actual, expected, `normalize trial ${trial} input=${JSON.stringify(text)}`)
    assert.equal(diffCore.normalize_line_endings(actual), actual, `idempotent trial ${trial}`)
    // Diffing normalized text against itself is a no-op.
    assert.equal(diffCore.unified_diff(actual, actual, 3, 'a', 'b'), '')
    diffFuzzCases++
  }

  // trim_trailing_whitespace / normalize_whitespace keep CRLF semantics intact.
  const raw = 'a  \r\n\tb\t\r\n  \tc  \r\n'
  assert.equal(diffCore.normalize_whitespace(raw, 7, 4), 'a\n    b\n    c\n')
  assert.equal(diffCore.normalize_whitespace(raw, 1, 4), 'a  \n\tb\t\n  \tc  \n')
  assert.equal(diffCore.normalize_whitespace(raw, 2, 4), 'a\r\n\tb\r\n  \tc\r\n')
  assert.equal(diffCore.trim_trailing_whitespace('one  \r\ntwo\t\r\nthree  '), 'one\r\ntwo\r\nthree')
})

test('3-way conflict marker detection fuzz matches scanner reference and ignores marker-like lines', () => {
  const rng = makeRng(0xC0F1_0009)
  const merged = 'line1\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> branch\nline7\n'
  assert.equal(diffCore.has_conflicts(merged), true)
  assert.equal(diffCore.conflict_count(merged), 1)
  assert.deepEqual(parse(diffCore.detect_conflicts(merged)), scanConflictsRef(merged))

  const clean = 'normal text\n====== six equals is not a marker\n<<<<<<<< eight is not a marker\n>>>>>>>> neither is this\n<<<<<<<no-space\n'
  assert.equal(diffCore.has_conflicts(clean), false)
  assert.equal(diffCore.conflict_count(clean), 0)
  assert.deepEqual(parse(diffCore.detect_conflicts(clean)), {
    conflicts: 0, complete: 0, malformed: 0, unclosed: 0, markerCount: 0, markers: [],
  })

  const linePool = [
    '<<<<<<< HEAD', '<<<<<<< theirs', '<<<<<<<', '<<<<<<<\tbranch', '=======', '======= base',
    '>>>>>>> branch', '>>>>>>>', '>>>>>>>\tother', '<<<<<< one', '<<<<<<<< eight',
    '====== six', '======== eight', '>>>>>>>no-space', '>>>>>>> nine!', 'normal text',
    '  <<<<<<< indented', '<<<<<<< x <<<<<<<', 'text =======', '', '======= ',
  ]
  for (let trial = 0; trial < 90; trial++) {
    const lineCount = 1 + rng.int(24)
    const lines = []
    for (let i = 0; i < lineCount; i++) {
      // Bias towards real conflict blocks while also injecting near-misses.
      const roll = rng.float()
      if (roll < 0.16) lines.push('<<<<<<< ' + rng.pick(['HEAD', 'ours', 'branch']))
      else if (roll < 0.31) lines.push('=======')
      else if (roll < 0.46) lines.push('>>>>>>> ' + rng.pick(['theirs', 'branch']))
      else lines.push(rng.pick(linePool))
    }
    const eol = rng.chance(0.3) ? '\r\n' : '\n'
    let text = lines.join(eol)
    if (rng.chance(0.75)) text += eol
    const expected = scanConflictsRef(text)
    const actual = parse(diffCore.detect_conflicts(text))
    assert.deepEqual(actual, expected, `trial ${trial} text=${JSON.stringify(text)}`)
    assert.equal(diffCore.has_conflicts(text), expected.markerCount > 0, `has_conflicts trial ${trial}`)
    assert.equal(diffCore.conflict_count(text), expected.conflicts, `count trial ${trial}`)
    diffFuzzCases++
  }

  const unclosed = parse(diffCore.detect_conflicts('<<<<<<< HEAD\nours\n'))
  assert.equal(unclosed.unclosed, 1)
  assert.equal(unclosed.complete, 0)
  assert.equal(unclosed.conflicts, 1)
  const stray = parse(diffCore.detect_conflicts('=======\n>>>>>>> branch\n'))
  assert.equal(stray.conflicts, 0)
  assert.equal(stray.malformed, 2)
  assert.equal(stray.markerCount, 2)
})

test('mismatched patches and malformed inputs are rejected cleanly without partial output', () => {
  const rng = makeRng(0xD1FF_000A)
  const mismatchTrials = 70
  for (let trial = 0; trial < mismatchTrials; trial++) {
    const oldFile = randomFileText(rng, 12)
    if (oldFile.lines.length === 0) {
      // Ensure a non-empty old file so the hunk has an old-side line to corrupt.
      oldFile.lines = ['base line']
      oldFile.text = 'base line\n'
    }
    const oldLines = oldFile.lines.slice()
    const newLines = oldLines.slice()
    const ops = 1 + rng.int(3)
    for (let i = 0; i < ops; i++) {
      const mode = rng.int(3)
      const at = rng.int(Math.max(1, newLines.length + 1))
      if (mode === 0) newLines.splice(at, 0, `added ${trial}-${i}`)
      else if (mode === 1 && newLines.length > 0) newLines.splice(Math.min(at, newLines.length - 1), 1)
      else if (newLines.length > 0) newLines[Math.min(at, newLines.length - 1)] = `changed ${trial}-${i}`
      else newLines.push(`added ${trial}-${i}`)
    }
    let newText = newLines.length === 0 ? '' : newLines.join('\n') + (rng.chance(0.8) ? '\n' : '')
    let oldText = oldLines.join('\n') + '\n'
    if (newText === oldText) newText += 'forced change\n'
    const context = rng.pick([1, 3, 5])
    const patch = diffCore.unified_diff(oldText, newText, context, 'a', 'b')
    assert.ok(patch.length > 0)

    // Find the first old-side line inside the first hunk and corrupt that exact
    // base line, guaranteeing a context mismatch rather than a lucky match.
    const patchLines = patch.split('\n')
    const headerIndex = patchLines.findIndex(line => line.startsWith('@@ -'))
    assert.ok(headerIndex >= 0)
    const headerMatch = patchLines[headerIndex].match(/^@@ -(\d+),(\d+) /)
    assert.ok(headerMatch)
    let oldIndex = Number(headerMatch[1]) - 1
    let corruptedOldLine = -1
    for (let i = headerIndex + 1; i < patchLines.length; i++) {
      const line = patchLines[i]
      if (line.startsWith('@@')) break
      if (line.startsWith(' ')) {
        corruptedOldLine = oldIndex
        oldIndex++
      } else if (line.startsWith('-')) {
        corruptedOldLine = oldIndex
        oldIndex++
      } else if (line.startsWith('+')) {
        // old index unchanged
      } else if (line.startsWith('\\')) {
        // no newline marker
      } else {
        break
      }
      if (corruptedOldLine >= 0) break
    }
    if (corruptedOldLine < 0) continue
    const corruptedOld = oldLines.slice()
    corruptedOld[corruptedOldLine] = `${corruptedOld[corruptedOldLine] ?? ''} // mismatched base line`
    const corruptedText = corruptedOld.join('\n') + '\n'
    if (corruptedText === oldText) continue
    const result = parse(diffCore.apply_patch(corruptedText, patch))
    assert.equal(result.ok, false, `trial ${trial} mismatched patch must fail: ${JSON.stringify(patch)}`)
    assert.equal(result.error, 'context_mismatch', `trial ${trial} error=${result.error}`)
    assert.equal('text' in result, false, `trial ${trial} no partial text`)
    diffFuzzCases++
  }

  // Deterministic malformed and mismatched patch rejections.
  const old = 'alpha\nbeta\ngamma\ndelta\n'
  const neu = 'alpha\nBETA\ngamma\ndelta\n'
  const patch = diffCore.unified_diff(old, neu, 1, 'a', 'b')
  const wrongBase = parse(diffCore.apply_patch('alpha\nWRONG\ngamma\ndelta\n', patch))
  assert.equal(wrongBase.ok, false)
  assert.equal(wrongBase.error, 'context_mismatch')

  const badHeader = parse(diffCore.apply_patch(old, patch.replace(/^@@ -/m, '@@ -x')))
  assert.equal(badHeader.error, 'bad_header')
  const countMismatch = parse(diffCore.apply_patch(old, patch.replace(
    /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/m,
    (_, a, b, c, d) => `@@ -${a},${Number(b) + 1} +${c},${d} @@`,
  )))
  assert.equal(countMismatch.error, 'count_mismatch')
  const malformedHunk = parse(diffCore.apply_patch(old, patch.replace(/^ /m, '!')))
  assert.equal(malformedHunk.error, 'malformed_hunk')
  const range = parse(diffCore.apply_patch('alpha\nbeta\n', '--- a\n+++ b\n@@ -99,1 +99,1 @@\n-alpha\n+ALPHA\n'))
  assert.equal(range.error, 'hunk_out_of_range')
  const reversed = parse(diffCore.apply_patch('a\nb\nc\nd\n', '--- a\n+++ b\n@@ -3,1 +3,1 @@\n-c\n+C\n@@ -1,1 +1,1 @@\n-a\n+A\n'))
  assert.equal(reversed.error, 'hunk_out_of_order')
  const garbage = parse(diffCore.apply_patch('a\n', 'not a unified diff\n'))
  assert.equal(garbage.error, 'malformed_patch')
  const missingNewlineMarker = parse(diffCore.apply_patch('a\n', '--- a\n+++ b\n@@ -1,1 +1,1 @@\n-a\n\\ No newline at end of file\n+b\n'))
  assert.equal(missingNewlineMarker.error, 'context_mismatch')
})

// ===========================================================================
// Coverage guard

test('seeded fuzz coverage exceeds 250 cases per engine', t => {
  t.diagnostic(`fuzz cases: json-schema-core=${jsonFuzzCases}, code-diff-core=${diffFuzzCases}`)
  assert.ok(jsonFuzzCases >= 250, `json-schema-core fuzz cases ${jsonFuzzCases} < 250`)
  assert.ok(diffFuzzCases >= 250, `code-diff-core fuzz cases ${diffFuzzCases} < 250`)
})
