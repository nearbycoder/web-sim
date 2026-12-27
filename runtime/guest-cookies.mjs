import { Cookie, CookieJar } from 'tough-cookie'
import { network, networkCall, networkValue } from './http-protocol.mjs'
import makeRuntimeHelpers from './wasm/runtime-helpers.mjs'

const options = { allowSecureOnLocal: false, enforceSecureOriginOnStorage: true }
const restore = saved => CookieJar.deserializeSync({ ...saved, ...options })
// runtime/wasm/runtime-helpers.mjs pins a 16 MiB scratch input and a 16 MiB
// byte workspace. Check payloads before crossing the Wasm boundary so
// oversized cookies/URLs are rejected instead of overflowing or truncating.
const MAX_HELPER_BYTES = 16777216

let runtimeHelpers, textEncoder, textDecoder
function helpers() {
  return runtimeHelpers ??= makeRuntimeHelpers({})
}
function textBytes(value) {
  const text = String(value)
  if (text.length > MAX_HELPER_BYTES) return
  textEncoder ??= new TextEncoder()
  const bytes = textEncoder.encode(text)
  return bytes.length <= MAX_HELPER_BYTES ? bytes : undefined
}
function decodeText(bytes) {
  textDecoder ??= new TextDecoder()
  return textDecoder.decode(bytes)
}
function fitsWorkspace(...views) {
  let total = 0
  for (const view of views) {
    if (!(view instanceof Uint8Array)) return false
    total += view.length
    if (total > MAX_HELPER_BYTES) return false
  }
  return true
}

function helperStore(line, url, now) {
  if (typeof line !== 'string') return
  const lineBytes = textBytes(line)
  const urlBytes = textBytes(url)
  if (!lineBytes || !urlBytes || !fitsWorkspace(lineBytes, urlBytes)) return
  try {
    const helper = helpers()
    const length = helper.cookie_store(lineBytes, urlBytes, now)
    if (!(length > 0) || length >= helper.bytes.length) return
    return JSON.parse(decodeText(helper.bytes.subarray(0, length)))
  } catch {
    return
  }
}

function cookieFromHelper(data, now, previous) {
  const cookie = Cookie.fromJSON({
    key: typeof data.key === 'string' ? data.key : '',
    value: typeof data.value === 'string' ? data.value : '',
    domain: typeof data.domain === 'string' ? data.domain : null,
    path: typeof data.path === 'string' ? data.path : null,
    secure: !!data.secure,
    httpOnly: !!data.httpOnly,
    hostOnly: typeof data.hostOnly === 'boolean' ? data.hostOnly : null,
    pathIsDefault: typeof data.pathIsDefault === 'boolean' ? data.pathIsDefault : null,
    maxAge: data.maxAge ?? null,
    expires: data.expires ?? 'Infinity',
    extensions: Array.isArray(data.extensions) ? data.extensions : null,
    sameSite: typeof data.sameSite === 'string' ? data.sameSite : undefined,
    creation: previous?.creation ?? new Date(now),
    lastAccessed: new Date(now),
  })
  if (!cookie) return
  if (previous) {
    cookie.creation = previous.creation
    if (previous.creationIndex !== undefined) cookie.creationIndex = previous.creationIndex
  }
  return cookie
}

function findStoredCookie(jar, domain, path, key) {
  let found
  jar.store.findCookie(domain, path, key, (error, cookie) => {
    if (!error) found = cookie
  })
  return found
}

function putStoredCookie(jar, cookie) {
  jar.store.putCookie(cookie, error => {
    if (error) throw error
  })
}

function storedCookies(jar) {
  let cookies = []
  jar.store.getAllCookies((error, list) => {
    if (!error && Array.isArray(list)) cookies = list
  })
  return cookies
}

function canonicalDomain(helper, value) {
  if (typeof value !== 'string') return ''
  const bytes = textBytes(value)
  if (!bytes) return value.toLowerCase().replace(/^\./, '')
  try {
    const length = helper.cookie_canonical_domain(bytes)
    if (length >= 0 && length < helper.bytes.length) {
      return decodeText(helper.bytes.subarray(0, length))
    }
  } catch {
    // Fall through to the local canonicalization.
  }
  return value.toLowerCase().replace(/^\./, '')
}

function domainMatches(helper, host, domain) {
  if (typeof host !== 'string' || typeof domain !== 'string') return false
  const hostBytes = textBytes(host)
  const domainBytes = textBytes(domain)
  if (!hostBytes || !domainBytes || !fitsWorkspace(hostBytes, domainBytes)) return false
  try {
    return helper.cookie_domain_match(hostBytes, domainBytes)
  } catch {
    return false
  }
}

function pathMatches(helper, requestPath, cookiePath) {
  if (typeof requestPath !== 'string' || typeof cookiePath !== 'string') return false
  const requestBytes = textBytes(requestPath)
  const cookieBytes = textBytes(cookiePath)
  if (!requestBytes || !cookieBytes || !fitsWorkspace(requestBytes, cookieBytes)) return false
  try {
    return helper.cookie_path_match(requestBytes, cookieBytes)
  } catch {
    return false
  }
}

function secureUrl(helper, address, fallback) {
  const bytes = textBytes(address)
  if (!bytes) return fallback
  try {
    return !!helper.cookie_secure_url(bytes)
  } catch {
    return fallback
  }
}

function cookieExpired(cookie, now) {
  if (cookie.maxAge != null) {
    if (cookie.maxAge === 'Infinity') return false
    const age = typeof cookie.maxAge === 'number' ? cookie.maxAge : -Infinity
    if (!(age > 0)) return true
    const base = cookie.lastAccessed instanceof Date
      ? cookie.lastAccessed
      : cookie.creation instanceof Date ? cookie.creation : new Date(now)
    return base.getTime() + age * 1000 <= now
  }
  if (cookie.expires === 'Infinity' || cookie.expires == null) return false
  return cookie.expires.getTime() <= now
}

function compareCookies(a, b) {
  const byPath = (b.path ? b.path.length : 0) - (a.path ? a.path.length : 0)
  if (byPath) return byPath
  const aTime = a.creation instanceof Date ? a.creation.getTime() : 2147483647000
  const bTime = b.creation instanceof Date ? b.creation.getTime() : 2147483647000
  if (aTime !== bTime) return aTime - bTime
  return (a.creationIndex || 0) - (b.creationIndex || 0)
}

// runtime-helpers owns parsing, domain/path matching, secure/expiry rules and
// serialization decisions. tough-cookie objects remain the guest-visible
// Cookie representation and storage/serialization container.
const storage = (jar, url) => {
  const address = String(url)
  return {
    store(line) {
      const now = Date.now()
      const data = helperStore(line, address, now)
      if (!data) return
      const previous = findStoredCookie(jar, data.domain, data.path, data.key)
      const cookie = cookieFromHelper(data, now, previous)
      if (!cookie) return
      putStoredCookie(jar, cookie)
      return cookie
    },
  }
}

export class GuestCookies {
  version = 0
  constructor(saved) {
    this.jar = saved?.cookies ? restore(saved) : new CookieJar(undefined, options)
  }
  forURL(url) {
    const address = String(url)
    if (!networkCall(network.cookie_url, address)) return []
    let parsed
    try {
      parsed = new URL(address)
    } catch {
      return []
    }
    const helper = helpers()
    const host = canonicalDomain(helper, parsed.hostname)
    const rawPath = parsed.pathname || '/'
    let path = rawPath
    try { path = decodeURI(rawPath) } catch {}
    const secure = secureUrl(helper, address, parsed.protocol === 'https:' || parsed.protocol === 'wss:')
    const now = Date.now()
    const matched = []
    for (const cookie of storedCookies(this.jar)) {
      if (cookie.hostOnly) {
        if (host !== cookie.domain) continue
      } else if (!domainMatches(helper, host, cookie.domain)) {
        continue
      }
      if (typeof cookie.path === 'string' && !pathMatches(helper, path, cookie.path)) continue
      if (cookie.secure && !secure) continue
      if (cookieExpired(cookie, now)) {
        this.jar.store.removeCookie(cookie.domain, cookie.path, cookie.key, () => {})
        continue
      }
      matched.push(cookie)
    }
    matched.sort(compareCookies)
    const accessed = new Date(now)
    for (const cookie of matched) cookie.lastAccessed = accessed
    return matched
  }
  header(url) {
    return this.forURL(url).map(item => item.cookieString()).join('; ')
  }
  all() {
    return this.jar.serializeSync().cookies.map(item => Cookie.fromJSON(item)).filter(item => item && item.TTL() > 0)
  }
  set(url, lines) {
    if (!lines?.length) return false
    const address = String(url)
    return networkCall(network.cookie_url, address) &&
      networkCall(network.store_cookies, this, lines, storage(this.jar, address))
  }
  remove(item) {
    if (!networkCall(network.removable, item)) return
    this.jar.store.removeCookie(item.domain, item.path, item.key, err => {
      if (!err) networkCall(network.cookies_changed, this)
    })
  }
  clear() {
    this.jar.removeAllCookiesSync()
    networkCall(network.cookies_changed, this)
  }
  save() {
    const saved = this.jar.serializeSync()
    if (networkCall(network.trim_cookies, saved)) this.jar = restore(saved)
    return saved
  }
}

export function responseCookies(headers, url) {
  const address = String(url)
  if (!networkCall(network.cookie_url, address)) return []
  return networkValue(network.response_cookies, headers || {}, storage(new CookieJar(undefined, options), address))
}
