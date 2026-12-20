import test from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {buildSync} from 'esbuild'
import {digest} from '../runtime/digest.mjs'
import {metrics,byId} from '../runtime/devices.mjs'
import makeUI from '../runtime/wasm/iosui.mjs'
import makePrompt from '../runtime/wasm/fileprompt.mjs'

const script=buildSync({entryPoints:['web/ios.ts'],bundle:true,format:'iife',globalName:'bridge',write:false}).outputFiles[0].text
const phone=metrics(byId.get('iphone-15'))
const duo=metrics(byId.get('iphone-duo'),true)
const diagnostics={guest:'Cosmos',phase:'running',blocks:1,calls:2,windows:[],bindings:3,rebases:4,oil:{layout:5},views:[]}

function makeCtx() {
  const calls={font:0,fillStyle:0,strokeStyle:0,textAlign:0}
  const state={font:'10px sans-serif',fillStyle:'#000',strokeStyle:'#000',textAlign:'start'}
  const stack=[]
  class FakeCtx {
    measureText(t){return {width:t.length*7}}
    createLinearGradient(){return {addColorStop(){}}}
    setTransform(){} clearRect(){} beginPath(){} roundRect(){} rect(){} fill(){} stroke(){}
    moveTo(){} lineTo(){} arc(){} fillText(){} clip(){} drawImage(){} translate(){} scale(){} quadraticCurveTo(){} bezierCurveTo(){} closePath(){}
    save(){stack.push({...state})}
    restore(){const s=stack.pop();if(s)Object.assign(state,s)}
    get font(){return state.font} set font(v){calls.font++;state.font=v}
    get fillStyle(){return state.fillStyle} set fillStyle(v){calls.fillStyle++;state.fillStyle=v}
    get strokeStyle(){return state.strokeStyle} set strokeStyle(v){calls.strokeStyle++;state.strokeStyle=v}
    get textAlign(){return state.textAlign} set textAlign(v){calls.textAlign++;state.textAlign=v}
  }
  return {ctx:new FakeCtx(),calls,state}
}

function makeNode(tag,ctxRef) {
  const attrSets=[]
  return {
    tag,children:[],attributes:{},attrSets,classList:{remove(){}},listeners:{},value:'',
    getContext:()=>ctxRef.ctx,
    setAttribute(k,v){this.attributes[k]=v;attrSets.push([k,v])},
    removeAttribute(k){delete this.attributes[k]},
    addEventListener(k,fn){this.listeners[k]=fn},
    append(...nodes){for(const n of nodes){this.children.push(n);if(typeof n==='object')n.parent=this}},
    appendChild(n){this.append(n)},
    replaceChildren(...nodes){this.children=[];this.append(...nodes)},
    remove(){if(this.parent)this.parent.children=this.parent.children.filter(n=>n!==this)},
    querySelector(k){return this.children.find(n=>n.tag===k)},
    focus(){this.focused=true},blur(){this.focused=false},
  }
}

async function mountSession() {
  const ctxRef=makeCtx(),posts=[],timers=new Map(),rafs=new Map()
  const mount=makeNode('main',ctxRef),body=makeNode('body',ctxRef)
  const program=Uint8Array.of(1,2,3,4).buffer,assets={images:{},resources:{}}
  const hashes={program:await digest(program),resources:await digest(new TextEncoder().encode('{}'))}
  let worker,seq=0
  const {promise,resolve}=Promise.withResolvers()
  const realm={URL,URLSearchParams,TextEncoder,TextDecoder,crypto,performance,location:{origin:'https://sim.invalid'},
    sessionStorage:{getItem:()=>'profile-1'},
    document:{body,createElement:tag=>makeNode(tag,ctxRef),createTextNode:s=>s,createElementNS:(_,tag)=>makeNode(tag,ctxRef)},
    Image:class {complete=true;naturalWidth=96},XMLSerializer:class {serializeToString(){return '<svg/>'}},
    fetch:async()=>({ok:true,arrayBuffer:async()=>program,json:async()=>assets}),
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
    }
  }
  runInNewContext(script,realm)
  const session=realm.bridge.ios({app:{id:'cosmos',title:'Cosmos',bundle:'cosmos.test',hashes},mount,display:phone,dark:false,
    error(e){throw new Error(e)},notice(){},home(){},source(){},log(){},ready(){},frame(){},request(){}})
  await promise
  const frame=(tree,options={})=>worker.onmessage({data:{type:'frame',tree,diagnostics,events:[],colors:[],...options}})
  const tap=label=>{
    const hit=session.inspect().controls.find(c=>c.label===label)
    assert.ok(hit,label)
    const p={x:hit.x+hit.width/2,y:hit.y+hit.height/2}
    session.touch('down',p);session.touch('up',p)
  }
  const paint=()=>{for(const [,fn] of [...rafs])fn()}
  return {session,mount,posts,ctxRef,frame,tap,paint,
    canvas:mount.querySelector('canvas'),input:mount.querySelector('input'),area:mount.querySelector('textarea'),
    last:()=>posts.at(-1).data}
}

test('iosui Oil exports cover multiline input routing, picker multi-rules, pane names and worker routes',()=>{
  const ui=makeUI()
  ui.session_begin(false);ui.pane_reset()
  assert.equal(ui.input_mode('field',true,false,true),'textarea')
  assert.equal(ui.input_multiline(),true)
  assert.equal(ui.input_key('Enter',false,false,false,false),'')
  assert.equal(ui.input_key('Enter',false,false,true,false),'')
  assert.equal(ui.input_key('Enter',true,false,false,false),'submit')
  assert.equal(ui.input_key('Enter',false,true,false,false),'submit')
  assert.equal(ui.input_key('Enter',true,false,false,true),'')
  assert.equal(ui.input_key('Escape',false,false,false,false),'blur')
  assert.equal(ui.bridge_key('Enter',false,false,false),'submit')

  assert.equal(ui.input_mode('search',true,false,true),'search')
  assert.equal(ui.input_multiline(),false)
  assert.equal(ui.input_key('Enter',false,false,false,false),'submit')
  assert.equal(ui.input_mode('secure',true,false,true),'password')
  assert.equal(ui.input_multiline(),false)
  ui.input_blur()
  assert.equal(ui.bridge_key('Enter',false,false,false),'')

  const picker=makePrompt()
  assert.equal(picker.accepts_any('IMAGE/PNG','application/pdf,image/*'),true)
  assert.equal(picker.accepts_any('text/plain','application/pdf,image/*'),false)
  assert.equal(picker.accepts_any('text/plain',''),true)
  picker.picker_setup('file',true,3)
  assert.match(picker.picker_summary(),/up to %n files/)
  assert.match(picker.picker_error('count'),/most %n/)
  assert.match(picker.picker_error('size'),/8 MiB/)
  assert.match(picker.picker_error('read'),/could not read/)

  ui.pane_begin(800000,0,0)
  const area=ui.pane_page_named(0,'sidebar',240000,false,'Sidebar')
  assert.equal(area,0)
  ui.pane_node(area,'title','','Inbox','',false,false,'')
  ui.pane_finish()
  assert.equal(ui.pane_area(),'sidebar')
  ui.pane_bound('sidebar',500000)
  ui.pane_pan(120000)
  assert.equal(ui.pane_scroll('sidebar'),120000)
  assert.equal(ui.in_rect(5000,5000,0,0,10000,10000),true)
  assert.equal(ui.in_rect(10000,5000,0,0,10000,10000),false)

  assert.equal(ui.worker_route('events',false,0,0),1)
  assert.equal(ui.worker_route('frame',false,0,0),4)
  assert.equal(ui.worker_route('permission',false,0,0),5)
  assert.equal(ui.worker_route('external',false,0,0),6)
  assert.equal(ui.worker_route('authentication',false,0,0),7)
  assert.equal(ui.worker_route('error',false,0,0),8)
})

test('Cosmos multiline TextEditor uses textarea, allows newline on Enter and submits on Cmd/Ctrl+Enter',async()=>{
  const {session,frame,tap,input,area,last,posts}=await mountSession()
  const tree=[{sheet:1,type:'Composer',elements:[
    {kind:'search',action:1,identifier:'search',text:'Search'},
    {kind:'field',multiline:true,action:2,identifier:'composer',text:'Ask anything'},
  ]}]
  frame(tree)

  // Multiline field focuses textarea and blurs input
  tap('Ask anything')
  assert.equal(area.focused,true)
  assert.equal(input.focused,false)
  area.value='Line 1'
  area.oninput({isComposing:false})

  // Plain Enter in multiline does NOT preventDefault or submit
  let prevented=false
  area.onkeydown({key:'Enter',metaKey:false,ctrlKey:false,shiftKey:false,isComposing:false,preventDefault(){prevented=true}})
  assert.equal(prevented,false)
  assert.equal(area.focused,true)
  assert.equal(posts.length,1)

  // IME composing Cmd+Enter does NOT submit
  area.onkeydown({key:'Enter',metaKey:true,ctrlKey:false,shiftKey:false,isComposing:true,preventDefault(){prevented=true}})
  assert.equal(prevented,false)
  assert.equal(area.focused,true)

  // Cmd+Enter submits with submit:true and blurs
  area.value='Line 1\nLine 2'
  area.onkeydown({key:'Enter',metaKey:true,ctrlKey:false,shiftKey:false,isComposing:false,preventDefault(){prevented=true}})
  assert.equal(prevented,true)
  assert.equal(area.focused,false)
  assert.equal(area.value,'')
  assert.deepEqual({...last()},{type:'input',id:2,kind:'field',identifier:'composer',placeholder:'Ask anything',text:'Line 1\nLine 2',submit:true})

  // Ctrl+Enter also submits
  tap('Ask anything')
  area.value='Ctrl submit'
  prevented=false
  area.onkeydown({key:'Enter',metaKey:false,ctrlKey:true,shiftKey:false,isComposing:false,preventDefault(){prevented=true}})
  assert.equal(prevented,true)
  assert.equal(last().submit,true)
  assert.equal(last().text,'Ctrl submit')

  // Switching to single-line search focuses <input> and Enter submits
  tap('Search')
  assert.equal(input.focused,true)
  assert.equal(input.type,'search')
  input.value='swiftui'
  prevented=false
  input.onkeydown({key:'Enter',metaKey:false,ctrlKey:false,shiftKey:false,isComposing:false,preventDefault(){prevented=true}})
  assert.equal(prevented,true)
  assert.equal(input.focused,false)
  assert.deepEqual({...last()},{type:'input',id:1,kind:'search',identifier:'search',placeholder:'Search',text:'swiftui',submit:true})

  // Escape flushes dirty input WITHOUT submit:true
  tap('Search')
  input.value='draft only'
  input.oninput({isComposing:false})
  input.onkeydown({key:'Escape',metaKey:false,ctrlKey:false,shiftKey:false,isComposing:false,preventDefault(){}})
  assert.equal(last().text,'draft only')
  assert.equal('submit' in last(),false)

  session.dispose()
})

test('aria-label sync is dirty-checked and Canvas2D state cache elides redundant assignments',async()=>{
  const {session,frame,paint,canvas,ctxRef}=await mountSession()
  const tree=label=>[{sheet:1,type:'Feed',elements:[
    {kind:'text',text:label},
    {kind:'text',text:'Item 1'},
    {kind:'text',text:'Item 2'},
    {kind:'text',text:'Item 3'},
  ]}]
  frame(tree('Alpha'))
  const ariaWrites=()=>canvas.attrSets.filter(([k])=>k==='aria-label')
  assert.equal(ariaWrites().length,1)
  assert.match(canvas.attributes['aria-label'],/Cosmos · .*Alpha/)

  // Identical frame and repaint must NOT mutate aria-label again
  frame(tree('Alpha'))
  paint()
  assert.equal(ariaWrites().length,1)

  // Changed text updates aria-label once
  frame(tree('Beta'))
  assert.equal(ariaWrites().length,2)
  assert.match(canvas.attributes['aria-label'],/Beta/)

  // Canvas2D state cache skips redundant font/fillStyle/textAlign writes and respects save/restore + resize
  const {ctx,calls}=ctxRef
  const beforeFont=calls.font,beforeFill=calls.fillStyle
  ctx.font='400 15px Inter, sans-serif'
  ctx.font='400 15px Inter, sans-serif'
  ctx.font='400 15px Inter, sans-serif'
  ctx.fillStyle='#112233'
  ctx.fillStyle='#112233'
  assert.equal(calls.font-beforeFont,1)
  assert.equal(calls.fillStyle-beforeFill,1)

  ctx.save()
  ctx.fillStyle='#445566'
  ctx.restore()
  const afterRestore=calls.fillStyle
  ctx.fillStyle='#112233'
  assert.equal(calls.fillStyle,afterRestore)

  // Resize resets the Canvas2D cache so reassigned state propagates after canvas clear
  session.resize(null,duo)
  const afterResize=calls.fillStyle
  ctx.fillStyle='#112233'
  assert.equal(calls.fillStyle-afterResize,1)

  session.dispose()
})
