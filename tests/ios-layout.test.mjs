import test from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from 'esbuild'
import {runInNewContext} from 'node:vm'
import {byId,metrics} from '../runtime/devices.mjs'

const {outputFiles}=buildSync({stdin:{contents:`
  export {IOSScroll} from './web/ios-scroll'
  export {IOSGestures} from './web/ios-gestures'
  export {iosActionRail,iosContentBar} from './web/ios-content'
  export {iosScene,title} from './web/ios-scene'
  export {iosSymbol} from './web/ios-symbols'
  export {measureText,drawText} from './web/ios-text'
  export {Paint,inside} from './web/paint'
`,resolveDir:process.cwd()},bundle:true,format:'iife',globalName:'ui',write:false})
const realm={
  Path2D:class {constructor(path){this.path=path}},
  clearTimeout,
  Image:class {complete=true;naturalWidth=96},
}
runInNewContext(outputFiles[0].text,realm)
const {IOSScroll,IOSGestures,iosActionRail,iosContentBar,iosScene,measureText,drawText,Paint}=realm.ui
const duo=metrics(byId.get('iphone-duo'),true)
const phone=metrics(byId.get('iphone-15'))
const text=text=>({kind:'text',text})
const button=(action,accessibility,system,placement)=>({kind:'button',action,accessibility,placement,children:[{kind:'image',system}]})
function canvas(m,tree=[],options={}) {
  const events=[],images=[],labels=[]
  const ctx=new Proxy({
    measureText:t=>({width:Array.from(t).length*7}),
    drawImage(img,x,y,w,h){images.push({url:img.src,x,y,w,h})},
    fillText(text,x,y){labels.push({text,x,y,color:this.fillStyle,font:this.font})},
  },{get:(o,key)=>o[key]??(()=>{})})
  const paint=new Paint({getContext:()=>ctx},m)
  const args={paint,scene:{tree,colors:[]},scroll:0,dark:false,images:{},repaint(){},
    activate:id=>events.push(id),focus:item=>events.push('focus '+item.action),back:()=>events.push('back'),...options}
  return {paint,args,events,labels,images,hit:label=>paint.controls.find(n=>n.label===label)}
}

test('three panes, selected tabs and nested presentations retain independent scroll positions',()=>{
  const s=new IOSScroll()
  const pages=['sidebar','detail','supplementary'].map((column,i)=>({
    column,columnWidth:[240,387,240][i],type:'Page',elements:[{kind:'title',text:'Inbox'}]
  }))
  const tab=identifier=>({kind:'button',placement:'header',selected:true,identifier})
  pages[2].elements.push(tab('Files'))
  const update=(...extra)=>s.update({tree:[...pages,...extra]},duo)
  update()
  assert.equal(s.left,240)
  assert.equal(s.right,627)
  for(const [area,x,position] of [['sidebar',239.999,111.125],['content',240,222.25],['supplementary',627,333.375]]) {
    s.limit(area,500)
    s.select(x)
    assert.equal(s.active,area)
    s.pan(position)
  }
  const offsets=()=>['sidebar','content','supplementary'].map(area=>s.position(area))
  assert.deepEqual(offsets(),[111.125,222.25,333.375])
  pages[2].elements[1]=tab('Changes')
  update()
  assert.deepEqual(offsets(),[111.125,222.25,0])
  pages[2].elements[1]=tab('Files')
  const sheet={sheet:1,type:'Form',elements:[]},nested={sheet:2,type:'Other',elements:[]}
  update(sheet)
  s.select(20)
  assert.equal(s.active,'sheet')
  s.limit('sheet',250);s.pan(100);s.expanded=true
  update(sheet)
  assert.equal(s.expanded,true)
  update(sheet,nested)
  assert.equal(s.depth,2)
  assert.equal(s.expanded,false)
  assert.equal(s.position(),0)
  s.limit('sheet',30);s.pan(42)
  assert.equal(s.position(),30)
  update(sheet)
  assert.equal(s.position(),100)
  update()
  assert.deepEqual(offsets(),[111.125,222.25,333.375])
  s.limit('sidebar',40)
  assert.equal(s.rangeChanged,true)
  assert.deepEqual(offsets(),[40,222.25,333.375])
  for(let i=0;i<90;i++){
    pages[2].elements[1]=tab('History '+i)
    update()
  }
  assert.deepEqual(offsets(),[40,222.25,0])
  s.update({tree:[pages[1]]},phone)
  s.select(0)
  assert.equal(s.active,'content')
  assert.equal(s.position('sidebar'),0)
  s.reset()
  update()
  assert.deepEqual(offsets(),[0,0,0])
})

test('a detent handle expands, collapses and dismisses only after a vertical drag',()=>{
  const scrolls=new IOSScroll()
  scrolls.update({tree:[{sheet:1,type:'Form',elements:[]}]},phone)
  scrolls.limit('sheet',100);scrolls.pan(65)
  const events=[],hit={x:40,y:120,width:300,height:40,perform:()=>events.push('tap')}
  const g=new IOSGestures({controls:()=>[hit],scroll:()=>0,pan:()=>events.push('pan'),repaint(){},
    activate:id=>events.push(id),refresh:()=>events.push('refresh'),back:()=>events.push('back'),
    resizeSheet:expanded=>events.push(expanded)},scrolls.ui)
  function drag(dx,dy,selected=false) {
    g.rows.set(hit,{kind:'grabber',style:'adjustable',selected})
    g.touch('down',{x:100,y:140})
    g.touch('move',{x:100+dx,y:140+dy})
    assert.equal(g.sheetOffset,dy)
    g.touch('up',{x:100+dx,y:140+dy})
    assert.equal(g.sheetOffset,0)
  }
  drag(100,80)
  drag(0,-45)
  drag(1,-46)
  drag(0,54,true)
  drag(0,72,true)
  drag(0,72)
  assert.deepEqual(events,[true,false,'back'])
  assert.equal(scrolls.position(),65)
  assert.equal(scrolls.active,'sheet')
})

test('the unfolded right rail stacks top and bottom controls below status, including dense toolbars',()=>{
  for(const count of [4,8,14]){
    const tools=Array.from({length:count},(_,i)=>button(i+1,'Button '+i,i?'folder':'sidebar.trailing',i%3?'topBarTrailing':'bottomBar'))
    const {args,paint,events}=canvas(duo,[],{dark:count===8})
    iosActionRail(args,tools)
    assert.equal(paint.controls.length,count)
    let prev=224
    for(const hit of [...paint.controls].sort((a,b)=>a.y-b.y)){
      assert.ok(hit.x>=duo.width-duo.right&&hit.x+hit.width<=duo.width)
      assert.ok(hit.y>=prev-.001&&hit.height>0)
      prev=hit.y+hit.height
      hit.perform()
    }
    assert.ok(prev<=duo.height-24+.001)
    assert.equal(events.length,count)
    assert.equal(new Set(events).size,count)
  }
})

function composer() {
  const bar={type:'Composer',elements:[
    {kind:'field',placement:'bottomBar',action:1,text:'Write here'},
    button(2,'Attach','paperclip'),button(3,'Options','cpu'),button(4,'Send','arrow.up')
  ]}
  return [bar,{type:'Strip',axis:1,parent:0,elements:[]},
    {type:'File',parent:1,elements:[{kind:'image',system:'doc'},text('Notes.md'),text('12 KB'),button(5,'Remove notes','xmark')]},
    {type:'Photo',parent:1,elements:[button(6,'Remove photo','xmark')]},
    {type:'Thumbnail',parent:3,elements:[{kind:'image',thumbnail:'data:image/png;base64,aA=='},text('Photo.png')]},
    {type:'Body',elements:[text('Stored conversation text.')]}
  ]
}
test('editor attachment chips consume their own rows, preserve remove targets and disappear from the document',()=>{
  for(const m of [phone,duo,{...phone,width:309}]) {
    const tree=composer()
    const {args,hit,labels,events,images}=canvas(m,tree)
    assert.equal(iosContentBar(args),0)
    assert.equal(labels.filter(n=>n.text==='Notes.md').length,1)
    assert.equal(labels.filter(n=>n.text==='Photo.png').length,1)
    assert.equal(images.filter(n=>n.url?.startsWith('data:image/png')).length,1)
    const first=hit('Remove notes'),second=hit('Remove photo'),field=hit('Write here')
    assert.ok(first&&second&&field)
    assert.ok(first.y+first.height<field.y&&second.y+second.height<field.y)
    if(m.width===309)assert.ok(second.y>first.y)
    else assert.ok(second.x>first.x&&second.y===first.y)
    assert.equal(hit('Send'),undefined)
    first.perform();second.perform();field.perform()
    assert.deepEqual(events,[5,6,'focus 1'])
    const filled=canvas(m,tree,{focused:1,query:'An unsent draft.',dark:true})
    iosContentBar(filled.args)
    filled.hit('Send').perform()
    assert.deepEqual(filled.events,[4])
  }
})

test('the welcome surface places picker and button targets inside every iOS safe area',()=>{
  const form=[{type:'Landing',elements:[
    {...text('Welcome'),font:{family:'Bold',size:24}},
    {kind:'image',system:'doc',width:28},text('Drafts'),text('Review on the go.'),
    {...text('Get started'),font:{family:'Bold',size:19}},
    {kind:'picker',children:[{...text('Private'),action:1,selected:true},{...text('Shared'),action:2}]},
    {...button(3,'Continue','arrow.up'),style:'BorderedProminent'},
    button(4,'Use email','envelope'),button(5,'Help','info.circle')
  ]}]
  for(const d of byId.values())if(d.os==='ios')for(const rotated of [false,true])for(const open of d.inner?[false,true]:[false]) {
    const m=metrics(d,open,rotated)
    const {paint,args,events,hit}=canvas(m,form,{dark:rotated})
    const range=iosScene(args)
    assert.ok(range>=0)
    assert.ok(paint.text.includes('Review on the go.'))
    const view=range?canvas(m,form,{scroll:range}):{paint,args,events,hit}
    if(range)iosScene(view.args)
    for(const n of view.paint.controls){
      assert.ok(n.x>=m.left-.001&&n.x+n.width<=m.width-m.right+.001)
      assert.ok(n.y>=m.top-.001&&n.y+n.height<=m.height-m.bottom+.001)
    }
    assert.ok(view.hit('Help'),d.id+' must reach the last action')
    view.hit('Help').perform()
    assert.deepEqual(view.events,[5])
    hit('Shared')?.perform()
    if(hit('Shared'))assert.equal(events.at(-1),2)
  }
})

test('the composite scene clips hits to each independently scrolling pane and isolates modal controls',()=>{
  const scrolls=new IOSScroll()
  const tree=['sidebar','detail','supplementary'].map((column,i)=>({
    type:'List',column,collection:'list',columnWidth:[240,387,240][i],
    elements:Array.from({length:35},(_,j)=>({kind:'link',action:(i+1)*100+j,children:[text(column+' '+j)]}))
  }))
  function draw() {
    const scene={tree,colors:[]}
    scrolls.update(scene,duo)
    const view=canvas(duo,tree,{scrolls,scroll:scrolls.position()})
    iosScene(view.args)
    return view
  }
  const first=draw()
  assert.ok(first.hit('sidebar 0')&&first.hit('detail 0')&&first.hit('supplementary 0'))
  scrolls.select(200);scrolls.pan(1000)
  scrolls.select(620);scrolls.pan(500)
  scrolls.select(700);scrolls.pan(200)
  const scrolled=draw()
  assert.ok(!scrolled.hit('sidebar 0')&&!scrolled.hit('detail 0')&&!scrolled.hit('supplementary 0'))
  for(const row of scrolled.paint.controls) {
    const [column]=row.label.split(' ')
    const [min,max]={sidebar:[0,240],detail:[240,627],supplementary:[627,867]}[column]
    assert.ok(row.x>=min-.001&&row.x+row.width<=max+.001)
  }
  tree.push({type:'Modal',sheet:1,elements:[button(500,'Confirm','checkmark')]})
  const modal=draw()
  assert.deepEqual(Array.from(modal.paint.controls,n=>n.label),['Dismiss sheet','Confirm'])
  modal.hit('Confirm').perform()
  assert.deepEqual(modal.events,[500])
  tree.pop()
  const restored=draw()
  assert.deepEqual(Array.from(restored.paint.controls,n=>n.label),Array.from(scrolled.paint.controls,n=>n.label))
})

test('a secure alert masks text, stacks wide actions and gives compact pairs separate hit zones',()=>{
  for(const wide of [false,true]){
    const alert={kind:'alert',title:'Verify access',message:'An alert with a long message that wraps onto its own second line.',
      elements:[
        {kind:'secure',action:10,text:'Password',value:'private-value'},
        {kind:'button',action:11,text:'Cancel',role:'cancel'},
        {kind:'button',action:12,text:wide?'Proceed with changes':'Continue'}
      ]}
    const {args,paint,events,hit}=canvas(phone,[],{focused:10,query:'private-value'})
    args.scene.alert=alert
    iosScene(args)
    assert.ok(!paint.text.some(s=>s.includes('private-value')))
    assert.ok(paint.text.includes('•'.repeat(13)))
    const first=hit('Cancel'),second=hit(alert.elements[2].text)
    assert.ok(wide?first.y<second.y:first.y===second.y&&first.x+first.width===second.x)
    hit('Password').perform();first.perform();second.perform()
    assert.deepEqual(events,['focus 10',11,12])
  }
})

test('attributed spans preserve Unicode boundaries, cached glyph positions, colors and code styles',()=>{
  const {paint,labels}=canvas(phone)
  const body={kind:'text',text:'Hello 😀\nfolder/sub/file.ts',runs:[
    {text:'Hello ',strong:true},{text:'😀\n'},{text:'folder/sub/file.ts',code:true,color:'#172839',strike:true}
  ]}
  const layout=measureText(paint,body,49,15)
  assert.equal(layout.leading,22)
  assert.ok(layout.height>=88)
  assert.ok(layout.width<=49)
  assert.equal(layout.spans.map(s=>s.text).join(''),'Hello 😀folder/sub/file.ts')
  assert.equal(layout.spans.find(s=>s.text.includes('😀')).text,'😀')
  assert.equal(measureText(paint,body,49,15),layout)
  measureText(paint,{kind:'text',text:'Replacing scratch storage for the next line'},200)
  drawText(paint,body,layout,14,12,'#121212',false)
  assert.equal(labels[0].x,14)
  assert.equal(labels[0].y,23)
  assert.ok(labels[0].font.startsWith('680 '))
  assert.equal(labels.at(-1).color,'#172839')
  assert.match(labels.at(-1).font,/13px Mono/)
  drawText(paint,body,layout,14,12,'#efefef',true)
  assert.equal(labels.at(-1).color,'#82b8ff')
})

test('warm list scrolling measures only visible labels and invalidates breaks on resize or changed text',()=>{
  const row=i=>({kind:'link',action:i+1,children:[
    {...text('Group '+i),font:{family:'Inter',size:12}},
    {...text('A long row title that wraps into a second line and stays visible '+i),font:{family:'Inter',size:16}},
    text('In progress')
  ]})
  const tree=[{collection:'list',elements:Array.from({length:400},(_,i)=>row(i))}]
  function draw(m,scroll=0) {
    const {paint,args,labels}=canvas(m,tree,{scroll})
    let measurements=0
    paint.ctx.measureText=s=>{measurements++;return {width:7*s.length}}
    const range=iosScene(args)
    return {measurements,range,labels}
  }
  const first=draw(phone),warm=draw(phone,9)
  assert.ok(first.measurements>400)
  assert.ok(warm.measurements<100)
  assert.equal(warm.range,first.range)
  tree[0].elements[0].children[1].text='Short title'
  const changed=draw(phone)
  assert.equal(changed.range,first.range-20)
  assert.ok(changed.labels.some(n=>n.text==='Short title'))
  const wide=draw(duo)
  assert.ok(wide.measurements>=399)
  assert.ok(wide.range<changed.range)
})

test('a warm list rebinds pressed rows and actions after a cancelled paint',()=>{
  const elements=Array.from({length:50},(_,i)=>({kind:'link',action:i+1,text:'Entry '+i}))
  const scene={tree:[{collection:'list',elements}],colors:[]},layout=new Map()
  function draw(scroll,pressed,row){
    const f=canvas(phone,[],{scene,layout,scroll,pressed,row})
    const fills=new Map()
    f.paint.ctx.fillRect=(_x,y)=>fills.set(y,f.paint.ctx.fillStyle)
    iosScene(f.args)
    return {...f,color:name=>fills.get(f.hit(name).y)}
  }
  const first=draw(0,'Entry 5')
  const idle=first.color('Entry 6'),held=first.color('Entry 5')
  assert.ok(idle&&held&&idle!==held)
  const step=first.hit('Entry 6').y-first.hit('Entry 5').y
  assert.throws(()=>draw(step,'Entry 3',()=>{throw Error('cancelled')}),/cancelled/)
  const next=draw(step,'Entry 6')
  assert.equal(next.hit('Entry 6').y,first.hit('Entry 5').y)
  assert.equal(next.color('Entry 5'),idle)
  assert.equal(next.color('Entry 6'),held)
  next.hit('Entry 6').perform()
  assert.deepEqual(next.events,[7])
  assert.deepEqual(first.events,[])
})

test('delayed children stay beside their parents and deeply nested view trees render without recursion',()=>{
  const tree=[{type:'Composer',elements:[{kind:'field',action:1,placement:'bottomBar',text:'Input'}]},
    {type:'Group',elements:[text('Parent')]},
    {type:'Group',elements:[text('Sibling')]},
    {type:'Child',parent:1,elements:[text('After parent')]},
    {type:'Owned',parent:1,owner:42,elements:[text('Hidden owner')]}]
  for(let i=0;i<12000;i++)tree.push({type:'Stack',parent:i?tree.length-1:3,elements:[]})
  tree.at(-1).elements.push(text('Deep text'))
  const {args,labels}=canvas(phone,tree)
  iosContentBar(args)
  assert.deepEqual(labels.map(x=>x.text),['Parent','After parent','Deep text','Sibling','Input'])
})

test('device point projection, edge hit tests, bounded Unicode fitting and wrapping share one paint surface',()=>{
  const {paint,labels}=canvas(duo)
  paint.hit('Select',10.25,18.875,42.25,41.75,()=>{})
  const hit=paint.controls[0]
  assert.equal(realm.ui.inside({x:10.25,y:18.875},hit),true)
  assert.equal(realm.ui.inside({x:52.5,y:18.875},hit),false)
  assert.equal(realm.ui.inside({x:10.25,y:60.625},hit),false)
  const pixel=paint.inspect().controls[0]
  for(const key of ['x','y','width','height'])assert.equal(pixel[key],Math.round(hit[key]*3))
  let count=0
  paint.ctx.measureText=s=>{count++;return {width:Array.from(s).length*7}}
  const long='😀'.repeat(4096)
  paint.label(long,0,20,13,440,'#000','left',35)
  assert.equal(labels[0].text,'😀😀😀😀…')
  assert.ok(count<=15)
  assert.ok(paint.inspect().text.includes(long))
  paint.wrap('One two three four five',10,44,49,14,520,'#222',2)
  assert.deepEqual(labels.slice(1).map(n=>[n.text,n.y]),[['One two',44],['three',63]])
})

test('long packed paragraphs restore after a landing pass and seek exact visible baselines',()=>{
  const {paint,labels}=canvas(phone)
  const lines=Array.from({length:4096},(_,i)=>'Line-'+i)
  const node=text(lines.join('\n'))
  const layout=measureText(paint,node,175,15)
  assert.equal(layout.spans.length,lines.length)
  assert.equal(layout.geometry.byteLength,16*lines.length)
  const landing=canvas(phone,[{elements:[text('Independent layout'),{kind:'button',text:'Continue',action:9}]}])
  iosScene(landing.args)
  const h=layout.leading
  for(const y of [0,-127*h-h/2,-2048*h-h/2,-2048*h-h/2-.125,-4095*h,-5000*h]) {
    labels.length=0
    drawText(paint,node,layout,-3.125,y,'#112233',false)
    const expected=lines.map((line,i)=>[line,-3.125,y+i*h+h/2])
      .filter(([,x,baseline])=>baseline>=-h&&baseline<=phone.height+h)
    assert.deepEqual(labels.map(n=>[n.text,n.x,n.y]),expected)
  }
})

test('compact toolbars keep leading and trailing buttons distinct and reserve a working search field',()=>{
  for(const width of [240,320,390,660])for(const inline of [false,true]){
    const m={...phone,width}
    const lead=button(1,'Back to library','folder','topBarLeading')
    const top=Array.from({length:5},(_,i)=>button(10+i,'Tool '+i,'ellipsis','topBarTrailing'))
    const bottom=Array.from({length:6},(_,i)=>button(20+i,'Bar '+i,'plus','bottomBar'))
    const field={kind:inline?'field':'search',text:'Search',action:30,placement:inline?'bottomBar':undefined}
    const page={collection:'list',elements:[
      {kind:'search',action:31,text:'Hidden',hidden:true},{kind:'title',text:'Library'},
      field,lead,...top,...bottom,{kind:'link',action:40,text:'Text-only link'}
    ]}
    const {args,paint,hit,labels,events}=canvas(m,[page])
    iosScene(args)
    assert.ok(hit('Back to library').x<hit('Tool 0').x)
    assert.ok(hit('Search').width>=70)
    assert.ok(!hit('Hidden'))
    assert.ok(labels.some(n=>n.text==='Text-only link'))
    for(const row of [paint.controls.filter(h=>h.y===hit('Back to library').y),paint.controls.filter(h=>h.y===hit('Search').y)]) {
      let right=m.left
      for(const h of row.sort((a,b)=>a.x-b.x)){
        assert.ok(h.x>=right-.01&&h.width>0&&h.x+h.width<=width-m.right+.01,h.label)
        right=h.x+h.width
      }
    }
    hit('Back to library').perform()
    hit('Tool 4').perform()
    hit('Bar 5').perform()
    hit('Search').perform()
    hit('Text-only link').perform()
    assert.deepEqual(events,[1,14,25,'focus 30',40])
  }
})

test('document actions wrap inside narrow panes and editor controls have disjoint hit bounds',()=>{
  const body=Array.from({length:12},(_,i)=>button(10+i,'Action '+i,'doc'))
  const editor=Array.from({length:7},(_,i)=>button(30+i,'Editor '+i,i===6?'arrow.up':'plus','bottomBar'))
  const pages=[
    {type:'Composer',elements:[{kind:'secure',action:1,placement:'bottomBar',text:'Code',value:'private-value'},...editor]},
    {type:'Body',elements:body},
    {type:'Table',axis:1,elements:[{...text('Name'),font:{family:'Bold',size:14}},
      {...text('Date'),font:{family:'Bold',size:14}},text('Document'),text('Today')]},
    {type:'Source',axis:1,elements:[text('Plain text'),button(50,'Copy','doc.on.doc'),
      {...text('println(123)'),font:{family:'Mono',size:12}}]},
    {type:'Bullets',elements:[text('1.'),text('Item one'),text('•'),text('Item two')]},
  ]
  const m={...phone,width:245}
  const {args,labels,hit,events,paint}=canvas(m,pages,{layout:new Map()})
  iosScene(args)
  assert.ok(hit('Action 0').y<hit('Action 11').y)
  for(const controls of [body,editor]){
    for(const [index,node] of controls.entries()){
      const h=hit(node.accessibility)
      assert.ok(h.x>=0&&h.x+h.width<=m.width)
      if(index>0){
        const prev=hit(controls[index-1].accessibility)
        assert.ok(prev.y+prev.height<=h.y||prev.x+prev.width<=h.x+.001)
      }
      h.perform()
    }
  }
  assert.deepEqual(events,[...body,...editor].map(n=>n.action))
  assert.ok(!JSON.stringify(paint.inspect()).includes('private-value'))
  assert.ok(labels.some(n=>n.text==='•'.repeat(13)))
  const label=s=>labels.find(n=>n.text===s)
  assert.equal(label('Name').y,label('Date').y)
  assert.ok(label('Document').x<label('Today').x)
  assert.equal(label('1.').y,label('Item one').y)
  assert.equal(label('•').y,label('Item two').y)
  assert.ok(label('println(123)').font.includes('Mono'))
  hit('Copy').perform()
  assert.equal(events.at(-1),50)
})

test('common system symbols use distinct cached vector paths and keep guest accessibility labels',()=>{
  const {paint}=canvas(phone),paths=[]
  paint.ctx.stroke=path=>{if(path)paths.push(path)}
  paint.ctx.fill=path=>{if(path)paths.push(path)}
  const draw=name=>realm.ui.iosSymbol(paint,name,10,20,24,'#111')
  const symbols=['checkmark.shield','number','bolt','calendar.badge.clock','magnifyingglass','chevron.left',
    'chevron.right','doc.on.doc','xmark.circle','checkmark.circle','info.circle','arrow.up']
  const signatures=symbols.map(name=>{
    paths.length=0
    assert.equal(draw(name),true)
    assert.ok(paths.length)
    const original=paths.slice()
    paths.length=0
    draw(name)
    assert.ok(paths.every((p,i)=>original[i]===p))
    return paths.map(p=>p.path).join(' ')
  })
  assert.equal(new Set(signatures).size,symbols.length)
  assert.equal(draw('unrecognized.system.icon'),false)
  const item=button(32,undefined,'sidebar.left')
  assert.equal(realm.ui.title(item),'Toggle sidebar')
  item.children.unshift({...text('Hidden'),hidden:true})
  assert.equal(realm.ui.title(item),'Toggle sidebar')
  item.accessibility='Open the library'
  assert.equal(realm.ui.title(item),'Open the library')
})

test('system menus and toolbars draw synchronously without allocating image elements',()=>{
  const {paint,images}=canvas(phone)
  const paths=[]
  paint.ctx.stroke=path=>paths.push({path:path.path,mode:'stroke'})
  paint.ctx.fill=(path,rule)=>{assert.equal(rule,'evenodd');paths.push({path:path.path,mode:'fill'})}
  const names=`
    archivebox arrow.clockwise arrow.down.right.and.arrow.up.left arrow.triangle.branch
    arrow.triangle.pull arrow.turn.down.right arrow.up arrow.up.arrow.down
    arrow.up.left.and.arrow.down.right arrow.up.right arrow.up.right.square bell bell.badge
    bell.badge.fill bell.fill bolt bolt.horizontal bolt.trianglebadge.exclamationmark book brain
    bubble.left bubble.left.and.text.bubble.right bubble.left.fill calendar.badge.clock camera
    chart.bar checkmark checkmark.checkmark checkmark.circle checkmark.circle.fill checkmark.shield
    checkmark.square.fill chevron.down chevron.left.chevron.right
    chevron.left.forwardslash.chevron.right chevron.right chevron.right.2 chevron.up
    chevron.up.chevron.down circle.dashed clock cpu doc doc.badge.gearshape doc.badge.plus doc.fill
    doc.on.doc doc.plaintext doc.richtext doc.text doc.text.fill ellipsis ellipsis.bubble
    envelope.badge envelope.open exclamationmark.circle exclamationmark.shield externaldrive
    externaldrive.badge.icloud face.smiling flame folder gear gearshape globe hand.thumbsdown
    hand.thumbsup info.circle info.circle.fill internaldrive key keyboard line.3.horizontal.decrease
    line.3.horizontal.decrease.circle line.3.horizontal.decrease.circle.fill list.bullet.rectangle
    lock macwindow.badge.plus magnifyingglass mic mic.fill minus network network.slash number
    paperclip pencil person person.2 person.2.fill person.crop.circle person.fill photo pin pin.slash
    play.fill plus plus.square plusminus point.3.connected.trianglepath.dotted
    point.3.filled.connected.trianglepath.dotted rectangle.portrait.and.arrow.right safari server.rack
    shippingbox sidebar.left sidebar.trailing slider.horizontal.3 sparkles square square.and.arrow.up
    square.and.pencil square.stack.3d.up star.fill stop.fill terminal terminal.fill testtube.2
    text.bubble text.bubble.fill text.word.spacing trash tray waveform.path.ecg xmark xmark.circle
    xmark.circle.fill
  `.trim().split(/\s+/)
  const draw=name=>{
    paths.length=0
    assert.equal(realm.ui.iosSymbol(paint,name,5,7,18,'#eee'),true,name)
    assert.ok(paths.length>0 && paths.every(p=>p.path?.startsWith('M')),name)
    return paths.map(p=>p.mode+' '+p.path).join(' ')
  }
  for(const name of names)draw(name)
  for(const [a,b] of [['sidebar.left','sidebar.right'],['chevron.left','chevron.right'],
    ['checkmark.circle','checkmark.circle.fill'],['network','network.slash'],['pin','pin.slash'],
    ['person','person.fill'],['folder','folder.fill'],['bell','bell.badge'],
    ['line.3.horizontal.decrease.circle','line.3.horizontal.decrease.circle.fill']]){
    assert.notEqual(draw(a),draw(b),a)
  }
  draw('sidebar.right')
  assert.equal(paths.at(-1).path.match(/H/g).length,3)
  assert.equal(images.length,0)
  for(const name of ['','never.seen','x'.repeat(70000)]){
    paths.length=0
    assert.equal(realm.ui.iosSymbol(paint,name,5,7,18,'#eee'),false)
    assert.equal(paths.length,1)
  }
})

test('cached scene plans stay isolated between devices and rebind the active field on every paint',()=>{
  const one=canvas(phone,composer(),{layout:new Map(),focused:1,query:'First text'})
  const two=canvas(duo,[
    {type:'List',collection:'list',column:'sidebar',columnWidth:240,elements:[{kind:'link',action:3,text:'Sidebar'}]},
    {type:'Empty',column:'detail',columnWidth:627,elements:[text('No selection')]},
    {type:'Form',sheet:1,elements:[button(90,'Apply','checkmark')]}
  ],{layout:new Map()})
  for(let step=0;step<4;step++){
    const current=step%2?two:one
    current.paint.controls=[];current.paint.text=[]
    current.labels.length=0
    iosScene(current.args)
    if(current===one){
      assert.ok(one.hit('Write here'))
      assert.ok(one.labels.some(x=>x.text===one.args.query))
      assert.ok(!one.hit('Apply'))
      one.args.query='Updated draft'
    }else{
      assert.ok(!two.hit('Sidebar')&&!two.hit('Write here'))
      assert.ok(two.hit('Dismiss sheet'))
      two.hit('Apply').perform()
    }
  }
  assert.deepEqual(two.events,[90,90])
})
