import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
function fixture(t,options={}) {
  const guest=new Views(uc,arm64Fixture(put=>put(0x200,0xd65f03c0)),{oil,...options})
  t.after(()=>guest.close())
  const call=(name,...args)=>guest.call(guest.symbol(name),args)
  const send=(obj,selector,...args)=>Number(call('_objc_msgSend',obj,guest.cstring(selector),...args)[0])
  return {guest,call,send}
}

test('hosted layout constraints accept mixed NSArray storage without coercing boxed values',t=>{
  const {guest:g,send}=fixture(t)
  g.hostedClasses=new Map([[g.image.base,{name:'GuestScrollView'}]])
  const view=g.object('UIView')
  const first=send(view,'widthAnchor'),second=send(view,'heightAnchor')
  assert.equal(send(view,'widthAnchor'),first)
  const constraint=send(first,'constraintEqualToAnchor:',second)
  const boxed=g.property(constraint)
  assert.deepEqual(boxed,{first,second,relation:0,multiplier:1,constant:0,priority:1000})
  const cls=g.symbol('_OBJC_CLASS_$_NSLayoutConstraint')
  send(cls,'activateConstraints:',g.object('NSArray',[boxed,null,view,String(constraint)]))
  assert.equal(g.objects.get(constraint).active,undefined)
  assert.equal(g.objects.get(view).active,undefined)
  send(cls,'activateConstraints:',g.object('NSArray',[boxed,constraint]))
  assert.equal(g.objects.get(constraint).active,true)
  send(constraint,'setActive:',0)
  assert.equal(g.objects.get(constraint).active,false)
})

test('Objective-C small method lists distinguish relative selectors from selector references',t=>{
  const {guest:g}=fixture(t)
  const cls=g.alloc(48),ro=g.alloc(48),list=g.alloc(32),slot=g.alloc(8)
  const sel=g.cstring('relativeMethod:'),imp=g.alloc(8)
  g.put(cls+32,ro+3)
  g.put(ro+32,list)
  g.put(slot,sel)
  g.put32(list+4,1)
  g.put32(list+16,imp-(list+16))
  for(const direct of [true,false]){
    g.put32(list,direct?0xc000000c:0x8000000c)
    g.put32(list+8,(direct?sel:slot)-(list+8))
    assert.deepEqual(g.method(cls,'relativeMethod:'),{sel,imp})
    assert.equal(g.method(cls,'absent:'),undefined)
  }
  g.put32(list+4,4097)
  assert.throws(()=>g.method(cls,'relativeMethod:'),/Unsupported Objective-C method list/)
})

test('Swift String preserves inline and heap discriminators, UTF-8 offsets and signed distances',t=>{
  const {guest:g,call}=fixture(t)
  for(const s of ['', 'a'.repeat(15), 'é'.repeat(7)+'!', 'b'.repeat(16), '🪶'.repeat(7), '界'.repeat(25000)]) {
    const [a,b]=g.pair(s),n=Buffer.byteLength(s),ascii=n===s.length
    assert.equal(g.swiftString(a,b),s)
    if(n<=15)assert.equal(Number(b>>56n),(ascii?0xe0:0xa0)|n)
    else {
      const ptr=Number(b&0xffffffffffffn)
      assert.equal(a,BigInt(n)|(ascii?0xd000000000000000n:0x1000000000000000n))
      assert.equal(g.word(ptr+16),BigInt(n+1))
      assert.equal(g.word(ptr+24),a)
    }
  }
  assert.throws(()=>g.swiftString(4194305n,1n),/Unsupported Swift string storage/)
  const s='a\r\n👩‍💻e\u0301z',pair=g.pair(s),tape=g.stringIndices(s)
  assert.deepEqual(tape.chars,['a','\r\n','👩‍💻','e\u0301','z'])
  const index=i=>tape.at(i)
  assert.equal(index(3),14n<<16n|7n)
  assert.equal(tape.index(4n<<16n),-1)
  for(let i=0;i<=5;i++)assert.equal(tape.index(index(i)),i)
  assert.equal(call('_$sSS5countSivg',...pair)[0],5n)
  assert.equal(call('_$sSS9UTF16ViewV5countSivg',...pair)[0],BigInt(s.length))
  assert.equal(BigInt.asIntN(64,call('_$sSS8distance4from2toSiSS5IndexV_AEtF',index(4),index(1),...pair)[0]),-3n)
  const limited='_$sSS5index_8offsetBy07limitedC0SS5IndexVSgAE_SiAEtF'
  assert.deepEqual(call(limited,index(4),-3,index(2),...pair).slice(0,2),[0n,1n])
  assert.deepEqual(call(limited,index(4),-3,index(5),...pair).slice(0,2),[index(1),0n])
  assert.equal(g.swiftString(...call('_$sSS14_fromSubstringySSSshFZ',index(2),index(4),...pair)),'👩‍💻e\u0301')
  const iterator=g.alloc(32),next=g.symbol('_$sSS8IteratorV4nextSJSgyF')
  g.put(iterator,...pair,0,Buffer.byteLength(s))
  for(const c of tape.chars)assert.equal(g.swiftString(...g.call(next,{20:iterator})),c)
  assert.deepEqual(g.call(next,{20:iterator}).slice(0,2),[0n,0n])
})

test('character properties, folding and trimming respect Unicode and Swift scalar bounds',t=>{
  const {guest:g,call}=fixture(t)
  const hex=s=>call('_$sSJ13hexDigitValueSiSgvg',...g.pair(s)).slice(0,2)
  assert.deepEqual(hex('Ｆ'),[15n,0n])
  assert.deepEqual(hex('７'),[7n,0n])
  assert.deepEqual(hex('g'),[0n,1n])
  assert.deepEqual(hex('F\u0301'),[0n,1n])
  assert.equal(call('_$sSJ12isWhitespaceSbvg',...g.pair('\u202f'))[0],1n)
  assert.equal(call('_$sSJ8isLetterSbvg',...g.pair('字'))[0],1n)
  const value=g.alloc(16),set=g.alloc(8)
  g.put(value,...g.pair('..ＨÉlLo.後..'))
  g.put(set,g.object('NSCharacterSet','.'))
  const swift=(name,regs)=>g.swiftString(...g.call(g.symbol(name),{20:value,...regs}))
  assert.equal(swift('_$sSy10FoundationE18trimmingCharacters2inSSAA12CharacterSetV_tF',{0:set,1:g.frameworkType('SS')}),'ＨÉlLo.後')
  assert.equal(swift('_$sSy10FoundationE7folding7options6localeSSSo22NSStringCompareOptionsV_AA6LocaleVSgtF',{0:385}),'..hello.後..')
  const append=cp=>g.call(g.symbol('_$sSS17UnicodeScalarViewV6appendyys0A0O0B0VF'),{0:cp,20:value})
  append(0x1f340)
  assert.equal(g.strAt(value),'..ＨÉlLo.後..🍀')
  assert.throws(()=>append(0xd800),/Invalid Unicode scalar/)
})

test('Foundation regex options preserve UTF-16 origins and reject malformed or out-of-bounds inputs',t=>{
  const {guest:g,send}=fixture(t)
  const pattern=g.object('NSRegularExpression'),error=g.alloc(8)
  const compile=(s,flags=0)=>send(pattern,'initWithPattern:options:error:',g.object('NSString',s),flags,error)
  assert.equal(compile('a.b',1|4),pattern)
  const text=g.object('NSString','𐐀AxB a.b')
  const first=(start,n,flags=0)=>send(pattern,'firstMatchInString:options:range:',text,flags,start,n)
  assert.equal(first(2,7,4),0)
  const match=first(2,7)
  assert.equal(send(match,'numberOfRanges'),1)
  assert.equal(send(match,'range'),6)
  assert.throws(()=>first(2,8),/Invalid regular expression range/)
  assert.equal(compile('x'.repeat(4097)),0)
  assert.deepEqual(g.property(g.ptr(error)),{domain:'NSCocoaErrorDomain',code:2048})
})

test('NSCache replacement makes a key newest before applying both cost and count limits',t=>{
  const {guest:g,send}=fixture(t)
  const cache=g.object('NSCache'),key=s=>g.object('NSString',s)
  const put=(name,cost)=>{const value=g.object('NSObject');send(cache,'setObject:forKey:cost:',value,key(name),cost);return value}
  const get=name=>send(cache,'objectForKey:',key(name))
  send(cache,'setCountLimit:',2)
  send(cache,'setTotalCostLimit:',6)
  put('a',2)
  put('b',2)
  const a=put('a',1),c=put('c',5)
  assert.deepEqual([get('a'),get('b'),get('c')],[a,0,c])
  const d=put('d',2)
  assert.deepEqual([get('a'),get('c'),get('d')],[0,0,d])
  put('huge',7)
  assert.equal(g.objects.get(cache).entries.size,0)
})

test('URL paths distinguish relative strings, rooted URLs and malformed percent escapes',t=>{
  const {guest:g,send}=fixture(t)
  const source=g.alloc(8)
  function components(url) {
    g.put(source,g.object('NSURL',url))
    const [array]=g.call(g.symbol('_$s10Foundation3URLV14pathComponentsSaySSGvg'),{20:source})
    const ptr=Number(array)
    return Array.from({length:g.ptr(ptr+16)},(_,i)=>g.strAt(ptr+32+i*16))
  }
  assert.deepEqual(components('https://example.invalid/a%2Fb//%ZZ/c?#q'),['/','a/b','%ZZ','c'])
  assert.deepEqual(components('a%20b/c'),['a b','c'])
  const path=(s,selector)=>g.property(send(g.object('NSString',s),selector))
  assert.equal(path('/folder/file.txt///','lastPathComponent'),'file.txt')
  assert.equal(path('/folder/file.txt/','stringByDeletingLastPathComponent'),'/folder')
  assert.equal(path('/dir.1/.profile','pathExtension'),'profile')
  assert.equal(path('/dir.1/file','stringByDeletingPathExtension'),'/dir.1/file')
  assert.equal(path('/dir.1/file.txt','stringByDeletingPathExtension'),'/dir.1/file')
})

test('URLComponents preserves nil, empty and malformed queries and rejects oversized item lists',t=>{
  const {guest:g}=fixture(t)
  const source=g.alloc(8),parts=g.alloc(16)
  function query(s) {
    g.put(source,g.object('NSURL','https://example.invalid/'+s))
    g.call(g.symbol('_$s10Foundation13URLComponentsV3url23resolvingAgainstBaseURLACSgAA0G0Vh_SbtcfC'),{0:source,8:parts})
    return Number(g.call(g.symbol('_$s10Foundation13URLComponentsV10queryItemsSayAA12URLQueryItemVGSgvg'),{20:parts})[0])
  }
  assert.equal(query('#fragment'),0)
  const empty=query('?#fragment')
  assert.ok(empty)
  assert.equal(g.ptr(empty+16),0)
  assert.equal(query('?a=%zz'),0)
  const array=query('?a+b&=&key=one%3Dtwo')
  assert.equal(g.ptr(array+16),3)
  assert.equal(g.strAt(array+32),'a+b')
  assert.equal(g.word(array+56),0n)
  assert.notEqual(g.word(array+88),0n)
  assert.equal(g.strAt(array+112),'one=two')
  assert.throws(()=>query('?'+Array(8193).fill('a').join('&')),/Too many URL query items/)
})

test('date comparison handles signed zero and unordered values, and ISO options preserve minute offsets',t=>{
  const {guest:g,send,call}=fixture(t,{locale:'en-US',timeZone:'UTC'})
  const a=g.alloc(8),b=g.alloc(8)
  const compare=op=>call('_$s10Foundation4DateV'+op+'oiySbAC_ACtFZ',a,b)[0]
  g.put(a,0x8000000000000000n)
  g.put(b,0)
  assert.equal(compare('2ee'),1n)
  assert.equal(compare('1l'),0n)
  g.put(a,0x7ff8000000000001n)
  for(const op of ['2ee','1l','1g'])assert.equal(compare(op),0n)
  g.put(a,0xbff0000000000000n)
  assert.equal(compare('1l'),1n)
  const formatter=g.object('NSISO8601DateFormatter')
  const zone=g.object('NSTimeZone','Asia/Kathmandu'),date=g.object('NSDate',0.125)
  const format=flags=>g.property(send(formatter,'stringFromDate:timeZone:formatOptions:',date,zone,flags))
  assert.equal(format(1|2|16|32|64|256|512|1024|2048),'2001-01-01T05:45:00.125+05:45')
  assert.equal(format(1|2|16|32|64|128),'20010101 054500+0545')
  assert.equal(send(formatter,'dateFromString:',g.object('NSString','invalid')),0)
  const bytes=(n,style=0)=>g.property(send(g.object('NSByteCountFormatter'),'stringFromByteCount:countStyle:',n,style))
  assert.equal(bytes(0),'Zero bytes')
  assert.equal(bytes(-1),'-1 byte')
  assert.equal(bytes(1000),'1 KB')
  assert.equal(bytes(1000,1),'1,000 bytes')
  assert.equal(bytes(1n<<63n,3),'-8 EB')
})

test('Swift decimal parsing rounds halfway, sticky, subnormal and overflowing prefixes exactly',t=>{
  const {guest:g,call}=fixture(t),out=g.alloc(8)
  function parse(text,expected,consumed=text.length) {
    const input=g.cstring(text)
    const [end]=call('__swift_stdlib_strtod_clocale',input,out)
    assert.equal(Number(end)-input,consumed)
    assert.equal(g.view(out,8).getFloat64(0,true),expected)
  }
  const halfway='1.00000000000000011102230246251565404236316680908203125'
  parse(halfway,1)
  parse(halfway+'0'.repeat(900)+'1',1+Number.EPSILON)
  parse('2.4703282292062327e-324',0)
  parse('2.4703282292062328e-324',Number.MIN_VALUE)
  parse('1.7976931348623157e308',Number.MAX_VALUE)
  parse('1.7976931348623159e308',Infinity)
  parse('-9e-9999999',-0)
  parse(' \t+7.2e-!',7.2,6)
  parse('NAN(x_1)tail',NaN,8)
  parse('-inFinitY.',-Infinity,9)
})

test('Swift Double description keeps the shortest spelling, sign and exponent policy',t=>{
  const {guest:g}=fixture(t)
  function describe(n) {
    const bits=new BigUint64Array(new Float64Array([n]).buffer)[0]
    return g.swiftString(...g.call(g.symbol('_$sSd11descriptionSSvg'),{D0:bits}))
  }
  for(const [n,text] of [[-0,'-0.0'],[1,'1.0'],[1e-4,'0.0001'],[1e-5,'1e-05'],
    [1e16,'1e+16'],[Math.PI,'3.141592653589793'],[Number.MIN_VALUE,'5e-324'],
    [Number.MAX_VALUE,'1.7976931348623157e+308'],[-Infinity,'-inf'],[NaN,'nan']])
    assert.equal(describe(n),text)
})

test('CVarArg formatting keeps 64-bit words, rounds binary floats and counts UTF-16 field width',t=>{
  const {guest:g,call}=fixture(t),args=g.alloc(32+4*40)
  g.put(args,0,3,4,9)
  g.put(args+32,0xffffffffffffffffn,0,0,g.frameworkType('Si'))
  g.put(args+72,0x3ff4000000000000n,0,0,g.frameworkType('Sd'))
  g.put(args+112,0x3dcccccDn,0,0,g.frameworkType('Sf'))
  g.put(args+152,...g.pair('🙂'),0,g.frameworkType('SS'))
  const format=s=>g.swiftString(...call('_$sSS10FoundationE6format_S2Sh_s7CVarArg_pdtcfC',...g.pair(s),args))
  assert.equal(format('%1$hhd %1$llu %1$llX'),'-1 18446744073709551615 FFFFFFFFFFFFFFFF')
  assert.equal(format('%2$+.1f %3$.10f %4$4@'),'+1.3 0.1000000015   🙂')
  assert.equal(format('%2$010.2e'),'001.25e+00')
  assert.equal(format('界'.repeat(65536)),'界'.repeat(65536))
  assert.throws(()=>format('é'.repeat(65537)),/Formatting input exceeds limit/)
  assert.throws(()=>format('%1$4096d'.repeat(257)),/Formatted string exceeds limit/)
  g.put(args+16,1025)
  assert.throws(()=>format('%d'),/Formatting input exceeds limit/)
})

test('Dispatch preserves all 64 deadline bits and consumes a canceled waiter only once',t=>{
  const {guest:g,call}=fixture(t)
  const deadline=g.alloc(8),out=g.alloc(8),block=g.alloc(40)
  const timestamp=0xf123456789abcdefn
  g.call(g.symbol('_$s8Dispatch0A4TimeV17uptimeNanosecondsACs6UInt64V_tcfC'),{0:timestamp,8:deadline})
  assert.equal(g.call(g.symbol('_$s8Dispatch0A4TimeV17uptimeNanosecondss6UInt64Vvg'),{20:deadline})[0],timestamp)
  const delta=new BigUint64Array(new Float64Array([-0.5]).buffer)[0]
  g.call(g.symbol('_$s8Dispatch1poiyAA0A4TimeVAD_SdtF'),{0:deadline,8:out,D0:delta})
  assert.equal(g.word(out),timestamp-500000000n)
  const schedule='_$sSo17OS_dispatch_queueC8DispatchE10asyncAfter8deadline7executeyAC0D4TimeV_AC0D8WorkItemCtF'
  const item=call('_$s8Dispatch0A8WorkItemC5flags5blockAcA0abC5FlagsV_yyXBtcfc',0,block)[0]
  call(schedule,deadline,item)
  const waiter=g.waiters.at(-1)
  assert.equal(waiter.reason,'dispatch')
  assert.equal(waiter.block,block)
  g.call(g.symbol('_$s8Dispatch0A8WorkItemC6cancelyyFTj'),{20:item})
  assert.equal(g.resume(waiter),false)
  assert.equal(g.resume(waiter),false)
  assert.equal(g.waiters.length,0)
  assert.deepEqual(g.workQueue,[])
  call(schedule,deadline,item)
  assert.equal(g.waiters.length,0)
  g.bufferingProtocol=true
  call('_$sSo17OS_dispatch_queueC8DispatchE10asyncAfter8deadline3qos5flags7executeyAC0D4TimeV_AC0D3QoSVAC0D13WorkItemFlagsVyyXBtF',deadline,0,0,block)
  assert.deepEqual(g.workQueue,[block])
})

test('block copying checks descriptor size and Objective-C stores preserve tagged words',t=>{
  const {guest:g,call}=fixture(t)
  const block=g.alloc(40),descriptor=g.alloc(16),word=0xf123456789abcdefn
  g.put(block,g.symbol('__NSConcreteStackBlock'),0,g.image.entry,descriptor,word)
  g.put(descriptor,0,40)
  const copy=Number(call('__Block_copy',block)[0])
  assert.notEqual(copy,block)
  assert.deepEqual(g.read(copy,40),g.read(block,40))
  g.put(descriptor+8,31)
  assert.throws(()=>call('__Block_copy',block),/Invalid Swift block size/)
  g.put(descriptor+8,65537)
  assert.throws(()=>call('__Block_copy',block),/Invalid Swift block size/)
  assert.equal(call('_objc_storeWeak',descriptor,word)[0],word)
  assert.equal(call('_objc_loadWeakRetained',descriptor)[0],word)
  assert.equal(call('_objc_storeStrong',descriptor,word)[0],word)
  assert.equal(g.word(descriptor),word)
})

test('availability checks honor the first matching platform and bound the version list',t=>{
  const {guest:g,call}=fixture(t,{systemVersion:0x1a0000})
  const list=g.alloc(65*8),platform=g.image.platform||2
  const check=count=>call('__availability_version_check',count,list)[0]
  g.put32(list+8,platform)
  g.put32(list+12,0x1a0001)
  g.put32(list+16,platform)
  g.put32(list+20,0x190000)
  assert.equal(check(3),0n)
  g.put32(list+12,0x1a0000)
  assert.equal(check(3),1n)
  g.put32(list+8,0)
  g.put32(list+16,0)
  g.put32(list+64*8,platform)
  assert.equal(check(65),0n)
})

test('response register construction keeps headers private and rejects oversize bodies',t=>{
  const {guest:g,send}=fixture(t,{request:()=>assert.fail('Unexpected transport request')})
  const headers={'Content-Type':'text/plain'}
  const reply=g.responseArgs({url:new URL('https://example.invalid/path'),headers,cookies:['a=1','b=2'],status:200,body:'hé'})
  assert.equal(g.property(reply[2]).url,'https://example.invalid/path')
  assert.deepEqual(headers,{'Content-Type':'text/plain'})
  const header=name=>g.property(send(reply[2],'valueForHTTPHeaderField:',g.object('NSString',name)))
  assert.equal(header('SET-cookie'),'a=1, b=2')
  assert.equal(header('content-TYPE'),'text/plain')
  assert.equal(header('missing'),undefined)
  assert.equal(new TextDecoder().decode(g.data(reply[0],reply[1])),'hé')
  assert.throws(()=>g.responseArgs({body:new Uint8Array(4194305)}),/HTTP response exceeds 4 MiB/)
  const offline=g.responseArgs()
  assert.deepEqual(g.property(offline[20]),{domain:'NSURLErrorDomain',code:-1009})
})

test('directory listing filters nested and hidden entries and distinguishes folders from missing files',t=>{
  const root='file:///guest/Documents/'
  const files=[[root+'item',new Uint8Array([1,2]),5000],[root+'sub/',null],[root+'sub/nested',new Uint8Array(1)],[root+'.hidden',new Uint8Array(0)]]
  const {guest:g,send}=fixture(t,{storage:{files}})
  const manager=g.object('NSFileManager')
  const list=flags=>g.property(send(manager,'contentsOfDirectoryAtURL:includingPropertiesForKeys:options:error:',g.object('NSURL',root),0,flags,0)).map(ptr=>g.property(ptr))
  assert.deepEqual(list(0),[root+'item',root+'sub/',root+'.hidden'])
  assert.deepEqual(list(4),[root+'item',root+'sub/'])
  const src=g.alloc(8),out=g.alloc(8)
  const resource=path=>{
    g.put(src,g.object('NSURL',root+path))
    const regs=g.call(g.symbol('_$s10Foundation3URLV14resourceValues7forKeysAA011URLResourceD0VShySo16NSURLResourceKeyaG_tKF'),{8:out,20:src,21:0})
    return regs[8]?g.property(Number(regs[8])):g.property(g.ptr(out))
  }
  assert.deepEqual(resource('item'),{size:2,date:5000})
  assert.deepEqual(resource('sub/'),{size:undefined,date:undefined})
  assert.deepEqual(resource('missing'),{domain:'NSCocoaErrorDomain',code:260})
})

test('Objective-C singleton identity, bundle metadata and dictionary lookups stay private to a guest',t=>{
  const {guest:g,send}=fixture(t,{app:{title:'Example',version:'1.2',build:'23',bundle:'sample.app'},bundle:'override.example'})
  const first=g.sharedObject('ExampleManager',{seed:1})
  assert.equal(g.sharedObject('ExampleManager',{seed:2}),first)
  assert.deepEqual(g.property(first),{seed:1})
  assert.equal(g.objName(g.ptr(first)),'ExampleManager')
  assert.equal(g.objName(0),'nil')
  const bundle=send(g.symbol('_OBJC_CLASS_$_NSBundle'),'mainBundle')
  const info=g.property(send(bundle,'infoDictionary'))
  assert.deepEqual(info,{CFBundleIdentifier:'override.example',CFBundleDisplayName:'Example',CFBundleName:'Example',
    CFBundleShortVersionString:'1.2',CFBundleVersion:'23'})
  const key=s=>g.object('NSString',s)
  const dict=g.object('NSDictionary',{['__proto__']:'a value'})
  assert.equal(g.property(send(dict,'objectForKey:',key('__proto__'))),'a value')
  assert.equal(send(dict,'objectForKey:',key('constructor')),0)
  const {guest:other}=fixture(t)
  assert.equal(other.bundleInfo.CFBundleIdentifier,'local.app')
  assert.deepEqual(other.property(other.sharedObject('ExampleManager',{seed:3})),{seed:3})
  assert.equal(Object.keys(g).includes('foundation'),false)
})

test('collection capacity is checked before conversion and empty storage keeps the expected layout',t=>{
  const {guest:g,call}=fixture(t)
  const allocate='_$ss18_DictionaryStorageC8allocate8capacityAByxq_GSi_tFZ'
  const table=Number(call(allocate,3)[0])
  assert.equal(g.ptr(table+16),0)
  assert.equal(g.ptr(table+24),3)
  assert.equal(g.byte(table+32),2)
  assert.ok(g.freshCollections.has(table))
  for(const count of [65537,0xffffffffffffffffn])
    assert.throws(()=>call(allocate,count),/Large collections are unsupported/)
  assert.equal(g.word(g.emptyArray+8),0xffffffffffffffffn)
  assert.equal(g.ptr(g.emptyArray+24),1)
  assert.equal(g.word(g.emptyDict+8),0xffffffffffffffffn)
  assert.equal(g.ptr(g.emptyDict+24),0)
})

test('String.Index byte boundaries agree with UTF-8 for CRLF, accents, astral scalars and single surrogates',t=>{
  const {guest:g}=fixture(t)
  for(const s of ['\r\n', '𐐀𝘟🦤', 'a\u0301B','a\ud800b\udfff','🏳️‍🌈👍🏼お茶','\u0000a\u007f']) {
    const tape=g.stringIndices(s)
    let offset=0n
    for(let i=0;i<tape.chars.length;i++) {
      assert.equal(tape.at(i)>>16n,offset)
      assert.equal(tape.index(tape.at(i)),i)
      offset+=BigInt(Buffer.byteLength(tape.chars[i]))
    }
    assert.equal(tape.at(tape.chars.length)>>16n,offset)
  }
})

test('SecItem records snapshot app bytes, preserve existing keys and stay isolated on relaunch',t=>{
  const {guest:g,call}=fixture(t)
  const bytes=Uint8Array.of(3,1,4),query={kSecClass:'demo',kSecAttrService:'fixture',kSecValueData:bytes}
  const q=g.object('NSDictionary',query),slot=g.alloc(8)
  const status=(name,...args)=>Number(BigInt.asIntN(64,call(name,...args)[0]))
  assert.equal(status('_SecItemAdd',q),0)
  bytes.fill(0)
  assert.equal(status('_SecItemAdd',q),-25299)
  assert.equal(status('_SecItemAdd',g.object('NSDictionary',{})),-50)
  assert.equal(status('_SecItemCopyMatching',q,slot),0)
  assert.deepEqual(g.property(g.ptr(slot)),Uint8Array.of(3,1,4))
  assert.deepEqual([...g.keychain.keys()],['["demo","fixture",null]'])
  for(const restore of [false,true]) {
    const {guest:other,call:invoke}=fixture(t,restore?{storage:{keychain:structuredClone([...g.keychain])}}:{})
    const out=other.alloc(8),request=other.object('NSDictionary',query)
    const result=invoke('_SecItemCopyMatching',request,out)
    assert.equal(BigInt.asIntN(64,result[0]),restore?0n:-25300n)
    if(restore)assert.deepEqual(other.property(other.ptr(out)),Uint8Array.of(3,1,4))
    else assert.equal(other.ptr(out),0)
  }
  assert.equal(status('_SecItemDelete',q),0)
  assert.equal(status('_SecItemDelete',q),-25300)
  assert.equal(status('_SecItemCopyMatching',q,slot),-25300)
  assert.equal(g.ptr(slot),0)
})

test('Swift byte buffers enforce capacities, preserve base64 wrapping and keep random writes bounded',t=>{
  const {guest:g,call}=fixture(t)
  const data=Uint8Array.from({length:129},(_,i)=>i),pair=g.dataPair(data)
  const plain=Buffer.from(data).toString('base64')
  const encode='_$s10Foundation4DataV19base64EncodedString7optionsSSSo27NSDataBase64EncodingOptionsV_tF'
  for(const flag of [0,1,2,3,17,33,49,34]){
    const width=flag&1?64:flag&2?76:0,ending=(flag&48)===16?'\r':(flag&48)===32?'\n':'\r\n'
    const expected=width?plain.match(new RegExp('.{1,'+width+'}','g')).join(ending):plain
    assert.equal(g.swiftString(...call(encode,flag,...pair)),expected)
  }
  const block=g.alloc(65539)
  g.put8(block,65)
  g.put8(block+65538,66)
  assert.equal(call('_SecRandomCopyBytes',0,65537,block+1)[0],0n)
  assert.equal(g.byte(block),65)
  assert.equal(g.byte(block+65538),66)
  assert.equal(BigInt.asIntN(64,call('_SecRandomCopyBytes',0,1,0)[0]),-50n)
  assert.equal(BigInt.asIntN(64,call('_SecRandomCopyBytes',0,16777217,block)[0]),-50n)
  assert.throws(()=>call('_bzero',block,16777217),/buffer too large/)
  call('_bzero',block,65539)
  assert.ok(!g.read(block,65539).some(Boolean))
  const array='_$sSa28_allocateBufferUninitialized15minimumCapacitys06_ArrayB0VyxGSi_tFZ'
  const element=g.frameworkType('Si',0,8),a=Number(call(array,4,element)[0])
  assert.equal(g.allocations.get(a),64)
  assert.equal(g.ptr(a+16),0)
  assert.equal(g.ptr(a+24),9)
  assert.throws(()=>call(array,-1,element),/buffer too large/)
})

test('Swift String range search returns original UTF-8 indices for folded, bounded and regex searches',t=>{
  const {guest:g}=fixture(t)
  const name='_$sSy10FoundationE5range2of7optionsAB6localeSnySS5IndexVGSgqd___So22NSStringCompareOptionsVAiA6LocaleVSgtSyRd__lF'
  const input=g.alloc(16),needle=g.alloc(16),idx=n=>BigInt(n)*65536n+(n?7n:15n)
  g.put(input,...g.pair('🦊AaBéab'))
  const range=(key,options=0,a=0,b=0)=>{
    g.put(needle,...g.pair(key))
    return g.call(g.symbol(name),{0:needle,1:options,2:idx(a),3:idx(b),4:b?0:1,20:input}).slice(0,3)
  }
  assert.deepEqual(range('ab',1),[idx(5),idx(7),0n])
  assert.deepEqual(range('ab',13),[idx(9),idx(11),0n])
  assert.deepEqual(range('ab',9),[0n,0n,1n])
  assert.deepEqual(range('a+',1025,4,9),[idx(4),idx(6),0n])
  assert.deepEqual(range('é',8,7,11),[idx(7),idx(9),0n])
  assert.deepEqual(range('(',1024),[0n,0n,1n])
  assert.deepEqual(range('🦊',8),[idx(0),idx(4),0n])
})

test('Swift and bridged errors preserve payload, witness and signed domain code',t=>{
  const {guest:g,call}=fixture(t)
  const meta=g.frameworkType('SampleError',0,8),origin=g.alloc(8),out=g.alloc(24),slot=g.alloc(8)
  g.put(origin,0xfedcba9876543210n)
  const [error,payload]=call('_swift_allocError',meta,37,origin)
  assert.notEqual(Number(payload),origin)
  assert.equal(g.word(Number(payload)),g.word(origin))
  call('_swift_getErrorValue',error,slot,out)
  assert.equal(g.word(out),payload)
  assert.equal(g.ptr(out+8),meta)
  assert.equal(g.ptr(out+16),37)
  g.put(slot,error)
  assert.equal(call('_swift_dynamicCast',out,slot,meta,meta)[0],1n)
  assert.equal(g.word(out),g.word(origin))
  const bridged=g.object('NSError',{domain:'NSURLErrorDomain',code:-999})
  call('_swift_getErrorValue',bridged,slot,out)
  assert.equal(g.ptr(slot),bridged)
  assert.equal(g.ptr(out),slot)
  assert.equal(g.ptr(out+16),g.symbol('swift.NSError.Error'))
  g.call(g.symbol('_$s10Foundation21_BridgedStoredNSErrorPAAE4code4CodeQzvg'),{20:slot,8:out})
  assert.equal(BigInt.asIntN(64,g.word(out)),-999n)
  assert.equal(call('_swift_dynamicCast',out,slot,meta,g.frameworkType('URLError'))[0],1n)
  assert.equal(g.ptr(out),bridged)
})
