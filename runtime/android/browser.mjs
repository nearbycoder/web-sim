import { authExpectation, matchesAuthCallback } from '../auth-return.mjs'

// Only the installed image's own VIEW filter may receive a return. The
// browser never navigates to a guest scheme. All external links go through
// the host's confirmation prompt, including links without a return.
export function browserIntent(raw, routes = []) {
  if (!/^https:\/\//i.test(raw) || /[\\\x00-\x20\x7f]/.test(raw) || !URL.canParse(raw)) return
  const url = new URL(raw)
  if (url.username || url.password || url.protocol !== 'https:') return
  const query = url.searchParams
  const request = { type: 'external', url: url.href }
  if (!query.has('redirect_uri')) return { request }

  const target = query.get('redirect_uri')
  if (!target || !URL.canParse(target) || /[\\\x00-\x20\x7f]/.test(target)) return
  const redirect = new URL(target)
  const scheme = redirect.protocol.slice(0,-1)
  if (['http','https'].includes(scheme)) return { request }
  if (['data','file','blob','javascript','about','ftp','ws','wss','intent','content'].includes(scheme) ||
      !redirect.hostname || redirect.username || redirect.password || redirect.port ||
      target !== scheme+'://'+redirect.host+redirect.pathname) return
  for (const field of ['redirect_uri','state','response_type','client_id','code_challenge','code_challenge_method']) {
    if (query.getAll(field).length !== 1 || !query.get(field)) return
  }
  if (query.get('response_type') !== 'code' || query.get('code_challenge_method') !== 'S256') return
  const candidates = routes.filter(route => route.scheme === scheme && route.host === redirect.hostname &&
    (route.path === undefined || route.path === redirect.pathname))
  if (candidates.length !== 1) return
  const activity = candidates[0].activity
  const callback = { scheme, host: redirect.hostname, path: redirect.pathname }
  const expected = authExpectation(url, callback)
  return {
    request: { ...request, type: 'authentication', callback },
    accept(value) {
      if (typeof value !== 'string' || value.length > 8192 || /[\\\x00-\x20\x7f]/.test(value) ||
          !value.startsWith(target+'?') || !URL.canParse(value)) return
      const result = new URL(value)
      if (result.hash || result.searchParams.get('state') !== expected.state ||
          !matchesAuthCallback(expected, value)) return
      return {activity, url: result.href}
    },
  }
}
