import makeAndroidIssuers from '../wasm/android-issuers.mjs'

// Only the installed image's own VIEW filter may receive a return. The
// browser never navigates to a guest scheme. All external links go through
// the host's confirmation prompt, including links without a return.
const encoder = new TextEncoder()
let engine
const rules = () => engine ??= makeAndroidIssuers({})
const EMPTY_ROUTES = new Uint8Array(4)
const NOT_DEFINED = 0xFFFFFFFF

function encodedField(value) {
  if (value === undefined) {
    const out = new Uint8Array(4)
    new DataView(out.buffer).setUint32(0, NOT_DEFINED)
    return out
  }
  const bytes = encoder.encode(value)
  const out = new Uint8Array(4 + bytes.length)
  new DataView(out.buffer).setUint32(0, bytes.length)
  out.set(bytes, 4)
  return out
}

function packRoutes(routes) {
  const list = Array.isArray(routes) ? routes : []
  const chosen = list.filter(route => route && typeof route === 'object' &&
    typeof route.scheme === 'string' && typeof route.host === 'string' &&
    (route.path === undefined || typeof route.path === 'string'))
  const fields = []
  for (const route of chosen) {
    fields.push(encodedField(route.scheme))
    fields.push(encodedField(route.host))
    fields.push(encodedField(route.path))
    fields.push(encodedField(String(route.activity ?? '')))
  }
  let total = 4
  for (const field of fields) total += field.length
  const out = new Uint8Array(total)
  new DataView(out.buffer).setUint32(0, chosen.length)
  let at = 4
  for (const field of fields) {
    out.set(field, at)
    at += field.length
  }
  return out
}

export function browserIntent(raw, routes = []) {
  if (typeof raw !== 'string') return
  const packed = Array.isArray(routes) && routes.length ? packRoutes(routes) : EMPTY_ROUTES
  const encoded = rules().browser_intent(raw, packed)
  if (!encoded) return
  let info
  try { info = JSON.parse(encoded) } catch { return }
  if (info.type === 'external') {
    return { request: { type: 'external', url: info.url } }
  }
  const callback = { scheme: info.callback.scheme, host: info.callback.host, path: info.callback.path }
  const request = { type: 'authentication', url: info.url, callback }
  const activity = info.activity
  return {
    request,
    accept(value) {
      if (typeof value !== 'string' || value.length > 8192) return
      const url = rules().browser_accept(value, info.target, callback.scheme, callback.host, callback.path, info.state)
      if (!url) return
      return { activity, url }
    },
  }
}
