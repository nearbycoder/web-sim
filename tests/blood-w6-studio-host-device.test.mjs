import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeStudioHostDevice from '../runtime/wasm/studio-host-device.mjs'
import { readDevices } from '../studio/device/android/adb.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const core = makeStudioHostDevice({})
const source = readFileSync(resolve(root, 'blood/studio-host-device/src/lib.blood'), 'utf8')
const tests = readFileSync(resolve(root, 'blood/studio-host-device/src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(root, 'blood/studio-host-device/package.blood'), 'utf8')
const abi = JSON.parse(readFileSync(resolve(root, 'blood/studio-host-device/abi.json'), 'utf8'))
const generatedPath = resolve(root, 'runtime/wasm/studio-host-device.mjs')
const generated = readFileSync(generatedPath, 'utf8')
const deviceSource = readFileSync(resolve(root, 'studio/host/device.mjs'), 'utf8')
const emulatorSource = readFileSync(resolve(root, 'studio/host/emulator.mjs'), 'utf8')

test('studio-host-device is a zero-import, zero-unsafe, --opt s pure Blood Wasm package', () => {
  assert.ok(existsSync(generatedPath))
  assert.match(manifest, /name:\s*"studio-host-device"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.doesNotMatch(source, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.doesNotMatch(tests, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.equal(abi.name, 'studio-host-device')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.ws.kind, 'bytes')
  assert.ok(abi.exports.length >= 45)
  const exported = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(exported.length, abi.exports.length)
  for (const name of exported) assert.ok(abi.exports.some(spec => spec.name === name), `ABI missing ${name}`)
  assert.match(tests, /test "/)
  assert.match(generated, /^\/\/ Generated from blood\/studio-host-device\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module should embed base64 Wasm')
  const binary = Buffer.from(encoded[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
  assert.equal(core.blood, true)
  assert.ok(core.raw && typeof core.raw === 'object')
  assert.ok(core.bytes instanceof Uint8Array)
  for (const spec of abi.exports) assert.equal(typeof core[spec.name], 'function', spec.name)
})

test('device and emulator host routes wire the Blood engine', () => {
  for (const [name, text] of [['device', deviceSource], ['emulator', emulatorSource]]) {
    assert.match(text, /import makeStudioHostDevice from '\.\.\/\.\.\/runtime\/wasm\/studio-host-device\.mjs'/, name)
    assert.match(text, /makeStudioHostDevice\(\{\}\)/, name)
  }
  for (const call of [
    'grant_lifetime_ms', 'grant_expired', 'filter_managed', 'device_selected_valid',
    'device_guard', 'guard_message', 'guard_status', 'task_key', 'install_error',
    'revoke_matches', 'breakpoints_valid', 'grant_attach_error', 'attach_allowed',
    'debugger_action_allowed', 'manage_allowed', 'debug_upgrade_allowed', 'device_error',
  ]) assert.match(deviceSource, new RegExp('hostDevice\\.' + call + '\\('), 'device should call ' + call)
  for (const call of [
    'emulator_start_timeout_ms', 'emulator_idle_ms', 'emulator_action_kind',
    'emulator_request_valid', 'emulator_build_valid', 'emulator_start_allowed',
    'emulator_package_allowed', 'emulator_input_allowed', 'emulator_log_request_valid',
    'emulator_logs_unavailable', 'emulator_wait_code', 'emulator_inflight_blocked',
    'emulator_upgrade_allowed', 'emulator_error',
  ]) assert.match(emulatorSource, new RegExp('hostDevice\\.' + call + '\\('), 'emulator should call ' + call)
})

test('discovery normalization matches ADB readDevices and managed filtering', () => {
  const listing = [
    '* daemon started successfully',
    'List of devices attached',
    'ABC123    device usb:1-4 product:shiba model:Pixel_8_Pro device:shiba transport_id:2',
    'emulator-5682\tdevice product:sdk model:Studio_Test transport_id:3',
    'ABC_unknown    device',
    'waiting   unauthorized usb:1-1',
    'offline123 offline',
    'boot  recovery',
    '????????  no permissions',
    '10.0.0.2:5555   device',
    'adb-wifi_1._adb-tls-connect._tcp.  device',
    'duplicate device transport_id:4',
    'duplicate device transport_id:5',
    '-s    device',
    '',
  ].join('\r\n')
  assert.deepEqual(JSON.parse(core.parse_adb_devices(listing)), readDevices(listing))
  assert.deepEqual(JSON.parse(core.normalize_adb_devices('List of devices attached\n\n')), [])
  assert.equal(core.parse_adb_devices('List of devices attached\nA device model:One_Two\n'), '[{"id":"A","name":"One Two","emulator":false}]')

  assert.equal(core.device_selected_valid(false, ''), true)
  assert.equal(core.device_selected_valid(true, 'emulator-5682'), true)
  assert.equal(core.device_selected_valid(true, ''), false)
  assert.equal(core.device_selected_valid(true, 'x'.repeat(181)), false)
  assert.equal(core.device_selection_valid(true, 'ABC123'), true)
  assert.equal(core.device_id_valid('10.0.0.2:5555'), false)
  assert.equal(core.device_id_valid('-bad'), false)
  assert.equal(core.device_visible('ABC123', 'emulator-5682'), true)
  assert.equal(core.device_visible('emulator-5682', 'ABC123\0emulator-5682'), false)
  assert.equal(core.managed_contains('ABC123', 'ABC123\0emulator-5682'), true)
  assert.equal(core.filter_managed('ABC123\0emulator-5682\0XYZ', 'emulator-5682'), 'ABC123\0XYZ')
  assert.equal(core.filter_managed('', 'ABC123'), '')
})

test('route, grant, debugger and session guards preserve host transitions', () => {
  assert.equal(core.grant_lifetime_ms(), 30 * 60 * 1000)
  assert.equal(core.emulator_idle_ms(), 600000)
  assert.equal(core.emulator_start_timeout_ms(), 10000)

  assert.equal(core.device_guard(false, true, true, true, false), 0)
  assert.equal(core.device_guard(true, false, false, false, true), 1)
  assert.equal(core.device_guard(false, false, false, false, true), 2)
  assert.equal(core.device_guard(false, true, false, false, true), 3)
  assert.equal(core.device_guard(false, true, true, false, true), 4)
  assert.equal(core.device_guard(false, true, true, true, true), 5)
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(core.guard_status), [200, 503, 400, 403, 409, 409])
  assert.equal(core.guard_message(1), 'Studio has stopped.')
  assert.equal(core.guard_message(2), 'Select a connected device.')
  assert.equal(core.guard_message(3), 'Device builds must be started explicitly.')
  assert.equal(core.guard_message(4), 'This emulator is reserved for its Studio session.')
  assert.equal(core.guard_message(5), 'That device already has a pending task.')
  assert.equal(core.guard_message(0), '')

  assert.equal(core.install_build_valid('android', 'apk', true), true)
  assert.equal(core.install_build_valid('ios', 'apk', true), false)
  assert.equal(core.install_build_valid('android', 'apk', false), false)
  assert.equal(core.install_error('ios', 'ipa', false), 'Build a debug APK and select an Android device.')
  assert.equal(core.install_error('android', 'apk', true), '')
  assert.equal(core.task_key(true, 'emulator-5682'), 'emulator-5682')
  assert.equal(core.task_key(false, ''), 'xcode')
  assert.equal(core.revoke_matches('one', 'dev.app', 'one', 'dev.app'), true)
  assert.equal(core.revoke_matches('one', 'dev.app', 'two', 'dev.app'), false)
  assert.equal(core.revoke_matches('one', 'dev.app', 'one', 'dev.other'), false)

  assert.equal(core.grant_expired(false, 100, 100), true)
  assert.equal(core.grant_expired(true, 100, 100), false)
  assert.equal(core.grant_expired(false, 101, 100), false)
  assert.equal(core.grant_valid(101, 100), true)
  assert.equal(core.grant_valid(100, 100), false)
  assert.equal(core.grant_attach_error(false, 100, 50, false, false, true),
    'Install the current Android build before debugging.')
  assert.equal(core.grant_attach_error(true, 100, 100, false, false, true),
    'Install the current Android build before debugging.')
  assert.equal(core.grant_attach_error(true, 100, 50, false, true, true),
    'Wait for device installation to finish before debugging.')
  assert.equal(core.grant_attach_error(true, 100, 50, true, false, true),
    'Another debugger is already using this build.')
  assert.equal(core.grant_attach_error(true, 100, 50, false, false, false),
    'Choose at most 64 breakpoints.')
  assert.equal(core.grant_attach_error(true, 100, 50, false, false, true), '')
  assert.equal(core.breakpoints_valid(true, 64), true)
  assert.equal(core.breakpoints_valid(true, 65), false)
  assert.equal(core.breakpoints_valid(false, 0), false)

  assert.equal(core.attach_allowed('attach', false, false), true)
  assert.equal(core.attach_allowed('attach', true, false), false)
  assert.equal(core.attach_allowed('attach', false, true), false)
  assert.equal(core.attach_allowed('pause', false, false), false)
  for (const action of ['resume', 'pause', 'step', 'stop']) {
    assert.equal(core.debugger_action_allowed(action), true)
    assert.equal(core.debugger_action(action), true)
  }
  assert.equal(core.debugger_action_allowed('attach'), false)
  assert.equal(core.manage_allowed(false, false, false), true)
  assert.equal(core.manage_allowed(true, false, false), false)
  assert.equal(core.manage_allowed(false, true, false), false)
  assert.equal(core.manage_allowed(false, false, true), false)
  assert.equal(core.debug_upgrade_allowed(false, 3), true)
  assert.equal(core.debug_upgrade_allowed(false, 4), false)
  assert.equal(core.debug_upgrade_allowed(true, 0), false)
  assert.equal(core.device_error('stop' + 'ped'), 'Studio has stopped.')
  assert.equal(core.device_error('binary'), 'Unexpected debugger input.')
  assert.equal(core.device_error('not_attached'), 'The debugger is not attached.')
  assert.equal(core.device_error('manage'), 'The emulator is unavailable.')
  assert.equal(core.device_error('unsupported'), 'Unsupported device operation.')
  assert.equal(core.device_error('install'), 'Build a debug APK and select an Android device.')
  assert.equal(core.device_error('project'), 'Choose an iOS project.')
  assert.equal(core.device_error('other'), '')
})

test('boot/ready status parsing and emulator display names', () => {
  for (const value of ['1', '  1\r\n', 'sys.boot_completed=1']) assert.equal(core.boot_property_ready(value), true, value)
  for (const value of ['', '0', '10', 'true', '1\n2']) assert.equal(core.boot_property_ready(value), false, value)
  assert.equal(core.boot_ready('1', ' 1\n'), true)
  assert.equal(core.boot_ready('1', '0'), false)
  assert.equal(core.boot_phase(false, false, '0', '0'), 0)
  assert.equal(core.boot_phase(true, false, '0', '0'), 1)
  assert.equal(core.boot_phase(true, true, '0', '1'), 2)
  assert.equal(core.boot_phase(true, true, '1', '0'), 2)
  assert.equal(core.boot_phase(true, true, '1', '1'), 3)
  const kinds = ['progress', 'ready', 'error', 'wait', 'logs', 'accepted', 'end', 'other']
  assert.deepEqual(kinds.map(core.emulator_status_kind), [1, 2, 3, 4, 5, 6, 7, 0])
  assert.equal(core.emulator_display_name('android-35'), 'WebSim · Android 35')
  assert.equal(core.emulator_display_name('custom'), 'WebSim · Android custom')
})

test('emulator serial, port pair and session validation', () => {
  assert.equal(core.emulator_serial_port('emulator-5554'), 5554)
  assert.equal(core.emulator_serial_port('emulator-65535'), 65535)
  assert.equal(core.emulator_serial_port('emulator-1'), 1)
  for (const serial of ['emulator-0', 'emulator-01', 'emulator-65536', 'emulator-123456', 'ABC123', 'emulator-5554\n']) {
    assert.equal(core.emulator_serial_port(serial), 0, serial)
  }
  assert.equal(core.emulator_serial_valid('emulator-5554'), true)
  assert.equal(core.emulator_serial_valid('emulator-0'), false)
  assert.equal(core.emulator_serial_valid('emulator-99999'), false)
  assert.equal(core.emulator_session_port(5554), true)
  assert.equal(core.emulator_session_port(5584), true)
  assert.equal(core.emulator_session_port(5586), false)
  assert.equal(core.emulator_session_port(5555), false)
  assert.equal(core.emulator_session_serial_valid('emulator-5554'), true)
  assert.equal(core.emulator_session_serial_valid('emulator-5600'), false)
  assert.equal(core.emulator_port_pair_valid(5584), true)
  assert.equal(core.emulator_port_pair_valid(5586), false)
  assert.equal(core.emulator_port_pair_valid(5555), false)
  assert.equal(core.emulator_port_available(5554, 'List of devices attached\nemulator-5556 offline\n'), true)
  assert.equal(core.emulator_port_available(5554, 'List of devices attached\nemulator-5554 offline\n'), false)
  assert.equal(core.emulator_port_available(5555, 'List of devices attached\n'), false)
})

test('emulator action classification and route/session guards', () => {
  assert.deepEqual(
    ['start', 'install', 'frame', 'logs', 'input', 'other'].map(core.emulator_action_kind),
    [1, 2, 3, 4, 5, 0],
  )
  assert.equal(core.emulator_request_valid(true, true, 3), true)
  assert.equal(core.emulator_request_valid(false, true, 3), false)
  assert.equal(core.emulator_request_valid(true, false, 3), false)
  assert.equal(core.emulator_request_valid(true, true, 4), false)
  assert.equal(core.emulator_build_valid('apk', 'android'), true)
  assert.equal(core.emulator_build_valid('ipa', 'android'), false)
  assert.equal(core.emulator_build_valid('apk', 'ios'), false)
  assert.equal(core.emulator_start_allowed(false, false), true)
  assert.equal(core.emulator_start_allowed(true, false), false)
  assert.equal(core.emulator_start_allowed(false, true), false)
  assert.equal(core.emulator_package_allowed(true, true), true)
  assert.equal(core.emulator_package_allowed(false, true), false)
  assert.equal(core.emulator_package_allowed(true, false), false)
  assert.equal(core.emulator_input_allowed(true), true)
  assert.equal(core.emulator_input_allowed(false), false)
  assert.equal(core.emulator_log_request_valid(1), true)
  assert.equal(core.emulator_log_request_valid(2), false)
  assert.equal(core.emulator_upgrade_allowed(false, 2), true)
  assert.equal(core.emulator_upgrade_allowed(false, 3), false)
  assert.equal(core.emulator_upgrade_allowed(true, 0), false)
  assert.equal(core.emulator_inflight_blocked(true, 0), true)
  assert.equal(core.emulator_inflight_blocked(false, 1048576), false)
  assert.equal(core.emulator_inflight_blocked(false, 1048577), true)
  assert.equal(core.emulator_logs_unavailable('APP_LOGS_UNAVAILABLE'), true)
  assert.equal(core.emulator_logs_unavailable('APP_NOT_FOREGROUND'), false)
  for (const code of ['APP_NOT_FOREGROUND', 'FRAME_REQUIRED', 'INVALID_INPUT']) {
    assert.equal(core.emulator_wait_code(code), true, code)
  }
  assert.equal(core.emulator_wait_code('APP_LOGS_UNAVAILABLE'), false)
  assert.equal(core.emulator_error('binary'), 'Expected a JSON command.')
  assert.equal(core.emulator_error('request'), 'Explicit confirmation and a build are required.')
  assert.equal(core.emulator_error('build'), 'Build an Android debug APK first.')
  assert.equal(core.emulator_error('start'), 'A Studio emulator is already running. Close it first.')
  assert.equal(core.emulator_error('package'), 'Use a new emulator for a different app.')
  assert.equal(core.emulator_error('input'), 'Start an emulator before sending input.')
  assert.equal(core.emulator_error('log'), 'Log requests cannot select a device or app.')
  assert.equal(core.emulator_error('unknown'), 'Unknown emulator command.')
  assert.equal(core.emulator_error('inflight'), 'Wait for the previous command to complete.')
  assert.equal(core.emulator_error('start_timeout'), 'Start request timed out.')
  assert.equal(core.emulator_error('idle'), 'Emulator stopped after 10 minutes of inactivity.')
  assert.equal(core.emulator_error('other'), '')
})
