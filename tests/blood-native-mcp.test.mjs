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
  const received = []
  const lineWaiters = []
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
      const messages = Array.isArray(message) ? message : [message]
      let delivered = false
      for (const entryMessage of messages) {
        if (entryMessage && entryMessage.id !== undefined && pending.has(entryMessage.id)) {
          const entry = pending.get(entryMessage.id)
          pending.delete(entryMessage.id)
          clearTimeout(entry.timer)
          entry.resolve(entryMessage)
          delivered = true
        }
      }
      if (!delivered) {
        received.push(message)
        while (lineWaiters.length) lineWaiters.shift()(message)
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
  const sendRaw = text => {
    child.stdin.write(text + '\n')
  }
  const nextMessage = () => new Promise((resolveMessage, rejectMessage) => {
    if (received.length) {
      resolveMessage(received.shift())
      return
    }
    const timer = setTimeout(() => {
      rejectMessage(new Error(`Timed out waiting for MCP message: ${stderr}`))
    }, 10000)
    lineWaiters.push(message => {
      clearTimeout(timer)
      const index = received.indexOf(message)
      if (index >= 0) received.splice(index, 1)
      resolveMessage(message)
    })
  })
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
  return { child, send, sendRaw, nextMessage, request, initialize, close, stderr: () => stderr }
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
  assert.deepEqual(initialized.result.serverInfo, { name: 'web-sim', version: '0.2.0' })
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

test('native Blood MCP serves prompts, resource templates and logging levels', async t => {
  const control = await startControl(t)
  control.handle(body => {
    switch (body.name) {
      case 'sessions':
        return [{ session: 'tab-1', app: 'demo-app', device: 'iphone-18-pro' }]
      case 'devices':
        return [{ id: 'iphone-18-pro', name: 'iPhone 18 Pro', width: 1179, height: 2556 }]
      case 'logs':
        return { ok: true, events: [], network: [], echo: body.args }
      case 'screenshot':
        return { ok: true, png: 'iVBORw0KGgo=', width: 390, height: 844 }
      default:
        return { ok: true }
    }
  })
  const client = startClient(binary, ['--url', control.url, '--token', 'tpl-secret'], { cwd: root })
  t.after(() => client.close())
  await client.initialize()

  const prompts = (await client.request('prompts/list')).result.prompts
  assert.ok(Array.isArray(prompts))
  assert.ok(prompts.length >= 3)
  const names = new Set(prompts.map(prompt => prompt.name))
  assert.ok(names.has('simulator-inspect'))
  assert.ok(names.has('simulator-debug'))
  assert.ok(names.has('screenshot-diff'))
  for (const prompt of prompts) {
    assert.equal(typeof prompt.description, 'string')
    assert.ok(prompt.description.length > 0)
    assert.ok(Array.isArray(prompt.arguments))
    for (const argument of prompt.arguments) {
      assert.equal(typeof argument.name, 'string')
      assert.equal(typeof argument.description, 'string')
      assert.equal(typeof argument.required, 'boolean')
    }
  }

  const inspected = await client.request('prompts/get', {
    name: 'simulator-inspect',
    arguments: { session: 'tab-1', focus: 'Continue button' },
  })
  assert.equal(inspected.error, undefined)
  assert.equal(inspected.result.messages.length, 1)
  assert.equal(inspected.result.messages[0].role, 'user')
  assert.equal(inspected.result.messages[0].content.type, 'text')
  assert.match(inspected.result.messages[0].content.text, /tab-1/)
  assert.match(inspected.result.messages[0].content.text, /Continue button/)
  assert.match(inspected.result.messages[0].content.text, /sim_inspect/)

  const debugged = await client.request('prompts/get', {
    name: 'simulator-debug',
    arguments: { issue: 'Tap on Continue does nothing' },
  })
  assert.equal(debugged.error, undefined)
  assert.match(debugged.result.messages[0].content.text, /Tap on Continue does nothing/)
  assert.match(debugged.result.messages[0].content.text, /sim_logs/)

  const diffPrompt = await client.request('prompts/get', {
    name: 'screenshot-diff',
    arguments: { baseline: '/tmp/baseline.png', diffOut: '/tmp/out-diff.png' },
  })
  assert.equal(diffPrompt.error, undefined)
  assert.match(diffPrompt.result.messages[0].content.text, /\/tmp\/baseline\.png/)
  assert.match(diffPrompt.result.messages[0].content.text, /\/tmp\/out-diff\.png/)
  assert.match(diffPrompt.result.messages[0].content.text, /sim_screenshot/)

  const unknownPrompt = await client.request('prompts/get', { name: 'missing-prompt' })
  assert.equal(unknownPrompt.error.code, -32602)
  assert.match(unknownPrompt.error.message, /Prompt missing-prompt not found/)
  const missingPromptName = await client.request('prompts/get', {})
  assert.equal(missingPromptName.error.code, -32602)

  const templatesResponse = await client.request('resources/templates/list')
  const templates = templatesResponse.result.resourceTemplates
  assert.ok(Array.isArray(templates))
  assert.equal(templates.length, 3)
  for (const template of templates) {
    assert.equal(typeof template.uriTemplate, 'string')
    assert.equal(typeof template.name, 'string')
    assert.equal(typeof template.title, 'string')
    assert.equal(typeof template.description, 'string')
    assert.equal(typeof template.mimeType, 'string')
  }
  assert.ok(templates.some(template => template.uriTemplate.includes('device')))
  assert.ok(templates.some(template => template.uriTemplate.includes('logs')))
  assert.ok(templates.some(template => template.uriTemplate.includes('screenshot')))

  const device = await client.request('resources/read', { uri: 'web-sim://devices/iphone-18-pro' })
  assert.deepEqual(JSON.parse(device.result.contents[0].text), {
    id: 'iphone-18-pro', name: 'iPhone 18 Pro', width: 1179, height: 2556,
  })
  const missingDevice = await client.request('resources/read', { uri: 'web-sim://devices/no-such-device' })
  assert.equal(missingDevice.error.code, -32602)
  assert.match(missingDevice.error.message, /Resource web-sim:\/\/devices\/no-such-device not found/)

  const logs = await client.request('resources/read', {
    uri: 'web-sim://sessions/tab-1/logs?kind=network&limit=12&after=4',
  })
  assert.equal(logs.error, undefined)
  assert.equal(JSON.parse(logs.result.contents[0].text).ok, true)
  assert.deepEqual(control.requests.at(-1).body, {
    name: 'logs',
    args: { session: 'tab-1', kind: 'network', limit: 12, after: 4 },
  })

  const shot = await client.request('resources/read', {
    uri: 'web-sim://sessions/tab-1/screenshot?maxWidth=640&framed=true',
  })
  assert.equal(shot.error, undefined)
  assert.equal(shot.result.contents[0].mimeType, 'image/png')
  assert.equal(shot.result.contents[0].blob, 'iVBORw0KGgo=')
  assert.deepEqual(control.requests.at(-1).body, {
    name: 'screenshot',
    args: { session: 'tab-1', maxWidth: 640, framed: true },
  })

  const legacyLogs = await client.request('resources/read', { uri: 'web-sim://logs/tab-1?kind=events' })
  assert.equal(legacyLogs.error, undefined)
  assert.deepEqual(control.requests.at(-1).body, {
    name: 'logs',
    args: { session: 'tab-1', kind: 'events', limit: 50, after: 0 },
  })
  const legacyShot = await client.request('resources/read', { uri: 'web-sim://screenshot/tab-1' })
  assert.equal(legacyShot.error, undefined)
  assert.deepEqual(control.requests.at(-1).body, {
    name: 'screenshot',
    args: { session: 'tab-1' },
  })

  for (const level of ['debug', 'info', 'notice', 'warning', 'error', 'critical', 'alert', 'emergency']) {
    const response = await client.request('logging/setLevel', { level })
    assert.equal(response.error, undefined, level)
    assert.deepEqual(response.result, {})
  }
  const badLevel = await client.request('logging/setLevel', { level: 'verbose' })
  assert.equal(badLevel.error.code, -32602)
  assert.match(badLevel.error.message, /Invalid logging level/)
  const missingLevel = await client.request('logging/setLevel', {})
  assert.equal(missingLevel.error.code, -32602)
})

test('native Blood MCP handles JSON-RPC batches and structured errors', async t => {
  const control = await startControl(t)
  const client = startClient(binary, ['--url', control.url], { cwd: root })
  t.after(() => client.close())
  await client.initialize()

  client.sendRaw(JSON.stringify([1, 2, 3]))
  const invalidItems = await client.nextMessage()
  assert.ok(Array.isArray(invalidItems))
  assert.equal(invalidItems.length, 3)
  for (const response of invalidItems) {
    assert.equal(response.jsonrpc, '2.0')
    assert.equal(response.id, null)
    assert.equal(response.error.code, -32600)
  }

  const batch = [
    { jsonrpc: '2.0', id: 101, method: 'ping' },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 102, method: 'prompts/list' },
    { jsonrpc: '2.0', id: 103 },
    { jsonrpc: '1.0', id: 104, method: 'ping' },
  ]
  client.sendRaw(JSON.stringify(batch))
  const batchResponse = await client.nextMessage()
  assert.ok(Array.isArray(batchResponse))
  assert.equal(batchResponse.length, 4)
  assert.equal(batchResponse[0].id, 101)
  assert.deepEqual(batchResponse[0].result, {})
  assert.equal(batchResponse[1].id, 102)
  assert.ok(Array.isArray(batchResponse[1].result.prompts))
  assert.equal(batchResponse[2].id, null)
  assert.equal(batchResponse[2].error.code, -32600)
  assert.equal(batchResponse[3].id, null)
  assert.equal(batchResponse[3].error.code, -32600)
  assert.ok(batchResponse.every(response => response.jsonrpc === '2.0'))

  const emptyBatch = await (async () => {
    client.sendRaw('[]')
    return client.nextMessage()
  })()
  assert.equal(emptyBatch.error.code, -32600)
  assert.equal(emptyBatch.id, null)

  client.sendRaw(JSON.stringify([{ jsonrpc: '2.0', method: 'notifications/initialized' }]))
  const ping = await client.request('ping')
  assert.deepEqual(ping.result, {})

  client.sendRaw('{"jsonrpc": "2.0", "id": 1')
  const parseError = await client.nextMessage()
  assert.equal(parseError.jsonrpc, '2.0')
  assert.equal(parseError.id, null)
  assert.equal(parseError.error.code, -32700)
  assert.match(parseError.error.message, /Parse error/)

  client.sendRaw(JSON.stringify({ jsonrpc: '2.0', id: 201 }))
  const invalidRequest = await client.nextMessage()
  assert.equal(invalidRequest.error.code, -32600)
  assert.equal(invalidRequest.id, null)

  client.sendRaw(JSON.stringify({ id: 202, method: 'ping' }))
  const wrongVersion = await client.nextMessage()
  assert.equal(wrongVersion.error.code, -32600)

  const unknownMethod = await client.request('does/not/exist')
  assert.equal(unknownMethod.error.code, -32601)
  assert.match(unknownMethod.error.message, /Method not found/)

  const scalarParams = await client.request('ping')
  assert.deepEqual(scalarParams.result, {})
  client.sendRaw(JSON.stringify({ jsonrpc: '2.0', id: 203, method: 'prompts/list', params: 'invalid' }))
  const invalidParamsShape = await client.nextMessage()
  assert.equal(invalidParamsShape.id, 203)
  assert.equal(invalidParamsShape.error.code, -32602)

  client.sendRaw(JSON.stringify({ jsonrpc: '2.0', id: 204, method: 'tools/call', params: {} }))
  const missingToolName = await client.nextMessage()
  assert.equal(missingToolName.error.code, -32602)
  client.sendRaw(JSON.stringify({ jsonrpc: '2.0', id: 205, method: 'resources/read', params: {} }))
  const missingUri = await client.nextMessage()
  assert.equal(missingUri.error.code, -32602)
})
