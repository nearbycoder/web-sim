import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import test from 'node:test'
import { primaryDex, unpackAPK } from '../runtime/android/package.mjs'
import { buildTestAPK } from './dex-fixture.mjs'
import { phone, sampleAPK, sdkTest } from './dex-helpers.mjs'

const permission='android.permission.POST_NOTIFICATIONS'
const fixture=name=>readFileSync(new URL('../examples/android/notifications/'+name,import.meta.url),'utf8')
const manifest=fixture('AndroidManifest.xml')
const source=fixture('Probe.java')

let bytes, bundle
function apk() {
  return bytes ??= sampleAPK('notifications')
}

const settle=()=>new Promise(resolve=>setImmediate(resolve))
async function sessionFor(original=apk(),options={}) {
  const {app}=await unpackAPK(original)
  bundle ??= buildSync({
    stdin:{resolveDir:dirname(fileURLToPath(import.meta.url)),contents:
      "export {dexActivity} from '../web/dex.ts'; export {Services} from '../web/services.ts'"},
    write:false,format:'iife',globalName:'sandbox',bundle:true,
  }).outputFiles[0].text
  const ctx={
    clearRect(){},setTransform(){},beginPath(){},roundRect(){},fill(){},stroke(){},
    arc(){},moveTo(){},lineTo(){},measureText:text=>({width:text.length*10}),fillText(){},
  }
  const surface={getContext:()=>ctx,setAttribute(){},remove(){}}
  const ui=runInNewContext(bundle+';sandbox',{
    crypto,queueMicrotask,TextEncoder,TextDecoder,performance,document:{createElement:()=>surface},
  })
  const storage=options.storage??new Map()
  const services=new ui.Services({getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)})
  const alerts=[],errors=[],posts=[]
  services.receive=(item,banner)=>alerts.push(banner)
  let active=true, publishing=false
  if (options.grant) services.decide(app,'notifications',options.grant)
  const session=ui.dexActivity({
    app,display:phone,dark:false,mount:{append(){}},frame(){assert.ok(!publishing)},source(){},ready(){},
    home(){},log(){},error:message=>errors.push(message),
    permissions:services.describe(app.id).permissions,
    request:options.request??((name,reply)=>services.request(app,name,reply)),
    isActive:()=>active,
    post(title,body,data) {
      posts.push({title,body,data})
      publishing=true
      try { return services.deliver(app,{title,body,data},true).delivered }
      finally { publishing=false }
    },
    cancelNotification:(id,tag)=>services.cancel(app,id,tag),
  },primaryDex(original))
  services.changed=()=>{
    // Mirrors the system shell's synchronous broadcast on inbox changes.
    session.event('configuration',JSON.stringify(services.describe(app.id)))
  }
  const label=()=>{
    assert.deepEqual(errors,[])
    return session.inspect().text[0]
  }
  function tap() {
    const {x,y,width,height}=session.inspect().controls[0]
    const point={x:x+width/2,y:y+height/2}
    session.touch('down',point)
    session.touch('up',point)
    return label()
  }
  function decide(value) {
    services.decide(app,'notifications',value)
  }
  function focus(value) {
    active=value
    session.event(active?'resume':'pause')
  }
  await settle()
  return {app,session,label,tap,decide,services,focus,alerts,posts,storage}
}

test('a packaged Java Activity requests notification access and posts, updates and cancels by tag and signed ID',sdkTest,async()=>{
  assert.deepEqual(apk(),sampleAPK('notifications'),'unsigned Local alerts builds are reproducible')
  const guest=await sessionFor()
  const {app,session,label,tap,decide,services,alerts,posts}=guest
  assert.deepEqual(app.android.permissions,[permission])
  assert.equal(label(),'Enable alerts')
  assert.equal(tap(),'Waiting')
  assert.equal(services.prompt,undefined)
  await settle()
  assert.equal(services.prompt?.permission,'notifications')
  assert.equal(services.prompt?.app.id,app.id)
  assert.equal(posts.length,0)
  decide('granted')
  await settle()
  assert.equal(label(),'Alert posted')
  const notifications=()=>services.state.notifications
  assert.equal(notifications().length,1)
  const message=notifications()[0]
  assert.equal(message.title,'New alert')
  assert.equal(message.body,'Local message 🪐')
  assert.equal(message.protocol,'local')
  assert.equal(message.app,app.id)
  const {smallIcon,...details}=message.data.android
  assert.ok(smallIcon>0)
  assert.deepEqual(details,{id:-7,tag:'item',channelId:'events',importance:4,autoCancel:true,ongoing:false,onlyAlertOnce:true})
  assert.equal(tap(),'Alert updated')
  assert.equal(notifications().length,1)
  assert.equal(notifications()[0].title,'Updated alert')
  assert.deepEqual(alerts,[true,false])
  assert.equal(tap(),'Alert removed')
  assert.equal(notifications().length,0)
  assert.equal(tap(),'Ongoing alerts')
  assert.equal(posts.length,4)
  assert.equal(notifications().length,2)
  services.clear()
  assert.equal(notifications().length,2)
  assert.equal(tap(),'One remaining')
  assert.equal(notifications().length,1)
  assert.equal(notifications()[0].data.android.tag,'')
  assert.equal(tap(),'All removed')
  assert.equal(notifications().length,0)
  session.dispose()
})

test('a denied or revoked permission blocks the Java notify call and survives reload only in the same profile',sdkTest,async()=>{
  const g=await sessionFor()
  assert.equal(g.tap(),'Waiting')
  await settle()
  g.decide('denied')
  await settle()
  assert.equal(g.label(),'Permission denied')
  assert.equal(g.posts.length,0)
  assert.equal(g.tap(),'Waiting')
  await settle()
  assert.equal(g.label(),'Permission denied')
  assert.equal(g.services.events.filter(e=>e.type==='permission.request').length,1)
  g.decide('granted')
  assert.equal(g.tap(),'Alert posted')
  g.session.dispose()
  const other=await sessionFor()
  assert.equal(other.label(),'Enable alerts')
  assert.equal(other.services.state.notifications.length,0)
  other.session.dispose()
  const restored=await sessionFor(apk(),{storage:g.storage})
  assert.equal(restored.label(),'Post alert')
  assert.equal(restored.services.state.notifications.length,1)
  restored.decide('denied')
  restored.session.restart()
  assert.equal(restored.tap(),'Waiting')
  await settle()
  assert.equal(restored.label(),'Permission denied')
  assert.equal(restored.posts.length,0)
  assert.equal(restored.services.prompt,undefined)
  restored.session.dispose()
})

test('an undeclared permission is denied even with a simulated grant and cannot trigger a prompt',sdkTest,async()=>{
  const original=buildTestAPK(source,manifest.replace(`<uses-permission android:name="${permission}"/>`,''))
  const g=await sessionFor(original,{grant:'granted'})
  assert.deepEqual(g.app.android.permissions,[])
  assert.equal(g.label(),'Enable alerts')
  assert.equal(g.tap(),'Waiting')
  await settle()
  assert.equal(g.label(),'Unavailable')
  assert.equal(g.services.prompt,undefined)
  assert.equal(g.services.events.filter(e=>e.type==='permission.request').length,0)
  assert.equal(g.posts.length,0)
  g.session.dispose()
})

test('an in-flight request follows Activity recreation, waits for resume, and delivers once to a live task',sdkTest,async()=>{
  const replies=[]
  const g=await sessionFor(apk(),{request:(name,reply)=>replies.push([name,reply])})
  assert.equal(g.tap(),'Waiting')
  await settle()
  assert.equal(replies.length,1)
  assert.equal(replies[0][0],'notifications')
  // Exercise collection and recreation while the request owns a copy of
  // the original String[] and its callback has no live Activity reference.
  for (let i=0;i<80;i++) g.session.event('configuration',JSON.stringify({dark:!(i%2)}))
  assert.equal(g.label(),'Enable alerts')
  g.focus(false)
  g.decide('granted')
  replies[0][1](true)
  replies[0][1](false)
  await settle()
  assert.equal(g.posts.length,0)
  g.focus(true)
  await settle()
  assert.equal(g.label(),'Alert posted')
  assert.equal(g.posts.length,1)
  g.decide('ask')
  assert.equal(g.tap(),'Waiting')
  await settle()
  assert.equal(replies.length,2)
  g.session.restart()
  replies[1][1](true)
  await settle()
  assert.equal(g.label(),'Enable alerts')
  assert.equal(g.posts.length,1)
  g.tap()
  await settle()
  assert.equal(replies.length,3)
  g.session.dispose()
  replies[2][1](true)
  await settle()
  assert.equal(g.posts.length,1)
})

test('multiple pending requests use one prompt and ignore stale answers after a newer configuration',sdkTest,async()=>{
  const replies=[]
  const g=await sessionFor(apk(),{request:(name,reply)=>replies.push([name,reply])})
  for(let i=0;i<8;i++) assert.equal(g.tap(),'Waiting')
  await settle()
  assert.equal(replies.length,1)
  g.decide('denied')
  replies[0][1](true)
  await settle()
  assert.equal(g.label(),'Permission denied')
  assert.equal(g.posts.length,0)
  assert.equal(replies.length,1)
  g.decide('ask')
  for(let i=0;i<10;i++) assert.equal(g.tap(),'Waiting')
  await settle()
  assert.equal(replies.length,2)
  g.decide('granted')
  replies[1][1](true)
  await settle()
  assert.equal(g.label(),'Alert posted')
  assert.equal(g.posts.length,10)
  assert.equal(g.services.state.notifications.length,1)
  g.session.dispose()
})

test('a request from onCreate waits for each declared capability and delivers one ordered result array',sdkTest,async()=>{
  const original=buildTestAPK(source.replace('setContentView(button);','setContentView(button); onClick(button);'),
    manifest.replace('<application','<uses-permission android:name="android.permission.CAMERA"/><application'))
  const g=await sessionFor(original)
  assert.equal(g.label(),'Waiting')
  assert.equal(g.services.prompt?.permission,'notifications')
  g.decide('granted')
  await settle()
  assert.equal(g.services.prompt?.permission,'camera')
  assert.equal(g.posts.length,0)
  g.services.decide(g.app,'camera','denied')
  await settle()
  assert.equal(g.label(),'Alert posted')
  assert.equal(g.posts.length,1)
  g.session.dispose()
})
