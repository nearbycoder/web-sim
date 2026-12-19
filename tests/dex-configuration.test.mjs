import test from 'node:test'
import assert from 'node:assert/strict'
import { byId, metrics } from '../runtime/devices.mjs'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

// One SDK 35 build. Observe device changes through the Activity's Java fields
// and rendered text, without reading simulated object slots from the host.
const source = `
import android.app.Activity;
import android.content.res.Configuration;
import android.os.Bundle;
import android.os.LocaleList;
import android.util.DisplayMetrics;
import android.widget.TextView;
import java.util.Locale;
import static android.content.pm.ActivityInfo.*;
import static android.content.res.Configuration.*;

public abstract class Probe extends Activity {
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        TextView text = new TextView(this);
        text.setText(probe(getResources().getConfiguration(),getResources().getDisplayMetrics()));
        setContentView(text);
    }
    abstract String probe(Configuration c, DisplayMetrics d);
}
@SuppressWarnings("deprecation")
class Observe extends Probe {
    static Configuration live, first;
    static DisplayMetrics display, saved;
    String probe(Configuration c, DisplayMetrics d) {
        if (first == null) {
            live = c;
            display = d;
            first = new Configuration(c);
            saved = new DisplayMetrics();
            saved.setTo(d);
        }
        if (live != c || display != d) return "stale resources";
        if (first.orientation != ORIENTATION_PORTRAIT || first.isNightModeActive() ||
            first.fontScale != 1 || first.densityDpi != 420 || first.screenWidthDp != 411 ||
            saved.widthPixels != 1080 || saved.heightPixels != 2253 || saved.scaledDensity != 2.625f)
            return "snapshot changed";
        if (d.densityDpi != c.densityDpi || d.density != d.densityDpi/160f ||
            d.scaledDensity != c.fontScale*d.density || c.fontWeightAdjustment != 0 ||
            c.smallestScreenWidthDp != Math.min(c.screenWidthDp,c.screenHeightDp))
            return "inconsistent metrics";
        return c.orientation + "/" + c.screenWidthDp + "/" + c.screenHeightDp + "/" +
            d.widthPixels + "/" + d.heightPixels + "/" + d.densityDpi + "/" +
            (c.isNightModeActive() ? 1 : 0) + "/" + (int)(100*c.fontScale);
    }
}
@SuppressWarnings("deprecation")
class Copies extends Probe {
    String probe(Configuration c, DisplayMetrics d) {
        Configuration a = new Configuration();
        if (a.fontScale != 0 || a.orientation != 0 || a.fontWeightAdjustment != Integer.MAX_VALUE ||
            !a.getLocales().isEmpty()) return "unset";
        a.setTo(c);
        if (a == c || a.compareTo(c) != 0 || !a.equals((Object)c) || a.hashCode() != c.hashCode() ||
            !a.isLayoutSizeAtLeast(SCREENLAYOUT_SIZE_NORMAL) || a.isLayoutSizeAtLeast(SCREENLAYOUT_SIZE_XLARGE))
            return "copy";
        a.screenWidthDp = 10;
        if (a.equals(c) || a.compareTo(c) >= 0 || c.screenWidthDp != 411) return "independence";
        a.setToDefaults();
        if (a.fontScale != 1 || a.screenWidthDp != 0 || a.isNightModeActive()) return "defaults";
        DisplayMetrics b = new DisplayMetrics();
        if (b.density != 0 || b.widthPixels != 0) return "new metrics";
        b.setTo(d);
        if (!b.equals(d) || !b.equals((Object)d) || b.hashCode() != d.hashCode()) return "copy metrics";
        b.widthPixels = 10; b.heightPixels = 20; b.xdpi = 30.5f; b.ydpi = 40.5f;
        b.density = 2.5f; b.densityDpi = 400; b.scaledDensity = 5f;
        if (b.equals(d) || b.widthPixels != 10 || b.heightPixels != 20 || b.xdpi != 30.5f ||
            b.ydpi != 40.5f || b.density != 2.5f || b.densityDpi != 400 || b.scaledDensity != 5 ||
            d.densityDpi != 420 || d.widthPixels != 1080) return "write metrics";
        b.setToDefaults();
        if (b.widthPixels != 0 || b.heightPixels != 0 || b.density != d.density ||
            b.xdpi != d.densityDpi || b.ydpi != d.densityDpi || b.scaledDensity != b.density)
            return "default metrics";
        return "ok";
    }
}
class Delta extends Probe {
    String probe(Configuration c, DisplayMetrics d) {
        Configuration base = new Configuration(c), delta = new Configuration();
        delta.screenLayout = SCREENLAYOUT_ROUND_YES;
        delta.uiMode = UI_MODE_NIGHT_YES;
        delta.colorMode = COLOR_MODE_WIDE_COLOR_GAMUT_YES | COLOR_MODE_HDR_YES;
        delta.orientation = ORIENTATION_LANDSCAPE;
        delta.screenWidthDp = 700;
        delta.densityDpi = 320;
        delta.fontScale = 1.25f;
        delta.fontWeightAdjustment = 200;
        int flags = CONFIG_SCREEN_LAYOUT | CONFIG_UI_MODE | CONFIG_COLOR_MODE | CONFIG_ORIENTATION |
                    CONFIG_SCREEN_SIZE | CONFIG_DENSITY | CONFIG_FONT_SCALE | CONFIG_FONT_WEIGHT_ADJUSTMENT;
        if (base.diff(delta) != flags || !base.equals(c)) return "diff";
        if (base.updateFrom(delta) != flags || base.diff(delta) != 0 || base.updateFrom(delta) != 0)
            return "update";
        if (!base.isScreenHdr() || !base.isScreenWideColorGamut() || !base.isScreenRound() ||
            !base.isNightModeActive() || (base.uiMode & UI_MODE_TYPE_MASK) != UI_MODE_TYPE_NORMAL ||
            (base.screenLayout & SCREENLAYOUT_SIZE_MASK) != (c.screenLayout & SCREENLAYOUT_SIZE_MASK) ||
            base.screenHeightDp != c.screenHeightDp || base.fontWeightAdjustment != 200)
            return "mask";
        Configuration again = new Configuration(c), changes = Configuration.generateDelta(c,base);
        if (changes.screenHeightDp != 0 || changes.uiMode != UI_MODE_NIGHT_YES ||
            changes.screenLayout != SCREENLAYOUT_ROUND_YES || again.updateFrom(changes) != flags ||
            !again.equals(base)) return "roundtrip";
        if (!Configuration.needNewResources(flags,0) ||
            !Configuration.needNewResources(CONFIG_ORIENTATION,CONFIG_ORIENTATION) ||
            Configuration.needNewResources(CONFIG_DENSITY,CONFIG_UI_MODE) ||
            Configuration.needNewResources(0,-1)) return "invalidate";
        return "ok";
    }
}
class InputDelta extends Probe {
    String probe(Configuration c, DisplayMetrics d) {
        Configuration a = new Configuration(c), b = new Configuration();
        b.mcc = 310; b.mnc = 260;
        b.touchscreen = TOUCHSCREEN_NOTOUCH; b.keyboard = KEYBOARD_QWERTY;
        b.keyboardHidden = KEYBOARDHIDDEN_YES; b.hardKeyboardHidden = HARDKEYBOARDHIDDEN_NO;
        b.navigation = NAVIGATION_DPAD; b.navigationHidden = NAVIGATIONHIDDEN_NO;
        b.smallestScreenWidthDp = 600;
        int flags = CONFIG_MCC | CONFIG_MNC | CONFIG_TOUCHSCREEN | CONFIG_KEYBOARD |
            CONFIG_KEYBOARD_HIDDEN | CONFIG_NAVIGATION | CONFIG_SMALLEST_SCREEN_SIZE;
        if (a.diff(b) != flags || a.updateFrom(b) != flags || a.diff(b) != 0) return "bits";
        if (a.hardKeyboardHidden != HARDKEYBOARDHIDDEN_NO || a.keyboardHidden != KEYBOARDHIDDEN_YES ||
            a.navigationHidden != NAVIGATIONHIDDEN_NO || a.smallestScreenWidthDp != 600 ||
            a.mcc != 310 || a.mnc != 260 || a.keyboard != KEYBOARD_QWERTY ||
            a.navigation != NAVIGATION_DPAD || a.touchscreen != TOUCHSCREEN_NOTOUCH) return "values";
        return "ok";
    }
}
@SuppressWarnings("deprecation")
class Languages extends Probe {
    String probe(Configuration c, DisplayMetrics d) {
        if (!c.locale.equals(Locale.US) || !Locale.getDefault().equals(Locale.US) ||
            !"en-US".equals(c.getLocales().toLanguageTags()) || !c.getLocales().equals(LocaleList.getDefault()))
            return "device";
        Locale arabic = new Locale("AR","eg");
        LocaleList list = new LocaleList(arabic,Locale.US,new Locale("ar","EG"));
        if (list.size() != 2 || list.indexOf(Locale.US) != 1 || list.indexOf(Locale.ROOT) != -1 ||
            list.get(-1) != null || list.get(2) != null || !list.get(0).equals(arabic) ||
            !"ar-EG,en-US".equals(list.toLanguageTags())) return "list";
        Configuration a = new Configuration(c);
        a.setLocales(list);
        if (a.getLayoutDirection() != 1 || !a.locale.equals(arabic) ||
            c.diff(a) != (CONFIG_LOCALE | CONFIG_LAYOUT_DIRECTION)) return "rtl";
        Configuration b = new Configuration(c);
        if (b.updateFrom(a) != (CONFIG_LOCALE | CONFIG_LAYOUT_DIRECTION) || !b.equals(a)) return "apply";
        a.setLayoutDirection(Locale.US);
        if (a.getLayoutDirection() != 0 || !a.locale.equals(arabic) ||
            b.diff(a) != CONFIG_LAYOUT_DIRECTION) return "direction only";
        a.locale = Locale.ENGLISH;
        if (!"en".equals(a.getLocales().toLanguageTags()) || !b.getLocales().equals(list)) return "legacy";
        a.setLocale(null);
        if (a.locale != null || !a.getLocales().isEmpty() || a.getLayoutDirection() != 0) return "reset";
        if (!LocaleList.getEmptyLocaleList().equals(a.getLocales())) return "empty";
        return "ok";
    }
}
class Tags extends Probe {
    String probe(Configuration c, DisplayMetrics d) {
        LocaleList list = LocaleList.forLanguageTags("en-Latn-US,he-IL");
        Locale first = list.get(0), second = list.get(1);
        if (list.size() != 2 || !"Latn".equals(first.getScript()) || !"en".equals(first.getLanguage()) ||
            !"US".equals(first.getCountry()) || !"en-Latn-US,he-IL".equals(list.toLanguageTags()))
            return "parse";
        Configuration a = new Configuration(c);
        a.setLocale(second);
        if (a.getLayoutDirection() != 1 || !"he-IL".equals(a.getLocales().toLanguageTags())) return "Hebrew";
        a.setLocale(Locale.forLanguageTag("ar-Latn-EG"));
        if (a.getLayoutDirection() != 0) return "script";
        a.setLayoutDirection(Locale.forLanguageTag("en-Arab-US"));
        if (a.getLayoutDirection() != 1) return "override";
        if (!Locale.ROOT.toLanguageTag().equals("und") || !Locale.US.toString().equals("en_US"))
            return "root";
        return "ok";
    }
}
class Secondary extends Probe {
    String probe(Configuration c, DisplayMetrics d) {
        Configuration a = new Configuration(c), b = new Configuration(c);
        b.setLocales(LocaleList.forLanguageTags("en-US,fr-FR"));
        if (a.updateFrom(b) != CONFIG_LOCALE || a.getLayoutDirection() != 0 ||
            !a.equals(b) || a.updateFrom(b) != 0) return "fallback";
        a.setLayoutDirection(Locale.forLanguageTag("he-IL"));
        if (a.updateFrom(Configuration.generateDelta(c,b)) != 0 || a.getLayoutDirection() != 1)
            return "unrelated direction";
        if (LocaleList.getDefault() != LocaleList.getAdjustedDefault() ||
            LocaleList.forLanguageTags(null) != LocaleList.getEmptyLocaleList() ||
            !LocaleList.forLanguageTags("").isEmpty()) return "defaults";
        return "ok";
    }
}
class Retained extends Probe {
    static Configuration snapshot;
    static LocaleList locales;
    static DisplayMetrics saved;
    String probe(Configuration c, DisplayMetrics d) {
        if (snapshot == null) {
            snapshot = new Configuration(c);
            snapshot.setLocales(LocaleList.forLanguageTags("fa-Arab-IR,en-US"));
            saved = new DisplayMetrics();
            saved.setTo(d);
            locales = c.getLocales();
            c.setLocale(Locale.ENGLISH);
            c.densityDpi = 90;
            d.widthPixels = 99;
        } else if (c.densityDpi != d.densityDpi || d.widthPixels == 99 ||
                   !locales.equals(c.getLocales()) || !"en-US".equals(locales.toLanguageTags()))
            return "live fields did not refresh";
        Object[] pressure = new Object[550];
        for (int i=0;i<pressure.length;i++) pressure[i] = new Object();
        if (pressure[0] == pressure[549] || saved.widthPixels != 1080 ||
            snapshot.getLayoutDirection() != 1 || snapshot.densityDpi != 420 ||
            !"fa-Arab-IR,en-US".equals(snapshot.getLocales().toLanguageTags()))
            return "retained snapshot";
        return "ok";
    }
}
`

let image
function open(t,name) {
  const app = runtime(image ??= compileJava(source),name)
  t.after(()=>app.guest.close())
  return app
}

test('live Android resources follow rotation, theme, font scale, fold and tablet while copies stay fixed',sdkTest,t=>{
  const {guest,draw} = open(t,'Observe')
  assert.deepEqual(draw(),['1/411/858/1080/2253/420/0/100'])
  for (const [device,dark,scale] of [
    [phone,true,1], [phone,true,1.25],
    [metrics(byId.get('pixel-7'),false,true),true,1.25],
    [metrics(byId.get('pixel-fold')),false,1],
    [metrics(byId.get('pixel-fold'),true),false,1],
    [metrics(byId.get('pixel-tablet')),true,1.5],
    [phone,false,1],
  ]) {
    assert.equal(guest.configure(device,dark,scale),true)
    const {px,py,width,height,left,right,top,bottom,dpi,exact} = device
    const x = px-Math.round(left*px/width)-Math.round(right*px/width)
    const y = py-(exact?.top ?? Math.round(top*py/height))-(exact?.bottom ?? Math.round(bottom*py/height))
    const w = Math.round(x*160/dpi), h = Math.round(y*160/dpi)
    assert.deepEqual(draw(),[[w>h ? 2 : 1,w,h,x,y,dpi,+dark,scale*100].join('/')])
  }
})

for (const [name,description] of [
  ['Copies','Configuration and DisplayMetrics copies, defaults, equality and field overrides'],
  ['Delta','Configuration diff, masked updateFrom, generateDelta and resource invalidation'],
  ['InputDelta','radio, hardware controls and smallest-width change bits'],
  ['Languages','device locale, immutable lists, assignment, deduplication and layout direction'],
  ['Tags','language tag components and explicit script direction'],
  ['Secondary','a secondary locale changes resources without resetting primary layout direction'],
]) test(description,sdkTest,t=>assert.deepEqual(open(t,name).draw(),['ok']))

test('copies retain locale strings across collection and live resources refresh after guest writes',sdkTest,t=>{
  const {guest,draw} = open(t,'Retained')
  assert.deepEqual(draw(),['ok'])
  for (let i=0;i<12;i++) {
    guest.configure(i%2 ? phone : metrics(byId.get('pixel-tablet')),i%2===0)
    assert.deepEqual(draw(),['ok'])
  }
})
