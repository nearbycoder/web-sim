import { network, networkCall, networkValue } from '../http-protocol.mjs'
import { Codable } from './codable.mjs'

const wsEncoder = new TextEncoder(), wsDecoder = new TextDecoder()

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

// The network module calls this bridge through its existing scoped host.
// Only guest values, never Oil handles, survive a queue turn or a Promise.
const wsBridges = new WeakMap()
let taskFields

function attachSocketListener(socket, event, handler) {
  if (typeof socket.addEventListener === 'function') {
    socket.addEventListener(event, handler)
    return () => socket.removeEventListener?.(event, handler)
  }
  const prop = 'on' + event, prev = socket[prop]
  const listener = ev => {
    prev?.call(socket, ev)
    handler(ev)
  }
  socket[prop] = listener
  return () => { if (socket[prop] === listener) socket[prop] = prev }
}

function watchSocket(socket, emit) {
  const remove = []
  // Blob reads are asynchronous. Serialize later browser events behind
  // them while keeping the usual arraybuffer/text path synchronous.
  let reading
  function afterRead(action) {
    const next = (reading ?? Promise.resolve()).then(action)
    reading = next
    next.then(() => { if (reading === next) reading = undefined })
  }
  function dispatch(fn, ...args) {
    if (!reading) emit?.(fn, ...args)
    else afterRead(() => emit?.(fn, ...args))
  }
  const detach = () => {
    emit = null
    for (const off of remove) { try { off() } catch {} }
  }
  function message(event) {
    if (!emit) return
    const data = event?.data ?? event
    if (typeof data === 'string') dispatch(network.ws_incoming, data)
    else if (ArrayBuffer.isView(data)) {
      dispatch(network.ws_incoming, new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice())
    } else if (data instanceof ArrayBuffer) dispatch(network.ws_incoming, new Uint8Array(data).slice())
    else if (typeof Blob !== 'undefined' && data instanceof Blob) {
      afterRead(async () => {
        if (!emit) return
        let buf
        try { buf = await data.arrayBuffer() } catch { return }
        emit?.(network.ws_incoming, new Uint8Array(buf))
      })
    }
  }
  try {
    remove.push(attachSocketListener(socket, 'open', () => dispatch(network.ws_open)))
    remove.push(attachSocketListener(socket, 'message', message))
    remove.push(attachSocketListener(socket, 'error', () => dispatch(network.ws_error)))
    remove.push(attachSocketListener(socket, 'close', event => dispatch(network.ws_close, Number(event?.code), event?.reason)))
    return detach
  } catch { detach() }
}

function wsBridge(g) {
  let host = wsBridges.get(g)
  if (host) return host
  const run = (fn, ...args) => {
    if (!host.disposed) networkCall(fn, host, ...args)
  }
  host = {
    guest: g,
    reg: i => g.x(i),
    ret: value => g.ret(value ?? 0),
    wrap: (name, value) => g.object(name, value),
    newSet: () => new Set(),
    dictionary: () => Object.create(null),
    copyData: data => data instanceof Uint8Array ? new Uint8Array(data) : undefined,
    encode: text => wsEncoder.encode(text),
    retain: block => retainGuestBlock(g, block),
    enqueue(block, args) {
      g.workQueue.push(() => { if (!host.disposed) invokeGuestBlock(g, block, ...args) })
    },
    enqueueBlocks(blocks, args) {
      for (const block of blocks) if (block) host.enqueue(block, args)
    },
    enqueueMessage(block, message) {
      g.workQueue.push(() => {
        if (!host.disposed) invokeGuestBlock(g, block, g.object('NSURLSessionWebSocketMessage', message), 0)
      })
    },
    enqueueDelegate: (task, job) => g.workQueue.push(() => run(network.ws_notify, task, job)),
    notify(delegate, { selector, args }) {
      let method
      try { method = g.method(g.ptr(delegate), selector) } catch { return }
      if (!method?.imp) return
      const regs = { 0: delegate, 1: method.sel, 21: 0 }
      for (let i = 0; i < args.length; i++) regs[2 + i] = args[i]
      g.call(method.imp, regs)
    },
    connect(request) {
      try {
        if (typeof g.options.webSocket === 'function') return { socket: g.options.webSocket(request) }
        const { url, protocols } = request
        const socket = protocols.length ? new globalThis.WebSocket(url, protocols) : new globalThis.WebSocket(url)
        try { if ('binaryType' in socket) socket.binaryType = 'arraybuffer' } catch {}
        return { socket }
      } catch (err) { return { code: typeof err?.code === 'number' ? err.code : undefined } }
    },
    watch: (socket, task) => watchSocket(socket, (fn, ...args) => run(fn, task, ...args)),
    unwatch: detach => detach(),
    send(socket, payload) {
      try { socket.send(payload); return true } catch { return false }
    },
    ping(socket, ticket) {
      const done = err => run(network.ws_pong, ticket, !!err, typeof err?.code === 'number' ? err.code : undefined)
      if (typeof socket.ping !== 'function') return done()
      try {
        const result = socket.ping(done)
        if (typeof result?.then === 'function') result.then(() => done(), done)
      } catch (err) { done(err) }
    },
    close(socket, [code, reason]) {
      try { socket.close?.(code, typeof reason === 'string' ? reason : wsDecoder.decode(reason)) } catch {}
    },
  }
  wsBridges.set(g, host)
  return host
}

export function closeWebSockets(g) {
  const host = wsBridges.get(g)
  if (!host || host.disposed) return
  networkCall(network.ws_cleanup, host)
  wsBridges.delete(g)
}

export function webSocketMessage(g, obj, name, selector) {
  // Foundation probes every message here, including non-socket URLSession traffic.
  if (name === 'NSURLSession') {
    if (typeof selector !== 'string' || (!selector.startsWith('webSocketTask') &&
        (selector !== 'invalidateAndCancel' || !g._webSockets?.size))) return false
  } else if (name !== 'NSURLSessionWebSocketTask' && name !== 'NSURLSessionWebSocketMessage') return false
  if (typeof selector !== 'string' || selector.length > 128) return false
  if (name === 'NSURLSessionWebSocketTask') {
    // Oil's scalar selectors can project a field straight into x0.
    const field = (taskFields ??= networkValue(network.ws_task_fields)).get(selector)
    if (field) {
      const task = g.objects.get(obj)?.value
      if (!task) return false
      g.ret(task[field] ?? 0)
      return true
    }
  }
  return networkCall((h, id) => network.ws_message(h, id, name, selector), wsBridge(g), obj)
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
    string_pair:i=>pin(g.pair(get(i))),
    request_url:i=>pin(new URL(get(i))),
    request_controller:()=>pin(new AbortController()),
    transport_request:i=>pin(g.options.request?.(get(i))),
    request_completion:(task,i)=>{
      const value=get(i)
      return pin(reply=>g.foundation.run('deliver_reply',task,value,reply))
    },
    bytes_completion:(bytesObj,i)=>{
      const stream=get(i)
      return pin(reply=>{
        const wakeup=g.foundation.value('deliver_bytes_reply',bytesObj,stream,reply)
        if(wakeup?.waiter)g.resume(wakeup.waiter,wakeup.regs)
      })
    },
    download_async_completion:i=>{
      const waiter=get(i)
      return pin(reply=>{
        const regs=g.foundation.value('download_async_args',reply)
        g.resume(waiter,regs)
      })
    },
    stream_push_bytes:(i,dataRef)=>{
      const stream=get(i),bytes=get(dataRef)
      if(bytes?.length)stream.chunks.push(bytes)
    },
    stream_take_byte:i=>{
      const stream=get(i)
      while(stream.chunks.length) {
        const chunk=stream.chunks[0]
        if(stream.offset<chunk.length) {
          const b=chunk[stream.offset++]
          if(stream.offset>=chunk.length){stream.chunks.shift();stream.offset=0}
          return b
        }
        stream.chunks.shift();stream.offset=0
      }
      return 256
    },
    stream_take_chunk:i=>{
      const stream=get(i)
      while(stream.chunks.length) {
        const chunk=stream.chunks.shift(),off=stream.offset
        stream.offset=0
        if(off<chunk.length)return pin(off===0?chunk:chunk.subarray(off))
      }
      return 0
    },
    stream_take_line:(i,eof)=>{
      const stream=get(i)
      let buf=stream.lineBytes
      if(stream.chunks.length) {
        let total=buf?buf.length:0
        for(let c=0;c<stream.chunks.length;c++)total+=stream.chunks[c].length-(c===0?stream.offset:0)
        const merged=new Uint8Array(total)
        let pos=0
        if(buf){merged.set(buf,0);pos=buf.length}
        while(stream.chunks.length) {
          const chunk=stream.chunks.shift(),off=stream.offset
          stream.offset=0
          const slice=off?chunk.subarray(off):chunk
          merged.set(slice,pos);pos+=slice.length
        }
        buf=stream.lineBytes=merged
      }
      if(!buf||!buf.length)return 0
      for(let idx=0;idx<buf.length;idx++) {
        if(buf[idx]===10) {
          const end=idx>0&&buf[idx-1]===13?idx-1:idx
          const line=wsDecoder.decode(buf.subarray(0,end))
          stream.lineBytes=idx+1<buf.length?buf.subarray(idx+1):null
          return pin(line)
        }
      }
      if(eof) {
        const end=buf.length>0&&buf[buf.length-1]===13?buf.length-1:buf.length
        const line=wsDecoder.decode(buf.subarray(0,end))
        stream.lineBytes=null
        return pin(line)
      }
      return 0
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
