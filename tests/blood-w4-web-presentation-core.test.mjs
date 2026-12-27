import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makePresentationCore from '../runtime/wasm/web-presentation-core.mjs'
import { byId, deviceRules, metrics, profileIndex } from '../runtime/devices.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const core = makePresentationCore({})
const source = readFileSync(resolve(root, 'blood/web-presentation-core/src/lib.blood'), 'utf8')
const tests = readFileSync(resolve(root, 'blood/web-presentation-core/src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(root, 'blood/web-presentation-core/package.blood'), 'utf8')
const abi = JSON.parse(readFileSync(resolve(root, 'blood/web-presentation-core/abi.json'), 'utf8'))
const generatedPath = resolve(root, 'runtime/wasm/web-presentation-core.mjs')
const generated = readFileSync(generatedPath, 'utf8')
const presentationSource = readFileSync(resolve(root, 'web/presentation.ts'), 'utf8')
const packagesSource = readFileSync(resolve(root, 'web/packages.ts'), 'utf8')

test('web-presentation-core is a pure zero-unsafe, zero-import, --opt s Blood Wasm package', () => {
  assert.ok(existsSync(generatedPath))
  assert.equal(abi.name, 'web-presentation-core')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.imports.length, 0)
  assert.ok(source.length > 0)
  assert.ok(!/std\.Unsafe|\bUnsafe\b/.test(source + '\n' + tests), 'package must stay zero-unsafe')
  assert.ok(!/\bextern\b/.test(source + '\n' + tests), 'package must declare no host services')
  assert.ok(!/^\s*static\b/m.test(source + '\n' + tests), 'package must not use static globals')
  assert.ok(!/\blet\s+mut\b/.test(source + '\n' + tests), 'Blood 0.0.22 has no let mut')
  assert.ok(!/ld_flags/.test(manifest), 'package must not contain wasm-only ld_flags')
  assert.match(manifest, /name:\s*"web-presentation-core"/)
  assert.match(generated, /^\/\/ Generated from blood\/web-presentation-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module should embed base64 Wasm')
  const binary = Buffer.from(encoded[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  assert.ok(binary.length > 0 && binary.length < 128 * 1024, `Wasm size ${binary.length}`)
  assert.equal(core.blood, true)
  assert.equal(core.raw.memory instanceof WebAssembly.Memory, true)
  assert.ok(abi.exports.length >= 60)
  for (const spec of abi.exports) assert.equal(typeof core[spec.name], 'function', `missing export ${spec.name}`)
  assert.match(tests, /^test "/m)
  assert.ok((tests.match(/^test "/gm) ?? []).length >= 6)
})

test('presentation layout, zoom and frame geometry match the browser shell rules', () => {
  assert.equal(core.frame_border(true, false, true), 13)
  assert.equal(core.frame_border(true, true, true), 25)
  assert.equal(core.frame_padding(25, true, true, true), 86)
  assert.equal(core.zoom_percent(761111), 76)
  assert.equal(core.zoom_label(761111, true), '76%')
  assert.equal(core.zoom_label(761111, false), 'Fit')
  assert.equal(core.zoom_title(761111), 'Fit to window · 76% (0)')
  assert.equal(core.step_zoom(761111, 1), 900000)
  assert.equal(core.step_zoom(900000, -1), 800000)
  assert.equal(core.step_zoom(0, 1), 150000)
  assert.equal(core.step_zoom(3000000, 1), 3000000)
  assert.equal(core.step_zoom(500000, 0), 0)
  assert.equal(core.safe_area_inset(62, 0, 34, 0), '62px 0px 34px 0px')
  assert.equal(core.surface_class('ios'), 'native-ios')
  assert.equal(core.surface_class('android'), '')
  assert.equal(
    core.frame_class_name('island', true, false, true, false, 'ios', false, true, true),
    'island landscape rotated native-ios system-active guides',
  )
  assert.equal(core.center_offset(1200, 400), 400)

  // The pure window geometry must agree with the device engine for every
  // catalog device, fold state and rotation.
  for (const device of [byId.get('iphone-18-pro'), byId.get('galaxy-z-fold7'), byId.get('ipad-pro-13-m5')]) {
    for (const open of device.inner ? [false, true] : [false]) for (const turn of [false, true]) {
      deviceRules.boot_profile(profileIndex(device), open ? 'open' : '', '', '', '')
      const display = metrics(device, open, turn)
      const compact = false
      const home = device.shell === 'home'
      const tablet = !!display.pad
      const apple = device.os === 'ios'
      const viewportWidth = 947, viewportHeight = 733
      deviceRules.place_window(viewportWidth, viewportHeight, display.width, display.height,
        display.radius, compact, tablet, apple, home)
      const raw = core.window_geometry(viewportWidth, viewportHeight, display.width, display.height,
        display.radius, true, compact, tablet, apple, home, 0)
      const [border, padX, padY, caseWidth, caseHeight, radius, fitted, originX, originY, scale] =
        raw.split('\x00').map(Number)
      assert.equal(border, deviceRules.border())
      assert.equal(padX, deviceRules.inset_x())
      assert.equal(padY, deviceRules.inset_y())
      assert.equal(caseWidth, deviceRules.case_width())
      assert.equal(caseHeight, deviceRules.case_height())
      assert.equal(radius, deviceRules.radius())
      assert.equal(originX, deviceRules.origin_x())
      assert.equal(originY, deviceRules.origin_y())
      assert.equal(scale, deviceRules.window_scale())
      assert.ok(fitted >= 100000 && fitted <= 1800000)
    }
  }
})

test('backdrop and framed screenshot geometry helpers are pure and deterministic', () => {
  assert.equal(core.wallpaper_scale_x(420), 1)
  assert.equal(core.wallpaper_scale_y(900), 1)
  assert.equal(core.backdrop_start(1, 10, 5, 0), 15)
  assert.equal(core.backdrop_extent(1, 10, 5, 20, 100, 0), 20)
  assert.equal(core.backdrop_sample(1, 10, 5, 20, 100, 2), 12)
  assert.equal(core.backdrop_origin(1, 10, 5, 20, 100, 2), 3)
  assert.equal(core.backdrop_length(1, 10, 5, 20, 100, 2), 24)
  assert.equal(core.backdrop_valid(1, 10, 5, 20, 100, 0), true)
  assert.equal(core.backdrop_valid(1, 200, 0, 10, 100, 0), false)
  assert.equal(core.backdrop_axis(1, 10, 5, 20, 100, 0), '15\x00' + '20\x00' + '10\x00' + '5\x00' + '20\x00' + '1')
  assert.equal(
    core.backdrop_region(1, 0, 0, 10, 100, 1, 0, 0, 20, 100, 0),
    '1\x00' + '0\x00' + '10\x00' + '5\x00' + '0\x00' + '10\x00' + '1\x00' + '0\x00' + '20\x00' + '10\x00' + '0\x00' + '20\x00' + '1',
  )
  assert.equal(core.backdrop_region(1, 200, 0, 10, 100, 1, 0, 0, 20, 100, 0), '0')

  assert.equal(core.framed_scale(1179, 393), 3)
  assert.equal(core.framed_scale(1, 1000), 0.5)
  assert.equal(core.framed_scale(10000, 1000), 4)
  assert.equal(core.framed_bezel(3, false), 39)
  assert.equal(core.framed_bezel(3, true), 54)
  assert.equal(core.framed_padding_x(3), 102)
  assert.equal(core.framed_padding_y(3), 114)
  assert.equal(core.framed_home_top(3, true, false), 90)
  assert.equal(core.framed_home_left(3, true, true), 90)
  assert.equal(core.framed_home_right(3, true, true), 138)
  assert.equal(
    core.framed_geometry(1179, 2556, 393, 55, false, false, false),
    '39\x00' + '0\x00' + '0\x00' + '0\x00' + '0\x00' + '102\x00' + '114\x00' + '1257\x00' + '2634\x00' +
    '1461\x00' + '2862\x00' + '102\x00' + '114\x00' + '141\x00' + '153\x00' + '165\x00' + '204\x00' + '5\x00' + '12',
  )
})

test('package metadata normalization, validation, filtering and sorting', () => {
  assert.equal(core.normalize_id('  APK-AbC-1  '), 'apk-abc-1')
  assert.equal(core.normalize_title('  Hello  ', 'id'), 'Hello')
  assert.equal(core.normalize_title('   ', ' id-1 '), 'id-1')
  assert.equal(core.normalize_title('', ''), 'This app')
  assert.equal(core.normalize_engine('  apk '), 'APK')
  assert.equal(core.normalize_engine('UNITY'), 'Unity')
  assert.equal(core.normalize_bundle(' com.example.App '), 'com.example.App')
  assert.equal(core.normalize_version('   '), '1.0')
  assert.equal(core.normalize_revision(' ABCDEF '), 'abcdef')
  assert.equal(core.normalize_source(' https://example.com/a '), 'https://example.com/a')
  assert.equal(core.app_icon('', 'apk-1'), '/builds/apk-1/icon.png')
  assert.equal(core.app_icon('/custom.png', 'apk-1'), '/custom.png')
  assert.equal(core.app_icon('', ''), '/mark.svg')
  assert.equal(
    core.normalize_metadata(' APK-1 ', ' Demo ', ' apk ', ' com.example ',
      '  ', ' https://example.com ', ' /icon.png ', ' ABCDEF '),
    'apk-1\x00Demo\x00APK\x00com.example\x001.0\x00https://example.com\x00/icon.png\x00abcdef',
  )

  assert.equal(core.valid_package_id('app-1'), true)
  assert.equal(core.valid_package_id('App'), false)
  assert.equal(core.valid_engine('swift'), true)
  assert.equal(core.valid_engine('Unknown'), false)
  assert.equal(core.valid_bundle('com.example.App_1-beta'), true)
  assert.equal(core.valid_bundle('has space'), false)
  assert.equal(core.valid_version('1.2.3-beta+1'), true)
  assert.equal(core.valid_version(''), false)
  const revision = '0123456789abcdef'.repeat(4)
  assert.equal(core.valid_revision(revision), true)
  assert.equal(core.valid_revision(revision.toUpperCase()), false)
  assert.equal(core.valid_source(''), true)
  assert.equal(core.valid_source('file:///local'), true)
  assert.equal(core.valid_source('ftp://example.com'), false)
  assert.equal(core.valid_metadata('app-1', 'Title', 'Swift', 'com.example.app'), true)
  assert.equal(core.package_valid('app-1', 'Title', 'APK', 'bad bundle'), false)
  assert.equal(core.package_issue('', 'Title', 'APK', 'com.example'), 'Missing package id.')
  assert.equal(core.package_issue('app-1', 'Title', 'Nope', 'com.example'), 'Unknown engine.')
  assert.equal(core.package_issue('app-1', 'Title', 'APK', 'com.example'), '')

  assert.equal(core.package_group('IPA'), 'iOS')
  assert.equal(core.package_group('APK'), 'Android')
  assert.equal(core.package_group('Unity'), 'iOS & Android')
  assert.equal(core.package_group('Other'), '')
  assert.equal(core.package_group_matches('APK', 'Android'), true)
  assert.equal(core.package_group_matches('APK', 'iOS'), false)
  assert.equal(core.package_group_matches('APK', 'All'), true)
  assert.equal(core.package_matches_query('Hello World', 'app-1', 'com.example', 'world'), true)
  assert.equal(core.package_matches_query('Hello World', 'app-1', 'com.example', 'zzz'), false)
  assert.equal(core.package_supports_platform('IPA', 'ios'), true)
  assert.equal(core.package_supports_platform('IPA', 'android'), false)
  assert.equal(core.package_supports_platform('Unity', 'android'), true)
  assert.equal(core.package_visible('APK', 'Hello', 'apk-1', 'com.example', 'Android', 'hello'), true)
  assert.equal(core.package_visible('APK', 'Hello', 'apk-1', 'com.example', 'iOS', 'hello'), false)

  assert.equal(core.compare_ids('a', 'b'), -1)
  assert.equal(core.compare_ids('aa', 'a'), 1)
  assert.equal(core.compare_ids('a', 'a'), 0)
  assert.equal(core.compare_metadata('Alpha', 'b', 'Alpha', 'a'), 1)
  assert.equal(core.compare_metadata('alpha', 'z', 'Beta', 'y'), -1)
  assert.equal(core.sort_lines('zeta\x00alpha\x00beta'), 'alpha\x00beta\x00zeta')
  assert.equal(core.sort_ids('beta\x00\x00alpha\x00beta\x00Alpha'), 'Alpha\x00alpha\x00beta\x00beta')
  assert.equal(core.sort_lines(''), '')

  const id = 'apk-' + 'a'.repeat(32)
  assert.equal(core.same_identity(id, 'com.example', revision, id, 'com.example', revision), true)
  assert.equal(core.same_identity(id, 'com.example', revision, id, 'com.other', revision), false)
  assert.equal(core.same_source(id, 'com.example', revision, '/x.png', id, 'com.example', revision, '/x.png'), true)
  assert.equal(core.same_source(id, 'com.example', revision, '/x.png', id, 'com.example', revision, '/y.png'), false)
  assert.equal(core.is_fallback_icon('', '/mark.svg', 'data:image/png;base64,'), true)
  assert.equal(core.is_fallback_icon('/mark.svg', '/mark.svg', 'data:image/png;base64,'), true)
  assert.equal(core.is_fallback_icon('data:image/png;base64,AAAA', '/mark.svg', 'data:image/png;base64,'), true)
  assert.equal(core.is_fallback_icon('/builds/x/icon.png', '/mark.svg', 'data:image/png;base64,'), false)
})

test('presentation.ts and packages.ts are wired to the generated Blood module', () => {
  assert.match(presentationSource, /from '\.\.\/runtime\/wasm\/web-presentation-core\.mjs'/)
  assert.match(presentationSource, /presentationCore\.window_geometry\(/)
  assert.match(presentationSource, /presentationCore\.center_offset\(/)
  assert.match(presentationSource, /presentationCore\.frame_class_name\(/)
  assert.match(presentationSource, /presentationCore\.step_zoom\(/)
  assert.match(presentationSource, /presentationCore\.safe_area_inset\(/)
  assert.match(presentationSource, /presentationCore\.app_icon\(/)
  assert.doesNotMatch(presentationSource, /call\(browser\.layout,/)

  assert.match(packagesSource, /from '\.\.\/runtime\/wasm\/web-presentation-core\.mjs'/)
  for (const name of ['normalize_id', 'normalize_title', 'normalize_engine', 'normalize_bundle',
    'normalize_version', 'normalize_source', 'normalize_icon', 'normalize_revision',
    'package_valid', 'package_group', 'package_visible', 'package_matches_query',
    'package_group_matches', 'package_supports_platform', 'compare_metadata', 'same_identity',
    'same_source', 'is_fallback_icon']) {
    assert.match(packagesSource, new RegExp('presentationCore\\.' + name + '\\('), `missing ${name} wiring`)
  }
})
