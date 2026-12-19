import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { runInNewContext } from 'node:vm'
import { oilRefs } from '../runtime/oil-refs.mjs'

const {outputFiles}=buildSync({entryPoints:['web/services.ts'],bundle:true,format:'iife',globalName:'services',write:false})
const {Services,notification}=runInNewContext(outputFiles[0].text+';services',{crypto,queueMicrotask})
const app={id:'org.example.demo',title:'Demo'}
function storage(saved) {
  let record=JSON.stringify(saved)
  return {getItem:()=>record,setItem:(_,text)=>{record=text}}
}

test('nested Oil entries release their own handles after normal and exceptional returns',()=>{
  const {call,value,refs,pin,access}=oilRefs()
  assert.equal(call(root=>{
    const key=pin('id')
    assert.throws(()=>call(other=>{
      assert.equal(refs[other],app.title)
      assert.equal(refs[root],app)
      pin('temporary')
      throw new Error('nested')
    },app.title),/nested/)
    assert.equal(refs.length,3)
    return refs[access.by_key(root,key)]
  },app),app.id)
  assert.equal(value(i=>access.prop(i,'title'),app),app.title)
  assert.equal(refs.length,1)
  assert.throws(()=>value(()=>{pin(app);throw new Error('outer')}),/outer/)
  assert.deepEqual(refs,[undefined])
})

test('payload normalization preserves opaque data and distinguishes missing fields from 0 and empty strings',()=>{
  const long='✨'.repeat(70000)
  const data={long,keep:null,android:{id:10}}
  const apple=notification(app,{aps:{alert:{title:'',body:long},badge:0},title:'fallback',badge:3,data})
  assert.equal(apple.protocol,'apns')
  assert.equal(apple.title,'')
  assert.equal(apple.body,long.slice(0,2000))
  assert.equal(apple.badge,0)
  assert.equal(apple.data.data,data)
  assert.equal('aps' in apple.data,false)
  const fcm=notification(app,{message:{notification:{title:null},data},title:'sender',badge:-3})
  assert.equal(fcm.protocol,'fcm')
  assert.equal(fcm.title,'sender')
  assert.equal(fcm.data,data)
  assert.equal(fcm.badge,0)
  assert.equal(notification(app,{data:[],badge:'4'}).badge,undefined)
})

test('saved permissions, badge counts and valid deliveries survive neighboring corrupt records',()=>{
  const notice=notification(app,{body:'still here'})
  const holder=storage({
    grants:{['old.'+'z'.repeat(70000)]:'denied',[app.id+'.camera']:'granted',[app.id+'.notifications']:'denied'},
    badges:{stale:-1,invalid:'2',[app.id]:8},
    notifications:[null,{},notice],
  })
  const s=new Services(holder)
  assert.equal(s.decision(app.id,'android.permission.CAMERA'),'granted')
  assert.equal(s.decision(app.id,'notifications'),'denied')
  assert.deepEqual(Object.keys(s.state.badges),[app.id])
  assert.equal(s.state.notifications.length,1)
  assert.equal(s.open(notice.id).body,notice.body)
  assert.equal(s.state.badges[app.id],7)
  assert.throws(()=>s.decision(app.id,'invalid'),/Unsupported simulated permission/)
  assert.equal(new Services(holder).state.notifications[0].read,true)
})

test('an oversized saved app table leaves device settings and a usable kernel on boot',()=>{
  const badges=Object.fromEntries(Array.from({length:65535},(_,i)=>['old'+i,1]))
  const saved=storage({hardware:{battery:57},grants:{'other.camera':'granted'},badges})
  const original=saved.getItem()
  const s=new Services(saved)
  assert.equal(s.state.hardware.battery,57)
  assert.equal(Object.keys(s.state.badges).length,0)
  assert.equal(Object.keys(s.state.grants).length,0)
  assert.equal(s.handle(app.id),1)
  assert.equal(s.decision('other','camera'),'ask')
  assert.equal(saved.getItem(),original)
})

test('a receiver can post synchronously and permission replies keep their own closure across deliveries',async()=>{
  const s=new Services(storage())
  const replies=[]
  s.request(app,'notifications',yes=>replies.push(['first',yes]))
  s.request(app,'android.permission.POST_NOTIFICATIONS',yes=>replies.push(['second',yes]))
  s.decide(app,'notifications','granted')
  s.receive=message=>{if(message.body==='outer')s.deliver(app,{body:'inner'})}
  const first=s.deliver(app,{body:'outer'})
  assert.equal(s.state.notifications[1].id,first.id)
  assert.equal(s.state.notifications[0].body,'inner')
  assert.equal(s.state.badges[app.id],2)
  s.request(app,'notifications',yes=>replies.push(['third',yes]))
  assert.deepEqual(replies,[])
  await Promise.resolve()
  assert.deepEqual(replies,[['first',true],['second',true],['third',true]])
})
