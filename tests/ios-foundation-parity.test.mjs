import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import jpeg from 'jpeg-js'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import {
  getEnvironment,
  nextCalendarDate,
  setClockMs,
  setEnvironment,
  setLocale,
  setLowPower,
  setTimeZone,
} from '../runtime/ios/calendar.mjs'
import { getMotion, setMotion } from '../runtime/ios/iosservices.mjs'
import { getHostPasteboardText, setHostPasteboardText } from '../runtime/ios/clipboard.mjs'
import {
  applyExifOrientation,
  decodeImage,
  decodePixels,
  imageFromData,
  imageThumbnail,
  parseJpegExifOrientation,
} from '../runtime/ios/image-codecs.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))
const encoder = new TextEncoder()
const decoder = new TextDecoder()

function makeGuest(t, options = {}, codeSetup) {
  const image = arm64Fixture(words => {
    words(0x200, 0xd65f03c0) // ret
    // Completion block helper at entry + 0x10: stores x1, x2, x3 and increments count at capture+24.
    words(0x210,
      0xf9401009, // ldr x9, [x0, #32]  (capture ptr)
      0xf9000121, // str x1, [x9, #0]
      0xf9000522, // str x2, [x9, #8]
      0xf9000923, // str x3, [x9, #16]
      0xf9400d2a, // ldr x10, [x9, #24]
      0x9100054a, // add x10, x10, #1
      0xf9000d2a, // str x10, [x9, #24]
      0xd65f03c0, // ret
    )
    if (codeSetup) codeSetup(words)
  })
  const guest = new Views(uc, image, { oil, ...options })
  t.after(() => guest.close())
  const cls = name => guest.symbol('_OBJC_CLASS_$_' + name)
  const str = s => guest.object('NSString', s)
  const sel = s => guest.cstring(s)
  const msg = guest.symbol('_objc_msgSend')
  const send = (obj, s, ...args) =>
    Number(guest.call(msg, { 0: obj, 1: sel(s), 2: args[0] ?? 0, 3: args[1] ?? 0, 4: args[2] ?? 0 })[0])
  const value = ref => guest.objects.get(ref)?.value

  function makeBlock() {
    const p = guest.alloc(40), desc = guest.alloc(16), out = guest.alloc(32)
    guest.put(desc, 0, 40)
    guest.put(p, guest.symbol('__NSConcreteStackBlock'), 0, guest.image.entry + 0x10, desc, out)
    return {
      p,
      arg1: () => guest.ptr(out),
      arg2: () => guest.ptr(out + 8),
      arg3: () => guest.ptr(out + 16),
      count: () => guest.ptr(out + 24),
      reuse: () => guest.put(p, 0, 0, 0, 0, 0),
    }
  }

  const callbacks = new Map(), delegates = new Set()
  const origCall = guest.call.bind(guest), origMethod = guest.method.bind(guest)
  guest.call = (address, regs) => {
    if (!callbacks.has(address)) return origCall(address, regs)
    callbacks.get(address)(regs)
    return [0n]
  }
  guest.method = (isa, selector, ...args) => delegates.has(isa)
    ? { imp: isa, sel: guest.cstring(selector) } : origMethod(isa, selector, ...args)

  function jsDelegate(selectors, fn) {
    const imp = guest.alloc(48)
    delegates.add(imp)
    callbacks.set(imp, r => fn(guest.string(r[1]), r[2], r[3], r[4]))
    const klass = guest.object('JSDelegateClass', {})
    const ro = guest.alloc(40)
    const list = guest.alloc(8 + 24 * selectors.length)
    guest.put(klass + 32, ro)
    guest.put(ro + 32, list)
    guest.put(list, 24n | (BigInt(selectors.length) << 32n))
    selectors.forEach((s, i) => guest.put(list + 8 + 24 * i, guest.cstring(s), 0, imp))
    const obj = guest.object('JSDelegate', {}, klass)
    return obj
  }

  function jsBlock(fn) {
    const ptr = guest.alloc(32), imp = guest.alloc(8)
    guest.put(ptr, guest.symbol('__NSConcreteGlobalBlock'), 0, imp, 0)
    callbacks.set(imp, r => fn(r[1], r[2], r[3]))
    return ptr
  }

  function drain() {
    let steps = 0
    while (guest.workQueue.length) {
      assert.ok(++steps < 128)
      guest.workQueue.shift()()
    }
  }

  return { guest, cls, str, sel, send, value, makeBlock, jsDelegate, jsBlock, drain }
}

// ---------------------------------------------------------------------------
// 1. URLSession Parity: dataTaskWithURL:, uploadTask, downloadTask,
//    HTTPAdditionalHeaders, and Swift async streaming bytes(for:) / AsyncBytes
// ---------------------------------------------------------------------------

test('URLSession dataTaskWithURL: and dataTaskWithURL:completionHandler: wrap NSURL and deliver responses', t => {
  const seen = []
  const { guest, cls, str, send, value, makeBlock, jsDelegate } = makeGuest(t, {
    request: req => {
      seen.push({ url: req.url.href, method: req.method })
      return { status: 200, headers: { 'content-type': 'text/plain' }, url: req.url.href, body: encoder.encode('hello-url') }
    },
  })
  const session = send(cls('NSURLSession'), 'sharedSession')
  const url = send(cls('NSURL'), 'URLWithString:', str('https://api.example.invalid/ping'))

  // Completion handler variant
  const done = makeBlock()
  const task1 = send(session, 'dataTaskWithURL:completionHandler:', url, done.p)
  done.reuse()
  assert.equal(guest.objName(task1), 'NSURLSessionDataTask')
  assert.equal(send(send(task1, 'originalRequest'), 'URL'), url)
  send(task1, 'resume')
  guest.advance()
  assert.equal(done.count(), 1)
  assert.equal(decoder.decode(value(done.arg1())), 'hello-url')
  assert.equal(send(done.arg2(), 'statusCode'), 200)
  assert.equal(done.arg3(), 0)

  // Delegate variant
  const events = []
  const delegate = jsDelegate(
    ['URLSession:dataTask:didReceiveData:', 'URLSession:task:didCompleteWithError:'],
    (selector, _sess, _task, arg) => {
      events.push([selector, arg ? value(arg) : null])
    },
  )
  const task2 = send(session, 'dataTaskWithURL:', url)
  send(task2, 'setDelegate:', delegate)
  send(task2, 'resume')
  guest.advance()
  assert.equal(events.length, 2)
  assert.equal(events[0][0], 'URLSession:dataTask:didReceiveData:')
  assert.equal(decoder.decode(events[0][1]), 'hello-url')
  assert.equal(events[1][0], 'URLSession:task:didCompleteWithError:')
  assert.equal(events[1][1], null)
  assert.deepEqual(seen, [
    { url: 'https://api.example.invalid/ping', method: 'GET' },
    { url: 'https://api.example.invalid/ping', method: 'GET' },
  ])
})

test('URLSession uploadTaskWithRequest:fromData: sends request body without mutating original request', t => {
  const captured = []
  const { guest, cls, str, send, value, makeBlock, jsDelegate } = makeGuest(t, {
    request: req => {
      captured.push({
        url: req.url.href,
        method: req.method,
        headers: { ...(req.headers || {}) },
        body: req.body ? decoder.decode(req.body) : '',
      })
      return { status: 201, headers: { 'x-created': 'yes' }, url: req.url.href, body: encoder.encode('{"ok":true}') }
    },
  })
  const session = send(cls('NSURLSession'), 'sharedSession')
  const url = send(cls('NSURL'), 'URLWithString:', str('https://api.example.invalid/upload'))
  const req = send(cls('NSMutableURLRequest'), 'requestWithURL:', url)
  send(req, 'setHTTPMethod:', str('PUT'))
  send(req, 'setValue:forHTTPHeaderField:', str('application/json'), str('Content-Type'))
  const payload = guest.object('NSData', encoder.encode('{"name":"sim"}'))

  // Completion handler variant
  const done = makeBlock()
  const task = send(session, 'uploadTaskWithRequest:fromData:completionHandler:', req, payload, done.p)
  done.reuse()
  assert.equal(guest.objName(task), 'NSURLSessionUploadTask')
  assert.equal(send(req, 'HTTPBody'), 0) // original request untouched
  send(task, 'resume')
  guest.advance()
  assert.equal(done.count(), 1)
  assert.equal(decoder.decode(value(done.arg1())), '{"ok":true}')
  assert.equal(send(done.arg2(), 'statusCode'), 201)
  assert.equal(done.arg3(), 0)

  // Delegate variant
  const events = []
  const task2 = send(session, 'uploadTaskWithRequest:fromData:', req, guest.object('NSData', encoder.encode('second')))
  send(task2, 'setDelegate:', jsDelegate(
    ['URLSession:dataTask:didReceiveData:', 'URLSession:task:didCompleteWithError:'],
    (s, _sess, _t, arg) => events.push([s, arg ? value(arg) : null]),
  ))
  send(task2, 'resume')
  guest.advance()
  assert.equal(events[0][0], 'URLSession:dataTask:didReceiveData:')
  assert.equal(decoder.decode(events[0][1]), '{"ok":true}')
  assert.equal(events[1][0], 'URLSession:task:didCompleteWithError:')
  assert.deepEqual(captured, [
    { url: 'https://api.example.invalid/upload', method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"name":"sim"}' },
    { url: 'https://api.example.invalid/upload', method: 'PUT', headers: { 'content-type': 'application/json' }, body: 'second' },
  ])
})

test('URLSession downloadTaskWithRequest: writes response bytes to guest VFS temp file for completion and delegate', t => {
  const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6])
  const { guest, cls, str, send, value, makeBlock, jsDelegate } = makeGuest(t, {
    request: req => ({ status: 200, headers: { 'content-type': 'application/octet-stream' }, url: req.url.href, body: bytes }),
  })
  const session = send(cls('NSURLSession'), 'sharedSession')
  const url = send(cls('NSURL'), 'URLWithString:', str('https://cdn.example.invalid/file.bin'))
  const req = send(cls('NSURLRequest'), 'requestWithURL:', url)

  // Completion handler variant
  const done = makeBlock()
  const task1 = send(session, 'downloadTaskWithRequest:completionHandler:', req, done.p)
  done.reuse()
  assert.equal(guest.objName(task1), 'NSURLSessionDownloadTask')
  send(task1, 'resume')
  guest.advance()
  assert.equal(done.count(), 1)
  const locUrl1 = done.arg1()
  assert.equal(guest.objName(locUrl1), 'NSURL')
  const path1 = value(locUrl1)
  assert.match(path1, /^file:\/\/\/guest\/tmp\/CFNetworkDownload_\d+\.tmp$/)
  assert.equal(send(done.arg2(), 'statusCode'), 200)
  assert.equal(done.arg3(), 0)
  const fm = send(cls('NSFileManager'), 'defaultManager')
  const readBack1 = send(fm, 'contentsAtPath:', str(path1))
  assert.deepEqual(value(readBack1), bytes)

  // Delegate variant
  const events = []
  const task2 = send(session, 'downloadTaskWithRequest:', req)
  send(task2, 'setDelegate:', jsDelegate(
    ['URLSession:downloadTask:didFinishDownloadingToURL:', 'URLSession:task:didCompleteWithError:'],
    (s, _sess, _t, arg) => events.push([s, arg ? value(arg) : null]),
  ))
  send(task2, 'resume')
  guest.advance()
  assert.equal(events.length, 2)
  assert.equal(events[0][0], 'URLSession:downloadTask:didFinishDownloadingToURL:')
  assert.match(events[0][1], /^file:\/\/\/guest\/tmp\/CFNetworkDownload_\d+\.tmp$/)
  assert.notEqual(events[0][1], path1)
  assert.deepEqual(value(send(fm, 'contentsAtPath:', str(events[0][1]))), bytes)
  assert.equal(events[1][0], 'URLSession:task:didCompleteWithError:')
  assert.equal(events[1][1], null)
})

test('URLSessionConfiguration HTTPAdditionalHeaders merges defaults without overwriting explicit request headers', t => {
  const captured = []
  const { guest, cls, str, send, value, makeBlock } = makeGuest(t, {
    request: req => {
      captured.push({ ...req.headers })
      return { status: 200, headers: {}, url: req.url.href, body: encoder.encode('ok') }
    },
  })
  const config = send(cls('NSURLSessionConfiguration'), 'defaultSessionConfiguration')
  send(config, 'setHTTPAdditionalHeaders:', guest.object('NSDictionary', {
    Authorization: 'Bearer session-default',
    'X-App-Client': 'web-sim',
    Accept: 'application/json',
  }))
  const readConfigHeaders = value(send(config, 'HTTPAdditionalHeaders'))
  assert.equal(readConfigHeaders['X-App-Client'], 'web-sim')

  const session = send(cls('NSURLSession'), 'sessionWithConfiguration:', config)
  assert.equal(send(session, 'configuration'), config)
  const url = send(cls('NSURL'), 'URLWithString:', str('https://api.example.invalid/items'))
  const req = send(cls('NSMutableURLRequest'), 'requestWithURL:', url)
  send(req, 'setValue:forHTTPHeaderField:', str('Bearer request-override'), str('Authorization'))
  send(req, 'setValue:forHTTPHeaderField:', str('42'), str('X-Trace'))

  const done = makeBlock()
  const task = send(session, 'dataTaskWithRequest:completionHandler:', req, done.p)
  send(task, 'resume')
  guest.advance()
  assert.equal(done.count(), 1)
  assert.deepEqual(captured[0], {
    authorization: 'Bearer request-override',
    'x-app-client': 'web-sim',
    accept: 'application/json',
    'x-trace': '42',
  })

  // A plain dataTaskWithURL: inherits all HTTPAdditionalHeaders cleanly.
  const done2 = makeBlock()
  const task2 = send(session, 'dataTaskWithURL:completionHandler:', url, done2.p)
  send(task2, 'resume')
  guest.advance()
  assert.equal(done2.count(), 1)
  assert.deepEqual(captured[1], {
    authorization: 'Bearer session-default',
    'x-app-client': 'web-sim',
    accept: 'application/json',
  })
})

test('URLSession.bytes(for:) streams bytes and SSE lines incrementally over pending transport', t => {
  const bytesFor = '_$sSo12NSURLSessionC10FoundationE5bytes3for8delegateAbCE10AsyncBytesV_So13NSURLResponseCtAC10URLRequestV_So0A12TaskDelegate_pSgtYaKF'
  const makeIter = '_$sSo12NSURLSessionC10FoundationE10AsyncBytesV04makeC8IteratorAE0F0VyF'
  const nextByte = '_$sSo12NSURLSessionC10FoundationE10AsyncBytesV8IteratorV4nexts5UInt8VSgyYaKF'
  const bytesLines = '_$sSo12NSURLSessionC10FoundationE10AsyncBytesV5linesAC17AsyncLineSequenceVyAEGvg'
  const makeLineIter = '_$s10Foundation17AsyncLineSequenceV04makeB8IteratorAC0E0Vyx_GyF'
  const nextLine = '_$s10Foundation17AsyncLineSequenceV8IteratorV4nextSSSgyYaKF'

  let transportReq
  const { guest, cls, str, send, value } = makeGuest(t, {
    request: req => {
      transportReq = req
      return { pending: 501 }
    },
  })
  const config = send(cls('NSURLSessionConfiguration'), 'defaultSessionConfiguration')
  send(config, 'setHTTPAdditionalHeaders:', guest.object('NSDictionary', { Accept: 'text/event-stream' }))
  const session = send(cls('NSURLSession'), 'sessionWithConfiguration:', config)
  const url = send(cls('NSURL'), 'URLWithString:', str('https://stream.example.invalid/sse'))
  const reqObj = send(cls('NSURLRequest'), 'requestWithURL:', url)
  const reqSlot = guest.alloc(8)
  guest.put(reqSlot, reqObj)

  // Helper to invoke a Swift async import inside a real task frame and capture resume registers.
  function startAsync(symbol, regs) {
    const frame = guest.alloc(64)
    const resumePC = guest.image.entry // ret
    guest.put(frame + 8, resumePC)
    const task = { address: resumePC, status: 'running' }
    let immediate = null
    guest.executeTask(task, () => {
      guest.reg(0, regs[0] ?? 0)
      guest.reg(1, regs[1] ?? 0)
      guest.reg(20, regs[20] ?? 0)
      guest.reg(21, 0)
      guest.reg(22, frame)
      guest.continuation = 0
      guest.dispatch(symbol)
      if (task.status !== 'waiting') {
        immediate = { x0: guest.reg(0), x1: guest.reg(1), x20: guest.reg(20) }
      }
    })
    return { task, frame, immediate }
  }

  // Intercept guest.call on resumePC so we can record resumed async return registers cleanly.
  const resumed = []
  const baseCall = guest.call.bind(guest)
  guest.call = (address, regs) => {
    if (address === guest.image.entry && regs && 22 in regs) {
      resumed.push({ x0: regs[0], x1: regs[1], x20: regs[20] })
      return [0n]
    }
    return baseCall(address, regs)
  }

  // 1. Start bytes(for:) — suspends waiting for response headers.
  const open = startAsync(bytesFor, { 0: reqSlot, 1: 0, 20: session })
  assert.equal(open.immediate, null)
  assert.equal(open.task.status, 'waiting')
  assert.equal(transportReq.stream, true)
  assert.equal(transportReq.headers.accept, 'text/event-stream')
  const netWaiter = guest.waiters.find(w => w.reason === 'network' && w.request === 501)
  assert.ok(netWaiter)

  // 2. First partial chunk arrives with HTTP 200 + initial bytes — bytes(for:) unblocks BEFORE stream ends!
  netWaiter.complete({
    partial: true,
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
    url: 'https://stream.example.invalid/sse',
    body: encoder.encode('AB'),
  })
  assert.equal(resumed.length, 1)
  const asyncBytes = Number(resumed[0].x0)
  const response = Number(resumed[0].x1)
  assert.equal(guest.objName(asyncBytes), 'NSURLSessionAsyncBytes')
  assert.equal(send(response, 'statusCode'), 200)
  assert.equal(send(asyncBytes, 'isComplete'), 0)

  // 3. Make AsyncBytes iterator and read first two buffered bytes synchronously.
  guest.reg(20, asyncBytes)
  guest.dispatch(makeIter)
  const iter = guest.x(0)
  const iterSlot = guest.alloc(8)
  guest.put(iterSlot, iter)

  const b1 = startAsync(nextByte, { 20: iterSlot })
  assert.equal(Number(b1.immediate.x0), 65) // 'A'
  const b2 = startAsync(nextByte, { 20: iterSlot })
  assert.equal(Number(b2.immediate.x0), 66) // 'B'

  // 4. Third next() suspends because chunk 1 is drained and stream is still open!
  const b3 = startAsync(nextByte, { 20: iterSlot })
  assert.equal(b3.immediate, null)
  assert.equal(b3.task.status, 'waiting')

  // 5. Deliver second partial chunk — b3 wakes immediately with 'C'!
  netWaiter.complete({ partial: true, body: encoder.encode('C\ndata: hello\r\ndata: wor') })
  assert.equal(resumed.length, 2)
  assert.equal(Number(resumed[1].x0), 67) // 'C'

  // 6. Switch to AsyncBytes.lines (SSE line iteration) on the remaining live stream!
  guest.reg(20, asyncBytes)
  guest.dispatch(bytesLines)
  const linesObj = guest.x(0)
  guest.reg(20, linesObj)
  guest.dispatch(makeLineIter)
  const lineIter = guest.x(0)
  const lineSlot = guest.alloc(8)
  guest.put(lineSlot, lineIter)

  // First newline immediately yields "" (from '\n' after 'C'), second yields "data: hello"
  const l0 = startAsync(nextLine, { 20: lineSlot })
  assert.equal(guest.swiftString(l0.immediate.x0, l0.immediate.x1), '')
  const l1 = startAsync(nextLine, { 20: lineSlot })
  assert.equal(guest.swiftString(l1.immediate.x0, l1.immediate.x1), 'data: hello')

  // Next line "data: wor" is incomplete — suspends until chunk 3 arrives!
  const l2 = startAsync(nextLine, { 20: lineSlot })
  assert.equal(l2.immediate, null)
  assert.equal(l2.task.status, 'waiting')

  netWaiter.complete({ partial: true, body: encoder.encode('ld\ndata: tail') })
  assert.equal(resumed.length, 3)
  assert.equal(guest.swiftString(resumed[2].x0, resumed[2].x1), 'data: world')

  // Next line "data: tail" has no trailing newline yet — suspends until EOF!
  const l3 = startAsync(nextLine, { 20: lineSlot })
  assert.equal(l3.immediate, null)
  netWaiter.complete({ status: 200 })
  assert.equal(resumed.length, 4)
  assert.equal(guest.swiftString(resumed[3].x0, resumed[3].x1), 'data: tail')
  assert.equal(send(asyncBytes, 'isComplete'), 1)

  // After EOF, nextLine returns nil (0n, 0n) and nextByte returns 256 (None).
  const l4 = startAsync(nextLine, { 20: lineSlot })
  assert.equal(l4.immediate.x0, 0n)
  assert.equal(l4.immediate.x1, 0n)
  const bEnd = startAsync(nextByte, { 20: iterSlot })
  assert.equal(Number(bEnd.immediate.x0), 256)
})

test('URLSession.bytes(for:) supports chunked reading and cancellation aborts transport', t => {
  const bytesFor = '_$sSo12NSURLSessionC10FoundationE5bytes3for8delegateAbCE10AsyncBytesV_So13NSURLResponseCtAC10URLRequestV_So0A12TaskDelegate_pSgtYaKF'
  const signals = []
  let mode = 'sync'
  const { guest, cls, str, send, value } = makeGuest(t, {
    request: req => {
      signals.push(req.signal)
      if (mode === 'pending') return { pending: 777 }
      return { status: 200, headers: {}, url: req.url.href, body: encoder.encode('chunk-sync') }
    },
  })
  const session = send(cls('NSURLSession'), 'sharedSession')
  const url = send(cls('NSURL'), 'URLWithString:', str('https://stream.example.invalid/sync'))
  const reqSlot = guest.alloc(8)
  guest.put(reqSlot, send(cls('NSURLRequest'), 'requestWithURL:', url))
  const frame = guest.alloc(64)
  guest.put(frame + 8, guest.image.entry)
  guest.reg(0, reqSlot); guest.reg(1, 0); guest.reg(20, session); guest.reg(22, frame)
  guest.dispatch(bytesFor)
  const bytesObj = guest.x(0)
  assert.equal(guest.objName(bytesObj), 'NSURLSessionAsyncBytes')
  assert.equal(decoder.decode(value(send(bytesObj, 'nextChunk'))), 'chunk-sync')
  assert.equal(send(bytesObj, 'nextChunk'), 0)
  assert.equal(signals[0].aborted, false)

  // Now open a pending stream, receive headers, and cancel -> aborts AbortController signal
  mode = 'pending'
  const resumed = []
  const baseCall = guest.call.bind(guest)
  guest.call = (address, regs) => {
    if (address === guest.image.entry && regs && 22 in regs) {
      resumed.push({ x0: regs[0], x1: regs[1], x20: regs[20] })
      return [0n]
    }
    return baseCall(address, regs)
  }
  const frame2 = guest.alloc(64)
  guest.put(frame2 + 8, guest.image.entry)
  guest.executeTask({ address: guest.image.entry, status: 'running' }, () => {
    guest.reg(0, reqSlot); guest.reg(1, 0); guest.reg(20, session); guest.reg(21, 0); guest.reg(22, frame2)
    guest.dispatch(bytesFor)
  })
  const netWaiter = guest.waiters.find(w => w.reason === 'network' && w.request === 777)
  netWaiter.complete({ partial: true, status: 200, headers: {}, url: 'https://stream.example.invalid/sync' })
  const liveBytes = Number(resumed[0].x0)
  assert.equal(signals[1].aborted, false)
  assert.equal(send(liveBytes, 'isComplete'), 0)
  send(liveBytes, 'cancel')
  assert.equal(signals[1].aborted, true)
  assert.equal(send(liveBytes, 'isComplete'), 1)
})

// ---------------------------------------------------------------------------
// 2. Local Notifications Completeness (UNTimeIntervalNotificationTrigger &
//    partial/repeating UNCalendarNotificationTrigger)
// ---------------------------------------------------------------------------

test('UNTimeIntervalNotificationTrigger supports one-shot and repeating triggers with validation', t => {
  let now = Date.parse('2032-06-01T12:00:00Z')
  const posts = []
  const { guest, cls, str, send, value, makeBlock } = makeGuest(t, {
    permissions: { notifications: 'granted' },
    clockMs: () => now,
    post: (notice, ack) => { posts.push({ notice, ack }); return true },
  })
  const center = send(cls('UNUserNotificationCenter'), 'currentNotificationCenter')
  const content = send(cls('UNMutableNotificationContent'), 'new')
  send(content, 'setTitle:', str('Timer'))
  send(content, 'setBody:', str('Ping'))

  // Invalid: interval <= 0
  guest.double(0, -5)
  const neg = send(cls('UNTimeIntervalNotificationTrigger'), 'triggerWithTimeInterval:repeats:', 0)
  assert.equal(send(neg, 'nextTriggerDate'), 0)

  // Invalid: repeats with interval < 60
  guest.double(0, 59.9)
  const shortRep = send(cls('UNTimeIntervalNotificationTrigger'), 'triggerWithTimeInterval:repeats:', 1)
  assert.equal(send(shortRep, 'repeats'), 1)
  assert.equal(send(shortRep, 'nextTriggerDate'), 0)

  // Valid one-shot (15s)
  guest.double(0, 15)
  const once = send(cls('UNTimeIntervalNotificationTrigger'), 'triggerWithTimeInterval:repeats:', 0)
  assert.equal(send(once, 'repeats'), 0)
  send(once, 'timeInterval')
  assert.equal(guest.double(0), 15)
  const expectedOnce = now + 15000
  assert.equal(value(send(once, 'nextTriggerDate')), expectedOnce / 1000 - 978307200)

  const reqOnce = send(cls('UNNotificationRequest'), 'requestWithIdentifier:content:trigger:', str('once-1'), content, once)
  const cb1 = makeBlock()
  send(center, 'addNotificationRequest:withCompletionHandler:', reqOnce, cb1.p)
  guest.advance()
  assert.equal(cb1.count(), 1)
  assert.equal(cb1.arg1(), 0)

  const wOnce = guest.waiters.find(w => w.notificationRequest === reqOnce)
  assert.equal(wOnce.when, expectedOnce)
  now = expectedOnce
  assert.equal(guest.resume(wOnce), true)
  assert.equal(posts.length, 1)
  assert.equal(posts[0].notice.identifier, 'once-1')
  assert.equal(guest.scheduledNotices.size, 0)
  assert.equal(send(once, 'nextTriggerDate'), 0)

  // Valid repeating (60s)
  guest.double(0, 60)
  const rep = send(cls('UNTimeIntervalNotificationTrigger'), 'triggerWithTimeInterval:repeats:', 1)
  assert.equal(send(rep, 'repeats'), 1)
  const reqRep = send(cls('UNNotificationRequest'), 'requestWithIdentifier:content:trigger:', str('rep-1'), content, rep)
  const cb2 = makeBlock()
  send(center, 'addNotificationRequest:withCompletionHandler:', reqRep, cb2.p)
  guest.advance()
  assert.equal(cb2.count(), 1)
  assert.equal(cb2.arg1(), 0)

  const w1 = guest.waiters.find(w => w.notificationRequest === reqRep)
  assert.equal(w1.when, now + 60000)
  now += 60000
  assert.equal(guest.resume(w1), true)
  assert.equal(posts.length, 2)
  assert.equal(posts[1].notice.identifier, 'rep-1')
  // Automatically rescheduled!
  assert.equal(guest.scheduledNotices.size, 1)
  const w2 = guest.waiters.find(w => w.notificationRequest === reqRep)
  assert.ok(w2 && w2 !== w1)
  assert.equal(w2.when, now + 60000)
  assert.equal(value(send(rep, 'nextTriggerDate')), (now + 60000) / 1000 - 978307200)

  // Fires a second time and reschedules again
  now += 60000
  assert.equal(guest.resume(w2), true)
  assert.equal(posts.length, 3)
  assert.equal(guest.scheduledNotices.size, 1)

  // Removing cancels future repeats
  send(center, 'removePendingNotificationRequestsWithIdentifiers:', guest.object('NSArray', ['rep-1']))
  assert.equal(guest.scheduledNotices.size, 0)
})

test('UNCalendarNotificationTrigger handles partial and repeating DateComponents including daily, weekly, monthly, leap day and DST', t => {
  // Direct unit checks on nextCalendarDate
  // Daily at 09:00 across America/Los_Angeles spring-forward DST (2032-03-14 02:00 -> 03:00 PDT)
  const beforeDst = Date.parse('2032-03-13T17:00:00Z') // 09:00 PST
  const afterDst = nextCalendarDate({ hour: 9, minute: 0 }, 'America/Los_Angeles', beforeDst)
  assert.equal(afterDst, Date.parse('2032-03-14T16:00:00Z')) // 09:00 PDT (23h later!)

  // Weekly Monday (weekday: 2) at 08:30 UTC
  // 2032-03-01 is Monday.
  assert.equal(
    nextCalendarDate({ weekday: 2, hour: 8, minute: 30 }, 'UTC', Date.parse('2032-03-01T08:00:00Z')),
    Date.parse('2032-03-01T08:30:00Z'),
  )
  assert.equal(
    nextCalendarDate({ weekday: 2, hour: 8, minute: 30 }, 'UTC', Date.parse('2032-03-01T08:30:00Z')),
    Date.parse('2032-03-08T08:30:00Z'),
  )

  // Monthly 1st at 10:00 UTC
  assert.equal(
    nextCalendarDate({ day: 1, hour: 10 }, 'UTC', Date.parse('2032-03-01T10:00:00Z')),
    Date.parse('2032-04-01T10:00:00Z'),
  )

  // Leap day skips non-leap years
  assert.equal(
    nextCalendarDate({ month: 2, day: 29, hour: 12 }, 'UTC', Date.parse('2033-01-01T00:00:00Z')),
    Date.parse('2036-02-29T12:00:00Z'),
  )

  // End-to-end repeating weekly UNCalendarNotificationTrigger in guest
  let now = Date.parse('2032-03-01T08:00:00Z')
  const posts = []
  const { guest, cls, str, send, value, makeBlock } = makeGuest(t, {
    permissions: { notifications: 'granted' },
    timeZone: 'UTC',
    clockMs: () => now,
    post: notice => { posts.push(notice); return true },
  })
  const center = send(cls('UNUserNotificationCenter'), 'currentNotificationCenter')
  const content = send(cls('UNMutableNotificationContent'), 'new')
  send(content, 'setTitle:', str('Standup'))
  const trigger = send(
    cls('UNCalendarNotificationTrigger'),
    'triggerWithDateMatchingComponents:repeats:',
    guest.object('NSDateComponents', { weekday: 2, hour: 8, minute: 30 }),
    1,
  )
  assert.equal(send(trigger, 'repeats'), 1)
  const firstDue = Date.parse('2032-03-01T08:30:00Z')
  assert.equal(value(send(trigger, 'nextTriggerDate')), firstDue / 1000 - 978307200)

  const req = send(cls('UNNotificationRequest'), 'requestWithIdentifier:content:trigger:', str('weekly-standup'), content, trigger)
  const cb = makeBlock()
  send(center, 'addNotificationRequest:withCompletionHandler:', req, cb.p)
  guest.advance()
  assert.equal(cb.count(), 1)
  assert.equal(cb.arg1(), 0)

  const w1 = guest.waiters.find(w => w.notificationRequest === req)
  assert.equal(w1.when, firstDue)
  now = firstDue
  assert.equal(guest.resume(w1), true)
  assert.equal(posts.length, 1)

  const secondDue = Date.parse('2032-03-08T08:30:00Z')
  const w2 = guest.waiters.find(w => w.notificationRequest === req)
  assert.ok(w2)
  assert.equal(w2.when, secondDue)
  assert.equal(value(send(trigger, 'nextTriggerDate')), secondDue / 1000 - 978307200)

  now = secondDue
  assert.equal(guest.resume(w2), true)
  assert.equal(posts.length, 2)
  assert.equal(guest.waiters.find(w => w.notificationRequest === req).when, Date.parse('2032-03-15T08:30:00Z'))
})

// ---------------------------------------------------------------------------
// 3A. Live CMMotionManager sensor injection & callback delivery
// ---------------------------------------------------------------------------

test('CMMotionManager accepts live setMotion updates and delivers active accelerometer and deviceMotion callbacks', t => {
  const { guest, cls, send, value, jsBlock, drain } = makeGuest(t)
  const manager = send(cls('CMMotionManager'), 'new')

  const accelSamples = []
  const motionSamples = []
  const accelHandler = jsBlock((sample, err) => {
    assert.equal(err, 0)
    const v = value(sample)
    accelSamples.push([v.x, v.y, v.z])
  })
  const deviceMotionHandler = jsBlock((sample, err) => {
    assert.equal(err, 0)
    const v = value(sample)
    motionSamples.push({
      g: [v.gravity.x, v.gravity.y, v.gravity.z],
      r: [v.rotationRate.x, v.rotationRate.y, v.rotationRate.z],
      att: [v.attitude.roll, v.attitude.pitch, v.attitude.yaw],
    })
  })

  send(manager, 'startAccelerometerUpdatesToQueue:withHandler:', 0, accelHandler)
  send(manager, 'startDeviceMotionUpdatesToQueue:withHandler:', 0, deviceMotionHandler)
  drain()
  // Initial default sample delivered once each
  assert.deepEqual(accelSamples, [[0, -1, 0]])
  assert.deepEqual(motionSamples, [{ g: [0, -1, 0], r: [0, 0, 0], att: [0, 0, 0] }])

  // Inject live motion update #1
  const state1 = setMotion(guest, { ax: 0.25, ay: -0.75, az: 0.5, gx: 0.1, gy: -0.2, gz: 0.3, roll: 0.4, pitch: 0.5, yaw: 0.6 })
  assert.deepEqual(state1.acceleration, { x: 0.25, y: -0.75, z: 0.5 })
  assert.deepEqual(getMotion(guest).attitude, { roll: 0.4, pitch: 0.5, yaw: 0.6 })

  // Polling immediately reflects updated readings even before draining queued callbacks
  const polledAccel = value(send(manager, 'accelerometerData'))
  assert.deepEqual([polledAccel.x, polledAccel.y, polledAccel.z], [0.25, -0.75, 0.5])
  const polledMotion = value(send(manager, 'deviceMotion'))
  assert.deepEqual([polledMotion.attitude.roll, polledMotion.attitude.pitch, polledMotion.attitude.yaw], [0.4, 0.5, 0.6])

  // Inject live motion update #2 (partial update — preserves unspecified axes)
  setMotion(guest, { ax: -0.5, roll: 1.25 })
  drain()

  assert.deepEqual(accelSamples, [
    [0, -1, 0],
    [0.25, -0.75, 0.5],
    [-0.5, -0.75, 0.5],
  ])
  assert.deepEqual(motionSamples, [
    { g: [0, -1, 0], r: [0, 0, 0], att: [0, 0, 0] },
    { g: [0.25, -0.75, 0.5], r: [0.1, -0.2, 0.3], att: [0.4, 0.5, 0.6] },
    { g: [-0.5, -0.75, 0.5], r: [0.1, -0.2, 0.3], att: [1.25, 0.5, 0.6] },
  ])

  // Stopping accelerometer stops its callbacks while deviceMotion keeps receiving updates
  send(manager, 'stopAccelerometerUpdates')
  setMotion(guest, { ax: 1, ay: 0, az: 0, yaw: 2.0 })
  drain()
  assert.equal(accelSamples.length, 3)
  assert.equal(motionSamples.length, 4)
  assert.deepEqual(motionSamples[3].att, [1.25, 0.5, 2.0])
})

// ---------------------------------------------------------------------------
// 3B. Environment Host Overrides (locale, timeZone, clockMs, lowPower) &
//     Clipboard Host Sync
// ---------------------------------------------------------------------------

test('host environment overrides dynamically update ProcessInfo.isLowPowerModeEnabled, Locale, TimeZone and Date.now', t => {
  const { guest, cls, send, value } = makeGuest(t, { locale: 'en-US', timeZone: 'UTC' })
  const proc = send(cls('NSProcessInfo'), 'processInfo')

  assert.equal(send(proc, 'isLowPowerModeEnabled'), 0)
  assert.equal(value(send(send(cls('NSLocale'), 'currentLocale'), 'localeIdentifier')), 'en-US')
  assert.equal(value(send(send(cls('NSTimeZone'), 'localTimeZone'), 'name')), 'UTC')

  const fixedMs = Date.parse('2035-07-04T15:30:00Z')
  setEnvironment(guest, { locale: 'ja-JP', timeZone: 'Asia/Tokyo', clockMs: fixedMs, lowPower: true })
  assert.equal(send(proc, 'isLowPowerModeEnabled'), 1)
  assert.equal(value(send(send(cls('NSLocale'), 'currentLocale'), 'localeIdentifier')), 'ja-JP')
  assert.equal(value(send(send(cls('NSTimeZone'), 'localTimeZone'), 'name')), 'Asia/Tokyo')

  // NSDate.date reflects clockMs override
  const nsDate = send(cls('NSDate'), 'date')
  assert.equal(value(nsDate), fixedMs / 1000 - 978307200)

  // Swift Date.now, Locale.current, TimeZone.current reflect live overrides
  const dateSlot = guest.alloc(8)
  guest.reg(8, dateSlot)
  guest.dispatch('_$s10Foundation4DateV3nowACvgZ')
  assert.equal(guest.view(dateSlot, 8).getFloat64(0, true), fixedMs / 1000 - 978307200)

  const locSlot = guest.alloc(8)
  guest.reg(8, locSlot)
  guest.dispatch('_$s10Foundation6LocaleV7currentACvgZ')
  assert.equal(value(guest.ptr(locSlot)), 'ja-JP')

  const tzSlot = guest.alloc(8)
  guest.reg(8, tzSlot)
  guest.dispatch('_$s10Foundation8TimeZoneV7currentACvgZ')
  assert.equal(value(guest.ptr(tzSlot)), 'Asia/Tokyo')

  // Individual setters and clearing clockMs
  setLocale(guest, 'fr-FR')
  setTimeZone(guest, 'America/New_York')
  setLowPower(guest, false)
  setClockMs(guest, () => fixedMs + 5000)
  assert.equal(send(proc, 'isLowPowerModeEnabled'), 0)
  assert.equal(value(send(send(cls('NSLocale'), 'currentLocale'), 'localeIdentifier')), 'fr-FR')
  assert.equal(value(send(send(cls('NSTimeZone'), 'localTimeZone'), 'name')), 'America/New_York')
  assert.equal(value(send(cls('NSDate'), 'date')), (fixedMs + 5000) / 1000 - 978307200)

  const env = getEnvironment(guest)
  assert.equal(env.locale, 'fr-FR')
  assert.equal(env.timeZone, 'America/New_York')
  assert.equal(env.lowPower, false)
  assert.equal(env.nowMs, fixedMs + 5000)

  setClockMs(guest, null)
  assert.ok(Math.abs(getEnvironment(guest).nowMs - Date.now()) < 5000)
})

test('clipboard host helpers stay synchronized with UIPasteboard.generalPasteboard in both directions', t => {
  const { guest, cls, str, send, value } = makeGuest(t)
  const pb = send(cls('UIPasteboard'), 'generalPasteboard')

  assert.equal(getHostPasteboardText(guest), '')
  assert.equal(guest.getHostPasteboardText(), '')
  assert.equal(send(pb, 'hasStrings'), 0)

  // Host -> Guest
  setHostPasteboardText(guest, 'From host clipboard')
  assert.equal(getHostPasteboardText(guest), 'From host clipboard')
  assert.equal(value(send(pb, 'string')), 'From host clipboard')
  assert.equal(send(pb, 'hasStrings'), 1)
  assert.equal(send(pb, 'changeCount'), 1)

  // Guest -> Host
  send(pb, 'setString:', str('Copied inside iOS app'))
  assert.equal(getHostPasteboardText(guest), 'Copied inside iOS app')
  assert.equal(guest.getHostPasteboardText(), 'Copied inside iOS app')
  assert.equal(send(pb, 'changeCount'), 2)

  // Instance method clear -> Guest sees empty pasteboard
  guest.setHostPasteboardText('')
  assert.equal(send(pb, 'string'), 0)
  assert.equal(send(pb, 'hasStrings'), 0)
  assert.equal(send(pb, 'changeCount'), 3)
})

// ---------------------------------------------------------------------------
// 3C. JPEG EXIF Orientation (1–8) Parsing & Pixel Transform
// ---------------------------------------------------------------------------

function buildExifSegment(orientation, littleEndian = true) {
  // APP1 header (4) + "Exif\0\0" (6) + TIFF header (8) + IFD0 count (2) + 1 entry (12) + next IFD (4) = 36 bytes
  const seg = new Uint8Array(36)
  const view = new DataView(seg.buffer)
  seg[0] = 0xff
  seg[1] = 0xe1
  view.setUint16(2, 34, false) // length includes the 2 length bytes
  // "Exif\0\0"
  seg.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 4)
  const tiff = 10
  // Byte order
  seg[tiff] = littleEndian ? 0x49 : 0x4d
  seg[tiff + 1] = littleEndian ? 0x49 : 0x4d
  view.setUint16(tiff + 2, 0x002a, littleEndian)
  view.setUint32(tiff + 4, 8, littleEndian) // IFD0 offset from tiffStart
  const ifd = tiff + 8
  view.setUint16(ifd, 1, littleEndian) // 1 entry
  const entry = ifd + 2
  view.setUint16(entry, 0x0112, littleEndian) // Orientation tag
  view.setUint16(entry + 2, 3, littleEndian) // SHORT
  view.setUint32(entry + 4, 1, littleEndian) // count = 1
  view.setUint16(entry + 8, orientation, littleEndian)
  view.setUint32(entry + 12, 0, littleEndian) // next IFD = 0
  return seg
}

function makeQuadrantJpeg(orientation, littleEndian = true) {
  // 16x8 image (4 distinct 8x4 quadrants, JPEG-friendly crisp colors):
  //   TL (0..7, 0..3)  = Red   (255, 0, 0)
  //   TR (8..15, 0..3) = Green (0, 255, 0)
  //   BL (0..7, 4..7)  = Blue  (0, 0, 255)
  //   BR (8..15, 4..7) = White (255, 255, 255)
  const w = 16, h = 8
  const rgba = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4
      const right = x >= 8, bottom = y >= 4
      if (!right && !bottom) rgba.set([255, 0, 0, 255], idx)
      else if (right && !bottom) rgba.set([0, 255, 0, 255], idx)
      else if (!right && bottom) rgba.set([0, 0, 255, 255], idx)
      else rgba.set([255, 255, 255, 255], idx)
    }
  }
  const encoded = jpeg.encode({ width: w, height: h, data: rgba }, 100).data
  const exif = buildExifSegment(orientation, littleEndian)
  // Insert APP1 right after SOI (FF D8)
  const out = new Uint8Array(2 + exif.length + encoded.length - 2)
  out.set(encoded.subarray(0, 2), 0)
  out.set(exif, 2)
  out.set(encoded.subarray(2), 2 + exif.length)
  return out
}

function classifyColor(data, width, x, y) {
  const idx = (y * width + x) * 4
  const r = data[idx], g = data[idx + 1], b = data[idx + 2]
  if (r > 180 && g > 180 && b > 180) return 'W'
  if (r > 180 && g < 80 && b < 80) return 'R'
  if (g > 180 && r < 80 && b < 80) return 'G'
  if (b > 180 && r < 80 && g < 80) return 'B'
  return `?(${r},${g},${b})`
}

test('JPEG EXIF orientations 1-8 parse (II & MM) and decode to exact upright dimensions and pixel positions', () => {
  // Expected [TL, TR, BL, BR] quadrant colors after transforming raw [R, G / B, W] (16x8):
  //   1 (normal):         16x8 -> TL=R, TR=G, BL=B, BR=W
  //   2 (flip H):         16x8 -> TL=G, TR=R, BL=W, BR=B
  //   3 (rotate 180):     16x8 -> TL=W, TR=B, BL=G, BR=R
  //   4 (flip V):         16x8 -> TL=B, TR=W, BL=R, BR=G
  //   5 (transpose):       8x16 -> TL=R, TR=B, BL=G, BR=W
  //   6 (rotate 90 CW):    8x16 -> TL=B, TR=R, BL=W, BR=G
  //   7 (transverse):      8x16 -> TL=W, TR=G, BL=B, BR=R
  //   8 (rotate 270 CW):   8x16 -> TL=G, TR=W, BL=R, BR=B
  const expected = {
    1: { w: 16, h: 8, corners: ['R', 'G', 'B', 'W'] },
    2: { w: 16, h: 8, corners: ['G', 'R', 'W', 'B'] },
    3: { w: 16, h: 8, corners: ['W', 'B', 'G', 'R'] },
    4: { w: 16, h: 8, corners: ['B', 'W', 'R', 'G'] },
    5: { w: 8, h: 16, corners: ['R', 'B', 'G', 'W'] },
    6: { w: 8, h: 16, corners: ['B', 'R', 'W', 'G'] },
    7: { w: 8, h: 16, corners: ['W', 'G', 'B', 'R'] },
    8: { w: 8, h: 16, corners: ['G', 'W', 'R', 'B'] },
  }

  for (const littleEndian of [true, false]) {
    for (let orientation = 1; orientation <= 8; orientation++) {
      const bytes = makeQuadrantJpeg(orientation, littleEndian)
      assert.equal(parseJpegExifOrientation(bytes), orientation, `parse orientation ${orientation} (LE=${littleEndian})`)

      const img = imageFromData(bytes)
      assert.ok(img, `imageFromData failed for orientation ${orientation}`)
      const exp = expected[orientation]
      assert.equal(img.width, exp.w, `width for orientation ${orientation}`)
      assert.equal(img.height, exp.h, `height for orientation ${orientation}`)

      const decoded = decodeImage(img)
      assert.ok(decoded, `decodeImage failed for orientation ${orientation}`)
      assert.equal(decoded.width, exp.w)
      assert.equal(decoded.height, exp.h)

      // Sample center of each of the 4 quadrants
      const qx0 = Math.floor(exp.w / 4), qx1 = Math.floor(3 * exp.w / 4)
      const qy0 = Math.floor(exp.h / 4), qy1 = Math.floor(3 * exp.h / 4)
      const actualCorners = [
        classifyColor(decoded.data, decoded.width, qx0, qy0),
        classifyColor(decoded.data, decoded.width, qx1, qy0),
        classifyColor(decoded.data, decoded.width, qx0, qy1),
        classifyColor(decoded.data, decoded.width, qx1, qy1),
      ]
      assert.deepEqual(actualCorners, exp.corners, `corners for orientation ${orientation} (LE=${littleEndian})`)

      // Verify decodePixels and imageThumbnail also preserve oriented dimensions
      const px = decodePixels(img)
      assert.equal(px.width, exp.w)
      assert.equal(px.height, exp.h)
      const thumb = imageThumbnail(img, 16, true)
      assert.equal(thumb.width, exp.w)
      assert.equal(thumb.height, exp.h)
    }
  }

  // Exact pixel-level bijection check on a 3x2 grid for applyExifOrientation
  const src3x2 = new Uint8Array(3 * 2 * 4)
  for (let i = 0; i < 6; i++) src3x2.set([i + 1, i + 10, i + 20, 255], i * 4)
  const rot90 = applyExifOrientation({ width: 3, height: 2, channels: 4, data: src3x2 }, 6)
  assert.equal(rot90.width, 2)
  assert.equal(rot90.height, 3)
  // Raw rows: [1,2,3], [4,5,6] -> Rotated 90 CW rows: [4,1], [5,2], [6,3]
  const reds = Array.from({ length: 6 }, (_, i) => rot90.data[i * 4])
  assert.deepEqual(reds, [4, 1, 5, 2, 6, 3])
})
