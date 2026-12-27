import test from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {buildSync} from 'esbuild'
import {IDBFactory} from 'fake-indexeddb'
import {digest} from '../runtime/digest.mjs'
import {metrics,byId} from '../runtime/devices.mjs'
import makeUI from '../runtime/wasm/iosui.mjs'
import makePrompt from '../runtime/wasm/fileprompt.mjs'

// No transport, account or real browser dialog is used. The actual app
// bridge, Oil modules and DOM handlers run against an isolated Worker.
const script=buildSync({entryPoints:['web/ios.ts'],bundle:true,format:'iife',globalName:'bridge',write:false}).outputFiles[0].text
const phone=metrics(byId.get('iphone-15'))
const duo=metrics(byId.get('iphone-duo'),true)
const diagnostics={guest:'Example',phase:'running',blocks:1,calls:2,windows:[],bindings:3,rebases:4,oil:{layout:5},views:[]}
const form=(action=4,identifier='query')=>[{sheet:1,type:'Form',elements:[
  {kind:'search',action,identifier,text:'Find text'},
  {kind:'secure',action:9,identifier:'secret',text:'Passphrase'},
  {kind:'button',action:10,text:'Confirm'}
]}]
function node(tag) {
  const ctx=new Proxy({measureText:text=>({width:text.length*7}),createLinearGradient:()=>({addColorStop(){}})},{get:(o,key)=>o[key]??(()=>{})})
  return {
    tag,children:[],attributes:{},classList:{remove(){}},listeners:{},value:'',
    getContext:()=>ctx,
    setAttribute(k,v){this.attributes[k]=v},removeAttribute(k){delete this.attributes[k]},
    addEventListener(k,fn){this.listeners[k]=fn},
    append(...nodes){for(const n of nodes){this.children.push(n);if(typeof n==='object')n.parent=this}},
    appendChild(n){this.append(n)},insertBefore(n,at){n.parent=this;this.children.splice(this.children.indexOf(at),0,n)},
    replaceChildren(...nodes){this.children=[];this.append(...nodes)},
    remove(){if(this.parent)this.parent.children=this.parent.children.filter(n=>n!==this)},
    querySelector(k){
      for(const n of this.children){
        if(n.tag===k)return n
        const hit=n.querySelector?.(k)
        if(hit)return hit
      }
    },
    showModal(){this.open=true},close(){this.open=false;this.listeners.close?.()},
    focus(){this.focused=true},blur(){this.focused=false},click(){if(!this.disabled)return this.onclick?.()},
  }
}
async function browser({corrupt=false,local=false,legacy=false,platform={},configure=true}={}) {
  const posts=[],notices=[],errors=[],effects=[],requests=[],opened=[],timers=new Map(),rafs=new Map(),mount=node('main'),body=node('body')
  const program=Uint8Array.of(42,1).buffer,assets=legacy?{}:{images:{},resources:{}}
  const hashes={program:corrupt?'stale':await digest(program),resources:legacy?undefined:await digest(new TextEncoder().encode('{}'))}
  const id=local?'local-ios-fixture':'guest'
  const indexedDB=new IDBFactory()
  if(local)await new Promise((resolve,reject)=>{
    const req=indexedDB.open('web-sim-packages',2)
    req.onupgradeneeded=()=>{
      req.result.createObjectStore('catalog')
      req.result.createObjectStore('builds').put({program,assets},id)
    }
    req.onsuccess=()=>{req.result.close();resolve()}
    req.onerror=()=>reject(req.error)
  })
  let worker,seq=0
  const {promise,resolve}=Promise.withResolvers()
  const realm={URL,URLSearchParams,TextEncoder,TextDecoder,crypto,indexedDB,performance,location:{origin:'https://sim.invalid'},
    sessionStorage:{getItem:()=> 'local-profile'},
    document:{body,createElement:node,createTextNode:s=>s,createElementNS:(_,tag)=>node(tag)},
    Image:class {complete=true;naturalWidth=96},XMLSerializer:class {serializeToString(){return '<svg/>'}},
    fetch:async(url,options)=>{
      assert.equal(local,false)
      assert.ok(url.startsWith('/api/ios/guest/'))
      assert.equal(options.cache,'no-store')
      return {ok:true,arrayBuffer:async()=>program,json:async()=>assets}
    },
    Worker:class {
      constructor(){worker=this}
      postMessage(data,transfer){posts.push({data,transfer});if(data.type==='start')resolve()}
      terminate(){this.stopped=true}
    },
    requestAnimationFrame:fn=>{rafs.set(++seq,fn);return seq},cancelAnimationFrame:id=>rafs.delete(id),
    clearTimeout:id=>timers.delete(id),clearInterval:id=>timers.delete(id),
    window:{
      setTimeout(fn,delay){timers.set(++seq,{fn,delay});return seq},
      setInterval(fn,delay){timers.set(++seq,{fn,delay});return seq},
      open(url){opened.push(url)}
    }
  }
  runInNewContext(script,realm)
  const session=realm.bridge.ios({app:{id,title:'Example',bundle:'example.test',hashes},mount,display:phone,dark:false,
    error:s=>{errors.push(s);resolve()},notice:s=>notices.push(s),home:()=>effects.push('home'),source:()=>effects.push('source'),
    log(){},ready:()=>effects.push('ready'),frame:()=>effects.push('frame'),request:(kind,reply)=>requests.push({kind,reply}),
    ...platform})
  if(configure)session.event('configuration',JSON.stringify({dark:true,permissions:{notifications:'denied'}}))
  await promise
  const message=data=>worker.onmessage({data})
  const frame=(tree=form(),options={})=>message({type:'frame',tree,diagnostics,events:[],colors:[],...options})
  const tap=label=>{
    const hit=session.inspect().controls.find(c=>c.label===label)
    assert.ok(hit,label)
    const point={x:hit.x+hit.width/2,y:hit.y+hit.height/2}
    session.touch('down',point);session.touch('up',point)
  }
  const fire=delay=>{
    for(const [id,timer] of timers)if(timer.delay===delay){timers.delete(id);timer.fn();return true}
    return false
  }
  const paint=()=>{for(const [,fn] of [...rafs])fn()}
  return {session,worker,posts,timers,body,requests,effects,notices,errors,opened,frame,tap,fire,paint,message,
    input:mount.querySelector('input'),last:()=>posts.at(-1).data}
}

test('local notices honor the active app, launch epoch, delivery verdict and private cancellation',async()=>{
  const inbox=[],cancelled=[],log=[]
  const {session,message,last,posts}=await browser({configure:false,platform:{
    permissions:{notifications:'granted'},post(...args){inbox.push(args);return inbox.length===1},
    cancelNotification:id=>cancelled.push(id),log:(...args)=>log.push(args),
  }})
  const {epoch,permissions}=last().options
  assert.equal(permissions.notifications,'granted')
  const notice={type:'notification',id:1,epoch,title:'Private',body:'Text',data:{app:'other'},badge:3,identifier:'private-id',reply:true}
  message(notice)
  assert.deepEqual(inbox,[['Private','Text',{app:'other'},3,'private-id']])
  assert.equal(last().delivered,true)
  assert.equal(last().id,1)
  message(notice)
  assert.equal(inbox.length,1)
  message({...notice,id:2})
  assert.equal(last().delivered,false)
  message({type:'cancelNotification',id:3,epoch,identifiers:['private-id']})
  message({type:'cancelNotification',id:4,epoch})
  assert.deepEqual(cancelled,['private-id',undefined])
  session.restart()
  const count=posts.length
  message({...notice,id:5})
  message({type:'cancelNotification',id:6,epoch})
  assert.equal(inbox.length,2)
  assert.equal(cancelled.length,2)
  assert.equal(posts.length,count)
  assert.deepEqual(log,[])
  session.dispose()
})

test('the bridge verifies the package, reports readiness once, and projects sheet input after a device change',async()=>{
  const {session,frame,last,effects,tap,input,fire,posts,paint,errors}=await browser()
  assert.equal(last().type,'start')
  assert.equal(last().options.dark,true)
  assert.equal(last().options.profile,'local-profile')
  assert.equal(last().options.permissions.notifications,'denied')
  frame()
  frame()
  assert.equal(effects.filter(x=>x==='ready').length,1)
  session.resize(null,phone)
  assert.equal(posts.length,1)
  session.resize(null,duo)
  assert.equal(last().type,'resize')
  tap('Find text')
  assert.equal(input.type,'search')
  input.value='draft'
  input.oninput({isComposing:true})
  assert.equal(fire(110),false)
  input.oninput({isComposing:false})
  frame(form(7))
  assert.ok(fire(110))
  assert.equal(last().id,7)
  assert.equal(last().text,'draft')
  assert.equal(last().identifier,'query')
  input.value='second'
  input.oninput({isComposing:false})
  tap('Passphrase')
  assert.equal(last().text,'second')
  assert.equal(last().kind,'search')
  assert.equal(input.type,'password')
  session.text('example secret')
  assert.equal(last().kind,'secure')
  paint()
  assert.ok(!JSON.stringify(session.inspect()).includes('example secret'))
  session.key('Back')
  assert.equal(input.focused,false)
  assert.equal(input.value,'')
  session.key('Back')
  assert.equal(effects.at(-1),'home')
  assert.deepEqual(errors,[])
  session.dispose()
})

test('the presentation owner gates pause, resume, stale permission replies and worker timeout',async()=>{
  const {session,frame,message,requests,last,posts,paint,effects,notices,worker,fire,errors,timers}=await browser()
  frame()
  const displayed=()=>effects.filter(n=>n==='frame').length
  session.event('pause')
  const count=displayed()
  frame()
  assert.equal(displayed(),count)
  session.event('resume');paint()
  assert.equal(displayed(),count+1)
  message({type:'permission',permission:'notifications'})
  requests[0].reply(true)
  assert.equal(last().granted,true)
  message({type:'permission',permission:'camera'})
  session.restart()
  requests[1].reply(true)
  assert.equal(last().type,'restart')
  message({type:'events',events:[{kind:'storage.pending',full:true},{kind:'storage.saved'}]})
  assert.match(notices.at(-2),/full/)
  assert.equal(notices.at(-1),'App changes saved.')
  assert.ok(fire(15000))
  assert.equal(worker.stopped,true)
  assert.equal(errors.length,1)
  assert.equal(timers.size,0)
  const size=posts.length
  session.restart();frame();session.dispose();session.dispose()
  assert.equal(posts.length,size)
})

test('a field cannot inherit pending private input across presentations with identical labels',async()=>{
  const {session,input,tap,frame,posts,fire}=await browser()
  frame()
  tap('Passphrase')
  input.value='unfinished'
  input.oninput({isComposing:false})
  frame([...form(),{...form()[0],sheet:2}])
  assert.equal(input.value,'')
  assert.equal(fire(110),false)
  assert.equal(posts.length,1)
  assert.throws(()=>session.text('new value'),/Tap a text field/)
  tap('Passphrase')
  input.value='other'
  input.oninput({isComposing:false})
  frame([...form(),{...form()[0],sheet:2}],{alert:{kind:'alert',title:'Check',elements:form()[0].elements}})
  assert.equal(input.value,'')
  assert.equal(fire(110),false)
  assert.equal(posts.length,1)
  session.dispose()
})

test('a mismatched local program never enters the worker',async()=>{
  const {errors,posts,session,worker}=await browser({corrupt:true})
  assert.match(errors[0],/executable changed/)
  assert.equal(posts.length,0)
  assert.equal(worker.stopped,true)
  session.dispose()
})

test('a browser-imported IPA starts from IndexedDB with either resource package format',async()=>{
  for(const legacy of [false,true]){
    const {last,session,errors}=await browser({local:true,legacy})
    assert.deepEqual(errors,[])
    assert.equal(last().type,'start')
    assert.equal(last().options.app.id,'local-ios-fixture')
    assert.equal(last().options.resources===undefined,legacy)
    assert.deepEqual(Array.from(new Uint8Array(last().program)),[42,1])
    session.dispose()
  }
})

test('picker validation happens before reading selected files and cancelled reads cannot leak across restarts',async()=>{
  const {session,body,frame,last,posts}=await browser()
  const picker={id:3,kind:'photo',multiple:true,limit:2,accept:['image/*']}
  frame(form(),{picker})
  const dialog=body.querySelector('dialog'),field=dialog.querySelector('input')
  assert.equal(dialog.querySelector('h1').textContent,'Choose photos')
  assert.equal(field.multiple,true)
  const [cancel,open]=dialog.querySelector('footer').children
  let reads=0
  const item=(name,type,size=10)=>({name,type,size,async arrayBuffer(){reads++;return Uint8Array.of(1,2).buffer}})
  const file=item('one.jpg','image/jpeg')
  function choose(...files){field.files=files;field.onchange()}
  choose(file,file,file)
  assert.ok(open.disabled)
  choose(item('too-large.jpg','image/jpeg',8*1024*1024),file)
  assert.ok(open.disabled)
  choose(item('wrong.dat','application/octet-stream'))
  assert.ok(open.disabled)
  assert.equal(field.attributes['aria-invalid'],'true')
  assert.equal(reads,0)
  choose(file,item('two.png','IMAGE/PNG'))
  assert.equal(open.disabled,false)
  await open.click()
  assert.equal(reads,2)
  assert.equal(last().type,'picker')
  assert.equal(last().id,3)
  assert.deepEqual(Array.from(last().files,n=>n.name),['one.jpg','two.png'])
  assert.equal(posts.at(-1).transfer.length,2)
  frame(form(),{picker})
  assert.equal(body.querySelector('dialog'),undefined)
  frame(form(),{picker:{...picker,id:4}})
  const second=body.querySelector('dialog')
  second.querySelector('footer').children[0].click()
  assert.equal(last().files.length,0)
  assert.equal(last().id,4)
  cancel.click()
  assert.equal(last().id,4)
  frame(form(),{picker:{...picker,id:5}})
  const third=body.querySelector('dialog'),selection=third.querySelector('input')
  const read=Promise.withResolvers()
  selection.files=[{...file,arrayBuffer:()=>read.promise}]
  selection.onchange()
  const pending=third.querySelector('footer').children[1].click()
  session.restart()
  read.resolve(new ArrayBuffer(10))
  await pending
  assert.equal(last().type,'restart')
  session.dispose()
})

test('browser handoff accepts one callback for the live prompt and ignores a replaced or closed prompt',async()=>{
  const {session,message,body,last,posts,opened}=await browser()
  const request={type:'authentication',id:1,url:'https://example.invalid/login?response_type=code&state=demo',
    callback:{scheme:'local-example',host:'return',path:''}}
  message(request)
  const prior=body.querySelector('dialog')
  message({...request,id:2})
  const active=body.querySelector('dialog')
  prior.oncancel({preventDefault(){}})
  assert.equal(posts.length,1)
  const actions=active.querySelector('footer')
  actions.children[1].click()
  assert.equal(opened.length,1)
  const link=active.querySelector('input')
  assert.equal(link.type,'password')
  link.value='local-example://return?code=synthetic&state=demo'
  link.oninput()
  actions.children.at(-1).click()
  assert.equal(last().type,'authentication')
  assert.equal(last().id,2)
  assert.ok(last().url.endsWith('state=demo'))
  assert.equal(link.value,'')
  message({...request,id:3})
  body.querySelector('dialog').oncancel({preventDefault(){}})
  assert.equal(last().error,1)
  assert.equal(last().id,3)
  message({...request,id:4})
  const old=body.querySelector('dialog')
  session.restart()
  old.oncancel({preventDefault(){}})
  assert.equal(last().type,'restart')
  session.dispose()
})

test('each device owns its own Oil lifecycle and picker workspace',()=>{
  const a=makeUI(),b=makeUI()
  a.session_begin(false);b.session_begin(true)
  assert.equal(a.session_dark(),false)
  assert.equal(b.session_dark(),true)
  const first=makePrompt(),second=makePrompt()
  first.picker_setup('file',true,4)
  second.picker_setup('file',false,8)
  assert.equal(second.picker_limit(),1)
  assert.equal(first.picker_limit(),4)
  first.selection_begin(1);first.selection_file(8*1024*1024,true)
  assert.equal(first.selection_result(true),'ready')
  assert.equal(first.selection_result(true),'busy')
  first.selection_retry()
  assert.equal(first.selection_result(true),'ready')
  second.selection_begin(0)
  assert.equal(second.selection_result(true),'empty')
  assert.equal(first.accepts_type('image/png','image/*'),true)
  assert.equal(first.accepts_type('image/png','image/jpg'),false)
  assert.equal(first.accepts_type('','image/*'),true)
  assert.equal(first.accepts_type('video/mp4','*/*'),true)
  a.session_dispose()
  assert.ok(b.alive())
  assert.ok(!a.alive())
})

test('framebuffer metadata and refresh IDs track the rendered pane and the frontmost presentation',async()=>{
  const {session,frame,posts,paint}=await browser()
  assert.equal(session.framebuffer(),null)
  session.resize(null,duo)
  const pages=['sidebar','detail','supplementary'].map((column,i)=>({
    type:'List',column,columnWidth:[240,387,240][i],collection:'list',refreshable:true,refreshID:71+i,
    elements:i===1?[]:[{kind:'text',text:'Item '+i}]
  }))
  frame(pages)
  assert.equal(session.framebuffer(),session.capture())
  assert.deepEqual([session.framebuffer().width,session.framebuffer().height],[duo.px,duo.py])
  function drag(x,y,transition){
    const point=dy=>({x:x*duo.scale,y:(y+dy)*duo.scale})
    session.touch('down',point(0))
    session.touch('move',point(100))
    paint()
    transition?.()
    session.touch('up',point(100))
    paint()
  }
  const refreshes=()=>posts.filter(p=>p.data.type==='refresh').map(p=>p.data.id)
  drag(100,40) // above the first row
  drag(900,160) // device status rail
  drag(520,650) // below the scroll viewport
  assert.deepEqual(refreshes(),[])
  for(const x of [120,400,740]){
    drag(x,140)
    frame(pages)
  }
  assert.deepEqual(refreshes(),[71,72,73])
  const overlay=[...pages,{type:'Modal',sheet:1,collection:'list',refreshable:true,refreshID:81,
    elements:[{kind:'text',text:'Sheet'}]}]
  drag(400,170,()=>frame(overlay))
  drag(45,170) // behind the sheet
  drag(450,170)
  assert.deepEqual(refreshes(),[71,72,73,81])
  frame(pages)
  drag(100,140,()=>frame(pages.slice(1)))
  frame(pages,{alert:{kind:'alert',title:'Pause',elements:[{kind:'button',action:90,text:'OK'}]}})
  drag(120,150)
  assert.deepEqual(refreshes(),[71,72,73,81])
  session.dispose()
})

test('input accessory actions flush drafts, preserve UTF-16 selection, ignore stale replies and honor guest dismissal',async()=>{
  const {session,frame,last,tap,input,fire,posts,paint,errors}=await browser()
  const area=input.parent.querySelector('textarea')
  area.setSelectionRange=(start,end)=>{area.selectionStart=start;area.selectionEnd=end}
  const editor=(value,opts={})=>[{type:'Editor',sheet:1,elements:[{
    kind:'field',action:41,identifier:'editor',text:'Compose',multiline:true,value,
    inputAccessoryView:[{kind:'button',system:'bold',accessibility:'Bold',action:43},
      {kind:'button',system:'keyboard.chevron.compact.down',accessibility:'Hide keyboard',action:45}],
    ...opts
  }]}]
  const hasTool=()=>session.inspect().controls.some(c=>c.label==='Bold')
  frame(editor(''))
  assert.equal(hasTool(),false)
  tap('Compose');paint()
  assert.ok(area.focused&&hasTool())
  area.value='🪴Draft'
  area.setSelectionRange(2,7)
  area.oninput({isComposing:false})
  tap('Bold')
  const flushed=posts.at(-2).data
  assert.equal(flushed.type,'input')
  assert.equal(flushed.text,area.value)
  assert.equal(fire(110),false)
  assert.equal(last().type,'action')
  assert.equal(last().id,43)
  assert.deepEqual(structuredClone(last().inputAccessory),{id:41,selectedRange:{location:2,length:5}})
  frame(editor('🪴Draft',{selectedRange:{location:0,length:0}}))
  assert.deepEqual([area.selectionStart,area.selectionEnd],[2,7])
  frame(editor('🪴**Draft**',{selectedRange:{location:4,length:5}}),{inputAccessoryID:43})
  assert.ok(area.focused&&hasTool())
  assert.equal(area.value,'🪴**Draft**')
  assert.deepEqual([area.selectionStart,area.selectionEnd],[4,9])
  tap('Bold')
  area.value='More recent text'
  area.oninput({isComposing:false})
  frame(editor('🪴Draft'),{inputAccessoryID:43})
  assert.equal(area.value,'More recent text')
  paint()
  const textBox=session.inspect().controls.find(c=>c.label==='Compose')
  const target={x:textBox.x+phone.scale*(16+4*7),y:textBox.y+phone.scale*20}
  session.touch('down',target);session.touch('up',target)
  assert.equal(area.value,'More recent text')
  assert.deepEqual([area.selectionStart,area.selectionEnd],[4,4])
  tap('Hide keyboard')
  assert.equal(last().inputAccessory.id,41)
  assert.equal(last().inputAccessory.selectedRange.location,4)
  frame(editor(area.value,{resignedFirstResponder:true}),{inputAccessoryID:45})
  assert.ok(!area.focused&&!hasTool())
  assert.deepEqual(errors,[])
  session.dispose()
})
