import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import {decode} from 'fast-png'
import {loadOil} from '../runtime/ios/oil.mjs'
import {Views} from '../runtime/ios/views.mjs'
import {renderPNG,renderPDF} from '../runtime/ios/graphics.mjs'
import {arm64Fixture} from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))

function fixture(t) {
  const binary=arm64Fixture(words=>words(0x200,0xd65f03c0))
  const guest=new Views(uc,binary,{oil})
  t.after(()=>guest.close())
  const send=(obj,selector,...args)=>guest.call(guest.symbol('_objc_msgSend'),[obj,guest.cstring(selector),...args])
  return {guest,send}
}

test('typed nested dictionaries preserve native bucket widths and reject incompatible value types',t=>{
  const {guest}=fixture(t)
  const original={alpha:{n:5,yes:true,word:'hello'},beta:{n:0,word:'world'}}
  const input=guest.alloc(32),dest=guest.alloc(8),type=guest.frameworkType('SDySSSDySSypGG',0,8)
  guest.bridgeAny(input,original)
  const cast=meta=>guest.call(guest.symbol('_swift_dynamicCast'),[dest,input,guest.frameworkType('yp'),meta,0])[0]
  assert.equal(cast(type),1n)
  const result=guest.collection(guest.ptr(dest),'SDySSSDySSypGG')
  assert.deepEqual(JSON.parse(JSON.stringify(result)),original)
  const pointer=guest.ptr(dest)
  assert.equal(cast(guest.frameworkType('SDyS2SG',0,8)),0n)
  assert.equal(guest.ptr(dest),pointer)
})

test('NSArray casts to a contiguous Swift String array only when all elements match',t=>{
  const {guest}=fixture(t)
  const input=guest.alloc(32),dest=guest.alloc(8),type=guest.frameworkType('SaySSG',0,8)
  const cast=items=>{
    guest.bridgeAny(input,items)
    return guest.call(guest.symbol('_swift_dynamicCast'),[dest,input,guest.frameworkType('yp'),type,0])[0]
  }
  const values=['α','a longer second item','📄']
  assert.equal(cast(values),1n)
  const pointer=guest.ptr(dest)
  assert.deepEqual(guest.collection(pointer,'SaySSG'),values)
  assert.equal(cast(['ok',false]),0n)
  assert.equal(guest.ptr(dest),pointer)
})

test('ISO dates reflect a time-zone boundary and invalid identifiers return nil',t=>{
  const {guest,send}=fixture(t)
  const out=guest.alloc(16)
  function zone(name) {
    const [first,last]=guest.pair(name)
    guest.call(guest.symbol('_$s10Foundation8TimeZoneV10identifierACSgSSh_tcfC'),{0:first,1:last,8:out})
    return guest.ptr(out)
  }
  const date=guest.object('NSDate',0)
  const format=timeZone=>guest.property(Number(send(guest.object('NSISO8601DateFormatter'),
    'stringFromDate:timeZone:formatOptions:',date,timeZone,1|2|16|32|64|256|512|1024)[0]))
  assert.equal(format(zone('UTC')),'2001-01-01T00:00:00Z')
  assert.equal(format(zone('America/New_York')),'2000-12-31T19:00:00-05:00')
  assert.equal(zone('Invalid/Zone'),0)
  assert.equal(guest.byte(out+8),1)
})

test('Swift removes graphemes and NSString ranges retain UTF-16 offsets',t=>{
  const {guest,send}=fixture(t)
  const text='A👩‍💻e\u0301B',indices=guest.stringIndices(text),dest=guest.alloc(16)
  guest.put(dest,...guest.pair(text))
  guest.call(guest.symbol('_$sSS14removeSubrangeyySnySS5IndexVGF'),{0:indices.at(1),1:indices.at(3),20:dest})
  assert.equal(guest.strAt(dest),'AB')
  const subject=guest.object('NSString',text),regex=guest.object('NSRegularExpression')
  send(regex,'initWithPattern:options:error:',guest.object('NSString','(e\\p{M})(x)?'),0,0)
  const results=Number(send(regex,'matchesInString:options:range:',subject,0,1,text.length-1)[0])
  const [match]=guest.property(results)
  const [offset,length]=send(match,'rangeAtIndex:',1)
  assert.equal(offset,6n)
  assert.equal(length,2n)
  assert.equal(guest.property(Number(send(subject,'substringWithRange:',offset,length)[0])),'e\u0301')
  assert.equal(send(match,'rangeAtIndex:',2)[0],0x7fffffffffffffffn)
  const error=guest.alloc(8)
  assert.equal(send(regex,'initWithPattern:options:error:',guest.object('NSString','('),0,error)[0],0n)
  assert.equal(guest.objName(guest.ptr(error)),'NSError')
})

test('base64 and Data.Iterator handle empty, inline, invalid, and out-of-line slices',t=>{
  const {guest}=fixture(t)
  function decodeData(text,options=0) {
    return guest.call(guest.symbol('_$s10Foundation4DataV13base64Encoded7optionsACSgSSh_So27NSDataBase64DecodingOptionsVtcfC'),
      [...guest.pair(text),options]).slice(0,2)
  }
  assert.equal(guest.data(...decodeData('')).length,0)
  assert.equal(decodeData('!!')[1],0xf000000000000000n)
  assert.equal(decodeData('AQI=\n')[1],0xf000000000000000n)
  const iterator=guest.alloc(32),out=guest.alloc(8)
  const [meta]=guest.call(guest.symbol('_$s10Foundation4DataV8IteratorVMa'),{})
  function iterate([first,last],start=0){
    guest.call(guest.symbol('_$s10Foundation4DataV8IteratorV_2atAeC_SitcfC'),{0:first,1:last,2:start,8:iterator})
    const bytes=[]
    for(let i=0;i<64;i++) {
      guest.call(guest.symbol('_$sSt4next7ElementQzSgyFTj'),{0:meta,8:out,20:iterator})
      if(guest.byte(out+1))return bytes
      bytes.push(guest.byte(out))
    }
    assert.fail('iterator did not finish')
  }
  assert.deepEqual(iterate(decodeData('AQI=\n',1)),[1,2])
  const bytes=Uint8Array.from({length:24},(_,i)=>i)
  const pair=decodeData(Buffer.from(bytes).toString('base64'))
  assert.deepEqual(iterate(pair),[...bytes])
  assert.deepEqual(iterate([4n+(9n<<32n),pair[1]],4),[4,5,6,7,8])
})

test('renderers produce real scaled PNG pixels and self-contained two-page PDF streams',()=>{
  const renderer={x:0,y:0,width:8,height:4,scale:2}
  const rect={rect:[0,0,4,4],color:[0,73,255,1]}
  const png=decode(renderPNG(renderer,[rect]))
  assert.equal(png.width,16)
  assert.equal(png.height,8)
  assert.deepEqual([...png.data.slice(0,4)],[0,73,255,255])
  assert.deepEqual([...png.data.slice(-4)],[0,0,0,0])
  assert.throws(()=>renderPNG({...renderer,width:1e5},[]),/image size limit/)
  const text={text:'(test)',size:12,x:1,y:2,color:[16,16,16,1]}
  const bytes=renderPDF({x:0,y:0,width:300,height:400},[[rect],[text]])
  const pdf=new TextDecoder().decode(bytes)
  assert.ok(pdf.startsWith('%PDF-1.4'))
  assert.ok(pdf.includes('/Count 2'))
  assert.ok(pdf.includes('(\\(test\\)) Tj'))
  const index=Number(pdf.match(/startxref\n(\d+)/)[1])
  const lines=pdf.slice(index).split('\n')
  assert.equal(lines[0],'xref')
  for(let i=1;i<8;i++){
    const offset=Number(lines[i+2].slice(0,10))
    assert.ok(pdf.slice(offset).startsWith(i+' 0 obj\n'))
  }
})
