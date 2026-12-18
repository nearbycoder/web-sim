import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId, metrics } from '../runtime/devices.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { digest, unpackIPA } from '../runtime/ios/package.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))

test('ShareLink exposes a local preview, ignores unrelated controls and only copies on request',t=>{
  const binary=arm64Fixture(words=>words(0x200,0xd65f03c0))
  const guest=new Views(uc,binary,{oil,openURL:()=>assert.fail('No external share target')})
  t.after(()=>guest.close())
  const value='https://example.invalid/detail?test=private#fragment'
  guest.actions.set(1,{share:value,link:true})
  guest.activate(1)
  const preview=guest.alert
  assert.equal(preview.message,'https://example.invalid')
  assert.ok(!JSON.stringify(preview).includes('private'))
  guest.activate(1)
  assert.equal(guest.alert,preview)
  guest.back()
  assert.equal(guest.alert,undefined)
  assert.equal(guest.clipboardChanges,0)
  guest.activate(1)
  guest.activate(preview.elements[0].action)
  assert.equal(guest.clipboardChanges,0)
  guest.activate(guest.alert.elements[0].action)
  assert.equal(guest.clipboard,value)
  assert.ok(!JSON.stringify(guest.events).includes('private'))
})

test('rebuilding a body retains pending siblings without duplicating their labels',t=>{
  const image=arm64Fixture(words=>words(0x200,0xd65f03c0))
  const guest=new Views(uc,image,{oil})
  t.after(()=>guest.close())
  const label={action:1,children:[]}
  let version=1
  const item=(name,parent)=>({meta:guest.frameworkType(name),type:{name},body:name,parent})
  guest.views.push(item('Root'))
  guest.call=body=>{
    guest.page.elements.push({kind:'text',text:body+version})
    if(body==='Root') {
      guest.views.push({...item('First',0),label},{...item('Second',0),label})
    }else if(body==='First'||body==='Second')guest.views.push(item(body+'Child',guest.activeView))
  }
  guest.render()
  const redraw=start=>{
    version++
    guest.dirtyFrom=start
    guest.refresh()
    assert.deepEqual(guest.tree.map(p=>p.type),['Root','First','Second','FirstChild','SecondChild'])
    assert.deepEqual(label.children,[guest.tree[1].elements[0],guest.tree[2].elements[0]])
    assert.equal(guest.tree[start].elements[0].text,guest.tree[start].type+version)
  }
  redraw(1)
  redraw(2)
  redraw(1)
})

test('each ARM64 guest has a private text pasteboard and emits only counts',t=>{
  function create() {
    const image=arm64Fixture(words=>words(0x200,0xd65f03c0))
    const guest=new Views(uc,image,{oil,request:()=>assert.fail('No network in the pasteboard fixture')})
    t.after(()=>guest.close())
    const send=(ref,selector,...args)=>Number(guest.call(guest.symbol('_objc_msgSend'),
      [ref,guest.cstring(selector),...args])[0])
    const board=send(guest.object('UIPasteboard'),'generalPasteboard')
    return {guest,message:(selector,...args)=>send(board,selector,...args)}
  }
  const {guest,message}=create(),other=create()
  const value='Local test 👋'
  assert.equal(message('numberOfItems'),0)
  assert.equal(message('hasStrings'),0)
  message('setString:',guest.object('NSString',value))
  assert.equal(guest.property(message('string')),value)
  assert.equal(message('numberOfItems'),1)
  assert.equal(message('hasStrings'),1)
  assert.equal(message('changeCount'),1)
  assert.equal(other.message('string'),0)
  assert.equal(other.message('changeCount'),0)
  guest.writeClipboard('Shared by this guest')
  assert.equal(guest.property(message('string')),'Shared by this guest')
  assert.equal(message('changeCount'),2)
  message('setString:',0)
  assert.equal(message('string'),0)
  assert.equal(message('changeCount'),3)
  assert.equal(message('hasStrings'),0)
  assert.deepEqual(guest.events.filter(e=>e.kind==='clipboard.write'),[
    {kind:'clipboard.write',changeCount:1,length:value.length},
    {kind:'clipboard.write',changeCount:2,length:20},
    {kind:'clipboard.write',changeCount:3,length:0},
  ])
  assert.ok(!JSON.stringify(guest.events).includes(value))
  assert.equal(guest.prefs.size+guest.files.size+guest.keychain.size,0)
})

const demo=process.env.WEB_SIM_TEST_DEMO_IPA
test('offline activity expands all steps, copies their details and preserves the conversation',
  {skip:!demo,timeout:90000},async t=>{
    const {app,binary,resources}=await unpackIPA(await readFile(demo))
    let network=0
    const guest=new Views(uc,binary,{oil,resources,app,bundle:app.bundle,
      display:metrics(byId.get('iphone-18-pro')),request:()=>{network++;return {error:-1009}}})
    t.after(()=>guest.close())
    const elements=()=>guest.tree.flatMap(p=>p.elements)
    const pages=type=>guest.tree.filter(p=>p.type===type)
    const first=type=>pages(type)[0]?.elements.find(e=>e.kind==='button')
    function tap(control) {assert.ok(control?.action);guest.activate(control.action)}
    guest.launch(app.bundle)
    guest.advance()
    tap(elements().find(e=>e.children?.some(c=>/^try demo$/i.test(c.text))))
    tap(elements().find(e=>e.kind==='link'))
    for(let i=0;i<20&&!first('ReplyActionsRow');i++) {
      const next=guest.waiters.filter(w=>w.reason==='dispatch'&&w.until-performance.now()<1000)
        .sort((a,b)=>a.until-b.until)[0]
      if(!next)break
      assert.ok(guest.resume(next))
      guest.advance()
    }
    const code=()=>pages('CodeBlockView').map(p=>p.elements.at(-1).text)
    const prompt=()=>pages('UserBubble')[0]?.elements[0]?.text
    const blocks=code(),original=prompt()
    assert.ok(blocks.length>=2&&blocks.every(Boolean)&&original)
    function verifyConversation() {
      assert.ok(original===prompt())
      assert.ok(JSON.stringify(blocks)===JSON.stringify(code()))
      assert.ok(first('ReplyActionsRow'))
    }
    tap(elements().find(e=>e.accessibility==='Copy code'))
    assert.ok(guest.clipboard===blocks[0])
    verifyConversation()
    tap(elements().find(e=>e.accessibility==='Copy response'))
    assert.ok(blocks.every(value=>guest.clipboard.includes(value)))
    verifyConversation()
    tap(first('ActivityView'))
    const steps=pages('ToolRow').length
    assert.equal(steps,3)
    const before=pages('ThinkingRow')[0].elements.length
    tap(first('ThinkingRow'))
    assert.ok(pages('ThinkingRow')[0].elements.length>before)
    const inputs=new Set()
    for(let index=0;index<steps;index++) {
      tap(pages('ToolRow')[index].elements.find(e=>e.kind==='button'))
      assert.equal(guest.sheets.length,1)
      for(const label of ['input','output']) {
        const els=pages('ToolDetailSheet')[0].elements
        const i=els.findIndex(e=>e.accessibility?.toLowerCase()==='copy '+label)
        assert.ok(i>=0&&els[i+1].text)
        tap(els[i])
        assert.ok(guest.clipboard===els[i+1].text)
        if(label==='input')inputs.add(guest.clipboard)
      }
      if(index===1)tap(first('SheetDoneButton'))
      else guest.back()
      assert.equal(guest.sheets.length,0)
      assert.equal(pages('ToolRow').length,steps)
      verifyConversation()
    }
    assert.equal(inputs.size,steps)
    assert.equal(guest.clipboardChanges,2+steps*2)
    tap(first('ActivityView'))
    assert.equal(pages('ToolRow').length,0)
    verifyConversation()
    // The bubble's explicit context menu and selectable code both offer
    // Copy. One calls guest code and the other uses the system text menu.
    const copyItem=element=>element.menu?.find(e=>e.children?.some(c=>c.text==='Copy'))
    tap(copyItem(pages('UserBubble')[0].elements[0]))
    assert.ok(guest.clipboard===original)
    const source=pages('CodeBlockView')[0].elements.at(-1)
    assert.ok(source.selectable)
    tap(copyItem(source))
    assert.ok(guest.clipboard===blocks[0])
    const share=()=>{
      tap(pages('ChatScreen')[0].elements.find(e=>e.children?.some(c=>c.system==='ellipsis')))
      const link=guest.menu?.elements.find(e=>guest.actions.get(e.action)?.share!==undefined)
      assert.ok(link)
      const value=guest.actions.get(link.action).share
      assert.ok(value)
      tap(link)
      assert.equal(guest.alert?.kind,'dialog')
      assert.ok(!JSON.stringify(guest.alert).includes(value))
      return value
    }
    const beforeShare=guest.clipboardChanges
    share()
    guest.back()
    assert.equal(guest.clipboardChanges,beforeShare)
    share()
    tap(guest.alert.elements.find(e=>e.role==='cancel'))
    assert.equal(guest.clipboardChanges,beforeShare)
    const link=share()
    tap(guest.alert.elements.find(e=>e.text==='Copy'))
    assert.ok(guest.clipboard===link)
    assert.equal(guest.clipboardChanges,beforeShare+1)
    assert.ok(!JSON.stringify(guest.events).includes(link))
    verifyConversation()
    guest.back()
    assert.ok(elements().some(e=>e.kind==='link')&&!pages('ChatTranscript').length)
    assert.equal(network,0)
    assert.equal(await digest(binary),app.hashes.program)
  })
