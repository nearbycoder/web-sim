import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeSwiftLexer from '../runtime/wasm/swift-lexer-core.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkgDir = resolve(root, 'blood/swift-lexer-core')
const sourceFile = resolve(pkgDir, 'src/lib.blood')
const testSourceFile = resolve(pkgDir, 'src/lib_tests.blood')
const manifestFile = resolve(pkgDir, 'package.blood')
const abiFile = resolve(pkgDir, 'abi.json')
const moduleFile = resolve(root, 'runtime/wasm/swift-lexer-core.mjs')
const templates = {
  modern: readFileSync(resolve(root, 'studio/templates/modern/ios/ContentView.swift'), 'utf8'),
  focus: readFileSync(resolve(root, 'studio/templates/focus/ios/ContentView.swift'), 'utf8'),
  notes: readFileSync(resolve(root, 'studio/templates/notes/ios/ContentView.swift'), 'utf8'),
}
const api = makeSwiftLexer({})

function tokensOf(source) {
  return JSON.parse(api.tokenize(source))
}

function lineColAt(source, offset) {
  const before = source.slice(0, offset)
  const lines = before.split('\n')
  return { line: lines.length, column: lines[lines.length - 1].length + 1 }
}

test('swift-lexer-core is a pure zero-unsafe zero-import Blood Wasm engine', () => {
  assert.ok(existsSync(sourceFile))
  assert.ok(existsSync(testSourceFile))
  assert.ok(existsSync(manifestFile))
  assert.ok(existsSync(abiFile))
  assert.ok(existsSync(moduleFile))
  const source = readFileSync(sourceFile, 'utf8')
  const tests = readFileSync(testSourceFile, 'utf8')
  const manifest = readFileSync(manifestFile, 'utf8')
  const abi = JSON.parse(readFileSync(abiFile, 'utf8'))
  assert.match(manifest, /name:\s*"swift-lexer-core"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.doesNotMatch(source, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.doesNotMatch(tests, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.equal(abi.name, 'swift-lexer-core')
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.ws, null)
  assert.ok(abi.scratchBytes >= 65536)
  assert.ok(abi.outBytes >= 131072)
  const exported = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.deepEqual(exported.sort(), abi.exports.map(spec => spec.name).sort())
  for (const name of ['tokenize', 'check_balanced', 'is_balanced', 'outline', 'analyze', 'is_swiftui', 'has_body']) {
    assert.ok(abi.exports.some(spec => spec.name === name), `ABI missing ${name}`)
  }
  assert.equal((tests.match(/^test "/gm) ?? []).length, 7)

  const generated = readFileSync(moduleFile, 'utf8')
  assert.match(generated, /^\/\/ Generated from blood\/swift-lexer-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  const binary = Buffer.from(generated.match(/bloodModule\('([^']+)'/)[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
  assert.equal(api.blood, true)
  assert.ok(api.raw && typeof api.raw === 'object')
  for (const spec of abi.exports) assert.equal(typeof api[spec.name], 'function', `missing export ${spec.name}`)
})

test('lexer covers keywords identifiers attributes numbers comments operators and exact spans', () => {
  const source = [
    '@State private var count = 0xFF + 1_000.5e-2',
    'let greeting = "Hi \\(name.upper("x"))!"',
    'let multi = """',
    '  line one',
    '  line two',
    '"""',
    '// end',
    '/* outer /* nested */ still */',
    'let ok = a?.b != c && d <= e',
    'func f() -> Int { 1 }',
  ].join('\n') + '\n'
  const tokens = tokensOf(source)

  assert.ok(tokens.length > 30)
  for (const token of tokens) {
    assert.ok(token.line >= 1 && token.column >= 1 && token.endLine >= token.line && token.endColumn >= 1)
    assert.equal(source.slice(token.offset, token.offset + token.length), token.text)
    const start = lineColAt(source, token.offset)
    assert.deepEqual({ line: token.line, column: token.column }, start)
    assert.ok(token.kind.length > 0)
  }

  const first = tokens[0]
  assert.deepEqual(first, {
    kind: 'attribute',
    text: '@State',
    line: 1,
    column: 1,
    endLine: 1,
    endColumn: 7,
    offset: 0,
    length: 6,
  })
  assert.deepEqual(tokens.slice(1, 5).map(t => [t.kind, t.text]), [
    ['keyword', 'private'],
    ['keyword', 'var'],
    ['identifier', 'count'],
    ['operator', '='],
  ])
  assert.ok(tokens.some(t => t.kind === 'keyword' && t.text === 'let'))
  assert.ok(tokens.some(t => t.kind === 'keyword' && t.text === 'func'))
  assert.ok(tokens.some(t => t.kind === 'identifier' && t.text === 'Int'))
  assert.deepEqual(
    tokens.filter(t => t.kind === 'number').map(t => t.text),
    ['0xFF', '1_000.5e-2', '1'],
  )
  assert.ok(tokens.some(t => t.kind === 'operator' && t.text === '+'))
  assert.ok(tokens.some(t => t.kind === 'operator' && t.text === '->'))
  assert.ok(tokens.some(t => t.kind === 'operator' && t.text === '?'))

  const strings = tokens.filter(t => t.kind === 'string')
  assert.equal(strings.length, 2)
  assert.equal(strings[0].text, '"Hi \\(name.upper("x"))!"')
  assert.equal(strings[0].line, 2)
  assert.equal(strings[0].column, 16)
  assert.equal(strings[0].endLine, 2)
  assert.equal(strings[0].endColumn, 16 + strings[0].text.length)
  assert.equal(strings[1].text, '"""\n  line one\n  line two\n"""')
  assert.equal(strings[1].line, 3)
  assert.equal(strings[1].endLine, 6)
  assert.equal(strings[1].endColumn, 4)

  const comments = tokens.filter(t => t.kind === 'line_comment' || t.kind === 'block_comment')
  assert.deepEqual(comments.map(t => [t.kind, t.text, t.line, t.endLine]), [
    ['line_comment', '// end', 7, 7],
    ['block_comment', '/* outer /* nested */ still */', 8, 8],
  ])
  assert.equal(tokens.filter(t => t.text === 'nested' || t.text === 'still').length, 0)

  const punct = tokens.filter(t => t.kind === 'punctuation').map(t => t.text)
  assert.ok(punct.includes('(') && punct.includes(')') && punct.includes('.'))
  assert.ok(tokens.some(t => t.text === 'a' && t.kind === 'identifier'))
})

test('lexer supports raw strings raw interpolation multiline raw strings and directives', () => {
  const source = [
    'let r = #"raw \\(not) \\#(value)"#',
    'let m = #"""',
    'raw multiline',
    '"""#',
    '#if os(iOS)',
    'let range = 1...5',
    'let half = 1..<5',
    'let opt = a?.b',
    '#endif',
  ].join('\n') + '\n'
  const tokens = tokensOf(source)
  const strings = tokens.filter(t => t.kind === 'string')
  assert.deepEqual(strings.map(t => t.text), [
    '#"raw \\(not) \\#(value)"#',
    '#"""\nraw multiline\n"""#',
  ])
  assert.deepEqual(tokens.filter(t => t.kind === 'directive').map(t => t.text), ['#if', '#endif'])
  assert.deepEqual(tokens.filter(t => t.kind === 'operator').map(t => t.text), ['=', '=', '=', '...', '=', '..<', '=', '?'])
  assert.ok(tokens.some(t => t.kind === 'punctuation' && t.text === '.' && t.line === 8))
})

test('balanced delimiter checker returns exact first mismatch on templates and snippets', () => {
  for (const [name, source] of Object.entries(templates)) {
    const result = JSON.parse(api.check_balanced(source))
    assert.equal(result.ok, true, name)
    assert.equal(api.is_balanced(source), true, name)
  }
  assert.equal(api.is_balanced('func f() {\n  let s = "([)]"\n  // }\n  /* { [ */\n}\n'), true)

  const wrong = JSON.parse(api.check_balanced('func f() {\n  let a = [1, 2)\n}\n'))
  assert.deepEqual(wrong, {
    ok: false,
    line: 2,
    column: 16,
    openLine: 2,
    openColumn: 11,
    expected: ']',
    found: ')',
    message: 'Expected ] but found )',
  })
  assert.equal(api.is_balanced('func f() {\n  let a = [1, 2)\n}\n'), false)

  const unclosed = JSON.parse(api.check_balanced('struct A {\n    func f() {\n}\n'))
  assert.deepEqual(unclosed, {
    ok: false,
    line: 1,
    column: 10,
    openLine: 1,
    openColumn: 10,
    expected: '}',
    found: '',
    message: 'Unclosed {',
  })

  const extra = JSON.parse(api.check_balanced('let x = 1\n}\n'))
  assert.equal(extra.ok, false)
  assert.equal(extra.line, 2)
  assert.equal(extra.column, 1)
  assert.equal(extra.expected, '')
  assert.equal(extra.found, '}')

  const nested = JSON.parse(api.check_balanced('{\n  [1, 2}\n]\n'))
  assert.equal(nested.ok, false)
  assert.equal(nested.line, 2)
  assert.equal(nested.column, 8)
  assert.equal(nested.openLine, 2)
  assert.equal(nested.openColumn, 3)
  assert.equal(nested.expected, ']')
  assert.equal(nested.found, '}')
})

test('outline extracts symbols from real SwiftUI templates', () => {
  const modern = JSON.parse(api.outline(templates.modern))
  assert.deepEqual(modern.map(s => [s.kind, s.name]), [
    ['import', 'SwiftUI'],
    ['struct', 'ContentView'],
    ['property', 'body'],
  ])

  const focus = JSON.parse(api.outline(templates.focus))
  assert.ok(focus.some(s => s.kind === 'import' && s.name === 'SwiftUI'))
  assert.ok(focus.some(s => s.kind === 'struct' && s.name === 'ContentView' && s.line === 13))
  assert.ok(focus.some(s => s.kind === 'struct' && s.name === 'Session'))
  assert.ok(focus.some(s => s.kind === 'struct' && s.name === 'Dial'))
  assert.ok(focus.some(s => s.kind === 'enum' && s.name === 'Phase'))
  assert.ok(focus.some(s => s.kind === 'property' && s.name === 'session' && s.attribute === 'State'))
  assert.ok(focus.some(s => s.kind === 'property' && s.name === 'now' && s.attribute === 'State'))
  for (const name of ['clock', 'digits', 'stat', 'reset', 'toggle', 'startTicker', 'finish', 'load', 'save']) {
    assert.ok(focus.some(s => s.kind === 'func' && s.name === name), `missing func ${name}`)
  }
  assert.ok(focus.every(s => ['import', 'struct', 'class', 'enum', 'actor', 'protocol', 'extension', 'func', 'property'].includes(s.kind)))
  assert.ok(focus.every(s => !['private', 'local', 'chosen'].includes(s.name)))

  const notes = JSON.parse(api.outline(templates.notes))
  assert.ok(notes.some(s => s.kind === 'import' && s.name === 'Foundation'))
  assert.ok(notes.some(s => s.kind === 'import' && s.name === 'SwiftUI'))
  assert.ok(notes.some(s => s.kind === 'property' && s.name === 'saved' && s.attribute === 'AppStorage'))
  assert.ok(notes.some(s => s.kind === 'property' && s.name === 'editor' && s.attribute === 'State'))
  assert.ok(notes.some(s => s.kind === 'property' && s.name === 'search' && s.attribute === 'State'))
  assert.ok(notes.some(s => s.kind === 'func' && s.name === 'save' && !s.attribute))
  assert.ok(notes.some(s => s.kind === 'func' && s.name === 'action' && !s.attribute))
  for (const name of ['list', 'action', 'save', 'persist']) {
    assert.ok(notes.some(s => s.kind === 'func' && s.name === name), `missing func ${name}`)
  }
  assert.ok(!notes.some(s => s.name === 'local' || s.name === 'hidden'))
})

test('outline covers @Observable classes @Binding properties actors protocols enums and operators', () => {
  const source = `@testable import Foundation
import SwiftUI

@Observable
final class Model {
    @MainActor @State private var count = 0
    @Binding var title: String
    var body: some View {
        let local = count + 1
        Text("\\(local)")
    }
    func refresh(_ action: @escaping () -> Void) {
        let hidden = 2
        if hidden > 0 { return }
    }
}
protocol Named { func name() -> String }
actor Store {
    @Observable var value = 0
    func load() {}
    class func reset() {}
}
enum Phase: String { case ready, done }
struct Box<T>: Equatable where T: Equatable {
    let item: T
    static func == (lhs: Box<T>, rhs: Box<T>) -> Bool { true }
}
extension Model {
    func helper() -> Int { 1 }
}
`
  const outline = JSON.parse(api.outline(source))
  assert.ok(outline.some(s => s.kind === 'import' && s.name === 'Foundation'))
  assert.ok(outline.some(s => s.kind === 'import' && s.name === 'SwiftUI'))
  assert.ok(outline.some(s => s.kind === 'class' && s.name === 'Model' && s.attribute === 'Observable'))
  assert.ok(outline.some(s => s.kind === 'property' && s.name === 'count' && s.attribute === 'State'))
  assert.ok(outline.some(s => s.kind === 'property' && s.name === 'title' && s.attribute === 'Binding'))
  assert.ok(outline.some(s => s.kind === 'property' && s.name === 'body'))
  assert.ok(outline.some(s => s.kind === 'func' && s.name === 'refresh' && !s.attribute))
  assert.ok(outline.some(s => s.kind === 'protocol' && s.name === 'Named'))
  assert.ok(outline.some(s => s.kind === 'func' && s.name === 'name'))
  assert.ok(outline.some(s => s.kind === 'actor' && s.name === 'Store'))
  assert.ok(outline.some(s => s.kind === 'property' && s.name === 'value' && s.attribute === 'Observable'))
  assert.ok(outline.some(s => s.kind === 'func' && s.name === 'load'))
  assert.ok(outline.some(s => s.kind === 'func' && s.name === 'reset'))
  assert.ok(outline.some(s => s.kind === 'enum' && s.name === 'Phase'))
  assert.ok(outline.some(s => s.kind === 'struct' && s.name === 'Box'))
  assert.ok(outline.some(s => s.kind === 'property' && s.name === 'item'))
  assert.ok(outline.some(s => s.kind === 'func' && s.name === '=='))
  assert.ok(outline.some(s => s.kind === 'extension' && s.name === 'Model'))
  assert.ok(outline.some(s => s.kind === 'func' && s.name === 'helper'))
  assert.ok(!outline.some(s => s.name === 'local' || s.name === 'hidden'))
  assert.ok(!outline.some(s => s.attribute === 'escaping'))
  assert.ok(!outline.some(s => s.attribute === 'MainActor'))
})

test('SwiftUI View/body detection and LOC/complexity metrics on real templates', () => {
  const expectedViews = { modern: ['ContentView'], focus: ['ContentView', 'Dial'], notes: ['ContentView'] }
  for (const [name, source] of Object.entries(templates)) {
    const tokens = tokensOf(source)
    const outline = JSON.parse(api.outline(source))
    const info = JSON.parse(api.analyze(source))
    const physicalLines = source.endsWith('\n') ? source.split('\n').length - 1 : source.split('\n').length
    assert.equal(info.lines, physicalLines, `${name} lines`)
    assert.equal(info.bytes, Buffer.byteLength(source), `${name} bytes`)
    assert.equal(info.codeLines + info.commentLines + info.blankLines, info.lines, `${name} line classes`)
    assert.equal(info.tokens, tokens.filter(t => t.kind !== 'line_comment' && t.kind !== 'block_comment').length, `${name} tokens`)
    assert.equal(info.comments, tokens.filter(t => t.kind === 'line_comment' || t.kind === 'block_comment').length, `${name} comments`)
    assert.equal(info.functions, outline.filter(s => s.kind === 'func').length, `${name} functions`)
    assert.equal(info.swiftui, true, `${name} swiftui`)
    assert.equal(info.importsSwiftUI, true, `${name} importsSwiftUI`)
    assert.equal(info.hasViewType, true, `${name} hasViewType`)
    assert.equal(info.hasBody, true, `${name} hasBody`)
    assert.equal(info.someView, true, `${name} someView`)
    assert.deepEqual(info.viewTypes, expectedViews[name], `${name} viewTypes`)
    assert.equal(api.is_swiftui(source), true, `${name} is_swiftui`)
    assert.equal(api.has_body(source), true, `${name} has_body`)
    assert.ok(info.complexity >= 1, `${name} complexity`)
    if (info.functions > 0) assert.ok(info.maxFunctionComplexity >= 1, `${name} maxFunctionComplexity`)
    assert.ok(info.maxNesting >= 2, `${name} maxNesting`)
  }

  const focus = JSON.parse(api.analyze(templates.focus))
  assert.equal(focus.codeLines, 225)
  assert.equal(focus.commentLines, 3)
  assert.equal(focus.blankLines, 20)
  assert.equal(focus.functions, 10)
  assert.equal(focus.types, 4)
  assert.equal(focus.complexity, 23)
  assert.equal(focus.maxFunctionComplexity, 5)
  assert.equal(focus.maxNesting, 7)
  assert.ok(focus.complexity > focus.maxFunctionComplexity)
  assert.ok(JSON.parse(api.analyze(templates.notes)).complexity > 1)

  const plain = JSON.parse(api.analyze('import Foundation\n\n// note\nstruct Plain {\n    let body = 1\n    func f() {\n        if true { return }\n    }\n}\n'))
  assert.equal(plain.lines, 9)
  assert.equal(plain.codeLines, 7)
  assert.equal(plain.commentLines, 1)
  assert.equal(plain.blankLines, 1)
  assert.equal(plain.importsSwiftUI, false)
  assert.equal(plain.hasBody, false)
  assert.deepEqual(plain.viewTypes, [])
  assert.equal(plain.swiftui, false)
  assert.equal(plain.complexity, 2)
  assert.equal(plain.maxFunctionComplexity, 2)
  assert.equal(api.is_swiftui('import Foundation\nstruct Plain { let x = 1 }\n'), false)
  assert.equal(api.has_body('import Foundation\nstruct Plain { let body = 1 }\n'), false)

  assert.equal(api.is_swiftui('struct ContentView: View { Text("Hi") }'), true)
  assert.equal(api.is_swiftui('struct ContentView { var body: some View { EmptyView() } }'), true)
  assert.equal(api.has_body('struct ContentView { var body: some View { EmptyView() } }'), true)
  assert.equal(api.is_swiftui('struct Plain { var value: Int { 1 } }'), false)
})

test('public exports return compact JSON and booleans over the Wasm ABI', () => {
  const source = 'import SwiftUI\nstruct ContentView: View {\n    var body: some View { Text("Hi") }\n}\n'
  const tokens = JSON.parse(api.tokenize(source))
  assert.ok(Array.isArray(tokens))
  assert.ok(tokens.some(t => t.kind === 'keyword' && t.text === 'struct'))
  assert.equal(api.tokenize('').trim(), '[]')
  assert.ok(tokensOf('static let x = 1').some(t => t.kind === 'keyword' && t.text === 'static'))
  const outline = JSON.parse(api.outline(source))
  assert.ok(outline.some(s => s.kind === 'struct' && s.name === 'ContentView' && s.line === 2))
  const balanced = JSON.parse(api.check_balanced(source))
  assert.equal(balanced.ok, true)
  const info = JSON.parse(api.analyze(source))
  assert.equal(info.viewTypes[0], 'ContentView')
  assert.equal(info.hasBody, true)
  assert.equal(api.is_balanced(source), true)
  assert.equal(api.is_swiftui(source), true)
  assert.equal(api.has_body(source), true)
})
