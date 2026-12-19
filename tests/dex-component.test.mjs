import assert from 'node:assert/strict'
import test from 'node:test'
import { byId, metrics } from '../runtime/devices.mjs'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

// Real SDK listeners. The app records every callback in a visible Button
// so all assertions exercise registration and delivery inside the DEX.
const source = `
import android.app.Activity;
import android.app.Application;
import android.content.ComponentCallbacks;
import android.content.ComponentCallbacks2;
import android.content.Context;
import android.content.res.Configuration;
import android.os.Bundle;
import android.view.ViewTreeObserver;
import android.widget.Button;

class History {
    static String order = "";
    static int appChanges;
    static int generation;
    static int orientation;
    static boolean dark;
    static int count;
    static int stale;
}

@SuppressWarnings("deprecation")
class Notice implements ComponentCallbacks {
    final String tag;
    Notice(String key) { tag = key; }
    public void onLowMemory() { History.order += "low"; }
    public void onConfigurationChanged(Configuration value) {
        History.order += tag;
        History.orientation = value.orientation;
        History.dark = value.isNightModeActive();
    }
}
class Derived extends Notice implements ComponentCallbacks2 {
    Derived(String id) { super(id); }
    public void onTrimMemory(int level) { History.order += "trim"; }
}

class Registered extends Application {
    public void onCreate() {
        super.onCreate();
        Notice removed = new Notice("removed");
        registerComponentCallbacks(removed);
        unregisterComponentCallbacks(removed);
        registerComponentCallbacks(new Notice("A"));
        getApplicationContext().registerComponentCallbacks(new Derived("B"));
    }
    public void onConfigurationChanged(Configuration value) {
        super.onConfigurationChanged(value);
        History.appChanges++;
    }
}

class Screen extends Activity {
    Button label;
    int generation;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        generation = ++History.generation;
        label = new Button(this);
        label.setAllCaps(false);
        label.setText("ready");
        setContentView(label);
        start();
    }
    void start() {
        registerComponentCallbacks(new Notice("stale" + generation));
        label.setText(generation + ":" + History.appChanges + ":" + History.order + ":" +
            History.orientation + ":" + History.dark);
    }
}

class Mutating extends Application {
    class Swap extends Notice {
        final Notice prior;
        Swap(Notice prior) { super("A"); this.prior = prior; }
        public void onConfigurationChanged(Configuration value) {
            super.onConfigurationChanged(value);
            unregisterComponentCallbacks(this);
            unregisterComponentCallbacks(prior);
            registerComponentCallbacks(new Derived("C"));
        }
    }
    public void onCreate() {
        super.onCreate();
        Notice existing = new Notice("B");
        registerComponentCallbacks(new Swap(existing));
        registerComponentCallbacks(existing);
    }
}

class DefaultApp extends Screen {
    static class Count extends Notice {
        Count() { super(""); }
        public void onConfigurationChanged(Configuration value) { History.count++; }
    }
    class Local extends Notice {
        Local() { super(""); }
        public void onConfigurationChanged(Configuration value) { History.stale++; }
    }
    static Count listener;
    void start() {
        if (listener == null) {
            listener = new Count();
            getApplicationContext().registerComponentCallbacks(listener);
        }
        // The same listener can be registered against two different owners.
        registerComponentCallbacks(listener);
        unregisterComponentCallbacks(listener);
        registerComponentCallbacks(new Local());
        label.setText(generation + ":" + History.count + ":" + History.stale);
        label.setOnClickListener(v -> getApplication().unregisterComponentCallbacks(listener));
    }
}

class Window extends Screen implements ViewTreeObserver.OnWindowFocusChangeListener {
    void start() {
        label.getViewTreeObserver().addOnWindowFocusChangeListener(this);
        label.setOnClickListener(v -> v.getViewTreeObserver().removeOnWindowFocusChangeListener(this));
    }
    public void onWindowFocusChanged(boolean focused) {
        if (!label.isAttachedToWindow() || !label.isLaidOut() || label.getWidth() <= 0) History.order += "early";
        if (focused != label.hasWindowFocus()) History.order += "stale";
        History.order += generation + (focused ? "+" : "-");
        label.setText(History.order);
    }
}

class Replacing extends Screen implements ViewTreeObserver.OnWindowFocusChangeListener {
    ViewTreeObserver old;
    ViewTreeObserver.OnWindowFocusChangeListener other = state -> event("B", state);
    void start() {
        old = label.getViewTreeObserver();
        old.addOnWindowFocusChangeListener(this);
        old.addOnWindowFocusChangeListener(other);
    }
    void event(String name, boolean state) {
        History.order += name + (state ? "+" : "-");
        label.setText(History.order);
    }
    public void onWindowFocusChanged(boolean state) {
        event("A", state);
        ViewTreeObserver tree = getWindow().getDecorView().getViewTreeObserver();
        if (old.isAlive() || !tree.isAlive() || tree != label.getViewTreeObserver()) History.order += "unmerged";
        tree.removeOnWindowFocusChangeListener(this);
        tree.removeOnWindowFocusChangeListener(other);
        tree.addOnWindowFocusChangeListener(focused -> event("C", focused));
    }
}
`

const landscape = metrics(byId.get('pixel-7'), false, true)
let dex
function launch(t, activity, application) {
  const task = runtime(dex ??= compileJava(source, 26), activity, {application})
  t.after(() => task.guest.destroy())
  return task
}

test('application and inherited component callbacks receive updated resources across Activity recreation', sdkTest, t => {
  const {draw,guest} = launch(t, 'Screen', 'Registered')
  assert.deepEqual(draw(), ['1:0::0:false'])
  assert.equal(guest.configure(phone, false), false)
  guest.suspend(true)
  guest.suspend(false)
  assert.deepEqual(draw(), ['1:0::0:false'])
  assert.equal(guest.configure(landscape, false), true)
  assert.deepEqual(draw(), ['2:1:AB:2:false'])
  assert.equal(guest.configure(landscape, true), true)
  assert.deepEqual(draw(), ['3:2:ABAB:2:true'])
  guest.suspend(true)
  assert.equal(guest.configure(phone, false), true)
  guest.suspend(false)
  assert.deepEqual(draw(), ['4:3:ABABAB:1:false'])
})

test('component callbacks can unregister themselves and replace peers for the next configuration', sdkTest, t => {
  const {draw,guest} = launch(t, 'Screen', 'Mutating')
  assert.deepEqual(draw(), ['1:0::0:false'])
  guest.configure(landscape, true)
  assert.deepEqual(draw(), ['2:0:AB:2:true'])
  guest.configure(phone, true)
  assert.deepEqual(draw(), ['3:0:ABC:1:true'])
})

test('default Application and Activity callback scopes stay distinct across heap collections and unregister', sdkTest, t => {
  const {draw,guest,click} = launch(t, 'DefaultApp')
  assert.deepEqual(draw(), ['1:0:0'])
  for (let i=1; i<=120; i++) {
    assert.equal(guest.configure(i%2 ? landscape : phone, false), true)
    assert.deepEqual(draw(), [`${i+1}:${i}:0`])
  }
  click()
  guest.configure(landscape, false)
  assert.deepEqual(draw(), ['122:120:0'])
})

test('window focus starts on the first laid out frame, pauses once and resumes on the next layout', sdkTest, t => {
  const {draw,guest} = launch(t, 'Window')
  guest.suspend(true)
  assert.deepEqual(draw(), ['ready'])
  guest.suspend(false)
  assert.deepEqual(draw(), ['1+'])
  for (let i=0; i<8; i++) assert.deepEqual(draw(), ['1+'])
  guest.suspend(true)
  guest.suspend(true)
  assert.deepEqual(draw(), ['1+1-'])
  guest.suspend(false)
  guest.suspend(false)
  assert.deepEqual(draw(), ['1+1-1+'])
  assert.deepEqual(draw(), ['1+1-1+'])
})

test('rotation releases the old window before the new window gains focus, and removal suppresses later events', sdkTest, t => {
  const {draw,guest,click} = launch(t, 'Window')
  assert.deepEqual(draw(), ['1+'])
  guest.configure(landscape, false)
  assert.deepEqual(draw(), ['1+1-2+'])
  click()
  guest.suspend(true)
  guest.suspend(false)
  assert.deepEqual(draw(), ['1+1-2+'])
  guest.configure(phone, false)
  assert.deepEqual(draw(), ['1+1-2+3+'])
})

test('floating window listeners merge on attachment and use a stable snapshot when changed during dispatch', sdkTest, t => {
  const {draw,guest} = launch(t, 'Replacing')
  assert.deepEqual(draw(), ['A+B+'])
  guest.suspend(true)
  assert.deepEqual(draw(), ['A+B+C-'])
  guest.suspend(false)
  assert.deepEqual(draw(), ['A+B+C-C+'])
})
