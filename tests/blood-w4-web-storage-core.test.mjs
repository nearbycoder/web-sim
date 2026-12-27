import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeWebStorageCore from '../runtime/wasm/web-storage-core.mjs'
import {
  corsOriginAllowed,
  headerNameAllowed,
  normalizeProxyRoute,
  retryBackoff,
  sanitizeNetworkEntry,
} from '../web/transport.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const core = makeWebStorageCore({})
const source = readFileSync(resolve(root, 'blood/web-storage-core/src/lib.blood'), 'utf8')
const tests = readFileSync(resolve(root, 'blood/web-storage-core/src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(root, 'blood/web-storage-core/package.blood'), 'utf8')
const abi = JSON.parse(readFileSync(resolve(root, 'blood/web-storage-core/abi.json'), 'utf8'))
const generatedPath = resolve(root, 'runtime/wasm/web-storage-core.mjs')
const generated = readFileSync(generatedPath, 'utf8')

test('web-storage-core is a pure zero-unsafe zero-import Blood Wasm engine', () => {
  assert.ok(existsSync(generatedPath))
  assert.match(manifest, /name:\s*"web-storage-core"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.doesNotMatch(source, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.doesNotMatch(tests, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.equal(abi.name, 'web-storage-core')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.ws.kind, 'bytes')
  assert.ok(abi.ws.count >= 1024 * 1024)
  const exported = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(exported.length, abi.exports.length)
  for (const name of exported) assert.ok(abi.exports.some(spec => spec.name === name), `ABI missing ${name}`)
  assert.equal((tests.match(/^test "/gm) ?? []).length, 7)
  assert.match(generated, /^\/\/ Generated from blood\/web-storage-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)[1]
  const binary = Buffer.from(encoded, 'base64')
  const module = new WebAssembly.Module(binary)
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
  assert.equal(core.blood, true)
  assert.ok(core.raw && typeof core.raw === 'object')
  assert.ok(core.bytes instanceof Uint8Array)
  assert.equal(core.bytes.length, abi.ws.count)
  for (const spec of abi.exports) assert.equal(typeof core[spec.name], 'function', spec.name)
})

test('scope, key, quota, LRU and chunk helpers match the storage contract', () => {
  assert.equal(core.valid_scope('profile', 'bundle', 'revision'), true)
  assert.equal(core.valid_scope('profile', 'bundle', ''), false)
  assert.equal(core.valid_field('preferences'), true)
  assert.equal(core.valid_field('Bad-Field'), false)
  assert.equal(core.is_key_field(''), true)
  assert.equal(core.scope_identity('p', 'b', 'r'), '["p","b","r"]')
  assert.equal(core.scope_key('a"b', 'c\\d', 'r'), '["a\\"b","c\\\\d","r"]')
  assert.equal(core.scope_hex(Uint8Array.of(0, 15, 255)), '000fff')
  assert.equal(core.hex_scope(Uint8Array.of(16, 32)), '1020')
  assert.equal(core.scope_equal(Uint8Array.of(1, 2), Uint8Array.of(1, 2)), true)
  assert.equal(core.same_scope(Uint8Array.of(1, 2), Uint8Array.of(1, 3)), false)
  assert.equal(core.default_fields(), 'preferences\0files\0keychain')
  assert.equal(core.record_footprint(100, 12), 112)
  assert.ok(core.key_sort_compare('alpha', 'beta') < 0)

  assert.equal(core.valid_base64('aGVsbG8='), true)
  assert.equal(core.valid_base64('bad!'), false)
  assert.equal(core.base64_encode(Uint8Array.of(0, 255, 254, 253)), 'AP/+/Q==')
  const decoded = core.base64_decode('AP/+/Q==')
  assert.equal(decoded, 4)
  assert.deepEqual([...core.bytes.slice(0, decoded)], [0, 255, 254, 253])

  assert.equal(core.is_quota_error('QuotaExceededError', NaN, '', ''), true)
  assert.equal(core.quota_error('', 22, '', ''), true)
  assert.equal(core.quota_error('', NaN, 'QUOTA_EXCEEDED_ERR', ''), true)
  assert.equal(core.quota_error('', NaN, '', 'Storage QUOTA reached'), true)
  assert.equal(core.quota_error('Error', 7, 'E_FAIL', 'denied'), false)
  assert.equal(core.quota_operation(''), 'save app data')
  assert.equal(core.quota_message('save app state'),
    'Guest storage quota exceeded while trying to save app state. Free device storage or clear unused app data, then retry.')
  assert.equal(core.quota_action(), 'Free device storage or export and clear unused app data, then retry.')
  assert.equal(core.quota_code(), 'STORAGE_QUOTA_EXCEEDED')
  assert.equal(core.quota_diagnostic_kind(), 'quota-exceeded')

  assert.equal(core.lru_over_capacity(4, 3), true)
  assert.equal(core.lru_capacity_ok(3, 3), true)
  assert.equal(core.lru_excess(5, 3), 2)
  assert.equal(core.lru_victim(Uint8Array.of(3, 1, 2), 3), 3)
  const bytes = value => [...value].map(c => c.charCodeAt(0))
  assert.deepEqual(bytes(core.lru_touch_order(Uint8Array.of(1, 2, 3), 3, 1)), [2, 3, 1])
  assert.deepEqual(bytes(core.lru_trim_order(Uint8Array.of(1, 2, 3, 4), 4, 2)), [3, 4])
  assert.deepEqual(bytes(core.lru_touch_and_trim(Uint8Array.of(1, 2, 3), 3, 1, 2)), [3, 1])
  assert.equal(core.lru_hit_rate_bps(3, 1), 7500)

  assert.equal(core.chunk_count(9, 4), 3)
  assert.equal(core.chunk_start(2, 4), 8)
  assert.equal(core.chunk_length(2, 9, 4), 1)
  assert.equal(core.chunk_end(2, 9, 4), 9)
  assert.equal(core.chunk_frame_length(9), 13)
  assert.equal(core.chunk_frame_total(9, 4), 21)
  assert.deepEqual([...core.chunk_frame_header(0x01020304)].map(c => c.charCodeAt(0)), [4, 3, 2, 1])
  assert.equal(core.chunk_frame_parse_header(new Uint8Array([4, 3, 2, 1])), 0x01020304)
  const framed = core.frame_chunks('abcdefghij', 4)
  assert.equal(framed.length, 22)
  assert.equal(core.unframe_chunks(Uint8Array.from(framed, c => c.charCodeAt(0))), 'abcdefghij')
})

test('transport helpers normalize headers, paths, CORS, backoff and routes', () => {
  assert.equal(core.sanitize_path('/v2/orders?api_key=secret#frag'), '/v2/orders')
  assert.equal(core.strip_url_credentials('https://user:top@example.test/a'), 'https://example.test/a')
  assert.equal(core.normalize_method('patch'), 'PATCH')
  assert.equal(core.normalize_method(''), 'GET')
  assert.equal(core.normalize_header_name('X-Request-ID'), 'x-request-id')
  assert.equal(core.header_name_valid('content-type'), true)
  assert.equal(core.header_name_valid('bad name'), false)
  assert.equal(core.guest_header_allowed('authorization'), true)
  assert.equal(core.guest_header_allowed('Host'), false)
  assert.equal(core.header_is_forbidden('proxy-authorization'), true)
  assert.equal(core.response_header_allowed('set-cookie', false), false)
  assert.equal(core.response_header_allowed('content-encoding', true), false)
  assert.equal(core.response_header_allowed('x-reply', true), true)

  assert.equal(core.cors_safelisted_header('content-type'), true)
  assert.equal(core.cors_safelisted_header('authorization'), false)
  assert.equal(core.cors_safelisted_content_type('TEXT/PLAIN; charset=utf-8'), true)
  assert.equal(core.cors_safelisted_content_type('application/json'), false)
  assert.equal(core.cors_header_allowed('content-type', 'text/plain'), true)
  assert.equal(core.cors_header_allowed('content-type', 'application/json'), false)
  assert.equal(core.normalize_origin(' HTTPS://User:Pass@Example.TEST:443/path?q=1 '), 'https://example.test')
  assert.equal(core.cors_origin_allowed('https://Example.test/cb', 'https://other.test, https://example.test'), true)
  assert.equal(core.origin_allowed('https://example.test', 'https://other.test'), false)
  assert.equal(core.cors_allow_origin('https://a.test', '*', false), '*')
  assert.equal(core.cors_allow_origin('https://a.test', '*', true), '')

  assert.equal(core.retry_backoff_ms(0, 100, 1000), 100)
  assert.equal(core.retry_backoff_ms(1, 100, 1000), 200)
  assert.equal(core.retry_backoff_ms(4, 100, 1000), 1000)
  assert.equal(core.retry_delay(2, 100, 1000), 400)
  assert.equal(core.retry_after_ms(3, 2000), 2000)
  assert.equal(core.retryable_status(503), true)
  assert.equal(core.retryable_status(200), false)
  assert.equal(core.should_retry(0, 3, 503), true)
  assert.equal(core.should_retry(3, 3, 503), false)

  assert.equal(core.normalize_route(''), '/')
  assert.equal(core.normalize_route('api//v1/./http/../http'), '/api/v1/http')
  assert.equal(core.proxy_route('https://example.test/api//http/?q=1'), '/api/http')
  assert.equal(core.normalize_proxy_route('/api/http/'), '/api/http')
  assert.equal(core.proxy_route_allowed('/api/http'), true)
  assert.equal(core.proxy_route_allowed('/api/other'), false)
})

test('web/storage.mjs and web/transport.mjs wire the generated Blood engine', () => {
  const storage = readFileSync(resolve(root, 'web/storage.mjs'), 'utf8')
  const transport = readFileSync(resolve(root, 'web/transport.mjs'), 'utf8')
  assert.match(storage, /from '\.\.\/runtime\/wasm\/web-storage-core\.mjs'/)
  for (const name of [
    'base64_encode', 'base64_decode', 'valid_base64', 'valid_field', 'valid_scope',
    'scope_identity', 'scope_hex', 'scope_equal', 'default_fields', 'quota_error',
    'quota_message', 'quota_action', 'quota_code', 'quota_diagnostic_kind', 'record_footprint',
  ]) assert.ok(storage.includes('.' + name + '('), `storage should call ${name}`)
  assert.match(transport, /from '\.\.\/runtime\/wasm\/web-storage-core\.mjs'/)
  for (const name of [
    'proxy_route', 'guest_header_allowed', 'cors_origin_allowed', 'retry_backoff_ms',
    'sanitize_path', 'normalize_method', 'normalize_header_name', 'strip_url_credentials',
  ]) assert.ok(transport.includes('.' + name + '('), `transport should call ${name}`)

  const sanitized = sanitizeNetworkEntry({
    method: 'post',
    url: 'https://alice:topsecret@api.example.com/v2/orders?api_key=leak#secret',
    status: 201,
    ms: 42.6,
    bytes: 512,
    profile: 'lte',
  })
  assert.equal(sanitized.method, 'POST')
  assert.equal(sanitized.origin, 'https://api.example.com')
  assert.equal(sanitized.path, '/v2/orders')
  assert.equal(sanitized.ok, true)
  assert.equal(normalizeProxyRoute('https://example.test/api//http/'), '/api/http')
  assert.equal(headerNameAllowed('Host'), false)
  assert.equal(headerNameAllowed('authorization'), true)
  assert.equal(corsOriginAllowed('https://Example.test/a', 'https://example.test'), true)
  assert.equal(retryBackoff(3, 100, 1000), 800)
})
