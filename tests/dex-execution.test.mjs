import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

// One D8 invocation, several independent launcher classes. These programs
// deliberately use different layout and listener patterns from the APK.
const source = `
import android.app.Activity;
import android.app.Application;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.database.ContentObserver;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.os.Bundle;
import android.view.View;
import android.widget.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;

class Parent extends Activity {
    protected TextView label;
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        label = new TextView(this);
        label.setText("Created");
        setContentView(label);
    }
    protected void onStart() {
        super.onStart();
        label.setText(label.getText() + " start");
    }
    protected void onResume() {
        super.onResume();
        label.setText(label.getText() + " resume");
    }
    protected void onPause() {
        super.onPause();
        label.setText("Paused");
    }
    protected void onStop() {
        super.onStop();
        label.setText(label.getText() + " stop");
    }
}
public class Probe extends Parent {
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (state != null) label.setText(state.getString("status"));
    }
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putString("status", "Restored");
    }
    protected void onRestart() {
        super.onRestart();
        label.setText("Restart");
    }
}
class Anonymous extends Activity {
    static int seed() { return 5; }
    static int counter = seed();
    private int presses;
    private TextView label;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        label = new TextView(this);
        label.setText("🟢 Café ✓");
        layout.addView(label);
        Button action = new Button(this);
        action.setText("Shift");
        action.setAllCaps(false);
        action.setContentDescription("Change amount");
        action.setId(201);
        action.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                int[] table = new int[]{-12,4,20,117,0,103};
                int a = 0;
                for (int i=0;i<table.length;i++) a+=table[i];
                presses++;
                counter += (v.getId()==201 ? a : -1);
                label.setText("x"+presses+" → "+counter);
            }
        });
        layout.addView(action);
        setContentView(layout);
    }
}
class Steps extends Activity {
    int i;
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        Button action = new Button(this);
        action.setAllCaps(false);
        action.setText("Step");
        action.setOnClickListener(v -> {
            switch (++i) {
                case 1: action.setText("once"); break;
                case 2: action.setText("twice"); break;
                case 3: action.setText("three"); break;
                default: action.setText(Integer.toString(i));
            }
        });
        setContentView(action);
    }
}
class Wide extends Activity {
    long field;
    double scale;
    static long mix(long a, long b, int shift) { return ((a ^ b)*3L + (a >>> shift)) >> 2; }
    public void onCreate(Bundle b) {
        long[] numbers = {0xFEDCBA9876543210L, 4L, 6L, -1L};
        java.util.Arrays.fill(numbers, 1, 3, -70521L);
        System.arraycopy(numbers, 0, numbers, 2, 2);
        field = mix(numbers[2],numbers[3],17);
        scale = (double)(field & 65535L)/4.0;
        TextView view = new TextView(this);
        view.setText("wide " + (int)(field >>> 32) + " " + (int)field + " " + (int)scale);
        setContentView(view);
    }
}
class Catcher extends Activity {
    void fail() { throw new IllegalStateException("inside guest"); }
    public void onCreate(Bundle b) {
        TextView view = new TextView(this);
        synchronized (this) {
            try { fail(); }
            catch (IllegalArgumentException ignored) { view.setText("wrong catch"); }
            catch (RuntimeException ex) { view.setText(ex.getMessage()); }
        }
        setContentView(view);
    }
}
class Types extends Activity {
    public void onCreate(Bundle b) {
        java.util.concurrent.atomic.AtomicInteger n = new java.util.concurrent.atomic.AtomicInteger(3);
        java.util.List<String> words = new java.util.concurrent.CopyOnWriteArrayList<>();
        words.add(getClass() == Types.class ? getClass().getSimpleName() : "wrong type");
        words.add("!");
        StringBuilder result = new StringBuilder();
        for (String word : words) result.append(word);
        result.append(n.getAndIncrement()).append(n.get());
        result.append(Integer.numberOfLeadingZeros(n.get()));
        TextView view = new TextView(this);
        view.setText(result.toString());
        setContentView(view);
    }
}
class CustomApplication extends Application {
    static int starts;
    int changes;
    String name;
    protected void attachBaseContext(Context base) {
        super.attachBaseContext(base);
        name = getBaseContext().getPackageName();
    }
    public void onCreate() {
        super.onCreate();
        starts++;
    }
    public void onConfigurationChanged(Configuration c) {
        super.onConfigurationChanged(c);
        changes++;
    }
}
class Café extends Activity {
    public void onCreate(Bundle state) {
        CustomApplication app = (CustomApplication)getApplication();
        TextView text = new TextView(this);
        if (getApplicationContext() == app && getIntent().hasCategory("android.intent.category.LAUNCHER")) {
            text.setText(app.name + " " + getIntent().getAction() + " " +
                getIntent().getComponent().getClassName() + " " + getTitle() +
                " " + app.starts + " " + app.changes);
        }
        setContentView(text);
    }
}
class LocalSettings extends Activity {
    TextView label;
    int count;
    void show() {
        int scale = (int)Settings.Global.getFloat(getContentResolver(), Settings.Global.ANIMATOR_DURATION_SCALE, 5);
        label.setText("launch " + count + " scale " + scale);
    }
    final ContentObserver observer = new ContentObserver(new Handler(Looper.getMainLooper())) {
        public void onChange(boolean self) { show(); }
    };
    public void onCreate(Bundle b) {
        SharedPreferences prefs = getSharedPreferences("state",0);
        int before = prefs.getInt("count",0);
        SharedPreferences.Editor edit = prefs.edit().putInt("count",before+1);
        if (before != prefs.getInt("count",0)) throw new IllegalStateException("early write");
        edit.apply();
        count = prefs.getInt("count",0);
        getContentResolver().registerContentObserver(
                Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE),false,observer);
        label = new TextView(this);
        setContentView(label);
        show();
    }
    public void onDestroy() {
        getContentResolver().unregisterContentObserver(observer);
        super.onDestroy();
    }
}
class GuestFields extends Activity {
    private int value;
    public void onCreate(Bundle state) {
        TextView label = new TextView(this);
        try {
            java.lang.reflect.Field field = getClass().getDeclaredField("value");
            field.setAccessible(true);
            field.setInt(this,7);
            if (field.getInt(this) == value) Class.forName("unavailable.NoSuchType");
        } catch (ClassNotFoundException expected) {
            label.setText("stored " + value);
        } catch (ReflectiveOperationException e) { label.setText("failed"); }
        setContentView(label);
    }
}
interface GuestNames extends java.util.List<String> {}
class Interfaces extends Activity {
    public void onCreate(Bundle b) {
        TextView label = new TextView(this);
        if (Collection.class.isAssignableFrom(GuestNames.class) &&
            Iterable.class.isAssignableFrom(GuestNames.class) &&
            !Set.class.isAssignableFrom(GuestNames.class))
            label.setText("inherited");
        setContentView(label);
    }
}
class Channels extends Activity {
    public void onCreate(Bundle state) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        String name = getResources().getString(0x7f010001);
        NotificationChannel channel = new NotificationChannel("items",name,3);
        channel.setDescription(getString(0x7f010002));
        channel.setShowBadge(false);
        manager.createNotificationChannels(java.util.Arrays.asList(channel));
        channel.setDescription("changed locally");
        NotificationChannel actual = manager.getNotificationChannel("items");
        TextView label = new TextView(this);
        label.setText(0x7f010001);
        if (!actual.canShowBadge() && manager.getNotificationChannels().size() == 1 &&
                manager == getSystemService(Context.NOTIFICATION_SERVICE)) {
            label.setText(label.getText() + " " + actual.getName() + " " + actual.getDescription());
        }
        setContentView(label);
    }
}
class Connectivity extends Activity {
    public void onCreate(Bundle state) {
        final TextView view = new TextView(this);
        setContentView(view);
        final ConnectivityManager manager = getSystemService(ConnectivityManager.class);
        manager.registerDefaultNetworkCallback(new ConnectivityManager.NetworkCallback() {
            public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
                if (network == manager.getActiveNetwork() && caps.hasCapability(12))
                    view.setText(caps.hasTransport(1) ? "Wi-Fi" : "Cellular");
            }
            public void onLost(Network network) { view.setText("Disconnected"); }
        });
    }
}
class Deferred extends Activity {
    public void onCreate(Bundle state) {
        TextView text = new TextView(this);
        setContentView(text);
        Handler main = new Handler(Looper.getMainLooper());
        Runnable canceled = () -> { throw new IllegalArgumentException("not canceled"); };
        main.post(canceled);
        main.removeCallbacks(canceled);
        Thread.setDefaultUncaughtExceptionHandler((thread,error) -> {
            String name = thread.getName();
            main.post(() -> text.setText(name + " " + error.getMessage() + " " + Thread.currentThread().getName()));
        });
        new Thread(() -> {
            if (Looper.myLooper() == null) throw new IllegalStateException("handled");
        },"worker").start();
        text.setText("waiting");
    }
}
class OverflowPosts extends Activity implements Runnable {
    Handler handler = new Handler(Looper.getMainLooper());
    public void run() { handler.post(this); }
    public void onCreate(Bundle b) { run(); }
}
class PackageState extends Activity {
    public void onCreate(Bundle state) {
        SharedPreferences prefs = getSharedPreferences("state",0);
        SharedPreferences.Editor edit = prefs.edit();
        long previous = prefs.getLong("count",0);
        long next = Math.max(previous+1,8589934592L);
        edit.putLong("count",next).putLong("negative",Long.MIN_VALUE).commit();
        TextView view = new TextView(this);
        try {
            android.content.pm.PackageInfo info = getPackageManager().getPackageInfo(getPackageName(),0);
            if (getApplicationInfo().targetSdkVersion == 35)
                view.setText(info.versionName + " " + info.getLongVersionCode() + " " +
                    Runtime.getRuntime().availableProcessors() + " " +
                    System.getProperty("example.probe.unset","none") + " " +
                    prefs.getLong("count",-1) + " " + prefs.getLong("negative",0));
        } catch (android.content.pm.PackageManager.NameNotFoundException ex) { view.setText("not found"); }
        setContentView(view);
    }
}
class Updaters extends Activity {
    public volatile long sequence;
    public volatile String label;
    public volatile int count;
    public void onCreate(Bundle b) {
        AtomicLongFieldUpdater<Updaters> serial = AtomicLongFieldUpdater.newUpdater(Updaters.class,"sequence");
        AtomicIntegerFieldUpdater<Updaters> n = AtomicIntegerFieldUpdater.newUpdater(Updaters.class,"count");
        AtomicReferenceFieldUpdater<Updaters,String> text =
            AtomicReferenceFieldUpdater.newUpdater(Updaters.class,String.class,"label");
        AtomicReferenceArray<String> history = new AtomicReferenceArray<>(3);
        serial.set(this,4294967296L);
        if (serial.compareAndSet(this,4294967296L,serial.get(this)+7L) && text.compareAndSet(this,null,"ok"))
            history.compareAndSet(2,null,text.get(this));
        n.incrementAndGet(this);
        TextView view = new TextView(this);
        view.setText(history.getAndSet(2,null) + " " + serial.get(this) + " " + n.addAndGet(this,2));
        setContentView(view);
    }
}
class WrongUpdater extends Activity {
    public int count;
    public void onCreate(Bundle b) { AtomicIntegerFieldUpdater.newUpdater(WrongUpdater.class,"count"); }
}
class TimeAndStrings extends Activity {
    static long offset = -4294967296L;
    static float factor = -1.5f;
    static double scale = 2.75;
    public void onCreate(Bundle b) {
        String raw = "  A🙂B Café  ".trim();
        TextView label = new TextView(this);
        if (raw.startsWith("🙂",1) && raw.endsWith("fé") && raw.contains("B") && raw.indexOf(0x1f642) == 1 &&
            TimeUnit.SECONDS.convert(-1999,TimeUnit.MILLISECONDS) == -1 && TimeUnit.MINUTES.toSeconds(3) == 180 &&
            TimeUnit.DAYS.toNanos(Long.MAX_VALUE) == Long.MAX_VALUE && TimeUnit.SECONDS.toMillis(Long.MIN_VALUE) == Long.MIN_VALUE)
            label.setText(raw.substring(raw.lastIndexOf(' ')+1).replace('C','K') + " " +
                (int)Math.max(factor,1.25f) + " " + (int)Math.min(scale,3.0) + " " + offset);
        setContentView(label);
    }
}
class Copies extends Activity {
    public void onCreate(Bundle b) {
        ArrayList<String> words = new ArrayList<>(Collections.singletonList("B"));
        List<String> same = Collections.unmodifiableList(words);
        words.add("C");
        String[] array = same.toArray(new String[0]);
        String[] copy = array.clone();
        array[0] = "X";
        ArrayDeque<String> queue = new ArrayDeque<>();
        queue.addFirst("A");
        queue.add(copy[0]);
        queue.addLast(copy[1]);
        TextView label = new TextView(this);
        label.setText(queue.removeFirst()+queue.poll()+queue.pollLast()+array[0]);
        setContentView(label);
    }
}
class WrongArray extends Activity {
    public void onCreate(Bundle b) { Object[] names = new String[1]; names[0] = new Object(); }
}
class ReadOnly extends Activity {
    public void onCreate(Bundle b) { Collections.singletonList("first").add("second"); }
}
class Initializations { static int count; }
class LazyClass { static { Initializations.count++; } }
class GuestFactories extends Activity {
    public void onCreate(Bundle b) {
        TextView label = new TextView(this);
        try {
            ClassLoader loader = getClass().getClassLoader();
            Class<?> cls = Class.forName("LazyClass",false,loader);
            if (Initializations.count == 0 && loader.loadClass("LazyClass") == cls &&
                Class.forName("LazyClass",true,loader) == cls) {
                java.lang.reflect.Method factory = Handler.class.getDeclaredMethod("createAsync",Looper.class);
                Handler handler = (Handler)factory.invoke(null,Looper.getMainLooper());
                handler.post(() -> label.setText(String.class.getPackage().getName() + " " + Initializations.count));
            }
        } catch (ReflectiveOperationException ignored) { label.setText("failed"); }
        setContentView(label);
    }
}
class UnknownFactory extends Activity {
    public void onCreate(Bundle b) {
        try { String.class.getMethod("length"); }
        catch (ReflectiveOperationException ignored) { setContentView(new TextView(this)); }
    }
}
class Pool extends Activity {
    public void onCreate(Bundle state) {
        TextView label = new TextView(this);
        setContentView(label);
        ThreadPoolExecutor pool = new ThreadPoolExecutor(0,8,1L,TimeUnit.SECONDS,new SynchronousQueue<Runnable>(),
            runnable -> new Thread(runnable,"fromFactory"));
        pool.execute(() -> label.setText(Thread.currentThread().getName() + " " + pool.getMaximumPoolSize()));
    }
}
class TlsMetadata extends Activity {
    public void onCreate(Bundle b) {
        TextView label = new TextView(this);
        label.setText(javax.net.ssl.TrustManagerFactory.getDefaultAlgorithm());
        setContentView(label);
    }
}
class Toggles extends Activity implements CompoundButton.OnCheckedChangeListener {
    CheckBox allowed;
    Switch enabled;
    TextView report;
    int changes = 0;
    void report() {
        report.setText("events " + changes + " " + (enabled.isChecked() ? "on" : "off"));
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        allowed = new CheckBox(this);
        allowed.setText("Allowed");
        enabled = new Switch(this);
        enabled.setText("Connect");
        report = new TextView(this);
        allowed.setOnCheckedChangeListener(this);
        enabled.setOnCheckedChangeListener(this);
        allowed.setChecked(state == null || state.getBoolean("allowed"));
        enabled.setChecked(state != null && state.getBoolean("enabled"));
        enabled.setEnabled(allowed.isChecked());
        report();
        root.addView(allowed);
        root.addView(enabled);
        root.addView(report);
        setContentView(root);
    }
    public void onCheckedChanged(CompoundButton button,boolean checked) {
        changes++;
        if (button == allowed) {
            enabled.setEnabled(checked);
            if (!checked) enabled.setChecked(false);
        }
        report();
    }
    public void onSaveInstanceState(Bundle state) {
        state.putBoolean("allowed",allowed.isChecked());
        state.putBoolean("enabled",enabled.isChecked());
    }
}
class PlatformDependency extends Activity {
    public void onCreate(Bundle b) {
        try { javax.net.ssl.TrustManagerFactory.getInstance(javax.net.ssl.TrustManagerFactory.getDefaultAlgorithm()); }
        catch (Throwable ignored) { setContentView(new TextView(this)); }
    }
}
class Entries extends Activity {
    public void onCreate(Bundle state) {
        java.util.Map<String,Number> map = new java.util.LinkedHashMap<>();
        map.put("a",Float.valueOf(3.25f));
        map.put("b",Double.valueOf(-5.75));
        map.put("c",Short.valueOf((short)1234));
        map.put("d",Byte.valueOf((byte)-15));
        StringBuilder result = new StringBuilder();
        for (java.util.Map.Entry<String,Number> e : map.entrySet()) {
            result.append(e.getKey()).append(e.getValue().intValue());
        }
        TextView label = new TextView(this);
        label.setText(result.toString());
        setContentView(label);
    }
}
class Reflection extends Activity {
    public void onCreate(Bundle b) {
        try { String.class.getDeclaredField("unavailable"); }
        catch (NoSuchFieldException ignored) { setContentView(new TextView(this)); }
    }
}
class GuestLoop extends Activity {
    public void onCreate(Bundle b) { while (true) {} }
}
class SavedNumbers extends Activity {
    TextView label;
    long count;
    double delta;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        label = new TextView(this);
        setContentView(label);
        count = 1L << 34;
        delta = 1.5;
    }
    public void onSaveInstanceState(Bundle out) {
        Bundle inner = new Bundle();
        inner.putLong("bits",count+1);
        inner.putDouble("delta",delta+2.5);
        out.putBundle("inner",inner);
    }
    public void onRestoreInstanceState(Bundle in) {
        super.onRestoreInstanceState(in);
        Bundle inner = in.getBundle("inner");
        count = inner.getLong("bits");
        delta = inner.getDouble("delta",0);
    }
    public void onPostCreate(Bundle state) {
        super.onPostCreate(state);
        label.setText("saved " + count + " " + (int)delta);
    }
    public void onPostResume() {
        super.onPostResume();
        label.setText(label.getText() + " resumed");
    }
}
class ImmediateExit extends Activity {
    public void onCreate(Bundle state) { super.onCreate(state); finish(); }
    public void onStart() { throw new IllegalStateException("started after finish"); }
    public void onPause() { throw new IllegalStateException("paused before resume"); }
}
class Recursion extends Activity {
    void recurse() { recurse(); }
    public void onCreate(Bundle b) { recurse(); }
}
class LargeArray extends Activity {
    int[] values;
    public void onCreate(Bundle b) { values = new int[9999999]; }
}
class Allocations extends Activity {
    Object latest;
    public void onCreate(Bundle b) { while (true) latest = new Object(); }
}
class Unsupported extends Activity {
    public void onCreate(Bundle b) { setContentView(0x7f000001); }
}
class UnsupportedClick extends Activity {
    public void onCreate(Bundle b) {
        Button button = new Button(this);
        button.setText("Go");
        button.setOnClickListener(v -> getSystemService("missing"));
        setContentView(button);
    }
}
`
let dex
const start = (name,options) => runtime(dex ??= compileJava(source),name,options)

test('DEX runs inherited lifecycle, restart, pause, resume, and Bundle callbacks',sdkTest,()=>{
  const {guest,draw} = start('Probe')
  assert.deepEqual(draw(),['Created start resume'])
  guest.suspend(true)
  assert.deepEqual(draw(),['Paused stop'])
  guest.suspend(false)
  assert.deepEqual(draw(),['Restart start resume'])
  guest.configure(phone,true)
  assert.deepEqual(draw(),['Restored start resume'])
})

test('nested Bundle restoration precedes post-create and post-resume, early finishes skip start',sdkTest,()=>{
  const {guest,draw} = start('SavedNumbers')
  assert.deepEqual(draw(),['saved 17179869184 1 resumed'])
  guest.configure(phone,true)
  assert.deepEqual(draw(),['saved 17179869185 4 resumed'])
  const exit = start('ImmediateExit')
  assert.equal(exit.guest.finished(),true)
  exit.guest.destroy()
})

test('anonymous Android listener executes array loops, static initializer and StringBuilder in DEX',sdkTest,()=>{
  const {guest,draw,controls,click} = start('Anonymous')
  assert.deepEqual(draw(),['🟢 Café ✓','Shift'])
  assert.equal(controls[0].label,'Change amount')
  assert.deepEqual(click(),['x1 → 237','Shift'])
  assert.deepEqual(click(),['x2 → 469','Shift'])
  guest.configure(phone,true)
  assert.deepEqual(draw(),['🟢 Café ✓','Shift'])
  assert.deepEqual(click(),['x1 → 701','Shift'],'class statics survive but instance fields reset')
  assert.deepEqual(start('Anonymous').draw(),['🟢 Café ✓','Shift'])
})

test('D8 desugared lambdas and packed-switch dispatch target the captured button',sdkTest,()=>{
  const {draw,click} = start('Steps')
  assert.deepEqual(draw(),['Step'])
  assert.deepEqual([click(),click(),click(),click()],[['once'],['twice'],['three'],['4']])
})

test('bounded guest failures are explicit, including unsupported operations first executed on click',sdkTest,()=>{
  for (const [name,expected] of [
    ['GuestLoop',/instruction limit/], ['Recursion',/call depth limit/],
    ['LargeArray',/oversized DEX array/], ['Allocations',/DEX work limit/],
    ['Unsupported',/Resources\.NotFoundException/], ['Absent',/missing from classes.dex/],
  ]) assert.throws(()=>start(name),expected,name)
  const {draw,click} = start('UnsupportedClick')
  assert.deepEqual(draw(),['GO'])
  assert.throws(()=>click(),/Unsupported Android method .*getSystemService/)
})

test('paired DEX registers preserve 64-bit integer fields, arrays and conversions',sdkTest,()=>{
  const a = 0xfedcba9876543210n
  const b = BigInt.asUintN(64,-70521n)
  const result = BigInt.asIntN(64,(a ^ b)*3n + (a >> 17n)) >> 2n
  const hi = BigInt.asIntN(32,result >> 32n), lo = BigInt.asIntN(32,result)
  assert.deepEqual(start('Wide').draw(),['wide '+hi+' '+lo+' '+((result & 65535n)/4n)])
})

test('guest exceptions unwind to typed handlers and release synchronized monitors',sdkTest,()=>{
  assert.deepEqual(start('Catcher').draw(),['inside guest'])
  assert.throws(()=>start('Reflection'),/Unsupported Android reflection.*java.lang.String/)
})

test('const-class identity, Java iterators, atomic updates and bit operations are isolated in the VM',sdkTest,()=>{
  assert.deepEqual(start('Types').draw(),['Types!3429'])
})

test('manifest Application starts once, sees configuration changes and shares launcher identity',sdkTest,()=>{
  const options = {application:'CustomApplication',title:'Mon café 🎨'}
  const {guest,draw} = start('Café',options)
  const prefix = 'example.probe android.intent.action.MAIN Café Mon café 🎨 1 '
  assert.deepEqual(draw(),[prefix+'0'])
  guest.configure(phone,true)
  assert.deepEqual(draw(),[prefix+'1'])
  assert.throws(()=>start('Café',{application:'Missing'}),/application is missing/)
  assert.throws(()=>start('Café',{application:'Parent'}),/application superclass/)
})

test('guest preferences survive recreation, motion observers update live and each task starts clean',sdkTest,()=>{
  const {guest,draw} = start('LocalSettings')
  assert.deepEqual(draw(),['launch 1 scale 1'])
  guest.reduceMotion(true)
  assert.deepEqual(draw(),['launch 1 scale 0'])
  guest.configure(phone,true)
  assert.deepEqual(draw(),['launch 2 scale 0'])
  guest.reduceMotion(false)
  assert.deepEqual(draw(),['launch 2 scale 1'])
  assert.deepEqual(start('LocalSettings').draw(),['launch 1 scale 1'])
})

test('field lookup and absent-class exceptions use only the guest type table',sdkTest,()=>{
  assert.deepEqual(start('GuestFields').draw(),['stored 7'])
})

test('guest interfaces inherit Java List, Collection and Iterable without unrelated aliases',sdkTest,()=>{
  assert.deepEqual(start('Interfaces').draw(),['inherited'])
})

test('map entry iteration preserves insertion order and Number conversions',sdkTest,()=>{
  assert.deepEqual(start('Entries').draw(),['a3b-5c1234d-15'])
})

test('Context, Resources and TextView use packaged strings and isolated notification channels',sdkTest,()=>{
  const values = new Map([[0x7f010001,'Café'],[0x7f010002,'Items 📦']])
  let reads = 0
  const strings = {get(id){reads++;return values.get(id)}}
  assert.deepEqual(start('Channels',{strings}).draw(),['Café Café Items 📦'])
  assert.equal(reads,2,'each value is decoded once')
  assert.throws(()=>start('Channels'),/Missing Android string resource/)
  values.set(0x7f010001,'A'.repeat(8193))
  assert.throws(()=>start('Channels',{strings}),/Oversized Android string resource/)
})

test('ConnectivityManager callbacks follow simulated Wi-Fi, offline and cellular state',sdkTest,()=>{
  const {guest,draw} = start('Connectivity')
  assert.deepEqual(draw(),['Wi-Fi'])
  guest.connectivity(false,true)
  assert.deepEqual(draw(),['Disconnected'])
  guest.connectivity(true,false)
  assert.deepEqual(draw(),['Cellular'])
  guest.connectivity(true,true)
  assert.deepEqual(draw(),['Wi-Fi'])
})

test('queued Handler and Thread callbacks can cancel and handle guest errors within the event budget',sdkTest,()=>{
  assert.deepEqual(start('Deferred').draw(),['worker handled main'])
  assert.throws(()=>start('OverflowPosts'),/callback limit exceeded/)
})

test('package metadata, process-local JVM properties and signed long preferences survive recreation',sdkTest,()=>{
  const {guest,draw} = start('PackageState')
  assert.deepEqual(draw(),['2.3 7 1 none 8589934592 -9223372036854775808'])
  guest.configure(phone,true)
  assert.deepEqual(draw(),['2.3 7 1 none 8589934593 -9223372036854775808'])
})

test('guest atomic updaters require compatible volatile fields and preserve full long values',sdkTest,()=>{
  assert.deepEqual(start('Updaters').draw(),['ok 4294967303 3'])
  assert.throws(()=>start('WrongUpdater'),/volatile instance field/)
})

test('TimeUnit saturation, UTF-16 searches and encoded long, float and double constants',sdkTest,()=>{
  assert.deepEqual(start('TimeAndStrings').draw(),['Kafé 1 2 -4294967296'])
})

test('collection views, array cloning and deque ordering preserve reference types',sdkTest,()=>{
  assert.deepEqual(start('Copies').draw(),['ABCX'])
  assert.throws(()=>start('WrongArray'),/Incompatible Java array element/)
  assert.throws(()=>start('ReadOnly'),/Unsupported Android method .*add/)
})

test('class loading stays in the guest and reflective calls use a closed factory list',sdkTest,()=>{
  assert.deepEqual(start('GuestFactories').draw(),['java.lang 1'])
  assert.throws(()=>start('UnknownFactory'),/Unsupported Android reflective method/)
})

test('TLS metadata is available while real provider selection fails explicitly',sdkTest,()=>{
  assert.deepEqual(start('TlsMetadata').draw(),['PKIX'])
  assert.throws(()=>start('PlatformDependency'),/Unsupported Android TLS provider javax.net.ssl.TrustManagerFactory.getInstance/)
})

test('cooperative executor dispatches through the actual Java ThreadFactory and Runnable',sdkTest,()=>{
  assert.deepEqual(start('Pool').draw(),['fromFactory 8'])
})

test('checkbox and switch callbacks run synchronously, handle nested changes, and respect disabled input',sdkTest,()=>{
  const {guest,draw,controls,click} = start('Toggles')
  assert.deepEqual(draw(),['✓','Allowed','Connect','events 1 off'])
  assert.deepEqual(controls.map(item=>item.label),['Allowed','Connect'])
  assert.equal(click(1).at(-1),'events 2 on')
  guest.configure(phone,true)
  assert.equal(draw().at(-1),'events 2 on')
  assert.deepEqual(click(0),['Allowed','Connect','events 4 off'])
  assert.equal(controls[1].disabled,true)
  assert.equal(click(1).at(-1),'events 4 off')
  assert.equal(guest.activate(controls[1].id),false)
  assert.equal(click(0).at(-1),'events 5 off')
  assert.equal(click(1).at(-1),'events 6 on')
})
