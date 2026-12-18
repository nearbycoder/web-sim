import { describe,el } from './dom'
import { Paint,inside,type Hit } from './paint'
import { iosScene,type Scene } from './ios-scene'
import type { Device,Display,Launch,Point,Session } from './types'

async function resource(id:string,part:string) {
  const r=await fetch('/api/ios/'+encodeURIComponent(id)+'/'+part,{headers:{'X-Web-Sim-Runtime':'ios'},cache:'no-store'})
  if(!r.ok)throw new Error('Local iOS build unavailable ('+r.status+'). Install the IPA again.')
  return r
}
type Report={
  entry:string,guest:string,translatedInstructions:number,blocks:number,calls:number,views:string[],
  services:number,windows:string[],startupMs:number,ms:number,bindings:number,rebases:number,
  oil:{layout:number,hash:number},phase:string
}
type Message=Scene & {
  type:'error'|'frame',reason?:string,diagnostics:Report,events:{kind:string}[],recoverable?:boolean
}

export function ios(launch:Launch):Session {
  const {app}=launch
  const canvas=document.createElement('canvas')
  launch.mount.append(canvas)
  const worker=new Worker('/ui/ios-worker.js',{name:app.title+' · ARM64'})
  let display=launch.display,scene:Scene|undefined,ready=false,disposed=false,dark=false,paused=false
  let ink:Paint|undefined,current:Hit|undefined,details:Report|undefined,anim=0,waiting=0,started=false
  let issue='',scroll=0,limit=0,initial=0,origin:Point|undefined,drag=false
  let images:Record<string,string>={}
  const card=el('section')
  function report() {
    if(!details)return
    const d=details
    card.replaceChildren(el('h2','WebAssembly'),el('h3',d.guest),describe([
      ['Entry',d.entry],['App startup',d.startupMs+' ms'],['ARM64 blocks',d.blocks.toLocaleString()],
      ['Framework calls',d.calls.toLocaleString()],['Window groups',d.windows.join(', ')],
      ['Oil fixups',(d.bindings+d.rebases).toLocaleString()],['Oil layouts',String(d.oil.layout)],
    ]),el('p',d.views.join(' → ')))
    if(issue)card.append(el('p',issue))
  }
  const repaint=()=>{
    if(!anim&&!disposed&&!paused)anim=requestAnimationFrame(draw)
  }
  function draw() {
    if(anim)cancelAnimationFrame(anim)
    anim=0
    if(!scene || disposed || paused)return
    const paint=ink=new Paint(canvas,display)
    const drawScene=()=>iosScene({paint,scene:scene!,images,scroll,dark,pressed:current?.label,repaint,
      activate:id=>post({type:'action',id})})
    limit=drawScene()
    if (scroll>limit) { scroll=limit;paint.controls=[];paint.text=[];drawScene() }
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
  worker.onerror=e=>failed(e.message||'The ARM64 worker failed to start.')
  worker.onmessage=({data}:MessageEvent<Message>)=>{
    if(disposed)return
    clearTimeout(waiting)
    for (const event of data.events||[]) launch.log('ios.'+event.kind,event)
    if(data.type==='error') {
      issue=data.reason||'An iOS call is unavailable.'
      launch.log('ios.unsupported',issue)
      report()
      if(!data.recoverable) return failed(issue)
      launch.notice('iOS API unavailable · '+issue.slice(0,88))
      return
    }
    const changed=details?.views.join()!==data.diagnostics.views.join()
    if(changed)scroll=0
    scene=data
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
    const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',program))
    const digest=[...hash].map(n=>n.toString(16).padStart(2,'0')).join('')
    if(digest!==app.hashes?.program)throw new Error('The local executable changed. Refresh the library and try again.')
    images=assets
    started=true
    post({type:'start',program,options:{bundle:app.bundle,display,tablet:display.pad,dark}},[program])
  }
  load().catch(e=>failed(String(e)))
  const clear=()=>{current=undefined;origin=undefined;drag=false;repaint()}
  const pan=(n:number)=>{scroll=Math.max(0,Math.min(limit,n));repaint()}
  return {
    capture:()=>ink?canvas:null,options:()=>card,
    inspect:()=>({...ink?.inspect()||{text:[],controls:[]},description:'iOS ARM64 guest running in WebAssembly · simulated frameworks',execution:details,issue:issue||undefined}),
    dispose(){disposed=true;cancelAnimationFrame(anim);clearTimeout(waiting);worker.terminate();canvas.remove()},
    resize(_device:Device,next:Display) {
      const same=display.px===next.px && display.py===next.py && display.width===next.width && display.top===next.top && display.right===next.right
      display=next
      if(same)return
      clear()
      draw()
      if(started)post({type:'resize',display})
    },
    restart(){issue='';scroll=0;post({type:'restart'})},
    touch(action,p) {
      const q={x:p.x*display.width/display.px,y:p.y*display.height/display.py}
      if(action==='down') {
        origin=q;initial=scroll;drag=false
        current=ink?.controls.find(c=>inside(q,c));repaint()
      } else if(origin) {
        if(Math.hypot(q.x-origin.x,q.y-origin.y)>9)drag=true
        if(drag){current=undefined;pan(initial+origin.y-q.y)}
        if(action==='up'){
          if(!drag&&current&&inside(q,current))current.perform()
          clear()
        }
      }
    },
    scroll:dy=>pan(scroll+dy),cancel:clear,
    key(key,up) {
      if(up)return
      if(key==='Back'||key==='Escape')launch.home()
      if(key==='ArrowDown'||key==='ArrowUp')pan(scroll+(key==='ArrowUp'?-60:60))
    },
    sound(){},
    event(type,value){
      if(type==='pause')paused=true
      if(type==='resume'){paused=false;repaint()}
      if(type==='configuration'&&value) {
        const next=JSON.parse(value)
        if(next.dark!==dark) {
          dark=!!next.dark
          launch.mount.closest('#device')?.classList.toggle('guest-dark',dark)
          if(started)post({type:'configuration',dark})
        }
      }
    },
  }
}
