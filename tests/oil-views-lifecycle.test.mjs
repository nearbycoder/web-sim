import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { views, viewCall, splitWidths } from '../runtime/ios/views-wasm.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
function fixture(t) {
  const guest=new Views(uc,arm64Fixture(words=>words(0x200,0xd65f03c0)),{oil})
  t.after(()=>guest.close())
  guest.fields=()=>[]
  return guest
}

test('an identified detail may migrate to a compact path once but an unrelated route starts fresh',t=>{
  const guest=fixture(t)
  guest.options.display={width:390}
  const active={meta:1,route:guest.alloc(8),column:'detail',navigationKey:'Old',appeared:true,display:{width:980}}
  const level=new Map([[1,active]])
  guest.redrawing={levels:[level]}
  const compact={meta:1,navigationKey:5}
  guest.inject(compact)
  assert.equal(compact.route,active.route)
  assert.ok(compact.appeared)
  assert.equal(compact.display,guest.options.display)
  assert.equal(level.size,0)
  level.set(1,compact)
  const next={meta:1,navigationKey:6}
  guest.inject(next)
  assert.ok(next.route&&next.route!==active.route)
  assert.equal(next.appeared,undefined)
  assert.equal(level.get(1),compact)
  // A child under a replaced sheet cannot inherit the matching old route.
  guest.sheets.push({start:1})
  guest.replacing={kept:0}
  guest.redrawing.levels.push(level)
  const other={meta:1,navigationKey:5}
  guest.inject(other)
  assert.notEqual(other.route,active.route)
  assert.equal(other.appeared,undefined)
})

test('mounted labels inherit menus before Copy is supplied, with no stale actions in a collapsed column',t=>{
  const guest=fixture(t),label={action:1,children:[{text:'Prebuilt'}]}
  const menu=[{kind:'button',action:1}],own=[{kind:'button',action:2}]
  guest.actions.set(1,{copySelection:'Outer'})
  guest.views=[{meta:1,type:{name:'Body'},body:guest.image.entry,columnWidth:0,label,menu,placement:'header'}]
  guest.renderBody=(_,page)=>{
    page.elements.push(
      {text:'From parent',selectable:true},
      {text:'Own action',selectable:true,menu:own,placement:'bottomBar'},
      {text:'Copy this',selectable:true,menu:[]},
    )
  }
  for(let i=0;i<3;i++) {
    if(i)guest.refresh()
    else guest.render()
    const [first,second,third]=guest.tree[0].elements
    assert.equal(first.menu,menu)
    assert.equal(first.placement,'header')
    assert.equal(second.menu,own)
    assert.equal(second.placement,'bottomBar')
    assert.equal(third.menu[0].children[0].text,'Copy')
    assert.equal(third.menu[0].action,2)
    assert.equal(guest.tree[0].owner,1)
    assert.equal(label.children.length,4)
    assert.equal(label.children[0].text,'Prebuilt')
    assert.equal(guest.actions.size,2)
    assert.equal(guest.actions.get(1).collapsed,undefined)
    assert.equal(guest.actions.get(2).collapsed,true)
    guest.activate(2)
    assert.equal(guest.clipboard,'')
  }
})

test('a dismissed or disabled Share action cannot copy a newer value',t=>{
  const guest=fixture(t)
  guest.actions.set(1,{share:'First'})
  guest.actions.set(2,{share:'Second'})
  guest.activate(1)
  const stale=guest.pendingShare.copy
  guest.back()
  assert.equal(guest.clipboard,'')
  guest.activate(2)
  const command=guest.pendingShare.copy
  assert.notEqual(command,stale)
  guest.activate(stale)
  assert.equal(guest.clipboard,'')
  guest.alert.elements[0].disabled=true
  guest.activate(command)
  assert.equal(guest.clipboard,'')
  guest.alert.elements[0].disabled=false
  guest.activate(command)
  assert.equal(guest.clipboard,'Second')
  assert.equal(guest.pendingShare,undefined)
})

test('optional strings compare normalized content and picker updates compare item identity',t=>{
  const guest=fixture(t)
  const optional=guest.frameworkType('SSSg',0,16),picker=guest.frameworkType('Photo',0,16)
  guest.typesByAddress.get(picker).typeref={key:'[PickerItem]Sg'}
  const view={},log=[]
  guest.call=(action,args)=>log.push([action,args[0],args[1]])
  function commit(type,...words) {
    const value=guest.alloc(16)
    guest.put(value,...words)
    guest.recordChange(view,{site:1,action:42,initial:true,args:2,meta:type,value,size:16})
    guest.deliverChanges(view)
    return value
  }
  const nil=commit(optional,0,0)
  const stillNil=commit(optional,123,0)
  const composed=commit(optional,...guest.pair('é'))
  const decomposed=commit(optional,...guest.pair('e\u0301'))
  const empty=commit(optional,...guest.pair(''))
  assert.deepEqual(log,[[42,nil,nil],[42,stillNil,composed],[42,decomposed,empty]])
  log.length=0
  const first=commit(picker,11,4)
  const same=commit(picker,11,5)
  const next=commit(picker,12,5)
  assert.deepEqual(log,[[42,first,first],[42,same,next]])
})

test('nested callbacks release reference handles on errors before the outer layer resumes',t=>{
  const outer=fixture(t),inner=fixture(t)
  const sheet={name:'sheet',level:0,shown:true,owner:0,content:outer.image.entry,target:0}
  outer.modifiers.push(sheet)
  inner.modifiers.push({...sheet,content:inner.image.entry})
  inner.call=()=>{throw new Error('nested guest')}
  outer.call=()=>{
    assert.throws(()=>inner.renderSheets(0,[]),/nested guest/)
    outer.activeSheet.detents=['medium','large']
    outer.activeSheet.dismissDisabled=true
  }
  outer.captureView=()=>false
  outer.renderSheets(0,[])
  assert.equal(outer.sheets.length,1)
  assert.equal(outer.tree.length,1)
  assert.deepEqual(outer.tree[0],{
    type:'Sheet',sheet:1,elements:[],detents:['medium','large'],dismissDisabled:true,
  })
  assert.equal(outer.replacing,undefined)
  assert.equal(inner.replacing,undefined)
  assert.equal(inner.tree.length,0)
})

test('an adaptive presentation carries just its live stack binding to the same identified model',t=>{
  const g=fixture(t)
  const meta=g.frameworkType('Panel',0,64),root=g.frameworkType('Host',0,8)
  const wrapper=g.frameworkType('LazyState',0,16),field=g.alloc(4),type=g.frameworkType('Path',0,8)
  g.put32(wrapper+20,8)
  g.metadata.set('[LazyState]y[Path]G',wrapper)
  g.put32(meta+48,8)
  g.put32(meta+52,24)
  const nominal=g.typeName.bind(g)
  g.typeName=p=>p===field?{key:'[LazyState]y[Path]G'}:nominal(p)
  g.fields=()=>[{type:field},{type:field}]
  const state=(value,view)=>{
    const id=g.alloc(8),address=g.alloc(8)
    g.put(address,value)
    g.states.set(id,{id,value:address,view,type})
    return id
  }
  g.render=()=>{}
  for(const mode of ['match','model','key','display','dismissed','empty','changed','duplicate','expired','error']){
    const model=g.alloc(8),array=g.alloc(32),binding=state(array,1),value=g.alloc(64)
    const display={width:390}
    g.options.display=mode==='display'?display:{width:940}
    g.put(value,model,0,binding,0,state(0,1))
    const panel={meta,value,display,type:{offsets:48}}
    g.views=[{meta:root,pendingEnd:1},panel]
    if(mode==='duplicate')g.views.push({...panel})
    g.sheets=[{start:1,owner:0,dismissed:mode==='dismissed'}]
    g.navigation={array,binding,count:mode==='empty'?0:1}
    if(mode==='error'){
      g.render=()=>{throw Error('interrupted redraw')}
      assert.throws(()=>g.refresh(),/interrupted redraw/)
      g.render=()=>{}
    }else g.refresh()
    if(mode==='changed')g.put(g.states.get(binding).value,g.alloc(32))
    if(mode==='expired')g.advance()
    const nextModel=mode==='model'?g.alloc(8):model
    const next={meta,type:panel.type,value:g.alloc(64),column:'supplementary',
      navigationKey:mode==='key'?g.alloc(8):nextModel}
    const fresh=state(0,2),local=state(0,2)
    g.put(next.value,nextModel,0,fresh,0,local)
    g.sheets=[]
    g.activeView=2
    g.redrawing={levels:[new Map()]}
    g.inject(next)
    assert.equal(g.ptr(next.value+16),mode==='match'?binding:fresh,mode)
    assert.equal(g.ptr(next.value+32),local,mode)
    assert.equal(g.states.get(binding).view,mode==='match'?2:1,mode)
    g.redrawing=undefined
    g.advance()
    assert.ok(!g.adaptivePath)
  }
})

test('a deferred platform color resolves on its own guest outside the active view callback',t=>{
  const g=fixture(t),source=g.color('red')
  let dark=false
  Object.defineProperty(g.objects.get(source),'value',{get:()=>dark?'white':'black'})
  const color=Number(g.call(g.symbol('_$s7SwiftUI5ColorVyACSo7UIColorCcfC'),{0:source})[0])
  g.tree=[{elements:[{color}]}]
  assert.equal(g.property(color),'black')
  dark=true
  g.collectHeap(true)
  assert.equal(g.property(color),'white')
})

test('a copied wide LazyState finds its owner using the reflected slot after the payload',t=>{
  const guest=fixture(t)
  const setter=guest.symbol('_$s7SwiftUI9LazyStateV12wrappedValuexvs')
  const id=guest.alloc(8),source=guest.alloc(32),copy=guest.alloc(48)
  const wrapper=guest.frameworkType('LazyState',0,48),type=guest.frameworkType('Wide',0,32)
  guest.put32(wrapper+20,40)
  guest.metadata.set('[LazyState]y[Wide]G',wrapper)
  guest.states.set(id,{id,type,value:guest.alloc(32)})
  const unrelated={value:guest.alloc(64),meta:guest.frameworkType('Other',0,64),type:{offsets:48}}
  const owner={value:guest.alloc(64),meta:guest.frameworkType('Owner',0,64),type:{offsets:48}}
  guest.views=[unrelated,owner]
  guest.put32(unrelated.meta+48,8)
  guest.put32(owner.meta+48,8)
  guest.put(unrelated.value+8+24,id)
  guest.put(owner.value+8+40,id)
  guest.put(copy+40,id)
  guest.put(source,5,6,7,8)
  const field=guest.alloc(4)
  const nominal=guest.typeName.bind(guest)
  guest.typeName=p=>p===field?{key:'[LazyState]y[Wide]G'}:nominal(p)
  guest.fields=()=>[{type:field}]
  guest.call(setter,{0:source,1:wrapper,20:copy})
  assert.equal(guest.dirtyFrom,1)
  assert.equal(guest.ptr(guest.states.get(id).value+24),8)
})

test('reader matching rejects independent matches and ignores shared substitutions',()=>{
  const guest={descriptors:new Map([[10,{}],[20,{}],[30,{}]])}
  const rows=[new Set([10,20]),new Set([10,30])]
  function target(...refs) {
    const ref={parts:refs.map(value=>({ref:value}))}
    return viewCall({guest,rows,ref},views.reader_target,rows.length,0,refs.length)
  }
  assert.equal(target(10,40),0)
  assert.equal(target(10,30,30),2)
  assert.equal(target(20,30),0)
  assert.equal(target(20,10),1)
  assert.equal(views.picker_field('[LazyState]y[PickerItem]SgG'),1)
  assert.equal(views.picker_field('[LazyState]ySay[PickerItem]GG'),1)
  assert.equal(views.picker_field('[LazyState]ySay[CustomPickerItem]GG'),0)
})

test('nested geometry preserves sibling proposals and applies the nearer column environment',()=>{
  const left={},sibling={},right={}
  const outer=new Map([['outer',true],['override','parent']])
  const inner=new Map([['override','child']])
  const layout=[
    {roots:[left,sibling],width:240,measurement:{},environmentValues:inner},
    {roots:[right]},
  ]
  layout.environmentValues=outer
  const requirements=new Map([['_$s4Body7SwiftUI4ViewPTl',2001]])
  const guest={
    views:[left,sibling,right],options:{display:{width:750,left:10,right:20}},
    conformances:new Map([[1,new Map([['_$s7SwiftUI4ViewMp',2]])]]),
    tables:new Map([[2,{requirements}]]),
    typeName:()=>({key:'[GeometryReader]y[HStack]y[NavigationStack]y'}),
    ptr:p=>p===88?1000:0,
    geometryColumns:()=>layout,
    measureGeometry:(_,width)=>{
      assert.equal(width,240)
      splitWidths([{width:120},{}],800,true)
    },
  }
  const render=()=>viewCall({guest},views.render_split,1,88,2000,64,1000,64)
  render()
  assert.deepEqual(left,sibling)
  assert.equal(left.columnWidth,240)
  assert.equal(right.columnWidth,480)
  assert.equal(right.proposedWidth,480)
  assert.equal(left.columnEnd,3)
  assert.equal(right.environmentValues,outer)
  assert.equal(left.environmentValues,sibling.environmentValues)
  assert.deepEqual([...left.environmentValues],[['outer',true],['override','child']])
  assert.equal(outer.get('override'),'parent')
  requirements.set('_$s4Body7SwiftUI4ViewPTl',2065)
  guest.typeName=()=>assert.fail('outside the typeref section')
  render()
})

test('a geometry callback restores the proposal and records on the original view even after reentry',t=>{
  const guest=fixture(t),owner={},inner={}
  guest.building=owner
  guest.measuringWidth=300
  const measurement={transform:1,context:0,action:2,write:0}
  guest.call=()=>{
    assert.equal(guest.measuringWidth,200)
    guest.building=inner
  }
  guest.recordChange=(view,change)=>{
    assert.equal(guest.measuringWidth,300)
    assert.equal(view,owner)
    assert.equal(change.args,1)
  }
  guest.measureGeometry(measurement,200)
  guest.call=()=>{throw new Error('invalid measurement')}
  assert.throws(()=>guest.measureGeometry(measurement,400),/invalid measurement/)
  assert.equal(guest.measuringWidth,300)
})
