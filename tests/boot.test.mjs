import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

// Boot the actual shell, including the device, launcher, services, control
// bridge and frame sampler. Only guest entry points and browser APIs are fake.
const {outputFiles}=await build({
  stdin:{resolveDir:process.cwd(),contents:`
    import './web/main'
    export { performanceRules } from './web/performance'
  `},format:'iife',globalName:'boot',loader:{'.css':'empty'},bundle:true,write:false,
  plugins:[{name:'guest-endpoints',setup(b){
    b.onResolve({filter:/^\.\/(android|compose|dex|dex-preferences\.mjs|ios|swiftsource|unity)$/},args=>
      args.kind==='dynamic-import'?{path:args.path.slice(2),namespace:'guest'}:undefined)
    b.onLoad({filter:/.*/,namespace:'guest'},({path})=>{
      const name=path==='dex-preferences.mjs'?'openDexPreferences':path==='dex'?'dexActivity':path
      return {contents:'export const '+name+'=launch=>globalThis.mount(launch)'}
    })
  }}],
})
const html=readFileSync('public/index.html','utf8')
function events(){
  const listeners=new Map()
  return {
    addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn)},
    removeEventListener(name,fn){listeners.get(name)?.delete(fn)},
    emit(name){for(const fn of listeners.get(name)||[])fn()},
  }
}
async function shell(search='',hidden=false){
  const nodes=new Map(),frames=new Map(),replies=[],mounts=[],saved=new Map()
  let socket,ticket=0,now=0,draws=0
  function element(tag) {
    const context=new Proxy({createLinearGradient:()=>({addColorStop(){}}),measureText:text=>({width:text.length*6}),
      fillRect(){draws++}},{get:(o,k)=>o[k]??(()=>{})})
    const classes=new Set(),parts=new Map()
    return {tag,children:[],style:{setProperty(k,v){this[k]=v},removeProperty(k){delete this[k]}},dataset:{},
      ...events(),clientWidth:900,clientHeight:760,
      classList:{add:n=>classes.add(n),remove:n=>classes.delete(n),contains:n=>classes.has(n),
        toggle:(n,b)=>b?classes.add(n):classes.delete(n)},
      getContext:()=>context,append(...items){this.children.push(...items)},appendChild(item){this.append(item)},
      replaceChildren(...items){this.children=items},setAttribute(k,v){this[k]=String(v)},removeAttribute(k){delete this[k]},
      querySelector(k){
        if(k.startsWith('#'))return nodes.get(k.slice(1))
        if(!parts.has(k))parts.set(k,element('span'))
        return parts.get(k)
      },
      click(){this.onclick?.()},remove(){},scrollTo(){},focus(){},
    }
  }
  for(const [,tag,id,attrs] of html.matchAll(/<([a-z0-9]+)\b[^>]*?\bid="([^"]+)"([^>]*)>/g))
    nodes.set(id,{...element(tag),id,hidden:/\bhidden\b/.test(attrs)})
  const doc={...events(),hidden,createElement:element,createElementNS:(_,tag)=>element(tag),getElementById:id=>{assert.ok(nodes.has(id),'Missing element '+id);return nodes.get(id)},
    querySelectorAll:()=>[],querySelector:()=>({}),documentElement:element('html'),body:element('body')}
  const window={...events(),setTimeout:()=>1}
  const location=new URL('http://isolated.invalid/'+search)
  const realm={URL,URLSearchParams,document:doc,window,location,Image:class {complete=true;naturalWidth=96},
    XMLSerializer:class {serializeToString(){return '<svg/>'}},Path2D:class {},crypto,performance:{now:()=>now},
    history:{replaceState(_state,_title,url){location.href=url}},matchMedia:()=>({matches:false}),
    ResizeObserver:class {observe(){}},sessionStorage:{getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v)},
    AbortController,queueMicrotask,clearTimeout,setTimeout:()=>1,
    requestAnimationFrame(fn){frames.set(++ticket,fn);return ticket},cancelAnimationFrame:id=>frames.delete(id),
    WebSocket:class {
      static OPEN=1
      readyState=1
      constructor(){socket=this}
      send(text){replies.push(JSON.parse(text))}
      close(){this.readyState=3;this.onclose()}
    },
    fetch:async()=>({ok:true,json:async()=>({builds:[{id:'demo',title:'Demo',engine:'Unity',version:'1'}]})}),
    mount(launch){
      mounts.push(launch)
      queueMicrotask(launch.ready)
      return {framebuffer:()=>({width:launch.display.px,height:launch.display.py}),
        capture:()=>null,dispose(){},sound(){},resize(){},key(){},event(){}}
    },
  }
  runInNewContext(outputFiles[0].text,realm)
  await setImmediate()
  assert.ok(socket,nodes.get('load-message').textContent)
  const send=async(name,args={})=>{
    await socket.onmessage({data:JSON.stringify({id:'x',name,args})})
    const response=replies.pop()
    assert.equal(response.error,undefined,name+' '+response.error)
    return response.result
  }
  const frame=()=>{
    now+=1000/120
    const current=Array.from(frames.values())
    frames.clear()
    for(const fn of current)fn(now)
  }
  return {nodes,mounts,frames,frame,send,doc,window,location,draws:()=>draws,oil:realm.boot.performanceRules}
}

test('home paints before the cadence probe finishes and the probe stops when hidden, idle and closed',async()=>{
  const {nodes,doc,window,frames,frame,draws,oil,send}=await shell()
  assert.equal((await send('status')).screen,'home')
  assert.ok(draws()>0)
  assert.equal(frames.size,1)
  for(let i=0;i<30;i++)frame()
  assert.equal(oil.panel_rate(),120000)
  assert.equal(frames.size,0)
  doc.hidden=true
  doc.emit('visibilitychange')
  assert.equal(frames.size,0)
  doc.hidden=false
  doc.emit('visibilitychange')
  assert.equal(frames.size,1)
  window.emit('pagehide')
  assert.equal(frames.size,0)
  doc.emit('visibilitychange')
  assert.equal(frames.size,0)
  assert.equal(nodes.get('loading').hidden,true)
})

test('a hidden deep link launches once and uses the same live services for agent and toolbar changes',async()=>{
  const {mounts,frames,send,nodes,doc,window,location}=await shell('?app=demo&device=iphone-duo&fold=open',true)
  assert.equal(mounts.length,1)
  assert.equal(mounts[0].display.open,true)
  assert.equal(frames.size,0)
  const view=await send('status')
  assert.equal(view.app,'demo')
  assert.equal(view.state,'live')
  assert.equal(view.visible,false)
  assert.equal((await send('fold',{angle:0})).fold,'closed')
  assert.equal(location.searchParams.has('fold'),false)
  await send('configure',{settings:{dark:true}})
  assert.equal(doc.documentElement.dataset.theme,'dark')
  nodes.get('appearance').click()
  assert.equal(doc.documentElement.dataset.theme,'light')
  const request={app:'demo',permission:'notifications'}
  assert.equal((await send('permission',{...request,decision:'request'})).prompt,true)
  await send('permission',{...request,decision:'granted'})
  assert.equal((await send('permission',request)).decision,'granted')
  assert.equal((await send('push',{app:'demo',payload:{title:'Ready'}})).delivered,true)
  const inbox=await send('notifications')
  assert.equal(inbox.notifications[0].title,'Ready')
  await send('open_notification',{id:inbox.notifications[0].id})
  assert.equal((await send('notifications')).notifications[0].read,true)
  assert.equal((await send('system',{screen:'home'})).screen,'home')
  window.emit('pagehide')
})
