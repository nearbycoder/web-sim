import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId, metrics } from '../runtime/devices.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { digest, unpackIPA } from '../runtime/ios/package.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
const byFlag='_$s7SwiftUI4ViewPAAE5sheet11isPresented9onDismiss7contentQrAA7BindingVySbG_yycSgqd__yctAaBRd__lF'
const byItem='_$s7SwiftUI4ViewPAAE5sheet4item9onDismiss7contentQrAA7BindingVyqd__SgG_yycSgqd_0_qd__cts12IdentifiableRd__AaBRd_0_r0_lF'
const label='_$s7SwiftUI4TextV_9tableName6bundle7commentAcA18LocalizedStringKeyV_SSSgSo8NSBundleCSgs06StaticI0VSgtcfC'
const dismiss='_$s7SwiftUI13DismissActionV14callAsFunctionyyF'

function fixture(t) {
  const binary=arm64Fixture(words=>{
    // Save the indirect item address and call SwiftUI.Text with a captured title.
    words(0x200,0xf9000e80,0xa9400680,0xf9400a89,0xd61f0120)
    // Increment the context's count on every onDismiss callback.
    words(0x220,0xf9400288,0x91000508,0xf9000288,0xd65f03c0)
    // A resilient item's optional tag is inside the payload's final byte.
    words(0x240,0x39401c00,0xd65f03c0)
    words(0x250,0x39001c01,0xd65f03c0)
  })
  const guest=new Views(uc,binary,{oil})
  t.after(()=>guest.close())
  const entry=guest.image.entry,binding=guest.alloc(16),model=guest.alloc(64)
  const value=model+16,context=guest.alloc(32),count=guest.alloc(8),text=guest.frameworkType('Text')
  guest.put(model,0,binding)
  guest.put(context,...guest.pair('Presented'),guest.symbol(label))
  guest.states.set(binding,{value,view:0})
  guest.activeView=0
  guest.actions.set(1,{url:'hidden'})
  guest.options.openURL=()=>assert.fail('Unexpected activation of a hidden control')
  function present(type) {
    const base={7:text,8:guest.alloc(64),20:guest.alloc(32)}
    guest.put(guest.x('SP'),text)
    if(type)guest.call(guest.symbol(byItem),{...base,0:model,1:entry+32,2:count,3:entry,4:context,6:type})
    else guest.call(guest.symbol(byFlag),{...base,0:0,1:binding,2:guest.byte(value),3:entry+32,4:count,5:entry,6:context})
    guest.renderSheets(0,[])
  }
  return {guest,present,value,count,context,binding}
}

test('a real Bool binding blocks interactions behind a sheet and dismisses exactly once',t=>{
  const {guest,present,value,count}=fixture(t)
  guest.put8(value,1)
  present()
  assert.equal(guest.tree.at(-1).sheet,1)
  assert.equal(guest.tree.at(-1).elements[0].text,'Presented')
  guest.activate(1)
  guest.activeSheet.dismissDisabled=true
  guest.back()
  assert.equal(guest.byte(value),1)
  assert.equal(guest.ptr(count),0)
  guest.call(guest.symbol(dismiss),{})
  guest.advance()
  guest.back()
  assert.equal(guest.byte(value),0)
  assert.equal(guest.ptr(count),1)
  assert.equal(guest.canGoBack,false)
})

test('a zero-valued item differs from nil and dismissal writes just the optional',t=>{
  const {guest,present,value,count,context}=fixture(t)
  const int=guest.frameworkType('Si')
  guest.put(value,0,0)
  guest.put8(value+9,47)
  present(int)
  const argument=guest.ptr(context+24)
  assert.ok(argument&&argument!==value)
  assert.equal(guest.ptr(argument),0)
  guest.back()
  assert.equal(guest.byte(value+8),1)
  assert.equal(guest.byte(value+9),47)
  assert.equal(guest.ptr(count),1)
  present(int)
  assert.equal(guest.canGoBack,false)
  assert.equal(guest.tree.length,0)
})

test('a String item with spare representations does not overwrite the next field',t=>{
  const {guest,present,value}=fixture(t)
  const string=guest.frameworkType('SS')
  guest.put(value,...guest.pair(''),77)
  present(string)
  assert.ok(guest.canGoBack)
  guest.back()
  assert.equal(guest.word(value+8),0n)
  assert.equal(guest.ptr(value+16),77)
  present(string)
  assert.equal(guest.canGoBack,false)
})

test('a guest optional tag witness can reuse the last byte of storage',t=>{
  const {guest,present,value,binding}=fixture(t)
  const item=guest.frameworkType('ResilientValue',0,8)
  guest.put(guest.ptr(item-8)+48,guest.image.entry+64,guest.image.entry+80)
  guest.states.get(binding).type=guest.frameworkType('OptionalResilientValue',0,8)
  guest.put(value,0,77)
  present(item)
  assert.ok(guest.canGoBack)
  guest.back()
  assert.equal(guest.byte(value+7),1)
  assert.equal(guest.ptr(value+8),77)
  present(item)
  assert.equal(guest.canGoBack,false)
})

// Optional smoke against a locally supplied executable. The app's own
// URLProtocol provides the demo. No service connection is made by this test.
const demo=process.env.WEB_SIM_TEST_DEMO_IPA
const title=n=>n.accessibility||n.text||n.children?.map(title).filter(Boolean).join(' ')||n.identifier
async function appFixture(t) {
  const bytes=await readFile(demo),{app,binary}=await unpackIPA(bytes)
  let requests=0
  const guest=new Views(uc,binary,{oil,app,bundle:app.bundle,display:metrics(byId.get('iphone-15')),
    request:()=>{requests++;return {error:-1009}},permissions:{notifications:'denied'}})
  t.after(async()=>{
    guest.close()
    assert.equal(requests,0)
    assert.equal(await digest(binary),app.hashes.executable)
    assert.equal(await digest(bytes),app.hashes.ipa)
  })
  guest.launch(app.bundle)
  guest.advance()
  const flatten=list=>list.flatMap(e=>e.kind==='container'&&Array.isArray(e.children)?flatten(e.children):[e])
  const controls=()=>flatten(guest.tree.filter(p=>!p.owner&&(p.sheet||0)===guest.sheets.length).flatMap(p=>p.elements))
  const button=pattern=>controls().find(e=>e.kind==='button'&&e.action&&
    (pattern.test(title(e))||e.children?.some(child=>pattern.test(child.text))))
  const click=pattern=>{
    const item=button(pattern)
    assert.ok(item,'Missing visible control '+pattern)
    guest.activate(item.action)
  }
  const fold=open=>{
    const display=metrics(byId.get('iphone-duo'),open)
    Object.assign(guest.options,{display,tablet:display.pad})
    guest.begin()
    guest.refresh()
    guest.advance()
  }
  return {app,guest,controls,button,click,fold}
}

test('local Bool sheet uses the guest form, detent, entry field, Done and Back',{skip:!demo},async t=>{
  const {guest,controls,button,click}=await appFixture(t)
  const underlying=button(/Try demo/i)
  click(/Other server/i)
  assert.equal(guest.sheets.length,1)
  assert.ok(guest.tree.some(p=>p.sheet===1&&p.collection==='form'&&p.detents.includes('medium')))
  const heading=controls().findIndex(e=>e.role==='heading')
  assert.ok(heading>=0&&heading<controls().findIndex(e=>e.kind==='field'))
  assert.ok(controls().some(e=>e.role==='note'))
  guest.activate(underlying.action)
  assert.equal(guest.sheets.length,1)
  const field=()=>controls().find(e=>e.kind==='field')
  guest.input(field().action,'example.invalid')
  assert.equal(field().value,'example.invalid')
  assert.equal(button(/^Done$/).placement,'confirmationAction')
  click(/^Done$/)
  assert.equal(guest.sheets.length,0)
  click(/Other server/i)
  guest.back()
  assert.equal(guest.canGoBack,false)
  assert.ok(button(/Try demo/i))
})

test('offline demo selects nil tags, preserves a draft across a fold and creates a new session',
  {skip:!demo,timeout:60000},async t=>{
    const {guest,controls,button,click,fold}=await appFixture(t)
    click(/Try demo/i)
    const rows=()=>controls().filter(e=>e.kind==='link')
    const count=rows().length
    assert.ok(count>0)
    const expertPicker=()=>{
      click(/Filter sessions/i)
      return guest.menu.elements.find(e=>e.kind==='picker'&&e.text==='Expert')
    }
    const first=expertPicker()
    assert.ok(first.children[0].selected)
    assert.match(first.children[0].text,/Any expert/i)
    guest.activate(first.children[1].action)
    const next=expertPicker()
    assert.ok(next.children[1].selected)
    guest.activate(next.children[0].action)
    assert.ok(expertPicker().children[0].selected)
    guest.back()
    guest.activate(rows()[0].action)
    assert.equal(guest.sheets.length,0)
    guest.back()
    assert.equal(guest.canGoBack,false)
    click(/^New session$/)
    assert.equal(button(/^Cancel$/).placement,'cancellationAction')
    click(/^Cancel$/)
    assert.equal(guest.sheets.length,0)
    click(/^New session$/)
    click(/^Docs Writer/)
    const prompt=()=>controls().find(e=>e.multiline)
    const value='Local smoke test'
    guest.input(prompt().action,value)
    assert.equal(prompt().value,value)
    click(/^Session settings$/)
    assert.equal(guest.sheets.length,2)
    assert.ok(controls().some(e=>e.kind==='search'))
    // Model rows have both a title and a description. Effort options in
    // the same sheet contain only a single text label.
    const models=()=>controls().filter(e=>e.kind==='button'&&!e.placement&&e.children?.filter(n=>n.kind==='text').length>=2)
    const checked=e=>e.children.some(n=>n.system==='checkmark')
    const name=e=>e.children.find(n=>n.kind==='text').text
    assert.equal(models().filter(checked).length,1)
    const alternative=models().find(e=>!checked(e))
    assert.ok(alternative)
    guest.activate(alternative.action)
    assert.deepEqual(models().filter(checked).map(name),[name(alternative)])
    click(/^Done$/)
    assert.equal(guest.sheets.length,1)
    assert.equal(button(/^Session settings$/).value,name(alternative))
    assert.equal(prompt().value,value)
    fold(true)
    assert.equal(prompt().value,value)
    fold(false)
    assert.equal(prompt().value,value)
    click(/^Start session$/)
    assert.equal(guest.sheets.length,0)
    assert.ok(guest.tree.some(p=>p.type==='ChatScreen'))
    guest.back()
    assert.equal(rows().length,count+1)
    click(/^New session$/)
    click(/^Docs Writer/)
    assert.equal(prompt().value,'')
    click(/^Cancel$/)
    assert.equal(guest.sheets.length,0)
  })

test('offline file renders Markdown, posts a local comment and stays open through folding',{skip:!demo},async t=>{
  const {guest,controls,button,click,fold}=await appFixture(t)
  click(/Try demo/i)
  click(/^Inbox/)
  click(/View comment/i)
  const rendered=()=>guest.tree.some(p=>p.sheet===1&&p.type==='MarkdownBlockView'&&p.elements.some(e=>e.text))
  assert.ok(rendered())
  click(/^Show source$/)
  const lines=guest.tree.filter(p=>p.sheet===1&&p.type==='SourceLine')
  assert.ok(lines.length>1)
  lines.forEach((row,i)=>assert.equal(row.elements[0].text,String(i+1)))
  assert.ok(lines.some(row=>row.elements[1].text.trim()))
  click(/^Show preview$/)
  assert.ok(rendered())
  click(/^Comments$/)
  assert.equal(guest.sheets.length,2)
  const field=controls().find(n=>n.kind==='field')
  assert.ok(field)
  const comment='Local fixture feedback'
  guest.input(field.action,comment)
  click(/^Post comment$/)
  assert.ok(controls().some(n=>n.text===comment))
  click(/^Done$/)
  assert.equal(guest.sheets.length,1)
  assert.equal(button(/comments/i).badge,1)
  fold(true)
  assert.ok(guest.tree.some(p=>p.sheet===1&&p.type==='VFSFileSheet'))
  assert.ok(rendered())
  guest.back()
  assert.equal(guest.sheets.length,0)
  assert.ok(button(/View comment/i))
})

test('offline Settings pushes a concrete destination, changes a demo space and presents a child sheet',
  {skip:!demo,timeout:45000},async t=>{
    const {app,guest,controls,button,click,fold}=await appFixture(t)
    const link=pattern=>controls().find(e=>e.kind==='link'&&pattern.test(title(e)))
    click(/Try demo/i)
    const active=guest.actions.size
    click(/^More$/)
    const options=guest.menu.elements.filter(item=>item.action)
    const labels=options.map(title)
    assert.equal(labels[0],'Search everything')
    assert.ok(labels.includes('Connectors'))
    assert.equal(labels.at(-1),'Settings')
    const stale=options.at(-1).action
    click(/^New session$/)
    assert.equal(guest.sheets.length,0,'a covered toolbar item must not execute')
    assert.ok(guest.canGoBack)
    guest.back()
    assert.equal(guest.canGoBack,false)
    assert.equal(guest.menu,undefined)
    assert.equal(guest.actions.size,active)
    assert.ok(options.every(item=>!guest.actions.has(item.action)))
    click(/^More$/)
    const settings=guest.menu.elements.find(e=>title(e)==='Settings')
    assert.notEqual(settings.action,stale)
    guest.activate(stale)
    assert.equal(guest.sheets.length,0)
    assert.ok(guest.menu)
    guest.activate(settings.action)
    assert.equal(guest.menu,undefined)
    assert.equal(guest.actions.has(settings.action),false)
    assert.equal(guest.sheets.length,1)
    assert.ok(controls().some(e=>e.text===app.version+' ('+app.build+')'))
    guest.activate(link(/^Space /).action)
    const selected=()=>controls().find(e=>e.kind==='button'&&/Current space/.test(title(e)))
    const previous=selected()
    assert.ok(previous)
    const different=controls().find(e=>e.kind==='button'&&e!==previous)
    assert.ok(different)
    guest.activate(different.action)
    assert.notEqual(title(previous),title(selected()))
    fold(true)
    assert.ok(guest.tree.some(p=>p.direct&&p.type==='SpacesView'))
    guest.back()
    assert.ok(link(/^Space /).action>guest.activeSheet.actionStart)
    guest.activate(link(/^Diagnostics$/).action)
    assert.ok(guest.tree.some(p=>p.direct&&p.type==='DiagnosticsView'&&p.elements.length))
    const term=controls().findIndex(e=>e.role==='term')
    assert.ok(term>=0)
    assert.equal(controls()[term+1].role,'definition')
    guest.back()
    click(/^Other server/)
    assert.equal(guest.sheets.length,2)
    assert.ok(controls().some(e=>e.kind==='field'))
    click(/^Done$/)
    assert.equal(guest.sheets.length,1)
    assert.ok(button(/^Other server/))
    click(/^Done$/)
    assert.equal(guest.sheets.length,0)
    assert.equal(guest.canGoBack,false)
  })
