import assert from 'node:assert/strict'
import test from 'node:test'
import { byId, metrics } from '../runtime/devices.mjs'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

// API 26 keeps Java 8 default methods on their declaring interfaces. The
// Activity classes share a DEX image, but each launch gets its own VM.
const source = `
import android.app.Activity;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Trace;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.accessibility.AccessibilityManager;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

abstract class Screen extends Activity {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView view = new TextView(this);
        view.setText(probe());
        setContentView(view);
    }
    abstract String probe();
}

interface Base {
    default int id() { return 1; }
    default int nested() { return 10 + id(); }
}
interface Left extends Base {}
interface Right extends Base { default int id() { return 2; } }
interface Leaf extends Right { default int id() { return 3; } }
interface Qualified extends Base { default int id() { return Base.super.id() + 6; } }
class Plain implements Left {}
class Diamond implements Left, Right {}
class Reverse implements Right, Left {}
class Deeper extends Diamond implements Leaf {}
class Parent { public int id() { return 4; } }
class Inherits extends Parent implements Leaf {}
class Overrides extends Deeper { public int id() { return 5; } }
class SuperCall implements Qualified {}
class Dispatch extends Screen {
    static int launches;
    String probe() {
        Base[] receivers = {new Plain(),new Diamond(),new Reverse(),new Deeper(),new Inherits(),new Overrides(),new SuperCall()};
        int signature = 0;
        for (int i=0; i<20; ++i) {
            signature = 0;
            for (Base receiver : receivers) {
                int id = receiver.id();
                if (receiver.nested() != id + 10) return "wrong receiver";
                signature = 10 * signature + id;
            }
            if (signature != 1223457) return "order " + signature;
        }
        return ++launches + "/" + signature;
    }
}

abstract class Maps extends Screen {
    String keys(Map<String,String> map) {
        String result = "";
        for (String key : map.keySet()) result += key;
        return result;
    }
    String entries(Map<String,String> map) {
        String result = "";
        for (Map.Entry<String,String> entry : map.entrySet()) result += entry.getKey() + "=" + entry.getValue() + "/";
        return result;
    }
}
class AccessOrder extends Maps {
    String probe() {
        Map<String,String> map = new LinkedHashMap<>(2,0.5f,true);
        map.put("A","a"); map.put("B",null); map.put("C","c");
        if (!map.containsKey("A") || !map.containsKey("B") || map.containsKey("X")) return "presence";
        String s = keys(map);
        if (!"a".equals(map.get("A"))) return "get";
        s += "/" + keys(map);
        if (map.get("B") != null) return "present null";
        s += "/" + keys(map);
        if (!"c".equals(map.getOrDefault("C","missing")) || !"missing".equals(map.getOrDefault("D","missing")))
            return "fallback";
        s += "/" + keys(map);
        if (!"a".equals(map.put("A","new"))) return "replaced";
        s += "/" + keys(map);
        if (map.putIfAbsent("B","b") != null || !"new".equals(map.putIfAbsent("A","ignored"))) return "putIfAbsent";
        return s + "/" + entries(map) + map.size();
    }
}
class BulkOrder extends Maps {
    String probe() {
        LinkedHashMap<String,String> map = new LinkedHashMap<>(0,0.75f,true);
        map.put("A","old"); map.put("B","b"); map.put("C","old");
        LinkedHashMap<String,String> source = new LinkedHashMap<>(3,0.75f,false);
        source.put("C","c"); source.put("A","changed"); source.put("D","d");
        source.get("C");
        source.put("A",null);
        map.putAll(source);
        LinkedHashMap<String,String> copy = new LinkedHashMap<>(map);
        copy.get("B");
        if (map.getOrDefault("A","missing") != null) return "null fallback";
        String result = keys(source) + "/" + keys(copy) + "/" + entries(map);
        if (!"b".equals(map.remove("B")) || map.containsKey("B")) return "remove";
        return result + keys(map);
    }
}
class Membership extends Maps {
    String probe() {
        LinkedHashMap<String,String> map = new LinkedHashMap<>(4,0.75f,true);
        map.put(null,"x"); map.put("A",null); map.put("B","b");
        if (!map.containsKey(null) || !map.containsValue(null) || !map.containsValue("x")
            || map.containsValue("missing")) return "membership";
        String result = keys(map);
        if (!"x".equals(map.get(null))) return "null key";
        return result + "/" + keys(map);
    }
}
class InvalidMaps extends Screen {
    String probe() {
        String trace = "";
        try { new LinkedHashMap<>(-1); } catch (IllegalArgumentException expected) { trace += "size"; }
        try { new LinkedHashMap<>(-2,0.5f,true); } catch (IllegalArgumentException expected) { trace += "/capacity"; }
        try { new LinkedHashMap<>(2,-1f); } catch (IllegalArgumentException expected) { trace += "/negative"; }
        try { new LinkedHashMap<>(1,0f,false); } catch (IllegalArgumentException expected) { trace += "/zero"; }
        try { new LinkedHashMap<>(1,Float.NaN,true); } catch (IllegalArgumentException expected) { trace += "/nan"; }
        try { new LinkedHashMap<>().putAll(null); } catch (NullPointerException expected) { trace += "/putAll"; }
        try { new LinkedHashMap<String,String>((Map<String,String>)null); }
        catch (NullPointerException expected) { trace += "/copy"; }
        return trace;
    }
}

abstract class Packages extends Screen {
    Intent launcher() { return new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER); }
    boolean absent(Intent request,int flags) {
        PackageManager pm = getPackageManager();
        return pm.resolveActivity(request,flags) == null && pm.queryIntentActivities(request,flags).isEmpty();
    }
}
class Discovery extends Packages {
    String probe() {
        PackageManager pm = getPackageManager();
        List<ResolveInfo> list = pm.queryIntentActivities(launcher(),0);
        if (list.size() != 1) return "launcher count";
        ResolveInfo result = list.get(0);
        ActivityInfo info = result.activityInfo;
        if (info == null || info != result.activityInfo || !info.enabled || !info.exported
            || !getPackageName().equals(info.packageName) || !info.name.equals(Discovery.class.getName())
            || !info.applicationInfo.packageName.equals(info.packageName) || info.applicationInfo.targetSdkVersion != 35)
            return "metadata";
        ResolveInfo resolved = pm.resolveActivity(launcher().setPackage(getPackageName()),0);
        if (!resolved.activityInfo.name.equals(info.name) || result.isDefault || result.priority != 0) return "implicit";
        Intent direct = new Intent(this,Discovery.class).setAction(Intent.ACTION_VIEW);
        if (pm.queryIntentActivities(direct,PackageManager.MATCH_DEFAULT_ONLY).size() != 1
            || !pm.resolveActivity(direct,0).activityInfo.name.equals(info.name)) return "explicit";
        return info.name + "/" + result.loadLabel(pm) + "/" + info.loadLabel(pm);
    }
}
class PackageScope extends Packages {
    String probe() {
        String other = "example.foreign";
        if (!absent(launcher().setPackage(other),0)
            || !absent(launcher().setComponent(new ComponentName(other,PackageScope.class.getName())),0)
            || !absent(new Intent(this,Discovery.class),0)
            || getPackageManager().getLaunchIntentForPackage(other) != null) return "foreign component";
        if (!absent(launcher(),PackageManager.MATCH_DEFAULT_ONLY)
            || !absent(launcher().addCategory(Intent.CATEGORY_DEFAULT),0)
            || !absent(launcher().setAction(Intent.ACTION_VIEW),0)
            || !absent(launcher().setType("text/plain"),0)) return "unexpected filter match";
        PackageManager pm = getPackageManager();
        Intent first = pm.getLaunchIntentForPackage(getPackageName());
        first.setAction(Intent.ACTION_SEND).setComponent(null);
        first.removeCategory(Intent.CATEGORY_LAUNCHER);
        Intent next = pm.getLaunchIntentForPackage(getPackageName());
        if (first == next || !next.hasCategory(Intent.CATEGORY_LAUNCHER) || !Intent.ACTION_MAIN.equals(next.getAction())
            || !next.getComponent().equals(getComponentName()) || !getIntent().hasCategory(Intent.CATEGORY_LAUNCHER))
            return "aliased launcher";
        return next.getComponent().getPackageName() + "/" + next.getComponent().getClassName();
    }
}
class LauncherMetadata extends Packages {
    String probe() {
        PackageManager pm = getPackageManager();
        Intent received = getIntent();
        received.setAction(Intent.ACTION_VIEW).setComponent(null);
        received.removeCategory(Intent.CATEGORY_LAUNCHER);
        Intent front = pm.getLaunchIntentForPackage(getPackageName());
        if (front == null || !Intent.ACTION_MAIN.equals(front.getAction())
            || !front.hasCategory(Intent.CATEGORY_LAUNCHER)) return "mutable filter";
        ComponentName expected = new ComponentName(this,LauncherMetadata.class);
        if (!expected.equals(front.getComponent()) || !expected.equals(getComponentName())) return "mutable component";
        if (pm.resolveActivity(new Intent(this,LauncherMetadata.class),0) == null
            || pm.queryIntentActivities(launcher(),0).size() != 1) return "lost launcher";
        return received.getAction();
    }
}

class Accessibility extends Screen implements AccessibilityManager.AccessibilityStateChangeListener,
        AccessibilityManager.TouchExplorationStateChangeListener {
    int changes;
    public void onAccessibilityStateChanged(boolean enabled) { ++changes; }
    public void onTouchExplorationStateChanged(boolean enabled) { ++changes; }
    String probe() {
        AccessibilityManager manager = getSystemService(AccessibilityManager.class);
        if (manager == null || manager != getSystemService(ACCESSIBILITY_SERVICE)
            || manager.isEnabled() || manager.isTouchExplorationEnabled() || manager.isRequestFromAccessibilityTool()
            || !manager.getInstalledAccessibilityServiceList().isEmpty()
            || !manager.getEnabledAccessibilityServiceList(-1).isEmpty()) return "service defaults";
        if (manager.removeAccessibilityStateChangeListener(this) || !manager.addAccessibilityStateChangeListener(this)
            || !manager.addTouchExplorationStateChangeListener(this)
            || !manager.removeAccessibilityStateChangeListener(this) || manager.removeAccessibilityStateChangeListener(this)
            || !manager.removeTouchExplorationStateChangeListener(this) || manager.removeTouchExplorationStateChangeListener(this))
            return "listener identity";
        return changes + "/" + manager.getRecommendedTimeoutMillis(750,AccessibilityManager.FLAG_CONTENT_CONTROLS);
    }
}
class WindowHandlers extends Activity implements View.OnAttachStateChangeListener, Runnable {
    LinearLayout root;
    TextView output;
    Handler shared;
    boolean unattached;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        root = new LinearLayout(this);
        output = new TextView(this);
        root.addView(output);
        unattached = root.getHandler() == null && output.getHandler() == null;
        output.addOnAttachStateChangeListener(this);
        setContentView(root);
    }
    public void onViewAttachedToWindow(View view) {
        view.removeOnAttachStateChangeListener(this);
        shared = view.getHandler();
        if (!unattached || shared == null || shared != root.getHandler() || shared != getWindow().getDecorView().getHandler()
            || shared.getLooper() != Looper.getMainLooper()) { output.setText("window"); return; }
        shared.post(this);
    }
    public void onViewDetachedFromWindow(View view) {}
    public void run() {
        root.removeAllViews();
        boolean detached = output.getHandler() == null;
        root.addView(output);
        if (detached && output.getHandler() == shared && Looper.myLooper() == shared.getLooper())
            output.setText("main callback");
    }
}
class DisabledTrace extends Screen {
    String probe() {
        if (Trace.isEnabled()) return "enabled";
        Trace.beginSection("draw");
        Trace.beginAsyncSection("frame",7);
        Trace.setCounter("frames",0x100000001L);
        Trace.endAsyncSection("frame",7);
        Trace.endSection();
        return Trace.isEnabled() ? "enabled" : "disabled";
    }
}
@SuppressWarnings("deprecation")
class Limits extends Screen {
    static ViewConfiguration original;
    String probe() {
        ViewConfiguration current = ViewConfiguration.get(this);
        if (original == null) original = current;
        return ViewConfiguration.getTouchSlop() + "/" + current.getScaledTouchSlop()
            + "/" + current.getScaledPagingTouchSlop() + "/" + original.getScaledTouchSlop()
            + "/" + ViewConfiguration.getLongPressTimeout() + "/" + ViewConfiguration.getZoomControlsTimeout();
    }
}
`

let dex
function launch(t,activity) {
  const task = runtime(dex ??= compileJava(source,26),activity,{title:'SDK checks'})
  t.after(()=>task.guest.destroy())
  return task
}

test('most-specific interface defaults and inherited class overrides survive repeated dispatch and recreation',sdkTest,t=>{
  const {guest,draw} = launch(t,'Dispatch')
  const landscape = metrics(byId.get('pixel-7'),false,true)
  assert.equal(Buffer.from(dex).includes('$-CC;'),false,'D8 must leave default methods on the interfaces')
  for (let i=0;i<12;i++) {
    if (i) guest.configure(i%2 ? landscape : phone,false)
    assert.deepEqual(draw(),[(i+1)+'/1223457'])
  }
})

for (const [activity,title,expected] of [
  ['AccessOrder','LinkedHashMap reads and writes touch present keys, including null values, while containsKey does not','ABC/BCA/CAB/ABC/BCA/C=c/B=b/A=new/3'],
  ['BulkOrder','LinkedHashMap putAll follows source order and insertion-ordered copies ignore reads','CAD/BCAD/B=b/C=c/D=d/A=null/CDA'],
  ['Membership','containsKey and containsValue preserve access order with null keys and values','nullAB/ABnull'],
  ['InvalidMaps','invalid LinkedHashMap capacity, load factors and null source maps throw catchable exceptions','size/capacity/negative/zero/nan/putAll/copy'],
  ['Discovery','PackageManager resolves the implicit launcher and explicit Activity with matching metadata and labels','Discovery/SDK checks/SDK checks'],
  ['PackageScope','launcher queries stay in the current package and return independent intents','example.probe/PackageScope'],
  ['LauncherMetadata','editing the received intent preserves the registered launcher filter and component','android.intent.action.VIEW'],
  ['Accessibility','accessibility and exploration listeners are independent on a disabled manager','0/750'],
  ['WindowHandlers','a View shares the window handler only while attached and can post to the main looper','main callback'],
  ['DisabledTrace','Android Trace stays disabled across synchronous and asynchronous calls','disabled'],
]) test(title,sdkTest,t=>assert.deepEqual(launch(t,activity).draw(),[expected]))

test('ViewConfiguration scales slop by current density while retaining the old snapshot and fixed timeouts',sdkTest,t=>{
  const {guest,draw} = launch(t,'Limits')
  const slop = display=>Math.round(8*display.dpi/160)
  // The 390 dpi cover also exercises rounding a fractional pixel threshold.
  for (const display of [phone,metrics(byId.get('galaxy-z-trifold'),true),metrics(byId.get('pixel-9-pro-fold')),phone]) {
    guest.configure(display,false)
    assert.deepEqual(draw(),[[8,slop(display),2*slop(display),slop(phone),500,3000].join('/')])
  }
})
