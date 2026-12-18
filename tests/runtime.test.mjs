import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp,readFile,rm,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync,spawnSync } from 'node:child_process'
import { zipSync,strToU8,unzipSync } from 'fflate'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { digest,unpackIPA } from '../runtime/ios/package.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { devices,metrics } from '../runtime/devices.mjs'

const core=await loadOil(await readFile('public/ios.wasm'))
test('every device has unique, reversible portrait, landscape and fold dimensions',()=>{
  assert.equal(new Set(devices.map(d=>d.id)).size,devices.length)
  for(const device of devices)for(const open of device.inner?[false,true]:[false]) {
    const a=metrics(device,open),b=metrics(device,open,true)
    assert.ok(a.px>0&&a.py>0&&a.width>a.left+a.right&&a.height>a.top+a.bottom)
    assert.deepEqual([a.px,a.py],[b.py,b.px])
    assert.equal(a.open,open)
  }
})
test('Oil computes aligned Swift field offsets and rejects bad alignment',()=>{
  const fields=[{size:1,mask:0},{size:16,mask:7},{size:4,mask:3}]
  assert.deepEqual(core.layout(fields,true),{size:44,alignment:8,offsets:[16,24,40]})
  assert.throws(()=>core.layout([{size:1,mask:5}],false),/invalid Swift/)
  assert.equal(core.layout([],false).size,0)
})
test('Oil validates page bounds before applying a bind',()=>{
  const memory=new Uint8Array(4096)
  const words=new BigUint64Array(memory.buffer)
  words[0]=1n<<63n
  const pages=[{offset:0,start:0,length:4096,bias:0}]
  assert.throws(()=>core.link(memory,pages,[],()=>1),/import ordinal/)
  assert.equal(words[0],1n<<63n)
  assert.deepEqual(core.link(memory,pages,[{name:'sample',addend:4}],()=>128),{binds:1,rebases:0})
  assert.equal(words[0],132n)
})
const compiler=['clang','ld64.lld'].every(c=>spawnSync(c,['--version']).status===0)
test('compile and run a second independent ARM64 program, retaining its complete signed bytes',{skip:!compiler},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'web-sim-test-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  await writeFile(join(dir,'Probe.c'),`extern void *objc_getClass(const char *);
    const char *message="Independent";
    int main(void) { return objc_getClass("NSString") && message[0]=='I' ? 42 : 1; }`)
  execFileSync('clang',['-target','arm64-apple-ios16','-Oz','-c','Probe.c','-o','Probe.o'],{cwd:dir})
  execFileSync('ld64.lld',['-arch','arm64','-platform_version','ios','16','16','-fixup_chains','-adhoc_codesign',
    '-undefined','dynamic_lookup','-o','Probe','Probe.o'],{cwd:dir})
  const program=await readFile(join(dir,'Probe'))
  const ipa=zipSync({'Payload/Probe.app/Probe':program,'Payload/Probe.app/Info.plist':strToU8(
    '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>Probe</string>'+
    '<key>CFBundleIdentifier</key><string>local.probe</string></dict></plist>')})
  const original=await digest(ipa)
  const {app,binary}=await unpackIPA(ipa)
  assert.equal(app.hashes.ipa,original)
  assert.ok(program.equals(binary))
  const guest=new Views(await MUnicorn(),binary,{oil:core})
  t.after(()=>guest.close())
  assert.equal(guest.launch()[0],42n)
  assert.ok(guest.image.signature)
  assert.ok(guest.stats().bindings>0&&guest.stats().rebases>0)
  assert.ok(program.equals(binary))
  assert.equal(await digest(ipa),original)
})
test('an optional local IPA stays byte-identical through import, linking and app launch',
  {skip:!process.env.WEB_SIM_TEST_IPA},async t=>{
    const ipa=await readFile(process.env.WEB_SIM_TEST_IPA)
    const hash=await digest(ipa)
    const {app,binary}=await unpackIPA(ipa,await readFile('public/lzfse.wasm'))
    const entry=Object.entries(unzipSync(ipa)).find(([,bytes])=>Buffer.from(bytes).equals(binary))
    assert.ok(entry)
    const guest=new Views(await MUnicorn(),binary,{oil:core,bundle:app.bundle})
    t.after(()=>guest.close())
    guest.launch(app.bundle)
    guest.advance()
    assert.ok(guest.tree.some(v=>v.elements.length))
    if(process.env.WEB_SIM_MATRIX==='1') {
      let count=0
      for(const device of devices.filter(d=>d.os==='ios')) {
        for(const open of device.inner?[false,true]:[false])for(const rotated of [false,true]) {
          const display=metrics(device,open,rotated)
          Object.assign(guest.options,{display,tablet:display.pad})
          guest.begin()
          guest.refresh()
          assert.ok(guest.tree.some(v=>v.elements.length),device.id+' has no visible elements')
          count++
        }
      }
      t.diagnostic('Rendered '+count+' iOS display, fold and orientation combinations')
    }
    assert.equal(await digest(ipa),hash)
    assert.equal(await digest(binary),app.hashes.executable)
    assert.deepEqual(binary,entry[1])
  })
