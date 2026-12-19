import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

// Exercise focus through SDK methods, the rendered Activity, keyboard
// navigation and pointer input. No runtime object-table reads.
const source = `
import android.app.Activity;
import android.graphics.Rect;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

abstract class Probe extends Activity {
    TextView status;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        status = new TextView(this);
        status.setText(check());
        setContentView(status);
    }
    abstract String check();
}
class Policies extends Probe {
    String check() {
        View v = new View(this);
        if (v.isFocusable() || v.getFocusable() != View.FOCUSABLE_AUTO || v.isFocusableInTouchMode() ||
            !v.getDefaultFocusHighlightEnabled() || !v.getRevealOnFocusHint()) return "initial";
        v.setClickable(true);
        if (!v.isFocusable() || !v.hasFocusable() || v.hasExplicitFocusable()) return "auto";
        v.setFocusable(View.NOT_FOCUSABLE);
        if (v.isFocusable() || v.getFocusable() != View.NOT_FOCUSABLE || v.requestFocus()) return "off";
        v.setFocusableInTouchMode(true);
        if (!v.isFocusable() || !v.isFocusableInTouchMode() || !v.hasExplicitFocusable() ||
            v.getFocusable() != View.FOCUSABLE || !v.requestFocus() || !v.isFocused()) return "touch";
        v.setFocusableInTouchMode(false);
        if (!v.isFocusable() || !v.isFocused()) return "explicit";
        v.setFocusable(false);
        if (v.isFocused() || v.hasFocus() || v.findFocus() != null) return "clear";
        v.setFocusable(true);
        v.setDefaultFocusHighlightEnabled(false);
        v.setRevealOnFocusHint(false);
        if (!v.isFocusable() || v.getDefaultFocusHighlightEnabled() || v.getRevealOnFocusHint()) return "settings";
        v.setFocusable(View.FOCUSABLE_AUTO); v.setClickable(false);
        if (v.isFocusable() || !new Button(this).isFocusable()) return "restore auto";
        return "ok";
    }
}
class Detached extends Probe {
    String check() {
        LinearLayout root = new LinearLayout(this), branch = new LinearLayout(this);
        Button a = new Button(this), b = new Button(this);
        if (a.hasWindowFocus() || !a.requestFocus()) return "detached";
        branch.addView(a); branch.addView(b); root.addView(branch);
        if (!root.hasFocus() || root.isFocused() || root.getFocusedChild() != branch ||
            branch.getFocusedChild() != a || root.findFocus() != a || a.findFocus() != a ||
            b.hasFocus() || getCurrentFocus() != null) return "transferred";
        if (!b.requestFocus(View.FOCUS_RIGHT,new Rect()) || a.hasFocus() || !b.isFocused() ||
            branch.findFocus() != b || root.findFocus() != b) return "move";
        branch.clearFocus();
        if (root.hasFocus() || root.getFocusedChild() != null || b.isFocused()) return "clear";
        if (!a.requestFocus()) return "again";
        root.removeAllViews();
        if (a.hasFocus() || root.findFocus() != null || branch.hasFocus()) return "detach";
        return "ok";
    }
}
class Direction extends Probe {
    String check() {
        LinearLayout group = new LinearLayout(this);
        Button first = new Button(this), last = new Button(this);
        group.addView(first); group.addView(last);
        if (group.getDescendantFocusability() != ViewGroup.FOCUS_BEFORE_DESCENDANTS ||
            !group.requestFocus(View.FOCUS_LEFT) || !last.isFocused() ||
            !group.requestFocus(View.FOCUS_FORWARD) || !first.isFocused()) return "direction";
        group.setFocusable(true);
        if (!group.requestFocus() || !group.isFocused() || group.getFocusedChild() != null) return "before";
        group.setDescendantFocusability(ViewGroup.FOCUS_AFTER_DESCENDANTS);
        if (!group.requestFocus(View.FOCUS_UP) || !last.isFocused() || group.isFocused()) return "after";
        last.setEnabled(false);
        if (group.hasFocus() || !group.requestFocus(View.FOCUS_BACKWARD) || !first.isFocused()) return "disabled";
        group.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
        if (group.hasFocus() || first.requestFocus() || !group.requestFocus() || !group.isFocused()) return "blocked";
        try { group.setDescendantFocusability(1); return "invalid"; }
        catch (IllegalArgumentException expected) {}
        group.setFocusable(false);
        if (group.hasFocusable()) return "blocked child";
        group.setDescendantFocusability(ViewGroup.FOCUS_BEFORE_DESCENDANTS);
        last.setEnabled(true); last.setFocusedByDefault(true);
        if (!last.isFocusedByDefault() || !group.restoreDefaultFocus() || !last.isFocused()) return "default";
        group.setVisibility(View.GONE);
        if (last.isFocused() || group.hasFocusable() || last.requestFocus()) return "hidden";
        group.setVisibility(View.VISIBLE); first.setVisibility(View.INVISIBLE);
        if (!group.requestFocus() || !last.isFocused()) return "visible";
        return "ok";
    }
}
class Immediate extends Probe {
    String trace = "";
    String check() {
        LinearLayout group = new LinearLayout(this);
        Button a = new Button(this), b = new Button(this);
        group.addView(a); group.addView(b);
        View.OnFocusChangeListener listener = (v,gain)->{
            if (v.isFocused() != gain) trace += "stale";
            trace += (v == a ? "A" : "B") + (gain ? "+" : "-");
        };
        a.setOnFocusChangeListener(listener); b.setOnFocusChangeListener(listener);
        if (!a.requestFocus() || !trace.equals("A+")) return "late gain";
        if (!a.requestFocus() || !trace.equals("A+")) return "duplicate";
        if (!b.requestFocus() || !trace.equals("A+A-B+")) return "move";
        b.setFocusable(false);
        if (!trace.equals("A+A-B+B-") || group.hasFocus()) return "setter";
        if (!a.requestFocus()) return "second";
        group.clearFocus();
        return trace.equals("A+A-B+B-A+A-") ? "ok" : trace;
    }
}
class Redirect extends Probe {
    String trace = "";
    String check() {
        LinearLayout group = new LinearLayout(this);
        Button a = new Button(this), b = new Button(this);
        group.addView(a); group.addView(b);
        a.setOnFocusChangeListener((v,gain)->{
            trace += gain ? "A+" : "A-";
            if (gain && !b.requestFocus()) trace += "missed";
        });
        b.setOnFocusChangeListener((v,gain)->trace += gain ? "B+" : "B-");
        if (!a.requestFocus() || group.findFocus() != b || !trace.equals("A+A-B+")) return "nested";
        b.clearFocus();
        b.setOnFocusChangeListener((v,gain)->{ if (gain) throw new IllegalStateException("guest"); });
        try { b.requestFocus(); return "missing exception"; }
        catch (IllegalStateException e) { if (!e.getMessage().equals("guest")) return "wrong exception"; }
        b.setOnFocusChangeListener(null);
        b.clearFocus();
        if (b.getOnFocusChangeListener() != null || !b.requestFocus() || !b.isFocused()) return "retry";
        return trace.equals("A+A-B+B-") ? "ok" : trace;
    }
}
abstract class Controls extends Activity {
    TextView state;
    Button first,second;
    LinearLayout root;
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        state = new TextView(this);
        state.setText("ready"); root.addView(state);
        first = button("one"); second = button("two");
        beforeInstall();
        setContentView(root);
        afterInstall();
    }
    Button button(String name) {
        Button button = new Button(this);
        button.setAllCaps(false); button.setText(name);
        button.setOnClickListener(v->pressed(v));
        root.addView(button);
        return button;
    }
    void beforeInstall() {}
    void afterInstall() {}
    abstract void pressed(View v);
}
class Installed extends Controls {
    static Button old;
    void beforeInstall() {
        if (!first.requestFocus() || getCurrentFocus() != null || first.hasWindowFocus()) state.setText("bad detached");
    }
    void afterInstall() {
        if (getCurrentFocus() != first || getWindow().getCurrentFocus() != first ||
            getWindow().getDecorView().findFocus() != first || first.hasWindowFocus()) state.setText("bad install");
        if (old != null && (old.isFocused() || old.hasWindowFocus() || old.isAttachedToWindow()))
            state.setText("stale");
        old = first;
    }
    void pressed(View v) {
        if (!first.hasWindowFocus() || !root.hasWindowFocus()) { state.setText("window"); return; }
        Rect r = new Rect();
        first.getFocusedRect(r);
        if (r.width() != first.getWidth() || r.height() != first.getHeight()) { state.setText("bounds"); return; }
        if (!first.requestFocusFromTouch()) { state.setText("focus"); return; }
        TextView next = new TextView(this);
        setContentView(next);
        next.setText(!first.isFocused() && !root.hasFocus() && !first.hasWindowFocus() &&
            getCurrentFocus() == null && next.hasWindowFocus() ? "replaced" : "stale content");
    }
}
class Keyboard extends Controls {
    String trace = "";
    void afterInstall() {
        View.OnFocusChangeListener listener = (view,gain)->{
            trace += (view == first ? "A" : "B") + (gain ? "+" : "-");
            state.setText(trace);
        };
        first.setOnFocusChangeListener(listener); second.setOnFocusChangeListener(listener);
        if (first.getOnFocusChangeListener() != listener) state.setText("missing listener");
        second.setDefaultFocusHighlightEnabled(false);
    }
    void pressed(View v) {
        if (!v.isFocused() || v.isInTouchMode()) { state.setText("input"); return; }
        v.setFocusable(false);
    }
}
class Touch extends Controls {
    void beforeInstall() { second.setFocusableInTouchMode(true); }
    void pressed(View v) {
        if (!v.isInTouchMode()) { state.setText("wrong mode"); return; }
        if (v == second) {
            state.setText(second.requestFocus() && second.isFocused() ? "touch focus" : "missing");
        } else {
            boolean kept = second.hasFocus();
            if (first.requestFocus() || !first.requestFocusFromTouch() || first.isInTouchMode() ||
                second.isFocused() || !first.isFocused()) state.setText("failed");
            else state.setText(kept ? "retained" : "switched");
        }
    }
}
`

let image
function open(t,name) {
  const app = runtime(image ??= compileJava(source),name)
  t.after(()=>app.guest.close())
  return app
}
for (const [name,label] of [
  ['Policies','View focusability follows explicit, automatic and touch flags'],
  ['Detached','a focused child transfers to a detached hierarchy and clears on removal'],
  ['Direction','direction, descendant policy, visibility and default focus choose eligible targets'],
  ['Immediate','Java focus calls deliver loss and gain in order before returning to the caller'],
  ['Redirect','a focus listener can redirect focus or throw and resume the enclosing guest callback'],
]) test(label,sdkTest,t=>assert.deepEqual(open(t,name).draw(),['ok']))

test('pre-install focus reaches the active window, then clears on recreation and content replacement',sdkTest,t=>{
  const {guest,draw,click} = open(t,'Installed')
  assert.deepEqual(draw(),['ready','one','two'])
  guest.configure(phone,true)
  assert.deepEqual(draw(),['ready','one','two'])
  assert.deepEqual(click(),['replaced'])
})

test('keyboard traversal, focus highlights, callbacks and activation use one target',sdkTest,t=>{
  const {guest,draw,boxes} = open(t,'Keyboard')
  const highlighted = ()=>boxes.some(box=>box.color===0x18000000)
  assert.equal(draw()[0],'ready')
  assert.equal(guest.focusNext(false),true)
  assert.equal(draw()[0],'A+')
  assert.equal(highlighted(),true)
  assert.equal(guest.focusNext(false),true)
  assert.equal(draw()[0],'A+A-B+')
  assert.equal(highlighted(),false)
  assert.equal(guest.activate(0),true)
  assert.equal(draw()[0],'A+A-B+B-')
  assert.equal(guest.activate(0),false)
  assert.equal(guest.focusNext(true),true)
  assert.equal(draw()[0],'A+A-B+B-A+')
})

test('pointer DOWN enters touch mode and requestFocusFromTouch restores keyboard focus',sdkTest,t=>{
  const {guest,draw,click} = open(t,'Touch')
  assert.equal(draw()[0],'ready')
  assert.equal(click(0)[0],'switched')
  assert.equal(click(1)[0],'touch focus')
  assert.equal(click(0)[0],'retained')
  assert.equal(guest.focusNext(false),true)
  assert.equal(click(0)[0],'retained')
})
