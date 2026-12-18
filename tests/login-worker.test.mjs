import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import 'fake-indexeddb/auto'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import {byId,metrics} from '../runtime/devices.mjs'
import {pack,unpack} from '../runtime/http-protocol.mjs'
import {authExpectation,readAuthReturn} from '../runtime/auth-return.mjs'
import {unpackIPA} from '../runtime/ios/package.mjs'
import {loadOil} from '../runtime/ios/oil.mjs'
import {Views} from '../runtime/ios/views.mjs'
import {openAppStorage} from '../web/storage.mjs'

// The fixture is the app's own offline response set, in memory. The gateway
// is replaced before the worker is imported. This never visits a provider.
const ipa=process.env.WEB_SIM_TEST_DEMO_IPA
test('staging picker → manual return → worker HTTP envelope → guest session → reload and reset',
  {skip:!ipa,timeout:60000},async t=>{
  const {app,binary,resources}=await unpackIPA(await readFile(ipa))
  const profile=crypto.randomUUID(),display=metrics(byId.get('iphone-18-pro'))
  const options={app,profile,display,bundle:app.bundle,resources,permissions:{notifications:'denied'}}
  const store=await openAppStorage(profile,app)
  const replies=new Map(),wasm=await readFile('public/ios.wasm')
  const fixture=new Views(await MUnicorn(),binary,{...options,oil:await loadOil(wasm),request:()=>({error:-1009})})
  const realProtocol=fixture.protocolResponse.bind(fixture)
  fixture.protocolResponse=(r,...args)=>{
    const response=realProtocol(r,...args)
    if(response?.body)replies.set(new URL(fixture.property(r.url)).pathname,response)
    return response
  }
  try{
    fixture.launch(app.bundle)
    fixture.advance()
    const demo=fixture.tree.flatMap(v=>v.elements).find(e=>e.children?.some(n=>/Try demo/i.test(n.text)))
    fixture.activate(demo.action)
  }finally{fixture.close()}
  assert.ok(replies.size>3)

  const logs=[],observed=[]
  let frame,auth,error,signal,exchanges=0,signIns=0,verified=false
  const mock={
    importScripts(){},MUnicorn,onmessage:undefined,
    postMessage(message){
      const value=structuredClone(message)
      if(value.type==='authentication'){auth=value;signIns++}
      if(value.type==='error')error=value
      if(value.type==='frame')frame=value
      logs.push(JSON.stringify([value.events,value.diagnostics]))
      signal?.()
    },
    async fetch(endpoint,init){
      if(endpoint==='/ios.wasm')return new Response(wasm)
      if(endpoint!=='/api/http')throw new Error('Unexpected external request')
      const {url,method,body,headers}=unpack(init.body)
      const path=new URL(url).pathname
      if(path.endsWith('/mobile-session')){
        exchanges++
        const {code,code_verifier}=JSON.parse(new TextDecoder().decode(body))
        const params=new URL(auth.url).searchParams
        verified=method==='POST'&&code==='offline-fixture'&&params.get('code_challenge_method')==='S256'&&
          createHash('sha256').update(code_verifier).digest('base64url')===params.get('code_challenge')
        return new Response(pack({status:200,headers:{'content-type':'application/json'},
          cookies:['fixture=local-cookie-only; Secure; HttpOnly; Path=/']},new TextEncoder().encode('{}')))
      }
      observed.push(headers.cookie?.includes('fixture=local-cookie-only')??false)
      const reply=replies.get(path)
      if(reply)return new Response(pack({status:reply.status,headers:reply.headers||{}},reply.body))
      return new Response(pack({error:-1009}))
    },
  }
  for(const [key,value] of Object.entries(mock)){
    const old=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{value,writable:true,configurable:true})
    t.after(()=>old?Object.defineProperty(globalThis,key,old):Reflect.deleteProperty(globalThis,key))
  }
  await import('../web/ios-worker.mjs')
  const send=async(type,payload)=>{
    await globalThis.onmessage({data:structuredClone({type,...payload})})
    assert.ok(!error,'worker failed to apply an offline response')
  }
  const waitFor=async predicate=>{
    if(predicate())return
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('Missing offline login frame')),12000)
      signal=()=>{
        if(!error&&!predicate())return
        signal=undefined
        clearTimeout(timer)
        if(error)reject(new Error('Worker login failed with '+error.reason))
        else resolve()
      }
    })
  }
  const controls=()=>frame.tree.flatMap(v=>v.elements)
  const signIn=()=>controls().find(n=>n.children?.some(c=>/Sign in with/i.test(c.text)))?.action
  const sessions=()=>frame.tree.some(v=>v.type==='SessionRow')
  await send('start',{options,program:binary})
  const staging=controls().find(e=>e.kind==='picker')?.children?.find(n=>n.text==='Staging')
  assert.ok(staging?.action)
  await send('action',{id:staging.action})
  await send('action',{id:signIn()})
  const request=new URL(auth.url)
  assert.match(request.host,/staging/)
  const expected=authExpectation(request,auth.callback)
  const page=new URL(request)
  page.pathname='/auth/continue'
  page.hash=':~:text=any-words'
  assert.equal(readAuthReturn(expected,page.href).problem,'page')
  await send('configuration',{dark:true})
  await send('resize',{display:metrics(byId.get('iphone-duo'),true)})
  assert.equal(signIns,1)
  page.searchParams.set('code','offline-fixture')
  const result=readAuthReturn(expected,page.href)
  assert.ok(result.url)
  await send('authentication',{id:auth.id,url:result.url})
  await waitFor(sessions)
  assert.ok(verified&&observed.length>=3&&observed.every(Boolean))
  const saved=await store.load(['cookies','keychain'])
  assert.ok(saved.cookies.cookies.length>0&&saved.keychain.length>0)
  observed.length=0
  await send('restart')
  await waitFor(sessions)
  assert.ok(observed.length>0&&observed.every(Boolean))
  assert.equal(exchanges,1)
  assert.equal(signIns,1)
  await send('clear')
  assert.ok(signIn())
  await assert.rejects(store.load(['cookies','keychain']),/storage was reset/)
  const fresh=await openAppStorage(profile,app)
  assert.deepEqual(await fresh.load(['cookies','keychain']),{cookies:[],keychain:[]})
  for(const line of logs)for(const value of [auth.url,result.url,expected.state,expected.challenge,'offline-fixture','local-cookie-only'])
    assert.ok(!line.includes(value),'Unexpected authentication data in worker events')
})
