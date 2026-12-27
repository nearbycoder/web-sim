import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { WebSocket } from 'ws'
import { agentBridge } from '../agent/bridge.mjs'
import { request } from '../agent/client.mjs'
import { address } from '../agent/connection.mjs'
import { commandTimeout, parseRequest, requestBytes, sourceBytes } from '../agent/protocol.mjs'

const scratch = resolve(import.meta.dirname, '../../.work/studio/agent')
const agent = resolve(import.meta.dirname, '../agent')
const path = 'ios/App.swift'
const digest = text => createHash('sha256').update(text).digest('hex')
const source = text => ({ text, sha256: digest(text) })
const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4XmMQqd//HwAETwJSLam8WQAAAABJRU5ErkJggg=='

// No Studio process, browser, toolchain or network access beyond this private
// ephemeral loopback listener. Each test has its own credential directory.
async function fixture(t) {
  await mkdir(scratch, { recursive: true, mode: 0o700 })
  const cwd = await mkdtemp(join(scratch, 'test-'))
  const local = createServer((_, res) => res.writeHead(404).end())
  let bridge
  t.after(async () => {
    try { bridge?.close() }
    finally {
      await new Promise(resolve => local.close(resolve))
      await rm(cwd, { force: true, recursive: true })
    }
  })
  local.listen(0, '127.0.0.1')
  await once(local, 'listening')
  const port = local.address().port, stateDir = join(cwd, 'private')
  const options = { port, stateDir }
  bridge = agentBridge(options)
  local.on('upgrade', (req, socket, head) => bridge.upgrade(req, socket, head))
  const origin = 'http://127.0.0.1:' + port
  const file = address(options).file
  const { token } = JSON.parse(await readFile(file, 'utf8'))
  const headers = { Authorization: 'Bearer ' + token }
  const connect = (role, options) => {
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/studio/agent/' + role, options)
    ws.on('error', () => {})
    return ws
  }
  async function tab(name, handler) {
    const ws = connect('browser', { origin })
    await once(ws, 'open')
    if (handler) ws.on('message', data => {
      const { id, method, params } = JSON.parse(data)
      try { ws.send(JSON.stringify({ id, result: handler(method, params) })) }
      catch (error) { ws.send(JSON.stringify({ id, error: error.message })) }
    })
    if (name) {
      ws.send(JSON.stringify({ type: 'ready', name }))
      ws.ping()
      await once(ws, 'pong')
    }
    return ws
  }
  async function raw(message) {
    const ws = connect('cli', { headers })
    await once(ws, 'open')
    ws.send(typeof message === 'string' ? message : JSON.stringify(message))
    return JSON.parse((await once(ws, 'message'))[0])
  }
  const call = (method, params, extra) => request(method, params, { ...options, ...extra })
  return { bridge, options, connect, call, raw, tab, file, token, headers, origin, cwd }
}

test('private process credentials, strict WebSocket roles, rotation and shutdown', async t => {
  assert.equal(address().dir, resolve(scratch, '../agent-4180'))
  for (const port of [0, -1, 65536, 1.1, NaN, '4180']) assert.throws(() => address({ port }))
  const { options, file, bridge, connect, token, origin, headers, call } = await fixture(t)
  assert.match(token, /^[0-9a-f]{64}$/)
  assert.equal((await stat(options.stateDir)).mode & 0o777, 0o700)
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  assert.throws(() => agentBridge(options), /already owns/)
  for (const [role, values] of [
    ['browser', {}], ['browser', { headers }], ['browser', { origin: 'null' }],
    ['browser', { origin: origin.replace('127.0.0.1', 'localhost') }], ['browser', { origin: origin + '/' }],
    ['browser?token=x', { origin }], ['other', { origin }], ['cli', {}],
    ['cli', { origin, headers }], ['cli', { headers: { ...headers, Origin: '' } }],
    ['cli', { headers: { Authorization: 'Bearer ' + '0'.repeat(64) } }],
    ['cli', { headers: { ...headers, Host: 'example.invalid' } }], ['cli?token=' + token, {}],
  ]) await assert.rejects(once(connect(role, values), 'open'))
  assert.deepEqual(await call('tabs'), { tabs: [] })
  await assert.rejects(call('status'), /Enable agent access/)
  await chmod(file, 0o644)
  await assert.rejects(call('tabs'), /private/)
  await chmod(file, 0o600)
  bridge.close()
  bridge.close()
  await assert.rejects(stat(file), { code: 'ENOENT' })
  await assert.rejects(call('status'), /Start Studio/)
  await assert.rejects(once(connect('browser', { origin }), 'open'))
  const next = agentBridge(options)
  try { assert.notEqual(JSON.parse(await readFile(file, 'utf8')).token, token) }
  finally { next.close() }
})

test('recovery replaces stale credentials and never follows a credential symlink', async t => {
  const { bridge, options, file, token, call, cwd } = await fixture(t)
  bridge.close()
  const { stdout } = await promisify(execFile)(process.execPath, ['-p', 'process.pid'], { cwd, timeout: 5000 })
  const stale = JSON.stringify({ port: options.port, token, pid: Number(stdout) })
  await writeFile(file, stale, { mode: 0o600 })
  await assert.rejects(call('tabs'), /Start Studio/)
  const recovered = agentBridge(options)
  try {
    const active = JSON.parse(await readFile(file, 'utf8'))
    assert.notEqual(active.token, token)
    assert.equal(active.pid, process.pid)
  } finally { recovered.close() }
  const unrelated = join(cwd, 'unrelated')
  await writeFile(unrelated, stale, { mode: 0o600 })
  await symlink(unrelated, file)
  assert.throws(() => agentBridge(options))
  await assert.rejects(call('tabs'))
  assert.equal(await readFile(unrelated, 'utf8'), stale)
})

test('an enabled tab can only answer its own requests and explicit IDs never fall back', async t => {
  const { tab, call } = await fixture(t)
  const idle = await tab()
  assert.deepEqual(await call('tabs'), { tabs: [] })
  idle.send('{"method":"restart","params":{}}')
  await once(idle, 'close')
  const first = await tab('Same name'), second = await tab('Same name')
  const { tabs } = await call('tabs')
  assert.equal(tabs.length, 2)
  assert.notEqual(tabs[0].id, tabs[1].id)
  await assert.rejects(call('status'), /Multiple/)
  const selected = { tab: tabs[0].id }
  const pending = call('inspect', {}, selected)
  const [data] = await once(first, 'message')
  const { id, ...body } = JSON.parse(data)
  assert.equal(typeof id, 'string')
  assert.deepEqual(body, { method: 'inspect', params: {} })
  second.send(JSON.stringify({ id, result: 'wrong' }))
  second.ping()
  await once(second, 'pong')
  first.send(JSON.stringify({ id, result: 'right' }))
  assert.equal(await pending, 'right')
  const running = call('run', { platform: 'android' }, selected)
  await once(first, 'message')
  first.close()
  await assert.rejects(running, /disconnected/)
  await assert.rejects(call('restart', {}, selected), /no longer available/)
  assert.deepEqual((await call('tabs')).tabs, tabs.slice(1))
})

test('strict commands and limits apply at the bridge even to raw, authenticated clients', async t => {
  const { raw, tab, connect, headers } = await fixture(t)
  let calls = 0
  await tab('Ready', () => ++calls)
  const bad = [
    ['install', {}], ['shell', {}], ['device', {}], ['debug', {}], ['upload', {}], ['deploy', {}],
    ['export', {}], ['constructor', {}], ['__proto__', {}], ['status', []], ['events', { limit: 5 }],
    ['read', { path: '../App.swift' }], ['read', { path: 'ios//App.swift' }], ['read', { path: '/etc/passwd' }],
    ['read', { path: 'ios\\a' }], ['read', { path: 'ios/./A.m' }], ['read', { path: 'ios/a\0' }],
    ['read', { path: 'ios/__proto__/A.m' }], ['read', { path: 'constructor' }],
    ['read', { path: 'other/App.m' }], ['read', { path: 'ios/Project.ipa' }], ['read', { path: 'android/app.apk' }],
    ['write', { path, text: 'bad' }], ['write', { path, text: 'bad', expected: 'a'.repeat(63) }],
    ['write', { path, text: '😀'.repeat(sourceBytes / 4 + 1), expected: digest('') }],
    ['run', { platform: 'mac' }], ['run', { platform: 'ios', debug: true }], ['type', { text: 42 }],
    ['type', { text: 'x'.repeat(16385) }], ['tap', {}], ['tap', { x: 1 }], ['tap', { x: 1, y: -1 }],
    ['tap', { x: 1, y: 2, label: 'X' }], ['tap', { x: '1', y: 0 }], ['tap', { label: ' ' }],
    ['screenshot', { out: '/tmp/out' }], ['restart', { tab: 'anything' }],
  ]
  for (const [method, params] of bad) {
    assert.throws(() => parseRequest({ method, params }))
    assert.ok((await raw({ method, params })).error, method)
  }
  for (const msg of ['[', null, {}, { method: 'status' }, { method: 'files', params: {}, unknown: 1 }]) {
    assert.ok((await raw(msg)).error)
  }
  const large = connect('cli', { headers })
  await once(large, 'open')
  large.send('x'.repeat(requestBytes + 1))
  await once(large, 'close')
  assert.equal(calls, 0)
  for (const path of ['ios/App.m', 'android/AndroidManifest.xml', 'android/res/layout/main.xml', 'android/app/Main.kt']) {
    assert.deepEqual(parseRequest({ method: 'read', params: { path } }).params, { path })
  }
})

test('writes require a matching read of an existing file and retain the editor precondition', async t => {
  const { tab, call } = await fixture(t)
  let text = 'one\r\n', writes = 0, intervening = false
  await tab('Notes', (method, params) => {
    if (params.path !== path) throw new Error('Missing file.')
    if (method === 'read') {
      const current = source(text)
      if (intervening) text = 'edited manually'
      return current
    }
    if (params.expected !== digest(text)) throw new Error('Editor conflict.')
    writes++
    text = params.text
    return { saved: true }
  })
  const original = await call('read', { path })
  assert.deepEqual(original, source(text))
  const replacement = { path, text: 'two ☀️', expected: original.sha256 }
  await assert.rejects(call('write', { ...replacement, path: 'ios/Absent.swift' }), /Missing file/)
  assert.deepEqual(await call('write', replacement), { saved: true })
  await assert.rejects(call('write', replacement), /Source changed/)
  intervening = true
  await assert.rejects(call('write', { ...replacement, expected: digest(text) }), /Editor conflict/)
  assert.equal(text, 'edited manually')
  assert.equal(writes, 1)
})

test('a new tab during write preflight requires explicit selection before mutation', async t => {
  const { tab, call } = await fixture(t)
  const first = await tab('First')
  const write = call('write', { path, text: 'after', expected: digest('before') })
  const [data] = await once(first, 'message')
  const { id, method } = JSON.parse(data)
  assert.equal(method, 'read')
  await tab('Second')
  first.send(JSON.stringify({ id, result: source('before') }))
  await assert.rejects(write, /Multiple/)
})

test('timeouts and cancelled preflights discard late responses without retargeting a write', async t => {
  const { tab, call } = await fixture(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const ws = await tab('Preview')
  const controller = new AbortController()
  const result = call('write', { path, text: 'after', expected: digest('before') }, { signal: controller.signal })
  const [preflight] = await once(ws, 'message')
  assert.equal(JSON.parse(preflight).method, 'read')
  await assert.rejects(call('write', { path, text: 'second', expected: digest('before') }), /in progress/)
  controller.abort()
  await assert.rejects(result, { name: 'AbortError' })
  const timeout = call('events', {}, { timeoutMs: 100 })
  const [events] = await once(ws, 'message')
  assert.equal(JSON.parse(events).method, 'events')
  t.mock.timers.tick(100)
  await assert.rejects(timeout, /timed out/)
  ws.send(JSON.stringify({ id: JSON.parse(preflight).id, result: source('before') }))
  ws.send(JSON.stringify({ id: JSON.parse(events).id, result: 'late' }))
  const next = call('status')
  const [status] = await once(ws, 'message')
  assert.equal(JSON.parse(status).method, 'status')
  ws.send(JSON.stringify({ id: JSON.parse(status).id, result: 'online' }))
  assert.equal(await next, 'online')
  const stuck = call('inspect')
  await once(ws, 'message')
  t.mock.timers.tick(commandTimeout('inspect'))
  await assert.rejects(stuck, /tab timed out/)
  t.mock.timers.reset()
})

test('invalid browser replies cannot be used for writes or PNG output', async t => {
  const { tab, call } = await fixture(t)
  const corrupted = Buffer.from(base64, 'base64')
  corrupted[42] ^= 1
  const screenshots = ['not an image', corrupted.toString('base64')]
  const ws = await tab('Invalid', method => method === 'read'
    ? { text: 'different', sha256: digest('before') }
    : { base64: screenshots.shift() })
  await assert.rejects(call('write', { path, text: 'after', expected: digest('before') }), /SHA-256/)
  await assert.rejects(call('screenshot'), /Invalid Studio PNG/)
  await assert.rejects(call('screenshot'), /Invalid Studio PNG/)
  ws.send('{"type":"ready","name":"duplicate"}')
  await once(ws, 'close')
  assert.deepEqual(await call('tabs'), { tabs: [] })
})

test('actual CLI and stdio MCP transports share commands, tab routing, edits and screenshot delivery', async t => {
  const { tab, options, cwd } = await fixture(t)
  let text = 'original'
  await tab('Project', (method, params) => {
    if (method === 'read') return source(text)
    if (method === 'write') text = params.text
    if (method === 'screenshot') return { base64 }
    return { method, params }
  })
  const env = { STUDIO_PORT: String(options.port), STUDIO_AGENT_DIR: options.stateDir }
  async function cli(args, stdin = '') {
    const pending = promisify(execFile)(process.execPath, [join(agent, 'cli.mjs'), ...args], { cwd, env, timeout: 8000 })
    pending.child.stdin.end(stdin)
    return JSON.parse((await pending).stdout)
  }
  const { tabs: [enabled] } = await cli(['tabs'])
  assert.equal(enabled.name, 'Project')
  assert.deepEqual(await cli(['--tab', enabled.id, 'tap', '0', '14.5']), { method: 'tap', params: { x: 0, y: 14.5 } })
  const { sha256 } = await cli(['read', path])
  const replacement = '\uFEFFstruct Project { /* 🎨 */ }\r\n'
  await cli(['write', path, '--expected', sha256], replacement)
  assert.equal(text, replacement)
  await assert.rejects(cli(['write', path, '--expected', sha256], 'old'), /Source changed/)
  assert.deepEqual(await cli(['run', 'ios']), { method: 'run', params: { platform: 'ios' } })
  const output = await cli(['screenshot', '--out', 'preview.png'])
  assert.deepEqual(await readFile(output.path), Buffer.from(base64, 'base64'))
  await assert.rejects(cli(['screenshot', '--out', 'preview.png']), /EEXIST/)
  await assert.rejects(cli(['shell']), /Unknown Studio command/)

  const mcp = new Client({ name: 'studio-offline-test', version: '1' })
  t.after(() => mcp.close())
  await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [join(agent, 'mcp.mjs')], cwd, env }))
  const { tools } = await mcp.listTools()
  assert.deepEqual(tools.map(tool => tool.name).sort(),
    'events files inspect read restart run screenshot status tabs tap type write'.split(' ').map(name => 'studio_' + name))
  const editTool = tools.find(tool => tool.name === 'studio_write')
  assert.equal(editTool.annotations.readOnlyHint, false)
  assert.deepEqual(editTool.inputSchema.required.sort(), ['expected', 'path', 'text'])
  const invoke = (method, args = {}) => mcp.callTool({ name: 'studio_' + method, arguments: args })
  const execute = async (method, args) => JSON.parse((await invoke(method, args)).content[0].text)
  assert.deepEqual(await execute('tabs'), { tabs: [enabled] })
  assert.deepEqual(await execute('read', { path }), source(replacement))
  await execute('write', { path, text: 'edited by MCP', expected: digest(replacement) })
  assert.equal(text, 'edited by MCP')
  assert.deepEqual(await execute('tap', { tab: enabled.id, label: 'Done' }), { method: 'tap', params: { label: 'Done' } })
  assert.deepEqual(await execute('type', { text: 'hi' }), { method: 'type', params: { text: 'hi' } })
  assert.equal((await invoke('tap', { label: 'Done', x: 0, y: 0 })).isError, true)
  assert.equal((await invoke('write', { path, text: 'missing digest' })).isError, true)
  assert.deepEqual((await invoke('screenshot')).content, [{ type: 'image', mimeType: 'image/png', data: base64 }])
  for (const method of ['inspect', 'status', 'files', 'events', 'restart']) {
    assert.deepEqual(await execute(method), { method, params: {} })
  }
})

test('a browser using localhost must match the exact hostname and port', async t => {
  const { options, connect, origin, call } = await fixture(t)
  const headers = { Host: 'localhost:' + options.port }
  await assert.rejects(once(connect('browser', { headers, origin }), 'open'))
  const ws = connect('browser', { headers, origin: 'http://' + headers.Host })
  await once(ws,'open')
  ws.send(JSON.stringify({type:'ready',name:'Local preview'}))
  ws.ping()
  await once(ws,'pong')
  assert.equal((await call('tabs')).tabs[0].name,'Local preview')
  ws.close()
})
