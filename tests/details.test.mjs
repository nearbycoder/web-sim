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

test('a SwiftUI-hosted scroll view preserves its guest ivars, method dispatch and UIKit registrations',t=>{
  // The guest method reads the last ivar of a 384-byte instance.
  const guest=new Views(uc,arm64Fixture(put=>put(0x200,0xf940bc00,0xd65f03c0)),{oil})
  t.after(()=>guest.close())
  const {base,entry}=guest.image
  const cls=base+0x300,ro=base+0x380,methods=base+0x3c0,list=base+0x400
  guest.put(cls,0,guest.symbol('_OBJC_CLASS_$_UIScrollView'),0,0,ro)
  guest.put(ro,0,384,0,guest.cstring('GuestScrollView'),methods)
  guest.put(methods,24n|1n<<32n,guest.cstring('guestValue'),0,entry)
  guest.put(list,cls)
  guest.image.sections.set('__objc_classlist',{addr:list,size:8})
  const send=(object,selector,...args)=>
    Number(guest.call(guest.symbol('_objc_msgSend'),[object,guest.cstring(selector),...args])[0])
  const view=Number(guest.call(guest.symbol('_objc_alloc'),[cls])[0])
  const record=guest.objects.get(view)
  assert.equal(record.hosted,true)
  assert.equal(record.base,'UIScrollView')
  assert.equal(guest.ptr(view+8),0)
  guest.put(view+376,42)
  assert.equal(send(view,'guestValue'),42)
  const recognizer=send(guest.symbol('_OBJC_CLASS_$_UITapGestureRecognizer'),'alloc')
  const sel=guest.cstring('guestValue')
  send(recognizer,'initWithTarget:action:',view,sel)
  send(view,'addGestureRecognizer:',recognizer)
  assert.ok(record.gestures.has(recognizer))
  assert.equal(guest.objects.get(recognizer).target,view)
  const link=send(guest.symbol('_OBJC_CLASS_$_CADisplayLink'),'displayLinkWithTarget:selector:',view,sel)
  const loop=send(guest.symbol('_OBJC_CLASS_$_NSRunLoop'),'mainRunLoop')
  send(link,'addToRunLoop:forMode:',loop,0)
  assert.equal(guest.objects.get(link).value.runLoop,loop)
  send(link,'invalidate')
  assert.equal(guest.objects.get(link).value.target,0)
  assert.equal(guest.waiters.length,0)
})

test('an inline appear/disappear pair preserves both closure contexts across witness copies',t=>{
  const guest=new Views(uc,arm64Fixture(put=>put(0x200,0xd65f03c0,0xd65f03c0)),{oil})
  t.after(()=>guest.close())
  const meta=guest.frameworkType('ModifiedContent',0,64)
  const source=guest.alloc(64),dest=guest.alloc(64),start=guest.image.entry
  const entry=guest.typeAt(meta)
  entry.appearancePair=entry.inlineAppearances=true
  guest.put32(meta+36,32)
  guest.put(source,start,23,0,0,0,0,start+4,31)
  guest.page={elements:[]}
  const view=guest.building={}
  const calls=[]
  const original=guest.call.bind(guest)
  guest.call=(pc,regs)=>{
    if(pc===start||pc===start+4)calls.push([pc,regs[20]])
    return original(pc,regs)
  }
  const copy=guest.symbol('witness.copy')
  guest.call(copy,[dest,source,meta])
  guest.call(copy,[dest,source,meta])
  assert.deepEqual(calls,[[start,23]])
  assert.deepEqual(view.disappear,{action:start+4,context:31})
})

test('Decodable distinguishes nil from zero for a concrete scalar wrapper',t=>{
  const guest=new Views(uc,arm64Fixture(put=>put(0x200,0xd65f03c0)),{oil})
  t.after(()=>guest.close())
  const meta=guest.frameworkType('ScalarWrapper',0,8)
  Object.assign(guest.typeAt(meta),{kind:17,flags:0})
  const box=guest.alloc(8),key=guest.alloc(1),out=guest.alloc(16)
  const input={}
  guest.put(box,guest.object('KeyedDecodingContainer',{keys:['limit'],input}))
  guest.put(out,0,0x7f00)
  guest.decode=(value,type,witness,addr)=>guest.put(addr,value)
  const read=()=>guest.call(guest.symbol('_$ss22KeyedDecodingContainerV15decodeIfPresent_6forKeyqd__Sgqd__m_xtKSeRd__lF'),
    {0:meta,1:key,8:out,20:box})
  read()
  assert.equal(guest.byte(out+8),1)
  input.limit=0
  read()
  assert.equal(guest.ptr(out),0)
  assert.equal(guest.byte(out+8),0)
  assert.equal(guest.byte(out+9),127)
})

const demo=process.env.WEB_SIM_TEST_DEMO_IPA
test('offline session details load the VM, render a diff, and return to the conversation',
  {skip:!demo,timeout:90000},async t=>{
    const {app,binary,resources}=await unpackIPA(await readFile(demo))
    let network=0,matched=false,capabilities=0,previewCount=0,reported=[]
    const blocked=()=>{network++;throw Error('External access is disabled in the local demo')}
    const received=new Set(),decoder=new TextDecoder()
    const guest=new Views(uc,binary,{oil,resources,app,bundle:app.bundle,
      display:metrics(byId.get('iphone-18-pro')),request:blocked,webSocket:blocked,authenticate:blocked,openURL:blocked})
    t.after(()=>guest.close())
    const respond=guest.protocolResponse.bind(guest)
    guest.protocolResponse=(request,...args)=>{
      const reply=respond(request,...args)
      const method=new URL(guest.property(request.url)).pathname.split('/').at(-1)
      if(reply?.status!==200)return reply
      received.add(method)
      if(method==='GetAgent')reported=JSON.parse(decoder.decode(reply.body)).agent.capabilityInstanceIds
      if(method==='BatchGetCapabilities') {
        const posted=JSON.parse(decoder.decode(request.body))
        const requested=Object.values(posted).find(value=>Array.isArray(value))
        matched=reported.length>0&&JSON.stringify(reported)===JSON.stringify(requested)
        capabilities=JSON.parse(decoder.decode(reply.body)).capabilities.length
      }
      if(method==='ListTunnels')previewCount=JSON.parse(decoder.decode(reply.body)).tunnels.length
      return reply
    }
    const pages=type=>guest.tree.filter(p=>p.type===type)
    const flatten=list=>list.flatMap(e=>e.kind==='container'&&Array.isArray(e.children)?flatten(e.children):[e])
    const items=type=>flatten((type?pages(type):guest.tree).flatMap(p=>p.elements))
    const tap=control=>{assert.ok(control?.action);guest.activate(control.action)}
    const open=()=>tap(items().find(e=>e.children?.some(c=>c.system==='info.circle')))
    const tab=name=>tap(items('DetailsTabBar').find(e=>e.children?.some(c=>c.text===name)))
    guest.launch(app.bundle)
    guest.advance()
    tap(items().find(e=>e.children?.some(c=>/^try demo$/i.test(c.text))))
    const owners=new Set(pages('SessionRow').map(p=>p.owner))
    tap(items().find(e=>e.action&&owners.has(e.action)))
    for(let i=0;i<20&&!items('ReplyActionsRow').length;i++) {
      const next=guest.waiters.filter(w=>w.reason==='dispatch'&&w.until-performance.now()<1000)
        .sort((a,b)=>a.until-b.until)[0]
      if(!next)break
      assert.ok(guest.resume(next))
      guest.advance()
    }
    const prompt=()=>items('UserBubble')[0]?.text
    const original=prompt()
    assert.ok(original)
    open()
    assert.ok(items('DetailsOverview').length)
    assert.ok(['ListAgents','ListTunnels','GetSessionUsage'].every(key=>received.has(key)))
    assert.ok(matched&&capabilities>0&&previewCount>0)
    const store=guest.ptr(guest.views.find(v=>v.type.name==='SessionDetailsView').value)
    const type=guest.types.get('SessionDetailsStore')
    const fields=guest.fields(type)
    const locate=name=>store+type.layout[fields.findIndex(f=>f.name===name)]
    const uses=()=>guest.ptr(locate('uses'))
    assert.equal(uses(),1)
    assert.equal(guest.byte(locate('_workspaceKnown')),1)
    assert.equal(guest.byte(locate('_vmLookupFailed')),0)
    assert.ok(guest.ptr(locate('_vm')))
    tab('Preview')
    assert.equal(pages('PreviewRow').length,previewCount)
    tab('Changes')
    const changes=pages('ChangedFileRow')
    assert.ok(changes.length>0)
    tap(items('ChangesTab').find(e=>e.action===changes[0].owner))
    const lines=pages('DiffLineRow')
    assert.ok(lines.length>1)
    assert.ok(lines.some(line=>line.elements.some(e=>e.attributed&&e.text?.length)))
    assert.ok(new Set(lines.map(p=>p.elements.at(-1)?.text)).size>1)
    const diffAction=id=>tap(items('DiffViewer').find(e=>e.identifier===id))
    const scrollTo=(id,sequence)=>{
      diffAction(id)
      const rows=pages('DiffLineRow')
      const targets=rows.filter(p=>p.scrollTarget)
      assert.equal(targets.length,1)
      assert.deepEqual(targets[0].scrollTarget,{sequence,anchorX:.5,anchorY:0})
      return rows.indexOf(targets[0])
    }
    const first=scrollTo('diff.next',1)
    assert.ok(scrollTo('diff.next',2)>first)
    assert.equal(scrollTo('diff.previous',3),first)
    const options=()=>{
      tap(items('DiffViewer').find(e=>e.children?.some(c=>c.system==='ellipsis')))
      const menu=guest.menu.elements
      const choices=menu.find(e=>e.kind==='picker').children
      assert.ok(choices.every(e=>e.action))
      assert.equal(choices.filter(e=>e.selected).length,1)
      return {selected:choices.find(e=>e.selected).text,choose:name=>tap(choices.find(e=>e.text===name)),
        wrap:menu.find(e=>e.kind==='toggle')}
    }
    const initial=options()
    assert.equal(initial.selected,'Automatic')
    assert.equal(guest.tree[lines[0].parent].axis,3)
    tap(initial.wrap)
    assert.equal(guest.tree[pages('DiffLineRow')[0].parent].axis,2)
    const wrapped=options()
    assert.equal(wrapped.wrap.selected,!initial.wrap.selected)
    wrapped.choose('Side by side')
    const pairs=pages('DiffLineRow')
    assert.ok(pairs.length>1&&pairs.every(p=>p.elements.length===3))
    assert.ok(pairs.some((p,i)=>p.stackPair===1&&pairs[i+1]?.stackPair===2))
    assert.ok(pairs.some(p=>p.stackPair===3))
    assert.ok(scrollTo('diff.next',4)>0)
    // The guest moves Details from a sheet into a supplementary column.
    // It closes the old container one pass before creating the new one.
    const {binding,array}=guest.navigation
    const resize=(open,route=true)=>{
      const display=metrics(byId.get('iphone-duo'),open)
      Object.assign(guest.options,{display,tablet:display.pad})
      guest.begin()
      guest.refresh()
      guest.collectHeap(true)
      guest.advance()
      assert.ok(!guest.adaptivePath)
      assert.equal(guest.sheets.length,open?0:1)
      assert.equal(guest.navigation.count,route?1:0)
      if(!route)return
      assert.equal(guest.navigation.binding,binding)
      assert.equal(guest.navigation.array,array)
      assert.equal(guest.states.get(binding).view,guest.tree.findIndex(p=>p.type==='SessionDetailsView'))
      assert.equal(pages('DiffLineRow').length,pairs.length)
    }
    resize(true)
    assert.ok(scrollTo('diff.next',5)>0)
    resize(false)
    assert.ok(scrollTo('diff.previous',6)>0)
    const split=options()
    assert.equal(split.selected,'Side by side')
    assert.equal(split.wrap,undefined)
    split.choose('Unified')
    assert.equal(pages('DiffLineRow').length,lines.length)
    assert.ok(pages('DiffLineRow').every(p=>!p.stackPair))
    const unified=options()
    assert.equal(unified.selected,'Unified')
    assert.equal(unified.wrap.selected,wrapped.wrap.selected)
    unified.choose('Automatic')
    assert.equal(pages('DiffLineRow').length,lines.length)
    guest.back()
    assert.equal(pages('ChangedFileRow').length,changes.length)
    assert.equal(uses(),1)
    resize(true,false)
    resize(false,false)
    assert.equal(pages('DiffLineRow').length,0)
    tab('Terminal')
    assert.ok(items('ShellView').some(e=>e.kind==='button'))
    const mode=items('TerminalTab').find(e=>e.kind==='picker')
    tap(mode.children.find(e=>/^Agent commands$/i.test(e.text)))
    for(let i=0;i<16&&!pages('ProcessCard').length;i++) {
      const dispatch=guest.waiters.filter(w=>w.reason==='dispatch'&&w.until-performance.now()<=4500)
        .sort((a,b)=>a.until-b.until)[0]
      if(!dispatch)break
      if(guest.resume(dispatch))guest.advance()
    }
    const commands=pages('ProcessCard')
    assert.ok(commands.length>0)
    tap(items('AgentCommandsList').find(e=>e.action===commands[0].owner))
    assert.ok(items('ProcessOutputView').some(e=>e.kind==='text'&&e.text?.length))
    guest.back()
    assert.ok(items('TerminalTab').length)
    assert.equal(uses(),1)
    guest.back()
    assert.equal(uses(),0)
    assert.ok(original===prompt())
    open()
    assert.equal(uses(),1)
    guest.back()
    assert.equal(uses(),0)
    assert.ok(original===prompt())
    assert.equal(network,0)
    assert.equal(await digest(binary),app.hashes.program)
  })
