import assert from 'node:assert/strict'
import test from 'node:test'
import { inlineMarkdown } from '../runtime/ios/attributed.mjs'
import { applyView, equalBytes, splitWidths, viewCall, views } from '../runtime/ios/views-wasm.mjs'

test('Oil allocates capped split columns without losing a collapsed reader’s proposed width',()=>{
  const layout=[{width:520,maxWidth:0},{maxWidth:150.5},{},{}]
  splitWidths(layout,810.5)
  assert.deepEqual(layout.map(p=>[p.visible,p.proposed]),[[0,520],[150.5,150.5],[330,330],[330,330]])
  const narrow=[{width:300},{maxWidth:24},{}]
  splitWidths(narrow,223)
  assert.deepEqual(narrow.map(p=>p.visible),[300,0,0])
  const flexible=[{},{},{}]
  splitWidths(flexible,100)
  assert.equal(flexible.reduce((sum,p)=>sum+p.visible,0),100)
  const key='[ModifiedContent]yAAy[IDView]y[Detail]SOG[_FrameLayout]G[_EnvironmentKeyWritingModifier]ySbGG'
  assert.equal(views.split_layout(key,views.split_content(key),31),104)
  assert.deepEqual(Array.from(views.cells.subarray(0,5),Number),[32,104,88,40,88])
  assert.equal(views.split_layout(key+'[Unsupported]G',views.split_content(key),31),0)
})

test('Oil resolves exact SwiftUI overloads and preserves all register bits',()=>{
  const registers=new Map([[0,0xfffffffffffffedcn],[1,0x9123456789abcdefn],[8,256n],[20,512n],['D0',0xbfe0000000000000n]])
  const memory=new Map()
  const vm={
    reg:(key,value)=>value===undefined?registers.get(key)??0n:registers.set(key,value),
    put:(address,value)=>memory.set(address,value),
    put8:(address,value)=>memory.set(address,value),
    word:address=>memory.get(address),
  }
  const dispatch=name=>applyView(vm,'_$s7SwiftUI'+name)
  assert.ok(dispatch('13KeyEquivalentVyACSJcfC'))
  assert.equal(memory.get(256),registers.get(0))
  assert.equal(memory.get(264),registers.get(1))
  assert.ok(dispatch('14ScrollPositionV8scrollTo1yy12CoreGraphics7CGFloatV_tF'))
  assert.equal(memory.get(528),registers.get('D0'))
  assert.equal(memory.get(536),1n)
  assert.ok(dispatch('4EdgeO3SetV10horizontalAEvgZ'))
  assert.equal(registers.get(0),10n)
  assert.ok(dispatch('25ScrollIndicatorVisibilityV6hiddenACvgZ'))
  assert.equal(memory.get(256),0)
  assert.equal(dispatch('25ScrollIndicatorVisibilityV6hiddenACvgZ_extra'),false)
})

test('Oil ForEach walks a negative range, a native slice and a reversed collection in guest order',()=>{
  const registers=[200n,1000n,300n,500n,501n,502n,0n,0n,700n]
  const memory=new Map([[200,-2n],[208,2n],[992,1500n],[1572,8n]])
  const seen=[]
  const vm={
    reg:i=>registers[i],word:p=>memory.get(p)||0n,
    put:(p,v)=>memory.set(p,v),alloc:()=>3000,resultBuffer:()=>4000,
    metadata:new Map([['Si',1000]]),frameworkType:()=>1000,
    page:{elements:[]},views:[],
    call:(fn,args)=>{assert.equal(fn,1000);seen.push(BigInt.asIntN(64,memory.get(args[0])))},
    captureView:()=>true,
  }
  const build=key=>viewCall({guest:vm,type:{key}},views.for_each,key,0)
  assert.equal(build('SnySiG'),0)
  assert.deepEqual(seen,[-2n,-1n,0n,1n])
  assert.equal(memory.get(700),0xfffffffffffffffen)
  memory.set(200,7n)
  assert.equal(build('SnySiG'),1)
  memory.set(200,4096n);memory.set(208,4128n);memory.set(216,1n);memory.set(224,7n)
  memory.set(4112,4n)
  for(let i=0;i<4;i++)memory.set(4128+i*8,BigInt(11+i))
  seen.length=0
  assert.equal(build('[ArraySlice]ySiG'),0)
  assert.deepEqual(seen,[12n,13n])
  memory.set(224,11n)
  assert.equal(build('[ArraySlice]ySiG'),2)
  seen.length=0
  assert.equal(build('[ReversedCollection]ySaySiGG'),0)
  assert.deepEqual(seen,[14n,13n,12n,11n])
})

test('Oil bounded render passes reject runaway work and preserve an outer guest on nested calls',()=>{
  const ops=[]
  const vm={
    tasks:[],workQueue:[],
    reconcileTasks:()=>ops.push('tasks'),
    resumeReady:()=>ops.push('resume'),
    refresh:()=>{ops.push('refresh');vm.dirty=false},
  }
  vm.workQueue.push(()=>{
    ops.push('entry')
    assert.throws(()=>viewCall({reconcileTasks(){throw new Error('guest callback')}},views.settle),/guest callback/)
    vm.dirty=true
  })
  assert.equal(viewCall(vm,views.settle),1)
  assert.deepEqual(ops,['tasks','entry','resume','refresh'])
  vm.tasks=Array(513).fill({})
  assert.equal(viewCall(vm,views.settle),2)
  vm.tasks=[]
  vm.tasksChanged=true
  assert.equal(viewCall(vm,views.settle),0)
  const left=new Uint8Array(65537),right=left.slice()
  assert.ok(equalBytes(left,right))
  right[right.length-1]=1
  assert.equal(equalBytes(left,right),false)
})

test('Oil attributed runs preserve Unicode, literal escapes, links, code, newlines and nesting',()=>{
  const input='a **é _🌍_** [go ~~now~~](https://example.test) \x60<em>\x60\\*\n*broken\nline*'
  const {runs,text}=inlineMarkdown(input)
  assert.equal(text,'a é 🌍 go now <em>*\n*broken\nline*')
  assert.deepEqual(runs.find(r=>r.text==='🌍'),{text:'🌍',strong:true,emphasis:true})
  assert.deepEqual(runs.find(r=>r.text==='now'),{text:'now',strike:true,link:'https://example.test'})
  assert.deepEqual(runs.find(r=>r.code),{text:'<em>',code:true})
  assert.equal(inlineMarkdown('**\u00a0foo**').text,'*\u00a0foo*')
  const literal='['.repeat(66543)
  assert.equal(inlineMarkdown(literal).text,literal)
  assert.ok(!views.bytes.subarray(2097152,2097152+literal.length).some(Boolean))
})

test('Oil modal routing, picker limits and content-type conformance are independent of guest names',()=>{
  assert.equal(views.back_target(true,true,false,true,true,true,true),1)
  assert.equal(views.back_target(false,true,false,true,true,true,true),2)
  assert.equal(views.back_target(false,false,false,true,true,true,true),4)
  const target=(id,start=0,end=0,hidden=false)=>views.control_target(false,false,false,false,true,20,id,start,end,hidden)
  const first=views.menu_origin(0)
  assert.equal(target(19),0)
  assert.equal(target(21),1)
  assert.equal(target(21,0,0,true),0)
  assert.equal(target(21,first,first+1),0)
  assert.equal(target(first+1,first,first+1),1)
  assert.equal(target(first+1,first+1,first+2),0)
  assert.equal(target(first+1),0)
  assert.equal(views.alert_default(false,true,false,false),'OK')
  assert.equal(views.alert_default(true,false,true,false),'Cancel')
  assert.equal(views.alert_default(true,false,true,true),'')
  assert.equal(views.file_type('markdown',2),'md')
  assert.equal(views.file_type('jpeg',1),'image/jpeg')
  assert.equal(views.conforms('public.jpeg','image/jpeg','public.image','image/*'),true)
  assert.equal(views.conforms('public.jpeg','image/jpeg','public.text','text/*'),false)
  assert.equal(views.picker_limit(true,false,64),32)
  assert.equal(views.picker_bytes(1,8388608),false)
  assert.equal(views.file_name('a/b',3),false)
  assert.equal(views.file_name('ok.txt',6),true)
})

test('Oil decodes SwiftUI alignment, placement, transition and accessibility getter families',()=>{
  const regs=[1n,9n,0n,0n,99n],doubles=[],node={},objects=[],copies=[]
  regs[8]=560n
  regs[20]=800n
  const vm={
    page:{elements:[node]},
    reg:(i,v)=>v===undefined?regs[i]:regs[i]=v,
    double:(i,v)=>v===undefined?doubles[i]:doubles[i]=v,
    x:i=>Number(regs[i]),
    object:(name,value)=>objects.push({name,value}),
    put:(p,id)=>copies.push([p,id]),
    copy:(p,q,n)=>copies.push([p,q,n]),
    str:()=> 'Localized',
    strAt:p=>'String@'+p,
    captureInlineControl:(m,p)=>copies.push([m,p]),
  }
  const send=tail=>applyView(vm,'_$s7SwiftUI'+tail)
  assert.equal(send('9UnitPointV11topTrailingACvgZ'),true)
  assert.deepEqual(doubles,[1,0])
  assert.equal(send('9UnitPointV6centerACvgZ'),true)
  assert.deepEqual(doubles,[.5,.5])
  assert.equal(send('9AlignmentV13bottomLeadingACvgZ'),true)
  assert.deepEqual(regs.slice(0,2),[1n,2n])
  assert.equal(send('17VerticalAlignmentV3topACvgZ'),true)
  assert.deepEqual(regs.slice(0,2),[1n,2n])
  assert.equal(send('13AnyTransitionV7opacityACvgZ'),true)
  assert.deepEqual(objects.at(-1).value.parameters,[.5,.5])
  for(let i=0;i<2;i++) {
    assert.equal(send('20ToolbarItemPlacementV7primaryACvgZ'),true)
    assert.deepEqual(objects.at(-1),{name:'ToolbarItemPlacement',value:'primary'})
    assert.equal(send('20SearchFieldPlacementV6PickerV8trailingAEvgZ'),true)
    assert.deepEqual(objects.at(-1),{name:'SearchFieldPlacement',value:'trailing'})
  }
  assert.equal(send('20CustomPlacementV7primaryACvgZ'),false)
  assert.equal(send('9UnitPointV6centerACvgZsuffix'),false)
  assert.equal(send('4ViewPAAE18accessibilityLabelAA31AccessibilityAttachmentModifierVAA18LocalizedStringKeyVF'),true)
  assert.equal(node.accessibility,'Localized')
  assert.deepEqual(copies.slice(-2),[[99,800],[560,800,8]])
  assert.equal(send('4ViewPAAE18accessibilityValueAA31AccessibilityAttachmentModifierVSyRd__lF'),true)
  assert.equal(node.value,'String@1')
  assert.equal(send('4ViewPAAE19accessibilityHiddenAA31AccessibilityAttachmentModifierVSbF'),true)
  assert.equal(node.hidden,true)
})

test('Oil control builders restore their owner page on nested callbacks and on guest errors',()=>{
  const page={type:'Body',elements:[]},views=[],captured=[]
  const registers=[121n,122n,123n,124n,125n]
  registers[8]=512n
  const data=new Map(),nodes=new Map()
  const vm={
    views,actions:new Map(),page,
    reg:i=>registers[i]??0n,
    put:(p,v)=>data.set(p,v),
    element(kind,props){
      const node={kind,...props},ref=4096+nodes.size
      this.page.elements.push(node)
      nodes.set(ref,node)
      return ref
    },
    property:p=>nodes.get(p),
    resultBuffer:()=>1024,
    call(fn,regs){
      assert.equal(fn,123)
      assert.deepEqual(regs,{8:1024,20:124,21:0})
      assert.equal(this.page.type,'Label')
      this.element('text',{text:'Guest label'})
    },
    captureView(meta,source){
      captured.push([meta,source])
      views.push({meta})
      return true
    },
  }
  const symbol='_$s7SwiftUI6ButtonV6action5labelACyxGyyc_xyXEtcfC'
  assert.ok(applyView(vm,symbol))
  assert.equal(vm.page,page)
  assert.equal(page.elements.length,1)
  assert.equal(page.elements[0].children[0].text,'Guest label')
  assert.equal(views[0].label,page.elements[0])
  assert.deepEqual(captured,[[125,1024]])
  assert.deepEqual(vm.actions.get(1),{action:121,context:122})
  assert.deepEqual([...data.values()],[4096n,121n,122n])
  vm.call=()=>{throw new Error('guest failed')}
  assert.throws(()=>applyView(vm,symbol),/guest failed/)
  assert.equal(vm.page,page)
})

test('SwiftUI wrapper and color specializations resolve without unknown SDK fallbacks',()=>{
  assert.equal(views.picker_pair('[TupleContent]y[Label]y[Text][Image]G_AAQPG'),true)
  assert.equal(views.picker_pair('[TupleContent]y[Label]y[Text][Image]G_QPG'),false)
  assert.equal(views.padded_content('[ModifiedContent]yAAy[Row][_PaddingLayout]G'),true)
  assert.equal(views.padded_content('[ModifiedContent]y[Row][_FrameLayout]G'),false)
  assert.equal(views.equatable_child('[IDView]y[ModifiedContent]yAAy[EquatableView]y[Row]G'),3)
  assert.equal(views.equatable_child('[ModifiedContent]y[Unknown]y[Row]G'),0)
  assert.equal(views.binding_scalar('[Binding]ySbG'),98)
  assert.equal(views.binding_scalar('[Binding]ySEmptyG'),0)
  assert.equal(views.view_import('_$s7SwiftUI0UnknownV10unhandledACvgZ'),0)
  for(const [h,s,v,expected] of [[0,1,1,[255,0,0]],[.5,1,1,[0,255,255]],[.25,1,1,[128,255,0]],
    [.8,0,.5,[128,128,128]],[.75,.25,.8,[179,153,204]],[1,1,1,[255,0,0]]]){
    assert.deepEqual([0,1,2].map(i=>views.hsv_byte(h*1e9,s*1e9,v*1e9,i)),expected)
  }
})

test('Oil selects a concrete payload and leaves primitive trailing branches untouched',()=>{
  const guest={conformances:new Map(['First','Second','Third'].map(k=>[k,new Set(['_$s7SwiftUI4ViewMp'])]))}
  function child(key,tag) {
    const parts=Array.from(key.matchAll(/\[(\w+)\]/g),([,name])=>({name,ref:name}))
    const ref={key,parts}
    const index=viewCall({guest,ref},views.payload_child,key,parts.length,tag)
    return parts[index-1]?.name
  }
  assert.equal(child('[Storage]y[First][Second]_G',0),'First')
  assert.equal(child('[Storage]y[First][Second]_G',1),'Second')
  const tagged='[Storage]y[IDView]y[First]SSG[ContentUnavailableView]y[Text][Image][Button]GG_G'
  assert.equal(child(tagged,0),'First')
  assert.equal(child(tagged,1),undefined)
  assert.equal(child('[Storage]y[IDView]y[Text][First]G[Second]_G',0),undefined)
  assert.equal(child('[Storage]y[IDView]y[ModifiedContent]y[First][_PaddingLayout]GSSG[Text]_G',0),'First')
  assert.equal(child('[Storage]y[IDView]y[First]y[Text]GSSG[Text]_G',0),undefined)
  assert.equal(child('[Storage]y[IDView]y[First]',3),undefined)
  const nested='[Storage]y[_ConditionalContent]y[First][Second]G[Third]'
  assert.equal(child(nested+'[Text]_G',1),undefined)
  assert.equal(child(nested+'[_PaddingLayout]_G',1),'Third')
  assert.equal(child(nested+'_G',0),undefined)
  assert.equal(views.equatable_child('[IDView]y[ModifiedContent]yAAy[EquatableView]y[First]G'),3)
  assert.equal(views.equatable_child('[ModifiedContent]yAA[EquatableView]y[First]G'),0)
  assert.equal(views.leading_child('[VStack]y[TupleContent]y[ModifiedContent]y[First]G'),3)
  assert.equal(views.leading_child('[VStack]y[TupleContent]y[First]G'),2)
})

test('Oil keeps Swift appearance substitutions distinct and checks code alignment before invoking',()=>{
  const prefix='[ModifiedContent]yAAy[Label][_AppearanceActionModifier]G'
  assert.equal(views.appearance_mask(prefix),9)
  assert.equal(views.appearance_mask(prefix+'A18_G'),6)
  assert.equal(views.appearance_mask(prefix+'[Other]GA3_GA3_G'),2)
  assert.equal(views.appearance_mask(prefix+'[Other]GA3_GA13_G'),0)
  assert.equal(views.appearance_mask(prefix+'A4_GA4_G[Other]GA4_G'),1)
  const calls=[],view={}
  const words=[2049,1,2064,2,2048,3,2112,4]
  const guest={
    image:{segments:[{addr:2048,size:64,protection:5}]},
    word:p=>BigInt(words[(p-64)/8]),u32:()=>32,
    call:(address,regs)=>calls.push([address,regs[20]])
  }
  for(let i=0;i<2;i++)viewCall({guest,view},views.capture_appearances,552,64,true)
  assert.deepEqual(calls,[[2048,3]])
  assert.deepEqual(view.disappear,{action:2064,context:2})
})
