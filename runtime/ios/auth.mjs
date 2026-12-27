import { sha256 } from '@noble/hashes/sha2.js'
import { authExpectation, matchesAuthCallback } from '../auth-return.mjs'
export { matchesAuthCallback } from '../auth-return.mjs'
import { Services } from './services.mjs'
import { encodedResource } from './resources.mjs'
import makeStoreKitCore from '../wasm/ios-storekit-core.mjs'

// iOS ASWebAuthenticationSession and Sign in with Apple pure URL/scope/nonce/
// token helpers live in the zero-import Blood core engine.
const core = makeStoreKitCore({})
const text = value => value == null ? '' : String(value)

export function authUrlSupported(url, callbackScheme) {
  return core.auth_url_supported(text(url), text(callbackScheme))
}

export function authCallbackValid(url, scheme, host = '', path = '') {
  return core.auth_callback_valid(text(url), text(scheme), text(host), text(path))
}

export function formatAuthCallbackUrl(scheme, host = '', path = '') {
  return core.auth_callback_url(text(scheme), text(host), text(path))
}

export function authScopeValid(scope) {
  return core.scope_valid(text(scope))
}
export const validAuthScope = authScopeValid

export function normalizeAuthScope(scope) {
  return core.scope_normalize(text(scope))
}

export function authScopeContains(scope, token) {
  return core.scope_contains(text(scope), text(token))
}

export function siwaScopeValid(scope) {
  return core.siwa_scope_valid(text(scope))
}

export function authNonceValid(nonce) {
  return core.nonce_valid(text(nonce))
}
export const validAuthNonce = authNonceValid

export function authNonceStrong(nonce) {
  return core.nonce_strong(text(nonce))
}

export function authNonceMatches(expected, actual) {
  return core.nonce_matches(text(expected), text(actual))
}

export function bearerTokenValid(token) {
  return core.token_valid(text(token))
}
export const validBearerToken = bearerTokenValid

export function formatBearerToken(token) {
  return core.token_format(text(token))
}

export function encodeAuthComponent(value) {
  return core.url_encode_component(text(value))
}

export function decodeAuthComponent(value) {
  return core.url_decode_component(text(value))
}

export function formatSiwaAuthorizationUrl({
  clientId,
  redirectUri,
  scope = 'name email',
  state = '',
  nonce = '',
} = {}) {
  return core.siwa_authorization_url(
    text(clientId), text(redirectUri), text(scope), text(state), text(nonce),
  )
}
export const formatSiwaUrl = formatSiwaAuthorizationUrl

export function validSiwaAuthorizationUrl(url) {
  return core.siwa_authorization_valid(text(url))
}
export const siwaUrlValid = validSiwaAuthorizationUrl

export function authQueryParam(url, key) {
  return core.auth_query_param(text(url), text(key))
}

export function authErrorCode(url) {
  return core.auth_error_code(text(url))
}

export function validAuthResponse(url, expectedState = '') {
  return core.auth_response_valid(text(url), text(expectedState))
}

export function authUrlHasResult(url) {
  return core.auth_url_has_result(text(url))
}

export function validJsonObject(value) {
  return core.jws_json_object_valid(text(value))
}

export function decodeBase64Url(textValue) {
  const length = core.base64url_decode(text(textValue))
  if (!(length > 0)) return new Uint8Array(0)
  return core.bytes.slice(0, length)
}

// All handles here are scoped to the same guest Foundation invocation.
// Platform hashing and randomness stay with their existing implementations.
export function authHost(g,pin,get) {
  return {
    authentication_expectation:(url,callback)=>pin(authExpectation(get(url),get(callback))),
    authentication_request:(url,callback,headers,ephemeral)=>pin(g.options.authenticate?.({
      url:get(url),callback:get(callback),headers:get(headers),ephemeral})),
    authentication_valid:(waiter,url)=>matchesAuthCallback(get(waiter),get(url)),
    authentication_wait:(waiter,id)=>Object.assign(g.waiters.at(-1),get(waiter),{request:get(id)}),
    sized_type:(name,size)=>g.frameworkType(get(name),0,size||undefined),
    data_regs:i=>pin(g.data(g.reg(i),g.reg(i+1))),
    data_at:p=>pin(g.data(g.word(p),g.word(p+8))),
    call_buffer:(pc,start,end)=>g.reg(21,g.call(pc,{0:start,1:end,8:g.x(8),20:g.x(1),21:0})[8]),
    random_guest:(p,n)=>g.write(p,crypto.getRandomValues(new Uint8Array(n))),
    base64_string:(i,width,newline)=>pin(encodedResource(get(i),width,newline)),
    sha_new:()=>pin(sha256.create()),
    sha_update:(state,data)=>pin(get(state).clone().update(get(data))),
    sha_digest:state=>pin(get(state).clone().digest()),
  }
}

export class Auth extends Services {
  cast() {
    if(!this.foundation.run('cast_error',this.ptr(this.x(1)),this.x(3),this.x(0)))return super.cast()
  }
  injectAuthentication(ref,dest) {return this.foundation.run('inject_authentication',ref,dest)}
  authResponse(waiter,reply) {return this.foundation.value('auth_response',waiter,reply)}
}
