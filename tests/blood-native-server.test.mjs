import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const binary = resolve(root, 'dist/blood/server')

function write(path, text) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

async function startServer({ args = [], cwd = root, env = {} } = {}) {
  assert.ok(existsSync(binary), 'run node scripts/compile-blood.mjs server first')
  const child = spawn(binary, ['--host', '127.0.0.1', '--port', '0', ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  const deadline = Date.now() + 10000
  while (!/http:\/\/[^\s]+:\d+/.test(stdout)) {
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode}): ${stderr}`)
    if (Date.now() > deadline) {
      child.kill('SIGKILL')
      throw new Error(`server did not print listening URL: ${stdout} ${stderr}`)
    }
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  const url = stdout.match(/http:\/\/[^\s]+/)[0]
  const port = Number(new URL(url).port)
  const exited = once(child, 'exit')
  const stop = async (signal = 'SIGTERM') => {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal)
    const [code, sig] = await exited
    return { code, sig, stdout, stderr }
  }
  return { child, url, port, stop, stdout: () => stdout, stderr: () => stderr }
}

function rawRequest(port, request) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.write(request))
    const chunks = []
    socket.on('data', chunk => chunks.push(chunk))
    socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    socket.on('error', reject)
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Error('raw request timed out'))
    }, 5000)
    socket.on('close', () => {
      clearTimeout(timer)
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
  })
}

async function requestJson(url, { method = 'GET', token = '', body, headers = {} } = {}) {
  const res = await fetch(url, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(8000),
  })
  const text = await res.text()
  const json = text ? JSON.parse(text) : null
  return { res, status: res.status, headers: res.headers, text, json }
}

function wsClientFrame(opcode, payload = Buffer.alloc(0), maskKey = 0x37fa213d) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload)
  const mask = Buffer.alloc(4)
  mask.writeUInt32BE(maskKey >>> 0)
  let header
  if (data.length <= 125) {
    header = Buffer.from([0x80 | opcode, 0x80 | data.length])
  } else if (data.length <= 65535) {
    header = Buffer.alloc(4)
    header[0] = 0x80 | opcode
    header[1] = 0x80 | 126
    header.writeUInt16BE(data.length, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x80 | opcode
    header[1] = 0x80 | 127
    header.writeBigUInt64BE(BigInt(data.length), 2)
  }
  const masked = Buffer.from(data)
  for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i % 4]
  return Buffer.concat([header, mask, masked])
}

async function openWebSocket(port, path = '/ws', key = 'dGhlIHNhbXBsZSBub25jZQ==') {
  const socket = net.connect(port, '127.0.0.1')
  await once(socket, 'connect')
  socket.write(
    `GET ${path} HTTP/1.1\r\n` +
    `Host: 127.0.0.1:${port}\r\n` +
    `Upgrade: websocket\r\n` +
    `Connection: keep-alive, Upgrade\r\n` +
    `Sec-WebSocket-Key: ${key}\r\n` +
    `Sec-WebSocket-Version: 13\r\n\r\n`,
  )
  let buffer = Buffer.alloc(0)
  const frames = []
  const waiters = []
  let ended = false
  const handshake = await new Promise((resolve, reject) => {
    const onData = chunk => {
      buffer = Buffer.concat([buffer, chunk])
      const end = buffer.indexOf('\r\n\r\n')
      if (end === -1) return
      socket.off('data', onData)
      const head = buffer.subarray(0, end).toString('utf8')
      buffer = buffer.subarray(end + 4)
      resolve({ socket, head })
    }
    socket.on('data', onData)
    socket.once('error', reject)
    socket.once('close', () => reject(new Error('closed during WebSocket handshake')))
  })
  const parse = () => {
    while (true) {
      if (buffer.length < 2) return
      const b0 = buffer[0]
      const b1 = buffer[1]
      let length = b1 & 127
      let offset = 2
      if (length === 126) {
        if (buffer.length < 4) return
        length = buffer.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (buffer.length < 10) return
        length = Number(buffer.readBigUInt64BE(2))
        offset = 10
      }
      const masked = (b1 & 128) !== 0
      let mask = null
      if (masked) {
        if (buffer.length < offset + 4) return
        mask = buffer.subarray(offset, offset + 4)
        offset += 4
      }
      if (buffer.length < offset + length) return
      const payload = Buffer.from(buffer.subarray(offset, offset + length))
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4]
      buffer = buffer.subarray(offset + length)
      const frame = { fin: (b0 & 128) !== 0, opcode: b0 & 15, payload }
      const waiter = waiters.shift()
      if (waiter) waiter.resolve(frame)
      else frames.push(frame)
    }
  }
  socket.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk])
    parse()
  })
  socket.on('close', () => {
    ended = true
    for (const waiter of waiters.splice(0)) waiter.reject(new Error('WebSocket closed'))
  })
  const nextFrame = () => {
    parse()
    if (frames.length > 0) return Promise.resolve(frames.shift())
    if (ended) return Promise.reject(new Error('WebSocket closed'))
    return new Promise((resolve, reject) => waiters.push({ resolve, reject }))
  }
  return { socket, head: handshake.head, nextFrame, ended: () => ended }
}

function fixtureRepo() {
  return mkdtempSync(join(tmpdir(), 'blood-server-fixture-'))
}

test('native Blood server binary is a standalone executable', () => {
  assert.ok(existsSync(binary), 'dist/blood/server must exist')
  assert.ok(statSync(binary).isFile())
  assert.ok(statSync(binary).size > 100_000, `unexpected binary size ${statSync(binary).size}`)
})

test('static serving, MIME types, security headers, ETag and traversal rejection', async t => {
  const dir = fixtureRepo()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  write(join(dir, 'secret.txt'), 'TOP-SECRET-OUTSIDE-ROOT')
  write(join(dir, 'dist/pages/index.html'), '<!doctype html><title>Pages</title>')
  write(join(dir, 'dist/pages/app.js'), 'console.log("ok")')
  write(join(dir, 'dist/pages/style.css'), 'body{color:red}')
  write(join(dir, 'dist/pages/data.json'), '{"ok":true}')
  write(join(dir, 'dist/pages/image.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
  write(join(dir, 'dist/pages/font.woff2'), 'wOF2fake')
  write(join(dir, 'dist/pages/lib.wasm'), '\0asm')
  write(join(dir, 'dist/pages/studio/index.html'), '<!doctype html><title>Pages</title>')
  const server = await startServer({ cwd: dir })
  t.after(() => server.stop())

  const index = await fetch(server.url + '/')
  assert.equal(index.status, 200)
  assert.match(index.headers.get('content-type'), /text\/html/)
  assert.equal(index.headers.get('cross-origin-opener-policy'), 'same-origin')
  assert.equal(index.headers.get('cross-origin-embedder-policy'), 'require-corp')
  assert.match(index.headers.get('etag'), /^"[0-9a-f]+"$/)
  assert.ok(index.headers.get('cache-control'))
  assert.match(await index.text(), /Pages/)

  for (const [path, type] of [
    ['/app.js', /javascript/],
    ['/style.css', /text\/css/],
    ['/data.json', /application\/json/],
    ['/image.svg', /image\/svg\+xml/],
    ['/font.woff2', /font\/woff2/],
    ['/lib.wasm', /application\/wasm/],
  ]) {
    const res = await fetch(server.url + path)
    assert.equal(res.status, 200, path)
    assert.match(res.headers.get('content-type'), type, path)
    assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin')
    assert.equal(res.headers.get('cross-origin-embedder-policy'), 'require-corp')
  }

  const full = await fetch(server.url + '/app.js')
  const etag = full.headers.get('etag')
  assert.ok(etag)
  const cached = await fetch(server.url + '/app.js', { headers: { 'if-none-match': etag } })
  assert.equal(cached.status, 304)
  assert.equal(await cached.text(), '')

  const head = await fetch(server.url + '/app.js', { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(await head.text(), '')
  assert.equal(head.headers.get('content-length'), String('console.log("ok")'.length))

  const missing = await fetch(server.url + '/missing.txt')
  assert.equal(missing.status, 404)

  for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/%2e%2e%2fsecret.txt', '/..\\secret.txt']) {
    const raw = await rawRequest(server.port,
      `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`)
    assert.match(raw, /^HTTP\/1\.1 403 /, path)
    assert.doesNotMatch(raw, /TOP-SECRET-OUTSIDE-ROOT/, path)
  }
})

test('--studio mode serves Browser Studio at / and /studio/ and respects dist vs dist/pages', async t => {
  const dir = fixtureRepo()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  write(join(dir, 'dist/index.html'), '<h1>Dist Root</h1>')
  write(join(dir, 'dist/pages/index.html'), '<h1>Pages Root</h1>')
  write(join(dir, 'dist/pages/studio/index.html'), '<h1>Studio Root</h1>')
  write(join(dir, 'dist/pages/studio/ui/main.js'), 'window.studio = true')
  write(join(dir, 'dist/pages/studio/style.css'), 'body{}')

  const plain = await startServer({ cwd: dir })
  t.after(() => plain.stop())
  assert.match(await (await fetch(plain.url + '/')).text(), /Dist Root/)

  const studio = await startServer({ cwd: dir, args: ['--studio'] })
  t.after(() => studio.stop())
  assert.match(studio.stdout(), /listening on http:\/\/127\.0\.0\.1:\d+/)
  assert.match(await (await fetch(studio.url + '/')).text(), /Studio Root/)
  assert.match(await (await fetch(studio.url + '/studio/')).text(), /Studio Root/)
  assert.equal(await (await fetch(studio.url + '/ui/main.js')).text(), 'window.studio = true')
  assert.equal((await fetch(studio.url + '/style.css')).status, 200)

  const rootRes = await fetch(studio.url + '/app.js')
  assert.equal(rootRes.status, 404)
  const status = await requestJson(studio.url + '/control/status', { token: '' })
  assert.equal(status.status, 200)
  assert.equal(status.json.studio, true)
})

test('bearer token auth rejects missing/wrong tokens and accepts flag/env tokens', async t => {
  const flagServer = await startServer({ args: ['--token', 's3cret'] })
  t.after(() => flagServer.stop())
  assert.equal((await requestJson(flagServer.url + '/control/status')).status, 403)
  assert.equal((await requestJson(flagServer.url + '/control/status', { token: 'wrong' })).status, 403)
  assert.equal((await requestJson(flagServer.url + '/control/events')).status, 403)
  assert.equal((await requestJson(flagServer.url + '/control/command', { method: 'POST', body: { name: 'status' } })).status, 403)
  const ok = await requestJson(flagServer.url + '/control/status', { token: 's3cret' })
  assert.equal(ok.status, 200)
  assert.equal(ok.json.ok, true)
  assert.equal(ok.json.status, 'ok')
  assert.equal(ok.json.port, flagServer.port)
  assert.ok(Array.isArray(ok.json.sessions))

  const envServer = await startServer({ env: { WEB_SIM_TOKEN: 'env-token' } })
  t.after(() => envServer.stop())
  assert.equal((await requestJson(envServer.url + '/control/status')).status, 403)
  assert.equal((await requestJson(envServer.url + '/control/status', { token: 'env-token' })).status, 200)
})

test('session registration, heartbeat, long-poll next/reply command roundtrip and errors', async t => {
  const server = await startServer({ args: ['--token', 'k'] })
  t.after(() => server.stop())
  const token = 'k'
  const post = (path, body) => requestJson(server.url + path, { method: 'POST', token, body })

  const created = await post('/control/session', { name: 'Test Tab', url: 'http://127.0.0.1/' })
  assert.equal(created.status, 200)
  assert.equal(created.json.ok, true)
  assert.equal(created.json.created, true)
  const session = created.json.session
  assert.match(session, /^[a-f0-9]{12}$/)

  const status = await requestJson(server.url + '/control/status', { token })
  assert.equal(status.json.sessionCount, 1)
  assert.equal(status.json.sessions[0].session, session)
  assert.equal(status.json.sessions[0].name, 'Test Tab')
  assert.equal(status.json.activeSession, session)

  const beat = await post('/control/session', { session })
  assert.equal(beat.status, 200)
  assert.equal(beat.json.heartbeat, true)
  assert.equal(beat.json.created, false)
  assert.equal((await requestJson(server.url + '/control/sessions', { token })).json.length, 1)

  // Long-poll started before the command is dispatched.
  const nextPromise = requestJson(`${server.url}/control/next?session=${session}&timeout=3000`, { token })
  await new Promise(resolve => setTimeout(resolve, 80))
  const commandPromise = post('/control/command', { name: 'tap', args: { x: 12, y: 34 }, session })
  const next = await nextPromise
  assert.equal(next.status, 200)
  assert.equal(next.json.name, 'tap')
  assert.equal(next.json.command, 'tap')
  assert.ok(next.json.id)
  assert.deepEqual(next.json.args, { x: 12, y: 34 })
  const reply = await post('/control/reply', { id: next.json.id, result: { ok: true, tapped: true } })
  assert.equal(reply.status, 200)
  assert.equal(reply.json.delivered, true)
  const command = await commandPromise
  assert.equal(command.status, 200)
  assert.deepEqual(command.json.result, { ok: true, tapped: true })

  // Error replies become control errors.
  const next2Promise = requestJson(`${server.url}/control/next?session=${session}&timeout=3000`, { token })
  const command2Promise = post('/control/command', { command: 'text', args: { value: 'hello' }, session })
  const next2 = await next2Promise
  assert.equal(next2.json.name, 'text')
  await post('/control/reply', { id: next2.json.id, error: 'No editable field.' })
  const failed = await command2Promise
  assert.equal(failed.status, 400)
  assert.equal(failed.json.error, 'No editable field.')

  // Poll timeout with no command.
  const started = Date.now()
  const empty = await requestJson(`${server.url}/control/next?session=${session}&timeout=100`, { token })
  assert.equal(empty.status, 204)
  assert.ok(Date.now() - started >= 50)

  // Local commands.
  const sessions = await post('/control/command', { name: 'sessions', args: {} })
  assert.ok(Array.isArray(sessions.json.result))
  assert.equal(sessions.json.result[0].session, session)
  const devices = await post('/control/command', { name: 'devices', args: {} })
  assert.ok(Array.isArray(devices.json.result))
  assert.ok(devices.json.result.length > 10)
  assert.ok(devices.json.result.some(device => device.id === 'iphone-18-pro'))
  const statusCommand = await post('/control/command', { name: 'status', args: {} })
  assert.equal(statusCommand.json.result.ok, true)
})

test('batch execution reports per-step latency, results, failures and stopOnError', async t => {
  const server = await startServer({ args: ['--token', 'batch-token'] })
  t.after(() => server.stop())
  const token = 'batch-token'
  const post = (path, body) => requestJson(server.url + path, { method: 'POST', token, body })
  const created = await post('/control/session', { name: 'batch-tab' })
  const session = created.json.session

  const batchPromise = post('/control/command', {
    name: 'batch',
    args: {
      session,
      steps: [
        { command: 'tap', args: { x: 1, y: 2 } },
        { command: 'status', args: {} },
        { command: 'text', args: { value: 'hello' } },
      ],
    },
  })
  for (const [name, result] of [['tap', { ok: true, n: 1 }], ['text', { ok: true, n: 2 }]]) {
    const next = await requestJson(`${server.url}/control/next?session=${session}&timeout=3000`, { token })
    assert.equal(next.status, 200)
    assert.equal(next.json.name, name)
    assert.equal(next.json.args.session, session)
    await post('/control/reply', { id: next.json.id, result })
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  const batch = await batchPromise
  assert.equal(batch.status, 200)
  const result = batch.json.result
  assert.equal(result.ok, true)
  assert.equal(result.stopOnError, true)
  assert.equal(result.completed, 3)
  assert.equal(result.total, 3)
  assert.equal(result.failed, 0)
  assert.equal(result.stopped, false)
  assert.equal(typeof result.totalMs, 'number')
  assert.equal(result.steps.length, 3)
  assert.deepEqual(result.steps.map(step => step.command), ['tap', 'status', 'text'])
  assert.deepEqual(result.steps.map(step => step.step), [1, 2, 3])
  for (const step of result.steps) {
    assert.equal(step.ok, true)
    assert.equal(typeof step.latencyMs, 'number')
    assert.ok(step.latencyMs >= 0)
  }
  assert.deepEqual(result.steps[0].result, { ok: true, n: 1 })
  assert.equal(result.steps[1].result.ok, true)
  assert.deepEqual(result.steps[2].result, { ok: true, n: 2 })

  const failingPromise = post('/control/command', {
    name: 'batch',
    args: {
      session,
      stopOnError: true,
      steps: [
        { command: 'tap', args: { x: 2 } },
        { command: 'text', args: { value: 'skipped' } },
      ],
    },
  })
  const failingNext = await requestJson(`${server.url}/control/next?session=${session}&timeout=3000`, { token })
  assert.equal(failingNext.json.name, 'tap')
  await post('/control/reply', { id: failingNext.json.id, error: 'boom' })
  const failedBatch = await failingPromise
  assert.equal(failedBatch.status, 200)
  assert.equal(failedBatch.json.result.ok, false)
  assert.equal(failedBatch.json.result.failed, 1)
  assert.equal(failedBatch.json.result.completed, 1)
  assert.equal(failedBatch.json.result.total, 2)
  assert.equal(failedBatch.json.result.stopped, true)
  assert.equal(failedBatch.json.result.steps[0].error, 'boom')
  assert.equal(failedBatch.json.result.steps[0].ok, false)
})

test('network_mock performs per-session CRUD and syncs rules to a polling tab', async t => {
  const server = await startServer({ args: ['--token', 'mock-token'] })
  t.after(() => server.stop())
  const token = 'mock-token'
  const post = (path, body) => requestJson(server.url + path, { method: 'POST', token, body })
  const created = await post('/control/session', { name: 'mock-tab' })
  const session = created.json.session
  const cmd = (action, extra = {}) => post('/control/command', { name: 'network_mock', args: { session, action, ...extra } })

  const pendingNext = requestJson(`${server.url}/control/next?session=${session}&timeout=3000`, { token })
  await new Promise(resolve => setTimeout(resolve, 50))
  const added = await cmd('add', { url: 'api.example.com/v1', matchMode: 'substring', status: 201, headers: { 'x-mock': '1' }, body: 'mocked', delayMs: 10 })
  assert.equal(added.status, 200)
  assert.equal(added.json.result.ok, true)
  assert.equal(added.json.result.count, 1)
  assert.equal(added.json.result.rule.id, 'mock-1')
  assert.equal(added.json.result.rule.status, 201)
  assert.deepEqual(added.json.result.rule.headers, { 'x-mock': '1' })
  assert.equal(added.json.result.rule.body, 'mocked')
  assert.equal(added.json.result.rule.match, 'substring')

  const sync = await pendingNext
  assert.equal(sync.status, 200)
  assert.equal(sync.json.name, 'network_mock')
  assert.equal(sync.json.args.action, 'replace')
  assert.equal(sync.json.args.rules.length, 1)
  assert.equal(sync.json.args.rules[0].id, 'mock-1')
  await post('/control/reply', { id: sync.json.id, result: { ok: true } })

  const regex = await cmd('register', { id: 'regex-rule', url: '^https://api\\.example\\.com/.*', matchMode: 'regex', status: 500 })
  assert.equal(regex.status, 200)
  assert.equal(regex.json.result.action, 'register')
  assert.equal(regex.json.result.rule.match, 'regex')
  assert.equal(regex.json.result.count, 2)

  const replaced = await cmd('add', { url: 'api.example.com/v2', status: 202 })
  assert.equal(replaced.json.result.count, 3)
  const replacedAgain = await cmd('add', { id: 'regex-rule', url: 'api.example.com/updated', status: 203 })
  assert.equal(replacedAgain.status, 200)
  assert.equal(replacedAgain.json.result.count, 3)
  assert.equal(replacedAgain.json.result.rule.status, 203)

  const list = await cmd('list')
  assert.equal(list.status, 200)
  assert.equal(list.json.result.count, 3)
  assert.equal(list.json.result.rules.length, 3)

  const clearedOne = await cmd('clear', { id: 'mock-1' })
  assert.equal(clearedOne.status, 200)
  assert.equal(clearedOne.json.result.removed, 1)
  assert.equal(clearedOne.json.result.count, 2)

  const cleared = await cmd('clear')
  assert.equal(cleared.json.result.removed, 2)
  assert.equal(cleared.json.result.count, 0)
  assert.deepEqual(cleared.json.result.rules, [])

  const invalid = await cmd('add', { url: '[', matchMode: 'regex' })
  assert.equal(invalid.status, 400)
  assert.match(invalid.json.error, /regular expression/)

  const missingUrl = await cmd('add', { status: 200 })
  assert.equal(missingUrl.status, 400)
})

test('events buffer, SSE stream and clean SIGTERM/SIGINT shutdown', async t => {
  const dir = fixtureRepo()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  write(join(dir, 'dist/pages/index.html'), '<h1>Events</h1>')
  const server = await startServer({ cwd: dir, args: ['--token', 'events-token'] })
  try {
    const token = 'events-token'
    await requestJson(server.url + '/control/session', { method: 'POST', token, body: { name: 'events-tab' } })
    const events = await requestJson(server.url + '/control/events', { token })
    assert.equal(events.status, 200)
    assert.equal(events.json.ok, true)
    assert.ok(events.json.events.length >= 2)
    const types = events.json.events.map(event => event.type)
    assert.ok(types.includes('server.started'))
    assert.ok(types.includes('session.registered'))
    assert.ok(events.json.events.every(event => typeof event.id === 'number' && typeof event.timestamp === 'number'))
    const after = await requestJson(`${server.url}/control/events?after=${events.json.events.at(-1).id}`, { token })
    assert.equal(after.json.events.length, 0)

    const abort = new AbortController()
    const sse = await fetch(server.url + '/control/events?stream=1', {
      headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' },
      signal: abort.signal,
    })
    assert.equal(sse.status, 200)
    assert.match(sse.headers.get('content-type'), /text\/event-stream/)
    const reader = sse.body.getReader()
    const { value } = await reader.read()
    const chunk = new TextDecoder().decode(value)
    assert.match(chunk, /event: /)
    assert.match(chunk, /data: \{/)
    abort.abort()
    await reader.cancel().catch(() => {})
  } finally {
    const stopTerm = server.stop('SIGTERM')
    const result = await stopTerm
    assert.equal(result.code, 0)
    assert.equal(result.sig, null)
    assert.equal(result.stderr, '')

    const second = await startServer({ cwd: dir })
    const stopInt = await second.stop('SIGINT')
    assert.equal(stopInt.code, 0)
    assert.equal(stopInt.sig, null)
    assert.equal(stopInt.stderr, '')
  }
})

test('byte ranges, weak/list ETag revalidation and 416 handling', async t => {
  const dir = fixtureRepo()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  write(join(dir, 'dist/pages/range.txt'), '0123456789abcdef')
  const server = await startServer({ cwd: dir })
  t.after(() => server.stop())

  const full = await fetch(server.url + '/range.txt')
  assert.equal(full.status, 200)
  assert.equal(full.headers.get('accept-ranges'), 'bytes')
  const etag = full.headers.get('etag')
  assert.equal(await full.text(), '0123456789abcdef')

  const closed = await fetch(server.url + '/range.txt', { headers: { range: 'bytes=2-5' } })
  assert.equal(closed.status, 206)
  assert.equal(closed.headers.get('content-range'), 'bytes 2-5/16')
  assert.equal(closed.headers.get('content-length'), '4')
  assert.equal(closed.headers.get('accept-ranges'), 'bytes')
  assert.equal(closed.headers.get('etag'), etag)
  assert.equal(await closed.text(), '2345')

  const open = await fetch(server.url + '/range.txt', { headers: { range: 'bytes=10-' } })
  assert.equal(open.status, 206)
  assert.equal(open.headers.get('content-range'), 'bytes 10-15/16')
  assert.equal(await open.text(), 'abcdef')

  const suffix = await fetch(server.url + '/range.txt', { headers: { range: 'bytes=-4' } })
  assert.equal(suffix.status, 206)
  assert.equal(suffix.headers.get('content-range'), 'bytes 12-15/16')
  assert.equal(await suffix.text(), 'cdef')

  const head = await fetch(server.url + '/range.txt', { method: 'HEAD', headers: { range: 'bytes=1-3' } })
  assert.equal(head.status, 206)
  assert.equal(head.headers.get('content-range'), 'bytes 1-3/16')
  assert.equal(head.headers.get('content-length'), '3')
  assert.equal(await head.text(), '')

  const invalid = await fetch(server.url + '/range.txt', { headers: { range: 'bytes=99-120' } })
  assert.equal(invalid.status, 416)
  assert.equal(invalid.headers.get('content-range'), 'bytes */16')

  const weak = await fetch(server.url + '/range.txt', { headers: { 'if-none-match': `W/${etag}` } })
  assert.equal(weak.status, 304)
  assert.equal(await weak.text(), '')

  const listed = await fetch(server.url + '/range.txt', { headers: { 'if-none-match': `"other", ${etag}` } })
  assert.equal(listed.status, 304)
  assert.equal(await listed.text(), '')

  const star = await fetch(server.url + '/range.txt', { headers: { 'if-none-match': '*' } })
  assert.equal(star.status, 304)
})

test('metrics endpoint reports telemetry JSON and GET/HEAD semantics', async t => {
  const dir = fixtureRepo()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  write(join(dir, 'dist/pages/index.html'), '<h1>Metrics</h1>')
  write(join(dir, 'dist/pages/app.js'), 'console.log("metrics")')
  const server = await startServer({ cwd: dir })
  t.after(() => server.stop())

  const initial = await requestJson(server.url + '/metrics')
  assert.equal(initial.status, 200)
  assert.match(initial.headers.get('content-type'), /application\/json/)
  assert.equal(initial.json.ok, true)
  assert.equal(typeof initial.json.uptimeMs, 'number')
  assert.ok(initial.json.uptimeMs >= 0)
  assert.ok(initial.json.totalRequests >= 1)
  assert.equal(initial.json.activeSessions, 0)
  assert.equal(typeof initial.json.eventBufferDepth, 'number')
  assert.ok(initial.json.eventBufferDepth >= 1)
  assert.equal(typeof initial.json.bytesServed, 'number')

  const asset = await fetch(server.url + '/app.js')
  assert.equal(asset.status, 200)
  assert.equal(await asset.text(), 'console.log("metrics")')
  const created = await requestJson(server.url + '/control/session', { method: 'POST', body: { name: 'metrics-tab' } })
  assert.equal(created.status, 200)

  const after = await requestJson(server.url + '/metrics')
  assert.equal(after.status, 200)
  assert.ok(after.json.uptimeMs >= initial.json.uptimeMs)
  assert.ok(after.json.totalRequests >= initial.json.totalRequests + 3)
  assert.equal(after.json.activeSessions, 1)
  assert.ok(after.json.eventBufferDepth >= 2)
  assert.ok(after.json.bytesServed >= 'console.log("metrics")'.length)

  const head = await fetch(server.url + '/metrics', { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(await head.text(), '')

  const rejected = await fetch(server.url + '/metrics', { method: 'POST' })
  assert.equal(rejected.status, 405)
})

test('RFC 6455 WebSocket handshake and text/ping/pong/close frames on /ws', async t => {
  const dir = fixtureRepo()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  write(join(dir, 'dist/pages/index.html'), '<h1>WS</h1>')
  const server = await startServer({ cwd: dir })
  t.after(() => server.stop())

  const plain = await rawRequest(server.port, 'GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n')
  assert.match(plain, /^HTTP\/1\.1 426 /)
  assert.match(plain, /Sec-WebSocket-Version: 13/i)

  const client = await openWebSocket(server.port, '/ws')
  t.after(() => client.socket.destroy())
  assert.match(client.head, /^HTTP\/1\.1 101 /)
  const headers = Object.fromEntries(
    client.head.split('\r\n').slice(1).map(line => {
      const at = line.indexOf(':')
      return [line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim()]
    }),
  )
  assert.equal(headers.upgrade.toLowerCase(), 'websocket')
  assert.equal(headers.connection.toLowerCase(), 'upgrade')
  assert.equal(headers['sec-websocket-accept'], 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=')

  client.socket.write(wsClientFrame(1, Buffer.from('hello'), 0x37fa213d))
  const text = await client.nextFrame()
  assert.equal(text.fin, true)
  assert.equal(text.opcode, 1)
  assert.equal(text.payload.toString('utf8'), 'hello')

  const longText = 'x'.repeat(200)
  client.socket.write(wsClientFrame(1, Buffer.from(longText), 0x01020304))
  const extended = await client.nextFrame()
  assert.equal(extended.opcode, 1)
  assert.equal(extended.payload.toString('utf8'), longText)

  client.socket.write(wsClientFrame(9, Buffer.from('ping!'), 0x11223344))
  const pong = await client.nextFrame()
  assert.equal(pong.opcode, 10)
  assert.equal(pong.payload.toString('utf8'), 'ping!')

  client.socket.write(wsClientFrame(10, Buffer.from('unsolicited'), 0x22334455))
  client.socket.write(wsClientFrame(1, Buffer.from('after-pong'), 0x33445566))
  const afterPong = await client.nextFrame()
  assert.equal(afterPong.opcode, 1)
  assert.equal(afterPong.payload.toString('utf8'), 'after-pong')

  const closed = once(client.socket, 'close')
  client.socket.write(wsClientFrame(8, Buffer.from([0x03, 0xe8]), 0x44556677))
  const close = await client.nextFrame()
  assert.equal(close.opcode, 8)
  assert.deepEqual([...close.payload], [0x03, 0xe8])
  await closed
})
