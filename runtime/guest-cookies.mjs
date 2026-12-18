import {Cookie,CookieJar} from 'tough-cookie'

const options={allowSecureOnLocal:false,enforceSecureOriginOnStorage:true}
const maxCookies=180

// Each app owns this container. Foundation's synchronous cookie APIs and the
// asynchronous HTTP transport share it. No document cookies are accessed.
export class GuestCookies {
  version=0
  constructor(saved) {
    this.jar=saved?.cookies?CookieJar.deserializeSync({...saved,...options}):new CookieJar(undefined,options)
  }
  forURL(url) {
    if(!URL.canParse(url)||!/^https?:/.test(String(url)))return []
    return this.jar.getCookiesSync(String(url))
  }
  header(url) {
    return this.forURL(url).map(item=>item.cookieString()).join('; ')
  }
  all() {
    return this.jar.serializeSync().cookies.map(item=>Cookie.fromJSON(item)).filter(item=>item&&item.TTL()>0)
  }
  set(url,lines) {
    if(!lines?.length||!URL.canParse(url)||!/^https?:/.test(String(url)))return false
    let dirty=false
    for(const line of lines) {
      if(typeof line!=='string'||line.length>4096)continue
      if(this.jar.setCookieSync(line,String(url),{ignoreError:true}))dirty=true
    }
    if(dirty)this.version++
    return dirty
  }
  remove(item) {
    if(!item?.domain||!item.path||!item.key)return
    this.jar.store.removeCookie(item.domain,item.path,item.key,err=>{if(!err)this.version++})
  }
  clear() {
    this.jar.removeAllCookiesSync()
    this.version++
  }
  save() {
    const saved=this.jar.serializeSync()
    if(saved.cookies.length>maxCookies) {
      saved.cookies=saved.cookies.slice(-maxCookies)
      this.jar=CookieJar.deserializeSync({...saved,...options})
    }
    return saved
  }
}

// Only split before a new cookie name. Expires contains a comma, and values
// and extensions may contain equals signs.
export function responseCookies(headers,url) {
  const input=Object.entries(headers||{}).filter(([k])=>k.toLowerCase()==='set-cookie')
    .flatMap(([,value])=>Array.isArray(value)?value:[value])
    .flatMap(value=>String(value).split(/,\s*(?=[!#$%&'*+\-.^_`|~\w]+=)/))
  if(!input.length||!URL.canParse(url)||!/^https?:/.test(String(url)))return []
  const scratch=new CookieJar(undefined,options)
  return input.flatMap(line=>{
    const cookie=line.length<=4096&&scratch.setCookieSync(line,String(url),{ignoreError:true})
    return cookie?[cookie]:[]
  })
}
