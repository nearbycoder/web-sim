// Wave 7 pure-Blood studio-ui-editor engine tests.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeStudioUiEditor from '../runtime/wasm/studio-ui-editor.mjs'
import { parseDiagnostics } from '../studio/ui/diagnostics.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = resolve(root, 'blood/studio-ui-editor')
const core = makeStudioUiEditor({})
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const lint = JSON.parse(readFileSync(resolve(pkg, 'blood-lint.json'), 'utf8'))
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const generatedPath = resolve(root, 'runtime/wasm/studio-ui-editor.mjs')
const generated = readFileSync(generatedPath, 'utf8')
const diagnosticsSource = readFileSync(resolve(root, 'studio/ui/diagnostics.mjs'), 'utf8')
const editorSource = readFileSync(resolve(root, 'studio/ui/editor.ts'), 'utf8')

// Independent copies of the original JavaScript behavior used for parity.
function refModeFor(path) {
  switch (path.split('.').pop()?.toLowerCase()) {
    case 'swift': return 'swift'
    case 'kt': case 'kts': return 'kotlin'
    case 'm': case 'mm': case 'h': return 'objc'
    case 'java': return 'java'
    case 'xml': case 'plist': return 'xml'
    default: return 'text'
  }
}

function splitDocLines(text) {
  const lines = []
  let start = 0
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (c === '\r' || c === '\n') {
      lines.push({ from: start, text: text.slice(start, i) })
      i += c === '\r' && text[i + 1] === '\n' ? 2 : 1
      start = i
    } else {
      i++
    }
  }
  lines.push({ from: start, text: text.slice(start) })
  return lines
}

function refPosition(text, line, column = 1) {
  const lines = splitDocLines(text)
  const target = lines[Math.max(1, Math.min(lines.length, Math.trunc(line) || 1)) - 1]
  return target.from + Math.max(0, Math.min(target.text.length, (Math.trunc(column) || 1) - 1))
}

function refLineSeparator(text) {
  return text.includes('\r\n') && !/(?<!\r)\n|\r(?!\n)/.test(text) ? '\r\n' : ''
}

function refIndentColumns(text, tab = 4) {
  const size = tab === 0 ? 1 : tab
  let column = 0
  for (const c of text) {
    if (c === ' ') column++
    else if (c === '\t') column = (Math.floor(column / size) + 1) * size
    else break
  }
  return column
}

function refNormalize(name) {
  if (/^file:\/+/i.test(name)) {
    name = name.replace(/^file:(?:\/\/(?:localhost)?)?/i, '')
    try { name = decodeURIComponent(name) } catch { /* A literal % in a path. */ }
  }
  return name.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '')
}

function refProjectFiles(paths) {
  const names = new Map(), suffixes = new Map()
  for (const path of paths) {
    let name = refNormalize(path)
    names.set(name, path)
    while (name.includes('/')) {
      name = name.slice(name.indexOf('/') + 1)
      suffixes.set(name, suffixes.has(name) ? null : path)
    }
  }
  return file => {
    let name = file
    for (;;) {
      const path = names.get(name) ?? suffixes.get(name)
      if (path) return { path, prefix: file.slice(0, file.length - name.length) }
      if (!name.includes('/')) return
      name = name.slice(name.indexOf('/') + 1)
    }
  }
}

function refParseDiagnostics(text, paths) {
  const resolvePath = refProjectFiles(paths)
  const lines = text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').split(/\r\n?|\n/)
  const result = [], seen = new Set()
  const location = /^(.+?):(\d+)(?::(\d+))?(?:-\d+(?::\d+)?)?(?::\s*|\s+)(.+)$/
  const kotlinLocation = /^(.+?):\s*\((\d+),\s*(\d+)\):?\s+(.+)$/
  const level = /^(?:AAPT2?:\s*)?(fatal error|error|warning):\s*(.+)$/i
  for (let i = 0; i < lines.length; i++) {
    const row = lines[i].trim()
    const leading = /^(e|w|error|warning):\s+/i.exec(row)
    const body = leading ? row.slice(leading[0].length) : row
    const match = location.exec(body) ?? kotlinLocation.exec(body)
    if (!match) continue
    const [, name, lineText, columnText, detail] = match
    const label = level.exec(detail)
    const kind = label?.[1] ?? leading?.[1]
    if (!kind || /^note:/i.test(detail)) continue
    const file = resolvePath(refNormalize(name))
    if (!file) continue
    const line = Number(lineText)
    const caret = !columnText && file.path.endsWith('.java') && /^[\t ]*\^/.exec(lines[i + 2] ?? '')
    const column = columnText ? Number(columnText) : caret ? caret[0].length : 1
    if (!Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(column) || column < 1) continue
    const severity = /^w/i.test(kind) ? 'warning' : 'error'
    let message = label?.[2] ?? detail
    if (file.prefix.length > 1) message = message.replaceAll(file.prefix, '')
    const item = { path: file.path, line, column, severity, message }
    const key = JSON.stringify(item)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(item)
  }
  return result
}

function parseJson(fn, ...args) {
  return JSON.parse(fn(...args))
}

test('studio-ui-editor is a pure zero-unsafe zero-import Blood Wasm engine', t => {
  for (const file of ['package.blood', 'abi.json', 'blood-lint.json', 'src/lib.blood', 'src/lib_tests.blood']) {
    assert.ok(existsSync(resolve(pkg, file)), `missing ${file}`)
  }
  assert.match(manifest, /name:\s*"studio-ui-editor"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  const combined = source + '\n' + nativeTests
  assert.doesNotMatch(combined, /std\.Unsafe|\bUnsafe\b|@unsafe/)
  assert.doesNotMatch(combined, /\bextern\b|\blet\s+mut\b|\bstatic\b|needs\s*\{|Host\./)
  assert.deepEqual(lint.allow, ['bool_param_flag'])

  assert.equal(abi.name, 'studio-ui-editor')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.scratchBytes >= 1024 * 1024)
  assert.ok(abi.outBytes >= 1024 * 1024)
  const exported = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(exported.length, abi.exports.length)
  for (const name of [
    'mode_for', 'mode_id', 'tab_size', 'indent_unit', 'line_separator', 'line_count',
    'clamp_line', 'position_in_line', 'position_offset', 'first_nonspace', 'indent_columns',
    'dirty_state', 'normalize_diagnostic_path', 'diagnostic_severity', 'parse_diagnostics',
  ]) {
    assert.ok(exported.includes(name), `missing engine export ${name}`)
    assert.ok(abi.exports.some(spec => spec.name === name), `ABI missing ${name}`)
  }
  const nativeCount = (nativeTests.match(/^test "/gm) ?? []).length
  assert.ok(nativeCount >= 6, `expected at least 6 native tests, got ${nativeCount}`)

  assert.match(generated, /^\/\/ Generated from blood\/studio-ui-editor\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)[1]
  const binary = Buffer.from(encoded, 'base64')
  const module = new WebAssembly.Module(binary)
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
  assert.ok(statSync(generatedPath).isFile())
  assert.equal(core.blood, true)
  assert.ok(core.raw && typeof core.raw === 'object')
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing Wasm export ${spec.name}`)
  }
  t.diagnostic(`studio-ui-editor.wasm ${binary.length} bytes, ${abi.exports.length} exports, ${nativeCount} native tests`)
})

test('language classification matches Studio editor modes', () => {
  const modes = [
    ['ios/App.swift', 'swift'], ['App.SWIFT', 'swift'], ['swift', 'swift'],
    ['android/Main.kt', 'kotlin'], ['build.gradle.kts', 'kotlin'],
    ['ios/App.m', 'objc'], ['ios/App.mm', 'objc'], ['ios/App.h', 'objc'],
    ['android/Main.java', 'java'], ['res/layout/main.xml', 'xml'],
    ['Info.plist', 'xml'], ['README.md', 'text'], ['foo.', 'text'], ['', 'text'],
    ['folder/name', 'text'], ['archive.tar.GZ', 'text'],
  ]
  const ids = { text: 0, swift: 1, kotlin: 2, objc: 3, java: 4, xml: 5 }
  for (const [path, expected] of modes) {
    assert.equal(refModeFor(path), expected)
    assert.equal(core.mode_for(path), expected, path)
    assert.equal(core.mode_id(path), ids[expected], path)
  }
})

test('line, column and UTF-16 offset math match editor document calculations', () => {
  const docs = [
    '', 'one', 'one\n', 'one\ntwo\nthree', 'one\r\ntwo\r\nthree',
    'a\nb\r\nc\rd', 'a\n\n\nb', '😀\nheader', 'one\r\ntwo\nthree\rfour',
    '  indented\n\tTabbed\r\nCafé 😀 tail\n', 'x'.repeat(200) + '\n' + 'y'.repeat(50),
  ]
  for (const doc of docs) {
    const lines = splitDocLines(doc)
    assert.equal(core.line_count(doc), lines.length, JSON.stringify(doc))
    assert.equal(refLineSeparator(doc), core.line_separator(doc), JSON.stringify(doc))
    for (const line of [-4, 0, 1, 2, 3, lines.length, lines.length + 5, 4.9]) {
      assert.equal(core.clamp_line(line, lines.length),
        Math.max(1, Math.min(lines.length, Math.trunc(line) || 1)), `${line} of ${lines.length}`)
      for (const column of [-3, 0, 1, 2, 5, 99, 3.8]) {
        assert.equal(core.position_offset(doc, line, column),
          refPosition(doc, line, column), `position ${JSON.stringify(doc)} ${line}:${column}`)
      }
    }
    for (const line of lines) {
      for (const column of [-1, 0, 1, 2, 4, line.text.length + 3]) {
        assert.equal(core.position_in_line(line.text, column),
          Math.max(0, Math.min(line.text.length, (Math.trunc(column) || 1) - 1)),
          `in line ${JSON.stringify(line.text)} ${column}`)
      }
    }
  }
  assert.equal(core.clamp_line(0, 0), 1)
  assert.equal(core.position_offset('a😀\nb', 2, 1), 4)
  assert.equal(core.position_offset('a😀\nb', 1, 4), 3)
})

test('tab, separator, first-column and dirty-buffer helpers match editor behavior', () => {
  assert.equal(core.tab_size(), 4)
  assert.equal(core.indent_unit(), '    ')
  for (const [text, tab] of [
    ['\tfoo', 4], ['  \tfoo', 4], ['    \tfoo', 4], [' \t \tx', 4],
    [' \t \tx', 0], ['abc', 4], ['', 4], ['  ', 8], ['\t\tx', 3],
  ]) {
    assert.equal(core.indent_columns(text, tab), refIndentColumns(text, tab), JSON.stringify([text, tab]))
  }
  for (const text of [
    '', 'plain', 'a\nb', 'a\r\nb', 'a\r\nb\r\n', 'a\r\nb\n', 'a\rb', 'a\r\nb\r',
    '\n', '\r', '\r\n', '\r\n\r\n', 'a\r\r\nb', 'a\n\rb',
  ]) {
    assert.equal(core.line_separator(text), refLineSeparator(text), JSON.stringify(text))
  }
  for (const text of [
    'abc', '   abc', '\t\n x', '   ', '', '\u00a0x', '\u3000x', '\u2028\tx', '😀 x', '\ufeffx',
  ]) {
    assert.equal(core.first_nonspace(text), Math.max(0, text.search(/\S/)), JSON.stringify(text))
  }
  assert.equal(core.dirty_state('same', 'same'), false)
  assert.equal(core.dirty_state('', ''), false)
  assert.equal(core.dirty_state('same', 'changed'), true)
  assert.equal(core.dirty_state('short', 'longer'), true)
  assert.equal(core.dirty_state('a', 'b'), true)
})

test('diagnostic normalization and severity classification match Studio helpers', () => {
  for (const path of [
    'C:\\Temp\\build\\src\\Demo.java', './src/Example.kt', '././src/Example.kt',
    'file:///tmp/build/My%20App/src/Main%20View.kt', 'file://localhost/tmp/X.kt',
    'file:/tmp/X.kt', 'file:///tmp/build/Unknown%.kt', 'file:///tmp/Caf%C3%A9.kt',
    'file:///tmp/bad%FF.kt', 'a\\b\\c.kt',
  ]) {
    assert.equal(core.normalize_diagnostic_path(path), refNormalize(path), path)
  }
  for (const [line, expected] of [
    ["/tmp/ContentView.swift:2:48: error: cannot find 'badName' in scope", 2],
    ['Source/Screen.m:2:10: warning: unused variable', 1],
    ['file.swift:5:1: note: declared here', 3],
    ['warning: generic warning', 1],
    ['error: generic error', 2],
    ['fatal error: generic error', 2],
    ['hello world', 0],
    ['mywarning: not a boundary', 0],
    ['', 0],
  ]) {
    assert.equal(core.diagnostic_severity(line), expected, line)
  }
})

test('diagnostics parsing matches references across compilers, severity, order and dedupe', () => {
  const cases = [
    [
      '\x1b[1m/tmp/web-sim-9/App/Thing.m:1:28: \x1b[0;1;31merror: \x1b[0muse of undeclared identifier \'bar\'\x1b[0m\r\n' +
      '    1 | void go(void){ int value = bar; }\r\n' +
      '      |                            ^~~\r\n' +
      '/tmp/web-sim-9/App/Thing.m:2:3: note: expanded from macro\r\n' +
      '/tmp/web-sim-9/App/Thing.m:5:1: fatal error: header not found\r\n' +
      '/tmp/web-sim-9/App/Main.swift:10:8: warning: also declared in /tmp/web-sim-9/App/Other.swift:1:4\r\n' +
      '/tmp/web-sim-9/App/Main.swift:11:12: error: missing expression\r\n' +
      '   |            ^- error: missing expression\r\n' +
      '1 error generated.',
      ['App/Thing.m', 'App/Main.swift', 'App/Other.swift'],
    ],
    [
      'C:\\Temp\\build\\src\\Demo.java:2: error: cannot find symbol\n' +
      '    int x = missing;\n' +
      '            ^\n' +
      '  symbol:   variable missing\n' +
      '  location: class Demo\n' +
      'src/Demo.java:8: warning: [deprecation] old API',
      ['src/Demo.java'],
    ],
    [
      ".work/project/src/Example.kt:2:16: error: unresolved reference 'foo'.\n" +
      'e: file:///tmp/build/My%20App/src/Main%20View.kt:3:5 Unresolved reference: badge\n' +
      'w: /tmp/build/src/Example.kt: (4, 9): Unused parameter: title\n' +
      'e: ./src/Example.kt:9:2: Syntax error: Expecting an element\n' +
      'e: Compilation failed',
      ['src/Example.kt', 'src/Main View.kt'],
    ],
    [
      '/tmp/build/res/layout/main.xml:3: error: mismatched tag.\n' +
      '/tmp/build/res/layout/main.xml: error: file failed to compile.\n' +
      '/tmp/build/res/layout/main.xml:3: error: mismatched tag.\n' +
      'ERROR: /tmp/build/AndroidManifest.xml:7:5-10:14: AAPT: error: missing android:exported\n' +
      'res/values/strings.xml:2-4: AAPT2: warning: duplicate resource',
      ['res/layout/main.xml', 'AndroidManifest.xml', 'res/values/strings.xml'],
    ],
    [
      '/tmp/build/app/src/Screen.kt:4:2: error: full path\n' +
      'other/Screen.kt:5:2: error: shortened source path\n' +
      'Screen.kt:1:1: error: ambiguous\n' +
      '/sdk/Library.kt:3:1: error: not a project file\n' +
      'app/src/Screen.kt:0:2: error: invalid line\n' +
      'e: file:///tmp/build/Unknown%.kt:2:6 Invalid filename\n' +
      'BUILD FAILED',
      ['app/src/Screen.kt', 'lib/other/Screen.kt'],
    ],
    [
      'Main.m:4:3: error: expected identifier\n' +
      'src/Main.kt:2:1: warning: unused import\n' +
      '/tmp/job-1/source/res/layout/activity_main.xml:5: error: unknown resource',
      ['ios/Main.m', 'android/src/Main.kt', 'android/res/layout/activity_main.xml'],
    ],
    [
      '/tmp/build/App/Thing.m:3:1: error: duplicated\n' +
      'App/Thing.m:3:1: error: duplicated\n' +
      'App/Thing.m:1:5: warning: earlier\n' +
      'other/Screen.kt:1:1: error: ignored',
      ['App/Thing.m', 'android/src/Main.kt', 'src/Main View.kt'],
    ],
    [
      'Café.kt:1:2: warning: unicode path\n' +
      'file:///tmp/build/Caf%C3%A9.kt:1:2: warning: unicode path\n' +
      'file:///tmp/bad%FF.kt:2:3: error: literal percent\n' +
      'bad%FF.kt:4:5: error: literal percent',
      ['Café.kt', 'bad%FF.kt'],
    ],
    ['', []],
  ]
  for (const [text, paths] of cases) {
    const expected = refParseDiagnostics(text, paths)
    assert.deepEqual(parseJson(core.parse_diagnostics, text, paths.join('\n')), expected)
    assert.deepEqual(parseJson(core.parse_diagnostics, text, JSON.stringify(paths)), expected)
    assert.deepEqual(parseDiagnostics(text, paths), expected)
  }
  assert.deepEqual(parseDiagnostics('', []), [])
  assert.deepEqual(parseDiagnostics('anything', []), [])
})

test('studio editor and diagnostics modules are wired through studio-ui-editor', () => {
  assert.match(diagnosticsSource, /from '\.\.\/\.\.\/runtime\/wasm\/studio-ui-editor\.mjs'/)
  assert.match(diagnosticsSource, /core\.parse_diagnostics\(/)
  assert.doesNotMatch(diagnosticsSource, /function (?:normalize|projectFiles)\b/)
  assert.doesNotMatch(diagnosticsSource, /const (?:location|kotlinLocation|level)\s*=/)
  assert.doesNotMatch(diagnosticsSource, /decodeURIComponent|replaceAll\(/)
  assert.match(diagnosticsSource, /JSON\.parse\(core\.parse_diagnostics\(text, JSON\.stringify\(paths\)\)\)/)

  assert.match(editorSource, /from '\.\.\/\.\.\/runtime\/wasm\/studio-ui-editor\.mjs'/)
  for (const name of [
    'mode_for', 'tab_size', 'indent_unit', 'line_separator',
    'clamp_line', 'position_in_line', 'first_nonspace', 'dirty_state',
  ]) {
    assert.match(editorSource, new RegExp(`core\\.${name}\\(`), `editor.ts should call core.${name}`)
  }
  assert.doesNotMatch(editorSource, /switch \(path\.split\('\.'\)\.pop\(\)/)
  assert.doesNotMatch(editorSource, /Math\.min\(target\.length/)
  assert.doesNotMatch(editorSource, /EditorState\.tabSize\.of\(4\)/)
  assert.doesNotMatch(editorSource, /indentUnit\.of\('    '\)/)
  assert.doesNotMatch(editorSource, /text\.includes\('\\r\\n'\)/)
  assert.doesNotMatch(editorSource, /row\.text\.search\(\/\\S\/\)/)
  assert.doesNotMatch(editorSource, /cached\.state\.sliceDoc\(\) === text/)
})
