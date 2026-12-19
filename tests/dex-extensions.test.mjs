import assert from 'node:assert/strict'
import test from 'node:test'
import { byId, metrics } from '../runtime/devices.mjs'
import { phone, sdkTest } from './dex-helpers.mjs'
import { compileWindowProbe, windowScreen } from './dex-window-helpers.mjs'

const declarations = {
  'androidx.window.extensions': {
    WindowExtensionsProvider: `class WindowExtensionsProvider {
        public static native WindowExtensions getWindowExtensions();
    }`,
    WindowExtensions: `interface WindowExtensions {
        int getVendorApiLevel();
        androidx.window.extensions.layout.WindowLayoutComponent getWindowLayoutComponent();
        androidx.window.extensions.area.WindowAreaComponent getWindowAreaComponent();
        androidx.window.extensions.embedding.ActivityEmbeddingComponent getActivityEmbeddingComponent();
    }`,
  },
  'androidx.window.extensions.area': { WindowAreaComponent:'interface WindowAreaComponent {}' },
  'androidx.window.extensions.embedding': { ActivityEmbeddingComponent:'interface ActivityEmbeddingComponent {}' },
  'androidx.window.extensions.core.util.function': { Consumer:'interface Consumer<T> { void accept(T value); }' },
  'androidx.window.extensions.layout': {
    WindowLayoutComponent: `interface WindowLayoutComponent {
        void addWindowLayoutInfoListener(android.app.Activity activity, java.util.function.Consumer<WindowLayoutInfo> callback);
        void removeWindowLayoutInfoListener(java.util.function.Consumer<WindowLayoutInfo> callback);
        void addWindowLayoutInfoListener(android.content.Context context, androidx.window.extensions.core.util.function.Consumer<WindowLayoutInfo> callback);
        void removeWindowLayoutInfoListener(androidx.window.extensions.core.util.function.Consumer<WindowLayoutInfo> callback);
    }`,
    DisplayFeature: 'interface DisplayFeature { android.graphics.Rect getBounds(); }',
    FoldingFeature: `class FoldingFeature implements DisplayFeature {
        public static int TYPE_FOLD, TYPE_HINGE, STATE_FLAT, STATE_HALF_OPENED;
        public FoldingFeature(android.graphics.Rect bounds, int type, int state) {}
        public native int getState();
        public native int getType();
        public native android.graphics.Rect getBounds();
    }`,
    WindowLayoutInfo: `class WindowLayoutInfo {
        public WindowLayoutInfo(java.util.List<DisplayFeature> features) {}
        public native java.util.List<DisplayFeature> getDisplayFeatures();
    }`,
  },
  'androidx.window.sidecar': { SidecarProvider:'class SidecarProvider { public static native String getApiVersion(); }' },
}

const base = `
import android.app.Activity;
import android.content.Context;
import android.graphics.Rect;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import androidx.window.extensions.*;
import androidx.window.extensions.layout.*;
import androidx.window.sidecar.SidecarProvider;
import java.lang.reflect.Method;
import java.util.ArrayList;

class Screen extends Activity {
    static int generation;
    int level;
    Button label;
    WindowLayoutComponent component;
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        label = new Button(this);
        label.setAllCaps(false);
        setContentView(label);
        WindowExtensions extensions = WindowExtensionsProvider.getWindowExtensions();
        level = extensions.getVendorApiLevel();
        component = extensions.getWindowLayoutComponent();
        if (extensions != WindowExtensionsProvider.getWindowExtensions() ||
            extensions.getActivityEmbeddingComponent() != null || extensions.getWindowAreaComponent() != null ||
            component != extensions.getWindowLayoutComponent()) {
            label.setText("bad vendor services");
        } else if (component == null) {
            label.setText(level + "/" + SidecarProvider.getApiVersion());
        } else {
            ++generation;
            run();
        }
    }
    void run() { label.setText("unexpected component"); }
}
`

const listener = `
class Watch extends Screen implements Consumer<WindowLayoutInfo>, View.OnClickListener {
    int step, calls;
    void run() {
        label.setOnClickListener(this);
        register();
        register();
    }
    void register() { component.addWindowLayoutInfoListener(this, this); }
    void unregister() { component.removeWindowLayoutInfoListener(this); }
    public void onClick(View v) {
        ++step;
        if (step == 1) unregister();
        if (step == 2) { register(); unregister(); }
        if (step == 3) register();
    }
    public void accept(WindowLayoutInfo info) {
        String output = level + ":" + generation + ":" + (++calls);
        for (int i=0; i<info.getDisplayFeatures().size(); i++) {
            DisplayFeature feature = info.getDisplayFeatures().get(i);
            FoldingFeature fold = (FoldingFeature) feature;
            Rect bounds = feature.getBounds();
            output += "/" + fold.getType() + "." + fold.getState() + ":" +
                bounds.left + "," + bounds.top + "," + bounds.right + "," + bounds.bottom;
        }
        label.setText(output);
    }
}
`

const probes = `
class Models extends Screen {
    void run() {
        Rect rect = new Rect(8,0,24,300);
        FoldingFeature fold = new FoldingFeature(rect, FoldingFeature.TYPE_HINGE, FoldingFeature.STATE_HALF_OPENED);
        rect.top = 90;
        Rect copy = fold.getBounds();
        copy.left = 99;
        ArrayList<DisplayFeature> features = new ArrayList<DisplayFeature>();
        WindowLayoutInfo layout = new WindowLayoutInfo(features);
        features.add(fold);
        boolean values = layout.getDisplayFeatures() == layout.getDisplayFeatures() &&
            layout.getDisplayFeatures().get(0) == fold && fold.getType() == 2 && fold.getState() == 2 &&
            fold.getBounds().left == 8 && fold.getBounds().top == 0 && FoldingFeature.TYPE_FOLD == 1 &&
            FoldingFeature.STATE_FLAT == 1;
        int rejected = 0;
        try { new FoldingFeature(new Rect(), 1, 2); } catch (IllegalArgumentException e) { rejected++; }
        try { new FoldingFeature(new Rect(8,16,8,32), 1, 1); } catch (IllegalArgumentException e) { rejected++; }
        try { new WindowLayoutInfo(null); } catch (NullPointerException e) { rejected++; }
        try { layout.getDisplayFeatures().clear(); } catch (UnsupportedOperationException e) { rejected++; }
        label.setText(values + "/" + rejected);
    }
}

class Probe extends Screen implements Consumer<WindowLayoutInfo> {
    String status = "unchecked";
    public void accept(WindowLayoutInfo info) {
        try {
            FoldingFeature fold = (FoldingFeature) info.getDisplayFeatures().get(0);
            int state = (Integer) FoldingFeature.class.getMethod("getState").invoke(fold);
            try { info.getDisplayFeatures().remove(0); status = "mutable"; }
            catch (UnsupportedOperationException expected) {}
            Rect bounds = (Rect) FoldingFeature.class.getMethod("getBounds").invoke(fold);
            label.setText(status + "/" + state + "/" + bounds.left);
            WindowLayoutComponent.class.getMethod("removeWindowLayoutInfoListener", Consumer.class).invoke(component, this);
        } catch (Exception e) { label.setText("invocation failed"); }
    }
    void run() {
        try {
            ClassLoader loader = getClass().getClassLoader();
            Class<?> vendor = loader.loadClass("androidx.window.extensions.WindowExtensionsProvider");
            Class<?> api = loader.loadClass("androidx.window.extensions.WindowExtensions");
            Class<?> componentType = loader.loadClass("androidx.window.extensions.layout.WindowLayoutComponent");
            Class<?> fold = Class.forName("androidx.window.extensions.layout.FoldingFeature");
            Class<?> legacy = Class.forName("java.util.function.Consumer");
            Class<?>[] params = { Activity.class, legacy };
            Method add = componentType.getMethod("addWindowLayoutInfoListener", params);
            params[1] = String.class;
            Method remove = componentType.getMethod("removeWindowLayoutInfoListener", legacy);
            Method add2 = componentType.getMethod("addWindowLayoutInfoListener", Context.class, Consumer.class);
            Method get = vendor.getMethod("getWindowExtensions");
            Object singleton = get.invoke(null);
            boolean methods = legacy == java.util.function.Consumer.class && add.getParameterCount() == 2 &&
                add.getParameterTypes()[1] == legacy && add.getReturnType() == Void.TYPE &&
                (remove.getModifiers() & 1) == 1 && (add2.getModifiers() & 1) == 1 &&
                add2.getDeclaringClass() == componentType && add2.getParameterTypes()[0] == Context.class &&
                add2.getParameterTypes()[1] == Consumer.class &&
                get.getReturnType() == api && (get.getModifiers() & 9) == 9 &&
                api.getMethod("getVendorApiLevel").invoke(singleton).equals(Integer.valueOf(2)) &&
                api.getMethod("getWindowLayoutComponent").invoke(singleton) == component &&
                fold.getMethod("getState").getReturnType() == Integer.TYPE &&
                fold.getMethod("getBounds").getReturnType() == Rect.class &&
                fold.getMethod("getType").getReturnType() == Integer.TYPE;
            boolean invalid = false;
            try { componentType.getMethod("addWindowLayoutInfoListener", Activity.class, Consumer.class); }
            catch (NoSuchMethodException expected) { invalid = true; }
            try { add2.invoke(component, this, "not a callback"); invalid = false; }
            catch (IllegalArgumentException expected) {}
            status = methods && invalid ? "valid" : "bad signatures";
            add2.invoke(component, this, this);
        } catch (Exception e) { label.setText("reflection failed"); }
    }
}
`

let modern
const fold = byId.get('galaxy-z-fold8')
const tri = byId.get('galaxy-z-trifold')
const open = metrics(fold, true)
const half = metrics(fold, true, false, 90)
const cover = metrics(fold)

function screen(t, activity = 'Watch') {
  modern ??= compileWindowProbe('import androidx.window.extensions.core.util.function.Consumer;' + base + listener + probes, declarations)
  return windowScreen(t, modern, activity)
}

test('WindowExtensions disables layout for slab profiles and falls back to Sidecar when the SDK is absent', sdkTest, t => {
  assert.equal(screen(t).show(phone), '0/null')
  const stripped = windowScreen(t, compileWindowProbe(base, declarations))
  assert.equal(stripped.show(open), '0/1.0.0')
  assert.equal(stripped.show(phone), '0/null')
})

test('WindowExtensions dispatches v2 fold postures and recreates registration only when the window changes', sdkTest, t => {
  const {show} = screen(t)
  assert.equal(show(open), '2:1:1/1.1:1224,0,1224,1848')
  assert.equal(show(half), '2:1:2/1.2:1224,0,1224,1848')
  assert.equal(show({...half,angle:120}, false), '2:1:2/1.2:1224,0,1224,1848')
  assert.equal(show(cover), '2:2:1')
  assert.equal(show(metrics(tri, true, true)), '2:3:1/1.1:0,720,1584,720/1.1:0,1440,1584,1440')
  assert.equal(show(phone), '0/null')
  assert.equal(show(open), '2:4:1/1.1:1224,0,1224,1848')
})

test('WindowExtensions removes a consumer, cancels queued events and keeps other guest callbacks alive', sdkTest, t => {
  const first = screen(t)
  const second = screen(t)
  const initial = '2:1:1/1.1:1224,0,1224,1848'
  assert.equal(first.show(open), initial)
  assert.equal(second.show(open), initial)
  assert.equal(first.click(), initial)
  assert.equal(first.show(half, false), initial)
  assert.equal(first.click(), initial)
  assert.equal(first.click(), '2:1:2/1.2:1224,0,1224,1848')
  for (let i=2; i<=140; i++) {
    assert.equal(second.show(i%2 ? open : half), `2:1:${i}/1.${i%2 ? 1 : 2}:1224,0,1224,1848`)
  }
})

test('WindowExtensions validates reflective signatures, invokes listeners and accepts their removal during delivery', sdkTest, t => {
  const {show} = screen(t, 'Probe')
  assert.equal(show(open), 'valid/1/1224')
  assert.equal(show(half, false), 'valid/1/1224')
})

test('WindowExtensions constructors preserve list backing, validate bounds and return defensive Rect copies', sdkTest, t => {
  assert.equal(screen(t, 'Models').show(open), 'true/4')
})

test('An SDK v1-only guest receives Activity and java.util.function.Consumer callbacks', sdkTest, t => {
  const v1 = compileWindowProbe('import java.util.function.Consumer;' + base + listener, declarations)
  const {show,click} = windowScreen(t, v1, 'Watch')
  assert.equal(show(open), '1:1:1/1.1:1224,0,1224,1848')
  assert.equal(show(half), '1:1:2/1.2:1224,0,1224,1848')
  click()
  assert.equal(show(open, false), '1:1:2/1.2:1224,0,1224,1848')
})
