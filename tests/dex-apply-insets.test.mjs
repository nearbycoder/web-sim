import assert from 'node:assert/strict'
import test from 'node:test'
import { byId, metrics } from '../runtime/devices.mjs'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'
import { compileWindowProbe } from './dex-window-helpers.mjs'

const imports = `
import android.app.Activity;
import android.content.Context;
import android.graphics.Insets;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsets.Type;
import android.view.WindowInsetsAnimation;
import android.view.WindowInsetsAnimation.Bounds;
import android.view.WindowInsetsAnimation.Callback;
import android.view.animation.Interpolator;
import android.view.animation.LinearInterpolator;
import android.widget.Button;
import android.widget.FrameLayout;
import java.util.Collections;
import java.util.List;
`

const apply = `
class Screen extends Activity {
    Button label;
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        label = new Button(this);
        label.setAllCaps(false);
        setContentView(label);
        start();
    }
    void start() {}
    WindowInsets sample() {
        return new WindowInsets.Builder().setInsets(Type.statusBars(), Insets.of(0,21,0,0))
            .setInsets(Type.navigationBars(), Insets.of(0,0,0,12)).build();
    }
}

@SuppressWarnings("deprecation")
class Auto extends Screen implements View.OnApplyWindowInsetsListener {
    static int generation;
    int count;
    void start() {
        ++generation;
        label.setOnApplyWindowInsetsListener(this);
        label.setOnClickListener(v -> {
            v.requestApplyInsets();
            v.requestApplyInsets();
            v.requestFitSystemWindows();
        });
    }
    public WindowInsets onApplyWindowInsets(View view, WindowInsets input) {
        if (view != label || !view.isAttachedToWindow() || !input.equals(view.getRootWindowInsets())) {
            label.setText("outside window");
            return input;
        }
        Insets gestures = input.getInsets(Type.systemGestures());
        Insets bars = input.getInsets(Type.systemBars());
        view.setPadding(gestures.left, bars.top, gestures.right, bars.bottom);
        label.setText(generation + "." + (++count) + ":" + view.getPaddingLeft() + "," +
            view.getPaddingTop() + "," + view.getPaddingRight() + "," + view.getPaddingBottom());
        return input;
    }
}

class Branches extends Screen {
    String log = "";
    WindowInsets unexpected(View v, WindowInsets value) {
        log += "leaked";
        return value;
    }
    void start() {
        FrameLayout root = new FrameLayout(this);
        FrameLayout eaten = new FrameLayout(this);
        FrameLayout automatic = new FrameLayout(this);
        View first = new View(this);
        View second = new View(this);
        Button last = new Button(this);
        last.setAllCaps(false);
        root.addView(eaten);
        eaten.addView(first);
        root.addView(automatic);
        automatic.addView(second);
        root.addView(last);
        root.setOnApplyWindowInsetsListener((v,w) -> {
            log += "R";
            return w.inset(0,9,0,2);
        });
        eaten.setOnApplyWindowInsetsListener((v,w) -> {
            log += "C" + w.getInsets(Type.statusBars()).top;
            return WindowInsets.CONSUMED;
        });
        automatic.setFitsSystemWindows(true);
        first.setOnApplyWindowInsetsListener(this::unexpected);
        second.setOnApplyWindowInsetsListener(this::unexpected);
        last.setOnApplyWindowInsetsListener((v,w) -> {
            log += "S";
            Insets bars = w.getInsets(Type.systemBars());
            last.setText(log + ":" + bars.top + "," + bars.bottom + "/" + automatic.getFitsSystemWindows()
                + "," + automatic.getPaddingTop() + "," + automatic.getPaddingBottom());
            return w;
        });
        setContentView(root);
    }
}

class Explicit extends Screen {
    String log = "";
    class Parent extends FrameLayout {
        Parent(Context context) { super(context); }
        @Override public WindowInsets dispatchApplyWindowInsets(WindowInsets value) {
            log += "[";
            WindowInsets result = super.dispatchApplyWindowInsets(value);
            log += "]";
            return result;
        }
        @Override public WindowInsets onApplyWindowInsets(WindowInsets value) {
            log += "O";
            return super.onApplyWindowInsets(value);
        }
    }
    void start() {
        Parent group = new Parent(this);
        View child = new View(this);
        group.addView(child);
        child.setOnApplyWindowInsetsListener((v,w) -> {
            log += "C" + w.getInsets(Type.statusBars()).top;
            return WindowInsets.CONSUMED;
        });
        WindowInsets initial = sample();
        group.setOnApplyWindowInsetsListener((v,w) -> {
            log += v == group ? "L" : "bad";
            return w.inset(0,4,0,0);
        });
        WindowInsets a = group.dispatchApplyWindowInsets(initial);
        group.setOnApplyWindowInsetsListener(null);
        WindowInsets b = group.dispatchApplyWindowInsets(initial);
        group.setFitsSystemWindows(true);
        WindowInsets c = group.dispatchApplyWindowInsets(initial);
        label.setText(log + ":" + a.getInsets(Type.statusBars()).top + "," + (b == initial)
            + "," + c.isConsumed() + "," + group.getPaddingTop() + "," + group.getPaddingBottom());
    }
}

class Replace extends Screen {
    int calls;
    class Root extends FrameLayout {
        Root(Context context) { super(context); }
        public WindowInsets onApplyWindowInsets(WindowInsets w) {
            label.setText("default" + (++calls));
            return super.onApplyWindowInsets(w);
        }
    }
    void start() {
        Root root = new Root(this);
        label = new Button(this);
        label.setAllCaps(false);
        root.addView(label);
        root.setOnApplyWindowInsetsListener((v,w) -> {
            label.setText("listener" + (++calls));
            return w;
        });
        label.setOnClickListener(v -> {
            root.requestApplyInsets();
            root.setOnApplyWindowInsetsListener(null);
        });
        setContentView(root);
    }
}

class Delegation extends Screen {
    String log = "";
    class Group extends FrameLayout {
        final boolean forward;
        Group(boolean delegate) { super(Delegation.this); forward = delegate; }
        @Override public WindowInsets dispatchApplyWindowInsets(WindowInsets input) {
            if (!forward) { log += "X"; return input; }
            log += "[";
            WindowInsets result = super.dispatchApplyWindowInsets(input);
            log += "]";
            return result;
        }
        @Override public WindowInsets onApplyWindowInsets(WindowInsets input) {
            log += "O";
            return super.onApplyWindowInsets(input);
        }
    }
    void start() {
        FrameLayout root = new FrameLayout(this);
        Group stop = new Group(false);
        Group pass = new Group(true);
        View hidden = new View(this);
        View leaf = new View(this);
        Button last = new Button(this);
        last.setAllCaps(false);
        hidden.setOnApplyWindowInsetsListener((v,w) -> { log += "bad"; return w; });
        leaf.setOnApplyWindowInsetsListener((v,w) -> { log += "C"; return w; });
        last.setOnApplyWindowInsetsListener((v,w) -> { last.setText(log + "S"); return w; });
        stop.addView(hidden);
        pass.addView(leaf);
        root.addView(stop);
        root.addView(pass);
        root.addView(last);
        setContentView(root);
    }
}

class Failing extends Screen {
    String log = "";
    void start() {
        FrameLayout root = new FrameLayout(this);
        View failure = new View(this);
        View last = new View(this);
        root.addView(failure);
        root.addView(last);
        failure.setOnApplyWindowInsetsListener((v,w) -> {
            log += "X";
            throw new IllegalArgumentException("interrupted");
        });
        last.setOnApplyWindowInsetsListener((v,w) -> { log += "S"; return w; });
        WindowInsets input = sample();
        try { root.dispatchApplyWindowInsets(input); log += "miss"; }
        catch (IllegalArgumentException expected) { log += "C"; }
        finally { log += "F"; }
        failure.setOnApplyWindowInsetsListener(null);
        WindowInsets recovered = root.dispatchApplyWindowInsets(input);
        WindowInsets direct = last.dispatchApplyWindowInsets(input);
        label.setText(log + "/" + (recovered == input && direct == input));
    }
}
`

let dex
function launch(t, activity, image) {
  const probe = runtime(image ?? (dex ??= compileJava(imports + apply + animation, 26)), activity)
  t.after(() => probe.guest.destroy())
  return probe
}

test('insets apply once on attach, coalesce requests and follow panel edges without a draw loop', sdkTest, t => {
  const {draw,click,guest} = launch(t, 'Auto')
  assert.deepEqual(draw(), ['1.1:0,84,0,63'])
  for (let i=0; i<12; i++) assert.deepEqual(draw(), ['1.1:0,84,0,63'])
  assert.deepEqual(click(), ['1.2:0,84,0,63'])
  assert.deepEqual(draw(), ['1.2:0,84,0,63'])
  const exact = {gestureSide:21,gestureTop:90,gestureBottom:75}
  guest.configure({...phone,exact},false)
  assert.deepEqual(draw(), ['1.3:21,84,21,63'])
  guest.configure({...phone,exact},false)
  assert.deepEqual(draw(), ['1.3:21,84,21,63'])
  guest.configure(metrics(byId.get('pixel-7'),false,true),false)
  assert.deepEqual(draw(), ['2.1:0,63,0,63'])
  assert.deepEqual(draw(), ['2.1:0,63,0,63'])
})

test('consumption stops only that subtree, siblings retain transformed parent insets and fit padding', sdkTest, t => {
  const {draw} = launch(t, 'Branches')
  assert.deepEqual(draw(), ['RC75S:75,61/true,75,61'])
  assert.deepEqual(draw(), ['RC75S:75,61/true,75,61'])
})

test('direct dispatch re-enters the caller after super, preserves listener precedence and returns root insets', sdkTest, t => {
  assert.deepEqual(launch(t, 'Explicit').draw(), ['[LC17][OC21][O]:17,true,true,21,12'])
})

test('removing a pending listener restores the guest View override on the next render', sdkTest, t => {
  const {draw,click} = launch(t, 'Replace')
  assert.deepEqual(draw(), ['listener1'])
  assert.deepEqual(click(), ['default2'])
  assert.deepEqual(draw(), ['default2'])
})

test('an automatic dispatch override controls its branch and super traverses children exactly once', sdkTest, t => {
  assert.deepEqual(launch(t, 'Delegation').draw(), ['X[OC]S'])
})

test('guest exceptions abort pending siblings, unwind through finally and leave the next dispatch usable', sdkTest, t => {
  assert.deepEqual(launch(t, 'Failing').draw(), ['XCFSS/true'])
})

const animation = `
class Anim extends Screen {
    void start() {
        int mask = Type.ime() | Type.navigationBars();
        WindowInsetsAnimation plain = new WindowInsetsAnimation(mask, null, -1L);
        boolean initial = plain.getTypeMask() == mask && plain.getDurationMillis() == -1L &&
            plain.getFraction() == 0f && plain.getInterpolatedFraction() == 0f &&
            plain.getAlpha() == 0f && plain.getInterpolator() == null;
        plain.setFraction(0.375f);
        plain.setAlpha(0.875f);
        LinearInterpolator line = new LinearInterpolator();
        WindowInsetsAnimation linear = new WindowInsetsAnimation(mask, line, 4294967424L);
        linear.setFraction(0.25f);
        boolean progress = plain.getInterpolatedFraction() == 0.375f && plain.getAlpha() == 0.875f &&
            linear.getDurationMillis() == 4294967424L && linear.getInterpolator() == line &&
            linear.getInterpolatedFraction() == 0.25f && line.getInterpolation(0.625f) == 0.625f;
        Insets low = Insets.of(1, 2, 3, 4);
        Insets high = Insets.of(8, 16, 24, 32);
        Bounds original = new Bounds(low, high);
        Bounds trimmed = original.inset(Insets.of(1, 4, 0, 2));
        boolean bounds = original.getLowerBound().equals(low) && original.getUpperBound().equals(high) &&
            trimmed.getLowerBound().equals(Insets.of(0, 0, 3, 2)) &&
            trimmed.getUpperBound().equals(Insets.of(7, 12, 24, 30));
        label.setText(initial + "/" + progress + "/" + bounds);
    }
}

class Curve extends Screen implements Interpolator {
    int calls;
    public float getInterpolation(float amount) {
        if (++calls == 2) throw new IllegalArgumentException("curve failed");
        return amount * amount;
    }
    void start() {
        WindowInsetsAnimation anim = new WindowInsetsAnimation(Type.ime(), this, 250L);
        anim.setFraction(0.5f);
        boolean before = anim.getInterpolatedFraction() == 0.25f;
        boolean caught = false;
        try { anim.getInterpolatedFraction(); } catch (IllegalArgumentException expected) { caught = true; }
        anim.setFraction(0.25f);
        boolean after = anim.getInterpolatedFraction() == 0.0625f && anim.getFraction() == 0.25f;
        int errors = 0;
        try { new Bounds(Insets.NONE, Insets.NONE).inset(null); } catch (NullPointerException expected) { errors++; }
        label.setText(before + "/" + caught + "/" + after + "/" + calls + "/" + errors);
    }
}

class Recorder extends Callback {
    String order = "";
    Recorder(int mode) { super(mode); }
    @Override public void onPrepare(WindowInsetsAnimation animation) {
        super.onPrepare(animation);
        order += "P";
    }
    @Override public Bounds onStart(WindowInsetsAnimation animation, Bounds bounds) {
        order += "S";
        return super.onStart(animation, bounds);
    }
    @Override public WindowInsets onProgress(WindowInsets insets, List<WindowInsetsAnimation> active) {
        order += active.get(0).getFraction() == 0.5f ? "M" : "wrong";
        return insets.inset(0,2,0,1);
    }
    @Override public void onEnd(WindowInsetsAnimation animation) {
        super.onEnd(animation);
        order += "E";
    }
}
class Modes extends Screen {
    void start() {
        Recorder cb = new Recorder(Callback.DISPATCH_MODE_CONTINUE_ON_SUBTREE);
        Recorder stopped = new Recorder(Callback.DISPATCH_MODE_STOP);
        label.setWindowInsetsAnimationCallback(stopped);
        label.setWindowInsetsAnimationCallback(cb);
        WindowInsetsAnimation anim = new WindowInsetsAnimation(Type.statusBars(), null, 210L);
        Bounds bounds = new Bounds(Insets.NONE, Insets.of(0,21,0,0));
        cb.onPrepare(anim);
        boolean passthrough = cb.onStart(anim,bounds) == bounds;
        anim.setFraction(0.5f);
        WindowInsets result = cb.onProgress(sample(), Collections.singletonList(anim));
        cb.onEnd(anim);
        label.setWindowInsetsAnimationCallback(null);
        label.setText(stopped.getDispatchMode() + "/" + cb.getDispatchMode() + "/" + passthrough + "/" +
            cb.order + "/" + result.getInsets(Type.statusBars()).top);
    }
}
`

test('WindowInsetsAnimation retains full durations, alpha, fraction, linear interpolation and immutable bounds', sdkTest, t => {
  assert.deepEqual(launch(t, 'Anim').draw(), ['true/true/true'])
})

test('guest interpolators return values, propagate exceptions and can be used again', sdkTest, t => {
  assert.deepEqual(launch(t, 'Curve').draw(), ['true/true/true/3/1'])
})

test('animation callbacks expose both dispatch modes, inherited defaults and guest progress', sdkTest, t => {
  assert.deepEqual(launch(t, 'Modes').draw(), ['0/1/true/PSME/19'])
})

// Compile the Activity against the stock API. Supply a separate definition
// of the exact framework binary name to D8, as a compatibility build can.
// A method reference alone would not exercise duplicate boot resolution.
const shadow = `
abstract class WindowInsetsAnimation$Callback {
    static { if (true) throw new NoClassDefFoundError("unavailable compatibility callback"); }
    public WindowInsetsAnimation$Callback(int mode) { throw new IllegalStateException(); }
    public final int getDispatchMode() { return -7; }
}
`

function definedClass(bytes, descriptor) {
  const dex = Buffer.from(bytes)
  const u32 = offset => dex.readUInt32LE(offset)
  for (let i = 0; i < u32(96); i++) {
    const item = u32(100) + i * 32
    const name = u32(u32(68) + u32(item) * 4)
    const start = u32(u32(60) + name * 4)
    // These fixture descriptors are ASCII and shorter than 128 units.
    if (dex[start] === descriptor.length && dex.toString('ascii', start+1, start+1+descriptor.length) === descriptor) {
      return u32(item+24) !== 0
    }
  }
  return false
}

test('API 35 resolves the framework callback before a packaged compatibility class with a throwing initializer', sdkTest, t => {
  const name = 'android.view.WindowInsetsAnimation$Callback'
  const image = compileWindowProbe(imports + apply + animation, {}, {[name]:shadow})
  assert.ok(definedClass(image, 'L' + name.replaceAll('.', '/') + ';'))
  assert.ok(Buffer.from(image).includes('unavailable compatibility callback'))
  assert.deepEqual(launch(t, 'Modes', image).draw(), ['0/1/true/PSME/19'])
})
