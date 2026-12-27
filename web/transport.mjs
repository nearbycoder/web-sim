import { methods, network, networkCall, networkValue, pack, responseParts, unpack } from '../runtime/http-protocol.mjs'
import { openAppStorage } from './storage.mjs'
import makeWebStorageCore from '../runtime/wasm/web-storage-core.mjs'

let transportCore
const webCore = () => transportCore ??= makeWebStorageCore({})

export function normalizeProxyRoute(route) {
  return webCore().proxy_route(String(route ?? ''))
}

export function headerNameAllowed(name) {
  return webCore().guest_header_allowed(String(name ?? ''))
}

export function corsOriginAllowed(origin, allowList) {
  return webCore().cors_origin_allowed(String(origin ?? ''), String(allowList ?? ''))
}

export function retryBackoff(attempt, baseMs, maxMs) {
  return webCore().retry_backoff_ms(attempt, baseMs, maxMs)
}

export const NETWORK_PROFILES = Object.freeze({
  normal: Object.freeze({ id: 'normal', label: 'Normal', latencyMs: 0, kbps: 0, lossRate: 0, offline: false }),
  lte: Object.freeze({ id: 'lte', label: 'LTE', latencyMs: 50, kbps: 12000, lossRate: 0, offline: false }),
  '3g': Object.freeze({ id: '3g', label: '3G', latencyMs: 150, kbps: 780, lossRate: 0, offline: false }),
  edge: Object.freeze({ id: 'edge', label: 'Edge', latencyMs: 400, kbps: 240, lossRate: 0, offline: false }),
  lossy: Object.freeze({ id: 'lossy', label: 'Lossy', latencyMs: 200, kbps: 1500, lossRate: 0.25, offline: false }),
  offline: Object.freeze({ id: 'offline', label: 'Offline', latencyMs: 0, kbps: 0, lossRate: 1, offline: true }),
})

const clampInt = (n, low, high) => Number.isFinite(n) ? Math.min(high, Math.max(low, Math.round(n))) : 0

export function normalizeNetworkCondition(input = {}) {
  const src = input && typeof input === 'object' ? input : {}
  const profileKey = typeof src.networkProfile === 'string' && Object.hasOwn(NETWORK_PROFILES, src.networkProfile)
    ? src.networkProfile : 'normal'
  const profile = NETWORK_PROFILES[profileKey]
  const online = src.online !== false
  const airplane = src.airplane === true
  const explicitLatency = clampInt(Number(src.latencyMs), 0, 10000)
  const explicitKbps = clampInt(Number(src.kbps), 0, 1000000)
  const offline = !online || airplane || profile.offline
  return {
    online,
    airplane,
    networkProfile: profile.id,
    offline,
    latencyMs: explicitLatency > 0 ? explicitLatency : profile.latencyMs,
    kbps: explicitKbps > 0 ? explicitKbps : profile.kbps,
    lossRate: offline ? 1 : profile.lossRate,
  }
}

let globalCondition = normalizeNetworkCondition()
const NETWORK_CHANNEL = 'web-sim.network.v1'
const NETWORK_LOG_CHANNEL = 'web-sim.network-log.v1'
export const NETWORK_LOG_LIMIT = 200

const networkLogBuffer = []
const networkLogListeners = new Set()
let nextNetworkLogId = 1
let networkLogChannel = null

function parseSafeOriginPath(input) {
  let target = null
  if (input instanceof URL) {
    target = input
  } else if (typeof input === 'string' && URL.canParse(input)) {
    target = new URL(input)
  }
  if (!target) return { origin: '', path: '' }
  const origin = target.origin && target.origin !== 'null'
    ? target.origin
    : `${target.protocol}//${target.host}`
  // Never include query string, fragment, or userinfo credentials.
  const path = target.pathname || '/'
  return { origin, path }
}

/**
 * Sanitize a network telemetry record so auth headers, cookies, credentials,
 * query strings, and request/response bodies can never be stored or leaked.
 */
export function sanitizeNetworkEntry(raw = {}) {
  const fromUrl = raw.url != null ? parseSafeOriginPath(raw.url) : null
  const origin = typeof raw.origin === 'string' && raw.origin
    ? parseSafeOriginPath(raw.origin).origin || webCore().strip_url_credentials(raw.origin)
    : (fromUrl?.origin ?? '')
  const rawPath = typeof raw.path === 'string' && raw.path ? raw.path : (fromUrl?.path ?? '')
  const path = webCore().sanitize_path(rawPath)
  const status = typeof raw.status === 'number' && Number.isInteger(raw.status) && raw.status >= 100 && raw.status <= 599
    ? raw.status : null
  const error = typeof raw.error === 'number' && Number.isFinite(raw.error)
    ? Math.trunc(raw.error) : null
  const ok = error === null && status !== null && status >= 200 && status < 400
  const ms = typeof raw.ms === 'number' && Number.isFinite(raw.ms) ? Math.max(0, Math.round(raw.ms)) : 0
  const bytes = typeof raw.bytes === 'number' && Number.isFinite(raw.bytes) ? Math.max(0, Math.round(raw.bytes)) : 0
  const profile = typeof raw.profile === 'string' && Object.hasOwn(NETWORK_PROFILES, raw.profile)
    ? raw.profile : 'normal'
  const method = typeof raw.method === 'string' && raw.method
    ? webCore().normalize_method(raw.method) : 'GET'
  const ts = typeof raw.ts === 'number' && Number.isFinite(raw.ts) ? Math.trunc(raw.ts) : Date.now()
  return {
    id: nextNetworkLogId++,
    ts,
    method,
    origin,
    path,
    status,
    ok,
    ms,
    bytes,
    profile,
    error,
  }
}

export function recordNetworkEntry(raw, { broadcast = true } = {}) {
  const entry = sanitizeNetworkEntry(raw)
  networkLogBuffer.push(entry)
  if (networkLogBuffer.length > NETWORK_LOG_LIMIT) {
    networkLogBuffer.splice(0, networkLogBuffer.length - NETWORK_LOG_LIMIT)
  }
  for (const listener of networkLogListeners) {
    try { listener(entry) } catch {}
  }
  if (broadcast && typeof WorkerGlobalScope !== 'undefined' && typeof BroadcastChannel === 'function') {
    try {
      const ch = new BroadcastChannel(NETWORK_LOG_CHANNEL)
      ch.postMessage(entry)
      ch.close()
    } catch {}
  }
  return entry
}

export function getNetworkLog(limit) {
  if (typeof limit === 'number' && Number.isFinite(limit) && limit >= 0) {
    const n = Math.min(NETWORK_LOG_LIMIT, Math.trunc(limit))
    return n === 0 ? [] : networkLogBuffer.slice(-n).map(e => ({ ...e }))
  }
  return networkLogBuffer.map(e => ({ ...e }))
}

export function clearNetworkLog() {
  networkLogBuffer.length = 0
}

export function subscribeNetworkLog(listener) {
  if (typeof listener !== 'function') return () => {}
  networkLogListeners.add(listener)
  if (!networkLogChannel && typeof window !== 'undefined' && typeof BroadcastChannel === 'function') {
    try {
      networkLogChannel = new BroadcastChannel(NETWORK_LOG_CHANNEL)
      networkLogChannel.onmessage = event => {
        if (event?.data && typeof event.data === 'object') {
          recordNetworkEntry(event.data, { broadcast: false })
        }
      }
    } catch {}
  }
  return () => {
    networkLogListeners.delete(listener)
    if (networkLogListeners.size === 0 && networkLogChannel) {
      try { networkLogChannel.close() } catch {}
      networkLogChannel = null
    }
  }
}

// Sync network conditions from the main browser tab to same-origin Web Workers
// without opening dangling handles in Node test processes.
if (typeof WorkerGlobalScope !== 'undefined' && typeof BroadcastChannel === 'function') {
  try {
    const channel = new BroadcastChannel(NETWORK_CHANNEL)
    channel.onmessage = event => {
      if (event?.data && typeof event.data === 'object') {
        globalCondition = normalizeNetworkCondition({ ...globalCondition, ...event.data })
      }
    }
  } catch {}
}

export function getNetworkCondition() {
  return { ...globalCondition }
}

export function setNetworkCondition(patch) {
  globalCondition = normalizeNetworkCondition({ ...globalCondition, ...(patch || {}) })
  if (typeof window !== 'undefined' && typeof BroadcastChannel === 'function') {
    try {
      const channel = new BroadcastChannel(NETWORK_CHANNEL)
      channel.postMessage(globalCondition)
      channel.close()
    } catch {}
  }
  return getNetworkCondition()
}

export function resetNetworkCondition() {
  globalCondition = normalizeNetworkCondition()
  return getNetworkCondition()
}

function waitAbortable(ms, signal) {
  if (!(ms > 0)) return Promise.resolve()
  if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

function bandwidthDelayMs(bytes, kbps) {
  if (!(bytes > 0) || !(kbps > 0)) return 0
  return Math.min(10000, Math.round((bytes * 8) / kbps))
}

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
 * @param {{log?:(kind:string,value:unknown)=>void, WebSocketImpl?:typeof WebSocket, getCondition?:()=>ReturnType<typeof normalizeNetworkCondition>}} [options]
 */
export function createWebSocket({ log = () => {}, WebSocketImpl = globalThis.WebSocket, getCondition = getNetworkCondition } = {}) {
  return function openWebSocket({ url, protocols } = {}) {
    const target = validateWebSocketURL(url)
    if (!target) throw Object.assign(new Error('Unsupported WebSocket URL'), { code: -1002 })
    const cond = normalizeNetworkCondition(typeof getCondition === 'function' ? getCondition() : getCondition)
    if (cond.offline) throw Object.assign(new Error('Network offline'), { code: -1009 })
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
 * @param {{profile:string,app:object,log?:(kind:string,value:unknown)=>void,store?:object,fetcher?:typeof fetch, cookieStore?:import('../runtime/guest-cookies.mjs').GuestCookies, WebSocketImpl?:typeof WebSocket, condition?:object|(()=>object)}} options
 */
export function createTransport({ profile, app, log = () => {}, store, cookieStore, fetcher = globalThis.fetch, WebSocketImpl = globalThis.WebSocket, condition } = {}) {
  let storage, loaded, jar = cookieStore, closed = false
  let localCondition = condition
  let lossCounter = 0
  const active = new Set()

  function activeCondition(override) {
    const scoped = typeof localCondition === 'function' ? localCondition() : localCondition
    return normalizeNetworkCondition({ ...globalCondition, ...(scoped || {}), ...(override || {}) })
  }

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

  async function request({ url, method = 'GET', headers = {}, body, timeout = 60, signal, stream = false, onPart = undefined, condition: reqCondition = undefined }) {
    if (closed || signal?.aborted) return { error: -999 }
    method = String(method).toUpperCase()
    if (!methods.has(method)) return { error: -1002 }
    const start = performance.now()
    const controller = new AbortController()
    const state = { method, stream: stream === true && typeof onPart === 'function', shared: !!cookieStore }
    let parts
    let telemetryBytes = 0
    let telemetryProfile = activeCondition(reqCondition).networkProfile
    active.add(controller)
    const ms = timeout > 0 ? Math.min(Number.MAX_SAFE_INTEGER, Math.ceil(timeout * 1000)) : 0
    const deadline = AbortSignal.timeout(network.deadline(ms))
    const stop = AbortSignal.any(signal ? [controller.signal, deadline, signal] : [controller.signal, deadline])
    const finish = reply => {
      const elapsedMs = Math.round(performance.now() - start)
      log('network.response', networkValue(network.response_metrics, state, reply, elapsedMs))
      const bytes = reply?.body?.byteLength ?? telemetryBytes
      recordNetworkEntry({
        method: state.method,
        url: state.url ?? url,
        status: reply?.status,
        error: reply?.error,
        ms: elapsedMs,
        bytes,
        profile: telemetryProfile,
      })
      return reply
    }
    try {
      if (!URL.canParse(url)) return finish({ error: -1000 })
      const cond = activeCondition(reqCondition)
      telemetryProfile = cond.networkProfile
      if (cond.offline) return finish({ error: -1009 })
      state.url = new URL(url)
      state.headers = Object.fromEntries(Object.entries(headers).map(([name, value]) => [webCore().normalize_header_name(name), value]))
      if (typeof body === 'string') body = new TextEncoder().encode(body)
      else if (ArrayBuffer.isView(body)) body = new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
      else if (body != null) body = new Uint8Array(body)
      state.body = body ?? undefined
      if (cond.latencyMs > 0) await waitAbortable(cond.latencyMs, stop)
      if (cond.lossRate > 0) {
        const stride = Math.max(1, Math.round(1 / cond.lossRate))
        if ((++lossCounter) % stride === 0) return finish({ error: -1005 })
      }
      if (cond.kbps > 0 && state.body?.byteLength) {
        await waitAbortable(bandwidthDelayMs(state.body.byteLength, cond.kbps), stop)
      }
      await (loaded ??= restore())
      const gatewayRoute = normalizeProxyRoute(network.gateway_path())
      for (;;) {
        stop.throwIfAborted()
        const target = state.url
        if (!network.valid_target(target.protocol, target.username || target.password)) return finish({ error: -1002 })
        const packet = networkValue(network.request_packet, state, jar)
        const init = networkValue(network.fetch_options, stop, pack(packet, state.body))
        const response = await fetcher(gatewayRoute, init)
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
          if (!parts) {
            if (cond.kbps > 0 && reply.body?.byteLength) {
              await waitAbortable(bandwidthDelayMs(reply.body.byteLength, cond.kbps), stop)
            }
            return finish({ ...head, body: reply.body })
          }
          await onPart({ ...head, partial: true })
          stop.throwIfAborted()
          for await (const part of parts) {
            stop.throwIfAborted()
            if (part.error) return finish({ error: part.error })
            if (part.body?.byteLength) telemetryBytes += part.body.byteLength
            if (cond.kbps > 0 && part.body?.byteLength) {
              await waitAbortable(bandwidthDelayMs(part.body.byteLength, cond.kbps), stop)
            }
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
  const openSocket = createWebSocket({ log, WebSocketImpl, getCondition: () => activeCondition() })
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
  request.setCondition = next => { localCondition = next }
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
