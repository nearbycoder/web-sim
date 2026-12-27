import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeStudioAgentClient from '../runtime/wasm/studio-agent-client.mjs'
import { address } from '../studio/agent/connection.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = resolve(root, 'blood/studio-agent-client')
const core = makeStudioAgentClient({})
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const bloodTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const generatedPath = resolve(root, 'runtime/wasm/studio-agent-client.mjs')
const generated = readFileSync(generatedPath, 'utf8')
const wiring = Object.fromEntries(['connection', 'client', 'cli', 'mcp'].map(name =>
  [name, readFileSync(resolve(root, 'studio/agent', name + '.mjs'), 'utf8')]))

const token = '0123456789abcdef'.repeat(4)

test('studio-agent-client is a pure zero-unsafe zero-import Blood Wasm engine', () => {
  assert.ok(existsSync(generatedPath))
  assert.ok(existsSync(resolve(pkg, 'src/lib_tests.blood')))
  assert.match(manifest, /name:\s*"studio-agent-client"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.doesNotMatch(source, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.doesNotMatch(bloodTests, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.doesNotMatch(source, /\bneeds\s*\{/)
  assert.equal(abi.name, 'studio-agent-client')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.ws, undefined)
  assert.equal((bloodTests.match(/^test "/gm) ?? []).length, 7)

  const exported = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(exported.length, abi.exports.length)
  for (const name of exported) assert.ok(abi.exports.some(spec => spec.name === name), `ABI missing ${name}`)
  for (const name of [
    'valid_port', 'port_error', 'connection_host', 'ws_url', 'valid_token', 'normalize_token',
    'valid_pid', 'credentials_valid', 'credentials_error', 'authorization', 'connection_error',
    'client_error', 'offline_error', 'mcp_error', 'cli_usage', 'parse_cli',
    'stdio_line_end', 'stdio_payload_length', 'stdio_append_ok', 'stdio_frame_error',
    'stdio_encode_message', 'stdio_newline', 'stdio_trim_line',
  ]) assert.ok(exported.includes(name), `missing export ${name}`)

  assert.match(generated, /^\/\/ Generated from blood\/studio-agent-client\/ by scripts\/compile-blood\.mjs\./)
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

test('connection port, host, URL and credential validation are pure Blood', () => {
  for (const port of [1, 4180, 65535]) assert.equal(core.valid_port(port), true)
  for (const port of [0, -1, 65536, 1.1, NaN]) assert.equal(core.valid_port(port), false)
  assert.equal(core.port_error(4180), '')
  assert.equal(core.port_error(0), 'Invalid Studio port.')
  assert.equal(core.connection_host(4180), '127.0.0.1:4180')
  assert.equal(core.ws_url(4180), 'ws://127.0.0.1:4180/studio/agent/cli')
  assert.equal(core.valid_token(token), true)
  assert.equal(core.valid_token(token.toUpperCase()), false)
  assert.equal(core.valid_token(token.slice(0, 63)), false)
  assert.equal(core.valid_token(''), false)
  assert.equal(core.normalize_token(token.toUpperCase()), token)
  assert.equal(core.normalize_token('short'), '')
  assert.equal(core.normalize_token('g'.repeat(64)), '')
  assert.equal(core.valid_pid(1), true)
  assert.equal(core.valid_pid(42), true)
  assert.equal(core.valid_pid(9007199254740991), true)
  for (const pid of [0, -1, 1.5, 9007199254740992, NaN]) assert.equal(core.valid_pid(pid), false)

  const credentials = JSON.stringify({ port: 4180, pid: 123, token })
  assert.equal(core.credentials_valid(credentials, 4180), true)
  assert.equal(core.credentials_error(credentials, 4180), '')
  assert.equal(core.credentials_valid(credentials, 4181), false)
  for (const bad of [
    JSON.stringify({ port: '4180', pid: 123, token }),
    JSON.stringify({ port: 4180, pid: 0, token }),
    JSON.stringify({ port: 4180, pid: 1.5, token }),
    JSON.stringify({ port: 4180, pid: 123, token: token.toUpperCase() }),
    JSON.stringify({ port: 4180, pid: 123, token: 'bad' }),
    '{not json',
    'null',
  ]) {
    assert.equal(core.credentials_valid(bad, 4180), false, bad)
    assert.equal(core.credentials_error(bad, 4180), 'Invalid Studio agent credentials or port mismatch.')
  }
  assert.equal(core.authorization(token), 'Bearer ' + token)
  assert.equal(core.authorization('bad'), '')
  assert.equal(core.connection_error('port'), 'Invalid Studio port.')
  assert.equal(core.connection_error('private'),
    'Studio agent requires a private state directory and credential file.')
  assert.equal(core.connection_error('credentials'),
    'Invalid Studio agent credentials or port mismatch.')
  assert.equal(core.connection_error('already_owned'), 'A Studio agent already owns this state directory.')

  const location = address({ port: 4180, stateDir: resolve(root, '.work/studio/test-address') })
  assert.equal(location.host, '127.0.0.1:4180')
  for (const port of [0, -1, 65536, 1.1, NaN, '4180']) assert.throws(() => address({ port }), /Invalid Studio port/)
})

test('client, connection and MCP error formatting comes from the Blood core', () => {
  assert.equal(core.offline_error('127.0.0.1:4180'),
    'Cannot reach Studio. Start Studio on http://127.0.0.1:4180 and enable agent access.')
  assert.equal(core.client_error('too_large'), 'Studio request too large.')
  assert.equal(core.client_error('timeout'), 'Studio request timed out.')
  assert.equal(core.client_error('disconnected'), 'Studio disconnected before replying.')
  assert.equal(core.client_error('invalid_reply'), 'Invalid reply from Studio.')
  assert.equal(core.client_error('pipe_stdin'), 'Pipe replacement source to stdin.')
  assert.equal(core.client_error('read_timeout'), 'Timed out reading source.')
  assert.equal(core.client_error('source_too_large'), 'Source exceeds 256 KiB.')
  assert.equal(core.client_error('unknown_command'), 'Unknown Studio command. Use --help for usage.')
  assert.equal(core.client_error('out_only_screenshot'), '--out is only for screenshot.')
  assert.equal(core.client_error('expected_only_write'), '--expected is only for write.')
  assert.equal(core.client_error('missing'), '')
  assert.equal(core.mcp_error(''), 'Studio request failed.')
  assert.equal(core.mcp_error('   '), 'Studio request failed.')
  assert.equal(core.mcp_error('Source changed. Read the file again before writing.'),
    'Source changed. Read the file again before writing.')
})

test('CLI argument parsing handles flags, positionals, values and every command form', () => {
  assert.match(core.cli_usage(), /^Usage: node studio\/agent\/cli\.mjs \[--port PORT\]/)
  assert.match(core.cli_usage(), /screenshot \[--out FILE\]      Return base64 or save to a new PNG file$/)

  let parsed = JSON.parse(core.parse_cli(JSON.stringify(['--tab', 'abc', 'tap', '0', '14.5'])))
  assert.deepEqual(parsed, {
    help: false, error: '', method: 'tap', form: 'tap_xy', args: ['0', '14.5'],
    port: null, stateDir: null, tab: 'abc', expected: null, out: null,
  })
  parsed = JSON.parse(core.parse_cli(JSON.stringify(['--port=4200', '--state-dir', '/tmp/state',
    '--out', 'shot.png', 'screenshot'])))
  assert.equal(parsed.method, 'screenshot')
  assert.equal(parsed.form, 'none')
  assert.deepEqual(parsed.args, [])
  assert.equal(parsed.port, '4200')
  assert.equal(parsed.stateDir, '/tmp/state')
  assert.equal(parsed.out, 'shot.png')

  parsed = JSON.parse(core.parse_cli(JSON.stringify(['read', '--', '-file'])))
  assert.equal(parsed.method, 'read')
  assert.equal(parsed.form, 'read')
  assert.deepEqual(parsed.args, ['-file'])
  parsed = JSON.parse(core.parse_cli(JSON.stringify(['write', 'ios/App.swift', '--expected', 'abc'])))
  assert.equal(parsed.form, 'write')
  assert.equal(parsed.expected, 'abc')
  parsed = JSON.parse(core.parse_cli(JSON.stringify(['run', 'ios'])))
  assert.equal(parsed.form, 'run')
  assert.deepEqual(parsed.args, ['ios'])
  parsed = JSON.parse(core.parse_cli(JSON.stringify(['tap', 'Save'])))
  assert.equal(parsed.form, 'tap_label')
  assert.deepEqual(parsed.args, ['Save'])
  parsed = JSON.parse(core.parse_cli(JSON.stringify(['type', 'Hello ☀'])))
  assert.equal(parsed.form, 'type')
  assert.deepEqual(parsed.args, ['Hello ☀'])
  for (const method of ['tabs', 'status', 'files', 'inspect', 'events', 'restart']) {
    parsed = JSON.parse(core.parse_cli(JSON.stringify([method])))
    assert.equal(parsed.method, method)
    assert.equal(parsed.form, 'none')
    assert.deepEqual(parsed.args, [])
  }
  for (const args of [['--help'], ['-h'], ['-hh'], ['help', 'ignored'], []]) {
    parsed = JSON.parse(core.parse_cli(JSON.stringify(args)))
    assert.equal(parsed.help, true, JSON.stringify(args))
    assert.equal(parsed.error, '')
  }
  parsed = JSON.parse(core.parse_cli(JSON.stringify(['--port', '5', '--port', '6', 'tabs'])))
  assert.equal(parsed.port, '6')
})

test('CLI validation rejects unknown options, commands and malformed invocations', () => {
  const cases = [
    [['--bogus'], "Unknown option '--bogus'."],
    [['--port'], "Option '--port <value>' argument missing"],
    [['--port', '--tab', 'x', 'tabs'], "Option '--port' argument is ambiguous."],
    [['--help=true'], "Option '-h, --help' does not take an argument"],
    [['-x'], "Unknown option '-x'."],
    [['shell'], 'Unknown Studio command. Use --help for usage.'],
    [['read', 'x', '--out', 'y'], '--out is only for screenshot.'],
    [['status', '--expected', 'x'], '--expected is only for write.'],
  ]
  for (const [args, error] of cases) {
    const parsed = JSON.parse(core.parse_cli(JSON.stringify(args)))
    assert.equal(parsed.error, error, JSON.stringify(args))
    assert.equal(parsed.method, '')
  }
  for (const args of [['write', 'x'], ['write', 'x', '--expected', ''], ['tap', ' ', '2'],
    ['read', 'a', 'b'], ['tabs', 'extra'], ['run'], ['type']]) {
    const parsed = JSON.parse(core.parse_cli(JSON.stringify(args)))
    assert.match(parsed.error, /^Usage: node studio\/agent\/cli\.mjs/, JSON.stringify(args))
    assert.equal(parsed.method, '')
  }
  assert.match(core.parse_cli('{not json'), /Invalid CLI arguments\./)
  assert.match(core.parse_cli('[1]'), /Invalid CLI arguments\./)
})

test('MCP stdio framing scans bytes, trims CRLF, enforces limits and encodes messages', () => {
  const buffer = Buffer.from('{"jsonrpc":"2.0"}\r\n{"next":true}\n')
  const firstEnd = buffer.indexOf(10)
  assert.equal(core.stdio_line_end(buffer), firstEnd)
  assert.equal(core.stdio_line_end(Buffer.from('no newline')), -1)
  assert.equal(core.stdio_line_end(Buffer.alloc(0)), -1)
  const line = buffer.subarray(0, firstEnd)
  const length = core.stdio_payload_length(line)
  assert.equal(line.toString('utf8', 0, length), '{"jsonrpc":"2.0"}')
  assert.equal(core.stdio_payload_length(Buffer.from('abc\r\n')), 3)
  assert.equal(core.stdio_payload_length(Buffer.from('abc\n')), 3)
  assert.equal(core.stdio_payload_length(Buffer.from('abc\r')), 3)
  assert.equal(core.stdio_payload_length(Buffer.from('\r\n')), 0)
  assert.equal(core.stdio_append_ok(0, 0, 10), true)
  assert.equal(core.stdio_append_ok(10, 5, 16), true)
  assert.equal(core.stdio_append_ok(10, 7, 16), false)
  assert.equal(core.stdio_append_ok(2, 2n ** 64n - 1n, 5), false)
  assert.equal(core.stdio_frame_error(2097152), 'ReadBuffer exceeded maximum size of 2097152 bytes')
  assert.equal(core.stdio_encode_message('{"ok":true}'), '{"ok":true}\n')
  assert.equal(core.stdio_newline(), '\n')
  assert.equal(core.stdio_trim_line(Buffer.from('abc\r\n')), 'abc')
})

test('all four Studio agent modules wire the generated Blood engine', () => {
  for (const [name, text] of Object.entries(wiring)) {
    assert.match(text, /from '\.\.\/\.\.\/runtime\/wasm\/studio-agent-client\.mjs'/, name)
    assert.match(text, /makeStudioAgentClient\(\{\}\)/, name)
  }
  assert.match(wiring.connection, /core\.port_error\(/)
  assert.match(wiring.connection, /core\.connection_host\(/)
  assert.match(wiring.connection, /core\.credentials_error\(/)
  assert.match(wiring.connection, /core\.connection_error\('already_owned'\)/)
  assert.doesNotMatch(wiring.connection, /\/\^\[0-9a-f\]\{64\}\$\//)
  assert.match(wiring.client, /core\.ws_url\(/)
  assert.match(wiring.client, /core\.authorization\(/)
  assert.match(wiring.client, /core\.offline_error\(/)
  assert.match(wiring.client, /core\.client_error\('timeout'\)/)
  assert.match(wiring.cli, /core\.parse_cli\(/)
  assert.match(wiring.cli, /core\.cli_usage\(/)
  assert.doesNotMatch(wiring.cli, /parseArgs|node:util/)
  assert.match(wiring.mcp, /core\.stdio_line_end\(/)
  assert.match(wiring.mcp, /core\.stdio_payload_length\(/)
  assert.match(wiring.mcp, /core\.stdio_append_ok\(/)
  assert.match(wiring.mcp, /core\.stdio_frame_error\(/)
  assert.match(wiring.mcp, /core\.mcp_error\(/)
  assert.doesNotMatch(wiring.mcp, /StdioServerTransport/)
})
