import assert from 'node:assert/strict'
import test from 'node:test'
import {openDex} from '../runtime/android/dex.mjs'
import {compileJava,phone,runtime,sdkTest} from './dex-helpers.mjs'

const source=String.raw`
import android.app.Activity;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Paint.FontMetricsInt;
import android.os.Bundle;
import android.text.*;
import android.text.style.*;
import android.view.View;
import android.widget.TextView;

@SuppressWarnings("deprecation")
public abstract class Probe extends Activity {
    static final int FLAGS=Spanned.SPAN_EXCLUSIVE_EXCLUSIVE;
    static Layout build(CharSequence s,TextPaint p,int width) {
        return StaticLayout.Builder.obtain(s,0,s.length(),p,width).setIncludePad(false).build();
    }
    abstract String run(TextPaint p);
    public void onCreate(Bundle state){
        super.onCreate(state);
        TextPaint p=new TextPaint();
        p.setTextSize(20);
        TextView label=new TextView(this);
        label.setText(run(p));
        setContentView(label);
    }
}
class Fixed extends Probe {
    String run(TextPaint p) {
        try { new LineHeightSpan.Standard(-1); return "negative"; } catch(IllegalArgumentException expected){}
        try { new LineHeightSpan.Standard(0); return "zero"; } catch(IllegalArgumentException expected){}
        LineHeightSpan.Standard height=new LineHeightSpan.Standard(30);
        if(height.getHeight()!=30) return "value";
        FontMetricsInt fm=p.getFontMetricsInt();
        height.chooseHeight("abc",0,3,0,0,fm);
        if(fm.ascent!=-24 || fm.descent!=6 || fm.top!=-20 || fm.bottom!=5) return "scale";
        fm.ascent=2; fm.descent=2;
        height.chooseHeight("",0,0,0,0,fm);
        if(fm.ascent!=2 || fm.descent!=2) return "zero metrics";
        SpannableString s=new SpannableString("ab\ncd");
        s.setSpan(height,0,s.length(),FLAGS);
        if(s.getSpans(0,2,LineHeightSpan.class).length!=1 || s.getSpans(0,2,ParagraphStyle.class).length!=1)
            return "span interfaces";
        Layout l=StaticLayout.Builder.obtain(s,0,s.length(),p,100).setIncludePad(false).setLineSpacing(3,1.5f).build();
        if(l.getLineBaseline(0)!=24 || l.getLineTop(1)!=48 || l.getLineBaseline(1)!=72 || l.getHeight()!=78 ||
           l.getLineBottom(0,false)!=30 || l.getLineDescent(0)!=24) return "spacing";
        return "ok";
    }
}
class Trace implements LineHeightSpan {
    String rows="";
    int calls;
    public void chooseHeight(CharSequence text,int start,int end,int spanTop,int lineTop,FontMetricsInt fm){
        calls++;
        rows+=start+":"+end+":"+spanTop+":"+lineTop+":"+fm.ascent+"/"+fm.descent+"|";
        fm.descent+=6;
    }
}
class Paragraphs extends Probe {
    String run(TextPaint p) {
        SpannableString s=new SpannableString("a\nbbcd\nef\ng");
        Trace trace=new Trace();
        s.setSpan(trace,2,10,Spanned.SPAN_PARAGRAPH);
        Layout l=build(s,p,20);
        if(trace.calls!=3 || !trace.rows.equals("2:4:20:20:-16/4|4:7:20:46:-16/4|7:10:20:72:-16/4|"))
            return trace.rows;
        if(l.getLineTop(4)!=98 || l.getLineCount()!=5 || l.getHeight()!=118 || l.getLineForVertical(73)!=3 ||
           l.getLineBaseline(3)!=88 || l.getLineEnd(2)!=7 || l.getLineTop(5)!=118) return "geometry";
        return "ok";
    }
}
class Density implements LineHeightSpan.WithDensity {
    int calls;
    public void chooseHeight(CharSequence s,int start,int end,int spanTop,int lineTop,FontMetricsInt fm) {
        throw new IllegalStateException("missing density");
    }
    public void chooseHeight(CharSequence s,int start,int end,int spanTop,int lineTop,FontMetricsInt fm,TextPaint p){
        calls++;
        fm.ascent-=(int)(p.density*3);
        fm.descent+=2;
    }
}
class WithDensity extends Probe {
    String run(TextPaint p) {
        p.density=2.5f;
        Density span=new Density();
        SpannableString s=new SpannableString("abc");
        s.setSpan(span,0,s.length(),FLAGS);
        if(s.getSpans(0,3,LineHeightSpan.class).length!=1 || s.getSpans(0,3,ParagraphStyle.class).length!=1)
            return "density interface";
        if(BoringLayout.isBoring(s,p)!=null || span.calls!=0) return "boring";
        Layout l=new Layout.Builder(s,0,s.length(),p,100).setFontPaddingIncluded(false).build();
        if(!(l instanceof StaticLayout) || l.getHeight()!=29 || l.getLineBaseline(0)!=23 || span.calls!=1) return "builder";
        return "ok";
    }
}
class Custom extends LineHeightSpan.Standard {
    Custom() { super(30); }
    public void chooseHeight(CharSequence s,int start,int end,int spanTop,int lineTop,FontMetricsInt fm) {
        super.chooseHeight(s,start,end,spanTop,lineTop,fm);
        fm.descent+=2;
    }
}
class Inherited extends Probe {
    String run(TextPaint p) {
        SpannableString s=new SpannableString("ab");
        s.setSpan(new Custom(),0,2,FLAGS);
        Layout l=build(s,p,100);
        if(l.getLineBaseline(0)!=24 || l.getHeight()!=32) return "inherited";
        return "ok";
    }
}
class Ordering extends Probe {
    String run(TextPaint p) {
        SpannableStringBuilder s=new SpannableStringBuilder("xy\nz");
        Trace trace=new Trace();
        s.setSpan(trace,0,s.length(),FLAGS);
        s.setSpan(new LineHeightSpan.Standard(30),0,3,FLAGS|(4<<Spanned.SPAN_PRIORITY_SHIFT));
        Layout l=build(s,p,200);
        if(!trace.rows.equals("0:3:0:0:-24/6|3:4:0:36:-16/4|")) return trace.rows;
        if(l.getHeight()!=62 || l.getLineBaseline(1)!=52) return "order";
        return "ok";
    }
}
@SuppressWarnings("deprecation")
class Legacy extends Probe {
    String run(TextPaint p) {
        SpannableString s=new SpannableString("ab\nc");
        s.setSpan(new LineHeightSpan(){
            public void chooseHeight(CharSequence source,int start,int end,int spanTop,int y,FontMetricsInt fm){
                fm.top=-27; fm.ascent=-21; fm.descent=8; fm.bottom=12;
            }
        },0,4,FLAGS);
        Layout l=new StaticLayout(s,p,100,Layout.Alignment.ALIGN_NORMAL,1f,0,true);
        if(l.getLineBaseline(0)!=27 || l.getLineTop(1)!=35 || l.getLineBaseline(1)!=56 ||
           l.getHeight()!=68 || l.getTopPadding()!=-6 || l.getBottomPadding()!=4) return "pads";
        return "ok";
    }
}
class Reentrant extends Probe implements LineHeightSpan {
    int calls;
    TextPaint paint;
    public void chooseHeight(CharSequence source,int start,int end,int spanTop,int y,FontMetricsInt fm){
        calls++;
        if(calls==1) throw new IllegalStateException("retry");
        SpannableString nested=new SpannableString("x");
        nested.setSpan(new LineHeightSpan.Standard(25),0,1,FLAGS);
        fm.descent+=build(nested,paint,100).getHeight()-20;
    }
    String run(TextPaint p) {
        paint=p;
        SpannableString s=new SpannableString("a\nb");
        s.setSpan(this,0,s.length(),FLAGS);
        try { build(s,p,80); return "uncaught"; } catch(IllegalStateException expected){}
        Layout l=build(s,p,80);
        if(calls!=3 || l.getHeight()!=50 || l.getLineBaseline(1)!=41) return "nested";
        return "ok";
    }
}
class LinePaint extends Activity {
    Trace trace=new Trace();
    int measured;
    Layout layout;
    public void onCreate(Bundle state){
        super.onCreate(state);
        TextPaint p=new TextPaint();
        p.setTextSize(20);
        SpannableString s=new SpannableString("abc\nxy");
        s.setSpan(new MetricAffectingSpan(){
            public void updateMeasureState(TextPaint tp){ measured++; tp.setTextSize(32); }
            public void updateDrawState(TextPaint tp){ tp.setTextSize(32); }
        },0,3,Probe.FLAGS);
        s.setSpan(trace,0,6,Probe.FLAGS);
        layout=Probe.build(s,p,100);
        setContentView(new View(this){
            public void onDraw(Canvas canvas){
                int[] churn=new int[31000];
                churn[0]=layout.getHeight();
                if (churn[0]!=64 || measured!=1 || trace.calls!=2 ||
                   !trace.rows.equals("0:4:0:0:-24/8|4:6:0:38:-15/5|")) throw new IllegalStateException(trace.rows);
                layout.draw(canvas);
            }
        });
    }
}
`
let image
function dex(){return image??=compileJava(source,31)}
for(const [activity,feature] of Object.entries({
  Fixed:'Standard scales the ascent/descent ratio before Layout spacing',
  Paragraphs:'guest callbacks receive paragraph origins and wrapped line offsets',
  WithDensity:'WithDensity receives TextPaint and disables boring layout',
  Inherited:'guest overrides of Standard can call the platform implementation',
  Ordering:'overlapping spans use priority order and only affect their paragraphs',
  Legacy:'the constructor uses chosen top and bottom with font padding',
  Reentrant:'a nested layout and a failed callback keep the next build independent',
})){
  test('LineHeightSpan '+feature,sdkTest,t=>{
    const {guest,draw}=runtime(dex(),activity)
    t.after(()=>guest.close())
    assert.deepEqual(draw(),['ok'])
  })
}

test('Metric and line callbacks compose before Canvas drawing and survive collection',sdkTest,t=>{
  const ops=[]
  const guest=openDex(dex(),{android:{activity:'LinePaint',target:35},bundle:'example.text',title:'Lines'},{
    measure:(str,size)=>str.length*size/2,
    fontMetric:(size,bold,slot)=>[-1,-.75,.25,.3,0][slot]*size,
    box(){}, label(){}, control(){},
    operation(code,w,f,text){if(code===12)ops.push([text,f[1],f[14]])},
  })
  t.after(()=>guest.close())
  guest.configure(phone,false)
  for(let i=0;i<6;i++){
    ops.length=0
    guest.render()
    assert.deepEqual(ops,[['abc',24,32],['xy',53,20]])
  }
})
