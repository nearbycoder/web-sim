import assert from 'node:assert/strict'
import test from 'node:test'
import {runInNewContext} from 'node:vm'
import {buildSync} from 'esbuild'
import {byId,metrics} from '../runtime/devices.mjs'

const script=buildSync({stdin:{contents:"export {Gestures} from './web/gestures'",resolveDir:process.cwd()},
  bundle:true,format:'iife',globalName:'ui',write:false}).outputFiles[0].text

function setup() {
  const device=byId.get('iphone-15'),display=metrics(device),events=[],captured=new Set(),classes=new Set()
  let time=1,pad,blur,ring
  const element=()=>({
    dataset:{},style:{removeProperty(k){delete this[k]}},setAttribute(){},removeAttribute(){},
    classList:{add:k=>classes.add(k),toggle:(k,v)=>v?classes.add(k):classes.delete(k),remove:(...ks)=>ks.forEach(k=>classes.delete(k))},
    append(child){ring=child},getBoundingClientRect:()=>({left:0,top:0,width:display.px,height:display.py}),
    setPointerCapture:id=>captured.add(id),hasPointerCapture:id=>captured.has(id),
    releasePointerCapture(id){captured.delete(id);pad.onlostpointercapture(event(id))},
  })
  const browser={document:{createElement:element},window:{addEventListener:(name,fn)=>{if(name==='blur')blur=fn},setTimeout:()=>1},
    performance:{now:()=>time},clearTimeout(){}}
  runInNewContext(script,browser)
  const session={touch:(action,p)=>events.push([action,p.x,p.y]),cancel:()=>events.push('cancel')}
  const state={device,display,session,app:true,active:false}
  const host={get:()=>state,go:v=>events.push(v),back:()=>events.push('back'),cycle:v=>events.push(v?'previous':'next'),log(){}}
  const gestures=new browser.ui.Gestures(host,{querySelector:element,append:e=>{pad=e}})
  function event(pointerId,extra={}) {
    return {pointerId,pointerType:'touch',button:0,isPrimary:true,timeStamp:++time,clientX:321,clientY:456,
      preventDefault(){this.prevented=true},...extra}
  }
  return {gestures,pad,ring,classes,captured,event,blur,state,session,events,display}
}

test('cancel detaches capture before the guest starts a replacement contact',()=>{
  const {gestures,pad,event,session,events,captured,classes}=setup()
  pad.onpointerdown(event(0))
  session.cancel=()=>{
    events.push('cancel')
    gestures.touch('down',{x:660,y:900})
  }
  gestures.cancel()
  const replacement=gestures.contact
  assert.ok(replacement)
  assert.equal(captured.size,0)
  pad.onpointermove(event(0))
  pad.onpointerup(event(0))
  pad.onlostpointercapture(event(0))
  assert.equal(gestures.contact,replacement)
  assert.equal(gestures.state.x,660)
  assert.ok(classes.has('pressed'))
  assert.deepEqual(events,[['down',321,456],'cancel',['down',660,900]])
})

function gamePad(){
  const g=setup()
  g.session.multiTouch=()=>true
  g.session.secondTouch=(phase,p)=>g.events.push([phase+'2',p.x,p.y])
  g.session.cancelFirst=()=>g.events.push('cancel1')
  const extra=(id,x,options={})=>g.event(id,{isPrimary:false,clientX:x,...options})
  return {...g,extra}
}

test('two physical fingers operate independent game controls and may lift in either order',()=>{
  const {pad,event,extra,events,gestures,captured}=gamePad()
  pad.onpointerdown(event(0))
  const right=extra(5,810)
  pad.onpointerdown(right)
  assert.ok(right.prevented)
  const left=gestures.contact, second=gestures.secondContact
  assert.ok(left && second && left!==second)
  assert.deepEqual([...captured],[0,5])
  pad.onpointerdown(extra(9,812))
  pad.onpointermove(extra(9,850))
  pad.onpointermove(extra(5,820))
  pad.onpointermove(right) // Old packet.
  pad.onpointermove(event(0,{clientX:350}))
  assert.equal(gestures.secondState.x,820)
  assert.equal(gestures.state.x,350)
  pad.onpointerup(event(0,{clientX:355}))
  assert.equal(gestures.contact,undefined)
  assert.equal(gestures.secondContact,second)
  assert.deepEqual([...captured],[5])
  // Browsers keep isPrimary false until all fingers leave the surface.
  pad.onpointerdown(extra(7,320))
  pad.onpointermove(extra(5,833))
  pad.onpointerup(extra(5,834))
  assert.deepEqual([...captured],[7])
  pad.onpointerup(extra(7,353))
  assert.equal(gestures.secondState,undefined)
  assert.equal(captured.size,0)
  assert.deepEqual(events,[
    ['down',321,456],['down2',810,456],['move2',820,456],['move',350,456],
    ['up',355,456],['down',320,456],['move2',833,456],['up2',834,456],['up',353,456],
  ])
})

test('a second pointer cannot steal a system edge, a controller press or an occupied slot',()=>{
  const {pad,event,extra,events,gestures,captured,display}=gamePad()
  const other=extra(42,720)
  pad.onpointerdown(event(1,{clientY:display.py-1}))
  assert.ok(gestures.state.edge)
  pad.onpointerdown(other)
  assert.equal(captured.size,1)
  assert.equal(events.length,0)
  gestures.cancel()
  gestures.touch('down',{x:321,y:456})
  pad.onpointerdown(extra(2,801))
  assert.equal(gestures.secondContact,undefined)
  gestures.cancel()
  pad.onpointerdown(event(2))
  pad.onpointerdown(extra(2,806))
  pad.onpointerdown(extra(3,807,{pointerType:'pen'}))
  pad.onpointerdown(extra(4,808,{button:2}))
  assert.deepEqual([...captured],[2])
  assert.deepEqual(events,[['down',321,456],'cancel',['down',321,456]])
})

test('a lost game pointer releases only its own contact and blur releases all remaining captures',()=>{
  const {pad,event,extra,events,gestures,captured,blur}=gamePad()
  pad.onpointerdown(event(12))
  pad.onpointerdown(extra(13,808))
  const primary=gestures.contact
  pad.onpointercancel(extra(13,804))
  assert.equal(gestures.contact,primary)
  assert.deepEqual([...captured],[12])
  assert.equal(events.at(-1)[0],'cancel2')
  const stale=extra(13,807)
  pad.onpointerdown(extra(13,810))
  pad.onlostpointercapture(stale)
  assert.equal(gestures.secondState.x,810)
  pad.onlostpointercapture(event(12))
  assert.equal(events.at(-1),'cancel1')
  assert.equal(gestures.secondState.x,810)
  blur()
  assert.equal(captured.size,0)
  assert.equal(gestures.secondContact,undefined)
  pad.onpointermove(extra(13,820))
  assert.equal(events.filter(e=>e[0]==='move2').length,0)
})

test('changing the active session or display discards the rest of a captured sequence',()=>{
  for(const change of ['display','session']) {
    const {gestures,pad,event,state,events,captured}=setup()
    pad.onpointerdown(event(19))
    state[change]={...state[change]}
    pad.onpointermove(event(19))
    assert.deepEqual(events,[['down',321,456],'cancel'])
    assert.equal(captured.size,0)
    gestures.touch('down',{x:555,y:777})
    const agent=gestures.contact
    pad.onpointermove(event(19))
    pad.onpointerup(event(19))
    assert.equal(gestures.contact,agent)
    assert.equal(gestures.state.y,777)
  }
})

test('secondary buttons, multiple contacts and older events cannot take ownership',()=>{
  const {gestures,pad,event,events,captured}=setup()
  pad.onpointerdown(event(11,{button:2}))
  pad.onpointerdown(event(12,{isPrimary:false}))
  assert.deepEqual(events,[])
  const old=event(7)
  pad.onpointerdown(old)
  assert.ok(old.prevented)
  pad.onpointerdown(event(8))
  pad.onpointerup(event(8))
  pad.onpointercancel(event(8))
  assert.deepEqual([...captured],[7])
  pad.onpointercancel(event(7))
  pad.onpointerdown(event(7,{clientX:800}))
  const contact=gestures.contact
  pad.onpointermove(old)
  pad.onpointerup(old)
  pad.onlostpointercapture(old)
  assert.equal(gestures.contact,contact)
  assert.equal(gestures.state.x,800)
  pad.onpointerup(event(7,{clientX:888}))
  assert.deepEqual(events,[['down',321,456],'cancel',['down',800,456],['up',888,456]])
})

test('blur, disable, lost capture and pointercancel cancel only the captured finger',()=>{
  for(const action of ['blur','disable','lostpointercapture','pointercancel']) {
    const {gestures,pad,event,events,blur,captured}=setup()
    const stop=()=>action==='blur'?blur():action==='disable'?gestures.enable(false):pad['on'+action](event(3))
    pad.onpointerdown(event(3))
    stop()
    assert.equal(gestures.contact,undefined)
    assert.equal(captured.size,0)
    gestures.touch('down',{x:400,y:500})
    const agent=gestures.contact
    stop()
    pad.onpointerup(event(3))
    assert.equal(gestures.contact,agent)
    assert.deepEqual(events,[['down',321,456],'cancel',['down',400,500]])
  }
})

test('mouse hover does not displace a controller finger and leave respects capture',()=>{
  const {gestures,pad,event,classes,ring}=setup()
  const hover=()=>pad.onpointermove(event(6,{pointerType:'mouse',buttons:0}))
  pad.onpointermove(event(6,{pointerType:'mouse',buttons:1}))
  assert.ok(!classes.has('visible'))
  hover()
  assert.ok(classes.has('visible'))
  pad.onpointerleave()
  assert.ok(!classes.has('visible'))
  gestures.touch('down',{x:880,y:770})
  const before=ring.style.transform
  hover()
  assert.equal(ring.style.transform,before)
  pad.onpointerdown(event(6))
  pad.onpointerleave()
  assert.ok(classes.has('pressed'))
  pad.onpointerup(event(6))
  assert.ok(!classes.has('visible'))
})

test('a failed DOM capture does not leave a phantom pointer owner',()=>{
  const {gestures,pad,event,events}=setup()
  const capture=pad.setPointerCapture
  pad.setPointerCapture=()=>{throw Error('capture failed')}
  assert.throws(()=>pad.onpointerdown(event(1)),/capture failed/)
  pad.setPointerCapture=capture
  pad.onpointerdown(event(2))
  pad.onpointerup(event(2))
  assert.equal(gestures.contact,undefined)
  assert.deepEqual(events,[['down',321,456],['up',321,456]])
})

test('an edge tap interrupted while replaying down cannot lift a new finger',()=>{
  const {gestures,pad,event,events,session,display}=setup()
  const down=event(41,{clientY:display.py-1})
  const send=session.touch
  session.touch=(action,p)=>{
    send(action,p)
    if (action==='down' && p.y===down.clientY) {
      gestures.cancel()
      gestures.touch('down',{x:511,y:644})
    }
  }
  pad.onpointerdown(down)
  assert.deepEqual(events,[])
  pad.onpointerup(event(41,{clientY:down.clientY}))
  assert.deepEqual(events,[['down',321,down.clientY],'cancel',['down',511,644]])
  assert.equal(gestures.state.x,511)
})

test('the captured edge routes taps, cancellation, back, app cycling, home and quick settings',()=>{
  const {pad,event,events,display}=setup()
  const bottom=display.py-1
  const gesture=(x,y,u,v)=>{
    pad.onpointerdown(event(2,{clientX:x,clientY:y}))
    pad.onpointerup(event(2,{clientX:u,clientY:v}))
    return events.splice(0)
  }
  assert.deepEqual(gesture(321,bottom,322,bottom),[['down',321,bottom],['up',322,bottom]])
  assert.deepEqual(gesture(321,bottom,321,bottom-90),[])
  assert.deepEqual(gesture(2,900,600,900),['back'])
  assert.deepEqual(gesture(700,bottom,321,bottom),['next'])
  assert.deepEqual(gesture(321,bottom,700,bottom),['previous'])
  assert.deepEqual(gesture(321,bottom,321,900),['home'])
  assert.deepEqual(gesture(display.px-120,2,display.px-120,900),['quick'])
})

test('an exception in guest down releases the pointer and ring before another press',()=>{
  const {gestures,pad,event,session,captured,classes,events}=setup()
  const send=session.touch
  session.touch=()=>{throw Error('guest down failed')}
  assert.throws(()=>pad.onpointerdown(event(5)),/guest down failed/)
  assert.equal(gestures.contact,undefined)
  assert.equal(captured.size,0)
  assert.equal(classes.has('pressed'),false)
  session.touch=send
  pad.onpointerdown(event(8))
  pad.onpointerup(event(8))
  assert.deepEqual(events.slice(-2),[['down',321,456],['up',321,456]])
})

test('an interrupted takeover keeps the replacement controller finger and never captures the pointer',()=>{
  const {gestures,session,events,captured,event,pad}=setup()
  gestures.touch('down',{x:500,y:600})
  session.cancel=()=>{
    events.push('cancel')
    gestures.touch('down',{x:600,y:700})
  }
  pad.onpointerdown(event(4))
  pad.onpointermove(event(4))
  pad.onpointerup(event(4))
  assert.equal(captured.size,0)
  assert.equal(gestures.state.y,700)
  assert.deepEqual(events,[['down',500,600],'cancel',['down',600,700]])
})

test('a disabled plane ignores stray hovers and presses until reenabled',()=>{
  const {gestures,pad,event,events,classes}=setup()
  gestures.enable(false)
  pad.onpointermove(event(1,{pointerType:'mouse',buttons:0}))
  pad.onpointerdown(event(1))
  assert.equal(gestures.contact,undefined)
  assert.equal(classes.has('visible'),false)
  gestures.enable(true)
  pad.onpointerdown(event(1))
  pad.onpointermove(event(1,{clientY:501}))
  pad.onpointerup(event(1,{clientY:502}))
  assert.deepEqual(events,[['down',321,456],['move',321,501],['up',321,502]])
})

test('a guest switch during deferred down cancels the outgoing gesture without sending up to the new guest',()=>{
  const {gestures,state,session,pad,event,events}=setup()
  session.touch=action=>{
    events.push(action)
    state.session={touch:()=>events.push('replacement')}
  }
  pad.onpointerdown(event(9,{clientX:2}))
  pad.onpointerup(event(9,{clientX:2}))
  assert.deepEqual(events,['down','cancel'])
  assert.equal(gestures.contact,undefined)
})
