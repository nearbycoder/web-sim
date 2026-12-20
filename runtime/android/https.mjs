// Browser URL parsing and the established guest gateway are the only host
// operations here. The VM owns the Java objects, worker stacks and streams.
import { createTransport } from '../../web/transport.mjs'
import { network, networkCall, networkValue } from '../http-protocol.mjs'

export function androidHttps(oil, string, app, options) {
  const envOk = typeof options?.update === 'function' &&
    typeof (options.fetcher === undefined ? globalThis.fetch : options.fetcher) === 'function' &&
    typeof globalThis.URL?.canParse === 'function' && typeof globalThis.AbortSignal?.timeout === 'function' &&
    typeof globalThis.AbortSignal?.any === 'function'
  const config = networkCall((a, o) => network.android_eligible(a, o, envOk), app.android, options) && {
    app, profile: options.profile, log: options.log, store: options.store, fetcher: options.fetcher,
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
      const value = networkValue(network.android_target, string(spec), base ? string(base) : undefined)
      return value ? oil.import_text(value) : 0
    },
    request(id, address, method, ms, start, length, okHttpGet) {
      if (!send || closed) throw new Error('Android HTTPS transport unavailable.')
      const controller = new AbortController()
      pending.set(id, controller)
      const body = length ? oil.bytes.slice(start, start + length) : undefined
      const packet = networkValue(network.android_packet, string(address), string(method), body, ms / 1000, controller.signal, {
        field: (i, val) => { const ref = oil.https_field(id, i, val); return ref ? string(ref) : undefined },
      })
      queueMicrotask(async () => {
        if (closed) return
        const transport = okHttpGet ? (stateless ??= createTransport({
          ...config, cookieStore:{header:()=>'', set:()=>false},
        })) : send
        const reply = await transport(packet).catch(() => ({ error: -1009 }))
        if (closed) return
        // A reply may be ready while the looper is still handling another
        // response. Keep it cancellable until its turn, including offline
        // transitions and replacement of the guest.
        options.update(() => {
          if (closed || pending.get(id) !== controller) return false
          pending.delete(id)
          return deliver(id, controller.signal.aborted ? { error: -999 } : reply, okHttpGet)
        })
      })
    },
    cancel(id) { pending.get(id)?.abort() },
    offline() { for (const controller of pending.values()) controller.abort() },
    close() { closed = true; pending.clear(); if (send) send.close(); stateless?.close() },
  }
}
