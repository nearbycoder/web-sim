import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { byId, metrics } from '../runtime/devices.mjs'
import { browserInput } from '../web/engine-input.mjs'

const display=()=>({px:200,py:400,width:100,height:200})
const left={x:20,y:40},right={x:180,y:360}
const ids=list=>Array.from(list,t=>t.identifier)

// Use the canvas's realm for all events. Snapshot the Touch objects so a
// subsequent move or release cannot silently update an earlier event.
function surface() {
  class Event {constructor(type,init){this.type=type;Object.assign(this,init)}}
  class Touch {constructor(init){Object.assign(this,init);Object.freeze(this)}}
  const view={PointerEvent:class extends Event {},MouseEvent:class extends Event {},
    TouchEvent:class extends Event {},Touch,scrollX:10,scrollY:20,screenX:90,screenY:120}
  return {events:[],focuses:0,ownerDocument:{defaultView:view},
    getBoundingClientRect:()=>({left:15.5,top:-8.75,width:150,height:300}),
    focus(){this.focuses++},dispatchEvent(e){this.events.push(e)}}
}

// Pointer IDs identify the two controls. Touch IDs identify a single press.
function touchId(canvas,pointerId) {
  const start=canvas.events.findLast((e,i)=>e.type==='touchstart' && canvas.events[i-1]?.pointerId===pointerId)
  return start.changedTouches[0].identifier
}

function checkContact(canvas,type,id,active,changed=touchId(canvas,id)) {
  const view=canvas.ownerDocument.defaultView
  const [pointer,event]=canvas.events.slice(-2)
  const cause={start:'down',move:'move',end:'up',cancel:'cancel'}[type]
  assert.ok(pointer instanceof view.PointerEvent)
  assert.ok(event instanceof view.TouchEvent)
  assert.deepEqual([pointer.type,pointer.pointerType,pointer.pointerId,pointer.isPrimary],
    ['pointer'+cause,'touch',id,id===42])
  assert.deepEqual([pointer.button,pointer.buttons],[type==='move'?-1:0,+active.includes(id)])
  assert.equal(event.type,'touch'+type)
  assert.deepEqual(ids(event.changedTouches),[changed])
  const contacts=active.map(slot=>touchId(canvas,slot))
  assert.deepEqual(ids(event.touches),contacts)
  assert.deepEqual(ids(event.targetTouches),contacts)
  const finger=event.changedTouches[0]
  assert.deepEqual([finger.clientX,finger.clientY,finger.force],
    [pointer.clientX,pointer.clientY,active.includes(id)?0.5:0])
  if (active.includes(id)) assert.equal(finger,event.touches[active.indexOf(id)])
  for (const t of [...event.touches,finger]) {
    assert.ok(t instanceof view.Touch)
    assert.equal(t.target,canvas)
    assert.deepEqual([t.pageX,t.pageY,t.screenX,t.screenY],[t.clientX+10,t.clientY+20,t.clientX+90,t.clientY+120])
  }
  return pointer
}

test('a fresh Unity contact cannot inherit movement from the preceding release',()=>{
  for (const second of [false,true]) {
    const canvas=surface(),input=browserInput(()=>canvas,display,true)
    input.oil.game_touch(true)
    const send=second?input.secondTouch:input.touch
    const hold=second?input.touch:input.secondTouch
    hold('down',{x:100,y:200})
    const held=canvas.events.at(-1).changedTouches[0]
    for (const finish of ['up','cancel']) {
      send('down',left)
      send(finish,left)
      // The WebGL player can still have the ended touch in its previous
      // sample when another press arrives before the next game frame.
      const end=canvas.events.at(-1).changedTouches[0]
      send('down',right)
      const start=canvas.events.at(-1),fresh=start.changedTouches[0]
      assert.notEqual(fresh.identifier,end.identifier)
      assert.notEqual(fresh.identifier,held.identifier)
      const pair=second?[held.identifier,fresh.identifier]:[fresh.identifier,held.identifier]
      assert.deepEqual(ids(start.touches),pair)
      // Emscripten indexes touches by identifier, then enumerates the
      // numeric keys in ascending order when building Unity's input list.
      assert.ok(pair[0]<pair[1])
      send('move',left)
      assert.deepEqual(ids(canvas.events.at(-1).touches),pair)
      send('up',left)
      assert.deepEqual(ids(canvas.events.at(-1).changedTouches),[fresh.identifier])
      assert.deepEqual(ids(canvas.events.at(-1).touches),[held.identifier])
    }
    hold('up',left)
    assert.ok(canvas.events.every(e=>/^(touch|pointer)/.test(e.type)))
  }
})

test('Unity sends independent dual-stick movement and complete TouchLists on the original canvas',()=>{
  const first=surface(),next=surface()
  let current=first
  const input=browserInput(()=>current,display,true)
  input.oil.game_touch(true)
  assert.equal(input.multiTouch(),true)
  input.touch('down',left)
  checkContact(first,'start',42,[42])
  current=next
  input.secondTouch('down',right)
  checkContact(first,'start',43,[42,43])
  const start=first.events.at(-1)
  for (let i=1;i<=100;i++) {
    input.touch('move',{x:left.x+i,y:left.y+2*i})
    checkContact(first,'move',42,[42,43])
    input.secondTouch('move',{x:right.x-i,y:right.y-2*i})
    checkContact(first,'move',43,[42,43])
    assert.deepEqual(Array.from(first.events.at(-1).touches,t=>[t.clientX,t.clientY]),
      [[30.5+0.75*i,21.25+1.5*i],[150.5-0.75*i,261.25-1.5*i]])
  }
  assert.deepEqual(Array.from(start.touches,t=>[t.clientX,t.clientY]),[[30.5,21.25],[150.5,261.25]])
  assert.equal(first.events.length,404)
  const p=first.events.filter(e=>e.type==='pointermove')
  for (const id of [42,43]) {
    const moves=p.filter(e=>e.pointerId===id)
    const sum=key=>moves.reduce((n,e)=>n+e[key],0)
    assert.deepEqual([sum('movementX'),sum('movementY')],id===42?[75,150]:[-75,-150])
  }
  input.touch('up',left)
  checkContact(first,'end',42,[43])
  input.touch('down',left)
  checkContact(first,'start',42,[42,43])
  input.secondTouch('up',right)
  checkContact(first,'end',43,[42])
  input.secondTouch('down',right)
  checkContact(first,'start',43,[42,43])
  input.cancelFirst()
  checkContact(first,'cancel',42,[43])
  input.secondTouch('move',left)
  checkContact(first,'move',43,[43])
  input.secondTouch('cancel',right)
  const end=checkContact(first,'cancel',43,[])
  assert.deepEqual([end.clientX,end.clientY],[30.5,21.25])
  assert.equal(first.focuses,1)
  assert.equal(next.events.length,0)
  input.secondTouch('down',right)
  checkContact(next,'start',43,[43])
  input.touch('down',left)
  checkContact(next,'start',42,[42,43])
  input.secondTouch('cancel',left)
  checkContact(next,'cancel',43,[42])
  input.touch('up',right)
  checkContact(next,'end',42,[])
  assert.ok([...first.events,...next.events].every(e=>/^(pointer|touch)/.test(e.type)))
})

test('secondary input requires an opted-in game and a live contact for every move or release',()=>{
  const canvas=surface(),compose=browserInput(()=>canvas,display,false),input=browserInput(()=>canvas,display,true)
  compose.oil.game_touch(true)
  for (const host of [compose,input]) {
    assert.equal(host.multiTouch(),false)
    for (const action of ['down','move','up','cancel']) host.secondTouch(action,right)
  }
  assert.deepEqual([canvas.events.length,canvas.focuses],[0,0])
  input.oil.game_touch(true)
  input.secondTouch('down',right)
  input.secondTouch('down',left)
  input.oil.game_touch(false)
  input.touch('move',left)
  input.touch('up',left)
  input.cancelFirst()
  assert.equal(input.multiTouch(),true)
  assert.equal(canvas.events.length,2)
  input.cancel()
  input.cancel()
  checkContact(canvas,'cancel',43,[])
  input.secondTouch('move',left)
  input.secondTouch('up',left)
  assert.equal(canvas.events.length,4)
  input.oil.game_touch(false)
  input.touch('down',left)
  input.oil.game_touch(true)
  assert.equal(input.multiTouch(),false)
  input.touch('up',left)
  assert.deepEqual(canvas.events.slice(4).map(e=>e.type),['pointerdown','mousedown','pointerup','mouseup','click'])
})

test('a replacement contact started inside touchcancel survives the original cancellation',()=>{
  for (const replaceSecond of [false,true]) {
    const canvas=surface(),input=browserInput(()=>canvas,display,true)
    input.oil.game_touch(true)
    input.touch('down',left)
    input.secondTouch('down',right)
    const first=touchId(canvas,42)
    canvas.dispatchEvent=e=>{
      canvas.events.push(e)
      if (e.type==='touchcancel' && e.changedTouches[0].identifier===first) {
        if (replaceSecond) {
          input.secondTouch('up',right)
          input.secondTouch('down',left)
        } else input.touch('down',right)
      }
    }
    input.cancel()
    const id=replaceSecond?43:42
    assert.deepEqual(ids(canvas.events.at(-1).touches),[touchId(canvas,id)])
    const send=replaceSecond?input.secondTouch:input.touch
    send('move',left)
    checkContact(canvas,'move',id,[id])
    send('up',right)
    checkContact(canvas,'end',id,[])
  }
})

test('synchronous cancellation from pointerdown cannot send a late touchstart',()=>{
  const canvas=surface(),input=browserInput(()=>canvas,display,true)
  input.oil.game_touch(true)
  input.touch('down',left)
  canvas.dispatchEvent=e=>{
    canvas.events.push(e)
    if (e.type==='pointerdown') input.secondTouch('cancel',right)
  }
  input.secondTouch('down',right)
  assert.deepEqual(canvas.events.slice(2).map(e=>e.type),['pointerdown','pointercancel','touchcancel'])
  const canceled=canvas.events.at(-1).changedTouches[0].identifier
  assert.notEqual(canceled,touchId(canvas,42))
  checkContact(canvas,'cancel',43,[42],canceled)
  input.touch('up',left)
  checkContact(canvas,'end',42,[])
})

const {outputFiles}=buildSync({entryPoints:['web/unity.ts'],bundle:true,format:'iife',globalName:'host',write:false})
function gameSession(maxTouchPoints=0) {
  const canvas=surface(),device=byId.get('galaxy-z-fold8')
  const timers=new Map()
  let poll,now=0,frames=0,token=0
  const setTimeout=(fn,delay)=>{timers.set(++token,{fn,at:now+delay});return token}
  const tick=ms=>{
    now+=ms
    for(const [id,{fn,at}] of timers) if(at<=now){timers.delete(id);fn()}
  }
  const page={simTouch:true,simGL:{getExtension:()=>null},simResize(_scale,_padding,width,height){Object.assign(canvas,{width,height})},
    game:{Module:{pauseMainLoop(){},resumeMainLoop(){}},Quit:async()=>{}}}
  const frame={style:{},setAttribute(){},remove(){},contentWindow:page,contentDocument:{querySelector:s=>s==='canvas'?canvas:null}}
  const context={TextEncoder,TextDecoder,queueMicrotask,performance:{now:()=>now},navigator:{maxTouchPoints},
    document:{createElement:tag=>tag==='iframe'?frame:{getContext:()=>({drawImage(){}})},getElementById:()=>null},
    window:{setInterval(fn){poll=fn;return 1},clearInterval(){},setTimeout},
    setTimeout,clearTimeout:id=>timers.delete(id),requestAnimationFrame(){return 1},cancelAnimationFrame(){}}
  runInNewContext(outputFiles[0].text,context)
  const session=context.host.unity({app:{id:'offline'},mount:{append(){}},device,display:metrics(device,true),
    frame(){frames++},source(){},ready(){},error(message){assert.fail(message)}})
  const ready=()=>{frame.onload();poll();assert.equal(session.multiTouch(),true)}
  ready()
  return {session,device,canvas,ready,frames:()=>frames,page,tick,timers,async advance(count) {
    for(let i=0;i<count;i++) {
      tick(50)
      page.simFrame()
      await Promise.resolve()
    }
  }}
}

test('Unity samples a desktop tap before its release, without delaying a longer press or a hardware touch',t=>{
  for(const points of [0,2]) {
    const {session,canvas,tick,page,timers}=gameSession(points)
    t.after(()=>session.dispose())
    session.touch('down',left)
    assert.equal(timers.size,points?0:1)
    tick(118)
    session.touch('up',left)
    assert.deepEqual(canvas.events.map(e=>e.type),points?['pointerdown','touchstart','pointerup','touchend']:['pointerdown','touchstart'])
    tick(82)
    page.simFrame()
    checkContact(canvas,'end',42,[])
    assert.equal(timers.size,0)
    session.touch('down',left)
    tick(16)
    page.simFrame()
    session.touch('move',right)
    checkContact(canvas,'move',42,[42])
    tick(504)
    session.touch('up',right)
    checkContact(canvas,'end',42,[])
    assert.equal(canvas.events.length,10)
  }
})

test('both Unity sticks preserve their first sample, queued positions and release order',t=>{
  const {session,canvas,tick,page}=gameSession()
  t.after(()=>session.dispose())
  session.touch('down',left)
  session.secondTouch('down',right)
  const p={...right}
  tick(8)
  session.secondTouch('move',p)
  session.touch('move',right)
  tick(8)
  p.x=left.x
  session.secondTouch('move',p)
  session.secondTouch('up',p)
  session.touch('up',right)
  assert.equal(canvas.events.length,4)
  page.simFrame()
  const events=canvas.events.filter(e=>e.type.startsWith('touch'))
  assert.deepEqual(events.map(e=>e.type),['touchstart','touchstart','touchmove','touchmove','touchmove','touchend','touchend'])
  const first=touchId(canvas,42),second=touchId(canvas,43)
  assert.deepEqual(events.map(e=>e.changedTouches[0].identifier),[first,second,second,first,second,second,first])
  assert.deepEqual(events.map(e=>ids(e.touches)),[[first],[first,second],[first,second],[first,second],[first,second],[first],[]])
  assert.equal(events[2].changedTouches[0].clientX,events[1].changedTouches[0].clientX)
  assert.equal(events[4].changedTouches[0].clientX,events[0].changedTouches[0].clientX)
})

test('a stalled Unity frame bounds the desktop wait by elapsed time and event count',t=>{
  const {session,canvas,tick,page,timers}=gameSession()
  t.after(()=>session.dispose())
  session.touch('down',left)
  tick(118)
  session.touch('up',left)
  tick(131)
  assert.equal(canvas.events.length,2)
  tick(1)
  checkContact(canvas,'end',42,[])
  session.touch('down',left)
  for(let i=0;i<64;i++) session.touch('move',{x:i,y:i})
  assert.equal(canvas.events.length,6+64*2)
  assert.equal(timers.size,0)
  page.simFrame()
  session.touch('up',right)
  assert.equal(canvas.events.length,8+64*2)
})

test('canceling one waiting stick does not flush or drop the other, even on a rapid replacement',t=>{
  const {session,canvas,page,timers}=gameSession()
  t.after(()=>session.dispose())
  session.touch('down',left)
  session.secondTouch('down',right)
  session.touch('move',right)
  session.secondTouch('move',left)
  session.cancelFirst()
  checkContact(canvas,'cancel',42,[43])
  session.touch('down',right)
  session.touch('up',right)
  assert.equal(canvas.events.length,8)
  page.simFrame()
  assert.deepEqual(canvas.events.slice(8).map(e=>e.type),['pointermove','touchmove','pointerup','touchend'])
  checkContact(canvas,'end',42,[43])
  session.secondTouch('cancel',right)
  checkContact(canvas,'cancel',43,[])
  assert.equal(timers.size,0)
})

test('a rapid desktop re-press ends the prior contact without creating a second finger',t=>{
  const {session,canvas,page,timers}=gameSession()
  t.after(()=>session.dispose())
  session.touch('down',left)
  session.touch('up',left)
  const oldTimer=[...timers.values()][0].fn
  session.touch('down',right)
  session.touch('move',left)
  oldTimer()
  assert.deepEqual(canvas.events.map(e=>e.type),['pointerdown','touchstart','pointerup','touchend','pointerdown','touchstart'])
  assert.notEqual(canvas.events[1].changedTouches[0].identifier,touchId(canvas,42))
  checkContact(canvas,'start',42,[42])
  page.simFrame()
  checkContact(canvas,'move',42,[42])
  session.touch('up',left)
  checkContact(canvas,'end',42,[])
})

test('an old Unity timer or post-loop callback cannot deliver input into a restarted session',t=>{
  const {session,canvas,page,timers,ready}=gameSession()
  t.after(()=>session.dispose())
  session.touch('down',left)
  session.touch('move',right)
  session.touch('up',right)
  const oldTimer=[...timers.values()][0].fn,oldFrame=page.simFrame
  session.restart()
  assert.equal(timers.size,0)
  checkContact(canvas,'cancel',42,[])
  ready()
  session.touch('down',right)
  session.touch('up',right)
  oldTimer()
  oldFrame()
  assert.equal(canvas.events.length,6)
  checkContact(canvas,'start',42,[42])
  page.simFrame()
  checkContact(canvas,'end',42,[])
  assert.equal(timers.size,0)
})

test('a guest canceling during queued input cannot move or lift a replacement contact',t=>{
  const {session,canvas,page}=gameSession()
  t.after(()=>session.dispose())
  session.touch('down',left)
  session.touch('move',right)
  session.touch('up',right)
  canvas.dispatchEvent=e=>{
    canvas.events.push(e)
    if(e.type==='touchmove'){
      session.cancel()
      session.touch('down',right)
      session.touch('up',right)
    }
  }
  page.simFrame()
  assert.deepEqual(canvas.events.map(e=>e.type),['pointerdown','touchstart','pointermove','touchmove',
    'pointercancel','touchcancel','pointerdown','touchstart'])
  page.simFrame()
  checkContact(canvas,'end',42,[])
})

test('an adaptive Unity buffer stays fixed through a dual-stick hold and can adjust after release',async t=>{
  const {session,canvas,device,frames,advance}=gameSession()
  t.after(()=>session.dispose())
  const size=()=>[canvas.width,canvas.height],initial=size()
  session.touch('down',left)
  session.secondTouch('down',right)
  await advance(32)
  assert.deepEqual(size(),initial)
  session.touch('up',left)
  await advance(32)
  assert.deepEqual(size(),initial)
  assert.equal(frames(),64)
  assert.equal(await session.snapshot(128),canvas)
  // A requested native capture still needs two real game frames to finish.
  const shot=session.snapshot()
  await advance(2)
  const copy=await shot,d=metrics(device,true)
  assert.deepEqual([copy.width,copy.height],[d.px,d.py])
  assert.deepEqual(size(),initial)
  session.secondTouch('up',right)
  await advance(32)
  assert.ok(canvas.width<initial[0] && canvas.height<initial[1])
})

for (const queued of [false,true]) test('Unity pause, restart, folding and disposal release both contacts without late taps'+
  (queued?' with a pending move and lift':''),()=>{
  const {session,device,canvas,ready,tick}=gameSession()
  for (const action of ['pause','restart','fold','dispose']) {
    canvas.events.length=0
    session.touch('down',left)
    session.secondTouch('down',right)
    if (queued) {
      session.touch('move',right)
      session.secondTouch('up',right)
    }
    if (action==='pause') session.event('pause')
    else if (action==='fold') session.resize(device,metrics(device,false))
    else session[action]()
    session.touch('up',left)
    session.secondTouch('up',right)
    tick(300)
    assert.deepEqual(canvas.events.map(e=>e.type),['pointerdown','touchstart','pointerdown','touchstart',
      'pointercancel','touchcancel','pointercancel','touchcancel'])
    assert.deepEqual(ids(canvas.events[5].touches),ids(canvas.events[3].changedTouches))
    assert.deepEqual(ids(canvas.events[5].changedTouches),ids(canvas.events[1].changedTouches))
    assert.deepEqual(ids(canvas.events[7].changedTouches),ids(canvas.events[3].changedTouches))
    assert.deepEqual(ids(canvas.events[7].touches),[])
    assert.deepEqual([canvas.events[4].pointerId,canvas.events[6].pointerId],[42,43])
    if (action==='pause') session.event('resume')
    if (action==='restart') ready()
  }
})
