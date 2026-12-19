import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Foundation } from '../runtime/ios/foundation.mjs'
import { createWebSocket, validateWebSocketURL } from '../web/transport.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))
const enc = new TextEncoder()
const dec = new TextDecoder()

function toHex(bytes) {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

function fixture(t, options = {}) {
  const image = arm64Fixture(put => {
    // 0x200: ObjC block trampoline — records [count, x1, x2] into buf at [x0, #32]
    put(0x200,
      0xf9401009, // ldr x9, [x0, #32]
      0xf940012a, // ldr x10, [x9]
      0x9100054a, // add x10, x10, #1
      0xf900012a, // str x10, [x9]
      0xf9000521, // str x1, [x9, #8]
      0xf9000922, // str x2, [x9, #16]
      0xd65f03c0, // ret
    )
    // 0x240: ObjC selector trampoline — records [count, x1(sel), x2(arg)] into buf at [x0, #16]
    put(0x240,
      0xf9400809, // ldr x9, [x0, #16]
      0xf940012a, // ldr x10, [x9]
      0x9100054a, // add x10, x10, #1
      0xf900012a, // str x10, [x9]
      0xf9000521, // str x1, [x9, #8]
      0xf9000922, // str x2, [x9, #16]
      0xd65f03c0, // ret
    )
    // 0x280: Call target in x8 and return raw D0 bits in x0 (fmov x0, d0)
    put(0x280,
      0xa9bf7bfd, // stp x29, x30, [sp, #-16]!
      0xd63f0100, // blr x8
      0x9e660000, // fmov x0, d0
      0xa8c17bfd, // ldp x29, x30, [sp], #16
      0xd65f03c0, // ret
    )
  })
  const guest = new Foundation(uc, image, { oil, ...options })
  t.after(() => guest.close())
  const prop = ptr => guest.objects.get(ptr)?.value
  const call = (name, ...args) => guest.call(guest.symbol(name), args)
  const send = (obj, selector, ...args) => Number(call('_objc_msgSend', obj, guest.cstring(selector), ...args)[0])
  const sendD0Bits = (obj, selector, ...args) => {
    const regs = { 0: obj, 1: guest.cstring(selector), 8: guest.symbol('_objc_msgSend') }
    args.forEach((v, i) => { regs[i + 2] = v })
    return guest.call(guest.image.base + 0x280, regs)[0]
  }
  const sendDouble = (obj, selector, dbl, ...args) => {
    const bits = new BigUint64Array(new Float64Array([dbl]).buffer)[0]
    const regs = { 0: obj, 1: guest.cstring(selector), D0: bits }
    args.forEach((v, i) => { regs[i + 2] = v })
    return Number(guest.call(guest.symbol('_objc_msgSend'), regs)[0])
  }
  const makeBlock = (stack = false) => {
    const buf = guest.alloc(32)
    guest.put(buf, 0, 0, 0)
    const block = guest.alloc(40)
    const desc = guest.alloc(16)
    guest.put(desc, 0, 40)
    const isa = guest.symbol(stack ? '__NSConcreteStackBlock' : '__NSConcreteGlobalBlock')
    guest.put(block, isa, 0, guest.image.base + 0x200, desc, buf)
    return {
      block,
      buf,
      count: () => Number(guest.word(buf)),
      arg1: () => guest.ptr(buf + 8),
      arg2: () => guest.ptr(buf + 16),
    }
  }
  const makeObserverTarget = (selectorName) => {
    const cls = guest.alloc(48), ro = guest.alloc(48), list = guest.alloc(32)
    const sel = guest.cstring(selectorName)
    const imp = guest.image.base + 0x240
    guest.put(cls + 32, ro)
    guest.put(ro + 32, list)
    guest.put32(list, 24) // large method list, stride 24
    guest.put32(list + 4, 1)
    guest.put(list + 8, sel, 0, imp)
    const target = guest.object('TestObserver', {}, cls)
    const buf = guest.alloc(32)
    guest.put(buf, 0, 0, 0)
    guest.put(target + 16, buf)
    return {
      target,
      sel,
      buf,
      count: () => Number(guest.word(buf)),
      lastSel: () => guest.ptr(buf + 8),
      lastArg: () => guest.ptr(buf + 16),
    }
  }
  const drainWork = () => {
    let steps = 0
    while (guest.workQueue.length && steps++ < 100) {
      const item = guest.workQueue.shift()
      if (typeof item === 'function') item()
      else guest.call(guest.ptr(item + 16), { 0: item, 21: 0 })
    }
  }
  return { guest, prop, call, send, sendD0Bits, sendDouble, makeBlock, makeObserverTarget, drainWork }
}

// ============================================================================
// 1. Keychain Services (Security.framework)
// ============================================================================
test('Keychain Services supports CRUD, SecItemUpdate, attributes, MatchLimitAll, OSStatus codes and isolation', t => {
  const { guest: g, prop, call } = fixture(t)
  const status = (name, ...args) => Number(BigInt.asIntN(64, call(name, ...args)[0]))
  const dict = obj => g.object('NSDictionary', obj)
  const out = g.alloc(8)

  // Missing kSecClass -> errSecParam (-50)
  assert.equal(status('_SecItemAdd', dict({ kSecAttrService: 'app', kSecValueData: enc.encode('x') })), -50)
  // Missing kSecValueData -> errSecParam (-50)
  assert.equal(status('_SecItemAdd', dict({ kSecClass: 'genp', kSecAttrService: 'app' })), -50)

  // Add generic password items using both fourcc and symbolic constant names
  const tokenA = enc.encode('secret-token-a')
  const tokenB = enc.encode('secret-token-b')
  assert.equal(status('_SecItemAdd', dict({
    kSecClass: 'kSecClassGenericPassword',
    kSecAttrService: 'com.example.auth',
    kSecAttrAccount: 'alice',
    kSecAttrAccessGroup: 'group.shared',
    kSecValueData: tokenA,
  })), 0)
  // Duplicate add -> errSecDuplicateItem (-25299)
  assert.equal(status('_SecItemAdd', dict({
    kSecClass: 'genp',
    kSecAttrService: 'com.example.auth',
    kSecAttrAccount: 'alice',
    kSecAttrAccessGroup: 'group.shared',
    kSecValueData: tokenA,
  })), -25299)

  // Add second item in same service
  assert.equal(status('_SecItemAdd', dict({
    kSecClass: 'genp',
    kSecAttrService: 'com.example.auth',
    kSecAttrAccount: 'bob',
    kSecAttrAccessGroup: 'group.shared',
    kSecValueData: tokenB,
  })), 0)

  // Add internet password with kSecAttrServer using guest object pointers inside NSDictionary
  assert.equal(status('_SecItemAdd', dict({
    kSecClass: g.object('NSString', 'kSecClassInternetPassword'),
    kSecAttrServer: g.object('NSString', 'api.example.com'),
    kSecAttrAccount: g.object('NSString', 'alice'),
    kSecValueData: g.object('NSData', enc.encode('inet-pass')),
  })), 0)

  // Add cert and keys items
  assert.equal(status('_SecItemAdd', dict({
    kSecClass: 'cert',
    kSecAttrAccount: 'root-ca',
    kSecValueData: Uint8Array.of(0x30, 0x82),
  })), 0)
  assert.equal(status('_SecItemAdd', dict({
    kSecClass: 'keys',
    kSecAttrAccount: 'signing-key',
    kSecValueData: Uint8Array.of(0xaa, 0xbb, 0xcc),
  })), 0)
  assert.equal(status('_SecItemCopyMatching', dict({
    kSecClass: 'keys',
    kSecAttrAccount: 'signing-key',
    kSecReturnData: true,
  }), out), 0)
  assert.deepEqual(prop(g.ptr(out)), Uint8Array.of(0xaa, 0xbb, 0xcc))

  // Query single item with kSecReturnData
  assert.equal(status('_SecItemCopyMatching', dict({
    kSecClass: 'genp',
    kSecAttrService: 'com.example.auth',
    kSecAttrAccount: 'alice',
    kSecReturnData: true,
  }), out), 0)
  assert.equal(dec.decode(prop(g.ptr(out))), 'secret-token-a')

  // Query with kSecReturnAttributes + kSecReturnData + kSecMatchLimitAll
  assert.equal(status('_SecItemCopyMatching', dict({
    kSecClass: 'genp',
    kSecAttrService: 'com.example.auth',
    kSecReturnAttributes: true,
    kSecReturnData: true,
    kSecMatchLimit: 'm_LimitAll',
  }), out), 0)
  const list = prop(g.ptr(out)).map(ptr => prop(ptr))
  assert.equal(list.length, 2)
  assert.deepEqual(list.map(i => i.kSecAttrAccount).sort(), ['alice', 'bob'])
  assert.equal(list.find(i => i.kSecAttrAccount === 'alice').kSecAttrAccessGroup, 'group.shared')
  assert.equal(dec.decode(list.find(i => i.kSecAttrAccount === 'bob').kSecValueData), 'secret-token-b')

  // Update item value via _SecItemUpdate
  assert.equal(status('_SecItemUpdate', dict({
    kSecClass: 'genp',
    kSecAttrService: 'com.example.auth',
    kSecAttrAccount: 'alice',
  }), dict({
    kSecValueData: enc.encode('rotated-token-a'),
  })), 0)

  assert.equal(status('_SecItemCopyMatching', dict({
    kSecClass: 'genp',
    kSecAttrService: 'com.example.auth',
    kSecAttrAccount: 'alice',
    kSecReturnData: 'kCFBooleanTrue',
  }), out), 0)
  assert.equal(dec.decode(prop(g.ptr(out))), 'rotated-token-a')

  // Update colliding with existing key -> errSecDuplicateItem (-25299)
  assert.equal(status('_SecItemUpdate', dict({
    kSecClass: 'genp',
    kSecAttrService: 'com.example.auth',
    kSecAttrAccount: 'alice',
  }), dict({
    kSecAttrAccount: 'bob',
  })), -25299)

  // Update non-existent item -> errSecItemNotFound (-25300)
  assert.equal(status('_SecItemUpdate', dict({
    kSecClass: 'cert',
    kSecAttrAccount: 'nobody',
  }), dict({ kSecValueData: enc.encode('x') })), -25300)

  // Isolation: another guest instance cannot see items unless restored from storage
  const { guest: isolated, call: isoCall } = fixture(t)
  const isoOut = isolated.alloc(8)
  assert.equal(Number(BigInt.asIntN(64, isoCall('_SecItemCopyMatching',
    isolated.object('NSDictionary', { kSecClass: 'inet', kSecAttrServer: 'api.example.com' }), isoOut)[0])), -25300)

  // Persistence round-trip via storage.keychain
  const { guest: restored, prop: resProp, call: resCall } = fixture(t, { storage: { keychain: structuredClone([...g.keychain]) } })
  const resOut = restored.alloc(8)
  assert.equal(Number(BigInt.asIntN(64, resCall('_SecItemCopyMatching',
    restored.object('NSDictionary', { kSecClass: 'inet', kSecAttrServer: 'api.example.com', kSecReturnData: true }), resOut)[0])), 0)
  assert.equal(dec.decode(resProp(restored.ptr(resOut))), 'inet-pass')

  // Delete all items matching service
  assert.equal(status('_SecItemDelete', dict({ kSecClass: 'genp', kSecAttrService: 'com.example.auth' })), 0)
  assert.equal(status('_SecItemDelete', dict({ kSecClass: 'genp', kSecAttrService: 'com.example.auth' })), -25300)

  // Verify SecRandomCopyBytes produces random bytes
  const randBuf = g.alloc(32)
  assert.equal(status('_SecRandomCopyBytes', 0, 32, randBuf), 0)
  const r1 = g.read(randBuf, 32)
  assert.ok(r1.some(b => b !== 0))
  assert.equal(status('_SecRandomCopyBytes', 0, 16, 0), -50)
})

// ============================================================================
// 2. CommonCrypto (SHA256, SHA512, SHA1, MD5, HMAC, PBKDF2)
// ============================================================================
test('CommonCrypto hashes, streaming contexts, HMAC and PBKDF2 match NIST/RFC test vectors', t => {
  const { guest: g, call } = fixture(t)
  const writeBytes = data => {
    const buf = typeof data === 'string' ? enc.encode(data) : data
    const ptr = g.alloc(Math.max(1, buf.length))
    if (buf.length) g.write(ptr, buf)
    return { ptr, len: buf.length }
  }

  // One-shot SHA256, SHA512, SHA1, MD5 on "abc" and ""
  const abc = writeBytes('abc')
  const vectors = [
    ['_CC_SHA256', 32, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['_CC_SHA512', 64, 'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f'],
    ['_CC_SHA1', 20, 'a9993e364706816aba3e25717850c26c9cd0d89d'],
    ['_CC_MD5', 16, '900150983cd24fb0d6963f7d28e17f72'],
  ]
  for (const [sym, len, expected] of vectors) {
    const out = g.alloc(len)
    const [ret] = call(sym, abc.ptr, abc.len, out)
    assert.equal(Number(ret), out)
    assert.equal(toHex(g.read(out, len)), expected, `${sym}("abc") mismatch`)
  }

  // Empty input with NULL data pointer
  const emptySha = g.alloc(32)
  call('_CC_SHA256', 0, 0, emptySha)
  assert.equal(toHex(g.read(emptySha, 32)), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')

  // Streaming Init / Update / Final across chunks (verifying Final(md, ctx) arg order)
  const msg = 'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'
  const part1 = writeBytes(msg.slice(0, 17))
  const part2 = writeBytes(msg.slice(17))
  const streamVectors = [
    ['SHA256', 32, '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'],
    ['SHA512', 64, '204a8fc6dda82f0a0ced7beb8e08a41657c16ef468b228a8279be331a703c33596fd15c13b1b07f9aa1d3bea57789ca031ad85c7a71dd70354ec631238ca3445'],
    ['SHA1', 20, '84983e441c3bd26ebaae4aa1f95129e5e54670f1'],
    ['MD5', 16, '8215ef0796a20bcaaae116d3876c664a'],
  ]
  for (const [alg, len, expected] of streamVectors) {
    const ctx = g.alloc(256), out = g.alloc(len)
    assert.equal(call(`_CC_${alg}_Init`, ctx)[0], 1n)
    assert.equal(call(`_CC_${alg}_Update`, ctx, part1.ptr, part1.len)[0], 1n)
    assert.equal(call(`_CC_${alg}_Update`, ctx, part2.ptr, part2.len)[0], 1n)
    assert.equal(call(`_CC_${alg}_Final`, out, ctx)[0], 1n)
    assert.equal(toHex(g.read(out, len)), expected, `streaming ${alg} mismatch`)
  }

  // CCHmac one-shot & streaming against RFC 4231 / RFC 2202 Test Case 2
  const key = writeBytes('Jefe')
  const data = writeBytes('what do ya want for nothing?')
  const hmacVectors = [
    [0, 20, 'effcdf6ae5eb2fa2d27416d5f184df9c259a7c79'], // kCCHmacAlgSHA1
    [2, 32, '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843'], // kCCHmacAlgSHA256
    [3, 48, 'af45d2e376484031617f78d2b58a6b1b9c7ef464f5a01b47e42ec3736322445e8e2240ca5e69e2c78b3239ecfab21649'], // kCCHmacAlgSHA384
    [4, 64, '164b7a7bfcf819e2e395fbe73b56e0a387bd64222e831fd610270cd7ea2505549758bf75c05a994a6d034f65f8f0e6fdcaeab1a34d4a6b4b636e070a38bce737'], // kCCHmacAlgSHA512
  ]
  for (const [alg, len, expected] of hmacVectors) {
    const out1 = g.alloc(len), out2 = g.alloc(len), ctx = g.alloc(384)
    call('_CCHmac', alg, key.ptr, key.len, data.ptr, data.len, out1)
    assert.equal(toHex(g.read(out1, len)), expected, `CCHmac alg=${alg} mismatch`)

    call('_CCHmacInit', ctx, alg, key.ptr, key.len)
    const d1 = writeBytes('what do ya want ')
    const d2 = writeBytes('for nothing?')
    call('_CCHmacUpdate', ctx, d1.ptr, d1.len)
    call('_CCHmacUpdate', ctx, d2.ptr, d2.len)
    call('_CCHmacFinal', ctx, out2)
    assert.equal(toHex(g.read(out2, len)), expected, `streaming CCHmac alg=${alg} mismatch`)
  }

  // CCKeyDerivationPBKDF (9th argument derivedKeyLen on stack at [SP])
  const pw = writeBytes('password')
  const salt = writeBytes('salt')
  const runPBKDF2 = (alg, prf, rounds, dkLen) => {
    const dk = g.alloc(Math.max(1, dkLen))
    const sp = g.x('SP') - 16
    g.put(sp, dkLen)
    const [res] = g.call(g.symbol('_CCKeyDerivationPBKDF'), {
      0: alg, 1: pw.ptr, 2: pw.len, 3: salt.ptr, 4: salt.len, 5: prf, 6: rounds, 7: dk, SP: sp,
    })
    return { status: Number(BigInt.asIntN(64, res)), hex: toHex(g.read(dk, dkLen)) }
  }
  assert.deepEqual(runPBKDF2(2, 1, 1, 20), {
    status: 0,
    hex: '0c60c80f961f0e71f3a9b524af6012062fe037a6',
  })
  assert.deepEqual(runPBKDF2(2, 3, 1, 32), {
    status: 0,
    hex: '120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b',
  })
  assert.deepEqual(runPBKDF2(2, 5, 1, 64), {
    status: 0,
    hex: '867f70cf1ade02cff3752599a3a53dc4af34c7a669815ae5d513554e1c8cf252c02d470a285a0501bad999bfe943c08f050235d7d68b1da55e63f73b60a57fce',
  })
  assert.equal(runPBKDF2(99, 3, 1, 32).status, -4300)
  assert.equal(runPBKDF2(2, 3, 0, 32).status, -4300)
})

// ============================================================================
// 3. NSURLSessionWebSocketTask & NSURLSessionWebSocketMessage + transport
// ============================================================================
test('NSURLSessionWebSocketTask supports send, receive, ping, close and URL validation', t => {
  // Validate transport.mjs helpers
  assert.equal(validateWebSocketURL('wss://echo.example.com/ws')?.href, 'wss://echo.example.com/ws')
  assert.equal(validateWebSocketURL('ws://localhost:8080/chat')?.href, 'ws://localhost:8080/chat')
  assert.equal(validateWebSocketURL('https://example.com'), null)
  assert.equal(validateWebSocketURL('wss://user:pass@example.com/ws'), null)
  assert.equal(validateWebSocketURL('not a url'), null)

  const opened = []
  class FakeSocket {
    constructor(url, protocols) {
      this.url = url
      this.protocols = protocols
      this.readyState = 0
      this.sent = []
      this.listeners = new Map()
      this.pings = 0
      this.closedWith = null
      opened.push(this)
    }
    addEventListener(type, fn) {
      const list = this.listeners.get(type) ?? []
      list.push(fn)
      this.listeners.set(type, list)
    }
    emit(type, ev = {}) {
      for (const fn of this.listeners.get(type) ?? []) fn(ev)
    }
    send(payload) { this.sent.push(payload) }
    ping(cb) { this.pings++; cb(null) }
    close(code, reason) { this.readyState = 3; this.closedWith = { code, reason } }
  }
  const connector = createWebSocket({ WebSocketImpl: FakeSocket })
  assert.throws(() => connector({ url: 'https://bad.example' }), /Unsupported WebSocket URL/)

  const { guest: g, prop, send, makeBlock, drainWork } = fixture(t, {
    webSocket: ({ url, protocols }) => connector({ url, protocols }),
  })
  const session = send(g.symbol('_OBJC_CLASS_$_NSURLSession'), 'sharedSession')

  // Reject non-ws URL cleanly on resume
  const badTask = send(session, 'webSocketTaskWithURL:', g.object('NSURL', 'https://example.com'))
  assert.equal(send(badTask, 'state'), 1) // Suspended
  const badRecv = makeBlock()
  send(badTask, 'receiveMessageWithCompletionHandler:', badRecv.block)
  send(badTask, 'resume')
  drainWork()
  assert.equal(send(badTask, 'state'), 3) // Completed
  assert.equal(badRecv.count(), 1)
  assert.equal(badRecv.arg1(), 0)
  assert.equal(prop(badRecv.arg2()).code, -1002)

  // Valid ws task via webSocketTaskWithURL:
  const task = send(session, 'webSocketTaskWithURL:', g.object('NSURL', 'wss://ws.example.com/live'))
  assert.equal(send(task, 'state'), 1)

  // Queue a send before open, plus a text & binary NSURLSessionWebSocketMessage check
  const msgCls = g.symbol('_OBJC_CLASS_$_NSURLSessionWebSocketMessage')
  const strMsg = send(send(msgCls, 'alloc'), 'initWithString:', g.object('NSString', 'hello ws'))
  assert.equal(send(strMsg, 'type'), 1)
  assert.equal(prop(send(strMsg, 'string')), 'hello ws')
  assert.equal(send(strMsg, 'data'), 0)

  const binMsg = send(send(msgCls, 'alloc'), 'initWithData:', g.object('NSData', Uint8Array.of(9, 8, 7)))
  assert.equal(send(binMsg, 'type'), 0)
  assert.deepEqual(prop(send(binMsg, 'data')), Uint8Array.of(9, 8, 7))
  assert.equal(send(binMsg, 'string'), 0)

  const sendCb1 = makeBlock(true) // stack block to verify block retention!
  send(task, 'sendMessage:completionHandler:', strMsg, sendCb1.block)
  send(task, 'resume')
  assert.equal(send(task, 'state'), 0) // Running
  assert.equal(opened.length, 1)
  const sock = opened[0]
  assert.equal(sock.url, 'wss://ws.example.com/live')

  // Open socket -> queued send flushes
  sock.readyState = 1
  sock.emit('open')
  drainWork()
  assert.deepEqual(sock.sent, ['hello ws'])
  assert.equal(sendCb1.count(), 1)
  assert.equal(sendCb1.arg1(), 0) // nil error

  // Send binary message while open
  const sendCb2 = makeBlock()
  send(task, 'sendMessage:completionHandler:', binMsg, sendCb2.block)
  drainWork()
  assert.deepEqual(sock.sent[1], Uint8Array.of(9, 8, 7))
  assert.equal(sendCb2.count(), 1)
  assert.equal(sendCb2.arg1(), 0)

  // Receive string message (handler registered before arrival)
  const recvCb1 = makeBlock()
  send(task, 'receiveMessageWithCompletionHandler:', recvCb1.block)
  sock.emit('message', { data: 'server-reply' })
  drainWork()
  assert.equal(recvCb1.count(), 1)
  assert.equal(send(recvCb1.arg1(), 'type'), 1)
  assert.equal(prop(send(recvCb1.arg1(), 'string')), 'server-reply')
  assert.equal(recvCb1.arg2(), 0)

  // Receive binary message (arrives before handler registered -> buffered FIFO)
  sock.emit('message', { data: Uint8Array.of(1, 2, 3, 4).buffer })
  const recvCb2 = makeBlock()
  send(task, 'receiveMessageWithCompletionHandler:', recvCb2.block)
  drainWork()
  assert.equal(recvCb2.count(), 1)
  assert.equal(send(recvCb2.arg1(), 'type'), 0)
  assert.deepEqual(prop(send(recvCb2.arg1(), 'data')), Uint8Array.of(1, 2, 3, 4))

  // Ping / pong
  const pingCb = makeBlock()
  send(task, 'sendPingWithPongReceiveHandler:', pingCb.block)
  drainWork()
  assert.equal(sock.pings, 1)
  assert.equal(pingCb.count(), 1)
  assert.equal(pingCb.arg1(), 0)

  // Cancel with close code & reason
  send(task, 'cancelWithCloseCode:reason:', 1000, g.object('NSData', enc.encode('bye')))
  assert.equal(send(task, 'state'), 3)
  assert.equal(send(task, 'closeCode'), 1000)
  assert.equal(dec.decode(prop(send(task, 'closeReason'))), 'bye')
  assert.deepEqual(sock.closedWith, { code: 1000, reason: 'bye' })

  // webSocketTaskWithRequest: + remote close fails pending receive
  const req = g.object('NSURLRequest', { url: g.object('NSURL', 'ws://example.com/req'), headers: {} })
  const reqTask = send(session, 'webSocketTaskWithRequest:', req)
  const remoteRecv = makeBlock()
  send(reqTask, 'receiveMessageWithCompletionHandler:', remoteRecv.block)
  send(reqTask, 'resume')
  assert.equal(opened.length, 2)
  assert.equal(opened[1].url, 'ws://example.com/req')
  opened[1].emit('close', { code: 1006, reason: 'dropped' })
  drainWork()
  assert.equal(send(reqTask, 'state'), 3)
  assert.equal(send(reqTask, 'closeCode'), 1006)
  assert.equal(dec.decode(prop(send(reqTask, 'closeReason'))), 'dropped')
  assert.equal(remoteRecv.count(), 1)
  assert.equal(remoteRecv.arg1(), 0)
  assert.equal(prop(remoteRecv.arg2()).code, -1005)
})

// ============================================================================
// 4. NSNotificationCenter & NSNotification
// ============================================================================
test('NSNotificationCenter delivers to block and selector observers, filters, and removes cleanly', t => {
  const { guest: g, prop, send, makeBlock, makeObserverTarget } = fixture(t)
  const centerCls = g.symbol('_OBJC_CLASS_$_NSNotificationCenter')
  const center = send(centerCls, 'defaultCenter')
  assert.equal(send(centerCls, 'defaultCenter'), center)

  const senderA = g.object('NSObject', { tag: 'A' })
  const senderB = g.object('NSObject', { tag: 'B' })
  const noteName = g.object('NSString', 'AppDidSync')
  const otherName = g.object('NSString', 'OtherEvent')
  const info = g.object('NSDictionary', { count: 7 })

  // Block observer filtered by name + senderA
  const blk = makeBlock(true)
  const token = send(center, 'addObserverForName:object:queue:usingBlock:', noteName, senderA, 0, blk.block)
  assert.ok(token)

  // Selector observer listening to all AppDidSync from any sender
  const selObs = makeObserverTarget('didReceiveSync:')
  send(center, 'addObserver:selector:name:object:', selObs.target, selObs.sel, noteName, 0)

  // Wildcard observer (name: nil, object: nil) receives all notifications
  const wildcard = makeBlock()
  const wildToken = send(center, 'addObserverForName:object:queue:usingBlock:', 0, 0, 0, wildcard.block)

  // Post matching notification with userInfo
  send(center, 'postNotificationName:object:userInfo:', noteName, senderA, info)
  assert.equal(blk.count(), 1)
  assert.equal(selObs.count(), 1)
  assert.equal(wildcard.count(), 1)
  const deliveredNote = blk.arg1()
  assert.equal(prop(send(deliveredNote, 'name')), 'AppDidSync')
  assert.equal(send(deliveredNote, 'object'), senderA)
  assert.equal(send(deliveredNote, 'userInfo'), info)
  assert.equal(selObs.lastArg(), deliveredNote)

  // Post from senderB: selector observer receives, block observer filtered out
  send(center, 'postNotificationName:object:', noteName, senderB)
  assert.equal(blk.count(), 1)
  assert.equal(selObs.count(), 2)
  assert.equal(wildcard.count(), 2)

  // Post different name: only wildcard receives
  send(center, 'postNotificationName:object:', otherName, senderA)
  assert.equal(blk.count(), 1)
  assert.equal(selObs.count(), 2)
  assert.equal(wildcard.count(), 3)

  // Remove block observer via token and selector observer via removeObserver:name:object:
  send(center, 'removeObserver:', token)
  send(center, 'removeObserver:', wildToken)
  send(center, 'removeObserver:name:object:', selObs.target, noteName, 0)
  send(center, 'postNotificationName:object:userInfo:', noteName, senderA, info)
  assert.equal(blk.count(), 1)
  assert.equal(selObs.count(), 2)
  assert.equal(wildcard.count(), 3)
})

// ============================================================================
// 5. NSTimer
// ============================================================================
test('NSTimer schedules deterministically via waiters/workQueue, repeats, fires and invalidates', t => {
  const { guest: g, send, sendD0Bits, sendDouble, makeBlock, makeObserverTarget, drainWork } = fixture(t)
  const timerCls = g.symbol('_OBJC_CLASS_$_NSTimer')

  // Repeating scheduled block timer
  const repBlk = makeBlock(true)
  const repTimer = sendDouble(timerCls, 'scheduledTimerWithTimeInterval:repeats:block:', 0.05, 1, repBlk.block)
  assert.equal(send(repTimer, 'isValid'), 1)
  const intervalDv = new DataView(new ArrayBuffer(8))
  intervalDv.setBigUint64(0, sendD0Bits(repTimer, 'timeInterval'), true)
  assert.equal(intervalDv.getFloat64(0, true), 0.05)
  assert.ok(send(repTimer, 'fireDate'))

  // Verify waiter scheduled with reason 'dispatch'
  const w1 = g.waiters.find(w => w.timer === repTimer)
  assert.ok(w1)
  assert.equal(w1.reason, 'dispatch')
  assert.equal(g.resume(w1), true)
  drainWork()
  assert.equal(repBlk.count(), 1)
  assert.equal(repBlk.arg1(), repTimer)
  assert.equal(send(repTimer, 'isValid'), 1)

  // Repeating timer rescheduled a fresh waiter
  const w2 = g.waiters.find(w => w.timer === repTimer)
  assert.ok(w2 && w2 !== w1)
  assert.equal(g.resume(w2), true)
  drainWork()
  assert.equal(repBlk.count(), 2)

  // Invalidate stops further firing and removes waiter
  send(repTimer, 'invalidate')
  assert.equal(send(repTimer, 'isValid'), 0)
  assert.equal(g.waiters.some(w => w.timer === repTimer), false)
  send(repTimer, 'fire')
  assert.equal(repBlk.count(), 2)

  // Non-repeating unscheduled timerWithTimeInterval:repeats:block: + manual fire
  const onceBlk = makeBlock()
  const onceTimer = sendDouble(timerCls, 'timerWithTimeInterval:repeats:block:', 1.5, 0, onceBlk.block)
  assert.equal(g.waiters.some(w => w.timer === onceTimer), false)
  assert.equal(send(onceTimer, 'isValid'), 1)
  send(onceTimer, 'fire')
  assert.equal(onceBlk.count(), 1)
  assert.equal(send(onceTimer, 'isValid'), 0)

  // Target/selector scheduled timer with userInfo
  const obs = makeObserverTarget('onTick:')
  const payload = g.object('NSString', 'tick-context')
  const selTimer = sendDouble(timerCls, 'scheduledTimerWithTimeInterval:target:selector:userInfo:repeats:',
    0.01, obs.target, obs.sel, payload, 0)
  const sw = g.waiters.find(w => w.timer === selTimer)
  assert.ok(sw)
  assert.equal(g.resume(sw), true)
  drainWork()
  assert.equal(obs.count(), 1)
  assert.equal(obs.lastArg(), selTimer)
  assert.equal(send(selTimer, 'userInfo'), payload)
  assert.equal(send(selTimer, 'isValid'), 0)
})

// ============================================================================
// 6. NSFileManager
// ============================================================================
test('NSFileManager supports directory listing, attributes, copy, move, temporaryDirectory and URLsForDirectory', t => {
  const { guest: g, prop, send } = fixture(t)
  const fm = send(g.symbol('_OBJC_CLASS_$_NSFileManager'), 'defaultManager')
  const s = v => g.object('NSString', v)
  const errSlot = g.alloc(8)

  // temporaryDirectory & URLsForDirectory:inDomains:
  assert.equal(prop(send(fm, 'temporaryDirectory')), 'file:///guest/tmp/')
  const docs = prop(send(fm, 'URLsForDirectory:inDomains:', 9, 1)).map(p => prop(p))
  assert.deepEqual(docs, ['file:///guest/Documents/'])
  const caches = prop(send(fm, 'URLsForDirectory:inDomains:', 13, 1)).map(p => prop(p))
  assert.deepEqual(caches, ['file:///guest/Library/Caches/'])

  // Create directory & files
  assert.equal(send(fm, 'createDirectoryAtPath:withIntermediateDirectories:attributes:error:', s('/guest/Documents/work'), 1, 0, errSlot), 1)
  assert.equal(send(fm, 'createFileAtPath:contents:attributes:', s('/guest/Documents/work/hello.txt'), g.object('NSData', enc.encode('hello!')), 0), 1)
  assert.equal(send(fm, 'createFileAtPath:contents:attributes:', s('/guest/Documents/work/.secret'), g.object('NSData', enc.encode('x')), 0), 1)

  // fileExistsAtPath:isDirectory:
  const isDir = g.alloc(8)
  assert.equal(send(fm, 'fileExistsAtPath:isDirectory:', s('/guest/Documents/work'), isDir), 1)
  assert.equal(g.byte(isDir), 1)
  assert.equal(send(fm, 'fileExistsAtPath:isDirectory:', s('/guest/Documents/work/hello.txt'), isDir), 1)
  assert.equal(g.byte(isDir), 0)

  // contentsOfDirectoryAtPath:error: returns filenames
  const names = prop(send(fm, 'contentsOfDirectoryAtPath:error:', s('/guest/Documents/work'), errSlot)).map(p => prop(p)).sort()
  assert.deepEqual(names, ['.secret', 'hello.txt'])

  // contentsOfDirectoryAtURL:includingPropertiesForKeys:options:error: skips hidden when bit 4 is set
  const urls = prop(send(fm, 'contentsOfDirectoryAtURL:includingPropertiesForKeys:options:error:',
    g.object('NSURL', 'file:///guest/Documents/work/'), 0, 4, errSlot)).map(p => prop(p))
  assert.deepEqual(urls, ['file:///guest/Documents/work/hello.txt'])

  // attributesOfItemAtPath:error: returns NSFileSize, NSFileType, NSFileModificationDate
  const attrsPtr = send(fm, 'attributesOfItemAtPath:error:', s('/guest/Documents/work/hello.txt'), errSlot)
  const attrs = prop(attrsPtr)
  assert.equal(attrs.NSFileSize, 6)
  assert.equal(attrs.NSFileType, 'NSFileTypeRegular')
  assert.ok(attrs.NSFileModificationDate instanceof Date)
  // Also works through Objective-C objectForKey: -> NSDate
  const modDateObj = send(attrsPtr, 'objectForKey:', s('NSFileModificationDate'))
  assert.equal(g.objName(modDateObj), 'NSDate')
  const dirAttrs = prop(send(fm, 'attributesOfItemAtPath:error:', s('/guest/Documents/work'), errSlot))
  assert.equal(dirAttrs.NSFileType, 'NSFileTypeDirectory')

  // copyItemAtPath:toPath:error:
  assert.equal(send(fm, 'copyItemAtPath:toPath:error:', s('/guest/Documents/work/hello.txt'), s('/guest/Documents/work/copy.txt'), errSlot), 1)
  assert.equal(dec.decode(prop(send(fm, 'contentsAtPath:', s('/guest/Documents/work/copy.txt')))), 'hello!')
  // Copying onto existing destination fails with error 516
  assert.equal(send(fm, 'copyItemAtPath:toPath:error:', s('/guest/Documents/work/hello.txt'), s('/guest/Documents/work/copy.txt'), errSlot), 0)
  assert.equal(prop(g.ptr(errSlot)).code, 516)

  // moveItemAtPath:toPath:error:
  assert.equal(send(fm, 'moveItemAtPath:toPath:error:', s('/guest/Documents/work/copy.txt'), s('/guest/Documents/work/moved.txt'), errSlot), 1)
  assert.equal(send(fm, 'fileExistsAtPath:', s('/guest/Documents/work/copy.txt')), 0)
  assert.equal(dec.decode(prop(send(fm, 'contentsAtPath:', s('/guest/Documents/work/moved.txt')))), 'hello!')

  // Directory copy & move preserve nested children
  assert.equal(send(fm, 'copyItemAtPath:toPath:error:', s('/guest/Documents/work'), s('/guest/Documents/work-copy'), errSlot), 1)
  assert.equal(dec.decode(prop(send(fm, 'contentsAtPath:', s('/guest/Documents/work-copy/moved.txt')))), 'hello!')
  assert.equal(send(fm, 'moveItemAtPath:toPath:error:', s('/guest/Documents/work-copy'), s('/guest/Documents/work-moved'), errSlot), 1)
  assert.equal(send(fm, 'fileExistsAtPath:', s('/guest/Documents/work-copy/moved.txt')), 0)
  assert.equal(dec.decode(prop(send(fm, 'contentsAtPath:', s('/guest/Documents/work-moved/moved.txt')))), 'hello!')

  // Missing path sets Cocoa error 260
  assert.equal(send(fm, 'attributesOfItemAtPath:error:', s('/guest/Documents/nope'), errSlot), 0)
  assert.equal(prop(g.ptr(errSlot)).code, 260)
})

// ============================================================================
// 7. OSLog / NSLog & AVAudioSession
// ============================================================================
test('OSLog, NSLog and AVAudioSession provide safe simulator behavior', t => {
  const events = []
  const { guest: g, prop, call, send, sendD0Bits } = fixture(t, { event: e => events.push(e) })

  // OSLog & NSLog
  const log = Number(call('_os_log_create', g.cstring('com.example.app'), g.cstring('network'))[0])
  assert.deepEqual(prop(log), { subsystem: 'com.example.app', category: 'network' })
  assert.equal(call('_os_log_type_enabled', log, 1)[0], 0n)
  call('_os_log_impl', 0, log, 1, g.cstring('connected'), 0, 0)
  call('_NSLog', g.object('NSString', 'boot complete'))
  // Safe with null pointers
  call('_os_log_impl', 0, 0, 16, 0, 0, 0)
  call('_NSLog', 0)
  assert.ok(events.some(e => e.kind === 'os.log' && e.subsystem === 'com.example.app' && e.category === 'network' && e.level === 'info' && e.message === 'connected'))
  assert.ok(events.some(e => e.kind === 'ns.log' && e.message === 'boot complete'))

  // AVAudioSession
  const audioCls = g.symbol('_OBJC_CLASS_$_AVAudioSession')
  const audio = send(audioCls, 'sharedInstance')
  assert.equal(send(audioCls, 'sharedInstance'), audio)
  assert.equal(send(audio, 'setCategory:error:', g.object('NSString', 'AVAudioSessionCategoryPlayback'), 0), 1)
  assert.equal(prop(send(audio, 'category')), 'AVAudioSessionCategoryPlayback')
  assert.equal(send(audio, 'setCategory:mode:options:error:',
    g.object('NSString', 'AVAudioSessionCategoryPlayAndRecord'),
    g.object('NSString', 'AVAudioSessionModeVideoChat'),
    4, 0), 1)
  assert.equal(prop(send(audio, 'category')), 'AVAudioSessionCategoryPlayAndRecord')
  assert.equal(prop(send(audio, 'mode')), 'AVAudioSessionModeVideoChat')
  assert.equal(send(audio, 'setActive:error:', 1, 0), 1)
  assert.equal(send(audio, 'setActive:withOptions:error:', 0, 1, 0), 1)
  assert.equal(send(audio, 'isOtherAudioPlaying'), 0)

  // outputVolume returns IEEE 754 float32 in S0 (low 32 bits of D0)
  const dv = new DataView(new ArrayBuffer(8))
  dv.setBigUint64(0, sendD0Bits(audio, 'outputVolume'), true)
  assert.equal(dv.getFloat32(0, true), 0.5)
})
