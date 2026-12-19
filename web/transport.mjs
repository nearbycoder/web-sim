import { methods, network, networkCall, networkValue, pack, responseParts, unpack } from '../runtime/http-protocol.mjs'
import { openAppStorage } from './storage.mjs'

/**
 * Validate a guest WebSocket target URL. Only ws: and wss: URLs without
 * embedded credentials are accepted.
 * @param {string|URL} url
 * @returns {URL|null}
 */
export function validateWebSocketURL(url) {
  const raw = url instanceof URL ? url.href : String(url ?? '')
  if (!URL.canParse(raw)) return null
  const target = new URL(raw)
  if (target.protocol !== 'ws:' && target.protocol !== 'wss:') return null
  if (target.username || target.password) return null
  return target
}

/**
 * Create a safe host WebSocket connector for guest NSURLSessionWebSocketTask.
 * @param {{log?:(kind:string,value:unknown)=>void, WebSocketImpl?:typeof WebSocket}} [options]
 */
export function createWebSocket({ log = () => {}, WebSocketImpl = globalThis.WebSocket } = {}) {
  return function openWebSocket({ url, protocols } = {}) {
    const target = validateWebSocketURL(url)
    if (!target) throw Object.assign(new Error('Unsupported WebSocket URL'), { code: -1002 })
    if (typeof WebSocketImpl !== 'function') throw Object.assign(new Error('WebSocket unavailable'), { code: -1009 })
    const validProtocols = Array.isArray(protocols)
      ? protocols.filter(p => typeof p === 'string' && p.length > 0 && p.length <= 256)
      : []
    log('websocket.open', { protocol: target.protocol })
    const socket = validProtocols.length
      ? new WebSocketImpl(target.href, validProtocols)
      : new WebSocketImpl(target.href)
    try { if ('binaryType' in socket) socket.binaryType = 'arraybuffer' } catch {}
    return socket
  }
}

/**
 * The worker and Compose host each own their app's jar. Fetch can only reach
 * the local gateway, without the browser's own cookies or authorization state.
 * @param {{profile:string,app:object,log?:(kind:string,value:unknown)=>void,store?:object,fetcher?:typeof fetch, cookieStore?:import('../runtime/guest-cookies.mjs').GuestCookies, WebSocketImpl?:typeof WebSocket}} options
 */
export function createTransport({ profile, app, log = () => {}, store, cookieStore, fetcher = globalThis.fetch, WebSocketImpl = globalThis.WebSocket }) {
  let storage, loaded, jar = cookieStore, closed = false
  const active = new Set()

  async function restore() {
    // Avoid initializing the public suffix table on launch or in offline apps.
    const { GuestCookies } = await import('../runtime/guest-cookies.mjs')
    if (jar) { storage = store; return }
    try {
      const source = store ?? await openAppStorage(profile, app)
      const { cookies } = await source.load(['cookies'])
      jar = new GuestCookies(cookies)
      storage = source
    } catch {
      jar = new GuestCookies()
      log('network.storage', { persistent: false })
    }
  }

  async function save(cookies) {
    try {
      await storage?.save({ cookies })
    } catch {
      log('network.storage', { persistent: false })
    }
  }

  async function remember(url, lines) {
    if (jar.set(url, lines)) await save(jar.save())
  }

  function cancel() {
    for (const controller of active) controller.abort()
  }

  async function request({ url, method = 'GET', headers = {}, body, timeout = 60, signal, stream = false, onPart = undefined }) {
    if (closed || signal?.aborted) return { error: -999 }
    method = String(method).toUpperCase()
    if (!methods.has(method)) return { error: -1002 }
    const start = performance.now()
    const controller = new AbortController()
    const state = { method, stream: stream === true && typeof onPart === 'function', shared: !!cookieStore }
    let parts
    active.add(controller)
    const ms = timeout > 0 ? Math.min(Number.MAX_SAFE_INTEGER, Math.ceil(timeout * 1000)) : 0
    const deadline = AbortSignal.timeout(network.deadline(ms))
    const stop = AbortSignal.any(signal ? [controller.signal, deadline, signal] : [controller.signal, deadline])
    const finish = reply => {
      log('network.response', networkValue(network.response_metrics, state, reply, Math.round(performance.now() - start)))
      return reply
    }
    try {
      if (!URL.canParse(url)) return finish({ error: -1000 })
      state.url = new URL(url)
      state.headers = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]))
      if (typeof body === 'string') body = new TextEncoder().encode(body)
      else if (ArrayBuffer.isView(body)) body = new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
      else if (body != null) body = new Uint8Array(body)
      state.body = body ?? undefined
      await (loaded ??= restore())
      for (;;) {
        stop.throwIfAborted()
        const target = state.url
        if (!network.valid_target(target.protocol, target.username || target.password)) return finish({ error: -1002 })
        const packet = networkValue(network.request_packet, state, jar)
        const init = networkValue(network.fetch_options, stop, pack(packet, state.body))
        const response = await fetcher(network.gateway_path(), init)
        if (!response.ok) return finish({ error: -1009 })
        // A browser reload can leave an older local gateway running. Only
        // switch protocols after an explicit acknowledgement from the server.
        parts = state.stream && response.headers?.get('x-web-sim-stream') === '1'
          ? responseParts(response.body) : undefined
        const reply = parts ? (await parts.next()).value : unpack(new Uint8Array(await response.arrayBuffer()))
        stop.throwIfAborted()
        if (reply.error) return finish({ error: reply.error })
        await remember(target, reply.cookies)
        stop.throwIfAborted()
        const action = networkCall(network.follow, state, reply)
        if (action < 0) return finish({ error: action })
        if (action === 0) {
          const head = networkValue(network.response_head, state, reply)
          if (!parts) return finish({ ...head, body: reply.body })
          await onPart({ ...head, partial: true })
          stop.throwIfAborted()
          for await (const part of parts) {
            stop.throwIfAborted()
            if (part.error) return finish({ error: part.error })
            // Wait for the worker's serialized guest queue before reading
            // another part. Slow delegates cannot grow an unbounded queue.
            await onPart(networkValue(network.data_part, state, part.body))
            stop.throwIfAborted()
          }
          stop.throwIfAborted()
          return finish(head)
        }
        if (parts) { await parts.return(); parts = undefined }
      }
    } catch (error) {
      return finish({ error: network.client_error(deadline.aborted, stop.aborted, error instanceof RangeError) })
    } finally {
      if (parts) await parts.return()
      active.delete(controller)
    }
  }
  const openSocket = createWebSocket({ log, WebSocketImpl })
  const sockets = new Set()
  request.webSocket = options => {
    if (closed) throw Object.assign(new Error('Transport closed'), { code: -999 })
    const socket = openSocket(options)
    sockets.add(socket)
    const release = () => sockets.delete(socket)
    if (typeof socket?.addEventListener === 'function') {
      socket.addEventListener('close', release, { once: true })
    }
    return socket
  }
  request.clear = async () => {
    cancel()
    await (loaded ??= restore())
    jar.clear()
    await save([])
  }
  request.close = () => {
    closed = true
    cancel()
    for (const socket of sockets) {
      try { socket.close?.(1001, 'closed') } catch {}
    }
    sockets.clear()
  }
  return request
}
