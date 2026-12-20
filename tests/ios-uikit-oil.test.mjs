import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
const ret=0xd65f03c0
function fixture(t,assemble=()=>{}) {
  const g=new Views(uc,arm64Fixture(put=>{put(0x200,ret);assemble(put)}),{oil})
  t.after(()=>g.close())
  const window=g.object('UIWindow'),controller=g.object('UIViewController'),root=g.object('UIView')
  const rec=p=>g.objects.get(p)
  rec(window).controller=controller
  rec(controller).view=root
  g.uiKit={classes:new Map(),named:new Map(),window,nextAction:1}
  g.actions=new Map()
  const raw=(p,s,...args)=>g.call(g.symbol('_objc_msgSend'),[p,g.cstring(s),...args])[0]
  const send=(...args)=>Number(raw(...args))
  function floats(p,s,...values) {
    values.forEach((v,i)=>g.double(i,v))
    return send(p,s)
  }
  function add(parent,kind,frame) {
    const child=g.object(kind)
    if(frame)floats(child,'setFrame:',...frame)
    send(parent,'addSubview:',child)
    return child
  }
  function refresh() {
    g.refreshUIKit()
    return g.tree[0].elements
  }
  return {g,rec,raw,send,floats,add,refresh,root}
}

test('Oil signed tags, negative selections and segment insertions retain Objective-C word semantics',t=>{
  const {g,root,add,send,raw}=fixture(t)
  const parent=add(root,'UIView')
  const nested=add(parent,'UILabel')
  const sibling=add(root,'UILabel')
  for(const child of [nested,sibling])send(child,'setTag:',-17)
  assert.equal(raw(nested,'tag'),BigInt.asUintN(64,-17n))
  assert.equal(send(root,'viewWithTag:',-17),nested)
  send(root,'sendSubviewToBack:',sibling)
  assert.equal(send(root,'viewWithTag:',-17),sibling)
  send(root,'bringSubviewToFront:',sibling)
  assert.equal(send(root,'viewWithTag:',-17),nested)
  const control=add(root,'UISegmentedControl')
  send(control,'initWithItems:',g.object('NSArray',[g.object('NSString','한글'),'B']))
  const selected=()=>BigInt.asIntN(64,raw(control,'selectedSegmentIndex'))
  assert.equal(selected(),-1n)
  send(control,'setSelectedSegmentIndex:',1)
  send(control,'insertSegmentWithTitle:atIndex:animated:',g.object('NSString','☕'),0,0)
  assert.equal(selected(),2n)
  assert.equal(g.property(send(control,'titleForSegmentAtIndex:',0)),'☕')
  assert.equal(g.property(send(control,'titleForSegmentAtIndex:',1)),'한글')
  send(control,'removeSegmentAtIndex:animated:',1,0)
  assert.equal(selected(),1n)
  send(control,'removeSegmentAtIndex:animated:',1,0)
  assert.equal(selected(),-1n)
})

test('stack geometry respects hidden layers, proportional lengths, cross-axis alignment and scroll offsets',t=>{
  const {g,root,add,send,rec,floats,refresh}=fixture(t)
  const scroll=add(root,'UIScrollView',[5,7,200,100])
  floats(scroll,'setContentOffset:',3.5,2)
  const stack=add(scroll,'UIStackView',[10,11,104,40])
  const members=[10,20,30].map((width,index)=>{
    const label=g.object('UILabel')
    floats(label,'setFrame:',0,0,width,12)
    send(label,'setText:',g.object('NSString',String(index)))
    send(stack,'addArrangedSubview:',label)
    return label
  })
  send(send(members[1],'layer'),'setHidden:',1)
  send(stack,'setDistribution:',2)
  send(stack,'setAlignment:',3)
  floats(stack,'setSpacing:',4)
  assert.deepEqual(refresh().map(n=>[n.text,n.bounds]),[
    ['0',{x:11.5,y:30,width:25,height:12}],
    ['2',{x:40.5,y:30,width:75,height:12}],
  ])
  send(stack,'setDistribution:',3)
  floats(members[0],'setFrame:',0,0,20,12)
  floats(members[2],'setFrame:',0,0,30,12)
  refresh()
  assert.equal(rec(members[2]).frame.x,74)
  send(members[2],'removeFromSuperview')
  assert.deepEqual(g.property(send(stack,'arrangedSubviews')),members.slice(0,2))
})

test('layer order, inherited opacity and actions survive a nested element observation',t=>{
  const {g,root,add,send,floats,refresh}=fixture(t)
  const parent=add(root,'UIView',[2,3,80,80])
  floats(parent,'setAlpha:',0.5)
  const switches=[1,2,3].map(i=>{
    const p=add(parent,'UISwitch',[4,i,60,30])
    send(p,'setAccessibilityIdentifier:',g.object('NSString',String(i)))
    return p
  })
  floats(send(switches[0],'layer'),'setZPosition:',2)
  const layer=send(switches[2],'layer')
  const sub=send(g.symbol('_OBJC_CLASS_$_CALayer'),'layer')
  floats(sub,'setFrame:',1,2,3,4)
  floats(sub,'setBorderWidth:',1)
  send(layer,'addSublayer:',sub)
  send(sub,'addSublayer:',layer)
  assert.equal(send(layer,'superlayer'),0)
  let observed
  g.options.element=node=>{
    if(node.identifier==='2' && !observed) {
      observed=[]
      observed.push(...refresh())
    }
  }
  const scene=refresh()
  assert.deepEqual(scene,observed)
  assert.deepEqual(scene.map(n=>n.identifier),['2','3',undefined,'1'])
  assert.equal(scene[2].opacity,0.5)
  assert.deepEqual(scene[2].bounds,{x:7,y:8,width:3,height:4})
  const id=scene[0].action
  g.ui.activate(id)
  assert.equal(send(switches[1],'isOn'),1)
  assert.equal(refresh()[0].action,id)
  send(switches[1],'removeFromSuperview')
  refresh()
  assert.throws(()=>g.ui.activate(id),/no longer visible/)
})

test('an ARM64 target receives the original control and is removed by selector and event mask',t=>{
  const {g,send,add,root,rec,refresh}=fixture(t,put=>{
    // str x2, [x0, #16] followed by ret
    put(0x300,0xf9000802,ret)
  })
  const cls=g.alloc(48),target=g.object('Target'),control=add(root,'UIButton')
  const name='tap:'
  const sel=g.cstring(name)
  g.uiKit.classes.set(cls,{methods:new Map([[name,{sel,imp:g.image.base+0x300}]])})
  rec(target).cls=cls
  send(control,'addTarget:action:forControlEvents:',target,sel,64)
  const id=refresh()[0].action
  g.ui.activate(id)
  assert.equal(g.ptr(target+16),control)
  send(control,'removeTarget:action:forControlEvents:',target,sel,4096)
  assert.equal(refresh()[0].action,id)
  send(control,'removeTarget:action:forControlEvents:',target,sel,64)
  assert.equal(refresh()[0].action,undefined)
  assert.throws(()=>g.ui.activate(id),/no longer visible/)
})

test('a failed table callback releases the reload guard before the next guest invocation',t=>{
  const {g,root,rec,send,add}=fixture(t,put=>{
    put(0x300,0xd2800000,ret) // mov x0, #0
  })
  const table=add(root,'UITableView',[0,0,200,400])
  const cls=g.alloc(48),target=g.object('Rows')
  const selector='numberOfSectionsInTableView:'
  const sel=g.cstring(selector),method={sel,imp:g.image.base+0x300}
  g.uiKit.classes.set(cls,{methods:new Map([[selector,method]])})
  rec(target).cls=cls
  send(table,'setDataSource:',target)
  const call=g.call.bind(g)
  g.call=(imp,...args)=>{
    if(imp===method.imp)throw new Error('data source failed')
    return call(imp,...args)
  }
  assert.throws(()=>g.ui.message(table,'reloadData'),/data source failed/)
  assert.equal(rec(table).reloading,false)
  g.call=call
  send(table,'reloadData')
  assert.equal(send(table,'numberOfSections'),0)
  assert.equal(rec(table).dataLoaded,true)
  assert.equal(rec(table).reloading,false)
})
