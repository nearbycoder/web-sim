import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import test from 'node:test'
import {openDex} from '../runtime/android/dex.mjs'
import {unpackAPK,readResourceXML,readResourceFile,readResourceFont,readClassResource,refreshResources} from '../runtime/android/package.mjs'
import {byId,metrics} from '../runtime/devices.mjs'
import {digest} from '../runtime/digest.mjs'

// Optional integration fixture. The upstream APK stays outside the source
// tree. Only run this exact debug build, without accounts or a transport.
const path=process.env.WEB_SIM_TEST_SLIP_APK
const sha256='c0ca61780a909aecf36da9d31afc3f8debf02bb558625bddc729c83fb4e4f12c'

test('unchanged Slip renders Compose, selects all four tabs and stops at the unsupported TLS provider',{
  skip:path ? false : 'Set WEB_SIM_TEST_SLIP_APK to the debug APK from artifact 13246744687',
  timeout:45000,
},async t=>{
  const bytes=new Uint8Array(readFileSync(path))
  assert.equal(await digest(bytes),sha256)
  const text=[],requests=[],updates=[]
  let operations=0,networkCalls=0
  t.mock.method(globalThis,'fetch',()=>{networkCalls++; throw new Error('Unexpected network request')})
  const {app}=await unpackAPK(bytes)
  assert.equal(app.bundle,'app.slip.android')
  // Exercise the actual browser import handler in Node. Structured cloning
  // with a transfer list detaches the worker's original buffers.
  const oldSelf=globalThis.self,oldPost=globalThis.postMessage
  t.after(()=>{
    if (oldSelf===undefined) delete globalThis.self
    else globalThis.self=oldSelf
    if (oldPost===undefined) delete globalThis.postMessage
    else globalThis.postMessage=oldPost
  })
  let result
  globalThis.self={}
  globalThis.postMessage=(payload,transfer)=>{result=structuredClone(payload,{transfer})}
  await import('../web/import-worker.mjs?test-slip-apk')
  await self.onmessage({data:{archive:bytes.buffer,sha256}})
  assert.equal(result.error,undefined)
  assert.equal(bytes.byteLength,0)
  const {dex,archive,...resources}=result
  const binary=new Uint8Array(archive)
  assert.equal(dex.length,20)
  assert.equal(dex.reduce((n,image)=>n+image.length,0),73135604)
  const {strings,resourceNames,resourceValues,resourceConfiguration,...verified}=resources
  Object.assign(app.android,verified)
  assert.equal(app.android.activity,'app.slip.android.ui.MainActivity')
  assert.equal(app.android.application,'app.slip.android.SlipApp')
  assert.equal(app.android.networkSecurityConfig,true)
  assert.deepEqual(app.android.services,[{name:'app.slip.android.service.SlipService',types:17}])

  const guest=openDex(dex,app,{
    box(){},control(){},label:s=>text.push(s),measure:(s,size)=>s.length*size/2,
    batch(words,_scalars,start,end,read) {
      for (let i=start;i<end;) {
        const opcode=words[i]&255, cells=words[i]>>>8&255
        assert.ok(i+2+cells*2<=end)
        if (opcode===12) text.push(read(words[i+2],words[i+3]))
        operations++
        i+=2+cells*2
      }
    },
  },strings,undefined,undefined,{
    update:action=>updates.push(action),
    request:(name,reply)=>{requests.push(name); reply(false)},
    resourceNames,resourceValues,
    classResource:path=>readClassResource(binary,path),
    resourceXML:id=>readResourceXML(binary,resources,id),
    resourceFont:(id,index)=>readResourceFont(binary,resources,id,index),
    resourceFile:id=>readResourceFile(binary,resources,id),
    selectResources:(dpi,dark)=>refreshResources(binary,resources,dpi,dark),
  })
  t.after(guest.close)
  guest.connectivity(false,false)
  guest.configure(metrics(byId.get('pixel-7')),false)
  guest.render()
  const tabs=['Receive','Send','Transfers','Settings']
  assert.deepEqual(text,tabs)
  assert.ok(operations>400)
  // Selected tabs lose their click action. Hit actual guest coordinates,
  // then inspect the next tree in the read-only accessibility VM.
  function selected(label) {
    const targets=guest.accessibility().filter(node=>!node.disabled && node.actions&16)
    assert.deepEqual(targets.map(n=>n.label).sort(),tabs.filter(tab=>tab!==label).sort())
    return targets
  }
  let nodes=selected('Receive')
  let clock=performance.now()
  for (const name of ['Send','Transfers','Settings','Receive']) {
    const {x,y,width,height}=nodes.find(n=>n.label===name)
    guest.pointer(0,x+width/2,y+height/2)
    guest.pointer(1,x+width/2,y+height/2)
    for (let i=0;i<4;i++) {
      guest.frame(clock+=80)
      guest.render()
    }
    nodes=selected(name)
  }
  assert.equal(guest.wakeDelay(),1)
  guest.wake()
  guest.render()
  // The app creates its own local identity in a worker. Its client then
  // requests custom TLS. Keep the unsupported transport fail-closed, even
  // after successful signing, X.509 parsing and fingerprinting.
  await assert.rejects(async()=>{
    const end=performance.now()+25000
    while (performance.now()<end) {
      await delay(20)
      while (updates.length) updates.shift()()
      if (guest.frameDelay()===1) guest.frame(clock+=20)
      if (guest.wakeDelay()===1) guest.wake()
    }
    assert.fail('Slip did not reach its TLS client')
  },/Unsupported Android TLS provider javax\.net\.ssl\.SSLContext\.getInstance/)
  assert.deepEqual(requests,['notifications'])
  assert.equal(networkCalls,0)
  assert.equal(await digest(binary),sha256)
})
