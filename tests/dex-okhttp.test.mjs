import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setImmediate, setTimeout } from 'node:timers/promises'
import { rootCertificates } from 'node:tls'
import test from 'node:test'
import { openDex } from '../runtime/android/dex.mjs'
import { publicIssuers } from '../runtime/android/issuers.mjs'
import { dexProgram, readClassResource, unpackAPK } from '../runtime/android/package.mjs'
import { byId, metrics } from '../runtime/devices.mjs'
import { pack, unpack, network, networkCall } from '../runtime/http-protocol.mjs'

test('only OkHttp GET responses use the 1 MiB cap, with the same status, URL and header checks',()=>{
  function deliver(size,large,overrides={}) {
    const reply = {url:'https://example.test/body',headers:{},status:200,body:new Uint8Array(size),...overrides}
    let count = 0
    const code = networkCall((r,h)=>network.android_deliver(r,true,true,large,h),reply,{
      response(){count++},header(){count++},complete(){count++},
    })
    assert.equal(count,code ? 0 : 2)
    return code
  }
  assert.equal(deliver(32768,false),0)
  assert.equal(deliver(32769,false),1021)
  assert.equal(deliver(1048576,true),0)
  assert.equal(deliver(1048577,true),1021)
  assert.equal(deliver(131072,true,{status:199}),1009)
  assert.equal(deliver(131072,true,{url:'http://example.test/'}),1009)
  assert.equal(deliver(131072,true,{headers:{long:'a'.repeat(8193)}}),1021)
})

// The optional standalone Activity links with the original library DEXes
// in a new VM. It never modifies the APK or runs either app's launcher.
// Build tests/dex-okhttp/Probe.java with javac -source 8 -target 8 against
// android-35/android.jar, then D8 --min-api 28 only okhttp3/Probe*.class.
// Set WEB_SIM_TEST_OKHTTP_DEX to that classes.dex and run read-only.
const apk = process.env.WEB_SIM_TEST_THUMB_APK
const probe = process.env.WEB_SIM_TEST_OKHTTP_DEX
const fixture = {skip:apk && probe ? false : 'Needs the standalone probe DEX and pinned Thumb debug APK',timeout:30000}
const display = metrics(byId.get('pixel-7'))
let library
async function load() {
  assert.equal(process.permission?.has('net'),false)
  assert.equal(process.permission.has('fs.write'),false)
  const {binary} = await unpackAPK(new Uint8Array(await readFile(apk)))
  const dex = dexProgram(binary,{density:display.dpi,dark:false,strings:new Map()})
  const hash = createHash('sha256')
  for (const image of dex) hash.update(image)
  assert.equal(hash.digest('hex'),'8b04d77f5018e03e3d31e6f4228fdc639566d55d78ea2b45416adb8de8b379c4')
  return {dex:[new Uint8Array(await readFile(probe)),...dex],archive:binary}
}
const reply = (body='héllo ✓',status=206)=>new Response(pack({
  status,headers:{'content-type':'text/plain; charset=utf-8','x-sample':'via-host'},
},Buffer.from(body)))
async function prepare(t,activity,{fetcher,online=true,android,issuers,verifiedBaseConfig}={}) {
  const {dex,archive} = await (library ??= load())
  const labels = [], actions = [], packets = [], signals = [], controls = []
  let external = 0
  t.mock.method(globalThis,'fetch',()=>{ external++; throw new Error('Unexpected fetch') })
  const update = action=>actions.push(action)
  const guest = openDex(dex,{
    bundle:'example.validation',title:'Probe',android:{
      activity:'okhttp3.Probe$'+activity,target:35,internet:true,permissions:['android.permission.INTERNET'],
      networkSecurityConfig:false,...android,
    },
  },{
    measure:(s,n)=>s.length*n/2,box(){},control:(id,label,x,y,w,h)=>controls.push({x,y,w,h}),
    label:s=>labels.push(s),
  },undefined,{
    profile:'offline',update,verifiedBaseConfig,
    issuers:issuers ?? publicIssuers(rootCertificates).map(value=>Buffer.from(value,'base64')),
    store:{async load(){return {cookies:[]}},async save(){}},
    async fetcher(path,init) {
      const packet = unpack(init.body)
      packets.push(packet)
      signals.push(init.signal)
      return fetcher ? fetcher(packet,init.signal) : reply()
    },
  },undefined,{update,classResource:path=>readClassResource(archive,path)})
  t.after(()=>{guest.close();assert.equal(external,0)})
  const draw = ()=>{
    labels.length = controls.length = 0
    guest.render()
    return labels.join('')
  }
  return {
    guest,packets,signals,draw,actions,
    start(){guest.connectivity(online,online);guest.configure(display,false)},
    click(){
      draw()
      const {x,y,w,h} = controls[0]
      for (const phase of [0,1]) guest.pointer(phase,x+w/2,y+h/2)
    },
    async settle() {
      for (let i=0;i<40;i++) {
        await setImmediate()
        for (const action of actions.splice(0)) action()
        if (guest.wakeDelay()===1) guest.wake()
        if (i>3 && !actions.length && draw()!=='cancel') break
      }
      return draw()
    },
  }
}
for (const activity of ['Sync','Async']) {
  test('OkHttp '+activity+' returns guest status, headers and UTF-8 text through the original interceptor',fixture,async t=>{
    const run = await prepare(t,activity)
    run.start()
    assert.equal(await run.settle(),'1/1/1/206/via-host/héllo ✓')
    assert.equal(run.packets.length,1)
    const [packet] = run.packets
    assert.equal(packet.method,'GET')
    assert.equal(packet.url,'https://example.test/path?a=1')
    assert.equal(packet.headers['x-guest'],'from-interceptor')
  })
}
test('the guest application interceptor can reject the response before the callback',fixture,async t=>{
  const run = await prepare(t,'Guard')
  run.start()
  assert.equal(await run.settle(),'failure/1/false/guest rejected response')
  assert.equal(run.packets.length,1)
})
test('one MiB passes through the packed stream to the guest byteStream reader',fixture,async t=>{
  const bytes = Uint8Array.from({length:1048576},(_,i)=>i)
  const run = await prepare(t,'Stream',{fetcher:()=>reply(bytes,200)})
  run.start()
  assert.equal(await run.settle(),'stream/1048576')
  assert.equal(run.packets.length,1)
})
for (const [name,activity,options,expected,count] of [
  ['main thread','Main',{},'main',0],
  ['cancel before enqueue','CancelBefore',{},/^failure\/1\/true\//,0],
  ['connectivity disabled','Async',{online:false},/^failure\/1\/false\//,0],
  ['HTTP rejected','NoHttp',{},/^failure\/1\/false\//,0],
  ['oversized response','Async',{fetcher:()=>reply(new Uint8Array(1048577))},/^failure\/1\/false\/HTTPS response exceeds/,1],
  ['gateway TLS failure','Async',{fetcher:()=>new Response(pack({error:-1200}))},'failure/1/false/tls',1],
  ['empty 204 response','Async',{fetcher:()=>reply('',204)},'1/1/1/204/via-host/',1],
  ['invalid non-empty 204 response','Async',{fetcher:()=>reply('bad',204)},'failure/1/false/HTTPS request failed',1],
  ['invalid non-empty 205 response','Async',{fetcher:()=>reply('bad',205)},'failure/1/false/HTTPS request failed',1],
  ['HTTP errors still return a response','Async',{fetcher:()=>reply('missing',404)},'1/1/1/404/via-host/missing',1],
]) {
  test('OkHttp '+name,fixture,async t=>{
    const run = await prepare(t,activity,options)
    run.start()
    const value = await run.settle()
    if (expected instanceof RegExp) assert.match(value,expected)
    else assert.equal(value,expected)
    assert.equal(run.packets.length,count)
  })
}
for (const [name,reason] of [
  ['NoDns',/DNS/],['NoVerifier',/hostname verifier/],['NoPins',/certificate pins/],
  ['NoNetworkInterceptor',/network interceptors/],['NoRedirectPolicy',/redirect/],['NoHead',/ordinary OkHttp GET/],
  ['NoHost',/request header/],['NoEncoding',/request header/],['NoAuthorization',/credential header/],
  ['NoDuplicate',/Repeated HTTPS request headers/],['NoOverflow',/header count/],
]) {
  test('OkHttp rejects '+name+' before the gateway',fixture,async t=>{
    const run = await prepare(t,name)
    assert.throws(run.start,reason)
    await setImmediate()
    assert.equal(run.packets.length,0)
  })
}

for (const [name,options] of [
  ['manifest without INTERNET',{android:{internet:false,permissions:[]}}],
  ['unverified network security configuration',{android:{networkSecurityConfig:true},verifiedBaseConfig:false}],
  ['no supported platform issuers',{issuers:[]}],
]) {
  test('OkHttp refuses '+name,fixture,async t=>{
    const run = await prepare(t,'Async',options)
    assert.throws(run.start,/TLS provider|system issuer|HTTPS transport/)
    await setImmediate()
    assert.equal(run.packets.length,0)
  })
}

function pendingReply(_packet,signal) {
  return new Promise((_,reject)=>{
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true})
  })
}
async function awaitRequests(run,n) {
  for (let i=0;i<50 && run.packets.length<n;i++) await setImmediate()
  assert.equal(run.packets.length,n)
}
test('canceling an active guest call aborts the shared transport and delivers one failure',fixture,async t=>{
  const run = await prepare(t,'Async',{fetcher:pendingReply})
  run.start()
  await awaitRequests(run,1)
  run.click()
  assert.ok(run.signals[0].aborted)
  assert.match(await run.settle(),/^failure\/1\/true\//)
  assert.deepEqual(run.actions,[])
})
test('a guest callTimeout bounds the in-flight gateway request',fixture,async t=>{
  const run = await prepare(t,'Timeout',{fetcher:pendingReply})
  run.start()
  await awaitRequests(run,1)
  for (let i=0;i<100 && !run.signals[0].aborted;i++) await setTimeout(10)
  assert.ok(run.signals[0].aborted)
  assert.match(await run.settle(),/^failure\/1\/true\/|^failure\/1\/false\/(deadline|timeout)/)
  assert.equal(run.packets.length,1)
})
test('going offline aborts all four slots and all queued calls, even after immediate reconnection',fixture,async t=>{
  const run = await prepare(t,'Batch',{fetcher:pendingReply})
  run.start()
  run.click()
  await awaitRequests(run,4)
  run.guest.connectivity(false,false)
  run.guest.connectivity(true,true)
  assert.ok(run.signals.every(signal=>signal.aborted))
  assert.equal(await run.settle(),'0/9')
  assert.equal(run.packets.length,4)
})
test('network loss reaches observers before the five queued and four active failure callbacks',fixture,async t=>{
  const run = await prepare(t,'ObservedBatch',{fetcher:pendingReply})
  run.start()
  run.click()
  await awaitRequests(run,4)
  run.guest.connectivity(false,false)
  assert.ok(run.signals.every(signal=>signal.aborted))
  assert.equal(run.draw(),'1/1/5')
  run.guest.connectivity(true,true)
  assert.equal(await run.settle(),'2/1/9')
  assert.equal(run.packets.length,4)
})
test('a failure callback that continually reposts itself exhausts the cancellation batch',fixture,async t=>{
  const run = await prepare(t,'RepeatingBatch',{fetcher:pendingReply})
  run.start()
  run.click()
  await awaitRequests(run,4)
  assert.throws(()=>run.guest.connectivity(false,false),/Android callback limit exceeded/)
  assert.ok(run.signals.every(signal=>signal.aborted))
})
test('the queued call can be canceled independently while its siblings complete',fixture,async t=>{
  const release = Promise.withResolvers()
  const run = await prepare(t,'Batch',{fetcher:async()=>{await release.promise;return reply()}})
  run.start()
  run.click()
  await awaitRequests(run,4)
  run.click()
  release.resolve()
  assert.equal(await run.settle(),'8/1')
  assert.equal(run.packets.length,8)
  assert.equal(new Set(run.packets.map(packet=>packet.url)).size,8)
  assert.ok(!run.packets.some(packet=>packet.url==='https://host8.test/8'))
})
