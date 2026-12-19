import assert from 'node:assert/strict'
import test from 'node:test'
import { openDex } from '../runtime/android/dex.mjs'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

// The fixture uses public SDK calls, built once by javac/D8. The standard
// test canvas measures each UTF-16 unit at half the selected text size.
const source = `
import android.app.Activity;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.os.Bundle;
import android.os.LocaleList;
import android.text.TextPaint;
import android.widget.TextView;
import java.util.Locale;

public abstract class Probe extends Activity {
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        TextView text = new TextView(this);
        text.setText(probe());
        setContentView(text);
    }
    abstract String probe();
}
class Colors extends Probe {
    String probe() {
        Paint a = new Paint();
        if (a.getColor() != 0xff000000 || a.getAlpha() != 255 ||
            a.getStrokeWidth() != 0 || a.getStrokeMiter() != 4 || a.getTextScaleX() != 1 ||
            a.getStyle() != Paint.Style.FILL || a.getTextAlign() != Paint.Align.LEFT ||
            a.getStrokeCap() != Paint.Cap.BUTT || a.getStrokeJoin() != Paint.Join.MITER) return "defaults";
        a.setARGB(96,132,15,244);
        if (a.getColor() != 0x60840ff4 || a.getAlpha() != 96) return "ARGB";
        a.setAlpha(155);
        if (a.getColorLong() != 0x9b840ff400000000L) return "long";
        a.setColor(0x880099cc00000000L);
        if (a.getColor() != 0x880099cc || a.getAlpha() != 136) return "sRGB";
        a.setColor(0xfefdfcfa);
        a.setStrokeWidth(2.5f); a.setStrokeMiter(3.75f); a.setStrokeWidth(-1);
        a.setStyle(Paint.Style.FILL_AND_STROKE); a.setStrokeCap(Paint.Cap.ROUND);
        a.setStrokeJoin(Paint.Join.BEVEL); a.setTextAlign(Paint.Align.RIGHT);
        Paint b = new Paint(a);
        a.reset();
        if (b.getStyle() != Paint.Style.FILL_AND_STROKE || b.getStrokeCap() != Paint.Cap.ROUND ||
            b.getStrokeJoin() != Paint.Join.BEVEL || b.getTextAlign() != Paint.Align.RIGHT ||
            b.getStrokeWidth() != 2.5f || b.getStrokeMiter() != 3.75f || b.getColor() != 0xfefdfcfa ||
            a.getColor() != 0xff000000 || a.getStrokeWidth() != 0) return "copy";
        a.set(b);
        b.setStyle(Paint.Style.STROKE);
        if (a.getStyle() != Paint.Style.valueOf("FILL_AND_STROKE") ||
            Paint.Style.values()[1] != b.getStyle() || b.getStyle().ordinal() != 1) return "enums";
        return "ok";
    }
}
class Flags extends Probe {
    String probe() {
        Paint a = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.UNDERLINE_TEXT_FLAG);
        if (!a.isAntiAlias() || !a.isUnderlineText() || a.isFakeBoldText()) return "flags constructor";
        a.setFlags(0);
        a.setFilterBitmap(true); a.setDither(true); a.setLinearText(true); a.setUnderlineText(true);
        a.setAntiAlias(true); a.setSubpixelText(true); a.setStrikeThruText(true); a.setFakeBoldText(true);
        if (a.getFlags() != 255 || !a.isLinearText() || !a.isSubpixelText() || !a.isStrikeThruText() ||
            !a.isFakeBoldText() || !a.isDither() || !a.isFilterBitmap()) return "enable";
        a.setAntiAlias(false); a.setFakeBoldText(false); a.setDither(false);
        a.setHinting(Paint.HINTING_OFF);
        if (a.isAntiAlias() || a.getFlags() != 218 || a.getHinting() != Paint.HINTING_OFF) return "disable";
        a.setShadowLayer(3.5f,-1,4,0xaabbccdd);
        if (a.getShadowLayerColor() != 0xaabbccdd || a.getShadowLayerDx() != -1 ||
            a.getShadowLayerDy() != 4 || a.getShadowLayerRadius() != 3.5f) return "shadow";
        a.setShadowLayer(1,2,3,0x6601020300000000L);
        if (a.getShadowLayerColorLong() != 0x6601020300000000L) return "color long";
        a.clearShadowLayer();
        if (a.getShadowLayerRadius() != 0 || a.getShadowLayerColor() != 0) return "clear";
        if (a.setShader(null) != null || a.getShader() != null || a.setColorFilter(null) != null ||
            a.setFontVariationSettings("'wght' 977")) return "unsupported effects";
        return "ok";
    }
}
class Details extends Probe {
    String probe() {
        TextPaint a = new TextPaint();
        if (a.density != 1 || a.drawableState != null || a.baselineShift != 0) return "defaults";
        a.setTextSize(23.5f); a.setColor(0xa000ff88);
        a.density = 3.5f; a.bgColor = 0xffaaffcc; a.linkColor = 0xffaaaa22;
        a.drawableState = new int[]{3,4}; a.baselineShift = -3;
        a.underlineColor = 0xff990000; a.underlineThickness = 4.5f;
        TextPaint b = new TextPaint(a);
        if (b.density != 1 || b.baselineShift != 0 || b.getTextSize() != 23.5f) return "base copy";
        b.set(a);
        if (b.density != 3.5f || b.bgColor != 0xffaaffcc || b.linkColor != 0xffaaaa22 ||
            b.drawableState != a.drawableState || b.drawableState[0] != 3 || b.baselineShift != -3 ||
            b.underlineColor != 0xff990000 || b.underlineThickness != 4.5f ||
            b.getUnderlineThickness() != 4.5f) return "text copy";
        b.set(new Paint(0));
        if (b.getColor() != 0xff000000 || b.baselineShift != -3 || b.density != 3.5f) return "base set";
        b.reset();
        if (b.linkColor != 0xffaaaa22 || b.getUnderlineThickness() != 4.5f) return "base reset";
        return "ok";
    }
}
class Typography extends Probe {
    String probe() {
        TextPaint a = new TextPaint(0);
        if (a.getTypeface() != null || a.setTypeface(Typeface.DEFAULT_BOLD) != Typeface.DEFAULT_BOLD ||
            a.getTypeface() != Typeface.DEFAULT_BOLD || !a.getTextLocale().equals(Locale.US)) return "face";
        a.setTextSize(15); a.setTextScaleX(1.25f); a.setTextSkewX(-0.1f);
        a.setLetterSpacing(0.125f); a.setWordSpacing(2.5f);
        a.setElegantTextHeight(true);
        a.setStartHyphenEdit(Paint.START_HYPHEN_EDIT_INSERT_HYPHEN);
        a.setEndHyphenEdit(Paint.END_HYPHEN_EDIT_REPLACE_WITH_HYPHEN);
        a.setTextLocales(LocaleList.forLanguageTags("he-IL,en-US"));
        Paint b = new Paint(a);
        if (b.getTextScaleX() != 1.25f || b.getTextSize() != 15 || b.getTextSkewX() != -0.1f ||
            b.getLetterSpacing() != 0.125f || b.getWordSpacing() != 2.5f || !b.isElegantTextHeight() ||
            b.getStartHyphenEdit() != 1 || b.getEndHyphenEdit() != 1 ||
            !b.getTextLocale().toLanguageTag().equals("he-IL") ||
            !b.getTextLocales().toLanguageTags().equals("he-IL,en-US")) return "values";
        b.setColor(0xff660099);
        if (!a.equalsForTextMeasurement(b)) return "color";
        b.setTextLocale(Locale.ENGLISH);
        if (a.equalsForTextMeasurement(b) || !b.getTextLocales().toLanguageTags().equals("en"))
            return "locale";
        if (b.setTypeface(null) != null || b.getTypeface() != null) return "clear";
        return "ok";
    }
}
class Widths extends Probe {
    String probe() {
        Paint p = new Paint();
        p.setTextSize(20);
        char[] chars = {'e','x','a','m','p','l','e'};
        CharSequence sequence = "example";
        CharSequence dynamic = new StringBuilder("example");
        if (p.measureText("") != 0 || p.measureText("example") != 70 ||
            p.measureText("example",2,5) != 30 || p.measureText(sequence,1,5) != 40 ||
            p.measureText(dynamic,1,3) != 20 || p.measureText(chars,2,4) != 40) return "measure";
        float[] w = new float[]{-1,-1,-1,-1};
        if (p.getTextWidths("abc",w) != 3 || w[0] != 10 || w[2] != 10 || w[3] != -1 ||
            p.getTextWidths(sequence,2,4,w) != 2 || p.getTextWidths(chars,1,4,w) != 4 || w[3] != 10)
            return "widths";
        if (p.getTextWidths("A😀B",0,4,w) != 4 || w[0] != 10 || w[1] != 20 || w[2] != 0 || w[3] != 10)
            return "surrogate";
        p.setTextScaleX(1.5f);
        if (p.measureText("abc") != 45) return "scale";
        p.setTextScaleX(1); p.setWordSpacing(4);
        if (p.measureText("a b") != 34 || p.measureText("ab") != 20) return "word spacing";
        p.setLetterSpacing(0.1f);
        if (p.measureText("ab") <= 20) return "letter spacing";
        p.reset(); p.setTextSize(15.5f);
        if (p.measureText("ab") != 16 || p.getTextWidths("ab",w) != 2 ||
            w[0] != 7.75f || w[1] != 7.75f || p.breakText("ab",true,15.5f,w) != 2 ||
            w[0] != 15.5f) return "fractional advances";
        return "ok";
    }
}
class Breaks extends Probe {
    String probe() {
        Paint p = new Paint(); p.setTextSize(20);
        float[] w = new float[1];
        if (p.breakText("abc",true,20,w) != 2 || w[0] != 20 ||
            p.breakText("abc",false,9,w) != 0 || w[0] != 0 ||
            p.breakText("abc",0,3,false,31,null) != 3) return "break";
        if (p.breakText("a😀b",true,20,w) != 1 || w[0] != 10 ||
            p.breakText("a😀b",false,30,w) != 3 || w[0] != 30) return "split";
        char[] chars = {'z','a',' ','b'};
        p.setWordSpacing(5);
        if (p.breakText(chars,1,-3,25,w) != 2 || w[0] != 25 ||
            p.breakText(chars,1,3,24,w) != 1 || w[0] != 10) return "char count";
        Rect rect = new Rect();
        p.getTextBounds("abc",0,3,rect);
        if (rect.width() != 30 || rect.top >= 0 || rect.bottom <= 0) return "bounds";
        p.getTextBounds(chars,0,0,rect);
        if (!rect.isEmpty()) return "empty bounds";
        return "ok";
    }
}
class FontValues extends Probe {
    String probe() {
        Paint p = new Paint(); p.setTextSize(20);
        Paint.FontMetrics f = p.getFontMetrics();
        if (f.top > f.ascent || f.ascent >= 0 || f.bottom < f.descent || f.descent <= 0 ||
            f.ascent != p.ascent() || f.descent != p.descent() ||
            p.getFontMetrics(null) != f.descent - f.ascent + f.leading ||
            p.getFontSpacing() != p.getFontMetrics(f)) return "float";
        Paint.FontMetricsInt i = p.getFontMetricsInt(), j = new Paint.FontMetricsInt();
        p.getFontMetricsIntForLocale(j);
        if (p.getFontMetricsInt(null) != i.descent - i.ascent + i.leading ||
            !j.equals(i) || i.hashCode() != j.hashCode()) return "int";
        j.top = -28; j.ascent = -24; j.descent = 6; j.bottom = 10; j.leading = 4;
        i.set(j);
        if (i.top != -28 || i.ascent != -24 || i.descent != 6 || i.bottom != 10 || i.leading != 4)
            return "fields";
        Paint.FontMetrics f2 = new Paint.FontMetrics();
        p.getFontMetricsForLocale(f2);
        if (!f.equals(f2) || f.hashCode() != f2.hashCode()) return "float copy";
        f2.ascent = -22.0f; f2.descent = 7.0f;
        j.set(f2);
        if (j.ascent != -22 || j.descent != 7 || f.equals(f2)) return "converted";
        p.setTextSize(40);
        if (p.ascent() >= f.ascent || p.descent() <= f.descent) return "size";
        return "ok";
    }
}
class Errors extends Probe {
    String probe() {
        Paint p = new Paint();
        int count = 0;
        try { p.setStyle(null); } catch (NullPointerException e) { count++; }
        try { p.set(null); } catch (NullPointerException e) { count++; }
        try { p.measureText((String)null); } catch (IllegalArgumentException e) { count++; }
        try { p.measureText("abc",2,1); } catch (IndexOutOfBoundsException e) { count++; }
        try { p.getTextWidths("abc",new float[2]); } catch (IndexOutOfBoundsException e) { count++; }
        try { p.setTextLocales(LocaleList.getEmptyLocaleList()); } catch (IllegalArgumentException e) { count++; }
        try { p.setTextLocale(null); } catch (IllegalArgumentException e) { count++; }
        if (count != 7) return "caught " + count;
        return "ok";
    }
}
class Host extends Probe {
    String probe() {
        Paint p = new Paint(); p.setTextSize(20);
        Paint.FontMetricsInt i = p.getFontMetricsInt();
        if (i.top != -23 || i.ascent != -17 || i.descent != 5 || i.bottom != 7 || i.leading != 2 ||
            p.getFontSpacing() != 23.5f || p.getFontMetricsInt(i) != 24) return "host";
        p.setTypeface(Typeface.DEFAULT_BOLD);
        if (p.ascent() != -18.25f || p.measureText("ab") != 26) return "bold";
        p.setTextSize(40);
        if (p.ascent() != -36.5f) return "invalidated";
        return "ok";
    }
}
class Retained extends Probe {
    static TextPaint captured;
    String probe() {
        if (captured == null) {
            TextPaint original = new TextPaint();
            original.setTypeface(Typeface.DEFAULT_BOLD);
            original.setTextLocales(LocaleList.forLanguageTags("en-US,es-MX"));
            original.setTextAlign(Paint.Align.CENTER);
            original.drawableState = new int[]{12,34};
            captured = new TextPaint();
            captured.set(original);
            original.setTextLocale(Locale.ENGLISH);
            original.drawableState = null;
        }
        Object[] pressure = new Object[550];
        for (int i=0;i<pressure.length;i++) pressure[i] = new Object();
        if (pressure[0] == pressure[549] || captured.getTypeface() != Typeface.DEFAULT_BOLD ||
            captured.getTextAlign() != Paint.Align.CENTER || captured.drawableState[1] != 34 ||
            !captured.getTextLocales().toLanguageTags().equals("en-US,es-MX")) return "lost reference";
        return "ok";
    }
}
class Unsupported extends Probe {
    String probe() {
        new Paint().setColor(0x1100000000000001L);
        return "unsupported color was accepted";
    }
}
`

let image
function dex() { return image ??= compileJava(source) }

for (const [name,description] of [
  ['Colors','ARGB and sRGB long colors, SDK enum identity, stroke settings, copying and reset'],
  ['Flags','independent flag bits, hinting, shadow state and clearing absent filters'],
  ['Details','TextPaint preserves its own fields across inherited Paint operations'],
  ['Typography','TextPaint typefaces, text locales, spacing, typography and measurement equality'],
  ['Widths','String, CharSequence and char[] widths respect UTF-16 ranges, scaling and spacing'],
  ['Breaks','breakText in both directions, surrogate pairs, measured widths and Rect bounds'],
  ['FontValues','FontMetrics and FontMetricsInt support values, mutable fields, copies and scaling'],
  ['Errors','invalid Paint inputs raise catchable Java exceptions'],
]) test(description,sdkTest,t=>{
  const {draw,guest} = runtime(dex(),name)
  t.after(()=>guest.close())
  assert.deepEqual(draw(),['ok'])
})

test('Paint consumes host font metrics and invalidates its cache on size or weight changes',sdkTest,t=>{
  const calls = [], labels = []
  const guest = openDex(dex(),{android:{activity:'Host',target:35},bundle:'example.paint',title:'Host'},{
    fontMetric(size,bold,slot) {
      calls.push([size,bold,slot])
      return [-22.25,bold ? -18.25 : -16.75,4.75,6.5,2][slot]*size/20
    },
    measure:(value,size,bold)=>value.length*size*(bold ? .65 : .5),
    label:value=>labels.push(value),box(){},control(){},
  })
  t.after(()=>guest.close())
  guest.configure(phone,false)
  guest.render()
  assert.deepEqual(labels,['ok'])
  assert.deepEqual(calls,[[20,false],[20,true],[40,true]].flatMap(([size,bold])=>
    [0,1,2,3,4].map(slot=>[size,bold,slot])))
})

test('a non-sRGB packed Paint color reports unsupported conversion',sdkTest,()=>{
  assert.throws(()=>runtime(dex(),'Unsupported'),/Paint.*setColor/)
})

test('retained TextPaint copies keep typeface, locale list and drawable state through collection',sdkTest,t=>{
  const {guest,draw} = runtime(dex(),'Retained')
  t.after(()=>guest.close())
  assert.deepEqual(draw(),['ok'])
  for (let i=0;i<10;i++) {
    assert.equal(guest.configure(phone,i%2===0),true)
    assert.deepEqual(draw(),['ok'])
  }
})
