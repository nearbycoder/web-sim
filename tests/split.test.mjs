import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId, metrics } from '../runtime/devices.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { digest, unpackIPA } from '../runtime/ios/package.mjs'
import { Split } from '../runtime/ios/split.mjs'
import { Views } from '../runtime/ios/views.mjs'

test('conditional storage captures the concrete leading view only for the selected branch',()=>{
  const guest=Object.create(Split.prototype)
  const ref={key:'[Storage]y[Wide][NavigationStack]ySay[Route]G[Compact]G_G',
    parts:[{name:'Storage'},{name:'Wide',ref:1},{name:'NavigationStack'},{name:'Route'},{name:'Compact'}]}
  guest.conformances=new Map([[1,new Map([['_$s7SwiftUI4ViewMp',2]])]])
  guest.descriptors=new Map([[1,{desc:1}]])
  guest.views=[]
  guest.resolveType=type=>type
  guest.captureView=(type,value)=>!!guest.views.push({type,value})
  assert.equal(guest.captureSplitPayload(123,ref,1),false)
  assert.equal(guest.captureSplitPayload(456,ref,0),true)
  assert.equal(guest.captureSplitPayload(789,ref,0),true)
  assert.deepEqual(guest.views,[{type:{desc:1},value:456}])
})

test('a geometry closure groups sibling roots and uses their first fixed frame',()=>{
  const guest=Object.create(Split.prototype)
  guest.image={sections:new Map([['__text',{addr:1000,size:64}],['__swift5_typeref',{addr:2000,size:64}]])}
  guest.conformances=new Map([[1,new Map([['_$s7SwiftUI4ViewMp',2]])]])
  guest.tables=new Map([[2,{requirements:new Map([['_$s4Body7SwiftUI4ViewPTl',2001]])}]])
  guest.typeName=()=>({key:'[ModifiedContent]y[GeometryReader]y[HStack]y[NavigationStack]y'})
  guest.views=[]
  guest.typeAt=()=>undefined
  guest.alloc=()=>555
  guest.write=()=>{}
  guest.clearBuffer=new Uint8Array(64)
  guest.ptr=p=>p===88?1000:0
  guest.call=()=>{
    for(const width of [285,Infinity,240]){
      const start=guest.views.length
      guest.views.push({})
      guest.captureColumn(1,2,start)
      guest.columnWidth(width)
      if(Number.isFinite(width))guest.columnWidth(0.5)
    }
  }
  guest.renderSplit({type:{desc:1}},8)
  assert.equal(guest.views.length,0)
  guest.renderSplit({type:{desc:1}},88)
  assert.equal(guest.splitLayout,undefined)
  assert.deepEqual(guest.views,[
    {column:'sidebar',columnEnd:3,columnWidth:285},
    {column:'detail',columnEnd:3},
    {column:'supplementary',columnEnd:3,columnWidth:240},
  ])
  guest.options={display:{width:810,left:10,right:20}}
  guest.views=[]
  guest.call=()=>{
    guest.views.push({})
    guest.captureColumn(1,2,0,true)
    guest.columnWidth(520)
    guest.columnWidth(0,true)
    guest.splitLayout[0].measurement={}
    guest.views.push({})
    guest.splitLayout.push({inline:true,roots:[guest.views[1]]})
  }
  let measured
  guest.measureGeometry=(_,width)=>{measured=width}
  guest.renderSplit({type:{desc:1}},88)
  assert.equal(measured,520)
  assert.deepEqual(guest.views,[
    {column:'detail',columnEnd:2,columnWidth:0,proposedWidth:520},
    {column:'supplementary',columnEnd:2,columnWidth:780,proposedWidth:780},
  ])
})

// Run against a local demo IPA without copying a binary or user data into the repository.
const demo=process.env.WEB_SIM_TEST_DEMO_IPA
test('the local demo keeps its list across iPad, fold, phone and rotated displays offline',{skip:!demo},async t=>{
  const bytes=await readFile(demo),{app,binary}=await unpackIPA(bytes)
  const oil=await loadOil(await readFile('public/ios.wasm'))
  const display=metrics(byId.get('ipad-air-13'))
  const guest=new Views(await MUnicorn(),binary,{oil,bundle:app.bundle,tablet:display.pad,display,
    request:()=>({error:-1009}),permissions:{notifications:'denied'}})
  t.after(()=>guest.close())
  guest.launch(app.bundle)
  guest.advance()
  const button=guest.tree.flatMap(p=>p.elements).find(e=>e.children?.some(y=>/Try demo/i.test(y.text)))
  guest.activate(button.action)
  const links=()=>{
    const owners=new Set(guest.tree.filter(p=>p.type==='SessionRow').map(p=>p.owner))
    return guest.tree.flatMap(p=>p.elements).filter(e=>e.action&&owners.has(e.action))
  }
  const count=links().length
  assert.ok(count>0)
  function check(width) {
    assert.equal(links().length,count)
    const sidebar=guest.tree.find(p=>p.column==='sidebar')
    const detail=guest.tree.find(p=>p.column==='detail')
    if(!width) {
      assert.ok(!sidebar && !detail)
      assert.ok(links().every(e=>e.kind==='link'))
      return
    }
    assert.equal(sidebar.columnWidth,width)
    assert.ok(links().every(e=>e.kind==='button'&&sidebar.elements.includes(e)&&e.children.length))
    const inline=guest.options.display.right===84
    assert.equal(sidebar.elements.some(e=>e.kind==='field'&&e.placement==='bottomBar'),inline)
    assert.ok(detail.elements.some(e=>e.kind==='text' && e.text))
    assert.ok(detail.elements.some(e=>e.kind==='button' && guest.actions.has(e.action)))
  }
  check(360)
  for(const [id,open,rotated,width] of [
    ['iphone-duo',true,false,347],['iphone-duo',false,false,0],['iphone-15',false,false,0],
    ['ipad-mini-6',false,false,298],['ipad-pro-13-m5',false,true,360],
  ]){
    guest.options.display=metrics(byId.get(id),open,rotated)
    guest.options.tablet=guest.options.display.pad
    guest.begin()
    guest.refresh()
    guest.advance()
    check(width)
  }
  assert.equal(await digest(binary),app.hashes.executable)
  assert.equal(await digest(bytes),app.hashes.ipa)
})

test('the local demo toggles its sidebar and moves details between a column and a sheet without losing chat', {
  skip: !demo, timeout: 60000,
},async t=>{
  const {app,binary,resources}=await unpackIPA(await readFile(demo))
  const oil=await loadOil(await readFile('public/ios.wasm'))
  const device=byId.get('iphone-duo')
  const guest=new Views(await MUnicorn(),binary,{oil,bundle:app.bundle,resources,
    display:metrics(device,true),request:()=>({error:-1009})})
  t.after(()=>guest.close())
  const page=type=>guest.tree.find(node=>node.type===type)
  const toggle=(type,icon='sidebar.trailing')=>guest.activate(page(type).elements.find(e=>
    e.children?.some(c=>c.system===icon)).action)
  const expand=()=>guest.activate(page('SessionDetailsView').elements.find(e=>e.identifier==='details.expand').action)
  const fold=open=>{
    guest.options.display=metrics(device,open)
    guest.begin()
    guest.refresh()
    guest.advance()
  }
  function measuredWidth() {
    const chat=guest.views.find(view=>view.type.name==='ChatScreen')
    const i=guest.fields(chat.type).findIndex(f=>f.name==='__columnWidth')
    assert.ok(i>=0)
    const field=chat.value+guest.u32(chat.meta+chat.type.offsets+4*i)
    const state=guest.states.get(guest.ptr(field+24))
    return guest.view(state.value,8).getFloat64(0,true)
  }
  function checkDetails(inline) {
    assert.equal(guest.sheets.length,inline?0:1)
    assert.equal(page('SessionDetailsView').column,inline?'supplementary':undefined)
    assert.equal(page('SessionDetailsView').columnWidth,inline?270:undefined)
    assert.equal(page('SessionsView'),undefined)
    assert.equal(measuredWidth(),inline?597:382)
    assert.ok(page('DetailsTabBar')&&page('DetailsOverview')&&page('ChatTranscript')&&page('UserBubble'))
    assert.equal(page('DetailsTabBar').column,inline?'supplementary':undefined)
  }
  guest.launch(app.bundle)
  guest.advance()
  guest.activate(guest.tree.flatMap(p=>p.elements).find(e=>e.children?.some(c=>/Try demo/i.test(c.text))).action)
  guest.activate(page('SessionRow').owner)
  assert.equal(measuredWidth(),520)
  toggle('ChatScreen','sidebar.left')
  assert.equal(page('SessionsView'),undefined)
  assert.equal(page('ChatScreen').column,'detail')
  assert.equal(measuredWidth(),867)
  toggle('ChatScreen','sidebar.left')
  assert.equal(page('SessionsView').columnWidth,347)
  assert.equal(measuredWidth(),520)
  // The guest temporarily hides the sidebar to make room for details.
  toggle('ChatScreen')
  checkDetails(true)
  expand()
  assert.equal(page('ChatScreen').columnWidth,0)
  assert.equal(page('ChatTranscript').columnWidth,0)
  assert.equal(page('SessionDetailsView').columnWidth,867)
  assert.equal(page('DetailsTabBar').columnWidth,867)
  assert.equal(measuredWidth(),597)
  // The zero-width chat remains mounted while details fill the display.
  // Neither an old sidebar tap nor an old composer edit should reach it.
  const expanded=page('SessionDetailsView')
  toggle('ChatScreen','sidebar.left')
  assert.equal(page('SessionDetailsView'),expanded)
  assert.equal(page('SessionsView'),undefined)
  const field=guest.tree.filter(p=>p.column==='detail').flatMap(p=>p.elements)
    .find(e=>e.action&&guest.actions.get(e.action)?.input)
  assert.ok(field)
  guest.input(field.action,'Covered composer')
  assert.equal(page('SessionDetailsView'),expanded)
  expand()
  checkDetails(true)
  assert.equal(page('ChatScreen').columnWidth,597)
  assert.ok(!guest.tree.some(p=>p.elements.some(e=>e.value==='Covered composer')))
  toggle('SessionDetailsView')
  assert.equal(page('SessionsView').columnWidth,347)
  assert.equal(measuredWidth(),520)
  toggle('ChatScreen')
  checkDetails(true)
  fold(false)
  checkDetails(false)
  fold(true)
  checkDetails(true)
  toggle('SessionDetailsView')
  assert.equal(page('SessionDetailsView'),undefined)
  // The compact layout unmounts the previous split. The app retains
  // its detail-only route and still exposes its sidebar toggle.
  assert.equal(measuredWidth(),867)
  toggle('ChatScreen','sidebar.left')
  assert.equal(measuredWidth(),520)
  assert.ok(page('ChatTranscript')&&page('UserBubble'))
  assert.equal(await digest(binary),app.hashes.executable)
})
