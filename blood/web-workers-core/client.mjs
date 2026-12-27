// Browser-safe mirror of the BroadcastChannel auth-envelope rules for the
// static return document. That document runs under a CSP that disallows
// WebAssembly, so web/auth-delivery.mjs uses these tiny pure helpers while the
// runtime shell calls the compiled blood/web-workers-core Wasm engine
// (runtime/wasm/web-workers-core.mjs) for the same rules. The Web Sim test
// suite checks both implementations agree.

const STATE_MIN = 16
const STATE_MAX = 2048
const CHANNEL_PREFIX = 'web-sim.auth.v1.'

export function return_path() {
  return '/auth/return.html'
}

export function return_timeout() {
  return 4500
}

export function state_length(state) {
  return typeof state === 'string' ? state.length : 0
}

export function state_valid(state) {
  return typeof state === 'string' && state.length >= STATE_MIN && state.length <= STATE_MAX
}

export function channel_valid(state) {
  return state_valid(state)
}

export function channel_prefix() {
  return CHANNEL_PREFIX
}

export function channel_name(state) {
  return state_valid(state) ? CHANNEL_PREFIX + state : ''
}

export function state_of(query, hash) {
  const strip = (value, marker) => value.startsWith(marker) ? value.slice(1) : value
  const q = typeof query === 'string' ? strip(query, '?') : ''
  const h = typeof hash === 'string' ? strip(hash, '#') : ''
  const states = [
    ...new URLSearchParams(q).getAll('state'),
    ...new URLSearchParams(h).getAll('state'),
  ]
  return states.length === 1 ? states[0] : ''
}

export function receive_allowed(redirect, state, origin, path, needs_code) {
  return !!needs_code && state_valid(state) &&
    typeof redirect === 'string' && typeof origin === 'string' && typeof path === 'string' &&
    redirect === origin + path
}

export function can_receive(redirect, state, origin, path, needs_code) {
  return receive_allowed(redirect, state, origin, path, needs_code)
}

export function delivery_allowed(link_origin, link_path, username, password, state,
  expected_origin, expected_path) {
  return typeof link_origin === 'string' && typeof link_path === 'string' &&
    typeof expected_origin === 'string' && typeof expected_path === 'string' &&
    link_origin === expected_origin && link_path === expected_path &&
    !username && !password && state_valid(state)
}

export function result_envelope(kind, id_is_string, link_is_string) {
  return kind === 'result' && !!id_is_string && !!link_is_string
}

export function delivery_envelope_valid(kind, id_is_string, link_is_string) {
  return result_envelope(kind, id_is_string, link_is_string)
}

export function ack_matches(kind, id, expected_id) {
  return kind === 'received' && typeof id === 'string' && typeof expected_id === 'string' &&
    id === expected_id
}

export function delivery_ack_matches(kind, id, expected_id) {
  return ack_matches(kind, id, expected_id)
}
