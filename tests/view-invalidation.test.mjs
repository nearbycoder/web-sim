import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
function fixture(t) {
  const guest=new Views(uc,arm64Fixture(words=>words(0x200,0xd65f03c0)),{oil})
  t.after(()=>guest.close())
  return guest
}

test('observer aliases invalidate the earliest live reader and unknown changes fall back to root',t=>{
  const guest=fixture(t)
  const registrar='_$s11Observation0A9RegistrarV'
  const create=guest.symbol(registrar+'ACycfC')
  const access=guest.symbol(registrar+'6access_7keyPathyx_s03KeyE0Cyxq_GtAA10ObservableRzr0_lF')
  const write=guest.symbol(registrar+'6didSet_7keyPathyx_s03KeyF0Cyxq_GtAA10ObservableRzr0_lF')
  const mutation=guest.symbol(registrar+'12withMutation2of7keyPath_q0_x_s03KeyG0Cyxq_Gq0_yKXEtKAA10ObservableRzr1_lF')
  const first=guest.alloc(8),second=guest.alloc(8),copy=guest.alloc(8)
  guest.call(create,{8:first})
  guest.call(create,{8:second})
  guest.copy(copy,first,8)
  guest.views=[{},{},{},{}]
  function read(index,ref) {
    guest.building=guest.views[index]
    guest.call(access,{1:guest.alloc(16),20:ref})
    guest.building=undefined
  }
  read(1,first)
  read(2,second)
  read(3,copy)
  guest.call(mutation,{1:guest.alloc(16),2:guest.image.entry,20:second})
  assert.equal(guest.dirtyFrom,2)
  guest.call(write,{1:guest.alloc(16),20:copy})
  assert.equal(guest.dirtyFrom,1)
  guest.call(write,{1:guest.alloc(16),20:second})
  assert.equal(guest.dirtyFrom,1)
  guest.dirty=false
  guest.views[1]={}
  guest.call(write,{20:first})
  assert.equal(guest.dirtyFrom,3)
  guest.views.pop()
  guest.call(write,{20:first})
  assert.equal(guest.dirtyFrom,0)
})

test('an unchanged built-in position does not force a redraw and opaque state stays conservative',t=>{
  const guest=fixture(t)
  const setter=guest.symbol('_$s7SwiftUI9LazyStateV12wrappedValuexvs')
  const source=guest.alloc(32),wrapper=guest.alloc(32),id=guest.alloc(8)
  const state={id,view:3,type:guest.frameworkType('ScrollPosition'),value:guest.alloc(32)}
  guest.put(wrapper+24,id)
  guest.states.set(id,state)
  const write=()=>guest.call(setter,{0:source,1:guest.frameworkType('LazyState'),20:wrapper})
  guest.put(source,1,2,3,4)
  write()
  assert.equal(guest.dirtyFrom,3)
  assert.equal(guest.ptr(state.value+24),4)
  guest.dirty=false
  write()
  assert.ok(!guest.dirty)
  guest.put8(source+31,9)
  write()
  assert.ok(guest.dirty)
  guest.dirty=false
  guest.typesByAddress.get(state.type).desc=guest.alloc(32)
  write()
  assert.ok(guest.dirty)
})

test('a geometry correction discards unmounted columns once and preserves earlier work and invalidation',t=>{
  const guest=fixture(t)
  const view={body:1,value:0,meta:0,pendingEnd:3,actionStart:1,modifierStart:1}
  const sibling={},originalNavigation={}
  guest.views=[{},view,sibling]
  guest.navigation=originalNavigation
  guest.activeView=1
  guest.actions.set(1,{})
  guest.modifiers=[{name:'earlier'}]
  const page={elements:[]}
  let passes=0,callbacks=0
  guest.call=fn=>{
    if(fn===1) {
      assert.equal(guest.navigation,originalNavigation)
      guest.navigation={id:++passes}
      guest.modifiers.push({name:'task',id:passes})
    } else {
      callbacks++
      guest.invalidateView(0)
    }
  }
  guest.renderSplit=()=>{
    guest.views.push({id:passes,columnEnd:4})
    view.pendingChanges=[{args:1,action:2}]
  }
  guest.renderBody(view,page)
  assert.equal(passes,2)
  assert.equal(callbacks,2)
  assert.equal(guest.views[2],sibling)
  assert.deepEqual(guest.views.slice(3),[{id:2,columnEnd:4}])
  assert.deepEqual(guest.modifiers,[{name:'earlier'},{name:'task',id:2}])
  assert.equal(guest.navigation.id,2)
  assert.equal(guest.dirtyFrom,0)
  assert.ok(guest.dirty)
})
