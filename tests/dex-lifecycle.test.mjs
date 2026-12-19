import assert from 'node:assert/strict'
import test from 'node:test'
import { byId, metrics } from '../runtime/devices.mjs'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

// Let javac check all 21 method signatures against the Android SDK. The
// short event names keep the entire callback order visible in one TextView.
const events = {Created:'C', Started:'S', Resumed:'R', Paused:'P', Stopped:'T', SaveInstanceState:'V', Destroyed:'D'}
const callbacks = Object.entries(events).flatMap(([name,code]) => {
  const bundle = name==='Created' || name==='SaveInstanceState'
  return [['Pre','-'],['','='],['Post','+']].map(([prefix,phase]) => `
    @Override public void onActivity${prefix}${name}(Activity a${bundle?', Bundle b':''}) {
        observe(a,"${code}${phase}",${bundle?'b':'null'});
    }`)
}).join('\n')

const source = `
import android.app.Activity;
import android.app.Application;
import android.os.Bundle;
import android.widget.TextView;

class Trace {
    static String log = "";
    static Bundle saved;
    static int generation;
    static void add(String token) { log += token; }
    static void show(TextView view) {
        view.setText(log);
        log = "";
    }
}

class Recorder implements Application.ActivityLifecycleCallbacks {
    final String id;
    final Activity owner;
    Recorder(String name, Activity local) { id = name; owner = local; }
    ${callbacks}
    void observe(Activity a, String event, Bundle state) {
        if (owner != null && owner != a) Trace.add("stale listener");
        if (id.equals("a") && event.equals("V-")) {
            Trace.saved = state;
            state.putInt("pre", 42);
        }
        if ((event.startsWith("V") || event.startsWith("C")) && state != Trace.saved)
            Trace.add("wrong Bundle");
        if (event.equals("V=") && state.getInt("next") != Trace.generation + 1)
            Trace.add("missing Activity save");
        Trace.add(event + id);
        if (!id.equals("b")) return;
        if (event.equals("V+")) state.putInt("post", 17);
        if (event.equals("R+") || (event.equals("T+") && !a.isChangingConfigurations()))
            Trace.show(((Tracked)a).view);
        if (event.equals("D+") && !a.isChangingConfigurations()) a.finish();
    }
}
class Inherited extends Recorder {
    Inherited(String name, Activity owner) { super(name, owner); }
}
class TracingApp extends Application {
    @Override public void onCreate() {
        super.onCreate();
        Trace.add("app/");
        registerActivityLifecycleCallbacks(new Inherited("a", null));
        registerActivityLifecycleCallbacks(new Inherited("b", null));
    }
}
class Tracked extends Activity {
    TextView view;
    @Override public void onCreate(Bundle state) {
        Trace.generation++;
        Trace.add("C(");
        registerActivityLifecycleCallbacks(new Inherited("x", this));
        super.onCreate(state);
        Trace.add(")");
        registerActivityLifecycleCallbacks(new Inherited("y", this));
        if (state != Trace.saved || (state == null) != (Trace.generation == 1))
            Trace.add("wrong create state");
        if (state != null && (state.getInt("post") != 17 || state.getInt("next") != Trace.generation))
            Trace.add("missing saved data");
        view = new TextView(this);
        setContentView(view);
    }
    @Override public void onStart() { Trace.add("S("); super.onStart(); Trace.add(")"); }
    @Override public void onResume() { Trace.add("R("); super.onResume(); Trace.add(")"); }
    @Override public void onPause() { Trace.add("P("); super.onPause(); Trace.add(")"); }
    @Override public void onStop() { Trace.add("T("); super.onStop(); Trace.add(")"); }
    @Override public void onDestroy() { Trace.add("D("); super.onDestroy(); Trace.add(")"); }
    @Override public void onRestart() { super.onRestart(); Trace.add("restart/"); }
    @Override public void onPostCreate(Bundle state) { super.onPostCreate(state); Trace.add("postCreate/"); }
    @Override public void onPostResume() { super.onPostResume(); Trace.add("postResume/"); }
    @Override public void onSaveInstanceState(Bundle state) {
        if (state != Trace.saved || state.getInt("pre") != 42) Trace.add("missing observer save");
        state.putInt("next", Trace.generation + 1);
        Trace.add("V(");
        super.onSaveInstanceState(state);
        Trace.add(")");
    }
    @Override public void onRestoreInstanceState(Bundle state) {
        super.onRestoreInstanceState(state);
        if (state != Trace.saved || state.getInt("post") != 17) Trace.add("wrong restore state");
        Trace.add("restore/");
    }
}
public class Probe extends Tracked {}

// Only override the required methods and the two start hooks. The SDK's
// other pre/post methods are defaults. The first observer in each list
// replaces itself inside the call to super.onStart().
class Replace implements Application.ActivityLifecycleCallbacks {
    final String id;
    final Activity local;
    Replace(String name, Activity owner) { id = name; local = owner; }
    public void onActivityPreStarted(Activity a) { Trace.add(id); }
    public void onActivityStarted(Activity a) {
        if (local != null && a != local) Trace.add("stale");
        Trace.add(id);
        if (id.equals("A")) {
            a.getApplication().unregisterActivityLifecycleCallbacks(this);
            a.getApplication().registerActivityLifecycleCallbacks(new Replace("C", null));
        }
        if (id.equals("X")) {
            a.unregisterActivityLifecycleCallbacks(this);
            a.registerActivityLifecycleCallbacks(new Replace("Z", a));
        }
    }
    public void onActivityPostStarted(Activity a) { Trace.add(id); }
    public void onActivityResumed(Activity a) { Trace.add(id); }
    public void onActivityCreated(Activity a, Bundle b) {}
    public void onActivityPaused(Activity a) {}
    public void onActivityStopped(Activity a) {}
    public void onActivitySaveInstanceState(Activity a, Bundle b) {}
    public void onActivityDestroyed(Activity a) {}
}
class ChangingApp extends Application {
    public void onCreate() {
        super.onCreate();
        registerActivityLifecycleCallbacks(new Replace("A", null));
        registerActivityLifecycleCallbacks(new Replace("B", null));
    }
}
class Changing extends Activity {
    TextView view;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        view = new TextView(this);
        setContentView(view);
        registerActivityLifecycleCallbacks(new Replace("X", this));
        registerActivityLifecycleCallbacks(new Replace("Y", this));
    }
    public void onStart() { Trace.add("("); super.onStart(); Trace.add(")"); }
    public void onPostResume() { super.onPostResume(); Trace.show(view); }
}
class Once extends Replace {
    Once(Activity activity) { super("Q", activity); }
    @Override public void onActivityPreStarted(Activity a) {
        super.onActivityPreStarted(a);
        a.unregisterActivityLifecycleCallbacks(this);
    }
}
class DefaultAppActivity extends Changing {
    @Override public void onCreate(Bundle state) {
        if (state == null) {
            getApplication().registerActivityLifecycleCallbacks(new Replace("A", null));
            getApplication().registerActivityLifecycleCallbacks(new Replace("B", null));
        }
        super.onCreate(state);
        registerActivityLifecycleCallbacks(new Once(this));
    }
}
`

const landscape = metrics(byId.get('pixel-7'),false,true)
let dex
function launch(t,activity='Probe',application='TracingApp') {
  const task = runtime(dex ??= compileJava(source),activity,{application})
  t.after(()=>task.guest.close())
  return task
}

// a,b belong to the Application. x,y belong to the current Activity.
// Parentheses bracket the call to super. The post-resume phase follows
// onPostResume, and registration after super only participates from post.
function phase(event,order) {
  return [...order].map(id=>event+id).join('')
}
function transition(name,pre,normal,post,after='') {
  return phase(name+'-',pre)+name+'('+phase(name+'=',normal)+')'+after+phase(name+'+',post)
}
const create = transition('C','ab','abx','xyab')
const start = transition('S','abxy','abxy','xyab')
const resume = transition('R','abxy','abxy','xyab','postResume/')
const down = name => transition(name,'abyx','yxab','yxab')
const stopped = down('P')+down('T')
const fresh = create+start+'postCreate/'+resume
const restored = create+start+'restore/postCreate/'+resume

test('Application and inherited Activity callbacks bracket super across launch, pause and resume',sdkTest,t=>{
  const {guest,draw} = launch(t)
  assert.deepEqual(draw(),['app/'+fresh])
  guest.suspend(true)
  guest.suspend(true)
  assert.deepEqual(draw(),[stopped])
  guest.suspend(false)
  guest.suspend(false)
  assert.deepEqual(draw(),['restart/'+start+resume])
  assert.equal(guest.finished(),false)
  guest.destroy()
  assert.equal(guest.finished(),true,'post-destroy listener ran on final teardown')
})

test('rotation shares the saved Bundle across observers and replaces only the Activity listeners',sdkTest,t=>{
  const {guest,draw} = launch(t)
  const rotated = stopped+down('V')+down('D')+restored
  for (const display of [landscape,phone,landscape]) {
    assert.equal(guest.configure(display,false),true)
    assert.deepEqual(draw(),[rotated])
    assert.equal(guest.configure(display,false),false)
    assert.deepEqual(draw(),[rotated])
  }
})

test('observer replacement uses a snapshot for the current phase and fresh lists on recreation',sdkTest,t=>{
  const {guest,draw} = launch(t,'Changing','ChangingApp')
  assert.deepEqual(draw(),['ABXY(ABXY)YZBCBCYZ'])
  guest.suspend(true)
  guest.suspend(false)
  assert.deepEqual(draw(),['BCYZ(BCYZ)YZBCBCYZ'])
  // Each local observer holds its Activity. Force multiple collections
  // while the process-level observers stay alive across recreations.
  for(let i=0;i<640;i++) {
    assert.equal(guest.configure(i%2 ? phone : landscape,false),true)
    assert.deepEqual(draw(),['BCXY(BCXY)YZBCBCYZ'])
  }
})

test('the default Application survives rotation while stopped and an activity pre-hook can detach itself',sdkTest,t=>{
  const {guest,draw} = launch(t,'DefaultAppActivity','android.app.Application')
  assert.deepEqual(draw(),['ABXYQ(ABXY)YZBCBCYZ'])
  guest.suspend(true)
  assert.equal(guest.configure(landscape,false),true)
  assert.deepEqual(draw(),['BCXYQ(BCXY)YZBCBCYZ'])
  guest.suspend(false)
  assert.deepEqual(draw(),['BCYZ(BCYZ)YZBCBCYZ'])
})
