import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { network } from '../runtime/http-protocol.mjs'
import { Foundation } from '../runtime/ios/foundation.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { closeWebSockets, webSocketMessage } from '../runtime/ios/services.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))
const encode = s => new TextEncoder().encode(s)
const opened = 'URLSession:webSocketTask:didOpenWithProtocol:'
const closed = 'URLSession:webSocketTask:didCloseWithCode:reason:'

// Both the block invoke entry and the delegate IMP run in the guest.
// Their capture slots point at [count, x0 ... x5, x21].
const image = arm64Fixture(put => {
  const record = [
    0xf940012a, 0x9100054a, 0xf900012a, // increment [x9]
    ...[0, 1, 2, 3, 4, 5, 21].map((r, i) => 0xf9000120 + 1024 * (i + 1) + r),
    0xd65f03c0,
  ]
  put(0x200, 0xf9401009, ...record) // ldr x9, [x0, #32]
  put(0x240, 0xf9400809, ...record) // ldr x9, [x0, #16]
})

class Socket {
  readyState = 0
  protocol = ''
  listeners = new Map()
  sent = []
  closes = []
  addEventListener(name, fn) { this.listeners.set(name, fn) }
  removeEventListener(name, fn) { if (this.listeners.get(name) === fn) this.listeners.delete(name) }
  emit(name, data) { this.listeners.get(name)?.(data) }
  open() { this.readyState = 1; this.emit('open') }
  close(code, reason) { this.readyState = 3; this.closes.push([code, reason]) }
  send(data) { this.sent.push(data) }
}

function fixture(t, factory = () => new Socket()) {
  const requests = [], sockets = []
  const g = new Foundation(uc, image, {
    oil,
    request() { assert.fail('Unexpected HTTP request') },
    webSocket(request) {
      requests.push(request)
      const socket = factory(request)
      sockets.push(socket)
      return socket
    },
  })
  t.after(() => g.close())
  const send = (obj, s, ...args) =>
    Number(g.call(g.symbol('_objc_msgSend'), [obj, g.cstring(s), ...args])[0])
  const value = id => g.objects.get(id)?.value
  const sessionClass = g.symbol('_OBJC_CLASS_$_NSURLSession')
  const session = send(sessionClass, 'sharedSession')
  const task = (owner = session, url = 'wss://fixture.invalid/chat') =>
    send(owner, 'webSocketTaskWithURL:', g.object('NSURL', url))
  const message = data => {
    const ref = send(g.symbol('_OBJC_CLASS_$_NSURLSessionWebSocketMessage'), 'alloc')
    return typeof data === 'string'
      ? send(ref, 'initWithString:', g.object('NSString', data))
      : send(ref, 'initWithData:', g.object('NSData', data))
  }
  const capture = (ref, addr) => ({
    ref, count: () => g.ptr(addr), reg: i => g.ptr(addr + 8 * (1 + (i === 21 ? 6 : i))),
  })
  function block() {
    const ref = g.alloc(40), desc = g.alloc(16), addr = g.alloc(64)
    g.put(desc, 0, 40)
    g.put(ref, g.symbol('__NSConcreteStackBlock'), 0, g.image.base + 0x200, desc, addr)
    return capture(ref, addr)
  }
  function delegate() {
    const cls = g.alloc(48), ro = g.alloc(48), methods = g.alloc(56)
    g.put(cls + 32, ro)
    g.put(ro + 32, methods)
    g.put32(methods, 24)
    g.put32(methods + 4, 2)
    g.put(methods + 8, g.cstring(opened), 0, g.image.base + 0x240, g.cstring(closed), 0, g.image.base + 0x240)
    const ref = g.object('SocketDelegate', {}, cls), addr = g.alloc(64)
    g.put(ref + 16, addr)
    return capture(ref, addr)
  }
  function drain() {
    for (let turns = 0; g.workQueue.length; turns++) {
      assert.ok(turns < 100)
      g.workQueue.shift()()
    }
  }
  return { g, send, value, sessionClass, session, task, message, block, delegate, drain, requests, sockets }
}

test('URL and protocol projection, task properties and delegate calls use the Objective-C ABI', t => {
  const { g, send, value, sessionClass, delegate, drain, requests, sockets } = fixture(t)
  const sessionDelegate = delegate(), taskDelegate = delegate()
  const session = send(sessionClass, 'sessionWithConfiguration:delegate:delegateQueue:', 0, sessionDelegate.ref, 0)
  const url = g.object('NSURL', 'WSS://FIXTURE.invalid:443/a b')
  const names = g.object('NSArray', [g.object('NSString', 'one'), 0, 'two', false, g.object('NSNumber', 3)])
  const task = send(session, 'webSocketTaskWithURL:protocols:', url, names)
  const request = send(task, 'originalRequest')
  assert.equal(send(task, 'currentRequest'), request)
  assert.equal(value(request).url, url)
  assert.equal(send(task, 'taskIdentifier'), task)
  assert.equal(send(task, 'maximumMessageSize'), 1048576)
  send(task, 'setMaximumMessageSize:', 65536)
  assert.equal(send(task, 'maximumMessageSize'), 65536)
  send(task, 'setMaximumMessageSize:', 0)
  assert.equal(send(task, 'maximumMessageSize'), 1048576)
  assert.equal(send(task, 'closeReason'), 0)
  send(task, 'resume')
  send(task, 'resume')
  assert.deepEqual(requests, [{ url: 'wss://fixture.invalid/a%20b', headers: Object.create(null), protocols: ['one', 'two'] }])
  const socket = sockets[0]
  socket.protocol = 'two'
  socket.open()
  assert.equal(sessionDelegate.count(), 0)
  drain()
  assert.equal(sessionDelegate.count(), 1)
  assert.equal(g.string(sessionDelegate.reg(1)), opened)
  assert.deepEqual([sessionDelegate.reg(2), sessionDelegate.reg(3), sessionDelegate.reg(21)], [session, task, 0])
  assert.equal(value(sessionDelegate.reg(4)), 'two')

  socket.emit('close', { code: 1006, reason: 'disconnected 🐾' })
  socket.emit('close', { code: 1000 })
  send(task, 'setDelegate:', taskDelegate.ref) // looked up at delivery
  drain()
  assert.equal(sessionDelegate.count(), 1)
  assert.equal(taskDelegate.count(), 1)
  assert.equal(g.string(taskDelegate.reg(1)), closed)
  assert.deepEqual([2, 3, 4, 21].map(taskDelegate.reg), [session, task, 1006, 0])
  assert.deepEqual(value(taskDelegate.reg(5)), encode('disconnected 🐾'))
  value(taskDelegate.reg(5)).fill(0)
  assert.deepEqual(value(send(task, 'closeReason')), encode('disconnected 🐾'))
  assert.equal(g._webSockets.size, 0)
  assert.equal(socket.listeners.size, 0)
})

test('retained blocks, buffer snapshots and FIFO delivery survive deferred work and a remote close', t => {
  const { g, send, value, task, message, block, sockets, drain } = fixture(t)
  const id = task(), write = block(), one = block(), two = block(), three = block()
  const source = Uint8Array.of(1, 2, 3), data = message(source)
  source.fill(9)
  value(send(data, 'data')).fill(8)
  send(id, 'sendMessage:completionHandler:', data, write.ref)
  value(data).data.fill(7)
  send(id, 'receiveMessageWithCompletionHandler:', one.ref)
  // Simulate return from the guest frame containing both stack blocks.
  g.put(write.ref + 16, 0)
  g.put(one.ref + 16, 0)
  send(id, 'resume')
  const socket = sockets[0]
  socket.open()
  assert.deepEqual(socket.sent, [Uint8Array.of(1, 2, 3)])
  const bytes = Uint8Array.of(1, 2, 3, 4, 5)
  socket.emit('message', { data: new DataView(bytes.buffer, 1, 3) })
  bytes.fill(0)
  socket.emit('message', { data: '' })
  socket.emit('close', {})
  send(id, 'receiveMessageWithCompletionHandler:', two.ref)
  send(id, 'receiveMessageWithCompletionHandler:', three.ref)
  assert.deepEqual([write, one, two, three].map(c => c.count()), [0, 0, 0, 0])
  drain()
  for (const cb of [write, one, two, three]) {
    assert.equal(cb.count(), 1)
    assert.notEqual(cb.reg(0), cb.ref)
    assert.equal(cb.reg(21), 0)
  }
  assert.equal(write.reg(1), 0)
  assert.deepEqual(value(send(one.reg(1), 'data')), Uint8Array.of(2, 3, 4))
  assert.equal(one.reg(2), 0)
  assert.equal(value(send(two.reg(1), 'string')), '')
  assert.equal(three.reg(1), 0)
  assert.equal(three.reg(2), send(id, 'error'))
  assert.deepEqual(value(three.reg(2)), { domain: 'NSURLErrorDomain', code: -1005 })
  assert.equal(send(id, 'closeCode'), 1000)
})

test('invalid URLs and factory failures drain each pending operation with the same NSError', t => {
  const { g, send, value, task, requests, block, message, drain } = fixture(t, ({ url }) => {
    if (url.endsWith('/coded')) throw Object.assign(new Error('fixture'), { code: -1001 })
    throw new Error('offline')
  })
  const text = message('queued')
  for (const [url, code] of [
    ['https://fixture.invalid/', -1002], ['bad URL', -1002],
    ['ws://fixture.invalid/coded', -1001], ['wss://fixture.invalid/', -1009],
  ]) {
    const id = task(undefined, url), recv = block(), write = block(), ping = block(), late = block()
    send(id, 'receiveMessageWithCompletionHandler:', recv.ref)
    send(id, 'sendMessage:completionHandler:', text, write.ref)
    send(id, 'sendPingWithPongReceiveHandler:', ping.ref)
    send(id, 'resume')
    send(id, 'sendMessage:completionHandler:', text, late.ref)
    send(id, 'cancel')
    assert.equal(send(id, 'state'), 3)
    const error = send(id, 'error')
    assert.deepEqual(value(error), { domain: 'NSURLErrorDomain', code })
    assert.equal(g._webSockets.size, 0)
    drain()
    assert.deepEqual([recv.reg(1), recv.reg(2), write.reg(1), ping.reg(1), late.reg(1)], [0, error, error, error, error])
    assert.ok([recv, write, ping, late].every(cb => cb.count() === 1))
  }
  assert.equal(requests.length, 2)
})

test('cancelling a suspended batch queues each non-nil block in FIFO order and never starts a transport', t => {
  const { g, task, send, value, block, message, requests } = fixture(t)
  const id = task(), reads = Array.from({ length: 24 }, () => block()), write = block(), ping = block()
  send(id, 'sendPingWithPongReceiveHandler:', ping.ref)
  send(id, 'sendMessage:completionHandler:', message('queued'), write.ref)
  send(id, 'receiveMessageWithCompletionHandler:', 0)
  for (const cb of reads) send(id, 'receiveMessageWithCompletionHandler:', cb.ref)
  send(id, 'cancel')
  send(id, 'resume')
  assert.equal(requests.length, 0)
  const error = send(id, 'error')
  assert.equal(value(error).code, -999)
  assert.equal(g.workQueue.length, reads.length + 2)
  for (const cb of [...reads, write, ping]) {
    assert.equal(cb.count(), 0)
    g.workQueue.shift()()
    assert.equal(cb.count(), 1)
    assert.equal(cb.reg(cb === write || cb === ping ? 1 : 2), error)
  }
})

test('invalid stack block lengths unwind the Oil call without registering a pending receive', t => {
  const { g, send, task, block, value, drain } = fixture(t)
  const id = task(), invalid = block()
  for (const length of [31, 65537]) {
    g.put(g.ptr(invalid.ref + 24) + 8, length)
    assert.throws(() => send(id, 'receiveMessageWithCompletionHandler:', invalid.ref), /Invalid Swift block size/)
  }
  assert.equal(value(id).pendingReceives.length, 0)
  const valid = block()
  send(id, 'receiveMessageWithCompletionHandler:', valid.ref)
  send(id, 'cancel')
  drain()
  assert.equal(valid.count(), 1)
  assert.equal(value(valid.reg(2)).code, -999)
})

test('session invalidation also reaches Foundation HTTP tasks and leaves other sessions running', t => {
  const { g, send, value, session, sessionClass, task, block, sockets, requests, drain } = fixture(t)
  const headers = { 'x-fixture': 'offline' }
  const req = g.object('NSURLRequest', { url: g.object('NSURL', 'ws://fixture.invalid/'), headers })
  const first = send(session, 'webSocketTaskWithRequest:', req)
  const second = task(), other = task(send(sessionClass, 'sharedSession'))
  const http = send(session, 'dataTaskWithRequest:', g.object('NSURLRequest', { url: g.object('NSURL', 'https://fixture.invalid/') }))
  const read = block()
  send(first, 'receiveMessageWithCompletionHandler:', read.ref)
  for (const id of [first, second, other, http]) send(id, 'resume')
  assert.equal(send(first, 'originalRequest'), req)
  assert.deepEqual(requests[0], { url: 'ws://fixture.invalid/', headers, protocols: [] })
  send(session, 'invalidateAndCancel')
  drain()
  for (const id of [first, second, http]) {
    assert.equal(send(id, 'state'), 3)
    assert.equal(value(send(id, 'error')).code, -999)
  }
  assert.equal(read.reg(2), send(first, 'error'))
  assert.equal(g.activeDataTasks.size, 0)
  assert.equal(g._webSockets.size, 1)
  assert.equal(send(other, 'state'), 0)
  assert.deepEqual(sockets.map(s => s.closes), [[[1001, '']], [[1001, '']], []])
})

test('synchronous reentry while connecting or flushing cannot resurrect a cancelled task', t => {
  let id
  const { g, send, value, task, block, message, sockets, drain } = fixture(t, ({ url }) => {
    const socket = new Socket()
    if (url.endsWith('/cancel')) send(id, 'cancel')
    else socket.send = data => {
      socket.sent.push(data)
      send(id, 'cancelWithCloseCode:reason:', 3001, g.object('NSData', encode('leaving')))
    }
    return socket
  })
  id = task(undefined, 'ws://fixture.invalid/cancel')
  send(id, 'resume')
  assert.equal(send(id, 'state'), 3)
  assert.deepEqual(sockets[0].closes, [[1001, '']])
  assert.equal(sockets[0].listeners.size, 0)
  id = task()
  const first = block(), second = block()
  send(id, 'sendMessage:completionHandler:', message('one'), first.ref)
  send(id, 'sendMessage:completionHandler:', message('two'), second.ref)
  send(id, 'resume')
  sockets[1].open()
  drain()
  assert.deepEqual(sockets[1].sent, ['one'])
  assert.deepEqual(sockets[1].closes, [[3001, 'leaving']])
  assert.equal(first.reg(1), 0)
  assert.equal(value(second.reg(1)).code, -999)
  assert.equal(send(id, 'state'), 3)
  assert.equal(g._webSockets.size, 0)
})

test('ping promises and callbacks settle only once and cancellation retires in-flight blocks', async t => {
  const { g, send, value, task, block, sockets, drain } = fixture(t)
  const id = task(), first = block(), second = block(), third = block()
  send(id, 'sendPingWithPongReceiveHandler:', first.ref)
  send(id, 'resume')
  const socket = sockets[0]
  socket.ping = done => {
    done()
    return Promise.reject(new Error('second result'))
  }
  socket.open()
  socket.ping = () => Promise.reject({ code: -1001 })
  send(id, 'sendPingWithPongReceiveHandler:', second.ref)
  await Promise.resolve()
  let pong
  socket.ping = done => { pong = done }
  send(id, 'sendPingWithPongReceiveHandler:', third.ref)
  assert.equal(value(id).activePings.size, 1)
  send(id, 'cancel')
  pong()
  assert.equal(g._webSockets.size, 0)
  assert.equal(value(id).activePings.size, 0)
  drain()
  assert.equal(first.reg(1), 0)
  assert.equal(value(second.reg(1)).code, -1001)
  assert.equal(value(third.reg(1)).code, -999)
  assert.ok([first, second, third].every(cb => cb.count() === 1))
})

test('handler-only transports support blobs, send errors and late close details after a transport error', async t => {
  let prior = 0
  const previous = () => prior++
  const socket = { readyState: 1, onmessage: previous, send() { throw new Error('offline') } }
  const { send, value, task, block, message, drain } = fixture(t, () => socket)
  const id = task(), bad = block(), write = block(), read = block(), pending = block(), ping = block()
  send(id, 'sendMessage:completionHandler:', 0, bad.ref)
  send(id, 'sendMessage:completionHandler:', message('test'), write.ref)
  send(id, 'resume')
  send(id, 'sendPingWithPongReceiveHandler:', ping.ref)
  send(id, 'receiveMessageWithCompletionHandler:', read.ref)
  const data = Uint8Array.of(8, 9)
  socket.onmessage({ data: new Blob([data]) })
  await new Promise(resolve => setImmediate(resolve))
  send(id, 'receiveMessageWithCompletionHandler:', pending.ref)
  socket.onerror()
  assert.equal(send(id, 'state'), 0)
  const error = send(id, 'error')
  socket.readyState = 3
  socket.onerror()
  assert.equal(send(id, 'state'), 3)
  socket.onclose({ code: 1011, reason: 'offline' })
  drain()
  assert.equal(prior, 1)
  assert.equal(socket.onmessage, previous)
  assert.equal(value(bad.reg(1)).code, -1000)
  assert.equal(value(write.reg(1)).code, -1005)
  assert.equal(ping.count(), 1)
  assert.equal(ping.reg(1), 0)
  assert.deepEqual(value(send(read.reg(1), 'data')), data)
  assert.equal(value(error).code, -1009)
  assert.equal(pending.reg(2), error)
  assert.equal(send(id, 'error'), error)
  assert.equal(send(id, 'closeCode'), 1011)
  assert.deepEqual(value(send(id, 'closeReason')), encode('offline'))
})

test('a slow Blob cannot be overtaken by later text, bytes or the peer close event', async t => {
  const { send, task, block, drain, sockets, value } = fixture(t)
  const id = task(), first = block(), second = block(), third = block(), last = block()
  for (const cb of [first, second, third, last]) send(id, 'receiveMessageWithCompletionHandler:', cb.ref)
  send(id, 'resume')
  const socket = sockets[0]
  socket.open()
  const read = Promise.withResolvers()
  const blob = new Blob()
  blob.arrayBuffer = () => read.promise
  socket.emit('message', { data: blob })
  socket.emit('message', { data: 'second' })
  const data = Uint8Array.of(3)
  socket.emit('message', data)
  data.fill(0)
  socket.emit('close', { code: 1000 })
  drain()
  assert.equal(first.count(), 0)
  read.resolve(Uint8Array.of(1).buffer)
  await new Promise(resolve => setImmediate(resolve))
  drain()
  assert.deepEqual(value(send(first.reg(1), 'data')), Uint8Array.of(1))
  assert.equal(value(send(second.reg(1), 'string')), 'second')
  assert.deepEqual(value(send(third.reg(1), 'data')), Uint8Array.of(3))
  assert.equal(value(last.reg(2)).code, -1005)
  assert.equal(send(id, 'state'), 3)
})

test('a terminal error without a close event still releases listeners during teardown', t => {
  const { g, send, task, sockets } = fixture(t)
  const id = task()
  send(id, 'resume')
  const socket = sockets[0]
  socket.readyState = 3
  socket.emit('error')
  assert.equal(send(id, 'state'), 3)
  assert.equal(g._webSockets.size, 0)
  closeWebSockets(g)
  assert.equal(socket.listeners.size, 0)
  assert.equal(socket.closes.length, 0)
})

test('teardown detaches listeners, clears queues and suppresses queued and late guest work', async t => {
  const { g, send, value, task, block, sockets, drain } = fixture(t)
  const id = task(), read = block(), ping = block()
  send(id, 'resume')
  const socket = sockets[0]
  socket.open()
  let done
  socket.ping = cb => { done = cb }
  send(id, 'sendPingWithPongReceiveHandler:', ping.ref)
  send(id, 'receiveMessageWithCompletionHandler:', read.ref)
  socket.emit('message', 'queued')
  socket.emit('message', new Blob(['delayed']))
  socket.emit('message', 'buffered')
  const late = socket.listeners.get('message')
  closeWebSockets(g)
  closeWebSockets(g)
  late('late')
  done()
  await new Promise(resolve => setImmediate(resolve))
  drain()
  assert.equal(g._webSockets.size, 0)
  assert.deepEqual(socket.closes, [[1001, 'closed']])
  assert.equal(socket.listeners.size, 0)
  assert.equal(value(id).state, 3)
  assert.equal(value(id).incomingQueue.length, 0)
  assert.equal(value(id).activePings.size, 0)
  assert.equal(read.count() + ping.count(), 0)
})

test('unrelated messages bypass the WebSocket bridge and large payloads stay outside the Oil workspace', t => {
  const unbound = new Proxy({}, { get() { assert.fail('unrelated selector touched guest state') } })
  assert.equal(webSocketMessage(unbound, 1, 'NSString', 'length'), false)
  assert.equal(webSocketMessage(unbound, 1, 'NSURLSession', 'dataTaskWithRequest:'), false)
  assert.equal(webSocketMessage(unbound, 1, 'NSURLSessionWebSocketTask', 'x'.repeat(100000)), false)
  assert.equal(typeof network.ws_message, 'function')
  assert.ok(!network.cells || network.cells.length <= 8192)
  const size = network.raw.memory.buffer.byteLength
  const { send, task, message, sockets } = fixture(t)
  const id = task()
  send(id, 'resume')
  sockets[0].open()
  const text = 'a'.repeat(131072)
  send(id, 'sendMessage:completionHandler:', message(text), 0)
  assert.deepEqual(sockets[0].sent, [text])
  assert.equal(network.raw.memory.buffer.byteLength, size)
})
