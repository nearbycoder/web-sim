import assert from 'node:assert/strict'
import { dirname } from 'node:path'
import { buildTestAPK } from './dex-fixture.mjs'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import test from 'node:test'
import 'fake-indexeddb/auto'
import { openDex } from '../runtime/android/dex.mjs'
import { primaryDex, unpackAPK } from '../runtime/android/package.mjs'
import { openDexPreferences } from '../web/dex-preferences.mjs'
import { openAppStorage } from '../web/storage.mjs'
import { phone, sdkTest } from './dex-helpers.mjs'

// A real unsigned APK with an Application, a button and no permissions.
// The only input to the runtime is the original packaged D8 executable.
const manifest=`<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="example.preferences" android:versionCode="1" android:versionName="1">
    <uses-sdk android:minSdkVersion="23" android:targetSdkVersion="35"/>
    <application android:name=".Probe$Startup" android:label="Preferences">
        <activity android:name=".Probe" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>`
const source=String.raw`
package example.preferences;
import android.app.*;
import android.content.*;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import java.util.*;

public final class Probe extends Activity implements View.OnClickListener {
    static final String STORE="state🪐";
    public static final class Startup extends Application {
        static int initial;
        public void onCreate() {
            super.onCreate();
            initial=getSharedPreferences(STORE,0).getInt("phase",0);
        }
    }
    Button button;
    SharedPreferences p,second;
    public void onCreate(Bundle bundle) {
        super.onCreate(bundle);
        p=getSharedPreferences(STORE,0);
        second=getSharedPreferences("another",0);
        button=new Button(this);
        button.setAllCaps(false);
        button.setOnClickListener(this);
        setContentView(button);
        show();
    }
    void show() {
        final int step=p.getInt("phase",0);
        boolean ok=!p.contains("staged");
        if(step==0)ok=ok && p.getAll().size()==0 && !second.contains("label");
        if(step>=1)ok=ok && "secondary".equals(second.getString("label",""));
        if(step==1) {
            Set<String> set=p.getStringSet("set",null);
            ok=ok && p.getBoolean("flag",false) && p.getInt("int",7)==Integer.MIN_VALUE &&
                p.getFloat("float",0)==-0.125f && p.getLong("long",0)==Long.MAX_VALUE-11 &&
                p.getLong("min",0)==Long.MIN_VALUE && "🪐\0Café".equals(p.getString("label",null)) &&
                set!=null && set.size()==2 && set.contains("first") && set.contains("🌿") &&
                p.getAll().size()==8;
            if(set!=null)set.add("not saved");
        }
        if(step==2)ok=ok && !p.contains("flag") && !p.contains("label") && !p.contains("set") &&
            p.getLong("long",0)==Long.MAX_VALUE-11 && p.getAll().size()==5;
        if(step==3)ok=ok && p.getAll().size()==2 && p.getInt("added",0)==-7;
        button.setText(ok ? "Start "+Startup.initial+" phase "+step : "Bad state");
    }
    public void onClick(View v) {
        final int step=p.getInt("phase",0);
        if(step==0) {
            Set<String> set=new LinkedHashSet<String>();
            set.add("first"); set.add("🌿");
            SharedPreferences.Editor edit=p.edit().putInt("phase",1).putString("label","🪐\0Café")
                .putLong("long",Long.MAX_VALUE-11).putLong("min",Long.MIN_VALUE)
                .putInt("int",Integer.MIN_VALUE).putBoolean("flag",true).putFloat("float",-0.125f)
                .putStringSet("set",set);
            set.add("later");
            if(p.contains("phase") || !edit.commit()) {button.setText("Commit failed"); return;}
            second.edit().putString("label","secondary").apply();
            p.edit().putString("staged","never committed");
        } else if(step==1) {
            p.edit().putInt("phase",2).remove("flag").putString("label",null).putStringSet("set",null).apply();
        } else if(step==2) {
            // Android applies clear first, even if entries were staged before it.
            p.edit().putInt("added",-7).clear().putInt("phase",3).commit();
        } else {
            p.edit().clear().apply();
            second.edit().clear().commit();
        }
        show();
    }
}`

let apk
function build() {
  return apk ??= buildTestAPK(source,manifest)
}

function launch(app,disk) {
  const original=build(),dex=primaryDex(original)
  const labels=[],buttons=[]
  const task=openDex(dex,app,{
    measure:(s,n)=>s.length*n/2,box(){},
    label:s=>labels.push(s),control:id=>buttons.push(id),
  },undefined,undefined,disk)
  function draw() {
    labels.length=buttons.length=0
    task.render()
    assert.equal(buttons.length,1)
    return labels.join(' ')
  }
  task.configure(phone,false)
  return {task,draw,click(){task.activate(buttons[0]);return draw()}}
}

test('SDK-built APK restores only committed typed values before Application.onCreate',sdkTest,async()=>{
  const original=build().slice(),{app}=await unpackAPK(original)
  assert.equal(app.android.internet,false)
  const profile=crypto.randomUUID()
  const notices=[]
  const open=(id=profile,build=app)=>openDexPreferences(build,s=>notices.push(s),id)
  const disk=await openAppStorage(profile,app)
  await disk.save({cookies:{independent:true},preferences:[['other','untouched']]})
  for(const [start,end] of [[0,1],[1,2],[2,3],[3,0]]) {
    const prefs=await open()
    const {task,draw,click}=launch(app,prefs)
    assert.equal(draw(),`Start ${start} phase ${start}`)
    assert.equal(click(),`Start ${start} phase ${end}`)
    if(start===0) {
      // Exercise the shared GC scratch while committed names, strings and
      // boxed values remain live and a different editor is still staged.
      for(let i=0;i<80;i++) {
        task.configure(phone,!(i%2))
        assert.equal(draw(),'Start 0 phase 1')
      }
    }
    task.suspend(true)
    task.suspend(false)
    task.destroy()
    await prefs.flush()
    if(start===0) {
      for(const other of [await open(crypto.randomUUID()),await open(profile,{...app,revision:'different'}),
          await open(profile,{...app,bundle:'different.package'})]) {
        const guest=launch(app,other)
        assert.equal(guest.draw(),'Start 0 phase 0')
        guest.task.destroy()
      }
    }
  }
  const final=launch(app,await open())
  assert.equal(final.draw(),'Start 0 phase 0')
  final.task.destroy()
  assert.deepEqual(await disk.load(['cookies','preferences']),{cookies:{independent:true},preferences:[['other','untouched']]})
  assert.deepEqual(notices,[])
  assert.deepEqual(build(),original)
})

test('fresh browser realms reload per tab and keep a denied-storage sandbox usable',sdkTest,async()=>{
  const bytes=build(),{app}=await unpackAPK(bytes),dex=primaryDex(bytes)
  const {outputFiles}=buildSync({
    stdin:{resolveDir:dirname(fileURLToPath(import.meta.url)),contents:
      "export {dexActivity} from '../web/dex.ts'; export {openDexPreferences} from '../web/dex-preferences.mjs'"},
    write:false,format:'iife',globalName:'sandbox',bundle:true,
  })
  const ctx={
    clearRect(){},setTransform(){},beginPath(){},roundRect(){},fill(){},stroke(){},
    arc(){},moveTo(){},lineTo(){},measureText:text=>({width:text.length*10}),fillText(){},
  }
  const surface={getContext:()=>ctx,setAttribute(){},remove(){}}
  async function browser(tab,opener,denied=false) {
    const notices=[],errors=[]
    const sessionStorage={getItem:k=>tab.get(k),setItem:(k,v)=>tab.set(k,v)}
    const realm={
      sessionStorage,opener,crypto,queueMicrotask,TextEncoder,TextDecoder,
      indexedDB:denied?undefined:indexedDB,IDBKeyRange,
      performance:{now:()=>performance.now(),getEntriesByType:()=>[{type:opener?'navigate':'reload'}]},
      document:{createElement:()=>surface},
    }
    const ui=runInNewContext(outputFiles[0].text+';sandbox',realm)
    const disk=await ui.openDexPreferences(app,message=>notices.push(message))
    const session=ui.dexActivity({
      app,display:phone,dark:false,mount:{append(){}},frame(){},source(){},ready(){},
      home(){},log(){},error:message=>errors.push(message),
    },dex,undefined,disk)
    const label=()=>session.inspect().text[0]
    const tap=()=>{
      const {x,y,width,height}=session.inspect().controls[0]
      const point={x:x+width/2,y:y+height/2}
      session.touch('down',point)
      session.touch('up',point)
    }
    async function close() {
      session.dispose()
      await disk.flush()
      assert.deepEqual(errors,[])
      if(!denied)assert.deepEqual(notices,[])
    }
    return {label,tap,session,notices,close}
  }
  const tab=new Map()
  const initial=await browser(tab)
  assert.equal(initial.label(),'Start 0 phase 0')
  initial.tap()
  assert.equal(initial.label(),'Start 0 phase 1')
  // Reopen synchronously, before the asynchronous encrypted write completes.
  initial.session.restart()
  assert.equal(initial.label(),'Start 1 phase 1')
  await initial.close()
  const other=await browser(new Map(tab),{})
  assert.equal(other.label(),'Start 0 phase 0')
  await other.close()
  const reloaded=await browser(tab)
  assert.equal(reloaded.label(),'Start 1 phase 1')
  await reloaded.close()
  assert.deepEqual([...tab.keys()],['web-sim.profile'])
  const denied=await browser(new Map(),undefined,true)
  denied.tap()
  denied.session.restart()
  assert.equal(denied.label(),'Start 1 phase 1')
  assert.equal(denied.notices.length,1)
  assert.match(denied.notices[0],/temporary/)
  await denied.close()
})

test('malformed preference records are contained and never overwritten by fallback state',sdkTest,async()=>{
  const {app}=await unpackAPK(build())
  const profile=crypto.randomUUID()
  const disk=await openAppStorage(profile,app)
  const prefs=await openDexPreferences(app,undefined,profile)
  const first=launch(app,prefs)
  first.draw()
  first.click()
  first.task.destroy()
  await prefs.flush()
  const valid=prefs.snapshot
  assert.ok(valid instanceof Uint8Array&&valid.length>=32)
  for(const data of [valid.slice(0,-8),valid.slice(0,-1),Uint8Array.of(7,0,0,0,0,0,0,0),new Uint8Array(1048584)]) {
    await disk.save({dexPreferences:data})
    const notices=[]
    const restored=await openDexPreferences(app,s=>notices.push(s),profile)
    const guest=launch(app,restored)
    assert.equal(guest.draw(),'Start 0 phase 0')
    assert.equal(guest.click(),'Start 0 phase 1')
    guest.task.destroy()
    await restored.flush()
    assert.equal(notices.length,1)
    assert.deepEqual((await disk.load(['dexPreferences'])).dexPreferences,data)
  }
})

test('a stale task cannot write past a storage reset and receives a single warning',async()=>{
  const app={bundle:'example.local',revision:'f'.repeat(64)}
  const profile=crypto.randomUUID(),notices=[]
  const prefs=await openDexPreferences(app,s=>notices.push(s),profile)
  const store=await openAppStorage(profile,app)
  const scratch=new Uint8Array([0,1,2,3,4,5,6])
  prefs.save(scratch.subarray(2,5))
  scratch.fill(99)
  assert.equal(await prefs.flush(),true)
  assert.deepEqual((await store.load(['dexPreferences'])).dexPreferences,Uint8Array.of(2,3,4))
  await store.clear()
  prefs.save(Uint8Array.of(1))
  await prefs.flush()
  prefs.save(Uint8Array.of(2))
  assert.equal(await prefs.flush(),false)
  assert.equal(notices.length,1)
  assert.match(notices[0],/temporary/)
  assert.deepEqual(prefs.snapshot,Uint8Array.of(2))
  assert.deepEqual(await store.load(['dexPreferences']),{dexPreferences:[]})
})
