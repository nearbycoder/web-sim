import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeHostedCore from '../runtime/wasm/ios-hosted-core.mjs'
import { hostedHost, hostedReceiver } from '../runtime/ios/hosted.mjs'
import { serviceHost } from '../runtime/ios/services.mjs'

const root = new URL('../', import.meta.url)
const read = path => readFileSync(new URL(path, root), 'utf8')

test('ios-hosted-core is a generated pure-Blood zero-import Wasm engine', async () => {
  const pkg = 'blood/ios-hosted-core/'
  for (const file of ['package.blood', 'abi.json', 'src/lib.blood', 'src/lib_tests.blood']) {
    assert.ok(existsSync(new URL(pkg + file, root)), `${pkg + file} must exist`)
  }
  const source = read(pkg + 'src/lib.blood')
  const tests = read(pkg + 'src/lib_tests.blood')
  const manifest = read(pkg + 'package.blood')
  const abi = JSON.parse(read(pkg + 'abi.json'))
  const generated = read('runtime/wasm/ios-hosted-core.mjs')

  assert.doesNotMatch(source, /std\.Unsafe|\bUnsafe\b|extern\s+service|\bextern\b/)
  assert.doesNotMatch(manifest, /ld_flags|Link\s*\{/)
  assert.doesNotMatch(source + tests + manifest + JSON.stringify(abi), /ld_flags/)
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.ws, null)
  assert.match(generated, /^\/\/ Generated from blood\/ios-hosted-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /export default bloodModule\(/)
  assert.ok(tests.includes('test "'))

  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module must embed Wasm bytes')
  const module = new WebAssembly.Module(Buffer.from(encoded[1], 'base64'))
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  const exported = new Set(WebAssembly.Module.exports(module).filter(e => e.kind === 'function').map(e => e.name))
  for (const spec of abi.exports) assert.ok(exported.has(spec.wasm ?? spec.name), spec.name)

  const core = makeHostedCore()
  for (const spec of abi.exports) assert.equal(typeof core[spec.name], 'function', spec.name)
  assert.equal(core.blood, true)
})

test('payload normalization, bitmasks and state machines match bridge contracts', () => {
  const core = makeHostedCore()
  assert.equal(core.is_finite(1.5), true)
  assert.equal(core.is_finite(Number.NaN), false)
  assert.equal(core.is_finite(Number.POSITIVE_INFINITY), false)
  assert.equal(core.finite_or_zero(Number.NaN), 0)
  assert.equal(core.finite_or_zero(Number.NEGATIVE_INFINITY), 0)
  assert.equal(core.finite_or_zero(2.5), 2.5)
  assert.equal(core.clamp_finite(3, 0, 1), 1)
  assert.equal(core.clamp_finite(-3, 0, 1), 0)

  assert.equal(core.float_bits(0), 0)
  assert.equal(core.float_bits(-0), 0x80000000)
  assert.equal(core.float_bits(1), 0x3f800000)
  assert.equal(core.float_bits(-2.5), 0xc0200000)
  assert.equal(core.float_bits(0.1), 0x3dcccccd)
  assert.equal(core.float_bits(1e39), 0x7f800000)
  assert.equal(core.float_bits(Number.NaN), 0)

  assert.equal(core.line_plan('', 0), 0)
  assert.equal(core.line_plan('abc', 0), 0)
  assert.equal(core.line_plan('abc', 1), 3 * 4294967296 + 3)
  const lf = core.line_plan('abc\ndef', 0)
  assert.equal(Math.floor(lf / 4294967296), 3)
  assert.equal(lf % 4294967296, 4)
  const crlf = core.line_plan('a\r\nb', 0)
  assert.equal(Math.floor(crlf / 4294967296), 1)
  assert.equal(crlf % 4294967296, 3)
  assert.equal(core.block_size_valid(31), false)
  assert.equal(core.block_size_valid(32), true)
  assert.equal(core.block_size_valid(65536), true)
  assert.equal(core.block_size_valid(65537), false)

  assert.ok(core.class_role_mask('UIView') & 1)
  assert.ok(core.class_role_mask('UIScrollView') & 8)
  assert.ok(core.class_role_mask('UITapGestureRecognizer') & 2)
  assert.ok(core.class_role_mask('CATextLayer') & 64)
  assert.ok(core.class_role_mask('WKWebView') & 1024)
  assert.ok(core.class_role_mask('PKCanvasView') & 2048)
  assert.equal(core.class_role_mask('NSString'), 0)
  assert.equal(core.trait_mask('isHeader'), 2)
  assert.equal(core.trait_mask('isImage'), 32)
  assert.equal(core.trait_mask('searchField'), 16)
  assert.equal(core.role_mask('normal'), 1)
  assert.equal(core.role_mask('destructive'), 2)
  assert.equal(core.role_mask('cancel'), 4)
  assert.equal(core.button_role_mask(1), 2)
  assert.equal(core.button_role_mask(2), 4)
  assert.equal(core.view_kind_mask('secure'), 1024)

  assert.equal(core.permission_next(0, 0), 7)
  assert.equal(core.permission_next(7, 1), 2)
  assert.equal(core.permission_next(7, 2), 1)
  assert.equal(core.permission_next(2, 7), 1)
  assert.equal(core.permission_next(2, 3), 3)
  assert.equal(core.permission_next(3, 4), 0)
  assert.equal(core.permission_allowed(2), true)
  assert.equal(core.permission_allowed(4), true)
  assert.equal(core.permission_allowed(1), false)
  assert.equal(core.permission_should_prompt(0), true)
  assert.equal(core.permission_should_prompt(1), false)
  assert.equal(core.permission_from_decision(1), 2)
  assert.equal(core.permission_from_decision(0), 1)
  assert.equal(core.permission_name(2), 'granted')
  assert.equal(core.permission_name(7), 'pending')

  assert.equal(core.status_next(0, 0), 1)
  assert.equal(core.status_next(1, 1), 2)
  assert.equal(core.status_next(2, 2), 1)
  assert.equal(core.status_next(1, 3), 3)
  assert.equal(core.status_next(1, 4), 4)
  assert.equal(core.status_next(1, 5), 5)
  assert.equal(core.status_next(3, 0), 3)
  assert.equal(core.status_next(4, 6), 0)
  assert.equal(core.status_terminal(5), true)
  assert.equal(core.status_terminal(1), false)
  assert.equal(core.status_name(2), 'paused')
})

test('notification, biometric and keychain policies match iOS simulation rules', () => {
  const core = makeHostedCore()
  assert.equal(core.notification_next(0, 0), 7)
  assert.equal(core.notification_allowed(2), true)
  assert.equal(core.notification_allowed(4), true)
  assert.equal(core.notification_allowed(5), true)
  assert.equal(core.notification_allowed(1), false)
  assert.equal(core.notification_disposition(1, 0, 0), 0)
  assert.equal(core.notification_disposition(2, 0, 0), 3)
  assert.equal(core.notification_disposition(2, 0, 1), 2)
  assert.equal(core.notification_disposition(2, 1, 1), 1)
  assert.equal(core.notification_disposition(4, 0, 1), 1)
  assert.equal(core.notification_delivery_status(0, 1), 4)
  assert.equal(core.notification_delivery_status(1, 1), 0)
  assert.equal(core.notification_delivery_status(1, 0), 1)
  assert.equal(core.notification_content_present(0, 0, 0, 1), true)
  assert.equal(core.notification_content_present(0, 0, 0, 0), false)
  assert.equal(core.notification_badge_value(-5), 0)
  assert.equal(core.notification_badge_value(12), 12)
  assert.equal(core.notification_badge_value(1000000), 999999)

  assert.equal(core.biometric_kind('touch_id'), 1)
  assert.equal(core.biometric_kind('faceid'), 2)
  assert.equal(core.biometric_kind('opticid'), 4)
  assert.equal(core.biometric_kind('none'), 0)
  assert.equal(core.biometric_policy_code(1, 2, 0, 1), 0)
  assert.equal(core.biometric_policy_code(0, 2, 0, 1), 7)
  assert.equal(core.biometric_policy_code(1, 0, 0, 1), 6)
  assert.equal(core.biometric_policy_code(1, 2, 1, 1), 10)
  assert.equal(core.biometric_policy_code(1, 2, 0, 0), 1004)
  assert.equal(core.biometric_result_code(1, 0), 0)
  assert.equal(core.biometric_result_code(0, 0), 1)
  assert.equal(core.biometric_result_code(1, 1), 2)
  assert.equal(core.biometric_next(0, 0), 1)
  assert.equal(core.biometric_next(1, 1), 2)
  assert.equal(core.biometric_next(1, 2), 3)
  assert.equal(core.biometric_next(1, 3), 4)
  assert.equal(core.biometric_next(1, 4), 5)
  assert.equal(core.biometric_next(5, 5), 0)

  assert.equal(core.keychain_class_valid(4), true)
  assert.equal(core.keychain_class_valid(5), false)
  assert.equal(core.keychain_access_allowed(0, 0, 1, 0), true)
  assert.equal(core.keychain_access_allowed(0, 1, 1, 1), false)
  assert.equal(core.keychain_access_allowed(1, 1, 1, 1), true)
  assert.equal(core.keychain_access_allowed(2, 1, 0, 0), true)
  assert.equal(core.keychain_access_allowed(3, 1, 1, 0), true)
  assert.equal(core.keychain_access_allowed(3, 0, 0, 1), false)
  assert.equal(core.keychain_sync_allowed(0, 1), true)
  assert.equal(core.keychain_sync_allowed(4, 1), false)
  assert.equal(core.keychain_sync_allowed(4, 0), true)
  assert.equal(core.keychain_policy(0, 0, 0, 0, 1, 0), 0)
  assert.equal(core.keychain_policy(6, 0, 0, 0, 1, 0), 1)
  assert.equal(core.keychain_policy(0, 4, 1, 0, 1, 0), 2)
  assert.equal(core.keychain_policy(0, 0, 0, 1, 1, 0), 3)
})

test('hosted bridge files route normalization and bitmasks through ios-hosted-core', () => {
  const hosted = read('runtime/ios/hosted.mjs')
  const services = read('runtime/ios/services.mjs')
  assert.match(hosted, /from '\.\.\/wasm\/ios-hosted-core\.mjs'/)
  assert.match(hosted, /hostedCore\.class_role_mask\(/)
  assert.match(hosted, /hostedCore\.finite_or_zero\(/)
  assert.match(hosted, /hostedCore\.float_bits\(/)
  assert.match(services, /from '\.\.\/wasm\/ios-hosted-core\.mjs'/)
  assert.match(services, /hostedCore\.block_size_valid\(/)
  assert.match(services, /hostedCore\.line_plan\(/)

  assert.equal(hostedReceiver('UITapGestureRecognizer'), true)
  assert.equal(hostedReceiver('UIWindow'), true)
  assert.equal(hostedReceiver('NSString'), false)

  const registers = []
  let doubleValue
  const fakeGuest = {
    objName: () => 'UIView',
    double: (_index, value) => { doubleValue = value },
    reg: (name, value) => registers.push([name, value]),
  }
  const values = [Number.NaN, -2.5]
  const host = hostedHost(fakeGuest, value => value, i => values[i])
  assert.equal(host.view_class(0), true)
  host.return_double_ref(0)
  assert.equal(doubleValue, 0)
  host.return_float_ref(1)
  assert.deepEqual(registers, [['S0', 3223322624n]])

  const stream = {
    chunks: [new TextEncoder().encode('one\r\ntwo\nthree')],
    offset: 0,
    lineBytes: null,
  }
  const service = serviceHost({}, value => value, () => stream)
  assert.equal(service.stream_take_line(0, false), 'one')
  assert.equal(service.stream_take_line(0, false), 'two')
  assert.equal(service.stream_take_line(0, false), 0)
  assert.equal(service.stream_take_line(0, true), 'three')
  assert.equal(stream.lineBytes, null)
})

test('ios-hosted-core test file path is stable for wave 3 verification', () => {
  assert.equal(fileURLToPath(new URL('tests/blood-w3-ios-hosted-core.test.mjs', root)), fileURLToPath(import.meta.url))
})
