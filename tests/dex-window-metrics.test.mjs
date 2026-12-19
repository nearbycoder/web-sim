import assert from 'node:assert/strict'
import test from 'node:test'
import { byId, metrics } from '../runtime/devices.mjs'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

// The Activity inspects physical pixels, SDK density and the app-visible
// rectangle through the same APIs a packaged layout library would use.
const source = `
import android.app.Activity;
import android.content.Context;
import android.graphics.Insets;
import android.graphics.Point;
import android.graphics.Rect;
import android.os.Bundle;
import android.util.DisplayMetrics;
import android.view.Display;
import android.view.DisplayCutout;
import android.view.Surface;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.WindowMetrics;
import android.widget.TextView;

@SuppressWarnings("deprecation")
abstract class Screen extends Activity {
    TextView label;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        label = new TextView(this);
        prepare();
        setContentView(label);
    }
    abstract void prepare();
}

@SuppressWarnings("deprecation")
class Services extends Screen implements View.OnAttachStateChangeListener {
    WindowManager manager;
    Display display;
    boolean lookup, detached;
    void prepare() {
        Context context = this;
        manager = getWindowManager();
        display = manager.getDefaultDisplay();
        lookup = manager == getSystemService(Context.WINDOW_SERVICE)
            && manager == context.getSystemService(WindowManager.class)
            && display.isValid() && display.getDisplayId() == Display.DEFAULT_DISPLAY
            && display.getRefreshRate() > 0f && context.getDisplay().getDisplayId() == display.getDisplayId()
            && getDisplay().getDisplayId() == display.getDisplayId();
        detached = label.getDisplay() == null;
        label.addOnAttachStateChangeListener(this);
    }
    public void onViewAttachedToWindow(View view) {
        Display actual = view.getDisplay();
        boolean attached = actual != null && actual.isValid() && actual.getDisplayId() == display.getDisplayId()
            && actual.getRotation() == display.getRotation();
        WindowMetrics current = manager.getCurrentWindowMetrics();
        WindowMetrics maximum = manager.getMaximumWindowMetrics();
        boolean window = current.getBounds().equals(maximum.getBounds()) &&
            current.getDensity() == maximum.getDensity() &&
            current.getWindowInsets().equals(maximum.getWindowInsets()) &&
            current.getWindowInsets().equals(view.getRootWindowInsets());
        label.setText(lookup + "/" + detached + "/" + attached + "/" + window);
    }
    public void onViewDetachedFromWindow(View view) {}
}

@SuppressWarnings("deprecation")
class Dimensions extends Screen {
    void prepare() {
        WindowManager wm = getSystemService(WindowManager.class);
        Display display = wm.getDefaultDisplay();
        Point real = new Point(-2,-3);
        Point legacy = new Point(-4,-5);
        Rect frame = new Rect(8,9,10,11);
        display.getRealSize(real);
        display.getSize(legacy);
        display.getRectSize(frame);
        DisplayMetrics full = new DisplayMetrics();
        DisplayMetrics normal = new DisplayMetrics();
        display.getRealMetrics(full);
        display.getMetrics(normal);
        WindowMetrics win = wm.getCurrentWindowMetrics();
        Rect bounds = win.getBounds();
        int dpi = getResources().getConfiguration().densityDpi;
        if (full.widthPixels != real.x || full.heightPixels != real.y ||
            !bounds.equals(new Rect(0,0,real.x,real.y))) {
            label.setText("bad full metrics"); return;
        }
        if (normal.widthPixels != legacy.x || normal.heightPixels != legacy.y ||
            !frame.equals(new Rect(0,0,legacy.x,legacy.y))) {
            label.setText("bad app metrics"); return;
        }
        if (full.densityDpi != dpi || normal.densityDpi != dpi || win.getDensity() != dpi / 160f ||
            normal.density != win.getDensity() || full.density != win.getDensity()) {
            label.setText("bad density"); return;
        }
        int rotation = display.getRotation();
        if (rotation != Surface.ROTATION_0 && rotation != Surface.ROTATION_90) {
            label.setText("bad rotation"); return;
        }
        label.setText(real.x + "x" + real.y + "/" + legacy.x + "x" + legacy.y + "/" + dpi + "/" + rotation);
    }
}

class Snapshots extends Screen {
    static WindowMetrics first, prior;
    String describe(WindowMetrics value) {
        if (value == null) return "-";
        Rect bounds = value.getBounds();
        WindowInsets window = value.getWindowInsets();
        Insets bars = window.getInsets(WindowInsets.Type.systemBars());
        DisplayCutout cutout = window.getDisplayCutout();
        return bounds.width() + "x" + bounds.height() + ":" + bars.top + "+" + bars.bottom +
            ":" + (int)(value.getDensity() * 160f) + ":" + (cutout == null ? 0 : cutout.getSafeInsetTop());
    }
    void prepare() {
        WindowManager wm = getWindowManager();
        WindowMetrics current = wm.getCurrentWindowMetrics();
        if (first == null) first = current;
        label.setText(describe(first) + "/" + describe(prior) + "/" + describe(current));
        prior = wm.getMaximumWindowMetrics();
    }
}

@SuppressWarnings("deprecation")
class Constructed extends Screen {
    void prepare() {
        Rect bounds = new Rect(7,13,210,320);
        WindowInsets insets = new WindowInsets.Builder()
            .setInsets(WindowInsets.Type.navigationBars(), Insets.of(0,0,0,21)).build();
        WindowMetrics legacy = new WindowMetrics(bounds,insets);
        WindowMetrics explicit = new WindowMetrics(bounds,insets,3.125f);
        bounds.right = 211;
        boolean defaults = legacy.getDensity() == 1f && legacy.getBounds() == bounds && legacy.getWindowInsets() == insets;
        boolean density = explicit.getDensity() == 3.125f && explicit.getBounds().right == 211 &&
            explicit.getWindowInsets() == insets;
        label.setText(defaults + "/" + density);
    }
}

class Points extends Screen {
    void prepare() {
        Point a = new Point();
        boolean zero = a.x == 0 && a.y == 0;
        a.set(-4,8);
        Point copy = new Point(a);
        a.offset(9,-12);
        a.negate();
        Point b = new Point(-5,4);
        boolean equal = a.equals(-5,4) && a.equals(b) && b.equals(a) && a.hashCode() == b.hashCode()
            && !a.equals(null) && !a.equals(copy) && copy.equals(-4,8);
        copy.x = Integer.MAX_VALUE;
        copy.y = -11;
        copy.offset(1,-4);
        copy.negate();
        boolean wrap = copy.x == Integer.MIN_VALUE && copy.y == 15 && a.x == -5 && a.y == 4;
        label.setText(zero + "/" + equal + "/" + wrap);
    }
}
`

const fold = byId.get('galaxy-z-fold8')
const tri = byId.get('galaxy-z-trifold')
const rotated = metrics(byId.get('pixel-7'),false,true)
let dex
function launch(t, activity) {
  const task = runtime(dex ??= compileJava(source, 26),activity)
  t.after(() => task.guest.destroy())
  return display => {
    if (display) task.guest.configure(display,false)
    return task.draw()
  }
}

test('WindowManager service lookup and attached display identity agree with current and maximum window insets', sdkTest, t => {
  const show = launch(t, 'Services')
  for (const display of [phone, rotated, metrics(fold), metrics(fold,true), metrics(tri,true,true)]) {
    assert.deepEqual(show(display), ['true/true/true/true'])
  }
})

test('real display size uses panel pixels and legacy metrics subtract safe areas on both axes', sdkTest, t => {
  const show = launch(t, 'Dimensions')
  assert.deepEqual(show(), ['1080x2400/1080x2253/420/0'])
  assert.deepEqual(show(rotated), ['2400x1080/2316x954/420/1'])
  assert.deepEqual(show(metrics(fold)), ['1248x1972/1248x1823/420/0'])
  // An unfolded panel can be wider than tall at rotation zero.
  assert.deepEqual(show(metrics(fold,true)), ['2448x1848/2448x1704/420/0'])
  assert.deepEqual(show(metrics(fold,true,true)), ['1848x2448/1848x2346/420/1'])
  assert.deepEqual(show(metrics(tri,true)), ['2160x1584/2160x1483/320/0'])
  assert.deepEqual(show(metrics(tri,true,true)), ['1584x2160/1584x2082/320/1'])
})

test('retained WindowMetrics preserve bounds, density, bars and cutouts across rotation and panel changes', sdkTest, t => {
  const show = launch(t, 'Snapshots')
  const first = '1080x2400:84+63:420:0'
  const turn = '2400x1080:63+63:420:0'
  const cover = '1080x2520:113+39:420:102'
  const inside = '2160x1584:71+30:320:0'
  assert.deepEqual(show(), [`${first}/-/${first}`])
  assert.deepEqual(show(rotated), [`${first}/${first}/${turn}`])
  assert.deepEqual(show(metrics(tri)), [`${first}/${turn}/${cover}`])
  assert.deepEqual(show(metrics(tri,true)), [`${first}/${cover}/${inside}`])
  assert.deepEqual(show(phone), [`${first}/${inside}/${first}`])
})

test('WindowMetrics retains the provided Rect and insets, defaulting the legacy constructor to density one', sdkTest, t => {
  assert.deepEqual(launch(t, 'Constructed')(), ['true/true'])
})

test('Point fields, copies, signed arithmetic, equality and hash follow Java int semantics', sdkTest, t => {
  assert.deepEqual(launch(t, 'Points')(), ['true/true/true'])
})
