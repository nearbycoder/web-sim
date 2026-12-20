import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {zipSync} from 'fflate'
import {apkFixture,androidXML,primary,stringTable} from './apk-fixture.mjs'
import {unpackAPK,primaryDex,dexProgram} from '../runtime/android/package.mjs'
import {digest} from '../runtime/digest.mjs'
import {checkPackage,attachCompanion,library} from '../runtime/library.mjs'
import {supportedPlatforms} from '../runtime/platforms.mjs'

test('Add, the worker and the local installer use the same Oil package policy',()=>{
  assert.ok(library.accepted().includes('.apk'))
  assert.ok(library.accepted().includes('.ipa'))
  assert.equal(checkPackage('Example.AsSeT.aPK',512*1024*1024),'APK')
  assert.equal(checkPackage('Sample.IpA',128*1024*1024),'IPA')
  assert.throws(()=>checkPackage('Sample.ipa',128*1024*1024+1),/128 MiB/)
  assert.throws(()=>checkPackage('Example.APK',512*1024*1024+1),/512 MiB/)
  for(const path of ['App.zip','App.apk.exe','apk','app.apks','app.aab','file.apk.bak','file']) {
    assert.throws(()=>checkPackage(path,0),/Select an Android/)
  }
  assert.equal(library.blob_name(''),'archive.ipa')
  assert.equal(library.blob_name('application/vnd.android.package-archive'),'archive.apk')
})

test('APK metadata reads both binary XML encodings, alias targets, SDK and intent filters',async()=>{
  for(const wide of [false,true]) {
    const bytes=apkFixture({wide},{'classes2.dex':primary,'lib/arm64-v8a/libdemo.so':primary,
      'META-INF/androidx.compose.runtime_runtime.version':primary})
    const hash=await digest(bytes)
    const {app,binary}=await unpackAPK(bytes)
    assert.equal(app.id,'apk-'+hash.slice(0,32))
    assert.equal(app.title,'Hello ✓')
    assert.deepEqual([app.version,app.build,app.minimum],['1.2.3','10','23'])
    assert.equal(app.bundle,'example.folds')
    assert.equal(app.landscapeOnly,true)
    assert.deepEqual(app.android,{activity:'example.folds.Start',target:35,permissions:['android.permission.POST_NOTIFICATIONS'],
      nativeLibraries:1,dexCount:2,internet:false,networkSecurityConfig:false,unity:false,compose:true,requiresSplits:false})
    assert.deepEqual(supportedPlatforms(app),['android'])
    assert.deepEqual(primaryDex(binary),primary)
    assert.equal(app.hashes.apk,hash)
    assert.equal(await digest(bytes),hash)
    assert.equal(await digest(binary),hash)
  }
  for(const flags of [{launch:false},{enabled:false}]) {
    const {app}=await unpackAPK(apkFixture(flags))
    assert.equal(app.android.activity,'')
    assert.match(library.apk_issue(false,1,false,false),/no launchable activity/)
  }
})

test('invalid archives reject cleanly, and native-only and split builds explain what is missing',async()=>{
  await assert.rejects(unpackAPK(zipSync({})),/AndroidManifest/)
  await assert.rejects(unpackAPK(apkFixture({split:true})),/base APK/)
  for(const packageName of ['a.','a.b/other','test..example','99.test','com.12bad']) {
    await assert.rejects(unpackAPK(apkFixture({packageName})),/application ID/)
  }
  const xml=androidXML()
  for(const bad of [xml.slice(0,4),xml.slice(0,xml.length-1),Buffer.from('<manifest/>')]) {
    await assert.rejects(unpackAPK(apkFixture({},{'AndroidManifest.xml':bad})),/Malformed/)
  }
  const damaged=Buffer.from(xml)
  damaged.writeUInt32LE(0xffffffff,36) // out-of-range first string
  await assert.rejects(unpackAPK(apkFixture({},{'AndroidManifest.xml':damaged})),/Malformed/)
  const archive=zipSync({'AndroidManifest.xml':androidXML({required:true}),'classes2.dex':primary})
  const {app}=await unpackAPK(archive)
  assert.equal(app.android.requiresSplits,true)
  assert.equal(app.android.dexCount,0)
  assert.match(library.apk_issue(true,0,false,true),/split packages/)
  assert.match(library.apk_issue(true,0,false,false),/no classes.dex/)
  assert.throws(()=>primaryDex(archive),/primary classes.dex/)
})

test('only a verified companion with the same bundle and release digest can replace DEX',async()=>{
  const {app}=await unpackAPK(apkFixture({},{'lib/arm64-v8a/libunity.so':primary}))
  assert.equal(app.android.unity,true)
  const release={id:'game',engine:'Unity',bundle:app.bundle,hashes:{'Android.apk':app.revision}}
  const runtime=()=>library.runtime_for(app.engine,app.companion?.engine||'',false)
  for(const difference of [{bundle:'another.app'},{id:'../other'},{hashes:{'Android.apk':'different'}},
    {engine:'IPA'},{platforms:['ios']}]) {
    attachCompanion(app,[{...release,...difference}])
    assert.equal(runtime(),'apk')
  }
  attachCompanion(app,[release])
  assert.deepEqual(app.companion,{id:'game',engine:'Unity'})
  assert.equal(runtime(),'unity')
  assert.deepEqual(supportedPlatforms(app),['android'])
  assert.equal(library.runtime_for('APK','Unity',true),'android')
  attachCompanion(app,[])
  assert.equal(runtime(),'apk')
  assert.equal(library.can_offer_reference('apk',true,false),false)
  assert.equal(library.can_offer_reference('apk',true,true),true)
  assert.equal(library.can_offer_reference('apk',false,true),false)
})

test('browser install worker keeps the whole APK, checks the digest and never requests the iOS codec',async t=>{
  let result
  const worker={}
  for(const [key,value] of Object.entries({self:worker,postMessage:data=>{result=structuredClone(data)},
    fetch:()=>{throw new Error('unexpected fetch')}})) {
    const previous=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{value,configurable:true})
    t.after(()=>{if(previous)Object.defineProperty(globalThis,key,previous);else delete globalThis[key]})
  }
  await import('../web/import-worker.mjs')
  const source=apkFixture()
  for(const file of [new File([source],'Test.APK'),new Blob([source],{type:'application/vnd.android.package-archive'})]) {
    await worker.onmessage({data:file})
    assert.equal(result.error,undefined)
    assert.equal(result.app.local,true)
    assert.equal(result.app.engine,'APK')
    const {program,app}=result
    assert.deepEqual(new Uint8Array(program),source)
    await worker.onmessage({data:{archive:program,sha256:app.hashes.apk}})
    assert.deepEqual(result.dex,primary)
    await worker.onmessage({data:{archive:program,sha256:'unexpected'}})
    assert.match(result.error,/changed/)
  }
})

const path=process.env.WEB_SIM_TEST_APK
test('the private Android test archive remains byte-identical through import and DEX extraction',{skip:!path},async()=>{
  const source=new Uint8Array(await readFile(path))
  const hash=await digest(source)
  const {app,binary}=await unpackAPK(source)
  assert.equal(app.hashes.apk,hash)
  assert.equal(app.engine,'APK')
  assert.deepEqual(supportedPlatforms(app),['android'])
  assert.ok(app.android.activity)
  const launch={}
  const dex=primaryDex(binary,launch)
  assert.ok(launch.resourceNames instanceof Map)
  assert.ok(launch.strings instanceof Map)
  assert.equal(new TextDecoder().decode(dex.slice(0,4)),'dex\n')
  assert.equal(await digest(source),hash)
  assert.equal(await digest(await readFile(path)),hash)
})


test('Oil expands application classes, aliases and default strings from dense, sparse and 16-bit resources',async()=>{
  for (const [name,expected] of [['Demo','example.folds.Demo'],['.App','example.folds.App'],['other.Start','other.Start']]) {
    for(const wide of [true,false])for (const flags of [0,1,2]) {
      const bytes=apkFixture({application:name,wide},{'resources.arsc':stringTable(flags,wide)})
      const before=await digest(bytes)
      const {app}=await unpackAPK(bytes)
      assert.equal(app.android.application,expected)
      const launch={strings:new Map()}
      assert.deepEqual(primaryDex(bytes,launch),primary)
      assert.equal(launch.application,expected)
      assert.deepEqual([...launch.strings],[
        [0x7f030000,'Hello ✓'],[0x7f030002,'Hello ✓'],[0x7f030003,'Fold 🌱'],[0x7f030006,''],
      ])
      assert.deepEqual(launch.resourceNames,new Map([
        [0x7f030000,['string','alias']],[0x7f030002,['string','greeting']],
        [0x7f030003,['string','leaf']],[0x7f030004,['string','cycle_a']],
        [0x7f030005,['string','cycle_b']],[0x7f030006,['string','blank']],
        [0x7f030007,['string','localized']],[0x7f040000,['mipmap','logo']],
        [0x7f050000,['style','App.Theme']],[0x7f060000,['color','accent']],
      ]))
      assert.equal(await digest(bytes),before)
    }
  }
})

test('launch can restore metadata from archives installed before the application field existed',()=>{
  const launch={resourceNames:new Map([[1,['old','stale']]])}
  assert.deepEqual(primaryDex(apkFixture({application:'.Old'}),launch),primary)
  assert.equal(launch.application,'example.folds.Old')
  assert.equal(launch.strings.size,0)
  assert.deepEqual(launch.resourceNames,new Map())
  const strings=launch.strings
  primaryDex(apkFixture({}, {'resources.arsc':stringTable(2,true,false)}),launch)
  assert.equal(launch.strings,strings)
  assert.equal(strings.get(0x7f030000),'Hello ✓')
  assert.deepEqual(launch.resourceNames,new Map())
  const broken=stringTable(2).subarray(0,-4)
  assert.throws(()=>primaryDex(apkFixture({}, {'resources.arsc':broken}),launch),/Malformed Android resource/)
})

test('launch rejects invalid package pointers, entry keys, complex sizes and overflowing type IDs',()=>{
  for(const damage of [
    (table,pkg)=>table.writeUInt32LE(0xffffffff,pkg+276),
    (table,pkg)=>table.writeUInt32LE(255,pkg+284),
    (table,pkg,entries)=>table.writeUInt32LE(0xffffffff,entries[0]+4),
    (table,pkg,entries)=>table.writeUInt32LE(0xffffffff,entries[3]+12),
    (table,pkg,entries)=>table.writeUInt16LE(0xffff,entries[4]),
  ]) {
    const table=stringTable()
    const pkg=12+table.readUInt32LE(16)
    const entries=[]
    for(let at=pkg+288;at<table.length;at+=table.readUInt32LE(at+4)) {
      if(table.readUInt16LE(at)===513)entries.push(at+table.readUInt32LE(at+16))
    }
    damage(table,pkg,entries)
    assert.throws(()=>primaryDex(apkFixture({}, {'resources.arsc':table}),{}),/Malformed Android resource/)
  }
})

test('resource IDs stay unsigned and sparse index 65535 is distinct from an absent offset',()=>{
  const table=stringTable(1)
  const pkg=12+table.readUInt32LE(16)
  // Add a second package with a different ID and the highest valid color
  // type/entry. Keep its compiled references local to the original package.
  const second=Buffer.from(table.subarray(pkg))
  second.writeUInt32LE(0xff,8)
  second.writeUInt32LE(251,284)
  let at=288
  while(at+second.readUInt32LE(at+4)<second.length)at+=second.readUInt32LE(at+4)
  second.writeUInt16LE(0xffff,at+second.readUInt16LE(at+2))
  const joined=Buffer.concat([table,second])
  joined.writeUInt32LE(joined.length,4)
  joined.writeUInt32LE(2,8)
  const launch={}
  primaryDex(apkFixture({}, {'resources.arsc':joined}),launch)
  assert.equal(launch.resourceNames.size,20)
  assert.deepEqual(launch.resourceNames.get(0xffffffff),['color','accent'])
  assert.deepEqual(launch.resourceNames.get(0x7f060000),['color','accent'])
  assert.equal(launch.resourceNames.has(0xffff0000),false)
  assert.equal(launch.strings.get(0xfffc0002),'Hello ✓')
})

test('launch rechecks Internet permission at SDK 35 and custom network configuration in binary XML',async()=>{
  for(const [options,internet,custom] of [
    [{},false,false],
    [{internet:{}},true,false],
    [{internet:{},namespace:false},false,false],
    [{internet:{maxSdkVersion:34}},false,false],
    [{internet:{maxSdkVersion:35},permissionTag:'uses-permission-sdk-23'},true,false],
    [{internet:{maxSdkVersion:'unknown'}},false,false],
    [{networkConfig:true},false,true],
    [{internet:{},networkConfig:true,renamed:true},true,true],
  ]) {
    for(const wide of [true,false]) {
      const source=apkFixture({...options,wide})
      const {app}=await unpackAPK(source)
      const launch={strings:new Map(),internet:!internet,networkSecurityConfig:!custom,permissions:['stale']}
      primaryDex(source,launch)
      for(const metadata of [app.android,launch]) {
        assert.equal(metadata.internet,internet)
        assert.equal(metadata.networkSecurityConfig,custom)
        assert.equal(metadata.permissions.includes('stale'),false)
        assert.equal(metadata.permissions.includes('android.permission.INTERNET'),!!options.internet)
      }
    }
  }
})

// Only the DEX header, string_ids and string_data_items are used for this
// optional hint. Short ASCII names encode their UTF-16 length in one byte.
function dexNames(...names) { return dexTable(names) }
function dexTable(names) {
  const header=Buffer.alloc(112+names.length*4)
  header.set(primary)
  header.writeUInt32LE(names.length,56)
  header.writeUInt32LE(112,60)
  let offset=header.length
  const items=names.sort().map((name,i)=>{
    header.writeUInt32LE(offset,112+i*4)
    const item=Buffer.concat([Buffer.from([name.length]),Buffer.from(name),Buffer.alloc(1)])
    offset+=item.length
    return item
  })
  header.writeUInt32LE(offset,32)
  header.writeUInt32LE(112,36)
  return Buffer.concat([header,...items])
}

function issuerHint(dex,options={internet:{}}) {
  const launch={}
  primaryDex(apkFixture(options,{'classes.dex':dex}),launch)
  return launch.needsIssuers
}

test('the optional issuer hint requires the exact sorted DEX name and an eligible manifest',()=>{
  const goal='getAcceptedIssuers'
  for(const names of [[goal],['before',goal],['last',goal],['after','before',goal,'later','next']]) {
    assert.equal(issuerHint(dexNames(...names)),true)
  }
  assert.equal(issuerHint(dexNames()),false)
  assert.equal(issuerHint(dexNames('getAcceptedIssuer',goal+'Extra','x'+goal)),false)
  assert.equal(issuerHint(dexNames(goal),{}),false)
  assert.equal(issuerHint(dexNames(goal),{internet:{},networkConfig:true}),false)
})

test('issuer metadata searches jumbo DEX string IDs beyond the 16-bit boundary',()=>{
  const names=Array.from({length:65827},(_,i)=>'a'+String(i).padStart(5,'0'))
  names.push('getAcceptedIssuers')
  const data=dexTable(names)
  assert.equal(issuerHint(data),true)
  data[data.length-2]++
  assert.equal(issuerHint(data),false)
})

test('a single image uses the linker when its ID tables exceed the eager reader',()=>{
  for(const [at,limit] of [[56,65536],[64,32768],[80,32768],[96,8192]]) {
    const data=dexNames('name')
    data.writeUInt32LE(limit,at)
    assert.deepEqual(dexProgram(apkFixture({}, {'classes.dex':data})),new Uint8Array(data))
    data.writeUInt32LE(limit+1,at)
    const archive=apkFixture({}, {'classes.dex':data})
    assert.deepEqual(dexProgram(archive),[new Uint8Array(data)])
    assert.deepEqual(primaryDex(archive),new Uint8Array(data))
  }
})

test('malformed DEX string tables disable the issuer hint without blocking extraction',()=>{
  for(const damage of [
    data=>data.writeUInt32LE(0,0),
    data=>data.writeUInt32LE(65537,56),
    data=>data.writeUInt32LE(0xffffffff,56),
    data=>data.writeUInt32LE(113,112),
    data=>data.writeUInt32LE(0xffffffff,60),
    data=>data.writeUInt32LE(0xffffffff,112),
    data=>data.writeUInt32LE(data.length-1,112),
    data=>data.writeUInt8(0,116),
    data=>data.writeUInt8(0x80,116),
    data=>data.writeUInt8(1,data.length-1),
  ]) {
    const data=dexNames('getAcceptedIssuers')
    damage(data)
    assert.equal(issuerHint(data),false)
  }
})

test('launch reads Android application flags and enabled widget declarations from the verified manifest',()=>{
  const widgets=[{name:'.W'},{name:'Other'},{name:'sample.Remote'},{name:'Disabled',enabled:false},
    {name:'EventOnly',metadata:false},{name:'NoUpdate',action:false},{name:'Invalid',resource:0}]
  for (const wide of [false,true]) {
    const appAttributes={debuggable:1,testOnly:1,vmSafeMode:1,largeHeap:1,allowBackup:0,usesCleartextTraffic:1,
      hasCode:0,supportsRtl:1,extractNativeLibs:0,hardwareAccelerated:0,multiArch:1}
    const verified={}
    primaryDex(apkFixture({wide,appAttributes,widgets}),verified)
    assert.deepEqual(verified.widgetProviders,['example.folds.W','example.folds.Other','sample.Remote'])
    const flags=verified.applicationFlags
    assert.equal(flags>>>0,flags)
    for(const bit of [2,64,256,16384,1048576,4194304,8388608,134217728,2147483648])assert.ok(flags&bit)
    for(const bit of [4,32768,268435456,536870912])assert.equal(flags&bit,0)
    assert.equal(verified.internet,false,'display flags cannot grant network access')
    primaryDex(apkFixture({wide,widgets,appAttributes,namespace:false}),verified)
    assert.deepEqual(verified.widgetProviders,[])
    assert.equal(verified.applicationFlags & (2|256|16384|1048576|4194304|134217728),0)
    for(const bit of [4,32768,268435456,536870912])assert.ok(verified.applicationFlags&bit)
    primaryDex(apkFixture({wide}),verified)
    assert.deepEqual(verified.widgetProviders,[])
  }
})
test('widget declaration count is bounded by the Android guest limit',()=>{
  const widgets=Array.from({length:128},(_,i)=>({name:'.W'+i}))
  const launch={}
  primaryDex(apkFixture({widgets}),launch)
  assert.equal(launch.widgetProviders.length,128)
  assert.throws(()=>primaryDex(apkFixture({widgets:[...widgets,{name:'Extra'}]}),{}))
})

