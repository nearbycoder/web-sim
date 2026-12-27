// Wave 6: pure-Blood studio-device-xcode engine and Studio Apple device wiring.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeStudioDeviceXcode from '../runtime/wasm/studio-device-xcode.mjs'
import { generatedFiles, signing, validDevice } from '../studio/device/apple/project.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = resolve(root, 'blood/studio-device-xcode')
const core = makeStudioDeviceXcode({})
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const lint = JSON.parse(readFileSync(resolve(pkg, 'blood-lint.json'), 'utf8'))
const generatedPath = resolve(root, 'runtime/wasm/studio-device-xcode.mjs')
const generated = readFileSync(generatedPath, 'utf8')

test('studio-device-xcode is a pure zero-unsafe zero-import --opt s Blood Wasm package', t => {
  for (const file of ['package.blood', 'abi.json', 'blood-lint.json', 'src/lib.blood', 'src/lib_tests.blood']) {
    assert.ok(existsSync(resolve(pkg, file)), `missing ${file}`)
  }
  assert.match(manifest, /name:\s*"studio-device-xcode"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  const combined = source + '\n' + nativeTests
  assert.doesNotMatch(combined, /std\.Unsafe|\bUnsafe\b/)
  assert.doesNotMatch(combined, /\bextern\b/)
  assert.doesNotMatch(combined, /\bstatic\b/)
  assert.doesNotMatch(combined, /\blet\s+mut\b/)
  assert.doesNotMatch(combined, /needs\s*\{/)
  assert.match(source, /namespace studio_device_xcode;/)
  assert.deepEqual(lint.allow, ['bool_param_flag'])
  assert.ok((nativeTests.match(/^test "/gm) ?? []).length >= 8)

  assert.equal(abi.name, 'studio-device-xcode')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.scratchBytes, 2 * 1024 * 1024)
  assert.equal(abi.outBytes, 128 * 1024)
  const exported = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(exported.length, abi.exports.length)
  assert.ok(exported.length >= 40)
  for (const name of exported) assert.ok(abi.exports.some(spec => spec.name === name), `ABI missing ${name}`)
  for (const required of [
    'parse_devicectl_devices', 'parse_simctl_devices',
    'line_is_error', 'line_is_warning', 'diagnostic_kind',
    'scrub_paths', 'xcode_error_lines', 'xcode_warning_lines', 'xcode_error_detail',
    'valid_xcode_version', 'valid_ios_sdk', 'status_detail', 'status_unavailable_detail',
    'xcode_destination', 'signing_flags', 'xcode_build_args',
    'devicectl_timeout_args', 'devicectl_install_args', 'ssh_transport_args', 'runner_remote',
    'runner_header_valid', 'valid_status_device', 'valid_runner_request_chunk',
    'valid_runner_response_header_size', 'valid_device_id', 'valid_team_id', 'valid_host',
    'valid_xcode_name', 'valid_bundle_id', 'valid_executable_name',
    'valid_bundle_entry_key', 'valid_ios_archive_entry',
    'xcode_project_entry', 'xcode_scheme_entry', 'project_stem', 'scheme_name',
    'expected_scheme_path', 'is_signing_artifact', 'app_bundle_name',
    'device_name', 'device_eligible',
  ]) assert.ok(abi.exports.some(spec => spec.name === required), `missing export ${required}`)

  assert.match(generated, /^\/\/ Generated from blood\/studio-device-xcode\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  assert.match(generated, /"scratchBytes":2097152/)
  assert.match(generated, /"outBytes":131072/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  const binary = Buffer.from(encoded[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
  assert.equal(core.blood, true)
  assert.equal(core.raw.memory instanceof WebAssembly.Memory, true)
  for (const spec of abi.exports) assert.equal(typeof core[spec.name], 'function', `missing export ${spec.name}`)
  t.diagnostic(`studio-device-xcode.wasm ${binary.length} bytes, ${abi.exports.length} exports, ${(nativeTests.match(/^test "/gm) ?? []).length} native tests`)
})

test('device-list parsing, identifiers and bundle/project path validation match the Studio Apple contract', () => {
  assert.equal(core.valid_device_id('AB123456-1234-ABCD-1234-123456789DEF'), true)
  for (const id of ['', '-help', 'Test iPhone', 'phone;exit', 'abc\n123', 'abc_def', 'x'.repeat(129)]) {
    assert.equal(core.valid_device_id(id), false, id)
  }
  assert.equal(core.valid_team_id('ABCDE12345'), true)
  for (const team of ['', 'ABCDE1234', 'ABCDE123456', 'abcde12345', 'ABCDE1234 ']) {
    assert.equal(core.valid_team_id(team), false, team)
  }
  assert.equal(core.valid_host('studio-mac'), true)
  for (const host of ['', '-Fconfig', 'user@mac', 'mac:22', 'mac 2', 'mac;whoami', 'mac\narg']) {
    assert.equal(core.valid_host(host), false, host)
  }
  assert.equal(core.valid_xcode_name('DayMark'), true)
  for (const name of ['', '1DayMark', 'Day-Mark', 'Day.Mark', 'x'.repeat(68)]) {
    assert.equal(core.valid_xcode_name(name), false, name)
  }
  assert.equal(core.valid_bundle_id('dev.websim.daymark'), true)
  for (const id of ['daymark', 'dev..daymark', 'dev.daymark.', 'bad id', '', 'x'.repeat(151)]) {
    assert.equal(core.valid_bundle_id(id), false, id)
  }
  assert.equal(core.valid_executable_name('Product Name'), true)
  for (const name of ['', '.hidden', 'x/y', 'x\\y']) assert.equal(core.valid_executable_name(name), false, name)

  assert.equal(core.valid_bundle_entry_key('Payload/Product Name.app/Base.lproj/Title.strings'), true)
  for (const key of ['Payload/bad\\path', 'Payload/bad\npath', 'Payload/../outside', '/absolute']) {
    assert.equal(core.valid_bundle_entry_key(key), false, key)
  }
  assert.equal(core.is_signing_artifact('_CodeSignature'), true)
  assert.equal(core.is_signing_artifact('embedded.mobileprovision'), true)
  assert.equal(core.is_signing_artifact('Info.plist'), false)
  assert.equal(core.app_bundle_name('Product Name.app'), true)
  assert.equal(core.app_bundle_name('Product Name'), false)

  assert.equal(core.valid_ios_archive_entry('ios/Sources/main.m'), true)
  for (const path of ['android/Sources/main.m', 'ios/', 'ios/../outside', 'ios/Sources/', 'ios/Sources\\main.m']) {
    assert.equal(core.valid_ios_archive_entry(path), false, path)
  }
  assert.equal(core.xcode_project_entry('ios/DayMark.xcodeproj/project.pbxproj'), true)
  assert.equal(core.xcode_project_entry('ios/DayMark.xcodeproj/Other.pbxproj'), false)
  assert.equal(core.xcode_scheme_entry('ios/DayMark.xcodeproj/xcshareddata/xcschemes/DayMark.xcscheme'), true)
  assert.equal(core.xcode_scheme_entry('ios/DayMark.xcodeproj/xcshareddata/xcschemes/Other-Name.xcscheme'), false)
  assert.equal(core.project_stem('ios/DayMark.xcodeproj/project.pbxproj'), 'DayMark')
  assert.equal(core.project_stem('ios/bad name.xcodeproj/project.pbxproj'), '')
  assert.equal(core.scheme_name('ios/DayMark.xcodeproj/xcshareddata/xcschemes/DayMark.xcscheme'), 'DayMark')
  assert.equal(core.expected_scheme_path('DayMark', 'DayMark'),
    'ios/DayMark.xcodeproj/xcshareddata/xcschemes/DayMark.xcscheme')
  assert.equal(core.expected_scheme_path('DayMark', 'bad/name'), '')
})

test('device names, devicectl and simctl JSON parsing normalize Studio device lists', () => {
  assert.equal(core.device_name('  Test\u0001 iPhone \u007f '), 'Test iPhone')
  assert.equal(core.device_name('\u0000\u001f\u007f'), 'iPhone')
  assert.equal(core.device_name('x'.repeat(140)).length, 128)
  assert.equal(core.device_eligible('ABC-123', 'iPhone', 'iOS', 'physical', 'paired', 'connected'), true)
  assert.equal(core.device_eligible('ABC-123', 'iPad', 'iOS', 'physical', 'paired', 'connected'), false)
  assert.equal(core.device_eligible('ABC-123', 'iPhone', 'iOS', 'simulated', 'paired', 'connected'), false)
  assert.equal(core.device_eligible('ABC-123', 'iPhone', 'iOS', 'physical', 'unpaired', 'connected'), false)
  assert.equal(core.device_eligible('ABC-123', 'iPhone', 'iOS', 'physical', 'paired', 'unavailable'), false)

  const device = (identifier, name, extra = {}) => ({
    identifier,
    deviceProperties: { name },
    hardwareProperties: { reality: 'physical', deviceType: 'iPhone', platform: 'iOS', ...extra.hardware },
    connectionProperties: { tunnelState: 'connected', pairingState: 'paired', ...extra.connection },
  })
  const devicectl = core.parse_devicectl_devices(JSON.stringify({ devices: [
    device('AB123456-1234-ABCD-1234-123456789DEF', 'Test\u0001 iPhone'),
    device('offline', 'Offline', { connection: { tunnelState: 'unavailable' } }),
    device('unpaired', 'Unpaired', { connection: { pairingState: 'unpaired' } }),
    device('tablet', 'Tablet', { hardware: { deviceType: 'iPad' } }),
    device('sim', 'Sim', { hardware: { reality: 'simulated' } }),
    device('dup', 'First'),
    device('dup', 'Second'),
    device('second', ''),
  ] }))
  assert.deepEqual(JSON.parse(devicectl), [
    { id: 'AB123456-1234-ABCD-1234-123456789DEF', name: 'Test iPhone', emulator: false },
    { id: 'second', name: 'iPhone', emulator: false },
  ])
  assert.equal(core.parse_devicectl_devices(JSON.stringify({ info: { outcome: 'success' }, result: { devices: [] } })), '[]')
  assert.equal(core.parse_devicectl_devices('{}'), '')
  assert.equal(core.parse_devicectl_devices('not json'), '')

  const simctl = core.parse_simctl_devices(JSON.stringify({ devices: {
    'iOS 18.4': [
      { udid: 'SIM-1', isAvailable: true, deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16', state: 'Booted', name: 'iPhone 16' },
      { udid: 'SIM-2', isAvailable: false, deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16', state: 'Shutdown', name: 'Unavailable' },
      { udid: 'SIM-3', isAvailable: true, deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPad-10', state: 'Shutdown', name: 'iPad' },
      { udid: 'SIM-4', isAvailable: true, deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16', state: 'Shutdown', name: 'Phone Two' },
    ],
    'iOS 17.5': [
      { udid: 'SIM-1', isAvailable: true, deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16', state: 'Booted', name: 'Duplicate' },
    ],
  } }))
  assert.deepEqual(JSON.parse(simctl), [
    { id: 'SIM-1', name: 'iPhone 16', emulator: true, state: 'Booted', booted: true },
    { id: 'SIM-4', name: 'Phone Two', emulator: true, state: 'Shutdown', booted: false },
  ])
  assert.equal(core.parse_simctl_devices('{"devices":{}}'), '[]')
  assert.equal(core.parse_simctl_devices('{}'), '')
})

test('Xcode diagnostics, status, destination, flags and SSH formatting are pure Blood', () => {
  assert.equal(core.line_is_error('/tmp/ios/Sources/main.m:2:5: error: missing value'), true)
  assert.equal(core.line_is_error('error something'), true)
  assert.equal(core.line_is_error('terror: nope'), false)
  assert.equal(core.line_is_warning('warning: deprecated API'), true)
  assert.equal(core.line_is_warning('prewarning: no'), false)
  assert.equal(core.diagnostic_kind('error: boom'), 1)
  assert.equal(core.diagnostic_kind('warning: hm'), 2)
  assert.equal(core.diagnostic_kind('note: info'), 0)

  const raw = '/Users/u/proj/ios/Sources/UI/Title.h:3:1: warning: unused\n' +
    '/Users/u/proj/Tools/x: error: bad link\n' +
    'warning: no project\n' +
    '/Users/u/other/file.swift: error: elsewhere\nBuild failed\n'
  assert.deepEqual(JSON.parse(core.xcode_diagnostics_json(raw, '/Users/u/proj', '/Users/u')), {
    errors: ['Tools/x: error: bad link', '~/other/file.swift: error: elsewhere'],
    warnings: ['UI/Title.h:3:1: warning: unused', 'warning: no project'],
  })
  assert.equal(core.xcode_error_lines(raw, '/Users/u/proj', '/Users/u'),
    'Tools/x: error: bad link\n~/other/file.swift: error: elsewhere')
  assert.equal(core.xcode_warning_lines(raw, '/Users/u/proj', '/Users/u'),
    'UI/Title.h:3:1: warning: unused\nwarning: no project')
  assert.equal(core.xcode_error_detail(raw, '/Users/u/proj', '/Users/u'),
    'Tools/x: error: bad link\n~/other/file.swift: error: elsewhere')
  assert.equal(core.xcode_error_detail('  plain failure\n', '/tmp/proj', '/home/u'), 'plain failure')
  assert.equal(core.scrub_paths('ios/Sources/main.m:2:5: error: missing value\n', '/tmp/proj', '/home/u'),
    'ios/Sources/main.m:2:5: error: missing value\n')

  assert.equal(core.first_line_trimmed('Xcode 16.3\nBuild version 16E140\n'), 'Xcode 16.3')
  assert.equal(core.trimmed_text('  18.4  '), '18.4')
  assert.equal(core.valid_xcode_version('Xcode 16.3'), true)
  assert.equal(core.valid_xcode_version('Command Line Tools only'), false)
  assert.equal(core.valid_ios_sdk('18.4'), true)
  assert.equal(core.valid_ios_sdk('iOS 18.4'), false)
  assert.equal(core.status_detail('Xcode 16.3', '18.4'), 'Xcode 16.3 · iOS 18.4')
  assert.equal(core.status_unavailable_detail('Xcode 16.3 · iOS 18.4'),
    'Xcode 16.3 · iOS 18.4 · iPhone discovery unavailable')
  assert.equal(core.xcode_destination(), 'generic/platform=iOS')
  assert.deepEqual(JSON.parse(core.signing_flags(false, '')), [
    'CODE_SIGNING_ALLOWED=NO', 'CODE_SIGNING_REQUIRED=NO', 'CODE_SIGN_IDENTITY=',
  ])
  assert.deepEqual(JSON.parse(core.signing_flags(true, 'ABCDE12345')), [
    'CODE_SIGNING_ALLOWED=YES', 'CODE_SIGNING_REQUIRED=YES', 'CODE_SIGN_STYLE=Automatic',
    'CODE_SIGN_IDENTITY=Apple Development', 'DEVELOPMENT_TEAM=ABCDE12345',
  ])
  const packageArgs = JSON.parse(core.xcode_build_args(
    '/tmp/p/ios/DayMark.xcodeproj', 'DayMark', false, '', '/tmp/p/DerivedData', '/tmp/p/Products'))
  assert.deepEqual(packageArgs, [
    '-quiet', '-project', '/tmp/p/ios/DayMark.xcodeproj', '-scheme', 'DayMark',
    '-configuration', 'Release', '-sdk', 'iphoneos', '-destination', 'generic/platform=iOS',
    '-derivedDataPath', '/tmp/p/DerivedData', '-disableAutomaticPackageResolution', '-skipPackageUpdates',
    'CONFIGURATION_BUILD_DIR=/tmp/p/Products', 'ARCHS=arm64', 'ONLY_ACTIVE_ARCH=NO',
    'ENABLE_DEBUG_DYLIB=NO', 'CODE_SIGNING_ALLOWED=NO', 'CODE_SIGNING_REQUIRED=NO',
    'CODE_SIGN_IDENTITY=', 'build',
  ])
  const installArgs = JSON.parse(core.xcode_build_args(
    '/tmp/p/ios/DayMark.xcodeproj', 'DayMark', true, 'ABCDE12345', '/tmp/p/DerivedData', '/tmp/p/Products'))
  assert.ok(installArgs.includes('Debug'))
  assert.ok(installArgs.includes('DEVELOPMENT_TEAM=ABCDE12345'))
  assert.ok(installArgs.includes('CODE_SIGNING_ALLOWED=YES'))
  assert.deepEqual(JSON.parse(core.devicectl_timeout_args(90, '/tmp/devices.json')),
    ['--timeout', '90', '--json-output', '/tmp/devices.json'])
  assert.deepEqual(JSON.parse(core.devicectl_install_args('ABC-123', '/tmp/Product Name.app')),
    ['device', 'install', 'app', '--device', 'ABC-123', '/tmp/Product Name.app'])
  const ssh = JSON.parse(core.ssh_transport_args('studio-mac', core.runner_remote()))
  assert.equal(ssh.at(-3), '--')
  assert.equal(ssh.at(-2), 'studio-mac')
  assert.equal(ssh.at(-1), 'exec node "$HOME/.web-sim-studio/apple-runner.mjs"')
  assert.ok(ssh.includes('BatchMode=yes'))
  assert.ok(ssh.includes('StrictHostKeyChecking=yes'))
})

test('runner headers, framing bounds and Studio project helpers delegate to Blood', async () => {
  const status = JSON.stringify({
    version: 1, action: 'status', detail: 'Xcode 16.3 · iOS 18.4', size: 0,
    devices: [{ id: 'ABC-123', name: 'Test iPhone', emulator: false }],
  })
  assert.equal(core.runner_header_valid(status, 'status', 0), true)
  assert.equal(core.runner_header_valid(status, 'status', 1), false)
  assert.equal(core.runner_header_valid(status, 'package', 0), false)
  const duplicate = JSON.stringify({
    version: 1, action: 'status', detail: 'ok', size: 0,
    devices: [{ id: 'ABC-123', name: 'A', emulator: false }, { id: 'ABC-123', name: 'B', emulator: false }],
  })
  assert.equal(core.runner_header_valid(duplicate, 'status', 0), false)
  assert.equal(core.runner_header_valid(JSON.stringify({
    version: 1, action: 'package', error: 'failed', size: 0,
  }), 'package', 0), true)
  assert.equal(core.runner_header_valid(JSON.stringify({
    version: 1, action: 'package', detail: 'built', size: 22,
  }), 'package', 22), true)
  assert.equal(core.valid_status_device('ABC-123', 'Test iPhone', false), true)
  assert.equal(core.valid_status_device('ABC-123', 'Test iPhone', true), false)
  assert.equal(core.valid_runner_request_chunk(10, 4 * 1024 * 1024, 9, 10), true)
  assert.equal(core.valid_runner_request_chunk(10, 4 * 1024 * 1024, 8, 10), false)
  assert.equal(core.valid_runner_request_chunk(4 * 1024 * 1024 + 1, 4 * 1024 * 1024, -1, 4), false)
  assert.equal(core.valid_runner_response_header_size(64 * 1024, 64 * 1024), true)
  assert.equal(core.valid_runner_response_header_size(64 * 1024 + 1, 64 * 1024), false)

  assert.equal(validDevice('AB123456-1234-ABCD-1234-123456789DEF'), true)
  assert.equal(validDevice('-help'), false)
  assert.equal(validDevice({ id: 'AB123456' }), false)
  assert.deepEqual(signing('AB123456-1234-ABCD-1234-123456789DEF'), {
    device: 'AB123456-1234-ABCD-1234-123456789DEF',
  })
  assert.deepEqual(signing('AB123456-1234-ABCD-1234-123456789DEF', 'ABCDE12345'), {
    device: 'AB123456-1234-ABCD-1234-123456789DEF', team: 'ABCDE12345',
  })
  assert.throws(() => signing('bad id'), /device ID/)
  assert.throws(() => signing('AB123456', 'BAD'), /STUDIO_APPLE_TEAM/)
  const files = await generatedFiles({
    app: { name: 'Daymark', id: 'dev.websim.daymark' },
    ios: { 'main.m': '#import <UIKit/UIKit.h>\nint main() { return 0; }\n' },
    stem: 'Daymark',
    scheme: 'Daymark',
  })
  assert.equal(files.has('ios/Daymark.xcodeproj/xcshareddata/xcschemes/Daymark.xcscheme'), true)
  await assert.rejects(generatedFiles({
    app: { name: 'Daymark', id: 'dev.websim.daymark' },
    ios: { 'main.m': 'int main() { return 0; }\n' },
    stem: 'Daymark',
    scheme: 'Other',
  }), /scheme/)
})

test('all five Studio Apple modules are wired to the generated Blood engine', () => {
  const xcode = readFileSync(resolve(root, 'studio/device/apple/xcode.mjs'), 'utf8')
  const apple = readFileSync(resolve(root, 'studio/device/apple.mjs'), 'utf8')
  const command = readFileSync(resolve(root, 'studio/device/apple/command.mjs'), 'utf8')
  const runner = readFileSync(resolve(root, 'studio/device/apple/runner.mjs'), 'utf8')
  const project = readFileSync(resolve(root, 'studio/device/apple/project.mjs'), 'utf8')
  for (const [name, text] of [
    ['xcode.mjs', xcode], ['apple.mjs', apple], ['command.mjs', command],
    ['runner.mjs', runner], ['project.mjs', project],
  ]) {
    assert.match(text, /runtime\/wasm\/studio-device-xcode\.mjs/, name)
    assert.match(text, /makeStudioDeviceXcode\(\{\}\)/, name)
  }
  for (const call of [
    'parse_devicectl_devices', 'devicectl_timeout_args', 'devicectl_install_args',
    'first_line_trimmed', 'trimmed_text', 'valid_xcode_version', 'valid_ios_sdk',
    'status_detail', 'status_unavailable_detail', 'app_bundle_name', 'valid_executable_name',
    'valid_bundle_file_size', 'valid_bundle_entry_count', 'valid_bundle_entry_key',
    'is_signing_artifact', 'valid_ipa_size', 'xcode_build_args',
  ]) assert.match(xcode, new RegExp(`core\\.${call}\\(`), `xcode.mjs should call ${call}`)
  for (const call of [
    'runner_remote', 'valid_host', 'ssh_transport_args', 'valid_ios_archive_entry',
    'xcode_project_entry', 'xcode_scheme_entry', 'project_stem', 'scheme_name',
    'runner_header_valid', 'valid_ipa_size',
  ]) assert.match(apple, new RegExp(`core\\.${call}\\(`), `apple.mjs should call ${call}`)
  assert.match(command, /core\.xcode_error_detail\(/)
  assert.match(runner, /core\.valid_runner_request_chunk\(/)
  assert.match(runner, /core\.valid_runner_response_header_size\(/)
  for (const call of [
    'valid_device_id', 'valid_team_id', 'valid_xcode_name', 'valid_bundle_id',
    'expected_scheme_path',
  ]) assert.match(project, new RegExp(`core\\.${call}\\(`), `project.mjs should call ${call}`)

  assert.doesNotMatch(command, /replaceAll\(cwd|\\berror:/)
  assert.doesNotMatch(apple, /\/xcshareddata\/xcschemes\//)
  assert.doesNotMatch(project, /\/\^\[A-Za-z0-9\]|\[\^\/\]\+/)
  assert.doesNotMatch(xcode, /hardwareProperties|pairingState|tunnelState/)
})
