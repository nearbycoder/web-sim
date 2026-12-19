import assert from 'node:assert/strict'
import test from 'node:test'
import { GuestCookies } from '../runtime/guest-cookies.mjs'
import { pack, partLength, unpack } from '../runtime/http-protocol.mjs'
import { createTransport } from '../web/transport.mjs'

const origin = 'https://first.test'
const other = 'https://second.test'
function transport(t, reply, extra = {}) {
  const hops = [], logs = [], saved = []
  const request = createTransport({
    profile: 'offline', app: {}, log: (...event) => logs.push(event),
    store: { async load() { return { cookies: [] } }, async save(data) { saved.push(structuredClone(data)) } },
    async fetcher(path, init) {
      const { method, mode, credentials, redirect, referrerPolicy, cache } = init
      const input = unpack(init.body)
      hops.push({ path, method, mode, credentials, redirect, referrerPolicy, cache, input, headers: init.headers })
      const result = reply(input, hops.length)
      return result instanceof Response ? result : new Response(pack(result))
    },
    ...extra,
  })
  t.after(() => request.close())
  return { request, hops, logs, saved }
}

test('the method and content fields follow the response status, independently for simultaneous tasks', async t => {
  const { request, logs } = transport(t, input => {
    const path = new URL(input.url).pathname
    if (path.startsWith('/start/')) return { status: Number(path.split('/')[2]), headers: { location: '../finish#local' } }
    return { status: 200, headers: { verb: input.method, type: input.headers['content-type'],
      custom: input.headers['content-custom'], length: input.body.length, private: input.headers['x-fixture'] } }
  })
  const cases = [
    [301, 'POST', 'GET'], [302, 'POST', 'GET'], [301, 'PATCH', 'PATCH'], [302, 'PUT', 'PUT'],
    [303, 'PATCH', 'GET'], [303, 'HEAD', 'HEAD'], [307, 'POST', 'POST'], [308, 'POST', 'POST'],
  ]
  await Promise.all(cases.map(async ([status, method, next]) => {
    const rewrite = next === 'GET'
    const reply = await request({
      url: origin + '/start/' + status + '?data=synthetic#start', method, body: 'test',
      headers: { 'Content-Type': 'text/plain', 'Content-Custom': 'value', 'X-Fixture': 'guest' },
    })
    assert.equal(reply.url, origin + '/finish')
    assert.equal(reply.headers.verb, next)
    assert.equal(reply.headers.type, rewrite ? undefined : 'text/plain')
    assert.equal(reply.headers.custom, rewrite ? undefined : 'value')
    assert.equal(reply.headers.length, rewrite ? 0 : 4)
    assert.equal(reply.headers.private, 'guest')
  }))
  assert.equal(logs.length, cases.length)
  assert.doesNotMatch(JSON.stringify(logs), /first\.test|synthetic|guest/)
})

test('cross-origin redirects rebuild cookie headers and permanently discard private fields', async t => {
  const jar = new GuestCookies(), fragments = []
  t.mock.method(jar, 'header', function (url) {
    fragments.push(url.hash)
    return GuestCookies.prototype.header.call(this, url)
  })
  jar.set(other, ['other=fixture; Secure; Path=/'])
  const { request, hops, logs, saved } = transport(t, (_, n) => {
    if (n === 1) return { status: 307, headers: { location: other + '/hop' }, cookies: ['first=only; Secure; Path=/'] }
    if (n === 2) return { status: 308, headers: { location: origin + '/destination' } }
    return { status: 200, headers: {} }
  }, { cookieStore: jar })
  const forwarded = { accept: '*/*', 'user-agent': 'fixture', 'accept-language': 'en',
    'content-type': 'text/plain', 'content-encoding': 'identity', 'content-language': 'en' }
  const headers = { ...forwarded, Cookie: 'manual=first', Authorization: 'synthetic', 'X-Private': 'fixture',
    'Content-Unknown': 'local' }
  const result = await request({ url: origin + '/start#private', method: 'POST', headers, body: Uint8Array.of(1) })
  assert.equal(result.status, 200)
  assert.equal(hops.length, 3)
  assert.deepEqual(fragments, ['', '', ''])
  for (const { input, ...envelope } of hops) {
    assert.deepEqual(envelope, {
      path: '/api/http', method: 'POST', mode: 'same-origin', credentials: 'omit', redirect: 'error',
      referrerPolicy: 'origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Web-Sim-Runtime': 'http' },
    })
    assert.equal(input.method, 'POST')
    assert.deepEqual(input.body, Uint8Array.of(1))
  }
  assert.equal(hops[0].input.url, origin + '/start')
  assert.equal(hops[0].input.headers.cookie, 'manual=first')
  assert.deepEqual(hops[1].input.headers, { ...forwarded, cookie: 'other=fixture' })
  assert.deepEqual(hops[2].input.headers, { ...forwarded, cookie: 'first=only' })
  assert.equal(new GuestCookies(saved[0].cookies).header(origin), 'first=only')
  assert.equal(headers.Cookie, 'manual=first')
  assert.doesNotMatch(JSON.stringify(logs), /first\.test|second\.test|manual|synthetic|fixture|private|only/)
})

test('invalid and downgraded redirects terminate before another fetch, including streamed redirects', async t => {
  for (const [location, error] of [['http://[', -1011], ['http://second.test', -1022], ['file:///local', -1002]]) {
    let cancelled = 0
    const { request, hops } = transport(t, () => new Response(new ReadableStream({
      start(c) { c.enqueue(pack({ status: 302, headers: { location } })) },
      cancel() { cancelled++ },
    }), { headers: { 'x-web-sim-stream': '1' } }))
    const result = await request({ url: origin, stream: true, onPart: () => assert.fail('redirect delivered to guest') })
    assert.deepEqual(result, { error })
    assert.equal(hops.length, 1)
    assert.equal(cancelled, 1)
  }
})

test('a slow guest applies backpressure and cancellation wins before a queued stream part', async t => {
  const waiting = Promise.withResolvers(), resume = Promise.withResolvers()
  let cancelled = false
  const { request, logs } = transport(t, () => new Response(new ReadableStream({
    start(c) {
      c.enqueue(pack({ status: 200, headers: {} }))
      c.enqueue(Uint8Array.from([...partLength(1), 1, ...partLength(1), 2, ...partLength(0)]))
    },
    cancel() { cancelled = true },
  }), { headers: { 'x-web-sim-stream': '1' } }))
  const seen = []
  const pending = request({ url: origin, stream: true, async onPart(part) {
    if (!part.body) return
    seen.push(...part.body)
    waiting.resolve()
    await resume.promise
  } })
  await waiting.promise
  assert.deepEqual(seen, [1])
  request.close()
  resume.resolve()
  assert.deepEqual(await pending, { error: -999 })
  assert.equal(cancelled, true)
  assert.deepEqual(seen, [1])
  assert.equal(logs[0][1].bytes, 1)
})

test('unavailable storage falls back to an isolated jar and clearing loses all guest state', async t => {
  const { request, hops, logs } = transport(t, (_, n) => ({
    status: 200, headers: {}, cookies: n === 1 ? ['local=synthetic; Secure'] : [],
  }), { store: { async load() { throw new Error('private storage error') } } })
  const first = await request({ url: origin })
  assert.equal(first.cookies, undefined)
  await request({ url: origin })
  await request.clear()
  await request({ url: origin })
  assert.deepEqual(hops.map(h => h.input.headers.cookie), [undefined, 'local=synthetic', undefined])
  assert.deepEqual(logs[0], ['network.storage', { persistent: false }])
  assert.doesNotMatch(JSON.stringify(logs), /synthetic|private|first\.test/)
})

test('response diagnostics accept only numeric status and error fields', async t => {
  const { request, logs } = transport(t, (_, n) =>
    n === 1 ? { status: 'private fixture', headers: {} } : { error: { detail: 'private fixture' } })
  await request({ url: origin })
  await request({ url: origin })
  for (const [kind, event] of logs) {
    assert.equal(kind, 'network.response')
    assert.equal(event.status, undefined)
    assert.equal(event.error, undefined)
    assert.deepEqual(Object.keys(event).sort(), ['bytes', 'error', 'method', 'ms', 'status'])
  }
  assert.equal(logs.length, 2)
  assert.doesNotMatch(JSON.stringify(logs), /private fixture/)
  const malformed = transport(t, () => ({ status: 302 }))
  assert.deepEqual(await malformed.request({ url: origin }), { error: -1009 })
})

test('a delegate can cancel from the response head before any body is available', { timeout: 2000 }, async t => {
  let cancelled = false
  const { request } = transport(t, () => new Response(new ReadableStream({
    start(c) { c.enqueue(pack({ status: 200, headers: {} })) },
    cancel() { cancelled = true },
  }), { headers: { 'x-web-sim-stream': '1' } }))
  const controller = new AbortController()
  const result = await request({ url: origin, stream: true, signal: controller.signal, onPart() { controller.abort() } })
  assert.deepEqual(result, { error: -999 })
  assert.equal(cancelled, true)
})
