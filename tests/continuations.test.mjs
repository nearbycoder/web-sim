import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { digest, unpackIPA } from '../runtime/ios/package.mjs'
import { Views } from '../runtime/ios/views.mjs'

const uc=await MUnicorn()
const oil=await loadOil(await readFile('public/ios.wasm'))
const sleep='_$sScTss5NeverORszABRs_rlE5sleep11nanosecondsys6UInt64V_tYaKFZ'
const taskValue='_$sScTss5NeverORs_rlE5valuexvg'
const returning='_$sScC6resume9returningyxn_tF'

// A one-page ARM64 executable. Its resume code writes its actual incoming
// registers into the async context, making incorrect frame selection visible.
function fixture(t,options={}) {
  const image=new Uint8Array(4096),view=new DataView(image.buffer)
  const words=(at,...values)=>values.forEach((v,i)=>view.setUint32(at+4*i,v,true))
  words(0,0xfeedfacf,0x0100000c,0,2,3,112)
  words(32,0x19,72)
  image.set(new TextEncoder().encode('__TEXT'),40)
  words(56,0,1,4096,0,0,0,4096,0,5,5)
  words(104,0x80000028,24,0x200)
  words(128,0x80000034,16,0x100,40)
  words(0x100,0,28,36,36,0,1,0,1,0,0)
  // Store x0, x1, x20, x21, x22, x2 starting at [x22 + 16], then return.
  words(0x200,0xf9000ac0,0xf9000ec1,0xf90012d4,0xf90016d5,0xf9001ad6,0xf9001ec2,0xd65f03c0)
  // A completion block reads its continuation and resume function from its
  // captures, stores the Bool argument, and branches to resume(returning:).
  words(0x220,0xf9400c14,0xf9401409,0x91008000,0x39000001,0xd61f0120)
  // An async descriptor and body returning a word through the indirect
  // result buffer. A second context word optionally suspends the child.
  words(0x260,16,64)
  words(0x270,0xf9400289,0xf9000009,0xf9400689,0xb4000049,0xd61f0120,0xd65f03c0)
  const guest=new Views(uc,image,{oil,...options})
  t.after(()=>guest.close())
  return guest
}

function suspend(guest,symbol,registers,callback=guest.image.entry) {
  const task={handle:guest.alloc(96),address:guest.image.entry,status:'running'}
  guest.tasks.push(task)
  const frame=guest.alloc(64)
  guest.put(frame,0,callback)
  guest.currentTask=task
  guest.call(guest.symbol(symbol),{...registers,22:frame})
  guest.currentTask=undefined
  assert.equal(task.status,'waiting')
  return guest.waiters.at(-1)
}

test('resume restores ARM64 registers and wakes nested Task.value and async let dependents',t=>{
  const guest=fixture(t)
  const first=suspend(guest,sleep,{0:1000})
  const parent=suspend(guest,taskValue,{0:guest.alloc(16),1:first.task.handle})
  const caller=suspend(guest,'_swift_asyncLet_get',{0:parent.task.handle,2:guest.image.entry},0)
  const sibling=suspend(guest,'_swift_asyncLet_finish',{0:first.task.handle,2:guest.image.entry},0)
  const other=suspend(guest,sleep,{0:2000})
  assert.equal(parent.dependency,first.task)
  assert.equal(guest.resume(parent),false)
  guest.deadline=0 // Human responses can arrive after the original call budget.
  const value=0x8fffffffffffff31n
  assert.equal(guest.resume(first,{0:value,1:7,20:11}),true)
  assert.equal(guest.resume(first),false)
  // The explicit register overrides belong to the first waiter alone.
  for(const waiter of [parent,caller,sibling]) {
    assert.notEqual(guest.word(waiter.frame+16),value)
    assert.equal(guest.ptr(waiter.frame+32),0)
  }
  assert.equal(guest.word(first.frame+16),value)
  assert.equal(guest.ptr(first.frame+24),7)
  assert.equal(guest.ptr(first.frame+32),11)
  assert.equal(guest.ptr(first.frame+40),0)
  for(const waiter of [first,parent,caller,sibling]) {
    assert.equal(waiter.task.status,'complete')
    assert.equal(guest.ptr(waiter.frame+48),waiter.frame)
  }
  assert.deepEqual(guest.waiters,[other])
  assert.equal(guest.currentTask,undefined)
})

test('a task can suspend a second time before a dependent resumes',t=>{
  const guest=fixture(t)
  const first=suspend(guest,sleep,{0:0},guest.symbol(sleep))
  const parent=suspend(guest,taskValue,{0:guest.alloc(8),1:first.task.handle})
  assert.ok(guest.resume(first))
  const second=guest.waiters.at(-1)
  assert.equal(first.task,second.task)
  assert.equal(parent.task.status,'waiting')
  assert.equal(guest.resume(first),false)
  guest.put(second.frame+8,guest.image.entry)
  assert.ok(guest.resume(second))
  assert.equal(parent.task.status,'complete')
  assert.equal(guest.waiters.length,0)
})

test('Task.value copies a nonvoid result for both ready and suspended children',t=>{
  const guest=fixture(t)
  for(const wait of [false,true]){
    const context=guest.alloc(16),result=guest.alloc(16),frame=guest.alloc(64)
    guest.put(context,73,wait?guest.symbol(sleep):0)
    guest.put(result,0,91)
    guest.put(frame,0,guest.image.entry)
    const [handle]=guest.call(guest.symbol('_swift_task_create'),{0:0x1000,1:0,2:guest.frameworkType('Si'),3:guest.image.entry+96,4:context})
    const parent=guest.currentTask={status:'running',address:guest.image.entry}
    guest.call(guest.symbol(taskValue),{0:result,1:handle,22:frame})
    guest.currentTask=undefined
    if(wait){
      assert.equal(parent.status,'waiting')
      assert.equal(guest.ptr(result),0)
      const child=guest.waiters.find(w=>w.reason==='sleep')
      assert.ok(guest.resume(child))
      assert.equal(parent.status,'complete')
    }
    assert.equal(guest.ptr(result),73)
    assert.equal(guest.ptr(result+8),91)
    assert.equal(guest.waiters.length,0)
    // The completed task can be read again into a different output.
    const other=guest.alloc(8)
    guest.call(guest.symbol(taskValue),{0:other,1:handle,22:frame})
    assert.equal(guest.ptr(other),73)
  }
})

test('out-of-order URLSession replies reach the right async context without network access',t=>{
  let requestID=0
  const guest=fixture(t,{request:()=>({pending:++requestID})})
  const url=guest.alloc(8)
  guest.put(url,guest.object('NSURL','https://example.invalid/'))
  const data='_$sSo12NSURLSessionC10FoundationE4data4from8delegateAC4DataV_So13NSURLResponseCtAC3URLV_So0A12TaskDelegate_pSgtYaKF'
  const first=suspend(guest,data,{0:url})
  const second=suspend(guest,data,{0:url})
  assert.deepEqual([first.request,second.request],[1,2])
  const body=new TextEncoder().encode('delayed response body')
  assert.ok(guest.resume(second,guest.responseArgs({status:201,body})))
  assert.equal(first.task.status,'waiting')
  assert.deepEqual(guest.data(guest.word(second.frame+16),guest.word(second.frame+24)),body)
  assert.equal(guest.objects.get(guest.ptr(second.frame+56)).value.status,201)
  assert.equal(guest.ptr(second.frame+32),0)
  assert.ok(guest.resume(first,guest.responseArgs({error:-1009})))
  assert.equal(guest.objects.get(guest.ptr(first.frame+32)).value.code,-1009)
  assert.equal(guest.ptr(first.frame+56),0)
  assert.equal(guest.waiters.length,0)
})

function checked(guest,prompt=false) {
  const frame=guest.alloc(64),result=guest.alloc(8),holder=guest.alloc(8),outer=guest.alloc(64)
  guest.put(frame,outer,guest.image.entry,0,0,0,result)
  guest.call(guest.symbol('_swift_continuation_init'),{0:frame})
  guest.call(guest.symbol('_$sScC12continuation8functionScCyxq_GSccyxq_G_SStcfC'),{
    0:frame,3:guest.frameworkType('Bool'),8:holder,
  })
  const task={handle:guest.alloc(96),address:guest.image.entry,status:'running'}
  guest.currentTask=task
  if(prompt) {
    const block=guest.alloc(48)
    guest.put(block,0,0,guest.image.entry+32,holder,0,guest.symbol(returning))
    guest.call(guest.symbol('_objc_msgSend'),{0:guest.object('UNUserNotificationCenter'),
      1:guest.cstring('requestAuthorizationWithOptions:completionHandler:'),3:block})
  }
  guest.call(guest.symbol('_swift_continuation_await'),{0:frame,22:outer})
  guest.currentTask=undefined
  const waiter=guest.waiters.at(-1)
  assert.equal(waiter.frame,frame)
  assert.equal(guest.resume(waiter),false)
  return {waiter,result,holder,frame}
}

test('checked continuations wait for their own callback and propagate thrown errors',t=>{
  const guest=fixture(t)
  const {waiter,holder,frame}=checked(guest)
  const error=guest.alloc(16)
  guest.call(guest.symbol('_$sScC6resume8throwingyq_n_tF'),{0:error,20:holder})
  assert.equal(guest.resumeReady(),1)
  assert.equal(guest.ptr(frame+32),error)
  assert.equal(guest.ptr(frame+48),frame)
  assert.equal(guest.continuations.size,0)
  assert.equal(guest.resume(waiter),false)
  assert.throws(()=>guest.call(guest.symbol(returning),{20:holder}),/Invalid Swift continuation/)
})

for(const granted of [true,false])test('notification decision '+granted+' resolves each checked request exactly once',t=>{
  const prompts=[]
  const guest=fixture(t,{permission:name=>prompts.push(name)})
  const requests=[checked(guest,true),checked(guest,true)]
  assert.deepEqual(prompts,['notifications','notifications'])
  assert.equal(guest.permissionResult('camera',granted),0)
  assert.equal(guest.permissionResult('notifications',granted),2)
  assert.equal(guest.permissionResult('notifications',!granted),0)
  for(const {waiter,result} of requests) {
    assert.equal(guest.byte(result),+granted)
    assert.equal(waiter.task.status,'complete')
    assert.equal(waiter.task.permission,undefined)
  }
  assert.equal(guest.options.permissions.notifications,granted?'granted':'denied')
  assert.equal(guest.waiters.length,0)
  assert.equal(guest.continuations.size,0)
})

test('saved permission decisions resume an asynchronous checked continuation without prompting',t=>{
  for(const granted of [true,false]) {
    const guest=fixture(t,{permissions:{notifications:granted?'granted':'denied'},permission:()=>assert.fail('Unexpected prompt')})
    const {waiter,result}=checked(guest,true)
    guest.advance()
    assert.equal(guest.byte(result),+granted)
    assert.equal(waiter.task.status,'complete')
    assert.equal(guest.permissionRequests.length,0)
    assert.equal(guest.continuations.size,0)
  }
})

const demo=process.env.WEB_SIM_TEST_DEMO_IPA
test('a local demo IPA handles both delayed notification responses offline',{skip:!demo},async()=>{
  const bytes=await readFile(demo),{app,binary}=await unpackIPA(bytes)
  for(const granted of [true,false]) {
    const prompts=[]
    const guest=new Views(uc,binary,{oil,bundle:app.bundle,maxCalls:240000,
      request:()=>({error:-1009}),permission:name=>prompts.push(name)})
    try {
      guest.launch(app.bundle)
      guest.advance()
      const button=guest.tree.flatMap(page=>page.elements).find(e=>e.children?.some(y=>/Try demo/i.test(y.text)))
      assert.ok(button?.action)
      guest.activate(button.action)
      assert.ok(prompts.includes('notifications'))
      const waiting=guest.waiters.find(w=>w.task?.permission?.permission==='notifications')
      const output=guest.continuations.get(waiting.frame).out
      assert.ok(guest.permissionResult('notifications',granted)>0)
      assert.equal(guest.byte(output),+granted)
      // The application may immediately ask for an asynchronous settings
      // snapshot. Drain that block in the same turn as the worker does.
      guest.advance()
      assert.equal(waiting.task.status,'complete')
      assert.ok(!guest.waiters.includes(waiting))
      assert.ok(!guest.continuations.has(waiting.frame))
      assert.ok(guest.tree.some(page=>page.elements.length))
    } finally {guest.close()}
  }
  assert.equal(await digest(binary),app.hashes.executable)
  assert.equal(await digest(bytes),app.hashes.ipa)
})

test('an unsafe continuation exposes the result slot through its task handle and retires the alias',t=>{
  const guest=fixture(t)
  const frame=guest.alloc(64),outer=guest.alloc(64),out=guest.alloc(8)
  const init=guest.symbol('_swift_continuation_init')
  const awaiter=guest.symbol('_swift_continuation_await')
  const resume=guest.symbol('_swift_continuation_throwingResume')
  guest.put(frame,outer,guest.image.entry,0,0,0,out,71,72)
  const handle=Number(guest.call(init,{0:frame})[0])
  assert.notEqual(handle,frame)
  // The generated Objective-C completion thunk follows these two loads.
  const context=guest.ptr(handle+64)
  assert.equal(context,frame)
  assert.equal(guest.ptr(context+40),out)
  const task={handle:guest.alloc(96),address:guest.image.entry,status:'running'}
  guest.currentTask=task
  guest.call(awaiter,{0:handle,22:outer})
  guest.currentTask=undefined
  assert.equal(guest.waiters[0].frame,frame)
  assert.equal(guest.ptr(frame+48),71)
  guest.put(guest.ptr(context+40),123)
  guest.call(resume,{0:handle})
  guest.advance()
  assert.equal(guest.ptr(out),123)
  assert.equal(guest.ptr(frame+48),frame)
  assert.equal(task.status,'complete')
  assert.equal(guest.continuations.size,0)
  assert.equal(guest.continuationHandles.size,0)
  guest.put(frame,outer,guest.image.entry,0,0,0,out)
  const second=Number(guest.call(init,{0:frame})[0])
  guest.call(resume,{0:handle})
  assert.ok(!guest.continuations.get(frame).done)
  guest.call(resume,{0:second})
  guest.call(awaiter,{0:second,22:outer})
  assert.equal(guest.continuationHandles.size,0)
})
