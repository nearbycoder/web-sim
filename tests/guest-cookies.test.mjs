import test from 'node:test'
import assert from 'node:assert/strict'
import { GuestCookies, responseCookies } from '../runtime/guest-cookies.mjs'
import { createTransport } from '../web/transport.mjs'
import { pack, unpack } from '../runtime/http-protocol.mjs'
import { cookieMessage } from '../runtime/ios/cookies.mjs'

const url='https://example.test/app/current'
const cookies=['a=public; Secure; HttpOnly; Path=/; Expires=Wed, 31 Dec 2036 23:59:59 GMT','b=internal; Path=/app']
test('Foundation parses multiple response cookies including expiration commas and ignores foreign domains',()=>{
  const parsed=responseCookies({'Set-Cookie':[...cookies,'c=no; Domain=unrelated.test'].join(', ')},url)
  assert.deepEqual(parsed.map(c=>c.key),['a','b'])
  assert.equal(parsed[0].secure,true)
  assert.equal(parsed[0].httpOnly,true)
  assert.equal(parsed[0].expires.getUTCFullYear(),2036)
  const jar=new GuestCookies()
  jar.set(url,parsed.map(c=>c.toString()))
  assert.equal(jar.header(url),'b=internal; a=public')
  assert.equal(jar.header('http://example.test/app/'),'b=internal')
  assert.equal(jar.header('https://other.example.test/app/'),'')
  jar.remove(parsed[1])
  assert.equal(jar.all().length,1)
  jar.set(url,['a=; Secure; Path=/; Max-Age=0'])
  assert.equal(jar.header(url),'')
  assert.deepEqual(jar.all(),[])
})

test('guest storage can persist a cookie dictionary and rebuild an NSHTTPCookie',()=>{
  const cookie=responseCookies({'set-cookie':cookies[0]},url)[0]
  const vm={cookies:new GuestCookies(),ret:v=>v,object:(name,value)=>({name,value})}
  const props=cookieMessage(vm,'NSHTTPCookie','properties',cookie).value
  assert.equal(props.Expires.getUTCFullYear(),2036)
  const restored=cookieMessage(vm,'NSHTTPCookie','cookieWithProperties:',undefined,()=>props)
  cookieMessage(vm,'NSHTTPCookieStorage','setCookie:',undefined,()=>restored.value)
  assert.equal(vm.cookies.header(url),'a=public')
  cookieMessage(vm,'NSHTTPCookieStorage','deleteCookie:',undefined,()=>restored.value)
  assert.equal(vm.cookies.header(url),'')
})

test('URLSession and the guest cookie API see the same jar across responses and reload',async t=>{
  const jar=new GuestCookies(),logs=[]
  let seen,saved
  const request=createTransport({app:{},profile:'test',cookieStore:jar,store:{async save(values){saved=values.cookies}},
    log:(...args)=>logs.push(args),
    async fetcher(_path,init) {
      seen=unpack(init.body).headers.cookie
      return new Response(pack({status:200,headers:{},cookies}))
    }})
  t.after(()=>request.close())
  const response=await request({url})
  assert.equal(seen,undefined)
  assert.deepEqual(response.cookies,cookies)
  assert.equal(jar.header(url),'b=internal; a=public')
  assert.equal(new GuestCookies(saved).header(url),jar.header(url))
  jar.remove(jar.forURL(url)[0])
  await request({url})
  assert.equal(seen,'a=public')
  assert.doesNotMatch(JSON.stringify(logs),/public|internal|example\.test|HttpOnly/)
})

test('combined fields keep comma-bearing values, Unicode whitespace and per-cookie limits', () => {
  const first = 'alpha=one,two; Expires=Wed, 31 Dec 2036 23:59:59 GMT'
  const combined = first + ',\u2003next+part=two=more; Path=/app, huge=' + 'x'.repeat(70000) + ',\tlast=three'
  const list = responseCookies({ 'sEt-CooKie': [combined, 'four=4'], 'Set-Cookie': 'five=5' }, url)
  assert.deepEqual(list.map(c => c.cookieString()), ['alpha=one,two', 'next+part=two=more', 'last=three', 'four=4', 'five=5'])
  assert.equal(list[0].expires.getUTCFullYear(), 2036)
  assert.equal(list[1].path, '/app')
  assert.deepEqual(responseCookies({ 'Set-Cookie': combined }, 'file:///local'), [])
  // A token-like suffix without "=" cannot start a cookie.
  assert.equal(responseCookies({ 'Set-Cookie': 'a=one,maybe next=2' }, url).length, 1)
})

test('the guest tracks successful batches once and persists the newest 180 cookies in jar format', () => {
  const jar = new GuestCookies()
  assert.equal(jar.set(url, [42, null, 'invalid', 'b=' + 'x'.repeat(4095), 'bad=1; Domain=elsewhere.test']), false)
  assert.equal(jar.set('https://', ['bad=1']), false)
  assert.equal(jar.set('file:///local', ['bad=1']), false)
  assert.equal(jar.version, 0)
  assert.equal(jar.set(url, ['a=' + 'x'.repeat(4094)]), true)
  assert.equal(jar.header(url).length, 4096)
  jar.set(url, Array.from({ length: 181 }, (_, i) => 'item' + i + '=1'))
  assert.equal(jar.version, 2)
  const saved = structuredClone(jar.save())
  assert.equal(saved.cookies.length, 180)
  assert.equal(saved.cookies[0].key, 'item1')
  assert.equal(saved.cookies.at(-1).key, 'item180')
  assert.deepEqual(jar.all().map(c => c.key), new GuestCookies(saved).all().map(c => c.key))
  assert.equal(jar.version, 2)
  jar.remove({ key: 'missing' })
  assert.equal(jar.version, 2)
  jar.clear()
  assert.equal(jar.version, 3)
  assert.deepEqual(jar.all(), [])
})

test('Foundation cookie selectors wrap references, preserve domain scope and share storage', () => {
  const objects = new Map()
  const vm = {
    cookies: new GuestCookies(), objects, x: () => 100, ret: v => v, sharedObject: () => 99,
    object(name, value) {
      const ref = objects.size + 1
      objects.set(ref, { name, value })
      return ref
    },
  }
  const send = (name, selector, receiver, ...args) => cookieMessage(vm, name, selector, receiver, i => args[i - 2])
  const storage = (selector, ...args) => send('NSHTTPCookieStorage', selector, undefined, ...args)
  const message = (selector, ...args) => send('NSHTTPCookie', selector, undefined, ...args)
  const get = ref => objects.get(ref).value
  const props = { Name: 'scope', Value: '', Domain: '.example.test', Path: '/app',
    Secure: 'yEs', HttpOnly: 1, SameSite: 'Lax', 'Max-Age': 600 }
  const cookie = get(message('cookieWithProperties:', props))
  const field = selector => send('NSHTTPCookie', selector, cookie)
  assert.equal(get(field('name')), 'scope')
  assert.equal(get(field('value')), '')
  assert.equal(get(field('domain')), '.example.test')
  assert.equal(get(field('path')), '/app')
  assert.equal(field('isHTTPOnly'), 1)
  assert.equal(field('isSecure'), 1)
  assert.equal(field('isSessionOnly'), 0)
  assert.ok(Number.isFinite(get(field('expiresDate'))))
  assert.deepEqual(get(field('properties')), { ...props, Secure: 'TRUE', HttpOnly: 'TRUE',
    SameSite: 'lax', 'Max-Age': '600', Version: '0' })
  assert.equal(message('cookieWithProperties:', { ...props, Domain: 'invalid/path' }), 0)
  assert.equal(message('cookieWithProperties:', { ...props, Value: null }), 0)
  objects.set(100, { name: 'NSHTTPCookie' })
  assert.equal(message('initWithProperties:', props), 100)
  assert.equal(get(100).key, 'scope')
  assert.equal(storage('sharedHTTPCookieStorage'), 99)
  const refs = get(message('cookiesWithResponseHeaderFields:forURL:', { 'Set-Cookie': cookies }, url))
  assert.equal(refs.length, 2)
  assert.ok(refs.every(id => objects.get(id).name === 'NSHTTPCookie'))
  assert.deepEqual(get(message('requestHeaderFieldsWithCookies:', [...refs, 0, {}, cookie])), {
    Cookie: 'a=public; b=internal; scope=',
  })
  assert.deepEqual(get(message('requestHeaderFieldsWithCookies:', null)), {})
  storage('setCookies:forURL:mainDocumentURL:', [...refs, 0, cookie], url)
  assert.equal(get(storage('cookies')).length, 3)
  assert.equal(get(storage('cookiesForURL:', 'https://child.example.test/app/')).length, 1)
  assert.equal(vm.cookies.header('http://child.example.test/app/'), '')
  const session = get(refs[1])
  assert.equal(send('NSHTTPCookie', 'isSessionOnly', session), 1)
  assert.equal(send('NSHTTPCookie', 'expiresDate', session), 0)
  storage('removeCookiesSinceDate:', Date.now() / 1000 - 978307200 + 3600)
  assert.equal(vm.cookies.all().length, 3)
  storage('removeCookiesSinceDate:', 0)
  assert.equal(vm.cookies.all().length, 0)
  assert.equal(field('notACookieSelector'), false)
  assert.equal(storage('notAStorageSelector'), false)
})
