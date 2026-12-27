import makeAuth from './wasm/auth.mjs'
import makeAuthReturnCore from './wasm/auth-return-core.mjs'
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

let coreInstance
const core = () => coreInstance ??= makeAuthReturnCore({})
const text = value => value == null ? '' : typeof value === 'string' ? value : String(value)
const href = value => value instanceof URL ? value.href : text(value)
const callbackParts = callback => [
  text(callback?.scheme), text(callback?.host), text(callback?.path),
]
const expectationFlags = expected => {
  let flags = 0
  if (expected?.redirect != null) flags |= 1
  if (expected?.state != null) flags |= 2
  if (expected?.client != null) flags |= 4
  if (expected?.challenge != null) flags |= 8
  if (expected?.needsCode) flags |= 16
  return flags
}
const expectationArgs = expected => [
  text(expected?.provider), text(expected?.redirect), text(expected?.state),
  text(expected?.client), text(expected?.challenge), expectationFlags(expected),
  ...callbackParts(expected?.callback),
]

export const authExpectation = (request, callback) => JSON.parse(
  core().auth_expectation(href(request), ...callbackParts(callback)),
)
export const returnAddress = expected => core().return_address(
  text(expected?.redirect), ...callbackParts(expected?.callback),
)
export const cleanReturnLink = value => core().clean_return_link(text(value))
export const formatReturnLink = (expected, value) => JSON.parse(
  core().format_return_link(...expectationArgs(expected), text(value)),
)
export const readAuthReturn = (expected, value) => JSON.parse(
  core().read_auth_return(...expectationArgs(expected), text(value)),
)
export const matchesAuthCallback = (expected, value) => core().matches_callback(
  ...expectationArgs(expected), text(value),
)
export const canOpen = (destination, auth, callback) => core().can_open_url(
  href(destination), !!auth, text(typeof callback === 'string' ? callback : callback?.scheme),
)
