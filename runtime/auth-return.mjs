import makeAuth from './wasm/auth.mjs'
import { oilRefs } from './oil-refs.mjs'

const { refs, pin, access, methods, call: authCall, value: authValue } = oilRefs()
export { authCall, authValue }

let instance
export function authRules() {
  return instance ??= makeAuth({
    ...access, ...methods,
    parse_url: i => URL.canParse(refs[i]) ? pin(new URL(refs[i])) : 0,
    url_fields: i => {
      const url = refs[i], values = new URLSearchParams(url.search)
      for (const [k, v] of new URLSearchParams(url.hash.slice(1))) values.append(k, v)
      return pin(values)
    },
    param_keys: i => pin([...new Set(refs[i].keys())]),
    decode_uri: i => { try { return pin(decodeURIComponent(refs[i])) } catch { return 0 } },
    text_index: (i, s, from) => { const pos = refs[i].indexOf(s, from); return pos < 0 ? refs[i].length : pos },
  })
}

export const authExpectation = (request, callback) => authValue(authRules().auth_expectation, new URL(request), callback)
export const returnAddress = expected => authValue(authRules().return_address, expected)
export const cleanReturnLink = text => authValue(authRules().clean_return_link, text)
export const formatReturnLink = (expected, text) => authValue(authRules().format_return_link, expected, text)
export const readAuthReturn = (expected, text) => authValue(authRules().read_auth_return, expected, text)
export const matchesAuthCallback = (expected, value) => authCall(authRules().matches_callback, expected, value)
export const canOpen = (destination, auth, callback) => authCall((d, c) => authRules().can_open_url(d, auth, c), destination, callback)
