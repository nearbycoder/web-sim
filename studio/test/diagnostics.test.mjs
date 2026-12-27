import assert from 'node:assert/strict'
import test from 'node:test'
import { parseDiagnostics } from '../ui/diagnostics.mjs'

test('Clang and Swift diagnostics keep source order, without terminal colors, notes or temporary roots', () => {
  const output = [
    '\x1b[1m/tmp/web-sim-9/App/Thing.m:1:28: \x1b[0;1;31merror: \x1b[0muse of undeclared identifier \'bar\'\x1b[0m',
    '    1 | void go(void){ int value = bar; }',
    '      |                            ^~~',
    '/tmp/web-sim-9/App/Thing.m:2:3: note: expanded from macro',
    '/tmp/web-sim-9/App/Thing.m:5:1: fatal error: header not found',
    '/tmp/web-sim-9/App/Main.swift:10:8: warning: also declared in /tmp/web-sim-9/App/Other.swift:1:4',
    '/tmp/web-sim-9/App/Main.swift:11:12: error: missing expression',
    '   |            ^- error: missing expression',
    '1 error generated.'
  ].join('\r\n')
  assert.deepEqual(parseDiagnostics(output, ['App/Thing.m', 'App/Main.swift', 'App/Other.swift']), [
    {path:'App/Thing.m', line:1, column:28, severity:'error', message:"use of undeclared identifier 'bar'"},
    {path:'App/Thing.m', line:5, column:1, severity:'error', message:'header not found'},
    {path:'App/Main.swift', line:10, column:8, severity:'warning', message:'also declared in App/Other.swift:1:4'},
    {path:'App/Main.swift', line:11, column:12, severity:'error', message:'missing expression'}
  ])
})

test('javac uses a caret column when present, defaulting to the beginning of the line', () => {
  const output = [
    'C:\\Temp\\build\\src\\Demo.java:2: error: cannot find symbol',
    '    int x = missing;',
    '            ^',
    '  symbol:   variable missing',
    '  location: class Demo',
    'src/Demo.java:8: warning: [deprecation] old API'
  ].join('\n')
  assert.deepEqual(parseDiagnostics(output, ['src/Demo.java']), [
    {path:'src/Demo.java', line:2, column:13, severity:'error', message:'cannot find symbol'},
    {path:'src/Demo.java', line:8, column:1, severity:'warning', message:'[deprecation] old API'}
  ])
})

test('Kotlin command line, Gradle file URLs and parenthesized locations', () => {
  const output = [
    ".work/project/src/Example.kt:2:16: error: unresolved reference 'foo'.",
    'e: file:///tmp/build/My%20App/src/Main%20View.kt:3:5 Unresolved reference: badge',
    'w: /tmp/build/src/Example.kt: (4, 9): Unused parameter: title',
    'e: ./src/Example.kt:9:2: Syntax error: Expecting an element',
    'e: Compilation failed'
  ].join('\n')
  assert.deepEqual(parseDiagnostics(output, ['src/Example.kt', 'src/Main View.kt']), [
    {path:'src/Example.kt', line:2, column:16, severity:'error', message:"unresolved reference 'foo'."},
    {path:'src/Main View.kt', line:3, column:5, severity:'error', message:'Unresolved reference: badge'},
    {path:'src/Example.kt', line:4, column:9, severity:'warning', message:'Unused parameter: title'},
    {path:'src/Example.kt', line:9, column:2, severity:'error', message:'Syntax error: Expecting an element'}
  ])
})

test('AAPT2 line locations and Android manifest ranges, without repeated build summaries', () => {
  const output = [
    '/tmp/build/res/layout/main.xml:3: error: mismatched tag.',
    '/tmp/build/res/layout/main.xml: error: file failed to compile.',
    '/tmp/build/res/layout/main.xml:3: error: mismatched tag.',
    'ERROR: /tmp/build/AndroidManifest.xml:7:5-10:14: AAPT: error: missing android:exported',
    'res/values/strings.xml:2-4: AAPT2: warning: duplicate resource'
  ].join('\n')
  assert.deepEqual(parseDiagnostics(output, ['res/layout/main.xml', 'AndroidManifest.xml', 'res/values/strings.xml']), [
    {path:'res/layout/main.xml', line:3, column:1, severity:'error', message:'mismatched tag.'},
    {path:'AndroidManifest.xml', line:7, column:5, severity:'error', message:'missing android:exported'},
    {path:'res/values/strings.xml', line:2, column:1, severity:'warning', message:'duplicate resource'}
  ])
})

test('only unambiguous project locations are actionable', () => {
  const output = [
    '/tmp/build/app/src/Screen.kt:4:2: error: full path',
    'other/Screen.kt:5:2: error: shortened source path',
    'Screen.kt:1:1: error: ambiguous',
    '/sdk/Library.kt:3:1: error: not a project file',
    'app/src/Screen.kt:0:2: error: invalid line',
    'e: file:///tmp/build/Unknown%.kt:2:6 Invalid filename',
    'BUILD FAILED'
  ].join('\n')
  assert.deepEqual(parseDiagnostics(output, ['app/src/Screen.kt', 'lib/other/Screen.kt']), [
    {path:'app/src/Screen.kt', line:4, column:2, severity:'error', message:'full path'},
    {path:'lib/other/Screen.kt', line:5, column:2, severity:'error', message:'shortened source path'}
  ])
  assert.deepEqual(parseDiagnostics('', []), [])
})

test('Studio uses platform-prefixed paths even when compilers use relative names', () => {
  const paths = ['ios/Main.m', 'android/src/Main.kt', 'android/res/layout/activity_main.xml']
  const output = [
    'Main.m:4:3: error: expected identifier',
    'src/Main.kt:2:1: warning: unused import',
    '/tmp/job-1/source/res/layout/activity_main.xml:5: error: unknown resource'
  ].join('\n')
  assert.deepEqual(parseDiagnostics(output, paths).map(item => item.path), paths)
})
