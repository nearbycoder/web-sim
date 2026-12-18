import { GuestCookies } from '../runtime/guest-cookies.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { methods } from '../runtime/http-protocol.mjs'
import { IOSState, savedFields, workerIssue } from './ios-state.mjs'
import { openAppStorage } from './storage.mjs'
import { createTransport } from './transport.mjs'

// Each guest gets a worker and an app-scoped store. Guest code can only
// request platform services through the framework adapters.
importScripts('/ui/unicorn_aarch64.js')
const provider=MUnicorn()
const core=fetch('/ios.wasm').then(r=>r.arrayBuffer()).then(loadOil)
const clock=()=>performance.now()
const network=Symbol('network reply')
const wake=Symbol('short delay')
const timers=new Map()
let runtime,settings,bytes,elapsed,start,store,transport,state
let hasFrame=false,sequence=0,lastTree,lastPage,lastCount
const pending=[],prompts=new Set()

// Keep guest strings, request URLs, callback values and notification contents
// out of diagnostics. Framework events carry counts and static names only.
function emit({kind,...fields}) {
  if(pending.length>=96)return
  if(kind==='view.body'&&pending.some(e=>e.kind===kind&&e.type===fields.type))return
  const event={kind}
  for(const [key,value] of Object.entries(fields)) {
    if(typeof value==='number'||typeof value==='boolean')event[key]=value
    else if(key==='method'&&methods.has(value))event.method=value
    else if(['type','handler','framework','permission','transport'].includes(key)&&typeof value==='string'&&
        !/[?&=/:@]/.test(value))event[key]=value.slice(0,120)
    else if(['address','init','body','content','callback','result'].includes(key)&&/^0x[\da-f]+$/i.test(value))event[key]=value
  }
  pending.push(event)
}
async function openStore() {
  try {
    return await openAppStorage(settings.profile,settings.app)
  } catch {
    // A browser may disable IndexedDB. Keep the session independent in memory.
    emit({kind:'storage.unavailable',persistent:false})
    let state={}
    return {
      load:async names=>Object.fromEntries((names??savedFields).map(name=>[name,structuredClone(state[name]??[])])),
      save:async patch=>Object.assign(state,structuredClone(patch)),
      clear:async()=>{state={}},
    }
  }
}

async function snapshot(phase,background=false) {
  if(!runtime.alert&&!runtime.tree.some(view=>view.elements.length))throw new Error('The app produced no supported iOS controls.')
  if(phase==='running')armDelays()
  await state.flush()
  // A timer may only wake another suspended task. Avoid cloning an unchanged
  // tree, losing a held finger and painting a full-resolution frame in that case.
  if(background&&lastTree===runtime.tree&&lastPage===runtime.tree.at(-1)&&
    !runtime.menu&&!runtime.alert&&!runtime.picker&&lastCount===runtime.tree.length&&
    !pending.some(e=>e.kind==='view.body')) {
    if(pending.length)postMessage({type:'events',events:pending.splice(0)})
    return
  }
  lastTree=runtime.tree
  lastPage=runtime.tree.at(-1)
  lastCount=runtime.tree.length
  const diagnostics={...runtime.stats(),oil:{...runtime.oil.operations},ms:Math.round((clock()-start)*10)/10,
    startupMs:elapsed,phase,views:[...new Set(runtime.tree.map(v=>v.type))],
    windows:runtime.windows.map(w=>/^[\w.-]{1,80}$/.test(w.id||'')?w.id:'main'),
    guest:runtime.app?.type,services:runtime.objcCalls.size}
  postMessage({type:'frame',tree:runtime.tree,colors:runtime.colors.slice(0,40),diagnostics,
    canGoBack:!!runtime.canGoBack,menu:runtime.menu?.elements,alert:runtime.alert,picker:runtime.picker,events:pending.splice(0)})
  hasFrame=true
}

// Debounced controls sleep briefly. Longer waits belong to background jobs
// and live feeds. Leave those suspended, even after another frame arrives.
function armDelays() {
  if(timers.size) {
    const live=new Set(runtime.waiters)
    for(const [waiter,timer] of timers)if(!live.has(waiter)) {
      if(timer!==null)clearTimeout(timer)
      timers.delete(waiter)
    }
  }
  for(const waiter of runtime.waiters) {
    if(!['sleep','dispatch'].includes(waiter.reason)||timers.has(waiter))continue
    const ms=Math.ceil(waiter.until-clock())
    if(!Number.isFinite(ms)||ms>(waiter.reason==='dispatch'?0x7fffffff:1500)) {
      timers.set(waiter,null)
      continue
    }
    const timer=setTimeout(()=>{
      if(timers.has(waiter))enqueue({type:wake,waiter})
    },Math.max(0,ms))
    timers.set(waiter,timer)
  }
}

function request(input) {
  const sender=transport,id=++sequence
  // Do not hold the guest queue open while an HTTP request is in flight.
  // A reply from a previous launch can never resume a new guest.
  const deliver=reply=>{
    if(sender===transport)return enqueue({type:network,id,reply})
  }
  sender(input.stream?{...input,onPart:deliver}:input).then(deliver,()=>deliver({error:-1009}))
  return {pending:id}
}
function openURL(value) {
  if(!URL.canParse(value))return
  const url=new URL(value)
  if((url.protocol==='https:'||url.protocol==='http:')&&!url.username&&!url.password)
    postMessage({type:'external',url:url.href})
}
function authenticate({url,callback,ephemeral}) {
  const id=++sequence
  postMessage({type:'authentication',id,url:url.href,callback,ephemeral})
  return {pending:id}
}
function permission(name) {
  if(prompts.has(name))return
  prompts.add(name)
  postMessage({type:'permission',permission:name})
}
function shutdown() {
  lastPage=lastTree=undefined
  for(const timer of timers.values())if(timer!==null)clearTimeout(timer)
  timers.clear()
  const old=transport
  transport=undefined
  old?.close()
  runtime?.close()
  state=runtime=undefined
  prompts.clear()
}

async function launch(quiet=false) {
  shutdown()
  elapsed=0
  const [uc,oil,storage]=await Promise.all([provider,core,store.load(savedFields)])
  const cookieStore=new GuestCookies(storage.cookies)
  const sender=createTransport({profile:settings.profile,app:settings.app,store,cookieStore,
    log:(kind,details)=>{if(sender===transport)emit({kind,...details})}})
  transport=sender
  runtime=new Views(uc,bytes,{...settings,oil,storage,cookieStore,event:emit,request,authenticate,permission,openURL,timeout:9000})
  state=new IOSState(runtime,store,emit)
  runtime.launch(settings.bundle)
  if(!quiet)await snapshot('initial')
  runtime.advance()
  elapsed=Math.round((clock()-start)*10)/10
  await snapshot('running')
}

function resume(data) {
  const reason=data.type===network?'network':'authentication'
  const waiter=runtime.waiters.find(w=>w.reason===reason&&w.request===data.id)
  if(!waiter)return false
  runtime.begin()
  if(waiter.complete) {
    if(!data.reply?.partial)runtime.waiters.splice(runtime.waiters.indexOf(waiter),1)
    waiter.complete(data.reply)
    runtime.resumeReady()
  } else {
    const registers=reason==='network'?runtime.responseArgs(data.reply):runtime.authResponse(waiter,data)
    if(!runtime.resume(waiter,registers))return false
  }
  runtime.advance()
  return true
}

function edit({id,kind,placeholder,identifier,text}) {
  // SwiftUI rebuilds actions after each edit. A second keystroke may already
  // be queued against the previous list. Rebind only an unambiguous search
  // control or a uniquely identified plain-text field, never a password.
  if(kind) {
    const sheet=runtime.tree.at(-1)?.sheet
    const visible=runtime.alert?.elements??runtime.tree.filter(v=>v.sheet===sheet).flatMap(v=>v.elements)
    const fields=visible.filter(e=>e.kind===kind&&e.text===placeholder&&(!identifier||e.identifier===identifier))
    if(!fields.some(e=>e.action===id)) {
      if(fields.length!==1||!(kind==='search'||(kind==='field'&&identifier)))return
      id=fields[0].action
    }
  }
  if(runtime.actions.get(id)?.input)runtime.input(id,text)
}

async function handle(data) {
  start=clock()
  try {
    if(data.type==='start') {
      shutdown()
      settings=data.options
      settings.permissions??={}
      bytes=new Uint8Array(data.program)
      hasFrame=false
      pending.length=0
      store=await openStore()
      return await launch()
    }
    if(!runtime)return
    switch(data.type) {
      case 'restart':return await launch()
      case 'clear':
        shutdown()
        await store.clear()
        return await launch()
      case 'configuration':
        if(data.permissions)runtime.options.permissions=settings.permissions=data.permissions
        if(data.dark===undefined||data.dark===settings.dark)break
        runtime.options.dark=settings.dark=data.dark
        runtime.begin()
        runtime.refresh()
        runtime.advance()
        break
      case 'resize':
        runtime.options.display=settings.display=data.display
        runtime.options.tablet=settings.tablet=data.display.pad
        runtime.begin()
        runtime.refresh()
        runtime.advance()
        break
      case 'action':runtime.activate(data.id);break
      case 'input':edit(data);break
      case 'back':runtime.back();break
      case 'refresh':runtime.pullRefresh();break
      case 'permission':
        if(!prompts.delete(data.permission))break
        runtime.permissionResult(data.permission,!!data.granted)
        settings.permissions=runtime.options.permissions
        runtime.advance()
        break
      case 'picker':
        if(runtime.pickerResult(data.id,data.files))runtime.advance()
        break
      case 'authentication':resume(data);break
      case network:
        if(!resume(data))return
        break
      case wake:
        if(!timers.delete(data.waiter)||!runtime.resume(data.waiter))return
        runtime.advance()
        break
      default:return
    }
    await snapshot('running',data.type===wake)
  } catch(error) {
    const issue=workerIssue(error)
    const recoverable=hasFrame&&issue.category!=='storage'&&data.type!=='start'&&data.type!=='clear'
    postMessage({type:'error',...issue,call:runtime?.trace.at(-1),stats:runtime?.stats(),
      events:pending.splice(0),recoverable})
    // Resume from the last saved state after a failed guest callback.
    if(recoverable) {
      try {await launch(true)}
      catch(e){shutdown();postMessage({type:'error',...workerIssue(e),recoverable:false})}
    } else shutdown()
  }
}

let queue=Promise.resolve()
function enqueue(data) {
  queue=queue.then(()=>handle(data))
  return queue
}
globalThis.onmessage=({data})=>enqueue(data)
