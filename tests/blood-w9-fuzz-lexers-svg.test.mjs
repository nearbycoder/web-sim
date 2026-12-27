import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeKotlinLexer from '../runtime/wasm/kotlin-lexer-core.mjs'
import makeSvgPath from '../runtime/wasm/svg-path.mjs'
import makeSwiftLexer from '../runtime/wasm/swift-lexer-core.mjs'
import makeUnicodeCore from '../runtime/wasm/unicode-core.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const templatesRoot = resolve(root, 'studio/templates')
const swiftApi = makeSwiftLexer({})
const kotlinApi = makeKotlinLexer({})
const svgApi = makeSvgPath({})
const unicodeApi = makeUnicodeCore({})

function rng32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function randInt(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1))
}

function pick(rng, items) {
  return items[randInt(rng, 0, items.length - 1)]
}

function preview(value, max = 120) {
  const text = JSON.stringify(value)
  return text.length > max ? text.slice(0, max) + '…' : text
}

function filesUnder(dir, predicate) {
  const result = []
  const walk = current => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = resolve(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && predicate(full)) result.push(full)
    }
  }
  walk(dir)
  return result.sort()
}

function callNoTrap(label, input, fn) {
  try {
    return fn()
  } catch (error) {
    assert.fail(`${label} threw ${error?.name || 'Error'}: ${error?.message || error} for input ${preview(input)}`)
  }
}

function parseJson(label, input, raw) {
  assert.equal(typeof raw, 'string', `${label}: expected string output`)
  try {
    return JSON.parse(raw)
  } catch (error) {
    assert.fail(`${label}: invalid JSON (${error.message}) for input ${preview(input)}; output ${preview(raw)}`)
  }
}

function floats() {
  return new Float64Array(svgApi.cells.buffer, svgApi.cells.byteOffset, svgApi.cells.length)
}

function close(actual, expected, eps = 1e-9, label = '') {
  const delta = Math.abs(actual - expected)
  const limit = eps * Math.max(1, Math.abs(expected))
  assert.ok(Number.isFinite(actual) && delta <= limit,
    `${label} expected ${expected}, got ${actual} (delta ${delta}, limit ${limit})`)
}

function closeMatrix(actual, expected, eps = 1e-9, label = '') {
  assert.equal(actual.length, 6, `${label} matrix length`)
  for (let i = 0; i < 6; i++) close(actual[i], expected[i], eps, `${label}[${i}]`)
}

function encodeUtf16be(string) {
  const out = Buffer.alloc(string.length * 2)
  for (let i = 0; i < string.length; i++) out.writeUInt16BE(string.charCodeAt(i), i * 2)
  return out
}

function wellFormed(string) {
  return typeof string.toWellFormed === 'function'
    ? string.toWellFormed()
    : string.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD')
}

// ---------------------------------------------------------------------------
// Template discovery
// ---------------------------------------------------------------------------

const allTemplateFiles = filesUnder(templatesRoot, () => true)
const swiftTemplates = filesUnder(templatesRoot, file => file.endsWith('.swift'))
  .map(file => ({ file, name: relative(root, file), source: readFileSync(file, 'utf8') }))
const kotlinTemplates = filesUnder(templatesRoot, file => file.endsWith('.kt'))
  .map(file => ({ file, name: relative(root, file), source: readFileSync(file, 'utf8') }))
const javaTemplates = filesUnder(templatesRoot, file => file.endsWith('.java'))
  .map(file => ({ file, name: relative(root, file), source: readFileSync(file, 'utf8') }))
const xmlTemplates = filesUnder(templatesRoot, file => file.endsWith('.xml') || file.endsWith('.xcprivacy'))
  .map(file => ({ file, name: relative(root, file), source: readFileSync(file, 'utf8') }))

// ---------------------------------------------------------------------------
// Lexer fuzz corpus builders and validators
// ---------------------------------------------------------------------------

const SWIFT_KINDS = new Set([
  'keyword', 'identifier', 'attribute', 'directive', 'number', 'string',
  'operator', 'punctuation', 'line_comment', 'block_comment', 'unknown',
])
const SWIFT_OUTLINE_KINDS = new Set([
  'import', 'struct', 'class', 'enum', 'actor', 'protocol', 'extension', 'func', 'property',
])
const KOTLIN_KINDS = new Set([
  'identifier', 'keyword', 'annotation', 'string', 'raw_string', 'char', 'number',
  'operator', 'punctuation', 'line_comment', 'block_comment', 'unknown',
])
const KOTLIN_OUTLINE_KINDS = new Set(['class', 'interface', 'object', 'fun'])
const BALANCE_REASONS = new Set([
  'unexpected_close', 'mismatch', 'unclosed', 'unterminated_string',
  'unterminated_comment', 'unterminated_char', 'unterminated_template', 'depth_exceeded',
])
const XML_REASONS = new Set([
  'invalid', 'mismatched_tag', 'unexpected_close_tag', 'unclosed_tag', 'bad_tag_name',
  'bad_close_tag', 'bad_attribute_name', 'missing_equals', 'unquoted_attribute',
  'unclosed_attribute', 'bad_attribute_value', 'missing_tag_end', 'unclosed_comment',
  'unclosed_cdata', 'unclosed_pi', 'unclosed_doctype', 'bad_entity', 'text_outside_root',
  'multiple_roots', 'no_root', 'depth_exceeded', 'missing_whitespace', 'duplicate_attribute',
])

const SWIFT_SOUP = [
  'let', 'var', 'func', 'struct', 'class', 'enum', 'protocol', 'extension', 'import',
  'SwiftUI', 'Foundation', '@State', '@Binding', '@Observable', '@MainActor', '#if',
  '#endif', '#available', 'some', 'View', 'private', 'static', 'return', 'if', 'else',
  '.', '..<', '...', '==', '!=', '->', '+', '-', '*', '/', '?', '(', ')', '{', '}', '[', ']',
  ':', ',', ';', '\\', '"', '"""', '#"', '"#', '/*', '*/', '//', '\n', '\r\n', '\t', ' ',
  '0xFF', '1_000', '1e-9', 'é', '中', '😀', '\u0000', '\u001f', '\\(',
]

const KOTLIN_SOUP = [
  'package', 'import', 'val', 'var', 'fun', 'class', 'interface', 'object', 'companion',
  'override', 'public', 'private', 'super', 'this', 'return', 'if', 'else', 'when',
  '@Composable', '@Suppress', 'MainActivity', 'Activity', '@+id/title', '@id/ref',
  '"""', '"', "'", '$', '${', '}', '(', ')', '{', '}', '[', ']', '?.', '?:', '::', '!!',
  '===', '!==', '>>>=', '..<', '...', '/*', '*/', '//', '\n', '\r\n', '\t', ' ',
  '0x1F_u', '1_000L', '2.5e-3', 'é', '中', '😀', '\u0000', '\u001f',
]

const XML_SOUP = [
  '<', '>', '</', '/>', '<!--', '-->', '<![CDATA[', ']]>', '<?xml', '?>', '<!DOCTYPE',
  'manifest', 'LinearLayout', 'TextView', 'Button', 'android:id', 'package', 'name',
  'xmlns:android', '=', '"', "'", '@+id/title', '@+id/action', '@id/ref', '&amp;',
  '&bad;', '#F7F6F0', 'text', ' ', '\n', '\t', 'é', '中', '😀', '\u0000',
]

function mutate(rng, input, soup, maxOps = 8, maxLength = 1800) {
  let value = input
  const ops = randInt(rng, 1, maxOps)
  for (let k = 0; k < ops; k++) {
    const op = randInt(rng, 0, 6)
    if (op === 0 && value.length > 0) {
      const i = randInt(rng, 0, value.length - 1)
      value = value.slice(0, i) + value.slice(i + 1)
    } else if (op === 1) {
      const i = randInt(rng, 0, value.length)
      value = value.slice(0, i) + pick(rng, soup) + value.slice(i)
    } else if (op === 2 && value.length > 0) {
      const i = randInt(rng, 0, value.length - 1)
      value = value.slice(0, i) + pick(rng, soup) + value.slice(i + 1)
    } else if (op === 3 && value.length > 0) {
      const a = randInt(rng, 0, value.length - 1)
      const b = randInt(rng, a + 1, value.length)
      value = value.slice(0, b) + value.slice(a, b) + value.slice(b)
    } else if (op === 4 && value.length > 2) {
      const a = randInt(rng, 0, value.length - 2)
      const b = randInt(rng, a + 1, value.length)
      value = value.slice(0, a) + value.slice(b)
    } else if (op === 5) {
      value = value.slice(0, randInt(rng, 0, value.length))
    } else {
      const i = randInt(rng, 0, value.length)
      const inserted = pick(rng, soup)
      value = value.slice(0, i) + inserted + inserted + value.slice(i)
    }
    if (value.length > maxLength) value = value.slice(0, maxLength)
  }
  return value
}

function swiftNastyCases() {
  return [
    { label: 'empty', input: '' },
    { label: 'line-comment-unclosed', input: '// no newline' },
    { label: 'block-comment-unclosed', input: '/* outer' },
    { label: 'nested-comment-unclosed', input: '/* outer /* inner */' },
    { label: 'string-unclosed', input: 'let x = "abc' },
    { label: 'string-escape-unclosed', input: 'let x = "abc\\"' },
    { label: 'multiline-string-unclosed', input: 'let x = """\nabc\ndef' },
    { label: 'raw-string-unclosed', input: 'let x = #"raw' },
    { label: 'raw-multiline-unclosed', input: 'let x = #"""\nraw' },
    { label: 'interpolation-unclosed', input: 'let x = "a \\(foo(1, 2"' },
    { label: 'nested-interpolation', input: 'let x = "a \\(foo("b \\(bar("c"))"))"' },
    { label: 'mismatched-delimiters', input: 'func f() { let a = [1, 2) }' },
    { label: 'deep-comment', input: '/*'.repeat(200) + ' x ' + '*/'.repeat(199) },
    { label: 'deep-delimiters', input: '{'.repeat(120) + 'x' + '}'.repeat(120) },
    { label: 'unclosed-delimiters', input: '{[('.repeat(32) },
    { label: 'extra-closers', input: '}])>'.repeat(16) },
    { label: 'control-characters', input: '\u0000\u0001\u001f"\\\n\r\t' },
    { label: 'unicode-content', input: 'let s = "😀𠀀𝄞👨‍👩‍👧‍👦 café 中文"\n// ünïcode' },
    { label: 'quotes-and-slashes', input: '"\\""\\" \\\\ /* /* // "#' },
    { label: 'directives-unclosed', input: '#if os(iOS)\n#if DEBUG\nlet x = 1' },
  ]
}

function kotlinNastyCases() {
  return [
    { label: 'empty', input: '' },
    { label: 'line-comment-unclosed', input: '// no newline' },
    { label: 'block-comment-unclosed', input: '/* outer' },
    { label: 'nested-comment-unclosed', input: '/* outer /* inner */' },
    { label: 'string-unclosed', input: 'val x = "abc' },
    { label: 'string-escape-unclosed', input: 'val x = "abc\\"' },
    { label: 'template-unclosed', input: 'val x = "a ${foo(1, 2)"' },
    { label: 'raw-string-unclosed', input: 'val x = """abc\ndef' },
    { label: 'char-unclosed', input: "val c = 'x" },
    { label: 'backtick-unclosed', input: 'val `weird = 1' },
    { label: 'mismatched-delimiters', input: 'fun f() { val a = [1, 2) }' },
    { label: 'deep-comment', input: '/*'.repeat(300) + ' x ' + '*/'.repeat(299) },
    { label: 'deep-delimiters', input: '{'.repeat(120) + 'x' + '}'.repeat(120) },
    { label: 'over-depth-limit', input: '('.repeat(300) + '1' + ')'.repeat(300) },
    { label: 'unclosed-delimiters', input: '{[('.repeat(32) },
    { label: 'extra-closers', input: '}])>'.repeat(16) },
    { label: 'control-characters', input: '\u0000\u0001\u001f"\\\n\r\t' },
    { label: 'unicode-content', input: 'val s = "😀𠀀𝄞👨‍👩‍👧‍👦 café 中文"\n// ünïcode' },
    { label: 'quotes-and-slashes', input: '"\\""\\" \\\\ /* /* // "#' },
    { label: 'annotations-weird', input: '@Composable @Suppress("x" fun f( {}' },
  ]
}

function buildLexerFuzzCorpus({ seed, templates, soup, nasty, count = 360 }) {
  const rng = rng32(seed)
  const cases = nasty.map(item => ({ ...item }))
  const suffixPool = ['/*', '/* nested', '"', '"""', '#"', '/**/', '//', '{(', '[', '(', '\\', '\\(', '#if', '\u0000', '😀']
  const baseSize = 1800
  while (cases.length < count) {
    const index = cases.length
    const base = pick(rng, templates)
    const start = randInt(rng, 0, Math.max(0, base.length - 1))
    let input
    switch (index % 7) {
      case 0: {
        const length = randInt(rng, 0, Math.min(base.length - start, baseSize))
        input = mutate(rng, base.slice(start, start + length), soup, 7, baseSize)
        break
      }
      case 1: {
        input = mutate(rng, base.slice(0, Math.min(base.length, baseSize)), soup, 12, baseSize)
        break
      }
      case 2: {
        const snippet = base.slice(start, Math.min(base.length, start + randInt(rng, 0, 160)))
        const wrapper = pick(rng, [
          '/* ' + snippet,
          '/* outer /* inner */ ' + snippet,
          '/* '.repeat(randInt(rng, 2, 16)) + snippet,
          'let s = "' + snippet,
          'val s = "' + snippet,
          'let s = """\n' + snippet,
          'val s = """\n' + snippet,
          'let r = #"raw ' + snippet,
          'let r = #"""\n' + snippet,
          '// ' + snippet,
          'let s = "interp \\(foo(' + snippet,
          'val s = "interp ${foo(' + snippet,
          "val c = '" + snippet,
        ])
        input = wrapper.slice(0, baseSize)
        break
      }
      case 3: {
        const depth = randInt(rng, 1, 80)
        const pairs = ['{}', '[]', '()']
        let open = ''
        let close = ''
        for (let d = 0; d < depth; d++) {
          const pair = pick(rng, pairs)
          open += pair[0]
          close = pair[1] + close
        }
        const mode = randInt(rng, 0, 2)
        if (mode === 0) input = open + pick(rng, soup) + close
        else if (mode === 1) input = open + pick(rng, soup)
        else input = open + close.slice(0, Math.max(0, close.length - randInt(rng, 0, 5)))
        if (rng() < 0.5) input += '\n' + pick(rng, soup)
        input = input.slice(0, baseSize)
        break
      }
      case 4: {
        const pieces = []
        let length = 0
        const limit = randInt(rng, 1, 140)
        while (pieces.length < limit && length < baseSize) {
          const piece = pick(rng, soup)
          pieces.push(piece)
          length += piece.length
        }
        input = pieces.join(pick(rng, ['', ' ', '\n'])).slice(0, baseSize)
        break
      }
      case 5: {
        const length = randInt(rng, 0, 420)
        let value = ''
        const pools = [
          () => String.fromCharCode(randInt(rng, 0, 0x7f)),
          () => String.fromCharCode(randInt(rng, 0, 0xff)),
          () => String.fromCodePoint(randInt(rng, 0x4e00, 0x9fff)),
          () => String.fromCodePoint(pick(rng, [0x1f600, 0x1f680, 0x1f4a9, 0x1f308, 0x1f1fa, 0x1d11e, 0x20000, 0x2a6d6])),
          () => String.fromCharCode(randInt(rng, 0x300, 0x36f)),
        ]
        for (let k = 0; k < length; k++) {
          value += rng() < 0.85 ? pick(rng, pools)() : String.fromCharCode(randInt(rng, 0, 0xffff))
        }
        input = value.slice(0, baseSize)
        break
      }
      default: {
        const end = Math.min(base.length, start + randInt(rng, 0, 400))
        const prefix = pick(rng, ['', '/* ', '"', '"""\n', '/* /* ', '#if DEBUG\n'])
        const suffix = pick(rng, suffixPool)
        input = (prefix + base.slice(start, end) + suffix).slice(0, baseSize)
        break
      }
    }
    cases.push({ label: `generated-${index}-mode-${index % 7}`, input })
  }
  return cases
}

function validateSwiftTokens(label, input, raw) {
  const tokens = parseJson(label, input, raw)
  assert.ok(Array.isArray(tokens), `${label}: tokenize must return an array`)
  const bytes = Buffer.from(input, 'utf8')
  let previousEnd = 0
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    const where = `${label}: token ${i}`
    assert.equal(typeof token, 'object', where)
    assert.ok(SWIFT_KINDS.has(token.kind), `${where} unexpected kind ${JSON.stringify(token.kind)}`)
    assert.equal(typeof token.text, 'string', `${where} text`)
    for (const key of ['line', 'column', 'endLine', 'endColumn', 'offset', 'length']) {
      assert.ok(Number.isInteger(token[key]) && token[key] >= 0, `${where} ${key}=${token[key]}`)
    }
    assert.ok(token.line >= 1 && token.column >= 1 && token.endColumn >= 1, `${where} positions`)
    assert.ok(token.endLine >= token.line, `${where} endLine`)
    assert.ok(token.offset + token.length <= bytes.length, `${where} span outside input`)
    assert.ok(token.offset >= previousEnd, `${where} overlapping token`)
    assert.equal(bytes.subarray(token.offset, token.offset + token.length).toString('utf8'), token.text, `${where} text slice`)
    previousEnd = token.offset + token.length
  }
  return tokens
}

function validateSwiftBalance(label, input, raw) {
  const result = parseJson(label, input, raw)
  assert.equal(typeof result, 'object', `${label}: balance result`)
  assert.equal(typeof result.ok, 'boolean', `${label}: balance ok`)
  if (result.ok) {
    assert.equal(result.line, 0, `${label}: balanced line`)
  } else {
    for (const key of ['line', 'column', 'openLine', 'openColumn']) {
      assert.ok(Number.isInteger(result[key]) && result[key] >= 0, `${label}: balance ${key}`)
    }
    assert.ok(result.line >= 1 && result.column >= 1, `${label}: balance error position`)
    assert.equal(typeof result.expected, 'string', `${label}: balance expected`)
    assert.equal(typeof result.found, 'string', `${label}: balance found`)
    assert.equal(typeof result.message, 'string', `${label}: balance message`)
    assert.ok(result.message.length > 0, `${label}: balance message non-empty`)
  }
  return result
}

function validateSwiftOutline(label, input, raw) {
  const outline = parseJson(label, input, raw)
  assert.ok(Array.isArray(outline), `${label}: outline array`)
  for (let i = 0; i < outline.length; i++) {
    const symbol = outline[i]
    const where = `${label}: symbol ${i}`
    assert.equal(typeof symbol, 'object', where)
    assert.ok(SWIFT_OUTLINE_KINDS.has(symbol.kind), `${where} unexpected kind ${JSON.stringify(symbol.kind)}`)
    assert.equal(typeof symbol.name, 'string', `${where} name`)
    assert.ok(symbol.name.length > 0, `${where} empty name`)
    assert.ok(Number.isInteger(symbol.line) && symbol.line >= 1, `${where} line`)
    assert.ok(Number.isInteger(symbol.column) && symbol.column >= 1, `${where} column`)
    if ('attribute' in symbol) assert.equal(typeof symbol.attribute, 'string', `${where} attribute`)
  }
  return outline
}

function validateSwiftAnalysis(label, input, raw) {
  const info = parseJson(label, input, raw)
  assert.equal(typeof info, 'object', `${label}: analysis object`)
  const numericKeys = [
    'lines', 'bytes', 'codeLines', 'commentLines', 'blankLines', 'tokens', 'comments',
    'functions', 'types', 'complexity', 'maxFunctionComplexity', 'maxNesting',
  ]
  for (const key of numericKeys) {
    assert.ok(Number.isInteger(info[key]) && info[key] >= 0, `${label}: analysis ${key}=${info[key]}`)
  }
  assert.equal(info.bytes, Buffer.byteLength(input, 'utf8'), `${label}: analysis bytes`)
  assert.equal(info.codeLines + info.commentLines + info.blankLines, info.lines, `${label}: line classes`)
  assert.ok(Array.isArray(info.viewTypes) && info.viewTypes.every(name => typeof name === 'string'), `${label}: viewTypes`)
  for (const key of ['swiftui', 'importsSwiftUI', 'hasViewType', 'hasBody', 'someView']) {
    assert.equal(typeof info[key], 'boolean', `${label}: analysis ${key}`)
  }
  return info
}

function validateKotlinTokens(label, input, raw) {
  const tokens = parseJson(label, input, raw)
  assert.ok(Array.isArray(tokens), `${label}: lexer must return an array`)
  const bytes = Buffer.from(input, 'utf8')
  let previousEnd = 0
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    const where = `${label}: token ${i}`
    assert.equal(typeof token, 'object', where)
    assert.ok(KOTLIN_KINDS.has(token.kind), `${where} unexpected kind ${JSON.stringify(token.kind)}`)
    assert.equal(typeof token.text, 'string', `${where} text`)
    for (const key of ['line', 'col', 'endLine', 'endCol', 'start', 'end']) {
      assert.ok(Number.isInteger(token[key]) && token[key] >= 0, `${where} ${key}=${token[key]}`)
    }
    assert.ok(token.line >= 1 && token.col >= 1 && token.endCol >= 1, `${where} positions`)
    assert.ok(token.endLine >= token.line, `${where} endLine`)
    assert.ok(token.end >= token.start, `${where} end >= start`)
    assert.ok(token.end <= bytes.length, `${where} span outside input`)
    assert.ok(token.start >= previousEnd, `${where} overlapping token`)
    assert.equal(bytes.subarray(token.start, token.end).toString('utf8'), token.text, `${where} text slice`)
    previousEnd = token.end
  }
  return tokens
}

function validateKotlinError(label, raw) {
  const result = parseJson(label, label, raw)
  assert.equal(typeof result, 'object', `${label}: lex_error object`)
  assert.equal(typeof result.ok, 'boolean', `${label}: lex_error ok`)
  if (!result.ok) {
    assert.ok(Number.isInteger(result.line) && result.line >= 1, `${label}: lex_error line`)
    assert.ok(Number.isInteger(result.col) && result.col >= 1, `${label}: lex_error col`)
    assert.ok(Number.isInteger(result.code) && result.code >= 1, `${label}: lex_error code`)
    assert.equal(typeof result.message, 'string', `${label}: lex_error message`)
    assert.ok(result.message.length > 0, `${label}: lex_error message non-empty`)
  }
  return result
}

function validateKotlinBalance(label, raw) {
  const result = parseJson(label, label, raw)
  assert.equal(typeof result, 'object', `${label}: balance object`)
  assert.equal(typeof result.ok, 'boolean', `${label}: balance ok`)
  if (!result.ok) {
    assert.ok(BALANCE_REASONS.has(result.reason), `${label}: unexpected balance reason ${result.reason}`)
    assert.ok(Number.isInteger(result.line) && result.line >= 1, `${label}: balance line`)
    assert.ok(Number.isInteger(result.col) && result.col >= 1, `${label}: balance col`)
    assert.equal(typeof result.expected, 'string', `${label}: balance expected`)
    assert.equal(typeof result.found, 'string', `${label}: balance found`)
    if ('openLine' in result) {
      assert.ok(Number.isInteger(result.openLine) && result.openLine >= 1, `${label}: balance openLine`)
      assert.ok(Number.isInteger(result.openCol) && result.openCol >= 1, `${label}: balance openCol`)
    }
  }
  return result
}

function validateKotlinOutline(label, raw, expectedKinds = KOTLIN_OUTLINE_KINDS) {
  const outline = parseJson(label, label, raw)
  assert.equal(typeof outline, 'object', `${label}: outline object`)
  assert.equal(typeof outline.package, 'string', `${label}: outline package`)
  assert.ok(Array.isArray(outline.imports) && outline.imports.every(name => typeof name === 'string'), `${label}: outline imports`)
  assert.ok(Array.isArray(outline.symbols), `${label}: outline symbols`)
  for (let i = 0; i < outline.symbols.length; i++) {
    const symbol = outline.symbols[i]
    const where = `${label}: symbol ${i}`
    assert.equal(typeof symbol, 'object', where)
    assert.ok(expectedKinds.has(symbol.kind), `${where} unexpected kind ${JSON.stringify(symbol.kind)}`)
    assert.equal(typeof symbol.name, 'string', `${where} name`)
    assert.ok(symbol.name.length > 0, `${where} empty name`)
    assert.ok(Number.isInteger(symbol.line) && symbol.line >= 1, `${where} line`)
    assert.ok(Number.isInteger(symbol.col) && symbol.col >= 1, `${where} col`)
    assert.equal(typeof symbol.activity, 'boolean', `${where} activity`)
    assert.equal(typeof symbol.composable, 'boolean', `${where} composable`)
    assert.ok(Array.isArray(symbol.annotations) && symbol.annotations.every(name => typeof name === 'string'), `${where} annotations`)
    if ('super' in symbol) assert.equal(typeof symbol.super, 'string', `${where} super`)
    if ('receiver' in symbol) assert.equal(typeof symbol.receiver, 'string', `${where} receiver`)
  }
  return outline
}

function validateXmlCheck(label, raw) {
  const result = parseJson(label, label, raw)
  assert.equal(typeof result, 'object', `${label}: xml_check object`)
  assert.equal(typeof result.ok, 'boolean', `${label}: xml ok`)
  if (result.ok) {
    assert.equal(typeof result.root, 'string', `${label}: xml root`)
    assert.ok(result.root.length > 0, `${label}: xml root non-empty`)
    assert.ok(Number.isInteger(result.elements) && result.elements >= 1, `${label}: xml elements`)
  } else {
    assert.ok(XML_REASONS.has(result.reason), `${label}: unexpected xml reason ${result.reason}`)
    assert.ok(Number.isInteger(result.line) && result.line >= 1, `${label}: xml line`)
    assert.ok(Number.isInteger(result.col) && result.col >= 1, `${label}: xml col`)
    assert.equal(typeof result.expected, 'string', `${label}: xml expected`)
    assert.equal(typeof result.found, 'string', `${label}: xml found`)
    if ('openLine' in result) {
      assert.ok(Number.isInteger(result.openLine) && result.openLine >= 1, `${label}: xml openLine`)
      assert.ok(Number.isInteger(result.openCol) && result.openCol >= 1, `${label}: xml openCol`)
    }
  }
  return result
}

function validateXmlIds(label, raw) {
  const ids = parseJson(label, label, raw)
  assert.ok(Array.isArray(ids), `${label}: xml_ids array`)
  for (const id of ids) assert.equal(typeof id, 'string', `${label}: xml id string`)
  return ids
}

// ---------------------------------------------------------------------------
// SVG path/color fuzz helpers
// ---------------------------------------------------------------------------

const ALL_PATH_COMMANDS = ['M', 'm', 'L', 'l', 'H', 'h', 'V', 'v', 'C', 'c', 'S', 's', 'Q', 'q', 'T', 't', 'A', 'a', 'Z', 'z']
const ARC_FLAGS = new Set(['large', 'sweep'])

function fmtNumber(rng, value) {
  if (rng() < 0.12) return `${value / 10}e1`
  return String(value)
}

function formatArgs(rng, args, isArc = false) {
  let result = ''
  let items = args
  if (isArc && rng() < 0.4) {
    // Arc large-arc and sweep flags may be written adjacently.
    items = [args[0], args[1], args[2], args[3] + args[4], args[5], args[6]]
  }
  for (const item of items) {
    if (result.length > 0) {
      if (rng() < 0.2 && item.startsWith('-')) {
        // Compact negative numbers need no separator.
      } else {
        result += pick(rng, [' ', ', ', ' , ', '  '])
      }
    }
    result += item
  }
  return result
}

function makePath(seed, index, usedCommands) {
  const rng = rng32(seed ^ (index * 0x9e3779b1))
  const start = pick(rng, ['M', 'm'])
  usedCommands.add(start)
  let x = randInt(rng, -180, 180) + pick(rng, [0, 0.25, 0.5, 0.75])
  let y = randInt(rng, -180, 180) + pick(rng, [0, 0.25, 0.5, 0.75])
  const sx = fmtNumber(rng, x)
  const sy = fmtNumber(rng, y)
  let path = start + formatArgs(rng, [sx, sy])
  const firstPoint = [Number(sx), Number(sy)]
  const segments = randInt(rng, 7, 14)
  for (let s = 0; s < segments; s++) {
    const chooseCycling = rng() < 0.6
    const command = chooseCycling
      ? ALL_PATH_COMMANDS[(index * 5 + s) % ALL_PATH_COMMANDS.length]
      : pick(rng, ALL_PATH_COMMANDS)
    usedCommands.add(command)
    const upper = command.toUpperCase()
    if (upper === 'Z') {
      path += pick(rng, [' ', '']) + command
      continue
    }
    let args = []
    if (upper === 'M' || upper === 'L' || upper === 'T') {
      args = [fmtNumber(rng, randInt(rng, -180, 180) + pick(rng, [0, 0.5])),
        fmtNumber(rng, randInt(rng, -180, 180) + pick(rng, [0, 0.5]))]
    } else if (upper === 'H') {
      args = [fmtNumber(rng, randInt(rng, -180, 180) + pick(rng, [0, 0.5]))]
    } else if (upper === 'V') {
      args = [fmtNumber(rng, randInt(rng, -180, 180) + pick(rng, [0, 0.5]))]
    } else if (upper === 'C') {
      args = Array.from({ length: 6 }, () => fmtNumber(rng, randInt(rng, -180, 180) + pick(rng, [0, 0.5])))
    } else if (upper === 'S' || upper === 'Q') {
      args = Array.from({ length: 4 }, () => fmtNumber(rng, randInt(rng, -180, 180) + pick(rng, [0, 0.5])))
    } else if (upper === 'A') {
      const rx = randInt(rng, 0, 150) + pick(rng, [0, 0.5])
      const ry = randInt(rng, 0, 150) + pick(rng, [0, 0.5])
      const rotation = randInt(rng, -360, 360)
      const large = randInt(rng, 0, 1)
      const sweep = randInt(rng, 0, 1)
      const ex = fmtNumber(rng, randInt(rng, -180, 180) + pick(rng, [0, 0.5]))
      const ey = fmtNumber(rng, randInt(rng, -180, 180) + pick(rng, [0, 0.5]))
      args = [
        fmtNumber(rng, rx), fmtNumber(rng, ry), String(rotation),
        String(large), String(sweep), ex, ey,
      ]
      path += pick(rng, [' ', '']) + command + formatArgs(rng, args, true)
      continue
    }
    path += pick(rng, [' ', '']) + command + formatArgs(rng, args)
  }
  return { path, firstPoint }
}

function validatePathInvariants(label, path, expectedFirstPoint = null) {
  const count = callNoTrap(label, path, () => svgApi.parse_svg_path(path))
  const cells = floats()
  const cellCount = Number(cells[17])
  const f = Array.from(cells.slice(0, 64 + cellCount * 7))
  assert.equal(f[16], 0, `${label}: parse status must be ok for ${preview(path)}`)
  assert.ok(Number.isInteger(count) && count >= 1, `${label}: command count ${count}`)
  assert.equal(f[17], count, `${label}: command count cell`)
  assert.ok(f[18] >= 1, `${label}: subpath count ${f[18]}`)
  assert.ok(f[19] >= 1, `${label}: flattened point count ${f[19]}`)
  const [minX, minY, maxX, maxY, length] = f.slice(20, 25)
  for (const value of [minX, minY, maxX, maxY, length]) {
    assert.ok(Number.isFinite(value), `${label}: non-finite path metric ${value}`)
  }
  assert.ok(minX <= maxX && minY <= maxY, `${label}: inverted bbox`)
  assert.ok(length >= 0, `${label}: negative length`)
  if (expectedFirstPoint) {
    close(f[64 + 1], expectedFirstPoint[0], 1e-9, `${label}: first x`)
    close(f[64 + 2], expectedFirstPoint[1], 1e-9, `${label}: first y`)
    assert.equal(f[64], 0, `${label}: first command must be MoveTo`)
  }
  for (let i = 0; i < count; i++) {
    const base = 64 + i * 7
    const op = f[base]
    assert.ok(op === 0 || op === 1 || op === 2 || op === 3, `${label}: command ${i} op ${op}`)
    for (let k = 1; k < 7; k++) {
      assert.ok(Number.isFinite(f[base + k]), `${label}: command ${i} param ${k} finite`)
    }
  }
  assert.equal(callNoTrap(label, path, () => svgApi.path_command_count(path)), count, `${label}: path_command_count`)
  assert.equal(callNoTrap(label, path, () => svgApi.path_subpath_count(path)), f[18], `${label}: path_subpath_count`)
  assert.equal(callNoTrap(label, path, () => svgApi.path_point_count(path)), f[19], `${label}: path_point_count`)
  close(callNoTrap(label, path, () => svgApi.path_min_x(path)), minX, 1e-12, `${label}: min_x`)
  close(callNoTrap(label, path, () => svgApi.path_min_y(path)), minY, 1e-12, `${label}: min_y`)
  close(callNoTrap(label, path, () => svgApi.path_max_x(path)), maxX, 1e-12, `${label}: max_x`)
  close(callNoTrap(label, path, () => svgApi.path_max_y(path)), maxY, 1e-12, `${label}: max_y`)
  close(callNoTrap(label, path, () => svgApi.path_width(path)), maxX - minX, 1e-12, `${label}: width`)
  close(callNoTrap(label, path, () => svgApi.path_height(path)), maxY - minY, 1e-12, `${label}: height`)
  close(callNoTrap(label, path, () => svgApi.path_length(path)), length, 1e-12, `${label}: length`)
  const hit = callNoTrap(label, path, () => svgApi.point_in_path(path, (minX + maxX) / 2, (minY + maxY) / 2, false))
  assert.equal(typeof hit, 'boolean', `${label}: point_in_path boolean`)
  assert.ok(Number.isInteger(callNoTrap(label, path, () => svgApi.path_winding(path, 0, 0))), `${label}: winding integer`)

  // The currently parsed path mirrors the workspace cells and query API.
  callNoTrap(label, path, () => svgApi.parse_svg_path(path))
  assert.equal(svgApi.parsed_command_count(), count, `${label}: parsed_command_count`)
  assert.equal(svgApi.parsed_subpath_count(), f[18], `${label}: parsed_subpath_count`)
  assert.equal(svgApi.parsed_point_count(), f[19], `${label}: parsed_point_count`)
  close(svgApi.parsed_min_x(), minX, 1e-12, `${label}: parsed_min_x`)
  close(svgApi.parsed_max_y(), maxY, 1e-12, `${label}: parsed_max_y`)
  close(svgApi.parsed_length(), length, 1e-12, `${label}: parsed_length`)
  for (let i = 0; i < Math.min(Number(f[19]), 8); i++) {
    const x = svgApi.flat_x(i)
    const y = svgApi.flat_y(i)
    assert.ok(Number.isFinite(x) && Number.isFinite(y), `${label}: flat point ${i} finite`)
  }
  return { count, f, hit }
}

function packRgba(r, g, b, a = 255) {
  return (((r & 255) * 16777216) + ((g & 255) * 65536) + ((b & 255) * 256) + (a & 255)) >>> 0
}

function clampChannel(value) {
  const clamped = value < 0 ? 0 : value > 255 ? 255 : value
  return Math.floor(clamped + 0.500000001)
}

function clampAlpha(alpha) {
  const clamped = alpha < 0 ? 0 : alpha > 1 ? 1 : alpha
  return Math.floor(clamped * 255 + 0.500000001)
}

function hslReference(hDeg, sInput, lInput, alpha = 1) {
  const s = Math.max(0, Math.min(1, sInput))
  const l = Math.max(0, Math.min(1, lInput))
  const wrapped = hDeg - Math.trunc(hDeg / 360) * 360
  const h = (wrapped < 0 ? wrapped + 360 : wrapped) / 360
  const hueToRgb = (p, q, tInput) => {
    let t = tInput
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 0.5) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  let r
  let g
  let b
  if (s === 0) {
    r = g = b = l
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s
    const p = 2 * l - q
    r = hueToRgb(p, q, h + 1 / 3)
    g = hueToRgb(p, q, h)
    b = hueToRgb(p, q, h - 1 / 3)
  }
  return packRgba(clampChannel(r * 255), clampChannel(g * 255), clampChannel(b * 255), clampAlpha(alpha))
}

function mixedCase(rng, name) {
  let out = ''
  for (const ch of name) out += rng() < 0.5 ? ch.toUpperCase() : ch
  return out
}

// Standard CSS named colors (same table shipped in the engine).
const NAMED_COLOR_TABLE = (
  'transparent=00000000;aliceblue=f0f8ffff;antiquewhite=faebd7ff;aqua=00ffffff;' +
  'aquamarine=7fffd4ff;azure=f0ffffff;beige=f5f5dcff;bisque=ffe4c4ff;black=000000ff;' +
  'blanchedalmond=ffebcdff;blue=0000ffff;blueviolet=8a2be2ff;brown=a52a2aff;' +
  'burlywood=deb887ff;cadetblue=5f9ea0ff;chartreuse=7fff00ff;chocolate=d2691eff;' +
  'coral=ff7f50ff;cornflowerblue=6495edff;cornsilk=fff8dcff;crimson=dc143cff;' +
  'cyan=00ffffff;darkblue=00008bff;darkcyan=008b8bff;darkgoldenrod=b8860bff;' +
  'darkgray=a9a9a9ff;darkgreen=006400ff;darkgrey=a9a9a9ff;darkkhaki=bdb76bff;' +
  'darkmagenta=8b008bff;darkolivegreen=556b2fff;darkorange=ff8c00ff;darkorchid=9932ccff;' +
  'darkred=8b0000ff;darksalmon=e9967aff;darkseagreen=8fbc8fff;darkslateblue=483d8bff;' +
  'darkslategray=2f4f4fff;darkslategrey=2f4f4fff;darkturquoise=00ced1ff;darkviolet=9400d3ff;' +
  'deeppink=ff1493ff;deepskyblue=00bfffff;dimgray=696969ff;dimgrey=696969ff;' +
  'dodgerblue=1e90ffff;firebrick=b22222ff;floralwhite=fffaf0ff;forestgreen=228b22ff;' +
  'fuchsia=ff00ffff;gainsboro=dcdcdcff;ghostwhite=f8f8ffff;gold=ffd700ff;goldenrod=daa520ff;' +
  'gray=808080ff;green=008000ff;greenyellow=adff2fff;grey=808080ff;honeydew=f0fff0ff;' +
  'hotpink=ff69b4ff;indianred=cd5c5cff;indigo=4b0082ff;ivory=fffff0ff;khaki=f0e68cff;' +
  'lavender=e6e6faff;lavenderblush=fff0f5ff;lawngreen=7cfc00ff;lemonchiffon=fffacdff;' +
  'lightblue=add8e6ff;lightcoral=f08080ff;lightcyan=e0ffffff;lightgoldenrodyellow=fafad2ff;' +
  'lightgray=d3d3d3ff;lightgreen=90ee90ff;lightgrey=d3d3d3ff;lightpink=ffb6c1ff;' +
  'lightsalmon=ffa07aff;lightseagreen=20b2aaff;lightskyblue=87cefaff;lightslategray=778899ff;' +
  'lightslategrey=778899ff;lightsteelblue=b0c4deff;lightyellow=ffffe0ff;lime=00ff00ff;' +
  'limegreen=32cd32ff;linen=faf0e6ff;magenta=ff00ffff;maroon=800000ff;mediumaquamarine=66cdaaff;' +
  'mediumblue=0000cdff;mediumorchid=ba55d3ff;mediumpurple=9370dbff;mediumseagreen=3cb371ff;' +
  'mediumslateblue=7b68eeff;mediumspringgreen=00fa9aff;mediumturquoise=48d1ccff;' +
  'mediumvioletred=c71585ff;midnightblue=191970ff;mintcream=f5fffaff;mistyrose=ffe4e1ff;' +
  'moccasin=ffe4b5ff;navajowhite=ffdeadff;navy=000080ff;oldlace=fdf5e6ff;olive=808000ff;' +
  'olivedrab=6b8e23ff;orange=ffa500ff;orangered=ff4500ff;orchid=da70d6ff;palegoldenrod=eee8aaff;' +
  'palegreen=98fb98ff;paleturquoise=afeeeeff;palevioletred=db7093ff;papayawhip=ffefd5ff;' +
  'peachpuff=ffdab9ff;peru=cd853fff;pink=ffc0cbff;plum=dda0ddff;powderblue=b0e0e6ff;' +
  'purple=800080ff;rebeccapurple=663399ff;red=ff0000ff;rosybrown=bc8f8fff;royalblue=4169e1ff;' +
  'saddlebrown=8b4513ff;salmon=fa8072ff;sandybrown=f4a460ff;seagreen=2e8b57ff;seashell=fff5eeff;' +
  'sienna=a0522dff;silver=c0c0c0ff;skyblue=87ceebff;slateblue=6a5acdff;slategray=708090ff;' +
  'slategrey=708090ff;snow=fffafaff;springgreen=00ff7fff;steelblue=4682b4ff;tan=d2b48cff;' +
  'teal=008080ff;thistle=d8bfd8ff;tomato=ff6347ff;turquoise=40e0d0ff;violet=ee82eeff;' +
  'wheat=f5deb3ff;white=ffffffff;whitesmoke=f5f5f5ff;yellow=ffff00ff;yellowgreen=9acd32ff;'
).split(';').filter(Boolean).map(entry => {
  const [name, hex] = entry.split('=')
  return [name, parseInt(hex, 16) >>> 0]
})
const NAMED_COLORS = new Map(NAMED_COLOR_TABLE)

// ---------------------------------------------------------------------------
// Unicode differential fuzz helpers
// ---------------------------------------------------------------------------

const CASE_FOLD_SPECIAL = new Map([
  ['ß', 'ss'], ['ẞ', 'ss'], ['ς', 'σ'], ['ſ', 's'], ['İ', 'i\u0307'],
  ['ﬀ', 'ff'], ['ﬁ', 'fi'], ['ﬂ', 'fl'], ['ﬃ', 'ffi'], ['ﬄ', 'ffl'],
])
const STRIP_SPECIAL = new Map([
  ['Ð', 'D'], ['ð', 'd'], ['Ø', 'O'], ['ø', 'o'], ['ẞ', 'S'],
  ['Œ', 'O'], ['œ', 'o'], ['ſ', 's'], ['Ĳ', 'I'], ['ĳ', 'i'],
  ['Ł', 'L'], ['ł', 'l'], ['Ħ', 'H'], ['ħ', 'h'], ['Ŧ', 'T'], ['ŧ', 't'],
  ['ς', 'σ'],
])

function caseFoldReference(string) {
  let out = ''
  for (const ch of string) out += CASE_FOLD_SPECIAL.get(ch) ?? ch.toLowerCase()
  return out
}

function stripDiacriticsReference(string) {
  let out = ''
  for (const ch of string) {
    const special = STRIP_SPECIAL.get(ch)
    if (special !== undefined) {
      out += special
      continue
    }
    const cp = ch.codePointAt(0)
    // unicode-core strips combining marks in its table without decomposing
    // Hangul syllables or Japanese kana (U+3099/U+309A are not in its table).
    if ((cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0x3040 && cp <= 0x30ff)) out += ch
    else out += ch.normalize('NFD').replace(/\p{M}/gu, '')
  }
  return out
}

function buildUnicodeCorpus(seed = 0xc0ffee, count = 360) {
  const rng = rng32(seed)
  const corpus = [
    '', 'a', 'A', 'é', 'café', 'naïve', 'e\u0301', '\u0301', '中文',
    '😀', 'A😀B', '𐐷', '𝄞', '👨‍👩‍👧‍👦', 'Straße', 'Σς', 'İ', 'ﬁ',
    'Øresund', 'Ðð', 'ẞ', '日本語のテキスト', '한글', 'a\u0301e\u0300i\u0302o\u0303u\u0308',
  ]
  const asciiPool = []
  for (let c = 0; c <= 0x7e; c++) asciiPool.push(String.fromCharCode(c))
  asciiPool.push('\t', '\n', '\r', '\u0000', '\u001f')
  const latinPool = []
  for (let c = 0xa0; c <= 0xff; c++) latinPool.push(String.fromCharCode(c))
  const combiningPool = []
  for (let c = 0x300; c <= 0x36f; c++) combiningPool.push(String.fromCharCode(c))
  const emojiPools = [
    [0x1f600, 0x1f64f], [0x1f680, 0x1f6ff], [0x1f300, 0x1f5ff],
    [0x1f900, 0x1faFF], [0x1f1e6, 0x1f1ff],
  ]
  const cjkPick = () => {
    const choice = randInt(rng, 0, 4)
    if (choice === 0) return String.fromCodePoint(randInt(rng, 0x4e00, 0x9fff))
    if (choice === 1) return String.fromCodePoint(randInt(rng, 0x3040, 0x309f))
    if (choice === 2) return String.fromCodePoint(randInt(rng, 0x30a0, 0x30ff))
    if (choice === 3) return String.fromCodePoint(randInt(rng, 0xac00, 0xd7a3))
    return String.fromCodePoint(randInt(rng, 0x20000, 0x2a6d6))
  }
  const emojiPick = () => {
    const [lo, hi] = pick(rng, emojiPools)
    return String.fromCodePoint(randInt(rng, lo, hi))
  }
  while (corpus.length < count) {
    const mode = (corpus.length - 24) % 6
    const length = randInt(rng, 0, 22)
    let value = ''
    if (mode === 0) {
      for (let i = 0; i < length; i++) value += pick(rng, asciiPool)
    } else if (mode === 1) {
      for (let i = 0; i < length; i++) {
        value += rng() < 0.75 ? pick(rng, latinPool) : pick(rng, asciiPool)
      }
    } else if (mode === 2) {
      for (let i = 0; i < length; i++) value += cjkPick()
    } else if (mode === 3) {
      for (let i = 0; i < length; i++) {
        const base = pick(rng, [pick(rng, asciiPool), pick(rng, latinPool), cjkPick()])
        const marks = randInt(rng, 0, 4)
        value += base
        for (let m = 0; m < marks; m++) value += pick(rng, combiningPool)
      }
    } else if (mode === 4) {
      for (let i = 0; i < length; i++) {
        value += emojiPick()
        if (rng() < 0.25) value += '\u200d'
        if (rng() < 0.25) value += emojiPick()
      }
    } else {
      for (let i = 0; i < length; i++) {
        const roll = randInt(rng, 0, 5)
        if (roll === 0) value += pick(rng, asciiPool)
        else if (roll === 1) value += pick(rng, latinPool)
        else if (roll === 2) value += cjkPick()
        else if (roll === 3) value += pick(rng, combiningPool)
        else if (roll === 4) value += emojiPick()
        else value += pick(rng, ['ß', 'Σ', 'ς', 'İ', 'ﬁ', 'Ø', 'ð', 'e\u0301', '👨‍👩‍👧‍👦'])
      }
    }
    corpus.push(value)
  }
  return corpus
}

const unicodeCorpus = buildUnicodeCorpus()

// ---------------------------------------------------------------------------
// Tests: Swift lexer fuzz + real templates
// ---------------------------------------------------------------------------

test('swift-lexer-core fuzz: 360 mutated/truncated/malformed inputs never trap and return valid JSON', () => {
  const swiftSources = swiftTemplates.map(template => template.source)
  const corpus = buildLexerFuzzCorpus({
    seed: 0x51f7f00d,
    templates: swiftSources,
    soup: SWIFT_SOUP,
    nasty: swiftNastyCases(),
    count: 360,
  })
  assert.ok(corpus.length >= 360, `expected 360+ Swift fuzz cases, got ${corpus.length}`)
  let jsonCalls = 0
  for (let index = 0; index < corpus.length; index++) {
    const { label, input } = corpus[index]
    const context = `swift fuzz[${index}:${label}]`
    const rawTokens = callNoTrap(context, input, () => swiftApi.tokenize(input))
    validateSwiftTokens(context, input, rawTokens)
    jsonCalls++

    const rawBalance = callNoTrap(context, input, () => swiftApi.check_balanced(input))
    const balance = validateSwiftBalance(context, input, rawBalance)
    jsonCalls++
    assert.equal(callNoTrap(context, input, () => swiftApi.is_balanced(input)), balance.ok, `${context}: is_balanced`)

    const rawOutline = callNoTrap(context, input, () => swiftApi.outline(input))
    validateSwiftOutline(context, input, rawOutline)
    jsonCalls++

    const rawAnalysis = callNoTrap(context, input, () => swiftApi.analyze(input))
    const info = validateSwiftAnalysis(context, input, rawAnalysis)
    jsonCalls++
    assert.equal(info.swiftui, callNoTrap(context, input, () => swiftApi.is_swiftui(input)), `${context}: is_swiftui`)
    assert.equal(info.hasBody, callNoTrap(context, input, () => swiftApi.has_body(input)), `${context}: has_body`)
    assert.equal(typeof info.swiftui, 'boolean')
    assert.equal(typeof info.hasBody, 'boolean')
  }
  assert.equal(jsonCalls, corpus.length * 4)
  assert.ok(corpus.length >= 360)
})

test('real Swift templates tokenize, outline, balance, analyze and detect SwiftUI cleanly', () => {
  assert.ok(swiftTemplates.length >= 3, `expected real Swift templates, found ${swiftTemplates.length}`)
  for (const template of swiftTemplates) {
    const { name, source } = template
    const rawTokens = callNoTrap('swift-template', source, () => swiftApi.tokenize(source))
    const tokens = validateSwiftTokens(`swift template ${name}`, source, rawTokens)
    assert.ok(tokens.length > 10, `${name}: expected real tokens`)
    const rawOutline = callNoTrap('swift-template', source, () => swiftApi.outline(source))
    const outline = validateSwiftOutline(`swift template ${name}`, source, rawOutline)
    assert.ok(outline.some(symbol => symbol.kind === 'struct' && symbol.name === 'ContentView'), `${name}: ContentView struct`)
    const rawBalance = callNoTrap('swift-template', source, () => swiftApi.check_balanced(source))
    const balance = validateSwiftBalance(`swift template ${name}`, source, rawBalance)
    assert.equal(balance.ok, true, `${name}: balanced`)
    assert.equal(swiftApi.is_balanced(source), true, `${name}: is_balanced`)
    const rawInfo = callNoTrap('swift-template', source, () => swiftApi.analyze(source))
    const info = validateSwiftAnalysis(`swift template ${name}`, source, rawInfo)
    assert.equal(info.swiftui, true, `${name}: swiftui`)
    assert.equal(info.importsSwiftUI, true, `${name}: importsSwiftUI`)
    assert.equal(info.hasBody, true, `${name}: hasBody`)
    assert.ok(info.viewTypes.includes('ContentView'), `${name}: viewTypes`)
    assert.equal(swiftApi.is_swiftui(source), true, `${name}: is_swiftui`)
    assert.equal(swiftApi.has_body(source), true, `${name}: has_body`)
  }
  assert.ok(allTemplateFiles.some(file => file.endsWith('.swift')))
})

// ---------------------------------------------------------------------------
// Tests: Kotlin/Java/XML lexer fuzz + real templates
// ---------------------------------------------------------------------------

test('kotlin-lexer-core fuzz: 360 mutated/truncated/malformed inputs never trap and return valid JSON', () => {
  const kotlinSources = kotlinTemplates.map(template => template.source)
  const corpus = buildLexerFuzzCorpus({
    seed: 0x4b0771f0,
    templates: kotlinSources,
    soup: KOTLIN_SOUP,
    nasty: kotlinNastyCases(),
    count: 360,
  })
  assert.ok(corpus.length >= 360, `expected 360+ Kotlin fuzz cases, got ${corpus.length}`)
  let jsonCalls = 0
  for (let index = 0; index < corpus.length; index++) {
    const { label, input } = corpus[index]
    const context = `kotlin fuzz[${index}:${label}]`

    const rawKotlin = callNoTrap(context, input, () => kotlinApi.lex_kotlin(input))
    const kotlinTokens = validateKotlinTokens(`${context} kotlin`, input, rawKotlin)
    jsonCalls++
    assert.equal(callNoTrap(context, input, () => kotlinApi.token_count(input, 'kotlin')), kotlinTokens.length, `${context}: kotlin token_count`)
    assert.equal(callNoTrap(context, input, () => kotlinApi.lex(input, 'kotlin')), rawKotlin, `${context}: lex kotlin`)
    assert.equal(callNoTrap(context, input, () => kotlinApi.lex(input, 'KOTLIN')), rawKotlin, `${context}: lex KOTLIN`)
    assert.equal(callNoTrap(context, input, () => kotlinApi.tokenize(input)), rawKotlin, `${context}: tokenize`)

    const rawJava = callNoTrap(context, input, () => kotlinApi.lex_java(input))
    const javaTokens = validateKotlinTokens(`${context} java`, input, rawJava)
    jsonCalls++
    assert.equal(callNoTrap(context, input, () => kotlinApi.token_count(input, 'java')), javaTokens.length, `${context}: java token_count`)
    assert.equal(callNoTrap(context, input, () => kotlinApi.lex(input, 'java')), rawJava, `${context}: lex java`)
    assert.equal(callNoTrap(context, input, () => kotlinApi.lex(input, 'JAVA')), rawJava, `${context}: lex JAVA`)

    validateKotlinError(`${context} kotlin lex_error`, callNoTrap(context, input, () => kotlinApi.lex_error(input, 'kotlin')))
    jsonCalls++
    validateKotlinError(`${context} java lex_error`, callNoTrap(context, input, () => kotlinApi.lex_error(input, 'java')))
    jsonCalls++

    const rawBalance = callNoTrap(context, input, () => kotlinApi.balance_check(input))
    const balance = validateKotlinBalance(`${context} balance`, rawBalance)
    jsonCalls++
    assert.equal(callNoTrap(context, input, () => kotlinApi.check_balanced(input)), rawBalance, `${context}: check_balanced`)
    assert.equal(callNoTrap(context, input, () => kotlinApi.is_balanced(input)), balance.ok, `${context}: is_balanced`)
    assert.equal(callNoTrap(context, input, () => kotlinApi.balanced(input)), balance.ok, `${context}: balanced`)
    assert.equal(callNoTrap(context, input, () => kotlinApi.balance_line(input)), balance.ok ? 0 : balance.line, `${context}: balance_line`)
    assert.equal(callNoTrap(context, input, () => kotlinApi.balance_col(input)), balance.ok ? 0 : balance.col, `${context}: balance_col`)
    const rawJavaBalance = callNoTrap(context, input, () => kotlinApi.balance_check_lang(input, 'java'))
    validateKotlinBalance(`${context} java balance`, rawJavaBalance)
    jsonCalls++
    assert.equal(callNoTrap(context, input, () => kotlinApi.balance_check_lang(input, 'KOTLIN')), rawBalance, `${context}: balance_check_lang KOTLIN`)

    const rawKotlinOutline = callNoTrap(context, input, () => kotlinApi.outline(input))
    validateKotlinOutline(`${context} kotlin outline`, rawKotlinOutline)
    jsonCalls++
    assert.equal(callNoTrap(context, input, () => kotlinApi.outline_lang(input, 'kotlin')), rawKotlinOutline, `${context}: outline_lang kotlin`)
    const rawJavaOutline = callNoTrap(context, input, () => kotlinApi.outline_java(input))
    validateKotlinOutline(`${context} java outline`, rawJavaOutline)
    jsonCalls++
    assert.equal(callNoTrap(context, input, () => kotlinApi.outline_lang(input, 'java')), rawJavaOutline, `${context}: outline_lang java`)
  }
  assert.ok(corpus.length >= 360)
})

test('real Kotlin, Java and Android XML templates tokenize, outline and validate cleanly', () => {
  assert.ok(kotlinTemplates.length >= 3, `expected real Kotlin templates, found ${kotlinTemplates.length}`)
  for (const template of kotlinTemplates) {
    const { name, source } = template
    const rawTokens = callNoTrap('kotlin-template', source, () => kotlinApi.lex_kotlin(source))
    const tokens = validateKotlinTokens(`kotlin template ${name}`, source, rawTokens)
    assert.ok(tokens.length > 20, `${name}: expected real tokens`)
    const lexError = validateKotlinError(`kotlin template ${name} lex_error`, kotlinApi.lex_error(source, 'kotlin'))
    assert.equal(lexError.ok, true, `${name}: lex_error ok`)
    const balance = validateKotlinBalance(`kotlin template ${name} balance`, kotlinApi.balance_check(source))
    assert.equal(balance.ok, true, `${name}: balanced`)
    assert.equal(kotlinApi.balanced(source), true, `${name}: is_balanced`)
    const outline = validateKotlinOutline(`kotlin template ${name} outline`, kotlinApi.outline(source))
    assert.ok(outline.package.length > 0, `${name}: package`)
    assert.ok(outline.imports.length > 0, `${name}: imports`)
    assert.ok(outline.symbols.some(symbol => symbol.name === 'MainActivity' && symbol.kind === 'class'), `${name}: MainActivity`)
    assert.ok(outline.symbols.some(symbol => symbol.name === 'onCreate' && symbol.kind === 'fun'), `${name}: onCreate`)
  }

  assert.ok(javaTemplates.length >= 2, `expected real Java templates, found ${javaTemplates.length}`)
  for (const template of javaTemplates) {
    const { name, source } = template
    const rawTokens = callNoTrap('java-template', source, () => kotlinApi.lex_java(source))
    const tokens = validateKotlinTokens(`java template ${name}`, source, rawTokens)
    assert.ok(tokens.length > 20, `${name}: expected real tokens`)
    const lexError = validateKotlinError(`java template ${name} lex_error`, kotlinApi.lex_error(source, 'java'))
    assert.equal(lexError.ok, true, `${name}: lex_error ok`)
    const balance = validateKotlinBalance(`java template ${name} balance`, kotlinApi.balance_check_lang(source, 'java'))
    assert.equal(balance.ok, true, `${name}: balanced`)
    const outline = validateKotlinOutline(`java template ${name} outline`, kotlinApi.outline_java(source))
    assert.ok(outline.package.length > 0, `${name}: package`)
    assert.ok(outline.symbols.some(symbol => symbol.name === 'MainActivity' && symbol.kind === 'class'), `${name}: MainActivity`)
  }

  assert.ok(xmlTemplates.length >= 7, `expected real XML templates, found ${xmlTemplates.length}`)
  for (const template of xmlTemplates) {
    const { name, source } = template
    const rawCheck = callNoTrap('xml-template', source, () => kotlinApi.xml_check(source))
    const check = validateXmlCheck(`xml template ${name}`, rawCheck)
    assert.equal(check.ok, true, `${name}: xml_check ok`)
    assert.equal(kotlinApi.xml_valid(source), true, `${name}: xml_valid`)
    assert.equal(kotlinApi.xml_validate(source), rawCheck, `${name}: xml_validate`)
    const rawIds = callNoTrap('xml-template', source, () => kotlinApi.xml_ids(source))
    const ids = validateXmlIds(`xml template ${name} ids`, rawIds)
    assert.equal(kotlinApi.xml_references(source), rawIds, `${name}: xml_references`)
    assert.ok(ids.every(id => typeof id === 'string'), `${name}: ids strings`)
  }
  assert.ok(allTemplateFiles.some(file => file.endsWith('.xml')))
})

test('kotlin-lexer-core XML fuzz: 100 mutated/truncated documents never trap and return valid JSON', () => {
  const rng = rng32(0x0c1f00d)
  const bases = xmlTemplates.map(template => template.source)
  const cases = [
    { label: 'empty', input: '' },
    { label: 'whitespace', input: ' \t\n\r ' },
    { label: 'lone-lt', input: '<' },
    { label: 'xml-decl-unclosed', input: '<?xml version="1.0"' },
    { label: 'doctype-unclosed', input: '<!DOCTYPE plist' },
    { label: 'comment-unclosed', input: '<a><!-- never closed' },
    { label: 'cdata-unclosed', input: '<a><![CDATA[ never closed' },
    { label: 'pi-unclosed', input: '<a><?target never closed' },
    { label: 'mismatched', input: '<LinearLayout>\n  <TextView>\n  </LinearLayout>' },
    { label: 'unclosed-tag', input: '<a>\n <b>\n' },
    { label: 'unquoted-attr', input: '<a width=10/>' },
    { label: 'bad-entity', input: '<a>&unknown;</a>' },
    { label: 'duplicate-attr', input: '<a id="x" id="y"/>' },
    { label: 'multiple-roots', input: '<a/><b/>' },
    { label: 'text-outside-root', input: 'text<a/>' },
    { label: 'bad-attr-value', input: '<a x="<"></a>' },
    { label: 'id-with-quote', input: '<a android:id="@+id/a\\"b"/>' },
    { label: 'control-and-unicode', input: '<a x="\u0000\u0001😀é中"/>' },
    { label: 'deep-open', input: '<a>'.repeat(300) + '</a>'.repeat(300) },
    { label: 'deep-unclosed', input: '<a>'.repeat(300) },
    { label: 'deep-comment', input: '<a><!--'.repeat(100) },
  ]
  while (cases.length < 100) {
    const index = cases.length
    const base = pick(rng, bases)
    const start = randInt(rng, 0, Math.max(0, base.length - 1))
    let input
    if (index % 4 === 0) {
      const length = randInt(rng, 0, Math.min(base.length - start, 900))
      input = mutate(rng, base.slice(start, start + length), XML_SOUP, 7, 1200)
    } else if (index % 4 === 1) {
      input = mutate(rng, base.slice(0, Math.min(base.length, 900)), XML_SOUP, 10, 1200)
    } else if (index % 4 === 2) {
      const prefix = pick(rng, ['', '<!-- ', '<![CDATA[', '<?xml ', '<a>', 'text'])
      const suffix = pick(rng, ['', '-->', ']]>', '?>', '</a>', ' />', '<', '&bad;'])
      input = (prefix + base.slice(start, Math.min(base.length, start + 500)) + suffix).slice(0, 1200)
    } else {
      let soup = ''
      const limit = randInt(rng, 1, 160)
      for (let k = 0; k < limit; k++) soup += pick(rng, XML_SOUP)
      input = soup.slice(0, 1200)
    }
    cases.push({ label: `xml-generated-${index}`, input })
  }
  assert.ok(cases.length >= 100)
  for (let index = 0; index < cases.length; index++) {
    const { label, input } = cases[index]
    const context = `xml fuzz[${index}:${label}]`
    const rawCheck = callNoTrap(context, input, () => kotlinApi.xml_check(input))
    const check = validateXmlCheck(context, rawCheck)
    assert.equal(rawCheck.includes('\n'), false, `${context}: compact xml_check JSON`)
    assert.equal(callNoTrap(context, input, () => kotlinApi.xml_valid(input)), check.ok, `${context}: xml_valid`)
    assert.equal(callNoTrap(context, input, () => kotlinApi.xml_validate(input)), rawCheck, `${context}: xml_validate`)
    const rawIds = callNoTrap(context, input, () => kotlinApi.xml_ids(input))
    validateXmlIds(`${context} ids`, rawIds)
    assert.equal(callNoTrap(context, input, () => kotlinApi.xml_references(input)), rawIds, `${context}: xml_references`)
  }
})

// ---------------------------------------------------------------------------
// Tests: SVG path fuzz, degenerate arcs, affine transforms, CSS colors
// ---------------------------------------------------------------------------

test('svg-path fuzz: 240 complex paths covering every command never trap and preserve geometry invariants', () => {
  const usedCommands = new Set()
  const corpus = []
  for (let i = 0; i < 240; i++) {
    const generated = makePath(0x5a9b0a7, i, usedCommands)
    corpus.push({ ...generated, label: `complex-path-${i}` })
  }
  assert.ok(corpus.length >= 240)
  assert.deepEqual([...usedCommands].sort(), [...ALL_PATH_COMMANDS].sort(),
    `fuzz corpus must exercise every SVG path command: ${[...usedCommands].join('')}`)

  // A fixed path containing every command letter ensures syntax coverage even before fuzz.
  const allCommands = 'M10 10 l5 5 H30 h10 V40 v10 C40 50 50 60 60 70 c5 5 10 10 15 15 ' +
    'S90 100 100 110 s5 5 10 10 Q120 130 130 120 q5 -10 10 -10 T150 140 t10 10 ' +
    'A10 10 0 0 1 170 140 a5 5 0 0 0 10 0 Z'
  validatePathInvariants('all-commands-svg-path', allCommands, [10, 10])

  const seen = new Set()
  for (const { label, path, firstPoint } of corpus) {
    for (const ch of path) if (ALL_PATH_COMMANDS.includes(ch)) seen.add(ch)
    const { f, count } = validatePathInvariants(label, path, firstPoint)
    assert.ok(count >= 1 && count <= 2048, `${label}: command count ${count}`)
    assert.equal(f[64], 0, `${label}: starts with MoveTo`)
  }
  assert.deepEqual([...seen].filter(ch => ALL_PATH_COMMANDS.includes(ch)).sort(), [...ALL_PATH_COMMANDS].sort())
})

test('svg-path fuzz: degenerate/zero-radius/identical-endpoint and malformed arcs are safe', () => {
  const explicit = [
    ['M0 0 A0 5 0 0 1 10 0', 'zero-rx'],
    // explicit expectations below also cover zero radius behavior
    ['M0 0 A5 0 0 0 1 10 0', 'zero-ry'],
    ['M0 0 A0 0 0 0 1 10 0', 'zero-radii'],
    ['M5 5 A10 10 0 0 1 5 5', 'identical-endpoints'],
    ['M5 5 A10 20 33 1 0 5 5', 'identical-endpoints-rotated'],
    ['M0 0 A-10 -10 0 0 1 20 0', 'negative-radii'],
    ['M0 0 A0.001 0.001 0 0 1 10 0', 'tiny-radii-scale-up'],
    ['M0 0 A1e6 1e6 0 0 1 10 0', 'huge-radii'],
    ['M10 0 A10 10 0 0 1 -10 0 A10 10 0 0 1 10 0 Z', 'full-circle'],
    ['M0 0 A10 10 0 1 1 10 0', 'large-arc'],
    ['M0 0 A10 10 0 0 0 10 0', 'sweep-zero'],
    ['M0 0 A10 10 0 1 0 10 0', 'large-sweep-zero'],
    ['M0 0 A10 10 45 1 1 20 20 Z', 'rotated-ellipse'],
  ]
  for (const [path, label] of explicit) {
    const { f, count } = validatePathInvariants(label, path)
    if (label.startsWith('identical-endpoints')) {
      assert.equal(count, 1, `${label}: identical endpoint arc must not emit a segment`)
      assert.equal(f[19], 1, `${label}: only move point`)
      close(f[24], 0, 1e-12, `${label}: zero length`)
    }
    if (label === 'zero-radii' || label === 'zero-rx' || label === 'zero-ry') {
      assert.equal(count, 2, `${label}: degenerate radius arc is a line`)
      assert.equal(f[64 + 7], 1, `${label}: line command op`)
      close(f[24], Math.hypot(10, 0), 1e-9, `${label}: line length`)
      assert.equal(f[64 + 8], 10, `${label}: line end x`)
    }
  }

  // Circle arc length and bbox sanity.
  svgApi.parse_svg_path('M10 0 A10 10 0 0 1 -10 0 A10 10 0 0 1 10 0 Z')
  let f = Array.from(floats().slice(0, 32))
  close(f[24], Math.PI * 20, 0.05, 'full-circle length')
  close(f[20], -10, 1e-9, 'full-circle minX')
  close(f[21], -10, 1e-9, 'full-circle minY')
  close(f[22], 10, 1e-9, 'full-circle maxX')
  close(f[23], 10, 1e-9, 'full-circle maxY')

  const rng = rng32(0xdeae6a7e)
  for (let i = 0; i < 100; i++) {
    const sx = randInt(rng, -80, 80) + pick(rng, [0, 0.5])
    const sy = randInt(rng, -80, 80) + pick(rng, [0, 0.5])
    const same = i % 5 === 0
    const ex = same ? sx : sx + randInt(rng, -60, 60) + pick(rng, [0, 0.5])
    const ey = same ? sy : sy + randInt(rng, -60, 60) + pick(rng, [0, 0.5])
    const mode = i % 6
    const rx = mode === 0 ? 0 : mode === 1 ? -randInt(rng, 1, 30) : mode === 2 ? randInt(rng, 0, 1) : randInt(rng, 1, 90)
    const ry = mode === 3 ? 0 : mode === 4 ? -randInt(rng, 1, 30) : randInt(rng, 0, 90)
    const rotation = randInt(rng, -720, 720)
    const large = randInt(rng, 0, 1)
    const sweep = randInt(rng, 0, 1)
    const path = `M${sx} ${sy} A${rx} ${ry} ${rotation} ${large} ${sweep} ${ex} ${ey}`
    const label = `degenerate-arc-${i}`
    const count = callNoTrap(label, path, () => svgApi.parse_svg_path(path))
    const cells = Array.from(floats().slice(0, 64 + count * 7))
    assert.equal(cells[16], 0, `${label}: status for ${path}`)
    assert.ok(Number.isInteger(count) && count >= 1, `${label}: command count`)
    assert.ok(cells[18] >= 1 && cells[19] >= 1, `${label}: subpaths/points`)
    for (const value of cells.slice(20, 25)) assert.ok(Number.isFinite(value), `${label}: finite metric ${value}`)
    assert.ok(cells[20] <= Math.min(sx, ex) + 1e-7, `${label}: bbox minX includes endpoints`)
    assert.ok(cells[22] >= Math.max(sx, ex) - 1e-7, `${label}: bbox maxX includes endpoints`)
    assert.ok(cells[21] <= Math.min(sy, ey) + 1e-7, `${label}: bbox minY includes endpoints`)
    assert.ok(cells[23] >= Math.max(sy, ey) - 1e-7, `${label}: bbox maxY includes endpoints`)
    assert.ok(cells[24] >= 0, `${label}: non-negative length`)
    if (same) {
      if (rx === 0 || ry === 0) {
        assert.equal(count, 2, `${label}: zero radius identical arc emits a zero-length line`)
        assert.equal(cells[64 + 7], 1, `${label}: degenerate identical arc line op`)
      } else {
        assert.equal(count, 1, `${label}: identical endpoints emit only MoveTo`)
      }
      close(cells[24], 0, 1e-9, `${label}: zero length`)
    } else if (rx === 0 || ry === 0) {
      assert.equal(count, 2, `${label}: zero radius degenerates to line`)
      assert.equal(cells[64 + 7], 1, `${label}: line op`)
      close(cells[24], Math.hypot(ex - sx, ey - sy), 1e-7, `${label}: degenerate line length`)
    }
  }

  const malformed = [
    'M1 2 A', 'M1 2 A1 1 0 2 0 3 4', 'M1 2 A1 1 0 0 1', 'M1 2 A1', 'M1 2 a1 1 0 0',
    'M1 2 A1 1 0', 'M1 2 L', 'M1 2 Q1 2', 'M1 2 C1 2 3 4', 'M1 2 X3 4', 'L10 10',
  ]
  for (const path of malformed) {
    const label = `malformed-arc ${JSON.stringify(path)}`
    const count = callNoTrap(label, path, () => svgApi.parse_svg_path(path))
    const cells = Array.from(floats().slice(0, 32))
    assert.notEqual(cells[16], 0, `${label}: expected syntax status`)
    assert.ok(Number.isInteger(count) && count >= 0, `${label}: count`)
    for (const value of cells.slice(20, 25)) assert.ok(Number.isFinite(value), `${label}: finite metric`)
    assert.equal(typeof svgApi.path_hit(path, 0, 0, false), 'boolean')
  }
})

test('svg-path affine transforms: compose/invert round-trips M * M^-1 == I for 160 random transforms', () => {
  const identity = [1, 0, 0, 1, 0, 0]
  const rng = rng32(0xaff1ae00)
  const multiply = (A, B) => {
    const [a, b, c, d, e, f] = A
    const [g, h, i, j, k, l] = B
    return [
      a * g + c * h,
      b * g + d * h,
      a * i + c * j,
      b * i + d * j,
      a * k + c * l + e,
      b * k + d * l + f,
    ]
  }
  const apply = (M, x, y) => [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]]
  const translate = (x, y) => [1, 0, 0, 1, x, y]
  const scale = (x, y) => [x, 0, 0, y, 0, 0]
  const rotate = deg => {
    const rad = deg * Math.PI / 180
    const c = Math.cos(rad)
    const s = Math.sin(rad)
    return [c, s, -s, c, 0, 0]
  }
  const skewX = deg => [1, 0, Math.tan(deg * Math.PI / 180), 1, 0, 0]
  const skewY = deg => [1, Math.tan(deg * Math.PI / 180), 0, 1, 0, 0]

  for (let i = 0; i < 80; i++) {
    const transforms = []
    const pieces = []
    const count = randInt(rng, 2, 4)
    for (let t = 0; t < count; t++) {
      const kind = randInt(rng, 0, 4)
      if (kind === 0) {
        const x = randInt(rng, -50, 50) + pick(rng, [0, 0.25, 0.5])
        const y = randInt(rng, -50, 50) + pick(rng, [0, 0.25, 0.5])
        transforms.push(translate(x, y))
        pieces.push(`translate(${x}, ${y})`)
      } else if (kind === 1) {
        const sx = pick(rng, [0.25, 0.5, 0.75, 1, 1.5, 2, -1, -2])
        const sy = pick(rng, [0.25, 0.5, 0.75, 1, 1.5, 2, -1, -2])
        transforms.push(scale(sx, sy))
        pieces.push(`scale(${sx}, ${sy})`)
      } else if (kind === 2) {
        const deg = randInt(rng, -360, 360)
        transforms.push(rotate(deg))
        pieces.push(`rotate(${deg})`)
      } else if (kind === 3) {
        const deg = randInt(rng, -60, 60)
        transforms.push(skewX(deg))
        pieces.push(`skewX(${deg})`)
      } else {
        const deg = randInt(rng, -60, 60)
        transforms.push(skewY(deg))
        pieces.push(`skewY(${deg})`)
      }
    }
    const expected = transforms.reduce((acc, next) => multiply(acc, next), identity)
    const det = expected[0] * expected[3] - expected[1] * expected[2]
    if (Math.abs(det) < 1e-4) continue
    const text = pieces.join(' ')
    const parsed = callNoTrap('transform-parse', text, () => svgApi.parse_svg_transform(text))
    assert.equal(parsed, true, `parse transform ${text}`)
    const actual = Array.from(floats().slice(0, 6))
    closeMatrix(actual, expected, 1e-8, `parsed transform ${text}`)
    const px = randInt(rng, -10, 10)
    const py = randInt(rng, -10, 10)
    close(callNoTrap(text, text, () => svgApi.transform_x(text, px, py)), apply(expected, px, py)[0], 1e-7, `transform x ${text}`)
    close(callNoTrap(text, text, () => svgApi.transform_y(text, px, py)), apply(expected, px, py)[1], 1e-7, `transform y ${text}`)
  }

  for (let i = 0; i < 80; i++) {
    let a
    let b
    let c
    let d
    let det
    do {
      a = (rng() * 8) - 4
      b = (rng() * 8) - 4
      c = (rng() * 8) - 4
      d = (rng() * 8) - 4
      det = a * d - b * c
    } while (Math.abs(det) < 0.1)
    const e = (rng() * 200) - 100
    const f = (rng() * 200) - 100
    const M = [a, b, c, d, e, f]
    const label = `matrix-${i}`
    assert.equal(callNoTrap(label, M, () => svgApi.matrix_invert(...M)), true, `${label}: invert okay`)
    const inverse = Array.from(floats().slice(0, 6))
    for (const value of inverse) assert.ok(Number.isFinite(value), `${label}: inverse finite`)
    assert.equal(callNoTrap(label, M, () => svgApi.matrix_multiply(...M, ...inverse)), true)
    const forwardInverse = Array.from(floats().slice(0, 6))
    closeMatrix(forwardInverse, identity, 1e-8, `${label}: M * M^-1`)
    assert.equal(callNoTrap(label, M, () => svgApi.matrix_multiply(...inverse, ...M)), true)
    const inverseForward = Array.from(floats().slice(0, 6))
    closeMatrix(inverseForward, identity, 1e-8, `${label}: M^-1 * M`)
    close(callNoTrap(label, M, () => svgApi.matrix_determinant(a, b, c, d)), det, 1e-9, `${label}: determinant`)

    // Apply M to a point, then inverse, and recover the original point.
    callNoTrap(label, M, () => svgApi.matrix_multiply(...M, ...identity))
    const loaded = Array.from(floats().slice(0, 6))
    closeMatrix(loaded, M, 1e-12, `${label}: load matrix`)
    const point = [(rng() * 20) - 10, (rng() * 20) - 10]
    const transformed = [svgApi.matrix_apply_x(...point), svgApi.matrix_apply_y(...point)]
    const expectedPoint = apply(M, ...point)
    close(transformed[0], expectedPoint[0], 1e-8, `${label}: apply x`)
    close(transformed[1], expectedPoint[1], 1e-8, `${label}: apply y`)
    assert.equal(svgApi.matrix_invert(...M), true)
    const recovered = [svgApi.matrix_apply_x(...transformed), svgApi.matrix_apply_y(...transformed)]
    close(recovered[0], point[0], 1e-7, `${label}: recover x`)
    close(recovered[1], point[1], 1e-7, `${label}: recover y`)
  }

  // Product apply order matches sequential application A(B(p)).
  for (let i = 0; i < 40; i++) {
    const A = [(rng() * 4) - 2, (rng() * 4) - 2, (rng() * 4) - 2, (rng() * 4) - 2, (rng() * 40) - 20, (rng() * 40) - 20]
    const B = [(rng() * 4) - 2, (rng() * 4) - 2, (rng() * 4) - 2, (rng() * 4) - 2, (rng() * 40) - 20, (rng() * 40) - 20]
    const product = multiply(A, B)
    assert.equal(svgApi.matrix_multiply(...A, ...B), true)
    const actual = Array.from(floats().slice(0, 6))
    closeMatrix(actual, product, 1e-9, `compose ${i}`)
    const px = (rng() * 20) - 10
    const py = (rng() * 20) - 10
    const direct = apply(product, px, py)
    const sequential = apply(A, ...apply(B, px, py))
    close(direct[0], sequential[0], 1e-8, `composition apply x ${i}`)
    close(direct[1], sequential[1], 1e-8, `composition apply y ${i}`)
  }

  // Singular matrices fail and reset the workspace to identity.
  for (const singular of [[1, 2, 2, 4, 0, 0], [0, 0, 0, 0, 7, 8], [3, 6, -1, -2, 4, 5]]) {
    assert.equal(svgApi.matrix_invert(...singular), false)
    const reset = Array.from(floats().slice(0, 6))
    closeMatrix(reset, identity, 0, 'singular reset')
  }
  assert.equal(svgApi.matrix_identity(), true)
  closeMatrix(Array.from(floats().slice(0, 6)), identity, 0, 'matrix_identity')
})

test('svg-path CSS colors: hex, rgb/rgba, hsl/hsla and all 149 named colors fuzz correctly', () => {
  const rng = rng32(0xc010a5)
  const hexDigits = '0123456789abcdefABCDEF'
  let colorCases = 0

  // Random hex forms: #rgb, #rgba, #rrggbb, #rrggbbaa with mixed case/whitespace.
  for (let i = 0; i < 80; i++) {
    const nib = () => randInt(rng, 0, 15)
    const r1 = nib()
    const g1 = nib()
    const b1 = nib()
    const a1 = nib()
    const r2 = randInt(rng, 0, 255)
    const g2 = randInt(rng, 0, 255)
    const b2 = randInt(rng, 0, 255)
    const a2 = randInt(rng, 0, 255)
    const decorate = text => {
      const cased = [...text].map(ch => rng() < 0.5 ? ch.toUpperCase() : ch).join('')
      return pick(rng, ['', ' ', '  ', '\t', '\n']) + cased + pick(rng, ['', ' ', '\t', '\n'])
    }
    const forms = [
      [decorate(`#${r1.toString(16)}${g1.toString(16)}${b1.toString(16)}`), packRgba(r1 * 17, g1 * 17, b1 * 17, 255)],
      [decorate(`#${r1.toString(16)}${g1.toString(16)}${b1.toString(16)}${a1.toString(16)}`), packRgba(r1 * 17, g1 * 17, b1 * 17, a1 * 17)],
      [decorate(`#${r2.toString(16).padStart(2, '0')}${g2.toString(16).padStart(2, '0')}${b2.toString(16).padStart(2, '0')}`), packRgba(r2, g2, b2, 255)],
      [decorate(`#${r2.toString(16).padStart(2, '0')}${g2.toString(16).padStart(2, '0')}${b2.toString(16).padStart(2, '0')}${a2.toString(16).padStart(2, '0')}`), packRgba(r2, g2, b2, a2)],
    ]
    for (const [text, expected] of forms) {
      assert.equal(svgApi.parse_color(text), expected, `hex ${text}`)
      assert.equal(svgApi.color_parse(text), expected, `color_parse ${text}`)
      assert.equal(svgApi.parse_css_color(text), expected, `parse_css_color ${text}`)
      assert.equal(svgApi.color_valid(text), true, `color_valid ${text}`)
      assert.equal(svgApi.color_r(expected), (expected >>> 24) & 255)
      assert.equal(svgApi.color_g(expected), (expected >>> 16) & 255)
      assert.equal(svgApi.color_b(expected), (expected >>> 8) & 255)
      assert.equal(svgApi.color_a(expected), expected & 255)
      close(svgApi.color_alpha(expected), (expected & 255) / 255, 1e-9, `color_alpha ${text}`)
      colorCases++
    }
  }

  // Invalid hex forms are rejected.
  for (const bad of ['#', '#1', '#12', '#12345', '#1234567', '#123456789', '#ggg', '#12g', '#fffff', '# ff', '#12 34']) {
    assert.equal(svgApi.parse_color(bad), 0, `invalid hex ${bad}`)
    assert.equal(svgApi.color_valid(bad), false, `invalid hex valid ${bad}`)
  }
  assert.equal(svgApi.parse_color('#abcd'), packRgba(0xaa, 0xbb, 0xcc, 0xdd))
  assert.equal(svgApi.color_valid('#abcd'), true)
  assert.equal(svgApi.color_valid('#12345'), false)
  assert.equal(svgApi.parse_color('#ggg'), 0)

  // rgb()/rgba() with comma, space and slash syntax; percentages; clamping; alpha forms.
  for (let i = 0; i < 80; i++) {
    const r = randInt(rng, 0, 255)
    const g = randInt(rng, 0, 255)
    const b = randInt(rng, 0, 255)
    const a = Math.round(rng() * 100) / 100
    const rOut = randInt(rng, -40, 295)
    const gOut = randInt(rng, -40, 295)
    const bOut = randInt(rng, -40, 295)
    const alphaExpected = clampAlpha(a)
    const cases = [
      [`rgb(${r}, ${g}, ${b})`, packRgba(r, g, b, 255)],
      [`rgb(${r} ${g} ${b})`, packRgba(r, g, b, 255)],
      [`RGB(${r},${g},${b})`, packRgba(r, g, b, 255)],
      [`rgba(${r}, ${g}, ${b}, ${a})`, packRgba(r, g, b, alphaExpected)],
      [`rgb(${r} ${g} ${b} / ${a})`, packRgba(r, g, b, alphaExpected)],
      [`rgb(${rOut}, ${gOut}, ${bOut})`, packRgba(clampChannel(rOut), clampChannel(gOut), clampChannel(bOut), 255)],
      [`rgba(${r}, ${g}, ${b}, ${Math.round(a * 100)}%)`, packRgba(r, g, b, clampAlpha(Math.round(a * 100) / 100))],
    ]
    const pR = randInt(rng, 0, 100)
    const pG = randInt(rng, 0, 100)
    const pB = randInt(rng, 0, 100)
    cases.push(
      [`rgb(${pR}%, ${pG}%, ${pB}%)`, packRgba(clampChannel(pR * 2.55), clampChannel(pG * 2.55), clampChannel(pB * 2.55), 255)],
      [`rgba(${pR}%, ${pG}%, ${pB}%, ${Math.round(a * 100)}%)`, packRgba(clampChannel(pR * 2.55), clampChannel(pG * 2.55), clampChannel(pB * 2.55), clampAlpha(Math.round(a * 100) / 100))],
    )
    for (const [text, expected] of cases) {
      assert.equal(svgApi.parse_color(text), expected, `rgb ${text}`)
      assert.equal(svgApi.color_valid(text), true, `rgb valid ${text}`)
      colorCases++
    }
  }

  // hsl()/hsla() with deg/turn/grad and alpha; randomized against the CSS reference.
  for (let i = 0; i < 80; i++) {
    const h = randInt(rng, -720, 720)
    const s = randInt(rng, 0, 100)
    const l = randInt(rng, 0, 100)
    const a = Math.round(rng() * 100) / 100
    const forms = [
      [`hsl(${h}, ${s}%, ${l}%)`, hslReference(h, s / 100, l / 100, 1)],
      [`hsl(${h}deg ${s}% ${l}% / ${a})`, hslReference(h, s / 100, l / 100, a)],
      [`hsla(${h}, ${s}%, ${l}%, ${a})`, hslReference(h, s / 100, l / 100, a)],
      [`hsl(${h / 360}turn, ${s}%, ${l}%)`, hslReference(h, s / 100, l / 100, 1)],
    ]
    for (const [text, expected] of forms) {
      assert.equal(svgApi.parse_color(text), expected, `hsl ${text}`)
      assert.equal(svgApi.color_valid(text), true, `hsl valid ${text}`)
      colorCases++
    }
  }
  assert.equal(svgApi.parse_color('hsl(0, 100%, 50%)'), packRgba(255, 0, 0))
  assert.equal(svgApi.parse_color('hsl(120deg, 100%, 50%)'), packRgba(0, 255, 0))
  assert.equal(svgApi.parse_color('hsl(0.5turn, 100%, 50%)'), packRgba(0, 255, 255))
  assert.equal(svgApi.parse_color('hsl(200grad, 100%, 50%)'), packRgba(0, 255, 255))
  assert.equal(svgApi.parse_color('hsl(0, 0%, 75%)'), packRgba(191, 191, 191))
  assert.equal(svgApi.parse_color('hsla(240, 100%, 50%, 0.25)'), packRgba(0, 0, 255, 64))

  // Every standard CSS named color, plus mixed case and surrounding whitespace.
  assert.equal(NAMED_COLORS.size, 149, 'standard named color table size')
  for (const [name, expected] of NAMED_COLORS) {
    assert.equal(svgApi.parse_color(name), expected, `named ${name}`)
    assert.equal(svgApi.color_valid(name), true, `named valid ${name}`)
    const cased = mixedCase(rng, name)
    const padded = pick(rng, ['', ' ', '\t', '\n']) + cased + pick(rng, ['', ' ', '\t'])
    assert.equal(svgApi.parse_color(padded), expected, `named mixed ${padded}`)
    assert.equal(svgApi.color_valid(padded), true, `named mixed valid ${padded}`)
    colorCases++
  }
  assert.equal(svgApi.parse_color('transparent'), 0)
  assert.equal(svgApi.color_valid('transparent'), true)
  assert.equal(svgApi.parse_color('not-a-color'), 0)
  assert.equal(svgApi.color_valid('not-a-color'), false)
  assert.equal(svgApi.parse_color(''), 0)
  assert.equal(svgApi.color_valid(''), false)
  for (const bad of ['rgb()', 'rgb(1,2)', 'rgb(1,2,3,4,5)', 'rgb(1,2,3) trailing', 'rgb(1,2,3', 'hsl(0,100%)', 'hsla(0,100%,50%,x)', 'rgb(a,b,c)']) {
    assert.equal(svgApi.parse_color(bad), 0, `invalid color ${bad}`)
    assert.equal(svgApi.color_valid(bad), false, `invalid color valid ${bad}`)
  }
  assert.ok(colorCases >= 80 * 4 + 80 * 9 + 80 * 4 + 149)
})

// ---------------------------------------------------------------------------
// Tests: unicode-core differential fuzz vs JS String
// ---------------------------------------------------------------------------

test('unicode-core differential fuzz: 360 Unicode strings match JS UTF-16 units, UTF-8/UTF-16 round-trips and slicing', () => {
  assert.ok(unicodeCorpus.length >= 360)
  const stringsWithAstral = unicodeCorpus.filter(value => /[\uD800-\uDFFF]/.test(value)).length
  const stringsWithCombining = unicodeCorpus.filter(value => /[\u0300-\u036f]/.test(value)).length
  const stringsWithCjk = unicodeCorpus.filter(value => /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7a3]/.test(value)).length
  assert.ok(stringsWithAstral > 50, 'corpus includes surrogate pairs')
  assert.ok(stringsWithCombining > 50, 'corpus includes combining marks')
  assert.ok(stringsWithCjk > 50, 'corpus includes CJK')

  for (let index = 0; index < unicodeCorpus.length; index++) {
    const s = unicodeCorpus[index]
    const context = `unicode utf[${index}] ${preview(s)}`
    const bytes = Buffer.from(s, 'utf8')
    const units = s.length
    const codepoints = [...s].length

    assert.equal(callNoTrap(context, s, () => unicodeApi.utf16_units(s)), units, `${context}: utf16_units`)
    assert.equal(callNoTrap(context, s, () => unicodeApi.utf8_codepoints(s)), codepoints, `${context}: utf8_codepoints`)

    for (let i = 0; i < units; i++) {
      assert.equal(callNoTrap(context, s, () => unicodeApi.utf16_unit_at(s, i)), s.charCodeAt(i),
        `${context}: utf16_unit_at(${i})`)
    }
    assert.equal(callNoTrap(context, s, () => unicodeApi.utf16_unit_at(s, units)), 0xffffffff, `${context}: sentinel unit`)

    const leLength = callNoTrap(context, s, () => unicodeApi.encode_utf16le(s))
    const le = Buffer.from(unicodeApi.bytes.subarray(0, leLength))
    assert.equal(leLength, units * 2, `${context}: LE byte length`)
    assert.equal(Buffer.compare(le, Buffer.from(s, 'utf16le')), 0, `${context}: LE bytes equal JS utf16le`)
    assert.equal(callNoTrap(context, s, () => unicodeApi.decode_utf16le(le)), s, `${context}: LE round-trip`)
    assert.equal(callNoTrap(context, s, () => unicodeApi.decode_utf16(le, false)), s, `${context}: decode UTF-16LE`)

    const beLength = callNoTrap(context, s, () => unicodeApi.encode_utf16be(s))
    const be = Buffer.from(unicodeApi.bytes.subarray(0, beLength))
    assert.equal(beLength, units * 2, `${context}: BE byte length`)
    assert.equal(Buffer.compare(be, encodeUtf16be(s)), 0, `${context}: BE bytes`)
    assert.equal(callNoTrap(context, s, () => unicodeApi.decode_utf16be(be)), s, `${context}: BE round-trip`)
    assert.equal(callNoTrap(context, s, () => unicodeApi.decode_utf16(be, true)), s, `${context}: decode UTF-16BE`)

    // UTF-8 <-> UTF-16 index mappings at every scalar boundary and inside multibyte sequences.
    let byteOffset = 0
    let unitOffset = 0
    for (const ch of s) {
      const charBytes = Buffer.byteLength(ch, 'utf8')
      assert.equal(callNoTrap(context, s, () => unicodeApi.utf16_index_from_byte(s, byteOffset)), unitOffset,
        `${context}: utf16_index_from_byte(${byteOffset})`)
      assert.equal(callNoTrap(context, s, () => unicodeApi.utf8_index_from_utf16(s, unitOffset)), byteOffset,
        `${context}: utf8_index_from_utf16(${unitOffset})`)
      if (charBytes > 1) {
        assert.equal(callNoTrap(context, s, () => unicodeApi.utf16_index_from_byte(s, byteOffset + 1)), unitOffset,
          `${context}: inside multibyte clamps to scalar start`)
      }
      if (ch.length === 2) {
        assert.equal(callNoTrap(context, s, () => unicodeApi.utf8_index_from_utf16(s, unitOffset + 1)), byteOffset,
          `${context}: inside surrogate pair clamps to scalar start`)
      }
      byteOffset += charBytes
      unitOffset += ch.length
    }
    assert.equal(byteOffset, bytes.length)
    assert.equal(unitOffset, units)
    assert.equal(callNoTrap(context, s, () => unicodeApi.utf16_index_from_byte(s, bytes.length)), units,
      `${context}: end byte to unit`)
    assert.equal(callNoTrap(context, s, () => unicodeApi.utf8_index_from_utf16(s, units)), bytes.length,
      `${context}: end unit to byte`)

    // UTF-16 slicing matches String.prototype.slice (toWellFormed for split surrogate pairs).
    const boundaries = [0]
    let boundaryOffset = 0
    for (const ch of s) {
      boundaryOffset += ch.length
      boundaries.push(boundaryOffset)
    }
    const sliceChecks = [
      [0, units], [units, 0], [0, 0], [units, units],
    ]
    if (units > 0) {
      const a = randInt(rng32(0x51ce0000 ^ index), 0, units)
      const b = randInt(rng32(0x51ce1000 ^ index), 0, units)
      sliceChecks.push([a, b])
    }
    const sliceRng = rng32(0x51ce2000 ^ index)
    for (let k = 0; k < 2; k++) {
      const a = pick(sliceRng, boundaries)
      const b = pick(sliceRng, boundaries)
      sliceChecks.push([a, b])
    }
    for (const [a, b] of sliceChecks) {
      const expected = wellFormed(s.slice(a, b))
      assert.equal(callNoTrap(context, s, () => unicodeApi.utf16_slice(s, a, b)), expected,
        `${context}: slice(${a}, ${b})`)
    }
    // Scalar-aligned boundaries reproduce String.prototype.slice exactly.
    for (let k = 0; k < 2; k++) {
      const a = pick(sliceRng, boundaries)
      const b = pick(sliceRng, boundaries)
      assert.equal(callNoTrap(context, s, () => unicodeApi.utf16_slice(s, a, b)), s.slice(a, b),
        `${context}: aligned slice(${a}, ${b})`)
    }
    // Splitting a surrogate pair yields U+FFFD just like toWellFormed.
    for (let i = 0; i + 1 < s.length; i++) {
      const hi = s.charCodeAt(i)
      const lo = s.charCodeAt(i + 1)
      if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) {
        assert.equal(callNoTrap(context, s, () => unicodeApi.utf16_slice(s, i, i + 1)), '\ufffd',
          `${context}: high surrogate slice`)
        assert.equal(callNoTrap(context, s, () => unicodeApi.utf16_slice(s, i + 1, i + 2)), '\ufffd',
          `${context}: low surrogate slice`)
        break
      }
    }
  }
})

test('unicode-core differential fuzz: 360 Unicode strings match JS case folding and diacritic stripping', () => {
  assert.ok(unicodeCorpus.length >= 360)
  for (let index = 0; index < unicodeCorpus.length; index++) {
    const s = unicodeCorpus[index]
    const context = `unicode text[${index}] ${preview(s)}`
    const folded = callNoTrap(context, s, () => unicodeApi.case_fold(s))
    const expectedFold = caseFoldReference(s)
    assert.equal(folded, expectedFold, `${context}: case_fold`)
    assert.equal(callNoTrap(context, s, () => unicodeApi.case_fold(folded)), folded, `${context}: case_fold idempotent`)

    const stripped = callNoTrap(context, s, () => unicodeApi.strip_diacritics(s))
    const expectedStrip = stripDiacriticsReference(s)
    assert.equal(stripped, expectedStrip, `${context}: strip_diacritics`)
    assert.equal(callNoTrap(context, s, () => unicodeApi.strip_diacritics(stripped)), stripped,
      `${context}: strip_diacritics idempotent`)

    assert.equal(callNoTrap(context, s, () => unicodeApi.compare_str(s, s, 0)), 0, `${context}: self compare`)
    assert.equal(callNoTrap(context, s, () => unicodeApi.compare_str(s, s, 1)), 0, `${context}: self compare CI`)
    assert.equal(callNoTrap(context, s, () => unicodeApi.compare_str(s, s, 3)), 0, `${context}: self compare CI+DIACRITIC`)
  }

  // Explicit Unicode edge cases that exercise expansions, final sigma, ligatures and strokes.
  assert.equal(unicodeApi.case_fold('Straße'), 'strasse')
  assert.equal(unicodeApi.case_fold('Σς'), 'σσ')
  assert.equal(unicodeApi.case_fold('İ'), 'i\u0307')
  assert.equal(unicodeApi.case_fold('ﬁ'), 'fi')
  assert.equal(unicodeApi.strip_diacritics('Crème brûlée'), 'Creme brulee')
  assert.equal(unicodeApi.strip_diacritics('e\u0301a\u0300'), 'ea')
  assert.equal(unicodeApi.strip_diacritics('Øresund Ðð'), 'Oresund Dd')
  assert.equal(unicodeApi.strip_diacritics('Άέ'), 'Αε')
  assert.equal(unicodeApi.strip_diacritics('ёж'), 'еж')
})
