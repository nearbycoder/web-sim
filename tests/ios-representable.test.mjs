import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { encode } from 'fast-png'
import { renderPNG } from '../runtime/ios/graphics.mjs'
import { imageFromData } from '../runtime/ios/image-codecs.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
const ret=0xd65f03c0
const ldr=(rt,rn,offset=0)=>0xf9400000|(offset/8)<<10|rn<<5|rt
const str=(rt,rn,offset=0)=>0xf9000000|(offset/8)<<10|rn<<5|rt
const increment=offset=>[ldr(10,9,offset),0x9100054a,str(10,9,offset)] // add x10,x10,#1
const fixture=(t,assemble=()=>{})=>{
  const image=arm64Fixture(put=>{put(0x200,ret);assemble(put)})
  const g=new Views(uc,image,{oil})
  t.after(()=>g.close())
  return g
}
const message=(g,receiver,selector,...args)=>
  g.call(g.symbol('_objc_msgSend'),[receiver,g.cstring(selector),...args])
const send=(...args)=>Number(message(...args)[0])
const editor=(g,value='')=>{
  const obj=send(g,g.object('UITextView'),'init')
  send(g,obj,'setText:',g.object('NSString',value))
  return obj
}

// One class_t, tagged class_ro_t and a class-list entry in the Mach-O page.
function objcFixture(t,{size=410,start=8,ro=0x800,cls=0x700,extra=()=>{}}={}) {
  const g=fixture(t,put=>{
    put(0x600,cls,1)
    if(cls+40<=4096)put(cls+32,ro|3,1)
    if(ro+72<=4096) {
      put(ro,0,start,size)
      put(ro+24,0x850,1)
    }
    put(0x850,0x74736554,0)
    extra(put)
  })
  g.image.sections.set('__objc_classlist',{addr:g.image.base+0x600,size:8})
  return {g,cls:g.image.base+cls}
}

// Emit an ordinary Objective-C method list. No delegate lookups or guest
// dispatch paths are replaced by JavaScript in the editing tests.
function methods(put,handlers) {
  put(0x820,0x900,1)
  put(0x900,24,handlers.length)
  handlers.forEach(([name,code],i)=>{
    const selector=0xa00+64*i,imp=0x380+48*i
    const data=Buffer.alloc(64)
    assert.ok(Buffer.byteLength(name)<data.length && code.length<=12)
    data.write(name)
    put(selector,...Array.from({length:16},(_,k)=>data.readUInt32LE(k*4)))
    put(0x908+24*i,selector,1,0,0,imp,1)
    put(imp,...code)
  })
}

test('Objective-C allocations reserve declared ivars without writing a synthetic retain into the first one',t=>{
  const {g,cls}=objcFixture(t)
  const first=g.object('Test',undefined,cls)
  const second=Number(g.call(g.symbol('_objc_allocWithZone'),[cls,0])[0])
  for(const obj of [first,second]) {
    assert.ok(g.allocations.get(obj)>=410)
    assert.equal(g.ptr(obj),cls)
    assert.equal(g.word(obj+8),0n)
    g.put8(obj+409,0xa7)
    assert.equal(g.byte(obj+409),0xa7)
  }
  assert.ok(second>=first+410)
  const ordinary=g.object('NSString','host')
  assert.equal(g.word(ordinary+8),3n)
})

test('framework classes discovered after startup carry Swift reference metadata on both lookup paths', t=>{
  const g=fixture(t)
  const witness=g.symbol('_$sBoWV')
  // Neither name is imported by this Mach-O. An Objective-C value may be
  // bridged to Any even when its class was absent from the initial image.
  for(const [name,cls] of [
    ['NSTextAttachment',g.ptr(g.object('NSTextAttachment'))],
    ['NSAttributedString',Number(g.call(g.symbol('_objc_getClass'),[g.cstring('NSAttributedString')])[0])],
  ]) {
    assert.equal(cls,g.symbol('_OBJC_CLASS_$_'+name))
    assert.equal(g.ptr(cls-8),witness)
    assert.equal(g.vwt.get(witness),8)
    assert.equal(g.ptr(witness+64),8)
    assert.equal(g.ptr(witness+72),8)
    assert.equal(g.typesByAddress.get(cls)?.size,8)
    assert.equal(g.typesByAddress.get(cls)?.name,name)
    const source=g.alloc(8),target=g.alloc(16),ref=g.object(name)
    g.put(source,ref)
    g.put(target,0,1234)
    g.call(g.ptr(witness+16),[target,source,cls])
    assert.equal(g.ptr(target),ref)
    assert.equal(g.ptr(target+8),1234)
  }
})

test('bad class or class_ro_t metadata cannot authorize a guest allocation',t=>{
  for(const [config,error] of [
    [{cls:0xff0},/class address/],[{cls:0x701},/class address/],
    [{ro:0xff8},/class_ro_t address/],[{ro:0x3000},/class_ro_t address/],
    [{size:7,start:0},/instance size/],[{size:256,start:264},/instance size/],
    [{size:1048577},/instance size/],
  ]) {
    const {g,cls}=objcFixture(t,config)
    const count=g.objects.size
    assert.throws(()=>g.object('Invalid',undefined,cls),error)
    assert.throws(()=>g.foundation.run('register_view',cls,g.image.base,g.image.image.length),error)
    assert.equal(g.hostedClasses.size,0)
    assert.equal(g.objects.size,count)
  }
})

test('UITextView uses its supplied TextKit graph and copies assigned attributed text',t=>{
  const g=fixture(t)
  const storage=send(g,g.object('NSTextStorage'),'init')
  const manager=g.object('NSLayoutManager'),container=g.object('NSTextContainer')
  send(g,storage,'addLayoutManager:',manager)
  send(g,manager,'addTextContainer:',container)
  const view=send(g,g.object('UITextView'),'initWithFrame:textContainer:',container)
  assert.equal(send(g,view,'textContainer'),container)
  assert.equal(send(g,view,'layoutManager'),manager)
  assert.equal(send(g,view,'textStorage'),storage)
  assert.equal(send(g,manager,'textStorage'),storage)
  assert.equal(send(g,container,'layoutManager'),manager)
  const string=g.object('NSString','A🌐Z')
  assert.equal(send(g,string,'characterAtIndex:',1),'🌐'.charCodeAt(0))
  assert.equal(send(g,string,'characterAtIndex:',2),'🌐'.charCodeAt(1))
  assert.throws(()=>send(g,string,'characterAtIndex:',4),/Invalid NSString character index/)
  const source=send(g,g.object('NSMutableAttributedString'),'initWithString:',string)
  send(g,view,'setAttributedText:',source)
  send(g,source,'deleteCharactersInRange:',1,2)
  assert.equal(g.property(send(g,view,'text')),'A🌐Z')
  assert.equal(send(g,storage,'length'),4)
  send(g,view,'setSelectedRange:',1,2)
  assert.deepEqual(message(g,view,'selectedRange').slice(0,2),[1n,2n])
  send(g,view,'setText:',g.object('NSString','Changed'))
  assert.equal(g.property(storage).text,'Changed')
  assert.equal(g.property(send(g,view,'attributedText')).text,'Changed')
  const actual=g.alloc(16)
  send(g,manager,'invalidateGlyphsForCharacterRange:changeInLength:actualCharacterRange:',1,3,-1,actual)
  assert.equal(g.word(actual),1n)
  assert.equal(g.word(actual+8),3n)
  assert.deepEqual(g.objects.get(manager).invalidGlyphs,{start:1,length:3,delta:-1})
  assert.equal(g.objects.get(view).needsDisplay,true)
})

function lifecycle(t,handlers=[],makeView=g=>editor(g,'Original')) {
  const {g,cls}=objcFixture(t,{extra:put=>{
    // The real ARM64 thunks share counters via their value-type coordinator.
    put(0x240,ldr(9,20,8),...increment(0),str(9,8),ret)
    put(0x280,ldr(9,0),ldr(9,9),...increment(8),ldr(0,20),ret)
    put(0x2c0,ldr(9,1),ldr(9,9),...increment(16),str(0,9,32),ret)
    put(0x300,ldr(9,1),...increment(24),str(0,9,40),ret)
    put(0x340,str(0,20),str(20,20,8),ret) // UIAction handler receives x0 and the Swift capture in x20
    if(handlers.length)methods(put,handlers)
  }})
  const base=g.image.base,table=base+0x500,desc=base+0x510
  const meta=g.frameworkType('GuestEditor',0,16)
  const fields=g.typesByAddress.get(meta)
  fields.desc=desc
  g.conformances.set(desc,new Map([
    ['_$s7SwiftUI4ViewMp',base+0x580],['_$s7SwiftUI19UIViewRepresentableMp',table],
  ]))
  const requirements=new Map([
    ['_$s11Coordinator7SwiftUI19UIViewRepresentablePTl',g.cstring('Si')+1],
    ['_$s7SwiftUI19UIViewRepresentableP15makeCoordinator0F0QzyFTq',base+0x240],
    ['_$s7SwiftUI19UIViewRepresentableP04makeC07context0C4TypeQzAA0cD7ContextVyxG_tFTq',base+0x280],
    ['_$s7SwiftUI19UIViewRepresentableP06updateC0_7contexty0C4TypeQz_AA0cD7ContextVyxGtFTq',base+0x2c0],
    ['_$s7SwiftUI19UIViewRepresentableP09dismantleC0_11coordinatory0C4TypeQz_11CoordinatorQztFZTq',base+0x300],
  ])
  g.tables.set(table,{meta,addr:base+0x540,requirements})
  const counters=g.alloc(48),textView=makeView(g,cls)
  const source=g.alloc(16)
  g.put(source,textView,counters)
  const rootMeta=g.frameworkType('EmptyParent',0,8)
  g.views.push({meta:rootMeta,type:g.typeAt(rootMeta),body:base+0x200,value:g.alloc(8)})
  g.render()
  g.advance() // Drain any layout work queued while constructing the UIKit content.
  assert.equal(g.captureView(meta,source),true)
  g.put(source,0,0)
  const totals=()=>Array.from({length:4},(_,i)=>Number(g.word(counters+8*i)))
  return {g,cls,counters,textView,totals,requirements}
}

test('ARM64 representable thunks make once, update in place and dismantle the same coordinator and view',t=>{
  const {g,textView,counters,totals}=lifecycle(t)
  g.render(1)
  assert.deepEqual(totals(),[1,1,1,0])
  assert.equal(g.ptr(counters+32),textView)
  const field=()=>g.tree[1].elements[0]
  assert.deepEqual(field(),{kind:'field',value:'Original',multiline:true,text:'',action:1})
  const context=g.views[1].uiView.context
  const out=g.alloc(8)
  g.call(g.symbol('_$s7SwiftUI26UIViewRepresentableContextV11coordinator11CoordinatorQzvg'),{20:context,8:out})
  assert.equal(g.ptr(out),counters)
  for(const value of ['Edited 📝','Edited 🌐','Edited 🌐\nsecond line','']) {
    g.input(field().action,value)
    assert.equal(field().value,value)
    assert.equal(g.property(send(g,textView,'text')),value)
    assert.equal(g.views[1].uiView.context,context)
  }
  assert.deepEqual(totals(),[1,1,5,0])
  assert.equal(g.firstResponder,textView)
  g.invalidateView(0)
  g.advance()
  assert.equal(g.tree.length,1)
  assert.equal(g.firstResponder,0)
  assert.equal(g.ptr(counters+40),textView)
  assert.deepEqual(totals(),[1,1,5,1])
  assert.throws(()=>g.input(1,'stale'),/no longer active/)
})

test('PencilKit retains the hosted view and calls its guest delegate once per accepted stroke', t=>{
  const {g,textView:canvas,totals}=lifecycle(t,[
    ['canvasViewDrawingDidChange:',[str(2,0,16),ldr(9,0,24),...increment(0),ret]],
  ],(g,cls)=>{
    const delegate=g.object('Test',undefined,cls)
    g.put(delegate+24,g.alloc(8))
    const canvas=send(g,g.object('PKCanvasView'),'init')
    send(g,canvas,'setDrawingPolicy:',1)
    send(g,canvas,'setDelegate:',delegate)
    return canvas
  })
  g.render(1)
  const delegate=send(g,canvas,'delegate')
  const count=()=>g.ptr(g.ptr(delegate+24))
  const node=()=>g.tree[1].elements[0]
  const path=[0,0,15.5,30.25]
  const action=node().action
  assert.deepEqual(node(),{kind:'canvas',action:1,strokes:[],lineWidth:3,color:'#111111',inkType:'pen',alpha:1,cap:'round',eraser:false})
  assert.equal(g.canvasStroke(action,path),true)
  path.fill(900)
  assert.equal(count(),1)
  assert.equal(g.ptr(delegate+16),canvas)
  assert.equal(node().action,action)
  const first=node().strokes
  assert.equal(g.canvasStroke(action,[15.5,24.75]),true)
  assert.equal(count(),2)
  assert.equal(first.length,1)
  assert.deepEqual(first[0].points,[0,0,15.5,30.25])
  assert.throws(()=>g.input(action,'unrelated'),/no longer active/)
  for (const points of [null,[],[1],[true,'oops'],[-1,0],[0,Infinity],[NaN,0],[0,4097],Array(4098).fill(0)]) {
    assert.equal(g.canvasStroke(action,points),false)
  }
  assert.equal(g.canvasStroke(action+1,[1,1]),false)
  assert.equal(count(),2)
  node().strokes[0].points.fill(99)
  g.collectHeap(true)
  g.invalidateView(1)
  g.advance()
  assert.deepEqual(node().strokes.map(s=>s.points),[[0,0,15.5,30.25],[15.5,24.75]])
  assert.equal(node().action,action)
  assert.equal(g.canvasStroke(action,[55,55]),true)
  assert.equal(count(),3)
  send(g,canvas,'setDrawingEnabled:',0)
  assert.equal(g.canvasStroke(action,[50,50]),false)
  send(g,canvas,'setDrawingEnabled:',1)
  send(g,canvas,'setDrawingPolicy:',2)
  assert.equal(g.canvasStroke(action,[50,50]),false)
  g.invalidateView(1)
  g.advance()
  assert.equal(node().disabled,true)
  assert.equal(node().action,undefined)
  assert.equal(count(),3)
  g.invalidateView(0)
  g.advance()
  assert.equal(g.canvasStroke(action,[1,2]),false)
  assert.equal(totals()[3],1)
})

test('a guest PencilKit delegate can restore the previous drawing during its callback', t=>{
  const {g,textView:canvas}=lifecycle(t,[
    // Load setDrawing:, move the canvas from x2 to x0, and tail call
    // objc_msgSend with the drawing saved by the delegate in x2.
    ['canvasViewDrawingDidChange:',[ldr(1,0,16),ldr(9,0,32),0xaa0203ea,ldr(2,0,24),0xaa0a03e0,0xd61f0120]],
  ],(g,cls)=>{
    const canvas=send(g,g.object('PKCanvasView'),'init')
    const delegate=g.object('Test',undefined,cls)
    g.put(delegate+16,g.cstring('setDrawing:'),send(g,canvas,'drawing'),g.symbol('_objc_msgSend'))
    send(g,canvas,'setDelegate:',delegate)
    return canvas
  })
  g.render(1)
  const initial=send(g,canvas,'drawing')
  const node=g.tree[1].elements[0]
  assert.equal(g.canvasStroke(node.action,[8,10,12,11]),true)
  assert.equal(send(g,canvas,'drawing'),initial)
  assert.deepEqual(node.strokes,[])
})

test('a read-only text view exposes its contents without an editing action',t=>{
  const {g,textView}=lifecycle(t)
  send(g,textView,'setEditable:',0)
  g.render(1)
  const [node]=g.tree[1].elements
  assert.equal(node.disabled,true)
  assert.equal(node.value,'Original')
  assert.equal(node.action,undefined)
  assert.equal(g.actions.size,0)
})

test('every removed sibling with the same representable type receives its own dismantle callback',t=>{
  const {g,counters,textView,totals}=lifecycle(t)
  const other=editor(g,'Sibling'),second=g.alloc(48),source=g.alloc(16)
  g.put(source,other,second)
  assert.equal(g.captureView(g.views[1].meta,source),true)
  g.render(1)
  assert.equal(g.tree[1].elements[0].value,'Original')
  assert.equal(g.tree[2].elements[0].value,'Sibling')
  g.input(g.tree[2].elements[0].action,'Updated')
  assert.equal(g.firstResponder,other)
  assert.equal(g.word(second+24),0n)
  assert.equal(g.word(counters+24),0n)
  g.invalidateView(0)
  g.advance()
  assert.equal(g.tree.length,1)
  assert.equal(g.firstResponder,0)
  assert.deepEqual(totals(),[1,1,1,1])
  assert.equal(g.ptr(counters+40),textView)
  assert.equal(g.word(second+24),1n)
  assert.equal(g.ptr(second+40),other)
})

test('represented labels and buttons dispatch the ARM64 target with its sender and redraw the changed label',t=>{
  let receiver,label,button
  const {g,totals}=lifecycle(t,[
    ['apply:',[
      str(2,0,8),str(1,0,16),ldr(16,0,24),ldr(1,0,32),ldr(2,0,40),ldr(0,0,48),
      0xd61f0200, // tail-call objc_msgSend(label, @selector(setText:), replacement)
    ]],
  ],(g,cls)=>{
    const stack=send(g,g.object('UIStackView'),'init')
    label=send(g,g.object('UILabel'),'init')
    button=send(g,g.object('UIButton'),'init')
    receiver=g.object('Test',undefined,cls)
    g.put(receiver+24,g.symbol('_objc_msgSend'),g.cstring('setText:'),g.object('NSString','Applied'),label)
    send(g,label,'setText:',g.object('NSString','Pending'))
    send(g,label,'setAccessibilityIdentifier:',g.object('NSString','status'))
    send(g,button,'setTitle:forState:',g.object('NSString','Apply'),0)
    send(g,button,'setAccessibilityLabel:',g.object('NSString','Apply change'))
    send(g,button,'addTarget:action:forControlEvents:',receiver,g.cstring('apply:'),1<<6)
    send(g,button,'addTarget:action:forControlEvents:',receiver,g.cstring('ignored:'),1<<12)
    send(g,stack,'addArrangedSubview:',label)
    send(g,stack,'addArrangedSubview:',button)
    return stack
  })
  g.render(1)
  const nodes=()=>g.tree[1].elements
  assert.deepEqual(nodes().map(n=>[n.kind,n.text]),[['text','Pending'],['button','Apply']])
  assert.equal(nodes()[0].identifier,'status')
  assert.equal(nodes()[1].accessibility,'Apply change')
  const action=nodes()[1].action
  g.activate(action)
  assert.equal(g.ptr(receiver+8),button)
  assert.equal(g.string(g.ptr(receiver+16)),'apply:')
  assert.equal(g.property(send(g,label,'text')),'Applied')
  assert.equal(nodes()[0].text,'Applied')
  assert.deepEqual(totals(),[1,1,2,0])
  send(g,button,'setEnabled:',0)
  assert.throws(()=>g.activate(action),/no longer active/)
  g.invalidateView(1)
  g.advance()
  assert.equal(nodes()[1].disabled,true)
  assert.equal(nodes()[1].action,undefined)
})

test('standalone represented UIButton and UILabel preserve guest values and the UIAction capture',t=>{
  const host=lifecycle(t,[],g=>{
    const label=send(g,g.object('UILabel'),'init')
    const value=send(g,g.object('NSAttributedString'),'initWithString:',g.object('NSString','A 🌐'))
    send(g,label,'setAttributedText:',value)
    return label
  })
  host.g.render(1)
  assert.deepEqual(host.g.tree[1].elements,[{kind:'text',text:'A 🌐'}])
  let context,action
  const {g}=lifecycle(t,[],g=>{
    context=g.alloc(16)
    action=g.object('UIAction',{title:'Next',handler:g.image.base+0x340,context})
    const button=g.object('UIButton')
    g.objects.get(button).primaryAction=action
    return button
  })
  g.render(1)
  const [control]=g.tree[1].elements
  assert.equal(control.kind,'button')
  assert.equal(control.text,'Next')
  g.activate(control.action)
  assert.equal(g.ptr(context),action)
  assert.equal(g.ptr(context+8),context)
})

test('wrapped text views honor ancestor interaction flags and end editing on removal',t=>{
  let wrapper,first,second,delegate
  const {g}=lifecycle(t,[
    ['textViewDidEndEditing:',[str(2,0,8),ret]],
  ],(g,cls)=>{
    const stack=g.object('UIStackView')
    wrapper=g.object('UIView')
    first=editor(g,'One')
    second=editor(g,'Two')
    delegate=g.object('Test',undefined,cls)
    send(g,first,'setDelegate:',delegate)
    send(g,second,'setDelegate:',delegate)
    send(g,wrapper,'addSubview:',first)
    send(g,stack,'addArrangedSubview:',wrapper)
    send(g,stack,'addArrangedSubview:',second)
    return stack
  })
  g.render(1)
  const nodes=()=>g.tree[1].elements
  assert.deepEqual(nodes().map(n=>n.value),['One','Two'])
  send(g,wrapper,'setUserInteractionEnabled:',0)
  g.input(nodes()[0].action,'Ignored')
  assert.equal(g.property(send(g,first,'text')),'One')
  g.invalidateView(1)
  g.advance()
  assert.equal(nodes()[0].disabled,true)
  assert.equal(nodes()[0].action,undefined)
  assert.ok(nodes()[1].action)
  send(g,wrapper,'setUserInteractionEnabled:',1)
  g.invalidateView(1)
  g.advance()
  g.input(nodes()[0].action,'Accepted')
  assert.equal(g.firstResponder,first)
  assert.deepEqual(nodes().map(n=>n.value),['Accepted','Two'])
  send(g,wrapper,'setHidden:',1)
  g.invalidateView(1)
  g.advance()
  assert.deepEqual(nodes().map(n=>n.value),['Two'])
  assert.equal(g.firstResponder,0)
  assert.equal(g.ptr(delegate+8),first)
  g.input(nodes()[0].action,'Next')
  assert.equal(g.firstResponder,second)
  g.invalidateView(0)
  g.advance()
  assert.equal(g.firstResponder,0)
  assert.equal(g.ptr(delegate+8),second)
})

test('a menu-only represented button validates its sender and dispatches the selected UIAction',t=>{
  let button,context,action
  const {g}=lifecycle(t,[],g=>{
    button=g.object('UIButton')
    context=g.alloc(16)
    action=g.object('UIAction',{title:'Remove',handler:g.image.base+0x340,context,state:1,attributes:4})
    send(g,button,'setTitle:forState:',g.object('NSString','More'),0)
    send(g,button,'setMenu:',g.object('UIMenu',{children:[action]}))
    return button
  })
  g.render(1)
  const [root]=g.tree[1].elements
  assert.equal(root.disabled,undefined)
  assert.equal(root.action,undefined)
  const [item]=root.menu
  assert.equal(item.role,'destructive')
  assert.equal(item.selected,true)
  send(g,button,'setEnabled:',0)
  assert.throws(()=>g.activate(item.action),/no longer active/)
  assert.equal(g.ptr(context),0)
  send(g,button,'setEnabled:',1)
  g.activate(item.action)
  assert.equal(g.ptr(context),action)
})

test('a text accessory rejects mismatched fields and invalid UTF-16 selections before calling its guest handler',t=>{
  const {g,textView}=lifecycle(t)
  const context=g.alloc(16)
  const add=attributes=>g.object('UIAction',{title:'Action',attributes,handler:g.image.base+0x340,context})
  const hidden=add(2),disabled=add(1),primary=add(0)
  const button=g.object('UIButton')
  g.objects.get(button).primaryAction=primary
  send(g,button,'setMenu:',g.object('UIMenu',{children:[hidden,disabled]}))
  send(g,textView,'setInputAccessoryView:',button)
  send(g,textView,'setText:',g.object('NSString','A🤔Z'))
  g.render(1)
  const [field]=g.tree[1].elements
  const [item]=field.inputAccessoryView
  assert.deepEqual(item.menu,[{kind:'button',text:'Action',disabled:true}])
  const tap=(id,location,length)=>g.activate(item.action,{id,selectedRange:{location,length}})
  assert.equal(g.selectText(field.action,{location:3,length:1}),true)
  assert.equal(g.selectText(item.action,{location:0,length:1}),false)
  assert.equal(g.selectText(field.action+5000,{location:0,length:1}),false)
  assert.deepEqual(message(g,textView,'selectedRange').slice(0,2),[3n,1n])
  assert.throws(()=>tap(field.action+1,0,0),/no longer active/)
  assert.throws(()=>g.activate(field.action,{id:field.action}),/no longer active/)
  for (const [start,length] of [[-1,0],[1,-1],[1.2,1],[1,1],[2,0],[3,2]]) {
    assert.equal(g.selectText(field.action,{location:start,length}),false)
    assert.throws(()=>tap(field.action,start,length),/Invalid input accessory selection/)
    assert.equal(g.ptr(context),0)
  }
  tap(field.action,1,2)
  assert.equal(g.ptr(context),primary)
  assert.equal(g.ptr(context+8),context)
  assert.deepEqual(g.tree[1].elements[0].selectedRange,{location:1,length:2})
})

test('UITextView delegates can veto edits and receive whole UTF-16 replacements and signed storage deltas',t=>{
  const {g,textView,cls}=lifecycle(t,[
    ['textView:shouldChangeTextInRange:replacementText:',[
      str(2,0,8),str(3,0,16),str(4,0,24),str(5,0,32),ldr(0,0,40),ret,
    ]],
    ['textStorage:willProcessEditing:range:changeInLength:',[
      str(2,0,48),str(3,0,56),str(4,0,64),str(5,0,72),str(6,0,80),ret,
    ]],
    ['textStorage:didProcessEditing:range:changeInLength:',[str(6,0,88),ret]],
    ['textViewDidChange:',[str(2,0,96),ret]],
    ['textViewDidChangeSelection:',[str(2,0,104),ret]],
    ['textViewDidEndEditing:',[str(2,0,112),ret]],
  ])
  const delegate=g.object('Test',undefined,cls)
  const storage=send(g,textView,'textStorage')
  send(g,textView,'setText:',g.object('NSString','A🤐Z'))
  send(g,textView,'setDelegate:',delegate)
  send(g,storage,'setDelegate:',delegate)
  g.render(1)
  const field=()=>g.tree[1].elements[0]
  const change=value=>g.input(field().action,value)
  change('A🤔Z')
  assert.equal(g.ptr(delegate+8),textView)
  assert.equal(g.word(delegate+16),1n)
  assert.equal(g.word(delegate+24),2n)
  assert.equal(g.property(g.ptr(delegate+32)),'🤔')
  assert.equal(g.word(delegate+48),0n)
  assert.equal(g.word(delegate+96),0n)
  assert.equal(field().value,'A🤐Z')
  assert.equal(g.property(storage).text,'A🤐Z')
  g.put(delegate+40,1)
  change('A🤔Z')
  assert.equal(g.property(storage).text,'A🤔Z')
  assert.equal(g.ptr(delegate+48),storage)
  assert.deepEqual([56,64,72,80].map(n=>g.word(delegate+n)),[2n,1n,2n,0n])
  assert.equal(g.ptr(delegate+96),textView)
  assert.equal(g.ptr(delegate+104),textView)
  assert.deepEqual(message(g,textView,'selectedRange').slice(0,2),[3n,0n])
  change('AZ')
  assert.equal(field().value,'AZ')
  assert.equal(g.property(g.ptr(delegate+32)),'')
  assert.deepEqual([64,72,80,88].map(n=>BigInt.asIntN(64,g.word(delegate+n))),[1n,0n,-2n,-2n])
  assert.deepEqual(message(g,textView,'selectedRange').slice(0,2),[1n,0n])
  g.invalidateView(0)
  g.advance()
  assert.equal(g.ptr(delegate+112),textView)
})

test('the guest can veto first-responder transitions while removal still ends editing',t=>{
  const {g,cls,textView}=lifecycle(t,[
    ['textViewShouldBeginEditing:',[ldr(0,0,8),ret]],
    ['textViewDidBeginEditing:',[str(2,0,16),ret]],
    ['textViewShouldEndEditing:',[ldr(0,0,24),ret]],
    ['textViewDidEndEditing:',[str(2,0,32),ret]],
  ])
  const delegate=g.object('Test',undefined,cls),second=editor(g,'Other')
  send(g,textView,'setDelegate:',delegate)
  g.render(1)
  const change=value=>g.input(g.tree[1].elements[0].action,value)
  change('Rejected')
  assert.equal(g.ptr(delegate+16),0)
  assert.equal(g.property(send(g,textView,'text')),'Original')
  g.put(delegate+8,1)
  change('Accepted')
  assert.equal(g.ptr(delegate+16),textView)
  assert.equal(g.firstResponder,textView)
  assert.equal(send(g,textView,'resignFirstResponder'),0)
  assert.equal(send(g,second,'becomeFirstResponder'),0)
  assert.equal(g.firstResponder,textView)
  assert.equal(g.ptr(delegate+32),0)
  g.put(delegate+24,1)
  assert.equal(send(g,second,'becomeFirstResponder'),1)
  assert.equal(g.firstResponder,second)
  assert.equal(g.ptr(delegate+32),textView)
  g.put(delegate+24,0,0)
  assert.equal(send(g,textView,'becomeFirstResponder'),1)
  g.invalidateView(0)
  g.advance()
  assert.equal(g.firstResponder,0)
  assert.equal(g.ptr(delegate+32),textView)
})

test('NSTextStorage clips attributed runs, enumerates in reverse and respects a guest block stop',t=>{
  const g=fixture(t,put=>{
    // Capture the last callback, increment the count and copy the block's
    // requested stop flag into the out parameter at x4.
    put(0x280,str(2,0,24),str(3,0,32),str(1,0,40),ldr(9,0,48),0x39000089,
      ldr(10,0,56),0x9100054a,str(10,0,56),ret)
  })
  const storage=send(g,g.object('NSTextStorage'),'initWithString:',g.object('NSString','abcdefghi'))
  const attr=g.object('NSString','custom'),value=g.object('NSString','blue')
  send(g,storage,'addAttribute:value:range:',attr,value,2,4)
  const block=g.alloc(64)
  g.put(block+16,g.image.base+0x280)
  const recorded=()=>[24,32,56].map(offset=>g.word(block+offset))
  send(g,storage,'enumerateAttribute:inRange:options:usingBlock:',attr,1,7,0,block)
  assert.deepEqual(recorded(),[6n,2n,3n])
  assert.equal(g.ptr(block+40),0)
  g.put(block+48,1,0)
  send(g,storage,'enumerateAttribute:inRange:options:usingBlock:',attr,1,4,2,block)
  assert.deepEqual(recorded(),[2n,3n,1n])
  assert.equal(g.ptr(block+40),value)
  g.put(block+48,0,0)
  send(g,storage,'enumerateAttributesInRange:options:usingBlock:',3,5,2,block)
  assert.deepEqual(recorded(),[3n,3n,2n])
  assert.deepEqual(g.property(g.ptr(block+40)),{custom:'blue'})
  assert.throws(()=>send(g,storage,'enumerateAttributesInRange:options:usingBlock:',1,9,0,block),
    /Invalid attributed text enumeration/)
})

test('UITextInput positions and replacements are scoped to their own text document',t=>{
  const g=fixture(t)
  const view=editor(g,'A🌐Z'),other=editor(g,'Other')
  const begin=send(g,view,'beginningOfDocument')
  const end=send(g,view,'endOfDocument')
  const move=(p,delta)=>send(g,view,'positionFromPosition:offset:',p,delta)
  assert.equal(move(begin,-1),0)
  assert.equal(move(end,1),0)
  const span=send(g,view,'textRangeFromPosition:toPosition:',move(begin,1),move(end,-1))
  assert.equal(send(g,span,'isEmpty'),0)
  assert.equal(g.property(send(g,view,'textInRange:',span)),'🌐')
  assert.equal(BigInt.asIntN(64,message(g,view,'offsetFromPosition:toPosition:',end,begin)[0]),-4n)
  send(g,view,'setSelectedTextRange:',span)
  assert.deepEqual(message(g,view,'selectedRange').slice(0,2),[1n,2n])
  assert.throws(()=>send(g,other,'positionFromPosition:offset:',begin,1),/Invalid text position/)
  assert.throws(()=>send(g,other,'replaceRange:withText:',span,g.object('NSString','bad')),/Invalid text range/)
  send(g,view,'replaceRange:withText:',span,g.object('NSString','middle'))
  assert.equal(g.property(send(g,view,'text')),'AmiddleZ')
  assert.equal(g.property(send(g,other,'text')),'Other')
  const caret=send(g,view,'selectedTextRange')
  assert.equal(send(g,caret,'isEmpty'),1)
  for(const key of ['start','end']) {
    assert.equal(send(g,view,'offsetFromPosition:toPosition:',begin,send(g,caret,key)),7)
  }
})

test('Swift UTF16View uses the value-type index register, scalar boundaries and signed distances',t=>{
  const g=fixture(t)
  const index=g.symbol('_$sSS9UTF16ViewV5index_8offsetBySS5IndexVAF_SitF')
  const distance=g.symbol('_$sSS9UTF16ViewV8distance4from2toSiSS5IndexV_AGtF')
  const same=g.symbol('_$sSS5IndexV12samePosition2inABSgSS9UTF16ViewV_tF')
  const at=(pair,start,offset)=>g.call(index,[start,offset,...pair])[0]
  const position=(pair,key)=>g.call(same,{0:pair[0],1:pair[1],2:key,20:0x12345678}).slice(0,2)
  // Values from native Swift 6.4.4. The low surrogate shares the emoji's
  // UTF-8 byte position and carries a single transcoded unit in bit 14.
  const sample=g.pair('A🤔e\u0301界Z')
  const expected=[0xf,0x10005,0x14004,0x50005,0x60005,0x80005,0xb0005,0xc0005]
  for(const [i,key] of expected.entries()){
    assert.equal(at(sample,15,i),BigInt(key))
    assert.deepEqual(position(sample,key),[BigInt(key),0n])
  }
  for(const key of [0x20004,0x30004,0x40004,0x70004,0x90004,0xd0004]){
    assert.equal(position(sample,key)[1],1n)
  }
  for(const text of ['abc','a'.repeat(63)+'🤔'+'界é'.repeat(65)+'📝']){
    const pair=g.pair(text)
    const end=at(pair,15,text.length)
    for(let unit=0;unit<=text.length;unit++){
      const key=at(pair,15,unit)
      assert.equal(at(pair,end,unit-text.length),key)
      assert.deepEqual(position(pair,key),[key,0n])
      assert.equal(BigInt.asIntN(64,g.call(distance,[key,15,...pair])[0]),BigInt(-unit))
    }
  }
})

test('Swift UTF16View.Iterator advances in UTF-8 bytes and buffers a trailing surrogate without an overrun',t=>{
  const g=fixture(t)
  const text='a🤔界\r\n'
  const next=g.symbol('_$sSS9UTF16ViewV8IteratorV4nexts6UInt16VSgyF')
  const iterator=g.alloc(40)
  g.put(iterator,...g.pair(text),0,Buffer.byteLength(text))
  g.put8(iterator+34,1)
  g.put8(iterator+35,0xab)
  const cursor=[1,5,5,8,9,10]
  for(let i=0;i<text.length;i++){
    assert.deepEqual(g.call(next,{20:iterator}).slice(0,2),[BigInt(text.charCodeAt(i)),0n])
    assert.equal(g.word(iterator+16),BigInt(cursor[i]))
    assert.equal(g.byte(iterator+34),i===1?0:1)
    assert.equal(g.byte(iterator+35),0xab)
  }
  assert.deepEqual(g.call(next,{20:iterator}).slice(0,2),[0n,1n])
})

const inlinePng=(width=192,height=64)=>renderPNG({x:0,y:0,width,height},[
  {rect:[0,0,width,height],color:[45,167,93,1]},
])

test('ImageIO snapshots only bounded local guest file URLs, including escaped paths',t=>{
  const g=fixture(t)
  const image=Buffer.from(inlinePng())
  const open=url=>Number(g.call(g.symbol('_CGImageSourceCreateWithURL'),[url,0])[0])
  const read=url=>open(g.object('NSURL',url))
  g.files.set('/guest/Documents/field notes.png',image)
  const path='file:///guest/Documents/field%20notes.png'
  const source=read(path)
  assert.ok(source)
  image.fill(0)
  g.files.delete('/guest/Documents/field notes.png')
  assert.deepEqual([...g.property(source).png],[...inlinePng()])
  const thumbnail=Number(g.call(g.symbol('_CGImageSourceCreateThumbnailAtIndex'),[
    source,0,g.object('NSDictionary',{kCGImageSourceThumbnailMaxPixelSize:48}),
  ])[0])
  assert.equal(g.property(thumbnail).width,48)
  assert.equal(g.property(thumbnail).height,16)
  assert.equal(read(path),0)
  g.files.set(path,inlinePng())
  assert.equal(open(g.object('NSString',path)),0)
  for(const url of ['https://invalid.example/image','file://host/share/img.png','/guest/Documents/field.png']){
    g.files.set(url,inlinePng())
    assert.equal(read(url),0)
  }
  for(const invalid of [null,new Uint8Array(8*1024*1024+1),new Uint8Array([1,2,3])]){
    g.files.set(path,invalid)
    assert.equal(read(path),0)
  }
})

test('Vision image requests report unavailable recognition without observations or permission changes',t=>{
  const g=fixture(t)
  const request=send(g,g.object('VNRecognizeTextRequest'),'init')
  assert.equal(send(g,request,'usesLanguageCorrection'),1)
  send(g,request,'setUsesLanguageCorrection:',0)
  send(g,request,'setRecognitionLevel:',1)
  assert.equal(send(g,request,'usesLanguageCorrection'),0)
  assert.equal(send(g,request,'recognitionLevel'),1)
  const handler=send(g,g.object('VNImageRequestHandler'),'initWithCGImage:options:',
    g.object('CGImage',imageFromData(inlinePng())),g.object('NSDictionary',{}))
  const requests=g.object('NSArray',[request]),error=g.alloc(8)
  assert.equal(send(g,handler,'performRequests:error:',requests,error),0)
  assert.deepEqual(g.property(g.ptr(error)),{domain:'NSCocoaErrorDomain',code:3328})
  assert.equal(send(g,handler,'performRequests:error:',requests,0),0)
  assert.equal(send(g,request,'results'),0)
  assert.equal(g.waiters.length,0)
})

test('NSTextAttachment survives attribute dictionary round trips and never leaks onto plain replacements',t=>{
  const g=fixture(t)
  const contents=g.object('NSData',inlinePng()),type=g.object('NSString','public.png')
  const attachment=send(g,g.object('NSTextAttachment'),'initWithData:ofType:',contents,type)
  assert.equal(send(g,attachment,'contents'),contents)
  assert.equal(send(g,attachment,'fileType'),type)
  const key=g.object('NSString','NSAttachmentAttributeName')
  const make=p=>send(g,g.symbol('_OBJC_CLASS_$_NSMutableAttributedString'),'attributedStringWithAttachment:',p)
  const attribute=(s,i)=>send(g,s,'attribute:atIndex:effectiveRange:',key,i,0)
  assert.equal(make(0),0)
  assert.equal(make(g.object('NSString','invalid')),0)
  const original=make(attachment),copy=send(g,original,'mutableCopy')
  const state=g.property(attachment)
  const apply=value=>send(g,copy,'setAttributes:range:',g.object('NSDictionary',{NSAttachmentAttributeName:value}),0,1)
  apply(state)
  assert.equal(attribute(copy,0),attachment)
  apply({...state})
  assert.notEqual(attribute(copy,0),attachment)
  apply(state)
  send(g,copy,'replaceCharactersInRange:withString:',0,1,g.object('NSString','plain'))
  assert.equal(attribute(copy,0),0)
  assert.equal(attribute(original,0),attachment)
  assert.equal(g.property(send(g,original,'string')),'\uFFFC')
  assert.equal(g.property(send(g,copy,'string')),'plain')
})

test('ARM64 text view projects bounded UTF-16 thumbnails and tracks later attachment image changes',t=>{
  const {g,textView}=lifecycle(t)
  const attachment=send(g,g.object('NSTextAttachment'),'init')
  const image=g.object('UIImage',imageFromData(inlinePng(768,256)))
  send(g,attachment,'setImage:',image)
  assert.equal(send(g,attachment,'image'),image)
  const bounds=[-2,4,108.5,36]
  bounds.forEach((v,i)=>g.double(i,v))
  send(g,attachment,'setBounds:')
  const plain=g.object('NSString','📝\uFFFC')
  const text=send(g,g.object('NSMutableAttributedString'),'initWithString:',plain)
  const rich=send(g,g.symbol('_OBJC_CLASS_$_NSAttributedString'),'attributedStringWithAttachment:',attachment)
  send(g,text,'appendAttributedString:',rich)
  send(g,text,'appendAttributedString:',rich)
  send(g,textView,'setAttributedText:',text)
  const field=()=>g.tree[1].elements[0]
  g.render(1)
  const first=field().attachments
  assert.equal(field().value,'📝\uFFFC\uFFFC\uFFFC')
  assert.deepEqual(first.map(({location,length,width,height})=>[location,length,width,height]),[
    [3,1,108.5,36],[4,1,108.5,36],
  ])
  assert.match(first[0].thumbnail,/^data:image\/png;base64,/)
  const preview=imageFromData(Buffer.from(first[0].thumbnail.split(',')[1],'base64'))
  assert.deepEqual([preview.width,preview.height],[384,128])
  const update=()=>{
    g.invalidateView(1)
    g.advance()
  }
  send(g,attachment,'setImage:',g.object('UIImage',imageFromData(inlinePng(5,7))))
  update()
  assert.notEqual(first[0].thumbnail,field().attachments[0].thumbnail)
  g.input(field().action,'📝\uFFFC before\uFFFC\uFFFC after')
  assert.deepEqual(field().attachments.map(a=>a.location),[10,11])
  g.input(field().action,'📝\uFFFC before\uFFFC after')
  assert.deepEqual(field().attachments.map(a=>a.location),[10])
  send(g,attachment,'setImage:',0)
  update()
  assert.equal(field().attachments,undefined)
})

test('attachment projection caps repeated image runs and skips unbacked replacement characters',t=>{
  const {g,textView}=lifecycle(t)
  const attachment=send(g,g.object('NSTextAttachment'),'init')
  let seed=31
  const data=Uint8Array.from({length:384*384*4},()=>{
    seed=(Math.imul(1664525,seed)+1013904223)>>>0
    return seed>>>24
  })
  const image=imageFromData(encode({width:384,height:384,channels:4,depth:8,data}))
  send(g,attachment,'setImage:',g.object('UIImage',image))
  const key=g.object('NSString','NSAttachmentAttributeName')
  const text=send(g,g.object('NSMutableAttributedString'),'initWithString:',g.object('NSString','A\uFFFC'.repeat(160)))
  send(g,text,'addAttribute:value:range:',key,attachment,0,320)
  send(g,textView,'setAttributedText:',text)
  g.render(1)
  const field=g.tree[1].elements[0]
  assert.equal(field.attachments.length,128)
  assert.ok(field.attachments.reduce((n,a)=>n+a.thumbnail.length,0)<=1048576)
  assert.equal(field.attachments.at(-1).location,255)
  assert.equal(field.value.length,320)
})

test('Swift code-unit conversion respects native slice offsets, repair policy and physical storage bounds',t=>{
  const g=fixture(t)
  const convert=g.symbol('_$sSS14_fromCodeUnits_8encoding6repairSS_Sb11repairsMadetSgx_q_mSbtSlRzs16_UnicodeEncodingR_0B4UnitQy_7ElementRtzr0_lFZ')
  const array=g.frameworkType('Array'),slice=g.frameworkType('ArraySlice')
  const utf8=g.frameworkType('UTF8'),utf16=g.frameworkType('UTF16')
  const source=g.alloc(32)
  const invoke=(encoding,collection=slice,repair=1)=>{
    const [lo,hi,changed]=g.call(convert,[source,encoding,repair,collection,encoding])
    return [hi?g.swiftString(lo,hi):undefined,changed]
  }
  function storage(text,encoding) {
    const data=Buffer.from(text,encoding)
    const owner=g.alloc(32+data.length),base=owner+32
    const count=encoding==='utf16le'?data.length/2:data.length
    g.put(owner,0,0,count,2*count)
    g.write(base,data)
    g.put(source,owner,base,0,count*2+1)
    return {base,owner,count}
  }
  const {owner,base,count}=storage('a\uFEFF📝bc','utf16le')
  assert.deepEqual(invoke(utf16,array),['a\uFEFF📝bc',0n])
  g.put(source,owner,base,1,4*2+1)
  assert.deepEqual(invoke(utf16),['\uFEFF📝',0n])
  g.put(source,owner,base-8,5,8*2+1)
  assert.deepEqual(invoke(utf16),['\uFEFF📝',0n])
  g.put(source,owner,base,3,4*2+1)
  assert.deepEqual(invoke(utf16),['\uFFFD',1n])
  assert.deepEqual(invoke(utf16,slice,0),[undefined,0n])
  g.put(source,owner,base,count,count*2+1)
  assert.deepEqual(invoke(utf16),['',0n])
  for(const [p,start,taggedEnd] of [[base,2,1],[base,0,2*count+3],[base,1,4],[base-2,0,3],[base+1,0,3]]){
    g.put(source,owner,p,start,taggedEnd)
    assert.deepEqual(invoke(utf16),[undefined,0n])
  }
  g.put(owner+16,count+1)
  assert.deepEqual(invoke(utf16,array),[undefined,0n])
  const bytes=storage('a\uFEFFé📝z','utf8')
  g.put(source,bytes.owner,bytes.base,1,2*(bytes.count-1)+1)
  assert.deepEqual(invoke(utf8),['\uFEFFé📝',0n])
  g.put(source,bytes.owner,bytes.base,4,2*5+1)
  assert.deepEqual(invoke(utf8),['\uFFFD',1n])
  assert.deepEqual(invoke(utf8,slice,0),[undefined,0n])
  const literal='\uFEFFSwift in-memory text 📝'
  const long=storage(literal,'utf8')
  assert.deepEqual(invoke(utf8,array),[literal,0n])
  assert.equal(g.string(long.base,long.count),literal.slice(1))
  storage(literal,'utf16le')
  assert.deepEqual(invoke(utf16,array),[literal,0n])
})
