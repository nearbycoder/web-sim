import test from 'node:test'
import assert from 'node:assert/strict'
import {inspectImage,parseImage,selectArm64} from '../runtime/ios/image.mjs'
import {arm64Fixture} from './arm64-fixture.mjs'

const executable=()=>arm64Fixture(words=>words(0x200,0xd65f03c0))
const base=0x100000000
function write(bytes,at,...values) {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length)
  values.forEach((n,i)=>view.setUint32(at+4*i,n,true))
}
function universal(wide) {
  // Pass a view with a nonzero byteOffset and a non-ARM64 first slice.
  const bytes=new Uint8Array(8208).subarray(16),view=new DataView(bytes.buffer,16)
  view.setUint32(0,wide?0xcafebabf:0xcafebabe)
  view.setUint32(4,2)
  view.setUint32(8,0x01000007)
  const p=wide?40:28
  view.setUint32(p,0x0100000c)
  if(wide) {
    view.setBigUint64(p+8,4096n)
    view.setBigUint64(p+16,4096n)
  } else {
    view.setUint32(p+8,4096)
    view.setUint32(p+12,4096)
  }
  bytes.set(executable(),4096)
  return bytes
}

test('thin and FAT32/FAT64 inputs stay intact through selection and guest linking',()=>{
  const thin=executable()
  assert.equal(selectArm64(thin),thin)
  for(const bytes of [universal(false),universal(true)]) {
    const original=bytes.slice(),slice=selectArm64(bytes)
    assert.equal(slice.buffer,bytes.buffer)
    assert.deepEqual(slice,thin)
    const image=parseImage(bytes)
    assert.equal(image.entry,base+0x200)
    assert.deepEqual(image.image,thin)
    const linker={link(data){data[0]=0;return {binds:2,rebases:3}}}
    assert.equal(image.link(()=>{},linker)[0],0)
    assert.deepEqual([image.bindCount,image.rebaseCount],[2,3])
    assert.throws(()=>image.link(()=>{},linker),/already linked/)
    assert.deepEqual(bytes,original)
  }
})

test('universal selection rejects unsupported subtypes and out-of-range slices',()=>{
  const bytes=universal(true),view=new DataView(bytes.buffer,bytes.byteOffset)
  view.setUint32(44,2)
  assert.throws(()=>selectArm64(bytes),/no ARM64 slice/)
  view.setUint32(44,0)
  view.setBigUint64(48,0xffffffffffffffffn)
  assert.throws(()=>selectArm64(bytes),/Malformed ARM64/)
  assert.throws(()=>selectArm64(bytes.subarray(0,50)),/Malformed ARM64/)
  assert.throws(()=>selectArm64(new Uint8Array(3)),/Malformed ARM64/)
})

function withCommand(command,size,...fields) {
  const bytes=executable()
  write(bytes,16,4,112+size)
  write(bytes,144,command,size,...fields)
  return bytes
}
test('load commands reject encryption, non-iOS targets, invalid extents and legacy fixups',()=>{
  for(const command of [0x21,0x2c]) {
    assert.throws(()=>parseImage(withCommand(command,24,0,0,1)),/Encrypted iOS apps are unsupported/)
  }
  assert.throws(()=>parseImage(withCommand(0x32,24,7,0)),/does not target iOS hardware/)
  assert.throws(()=>parseImage(withCommand(0x2c,16)),/Malformed ARM64/)
  assert.throws(()=>parseImage(withCommand(0x1d,16,4095,2)),/Malformed ARM64/)
  assert.throws(()=>parseImage(withCommand(0x26,16,4096,1)),/Malformed ARM64/)
  assert.throws(()=>parseImage(withCommand(0xc,24,24)),/Malformed ARM64/)
  const bytes=executable()
  write(bytes,128,0x22)
  assert.throws(()=>parseImage(bytes),/Only chained fixups are supported/)
  write(bytes,4,0x01000007)
  assert.throws(()=>parseImage(bytes),/requires an ARM64 iOS executable/)
  const image=parseImage(executable())
  assert.equal(image.platform,undefined)
  assert.equal(image.signature,undefined)
})

test('segment, section and build metadata respect separate file and virtual extents',()=>{
  const bytes=executable()
  bytes.copyWithin(184,104,144)
  bytes.fill(0,104,184)
  write(bytes,16,4,216)
  write(bytes,36,152)
  write(bytes,96,1)
  bytes.set(new TextEncoder().encode('__text'),104)
  write(bytes,136,0x200,1,4,0,0x200)
  write(bytes,224,0x32,24,2,0x100000)
  const image=parseImage(bytes)
  assert.equal(image.minimum,0x100000)
  assert.equal(image.platform,2)
  assert.deepEqual(image.sections.get('__text'),{name:'__text',addr:base+0x200,size:4,offset:0x200,flags:0,stride:0})
  write(bytes,152,4095)
  assert.throws(()=>parseImage(bytes),/Malformed ARM64/)
  write(bytes,152,0)
  write(bytes,168,1)
  assert.equal(parseImage(bytes).sections.get('__text').offset,0)
  write(bytes,144,0xffffffff,0xffffffff)
  assert.throws(()=>parseImage(bytes),/Malformed ARM64/)
  write(bytes,64,192*1024*1024+1)
  assert.throws(()=>parseImage(bytes),/Malformed ARM64/)
})

function fixupFixture(format,kind=6) {
  // Both the header and name cross 64 KiB boundaries. Neither the table
  // nor the string pool has to be contiguous in the Oil workspace.
  const file=new Uint8Array(0x30000),start=0xfff0,name=0x1fffc
  file.set(executable())
  write(file,136,start,0x11000)
  write(file,start,0,28,80,name-start,1,format,0,1,8)
  write(file,start+36,24,4096+kind*65536,0,0,0,1+0x300*65536)
  write(file,start+80,1,format===2?-42:0)
  if(format===3)new DataView(file.buffer).setBigInt64(start+88,-4294967301n,true)
  file.set(new TextEncoder().encode('_example'),name)
  return file
}
test('chained imports preserve signed addends, page starts and pointer bias',()=>{
  for(const [format,addend] of [[1,0],[2,-42],[3,-4294967301]])for(const kind of [2,6]) {
    const image=parseImage(fixupFixture(format,kind))
    assert.deepEqual(image.imports,[{name:'_example',addend}])
    assert.deepEqual(image.chains,[{offset:0,start:0x300,length:4096,bias:kind===6?base:0}])
  }
})
test('dyld tables and pages must stay within the fixup command and file-backed segment',()=>{
  assert.throws(()=>parseImage(fixupFixture(4)),/Unsupported dyld import format/)
  assert.throws(()=>parseImage(fixupFixture(1,9)),/Unsupported chained ARM64 pointer format/)
  const bytes=fixupFixture(1),start=0xfff0
  write(bytes,start+36,22)
  assert.throws(()=>parseImage(bytes),/Unsupported chained ARM64 pointer format/)
  write(bytes,start+36,24)
  write(bytes,start+56,1+4092*65536)
  assert.throws(()=>parseImage(bytes),/Malformed ARM64/)
  write(bytes,start+56,1+65535*65536)
  assert.deepEqual(parseImage(bytes).chains,[])
  write(bytes,start+32,0x10fe0)
  assert.throws(()=>parseImage(bytes),/Unsupported chained ARM64 pointer format/)
  write(bytes,start+8,0x11000)
  assert.throws(()=>parseImage(bytes),/Unsupported dyld import format/)
})

test('installation validates the same load commands and chains without materializing a guest image',()=>{
  const bytes=fixupFixture(2)
  write(bytes,16,4,152)
  write(bytes,144,0xc,40,24)
  bytes.set(new TextEncoder().encode('Example.dylib'),168)
  assert.deepEqual(inspectImage(bytes),{entry:base+0x200,libraries:1,imports:1})
  assert.deepEqual(parseImage(bytes).libraries,['Example.dylib'])
  write(bytes,0xfff0+56,1+4092*65536)
  assert.throws(()=>inspectImage(bytes),/Malformed ARM64/)
  assert.throws(()=>inspectImage(withCommand(0x2c,24,0,0,1)),/Encrypted iOS apps are unsupported/)
  assert.deepEqual(inspectImage(executable()),{entry:base+0x200,libraries:0,imports:0})
})

test('64-bit chained imports retain low bits when an addend exceeds Number precision',()=>{
  const bytes=fixupFixture(3),view=new DataView(bytes.buffer)
  for(const value of [2n**63n-1n,2n**53n+1n,-(2n**53n)-1n,-(2n**63n)]) {
    view.setBigInt64(0xfff0+88,value,true)
    assert.deepEqual(parseImage(bytes).imports,[{name:'_example',addend:value}])
  }
})
