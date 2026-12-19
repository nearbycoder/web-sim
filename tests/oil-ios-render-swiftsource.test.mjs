import assert from 'node:assert/strict'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'
import {buildSync} from 'esbuild'
import {byId,metrics} from '../runtime/devices.mjs'
import makeSource from '../runtime/wasm/swiftsource.mjs'

test('Swift launch generations survive layout passes and reject a superseded install or failed launch',()=>{
  const oil=makeSource(new Proxy({},{get:()=>()=>{}}))
  const first=oil.session_start()
  assert.ok(oil.session_pending(first))
  const second=oil.session_start()
  assert.equal(oil.session_install(first),false)
  assert.equal(oil.job_due(second),0)
  assert.ok(oil.session_install(second))
  assert.equal(oil.session_install(second),false)
  oil.appearance(true,true,true,1200)
  oil.appearance(false,false,true,1500)
  oil.viewport(390000,800000,780,1600,0,0,0,0)
  oil.begin_frame(0,0)
  oil.begin_frame(0,1)
  assert.equal(oil.metric(1),1)
  assert.equal(oil.job_due(second),2)
  assert.equal(oil.job_due(first),0)
  assert.ok(oil.can_play())
  oil.focus_field(23)
  assert.ok(oil.accepts_text())
  assert.equal(oil.field_key(8,true),false)
  assert.ok(oil.field_key(8,false))
  assert.equal(oil.session_key(8,true),0)
  assert.equal(oil.session_key(8,false),-3)
  oil.background(true)
  assert.equal(oil.job_due(second),1)
  assert.equal(oil.accepts_text(),false)
  assert.equal(oil.can_play(),false)
  oil.background(false)
  oil.set_muted(true)
  assert.equal(oil.can_play(),false)
  assert.ok(oil.session_stop(false))
  assert.equal(oil.job_due(second),0)
  assert.equal(oil.session_key(27,false),0)
  const third=oil.session_start()
  assert.ok(oil.session_install(third))
  assert.equal(oil.accepts_text(),false)
  assert.equal(oil.can_play(),false)
  assert.ok(oil.session_stop(true))
  assert.equal(oil.session_start(),0)
  assert.equal(oil.session_stop(true),false)
})

// Exercise the production DOM and timer bridge without a local Swift SDK.
// The fixture stands in for the Swift reactor only. It uses the same raw
// Wasm exports and host callbacks as the compiled SwiftUI executor.
test('Swift jobs keep zero and signed IDs across suspension and old callbacks cannot enter a restarted app',async()=>{
  const source=buildSync({entryPoints:['web/swiftsource.ts'],bundle:true,format:'iife',globalName:'bridge',write:false}).outputFiles[0].text
  const noop=()=>{},queue=new Map(),events=[]
  let serial=0,field,ready=Promise.withResolvers()
  const context=new Proxy({},{get:()=>noop})
  const wasm=Object.create(WebAssembly)
  wasm.instantiate=async(_program,{oil,host})=>({exports:{
    memory:new WebAssembly.Memory({initial:1}),
    uiInstall(){for(const id of [0,-3,8])host.schedule(id,10)},
    uiRender(){oil.begin_frame(0n,0n);oil.focus_field(2n)},
    uiResume:id=>events.push(id),
    uiText(code){events.push(String.fromCodePoint(code));return 1}
  }})
  const realm={
    TextDecoder,TextEncoder,Uint8Array,DataView,ArrayBuffer,AbortController,WebAssembly:wasm,
    window:{setTimeout:fn=>{queue.set(++serial,fn);return serial},clearTimeout:id=>queue.delete(id)},
    document:{createElement:tag=>tag==='input'
      ?field={setAttribute:noop,focus:noop,remove:()=>{field=undefined}}
      :{setAttribute:noop,getContext:()=>context,remove:noop}},
    fetch:async()=>({ok:true,arrayBuffer:async()=>Uint8Array.of(0,97,115,109,1,0,0,0).buffer}),
  }
  runInNewContext(source,realm)
  const session=realm.bridge.swiftsource({
    app:{id:'fixture',title:'Test',files:['app.wasm']},mount:{append:noop},display:metrics(byId.get('iphone-15')),
    ready:()=>ready.resolve(),error:e=>ready.reject(new Error(e)),log:noop,source:noop,frame:noop,
  })
  await ready.promise
  const previous=field
  const fire=()=>{const [id,fn]=queue.entries().next().value;queue.delete(id);fn();return fn}
  session.event('pause')
  assert.equal(field,undefined)
  fire();fire()
  assert.deepEqual(events,[])
  session.event('resume')
  assert.equal(queue.size,3)
  const [oldHandle,oldJob]=queue.entries().next().value
  queue.delete(oldHandle)
  const delivered=fire()
  delivered()
  fire()
  assert.deepEqual(events,[0,-3])
  ready=Promise.withResolvers()
  session.restart()
  await ready.promise
  oldJob()
  previous.value='old'
  previous.oninput({isComposing:false})
  field.value='á文'
  field.oninput({isComposing:true})
  assert.deepEqual(events,[0,-3])
  field.oninput({isComposing:false})
  assert.deepEqual(events,[0,-3,'á','文'])
  session.dispose()
  session.restart()
  assert.equal(queue.size,0)
  assert.equal(session.capture(),null)
})
