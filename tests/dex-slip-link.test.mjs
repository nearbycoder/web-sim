import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {crc32} from 'node:zlib'
import {unzipSync,zipSync} from 'fflate'
import {digest} from '../runtime/digest.mjs'
import {dexProgram,primaryDex,unpackAPK} from '../runtime/android/package.mjs'
import {androidXML,apkFixture,primary} from './apk-fixture.mjs'
import {runtime,sdkTest} from './dex-helpers.mjs'
import makeDex from '../runtime/wasm/dex.mjs'

const name = i => i===1 ? 'classes.dex' : 'classes'+i+'.dex'
const members = images => Object.fromEntries(images.map((image,i)=>[name(i+1),image]).reverse())

test('APK extraction orders root DEX files by ordinal and preserves the single-image API',async()=>{
  const images=Array.from({length:12},(_,i)=>new Uint8Array([i+1]))
  const archive=apkFixture({}, {...members(images),'assets/classes2.dex':primary,'res/raw/classes1.dex':primary})
  assert.equal((await unpackAPK(archive)).app.android.dexCount,12)
  assert.deepEqual(dexProgram(archive),images)
  assert.deepEqual(primaryDex(archive),images[0])
  assert.deepEqual(dexProgram(apkFixture()),primary)
})

test('APK rejects ambiguous numbers, gaps, empty images and duplicates before launch',()=>{
  for (const key of ['classes0.dex','classes1.dex','classes02.dex','classes33.dex','classes0000002.dex']) {
    assert.throws(()=>dexProgram(apkFixture({}, {[key]:primary})),/numbering/,key)
  }
  assert.throws(()=>dexProgram(apkFixture({}, {'classes3.dex':primary})),/intermediate/)
  assert.throws(()=>dexProgram(apkFixture({}, {'classes2.dex':new Uint8Array()})),/DEX data/)
  const duplicate=apkFixture({}, {'classes2.dex':primary,'classes3.dex':primary})
  const view=Buffer.from(duplicate.buffer,duplicate.byteOffset,duplicate.length)
  for (let i=view.indexOf('classes3.dex'); i!==-1; i=view.indexOf('classes3.dex',i+1)) view[i+7]=50
  assert.throws(()=>dexProgram(duplicate),/Duplicate/)
})

function zipOffsets(source,entry) {
  const directory=source.readUInt32LE(source.length-6)
  const central=source.indexOf(entry,directory)-46
  assert.equal(source.readUInt32LE(central),0x02014b50)
  const local=source.readUInt32LE(central+42)
  assert.equal(source.readUInt32LE(local),0x04034b50)
  return {directory,central,local,data:local+30+entry.length+source.readUInt16LE(local+28)}
}

test('every DEX must agree with its ZIP headers, payload size and CRC',()=>{
  const key='classes2.dex'
  const bytes=new Uint8Array([7,8,9,10,11,12,13,14,15])
  const original=Buffer.from(zipSync({'classes.dex':primary,[key]:bytes},{level:0}))
  const {central,local,data}=zipOffsets(original,key)
  assert.deepEqual(dexProgram(original),[primary,bytes])
  for (const change of [
    b=>b[local+30+7]=51,  // local filename
    b=>b[local+6]^=8,     // local flags
    b=>b[local+8]^=8,     // local method
    b=>b[local+14]^=1,    // local CRC
    b=>b[local+18]^=1,    // local packed size
    b=>b[local+22]^=1,    // local raw size
    b=>b[central+8]|=1,   // encrypted
    b=>b.writeUInt32LE(b.length-3,central+42),
    b=>b[data+8]^=1,      // corrupt uncompressed tail
    b=>b[data]^=1,        // corrupt aligned payload
  ]) {
    const damaged=Buffer.from(original)
    change(damaged)
    assert.throws(()=>dexProgram(damaged),/Malformed|Inconsistent/)
  }
  // Even a matching CRC of a truncated prefix cannot make an oversized
  // DEFLATE stream acceptable.
  const truncated=Buffer.from(zipSync({'classes.dex':primary,[key]:bytes}))
  const offsets=zipOffsets(truncated,key)
  for (const header of [offsets.local+14,offsets.central+16]) {
    truncated.writeUInt32LE(crc32(bytes.subarray(0,8)),header)
    truncated.writeUInt32LE(8,header+8)
  }
  assert.throws(()=>dexProgram(truncated),/Inconsistent/)
})

test('DEX count and byte budgets are enforced before inflating or trusting local payload extents',()=>{
  const images=Array.from({length:32},()=>primary)
  assert.deepEqual(dexProgram(zipSync(members(images))),images)
  for (const sizes of [[64*1024*1024+1],[64*1024*1024,64*1024*1024,1]]) {
    // Only advertise the sizes in the directory. These tiny fixtures must
    // fail in the budget pass before allocating a declared payload.
    const zip=Buffer.from(zipSync(members(images.slice(0,sizes.length)),{level:0}))
    for (let i=0;i<sizes.length;i++) {
      const {central}=zipOffsets(zip,name(i+1))
      zip.writeUInt32LE(sizes[i],central+20)
      zip.writeUInt32LE(sizes[i],central+24)
    }
    assert.throws(()=>dexProgram(zip),/64 MiB per file, 128 MiB total/)
  }
})

test('ZIP descriptors are accepted with or without signatures only when all DEX fields agree',()=>{
  for (const signature of [false,true]) {
    const raw=Buffer.from(zipSync({'classes.dex':primary,'classes2.dex':primary}))
    const {directory,central,local}=zipOffsets(raw,'classes2.dex')
    const descriptor=Buffer.alloc(signature?16:12)
    if (signature) descriptor.writeUInt32LE(0x08074b50)
    raw.copy(descriptor,signature?4:0,central+16,central+28)
    raw[central+8]|=8
    raw[local+6]|=8
    raw.fill(0,local+14,local+26)
    const zip=Buffer.concat([raw.subarray(0,directory),descriptor,raw.subarray(directory)])
    zip.writeUInt32LE(directory+descriptor.length,zip.length-6)
    assert.deepEqual(dexProgram(zip),[primary,primary])
    zip[directory+descriptor.length-1]^=1
    assert.throws(()=>dexProgram(zip),/Malformed/)
  }
})

test('chunked DEX CRC covers the complete image without changing the ZIP or retaining its storage',()=>{
  const payload=new Uint8Array(1024*1024+11)
  for (let i=0;i<payload.length;i++) payload[i]=i*37
  const zip=Buffer.from(zipSync({'classes.dex':primary,'classes2.dex':payload},{level:0}))
  const {data}=zipOffsets(zip,'classes2.dex')
  const images=dexProgram(zip)
  assert.deepEqual(images[1],payload)
  zip[data+payload.length-1]^=1
  assert.deepEqual(images[1],payload)
  assert.throws(()=>dexProgram(zip),/CRC/)
})

test('import worker transfers each DEX with the original archive and still verifies its digest',async t=>{
  const oldSelf=globalThis.self, oldPost=globalThis.postMessage
  t.after(()=>{
    if (oldSelf===undefined) delete globalThis.self
    else globalThis.self=oldSelf
    if (oldPost===undefined) delete globalThis.postMessage
    else globalThis.postMessage=oldPost
  })
  const images=[primary,new Uint8Array([3]),new Uint8Array([9])]
  const original=apkFixture({application:'.Example',networkConfig:true},members(images))
  let transferred,result
  globalThis.self={}
  globalThis.postMessage=(payload,transfer)=>{
    transferred=transfer
    result=structuredClone(payload,{transfer})
  }
  await import('../web/import-worker.mjs?test-dex-transfer')
  const archive=original.slice().buffer
  await self.onmessage({data:{archive,sha256:'bad'}})
  assert.match(result.error,/changed|differs|mismatch/i)
  assert.equal(archive.byteLength,original.length)
  await self.onmessage({data:{archive,sha256:await digest(archive)}})
  assert.equal(result.error,undefined)
  assert.deepEqual(result.dex,images)
  assert.equal(result.application,'example.folds.Example')
  assert.equal(result.networkSecurityConfig,true)
  assert.equal(transferred.length,4)
  assert.ok(transferred.every(buffer=>buffer.byteLength===0))
  assert.deepEqual(new Uint8Array(result.archive),original)
})

test('compiled manifests expose only enabled local services and current SDK grants',sdkTest,()=>{
  const sdk=process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || resolve('.work/android-sdk')
  const dir=mkdtempSync(join(tmpdir(),'web-sim-manifest-'))
  try {
    const manifest=join(dir,'AndroidManifest.xml'),archive=join(dir,'resources.apk')
    writeFileSync(manifest,`
      <manifest xmlns:android="http://schemas.android.com/apk/res/android" package="example.local">
        <uses-sdk android:minSdkVersion="26" android:targetSdkVersion="35"/>
        <uses-permission android:name="android.permission.FOREGROUND_SERVICE"/>
        <uses-permission android:name="android.permission.CHANGE_WIFI_STATE" android:maxSdkVersion="34"/>
        <uses-permission-sdk-23 android:name="android.permission.CHANGE_WIFI_MULTICAST_STATE"/>
        <application>
          <service android:name=".Local" android:foregroundServiceType="connectedDevice|dataSync"/>
          <service android:name="example.local.Second"/>
          <service android:name=".Disabled" android:enabled="false"/>
          <service android:name=".Separate" android:process=":remote"/>
          <service android:name=".Isolated" android:isolatedProcess="true"/>
          <service android:name=".External" android:externalService="true" android:isolatedProcess="true"/>
        </application>
      </manifest>`)
    execFileSync(join(sdk,'build-tools/35.0.0/aapt2'),['link','--manifest',manifest,
      '-I',join(sdk,'platforms/android-35/android.jar'),'-o',archive])
    const launch={}
    dexProgram(zipSync({...unzipSync(readFileSync(archive)),'classes.dex':primary}),launch)
    assert.deepEqual(launch.services,[{name:'example.local.Local',types:17},{name:'example.local.Second',types:0}])
    assert.deepEqual(launch.servicePermissions,['android.permission.FOREGROUND_SERVICE','android.permission.CHANGE_WIFI_MULTICAST_STATE'])
    assert.ok(launch.permissions.includes('android.permission.CHANGE_WIFI_STATE'))
  } finally { rmSync(dir,{recursive:true,force:true}) }
})

// Build one genuine D8 image per Java class. No bytecode rewriting or
// hand-adjusted indexes. None of the launcher, Application, base Activity,
// interface, reflected methods or view listener share a definition table.
let cached
function buildImages() {
  if (cached) return cached
  const root=mkdtempSync(join(tmpdir(),'web-sim-multidex-'))
  try {
    const sdk=process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || resolve('.work/android-sdk')
    const java=process.env.JAVA_HOME || (existsSync('.work/jdk/bin/javac') ? resolve('.work/jdk') : '')
    const env={...process.env,ANDROID_HOME:sdk}
    if (java) { env.JAVA_HOME=java; env.PATH=join(java,'bin')+':'+env.PATH }
    const sdkTools=join(sdk,'build-tools/35.0.0')
    const jar=join(sdk,'platforms/android-35/android.jar')
    const source=join(root,'Start.java')
    writeFileSync(source,`
      package example.folds;
      import android.app.*;
      import android.os.Bundle;
      import android.view.View;
      import android.widget.Button;
      import java.lang.annotation.*;
      import java.lang.reflect.*;
      @Retention(RetentionPolicy.RUNTIME) @interface Mark {}
      @Retention(RetentionPolicy.CLASS) @interface Hidden {}
      class Example extends Application {
        static String boot;
        public void onCreate() { super.onCreate(); boot="app"; }
      }
      enum State { READY, BUSY }
      interface Shared { default String shared() { return "one"; } }
      class Base extends Activity implements Shared {
        static String signal="start";
        Button button;
        public String fmt(int x) { return "base"; }
      }
      class Helper {
        static String literal() { return "one"; }
        static int factor=7;
        @Mark @Hidden static long twice(long n) { return n * 2; }
        static int twice(int n) { return -n; }
        static class Member {}
        static void fail() { throw new IllegalArgumentException("test"); }
      }
      class Listener implements View.OnClickListener {
        Start start;
        Listener(Start s) { start=s; }
        public void onClick(View v) {
          try { Helper.fail(); }
          catch (IllegalArgumentException ok) { start.button.setText(start.fmt(++Helper.factor)); }
        }
      }
      public class Start extends Base {
        public String fmt(int x) { return signal+x; }
        public void onCreate(Bundle saved) {
          super.onCreate(saved);
          button=new Button(this); button.setAllCaps(false);
          try {
            Method m=Helper.class.getDeclaredMethod("twice",long.class);
            boolean ok=m.getAnnotations().length==1 && m.isAnnotationPresent(Mark.class)
              && m.getDeclaredAnnotations()[0].annotationType()==Mark.class
              && m.getReturnType()==long.class && m.getParameterTypes()[0]==long.class
              && m.invoke(null,Long.valueOf(Helper.factor)).equals(Long.valueOf(14))
              && Base.class.getMethod("fmt",int.class).invoke(this,3).equals("start3")
              && Helper.Member.class.getDeclaringClass()==Helper.class
              && Enum.valueOf(State.class,"READY")==State.READY && Helper.literal()==shared();
            try { Helper.class.getMethod("absent"); ok=false; } catch (NoSuchMethodException e) {}
            try { Enum.valueOf(State.class,"ready"); ok=false; } catch (IllegalArgumentException e) {}
            try { Helper.class.getDeclaredMethod("fail").invoke(null); ok=false; }
            catch (InvocationTargetException e) { ok &= e.getCause() instanceof IllegalArgumentException; }
            button.setText(ok ? Example.boot+":"+State.READY.name() : "wrong");
          } catch (Exception e) { button.setText("exception"); }
          button.setOnClickListener(new Listener(this));
          button.setAccessibilityDelegate(new View.AccessibilityDelegate() {
            public void onInitializeAccessibilityNodeInfo(View v,android.view.accessibility.AccessibilityNodeInfo node) {
              super.onInitializeAccessibilityNodeInfo(v,node);
              node.setContentDescription(button.getText());
            }
          });
          setContentView(button);
        }
      }`)
    execFileSync('javac',['-g:none','-Xlint:-options','-source','8','-target','8','-bootclasspath',
      join(sdkTools,'core-lambda-stubs.jar')+':'+jar,'-d',root,source],{env})
    const dir=join(root,'example/folds')
    const classes=readdirSync(dir).filter(p=>p.endsWith('.class')).sort().map(p=>join(dir,p))
    execFileSync(join(sdkTools,'d8'),['--release','--min-api','26','--file-per-class','--lib',jar,'--output',root,...classes],{env})
    const files=readdirSync(dir).filter(p=>p.endsWith('.dex')).sort()
    assert.ok(files.length>=10)
    assert.ok(files.indexOf('Start.dex')>0 && files.indexOf('Example.dex')>0)
    return cached=files.map(p=>new Uint8Array(readFileSync(join(dir,p))))
  } finally { rmSync(root,{recursive:true,force:true}) }
}

test('D8 class path links cross-file lifecycle, overloads, reflection, annotations, exceptions and clicks',sdkTest,t=>{
  const archive=zipSync({'AndroidManifest.xml':androidXML({application:'.Example'}),...members(buildImages())})
  const launch={}
  const images=dexProgram(archive,launch)
  const probe=runtime(images,'example.folds.Start',{application:launch.application})
  t.after(()=>probe.guest.close())
  assert.deepEqual(probe.draw(),['app:READY'])
  assert.deepEqual(probe.click(),['start8'])
  assert.deepEqual(probe.click(),['start9'])
  assert.deepEqual(images,buildImages())
})

const MiB=1024*1024
function extend(image,length) {
  assert.ok(length>=image.length && length%4===0)
  const result=new Uint8Array(length)
  result.set(image)
  const data=new DataView(result.buffer)
  data.setUint32(32,length,true)
  data.setUint32(104,length-data.getUint32(108,true),true)
  return result
}

test('large D8 class paths keep independent VM bytes across split headers and conflicting cache lines',sdkTest,t=>{
  // Give our own test classes trailing inert data. The second header starts
  // four bytes before the resident boundary. Each next one starts just
  // before the end of a page and aliases the preceding cache slot.
  const images=buildImages().map((img,i)=>i===0?extend(img,8*MiB-4):i<6?extend(img,8*MiB):img.slice())
  const probe=runtime(images,'example.folds.Start',{application:'example.folds.Example'})
  t.after(()=>probe.guest.close())
  // All further reads must come from the task's private data, including
  // misses made by the detached accessibility scanner on later clicks.
  for(const image of images)image.fill(0,0,Math.min(image.length,65536))
  assert.deepEqual(probe.draw(),['app:READY'])
  for(let i=0;i<6;i++) {
    const title=i===0?'app:READY':'start'+(7+i)
    assert.ok(probe.guest.accessibility().some(n=>n.label===title))
    assert.deepEqual(probe.click(),['start'+(8+i)])
  }
})

test('paged class paths reject corrupt headers and data references in the last partial page',sdkTest,()=>{
  const originals=buildImages()
  const first=extend(originals[0],8*MiB)
  const second=extend(originals[1],32*MiB+4096-4)
  const third=originals[2].slice()
  const start=()=>runtime([first,second,third],'example.folds.Start')
  third[0]=0
  assert.throws(start,/DEX/)
  third.set(originals[2])
  const data=new DataView(third.buffer)
  data.setUint32(data.getUint32(60,true),third.length-1,true)
  assert.throws(start,/DEX data offset/)
})

test('a virtual DEX plan is bounded and cannot be extended or linked while incomplete',()=>{
  let faults=0
  const vm=makeDex(new Proxy({
    failure(reason,detail){throw Error(reason+' '+detail)},
    dex_page(){faults++},
  },{get:(host,key)=>host[key]??(()=>0)}))
  assert.throws(()=>vm.plan_dex(128*MiB+1,3),/128 MiB/)
  assert.throws(()=>vm.plan_dex(0,0),/Invalid DEX class path/)
  assert.throws(()=>vm.plan_dex(128*MiB,33),/file count/)
  assert.equal(vm.plan_dex(128*MiB,2),8*MiB)
  assert.throws(()=>vm.plan_dex(80*MiB,2),/already loaded/)
  assert.throws(()=>vm.reserve_dex(64*MiB+4),/oversized DEX file/)
  vm.reserve_dex(64*MiB)
  assert.throws(()=>vm.link_dex('LProbe;'),/Incomplete DEX class path/)
  vm.reserve_dex(64*MiB)
  assert.throws(()=>vm.reserve_dex(112),/reserved size/)
  assert.equal(vm.bytes.byteLength,128*MiB)
  assert.equal(vm.image_end(),vm.image_start()+16*MiB+8+2048*4112)
  assert.equal(faults,0)
})

test('All DEX files have independent bounds and duplicate class definitions are rejected',sdkTest,()=>{
  const images=buildImages()
  const load=images=>runtime(images,'example.folds.Start')
  assert.throws(()=>load([...images,images[0]]),/Duplicate class/)
  assert.throws(()=>load([...images,new Uint8Array(111)]),/oversized DEX file/)
  assert.throws(()=>load([...images,null]),/Invalid DEX file/)
  const bad=images[0].slice()
  const view=new DataView(bad.buffer)
  // The string offset points inside a different file in the combined image.
  view.setUint32(view.getUint32(60,true),bad.byteLength+120,true)
  assert.throws(()=>load([bad,...images.slice(1)]),/DEX/)
  const badMember=images[1].slice()
  const second=new DataView(badMember.buffer)
  assert.ok(second.getUint32(88,true)>0)
  second.setUint16(second.getUint32(92,true),second.getUint32(64,true),true)
  assert.throws(()=>load([images[0],badMember,...images.slice(2)]),/member reference/)
  assert.throws(()=>load(Array(33).fill(images[0])),/oversized DEX file/)
  const broken=images[0].slice()
  const damaged=new DataView(broken.buffer)
  const classAt=damaged.getUint32(100,true)
  damaged.setUint32(classAt+8,damaged.getUint32(classAt,true),true)
  assert.throws(()=>load([broken,...images.slice(1)]),/superclass/)
  for (const [header,stride] of [[64,4],[80,8],[88,8]]) {
    const source=images.find(image=>new DataView(image.buffer).getUint32(header,true)>1)
    const copy=source.slice()
    const start=new DataView(copy.buffer).getUint32(header+4,true)
    copy.copyWithin(start+stride,start,start+stride)
    assert.throws(()=>load(images.map(img=>img===source?copy:img)),/Unsorted or duplicate/)
  }
})
