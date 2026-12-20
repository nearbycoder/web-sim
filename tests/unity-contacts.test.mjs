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

function checkContact(canvas,type,id,active) {
  const view=canvas.ownerDocument.defaultView
  const [pointer,event]=canvas.events.slice(-2)
  const cause={start:'down',move:'move',end:'up',cancel:'cancel'}[type]
  assert.ok(pointer instanceof view.PointerEvent)
  assert.ok(event instanceof view.TouchEvent)
  assert.deepEqual([pointer.type,pointer.pointerType,pointer.pointerId,pointer.isPrimary],
    ['pointer'+cause,'touch',id,id===42])
  assert.deepEqual([pointer.button,pointer.buttons],[type==='move'?-1:0,+active.includes(id)])
  assert.equal(event.type,'touch'+type)
  assert.deepEqual(ids(event.changedTouches),[id])
  assert.deepEqual(ids(event.touches),active)
  assert.deepEqual(ids(event.targetTouches),active)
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
    canvas.dispatchEvent=e=>{
      canvas.events.push(e)
      if (e.type==='touchcancel' && e.changedTouches[0].identifier===42) {
        if (replaceSecond) {
          input.secondTouch('up',right)
          input.secondTouch('down',left)
        } else input.touch('down',right)
      }
    }
    input.cancel()
    const id=replaceSecond?43:42
    assert.deepEqual(ids(canvas.events.at(-1).touches),[id])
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
  checkContact(canvas,'cancel',43,[42])
  input.touch('up',left)
  checkContact(canvas,'end',42,[])
})

test('Unity pause, restart, folding and disposal release both contacts without late taps',()=>{
  const canvas=surface(),device=byId.get('galaxy-z-fold8')
  let poll
  const page={simTouch:true,simGL:{getExtension:()=>null},simResize(_scale,_padding,width,height){Object.assign(canvas,{width,height})},
    game:{Module:{pauseMainLoop(){},resumeMainLoop(){}},Quit:async()=>{}}}
  const frame={style:{},setAttribute(){},remove(){},contentWindow:page,contentDocument:{querySelector:s=>s==='canvas'?canvas:null}}
  const context={TextEncoder,TextDecoder,performance:{now:()=>0},document:{createElement:()=>frame,getElementById:()=>null},
    window:{setInterval(fn){poll=fn;return 1},clearInterval(){}},setTimeout(){},requestAnimationFrame(){return 1},cancelAnimationFrame(){}}
  const {outputFiles}=buildSync({entryPoints:['web/unity.ts'],bundle:true,format:'iife',globalName:'host',write:false})
  runInNewContext(outputFiles[0].text,context)
  const session=context.host.unity({app:{id:'offline'},mount:{append(){}},device,display:metrics(device,true),
    ready(){},error(message){assert.fail(message)}})
  const ready=()=>{frame.onload();poll();assert.equal(session.multiTouch(),true)}
  ready()
  for (const action of ['pause','restart','fold','dispose']) {
    canvas.events.length=0
    session.touch('down',left)
    session.secondTouch('down',right)
    if (action==='pause') session.event('pause')
    else if (action==='fold') session.resize(device,metrics(device,false))
    else session[action]()
    session.touch('up',left)
    session.secondTouch('up',right)
    assert.deepEqual(canvas.events.map(e=>e.type),['pointerdown','touchstart','pointerdown','touchstart',
      'pointercancel','touchcancel','pointercancel','touchcancel'])
    assert.deepEqual(ids(canvas.events[5].touches),[43])
    assert.deepEqual(ids(canvas.events[7].touches),[])
    assert.deepEqual([canvas.events[4].pointerId,canvas.events[6].pointerId],[42,43])
    if (action==='pause') session.event('resume')
    if (action==='restart') ready()
  }
})
