import assert from 'node:assert/strict'
import test from 'node:test'
import { byId, metrics } from '../runtime/devices.mjs'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

// A single SDK-built DEX. Each test launches a fresh process, and all
// identity, lifecycle and Bundle checks happen inside the Java guest.
const source = `
import android.app.Activity;
import android.content.res.Configuration;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.Button;
import android.widget.TextView;

class Model {
    int hits;
}

class Retaining extends Activity {
    static Model expected;
    static Retaining previous;
    static int saves, retains, destroys;
    static String problem;
    Model model, incoming;
    Button button;
    int generation, snapshot;
    boolean started, restored, posted, paused, stopped, saved, retained;

    void check(boolean ok, String message) {
        if (!ok && problem == null) problem = message;
    }
    void show() {
        Configuration config = getResources().getConfiguration();
        String axis = config.orientation == Configuration.ORIENTATION_LANDSCAPE ? "L" : "P";
        boolean dark = (config.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        button.setText(problem != null ? problem :
            axis + (dark ? "d" : "l") + "/" + generation + "/" + snapshot + "/" + model.hits);
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        generation = state == null ? 0 : state.getInt("generation");
        snapshot = state == null ? -1 : state.getInt("snapshot");
        check(!isChangingConfigurations() && this != previous, "reused activity");
        check(previous == null || previous.isChangingConfigurations(), "lost old flag");
        check(saves == generation && retains == generation && destroys == generation, "callback count");
        incoming = (Model) getLastNonConfigurationInstance();
        check(incoming == expected && (incoming == null) == (state == null), "model identity");
        model = incoming == null ? new Model() : incoming;
        expected = null;
        previous = null;
        button = new Button(this);
        button.setAllCaps(false);
        button.setOnClickListener(v -> { model.hits++; show(); });
        setContentView(button);
    }
    public void onStart() {
        super.onStart();
        check(getLastNonConfigurationInstance() == incoming, "start identity");
        started = true;
    }
    public void onRestoreInstanceState(Bundle state) {
        super.onRestoreInstanceState(state);
        check(started && !restored && getLastNonConfigurationInstance() == model, "restore identity");
        check(state.getInt("snapshot") == snapshot, "snapshot changed");
        restored = true;
    }
    public void onPostCreate(Bundle state) {
        super.onPostCreate(state);
        check(started && !posted && restored == (state != null), "restore order");
        check(getLastNonConfigurationInstance() == incoming, "post-create identity");
        posted = true;
    }
    public void onResume() {
        super.onResume();
        incoming = null;
        paused = stopped = false;
        check(posted && !isChangingConfigurations() && getLastNonConfigurationInstance() == null, "stale on resume");
        show();
    }
    public void onPause() {
        super.onPause();
        check(!paused, "paused twice");
        paused = true;
    }
    public void onStop() {
        super.onStop();
        check(paused && !stopped, "stop order");
        stopped = true;
        if (!isChangingConfigurations()) button.setText("stopped");
    }
    public void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        check(isChangingConfigurations() && stopped && !saved, "unexpected save");
        saved = true;
        saves++;
        out.putInt("generation", generation + 1);
        out.putInt("snapshot", model.hits);
    }
    public Object onRetainNonConfigurationInstance() {
        check(super.onRetainNonConfigurationInstance() == null, "unexpected framework value");
        check(isChangingConfigurations() && saved && !retained, "unexpected retain");
        retained = true;
        retains++;
        previous = this;
        expected = model;
        model.hits += 10;
        return model;
    }
    public void onDestroy() {
        super.onDestroy();
        if (isChangingConfigurations()) {
            check(saved && retained && expected == model, "destroy order");
            destroys++;
            model.hits++;
        } else if (stopped && !saved && !retained && problem == null) {
            // Observable even after the view tree is gone.
            finish();
        }
    }
}
public class Probe extends Retaining {}

class Nullable extends Activity {
    int generation;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        generation = state == null ? 0 : state.getInt("next");
        int[] last = (int[]) getLastNonConfigurationInstance();
        TextView label = new TextView(this);
        label.setText(generation + "/" + (last == null ? "none" : Integer.toString(last[0])));
        setContentView(label);
    }
    public void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putInt("next", generation + 1);
    }
    public Object onRetainNonConfigurationInstance() {
        return generation % 2 == 0 ? new int[]{50 + generation} : null;
    }
}

class Queued extends Activity {
    Model model;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        model = state == null ? new Model() : (Model) getLastNonConfigurationInstance();
        TextView label = new TextView(this);
        label.setText(model == null ? "lost" : "callbacks " + model.hits);
        setContentView(label);
    }
    // javac supplies the Object-returning bridge for this covariant method.
    public Model onRetainNonConfigurationInstance() {
        final Model shared = model;
        Handler ui = new Handler(Looper.getMainLooper());
        ui.post(() -> shared.hits++);
        return shared;
    }
}
`

let dex
const landscape = metrics(byId.get('pixel-7'),false,true)
function start(t,activity='Probe') {
  const app = runtime(dex ??= compileJava(source),activity)
  t.after(()=>{
    const {guest} = app
    const prematureFinish = guest.finished()
    guest.destroy()
    assert.equal(prematureFinish,false)
    if (activity==='Probe') assert.equal(guest.finished(),true,'final destroy must run without save or retain')
  })
  return app
}

test('recreation keeps a live Java object separate from its earlier Bundle snapshot',sdkTest,t=>{
  const {guest,draw,controls,click} = start(t)
  assert.deepEqual(draw(),['Pl/0/-1/0'])
  const original = controls[0].id
  assert.deepEqual(click(),['Pl/0/-1/1'])
  assert.equal(guest.configure(phone,false),false)
  assert.equal(guest.configure(landscape,false),true)
  assert.equal(guest.activate(original),false)
  assert.deepEqual(draw(),['Ll/1/1/12'])
  assert.deepEqual(click(),['Ll/1/1/13'])
  assert.equal(guest.configure(landscape,true),true)
  assert.deepEqual(draw(),['Ld/2/13/24'])
  assert.equal(guest.configure(landscape,true),false)
  assert.equal(guest.configure(phone,true),true)
  assert.deepEqual(draw(),['Pd/3/24/35'])
  assert.equal(guest.configure(phone,true,1.25),true)
  assert.deepEqual(draw(),['Pd/4/35/46'])
})

test('pause and resume preserve the current instance, including a recreation while stopped',sdkTest,t=>{
  const {guest,draw,click} = start(t)
  draw()
  assert.deepEqual(click(),['Pl/0/-1/1'])
  guest.suspend(true)
  guest.suspend(true)
  assert.deepEqual(draw(),['stopped'])
  guest.suspend(false)
  guest.suspend(false)
  assert.deepEqual(draw(),['Pl/0/-1/1'])
  guest.suspend(true)
  assert.equal(guest.configure(landscape,true),true)
  assert.deepEqual(draw(),['stopped'])
  guest.suspend(false)
  assert.deepEqual(draw(),['Ld/1/1/12'])
  guest.suspend(true)
})

test('separate launches of the same DEX keep independent models and callback counters',sdkTest,t=>{
  const a = start(t), b = start(t)
  a.draw()
  b.draw()
  a.click()
  a.guest.configure(landscape,true)
  assert.deepEqual(a.draw(),['Ld/1/1/12'])
  assert.deepEqual(b.draw(),['Pl/0/-1/0'])
  b.guest.configure(phone,true)
  assert.deepEqual(b.draw(),['Pd/1/0/11'])
  a.guest.configure(phone,false)
  assert.deepEqual(a.draw(),['Pl/2/12/23'])
  assert.deepEqual(b.click(),['Pd/1/0/12'])
})

test('a null retention result retires the previous value without dropping Bundle state',sdkTest,t=>{
  const {guest,draw} = start(t,'Nullable')
  assert.deepEqual(draw(),['0/none'])
  for (let i=1;i<=6;i++) {
    const dark = i%2===1
    assert.equal(guest.configure(phone,dark),true)
    assert.deepEqual(draw(),[i+'/'+(dark ? 49+i : 'none')])
  }
})

test('a queued Handler cannot replace the covariant return value, even across collections',sdkTest,t=>{
  const {guest,draw} = start(t,'Queued')
  assert.deepEqual(draw(),['callbacks 0'])
  // Retain only the Model. Repeated Activities, Bundles, Handlers and
  // Runnables outgrow a fixed guest object table if earlier hosts leak.
  for (let i=1;i<=600;i++) {
    assert.equal(guest.configure(i%2 ? landscape : phone,false),true)
    assert.deepEqual(draw(),['callbacks '+i])
  }
})
