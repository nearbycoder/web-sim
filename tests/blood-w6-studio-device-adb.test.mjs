import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeStudioDeviceAdb from '../runtime/wasm/studio-device-adb.mjs'
import {
  checkBadging,
  deviceId,
  installFailure,
  packageId,
  readDevices,
} from '../studio/device/android/adb.mjs'
import { breakpointArgs } from '../studio/device/android/debugger.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = readFileSync(resolve(root, 'blood/studio-device-adb/src/lib.blood'), 'utf8')
const tests = readFileSync(resolve(root, 'blood/studio-device-adb/src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(root, 'blood/studio-device-adb/package.blood'), 'utf8')
const abi = JSON.parse(readFileSync(resolve(root, 'blood/studio-device-adb/abi.json'), 'utf8'))
const generatedPath = resolve(root, 'runtime/wasm/studio-device-adb.mjs')
const generated = readFileSync(generatedPath, 'utf8')
const adbSource = readFileSync(resolve(root, 'studio/device/android/adb.mjs'), 'utf8')
const debuggerSource = readFileSync(resolve(root, 'studio/device/android/debugger.mjs'), 'utf8')
const androidSource = readFileSync(resolve(root, 'studio/device/android.mjs'), 'utf8')
const engine = makeStudioDeviceAdb({})

test('studio-device-adb is a pure zero-unsafe zero-import Blood Wasm engine', () => {
  assert.ok(existsSync(generatedPath))
  assert.match(manifest, /name:\s*"studio-device-adb"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.doesNotMatch(source, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.doesNotMatch(tests, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.equal(abi.name, 'studio-device-adb')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.ws, null)
  assert.ok(abi.scratchBytes >= 1 << 20)
  assert.ok(abi.outBytes >= 1 << 20)
  assert.equal((tests.match(/^test "/gm) ?? []).length, 6)
  const exported = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(exported.length, abi.exports.length)
  assert.equal(new Set(exported).size, exported.length)
  for (const name of exported) assert.ok(abi.exports.some(spec => spec.name === name), `ABI missing ${name}`)
  assert.match(generated, /^\/\/ Generated from blood\/studio-device-adb\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)[1]
  const binary = Buffer.from(encoded, 'base64')
  const module = new WebAssembly.Module(binary)
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
  assert.equal(engine.blood, true)
  assert.ok(engine.raw && typeof engine.raw === 'object')
  for (const spec of abi.exports) assert.equal(typeof engine[spec.name], 'function', spec.name)
})

test('identifier, device state and model normalization matches Studio Android validation', () => {
  assert.equal(engine.package_valid('dev.websim.deviceprobe'), true)
  assert.equal(engine.package_valid('Dev.App'), true)
  assert.equal(engine.package_valid('a'), false)
  assert.equal(engine.package_valid('dev..app'), false)
  assert.equal(engine.package_valid('dev.1'), false)
  assert.equal(engine.package_valid('dev.app/Tester'), false)
  assert.equal(engine.package_valid('dev.$(id)'), false)
  assert.equal(engine.package_valid('a'.repeat(256)), false)
  assert.equal(engine.package_id('dev.websim.deviceprobe'), 'dev.websim.deviceprobe')
  assert.equal(engine.package_id('not an id'), '')
  assert.equal(packageId({ id: 'dev.websim.deviceprobe' }), 'dev.websim.deviceprobe')
  for (const bad of [undefined, null, {}, '', 'a', 'dev..app', 'dev.1', 'dev.bad;id', 'dev.app/Tester', 'dev.$(id)', 'dev.app\n'])
    assert.throws(() => packageId({ id: bad }), /application ID/)
  assert.throws(() => packageId({ id: 5 }), /application ID/)

  assert.equal(engine.serial_valid('ABC123'), true)
  assert.equal(engine.serial_valid('emulator-5682'), true)
  assert.equal(engine.serial_valid('a_b-c.d'), true)
  assert.equal(engine.serial_valid('10.0.0.2:5555'), false)
  assert.equal(engine.serial_valid('-d'), false)
  assert.equal(engine.serial_valid('abc\n'), false)
  assert.equal(engine.device_id('emulator-5682'), 'emulator-5682')
  assert.equal(engine.device_id('a b'), '')
  assert.equal(deviceId('emulator-5682'), 'emulator-5682')
  assert.equal(deviceId({ id: 'ABC123' }), 'ABC123')
  for (const bad of [undefined, null, {}, '', '-d', 'ABC;id', 'a b', 'emulator-5682\n', 'localhost:5555'])
    assert.throws(() => deviceId(bad), /Choose a connected/)

  assert.equal(engine.device_emulator('emulator-5682'), true)
  assert.equal(engine.device_emulator('emulator-'), false)
  assert.equal(engine.device_emulator('emulator-x'), false)
  assert.equal(engine.device_emulator('ABC123'), false)
  assert.equal(engine.device_online('device'), true)
  assert.equal(engine.device_online('offline'), false)
  assert.equal(engine.device_online('unauthorized'), false)
  assert.equal(engine.normalize_model('Pixel_8_Pro'), 'Pixel 8 Pro')
  assert.equal(engine.device_model('usb:1-4 product:shiba model:Studio_Test device:shiba'), 'Studio Test')
  assert.equal(engine.device_name('ABC123', 'Pixel_8_Pro'), 'Pixel 8 Pro')
  assert.equal(engine.device_name('ABC123', ''), 'ABC123')
})

test('adb devices parser matches readDevices for ordering, duplicates, states and models', () => {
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
  const expected = [
    { id: 'ABC123', name: 'Pixel 8 Pro', emulator: false },
    { id: 'emulator-5682', name: 'Studio Test', emulator: true },
    { id: 'ABC_unknown', name: 'ABC_unknown', emulator: false },
  ]
  assert.deepEqual(readDevices(listing), expected)
  assert.deepEqual(JSON.parse(engine.read_devices(listing)), expected)
  assert.deepEqual(readDevices('List of devices attached\n\n'), [])
  assert.deepEqual(JSON.parse(engine.read_devices('List of devices attached\n\n')), [])
  for (const sample of [
    '',
    'List of devices attached\nok device\nok device\n',
    'List of devices attached\nok offline\nok device\n',
    'List of devices attached\nok device\nok offline\n',
    'List of devices attached\nemulator-1 device model:\n',
    'List of devices attached\nmodel_test device model:Quote"Name\\Path\n',
  ]) {
    assert.deepEqual(JSON.parse(engine.read_devices(sample)), readDevices(sample), sample)
  }
})

test('badging, install failures and debugging parsers match the Studio wrappers', () => {
  const badge = [
    "package: name='dev.websim.deviceprobe' versionCode='1'",
    "application: label='Probe' icon=''",
    'application-debuggable',
    "launchable-activity: name='dev.websim.deviceprobe.MainActivity' label=''",
  ].join('\n')
  assert.equal(engine.badging_package_match(badge, 'dev.websim.deviceprobe'), true)
  assert.equal(engine.badging_package_match(badge, 'dev.websim.other'), false)
  assert.equal(engine.badging_debuggable(badge), true)
  assert.equal(engine.badging_activity(badge), 'dev.websim.deviceprobe.MainActivity')
  assert.equal(checkBadging(badge, 'dev.websim.deviceprobe'), 'dev.websim.deviceprobe/dev.websim.deviceprobe.MainActivity')
  const nested = badge.replace('MainActivity', 'Outer$Inner')
  assert.equal(engine.badging_component(nested, 'dev.websim.deviceprobe'),
    'dev.websim.deviceprobe/dev.websim.deviceprobe.Outer\\$Inner')
  assert.equal(checkBadging(nested, 'dev.websim.deviceprobe'),
    'dev.websim.deviceprobe/dev.websim.deviceprobe.Outer\\$Inner')
  assert.throws(() => checkBadging(badge, 'dev.websim.other'), /package does not match/)
  assert.throws(() => checkBadging(badge.replace('application-debuggable', ''), 'dev.websim.deviceprobe'), /debuggable/)
  for (const bad of [';echo', 'bad/Activity', 'bad name', '$(cmd)', 'A|B', 'A&', 'bad\nname'])
    assert.throws(() => checkBadging(badge.replace('MainActivity', bad), 'dev.websim.deviceprobe'), /launcher activity/)

  const mismatch = 'Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE]'
  assert.match(installFailure(mismatch).message, /signing key.*data/)
  assert.equal(engine.install_failure(mismatch), installFailure(mismatch).message)
  assert.match(installFailure("signatures DON'T match").message, /signing key/)
  assert.match(installFailure('INSTALL_FAILED_VERSION_DOWNGRADE').message, /version code/)
  assert.equal(engine.install_failure('INSTALL_FAILED_VERSION_DOWNGRADE'), installFailure('INSTALL_FAILED_VERSION_DOWNGRADE').message)
  assert.equal(engine.install_failure('adb failed'), 'Android installation failed. adb failed')

  assert.equal(engine.pid_valid('2701'), true)
  assert.equal(engine.pid_valid('0'), false)
  assert.equal(engine.pid_valid('01'), false)
  assert.equal(engine.pid_valid('12345678901'), false)
  assert.equal(engine.port_valid('65535'), true)
  assert.equal(engine.port_valid('65536'), false)
  assert.equal(engine.port_valid('0'), false)
  assert.equal(engine.forward_port('41234'), '41234')
  assert.equal(engine.forward_port('99999'), '')
  assert.equal(engine.jdwp_target('2701'), 'jdwp:2701')
  assert.equal(engine.jdwp_pid('jdwp:2701'), '2701')
  assert.equal(engine.tcp_target('41234'), 'tcp:41234')
  assert.equal(engine.tcp_port('tcp:41234'), '41234')
  assert.equal(engine.tcp_port('tcp:0'), '')

  const first = { path: 'MainActivity.java', line: 10 }
  const second = { path: 'dev/websim/MainActivity.java', line: 10 }
  const points = [first, second, first, { ...first, line: 20 }]
  assert.deepEqual(breakpointArgs(points), [first.path, '10', second.path, '10', first.path, '20'])
  assert.equal(engine.breakpoint_key(first.path, first.line), 'MainActivity.java:10')
  for (const path of ['../X.java', '/X.java', 'X\\Y.java', 'A;id.java', '@file.java', '-arg.java', 'X.xml', undefined])
    assert.throws(() => breakpointArgs([{ ...first, path }]), /source path/)
  for (const line of [0, -1, '1', 1.5, NaN, Infinity, 2 ** 31])
    assert.throws(() => breakpointArgs([{ ...first, line }]), /line number/)
  assert.throws(() => breakpointArgs(Array(257).fill(first)), /256/)
})

test('logcat line, priority, tag and binary record helpers are pure Blood exports', () => {
  assert.equal(engine.logcat_priority(0), '?')
  assert.equal(engine.logcat_priority(1), '?')
  assert.equal(engine.logcat_priority(2), 'V')
  assert.equal(engine.logcat_priority(3), 'D')
  assert.equal(engine.logcat_priority(4), 'I')
  assert.equal(engine.logcat_priority(5), 'W')
  assert.equal(engine.logcat_priority(6), 'E')
  assert.equal(engine.logcat_priority(7), 'F')
  assert.equal(engine.logcat_priority(8), '?')
  assert.equal(engine.logcat_priority_code('I'), 4)
  assert.equal(engine.logcat_priority_code('?'), 0)
  const line = '01-02 03:04:05.678  2701  2702 E AndroidRuntime: fatal exception'
  assert.equal(engine.logcat_parse_line(line),
    '{"priority":"E","tag":"AndroidRuntime","message":"fatal exception","pid":2701,"tid":2702,"time":"01-02 03:04:05.678"}')
  assert.equal(engine.logcat_line(line), engine.logcat_parse_line(line))
  assert.equal(engine.logcat_line_priority(line), 'E')
  assert.equal(engine.logcat_tag(line), 'AndroidRuntime')
  assert.equal(engine.logcat_parse_line('I/Daymark(2701): started "now"'),
    '{"priority":"I","tag":"Daymark","message":"started \\"now\\"","pid":2701,"tid":0,"time":""}')
  assert.equal(engine.logcat_tag('W/Counter: plain'), 'Counter')
  assert.equal(engine.logcat_parse_line('E(2701:2702) AndroidRuntime: boom'),
    '{"priority":"E","tag":"AndroidRuntime","message":"boom","pid":2701,"tid":2702,"time":""}')
  assert.equal(engine.logcat_parse_line('not a logcat line'), '')
  assert.equal(engine.logcat_parse_line(''), '')

  function record(message, { tag = 'Daymark', level = 4, owner = 10209, buffer = 0 } = {}) {
    const payload = Buffer.concat([Buffer.from([level]), Buffer.from(tag + '\0' + message + '\0')])
    const head = Buffer.alloc(28)
    head.writeUInt16LE(payload.length, 0)
    head.writeUInt16LE(28, 2)
    for (const [i, value] of [2701, 2702, 123, 456000000, buffer, owner].entries())
      head.writeUInt32LE(value, 4 + 4 * i)
    return Buffer.concat([head, payload])
  }
  const binary = record('hello')
  assert.equal(engine.logcat_record_valid(binary), true)
  assert.equal(engine.logcat_record_priority(binary), 'I')
  assert.equal(engine.logcat_record_tag(binary), 'Daymark')
  assert.equal(engine.logcat_record_message(binary), 'hello')
  const old = record('hello')
  old.writeUInt16LE(24, 2)
  assert.equal(engine.logcat_record_valid(old), false)
  assert.equal(engine.logcat_record_tag(Buffer.from('PRIVATE: failed')), '')
})

test('Studio Android files delegate parsing to the generated Blood engine', () => {
  assert.match(adbSource, /from '\.\.\/\.\.\/\.\.\/runtime\/wasm\/studio-device-adb\.mjs'/)
  assert.match(debuggerSource, /from '\.\.\/\.\.\/\.\.\/runtime\/wasm\/studio-device-adb\.mjs'/)
  assert.match(androidSource, /from '\.\.\/\.\.\/runtime\/wasm\/studio-device-adb\.mjs'/)
  for (const [text, calls] of [
    [adbSource, ['package_id', 'device_id', 'read_devices', 'badging_package_match', 'badging_debuggable',
      'badging_component', 'install_failure']],
    [debuggerSource, ['breakpoint_key']],
    [androidSource, ['pid_valid', 'jdwp_target', 'port_valid']],
  ]) {
    for (const call of calls) assert.ok(text.includes('deviceAdb.' + call + '('), `missing ${call}`)
  }
  assert.doesNotMatch(adbSource, /const serial = |startsWith\('model:'\)|INSTALL_FAILED_UPDATE_INCOMPATIBLE/)
  assert.doesNotMatch(debuggerSource, /path\.split\('\/'\)/)
  assert.doesNotMatch(androidSource, /\/\^\[1-9\]\\d\{0,9\}\$\//)
})
