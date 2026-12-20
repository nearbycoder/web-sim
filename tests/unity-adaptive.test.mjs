import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { byId,metrics } from '../runtime/devices.mjs'
import makePerformance from '../runtime/wasm/performance.mjs'

const {outputFiles}=buildSync({entryPoints:['web/unity.ts'],bundle:true,format:'iife',globalName:'host',write:false})
const device=byId.get('galaxy-z-fold8')
const display=metrics(device,true)

function controller() {
  const p=makePerformance(),id=p.allocate(0),changes=[]
  let now=0,screen=display
  p.quality_setup(id,'auto',true,0)
  const resize=d=>{screen=d;p.quality_viewport(id,d.px,d.py,Math.round(now))}
  resize(display)
  return {changes,resize,frame(hz,n=1) {
    for(let i=0;i<n;i++) {
      now+=1e6/hz
      if(p.quality_frame(id,Math.round(now),screen.px,screen.py,false)) {
        changes.push(p.quality_budget(id))
        resize(screen)
      }
    }
  }}
}

test('a capped menu holds detail until a sustained workload change warrants another software trial',()=>{
  const c=controller()
  c.frame(20,280)
  assert.deepEqual(c.changes,[150000,240000])
  c.frame(1)
  c.frame(20,120)
  assert.deepEqual(c.changes,[150000,240000])
  c.frame(5.6,14)
  assert.deepEqual(c.changes,[150000,240000,150000])
  c.frame(8,80)
  assert.deepEqual(c.changes,[150000,240000,150000])
})

test('a new panel can retry a failed trial without comparing different display areas',()=>{
  const c=controller()
  c.frame(20,160)
  c.resize(metrics(device,false))
  c.frame(20,33)
  assert.deepEqual(c.changes,[150000,240000,150000])
  c.resize(display)
  c.frame(18,50)
  // The 20 fps trial on the cover must not roll the inner display back.
  assert.deepEqual(c.changes,[150000,240000,150000])
})

test('a startup stall cannot erase the remaining refresh windows or invent app frames',()=>{
  const p=makePerformance(),id=p.allocate(0)
  p.quality_setup(id,'auto',false,0)
  let sample=true,n=0
  while(sample&&n<100) {
    sample=p.quality_refresh(id,n?1_200_000+Math.round(n*1e6/120):0)
    n++
  }
  assert.ok(n<=25)
  assert.equal(p.quality_cadence(id),120000)
  assert.equal(p.quality_renderer(id,'auto',true,1600000),true)
  assert.equal(p.quality_budget(id),240000)
  assert.equal(p.quality_goal(id),120000)
  assert.equal(p.capture_state(id,true,true,false,1920,1080,1920,1080),'wait')
})

// Run the production host against an isolated canvas. The launch API and Oil
// counters remain real. Only actual calls to the game's post-loop callback
// may increment the session's frame counts.
function fixture(t,legacy=false) {
  let now=0,poll,token=0,contexts=0
  const raf=new Map(),timers=new Map(),listeners=new Map(),sizes=[],events=[]
  const counts={source:0,frame:0,ready:0}
  class Event {constructor(type,init){this.type=type;Object.assign(this,init)}}
  const gl={getExtension:()=>({UNMASKED_RENDERER_WEBGL:1}),getParameter:()=> 'ANGLE SwiftShader'}
  const target={width:0,height:0,focus(){},getContext(){
    assert.ok(page.game,'must not open a WebGL context before the game initializes')
    contexts++
    return gl
  },ownerDocument:{defaultView:{PointerEvent:Event,MouseEvent:Event}},
  getBoundingClientRect(){return {left:0,top:0,width:display.width,height:display.height}},
  dispatchEvent(e){events.push(e)}}
  const page={simGL:legacy?undefined:gl,simResize(scale,padding,w,h){
    sizes.push([w,h]);Object.assign(target,{width:w,height:h})
  }}
  const frame={style:{},setAttribute(){},remove(){},contentWindow:page,contentDocument:{querySelector:s=>s==='canvas'?target:null}}
  const document={hidden:false,getElementById(){},createElement:tag=>tag==='iframe'?frame:{
    getContext:()=>({drawImage(image){assert.equal(image,target)}})
  },
    addEventListener:(k,f)=>listeners.set(k,f),removeEventListener:k=>listeners.delete(k)}
  const context={TextEncoder,TextDecoder,performance:{now:()=>now},document,queueMicrotask,setTimeout(){},
    window:{setInterval(fn){poll=fn;return 1},clearInterval(){},setTimeout(fn){timers.set(++token,fn);return token}},
    clearTimeout:id=>timers.delete(id),
    requestAnimationFrame(fn){raf.set(++token,fn);return token},cancelAnimationFrame:id=>raf.delete(id)}
  runInNewContext(outputFiles[0].text,context)
  const session=context.host.unity({app:{id:'offline'},mount:{append(){}},device,display,
    frame(){counts.frame++},source(){counts.source++},ready(){counts.ready++},error(message){assert.fail(message)}})
  t.after(()=>session.dispose())
  return {session,frame,page,sizes,counts,raf,timers,events,listeners,contexts:()=>contexts,
    urlSize(){
      const args=new URL(frame.src,'https://fixture.invalid/').searchParams
      return [+args.get('w'),+args.get('h')]
    },
    loaded(){
      frame.onload()
      poll()
    },
    ready(){
      page.game={Module:{pauseMainLoop(){},resumeMainLoop(){}},Quit:async()=>{}}
      poll()
    },
    hidden(hidden){document.hidden=hidden;listeners.get('visibilitychange')()},
    advance(hz,n=1,game=false){
      for(let i=0;i<n;i++){
        now+=1000/hz
        for(const [id,fn] of [...raf]){raf.delete(id);fn(now)}
        if(game)page.simFrame()
      }
    }}
}

for(const legacy of [false,true])test('Unity uses the selected budget during startup and restart '+(legacy?'with an older host':'with early WebGL'),t=>{
  const f=fixture(t,legacy)
  const {session,sizes,counts}=f
  assert.deepEqual(f.urlSize(),[1478,1116])
  f.advance(120,25)
  assert.equal(f.raf.size,0)
  f.loaded()
  assert.deepEqual(sizes.at(-1),legacy?[1478,1116]:[564,426])
  assert.equal(f.contexts(),0)
  f.ready()
  assert.equal(f.contexts(),+legacy)
  assert.deepEqual(sizes.at(-1),[564,426])
  assert.equal(session.quality().targetFps,120)
  assert.deepEqual(counts,{source:0,frame:0,ready:1})
  const layouts=sizes.length
  for(let i=0;i<100;i++)session.resize(device,{...display})
  assert.equal(sizes.length,layouts)
  f.advance(120,12,true)
  assert.deepEqual(counts,{source:12,frame:12,ready:1})
  for(const [mode,expected] of [['native',[2448,1848]],['fast',[453,342]],['auto',[564,426]]]) {
    session.quality(mode)
    assert.deepEqual(sizes.at(-1),expected)
    session.restart()
    assert.deepEqual(f.urlSize(),expected)
    f.loaded();f.ready()
    assert.deepEqual(sizes.at(-1),expected)
  }
})

test('background time cannot reduce detail and a resumed probe samples the visible display',async t=>{
  const f=fixture(t)
  f.loaded();f.ready()
  f.advance(60,3)
  f.hidden(true)
  assert.equal(f.raf.size,0)
  f.advance(60,72)
  f.hidden(false)
  f.advance(60,80,true)
  assert.equal(f.session.quality().estimatedRafHz,60)
  f.session.event('pause')
  f.advance(60,60)
  f.session.event('resume')
  f.advance(60,120,true)
  await Promise.resolve()
  assert.deepEqual(f.sizes,[[564,426]])
  assert.deepEqual(f.counts,{source:200,frame:200,ready:1})
  f.session.dispose()
  assert.equal(f.raf.size+f.listeners.size,0)
})

test('Unity preserves every drag sample and releases a held finger on pause or fold',t=>{
  const f=fixture(t)
  f.loaded();f.ready()
  const start={x:100,y:200},session=f.session
  session.touch('down',start)
  for(let i=1;i<=240;i++)session.touch('move',{x:start.x+i,y:start.y+i})
  assert.equal(f.events.filter(e=>e.type==='mousemove').length,240)
  assert.equal(f.events.filter(e=>e.type==='pointermove').length,240)
  session.event('pause')
  assert.deepEqual(f.events.slice(-2).map(e=>e.type),['pointercancel','mouseup'])
  session.event('resume')
  session.touch('down',start)
  session.resize(device,metrics(device,false))
  assert.deepEqual(f.events.slice(-2).map(e=>e.type),['pointercancel','mouseup'])
  assert.equal(f.events.filter(e=>e.type==='click').length,0)
})

test('Unity notices fractional insets and repairs a buffer replaced during startup',t=>{
  const f=fixture(t)
  f.loaded()
  const expected=f.sizes.at(-1),first=f.sizes.length
  const precise={...display,top:display.top+1e-8}
  f.session.resize(device,precise)
  f.session.resize(device,{...precise})
  assert.equal(f.sizes.length,first+1)
  assert.deepEqual(f.sizes.at(-1),expected)
  f.frame.contentDocument.querySelector('canvas').width--
  f.ready()
  assert.equal(f.sizes.length,first+2)
  assert.deepEqual(f.sizes.at(-1),expected)
  assert.deepEqual(f.counts,{source:0,frame:0,ready:1})
})

test('Unity renderer classification preserves software and hardware budgets across restarts',t=>{
  const f=fixture(t)
  for(const [label,budget] of [['Mesa LLVMpipe',[564,426]],['GpuVendor',[1478,1116]],
    ['ANGLE sOfTwArE rasterizer',[564,426]]]) {
    f.page.simGL.getParameter=()=>label
    f.loaded();f.ready()
    assert.equal(f.session.quality().renderer,label)
    assert.deepEqual(f.sizes.at(-1),budget)
    f.session.restart()
    assert.deepEqual(f.urlSize(),budget)
  }
})

test('a reduced Unity screenshot never resizes the game even if its limit exceeds the current buffer',async t=>{
  const f=fixture(t)
  f.loaded();f.ready()
  const target=f.session.framebuffer(), changes=f.sizes.length
  f.advance(60,2,true)
  assert.ok(target.width+1<display.px)
  for(const width of [64,target.width-1,target.width,target.width+1,display.px-1]) {
    const next=f.session.snapshot(width)
    assert.equal(f.sizes.length,changes)
    assert.equal(await next,target)
  }
  assert.equal(f.sizes.length,changes)
  assert.equal(f.timers.size,0)
  const large=f.session.snapshot(display.px)
  await assert.rejects(f.session.snapshot(64),/already in progress/)
  f.advance(60,1,true)
  // The game can finish rendering the world before relaying the new
  // backbuffer size to its menu canvases. Browser ticks don't paint them.
  f.advance(60,5)
  await Promise.resolve()
  assert.equal(f.timers.size,1)
  f.advance(60,1,true)
  assert.equal((await large).width,display.px)
  assert.equal(f.timers.size,0)
  f.session.dispose()
})

test('a stale Unity capture cannot resize a replacement game or time out its next shot',async t=>{
  const f=fixture(t)
  f.loaded();f.ready()
  const shot=f.session.snapshot()
  const expired=f.timers.values().next().value
  await assert.rejects(f.session.snapshot(),/already in progress/)
  f.session.restart()
  const layouts=f.sizes.length
  await assert.rejects(shot,/Display changed/)
  assert.equal(f.timers.size,0)
  assert.equal(f.sizes.length,layouts)
  f.loaded();f.ready()
  const next=f.session.snapshot()
  expired()
  f.advance(60,2,true)
  const copy=await next
  assert.deepEqual([copy.width,copy.height],[display.px,display.py])
  assert.equal(f.timers.size,0)
  assert.deepEqual(f.counts,{source:2,frame:2,ready:2})
})
