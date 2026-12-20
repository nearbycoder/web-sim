import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import test from 'node:test'
import {openDex} from '../runtime/android/dex.mjs'
import {unpackAPK,readResourceXML,readResourceFile,readResourceFont,readClassResource,refreshResources} from '../runtime/android/package.mjs'
import {byId,metrics} from '../runtime/devices.mjs'
import {digest} from '../runtime/digest.mjs'
import {openDexPreferences} from '../web/dex-preferences.mjs'

// Optional integration fixture. The upstream APK stays outside the source
// tree. Only run this exact debug build, without accounts or a transport.
const path=process.env.WEB_SIM_TEST_SLIP_APK
const sha256='c0ca61780a909aecf36da9d31afc3f8debf02bb558625bddc729c83fb4e4f12c'

test('unchanged Slip opens all four tabs offline, edits text and restores its saved alias',{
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

  await import('fake-indexeddb/auto')
  const profile=crypto.randomUUID(), notices=[], unavailable=[]
  const openStorage=()=>openDexPreferences(app,message=>notices.push(message),profile)
  let preferences=await openStorage()
  assert.equal(preferences.snapshot,undefined)
  t.after(()=>preferences.dispose())
  const launch=()=>openDex(dex,app,{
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
  },strings,undefined,preferences,{
    update:action=>updates.push(action),
    pickerUnavailable:reason=>unavailable.push(reason),
    request:(name,reply)=>{requests.push(name); reply(false)},
    resourceNames,resourceValues,
    classResource:path=>readClassResource(binary,path),
    resourceXML:id=>readResourceXML(binary,resources,id),
    resourceFont:(id,index)=>readResourceFont(binary,resources,id,index),
    resourceFile:id=>readResourceFile(binary,resources,id),
    selectResources:(dpi,dark)=>refreshResources(binary,resources,dpi,dark),
  })
  let guest=launch()
  t.after(()=>guest.close())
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
  // Guest workers build the real local identity. The client and server
  // configurations carry guest references only. Opening a socket fails
  // before I/O, so the app can show its own offline explanation.
  async function frame() {
    await delay(8)
    while (updates.length) updates.shift()()
    if (guest.wakeDelay()===1) guest.wake()
    guest.frame(clock+=42)
    text.length=0
    guest.render()
  }
  async function settle() {
    for (let i=0;i<12;i++) await frame()
  }
  async function receive() {
    const end=performance.now()+15000
    do {await frame()} while (!text.includes("Can't receive") && performance.now()<end)
    await settle()
    assert.ok(text.includes("Can't receive"))
    assert.match(text.join(' '),/TLS sockets unavailable in this VM/)
    assert.ok(text.includes('Discoverable') && text.includes('Quick Save'))
  }
  async function tap(label) {
    const target=guest.accessibility().find(n=>!n.disabled && n.actions&16 && n.label===label)
    assert.ok(target,'Missing guest button '+label)
    const {x,y,width,height}=target
    guest.pointer(0,x+width/2,y+height/2)
    guest.pointer(1,x+width/2,y+height/2)
    await settle()
  }
  async function replace(value) {
    const editor=guest.editor()
    assert.ok(editor && !editor.secure)
    assert.equal(guest.edit(value,value.length,value.length,editor.id),true)
    await settle()
    assert.equal(guest.editor().value,value)
    guest.hideEditor(editor.id)
    await settle()
  }
  await receive()
  assert.deepEqual(requests,['notifications'])
  assert.equal(networkCalls,0)
  const alias=text[1]
  assert.ok(alias && !tabs.includes(alias))
  await tap('Settings')
  assert.ok(text.includes('Alias') && text.includes(alias))
  assert.ok(text.includes('Encryption (HTTPS)'))
  const name='TrailMix'
  await tap(alias)
  await replace(name)
  await tap('Receive')
  assert.ok(text.includes(name))
  await tap('Send')
  for (const label of ['File','Media','Folder','Text']) assert.ok(text.includes(label))
  await tap('Text')
  await tap('Type or paste text')
  const draft='Offline draft 📝'
  await replace(draft)
  await tap('Add')
  assert.ok(text.includes(draft))
  assert.ok(text.includes('Text · '+new TextEncoder().encode(draft).length+' B'))
  await tap('Transfers')
  assert.ok(text.includes('No transfers yet.'))
  await tap('Send')
  assert.ok(text.includes(draft))
  await tap('Remove')
  assert.ok(!text.includes(draft))
  // The browser may offer only explicit file selections. The app sees
  // its regular AndroidX results, including cancellation and ClipData.
  await tap('Folder')
  assert.equal(guest.pendingPicker(),undefined)
  assert.deepEqual(unavailable,['directory'])
  assert.ok(!text.includes('Clear'))
  await tap('File')
  const cancelled=guest.pendingPicker()
  assert.equal(cancelled.kind,'document')
  assert.equal(guest.pickerResult(cancelled.id,[]),true)
  await settle()
  assert.ok(!text.includes('Clear'))
  await tap('File')
  const documents=guest.pendingPicker()
  assert.ok(documents.multiple)
  assert.deepEqual(documents.accept,['*/*'])
  assert.equal(guest.pickerResult(cancelled.id,[]),false)
  const entries=['Field notes.txt','Day 2.txt'].map(name=>({
    name,type:'text/plain',bytes:new TextEncoder().encode('Test'),
  }))
  assert.equal(guest.pickerResult(documents.id,entries),true)
  await settle()
  assert.ok(text.includes('2 items · 8 B'))
  for (const {name} of entries) assert.ok(text.includes(name))
  await tap('Media')
  const media=guest.pendingPicker()
  assert.equal(media.kind,'media')
  assert.deepEqual(media.accept,['image/*','video/*'])
  assert.equal(guest.pickerResult(media.id,entries),false)
  const png=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='),s=>s.charCodeAt(0))
  assert.equal(guest.pickerResult(media.id,[{name:'Pixel.png',type:'image/png',bytes:png}]),true)
  await settle()
  assert.ok(text.includes('Pixel.png'))
  assert.ok(text.includes('3 items · '+(8+png.length)+' B'))
  await tap('Clear')
  assert.ok(!text.includes('Clear') && !text.includes('Pixel.png'))
  assert.equal(await preferences.flush(),true)
  guest.close()
  await preferences.dispose()
  preferences=await openStorage()
  assert.ok(preferences.snapshot?.length)
  updates.length=0
  guest=launch()
  guest.connectivity(false,false)
  guest.configure(metrics(byId.get('pixel-7')),false)
  guest.render()
  await receive()
  assert.ok(text.includes(name))
  await tap('Settings')
  assert.ok(text.includes('Alias') && text.includes(name))
  await tap('Send')
  assert.ok(!text.includes('Clear') && !text.includes('Pixel.png'))
  assert.equal(guest.pendingPicker(),undefined)
  assert.deepEqual(notices,[])
  assert.equal(networkCalls,0)
  assert.equal(await digest(binary),sha256)
})
