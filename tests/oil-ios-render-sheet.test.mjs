import assert from 'node:assert/strict'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'
import {buildSync} from 'esbuild'
import {byId,metrics} from '../runtime/devices.mjs'

// Use the production bridge with a deterministic font and an isolated
// document so a font load can be delivered between two cached paints.
const script=buildSync({stdin:{contents:`
  export {iosSheet} from './web/ios-modal'
  export {iosScene} from './web/ios-scene'
  export {IOSScroll} from './web/ios-scroll'
  export {Paint} from './web/paint'
`,resolveDir:process.cwd()},bundle:true,format:'iife',globalName:'ui',write:false}).outputFiles[0].text
const fonts=[],realm={document:{fonts:{addEventListener:(name,callback)=>fonts.push(callback)}}}
runInNewContext(script,realm)
const phone=metrics(byId.get('iphone-15')),tablet=metrics(byId.get('ipad-air-13'))
const text=(text,size=16)=>({kind:'text',text,font:{family:'Medium',size}})
const icon=system=>({kind:'image',system})
const divider={kind:'divider'}
function sheet(elements,extra={}) {
  return fixture({tree:[{type:'Form',sheet:1,collection:'form',elements,...extra}]},args=>realm.ui.iosSheet(args,1))
}
function fixture(scene,render=realm.ui.iosScene) {
  const layout=new Map()
  return function draw({display=phone,advance=7,...options}={}) {
    const actions=[],labels=[],rows=[]
    let reads=0
    const ctx=new Proxy({
      measureText(s){reads++;return {width:s.length*advance}},
      fillText(text,x,y){labels.push({text,x,y,color:this.fillStyle})}
    },{get:(o,k)=>o[k]??(()=>{})})
    const paint=new realm.ui.Paint({getContext:()=>ctx},display)
    const args={paint,layout,scene,dark:false,scroll:0,activate:id=>actions.push(id),row:row=>rows.push(row),
      focus:n=>actions.push('focus '+n.action),back:()=>actions.push('back'),...options}
    const range=render(args)
    return {range,actions,rows,reads,labels,text:paint.text,at:s=>labels.find(n=>n.text===s),
      hit:s=>paint.controls.find(n=>n.label===s)}
  }
}

test('sheet batches keep a split inline heading and term pair intact across two boundaries',()=>{
  const gap=Array(1023).fill(divider)
  const draw=sheet([...gap,text('Review',22),{kind:'button',action:0x100000009,children:[text('Ada',22)]},text('today',22),
    ...gap,{...text('Mode'),role:'term'},{...text('Public'),role:'definition'},{kind:'button',text:'Done',action:22}])
  const first=draw()
  assert.ok(first.range>24000)
  assert.equal(first.hit('Ada'),undefined)
  const heading=draw({scroll:gap.length*12})
  assert.equal(heading.at('Review').y,heading.at('today').y)
  heading.hit('Ada').perform()
  assert.deepEqual(heading.actions,[0x100000009])
  const last=draw({scroll:first.range})
  assert.equal(last.at('Mode').y,last.at('Public').y)
  assert.ok(last.at('Public').x>last.at('Mode').x)
  last.hit('Done').perform()
  assert.deepEqual(last.actions,[22])
  assert.deepEqual(first.actions,[])
})

test('warm form rows skip hidden measurements and recompute heights after font or width changes',()=>{
  const rows=Array.from({length:300},(_,i)=>({kind:'button',action:i+1,
    children:[text('Section '+i),text('A secondary line describing the selected option. '.repeat(3))]}))
  const draw=sheet(rows),initial=draw()
  const last=draw({scroll:initial.range})
  assert.ok(initial.reads>rows.length)
  assert.ok(last.reads<100)
  assert.equal(last.range,initial.range)
  assert.ok(last.hit('Section 299'))
  const wider=draw({display:tablet})
  assert.ok(wider.range<initial.range)
  fonts.forEach(f=>f())
  const changed=draw({display:tablet,advance:15})
  assert.ok(changed.reads>rows.length)
  assert.ok(changed.range>wider.range)
  assert.ok(draw({display:tablet,advance:15,scroll:changed.range}).hit('Section 299'))
})

test('one cached form can expand, edit and rebind its controls without retaining a draft or old callbacks',()=>{
  const draw=sheet([{kind:'secure',text:'Code',action:4,value:'stored'},text('Description'),
    {kind:'field',multiline:true,action:7,text:''},
    {kind:'button',accessibility:'Add',children:[icon('plus')],action:8},
    {kind:'button',accessibility:'Run',children:[icon('arrow.up')],action:9},
    {kind:'picker',children:[{...text('Draft'),action:11},{...text('Skip'),action:12,hidden:true}]}],
    {detents:['medium','large']})
  const secret=draw({focused:4,query:'private draft'})
  assert.ok(secret.text.includes('•'.repeat(13)))
  assert.ok(!JSON.stringify(secret.text).includes('private draft'))
  const current=draw({focused:7,query:'Visible description',scrolls:{expanded:true}})
  assert.ok(current.hit('Code').y<secret.hit('Code').y)
  assert.ok(current.text.includes('Visible description'))
  assert.ok(!current.hit('Skip'))
  for(const label of ['Description','Add','Run','Draft'])current.hit(label).perform()
  assert.deepEqual(current.actions,['focus 7',8,9,11])
  assert.deepEqual(secret.actions,[])
  assert.ok(!draw().text.includes('Visible description'))
})

test('large child sets retain hints, numeric suffixes and active hits beyond the shape buffer',()=>{
  const children=[{...icon('book'),accessibility:'Collection'},text('Edits'),...Array(32768).fill({kind:'spacer'}),
    text('+1,202'),text('−31'),{...icon('checkmark'),accessibility:'Chosen'}]
  const draw=sheet([{kind:'link',children,action:19}])
  const row=draw()
  assert.ok(row.text.includes('Collection')&&row.text.includes('Chosen'))
  assert.equal(row.at('+1,202').y,row.at('−31').y)
  assert.notEqual(row.at('+1,202').color,row.at('−31').color)
  row.hit('Edits').perform()
  assert.deepEqual(row.actions,[19])
})

test('separate pages cannot combine detents and owned pages cannot lock dismissal or take refresh ownership',()=>{
  const draw=sheet([{kind:'button',text:'Here',action:1}],{detents:['medium'],refreshable:true,collection:'list',refreshID:41})
  const pane=draw()
  assert.equal(pane.rows[0].style,undefined)
  assert.ok(pane.hit('Dismiss sheet'))
  const scene={tree:[
    {sheet:1,elements:[{kind:'button',text:'Here',action:1}],detents:['medium'],refreshable:true,collection:'list',refreshID:41},
    {sheet:1,elements:[],detents:['large']},
    {sheet:1,elements:[text('Invisible')],owner:5,detents:['medium','large'],dismissDisabled:true,refreshable:true,collection:'list',refreshID:42}
  ]}
  const refresh=[]
  const current=draw({scene,layout:new Map(),refreshArea:id=>refresh.push(id)})
  assert.ok(!current.at('Invisible'))
  assert.equal(current.rows[0].style,undefined)
  assert.ok(current.hit('Dismiss sheet'))
  assert.deepEqual(refresh,[41])
})

test('three list batches preserve action IDs, swipe edges and title priority at page boundaries',()=>{
  const id=0x100000000
  const rows=Array.from({length:2050},(_,i)=>({kind:'link',text:'Row '+i,action:id+i}))
  rows[1024].leading=[{kind:'button',text:'Save',action:id+4000}]
  rows[1024].trailing=[{kind:'button',text:'Hide',action:id+5000}]
  const draw=fixture({canGoBack:true,tree:[{collection:'list',elements:[
    {kind:'title',text:'Fallback'}, {...text('Principal'),placement:'principal'},...rows
  ]}]})
  const top=draw()
  assert.ok(top.at('Principal'))
  assert.equal(top.at('Fallback'),undefined)
  assert.ok(top.hit('Back'))
  const scroll=1022*45
  const a=draw({scroll,swipe:{id:id+1024,offset:84}})
  assert.ok(a.hit('Row 1023'))
  assert.ok(a.hit('Row 1024'))
  assert.equal(a.hit('Hide'),undefined)
  a.hit('Save').perform()
  const b=draw({scroll,swipe:{id:id+1024,offset:-90}})
  b.hit('Hide').perform()
  b.hit('Row 1024').perform()
  assert.deepEqual(a.actions,[id+4000])
  assert.deepEqual(b.actions,[id+5000,id+1024])
  const end=draw({scroll:top.range})
  end.hit('Row 2049').perform()
  assert.deepEqual(end.actions,[id+2049])
})

test('a font load invalidates list break positions even when view handles are retained',()=>{
  const rows=Array.from({length:90},(_,i)=>({kind:'link',action:i+1,children:[
    text('Group',12),text('A long label in this section '+i),text('Status',12)]}))
  const draw=fixture({tree:[{collection:'list',elements:rows}]})
  const initial=draw()
  const warm=draw({scroll:initial.range})
  assert.ok(warm.reads<initial.reads)
  fonts.forEach(f=>f())
  const changed=draw({advance:16})
  assert.equal(changed.range-initial.range,20*rows.length)
  assert.ok(changed.reads>rows.length)
})

test('pane history receives the active range and keeps covered sheet limits out of the top sheet',()=>{
  const rows=Array.from({length:60},(_,i)=>({kind:'link',action:i+1,text:'Row '+i}))
  const regions=[],scrolls={active:'sheet',position:()=>45,limit:(area,max)=>regions.push([area,max])}
  const draw=fixture({tree:[
    {collection:'list',column:'sidebar',columnWidth:240,elements:rows},
    {collection:'list',column:'detail',columnWidth:450,elements:rows.slice(0,40)},
    {sheet:1,collection:'form',elements:rows},
    {sheet:2,collection:'form',elements:[text('Top')]}
  ]})
  const top=draw({display:tablet,scrolls})
  assert.deepEqual(regions.map(([area])=>area),['sidebar','content','sheet'])
  assert.ok(regions[0][1]>regions[1][1]&&regions[1][1]>0)
  assert.equal(regions[2][1],0)
  assert.equal(top.range,0)
  assert.ok(top.at('Top'))
  assert.equal(top.hit('Row 1'),undefined)
})

test('owned child views cannot create a phantom pane or cover the active editor',()=>{
  const pages=[
    {type:'Parent',collection:'list',elements:[{kind:'link',text:'Open',action:9}]},
    {type:'Child',column:'sidebar',columnWidth:120,owner:9,elements:[]},
    {type:'Child',column:'supplementary',columnWidth:105,owner:9,elements:[]},
    {type:'Child',sheet:2,owner:9,elements:[text('Owned label')]}
  ]
  const scrolls=new realm.ui.IOSScroll()
  const scene={tree:pages}
  scrolls.update(scene,phone)
  assert.equal(scrolls.depth,0)
  assert.equal(scrolls.left,phone.left)
  assert.equal(scrolls.right,phone.width-phone.right)
  assert.ok(fixture(scene)({scrolls}).hit('Open'))
  const presenting={tree:[...pages,{type:'Current',sheet:1,elements:[{kind:'field',action:5,text:'Type'}]}]}
  scrolls.update(presenting,phone)
  assert.equal(scrolls.depth,1)
  const active=fixture(presenting)({scrolls,focused:5,query:'New value'})
  assert.ok(active.at('New value'))
  assert.equal(active.at('Owned label'),undefined)
})

test('document batches rebind a masked composer and the first hit beyond 4096 body pages',()=>{
  const editor={type:'Editor',elements:[{kind:'secure',action:7,text:'Private note',placement:'bottomBar'}]}
  const pages=Array.from({length:4096},(_,i)=>({type:'Row',elements:[text('Entry '+i)]}))
  const tail={type:'Action',elements:[{kind:'button',text:'Next page',action:0x100000007}]}
  const draw=fixture({tree:[editor,...pages,tail]})
  const first=draw({focused:7,query:'private value'})
  assert.ok(first.range>0)
  assert.equal(first.hit('Next page'),undefined)
  assert.ok(first.text.includes('•'.repeat(13)))
  assert.ok(!first.text.includes('private value'))
  const second=draw({scroll:first.range,focused:7,query:'warm'})
  assert.equal(second.range,first.range)
  assert.ok(second.text.includes('••••'))
  second.hit('Next page').perform()
  second.hit('Private note').perform()
  assert.deepEqual(second.actions,[0x100000007,'focus 7'])
  assert.deepEqual(first.actions,[])
})

test('split pane layout never mutates the device metrics during nested drawing',()=>{
  const draw=fixture({tree:[
    {type:'Sidebar',collection:'list',column:'sidebar',columnWidth:240,elements:[text('Sidebar')]},
    {type:'Detail',collection:'list',column:'detail',columnWidth:480,elements:[text('Detail')]},
  ]},args=>{
    Object.defineProperty(args.paint,'m',{writable:false})
    return realm.ui.iosScene(args)
  })
  for(const run of [draw({display:tablet}),draw({display:tablet,dark:true})]){
    assert.ok(run.at('Sidebar').x<240)
    assert.ok(run.at('Detail').x>=240)
  }
})
