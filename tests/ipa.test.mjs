import test from 'node:test'
import assert from 'node:assert/strict'
import {strToU8,zipSync} from 'fflate'
import {encode} from 'fast-png'
import {arm64Fixture} from './arm64-fixture.mjs'
import {digest,maxArchive,unpackIPA} from '../runtime/ios/package.mjs'
import {checkPackage} from '../runtime/library.mjs'
import {BundleResources,encodedResource,resourcePath,ipaRules as ipa,stageName} from '../runtime/ios/resources.mjs'

const MiB=1024*1024
const directory='Payload/Démo.app/'
const program=arm64Fixture(words=>words(0x200,0xd65f03c0))
function info(exe='Sample',bundle='local.sample') {
  return strToU8(`<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
    <key>CFBundleExecutable</key><string>${exe}</string>
    <key>CFBundleIdentifier</key><string>${bundle}</string>
    <key>CFBundleDisplayName</key><string>${'Title'.repeat(15)}</string>
    <key>CFBundleShortVersionString</key><string>${'1'.repeat(32)}</string>
    <key>CFBundleVersion</key><string>${'2'.repeat(40)}</string>
    <key>MinimumOSVersion</key><string>16.0</string>
  </dict></plist>`)
}
function archive(exe='Sample',data=program,extras={}) {
  return zipSync({
    [directory+'Info.plist']:info(exe),
    [directory+exe]:data,
    ...extras,
  },{level:1})
}
test('device ZIPs require an explicit app filename and the same 128 MiB bound as IPAs',()=>{
  for(const name of ['Demo.app.zip','Folder/Démo-IOS-UNSIGNED.ZIP']) {
    assert.equal(checkPackage(name,maxArchive),'APP')
    assert.throws(()=>checkPackage(name,maxArchive+1),/128 MiB/)
  }
  for(const name of ['Demo.zip','Demo-iOS-Simulator.zip','Demo.apk.zip','Demoapp.zip','Demo.app.zip.tmp','.app.zip']) {
    assert.throws(()=>checkPackage(name,1),/Select an Android/)
  }
})
test('a zipped device app can have a root or Payload directory, while IPA layout stays strict',async()=>{
  const metadata=(platform='iphoneos',supported='iPhoneOS')=>strToU8(new TextDecoder().decode(info()).replace('</dict>',`
    <key>DTPlatformName</key><string>${platform}</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleSupportedPlatforms</key><array><string>${supported}</string></array></dict>`))
  const files=(dir,plist=metadata())=>({[dir+'Info.plist']:plist,[dir+'Sample']:program,[dir+'Help.txt']:strToU8('Hello')})
  const root='Démo.app/'
  const open=entries=>unpackIPA(zipSync(entries),undefined,'APP')
  const [a,b]=await Promise.all([open(files(root)),open(files(directory))])
  for(const {app,binary,resources} of [a,b]){
    assert.equal(app.hashes.appZip,app.revision)
    assert.equal(app.hashes.ipa,undefined)
    assert.equal(app.bundle,'local.sample')
    assert.deepEqual(binary,program)
    assert.deepEqual(resources,{'Help.txt':encodedResource(strToU8('Hello'))})
  }
  assert.notEqual(a.app.revision,b.app.revision)
  await assert.rejects(unpackIPA(zipSync(files(root))),/one main application/)
  for(const bad of [info(),metadata('iphonesimulator'),metadata('iphoneos','iPhoneSimulator')])
    await assert.rejects(open(files(root,bad)),/iOS device/)
  for(const entries of [files('wrap/'+root),files('..\\'+root),{...files(root),...files(directory)}])
    await assert.rejects(open(entries),/one main application/)
  assert.equal((await unpackIPA(archive())).app.bundle,'local.sample')
})
function universal() {
  const file=new Uint8Array(8192),v=new DataView(file.buffer)
  v.setUint32(0,0xcafebabe)
  v.setUint32(4,2)
  v.setUint32(8,0x01000007)
  v.setUint32(16,512)
  v.setUint32(20,512)
  file.fill(0x77,512,1024)
  v.setUint32(28,0x0100000c)
  v.setUint32(36,4096)
  v.setUint32(40,4096)
  file.set(program,4096)
  return file
}

test('concurrent imports keep complete universal inputs, IDs, hashes and resource maps separate',async()=>{
  const fat=universal(),data=strToU8('über')
  const archives=[archive('--My Local 42 Test--',fat,{
    [directory+'données/étiquette.txt']:data,
    [directory+'PlugIns/Other.app/Info.plist']:info(),
    [directory+'Frameworks/Extras.framework/Data.json']:data,
    [directory+'Assets.car']:new Uint8Array(),
    'Payload/Elsewhere.app/orphan.txt':data,
  }),archive('雪'),archive('A'.repeat(39)+'__B')]
  const before=archives.map(bytes=>bytes.slice())
  const [first,second,third]=await Promise.all(archives.map(bytes=>unpackIPA(bytes)))
  assert.deepEqual(archives,before)
  assert.equal(first.app.id,'my-local-42-test')
  assert.equal(first.app.title.length,64)
  assert.equal(first.app.version.length,24)
  assert.equal(first.app.build.length,32)
  assert.equal(first.app.minimum,'16.0')
  assert.equal(first.app.entry,'0x100000200')
  assert.deepEqual(first.binary,fat)
  assert.equal(first.binary.buffer.byteLength,fat.length)
  assert.deepEqual(first.resources,{'données/étiquette.txt':encodedResource(data)})
  const checksum=await digest(fat)
  assert.deepEqual(first.app.hashes,{
    ipa:await digest(before[0]),executable:checksum,program:checksum,
    resources:await digest(strToU8(JSON.stringify(first.resources))),
  })
  assert.deepEqual(second.binary,program)
  assert.equal(second.app.id,'ios-'+second.app.revision.slice(0,8))
  assert.deepEqual(second.resources,{})
  assert.equal(second.app.hashes.resources,undefined)
  assert.equal(third.app.id,'a'.repeat(39)+'-')
})

test('only a single main plist and matching executable may be selected',async()=>{
  const one=directory+'Info.plist'
  await assert.rejects(unpackIPA(zipSync({'Payload/.app/Info.plist':info()})),/one main application/)
  await assert.rejects(unpackIPA(zipSync({[one]:info(),'Payload/Other.app/Info.plist':info()})),/one main application/)
  await assert.rejects(unpackIPA(zipSync({[one]:info(),[directory+'Subdir/Sample']:program})),/No main executable/)
  for(const [exe,bundle] of [['','a'],['x/y','a'],['x\\y','a'],['App',''],['App','bad id'],['App','x'.repeat(256)]]) {
    await assert.rejects(unpackIPA(zipSync({[one]:info(exe,bundle)})),/Invalid application metadata/)
  }
  await assert.rejects(unpackIPA(archive('Sample',new Uint8Array())),/Oversized or empty IPA entry/)
  const bad=program.slice(),view=new DataView(bad.buffer)
  for(const [at,value] of [[16,4],[20,136],[144,0x2c],[148,24],[160,1]])view.setUint32(at,value,true)
  const bytes=archive('Sample',bad),original=bytes.slice()
  await assert.rejects(unpackIPA(bytes),/Encrypted iOS apps are unsupported/)
  assert.deepEqual(bytes,original)
})

test('icon selection tries the largest first, skips malformed images and preserves equal-size order',async()=>{
  function icon(red) {
    return encode({width:2,height:1,channels:4,data:Uint8Array.of(red,10,0,255,0,0,0,255)})
  }
  const first=icon(10),second=icon(20)
  assert.equal(first.length,second.length)
  const other=encode({width:8,height:8,channels:4,data:Uint8Array.from({length:256},(_,i)=>i)})
  assert.ok(other.length>first.length)
  const {icon:selected}=await unpackIPA(archive('Sample',program,{
    [directory+'aPpIcOn-alt.PNG']:first,
    [directory+'AppIcon-second.png']:second,
    [directory+'AppIcon-Large.png']:new Uint8Array(512),
    [directory+'sub/AppIcon.png']:other,
    [directory+'SomeImage.png']:other,
  }))
  assert.deepEqual(selected,first)
  const larger=await unpackIPA(archive('Sample',program,{
    [directory+'AppIcon.png']:first,
    [directory+'AppIcon2.png']:other,
  }))
  assert.deepEqual(larger.icon,other)
})

// Stage ZIP directory entries directly to cover exact policy limits without
// allocating a 192 MiB program or writing a large fixture into the checkout.
function selectInfo(size=100,duplicate=false) {
  return ipa.select_info(stageName(directory+'Info.plist'),size,50,8,duplicate)
}
function selectFile(name,size,duplicate=false) {
  return ipa.select_file(stageName(directory+name),size,size,0,duplicate)
}
function openPackage(codec=false) {
  ipa.begin_archive(maxArchive)
  assert.equal(selectInfo(),'info')
  ipa.finish_info()
  ipa.set_bundle(stageName('test.sample'))
  ipa.set_program(stageName('Sample'),codec)
}
test('archive, directory, metadata and program budgets have independent inclusive bounds',async()=>{
  assert.equal(maxArchive,128*MiB)
  await assert.rejects(unpackIPA({length:maxArchive+1}),/exceeds 128 MiB/)
  ipa.begin_archive(0)
  assert.equal(selectInfo(2*MiB),'info')
  assert.throws(()=>selectInfo(1,true),/Duplicate IPA entry/)
  ipa.begin_archive(0)
  assert.throws(()=>selectInfo(2*MiB+1),/Oversized or empty IPA entry/)
  ipa.begin_archive(0)
  const length=stageName('ignored.txt')
  for(let i=0;i<15000;i++)ipa.select_info(length,1,1,0,false)
  assert.throws(()=>ipa.select_info(length,1,1,0,false),/Too many entries/)
  openPackage()
  assert.equal(selectFile('Assets.car',192*MiB),'')
  assert.equal(selectFile('Sample',192*MiB),'program')
  assert.throws(()=>selectFile('AppIcon.png',1),/Oversized or empty IPA entry/)
  openPackage(true)
  assert.equal(selectFile('Assets.car',190*MiB),'catalog')
  assert.equal(selectFile('Sample',2*MiB),'program')
  assert.throws(()=>selectFile('Sample',1,true),/Duplicate IPA entry/)
  openPackage()
  assert.throws(()=>ipa.select_file(stageName(directory+'Sample'),1,2,0,false),/Oversized or empty IPA entry/)
})
test('loose PNG count and byte limits are independent of other data and the program',()=>{
  openPackage()
  assert.equal(selectFile('oversize.png',8*MiB+1),'')
  assert.equal(selectFile('empty.png',0),'')
  assert.equal(selectFile('first.PNG',8*MiB),'png')
  assert.equal(selectFile('second.png',8*MiB),'png')
  assert.equal(selectFile('overflow.png',100),'')
  assert.equal(selectFile('text.txt',4*MiB),'resource')
  assert.equal(selectFile('Sample',192*MiB),'program')
  openPackage()
  for(let i=0;i<256;i++)assert.equal(selectFile(i+'.png',100),'png')
  assert.equal(selectFile('extra.png',100),'')
  assert.throws(()=>selectFile('0.png',100,true),/Duplicate IPA resource/)
})
test('optional resources skip excess data and reject duplicates without consuming program bytes',()=>{
  openPackage()
  assert.equal(selectFile('oversize.txt',4*MiB+1),'')
  assert.equal(selectFile('empty.txt',0),'resource')
  assert.throws(()=>selectFile('empty.txt',0,true),/Duplicate IPA resource/)
  for(let i=0;i<4;i++)assert.equal(selectFile(i+'.txt',4*MiB),'resource')
  assert.equal(selectFile('extra.txt',1),'')
  assert.equal(selectFile('Sample',192*MiB),'program')
  ipa.finish_files()
})

test('resource policy checks UTF-16 length, file type and every case-insensitive directory component',()=>{
  for(const ext of ['json','GEOJSON','txt','Csv','xml','strings','StringsDict','md','js','CSS']) {
    assert.equal(resourcePath('fr.lproj/Sample.'+ext),true)
  }
  for(const start of ['','/','../','.invisible/','Directory//','fRaMeWorks/','pLuGiNs/','_CodeSIGNATURE/',
    'Other.APP/','lib.FrameWork/','Other.appex/','nul\0/','x\\/']) {
    const name=start?start+'sample.txt':'.hidden.txt'
    assert.equal(resourcePath(name),false,name)
  }
  assert.equal(resourcePath('📄'.repeat(510)+'.txt'),true)
  assert.equal(resourcePath('📄'.repeat(510)+'x.txt'),false)
  assert.equal(resourcePath('字'.repeat(1020)+'.txt'),true)
  assert.equal(resourcePath('ignored.plist'),false)
  assert.equal(resourcePath('x'.repeat(100000)+'.txt'),false)
})

test('bundle URLs encode each path segment and fall back through language and Base',()=>{
  const entries={'fr.lproj/Folder/Café #1?.txt':encodedResource(strToU8('fr')),'Base.lproj/Folder/Café #1?.txt':''}
  const bundle=new BundleResources(entries)
  const fr=bundle.resource('Café #1?','txt','Folder','fr_CA')
  assert.deepEqual(fr,{path:'/app/fr.lproj/Folder/Café #1?.txt',url:'file:///app/fr.lproj/Folder/Caf%C3%A9%20%231%3F.txt'})
  assert.deepEqual(bundle.read(fr.url),strToU8('fr'))
  assert.deepEqual(bundle.read(fr.path),strToU8('fr'))
  assert.match(bundle.resource('Café #1?','txt','Folder','ja-JP').path,/Base\.lproj/)
  entries['Folder/Café #1?.txt']=encodedResource(strToU8('root'))
  assert.equal(bundle.resource('Café #1?','txt','Folder','fr').path,'/app/Folder/Café #1?.txt')
  assert.equal(bundle.key('file:///app/foo%ZZ.txt'),undefined)
  assert.equal(bundle.key('file:///app/%2e%2e/file.txt'),undefined)
  assert.equal(bundle.contains('file:///application/file.txt'),false)
  assert.equal(bundle.contains('file:///app/not-found.txt'),true)
})
