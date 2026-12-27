import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeStudioDeviceEmulator from '../runtime/wasm/studio-device-emulator.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = resolve(root, 'blood/studio-device-emulator')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const generated = readFileSync(resolve(root, 'runtime/wasm/studio-device-emulator.mjs'), 'utf8')
const core = makeStudioDeviceEmulator({})

function record(message, {
  pid = 2701, tid = 2702, seconds = 123, nanos = 456000000,
  tag = 'Daymark', level = 4, owner = 10209, buffer = 0,
} = {}) {
  const payload = Buffer.concat([Buffer.from([level]), Buffer.from(tag + '\0' + message + '\0')])
  const head = Buffer.alloc(28)
  head.writeUInt16LE(payload.length, 0)
  head.writeUInt16LE(28, 2)
  for (const [i, value] of [pid, tid, seconds, nanos, buffer, owner].entries()) {
    head.writeUInt32LE(value, 4 + 4 * i)
  }
  return Buffer.concat([head, payload])
}

function format(payload, { uid = 10209, truncated = false } = {}) {
  const encoded = core.format_logs(payload, uid, truncated)
  return { status: encoded[0], truncated: encoded[1] === '1', text: encoded.slice(2) }
}

test('studio-device-emulator is a pure zero-unsafe zero-import --opt s Blood Wasm package', () => {
  for (const file of ['package.blood', 'abi.json', 'blood-lint.json', 'src/lib.blood', 'src/lib_tests.blood']) {
    assert.ok(existsSync(resolve(pkg, file)), file)
  }
  assert.match(manifest, /name:\s*"studio-device-emulator"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  const all = source + '\n' + nativeTests
  assert.doesNotMatch(all, /std\.Unsafe|\bUnsafe\b/)
  assert.doesNotMatch(all, /\bextern\b/)
  assert.doesNotMatch(all, /\bstatic\b/)
  assert.doesNotMatch(all, /\blet\s+mut\b/)
  assert.doesNotMatch(all, /needs\s*\{/)
  assert.doesNotMatch(source, /\bstd\./)
  assert.equal(existsSync(resolve(pkg, 'blood-lint.json')), true)

  assert.equal(abi.name, 'studio-device-emulator')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.scratchBytes, 2097152)
  assert.equal(abi.outBytes, 70000)
  assert.ok(abi.exports.length >= 18)
  for (const required of [
    'avd_profile_status', 'avd_profile_config', 'avd_profile_image', 'avd_profile_target',
    'avd_profile_tag', 'avd_profile_abi',
    'display_serial_valid', 'logs_serial_port', 'frame_size_valid', 'rotation_swap',
    'rotated_width', 'rotated_height', 'coordinate_valid', 'scale_coordinate', 'key_code',
    'log_level', 'log_time', 'log_clean', 'log_max_lines', 'log_max_bytes', 'format_logs',
  ]) {
    assert.ok(abi.exports.some(exp => exp.name === required), `missing ABI export ${required}`)
  }
  assert.ok((nativeTests.match(/^test "/gm) ?? []).length >= 4)

  assert.match(generated, /^\/\/ Generated from blood\/studio-device-emulator\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  assert.match(generated, /"scratchBytes":2097152/)
  assert.match(generated, /"outBytes":70000/)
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

test('Studio emulator, display and logs modules delegate pure logic to the Blood engine', () => {
  const emulator = readFileSync(resolve(root, 'studio/device/emulator.mjs'), 'utf8')
  const display = readFileSync(resolve(root, 'studio/device/display.mjs'), 'utf8')
  const logs = readFileSync(resolve(root, 'studio/device/logs.mjs'), 'utf8')
  for (const [name, text] of [['emulator', emulator], ['display', display], ['logs', logs]]) {
    assert.match(text, /runtime\/wasm\/studio-device-emulator\.mjs/, name)
    assert.match(text, /makeStudioDeviceEmulator\(\{\}\)/, name)
  }
  for (const call of ['avd_profile_status', 'avd_profile_config', 'avd_profile_image',
    'avd_profile_target', 'avd_profile_tag', 'avd_profile_abi', 'avd_session_name']) {
    assert.ok(emulator.includes(`core.${call}(`), `emulator should call ${call}`)
  }
  for (const call of ['display_serial_valid', 'frame_size_valid', 'key_code',
    'coordinate_valid', 'scale_coordinate']) {
    assert.ok(display.includes(`core.${call}(`), `display should call ${call}`)
  }
  for (const call of ['logs_serial_port', 'log_max_lines', 'format_logs']) {
    assert.ok(logs.includes(`core.${call}(`), `logs should call ${call}`)
  }
  assert.doesNotMatch(emulator, /const values = new Map\(/)
  assert.doesNotMatch(display, /const keys = new Map\(/)
  assert.doesNotMatch(logs, /bytes\.readUInt16LE/)
})

test('AVD profile parsing, image validation and config synthesis follow the Studio policy', () => {
  const profile = [
    '# comment',
    ' image.sysdir.1 = system-images/android-35/google_apis/arm64-v8a/ ',
    'hw.lcd.width= 720 ',
    'hw.lcd.width=1080',
    'hw.ramSize=4096M',
    'hw.cpu.ncore=8',
    'vm.heapSize=123456',
    'hw.lcd.depth=16',
    'hw.audioInput=yes',
    'snapshot.present=yes',
    '',
  ].join('\r\n')
  assert.equal(core.avd_profile_status(profile), 0)
  assert.equal(core.avd_profile_image(profile), 'system-images/android-35/google_apis/arm64-v8a/')
  assert.equal(core.avd_profile_target(profile), 'android-35')
  assert.equal(core.avd_profile_tag(profile), 'google_apis')
  assert.equal(core.avd_profile_abi(profile), 'arm64-v8a')
  assert.equal(core.avd_profile_config(profile), [
    'avd.ini.encoding=UTF-8', 'avd.name=WebSim',
    'image.sysdir.1=system-images/android-35/google_apis/arm64-v8a/',
    'target=android-35', 'tag.id=google_apis', 'abi.type=arm64-v8a', 'hw.cpu.arch=arm64',
    'hw.audioInput=no', 'hw.audioOutput=no', 'hw.camera.front=none', 'hw.camera.back=none',
    'hw.sdCard=no', 'hw.keyboard=yes', 'showDeviceFrame=no', 'fastboot.forceColdBoot=yes',
    'hw.cpu.ncore=8', 'hw.ramSize=4096M', 'hw.lcd.width=1080', 'hw.lcd.depth=16', '',
  ].join('\n'))

  for (const image of ['system-images/android-35/google_apis/arm64-v8a/',
    'system-images/android-14.1/my_tag-arm/arm64-v8a']) {
    assert.equal(core.avd_image_valid(image), true, image)
  }
  for (const image of ['system-images/android-35/google_apis/arm64-v8a/extra',
    '../system-images/android-35/google_apis/x86_64/', 'system-images/android-35/x86_64/',
    'system-images/android-35/google_apis/x86_64\n', 'system-images/android-/t/a/',
    'system-images/android-35/(bad)/x86_64/']) {
    assert.equal(core.avd_image_valid(image), false, image)
  }
  assert.equal(core.avd_profile_status('image.sysdir.1=a\nimage.sysdir.1=b\n'), 2)
  assert.equal(core.avd_profile_status('image.sysdir.1=system-images/android-35/../x86_64/\n'), 1)
  assert.equal(core.avd_profile_status(''), 1)
  assert.equal(core.avd_profile_status('hw.lcd.width=720\n'), 1)
  assert.equal(core.avd_profile_config('image.sysdir.1=invalid\n'), '')
  assert.equal(core.avd_profile_target('image.sysdir.1=invalid\n'), '')
  assert.equal(core.avd_profile_tag('image.sysdir.1=invalid\n'), '')
  assert.equal(core.avd_profile_abi('image.sysdir.1=invalid\n'), '')
  assert.equal(core.avd_session_name('android-35'), 'WebSim · Android 35')
  assert.equal(core.avd_session_name('android-14.1'), 'WebSim · Android 14.1')
  assert.equal(core.avd_session_name('android'), '')

  const x86 = core.avd_profile_config('image.sysdir.1=system-images/android-34/default/x86_64\nhw.lcd.width=720\n')
  assert.match(x86, /hw\.cpu\.arch=x86_64\n/)
  assert.match(x86, /hw\.lcd\.width=720\n/)
})

test('emulator serials, frame metrics, rotation, coordinate scaling and key mapping are exact', () => {
  for (const serial of ['emulator-5554', 'emulator-5588', 'emulator-1', 'emulator-65535']) {
    assert.equal(core.display_serial_valid(serial), true, serial)
  }
  for (const serial of ['emulator-0', 'emulator-65536', 'emulator-99999', 'emulator-05554',
    'emulator-5588\n', 'USB123', '', null]) {
    assert.equal(typeof serial === 'string' ? core.display_serial_valid(serial) : false, false, String(serial))
  }
  assert.equal(core.logs_serial_port('emulator-5554'), 5554)
  assert.equal(core.logs_serial_port('emulator-5584'), 5584)
  for (const serial of ['emulator-5553', 'emulator-5586', 'emulator-5552', 'emulator-9999',
    'emulator-5554\n', 'emulator-555']) {
    assert.equal(core.logs_serial_port(serial), 0, serial)
  }

  assert.equal(core.frame_size_valid(101, 201), true)
  assert.equal(core.frame_size_valid(8192, 2048), true)
  assert.equal(core.frame_size_valid(0, 100), false)
  assert.equal(core.frame_size_valid(100, 0), false)
  assert.equal(core.frame_size_valid(8193, 100), false)
  assert.equal(core.frame_size_valid(8192, 2049), false)

  assert.equal(core.rotation_swap(0), false)
  assert.equal(core.rotation_swap(1), true)
  assert.equal(core.rotation_swap(2), false)
  assert.equal(core.rotation_swap(3), true)
  assert.equal(core.rotation_swap(4), false)
  assert.equal(core.rotation_swap(5), true)
  assert.equal(core.rotated_width(1080, 2400, 1), 2400)
  assert.equal(core.rotated_height(1080, 2400, 1), 1080)
  assert.equal(core.rotated_width(1080, 2400, 2), 1080)
  assert.equal(core.rotated_height(1080, 2400, 2), 2400)
  assert.equal(core.rotated_width(1080, 2400, 5), 2400)

  for (const value of [0, 0.5, 1]) assert.equal(core.coordinate_valid(value), true, String(value))
  for (const value of [-0.01, 1.01, NaN, Infinity]) assert.equal(core.coordinate_valid(value), false, String(value))
  assert.equal(core.scale_coordinate(0.55, 101), 55)
  assert.equal(core.scale_coordinate(0.25, 201), 50)
  assert.equal(core.scale_coordinate(1, 200), 199)
  assert.equal(core.scale_coordinate(0.5, 200), 100)
  assert.equal(core.scale_coordinate(0.5, 100), 50)
  assert.equal(core.scale_coordinate(0, 101), 0)
  assert.equal(core.scale_coordinate(1, 1), 0)
  assert.equal(core.scale_coordinate(0.5, 0), 0)

  const keys = {
    Back: 4, ArrowUp: 19, ArrowDown: 20, ArrowLeft: 21, ArrowRight: 22,
    Tab: 61, ' ': 62, Enter: 66, Backspace: 67, Delete: 112,
    '*': 17, '#': 18, ',': 55, '.': 56, '-': 69, '=': 70, '[': 71, ']': 72,
    ';': 74, "'": 75, '/': 76, '@': 77, '+': 81,
  }
  for (let i = 0; i < 26; i++) keys[String.fromCharCode(97 + i)] = 29 + i
  for (let i = 0; i < 10; i++) keys[String(i)] = 7 + i
  for (const [key, code] of Object.entries(keys)) assert.equal(core.key_code(key), code, key)
  for (const key of ['', 'Home', 'Power', 'Tab\n', 'KEYCODE_HOME', '__proto__', 'ab', '1; id', 'A', '🥐']) {
    assert.equal(core.key_code(key), 0, key)
  }
})

test('structured log levels, timestamps, cleaning, filtering and ring buffer are handled by Blood', () => {
  assert.deepEqual(['?', 'V', 'D', 'I', 'W', 'E', 'F', '?' ],
    [0, 2, 3, 4, 5, 6, 7, 8].map(level => core.log_level(level)))
  assert.equal(core.log_time(0, 0), '00:00:00.000Z')
  assert.equal(core.log_time(123, 456000000), '00:02:03.456Z')
  assert.equal(core.log_time(86400 + 3661, 999000000), '01:01:01.999Z')
  assert.equal(core.log_time(123, 1000000000), '')
  assert.equal(core.log_clean('plain'), 'plain')
  assert.equal(core.log_clean('A\x01B\x7fC'), 'A B C')
  assert.equal(core.log_clean('A\u0085B\u2028C\u202eD\u2066E'), 'A B C D E')
  assert.equal(core.log_clean('漢 ok'), '漢 ok')
  assert.equal(core.log_max_lines(), 120)
  assert.equal(core.log_max_bytes(), 65536)

  const bytes = Buffer.concat([
    record('started'),
    record('fatal exception\nline two', { buffer: 4, level: 6, tag: 'AndroidRuntime' }),
  ])
  assert.deepEqual(format(bytes), {
    status: 'O', truncated: false,
    text: [
      '00:02:03.456Z 2701:2702 I/Daymark: started',
      '00:02:03.456Z 2701:2702 E/AndroidRuntime: fatal exception',
      '00:02:03.456Z 2701:2702 E/AndroidRuntime: line two',
    ].join('\n'),
  })
  assert.deepEqual(format(Buffer.alloc(0)), { status: 'O', truncated: false, text: '' })
  assert.deepEqual(format(Buffer.alloc(0), { truncated: true }), { status: 'O', truncated: true, text: '' })
  assert.equal(format(record('x', { owner: 10210 })).status, 'U')
  assert.equal(format(record('x', { buffer: 3 })).status, 'U')
  const oldFormat = record('x')
  oldFormat.writeUInt16LE(24, 2)
  for (const bad of [oldFormat, record('x').subarray(0, -1),
    record('x', { nanos: 1000000000 }), Buffer.from('PRIVATE: command failed')]) {
    assert.equal(format(bad).status, 'M')
  }
  assert.equal(format(record('A\x1b[0m\u0085\u2028\u2066z', { tag: 'T\x1b', seconds: 0, nanos: 0 })).text,
    '00:00:00.000Z 2701:2702 I/T : A [0m   z')

  const many = Buffer.concat(Array.from({ length: 130 }, (_, i) =>
    record('line', { pid: 1000 + i, seconds: 0, nanos: 0, tag: 'T' })))
  const recent = format(many)
  assert.equal(recent.status, 'O')
  assert.equal(recent.truncated, true)
  const lines = recent.text.split('\n')
  assert.equal(lines.length, 120)
  assert.match(lines[0], / 1010:2702 I\/T: line$/)
  assert.match(lines.at(-1), / 1129:2702 I\/T: line$/)
  assert.equal(format(many, { truncated: true }).truncated, true)

  const large = format(Buffer.concat(Array.from({ length: 60 },
    () => record('漢'.repeat(1000), { seconds: 0, nanos: 0 }))))
  assert.equal(large.status, 'O')
  assert.equal(large.truncated, true)
  assert.ok(large.text.length > 0)
  assert.ok(Buffer.byteLength(large.text) <= 65536)
})
