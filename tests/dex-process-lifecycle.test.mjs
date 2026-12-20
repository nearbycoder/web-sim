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

const workName = 'androidx.work.WorkManagerInitializer'
const work = metadata.replace(name,workName)
const components = `
  <service android:name=".Worker" android:enabled="false"/>
  <receiver android:name="Reschedule" android:enabled="false"/>
  <receiver android:name=".Elsewhere" android:process=":other"/>
`
let workerImage
function workerProgram() {
  return workerImage ??= compileWindowProbe('class Probe {}',{},{
    [name]:'class ProcessLifecycleInitializer {}',
    [workName]:'class WorkManagerInitializer {}',
    'androidx.startup.InitializationProvider':`class InitializationProvider extends android.content.ContentProvider {
      public boolean onCreate() {
        android.content.Context app=getContext().getApplicationContext();
        android.content.pm.PackageManager pm=app.getPackageManager();
        android.content.ComponentName self=new android.content.ComponentName(app,getClass());
        try {
          if (pm.getProviderInfo(self,0).metaData!=null) return false;
          int flags=android.content.pm.PackageManager.GET_META_DATA;
          android.content.pm.ProviderInfo info=pm.getProviderInfo(self,flags);
          if (!info.enabled || !info.name.equals(getClass().getName())) return false;
          if (!"androidx.startup".equals(info.metaData.getString("${workName}"))) return false;
          info.metaData.clear();
          android.os.Bundle data=pm.getProviderInfo(self,flags).metaData;
          if (data.size()!=2 || !"androidx.startup".equals(data.getString("${name}"))) return false;
          // The provider and Application each consume enough work to
          // expose accidental sharing of their initialization budgets.
          String mode=pm.getApplicationLabel(app.getApplicationInfo()).toString();
          if (mode.equals("Stuck")) while (true) {}
          int[] large=new int[4096];
          int copies=mode.equals("Overloaded") ? 500 : 250;
          for (int i=0; i<copies; i++) System.arraycopy(large,0,large,0,large.length);
          android.content.SharedPreferences p=app.getSharedPreferences("trace",0);
          p.edit().putString("seen",p.getString("seen","")+"provider/").commit();
          return true;
        } catch (android.content.pm.PackageManager.NameNotFoundException missing) {
          return false;
        }
      }
      public String getType(android.net.Uri uri){return null;}
      public android.net.Uri insert(android.net.Uri uri,android.content.ContentValues data){return null;}
      public int delete(android.net.Uri uri,String filter,String[] args){return 0;}
      public int update(android.net.Uri uri,android.content.ContentValues data,String filter,String[] args){return 0;}
      public android.database.Cursor query(android.net.Uri uri,String[] projection,String filter,String[] args,String sort){return null;}
    }`,
    'example.process.App':`class App extends android.app.Application {
      public void onCreate() {
        super.onCreate();
        int[] large=new int[4096];
        for (int i=0; i<250; i++) System.arraycopy(large,0,large,0,large.length);
        android.content.SharedPreferences p=getSharedPreferences("trace",0);
        p.edit().putString("seen",p.getString("seen","")+"app").commit();
      }
    }`,
    'example.process.Screen':`class Screen extends android.app.Activity {
      String inspect() {
        android.content.pm.PackageManager pm=getPackageManager();
        android.content.ComponentName service=new android.content.ComponentName(this,"example.process.Worker");
        android.content.ComponentName receiver=new android.content.ComponentName(this,"example.process.Reschedule");
        android.content.ComponentName remote=new android.content.ComponentName("external.package","example.process.Worker");
        int flags=android.content.pm.PackageManager.MATCH_DISABLED_COMPONENTS;
        try {
          try { pm.getServiceInfo(remote,flags); return "external"; }
          catch (android.content.pm.PackageManager.NameNotFoundException expected) {}
          try { pm.setComponentEnabledSetting(remote,1,1); return "external write"; }
          catch (SecurityException expected) {}
          try { pm.getReceiverInfo(receiver,0); return "enabled"; }
          catch (android.content.pm.PackageManager.NameNotFoundException expected) {}
          android.content.pm.ActivityInfo info=pm.getReceiverInfo(receiver,flags);
          if (info.enabled || !info.name.equals(receiver.getClassName())) return "receiver";
          if (pm.getComponentEnabledSetting(service)!=0 || pm.getServiceInfo(service,flags).enabled) return "service";
          pm.setComponentEnabledSetting(service,1,1);
          android.content.pm.ComponentInfo enabled=pm.getServiceInfo(service,0);
          if (!enabled.enabled || !getPackageName().equals(enabled.packageName)) return "disabled";
          if (startService(new android.content.Intent().setComponent(service))!=null) return "unexpected launch";
          pm.setComponentEnabledSetting(service,0,1);
          return "local";
        } catch (android.content.pm.PackageManager.NameNotFoundException missing) { return "missing"; }
      }
      public void onCreate(android.os.Bundle saved) {
        super.onCreate(saved);
        android.widget.TextView label=new android.widget.TextView(this);
        label.setText(getSharedPreferences("trace",0).getString("seen","absent")+"/"+inspect());
        setContentView(label);
      }
    }`,
  })
}

test('WorkManager startup uses the installed provider once and exposes only local component metadata',sdkTest,t=>{
  const {program:dex,launch}=readLaunch(workerProgram(),provider('',metadata+work)+components)
  assert.equal(launch.workManager,true)
  assert.deepEqual(launch.services,[])
  assert.deepEqual(launch.components,[
    {name:'example.process.Worker',receiver:false,enabled:false},
    {name:'example.process.Reschedule',receiver:true,enabled:false},
  ])
  const labels=[]
  const guest=openDex(dex,{
    android:{activity:'example.process.Screen',target:35,...launch},bundle:'example.process',title:'Startup',
  },{measure:(text,size)=>text.length*size/2,box(){},control(){},label:text=>labels.push(text)})
  t.after(guest.close)
  for (const dark of [false,true]){
    guest.configure(phone,dark)
    labels.length=0
    guest.render()
    assert.deepEqual(labels,['provider/app/local'])
  }
})

test('only an unambiguous enabled in-process startup provider can declare WorkManager',sdkTest,()=>{
  for (const [body,options] of [
    [provider('',work),'android:enabled="false"'],
    [provider('android:enabled="false"',work)],
    [provider('android:process=":other"',work)],
    [provider('',work.replace('androidx.startup','unrelated'))],
    [provider('',work+work)],
    [provider('',work).replace('androidx.startup.InitializationProvider','example.Unrelated')],
    [provider()+work],
    [work],
  ]) assert.equal(readLaunch(workerProgram(),body,options).launch.workManager,false,body)
})

test('provider startup caps both runaway instructions and excessive array work',sdkTest,t=>{
  const {program:dex,launch}=readLaunch(workerProgram(),provider('',metadata+work)+components)
  for (const [title,limit] of [['Stuck',/DEX instruction limit exceeded/],['Overloaded',/DEX work limit exceeded/]]) {
    const guest=openDex(dex,{
      android:{activity:'example.process.Screen',target:35,...launch},bundle:'example.process',title,
    },{measure:()=>0,box(){},control(){},label(){}})
    t.after(guest.close)
    assert.throws(()=>guest.configure(phone,false),limit)
  }
})
