import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import {loadOil} from '../runtime/ios/oil.mjs'
import {Views} from '../runtime/ios/views.mjs'
import {splitWidths,viewCall,views} from '../runtime/ios/views-wasm.mjs'
import {arm64Fixture} from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
function fixture(t) {
  const binary=arm64Fixture(words=>{
    words(0x200,0xd65f03c0)
    // Increment the counter in the closure's context.
    words(0x204,0xf9400288,0x91000508,0xf9000288,0xd65f03c0)
  })
  const guest=new Views(uc,binary,{oil})
  t.after(()=>guest.close())
  return guest
}

test('one item comparison per sheet retains only unique children in the same presentation',t=>{
  const guest=fixture(t),entry=guest.image.entry
  const width=512,itemType=guest.frameworkType('Model',0,width)
  const row=meta=>({type:{name:'Row'},meta,body:entry})
  const targets=[guest.frameworkType('Document'),guest.frameworkType('Inspector')]
  const contexts=[guest.alloc(8),guest.alloc(8)],dismissed=[]
  const read=guest.read.bind(guest),call=guest.call.bind(guest)
  let reads=0,document=1
  guest.read=(p,size)=>{if(size===width)reads++;return read(p,size)}
  guest.call=(address,args)=>{
    if(address===entry+4)dismissed.push(contexts.indexOf(args[20]))
    return call(address,args)
  }
  // Each builder produces a fresh copy of its Item. Siblings deliberately
  // repeat a type at the end, and the child item stays the same when the
  // parent changes. The nested direct link must then be discarded.
  guest.views.push(row(1))
  guest.fields=()=>[]
  guest.captureView=meta=>!!guest.views.push(row(meta))
  guest.renderBody=view=>{
    const level=guest.sheets.length
    if(level<2) {
      const item=guest.alloc(width)
      guest.put(item,level?100:document)
      guest.modifiers.push({name:'sheet',shown:true,level,itemType,item,content:entry,
        dismiss:entry+4,dismissContext:contexts[level],owner:guest.activeView,target:targets[level]})
    } else if(view.meta===targets[1]) {
      for(let i=0;i<96;i++)guest.views.push(row(50+i))
      guest.views.push(row(50))
    }
    return 0
  }
  guest.render()
  assert.equal(guest.sheets.length,2)
  const actions=new Set([entry])
  for(const v of guest.views)if(v.meta===50||v.meta===51)v.appearanceActions=actions
  guest.refresh()
  assert.equal(reads,4)
  assert.equal(guest.views.find(v=>v.meta===51).appearanceActions,actions)
  assert.ok(guest.views.filter(v=>v.meta===50).every(v=>!v.appearanceActions))
  assert.deepEqual(dismissed,[])
  guest.dirtyFrom=guest.sheets[0].start
  guest.refresh()
  assert.equal(reads,6,'a mounted parent is never re-compared')
  assert.equal(guest.views.find(v=>v.meta===51).appearanceActions,actions)
  guest.pushDirect({direct:guest.frameworkType('Child'),value:0})
  guest.refresh()
  const direct=guest.directDestination
  assert.ok(direct)
  guest.refresh()
  assert.equal(guest.directDestination,direct)
  assert.deepEqual(dismissed,[])
  document++
  guest.refresh()
  assert.equal(guest.directDestination,undefined)
  assert.equal(guest.views[guest.activeSheet.start].meta,targets[1])
  assert.deepEqual(dismissed,[1,0])
  assert.deepEqual(contexts.map(p=>guest.ptr(p)),[1,1])
  assert.equal(guest.replacing,undefined)
  assert.equal(guest.redrawing,undefined)
})

test('inline appearance wins over its trailing copy and never executes unaligned callbacks',t=>{
  const guest=fixture(t),entry=guest.image.entry
  const indirect=guest.alloc(64),modifier=guest.alloc(64),count=guest.alloc(8),other=guest.alloc(8)
  guest.put32(modifier+36,32)
  guest.put(indirect,entry+4,count,entry,other,entry+4,other)
  const scope={guest,view:{}}
  // The body result can be invalidated by a builder in the callback.
  viewCall(scope,views.mount_appearance,indirect,modifier,Number.MAX_SAFE_INTEGER)
  viewCall(scope,views.mount_appearance,indirect,modifier,indirect)
  assert.equal(guest.ptr(count),1)
  assert.equal(guest.ptr(other),0)
  assert.deepEqual(scope.view.disappear,{action:entry,context:other})
  viewCall({guest,view:{}},views.mount_appearance,0,modifier,indirect)
  assert.equal(guest.ptr(other),1)
  guest.put(indirect+32,entry+1)
  viewCall({guest,view:{}},views.mount_appearance,0,modifier,indirect)
  assert.equal(guest.ptr(other),1)
})

test('a failed rebuild releases the transient view, sheet comparison and reference scopes',t=>{
  const guest=fixture(t)
  guest.fields=()=>[]
  guest.views=[{type:{name:'Root'},meta:1,body:guest.image.entry}]
  const sheet={name:'sheet',level:0,shown:true,start:1,owner:0,content:guest.image.entry,target:0}
  guest.sheets.push(sheet)
  guest.renderBody=()=>guest.modifiers.push(sheet)
  guest.captureView=()=>{
    assert.equal(guest.replacing.kept,1)
    throw new Error('builder error')
  }
  assert.throws(()=>guest.refresh(),/builder error/)
  assert.equal(guest.building,undefined)
  assert.equal(guest.replacing,undefined)
  assert.equal(guest.redrawing,undefined)
  guest.renderBody=()=>{throw new Error('body error')}
  assert.throws(()=>guest.refresh(),/body error/)
  assert.equal(guest.building,undefined)
  assert.equal(guest.redrawing,undefined)
})

test('the ninth layer is rejected before its builder runs or its parent changes',t=>{
  const guest=fixture(t)
  const current=guest.navigation={count:1}
  guest.sheets=Array.from({length:8},()=>({start:0}))
  guest.modifiers.push({name:'sheet',level:8,shown:true,content:guest.image.entry,target:0})
  assert.throws(()=>guest.renderSheets(0,[]),/Sheet nesting limit reached/)
  assert.equal(guest.sheets.length,8)
  assert.equal(guest.navigation,current)
})

test('different navigation identities never borrow the old presenter’s appearance or pending changes',t=>{
  const guest=fixture(t)
  guest.fields=()=>[]
  const owner={meta:100,route:7,changes:new Map(),appeared:true,disappear:{action:guest.image.entry}}
  guest.redrawing={levels:[new Map([[owner.meta,owner]])],owner,binding:10}
  const other={meta:owner.meta,route:8}
  guest.inject(other)
  assert.equal(other.appeared,undefined)
  assert.equal(other.changes,undefined)
  assert.equal(other.disappear,undefined)
  const refresh={meta:owner.meta,route:owner.route}
  guest.inject(refresh)
  assert.equal(refresh.appeared,true)
  assert.equal(refresh.changes,owner.changes)
  assert.equal(refresh.disappear,owner.disappear)
  assert.equal(guest.redrawing.levels[0].size,0)
})

test('an inline third pane with an explicit zero frame stays mounted without taking space',t=>{
  const guest=fixture(t)
  guest.splitLayout=[{roots:[]},{roots:[]}]
  guest.captureView=()=>!!guest.views.push({})
  const source=guest.alloc(64),entry={splitChild:{target:1,id:16,frame:24}}
  guest.put(source+16,42,0,0)
  guest.observeCopy(0,source,0,false,entry)
  guest.observeCopy(0,source,0,false,entry)
  assert.equal(guest.splitLayout.length,3)
  assert.equal(guest.views.length,1)
  assert.equal(guest.views[0].navigationKey,42)
  splitWidths(guest.splitLayout,900,true)
  assert.deepEqual(guest.splitLayout.map(p=>p.visible),[450,450,0])
})

test('only visible column roles consume layout width and a measured path can stand alone',()=>{
  const layout=[{width:250},{},{width:150},{width:300}]
  assert.equal(splitWidths(layout,900,true),3)
  assert.deepEqual(layout.map(p=>[p.column,p.visible]),[
    ['sidebar',250],['detail',500],['supplementary',150],[undefined,undefined]])
  const detail=[{hasPath:true,measurement:{},width:520,maxWidth:0},{inline:true}]
  assert.equal(splitWidths(detail,800,true),2)
  assert.deepEqual(detail.map(p=>[p.column,p.visible,p.proposed]),[['detail',0,520],['supplementary',800,800]])
  assert.equal(splitWidths([{}],600,true),0)
  assert.equal(splitWidths([{hasPath:true,measurement:{}}],600,true),1)
  assert.equal(views.accepts_inline(1,true,true,false),true)
  assert.equal(views.accepts_inline(2,true,true,true),false)
  assert.equal(views.accepts_inline(3,true,true,false),false)
  assert.equal(views.column_content('[ModifiedContent]y[ModifiedContent]y[Child]GG'),2)
  assert.equal(views.column_content('[ModifiedContent]yAAy[Child]GG'),0)
  assert.equal(views.optional_content('[EmptyView]Sg'),true)
  assert.equal(views.optional_content('[EmptyView]SgSg'),false)
  assert.equal(views.optional_content('[EmptyView]G'),false)
  assert.throws(()=>splitWidths(Array.from({length:513},()=>({})),640,true),/Too many/)
})
