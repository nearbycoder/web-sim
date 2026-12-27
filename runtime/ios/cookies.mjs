import { responseCookies } from '../guest-cookies.mjs'
import { network, networkCall } from '../http-protocol.mjs'
import makeCookieBridge from '../wasm/ios-uttype-bridge.mjs'

const cookieRules = makeCookieBridge({})

// Pure matching, expiration and ordering rules live in the Blood bridge. Dates
// cross the guest boundary as seconds from the Foundation epoch, while jars
// stay guest-local.
export function cookieCanonicalDomain(domain) {
  return typeof domain === 'string' ? cookieRules.cookie_canonical_domain(domain) : ''
}

export function cookieDomainMatch(host, domain) {
  return typeof host === 'string' && typeof domain === 'string' &&
    cookieRules.cookie_domain_match(host, domain)
}

export function cookiePathMatch(requestPath, cookiePath) {
  return typeof requestPath === 'string' && typeof cookiePath === 'string' &&
    cookieRules.cookie_path_match(requestPath, cookiePath)
}

export function cookieDefaultPath(path) {
  return typeof path === 'string' ? cookieRules.cookie_default_path(path) : '/'
}

export function cookieSecureURL(url) {
  return typeof url === 'string' && cookieRules.cookie_secure_url(url)
}

export function normalizeCookieSameSite(value) {
  return typeof value === 'string' ? cookieRules.cookie_same_site(value) : ''
}

export function cookieFlagEnabled(value) {
  return value != null && cookieRules.cookie_enabled(String(value))
}

export function cookieExpirySeconds(ms) {
  return Number.isFinite(ms) ? cookieRules.cookie_expiry_seconds(ms) : undefined
}

export function cookieCreatedSince(createdMs, sinceSeconds) {
  return Number.isFinite(createdMs) && Number.isFinite(sinceSeconds) &&
    cookieRules.cookie_created_since(Math.trunc(createdMs), sinceSeconds)
}

export function cookieExpired(cookie, now = Date.now()) {
  if (!cookie || typeof cookie !== 'object') return false
  let flags = 0
  let maxAgeSeconds = 0
  if (cookie.maxAge != null) {
    flags |= 1
    if (cookie.maxAge === 'Infinity') {
      flags |= 2
    } else if (typeof cookie.maxAge !== 'number' || Number.isNaN(cookie.maxAge)) {
      flags |= 4
    } else {
      maxAgeSeconds = cookie.maxAge
    }
  }
  let expiresMs = 0
  if (cookie.expires instanceof Date && Number.isFinite(cookie.expires.getTime())) {
    flags |= 8
    expiresMs = Math.trunc(cookie.expires.getTime())
  }
  let lastAccessedMs = 0
  if (cookie.lastAccessed instanceof Date && Number.isFinite(cookie.lastAccessed.getTime())) {
    flags |= 16
    lastAccessedMs = Math.trunc(cookie.lastAccessed.getTime())
  }
  let creationMs = 0
  if (cookie.creation instanceof Date && Number.isFinite(cookie.creation.getTime())) {
    flags |= 32
    creationMs = Math.trunc(cookie.creation.getTime())
  }
  const nowMs = Number.isFinite(now) ? Math.trunc(now) : Date.now()
  return cookieRules.cookie_expired(flags, maxAgeSeconds, lastAccessedMs,
    creationMs, expiresMs, nowMs)
}

export function compareCookies(a, b) {
  const pathA = typeof a?.path === 'string' ? a.path : ''
  const pathB = typeof b?.path === 'string' ? b.path : ''
  const timeA = a?.creation instanceof Date && Number.isFinite(a.creation.getTime())
    ? Math.trunc(a.creation.getTime()) : 2147483647000
  const timeB = b?.creation instanceof Date && Number.isFinite(b.creation.getTime())
    ? Math.trunc(b.creation.getTime()) : 2147483647000
  const indexA = Number.isFinite(a?.creationIndex) ? Math.trunc(a.creationIndex) : 0
  const indexB = Number.isFinite(b?.creationIndex) ? Math.trunc(b.creationIndex) : 0
  return cookieRules.cookie_compare(pathA, timeA, indexA, pathB, timeB, indexB)
}

export function cookieMessage(vm, name, selector, value, id) {
  const jar = vm.cookies
  let result
  const handled = networkCall(network.cookie_message, {
    value, input: index => id(index), ret: v => { result = vm.ret(v ?? 0) },
    wrap: (kind, v) => vm.object(kind, v), shared: () => vm.sharedObject(name),
    initialize(cookie) {
      const target = vm.x(0)
      vm.objects.get(target).value = cookie
      return target
    },
    member(ref) {
      const cookie = vm.objects.get(ref)?.value ?? ref
      if (typeof cookie?.cookieString === 'function') return cookie
    },
    all: () => jar.all(), forURL: url => jar.forURL(url), store: (url, lines) => jar.set(url, lines),
    remove: cookie => jar.remove(cookie), parse: responseCookies, pair: cookie => cookie.cookieString(),
    persistent: cookie => cookie.isPersistent(), format: v => v instanceof Date ? v.toUTCString() : v,
    createdSince(cookie, date) {
      const created = cookie.creation instanceof Date ? cookie.creation.getTime() : undefined
      return cookieCreatedSince(created, Number(date))
    },
    expiry(cookie) {
      const end = cookie.expiryTime()
      if (Number.isFinite(end)) return cookieExpirySeconds(end)
    },
  }, name, selector)
  return handled ? result : false
}
