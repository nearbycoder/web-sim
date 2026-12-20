import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { byId,metrics } from '../runtime/devices.mjs'

// Exercise the actual canvas painter without a server, bundled browser build
// or native font dependency. Measure in logical points, like the recognizer.
const script=buildSync({stdin:{contents:`
  export {iosSheet} from './web/ios-modal'
  export {iosMenu} from './web/ios-menu'
  export {Paint} from './web/paint'
`,resolveDir:process.cwd()},bundle:true,format:'iife',globalName:'ui',write:false}).outputFiles[0].text
const realm={
  document:{createElementNS:()=>({setAttribute(){},appendChild(){}})},
  XMLSerializer:class {serializeToString(){return '<svg/>'}},
  Image:class {complete=true;naturalWidth=96},
}
runInNewContext(script,realm)
const {Paint,iosSheet,iosMenu}=realm.ui
const display=metrics(byId.get('iphone-15'))
function draw(tree,m=display,options={}) {
  const events=[],labels=[],boxes=[]
  const ctx=new Proxy({
    measureText(text){return {width:Array.from(text).length*(Number(this.font?.match?.(/(\d+)px/)?.[1])||15)*.53}},
    fillText(text,x,y){labels.push({text,x,y,color:this.fillStyle})},
  },{get:(o,key)=>o[key]??(()=>{})})
  const p=new Paint({getContext:()=>ctx},m)
  const box=p.box.bind(p)
  p.box=(x,y,w,h,r,color,stroke)=>{boxes.push({x,y,w,h,r,color});box(x,y,w,h,r,color,stroke)}
  const args={paint:p,scene:{tree},scroll:0,dark:false,repaint(){},activate:id=>events.push(id),
    focus:item=>events.push('focus '+item.action),back:()=>events.push('back'),...options}
  let maxScroll=0
  for(let depth=1;depth<=Math.max(...tree.map(page=>page.sheet));depth++)maxScroll=iosSheet(args,depth)
  for(const hit of p.controls) {
    assert.ok(hit.width>0&&hit.height>0,hit.label+' has empty bounds')
    assert.ok(hit.x>=m.left&&hit.x+hit.width<=m.width-m.right+.01,hit.label+' exceeds horizontal safe area')
    assert.ok(hit.y>=m.top&&hit.y+hit.height<=m.height-m.bottom+.01,hit.label+' exceeds vertical safe area')
  }
  return {p,labels,boxes,maxScroll,events,hit:label=>p.controls.find(n=>n.label===label),menu:m=>iosMenu(args,m)}
}
const text=(text,size=15)=>({kind:'text',text,font:{family:'Medium',size}})
const image=system=>({kind:'image',system})
const button=(action,accessibility,children)=>({kind:'button',action,accessibility,children})
const field={kind:'field',multiline:true,action:2,text:'',identifier:'editor'}
const cancel={...button(6,'Cancel',[text('Cancel')]),placement:'cancellationAction'}
const draft=[{sheet:1,elements:[
  text('What will',24),button(1,'Ada',[text('Ada',24)]),text(' write today?',24),
  text('Describe a task'),field,button(3,'Attach',[image('plus')]),
  button(4,'Options',[image('cpu'),text('Local model'),image('chevron.up.chevron.down')]),
  button(5,'Run',[image('arrow.up')]),cancel,
]}]
test('the inline button stays in the heading and multiline accessories share a touch row',()=>{
  const profiles=[...byId.values()].filter(device=>device.os==='ios')
  const screens=profiles.flatMap(d=>[false,true].flatMap(rotated=>
    (d.inner?[false,true]:[false]).map(open=>metrics(d,open,rotated))))
  for(const m of screens){
    const {hit,labels,boxes,events,maxScroll}=draw(draft,m,{dark:m.pad})
    const titleRows=new Set(labels.filter(n=>['What will','Ada','write today?'].includes(n.text)).map(n=>n.y))
    assert.ok(titleRows.size>0&&titleRows.size<=2)
    assert.equal(maxScroll,0)
    assert.equal(hit('Attach').y,hit('Options').y)
    assert.equal(hit('Attach').y,hit('Run').y)
    assert.ok(hit('Options').x>=hit('Attach').x+hit('Attach').width)
    assert.ok(hit('Run').x>=hit('Options').x+hit('Options').width-.01)
    assert.ok(hit('Run').height>=44-.01)
    assert.ok(boxes.some(b=>b.r===20&&b.x>=hit('Run').x&&b.x+b.w<=hit('Run').x+hit('Run').width))
    for(const label of ['Ada','Describe a task','Attach','Options','Run','Cancel'])hit(label).perform()
    assert.deepEqual(events,[1,'focus 2',3,4,5,6])
  }
})
test('direct navigation displays Back and clips scrolled list interactions below it',()=>{
  const rows=Array.from({length:24},(_,i)=>button(10+i,'Row '+i,[text('Row '+i),text('Description')]))
  const page={sheet:1,direct:true,collection:'list',elements:[{kind:'title',text:'Browse'},...rows]}
  const first=draw([page])
  assert.ok(first.hit('Back'))
  assert.ok(!first.hit('Dismiss sheet'))
  assert.ok(!first.hit('Row 23'))
  const last=draw([page],display,{scroll:first.maxScroll})
  assert.ok(!last.hit('Row 0'))
  assert.ok(last.hit('Row 23'))
  assert.equal(last.hit('Back').y,first.hit('Back').y)
  for(const hit of last.p.controls)if(hit.label!=='Back')assert.ok(hit.y>=last.hit('Back').y+last.hit('Back').height)
  last.hit('Back').perform()
  assert.deepEqual(last.events,['back'])
})
test('nested forms expose only the top sheet and lay out term/value pairs on a common baseline',()=>{
  const form={sheet:2,detents:['medium'],collection:'form',dismissDisabled:true,elements:[
    {...text('Mode'),role:'term'},{...text('Preview'),role:'definition'},
    {kind:'field',action:21,text:'Address',disabled:true},{kind:'toggle',text:'Keep',action:22,selected:true},
    {...button(23,'Done',[text('Done')]),placement:'confirmationAction'},
  ]}
  const {labels,hit,p,events}=draw([...draft,form])
  assert.ok(!hit('Dismiss sheet'))
  assert.ok(!hit('Address'))
  assert.ok(!hit('Run'))
  assert.ok(!p.text.includes('Ada'))
  const term=labels.find(n=>n.text==='Mode'),definition=labels.find(n=>n.text==='Preview')
  assert.ok(term.x<definition.x)
  assert.equal(term.y,definition.y)
  hit('Keep').perform()
  hit('Done').perform()
  assert.deepEqual(events,[22,23])
})
test('picker and search actions retain their guest labels and disabled choices have no hit',()=>{
  const page={sheet:1,elements:[
    {kind:'picker',children:[{...text('First'),action:20,selected:true},{...text('Second'),action:21,disabled:true}]},
    {kind:'button',action:23,children:[text('Sample'),image('chevron.right')]},
    {kind:'search',action:24,text:'Look up'},
  ]}
  const {hit,events}=draw([page])
  assert.ok(hit('Look up').y<hit('First').y)
  assert.ok(!hit('Second'))
  hit('Look up').perform()
  hit('First').perform()
  hit('Sample').perform()
  assert.deepEqual(events,['focus 24',20,23])
})

test('menu pickers show one current value and retain a full row target beside compact pickers',()=>{
  const children=['System','New York','SF Rounded','Avenir Next','Georgia','Charter','Helvetica Neue','SF Mono','Menlo']
    .map((name,i)=>({...text(name),action:10+i,selected:i===6}))
  const font={kind:'picker',text:'Font',action:20,style:'menu',children}
  const compact={kind:'picker',children:['Auto','Dark','Light'].map((name,i)=>({...text(name),action:21+i,selected:i===0}))}
  const page={sheet:1,collection:'form',elements:[compact,font]}
  const screens=[...byId.values()].filter(d=>d.os==='ios').flatMap(d=>
    (d.inner?[false,true]:[false]).flatMap(open=>[false,true].map(rotated=>metrics(d,open,rotated))))
  for(const m of screens){
    const {hit,labels,events,menu}=draw([page],m,{dark:m.pad})
    const row=hit('Font')
    assert.ok(row?.height>=44&&row.width>=hit('Auto').width*2)
    assert.ok(row.y>=hit('Auto').y+hit('Auto').height)
    const title=labels.find(n=>n.text==='Font'),value=labels.find(n=>n.text==='Helvetica Neue')
    assert.equal(title.y,value.y)
    assert.ok(title.x<value.x)
    for(const c of children){
      assert.ok(!hit(c.text))
      if(!c.selected)assert.ok(!labels.some(n=>n.text===c.text))
    }
    hit('Dark').perform()
    row.perform()
    const popover={items:children,anchor:row,worker:true,scroll:0,limit:0}
    menu(popover)
    assert.ok(!hit('Font')&&!hit('Dark'))
    assert.equal(hit('System')?.height,44)
    if(popover.limit){popover.scroll=popover.limit;menu(popover)}
    assert.equal(hit('Menlo')?.height,44)
    hit('Menlo').perform()
    assert.deepEqual(events,[22,20,18])
  }
  const disabled=draw([{...page,elements:[{...font,disabled:true}]}])
  assert.ok(!disabled.hit('Font'))
  const hidden=draw([{...page,elements:[{...font,text:'',accessibility:'Font'}]}])
  assert.ok(hidden.hit('Font'))
  assert.ok(!hidden.labels.some(n=>n.text==='Font'))
  assert.equal(hidden.labels.filter(n=>n.text==='Helvetica Neue').length,1)
})

test('sheet grouping keeps source line gutters, diff counts, metadata and separate headings intact',()=>{
  const mono=s=>({kind:'text',text:s,font:{family:'Mono',size:13}})
  const tree=[
    [text('Edited'),text('+1,204'),text('−33')],
    [image('doc'),text('Document'),text('·'),text('notes/plan.txt'),text('24 KB')],
    [mono('13'),mono('original()')],
    [mono('14'),mono('15'),text('+'),mono('inserted()')],
    [text('Hello',22)],[button(91,'Guest',[text('Guest',22)])],[text('again',22)],
    [text('•'),text('Welcome')],
  ].map(elements=>({sheet:1,elements}))
  const {labels,events,hit}=draw(tree,display,{layout:new Map()})
  const at=s=>labels.find(n=>n.text===s)
  assert.equal(at('Edited').y,at('+1,204').y)
  assert.equal(at('Edited').y,at('−33').y)
  assert.notEqual(at('+1,204').color,at('−33').color)
  assert.equal(at('Document').y,at('24 KB').y)
  assert.ok(at('notes/plan.txt').y>at('Document').y)
  assert.equal(at('13').y,at('original()').y)
  assert.equal(at('14').y,at('15').y)
  assert.equal(at('15').y,at('inserted()').y)
  assert.ok(at('15').x>at('14').x&&at('+').x>at('15').x)
  assert.equal(at('Hello').y,at('again').y)
  assert.equal(at('•').y,at('Welcome').y)
  hit('Guest').perform()
  assert.deepEqual(events,[91])
})

test('a compact presented toolbar shares width across navigation, leading and trailing actions',()=>{
  const actions=Array.from({length:9},(_,i)=>({...button(20+i,'Action '+i,[image('plus')]),
    placement:i<3?'topBarLeading':'topBarTrailing'}))
  for(const direct of [false,true]) {
    const page={sheet:1,direct,elements:[{kind:'title',text:'Compact'},...actions]}
    const {p,events}=draw([page],{...display,width:320})
    const bar=p.controls.filter(hit=>hit.label!=='Dismiss sheet').sort((a,b)=>a.x-b.x)
    assert.equal(bar.length,actions.length+Number(direct))
    let end=0
    for(const item of bar){
      assert.ok(item.x>=end-.002&&item.width>20)
      end=item.x+item.width
      item.perform()
    }
    assert.equal(new Set(events).size,bar.length)
  }
})
