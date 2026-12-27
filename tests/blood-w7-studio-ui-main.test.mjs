import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeStudioUiMain from '../runtime/wasm/studio-ui-main.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = resolve(root, 'blood/studio-ui-main')
const core = makeStudioUiMain({})
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const lint = readFileSync(resolve(pkg, 'blood-lint.json'), 'utf8')
const generatedPath = resolve(root, 'runtime/wasm/studio-ui-main.mjs')
const generated = readFileSync(generatedPath, 'utf8')
const mainSource = readFileSync(resolve(root, 'studio/ui/main.ts'), 'utf8')
const projectSource = readFileSync(resolve(root, 'studio/ui/project.ts'), 'utf8')

test('studio-ui-main is a pure zero-unsafe zero-import --opt s Blood Wasm package', () => {
  assert.ok(existsSync(generatedPath))
  assert.ok(existsSync(resolve(pkg, 'src/lib_tests.blood')))
  assert.ok(existsSync(resolve(pkg, 'blood-lint.json')))
  assert.match(manifest, /name:\s*"studio-ui-main"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  const combined = source + '\n' + nativeTests
  assert.doesNotMatch(combined, /std\.Unsafe|@unsafe|\bUnsafe\b/)
  assert.doesNotMatch(combined, /\bextern\b/)
  assert.doesNotMatch(combined, /\blet\s+mut\b/)
  assert.doesNotMatch(combined, /\bstatic\b/)
  assert.doesNotMatch(combined, /\bneeds\s*\{/)
  assert.doesNotMatch(combined, /Host\./)

  assert.equal(abi.name, 'studio-ui-main')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.scratchBytes >= 1024 * 1024)
  assert.ok(abi.outBytes >= 512 * 1024)
  assert.ok(abi.exports.length >= 45)
  assert.equal((source.match(/@export\("/g) ?? []).length, abi.exports.length)
  for (const spec of abi.exports) assert.equal(typeof core[spec.name], 'function', `missing export ${spec.name}`)
  assert.ok((nativeTests.match(/^test "/gm) ?? []).length >= 9)
  assert.match(lint, /bool_param_flag/)

  assert.match(generated, /^\/\/ Generated from blood\/studio-ui-main\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)[1]
  const binary = Buffer.from(encoded, 'base64')
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  assert.ok(binary.length > 0 && binary.length < 256 * 1024, `unexpected Wasm size ${binary.length}`)
  assert.ok(statSync(generatedPath).isFile())
  assert.equal(core.blood, true)
  assert.ok(core.raw && typeof core.raw === 'object')
})

test('platform, path, language, rank and label helpers match Studio behavior', () => {
  assert.equal(core.os_of('android/MainActivity.kt'), 'android')
  assert.equal(core.os_of('ios/App.swift'), 'ios')
  assert.equal(core.os_of('Main.m'), 'ios')
  assert.equal(core.relative_path('ios/Views/Hello.h'), 'Views/Hello.h')
  assert.equal(core.relative_path('no-slash'), 'no-slash')
  assert.equal(core.relative_path('ios/'), '')
  assert.equal(core.platform_label('ios'), 'iOS')
  assert.equal(core.platform_label('android'), 'Android')
  assert.equal(core.platform_label('other'), 'Android')

  const languages = { kt: 'Kotlin', swift: 'Swift', java: 'Java', xml: 'XML', m: 'Objective-C', h: 'Header', txt: 'Text', '': 'Text' }
  for (const [ext, expected] of Object.entries(languages)) {
    assert.equal(core.language_label(ext), expected, `language_label ${ext}`)
  }
  assert.equal(core.language_for_path('ios/App.swift'), 'Swift')
  assert.equal(core.language_for_path('android/MainActivity.kt'), 'Kotlin')
  assert.equal(core.language_for_path('android/res/values/strings.xml'), 'XML')
  assert.equal(core.language_for_path('README'), 'Text')
  assert.equal(core.language_for_path('ios/App.swift.bak'), 'Text')

  assert.equal(core.file_dir_label('ios/Views/Cells/Row.swift'), 'Views/Cells')
  assert.equal(core.file_dir_label('ios/App.swift'), '')
  assert.equal(core.file_dir_label('Views/Row.swift'), '')

  assert.equal(core.document_title('Notes'), 'Notes · Web Sim Studio')

  const ranks = [
    ['ios/MainActivity.kt', 0], ['android/MainActivity.java', 0], ['ios/ContentView.swift', 0],
    ['android/src/main/java/dev/ContentView.swift', 0], ['ios/Helper.swift', 1],
    ['android/Helper.kt', 1], ['ios/App.m', 1], ['AndroidManifest.xml', 2],
    ['android/AndroidManifest.xml', 3], ['ios/Notes.txt', 3], ['ContentView.swift.bak', 3],
  ]
  for (const [path, expected] of ranks) assert.equal(core.path_rank(path), expected, `path_rank ${path}`)
  assert.ok(core.compare_paths('MainActivity.kt', 'Helper.java') < 0)
  assert.ok(core.compare_paths('Helper.java', 'MainActivity.kt') > 0)
  assert.equal(core.compare_paths('Helper.java', 'Helper.java'), 0)
  assert.ok(core.compare_paths('Alpha.swift', 'Beta.swift') < 0)
  assert.ok(core.compare_paths('Beta.swift', 'Alpha.swift') > 0)
  assert.ok(core.compare_paths('Alpha.swift', 'Alpha.swift.bak') < 0)
})

test('project name, bundle ID, copy name, breakpoint and package validation', () => {
  for (const name of ['Notes', 'A', 'My App_1-2', '  Notes  ', 'A'.repeat(48)]) {
    assert.equal(core.valid_app_name(name), true, name)
    assert.equal(core.app_name_error(name), '', name)
  }
  for (const name of ['', '   ', '1Notes', '_Notes', '-Notes', 'Notes!', 'No/tes', 'Café', 'A'.repeat(49)]) {
    assert.equal(core.valid_app_name(name), false, name)
    assert.equal(core.app_name_error(name),
      'Start with a letter and use letters, digits, spaces, underscores and dashes.', name)
  }
  for (const id of ['dev.example.notes', 'a.b', 'Dev1.Example2', '  dev.example.notes  ']) {
    assert.equal(core.valid_bundle_id(id), true, id)
    assert.equal(core.bundle_id_error(id), '', id)
  }
  for (const id of ['notes', 'dev..notes', 'dev.notes.', '.dev.notes', 'dev.1notes',
    'dev.notes_1', 'dev.notes!', 'dev.-notes', '', 'dev .notes']) {
    assert.equal(core.valid_bundle_id(id), false, id)
    assert.equal(core.bundle_id_error(id), 'Use a bundle ID such as dev.example.notes.', id)
  }
  assert.equal(core.new_project_error('Notes', 'dev.example.notes'), '')
  assert.equal(core.new_project_error('1Notes', 'dev.example.notes'),
    'Start with a letter and use letters, digits, spaces, underscores and dashes.')
  assert.equal(core.new_project_error('Notes', 'bad'), 'Use a bundle ID such as dev.example.notes.')

  assert.equal(core.copy_app_name('Notes'), 'Notes copy')
  assert.equal(core.copy_app_name('A'.repeat(50)), 'A'.repeat(43) + ' copy')
  assert.equal(core.copy_app_name(''), ' copy')

  for (const path of ['android/app/src/main/java/App.java', 'android/App.kt', 'android//App.kt']) {
    assert.equal(core.valid_breakpoint_path(path), true, path)
  }
  for (const path of ['android/.java', 'android/App.Java', 'android/App.swift', 'ios/App.java',
    'android/a\n.java', 'android/a\r.kt', '']) {
    assert.equal(core.valid_breakpoint_path(path), false, path)
  }

  assert.equal(core.package_format('App.IPA'), 'ipa')
  assert.equal(core.package_format('app.apk'), 'apk')
  assert.equal(core.package_format('app.zip'), '')
  assert.equal(core.package_platform('App.IPA'), 'ios')
  assert.equal(core.package_platform('App.ApK'), 'android')
  assert.equal(core.package_platform('App.zip'), '')
  assert.equal(core.package_error('App.IPA'), '')
  assert.equal(core.package_error('App.zip'), 'Choose an .ipa or .apk file.')
  assert.equal(core.package_error(''), 'Choose an .ipa or .apk file.')
  assert.equal(core.package_accept(true, true), '.ipa,.apk')
  assert.equal(core.package_accept(true, false), '.ipa')
  assert.equal(core.package_accept(false, true), '.apk')
  assert.equal(core.package_accept(false, false), '')
  assert.equal(core.missing_target_error('ios'), 'This project has no iOS target.')
  assert.equal(core.missing_target_error('android'), 'This project has no Android target.')
})

test('workbench draft, page, focus, choose, tab close and breakpoint transitions', () => {
  assert.equal(core.initial_open('ios/App.swift', 'android/MainActivity.kt'),
    'ios/App.swift\0android/MainActivity.kt')
  assert.equal(core.initial_open('', 'android/MainActivity.kt'), 'android/MainActivity.kt')
  assert.equal(core.initial_open('ios/App.swift', ''), 'ios/App.swift')
  assert.equal(core.initial_open('', ''), '')

  for (const page of ['files', 'code', 'preview']) {
    assert.equal(core.page_valid(page), true)
    assert.equal(core.mobile_button_id(page), 'mobile' + page)
  }
  for (const page of ['', 'settings', 'Code']) {
    assert.equal(core.page_valid(page), false)
    assert.equal(core.mobile_button_id(page), '')
  }
  assert.equal(core.toggle_page('files'), 'code')
  assert.equal(core.toggle_page('code'), 'files')
  assert.equal(core.toggle_page(''), 'files')

  assert.deepEqual(
    JSON.parse(core.focus_plan('ios/App.swift\0android/MainActivity.kt', 'ios/App.swift', 'android/MainActivity.kt')),
    { target: 'android', changed: true, different: true, added: false },
  )
  assert.deepEqual(JSON.parse(core.focus_plan('ios/App.swift', 'ios/App.swift', 'ios/App.swift')),
    { target: 'ios', changed: false, different: false, added: false })
  assert.deepEqual(JSON.parse(core.focus_plan('', 'ios/App.swift', 'android/New.kt')),
    { target: 'android', changed: true, different: true, added: true })

  assert.equal(core.choose_path('ios/App.swift\0android/MainActivity.kt', 'ios/App.swift', 'android'),
    'android/MainActivity.kt')
  assert.equal(core.choose_path('ios/App.swift', 'android/First.kt\0android/Second.kt', 'android'),
    'android/First.kt')
  assert.equal(core.choose_path('', '', 'ios'), '')

  const open = 'ios/A.swift\0ios/B.swift\0ios/C.swift'
  assert.equal(core.tab_close_focus(open, 'ios/B.swift', 'ios/B.swift'), 'ios/C.swift')
  assert.equal(core.tab_close_focus(open, 'ios/C.swift', 'ios/C.swift'), 'ios/B.swift')
  assert.equal(core.tab_close_focus('ios/A.swift\0ios/B.swift', 'ios/A.swift', 'ios/A.swift'), 'ios/B.swift')
  assert.equal(core.tab_close_focus('ios/A.swift\0ios/B.swift', 'ios/B.swift', 'ios/A.swift'), 'ios/B.swift')
  assert.equal(core.tab_close_focus('ios/A.swift', 'ios/A.swift', 'ios/A.swift'), '')

  assert.equal(core.breakpoint_toggle('', 10, true), '10')
  assert.equal(core.breakpoint_toggle('20,5,10', 7, true), '5,7,10,20')
  assert.equal(core.breakpoint_toggle('10,20', 10, true), '10,20')
  assert.equal(core.breakpoint_toggle('5,10,20', 5, false), '10,20')
  assert.equal(core.breakpoint_toggle('5,10,20', 99, false), '5,10,20')
  assert.equal(core.breakpoint_toggle('5,5,10', 10, true), '5,10')
  assert.equal(core.breakpoint_toggle('5,10,20', 99, true), '5,10,20,99')
})

test('hash route parsing and building round-trip Studio workbench navigation', () => {
  assert.deepEqual(JSON.parse(core.parse_hash_route('#/preview')),
    { page: 'preview', project: '', file: '', panel: '' })
  assert.deepEqual(JSON.parse(core.parse_hash_route('#files')),
    { page: 'files', project: '', file: '', panel: '' })
  assert.deepEqual(JSON.parse(core.parse_hash_route('')),
    { page: 'code', project: '', file: '', panel: '' })
  assert.deepEqual(JSON.parse(core.parse_hash_route('#/code/ios/App.swift')),
    { page: 'code', project: '', file: 'ios/App.swift', panel: '' })
  assert.deepEqual(JSON.parse(core.parse_hash_route('#/abc-123/code/ios/App%20One.swift?panel=network')),
    { page: 'code', project: 'abc-123', file: 'ios/App One.swift', panel: 'network' })
  assert.deepEqual(
    JSON.parse(core.parse_hash_route('#page=preview&project=ws1&file=ios/App.swift&panel=storage')),
    { page: 'preview', project: 'ws1', file: 'ios/App.swift', panel: 'storage' },
  )
  assert.deepEqual(JSON.parse(core.parse_hash_route('#/workspace/files')),
    { page: 'files', project: 'workspace', file: '', panel: '' })
  assert.deepEqual(JSON.parse(core.parse_hash_route('#/workspace')),
    { page: 'code', project: 'workspace', file: '', panel: '' })

  assert.equal(core.build_hash_route('preview', 'ws 1', 'ios/App One.swift'),
    '#/ws%201/preview/ios/App%20One.swift')
  assert.equal(core.build_hash_route('bogus', '', ''), '#/code')
  assert.equal(core.build_hash_route('files', '', 'ios/A.swift'), '#/files/ios/A.swift')
  const round = JSON.parse(core.parse_hash_route(core.build_hash_route('preview', 'ws 1', 'ios/App One.swift')))
  assert.deepEqual(round, { page: 'preview', project: 'ws 1', file: 'ios/App One.swift', panel: '' })

  assert.equal(core.route_page('#/abc-123/preview/ios/App.swift?panel=network'), 'preview')
  assert.equal(core.route_project('#/abc-123/preview/ios/App.swift'), 'abc-123')
  assert.equal(core.route_file('#/abc-123/preview/ios/App.swift'), 'ios/App.swift')
  assert.equal(core.route_panel('#/abc-123/preview?panel=network'), 'network')
})

test('preview, tool, geometry, build label and error formatting match Studio copy', () => {
  assert.equal(core.preview_hint('Building iOS…', 'Nope', true), 'Building iOS…')
  assert.equal(core.preview_hint('', 'Nope', true), 'Preview unavailable')
  assert.equal(core.preview_hint('', '', true), 'Ready to run')
  assert.equal(core.preview_hint('', '', false), 'Review imported source')
  assert.equal(core.preview_reason('Building', 'Nope', true), '')
  assert.equal(core.preview_reason('', 'Nope', true), 'Nope')
  assert.equal(core.preview_reason('', '', false), 'Run the app when you trust this project.')
  assert.equal(core.preview_reason('', '', true), 'Build this target to see your app here.')

  assert.equal(core.preview_state('Opening Notes…', '', true, false, false, '', false), 'Opening Notes…')
  assert.equal(core.preview_state('', 'Bad', true, false, false, '', false), 'Previous build')
  assert.equal(core.preview_state('', 'Bad', false, false, false, '', false), 'Build failed')
  assert.equal(core.preview_state('', '', true, true, false, '', true), 'Paused')
  assert.equal(core.preview_state('', '', true, false, true, 'ipa', false), 'Testing IPA')
  assert.equal(core.preview_state('', '', true, false, false, '', true), 'Running')
  assert.equal(core.preview_state('', '', true, false, false, '', false), 'Changes pending')
  assert.equal(core.preview_state('', '', false, false, false, '', false), 'Ready')

  assert.equal(core.tool_state('Building', false, '', false, '', 'Ready'), 'Building')
  assert.equal(core.tool_state('', true, 'Bad', false, '', 'Ready'), 'Build failed')
  assert.equal(core.tool_state('', true, '', true, 'Emulator ready', 'Ready'), 'Emulator ready')
  assert.equal(core.tool_state('', true, '', false, 'Emulator ready', 'Ready'), 'Changes pending')
  assert.equal(core.tool_state('', false, 'Bad', true, 'Emulator ready', 'Previous build'), 'Previous build')
  assert.equal(core.tool_dot_class('Bad', false, false, false), 'dot failed')
  assert.equal(core.tool_dot_class('', true, false, false), 'dot live')
  assert.equal(core.tool_dot_class('', true, true, false), 'dot')
  assert.equal(core.tool_dot_class('', false, false, true), 'dot live')
  assert.equal(core.tool_dot_class('', false, false, false), 'dot')

  assert.equal(core.device_dimensions(390, 844, 'ios'), '390 × 844 pt')
  assert.equal(core.device_dimensions(412, 915, 'android'), '412 × 915 dp')
  assert.equal(core.device_geometry(390, 844, 'ios', false, '1170 × 2532', 1170, 2532),
    '390 × 844 pt  ·  1170 × 2532 px')
  assert.equal(core.device_geometry(390, 844, 'ios', true, '1080 × 2400', 1080, 2400), '1080 × 2400')

  assert.equal(core.build_progress_label('ios'), 'Building iOS…')
  assert.equal(core.build_progress_label('android'), 'Building Android…')
  assert.equal(core.build_log_label('Notes', 'ios'), 'Building Notes for iOS…')
  assert.equal(core.build_log_label('Notes', 'android'), 'Building Notes for Android…')
  assert.equal(core.opening_label('Notes'), 'Opening Notes…')
  assert.equal(core.opening_package_label('ipa'), 'Opening IPA…')
  assert.equal(core.opening_package_label('apk'), 'Opening APK…')
  assert.equal(core.build_done_log('app.apk', '1.2 MB', 1200), 'Built app.apk · 1.2 MB · 1200 ms')
  assert.equal(core.running_log('Pixel 7', '2.50'), 'Running on Pixel 7 · 2.50 s')
  assert.equal(core.build_failed_log(true, 'Boom'), 'Could not open app · Boom')
  assert.equal(core.build_failed_log(false, 'Boom'), 'Build failed · Boom')
  assert.equal(core.run_button_label(true), 'Stop')
  assert.equal(core.run_button_label(false), 'Run')
  assert.equal(core.run_button_title(true), 'Cancel build')
  assert.equal(core.run_button_title(false), 'Build and run (Ctrl/⌘ Enter)')
  assert.equal(core.truncate_error('A'.repeat(300)), 'A'.repeat(300))
  assert.equal(core.truncate_error('A'.repeat(320)), 'A'.repeat(300))
})

test('studio/ui/main.ts and studio/ui/project.ts wire the Blood engine without stale duplicates', () => {
  for (const [name, text] of [['main.ts', mainSource], ['project.ts', projectSource]]) {
    assert.match(text, /from '\.\.\/\.\.\/runtime\/wasm\/studio-ui-main\.mjs'/, name)
    assert.match(text, /makeStudioUiMain\(\{\}\)/, name)
  }
  for (const symbol of [
    'valid_breakpoint_path', 'breakpoint_toggle', 'mobile_button_id', 'file_dir_label',
    'tab_close_focus', 'language_for_path', 'focus_plan', 'choose_path', 'document_title',
    'copy_app_name', 'device_dimensions', 'preview_hint', 'preview_reason', 'preview_state',
    'tool_state', 'tool_dot_class', 'run_button_label', 'run_button_title',
    'build_progress_label', 'build_log_label', 'build_done_log', 'opening_label',
    'running_log', 'truncate_error', 'build_failed_log', 'package_accept', 'package_error',
    'package_format', 'package_platform', 'missing_target_error', 'opening_package_label',
    'toggle_page', 'route_page', 'page_valid', 'parse_hash_route',
  ]) {
    assert.ok(mainSource.includes(`core.${symbol}(`), `main.ts should call core.${symbol}`)
  }
  for (const symbol of [
    'os_of', 'relative_path', 'platform_label', 'path_rank', 'initial_open',
    'app_name_error', 'bundle_id_error',
  ]) {
    assert.ok(projectSource.includes(`core.${symbol}(`), `project.ts should call core.${symbol}`)
  }
  assert.doesNotMatch(projectSource, /A-Za-z\]\[A-Za-z0-9/)
  assert.doesNotMatch(projectSource, /Start with a letter|Use a bundle ID/)
  assert.doesNotMatch(mainSource, /android\\\/\.\+\\\.\(java\|kt\)/)
  assert.doesNotMatch(mainSource, /\.ipa\|apk/)
  for (const stale of [
    'Preview unavailable', 'Ready to run', 'Review imported source',
    'Run the app when you trust this project.', 'Build this target to see your app here.',
    'Objective-C', "slice(0,43)+' copy'",
  ]) {
    assert.ok(!mainSource.includes(stale), `main.ts should delegate ${JSON.stringify(stale)}`)
  }
})
