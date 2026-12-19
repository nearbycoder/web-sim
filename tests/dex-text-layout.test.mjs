import assert from 'node:assert/strict'
import test from 'node:test'
import {compileJava,phone,runtime,sdkTest} from './dex-helpers.mjs'
import {openDex} from '../runtime/android/dex.mjs'

// The SDK calls see a deterministic half-em advance per UTF-16 unit and
// em-box fallback metrics. Canvas tests below supply their own measurements.
const source = String.raw`
import android.app.Activity;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.text.LineBreakConfig;
import android.os.Bundle;
import android.text.*;
import android.text.style.*;
import android.view.View;
import android.widget.TextView;
import static android.text.Layout.Alignment.*;
import static android.text.TextDirectionHeuristics.*;

@SuppressWarnings("deprecation")
public abstract class Probe extends Activity {
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        TextView t = new TextView(this);
        TextPaint paint = new TextPaint();
        paint.setTextSize(20);
        t.setText(run(paint));
        setContentView(t);
    }
    abstract String run(TextPaint p);
}
class Direction extends Probe {
    String run(TextPaint p) {
        if (LTR.isRtl("שלום",0,4) || !RTL.isRtl("A",0,1) || LTR!=LTR || LTR==RTL ||
            !FIRSTSTRONG_RTL.isRtl("123",0,3) || FIRSTSTRONG_LTR.isRtl("123",0,3) ||
            FIRSTSTRONG_RTL.isRtl("  Aאב",0,5) || !ANYRTL_LTR.isRtl("Aאב",0,3) ||
            !FIRSTSTRONG_LTR.isRtl(new char[]{'A',' ','ع'},1,2) ||
            FIRSTSTRONG_LTR.isRtl("\u2067אב\u2069a",0,5)) return "direction";
        try { LTR.isRtl("a",1,2); return "range"; } catch (IllegalArgumentException expected) {}
        if (Layout.Alignment.values()[2]!=ALIGN_CENTER || Layout.Alignment.valueOf("ALIGN_NORMAL")!=ALIGN_NORMAL)
            return "alignment";
        LineBreakConfig.Builder b = new LineBreakConfig.Builder().setLineBreakStyle(LineBreakConfig.LINE_BREAK_STYLE_STRICT);
        LineBreakConfig c = b.build();
        LineBreakConfig d = new LineBreakConfig.Builder().setHyphenation(0).setLineBreakWordStyle(1).build();
        LineBreakConfig e = b.merge(d).build();
        if (c.getLineBreakStyle()!=3 || c.getHyphenation()!=-1 || c.getLineBreakWordStyle()!=-1 ||
            e.getLineBreakStyle()!=3 || e.getHyphenation()!=0 || e.getLineBreakWordStyle()!=1 ||
            !c.merge(d).equals(e) || e.equals(c) || e.hashCode()!=c.merge(d).hashCode()) return "config";
        return "ok";
    }
}
class Measure extends Probe {
    String run(TextPaint p) {
        if (Layout.getDesiredWidth("",p)!=0 || Layout.getDesiredWidth("abc\nxy",p)!=30 ||
            Layout.getDesiredWidth("-ab\tcd-",1,6,p)!=60 || Layout.getDesiredWidth("abcdef",2,5,p)!=30)
            return "desired";
        BoringLayout.Metrics out=new BoringLayout.Metrics();
        if (BoringLayout.isBoring("ab",p,FIRSTSTRONG_LTR,true,out)!=out || out.width!=20 ||
            out.ascent!=-16 || out.descent!=4 || out.top!=-20 || out.bottom!=5 || out.leading!=0)
            return "metrics";
        Paint.FontMetricsInt fm=out;
        if (BoringLayout.isBoring("abcd",p,out)!=out || out.width!=40 || fm.ascent!=-16) return "reuse";
        if (BoringLayout.isBoring("a\tb",p)!=null || BoringLayout.isBoring("a\nb",p)!=null ||
            BoringLayout.isBoring("אב",p)!=null || BoringLayout.isBoring("abc",p,RTL,false,null)!=null ||
            BoringLayout.isBoring("😀",p)!=null || out.width!=40) return "complex";
        SpannableString s = new SpannableString("abcd");
        s.setSpan(new RelativeSizeSpan(2f),1,3,Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        BoringLayout.Metrics rich = BoringLayout.isBoring(s,p);
        if (Layout.getDesiredWidth(s,p)!=60 || rich.width!=60 || rich.ascent!=-32 ||
            rich.descent!=8 || p.getTextSize()!=20) return "styled";
        return "ok";
    }
}
@SuppressWarnings("deprecation")
class Simple extends Probe {
    String run(TextPaint p) {
        BoringLayout.Metrics fm=BoringLayout.isBoring("abc",p);
        BoringLayout line = new BoringLayout("abc",p,80,ALIGN_NORMAL,1,0,fm,true,null,80,true);
        if (line.getLineCount()!=1 || line.getWidth()!=80 || line.getHeight()!=25 || line.getText()!="abc" ||
            line.getPaint()!=p || line.getLineBaseline(0)!=20 || line.getLineAscent(0)!=-20 ||
            line.getLineDescent(0)!=5 || line.getTopPadding()!=-4 || line.getBottomPadding()!=1 ||
            line.getLineRight(0)!=30 || line.getLineWidth(0)!=30 || line.getLineLeft(0)!=0 ||
            !line.isFallbackLineSpacingEnabled()) return "simple";
        Layout small = StaticLayout.Builder.obtain("aa bb",0,5,p,25).setIncludePad(false).build();
        if (small.getLineCount()!=2 || small.getLineEnd(0)!=3 || small.getLineVisibleEnd(0)!=2 ||
            small.getLineStart(1)!=3 || small.getLineWidth(0)!=30 || small.getLineMax(0)!=20 ||
            small.getLineTop(1)!=20 || small.getLineTop(2)!=40 || small.getLineBaseline(1)!=36 ||
            small.getLineBottom(1)!=40 || small.getLineStart(2)!=5 || small.getHeight()!=40) return "two lines";
        return "ok";
    }
}
@SuppressWarnings("deprecation")
class Reuse extends Probe {
    String run(TextPaint p) {
        BoringLayout.Metrics m=BoringLayout.isBoring("left",p);
        BoringLayout l=BoringLayout.make("left",p,100,ALIGN_NORMAL,1,0,m,false);
        if (l.getLineStart(0)!=0 || l.getLineEnd(0)!=4 || l.getLineTop(1)!=20 || l.getLineMax(0)!=40 ||
            l.getTopPadding()!=0 || l.getBottomPadding()!=0 || l.getLineDescent(0)!=4 ||
            l.getTextDirectionHeuristic()!=LTR) return "make";
        BoringLayout.isBoring("xyz",p,m);
        if (l.replaceOrMake("xyz",p,80,ALIGN_OPPOSITE,m,true,null,80,true)!=l ||
            l.getLineLeft(0)!=50 || l.getLineRight(0)!=80 || l.getLineEnd(0)!=3 ||
            l.getPrimaryHorizontal(1)!=60 || l.getOffsetForHorizontal(0,68)!=2 ||
            !l.isFallbackLineSpacingEnabled()) return "replace";
        l.increaseWidthTo(100);
        if (l.getWidth()!=100 || l.getLineLeft(0)!=70 || l.getLineRight(0)!=100) return "increased";
        try { l.increaseWidthTo(50); return "shrink"; } catch (IllegalArgumentException expected) {}
        StaticLayout s=new StaticLayout("word",p,80,ALIGN_CENTER,1,0,false);
        if (s.getLineLeft(0)!=20 || s.getLineRight(0)!=60 || s.getAlignment()!=ALIGN_CENTER ||
            s.getPrimaryHorizontal(1)!=30 || s.getSecondaryHorizontal(3)!=50 || s.getOffsetForHorizontal(0,36)!=2)
            return "center";
        return "ok";
    }
}
class Builder extends Probe {
    String run(TextPaint p) {
        LineBreakConfig config = new LineBreakConfig.Builder().setLineBreakStyle(2).build();
        StaticLayout.Builder b = StaticLayout.Builder.obtain("_one two three_",1,14,p,70)
            .setTextDirection(FIRSTSTRONG_LTR).setAlignment(ALIGN_NORMAL).setLineSpacing(2f,1.25f)
            .setUseLineSpacingFromFallbacks(true).setIncludePad(false).setMaxLines(3)
            .setBreakStrategy(Layout.BREAK_STRATEGY_SIMPLE).setHyphenationFrequency(Layout.HYPHENATION_FREQUENCY_NONE)
            .setIndents(new int[]{5,10},new int[]{5}).setJustificationMode(Layout.JUSTIFICATION_MODE_NONE)
            .setUseBoundsForWidth(true).setShiftDrawingOffsetForStartOverhang(true).setLineBreakConfig(config);
        Layout l=b.build();
        if (l.getTextDirectionHeuristic()!=FIRSTSTRONG_LTR || l.getLineSpacingMultiplier()!=1.25f ||
            l.getSpacingMultiplier()!=1.25f || l.getSpacingAdd()!=2 || l.getLineSpacingAmount()!=2 ||
            l.getMaxLines()!=3 || !l.isFallbackLineSpacingEnabled() || l.isFontPaddingIncluded() ||
            l.getLineBreakConfig()!=config || !l.getUseBoundsForWidth() || !l.getShiftDrawingOffsetForStartOverhang() ||
            l.getLeftIndents()[1]!=10 || l.getRightIndents()[0]!=5 || l.getMinimumFontMetrics()!=null ||
            l.getBreakStrategy()!=0 || l.getHyphenationFrequency()!=0 || l.getJustificationMode()!=0)
            return "settings";
        if (l.getLineCount()!=3 || l.getLineStart(0)!=1 || l.getLineStart(1)!=5 || l.getLineStart(2)!=9 ||
            l.getLineEnd(2)!=14 || l.getLineTop(3)!=74 || l.getLineLeft(0)!=5 || l.getLineLeft(2)!=10 ||
            l.getLineBottom(0)!=27 || l.getLineBottom(0,false)!=20 || l.getLineDescent(1)!=11 ||
            l.getLineForVertical(-1)!=0 || l.getLineForVertical(26)!=0 || l.getLineForVertical(27)!=1 ||
            l.getLineForVertical(999)!=2 || l.getLineForOffset(0)!=0 || l.getLineForOffset(8)!=1 ||
            l.getLineForOffset(9)!=2 || l.getLineForOffset(999)!=2) return "indexed";
        Rect rect=new Rect();
        if (l.getLineBounds(1,rect)!=43 || rect.left!=0 || rect.top!=27 || rect.right!=70 || rect.bottom!=54)
            return "bounds";
        Layout.Builder modern=new Layout.Builder("hi",0,2,p,30).setTextDirectionHeuristic(LTR)
            .setFontPaddingIncluded(false).setFallbackLineSpacingEnabled(true).setLineSpacingAmount(5f);
        Layout simple=modern.build();
        Layout another=modern.setAlignment(ALIGN_CENTER).build();
        if (!(simple instanceof BoringLayout) || simple==another || simple.getLineLeft(0)!=0 ||
            another.getLineLeft(0)!=5 || another.getSpacingAdd()!=5 || simple.getHeight()!=20 ||
            !simple.isFallbackLineSpacingEnabled()) return "modern";
        try { b.build(); return "reuse"; } catch (IllegalStateException expected) {}
        try { l.getLineEnd(3); return "bad line"; } catch (IndexOutOfBoundsException expected) {}
        try { StaticLayout.Builder.obtain("x",0,2,p,10).build(); return "range"; } catch (IndexOutOfBoundsException expected) {}
        try { StaticLayout.Builder.obtain("",0,0,p,-1).build(); return "width"; } catch (IllegalArgumentException expected) {}
        return "ok";
    }
}
class Unicode extends Probe {
    String run(TextPaint p) {
        String s="x\n\nאב\n";
        Layout l=StaticLayout.Builder.obtain(s,0,s.length(),p,80).setIncludePad(false).build();
        if (l.getLineCount()!=4 || l.getLineEnd(0)!=2 || l.getLineVisibleEnd(0)!=1 || l.getLineStart(1)!=2 ||
            l.getLineVisibleEnd(1)!=2 || l.getLineEnd(1)!=3 || l.getLineStart(2)!=3 || l.getLineStart(3)!=6 ||
            l.getLineEnd(3)!=6 || l.getLineWidth(3)!=0 || l.getHeight()!=80) return "paragraph";
        if (l.getParagraphDirection(0)!=Layout.DIR_LEFT_TO_RIGHT || l.getParagraphDirection(2)!=Layout.DIR_RIGHT_TO_LEFT ||
            !l.isRtlCharAt(3) || l.isRtlCharAt(0) || l.getLineLeft(2)!=60 || l.getLineRight(2)!=80 ||
            l.getPrimaryHorizontal(3)!=80 || l.getPrimaryHorizontal(4)!=70 || l.getOffsetForHorizontal(2,68)!=4 ||
            l.getOffsetToLeftOf(3)!=4 || l.getOffsetToRightOf(4)!=3) return "rtl";
        Layout compact=StaticLayout.Builder.obtain("A😀e\u0301B",0,6,p,10).build();
        if (compact.getLineCount()!=4 || compact.getLineStart(1)!=1 || compact.getLineStart(2)!=3 ||
            compact.getLineStart(3)!=5 || compact.getOffsetToRightOf(1)!=3 || compact.getOffsetToLeftOf(5)!=3)
            return "cluster";
        Layout zero=StaticLayout.Builder.obtain("abc",0,3,p,0).build();
        Layout empty=StaticLayout.Builder.obtain("x",1,1,p,0).build();
        Layout tab=StaticLayout.Builder.obtain("a\tb",0,3,p,40).build();
        if (zero.getLineCount()!=3 || empty.getLineCount()!=1 || empty.getLineStart(0)!=1 || empty.getLineWidth(0)!=0 ||
            !tab.getLineContainsTab(0) || tab.getLineMax(0)!=30 || tab.getPrimaryHorizontal(2)!=20) return "zero/tab";
        return "ok";
    }
}
class Elide extends Probe {
    String run(TextPaint p) {
        Layout end=StaticLayout.Builder.obtain("abcdef",0,6,p,50).setMaxLines(1)
            .setEllipsize(TextUtils.TruncateAt.END).setEllipsizedWidth(40).build();
        if (end.getEllipsisStart(0)!=3 || end.getEllipsisCount(0)!=3 || end.getLineCount()!=1 ||
            end.getLineEnd(0)!=6 || end.getLineWidth(0)!=40 || end.getEllipsizedWidth()!=40 ||
            end.getEllipsize()!=TextUtils.TruncateAt.END || !"abc…\ufeff\ufeff".equals(end.getText())) return "end";
        Layout mid=StaticLayout.Builder.obtain("abcdef",0,6,p,50).setMaxLines(1)
            .setEllipsize(TextUtils.TruncateAt.MIDDLE).build();
        if (mid.getEllipsisStart(0)!=2 || mid.getEllipsisCount(0)!=2 || mid.getPrimaryHorizontal(4)!=30 ||
            !"ab…\ufeffef".equals(mid.getText())) return "middle";
        BoringLayout.Metrics fm=BoringLayout.isBoring("abcdef",p);
        Layout start = BoringLayout.make("abcdef",p,70,ALIGN_NORMAL,fm,false,TextUtils.TruncateAt.START,40,false);
        if (start.getEllipsisStart(0)!=0 || start.getEllipsisCount(0)!=3 || start.getLineRight(0)!=40 ||
            !"…\ufeff\ufeffdef".equals(start.getText())) return "start";
        Layout lines=StaticLayout.Builder.obtain("abc def ghi",0,11,p,40).setMaxLines(2)
            .setEllipsize(TextUtils.TruncateAt.END).build();
        if (lines.getLineCount()!=2 || lines.getEllipsisCount(0)!=0 || lines.getEllipsisStart(1)!=3 ||
            lines.getEllipsisCount(1)!=4) return "wrapped";
        return "ok";
    }
}
@SuppressWarnings("deprecation")
class Selection extends Probe {
    String run(TextPaint p) {
        android.graphics.Path path=new android.graphics.Path();
        android.graphics.RectF b=new android.graphics.RectF();
        Layout l=StaticLayout.Builder.obtain("ab cd",0,5,p,25).setIncludePad(false).build();
        l.getSelectionPath(0,0,path);
        if (!path.isEmpty()) return "empty";
        l.getSelectionPath(2,1,path);
        path.computeBounds(b,true);
        if (b.left!=10 || b.right!=20 || b.top!=0 || b.bottom!=20) return "single";
        l.getSelectionPath(1,4,path);
        path.computeBounds(b,true);
        if (b.left!=0 || b.right!=25 || b.top!=0 || b.bottom!=40) return "across lines";
        float[] out=new float[10];
        l.fillCharacterBounds(3,5,out,1);
        if (out[0]!=0 || out[1]!=0 || out[2]!=20 || out[3]!=10 || out[4]!=40 ||
            out[5]!=10 || out[6]!=20 || out[7]!=20 || out[8]!=40 || out[9]!=0) return "positions";
        return "ok";
    }
}
class RetainLayout extends Probe {
    static Layout saved;
    static TextDirectionHeuristic direction;
    String run(TextPaint p) {
        if (saved==null) {
            SpannableString s=new SpannableString("xy z 👩🏽‍🚀");
            s.setSpan(new RelativeSizeSpan(2),0,2,Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            direction=TextDirectionHeuristics.FIRSTSTRONG_LTR;
            saved=StaticLayout.Builder.obtain(s,0,s.length(),p,45).setTextDirection(direction).setIncludePad(false).build();
        }
        Object[] junk=new Object[550];
        for(int i=0;i<junk.length;i++) junk[i]=new Object();
        if (junk[0]==junk[549] || saved.getLineCount()!=3 || saved.getLineStart(2)!=5 ||
            saved.getLineStart(0)!=0 || saved.getLineMax(0)!=40 || saved.getLineTop(1)!=40 ||
            saved.getTextDirectionHeuristic()!=direction || direction!=TextDirectionHeuristics.FIRSTSTRONG_LTR ||
            saved.getOffsetToRightOf(5)!=saved.getText().length() || saved.getPaint().getTextSize()!=20 ||
            saved.getLineEnd(2)!=12) return "retained";
        return "ok";
    }
}
class PaintedLayout extends Activity {
    Layout layout;
    Layout truncated;
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        TextPaint p=new TextPaint();
        p.setColor(0xff112233); p.setTextSize(20);
        SpannableString text=new SpannableString("abXY\nlast");
        text.setSpan(new ForegroundColorSpan(0xff998877),2,4,Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        text.setSpan(new BackgroundColorSpan(0xff223344),2,4,Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        text.setSpan(new RelativeSizeSpan(2),2,4,Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        layout=StaticLayout.Builder.obtain(text,0,text.length(),p,100).setIncludePad(false).build();
        truncated=StaticLayout.Builder.obtain("abcdef",0,6,p,40).setIncludePad(false)
            .setMaxLines(1).setEllipsize(TextUtils.TruncateAt.END).build();
        setContentView(new View(this) {
            protected void onDraw(Canvas c) {
                layout.draw(c);
                truncated.drawText(c);
            }
        });
    }
}
class TooMany extends Probe {
    String run(TextPaint p) {
        char[] text=new char[2049];
        for(int i=0;i<text.length;i++) text[i]='x';
        Layout l=StaticLayout.Builder.obtain(new String(text),0,text.length,p,0).build();
        return l.getText().toString();
    }
}
`
let image
function dex() { return image??=compileJava(source,34) }
function check(t,activity) {
  const app=runtime(dex(),activity)
  t.after(()=>app.guest.close())
  assert.deepEqual(app.draw(),['ok'])
  return app
}
test('Android direction heuristics, alignment identities and LineBreakConfig merging',sdkTest,t=>check(t,'Direction'))
test('Android Layout measures paragraphs, tabs, styled text and reusable BoringLayout metrics',sdkTest,t=>check(t,'Measure'))
test('Android BoringLayout constructor and StaticLayout wrap with SDK baseline metrics',sdkTest,t=>check(t,'Simple'))
test('BoringLayout replacement, legacy constructors and fixed alignment honor native metrics',sdkTest,t=>check(t,'Reuse'))
test('Android layout builders retain parameters, bounds and independent line snapshots',sdkTest,t=>check(t,'Builder'))
test('Layout handles empty paragraphs, RTL offsets, tabs and clusters at narrow widths',sdkTest,t=>check(t,'Unicode'))
test('Android truncation preserves source offsets for start, end and middle ellipses',sdkTest,t=>check(t,'Elide'))
test('Android selection paths and character bounds use physical line coordinates',sdkTest,t=>check(t,'Selection'))
test('Android layout caches survive collection with styles, graphemes and direction singletons',sdkTest,t=>{
  const {guest,draw}=check(t,'RetainLayout')
  for(let i=0;i<6;i++) {
    guest.configure(phone,i%2===0)
    assert.deepEqual(draw(),['ok'])
  }
})
test('Android Layout.draw uses host-measured runs, background colors, baselines and actual ellipsis text',sdkTest,t=>{
  const ops=[]
  const app={android:{activity:'PaintedLayout',target:35},bundle:'example.layout',title:'Layout'}
  const guest=openDex(dex(),app,{
    measure:(value,size)=>value.length*size/2,
    fontMetric:(size,bold,slot)=>[-1,-.75,.25,.3,0][slot]*size,
    box(){}, label(){}, control(){},
    operation:(code,words,floats,label)=>{
      if(code===12) ops.push([label,floats[0],floats[1],floats[14],words[8]])
      if(code===7) ops.push(['fill',...floats.slice(0,4),words[8]])
    },
  })
  t.after(()=>guest.close())
  guest.configure(phone,false)
  for(let i=0;i<3;i++){
    ops.length=0
    guest.render()
    assert.deepEqual(ops,[
      ['ab',0,30,20,0xff112233],['fill',20,0,60,40,0xff223344],['XY',20,30,40,0xff998877],
      ['last',0,55,20,0xff112233],['abc…',0,15,20,0xff112233],
    ])
  }
})
test('Android text wrapping stops at the VM line budget',sdkTest,t=>{
  assert.throws(()=>check(t,'TooMany'),/Android text layout line limit exceeded/)
})
