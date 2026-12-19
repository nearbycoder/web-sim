import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import {loadOil} from '../runtime/ios/oil.mjs'
import {Views} from '../runtime/ios/views.mjs'
import {arm64Fixture} from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
const encoder=new TextEncoder(),decoder=new TextDecoder()
function fixture(t,options={}) {
  const g=new Views(uc,arm64Fixture(words=>{
    words(0x200,0xd65f03c0)
    // An Encodable witness can report a thrown error in x21.
    words(0x210,0xd2800455,0xd65f03c0)
  }),{oil,...options})
  t.after(()=>g.close())
  return g
}

test('Swift coders preserve scalar ABI widths, typed array results and decoding failures in ARM64 calls',t=>{
  const g=fixture(t)
  const encode=g.symbol('_$s10Foundation11JSONEncoderC6encodeyAA4DataVxKSERzlFTj')
  const decode=g.symbol('_$s10Foundation11JSONDecoderC6decode_4fromxxm_AA4DataVtKSeRzlFTj')
  const out=g.alloc(32)
  const read=(meta,raw)=>g.call(decode,{0:meta,1:raw[0],2:raw[1],4:0,8:out,21:0})[8]
  for(const [key,value] of [
    ['SS','a long string with Unicode 🌏'],['Sb',false],['Si',-5001],['Sd',0.125],
    ['Date',-929.625],['SaySbG',[true,false,true]],['SaySiG',[1,-3000,42]],['SaySSG',['empty','','🧊']],
    ['SDySSSiG',{chatResync:3,rpcFailure:-7,empty:0}],
    ['SDyS2SG',{short:'hi',empty:'',heap:'a decoded heap string beyond fifteen bytes'}],
    ['SDySSSbG',{enabled:true,disabled:false}],
    ['SDySSSdG',{ratio:0.625,offset:-12.5}],
    ['SDySSSaySSGG',{tags:['a','longer-tag-value-here']}],
    ['SDySSSiG',{}],
  ]) {
    const meta=g.frameworkType(key,0,key.startsWith('Say')||key.startsWith('SDy')?8:undefined)
    assert.equal(read(meta,g.dataPair(encoder.encode(JSON.stringify(value)))),0n)
    const [a,b]=g.call(encode,[out,meta,0])
    assert.deepEqual(JSON.parse(decoder.decode(g.data(a,b))),value)
  }
  // Reject non-integer values when decoding Dictionary<String, Int> without clobbering output.
  const intMap=g.frameworkType('SDySSSiG',0,8)
  g.put(out,0x1234)
  assert.equal(g.objName(Number(read(intMap,g.dataPair(encoder.encode(JSON.stringify({bad:'nope'})))))),'DecodingError')
  assert.equal(g.ptr(out),0x1234)
  assert.equal(g.objName(Number(read(intMap,g.dataPair(encoder.encode(JSON.stringify({frac:1.5})))))),'DecodingError')
  assert.equal(g.ptr(out),0x1234)
  // Appending to decoded, empty, small, heap and bridged strings produces valid Swift strings.
  const append=g.symbol('_$sSS6appendyySSF'),strSlot=g.alloc(32)
  const strMeta=g.frameworkType('SS')
  assert.equal(read(strMeta,g.dataPair(encoder.encode(JSON.stringify('decoded heap string >15 bytes')))),0n)
  g.copy(strSlot,out,16)
  for(const [initial,suffix,expected] of [
    [[g.word(strSlot),g.word(strSlot+8)],' + tail','decoded heap string >15 bytes + tail'],
    [[0n,0n],'from-zero','from-zero'],
    [g.pair(''),'from-empty','from-empty'],
    [g.pair('tiny'),' -> promoted past fifteen bytes','tiny -> promoted past fifteen bytes'],
    [[0n,BigInt(g.object('NSString','ns-bridged'))|0x4000000000000000n],'-appended','ns-bridged-appended'],
  ]) {
    g.put(strSlot,...initial)
    const add=g.pair(suffix)
    g.call(append,{0:add[0],1:add[1],20:strSlot})
    assert.equal(g.strAt(strSlot),expected)
  }
  const meta=g.frameworkType('Si')
  g.put(out,172)
  for(const invalid of [g.dataPair(encoder.encode('{invalid}')),[0,0xf000000000000000n]]) {
    const error=Number(read(meta,invalid))
    assert.equal(g.objName(error),'DecodingError')
    assert.equal(g.ptr(out),172)
  }
})

test('Foundation base64 options, NSData bridging and iterator dispatch preserve arbitrary bytes',t=>{
  const g=fixture(t)
  const decode=g.symbol('_$s10Foundation4DataV13base64Encoded7optionsACSgSSh_So27NSDataBase64DecodingOptionsVtcfC')
  const asObject=g.symbol('_$s10Foundation4DataV19_bridgeToObjectiveCSo6NSDataCyF')
  const asData=g.symbol('_$s10Foundation4DataV36_unconditionallyBridgeFromObjectiveCyACSo6NSDataCSgFZ')
  const iterator=g.call(g.symbol('_$s10Foundation4DataV8IteratorVMa'))[0]
  const next=g.symbol('_$sSt4next7ElementQzSgyFTj')
  const state=g.alloc(24),out=g.alloc(2)
  const read=(s,options=0)=>g.call(decode,[...g.pair(s),options]).slice(0,2)
  assert.deepEqual(g.data(...g.call(asData,[0])),new Uint8Array())
  for(const n of [0,1,2,3,14,15,16,127,8193]) {
    const bytes=Uint8Array.from({length:n},(_,i)=>i*33+250)
    const encoded=Buffer.from(bytes).toString('base64'),spaced='🌎'+encoded+'\n'
    const pair=read(encoded)
    assert.deepEqual(g.data(...pair),bytes)
    assert.deepEqual(read(spaced),[0n,0xf000000000000000n])
    assert.deepEqual(g.data(...read(spaced,1)),bytes)
    const [obj]=g.call(asObject,pair)
    assert.deepEqual(g.data(...g.call(asData,[obj])),bytes)
    g.put(state,...pair,n? n-1:0)
    if(n) {
      g.call(next,{0:iterator,8:out,20:state})
      assert.equal(g.u16(out),bytes[n-1])
    }
    g.call(next,{0:iterator,8:out,20:state})
    assert.equal(g.byte(out+1),1)
  }
  for(const text of ['a','ab','abc','A=AA','====','AAAA AA=','a!'])assert.deepEqual(read(text),[0n,0xf000000000000000n])
  assert.throws(()=>g.call(next,{0:g.frameworkType('Other'),8:out,20:state}),/Unimplemented iOS import/)
})

test('Oil invokes each array element witness using its stride and a distinct Encoder box',t=>{
  const g=fixture(t),desc=g.alloc(16),element=g.frameworkType('Row',0,13)
  const requirement='_$sSE6encode2toys7Encoder_p_tKFTq'
  const conformance=g.symbol('sample.encodable')
  const table=g.witness(conformance,element)
  const record=g.typeAt(element)
  Object.assign(record,{desc,meta:element})
  g.descriptors.set(desc,record)
  g.conformances.set(desc,new Map([['_$sSEMp',conformance]]))
  const methods=g.tables.get(conformance).requirements
  methods.set(requirement,g.image.entry)
  const meta=g.frameworkType('Array<[Row]>',0,8)
  g.typeAt(meta).typeref={key:'Say[Row]G',parts:[{ref:desc}]}
  const array=g.alloc(32+16*3),source=g.alloc(8),boxes=new Set()
  g.put(source,array)
  g.put(array,meta,3,3,7,42,0,44,0,46)
  const call=g.call.bind(g)
  t.mock.method(g,'call',(pc,registers)=>{
    if(pc===g.image.entry) {
      assert.equal(registers[1],element)
      assert.equal(registers[2],table)
      const box=registers[0]
      assert.equal(g.describe(g.ptr(box+24)),'Encoder')
      assert.equal(g.names.get(g.ptr(box+32)),'swift.Encoder')
      const object=g.objects.get(g.ptr(box))
      assert.equal(object.name,'Encoder')
      boxes.add(box)
      object.value.n=g.ptr(registers[20])
    }
    return call(pc,registers)
  })
  assert.deepEqual(JSON.parse(JSON.stringify(g.encodable(source,meta,0))),[{n:42},{n:44},{n:46}])
  assert.equal(boxes.size,3)
  methods.set(requirement,g.image.entry+16)
  assert.throws(()=>g.encodable(source,meta,0),/Swift Encodable failed for Row/)
  g.put(array+16,2049)
  assert.throws(()=>g.encodable(source,meta,0),/JSON array limit reached/)
  g.put(array+16,0)
  assert.deepEqual(g.encodable(source,meta,0),[])
})

test('the same resolved hash and Character imports honor per-call arguments and malformed bounds',t=>{
  const g=fixture(t)
  const bits=g.alloc(8)
  g.put8(bits,0b01111100)
  const first=g.symbol('_$ss10_HashTableV11startBucketAB0D0Vvg')
  const next=g.symbol('_$ss10_HashTableV8nextHole9atOrAfterAB6BucketVAF_tF')
  const prev=g.symbol('_$ss10_HashTableV12previousHole6beforeAB6BucketVAF_tF')
  assert.equal(g.call(first,[bits,7])[0],2n)
  assert.equal(g.call(next,[2,bits,7])[0],7n)
  assert.equal(g.call(prev,[7,bits,7])[0],1n)
  g.put8(bits,255)
  assert.throws(()=>g.call(prev,[7,bits,7]),/no free slot/)
  assert.throws(()=>g.call(first,[bits,1048576]),/Oversize hash table/)
  const array=g.alloc(80),slice=g.alloc(32),sequence=g.symbol('_$sSSySSxcSTRzSJ7ElementRtzlufC')
  g.put(array,0,3,3,7,...g.pair('A'),...g.pair('e\u0301'),...g.pair('🦊'))
  g.put(slice,array,array+32,1,6)
  const chars=name=>g.swiftString(...g.call(sequence,[slice,g.frameworkType(name)]))
  assert.equal(chars('SaySJG'),'Ae\u0301🦊')
  assert.equal(chars('[ArraySlice]ySJG'),'e\u0301🦊')
  g.put(slice+24,8)
  assert.throws(()=>chars('[ArraySlice]ySJG'),/Invalid Character sequence bounds/)
  assert.throws(()=>chars('SaySiG'),/Unsupported Character sequence/)
})

test('a stale group waiter cannot consume a child result, and a failed resume restores the parent task',t=>{
  const g=fixture(t)
  const type=g.frameworkType('Si'),child={status:'complete',result:g.alloc(8)}
  const group={type,children:[child]}
  const frame=g.alloc(24),task={status:'complete',address:g.image.entry}
  g.put(frame,0,g.image.entry)
  const waiter={reason:'group',mode:1,task,group,frame,out:g.alloc(16)}
  g.waiters.push(waiter)
  assert.equal(g.resume(waiter),false)
  assert.deepEqual(group.children,[child])
  const parent=g.currentTask={status:'running'}
  task.status='waiting'
  const fn=g.call.bind(g)
  t.mock.method(g,'call',(address,regs)=>{
    if(address===g.image.entry)throw new Error('Guest fixture failure')
    return fn(address,regs)
  })
  assert.throws(()=>g.resume(waiter),/Guest fixture failure/)
  assert.equal(task.status,'failed')
  assert.equal(g.currentTask,parent)
  assert.equal(g.waiters.length,0)
  assert.equal(group.children.length,0)
})

test('permission callbacks may request a new prompt without consuming it in the same reply',t=>{
  const g=fixture(t)
  const block=g.alloc(32),child={},parent=g.currentTask={},seen=[]
  g.put(block+16,g.image.entry)
  child.permission={permission:'notifications',block}
  g.permissionRequests.push({permission:'camera',block:0},{permission:'notifications',block,task:child})
  t.mock.method(g,'call',(_fn,regs)=>{
    seen.push(regs[1])
    assert.equal(g.currentTask,child)
    g.permissionRequests.push({permission:'notifications',block:0,task:child})
  })
  assert.equal(g.permissionResult('notifications',true),0)
  assert.equal(g.currentTask,parent)
  assert.equal(child.permission,undefined)
  assert.deepEqual(seen,[1])
  assert.deepEqual(g.permissionRequests.map(r=>r.permission),['camera','notifications'])
  assert.equal(g.options.permissions.notifications,'granted')
  g.permissionResult('notifications',false)
  assert.deepEqual(g.permissionRequests.map(r=>r.permission),['camera'])
  assert.deepEqual(seen,[1])
  assert.equal(g.options.permissions.notifications,'denied')
})

test('Foundation returns monotonic media time in seconds in the floating point register',t=>{
  const g=fixture(t)
  const before=performance.now()/1000
  g.dispatch('_CACurrentMediaTime')
  const first=g.double(0)
  g.dispatch('_CACurrentMediaTime')
  assert.ok(first>=before)
  assert.ok(g.double(0)>=first)
  assert.ok(g.double(0)<=performance.now()/1000)
})
