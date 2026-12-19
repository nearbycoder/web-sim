import assert from 'node:assert/strict'
import test from 'node:test'
import { openDex } from '../runtime/android/dex.mjs'
import { compileJava, phone, sdkTest } from './dex-helpers.mjs'

let dex
function app() {
  return dex ??= compileJava(`
    import android.app.Activity;
    import android.content.res.Resources;
    import android.graphics.*;
    import android.graphics.fonts.*;
    import android.os.Bundle;
    import android.view.View;
    import android.widget.TextView;
    import java.io.IOException;
    abstract class Screen extends Activity {
      public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView label = new TextView(this);
        try { label.setText(probe(label)); } catch(IOException error) { label.setText("io"); }
        setContentView(label);
      }
      abstract String probe(TextView out) throws IOException;
    }
    class Fonts extends Screen {
      String probe(TextView out) throws IOException {
        Font first = new Font.Builder(getResources(),100).build();
        FontStyle a = first.getStyle();
        if (a.getWeight()!=425 || a.getSlant()!=0) return "file";
        Font next = new Font.Builder(getResources(),101).setSlant(1).setWeight(700).build();
        Font copy = new Font.Builder(first).setWeight(500).setSlant(1).build();
        if (copy.getStyle().getWeight()!=500 || copy.getStyle().getSlant()!=1) return "copy";
        FontFamily family = new FontFamily.Builder(first).addFont(next).build();
        if (family.getSize()!=2 || family.getFont(1)!=next) return "family";
        try { new FontFamily.Builder(first).addFont(first); return "duplicate"; }
        catch(IllegalArgumentException expected) { }
        try { family.getFont(-1); return "range"; }
        catch(IndexOutOfBoundsException expected) { }
        try { new FontStyle(1001,0); return "invalid"; }
        catch(IllegalArgumentException expected) { }
        Typeface face = new Typeface.CustomFallbackBuilder(family).setSystemFallback("sans-serif")
          .setStyle(new FontStyle(685,1)).build();
        if (face.getWeight()!=685 || !face.isBold() || !face.isItalic() || face.getStyle()!=3) return "style";
        Typeface normal=Typeface.create(face,Typeface.NORMAL);
        if (normal==face || normal.getWeight()!=400 || normal!=Typeface.create(face,400,false)) return "normal";
        if (Typeface.create(Typeface.DEFAULT,Typeface.BOLD)!=Typeface.DEFAULT_BOLD ||
            !Typeface.create("serif",0).equals(Typeface.SERIF) || Typeface.create("monospace",0)!=Typeface.MONOSPACE ||
            Typeface.defaultFromStyle(2).getStyle()!=2) return "system";
        Paint p = new Paint();
        p.setTextSize(21);
        p.setTypeface(face);
        if (p.measureText("ink")!=31 || p.ascent()!=-17) return "bold metrics";
        // Two typefaces with the same bold bit must still invalidate metrics.
        p.setTypeface(Typeface.DEFAULT_BOLD);
        if (p.ascent()!=-13) return "old metrics";
        p.setTypeface(normal);
        if (p.measureText("ink")!=25 || p.ascent()!=-15) return "matching";
        out.setTypeface(face);
        if (out.getTypeface()!=face) return "widget";
        return "font ok";
      }
    }
    class Missing extends Screen {
      String probe(TextView out) throws IOException {
        try { new Font.Builder(getResources(),102).build(); return "unexpected"; }
        catch(Resources.NotFoundException e) { return "missing"; }
      }
    }
    class Styled extends Activity {
      final Paint pen = new Paint();
      final BlendModeColorFilter tint = new BlendModeColorFilter(0x804f6e7f,BlendMode.SRC_IN);
      class Surface extends View {
        Surface() { super(Styled.this); }
        protected void onDraw(Canvas c) {
          if (pen.getColorFilter()!=null || pen.getBlendMode()!=BlendMode.SRC_OVER) return;
          pen.setColor(0x80ee793f);
          if (pen.setColorFilter(tint)!=tint || tint.getColor()!=0x804f6e7f || tint.getMode()!=BlendMode.SRC_IN) return;
          Paint copy = new Paint(pen);
          pen.reset();
          if (pen.getColorFilter()!=null || copy.getColorFilter()!=tint || copy.getColor()!=0x80ee793f) return;
          c.drawRect(0,1,30,21,copy);
          copy.setColorFilter(new PorterDuffColorFilter(0xc0112233,PorterDuff.Mode.SRC_IN));
          c.drawRect(0,7,30,21,copy);
          copy.setColorFilter(new BlendModeColorFilter(0x80ff0000,BlendMode.SRC_OVER));
          copy.setColor(0xff0000ff);
          c.drawRect(0,7,30,21,copy);
          copy.setColorFilter(new BlendModeColorFilter(0x80888888,BlendMode.DST_IN));
          c.drawRect(0,7,30,21,copy);
          copy.setColorFilter(null);
          c.drawRect(0,7,30,21,copy);
          copy.setTypeface(Typeface.create("monospace",3));
          c.drawText("ink",1,27,copy);
        }
      }
      public void onCreate(Bundle b) { super.onCreate(b); setContentView(new Surface()); }
    }`,29)
}

function run(t,activity,custom) {
  const labels=[],fonts=[],ops=[],reads=[]
  const vm = openDex(app(), {android:{activity,target:35},bundle:'test.graphics',title:'Fonts'},{
    box(){},control(){},label(...args){ labels.push(args) },
    font(...args){fonts.push(args)},
    measure(value,size,bold,face) {
      if (value === 'ink') return (face >>> 11) === 5 ? 31 : 25
      return value.length*size/2
    },
    fontMetric(size,bold,slot,face) { return slot === 1 ? [-13,,,, -15,-17][face >>> 11] : 0 },
    operation(code,words,f,text){ if (code===7 || code===12) ops.push({code,w:words.slice(),text}) },
  },undefined,undefined,undefined,{
    resourceValues:new Map([100,101,102].map(id=>[id,{type:3,data:id+30,string:'res/font/f'+id+'.ttf'}])),
    resourceFont(id,index) {
      reads.push([id,index])
      return custom ? custom(id,index) : {bytes:new Uint8Array([id]),weight:id===100?425:700,slant:0}
    },
  })
  t.after(()=>vm.close())
  vm.configure(phone,false)
  vm.render()
  return {vm,fonts,ops,labels,reads}
}

test('packaged font weights, style matching, cache, metrics and TextView share the same face handles',sdkTest,t=>{
  const {vm,fonts,labels,reads}=run(t,'Fonts')
  assert.deepEqual(reads,[[100,0],[101,0]])
  assert.deepEqual(fonts.map(([id,bytes,w,s])=>[id,...bytes,w,s]),[[4,100,425,0],[5,101,700,0]])
  assert.equal(labels[0][0],'font ok')
  assert.equal(labels[0][8],5*2048+1024+685)
  assert.equal(vm.fontsReady(),true)
  vm.render()
  assert.deepEqual(labels[1],labels[0])
  assert.equal(fonts.length,2)
})
for(const [reason,make] of [
  ['absent',()=>undefined],['invalid metadata',()=>({weight:0,slant:0,bytes:new Uint8Array([1])})],
  ['over budget',()=>({weight:400,slant:0,bytes:new Uint8Array(16777217)})],
]) test('rejects a font that is '+reason+' without installing a face',sdkTest,t=>{
  const {labels,fonts}=run(t,'Missing',make)
  assert.equal(fonts.length,0)
  assert.equal(labels[0][0],'missing')
})
test('Android filter and typeface commands preserve base Paint state through reset, copy and redraw',sdkTest,t=>{
  const {vm,ops}=run(t,'Styled')
  vm.render()
  const expected=[0x404f6e7f,0x60112233,0xff80007f,0x800000ff,0xff0000ff]
  assert.deepEqual(ops.filter(o=>o.code===7).map(o=>o.w[8]),[...expected,...expected])
  assert.deepEqual(ops.filter(o=>o.code===12).map(o=>[o.text,o.w[2]]),[['ink',5820],['ink',5820]])
})

