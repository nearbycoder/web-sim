import { button,describe,el } from './dom'
import {profileId} from './storage.mjs'
import {filePrompt,type Picker} from './ios-picker'
import {webRequest,type WebRequest} from './ios-auth'
import { iosStatus,type StatusHardware } from './ios-status'
import { Paint } from './paint'
import { iosScene,type Scene,type SceneArgs,type Element } from './ios-scene'
import { IOSScroll } from './ios-scroll'
import { IOSGestures } from './ios-gestures'
import { iosMenu,iosPull } from './ios-menu'
import type { Device,Display,Launch,Session } from './types'

async function resource(id:string,part:string) {
  const r=await fetch('/api/ios/'+encodeURIComponent(id)+'/'+part,{headers:{'X-Web-Sim-Runtime':'ios'},cache:'no-store'})
  if(!r.ok)throw new Error('Local iOS build unavailable ('+r.status+'). Install the IPA again.')
  return r
}
const issueLabels={
  unsupported:'iOS API unavailable',runtime:'Web Sim runtime',limit:'Execution limit',
  response:'App response',storage:'App storage',
}
type Report={
  entry:string,guest:string,translatedInstructions:number,blocks:number,calls:number,views:string[],
  services:number,windows:string[],startupMs:number,ms:number,bindings:number,rebases:number,
  oil:{layout:number,hash:number},phase:string
}
type Message=WebRequest|{type:'permission',permission:string}|{type:'events',events:{kind:string}[]}|(Scene & {
  type:'error'|'frame',picker?:Picker,reason?:string,category?:keyof typeof issueLabels,diagnostics:Report,events:{kind:string}[],recoverable?:boolean
})

export function ios(launch:Launch):Session {
  const {app}=launch
  const canvas=document.createElement('canvas')
  launch.mount.append(canvas)
  const worker=new Worker('/ui/ios-worker.js',{name:app.title+' · ARM64'})
  let display=launch.display,scene:Scene|undefined,ready=false,disposed=false,dark=false,paused=false
  let ink:Paint|undefined,details:Report|undefined,anim=0,waiting=0,started=false
  let issue='',storageWarning=''
  const scrolls=new IOSScroll()
  let images:Record<string,string>={}
  const card=el('section')
  let browser:HTMLDialogElement|undefined,picker:{id:number,dialog:HTMLDialogElement}|undefined
  const closePrompts=()=>{
    browser?.close();browser?.remove();browser=undefined
    picker?.dialog.close();picker?.dialog.remove();picker=undefined
  }
  let hardware:StatusHardware|undefined
  let permissions:Record<string,string>={}
  let focus:Element|undefined,inputTimer=0
  const input=el('input',undefined,'guest-text-input')
  input.autocomplete='off'
  launch.mount.append(input)
  function focusField(node:Element) {
    focus=node
    input.setAttribute('aria-label',node.text||'Text')
    input.type=node.kind==='secure'?'password':node.kind==='search'?'search':'text'
    input.value=node.value||''
    input.focus({preventScroll:true})
    repaint()
  }
  function sendInput() {
    clearTimeout(inputTimer)
    inputTimer=0
    if(focus)post({type:'input',id:focus.action,kind:focus.kind,identifier:focus.identifier,placeholder:focus.text,text:input.value})
  }
  function scheduleInput() {
    clearTimeout(inputTimer)
    inputTimer=window.setTimeout(sendInput,110)
    repaint()
  }
  function unfocus(){
    if(inputTimer)sendInput()
    focus=undefined
    input.blur()
    repaint()
  }
  input.oninput=e=>{if(!(e as InputEvent).isComposing)scheduleInput()}
  input.onkeydown=e=>{if(e.key==='Escape'||e.key==='Enter'){e.preventDefault();unfocus()}}
  function report() {
    if(!details)return
    const d=details
    card.replaceChildren(el('h2','WebAssembly'),el('h3',d.guest),describe([
      ['Entry',d.entry],['App startup',d.startupMs+' ms'],['ARM64 blocks',d.blocks.toLocaleString()],
      ['Framework calls',d.calls.toLocaleString()],['Window groups',d.windows.join(', ')],
      ['Oil fixups',(d.bindings+d.rebases).toLocaleString()],['Oil layouts',String(d.oil.layout)],
    ]),el('p',d.views.join(' → ')))
    if(storageWarning)card.append(el('p',storageWarning))
    if(issue)card.append(el('p',issue))
    card.append(button('Clear app data',()=>{
      if(confirm('Remove saved settings, files and sign-in data for '+app.title+' in this tab?')){
        issue='';unfocus();closePrompts();post({type:'clear'})
      }
    },'secondary'))
  }
  const repaint=()=>{
    if(!anim&&!disposed&&!paused)anim=requestAnimationFrame(draw)
  }
  const clock=window.setInterval(repaint,60000)
  const activate=(id:number)=>{unfocus();post({type:'action',id})}
  const back=()=>post({type:'back'})
  const gesture=new IOSGestures({
    controls:()=>ink?.controls||[],scroll:()=>scrolls.position(),repaint,activate,back,
    pan:n=>{scrolls.pan(n);repaint()},
    resizeSheet:expanded=>{scrolls.expanded=expanded;repaint()},
    refresh:()=>post({type:'refresh'}),
  })
  function draw() {
    if(anim)cancelAnimationFrame(anim)
    anim=0
    if(!scene || disposed || paused)return
    const paint=ink=new Paint(canvas,display)
    const args:SceneArgs={paint,scene,images,dark,pressed:gesture.pressed?.label,repaint,activate,back,
      scrolls,scroll:scrolls.position()-gesture.overscroll,sheetOffset:gesture.sheetOffset,swipe:gesture.swipe,row:node=>gesture.rows.set(paint.controls.at(-1)!,node),
      focus:focusField,focused:focus?.action,query:input.value}
    gesture.rows.clear()
    scrolls.rangeChanged=false
    iosScene(args)
    if(scrolls.rangeChanged) {
      args.scroll=scrolls.position()
      gesture.rows.clear()
      paint.controls=[];paint.text=[]
      iosScene(args)
    }
    if(gesture.overscroll)iosPull(args,gesture)
    if(gesture.menu)iosMenu(args,gesture.menu)
    iosStatus(paint,dark,hardware)
    canvas.setAttribute('aria-label',[app.title,...paint.text].join(' · ').slice(0,800))
    launch.frame()
  }
  function failed(reason:string) {
    if(disposed)return
    clearTimeout(waiting)
    worker.terminate()
    launch.error(reason.slice(0,200))
  }
  function post(msg:object,transfer:Transferable[]=[]) {
    clearTimeout(waiting)
    waiting=window.setTimeout(()=>failed('The iOS worker exceeded the execution time limit.'),15000)
    worker.postMessage(msg,transfer)
  }
  function eventMessage(event:{kind:string}) {
    launch.log('ios.'+event.kind,event)
    switch(event.kind) {
      case 'storage.unavailable':
        storageWarning='Browser storage is unavailable. This session will end when you reload.'
        break
      case 'storage.pending':
        storageWarning=('full' in event&&event.full?'Browser storage is full. ':'')+'App changes are unsaved. Keep this tab open while Web Sim retries.'
        break
      case 'storage.saved':
        storageWarning=''
        break
      default:return
    }
    report()
    launch.notice(storageWarning||'App changes saved.')
  }
  worker.onerror=e=>failed(e.message||'The ARM64 worker failed to start.')
  worker.onmessage=({data}:MessageEvent<Message>)=>{
    if(disposed)return
    if(data.type==='events') {
      for(const event of data.events)eventMessage(event)
      return
    }
    clearTimeout(waiting)
    if(data.type==='permission') {
      launch.request(data.permission,granted=>{
        if(!disposed)post({type:'permission',permission:data.permission,granted})
      })
      return
    }
    if(data.type==='authentication'||data.type==='external') {
      browser?.close()
      browser?.remove()
      browser=webRequest(app.title,data,url=>{
        browser=undefined
        if(!disposed&&data.type==='authentication'){
          if(url)launch.notice('Returning to '+app.title+'…')
          post({type:'authentication',id:data.id,url,error:url?undefined:1})
        }
      })
      return
    }
    if(!('events' in data))return
    for (const event of data.events||[]) eventMessage(event)
    if(data.type==='error') {
      gesture.refreshing=false
      clear()
      const category=data.category||'runtime'
      issue=data.reason||'The simulator could not complete this action.'
      launch.log('ios.'+category,issue)
      report()
      if(!data.recoverable) return failed(issue)
      launch.notice(issueLabels[category]+' · '+issue.slice(0,110))
      return
    }
    if(data.picker?.id!==picker?.id) {
      picker?.dialog.close()
      picker?.dialog.remove()
      picker=undefined
      if(data.picker) {
        const id=data.picker.id
        picker={id,dialog:filePrompt(app.title,data.picker,files=>{
          if(!disposed&&picker?.id===id)post({type:'picker',id,files},files.map(file=>file.bytes.buffer))
        })}
      }
    }
    const previous=scene
    scene=data
    scrolls.update(scene,display)
    gesture.frame(scene,previous)
    if(focus){
      const candidates=scene.alert?.elements??scene.tree.filter(p=>(p.sheet||0)===(scene!.tree.at(-1)?.sheet||0)).flatMap(p=>p.elements)
      const field=candidates.find(n=>n.kind===focus?.kind&&(focus?.identifier?n.identifier===focus.identifier:n.text===focus?.text))
      if(field)focus=field
      else unfocus()
    }
    details=data.diagnostics
    if(details.phase==='running')launch.log('ios.frame',details)
    launch.source()
    report()
    draw()
    if(!ready&&details.phase==='running') {ready=true;launch.ready()}
  }
  async function load() {
    const [program,assets]=app.id.startsWith('local-ios-')
      ? await import('./packages').then(f=>f.localProgram(app.id))
      : await Promise.all([resource(app.id,'program').then(r=>r.arrayBuffer()),resource(app.id,'assets').then(r=>r.json())])
    if(disposed)return
    // Older local installs stored only the image dictionary.
    const packed=assets.images&&assets.resources&&typeof assets.images==='object'&&typeof assets.resources==='object'
    const resources=packed?assets.resources:undefined
    const digest=async (data:BufferSource)=>{
      const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',data))
      return [...hash].map(n=>n.toString(16).padStart(2,'0')).join('')
    }
    const [binaryHash,resourceHash]=await Promise.all([
      digest(program),app.hashes?.resources&&resources?digest(new TextEncoder().encode(JSON.stringify(resources))):undefined,
    ])
    if(disposed)return
    if(binaryHash!==app.hashes?.program)throw new Error('The local executable changed. Refresh the library and try again.')
    if(resourceHash!==app.hashes?.resources)throw new Error('The local bundle data changed. Refresh the library and try again.')
    images=packed?assets.images:assets
    started=true
    post({type:'start',program,options:{app,profile:profileId(),bundle:app.bundle,resources,display,tablet:display.pad,dark,permissions}},[program])
  }
  load().catch(e=>failed(String(e)))
  const clear=()=>{gesture.cancel();repaint()}
  return {
    capture:()=>ink?canvas:null,options:()=>card,
    inspect:()=>({...ink?.inspect()||{text:[],controls:[]},description:'iOS ARM64 guest running in WebAssembly · simulated frameworks',execution:details,issue:issue||undefined}),
    dispose(){disposed=true;clearInterval(clock);gesture.cancel();cancelAnimationFrame(anim);clearTimeout(waiting);worker.terminate();canvas.remove();input.remove();clearTimeout(inputTimer);closePrompts()},
    resize(_device:Device,next:Display) {
      const same=display.px===next.px && display.py===next.py && display.width===next.width && display.top===next.top && display.right===next.right
      display=next
      if(same)return
      if(scene)scrolls.update(scene,next)
      clear()
      draw()
      if(started)post({type:'resize',display})
    },
    restart(){issue='';scrolls.reset();clear();closePrompts();post({type:'restart'})},
    touch(action,p) {
      const point={x:p.x*display.width/display.px,y:p.y*display.height/display.py}
      if(action==='down'&&!gesture.menu)scrolls.select(point.x)
      gesture.touch(action,point)
    },
    scroll:(dy,_dx,at)=>{
      if(at&&!gesture.menu)scrolls.select(at.x*display.width/display.px)
      gesture.wheel(dy)
    },cancel:clear,
    text(value) {
      if(!focus)throw new Error('Tap a text field first')
      input.value=value
      sendInput()
      repaint()
    },
    key(key,up) {
      if(up)return
      if(key==='Back'||key==='Escape'){
        if(gesture.dismiss())return
        if(focus)unfocus()
        else if(scene?.canGoBack)back()
        else launch.home()
      }
      if(key==='ArrowDown'||key==='ArrowUp')gesture.wheel(key==='ArrowUp'?-60:60)
    },
    sound(){},
    event(type,value){
      if(type==='pause'){paused=true;gesture.cancel()}
      if(type==='resume'){paused=false;repaint()}
      if(type==='configuration'&&value) {
        const next=JSON.parse(value)
        permissions=next.permissions||permissions
        hardware=next
        repaint()
        if(next.dark!==dark) {
          dark=!!next.dark
          launch.mount.closest('#device')?.classList.toggle('guest-dark',dark)
        }
        if(started)post({type:'configuration',dark,permissions})
      }
    },
  }
}
