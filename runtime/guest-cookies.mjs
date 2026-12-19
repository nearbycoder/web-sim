import { Cookie, CookieJar } from 'tough-cookie'
import { network, networkCall, networkValue } from './http-protocol.mjs'

const options = { allowSecureOnLocal: false, enforceSecureOriginOnStorage: true }
const restore = saved => CookieJar.deserializeSync({ ...saved, ...options })
const storage = (jar, url) => ({ store: line => jar.setCookieSync(line, url, { ignoreError: true }) })

// Foundation and the asynchronous transport share one jar per guest.
// tough-cookie owns parsing, public suffixes, domain/path matching and expiry.
export class GuestCookies {
  version = 0
  constructor(saved) {
    this.jar = saved?.cookies ? restore(saved) : new CookieJar(undefined, options)
  }
  forURL(url) {
    const address = String(url)
    return networkCall(network.cookie_url, address) ? this.jar.getCookiesSync(address) : []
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
