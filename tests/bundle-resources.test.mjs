import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { zipSync } from 'fflate'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { unpackIPA, digest } from '../runtime/ios/package.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
const encode=text=>new TextEncoder().encode(text)
const binary=arm64Fixture(words=>words(0x200,0xd65f03c0))
const catalog=encode('{"items":["one","two"]}')
const info=encode(`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Sample</string>
<key>CFBundleIdentifier</key><string>test.sample</string>
</dict></plist>`)
function sample() {
  return zipSync({
    'Payload/Sample.app/Info.plist':info,
    'Payload/Sample.app/Sample':binary,
    'Payload/Sample.app/Items/catalog 1.json':catalog,
    'Payload/Sample.app/fr.lproj/Label.txt':encode('Salutations'),
    'Payload/Sample.app/Base.lproj/Label.txt':encode('Greetings'),
    'Payload/Sample.app/PlugIns/Other.appex/ignored.json':encode('unrelated'),
    'Payload/Sample.app/.hidden.json':encode('hidden'),
    'Payload/Sample.app/ignored.dylib':encode('ignored'),
    'Payload/Sample.app/too-big.json':new Uint8Array(4*1024*1024+1),
  },{level:1})
}
test('bundle imports keep supported data separate from the executable and image catalog',async()=>{
  const ipa=sample(),hash=await digest(ipa)
  const imported=await unpackIPA(ipa)
  assert.equal(await digest(ipa),hash)
  assert.deepEqual(imported.binary,binary)
  assert.equal(imported.app.hashes.program,await digest(binary))
  assert.equal(imported.app.hashes.resources,await digest(encode(JSON.stringify(imported.resources))))
  assert.deepEqual(Object.keys(imported.resources).sort(),['Base.lproj/Label.txt','Items/catalog 1.json','fr.lproj/Label.txt'])
  assert.ok(!JSON.stringify(imported.app).includes('catalog 1.json'))
})

test('the local import worker sends the same read-only map without exposing it in the app catalog',async t=>{
  const source=sample(),worker={}
  let result
  const globals={
    self:worker,
    postMessage:data=>{result=structuredClone(data)},
    fetch:async path=>{
      assert.equal(path,'/lzfse.wasm')
      return new Response(await readFile('public/lzfse.wasm'))
    },
  }
  for(const [key,value] of Object.entries(globals)) {
    const old=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{value,configurable:true})
    t.after(()=>{
      if(old)Object.defineProperty(globalThis,key,old)
      else delete globalThis[key]
    })
  }
  await import('../web/import-worker.mjs')
  await worker.onmessage({data:new Blob([source])})
  const {resources}=await unpackIPA(source)
  assert.deepEqual(result.assets,{images:{},resources})
  assert.deepEqual(new Uint8Array(result.program),binary)
  assert.equal(result.app.hashes.resources,await digest(encode(JSON.stringify(resources))))
  assert.ok(!JSON.stringify(result.app).includes('catalog 1.json'))
})

test('NSBundle provides read-only local URLs and language fallback without adding writable files',async t=>{
  const {resources}=await unpackIPA(sample())
  const guest=new Views(uc,binary,{oil,resources,locale:'fr-CA',request:()=>assert.fail('No network')})
  t.after(()=>guest.close())
  const bundle=guest.sharedObject('NSBundle'),manager=guest.sharedObject('NSFileManager')
  const send=(obj,sel,...args)=>Number(guest.call(guest.symbol('_objc_msgSend'),[obj,guest.cstring(sel),...args])[0])
  const str=value=>guest.object('NSString',value)
  const url=send(bundle,'URLForResource:withExtension:subdirectory:',str('catalog 1'),str('json'),str('Items'))
  assert.equal(guest.property(url),'file:///app/Items/catalog%201.json')
  const path=send(bundle,'pathForResource:ofType:',str('Items/catalog 1'),str('json'))
  assert.equal(send(manager,'fileExistsAtPath:',path),1)
  const location=guest.alloc(8)
  guest.put(location,url)
  const [a,b]=guest.call(guest.symbol('_$s10Foundation4DataV10contentsOf7optionsAcA3URLVh_So20NSDataReadingOptionsVtKcfC'),
    {0:location,1:0,21:0})
  assert.deepEqual(guest.data(a,b),catalog)
  const result=guest.call(guest.symbol('_$s10Foundation4DataV5write2to7optionsyAA3URLV_So20NSDataWritingOptionsVtKF'),
    {0:location,1:0,2:a,3:b,21:0})
  assert.equal(guest.property(Number(result.at(-1))).code,513)
  assert.equal(send(manager,'removeItemAtURL:error:',url,0),0)
  assert.equal(guest.files.size,0)
  assert.deepEqual(guest.bundleResources.read(guest.property(url)),catalog)
  assert.equal(send(bundle,'URLForResource:withExtension:',str('../items'),str('json')),0)
  assert.equal(send(bundle,'URLForResource:withExtension:',str('absent'),str('txt')),0)
  assert.equal(guest.property(send(bundle,'pathForResource:ofType:',str('Label'),str('txt'))),'/app/fr.lproj/Label.txt')
  guest.options.locale='it-IT'
  assert.equal(guest.property(send(bundle,'pathForResource:ofType:',str('Label'),str('txt'))),'/app/Base.lproj/Label.txt')
})

const demo=process.env.WEB_SIM_TEST_DEMO_IPA
test('the offline guest reads its own catalog from More and can navigate back',
  {skip:!demo,timeout:30000},async t=>{
    const {app,binary,resources}=await unpackIPA(await readFile(demo))
    let external=0,reads=0
    const guest=new Views(uc,binary,{oil,resources,app,bundle:app.bundle,
      request:()=>{external++;return {error:-1009}}})
    t.after(()=>guest.close())
    const read=guest.bundleResources.read.bind(guest.bundleResources)
    guest.bundleResources.read=path=>{
      const bytes=read(path)
      if(bytes?.length)reads++
      return bytes
    }
    guest.launch(app.bundle)
    guest.advance()
    const elements=()=>guest.tree.flatMap(p=>p.elements)
    const demoButton=elements().find(e=>e.children?.some(c=>/^try demo$/i.test(c.text)))
    assert.ok(demoButton?.action)
    guest.activate(demoButton.action)
    const more=()=>elements().find(e=>e.accessibility==='More')
    assert.ok(more()?.action)
    guest.activate(more().action)
    const item=guest.menu?.elements.find(e=>e.children?.some(c=>c.text==='Connectors'))
    assert.ok(item?.action)
    guest.activate(item.action)
    assert.ok(reads>0&&guest.tree.some(p=>p.type==='McpRow'&&p.elements.length))
    guest.back()
    assert.ok(more())
    assert.equal(external,0)
    assert.equal(await digest(binary),app.hashes.program)
  })
