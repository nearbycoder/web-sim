import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import {loadOil} from '../runtime/ios/oil.mjs'
import {resolveTupleItems} from '../runtime/ios/tuples.mjs'
import {Views} from '../runtime/ios/views.mjs'
import {arm64Fixture} from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
function fixture(t) {
  const g=new Views(uc,arm64Fixture(words=>words(0x200,0xd65f03c0)),{oil})
  t.after(()=>g.close())
  return g
}

test('UIKit retains fractional view origins across a nested render and a throwing observer',t=>{
  const g=fixture(t)
  const add=(name,fields)=>{
    const p=g.object(name)
    Object.assign(g.objects.get(p),fields)
    return p
  }
  const frame={x:-0.125,y:2.25,width:29.25,height:18.375}
  const a=add('UILabel',{frame,text:'A'}),b=add('UILabel',{frame,text:'B'})
  const content=add('UIView',{frame:{...frame,x:27.1875},children:[a,b]})
  const root=add('UIView',{children:[content]})
  const controller=add('UIViewController',{loaded:true,view:root})
  const window=add('UIWindow',{controller})
  g.uiKit={window,controller,classes:new Map(),nextAction:1}
  g.actions=new Map()
  let nested=false
  g.options.element=node=>{
    if(nested)return
    nested=true
    assert.equal(node.text,'A')
    g.refreshUIKit()
    assert.deepEqual(g.tree[0].elements.map(n=>n.text),['A','B'])
  }
  g.refreshUIKit()
  assert.equal(nested,true)
  const expected={...frame,x:27.0625,y:4.5}
  assert.deepEqual(g.tree[0].elements.map(n=>[n.text,n.bounds]),[['A',expected],['B',expected]])
  const prior=g.tree
  g.options.element=()=>{throw new Error('observer failed')}
  assert.throws(()=>g.refreshUIKit(),/observer failed/)
  assert.equal(g.tree,prior)
  g.options.element=undefined
  g.refreshUIKit()
  assert.deepEqual(g.tree,prior)
})

test('UIKit rejects nonfinite input atomically, preserves negative sizes and returns CGRect extrema',t=>{
  const g=fixture(t)
  const p=g.object('UIView')
  const coords=[10.75,-0.125,-20.5,-7.25]
  const load=values=>values.forEach((value,i)=>g.double(i,value))
  load(coords)
  g.uiMessage(p,'setFrame:')
  const original=g.objects.get(p).frame
  for(const value of [NaN,Infinity,-Infinity]) {
    load([0,0,value,1])
    assert.throws(()=>g.uiMessage(p,'setFrame:'),/Invalid UIKit frame/)
    assert.equal(g.objects.get(p).frame,original)
  }
  g.uiMessage(p,'frame')
  assert.deepEqual(coords.map((_,i)=>g.double(i)),coords)
  for(const [component,want] of Object.entries({
    MinX:-9.75,MaxX:10.75,MidX:0.5,Width:20.5,MinY:-7.375,MaxY:-0.125,MidY:-3.75,Height:7.25,
  })) {
    load(coords)
    g.dispatch('_CGRectGet'+component)
    assert.equal(g.double(0),want)
  }
})

test('symbolic type spelling preserves raw bytes, indirect references and the immutable cache boundary',t=>{
  const g=fixture(t),p=g.alloc(32),slot=g.alloc(8),type=g.alloc(8)
  g.put(slot,type)
  g.descriptors.set(type,{name:'Thing'})
  g.write(p,Uint8Array.of(255,2,0,0,0,0,83,103,0))
  g.put32(p+2,slot-(p+2))
  g.staticTypeNames={start:p,end:p+7,items:new Map()}
  const result=g.typeName(p)
  assert.deepEqual(result,{key:'ÿ[Thing]Sg',parts:[{ref:type,name:'Thing',c:2}]})
  assert.equal(g.staticTypeNames.items.size,0)
  const short=g.typeName(p,7)
  assert.equal(short.key,'ÿ[Thing]S')
  assert.equal(g.typeName(p,7),short)
  g.put8(p+7,105)
  assert.equal(g.typeName(p).key,'ÿ[Thing]Si')
  assert.throws(()=>g.typeName(p,65537),/Invalid Swift typeref length/)
})

test('Swift.Any keeps signed words, Foundation dates, nulls and host objects distinct',t=>{
  const g=fixture(t),p=g.alloc(32)
  for(const value of [Number.MIN_SAFE_INTEGER,-1,0,Number.MAX_SAFE_INTEGER,1.25,-Infinity,NaN,false,true,
    '', 'mañana 🥕', null, undefined, new Date(-8675309123), new Date(978307200001), new Date(0), [1,2], {key:'value'}]) {
    g.bridgeAny(p,value)
    assert.deepEqual(g.anyValue(p),value)
    assert.equal(g.word(p+16),0n)
  }
  g.bridgeAny(p,new Date(NaN))
  assert.ok(Number.isNaN(g.anyValue(p).getTime()))
  const inner=Object.assign(Object.create(null),{['__proto__']:null,constructor:'ok',active:false,count:0})
  const tree={left:inner,right:{media:'Image',date:new Date(-100000000)}}
  const table=g.bridgeDictionary(tree,'SDySSypG','AnyHashable')
  const result=g.collection(table,'SDy[AnyHashable]SDySSypGG')
  assert.deepEqual(result.left,inner)
  assert.equal(Object.getPrototypeOf(result),null)
  assert.deepEqual({...result.right},tree.right)
})

test('CPU C strings may cross pages and stop at a final mapped byte',t=>{
  const g=fixture(t),base=g.alloc(24576),boundary=base+4096-base%4096
  const message='🚀 你好'
  const raw=new TextEncoder().encode(message+'\0')
  for(const n of [1,2,3,raw.length]) {
    g.write(boundary-n,raw)
    assert.equal(g.string(boundary-n),message)
  }
  g.write(boundary-3,new Uint8Array(16384).fill(65))
  assert.throws(()=>g.string(boundary-3),/Unterminated guest string/)
  g.put8(boundary-3+16383,0)
  assert.equal(g.string(boundary-3).length,16383)
  g.write(boundary-3,Uint8Array.of(65,0))
  assert.equal(g.string(boundary-3),'A')
})

test('a failed CPU transfer leaves no guest bytes in the heap scanner',t=>{
  const g=fixture(t),p=g.alloc(16384)
  g.write(p,new Uint8Array(16384).fill(171))
  const read=g.uc._uc_mem_read
  for(const thrown of [false,true]) {
    try {
      g.uc._uc_mem_read=(handle,address,...args)=>{
        if(address>BigInt(p)) {
          if(thrown)throw new Error('CPU trap')
          return 1
        }
        return read(handle,address,...args)
      }
      assert.throws(()=>g.visitHeapPointers(p,16384),thrown?/CPU trap/:/Could not scan guest memory/)
      assert.ok(g.arena.pointerBytes.every(v=>v===0))
    } finally {g.uc._uc_mem_read=read}
  }
})

test('relocations survive a nested resolver and commit complete page batches only',()=>{
  const bind=1n<<63n,words=new BigUint64Array([bind,bind|1n])
  const pages=[0,8].map(offset=>({offset,start:0,length:8,bias:0}))
  const imports=[{name:'direct',addend:-1},{name:'nested',addend:4}]
  const resolve=name=>{
    if(name==='direct')return 9007199254740999n
    const inner=new BigUint64Array([bind])
    oil.link(new Uint8Array(inner.buffer),pages.slice(0,1),imports.slice(0,1),()=>100)
    assert.equal(inner[0],99n)
    return 108
  }
  const memory=new Uint8Array(words.buffer)
  assert.deepEqual(oil.link(memory,pages,imports,resolve),{binds:2,rebases:0})
  assert.deepEqual([...words],[9007199254740998n,112n])
  const original=words.slice()
  for(const override of [{offset:-1},{length:0},{length:-1},{start:-1},{start:NaN},{offset:9}]) {
    assert.throws(()=>oil.link(memory,[pages[0],{...pages[1],...override}],[],resolve),/Invalid page extent/)
    assert.deepEqual(words,original)
  }
  const count=16385,bytes=new Uint8Array(8*count)
  const before=oil.operations.link
  const batches=Array.from({length:count},(_,i)=>({offset:8*i,start:0,length:8,bias:i+1}))
  assert.deepEqual(oil.link(bytes,batches,[],resolve),{binds:0,rebases:count})
  assert.equal(oil.operations.link,before+2)
  const out=new BigUint64Array(bytes.buffer)
  assert.equal(out[0],1n)
  assert.equal(out.at(-1),BigInt(count))
})

test('tuple inspection owns its parser spans across nested element resolution',()=>{
  const cells=new BigUint64Array(32),visits=[]
  cells.set([0n,2n,0n,3n,4n,8n,2n,0n,11n,3n],8)
  const frame={key:'Si4left_SS3endtSg',guest:{
    lookup(p,n) {
      visits.push([p,n])
      cells.fill(0n,8,18)
      return p+100
    },
    cstring(s){assert.equal(s,'left end ');return 1212},
  }}
  assert.equal(resolveTupleItems(frame,cells,44,2,true,20),1212)
  assert.equal(frame.tupleKey,'Si4left_SS3endt')
  assert.deepEqual(visits,[[44,2],[52,2]])
  assert.deepEqual([...cells.slice(20,24)],[144n,0n,152n,0n])
})

test('NSString variadic formatting keeps the outer cursor during a nested description',t=>{
  const g=fixture(t),sp=g.alloc(48)
  const format=value=>g.objects.get(g.ui.format(value)).value
  const item=g.object('NSObject',{toString:()=>format('nested %% ✓')})
  g.reg('SP',sp)
  g.put(sp,item,0x80000000,0x8000000000000000n,0xffffffffffffffffn,0,0x12345678ffffffffn)
  assert.equal(format('🫐 %@ %d %lli %zu %@ %u'),'🫐 nested % ✓ -2147483648 -9223372036854775808 18446744073709551615 (null) 4294967295')
  assert.equal(g.ui.cells[7],0n)
  assert.throws(()=>format('%q'),/Unsupported NSString format %q/)
  assert.equal(format('%@'),'nested % ✓')
})

test('Swift singleton lookup and witness size errors identify the failing type',t=>{
  const g=fixture(t),p=g.alloc(96)
  assert.throws(()=>g.singleton(p),new RegExp('Missing Swift descriptor 0x'+p.toString(16)))
  g.descriptors.set(p,{name:'Uninitialized',flags:0})
  assert.throws(()=>g.singleton(p),/Unsupported Swift metadata for Uninitialized/)
  g.put(p,p+16)
  g.put(p+80,4194304)
  g.typesByAddress.set(p+8,{key:'HugeValue'})
  assert.equal(g.sizeOf(p+8),4194304)
  g.put(p+80,4194305)
  assert.throws(()=>g.sizeOf(p+8),/Unknown size for HugeValue/)
})
