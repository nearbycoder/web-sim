import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import {loadOil} from '../runtime/ios/oil.mjs'
import {Views} from '../runtime/ios/views.mjs'
import {arm64Fixture} from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
const fromObjC='_$sSD10FoundationE36_unconditionallyBridgeFromObjectiveCySDyxq_GSo12NSDictionaryCSgFZ'
const toObjC='_$sSD10FoundationE19_bridgeToObjectiveCSo12NSDictionaryCyF'
function fixture(t) {
  const image=arm64Fixture(words=>words(0x200,0xd65f03c0))
  const guest=new Views(uc,image,{oil,request:()=>assert.fail('No network in a bridge fixture')})
  t.after(()=>guest.close())
  const hashable=guest.frameworkType('AnyHashable'),string=guest.frameworkType('SS')
  const any=guest.symbol('_$sypN')+8
  const call=(symbol,...args)=>Number(guest.call(guest.symbol(symbol),args)[0])
  const make=fields=>call(fromObjC,guest.object('NSDictionary',fields),hashable,any)
  const read=(value,key=hashable,item=any)=>guest.property(call(toObjC,value,key,item))
  const cast=(dest,src,from,to=string)=>call('_swift_dynamicCast',dest,src,from,to,6)
  return {guest,hashable,any,string,make,read,cast}
}

test('NSDictionary bridges erased String keys and Any values with native strides for guest iteration',t=>{
  const {guest,hashable,any,string,make,read,cast}=fixture(t)
  const fields=Object.fromEntries(Array.from({length:79},(_,i)=>['Sample '+i,'Simulated value '+i]))
  Object.assign(fields,{['__proto__']:'ordinary key',constructor:'type','🌗':'夜',empty:''})
  const table=make(fields),slots=2**guest.byte(table+32)
  assert.ok(slots>64)
  assert.equal(guest.sizeOf(hashable),40)
  assert.deepEqual({...read(table)},fields)
  const keys=guest.ptr(table+48),values=guest.ptr(table+56)
  const key=guest.alloc(40),value=guest.alloc(32),out=guest.alloc(16),result={}
  const copyKey=guest.ptr(guest.ptr(hashable-8)+16)
  const copyValue=guest.ptr(guest.ptr(string-8))
  for(let i=0;i<slots;i++) {
    if(!(guest.byte(table+64+(i>>3))&(1<<(i%8))))continue
    guest.call(copyKey,[key,keys+i*40,hashable])
    assert.equal(guest.ptr(key+24),string)
    assert.equal(guest.ptr(key+32),guest.symbol('_$sSSSHsWP'))
    assert.equal(cast(out,key,hashable),1)
    const name=guest.strAt(out)
    guest.call(copyValue,[value,values+i*32,string])
    guest.put(value+24,guest.ptr(values+i*32+24))
    assert.equal(cast(out,value,any),1)
    Object.defineProperty(result,name,{value:guest.strAt(out),enumerable:true})
  }
  assert.deepEqual(result,fields)
})

test('native and existential dictionary casts require every key and value to be a String',t=>{
  const {guest,any,string,make,read,cast}=fixture(t)
  const input=guest.alloc(32),out=guest.alloc(8)
  const strings=guest.frameworkType('SDyS2SG',0,8)
  for(const name of ['SDy[AnyHashable]ypG','SDys11AnyHashableVypG']) {
    const source=guest.frameworkType(name,0,8)
    for(const fields of [{},{alpha:'🌕',beta:'example'}]) {
      guest.put(input,make(fields),0,0,source)
      for(const from of [source,any]) {
        assert.equal(cast(out,input,from,strings),1)
        assert.deepEqual({...read(guest.ptr(out),string,string)},fields)
      }
    }
    for(const incompatible of [true,42,null,{},['sample']]) {
      const table=make({ok:'value',bad:incompatible})
      guest.put(input,table,0,0,source)
      const previous=guest.ptr(out)
      assert.equal(cast(out,input,source,strings),0)
      assert.equal(guest.ptr(out),previous)
    }
    const table=make({test:'value'}),keys=guest.ptr(table+48)
    const slot=guest.byte(table+64)&1?0:1
    guest.bridgeAny(keys+40*slot,100)
    guest.put(input,table,0,0,source)
    assert.equal(cast(out,input,source,strings),0)
  }
})

test('cookie-property dictionaries expose NSString keys, typed rawValue and Foundation dates',t=>{
  const {guest,any,read,cast}=fixture(t)
  const fields={Name:'Example',Path:'/',Secure:'TRUE',Expires:new Date('2036-01-01T00:00:00Z')}
  const object=guest.object('NSDictionary',fields)
  const date=guest.frameworkType('Date'),out=guest.alloc(16)
  for(const keyType of ['HTTPCookiePropertyKey','NSHTTPCookiePropertyKey']) {
    const meta=guest.frameworkType(keyType)
    assert.equal(guest.sizeOf(meta),8)
    const table=Number(guest.call(guest.symbol(fromObjC),[object,meta,any])[0])
    assert.deepEqual({...read(table,meta)},fields)
    assert.deepEqual({...guest.collection(table,'SDy['+keyType+']ypG')},fields)
    const slots=2**guest.byte(table+32),keys=guest.ptr(table+48),values=guest.ptr(table+56)
    let dates=0
    for(let i=0;i<slots;i++) {
      if(!(guest.byte(table+64+(i>>3))&(1<<(i%8))))continue
      const raw=guest.objects.get(guest.ptr(keys+8*i))
      assert.equal(raw.name,'NSString')
      guest.call(guest.symbol('_$sSY8rawValue03RawB0QzvgTj'),{0:meta,1:0,8:out,20:keys+8*i})
      assert.equal(guest.strAt(out),raw.value)
      const value=values+i*32
      assert.equal(cast(out,value,any,date),Number(raw.value==='Expires'))
      if(raw.value==='Expires') {
        const seconds=guest.view(out,8).getFloat64(0,true)+978307200
        assert.equal(seconds*1000,fields.Expires.getTime())
        guest.double(0,seconds)
        const pair=guest.call(guest.symbol('_$sSd11descriptionSSvg'))
        assert.equal(guest.swiftString(...pair),seconds+'.0')
        dates++
      }
    }
    assert.equal(dates,1)
  }
})
