import assert from 'node:assert/strict'
import test from 'node:test'
import { workerPolicy } from '../web/ios-state.mjs'

test('a streaming reply retires its waiter before the final callback and advances only a live guest',()=>{
  const actions=[]
  let live=true,partial=true
  const worker=workerPolicy({
    network:()=>worker.complete_reply(true,live,true,partial),
    begin:()=>actions.push('begin'),
    retireReply:()=>{live=false;actions.push('retired')},
    complete:()=>actions.push(live?'chunk':'end'),
    resumeReady:()=>actions.push('ready'),
    advance:()=>actions.push('advance'),
  })
  const epoch=worker.launch_id()
  const respond=()=>worker.dispatch('',1,epoch,true,0)
  assert.equal(respond(),'frame')
  assert.deepEqual(actions,['begin','chunk','ready','advance'])
  actions.length=0
  partial=false
  assert.equal(respond(),'frame')
  assert.deepEqual(actions,['begin','retired','end','ready','advance'])
  actions.length=0
  assert.equal(respond(),'')
  live=true
  worker.shutdown()
  assert.equal(respond(),'')
  assert.deepEqual(actions,[])
})

test('suspended network and authentication tasks select the right register set before advancing',()=>{
  const actions=[]
  let accepted=true
  const worker=workerPolicy({
    network:()=>worker.complete_reply(true,true,false,false),
    authentication:()=>worker.complete_reply(false,true,false,false),
    begin:()=>actions.push('begin'),
    resumeNetwork:()=>{actions.push('network');return accepted},
    resumeAuthentication:()=>{actions.push('authentication');return accepted},
    advance:()=>actions.push('advance'),
  })
  assert.equal(worker.dispatch('',1,worker.launch_id(),true,0),'frame')
  assert.equal(worker.dispatch('authentication',0,0,true,0),'frame')
  assert.deepEqual(actions,['begin','network','advance','begin','authentication','advance'])
  accepted=false
  actions.length=0
  assert.equal(worker.dispatch('',1,worker.launch_id(),true,0),'')
  assert.deepEqual(actions,['begin','network'])
})

test('a queued edit sees only the front sheet or alert and prefers an exact action over duplicates',()=>{
  const pages=[{sheet:0,count:3},{sheet:1,count:1},{sheet:1,count:0}]
  const visited=[]
  const worker=workerPolicy({
    sameSheet:(page,front)=>pages[page].sheet===pages[front].sheet,
    matchingFields:(page,alert)=>{
      visited.push(alert?'alert':page)
      return alert?1:pages[page].count
    },
  })
  const edit=(kind,identified=false,alert=false)=>worker.edit_control(kind,identified,alert,pages.length)
  assert.equal(edit('search'),2)
  assert.deepEqual(visited,[1,2])
  assert.equal(edit('field'),0)
  assert.equal(edit('field',true),2)
  assert.equal(edit('secure',true),0)
  pages[2].count=1
  assert.equal(edit('search'),0)
  pages[2].count=3
  assert.equal(edit('secure',true),1)
  visited.length=0
  assert.equal(edit('search',false,true),2)
  assert.deepEqual(visited,['alert'])
  assert.equal(worker.edit_control('field',true,false,0),0)
})

test('a launch screen can be just an alert and only the running phase arms suspended tasks',()=>{
  let visible=false,armed=0
  const worker=workerPolicy({hasControls:()=>visible,armDelays:()=>armed++})
  assert.match(worker.prepare_frame(true,false),/no supported iOS controls/)
  assert.equal(worker.prepare_frame(false,true),'')
  assert.equal(armed,0)
  visible=true
  assert.equal(worker.prepare_frame(false,false),'')
  assert.equal(armed,0)
  assert.equal(worker.prepare_frame(true,false),'')
  assert.equal(armed,1)
})
