import assert from 'node:assert/strict'
import test from 'node:test'
import { byId, metrics } from '../runtime/devices.mjs'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

// One SDK-built DEX exercises Window APIs through the normal guest method
// dispatch. All identity and hierarchy checks use real Java references.
const source = `
import android.app.Activity;
import android.content.res.Configuration;
import android.os.Bundle;
import android.view.*;
import android.widget.*;

class Screen extends Activity {
    String problem;
    void check(boolean ok, String detail) {
        if (!ok && problem == null) problem = detail;
    }
    Button button(String title, int id) {
        Button result = new Button(this);
        result.setId(id);
        result.setAllCaps(false);
        result.setText(problem == null ? title : problem);
        return result;
    }
}

public class Probe extends Screen {
    static Window previous;
    static Object oldDecorContext;
    Window window;
    ViewGroup decor;
    FrameLayout content;
    void installed(View child) {
        check(window == getWindow() && window.getDecorView() == decor && window.peekDecorView() == decor, "decor changed");
        check(window.findViewById(android.R.id.content) == content && findViewById(android.R.id.content) == content, "content changed");
        check(content.getChildCount() == 1 && content.getChildAt(0) == child, "content children");
        check(child.getParent() == content && child.getRootView() == decor, "content parent");
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        window = getWindow();
        check(window.getContext() == this && window.peekDecorView() == null, "premature decor");
        decor = (ViewGroup) window.getDecorView();
        content = window.findViewById(android.R.id.content);
        check(content.getId() == android.R.id.content && content.getParent() == decor, "content ID");
        check(decor.getRootView() == decor && decor.getParent() == null, "decor root");
        check(decor.getChildCount() == 1 && decor.getChildAt(0) == content && content.getChildCount() == 0, "empty tree");
        check(content.getRootView() == decor && content.getContext() == this, "content context");
        Class<?> type = decor.getClass();
        check(type.getSimpleName().equals("DecorView") && type.getSuperclass() == FrameLayout.class, "decor class");
        check(content.getClass() == FrameLayout.class && !type.isInstance(content), "content class");
        check(FrameLayout.class.getSuperclass() == ViewGroup.class && ViewGroup.class.getSuperclass() == View.class, "class parent");
        check(type.isAssignableFrom(type) && !type.isAssignableFrom(content.getClass()), "decor assignability");
        check(FrameLayout.class.isAssignableFrom(type) && ViewGroup.class.isAssignableFrom(type)
            && ViewParent.class.isAssignableFrom(type) && !Button.class.isAssignableFrom(type), "decor hierarchy");
        check(window.findViewById(View.NO_ID) == null && content.findViewById(1234) == null, "missing ID");
        if (previous != null) {
            check(previous != window && previous.peekDecorView() != decor, "reused window");
            check(previous.getContext() != this && previous.getDecorView().getContext() == oldDecorContext, "old decor context");
            check(previous.findViewById(701).getContext() == previous.getContext(), "old view context");
        }
        oldDecorContext = decor.getContext();
        previous = window;
        FrameLayout root = new FrameLayout(this);
        Button first = button("first", 701);
        root.addView(first);
        window.setContentView(root);
        installed(root);
        check(first.getRootView() == decor && first.getParent() == root, "nested parent");
        check(window.findViewById(701) == first && findViewById(701) == first && decor.findViewById(701) == first, "nested lookup");
        if (problem != null) first.setText(problem);
        first.setOnClickListener(v -> replace(root,first));
    }
    void replace(FrameLayout root, Button first) {
        Button next = button("second",702);
        FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(315,184);
        setContentView(next,params);
        installed(next);
        check(next.getLayoutParams() == params, "activity params");
        check(root.getParent() == null && first.getRootView() == root && first.getParent() == root, "detached hierarchy");
        check(findViewById(701) == null && window.findViewById(701) == null && root.findViewById(701) == first, "stale ID");
        check(findViewById(702) == next && window.findViewById(702) == next, "new ID");
        if (problem != null) next.setText(problem);
        next.setOnClickListener(v -> {
            FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(278,162);
            Button third = button("third",703);
            window.setContentView(third,lp);
            installed(third);
            check(next.getParent() == null && next.getRootView() == next, "detached leaf");
            check(third.getLayoutParams() == lp && window.findViewById(702) == null, "window params");
            if (problem != null) third.setText(problem);
            third.setOnClickListener(unused -> setContentView(root));
        });
    }
}

class Reinstall extends Screen {
    boolean full(View view) {
        ViewGroup.LayoutParams params = view.getLayoutParams();
        return params != null && params.width == ViewGroup.LayoutParams.MATCH_PARENT
            && params.height == ViewGroup.LayoutParams.MATCH_PARENT;
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Window window = getWindow();
        Button child = button("same",730);
        setContentView(child);
        ViewGroup content = window.findViewById(android.R.id.content);
        check(full(child) && full(content), "missing full-size params");
        check(child.getLayoutParams() != content.getLayoutParams(), "shared params");
        FrameLayout.LayoutParams custom = new FrameLayout.LayoutParams(310,157);
        setContentView(child,custom);
        check(child.getLayoutParams() == custom && full(content), "reinstall activity params");
        if (problem != null) child.setText(problem);
        child.setOnClickListener(v -> {
            window.setContentView(v);
            check(full(v) && v.getLayoutParams() != custom, "stale params");
            check(content.getChildCount() == 1 && content.getChildAt(0) == v && v.getParent() == content, "duplicate root");
            child.setText(problem == null ? "full" : problem);
        });
    }
}

class Tags extends Screen {
    static final int ONE = 0x7f020001, TWO = 0x7f020002;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Window window = getWindow();
        FrameLayout content = findViewById(android.R.id.content);
        View decor = window.peekDecorView();
        check(decor != null && decor.findViewById(android.R.id.content) == content, "lazy lookup");
        Object owner = new Object();
        decor.setTag("plain");
        decor.setTag(ONE,owner);
        decor.setTag(TWO,content);
        content.setTag(ONE,this);
        check(decor.getTag(ONE) == owner && decor.getTag(TWO) == content, "key identity");
        check(content.getTag(ONE) == this && content.getTag(TWO) == null && content.getTag(0) == null, "tag scope");
        TextView foreign = new TextView(getApplicationContext());
        check(foreign.getContext() == getApplicationContext() && foreign.getContext() != this, "explicit context");
        decor.setTag(ONE,this);
        decor.setTag(TWO,null);
        check(decor.getTag(ONE) == this && decor.getTag(TWO) == null && "plain".equals(decor.getTag()), "tag removal");
        try { decor.setTag(android.R.id.content,owner); check(false,"framework key"); }
        catch (IllegalArgumentException expected) {}
        try { decor.setTag(1,owner); check(false,"unqualified key"); }
        catch (IllegalArgumentException expected) {}
        Button result = button("tags",704);
        setContentView(result);
        check(decor.getTag(ONE) == this && content.getTag(ONE) == this, "lost during installation");
        if (problem != null) result.setText(problem);
    }
}

class Flags extends Screen {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout frame = new FrameLayout(this);
        check(frame.willNotDraw() && frame.getClipChildren() && frame.getClipToPadding(), "group defaults");
        frame.setClipChildren(false);
        check(!frame.getClipChildren() && frame.getClipToPadding() && frame.willNotDraw(), "child clip");
        frame.setWillNotDraw(false);
        frame.setClipToPadding(false);
        frame.setClipChildren(true);
        check(!frame.willNotDraw() && frame.getClipChildren() && !frame.getClipToPadding(), "independent flags");
        Button child = button("hidden ink",705);
        check(!child.willNotDraw(), "button default");
        child.setWillNotDraw(true);
        child.setOnClickListener(v -> {
            check(v.willNotDraw() && !frame.willNotDraw(), "child flags");
            v.setWillNotDraw(false);
            child.setText(problem == null ? "drawn" : problem);
        });
        frame.addView(child);
        setContentView(frame);
    }
}

@SuppressWarnings("deprecation")
class Attributes extends Screen {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Window window = getWindow();
        WindowManager.LayoutParams attrs = window.getAttributes();
        check(window.getAttributes() == attrs, "changed attributes");
        attrs.flags = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN;
        attrs.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE;
        attrs.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
        window.setAttributes(attrs);
        WindowManager.LayoutParams next = window.getAttributes();
        String values = next.width + "/" + next.height + "/" + next.flags + "/" + next.softInputMode
            + "/" + next.layoutInDisplayCutoutMode;
        setContentView(button(values,731));
    }
}

@SuppressWarnings("deprecation")
class Bars extends Screen {
    final int STATUS = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS;
    final int NAV = WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
    final int TOP = 0xff214263, BOTTOM = 0xff672341;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Window window = getWindow();
        WindowInsetsController bars = window.getInsetsController();
        check(bars == window.getInsetsController(), "changed controller");
        boolean dark = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        check((bars.getSystemBarsAppearance() & (STATUS | NAV)) == (dark ? 0 : STATUS | NAV), "initial appearance");
        window.setStatusBarColor(TOP);
        window.setNavigationBarColor(BOTTOM);
        check(window.getStatusBarColor() == TOP && window.getNavigationBarColor() == BOTTOM, "color getters");
        window.setStatusBarContrastEnforced(true);
        window.setNavigationBarContrastEnforced(false);
        check(window.isStatusBarContrastEnforced() && !window.isNavigationBarContrastEnforced(), "status contrast");
        window.setStatusBarContrastEnforced(false);
        window.setNavigationBarContrastEnforced(true);
        check(!window.isStatusBarContrastEnforced() && window.isNavigationBarContrastEnforced(), "navigation contrast");
        bars.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        check(bars.getSystemBarsBehavior() == WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE, "bar behavior");
        bars.setSystemBarsAppearance(0,STATUS | NAV);
        bars.setSystemBarsAppearance(STATUS | NAV,NAV);
        bars.setSystemBarsAppearance(STATUS,0);
        Button button = button("fit " + bars.getSystemBarsAppearance(),706);
        button.setOnClickListener(v -> {
            int current = bars.getSystemBarsAppearance();
            if (current == NAV) {
                window.setDecorFitsSystemWindows(false);
                bars.setSystemBarsAppearance(STATUS,STATUS);
                button.setText("edge " + bars.getSystemBarsAppearance());
            } else {
                window.setDecorFitsSystemWindows(true);
                bars.setSystemBarsAppearance(0,NAV);
                window.setStatusBarColor(0);
                window.setNavigationBarColor(0);
                check(window.getStatusBarColor() == 0 && window.getNavigationBarColor() == 0, "stale bar colors");
                button.setText(problem == null ? "clear " + bars.getSystemBarsAppearance() : problem);
            }
        });
        setContentView(button);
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

test('Window and Activity replace nested content while preserving the decor and content frame',sdkTest,t=>{
  const {guest,draw,controls,click} = start(t,'Probe')
  assert.deepEqual(draw(),['first'])
  const initial = controls[0].id
  assert.equal(guest.activate(initial),true)
  assert.equal(guest.activate(initial),false,'retired control before rendering the replacement')
  assert.deepEqual(draw(),['second'])
  assert.deepEqual(controls.map(c=>[c.w,c.h]),[[315,184]])
  assert.equal(guest.activate(initial),false)
  assert.deepEqual(click(),['third'])
  assert.deepEqual(controls.map(c=>[c.w,c.h]),[[278,162]])
  assert.deepEqual(click(),['first'])
  assert.equal(controls[0].id,initial)
  assert.equal(guest.configure(rotated,true),true)
  assert.deepEqual(draw(),['first'])
  assert.notEqual(controls[0].id,initial)
})

test('early Activity lookup creates a decor with independent keyed and unkeyed tags',sdkTest,t=>{
  assert.deepEqual(start(t,'Tags').draw(),['tags'])
})

test('a DEX without a FrameLayout reference can still inspect the implicit Window classes',sdkTest,t=>{
  // A separate type table is essential here. A single FrameLayout literal
  // anywhere in the image would resolve a different Class handle.
  const minimal = compileJava(`
    import android.app.Activity;
    import android.os.Bundle;
    import android.view.*;
    import android.widget.TextView;
    public class Probe extends Activity {
        public void onCreate(Bundle state) {
            super.onCreate(state);
            Window w = getWindow();
            View content = w.findViewById(android.R.id.content);
            View decor = w.peekDecorView();
            Class<?> frame = content.getClass(), root = decor.getClass();
            boolean valid = root.getSuperclass() == frame && frame.isInstance(content) && frame.isInstance(decor)
                && frame.getSuperclass() == ViewGroup.class && frame.isAssignableFrom(root) && ViewGroup.class.isAssignableFrom(frame)
                && ViewParent.class.isAssignableFrom(frame) && !frame.isInstance(null);
            TextView label = new TextView(this);
            label.setText(valid ? root.getSimpleName() + "/" + frame.getName() : "wrong class");
            setContentView(label);
        }
    }`)
  assert.equal(Buffer.from(minimal).includes('Landroid/widget/FrameLayout;'),false)
  const {guest,draw} = runtime(minimal)
  t.after(()=>guest.destroy())
  assert.deepEqual(draw(),['DecorView/android.widget.FrameLayout'])
})

test('reinstalling the current root resets explicit layout parameters without duplicating it',sdkTest,t=>{
  const {controls,draw,click} = start(t,'Reinstall')
  assert.deepEqual(draw(),['same'])
  assert.deepEqual(controls.map(c=>[c.w,c.h]),[[310,157]])
  const first = controls[0].id
  assert.deepEqual(click(),['full'])
  const top = Math.round(phone.top*phone.py/phone.height), bottom = Math.round(phone.bottom*phone.py/phone.height)
  assert.deepEqual(controls.map(c=>[c.id,c.w,c.h]),[[first,phone.px,phone.py-top-bottom]])
})

test('drawing and clipping flags are independent and suppress ink without disabling a control',sdkTest,t=>{
  const {controls,draw,click} = start(t,'Flags')
  assert.deepEqual(draw(),[])
  assert.deepEqual(controls.map(c=>c.label),['hidden ink'])
  assert.deepEqual(click(),['drawn'])
})

test('window attributes retain independent size, flags, soft input and cutout fields',sdkTest,t=>{
  assert.deepEqual(start(t,'Attributes').draw(),['-1/-1/384/16/3'])
})

test('WindowInsetsController applies masked appearance and the guest can draw under both bars',sdkTest,t=>{
  const {guest,labels,controls,boxes} = start(t,'Bars')
  for (const display of [phone,rotated]) {
    if (display!==phone) guest.configure(display,true)
    const {width,height,px,py} = display
    const left = Math.round(display.left*px/width), right = Math.round(display.right*px/width)
    const top = Math.round(display.top*py/height), bottom = Math.round(display.bottom*py/height)
    const fits = [left,top,px-left-right,py-top-bottom]
    const colors = [0xff214263,0xff672341]
    const bars = [[0,0,px,top,colors[0]],[0,py-bottom,px,bottom,colors[1]]]
    for (const [text,rect,ink] of [['fit 16',fits,0xfff5f5f5],['edge 24',[0,0,px,py],0xff202124],['clear 8',fits,0xff202124]]) {
      controls.length = boxes.length = labels.length = 0
      assert.equal(guest.render(),ink)
      assert.deepEqual(labels.map(l=>l.text),[text])
      assert.deepEqual(controls.map(c=>[c.x,c.y,c.w,c.h]),[rect])
      const overlays = boxes.filter(b=>b.y===0 && b.h===top || b.y===py-bottom && b.h===bottom)
      assert.deepEqual(overlays.map(b=>[b.x,b.y,b.w,b.h,b.color]),text==='clear 8'?[]:bars)
      if (overlays.length) assert.deepEqual(boxes.slice(-2),overlays,'system bars draw above the content')
      if (text!=='clear 8') assert.equal(guest.activate(controls[0].id),true)
    }
  }
})
