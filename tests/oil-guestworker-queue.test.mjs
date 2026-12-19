import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import 'fake-indexeddb/auto'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { Views } from '../runtime/ios/views.mjs'
import { workerPolicy } from '../web/ios-state.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

test('guestworker Oil coalesces queued resize, configuration and same-field input across barriers',()=>{
  const p=workerPolicy()
  // Rapid resizes coalesce to the latest
  const r1=p.queue_push('resize',0,0,'',false)
  const r2=p.queue_push('resize',0,0,'',false)
  const r3=p.queue_push('resize',0,0,'',false)
  assert.equal(p.queue_ready('resize',0,r1,0,'',false),false)
  assert.equal(p.queue_ready('resize',0,r2,0,'',false),false)
  assert.equal(p.queue_ready('resize',0,r3,0,'',false),true)

  // Rapid configurations coalesce to the latest
  const c1=p.queue_push('configuration',0,0,'',false)
  const c2=p.queue_push('configuration',0,0,'',false)
  assert.equal(p.queue_ready('configuration',0,c1,0,'',false),false)
  assert.equal(p.queue_ready('configuration',0,c2,0,'',false),true)

  // Same-field inputs coalesce, while a barrier or different field preserves order
  const i1=p.queue_push('input',0,4,'field/composer',false)
  const i2=p.queue_push('input',0,4,'field/composer',false)
  const act=p.queue_push('action',0,7,'',false)
  const i3=p.queue_push('input',0,4,'field/composer',false)
  assert.equal(p.queue_ready('input',0,i1,4,'field/composer',false),false)
  assert.equal(p.queue_ready('input',0,i2,4,'field/composer',false),true)
  assert.equal(p.queue_ready('action',0,act,7,'',false),true)
  assert.equal(p.queue_ready('input',0,i3,4,'field/composer',false),true)

  // Different fields never coalesce
  const f1=p.queue_push('input',0,4,'field/a',false)
  const f2=p.queue_push('input',0,5,'field/b',false)
  assert.equal(p.queue_ready('input',0,f1,4,'field/a',false),true)
  assert.equal(p.queue_ready('input',0,f2,5,'field/b',false),true)

  // Submit input acts as a barrier
  const s1=p.queue_push('input',0,5,'field/b',false)
  const s2=p.queue_push('input',0,5,'field/b',true)
  assert.equal(p.queue_ready('input',0,s1,5,'field/b',false),true)
  assert.equal(p.queue_ready('input',0,s2,5,'field/b',true),true)

  // HTTP methods and field screening live in Oil
  assert.equal(p.inspectField('method','POST'),5)
  assert.equal(p.inspectField('method','PROPPATCH'),10)
  assert.equal(p.inspectField('method','INVALID'),0)
  assert.equal(p.inspectField('address','0x1a2b'),7)
  assert.equal(p.inspectField('framework','SwiftUI'),8)
  assert.equal(p.inspectField('secret','value'),0)

  // Theme tracking
  p.init_theme(false)
  assert.equal(p.set_theme(false,true),false)
  assert.equal(p.set_theme(true,false),false)
  assert.equal(p.set_theme(true,true),true)
  assert.equal(p.set_theme(true,true),false)
})

test('guestworker run_edit handles edit, submit on refreshed action, candidate rebind and fallback',()=>{
  const log=[]
  let nextMatch=1
  const p=workerPolicy({
    sameSheet:()=>true,
    matchingFields:()=>nextMatch,
    useCandidate:()=>log.push('candidate'),
    fallbackSubmit:()=>log.push('fallback'),
    applyInput:()=>{log.push('input');return true},
    applySubmit:()=>log.push('submit'),
  })
  // Non-submit edit
  p.run_edit(true,'field',true,false,1,false)
  assert.deepEqual(log,['candidate','input'])

  // Submit with exact refreshed match
  log.length=0;nextMatch=3
  p.run_edit(true,'field',true,false,1,true)
  assert.deepEqual(log,['input','submit'])

  // Submit where refreshed tree lost the field -> fallback
  log.length=0
  let step=0
  const p2=workerPolicy({
    sameSheet:()=>true,
    matchingFields:()=>(step++===0?3:0),
    useCandidate:()=>log.push('candidate'),
    fallbackSubmit:()=>log.push('fallback'),
    applyInput:()=>{log.push('input');return true},
    applySubmit:()=>log.push('submit'),
  })
  p2.run_edit(true,'field',true,false,1,true)
  assert.deepEqual(log,['input','fallback','submit'])
})

test('ios-worker invokes SwiftUI onSubmit closure on submit:true and coalesces queued resizes',{timeout:10000},async t=>{
  const program=arm64Fixture(words=>words(0x200,0xd65f03c0))
  const app={bundle:'test.worker.submit',revision:'1'}
  const options={app,bundle:app.bundle,profile:crypto.randomUUID(),display:{width:390,height:844,pad:false}}
  const messages=[],edits=[],submits=[],resizes=[]
  let guest
  t.mock.method(Views.prototype,'launch',function(){
    guest=this
    this.begin()
    const field={kind:'field',multiline:true,text:'Prompt',action:1,identifier:'composer'}
    const plain={kind:'search',text:'Filter',action:2,identifier:'filter'}
    this.actions.set(1,{input:true,submit:0x12340,submitContext:0x56780})
    this.actions.set(2,{input:true})
    this.tree.push({type:'Composer',elements:[field,plain]})
    this.input=(id,text)=>{
      edits.push([id,text])
      // Simulate SwiftUI reallocating the action id during view rebuild
      if(id===1){
        field.action=11
        this.actions.delete(1)
        this.actions.set(11,{input:true,submit:0x12340,submitContext:0x99990})
      }
    }
    this.call=(fn,regs)=>{submits.push([fn,regs])}
    this.refresh=()=>{resizes.push(this.options.display.width)}
    this.advance=()=>{}
  })
  t.after(()=>guest?.close())
  const globals={
    MUnicorn,importScripts(){},onmessage:undefined,
    postMessage(v){messages.push(structuredClone(v))},
    async fetch(){return new Response(await readFile('public/ios.wasm'))},
  }
  for(const [k,v] of Object.entries(globals)){
    const old=Object.getOwnPropertyDescriptor(globalThis,k)
    Object.defineProperty(globalThis,k,{value:v,writable:true,configurable:true})
    t.after(()=>old?Object.defineProperty(globalThis,k,old):Reflect.deleteProperty(globalThis,k))
  }
  await import('../web/ios-worker.mjs?submit-test')
  const send=(type,args)=>globalThis.onmessage({data:{type,...args}})
  await send('start',{program,options})

  // Submit on composer updates binding AND invokes reallocated fresh submit closure
  await send('input',{id:1,kind:'field',identifier:'composer',placeholder:'Prompt',text:'Hello\nWorld',submit:true})
  assert.deepEqual(edits,[[1,'Hello\nWorld']])
  assert.deepEqual(submits,[[0x12340,{20:0x99990,21:0}]])

  // Submit on field without .onSubmit updates binding cleanly without calling submit
  await send('input',{id:2,kind:'search',identifier:'filter',placeholder:'Filter',text:'abc',submit:true})
  assert.deepEqual(edits.at(-1),[2,'abc'])
  assert.equal(submits.length,1)

  // Rapid queued resizes coalesce to the final display width
  resizes.length=0
  await Promise.all([
    send('resize',{display:{width:400,height:844,pad:false}}),
    send('resize',{display:{width:500,height:844,pad:false}}),
    send('resize',{display:{width:768,height:1024,pad:true}}),
  ])
  assert.deepEqual(resizes,[768])
})
