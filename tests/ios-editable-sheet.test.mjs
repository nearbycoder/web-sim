import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {runInNewContext} from 'node:vm'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import {buildSync} from 'esbuild'
import {byId,metrics} from '../runtime/devices.mjs'
import {digest} from '../runtime/digest.mjs'
import {loadOil} from '../runtime/ios/oil.mjs'
import {unpackIPA} from '../runtime/ios/package.mjs'
import {loadUnicorn} from '../runtime/ios/unicorn.mjs'
import {Views} from '../runtime/ios/views.mjs'
import makeUI from '../runtime/wasm/iosui.mjs'
import {arm64Fixture} from './arm64-fixture.mjs'

const realm={document:{fonts:{addEventListener(){}}}}
runInNewContext(buildSync({stdin:{contents:`
  export {iosSheet} from './web/ios-modal'
  export {editorIndex} from './web/ios-draw'
  export {Paint} from './web/paint'
`,resolveDir:process.cwd()},bundle:true,format:'iife',globalName:'ui',write:false}).outputFiles[0].text,realm)
const phone=metrics(byId.get('iphone-18-pro'))
const uc=await loadUnicorn(MUnicorn)
const oil=await loadOil(await readFile('public/ios.wasm'))
function draw(tree,{display=phone,expanded=false,layout=new Map(),pane,...opts}={}) {
  const labels=[],events=[],lines=[]
  const ctx=new Proxy({
    measureText:text=>({width:Array.from(text).length*8}),
    fillText(text,x,y){labels.push({text,x,y})},
  },{get:(o,key)=>o[key]??(()=>{})})
  const paint=new realm.ui.Paint({getContext:()=>ctx},display)
  paint.line=(x,y,x2,y2)=>lines.push({x,y,x2,y2})
  const range=realm.ui.iosSheet({
    paint,scene:{tree},layout,scroll:0,scrolls:{expanded},dark:false,
    activate:id=>events.push(id),focus:field=>events.push(field),back(){},...opts,
  },pane?0:1,pane)
  const hits=paint.controls
  for(const {x,y,width,height,label} of hits) {
    assert.ok(width>0&&height>0,label)
    assert.ok(x>=display.left&&x+width<=display.width-display.right+.01,label)
    assert.ok(y>=display.top&&y+height<=display.height-display.bottom+.01,label)
  }
  return {hits,labels,lines,events,range,layout,paint,
    hit:label=>hits.find(h=>h.label===label),at:text=>labels.find(l=>l.text===text)}
}

test('both TextField axis initializers read the axis after the binding and keep the original input action',t=>{
  const g=new Views(uc,arm64Fixture(words=>words(0x200,0xd65f03c0)),{oil})
  t.after(()=>g.close())
  g.page={type:'Form',elements:[]}
  const start='_$s7SwiftUI9TextFieldVA2A0C0VRszrlE_4text4axisACyAEG'
  const generic=g.symbol(start+'qd___AA7BindingVySSGAA4AxisOtcSyRd__lufC')
  const localized=g.symbol(start+'AA18LocalizedStringKeyV_AA7BindingVySSGAA4AxisOtcfC')
  const title=g.alloc(16),out=g.alloc(16),[a,b]=g.pair('Prompt'),[c,d]=g.pair('Draft')
  g.put(title,a,b)
  const keyboard=makeUI()
  keyboard.session_begin(false)
  for(const axis of [1,0])for(const fn of [generic,localized]) {
    const binding=g.alloc(8),value=g.alloc(16)
    g.states.set(binding,{type:g.frameworkType('SS'),value,view:0})
    g.put(g.x('SP'),0x100+(fn===localized?axis:1-axis))
    g.call(fn,fn===generic?{0:title,1:0,2:binding,3:c,4:d,5:0x100+axis,8:out}
      :{0:a,1:b,2:0,3:0,4:0,5:binding,6:c,7:d,8:out})
    const field=g.property(g.ptr(out))
    assert.equal(field.text,'Prompt')
    assert.equal(field.value,'Draft')
    assert.equal(!!field.multiline,!!axis)
    assert.equal(keyboard.input_mode(field.kind,false,false,!!field.multiline),axis?'textarea':'text')
    assert.equal(keyboard.input_key('Enter',false,false,false,false),axis?'':'submit')
    const edit=axis?'First\nSecond':'First'
    g.input(field.action,edit)
    assert.equal(g.strAt(value),edit)
  }
})

const tool=(action,accessibility,system='plus')=>({kind:'button',action,accessibility,children:[{kind:'image',system}]})
const field=(action,text,multiline=false)=>({kind:'field',action,text,multiline,value:''})
const page=(elements,parent)=>({sheet:1,elements,parent})
function editable(count=0) {
  const tree=[{...page([tool(11,'Attach'),tool(12,'Format'),tool(13,'Options','ellipsis'),{kind:'divider'},
    {kind:'text',text:'Folder',placement:'topBarLeading'},
    {kind:'button',text:'Save',action:14,placement:'confirmationAction'}]),
    collection:'list',detents:['medium','large']},
    page([field(21,'Subject',true)],0),page([field(22,'Body',true)],0)]
  // SwiftUI mounts sibling views first and evaluates the nested fields later.
  for(let i=0;i<count;i++)tree.push(page([tool(100+i,'Toggle '+i,'circle')],0))
  for(let i=0;i<count;i++)tree.push(page([field(10000+i,'Item '+i)],3+i))
  return tree
}
test('editable list keeps its inset below the fields and pairs delayed controls by parent',()=>{
  const tree=editable(3)
  const original=structuredClone(tree)
  const form=draw(tree)
  assert.equal(form.range,0)
  assert.ok(form.at('Folder').x<form.at('Save').x)
  assert.ok(form.hit('Subject').y<form.hit('Body').y)
  assert.ok(form.hit('Body').y<form.hit('Item 0').y)
  for(let i=0;i<3;i++){
    const button=form.hit('Toggle '+i),input=form.hit('Item '+i)
    assert.ok(button.width>=44&&button.height>=44)
    assert.ok(button.x+button.width<=input.x)
    assert.ok(Math.abs(button.y+button.height/2-input.y-input.height/2)<.01)
    assert.ok(input.y+input.height<=form.hit('Attach').y)
    button.perform()
    input.perform()
    assert.equal(form.events.at(-2),100+i)
    assert.equal(form.events.at(-1),tree[6+i].elements[0])
  }
  assert.deepEqual(tree,original)
})

test('an active vertical field grows, shows its caret at the end and shrinks again on a warm plan',()=>{
  const tree=editable(2)
  const base=draw(tree)
  const repaint=opts=>draw(tree,{layout:base.layout,focused:22,...opts})
  const query='Line one\nLine two\nLine three'
  const changed=repaint({query})
  assert.ok(changed.hit('Body').height>base.hit('Body').height)
  assert.ok(changed.hit('Item 0').y>base.hit('Item 0').y)
  assert.equal(changed.hit('Attach').y,base.hit('Attach').y)
  const draft='Wrapped draft. '.repeat(160)+'\nLast line'
  const long=repaint({query:draft,dark:true})
  const current=long.hit('Body')
  const caret=long.lines.find(l=>l.x===l.x2&&l.y2-l.y>=20)
  assert.ok(caret.x>=current.x&&caret.x<current.x+current.width)
  assert.ok(caret.y>=current.y&&caret.y2<=current.y+current.height)
  assert.ok(long.at('Last line').y>caret.y&&long.at('Last line').y<caret.y2)
  const middle=repaint({query:draft,selectionStart:4,selectionEnd:4})
  const moved=middle.lines.find(l=>l.x===l.x2&&l.y2-l.y>=20)
  assert.ok(moved.y<caret.y)
  const entry=middle.layout.get(tree[2].elements[0])
  assert.equal(realm.ui.editorIndex(middle.paint,entry,moved.x,(moved.y+moved.y2)/2),4)
  const expanded=repaint({query:draft,expanded:true})
  assert.ok(expanded.hit('Body').height>current.height)
  const empty=repaint({query:''})
  assert.equal(empty.hit('Body').height,base.hit('Body').height)
  assert.equal(empty.hit('Item 0').y,base.hit('Item 0').y)
  assert.ok(!empty.paint.text.includes(draft))
  empty.hit('Body').perform()
  assert.deepEqual(empty.events,[tree[2].elements[0]])
  assert.deepEqual(base.events,[])
})

test('scrolling a long saved value reaches its last line, with clipped hits clear of the fixed bar',()=>{
  const tree=editable(1)
  tree[2].elements[0].value='Intro\n'+'Body content\n'.repeat(100)+'Last line'
  const base=draw(tree)
  assert.ok(base.range>1000)
  assert.equal(base.hit('Item 0'),undefined)
  const end=draw(tree,{layout:base.layout,scroll:base.range})
  assert.equal(end.range,base.range)
  assert.ok(end.at('Last line').y<end.hit('Item 0').y)
  assert.ok(end.hit('Body').y>=end.hit('Save').y+end.hit('Save').height)
  assert.equal(end.hit('Attach').y,base.hit('Attach').y)
  assert.ok(end.hit('Item 0').y+end.hit('Item 0').height<=end.hit('Attach').y)
  assert.equal(end.hit('Subject'),undefined)
})

test('the keyboard lifts an adjustable sheet without persisting a detent or obscuring its inset',()=>{
  const tree=editable(2)
  const before=draw(tree)
  for(const keyboardHeight of [220,312]){
    for(const expanded of [false,true]){
      const run=draw(tree,{layout:before.layout,keyboardHeight,expanded,focused:22,query:'Draft\nNext'})
      const edge=phone.height-keyboardHeight
      const bar=run.hit('Attach')
      assert.ok(bar.y+bar.height<=edge&&bar.y+bar.height>=edge-8)
      assert.ok(run.hit('Body').y<before.hit('Body').y)
      assert.ok(run.hit('Item 1').y+run.hit('Item 1').height<=bar.y)
      assert.equal(run.range,0)
    }
  }
  const hidden=draw(tree,{layout:before.layout,focused:22,query:'Draft',keyboardHeight:0})
  assert.equal(hidden.hit('Subject').y,before.hit('Subject').y)
  assert.equal(hidden.hit('Attach').y,before.hit('Attach').y)
})

test('a focused supplementary editor and its original accessory bar fit above the keyboard',()=>{
  const pane={x:0,width:phone.width,rail:false}
  const node={...field(42,'Document',true),inputAccessoryView:[tool(43,'Format'),tool(44,'Insert')]}
  const tree=[{column:'supplementary',elements:[node]}]
  const open=draw(tree,{pane,focused:42,keyboardHeight:220,query:'Editing'})
  const format=open.hit('Format')
  assert.ok(open.hit('Document').y+open.hit('Document').height<=format.y)
  assert.ok(format.y+format.height<=phone.height-220)
  format.perform()
  assert.deepEqual(open.events,[43])
  const hidden=draw(tree,{layout:open.layout,pane,focused:42,keyboardHeight:0})
  assert.ok(hidden.hit('Document').height>open.hit('Document').height)
  assert.ok(hidden.hit('Format').y>format.y)
  assert.equal(draw(tree,{pane,layout:open.layout}).hit('Format'),undefined)
})

test('rotating a warm sheet reveals the original focused row and preserves manual scrolling',()=>{
  const display=metrics(byId.get('iphone-18-pro'),false,true)
  const tree=editable(20)
  const layout=draw(tree).layout
  const opts={layout,display,keyboardHeight:220,focused:10017}
  const start=draw(tree,opts)
  assert.equal(start.hit('Item 17'),undefined)
  const dragged=draw(tree,{...opts,sheetOffset:24})
  assert.equal(dragged.hit('Dismiss sheet').y,start.hit('Dismiss sheet').y+24)
  let scroll
  const proposed=draw(tree,{...opts,revealFocus:offset=>{scroll=offset}})
  assert.ok(scroll>0&&scroll<=proposed.range)
  const shown=draw(tree,{...opts,scroll,revealFocus:()=>assert.fail('Repeated focus reveal')})
  const item=shown.hit('Item 17')
  assert.ok(item.height>=44)
  assert.ok(item.y+item.height<=shown.hit('Attach').y)
  assert.equal(shown.hit('Toggle 17').y+22,item.y+item.height/2)
  const manual=draw(tree,{...opts,scroll:0})
  assert.equal(manual.hit('Item 17'),undefined)
  assert.ok(manual.hit('Subject').height>=44)
})

test('a compact landscape keyboard leaves a visible caret and reachable actions',()=>{
  for(const model of ['iphone-13-mini','iphone-se-1']){
    const display=metrics(byId.get(model),false,true)
    const tree=editable()
    const opts={display,focused:22,query:'Draft',keyboardHeight:220}
    let scroll
    const {layout,range}=draw(tree,{...opts,revealFocus:offset=>{scroll=offset}})
    assert.ok(scroll>0&&scroll<=range,model)
    const current=draw(tree,{...opts,layout,scroll})
    const caret=current.lines.find(l=>l.x===l.x2&&l.y2-l.y>=20)
    const input=current.hit('Body')
    assert.ok(caret.y>=input.y&&caret.y2<=input.y+input.height,model)
    assert.ok(input.y+input.height<=display.height-220)
    const last=draw(tree,{...opts,layout,scroll:range})
    const tool=last.hit('Options')
    assert.ok(tool.y>=last.hit('Save').y+last.hit('Save').height)
    assert.ok(tool.y+tool.height<=display.height-220)
    tool.perform()
    assert.deepEqual(last.events,[13])
    // Shrinking the same keyboard can make room for a fixed inset again.
    const compact={...opts,layout,keyboardHeight:144}
    const first=draw(tree,compact)
    const end=draw(tree,{...compact,scroll:first.range})
    assert.equal(first.hit('Attach').y,end.hit('Attach').y)
    assert.equal(end.hit('Attach').height,44)
    assert.ok(end.hit('Body').height>=44)
    assert.ok(end.hit('Body').y+end.hit('Body').height<=end.hit('Attach').y)
  }
})

test('the live input observes keyboard size changes without reading layout on every frame',async t=>{
  const script=buildSync({entryPoints:['web/ios.ts'],bundle:true,format:'iife',globalName:'bridge',write:false})
  const program=Uint8Array.of(1,2,3).buffer
  const hashes={program:await digest(program)}
  const start=Promise.withResolvers()
  const keyboard={hidden:false,get offsetHeight(){assert.fail('Forced keyboard layout read')}}
  const ctx=new Proxy({measureText:s=>({width:s.length*8})},{get:(target,k)=>target[k]??(()=>{})})
  const element=()=>({getContext:()=>ctx,append(){},replaceChildren(){},setAttribute(){},addEventListener(){},focus(){},blur(){},remove(){}})
  const observers=[],frames=new Map()
  let worker,tick=0,clock=1000,reduced=true
  const env={
    TextEncoder,TextDecoder,crypto,performance:{now:()=>clock},URL,URLSearchParams,location:{origin:'https://sim.invalid'},
    sessionStorage:{getItem:()=>'local-test'},
    document:{createElement:element,getElementById:id=>id==='ios-soft-keyboard'?keyboard:null},
    window:{setInterval(){},setTimeout(){},matchMedia:()=>({matches:reduced})},clearTimeout(){},clearInterval(){},
    requestAnimationFrame:fn=>{frames.set(++tick,fn);return tick},cancelAnimationFrame:id=>frames.delete(id),
    fetch:async url=>{
      assert.match(url,/^\/api\/ios\/example\/(program|assets)$/)
      return {ok:true,arrayBuffer:async()=>program,json:async()=>({})}
    },
    Worker:class {
      constructor(){worker=this}
      postMessage(msg){if(msg.type==='start')start.resolve()}
      terminate(){}
    },
    ResizeObserver:class {
      constructor(fn){this.emit=height=>fn([{borderBoxSize:[{blockSize:height}]}])}
      observe(target,options){
        assert.equal(target,keyboard)
        assert.equal(options.box,'border-box')
        observers.push(this)
      }
      disconnect(){this.disconnected=true}
    },
  }
  runInNewContext(script.outputFiles[0].text,env)
  const session=env.bridge.ios({app:{id:'example',title:'Example',hashes},mount:element(),display:phone,
    error:start.reject,log(){},ready(){},frame(){},source(){},notice(){}})
  t.after(()=>session.dispose())
  await start.promise
  worker.onmessage({data:{type:'frame',tree:editable(1),colors:[],events:[],
    diagnostics:{guest:'Example',phase:'running',views:[],windows:[],blocks:1,calls:2,bindings:3,rebases:4,oil:{layout:5}}}})
  const paint=()=>{for(const fn of [...frames.values()])fn()}
  const hit=label=>session.inspect().controls.find(n=>n.label===label)
  const tap=label=>{
    const h=hit(label),p={x:h.x+h.width/2,y:h.y+h.height/2}
    session.touch('down',p)
    session.touch('up',p)
    paint()
  }
  const resting=hit('Attach').y
  assert.equal(observers.length,0)
  tap('Body')
  observers[0].emit(220)
  paint()
  assert.ok(hit('Attach').y<resting)
  assert.equal(frames.size,0)
  observers[0].emit(220)
  assert.equal(frames.size,0)
  const grabber=()=>hit('Dismiss sheet')
  const medium=grabber().y
  const drag=dy=>{
    const g=grabber()
    const p={x:g.x+g.width/2,y:g.y+g.height/2},end={x:p.x,y:p.y+dy*phone.scale}
    session.touch('down',p)
    clock+=100
    session.touch('move',end)
    paint()
    const before=grabber().y
    clock+=100
    session.touch('up',end)
    paint()
    const after=grabber().y
    assert.ok(dy<0?after<=before:after>=before,'Release reversed the sheet motion')
    for(let i=0;frames.size&&i<120;i++){clock+=16;paint()}
    assert.equal(frames.size,0)
  }
  reduced=false
  drag(-60)
  assert.ok(grabber().y<medium)
  drag(60)
  assert.equal(grabber().y,medium)
  reduced=true
  const device=byId.get('iphone-18-pro')
  session.resize(device,metrics(device,false,true))
  assert.ok(hit('Body').height>=44)
  assert.ok(hit('Body').y+hit('Body').height<=hit('Attach').y)
  session.resize(device,phone)
  keyboard.hidden=true
  observers[0].emit(220)
  paint()
  assert.equal(hit('Attach').y,resting)
  session.event('pause')
  assert.ok(observers[0].disconnected)
  session.event('resume')
  paint()
  assert.equal(observers.length,2)
  keyboard.hidden=false
  observers[0].emit(240)
  assert.equal(frames.size,0)
  session.key('Back')
  paint()
  assert.ok(observers[1].disconnected)
  tap('Subject')
  session.dispose()
  assert.ok(observers[2].disconnected)
})

test('a large set of sibling rows retains field and button identity across command batches',()=>{
  const tree=editable(1030)
  const start=draw(tree)
  assert.ok(!start.hit('Item 1029'))
  const pitch=start.hit('Item 1').y-start.hit('Item 0').y
  const boundary=draw(tree,{scroll:start.range-pitch*4,layout:start.layout})
  const last=draw(tree,{scroll:start.range,layout:start.layout})
  assert.equal(last.range,start.range)
  for(const [frame,i] of [[boundary,1021],[boundary,1022],[last,1029]]){
    const input=frame.hit('Item '+i),toggle=frame.hit('Toggle '+i)
    assert.ok(toggle.x+toggle.width<=input.x)
    input.perform()
    toggle.perform()
    assert.equal(frame.events.at(-2),tree[1033+i].elements[0])
    assert.equal(frame.events.at(-1),100+i)
  }
  last.hit('Attach').perform()
  assert.equal(last.events.at(-1),11)
})

test('a normal settings form keeps its icon rows and section order when the controls are unrelated',()=>{
  const tree=[
    {...page([tool(101,'Import'),tool(102,'Export'),{kind:'divider'},
      {kind:'title',text:'Settings'},{kind:'toggle',text:'Offline',action:103}]),collection:'form'},
    page([{kind:'text',text:'Account',role:'heading'},field(104,'Address')],0),
    page([{kind:'secure',text:'Password',action:105}],0),
    {...page([field(106,'Owned')],0),owner:102},
  ]
  const settings=draw(tree,{focused:105,query:'private'})
  assert.ok(settings.hit('Import').y<settings.hit('Export').y)
  assert.ok(settings.hit('Export').y<settings.hit('Offline').y)
  assert.ok(settings.hit('Offline').y<settings.at('Account').y)
  assert.ok(settings.at('Account').y<settings.hit('Address').y)
  assert.ok(!settings.hit('Owned'))
  assert.ok(!settings.paint.text.includes('private'))
  assert.ok(settings.paint.text.includes('•••••••'))
})

async function offlineGuest(t,ipaPath){
  const {app,binary,resources,images}=await unpackIPA(await readFile(ipaPath),await readFile('public/lzfse.wasm'))
  const deny=t.mock.fn(()=>assert.fail('Offline guest requested external access'))
  const g=new Views(uc,binary,{oil,app,bundle:app.bundle,resources,images,display:phone,tablet:false,
    storage:{},timeZone:'UTC',online:false,airplane:true,request:deny,nwTransport:deny,
    webSocket:deny,openURL:deny,authenticate:deny})
  t.after(()=>{g.close();assert.equal(deny.mock.callCount(),0)})
  g.launch(app.bundle)
  return g
}

const axolotl='.work/github-ipas/Axolotl-iOS.ipa'
test('the offline Settings form retains category rows, controls and full scrolling',{
  skip:!existsSync(axolotl)&&'Optional local Axolotl IPA is unavailable',
},async t=>{
  const g=await offlineGuest(t,axolotl)
  g.advance()
  const settings=g.tree.find(p=>p.type==='SidebarView').elements.find(n=>n.children?.some(c=>c.system==='gearshape'))
  g.activate(settings.action)
  const first=draw(g.tree)
  let bottom=0
  for(const name of ['Appearance','Sync','Security','Siri & Shortcuts','Import & Export']){
    const row=first.hit(name)
    assert.ok(row.y>=bottom&&row.width>phone.width*.8&&row.height>=44,name)
    bottom=row.y+row.height
  }
  assert.equal(first.hit('System').y,first.hit('Light').y)
  assert.ok(first.hit('System').y>bottom&&first.hit('Font').y>first.hit('Dark').y)
  assert.ok(first.range>0)
  const end=draw(g.tree,{layout:first.layout,scroll:first.range})
  assert.equal(end.range,first.range)
  assert.equal(end.hit('Appearance'),undefined)
  assert.equal(end.hit('Done').y,first.hit('Done').y)
  assert.ok(end.hit('Keep tags when exporting').height>=44)
})

const dabble='.work/github-ipas/Dabble-iOS-unsigned.ipa'
test('the offline ARM64 guest exposes usable fields, action bar and checklist rows at the medium detent',{
  skip:!existsSync(dabble)&&'Optional local Dabble IPA is unavailable',
},async t=>{
  const g=await offlineGuest(t,dabble)
  const open=g.tree.flatMap(p=>p.elements).find(n=>n.action&&
    (n.text==='New To-Do'||n.children?.some(c=>c.text==='New To-Do')))
  g.activate(open.action)
  const initial=draw(g.tree)
  assert.equal(initial.range,0)
  assert.ok(initial.at('Inbox').y===initial.at('Done').y)
  const tools=['When','Tags','Checklist','Deadline','Move','More']
  let right=0
  for(const label of tools){
    const hit=initial.hit(label)
    assert.ok(hit.width>=44&&hit.height>=44,label)
    assert.equal(hit.y,initial.hit('When').y)
    assert.ok(hit.x>=right-.01)
    right=hit.x+hit.width
  }
  for(const label of ['New To-Do','Notes']){
    const field=initial.hit(label)
    assert.ok(field.height*phone.scale>=132)
    assert.ok(field.y+field.height<=initial.hit('When').y)
  }
  function tap(label,index=0){
    const frame=draw(g.tree)
    const hit=frame.hits.filter(n=>n.label===label)[index]
    assert.ok(hit,label)
    const chosen=frame.paint.target({x:hit.x+hit.width/2,y:hit.y+hit.height/2})
    assert.equal(chosen,hit)
    chosen.perform()
    return frame.events[0]
  }
  function edit(label,value,index=0){
    const node=tap(label,index)
    assert.equal(node.kind,'field')
    assert.equal(!!node.multiline,label!=='Text field')
    g.input(node.action,value)
  }
  edit('New To-Do','Check the layout')
  edit('Notes','First line\nSecond line')
  for(const [i,text] of ['First item','Second item'].entries()){
    g.activate(tap('Checklist'))
    edit('Text field',text,i)
  }
  g.activate(tap('Mark as done'))
  const ready=draw(g.tree)
  assert.equal(ready.range,0)
  assert.ok(ready.at('First line').y<ready.at('Second line').y)
  assert.ok(ready.at('Second line').y<ready.at('First item').y)
  assert.ok(ready.at('First item').y<ready.at('Second item').y)
  for(const [title,action] of [['First item','Mark as not done'],['Second item','Mark as done']]){
    const check=ready.hit(action)
    assert.equal(ready.at(title).y,check.y+check.height/2)
  }
  g.activate(tap('Done'))
  assert.equal(g.sheets.length,0)
})
