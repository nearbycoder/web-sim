import assert from 'node:assert/strict'
import { createHash, X509Certificate } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import tls from 'node:tls'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeAndroidIssuers from '../runtime/wasm/android-issuers.mjs'
import { publicIssuers } from '../runtime/android/issuers.mjs'
import { browserIntent } from '../runtime/android/browser.mjs'
import { authExpectation, matchesAuthCallback } from '../runtime/auth-return.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const engine = makeAndroidIssuers({})
const encoder = new TextEncoder()
const bytes = value => encoder.encode(value)

const NON_CA_HEX = '3082012d30820116a003020102020102300d06092a864886f70d01010b050030143112301006035504030c095465737420526f6f74301e170d3235303130313030303030305a170d3335303130313030303030305a30143112301006035504030c095465737420526f6f743081a1300d06092a864886f70d010101050003818f003082010a0282010100abababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababab0203010001a30d300b30090603551d1304023000300d06092a864886f70d01010b050003020001'

function packList(list) {
  const items = Array.from(list, value => bytes(value))
  let total = 4
  for (const item of items) total += 4 + item.length
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  view.setUint32(0, items.length)
  let at = 4
  for (const item of items) {
    view.setUint32(at, item.length)
    at += 4
    out.set(item, at)
    at += item.length
  }
  return out
}

function packRoutes(routes) {
  const fields = []
  for (const route of routes) {
    for (const value of [route.scheme, route.host, route.path, route.activity]) {
      if (value === undefined) {
        const out = new Uint8Array(4)
        new DataView(out.buffer).setUint32(0, 0xFFFFFFFF)
        fields.push(out)
      } else {
        const data = bytes(value)
        const out = new Uint8Array(4 + data.length)
        new DataView(out.buffer).setUint32(0, data.length)
        out.set(data, 4)
        fields.push(out)
      }
    }
  }
  let total = 4
  for (const field of fields) total += field.length
  const out = new Uint8Array(total)
  new DataView(out.buffer).setUint32(0, routes.length)
  let at = 4
  for (const field of fields) {
    out.set(field, at)
    at += field.length
  }
  return out
}

test('android-issuers is a pure zero-unsafe, zero-import Wasm package', () => {
  const pkg = readFileSync(resolve(root, 'blood/android-issuers/package.blood'), 'utf8')
  const source = readFileSync(resolve(root, 'blood/android-issuers/src/lib.blood'), 'utf8')
  const tests = readFileSync(resolve(root, 'blood/android-issuers/src/lib_tests.blood'), 'utf8')
  const abi = JSON.parse(readFileSync(resolve(root, 'blood/android-issuers/abi.json'), 'utf8'))
  const wasm = resolve(root, 'runtime/wasm/android-issuers.mjs')
  assert.ok(existsSync(wasm), 'run node scripts/compile-blood.mjs android-issuers first')
  assert.equal(abi.name, 'android-issuers')
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.ws, null)
  assert.ok(abi.scratchBytes >= 1 << 20)
  assert.ok(abi.outBytes >= 1 << 20)
  assert.match(pkg, /name:\s*"android-issuers"/)
  assert.doesNotMatch(pkg, /ld_flags|--allow-undefined|--export-memory/)
  assert.doesNotMatch(source, /std\.Unsafe|\bextern\b/)
  assert.doesNotMatch(tests, /std\.Unsafe|\bextern\b/)
  assert.match(tests, /test "DER framing parsing base64 and SHA-256"/)
  assert.ok((tests.match(/^test "/gm) ?? []).length >= 5)

  const generated = readFileSync(wasm, 'utf8')
  assert.match(generated, /\/\/ Generated from blood\/android-issuers\//)
  assert.match(generated, /"imports":\[\]/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded)
  const module = new WebAssembly.Module(Buffer.from(encoded[1], 'base64'))
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  const exports = new Set(WebAssembly.Module.exports(module).filter(row => row.kind === 'function').map(row => row.name))
  for (const name of [
    'der_valid', 'der_parse', 'base64_encode', 'sha256_hex', 'pin_valid',
    'certificate_valid', 'certificate_ca', 'certificate_self_issued', 'certificate_summary',
    'certificate_pin', 'certificate_pin_matches', 'pem_issuer_entry',
    'issuers_match', 'issuers_encode', 'public_issuers',
    'android_target', 'browser_target', 'custom_tab_target', 'browser_intent', 'browser_accept',
  ]) assert.ok(exports.has(name), `missing Wasm export ${name}`)
  assert.equal(engine.blood, true)
  assert.equal(typeof engine.browser_intent, 'function')
})

test('DER framing, parsing, base64 and SHA-256 helpers', () => {
  const nested = Buffer.from('30160201050403616263a0080c03e2988302017f0c024869', 'hex')
  assert.equal(engine.der_valid(nested), true)
  const tree = JSON.parse(engine.der_parse(nested))
  assert.equal(tree.tag, 16)
  assert.equal(tree.class, 0)
  assert.equal(tree.constructed, true)
  assert.equal(tree.length, 22)
  assert.equal(tree.value, '0201050403616263a0080c03e2988302017f0c024869')
  assert.equal(tree.children.length, 4)
  assert.equal(tree.children[0].tag, 2)
  const highTag = Buffer.from('1f2000', 'hex')
  assert.equal(engine.der_valid(highTag), true)
  assert.equal(JSON.parse(engine.der_parse(highTag)).tag, 32)
  const longOctet = Buffer.concat([Buffer.from([0x04, 0x81, 0x80]), Buffer.alloc(128, 0x41)])
  assert.equal(engine.der_valid(longOctet), true)
  assert.equal(JSON.parse(engine.der_parse(longOctet)).length, 128)

  for (const hex of ['', '02', '30010201', '300080', '308100', '3082008000', '02010500', '0402aa', '3003020105ff']) {
    const data = Buffer.from(hex, 'hex')
    assert.equal(engine.der_valid(data), false, hex)
    assert.equal(engine.der_parse(data), '', hex)
  }
  assert.equal(engine.base64_encode(bytes('')), '')
  assert.equal(engine.base64_encode(new Uint8Array([0xff, 0x00, 0xfe])), '/wD+')
  assert.equal(engine.base64_encode(bytes('hello world')), 'aGVsbG8gd29ybGQ=')
  assert.equal(engine.sha256_hex(bytes('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  assert.equal(engine.sha256_hex(bytes('')), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
})

test('certificate subjects, CA constraints, PEM entries and pinning match Node roots', () => {
  const bundled = tls.rootCertificates
  const encoded = engine.issuers_encode(packList(bundled))
  const lines = encoded.split('\n')
  assert.equal(lines.length, bundled.length)
  for (let i = 0; i < bundled.length; i++) {
    const cert = new X509Certificate(bundled[i])
    const der = cert.raw
    assert.equal(lines[i], der.toString('base64'))
    assert.equal(engine.certificate_valid(der), true)
    assert.equal(engine.certificate_ca(der), true)
    assert.equal(engine.certificate_self_issued(der), true)
    const summary = JSON.parse(engine.certificate_summary(der))
    assert.equal(summary.valid, true)
    assert.equal(summary.version, 3)
    assert.equal(summary.ca, true)
    assert.equal(summary.selfIssued, true)
    assert.equal(summary.rawLength, der.length)
    assert.equal(summary.issuer, summary.subject)
    assert.equal(engine.pem_issuer_entry(Buffer.from(bundled[i])), der.toString('base64'))
    const spki = cert.publicKey.export({ type: 'spki', format: 'der' })
    const pin = 'sha256/' + createHash('sha256').update(spki).digest('base64')
    assert.equal(engine.certificate_pin(der), pin)
    assert.equal(engine.pin_valid(bytes(pin)), true)
    assert.equal(engine.certificate_pin_matches(der, bytes(pin)), true)
    assert.equal(engine.certificate_pin_matches(der, bytes('sha256/' + 'A'.repeat(43) + '=')), false)
  }
  const root = new X509Certificate(bundled[0]).raw
  const tampered = Buffer.concat([root, Buffer.from([0])])
  assert.equal(engine.certificate_valid(tampered), false)
  assert.equal(JSON.parse(engine.certificate_summary(tampered)).valid, false)
  assert.equal(engine.certificate_pin(tampered), '')
  assert.equal(engine.pin_valid(bytes('sha256/AAAA')), false)
  assert.equal(engine.pin_valid(bytes('sha1/' + 'A'.repeat(27) + '=')), false)

  const nonCa = Buffer.from(NON_CA_HEX, 'hex')
  assert.equal(engine.certificate_valid(nonCa), true)
  assert.equal(engine.certificate_ca(nonCa), false)
  assert.equal(engine.certificate_self_issued(nonCa), true)
  assert.equal(engine.pem_issuer_entry(Buffer.from('-----BEGIN CERTIFICATE-----\n' + nonCa.toString('base64') + '\n-----END CERTIFICATE-----\n')), '')
  assert.equal(engine.pem_issuer_entry(bytes('not a pem')), '')
  assert.equal(engine.certificate_valid(Buffer.from('3000', 'hex')), false)
})

test('public issuer list validation is order independent and rejects store mismatches', () => {
  const bundled = tls.rootCertificates
  const packed = packList(bundled)
  const reverse = packList([...bundled].reverse())
  assert.equal(engine.issuers_match(packed, reverse), true)
  assert.deepEqual(engine.public_issuers(packed, reverse), engine.issuers_encode(packed))
  for (const different of [
    [],
    bundled.slice(1),
    [...bundled, 'custom'],
    ['custom', ...bundled.slice(1)],
    [bundled[1], ...bundled.slice(1)],
  ]) {
    assert.equal(engine.issuers_match(packed, packList(different)), false)
    assert.equal(engine.public_issuers(packed, packList(different)), '')
  }
  assert.equal(engine.issuers_encode(packList([bundled[0], bundled[0]])), '')
  const nonCaPem = '-----BEGIN CERTIFICATE-----\n' +
    Buffer.from(NON_CA_HEX, 'hex').toString('base64') + '\n-----END CERTIFICATE-----\n'
  assert.equal(engine.issuers_encode(packList([bundled[0], nonCaPem])), '')

  const expected = bundled.map(pem => new X509Certificate(pem).raw.toString('base64'))
  assert.deepEqual(publicIssuers([...bundled].reverse()), expected)
  assert.ok(Object.isFrozen(publicIssuers(bundled)))
  assert.equal(publicIssuers([]), undefined)
  assert.equal(publicIssuers(bundled.slice(1)), undefined)
  assert.equal(publicIssuers([...bundled, 'custom']), undefined)
})

test('browser and custom-tab URL normalization matches the host URL parser', () => {
  const reference = raw => {
    if (!/^https:\/\//i.test(raw) || /[\\\x00-\x20\x7f]/.test(raw) || !URL.canParse(raw)) return ''
    const url = new URL(raw)
    if (url.username || url.password || url.protocol !== 'https:') return ''
    return url.href
  }
  const samples = [
    'https://example.invalid/page',
    'HTTPS://Example.COM:443/a/../b',
    'https://example.com/',
    'https://example.com/a//b/',
    'https://example.com/a/%2e%2e/b',
    'https://example.com/a%20b?q=a%20b#f%20g',
    'https://example.com/?',
    'https://example.com/#',
    'https://example.com/|^',
    'https://example.com/a?q=' + "'" + '&x=1#f=1',
    'https://example.com:8443/x',
    'https://[2001:DB8::1]:443/x',
    'https://example.com/%41%2f%7e',
    'https://example.com/a/./b/../c',
    'https://example.com/ö?q=✓#λ',
    'http://example.invalid',
    'https://user:pass@example.invalid/',
    'file:///tmp/test',
    'javascript:alert(1)',
    'https://example.com/a b',
    'https://example.com/a\\b',
    'https://example.com/a\nb',
    'https://example.com/a\x7fb',
    'https://',
    'sample://callback/result',
    'https://example.com:abc/',
    'https://example.com:99999/',
  ]
  for (const raw of samples) {
    const want = reference(raw)
    assert.equal(engine.browser_target(bytes(raw)), want, raw)
    assert.equal(engine.custom_tab_target(bytes(raw)), want, raw)
  }
  const base = bytes('https://example.com/a/b')
  assert.equal(engine.android_target(bytes('https://example.com/a'), new Uint8Array()), 'https://example.com/a')
  assert.equal(engine.android_target(bytes('HTTPS://Example.COM:443/a/../b'), new Uint8Array()), 'https://example.com/b')
  assert.equal(engine.android_target(bytes('../next?q=a b'), base), '')
  assert.equal(engine.android_target(bytes('./next'), base), 'https://example.com/a/next')
  for (const bad of [
    '',
    'http://example.com/a',
    'https://example.com/a b',
    'https://example.com/a\\b',
    'https://example.com/a\nb',
    'https://user:pass@example.com/a',
    'https://user@example.com/a',
    'mailto:a@example.com',
    'https://example.com/' + 'a'.repeat(9000),
  ]) assert.equal(engine.android_target(bytes(bad), new Uint8Array()), '', bad)
})

const route = { scheme: 'sample', host: 'callback', path: '/result', activity: 'Probe$Receive' }
const target = 'sample://callback/result'
const authRequest = 'https://example.invalid/start?' + new URLSearchParams({
  redirect_uri: target,
  client_id: 'sample',
  response_type: 'code',
  state: 'test-state',
  code_challenge: 'a'.repeat(43),
  code_challenge_method: 'S256',
})
const denial = target + '?state=test-state&error=access_denied'

function oldBrowserIntent(raw, routes = []) {
  if (!/^https:\/\//i.test(raw) || /[\\\x00-\x20\x7f]/.test(raw) || !URL.canParse(raw)) return
  const url = new URL(raw)
  if (url.username || url.password || url.protocol !== 'https:') return
  const query = url.searchParams
  const request = { type: 'external', url: url.href }
  if (!query.has('redirect_uri')) return { request }
  const redirectTarget = query.get('redirect_uri')
  if (!redirectTarget || !URL.canParse(redirectTarget) || /[\\\x00-\x20\x7f]/.test(redirectTarget)) return
  const redirect = new URL(redirectTarget)
  const scheme = redirect.protocol.slice(0, -1)
  if (['http', 'https'].includes(scheme)) return { request }
  if (['data', 'file', 'blob', 'javascript', 'about', 'ftp', 'ws', 'wss', 'intent', 'content'].includes(scheme) ||
      !redirect.hostname || redirect.username || redirect.password || redirect.port ||
      redirectTarget !== scheme + '://' + redirect.host + redirect.pathname) return
  for (const field of ['redirect_uri', 'state', 'response_type', 'client_id', 'code_challenge', 'code_challenge_method']) {
    if (query.getAll(field).length !== 1 || !query.get(field)) return
  }
  if (query.get('response_type') !== 'code' || query.get('code_challenge_method') !== 'S256') return
  const candidates = routes.filter(item => item.scheme === scheme && item.host === redirect.hostname &&
    (item.path === undefined || item.path === redirect.pathname))
  if (candidates.length !== 1) return
  const activity = candidates[0].activity
  const callback = { scheme, host: redirect.hostname, path: redirect.pathname }
  const expected = authExpectation(url, callback)
  return {
    request: { ...request, type: 'authentication', callback },
    accept(value) {
      if (typeof value !== 'string' || value.length > 8192 || /[\\\x00-\x20\x7f]/.test(value) ||
          !value.startsWith(redirectTarget + '?') || !URL.canParse(value)) return
      const result = new URL(value)
      if (result.hash || result.searchParams.get('state') !== expected.state ||
          !matchesAuthCallback(expected, value)) return
      return { activity, url: result.href }
    },
  }
}

test('browser intent classification and callbacks match the established policy', () => {
  assert.deepEqual(JSON.parse(engine.browser_intent(bytes('https://example.invalid/page'), packRoutes([]))), {
    type: 'external', url: 'https://example.invalid/page',
  })
  assert.equal(engine.browser_intent(bytes('https://example.invalid/page'), packRoutes([])).includes('external'), true)
  for (const raw of [
    'http://example.invalid', 'https://user:pass@example.invalid/', 'file:///tmp/test',
    'javascript:alert(1)', 'https://example.invalid/\\test', 'https://example.invalid/\ntest',
    'https://', 'sample://callback/result',
  ]) assert.equal(browserIntent(raw), undefined, raw)
  for (const routes of [[], [route, route], [{ ...route, path: '/wrong' }], [{ ...route, scheme: 'another' }]]) {
    assert.equal(browserIntent(authRequest, routes), undefined)
  }
  for (const raw of [
    authRequest + '&state=other',
    authRequest.replace('S256', 'plain'),
    authRequest.replace('test-state', ''),
    authRequest.replace('sample%3A', 'file%3A'),
    authRequest.replace('result', 'result%23fragment'),
  ]) assert.equal(browserIntent(raw, [route]), undefined, raw)

  const pending = browserIntent(authRequest, [route])
  assert.equal(pending.request.type, 'authentication')
  assert.deepEqual(pending.request.callback, { scheme: 'sample', host: 'callback', path: '/result' })
  assert.deepEqual(pending.accept(denial), { activity: route.activity, url: denial })
  for (const raw of [
    undefined,
    denial.replace('test-state', 'stale'),
    denial.replace('callback', 'other'),
    denial.replace('result', 'result/other'),
    denial + '&code=duplicate',
    denial + '&state=test-state',
    denial + '#other',
    target + '?state=test-state',
    denial + '&x=' + 'a'.repeat(8192),
  ]) assert.equal(pending.accept(raw), undefined, String(raw))

  const requestCases = [
    'https://example.invalid/start?' + new URLSearchParams({
      redirect_uri: target, client_id: 'sample', response_type: 'code', state: 'test-state',
      code_challenge: 'a'.repeat(43), code_challenge_method: 'S256',
    }),
  ]
  for (const change of [
    { redirect_uri: 'http://example.com/cb' },
    { redirect_uri: 'https://example.com/cb' },
    { redirect_uri: 'sample://callback/result#f' },
    { redirect_uri: 'sample://Callback/Result' },
    { redirect_uri: 'sample://callback:8080/result' },
    { redirect_uri: 'sample://user@callback/result' },
    { redirect_uri: 'sample://callback/a/../result' },
    { redirect_uri: 'sample://callback/result?' },
    { redirect_uri: 'sample://callback/result?x=1' },
    { state: '' },
    { response_type: 'token' },
    { code_challenge_method: 'plain' },
  ]) {
    const raw = 'https://example.invalid/start?' + new URLSearchParams({
      redirect_uri: target, client_id: 'sample', response_type: 'code', state: 'test-state',
      code_challenge: 'a'.repeat(43), code_challenge_method: 'S256', ...change,
    })
    requestCases.push(raw)
  }
  requestCases.push('https://example.invalid/start?' + new URLSearchParams({
    redirect_uri: target, client_id: 'sample', response_type: 'code', state: 'a',
    code_challenge: 'a'.repeat(43), code_challenge_method: 'S256',
  }) + '&state=test-state')
  requestCases.push('HTTPS://EXAMPLE.invalid/start?' + new URLSearchParams({
    redirect_uri: target, client_id: 'sample', response_type: 'code', state: 'test-state',
    code_challenge: 'a'.repeat(43), code_challenge_method: 'S256',
  }))
  requestCases.push('https://example.invalid/start?' + new URLSearchParams({
    redirect_uri: target, client_id: 'sample', response_type: 'code', state: 'test-state',
    code_challenge: 'a'.repeat(43), code_challenge_method: 'S256',
  }) + '#frag')
  requestCases.push('https://example.invalid/start?' + new URLSearchParams({
    redirect_uri: 'Sample://callback/result', client_id: 'sample', response_type: 'code', state: 'test-state',
    code_challenge: 'a'.repeat(43), code_challenge_method: 'S256',
  }))

  const routeSets = [
    [],
    [route],
    [route, route],
    [{ ...route, path: undefined }],
    [{ ...route, scheme: 'another' }],
  ]
  const observed = value => value ? JSON.stringify({ request: value.request }) : ''
  for (const raw of requestCases) {
    for (const routes of routeSets) {
      const actual = browserIntent(raw, routes)
      const expected = oldBrowserIntent(raw, routes)
      assert.equal(observed(actual), observed(expected), raw)
      if (actual?.request.type === 'authentication' && expected?.request.type === 'authentication') {
        for (const response of [
          denial,
          denial.replace('test-state', 'bad'),
          target + '?state=test-state&code=abc',
          target + '?state=test-state&code=',
          target + '?state=test-state&error=   ',
          target + '?state=test-state&code=abc&error=x',
          target + '?state=test-state&error=access_denied#',
          target + '?state=test-state&error=access_denied#x',
          denial + '&state=test-state',
          'sample://Callback/result?state=test-state&error=access_denied',
          'sample://callback/result?error=access_denied&state=test-state&x=1',
          denial + '&x=' + 'a'.repeat(8192),
        ]) {
          assert.deepEqual(actual.accept(response), expected.accept(response), `${raw} :: ${response}`)
        }
      }
    }
  }
  assert.equal(browserIntent(authRequest, [{ ...route, path: undefined }])?.request.type, 'authentication')
})
