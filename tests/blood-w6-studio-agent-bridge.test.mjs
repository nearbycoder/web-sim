import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeStudioAgentBridge from '../runtime/wasm/studio-agent-bridge.mjs'
import {
  commandTimeout,
  commands,
  parseRequest,
  requestBytes,
  responseBytes,
  sourceBytes,
  tabId,
  toolError,
  toolResponse,
  validateResult,
} from '../studio/agent/protocol.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const core = makeStudioAgentBridge({})
const source = readFileSync(resolve(root, 'blood/studio-agent-bridge/src/lib.blood'), 'utf8')
const tests = readFileSync(resolve(root, 'blood/studio-agent-bridge/src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(root, 'blood/studio-agent-bridge/package.blood'), 'utf8')
const abi = JSON.parse(readFileSync(resolve(root, 'blood/studio-agent-bridge/abi.json'), 'utf8'))
const generatedPath = resolve(root, 'runtime/wasm/studio-agent-bridge.mjs')
const generated = readFileSync(generatedPath, 'utf8')
const protocolSource = readFileSync(resolve(root, 'studio/agent/protocol.mjs'), 'utf8')
const bridgeSource = readFileSync(resolve(root, 'studio/agent/bridge.mjs'), 'utf8')

const digest = text => createHash('sha256').update(text).digest('hex')
const ok = value => JSON.parse(value)

test('studio-agent-bridge is a pure zero-unsafe zero-import Blood Wasm engine', () => {
  assert.ok(existsSync(generatedPath))
  assert.match(manifest, /name:\s*"studio-agent-bridge"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.doesNotMatch(source, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.doesNotMatch(tests, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.equal(abi.name, 'studio-agent-bridge')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.ws, null)
  assert.ok(abi.scratchBytes >= 2 * 1024 * 1024)
  assert.ok(abi.outBytes >= 1024 * 1024)
  assert.equal((tests.match(/^test "/gm) ?? []).length, 8)
  const exported = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(exported.length, abi.exports.length)
  for (const name of exported) assert.ok(abi.exports.some(spec => spec.name === name), `ABI missing ${name}`)
  assert.match(generated, /^\/\/ Generated from blood\/studio-agent-bridge\/ by scripts\/compile-blood\.mjs\./)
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

test('command lookup, metadata and action routing are wired through the engine', () => {
  assert.equal(sourceBytes, 256 * 1024)
  assert.equal(requestBytes, 2 * 1024 * 1024)
  assert.equal(responseBytes, 12 * 1024 * 1024)
  assert.equal(commandTimeout('run'), 180_000)
  assert.equal(commandTimeout('status'), 15_000)
  assert.equal(commandTimeout(undefined), 15_000)
  assert.equal(core.command_timeout_ms('run'), 180_000)
  assert.equal(core.command_timeout_ms('inspect'), 15_000)
  assert.equal(core.command_timeout('run'), '180000')
  assert.equal(core.source_bytes(), 256 * 1024)
  assert.equal(core.request_bytes(), 2 * 1024 * 1024)
  assert.equal(core.response_bytes(), 12 * 1024 * 1024)

  assert.equal(core.command_count(), 12)
  assert.deepEqual(core.command_names().split('\n'), Object.keys(commands))
  for (let index = 0; index < 12; index++) {
    const name = core.command_name(index)
    assert.equal(core.command_known(name), true, name)
    assert.equal(core.command_index(name), index)
    assert.equal(core.command_description(name), commands[name].description)
    assert.equal(core.command_readonly(name), commands[name].readOnly)
    assert.equal(core.command_error(name), '')
    assert.equal(core.command_schema_json(name).includes(`"name":"${name}"`), true)
  }
  assert.equal(core.command_name(12), '')
  assert.equal(core.command_known('constructor'), false)
  assert.equal(core.command_known('__proto__'), false)
  assert.equal(core.command_known('shell'), false)
  assert.equal(core.command_index('shell'), -1)
  assert.equal(core.command_error('shell'), 'Unknown Studio command.')
  assert.equal(core.command_known(tabId.parse('0123456789abcdef')), false)

  assert.equal(core.action_for('tabs'), 'local')
  assert.equal(core.action_for('write'), 'write')
  assert.equal(core.action_for('read'), 'relay')
  assert.equal(core.action_for('shell'), 'unknown')
  assert.equal(core.route('tabs', false, 0, false), 'local')
  assert.equal(core.route('tabs', true, 1, false), 'bad_tab')
  assert.equal(core.route('status', false, 0, false), 'no_tab')
  assert.equal(core.route('status', false, 2, false), 'ambiguous')
  assert.equal(core.route('inspect', true, 1, false), 'relay')
  assert.equal(core.route('write', true, 1, true), 'write_busy')
  assert.equal(core.route('write', true, 1, false), 'write')
  assert.equal(core.route('shell', true, 1, false), 'unknown')

  assert.match(core.select_tab_error(false, 2), /Multiple Studio tabs/)
  assert.match(core.select_tab_error(true, 2), /no longer available/)
  assert.match(core.select_tab_error(false, 0), /Enable agent access/)
  assert.equal(core.select_tab_error(false, 1), '')
  assert.equal(core.write_busy_error(), 'A write to this file is already in progress.')
  assert.equal(core.source_changed_error(), 'Source changed. Read the file again before writing.')
  assert.equal(core.tab_changed_error(), 'Studio tab changed. Read the file again before writing.')
  assert.equal(core.tab_disconnected_error(), 'Studio tab disconnected.')
  assert.equal(core.request_failed_error(), 'Studio request failed.')
  assert.equal(core.failure_message(''), 'Studio request failed.')
  assert.equal(core.failure_message('boom'), 'boom')

  const metadata = JSON.parse(core.commands_json())
  assert.equal(metadata.length, 12)
  assert.equal(metadata[5].name, 'run')
  assert.equal(metadata[5].timeoutMs, 180_000)
  assert.equal(metadata[4].readOnly, false)
})

test('request argument validation matches parseRequest across commands and failures', () => {
  const accepted = [
    [{ method: 'tabs', params: {} }, { method: 'tabs', params: {} }],
    [{ method: 'status', params: {} }, { method: 'status', params: {} }],
    [{ method: 'files', params: {} }, { method: 'files', params: {} }],
    [{ method: 'inspect', params: {} }, { method: 'inspect', params: {} }],
    [{ method: 'events', params: {} }, { method: 'events', params: {} }],
    [{ method: 'screenshot', params: {} }, { method: 'screenshot', params: {} }],
    [{ method: 'restart', params: {} }, { method: 'restart', params: {} }],
    [{ method: 'read', params: { path: 'ios/App.swift' } }, { method: 'read', params: { path: 'ios/App.swift' } }],
    [{ method: 'read', params: { path: 'android/res/layout/main.xml' } },
      { method: 'read', params: { path: 'android/res/layout/main.xml' } }],
    [{ method: 'write', params: { path: 'ios/App.swift', text: 'hi ☀', expected: 'A'.repeat(64) } },
      { method: 'write', params: { path: 'ios/App.swift', text: 'hi ☀', expected: 'a'.repeat(64) } }],
    [{ method: 'run', params: { platform: 'ios' } }, { method: 'run', params: { platform: 'ios' } }],
    [{ method: 'tap', params: { label: 'Done' } }, { method: 'tap', params: { label: 'Done' } }],
    [{ method: 'tap', params: { y: 14.5, x: 0 } }, { method: 'tap', params: { x: 0, y: 14.5 } }],
    [{ method: 'type', params: { text: 'hello' } }, { method: 'type', params: { text: 'hello' } }],
    [{ method: 'read', params: { path: 'ios/App.m' }, tab: '0123456789abcdef' },
      { method: 'read', params: { path: 'ios/App.m' }, tab: '0123456789abcdef' }],
  ]
  for (const [input, expected] of accepted) {
    const actual = parseRequest(input)
    assert.equal(actual.method, expected.method)
    assert.deepEqual(actual.params, expected.params)
    assert.equal(actual.tab, expected.tab)
    assert.equal(core.request_error(JSON.stringify(input)), '')
  }
  assert.equal(parseRequest({ method: 'tabs', params: {} }).tab, undefined)

  const bad = [
    ['install', {}], ['shell', {}], ['constructor', {}], ['__proto__', {}],
    ['status', []], ['status', { limit: 5 }], ['status', null],
    ['read', {}], ['read', { path: '../App.swift' }], ['read', { path: 'ios//App.swift' }],
    ['read', { path: '/etc/passwd' }], ['read', { path: 'ios\\a' }], ['read', { path: 'ios/./A.m' }],
    ['read', { path: 'ios/a\0' }], ['read', { path: 'ios/__proto__/A.m' }], ['read', { path: 'constructor' }],
    ['read', { path: 'other/App.m' }], ['read', { path: 'ios/Project.ipa' }], ['read', { path: 'android/app.apk' }],
    ['write', { path: 'ios/App.swift', text: 'bad' }],
    ['write', { path: 'ios/App.swift', text: 'bad', expected: 'a'.repeat(63) }],
    ['write', { path: 'ios/App.swift', text: '😀'.repeat(sourceBytes / 4 + 1), expected: digest('') }],
    ['write', { path: 'ios/App.swift', text: 'a\0b', expected: digest('') }],
    ['run', { platform: 'mac' }], ['run', { platform: 'ios', debug: true }], ['run', {}],
    ['type', { text: 42 }], ['type', { text: '' }], ['type', { text: 'x'.repeat(16385) }],
    ['tap', {}], ['tap', { x: 1 }], ['tap', { x: 1, y: -1 }], ['tap', { label: ' ' }],
    ['tap', { x: 1, y: 2, label: 'X' }], ['tap', { x: '1', y: 0 }], ['tap', { label: 1 }],
    ['screenshot', { out: '/tmp/out' }], ['restart', { tab: 'anything' }],
  ]
  for (const [method, params] of bad) {
    assert.throws(() => parseRequest({ method, params }), `${method} ${JSON.stringify(params).slice(0, 60)}`)
    const error = core.request_error(JSON.stringify({ method, params }))
    assert.ok(error.length > 0, method)
  }
  for (const input of [null, undefined, [], 'x', {}, { method: 'status' }, { method: 'files', params: {}, unknown: 1 },
    { method: 'status', params: {}, tab: 'ABC' }, { method: 'status', params: {}, tab: '0123456789ABCDEF' }]) {
    assert.throws(() => parseRequest(input), /Invalid Studio request|Unknown Studio command/)
  }
  for (const [raw, pattern] of [
    [JSON.stringify({ method: 'tabs', params: {}, tab: '0123456789abcdef' }), /List tabs without a tab selector/],
    [JSON.stringify({ method: 'shell', params: {} }), /Unknown Studio command/],
    [JSON.stringify({ method: 'read', params: { path: '../App.swift' } }), /Use a project path returned by files/],
    [JSON.stringify({ method: 'tap', params: { x: 1 } }), /Supply one label or both x and y/],
    [JSON.stringify({ method: 'run', params: { platform: 'mac' } }), /expected one of "ios"\|"android"/],
  ]) assert.throws(() => parseRequest(JSON.parse(raw)), pattern)

  assert.equal(core.project_path_valid('ios/App.swift'), true)
  assert.equal(core.project_path_valid('ios/App.swift.'), false)
  assert.equal(core.path_valid('android', 'res/layout/main.xml'), true)
  assert.equal(core.path_valid('android', 'res/-bad/main.xml'), false)
  assert.equal(core.tab_id_valid('0123456789abcdef'), true)
  assert.equal(core.tab_id_valid('0123456789ABCDEF'), false)
  assert.equal(core.sha_hex_valid('a'.repeat(64)), true)
  assert.equal(core.sha_hex_valid('g'.repeat(64)), false)
  assert.equal(core.source_valid('text'), true)
  assert.equal(core.source_valid('a\0b'), false)
})

test('JSON-RPC, browser handshake and MCP tool formatting go through Blood helpers', () => {
  assert.equal(core.valid_ready('{"type":"ready","name":"Project"}'), true)
  assert.equal(core.ready_name('{"type":"ready","name":"Project"}'), 'Project')
  assert.equal(core.valid_ready('{"type":"ready","name":"  "}'), false)
  assert.equal(core.valid_ready('{"type":"ready","name":"Bad\\u0001"}'), false)
  assert.equal(core.valid_ready('{"type":"ready","name":"A","extra":1}'), false)
  assert.equal(core.valid_ready('{"type":"ready","name":"A","name":"B"}'), false)
  assert.equal(core.valid_ready('{"type":"other","name":"A"}'), false)
  assert.equal(core.ready_name('{"type":"ready","name":"  "}'), '')

  assert.equal(core.valid_reply('{"id":"abc","result":123}'), true)
  assert.equal(core.valid_reply('{"id":"abc","result":null}'), true)
  assert.equal(core.valid_reply('{"id":"abc","error":"no"}'), true)
  assert.equal(core.valid_reply('{"id":"abc","error":3}'), false)
  assert.equal(core.valid_reply('{"id":"abc"}'), false)
  assert.equal(core.valid_reply('{"id":"abc","result":1,"error":"x"}'), false)
  assert.equal(core.valid_reply('{"id":1,"result":1}'), false)
  assert.equal(core.valid_reply('{"id":"abc","result":1,"extra":2}'), false)

  assert.equal(core.browser_request('id-1', 'tap', '{"x":1,"y":2}'),
    '{"id":"id-1","method":"tap","params":{"x":1,"y":2}}')
  assert.equal(core.browser_request('a"b', 'read', '{"path":"ios/App.swift"}'),
    '{"id":"a\\"b","method":"read","params":{"path":"ios/App.swift"}}')
  assert.equal(core.browser_request('id', 'inspect', ''),
    '{"id":"id","method":"inspect","params":null}')
  assert.equal(core.result_response('{"saved":true}'), '{"result":{"saved":true}}')
  assert.equal(core.empty_response(), '{}')
  assert.equal(core.error_response('bad\x01\r\nline\t\x9f"quote'),
    '{"error":"bad\\nline\\t\\"quote"}')
  assert.equal(core.error_response('\x01\x02'), '{"error":"Studio request failed."}')
  assert.equal(core.error_response('x'.repeat(5000)).length, '{"error":""}'.length + 4096)

  const textResult = { ok: true }
  assert.deepEqual(toolResponse('status', textResult),
    { content: [{ type: 'text', text: JSON.stringify(textResult) }] })
  assert.deepEqual(toolResponse('screenshot', { base64: 'AA==' }),
    { content: [{ type: 'image', mimeType: 'image/png', data: 'AA==' }] })
  assert.deepEqual(toolError(new Error('nope')),
    { isError: true, content: [{ type: 'text', text: 'nope' }] })
  assert.deepEqual(toolError('plain'), { isError: true, content: [{ type: 'text', text: 'plain' }] })
})

test('read result validation and protocol/bridge wiring use the Blood engine', () => {
  const text = 'struct Project {}'
  assert.deepEqual(validateResult('read', { text, sha256: digest(text) }), { text, sha256: digest(text) })
  assert.throws(() => validateResult('read', { text, sha256: '0'.repeat(64) }), /SHA-256/)
  assert.throws(() => validateResult('read', { text: 'a\0b', sha256: digest('a\0b') }), /SHA-256/)
  assert.throws(() => validateResult('read', { text: 42, sha256: digest('42') }), /SHA-256/)
  assert.throws(() => validateResult('read', null), /SHA-256/)
  assert.equal(validateResult('status', { ok: true }).ok, true)

  assert.equal(core.read_result_valid(JSON.stringify({ text, sha256: digest(text) }), digest(text)), true)
  assert.equal(core.read_result_valid(JSON.stringify({ text, sha256: '0'.repeat(64) }), digest(text)), false)
  assert.match(protocolSource, /import makeStudioAgentBridge from '\.\.\/\.\.\/runtime\/wasm\/studio-agent-bridge\.mjs'/)
  assert.match(protocolSource, /core\.parse_request\(/)
  assert.match(protocolSource, /core\.command_timeout_ms\(/)
  assert.match(protocolSource, /core\.read_result_valid\(/)
  assert.match(protocolSource, /core\.tool_response\(/)
  assert.match(bridgeSource, /import makeStudioAgentBridge from '\.\.\/\.\.\/runtime\/wasm\/studio-agent-bridge\.mjs'/)
  assert.match(bridgeSource, /core\.ready_name\(/)
  assert.match(bridgeSource, /core\.valid_reply\(/)
  assert.match(bridgeSource, /core\.browser_request\(/)
  assert.match(bridgeSource, /core\.result_response\(/)
  assert.match(bridgeSource, /core\.error_response\(/)
  assert.match(bridgeSource, /core\.action_for\(/)
  assert.match(bridgeSource, /core\.route\(/)
  assert.doesNotMatch(bridgeSource, /JSON\.stringify\(\{ result \}\)/)
  assert.doesNotMatch(bridgeSource, /JSON\.stringify\(\{ error: detail/)
})
