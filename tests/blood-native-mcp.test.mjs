import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { commands } from '../agent/protocol.mjs'
import { agent } from '../agent/rules.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const binary = resolve(root, 'dist/blood/mcp')

function startClient(command, args, options = {}) {
  const child = spawn(command, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    ...options,
  })
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', chunk => { stderr += chunk })
  let buffer = ''
  let nextId = 1
  const pending = new Map()
  const exited = new Promise(resolve => child.once('exit', resolve))
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    buffer += chunk
    let at
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at)
      buffer = buffer.slice(at + 1)
      if (!line.trim()) continue
      const message = JSON.parse(line)
      if (message.id !== undefined && pending.has(message.id)) {
        const entry = pending.get(message.id)
        pending.delete(message.id)
        clearTimeout(entry.timer)
        entry.resolve(message)
      }
    }
  })
  child.once('exit', code => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(new Error(`MCP process exited (${code}): ${stderr}`))
    }
    pending.clear()
  })
  const send = message => {
    child.stdin.write(JSON.stringify(message) + '\n')
  }
  const request = (method, params) => new Promise((resolveRequest, rejectRequest) => {
    const id = nextId++
    const timer = setTimeout(() => {
      pending.delete(id)
      rejectRequest(new Error(`Timed out waiting for ${method}: ${stderr}`))
    }, 10000)
    pending.set(id, { resolve: resolveRequest, reject: rejectRequest, timer })
    send({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })
  })
  const initialize = async () => {
    const response = await request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'blood-native-mcp-test', version: '1.0.0' },
    })
    send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    return response
  }
  const close = async () => {
    if (child.exitCode !== null) return
    child.stdin.end()
    child.kill('SIGTERM')
    const timer = setTimeout(() => child.kill('SIGKILL'), 2000)
    await exited
    clearTimeout(timer)
  }
  return { child, send, request, initialize, close, stderr: () => stderr }
}

async function startControl(t) {
  const requests = []
  let handler = body => ({ ok: true, echo: body })
  const server = createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', chunk => { raw += chunk })
    req.on('end', async () => {
      let body
      try {
        body = JSON.parse(raw)
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'Invalid JSON control body.' }))
        return
      }
      requests.push({ method: req.method, url: req.url, headers: req.headers, body })
      try {
        const result = await handler(body, req)
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ result }))
      } catch (error) {
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: error.message }))
      }
    })
  })
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
  t.after(() => new Promise(resolveClose => server.close(resolveClose)))
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    handle(fn) { handler = fn },
  }
}

async function toolCall(client, name, args = {}) {
  const response = await client.request('tools/call', { name, arguments: args })
  assert.equal(response.error, undefined, `${name}: ${JSON.stringify(response)}`)
  return response.result
}

test('native Blood MCP initializes, lists exact tools/resources and serves resources', async t => {
  const control = await startControl(t)
  control.handle(body => {
    if (body.name === 'sessions') return [{ session: 'tab-1', app: 'demo-app', device: 'iphone-18-pro' }]
    if (body.name === 'devices') return [{ id: 'iphone-18-pro', name: 'iPhone 18 Pro' }]
    if (body.name === 'inspect') return {
      ok: true,
      tree: 'viewport 390x844\n  button "Continue"',
      diagnostics: [],
      boundsSummary: { controls: 1 },
    }
    return { ok: true }
  })
  const client = startClient(binary, [], {
    cwd: root,
    env: {
      ...process.env,
      WEB_SIM_URL: control.url,
      WEB_SIM_TOKEN: 'env-secret',
      WEB_SIM_SESSION: 'tab-1',
    },
  })
  t.after(() => client.close())

  const initialized = await client.initialize()
  assert.equal(initialized.result.protocolVersion, '2025-06-18')
  assert.deepEqual(initialized.result.capabilities, {
    tools: { listChanged: true },
    resources: { listChanged: true },
  })
  assert.deepEqual(initialized.result.serverInfo, { name: 'web-sim', version: '0.1.2' })
  assert.match(initialized.result.instructions, /web-sim:\/\/sessions/)

  const ping = await client.request('ping')
  assert.deepEqual(ping.result, {})

  const listedTools = (await client.request('tools/list')).result.tools
  assert.equal(listedTools.length, 44)
  assert.equal(Object.keys(commands).length, 44)
  const expectedNames = new Set(Object.keys(commands).map(name => agent.mcp_prefix() + agent.mcp_tool_command(name)))
  assert.deepEqual(new Set(listedTools.map(tool => tool.name)), expectedNames)
  for (const tool of listedTools) {
    const commandName = tool.name.slice(agent.mcp_prefix().length)
    const command = commandName === 'accessibility_audit' ? 'audit' : commandName
    const source = commands[command]
    assert.ok(source, `unknown command ${command}`)
    assert.equal(tool.description, source.description, tool.name)
    assert.deepEqual(tool.annotations, {
      readOnlyHint: source.read,
      destructiveHint: agent.changes_session(command) || command === 'clear_data',
      openWorldHint: false,
    }, tool.name)
    assert.equal(tool.inputSchema.type, 'object')
    assert.equal(tool.inputSchema.additionalProperties, false)
    assert.equal(tool.execution.taskSupport, 'forbidden')
  }

  // Exact JSON Schema and annotation parity with the Node reference server.
  const reference = startClient(process.execPath, [resolve(root, 'agent/mcp.mjs')], { cwd: root })
  t.after(() => reference.close())
  await reference.initialize()
  const referenceTools = (await reference.request('tools/list')).result.tools
  assert.deepEqual(listedTools, referenceTools)
  const listedResources = (await client.request('resources/list')).result
  const referenceResources = (await reference.request('resources/list')).result
  assert.deepEqual(listedResources, referenceResources)
  assert.deepEqual(listedResources.resources.map(resource => resource.uri), [
    'web-sim://sessions',
    'web-sim://devices',
    'web-sim://active/tree',
  ])

  const sessions = await client.request('resources/read', { uri: 'web-sim://sessions' })
  assert.deepEqual(sessions.result.contents, [{
    uri: 'web-sim://sessions',
    mimeType: 'application/json',
    text: JSON.stringify([{ session: 'tab-1', app: 'demo-app', device: 'iphone-18-pro' }]),
  }])
  const devices = await client.request('resources/read', { uri: 'web-sim://devices' })
  assert.deepEqual(JSON.parse(devices.result.contents[0].text), [{ id: 'iphone-18-pro', name: 'iPhone 18 Pro' }])
  const tree = await client.request('resources/read', { uri: 'web-sim://active/tree' })
  const treeText = JSON.parse(tree.result.contents[0].text)
  assert.equal(treeText.session, 'tab-1')
  assert.match(treeText.tree, /button "Continue"/)
  assert.ok(Array.isArray(treeText.diagnostics))
  const inspectRequest = control.requests.find(request => request.body.name === 'inspect')
  assert.deepEqual(inspectRequest.body, {
    name: 'inspect',
    args: { session: 'tab-1', tree: true, bounds: true },
  })
  for (const request of control.requests) {
    assert.equal(request.method, 'POST')
    assert.equal(request.url, '/command')
    assert.equal(request.headers.authorization, 'Bearer env-secret')
  }

  const missing = await client.request('resources/read', { uri: 'web-sim://missing' })
  assert.equal(missing.error.code, -32602)
  assert.match(missing.error.message, /Resource web-sim:\/\/missing not found/)
})

test('native Blood MCP tools/call forwards via HTTP and shapes payloads/images/errors', async t => {
  const control = await startControl(t)
  control.handle(body => {
    const args = body.args || {}
    switch (body.name) {
      case 'status':
        return { ok: true, app: 'demo-app', runtime: 'ios', width: 390, height: 844 }
      case 'tap':
        return { ok: true, tapped: args.label }
      case 'screenshot':
        return { ok: true, png: 'iVBORw0KGgo=', width: 64, height: 128 }
      case 'assert':
        return args.label === 'Missing'
          ? { ok: false, timedOut: true, diff: [{ predicate: 'label', expected: 'Missing', actual: 'absent' }] }
          : { ok: true, assertions: 1, checks: [{ type: 'label' }] }
      case 'batch':
        return {
          ok: false,
          completed: 2,
          stopped: false,
          steps: [
            { ok: false, error: 'Assertion failed' },
            { ok: true, result: { app: 'demo-app' } },
          ],
        }
      case 'audit':
        return {
          ok: false,
          summary: { missingLabels: 1, undersized: 0 },
          issues: [{ type: 'missing-label', label: '' }],
        }
      case 'location':
        return {
          ok: true,
          action: 'start',
          route: args.route,
          source: args.gpx ? 'gpx' : 'preset',
          speed: args.speed,
        }
      case 'record':
        return { ok: true, dataBase64: 'YWJj', extra: 1 }
      default:
        return { ok: true, echo: body }
    }
  })
  const client = startClient(binary, ['--url', control.url, '--token', 'flag-secret'], { cwd: root })
  t.after(() => client.close())
  await client.initialize()

  const status = await toolCall(client, 'sim_status')
  assert.equal(status.isError, undefined)
  assert.deepEqual(JSON.parse(status.content[0].text), {
    ok: true, app: 'demo-app', runtime: 'ios', width: 390, height: 844,
  })
  assert.deepEqual(control.requests.at(-1).body, { name: 'status', args: {} })
  assert.equal(control.requests.at(-1).headers.authorization, 'Bearer flag-secret')

  const tap = await toolCall(client, 'sim_tap', { label: 'Continue' })
  assert.deepEqual(JSON.parse(tap.content[0].text), { ok: true, tapped: 'Continue' })
  assert.deepEqual(control.requests.at(-1).body, {
    name: 'tap',
    args: { label: 'Continue', units: 'px', duration: 65 },
  })

  const screenshot = await toolCall(client, 'sim_screenshot')
  assert.equal(screenshot.isError, undefined)
  assert.equal(screenshot.content.length, 2)
  assert.deepEqual(JSON.parse(screenshot.content[0].text), { ok: true, width: 64, height: 128 })
  assert.deepEqual(screenshot.content[1], {
    type: 'image',
    data: 'iVBORw0KGgo=',
    mimeType: 'image/png',
  })
  assert.deepEqual(control.requests.at(-1).body, { name: 'screenshot', args: {} })

  const assertPass = await toolCall(client, 'sim_assert', { label: 'Continue' })
  assert.equal(assertPass.isError, undefined)
  assert.equal(JSON.parse(assertPass.content[0].text).ok, true)
  assert.deepEqual(control.requests.at(-1).body, {
    name: 'assert',
    args: { label: 'Continue', timeout: 15000 },
  })

  const assertFail = await toolCall(client, 'sim_assert', { label: 'Missing', timeout: 100 })
  assert.equal(assertFail.isError, true)
  const assertFailJson = JSON.parse(assertFail.content[0].text)
  assert.equal(assertFailJson.ok, false)
  assert.deepEqual(assertFailJson.diff[0], { predicate: 'label', expected: 'Missing', actual: 'absent' })
  assert.deepEqual(control.requests.at(-1).body, {
    name: 'assert',
    args: { label: 'Missing', timeout: 100 },
  })

  const batch = await toolCall(client, 'sim_batch', {
    stopOnError: false,
    steps: [
      { command: 'assert', args: { label: 'NoSuch', timeout: 100 } },
      { command: 'status' },
    ],
  })
  assert.equal(batch.isError, true)
  const batchJson = JSON.parse(batch.content[0].text)
  assert.equal(batchJson.ok, false)
  assert.equal(batchJson.completed, 2)
  assert.equal(batchJson.stopped, false)
  assert.equal(batchJson.steps[0].ok, false)
  assert.deepEqual(control.requests.at(-1).body, {
    name: 'batch',
    args: {
      stopOnError: false,
      steps: [
        { command: 'assert', args: { label: 'NoSuch', timeout: 100 } },
        { command: 'status' },
      ],
    },
  })

  const audit = await toolCall(client, 'sim_accessibility_audit')
  assert.equal(audit.isError, undefined)
  const auditJson = JSON.parse(audit.content[0].text)
  assert.equal(auditJson.summary.missingLabels, 1)
  assert.equal(auditJson.issues.length, 1)
  assert.equal(control.requests.at(-1).body.name, 'audit')
  assert.deepEqual(control.requests.at(-1).body.args, {})

  const record = await toolCall(client, 'sim_record', { action: 'status' })
  assert.equal(record.isError, undefined)
  assert.deepEqual(JSON.parse(record.content[0].text), { ok: true, extra: 1, hasData: true })

  const dir = await mkdtemp(join(tmpdir(), 'blood-native-mcp-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const gpxPath = join(dir, 'route.gpx')
  const gpxText = '<?xml version="1.0"?><gpx><trk><trkseg><trkpt lat="37.1" lon="-122.1"/></trkseg></trk></gpx>'
  await writeFile(gpxPath, gpxText)
  const gpx = await toolCall(client, 'sim_location', { route: gpxPath, speed: 4 })
  assert.equal(JSON.parse(gpx.content[0].text).source, 'gpx')
  assert.deepEqual(control.requests.at(-1).body, {
    name: 'location',
    args: { route: gpxPath, speed: 4, stop: false, gpx: gpxText },
  })
  const preset = await toolCall(client, 'sim_location', { route: 'city-loop' })
  assert.equal(JSON.parse(preset.content[0].text).source, 'preset')
  assert.deepEqual(control.requests.at(-1).body, {
    name: 'location',
    args: { route: 'city-loop', speed: 1, stop: false },
  })

  const beforeSemantic = control.requests.length
  const invalidAssert = await toolCall(client, 'sim_assert', {})
  assert.equal(invalidAssert.isError, true)
  assert.match(invalidAssert.content[0].text, /at least one condition/)
  assert.equal(control.requests.length, beforeSemantic)

  const unknown = await toolCall(client, 'sim_nope')
  assert.equal(unknown.isError, true)
  assert.match(unknown.content[0].text, /Tool sim_nope not found/)
})
