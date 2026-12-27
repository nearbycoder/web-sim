// Wave 6: pure-Blood studio-build-ios engine and its Studio iOS/Swift wiring.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeStudioBuildIos from '../runtime/wasm/studio-build-ios.mjs'
import { buildIOS } from '../studio/build/ios.mjs'
import { buildSwift } from '../studio/build/apple/swift.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = resolve(root, 'blood/studio-build-ios')
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const generated = readFileSync(resolve(root, 'runtime/wasm/studio-build-ios.mjs'), 'utf8')
const core = makeStudioBuildIos({})

test('studio-build-ios is pure zero-unsafe zero-import --opt s Blood Wasm', () => {
  for (const file of ['src/lib.blood', 'src/lib_tests.blood', 'package.blood', 'abi.json', 'blood-lint.json']) {
    assert.ok(existsSync(resolve(pkg, file)), `missing ${file}`)
  }
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.match(manifest, /name:\s*"studio-build-ios"/)
  for (const text of [source, nativeTests]) {
    assert.doesNotMatch(text, /std\.Unsafe|\bUnsafe\b/)
    assert.doesNotMatch(text, /\bextern\b/)
    assert.doesNotMatch(text, /\bstatic\b/)
    assert.doesNotMatch(text, /\blet\s+mut\b/)
    assert.doesNotMatch(text, /needs\s*\{/)
  }
  assert.match(source, /namespace studio_build_ios;/)
  assert.ok((nativeTests.match(/^test "/gm) ?? []).length >= 5)

  assert.equal(abi.name, 'studio-build-ios')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.exports.length >= 14)
  for (const name of [
    'app_name_valid', 'bundle_id_valid', 'source_name_valid', 'source_file_kind',
    'plan_sources', 'executable_name', 'format_info_plist', 'swift_guest_exports',
    'swift_common_flags', 'swift_module_args', 'swift_app_args',
    'diagnostic_severity', 'warning_lines', 'parse_diagnostics',
  ]) assert.ok(abi.exports.some(spec => spec.name === name), `missing export ${name}`)

  assert.match(generated, /^\/\/ Generated from blood\/studio-build-ios\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  assert.match(generated, /bloodModule\('([^']+)'/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  const binary = Buffer.from(encoded[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  assert.ok(binary.length > 0 && binary.length < 128 * 1024)
  assert.equal(core.blood, true)
  assert.equal(core.raw.memory instanceof WebAssembly.Memory, true)
  for (const spec of abi.exports) assert.equal(typeof core[spec.name], 'function', `missing export ${spec.name}`)
})

test('app name, bundle id, source name and executable sanitization', () => {
  for (const name of ['Daymark', 'Day & Night', 'Focus 📱', 'x'.repeat(96)]) {
    assert.equal(core.app_name_valid(name), true, name)
  }
  for (const name of ['', '   ', '\t\n', 'a/b', 'a\\b', 'a\u0000b', 'a\u007fb', 'x'.repeat(97)]) {
    assert.equal(core.app_name_valid(name), false, JSON.stringify(name))
  }
  for (const id of ['dev.websim.daymark', 'com.example.A-Z-1']) assert.equal(core.bundle_id_valid(id), true)
  for (const id of ['daymark', '.dev.daymark', 'dev.daymark.', 'dev..daymark', 'dev.websim/day', 'dev.websim day', '', 'x'.repeat(256)]) {
    assert.equal(core.bundle_id_valid(id), false, id)
  }
  for (const name of ['Screen.m', 'Model/Title.h', 'ContentView.swift', 'Folder/My View+1.swift']) {
    assert.equal(core.source_name_valid(name), true, name)
  }
  for (const name of ['../App.m', 'folder//Hi.m', '/etc/hosts', '-help.m', '@args.m', 'bad\\file.swift', 'App.sh', 'Bad!.m', '']) {
    assert.equal(core.source_name_valid(name), false, name)
  }
  assert.equal(core.source_file_kind('Screen.m'), 1)
  assert.equal(core.source_file_kind('Model/Title.h'), 2)
  assert.equal(core.source_file_kind('ContentView.swift'), 3)
  assert.equal(core.source_file_kind('App.sh'), 0)

  assert.equal(core.executable_name('Day & Night'), 'DayNight')
  assert.equal(core.executable_name('  ---_App_Name!  '), 'App_Name')
  assert.equal(core.executable_name('---___'), 'StudioApp')
  assert.equal(core.executable_name(''), 'StudioApp')
  assert.equal(core.executable_name('x'.repeat(100)), 'x'.repeat(64))
})

test('source target planning and Info.plist formatting', () => {
  assert.equal(core.plan_sources('App.m\nHeader/Model.h'), '0\tuikit')
  assert.equal(core.plan_sources('ContentView.swift\nModel/View.swift'), '0\tswift')
  assert.equal(core.plan_sources('App.m\nContentView.swift'), '5\t')
  assert.equal(core.plan_sources('Header.h'), '6\t')
  assert.equal(core.plan_sources(''), '1\t')
  assert.equal(core.plan_sources('Bad!.m'), '2\tBad!.m')
  assert.equal(core.plan_sources('A.m\na.m'), '3\ta.m')
  assert.equal(core.plan_sources('A.m\nA.m/child.h'), '4\tA.m/child.h')

  const plist = core.format_info_plist('Daymark & <Studio>', 'dev.websim.daymark', 'Daymark')
  assert.equal(plist, `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>dev.websim.daymark</string>
<key>CFBundleName</key><string>Daymark &amp; &lt;Studio&gt;</string>
<key>CFBundleDisplayName</key><string>Daymark &amp; &lt;Studio&gt;</string>
<key>CFBundleExecutable</key><string>Daymark</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>MinimumOSVersion</key><string>16.0</string>
<key>UIDeviceFamily</key><array><integer>1</integer><integer>2</integer></array>
<key>CFBundleIconFiles</key><array><string>AppIcon.png</string></array>
<key>UILaunchScreen</key><dict/>
</dict></plist>
`)
})

test('Swift compiler and linker flag assembly matches the Studio Swift driver', () => {
  const sdk = '/sdk/WASI.sdk'
  const resources = '/sdk/lib'
  const ui = '/repo/ios/SwiftUI'
  const wasmLD = '/usr/bin/wasm-ld'
  assert.equal(core.swift_guest_exports(), 'uiInstall\nuiResume\nuiRender\nuiAction\nuiPaint\nuiLayout\nuiBack\nuiText')
  const common = [
    '-target', 'wasm32-unknown-wasip1', '-sdk', sdk,
    '-resource-dir', resources + '/swift_static', '-static-stdlib', '-module-cache-path', '.modules',
    '-Xfrontend', '-disable-incremental-llvm-codegen', '-Xfrontend', '-resolved-plugin-verification',
    '-I', ui, '-swift-version', '5', '-parse-as-library', '-whole-module-optimization',
    '-enable-bare-slash-regex', '-enable-experimental-feature', 'Extern', '-Osize',
  ]
  assert.deepEqual(core.swift_common_flags(sdk, resources, ui).split('\n'), common)
  assert.deepEqual(
    core.swift_module_args(sdk, resources, ui, '/repo/ios/SwiftUI/App.swift\n/modules/Runtime.swift').split('\n'),
    [
      ...common, '-module-name', 'SwiftUI', '-emit-module', '-emit-module-path',
      '.swiftui/SwiftUI.swiftmodule', '-emit-object', '/repo/ios/SwiftUI/App.swift',
      '/modules/Runtime.swift', '-o', '.swiftui/SwiftUI.o',
    ],
  )
  const exports = ['uiInstall', 'uiResume', 'uiRender', 'uiAction', 'uiPaint', 'uiLayout', 'uiBack', 'uiText']
  assert.deepEqual(
    core.swift_app_args(sdk, resources, ui, wasmLD, 'Daymark/main.swift\nModel/Preview.swift').split('\n'),
    [
      ...common, '-module-name', 'StudioApp', '-I', '.swiftui', '.swiftui/SwiftUI.o',
      'Daymark/main.swift', 'Model/Preview.swift', '.swiftui/.entry.swift',
      '-Xclang-linker', '-mexec-model=reactor', '-Xclang-linker', '-resource-dir=' + resources + '/clang',
      '-Xclang-linker', '-fuse-ld=' + wasmLD,
      '-Xlinker', '--no-stack-first', '-Xlinker', '--strip-all', '-Xlinker', '-z', '-Xlinker', 'stack-size=2097152',
      ...exports.flatMap(symbol => ['-Xlinker', '--export=' + symbol]),
      '-o', '.swiftui/app.wasm',
    ],
  )
})

test('Swift and Clang diagnostic parsing and warning collection', () => {
  assert.equal(core.diagnostic_severity("/tmp/ContentView.swift:2:48: error: cannot find 'badName' in scope"), 2)
  assert.equal(core.diagnostic_severity('Source/Screen.m:2:10: warning: unused variable'), 1)
  assert.equal(core.diagnostic_severity('file.swift:5:1: note: declared here'), 3)
  assert.equal(core.diagnostic_severity('warning: generic warning'), 1)
  assert.equal(core.diagnostic_severity('mywarning: not a boundary'), 0)
  assert.equal(core.diagnostic_severity('hello world'), 0)

  const stderr = 'one\nfile:1:2: warning: first\nfile:3:4: error: bad\nmywarning: ignored\nfile:5:6: warning: second'
  assert.equal(core.warning_lines(stderr, 32), 'file:1:2: warning: first\nfile:5:6: warning: second')
  assert.equal(core.warning_lines(stderr, 1), 'file:1:2: warning: first')
  assert.equal(core.warning_lines(stderr, 0), '')
  assert.equal(core.warning_lines('', 32), '')
  const many = Array.from({ length: 40 }, (_, i) => `f.swift:${i + 1}:1: warning: w${i}`).join('\n')
  assert.equal(core.warning_lines(many, 32).split('\n').length, 32)
  assert.equal(core.warning_lines(many, 100).split('\n').length, 40)

  assert.equal(core.parse_diagnostics(''), '[]')
  const diagnostics = "/tmp/ContentView.swift:2:48: error: cannot find 'badName' in scope\n" +
    "not a diagnostic\nContent/Screen.m:12:7: warning: unused variable 'x'\n" +
    'file.swift:5:1: note: declared here\nwarning: global\nplain.swift:3: warning: no column'
  assert.deepEqual(JSON.parse(core.parse_diagnostics(diagnostics)), [
    { severity: 'error', file: '/tmp/ContentView.swift', line: 2, column: 48, message: "cannot find 'badName' in scope" },
    { severity: 'warning', file: 'Content/Screen.m', line: 12, column: 7, message: "unused variable 'x'" },
    { severity: 'note', file: 'file.swift', line: 5, column: 1, message: 'declared here' },
    { severity: 'warning', file: '', line: 0, column: 0, message: 'global' },
    { severity: 'warning', file: 'plain.swift', line: 3, column: 0, message: 'no column' },
  ])
})

test('Studio buildIOS validation delegates to Blood and stops before tool execution', async () => {
  const app = { id: 'dev.websim.daymark', name: 'Daymark' }
  const run = () => assert.fail('unexpected compiler invocation')
  const build = (files, options = {}) => buildIOS({
    dir: '/tmp/studio-build-ios-test', files, app, run, ...options,
  })
  for (const path of ['../App.m', 'folder//Hi.m', '/etc/hosts', '-help.m', '@args.m', 'bad\\file.swift', 'App.sh']) {
    await assert.rejects(build({ [path]: 'test' }), /Invalid iOS source/, path)
  }
  await assert.rejects(build({ 'A.m': '', 'B.swift': '' }), /separately/)
  await assert.rejects(build({ 'A.m': '', 'a.m': '' }), /Duplicate/)
  await assert.rejects(build({ 'A.m': '', 'a.m/child.h': '' }), /folder/)
  await assert.rejects(build({ 'App.m': 'a'.repeat(2 * 1024 * 1024 + 1) }), /exceeds/)
  await assert.rejects(build({ 'Header.h': '' }), /Add a \.m file/)
  await assert.rejects(build({ 'A.m': '' }, { app: { ...app, id: '../evil' } }), /bundle identifier/)
  await assert.rejects(build({ 'A.m': '' }, { app: { ...app, name: 'bad/name' } }), /valid app name/)
  await assert.rejects(build({ 'A.m': '' }, { app: { ...app, name: '\ud800' } }), /valid app name/)
  await assert.rejects(build({ 'A.m': '' }, { signal: AbortSignal.abort() }), { name: 'AbortError' })
})

test('Studio buildSwift uses Blood flag assembly end to end', async () => {
  const work = await mkdtemp(join(tmpdir(), 'studio-build-ios-'))
  try {
    const ui = join(work, 'ui')
    const apple = join(work, 'apple')
    const toolsDir = join(work, 'tools')
    const sdk = join(toolsDir, 'sdk')
    const dir = join(work, 'build')
    await mkdir(ui, { recursive: true })
    await mkdir(apple, { recursive: true })
    await mkdir(sdk, { recursive: true })
    await mkdir(dir, { recursive: true })
    await writeFile(join(ui, 'Runtime.swift'), '@_cdecl("uiText")\npublic func uiText() {}\n')
    await writeFile(join(ui, 'Other.swift'), 'public func other() {}\n')
    await writeFile(join(ui, 'Bridge.h'), '// bridge\n')
    for (const file of ['StudioStyles.swift', 'StudioStorage.swift', 'StudioNotes.swift', 'Preview.swift']) {
      await writeFile(join(apple, file), `// ${file}\n`)
    }
    const swiftc = join(toolsDir, 'swiftc')
    const wasmLD = join(toolsDir, 'wasm-ld')
    await writeFile(swiftc, '#!/bin/sh\n')
    const calls = []
    const compile = async (command, args, env) => {
      calls.push({ command, args, env })
      if (args.includes('-emit-module-path')) {
        await writeFile(join(dir, '.swiftui/SwiftUI.swiftmodule'), 'module')
        await writeFile(join(dir, '.swiftui/SwiftUI.o'), 'object')
      } else {
        await writeFile(join(dir, '.swiftui/app.wasm'), Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]))
      }
    }
    const warnings = []
    const result = await buildSwift({
      dir,
      app: { id: 'dev.websim.focus', name: 'Focus & Flow' },
      name: core.executable_name('Focus & Flow'),
      names: ['ContentView.swift'],
      tools: { swiftc, wasmLD, sdk, compat: '' },
      root: work,
      apple,
      ui,
      compile,
      stage: async () => {},
      warnings,
    })
    assert.equal(calls.length, 2)
    const sdkPath = join(sdk, 'WASI.sdk')
    const libPath = join(sdk, 'swift.xctoolchain/usr/lib')
    assert.deepEqual(
      calls[0].args,
      core.swift_module_args(sdkPath, libPath, ui, [
        join(ui, 'Other.swift'), join(dir, '.swiftui/Runtime.swift'),
        join(apple, 'StudioStyles.swift'), join(apple, 'StudioStorage.swift'), join(apple, 'StudioNotes.swift'),
      ].join('\n')).split('\n'),
    )
    assert.deepEqual(
      calls[1].args,
      core.swift_app_args(sdkPath, libPath, ui, wasmLD, 'ContentView.swift').split('\n'),
    )
    assert.equal(calls[0].command, swiftc)
    assert.equal(calls[0].env.PATH, dirname(swiftc) + ':/usr/bin:/bin')
    assert.equal(result.format, 'wasm')
    assert.equal(result.filename, 'FocusFlow.wasm')
    assert.equal(result.manifest.title, 'Focus & Flow')
    assert.equal(result.manifest.bundle, 'dev.websim.focus')
    assert.equal(result.manifest.revision,
      createHash('sha256').update(result.bytes).digest('hex'))
    assert.deepEqual(result.warnings, warnings)
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})
