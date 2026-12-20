import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { unzipSync, zipSync } from 'fflate'
import { openDex } from '../runtime/android/dex.mjs'
import { dexProgram } from '../runtime/android/package.mjs'
import { phone, sdkTest } from './dex-helpers.mjs'
import { compileWindowProbe } from './dex-window-helpers.mjs'

const sdk=process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || resolve('.work/android-sdk')
const name='androidx.lifecycle.ProcessLifecycleInitializer'
const metadata=`<meta-data android:name="${name}" android:value="androidx.startup"/>`
function provider(options='',body=metadata) {
  return `<provider android:name="androidx.startup.InitializationProvider"
      android:authorities="example.process.startup" android:exported="false" ${options}>${body}</provider>`
}
function readLaunch(image,body,application='') {
  const dir=mkdtempSync(join(tmpdir(),'web-sim-process-'))
  try {
    const manifest=join(dir,'AndroidManifest.xml'), archive=join(dir,'resources.apk')
    writeFileSync(manifest,`
      <manifest xmlns:android="http://schemas.android.com/apk/res/android" package="example.process">
        <uses-sdk android:minSdkVersion="26" android:targetSdkVersion="35"/>
        <application android:name=".App" ${application}>
          <activity android:name=".Screen"/>
          ${body}
        </application>
      </manifest>`)
    execFileSync(join(sdk,'build-tools/35.0.0/aapt2'),['link','--manifest',manifest,
      '-I',join(sdk,'platforms/android-35/android.jar'),'-o',archive])
    const launch={}
    const program=dexProgram(zipSync({...unzipSync(readFileSync(archive)),'classes.dex':image}),launch)
    return {launch, program}
  } finally { rmSync(dir,{recursive:true,force:true}) }
}

// Real D8 classes with AndroidX entry-point signatures. The only evidence of
// discovery is the value written by their bytecode before Application.onCreate.
let image
function program() {
  return image ??= compileWindowProbe('class Probe {}',{},{
    'androidx.startup.InitializationProvider':'class InitializationProvider {}',
    [name]:'class ProcessLifecycleInitializer {}',
    'androidx.startup.AppInitializer':`final class AppInitializer {
      private final android.content.Context context;
      AppInitializer(android.content.Context ctx) { context=ctx; }
      public static AppInitializer getInstance(android.content.Context ctx) { return new AppInitializer(ctx); }
      void discoverAndInitialize(android.os.Bundle metadata) {
        if (!"androidx.startup".equals(metadata.getString("${name}"))) return;
        android.content.SharedPreferences p=context.getSharedPreferences("trace",0);
        p.edit().putString("seen",p.getString("seen","")+"registered/").commit();
      }
    }`,
    'example.process.App':`class App extends android.app.Application {
      public void onCreate() {
        super.onCreate();
        android.content.SharedPreferences p=getSharedPreferences("trace",0);
        p.edit().putString("seen",p.getString("seen","")+"created").commit();
      }
    }`,
    'example.process.Screen':`class Screen extends android.app.Activity {
      public void onCreate(android.os.Bundle b) {
        super.onCreate(b);
        android.widget.TextView t=new android.widget.TextView(this);
        t.setText(getSharedPreferences("trace",0).getString("seen","absent"));
        setContentView(t);
      }
    }`,
  })
}

test('enabled process lifecycle discovery runs once before Application even on recreation',sdkTest,t=>{
  for(const enabled of [true,false]){
    const {program:dex,launch}=readLaunch(program(),provider(enabled?'':'android:enabled="false"'))
    assert.equal(launch.processLifecycle,enabled)
    const labels=[]
    const guest=openDex(dex,{
      android:{activity:'example.process.Screen',target:35,...launch},bundle:'example.process',title:'Startup',
    },{measure:(text,size)=>text.length*size/2,box(){},control(){},label:text=>labels.push(text)})
    t.after(()=>guest.close())
    for (const dark of [false,true]){
      guest.configure(phone,dark)
      labels.length=0
      guest.render()
      assert.deepEqual(labels,[enabled?'registered/created':'created'])
    }
  }
})
test('unrelated, wrong-process and disabled declarations cannot enable process lifecycle',sdkTest,()=>{
  for (const [body,options] of [
    [provider(),'android:enabled="false"'],
    [provider('android:process=":remote"')],
    [provider('',metadata.replace('androidx.startup','unrelated'))],
    [provider('',metadata.replace(name,'example.Other'))],
    [provider('',metadata+metadata)],
    [provider('','')+metadata],
    [provider().replace('androidx.startup.InitializationProvider','example.Unrelated')],
    [metadata],
    [''],
  ]) assert.equal(readLaunch(program(),body,options).launch.processLifecycle,false,body)
})
