import assert from 'node:assert/strict'
import test from 'node:test'
import { compileWindowProbe, windowScreen } from './dex-window-helpers.mjs'
import { byId, metrics } from '../runtime/devices.mjs'
import { phone, sdkTest } from './dex-helpers.mjs'

// Vendor interfaces aren't part of android.jar. Supply their public signatures
// to javac only. The DEX contains no Sidecar classes or implementation stubs.
const api = {
  SidecarProvider: `class SidecarProvider {
    public static native String getApiVersion();
    public static native SidecarInterface getSidecarImpl(android.content.Context context);
  }`,
  SidecarDeviceState: `class SidecarDeviceState {
    public int posture;
    public static int POSTURE_UNKNOWN, POSTURE_CLOSED, POSTURE_HALF_OPENED, POSTURE_OPENED, POSTURE_FLIPPED;
  }`,
  SidecarDisplayFeature: `class SidecarDisplayFeature {
    public static int TYPE_FOLD, TYPE_HINGE;
    public native int getType();
    public native void setType(int type);
    public native android.graphics.Rect getRect();
    public native void setRect(android.graphics.Rect rect);
  }`,
  SidecarWindowLayoutInfo: `class SidecarWindowLayoutInfo {
    public java.util.List<SidecarDisplayFeature> displayFeatures;
  }`,
  SidecarInterface: `interface SidecarInterface {
    interface SidecarCallback {
      void onDeviceStateChanged(SidecarDeviceState state);
      void onWindowLayoutChanged(android.os.IBinder token, SidecarWindowLayoutInfo layout);
    }
    void setSidecarCallback(SidecarCallback callback);
    SidecarDeviceState getDeviceState();
    SidecarWindowLayoutInfo getWindowLayoutInfo(android.os.IBinder token);
    void onDeviceStateListenersChanged(boolean empty);
    void onWindowLayoutChangeListenerAdded(android.os.IBinder token);
    void onWindowLayoutChangeListenerRemoved(android.os.IBinder token);
  }`,
}

const source = `
import android.app.Activity;
import android.graphics.Rect;
import android.os.Bundle;
import android.os.IBinder;
import android.view.View;
import android.widget.Button;
import androidx.window.sidecar.*;
import java.util.ArrayList;

class Screen extends Activity implements View.OnAttachStateChangeListener {
    Button label;
    IBinder token;
    SidecarInterface service;

    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        label = new Button(this);
        label.setAllCaps(false);
        getWindow().getDecorView();
        label.addOnAttachStateChangeListener(this);
        setContentView(label);
    }
    public void onViewDetachedFromWindow(View view) {}
    public void onViewAttachedToWindow(View view) {
        token = getWindow().getAttributes().token;
        service = SidecarProvider.getSidecarImpl(this);
        if (token == null || token != label.getWindowToken() || token != getWindow().getDecorView().getWindowToken()) {
            label.setText("wrong token");
        } else if (service == null) {
            label.setText(SidecarProvider.getApiVersion() == null ? "none" : "bad provider");
        } else if (service != SidecarProvider.getSidecarImpl(this)) {
            label.setText("duplicate provider");
        } else {
            run();
        }
    }
    void run() {
        SidecarWindowLayoutInfo layout = service.getWindowLayoutInfo(token);
        String out = SidecarProvider.getApiVersion() + "/" + service.getDeviceState().posture;
        for (int i = 0; i < layout.displayFeatures.size(); i++) {
            SidecarDisplayFeature feature = layout.displayFeatures.get(i);
            Rect r = feature.getRect();
            out += "/" + feature.getType() + ":" + r.left + "," + r.top + "," + r.right + "," + r.bottom;
        }
        label.setText(out);
    }
}

class Values extends Screen {
    void run() {
        SidecarDisplayFeature feature = new SidecarDisplayFeature();
        Rect original = feature.getRect();
        Rect r = new Rect(1, 2, 4, 8);
        feature.setRect(r);
        r.left = 7;
        feature.setType(SidecarDisplayFeature.TYPE_HINGE);
        SidecarDeviceState state = new SidecarDeviceState();
        state.posture = SidecarDeviceState.POSTURE_HALF_OPENED;
        SidecarWindowLayoutInfo layout = new SidecarWindowLayoutInfo();
        layout.displayFeatures = new ArrayList<SidecarDisplayFeature>();
        layout.displayFeatures.add(feature);
        boolean fields = feature.getRect() == original && original.left == 1 && original.bottom == 8 &&
            layout.displayFeatures.get(0).getType() == 2 && SidecarDisplayFeature.TYPE_FOLD == 1 &&
            SidecarDeviceState.POSTURE_UNKNOWN == 0 && SidecarDeviceState.POSTURE_CLOSED == 1 &&
            state.posture == 2 && SidecarDeviceState.POSTURE_OPENED == 3 && SidecarDeviceState.POSTURE_FLIPPED == 4;
        SidecarWindowLayoutInfo first = service.getWindowLayoutInfo(token);
        first.displayFeatures.get(0).getRect().left = 99;
        first.displayFeatures.clear();
        SidecarDeviceState stale = service.getDeviceState();
        stale.posture = 0;
        label.setText(fields + "/" + service.getWindowLayoutInfo(token).displayFeatures.get(0).getRect().left +
            "/" + service.getDeviceState().posture);
    }
}

class Listener extends Screen implements SidecarInterface.SidecarCallback, View.OnClickListener {
    static int created;
    static IBinder old;
    int step;
    String out;
    void run() {
        out = "" + (++created);
        if (old != null && !service.getWindowLayoutInfo(old).displayFeatures.isEmpty()) out += "stale";
        old = token;
        label.setOnClickListener(this);
        service.setSidecarCallback(this);
        subscribe();
    }
    void subscribe() {
        service.onDeviceStateListenersChanged(false);
        service.onWindowLayoutChangeListenerAdded(token);
        service.onWindowLayoutChangeListenerAdded(token);
    }
    public void onClick(View v) {
        if (++step == 1) service.onWindowLayoutChangeListenerRemoved(token);
        if (step == 2) service.onDeviceStateListenersChanged(true);
        if (step == 3) {
            subscribe();
            service.onWindowLayoutChangeListenerRemoved(token);
            service.onDeviceStateListenersChanged(true);
        }
        if (step == 4) subscribe();
        label.setText(out);
    }
    public void onDeviceStateChanged(SidecarDeviceState state) {
        out += "D" + state.posture;
        label.setText(out);
    }
    public void onWindowLayoutChanged(IBinder binder, SidecarWindowLayoutInfo layout) {
        out += (binder == token ? "W" : "bad") + layout.displayFeatures.size();
        label.setText(out);
    }
}

class Stress extends Screen {
    void run() {
        service.setSidecarCallback(new Counts(label));
        service.onDeviceStateListenersChanged(false);
        service.onWindowLayoutChangeListenerAdded(token);
        service = null;
    }
    static class Counts implements SidecarInterface.SidecarCallback {
        final Button label;
        int d, w, posture;
        Counts(Button value) { label = value; }
        public void onDeviceStateChanged(SidecarDeviceState state) { d++; posture = state.posture; }
        public void onWindowLayoutChanged(IBinder binder, SidecarWindowLayoutInfo layout) {
            if (binder == label.getWindowToken() && layout.displayFeatures.get(0).getType() == 1) w++;
            label.setText(d + "/" + w + "/" + posture);
        }
    }
}

class Inspection extends Screen {
    void run() {
        try {
            Class<?> api = service.getClass();
            boolean ok = api.getMethod("getWindowLayoutInfo", IBinder.class).getReturnType() == SidecarWindowLayoutInfo.class &&
                api.getMethod("setSidecarCallback", SidecarInterface.SidecarCallback.class).getReturnType() == Void.TYPE &&
                api.getMethod("onWindowLayoutChangeListenerAdded", IBinder.class).getReturnType() == Void.TYPE &&
                api.getMethod("onWindowLayoutChangeListenerRemoved", IBinder.class).getReturnType() == Void.TYPE;
            Object version = SidecarProvider.class.getMethod("getApiVersion").invoke(null);
            Object instance = SidecarProvider.class.getMethod("getSidecarImpl", android.content.Context.class).invoke(null, this);
            SidecarWindowLayoutInfo info = (SidecarWindowLayoutInfo)
                api.getMethod("getWindowLayoutInfo", IBinder.class).invoke(instance, token);
            SidecarDisplayFeature feature = info.displayFeatures.get(0);
            api.getMethod("onDeviceStateListenersChanged", Boolean.TYPE).invoke(service, true);
            SidecarDisplayFeature.class.getMethod("setType", Integer.TYPE).invoke(feature, 2);
            Object type = SidecarDisplayFeature.class.getMethod("getType").invoke(feature);
            boolean invoked = "1.0.0".equals(version) && instance == service && Integer.valueOf(2).equals(type);
            label.setText(ok && invoked ? "accepted" : "bad signature");
        } catch (Exception e) { label.setText("unavailable"); }
    }
}
`

let image
const fold = byId.get('galaxy-z-fold8')
const tri = byId.get('galaxy-z-trifold')
const open = metrics(fold, true)
const half = metrics(fold, true, false, 90)
const closed = metrics(fold)

function screen(t, activity) {
  image ??= compileWindowProbe(source, {'androidx.window.sidecar':api})
  return windowScreen(t, image, activity)
}

test('Sidecar provider is absent on a slab and reports the cover, hinge and rotated physical window', sdkTest, t => {
  const {show} = screen(t)
  assert.equal(show(phone), 'none')
  assert.equal(show(closed), '1.0.0/1')
  assert.equal(show(open), '1.0.0/3/1:1224,0,1224,1848')
  assert.equal(show(metrics(fold, true, true, 90)), '1.0.0/2/1:0,1224,1848,1224')
  assert.equal(show(phone), 'none')
})

test('TriFold exposes two independent zero-occlusion folds without a density conversion', sdkTest, t => {
  const {show} = screen(t)
  assert.equal(show(metrics(tri, true)), '1.0.0/3/1:720,0,720,1584/1:1440,0,1440,1584')
  assert.equal(show(metrics(tri, true, true)), '1.0.0/3/1:0,720,1584,720/1:0,1440,1584,1440')
})

test('Sidecar data holders support mutation, copy Rect edges and yield fresh snapshots', sdkTest, t => {
  assert.equal(screen(t, 'Values').show(open), 'true/1224/3')
})

test('Sidecar delivers callbacks without recreation for posture changes and discards stale tokens', sdkTest, t => {
  const {show} = screen(t, 'Listener')
  assert.equal(show(open), '1D3W1')
  assert.equal(show(half), '1D3W1D2W1')
  assert.equal(show({...half, angle:45}, false), '1D3W1D2W1')
  assert.equal(show(open), '1D3W1D2W1D3W1')
  assert.equal(show(metrics(fold, true, true)), '2D3W1')
  assert.equal(show(closed), '3D1W0')
  assert.equal(show(open), '4D3W1')
})

test('Sidecar removes listeners independently, cancels pending calls and separates guest instances', sdkTest, t => {
  const first = screen(t, 'Listener')
  const second = screen(t, 'Listener')
  assert.equal(first.show(open), '1D3W1')
  assert.equal(second.show(half), '1D2W1')
  assert.equal(first.click(), '1D3W1')
  assert.equal(first.show(half), '1D3W1D2')
  assert.equal(first.click(), '1D3W1D2')
  assert.equal(first.show(open, false), '1D3W1D2')
  assert.equal(first.click(), '1D3W1D2')
  assert.equal(first.click(), '1D3W1D2D3W1')
  assert.equal(second.show(open), '1D2W1D3W1')
})

test('Sidecar advertises the callback and layout method signatures AndroidX validates', sdkTest, t => {
  assert.equal(screen(t, 'Inspection').show(open), 'accepted')
})

test('Sidecar callback and binder stay reachable across guest heap collections', sdkTest, t => {
  const {show} = screen(t, 'Stress')
  assert.equal(show(open), '1/1/3')
  // Every notification creates independent data holders. Force multiple
  // collections (>512 objects each) with no guest field rooting the callback.
  for (let i=2; i<=181; i++) {
    assert.equal(show(i%2 ? open : half), `${i}/${i}/${i%2 ? 3 : 2}`)
  }
})
