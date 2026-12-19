import { responseCookies } from '../guest-cookies.mjs'
import { network, networkCall } from '../http-protocol.mjs'

// The VM owns Objective-C object references. Dates cross this boundary as
// fractional seconds from the Foundation epoch, and jars stay guest-local.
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
    createdSince: (cookie, date) => cookie.creation?.getTime() >= (Number(date) + 978307200) * 1000,
    expiry(cookie) {
      const end = cookie.expiryTime()
      if (Number.isFinite(end)) return end / 1000 - 978307200
    },
  }, name, selector)
  return handled ? result : false
}
