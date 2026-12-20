import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
function fixture(t) {
  const binary=arm64Fixture(words=>words(0x200,0xd65f03c0))
  const guest=new Views(uc,binary,{oil})
  t.after(()=>guest.close())
  return guest
}

test('Swift C-locale Double parsing returns the first unconsumed guest byte',t=>{
  const guest=fixture(t),dest=guest.alloc(8)
  function parse(text) {
    const source=guest.cstring(text)
    const [end]=guest.call(guest.symbol('__swift_stdlib_strtod_clocale'),[source,dest])
    if(!end)return null
    return [guest.view(dest,8).getFloat64(0,true),Number(end)-source]
  }
  assert.deepEqual(parse('-1.25e2x'),[-125,7])
  assert.deepEqual(parse('  +.5'),[.5,5])
  assert.deepEqual(parse('-0'),[-0,2])
  assert.deepEqual(parse('-Infinity'),[-Infinity,9])
  assert.deepEqual(parse('1e'),[1,1])
  assert.equal(parse('bad'),null)
})

test('String(format:) reads typed CVarArg values with bounds and no host varargs',t=>{
  const guest=fixture(t),args=guest.alloc(32+4*40)
  guest.put(args,0,3,4,9)
  guest.write(args+32,new Uint8Array(new Float64Array([1.25]).buffer))
  guest.put(args+56,guest.frameworkType('Sd'))
  guest.put(args+72,7)
  guest.put(args+96,guest.frameworkType('Si'))
  guest.write(args+112,new Uint8Array(new Float32Array([-0]).buffer))
  guest.put(args+136,guest.frameworkType('Sf'))
  guest.put(args+152,...guest.pair('guest'))
  guest.put(args+176,guest.frameworkType('SS'))
  function format(text) {
    const fn=guest.symbol('_$sSS10FoundationE6format_S2Sh_s7CVarArg_pdtcfC')
    return guest.swiftString(...guest.call(fn,[...guest.pair(text),args]))
  }
  assert.equal(format('%.2f %% %02d %.1f %@'),'1.25 % 07 -0.0 guest')
  assert.equal(format('%2$04X %1$+.2e'),'0007 +1.25e+00')
  assert.throws(()=>format('%5$d'),/Invalid format argument/)
  assert.throws(()=>format('%4097f'),/Invalid format argument/)
  assert.throws(()=>format('%.101f'),/Invalid format argument/)
  assert.throws(()=>format('%n'),/Unsupported format conversion/)
})

function messages(t, name='NSNumberFormatter') {
  const g=fixture(t)
  g.options.locale='en-US'
  const dispatch=g.symbol('_objc_msgSend')
  const raw=(obj,selector,...args)=>g.call(dispatch,[obj,g.cstring(selector),...args])[0]
  const receiver=g.object(name)
  const send=(selector,...args)=>Number(raw(receiver,selector,...args))
  if(name!=='NSNumber')assert.equal(send('init'),receiver)
  const val=(selector,...args)=>g.property(send(selector,...args))
  const string=value=>g.object('NSString',value)
  const box=value=>g.object('NSNumber',value)
  const format=value=>val('stringFromNumber:',box(value))
  const parse=value=>val('numberFromString:',string(value))
  return {g,raw,send,val,string,box,format,parse}
}

test('Formatter setters preserve zero, empty separators, digit limits and style defaults',t=>{
  const {g,send,val,string,box,format,parse}=messages(t)
  assert.equal(send('usesGroupingSeparator'),0)
  assert.equal(send('maximumIntegerDigits'),42)
  assert.equal(send('roundingMode'),4)
  send('setNumberStyle:',1)
  assert.equal(send('usesGroupingSeparator'),1)
  send('setMinimumFractionDigits:',2)
  send('setMaximumFractionDigits:',1)
  send('setGroupingSeparator:',string('🪙'))
  send('setDecimalSeparator:',string('·'))
  send('setNegativePrefix:',string('📉(\ud800'))
  send('setNegativeSuffix:',string(')\udfff'))
  send('setMultiplier:',box(2))
  const amount='📉(\ud8001🪙234·50)\udfff'
  assert.equal(format(-617.25),amount)
  assert.equal(parse(amount),-617.25)
  const prefix='🪙'.repeat(17000)
  send('setPositivePrefix:',string(prefix))
  assert.equal(parse(format(617.25)),617.25)
  assert.equal(val('positivePrefix'),prefix)
  send('setPositivePrefix:',0)
  send('setGroupingSeparator:',string(''))
  assert.equal(val('groupingSeparator'),'')
  assert.equal(format(617.25),'1234·50')
  send('setMultiplier:',box(0))
  assert.equal(val('multiplier'),0)
  assert.equal(format(9),'0·00')
  assert.equal(parse('12·3'),12.3)
  send('setMultiplier:',0)
  assert.equal(send('multiplier'),0)
  send('init')
  assert.equal(send('numberStyle'),0)
  send('setRoundingMode:',4)
  assert.equal(format(2.5),'2')
  send('setRoundingMode:',6)
  assert.equal(format(2.5),'3')
  send('setMinimumIntegerDigits:',30)
  send('setMinimumFractionDigits:',30)
  assert.equal(format(1),'0'.repeat(20)+'1.'+'0'.repeat(20))
  assert.equal(send('stringFromNumber:',0),0)
  assert.equal(g.property(send('localizedStringFromNumber:numberStyle:',string('3'),1)),'')
})

test('Formatter uses localized currency and percent parsing with a complete decimal match',t=>{
  const {g,send,val,string,format,parse}=messages(t)
  send('setNumberStyle:',2)
  for(const [tag,locale,currency] of [
    ['de_DE','de-DE','EUR'],['zh_Hant_HK','zh-Hant-HK','HKD'],['ja-JP','ja-JP','JPY'],
    ['en_US_POSIX','en-US','USD'],['invalid locale','en-US','USD'],
  ]) {
    send('setLocale:',g.object('NSLocale',tag))
    assert.equal(val('locale'),tag)
    const expected=new Intl.NumberFormat(locale,{style:'currency',currency}).format(1234)
    assert.equal(format(1234),expected)
    assert.equal(parse(expected),1234)
  }
  send('setLocale:',0)
  assert.equal(val('locale'),'en-US')
  send('setNumberStyle:',3)
  assert.equal(parse('\ufeff−.5e+2 %\u00a0'),-0.5)
  assert.equal(parse('12.5'),12.5)
  assert.equal(parse('-0%'),-0)
  for(const bad of ['','+','1e','2e-','1e309','0x10','Infinity','3%4','4.5.6']) {
    assert.equal(send('numberFromString:',string(bad)),0,bad)
  }
  assert.equal(send('numberFromString:',g.object('NSNumber',2)),0)
})

test('Spell-out and ordinal formats use bounded integer groups and rounded suffixes',t=>{
  const {send,format}=messages(t)
  send('setNumberStyle:',5)
  assert.equal(format(0),'zero')
  assert.equal(format(-123456789),'minus one hundred twenty-three million four hundred fifty-six thousand seven hundred eighty-nine')
  assert.equal(format(1001),'one thousand one')
  assert.equal(format(1e9),'1000000000')
  send('setNumberStyle:',6)
  for(const [value,expected] of [[1,'1st'],[-2,'-2nd'],[13,'13th'],[-112.5,'-112th'],[22.5,'23rd'],[Infinity,'Infinity']]) {
    assert.equal(format(value),expected)
  }
})

test('Byte count thresholds, optional units and exact signed totals survive full-width registers',t=>{
  const {send,val}=messages(t,'NSByteCountFormatter')
  const bytes=n=>val('stringFromByteCount:',n)
  assert.equal(bytes(0),'Zero bytes')
  send('setAllowedUnits:',4|8)
  assert.equal(bytes(0),'0 MB')
  assert.equal(bytes(1),'0 GB')
  assert.equal(bytes(2500000),'2.5 MB')
  send('setAllowedUnits:',128)
  assert.equal(bytes(1),'1 byte')
  send('setAllowedUnits:',0)
  send('setIncludesActualByteCount:',1)
  assert.equal(bytes((1n<<63n)-1n),'9.22 EB (9,223,372,036,854,775,807 bytes)')
  send('setCountStyle:',3)
  send('setZeroPadsFractionDigits:',1)
  assert.equal(bytes(1n<<63n),'-8.00 EB (-9,223,372,036,854,775,808 bytes)')
  assert.equal(bytes(1023),'1,023 bytes')
  assert.equal(bytes(1024),'1 KB (1,024 bytes)')
  send('setIncludesCount:',0)
  assert.equal(bytes(1024),'KB (1,024 bytes)')
  send('setIncludesUnit:',0)
  assert.equal(bytes(0),'')
  send('setIncludesActualByteCount:',0)
  assert.equal(bytes(1024),'')
  assert.equal(val('stringFromByteCount:countStyle:',1000,0),'1 KB')
})

test('NSNumber extended selectors preserve scalar ABI widths and truncated integer returns',t=>{
  const {g,send,raw,val,box}=messages(t,'NSNumber')
  assert.equal(val('numberWithUnsignedInt:',0x100000001n),1)
  assert.equal(val('numberWithUnsignedLongLong:',0x8000000000000000n),2**63)
  assert.equal(val('numberWithBool:',7),1)
  assert.equal(raw(box(-12.9),'longLongValue'),BigInt.asUintN(64,-12n))
  assert.equal(raw(box(2**63),'unsignedLongValue'),1n<<63n)
  g.reg('D0',0xffff_ffff_3fc0_0000n)
  const address=send('numberWithFloat:')
  assert.equal(g.property(address),1.5)
  // A nested guest.call restores the caller's SIMD registers on return.
  g.reg(0,address)
  g.reg(1,g.cstring('floatValue'))
  g.reg(30,g.returnAddress)
  g.run(g.symbol('_objc_msgSend'))
  assert.equal(g.reg('D0'),0x3fc00000n)
  assert.equal(g.property(Number(raw(address,'stringValue'))),'1.5')
})
