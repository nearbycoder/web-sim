import assert from 'node:assert/strict'
import test from 'node:test'
import { byId, metrics } from '../runtime/devices.mjs'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

// All Insets, Rect, cutout and Builder operations run inside a javac/D8
// Activity. The host supplies the same physical display used for layout.
const source = `
import android.app.Activity;
import android.graphics.Insets;
import android.graphics.Rect;
import android.os.Bundle;
import android.util.Size;
import android.view.DisplayCutout;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsets.Type;
import android.widget.Button;
import android.widget.TextView;
import java.util.Collections;

@SuppressWarnings("deprecation")
public class Probe extends Activity implements View.OnAttachStateChangeListener {
    Button button;
    String problem;
    void check(boolean ok, String message) {
        if (!ok && problem == null) problem = message;
    }
    String edges(Insets e) { return e.left + "," + e.top + "," + e.right + "," + e.bottom; }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        button = new Button(this);
        button.setAllCaps(false);
        button.addOnAttachStateChangeListener(this);
        button.setOnClickListener(v -> {
            getWindow().setDecorFitsSystemWindows(false);
            report(v.getRootWindowInsets());
        });
        check(button.getRootWindowInsets() == null, "premature root");
        setContentView(button);
        check(button.getRootWindowInsets() == null, "premature install");
    }
    public void onViewAttachedToWindow(View view) {
        WindowInsets root = view.getRootWindowInsets();
        check(root != null && root.equals(getWindow().getDecorView().getRootWindowInsets()), "wrong window");
        report(root);
    }
    public void onViewDetachedFromWindow(View view) {}
    void report(WindowInsets root) {
        int bars = Type.systemBars(), hole = Type.displayCutout();
        check(Type.statusBars() == 1 && Type.navigationBars() == 2 && Type.captionBar() == 4
            && Type.ime() == 8 && Type.systemGestures() == 16 && Type.mandatorySystemGestures() == 32
            && Type.tappableElement() == 64 && hole == 128 && Type.systemOverlays() == 512, "type masks");
        check(bars == (Type.statusBars() | Type.navigationBars() | Type.captionBar() | Type.systemOverlays()), "system mask");
        check(!root.isConsumed() && root.hasInsets() && root.hasStableInsets() && root.hasSystemWindowInsets()
            && !root.isRound() && root.isVisible(bars) && !root.isVisible(bars | Type.ime()), "root visibility");
        Insets all = root.getInsets(bars), legacy = root.getSystemWindowInsets(), stable = root.getStableInsets();
        check(all.equals(root.getInsetsIgnoringVisibility(bars)) && root.getInsets(Type.ime()) == Insets.NONE
            && root.getInsets(Type.captionBar() | Type.systemOverlays()) == Insets.NONE, "system sources");
        check(root.getSystemWindowInsetLeft() == legacy.left && root.getSystemWindowInsetTop() == legacy.top
            && root.getSystemWindowInsetRight() == legacy.right && root.getSystemWindowInsetBottom() == legacy.bottom
            && stable.equals(legacy) && root.getStableInsetLeft() == stable.left && root.getStableInsetTop() == stable.top
            && root.getStableInsetRight() == stable.right && root.getStableInsetBottom() == stable.bottom, "legacy edges");
        check(root.getSystemGestureInsets().equals(root.getInsets(Type.systemGestures()))
            && root.getMandatorySystemGestureInsets().equals(root.getInsets(Type.mandatorySystemGestures()))
            && root.getTappableElementInsets().equals(root.getInsets(Type.tappableElement())), "legacy gestures");
        Size size = root.getFrame();
        Rect status = root.getBoundingRects(Type.statusBars()).get(0);
        Rect nav = root.getBoundingRects(Type.navigationBars()).get(0);
        check(status.equals(new Rect(0,0,size.getWidth(),all.top))
            && nav.equals(new Rect(0,size.getHeight()-all.bottom,size.getWidth(),size.getHeight())), "bar bounds");
        DisplayCutout c = root.getDisplayCutout();
        String bounds = "none";
        if (c == null) {
            check(root.getInsets(hole) == Insets.NONE && !root.isVisible(hole)
                && root.getBoundingRects(hole).isEmpty(), "invented cutout");
        } else {
            Rect top = c.getBoundingRectTop();
            bounds = top.left + "," + top.top + "," + top.width() + "," + top.height();
            check(c.getSafeInsetTop() == top.bottom && c.getSafeInsetBottom() == 0 && c.getSafeInsetRight() == 0
                && c.getSafeInsetLeft() == 0 && c.getWaterfallInsets() == Insets.NONE, "cutout safe edges");
            check(root.getInsets(hole).equals(Insets.of(0,c.getSafeInsetTop(),0,0)) && root.isVisible(hole)
                && c.getBoundingRectLeft().isEmpty() && c.getBoundingRectRight().isEmpty()
                && c.getBoundingRectBottom().isEmpty(), "cutout bounds");
            check(c.getBoundingRects().size() == 1 && top.equals(c.getBoundingRects().get(0))
                && top.equals(root.getBoundingRects(hole).get(0))
                && top.equals(root.getBoundingRectsIgnoringVisibility(hole).get(0)), "cutout list");
            top.left = -1;
            check(c.getBoundingRectTop().left >= 0, "leaked rect");
        }
        button.setText(problem == null ? size.toString() + "/" + edges(root.getInsets(Type.statusBars())) + "/"
            + edges(root.getInsets(Type.navigationBars())) + "/" + edges(all) + "/" + edges(legacy) + "/"
            + edges(root.getSystemGestureInsets()) + "/" + edges(root.getMandatorySystemGestureInsets()) + "/"
            + edges(root.getTappableElementInsets()) + "/" + bounds : problem);
    }
}

abstract class Check extends Activity {
    String problem;
    void check(boolean ok, String label) { if (!ok && problem == null) problem = label; }
    abstract void verify();
    public void onCreate(Bundle state) {
        super.onCreate(state);
        verify();
        TextView label = new TextView(this);
        label.setText(problem == null ? "ok" : problem);
        setContentView(label);
    }
}

class Arithmetic extends Check {
    void verify() {
        check(Insets.of(0,0,0,0) == Insets.NONE, "empty identity");
        Insets a = Insets.of(3,-4,7,9), b = Insets.of(-1,8,0,12);
        check(Insets.add(a,b).equals(Insets.of(2,4,7,21)), "add");
        check(Insets.subtract(a,b).equals(Insets.of(4,-12,7,-3)), "subtract");
        check(Insets.min(a,b).equals(Insets.of(-1,-4,0,9)) && Insets.max(a,b).equals(Insets.of(3,8,7,12)), "signed min/max");
        check(Insets.subtract(a,a) == Insets.NONE && !a.equals(null), "canonical zero");
        check(Insets.add(Insets.of(Integer.MAX_VALUE,0,0,0),Insets.of(1,0,0,0)).left == Integer.MIN_VALUE, "Java overflow");
        Rect rect = new Rect(3,-4,7,9);
        Insets copy = Insets.of(rect);
        rect.offset(4,5);
        check(copy.equals(a) && copy != a && a.hashCode() == copy.hashCode() && !a.equals(rect), "immutable edges");
        check(rect.left == 7 && rect.top == 1 && rect.width() == 4 && rect.height() == 13
            && rect.contains(7,1) && !rect.contains(11,14), "rect geometry");
        check("Insets{left=3, top=-4, right=7, bottom=9}".equals(copy.toString()), "inset string");
    }
}

class Sources extends Check {
    void verify() {
        int status = Type.statusBars(), nav = Type.navigationBars(), ime = Type.ime();
        Insets top = Insets.of(0,41,0,0), bottom = Insets.of(5,0,6,20), keyboard = Insets.of(0,0,0,180);
        WindowInsets.Builder builder = new WindowInsets.Builder()
            .setInsets(status | Type.captionBar(),top).setInsets(nav,bottom)
            .setInsetsIgnoringVisibility(status,top).setInsetsIgnoringVisibility(nav,bottom)
            .setInsets(ime,keyboard).setVisible(status | nav | ime,true);
        WindowInsets initial = builder.build();
        WindowInsets copy = new WindowInsets(initial);
        builder.setVisible(status | ime,false).setInsets(status | ime,Insets.NONE);
        WindowInsets later = builder.build();
        check(initial != copy && initial.equals(copy) && initial.hashCode() == copy.hashCode(), "copy");
        check(initial.isVisible(status | nav | ime) && !later.isVisible(status | nav)
            && later.isVisible(nav) && !later.isVisible(ime) && !later.equals(initial), "visibility mask");
        check(initial.getInsets(status | nav | ime).equals(Insets.of(5,41,6,180)), "union max");
        check(later.getInsets(status | nav).equals(bottom) && later.getInsets(Type.captionBar()).equals(top), "source isolation");
        check(later.getInsetsIgnoringVisibility(status | nav).equals(Insets.of(5,41,6,20)), "stable source");
        check(later.getInsets(0) == Insets.NONE && later.getInsets(ime) == Insets.NONE, "empty union");
        WindowInsets changed = new WindowInsets.Builder(copy).setInsets(nav,Insets.NONE).build();
        check(changed.getInsets(nav) == Insets.NONE && copy.getInsets(nav).equals(bottom), "builder isolation");
        try { initial.getInsetsIgnoringVisibility(ime); check(false,"IME maximum"); }
        catch (IllegalArgumentException expected) {}
        try { builder.setInsetsIgnoringVisibility(ime,keyboard); check(false,"IME setter"); }
        catch (IllegalArgumentException expected) {}
    }
}

@SuppressWarnings("deprecation")
class Legacy extends Check {
    void verify() {
        Insets system = Insets.of(8,14,6,30), stable = Insets.of(10,28,9,35), gestures = Insets.of(48,24,48,30);
        WindowInsets initial = new WindowInsets.Builder().setSystemWindowInsets(system).setStableInsets(stable)
            .setSystemGestureInsets(gestures).setMandatorySystemGestureInsets(system)
            .setTappableElementInsets(stable).build();
        check(initial.getSystemWindowInsets().equals(system) && initial.getStableInsets().equals(stable), "system pair");
        check(initial.getInsets(Type.navigationBars()).equals(Insets.of(8,0,6,30))
            && initial.getInsets(Type.statusBars()).equals(Insets.of(0,14,0,0)), "compat split");
        check(initial.getSystemGestureInsets().equals(gestures) && initial.getMandatorySystemGestureInsets().equals(system)
            && initial.getTappableElementInsets().equals(stable), "gesture pair");
        WindowInsets shrunk = initial.inset(3,4,25,30);
        check(shrunk.getSystemWindowInsets().equals(Insets.of(5,10,0,0))
            && shrunk.getStableInsets().equals(Insets.of(7,24,0,5)), "inset floor");
        check(shrunk.equals(initial.inset(Insets.of(3,4,25,30))) && initial.getSystemWindowInsets().equals(system), "immutable trim");
        WindowInsets custom = initial.replaceSystemWindowInsets(4,5,6,7);
        check(custom.getStableInsets().equals(stable) && custom.getSystemWindowInsets().equals(Insets.of(4,5,6,7))
            && custom.equals(initial.replaceSystemWindowInsets(new Rect(4,5,6,7))), "replacement");
        try { initial.inset(-1,0,0,0); check(false,"negative inset"); }
        catch (IllegalArgumentException expected) {}
        WindowInsets empty = initial.consumeSystemWindowInsets().consumeStableInsets().consumeDisplayCutout();
        check(empty.isConsumed() && !empty.hasInsets() && !empty.hasSystemWindowInsets() && !empty.hasStableInsets(), "consume");
        check(WindowInsets.CONSUMED.isConsumed() && WindowInsets.CONSUMED.getInsets(Type.systemBars()) == Insets.NONE, "singleton");
        check(empty.replaceSystemWindowInsets(1,2,3,4).isConsumed(), "revived consumed sources");
    }
}

@SuppressWarnings("deprecation")
class Holes extends Check {
    void verify() {
        Rect bounds = new Rect(81,0,149,44);
        Insets safe = Insets.of(0,44,0,0);
        DisplayCutout hole = new DisplayCutout(safe,null,bounds,null,null,Insets.of(3,0,4,0));
        DisplayCutout copy = new DisplayCutout(new Rect(0,44,0,0),Collections.singletonList(bounds));
        check(copy.equals(new DisplayCutout(safe,null,bounds,null,null)) && !copy.equals(hole), "cutout value");
        DisplayCutout.Builder builder = new DisplayCutout.Builder().setBoundingRectTop(bounds)
            .setSafeInsets(safe).setWaterfallInsets(Insets.of(3,0,4,0));
        DisplayCutout built = builder.build();
        builder.setBoundingRectLeft(new Rect(0,20,11,37)).setSafeInsets(Insets.of(11,44,0,0));
        check(built.equals(hole) && builder.build().getSafeInsetLeft() == 11
            && built.getBoundingRectLeft().isEmpty() && built.hashCode() == hole.hashCode(), "cutout builder");
        bounds.setEmpty();
        Rect top = hole.getBoundingRectTop();
        check(top.width() == 68 && top.centerX() == 115 && top.centerY() == 22 && copy.getBoundingRectTop().equals(top), "defensive bounds");
        WindowInsets initial = new WindowInsets.Builder().setDisplayCutout(hole).build();
        check(initial.getInsets(Type.displayCutout()).equals(safe) && initial.getDisplayCutout().equals(hole), "cutout source");
        DisplayCutout reduced = initial.inset(2,8,1,0).getDisplayCutout();
        check(reduced.getSafeInsetTop() == 36 && reduced.getBoundingRectTop().left == 79
            && reduced.getWaterfallInsets().equals(Insets.of(1,0,3,0)), "inset cutout");
        WindowInsets empty = initial.consumeDisplayCutout();
        check(empty.getDisplayCutout() == null && empty.getInsets(Type.displayCutout()) == Insets.NONE
            && initial.getDisplayCutout() != null, "consume cutout");
    }
}

class Frames extends Check {
    void verify() {
        int mask = Type.captionBar();
        Rect visible = new Rect(66,12,118,49), max = new Rect(64,8,120,50);
        WindowInsets.Builder builder = new WindowInsets.Builder().setFrame(400,800)
            .setBoundingRects(mask,Collections.singletonList(visible))
            .setBoundingRectsIgnoringVisibility(mask,Collections.singletonList(max));
        WindowInsets value = builder.build();
        visible.setEmpty();
        check(value.getFrame().equals(new Size(400,800)) && value.getFrame().toString().equals("400x800"), "frame size");
        Rect copy = value.getBoundingRects(mask).get(0);
        check(copy.equals(new Rect(66,12,118,49)) && value.getBoundingRectsIgnoringVisibility(mask).get(0).equals(max), "frame sources");
        copy.left = 500;
        WindowInsets inset = value.inset(5,6,7,8);
        check(inset.getFrame().equals(new Size(388,786)) && inset.getBoundingRects(mask).get(0).left == 61
            && value.getBoundingRects(mask).get(0).left == 66, "immutable bounding rects");
        check(!builder.setFrame(800,400).build().equals(value), "builder frame reuse");
    }
}

class Retained extends Activity {
    static Insets none;
    static WindowInsets consumed, first;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Button button = new Button(this);
        button.setAllCaps(false);
        button.setText("ready");
        button.setOnClickListener(v -> {
            WindowInsets root = v.getRootWindowInsets();
            if (first == null) { first = root; none = Insets.NONE; consumed = WindowInsets.CONSUMED; }
            for (int i=1;i<=75;i++) Insets.of(i,i,i,i);
            if (none != Insets.NONE || consumed != WindowInsets.CONSUMED) button.setText("lost singleton");
            else button.setText(first.getFrame().getWidth() + "/" + root.getFrame().getWidth());
        });
        setContentView(button);
    }
}

class Detach extends Activity {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Button first = new Button(this);
        first.setOnClickListener(v -> {
            WindowInsets prior = first.getRootWindowInsets();
            TextView other = new TextView(this);
            setContentView(other);
            other.setText(first.getRootWindowInsets() == null && prior != null
                && prior.equals(other.getRootWindowInsets()) ? "detached" : "stale");
        });
        first.setAllCaps(false);
        first.setText("first");
        setContentView(first);
    }
}
`

let dex
function start(t,name) {
  const app = runtime(dex ??= compileJava(source),name)
  t.after(()=>app.guest.destroy())
  return app
}

function expected(d) {
  const {px,py,width,height,exact} = d
  const top = exact?.top ?? Math.round(d.top*py/height)
  const bottom = exact?.bottom ?? Math.round(d.bottom*py/height)
  const left = Math.round(d.left*px/width), right = Math.round(d.right*px/width)
  const side = exact?.gestureSide ?? 0
  const high = exact?.gestureTop ?? top, low = exact?.gestureBottom ?? bottom
  return [
    px+'x'+py,
    [0,top,0,0], [0,0,0,bottom], [0,top,0,bottom], [left,top,right,bottom],
    [side,high,side,low], [0,high,0,low], [0,top,0,0],
    exact?.cutoutWidth ? [Math.floor((px-exact.cutoutWidth)/2),0,exact.cutoutWidth,exact.cutoutHeight] : 'none',
  ].join('/')
}

test('attached views report physical window insets independently of edge-to-edge layout and rotation',sdkTest,t=>{
  const {draw,guest,click,controls} = start(t,'Probe')
  const landscape = metrics(byId.get('pixel-7'),false,true)
  assert.ok(landscape.left>0 && !landscape.exact)
  for (const display of [phone,landscape,metrics(byId.get('pixel-tablet'))]) {
    guest.configure(display,false)
    assert.deepEqual(draw(),[expected(display)])
    assert.ok(controls[0].y>0)
    assert.deepEqual(click(),[expected(display)])
    assert.deepEqual(controls.map(c=>[c.x,c.y,c.w,c.h]),[[0,0,display.px,display.py]])
  }
})

test('measured Samsung profiles separate gestures, system bars and cutouts across panel changes',sdkTest,t=>{
  const {draw,guest,controls} = start(t,'Probe')
  for (const id of ['fold8-ultra','fold8','trifold','fold7','fold6']) {
    for (const open of [false,true]) for (const rotated of [false,true]) {
      const display = metrics(byId.get('galaxy-z-'+id),open,rotated)
      guest.configure(display,false)
      assert.deepEqual(draw(),[expected(display)],id+' open='+open+' rotated='+rotated)
      if (display.exact) {
        assert.equal(controls[0].y,display.exact.top)
        assert.equal(controls[0].h,display.py-display.exact.top-display.exact.bottom)
      }
    }
  }
})

test('changing only panel metadata refreshes the cached root without inventing a cutout from one dimension',sdkTest,t=>{
  const {draw,guest,click} = start(t,'Probe')
  const cover = metrics(byId.get('galaxy-z-fold8'))
  guest.configure(cover,false)
  assert.deepEqual(draw(),[expected(cover)])
  const incomplete = {...cover,exact:{...cover.exact,cutoutWidth:0,gestureSide:61}}
  guest.configure(incomplete,false)
  assert.deepEqual(click(),[expected(incomplete)])
  guest.configure(cover,false)
  assert.deepEqual(click(),[expected(cover)])
})

test('replacing content detaches the old view without invalidating the captured window snapshot',sdkTest,t=>{
  const {draw,click} = start(t,'Detach')
  assert.deepEqual(draw(),['first'])
  assert.deepEqual(click(),['detached'])
})

test('root snapshots and singleton constants survive collection and Activity recreation',sdkTest,t=>{
  const {guest,draw,click} = start(t,'Retained')
  const tablet = metrics(byId.get('pixel-tablet'))
  for (const display of [phone,tablet,phone]) {
    guest.configure(display,false)
    assert.deepEqual(draw(),['ready'])
    for(let i=0;i<10;i++) assert.deepEqual(click(),[phone.px+'/'+display.px])
  }
})

for (const [name,description] of Object.entries({
  Arithmetic:'Insets arithmetic preserves signed Java words and immutable copies of Rect values',
  Sources:'type masks union by maximum and builders preserve independent visibility and stable values',
  Legacy:'legacy system and stable getters, replacement, inset and consumption preserve their source',
  Holes:'custom cutouts own their bounds and trim waterfall and safe areas independently',
  Frames:'API 35 frames and typed bounding rectangles are independent immutable snapshots',
})) {
  test(description,sdkTest,t=>assert.deepEqual(start(t,name).draw(),['ok']))
}
