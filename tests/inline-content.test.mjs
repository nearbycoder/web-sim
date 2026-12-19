import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
const change='_$s7SwiftUI4ViewPAAE8onChange2of7initial_Qrqd___Sbyqd___qd__tctSQRd__lF'
const promptField='_$s7SwiftUI9TextFieldVA2A0C0VRszrlE_4text6prompt4axisACyAEGAA18LocalizedStringKeyV_AA7BindingVySSGAESgAA4AxisOtcfC'
const projected='_$s7SwiftUI7BindingV14projectedValueACyxGvg'
const get='_$s7SwiftUI7BindingV12wrappedValuexvg'
const set='_$s7SwiftUI7BindingV12wrappedValuexvs'

function fixture(t) {
  const image=arm64Fixture(words=>words(0x200,0xd65f03c0))
  const guest=new Views(uc,image,{oil,request:()=>assert.fail('No network in the inline view fixture')})
  t.after(()=>guest.close())
  guest.page={type:'Test',elements:[]}
  guest.activeView=0
  const refs=new Map()
  function descriptor(name) {
    if(refs.has(name))return refs.get(name)
    const desc=guest.alloc(16)
    refs.set(name,desc)
    guest.descriptors.set(desc,{name,desc,kind:17,flags:0})
    return desc
  }
  function view(name,size,body=guest.image.entry) {
    const desc=descriptor(name),meta=guest.frameworkType(name,0,size),table=guest.alloc(32)
    Object.assign(guest.descriptors.get(desc),{meta})
    Object.assign(guest.typesByAddress.get(meta),{meta,desc})
    guest.conformances.set(desc,new Map([['_$s7SwiftUI4ViewMp',table]]))
    guest.tables.set(table,{addr:table,requirements:new Map([['_$s7SwiftUI4ViewP4body4BodyQzvgTq',body]])})
    return meta
  }
  // Encode real relative symbolic references into borrowed guest memory.
  function lookup(spelling) {
    const start=guest.alloc(spelling.length*5+1)
    let p=start
    for(const token of spelling.match(/\[\w+\]|./g)) {
      if(token[0]!=='[')guest.put8(p++,token.charCodeAt(0))
      else {
        guest.put8(p++,1)
        guest.put32(p,descriptor(token.slice(1,-1))-p)
        p+=4
      }
    }
    return guest.lookup(start,p-start)
  }
  return {guest,view,lookup}
}

test('the stored stack, tuple and modifier offsets agree on the trailing custom View',t=>{
  const {guest,view,lookup}=fixture(t)
  const child=view('StatusBadge',88)
  const args='[_ConditionalContent]y[Text][Image]GSg_[StatusBadge]'
  const tuple=lookup(args+'t')
  const stack=lookup('[Tree]y_[_HStackLayout][TupleContent]y'+args+'QPGG')
  const item='[HStack]y[TupleContent]y'+args+'QPGG'
  const modified=lookup('[ModifiedContent]y'+item+'[_AnimationModifier]ySbGG')
  const offset=guest.u32(stack+44)+guest.u32(tuple+48)
  assert.ok(offset>=24)
  assert.ok(guest.u32(modified+36)>=offset+guest.sizeOf(child))
  const source=guest.alloc(guest.sizeOf(modified))
  guest.put(source+offset,37)
  guest.put(source+offset+80,91)
  guest.call(guest.symbol(change),{4:modified,8:guest.alloc(16),20:source})
  guest.captureInlineTail(stack,source)
  assert.equal(guest.views.length,1)
  const captured=guest.views[0]
  assert.equal(captured.meta,child)
  guest.put(source+offset,0)
  assert.equal(guest.ptr(captured.value),37)
  assert.equal(guest.ptr(captured.value+80),91)

  view('Counter',32)
  const inset='[_InsetViewModifier]y'+item+'G'
  lookup(inset)
  const wrapper=lookup('[ModifiedContent]yAAy[Counter][_EnvironmentKeyWritingModifier]y[Color]GG'+inset+'G')
  const outer=guest.alloc(guest.sizeOf(wrapper))
  guest.put8(outer+guest.u32(wrapper+36)+17,2)
  guest.captureInlineInsets(wrapper,outer)
  assert.equal(captured.placement,'bottomBar')
})

test('a non-View or a tuple with extra siblings cannot become a trailing View',t=>{
  const {guest,view,lookup}=fixture(t)
  view('Counter',32)
  for(const tail of ['[Record]','[Text]_[Counter]']) {
    const tuple=lookup('[_ConditionalContent]y[Image][Text]GSg_'+tail+'t')
    assert.equal(guest.typesByAddress.get(tuple).inlineTail,undefined)
  }
})

test('a multiline prompt belongs to its field and a projected Binding reads the edited state',t=>{
  const {guest,lookup}=fixture(t)
  const binding=lookup('[Binding]ySSG'),state=guest.alloc(8),value=guest.alloc(16)
  const initial=guest.pair('First')
  guest.put(value,...initial)
  guest.states.set(state,{type:guest.frameworkType('SS'),value,view:0})
  const location=guest.alloc(32),copy=guest.alloc(32),result=guest.alloc(16)
  guest.put(location,0,state,...initial)
  guest.call(guest.symbol(projected),{0:binding,8:copy,20:location})
  const text=guest.element('text',{text:'A visible prompt'})
  guest.put(guest.x('SP'),text,0,0,0,1)
  const [a,b]=guest.pair('Title')
  guest.call(guest.symbol(promptField),{0:a,1:b,2:0,3:0,4:0,5:guest.ptr(copy+8),6:initial[0],7:initial[1],8:result})
  const field=guest.property(guest.ptr(result))
  assert.deepEqual(guest.page.elements,[field])
  assert.equal(field.text,'A visible prompt')
  assert.equal(field.multiline,true)
  assert.equal(field.value,'First')
  guest.input(field.action,'Two lines\n🙂')
  guest.call(guest.symbol(get),{0:binding,8:result,20:copy})
  assert.equal(guest.strAt(result),'Two lines\n🙂')
  guest.put(result,...guest.pair('Third'))
  guest.call(guest.symbol(set),{0:result,20:copy})
  assert.equal(guest.strAt(value),'Third')
})

test('a constant Boolean Binding copies only a single byte into its result',t=>{
  const {guest,lookup}=fixture(t)
  const binding=lookup('[Binding]ySbG'),location=guest.alloc(32),result=guest.alloc(16)
  guest.put(location,0,0,1,0)
  guest.put8(result+1,27)
  guest.call(guest.symbol(get),{0:binding,8:result,20:location})
  assert.equal(guest.byte(result),1)
  assert.equal(guest.byte(result+1),27)
})

test('simultaneous tap recognizers preserve an existing field action',t=>{
  const {guest}=fixture(t)
  const tap=guest.alloc(32),ended=guest.alloc(32),out=guest.alloc(32)
  const target=guest.alloc(8)
  const simultaneous='_$s7SwiftUI4ViewPAAE19simultaneousGesture_9includingQrqd___AA0E4MaskVtAA0E0Rd__lF'
  const attach=()=>guest.call(guest.symbol(simultaneous),{0:ended,1:3,8:out,20:target})
  guest.call(guest.symbol('_$s7SwiftUI10TapGestureV5countACSi_tcfC'),{0:1,8:tap})
  guest.call(guest.symbol('_$s7SwiftUI7GesturePAAE7onEndedyAA01_eC0VyxGy5ValueQzcF'),
    {0:guest.image.entry,1:0,8:ended,20:tap})
  const text=guest.property(guest.element('text',{text:'Caption'}))
  attach()
  assert.equal(guest.actions.get(text.action).action,guest.image.entry)
  const field=guest.property(guest.field('field',guest.alloc(8),'Label',''))
  const id=field.action
  attach()
  assert.equal(field.action,id)
  assert.ok(guest.actions.get(id).input)
})

test('a custom menu body is transient and leaves the underlying pages alone',t=>{
  const {guest,view}=fixture(t)
  const content=view('CustomItems',8,guest.symbol('_$s7SwiftUI7DividerVACycfC'))
  const page=guest.page
  const underlying=guest.property(guest.element('text',{text:'Underlying'}))
  guest.openMenu({action:guest.image.entry,context:0,content})
  assert.deepEqual(guest.menu.elements,[{kind:'divider'}])
  assert.equal(guest.views.length,0)
  assert.equal(guest.page,page)
  assert.deepEqual(page.elements,[underlying])
  guest.back()
  assert.equal(guest.menu,undefined)
  assert.equal(guest.page,page)
})

test('a failed custom menu restores navigation and drops temporary bindings and modifiers',t=>{
  const {guest,view}=fixture(t)
  const content=view('Items',8)
  const page=guest.page,nav=guest.navigation={count:2}
  const current=guest.building={meta:content}
  const call=guest.call.bind(guest)
  guest.call=(fn,registers)=>{
    if(fn===guest.image.entry&&registers[0]===content) {
      guest.field('field',7,'Temporary','')
      guest.modifiers.push({name:'destination'})
      guest.navigation={count:1}
      throw new Error('Menu body failed')
    }
    return call(fn,registers)
  }
  assert.throws(()=>guest.openMenu({action:guest.image.entry,content,owner:12}),/Menu body failed/)
  assert.equal(guest.page,page)
  assert.equal(guest.building,current)
  assert.equal(guest.activeView,0)
  assert.equal(guest.navigation,nav)
  assert.equal(guest.menu,undefined)
  assert.equal(guest.views.length,0)
  assert.equal(guest.modifiers.length,0)
  assert.equal(guest.actions.size,0)
})

test('picker actions own a snapshot and write through the original state or constant binding',t=>{
  const {guest}=fixture(t)
  const type=guest.frameworkType('Si'),value=guest.alloc(8),tag=guest.alloc(8)
  const state=guest.alloc(16),fixed=guest.object('Binding',{constant:true,type,size:8})
  guest.states.set(state,{type,value,view:0})
  for(const id of [fixed,state]) {
    guest.page={type:'Picker',elements:[],bindingID:id,binding:guest.states.get(id)||guest.property(id),selection:value}
    guest.put(value,17)
    const shared=guest.alloc(8)
    guest.put(tag,shared)
    guest.freshCollections.add(shared)
    const option=guest.property(guest.element('label',{text:'Other'}))
    guest.addOption(option,tag)
    assert.equal(option.selected,false)
    assert.ok(option.action)
    assert.equal(guest.freshCollections.has(shared),false)
    guest.put(tag,41)
    guest.activate(option.action)
    assert.equal(guest.ptr(value),id===fixed?17:shared)
  }
})

test('an inline control receives its own accessibility label instead of relabeling a sibling',t=>{
  const {guest,view}=fixture(t)
  const meta=view('CustomControl',16,guest.symbol('_$s7SwiftUI7DividerVACycfC'))
  const label='_$s7SwiftUI4ViewPAAE18accessibilityLabelyAA15ModifiedContentVyxAA31AccessibilityAttachmentModifierVGAA18LocalizedStringKeyVF'
  guest.element('button',{accessibility:'First'})
  const [a,b]=guest.pair('Second')
  guest.call(guest.symbol(label),{0:a,1:b,4:meta,8:guest.alloc(32),20:guest.alloc(16)})
  assert.deepEqual(guest.page.elements.map(e=>e.accessibility),['First','Second'])
  assert.equal(guest.views.length,0)
})
