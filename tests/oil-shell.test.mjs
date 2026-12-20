import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { devices, byId, metrics, deviceRules } from '../runtime/devices.mjs'
import makeSystem from '../runtime/wasm/system.mjs'
import { agent } from '../agent/rules.mjs'
import makePerformance from '../runtime/wasm/performance.mjs'

function element() {
  const ctx=new Proxy({
    createLinearGradient:()=>({addColorStop(){}}), measureText:text=>({width:text.length*6}),
  },{get:(obj,key)=>obj[key]??(()=>{})})
  return {style:{},getContext:()=>ctx,append(){},replaceChildren(){},setAttribute(){},addEventListener(){},appendChild(){}}
}
const browser = { crypto,performance,queueMicrotask,sessionStorage:storage(),clearTimeout,
  Image:class {complete=true;naturalWidth=96},
  XMLSerializer:class {serializeToString(){return '<svg/>'}},
  Path2D:class {},document:{createElement:element,createElementNS:element},
  window:{addEventListener(){},setTimeout(){return 1}},requestAnimationFrame:()=>1,
}
const { outputFiles }=buildSync({stdin:{contents:`
  export { Services } from './web/services'
  export { Phone } from './web/system'
  export { Gestures, recognize, navigationEdge } from './web/gestures'
  export { control } from './web/control'
  export { Resolution, resolution } from './web/resolution'
  export { FrameMeter } from './web/performance'
  export { unity } from './web/unity'
`,resolveDir:process.cwd()},bundle:true,format:'iife',globalName:'shell',write:false})
runInNewContext(outputFiles[0].text,browser)
const { Services,recognize,navigationEdge,resolution,Phone }=browser.shell

function storage() {
  const data=new Map()
  return {getItem:key=>data.get(key),setItem:(key,value)=>data.set(key,value)}
}

test('Oil resolves density, physical panels, safe areas and fold geometry',()=>{
  const panel=(id,open=false,rotated=false)=>metrics(byId.get(id),open,rotated)
  const duo=panel('iphone-duo',true)
  assert.deepEqual([duo.width,duo.height,duo.px,duo.py,duo.panelWidth,duo.panelHeight],
    [951,669,2853,2007,2670,1878])
  const mini=panel('iphone-13-mini',false,true)
  assert.deepEqual([mini.px,mini.panelWidth,mini.left,mini.right,mini.top,mini.bottom],[2436,2340,50,50,0,21])
  const fold=panel('pixel-fold',true)
  assert.deepEqual([fold.width,fold.height,fold.left,fold.top,fold.bottom],[841,701,32,24,24])
  assert.equal(panel('pixel-tablet').pad,true)
  for(const device of devices) {
    for(const open of [false,true])for(const rotated of [false,true]) {
      const d=metrics(device,open,rotated)
      assert.equal(d.width,Math.round(d.px/d.scale))
      assert.equal(d.height,Math.round(d.py/d.scale))
      assert.equal(d.open,!!device.inner&&open)
    }
  }
})

test('edge gestures separate app taps, horizontal switching, back and held swipe-up',()=>{
  const m=metrics(byId.get('iphone-15'))
  assert.equal(navigationEdge({x:0,y:1},m,true,false),'top')
  assert.equal(navigationEdge({x:1,y:m.height-1},m,true,false),'bottom')
  assert.equal(navigationEdge({x:50,y:m.height-1},m,true,true),undefined)
  assert.equal(navigationEdge({x:m.width-1,y:90},m,false,false),'right')
  const up=(x,y,pause=0)=>recognize('bottom',{x:90,y:800},{x,y},m,true,pause)
  assert.equal(up(93,799),'app')
  assert.equal(up(90,720,244),'home')
  assert.equal(up(90,720,245),'recents')
  assert.equal(up(10,780),'next')
  assert.equal(up(180,780),'previous')
  assert.equal(recognize('top',{x:380,y:1},{x:378,y:90},m,true,0),'quick')
  assert.equal(recognize('right',{x:380,y:90},{x:290,y:98},m,false,0),'back')
})

test('system navigation stores lock history, scroll offsets, recents and stopwatch in Wasm',()=>{
  const s=makeSystem()
  const touch=(action,x,y)=>s.shell_touch(action,x*1000,y*1000,393000,852000,true)
  function swipe(x,y,toX,toY) {touch('down',x,y);touch('move',toX,toY);return touch('up',toX,toY)}
  assert.equal(s.navigate('app',false),'home')
  assert.equal(swipe(330,20,330,120),'quick')
  assert.equal(swipe(100,350,35,350),'library')
  s.navigate('library',true)
  s.set_max(90000)
  swipe(140,500,140,290)
  assert.equal(s.scroll_offset(),90000)
  s.scroll_by(-20000)
  assert.equal(s.scroll_offset(),70000)
  s.navigate(s.shell_key('Lock',false),true)
  assert.equal(s.page(),'lock')
  assert.equal(swipe(150,650,155,460),'library')
  s.navigate('recents',true)
  s.pick_recent(0,3)
  assert.equal(swipe(240,330,110,330),'@draw')
  assert.equal(s.recent_index(),1)
  assert.equal(swipe(140,370,140,230),'@close')
  s.watch_toggle(100)
  s.watch_toggle(300)
  assert.equal(s.watch_duration(900),200)
  s.watch_toggle(1200)
  assert.equal(s.watch_duration(1300),300)
  s.watch_reset()
  assert.equal(s.watch_duration(2000),0)
})

test('Oil tracks ordered app tasks and isolates foreground, retry and reference lifetimes',()=>{
  const s=makeSystem()
  const one=s.add_app(),two=s.add_app(),three=s.add_app()
  const first=s.open_task(one,'ios')
  assert.equal(s.task_event(one),'queue')
  s.finish_loading(one,first,true)
  assert.equal(s.task_event(one),'emit')
  assert.equal(s.task_focus(one,false),true)
  assert.equal(s.task_focus(one,false),false)
  const second=s.open_task(two,'compose')
  s.finish_loading(two,second,false)
  assert.equal(s.replace_task(two,'compose',false),true)
  s.open_task(three,'android')
  assert.equal(s.retire_reference(one),true)
  s.close_task(three)
  s.open_task(one,'ios')
  assert.equal(s.task_focus(one,true),true)
  assert.equal(s.current_task(),one)
  assert.equal(s.older_task(one),two)
  s.close_task(two)
  assert.equal(s.older_task(one),0)
  assert.equal(s.task_state(one),'live')
  assert.equal(s.replace_task(one,'ios',false),false)
  assert.equal(s.replace_task(one,'unity',false),true)
  s.close_task(one)
  assert.equal(s.first_task(),0)
  s.open_task(two,'apk')
  assert.equal(s.retire_reference(one),false)
  assert.equal(s.replace_task(two,'android',false),true)
  assert.equal(s.replace_task(two,'apk',false),false)
})

test('native grants, duplicate callbacks, hardware and push state survive one tab reload',async()=>{
  const saved=storage(),s=new Services(saved),a={id:'one',title:'One'},b={id:'two',title:'Two'}
  const replies=[]
  let active=a
  s.active=app=>app===active
  s.request(b,'camera',granted=>replies.push(granted))
  assert.equal(s.prompt,undefined)
  for(let i=0;i<2;i++)s.request(a,'android.permission.POST_NOTIFICATIONS',granted=>replies.push(granted))
  assert.equal(s.prompt.permission,'notifications')
  s.decide(a,'notifications','granted')
  await Promise.resolve()
  assert.deepEqual(replies,[true,true])
  active=b
  s.updatePrompts()
  assert.equal(s.prompt.permission,'camera')
  s.decide(b,'camera','denied')
  await Promise.resolve()
  assert.deepEqual(replies,[true,true,false])
  assert.equal(s.deliver(b,{title:'unpermitted'}).delivered,false)
  const first=s.deliver(a,{aps:{alert:'hello',badge:9},topic:'question'})
  assert.equal(first.protocol,'apns')
  assert.equal(s.open(first.id).data.topic,'question')
  s.open(first.id)
  const events=s.events.filter(event=>['push.received','push.opened'].includes(event.type))
  assert.equal(events.length,3)
  for(const event of events) {
    assert.deepEqual(Object.keys(event.detail).sort(),['id','protocol'])
    assert.equal(event.detail.id,first.id)
    assert.equal(event.detail.protocol,'apns')
  }
  assert.doesNotMatch(JSON.stringify(s.events),/question|hello|unpermitted/)
  assert.equal(s.state.badges.one,8)
  s.decide(b,'notifications','granted')
  assert.equal(s.deliver(b,{message:{notification:{body:'test'},data:{count:1}}}).protocol,'fcm')
  s.configure({airplane:true,wifi:false,dark:true,battery:62,latitude:-33.55})
  assert.equal(s.describe(a.id).online,false)
  assert.equal(s.describe(a.id).location,null)
  s.decide(a,'location','granted')
  const next=new Services(saved)
  assert.equal(next.state.hardware.dark,true)
  assert.equal(next.describe(a.id).location.latitude,-33.55)
  assert.equal(next.state.notifications.length,2)
  assert.equal(next.state.notifications[1].read,true)
  next.clear(new Set([b.id]))
  assert.equal(next.state.notifications.length,1)
  assert.equal(next.state.badges.two,undefined)
  for(let i=0;i<61;i++)next.deliver(a,{body:String(i)})
  assert.equal(next.state.notifications.length,50)
  assert.equal(next.state.notifications.at(-1).body,'11')
  assert.equal(new Services(storage()).decision(a.id,'notifications'),'ask')
})

test('Oil frame accounting separates source, presentation, refresh and static intervals',()=>{
  const p=makePerformance(),primary=p.allocate(0),idle=p.allocate(0)
  assert.ok(p.sample_begin(primary,0))
  assert.ok(p.sample_begin(idle,0))
  for(let i=1;i<=120;i++){
    const us=Math.round(i*1e6/120)
    if(i%2===0)p.source_frame(primary)
    p.rendered_frame(primary,us)
    p.animation_frame(primary,us)
    p.animation_frame(idle,us)
  }
  p.sample_finish(primary,1e6)
  p.sample_finish(idle,1e6)
  assert.equal(p.finish_window(primary,1e6+8333),120)
  assert.equal(p.current_fps(primary),120)
  assert.equal(p.sample_value(primary,'visibleUpdates'),120)
  assert.equal(p.sample_value(primary,'estimatedVisibleFps'),1200)
  assert.equal(p.sample_value(idle,'estimatedVisibleFps'),0)
  assert.equal(p.sample_value(primary,'deliveredFps'),1200)
  assert.equal(p.sample_value(primary,'sourceFps'),600)
  assert.equal(p.sample_value(primary,'medianFrameMs'),833)
  assert.equal(p.sample_value(primary,'p95FrameMs'),833)
  assert.equal(p.sample_value(idle,'browserRafHz'),1200)
  assert.equal(p.sample_value(idle,'frames'),0)
  p.sample_end(primary)
  p.release(primary)
  assert.equal(p.allocate(500),primary)
  assert.equal(p.current_fps(primary),0)
})

test('automatic game resolution warms up, adapts and stops after a CPU-limited reduction',()=>{
  const p=makePerformance(),id=p.allocate(0)
  const d=metrics(byId.get('iphone-15'))
  p.quality_setup(id,'auto',false,0)
  const draw=now=>p.quality_frame(id,now,d.px,d.py,false)
  assert.equal(p.quality_budget(id),1650000)
  for(let i=0;i<=18;i++)assert.equal(draw(i*50000),false)
  const budgets=[]
  for(let i=19;i<=160;i++)if(draw(i*50000))budgets.push(p.quality_budget(id))
  assert.deepEqual(budgets,[907500,1650000])
  assert.deepEqual({...resolution(d,Infinity)},{w:d.px,h:d.py,scale:d.scale})
  const scaled=resolution(d,budgets[0])
  assert.ok(scaled.w*scaled.h<d.px*d.py)
  assert.ok(Math.abs(scaled.w/scaled.h-d.px/d.py)<0.001)
  p.quality_setup(id,'native',false,0)
  assert.equal(p.quality_budget(id),0)
  p.quality_setup(id,'fast',true,0)
  assert.equal(p.quality_budget(id),155000)
})

test('the browser shell draws tappable home, library and permission controls on every device',()=>{
  let device,display,launched='',imports=0
  const model={id:'item',title:'Example',engine:'Unity'}
  const apps=[model,...Array.from({length:7},(_,n)=>({...model,id:'app'+n,title:'Sample '+n}))]
  const phone=new Phone({
    get:()=>({device,display,apps,available:[],app:model,tasks:apps,session:{capture:()=>null}}),
    screen(){},launch(app){launched=app.id},install(){},close(){},preview(){},update(){},receive(){},
    importBuild(){imports++},
  },element())
  const inspection=()=>phone.session.inspect()
  const tap=label=>{
    const control=inspection().controls.find(c=>c.label===label)
    assert.ok(control,label+' on '+device.id)
    const pt={x:control.x+control.width/2,y:control.y+control.height/2}
    phone.session.touch('down',pt)
    phone.session.touch('up',pt)
  }
  for(const item of devices) {
    device=item
    for(const open of item.inner?[false,true]:[false])for(const rotated of [false,true]) {
      display=metrics(item,open,rotated)
      launched=''
      phone.go('home')
      assert.equal(phone.canvas.width,display.px)
      assert.equal(phone.canvas.height,display.py)
      tap('Example')
      assert.equal(launched,'item')
      tap('Apps')
      assert.equal(phone.page,'library')
      tap('Open Example')
      phone.key('Home')
      phone.key('Lock')
      assert.equal(phone.page,'lock')
      phone.key('Enter')
      assert.equal(phone.page,'home')
    }
  }
  for(const id of ['iphone-15','pixel-7']) {
    device=byId.get(id);display=metrics(device)
    phone.go('library')
    phone.session.text('no rows match this')
    tap('Install app')
    phone.go('home')
    phone.services.decide(model,'camera','ask')
    phone.services.request(model,'camera',()=>{})
    assert.equal(phone.view,'permission')
    tap('Allow')
    assert.equal(phone.services.decision(model.id,'camera'),'granted')
    tap('Settings')
    tap('Dark appearance')
    assert.equal(phone.services.state.hardware.dark,id==='iphone-15')
  }
  assert.equal(imports,2)
})

test('agent coordinate, readiness and model policies share the browser runtime',()=>{
  assert.equal(agent.agent_axis(1000000,393,1179,'normalized'),1179)
  assert.equal(agent.agent_axis(500000,393,1179,'normalized'),590)
  assert.equal(agent.agent_axis(2500000,393,1179,'points'),8)
  assert.equal(agent.agent_axis(393000000,393,1179,'points'),0)
  assert.equal(agent.agent_axis(1179000000,393,1179,'px'),0)
  assert.equal(agent.gesture_progress(50000,200),250000)
  assert.equal(agent.interpolate(800000000,200000000,250000),650000000)
  assert.equal(agent.frame_ready(true,true,true,false,1080,2400,1085,2392),true)
  assert.equal(agent.frame_ready(true,true,true,false,1080,2400,540,1200),false)
  assert.equal(agent.frame_ready(true,true,true,true,1080,2400,540,1200),true)
  assert.equal(agent.command_timeout(60000,0,5000,0),70000)
  assert.equal(agent.command_timeout(0,3000,1000,0),18000)
  const oil=deviceRules
  assert.equal(oil.selected_panel(true,'',false,false,false,true),true)
  assert.equal(oil.selected_panel(true,'closed',true,true,false,true),false)
  assert.equal(oil.selected_rotation(true,true,'',false,false),false)
  assert.equal(oil.selected_rotation(true,false,'',false,false),true)
  assert.equal(oil.key_route('Back','unity',false),'home')
  assert.equal(oil.key_route('Home','apk',false),'system')
  assert.equal(oil.key_route('Home','android',false),'app')
  assert.equal(oil.shortcut('u',false),'fold')
})

test('every shell shortcut targets a button in the installed page',()=>{
  const page=readFileSync(new URL('../public/index.html',import.meta.url),'utf8')
  const buttons=new Set(Array.from(page.matchAll(/<button\b[^>]*\bid="([^"]+)"/g),m=>m[1]))
  for(const swift of [true,false])for(const key of 'hlndomurfsi?0=+-') {
    const id=deviceRules.shortcut(key,swift)
    if(swift&&key==='0')assert.equal(id,'')
    else assert.ok(buttons.has(id),'Key '+key+' points to missing button '+id)
  }
})

test('agent paths use the simulated finger, honor a final hold and leave replacement fingers alone',async()=>{
  let now=0,onTick,ws,pagehide
  const calls=[],pages=[],replies=[],inputs=[]
  const fakeElement=()=>({
    ...element(),dataset:{},classList:{add(){},remove(){},toggle(){}},
    style:{removeProperty(){}},removeAttribute(){},querySelector:()=>fakeElement(),
  })
  const ctx={...browser,URLSearchParams,location:{host:'isolated',hash:''},
    WebSocket:class {
      static OPEN=1
      readyState=1
      constructor(){ws=this}
      send(raw){replies.push(JSON.parse(raw))}
      close(){this.readyState=3;this.onclose()}
    },
    performance:{now:()=>now},
    document:{createElement:fakeElement},
    window:{setTimeout(){return 1},addEventListener(name,fn){if(name==='pagehide')pagehide=fn}},
    setTimeout(fn,ms){
      now+=ms
      const hook=onTick
      onTick=undefined
      queueMicrotask(()=>{hook?.();fn()})
    },
  }
  runInNewContext(outputFiles[0].text,ctx)
  const device=byId.get('iphone-15'),display=metrics(device)
  const session={capture:()=>({width:display.px,height:display.py}),cancel:()=>calls.push('cancel'),
    touch:(action,p)=>calls.push([action,p.x,p.y])}
  const state={device,display,session,app:'id',active:false,reduce:false,state:'live'}
  const host={get:()=>state,input:()=>inputs.push(now),go:p=>pages.push(p),phone:{services:{}},connected(){},log(){}}
  const gestures=host.gestures=new ctx.shell.Gestures(host,fakeElement())
  ctx.shell.control(host)
  const perform=async(name,args)=>{
    await ws.onmessage({data:JSON.stringify({id:'a',name,args})})
    return replies.pop()
  }
  const normal={units:'normalized',x:.5,y:.5}
  assert.equal((await perform('tap',{...normal,duration:65})).result.units,'px')
  assert.deepEqual(calls.splice(0).map(c=>c[0]),['down','up'])
  assert.equal(now,65)
  assert.deepEqual(inputs,[0,65])
  const swipe={...normal,y:1,toX:.5,toY:.6,duration:36,hold:320}
  assert.ok((await perform('swipe',swipe)).result)
  assert.equal(now,65+36+320)
  assert.deepEqual(pages,['recents'])
  assert.equal(calls.length,0)
  await perform('swipe',{...swipe,hold:0})
  assert.deepEqual(pages,['recents','home'])
  assert.deepEqual(inputs,[0,65])
  onTick=()=>{state.session={...session}}
  assert.match((await perform('tap',{...normal,duration:50})).error,/changed during gesture/)
  assert.equal(calls.at(-1),'cancel')
  assert.equal(gestures.state,undefined)
  onTick=()=>{gestures.cancel();gestures.touch('down',{x:100,y:100})}
  assert.match((await perform('swipe',{...swipe,y:.5})).error,/changed during gesture/)
  assert.equal(gestures.state.x,100)
  assert.match((await perform('touch',{action:'cancel'})).error,/manual touch/)
  gestures.cancel()
  assert.match((await perform('tap',{...normal,x:1e308,duration:1})).error,/outside screen/)
  const second={...normal,x:.7,action:'down',finger:2}
  assert.match((await perform('touch',second)).error,/second finger/)
  state.session.multiTouch=()=>true
  state.session.secondTouch=(action,p)=>calls.push([action+'2',p.x,p.y])
  state.session.cancelFirst=()=>calls.push('cancel1')
  assert.ok((await perform('touch',second)).result.touch.down)
  assert.match((await perform('touch',second)).error,/already down/)
  assert.ok((await perform('tap',{...normal,duration:55})).result)
  assert.equal(gestures.state,undefined)
  assert.equal(gestures.secondState.x,Math.round(display.px*.7))
  const rightOnly=(await perform('status',{})).result
  assert.equal(rightOnly.touch,undefined)
  assert.deepEqual(rightOnly.secondTouch,{...gestures.secondState})
  assert.ok((await perform('touch',{...normal,action:'down'})).result.touch.down)
  const together=(await perform('inspect',{})).result
  assert.equal(together.touch.down,true)
  assert.equal(together.secondTouch.x,rightOnly.secondTouch.x)
  assert.equal((await perform('touch',{action:'cancel'})).result.touch,null)
  assert.equal(calls.at(-1),'cancel1')
  const moved=(await perform('touch',{...second,action:'move',x:.81})).result.touch
  assert.ok(moved.down)
  assert.equal(moved.x,Math.round((display.px-1)*.81))
  assert.equal((await perform('touch',{action:'up',finger:2})).result.touch,null)
  assert.equal(Object.hasOwn((await perform('status',{})).result,'secondTouch'),false)
  assert.deepEqual(calls.at(-1),['up2',moved.x,moved.y])
  gestures.touch('down',{x:100,y:500})
  assert.match((await perform('touch',second)).error,/manual touch/)
  gestures.cancel()
  assert.ok((await perform('touch',{...normal,action:'down'})).result.touch.down)
  assert.ok((await perform('touch',second)).result.touch.down)
  assert.ok((await perform('touch',{...normal,action:'move',x:.1})).result.touch.down)
  pagehide()
  assert.deepEqual(calls.slice(-2).map(v=>typeof v==='string'?v:v[0]),['cancel2','cancel'])
  assert.equal(gestures.secondState,undefined)
  assert.equal(gestures.state,undefined)
})

test('Oil shell actions reach settings, notification data, permissions, clock, installs and task previews',()=>{
  for (const name of ['iphone-15','galaxy-z-trifold']) {
    const device=byId.get(name),display=metrics(device)
    const model={id:'flow-'+name,title:'Primary',engine:'Unity'}
    const other={id:'second-'+name,title:'Second',engine:'Unity'}
    const apps=[model],tasks=[model,other],available=[model,other]
    let last
    const phone=new Phone({
      get:()=>({device,display,apps,available,app:model,tasks,session:{capture:()=>null}}),
      screen(){},launch(app,notification){last={app,notification}},install(app){apps.push(app)},
      close(app){tasks.splice(tasks.indexOf(app),1)},preview(){return {width:480,height:900}},update(){},receive(){},importBuild(){},
    },element())
    const tap=label=>{
      const c=phone.session.inspect().controls.find(item=>item.label===label)
      assert.ok(c,label+' on '+name)
      const pt={x:c.x+c.width/2,y:c.y+c.height/2}
      phone.session.touch('down',pt)
      phone.session.touch('up',pt)
    }
    phone.services.configure({online:true,airplane:false,wifi:true,quiet:false})
    phone.go('quick')
    tap('Wi-Fi')
    assert.equal(phone.services.state.hardware.wifi,false)
    tap('All settings')
    tap('Primary notifications')
    assert.equal(phone.services.decision(model.id,'notifications'),'granted')
    phone.services.request(model,'contacts',()=>{})
    assert.match(phone.session.inspect().text.join(' '),/Allow Primary to access your contacts/)
    tap('Deny')
    assert.equal(phone.services.decision(model.id,'contacts'),'denied')
    phone.go('app')
    const result=phone.services.deliver(model,{title:'New item',data:{key:'value'}})
    assert.ok(result.delivered)
    tap('Open New item')
    assert.equal(last.app.id,model.id)
    assert.equal(last.notification.data.key,'value')
    phone.go('lock')
    phone.services.deliver(model,{aps:{alert:{title:'Unread'}}})
    const labels=phone.session.inspect().controls.map(c=>c.label)
    assert.ok(labels.includes('Open Unread'))
    assert.ok(!labels.includes('Open New item'))
    tap('Unlock')
    phone.go('notifications')
    tap('Clear all')
    assert.equal(phone.notifications.length,0)
    assert.ok(phone.session.inspect().text.includes('No notifications'))
    phone.go('clock')
    tap('Start')
    tap('Stop')
    tap('Reset')
    assert.ok(phone.session.inspect().text.includes('00:00.0'))
    phone.go('library')
    phone.session.text('second')
    tap('Install Second')
    assert.equal(apps.length,2)
    tap('Clear search')
    tap('Open Second')
    assert.equal(last.app.id,other.id)
    phone.go('recents')
    tap('Switch to Second')
    tap('Resume Second')
    assert.equal(last.app.id,other.id)
    tap('Close Second')
    assert.deepEqual(tasks,[model])
    tap('Close Primary')
    assert.ok(phone.session.inspect().text.includes('No recent apps'))
  }
})

test('finite extreme host values do not wrap before Oil applies hardware and badge limits',()=>{
  const services=new Services(storage())
  services.configure({battery:1e300,latitude:1e308,longitude:-1e308,fontScale:1e308})
  const {battery,latitude,longitude,fontScale}=services.state.hardware
  assert.deepEqual([battery,latitude,longitude,fontScale],[100,90,-180,2])
  const app={id:'synthetic',title:'Synthetic'}
  services.decide(app,'notifications','granted')
  services.deliver(app,{badge:1e300})
  assert.equal(services.state.badges[app.id],9999)
  services.deliver(app,{badge:-1e300})
  assert.equal(services.state.badges[app.id],0)
})

test('auto quality samples browser cadence separately from game speed and stops sampling',()=>{
  const p=makePerformance(),id=p.allocate(0)
  for(const [hz,target] of [[30,60],[60,60],[75,75],[90,90],[120,120],[144,120]]) {
    p.quality_setup(id,'auto',false,0)
    for(let frame=0;frame<=24;frame++) {
      const startupStall=frame>0?40000:0
      assert.equal(p.quality_refresh(id,Math.round(frame*1e6/hz)+startupStall),frame<24)
    }
    assert.equal(p.quality_goal(id),target*1000)
    assert.equal(p.quality_refresh(id,2e6),false)
    if(hz!==144)assert.equal(p.quality_cadence(id),hz*1000)
    let change=0
    for(let frame=0;frame<=90;frame++)
      if(p.quality_frame(id,Math.round(frame*1e6/60),2400,1080,false))change++
    assert.equal(change,target>60?1:0)
    if(hz===120) {
      // The smaller interactive buffer lifted production to the measured rate.
      // Keep it rather than releasing the gain or shrinking again.
      const lowered=p.quality_budget(id)
      assert.ok(lowered<1650000)
      for(let frame=181;frame<720;frame++)
        assert.equal(p.quality_frame(id,Math.round(frame*1e6/120),2400,1080,false),false)
      assert.equal(p.quality_budget(id),lowered)
    }
  }
  for(const mode of ['native','fast']){
    p.quality_setup(id,mode,false,0)
    assert.equal(p.quality_refresh(id,100),false)
    assert.equal(p.quality_cadence(id),0)
  }
})

test('the browser host cancels a pending auto-quality probe on mode switch or disposal',()=>{
  const pending=new Map()
  let serial=0
  const ctx={...browser,requestAnimationFrame:fn=>{pending.set(++serial,fn);return serial},cancelAnimationFrame:id=>pending.delete(id)}
  runInNewContext(outputFiles[0].text,ctx)
  const sizing=new ctx.shell.Resolution()
  sizing.setup('auto',false)
  for(let i=0;i<=24;i++) {
    assert.equal(pending.size,1)
    const [id,fn]=pending.entries().next().value
    pending.delete(id)
    fn(i*1000/120)
  }
  assert.equal(pending.size,0)
  assert.equal(sizing.cadence,120)
  assert.equal(sizing.goal,120)
  sizing.setup('auto',false)
  assert.equal(pending.size,1)
  sizing.setup('native',false)
  assert.equal(pending.size,0)
  sizing.setup('auto',false)
  sizing.dispose()
  assert.equal(pending.size,0)
})

test('Unity screenshots wait for a game frame at native dimensions and abort cleanly on interruption',async()=>{
  const device=byId.get('iphone-15'),display=metrics(device)
  const target={width:0,height:0,last:0,getContext:()=>null}
  const module={pauseMainLoop(){},resumeMainLoop(){}}
  const gamePage={game:{Module:module,Quit:()=>Promise.resolve()},
    simResize(scale,padding,w,h){target.width=w;target.height=h;target.last=0}}
  const iframe={style:{},setAttribute(){},remove(){},contentWindow:gamePage,
    contentDocument:{querySelector:s=>s==='canvas'?target:null}}
  let poll,serial=0,frames=0
  const timers=new Map(),raf=new Map()
  const ctx={...browser,
    document:{getElementById(){},createElement(tag){
      if(tag==='iframe')return iframe
      const copy={getContext(){return {drawImage(image){copy.last=image.last}}}}
      return copy
    }},
    window:{setInterval(fn){poll=fn;return 1},clearInterval(){},setTimeout(fn,ms){timers.set(++serial,{fn,ms});return serial}},
    setTimeout(){return 0},clearTimeout:id=>timers.delete(id),
    requestAnimationFrame(fn){raf.set(++serial,fn);return serial},cancelAnimationFrame:id=>raf.delete(id),
  }
  runInNewContext(outputFiles[0].text,ctx)
  const session=ctx.shell.unity({app:{id:'example',title:'Example'},display,device,
    mount:{append(){}},source(){},frame(){frames++},error(e){throw new Error(e)},ready(){}})
  iframe.onload()
  poll()
  const small=target.width
  assert.ok(small<display.px)
  gamePage.simFrame()
  let finished=false
  const shot=session.snapshot().then(image=>{finished=true;return image})
  assert.deepEqual([target.width,target.height],[display.px,display.py])
  for(let n=0;n<5;n++) {
    for(const [id,fn] of [...raf]){raf.delete(id);fn(n*16)}
    await Promise.resolve()
  }
  assert.equal(finished,false)
  assert.equal(frames,1)
  target.width--
  gamePage.simFrame()
  await Promise.resolve()
  assert.equal(finished,false)
  target.width++
  target.last=41
  gamePage.simFrame()
  await Promise.resolve()
  assert.equal(finished,false)
  target.last=42
  gamePage.simFrame()
  const copy=await shot
  assert.deepEqual([copy.width,copy.height,copy.last],[display.px,display.py,42])
  assert.equal(target.width,small)
  assert.equal(timers.size,0)

  const rotate=session.snapshot()
  session.resize(device,metrics(device,false,true))
  await assert.rejects(rotate,/Display changed/)
  assert.equal(timers.size,0)
  const pause=session.snapshot()
  session.event('pause')
  await assert.rejects(pause,/Display changed/)
  await assert.rejects(session.snapshot(),/active/)
  session.event('resume')
  const stuck=session.snapshot()
  const timer=timers.values().next().value
  assert.equal(timer.ms,5000)
  timer.fn()
  await assert.rejects(stuck,/did not draw a frame/)
  assert.equal(timers.size,0)
  session.quality('native')
  gamePage.simFrame()
  gamePage.simFrame()
  assert.equal(await session.snapshot(),target)
  session.quality('auto')
  const staleDraw=gamePage.simFrame, stalePoll=poll, beforeRestart=frames
  session.restart()
  staleDraw()
  stalePoll()
  assert.equal(frames,beforeRestart)
  assert.equal(session.capture(),null)
  iframe.onload()
  poll()
  assert.equal(session.capture(),target)
  const closed=session.snapshot()
  session.dispose()
  await assert.rejects(closed,/Display changed/)
  assert.equal(timers.size,0)
  assert.equal(raf.size,0)
})

test('permission batches preserve interleaved order and never re-display duplicate requests',async()=>{
  const services=new Services(storage()),a={id:'a'},b={id:'b'}
  const replies=[]
  let checks=0,draws=0
  services.active=()=>{checks++;return true}
  services.changed=()=>{draws++}
  const pending=(app,permission,key)=>services.request(app,permission,value=>replies.push([key,value]))
  pending(a,'android.permission.CAMERA',1)
  pending(b,'android.permission.RECORD_AUDIO',2)
  pending(a,'camera',3)
  pending(b,'android.permission.READ_CONTACTS',4)
  pending(b,'android.permission.ACCESS_FINE_LOCATION',5)
  pending(a,'camera',6)
  pending(b,'android.permission.ACCESS_COARSE_LOCATION',7)
  assert.equal(checks,7)
  assert.equal(draws,1)
  services.decide(a,'camera','ask')
  assert.equal(services.prompt.permission,'camera')
  services.decide(a,'camera','granted')
  assert.equal(services.prompt.permission,'microphone')
  services.decide(b,'location','denied')
  assert.equal(services.prompt.permission,'microphone')
  services.decide(b,'microphone','denied')
  assert.equal(services.prompt.permission,'contacts')
  services.decide(b,'contacts','granted')
  await Promise.resolve()
  assert.deepEqual(replies,[[1,true],[3,true],[6,true],[5,false],[7,false],[2,false],[4,true]])
  assert.equal(services.prompt,undefined)
  assert.deepEqual({...services.describe(b.id).permissions},
    {notifications:'ask',location:'denied',camera:'ask',microphone:'denied',contacts:'granted'})
  const s=makeSystem(),id=s.add_app()
  for(let i=1;i<=4096;i++)assert.equal(s.request_permission(id,1,true),i)
  assert.equal(s.request_permission(id,1,true),0)
  assert.equal(s.prompt_id(),1)
  assert.equal(s.decide(id,1,1),4096)
  for(let i=0;i<4096;i++)assert.equal(s.answered(i),i+1)
  assert.equal(s.answered(4096),0)
  assert.equal(s.prompt_id(),0)
  assert.equal(s.request_permission(id,3,true),4097)
  assert.equal(s.prompt_id(),4097)
})

test('agent waits verify the panel before inspecting app content and reject stale captures or samples',async()=>{
  let ws,now=0,inspections=0,transition,selected,copies=0
  const replies=[],calls=[],images=[]
  function canvas(width,height) {
    return {width,height,toDataURL:()=> 'data:image/png;base64,UE5H',getContext:()=>({
      drawImage:(image,x,y,w,h)=>images.push([image.width,image.height,w,h]),
    })}
  }
  const ctx={...browser,URLSearchParams,location:{host:'isolated',hash:''},
    WebSocket:class {
      static OPEN=1
      readyState=1
      constructor(){ws=this}
      send(raw){replies.push(JSON.parse(raw))}
    },
    document:{createElement:()=>canvas(0,0)},performance:{now:()=>now},
    setTimeout(fn,ms){now+=ms;transition?.();queueMicrotask(fn)},
  }
  runInNewContext(outputFiles[0].text,ctx)
  const device=byId.get('pixel-7'),display=metrics(device),surface=canvas(display.px,display.py)
  const controls=[{label:'Title\nOpen',x:50,y:80,width:40,height:50},
    {label:'Open',x:100,y:40,width:80,height:40,disabled:true}]
  const session={
    framebuffer:()=>({width:surface.width,height:surface.height}),capture(){copies++;return surface},inspect(){inspections++;return {text:['Hello'],controls}},
    async snapshot(){transition?.();return surface},
  }
  const gestures={touch(action,p){calls.push([action,p.x,p.y]);this.contact=action==='up'?undefined:{}},cancel(){this.contact=undefined}}
  const state={session,device,display,app:'pending',runtime:'compose',state:'live',screen:'app',
    meter:{fps:60,async sample(){transition?.();return {frames:50}}}}
  ctx.shell.control({get:()=>state,gestures,phone:{services:{}},select:next=>{selected=next},connected(){}})
  const send=async(name,args={})=>{
    await ws.onmessage({data:JSON.stringify({id:'a',name,args})})
    return replies.pop()
  }
  const expected={app:'demo',runtime:'compose',width:display.px,device:device.id,orientation:'portrait',
    screen:'app',text:'Open',timeout:500}
  transition=()=>{if(now>=100)state.app='demo'}
  assert.ok((await send('wait',expected)).result.ready)
  assert.equal(inspections,1)
  assert.equal(now,110)
  transition=undefined
  assert.match((await send('wait',{...expected,screen:'library',timeout:101})).error,/Wait timed out/)
  assert.equal(now,211)
  assert.equal(inspections,1)
  const invoke={label:'Title\nOpen',action:'longClick'}
  assert.match((await send('perform',invoke)).error,/does not support/)
  const actions=[]
  state.meter.input=()=>actions.push('input')
  session.accessibilityAction=(label,action)=>{
    actions.push([label,action])
    return label===invoke.label && action===invoke.action
  }
  assert.deepEqual((await send('perform',invoke)).result,{ok:true})
  assert.match((await send('perform',{...invoke,label:'Open'})).error,/exact label/)
  state.state='loading'
  assert.match((await send('perform',invoke)).error,/framebuffer/)
  state.state='live'
  assert.deepEqual(actions,['input',[invoke.label,invoke.action],'input',['Open',invoke.action]])
  assert.deepEqual(calls,[])
  assert.equal(copies,0)
  assert.ok((await send('tap',{label:'Open',duration:1})).result)
  assert.deepEqual(calls,[['down',70,105],['up',70,105]])
  assert.match((await send('tap',{label:'pen',duration:20})).error,/found 0/)
  controls.push({...controls[0],label:'X'.repeat(75000)+'\nOpen'})
  assert.match((await send('tap',{label:'Open',duration:20})).error,/found 2/)
  assert.ok((await send('rotate')).result)
  assert.equal(selected.orientation,'landscape')
  assert.match((await send('fold',{angle:120})).error,/no hinge/)
  assert.equal(copies,0)
  const initial=session.snapshot
  session.snapshot=undefined
  const shot=(await send('screenshot',{maxWidth:400})).result
  assert.equal(copies,1)
  session.snapshot=initial
  assert.deepEqual(shot.source,[surface.width,surface.height])
  assert.deepEqual(images,[[surface.width,surface.height,400,Math.round(400*surface.height/surface.width)]])
  assert.equal(shot.png,'UE5H')
  assert.equal((await send('performance',{duration:1000})).result.frames,50)
  for(let i=0;i<100;i++) {
    assert.ok((await send('status')).result.ready)
    assert.equal((await send('inspect')).result.controls[0].label,'Title\nOpen')
  }
  const framebuffer=session.framebuffer
  session.framebuffer=()=>null
  assert.equal((await send('status')).result.ready,false)
  assert.match((await send('tap',{label:'Open',duration:1})).error,/framebuffer/)
  session.framebuffer=framebuffer
  assert.equal(copies,1)
  // Older renderers can only supply a copied canvas. Reuse that same
  // snapshot for both the accessibility label and framebuffer dimensions.
  state.session={capture(){copies++;return {...surface,getAttribute:key=>key==='aria-label'?'Guest canvas':null}}}
  const fallback=(await send('inspect')).result
  assert.equal(fallback.description,'Guest canvas')
  assert.deepEqual(fallback.framebuffer,[surface.width,surface.height])
  assert.deepEqual(fallback.controls,[])
  assert.equal(copies,2)
  state.session=session
  transition=()=>{state.display={...display}}
  assert.match((await send('screenshot')).error,/display changed during screenshot/)
  transition=()=>{state.session={...session}}
  assert.match((await send('performance',{duration:500})).error,/App changed during sampling/)
  state.state='loading'
  assert.match((await send('screenshot')).error,/framebuffer/)
  assert.equal((await send('status')).result.ready,false)
})

test('native contact timing tolerates hand jitter on each physical panel and rotation',()=>{
  let panels=0
  for (const d of devices) for (const open of d.inner?[false,true]:[false]) for (const rotated of [false,true]) {
    const m=metrics(d,open,rotated)
    panels++
    for (const [hold,expected] of [[244999,'home'],[245000,'recents']]) {
      const x=Math.round(m.px*500),y=m.py*1000-1000,end=y-Math.round(m.py*1000*.45)
      const motion=deviceRules
      motion.begin_contact(x,y,1000,'bottom',m.width,m.height,m.px,m.py,Math.round(m.scale*1000))
      assert.equal(motion.move_contact(x,end,18500,false),true)
      assert.equal(motion.move_contact(x+600,end,20000,false),true)
      assert.equal(motion.finish_contact(x+200,end+1000,18500+hold,d.os==='ios'),expected,d.id)
      assert.equal(motion.contact_x(true),x)
      assert.equal(motion.contact_y(true),y)
      assert.equal(motion.contact_x(false),x+200)
      assert.equal(motion.contact_y(false),end+1000)
      assert.equal(motion.contact_duration(18500+hold),Math.round((17500+hold)/1000))
    }
  }
  assert.ok(panels>=devices.length*2)
})

test('reversing a swipe clears the transform before lift and independent contacts keep their own endpoints',()=>{
  const surface=()=>({style:{removeProperty(name){delete this[name==='border-radius'?'borderRadius':name]}}})
  const fake=()=>({...element(),dataset:{},classList:{add(){},remove(){},toggle(){}},removeAttribute(){}})
  const ctx={...browser,document:{createElement:fake},performance:{now:()=>200}}
  runInNewContext(outputFiles[0].text,ctx)
  function setup() {
    const device=byId.get('pixel-7'),display=metrics(device),root=surface(),events=[]
    const session={touch:(action,point)=>events.push([action,point.x,point.y]),cancel:()=>events.push('cancel')}
    const state={app:true,session,display,device}
    const host={get:()=>state,log(){},go:mode=>events.push(mode),back:()=>events.push('back')}
    const gestures=new ctx.shell.Gestures(host,{...fake(),querySelector:()=>root})
    return {root,events,state,gestures}
  }
  const a=setup(),b=setup(),m=a.state.display
  const base={x:m.px/2,y:m.py-1},up={x:base.x,y:m.py/2}
  a.gestures.touch('down',base)
  a.gestures.touch('move',up)
  assert.equal(a.root.style.transform,'translateY(-26px) scale(0.75)')
  assert.equal(a.root.style.borderRadius,'34px')
  b.gestures.touch('down',{x:3,y:800})
  b.gestures.touch('move',{x:650,y:800})
  assert.ok(b.root.style.transform.startsWith('translateX('))
  assert.equal(a.gestures.state.x,base.x)
  a.gestures.touch('move',base)
  assert.equal(a.root.style.transform,undefined)
  assert.equal(a.root.style.borderRadius,undefined)
  a.gestures.touch('move',up)
  a.state.reduce=true
  a.gestures.touch('move',up)
  assert.equal(a.root.style.transform,undefined)
  b.gestures.touch('up',{x:670,y:800})
  a.gestures.touch('up',up)
  assert.deepEqual(a.events,['home'])
  assert.deepEqual(b.events,['back'])
  b.gestures.touch('down',{x:200,y:650})
  b.state.session=undefined
  b.gestures.touch('move',{x:250,y:850})
  assert.equal(b.gestures.contact,undefined)
  assert.equal(b.events.at(-1),'cancel')
})

test('live FPS and samples distinguish engine bursts, idle rAFs, background work and visibility',async()=>{
  let now=0,next=1,visibility
  const raf=new Map(),timers=new Map(),label={textContent:''}
  const deferred=(fn,ms)=>{timers.set(next,{fn,at:now+ms});return next++}
  const ctx={...browser,performance:{now:()=>now},window:{setTimeout:deferred},document:{
    hidden:false,getElementById:()=>label,
    addEventListener(name,fn){if(name==='visibilitychange')visibility=fn},
    removeEventListener(name,fn){if(name==='visibilitychange'&&visibility===fn)visibility=undefined},
  },setTimeout:deferred,clearTimeout:id=>timers.delete(id),
    requestAnimationFrame(fn){raf.set(next,fn);return next++},cancelAnimationFrame:id=>raf.delete(id)}
  runInNewContext(outputFiles[0].text,ctx)
  const meter=new ctx.shell.FrameMeter()
  const composite=ms=>{now=ms;for(const [id,fn] of [...raf]){raf.delete(id);fn(ms)}}
  const until=ms=>{now=ms;for(const [id,t] of [...timers])if(t.at<=ms){timers.delete(id);t.fn()}}
  const run=meter.sample(1000)
  await assert.rejects(meter.sample(500),/already sampling/)
  for(let i=1;i<=60;i++) {
    now=i*1000/60
    meter.source();meter.source();meter.source()
    if (i===6) {now-=12;meter.input();now+=4;meter.input();now+=8}
    meter.frame();meter.frame()
    assert.equal(raf.size,1)
    composite(now)
  }
  until(1000)
  const result=await run
  assert.equal(result.frames,120)
  assert.equal(result.deliveredFps,120)
  assert.equal(result.sourceFps,180)
  assert.equal(result.browserRafHz,60)
  assert.equal(result.visibleUpdates,60)
  assert.equal(result.estimatedVisibleFps,60)
  assert.equal(result.backgrounded,false)
  assert.deepEqual({...result.inputToVisibleUpdate},
    {events:2,groups:1,coalescedEvents:1,unobservedEvents:0,minMs:12,meanMs:12,maxMs:12})
  assert.deepEqual({...result.inputToDraw},{groups:1,minMs:12,meanMs:12,maxMs:12})
  assert.equal(raf.size,0)
  until(1017)
  assert.equal(meter.fps,60)
  assert.equal(label.textContent,'≈60 fps')
  until(2017)
  assert.equal(meter.fps,0)
  assert.equal(label.textContent,'Idle')
  assert.equal(raf.size+timers.size,0)
  const idle=meter.sample(1000)
  for(let i=1;i<=120;i++)composite(2017+i*1000/120)
  until(3017)
  const quiet=await idle
  assert.equal(quiet.browserRafHz,120)
  assert.equal(quiet.estimatedVisibleFps,0)
  assert.equal(quiet.frames,0)
  assert.equal(quiet.inputToVisibleUpdate.meanMs,null)
  assert.deepEqual({...quiet.inputToDraw},{groups:0,minMs:null,meanMs:null,maxMs:null})
  assert.equal(quiet.p95FrameMs,null)
  const switched=meter.sample(500)
  meter.frame()
  meter.focus(false)
  composite(3100)
  meter.frame();meter.source()
  composite(3200)
  meter.focus(true)
  meter.frame()
  ctx.document.hidden=true
  visibility()
  ctx.document.hidden=false
  visibility()
  composite(3400)
  meter.frame()
  composite(3500)
  until(3517)
  const partial=await switched
  assert.equal(partial.visibleUpdates,1)
  assert.equal(partial.frames,4)
  assert.equal(partial.backgrounded,true)
  assert.equal(partial.visible,true)
  meter.dispose()
  assert.equal(raf.size+timers.size,0)
  assert.equal(visibility,undefined)
})

test('mouse, touch, lost capture and permission prompts all use one shell input route',async()=>{
  let plane,blur
  const listeners=[]
  const fake=()=>({...element(),dataset:{},classList:{add(){},remove(){},toggle(){}},removeAttribute(){},
    addEventListener(name){listeners.push(name)},setPointerCapture(){},
    style:{removeProperty(){}},getBoundingClientRect:()=>({left:10,top:20,width:display.px/2,height:display.py/2})})
  const root={...fake(),querySelector:fake,append(...items){for(const e of items)if(e.id==='touch-plane')plane=e}}
  const ctx={...browser,sessionStorage:storage(),document:{createElement:fake,createElementNS:fake},
    window:{addEventListener(name,fn){if(name==='blur')blur=fn},setTimeout(){return 1}}}
  runInNewContext(outputFiles[0].text,ctx)
  const device=byId.get('iphone-15'),display=metrics(device),app={id:'sample',title:'Sample',engine:'Unity'}
  const model={device,display,apps:[app],available:[app],tasks:[app],app}
  const opened=[]
  const phone=new ctx.shell.Phone({get:()=>model,screen(){},launch:item=>opened.push(item.id),
    update(){},receive(){},preview:()=>null},root)
  const host={get:()=>({...model,session:phone.session,active:phone.active,app:phone.page==='app'}),go:phone.go,log(){}}
  const pointer=new ctx.shell.Gestures(host,root)
  assert.ok(plane)
  assert.equal(listeners.filter(name=>name.startsWith('pointer')).length,0)
  const event=(needle,type,id=4)=>{
    const c=phone.session.inspect().controls.find(x=>x.label===needle)
    assert.ok(c,needle)
    return {pointerId:id,pointerType:type,button:0,preventDefault(){},
      clientX:10+(c.x+c.width/2)/2,clientY:20+(c.y+c.height/2)/2}
  }
  phone.go('home')
  const e=event('Sample','mouse')
  plane.onpointerdown(e)
  plane.onpointerdown({...e,pointerId:9})
  plane.onpointerup({...e,pointerId:9})
  assert.equal(opened.length,0)
  plane.onpointerup(e)
  assert.deepEqual(opened,['sample'])
  const touch=event('Sample','touch')
  plane.onpointerdown(touch)
  plane.onlostpointercapture(touch)
  plane.onpointerup(touch)
  assert.equal(opened.length,1)
  plane.onpointerdown(touch)
  blur()
  assert.equal(pointer.state,undefined)
  plane.onpointerdown(touch)
  plane.onpointerup(touch)
  assert.equal(opened.length,2)
  phone.go('app')
  let granted
  phone.services.request(app,'notifications',v=>{granted=v})
  assert.equal(phone.view,'permission')
  const allow=event('Allow','touch',25)
  plane.onpointerdown(allow)
  plane.onpointerup(allow)
  await Promise.resolve()
  assert.equal(granted,true)
  assert.equal(phone.view,'app')
})

test('native Android notices replace by app, tag and id without overwriting injected pushes',()=>{
  const storageArea=storage(),s=new Services(storageArea),a={id:'one',title:'One'},b={id:'two',title:'Two'}
  const banner=[]
  s.receive=(message,alert)=>banner.push([message.body,alert])
  for(const app of [a,b])s.decide(app,'notifications','granted')
  const fields={id:0,importance:4,onlyAlertOnce:true,autoCancel:true}
  const post=(app,body,extra={},native=true)=>s.deliver(app,{body,data:{android:{...fields,...extra}}},native)
  const first=post(a,'first')
  post(a,'injected',{},false)
  const second=post(a,'updated')
  post(b,'unrelated')
  post(a,'tagged',{tag:'',importance:2})
  post(a,'running',{tag:'download',ongoing:true})
  assert.deepEqual(banner,[['first',true],['injected',true],['updated',false],['unrelated',true],['tagged',false],['running',true]])
  assert.deepEqual(Array.from(s.state.notifications,n=>n.body),['running','tagged','unrelated','updated','injected'])
  assert.equal(s.state.badges.one,4)
  assert.equal(s.state.badges.two,1)
  assert.throws(()=>s.open(first.id),/No notification/)
  s.decide(a,'notifications','denied')
  assert.equal(post(a,'denied').delivered,false)
  assert.equal(s.state.badges.one,4)
  assert.equal(s.open(second.id).body,'updated')
  assert.equal(s.state.badges.one,3)
  assert.throws(()=>s.open(second.id),/No notification/)
  const next=new Services(storageArea)
  next.cancel(a,0)
  assert.equal(next.state.badges.one,3)
  next.cancel(a,0,'')
  assert.equal(next.state.badges.one,2)
  next.cancel(a)
  assert.equal(next.state.badges.one,1)
  assert.deepEqual(Array.from(next.state.notifications,n=>n.body),['unrelated','injected'])
  assert.equal(next.state.badges.two,1)
  assert.doesNotMatch(JSON.stringify(next.events),/download|tagged|unrelated|injected/)
})

test('read and ongoing Android notifications retain correct badges on update, Clear All and cancel',()=>{
  const s=new Services(storage()),app={id:'one',title:'One'}
  s.decide(app,'notifications','granted')
  const ongoing=()=>s.deliver(app,{body:'progress',data:{android:{id:-3,ongoing:true,autoCancel:true}}},true)
  const previous=ongoing()
  s.open(previous.id)
  assert.equal(s.state.notifications.length,1)
  assert.equal(s.state.badges.one,0)
  ongoing()
  s.deliver(app,{body:'ordinary'})
  assert.equal(s.state.badges.one,2)
  s.clear()
  assert.equal(s.state.notifications.length,1)
  assert.equal(s.state.badges.one,1)
  s.cancel(app,-3)
  assert.equal(s.state.notifications.length,0)
  assert.equal(s.state.badges.one,0)
})


test('iOS identifiers replace only delivered guest notices in the same simulated app',()=>{
  const saved=storage(),s=new Services(saved),a={id:'one',title:'App'},b={id:'two',title:'Two'}
  for(const app of [a,b])s.decide(app,'notifications','granted')
  const post=(app,id,body)=>s.deliver(app,{body,badge:8},false,id)
  post(a,'message','earlier')
  post(b,'message','other app')
  s.deliver(a,{aps:{alert:'injected'},identifier:'message'})
  post(a,'message','later')
  assert.equal(s.state.badges.one,8)
  assert.deepEqual(Array.from(s.state.notifications,n=>n.body),['later','injected','other app'])
  const restored=new Services(saved)
  restored.cancel(a,'message')
  assert.equal(restored.state.badges.one,7)
  restored.cancel(a)
  assert.deepEqual(Array.from(restored.state.notifications,n=>n.body),['injected','other app'])
  assert.equal(restored.state.badges.two,8)
})


test('terminating one app drops only its permission prompts and preserves prior decisions',async()=>{
  const device=storage(),services=new Services(device),a={id:'a'},b={id:'b'}
  const replies=[]
  services.decide(a,'contacts','granted')
  services.request(a,'camera',()=>replies.push('old'))
  services.request(b,'location',granted=>replies.push(['other',granted]))
  services.request(a,'microphone',()=>replies.push('stale'))
  assert.equal(services.prompt.app,a)
  let draws=0
  services.changed=()=>{draws++}
  services.cancelPrompts(a)
  services.cancelPrompts(a)
  assert.equal(draws,1)
  assert.equal(services.prompt.app,b)
  assert.equal(services.decision('a','camera'),'ask')
  assert.equal(services.decision('a','microphone'),'ask')
  assert.equal(new Services(device).decision('a','contacts'),'granted')
  services.request(a,'camera',granted=>replies.push(['new',granted]))
  services.decide(b,'location','denied')
  assert.equal(services.prompt.app,a)
  services.decide(a,'camera','granted')
  assert.equal(services.prompt,undefined)
  await Promise.resolve()
  assert.deepEqual(replies,[['other',false],['new',true]])
})


test('library Enter follows the visible Oil launch action through filtering, labels and modal prompts',()=>{
  let keydown
  const ctx={...browser,sessionStorage:storage(),HTMLInputElement:class {},
    window:{...browser.window,addEventListener(type,listener){if(type==='keydown')keydown=listener}}}
  runInNewContext(outputFiles[0].text,ctx)
  const device=byId.get('iphone-15'),display=metrics(device)
  const apps=['First','Second'].map(title=>({id:title.toLowerCase(),title,engine:'Unity'}))
  const launched=[]
  const phone=new ctx.shell.Phone({
    get:()=>({device,display,apps,available:[],app:apps[0],tasks:[]}),
    screen(){},launch(item){launched.push(item.id)},update(){},receive(){},
  },element())
  const key=(name,extra={})=>{
    let handled=false
    keydown({key:name,stopImmediatePropagation(){},preventDefault(){handled=true},...extra})
    return handled
  }
  phone.go('library')
  assert.equal(key('s',{target:new ctx.HTMLInputElement()}),false)
  phone.session.text('seco')
  const controls=phone.paint.controls
  controls.find(c=>c.action==='launch').label='Démarrer'
  controls.unshift({label:'Open a different page',perform(){assert.fail('label is not a launch action')}})
  assert.equal(key('Enter'),true)
  assert.deepEqual(launched,['second'])
  phone.services.request(apps[0],'camera',()=>{})
  assert.equal(key('Enter'),false)
  phone.answer(false)
  phone.session.text('no such app')
  assert.equal(key('Enter'),true)
  assert.deepEqual(launched,['second'])
})
