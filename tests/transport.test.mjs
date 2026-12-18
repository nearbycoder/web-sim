import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createServer as createTLS } from 'node:https'
import tls from 'node:tls'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib'
import 'fake-indexeddb/auto'
import { createTransport } from '../web/transport.mjs'
import { httpGateway } from '../runtime/http.mjs'
import { maxBody, maxPart, pack, partLength, responseParts, unpack } from '../runtime/http-protocol.mjs'

const text = bytes => new TextDecoder().decode(bytes)
const app = { bundle: 'test.ordinary-guest', revision: 'b'.repeat(64) }

async function listen(t, server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  return 'http://127.0.0.1:' + server.address().port
}

async function setup(t, handler, others = []) {
  const api = await listen(t, createServer(handler))
  const host = createServer()
  const origin = await listen(t, host)
  // A misconfigured exception must never give an app access to this server.
  const allow = [api, origin, ...others].join(',')
  host.on('request', httpGateway({ port: host.address().port, allow }))
  const events = []
  const fetcher = async (path, options) => {
    assert.equal(path, '/api/http')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'error')
    const response = await fetch(origin + path, {
      ...options, headers: { ...options.headers, origin, 'sec-fetch-site': 'same-origin',
        cookie: 'browser=private', authorization: 'Bearer browser' },
    })
    assert.equal(response.headers.has('set-cookie'), false)
    assert.equal(response.headers.has('location'), false)
    return response
  }
  const profile = crypto.randomUUID()
  const client = overrides => createTransport({
    profile, app, fetcher, log: (kind, detail) => events.push({ kind, detail }), ...overrides,
  })
  return { api, origin, events, client, request: client() }
}

test('streaming delegates receive headers and binary data before EOF, after redirects and cookies', async t => {
  let upstream, hits = 0, received
  const { api, request, client, events } = await setup(t, (req, res) => {
    hits++
    if (req.url === '/begin') {
      res.writeHead(302, { Location: '/stream?test=hidden', 'Set-Cookie': 'step=fixture; Path=/' })
      return res.end('this redirect body is private')
    }
    received = req.headers.cookie
    if (req.url === '/check') return res.end('ok')
    upstream = res
    res.writeHead(200, { 'X-Reply': 'stream', 'Set-Cookie': 'next=hidden; Path=/' })
    res.flushHeaders()
    // The test sends bytes only after the delegate sees the header.
  })
  const parts = []
  const result = await request({ url: api + '/begin', stream: true, timeout: 3, onPart: async part => {
    parts.push(part)
    if (parts.length === 1) upstream.write(Uint8Array.of(0, 255, 97))
    if (parts.length === 2) {
      await new Promise(resolve => setImmediate(resolve))
      upstream.end(Uint8Array.of(7))
    }
  } })
  assert.equal(hits, 2)
  assert.equal(received, 'step=fixture')
  assert.equal(result.status, 200)
  assert.equal(result.body, undefined)
  assert.equal(parts.length, 3)
  assert.ok(parts.every(part => part.partial))
  assert.equal(parts[0].headers['x-reply'], 'stream')
  assert.equal(parts[0].url, api + '/stream?test=hidden')
  assert.deepEqual(parts.slice(1).map(part => [...part.body]), [[0, 255, 97], [7]])
  assert.equal(events.at(-1).detail.bytes, 4)
  assert.ok(!JSON.stringify(events).includes('hidden'))
  await client()({url:api + '/check'})
  assert.equal(received, 'step=fixture; next=hidden')
})

test('wire and decompressed limits apply to streams, and a guest can cancel a pending response', async t => {
  let closed
  const { api, request } = await setup(t, (req, res) => {
    if (req.url === '/hold') {
      closed = once(res, 'close', { signal: AbortSignal.timeout(3000) })
      return res.write('still open')
    }
    res.writeHead(200, { 'Content-Encoding': 'gzip' })
    res.end(gzipSync(req.url === '/large' ? Buffer.alloc(maxBody + 1) : 'compressed fixture'))
  })
  const chunks = []
  const stream = { stream: true, timeout: 3, onPart: part => { if (part.body) chunks.push(part.body) } }
  const result = await request({ ...stream, url: api + '/zip' })
  assert.equal(result.status, 200)
  assert.equal(result.headers['content-encoding'], undefined)
  assert.equal(result.headers['content-length'], undefined)
  assert.equal(text(Buffer.concat(chunks)), 'compressed fixture')
  chunks.length = 0
  assert.equal((await request({ ...stream, url: api + '/large' })).error, -1021)
  assert.ok(chunks.reduce((size, chunk) => size + chunk.length, 0) <= maxBody)
  const controller = new AbortController()
  const cancelled = await request({ ...stream, url: api + '/hold', signal: controller.signal,
    onPart: part => { if (part.body) controller.abort() } })
  assert.equal(cancelled.error, -999)
  await closed
})

test('an interrupted stream preserves delivered bytes and finishes with a transport error', async t => {
  let upstream
  const { api, request, events } = await setup(t, (_req, res) => {
    upstream = res
    res.writeHead(200, { 'Content-Length': '16' })
    res.write('part')
  })
  const chunks = []
  const result = await request({ url: api + '/interrupted', stream: true, timeout: 3, onPart(part) {
    if (part.body) {
      chunks.push(part.body)
      upstream.destroy()
    }
  } })
  assert.equal(result.error, -1005)
  assert.equal(text(Buffer.concat(chunks)), 'part')
  assert.equal(events.at(-1).detail.bytes, 4)
  assert.equal(events.at(-1).detail.error, -1005)
})

test('stream framing accepts fragmented reads and rejects a missing terminal record or invalid length', async () => {
  const header = pack({status:200, headers:{}})
  async function collect(...records) {
    const body = new ReadableStream({start(controller) {
      for (const record of [header,...records])
        for (const byte of record) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    }})
    const parts = []
    for await (const part of responseParts(body)) parts.push(part)
    return parts
  }
  assert.deepEqual(await collect(partLength(2),Uint8Array.of(0,255),partLength(0)),
    [{status:200,headers:{}},{body:Uint8Array.of(0,255)}])
  await assert.rejects(collect(partLength(1),Uint8Array.of(42)),/Truncated/)
  await assert.rejects(collect(partLength(maxPart+1)),/exceeds/)
})

test('a reloaded worker can request streaming from a buffered gateway', async () => {
  const request = createTransport({ profile:crypto.randomUUID(), app,
    fetcher:async () => new Response(pack({status:200,headers:{}},Uint8Array.of(1,2))) })
  const response = await request({url:'https://fixture.invalid/',stream:true,onPart:()=>assert.fail('no stream')})
  assert.deepEqual(response.body,Uint8Array.of(1,2))
})

test('round trips arbitrary bytes and guest auth, keeping browser data and request contents out of logs', async t => {
  let received
  const { api, request, events } = await setup(t, async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    received = { method: req.method, url: req.url, headers: req.headers }
    res.writeHead(201, { 'X-Reply': 'accepted' }).end(Buffer.concat(chunks))
  })
  const body = Uint8Array.from([1, 211, 255, 0, 9]).subarray(1, 4)
  const url = new URL(api + '/private?value=secret#fragment')
  const response = await request({ url, body, method: 'patch', headers: {
    Authorization: 'Bearer guest', 'X-Request': 'message', Host: 'ignored.invalid',
    'X-Web-Sim-Runtime': 'ios', 'Content-Length': '1',
  } })
  assert.deepEqual(response.body, body)
  assert.equal(response.status, 201)
  assert.equal(response.headers['x-reply'], 'accepted')
  assert.equal(response.url, api + '/private?value=secret')
  assert.equal(received.method, 'PATCH')
  assert.equal(received.url, '/private?value=secret')
  assert.equal(received.headers.authorization, 'Bearer guest')
  assert.equal(received.headers['x-request'], 'message')
  assert.equal(received.headers.host, url.host)
  assert.equal(received.headers['content-length'], '3')
  assert.equal(received.headers.cookie, undefined)
  assert.equal(received.headers['x-web-sim-runtime'], undefined)
  assert.equal(received.headers.origin, undefined)
  assert.equal(events[0].detail.status, 201)
  assert.doesNotMatch(JSON.stringify(events), /guest|secret|private|Bearer|message|127\.0\.0\.1/)
  assert.deepEqual(Object.keys(events[0].detail).sort(), ['bytes', 'error', 'method', 'ms', 'status'])
})

test('session cookies survive a reload, honor paths and expire, and stay in the same app revision and profile', async t => {
  const { api, request, client } = await setup(t, (req, res) => {
    if (req.url === '/start') return res.writeHead(302, {
      Location: '/app/me', 'Set-Cookie': [
        'sid=demo; HttpOnly; Path=/', 'scope=app; Path=/app', 'gone=1; Max-Age=0',
        'wrong=other; Domain=example.com', 'tls=only; Secure',
      ],
    }).end()
    if (req.url === '/logout') res.setHeader('Set-Cookie', 'sid=; Path=/; Max-Age=0')
    res.end(req.headers.cookie || '')
  })
  const start = await request({ url: api + '/start' })
  assert.equal(start.url, api + '/app/me')
  assert.equal(text(start.body), 'scope=app; sid=demo')
  assert.equal(start.headers['set-cookie'], undefined)
  request.close()
  const next = client()
  const url = api + '/me'
  assert.equal(text((await next({ url })).body), 'sid=demo')
  for (const other of [client({ profile: crypto.randomUUID() }), client({ app: { ...app, bundle: 'other' } }),
    client({ app: { ...app, revision: 'a'.repeat(64) } })]) {
    assert.equal(text((await other({ url })).body), '')
  }
  await next({ url: api + '/logout' })
  assert.equal(text((await client()({ url })).body), '')
  await next.clear()
  assert.equal(text((await client()({ url: api + '/app/me' })).body), '')
})

test('redirects re-check destinations and strip credentials when origin changes', async t => {
  const other = await listen(t, createServer((req, res) => {
    res.end(JSON.stringify([req.method, req.headers.authorization, req.headers.cookie, req.headers['x-api-key']]))
  }))
  const blocked = await listen(t, createServer((_req, res) => res.end('unexpected')))
  const { request, api } = await setup(t, async (req, res) => {
    if (req.url === '/blocked') return res.writeHead(302, { location: blocked }).end()
    if (req.url === '/cross') return res.writeHead(303, { location: other }).end()
    if (req.url === '/loop') return res.writeHead(302, { location: '/loop' }).end()
    if (req.url !== '/target') return res.writeHead(Number(req.url.slice(1)), { location: '/target' }).end()
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    res.end([req.method, req.headers['content-type'], Buffer.concat(chunks)].join('|'))
  }, [other])
  const options = { method: 'POST', body: 'payload', headers: {
    authorization: 'Bearer token', cookie: 'explicit=yes', 'x-api-key': 'sample', 'content-type': 'text/plain',
  } }
  const go = suffix => request({ ...options, url: api + '/' + suffix })
  assert.equal(text((await go('302')).body), 'GET||')
  assert.equal(text((await go('307')).body), 'POST|text/plain|payload')
  assert.equal(text((await go('cross')).body), '["GET",null,null,null]')
  assert.deepEqual(await go('blocked'), { error: -1022 })
  assert.deepEqual(await go('loop'), { error: -1007 })
})

test('decoded response sizes are bounded, including compressed responses, HEAD and error status support', async t => {
  const { api, request } = await setup(t, (req, res) => {
    const encoding = req.url.slice(1)
    if (encoding === 'large') return res.writeHead(200, { 'Content-Length': maxBody + 1 }).end()
    if (encoding === 'inflated') return res.writeHead(200, { 'Content-Encoding': 'gzip' })
      .end(gzipSync(Buffer.alloc(maxBody + 1)))
    const compress = { gzip: gzipSync, deflate: deflateSync, br: brotliCompressSync }[encoding]
    res.writeHead(404, { 'Content-Encoding': encoding }).end(compress('not found'))
  })
  for (const encoding of ['gzip', 'deflate', 'br']) {
    const reply = await request({ url: api + '/' + encoding })
    assert.equal(reply.status, 404)
    assert.equal(text(reply.body), 'not found')
    assert.equal(reply.headers['content-encoding'], undefined)
  }
  const head = await request({ url: api + '/large', method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(head.body.length, 0)
  for (const name of ['large', 'inflated']) {
    assert.deepEqual(await request({ url: api + '/' + name }), { error: -1021 })
  }
  assert.deepEqual(await request({ url: api, body: new Uint8Array(maxBody + 1) }), { error: -1021 })
})

test('ordinary timeouts, caller cancellation, and app disposal all release pending requests', async t => {
  const { api: url, request } = await setup(t, () => {})
  assert.deepEqual(await request({ url, timeout: 0.03 }), { error: -1001 })
  const controller = new AbortController()
  const pending = request({ url, signal: controller.signal })
  controller.abort()
  assert.deepEqual(await pending, { error: -999 })
  const inFlight = request({ url })
  request.close()
  assert.deepEqual(await inFlight, { error: -999 })
  assert.deepEqual(await request({ url }), { error: -999 })
})

test('gateway requires the same-origin runtime and restricts access to configured local API origins', async t => {
  const { api, request, origin } = await setup(t, (_req, res) => res.end('allowed'))
  const body = pack({ url: api, method: 'GET', headers: {} })
  const headers = { origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/octet-stream',
    'x-web-sim-runtime': 'http' }
  for (const override of [{ origin: 'null' }, { 'sec-fetch-site': 'cross-site' }, { 'x-web-sim-runtime': '' }]) {
    const result = await fetch(origin + '/api/http', { method: 'POST', body, headers: { ...headers, ...override } })
    assert.equal(result.status, 403)
  }
  assert.throws(() => httpGateway({ port: 0, allow: api + '/private' }), /origins only/)
  assert.equal(text((await request({ url: api })).body), 'allowed')
  assert.deepEqual(await request({ url: origin + '/api/builds' }), { error: -1022 })
  assert.deepEqual(await request({ url: 'http://[::1]/' }), { error: -1022 })
  assert.deepEqual(await request({ url: 'https://demo.invalid/' }), { error: -1003 })
  assert.deepEqual(await request({ url: 'file:///unavailable' }), { error: -1002 })
  assert.deepEqual(await request({ url: 'bad URL' }), { error: -1000 })
  const malformed = await fetch(origin + '/api/http', { method: 'POST', body: new Uint8Array(1), headers })
  assert.equal(unpack(new Uint8Array(await malformed.arrayBuffer())).error, -1000)
})

const openssl = spawnSync('openssl', ['req', '-help'], { encoding: 'utf8' })
const canTestTLS = typeof tls.setDefaultCACertificates === 'function' && /-addext/.test(openssl.stderr)
test('HTTPS validates the original hostname and certificate while connecting to a pinned local address',
  { skip: !canTestTLS }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'web-sim-tls-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost',
    '-keyout', 'test.key', '-out', 'test.crt'], { cwd: dir, stdio: 'ignore' })
  const cert = await readFile(join(dir, 'test.crt'), 'utf8')
  const key = await readFile(join(dir, 'test.key'))
  const endpoint = await listen(t, createTLS({ cert, key }, (req, res) => {
    res.setHeader('set-cookie', 'secure=yes; Secure; Path=/')
    res.end([req.socket.servername, req.headers.cookie].join('|'))
  }))
  const url = endpoint.replace('http://127.0.0.1', 'https://localhost')
  const { request } = await setup(t, (_, res) => res.end(), [url])
  assert.deepEqual(await request({ url }), { error: -1200 })
  const defaults = tls.getCACertificates()
  t.after(() => tls.setDefaultCACertificates(defaults))
  tls.setDefaultCACertificates([cert])
  assert.equal(text((await request({ url })).body), 'localhost|')
  assert.equal(text((await request({ url })).body), 'localhost|secure=yes')
})
