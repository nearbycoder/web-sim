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
