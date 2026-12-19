import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { arm64Fixture } from './arm64-fixture.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { views } from '../runtime/ios/views-wasm.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
function fixture(t) {
  const image=arm64Fixture(words=>words(0x200,0xd65f03c0))
  const guest=new Views(uc,image,{oil})
  t.after(()=>guest.close())
  const call=(symbol,registers)=>guest.call(guest.symbol(symbol),registers)
  const indirect=(symbol,registers={})=>{
    const out=guest.alloc(48)
    call(symbol,{...registers,8:out})
    return out
  }
  return {guest,call,indirect}
}

test('one dispatch cache handles Symbols, SwiftUI, text fallbacks and gradient stops',t=>{
  const {guest,call}=fixture(t)
  const symbol='_$s7Symbols19ReplaceSymbolEffectVACycfC'
  assert.ok(views.view_import(symbol))
  assert.equal(views.view_import(symbol+'Unknown'),0)
  const output=guest.alloc(32)
  call(symbol,{8:output})
  const font=call('_$s7SwiftUI4FontV8headlineACvgZ')[0]
  assert.deepEqual(guest.property(Number(font)),{size:17,family:'system-SemiBold'})
  const absent=guest.object('Image',{})
  const result=call('_$s7SwiftUI4TextV15foregroundStyleyACxAA05ShapeE0RzlF',{0:0,1:absent,2:15,3:23,4:55})
  assert.deepEqual(result.slice(0,4),[BigInt(absent),15n,23n,55n])
  const colors=guest.alloc(64)
  guest.put(colors,123,3,4,9,512,513,514,515)
  const stops=Number(call('_$s7SwiftUI8GradientV6colorsACSayAA5ColorVG_tcfC',{0:colors})[0])
  assert.deepEqual(Array.from({length:4},(_,i)=>guest.ptr(stops+32+i*16)),[512,513,514,515])
  assert.deepEqual(Array.from({length:4},(_,i)=>guest.view(stops+40+i*16,8).getFloat64(0,true)),[0,1/3,2/3,1])
})

test('a warm Swift dispatch still reads the current guest value and respects more specific imports',t=>{
  const {guest,call}=fixture(t)
  const retain='_swift_bridgeObjectRetain'
  // A retain can be a no-op on first resolution and publish a fresh
  // collection on a later call through exactly the same symbol.
  guest.dispatch(retain)
  for(const p of [guest.alloc(8),guest.alloc(8)]) {
    guest.reg(0,0x8000000000000000n|BigInt(p))
    guest.freshCollections.add(p)
    guest.dispatch(retain)
    assert.equal(guest.freshCollections.has(p),false)
    assert.equal(guest.reg(0),0x8000000000000000n|BigInt(p))
  }
  const symbol='_$s10Foundation4DateVMa'
  const [date]=call(symbol)
  assert.equal(guest.describe(Number(date)),'Date')
  assert.deepEqual(call(symbol).slice(0,2),[date,0n])

  // Foundation handles __Block_copy before Swift's retain fallback.
  // First copying a heap block must not memoize a no-op for stack blocks.
  const block=guest.alloc(48),desc=guest.alloc(16)
  assert.equal(call('__Block_copy',{0:block})[0],BigInt(block))
  guest.put(desc,0,48)
  guest.put(block,guest.symbol('__NSConcreteStackBlock'),0,0,desc,77,88)
  const [copy]=call('__Block_copy',{0:block})
  assert.notEqual(copy,BigInt(block))
  assert.equal(guest.ptr(Number(copy)+40),88)
})

test('Oil observes an initializing copy before the write and reads each ABI register once',t=>{
  const {guest}=fixture(t)
  const source=guest.alloc(16),target=guest.alloc(16),meta=guest.frameworkType('Pair',0,16)
  const args=[target,source,meta],observed=[],reads=[0,0,0]
  const reg=guest.reg.bind(guest)
  guest.reg=(index,value)=>{
    if(value===undefined&&index<3)reads[index]++
    return reg(index,value)
  }
  for(const [i,p] of args.entries())guest.reg(i,p)
  guest.page={type:'Parent',elements:[]}
  const observe=guest.observeCopy.bind(guest)
  guest.observeCopy=(type,from,to,take,entry)=>{
    assert.equal(entry,guest.typesByAddress.get(meta))
    assert.deepEqual([to,from,type],args)
    observed.push([guest.ptr(to),take])
    observe(type,from,to,take,entry)
  }
  guest.put(target,10)
  for(const [i,op] of ['copy','take','assign','assignTake'].entries()) {
    reads.fill(0)
    guest.put(source,11+i)
    guest.dispatch('witness.'+op)
    assert.deepEqual(reads,[1,1,1])
    assert.equal(guest.ptr(target),11+i)
  }
  assert.deepEqual(observed,[[10,false],[11,true]])
  guest.page=null
  guest.dispatch('witness.copy')
  assert.equal(observed.length,2)
})

test('a storage discriminator sits after the inner Optional and a tagged text has a complete payload',t=>{
  const {guest,call}=fixture(t)
  const meta=guest.frameworkType('Storage',0,9),value=guest.alloc(16)
  guest.typesByAddress.get(meta).typeref={key:'[Storage]y[Text]Sg_G'}
  guest.put(value,99,0)
  call('witness.inject',{0:value,1:1,2:meta})
  assert.equal(guest.ptr(value),99)
  assert.equal(guest.byte(value+8),1)
  assert.equal(call('witness.enumTag',{0:value,1:meta})[0],1n)
  assert.equal(views.picker_tag_offset('[ModifiedContent]y[Text]_SiQo_'),32)
  for(const key of ['[Name]y[Text]_Qo_','[Name]y[Label]_SiQo_','[]y[Text]_SiQo_','[Name]y[Text]_SiQo_x'])
    assert.equal(views.picker_tag_offset(key),0)
})

test('Oil traverses attributed runs and applies a guest font to a single run without mutating the original',t=>{
  const {guest,call,indirect}=fixture(t)
  const attributed='_$s10Foundation16AttributedStringV'
  const source=indirect(attributed+'8markdown7options7baseURLACSS_AC22MarkdownParsingOptionsVAA0G0VSgtKcfC',guest.pair('**Bold** and `code`'))
  const original=guest.property(guest.ptr(source))
  const runs=indirect(attributed+'4runsAC4RunsVvg',{20:source})
  const end=indirect('_$sSl8endIndex0B0QzvgTj',{20:runs})
  const index=indirect('_$sSl10startIndex0B0QzvgTj',{20:runs})
  assert.equal(guest.ptr(end),3)
  const intents=[]
  for(let i=0;i<3;i++) {
    const [,run]=call('_$sSly7ElementQz5IndexQzcirTj',{20:runs,1:index})
    const intent=indirect(attributed+'4RunsV3RunVy5ValueQzSgxmcAA0bC3KeyRzluig',{20:run})
    intents.push([guest.ptr(intent),guest.byte(intent+8)])
    const range=indirect(attributed+'4RunsV3RunV5rangeSnyAC5IndexVGvg',{20:run})
    assert.deepEqual([guest.ptr(range),guest.ptr(range+32)],[i,i+1])
    if(i===2) {
      const [release,part]=call(attributed+'yAA0B9SubstringVxcSXRzAC5IndexV5BoundRtzluiM',{20:source,1:range})
      const style=guest.alloc(8)
      guest.put(style,guest.object('UIFont',{size:15}))
      call('_$s10Foundation19AttributedSubstringVy5ValueQzSgxmcAA0B9StringKeyRzluis',{20:part,0:style})
      guest.call(Number(release),{})
    }
    call('_$sSl9formIndex5aftery0B0Qzz_tFTj',{20:runs,0:index})
  }
  assert.deepEqual(intents,[[2,0],[0,1],[4,0]])
  const label=guest.property(Number(call('_$s7SwiftUI4TextVyAC10Foundation16AttributedStringVcfC',{0:source})[0]))
  assert.equal(label.text,'Bold and code')
  assert.deepEqual(label.runs.map(r=>r.font?.size),[undefined,undefined,15])
  assert.equal(original.runs[2].font,undefined)
  assert.throws(()=>call('_$sSly7ElementQz5IndexQzcirTj',{20:runs,1:end}),/out of bounds/)
})

test('Oil validates UTType conformance and balances only guest picker URL scopes',t=>{
  const {guest,call,indirect}=fixture(t)
  const ut='_$s22UniformTypeIdentifiers6UTTypeV'
  const png=indirect(ut+'3pngACvgZ')
  const image=indirect(ut+'5imageACvgZ')
  const text=indirect(ut+'4textACvgZ')
  assert.equal(call(ut+'8conforms2toSbAC_tF',{20:png,0:image})[0],1n)
  assert.equal(call(ut+'8conforms2toSbAC_tF',{20:png,0:text})[0],0n)
  const type=indirect(ut+'17filenameExtension12conformingToACSgSS_ACtcfC',{...guest.pair('PNG'),2:image})
  assert.equal(guest.byte(type+8),0)
  assert.equal(guest.swiftString(...call(ut+'17preferredMIMETypeSSSgvg',{20:type})),'image/png')
  const wrong=indirect(ut+'17filenameExtension12conformingToACSgSS_ACtcfC',{...guest.pair('txt'),2:image})
  assert.equal(guest.byte(wrong+8),1)
  const ref=guest.object('NSURL','file:///guest/Imports/1/0/example.png'),url=guest.alloc(8)
  guest.put(url,ref)
  const start='_$s10Foundation3URLV36startAccessingSecurityScopedResourceSbyF'
  const stop='_$s10Foundation3URLV35stopAccessingSecurityScopedResourceyyF'
  assert.equal(call(start,{20:url})[0],0n)
  const record=guest.objects.get(ref)
  record.selection={bytes:Uint8Array.of(7)}
  for(const [sym,n] of [[start,1],[start,2],[stop,1],[stop,0],[stop,0]]) {
    call(sym,{20:url})
    assert.equal(record.accessCount,n)
  }
})

test('pull to refresh runs the touched pane’s current task, never an obscured or replaced action',t=>{
  const {guest,call}=fixture(t)
  const refresh='_$s7SwiftUI4ViewPAAE11refreshable6actionQryyYaYbc_tF'
  function mount(index,context) {
    const desc=guest.alloc(24)
    guest.put32(desc,8,64)
    guest.activeView=index
    guest.tree[index]=guest.page={type:'List',elements:[]}
    call(refresh,{0:desc,1:context,8:guest.alloc(8),20:0})
    assert.equal(guest.page.refreshable,true)
    assert.ok(guest.page.refreshID>0)
    return guest.page.refreshID
  }
  const first=mount(0,11),second=mount(1,22),calls=[]
  guest.advance=()=>{
    const task=guest.tasks.pop()
    assert.equal(task.viewTask,undefined)
    assert.equal(task.size,64)
    assert.equal(task.address,guest.modifiers.find(m=>m.context===task.context).desc+8)
    calls.push(task.context)
  }
  guest.pullRefresh(first)
  guest.pullRefresh(second)
  guest.pullRefresh()
  assert.deepEqual(calls,[11,22,22])
  const next=mount(0,33)
  assert.notEqual(first,next)
  guest.pullRefresh(first)
  guest.pullRefresh(-1)
  guest.pullRefresh('2')
  guest.tree[1].columnWidth=0
  guest.pullRefresh(second)
  for(const blocker of [{name:'picker',accept:[]},{alert:{}}]) {
    guest.modifiers.push({...blocker,level:0,shown:true})
    guest.pullRefresh(next)
    guest.modifiers.pop()
  }
  guest.menu={}
  guest.pullRefresh(next)
  guest.menu=undefined
  assert.deepEqual(calls,[11,22,22])
  guest.sheets.push({})
  const modal=mount(2,44)
  guest.pullRefresh(next)
  guest.pullRefresh(modal)
  guest.sheets.pop()
  guest.pullRefresh(modal)
  guest.pullRefresh()
  assert.deepEqual(calls,[11,22,22,44,33])
  assert.equal(guest.tasks.length,0)
})
