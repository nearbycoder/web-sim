import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import 'fake-indexeddb/auto'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
const add='addNotificationRequest:withCompletionHandler:'
const request='requestWithIdentifier:content:trigger:'
const authorize='requestAuthorizationWithOptions:completionHandler:'

// A self-contained Mach-O guest. The executable calls real Objective-C
// imports via x20, using x19 for its table of bound symbols and arguments.
const image=arm64Fixture(words=>{
  const load=(x,i)=>0xf9400260|(i<<10)|x,save=i=>0xf9000260|(i<<10)
  const send=(...indices)=>[...indices.map((i,x)=>load(x,i)),0xd63f0280]
  words(0x200,0xaa0003f3,0xaa1e03f7,load(20,0),
    ...send(1,2),save(18),                 // currentNotificationCenter
    ...send(3,4),save(19),                 // UNMutableNotificationContent.new
    ...send(19,5,6),...send(19,7,8),       // title and body
    ...send(19,9,10),...send(19,11,12),    // userInfo and badge
    ...send(13,14,15,19,16),save(20),      // request with a nil trigger
    ...send(19,5,8),                       // mutate title after request creation
    ...send(18,17,20,21),0xd65f02e0)       // add with completion, ret x23
  // The guest block saves x1, x2 and an invocation count in a capture.
  words(0x380,0xf9401009,0xf9000121,0xf9000522,0xf940092a,0x9100054a,0xf900092a,0xd65f03c0)
})

function setup(t,options={},existing) {
  const events=[]
  const guest=existing??new Views(uc,image,{oil,event:e=>events.push(e),...options})
  t.after(()=>guest.close())
  const cls=name=>guest.symbol('_OBJC_CLASS_$_'+name)
  const str=s=>guest.object('NSString',s)
  const sel=s=>guest.cstring(s)
  const msg=guest.symbol('_objc_msgSend')
  const send=(obj,s,...args)=>Number(guest.call(msg,{0:obj,1:sel(s),2:args[0]??0,3:args[1]??0,4:args[2]??0})[0])
  function completion() {
    const p=guest.alloc(40),desc=guest.alloc(16),out=guest.alloc(24)
    guest.put(desc,0,40)
    guest.put(p,guest.symbol('__NSConcreteStackBlock'),0,guest.image.entry+0x180,desc,out)
    return {p,result:()=>guest.ptr(out),error:()=>guest.objects.get(guest.ptr(out))?.value,
      count:()=>guest.ptr(out+16),reuse:()=>guest.put(p,0,0,0,0,0)}
  }
  const center=send(cls('UNUserNotificationCenter'),'currentNotificationCenter')
  const run=(block,trigger=0)=>{
    const data={nested:{screen:'private-destination'},app:'another-app'}
    const table=guest.alloc(22*8)
    guest.put(table,msg,cls('UNUserNotificationCenter'),sel('currentNotificationCenter'),
      cls('UNMutableNotificationContent'),sel('new'),sel('setTitle:'),str('private-title'),
      sel('setBody:'),str('private-body'),sel('setUserInfo:'),guest.object('NSDictionary',data),
      sel('setBadge:'),send(cls('NSNumber'),'numberWithInteger:',3),cls('UNNotificationRequest'),sel(request),
      str('private-id'),trigger,sel(add),0,0,0,block)
    guest.call(guest.image.entry,{0:table})
    data.nested.screen='changed'
    return guest.ptr(table+20*8)
  }
  return {guest,events,cls,send,str,center,completion,run}
}

test('an ARM64 guest authorizes, copies content, posts locally and receives exactly one acknowledgment',t=>{
  const posts=[],prompts=[]
  const {guest,events,center,completion,run,send}=setup(t,{
    permission:key=>prompts.push(key),post:notice=>{posts.push(notice);return {pending:73}},
  })
  const grant=completion()
  send(center,authorize,7,grant.p)
  grant.reuse()
  assert.deepEqual(prompts,['notifications'])
  assert.equal(grant.count(),0)
  guest.permissionResult('notifications',true)
  guest.permissionResult('notifications',false)
  assert.equal(grant.result(),1)
  assert.equal(grant.count(),1)
  const reply=completion()
  const req=run(reply.p)
  reply.reuse()
  assert.equal(reply.count(),0)
  const content=send(req,'content')
  assert.equal(guest.objName(content),'UNNotificationContent')
  assert.equal(send(send(content,'badge'),'integerValue'),3)
  assert.equal(guest.property(send(content,'title')),'private-title')
  assert.equal(guest.property(send(req,'identifier')),'private-id')
  assert.equal(send(req,'trigger'),0)
  assert.deepEqual(posts,[{title:'private-title',body:'private-body',badge:3,identifier:'private-id',
    data:{nested:{screen:'private-destination'},app:'another-app'}}])
  assert.equal(guest.collectHeap(true),true)
  assert.equal(guest.notificationResult(71,true),false)
  assert.equal(guest.notificationResult(73,true),true)
  assert.equal(guest.notificationResult(73,false),false)
  assert.equal(reply.count(),1)
  assert.equal(reply.result(),0)
  assert.equal(guest.pendingNotices.size,0)
  assert.ok(!JSON.stringify(events).includes('private-'))
})

test('local authorization does not report APNs registration or issue a push token',t=>{
  const {cls,send,events}=setup(t,{permissions:{notifications:'granted'}})
  const app=send(cls('UIApplication'),'sharedApplication')
  send(app,'registerForRemoteNotifications')
  assert.equal(send(app,'isRegisteredForRemoteNotifications'),0)
  assert.deepEqual(events.filter(e=>e.kind.startsWith('notification.')),[{kind:'notification.remoteUnavailable'}])
})

test('an empty request and an unavailable inbox report distinct native errors',t=>{
  const {guest,run,cls,send,center,completion,str}=setup(t,{permissions:{notifications:'granted'}})
  const empty=completion(),unavailable=completion()
  const content=send(cls('UNMutableNotificationContent'),'new')
  const req=send(cls('UNNotificationRequest'),request,str('empty'),content,0)
  send(center,add,req,empty.p)
  run(unavailable.p)
  guest.advance()
  assert.equal(empty.error().domain,'UNErrorDomain')
  assert.equal(empty.error().code,1401)
  assert.equal(unavailable.error().domain,'WebSimNotificationErrorDomain')
  assert.match(guest.property(send(unavailable.result(),'localizedDescription')),/unavailable/)
})

test('an existing authorization still invokes the guest completion asynchronously',t=>{
  for(const decision of ['granted','denied']) {
    const {guest,center,send,completion}=setup(t,{permissions:{notifications:decision}})
    const grant=completion()
    send(center,authorize,7,grant.p)
    const settings=completion()
    send(center,'getNotificationSettingsWithCompletionHandler:',settings.p)
    grant.reuse()
    settings.reuse()
    assert.equal(grant.count(),0)
    assert.equal(settings.count(),0)
    guest.advance()
    assert.equal(grant.count(),1)
    assert.equal(grant.result(),+(decision==='granted'))
    assert.equal(settings.count(),1)
    assert.equal(send(settings.result(),'authorizationStatus'),decision==='granted'?2:1)
  }
})

test('the local worker carries only app-scoped payloads and accepts acknowledgments once',async t=>{
  const messages=[],sessions=[]
  // Supply a minimal visible root instead of linking a view framework.
  // Actions enter the same ARM64 code and the real worker FIFO as an app.
  t.mock.method(Views.prototype,'launch',function(){
    this.begin()
    this.tree.push({type:'Offline',elements:[{kind:'button',action:1,text:'Post'}]})
    const app=setup(t,{},this)
    sessions.push(app)
    this.activate=id=>{
      if(id===1) {
        app.reply=app.completion()
        app.run(app.reply.p)
        app.reply.reuse()
      } else if(id===2) {
        app.send(app.center,'removeDeliveredNotificationsWithIdentifiers:',this.object('NSArray',['private-id']))
      } else if(id===3)app.send(app.center,'removeAllDeliveredNotifications')
      else app.send(app.center,authorize,7,app.completion().p)
    }
  })
  const globals={
    MUnicorn,importScripts(){},onmessage:undefined,
    postMessage:m=>messages.push(structuredClone(m)),
    async fetch(path) {
      assert.equal(path,'/ios.wasm')
      return new Response(await readFile('public/ios.wasm'))
    },
  }
  for(const [key,value] of Object.entries(globals)) {
    const old=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{value,writable:true,configurable:true})
    t.after(()=>old?Object.defineProperty(globalThis,key,old):Reflect.deleteProperty(globalThis,key))
  }
  await import('../web/ios-worker.mjs')
  const send=(type,args)=>globalThis.onmessage({data:{type,...args}})
  const app={bundle:'offline.local.notice',revision:'a'.repeat(64)}
  await send('start',{program:image.slice().buffer,options:{app,bundle:app.bundle,profile:crypto.randomUUID(),epoch:1}})
  await send('action',{id:4})
  const prompt=messages.find(m=>m.type==='permission')
  assert.equal(prompt.permission,'notifications')
  await send('permission',{...prompt,granted:true})
  await send('action',{id:1})
  const posted=messages.find(m=>m.type==='notification')
  assert.equal(posted.reply,true)
  assert.equal(posted.epoch,1)
  assert.equal(posted.identifier,'private-id')
  assert.equal(posted.data.nested.screen,'private-destination')
  assert.equal(sessions[0].reply.count(),0)
  await send('notification',{id:posted.id,delivered:true})
  assert.equal(sessions[0].reply.count(),1)
  assert.equal(sessions[0].reply.result(),0)
  const size=messages.length
  await send('notification',{id:posted.id,delivered:false})
  assert.equal(messages.length,size)
  await send('action',{id:2})
  await send('action',{id:3})
  assert.deepEqual(messages.filter(m=>m.type==='cancelNotification').map(m=>m.identifiers),[['private-id'],undefined])
  await send('action',{id:1})
  const stale=messages.findLast(m=>m.type==='notification')
  await send('restart',{epoch:2})
  await send('action',{id:1})
  const replacement=messages.findLast(m=>m.type==='notification')
  assert.equal(replacement.epoch,2)
  assert.notEqual(stale.id,replacement.id)
  await send('notification',{id:stale.id,delivered:true})
  assert.equal(sessions[1].reply.count(),0)
  await send('notification',{id:replacement.id,delivered:false})
  assert.equal(sessions[1].reply.error().code,1)
  assert.equal(messages.filter(m=>m.type==='error').length,0)
  assert.ok(!JSON.stringify(messages.filter(m=>m.type!=='notification'&&m.type!=='cancelNotification')).includes('private-'))
})

for(const decision of ['ask','denied'])test('immediate posting with permission '+decision+' cannot prompt or deliver',t=>{
  let posts=0,prompts=0
  const {guest,run,completion,send}=setup(t,{permissions:{notifications:decision},permission:()=>prompts++,post:()=>posts++})
  const reply=completion()
  run(reply.p);reply.reuse()
  assert.equal(reply.count(),0)
  guest.advance()
  assert.equal(reply.count(),1)
  assert.equal(send(reply.result(),'code'),1)
  assert.equal(guest.property(send(reply.result(),'domain')),'UNErrorDomain')
  assert.equal(posts,0)
  assert.equal(prompts,0)
})

test('invalid time interval triggers stay unscheduled and an optional completion can be omitted',t=>{
  const posts=[]
  const {guest,run,cls,send,completion}=setup(t,{permissions:{notifications:'granted'},post:n=>{posts.push(n);return true}})
  guest.double(0,0)
  const trigger=send(cls('UNTimeIntervalNotificationTrigger'),'triggerWithTimeInterval:repeats:',0)
  const reply=completion()
  run(reply.p,trigger)
  guest.advance()
  assert.equal(reply.error().domain,'WebSimNotificationErrorDomain')
  assert.match(reply.error().description,/immediate/)
  // Repeating time interval triggers require timeInterval >= 60.
  guest.double(0,30)
  const tooShortRepeat=send(cls('UNTimeIntervalNotificationTrigger'),'triggerWithTimeInterval:repeats:',1)
  const reply2=completion()
  run(reply2.p,tooShortRepeat)
  guest.advance()
  assert.equal(reply2.error().domain,'WebSimNotificationErrorDomain')
  assert.equal(posts.length,0)
  run(0)
  assert.equal(posts.length,1)
  assert.equal(guest.pendingNotices.size,0)
})

test('guest-bound replies handle a permission race and are retired on close',t=>{
  const launch=()=>setup(t,{permissions:{notifications:'granted'},post:()=>({pending:1})})
  const a=launch(),b=launch()
  const first=a.completion(),second=b.completion()
  a.run(first.p);b.run(second.p)
  assert.ok(a.guest.notificationResult(1,false))
  assert.equal(first.error().code,1)
  assert.equal(second.count(),0)
  b.guest.close()
  assert.equal(b.guest.notificationResult(1,true),false)
  assert.equal(b.guest.pendingNotices.size,0)
  const other=setup(t,{permission(){}})
  other.send(other.center,authorize,7,other.completion().p)
  other.guest.close()
  assert.equal(other.guest.permissionResult('notifications',true),0)
})

function calendar({guest,send,cls},parts,repeats=0) {
  return send(cls('UNCalendarNotificationTrigger'),'triggerWithDateMatchingComponents:repeats:',
    guest.object('NSDateComponents',parts),repeats)
}

test('calendar notices copy their components, recheck long delays and fire only once in the owning guest',t=>{
  let now=Date.parse('2032-01-01T00:00:00Z')
  t.mock.method(Date,'now',()=>now)
  const posts=[]
  const app=setup(t,{permissions:{notifications:'granted'},timeZone:'America/Los_Angeles',
    post:(notice,ack)=>{posts.push({notice,ack});return true}})
  const {guest,send,run,completion,center}=app
  const parts={year:2032,month:3,day:14,hour:3,minute:30}
  const trigger=calendar(app,parts)
  parts.day=25
  assert.equal(send(trigger,'repeats'),0)
  const components=send(trigger,'dateComponents')
  assert.equal(send(components,'day'),14)
  send(components,'setDay:',9)
  assert.equal(send(send(trigger,'dateComponents'),'day'),14)
  const target=Date.parse('2032-03-14T10:30:00Z')
  assert.equal(guest.objects.get(send(trigger,'nextTriggerDate')).value,target/1000-978307200)
  const reply=completion()
  const req=run(reply.p,trigger)
  reply.reuse()
  assert.equal(reply.count(),0)
  guest.advance()
  assert.equal(reply.count(),1)
  assert.equal(reply.result(),0)
  const first=guest.waiters.find(w=>w.notificationRequest===req)
  assert.equal(first.when,target)
  assert.ok(first.until>2147483600)
  assert.deepEqual(posts,[])
  guest.collectHeap(true)
  const list=completion()
  send(center,'getPendingNotificationRequestsWithCompletionHandler:',list.p)
  list.reuse()
  guest.advance()
  assert.equal(list.count(),1)
  assert.deepEqual(guest.objects.get(list.result()).value,[req])
  assert.equal(send(req,'trigger'),trigger)
  assert.equal(guest.property(send(req,'identifier')),'private-id')
  const other=setup(t,{permissions:{notifications:'granted'},post:()=>assert.fail('foreign post')})
  assert.equal(other.guest.resume(first),false)
  now=target-1000
  assert.ok(guest.resume(first))
  assert.equal(guest.resume(first),false)
  assert.deepEqual(posts,[])
  const second=guest.waiters.find(w=>w.notificationRequest===req)
  now=target
  assert.equal(send(trigger,'nextTriggerDate'),0)
  assert.ok(guest.resume(second))
  assert.equal(guest.resume(second),false)
  assert.deepEqual(posts,[{ack:false,notice:{title:'private-title',body:'private-body',badge:3,
    identifier:'private-id',data:{nested:{screen:'private-destination'},app:'another-app'}}}])
  assert.equal(guest.scheduledNotices.size,0)
})

test('invalid and past dates fail without replacing a pending notice',t=>{
  t.mock.method(Date,'now',()=>Date.parse('2032-03-01T00:00:00Z'))
  const app=setup(t,{permissions:{notifications:'granted'},timeZone:'America/Los_Angeles',
    post:()=>assert.fail('unexpected post')})
  const {guest,run,completion,send,center}=app
  const valid={year:2032,month:3,day:14,hour:3}
  run(0,calendar(app,valid))
  const first=guest.waiters[0]
  assert.ok(first.notificationRequest)
  for(const [parts,repeats] of [[{...valid,hour:2}],[{...valid,minute:60}],[{...valid,day:32}],
    [{...valid,month:2,day:30}],[{...valid,year:2030}],[{}],[{...valid,year:2030},1]]) {
    const reply=completion()
    const trigger=calendar(app,parts,repeats)
    assert.equal(send(trigger,'nextTriggerDate'),0)
    run(reply.p,trigger)
    guest.advance()
    assert.equal(reply.count(),1)
    assert.equal(reply.error().domain,'WebSimNotificationErrorDomain')
    assert.equal(reply.error().code,1)
    assert.deepEqual(guest.waiters,[first])
  }
  run(0,calendar(app,{...valid,hour:4}))
  assert.equal(guest.resume(first),false)
  const second=guest.waiters[0]
  assert.notEqual(second,first)
  send(center,'removeAllPendingNotificationRequests')
  assert.equal(guest.resume(second),false)
  assert.deepEqual(guest.waiters,[])
  assert.equal(guest.scheduledNotices.size,0)
})

test('pending notices retain explicit permission checks and bound the number of requests',t=>{
  let now=Date.parse('2032-03-01T00:00:00Z')
  t.mock.method(Date,'now',()=>now)
  const app=setup(t,{permissions:{notifications:'granted'},timeZone:'UTC',post:()=>assert.fail('unexpected post')})
  const {guest,send,cls,str,center,completion}=app
  const content=send(cls('UNMutableNotificationContent'),'new')
  send(content,'setTitle:',str('Test'))
  const trigger=calendar(app,{year:2032,month:3,day:2})
  const put=id=>{
    const reply=completion()
    const req=send(cls('UNNotificationRequest'),request,str(String(id)),content,trigger)
    send(center,add,req,reply.p)
    guest.advance()
    assert.equal(reply.count(),1)
    return reply.error()
  }
  for(let i=0;i<64;++i)assert.equal(put(i),undefined)
  assert.equal(put(64).code,4)
  const first=guest.waiters[0]
  assert.equal(put(0),undefined)
  assert.equal(guest.resume(first),false)
  assert.equal(guest.scheduledNotices.size,64)
  send(center,'removePendingNotificationRequestsWithIdentifiers:',guest.object('NSArray',['11','12']))
  assert.equal(guest.scheduledNotices.size,62)
  guest.options.permissions.notifications='denied'
  assert.equal(put(64).code,1)
  now+=86400000
  for(const waiter of guest.waiters.slice())assert.ok(guest.resume(waiter))
  assert.equal(guest.scheduledNotices.size,0)
})
