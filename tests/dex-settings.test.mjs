import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

// SDK 35 compiles the actual provider descriptors, including the two
// Dalvik registers for long defaults. No settings provider runs on the host.
const source = `
import android.app.Activity;
import android.content.ContentResolver;
import android.database.ContentObserver;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.provider.Settings.Global;
import android.provider.Settings.Secure;
import android.util.AndroidException;
import android.view.ViewConfiguration;
import android.view.accessibility.AccessibilityManager;
import android.widget.TextView;

@SuppressWarnings("deprecation")
public class Probe extends Activity {
    static final String UNKNOWN = "example.unconfigured";
    ContentResolver resolver;
    TextView label;
    String read() throws Exception {
        int i = Secure.getInt(resolver,UNKNOWN,-23);
        long n = Settings.System.getLong(resolver,UNKNOWN,0x8123456789abcdefL);
        float f = Global.getFloat(resolver,UNKNOWN,-7.25f);
        if (n != 0x8123456789abcdefL || f != -7.25f || i != -23) return "wrong default";
        if (Global.getLong(resolver,UNKNOWN,Long.MIN_VALUE) != Long.MIN_VALUE ||
            Secure.getLong(resolver,UNKNOWN,Long.MAX_VALUE) != Long.MAX_VALUE ||
            Settings.System.getInt(resolver,UNKNOWN,-1) != -1 ||
            Global.getInt(resolver,UNKNOWN,Integer.MAX_VALUE) != Integer.MAX_VALUE ||
            Secure.getFloat(resolver,UNKNOWN,1.5f) != 1.5f ||
            Settings.System.getFloat(resolver,UNKNOWN,0.125f) != 0.125f) return "wrong overload";
        if (Secure.getString(resolver,Secure.ANDROID_ID) != null ||
            Global.getString(resolver,UNKNOWN) != null || Settings.System.getString(resolver,UNKNOWN) != null)
            return "unexpected simulated value";
        return "defaults";
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        resolver = getContentResolver();
        label = new TextView(this);
        setContentView(label);
        refresh();
    }
    void refresh() {
        try { label.setText(read()); }
        catch (Exception e) { label.setText("unexpected " + e.getMessage()); }
    }
}
class Missing extends Probe {
    String read() throws Exception {
        String result = "";
        try { Secure.getInt(resolver,UNKNOWN); }
        catch (Settings.SettingNotFoundException e) { if (UNKNOWN.equals(e.getMessage())) result += "i"; }
        try { Global.getLong(resolver,UNKNOWN); }
        catch (AndroidException e) { if (e instanceof Settings.SettingNotFoundException) result += "l"; }
        try { Settings.System.getFloat(resolver,UNKNOWN); }
        catch (RuntimeException e) { return "unchecked"; }
        catch (Exception e) { if (e instanceof AndroidException) result += "f"; }
        try { Settings.System.getInt(resolver,Settings.System.FONT_SCALE); }
        catch (Settings.SettingNotFoundException e) { result += "d"; }
        return result;
    }
}
class Profile extends Probe {
    String read() throws Exception {
        int mode = Secure.getInt(resolver,"ui_night_mode");
        int reported = getResources().getConfiguration().uiMode & 0x30;
        if (mode != (reported == 0x20 ? 2 : 1) || Secure.getLong(resolver,"ui_night_mode") != mode ||
            Secure.getFloat(resolver,"ui_night_mode") != mode) return "night mismatch";
        float scale = Settings.System.getFloat(resolver,Settings.System.FONT_SCALE);
        if (scale != getResources().getConfiguration().fontScale ||
            Settings.System.getFloat(resolver,Settings.System.FONT_SCALE,-1f) != scale ||
            Settings.System.getLong(resolver,Settings.System.FONT_SCALE,-7) != -7) return "scale mismatch";
        return Secure.getString(resolver,"ui_night_mode") + "/" +
            Settings.System.getString(resolver,Settings.System.FONT_SCALE) + "/" +
            Settings.System.getString(resolver,Settings.System.TIME_12_24);
    }
}
@SuppressWarnings("deprecation")
class Access extends Probe {
    String read() throws Exception {
        AccessibilityManager m = (AccessibilityManager)getSystemService(ACCESSIBILITY_SERVICE);
        int a = Secure.getInt(resolver,Secure.ACCESSIBILITY_ENABLED,13);
        int b = Secure.getInt(resolver,Secure.TOUCH_EXPLORATION_ENABLED);
        int hold = Secure.getInt(resolver,"long_press_timeout",-1);
        if ((a == 1) != m.isEnabled() || (b == 1) != m.isTouchExplorationEnabled() ||
            hold != ViewConfiguration.getLongPressTimeout()) return "different services";
        if (Global.getInt(resolver,Secure.ACCESSIBILITY_ENABLED,23) != 23 ||
            Settings.System.getInt(resolver,"ui_night_mode",24) != 24 ||
            Secure.getInt(resolver,Global.ANIMATOR_DURATION_SCALE,25) != 25) return "namespace leak";
        return a + "/" + b + "/" + hold + "/" + Secure.getInt(resolver,"accessibility_display_inversion_enabled",17);
    }
}
@SuppressWarnings("deprecation")
class Motion extends Probe {
    int calls;
    Uri observed;
    final ContentObserver watcher = new ContentObserver(new Handler(Looper.getMainLooper())) {
        public void onChange(boolean self,Uri changed) {
            if (self || !observed.equals(changed)) { label.setText("wrong change"); return; }
            calls++;
            refresh();
        }
    };
    public void onCreate(Bundle state) {
        super.onCreate(state);
        observed = Global.getUriFor(Global.ANIMATOR_DURATION_SCALE);
        resolver.registerContentObserver(observed,false,watcher);
    }
    String read() throws Exception {
        float scale = Global.getFloat(resolver,Global.ANIMATOR_DURATION_SCALE);
        if (Global.getInt(resolver,Global.WINDOW_ANIMATION_SCALE) != scale ||
            Global.getLong(resolver,Global.TRANSITION_ANIMATION_SCALE) != (long)scale ||
            Settings.System.getFloat(resolver,Settings.System.WINDOW_ANIMATION_SCALE,-1f) != scale ||
            Settings.System.getInt(resolver,Settings.System.TRANSITION_ANIMATION_SCALE) != scale)
            return "scales disagree";
        return calls + "/" + Global.getString(resolver,Global.ANIMATOR_DURATION_SCALE);
    }
    public void onDestroy() {
        resolver.unregisterContentObserver(watcher);
        super.onDestroy();
    }
}
@SuppressWarnings("deprecation")
class Uris extends Probe {
    String read() {
        if (Secure.CONTENT_URI != Secure.CONTENT_URI || Settings.System.CONTENT_URI == Global.CONTENT_URI ||
            !"content://settings/secure".equals(Secure.CONTENT_URI.toString()) ||
            !"content://settings/system".equals(Settings.System.CONTENT_URI.toString()) ||
            !"content://settings/global".equals(Global.CONTENT_URI.toString())) return "content URI";
        Uri first = Settings.System.getUriFor(Settings.System.WINDOW_ANIMATION_SCALE);
        if (!first.equals(Global.getUriFor(Global.WINDOW_ANIMATION_SCALE))) return "alias";
        String key = "a/b ?#雪";
        Uri custom = Secure.getUriFor(key);
        if (!key.equals(custom.getLastPathSegment())) return "bad key";
        return custom.toString() + "/" + Settings.System.getUriFor(Settings.System.FONT_SCALE).getPath();
    }
}
`

let dex
function start(t,name='Probe') {
  const app = runtime(dex ??= compileJava(source),name)
  t.after(()=>app.guest.destroy())
  return app
}

test('Secure, Global and System preserve typed defaults, wide values and absent strings',sdkTest,t=>{
  assert.deepEqual(start(t).draw(),['defaults'])
})

test('missing or non-integral values throw a catchable checked SettingNotFoundException',sdkTest,t=>{
  assert.deepEqual(start(t,'Missing').draw(),['ilfd'])
})

test('settings and Configuration share simulated theme, font scale and US time convention',sdkTest,t=>{
  const {guest,draw} = start(t,'Profile')
  assert.deepEqual(draw(),['1/1.0/12'])
  guest.configure(phone,true,1.125)
  assert.deepEqual(draw(),['2/1.125/12'])
  guest.configure(phone,false,1.05)
  assert.deepEqual(draw(),['1/1.05/12'])
  guest.configure(phone,false,0.9)
  assert.deepEqual(draw(),['1/0.9/12'])
})

test('Secure accessibility and long-press values agree with the corresponding local services',sdkTest,t=>{
  assert.deepEqual(start(t,'Access').draw(),['0/0/500/0'])
})

test('motion scales update through a guest ContentObserver, with independent task state',sdkTest,t=>{
  const {guest,draw} = start(t,'Motion')
  assert.deepEqual(draw(),['0/1'])
  guest.reduceMotion(true)
  assert.deepEqual(draw(),['1/0'])
  guest.reduceMotion(true)
  assert.deepEqual(draw(),['1/0'])
  assert.deepEqual(start(t,'Motion').draw(),['0/1'])
  guest.reduceMotion(false)
  assert.deepEqual(draw(),['2/1'])
})

test('each namespace has a stable content URI, encoded keys and shared legacy motion aliases',sdkTest,t=>{
  assert.deepEqual(start(t,'Uris').draw(),['content://settings/secure/a%2Fb%20%3F%23%E9%9B%AA//system/font_scale'])
})
