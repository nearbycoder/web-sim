import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse } from '@plist/parse'
import { strFromU8, unzipSync } from 'fflate'
import makeStudioExportIos from '../runtime/wasm/studio-export-ios.mjs'
import { exportProjects } from '../studio/export/projects.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = resolve(root, 'blood/studio-export-ios')
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const tests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const generated = readFileSync(resolve(root, 'runtime/wasm/studio-export-ios.mjs'), 'utf8')
const native = readFileSync(resolve(root, 'studio/export/native/ios.mjs'), 'utf8')
const core = makeStudioExportIos({})

const sha = value => createHash('sha256').update(value).digest('hex')

test('studio-export-ios is a pure zero-unsafe zero-import --opt s Blood Wasm package', () => {
  for (const file of ['package.blood', 'abi.json', 'blood-lint.json', 'src/lib.blood', 'src/lib_tests.blood']) {
    assert.ok(existsSync(resolve(pkg, file)), `missing ${file}`)
  }
  assert.match(manifest, /name:\s*"studio-export-ios"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.doesNotMatch(source + '\n' + tests, /std\.Unsafe|\b@unsafe\b|\bextern\b|\bneeds\s*\{/)
  assert.doesNotMatch(source + '\n' + tests, /\bstatic\b|\blet\s+mut\b/)
  assert.ok((tests.match(/^test "/gm) ?? []).length >= 8, 'expected native Blood test blocks')

  assert.equal(abi.name, 'studio-export-ios')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.exports.length >= 12)
  const names = new Set(abi.exports.map(spec => spec.name))
  for (const name of [
    'pbx_object_id', 'info_plist_xml', 'export_options_plist', 'sanitize_target_name',
    'sanitize_project_stem', 'sanitize_bundle_id', 'valid_bundle_id', 'scheme_xml',
    'swift_entry_name', 'swift_entry_file', 'swift_entry_source', 'plan_ios_export',
  ]) assert.ok(names.has(name), `missing export ${name}`)

  assert.match(generated, /^\/\/ Generated from blood\/studio-export-ios\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module should embed base64 Wasm')
  const binary = Buffer.from(encoded[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  assert.ok(binary.length > 0 && binary.length < 128 * 1024)
  assert.equal(core.blood, true)
  for (const spec of abi.exports) assert.equal(typeof core[spec.name], 'function', `missing ${spec.name}`)
})

test('pbxproj object IDs match Node SHA-256 prefixes and remain deterministic', () => {
  for (const [isa, key] of [
    ['PBXNativeTarget', 'app'], ['PBXProject', 'project'], ['PBXGroup', 'root'],
    ['PBXFileReference', 'ContentView.swift'], ['PBXBuildFile', 'Model/Title.swift'],
    ['XCBuildConfiguration', 'targetDebug'], ['XCConfigurationList', 'project'],
  ]) {
    const expected = sha(isa + ':' + key).slice(0, 24).toUpperCase()
    const actual = core.pbx_object_id(isa, key)
    assert.equal(actual, expected)
    assert.match(actual, /^[0-9A-F]{24}$/)
    assert.equal(core.pbx_object_id(isa, key), actual)
  }
  assert.notEqual(core.pbx_object_id('PBXGroup', 'Sources'), core.pbx_object_id('PBXFileReference', 'Sources'))
})

test('Info.plist, ExportOptions and scheme XML are generated with correct escaping', () => {
  const plistXml = core.info_plist_xml('Demo & Friends <Pro>', 'com.example.demo', 'Demo')
  assert.ok(plistXml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n'))
  assert.ok(plistXml.includes('<key>CFBundleIdentifier</key><string>com.example.demo</string>\n'))
  assert.ok(plistXml.includes('<key>CFBundleDisplayName</key><string>Demo &amp; Friends &lt;Pro&gt;</string>\n'))
  assert.ok(plistXml.includes('<key>UIDeviceFamily</key><array><integer>1</integer><integer>2</integer></array>\n'))
  assert.ok(plistXml.endsWith('<key>UILaunchScreen</key><dict/>\n</dict></plist>\n'))
  const parsed = parse(plistXml)
  assert.equal(parsed.CFBundleIdentifier, 'com.example.demo')
  assert.equal(parsed.CFBundleDisplayName, 'Demo & Friends <Pro>')
  assert.deepEqual(parsed.UIDeviceFamily, [1, 2])

  assert.equal(core.export_options_plist(),
    '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n' +
    '  <key>method</key><string>app-store-connect</string>\n' +
    '  <key>destination</key><string>export</string>\n' +
    '  <key>signingStyle</key><string>automatic</string>\n' +
    '</dict>\n</plist>\n')

  const scheme = core.scheme_xml('RainCheck', '8C10EB5E357EBD6BEF3FBEC2')
  assert.ok(scheme.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<Scheme LastUpgradeVersion="1600" version="1.7">\n'))
  assert.equal([...scheme.matchAll(/<BuildableReference\b/g)].length, 3)
  assert.equal([...scheme.matchAll(/BlueprintIdentifier="8C10EB5E357EBD6BEF3FBEC2"/g)].length, 3)
  assert.equal([...scheme.matchAll(/ReferencedContainer="container:RainCheck\.xcodeproj"/g)].length, 3)
  assert.ok(scheme.endsWith('  <AnalyzeAction buildConfiguration="Debug"/>\n  <ArchiveAction buildConfiguration="Release" revealArchiveInOrganizer="YES"/>\n</Scheme>\n'))
})

test('bundle IDs, target names and project stems sanitize and validate', () => {
  assert.equal(core.sanitize_target_name('My App! @ 2026'), 'MyApp2026')
  assert.equal(core.sanitize_target_name('---__Hello World'), 'HelloWorld')
  assert.equal(core.sanitize_target_name('!!!'), 'StudioApp')
  assert.equal(core.sanitize_target_name('a'.repeat(80)).length, 64)

  assert.equal(core.sanitize_project_stem('Rain Check'), 'RainCheck')
  assert.equal(core.sanitize_project_stem('Café Apps!'), 'CafeApps')
  assert.equal(core.sanitize_project_stem('Łódź Notes'), 'LodzNotes')
  assert.equal(core.sanitize_project_stem('123 Start'), 'App123Start')
  assert.equal(core.sanitize_project_stem('!!!'), 'App')
  assert.equal(core.sanitize_project_stem('con'), 'Appcon')

  assert.equal(core.sanitize_bundle_id('dev..Example.My App!'), 'dev.Example.MyApp')
  assert.equal(core.sanitize_bundle_id('single'), 'dev.websim.single')
  assert.equal(core.sanitize_bundle_id('!!!'), 'dev.websim.app')
  assert.equal(core.valid_bundle_id('dev.example.app'), true)
  assert.equal(core.valid_bundle_id('dev.example.app-1'), true)
  assert.equal(core.valid_bundle_id('single'), false)
  assert.equal(core.valid_bundle_id('dev..example'), false)
  assert.equal(core.valid_bundle_id('dev example.app'), false)
})

test('SwiftUI entry naming and source generation resolve collisions', () => {
  const paths = 'ContentView.swift\nModel/Title.swift'
  assert.equal(core.swift_entry_name('Daymark', paths), 'DaymarkApp')
  assert.equal(core.swift_entry_file('Daymark', paths), 'DaymarkApp.swift')
  assert.equal(core.swift_entry_source('DaymarkApp'),
    'import SwiftUI\n\n@main\nstruct DaymarkApp: App {\n    var body: some Scene {\n        WindowGroup {\n            ContentView()\n        }\n    }\n}\n')
  assert.equal(core.swift_entry_name('Daymark', 'ContentView.swift\nDaymarkApp.swift'), 'DaymarkAppEntry')
  assert.equal(core.swift_entry_name('Daymark', 'ContentView.swift\nNested/daymarkapp.swift'), 'DaymarkAppEntry')
  assert.equal(core.swift_entry_name('Daymark', 'ContentView.swift\nDaymarkApp.swift\nDaymarkAppEntry.swift'),
    'DaymarkAppEntryEntry')
})

test('native iOS planning validates sources and emits complete metadata', () => {
  const plan = JSON.parse(core.plan_ios_export('Rain Check', 'org.example.raincheck', 'Rain Check',
    'Model/Title.swift\nContentView.swift'))
  assert.equal(plan.ok, true)
  assert.equal(plan.error, '')
  assert.equal(plan.swift, true)
  assert.equal(plan.entry, 'RainCheckApp')
  assert.equal(plan.entryFile, 'RainCheckApp.swift')
  assert.match(plan.entrySource, /^import SwiftUI\n\n@main\nstruct RainCheckApp: App/)
  assert.deepEqual(plan.paths, ['ContentView.swift', 'Model/Title.swift'])
  assert.deepEqual(plan.sources, ['ContentView.swift', 'Model/Title.swift', 'RainCheckApp.swift'])
  assert.equal(plan.target, 'RainCheck')
  assert.equal(plan.bundleId, 'org.example.raincheck')
  assert.equal(plan.projectPath, 'ios/RainCheck.xcodeproj/project.pbxproj')
  assert.equal(plan.schemePath, 'ios/RainCheck.xcodeproj/xcshareddata/xcschemes/RainCheck.xcscheme')
  assert.equal(parse(plan.infoPlist).CFBundleDisplayName, 'Rain Check')
  assert.equal(plan.scheme, core.scheme_xml('RainCheck', core.pbx_object_id('PBXNativeTarget', 'app')))

  const objc = JSON.parse(core.plan_ios_export('Daymark', 'dev.websim.daymark', 'Daymark',
    'UI/Title.h\nDaymark.m'))
  assert.equal(objc.ok, true)
  assert.equal(objc.swift, false)
  assert.deepEqual(objc.paths, ['Daymark.m', 'UI/Title.h'])
  assert.deepEqual(objc.sources, ['Daymark.m', 'UI/Title.h'])
  assert.equal(objc.entry, '')

  for (const [paths, error] of [
    ['ContentView.swift\nMain.m', 'Use either SwiftUI (.swift) or Objective-C (.m and .h) source files.'],
    ['Model/Title.swift', 'Add ContentView.swift with a SwiftUI ContentView.'],
    ['UI/Title.h', 'Add a .m file with a main function.'],
    ['ContentView.swift\nViews/contentview.swift', 'Swift source filenames must be unique across folders.'],
  ]) {
    const bad = JSON.parse(core.plan_ios_export('App', 'dev.example.app', 'App', paths))
    assert.equal(bad.ok, false)
    assert.equal(bad.error, error)
    assert.deepEqual(bad.paths, [])
    assert.deepEqual(bad.sources, [])
  }
})

test('ios.mjs delegates hashing, planning and XML to the Blood engine', () => {
  assert.match(native, /runtime\/wasm\/studio-export-ios\.mjs/)
  assert.match(native, /core\.pbx_object_id\(/)
  assert.match(native, /core\.plan_ios_export\(/)
  assert.match(native, /core\.scheme_xml\(/)
  assert.match(native, /core\.export_options_plist\(/)
  assert.doesNotMatch(native, /createHash|import\s+\{\s*createHash/)
})

test('exported Xcode projects use Blood-planned Info.plist, scheme, IDs and source order', async () => {
  const app = { name: 'Rain Check', id: 'org.example.raincheck' }
  const ios = {
    'Model/Title.swift': 'let title = "Hello"\n',
    'ContentView.swift': 'import SwiftUI\nstruct ContentView: View { var body: some View { Text(title) } }\n',
  }
  const zip = await exportProjects({ app, ios, android: null })
  const files = unzipSync(zip, { filter: entry => entry.name.startsWith('ios/') })
  const text = path => {
    assert.ok(files[path], `missing ${path}`)
    return strFromU8(files[path])
  }
  const stem = 'RainCheck'
  const rootPath = `ios/${stem}.xcodeproj/`
  const document = text(rootPath + 'project.pbxproj')
  const { rootObject, objects } = parse(document)
  const target = objects[objects[rootObject].targets[0]]
  assert.equal(target.isa, 'PBXNativeTarget')
  assert.equal(objects[rootObject].targets[0], core.pbx_object_id('PBXNativeTarget', 'app'))
  assert.equal(objects[target.productReference].path, stem + '.app')
  assert.equal(objects[target.productReference].isa, 'PBXFileReference')
  const sourceGroup = objects[objects[rootObject].mainGroup].children
    .map(key => objects[key]).find(group => group.path === 'Sources')
  assert.deepEqual(sourceGroup.children.map(key => objects[key].path), ['ContentView.swift', 'Model/Title.swift', 'RainCheckApp.swift'])
  assert.equal(target.name, stem)
  assert.ok(objects[target.buildConfigurationList].buildConfigurations.every(key =>
    objects[key].buildSettings.PRODUCT_BUNDLE_IDENTIFIER === app.id))
  assert.equal(text(rootPath + `xcshareddata/xcschemes/${stem}.xcscheme`),
    core.scheme_xml(stem, objects[rootObject].targets[0]))
  assert.equal(text(`ios/Sources/${stem}App.swift`), core.swift_entry_source(`${stem}App`))
  assert.equal(text('ios/Info.plist'), core.info_plist_xml(app.name, app.id, stem))
  assert.equal(parse(text('ios/Info.plist')).CFBundleIdentifier, app.id)
  assert.equal(text('ios/ExportOptions.plist'), core.export_options_plist())
  assert.equal(text('ios/Assets.xcassets/Contents.json'),
    JSON.stringify({ info: { author: 'xcode', version: 1 } }, null, 2) + '\n')
})

test('Objective-C exports omit generated Swift entry and mark legacy scene manifest', async () => {
  const app = { name: 'Day Mark', id: 'dev.websim.daymark' }
  const ios = {
    'main.m': '#import "UI/Title.h"\nint main(void) { return 0; }\n',
    'UI/Title.h': '// title\n',
  }
  const zip = await exportProjects({ app, ios, android: null })
  const files = unzipSync(zip, { filter: entry => entry.name.startsWith('ios/') })
  const paths = Object.keys(files)
  assert.ok(paths.includes('ios/Sources/main.m'))
  assert.ok(paths.includes('ios/Sources/UI/Title.h'))
  assert.ok(!paths.some(path => path.endsWith('App.swift')))
  const pbx = strFromU8(files['ios/DayMark.xcodeproj/project.pbxproj'])
  const { rootObject, objects } = parse(pbx)
  const target = objects[objects[rootObject].targets[0]]
  const configs = objects[target.buildConfigurationList].buildConfigurations.map(key => objects[key])
  for (const config of configs) {
    assert.equal(config.buildSettings.INFOPLIST_KEY_UIApplicationSceneManifest_Generation, 'NO')
    assert.equal(config.buildSettings.PRODUCT_BUNDLE_IDENTIFIER, app.id)
  }
  const sourcesPhase = target.buildPhases.map(key => objects[key])
    .find(phase => phase.isa === 'PBXSourcesBuildPhase')
  assert.deepEqual(sourcesPhase.files.map(key => objects[objects[key].fileRef].path), ['main.m'])
  assert.ok(statSync(resolve(root, 'runtime/wasm/studio-export-ios.mjs')).isFile())
})
