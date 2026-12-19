import { digest } from '../runtime/digest.mjs'
import { button,describe,el } from './dom'
import {profileId} from './storage.mjs'
import {filePrompt,type Picker} from './ios-picker'
import {webRequest,type WebRequest} from './ios-auth'
import { iosStatus,type StatusHardware } from './ios-status'
import { Paint } from './paint'
import { iosScene,type Scene,type SceneArgs,type Element } from './ios-scene'
import { IOSScroll } from './ios-scroll'
import {fixed,points} from './ios-oil'
import { IOSGestures } from './ios-gestures'
import { iosMenu,iosPull } from './ios-menu'
import type { Device,Display,Launch,Session } from './types'

const utf8=new TextEncoder()
async function resource(id:string,part:string) {
  const r=await fetch('/api/ios/'+encodeURIComponent(id)+'/'+part,{headers:{'X-Web-Sim-Runtime':'ios'},cache:'no-store'})
  if(!r.ok)throw new Error('Local iOS build unavailable ('+r.status+'). Install the IPA again.')
  return r
}
// Dirty-check hot Canvas2D state setters on real browser contexts so repeated
// font/color assignments during text spans and lists skip native CSS parsing.
function cacheCanvas(ctx:CanvasRenderingContext2D) {
  const proto=Object.getPrototypeOf(ctx),props=['font','fillStyle','strokeStyle','textAlign'] as const
  const descs=proto?props.map(k=>Object.getOwnPropertyDescriptor(proto,k)):[]
  if(descs.length!==4||descs.some(d=>!d?.get||!d?.set))return ()=>{}
  const cur:unknown[]=Array(4),stack:unknown[][]=[]
  let fontCan:string|undefined
  props.forEach((k,i)=>{
    const {get,set}=descs[i]!
    Object.defineProperty(ctx,k,{configurable:true,
      get:()=>i?get!.call(ctx):(fontCan??=get!.call(ctx)),
      set(v:unknown){if(v!==cur[i]){set!.call(ctx,v);cur[i]=v;if(!i)fontCan=undefined}},
    })
  })
  const origSave=ctx.save,origRestore=ctx.restore
  ctx.save=()=>(stack.push([...cur,fontCan]),origSave.call(ctx))
  ctx.restore=()=>{const s=stack.pop();if(s){cur.splice(0,4,...s.slice(0,4));fontCan=s[4] as string|undefined}else{cur.fill(undefined);fontCan=undefined}return origRestore.call(ctx)}
  return ()=>{cur.fill(undefined);fontCan=undefined;stack.length=0}
}
type Report={entry:string,guest:string,translatedInstructions:number,blocks:number,calls:number,views:string[],
  services:number,windows:string[],startupMs:number,ms:number,bindings:number,rebases:number,oil:{layout:number,hash:number},phase:string}
type LocalNotice={type:'notification',id:number,epoch:number,title:string,body:string,data?:Record<string,unknown>,
  badge?:number,identifier:string,reply:boolean}|{type:'cancelNotification',id:number,epoch:number,identifiers?:string[]}
type Message=WebRequest|LocalNotice|{type:'permission',permission:string,epoch?:number,token?:number}|
  {type:'events',events:{kind:string}[]}|{type:'error',reason?:string,category?:string,events?:{kind:string}[],recoverable?:boolean}|
  (Scene & {type:'frame',picker?:Picker,diagnostics:Report,events:{kind:string}[]})

export function ios(launch:Launch):Session {
  const {app}=launch,canvas=document.createElement('canvas')
  const worker=new Worker('/ui/ios-worker.js',{name:app.title+' · ARM64'})
  const scrolls=new IOSScroll(),ui=scrolls.ui,layout=new Map<object|number,unknown>()
  ui.session_begin(launch.dark)
  let display=launch.display,scene:Scene|undefined,ink:Paint|undefined,details:Report|undefined
  let anim=0,waiting=0,inputTimer=0,issue='',images:Record<string,string>={}
  let hardware:StatusHardware|undefined,permissions:Record<string,string>=launch.permissions??{}
  let browser:HTMLDialogElement|undefined,picker:HTMLDialogElement|undefined,focus:Element|undefined
  let lastAria:string|undefined,lastReport='',resetCanvas:(()=>void)|undefined
  const card=el('section'),input=el('input',undefined,'guest-text-input'),area=el('textarea',undefined,'guest-text-input')
  input.autocomplete=area.autocomplete='off'
  let fieldEl:HTMLInputElement|HTMLTextAreaElement=input
  launch.mount.append(canvas,input,area)
  const closePrompts=()=>{browser?.close();browser?.remove();browser=undefined;picker?.close();picker?.remove();picker=undefined}
  const geometry=(m:Display)=>ui.display_update(fixed(m.px),fixed(m.py),fixed(m.width),fixed(m.height),fixed(m.left),
    fixed(m.top),fixed(m.right),fixed(m.bottom),fixed(m.scale),fixed(m.radius),+!!m.pad|+!!m.landscape<<1|+!!m.open<<2|+!!m.rotated<<3)
  geometry(display)

  function focusField(node:Element) {
    sendInput();focus=node
    const mode=ui.input_mode(node.kind,!!node.identifier,!!scene?.alert,!!node.multiline)
    const next=mode==='textarea'?area:input
    if(fieldEl!==next){fieldEl.value='';fieldEl.blur();fieldEl=next}
    if(mode!=='textarea')input.type=mode
    fieldEl.setAttribute('aria-label',node.text||'Text')
    fieldEl.value=node.value||''
    fieldEl.focus({preventScroll:true});repaint()
  }
  function sendInput(explicit=false,submit=false) {
    clearTimeout(inputTimer)
    if(ui.input_flush(explicit||submit)&&focus)
      post({type:'input',id:focus.action,kind:focus.kind,identifier:focus.identifier,placeholder:focus.text,text:fieldEl.value,...(submit?{submit:true}:{})})
  }
  function unfocus(discard=false){
    if(discard)clearTimeout(inputTimer);else sendInput()
    ui.input_blur();focus=undefined;fieldEl.value='';fieldEl.blur();repaint()
  }
  function restoreFocus(next:Scene) {
    const current=focus
    if(!current)return
    if(!ui.input_scope(!!next.alert))return unfocus(true)
    let field:Element|undefined
    const consider=(n:Element)=>{if(ui.input_candidate(n.kind===current.kind,n.identifier===current.identifier,n.text===current.text,
      n.action===current.action,!!n.action,n.hidden,n.disabled))field=n}
    if(next.alert)next.alert.elements.forEach(consider)
    else for(const p of next.tree)if(ui.input_page(p.sheet||0,!!p.owner))p.elements.forEach(consider)
    if(ui.input_chosen())focus=field;else unfocus(true)
  }
  input.oninput=area.oninput=e=>{
    clearTimeout(inputTimer)
    const delay=ui.input_delay((e as InputEvent).isComposing)
    if(delay){inputTimer=window.setTimeout(sendInput,delay);repaint()}
  }
  input.onkeydown=area.onkeydown=e=>{
    const action=ui.input_key(e.key,e.metaKey,e.ctrlKey,e.shiftKey,e.isComposing)
    if(!action)return
    e.preventDefault()
    if(action==='submit'){sendInput(true,true);unfocus(true)}else unfocus()
  }
  function report() {
    if(!details)return
    const d=details,warn=ui.storage_warning()
    const key=[d.phase,d.blocks,d.calls,d.ms,d.oil.layout,d.views.length,warn,issue].join('|')
    if(key===lastReport)return
    lastReport=key
    card.replaceChildren(el('h2','WebAssembly'),el('h3',d.guest),describe([
      ['Entry',d.entry],['App startup',d.startupMs+' ms'],['ARM64 blocks',d.blocks.toLocaleString()],
      ['Framework calls',d.calls.toLocaleString()],['Window groups',d.windows.join(', ')],
      ['Oil fixups',(d.bindings+d.rebases).toLocaleString()],['Oil layouts',String(d.oil.layout)],
    ]),el('p',d.views.join(' → ')))
    if(warn)card.append(el('p',warn))
    if(issue)card.append(el('p',issue))
    card.append(button('Clear app data',()=>{if(confirm('Remove saved settings, files and sign-in data for '+app.title+' in this tab?'))reset(true)},'secondary'))
  }
  const repaint=()=>{if(ui.request_frame())anim=requestAnimationFrame(draw)}
  const clock=window.setInterval(repaint,ui.status_interval())
  const activate=(id:number)=>{unfocus();post({type:'action',id})},back=()=>post({type:'back'})
  const gesture=new IOSGestures({
    controls:()=>ink?.controls||[],scroll:()=>scrolls.position(),repaint,activate,back,
    pan:n=>{scrolls.pan(n);repaint()},resizeSheet:expanded=>{scrolls.expanded=expanded;repaint()},refresh:id=>post({type:'refresh',id}),
  },scrolls.ui)
  const clear=()=>{gesture.cancel();repaint()}
  function draw() {
    if(anim)cancelAnimationFrame(anim)
    anim=0
    if(!ui.begin_frame()||!scene)return
    if(!ink||ink.m!==display){
      resetCanvas?.();ink=new Paint(canvas,display);resetCanvas??=cacheCanvas(ink.ctx)
    }else{
      ink.controls=[];ink.text=[]
      const c=ink.ctx
      c.setTransform(display.px/display.width,0,0,display.py/display.height,0,0)
      c.clearRect(0,0,display.width,display.height)
      c.textBaseline='middle';c.globalAlpha=1;c.shadowBlur=0;c.shadowOffsetY=0;c.shadowColor='rgba(0, 0, 0, 0)'
    }
    const paint=ink,dark=ui.session_dark()
    const args:SceneArgs={paint,scene,layout,images,dark,pressed:gesture.pressed?.label,repaint,activate,back,
      scrolls,scroll:points(ui.frame_scroll(false)),sheetOffset:gesture.sheetOffset,swipe:gesture.swipe,
      row:node=>gesture.rows.set(paint.controls.at(-1)!,node),refreshArea:gesture.refreshArea,focus:focusField,focused:focus?.action,query:fieldEl.value}
    gesture.beginPaint();scrolls.rangeChanged=false
    iosScene(args)
    if(scrolls.rangeChanged){args.scroll=points(ui.frame_scroll(true));gesture.beginPaint();paint.controls=[];paint.text=[];iosScene(args)}
    if(gesture.overscroll)iosPull(args,gesture)
    if(gesture.menu)iosMenu(args,gesture.menu)
    iosStatus(paint,dark,hardware)
    let aria=app.title
    for(const t of paint.text){if(aria.length>=800)break;aria+=' · '+t}
    aria=aria.slice(0,800)
    if(aria!==lastAria){lastAria=aria;canvas.setAttribute('aria-label',aria)}
    launch.frame()
  }
  function stop(){
    clearInterval(clock);clearTimeout(waiting);clearTimeout(inputTimer);cancelAnimationFrame(anim)
    gesture.cancel();worker.terminate();input.value=area.value='';closePrompts()
  }
  function failed(reason:string){if(ui.session_fail()){stop();launch.error(reason.slice(0,200))}}
  function post(msg:object,transfer:Transferable[]=[]) {
    const delay=ui.worker_timeout()
    if(!delay)return
    clearTimeout(waiting)
    waiting=window.setTimeout(()=>failed(ui.session_message('timeout')),delay)
    worker.postMessage(msg,transfer)
  }
  function eventMessage(event:{kind:string}) {
    launch.log('ios.'+event.kind,event)
    if(ui.record_storage(event.kind,'full' in event&&!!event.full)){report();launch.notice(ui.storage_warning()||ui.session_message('saved'))}
  }
  function reset(clearData=false) {
    const type=ui.session_reset(clearData)
    if(!type)return
    issue='';unfocus(true);gesture.cancel();closePrompts();post({type,epoch:ui.session_epoch()})
  }
  worker.onerror=e=>failed(e.message||ui.session_message('worker'))
  worker.onmessage=({data}:MessageEvent<Message>)=>{
    const supplied='epoch' in data?data.epoch:undefined
    const route=ui.worker_route(data.type,supplied!==undefined,supplied??0,'id' in data?data.id??0:0)
    if(!route)return
    if(route>=4)clearTimeout(waiting)
    if(route>=5)clear()
    if('events' in data)for(const event of data.events||[])eventMessage(event)
    if(route===2&&data.type==='cancelNotification'){if(data.identifiers)for(const id of data.identifiers)launch.cancelNotification?.(id);else launch.cancelNotification?.();return}
    if(route===3&&data.type==='notification'){let delivered:boolean|void=undefined;try{delivered=launch.post(data.title,data.body,data.data,data.badge,data.identifier)}catch{}if(data.reply)worker.postMessage({type:'notification',id:data.id,delivered});return}
    const epoch=ui.session_epoch()
    if(route===5&&data.type==='permission'){launch.request(data.permission,granted=>{if(ui.valid_epoch(epoch))post({type:'permission',permission:data.permission,granted,token:data.token})});return}
    if((route===6||route===7)&&(data.type==='authentication'||data.type==='external')) {
      const ticket=ui.web_begin(route===7)
      browser?.close();browser?.remove()
      browser=webRequest(app.title,data,url=>{
        const action=ui.web_reply(ticket,!!url)
        if(!action)return
        browser=undefined
        if(action==='external')return
        if(action==='return')launch.notice('Returning to '+app.title+'…')
        post({type:'authentication',id:data.id,url,error:action==='cancel'?1:undefined})
      })
      return
    }
    if(route===8&&data.type==='error') {
      const cat=data.category||'runtime';issue=data.reason||ui.session_message('action')
      launch.log('ios.'+cat,issue);report()
      if(!data.recoverable)return failed(issue)
      launch.notice(ui.issue_label(cat)+' · '+issue.slice(0,110))
      return
    }
    if(route!==4||data.type!=='frame')return
    const step=ui.frame_step(!!data.picker,data.picker?.id||0,data.diagnostics.phase)
    if(step&12){
      picker?.close();picker?.remove();picker=undefined
      if((step&8)&&data.picker){
        clear();const id=data.picker.id
        picker=filePrompt(app.title,data.picker,files=>{if(ui.picker_reply(epoch,id))post({type:'picker',id,files},files.map(f=>f.bytes.buffer))},ui)
      }
    }
    const previous=scene;scene=data;layout.clear()
    scrolls.update(scene,display);gesture.frame(scene,previous);restoreFocus(scene)
    details=data.diagnostics
    if(step&3)launch.log('ios.frame',details)
    launch.source();report();draw()
    if((step&3)===2)launch.ready()
  }
  async function load() {
    const programId=app.programId??app.id
    const unpack=(a:any)=>a.images&&a.resources&&typeof a.images==='object'&&typeof a.resources==='object'?a.resources:undefined
    const hashRes=(res:unknown)=>app.hashes?.resources&&res?digest(utf8.encode(JSON.stringify(res))):undefined
    const [program,binaryHash,assets,resources,resourceHash]=ui.local_program(app.id)
      ? await import('./packages').then(f=>f.localProgram(app.id)).then(async([p,a])=>{
          const res=unpack(a)
          if(!ui.alive())return [p,'',a,res,''] as const
          const [bh,rh]=await Promise.all([digest(p),hashRes(res)])
          return [p,bh,a,res,rh] as const
        })
      : await Promise.all([
          resource(programId,'program').then(r=>r.arrayBuffer()).then(async p=>[p,ui.alive()?await digest(p):''] as const),
          resource(programId,'assets').then(r=>r.json()).then(async a=>{const res=unpack(a);return [a,res,ui.alive()?await hashRes(res):undefined] as const}),
        ]).then(([[p,bh],[a,res,rh]])=>[p,bh,a,res,rh] as const)
    const start=ui.verified_start(binaryHash===app.hashes?.program,resourceHash===app.hashes?.resources)
    if(start==='ignore')return
    if(start!=='start')throw new Error(start)
    images=resources?assets.images:assets
    post({type:'start',program,options:{app,profile:profileId(),bundle:app.bundle,resources,display,tablet:display.pad,
      dark:ui.session_dark(),permissions,epoch:ui.session_epoch()}},[program])
  }
  load().catch(e=>failed(String(e)))
  const capture=()=>ink?canvas:null
  const keyActions:Record<string,(k:string)=>void>={
    dismiss:()=>gesture.dismiss(),blur:()=>unfocus(),submit:()=>{sendInput(true,true);unfocus(true)},
    back,home:()=>launch.home(),wheel:k=>gesture.wheel(ui.wheel_step(k)),
  }
  return {
    capture,framebuffer:capture,options:()=>card,restart:()=>reset(),cancel:clear,sound(){},
    inspect:()=>({...ink?.inspect()||{text:[],controls:[]},description:ui.session_message('desc'),execution:details,issue:issue||undefined}),
    dispose(){if(ui.session_dispose()){stop();canvas.remove();input.remove();area.remove()}},
    resize(_device:Device,next:Display) {
      const mode=geometry(next);display=next
      if(!mode)return
      layout.clear();if(scene)scrolls.update(scene,next);clear();draw()
      if(mode===2)post({type:'resize',display})
    },
    touch(action,p){gesture.touch(action,{x:points(ui.touch_x(fixed(p.x),action==='down',!!gesture.menu)),y:points(ui.touch_y(fixed(p.y)))})},
    scroll:(dy,_dx,at)=>{if(at)ui.touch_x(fixed(at.x),true,!!gesture.menu);gesture.wheel(dy)},
    text(value){if(!focus)throw new Error(ui.session_message('tap'));fieldEl.value=value;sendInput(true);repaint()},
    key(key,up){keyActions[ui.bridge_key(key,up,!!gesture.menu,scene?.canGoBack)]?.(key)},
    event(type,value) {
      const next=type==='configuration'&&value?JSON.parse(value):undefined
      const route=ui.session_event(type,!!next,next?.dark!=null,next?.dark)
      if(route==='pause'){gesture.cancel();return}
      if(!route)return
      if(next){permissions=next.permissions||permissions;hardware=next}
      repaint();if(route==='configure')post({type:'configuration',dark:ui.session_dark(),permissions})
    },
  }
}
