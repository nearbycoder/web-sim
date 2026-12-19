import assert from 'node:assert/strict'
import test from 'node:test'
import {openDex} from '../runtime/android/dex.mjs'
import {compileJava,phone,runtime,sdkTest} from './dex-helpers.mjs'

// Stock SDK signatures compiled through javac+D8. Each selected Activity
// checks the returned object types and observable state inside the guest.
const source=`
import android.app.Activity;
import android.graphics.Canvas;
import android.graphics.Typeface;
import android.view.View;
import android.os.Bundle;
import android.text.*;
import android.text.style.*;
import android.widget.TextView;
import java.util.Locale;

public abstract class Probe extends Activity {
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        TextView output = new TextView(this);
        output.setText(check());
        setContentView(output);
    }
    abstract String check();
}
class GuestMetric extends MetricAffectingSpan {
    int measures,draws,throwAt;
    boolean failDraw;
    TextPaint saved;
    SpannableString alsoMeasure;
    float nestedWidth;
    public void updateMeasureState(TextPaint paint) {
        saved=paint;
        measures++;
        if (throwAt==measures) throw new IllegalStateException("guest metric");
        if (alsoMeasure!=null) nestedWidth=Layout.getDesiredWidth(alsoMeasure,paint);
        paint.setTextSize(paint.getTextSize()+4);
    }
    public void updateDrawState(TextPaint paint) {
        saved=paint;
        draws++;
        if (failDraw) throw new IllegalStateException("guest draw");
        paint.setTextSize(paint.getTextSize()+4);
        paint.setColor(0xff119944);
    }
}
class GuestColor extends CharacterStyle {
    int draws;
    public void updateDrawState(TextPaint paint) { draws++; paint.setColor(0xff4433ee); }
}
class DrawStyles extends Activity {
    final GuestMetric metric=new GuestMetric();
    final GuestColor color=new GuestColor();
    final TextPaint paint=new TextPaint();
    class Surface extends View {
        final Layout layout;
        Surface() {
            super(DrawStyles.this);
            SpannableString source=new SpannableString("abc");
            source.setSpan(metric,0,3,17);
            source.setSpan(color,1,2,17);
            paint.setTextSize(16);
            layout=StaticLayout.Builder.obtain(source,0,3,paint,180).build();
        }
        protected void onDraw(Canvas canvas) {
            metric.failDraw=true;
            try { layout.draw(canvas); return; }
            catch (IllegalStateException expected) {}
            metric.failDraw=false;
            color.draws=metric.draws=0;
            layout.draw(canvas);
            if (layout.getPaint()==paint && paint.getColor()==0xff000000 && paint.getTextSize()==16 &&
                metric.measures==1 && color.draws==1 && metric.draws==3 && metric.saved!=paint) {
                canvas.drawText("ok",0,60,paint);
            }
        }
    }
    protected void onCreate(Bundle state) { super.onCreate(state); setContentView(new Surface()); }
}
class RetainedStyles extends Probe {
    static SpannableString label;
    static TextPaint base;
    static Layout layout;
    String check() {
        if (label==null) {
            label=new SpannableString("four");
            label.setSpan(new GuestMetric(),0,4,17);
            base=new TextPaint(); base.setTextSize(16);
            layout=StaticLayout.Builder.obtain(label,0,4,base,200).build();
        }
        GuestMetric tag=label.getSpans(0,4,GuestMetric.class)[0];
        if (tag.saved==base || tag.saved.getTextSize()!=20 || layout.getPaint()!=base || layout.getLineWidth(0)!=40) return "retained";
        Object[] pressure=new Object[580];
        for(int i=0;i<pressure.length;i++) pressure[i]=new Object();
        if (pressure[0]==pressure[579] || Layout.getDesiredWidth(label,base)!=40) return "copy";
        return "OK";
    }
}
class UnknownReplacement extends Probe {
    static final class Inline extends ReplacementSpan {
        public int getSize(android.graphics.Paint p,CharSequence value,int start,int end,android.graphics.Paint.FontMetricsInt metrics) {
            return 42;
        }
        public void draw(Canvas c,CharSequence value,int start,int end,float x,int top,int y,int bottom,android.graphics.Paint paint) {}
    }
    String check() {
        SpannableString text=new SpannableString("x");
        text.setSpan(new Inline(),0,1,17);
        Layout.getDesiredWidth(text,new TextPaint());
        return "incorrectly measured as plain text";
    }
}
class Sequence extends Probe {
    String check() {
        SpannableString source = new SpannableString("A🌙B");
        CharSequence chars=source;
        Object value=chars;
        if (!(value instanceof GetChars) || !(value instanceof Spanned) ||
            !(value instanceof Spannable) || value instanceof Editable) return "interfaces";
        if (chars.length()!=4 || chars.charAt(2)!=0xdf19 || !chars.subSequence(1,3).toString().equals("🌙")) return "units";
        char[] dst=new char[] {'-', '-', '-', '-'};
        TextUtils.getChars(chars,1,3,dst,1);
        if (dst[1]!=0xd83c || dst[2]!=0xdf19 || dst[3]!='-') return "array";
        ((GetChars)source).getChars(0,1,dst,0);
        if (dst[0]!='A' || !TextUtils.substring(chars,1,4).equals("🌙B")) return "substring";
        if (!TextUtils.equals(chars,"A🌙B") || TextUtils.isEmpty(chars) ||
            !TextUtils.isEmpty(new SpannableString(""))) return "utils";
        if (SpannableString.valueOf(chars)!=source || SpannedString.valueOf(chars)==null) return "copy";
        if (new TextPaint().measureText(chars,1,3)!=16f) return "paint";
        return "OK";
    }
}
class Ranges extends Probe {
    String check() {
        Spannable text=new SpannableString("abcdef");
        Object first=new Object(),second=new Object(),point=new Object(),absent=new Object();
        int mode=Spanned.SPAN_EXCLUSIVE_EXCLUSIVE;
        text.setSpan(first,0,3,mode);
        text.setSpan(second,3,6,Spanned.SPAN_INCLUSIVE_INCLUSIVE);
        text.setSpan(point,3,3,Spanned.SPAN_MARK_MARK);
        if (text.getSpanStart(first)!=0 || text.getSpanEnd(first)!=3 ||
            text.getSpanFlags(first)!=mode || text.getSpanStart(absent)!=-1 ||
            text.getSpanEnd(absent)!=-1 || text.getSpanFlags(absent)!=0) return "properties";
        Object[] left=text.getSpans(0,3,Object.class),right=text.getSpans(3,6,Object.class);
        if (left.length!=2 || left[0]!=first || left[1]!=point ||
            right.length!=2 || right[0]!=second || right[1]!=point) return "overlap";
        if (text.getSpans(3,3,Object.class).length!=3 || text.getSpans(1,2,Object.class).length!=1) return "point";
        if (text.nextSpanTransition(-1,6,null)!=0 || text.nextSpanTransition(0,6,Object.class)!=3 ||
            text.nextSpanTransition(3,7,Object.class)!=6 || text.nextSpanTransition(6,7,null)!=7) return "transition";
        text.removeSpan(point); text.removeSpan(point);
        text.setSpan(first,1,4,9<<Spanned.SPAN_PRIORITY_SHIFT|mode);
        if (text.getSpans(0,6,Object.class).length!=2 || text.getSpanStart(first)!=1 ||
            text.getSpanEnd(first)!=4 || text.getSpanStart(point)!=-1) return "update";
        return "OK";
    }
}
class Priority extends Probe {
    String check() {
        SpannableString text=new SpannableString("abcdef");
        Object normal=new Object();
        ForegroundColorSpan a=new ForegroundColorSpan(1),b=new ForegroundColorSpan(2);
        RelativeSizeSpan c=new RelativeSizeSpan(1.5f);
        int mode=Spanned.SPAN_EXCLUSIVE_EXCLUSIVE;
        int flag=3<<Spanned.SPAN_PRIORITY_SHIFT|mode;
        text.setSpan(normal,0,6,mode);
        text.setSpan(a,2,5,flag);
        text.setSpan(b,1,5,flag);
        text.setSpan(c,3,4,5<<Spanned.SPAN_PRIORITY_SHIFT|mode);
        CharacterStyle[] styles=text.getSpans(0,6,CharacterStyle.class);
        MetricAffectingSpan[] metrics=text.getSpans(0,6,MetricAffectingSpan.class);
        if (styles.length!=3 || styles[0]!=c || styles[1]!=a || styles[2]!=b ||
            metrics.length!=1 || metrics[0]!=c) return "priority";
        if (text.nextSpanTransition(0,5,MetricAffectingSpan.class)!=3) return "metric transition";
        text.setSpan(a,0,6,mode); text.setSpan(a,0,6,flag);
        if (text.getSpans(0,6,ForegroundColorSpan.class)[0]!=a) return "stable";
        text.removeSpan(a); text.setSpan(a,0,6,flag);
        if (text.getSpans(0,6,ForegroundColorSpan.class)[0]!=b) return "insertion";
        return "OK";
    }
}
class Copies extends Probe {
    static final class TransientMarker implements NoCopySpan {}
    String check() {
        SpannableString text=new SpannableString("012345");
        Object token=new Object(), transientSpan=new NoCopySpan.Concrete();
        text.setSpan(token,1,5,18); text.setSpan(transientSpan,2,3,17);
        TransientMarker temporary=new TransientMarker();
        text.setSpan(temporary,0,4,17);
        SpannedString frozen=new SpannedString(text);
        Spanned slice=(Spanned)frozen.subSequence(2,4);
        SpannableStringBuilder builder=new SpannableStringBuilder(frozen,1,4);
        text.removeSpan(token);
        if (frozen.getSpanStart(token)!=1 || frozen.getSpanEnd(token)!=5 ||
            frozen.getSpanStart(transientSpan)!=2) return "copy";
        if (!slice.toString().equals("23") || slice.getSpanStart(token)!=0 ||
            slice.getSpanEnd(token)!=2 || slice.getSpanFlags(token)!=18) return "clip";
        if (builder.getSpanStart(token)!=0 || builder.getSpanEnd(token)!=3 ||
            builder.getSpanStart(transientSpan)!=-1 || builder.getSpanStart(temporary)!=-1 || !(builder instanceof Editable)) return "builder";
        if (SpannedString.valueOf(frozen)!=frozen || SpannableStringBuilder.valueOf(builder)!=builder) return "identity";
        return "OK";
    }
}
class Errors extends Probe {
    String check() {
        Spannable s=new SpannableString("a\\nb");
        Object mark=new Object();
        try { s.setSpan(mark,-1,1,17); return "minus"; } catch (IndexOutOfBoundsException good) {}
        try { s.setSpan(mark,2,1,17); return "back"; } catch (IndexOutOfBoundsException good) {}
        try { s.subSequence(1,8); return "over"; } catch (IndexOutOfBoundsException good) {}
        try { s.charAt(3); return "read"; } catch (IndexOutOfBoundsException good) {}
        try { s.setSpan(mark,1,3,Spanned.SPAN_PARAGRAPH); return "paragraph"; } catch (RuntimeException good) {}
        try { new SpannableString(null); return "null"; } catch (NullPointerException good) {}
        s.setSpan(mark,0,2,Spanned.SPAN_PARAGRAPH);
        return s.getSpanEnd(mark)==2?"OK":"recovery";
    }
}
class Styles extends Probe {
    String check() {
        TextPaint p=new TextPaint();
        p.density=2f;
        AbsoluteSizeSpan a=new AbsoluteSizeSpan(14,true);
        a.updateMeasureState(p);
        if (p.getTextSize()!=28 || a.getSize()!=14 || !a.getDip()) return "absolute";
        RelativeSizeSpan b=new RelativeSizeSpan(1.5f);
        b.updateDrawState(p);
        ScaleXSpan scale=new ScaleXSpan(0.75f); scale.updateMeasureState(p);
        if (p.getTextSize()!=42 || p.getTextScaleX()!=0.75f || b.getSizeChange()!=1.5f || scale.getScaleX()!=0.75f) return "relative";
        ForegroundColorSpan color=new ForegroundColorSpan(0xff123456);
        new BackgroundColorSpan(0x12345678).updateDrawState(p); color.updateDrawState(p);
        if (p.getColor()!=color.getForegroundColor() || p.bgColor!=0x12345678) return "color";
        new StrikethroughSpan().updateDrawState(p);
        new UnderlineSpan().updateDrawState(p);
        if (!p.isUnderlineText() || !p.isStrikeThruText()) return "lines";
        new SuperscriptSpan().updateMeasureState(p);
        if (p.baselineShift>=0) return "raise";
        new SubscriptSpan().updateDrawState(p);
        if (p.baselineShift!=0) return "lower";
        StyleSpan style=new StyleSpan(Typeface.BOLD,125); style.updateDrawState(p);
        if (style.getStyle()!=Typeface.BOLD || style.getFontWeightAdjustment()!=125 ||
            !p.getTypeface().isBold() || p.getTypeface().getWeight()!=825) return "weight";
        new StyleSpan(Typeface.ITALIC).updateMeasureState(p);
        if (!p.getTypeface().isItalic() || !p.getTypeface().isBold()) return "combined";
        LocaleSpan locale=new LocaleSpan(Locale.US);
        locale.updateMeasureState(p);
        if (p.getTextLocale()!=Locale.US || locale.getLocale()!=Locale.US) return "locale";
        URLSpan link=new URLSpan("local");
        p.linkColor=0x11223344; link.updateDrawState(p);
        if (!link.getURL().equals("local") || p.getColor()!=p.linkColor) return "link";
        LeadingMarginSpan margin=new LeadingMarginSpan.Standard(12,5);
        if (margin.getLeadingMargin(true)!=12 || margin.getLeadingMargin(false)!=5) return "indent";
        return "OK";
    }
}
class Guest extends Probe {
    static final class Highlight extends CharacterStyle {
        public void updateDrawState(TextPaint paint) { paint.setColor(0xffcceeff); }
    }
    static final class Large extends MetricAffectingSpan {
        public void updateMeasureState(TextPaint paint) { paint.setTextSize(25); }
        public void updateDrawState(TextPaint paint) { paint.setUnderlineText(true); }
    }
    String check() {
        SpannableString value=new SpannableString("abc");
        Highlight mark=new Highlight();
        value.setSpan(mark,1,2,17);
        value.setSpan(new Large(),0,3,17);
        TextPaint paint=new TextPaint();
        CharacterStyle[] styles=value.getSpans(0,3,CharacterStyle.class);
        for (CharacterStyle style:styles) style.updateDrawState(paint);
        for (MetricAffectingSpan size:value.getSpans(0,3,MetricAffectingSpan.class)) size.updateMeasureState(paint);
        if (styles.length!=2 || value.getSpans(0,3,Highlight.class)[0]!=mark ||
            paint.getColor()!=0xffcceeff || paint.getTextSize()!=25 || !paint.isUnderlineText()) return "guest";
        return "OK";
    }
}
class Builder extends Probe {
    String check() {
        SpannableStringBuilder b=new SpannableStringBuilder();
        if (b.append('a').append("01234",1,3).insert(1,"xy").delete(0,1)!=b || !b.toString().equals("xy12")) return "chain";
        Editable e=b;
        e.replace(1,3,"z").append('!').insert(0,"=>",1,2);
        if (!e.toString().equals(">xz2!")) return "editable";
        b.replace(2,4,"🌙moon",0,2);
        if (!TextUtils.equals(b,">x🌙!")) return "replace";
        b.insert(1,b,2,4);
        if (!TextUtils.equals(b,">🌙x🌙!")) return "self-insert";
        try { b.delete(0,12); return "invalid"; } catch (IndexOutOfBoundsException expected) {}
        if (!b.toString().equals(">🌙x🌙!")) return "rollback";
        b.clear();
        return b.length()==0?"OK":"clear";
    }
}
class Endpoints extends Probe {
    String check() {
        int[] modes={17,18,33,34};
        for (int mode:modes) {
            Object key=new Object();
            SpannableStringBuilder b=new SpannableStringBuilder("abcd");
            b.setSpan(key,1,3,mode);
            b.insert(3,"R"); b.insert(1,"L");
            if (b.getSpanStart(key)!=(mode<32?1:2) || b.getSpanEnd(key)!=((mode&1)==1?4:5)) return "gravity"+mode;
            b.delete(1,5);
            if (b.getSpanStart(key)!=(mode==33?-1:1) || b.getSpanEnd(key)!=(mode==33?-1:1)) return "deletion"+mode;
        }
        SpannableStringBuilder b=new SpannableStringBuilder("abcd");
        Object mark=new Object(),inside=new Object();
        b.setSpan(mark,1,3,Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        b.setSpan(inside,1,2,Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        b.replace(1,3,"new");
        if (b.getSpanStart(mark)!=1 || b.getSpanEnd(mark)!=4 || b.getSpanStart(inside)!=-1) return "preserve";
        b.setSpan(inside,3,3,Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        if (b.getSpanStart(inside)!=-1) return "empty exclusive";
        b.clearSpans();
        return b.getSpanStart(mark)==-1 && b.toString().equals("anewd")?"OK":"clearSpans";
    }
}
class InsertSpans extends Probe {
    String check() {
        SpannableString src=new SpannableString("abcde");
        Object a=new Object(),b=new Object();
        src.setSpan(a,2,5,Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        SpannableStringBuilder builder=new SpannableStringBuilder("-");
        builder.append(src,1,4).append("tail",b,Spanned.SPAN_INCLUSIVE_EXCLUSIVE);
        if (!builder.toString().equals("-bcdtail") || builder.getSpanStart(a)!=2 || builder.getSpanEnd(a)!=4 ||
            builder.getSpanStart(b)!=4 || builder.getSpanEnd(b)!=8) return "append";
        builder.insert(0,src);
        if (builder.getSpanStart(a)!=7 || builder.getSpanEnd(a)!=9 || builder.getSpans(0,13,Object.class).length!=2) return "identity";
        builder.delete(7,9);
        if (builder.getSpanStart(a)!=-1 || src.getSpanStart(a)!=2) return "delete";
        builder.clear();
        if (builder.getSpanStart(b)!=0 || builder.getSpanEnd(b)!=0) return "retained";
        builder.append("ZZ");
        return builder.getSpanEnd(b)==0?"OK":"boundary";
    }
}
class Concatenation extends Probe {
    String check() {
        SpannableStringBuilder a=new SpannableStringBuilder("fo");
        Object tag=new Object(); a.setSpan(tag,0,2,18);
        if (TextUtils.concat(a)!=a || !TextUtils.isEmpty(TextUtils.concat())) return "identity";
        CharSequence plain=TextUtils.concat("one","two");
        if (!(plain instanceof String) || !plain.toString().equals("onetwo")) return "plain";
        CharSequence mixed=TextUtils.concat("🌙",a,"-tail");
        if (!(mixed instanceof SpannedString)) return "type";
        Spanned output=(Spanned)mixed;
        a.clearSpans();
        return output.toString().equals("🌙fo-tail") && output.getSpanStart(tag)==2 && output.getSpanEnd(tag)==4?"OK":"offset";
    }
}
class Measured extends Probe {
    String check() {
        TextPaint p=new TextPaint(); p.setTextSize(16);
        GuestMetric metric=new GuestMetric();
        GuestColor color=new GuestColor();
        SpannableString text=new SpannableString("abcdef");
        text.setSpan(metric,1,5,17);
        text.setSpan(color,2,3,17);
        if (Layout.getDesiredWidth(text,p)!=56 || metric.measures!=1 || color.draws!=0) return "width";
        if (p==metric.saved || p.getTextSize()!=16 || metric.saved.getTextSize()!=20 || metric.draws!=0) return "isolation";
        if (Layout.getDesiredWidth(text,3,6,p)!=28 || metric.measures!=2) return "partial";
        if (Layout.getDesiredWidth(text,0,1,p)!=8 || metric.measures!=2) return "outside";
        try { Layout.getDesiredWidth(text,0,9,p); return "range"; } catch (IndexOutOfBoundsException expected) {}
        return metric.measures==2?"OK":"invalid";
    }
}
class MixedStyles extends Probe {
    String check() {
        TextPaint p=new TextPaint(); p.setTextSize(8);
        GuestMetric metric=new GuestMetric();
        SpannableString text=new SpannableString("abcd");
        text.setSpan(metric,0,4,17);
        text.setSpan(new RelativeSizeSpan(2),1,3,17|(1<<16));
        text.setSpan(new RelativeSizeSpan(3),2,3,17);
        // Widths at sizes 12, 20, 60, 12. Priority controls both callbacks
        // and native style changes on either side of the guest callback.
        float width=Layout.getDesiredWidth(text,p);
        if (width!=52 || metric.measures!=4 || metric.saved.getTextSize()!=12) return "priority";
        return p.getTextSize()==8?"OK":"input";
    }
}
class NestedStyles extends Probe {
    String check() {
        TextPaint p=new TextPaint(); p.setTextSize(16);
        GuestMetric first=new GuestMetric(),second=new GuestMetric();
        SpannableString outer=new SpannableString("first"),inner=new SpannableString("two");
        outer.setSpan(first,0,5,17); inner.setSpan(second,0,3,17);
        first.alsoMeasure=inner;
        float width=Layout.getDesiredWidth(outer,p);
        if (width!=50 || first.nestedWidth!=30 || first.measures!=1 || second.measures!=1) return "nested";
        return first.saved!=second.saved && first.saved!=p && p.getTextSize()==16?"OK":"paint";
    }
}
class FailedStyles extends Probe {
    String check() {
        TextPaint p=new TextPaint(); p.setTextSize(16);
        GuestMetric metric=new GuestMetric();
        SpannableString text=new SpannableString("abcd");
        text.setSpan(metric,0,4,17);
        text.setSpan(new RelativeSizeSpan(2),1,3,17);
        metric.throwAt=2;
        try { Layout.getDesiredWidth(text,p); return "exception"; } catch (IllegalStateException expected) {}
        if (metric.measures!=2 || p.getTextSize()!=16) return "partial";
        metric.throwAt=0;
        if (Layout.getDesiredWidth(text,p)!=60 || metric.measures!=5) return "recovery";
        text.removeSpan(metric);
        return Layout.getDesiredWidth(text,p)==48?"OK":"stale";
    }
}
@SuppressWarnings("deprecation")
class RangeInvoke extends Probe {
    String check() {
        TextPaint p=new TextPaint(); p.setTextSize(16);
        GuestMetric metric=new GuestMetric();
        SpannableString text=new SpannableString("abc");
        text.setSpan(metric,0,3,17);
        Layout layout=new StaticLayout(text,1,3,p,200,Layout.Alignment.ALIGN_NORMAL,1,0,false);
        if (layout.getPaint()!=p || layout.getLineStart(0)!=1 || layout.getLineEnd(0)!=3 ||
            layout.getLineWidth(0)!=20 || metric.measures!=1) return "invoke-range";
        Layout built=StaticLayout.Builder.obtain(text,0,3,p,200).build();
        if (built.getLineWidth(0)!=30 || metric.measures!=2) return "builder";
        BoringLayout.Metrics info=BoringLayout.isBoring(text,p);
        if (info==null || info.width!=30 || metric.measures!=3) return "boring";
        BoringLayout row=new BoringLayout(text,p,200,Layout.Alignment.ALIGN_NORMAL,1,0,info,false);
        return row.getLineCount()==1 && row.getPaint()==p && row.getLineWidth(0)==30?"OK":"constructor";
    }
}
class BoringEligibility extends Probe {
    String check() {
        TextPaint p=new TextPaint();
        GuestMetric metric=new GuestMetric();
        SpannableString complex=new SpannableString("one\\ntwo");
        complex.setSpan(metric,0,complex.length(),17);
        if (BoringLayout.isBoring(complex,p)!=null || metric.measures!=0) return "multiline";
        SpannableString paragraph=new SpannableString("one");
        paragraph.setSpan(new LeadingMarginSpan.Standard(15),0,3,Spanned.SPAN_PARAGRAPH);
        paragraph.setSpan(metric,0,3,17);
        if (BoringLayout.isBoring(paragraph,p)!=null || metric.measures!=0) return "paragraph";
        return "OK";
    }
}
class Annotations extends Probe {
    String check() {
        SpannableString text=new SpannableString("Label");
        Annotation a=new Annotation("role","reader");
        text.setSpan(a,1,4,Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        Annotation[] annotations=text.getSpans(2,3,Annotation.class);
        if (annotations.length!=1 || annotations[0]!=a || !"role".equals(a.getKey()) || !"reader".equals(a.getValue())) return "annotation";
        return text.getSpans(1,4,CharacterStyle.class).length==0?"OK":"kind";
    }
}
class Joined extends Probe {
    String check() {
        java.util.List<CharSequence> words=new java.util.ArrayList<>();
        words.add(new SpannableString("hi")); words.add(null); words.add(new SpannedString("🌙"));
        CharSequence divider=new SpannableString(" / ");
        if (!TextUtils.join(divider,words).equals("hi / null / 🌙")) return "list";
        Object[] parts={"one",2,new SpannableStringBuilder("three")};
        if (!TextUtils.join("-",parts).equals("one-2-three")) return "array";
        return TextUtils.join(",",new Object[0]).isEmpty()?"OK":"empty";
    }
}
`

let dex
for (const name of [
  'Sequence','Ranges','Priority','Copies','Errors','Styles','Guest','Builder','Endpoints','InsertSpans',
  'Concatenation','Measured','MixedStyles','NestedStyles','FailedStyles','RangeInvoke',
  'BoringEligibility','Annotations','Joined',
]) {
  test('DEX Android styled text '+name,sdkTest,t=>{
    dex??=compileJava(source)
    const {guest,draw}=runtime(dex,name)
    t.after(()=>guest.destroy())
    assert.deepEqual(draw(),['OK'])
  })
}

test('styled text, guest tags and cached run paints survive collection and activity recreation',sdkTest,t=>{
  dex??=compileJava(source)
  const {guest,draw}=runtime(dex,'RetainedStyles')
  t.after(()=>guest.destroy())
  assert.deepEqual(draw(),['OK'])
  for(let i=0;i<10;i++) {
    assert.equal(guest.configure(phone,i%2===0),true)
    assert.deepEqual(draw(),['OK'])
  }
})

test('Layout.draw executes custom character styles and recovers from a failed draw before emitting text',sdkTest,t=>{
  dex??=compileJava(source)
  const lines=[]
  const guest=openDex(dex,{android:{activity:'DrawStyles',target:35},bundle:'example.spans',title:'Draw'},{
    box(){},label(){},control(){},measure:(text,size)=>text.length*size/2,
    operation(code,words,floats,text) {
      if(code===12)lines.push([text,words[8],floats[14]])
    },
  })
  t.after(()=>guest.destroy())
  guest.configure(phone,false)
  for(let i=0;i<3;i++) {
    lines.length=0
    guest.render()
    assert.deepEqual(lines,[['a',0xff119944,20],['b',0xff4433ee,20],['c',0xff119944,20],['ok',0xff000000,16]])
  }
})

test('custom replacements without getSize integration report unsupported metrics explicitly',sdkTest,()=>{
  dex??=compileJava(source)
  assert.throws(()=>runtime(dex,'UnknownReplacement'),/ReplacementSpan.*getSize.*draw/)
})
