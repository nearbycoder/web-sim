import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, copyFile, symlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { androidSession, installReference, referenceApps, referenceDisplay, referenceRoute } from '../runtime/android.mjs'
import { streamRules, keyPacket, packets, touchPacket } from '../runtime/stream.mjs'
import { devices, metrics } from '../runtime/devices.mjs'
import { engineRules } from '../runtime/engines.mjs'

const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
const pkg='com.example.test'
const activity='other.namespace.Test$Activity'
const archive=Buffer.from('synthetic standalone APK bytes')
function record(bytes=archive,bundle=pkg,name=activity) {
  const revision=digest(bytes)
  return {id:'apk-'+revision.slice(0,32),engine:'APK',bundle,revision,hashes:{apk:revision},android:{activity:name}}
}

async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),'web-sim-reference-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const commands=[],installed=new Map()
  const test={avd:'WebSim',boot:'1',calls:0,commands,installed,root}
  const register=async(app,bytes=archive)=>{
    const dir=join(root,app.id)
    await mkdir(dir,{recursive:true})
    await writeFile(join(dir,'program'),bytes)
    await writeFile(join(dir,'manifest.json'),JSON.stringify(app))
  }
  const source={androidRoot:root,async installBuild() {
    test.calls++
    const app=test.app||record()
    await register(app,test.content)
    return app
  }}
  const execute=async(...args)=>{
    commands.push(args)
    const [kind,what,operation,name]=args
    let stdout
    if (kind==='emu') stdout=test.avd+'\r\nOK\r\n'
    else if (what==='getprop') stdout=test.boot+'\n'
    else if (kind==='install') {
      assert.equal(what,'-r')
      assert.ok(operation.startsWith(root+'/.reference-'))
      assert.ok(operation.endsWith('/package.apk'))
      assert.ok((await readFile(operation)).equals(archive))
      installed.set(pkg,test.digest||digest(archive))
      stdout=test.result||'Performing Streamed Install\nSuccess\n'
    } else if (what==='pm' && operation==='list') {
      stdout=Array.from(installed.keys(),id=>'package:'+id+'\r\n').join('')
    } else if (what==='pm' && operation==='path') {
      assert.equal(name,pkg)
      stdout=test.path || 'package:/data/app/~~One-A==/'+pkg+'-Z9_X==/base.apk\r\n'
    } else if (what==='sha256sum') {
      assert.equal(operation,'/data/app/~~One-A==/'+pkg+'-Z9_X==/base.apk')
      stdout=installed.get(pkg)+'  '+operation+'\r\n'
    } else if (what==='cmd' && operation==='package' && name==='resolve-activity') {
      assert.deepEqual(args,['shell','cmd','package','resolve-activity','--brief','--user','current',
        '-a','android.intent.action.MAIN','-c','android.intent.category.LAUNCHER','-p',pkg])
      stdout=test.resolved||'No activity found'
    } else assert.fail('Unexpected simulated command')
    return {stdout}
  }
  return Object.assign(test,{source,execute,register})
}

test('only explicit requests install a matching reference and catalog queries are read-only',async t=>{
  const f=await fixture(t)
  const app=record()
  const result=await installReference('Fixture build.APK',f.execute,f.source)
  assert.deepEqual(result,{id:app.id,bundle:pkg,activity,hash:app.revision})
  assert.deepEqual(await readdir(f.root),[app.id])
  assert.ok((await readFile(join(f.root,app.id,'program'))).equals(archive))
  const other=record('a different release')
  await f.register(other,'a different release')
  f.commands.length=0
  const matches=await referenceApps(f.execute,f.root)
  assert.deepEqual([...matches.keys()],[app.id])
  assert.equal(f.commands.filter(args=>args[1]==='sha256sum').length,1)
  assert.ok(!f.commands.some(args=>args[0]==='install'))
  assert.equal((await referenceApps(f.execute,f.root,other.id)).size,0)
  f.installed.set(pkg,other.revision)
  assert.deepEqual([...(await referenceApps(f.execute,f.root)).keys()],[other.id])
  await writeFile(join(f.root,other.id,'program'),'changed local archive')
  assert.equal((await referenceApps(f.execute,f.root)).size,0)
})

test('another AVD, a pending boot, or an unsupported extension cannot install anything',async t=>{
  const f=await fixture(t)
  f.avd='Other'
  await assert.rejects(installReference('Example.apk',f.execute,f.source),/dedicated/)
  assert.equal((await referenceApps(f.execute,f.root)).size,0)
  assert.ok(f.commands.every(args=>args[0]==='emu'))
  f.avd='WebSim';f.boot='0'
  await assert.rejects(installReference('Example.apk',f.execute,f.source),/finish booting/)
  await assert.rejects(installReference('Example.zip',f.execute,f.source),/local .apk/)
  assert.equal(f.calls,0)
  assert.ok(!f.commands.some(args=>args[0]==='install'))
})

test('catalog corruption, an invalid component, Android rejection or a mismatched base APK fail closed',async t=>{
  const f=await fixture(t)
  f.content='wrong bytes'
  await assert.rejects(installReference('Example.apk',f.execute,f.source),/changed/)
  assert.deepEqual(await readdir(f.root),[record().id])
  f.content=archive
  f.app=record(archive,'not a valid name')
  await assert.rejects(installReference('Example.apk',f.execute,f.source),/supported package/)
  f.app=record(archive,pkg,'MainActivity')
  await assert.rejects(installReference('Example.apk',f.execute,f.source),/launcher activity/)
  assert.ok(!f.commands.some(args=>args[0]==='install'))
  f.app=record()
  f.result='Failure [INSTALL_FAILED_NO_MATCHING_ABIS]'
  await assert.rejects(installReference('Example.apk',f.execute,f.source),/INSTALL_FAILED_NO_MATCHING_ABIS/)
  f.result=undefined
  f.digest=digest('different build')
  await assert.rejects(installReference('Example.apk',f.execute,f.source),/base APK digest/)
  f.commands.length=0
  f.path='package:/outside/base.apk\n'
  assert.equal((await referenceApps(f.execute,f.root)).size,0)
  assert.ok(!f.commands.some(args=>args[1]==='sha256sum'))
})

test('Oil validates reference build IDs, digests and fully qualified Android components',()=>{
  const oil=streamRules()
  const {id,revision}=record()
  assert.ok(oil.registered_apk(id,'APK',revision,revision,pkg,activity))
  assert.ok(!oil.registered_apk(id,'APK',revision,digest('different'),pkg,activity))
  assert.ok(!oil.registered_apk('apk-'+'0'.repeat(32),'APK',revision,revision,pkg,activity))
  assert.ok(!oil.registered_apk(id,'IPA',revision,revision,pkg,activity))
  for(const invalid of ['com.1editor','not-allowed','a..b','com.test/Bad','a.b.','a.b\n'])
    assert.equal(oil.reference_component(invalid,false),false)
  assert.equal(oil.night_mode(true),'yes')
  assert.equal(oil.night_mode(false),'no')
})

test('Oil reconstructs fragmented stream headers and packs bounded big-endian pointer and key records',()=>{
  const frames=[],sizes=[]
  const parse=packets(0x68323634,(w,h)=>sizes.push([w,h]),bytes=>frames.push(bytes))
  const stream=Buffer.from('68323634 800000000000043800000960 200000000000000100000003 020304'.replaceAll(' ',''),'hex')
  for(const v of stream)parse(Buffer.of(v))
  assert.deepEqual(sizes,[[1080,2400]])
  assert.equal(frames.length,1)
  assert.deepEqual(frames[0],stream.subarray(16))
  assert.throws(()=>parse(Buffer.from('000000000000000000c00001','hex')),/Invalid screen packet/)
  const point=touchPacket({id:2**40+33,action:2,x:0.5,y:1},1080,2400)
  assert.equal(point.length,32)
  assert.equal(point.readBigUInt64BE(2),(1n<<40n)+33n)
  assert.equal(point.readUInt32BE(10),540)
  assert.equal(point.readUInt32BE(14),2399)
  assert.equal(point.readUInt16BE(22),65535)
  assert.equal(touchPacket({id:2,action:3,x:0,y:0},100,80).readUInt16BE(22),0)
  assert.equal(touchPacket({id:2,action:0,x:2,y:0},100,80),undefined)
  assert.equal(keyPacket('Recents',true).readUInt32BE(2),187)
  assert.equal(keyPacket('Digit4',false).readUInt32BE(2),11)
  assert.equal(keyPacket('KeyA',false).readUInt32BE(2),29)
  assert.equal(keyPacket('NotSupported',false),undefined)
  assert.equal(engineRules.engine_key('KeyA',false),65)
  assert.equal(engineRules.frame_type(0,false,6),'drop')
  assert.equal(engineRules.frame_type(32,true,6),'key')
  assert.equal(streamRules().video_packet(0,2000000,false),2)
  assert.equal(streamRules().video_packet(0,0,true),2)
  assert.equal(streamRules().video_packet(32,0,true),1)
})

const aapt=resolve('.work/android-sdk/build-tools/35.0.0/aapt2')
const platform=resolve('.work/android-sdk/platforms/android-35/android.jar')
test('the explicit setup command imports a real binary Android manifest using only a synthetic ADB',
  {skip:!existsSync(aapt)||!existsSync(platform)},async t=>{
    const root=await mkdtemp(join(tmpdir(),'web-sim-setup-'))
    t.after(()=>rm(root,{recursive:true,force:true}))
    for (const folder of ['scripts','.work/android-sdk/platform-tools','.work/android-sdk/emulator','.work/downloads','.work/android-avd'])
      await mkdir(join(root,folder),{recursive:true})
    await copyFile('scripts/android.sh',join(root,'scripts/android.sh'))
    await symlink(resolve('scripts/prepare-apk.mjs'),join(root,'scripts/prepare-apk.mjs'))
    await writeFile(join(root,'.work/android-avd/WebSim.ini'),'')
    await writeFile(join(root,'.work/downloads/scrcpy-server'),'')
    await writeFile(join(root,'.work/android-sdk/emulator/emulator'),'#!/bin/sh\nexit 9\n',{mode:0o700})
    const manifest=join(root,'AndroidManifest.xml'),filename='Example fixture.APK'
    await writeFile(manifest,`<manifest xmlns:android="http://schemas.android.com/apk/res/android"
      package="com.example.test" android:versionCode="1" android:versionName="1.0">
      <application android:label="Reference Fixture" android:hasCode="false">
        <activity android:name=".MainActivity" android:exported="true"><intent-filter>
          <action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/>
        </intent-filter></activity>
      </application></manifest>`)
    execFileSync(aapt,['link','-I',platform,'--manifest',manifest,'-o',join(root,filename)])
    const bytes=await readFile(join(root,filename)),hash=digest(bytes),id='apk-'+hash.slice(0,32)
    await writeFile(join(root,'.work/android-sdk/platform-tools/adb'),`#!/bin/sh
set -eu
[ "$1" = "-s" ] && [ "$2" = "emulator-5580" ] || exit 3
shift 2
case "$*" in
  'emu avd name') printf 'WebSim\\nOK\\n' ;;
  'shell getprop sys.boot_completed') echo 1 ;;
  'shell settings put '*|'shell input keyevent '*|'shell wm dismiss-keyguard') ;;
  'install -r '*) cmp 'Example fixture.APK' "$3"; echo Success ;;
  'shell pm list packages -3') echo package:com.example.test ;;
  'shell pm path com.example.test') echo package:/data/app/~~fixture/com.example.test/base.apk ;;
  'shell sha256sum /data/app/~~fixture/com.example.test/base.apk') echo ${hash} ;;
  *) exit 4 ;;
esac
`,{mode:0o700})
    const out=execFileSync('bash',['scripts/android.sh',filename],{
      cwd:root,timeout:10000,encoding:'utf8',env:{...process.env,INIT_CWD:root},
    })
    assert.ok(out.includes('runtime=reference&app='+id))
    const dir=join(root,'.work/android-apps',id)
    const app=JSON.parse(await readFile(join(dir,'manifest.json'),'utf8'))
    assert.equal(app.android.activity,'com.example.test.MainActivity')
    assert.equal(app.revision,hash)
    assert.ok((await readFile(join(dir,'program'))).equals(bytes))
    assert.ok((await readFile(join(root,filename))).equals(bytes))
  })

test('the portrait-natural AVD reproduces a landscape-natural unfolded panel in both orientations',()=>{
  assert.deepEqual(referenceDisplay({px:2448,py:1848,dpi:420}),
    {size:'1848x2448',density:'420',rotation:'1'})
  assert.deepEqual(referenceDisplay({px:1848,py:2448,dpi:420}),
    {size:'1848x2448',density:'420',rotation:'0'})
  for(const model of devices.filter(d=>d.os==='android' && d.inner)) {
    for(const open of [false,true])for(const rotated of [false,true]) {
      const display=metrics(model,open,rotated),profile=referenceDisplay(display)
      const axes=profile.size.split('x').map(Number)
      assert.ok(axes[0]<=axes[1])
      if(profile.rotation==='1')axes.reverse()
      assert.deepEqual(axes,[display.px,display.py])
      assert.equal(Number(profile.density),display.dpi)
    }
  }
})

test('TriFold profile density follows the active display rather than the cover',()=>{
  const model=devices.find(d=>d.name==='Galaxy Z TriFold')
  assert.ok(model?.inner)
  for(const rotated of [false,true]) {
    assert.equal(referenceDisplay(metrics(model,false,rotated)).density,'420')
    assert.equal(referenceDisplay(metrics(model,true,rotated)).density,'320')
  }
})

test('a second tab cannot attach to an occupied reference or release a newer lease',async()=>{
  const oil=streamRules()
  const original=oil.claim_reference()
  assert.ok(original)
  let second
  try {
    const closed=[]
    await androidSession({close:(code,reason)=>closed.push({code,reason})},'arbitrary-build')
    assert.equal(closed.length,1)
    assert.equal(closed[0].code,4001)
    assert.match(closed[0].reason,/another tab/i)
    assert.equal(oil.reference_busy(),true)
    assert.equal(oil.claim_reference(),0)
    oil.release_reference(original)
    second=oil.claim_reference()
    assert.ok(second&&second!==original)
    oil.release_reference(original)
    assert.equal(oil.reference_busy(),true)
  } finally {
    oil.release_reference(second||original)
  }
  assert.equal(oil.reference_busy(),false)
})

test('reference packet parser preserves every boundary and never retains later input in completed frames',()=>{
  const codec=Buffer.from('68323634','hex')
  const size=Buffer.from('800000000000074000000990','hex')
  const frame=n=>{
    const bytes=Buffer.alloc(n+12,n+1)
    bytes[0]=0x20
    bytes.writeUInt32BE(n,8)
    return bytes
  }
  const frames=[frame(0),frame(1),frame(12),frame(27),frame(34)]
  const joined=Buffer.concat([codec,frames[0],size,frames[1],frames[2],size,frames[3],frames[4]])
  for(let period=1;period<=joined.length;period++) {
    const seen=[],sizes=[]
    const consume=packets(0x68323634,(w,h)=>sizes.push([w,h]),body=>seen.push(body))
    for (let i=0;i<joined.length;i+=period) consume(joined.subarray(i,i+period))
    assert.deepEqual(sizes,[[1856,2448],[1856,2448]])
    assert.deepEqual(seen,frames,'fragment length '+period)
    if (period===joined.length) for (const data of seen) assert.equal(data.buffer,joined.buffer)
  }
  const bad=packets(0x68323634,assert.fail,assert.fail)
  bad(Buffer.alloc(1))
  assert.throws(()=>bad(Buffer.alloc(3)),/codec/)
  const over=packets(0x68323634,assert.fail,assert.fail)
  over(Buffer.concat([codec,Buffer.alloc(8),Buffer.from([0,192,0])]))
  assert.throws(()=>over(Buffer.of(1)),/packet length/)
})

test('maximum 12 MiB reference frame reassembles linearly while audio packets interleave',()=>{
  const video=Buffer.alloc(12*1024*1024+12)
  video.fill(77,12)
  video.writeUInt32BE(video.length-12,8)
  const received=[]
  const h264=packets(0x68323634,assert.fail,body=>received.push(body))
  const pcm=packets(0x726177,assert.fail,body=>received.push(body))
  h264(Buffer.from('68323634','hex'))
  pcm(Buffer.from('00726177','hex'))
  const audio=Buffer.from('00000000000000000000000400010001','hex')
  h264(video.subarray(0,7))
  pcm(audio.subarray(0,14))
  for(let i=7;i<video.length;i+=4000) h264(video.subarray(i,i+4000))
  pcm(audio.subarray(14))
  assert.equal(received.length,2)
  assert.ok(received[0].equals(video))
  assert.deepEqual(received[1],audio)
})

function publicBuild(id='release-2026',engine='Compose') {
  return {id,title:'Fixture',engine,bundle:pkg,android:{activity},hashes:{'Android.apk':digest(archive)}}
}

test('new Android-capable public manifests offer their own declared launcher after exact digest matching',async t=>{
  const f=await fixture(t)
  const app=publicBuild(),second=publicBuild('another-game','Unity')
  const invisible=[
    {...app,id:'apple',platforms:['ios']},{...app,id:'source',engine:'Swift'},
    {...app,id:'corrupt',hashes:{'Android.apk':42}},{...app,id:'disabled',platforms:[]},
    {...app,id:'unknown',engine:'unsupported'},{...app,id:'bad-name',bundle:'bad class'},
    {...app,id:'broken',android:{activity:''}}, {...app,id:'bad-component',android:{activity:'NotQualified'}},
    {...app,id:'invalid',android:{activity:'com.bad.C;'}}, {...app,id:'split',android:{activity,requiresSplits:true}},
    {...app,id:'malformed',android:'ignored'}, {...app,id:'missing',hashes:{}},
    {...app,id:'system'},{...app,id:record().id},
  ]
  const list=async()=>[app,...invisible,second]
  const route=id=>referenceRoute('/android/'+id,f.root,list)
  const apps=only=>referenceApps(f.execute,f.root,only,list)
  assert.equal(await route(app.id),app.id)
  assert.equal(await route(second.id),second.id)
  for(const entry of invisible) assert.equal(await route(entry.id),undefined,entry.id)
  assert.equal((await apps('unregistered')).size,0)
  assert.equal(f.commands.length,0)
  f.installed.set(pkg,digest('another version'))
  assert.equal((await apps()).size,0)
  f.installed.set(pkg,digest(archive))
  f.commands.length=0
  const found=await apps()
  assert.deepEqual([...found.keys()],[app.id,second.id])
  assert.deepEqual(found.get(app.id),{id:app.id,bundle:pkg,activity,hash:digest(archive)})
  assert.equal(f.commands.filter(args=>args[1]==='sha256sum').length,1)
  assert.ok(!f.commands.some(args=>args.includes('resolve-activity')))
  assert.ok(!f.commands.some(args=>args[0]==='install'||args[1]==='am'))
  f.avd='Wrong'
  assert.equal((await apps()).size,0)
})

test('only a verified legacy APK may resolve its exact installed package MAIN/LAUNCHER activity',async t=>{
  const f=await fixture(t)
  const legacy=publicBuild('previous-build','Unity')
  delete legacy.android
  const list=async()=>[legacy]
  const lookup=async()=> (await referenceApps(f.execute,f.root,legacy.id,list)).get(legacy.id)
  f.installed.set(pkg,digest('not this one'))
  assert.equal(await lookup(),undefined)
  assert.ok(!f.commands.some(args=>args.includes('resolve-activity')))
  f.installed.set(pkg,digest(archive))
  f.resolved='priority=0 preferredOrder=0 match=0x108000\r\n'+pkg+'/.LauncherAlias\r\n'
  const app=await lookup()
  assert.equal(app.activity,pkg+'.LauncherAlias')
  assert.equal(app.hash,digest(archive))
  f.resolved=pkg+'/'+activity
  assert.equal((await lookup()).activity,activity)
  for(const bad of ['No activity found','other.package/.Launcher',pkg+'/Launcher',pkg+'/x.y;z',
    pkg+'/.bad/name',pkg+'/.One\n'+pkg+'/.Two',pkg+'/.','android/com.android.internal.app.ResolverActivity']) {
    f.resolved=bad
    assert.equal(await lookup(),undefined,bad)
  }
})

test('the raw upgrade path is limited to registered public IDs and private APK descriptors',async t=>{
  const f=await fixture(t)
  const entry=publicBuild()
  const list=async()=>[entry]
  const resolve=url=>referenceRoute(url,f.root,list)
  for(const path of ['/android','/android/','/android/x','/android/../foo','/android/%2f','/android/'+entry.id+'?test',
    '/android/'+entry.id+'/','/android/'+entry.id+'#fragment','/android/'+entry.id+'\n',
    '/control','/android/'+('x'.repeat(65)), '/android/local-ios-private'])
    assert.equal(await resolve(path),undefined,path)
  assert.equal(await resolve('/android/'+entry.id),entry.id)
  const apk=record(),url='/android/'+apk.id
  assert.equal(await resolve(url),undefined)
  await f.register(apk)
  assert.equal(await resolve(url),apk.id)
  const path=join(f.root,apk.id,'manifest.json')
  await rm(path)
  const external=join(f.root,'elsewhere.json')
  await writeFile(external,JSON.stringify(apk))
  await symlink(external,path)
  assert.equal(await resolve(url),undefined)
  assert.equal(f.commands.length,0)
})
