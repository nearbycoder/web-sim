import { methods, pack, responseParts, unpack } from '../runtime/http-protocol.mjs'
import { openAppStorage } from './storage.mjs'

const redirects = new Set([301, 302, 303, 307, 308])
const publicHeaders = new Set(['accept', 'accept-language', 'user-agent', 'content-type', 'content-encoding', 'content-language'])
/**
 * The worker and Compose host each own their app's jar. Fetch can only reach
 * the local gateway, without the browser's own cookies or authorization state.
 * @param {{profile:string,app:object,log?:(kind:string,value:unknown)=>void,store?:object,fetcher?:typeof fetch, cookieStore?:import('../runtime/guest-cookies.mjs').GuestCookies}} options
 */
export function createTransport({ profile, app, log = () => {}, store, cookieStore, fetcher = globalThis.fetch }) {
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
    const streaming = stream === true && typeof onPart === 'function'
    let parts, delivered = 0
    active.add(controller)
    const deadline = AbortSignal.timeout(Math.ceil(Math.min(timeout > 0 ? timeout : 60, 120) * 1000))
    const stop = AbortSignal.any(signal ? [controller.signal, deadline, signal] : [controller.signal, deadline])
    const finish = reply => {
      log('network.response', { method, status: reply.status, error: reply.error,
        bytes: reply.body?.length ?? delivered, ms: Math.round(performance.now() - start) })
      return reply
    }
    try {
      if (!URL.canParse(url)) return finish({ error: -1000 })
      url = new URL(url)
      headers = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]))
      if (typeof body === 'string') body = new TextEncoder().encode(body)
      else if (ArrayBuffer.isView(body)) body = new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
      else if (body != null) body = new Uint8Array(body)
      await (loaded ??= restore())
      for (let hop = 0; ; hop++) {
        stop.throwIfAborted()
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
          return finish({ error: -1002 })
        url.hash = ''
        const outgoing = { ...headers }
        const cookies = jar.header(url)
        if (cookies && outgoing.cookie == null) outgoing.cookie = cookies
        const response = await fetcher('/api/http', {
          method: 'POST', mode: 'same-origin', credentials: 'omit', redirect: 'error',
          referrerPolicy: 'origin', cache: 'no-store', signal: stop,
          headers: { 'Content-Type': 'application/octet-stream', 'X-Web-Sim-Runtime': 'http' },
          body: pack({ url: url.href, method, headers: outgoing, ...(streaming ? { stream: true } : {}) }, body ?? undefined),
        })
        if (!response.ok) return finish({ error: -1009 })
        // A browser reload can leave an older local gateway running. Only
        // switch protocols after an explicit acknowledgement from the server.
        parts = streaming && response.headers?.get('x-web-sim-stream') === '1'
          ? responseParts(response.body) : undefined
        const reply = parts ? (await parts.next()).value : unpack(new Uint8Array(await response.arrayBuffer()))
        stop.throwIfAborted()
        if (reply.error) return finish({ error: reply.error })
        await remember(url, reply.cookies)
        stop.throwIfAborted()
        if (!redirects.has(reply.status) || !reply.headers.location) {
          const head = { status: reply.status, headers: reply.headers, url: url.href,
            ...(cookieStore && reply.cookies?.length ? { cookies: reply.cookies } : {}) }
          if (!parts) return finish({ ...head, body: reply.body })
          await onPart({ ...head, partial: true })
          for await (const part of parts) {
            stop.throwIfAborted()
            if (part.error) return finish({ error: part.error })
            delivered += part.body.length
            // Wait for the worker's serialized guest queue before reading
            // another part. Slow delegates cannot grow an unbounded queue.
            await onPart({ partial: true, body: part.body })
          }
          stop.throwIfAborted()
          return finish(head)
        }
        if (parts) { await parts.return(); parts = undefined }
        if (hop >= 10) return finish({ error: -1007 })
        if (!URL.canParse(reply.headers.location, url)) return finish({ error: -1011 })
        const next = new URL(reply.headers.location, url)
        if (url.protocol === 'https:' && next.protocol === 'http:') return finish({ error: -1022 })
        if (next.origin !== url.origin)
          headers = Object.fromEntries(Object.entries(headers).filter(([name]) => publicHeaders.has(name)))
        if ((reply.status === 303 && method !== 'HEAD') || ([301, 302].includes(reply.status) && method === 'POST')) {
          method = 'GET'
          body = undefined
          for (const name of Object.keys(headers)) if (name.startsWith('content-')) delete headers[name]
        }
        url = next
      }
    } catch (error) {
      return finish({ error: deadline.aborted ? -1001 : stop.aborted ? -999 : error instanceof RangeError ? -1021 : -1009 })
    } finally {
      if (parts) await parts.return()
      active.delete(controller)
    }
  }
  request.clear = async () => {
    cancel()
    await (loaded ??= restore())
    jar.clear()
    await save([])
  }
  request.close = () => { closed = true; cancel() }
  return request
}
