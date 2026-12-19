import assert from 'node:assert/strict'
import test from 'node:test'
import { byId, metrics } from '../runtime/devices.mjs'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

// All callbacks, registration changes and reference checks run in the guest.
// Each Activity reports its trace through the same controls a user would see.
const source = `
import android.app.Activity;
import android.os.Bundle;
import android.os.IBinder;
import android.view.View;
import android.view.ViewTreeObserver;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.TextView;

public class Probe extends Activity implements View.OnAttachStateChangeListener {
    static String log = "";
    static IBinder lastToken;
    static ViewTreeObserver lastTree;
    static View old;
    IBinder token;
    Button visible, other;
    Root root;
    View hidden;
    boolean destroyed;
    void note(String event) {
        log += event;
        visible.setText(log);
    }
    class Root extends FrameLayout {
        Root() { super(Probe.this); }
        protected void onAttachedToWindow() { super.onAttachedToWindow(); note("r"); }
        protected void onDetachedFromWindow() { super.onDetachedFromWindow(); note("-r"); }
    }
    class Leaf extends Button {
        Leaf() { super(Probe.this); }
        protected void onAttachedToWindow() { super.onAttachedToWindow(); note("b"); }
        protected void onDetachedFromWindow() { super.onDetachedFromWindow(); note("-b"); }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Leaf leaf = new Leaf();
        visible = leaf;
        other = new Button(this);
        leaf.setAllCaps(false);
        other.setAllCaps(false);
        if (old != null && (old.isAttachedToWindow() || old.getWindowToken() != null || lastTree.isAlive()))
            note("stale window");
        root = new Root();
        hidden = new View(this);
        hidden.setVisibility(View.GONE);
        root.addView(leaf);
        root.addView(hidden);
        leaf.addOnAttachStateChangeListener(this);
        hidden.addOnAttachStateChangeListener(this);
        other.addOnAttachStateChangeListener(this);
        root.addOnAttachStateChangeListener(this);
        setContentView(root);
        if (root.isAttachedToWindow() || leaf.isLaidOut() || leaf.getWindowToken() != null
            || root.getApplicationWindowToken() != null || leaf.getWindowVisibility() != View.GONE
            || leaf.isInEditMode()) note("premature attachment");
        leaf.setOnClickListener(v -> {
            log = "";
            visible = other;
            root.removeOnAttachStateChangeListener(this);
            setContentView(other);
        });
        other.setOnClickListener(v -> {
            log = "";
            visible = leaf;
            if (root.isAttachedToWindow() || leaf.getWindowToken() != null || leaf.isLaidOut()
                || leaf.getWindowVisibility() != View.GONE) note("still attached");
            leaf.removeOnAttachStateChangeListener(this);
            getWindow().setContentView(root);
        });
    }
    public void onViewAttachedToWindow(View v) {
        IBinder current = v.getWindowToken();
        if (token == null) {
            token = current;
            if (lastToken == token) note("stale token");
            lastToken = token;
            lastTree = v.getViewTreeObserver();
            old = v;
        }
        if (current == null || current != token || v.getApplicationWindowToken() != token
            || getWindow().getDecorView().getWindowToken() != token || v.getViewTreeObserver() != lastTree
            || !v.isAttachedToWindow() || v.getWindowVisibility() != View.VISIBLE || v.isInEditMode())
            note("wrong window");
        note(v == root ? "R" : v == hidden ? "H" : v == other ? "O" : "B");
    }
    public void onViewDetachedFromWindow(View v) {
        note(v == root ? "-R" : v == hidden ? "-H" : v == other ? "-O" : "-B");
        if (destroyed && !isChangingConfigurations()) finish();
    }
    protected void onPostResume() {
        super.onPostResume();
        if (token == null) note("+");
        else {
            if (!visible.isAttachedToWindow() || visible.getWindowToken() != token
                || visible.getWindowVisibility() != View.VISIBLE) note("lost window");
            note("resume");
        }
    }
    protected void onStop() {
        super.onStop();
        if (!isChangingConfigurations()) {
            log = "";
            if (!visible.isAttachedToWindow() || visible.getWindowToken() != token
                || visible.getWindowVisibility() != View.GONE) note("wrong stopped state");
            note("stop");
        }
    }
    protected void onDestroy() {
        super.onDestroy();
        log = "";
        destroyed = true;
        note("D");
    }
}

class Screen extends Activity {
    Button button;
    FrameLayout frame;
    String log = "";
    public void onCreate(Bundle state) {
        super.onCreate(state);
        button = new Button(this);
        button.setAllCaps(false);
        frame = new FrameLayout(this);
        frame.addView(button);
        setContentView(frame);
    }
}

@SuppressWarnings("deprecation")
class Merge extends Screen implements ViewTreeObserver.OnGlobalLayoutListener,
        ViewTreeObserver.OnPreDrawListener, ViewTreeObserver.OnDrawListener {
    ViewTreeObserver child, parent, decor;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        child = button.getViewTreeObserver();
        parent = frame.getViewTreeObserver();
        decor = getWindow().getDecorView().getViewTreeObserver();
        if (child == parent || child == decor || !child.isAlive() || !parent.isAlive()
            || !decor.isAlive() || child != button.getViewTreeObserver() || button.isLaidOut())
            log += "bad preview";
        decor.addOnGlobalLayoutListener(() -> log += "W");
        parent.addOnGlobalLayoutListener(() -> log += "F");
        child.addOnGlobalLayoutListener(this);
        parent.addOnPreDrawListener(this);
        child.addOnDrawListener(this);
        button.setOnClickListener(v -> {
            ViewTreeObserver tree = v.getViewTreeObserver();
            tree.removeGlobalOnLayoutListener(this);
            tree.removeOnPreDrawListener(this);
            tree.removeOnDrawListener(this);
            button.setText(log);
        });
    }
    public void onGlobalLayout() {
        ViewTreeObserver tree = button.getViewTreeObserver();
        if (child.isAlive() || parent.isAlive() || decor.isAlive() || !tree.isAlive() || !button.isLaidOut()
            || tree != frame.getViewTreeObserver() || tree != getWindow().getDecorView().getViewTreeObserver())
            log += "bad merge";
        try { child.removeOnGlobalLayoutListener(this); log += "dead removal"; }
        catch (IllegalStateException expected) {}
        try { parent.addOnDrawListener(this); log += "dead addition"; }
        catch (IllegalStateException expected) {}
        log += "G";
    }
    public boolean onPreDraw() {
        log += "P";
        button.setText(log + "/" + button.getWidth() + "x" + button.getHeight());
        return true;
    }
    public void onDraw() { log += "D"; }
}

class Reflow extends Screen {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        if (button.isShown() || button.getMeasuredWidth() != 0 || button.getMeasuredHeight() != 0)
            log += "already measured";
        button.getViewTreeObserver().addOnGlobalLayoutListener(() -> {
            if (!button.isShown() || !button.isLaidOut() || button.getMeasuredWidth() != button.getWidth()
                || button.getMeasuredHeight() != button.getHeight()) log += "wrong layout";
        });
        button.getViewTreeObserver().addOnPreDrawListener(() -> {
            button.setText(log + button.getMeasuredWidth() + "x" + button.getMeasuredHeight());
            return true;
        });
        button.setOnClickListener(v -> {
            v.setLayoutParams(new FrameLayout.LayoutParams(517,185));
            v.requestLayout();
            v.invalidate();
        });
    }
}

class Zero extends Screen {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        View empty = new View(this);
        frame.addView(empty,0,0);
        frame.getViewTreeObserver().addOnGlobalLayoutListener(() ->
            button.setText(empty.isLaidOut() + "/" + empty.getWidth() + "x" + empty.getHeight()));
    }
}

class Reattach extends Screen {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        View sibling = new View(this);
        frame.addView(sibling,20,20);
        frame.getViewTreeObserver().addOnGlobalLayoutListener(() ->
            button.setText(log + sibling.isLaidOut() + "/" + sibling.getWidth()));
        button.setOnClickListener(v -> {
            frame.removeAllViews();
            if (sibling.isLaidOut()) log += "stale detached/";
            frame.addView(button);
            frame.addView(sibling,30,30);
            log += sibling.isLaidOut() + "/";
        });
    }
}

class Mutation extends Screen implements ViewTreeObserver.OnGlobalLayoutListener {
    ViewTreeObserver.OnGlobalLayoutListener second = () -> log += "B";
    public void onCreate(Bundle state) {
        super.onCreate(state);
        ViewTreeObserver tree = button.getViewTreeObserver();
        tree.addOnGlobalLayoutListener(this);
        tree.addOnGlobalLayoutListener(second);
        tree.addOnPreDrawListener(() -> { log += "P"; button.setText(log); return true; });
        tree.addOnDrawListener(() -> log += "D");
    }
    public void onGlobalLayout() {
        log += "A";
        ViewTreeObserver current = button.getViewTreeObserver();
        current.removeOnGlobalLayoutListener(this);
        current.removeOnGlobalLayoutListener(second);
        current.addOnGlobalLayoutListener(() -> log += "C");
    }
}

class Retry extends Screen {
    int tries;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        ViewTreeObserver tree = frame.getViewTreeObserver();
        tree.addOnGlobalLayoutListener(() -> log += "G");
        tree.addOnPreDrawListener(() -> {
            log += "P";
            if (++tries == 1) button.setLayoutParams(new FrameLayout.LayoutParams(440,190));
            return tries >= 4;
        });
        tree.addOnPreDrawListener(() -> {
            log += "Q";
            button.setText(log + "/" + button.getWidth() + "x" + button.getHeight());
            return true;
        });
        tree.addOnDrawListener(() -> log += "D");
        button.setOnClickListener(v -> {});
    }
}

@SuppressWarnings("deprecation")
class Visibility extends Screen {
    int step = 1;
    public void onBackPressed() { step++; }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        button.setText("shown");
        button.setOnClickListener(v -> {});
        button.getViewTreeObserver().addOnPreDrawListener(() -> {
            if (step == 1) button.setVisibility(View.INVISIBLE);
            if (step == 2) { button.setVisibility(View.VISIBLE); frame.setVisibility(View.GONE); }
            if (step == 3) frame.setVisibility(View.VISIBLE);
            if (!button.isAttachedToWindow() || button.getWindowVisibility() != View.VISIBLE)
                button.setText("detached while hidden");
            if (button.isShown() != (step == 3) || frame.isShown() != (step != 2))
                button.setText("wrong inherited visibility");
            return true;
        });
    }
}

class Replace extends Screen implements ViewTreeObserver.OnGlobalLayoutListener {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        button.setText("old");
        button.setOnClickListener(v -> {});
        frame.getViewTreeObserver().addOnGlobalLayoutListener(this);
    }
    public void onGlobalLayout() {
        ViewTreeObserver window = button.getViewTreeObserver();
        window.removeOnGlobalLayoutListener(this);
        frame.removeAllViews();
        TextView label = new TextView(this);
        ViewTreeObserver pending = label.getViewTreeObserver();
        pending.addOnPreDrawListener(() -> {
            label.setText(!button.isAttachedToWindow() && !pending.isAlive()
                && window.isAlive() && label.getViewTreeObserver() == window
                && label.isAttachedToWindow() ? "new" : "wrong tree");
            return true;
        });
        frame.addView(label);
    }
}
`

let dex
const rotated = metrics(byId.get('pixel-7'),false,true)
function start(t,name) {
  const app = runtime(dex ??= compileJava(source),name)
  t.after(()=>app.guest.destroy())
  return app
}

test('launch attaches parents first and replacement detaches children first, respecting listener removal',sdkTest,t=>{
  const {draw,click,controls} = start(t,'Probe')
  assert.deepEqual(draw(),['+rRbBH'])
  const first = controls[0].id
  assert.deepEqual(click(),['-b-B-H-rO'])
  assert.notEqual(controls[0].id,first)
  assert.deepEqual(click(),['-OrbH'])
  assert.equal(controls[0].id,first)
})

test('a stopped Activity keeps its window, recreation replaces it, and final destruction detaches views',sdkTest,()=>{
  const {draw,guest} = runtime(dex ??= compileJava(source))
  try {
    assert.deepEqual(draw(),['+rRbBH'])
    guest.suspend(true)
    assert.deepEqual(draw(),['stop'])
    guest.suspend(false)
    assert.deepEqual(draw(),['stopresume'])
    for (const display of [rotated,phone]) {
      assert.equal(guest.configure(display,display===rotated),true)
      assert.deepEqual(draw(),['D-b-B-H-r-R+rRbBH'])
      assert.equal(guest.finished(),false)
    }
  } finally { guest.destroy() }
  assert.equal(guest.finished(),true,'the final detach listener called finish()')
})

test('floating observers merge into one live window observer with measured callback bounds',sdkTest,t=>{
  const {draw,click,controls} = start(t,'Merge')
  const size = phone.px+'x'+(phone.py-Math.round(phone.top*phone.py/phone.height)-Math.round(phone.bottom*phone.py/phone.height))
  assert.deepEqual(draw(),['WFGP/'+size])
  assert.equal(size,controls[0].w+'x'+controls[0].h)
  assert.deepEqual(draw(),['WFGPDWFGP/'+size])
  assert.deepEqual(click(),['WFGPDWFGPD'])
  assert.deepEqual(click(),['WFGPDWFGPDWF'])
})

test('the guest observes measured dimensions before drawing and can request another layout after input',sdkTest,t=>{
  const {draw,click,controls} = start(t,'Reflow')
  const first = draw()
  assert.deepEqual(first,[controls[0].w+'x'+controls[0].h])
  assert.deepEqual(click(),['517x185'])
  assert.deepEqual(controls.map(c=>[c.w,c.h]),[[517,185]])
})

test('a visible zero-size child counts as laid out after its first layout pass',sdkTest,t=>{
  assert.deepEqual(start(t,'Zero').draw(),['true/0x0'])
})

test('reattachment clears isLaidOut until the child has received new bounds',sdkTest,t=>{
  const {draw,click} = start(t,'Reattach')
  assert.deepEqual(draw(),['true/20'])
  assert.deepEqual(click(),['false/true/30'])
})

test('listener mutations take effect on the next layout without disrupting the current snapshot',sdkTest,t=>{
  const {draw} = start(t,'Mutation')
  assert.deepEqual(draw(),['ABP'])
  assert.deepEqual(draw(),['ABPDCP'])
  assert.deepEqual(draw(),['ABPDCPDCP'])
})

test('a pre-draw veto runs all listeners, retries once per frame and withholds draw callbacks until allowed',sdkTest,t=>{
  const {draw,controls} = start(t,'Retry')
  assert.deepEqual(draw(),[])
  assert.deepEqual(controls,[])
  assert.deepEqual(draw(),['GPQPQGPQPQ/440x190'])
  assert.deepEqual(controls.map(c=>[c.w,c.h]),[[440,190]])
  assert.deepEqual(draw(),['GPQPQGPQPQDGPQ/440x190'])
})

test('pre-draw visibility changes suppress stale labels and hit targets under either hidden view',sdkTest,t=>{
  const {guest,draw,controls} = start(t,'Visibility')
  assert.deepEqual(draw(),[])
  assert.deepEqual(controls,[])
  guest.back()
  assert.deepEqual(draw(),[])
  assert.deepEqual(controls,[])
  guest.back()
  assert.deepEqual(draw(),['shown'])
  assert.equal(controls.length,1)
})

test('a global layout callback can replace children and merge a new pre-draw listener before painting',sdkTest,t=>{
  const {draw,controls} = start(t,'Replace')
  assert.deepEqual(draw(),['new'])
  assert.deepEqual(controls,[])
  assert.deepEqual(draw(),['new'])
})
