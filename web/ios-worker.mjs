import { GuestCookies } from '../runtime/guest-cookies.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { stepAnimations, stepDisplayLinks } from '../runtime/ios/animation.mjs'
import { dispatchSpriteKitTouch, stepSpriteKit } from '../runtime/ios/spritekit.mjs'
import { presentSprites } from '../runtime/ios/hosted.mjs'
import { finishPlayback } from '../runtime/ios/audio.mjs'
import { deliverBiometricsResult } from '../runtime/ios/storekit.mjs'
import { setSimulatedLocation } from '../runtime/ios/location.mjs'
import { setEnvironment, setMotion } from '../runtime/ios/iosservices.mjs'
import { getHostPasteboardText, setHostPasteboardText } from '../runtime/ios/clipboard.mjs'
import { deliverEvalResult, deliverWebViewMessage, deliverWebViewNavigation, drainWebViewEvals, emitWebViewNodes } from '../runtime/ios/webview.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { network as protocol } from '../runtime/http-protocol.mjs'
import { IOSState, savedFields, workerIssue, workerPolicy } from './ios-state.mjs'
import { openAppStorage, schedule } from './storage.mjs'
import { createTransport } from './transport.mjs'
import makeWebIosCore from '../runtime/wasm/web-ios-core.mjs'

// Each guest gets a worker and an app-scoped store. Guest code can only
// request platform services through the framework adapters.
importScripts('/ui/unicorn_aarch64.js')
const provider=loadUnicorn(MUnicorn),core=fetch('/ios.wasm').then(r=>r.arrayBuffer()).then(loadOil)
const iosCore=makeWebIosCore({})
const clock=()=>performance.now(),network=Symbol('network reply'),wake=Symbol('short delay'),channel=Symbol('guest worker')
const motion=Symbol('media frame'),timelineTick=Symbol('timeline tick')
const micros=(value,scale=1000)=>iosCore.micros(Number(value??0),scale)
const timers=new Map(),pending=[],viewIds=new Map(),prompts=new Map()
let runtime,settings,bytes,elapsed,start,store,transport,state,lastTree,lastPage,active,waiter,candidate,targetId=0,priorCmd
let frameTimer,timelineTimer,contact,scenes=new Map(),inputAccessoryID,strokeAck
let watchdog=null,pendingFrame=null,pendingMessages=0,currentMeta

// The event is available only while the synchronous guest is executing.
// Oil sequences the framework calls, including refreshes and resumptions.
const policy=workerPolicy({
  guest:()=>runtime,shutdown,publish,matchingFields,armDelays,hasAlert:()=>!!runtime.alert,
  startupTime(){
    const now=clock()
    elapsed=iosCore.frame_elapsed_ms(now,start)
    policy.start_media(micros(now),micros(runtime._mediaTimeSec,1e6),!!settings.paused)
  },
  replaceEpoch:()=>{settings.epoch=active.epoch},
  start(){settings=active.options;settings.permissions??={};policy.init_theme(!!settings.dark);bytes=new Uint8Array(active.program);events()},
  activate(){
    const result=runtime.activate(active.id,active.inputAccessory)
    // The input packet is released before storage flushes. Only the
    // button ID needs to survive until this turn's frame is published.
    if(active.inputAccessory)inputAccessoryID=active.id
    return result
  },pullRefresh:()=>runtime.pullRefresh(active.id),
  stroke(){
    if(active.epoch!==settings.epoch||runtime.alert||runtime.menu||runtime.picker)return false
    return runtime.canvasStroke(active.id,active.points)
  },
  edit:()=>edit(active),useCandidate:()=>{targetId=candidate},fallbackSubmit:()=>{targetId=0},
  applyInput(){
    priorCmd=runtime.actions.get(targetId)
    // A date or color picker owns a custom binding. Only an exact visible
    // picker match in edit_control can edit it, never a fallback text field.
    if(!priorCmd?.input&&!(priorCmd?.datePicker&&active.kind==='datepicker'&&typeof active.text==='string')&&
       !(priorCmd?.colorPicker&&active.kind==='colorpicker'&&typeof active.text==='string'))return false
    runtime.input(targetId,active.text);targetId=active.id;return true
  },
  applySubmit(){
    const fresh=targetId&&runtime.actions.get(targetId),cmd=fresh?.input&&fresh.submit?fresh:priorCmd
    if(cmd?.submit){runtime.begin();runtime.closeMenu?.();runtime.call(cmd.submit,{20:cmd.submitContext||0,21:0});runtime.advance()}
  },
  sameSheet:(i,front)=>runtime.tree[i].sheet===runtime.tree[front].sheet,
  // Removing the last SKView leaves a legitimate, empty UIKit page.
  hasControls:()=>runtime.tree.some(view=>view.elements.length)||!!(lastTree&&runtime.uiKit?.nextSurface),
  network:()=>resume('network'),authentication:()=>resume('authentication'),
  retireReply:()=>runtime.waiters.splice(runtime.waiters.indexOf(waiter),1),complete:()=>waiter.complete(active.reply),
  resumeNetwork:()=>runtime.resume(waiter,runtime.responseArgs(active.reply)),
  resumeAuthentication:()=>runtime.resume(waiter,runtime.authResponse(waiter,active)),
  notification:()=>runtime.notificationResult(active.id,active.delivered),picker:()=>runtime.pickerResult(active.id,active.files),
  wake:()=>timers.get(active.waiter)===active.timer&&timers.delete(active.waiter)&&runtime.resume(active.waiter),
  takeFrame(){if(active.frame!==frameTimer)return false;frameTimer=undefined;return true},
  stepLayers:()=>stepAnimations(runtime,runtime._mediaTimeSec),
  stepLinks(){if(stepDisplayLinks(runtime,runtime._mediaTimeSec)&&runtime.uiKit)runtime.dirty=true},
  stepScenes,presentMotion,touch:()=>touch(active),cancelContact:()=>contact&&touch({...contact,action:'cancel'}),
  pauseMedia(){settings.paused=true;cancelFrame();cancelTimeline()},
  resumeMedia(){settings.paused=false;armTimelines()},
  appearance(){
    if(active.permissions)runtime.options.permissions=settings.permissions=active.permissions
    if(!policy.set_theme(active.dark!==undefined,!!active.dark))return false
    runtime.options.dark=settings.dark=active.dark;return true
  },
  display(){runtime.options.display=settings.display=active.display;runtime.options.tablet=settings.tablet=active.display.pad},
  permission(){prompts.delete(active.permission);runtime.permissionResult(active.permission,!!active.granted);settings.permissions=runtime.options.permissions},
})

function publicValue(key,value) {
  if(typeof value==='number'||typeof value==='boolean')return value
  if(typeof value!=='string'||key.length>16)return
  const n=policy.inspectField(key,value);if(n)return value.slice(0,n-1)
}
function emit({kind,...fields}) {
  const view=kind==='view.body'?(viewIds.get(fields.type)??viewIds.size+1):0
  if(!policy.record_event(view))return
  if(view)viewIds.set(fields.type,view)
  const event={kind}
  for(const [k,v] of Object.entries(fields)){const visible=publicValue(k,v);if(visible!==undefined)event[k]=visible}
  pending.push(event)
}
const events=()=>{policy.clear_events();viewIds.clear();return pending.splice(0)}
const windowName=({id})=>policy.inspect(4,String(id||''))?id:'main'
async function openStore() {
  try { return await openAppStorage(settings.profile,settings.app) }
  catch {
    emit({kind:'storage.unavailable',persistent:false});let mem={}
    return {load:async names=>Object.fromEntries((names??savedFields).map(n=>[n,structuredClone(mem[n]??[])])),
      save:async patch=>Object.assign(mem,structuredClone(patch)),clear:async()=>{mem={}}}
  }
}

function mergeEvents(first,second) {
  return first.length?first.concat(second):second
}
function postFrame(frame) {
  postMessage(frame)
  const evals=drainWebViewEvals(runtime)
  if(evals.length)postMessage({type:'webViewEval',evals})
  policy.frame_sent()
}
function flushPendingFrame() {
  if(!pendingFrame)return
  const frame=pendingFrame
  pendingFrame=null
  postFrame(frame)
}
function framePaceMs() {
  try { return iosCore.frame_pace_fallback(Number(policy.frame_pace_ms?.())) }
  catch { return iosCore.frame_pace_ms() }
}
function publish(phase,background) {
  const page=runtime.tree.at(-1),canGoBack=!!runtime.canGoBack
  const out=policy.publish(background,lastTree===runtime.tree,lastPage===page,runtime.tree.length,
    !!(runtime.menu||runtime.alert||runtime.picker),canGoBack)
  if(!out)return
  if(out==='events') {
    const batch=events()
    if(pendingFrame){pendingFrame.events=mergeEvents(pendingFrame.events,batch);return}
    return postMessage({type:'events',events:batch})
  }
  lastTree=runtime.tree;lastPage=page
  const stats=runtime.stats()
  const guestBytes=stats.heapBytes??runtime.arena?.heap?.used?.()??0
  const guestCapacityBytes=runtime.arena?.capacity??0
  const jit=runtime.jitSummary?.()??null
  const diagnostics={...stats,...(jit?{jit,jitStats:jit}:{}),guestBytes,guestCapacityBytes,oil:{...runtime.oil.operations},
    ms:iosCore.frame_elapsed_ms(clock(),start),startupMs:elapsed,phase,framePacingMs:framePaceMs(),
    views:[...new Set(runtime.tree.map(v=>v.type))],
    windows:runtime.windows.map(windowName),guest:runtime.app?.type,services:runtime.objcCalls.size}
  const webViews=emitWebViewNodes(runtime)
  presentSprites(runtime)
  const frame={type:'frame',epoch:settings.epoch,tree:runtime.tree,colors:runtime.colors.slice(0,40),diagnostics,
    ...(inputAccessoryID?{inputAccessoryID}:{}),
    ...(strokeAck?{strokeAck}:{}),
    canGoBack,menu:runtime.menu?.elements,alert:runtime.alert,picker:runtime.picker,
    ...(webViews.length?{webViews}:{}),events:events()}
  // Coalesce updates that arrive while other queued invalidations are still
  // being processed. The latest payload wins, while all events in the frame
  // tick are merged into one frame below.
  if(currentMeta&&iosCore.frame_should_coalesce(currentMeta.internal,currentMeta.kind,pendingMessages,!!pendingFrame)) {
    if(pendingFrame)frame.events=mergeEvents(pendingFrame.events,frame.events)
    pendingFrame=frame
    return
  }
  if(pendingFrame){frame.events=mergeEvents(pendingFrame.events,frame.events);pendingFrame=null}
  postFrame(frame)
}
function cancelFrame() {
  if(frameTimer)clearTimeout(frameTimer.timer)
  frameTimer=undefined
}
function cancelTimeline() {
  if(timelineTimer)clearTimeout(timelineTimer.timer)
  timelineTimer=undefined
}
function armTimelines() {
  if(!runtime||settings?.paused){cancelTimeline();return}
  const ms=Number(runtime.timelineIntervalMs?.()||0)
  const bounded=iosCore.timeline_interval_ms(ms)
  if(!bounded){cancelTimeline();return}
  if(timelineTimer?.ms===bounded)return
  cancelTimeline()
  const epoch=policy.launch_id(),entry=timelineTimer={ms:bounded}
  entry.timer=setTimeout(()=>{if(timelineTimer===entry)return enqueue({type:timelineTick,entry,epoch})},bounded)
}
// Arm the earliest live source once. A fired timer stays claimed until
// its FIFO turn, so slow storage cannot queue an unbounded frame backlog.
function armFrames() {
  const sprites=runtime.uiKit?.sprites
  if(settings.paused||(!frameTimer&&!scenes.size&&!sprites?.size&&!runtime._animatedLayers?.size&&!runtime._displayLinks?.size))return
  policy.scan_frames()
  const next=new Map(),now=micros(runtime._mediaTimeSec,1e6)
  for(const {view,scene,fps} of sprites?.values()??[]) {
    if(!fps)continue
    const prev=scenes.get(view)
    const last=prev?.scene===scene?prev.last:now
    const due=policy.scene_deadline(last,prev?.scene===scene&&prev.fps===fps?prev.due:0,fps)
    next.set(view,{scene,last,due,fps})
  }
  scenes=next
  for(const ptr of runtime._animatedLayers??[]) {
    const entries=runtime.objects.get(ptr)?.animations
    if(entries)for(const entry of entries.values())
      policy.layer_deadline(micros(entry.startTime,1e6),entry.completed,entry.anim.speed===0)
  }
  for(const link of runtime._displayLinks??[])if(link.waiter)policy.display_deadline(micros(link.waiter.until))
  const due=policy.frame_deadline()
  if(frameTimer?.due===due)return
  cancelFrame()
  if(!due)return
  policy.sample_media(micros(clock()))
  const epoch=policy.launch_id(),frame=frameTimer={due}
  frame.timer=setTimeout(()=>{if(frameTimer===frame)return enqueue({type:motion,frame,epoch})},policy.frame_delay(due))
}
function stepScenes() {
  for(const [view,source] of scenes) {
    const delta=policy.scene_delta(source.last,source.due)
    if(!delta||runtime.objects.get(view)?.scene!==source.scene)continue
    source.last=micros(runtime._mediaTimeSec,1e6)
    stepSpriteKit(runtime,delta/1e6,[view])
  }
}
function presentMotion() {
  if(runtime.uiKit&&runtime.dirty)runtime.ui.refresh(true)
}
function touch({id,action,x,y,epoch}) {
  if(!iosCore.touch_message_valid(epoch===settings.epoch,
      typeof id==='number'?id:Number.NaN,typeof action==='string',
      typeof action==='string'?action:'',
      typeof x==='number'?x:Number.NaN,typeof y==='number'?y:Number.NaN))return false
  const source=runtime.uiKit?.sprites?.get(id)
  const b=source?.surface.bounds
  const live=source?.surface.interactive&&!runtime.alert&&!runtime.menu&&!runtime.picker
  const inside=b?iosCore.sprite_touch_inside(x,y,b.x,b.y,b.width,b.height):false
  // Keep the original view ID even if it has just been unmounted. Oil
  // can then release this contact without retargeting it to a sibling.
  const phase=policy.touch_phase(action,id,source?.scene??0,live,inside)
  if(!live&&contact?.id===id)contact=undefined
  if(!phase)return false
  contact=action==='up'||action==='cancel'?undefined:{id,x,y,epoch}
  runtime.begin()
  runtime.bumpMutation()
  return !!dispatchSpriteKitTouch(runtime,source.view,phase,x-b.x,y-b.y)
}
function armDelays() {
  armFrames()
  armTimelines()
  if(timers.size){
    const live=new Set(runtime.waiters)
    for(const [w,t] of timers)if(!live.has(w)){if(t)clearTimeout(t.id);timers.delete(w)}
  }
  const epoch=policy.launch_id(),now=clock()
  for(const w of runtime.waiters) {
    const current=timers.get(w)
    if(w.kind==='displaylink'||current===null||current&&!settings.paused)continue
    const delay=Math.ceil(w.until-now)
    const ms=policy.schedule_delay(w.reason||'',w.kind||'',Number.isSafeInteger(delay)?delay:Number.MAX_SAFE_INTEGER,!!current,!!w.task?.viewTask)
    if(ms===-2){
      if(current){clearTimeout(current.id);timers.delete(w)}
      continue
    }
    if(current)continue
    if(ms<0){timers.set(w,null);continue}
    // An old callback can still be queued when the same waiter is rearmed.
    const timer={id:0}
    timer.id=setTimeout(()=>{if(timers.get(w)===timer)return enqueue({type:wake,waiter:w,timer,epoch})},ms)
    timers.set(w,timer)
  }
}
function request(input) {
  const sender=transport,id=policy.request_id(),epoch=policy.launch_id()
  const deliver=reply=>{if(policy.current(epoch))return enqueue({type:network,id,reply,epoch})}
  sender(input.stream?{...input,onPart:deliver}:input).then(deliver,()=>deliver({error:-1009}))
  return {pending:id}
}
function openURL(value) {
  if(!URL.canParse(value))return
  const url=new URL(value)
  if(protocol.valid_target(url.protocol,!!(url.username||url.password)))postMessage({type:'external',url:url.href})
}
const authenticate=({url,callback,ephemeral})=>{const id=policy.request_id();postMessage({type:'authentication',id,url:url.href,callback,ephemeral});return {pending:id}}
function permission(name) {
  const token=policy.ask(prompts.get(name)??0)
  if(token){prompts.set(name,token);postMessage({type:'permission',permission:name,epoch:settings.epoch,token})}
}
const postNotification=({title,body,data,badge,identifier},reply)=>{const id=policy.request_id();postMessage({type:'notification',id,epoch:settings.epoch,title,body,data,badge,identifier,reply});return {pending:id}}
const cancelNotification=identifiers=>postMessage({type:'cancelNotification',id:policy.request_id(),epoch:settings.epoch,identifiers})
function shutdown() {
  policy.shutdown();lastPage=lastTree=undefined
  watchdog=null;pendingFrame=null
  cancelFrame();cancelTimeline();scenes.clear();contact=undefined
  for(const t of timers.values())if(t)clearTimeout(t.id)
  timers.clear();const old=transport;transport=undefined;old?.close();runtime?.close();state=runtime=undefined;prompts.clear()
}
async function install() {
  elapsed=0
  const [uc,oil,{swiftData,...storage}]=await Promise.all([provider,core,store.load(savedFields)])
  const cookieStore=new GuestCookies(storage.cookies),epoch=policy.launch_id()
  transport=createTransport({profile:settings.profile,app:settings.app,store,cookieStore,
    log:(kind,details)=>{if(policy.current(epoch))emit({kind,...details})}})
  runtime=new Views(uc,bytes,{...settings,oil,storage,cookieStore,event:emit,request,webSocket:transport.webSocket,
    audio:command=>postMessage({type:'audio',command}),authenticate,permission,
    post:postNotification,cancelNotification,openURL,timeout:9000})
  state=new IOSState(runtime,store,emit,policy,swiftData)
  runtime._mediaTimeSec=micros(clock())/1e6
  runtime.launch(settings.bundle)
  // Show the layer's starting value in both launch frames.
  if(runtime.uiKit&&runtime._animatedLayers?.size&&stepAnimations(runtime,runtime._mediaTimeSec))presentMotion()
}
const tasks={install,open:async()=>{store=await openStore()},clear:()=>store.clear(),flush:()=>state.flush()}
async function run(step){while(step){if(!Object.hasOwn(tasks,step))throw new Error(step);await tasks[step]();step=policy.finish_work()}}
function resume(reason) {
  waiter=runtime.waiters.find(w=>w.reason===reason&&w.request===active.id)
  return policy.complete_reply(reason==='network',waiter,waiter?.complete,active.reply?.partial)
}
function matchingFields(page,alert) {
  const {kind,placeholder,identifier,id}=active;let count=0
  for(const f of alert?runtime.alert.elements:runtime.tree[page].elements) {
    if(f.kind!==kind||f.text!==placeholder||identifier&&f.identifier!==identifier)continue
    if(f.action===id)return 3
    candidate=f.action;if(count<2)count++
  }
  return count
}
function edit({id,kind,identifier,submit}) {
  if(kind&&(typeof kind!=='string'||!iosCore.edit_kind_valid(kind)))return
  targetId=id;priorCmd=undefined
  policy.run_edit(!!kind,kind||'',!!identifier,!!runtime.alert?.elements,runtime.tree.length,!!submit)
}
function messageMeta(data) {
  const internal=data?.type===network?iosCore.message_internal_network():
    data?.type===wake?iosCore.message_internal_delay():
    data?.type===motion?iosCore.message_internal_motion():0
  const kind=internal===3?'motion':!internal&&typeof data?.type==='string'
    ?iosCore.message_kind(data.type):''
  const fieldKey=kind==='input'&&typeof data?.kind==='string'
    ?iosCore.message_field_key(kind,data.kind,typeof data?.identifier==='string'?data.identifier:'',
      typeof data?.identifier==='string'):''
  return {internal,kind,fieldKey,id:iosCore.message_id(typeof data?.id==='number'?data.id:Number.NaN),submit:!!data?.submit}
}
async function handle(data,ticket,meta,seq) {
  if(runtime)runtime._mediaTimeSec=policy.sample_media(micros(clock()))/1e6
  if(iosCore.frame_watchdog_should_recover(!!watchdog,!!runtime,data?.type===timelineTick,meta.internal,meta.kind)) {
    watchdog=null
    try { await run(policy.begin_work('recover')) }
    catch(error) {
      shutdown()
      const issue=workerIssue(error,policy)
      postMessage({type:'error',...issue,call:runtime?.trace.at(-1),stats:runtime?.stats(),events:events(),recoverable:false})
      return
    }
  }
  if(data?.type===timelineTick) {
    if(data.entry!==timelineTimer)return
    timelineTimer=undefined
    if(runtime&&!settings?.paused&&policy.current(data.epoch)&&!runtime.alert&&!runtime.menu&&!runtime.picker) {
      start=clock()
      try {
        if(runtime.tickTimelines?.()){publish('timeline',false);armDelays()}
      } catch {}
    } else if(runtime&&!settings?.paused&&policy.current(data.epoch)) {
      armTimelines()
    }
    return
  }
  if(data?.type==='selection') {
    if(runtime&&data.epoch===settings.epoch&&!runtime.alert&&!runtime.picker)
      runtime.selectText(data.id,data.selectedRange)
    return
  }
  if(data?.type==='audioEnded') {
    if(runtime&&data.id!=null){try{finishPlayback(runtime,data.id,data.success!==false);publish('audio',false);armDelays()}catch{}}
    return
  }
  if(data?.type==='webViewMessage') {
    if(runtime){try{deliverWebViewMessage(runtime,data.webViewId,data.handler,data.body);runtime.advance?.();publish('webview',false);armDelays()}catch{}}
    return
  }
  if(data?.type==='webViewNavigation') {
    if(runtime&&data.event){try{deliverWebViewNavigation(runtime,data.webViewId,data.event);runtime.advance?.();publish('webview',false);armDelays()}catch{}}
    return
  }
  if(data?.type==='slider') {
    if(runtime&&!runtime.alert&&!runtime.menu&&!runtime.picker&&
      iosCore.slider_message_valid(data.epoch===settings.epoch,
        typeof data.id==='number'?data.id:Number.NaN,
        typeof data.ratio==='number'?data.ratio:Number.NaN)) {
      start=clock()
      try {
        if(runtime.setSlider(data.id,data.ratio)){publish('action',false);armDelays();if(state)await state.flush()}
      } catch {}
    }
    return
  }
  if(data?.type==='rowSwipe') {
    if(runtime&&!runtime.alert&&!runtime.menu&&!runtime.picker&&
      iosCore.row_swipe_message_valid(data.epoch===settings.epoch,
        typeof data.id==='number'?data.id:Number.NaN)) {
      start=clock()
      try {
        if(runtime.revealUIKitSwipeActions?.(data.id,!!data.revealed)){publish('action',false);armDelays()}
      } catch {}
    }
    return
  }
  if(data?.type==='pinch'||data?.type==='rotation') {
    if(runtime&&!runtime.alert&&!runtime.menu&&!runtime.picker&&
      iosCore.gesture_epoch_valid(data.epoch===undefined,data.epoch===settings?.epoch)) {
      start=clock()
      try {
        const opts=data.type==='rotation'?{...data,kind:'rotation'}:data
        if(runtime.dispatchUIKitGesture?.(opts)){publish('action',false);armDelays();if(state)await state.flush()}
      } catch {}
    }
    return
  }
  if(data?.type==='webViewEvalResult') {
    if(runtime){try{deliverEvalResult(runtime,data.evalId,data.value,data.error);runtime.advance?.();publish('webview',false);armDelays()}catch{}}
    return
  }
  if(data?.type==='biometrics') {
    if(runtime){try{deliverBiometricsResult(runtime,data.cancelled?'cancelled':!!data.matched);publish('biometrics',false);armDelays()}catch{}}
    return
  }
  if(data?.type==='location') {
    if(runtime&&data.location){try{setSimulatedLocation(runtime,data.location);publish('location',false);armDelays()}catch{}}
    return
  }
  if(data?.type==='environment') {
    if(runtime&&data.environment) {
      start=clock()
      try {
        const env={...data.environment}
        if(env.timeZone==='system')env.timeZone=undefined
        setEnvironment(runtime,env)
        runtime.invalidateView?.(0)
        runtime.advance?.()
        publish('environment',false);armDelays()
      } catch {}
    }
    return
  }
  if(data?.type==='motion') {
    if(runtime&&data.motion) {
      start=clock()
      try {
        setMotion(runtime,data.motion)
        runtime.advance?.()
        publish('motion',false);armDelays()
      } catch {}
    }
    return
  }
  if(data?.type==='shake') {
    if(runtime) {
      start=clock()
      try {
        runtime.deliverShake?.()
        publish('shake',false);armDelays()
      } catch {}
    }
    return
  }
  if(data?.type==='openURL') {
    let handled=false
    if(runtime&&typeof data.url==='string') {
      start=clock()
      try {
        handled=!!runtime.deliverOpenURL?.(data.url)
        publish('openURL',false);armDelays()
        if(state)await state.flush()
      } catch {}
    }
    if(data?.id!=null)postMessage({type:'hostReply',id:data.id,handled})
    return
  }
  if(data?.type==='asyncImage') {
    // Do not hold the guest's message queue while a picture downloads.
    const reply=(body,mime)=>postMessage({type:'hostReply',id:data.id,body,mime},body?[body]:[])
    if(!transport||typeof data.url!=='string')reply()
    else transport({url:data.url,headers:{accept:'image/*,*/*;q=0.8'},timeout:30}).then(answer=>{
      const ok=!answer.error&&answer.status>=200&&answer.status<300&&answer.body?.byteLength
      reply(ok?new Uint8Array(answer.body).slice().buffer:undefined,answer.headers?.['content-type'])
    },()=>reply())
    return
  }
  if(data?.type==='clipboard') {
    let text=''
    if(runtime) {
      try {
        if(data.action==='set')setHostPasteboardText(runtime,data.text??'')
        text=getHostPasteboardText(runtime)
      } catch {}
    }
    if(data?.id!=null)postMessage({type:'hostReply',id:data.id,text})
    return
  }
  if(data?.type==='scrollGeometry') {
    if(!runtime||!data.geometry)return
    start=clock()
    try {
      const hasGeo=runtime.modifiers?.some(m=>m.name==='scrollGeometry'||m.name==='scrollPhase')
      if(!hasGeo)return
      runtime.updateScrollGeometry(data.geometry)
      publish('scroll',false);armDelays()
      if(state)await state.flush()
    } catch {}
    return
  }
  start=clock();active=data
  if(meta.kind==='stroke'&&data.epoch===settings?.epoch&&Number.isSafeInteger(data.serial))strokeAck=data.serial
  try {
    let step
    try { step=policy.enter_message(meta.kind,meta.internal,meta.internal?data.epoch:ticket,!!runtime,
      prompts.get(data?.permission)??0,seq,meta.id,meta.fieldKey,meta.submit) }
    finally { active=waiter=candidate=priorCmd=undefined;targetId=0 }
    await run(step)
  } catch(error) {
    const issue=workerIssue(error,policy),recoverable=policy.recoverable(issue.category,meta.kind)
    const diagnostic=error?.diagnostic??runtime?.budgetDiagnostic??null
    const budget=iosCore.frame_budget_exceeded(typeof diagnostic?.code==='string'?diagnostic.code:'',
      typeof diagnostic?.reason==='string'?diagnostic.reason:'')
    pendingFrame=null
    postMessage({type:'error',...issue,...(diagnostic?{diagnostic}:{}),call:runtime?.trace.at(-1),stats:runtime?.stats(),events:events(),recoverable})
    if(recoverable){try{await run(policy.begin_work('recover'))}catch(e){shutdown();postMessage({type:'error',...workerIssue(e,policy),recoverable:false})}}
    else if(budget) {
      // Automatic frame/timer work must not auto-restart in a loop, but keep
      // a one-shot watchdog so the next user interaction reinstalls cleanly.
      shutdown()
      watchdog={diagnostic,kind:meta.kind,at:clock()}
    }
    else shutdown()
  } finally {inputAccessoryID=strokeAck=undefined}
}
function enqueue(data) {
  const ticket=data?.token??prompts.get(data?.permission)??0,meta=messageMeta(data)
  const seq=policy.queue_push(meta.kind,meta.internal,meta.id,meta.fieldKey,meta.submit)
  pendingMessages++
  return schedule(channel,async()=>{
    currentMeta=meta
    try { return await handle(data,ticket,meta,seq) }
    finally { currentMeta=undefined }
  }).finally(()=>{
    pendingMessages--
    if(pendingMessages===0)flushPendingFrame()
  })
}
globalThis.onmessage=({data})=>enqueue(data)
