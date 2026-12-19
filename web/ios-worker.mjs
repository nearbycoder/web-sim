import { GuestCookies } from '../runtime/guest-cookies.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { finishPlayback } from '../runtime/ios/audio.mjs'
import { deliverBiometricsResult } from '../runtime/ios/storekit.mjs'
import { setSimulatedLocation } from '../runtime/ios/location.mjs'
import { deliverEvalResult, deliverWebViewMessage, drainWebViewEvals, emitWebViewNodes } from '../runtime/ios/webview.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { network as protocol } from '../runtime/http-protocol.mjs'
import { IOSState, savedFields, workerIssue, workerPolicy } from './ios-state.mjs'
import { openAppStorage, schedule } from './storage.mjs'
import { createTransport } from './transport.mjs'

// Each guest gets a worker and an app-scoped store. Guest code can only
// request platform services through the framework adapters.
importScripts('/ui/unicorn_aarch64.js')
const provider=loadUnicorn(MUnicorn),core=fetch('/ios.wasm').then(r=>r.arrayBuffer()).then(loadOil)
const clock=()=>performance.now(),network=Symbol('network reply'),wake=Symbol('short delay'),channel=Symbol('guest worker')
const timers=new Map(),pending=[],viewIds=new Map(),prompts=new Map()
let runtime,settings,bytes,elapsed,start,store,transport,state,lastTree,lastPage,active,waiter,candidate,targetId=0,priorCmd

// The event is available only while the synchronous guest is executing.
// Oil sequences the framework calls, including refreshes and resumptions.
const policy=workerPolicy({
  guest:()=>runtime,shutdown,publish,matchingFields,armDelays,hasAlert:()=>!!runtime.alert,
  startupTime:()=>{elapsed=Math.round((clock()-start)*10)/10},replaceEpoch:()=>{settings.epoch=active.epoch},
  start(){settings=active.options;settings.permissions??={};policy.init_theme(!!settings.dark);bytes=new Uint8Array(active.program);events()},
  activate:()=>runtime.activate(active.id),pullRefresh:()=>runtime.pullRefresh(active.id),
  edit:()=>edit(active),useCandidate:()=>{targetId=candidate},fallbackSubmit:()=>{targetId=0},
  applyInput(){priorCmd=runtime.actions.get(targetId);if(!priorCmd?.input)return false;runtime.input(targetId,active.text);targetId=active.id;return true},
  applySubmit(){
    const fresh=targetId&&runtime.actions.get(targetId),cmd=fresh?.input&&fresh.submit?fresh:priorCmd
    if(cmd?.submit){runtime.begin();runtime.closeMenu?.();runtime.call(cmd.submit,{20:cmd.submitContext||0,21:0});runtime.advance()}
  },
  sameSheet:(i,front)=>runtime.tree[i].sheet===runtime.tree[front].sheet,
  hasControls:()=>runtime.tree.some(view=>view.elements.length),
  network:()=>resume('network'),authentication:()=>resume('authentication'),
  retireReply:()=>runtime.waiters.splice(runtime.waiters.indexOf(waiter),1),complete:()=>waiter.complete(active.reply),
  resumeNetwork:()=>runtime.resume(waiter,runtime.responseArgs(active.reply)),
  resumeAuthentication:()=>runtime.resume(waiter,runtime.authResponse(waiter,active)),
  notification:()=>runtime.notificationResult(active.id,active.delivered),picker:()=>runtime.pickerResult(active.id,active.files),
  wake:()=>timers.delete(active.waiter)&&runtime.resume(active.waiter),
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

function publish(phase,background) {
  const page=runtime.tree.at(-1),canGoBack=!!runtime.canGoBack
  const out=policy.publish(background,lastTree===runtime.tree,lastPage===page,runtime.tree.length,
    !!(runtime.menu||runtime.alert||runtime.picker),canGoBack)
  if(!out)return
  if(out==='events')return postMessage({type:'events',events:events()})
  lastTree=runtime.tree;lastPage=page
  const diagnostics={...runtime.stats(),oil:{...runtime.oil.operations},ms:Math.round((clock()-start)*10)/10,
    startupMs:elapsed,phase,views:[...new Set(runtime.tree.map(v=>v.type))],
    windows:runtime.windows.map(windowName),guest:runtime.app?.type,services:runtime.objcCalls.size}
  const webViews=emitWebViewNodes(runtime)
  postMessage({type:'frame',tree:runtime.tree,colors:runtime.colors.slice(0,40),diagnostics,
    canGoBack,menu:runtime.menu?.elements,alert:runtime.alert,picker:runtime.picker,
    ...(webViews.length?{webViews}:{}),events:events()})
  const evals=drainWebViewEvals(runtime)
  if(evals.length)postMessage({type:'webViewEval',evals})
  policy.frame_sent()
}
function armDelays() {
  if(timers.size){const live=new Set(runtime.waiters);for(const [w,t] of timers)if(!live.has(w)){if(t!==null)clearTimeout(t);timers.delete(w)}}
  const epoch=policy.launch_id()
  for(const w of runtime.waiters) {
    if(timers.has(w))continue
    const delay=Math.ceil(w.until-clock()),ms=policy.delay_ms(w.reason||'',Number.isSafeInteger(delay)?delay:Number.MAX_SAFE_INTEGER)
    if(ms!==-2)timers.set(w,ms<0?null:setTimeout(()=>{if(timers.has(w))enqueue({type:wake,waiter:w,epoch})},ms))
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
  for(const t of timers.values())if(t!==null)clearTimeout(t)
  timers.clear();const old=transport;transport=undefined;old?.close();runtime?.close();state=runtime=undefined;prompts.clear()
}
async function install() {
  elapsed=0
  const [uc,oil,storage]=await Promise.all([provider,core,store.load(savedFields)])
  const cookieStore=new GuestCookies(storage.cookies),epoch=policy.launch_id()
  transport=createTransport({profile:settings.profile,app:settings.app,store,cookieStore,
    log:(kind,details)=>{if(policy.current(epoch))emit({kind,...details})}})
  runtime=new Views(uc,bytes,{...settings,oil,storage,cookieStore,event:emit,request,webSocket:transport.webSocket,
    audio:command=>postMessage({type:'audio',command}),authenticate,permission,
    post:postNotification,cancelNotification,openURL,timeout:9000})
  state=new IOSState(runtime,store,emit,policy);runtime.launch(settings.bundle)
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
  if(kind&&(typeof kind!=='string'||kind.length>32))return
  targetId=id;priorCmd=undefined
  policy.run_edit(!!kind,kind||'',!!identifier,!!runtime.alert?.elements,runtime.tree.length,!!submit)
}
function messageMeta(data) {
  const internal=data?.type===network?1:data?.type===wake?2:0
  const kind=!internal&&typeof data?.type==='string'&&data.type.length<=32?data.type:''
  const fieldKey=kind==='input'&&typeof data.kind==='string'&&data.kind.length<=32
    ?data.kind+'/'+(typeof data.identifier==='string'?data.identifier.slice(0,64):''):''
  return {internal,kind,fieldKey,id:Number.isSafeInteger(data?.id)&&data.id>=0?data.id:0,submit:!!data?.submit}
}
async function handle(data,ticket,meta,seq) {
  if(data?.type==='audioEnded') {
    if(runtime&&data.id!=null){try{finishPlayback(runtime,data.id,data.success!==false);publish('audio',false);armDelays()}catch{}}
    return
  }
  if(data?.type==='webViewMessage') {
    if(runtime){try{deliverWebViewMessage(runtime,data.webViewId,data.handler,data.body);publish('webview',false);armDelays()}catch{}}
    return
  }
  if(data?.type==='webViewEvalResult') {
    if(runtime){try{deliverEvalResult(runtime,data.evalId,data.value,data.error);publish('webview',false);armDelays()}catch{}}
    return
  }
  if(data?.type==='biometrics') {
    if(runtime){try{deliverBiometricsResult(runtime,!!data.matched);publish('biometrics',false);armDelays()}catch{}}
    return
  }
  if(data?.type==='location') {
    if(runtime&&data.location){try{setSimulatedLocation(runtime,data.location);publish('location',false);armDelays()}catch{}}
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
  try {
    let step
    try { step=policy.enter_message(meta.kind,meta.internal,meta.internal?data.epoch:ticket,!!runtime,
      prompts.get(data?.permission)??0,seq,meta.id,meta.fieldKey,meta.submit) }
    finally { active=waiter=candidate=priorCmd=undefined;targetId=0 }
    await run(step)
  } catch(error) {
    const issue=workerIssue(error,policy),recoverable=policy.recoverable(issue.category,meta.kind)
    postMessage({type:'error',...issue,call:runtime?.trace.at(-1),stats:runtime?.stats(),events:events(),recoverable})
    if(recoverable){try{await run(policy.begin_work('recover'))}catch(e){shutdown();postMessage({type:'error',...workerIssue(e,policy),recoverable:false})}}
    else shutdown()
  }
}
function enqueue(data) {
  const ticket=data?.token??prompts.get(data?.permission)??0,meta=messageMeta(data)
  const seq=policy.queue_push(meta.kind,meta.internal,meta.id,meta.fieldKey,meta.submit)
  return schedule(channel,()=>handle(data,ticket,meta,seq))
}
globalThis.onmessage=({data})=>enqueue(data)
