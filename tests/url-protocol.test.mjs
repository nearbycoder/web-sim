import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { httpGateway } from '../runtime/http.mjs'
import { createTransport } from '../web/transport.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))
const data = 'URLSession:dataTask:didReceiveData:'
const done = 'URLSession:task:didCompleteWithError:'
const decide = 'URLSession:dataTask:didReceiveResponse:completionHandler:'

// A local Objective-C protocol and delegate, no network or SDK. The guest
// methods append the actual callback arguments to a buffer in ARM64 memory.
function fixture(t, { completion = false, taskDelegate = true, disposition, transport, apiURL = 'https://guest.invalid/test' } = {}) {
  const image = arm64Fixture(words => {
    // canInit returns true and canonicalRequest returns the supplied request.
    words(0x200, 0xd2800020, 0xd65f03c0, 0xaa0203e0, 0xd65f03c0)
    // Record selector, argument, session and task. Advance the buffer cursor.
    words(0x210, 0xf9400809, 0xa9001121, 0xa9010d22, 0x91008129, 0xf9000809, 0xd65f03c0)
    // A completion block stores data, response and error in its captures.
    words(0x230, 0xf9000c01, 0xa9020c02, 0xd65f03c0)
    // stopLoading stores the selector in the protocol instance.
    words(0x240, 0xf9000801, 0xd65f03c0)
    // Save the disposition callback and response, then increment the count.
    words(0x250, 0xa9019005, 0xf9401409, 0x91000529, 0xf9001409)
    // An immediate allow tail-calls the guest block with x1 = .allow.
    if (disposition === 'allow') words(0x260, 0xaa0503e0, 0xf9400809, 0xd2800021, 0xd61f0120)
    else words(0x260, 0xd65f03c0)
  })
  const guest = new Views(uc, image, { oil, request: transport || (() => assert.fail('Unexpected host request')) })
  t.after(() => guest.close())
  const entry = guest.image.entry
  function klass(name, methods, isa) {
    const cls = guest.object(name, {}, isa), ro = guest.alloc(40)
    const list = guest.alloc(8 + 24 * Object.keys(methods).length)
    guest.put(cls + 32, ro)
    guest.put(ro + 32, list)
    guest.put(list, 24n | BigInt(Object.keys(methods).length) << 32n)
    Object.entries(methods).forEach(([name, imp], i) => guest.put(list + 8 + 24 * i, guest.cstring(name), 0, imp))
    return cls
  }
  const send = (ref, selector, ...args) =>
    Number(guest.call(guest.symbol('_objc_msgSend'), [ref, guest.cstring(selector), ...args])[0])
  const meta = klass('ProtocolMeta', { 'canInitWithRequest:': entry, 'canonicalRequestForRequest:': entry + 8 })
  const cls = klass('LocalProtocol', {
    'initWithRequest:cachedResponse:client:': guest.symbol('_objc_msgSend'),
    startLoading: entry + 4, stopLoading: entry + 64,
  }, meta)
  const config = guest.object('NSURLSessionConfiguration', {})
  if (!transport) send(config, 'setProtocolClasses:', guest.object('NSArray', [cls]))
  const log = guest.alloc(512)
  const methods = { [data]: entry + 16, [done]: entry + 16 }
  if (disposition) methods[decide] = entry + 80
  const delegate = guest.object('Recorder', {}, klass('RecorderClass', methods))
  guest.put(delegate + 16, log)
  const session = send(guest.symbol('_OBJC_CLASS_$_NSURLSession'), 'sessionWithConfiguration:delegate:delegateQueue:',
    config, taskDelegate ? 0 : delegate, 0)
  const url = guest.object('NSURL', apiURL)
  const request = guest.object('NSURLRequest', { url })
  const block = guest.alloc(48)
  guest.put(block + 16, entry + 48)
  const task = completion ? send(session, 'dataTaskWithRequest:completionHandler:', request, block)
    : send(session, 'dataTaskWithRequest:', request)
  if (taskDelegate) send(task, 'setDelegate:', delegate)
  send(task, 'resume')
  guest.advance()
  const { protocol, client } = guest.protocolTasks.get(task) || {}
  const event = (name, arg = 0) => send(client, name, protocol, arg, 0)
  const chunk = (...bytes) => event('URLProtocol:didLoadData:', guest.object('NSData', Uint8Array.from(bytes)))
  const finish = () => event('URLProtocolDidFinishLoading:')
  const events = () => {
    const records = []
    for (let p = log; p < guest.ptr(delegate + 16); p += 32) {
      assert.equal(guest.ptr(p + 16), session)
      assert.equal(guest.ptr(p + 24), task)
      records.push([guest.string(guest.ptr(p)), guest.objects.get(guest.ptr(p + 8))?.value])
    }
    return records
  }
  function decision(choice) {
    const callback = guest.ptr(delegate + 24)
    guest.call(guest.ptr(callback + 16), { 0: callback, 1: choice })
  }
  const received = () => ({ response: guest.ptr(delegate + 32), count: guest.ptr(delegate + 40) })
  return { guest, send, session, task, protocol, event, chunk, finish, block, events, decision, received }
}

test('a task delegate receives each local chunk, then exactly one finish, across guest redraws', t => {
  const { guest, send, task, event, chunk, finish, events } = fixture(t)
  assert.equal(send(task, 'state'), 0)
  assert.deepEqual(events(), [])
  const response = guest.object('NSHTTPURLResponse', { status: 200 })
  event('URLProtocol:didReceiveResponse:cacheStoragePolicy:', response)
  chunk(0, 255)
  chunk(195)
  guest.advance()
  assert.equal(send(task, 'response'), response)
  assert.deepEqual(events(), [[data, Uint8Array.of(0, 255)], [data, Uint8Array.of(195)]])
  assert.equal(send(task, 'state'), 0)
  assert.equal(guest.protocolTasks.get(task).length, 0)
  assert.equal(guest.collectHeap(true), true)
  chunk(169)
  finish()
  finish()
  chunk(42)
  guest.advance()
  assert.deepEqual(events().slice(2), [[data, Uint8Array.of(169)], [done, undefined]])
  assert.equal(send(task, 'state'), 3)
  assert.equal(guest.protocolTasks.size, 0)
})

test('a loopback stream reaches the ARM64 delegate while the upstream response remains open', async t => {
  async function listen(server) {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => { server.close(); server.closeAllConnections() })
    return 'http://127.0.0.1:' + server.address().port
  }
  let upstream, input
  const api = await listen(createServer((_req, res) => {
    upstream = res
    res.writeHead(200, { 'content-type': 'application/octet-stream' })
    res.write(Uint8Array.of(1, 2))
  }))
  const gateway = createServer()
  const origin = await listen(gateway)
  gateway.on('request', httpGateway({ port: gateway.address().port, allow: api }))
  const request = createTransport({
    profile: 'fixture', app: {}, store: { load: async () => ({ cookies: [] }) },
    fetcher: (path, init) => fetch(origin + path, {
      ...init, headers: { ...init.headers, origin, 'sec-fetch-site': 'same-origin' },
    }),
  })
  t.after(() => request.close())
  const { guest, send, task, events, received } = fixture(t, {
    apiURL: api + '/stream', disposition: 'allow',
    transport: value => { input = value; return { pending: 1 } },
  })
  const waiter = guest.waiters.find(w => w.request === 1)
  function deliver(reply) {
    guest.begin()
    if (!reply.partial) guest.waiters.splice(guest.waiters.indexOf(waiter), 1)
    waiter.complete(reply)
    guest.resumeReady()
    guest.advance()
  }
  // The server sends its last bytes only once the delegate recorded the
  // first callback. A buffering gateway would deadlock until the timeout.
  const result = await request({ ...input, timeout: 5, onPart(reply) {
    deliver(reply)
    if (!upstream.writableEnded && events().length === 1) upstream.end(Uint8Array.of(3, 4))
  } })
  assert.equal(result.status, 200)
  deliver(result)
  assert.equal(received().count, 1)
  assert.deepEqual(events(), [[data, Uint8Array.of(1, 2)], [data, Uint8Array.of(3, 4)], [done, undefined]])
  assert.equal(send(task, 'state'), 3)
  assert.equal(guest.waiters.length, 0)
})

test('network data task streams honor the response disposition and deliver before completion', t => {
  let input
  const {guest,send,task,events,decision,received} = fixture(t, {
    disposition:'later', transport:request=>{input=request;return {pending:9}},
  })
  assert.equal(input.stream,true)
  assert.equal(input.signal.aborted,false)
  const waiter=guest.waiters.find(w=>w.request===9)
  const deliver=reply=>{
    if(!reply.partial)guest.waiters.splice(guest.waiters.indexOf(waiter),1)
    waiter.complete(reply)
    guest.advance()
  }
  deliver({partial:true,status:200,headers:{'content-type':'application/octet-stream'},url:input.url.href})
  assert.equal(received().count,1)
  deliver({partial:true,body:Uint8Array.of(9)})
  assert.deepEqual(events(),[])
  decision(1)
  guest.advance()
  assert.deepEqual(events(),[[data,Uint8Array.of(9)]])
  assert.equal(send(task,'state'),0)
  assert.equal(guest.collectHeap(true),true)
  deliver({partial:true,body:Uint8Array.of(0,255)})
  assert.equal(guest.protocolTasks.get(task).length,0)
  assert.deepEqual(events().at(-1),[data,Uint8Array.of(0,255)])
  deliver({status:200})
  assert.deepEqual(events().at(-1),[done,undefined])
  assert.equal(received().count,1)
  assert.equal(send(task,'state'),3)
  assert.equal(guest.protocolTasks.size,0)
})

test('a delegate rejecting a streamed response cancels fetch and ignores late body parts', t => {
  let signal
  const {guest,events,decision}=fixture(t,{
    disposition:'later',transport:input=>{signal=input.signal;return {pending:7}},
  })
  const waiter=guest.waiters.find(w=>w.request===7)
  waiter.complete({partial:true,status:200,headers:{}})
  decision(0)
  guest.advance()
  assert.equal(signal.aborted,true)
  waiter.complete({partial:true,body:Uint8Array.of(1)})
  waiter.complete({error:-999})
  guest.advance()
  assert.deepEqual(events(),[[done,{domain:'NSURLErrorDomain',code:-999}]])
  assert.equal(guest.waiters.length,0)
  assert.equal(guest.protocolTasks.size,0)
})

test('a session delegate receives buffered bytes before the original protocol error', t => {
  const { guest, send, task, event, chunk, finish, events } = fixture(t, { taskDelegate: false })
  chunk(7)
  const error = guest.object('NSError', { domain: 'Example', code: 92 })
  event('URLProtocol:didFailWithError:', error)
  finish()
  guest.advance()
  assert.deepEqual(events(), [[data, Uint8Array.of(7)], [done, { domain: 'Example', code: 92 }]])
  assert.equal(send(task, 'error'), error)
  assert.equal(guest.protocolTasks.size, 0)
})

test('completion-handler tasks buffer local data until the terminal callback', t => {
  const { guest, block, event, chunk, finish, events, received } = fixture(t, { completion: true, disposition: 'later' })
  const response = guest.object('NSHTTPURLResponse', { status: 200 })
  event('URLProtocol:didReceiveResponse:cacheStoragePolicy:', response)
  chunk(7, 8)
  guest.advance()
  assert.equal(guest.ptr(block + 24), 0)
  chunk(9)
  finish()
  guest.advance()
  assert.deepEqual(guest.objects.get(guest.ptr(block + 24)).value, Uint8Array.of(7, 8, 9))
  assert.equal(guest.ptr(block + 32), response)
  assert.equal(guest.ptr(block + 40), 0)
  assert.deepEqual(events(), [])
  assert.equal(received().count, 0)
})

test('didReceiveResponse accepts a stream synchronously or after a deferred decision', t => {
  for (const disposition of ['allow', 'later']) {
    const { guest, send, task, event, chunk, finish, events, decision, received } = fixture(t, { disposition })
    const response = guest.object('NSHTTPURLResponse', { status: 200 })
    event('URLProtocol:didReceiveResponse:cacheStoragePolicy:', response)
    chunk(1)
    guest.advance()
    assert.deepEqual(received(), { response, count: 1 })
    if (disposition === 'later') {
      assert.deepEqual(events(), [])
      assert.equal(guest.collectHeap(true), true)
      decision(1)
      guest.advance()
    }
    assert.deepEqual(events(), [[data, Uint8Array.of(1)]])
    chunk(2)
    finish()
    guest.advance()
    assert.equal(received().count, 1)
    assert.deepEqual(events().slice(1), [[data, Uint8Array.of(2)], [done, undefined]])
    assert.equal(send(task, 'state'), 3)
  }
})

test('a rejected response and cancellation while awaiting disposition deliver no data', t => {
  for (const reject of [false, true]) {
    const { guest, send, task, event, chunk, finish, events, decision, received } = fixture(t, { disposition: 'later' })
    const response = guest.object('NSHTTPURLResponse', { status: 200 })
    event('URLProtocol:didReceiveResponse:cacheStoragePolicy:', response)
    chunk(1)
    finish()
    guest.advance()
    assert.deepEqual(received(), { response, count: 1 })
    assert.deepEqual(events(), [])
    if (reject) decision(0)
    else send(task, 'cancel')
    decision(1)
    guest.advance()
    assert.deepEqual(events(), [[done, { domain: 'NSURLErrorDomain', code: -999 }]])
    assert.equal(guest.protocolTasks.size, 0)
  }
})

test('cancel and session invalidation stop local streams and ignore late callbacks', t => {
  for (const invalidate of [false, true]) {
    const { guest, protocol, task, send, session, chunk, finish, events } = fixture(t)
    chunk(1)
    if (invalidate) send(session, 'invalidateAndCancel')
    else send(task, 'cancel')
    send(task, 'cancel')
    chunk(2)
    finish()
    guest.advance()
    assert.equal(guest.string(guest.ptr(protocol + 16)), 'stopLoading')
    assert.deepEqual(events(), [[done, { domain: 'NSURLErrorDomain', code: -999 }]])
    assert.equal(guest.protocolTasks.size, 0)
  }
})

test('cancel retires pending transport waiters and wins against an already queued allow decision', t => {
  const response = { status: 200, body: Uint8Array.of(1, 2) }
  for (const phase of ['transport', 'waiting', 'allowed']) {
    const { guest, send, task, session, events, decision } = fixture(t, {
      disposition: 'later', transport: () => phase === 'transport' ? { pending: 42 } : response,
    })
    const waiter = guest.waiters.find(w => w.request === 42)
    assert.equal(!!waiter, phase === 'transport')
    assert.equal(guest.activeDataTasks.size, 1)
    if (phase === 'allowed') decision(1)
    send(session, 'invalidateAndCancel')
    waiter?.complete(response)
    if (phase === 'waiting') decision(1)
    guest.advance()
    assert.equal(guest.waiters.length, 0)
    assert.equal(guest.activeDataTasks.size, 0)
    assert.equal(send(task, 'state'), 3)
    assert.deepEqual(events(), [[done, { domain: 'NSURLErrorDomain', code: -999 }]])
  }
})
