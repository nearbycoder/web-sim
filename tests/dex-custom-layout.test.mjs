import assert from 'node:assert/strict'
import test from 'node:test'
import { byId, metrics } from '../runtime/devices.mjs'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

// Stock SDK classes and guest overrides share one real javac + D8 image.
// Assertions inside callbacks observe values before control returns to JS.
const source = `
import android.app.Activity;
import android.os.Bundle;
import android.view.View;
import android.view.View.MeasureSpec;
import android.view.ViewGroup;
import android.view.ViewGroup.LayoutParams;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.TextView;
import static android.view.View.MeasureSpec.*;
import static android.view.ViewGroup.LayoutParams.*;

class Fixture extends Activity {
    String error;
    void check(boolean ok, String reason) { if (!ok && error == null) error = reason; }
    void report(String value) {
        TextView label = new TextView(this);
        label.setText(error == null ? value : error);
        setContentView(label);
    }
}
public class Probe extends Fixture {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        int exact = makeMeasureSpec(360, EXACTLY);
        int limit = makeMeasureSpec(95, AT_MOST);
        int free = makeMeasureSpec(16, UNSPECIFIED);
        check(getMode(exact) == EXACTLY && getSize(exact) == 360, "exact");
        check(getMode(limit) == AT_MOST && getSize(limit) == 95 && limit < 0, "limited");
        check(getMode(free) == UNSPECIFIED && getSize(free) == 16, "free");
        check(makeMeasureSpec(-1, 0) == 0x3fffffff && makeMeasureSpec(-1, EXACTLY) == 0x7fffffff, "masks");
        check(View.getDefaultSize(17,exact) == 360 && View.getDefaultSize(17,limit) == 95
            && View.getDefaultSize(17,free) == 17, "default size");
        check(View.resolveSize(123,exact) == 360 && View.resolveSize(123,limit) == 95
            && View.resolveSize(123,free) == 123, "resolveSize");
        int stateBits = View.combineMeasuredStates(0x02000000, 0x00123456);
        check(View.resolveSizeAndState(123,limit,stateBits) == (95 | 0x03000000)
            && View.resolveSizeAndState(90,limit,0) == 90
            && View.resolveSizeAndState(123,exact,stateBits) == (360 | 0x02000000), "resolveSizeAndState");
        check(ViewGroup.getChildMeasureSpec(exact,20,MATCH_PARENT) == makeMeasureSpec(340,EXACTLY)
            && ViewGroup.getChildMeasureSpec(exact,20,WRAP_CONTENT) == makeMeasureSpec(340,AT_MOST)
            && ViewGroup.getChildMeasureSpec(limit,20,MATCH_PARENT) == makeMeasureSpec(75,AT_MOST)
            && ViewGroup.getChildMeasureSpec(limit,200,WRAP_CONTENT) == makeMeasureSpec(0,AT_MOST)
            && ViewGroup.getChildMeasureSpec(free,8,WRAP_CONTENT) == makeMeasureSpec(8,UNSPECIFIED)
            && ViewGroup.getChildMeasureSpec(limit,200,170) == makeMeasureSpec(170,EXACTLY), "child constraints");
        report(MeasureSpec.toString(exact) + "/" + MeasureSpec.toString(limit) + "/" + MeasureSpec.toString(free));
    }
}
class Direct extends Fixture {
    class Custom extends View {
        String trace = "";
        Custom() { super(Direct.this); }
        protected void onMeasure(int w, int h) {
            trace += "m";
            setMeasuredDimension(resolveSizeAndState(130,w,0x02000000), resolveSizeAndState(83,h,0));
        }
        protected void onSizeChanged(int w, int h, int oldW, int oldH) {
            super.onSizeChanged(w,h,oldW,oldH);
            check(getWidth() == w && getHeight() == h, "bounds before size");
            trace += "s" + oldW + "," + oldH + ">";
        }
        protected void onLayout(boolean changed, int l, int t, int r, int b) {
            super.onLayout(changed,l,t,r,b);
            check(l == getLeft() && t == getTop() && r == getRight() && b == getBottom(), "bounds during layout");
            check(getX() == l && getY() == t, "float position");
            trace += changed ? "L" : "l";
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Custom v = new Custom();
        int w = makeMeasureSpec(101,AT_MOST), h = makeMeasureSpec(61,AT_MOST);
        v.measure(w,h);
        check(v.getWidth() == 0 && v.getHeight() == 0 && !v.isLaidOut(), "measuring laid out");
        check(v.getMeasuredWidth() == 101 && v.getMeasuredHeight() == 61, "measured dimensions");
        check(v.getMeasuredWidthAndState() == (101 | 0x03000000)
            && v.getMeasuredHeightAndState() == (61 | 0x01000000)
            && v.getMeasuredState() == 0x03000100, "combined state");
        v.layout(7,13,108,74);
        check(v.isLaidOut() && v.trace.equals("ms0,0>L"), "layout did not complete synchronously");
        v.measure(w,h);
        v.layout(7,13,108,74);
        v.layout(10,17,111,78);
        v.requestLayout();
        check(v.isLayoutRequested(), "no pending measurement");
        v.measure(w,h);
        v.layout(10,17,111,78);
        v.measure(makeMeasureSpec(201,EXACTLY),h);
        v.layout(10,17,211,78);
        check(!v.isLayoutRequested() && !v.isAttachedToWindow(), "pending request");
        report(v.trace);
    }
}
class Leaf extends Fixture {
    class Chip extends Button {
        String trace = "";
        int wanted = 217;
        Chip() { super(Leaf.this); setAllCaps(false); }
        protected void onMeasure(int w, int h) {
            trace += "m";
            check(getMode(w) == AT_MOST && getMode(h) == AT_MOST, "leaf modes");
            check(getSize(w) == 383 && getSize(h) == 178, "leaf limits");
            check(getPaddingLeft() == 5 && getPaddingStart() == 5 && getPaddingEnd() == 11
                && getPaddingRight() == 11 && getPaddingTop() == 7 && getPaddingBottom() == 13, "padding");
            setMeasuredDimension(resolveSize(wanted,w), resolveSize(123,h));
        }
        protected void onSizeChanged(int w, int h, int oldW, int oldH) {
            super.onSizeChanged(w,h,oldW,oldH);
            trace += "s" + oldW;
        }
        protected void onLayout(boolean changed, int l, int t, int r, int b) {
            super.onLayout(changed,l,t,r,b);
            check(l == 23 && t == 36 && r == 23 + wanted && b == 159, "local bounds");
            trace += changed ? "L" : "l";
            setText(error == null ? trace : error);
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout group = new FrameLayout(this);
        group.setPadding(17,30,29,41);
        Chip chip = new Chip();
        chip.setPadding(5,7,11,13);
        chip.setOnClickListener(v -> {
            if (chip.wanted == 217) chip.wanted = 291;
            v.requestLayout();
        });
        FrameLayout.LayoutParams p = new FrameLayout.LayoutParams(WRAP_CONTENT,WRAP_CONTENT);
        p.setMargins(6,6,15,15);
        group.addView(chip,p);
        setContentView(group,new LayoutParams(450,270));
    }
}
class Group extends Fixture {
    String trace = "";
    class Item extends Button {
        Item() { super(Group.this); setAllCaps(false); }
        protected void onMeasure(int w, int h) {
            trace += "m";
            check(getMode(w) == AT_MOST && getSize(w) == 266, "margin width");
            check(getMode(h) == EXACTLY && getSize(h) == 95, "fixed height");
            setMeasuredDimension(resolveSize(216,w),getSize(h));
        }
        protected void onSizeChanged(int w, int h, int oldW, int oldH) { trace += "s"; }
        protected void onLayout(boolean changed, int l, int t, int r, int b) {
            check(l == 27 && t == 44 && r == 243 && b == 139, "child bounds");
            trace += "l";
        }
    }
    class Panel extends ViewGroup {
        Panel() { super(Group.this); }
        protected void onMeasure(int w, int h) {
            trace += "M";
            check(getSize(w) == 320 && getMode(w) == EXACTLY && getSize(h) == 240, "parent spec");
            View child = getChildAt(0);
            measureChildWithMargins(child,w,10,h,20);
            check(child.getMeasuredWidth() == 216 && child.getMeasuredHeight() == 95, "measure not synchronous");
            trace += "A";
            setMeasuredDimension(getSize(w),getSize(h));
        }
        protected void onSizeChanged(int w, int h, int oldW, int oldH) { trace += "S"; }
        protected void onLayout(boolean changed, int l, int t, int r, int b) {
            trace += "L";
            Button child = (Button) getChildAt(0);
            child.layout(27,44,27+child.getMeasuredWidth(),44+child.getMeasuredHeight());
            check(child.isLaidOut() && child.getWidth() == 216, "layout not synchronous");
            trace += "B";
            child.setText(error == null ? trace : error);
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Panel panel = new Panel();
        panel.setPadding(7,9,17,19);
        ViewGroup.MarginLayoutParams p = new ViewGroup.MarginLayoutParams(WRAP_CONTENT,95);
        p.setMargins(8,2,12,4);
        Item item = new Item();
        item.setOnClickListener(v -> { trace += "!"; v.requestLayout(); });
        panel.addView(item,p);
        FrameLayout root = new FrameLayout(this);
        root.setPadding(31,37,0,0);
        root.addView(panel,320,240);
        setContentView(root);
    }
}
class ExplicitGroup extends Fixture {
    String trace = "";
    class Item extends View {
        String mark;
        Item(String mark) { super(ExplicitGroup.this); this.mark = mark; }
        protected void onMeasure(int w, int h) {
            trace += mark;
            super.onMeasure(w,h);
            check(getMeasuredWidth() == 178 && getMeasuredHeight() == 43, "base View sizing");
        }
    }
    class Panel extends ViewGroup {
        Panel() { super(ExplicitGroup.this); setPadding(10,20,12,22); }
        protected void onMeasure(int w, int h) {
            measureChildren(w,h);
            check(trace.equals("ab"), "measureChildren order");
            check(getChildAt(1).getMeasuredHeight() == 0, "gone child");
            View child = getChildAt(0);
            LayoutParams lp = child.getLayoutParams();
            check(lp.width == MATCH_PARENT && lp.height == 43 && lp == child.getLayoutParams(), "implicit params");
            child.forceLayout();
            measureChild(child,w,h);
            getChildAt(2).measure(makeMeasureSpec(178,EXACTLY),makeMeasureSpec(43,EXACTLY));
            check(trace.equals("abab"), "measureChild and explicit measure");
            setMeasuredDimension(child.getMeasuredWidth()+22,128);
        }
        protected void onLayout(boolean changed, int l, int t, int r, int b) {
            View child = getChildAt(0);
            child.layout(6,8,160,38);
            check(child.getMeasuredWidth() == 178 && child.getWidth() == 154, "measured vs laid out");
            trace += "L";
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Panel group = new Panel();
        Item a = new Item("a"), b = new Item("b"), hidden = new Item("-");
        hidden.setVisibility(View.GONE);
        b.setVisibility(View.INVISIBLE);
        group.addView(a,MATCH_PARENT,43);
        group.addView(hidden,MATCH_PARENT,43);
        group.addView(b,WRAP_CONTENT,43);
        group.measure(makeMeasureSpec(200,EXACTLY),makeMeasureSpec(180,AT_MOST));
        group.layout(9,15,209,143);
        check(group.getWidth() == 200 && a.getLeft() == 6 && a.getTop() == 8, "relative offset");
        report(trace);
    }
}
class SuperFrame extends Fixture {
    String trace = "";
    class Child extends Button {
        Child() { super(SuperFrame.this); setAllCaps(false); }
        protected void onMeasure(int w, int h) {
            check(getMode(w) == AT_MOST && getSize(w) == 316 && getMode(h) == EXACTLY, "super child specs");
            trace += "m";
            setMeasuredDimension(155, getSize(h));
        }
        protected void onLayout(boolean changed, int l, int t, int r, int b) { trace += "l"; }
    }
    class Parent extends FrameLayout {
        Parent() { super(SuperFrame.this); setPadding(7,11,17,19); }
        protected void onMeasure(int w, int h) {
            trace += "M";
            super.onMeasure(w,h);
            check(getMeasuredWidth() == 340 && getMeasuredHeight() == 175, "super parent sizing");
            check(getChildAt(0).getMeasuredWidth() == 155, "child measurement after super");
            trace += "A";
        }
        protected void onLayout(boolean changed, int l, int t, int r, int b) {
            trace += "L";
            super.onLayout(changed,l,t,r,b);
            Child child = (Child) getChildAt(0);
            check(child.isLaidOut() && child.getLeft() == 7 && child.getWidth() == 155, "child placement after super");
            trace += "B";
            child.setText(error == null ? trace : error);
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Parent parent = new Parent();
        Child child = new Child();
        child.setOnClickListener(v -> v.requestLayout());
        parent.addView(child,WRAP_CONTENT,77);
        setContentView(parent,new LayoutParams(340,175));
    }
}
class BoundsOnly extends Fixture {
    class Child extends Button {
        String log = "";
        Child() { super(BoundsOnly.this); setAllCaps(false); }
        protected void onLayout(boolean changed, int l, int t, int r, int b) {
            log += changed ? "C" : "R";
            setText(log);
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Child child = new Child();
        child.setOnClickListener(v -> {
            if (child.log.length() == 1) v.requestLayout();
            else v.setLayoutParams(new LayoutParams(233,113));
        });
        setContentView(child,new LayoutParams(200,100));
    }
}
class Replace extends Fixture {
    class Initial extends Button {
        Initial() { super(Replace.this); setText("retired"); }
        protected void onLayout(boolean changed, int l, int t, int r, int b) {
            report("replacement");
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Initial button = new Initial();
        button.setOnClickListener(v -> report("stale"));
        setContentView(button);
    }
}
class InvalidMeasure extends Fixture {
    class Broken extends View {
        Broken() { super(InvalidMeasure.this); }
        protected void onMeasure(int w, int h) {}
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(new Broken());
    }
}
class CatchInvalid extends InvalidMeasure {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Broken broken = new Broken();
        int failures = 0;
        for (int i=0;i<2;i++) {
            try { broken.measure(0,0); }
            catch (IllegalStateException expected) { failures++; }
        }
        report("caught " + failures);
    }
}
class Loop extends Fixture {
    class Unstable extends View {
        Unstable() { super(Loop.this); }
        protected void onMeasure(int w, int h) {
            super.onMeasure(w,h);
            requestLayout();
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(new Unstable());
    }
}
@SuppressWarnings("deprecation")
class Moving extends Fixture {
    boolean edge;
    int passes;
    class Panel extends ViewGroup {
        Panel() { super(Moving.this); }
        protected void onMeasure(int w,int h) {
            measureChildren(w,h);
            setMeasuredDimension(getSize(w),getSize(h));
        }
        protected void onLayout(boolean changed,int l,int t,int r,int b) {
            passes++;
            if (changed) getChildAt(0).layout(21,28,230,138);
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Panel group = new Panel();
        FrameLayout nested = new FrameLayout(this);
        nested.setPadding(4,5,0,0);
        Button button = new Button(this);
        button.setAllCaps(false);
        button.setText("initial");
        button.setOnClickListener(v -> {
            edge = !edge;
            getWindow().setDecorFitsSystemWindows(!edge);
        });
        nested.addView(button,166,90);
        group.addView(nested,209,110);
        setContentView(group,new LayoutParams(270,236));
        button.getViewTreeObserver().addOnGlobalLayoutListener(() -> {
            check(button.getTop() == 5 && nested.getTop() == 28, "changed local position");
            check(button.getLeft() == 4 && nested.getLeft() == 21, "changed offset");
            button.setText(error == null ? "passes " + passes : error);
        });
    }
}
`

let dex
function start(t, name) {
  const app = runtime(dex ??= compileJava(source),name)
  t.after(()=>app.guest.destroy())
  return app
}
function rect(app) {
  return app.controls.map(c=>[c.x,c.y,c.w,c.h])
}
function origin(display) {
  return [Math.round(display.left*display.px/display.width),Math.round(display.top*display.py/display.height)]
}

test('MeasureSpec masks, default sizing, state resolution and child policy constraints',sdkTest,t=>{
  assert.deepEqual(start(t,'Probe').draw(),['MeasureSpec: EXACTLY 360/MeasureSpec: AT_MOST 95/MeasureSpec: UNSPECIFIED 16'])
})

test('explicit measure, resize and layout complete in order with independent measured state',sdkTest,t=>{
  assert.deepEqual(start(t,'Direct').draw(),['ms0,0>LLmlms101,61>L'])
})

test('wrap-content guest receives native parent padding, margins, cached passes and resize history',sdkTest,t=>{
  const app = start(t,'Leaf')
  const [x,y] = origin(phone)
  assert.deepEqual(app.draw(),['ms0L'])
  assert.deepEqual(rect(app),[[x+23,y+36,217,123]])
  assert.deepEqual(app.draw(),['ms0L'])
  assert.deepEqual(app.click(),['ms0Lms217L'])
  assert.deepEqual(rect(app),[[x+23,y+36,291,123]])
  assert.deepEqual(app.click(),['ms0Lms217Lml'])
})

test('custom ViewGroup re-enters compiled child measures and layouts with parent-local coordinates',sdkTest,t=>{
  const app = start(t,'Group')
  for (const panel of [phone,metrics(byId.get('pixel-7'),false,true)]) {
    if (panel !== phone) app.guest.configure(panel,true)
    const [x,y] = origin(panel)
    assert.deepEqual(app.draw(),['MmASLslB'])
    assert.deepEqual(rect(app),[[x+58,y+81,216,95]])
    assert.deepEqual(app.draw(),['MmASLslB'])
    assert.deepEqual(app.click(),['MmASLslB!MmALlB'])
  }
})


test('measureChildren skips GONE, measures INVISIBLE, and explicit child bounds may differ from measured size',sdkTest,t=>{
  assert.deepEqual(start(t,'ExplicitGroup').draw(),['ababL'])
})

test('FrameLayout super calls perform child measurement and layout before the guest resumes',sdkTest,t=>{
  const app = start(t,'SuperFrame')
  const [x,y] = origin(phone)
  assert.deepEqual(app.draw(),['MmALlB'])
  assert.deepEqual(rect(app),[[x+7,y+11,155,77]])
  assert.deepEqual(app.click(),['MmALlBMmALlB'])
})

test('bounds-only overrides receive an unchanged relayout and subsequent LayoutParams resize',sdkTest,t=>{
  const app = start(t,'BoundsOnly')
  assert.deepEqual(app.draw(),['C'])
  assert.deepEqual(app.draw(),['C'])
  assert.deepEqual(app.click(),['CR'])
  assert.deepEqual(app.click(),['CRC'])
  assert.deepEqual(rect(app),[[...origin(phone),233,113]])
})

test('content replacement while laying out retires the old control before paint',sdkTest,t=>{
  const app = start(t,'Replace')
  assert.deepEqual(app.draw(),['replacement'])
  assert.deepEqual(app.controls,[])
})

test('direct measurement without setMeasuredDimension raises catchable IllegalStateException',sdkTest,t=>{
  assert.deepEqual(start(t,'CatchInvalid').draw(),['caught 2'])
})

test('invalid onMeasure and an unstable layout fail without fabricated geometry or unbounded callbacks',sdkTest,t=>{
  const missing = start(t,'InvalidMeasure'), unstable = start(t,'Loop')
  assert.throws(missing.draw,/onMeasure\(\) did not call setMeasuredDimension/)
  assert.throws(unstable.draw,/repeatedly invalidated during layout/)
  assert.deepEqual(missing.controls,[])
  assert.deepEqual(unstable.controls,[])
})


test('edge-to-edge repositions unchanged custom subtrees without changing parent-local bounds',sdkTest,t=>{
  const app = start(t,'Moving')
  const [x,y] = origin(phone)
  assert.deepEqual(app.draw(),['passes 1'])
  assert.deepEqual(rect(app),[[x+25,y+33,166,90]])
  assert.deepEqual(app.click(),['passes 1'])
  assert.deepEqual(rect(app),[[25,33,166,90]])
  assert.deepEqual(app.click(),['passes 1'])
  assert.deepEqual(rect(app),[[x+25,y+33,166,90]])
})
