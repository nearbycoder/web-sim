import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { setImmediate } from 'node:timers/promises'
import { build } from 'esbuild'
import { byId,metrics } from '../runtime/devices.mjs'
import makeSystem from '../runtime/wasm/system.mjs'

// Hold host package reads open to force rotations and changes of foreground
// between selecting an APK and attaching its VM. Real Oil controls each task.
const {outputFiles}=await build({
  entryPoints:['web/tasks.ts'],format:'iife',globalName:'modules',bundle:true,write:false,
  plugins:[{name:'lazy-guests',setup(build){
    build.onResolve({filter:/^\.\/(android|compose|dex|dex-preferences\.mjs|ios|packages|swiftsource|unity)$/},args=>({
      path:args.path.slice(2),namespace:'guest',
    }))
    build.onLoad({filter:/.*/,namespace:'guest'},({path})=>({contents:
      path==='dex-preferences.mjs'?'export const openDexPreferences=(...args)=>globalThis.storage(...args)':
      path==='packages'?'export const apkProgram=(...args)=>globalThis.read(...args)':
      'export const '+(path==='dex'?'dexActivity':path)+'=(...args)=>globalThis.mount(...args)',
    }))
  }}],
})
const d=byId.get('galaxy-z-fold8'),opened=metrics(d,true,false),closed=metrics(d,false,false)
const android=()=>({id:'test',engine:'APK',android:{activity:'example.Activity',dexCount:1}})
function fixture(t,storage=async app=>({id:app.id}),onEvent,duringMount) {
  const oil=makeSystem(),ids=new Map(),calls=[],reads=[],mounts=[],cancelled=[]
  const drawn=[]
  let failDraw=false
  const canvas=new Proxy({
    drawImage(source){
      if(failDraw) {failDraw=false;throw new Error('Compositor failed')}
      drawn.push(source)
    },
    measureText:text=>({width:text.length*6}),
  },{get:(obj,key)=>obj[key]??(()=>{})})
  const element=()=>({classList:{toggle(){}},append(){},remove(){},getContext:()=>canvas})
  const document={createElement:element,addEventListener(){},removeEventListener(){}}
  const context={storage,Error,performance,AbortController,queueMicrotask,document,window:{setTimeout:()=>1},clearTimeout,
    requestAnimationFrame:()=>1,cancelAnimationFrame(){},
    read(app,signal){return new Promise((finish,fail)=>reads.push({signal,app,finish,fail}))},
    mount(launch,_dex,_strings,preferences){
      if(launch.app.engine==='APK')assert.equal(preferences.id,launch.app.id)
      mounts.push(launch)
      const overrides=duringMount?.(launch)
      if(!duringMount)queueMicrotask(()=>launch.ready())
      return {event:(name,value)=>{calls.push([launch.app.id,name,value]);onEvent?.(name,value)},
        resize(){},sound(){},key(){},dispose(){},capture:()=>null,...overrides}
    }}
  runInNewContext(outputFiles[0].text,context)
  const hardware={battery:78,online:true,charging:false,wifi:true,airplane:false,dark:false,permissions:{notifications:'denied'}}
  const services={oil,state:{hardware},handle(id){
    if(!ids.has(id))ids.set(id,oil.add_app())
    return ids.get(id)
  },cancelPrompts(app){cancelled.push(app.id)},log(){},describe(){return hardware}}
  const layer=element()
  const tasks=new context.modules.TaskList(element(),services,()=>{},()=>{},layer)
  t.after(()=>tasks.shutdown())
  return {tasks,hardware,calls,reads,mounts,cancelled,layer,drawn,failNext(){failDraw=true}}
}
function complete(read) {
  read.finish({dex:new Uint8Array(),strings:new Map(),internet:true,networkSecurityConfig:false,permissions:[]})
}

test('an unresolved app uses the latest display and appearance and receives queued events once',async t=>{
  const {tasks,hardware,calls,reads,mounts}=fixture(t)
  const app=android()
  tasks.open(app,d,closed,'apk',false)
  tasks.event(app.id,'push','queued')
  assert.equal(tasks.current.state,'loading')
  tasks.focus(false,false)
  hardware.dark=true
  tasks.open(app,d,opened,'apk',true)
  assert.equal(reads.length,1)
  complete(reads[0])
  await setImmediate()
  assert.equal(tasks.current.state,'live')
  assert.equal(mounts.length,1)
  assert.equal(mounts[0].display,opened)
  assert.equal(mounts[0].muted,true)
  assert.equal(mounts[0].dark,true)
  assert.deepEqual(mounts[0].permissions,{notifications:'denied'})
  assert.equal(mounts[0].isActive(),true)
  assert.equal(app.android.internet,true)
  assert.equal(app.android.networkSecurityConfig,false)
  assert.deepEqual(calls.filter(([,name])=>name==='push'),[['test','push','queued']])
})

test('closing or replacing a pending package cannot mount, fail or send messages to its successor',async t=>{
  const {tasks,reads,calls,mounts,cancelled}=fixture(t)
  const app=android()
  tasks.open(app,d,opened,'apk',false)
  tasks.event(app.id,'notification','obsolete')
  tasks.close(app)
  assert.ok(reads[0].signal.aborted)
  tasks.open(app,d,opened,'apk',false)
  tasks.open(app,d,closed,'apk',false,true)
  assert.ok(reads[1].signal.aborted)
  complete(reads[2])
  await setImmediate()
  complete(reads[0])
  reads[1].fail(new Error('stale'))
  await setImmediate()
  assert.equal(mounts.length,1)
  assert.equal(mounts[0].display,closed)
  assert.equal(tasks.current.state,'live')
  assert.equal(calls.some(([,name])=>name==='notification'),false)
  tasks.close(app)
  tasks.open(app,d,opened,'apk',false)
  mounts[0].error('stale renderer')
  mounts[0].ready()
  assert.equal(tasks.current.state,'loading')
  reads[3].fail(new Error('current error'))
  await setImmediate()
  assert.equal(tasks.current.state,'error')
  assert.equal(tasks.current.message,'current error')
  // Three terminated tasks plus the current launch error. Stale callbacks
  // must leave the new instance's permission requests alone.
  assert.deepEqual(cancelled,[app.id,app.id,app.id,app.id])
})

test('a delayed task finishing behind another engine stays paused and resumes on the same instance',async t=>{
  const {tasks,reads,mounts,calls}=fixture(t)
  const app=android(),game={id:'game',engine:'Unity'}
  tasks.open(app,d,closed,'apk',false)
  tasks.open(game,d,opened,'unity',false)
  await setImmediate()
  assert.equal(tasks.current.state,'live')
  complete(reads[0])
  await setImmediate()
  assert.equal(tasks.current.app,game)
  assert.equal(tasks.get(app.id).foreground,false)
  assert.equal(mounts.find(l=>l.app===app).isActive(),false)
  assert.equal(calls.findLast(([id])=>id===app.id)[1],'pause')
  tasks.open(app,d,opened,'apk',false)
  assert.equal(tasks.current.foreground,true)
  assert.equal(mounts.find(l=>l.app===app).isActive(),true)
  assert.equal(calls.findLast(([id])=>id===app.id)[1],'resume')
  assert.equal(mounts.length,2)
})

test('only a verified APK can open storage and closing it during a read cannot mount a stale VM',async t=>{
  const opened=[]
  const {tasks,reads,mounts}=fixture(t,app=>new Promise(resolve=>opened.push(()=>resolve({id:app.id}))))
  const app=android()
  tasks.open(app,d,closed,'apk',false)
  reads[0].fail(new Error('invalid archive'))
  await setImmediate()
  assert.equal(opened.length,0)
  tasks.open(app,d,closed,'apk',false,true)
  complete(reads[1])
  await setImmediate()
  assert.equal(opened.length,1)
  tasks.close(app)
  tasks.open(app,d,closed,'apk',false)
  opened[0]()
  await setImmediate()
  assert.equal(mounts.length,0)
  complete(reads[2])
  await setImmediate()
  opened[1]()
  await setImmediate()
  assert.equal(mounts.length,1)
  assert.equal(tasks.current.state,'live')
})


test('a synchronous replacement during delivery cannot drain the retired queue into the next launch',async t=>{
  const app=android()
  const {tasks,reads,mounts,calls}=fixture(t,undefined,(name,value)=>{
    if (name==='push' && value==='first') tasks.open(app,d,opened,'apk',false,true)
  })
  tasks.open(app,d,closed,'apk',false)
  tasks.event(app.id,'push','first')
  tasks.event(app.id,'push','stale')
  complete(reads[0])
  await setImmediate()
  assert.equal(reads.length,2)
  assert.equal(tasks.current.state,'loading')
  assert.equal(mounts[0].isActive(),false)
  tasks.event(app.id,'push','next')
  complete(reads[1])
  await setImmediate()
  assert.equal(tasks.current.state,'live')
  assert.equal(mounts[1].isActive(),true)
  assert.deepEqual(calls.filter(([,name])=>name==='push').map(call=>call[2]),['first','next'])
})

test('recent task order follows resumes and reference retirement through a shutdown',async t=>{
  const {tasks,cancelled}=fixture(t)
  const first={id:'one',engine:'Unity'},second={id:'two',engine:'Unity'},reference=android()
  tasks.open(first,d,closed,'unity',false)
  tasks.open(second,d,closed,'unity',false)
  tasks.open(first,d,closed,'unity',false)
  assert.deepEqual([...tasks.recent],[first,second])
  tasks.open(reference,d,closed,'android',false)
  assert.deepEqual([...tasks.recent],[reference,first,second])
  tasks.open(second,d,closed,'unity',true)
  assert.deepEqual([...tasks.recent],[second,first])
  assert.equal(tasks.get(reference.id),undefined)
  await setImmediate()
  tasks.shutdown()
  assert.equal(tasks.current,undefined)
  assert.equal(tasks.recent.length,0)
  assert.deepEqual(cancelled,[reference.id,second.id,first.id])
})

test('an engine reporting ready inside mount receives its pending events on the returned session once',async t=>{
  const app={id:'fast',engine:'Unity'}
  const {tasks,calls}=fixture(t,undefined,undefined,launch=>{
    launch.ready()
    launch.ready()
  })
  tasks.open(app,d,opened,'unity',false)
  tasks.event(app.id,'push','waiting')
  await setImmediate()
  assert.equal(tasks.current.state,'live')
  assert.deepEqual(calls.map(([,name])=>name),['configuration','push'])
  assert.equal(calls.at(-1)[2],'waiting')
})

test('a mount failure after an early ready discards its queue and leaves the next launch clean',async t=>{
  const app={id:'fast',engine:'Unity'}
  let first=true
  const {tasks,calls}=fixture(t,undefined,undefined,launch=>{
    launch.ready()
    if(first) {first=false;throw new Error('Failed mount')}
  })
  tasks.open(app,d,opened,'unity',false)
  tasks.event(app.id,'push','stale')
  await setImmediate()
  assert.equal(tasks.current.state,'error')
  assert.equal(tasks.current.message,'Failed mount')
  tasks.open(app,d,closed,'unity',false)
  tasks.event(app.id,'push','current')
  await setImmediate()
  assert.equal(tasks.current.state,'live')
  assert.deepEqual(calls.filter(([,name])=>name==='push').map(([,_,data])=>data),['current'])
})

test('indicator captures retry failed composites and never cache a retired session over its successor',async t=>{
  const app={id:'compose',engine:'Compose'},surfaces=[]
  const {tasks,mounts,layer,drawn,failNext}=fixture(t,undefined,undefined,launch=>{
    const surface={width:opened.px,height:opened.py}
    surfaces.push(surface)
    launch.ready()
    return {capture(){return surface},darkMode:()=>false}
  })
  const open=async()=>{
    tasks.open(app,d,opened,'compose',false,true)
    await setImmediate()
    tasks.statusBar(opened,true)
    drawn.length=0
    return tasks.current.session
  }
  const first=await open()
  assert.equal(layer.hidden,false)
  failNext()
  assert.throws(()=>first.capture(),/Compositor failed/)
  const canvas=first.capture()
  assert.deepEqual(drawn,[surfaces[0],layer])
  assert.equal(first.capture(),canvas)
  assert.equal(drawn.length,2)
  mounts[0].frame()
  assert.equal(first.capture(),canvas)
  assert.equal(drawn.length,4)
  const second=await open()
  assert.equal(first.capture(),surfaces[0])
  assert.equal(drawn.length,0)
  assert.equal(second.capture(),canvas)
  assert.deepEqual(drawn,[surfaces[1],layer])
  surfaces[1].width--
  assert.equal(second.capture(),surfaces[1])
  tasks.statusBar(opened,false)
  assert.equal(layer.hidden,true)
  assert.equal(canvas.width,0)
  assert.equal(layer.height,0)
})
