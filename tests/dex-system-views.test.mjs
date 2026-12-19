import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

// A real SDK 35 image exercises Android framework signatures as compiled
// by javac and D8. The tests inspect published guest text and geometry.
const source = `
import android.app.Activity;
import android.app.UiModeManager;
import android.content.res.Configuration;
import android.graphics.Rect;
import android.os.Bundle;
import android.os.PersistableBundle;
import android.provider.Settings;
import android.view.View;
import android.view.ViewGroup;
import android.view.autofill.AutofillId;
import android.view.autofill.AutofillManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.concurrent.Executor;

abstract class Screen extends Activity {
    String error;
    void check(boolean ok, String message) { if (!ok && error == null) error = message; }
    void show(String text) {
        TextView label = new TextView(this);
        label.setText(error == null ? text : error);
        setContentView(label);
    }
    Button button(String name) {
        Button result = new Button(this);
        result.setAllCaps(false);
        result.setText(name);
        result.setOnClickListener(v -> {});
        return result;
    }
}
public class Probe extends Screen {
    int callbacks;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        UiModeManager mode = getSystemService(UiModeManager.class);
        check(mode != null && mode == getSystemService(UI_MODE_SERVICE)
            && mode == getApplicationContext().getSystemService(UiModeManager.class), "service identity");
        int config = getResources().getConfiguration().uiMode;
        int theme = (config & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
            ? UiModeManager.MODE_NIGHT_YES : UiModeManager.MODE_NIGHT_NO;
        check(mode.getNightMode() == theme &&
            Settings.Secure.getInt(getContentResolver(),"ui_night_mode",0) == theme, "different theme");
        check(mode.getCurrentModeType() == Configuration.UI_MODE_TYPE_NORMAL &&
            (config & Configuration.UI_MODE_TYPE_MASK) == mode.getCurrentModeType(), "wrong mode type");
        check(mode.getContrast() == 0.0f, "contrast");
        Executor immediate = r -> r.run();
        UiModeManager.ContrastChangeListener listener = contrast -> callbacks++;
        mode.addContrastChangeListener(immediate,listener);
        mode.removeContrastChangeListener(listener);
        mode.removeContrastChangeListener(listener);
        int rejected = 0;
        try { mode.addContrastChangeListener(null,listener); } catch (NullPointerException e) { rejected++; }
        try { mode.addContrastChangeListener(immediate,null); } catch (NullPointerException e) { rejected++; }
        show(mode.getCurrentModeType() + "/" + mode.getNightMode() + "/" + callbacks + "/" + rejected);
    }
}
class Flags extends Screen {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout parent = new FrameLayout(this);
        Button child = button("flags");
        parent.addView(child);
        check(child.isForceDarkAllowed() && parent.isForceDarkAllowed() &&
            child.isSaveFromParentEnabled() && child.getContentCaptureSession() == null, "initial flags");
        check(child.getImportantForAutofill() == View.IMPORTANT_FOR_AUTOFILL_AUTO &&
            child.getImportantForContentCapture() == View.IMPORTANT_FOR_CONTENT_CAPTURE_AUTO, "initial metadata");
        child.setForceDarkAllowed(false);
        child.setSaveFromParentEnabled(false);
        child.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        child.setImportantForContentCapture(View.IMPORTANT_FOR_CONTENT_CAPTURE_YES);
        child.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        child.setWillNotDraw(false);
        child.setOnClickListener(v -> {
            check(!child.isForceDarkAllowed() && parent.isForceDarkAllowed() &&
                !child.isSaveFromParentEnabled() && child.isLaidOut() && child.isAttachedToWindow(), "lost view flags");
            check(child.getImportantForAutofill() == View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS &&
                child.getImportantForContentCapture() == View.IMPORTANT_FOR_CONTENT_CAPTURE_YES &&
                child.getImportantForAccessibility() == View.IMPORTANT_FOR_ACCESSIBILITY_NO, "metadata alias");
            child.setForceDarkAllowed(true);
            child.setSaveFromParentEnabled(true);
            child.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_YES);
            check(child.isForceDarkAllowed() && child.isSaveFromParentEnabled() &&
                child.getImportantForAutofill() == View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS, "restore");
            child.setText(error == null ? "restored" : error);
        });
        setContentView(parent);
    }
}
class Autofill extends Screen {
    Object garbage;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        AutofillManager service = getSystemService(AutofillManager.class);
        check(service != null && service == getSystemService("autofill") &&
            service == getApplicationContext().getSystemService(AutofillManager.class), "provider identity");
        check(!service.isEnabled() && !service.hasEnabledAutofillServices() && !service.isAutofillSupported(), "enabled provider");
        Button a = button("fill"), b = button("other");
        AutofillId id = a.getAutofillId(), second = b.getAutofillId();
        check(id != null && second != null && id != second && a.getAutofillId() == id, "id identity");
        a.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_YES);
        setContentView(a);
        a.setOnClickListener(v -> {
            check(id == a.getAutofillId() && b.getAutofillId() == second && id != second, "id changed");
            service.requestAutofill(a);
            service.requestAutofill(a,9,new Rect(4,7,13,24));
            service.notifyViewVisibilityChanged(a,true);
            service.notifyViewClicked(a);
            service.notifyViewClicked(a,9);
            service.notifyViewEntered(a);
            service.notifyValueChanged(a);
            service.notifyViewExited(a);
            service.notifyViewEntered(a,9,new Rect(4,7,13,24));
            service.notifyViewVisibilityChanged(a,9,true);
            service.notifyValueChanged(a,9,null);
            service.notifyViewExited(a,9);
            service.commit(); service.cancel();
            check(!service.isEnabled() && a.getImportantForAutofill() == View.IMPORTANT_FOR_AUTOFILL_YES, "provider activated");
            a.setText(error == null ? "unchanged" : error);
        });
        for (int i=0; i<600; i++) garbage = new Object();
    }
}
class Indexed extends Screen {
    class Row extends LinearLayout {
        Row() { super(Indexed.this); setOrientation(HORIZONTAL); }
        boolean add(View v,int at,int width) {
            return addViewInLayout(v,at,new LayoutParams(width,110));
        }
        boolean insert(View v,int at,int width) {
            return addViewInLayout(v,at,new LayoutParams(width,110),true);
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Row row = new Row();
        Button a = button("A"), b = button("B"), c = button("C"), d = button("D"), e = button("E");
        row.addView(c,130,110);
        check(row.add(a,0,110), "start insertion");
        check(row.insert(b,1,120), "middle insertion");
        check(row.add(e,-1,150), "append");
        row.addView(d,3,new LinearLayout.LayoutParams(140,110));
        check(row.getChildCount() == 5 && row.getChildAt(-1) == null && row.getChildAt(5) == null, "bad child count");
        View[] ordered = {a,b,c,d,e};
        for (int i=0; i<ordered.length; i++) {
            View item = row.getChildAt(i);
            check(item == ordered[i] && row.indexOfChild(item) == i && item.getParent() == row &&
                item.getLayoutParams().width == 110+i*10, "wrong order");
        }
        setContentView(row);
        if (error != null) { show(error); return; }
        a.setOnClickListener(v -> {
            row.removeAllViewsInLayout();
            check(row.getChildCount() == 0 && a.getParent() == null && !a.isAttachedToWindow(), "remove in layout");
            row.addView(e,0);
            check(row.insert(a,1,110), "end insertion");
            row.addView(c,-1);
            check(row.getChildAt(0) == e && row.getChildAt(1) == a && row.getChildAt(2) == c, "bad reinsertion");
            check(a.isAttachedToWindow() && !b.isAttachedToWindow() && row.indexOfChild(b) == -1 &&
                row.indexOfChild(a) == 1, "stale attachment");
            if (error != null) show(error);
        });
    }
}
class InvalidIndex extends Screen {
    class Container extends FrameLayout {
        Container() { super(InvalidIndex.this); }
        boolean insert(View child,int index) { return addViewInLayout(child,index,new LayoutParams(70,50),true); }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Container group = new Container();
        View original = new View(this), incoming = new View(this);
        group.addView(original);
        int caught = 0;
        try { group.insert(incoming,2); } catch (IndexOutOfBoundsException e) { caught++; }
        try { group.addView(incoming,9); } catch (IndexOutOfBoundsException e) { caught++; }
        check(group.getChildCount() == 1 && group.getChildAt(0) == original && incoming.getParent() == null, "partial insert");
        show("caught " + caught);
    }
}
class Metadata extends Screen {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        if (state == null) {
            state = new Bundle();
            state.putCharSequence("title","initial title");
        }
        check(state.getCharSequence("missing") == null && !isFinishing(), "bad initial state");
        setTitle(state.getCharSequence("title"));
        Button action = button(getTitle().toString());
        action.setOnClickListener(v -> {
            check(!isFinishing(), "premature finish");
            finish();
            check(isFinishing(), "finish not visible");
            action.setText(error == null ? "finished" : error);
        });
        setContentView(action);
    }
    public void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putCharSequence("title","restored title");
    }
}
class Nested extends Screen {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        PersistableBundle nested = new PersistableBundle();
        nested.putLong("key",0x12345678fedcba98L);
        PersistableBundle root = new PersistableBundle(2);
        root.putPersistableBundle("nested",nested);
        root.putString("name","source");
        PersistableBundle copied = new PersistableBundle(root);
        PersistableBundle merged = new PersistableBundle();
        merged.putAll(copied);
        root.clear();
        copied.remove("nested");
        check(root.isEmpty() && !copied.containsKey("nested") && copied.getPersistableBundle("nested") == null,
            "copy changed source");
        check(merged.getPersistableBundle("nested") == nested && nested.getLong("key") == 0x12345678fedcba98L,
            "nested identity");
        show(merged.getString("name"));
    }
}
class InLayout extends Screen {
    class Panel extends ViewGroup {
        final Button child = button("new");
        int passes;
        Panel() { super(InLayout.this); }
        protected void onMeasure(int w,int h) { setMeasuredDimension(350,180); }
        protected void onLayout(boolean changed,int l,int t,int r,int b) {
            passes++;
            if (getChildCount() == 0) {
                check(addViewInLayout(child,0,new LayoutParams(173,86),true), "insert refused");
                check(child.getParent() == this && child.isAttachedToWindow(), "parent not connected");
            }
            child.measure(MeasureSpec.makeMeasureSpec(173,MeasureSpec.EXACTLY),
                MeasureSpec.makeMeasureSpec(86,MeasureSpec.EXACTLY));
            child.layout(13,21,186,107);
            child.setText(error == null ? "passes " + passes : error);
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(new Panel(),new ViewGroup.LayoutParams(350,180));
    }
}
`

let dex
function start(t,name) {
  const app = runtime(dex ??= compileJava(source),name)
  t.after(()=>app.guest.destroy())
  return app
}

test('UiModeManager shares configured appearance through both lookup APIs and validates contrast listeners',sdkTest,t=>{
  const {guest,draw} = start(t,'Probe')
  assert.deepEqual(draw(),['1/1/0/2'])
  guest.configure(phone,true)
  assert.deepEqual(draw(),['1/2/0/2'])
  guest.configure(phone,false)
  assert.deepEqual(draw(),['1/1/0/2'])
})

test('force dark, save-from-parent and content capture flags survive layout and remain independent',sdkTest,t=>{
  const {guest,draw} = start(t,'Flags')
  assert.deepEqual(draw(),['flags'])
  assert.equal(guest.pointer(0,120,250),true)
  assert.equal(guest.pointer(1,120,250),true)
  assert.deepEqual(draw(),['restored'])
})

test('AutofillManager without a provider keeps independent guest IDs and safely consumes view notifications',sdkTest,t=>{
  const {draw,click} = start(t,'Autofill')
  assert.deepEqual(draw(),['fill'])
  assert.deepEqual(click(),['unchanged'])
})

test('both addViewInLayout overloads and indexed addView retain source order, layout params and attachment',sdkTest,t=>{
  const {draw,click,controls} = start(t,'Indexed')
  assert.deepEqual(draw(),['A','B','C','D','E'])
  assert.deepEqual(controls.map(c=>[c.x,c.w]),[[0,110],[110,120],[230,130],[360,140],[500,150]])
  const first = controls.map(c=>c.id)
  assert.deepEqual(click(),['E','A','C'])
  assert.deepEqual(controls.map(c=>c.id),[first[4],first[0],first[2]])
})

test('out-of-range child insertion is catchable and leaves the original hierarchy intact',sdkTest,t=>{
  assert.deepEqual(start(t,'InvalidIndex').draw(),['caught 2'])
})

test('addViewInLayout with preventRequestLayout publishes the new child in the current layout pass',sdkTest,t=>{
  const {draw,controls} = start(t,'InLayout')
  assert.deepEqual(draw(),['passes 1'])
  assert.deepEqual(draw(),['passes 1'])
  const top = Math.round(phone.top*phone.py/phone.height)
  assert.deepEqual(controls.map(c=>[c.x,c.y,c.w,c.h]),[[13,top+21,173,86]])
})

test('Activity titles and finishing state reflect guest calls across a saved-state recreation',sdkTest,t=>{
  const {guest,draw,click} = start(t,'Metadata')
  assert.deepEqual(draw(),['initial title'])
  guest.configure(phone,true)
  assert.deepEqual(draw(),['restored title'])
  assert.equal(guest.finished(),false)
  assert.deepEqual(click(),['finished'])
  assert.equal(guest.finished(),true)
})

test('PersistableBundle copies and merges retain nested identity without aliasing the top-level map',sdkTest,t=>{
  assert.deepEqual(start(t,'Nested').draw(),['source'])
})
