import { digest } from '../runtime/digest.mjs'
import { button,describe,el } from './dom'
import {profileId} from './storage.mjs'
import {filePrompt,type Picker} from './file-picker'
import {webRequest,type WebRequest} from './ios-auth'
import { iosStatus,type StatusHardware } from './ios-status'
import { Paint } from './paint'
import { beginWebViewPass, collectWebViewBounds, editorIndex } from './ios-draw'
import { iosScene,Spring,type Scene,type SceneArgs,type Element } from './ios-scene'
import { bundlePictures, scrollViewTarget, sliderTarget, spriteTarget, swipeRowTarget, type SwipeRow, type UIKitScrollView } from './ios-uikit'
import { PencilInput } from './ios-pencil'
import { IOSScroll } from './ios-scroll'
import {fixed,points} from './ios-oil'
import { IOSGestures,FLING_MIN_VELOCITY,stepDeceleration,type Menu } from './ios-gestures'
import { iosMenu,iosPull } from './ios-menu'
import { DatePanel } from './ios-date'
import { iosSheet } from './ios-modal'
import { IOSAudioHost, type AudioCommand } from './ios-audio'
import { IOSWebViewHost, type WebViewDescriptor } from './ios-webview'
import { asyncPictures } from './ios-async-image'
import makeWebIosCore from '../runtime/wasm/web-ios-core.mjs'
import type { Device,Display,Launch,PinchEvent,Point,Session } from './types'

const utf8=new TextEncoder()
const iosCore=makeWebIosCore({})
const iosCells=new Float64Array(iosCore.cells.buffer,iosCore.cells.byteOffset,iosCore.cells.length)
const NAV_STACK_LIMIT=4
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
  services:number,windows:string[],startupMs:number,ms:number,bindings:number,rebases:number,oil:{layout:number,hash:number},phase:string,
  heapBytes?:number,guestBytes?:number,guestCapacityBytes?:number}
type LocalNotice={type:'notification',id:number,epoch:number,title:string,body:string,data?:Record<string,unknown>,
  badge?:number,identifier:string,reply:boolean}|{type:'cancelNotification',id:number,epoch:number,identifiers?:string[]}
type Message=WebRequest|LocalNotice|{type:'permission',permission:string,epoch?:number,token?:number}|
  {type:'audio',command:AudioCommand}|{type:'webViewEval',evals:{evalId:number,webViewId:number,script:string}[]}|
  {type:'hostReply',id:number,handled?:boolean,text?:string,body?:ArrayBuffer,mime?:string}|
  {type:'events',events:{kind:string}[]}|{type:'error',reason?:string,category?:string,events?:{kind:string}[],recoverable?:boolean}|
  (Scene & {type:'frame',epoch?:number,inputAccessoryID?:number,strokeAck?:number,picker?:Picker,webViews?:WebViewDescriptor[],diagnostics:Report,events:{kind:string}[]})

type HostReply={handled?:boolean,text?:string,body?:ArrayBuffer,mime?:string}

export function ios(launch:Launch):Session {
  const {app}=launch,canvas=document.createElement('canvas')
  const worker=new Worker('/ui/ios-worker.js',{name:app.title+' · ARM64'})
  const scrolls=new IOSScroll(),ui=scrolls.ui,layout=new Map<object|number,unknown>()
  ui.session_begin(launch.dark)
  let display=launch.display,scene:(Scene & {epoch?:number})|undefined,ink:Paint|undefined,details:Report|undefined
  let appPaused=false,suspended=false,started=false,spriteContact:{id:number,point:Point}|undefined
  let sliderContact:{id:number,bounds:{x:number,y:number,width:number,height:number}}|undefined
  // A finger moving a table row, then where the row rests until the worker's next frame.
  let rowContact:{row:SwipeRow,start:Point,offset:number,dragging:boolean,closing:boolean}|undefined
  let rowRest:{id:number,offset:number}|undefined
  let uikitScrollContact:{sv:UIKitScrollView,startX:number,startY:number,lastX:number,lastY:number,dragging:boolean}|undefined
  let anim=0,waiting=0,inputTimer=0,spinnerTimer=0,scrollGeoTimer=0,lastScrollZone=-1,issue='',images:Record<string,string>={}
  let bundleImage:SceneArgs['bundleImage']
  let hardware:(StatusHardware & {reduceMotion?:boolean,locale?:string,timeZone?:string,clockMs?:number|null,lowPower?:boolean,biometricsEnrolled?:boolean,biometricsKind?:string})|undefined,permissions:Record<string,string>=launch.permissions??{}
  let browser:HTMLDialogElement|undefined,picker:HTMLDialogElement|undefined,focus:Element|undefined
  let audioHost:IOSAudioHost|undefined,webViewHost:IOSWebViewHost|undefined,lastWebViews:WebViewDescriptor[]=[]
  let nextHostReqId=1
  const pendingHostReplies=new Map<number,(reply:HostReply)=>void>()
  const pendingClears:Array<()=>void>=[]
  function flushPendingClears(){while(pendingClears.length)pendingClears.shift()?.()}
  function flushHostReplies(){
    for(const resolve of pendingHostReplies.values())resolve({})
    pendingHostReplies.clear()
    flushPendingClears()
  }
  function requestWorker(msg:Record<string,unknown>,wait=3000):Promise<HostReply> {
    if(!ui.alive())return Promise.resolve({})
    const id=nextHostReqId++
    return new Promise(resolve=>{
      const timer=window.setTimeout(()=>{
        if(pendingHostReplies.delete(id))resolve({})
      },wait)
      pendingHostReplies.set(id,reply=>{
        clearTimeout(timer)
        resolve(reply)
      })
      worker.postMessage({...msg,id})
    })
  }
  const remoteImages=asyncPictures(url=>requestWorker({type:'asyncImage',url},35000),()=>repaint())
  let lastAria:string|undefined,lastReport='',resetCanvas:(()=>void)|undefined
  const menuSpring=new Spring(1,520,32),sheetSpring=new Spring(1,380,36)
  const alertSpring=new Spring(1,540,34),navSpring=new Spring(1,360,38)
  const bounceSpring=new Spring(0,360,38,0.2),sheetOffsetSpring=new Spring(0,380,39,0.25)
  let lastMenu:Menu|undefined,closingMenu:Menu|undefined
  let closingSheet:{scene:Scene,depth:number}|undefined
  let navCanvas:HTMLCanvasElement|undefined,popCanvas:HTMLCanvasElement|undefined,edgeOutgoingCanvas:HTMLCanvasElement|undefined
  const navStack:HTMLCanvasElement[]=[]
  let navDir=0,lastFrameTime=0,scrollVelocity=0
  let edgeBackMode:'none'|'drag'|'commit'|'cancel'='none',edgeBackCommittedFrame=false,sheetDismissing=false
  const reduceMotion=()=>!!hardware?.reduceMotion||typeof requestAnimationFrame!=='function'||
    (typeof window!=='undefined'&&!!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)
  const maxSheet=(s?:Scene)=>s?s.tree.reduce((d,p)=>iosCore.max_sheet_depth(d,p.sheet||0),0):0
  const navRank=(s:Scene)=>iosCore.nav_rank(!!s.canGoBack,s.tree.filter(p=>!p.sheet&&!p.owner&&p.direct).length)
  function stopScrollPhysics() {
    scrollVelocity=0
    bounceSpring.snap(0)
    scrolls.bounce=0
  }
  function resetTransitions() {
    clearTimeout(spinnerTimer);spinnerTimer=0;lastFrameTime=0
    menuSpring.snap(1);sheetSpring.snap(1);alertSpring.snap(1);navSpring.snap(1)
    bounceSpring.snap(0);sheetOffsetSpring.snap(0)
    scrollVelocity=0;scrolls.bounce=0
    closingMenu=closingSheet=undefined;navDir=0
    edgeBackMode='none';edgeBackCommittedFrame=false;sheetDismissing=false
    navStack.length=0
  }
  function captureCanvas(reuse?:HTMLCanvasElement):HTMLCanvasElement|undefined {
    if(typeof HTMLCanvasElement==='undefined'||!(canvas instanceof HTMLCanvasElement)||!canvas.width||!canvas.height)return undefined
    const target=reuse??document.createElement('canvas')
    if(target.width!==canvas.width||target.height!==canvas.height){target.width=canvas.width;target.height=canvas.height}
    const nc=target.getContext('2d')
    if(!nc)return undefined
    nc.setTransform(1,0,0,1,0,0);nc.clearRect(0,0,target.width,target.height);nc.drawImage(canvas,0,0)
    return target
  }
  const card=el('section'),input=el('input',undefined,'guest-text-input'),area=el('textarea',undefined,'guest-text-input')
  input.autocomplete=area.autocomplete='off'
  let fieldEl:HTMLInputElement|HTMLTextAreaElement=input
  let accessoryDraft:string|undefined
  let keyboardObserver:ResizeObserver|undefined,keyboardHeight=0,revealFocus=false
  launch.mount.append(canvas,input,area)
  const closePrompts=()=>{date.reset();browser?.close();browser?.remove();browser=undefined;picker?.close();picker?.remove();picker=undefined}
  const geometry=(m:Display)=>ui.display_update(fixed(m.px),fixed(m.py),fixed(m.width),fixed(m.height),fixed(m.left),
    fixed(m.top),fixed(m.right),fixed(m.bottom),fixed(m.scale),fixed(m.radius),
    iosCore.display_flags(!!m.pad,!!m.landscape,!!m.open,!!m.rotated))
  geometry(display)

  // The shell and the canvas use the same logical points before device
  // zoom. Only observe a live input, never read layout in the draw loop.
  function stopKeyboardObservation(){
    keyboardObserver?.disconnect()
    keyboardObserver=undefined
    keyboardHeight=0
    revealFocus=false
  }
  function observeKeyboard(){
    if(!focus||suspended||keyboardObserver||typeof ResizeObserver==='undefined')return
    const keyboard=document.getElementById?.('ios-soft-keyboard')
    if(!keyboard)return
    const observer=new ResizeObserver(([entry])=>{
      if(!entry||keyboardObserver!==observer)return
      const height=keyboard.hidden?0:(entry.borderBoxSize?.[0]?.blockSize??keyboard.offsetHeight)
      if(height===keyboardHeight)return
      keyboardHeight=height
      revealFocus=height>0
      repaint()
    })
    keyboardObserver=observer
    observer.observe(keyboard,{box:'border-box'})
  }
  function focusField(node:Element) {
    if(node.kind==='datepicker'){
      if(scene&&(scene.epoch===undefined||ui.valid_epoch(scene.epoch))&&date.open(node,scene)){unfocus();clear()}
      return
    }
    if(!node.action||focus?.action!==node.action){
      sendInput();focus=node;accessoryDraft=undefined
      const mode=ui.input_mode(node.kind,!!node.identifier,!!scene?.alert,!!node.multiline)
      const next=mode==='textarea'?area:input
      if(fieldEl!==next){fieldEl.value='';fieldEl.blur();fieldEl=next}
      if(mode!=='textarea')input.type=mode
      fieldEl.setAttribute('aria-label',node.text||'Text')
      fieldEl.value=node.value||''
    }
    const tap=gesture.tapPoint,editor=layout.get(node)
    if(tap&&editor&&ink&&fieldEl===area&&area.setSelectionRange){
      const index=editorIndex(ink,editor,tap.x,tap.y)
      area.setSelectionRange(index,index)
    }
    revealFocus=true
    fieldEl.focus({preventScroll:true});observeKeyboard();repaint()
  }
  area.addEventListener('selectionchange',()=>{if(focus&&fieldEl===area)repaint()})
  function sendInput(explicit=false,submit=false) {
    clearTimeout(inputTimer)
    if(ui.input_flush(explicit||submit)&&focus)
      post({type:'input',id:focus.action,kind:focus.kind,identifier:focus.identifier,placeholder:focus.text,text:fieldEl.value,...(submit?{submit:true}:{})})
  }
  function unfocus(discard=false){
    if(discard)clearTimeout(inputTimer);else sendInput()
    if(!discard&&focus?.selectedRange&&fieldEl===area){
      const location=area.selectionStart,length=area.selectionEnd-location
      worker.postMessage({type:'selection',epoch:ui.session_epoch(),id:focus.action,selectedRange:{location,length}})
    }
    stopKeyboardObservation()
    ui.input_blur();focus=undefined;accessoryDraft=undefined;fieldEl.value='';fieldEl.blur();repaint()
  }
  function restoreFocus(next:Scene,inputAccessoryID?:number) {
    const current=focus
    if(!current)return
    if(!ui.input_scope(!!next.alert))return unfocus(true)
    let field:Element|undefined
    const consider=(n:Element)=>{if(ui.input_candidate(n.kind===current.kind,n.identifier===current.identifier,n.text===current.text,
      n.action===current.action,!!n.action,n.hidden,n.disabled))field=n}
    if(next.alert)next.alert.elements.forEach(consider)
    else for(const p of next.tree)if(ui.input_page(p.sheet||0,!!p.owner||p.columnWidth===0))p.elements.forEach(consider)
    if(!ui.input_chosen()||!field)return unfocus(true)
    focus=field
    const reply=ui.accessory_response(inputAccessoryID||0,accessoryDraft===fieldEl.value,!!field.resignedFirstResponder)
    if(!reply)return
    if(reply===2)return unfocus(true)
    fieldEl.value=field.value||''
    const range=field.selectedRange
    if(range)fieldEl.setSelectionRange(range.location,range.location+range.length)
    fieldEl.focus({preventScroll:true});accessoryDraft=undefined
  }
  input.oninput=area.oninput=e=>{
    clearTimeout(inputTimer)
    if(fieldEl===area)revealFocus=true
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
  const date=new DatePanel(repaint,(node,text)=>post({
    type:'input',id:node.action,kind:node.kind,identifier:node.identifier,placeholder:node.text,text
  }))
  const clock=window.setInterval(repaint,ui.status_interval())
  const activate=(id:number)=>{
    if(focus?.inputAccessoryView?.some(button=>button.action===id||button.menu?.some(option=>option.action===id))){
      sendInput()
      const location=fieldEl.selectionStart??fieldEl.value.length,length=(fieldEl.selectionEnd??location)-location
      accessoryDraft=fieldEl.value;ui.accessory_request(id)
      post({type:'action',id,inputAccessory:{id:focus.action,selectedRange:{location,length}}})
    }else{unfocus();post({type:'action',id})}
  },back=()=>post({type:'back'})
  function scheduleScrollGeometry() {
    if(!scene)return
    const max=scrolls.max()
    if(max<=0)return
    clearTimeout(scrollGeoTimer)
    scrollGeoTimer=window.setTimeout(()=>{
      scrollGeoTimer=0
      if(!scene)return
      const y=scrolls.position(),m=scrolls.max()
      if(m<=0)return
      const zone=iosCore.scroll_zone(y,m)
      if(!iosCore.scroll_zone_should_emit(lastScrollZone,zone))return
      lastScrollZone=zone
      worker.postMessage({type:'scrollGeometry',geometry:{offsetX:0,offsetY:y,contentWidth:display.width,
        contentHeight:iosCore.scroll_content_height(m,display.height),containerWidth:display.width,
        containerHeight:display.height,phase:'idle'}})
    },iosCore.scroll_geometry_debounce_ms())
  }
  const gesture=new IOSGestures({
    controls:()=>ink?.controls||[],scroll:()=>scrolls.position(),repaint,activate,back,
    pan:(n,options)=>{
      scrollVelocity=0
      bounceSpring.snap(0)
      const allowBounce=!!options?.bounce&&!scene?.alert
      const allowTopBounce=allowBounce&&gesture.overscroll===0
      scrolls.pan(n,allowBounce?{bounce:true,dimension:display.height,allowTopBounce}:undefined)
      scheduleScrollGeometry();repaint()
    },
    resizeSheet:expanded=>{scrolls.expanded=expanded;revealFocus=!!focus;repaint()},refresh:id=>post({type:'refresh',id}),
    scrubSlider:(id,ratio)=>{worker.postMessage({type:'slider',id,ratio,epoch:ui.session_epoch()})},
    onTouchDown:()=>{
      scrollVelocity=0
      if(bounceSpring.active||scrolls.bounce!==0){bounceSpring.snap(0);scrolls.bounce=0}
      if(sheetOffsetSpring.active)sheetOffsetSpring.snap(0)
      if(edgeBackMode==='cancel'){edgeBackMode='none';navSpring.snap(1)}
    },
    onPanEnd:(velocityY,editor=false)=>{
      const reduced=reduceMotion()
      if(scrolls.bounce!==0){
        scrollVelocity=0
        if(reduced){bounceSpring.snap(0);scrolls.bounce=0}
        else bounceSpring.to(0,false,scrolls.bounce,360,38)
        repaint();return
      }
      const fling=!reduced&&!scene?.alert&&Math.abs(velocityY)>FLING_MIN_VELOCITY
      if(ui.editor_momentum(editor&&fling,fixed(velocityY))){scrollVelocity=velocityY;repaint();return}
      const max=scrolls.max()
      if(fling&&!editor&&max>0){
        const pos=scrolls.position()
        if((velocityY>0&&pos<max)||(velocityY<0&&pos>0)){
          scrollVelocity=velocityY
          repaint()
        }
      }
    },
    onSheetRelease:(action,offset,velocityY)=>{
      const reduced=reduceMotion()
      const actionCode=action==='dismiss'?3:action==='expand'?1:action==='collapse'?2:0
      const active=iosCore.sheet_release_geometry(display.width,display.height,display.left,display.right,
        display.top,display.bottom,keyboardHeight,offset,velocityY,actionCode)
      const clampedVy=iosCells[0]!,startProgress=iosCells[2]!,dismissVelocity=iosCells[3]!,from=iosCells[5]!
      if(action==='dismiss'){
        sheetOffsetSpring.snap(0)
        if(reduced){sheetDismissing=false;sheetSpring.snap(1)}
        else{
          sheetDismissing=true
          sheetSpring.to(0,false,startProgress,420,40)
          sheetSpring.velocity=dismissVelocity
        }
        repaint();return
      }
      sheetDismissing=false
      if(reduced){sheetOffsetSpring.snap(0);repaint();return}
      if(active){
        sheetOffsetSpring.to(0,false,from,380,39)
        sheetOffsetSpring.velocity=clampedVy
      }else{
        sheetOffsetSpring.snap(0)
      }
      repaint()
    },
    canEdgeBack:()=>!!scene?.canGoBack&&!scene.alert&&maxSheet(scene)===0,
    viewportWidth:()=>display.width,
    onEdgeBackStart:()=>{
      stopScrollPhysics();navDir=0
      edgeBackMode='drag';edgeBackCommittedFrame=false
      edgeOutgoingCanvas=captureCanvas(edgeOutgoingCanvas)
    },
    onEdgeBackEnd:(commit,progress,velocityX)=>{
      const reduced=reduceMotion()
      if(commit){
        if(reduced){
          edgeBackMode='none';edgeBackCommittedFrame=false
          navStack.pop();navSpring.snap(1);back();repaint();return
        }
        edgeBackMode='commit';edgeBackCommittedFrame=false
        navSpring.to(1,false,progress,360,38)
        navSpring.velocity=iosCore.edge_back_velocity(velocityX,display.width,true)
        back();repaint()
      }else{
        if(reduced){edgeBackMode='none';navSpring.snap(1);repaint();return}
        edgeBackMode='cancel'
        navSpring.to(0,false,progress,360,38)
        navSpring.velocity=iosCore.edge_back_velocity(velocityX,display.width,false)
        repaint()
      }
    },
  },scrolls.ui)
  const pencil=new PencilInput(ui,s=>post({type:'stroke',epoch:ui.session_epoch(),...s}),repaint)
  function sendSpriteTouch(action:'down'|'move'|'up'|'cancel',point:Point) {
    if(action==='down') {
      if(spriteContact)sendSpriteTouch('cancel',spriteContact.point)
      if(!scene||gesture.menu||scene.tree.at(-1)?.framework!=='UIKit'||scene.epoch!==ui.session_epoch())return false
      const id=spriteTarget(scene,point)
      if(!id)return false
      gesture.cancel()
      spriteContact={id,point}
    }
    if(!spriteContact)return false
    spriteContact.point=point
    worker.postMessage({type:'touch',id:spriteContact.id,action,...point,epoch:ui.session_epoch()})
    if(action==='up'||action==='cancel')spriteContact=undefined
    return true
  }
  function sendSliderTouch(action:'down'|'move'|'up'|'cancel',point:Point) {
    if(action==='down') {
      sliderContact=undefined
      if(!scene||gesture.menu||scene.alert||picker||scene.tree.at(-1)?.framework!=='UIKit'||scene.epoch!==ui.session_epoch())return false
      const hit=sliderTarget(scene,point)
      if(!hit)return false
      gesture.cancel()
      sliderContact=hit
    }
    if(!sliderContact)return false
    const b=sliderContact.bounds
    const ratio=iosCore.slider_ratio(point.x,b.x,b.width)
    if(action!=='cancel') {
      worker.postMessage({type:'slider',id:sliderContact.id,ratio,epoch:ui.session_epoch()})
    }
    if(action==='up'||action==='cancel')sliderContact=undefined
    return true
  }
  function syncWebViews() {
    if(!lastWebViews.length&&!webViewHost)return
    webViewHost??=new IOSWebViewHost({
      mount:launch.mount,
      onScriptMessage:(webViewId,handler,body)=>worker.postMessage({type:'webViewMessage',webViewId,handler,body}),
      onNavigation:(webViewId,event)=>worker.postMessage({type:'webViewNavigation',webViewId,event}),
      onEvalResult:(evalId,value,error)=>worker.postMessage({type:'webViewEvalResult',evalId,value,error}),
    })
    const layoutBounds=collectWebViewBounds()
    const dark=ui.session_dark()
    const sheetDepth=maxSheet(scene)
    const modalCovered=iosCore.webview_modal_covered(!!scene?.alert,!!gesture.menu,!!closingMenu,!!date.active,
      !!picker,!!browser,!!closingSheet,!!navDir,edgeBackMode!=='none')
    const resolved=lastWebViews.map(d=>{
      if(d.offscreen) {
        const bw=iosCore.webview_offscreen_width(d.bounds?.width||0)
        const bh=iosCore.webview_offscreen_height(d.bounds?.height||0)
        return {...d,bounds:{x:0,y:0,width:bw,height:bh},hidden:false,offscreen:true,dark}
      }
      if(d.swiftUI||layoutBounds.has(d.id)) {
        const r=layoutBounds.get(d.id)
        const bounds=r??{x:0,y:0,width:0,height:0}
        const hidden=iosCore.webview_layout_hidden(modalCovered,!!r,bounds.width,bounds.height)
        return {...d,bounds,hidden,dark}
      }
      iosCore.webview_bounds_geometry(d.bounds.x,d.bounds.y,d.bounds.width,d.bounds.height,display.width,display.height)
      const bounds={x:iosCells[0]!,y:iosCells[1]!,width:iosCells[4]!,height:iosCells[5]!}
      const hidden=iosCore.webview_host_hidden(modalCovered,sheetDepth,bounds.width,bounds.height)
      return {...d,bounds,hidden,dark}
    })
    webViewHost.sync(resolved,display)
  }
  function postUIKitScroll(sv:UIKitScrollView,dx:number,dy:number,at?:Point,phase:'interacting'|'idle'='interacting') {
    iosCore.uikit_scroll_geometry(sv.contentOffset?.x||0,sv.contentOffset?.y||0,dx,dy,
      sv.contentSize?.width||0,sv.contentSize?.height||0,sv.bounds?.width||0,sv.bounds?.height||0)
    const nextX=iosCells[2]!,nextY=iosCells[3]!
    if(sv.contentOffset){sv.contentOffset.x=nextX;sv.contentOffset.y=nextY}
    worker.postMessage({
      type:'scrollGeometry',
      geometry:{
        viewId:sv.id,deltaX:dx,deltaY:dy,offsetX:nextX,offsetY:nextY,
        contentWidth:sv.contentSize?.width||0,contentHeight:sv.contentSize?.height||0,
        containerWidth:sv.bounds?.width||0,containerHeight:sv.bounds?.height||0,
        ...(at?{x:at.x,y:at.y}:{}),phase,
      },
    })
  }
  function sendRowSwipeTouch(action:'down'|'move'|'up'|'cancel',point:Point):boolean {
    if(action==='down') {
      rowContact=undefined
      if(!scene||gesture.menu||scene.alert||picker||scene.tree.at(-1)?.framework!=='UIKit'||scene.epoch!==ui.session_epoch())return false
      const row=swipeRowTarget(scene,point)
      if(!row)return false
      const b=row.bounds,onActions=iosCore.row_swipe_on_actions(point.x,point.y,b.x,b.y,b.width,b.height,row.total)
      // A touch anywhere else closes the open row and does nothing more.
      const closing=row.open&&!onActions
      rowContact={row,start:point,offset:row.open?row.total:0,dragging:false,closing}
      if(closing){gesture.cancel();settleRow(row,false)}
      return closing
    }
    const contact=rowContact
    if(!contact)return false
    const {row,start}=contact,ended=action==='up'||action==='cancel'
    if(ended)rowContact=undefined
    if(contact.closing)return true
    if(!contact.dragging) {
      if(ended)return false
      const dx=point.x-start.x,dy=point.y-start.y
      if(!iosCore.row_swipe_distance_ok(dx,dy))return false
      if(!iosCore.row_swipe_direction_ok(dx,dy,row.open)){rowContact=undefined;return false}
      contact.dragging=true;uikitScrollContact=undefined;gesture.cancel()
    }
    contact.offset=iosCore.row_swipe_offset(start.x,point.x,row.bounds.width,row.total,row.open)
    if(action==='cancel')settleRow(row,row.open)
    else if(action==='up') {
      if(iosCore.row_swipe_full_action(contact.offset,row.bounds.width,!!row.full)){settleRow(row,false);activate(row.full!)}
      else settleRow(row,iosCore.row_swipe_should_open(contact.offset,row.bounds.width,row.total,!!row.full))
    }
    repaint()
    return true
  }
  function settleRow(row:SwipeRow,open:boolean) {
    rowRest={id:row.id,offset:open?row.total:0}
    if(open!==row.open)worker.postMessage({type:'rowSwipe',id:row.id,revealed:open,epoch:ui.session_epoch()})
    repaint()
  }
  function sendUIKitScrollTouch(action:'down'|'move'|'up'|'cancel',point:Point):boolean {
    if(action==='down') {
      uikitScrollContact=undefined
      if(!scene||gesture.menu||scene.alert||picker||scene.tree.at(-1)?.framework!=='UIKit'||scene.epoch!==ui.session_epoch())return false
      const sv=scrollViewTarget(scene,point)
      if(!sv)return false
      uikitScrollContact={sv,startX:point.x,startY:point.y,lastX:point.x,lastY:point.y,dragging:false}
      return false
    }
    if(!uikitScrollContact)return false
    if(action==='move') {
      const dist=Math.hypot(point.x-uikitScrollContact.startX,point.y-uikitScrollContact.startY)
      if(!uikitScrollContact.dragging&&dist>=6) {
        uikitScrollContact.dragging=true
        gesture.cancel()
      }
      if(uikitScrollContact.dragging) {
        const dx=uikitScrollContact.lastX-point.x,dy=uikitScrollContact.lastY-point.y
        uikitScrollContact.lastX=point.x;uikitScrollContact.lastY=point.y
        postUIKitScroll(uikitScrollContact.sv,dx,dy,point,'interacting')
        return true
      }
      return false
    }
    const wasDragging=uikitScrollContact.dragging
    const sv=uikitScrollContact.sv
    uikitScrollContact=undefined
    if(wasDragging) {
      postUIKitScroll(sv,0,0,point,'idle')
      return true
    }
    return false
  }
  function visibility() {
    const pause=appPaused||!!document.hidden
    if(!ui.alive()||pause===suspended)return
    suspended=pause
    const type=pause?'pause':'resume'
    ui.session_event(type,false,false,false)
    if(pause){gesture.cancel();pencil.cancel();date.cancel();spriteContact=undefined;sliderContact=undefined;uikitScrollContact=rowContact=rowRest=undefined;stopKeyboardObservation()}
    else observeKeyboard()
    if(started)worker.postMessage({type})
    if(!pause)repaint()
  }
  document.addEventListener?.('visibilitychange',visibility)
  visibility()
  const clear=()=>{
    pencil.cancel();date.cancel();sliderContact=undefined;uikitScrollContact=rowContact=rowRest=undefined
    if(spriteContact)sendSpriteTouch('cancel',spriteContact.point)
    stopScrollPhysics();if(edgeBackMode==='drag'){edgeBackMode='none';edgeBackCommittedFrame=false}gesture.cancel();repaint()
  }
  function draw() {
    if(anim)cancelAnimationFrame(anim)
    anim=0
    if(spinnerTimer){clearTimeout(spinnerTimer);spinnerTimer=0}
    if(!ui.begin_frame()||!scene)return
    if(!ink||ink.m!==display){
      resetCanvas?.();ink=new Paint(canvas,display);resetCanvas??=cacheCanvas(ink.ctx)
    }else{
      ink.controls=[];ink.text=[]
      resetCanvas?.();ink.invalidate()
      const c=ink.ctx
      c.setTransform(iosCore.display_scale_x(display.px,display.width),0,0,
        iosCore.display_scale_y(display.py,display.height),0,0)
      c.clearRect(0,0,display.width,display.height)
      c.textBaseline='middle';c.globalAlpha=1;c.shadowBlur=0;c.shadowOffsetY=0;c.shadowColor='rgba(0, 0, 0, 0)'
    }
    const reduced=reduceMotion()
    const now=typeof performance!=='undefined'?performance.now():Date.now()
    const dt=lastFrameTime?(now-lastFrameTime)/1000:1/60
    lastFrameTime=now
    if(gesture.menu&&!lastMenu){
      closingMenu=undefined;menuSpring.to(1,reduced,0,520,32)
    }else if(!gesture.menu&&lastMenu){
      if(!reduced){closingMenu=lastMenu;menuSpring.to(0,false,Math.max(0.05,menuSpring.value),620,48)}
      else{closingMenu=undefined;menuSpring.snap(1)}
    }
    lastMenu=gesture.menu
    if(scrollVelocity!==0){
      if(reduced||scene.alert){scrollVelocity=0}
      else{
        const step=stepDeceleration(scrollVelocity,dt)
        const editor=ui.editor_step(fixed(step.delta),step.active)
        const pos=scrolls.position(),max=scrolls.max(),next=pos+step.delta
        if(editor)scrollVelocity=editor===2?step.velocity:0
        else if(next<=0){scrolls.pan(0);scrollVelocity=0;scheduleScrollGeometry()}
        else if(next>=max){scrolls.pan(max);scrollVelocity=0;scheduleScrollGeometry()}
        else{
          scrolls.pan(next)
          scrollVelocity=step.active?step.velocity:0
          if(!step.active)scheduleScrollGeometry()
        }
      }
    }
    if(bounceSpring.active){
      if(reduced){bounceSpring.snap(0);scrolls.bounce=0}
      else{bounceSpring.step(dt);scrolls.bounce=bounceSpring.value}
    }
    menuSpring.step(dt);sheetSpring.step(dt);alertSpring.step(dt);navSpring.step(dt);sheetOffsetSpring.step(dt)
    if(!menuSpring.active&&closingMenu)closingMenu=undefined
    if(!sheetSpring.active&&closingSheet)closingSheet=undefined
    if(!sheetSpring.active&&sheetDismissing){sheetDismissing=false;sheetSpring.snap(1)}
    if(!navSpring.active){
      navDir=0
      if(edgeBackMode==='commit'||edgeBackMode==='cancel'){edgeBackMode='none';edgeBackCommittedFrame=false;navSpring.snap(1)}
    }
    let spinnerActive=false
    const paint=ink,dark=ui.session_dark()
    const sheetDepth=maxSheet(scene)
    let revealScroll:number|undefined
    const args:SceneArgs={paint,scene,layout,images,bundleImage,asyncImage:remoteImages.get,dark,pressed:gesture.pressed?.label,repaint,pencil,
      keyboardHeight,revealFocus:revealFocus?offset=>{revealScroll=offset}:undefined,
      selectionStart:area.selectionStart,selectionEnd:area.selectionEnd,
      animate:()=>{if(!reduced)spinnerActive=true},activate,back,
      scrolls,scroll:points(ui.frame_scroll(false))+scrolls.bounce,sheetOffset:gesture.sheetOffset||sheetOffsetSpring.value,
      sheetProgress:sheetDepth>0&&!closingSheet?sheetSpring.value:1,
      alertProgress:scene.alert?alertSpring.value:1,swipe:gesture.swipe,tableRow:rowContact?.dragging?{id:rowContact.row.id,offset:rowContact.offset}:rowRest,
      row:node=>gesture.rows.set(paint.controls.at(-1)!,node),direction:rtl=>{gesture.rtl=rtl&&args.scene.tree.at(-1)?.framework!=='UIKit'},refreshArea:gesture.refreshArea,accessory:gesture,focus:focusField,focused:focus?.action,query:fieldEl.value}
    const paintCurrentScene=()=>{
      beginWebViewPass()
      gesture.beginPaint();pencil.begin();scrolls.rangeChanged=false
      const previousTarget=scrolls.targetSequence
      iosScene(args)
      if(scrolls.targetSequence!==previousTarget){
        stopScrollPhysics()
        scheduleScrollGeometry()
      }
      // The first pass installs the new scroll limits. Reveal only on an
      // input or geometry change, leaving subsequent user scrolling alone.
      revealFocus=false
      args.revealFocus=undefined
      if(revealScroll!==undefined){scrolls.pan(revealScroll);scrolls.rangeChanged=true}
      if(scrolls.rangeChanged){beginWebViewPass();args.scroll=points(ui.frame_scroll(true))+scrolls.bounce;gesture.beginPaint();pencil.begin();paint.controls=[];paint.text=[];iosScene(args)}
    }
    // Pages arrive from the trailing edge: the left one in a right-to-left scene.
    const side=iosCore.edge_side(gesture.rtl)
    const renderInteractiveBack=(progress:number,popped:boolean)=>{
      const p=iosCore.edge_back_progress(progress),W=display.width,H=display.height,c=paint.ctx
      const sx=p*W*side,parallax=iosCore.nav_parallax_offset(W,p)
      const dimAlpha=iosCore.nav_dim_alpha(p).toFixed(3),shadowAlpha=iosCore.nav_shadow_alpha(p).toFixed(3)
      if(popped){
        paint.save()
        c.translate(-parallax*side,0)
        paintCurrentScene()
        paint.box(0,0,W,H,0,'rgba(0,0,0,'+dimAlpha+')')
        paint.restore()
        if(edgeOutgoingCanvas){
          paint.save()
          c.shadowBlur=18*display.scale;c.shadowOffsetX=-4*side*display.scale;c.shadowColor='rgba(0,0,0,'+shadowAlpha+')'
          c.drawImage(edgeOutgoingCanvas,sx,0,W,H)
          paint.restore()
        }
      }else{
        const prevSnap=navStack.at(-1)
        paint.save()
        c.translate(-parallax*side,0)
        if(prevSnap)c.drawImage(prevSnap,0,0,W,H)
        else paint.box(0,0,W,H,0,dark?'#000000':'#f2f2f7')
        paint.box(0,0,W,H,0,'rgba(0,0,0,'+dimAlpha+')')
        paint.restore()
        paint.save()
        c.shadowBlur=18*display.scale;c.shadowOffsetX=-4*side*display.scale;c.shadowColor='rgba(0,0,0,'+shadowAlpha+')'
        paint.box(sx,0,W,H,0,dark?'#121212':'#fcfcfd')
        paint.restore()
        paint.save()
        c.beginPath();c.rect(sx,0,W,H);c.clip()
        c.translate(sx,0)
        paintCurrentScene()
        paint.restore()
      }
    }
    if(gesture.edgeBackActive&&edgeBackMode==='drag'){
      renderInteractiveBack(gesture.edgeBackProgress,false)
    }else if(edgeBackMode==='cancel'||edgeBackMode==='commit'){
      renderInteractiveBack(navSpring.value,edgeBackMode==='commit'&&edgeBackCommittedFrame)
    }else if(navDir&&navCanvas&&navSpring.value<0.999){
      const t=iosCore.edge_back_progress(navSpring.value),W=display.width,H=display.height,c=paint.ctx
      if(navDir>0){
        paint.save()
        c.translate(-iosCore.nav_parallax_offset(W,1-t)*side,0)
        c.drawImage(navCanvas,0,0,W,H)
        paint.box(0,0,W,H,0,'rgba(0,0,0,'+iosCore.nav_forward_alpha(t).toFixed(3)+')')
        paint.restore()
        const sx=(1-t)*W*side
        paint.save()
        c.shadowBlur=18*display.scale;c.shadowOffsetX=-4*side*display.scale;c.shadowColor='rgba(0,0,0,0.28)'
        paint.box(sx,0,W,H,0,dark?'#121212':'#fcfcfd')
        paint.restore()
        paint.save()
        c.beginPath();c.rect(sx,0,W,H);c.clip()
        c.translate(sx,0)
        paintCurrentScene()
        paint.restore()
      }else{
        paint.save()
        c.translate(-iosCore.nav_parallax_offset(W,t)*side,0)
        paintCurrentScene()
        paint.box(0,0,W,H,0,'rgba(0,0,0,'+(0.16*(1-t)).toFixed(3)+')')
        paint.restore()
        const sx=t*W*side
        paint.save()
        c.shadowBlur=18*display.scale;c.shadowOffsetX=-4*side*display.scale;c.shadowColor='rgba(0,0,0,0.28)'
        c.drawImage(navCanvas,sx,0,W,H)
        paint.restore()
      }
    }else{
      paintCurrentScene()
    }
    if(closingSheet&&sheetSpring.value>0.01){
      const savedControls=paint.controls.slice(),savedText=paint.text.slice()
      iosSheet({...args,pencil:undefined,scene:closingSheet.scene,scroll:0,sheetOffset:0,sheetProgress:sheetSpring.value},closingSheet.depth)
      paint.controls=savedControls;paint.text=savedText
    }
    if(gesture.overscroll)iosPull(args,gesture)
    if(gesture.menu)iosMenu(args,gesture.menu,menuSpring.value,true)
    else if(closingMenu&&menuSpring.value>0.01)iosMenu(args,closingMenu,menuSpring.value,false)
    date.draw(args)
    pencil.end(paint)
    iosStatus(paint,dark,hardware)
    syncWebViews()
    const aria=iosCore.a11y_snapshot_default(app.title,paint.text.join('\0'))
    if(aria!==lastAria){lastAria=aria;canvas.setAttribute('aria-label',aria)}
    launch.frame()
    const springActive=menuSpring.active||sheetSpring.active||alertSpring.active||navSpring.active||bounceSpring.active||sheetOffsetSpring.active||scrollVelocity!==0
    if(springActive)repaint()
    else if(spinnerActive)spinnerTimer=window.setTimeout(repaint,70)
    else lastFrameTime=0
  }
  function stop(){
    pencil.reset()
    document.removeEventListener?.('visibilitychange',visibility)
    stopKeyboardObservation()
    started=false;spriteContact=undefined;sliderContact=undefined;uikitScrollContact=rowContact=rowRest=undefined
    clearInterval(clock);clearTimeout(waiting);clearTimeout(inputTimer);clearTimeout(spinnerTimer);clearTimeout(scrollGeoTimer);cancelAnimationFrame(anim)
    spinnerTimer=scrollGeoTimer=0;gesture.cancel();void audioHost?.dispose();audioHost=undefined;webViewHost?.dispose();webViewHost=undefined;lastWebViews=[]
    remoteImages.clear();flushHostReplies()
    worker.terminate();input.value=area.value='';closePrompts()
  }
  function failed(reason:string){if(ui.session_fail()){stop();launch.error(reason.slice(0,200))}}
  function post(msg:object,transfer:Transferable[]=[]) {
    const delay=ui.worker_timeout()
    if(!delay)return
    clearTimeout(waiting)
    waiting=window.setTimeout(()=>failed(ui.session_message('timeout')),delay)
    worker.postMessage(msg,transfer)
  }
  let authPending=false
  function eventMessage(event:{kind:string}) {
    if(event.kind==='biometrics.prompt')authPending=true
    else if(event.kind==='biometrics.result'||event.kind==='biometrics.dismiss')authPending=false
    launch.log('ios.'+event.kind,event)
    if(ui.record_storage(event.kind,'full' in event&&!!event.full)){report();launch.notice(ui.storage_warning()||ui.session_message('saved'))}
  }
  function reset(clearData=false):boolean {
    const type=ui.session_reset(clearData)
    if(!type)return false
    remoteImages.clear();if(authPending){authPending=false;launch.log('ios.biometrics.dismiss',null)}
    scrolls.reset()
    pencil.reset();spriteContact=undefined;sliderContact=undefined;uikitScrollContact=rowContact=rowRest=undefined;clearTimeout(scrollGeoTimer);scrollGeoTimer=0;lastScrollZone=-1
    issue='';resetTransitions();unfocus(true);gesture.cancel();lastMenu=undefined;closePrompts();post({type,epoch:ui.session_epoch()})
    return true
  }
  worker.onerror=e=>failed(e.message||ui.session_message('worker'))
  worker.onmessage=({data}:MessageEvent<Message>)=>{
    const direct=iosCore.host_message_code(typeof data.type==='string'?data.type:'')
    if(direct===1&&data.type==='audio') {
      audioHost??=new IOSAudioHost({onEnded:(id,success)=>worker.postMessage({type:'audioEnded',id,success})})
      void audioHost.handle(data.command)
      return
    }
    if(direct===2&&data.type==='webViewEval') {
      for(const item of data.evals)webViewHost?.evaluateJavaScript(item.webViewId,item.evalId,item.script)
      return
    }
    if(direct===3&&data.type==='hostReply') {
      const resolve=pendingHostReplies.get(data.id)
      if(resolve){pendingHostReplies.delete(data.id);resolve(data)}
      return
    }
    const supplied='epoch' in data?data.epoch:undefined
    const route=ui.worker_route(data.type,supplied!==undefined,supplied??0,'id' in data?data.id??0:0)
    if(!route)return
    const motion=data.type==='frame'&&data.diagnostics.phase==='motion'
    if(route>=4&&!motion)clearTimeout(waiting)
    if(route>=5){date.reset();clear()}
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
      flushPendingClears()
      const cat=data.category||'runtime';issue=data.reason||ui.session_message('action')
      launch.log('ios.'+cat,issue);report()
      if(!data.recoverable)return failed(issue)
      launch.notice(ui.issue_label(cat)+' · '+issue.slice(0,110))
      return
    }
    if(route!==4||data.type!=='frame')return
    if(data.strokeAck)pencil.acknowledge(data.strokeAck)
    const step=ui.frame_step(!!data.picker,data.picker?.id||0,data.diagnostics.phase)
    if(step&12){
      picker?.close();picker?.remove();picker=undefined
      if((step&8)&&data.picker){
        clear();const id=data.picker.id
        picker=filePrompt(app.title,data.picker,files=>{if(ui.picker_reply(epoch,id))post({type:'picker',id,files},files.map(f=>f.bytes.buffer))})
      }
    }
    const previous=scene
    if(previous){
      const prevDepth=maxSheet(previous),nextDepth=maxSheet(data)
      const prevNav=navRank(previous),nextNav=navRank(data)
      const reduced=reduceMotion()
      if(prevDepth===0&&nextDepth===0&&!previous.alert&&!data.alert&&ink){
        if(nextNav>prevNav){
          const snap=captureCanvas()
          if(snap){
            navStack.push(snap)
            if(navStack.length>NAV_STACK_LIMIT)navStack.shift()
            navCanvas=snap
          }
          if(!reduced&&snap){
            edgeBackMode='none';edgeBackCommittedFrame=false
            navDir=1;navSpring.to(1,false,0,360,38)
          }
        }else if(nextNav<prevNav){
          if(edgeBackMode==='commit'){
            navStack.pop()
            edgeBackCommittedFrame=true
            if(!navSpring.active){edgeBackMode='none';edgeBackCommittedFrame=false}
          }else{
            navStack.pop()
            const snap=captureCanvas(popCanvas)
            if(snap){popCanvas=snap;navCanvas=snap}
            if(!reduced&&snap){
              edgeBackMode='none';edgeBackCommittedFrame=false
              navDir=-1;navSpring.to(1,false,0,360,38)
            }
          }
        }
      }
      if(!reduced){
        if(nextDepth>prevDepth){
          closingSheet=undefined;sheetDismissing=false
          sheetOffsetSpring.snap(0)
          sheetSpring.to(1,false,0,380,36)
        }else if(nextDepth<prevDepth&&prevDepth>0){
          closingSheet={scene:previous,depth:prevDepth}
          sheetOffsetSpring.snap(0)
          if(sheetDismissing&&sheetSpring.active){sheetDismissing=false}
          else{sheetDismissing=false;sheetSpring.to(0,false,Math.max(0.05,sheetSpring.value),420,40)}
        }
        if(!previous.alert&&data.alert)alertSpring.to(1,false,0,540,34)
        else if(!data.alert)alertSpring.snap(1)
      }else{
        sheetDismissing=false;sheetOffsetSpring.snap(0)
      }
      if(prevDepth!==nextDepth||prevNav!==nextNav||!!previous.alert!==!!data.alert)stopScrollPhysics()
    }
    scene=data;layout.clear();rowRest=undefined
    date.frame(scene,motion)
    scrolls.update(scene,display)
    // A moving sprite behind a pressed UIKit button must not cancel its
    // native contact. A replaced control or modal still ends the gesture.
    const held=gesture.pressed
    const control=(s:Scene)=>s.tree.at(-1)?.elements.findLast(n=>n.action&&!n.disabled&&n.bounds&&
      n.bounds.x===held?.x&&n.bounds.y===held.y&&n.bounds.width===held.width&&n.bounds.height===held.height)?.action
    const keep=motion&&held&&previous&&scene.tree.at(-1)?.framework==='UIKit'&&!scene.alert&&!scene.menu&&
      !previous.alert&&!previous.menu&&control(previous)
    if(!keep||keep!==control(scene))gesture.frame(scene,previous)
    restoreFocus(scene,data.inputAccessoryID)
    lastWebViews=data.webViews||[]
    details=data.diagnostics
    if(step&3)launch.log('ios.frame',details)
    flushPendingClears()
    launch.source();if(!motion)report();draw()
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
    bundleImage=resources&&bundlePictures(resources,repaint)
    started=true
    post({type:'start',program,options:{app,profile:profileId(),bundle:app.bundle,resources,display,tablet:display.pad,paused:suspended,
      dark:ui.session_dark(),permissions,epoch:ui.session_epoch(),
      ...(hardware?.locale?{locale:hardware.locale}:{}),
      ...(hardware?.timeZone&&hardware.timeZone!=='system'?{timeZone:hardware.timeZone}:{}),
      ...(typeof hardware?.clockMs==='number'?{clockMs:hardware.clockMs}:{}),
      ...(typeof hardware?.lowPower==='boolean'?{lowPower:hardware.lowPower}:{}),
      ...(typeof hardware?.biometricsEnrolled==='boolean'?{biometricsEnrolled:hardware.biometricsEnrolled}:{}),
      ...(hardware?.biometricsKind?{biometricsKind:hardware.biometricsKind}:{})}},[program])
  }
  load().catch(e=>failed(String(e)))
  const capture=()=>ink?canvas:null
  const keyActions:Record<string,(k:string)=>void>={
    dismiss:()=>gesture.dismiss(),blur:()=>unfocus(),submit:()=>{sendInput(true,true);unfocus(true)},
    back,home:()=>launch.home(),wheel:k=>gesture.wheel(ui.wheel_step(k)),
  }
  return {
    capture,framebuffer:capture,options:()=>card,restart:()=>reset(),cancel:clear,sound(on?:boolean){audioHost?.setMuted(on===false)},
    memory() {
      if(!ui.alive()||!details)return null
      const guestBytes=typeof details.guestBytes==='number'?details.guestBytes:(typeof details.heapBytes==='number'?details.heapBytes:0)
      const guestCapacityBytes=typeof details.guestCapacityBytes==='number'?details.guestCapacityBytes:0
      const snap={runtime:'ios',guestBytes,guestCapacityBytes,limitBytes:guestCapacityBytes}
      return snap
    },
    inspect:()=>({...ink?.inspect()||{text:[],controls:[]},description:ui.session_message('desc'),execution:details,issue:issue||undefined}),
    dispose(){if(ui.session_dispose()){stop();canvas.remove();input.remove();area.remove()}},
    resize(_device:Device,next:Display) {
      const mode=geometry(next);display=next
      if(!mode)return
      revealFocus=!!focus
      resetTransitions();layout.clear();if(scene)scrolls.update(scene,next);clear();draw()
      if(mode===2){date.reconfigure();post({type:'resize',display})}
    },
    touch(action,p){
      if(suspended||!ui.alive())return
      if(action==='down')void audioHost?.unlock()
      const point={x:points(ui.touch_x(fixed(p.x),action==='down',!!gesture.menu||date.active)),y:points(ui.touch_y(fixed(p.y)))}
      if(date.active)return date.touch(action,point)
      if(ink&&scene&&scene.epoch===ui.session_epoch()&&!gesture.menu&&!scene.alert&&!picker&&pencil.touch(ink,action,point)){
        if(action==='down'){stopScrollPhysics();gesture.cancel()}
        return
      }
      if(!sendSpriteTouch(action,point)&&!sendSliderTouch(action,point)&&!sendRowSwipeTouch(action,point)&&!sendUIKitScrollTouch(action,point))gesture.touch(action,point)
    },
    pinch(event:PinchEvent){
      if(suspended||!ui.alive())return
      gesture.pinch(event)
      if(!scene||gesture.menu||scene.alert||picker||date.active||scene.epoch!==ui.session_epoch())return
      const cx=points(ui.touch_x(fixed(event.center.x),event.phase==='start',false))
      const cy=points(ui.touch_y(fixed(event.center.y)))
      worker.postMessage({
        type:'pinch',epoch:ui.session_epoch(),phase:event.phase,
        scale:event.scale,rotation:event.rotation,cx,cy,
      })
    },
    scroll(dy,dx,at){
      const x=at&&ui.touch_x(fixed(at.x),true,!!gesture.menu||date.active),y=at&&ui.touch_y(fixed(at.y))
      if(date.active){
        if(!suspended)date.scroll(dy,x,y)
        return
      }
      if(!suspended&&scene&&!scene.alert&&!gesture.menu&&scene.tree.at(-1)?.framework==='UIKit') {
        const pt=x!==undefined&&y!==undefined?{x:points(x),y:points(y)}:undefined
        const sv=scrollViewTarget(scene,pt)
        if(sv){postUIKitScroll(sv,dx||0,dy||0,pt,'interacting');return}
      }
      gesture.wheel(dy,dx,x,y)
    },
    text(value){if(!focus)throw new Error(ui.session_message('tap'));fieldEl.value=value;revealFocus=true;sendInput(true);repaint()},
    key(key,up){
      if(date.active){
        if(!suspended)date.key(key,up)
        return
      }
      keyActions[ui.bridge_key(key,up,!!gesture.menu,scene?.canGoBack)]?.(key)
    },
    event(type,value) {
      if(type==='pause'||type==='resume'){appPaused=type==='pause';visibility();return}
      if(type==='biometrics'&&value){try{const parsed=JSON.parse(value);worker.postMessage({type:'biometrics',matched:!!(parsed.matched??parsed.ok),cancelled:!!parsed.cancelled})}catch{}return}
      if(type==='location'&&value){try{worker.postMessage({type:'location',location:JSON.parse(value)})}catch{}return}
      if(type==='motion'&&value){try{worker.postMessage({type:'motion',motion:JSON.parse(value)})}catch{}return}
      if(type==='device.shake'||type==='shake'){worker.postMessage({type:'shake'});return}
      if(type==='open_url'&&value){
        try{const parsed=JSON.parse(value);const url=typeof parsed==='string'?parsed:parsed?.url;if(url)worker.postMessage({type:'openURL',url})}
        catch{if(value)worker.postMessage({type:'openURL',url:value})}
        return
      }
      if(type==='clipboard'&&value){
        try{const parsed=JSON.parse(value);worker.postMessage({type:'clipboard',action:parsed?.action||'set',text:parsed?.text})}catch{}
        return
      }
      if(type==='environment'&&value){try{worker.postMessage({type:'environment',environment:JSON.parse(value)})}catch{}return}
      if(type==='locale'||type==='timeZone'||type==='clockMs'||type==='lowPower'){
        let parsed:unknown=value
        if(typeof value==='string'){try{parsed=JSON.parse(value)}catch{}}
        worker.postMessage({type:'environment',environment:{[type]:parsed}})
        return
      }
      const next=type==='configuration'&&value?JSON.parse(value):undefined
      if(next) {
        const envPatch:Record<string,unknown>={}
        let hasEnv=false
        if('locale' in next&&next.locale!==hardware?.locale){envPatch.locale=next.locale;hasEnv=true}
        if('timeZone' in next&&next.timeZone!==hardware?.timeZone){envPatch.timeZone=next.timeZone==='system'?undefined:next.timeZone;hasEnv=true}
        if('clockMs' in next&&next.clockMs!==hardware?.clockMs){envPatch.clockMs=next.clockMs;hasEnv=true}
        if('lowPower' in next&&next.lowPower!==hardware?.lowPower){envPatch.lowPower=!!next.lowPower;hasEnv=true}
        for(const key of ['biometricsEnrolled','biometricsKind'] as const)
          if(key in next&&next[key]!==hardware?.[key]){envPatch[key]=next[key];hasEnv=true}
        if(hasEnv)worker.postMessage({type:'environment',environment:envPatch})
      }
      const route=ui.session_event(type,!!next,next?.dark!=null,next?.dark)
      if(!route)return
      if(next){permissions=next.permissions||permissions;hardware=next}
      repaint()
      if(route==='configure'){date.reconfigure();post({type:'configuration',dark:ui.session_dark(),permissions})}
    },
    async openURL(url:string) {
      if(typeof url!=='string'||!url.trim())return false
      const reply=await requestWorker({type:'openURL',url:url.trim()})
      return !!reply.handled
    },
    async clipboard(action:'get'|'set',text?:string) {
      const reply=await requestWorker({type:'clipboard',action,text})
      return action==='get'?(typeof reply.text==='string'?reply.text:''):undefined
    },
    shake() {
      if(ui.alive())worker.postMessage({type:'shake'})
    },
    clearData() {
      if(!ui.alive())return Promise.resolve()
      return new Promise<void>(resolve=>{
        pendingClears.push(resolve)
        if(!reset(true)) {
          const idx=pendingClears.indexOf(resolve)
          if(idx>=0)pendingClears.splice(idx,1)
          resolve()
        }
      })
    },
  }
}
