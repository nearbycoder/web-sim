import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'
import { openDex } from '../runtime/android/dex.mjs'

// Startup has separate finite allowances for the Application, the Activity
// and the queued work after its content is installed. No per-worker resets.
const source = `
import android.app.Activity;
import android.app.Application;
import android.os.Bundle;
import android.widget.TextView;
import java.util.concurrent.locks.LockSupport;

class LoadingApp extends Application {
    static int result;
    static int load(int copies) {
        int[] data = new int[4096];
        for (int i = 0; i < copies; i++) System.arraycopy(data,0,data,0,data.length);
        int x = 0;
        while (x < 35000) x++;
        return x;
    }
    public void onCreate() {
        super.onCreate();
        result = load(330);
    }
}
class LoadedActivity extends Activity {
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        TextView label = new TextView(this);
        label.setText(LoadingApp.result + "/" + LoadingApp.load(150));
        setContentView(label);
    }
}
class RunawayApplication extends Application {
    public void onCreate() {
        super.onCreate();
        new Thread(() -> { while (true) {} }).start();
        LockSupport.park();
    }
}
class RunawayActivity extends Activity {
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        while (true) {}
    }
}
class HeavyActivity extends Activity {
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        LoadingApp.load(330);
    }
}
class HeavyWorker extends Application {
    public void onCreate() {
        super.onCreate();
        LoadingApp.load(220);
        Thread main = Thread.currentThread();
        new Thread(() -> { LoadingApp.load(220); LockSupport.unpark(main); }).start();
        LockSupport.park();
    }
}
class RestoreActivity extends Activity {
    TextView label;
    void restore() { LoadingApp.result = LoadingApp.load(330); }
    void install() { setContentView(label); }
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        label = new TextView(this);
        install();
        new Thread(this::restore).start();
    }
    public void onStart() {
        super.onStart();
        label.setText("restored " + LoadingApp.result);
    }
}
class DeferredInstall extends RestoreActivity {
    void install() {}
    public void onStart() { setContentView(label); super.onStart(); }
}
class ExcessCallbacks extends RestoreActivity {
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        new Thread(this::restore).start();
    }
}
class SpinCallback extends RestoreActivity {
    void restore() { while (true) {} }
}
class ParkedApp extends Application {
    static Thread worker;
    void restore() { LoadingApp.result = LoadingApp.load(330); }
    public void onCreate() {
        super.onCreate();
        worker = new Thread(() -> { LockSupport.park(); restore(); });
        worker.start();
    }
}
class SpinningApp extends ParkedApp {
    void restore() { while (true) {} }
}
class OverloadedApp extends ParkedApp {
    void restore() {
        super.restore();
        new Thread(() -> LoadingApp.load(330)).start();
    }
}
class ResumeActivity extends Activity {
    TextView label;
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        label = new TextView(this);
        setContentView(label);
        LockSupport.unpark(ParkedApp.worker);
    }
    public void onStart() {
        super.onStart();
        label.setText("resumed " + LoadingApp.result);
    }
}
class ExpensiveStart extends RestoreActivity {
    void restore() { LoadingApp.result = 1; }
    public void onStart() { super.onStart(); LoadingApp.load(330); }
}
class SaveFile extends Activity {
    int bytes() { return 1; }
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        try (java.io.FileOutputStream out = openFileOutput("data", MODE_PRIVATE)) { out.write(new byte[bytes()]); }
        catch (Exception e) { throw new RuntimeException(e); }
        setContentView(new TextView(this));
    }
}
class SaveLarge extends SaveFile { int bytes() { return 65536; } }
class RestoreApp extends Application {
    public void onCreate() { super.onCreate(); LoadingApp.result = LoadingApp.load(900); }
}
class InitialReads extends Application {
    public void onCreate() { super.onCreate(); LoadingApp.result = LoadingApp.load(410); }
}
class RestoredCalls extends Application {
    static void tick() {}
    public void onCreate() {
        super.onCreate();
        // D8 emits an invoke and a return for each call. This finite
        // workload falls between the two Application instruction caps.
        for (int i=0; i<115; i++) { ${'tick();'.repeat(1000)} }
    }
}
class ExcessRestore extends Application {
    public void onCreate() { super.onCreate(); LoadingApp.load(1000); }
}
class WriteThenRestore extends Application {
    public void onCreate() {
        super.onCreate();
        try (java.io.FileOutputStream out = openFileOutput("data", MODE_PRIVATE)) { out.write(1); }
        catch (Exception e) { throw new RuntimeException(e); }
        LoadingApp.load(900);
    }
}
class Consume extends Application {
    int bytes() { return 65536; }
    int copies() { return 1500; }
    void read() throws Exception {
        try (java.io.FileInputStream in = openFileInput("data")) { in.read(new byte[bytes()]); }
    }
    public void onCreate() {
        super.onCreate();
        try { read(); } catch (Exception e) { throw new RuntimeException(e); }
        LoadingApp.result = LoadingApp.load(copies());
    }
}
class ConsumeTwice extends Consume {
    int bytes() { return 16384; }
    void read() throws Exception { super.read(); super.read(); }
}
class ConsumePastCap extends Consume { int copies() { return 1700; } }
class ConsumeReadAhead extends Consume {
    void read() throws Exception {
        try (java.io.Reader in = new java.io.InputStreamReader(openFileInput("data"),"UTF-8")) {
            in.read(new char[8192]);
        }
    }
}
class ConsumeRewrite extends Consume {
    void read() throws Exception {
        try (java.io.FileOutputStream out = openFileOutput("data",MODE_PRIVATE)) {
            out.write(new byte[65536]);
        }
        super.read();
    }
}
`
let image
function launch(activity, application) {
  image ??= compileJava(source)
  return runtime(image, activity, {application})
}

test('Application startup and initial Activity construction have separate finite budgets', sdkTest, t => {
  const {guest, draw} = launch('LoadedActivity', 'LoadingApp')
  t.after(() => guest.close())
  assert.deepEqual(draw(), ['35000/35000'])
})

test('a worker cannot reset its Application’s work budget by waking the main thread', sdkTest, () => {
  assert.throws(() => launch('LoadedActivity', 'HeavyWorker'), /DEX work limit exceeded/)
})

test('an installed Activity can restore state from queued work before onStart', sdkTest, t => {
  const {guest, draw} = launch('RestoreActivity')
  t.after(guest.close)
  assert.deepEqual(draw(), ['restored 35000'])
})

test('a parked startup worker and its children share the bounded onCreate callback allowance', sdkTest, t => {
  const {guest, draw} = launch('ResumeActivity', 'ParkedApp')
  t.after(guest.close)
  assert.deepEqual(draw(), ['resumed 35000'])
  assert.throws(() => launch('ResumeActivity', 'SpinningApp'), /DEX instruction limit exceeded/)
  assert.throws(() => launch('ResumeActivity', 'OverloadedApp'), /DEX work limit exceeded/)
})

test('one finite allowance covers the entire post-create queue and stops at onStart', sdkTest, () => {
  assert.throws(() => launch('ExcessCallbacks'), /DEX work limit exceeded/)
  assert.throws(() => launch('SpinCallback'), /DEX instruction limit exceeded/)
  assert.throws(() => launch('DeferredInstall'), /DEX work limit exceeded/)
  assert.throws(() => launch('ExpensiveStart'), /DEX work limit exceeded/)
})

test('a fresh Application can finish its initial reads before the Activity starts',sdkTest,t=>{
  const {guest,draw}=launch('LoadedActivity','InitialReads')
  t.after(guest.close)
  assert.deepEqual(draw(),['35000/35000'])
})

test('a larger Application budget does not carry into the Activity', sdkTest, () => {
  assert.throws(() => launch('HeavyActivity', 'LoadingApp'), /DEX work limit exceeded/)
  assert.throws(() => launch('HeavyActivity'), /DEX work limit exceeded/)
})

test('both component instruction limits still stop runaway code', sdkTest, () => {
  assert.throws(() => launch('LoadedActivity', 'RunawayApplication'), /DEX instruction limit exceeded/)
  assert.throws(() => launch('RunawayActivity', 'LoadingApp'), /DEX instruction limit exceeded/)
})

test('only nonempty files restored before Application startup qualify for its separate work cap', sdkTest, () => {
  image ??= compileJava(source)
  const disk = { save(bytes){this.snapshot=bytes.slice()}, invalid(){assert.fail('Invalid snapshot')} }
  function start(application,activity='LoadedActivity') {
    const guest = openDex(image,{android:{activity,application,target:35},bundle:'example.probe',title:'Probe'},{
      measure:(value,size)=>value.length*size/2,box(){},label(){},control(){},
    },undefined,undefined,disk)
    try { guest.configure(phone,false) } finally { guest.close() }
  }
  assert.throws(() => start('RestoreApp'), /DEX work limit exceeded/)
  assert.throws(() => start('RestoredCalls'), /DEX instruction limit exceeded/)
  assert.throws(() => launch('LoadedActivity','WriteThenRestore'), /DEX work limit exceeded/)
  start(undefined,'SaveFile')
  assert.ok(disk.snapshot?.length)
  start('RestoreApp')
  start('RestoredCalls')
  assert.throws(() => start('ExcessRestore'), /DEX work limit exceeded/)
  assert.throws(() => start('RestoreApp','HeavyActivity'), /DEX work limit exceeded/)
  assert.throws(() => start('RunawayApplication'), /DEX instruction limit exceeded/)
  start(undefined,'SaveLarge')
  start('Consume')
  assert.throws(() => start('ConsumeTwice'), /DEX work limit exceeded/)
  assert.throws(() => start('ConsumePastCap'), /DEX work limit exceeded/)
  assert.throws(() => start('ConsumeReadAhead'), /DEX work limit exceeded/)
  assert.throws(() => start('ConsumeRewrite'), /DEX work limit exceeded/)
})
