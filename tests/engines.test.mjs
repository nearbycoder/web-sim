import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { byId, devices, metrics } from '../runtime/devices.mjs'
import { makeEngine } from '../runtime/engines.mjs'

const {outputFiles}=buildSync({stdin:{contents:`
  export { android } from './web/android'
  export { browserInput } from './web/engine-input.mjs'
`,resolveDir:process.cwd()},bundle:true,format:'iife',globalName:'host',write:false})
function load(env={}) {
  runInNewContext(outputFiles[0].text,env)
  return env.host
}

test('Android reference input preserves IDs and cancels all contacts on capture loss',()=>{
  const sent=[],engine=makeEngine({emit:(...args)=>sent.push(args)})
  const input=(kind,id,scripted=false,x=100000,y=50000)=>engine.android_input(kind,0,id,scripted,x,y,201,101)
  assert.equal(input(2,13),false)
  assert.equal(input(0,13),true)
  assert.equal(input(0,13),false)
  assert.equal(input(0,14),true)
  assert.equal(input(2,14,false,300000,-1),true)
  assert.equal(input(0,0,true),true)
  assert.equal(input(1,13),true)
  engine.cancel_contacts()
  assert.deepEqual(sent,[
    [0,13,5e8,5e8],[0,14,5e8,5e8],[2,14,1e9,0],[0,Number.MAX_SAFE_INTEGER,5e8,5e8],
    [1,13,5e8,5e8],[3,Number.MAX_SAFE_INTEGER,5e8,5e8],[3,14,1e9,0],
  ])
  assert.equal(input(1,0,true),false)
  assert.equal(input(1,14),false)
  for(let i=0;i<2048;i++)assert.ok(input(0,i))
  assert.equal(input(0,2048),false)
  engine.cancel_contacts()
  assert.equal(sent.filter(([a])=>a===3).length,2050)
})

test('stream metadata selects a bounded AV profile, recovery keyframes and stereo scheduling',()=>{
  const engine=makeEngine()
  const profile=(...bytes)=>engine.avc_profile(Uint8Array.from(bytes))
  assert.equal(profile(0,0,1,0x67,0x64,0,0x29),0x640029)
  assert.equal(profile(4,1,0x67,1,2,3,0,0,0,1,0x67,0x42,0xe0,0x25),0x42e025)
  assert.equal(profile(0,0,1,0x67,0x64,0),0x42c032)
  assert.equal(engine.receive_video(0,false,0),'ignore')
  assert.equal(engine.receive_video(64,false,0),'config')
  assert.equal(engine.receive_video(128,true,0),'audio')
  assert.equal(engine.receive_video(0,true,0),'drop')
  assert.equal(engine.receive_video(32,true,1),'key')
  assert.equal(engine.receive_video(0,true,1),'delta')
  assert.equal(engine.receive_video(0,true,6),'drop')
  assert.equal(engine.receive_video(0,true,0),'drop')
  assert.equal(engine.receive_video(32,true,1),'key')
  assert.equal(engine.audio_time(1000,480),56000)
  assert.equal(engine.audio_time(11000,960),66000)
  assert.equal(engine.audio_time(3000000,480),3055000)
  engine.reset_audio()
  assert.equal(engine.audio_time(200,480),55200)
})

test('Compose clips partially visible controls and honors exact Android system bar pixels',()=>{
  const e=makeEngine(),start=e.control_rect()
  for(const model of devices.filter(d=>d.os==='android')) {
    for(const opened of model.inner?[false,true]:[false])for(const rotated of [false,true]) {
      const d=metrics(model,opened,rotated)
      const rect=(x,y,u,v)=>e.control_bounds(x,y,u,v,d.width,d.height,d.px,d.py)
      assert.equal(rect(-2000,-4000,d.width*1000,d.height*1000),true)
      assert.deepEqual(Array.from(e.cells.slice(start,start+4),Number),[0,0,d.px,d.py])
      assert.equal(rect(-4000,0,-1,5000),false)
      assert.equal(rect(0,0,0,5000),false)
      assert.equal(rect(0,d.height*1000+1,4000,d.height*1000+1001),false)
      assert.equal(rect(0,d.height*500,d.width*500,d.height*1000+1000),true)
      const [x,y,w,h]=Array.from(e.cells.slice(start,start+4),Number)
      assert.deepEqual([x,y,w,y+h],[0,Math.round(d.py/2),Math.round(d.px/2),d.py])
      for (const key of ['top','bottom'])
        assert.equal(e.inset_pixels(d[key],d.dpi,!!d.exact,d.exact?.[key]||0),d.exact?.[key]??Math.round(d[key]*d.scale))
    }
  }
})

test('Compose receives touch, Unity receives mouse compatibility, and canceled drags cannot click',()=>{
  class Event {constructor(type,init){this.type=type;Object.assign(this,init)}}
  const {browserInput}=load(),events=[]
  const box={top:8,left:15,width:150,height:300}
  const first={ownerDocument:{defaultView:{PointerEvent:Event,MouseEvent:Event}},getBoundingClientRect:()=>box,
    focus(){},dispatchEvent:e=>events.push(e)}
  let surface=first
  const point={x:100,y:200},display=()=>({px:200,py:400,width:100,height:200})
  const compose=browserInput(()=>surface,display,false)
  compose.touch('down',point)
  surface={...first,dispatchEvent(){throw new Error('Wrong canvas')}}
  compose.touch('move',point)
  compose.cancel()
  assert.deepEqual(events.map(e=>e.type),['pointerdown','pointermove','pointercancel'])
  assert.deepEqual([events[0].clientX,events[0].clientY,events[0].pointerType],[50,100,'touch'])
  assert.equal(events[1].button,-1)
  assert.equal(events[2].buttons,0)
  events.length=0
  const game=browserInput(()=>first,display,true)
  game.touch('down',point)
  game.touch('up',point)
  assert.deepEqual(events.map(e=>e.type),['pointerdown','mousedown','pointerup','mouseup','click'])
  assert.deepEqual([events[0].clientX,events[0].clientY,events[0].pointerType],[90,158,'mouse'])
  events.length=0
  game.touch('down',point)
  game.touch('move',{x:20,y:40})
  game.touch('up',point)
  game.touch('down',point)
  game.cancel()
  assert.equal(events.some(e=>e.type==='click'),false)
  assert.deepEqual(events.slice(-2).map(e=>e.type),['pointercancel','mouseup'])
})

test('the browser reference adapter cancels rather than taps on blur, resize and lost capture',()=>{
  const sent=[],listeners={},window={VideoDecoder:class{},
    addEventListener(type,fn){listeners[type]=fn},removeEventListener(type){delete listeners[type]}}
  let ws
  const surface={setAttribute(){},setPointerCapture(){},getContext:()=>({}),getBoundingClientRect:()=>({left:0,top:0,width:201,height:101}),
    addEventListener(type,fn){listeners[type]=fn},focus(){},remove(){}}
  const host=load({window,location:{host:'isolated'},document:{createElement:()=>surface},
    WebSocket:class {
      static OPEN=1
      readyState=1
      constructor(){ws=this}
      send(data){sent.push(JSON.parse(data))}
      close(){this.readyState=3}
    }})
  const device=byId.get('galaxy-z-trifold'),display=metrics(device)
  const session=host.android({app:{id:'fixture',title:'Fixture'},device,display,muted:true,dark:true,mount:{append(){}}})
  const reply=value=>ws.onmessage({data:JSON.stringify(value)})
  const fire=type=>listeners[type]({type,pointerId:4,button:0,clientX:100,clientY:50,preventDefault(){}})
  reply({type:'connected'})
  assert.deepEqual(sent.map(x=>x.type),['profile','appearance','sound'])
  reply({type:'size',width:201,height:101})
  sent.length=0
  fire('pointerdown')
  fire('lostpointercapture')
  fire('pointerdown')
  listeners.blur()
  session.touch('down',{x:display.px-1,y:display.py-1})
  reply({type:'size',width:600,height:400})
  assert.deepEqual(sent.map(e=>e.action),[0,3,0,3,0,3])
  assert.deepEqual([sent[0].x,sent[0].y,sent[4].x,sent[4].y],[.5,.5,1,1])
  assert.equal(sent[4].id,sent[5].id)
  session.dispose()
  assert.equal(ws.readyState,3)
})

test('renderer generations, dirty captures and theme state are isolated per app',()=>{
  const first=makeEngine(),other=makeEngine()
  const a=first.begin_surface(),b=other.begin_surface()
  assert.equal(first.capture_scene(true,false),'missing')
  assert.equal(first.surface_frame(a,false),1)
  assert.equal(first.surface_ready(),false)
  assert.equal(first.surface_frame(a,true),2)
  assert.equal(first.surface_frame(a,true),1)
  assert.equal(first.capture_scene(true,false),'resize')
  first.captured_scene()
  assert.equal(first.capture_scene(true,true),'cached')
  assert.equal(first.surface_theme(true),true)
  assert.equal(first.surface_theme(true),false)
  assert.equal(first.capture_scene(true,true),'copy')
  assert.equal(other.surface_dark(),false)
  assert.equal(other.surface_frame(b,true),2)
  assert.equal(first.surface_transition('pause'),'pause')
  assert.equal(first.surface_transition('pause'),'')
  assert.equal(first.surface_active(),false)
  assert.equal(other.surface_active(),true)
  const next=first.begin_surface()
  assert.equal(first.surface_frame(a,true),0)
  assert.equal(first.surface_frame(next,true),2)
  assert.equal(first.surface_active(),true)
  assert.equal(first.surface_dark(),true)
  assert.equal(first.close_surface(),true)
  assert.equal(first.close_surface(),false)
  assert.equal(first.surface_frame(next,true),0)
  assert.equal(first.surface_ready(),false)
  assert.equal(first.begin_surface(),0)
})

test('a Compose capture uses the exact scene rectangle on every Android panel',()=>{
  const oil=makeEngine(),rect=oil.content_rect(),id=oil.begin_surface()
  assert.equal(oil.surface_frame(id,true),2)
  for(const d of devices.filter(item=>item.os==='android')) for(const open of d.inner?[false,true]:[false]) for(const turn of [false,true]) {
    const m=metrics(d,open,turn),exact=m.exact
    oil.captured_scene()
    oil.compose_layout(m.px,m.py,m.dpi,m.left,m.top,m.right,m.bottom,!!exact,exact?.top||0,exact?.bottom||0)
    const left=Math.round(m.left*m.scale),top=exact?.top??Math.round(m.top*m.scale)
    const right=Math.round(m.right*m.scale),bottom=exact?.bottom??Math.round(m.bottom*m.scale)
    assert.equal(oil.capture_scene(true,true),'copy')
    assert.deepEqual(Array.from(oil.cells.subarray(rect,rect+4),Number),[left,top,m.px-left-right,m.py-top-bottom],d.id)
  }
})

test('queued WebCodecs callbacks cannot redraw a rotated, replaced or closed renderer',()=>{
  const decoders=[],seen=[],events=[],sent=[]
  let ws
  const surface={setAttribute(){},addEventListener(){},remove(){},getContext:()=>({drawImage:frame=>seen.push(frame.tag)})}
  class VideoDecoder {
    constructor(callbacks){this.callbacks=callbacks;decoders.push(this)}
    state='unconfigured'
    close(){this.state='closed'}
    configure(){this.state='configured'}
  }
  const host=load({VideoDecoder,window:{VideoDecoder,addEventListener(){},removeEventListener(){}},
    location:{host:'isolated'},document:{createElement:()=>surface},
    WebSocket:class {
      static OPEN=1
      readyState=1
      constructor(){ws=this}
      send(data){sent.push(JSON.parse(data))}
      close(){this.readyState=3}
    }})
  const device=byId.get('pixel-7'),display=metrics(device)
  const session=host.android({app:{id:'test',title:'Test'},device,display,muted:true,dark:false,mount:{append(){}},
    ready:()=>events.push('ready'),frame:()=>events.push('frame'),error:assert.fail})
  const message=value=>ws.onmessage({data:JSON.stringify(value)})
  const configure=()=>{
    const data=new Uint8Array(12)
    data[0]=64
    ws.onmessage({data:data.buffer})
    return decoders.at(-1).callbacks
  }
  const render=(handler,tag,w,h)=>{
    let closed=0
    handler.output({tag,displayWidth:w,displayHeight:h,close(){closed++}})
    assert.equal(closed,1)
  }
  message({type:'connected'})
  message({type:'connected'})
  assert.equal(sent.length,3)
  message({type:'size',width:1080,height:2400})
  const initial=configure()
  render(initial,'first',1080,2400)
  message({type:'size',width:2400,height:1080})
  render(initial,'previous portrait',1080,2400)
  const rotated=configure()
  render(initial,'old decoder',2400,1080)
  initial.error(new Error('old decoder'))
  render(rotated,'rotated',2400,1080)
  assert.equal(session.capture(),surface)
  session.dispose()
  render(rotated,'disposed',2400,1080)
  rotated.error(new Error('old decoder'))
  assert.equal(session.capture(),null)
  assert.deepEqual(seen,['first','rotated'])
  assert.deepEqual(events,['frame','ready','frame'])
})

test('Compose reports display readiness without painting or reading back the GPU surface',async t=>{
  const started=Promise.withResolvers(),copy=[],storage=new Map()
  const device=byId.get('galaxy-z-trifold'),display=metrics(device,true)
  const panel={width:display.px,height:display.py}
  const scene={querySelector:()=>panel}
  const page={webSim:{resize(){}}}
  const frame={style:{},contentWindow:page,contentDocument:{querySelector:()=>({shadowRoot:scene})},
    remove(){},set src(_){started.resolve(window.webSimActivities.get(page))}}
  const surface={getContext:()=>({fillRect(){},drawImage(...args){copy.push(args)}})}
  const memory=await import('fake-indexeddb')
  const globals={
    window:{},document:{createElement:tag=>tag==='canvas'?surface:frame},
    indexedDB:new memory.IDBFactory(),sessionStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},
  }
  for(const [name,value] of Object.entries(globals)){
    const descriptor=Object.getOwnPropertyDescriptor(globalThis,name)
    Object.defineProperty(globalThis,name,{value,configurable:true})
    t.after(()=>{if(descriptor)Object.defineProperty(globalThis,name,descriptor);else delete globalThis[name]})
  }
  const {compose}=await import('../web/compose.ts')
  const app={id:'example',title:'Example',bundle:'org.example.sim',revision:'f'.repeat(40)}
  const session=compose({app,device,display,mount:{append(){}},source(){},frame(){},log(){},ready(){},notice:assert.fail})
  t.after(()=>session.dispose())
  const host=await started.promise
  assert.equal(session.framebuffer(),null)
  // Changing content forces a real screenshot to refresh each time. A size
  // probe should still cost no draw, even when every probe follows a frame.
  for(let i=0;i<240;i++){
    host.frame()
    assert.deepEqual(session.framebuffer(),{width:display.px,height:display.py})
  }
  assert.equal(copy.length,0)
  assert.equal(session.capture(),surface)
  assert.equal(session.capture(),surface)
  assert.equal(copy.length,1)
  host.frame()
  session.capture()
  assert.equal(copy.length,2)
  session.resize(device,metrics(device,false))
  assert.equal(session.framebuffer().width,metrics(device,false).px)
  assert.equal(copy.length,2)
})
