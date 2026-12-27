import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeStudioUiSimulator from '../runtime/wasm/studio-ui-simulator.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = resolve(root, 'blood/studio-ui-simulator')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const generated = readFileSync(resolve(root, 'runtime/wasm/studio-ui-simulator.mjs'), 'utf8')
const simulatorSource = readFileSync(resolve(root, 'studio/ui/simulator.ts'), 'utf8')
const emulatorSource = readFileSync(resolve(root, 'studio/ui/emulator.ts'), 'utf8')
const core = makeStudioUiSimulator({})

function near(actual, expected, epsilon = 1e-9) {
  assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} is not within ${epsilon} of ${expected}`)
}

test('studio-ui-simulator is a pure zero-unsafe zero-import --opt s Blood Wasm package', () => {
  for (const file of ['package.blood', 'abi.json', 'blood-lint.json', 'src/lib.blood', 'src/lib_tests.blood']) {
    assert.ok(existsSync(resolve(pkg, file)), file)
  }
  assert.match(manifest, /name:\s*"studio-ui-simulator"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  const all = source + '\n' + nativeTests
  assert.doesNotMatch(all, /std\.Unsafe|\bUnsafe\b|@unsafe|\bextern\b|\bstatic\b|\blet\s+mut\b/)
  assert.doesNotMatch(source, /\bstd\./)
  assert.doesNotMatch(source, /needs\s*\{/)
  assert.equal(existsSync(resolve(pkg, 'blood-lint.json')), true)

  assert.equal(abi.name, 'studio-ui-simulator')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.scratchBytes, 65536)
  assert.equal(abi.outBytes, 65536)
  const exported = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(exported.length, abi.exports.length)
  assert.equal(new Set(exported).size, exported.length)
  for (const name of exported) {
    assert.ok(abi.exports.some(spec => spec.name === name), `ABI missing ${name}`)
  }
  for (const required of [
    'viewport_scale', 'device_radius', 'device_island', 'device_camera', 'device_bar',
    'biometric_face_id', 'orientation_is_landscape', 'hit_coordinate', 'wheel_factor',
    'scale_point', 'center_point', 'point_valid', 'control_visible', 'bounds_percent',
    'frame_fps', 'hinge_angle_valid', 'fold_angle', 'unit_coordinate',
    'resolution_label', 'status_connecting', 'status_updating', 'status_opening',
    'status_wait_foreground', 'status_fallback', 'sdk_session_name', 'logs_count', 'logs_empty',
    'key_name', 'pointer_duration', 'pointer_is_tap', 'command_frame', 'command_logs',
    'command_start', 'command_install', 'command_tap', 'command_swipe', 'command_key',
    'command_pointer',
  ]) {
    assert.ok(abi.exports.some(exp => exp.name === required), `missing ABI export ${required}`)
  }
  assert.ok((nativeTests.match(/^test "/gm) ?? []).length >= 5)

  assert.match(generated, /^\/\/ Generated from blood\/studio-ui-simulator\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  assert.match(generated, /"scratchBytes":65536/)
  assert.match(generated, /"outBytes":65536/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module should embed base64 Wasm')
  const binary = Buffer.from(encoded[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  assert.ok(binary.length > 0 && binary.length < 128 * 1024)
  assert.equal(core.blood, true)
  assert.equal(core.raw.memory instanceof WebAssembly.Memory, true)
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing export ${spec.name}`)
  }
})

test('Studio simulator and emulator panels delegate pure logic to the Blood engine', () => {
  for (const [name, text] of [['simulator', simulatorSource], ['emulator', emulatorSource]]) {
    assert.match(text, /runtime\/wasm\/studio-ui-simulator\.mjs/, name)
    assert.match(text, /makeStudioUiSimulator\(\{\}\)/, name)
  }
  for (const call of [
    'viewport_scale', 'device_radius', 'device_island', 'device_camera', 'device_bar',
    'biometric_face_id', 'orientation_is_landscape', 'hit_coordinate', 'wheel_factor',
    'scale_point', 'center_point', 'point_valid', 'control_visible', 'bounds_percent',
    'frame_fps', 'hinge_angle_valid', 'fold_angle',
  ]) {
    assert.ok(simulatorSource.includes(`core.${call}(`), `simulator should call ${call}`)
  }
  for (const call of [
    'resolution_label', 'status_connecting', 'status_updating', 'status_opening',
    'status_wait_foreground', 'status_fallback', 'sdk_session_name', 'logs_count', 'logs_empty',
    'command_frame', 'command_logs', 'command_start', 'command_install',
    'command_key', 'command_pointer', 'unit_coordinate',
  ]) {
    assert.ok(emulatorSource.includes(`core.${call}(`), `emulator should call ${call}`)
  }

  assert.doesNotMatch(simulatorSource, /r\.width\|\|1/)
  assert.doesNotMatch(simulatorSource, /Math\.min\(x\/width/)
  assert.doesNotMatch(simulatorSource, /Math\.max\(4,radius\)/)
  assert.doesNotMatch(simulatorSource, /e\.deltaMode===1\?16/)
  assert.doesNotMatch(simulatorSource, /!landscape&&!pad&&this\.device\.os==='ios'/)
  assert.doesNotMatch(simulatorSource, /this\.device\.os==='ios'&&!this\.device\.pad/)
  assert.doesNotMatch(simulatorSource, /target\.x\*px\/width/)
  assert.doesNotMatch(simulatorSource, /c\.width>0&&c\.height>0&&c\.x<px/)
  assert.doesNotMatch(simulatorSource, /Math\.round\(this\.frames\*1000/)

  assert.doesNotMatch(emulatorSource, /JSON\.stringify\(/)
  assert.doesNotMatch(emulatorSource, /Math\.hypot\(/)
  assert.doesNotMatch(emulatorSource, /\^\[a-z0-9 \.,\/=-\]\$/)
  assert.doesNotMatch(emulatorSource, /' of '\+page\.lines\.length/)
  assert.doesNotMatch(emulatorSource, /'Opening '\+build\.app\.name/)
  assert.doesNotMatch(emulatorSource, /'Connecting to Android…'/)
  assert.doesNotMatch(emulatorSource, /'Updating app…'/)
})

test('viewport scale, device chrome flags, orientation and biometrics match Studio', () => {
  near(core.viewport_scale(558, 556, 500, 500, 1), 1)
  near(core.viewport_scale(1058, 1056, 500, 500, 1), 1.25)
  near(core.viewport_scale(1058, 1056, 500, 500, 0.5), 0.625)
  near(core.viewport_scale(658, 656, 390, 844, 1), 600 / 844)
  near(core.viewport_scale(10, 10, 390, 844, 0.01), 0.1)
  near(core.viewport_scale(1058, 1056, 500, 500, 0.8), 1)

  near(core.device_radius(12, 2), 24)
  near(core.device_radius(2, 2), 8)
  near(core.device_radius(4, 1.25), 5)

  assert.equal(core.device_island(false, false, true, 56), true)
  assert.equal(core.device_island(false, false, true, 55.9), false)
  assert.equal(core.device_island(true, false, true, 60), false)
  assert.equal(core.device_island(false, true, true, 60), false)
  assert.equal(core.device_island(false, false, false, 60), false)
  assert.equal(core.device_camera(false, false, true, 26), true)
  assert.equal(core.device_camera(false, false, true, 25), false)
  assert.equal(core.device_camera(true, false, true, 30), false)
  assert.equal(core.device_camera(false, true, true, 30), false)
  assert.equal(core.device_camera(false, false, false, 30), false)
  assert.equal(core.device_bar(false, false, 18), true)
  assert.equal(core.device_bar(false, false, 17), false)
  assert.equal(core.device_bar(true, false, 20), false)
  assert.equal(core.device_bar(false, true, 20), false)

  assert.equal(core.biometric_face_id(true, false, 44), true)
  assert.equal(core.biometric_face_id(true, false, 43), false)
  assert.equal(core.biometric_face_id(true, true, 59), false)
  assert.equal(core.biometric_face_id(false, false, 59), false)

  assert.equal(core.orientation_is_landscape('landscape'), true)
  assert.equal(core.orientation_is_landscape('portrait'), false)
  assert.equal(core.orientation_is_landscape(''), false)
  assert.equal(core.orientation_is_landscape('LANDSCAPE'), false)
  assert.equal(core.hinge_angle_valid(0), true)
  assert.equal(core.hinge_angle_valid(90), true)
  assert.equal(core.hinge_angle_valid(180), true)
  assert.equal(core.hinge_angle_valid(-0.1), false)
  assert.equal(core.hinge_angle_valid(180.1), false)
  near(core.fold_angle(true), 180)
  near(core.fold_angle(false), 0)

  near(core.unit_coordinate(-0.5), 0)
  near(core.unit_coordinate(0.25), 0.25)
  near(core.unit_coordinate(1.5), 1)
  near(core.unit_coordinate(0), 0)
  near(core.unit_coordinate(1), 1)

  assert.equal(core.frame_fps(30, 1000), 30)
  assert.equal(core.frame_fps(1, 0), 1000)
  assert.equal(core.frame_fps(2, 0.5), 2000)
  assert.equal(core.frame_fps(1, 3), 333)
  assert.equal(core.frame_fps(2, 3), 667)
  assert.equal(core.frame_fps(0, 16), 0)
})

test('coordinate mapping, wheel factors and layout-bounds geometry are exact', () => {
  near(core.hit_coordinate(150, 50, 200, 390), 195)
  near(core.hit_coordinate(0, 0, 0, 100), 0)
  near(core.hit_coordinate(10, 0, 0, 100), 1000)
  near(core.hit_coordinate(25, 25, 100, 200), 0)
  near(core.wheel_factor(0, 844), 1)
  near(core.wheel_factor(1, 844), 16)
  near(core.wheel_factor(2, 800), 640)
  near(core.wheel_factor(3, 800), 1)
  near(core.scale_point(0.5, 200, 400), 1)
  near(core.scale_point(100, 400, 200), 50)
  near(core.center_point(100, 50), 125)
  near(core.center_point(0, 1), 0.5)

  assert.equal(core.point_valid(0, 0, 100, 200), true)
  assert.equal(core.point_valid(99.5, 199.5, 100, 200), true)
  assert.equal(core.point_valid(-0.1, 0, 100, 200), false)
  assert.equal(core.point_valid(0, -0.1, 100, 200), false)
  assert.equal(core.point_valid(100, 0, 100, 200), false)
  assert.equal(core.point_valid(0, 200, 100, 200), false)
  assert.equal(core.point_valid(NaN, 0, 100, 200), false)

  assert.equal(core.control_visible(10, 10, 20, 20, 100, 100), true)
  assert.equal(core.control_visible(-20, 0, 25, 20, 100, 100), true)
  assert.equal(core.control_visible(0, 0, 0, 20, 100, 100), false)
  assert.equal(core.control_visible(0, 0, 20, 0, 100, 100), false)
  assert.equal(core.control_visible(100, 0, 20, 20, 100, 100), false)
  assert.equal(core.control_visible(0, 100, 20, 20, 100, 100), false)
  assert.equal(core.control_visible(-20, 0, 20, 20, 100, 100), false)
  near(core.bounds_percent(50, 200), 25)
  near(core.bounds_percent(0, 200), 0)
  near(core.bounds_percent(200, 200), 100)
})

test('status, resolution and log-count formatting matches the Studio panels', () => {
  assert.equal(core.resolution_label(390, 844), '390 × 844 px')
  assert.equal(core.resolution_label(0, 0), '0 × 0 px')
  assert.equal(core.resolution_label(12345, 67890), '12345 × 67890 px')
  assert.equal(core.status_connecting(), 'Connecting to Android…')
  assert.equal(core.status_updating(), 'Updating app…')
  assert.equal(core.status_opening('Daymark'), 'Opening Daymark…')
  assert.equal(core.status_opening('A"B'), 'Opening A"B…')
  assert.equal(core.status_wait_foreground(), 'Waiting for the app to return. Run to reopen it.')
  assert.equal(core.status_fallback(), 'Android SDK')
  assert.equal(core.sdk_session_name('Pixel 7'), 'Pixel 7 · SDK emulator')
  assert.equal(core.sdk_session_name(''), ' · SDK emulator')
  assert.equal(core.logs_count(3, 10, false), '3 of 10 lines')
  assert.equal(core.logs_count(3, 10, true), '3 of 10 lines · Older entries omitted')
  assert.equal(core.logs_count(0, 0, false), '0 of 0 lines')
  assert.equal(core.logs_empty(false), 'No recent entries for this app.')
  assert.equal(core.logs_empty(true), 'No matching entries.')
})

test('key normalization and control-command payloads normalize safely', () => {
  assert.equal(core.key_name('Escape'), 'Back')
  assert.equal(core.key_name('ArrowRight'), 'ArrowRight')
  assert.equal(core.key_name('Enter'), 'Enter')
  assert.equal(core.key_name('Backspace'), 'Backspace')
  assert.equal(core.key_name('Back'), 'Back')
  assert.equal(core.key_name('Delete'), 'Delete')
  assert.equal(core.key_name('a'), 'a')
  assert.equal(core.key_name('7'), '7')
  assert.equal(core.key_name('-'), '-')
  assert.equal(core.key_name(' '), ' ')
  for (const bad of ['Z', 'Tab', ';', '+', 'ab', '', 'ArrowUpExtra', '_', 'é']) {
    assert.equal(core.key_name(bad), '', bad)
  }

  assert.equal(core.command_frame(), '{"action":"frame"}')
  assert.equal(core.command_logs(), '{"action":"logs"}')
  assert.equal(core.command_start('dev.websim.probe'),
    '{"action":"start","id":"dev.websim.probe","confirm":true}')
  assert.equal(core.command_install('dev.websim.probe'),
    '{"action":"install","id":"dev.websim.probe","confirm":true}')
  assert.equal(core.command_start('a"b\\c\n'),
    '{"action":"start","id":"a\\"b\\\\c\\n","confirm":true}')
  assert.equal(core.command_key('Escape'),
    '{"action":"input","input":{"type":"key","key":"Back"}}')
  assert.equal(core.command_key('Enter'),
    '{"action":"input","input":{"type":"key","key":"Enter"}}')
  assert.equal(core.command_key('a'),
    '{"action":"input","input":{"type":"key","key":"a"}}')
  assert.equal(core.command_key(' '),
    '{"action":"input","input":{"type":"key","key":" "}}')
  assert.equal(core.command_key('Tab'), '')
  assert.equal(core.command_key('Z'), '')
  assert.equal(core.command_key(''), '')
})

test('pointer gestures, tap and swipe payloads normalize duration and coordinates', () => {
  assert.equal(core.pointer_duration(0), 1)
  assert.equal(core.pointer_duration(-100), 1)
  assert.equal(core.pointer_duration(1.5), 2)
  assert.equal(core.pointer_duration(449.4), 449)
  assert.equal(core.pointer_duration(449.5), 450)
  assert.equal(core.pointer_duration(3000), 2000)
  assert.equal(core.pointer_duration(2000), 2000)
  assert.equal(core.pointer_is_tap(0.5, 0.5, 0.501, 0.5, 100), true)
  assert.equal(core.pointer_is_tap(-1, -1, 0, 0, 100), true)
  assert.equal(core.pointer_is_tap(0.5, 0.5, 0.501, 0.5, 450), false)
  assert.equal(core.pointer_is_tap(0.5, 0.5, 0.6, 0.5, 100), false)
  assert.equal(core.pointer_is_tap(0.5, 0.5, 0.5, 0.6, 100), false)

  assert.equal(core.command_tap(0.5, 0.25),
    '{"action":"input","input":{"type":"tap","x":0.5,"y":0.25}}')
  assert.equal(core.command_tap(-1, 2),
    '{"action":"input","input":{"type":"tap","x":0,"y":1}}')
  assert.equal(core.command_tap(0.123456789, 0.0000000004),
    '{"action":"input","input":{"type":"tap","x":0.123456789,"y":0}}')
  assert.equal(core.command_tap(0.1000000004, 0.9999999999),
    '{"action":"input","input":{"type":"tap","x":0.1,"y":1}}')
  assert.equal(core.command_swipe(0.1, 0.2, 0.3, 0.4, 600),
    '{"action":"input","input":{"type":"swipe","x":0.1,"y":0.2,"toX":0.3,"toY":0.4,"duration":600}}')
  assert.equal(core.command_pointer(0.5, 0.5, 0.501, 0.5, 100),
    '{"action":"input","input":{"type":"tap","x":0.5,"y":0.5}}')
  assert.equal(core.command_pointer(0.1, 0.1, 0.9, 0.9, 600),
    '{"action":"input","input":{"type":"swipe","x":0.1,"y":0.1,"toX":0.9,"toY":0.9,"duration":600}}')
  assert.equal(core.command_pointer(0.2, 0.2, 0.2, 0.2, 1000),
    '{"action":"input","input":{"type":"swipe","x":0.2,"y":0.2,"toX":0.2,"toY":0.2,"duration":1000}}')
  assert.equal(core.command_pointer(0.2, 0.2, 0.2, 0.2, 9000),
    '{"action":"input","input":{"type":"swipe","x":0.2,"y":0.2,"toX":0.2,"toY":0.2,"duration":2000}}')
  assert.deepEqual(JSON.parse(core.command_swipe(0, 0, 1, 1, 250)),
    { action: 'input', input: { type: 'swipe', x: 0, y: 0, toX: 1, toY: 1, duration: 250 } })
})
