import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'
import { TaskGroups } from '../runtime/ios/task-groups.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
const sleep='_$sScTss5NeverORszABRs_rlE5sleep11nanosecondsys6UInt64V_tYaKFZ'
const next='_$sScG8IteratorV4next9isolationxSgScA_pSgYi_tYaF'
const create='_$ss13withTaskGroup2of9returning9isolation4bodyq_xm_q_mScA_pSgYiq_ScGyxGzYaXEtYas8SendableRzr0_lF'
const throwing='_$ss21withThrowingTaskGroup2of9returning4bodyq_xm_q_mq_Scgyxs5Error_pGzYaKXEtYaKr0_lF'

// The test executable has a caller, a child and a body, with relative async
// descriptors. No Apple tools, private apps or live API endpoints are needed.
function fixture(t) {
  const image=arm64Fixture(words=>{
    words(0x180,0x210-0x180,32,0x240-0x188,64)
    // The caller records the incoming error register in its async context.
    words(0x200,0xf9000ad4,0xd65f03c0)
    // Copy a captured Int into the result buffer. Either sleep or return with
    // the captured error via the child frame's actual continuation.
    words(0x210,0xf9400289,0xf9000009,0xf9400a89,0xb5000089,0xf9400694,
      0xf94006c9,0xd61f0120,0xd2800140,0xd61f0120)
    // The group body calls swift_task_create with a task-group option record,
    // writes 42 to its caller's result buffer, and returns without next().
    words(0x240,0xf9000ac0,0xf9000ed4,0xf940002a,0xd2800029,0xa9027ec9,0xf9001aca,
      0xd2862000,0x910082c1,0xa9400e82,0xa9412684,0xf9001ede,0xd63f0120,0xf9401ede,
      0xf9400aca,0xd2800549,0xf9000149,0xf9400ed4,0xf9401294,0xf94006c9,0xd61f0120)
  })
  const guest=new TaskGroups(uc,image,{oil})
  t.after(()=>guest.close())
  const type=guest.frameworkType('Si')
  const call=(name,registers)=>guest.call(guest.symbol(name),registers)
  const child=guest.image.base+0x180,body=child+8
  function context(value,delayed,error=0) {
    const capture=guest.alloc(24)
    guest.put(capture,value,error,delayed?guest.symbol(sleep):0)
    return capture
  }
  function invoke(name,args) {
    const out=guest.alloc(16),frame=guest.alloc(32)
    guest.put(frame,0,guest.image.entry,-1)
    const task={handle:guest.alloc(96),address:guest.image.entry,status:'running'}
    guest.currentTask=task
    call(name,{0:out,22:frame,...args})
    if(task.status==='running')task.status='complete'
    guest.currentTask=undefined
    return {task,out,frame}
  }
  return {guest,type,call,child,body,context,invoke}
}

test('withTaskGroup drains a suspended child before returning its body result',t=>{
  const {guest,type,invoke,child,body,context}=fixture(t)
  const captures=guest.alloc(40)
  guest.put(captures,type,child,context(73,true),guest.symbol('_swift_task_create'),0)
  const {out,frame,task}=invoke(create,{1:type,2:type,5:body,6:captures})
  const [childWait,parentWait]=guest.waiters
  assert.equal(task.status,'waiting')
  assert.equal(parentWait.reason,'group')
  assert.equal(guest.resume(parentWait),false)
  assert.equal(guest.word(frame+16),0xffffffffffffffffn)
  assert.equal(guest.resume(childWait),true)
  assert.equal(guest.ptr(childWait.task.result),73)
  assert.equal(guest.ptr(out),42)
  assert.equal(guest.ptr(frame+16),0)
  assert.equal(task.status,'complete')
  assert.equal(guest.waiters.length,0)
  assert.equal(guest.taskGroups.size,0)
})

test('an inlined group yields completed children once, in completion order, then nil',t=>{
  const {guest,type,call,invoke,child,context}=fixture(t)
  const handle=guest.alloc(128),options=guest.alloc(24),iterator=guest.alloc(16)
  call('_swift_taskGroup_initialize',{0:handle,1:type})
  guest.put(options,1,0,handle)
  for(const value of [31,0,92])call('_swift_task_create',{0:0x3100,1:options,2:type,3:child,4:context(value,true)})
  call('_$sScG17makeAsyncIteratorScG0C0Vyx_GyF',{0:handle,1:type,8:iterator})
  const first=invoke(next,{20:iterator})
  const [slow,fast,other]=guest.waiters
  assert.equal(first.task.status,'waiting')
  assert.equal(guest.resume(fast),true)
  assert.equal(guest.resume(fast),false)
  assert.equal(first.task.status,'complete')
  assert.equal(guest.ptr(first.out),0)
  assert.equal(guest.byte(first.out+8),0)
  assert.equal(guest.resume(other),true)
  assert.equal(guest.resume(slow),true)
  for(const value of [92,31]) {
    const {out}=invoke(next,{20:iterator})
    assert.equal(guest.ptr(out),value)
    assert.equal(guest.byte(out+8),0)
  }
  assert.equal(call('_swift_taskGroup_isEmpty',{0:handle})[0],1n)
  const {out}=invoke(next,{20:iterator})
  assert.equal(guest.byte(out+8),1)
  assert.equal(guest.byte(iterator+8),1)
  call('_swift_taskGroup_destroy',{0:handle})
  assert.equal(guest.taskGroups.size,0)
})

test('throwing groups cancel remaining children and propagate the original error',t=>{
  const {guest,type,invoke,child,body,context}=fixture(t)
  const error=guest.alloc(16),captures=guest.alloc(40)
  guest.put(captures,type,child,context(1,true),guest.symbol('_swift_task_create'),error)
  const {frame,task}=invoke(throwing,{1:type,2:type,3:body,4:captures})
  assert.equal(task.status,'waiting')
  const delayed=guest.waiters.find(w=>w.reason==='sleep')
  assert.equal(delayed.task.cancelled,true)
  assert.equal(guest.resume(delayed),true)
  assert.equal(guest.ptr(frame+16),error)
  assert.equal(task.status,'complete')
})

test('a failing child is consumed by throwing next and conditional adds observe cancellation',t=>{
  const {guest,type,call,invoke,child,context}=fixture(t)
  const handle=guest.alloc(128),options=guest.alloc(24),slot=guest.alloc(8),error=guest.alloc(16)
  call('_swift_taskGroup_initialize',{0:handle,1:type})
  guest.put(slot,handle)
  guest.put(options,1,0,handle)
  call('_swift_task_create',{0:0x3100,1:options,2:type,3:child,4:context(0,false,error)})
  const {frame}=invoke('_$sScg4nextxSgyYaKF',{20:slot})
  assert.equal(guest.ptr(frame+16),error)
  call('_$sScg9cancelAllyyF',{0:handle})
  assert.equal(call('_swift_taskGroup_isCancelled',{0:handle})[0],1n)
  assert.equal(call('_swift_taskGroup_addPending',{0:handle,1:0})[0],0n)
  assert.equal(call('_swift_taskGroup_addPending',{0:handle,1:1})[0],1n)
  call('_swift_taskGroup_destroy',{0:handle})
})
