import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeWebServicesCore from '../runtime/wasm/web-services-core.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const core = makeWebServicesCore({})
const source = readFileSync(resolve(root, 'blood/web-services-core/src/lib.blood'), 'utf8')
const tests = readFileSync(resolve(root, 'blood/web-services-core/src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(root, 'blood/web-services-core/package.blood'), 'utf8')
const abi = JSON.parse(readFileSync(resolve(root, 'blood/web-services-core/abi.json'), 'utf8'))
const generatedPath = resolve(root, 'runtime/wasm/web-services-core.mjs')
const generated = readFileSync(generatedPath, 'utf8')
const servicesSource = readFileSync(resolve(root, 'web/services.ts'), 'utf8')
const controlSource = readFileSync(resolve(root, 'web/control.ts'), 'utf8')

test('web-services-core is a zero-import, zero-unsafe, --opt s pure Blood Wasm package', () => {
  assert.ok(existsSync(generatedPath))
  assert.equal(abi.name, 'web-services-core')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.ws.kind, 'bytes')
  assert.ok(abi.exports.length >= 50)
  assert.ok(!/std\.Unsafe/.test(source + '\n' + tests), 'package must stay zero-unsafe')
  assert.ok(!/\bextern\b/.test(source + '\n' + tests), 'package must declare no host imports or externs')
  assert.ok(!/\blet\s+mut\b/.test(source + '\n' + tests), 'Blood 0.0.22 has no let mut')
  assert.ok(!/\bstatic\b/.test(source + '\n' + tests), 'package must not use static globals')
  assert.ok(!/ld_flags/.test(manifest), 'package must not contain wasm-only ld_flags')
  assert.match(tests, /test "/)
  assert.match(generated, /^\/\/ Generated from blood\/web-services-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module should embed base64 Wasm')
  const binary = Buffer.from(encoded[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  assert.ok(binary.length > 0 && binary.length < 1024 * 1024)
  assert.equal(core.blood, true)
  assert.ok(core.bytes instanceof Uint8Array)
  assert.equal(core.bytes.length, 65536)
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing export ${spec.name}`)
  }
})

test('services and control wire the Blood engine for validation, formatting, scaling and responses', () => {
  assert.match(servicesSource, /import makeWebServicesCore from '\.\.\/runtime\/wasm\/web-services-core\.mjs'/)
  for (const call of [
    'locale_candidate', 'timezone_candidate', 'network_profile', 'appearance_mode',
    'location_route', 'effective_appearance', 'sensor_value', 'network_status_value',
    'network_error_value', 'network_method', 'sanitize_origin', 'sanitize_path',
    'network_ok', 'round_nonneg', 'log_kind', 'log_limit', 'log_cursor',
    'scaled_integer', 'haversine_meters', 'bearing_degrees',
  ]) assert.match(servicesSource, new RegExp('webCore\\.' + call + '\\('), 'services should call ' + call)

  assert.match(controlSource, /import makeWebServicesCore from '\.\.\/runtime\/wasm\/web-services-core\.mjs'/)
  for (const call of [
    'command_name', 'round_places', 'screen_dimension', 'screen_scale',
    'control_label_matches', 'text_contains', 'viewport_header', 'control_line',
    'haversine_meters', 'bearing_degrees', 'clipboard_action', 'record_action',
    'biometric_mode', 'biometric_matched', 'pinch_scale', 'pinch_duration',
    'pinch_rotation', 'pinch_response', 'log_kind', 'log_limit', 'log_cursor',
    'valid_key_code', 'key_duration', 'coordinate_units_code', 'valid_coordinate_units',
    'scale_coordinate', 'mock_action', 'mock_match_mode', 'mock_rule_status',
    'mock_rule_delay', 'assert_timeout_error', 'location_stop_idle',
    'location_stop_response', 'location_start_response',
  ]) assert.match(controlSource, new RegExp('webCore\\.' + call + '\\('), 'control should call ' + call)
})

test('service candidates, HUD labels, permissions, notifications and formatting', () => {
  assert.equal(core.locale_candidate('  en-US  '), 'en-US')
  assert.equal(core.locale_candidate('x'), '')
  assert.equal(core.timezone_candidate(' Asia/Tokyo '), 'Asia/Tokyo')
  assert.equal(core.timezone_candidate(' SyStEm '), 'system')
  assert.equal(core.timezone_candidate('   '), '')

  for (const profile of ['normal', 'lte', '3g', 'edge', 'lossy', 'offline']) {
    assert.equal(core.network_profile(profile), profile)
  }
  assert.equal(core.network_profile('5g'), '')
  assert.equal(core.network_profile_label('3g'), '3G')
  assert.equal(core.network_profile_label('other'), '')
  assert.equal(core.appearance_mode('dark'), 'dark')
  assert.equal(core.appearance_mode('auto'), '')
  assert.equal(core.effective_appearance('system', true), 'system')
  assert.equal(core.effective_appearance('', true), 'dark')
  assert.equal(core.effective_appearance('bogus', false), 'light')
  assert.equal(core.location_route('walk-sf'), 'walk-sf')
  assert.equal(core.location_route('off'), 'off')
  assert.equal(core.location_route('walk'), '')

  assert.equal(core.permission_code('notifications'), 1)
  assert.equal(core.permission_code('location'), 2)
  assert.equal(core.permission_code('camera'), 3)
  assert.equal(core.permission_code('microphone'), 4)
  assert.equal(core.permission_code('contacts'), 5)
  assert.equal(core.permission_code('photos'), 0)
  assert.equal(core.permission_name(2), 'location')
  assert.equal(core.permission_label('notifications'), 'Notifications')
  assert.equal(core.permission_label('camera'), 'Camera')
  assert.equal(core.decision_code('granted'), 1)
  assert.equal(core.decision_code('denied'), 2)
  assert.equal(core.decision_code('ask'), 0)
  assert.equal(core.decision_name(1), 'granted')
  assert.equal(core.decision_name(0), 'ask')
  assert.equal(core.notification_protocol(true, true), 'apns')
  assert.equal(core.notification_protocol(false, true), 'fcm')
  assert.equal(core.notification_protocol(false, false), 'local')
  assert.equal(core.notification_title('  Hello  ', 'Maps'), 'Hello')
  assert.equal(core.notification_title(' ', ' Maps '), 'Maps')
  assert.equal(core.notification_title('', ''), 'Notification')
  assert.equal(core.badge_text(-1), '')
  assert.equal(core.badge_text(42), '42')
  assert.equal(core.badge_text(10000), '9999')
  assert.equal(core.permission_hud('location', 'granted'), 'Location: granted')
  assert.equal(core.permission_hud('camera', 'denied'), 'Camera: denied')
  assert.equal(core.permission_hud('nope', 'granted'), '')

  assert.equal(core.round_value(41.1234), 41.12)
  assert.equal(core.round_places(-0.5, 0), 0)
  assert.equal(core.clamp_f64(120, -90, 90), 90)
  assert.equal(core.clamp_f64(NaN, 0, 1), 0)
  assert.equal(core.sensor_value(2.12345, 0, 1, 0.5), 1)
  assert.equal(core.sensor_value(NaN, 0, 1, 0.5), 0.5)
  assert.equal(core.scaled_integer(37.3346, 10000000), 373346000)
  assert.equal(core.scaled_integer(-122.009, 10000000), -1220090000)
  assert.equal(core.format_coordinate(37.3346123, 4), '37.3346')
  assert.equal(core.format_location(37.3346, -122.009), '37.3346, -122.009')
  assert.equal(core.format_location(NaN, 1.5), '?, 1.5')
})

test('location math matches JS reference for routes and coordinates', () => {
  const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} !~ ${b}`)
  near(core.haversine_meters(37.3346, -122.009, 37.3346, -122.009), 0)
  const d = core.haversine_meters(37.7955, -122.3937, 37.8014, -122.4017)
  assert.ok(d > 800 && d < 1100)
  const b = core.bearing_degrees(37.7955, -122.3937, 37.8014, -122.4017)
  assert.ok(b > 300 && b < 340)
  near(core.bearing_degrees(0, 0, 0, 1), 90, 0.001)
  near(core.bearing_degrees(1, 0, 0, 0), 180, 0.001)
})

test('control command normalization, network log sanitization and limits', () => {
  assert.equal(core.command_name('  Open-URL  '), 'open_url')
  assert.equal(core.command_name('PICKER_RESPOND'), 'picker_respond')
  assert.equal(core.clipboard_action(' SET '), 'set')
  assert.equal(core.clipboard_action('copy'), 'get')
  assert.equal(core.record_action('Start'), 'start')
  assert.equal(core.record_action('bogus'), 'status')
  assert.equal(core.mock_action('register'), 'register')
  assert.equal(core.mock_action('replace'), 'replace')
  assert.equal(core.mock_action('whatever'), 'list')
  assert.equal(core.mock_match_mode('regex', false), 'regex')
  assert.equal(core.mock_match_mode('substring', true), 'regex')
  assert.equal(core.mock_match_mode('substring', false), 'substring')
  assert.equal(core.mock_rule_status(false, 404), 200)
  assert.equal(core.mock_rule_status(true, 404), 404)
  assert.equal(core.mock_rule_delay(false, 50), 0)
  assert.equal(core.mock_rule_delay(true, 50), 50)
  assert.equal(core.mock_rule_delay(true, -5), 0)

  assert.equal(core.log_kind('events'), 'events')
  assert.equal(core.log_kind(' NETWORK '), 'network')
  assert.equal(core.log_kind('other'), 'all')
  assert.equal(core.log_limit(0, true), 50)
  assert.equal(core.log_limit(500, true), 200)
  assert.equal(core.log_limit(-9, true), 1)
  assert.equal(core.log_limit(99.8, true), 99)
  assert.equal(core.log_limit(10, false), 50)
  assert.equal(core.log_cursor(-1, true), 0)
  assert.equal(core.log_cursor(12.9, true), 12)
  assert.equal(core.log_cursor(12, false), 0)

  assert.equal(core.valid_network_status(204, true), true)
  assert.equal(core.valid_network_status(99, true), false)
  assert.equal(core.valid_network_status(200.5, true), false)
  assert.equal(core.valid_network_status(200, false), false)
  assert.equal(core.valid_network_error(-1009, true), true)
  assert.equal(core.valid_network_error(0, false), false)
  assert.equal(core.network_status_value(200, true), 200)
  assert.equal(core.network_status_value(42, true), -1)
  assert.equal(core.network_error_value(-1009.9, true), -1009)
  assert.equal(core.network_ok(false, 200), true)
  assert.equal(core.network_ok(false, 399), true)
  assert.equal(core.network_ok(true, 200), false)
  assert.equal(core.network_ok(false, 500), false)
  assert.equal(core.network_ok(false, -1), false)

  assert.equal(core.network_method('get', true), 'GET')
  assert.equal(core.network_method('', true), 'GET')
  assert.equal(core.network_method('post', false), 'GET')
  assert.equal(core.network_method('propfindmyprettylongmethod', true), 'PROPFINDMYPRETTY')
  assert.equal(core.sanitize_origin('https://user:pass@example.com:8443/a?x=1#f'), 'https://example.com:8443/a')
  assert.equal(core.sanitize_origin('https://example.com/a#top'), 'https://example.com/a')
  assert.equal(core.sanitize_path('/v1/items?token=1#frag'), '/v1/items')
  assert.equal(core.round_nonneg(12.6, true), 13)
  assert.equal(core.round_nonneg(-3, true), 0)
  assert.equal(core.round_nonneg(4, false), 0)

  assert.equal(core.biometric_mode(true, true, true), 1)
  assert.equal(core.biometric_mode(false, true, false), 2)
  assert.equal(core.biometric_mode(false, false, true), 2)
  assert.equal(core.biometric_mode(false, false, false), 0)
  assert.equal(core.biometric_matched(false, true), true)
  assert.equal(core.biometric_matched(true, true), false)
})

test('coordinate scaling, key/gesture validation, inspection labels and response builders', () => {
  const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} !~ ${b}`)
  assert.equal(core.coordinate_units_code('normalized'), 0)
  assert.equal(core.coordinate_units_code('POINTS'), 1)
  assert.equal(core.coordinate_units_code('px'), 2)
  assert.equal(core.valid_coordinate_units('px'), true)
  assert.equal(core.valid_coordinate_units(' Normalized '), true)
  assert.equal(core.valid_coordinate_units('dp'), false)
  near(core.scale_coordinate(0.5, 390, 1170, 1), 1.5)
  near(core.scale_coordinate(0.5, 0, 100, 1), 0.5)
  near(core.scale_coordinate(0.25, 390, 780, 0), 195)
  near(core.screen_dimension(390, 844, true), 390)
  near(core.screen_dimension(0, 844, false), 844)
  near(core.screen_scale(3, true), 3)
  near(core.screen_scale(0, true), 1)
  near(core.screen_scale(2, false), 1)
  assert.equal(core.pinch_scale(2.5, true), 2.5)
  assert.equal(core.pinch_scale(20, true), 10)
  assert.equal(core.pinch_scale(0.01, true), 0.1)
  assert.equal(core.pinch_scale(2, false), 1)
  assert.equal(core.pinch_duration(500, true), 500)
  assert.equal(core.pinch_duration(20000, true), 10000)
  assert.equal(core.pinch_duration(0, false), 320)
  assert.equal(core.pinch_rotation(-45, true), -45)
  assert.equal(core.pinch_rotation(999, true), 360)
  assert.equal(core.pinch_rotation(0, false), 0)

  assert.equal(core.valid_key_code('Enter'), true)
  assert.equal(core.valid_key_code('ArrowLeft'), true)
  assert.equal(core.valid_key_code('KeyA'), true)
  assert.equal(core.valid_key_code('Keya'), false)
  assert.equal(core.valid_key_code('Digit9'), true)
  assert.equal(core.valid_key_code('Digit10'), false)
  assert.equal(core.valid_key_code('UnknownHardwareKey'), false)
  assert.equal(core.key_duration(55, true), 55)
  assert.equal(core.key_duration(20000, true), 10000)
  assert.equal(core.key_duration(0, false), 55)
  assert.equal(core.valid_gesture_action('down'), true)
  assert.equal(core.valid_gesture_action('press'), false)
  assert.equal(core.valid_touch_finger(1), true)
  assert.equal(core.valid_touch_finger(2), true)
  assert.equal(core.valid_touch_finger(3), false)
  assert.equal(core.duration_ms(65, true, 65), 65)
  assert.equal(core.duration_ms(20000, true, 65), 10000)
  assert.equal(core.duration_ms(0, false, 330), 330)

  assert.equal(core.control_label_matches('Open', 'Open'), true)
  assert.equal(core.control_label_matches('Cancel\nOpen', 'Open'), true)
  assert.equal(core.control_label_matches('Open settings', 'Open'), false)
  assert.equal(core.control_label_matches('a\n', ''), true)
  assert.equal(core.text_contains('hello world', 'world'), true)
  assert.equal(core.text_contains('hello', ''), false)

  assert.deepEqual(JSON.parse(core.pinch_response(1.23456, 45, 100.4, 50.6, 'direct')), {
    ok: true, scale: 1.235, rotation: 45, center: { x: 100, y: 51 }, units: 'px', mode: 'direct',
  })
  assert.equal(core.location_stop_idle(),
    '{"ok":true,"action":"stop","stopped":false,"active":false,"route":null,"position":null}')
  assert.deepEqual(JSON.parse(core.location_stop_response('walk-sf', 'preset', 1.5, 1234.6, 37.7955, -122.3937, 1.4, 112.34)), {
    ok: true, action: 'stop', stopped: true, active: false, route: 'walk-sf', source: 'preset',
    speed: 1.5, elapsedMs: 1235,
    position: { latitude: 37.7955, longitude: -122.3937, speed: 1.4, bearing: 112.34 },
  })
  assert.deepEqual(JSON.parse(core.location_start_response(
    'walk-sf', 'preset', 1.5, 1.4, 2.1, 5, true, 1234.567, 58788.6,
    37.7955, -122.3937, 2.1, 112.34)), {
    ok: true, action: 'start', active: true, route: 'walk-sf', source: 'preset',
    speed: 1.5, baseSpeedMps: 1.4, speedMps: 2.1, points: 5, loop: true,
    totalMeters: 1234.57, durationMs: 58789, intervalMs: 100,
    position: { latitude: 37.7955, longitude: -122.3937, speed: 2.1, bearing: 112.34 },
  })
  assert.equal(core.assert_timeout_error(15000), 'Assertion timed out after 15000ms.')
  assert.equal(core.viewport_header(390, 844), 'viewport 390x844')
  assert.equal(core.viewport_header(0, 844.5), 'viewport ?x844.5')
  assert.equal(core.control_line(0, 'button', 'Open', 10.125, 20, 100, 44, ''),
    '  button "Open" [x=10.13, y=20, w=100, h=44]')
  assert.equal(core.control_line(1, '', '   ', 0, 0, 0, 0, 'zero-size, clipped'),
    '    control "(unlabeled)" ! zero-size, clipped')
  assert.equal(core.control_line(0, 'label', 'Name', 0, 0, 0, 0, ''), '  label "Name"')
})
