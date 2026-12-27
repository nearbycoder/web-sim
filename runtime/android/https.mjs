// Browser URL parsing and the established guest gateway are the only host
// operations here. The VM owns the Java objects, worker stacks and streams.
import { createTransport } from '../../web/transport.mjs'
import { network, networkCall, networkValue } from '../http-protocol.mjs'
import makePlistResources from '../wasm/plist-resources.mjs'

const plist = makePlistResources({})
function androidTarget(spec, base = '') {
  if (typeof spec !== 'string' || !spec.length || spec.length > 8192) return ''
  return plist.android_target(spec, base)
}

export function androidHttps(oil, string, app, options) {
  const envOk = typeof options?.update === 'function' &&
    typeof (options.fetcher === undefined ? globalThis.fetch : options.fetcher) === 'function' &&
    typeof globalThis.URL?.canParse === 'function' && typeof globalThis.AbortSignal?.timeout === 'function' &&
    typeof globalThis.AbortSignal?.any === 'function'
  const config = networkCall((a, o) => network.android_eligible(a, o, envOk), app.android, options) && {
    app, profile: options.profile, log: options.log, store: options.store, fetcher: options.fetcher,
    WebSocketImpl: options.WebSocketImpl,
  }
  const send = config && createTransport(config)
  // OkHttp's default CookieJar.NO_COOKIES must neither read nor update
  // the app's URLConnection jar, even across gateway redirects.
  let stateless
  if (send) {
    oil.bind_https()
    if (options.issuers?.length) oil.bind_issuers(options.issuers.length)
  }
  let closed = false
  const pending = new Map()
  const sockets = new Map()
  const deliver = (id, reply, okHttpGet) => {
    if (reply.error) {
      const safe = Number.isSafeInteger(reply.error)
      return oil.https_failed(id, network.android_error(safe ? reply.error : 0, safe))
    }
    const headersOk = !!reply.headers && typeof reply.headers === 'object' && !Array.isArray(reply.headers)
    const err = networkCall((r, h) => network.android_deliver(r, headersOk, reply.body instanceof Uint8Array, okHttpGet, h), reply, {
      response(r) {
        const offset = oil.https_response(id, r.status, r.url, r.body.byteLength)
        oil.bytes.set(r.body, offset)
      },
      header: (k, v) => oil.https_header(id, k, v),
      complete: () => oil.https_complete(id),
    })
    if (err) oil.https_failed(id, err)
  }
  return {
    url(spec, base) {
      const value = androidTarget(string(spec), base ? string(base) : '')
      return value ? oil.import_text(value) : 0
    },
    request(id, address, method, ms, start, length, okHttpGet) {
      if (!send || closed) throw new Error('Android HTTPS transport unavailable.')
      const addressText = string(address)
      if (!androidTarget(addressText)) throw new SyntaxError('Invalid Android HTTPS destination.')
      const controller = new AbortController()
      pending.set(id, controller)
      const body = length ? oil.bytes.slice(start, start + length) : undefined
      const packet = networkValue(network.android_packet, addressText, string(method), body, ms / 1000, controller.signal, {
        field: (i, val) => { const ref = oil.https_field(id, i, val); return ref ? string(ref) : undefined },
      })
      queueMicrotask(async () => {
        if (closed) return
        const transport = okHttpGet ? (stateless ??= createTransport({
          ...config, cookieStore:{header:()=>'', set:()=>false},
        })) : send
        let streamStarted = false
        const onPart = part => {
          if (closed || pending.get(id) !== controller || !part) return
          if (part.status !== undefined) {
            streamStarted = true
            return new Promise(resolve => {
              options.update(() => {
                if (closed || pending.get(id) !== controller) { resolve(); return false }
                oil.https_stream_head(id, part.status, part.url ?? '')
                const hdrs = part.headers && typeof part.headers === 'object' ? part.headers : {}
                for (const [k, v] of Object.entries(hdrs)) {
                  if (typeof k === 'string' && v != null) oil.https_header(id, k, String(v))
                }
                oil.https_stream_ready(id)
                resolve()
                return true
              })
            })
          }
          if (part.body instanceof Uint8Array && part.body.byteLength > 0) {
            return new Promise(resolve => {
              options.update(() => {
                if (closed || pending.get(id) !== controller) { resolve(); return false }
                const offset = oil.https_stream_chunk(id, part.body.byteLength)
                if (offset) {
                  oil.bytes.set(part.body, offset)
                  oil.https_stream_flush(id)
                }
                resolve()
                return true
              })
            })
          }
        }
        const reply = await transport({ ...packet, stream: true, onPart }).catch(() => ({ error: -1009 }))
        if (closed) return
        // A reply may be ready while the looper is still handling another
        // response. Keep it cancellable until its turn, including offline
        // transitions and replacement of the guest.
        options.update(() => {
          if (closed || pending.get(id) !== controller) return false
          pending.delete(id)
          if (streamStarted) {
            const code = controller.signal.aborted ? 999
              : reply?.error ? network.android_error(Number.isSafeInteger(reply.error) ? reply.error : 0, Number.isSafeInteger(reply.error))
              : 0
            return oil.https_stream_end(id, code)
          }
          return deliver(id, controller.signal.aborted ? { error: -999 } : reply, okHttpGet)
        })
      })
    },
    wsOpen(id, urlSpan, protocolsSpan) {
      if (!send || closed || typeof send.webSocket !== 'function') return false
      const url = string(urlSpan)
      const protoRaw = protocolsSpan ? string(protocolsSpan) : ''
      const protocols = protoRaw ? protoRaw.split(',').map(s => s.trim()).filter(Boolean) : undefined
      let ws
      try {
        ws = send.webSocket({ url, protocols })
      } catch {
        return false
      }
      sockets.set(id, ws)
      let settled = false
      const onOpen = () => {
        if (closed || sockets.get(id) !== ws) return
        options.update(() => {
          if (closed || sockets.get(id) !== ws) return false
          return oil.ws_event(id, 1, 0, 0)
        })
      }
      const onMessage = async event => {
        if (closed || sockets.get(id) !== ws) return
        const data = event?.data
        if (typeof data === 'string') {
          options.update(() => {
            if (closed || sockets.get(id) !== ws) return false
            const ref = oil.import_text(data)
            return oil.ws_event(id, 2, ref, 0)
          })
          return
        }
        let bytes
        if (data instanceof ArrayBuffer) bytes = new Uint8Array(data)
        else if (ArrayBuffer.isView(data)) bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        else if (typeof Blob !== 'undefined' && data instanceof Blob) bytes = new Uint8Array(await data.arrayBuffer())
        if (!bytes) return
        options.update(() => {
          if (closed || sockets.get(id) !== ws) return false
          const off = oil.ws_message_bytes(id, bytes.byteLength)
          if (!off && bytes.byteLength > 0) return false
          if (bytes.byteLength > 0) oil.bytes.set(bytes, off)
          return oil.ws_event(id, 3, 0, bytes.byteLength)
        })
      }
      const onClose = event => {
        if (settled) return
        settled = true
        if (closed || sockets.get(id) !== ws) return
        sockets.delete(id)
        const code = typeof event?.code === 'number' ? event.code : 1000
        const reason = typeof event?.reason === 'string' ? event.reason : ''
        options.update(() => {
          if (closed) return false
          const ref = reason ? oil.import_text(reason) : 0
          return oil.ws_event(id, 4, ref, code)
        })
      }
      const onError = () => {
        if (settled) return
        settled = true
        if (closed || sockets.get(id) !== ws) return
        sockets.delete(id)
        options.update(() => {
          if (closed) return false
          const ref = oil.import_text('WebSocket error')
          return oil.ws_event(id, 5, ref, 0)
        })
      }
      ws.addEventListener('open', onOpen)
      ws.addEventListener('message', onMessage)
      ws.addEventListener('close', onClose)
      ws.addEventListener('error', onError)
      return true
    },
    wsSend(id, binary, ptr, size) {
      const ws = sockets.get(id)
      if (!ws || closed || ws.readyState !== 1) return false
      try {
        if (!binary) {
          ws.send(string(ptr))
        } else {
          ws.send(oil.bytes.slice(ptr, ptr + size))
        }
        return true
      } catch {
        return false
      }
    },
    wsClose(id, code, reasonSpan, cancel) {
      const ws = sockets.get(id)
      if (!ws) return
      if (cancel) sockets.delete(id)
      try {
        if (cancel) ws.close()
        else ws.close(code || 1000, reasonSpan ? string(reasonSpan) : '')
      } catch {}
    },
    cancel(id) { pending.get(id)?.abort() },
    offline() {
      for (const controller of pending.values()) controller.abort()
      for (const [id, ws] of sockets) {
        sockets.delete(id)
        try { ws.close(1001, 'offline') } catch {}
      }
    },
    close() {
      closed = true
      pending.clear()
      for (const ws of sockets.values()) { try { ws.close(1001, 'closed') } catch {} }
      sockets.clear()
      if (send) send.close()
      stateless?.close()
    },
  }
}
