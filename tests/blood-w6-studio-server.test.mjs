import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeStudioServerCore from '../runtime/wasm/studio-server-core.mjs'
import { startStudio } from '../studio/server.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = resolve(root, 'blood/studio-server-core')
const core = makeStudioServerCore({})
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const generatedPath = resolve(root, 'runtime/wasm/studio-server-core.mjs')
const generated = readFileSync(generatedPath, 'utf8')
const serverSource = readFileSync(resolve(root, 'studio/server.mjs'), 'utf8')

test('studio-server-core is a pure zero-unsafe zero-import Blood Wasm engine', () => {
  assert.ok(existsSync(generatedPath))
  assert.match(manifest, /name:\s*"studio-server-core"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.doesNotMatch(source, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.doesNotMatch(nativeTests, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.equal(abi.name, 'studio-server-core')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.ws, null)
  assert.ok(abi.outBytes >= 65536)
  assert.ok((nativeTests.match(/^test "/gm) ?? []).length >= 8)
  const exported = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(exported.length, abi.exports.length)
  assert.equal(new Set(exported).size, exported.length)
  for (const name of exported) assert.ok(abi.exports.some(spec => spec.name === name), `ABI missing ${name}`)
  for (const spec of abi.exports) assert.ok(exported.includes(spec.name), `unused ABI export ${spec.name}`)
  assert.match(generated, /^\/\/ Generated from blood\/studio-server-core\/ by scripts\/compile-blood\.mjs\./)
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
  for (const spec of abi.exports) assert.equal(typeof core[spec.name], 'function', spec.name)
})

test('route matching, parameter extraction and constants mirror studio/server.mjs', () => {
  assert.equal(core.max_json_payload(), 3 * 1024 * 1024)
  assert.equal(core.max_file_payload(), 16 * 1024 * 1024)
  assert.equal(core.max_running_builds(), 3)
  assert.equal(core.error_limit(), 4096)
  assert.equal(core.gateway_path(), '/api/http')
  assert.equal(core.method_kind('GET'), 1)
  assert.equal(core.method_kind('HEAD'), 1)
  assert.equal(core.method_kind('POST'), 2)
  assert.equal(core.method_kind('PUT'), 0)
  assert.equal(core.method_allowed('GET'), true)
  assert.equal(core.method_allowed('PUT'), false)

  const id = '0123456789abcdef0123456789abcdef0123'
  const cases = [
    ['GET', '/', 'static', ''],
    ['HEAD', '/index.html', 'static', ''],
    ['GET', '/ui/chunks/main.js', 'static', ''],
    ['GET', '/studio/tools', 'tools', ''],
    ['GET', '/studio/template/daymark', 'template', 'daymark'],
    ['GET', '/studio/template/Daymark', 'not_found', ''],
    ['GET', '/api/android/public-issuers', 'issuers', ''],
    ['GET', '/studio/output/' + id, 'output', id],
    ['GET', '/studio/output/' + id.toUpperCase(), 'not_found', ''],
    ['GET', '/builds/studio-' + id + '/app.wasm', 'wasm', id],
    ['GET', '/builds/studio-' + id + '/app.ipa', 'not_found', ''],
    ['GET', '/../server.mjs', 'not_found', ''],
    ['POST', '/api/http', 'gateway', ''],
    ['POST', '/studio/import/zip', 'import_zip', ''],
    ['POST', '/studio/import/github', 'import_github', ''],
    ['POST', '/studio/export', 'export', ''],
    ['POST', '/studio/build', 'build', ''],
    ['POST', '/studio/bundle', 'bundle', ''],
    ['POST', '/studio/devices', 'devices', ''],
    ['POST', '/studio/install', 'install', ''],
    ['POST', '/studio/xcode', 'xcode', ''],
    ['POST', '/studio/unknown', 'not_found', ''],
    ['PUT', '/studio/export', 'not_found', ''],
  ]
  for (const [method, path, key, param] of cases) {
    assert.equal(core.route_key(method, path), key, `${method} ${path}`)
    assert.equal(core.route_param(path), param, `param ${path}`)
  }
  assert.equal(core.route_kind('POST', '/studio/build'), 11)
  assert.equal(core.route_kind('GET', '/studio/build'), 0)
  assert.equal(core.route_name(8), 'import_zip')
  assert.equal(core.route_is_get(1), true)
  assert.equal(core.route_is_post(15), true)
  assert.equal(core.route_known(0), false)
  assert.equal(core.template_id('/studio/template/focus'), 'focus')
  assert.equal(core.output_id('/studio/output/' + id), id)
  assert.equal(core.build_id('/builds/studio-' + id + '/app.wasm'), id)
})

test('static path checks, MIME types and download headers match Studio behavior', () => {
  for (const path of ['/', '/index.html', '/ui/main.js', '/fonts/inter.woff2', '/a%20b.js']) {
    assert.equal(core.safe_static_path(path), true, path)
    assert.equal(core.safe_path(path), true, path)
    assert.equal(core.path_safe(path), true, path)
  }
  for (const path of [
    '', 'index.html', '/../server.mjs', '/ui/../server.mjs', '/ui/./main.js',
    '/%2e%2e/server.mjs', '/%2E%2E/server.mjs', '/ui/%2e%2e/server.mjs',
    '/%252e%252e/server.mjs', '/a%2f..%2fserver.mjs', '/a\\b', '/a%5cb',
    '/a?x=1', '/a#frag', '/.env', '//evil', '/a//b', '/a\0b', '/a%zz',
  ]) assert.equal(core.safe_static_path(path), false, path)
  assert.equal(core.static_path('/'), '/index.html')
  assert.equal(core.static_path('/ui/main.js'), '/ui/main.js')
  assert.equal(core.resolve_static_path('/ui/main.js'), '/ui/main.js')
  assert.equal(core.static_path('/../server.mjs'), '')
  assert.equal(core.percent_decode('/a%20b%2Fc'), '/a b/c')
  assert.equal(core.percent_decode('/100%zz'), '/100%zz')

  // The six extensions in studio/host/assets.mjs plus the Octet-Stream fallback.
  const types = {
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.woff2': 'font/woff2',
    '.wasm': 'application/wasm',
    '.svg': 'image/svg+xml',
  }
  for (const [ext, expected] of Object.entries(types)) {
    assert.equal(core.mime_type('/asset' + ext), expected, ext)
    assert.equal(core.content_type_for('/asset' + ext), expected, ext)
    assert.equal(core.mime_for('/asset' + ext), expected, ext)
  }
  assert.equal(core.mime_type('/archive.zip'), 'application/octet-stream')
  assert.equal(core.mime_type(''), 'application/octet-stream')
  assert.equal(core.extension_of('/ui/main.JS'), 'js')
  assert.equal(core.extension_of('/noext'), '')
  assert.equal(core.sanitize_filename('Daymark.ipa'), 'Daymark.ipa')
  assert.equal(core.sanitize_filename('bad"name/x\n'), 'bad_name_x_')
  assert.equal(core.download_disposition('Daymark.ipa'), 'attachment; filename="Daymark.ipa"')
  assert.equal(core.download_disposition('notes/a b.ipa'), 'attachment; filename="notes_a b.ipa"')
  assert.equal(core.default_content_type(), 'application/octet-stream')
  assert.equal(core.json_content_type(), 'application/json; charset=utf-8')
  assert.equal(core.zip_content_type(), 'application/zip')
  assert.equal(core.expected_content_type(true), 'application/zip')
  assert.equal(core.expected_content_type(false), 'application/json')
})

test('host/origin, studio headers and payload validation mirror server rules', () => {
  assert.equal(core.local_host_ok('127.0.0.1:4180', 4180), true)
  assert.equal(core.local_host_ok('localhost:4180', 4180), true)
  assert.equal(core.local_host_ok('127.0.0.1:1', 4180), false)
  assert.equal(core.local_host_ok('wrong.invalid', 4180), false)
  assert.equal(core.origin_matches('127.0.0.1:4180', 'http://127.0.0.1:4180'), true)
  assert.equal(core.origin_matches('127.0.0.1:4180', 'https://127.0.0.1:4180'), false)
  assert.equal(core.origin_matches('127.0.0.1:4180', 'http://127.0.0.1:4180/'), false)
  assert.equal(core.local_origin_ok('127.0.0.1:4180', '', false), true)
  assert.equal(core.local_origin_ok('127.0.0.1:4180', '', true), false)
  assert.equal(core.local_origin_ok('127.0.0.1:4180', 'http://127.0.0.1:4180', true), true)
  assert.equal(core.local_origin_ok('127.0.0.1:4180', 'http://127.0.0.1:1', false), false)
  assert.equal(core.local_request_ok('127.0.0.1:4180', '', 4180, false), true)
  assert.equal(core.local_request_ok('127.0.0.1:4180', '', 4180, true), false)
  assert.equal(core.local_request_ok('127.0.0.1:4180', 'http://127.0.0.1:4180', 4180, true), true)
  assert.equal(core.local_allowed('localhost:4180', 'http://localhost:4180', 4180, true), true)
  assert.equal(core.is_local_request('localhost:4180', '', 4180, false), true)
  assert.equal(core.runtime_header_ok('android'), true)
  assert.equal(core.runtime_header_ok('ios'), false)
  assert.equal(core.action_header_ok('1'), true)
  assert.equal(core.action_header_ok('true'), false)
  assert.equal(core.issuer_request_ok('127.0.0.1:4180', '', 4180, 'android'), true)
  assert.equal(core.issuer_request_ok('127.0.0.1:4180', '', 4180, 'ios'), false)
  assert.equal(core.post_authorized('127.0.0.1:4180', 'http://127.0.0.1:4180', 4180, '1', '/studio/export'), true)
  assert.equal(core.post_authorized('127.0.0.1:4180', 'http://127.0.0.1:4180', 4180, '', '/studio/export'), false)
  assert.equal(core.post_authorized('127.0.0.1:4180', 'http://127.0.0.1:4180', 4180, '', '/api/http'), true)
  assert.equal(core.upgrade_allowed('127.0.0.1:4180', 'http://127.0.0.1:4180', 4180, '/studio/debug'), true)
  assert.equal(core.upgrade_allowed('127.0.0.1:4180', '', 4180, '/studio/debug'), false)
  assert.equal(core.upgrade_allowed('127.0.0.1:4180', '', 4180, '/studio/agent/browser'), true)

  assert.equal(core.payload_limit(true), 16 * 1024 * 1024)
  assert.equal(core.payload_limit(false), 3 * 1024 * 1024)
  assert.equal(core.content_type_matches('application/json', 'application/json'), true)
  assert.equal(core.content_type_matches('application/json; charset=utf-8', 'application/json'), true)
  assert.equal(core.content_type_matches('application/json ; charset=utf-8', 'application/json'), false)
  assert.equal(core.content_type_allowed('application/zip; x=1', true), true)
  assert.equal(core.content_type_allowed('application/json', true), false)
  assert.equal(core.content_type_allowed('application/json', false), true)
  for (const [header, file, expected] of [
    ['', false, true], ['abc', false, true], ['-5', false, true], ['0', false, true],
    [' 3145728 ', false, true], ['3145729', false, false],
    ['16777216', true, true], ['16777217', true, false],
    ['999999999999999999999999', true, false],
  ]) assert.equal(core.declared_length_ok(header, file), expected, `${header} ${file}`)
  assert.equal(core.payload_length_ok('10', true), true)
  assert.equal(core.payload_size_ok(3145728, false), true)
  assert.equal(core.payload_size_ok(3145729, false), false)
  assert.equal(core.payload_size_ok(16777217, true), false)
  assert.equal(core.payload_ok('application/json', '100', false), true)
  assert.equal(core.payload_ok('text/plain', '100', false), false)
})

test('JSON and SSE response formatting is exact and wired', () => {
  assert.equal(core.error_status(404), 404)
  assert.equal(core.error_status(200), 400)
  assert.equal(core.error_status(600), 400)
  assert.equal(core.normalize_error_status(422), 422)
  assert.equal(core.normalize_error_status(0), 400)
  assert.equal(core.error_message(''), 'Request failed.')
  assert.equal(core.error_message('boom'), 'boom')
  assert.equal(core.error_message('x'.repeat(5000)).length, 4096)
  assert.equal(core.status_text(200), 'OK')
  assert.equal(core.status_text(404), 'Not Found')
  assert.equal(core.status_text(422), 'Unprocessable Entity')
  assert.equal(core.status_text(503), 'Service Unavailable')

  const message = 'a"b\\c\n\t\x01'
  assert.equal(core.json_escape(message), JSON.stringify(message).slice(1, -1))
  assert.equal(core.json_error('boom'), JSON.stringify({ error: 'boom' }))
  assert.equal(core.error_json(''), '{"error":""}')
  assert.equal(core.error_response_json(''), JSON.stringify({ error: 'Request failed.' }))
  assert.equal(core.json_error_detail('bad', true, 'clang', true, 'line 1\n'),
    JSON.stringify({ error: 'bad', tool: 'clang', diagnostics: 'line 1\n' }))
  assert.equal(core.json_error_detail('bad', false, '', false, ''), '{"error":"bad"}')

  const headers = core.json_headers(200, 5)
  assert.match(headers, /^HTTP\/1\.1 200 OK\r\n/)
  assert.match(headers, /Content-Type: application\/json; charset=utf-8\r\n/)
  assert.match(headers, /Content-Length: 5\r\n/)
  assert.match(headers, /Cache-Control: no-store\r\n/)
  assert.ok(headers.endsWith('\r\n\r\n'))
  const response = core.json_response(404, '{"error":"x"}')
  assert.match(response, /^HTTP\/1\.1 404 Not Found\r\n/)
  assert.ok(response.endsWith('\r\n\r\n{"error":"x"}'))
  const hosted = core.json_response_host(200, '{}', '127.0.0.1:4180')
  assert.match(hosted, /Content-Security-Policy: /)
  assert.match(hosted, /connect-src 'self' ws:\/\/127\.0\.0\.1:4180\r\n/)
  assert.ok(hosted.endsWith('\r\n\r\n{}'))

  const security = core.security_headers()
  for (const line of [
    'X-Content-Type-Options: nosniff',
    'Cross-Origin-Resource-Policy: same-origin',
    'X-Frame-Options: DENY',
    'Cache-Control: no-store',
    'Referrer-Policy: no-referrer',
    'Permissions-Policy: geolocation=(),camera=(),microphone=()',
  ]) assert.ok(security.includes(line + '\r\n'), line)
  const csp = core.content_security_policy('localhost:4180')
  assert.equal(csp, [
    "default-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
    "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:", "worker-src 'self'", "font-src 'self' data:",
    "connect-src 'self' ws://localhost:4180",
  ].join('; '))

  const sse = core.sse_headers()
  assert.match(sse, /^HTTP\/1\.1 200 OK\r\n/)
  assert.match(sse, /Content-Type: text\/event-stream\r\n/)
  assert.match(sse, /Cache-Control: no-cache\r\n/)
  assert.match(sse, /Connection: keep-alive\r\n/)
  assert.ok(sse.endsWith('\r\n\r\n'))
  assert.equal(core.sse_frame('progress', 'hello'), 'event: progress\ndata: hello\n\n')
  assert.equal(core.sse_event('', 'line 1\nline 2'), 'data: line 1\ndata: line 2\n\n')
  assert.equal(core.sse_frame('msg', 'a\r\nb\n'), 'event: msg\ndata: a\ndata: b\ndata: \n\n')
  assert.equal(core.sse_data('only'), 'data: only\n\n')
  assert.equal(core.sse_comment('keepalive\nsecond'), ': keepalive\n: second\n\n')
  assert.ok(core.sse_response('tick', '1').endsWith('\r\n\r\nevent: tick\ndata: 1\n\n'))

  assert.match(serverSource, /from '\.\.\/runtime\/wasm\/studio-server-core\.mjs'/)
  for (const name of [
    'method_kind', 'route_key', 'route_param', 'static_path', 'mime_type',
    'local_request_ok', 'runtime_header_ok', 'action_header_ok',
    'expected_content_type', 'declared_length_ok', 'payload_size_ok',
    'download_disposition', 'security_headers', 'content_security_policy',
    'max_running_builds', 'error_status', 'error_message', 'json_error', 'json_error_detail',
  ]) assert.ok(serverSource.includes('core.' + name + '('), `server.mjs should call ${name}`)
})

test('studio server wires the core into live route, auth, payload and static handling', async t => {
  const assets = new Map([
    ['/index.html', { type: 'text/html; charset=utf-8', bytes: Buffer.from('<h1>studio</h1>') }],
    ['/ui/app.js', { type: 'text/javascript; charset=utf-8', bytes: Buffer.from('export {}') }],
    ['/fonts/inter.woff2', { type: 'font/woff2', bytes: Buffer.alloc(4) }],
    ['/app.wasm', { type: 'application/wasm', bytes: Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]) }],
    ['/fallback.css', { bytes: Buffer.from('body{}') }],
  ])
  const host = await startStudio({ port: 0, assets, agent: false })
  t.after(async () => { await host.close() })
  const origin = 'http://127.0.0.1:' + host.port

  function send(path, { method = 'GET', headers = {}, body } = {}) {
    return new Promise((resolvePromise, reject) => {
      const req = httpRequest({
        hostname: '127.0.0.1', port: host.port, method, path, headers, agent: false,
      }, async response => {
        const chunks = []
        for await (const chunk of response) chunks.push(chunk)
        const bytes = Buffer.concat(chunks)
        resolvePromise({
          status: response.statusCode,
          headers: response.headers,
          bytes,
          text: bytes.toString('utf8'),
          json: () => JSON.parse(bytes.toString('utf8')),
        })
      })
      req.on('error', reject)
      req.end(body)
    })
  }
  const action = { origin, 'x-studio-action': '1', 'content-type': 'application/json' }

  const root = await send('/')
  assert.equal(root.status, 200)
  assert.equal(root.text, '<h1>studio</h1>')
  assert.equal(root.headers['content-type'], 'text/html; charset=utf-8')
  assert.equal(root.headers['x-content-type-options'], 'nosniff')
  assert.equal(root.headers['cross-origin-resource-policy'], 'same-origin')
  assert.equal(root.headers['x-frame-options'], 'DENY')
  assert.equal(root.headers['cache-control'], 'no-store')
  assert.equal(root.headers['referrer-policy'], 'no-referrer')
  assert.equal(root.headers['access-control-allow-origin'], undefined)
  assert.match(root.headers['content-security-policy'], /frame-ancestors 'none'/)
  assert.ok(root.headers['content-security-policy'].endsWith("connect-src 'self' ws://127.0.0.1:" + host.port))

  const css = await send('/fallback.css')
  assert.equal(css.status, 200)
  assert.equal(css.headers['content-type'], 'text/css; charset=utf-8')
  assert.equal(css.text, 'body{}')
  const wasm = await send('/app.wasm')
  assert.equal(wasm.status, 200)
  assert.equal(wasm.headers['content-type'], 'application/wasm')

  const tools = await send('/studio/tools')
  assert.equal(tools.status, 200)
  assert.equal(tools.headers['content-type'], 'application/json; charset=utf-8')
  assert.equal(typeof tools.json().sandbox, 'boolean')
  const template = await send('/studio/template/blank')
  assert.equal(template.status, 200)
  assert.equal(template.json().app.name, 'Hello')
  const missing = await send('/studio/template/missing')
  assert.equal(missing.status, 404)
  assert.deepEqual(missing.json(), { error: 'Unknown project template.' })
  const expired = await send('/studio/output/' + '1'.repeat(36))
  assert.equal(expired.status, 404)
  assert.match(expired.json().error, /expired/i)
  for (const path of ['/.env', '/studio/server.mjs', '/%2e%2e/server.mjs', '/ui/../server.mjs']) {
    const denied = await send(path)
    assert.equal(denied.status, 404, path)
  }

  const issuersDenied = await send('/api/android/public-issuers')
  assert.equal(issuersDenied.status, 403)
  assert.deepEqual(issuersDenied.json(), { error: 'Bad client.' })
  const issuers = await send('/api/android/public-issuers', { headers: { 'x-web-sim-runtime': 'android' } })
  assert.ok(issuers.status === 204 || issuers.status === 200, String(issuers.status))

  assert.equal((await send('/studio/tools', { headers: { host: 'wrong.invalid' } })).status, 403)
  assert.equal((await send('/studio/tools', { headers: { origin: 'https://wrong.invalid' } })).status, 403)

  const noAction = await send('/studio/export', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  assert.equal(noAction.status, 403)
  assert.deepEqual(noAction.json(), { error: 'Use the local Studio page.' })
  const wrongOrigin = await send('/studio/export', { method: 'POST', headers: { ...action, origin: 'http://127.0.0.1:1' }, body: '{}' })
  assert.equal(wrongOrigin.status, 403)
  assert.equal(wrongOrigin.text, '')
  const missingAction = await send('/studio/export', { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: '{}' })
  assert.equal(missingAction.status, 403)
  assert.deepEqual(missingAction.json(), { error: 'Missing Studio request header.' })
  const wrongMethod = await send('/studio/export', { method: 'PUT', headers: action, body: '{}' })
  assert.equal(wrongMethod.status, 403)
  assert.deepEqual(wrongMethod.json(), { error: 'Use the local Studio page.' })
  const wrongType = await send('/studio/export', { method: 'POST', headers: { ...action, 'content-type': 'text/plain' }, body: '{}' })
  assert.equal(wrongType.status, 415)
  assert.deepEqual(wrongType.json(), { error: 'Expected application/json' })
  const zipType = await send('/studio/import/zip', { method: 'POST', headers: action, body: '{}' })
  assert.equal(zipType.status, 415)
  assert.deepEqual(zipType.json(), { error: 'Expected application/zip' })
  for (const body of ['[1]', 'null', '{', Buffer.from([0xff])]) {
    const bad = await send('/studio/export', { method: 'POST', headers: action, body })
    assert.equal(bad.status, 400)
    assert.deepEqual(bad.json(), { error: 'Invalid JSON request.' })
  }
  const oversized = await send('/studio/export', {
    method: 'POST',
    headers: { ...action, 'content-length': String((3 << 20) + 1) },
  })
  assert.equal(oversized.status, 413)
  assert.deepEqual(oversized.json(), { error: 'Request too large.' })
  const unknown = await send('/studio/unknown', { method: 'POST', headers: action, body: '{}' })
  assert.equal(unknown.status, 404)
  assert.deepEqual(unknown.json(), { error: 'Unknown Studio operation.' })
})
