// Wave 7 pure-Blood web-main-core shell engine tests.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeWebMainCore from '../runtime/wasm/web-main-core.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = resolve(root, 'blood/web-main-core')
const core = makeWebMainCore({})
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const generatedPath = resolve(root, 'runtime/wasm/web-main-core.mjs')
const generated = readFileSync(generatedPath, 'utf8')
const main = readFileSync(resolve(root, 'web/main.ts'), 'utf8')

const parse = (fn, ...args) => JSON.parse(fn(...args))

test('web-main-core is a pure zero-unsafe zero-import Blood Wasm engine', t => {
  for (const file of ['package.blood', 'abi.json', 'blood-lint.json', 'src/lib.blood', 'src/lib_tests.blood']) {
    assert.ok(existsSync(resolve(pkg, file)), `missing ${file}`)
  }
  assert.match(manifest, /name:\s*"web-main-core"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  const combined = source + '\n' + nativeTests
  assert.doesNotMatch(combined, /std\.Unsafe|@unsafe|\bUnsafe\b/)
  assert.doesNotMatch(combined, /\bextern\b/)
  assert.doesNotMatch(combined, /\blet\s+mut\b/)
  assert.doesNotMatch(combined, /\bstatic\b/)
  assert.doesNotMatch(combined, /needs\s*\{/)
  assert.doesNotMatch(combined, /Host\./)

  assert.equal(abi.name, 'web-main-core')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.scratchBytes >= 65536)
  assert.ok(abi.outBytes >= 131072)

  const nativeCount = (nativeTests.match(/^test "/gm) ?? []).length
  assert.ok(nativeCount >= 10, `expected at least 10 native tests, got ${nativeCount}`)
  assert.equal(nativeCount, 12)

  const exported = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(exported.length, abi.exports.length)
  for (const name of exported) {
    assert.ok(abi.exports.some(spec => spec.name === name), `ABI missing ${name}`)
  }
  for (const name of [
    'query_normalize', 'query_param', 'query_has', 'query_json',
    'keyboard_route', 'classify_dropped_file', 'drop_supported',
    'capture_base_name', 'screenshot_filename', 'recording_filename',
    'recording_status_json', 'inspector_state_json', 'toggle_inspector',
  ]) {
    assert.ok(exported.includes(name), `missing engine export ${name}`)
  }

  assert.match(generated, /^\/\/ Generated from blood\/web-main-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)[1]
  const binary = Buffer.from(encoded, 'base64')
  const module = new WebAssembly.Module(binary)
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  const names = new Set(WebAssembly.Module.exports(module).map(entry => entry.name))
  for (const spec of abi.exports) {
    assert.ok(names.has(spec.wasm ?? spec.name), `missing Wasm export ${spec.name}`)
    assert.equal(typeof core[spec.name], 'function', `missing JS export ${spec.name}`)
  }
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
  assert.equal(core.blood, true)
  assert.ok(core.raw && typeof core.raw === 'object')
  t.diagnostic(`web-main-core.wasm ${binary.length} bytes, ${abi.exports.length} exports, ${nativeCount} native tests`)
})

test('query decoding and normalization match URLSearchParams across edge cases', () => {
  assert.equal(core.decode_url_component('hello+world%20%2F%3F'), 'hello world /?')
  assert.equal(core.decode_url_component('caf%C3%A9'), 'café')
  assert.equal(core.decode_url_component('bad%ZZ%2'), 'bad%ZZ%2')
  assert.equal(core.encode_url_component('hello world /+*~'), 'hello+world+%2F%2B*%7E')

  const queries = [
    '', '?', '?app=demo&device=iphone-duo&fold=open', 'app=demo',
    '?a=1&a=2&b=two+words', '?flag&empty=&=blank&&trailing&',
    '?q=%22x%22&path=%2Fv1%2Fusers', '?caf%C3%A9=cr%C3%A8me',
    '?%E0%A4%A=x', '?%E0%A4=x', '?%F0%9F%98=x', '?%C0%AF=x',
    '?a=%7E&b=*&c=!%27%28%29', '?a=1;b=2',
  ]
  for (const query of queries) {
    const params = new URLSearchParams(query)
    assert.equal(core.query_normalize(query), params.toString(), `normalize ${JSON.stringify(query)}`)
    const keys = new Set([...params.keys(), 'missing'])
    for (const key of keys) {
      assert.equal(core.query_has(query, key), params.has(key), `has ${key} in ${query}`)
      assert.equal(core.query_param(query, key), params.get(key) ?? '', `param ${key} in ${query}`)
    }
    assert.deepEqual(parse(core.query_entries_json, query), [...params.entries()], `entries ${query}`)
  }

  assert.deepEqual(parse(core.query_json, '?a=1&b=two+words&a=3&flag'), {
    a: '1', b: 'two words', flag: '',
  })
  assert.equal(core.query_json(''), '{}')
})

test('keyboard shortcut routing mirrors shell escape layers and modal guards', () => {
  assert.equal(core.is_editing_tag('INPUT', false), true)
  assert.equal(core.is_editing_tag('textarea', false), true)
  assert.equal(core.is_editing_tag('select', false), true)
  assert.equal(core.is_editing_tag('DIV', true), true)
  assert.equal(core.is_editing_tag('DIV', false), false)

  assert.equal(core.shortcut_action('Escape', 'Escape', 'keydown', false, false, false, false, false), 'escape')
  assert.equal(core.shortcut_action('?', 'Slash', 'keydown', false, false, false, false, true), 'help')
  assert.equal(core.shortcut_action('I', 'KeyI', 'keydown', false, false, true, false, true), 'toggle_inspector')
  assert.equal(core.shortcut_action('k', 'KeyK', 'keydown', false, true, false, false, true), 'toggle_keyboard')
  assert.equal(core.shortcut_action('z', 'KeyZ', 'keydown', false, true, false, false, true), 'shake')
  assert.equal(core.shortcut_action('s', 'KeyS', 'keydown', false, true, false, false, false), 'screenshot')
  assert.equal(core.shortcut_action('s', 'KeyS', 'keyup', false, true, false, false, false), 'pass')
  assert.equal(core.shortcut_action('s', 'KeyS', 'keydown', true, true, false, false, false), 'pass')

  const route = (key, code, flags = {}) => core.keyboard_route(
    key, code, flags.type ?? 'keydown',
    flags.composing ?? false, flags.ctrl ?? false, flags.meta ?? false,
    flags.alt ?? false, flags.shift ?? false,
    flags.editing ?? false, flags.otherDialog ?? false, flags.anyDialog ?? false,
    flags.hostForm ?? false, flags.picker ?? false, flags.shotMenu ?? false,
    flags.island ?? false, flags.help ?? false,
  )

  assert.equal(route('Escape', 'Escape', { picker: true, shotMenu: true, island: true, help: true }), 'cancel_picker')
  assert.equal(route('Escape', 'Escape', { shotMenu: true, island: true, help: true }), 'close_shot_menu')
  assert.equal(route('Escape', 'Escape', { island: true, help: true }), 'collapse_island')
  assert.equal(route('Escape', 'Escape', { help: true }), 'close_help')
  assert.equal(route('Escape', 'Escape'), 'pass')

  assert.equal(route('?', 'Slash', { shift: true }), 'toggle_help')
  assert.equal(route('?', 'Slash', { shift: true, editing: true }), 'pass')
  assert.equal(route('?', 'Slash', { shift: true, otherDialog: true, help: true }), 'close_help')
  assert.equal(route('?', 'Slash', { shift: true, otherDialog: true, help: false }), 'pass')

  assert.equal(route('I', 'KeyI', { ctrl: true, shift: true }), 'toggle_inspector')
  assert.equal(route('k', 'KeyK', { meta: true, shift: true }), 'toggle_keyboard')
  assert.equal(route('z', 'KeyZ', { ctrl: true, shift: true }), 'shake')
  assert.equal(route('z', 'KeyZ', { ctrl: true, shift: true, hostForm: true }), 'pass')
  assert.equal(route('s', 'KeyS', { ctrl: true }), 'screenshot')
  assert.equal(route('s', 'KeyS', { ctrl: true, anyDialog: true }), 'pass')
  assert.equal(route('s', 'KeyS', { ctrl: true, alt: true }), 'pass')
  assert.equal(route('s', 'KeyS', { ctrl: true, type: 'keyup' }), 'pass')
})

test('dropped-file and archive classification covers install formats and MIME hints', () => {
  assert.equal(core.file_extension('Game.IPA'), 'ipa')
  assert.equal(core.file_extension('archive.tar.gz'), 'gz')
  assert.equal(core.file_extension('C:\\fakepath\\App.APK'), 'apk')
  assert.equal(core.file_extension('.hidden'), '')
  assert.equal(core.file_extension('no-suffix.'), '')

  assert.equal(core.classify_archive('app.ipa', ''), 'ipa')
  assert.equal(core.classify_archive('APP.IPA', 'application/octet-stream'), 'ipa')
  assert.equal(core.classify_archive('game.apk', ''), 'apk')
  assert.equal(core.classify_archive('download', 'application/vnd.android.package-archive'), 'apk')
  assert.equal(core.classify_archive('app.app.zip', ''), 'app_zip')
  assert.equal(core.classify_archive('app-iOS-unsigned.zip', ''), 'ios_unsigned')
  assert.equal(core.classify_archive('bundle.zip', ''), 'zip')
  assert.equal(core.classify_archive('bundle.bin', 'application/zip'), 'zip')
  assert.equal(core.classify_dropped_file('notes.txt', 'text/plain'), 'unsupported')

  for (const kind of ['ipa', 'apk', 'app_zip', 'ios_unsigned', 'zip']) {
    assert.equal(core.drop_supported(kind), true, kind)
  }
  assert.equal(core.drop_supported('unsupported'), false)
  assert.equal(core.drop_supported(''), false)

  assert.equal(core.archive_label('ipa'), 'iOS IPA')
  assert.equal(core.archive_label('apk'), 'Android APK')
  assert.equal(core.archive_label('app_zip'), 'iOS app ZIP')
  assert.equal(core.archive_label('ios_unsigned'), 'iOS unsigned ZIP')
  assert.equal(core.archive_label('zip'), 'ZIP archive')
  assert.equal(core.archive_label('nope'), 'Unsupported file')
  assert.match(core.drop_unsupported_notice(), /\.apk/)
  assert.match(core.drop_unsupported_notice(), /\.ipa/)
})

test('capture names, screenshot/recording filenames and status chrome are formatted by the engine', () => {
  assert.equal(core.capture_base_name('demo', 'iphone-15', 1730000000000), 'demo-iphone-15-1730000000000')
  assert.equal(core.capture_name('home', 'iphone-se-3', 42), 'home-iphone-se-3-42')
  assert.equal(core.capture_base_name(' My App/1 ', 'iPhone 15 Pro!', 7), 'My-App-1-iPhone-15-Pro-7')

  assert.equal(core.screenshot_filename('demo-iphone-15-1', false), 'demo-iphone-15-1.png')
  assert.equal(core.screenshot_filename('demo-iphone-15-1', true), 'demo-iphone-15-1-framed.png')
  assert.equal(core.screenshot_filename('shot.PNG', false), 'shot.png')
  assert.equal(core.strip_filename('clip'), 'clip-strip.png')
  assert.equal(core.strip_filename('clip.png'), 'clip-strip.png')

  assert.equal(core.recording_extension('video/webm;codecs=vp8'), '.webm')
  assert.equal(core.recording_extension('Video/MP4;codecs=avc1'), '.mp4')
  assert.equal(core.recording_extension('application/octet-stream'), '')
  assert.equal(core.recording_filename('clip', 'video/webm;codecs=vp8'), 'clip.webm')
  assert.equal(core.recording_filename('clip.webm', 'video/webm'), 'clip.webm')
  assert.equal(core.recording_filename('clip.WEBM', 'video/webm'), 'clip.WEBM')
  assert.equal(core.recording_filename('clip', 'video/mp4'), 'clip.mp4')
  assert.equal(core.recording_filename('capture', ''), 'capture')

  assert.equal(core.format_clock(0), '0:00')
  assert.equal(core.format_clock(65000), '1:05')
  assert.equal(core.format_clock(3600000), '60:00')
  assert.equal(core.format_island_duration(125000), '2:05')

  assert.deepEqual(parse(core.recording_status_json, true, false, 65000, 12), {
    recording: true,
    paused: false,
    badge: '1:05',
    label: 'Pause recording',
    symbol: '❚❚',
    state: 'recording',
    title: 'Recording Screen',
    subtitle: 'Tap Stop to finish recording',
    framesLabel: '12 frames',
  })
  assert.deepEqual(parse(core.recording_status_json, true, true, 5000, 1), {
    recording: true,
    paused: true,
    badge: '0:05',
    label: 'Resume recording',
    symbol: '▶',
    state: 'paused',
    title: 'Recording Paused',
    subtitle: 'Paused · 1 frames',
    framesLabel: '1 frame',
  })
  assert.equal(parse(core.recording_status_json, false, false, 0, 0).recording, false)
})

test('inspector tab and drawer state transitions drive panels, toggles and timers', () => {
  assert.equal(core.inspector_tab_valid('console'), true)
  assert.equal(core.inspector_tab_valid('LAYOUT'), true)
  assert.equal(core.inspector_tab_valid('bogus'), false)
  assert.equal(core.normalize_inspector_tab('NETWORK'), 'network')
  assert.equal(core.normalize_inspector_tab('bogus'), 'console')
  assert.equal(core.next_inspector_tab('console'), 'network')
  assert.equal(core.next_inspector_tab('network'), 'layout')
  assert.equal(core.next_inspector_tab('layout'), 'performance')
  assert.equal(core.next_inspector_tab('performance'), 'console')
  assert.equal(core.next_inspector_tab('bogus'), 'network')

  assert.equal(core.inspector_tab_selected('network', 'network'), true)
  assert.equal(core.inspector_tab_selected('NETWORK', 'network'), true)
  assert.equal(core.inspector_tab_selected('network', 'console'), false)
  assert.equal(core.inspector_tab_selected('bogus', 'console'), false)
  assert.equal(core.inspector_panel_hidden('network', 'network'), false)
  assert.equal(core.inspector_panel_hidden('network', 'console'), true)

  assert.equal(core.toggle_inspector(false), true)
  assert.equal(core.toggle_inspector(true), false)
  assert.equal(core.drawer_toggle(false), true)
  assert.equal(core.drawer_toggle(true), false)

  assert.equal(core.inspector_needs_layout_poll(false, 'network', false, false), false)
  assert.equal(core.inspector_needs_layout_poll(true, 'layout', false, false), true)
  assert.equal(core.inspector_needs_layout_poll(false, 'console', true, false), true)
  assert.equal(core.inspector_needs_layout_poll(false, 'console', false, true), true)
  assert.equal(core.inspector_needs_perf_poll(true, 'performance'), true)
  assert.equal(core.inspector_needs_perf_poll(false, 'performance'), false)
  assert.equal(core.inspector_needs_perf_poll(true, 'layout'), false)

  assert.deepEqual(parse(core.inspector_state_json, true, 'network', true, false, false), {
    open: true,
    tab: 'network',
    panels: { console: false, network: true, layout: false, performance: false },
    safeArea: true,
    showBounds: false,
    picker: false,
    layoutPoll: false,
    performancePoll: false,
    toggleLabel: 'Hide inspector',
  })
  assert.deepEqual(parse(core.inspector_state_json, true, 'layout', false, false, true).panels, {
    console: false, network: false, layout: true, performance: false,
  })
  assert.equal(parse(core.inspector_state_json, true, 'performance', false, true, false).performancePoll, true)
  assert.equal(parse(core.inspector_state_json, false, 'bogus', false, false, false).tab, 'console')
})

test('web/main.ts wires query, keyboard, drop, capture and inspector flows through the engine', () => {
  assert.match(main, /import makeWebMainCore from '\.\.\/runtime\/wasm\/web-main-core\.mjs'/)
  assert.match(main, /const core = makeWebMainCore\(\{\}\)/)
  for (const name of [
    'query_normalize', 'query_has', 'keyboard_route', 'is_editing_tag',
    'classify_dropped_file', 'drop_supported', 'drop_unsupported_notice',
    'capture_base_name', 'recording_status_json', 'toggle_inspector',
    'drawer_toggle', 'normalize_inspector_tab', 'inspector_tab_selected',
    'inspector_panel_hidden', 'inspector_needs_layout_poll', 'inspector_needs_perf_poll',
  ]) {
    assert.match(main, new RegExp(`core\\.${name}\\(`), `main.ts should call core.${name}`)
  }
  assert.doesNotMatch(main, /function formatIslandDuration/)
  assert.doesNotMatch(main, /shellView\.read\('shell_capture_name'/)
  assert.doesNotMatch(main, /params\.has\('device'\)/)
  assert.match(main, /core\.classify_dropped_file\(file\.name \|\| '', file\.type \|\| ''\)/)
  assert.match(main, /core\.recording_status_json\(/)
})
