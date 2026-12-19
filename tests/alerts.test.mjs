import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
const dialog='_$s7SwiftUI4ViewPAAE18confirmationDialog_11isPresented15titleVisibility10presenting7actions7messageQrAA18LocalizedStringKeyV_AA7BindingVySbGAA0I0Oqd_1_Sgqd__qd_1_XEqd_0_qd_1_XEtAaBRd__AaBRd_0_r1_lF'
const alert='_$s7SwiftUI4ViewPAAE5alert_11isPresented7actionsQrAA18LocalizedStringKeyV_AA7BindingVySbGqd__yXEtAaBRd__lF'
const button='_$s7SwiftUI6ButtonVA2A4TextVRszrlE_4role6actionACyAEGAA18LocalizedStringKeyV_AA0C4RoleVSgyyctcfC'
const message='_$s7SwiftUI4TextV_9tableName6bundle7commentAcA18LocalizedStringKeyV_SSSgSo8NSBundleCSgs06StaticI0VSgtcfC'

function fixture(t) {
  const image=arm64Fixture(words=>{
    // Record the supplied item address and tail-call SwiftUI.Button with a
    // captured localized title, role, harmless callback and callback context.
    words(0x200,0xf9001a80,0xa9400680,0xd2800002,0xd2800003,0xa9411684,0xa9422686,0xd61f0120)
    // The callback can only write 1 to a scratch slot.
    words(0x220,0xd2800028,0xf9000288,0xd65f03c0)
    // Supply a localized message to the SwiftUI.Text constructor.
    words(0x230,0xa9400680,0xf9400a89,0xd61f0120)
  })
  const guest=new Views(uc,image,{oil,request:()=>assert.fail('No network in the alert fixture')})
  t.after(()=>guest.close())
  guest.page={type:'Test',elements:[]}
  guest.activeView=0
  const entry=guest.image.entry
  const binding=guest.alloc(16),shown=guest.alloc(8),role=guest.alloc(8),called=guest.alloc(8)
  const builder=guest.alloc(56),description=guest.alloc(24)
  guest.put8(shown,1)
  guest.states.set(binding,{type:guest.frameworkType('Sb'),value:shown,view:0})
  guest.put(builder,...guest.pair('Test action'),role,entry+32,called,guest.symbol(button))
  guest.put(description,...guest.pair('Test message'),guest.symbol(message))
  const [a,b]=guest.pair('Test title')
  const common={0:a,1:b,2:0,3:0,4:0,5:binding,6:1,8:guest.alloc(64),20:guest.alloc(8)}
  function present({confirm=false,visible=true,roleCode=1,empty=false}={}) {
    guest.put8(role,roleCode)
    const item=guest.alloc(16)
    guest.put(item,37,+empty)
    const type=guest.frameworkType('Si')
    const stack=confirm?[item,entry,builder,entry+48,description,0,0,0,type]:[builder]
    guest.put(guest.x('SP'),...stack)
    guest.call(guest.symbol(confirm?dialog:alert),{...common,6:+visible,7:confirm?1:entry})
    return item
  }
  return {guest,called,shown,builder,present}
}

test('a confirmation dialog gets its item, message and role, then Cancel writes only the binding',t=>{
  const {guest,present,called,shown,builder}=fixture(t)
  const item=present({confirm:true})
  assert.equal(guest.ptr(builder+48),item)
  assert.equal(guest.alert.kind,'dialog')
  assert.equal(guest.alert.title,'Test title')
  assert.equal(guest.alert.message,'Test message')
  assert.deepEqual(guest.alert.elements.map(e=>e.role),['destructive','cancel'])
  assert.ok(guest.canGoBack)
  guest.activate(900)
  assert.ok(guest.alert,'Underlying controls cannot close a modal')
  assert.equal(guest.page.elements.length,0)
  guest.activate(guest.alert.elements.find(e=>e.role==='cancel').action)
  assert.equal(guest.ptr(called),0)
  assert.equal(guest.byte(shown),0)
  assert.equal(guest.alert,undefined)
})

test('hidden or nil-item presentations never execute their builders',t=>{
  const {guest,present,builder}=fixture(t)
  present({visible:false})
  present({confirm:true,empty:true})
  assert.equal(guest.alert,undefined)
  assert.equal(guest.ptr(builder+48),0)
  assert.equal(guest.actions.size,0)
})

test('Back selects only an explicit cancel callback and never a destructive action',t=>{
  const {guest,present,called,shown}=fixture(t)
  present()
  guest.back()
  assert.equal(guest.ptr(called),0)
  assert.equal(guest.byte(shown),0)
  guest.put8(shown,1)
  present({roleCode:2})
  assert.deepEqual(guest.alert.elements.map(e=>e.role),['cancel'])
  guest.back()
  assert.equal(guest.ptr(called),1)
  assert.equal(guest.byte(shown),0)
})

test('text and secure fields honor their actual Swift string bindings',t=>{
  const {guest}=fixture(t)
  for(const [kind,ctor] of [
    ['field','_$s7SwiftUI9TextFieldVA2A0C0VRszrlE_4text16onEditingChanged0F6CommitACyAEGAA18LocalizedStringKeyV_AA7BindingVySSGySbcyyctcfC'],
    ['secure','_$s7SwiftUI11SecureFieldVA2A4TextVRszrlE_4text8onCommitACyAEGAA18LocalizedStringKeyV_AA7BindingVySSGyyctcfC'],
  ]) {
    const binding=guest.alloc(16),value=guest.alloc(16),out=guest.alloc(32)
    const [a,b]=guest.pair('Prompt'),[c,d]=guest.pair('initial')
    guest.states.set(binding,{type:guest.frameworkType('SS'),value,view:0})
    guest.page={type:'Test',elements:[]}
    guest.call(guest.symbol(ctor),{0:a,1:b,2:0,3:0,4:0,5:binding,6:c,7:d,8:out})
    const field=guest.property(guest.ptr(out))
    assert.equal(field.kind,kind)
    assert.equal(field.text,'Prompt')
    assert.equal(field.value,'initial')
    guest.input(field.action,'Edited value')
    assert.equal(guest.strAt(value),'Edited value')
  }
})

test('a guest-built menu owns taps and edits until Back or an action, and retires its commands',t=>{
  const {guest,called,builder}=fixture(t)
  const page=guest.page,value=guest.alloc(16),binding=guest.alloc(16)
  guest.put(value,...guest.pair('Visible'))
  guest.states.set(binding,{type:guest.frameworkType('SS'),value,view:0})
  const input=guest.property(guest.field('field',binding,'Name','Visible'))
  guest.actions.set(2,{menu:true,action:guest.image.entry,context:builder})
  guest.actions.set(3,{action:guest.image.entry+32,context:called})
  let stale
  for(let i=0;i<6;i++) {
    guest.activate(2)
    const menu=guest.menu,item=menu.elements[0]
    assert.equal(item.children[0].text,'Test action')
    assert.equal(guest.page,page)
    assert.ok(guest.canGoBack)
    assert.equal(guest.actions.size,4)
    guest.activate(3)
    guest.input(input.action,'Behind menu')
    if(stale)guest.activate(stale)
    assert.equal(guest.menu,menu)
    assert.equal(guest.strAt(value),'Visible')
    assert.equal(guest.ptr(called),0)
    assert.notEqual(stale,item.action)
    if(i===5)guest.activate(item.action)
    else guest.back()
    assert.equal(guest.ptr(called),+(i===5))
    assert.equal(guest.menu,undefined)
    assert.equal(guest.actions.size,3)
    assert.equal(guest.canGoBack,false)
    stale=item.action
    guest.activate(stale)
    assert.equal(guest.ptr(called),+(i===5))
  }
})

test('a background redraw closes a menu before reusing ordinary button numbers',t=>{
  const {guest,called,builder}=fixture(t)
  const entry=guest.image.entry
  guest.fields=()=>[]
  guest.views.push({type:{name:'Toolbar'},meta:1,body:entry})
  guest.renderBody=()=>{
    guest.actions.set(1,{menu:true,action:entry,context:builder})
    guest.element('button',{action:1,text:'Options'})
    return 0
  }
  guest.render()
  guest.activate(1)
  const stale=guest.menu.elements[0].action
  guest.refresh()
  assert.equal(guest.menu,undefined)
  assert.equal(guest.actions.size,1)
  guest.activate(stale)
  guest.activate(1)
  assert.notEqual(guest.menu.elements[0].action,stale)
  guest.activate(stale)
  assert.equal(guest.ptr(called),0)
  guest.activate(guest.menu.elements[0].action)
  assert.equal(guest.ptr(called),1)
})
