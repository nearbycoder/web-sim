import assert from 'node:assert/strict'
import {test} from 'node:test'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join,resolve} from 'node:path'
import {unzipSync,zipSync} from 'fflate'
import {digest} from '../runtime/digest.mjs'
import {primaryDex,readResourceFile,readResourceFont,readResourceXML,readDrawableXML,refreshResources} from '../runtime/android/package.mjs'
import {androidXML,apkFixture,primary,stringTable} from './apk-fixture.mjs'

const sdk=process.env.ANDROID_HOME||process.env.ANDROID_SDK_ROOT||resolve('.work/android-sdk')
const aapt=join(sdk,'build-tools/35.0.0/aapt2')
const jar=join(sdk,'platforms/android-35/android.jar')
const sdkTest={skip:existsSync(jar)&&existsSync(aapt)?false:'Requires Android SDK 35'}
const android='http://schemas.android.com/apk/res/android'

// Original structural font samples for the resource parser. They contain
// no renderable typeface or bytecode. TTC table offsets are file-relative.
function sfnt({offset=0,cff=false,os=true,weight=400,selection=0,flags=0}={}) {
  const tables={
    head:Buffer.alloc(54),maxp:Buffer.alloc(cff?6:32),cmap:Buffer.alloc(24),
    hhea:Buffer.alloc(36),hmtx:Buffer.alloc(4),
  }
  tables.head.writeUInt32BE(0x10000)
  tables.head.writeUInt32BE(0x5f0f3cf5,12)
  tables.head.writeUInt16BE(flags,44)
  tables.maxp.writeUInt32BE(cff?0x5000:0x10000)
  tables.maxp.writeUInt16BE(1,4)
  tables.cmap.writeUInt16BE(1,2)
  tables.cmap.writeUInt32BE(12,8)
  tables.cmap.writeUInt16BE(6,12)
  tables.cmap.writeUInt16BE(12,14)
  if(os) {
    const os2=tables['OS/2']=Buffer.alloc(96)
    os2.writeUInt16BE(4)
    os2.writeUInt16BE(weight,4)
    os2.writeUInt16BE(selection,62)
  }
  if(cff)tables['CFF ']=Buffer.from([1,0,4,4])
  else { tables.glyf=Buffer.alloc(12); tables.loca=Buffer.from([0,0,0,6]) }
  const tags=Object.keys(tables).sort()
  const directory=Buffer.alloc(12+tags.length*16)
  directory.writeUInt32BE(cff?0x4f54544f:0x10000)
  directory.writeUInt16BE(tags.length,4)
  const parts=[directory]
  let next=offset+directory.length
  for(const [i,tag] of tags.entries()) {
    const pos=12+i*16
    const data=tables[tag],padding=Buffer.alloc((-data.length)&3)
    directory.write(tag,pos)
    directory.writeUInt32BE(next,pos+8)
    directory.writeUInt32BE(data.length,pos+12)
    parts.push(data,padding)
    next+=data.length+padding.length
  }
  return Buffer.concat(parts)
}

function collection(version=1) {
  const header=Buffer.alloc(version===1?20:32)
  const first=sfnt({offset:header.length,os:false,flags:3})
  const second=sfnt({offset:header.length+first.length,cff:true,weight:350,selection:512})
  header.write('ttcf')
  header.writeUInt32BE(version*65536,4)
  header.writeUInt32BE(2,8)
  header.writeUInt32BE(header.length,12)
  header.writeUInt32BE(header.length+first.length,16)
  return Buffer.concat([header,first,second])
}

let sample
function fixture() {
  if(sample)return sample
  const tmp=mkdtempSync(join(tmpdir(),'web-sim-res-'))
  function file(path,text) {
    mkdirSync(dirname(join(tmp,path)),{recursive:true})
    writeFileSync(join(tmp,path),text)
  }
  try {
    file('AndroidManifest.xml',`<manifest xmlns:android="${android}" package="example.values">
      <application android:label="@string/title"/></manifest>`)
    file('res/values/data.xml',`<resources>
      <string name="title">Hello héllo</string><string name="alias">@string/title</string>
      <color name="accent">#ff11cc33</color><integer name="amount">-7</integer>
      <integer name="versioned">1</integer><bool name="enabled">true</bool>
      <dimen name="spacing">12dp</dimen><fraction name="ratio">25%</fraction>
      <item type="drawable" name="via">@drawable/marker</item>
      <item type="font" name="alias_face">@font/regular</item>
      <attr name="text" format="string"/><style name="Theme"><item name="text">Title</item></style>
    </resources>`)
    file('res/values-night/data.xml','<resources><color name="accent">#ff443322</color><string name="title">Dark title</string></resources>')
    for(const version of [31,36])
      file('res/values-v'+version+'/data.xml','<resources><integer name="versioned">'+version+'</integer></resources>')
    file('res/drawable/marker.xml',`<vector xmlns:android="${android}" android:width="24dp" android:height="18dp"
      android:viewportWidth="24" android:viewportHeight="18">
      <group android:name="handle" android:rotation="45">
        <clip-path android:pathData="M0,0 L24,0 L24,18 Z"/>
        <path android:fillColor="@color/accent" android:pathData="M2,4 L8,15 L20,3 Z"/>
      </group>
      <path android:fillColor="#ff0088ff" android:pathData="M1,2 L8,5 Z"/>
    </vector>`)
    for(const dpi of ['mdpi','xhdpi','xxxhdpi']) {
      file('res/drawable-'+dpi+'/badge.xml',`<shape xmlns:android="${android}"><solid android:color="@color/accent"/></shape>`)
    }
    file('res/layout/card.xml',`<TextView xmlns:android="${android}" xmlns:app="http://schemas.android.com/apk/res-auto"
      android:layout_width="wrap_content" android:layout_height="match_parent"
      android:text="@string/title" app:text="secondary" style="@style/Theme"/>`)
    file('res/font/regular.ttf',sfnt({weight:425,flags:3}))
    file('res/font/display.otf',sfnt({cff:true,weight:600,selection:1}))
    file('res/font/pair.ttc',collection())
    file('res/font/family.xml',`<font-family xmlns:android="${android}">
      <font android:font="@font/regular" android:fontWeight="425"/>
      <font android:font="@font/pair" android:ttcIndex="1"/>
    </font-family>`)
    file('res/xml/data.xml','<settings><entry key="A">before<child/>after</entry></settings>')
    execFileSync(aapt,['compile','--dir','res','-o','res.zip'],{cwd:tmp})
    execFileSync(aapt,['link','-I',jar,'--manifest','AndroidManifest.xml','--min-sdk-version','23',
      '--target-sdk-version','35','-o','compiled.apk','res.zip'],{cwd:tmp})
    const files=unzipSync(readFileSync(join(tmp,'compiled.apk')))
    const bytes=zipSync({...files,'classes.dex':primary},{level:1})
    const launch={}
    primaryDex(bytes,launch)
    const ids=new Map([...launch.resourceNames].map(([id,[kind,name]])=>[kind+'/'+name,id]))
    function id(name) { assert.ok(ids.has(name),name); return ids.get(name) }
    return sample={bytes,files,launch,id}
  } finally { rmSync(tmp,{recursive:true,force:true}) }
}


test('scalar table preserves typed bits, compact values and aliases without turning files into labels',()=>{
  for(const flags of [0,1,2])for(const wide of [false,true]) {
    const launch={resourceValues:new Map([[1,{type:3,string:'stale'}]])}
    const bytes=apkFixture({},{'resources.arsc':stringTable(flags,wide)})
    primaryDex(bytes,launch)
    const {strings,resourceValues:items}=launch
    assert.ok(items instanceof Map)
    assert.ok(!items.has(1))
    assert.deepEqual(items.get(0x7f030000),{type:1,data:0x7f030002,density:0})
    assert.deepEqual(items.get(0x7f030002),{type:3,data:0,density:0,string:'Hello ✓'})
    assert.deepEqual(items.get(0x7f030003),{type:3,data:1,density:0,string:'Fold 🌱'})
    assert.deepEqual(items.get(0x7f060000),{type:28,data:0xff3344cc,density:0})
    assert.equal(items.get(0x7f030006).string,'')
    assert.ok(!items.has(0x7f030007)) // localized-only
    assert.ok(!items.has(0x7f050000)) // complex style
    assert.ok(!strings.has(0x7f040000))
    assert.equal(strings.get(0x7f030000),'Hello ✓')
    assert.equal(readResourceFile(bytes,launch,0x7f030004),undefined) // alias cycle
  }
})

test('SDK 35 resource selection respects API level, density, dark mode and typed values',sdkTest,()=>{
  const {id,bytes,launch}=fixture()
  const value=name=>launch.resourceValues.get(id(name))
  assert.equal(value('string/title').string,'Hello héllo')
  assert.deepEqual(value('integer/amount'),{type:16,data:0xfffffff9,density:0})
  assert.deepEqual(value('integer/versioned'),{type:16,data:31,density:0})
  assert.deepEqual(value('color/accent'),{type:28,data:0xff11cc33,density:0})
  assert.deepEqual(value('bool/enabled'),{type:18,data:0xffffffff,density:0})
  assert.deepEqual(value('dimen/spacing'),{type:5,data:12*256+1,density:0})
  assert.deepEqual(value('fraction/ratio'),{type:6,data:0x20000030,density:0})
  assert.deepEqual(value('drawable/via'),{type:1,data:id('drawable/marker'),density:0})
  assert.equal(value('drawable/badge').density,160)
  assert.equal(value('style/Theme'),undefined)
  assert.equal(value('attr/text'),undefined)
  const alt={density:320,dark:true}
  primaryDex(bytes,alt)
  assert.equal(alt.resourceValues.get(id('drawable/badge')).density,320)
  assert.equal(alt.resourceValues.get(id('color/accent')).data,0xff443322)
  assert.equal(value('color/accent').data,0xff11cc33)
})

test('SDK vectors preserve names, typed dimensions, references, original path text and paint order',sdkTest,async()=>{
  const {id,bytes,files,launch}=fixture()
  const before=await digest(bytes)
  const vector=readDrawableXML(bytes,launch,id('drawable/via'))
  assert.equal(vector.name,'vector')
  assert.deepEqual(vector.attributeList.map(a=>a.name),['height','width','viewportWidth','viewportHeight'])
  assert.deepEqual(vector.attributes.width,
    {name:'width',type:5,data:24*256+1,namespace:android,resourceId:16843097})
  assert.equal(vector.attributes.viewportWidth.type,4)
  assert.equal(vector.attributes.viewportWidth.data,0x41c00000)
  assert.deepEqual(vector.children.map(c=>c.name),['group','path'])
  const [group,tail]=vector.children
  assert.deepEqual(group.children.map(c=>c.name),['clip-path','path'])
  assert.equal(group.attributes.name.string,'handle')
  assert.equal(group.children[1].attributes.fillColor.data,id('color/accent'))
  assert.equal(group.children[1].attributes.pathData.string,'M2,4 L8,15 L20,3 Z')
  assert.equal(tail.attributes.fillColor.data,0xff0088ff)
  const file=readResourceFile(bytes,launch,id('drawable/via'))
  assert.deepEqual(file,files['res/drawable/marker.xml'])
  file.fill(0)
  vector.children.length=0
  assert.equal(readDrawableXML(bytes,launch,id('drawable/marker')).children.length,2)
  assert.equal(await digest(bytes),before)
})

test('layout namespaces, resource map, style index and mixed CDATA/children retain stream order',sdkTest,()=>{
  const {id,bytes,launch}=fixture()
  const card=readResourceXML(bytes,launch,id('layout/card'))
  assert.equal(card.name,'TextView')
  assert.equal(card.attributes.layout_height.data,0xffffffff)
  assert.equal(card.attributeList[card.styleIndex-1].data,id('style/Theme'))
  const [label,local]=card.attributeList.filter(a=>a.name==='text')
  assert.equal(label.namespace,android)
  assert.equal(label.data,id('string/title'))
  assert.equal(local.namespace,'http://schemas.android.com/apk/res-auto')
  assert.equal(local.resourceId,id('attr/text'))
  assert.equal(local.string,'secondary')
  assert.equal(local.raw,'secondary')
  const tag=readResourceXML(bytes,launch,id('xml/data')).children[0]
  assert.equal(tag.name,'entry')
  assert.equal(tag.attributes.key.string,'A')
  assert.deepEqual(tag.children.map(n=>n.text??n.name),['before','child','after'])
  assert.equal(readDrawableXML(bytes,launch,id('layout/card')),undefined)
})

function lookup(path='res/a.xml',kind='drawable') {
  return {resourceNames:new Map([[1,[kind,'test']]]),resourceValues:new Map([[1,{type:3,data:0,string:path}]])}
}
test('ZIP members are read only for an exact safe path reached through a bounded resource reference chain',()=>{
  for(const wide of [false,true])for(const level of [0,1]) {
    const xml=androidXML({wide})
    const bytes=Buffer.from(zipSync({'res/a.xml':xml},{level}))
    const launch=lookup()
    for(let i=2;i<=34;i++)launch.resourceValues.set(i,{type:i%2?1:7,data:i-1})
    assert.equal(readDrawableXML(bytes,launch,33).name,'manifest')
    assert.equal(readResourceFile(bytes,launch,34),undefined)
    assert.equal(readResourceFile(bytes,launch,2**32+1),undefined)
    assert.equal(readResourceFile(bytes,launch,99),undefined)
    assert.equal(readResourceXML(bytes,lookup('res/a.xml','string'),1),undefined)
    const extracted=readResourceFile(bytes,launch,1)
    assert.deepEqual(Buffer.from(extracted),xml)
    extracted.fill(0)
    assert.deepEqual(Buffer.from(readResourceFile(bytes,launch,1)),xml)
  }
  for(const name of ['../res/a.xml','/res/a.xml','res/../app.xml','res/x//a.xml','res/.data/a.xml',
    'res/a\\b.xml','res/a%2Fb.xml','res/a:b.xml','res/x.xml?raw','assets/a.xml','res/a.png']) {
    const bytes=zipSync({[name]:androidXML()})
    assert.equal(readResourceFile(bytes,lookup(name),1),undefined,name)
  }
})

test('XML rejects invalid chunks, oversized attributes and mismatched names and recovers on the next file',()=>{
  const xml=androidXML()
  const first=8+xml.readUInt32LE(12)
  const tagEnd=first+xml.readUInt32LE(first+4)
  const edits=[
    damaged=>damaged.writeUInt32LE(1,4),
    damaged=>damaged.writeUInt32LE(0xffffffff,first+20),
    damaged=>damaged.writeUInt16LE(257,first+28),
    damaged=>damaged.writeUInt16LE(8,first+26),
    damaged=>damaged.writeUInt16LE(0xffff,first+36+12),
    damaged=>damaged.writeUInt32LE(0,tagEnd+4),
    damaged=>damaged.writeUInt32LE(0xffffffff,damaged.length-4),
  ]
  for(const damage of edits) {
    const damaged=Buffer.from(xml)
    damage(damaged)
    const bytes=zipSync({'res/a.xml':damaged,'res/b.xml':xml})
    assert.equal(readResourceXML(bytes,lookup(),1),undefined)
    assert.equal(readResourceXML(bytes,lookup('res/b.xml'),1).name,'manifest')
  }
})

test('unknown, oversized, duplicate, mismatched and corrupt ZIP members fail without partial file data',()=>{
  const path='res/a.xml',other='res/b.xml',launch=lookup()
  const xml=androidXML()
  const pair=Buffer.from(zipSync({[path]:xml,[other]:xml},{level:0}))
  const duplicate=Buffer.from(pair)
  for(let p=duplicate.indexOf(other);p>=0;p=duplicate.indexOf(other,p+path.length))duplicate.write(path,p)
  const mismatch=Buffer.from(pair)
  mismatch.write(other,mismatch.indexOf(path))
  const corrupt=Buffer.from(pair)
  corrupt[corrupt.indexOf(path)+path.length+40]^=1
  const forgedSize=Buffer.from(pair)
  forgedSize.writeUInt32LE(0xffffffff,forgedSize.lastIndexOf(path)-46+24)
  const over=zipSync({[path]:new Uint8Array(2097153)})
  for(const bytes of [new Uint8Array(),pair.subarray(3),duplicate,mismatch,corrupt,forgedSize,over]) {
    assert.equal(readResourceFile(bytes,launch,1),undefined)
  }
  assert.equal(readResourceXML(pair,launch,1).name,'manifest')
})

test('resource refresh preserves live map identity across a worker boundary and never requires DEX or manifest',sdkTest,()=>{
  const {launch,files,id,bytes}=fixture()
  const copy=structuredClone(launch)
  const {strings,resourceValues,resourceNames}=copy
  const table=zipSync({'resources.arsc':files['resources.arsc']},{level:0}).buffer
  const value=name=>resourceValues.get(id(name))
  assert.equal(refreshResources(table,copy,160,false),false)
  assert.equal(refreshResources(table,copy,320,true),true)
  assert.equal(value('color/accent').data,0xff443322)
  assert.equal(value('drawable/badge').density,320)
  assert.equal(value('string/title').string,'Dark title')
  assert.equal(strings.get(id('string/title')),'Dark title')
  assert.equal(strings.get(id('string/alias')),'Dark title')
  assert.equal(refreshResources(table,copy,320,true),false)
  assert.equal(readDrawableXML(bytes.buffer,copy,id('drawable/badge')).name,'shape')
  assert.equal(refreshResources(table,copy,640,false),true)
  assert.equal(value('drawable/badge').density,640)
  assert.equal(value('color/accent').data,0xff11cc33)
  assert.equal(strings.get(id('string/alias')),'Hello héllo')
  assert.equal(copy.resourceNames,resourceNames)
  assert.equal(copy.resourceValues,resourceValues)
  assert.equal(copy.strings,strings)
  assert.deepEqual(copy.resourceNames,launch.resourceNames)
  assert.equal(launch.resourceValues.get(id('drawable/badge')).density,160)
})

test('refresh skips irrelevant changes, rebuilds a legacy launch once, and preserves values after malformed input',()=>{
  const launch={}
  const archive=apkFixture({},{'resources.arsc':stringTable()})
  primaryDex(archive,launch)
  assert.equal(refreshResources(archive,launch,640,true),false)
  const original=structuredClone(launch)
  delete launch.resourceConfiguration
  const malformed=zipSync({'resources.arsc':stringTable().subarray(0,-8)})
  assert.equal(refreshResources(malformed,launch,160,false),false)
  assert.deepEqual(launch.resourceValues,original.resourceValues)
  assert.equal(refreshResources(archive,launch,160,false),true)
  assert.deepEqual(launch,original)
  assert.equal(refreshResources(archive,launch,160,false),false)
})

test('bitmap loading follows the same bounded path and returns a detached copy of a stored or compressed PNG',()=>{
  const pixels=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
  const launch=lookup('res/a.png')
  for(const level of [0,6]) {
    const archive=zipSync({'res/a.png':pixels},{level})
    const first=readResourceFile(archive,launch,1)
    assert.deepEqual(Buffer.from(first),pixels)
    first.fill(0)
    assert.deepEqual(Buffer.from(readResourceFile(archive,launch,1)),pixels)
    assert.equal(readDrawableXML(archive,launch,1),undefined)
  }
})

test('SDK font resources retain intrinsic style, aliases, collections and XML family boundaries',sdkTest,async()=>{
  const {launch,bytes,id,files}=fixture()
  const before=await digest(bytes)
  const worker=structuredClone(launch)
  for(const [name,index,weight,slant,path] of [
    ['regular',0,425,0,'regular.ttf'],['alias_face',0,425,0,'regular.ttf'],
    ['display',0,600,1,'display.otf'],['pair',0,700,1,'pair.ttc'],['pair',1,350,1,'pair.ttc'],
  ]) {
    const key=id('font/'+name)
    const face=readResourceFont(bytes.buffer,worker,key,index)
    assert.deepEqual(face,{weight,slant,bytes:files['res/font/'+path]})
    assert.equal(face.bytes.byteLength,face.bytes.buffer.byteLength)
    face.bytes.fill(0)
    assert.deepEqual(readResourceFile(bytes,worker,key),files['res/font/'+path])
    assert.equal(readResourceXML(bytes,worker,key),undefined)
    assert.equal(readDrawableXML(bytes,worker,key),undefined)
  }
  const family=readResourceXML(bytes,worker,id('font/family'))
  assert.equal(family.name,'font-family')
  assert.deepEqual(family.children.map(n=>n.attributes.font.data),[id('font/regular'),id('font/pair')])
  assert.equal(family.children[1].attributes.ttcIndex.data,1)
  for(const name of ['font/family','drawable/marker','string/title','xml/data']) {
    assert.equal(readResourceFont(bytes,worker,id(name)),undefined)
  }
  assert.equal(readResourceFont(bytes,worker,id('font/regular'),1),undefined)
  for(const index of [-1,0.5,NaN,2,Number.MAX_SAFE_INTEGER,null,'0']) {
    assert.equal(readResourceFont(bytes,worker,id('font/pair'),index),undefined)
  }
  assert.equal(await digest(bytes),before)
})

test('file validation rejects malformed sfnt records, collection offsets and misleading resource types',()=>{
  const path='res/ab.ttf',pair='res/q.ttc',face=sfnt(),ttc=collection(2)
  const launch=lookup(path,'font')
  const pairLaunch=lookup(pair,'font')
  const start=tag=>face.readUInt32BE(face.indexOf(tag)+8)
  const edits=[
    f=>f.writeUInt32BE(0,0),
    f=>f.writeUInt16BE(257,4),
    f=>f.writeUInt32BE(0xffffffff,20),
    f=>f.writeUInt32BE(0xffffffff,24),
    f=>f.writeUInt32BE(0,start('head')+12),
    f=>f.writeUInt16BE(0,start('maxp')+4),
    f=>f.writeUInt16BE(0xffff,start('cmap')+2),
    f=>f.writeUInt32BE(4,face.indexOf('OS/2')+12),
    f=>f.write('head',face.indexOf('loca')),
  ]
  for(const edit of edits) {
    const corrupted=Buffer.from(face)
    edit(corrupted)
    const bytes=zipSync({[path]:corrupted})
    assert.equal(readResourceFile(bytes,launch,1),undefined)
    assert.equal(readResourceFont(bytes,launch,1),undefined)
  }
  for(const edit of [
    f=>f.writeUInt32BE(3,4),
    f=>f.writeUInt32BE(65,8),
    f=>f.writeUInt32BE(0xffffffff,16),
    f=>f.writeUInt32BE(12,12),
    f=>f.writeUInt32BE(0xffffffff,20),
  ]) {
    const corrupted=Buffer.from(ttc)
    edit(corrupted)
    assert.equal(readResourceFont(zipSync({[pair]:corrupted}),pairLaunch,1),undefined)
  }
  for(const bad of [ttc,sfnt({cff:true}),face.subarray(0,-16),Buffer.alloc(8388609)]) {
    assert.equal(readResourceFile(zipSync({[path]:bad}),launch,1),undefined)
  }
  for(const level of [0,6]) {
    const archive=zipSync({[path]:face,[pair]:ttc},{level})
    for(const kind of ['drawable','string','xml','raw']) {
      assert.equal(readResourceFile(archive,lookup(path,kind),1),undefined)
      assert.equal(readResourceFont(archive,lookup(path,kind),1),undefined)
    }
    launch.resourceValues.set(2,{type:1,data:1})
    launch.resourceNames.set(2,['string','alias'])
    assert.equal(readResourceFont(archive,launch,2),undefined)
    assert.equal(readResourceFile(archive,launch,2),undefined)
    assert.deepEqual(readResourceFont(archive,pairLaunch,1,1),{bytes:new Uint8Array(ttc),weight:350,slant:1})
    assert.deepEqual(readResourceFont(archive,launch,1),{bytes:new Uint8Array(face),weight:400,slant:0})
  }
})

const privatePath=process.env.WEB_SIM_TEST_APK
test('local APK resource lookups and configuration changes preserve the original bytes',{skip:!privatePath},async t=>{
  const archive=new Uint8Array(readFileSync(privatePath))
  const before=await digest(archive)
  const launch={}
  primaryDex(archive,launch)
  const worker=structuredClone(launch)
  const {resourceValues,resourceNames,strings}=worker
  let documents=0,vectors=0,fonts=0,binary=0
  for(const [id,item] of resourceValues) {
    if(item.type!==3)continue
    if(resourceNames.get(id)?.[0]==='font'&&/\.(ttf|otf|ttc)$/.test(item.string)) {
      binary++
      const face=readResourceFont(archive,worker,id)
      if(face) {
        assert.ok(face.weight>=1&&face.weight<=1000&&[0,1].includes(face.slant))
        assert.deepEqual(face.bytes,readResourceFile(archive,worker,id))
        fonts++
      }
    }
    if(!item.string.endsWith('.xml'))continue
    const xml=readResourceXML(archive,worker,id)
    if(!xml)continue // An app can contain uncompiled raw XML.
    documents++
    if(xml.name==='vector')vectors++
  }
  t.diagnostic(documents+' compiled XML resources, including '+vectors+' vectors, and '+fonts+'/'+binary+' binary fonts')
  refreshResources(archive,worker,420,true)
  assert.equal(worker.resourceValues,resourceValues)
  assert.equal(worker.resourceNames,resourceNames)
  assert.equal(worker.strings,strings)
  assert.equal(refreshResources(archive,worker,420,true),false)
  refreshResources(archive,worker,160,false)
  assert.deepEqual(worker,launch)
  assert.equal(await digest(archive),before)
  assert.equal(await digest(readFileSync(privatePath)),before)
})
