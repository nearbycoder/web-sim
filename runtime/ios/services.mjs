import { Codable } from './codable.mjs'

const wsEncoder = new TextEncoder(), wsDecoder = new TextDecoder()
const WS_RUNNING = 0, WS_SUSPENDED = 1, WS_CANCELLING = 2, WS_COMPLETE = 3

export function retainGuestBlock(g, block) {
  if (!block) return 0
  const stackIsa = g.symbol('__NSConcreteStackBlock')
  if (g.ptr(block) === stackIsa) {
    const desc = g.ptr(block + 24)
    const length = g.ptr(desc + 8)
    if (length < 32 || length > 65536) throw new Error('Invalid Swift block size')
    const copy = g.alloc(length)
    g.copy(copy, block, length)
    return copy
  }
  return block
}

export function invokeGuestBlock(g, block, ...args) {
  if (!block) return 0n
  const imp = g.ptr(block + 16)
  if (!imp) return 0n
  const regs = { 0: block, 21: 0 }
  for (let i = 0; i < args.length; i++) regs[i + 1] = args[i]
  return g.call(imp, regs)[0]
}

function validateWSURL(raw) {
  const s = raw instanceof URL ? raw.href : String(raw ?? '')
  if (!URL.canParse(s)) return null
  const u = new URL(s)
  if (u.protocol !== 'ws:' && u.protocol !== 'wss:') return null
  if (u.username || u.password) return null
  return u
}

function wsError(g, code = -1009) {
  return g.object('NSError', { domain: 'NSURLErrorDomain', code })
}

function attachSocketListener(socket, event, handler) {
  if (typeof socket.addEventListener === 'function') {
    socket.addEventListener(event, handler)
  } else {
    const prop = 'on' + event
    const prev = socket[prop]
    socket[prop] = ev => {
      prev?.call(socket, ev)
      handler(ev)
    }
  }
}

function createWSTask(g, sessionObj, urlString, originalRequest, headers, protocols) {
  const task = {
    session: sessionObj,
    url: urlString,
    originalRequest,
    headers: headers || Object.create(null),
    protocols: protocols || [],
    state: WS_SUSPENDED,
    closeCode: 0,
    closeReason: null,
    error: 0,
    maximumMessageSize: 1048576,
    socket: null,
    incomingQueue: [],
    pendingReceives: [],
    pendingSends: [],
    pendingPings: [],
    closed: false,
  }
  const obj = g.object('NSURLSessionWebSocketTask', task)
  task.obj = obj
  return obj
}

function failWSPending(g, task, code) {
  const errCode = code ?? -1005
  if (!task.error) task.error = wsError(g, errCode)
  const errObj = task.error
  while (task.pendingReceives.length) {
    const block = task.pendingReceives.shift()
    if (block) g.workQueue.push(() => invokeGuestBlock(g, block, 0, errObj))
  }
  while (task.pendingSends.length) {
    const { block } = task.pendingSends.shift()
    if (block) g.workQueue.push(() => invokeGuestBlock(g, block, errObj))
  }
  while (task.pendingPings.length) {
    const block = task.pendingPings.shift()
    if (block) g.workQueue.push(() => invokeGuestBlock(g, block, errObj))
  }
}

function notifyWSDelegate(g, task, selector, ...args) {
  const sessionVal = g.objects.get(task.session)?.value
  const delegate = g.objects.get(task.obj)?.delegate || sessionVal?.delegate || 0
  if (!delegate) return
  let method
  try { method = g.method(g.ptr(delegate), selector) } catch { method = undefined }
  if (!method?.imp) return
  const regs = { 0: delegate, 1: method.sel, 2: task.session, 3: task.obj, 21: 0 }
  for (let i = 0; i < args.length; i++) regs[4 + i] = args[i]
  g.call(method.imp, regs)
}

function flushWSSendsAndPings(g, task) {
  if (!task.socket || task.state !== WS_RUNNING) return
  while (task.pendingSends.length && task.state === WS_RUNNING) {
    const { payload, block } = task.pendingSends.shift()
    try {
      task.socket.send(payload)
      if (block) g.workQueue.push(() => invokeGuestBlock(g, block, 0))
    } catch {
      const err = wsError(g, -1005)
      if (block) g.workQueue.push(() => invokeGuestBlock(g, block, err))
    }
  }
  while (task.pendingPings.length && task.state === WS_RUNNING) {
    const block = task.pendingPings.shift()
    sendWSPingNow(g, task, block)
  }
}

function sendWSPingNow(g, task, block) {
  if (typeof task.socket.ping === 'function') {
    let settled = false
    const done = err => {
      if (settled) return
      settled = true
      if (!block) return
      const errObj = err ? wsError(g, typeof err?.code === 'number' ? err.code : -1005) : 0
      g.workQueue.push(() => invokeGuestBlock(g, block, errObj))
    }
    try {
      const res = task.socket.ping(done)
      if (res && typeof res.then === 'function') res.then(() => done(null), done)
    } catch (err) {
      done(err)
    }
  } else if (block) {
    g.workQueue.push(() => invokeGuestBlock(g, block, 0))
  }
}

function enqueueIncomingWSMessage(g, task, msg) {
  if (task.state >= WS_CANCELLING) return
  if (task.pendingReceives.length > 0) {
    const block = task.pendingReceives.shift()
    g.workQueue.push(() => {
      const msgObj = g.object('NSURLSessionWebSocketMessage', msg)
      invokeGuestBlock(g, block, msgObj, 0)
    })
  } else {
    task.incomingQueue.push(msg)
  }
}

function startWSTask(g, task) {
  if (task.state !== WS_SUSPENDED) return
  task.state = WS_RUNNING
  g._webSockets ??= new Set()
  g._webSockets.add(task)
  const target = validateWSURL(task.url)
  if (!target) {
    task.state = WS_COMPLETE
    g._webSockets.delete(task)
    failWSPending(g, task, -1002)
    return
  }
  let socket
  try {
    if (typeof g.options.webSocket === 'function') {
      socket = g.options.webSocket({ url: target.href, headers: task.headers, protocols: task.protocols })
    } else if (typeof globalThis.WebSocket === 'function') {
      socket = task.protocols.length
        ? new globalThis.WebSocket(target.href, task.protocols)
        : new globalThis.WebSocket(target.href)
      try { if ('binaryType' in socket) socket.binaryType = 'arraybuffer' } catch {}
    } else {
      throw Object.assign(new Error('WebSocket unavailable'), { code: -1009 })
    }
  } catch (err) {
    task.state = WS_COMPLETE
    g._webSockets.delete(task)
    failWSPending(g, task, typeof err?.code === 'number' ? err.code : -1009)
    return
  }
  task.socket = socket
  g.info('network.websocket', { protocol: target.protocol })
  attachSocketListener(socket, 'open', () => {
    if (task.state !== WS_RUNNING) return
    const proto = typeof socket.protocol === 'string' && socket.protocol ? g.object('NSString', socket.protocol) : 0
    g.workQueue.push(() => notifyWSDelegate(g, task, 'URLSession:webSocketTask:didOpenWithProtocol:', proto))
    flushWSSendsAndPings(g, task)
  })
  attachSocketListener(socket, 'message', event => {
    if (task.state !== WS_RUNNING) return
    const raw = event?.data ?? event
    if (typeof raw === 'string') {
      enqueueIncomingWSMessage(g, task, { type: 1, string: raw, data: null })
    } else if (raw instanceof Uint8Array) {
      enqueueIncomingWSMessage(g, task, { type: 0, string: null, data: raw.slice() })
    } else if (raw instanceof ArrayBuffer) {
      enqueueIncomingWSMessage(g, task, { type: 0, string: null, data: new Uint8Array(raw).slice() })
    } else if (ArrayBuffer.isView(raw)) {
      enqueueIncomingWSMessage(g, task, { type: 0, string: null, data: new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength).slice() })
    } else if (typeof Blob !== 'undefined' && raw instanceof Blob) {
      raw.arrayBuffer().then(buf => {
        if (task.state === WS_RUNNING) {
          enqueueIncomingWSMessage(g, task, { type: 0, string: null, data: new Uint8Array(buf) })
        }
      }, () => {})
    }
  })
  attachSocketListener(socket, 'error', () => {
    if (task.state === WS_COMPLETE) return
    if (!task.error) task.error = wsError(g, -1009)
    if (socket.readyState >= 2) {
      task.state = WS_COMPLETE
      g._webSockets?.delete(task)
      failWSPending(g, task, -1009)
    }
  })
  attachSocketListener(socket, 'close', event => {
    if (task.closed) return
    task.closed = true
    const code = Number(event?.code) || task.closeCode || 1000
    task.closeCode = code
    if (typeof event?.reason === 'string' && event.reason.length > 0 && !task.closeReason) {
      task.closeReason = wsEncoder.encode(event.reason)
    }
    const wasCancelling = task.state === WS_CANCELLING
    task.state = WS_COMPLETE
    g._webSockets?.delete(task)
    failWSPending(g, task, wasCancelling ? -999 : -1005)
    const reasonObj = task.closeReason ? g.object('NSData', task.closeReason.slice()) : 0
    g.workQueue.push(() => notifyWSDelegate(g, task, 'URLSession:webSocketTask:didCloseWithCode:reason:', code, reasonObj))
  })
  if (socket.readyState === 1) flushWSSendsAndPings(g, task)
}

function cancelWSTask(g, task, code, reasonBytes) {
  if (task.state === WS_COMPLETE) return
  task.state = WS_CANCELLING
  task.closeCode = Number(code) || 1000
  task.closeReason = reasonBytes instanceof Uint8Array ? reasonBytes.slice() : null
  const reasonStr = task.closeReason ? wsDecoder.decode(task.closeReason) : ''
  try { task.socket?.close?.(task.closeCode, reasonStr) } catch {}
  task.closed = true
  task.state = WS_COMPLETE
  g._webSockets?.delete(task)
  failWSPending(g, task, -999)
}

export function closeWebSockets(g) {
  if (!g._webSockets) return
  for (const task of [...g._webSockets]) {
    try { task.socket?.close?.(1001, 'closed') } catch {}
    task.state = WS_COMPLETE
    task.closed = true
  }
  g._webSockets.clear()
}

export function webSocketMessage(g, obj, name, selector) {
  if (name === 'NSURLSession') {
    if (selector === 'webSocketTaskWithURL:' || selector === 'webSocketTaskWithURL:protocols:') {
      const urlPtr = g.x(2)
      const urlVal = g.objects.get(urlPtr)?.value
      const urlStr = typeof urlVal === 'string' ? urlVal : ''
      const protocolsRaw = selector === 'webSocketTaskWithURL:protocols:' ? g.objects.get(g.x(3))?.value : null
      const protocols = Array.isArray(protocolsRaw)
        ? protocolsRaw.map(p => typeof p === 'number' ? g.objects.get(p)?.value : p).filter(p => typeof p === 'string')
        : []
      const reqObj = g.object('NSURLRequest', { url: urlPtr, headers: Object.create(null) })
      g.ret(createWSTask(g, obj, urlStr, reqObj, Object.create(null), protocols))
      return true
    }
    if (selector === 'webSocketTaskWithRequest:') {
      const reqPtr = g.x(2)
      const reqVal = g.objects.get(reqPtr)?.value
      const urlPtr = reqVal?.url || 0
      const urlVal = urlPtr ? g.objects.get(urlPtr)?.value : (typeof reqVal === 'string' ? reqVal : '')
      const urlStr = typeof urlVal === 'string' ? urlVal : ''
      g.ret(createWSTask(g, obj, urlStr, reqPtr, reqVal?.headers || Object.create(null), []))
      return true
    }
    if (selector === 'invalidateAndCancel') {
      if (g._webSockets) {
        for (const task of [...g._webSockets]) {
          if (task.session === obj) cancelWSTask(g, task, 1001, null)
        }
      }
      return false
    }
    return false
  }
  if (name === 'NSURLSessionWebSocketMessage') {
    if (selector === 'initWithString:') {
      const val = g.objects.get(g.x(2))?.value
      const str = typeof val === 'string' ? val : ''
      g.objects.get(obj).value = { type: 1, string: str, data: null }
      g.ret(obj)
      return true
    }
    if (selector === 'initWithData:') {
      const val = g.objects.get(g.x(2))?.value
      const bytes = val instanceof Uint8Array ? val.slice() : new Uint8Array(0)
      g.objects.get(obj).value = { type: 0, string: null, data: bytes }
      g.ret(obj)
      return true
    }
    const msg = g.objects.get(obj)?.value
    if (selector === 'type') { g.ret(msg?.type ?? 0); return true }
    if (selector === 'string') {
      g.ret(msg?.type === 1 && typeof msg.string === 'string' ? g.object('NSString', msg.string) : 0)
      return true
    }
    if (selector === 'data') {
      g.ret(msg?.type === 0 && msg.data instanceof Uint8Array ? g.object('NSData', msg.data.slice()) : 0)
      return true
    }
    return false
  }
  if (name === 'NSURLSessionWebSocketTask') {
    const task = g.objects.get(obj)?.value
    if (!task) return false
    switch (selector) {
      case 'resume':
        startWSTask(g, task)
        return true
      case 'sendMessage:completionHandler:': {
        const msgVal = g.objects.get(g.x(2))?.value
        const block = retainGuestBlock(g, g.x(3))
        if (!msgVal || (msgVal.type !== 0 && msgVal.type !== 1)) {
          if (block) {
            const err = wsError(g, -1000)
            g.workQueue.push(() => invokeGuestBlock(g, block, err))
          }
          return true
        }
        const payload = msgVal.type === 1 ? msgVal.string : msgVal.data.slice()
        if (task.state >= WS_CANCELLING) {
          if (block) {
            const err = task.error || wsError(g, -999)
            g.workQueue.push(() => invokeGuestBlock(g, block, err))
          }
        } else if (task.socket && task.socket.readyState === 1 && task.state === WS_RUNNING) {
          try {
            task.socket.send(payload)
            if (block) g.workQueue.push(() => invokeGuestBlock(g, block, 0))
          } catch {
            const err = wsError(g, -1005)
            if (block) g.workQueue.push(() => invokeGuestBlock(g, block, err))
          }
        } else {
          task.pendingSends.push({ payload, block })
        }
        return true
      }
      case 'receiveMessageWithCompletionHandler:': {
        const block = retainGuestBlock(g, g.x(2))
        if (task.incomingQueue.length > 0) {
          const msg = task.incomingQueue.shift()
          if (block) {
            g.workQueue.push(() => {
              const msgObj = g.object('NSURLSessionWebSocketMessage', msg)
              invokeGuestBlock(g, block, msgObj, 0)
            })
          }
        } else if (task.state >= WS_CANCELLING) {
          if (block) {
            const err = task.error || wsError(g, -999)
            g.workQueue.push(() => invokeGuestBlock(g, block, 0, err))
          }
        } else {
          task.pendingReceives.push(block)
        }
        return true
      }
      case 'sendPingWithPongReceiveHandler:': {
        const block = retainGuestBlock(g, g.x(2))
        if (task.state >= WS_CANCELLING) {
          if (block) {
            const err = task.error || wsError(g, -999)
            g.workQueue.push(() => invokeGuestBlock(g, block, err))
          }
        } else if (task.socket && task.socket.readyState === 1 && task.state === WS_RUNNING) {
          sendWSPingNow(g, task, block)
        } else {
          task.pendingPings.push(block)
        }
        return true
      }
      case 'cancelWithCloseCode:reason:': {
        const code = g.x(2)
        const reasonVal = g.x(3) ? g.objects.get(g.x(3))?.value : null
        cancelWSTask(g, task, code, reasonVal instanceof Uint8Array ? reasonVal : null)
        return true
      }
      case 'cancel':
        cancelWSTask(g, task, 1001, null)
        return true
      case 'closeCode':
        g.ret(task.closeCode || 0)
        return true
      case 'closeReason':
        g.ret(task.closeReason ? g.object('NSData', task.closeReason.slice()) : 0)
        return true
      case 'state':
        g.ret(task.state)
        return true
      case 'error':
        g.ret(task.error || 0)
        return true
      case 'maximumMessageSize':
        g.ret(task.maximumMessageSize)
        return true
      case 'setMaximumMessageSize:':
        task.maximumMessageSize = Number(g.x(2)) || 1048576
        return true
      case 'originalRequest':
      case 'currentRequest':
        g.ret(task.originalRequest || 0)
        return true
      case 'taskIdentifier':
        g.ret(obj)
        return true
    }
  }
  return false
}

// Keep host references in the same maps the guest arena traces. No JS
// callback is made until the guest work queue reaches its scheduled turn.
export function serviceHost(g,pin,get) {
  const defer=(entry,...args)=>g.workQueue.push(()=>g.foundation.run(entry,...args))
  return {
    parse_url:(i,relative)=>{
      const input=get(i),base=relative?'https://local.invalid/':undefined
      return URL.canParse(input,base)?pin(new URL(input,base)):0
    },
    encode_piece:i=>pin(encodeURIComponent(get(i))),
    decode_piece:i=>{try{return pin(decodeURIComponent(get(i)))}catch{return 0}},
    null_record:()=>pin(Object.create(null)),
    random_bytes:(start,n)=>crypto.getRandomValues(g.foundation.bytes.subarray(start,start+n)),
    data_pair:i=>pin(g.dataPair(get(i))),
    request_url:i=>pin(new URL(get(i))),
    request_controller:()=>pin(new AbortController()),
    transport_request:i=>pin(g.options.request?.(get(i))),
    request_completion:(task,i)=>{
      const value=get(i)
      return pin(reply=>g.foundation.run('deliver_reply',task,value,reply))
    },
    active_tasks:()=>pin([...g.activeDataTasks]),
    task_active:(task,active)=>active?g.activeDataTasks.add(task):g.activeDataTasks.delete(task),
    abort_transport:i=>get(i).controller?.abort(),
    queue_start:(task,i)=>defer('start_task',task,get(i)),
    queue_flush:i=>defer('flush_protocol',get(i)),
    queue_finish:(task,i,reply)=>defer('finish_reply',task,get(i),get(reply)),
    call_protocol:(request,session,streaming)=>pin(g.protocolResponse(get(request),session,streaming)),
    begin_loading:(protocol,cls,streaming)=>{
      g.info('network.protocol',{handler:g.objName(cls)})
      const prior=g.bufferingProtocol
      g.bufferingProtocol=!streaming
      try {g.foundation.start_loading(protocol,cls)}
      finally {g.bufferingProtocol=prior}
    },
    invoke_work:i=>{if(typeof get(i)!=='function')return false;get(i)();return true},
    enter_block:(pc,block)=>g.call(pc,{0:block,21:0}),
  }
}

// The guest sees URLSession, never a fetch handle or access to host cookies.
export class Services extends Codable {
  responseArgs(reply) {return this.foundation.value('response_args',reply)}
  method(cls,selector) {return this.foundation.value('method_record',cls,selector)}
  protocolResponse(request,ref=this.x(20),streaming=false) {
    return this.foundation.value('protocol_response',request,ref,streaming)
  }
}
