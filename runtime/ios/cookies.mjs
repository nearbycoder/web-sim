import {responseCookies} from '../guest-cookies.mjs'

function properties(cookie) {
  const values={Name:cookie.key,Value:cookie.value,Domain:cookie.hostOnly?cookie.domain:'.'+cookie.domain,
    Path:cookie.path,Version:'0'}
  if(cookie.secure)values.Secure='TRUE'
  if(cookie.httpOnly)values.HttpOnly='TRUE'
  if(cookie.sameSite)values.SameSite=cookie.sameSite
  if(cookie.maxAge!=null)values['Max-Age']=String(cookie.maxAge)
  if(cookie.expires instanceof Date)values.Expires=cookie.expires
  return values
}

function fromProperties(props) {
  if(!props?.Name||props.Value==null||!props.Domain)return
  const secure=/^(true|yes|1)$/i.test(props.Secure)
  const host=String(props.Domain).replace(/^\./,'')
  if(!/^[a-z\d.-]+$/i.test(host))return
  const url=(secure?'https':'http')+'://'+host+'/'
  let line=props.Name+'='+props.Value+'; Path='+(props.Path||'/')
  if(props.Domain.startsWith('.'))line+='; Domain='+host
  if(secure)line+='; Secure'
  if(/^(true|yes|1)$/i.test(props.HttpOnly))line+='; HttpOnly'
  for(const key of ['SameSite','Expires','Max-Age'])if(props[key]!=null)
    line+='; '+key+'='+(props[key] instanceof Date?props[key].toUTCString():props[key])
  return responseCookies({'set-cookie':line},url)[0]
}

// URLSession and NSHTTPCookieStorage share one per-guest jar. Foundation's
// NSArray contains guest object references, never worker objects or globals.
export function cookieMessage(vm,name,selector,value,id) {
  const jar=vm.cookies
  const object=cookie=>vm.object('NSHTTPCookie',cookie)
  const list=cookies=>vm.ret(vm.object('NSArray',cookies.map(object)))
  const members=items=>Array.isArray(items)?items.map(item=>vm.objects.get(item)?.value??item)
    .filter(c=>c?.key&&c.domain&&typeof c.cookieString==='function'):[]
  const string=text=>vm.ret(text==null?0:vm.object('NSString',text))
  const address=cookie=>(cookie.secure?'https':'http')+'://'+cookie.domain+(cookie.path||'/')
  if(name==='NSHTTPCookieStorage') {
    switch(selector) {
      case 'sharedHTTPCookieStorage':return vm.ret(vm.sharedObject(name))
      case 'cookiesForURL:':return list(jar.forURL(id(2)))
      case 'cookies':return list(jar.all())
      case 'setCookies:forURL:mainDocumentURL:':
        jar.set(id(3),members(id(2)).map(cookie=>cookie.toString()))
        return
      case 'setCookie:':{
        const cookie=id(2)
        if(cookie?.domain)jar.set(address(cookie),[cookie.toString()])
        return
      }
      case 'deleteCookie:':jar.remove(id(2));return
      case 'removeCookiesSinceDate:':{
        const since=(Number(id(2))+978307200)*1000
        for(const cookie of jar.all())if(cookie.creation?.getTime()>=since)jar.remove(cookie)
        return
      }
    }
  }
  if(name==='NSHTTPCookie') {
    switch(selector) {
      case 'cookiesWithResponseHeaderFields:forURL:':return list(responseCookies(id(2),id(3)))
      case 'requestHeaderFieldsWithCookies:':{
        const fields=members(id(2)).map(cookie=>cookie.cookieString()).join('; ')
        return vm.ret(vm.object('NSDictionary',fields?{Cookie:fields}:{}))
      }
      case 'properties':return vm.ret(vm.object('NSDictionary',properties(value)))
      case 'cookieWithProperties:':case 'initWithProperties:':{
        const cookie=fromProperties(id(2))
        if(!cookie)return vm.ret(0)
        if(selector==='cookieWithProperties:')return vm.ret(object(cookie))
        vm.objects.get(vm.x(0)).value=cookie
        return vm.ret(vm.x(0))
      }
      case 'name':return string(value.key)
      case 'value':return string(value.value)
      case 'domain':return string(value.hostOnly?value.domain:'.'+value.domain)
      case 'path':return string(value.path)
      case 'isHTTPOnly':return vm.ret(+!!value.httpOnly)
      case 'isSecure':return vm.ret(+!!value.secure)
      case 'isSessionOnly':return vm.ret(+!value.isPersistent())
      case 'expiresDate':{
        const end=value.expiryTime()
        return vm.ret(Number.isFinite(end)?vm.object('NSDate',end/1000-978307200):0)
      }
    }
  }
  return false
}
