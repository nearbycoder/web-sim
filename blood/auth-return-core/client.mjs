// Browser-safe view of the auth-return-core rules for the static return page.
// The return document runs under a CSP without WebAssembly or network access,
// so this tiny module mirrors the pure Blood engine's URL/origin/state checks
// using the browser's own URL parser. The Blood Wasm engine is the source of
// truth for runtime/auth-return.mjs and tests/blood-w3-auth-return-core.test.mjs
// verifies both implementations agree.

/** @param {string} value */
const text = value => value == null ? '' : String(value)

/** @param {string} urlText @param {string} origin */
export function originMatches(urlText, origin) {
  if (!URL.canParse(urlText) || !URL.canParse(origin)) return false
  const url = new URL(urlText)
  const expected = new URL(origin)
  if (url.origin === 'null' || expected.origin === 'null') return false
  return url.origin === expected.origin
}

/** @param {string} urlText @param {string} scheme @param {string} host @param {string} path */
export function callbackMatches(urlText, scheme, host, path) {
  const rawScheme = text(scheme).toLowerCase()
  if (!rawScheme) return false
  if (!URL.canParse(urlText)) return false
  const url = new URL(urlText)
  if (url.username || url.password) return false
  const schemeName = rawScheme.endsWith(':') ? rawScheme.slice(0, -1) : rawScheme
  if (url.protocol !== schemeName + ':') return false
  if (!host) return true
  return url.host === text(host).toLowerCase() && url.pathname === text(path)
}

/** @param {string} urlText */
export function extractFields(urlText) {
  const empty = {
    valid: false,
    state: null,
    code: null,
    error: null,
    states: [],
    codes: [],
    errors: [],
    stateCount: 0,
    codeCount: 0,
    errorCount: 0,
  }
  if (!URL.canParse(urlText)) return empty
  const url = new URL(urlText)
  const params = new URLSearchParams(url.search)
  for (const [key, value] of new URLSearchParams(url.hash.slice(1))) params.append(key, value)
  const states = params.getAll('state')
  const codes = params.getAll('code')
  const errors = params.getAll('error')
  return {
    valid: true,
    state: states.length ? states[0] : null,
    code: codes.length ? codes[0] : null,
    error: errors.length ? errors[0] : null,
    states,
    codes,
    errors,
    stateCount: states.length,
    codeCount: codes.length,
    errorCount: errors.length,
  }
}

/** @param {string} link @param {string} id */
export function serializePayload(link, id) {
  return JSON.stringify({ type: 'result', id: text(id), link: text(link) })
}

/** @param {string} link @param {string} origin @param {string} returnPath */
export function readCallbackLink(link, origin, returnPath) {
  if (!URL.canParse(link)) return { problem: 'format' }
  const url = new URL(link)
  if (url.username || url.password) return { problem: 'format' }
  let base
  try {
    base = new URL(origin)
  } catch {
    return { problem: 'route' }
  }
  if (!originMatches(link, origin)) return { problem: 'route' }
  const scheme = base.protocol.slice(0, -1)
  if (!callbackMatches(link, scheme, base.host, returnPath)) return { problem: 'route' }
  const fields = extractFields(link)
  if (fields.states.length > 1) return { problem: 'ambiguous' }
  if (fields.states.length === 0) return { problem: 'incomplete' }
  if (fields.codes.length > 1 || fields.errors.length > 1 || (fields.codes.length && fields.errors.length)) {
    return { problem: 'ambiguous' }
  }
  if (!fields.state || fields.state.length < 16 || fields.state.length > 2048) return { problem: 'format' }
  return { url: link, state: fields.state }
}
