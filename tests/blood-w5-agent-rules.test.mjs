import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeAgentRules from '../runtime/wasm/agent-rules-core.mjs'
import { agent, agentRules, rules } from '../agent/rules.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const core = makeAgentRules({})
const source = readFileSync(resolve(root, 'blood/agent-rules-core/src/lib.blood'), 'utf8')
const tests = readFileSync(resolve(root, 'blood/agent-rules-core/src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(root, 'blood/agent-rules-core/package.blood'), 'utf8')
const abi = JSON.parse(readFileSync(resolve(root, 'blood/agent-rules-core/abi.json'), 'utf8'))
const generatedPath = resolve(root, 'runtime/wasm/agent-rules-core.mjs')
const generated = readFileSync(generatedPath, 'utf8')

test('agent-rules-core is a pure zero-unsafe zero-import Blood Wasm engine', () => {
  assert.ok(existsSync(generatedPath))
  assert.match(manifest, /name:\s*"agent-rules-core"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.doesNotMatch(source, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.doesNotMatch(tests, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.equal(abi.name, 'agent-rules-core')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.ws.kind, 'cells')
  assert.ok(abi.ws.count >= 8192)
  const exported = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(exported.length, abi.exports.length)
  for (const name of exported) assert.ok(abi.exports.some(spec => spec.name === name), `ABI missing ${name}`)
  assert.equal((tests.match(/^test "/gm) ?? []).length, 9)
  assert.match(generated, /^\/\/ Generated from blood\/agent-rules-core\/ by scripts\/compile-blood\.mjs\./)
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
  assert.ok(core.cells instanceof BigUint64Array)
  for (const spec of abi.exports) assert.equal(typeof core[spec.name], 'function', spec.name)
})

test('policy and rule evaluation is wired through agent/rules.mjs', () => {
  assert.equal(agentRules, rules)
  for (const name of [
    'uses_session', 'inherit_session', 'route', 'changes_session', 'image_reply',
    'install_path', 'delivery', 'delivery_valid', 'valid_image', 'command_lane',
    'accepts_command', 'socket_offline', 'needs_build', 'choose_build', 'show_device',
    'publish_confirmed', 'headless_vulkan', 'selection_issue', 'client_error',
    'default_port', 'request_timeout', 'connect_timeout', 'command_endpoint',
  ]) {
    assert.equal(typeof rules[name], 'function', `rules missing ${name}`)
    assert.equal(typeof agent[name], 'function', `agent missing ${name}`)
  }
  assert.equal(rules.default_port(), 4173)
  assert.equal(rules.command_endpoint(), '/command')
  assert.equal(rules.uses_session('tap'), true)
  assert.equal(rules.uses_session('sessions'), false)
  assert.equal(rules.inherit_session('tap', false, true), true)
  assert.equal(rules.inherit_session('tap', true, true), false)
  assert.equal(rules.changes_session('install'), true)
  assert.equal(rules.changes_session('status'), false)
  assert.equal(rules.route('install', 0, false, false), 'install')
  assert.equal(rules.route('install', 0, true, false), 'offline')
  assert.equal(rules.route('install', 2, true, false), 'publish')
  assert.equal(rules.route('close', 2, false, false), 'ambiguous')
  assert.equal(rules.route('close', 2, true, false), 'close')
  assert.equal(rules.route('status', 1, false, false), 'relay')
  assert.equal(rules.route('devices', 1, false, false), 'devices')
  assert.equal(rules.delivery('screenshot', true, false), 'image')
  assert.equal(rules.delivery('screenshot', false, false), 'file')
  assert.match(rules.delivery('launch', false, true), /Only screenshot/)
  assert.equal(rules.delivery_valid('image'), true)
  assert.equal(rules.delivery_valid('other'), false)
  assert.equal(rules.command_lane('perform'), 'input')
  assert.equal(rules.command_lane('status'), 'exclusive')
  assert.equal(rules.valid_image(true, 8, 1, 1), true)
  assert.equal(rules.valid_image(true, 0, 0, 0), false)
  assert.equal(rules.accepts_command('POST', '/command'), true)
  assert.equal(rules.accepts_command('POST', '/command/?x=1'), true)
  assert.equal(rules.accepts_command('GET', '/command'), false)
  assert.equal(rules.socket_offline('ENOENT'), true)
  assert.equal(rules.socket_offline('ECONNREFUSED'), true)
  assert.equal(rules.socket_offline('EAGAIN'), false)
  assert.equal(rules.needs_build('open', false), true)
  assert.equal(rules.choose_build('', 'app', true), true)
  assert.equal(rules.show_device('', 'ios', true), true)
  assert.equal(rules.publish_confirmed('app', true, 'app', true), true)
  assert.equal(rules.headless_vulkan('vulkan', false, false), true)
  assert.match(rules.selection_issue('open', true, false, false, false), /Unknown build/)
  assert.equal(rules.client_error('timeout'), 'Web Sim timed out.')
  for (const name of ['uses_session', 'route', 'delivery', 'valid_image', 'default_port', 'request_timeout']) {
    const args = name === 'route' ? ['status', 1, false, false]
      : name === 'delivery' ? ['screenshot', true, false]
      : name === 'valid_image' ? [true, 8, 1, 1]
      : name === 'uses_session' ? ['tap'] : []
    assert.deepEqual(agent[name](...args), rules[name](...args), `agent/rules parity for ${name}`)
  }
})

test('allowlist, denylist, command scope, endpoint, bearer and retry rules', () => {
  assert.equal(core.list_contains('tap swipe close', 'swipe'), true)
  assert.equal(core.list_contains('tap,close;status', 'status'), true)
  assert.equal(core.list_contains('tap\0swipe', 'swipe'), true)
  assert.equal(core.list_contains('tap swipe', 'sw'), false)
  assert.equal(core.list_contains('tap swipe', ''), false)
  assert.equal(core.list_empty(' ,;\0\n'), true)
  assert.equal(core.list_empty('tap'), false)

  assert.equal(core.item_allowed('tap', 'tap swipe', ''), true)
  assert.equal(core.item_allowed('install', 'tap swipe', ''), false)
  assert.equal(core.item_allowed('status', '', ''), true)
  assert.equal(core.item_allowed('tap', '', 'tap'), false)
  assert.equal(core.command_allowed('close', 'tap close', ''), true)
  assert.equal(core.command_allowed('close', '', 'close'), false)
  assert.equal(core.header_allowed('Authorization', 'content-type authorization', 'host'), true)
  assert.equal(core.header_allowed('HOST', '', 'host'), false)
  assert.equal(core.header_allowed('x-trace', '', ''), true)

  assert.equal(core.command_scope_ok('tap', '', '', false, false), false)
  assert.equal(core.command_scope_ok('tap', '', '', true, false), true)
  assert.equal(core.command_scope_ok('tap', '', '', false, true), true)
  assert.equal(core.command_scope_ok('sessions', '', '', false, false), true)
  assert.equal(core.command_scope_ok('tap', '', 'tap', true, true), false)
  assert.equal(core.command_scope_only(false, false, true), false)

  assert.equal(core.normalize_endpoint_path('/command/?x=1#frag'), '/command')
  assert.equal(core.normalize_endpoint_path('  /api//v1/./http/../command/  '), '/api/v1/command')
  assert.equal(core.normalize_endpoint_path(''), '/')
  assert.equal(core.normalize_endpoint_path('//'), '/')
  assert.equal(core.normalize_endpoint_path('command'), '/command')
  assert.equal(core.normalize_endpoint_path('/a/b/../../..'), '/')
  assert.equal(core.normalize_endpoint_url(' HTTP://LocalHost:80/command/?x=1#frag '), 'http://localhost/command')
  assert.equal(core.normalize_endpoint_url('https://User:Pass@Example.TEST:443/api//v1/../command'), 'https://example.test/api/command')
  assert.equal(core.normalize_endpoint_url('https://example.test:8443/command/'), 'https://example.test:8443/command')
  assert.equal(core.normalize_endpoint_url('http://example.test:443/command'), 'http://example.test:443/command')
  assert.equal(core.normalize_endpoint_url('https://example.test'), 'https://example.test/')
  assert.equal(core.normalize_endpoint_url('/command?x=1'), '/command')
  assert.equal(core.normalize_endpoint('HTTPS://EXAMPLE.TEST/a/../b'), 'https://example.test/b')
  assert.equal(core.endpoint_key('http://EXAMPLE.TEST:80'), 'http://example.test/')
  assert.equal(core.endpoint_allowed('https://api.example.test/command', 'https://api.example.test', ''), true)
  assert.equal(core.endpoint_allowed('http://evil.test/command', 'https://api.example.test', ''), false)
  assert.equal(core.endpoint_allowed('https://api.example.test/x', '', 'https://api.example.test'), false)
  assert.equal(core.endpoint_allowed('/command?x=1', '/command /status', ''), true)
  assert.equal(core.endpoint_allowed('/other', '/command /status', ''), false)
  assert.equal(core.endpoint_allowed('/api/http/v1', '/api/http', ''), true)
  assert.equal(core.endpoint_allowed('/api/https/v1', '/api/http', ''), false)
  assert.equal(core.endpoint_allowed('https://example.test/command', '/command', ''), true)
  assert.equal(core.endpoint_allowed('https://example.test/other', '/command', ''), false)

  const secret = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
  const header = `Bearer ${secret}`
  assert.equal(core.valid_secret(secret), true)
  assert.equal(core.valid_token_hex(secret), true)
  assert.equal(core.valid_secret(secret.toUpperCase()), false)
  assert.equal(core.valid_secret('short'), false)
  assert.equal(core.bearer_header(secret), header)
  assert.equal(core.bearer_header('bad'), '')
  assert.equal(core.valid_authorization(header), true)
  assert.equal(core.valid_authorization(`bearer ${secret}`), false)
  assert.equal(core.authorization_match(header, secret), true)
  assert.equal(core.authorization_match(`Bearer 1${secret.slice(1)}`, secret), false)
  assert.equal(core.bearer_valid(header, secret), true)
  assert.equal(core.authorize_bearer(false, 0, '', ''), true)
  assert.equal(core.authorize_bearer(true, 1, header, secret), true)
  assert.equal(core.authorize_bearer(true, 2, header, secret), false)
  assert.equal(core.authorize_bearer(true, 1, header, 'bad'), false)

  assert.equal(core.control_directory_ok(true, true, 0o700, false, false), true)
  assert.equal(core.control_directory_ok(true, true, 0o755, true, false), false)
  assert.equal(core.control_directory_ok(true, false, 0o700, false, true), true)
  assert.equal(core.credential_file_ok(true, 64, true, 0o600, false), true)
  assert.equal(core.credential_file_ok(true, 63, true, 0o600, false), false)
  assert.equal(core.credential_file_ok(true, 64, false, 0o600, false), false)
  assert.equal(core.socket_ok(true, true, 0o600), true)
  assert.equal(core.socket_ok(true, true, 0o666), false)
  assert.equal(core.pipe_endpoint('scope123', 'deadbeef'), '\\\\.\\pipe\\web-sim-scope123-deadbeef')
  assert.equal(core.socket_file_name(4173), 'web-sim-4173.sock')
  assert.equal(core.socket_file_name(0), 'web-sim-0.sock')
  assert.equal(core.offline_error(false, '/tmp/proj'),
    'Web Sim is offline. Start it with npm run dev in /tmp/proj and use the same PORT.')
  assert.equal(core.offline_error(true, '/tmp/proj'),
    'Web Sim is offline. Start Web Sim with the same WEB_SIM_HOME and PORT.')

  assert.equal(core.retry_backoff_ms(0, 100, 1000), 100)
  assert.equal(core.retry_backoff_ms(1, 100, 1000), 200)
  assert.equal(core.retry_backoff_ms(2, 100, 1000), 400)
  assert.equal(core.retry_backoff_ms(4, 100, 1000), 1000)
  assert.equal(core.retry_backoff(3, 50, 1000), 400)
  assert.equal(core.retry_delay_ms(1, 250, 1000), 500)
  assert.equal(core.retry_delay(2, 250, 1000), 1000)
  assert.equal(core.retry_attempt_delay(0, 3, 100, 1000), 100)
  assert.equal(core.retry_attempt_delay(3, 3, 100, 1000), 0)
  assert.equal(core.retry_after_ms(3, 2000), 2000)
  assert.equal(core.retry_after_ms(2, 5000), 2000)
  assert.equal(core.retryable_status(503), true)
  assert.equal(core.retryable_status(404), false)
  assert.equal(core.should_retry(0, 3, 503), true)
  assert.equal(core.should_retry(3, 3, 503), false)
  assert.equal(core.clamp_timeout(15, 10, 20), 15)
  assert.equal(core.deadline_remaining(100, 250), 150)
  assert.equal(core.timeout_remaining(100, 150, 500), 450)
  assert.equal(core.request_timeout(), 95000)
  assert.equal(core.connect_timeout(), 25000)
  assert.equal(core.reconnect_ms(), 1200)
})

test('agent/client.mjs wires endpoint, permission, bearer and timeout rules', async () => {
  const client = readFileSync(resolve(root, 'agent/client.mjs'), 'utf8')
  const rulesSource = readFileSync(resolve(root, 'agent/rules.mjs'), 'utf8')
  assert.match(rulesSource, /from '\.\.\/runtime\/wasm\/agent-rules-core\.mjs'/)
  assert.match(client, /from '\.\/rules\.mjs'/)
  for (const name of [
    'default_port', 'socket_file_name', 'control_directory_ok', 'pipe_endpoint',
    'credential_file_ok', 'valid_secret', 'socket_ok', 'bearer_header',
    'normalize_endpoint', 'command_endpoint', 'request_timeout',
  ]) assert.ok(client.includes('rules.' + name + '('), `client should call rules.${name}`)
  for (const name of ['socket_offline', 'offline_error', 'install_path', 'delivery',
    'delivery_valid', 'valid_image', 'client_error', 'image_mime']) {
    assert.ok(client.includes('rules.' + name + '('), `client should call rules.${name}`)
  }
  const { controlLocation, localEndpoint } = await import('../agent/client.mjs')
  const plain = controlLocation(47102, root, false)
  if (process.platform !== 'win32') {
    assert.ok(plain.path.endsWith('web-sim-47102.sock'))
    assert.equal(localEndpoint(plain, 'secret'), plain.path)
  }
  const piped = localEndpoint({scope: 'scope123'}, 'secret')
  assert.match(piped, /^\\\\\.\\pipe\\web-sim-scope123-[0-9a-f]{32}$/)
  assert.throws(() => localEndpoint({scope: 'scope123'}, ''), /Missing Web Sim credentials/)
})
