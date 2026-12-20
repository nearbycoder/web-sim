import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

// Declaration order in the Android 35 SDK, including all static field reads.
const modes = [
  'CLEAR','SRC','DST','SRC_OVER','DST_OVER','SRC_IN','DST_IN','SRC_OUT','DST_OUT',
  'SRC_ATOP','DST_ATOP','XOR','DARKEN','LIGHTEN','MULTIPLY','SCREEN','ADD','OVERLAY',
]
const source = `
import android.app.Activity;
import android.content.pm.PackageManager;
import android.graphics.PorterDuff.Mode;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.Button;
import java.lang.reflect.Field;
import java.lang.reflect.Modifier;
import java.util.ArrayList;
import java.util.List;

abstract class Screen extends Activity {
    Button result;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        result = new Button(this);
        result.setAllCaps(false);
        result.setOnClickListener(v -> check());
        setContentView(result);
        check();
    }
    void check() {
        try { result.setText(probe()); }
        catch (ReflectiveOperationException unexpected) { result.setText("unexpected reflection failure"); }
    }
    abstract String probe() throws ReflectiveOperationException;
}

class Recognition extends Screen {
    String probe() {
        return android.speech.SpeechRecognizer.isRecognitionAvailable(this) + "/"
            + android.speech.SpeechRecognizer.isOnDeviceRecognitionAvailable(this);
    }
}

@SuppressWarnings("deprecation")
class Release extends Screen {
    String probe() {
        return Build.VERSION.SDK_INT + "/" + Build.VERSION.SDK + "/" + Build.VERSION.RELEASE
            + "/" + Build.VERSION.CODENAME + "/" + Build.VERSION.PREVIEW_SDK_INT
            + "/" + Build.VERSION.RELEASE_OR_CODENAME + "/" + Build.VERSION.RELEASE_OR_PREVIEW_DISPLAY
            + "/" + Build.VERSION.MEDIA_PERFORMANCE_CLASS;
    }
}
class ReflectedRelease extends Screen {
    String probe() throws ReflectiveOperationException {
        Class<?> version = Class.forName("android.os.Build$VERSION");
        Field number = version.getField("SDK_INT");
        Field release = version.getDeclaredField("RELEASE");
        if (number.getDeclaringClass() != Build.VERSION.class || number.getType() != int.class
            || number.getModifiers() != (Modifier.PUBLIC | Modifier.STATIC | Modifier.FINAL)
            || release.getType() != String.class) return "metadata";
        String s = number.getName() + "/" + number.getInt(null) + "/" + ((Integer)number.get(null)).intValue()
            + "/" + release.get(null);
        try { release.getInt(null); } catch (IllegalArgumentException expected) { s += "/type"; }
        try { version.getField("UNAVAILABLE"); } catch (NoSuchFieldException expected) { s += "/missing"; }
        try { version.getDeclaredField("UNKNOWN"); } catch (NoSuchFieldException expected) { s += "/absent"; }
        try { version.getField("MISSING"); } catch (ReflectiveOperationException expected) { s += "/base"; }
        return s;
    }
}
class Parent { public int count = 12; }
class Child extends Parent { public int other = 7; }
class InheritedField extends Screen {
    String probe() throws ReflectiveOperationException {
        Child child = new Child();
        Field field = Child.class.getField("count");
        if (field.getDeclaringClass() != Parent.class) return "owner";
        String s = field.getName() + "/" + field.getInt(child);
        field.setInt(child,41);
        try { Child.class.getDeclaredField("count"); } catch (NoSuchFieldException expected) { s += "/declared"; }
        try { Child.class.getField("unknown"); } catch (NoSuchFieldException expected) { s += "/public"; }
        return s + "/" + child.count + "/" + Child.class.getField("other").getInt(child);
    }
}
class Features extends Screen {
    int checks;
    String probe() {
        PackageManager manager = getPackageManager();
        if (!manager.hasSystemFeature(PackageManager.FEATURE_TOUCHSCREEN)
            || !manager.hasSystemFeature(PackageManager.FEATURE_WIFI)
            || !manager.hasSystemFeature(PackageManager.FEATURE_WIFI,0)
            || !manager.hasSystemFeature(PackageManager.FEATURE_SCREEN_PORTRAIT)
            || !manager.hasSystemFeature(PackageManager.FEATURE_SCREEN_LANDSCAPE)) return "missing feature";
        if (manager.hasSystemFeature(PackageManager.FEATURE_WIFI,1)
            || manager.hasSystemFeature(PackageManager.FEATURE_CAMERA)
            || manager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY,0)
            || manager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH)
            || manager.hasSystemFeature(PackageManager.FEATURE_TELEPHONY)
            || manager.hasSystemFeature("example.unavailable")) return "unsupported feature";
        return "touch/wifi/portrait/landscape/" + ++checks;
    }
}
class GraphicsModes extends Screen {
    String probe() {
        Mode[] fields = {${modes.map(name=>'Mode.'+name).join(',')}};
        String[] names = {${modes.map(name=>JSON.stringify(name)).join(',')}};
        Mode[] values = Mode.values();
        if (values.length != fields.length) return "length";
        for (int i=0; i<values.length; ++i) {
            if (values[i] != fields[i] || values[i].ordinal() != i || !values[i].name().equals(names[i])
                || Mode.valueOf(names[i]) != values[i]) return "mode " + i;
        }
        values[0] = null;
        if (Mode.values()[0] != Mode.CLEAR) return "shared array";
        String s = "modes " + fields.length;
        try { Mode.valueOf("src"); } catch (IllegalArgumentException expected) { s += "/invalid"; }
        try { Mode.valueOf(null); } catch (NullPointerException expected) { s += "/null"; }
        return s;
    }
}
class Indexed extends Screen {
    String probe() {
        ArrayList<String> items = new ArrayList<>();
        List<String> list = items;
        items.add(0,"B");
        list.add(0,"A");
        list.add(list.size(),"D");
        items.add(2,"C");
        items.add(2,null);
        String s = items.get(0) + items.get(1) + list.get(2) + list.get(3) + list.get(4);
        if (list.remove(2) != null || list.size() != 4) return "null";
        s += "/" + items.remove(1) + list.remove(2) + items.remove(0);
        items.add("C");
        items.add(1,"X");
        if (!list.remove("C")) return "missing";
        return s + "/" + list.get(0) + list.get(1) + "/" + items.size();
    }
}
class Bounds extends Screen {
    String probe() {
        ArrayList<String> items = new ArrayList<>();
        String s = "";
        try { items.remove(0); } catch (IndexOutOfBoundsException expected) { s += "E"; }
        items.add("A");
        try { items.add(-1,"bad"); } catch (IndexOutOfBoundsException expected) { s += "L"; }
        try { items.add(2,"bad"); } catch (IndexOutOfBoundsException expected) { s += "H"; }
        try { items.remove(-1); } catch (IndexOutOfBoundsException expected) { s += "l"; }
        try { items.remove(1); } catch (IndexOutOfBoundsException expected) { s += "h"; }
        return s + "/" + items.size() + "/" + items.remove(0) + "/" + items.isEmpty();
    }
}
class Suppressed extends Screen {
    String probe() {
        Throwable failure = new IllegalStateException("primary");
        Throwable first = new IllegalArgumentException("first"), second = new RuntimeException("second");
        if (failure.getSuppressed().length != 0) return "initial";
        failure.addSuppressed(first);
        Throwable[] copy = failure.getSuppressed();
        copy[0] = null;
        failure.addSuppressed(second);
        String s = failure.getMessage();
        try { failure.addSuppressed(null); } catch (NullPointerException expected) { s += "/null"; }
        try { failure.addSuppressed(failure); } catch (IllegalArgumentException expected) { s += "/self"; }
        Throwable[] errors = failure.getSuppressed();
        if (errors.length != 2 || errors[0] != first || errors[1] != second) return "order or alias";
        return s + "/" + errors[0].getMessage() + "/" + errors[1].getMessage();
    }
}
class Worker extends Screen {
    Thread job;
    String trace = "";
    Thread.UncaughtExceptionHandler handler;
    String probe() {
        Handler ui = new Handler(Looper.getMainLooper());
        Thread.setDefaultUncaughtExceptionHandler((thread,error) -> trace += "/wrong handler");
        job = new Thread(() -> {
            if (Thread.currentThread().getUncaughtExceptionHandler() == handler) trace += "/job";
            throw new IllegalStateException("failure");
        });
        if (job.getUncaughtExceptionHandler() == job.getThreadGroup()) trace += "group";
        handler = (thread,error) -> {
            if (thread == job && Thread.currentThread() == job && thread.getUncaughtExceptionHandler() == handler)
                trace += "/" + error.getMessage();
            ui.post(() -> result.setText(trace + "/" + (job.getUncaughtExceptionHandler() == null)));
        };
        job.setUncaughtExceptionHandler(handler);
        job.setUncaughtExceptionHandler(null);
        if (job.getUncaughtExceptionHandler() == job.getThreadGroup()) trace += "/reset";
        job.setUncaughtExceptionHandler(handler);
        if (job.getUncaughtExceptionHandler() == handler) trace += "/custom";
        job.start();
        return "waiting";
    }
}
class Fallback extends Screen {
    String trace = "";
    String probe() {
        Thread main = Thread.currentThread();
        Thread.UncaughtExceptionHandler group = main.getUncaughtExceptionHandler();
        if (group == null || group != main.getThreadGroup()) return "no thread group";
        Thread.setDefaultUncaughtExceptionHandler((thread,error) -> {
            if (thread == main && Thread.currentThread() == main) trace += error.getMessage();
        });
        if (main.getUncaughtExceptionHandler() != group) return "default displaced group";
        group.uncaughtException(main,new IllegalStateException("initial"));
        Thread.setDefaultUncaughtExceptionHandler((thread,error) -> trace += "/new/" + error.getMessage());
        group.uncaughtException(main,new RuntimeException("next"));
        return trace;
    }
}
`

let dex
function start(t,activity) {
  const app = runtime(dex ??= compileJava(source),activity)
  t.after(()=>app.guest.destroy())
  return app
}

for (const [activity,title,expected] of [
  ['Recognition','SpeechRecognizer reports the absence of both general and on-device services','false/false'],
  ['Release','Build.VERSION exposes the simulated Android 15 release','35/35/15/REL/0/15/15/0'],
  ['ReflectedRelease','public release fields expose metadata, boxed and primitive values, and catchable misses','SDK_INT/35/35/15/type/missing/absent/base'],
  ['InheritedField','public lookup walks superclasses while declared lookup stops at the named class','count/12/declared/public/41/7'],
  ['GraphicsModes','PorterDuff.Mode fields, ordinals and valueOf agree with a fresh values array','modes 18/invalid/null'],
  ['Indexed','ArrayList and List edit the same indexed sequence including nulls and duplicates','ABnullCD/BDA/XC/2'],
  ['Bounds','invalid insertion and removal are catchable and leave the list unchanged','ELHlh/1/A/true'],
  ['Suppressed','suppressed exceptions preserve identity and order in a defensive copy','primary/null/self/first/second'],
  ['Worker','a worker selects its own uncaught handler and releases it after the job','group/reset/custom/job/failure/true'],
  ['Fallback','the thread group forwards to the current default uncaught handler','initial/new/next'],
]) test(title,sdkTest,t=>assert.deepEqual(start(t,activity).draw(),[expected]))

test('PackageManager reports simulated hardware even when Wi-Fi is offline',sdkTest,t=>{
  const app = start(t,'Features')
  assert.deepEqual(app.draw(),['touch/wifi/portrait/landscape/1'])
  app.guest.connectivity(false,false)
  assert.deepEqual(app.click(),['touch/wifi/portrait/landscape/2'])
})

// Keep this image separate. A direct field reference or class literal anywhere
// in the same DEX would let Class.forName resolve through the DEX type table.
test('Build.VERSION is available by name alone in a reflection-only DEX',sdkTest,t=>{
  const image = compileJava(`
    import android.app.Activity;
    import android.os.Bundle;
    import android.widget.TextView;
    class Probe extends Activity {
        public void onCreate(Bundle state) {
            super.onCreate(state);
            TextView result = new TextView(this);
            setContentView(result);
            try {
                Class<?> version = Class.forName("android.os.Build$VERSION");
                int sdk = version.getField("SDK_INT").getInt(null);
                String release = (String)version.getField("RELEASE").get(null);
                try { version.getField("MISSING"); }
                catch (NoSuchFieldException expected) { result.setText(sdk + "/" + release + "/missing"); }
            } catch (ClassNotFoundException absent) { result.setText("missing class"); }
            catch (ReflectiveOperationException other) { result.setText("missing public field"); }
        }
    }
  `)
  assert.equal(Buffer.from(image).includes('Landroid/os/Build$VERSION;'),false)
  const app = runtime(image)
  t.after(()=>app.guest.destroy())
  assert.deepEqual(app.draw(),['35/15/missing'])
})
