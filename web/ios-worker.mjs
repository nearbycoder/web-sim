import { Views } from '../runtime/ios/views.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'

// The CPU and platform adapters run in one isolated worker per guest. There
// is no network, file, pointer or Objective-C bridge exposed to the guest.
importScripts('/ui/unicorn_aarch64.js')
const provider=MUnicorn()
const core=fetch('/ios.wasm').then(r=>r.arrayBuffer()).then(loadOil)
const clock=()=>performance.now()
let runtime,settings,bytes,elapsed,start,current
const pending=[]
function emit(e) {
  if (e.kind==='window.group')e={...e,type:e.type.slice(0,120)}
  if(pending.length<96)pending.push(e)
}
function snapshot(phase) {
  const metrics=runtime.stats()
  const diagnostics={...metrics,oil:{...runtime.oil.operations},ms:Math.round((clock()-start)*10)/10,
    startupMs:elapsed,phase,views:runtime.tree.map(v=>v.type),windows:runtime.windows.map(w=>w.id||'main'),
    guest:runtime.app?.type,services:runtime.objcCalls.size}
  const elements=runtime.tree.flatMap(v=>v.elements)
  if (!elements.length)throw new Error('The app produced no supported SwiftUI controls.')
  current={type:'frame',tree:runtime.tree,colors:runtime.colors.slice(0,40),diagnostics}
  postMessage({...current,events:pending.splice(0)})
}
async function launch(quiet=false) {
  runtime?.close()
  const [uc,oil]=await Promise.all([provider,core])
  runtime=new Views(uc,bytes,{...settings,oil,event:emit,timeout:9000})
  runtime.launch(settings.bundle)
  if(!quiet)snapshot('initial')
  runtime.advance()
  elapsed=Math.round((clock()-start)*10)/10
  snapshot('running')
}
async function handle({data}) {
  start=clock()
  try {
    if (data.type==='start') {
      settings=data.options
      bytes=new Uint8Array(data.program)
      return await launch()
    }
    if(!runtime)return
    if(data.type==='restart')return await launch()
    if(data.type==='resize') {
      runtime.options.display=settings.display=data.display
      runtime.options.tablet=settings.tablet=data.display.pad
      runtime.begin()
      runtime.refresh()
    } else if(data.type==='action') {
      runtime.activate(data.id)
    } else if (data.type==='configuration') {
      if(data.dark===settings.dark)return
      settings.dark=data.dark
      return await launch(true)
    } else return
    snapshot('running')
  } catch(error) {
    const reason=String(error?.message||error).slice(0,420)
    const diagnostics={reason,call:runtime?.trace.at(-1),stats:runtime?.stats(),events:pending.splice(0)}
    postMessage({type:'error',...diagnostics,recoverable:!!current && data.type!=='start'})
    // A partially executed guest cannot safely accept more actions. Re-create
    // it locally before allowing another event, keeping any failure visible.
    if (current && data.type!=='start') {
      try {await launch(true)}
      catch(e){postMessage({type:'error',reason:String(e),recoverable:false})}
    }
  }
}
let queue=Promise.resolve()
onmessage=e=>{queue=queue.then(()=>handle(e))}
