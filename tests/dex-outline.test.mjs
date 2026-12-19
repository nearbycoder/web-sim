import assert from 'node:assert/strict'
import test from 'node:test'
import {openDex} from '../runtime/android/dex.mjs'
import {compileJava,phone,runtime,sdkTest} from './dex-helpers.mjs'

const source=`
import android.app.Activity;
import android.graphics.*;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.view.View;
import android.view.ViewOutlineProvider;
import android.widget.TextView;

public abstract class Probe extends Activity {
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        TextView text = new TextView(this);
        text.setText(runCase());
        setContentView(text);
    }
    abstract String runCase();
    static boolean same(Rect r,int l,int t,int right,int b) {
        return r!=null && r.left==l && r.top==t && r.right==right && r.bottom==b;
    }
}
class Round extends Probe {
    String runCase(){
        Outline a=new Outline();
        Rect r=new Rect(1,2,3,4);
        if (!a.isEmpty() || !a.canClip() || a.getAlpha()!=0 || a.getRadius()!=Float.NEGATIVE_INFINITY ||
            a.getRect(r) || !Probe.same(r,1,2,3,4)) return "empty";
        a.setRoundRect(-7,2,23,46,3.25f);
        a.setAlpha(.5f);
        Outline b=new Outline(a);
        a.offset(8,-12);
        if (a.isEmpty() || a.getRadius()!=3.25f || !a.getRect(r) || !Probe.same(r,1,-10,31,34) ||
            b.getAlpha()!=.5f || b.getRadius()!=3.25f || !b.getRect(r) || !Probe.same(r,-7,2,23,46)) return "copy";
        a.setRect(r);
        r.offset(80,100);
        b.set(a); b.set(b);
        a.setEmpty();
        if (!a.isEmpty() || a.getAlpha()!=.5f || a.getRadius()!=Float.NEGATIVE_INFINITY ||
            !b.getRect(r) || !Probe.same(r,-7,2,23,46) || b.getRadius()!=0) return "set";
        b.setRect(20,1,20,2);
        if (!b.isEmpty()) return "degenerate";
        b.setRoundRect(new Rect(2,7,8,14),-4);
        if (b.isEmpty() || b.getRadius()!=-4 || !b.getRect(r) || !Probe.same(r,2,7,8,14)) return "rect";
        try { b.getRect(null); return "null out"; } catch (NullPointerException expected) {}
        try { a.set(null); return "null source"; } catch (NullPointerException expected) {}
        try { a.setRect(null); return "null rect"; } catch (NullPointerException expected) {}
        return "ok";
    }
}
@SuppressWarnings("deprecation")
class Curves extends Probe {
    String runCase() {
        Outline a=new Outline();
        Rect r=new Rect();
        a.setOval(-1,1,10,12);
        if (!a.getRect(r) || a.getRadius()!=5.5f || !Probe.same(r,-1,1,10,12)) return "circle";
        a.setOval(new Rect(-1,2,23,49));
        if (a.getRect(r) || a.getRadius()!=Float.NEGATIVE_INFINITY || a.isEmpty() || !a.canClip()) return "oval";
        a.offset(31,2);
        Outline b=new Outline(a);
        a.setOval(0,5,40,2);
        if (!a.isEmpty() || b.isEmpty()) return "empty";
        Path path=new Path();
        b.setPath(path);
        if (!b.isEmpty()) return "empty path";
        path.moveTo(1,1); path.lineTo(4,1); path.lineTo(2,3); path.close();
        a.setConvexPath(path);
        b.setPath(path);
        path.reset();
        if (a.isEmpty() || b.isEmpty() || a.getRect(r) || b.getRect(r)) return "path";
        try { a.setPath(null); return "null"; } catch (NullPointerException expected) {}
        return "ok";
    }
}
class Providers extends Probe {
    String runCase() {
        View v=new View(this);
        v.layout(7,9,87,49);
        v.setPadding(2,3,4,5);
        Outline o=new Outline();
        Rect r=new Rect();
        if (v.getClipToOutline() || v.getOutlineProvider()!=ViewOutlineProvider.BACKGROUND ||
            v.getOutlineAmbientShadowColor()!=0xff000000 || v.getOutlineSpotShadowColor()!=0xff000000) return "defaults";
        v.getOutlineProvider().getOutline(v,o);
        if (o.getAlpha()!=0 || !o.getRect(r) || !Probe.same(r,0,0,80,40)) return "background";
        v.setBackgroundColor(0x80112233);
        v.getOutlineProvider().getOutline(v,o);
        if (o.getAlpha()!=128f/255f) return "alpha";
        GradientDrawable g=new GradientDrawable();
        g.setColor(0xffeeaa22); g.setCornerRadius(55);
        v.setBackground(g); v.getOutlineProvider().getOutline(v,o);
        if (o.getRadius()!=20 || o.getAlpha()!=1) return "rounded background";
        v.setOutlineProvider(ViewOutlineProvider.PADDED_BOUNDS);
        o.setAlpha(.75f); v.getOutlineProvider().getOutline(v,o);
        if (o.getAlpha()!=.75f || !o.getRect(r) || !Probe.same(r,2,3,76,35)) return "padded";
        ViewOutlineProvider.BOUNDS.getOutline(v,o);
        if (!o.getRect(r) || !Probe.same(r,0,0,80,40)) return "bounds";
        v.setClipToOutline(true);
        v.setOutlineAmbientShadowColor(0x40123456); v.setOutlineSpotShadowColor(0xaa654321);
        v.setOutlineProvider(null);
        v.invalidateOutline();
        if (v.getOutlineProvider()!=null || !v.getClipToOutline() ||
            v.getOutlineAmbientShadowColor()!=0x40123456 || v.getOutlineSpotShadowColor()!=0xaa654321) return "properties";
        return "ok";
    }
}
class ClipBounds extends Probe {
    String runCase() {
        View v=new View(this);
        Rect r=new Rect(1,-1,20,25);
        if (v.getClipBounds()!=null || v.getClipBounds(r)) return "empty";
        v.setClipBounds(r);
        r.offset(2,3);
        Rect copy=v.getClipBounds();
        if (!Probe.same(copy,1,-1,20,25) || copy==r) return "copy";
        copy.offset(10,10);
        if (!v.getClipBounds(r) || !Probe.same(r,1,-1,20,25)) return "alias";
        v.setClipBounds(null);
        if (v.getClipBounds()!=null || v.getClipBounds(r) || !Probe.same(r,1,-1,20,25)) return "clear";
        return "ok";
    }
}
class Draw extends Activity {
    static class Provider extends ViewOutlineProvider {
        int calls;
        boolean fail;
        Outline original;
        public void getOutline(View view,Outline out) {
            calls++;
            if (fail) throw new IllegalStateException();
            if (out.getAlpha()!=1 || !out.isEmpty() || view.getWidth()<80) throw new IllegalArgumentException();
            Path path=new Path();
            path.moveTo(3,5); path.lineTo(83,5); path.lineTo(83,45); path.close();
            out.setPath(path);
            path.reset();
            out.offset(2,-1);
            original=out;
        }
    }
    Provider provider = new Provider();
    int frames;
    class Surface extends View {
        Surface() {
            super(Draw.this);
            setClipToOutline(true);
            setClipBounds(new Rect(0,0,60,40));
            setOutlineProvider(provider);
        }
        String check(Canvas c) {
            if (frames==0 && provider.calls!=1) return "initial provider";
            if (frames>0 && provider.calls!=4) return "unexpected call";
            if (frames<2 && !Probe.same(c.getClipBounds(),5,4,60,40)) return "path";
            if (frames==0) {
                provider.original.setEmpty();
                invalidateOutline();
                if (provider.calls!=2) return "invalidation";
                provider.fail=true;
                try { invalidateOutline(); return "exception lost"; } catch (IllegalStateException expected) {}
                provider.fail=false;
                invalidateOutline();
                if (provider.calls!=4) return "callback recovery";
                provider.original.setRect(1,1,3,3);
            }
            if (frames==1) {
                setOutlineProvider(ViewOutlineProvider.PADDED_BOUNDS); setPadding(8,9,2,3);
            }
            if (frames==2) {
                if (!Probe.same(c.getClipBounds(),8,9,60,40)) return "provider switch";
                setClipBounds(null); setClipToOutline(false);
            }
            if (frames>2 && !Probe.same(c.getClipBounds(),0,0,getWidth(),getHeight())) return "cleared";
            frames++;
            return "ok";
        }
        protected void onDraw(Canvas c) {
            c.drawText(check(c),10,14,new Paint());
        }
    }
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        setContentView(new Surface());
    }
}
class RetainOutline extends Activity {
    int calls;
    class Surface extends View {
        Surface() {
            super(RetainOutline.this);
            setOutlineProvider(new ViewOutlineProvider(){
                public void getOutline(View view,Outline out){
                    calls++;
                    out.setRoundRect(2,3,52,63,6.5f);
                }
            });
            setClipToOutline(true);
        }
        protected void onDraw(Canvas c) {
            Object[] junk=new Object[560];
            for(int i=0;i<junk.length;i++) junk[i]=new Object();
            boolean kept=junk[0]!=junk[559] && calls==1 && Probe.same(c.getClipBounds(),2,3,52,63);
            c.drawText(kept?"ok":"lost",3,9,new Paint());
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(new Surface());
    }
}
`
let image
function dex(){ return image??=compileJava(source,31) }
function check(t,activity) {
  const app=runtime(dex(),activity)
  t.after(()=>app.guest.close())
  assert.deepEqual(app.draw(),['ok'])
}
test('Android Outline round rects, signed offsets, empty dimensions and copies',sdkTest,t=>check(t,'Round'))
test('Outline distinguishes circles, ellipses and independent path geometry',sdkTest,t=>check(t,'Curves'))
test('ViewOutlineProvider follows live bounds, padding, background and shadow properties',sdkTest,t=>check(t,'Providers'))
test('View clip bounds are defensive copies and support clearing',sdkTest,t=>check(t,'ClipBounds'))
function drawing(t,activity) {
  const calls=[]
  const guest=openDex(dex(),{android:{activity,target:35},bundle:'example.outline',title:'Outline'},{
    measure:(value,size)=>value.length*size/2,box(){},label(){},control(){},
    operation:(code,words,floats,label)=>calls.push({code,words:[...words],floats:[...floats],label}),
  })
  t.after(()=>guest.close())
  guest.configure(phone,false)
  return ()=>{
    calls.length=0
    guest.render()
    return calls
  }
}
test('Guest outline providers refresh synchronously and clip drawing after a caught callback exception',sdkTest,t=>{
  const draw=drawing(t,'Draw')
  for(let i=0;i<4;i++){
    const calls=draw()
    assert.deepEqual(calls.filter(c=>c.code===12).map(c=>c.label),['ok'])
    const segments=calls.filter(c=>c.code===22)
    if(i<2){
      assert.deepEqual(segments.map(c=>c.words[0]),[1,2,2,5])
      assert.deepEqual(segments.slice(0,3).map(c=>c.floats.slice(1,3)),[[5,4],[85,4],[85,44]])
      assert.equal(calls.filter(c=>c.code===24).length,1)
    } else assert.equal(segments.length,0)
  }
})
test('Round-rect paths and providers survive collection without unnecessary rebuilds',sdkTest,t=>{
  const draw=drawing(t,'RetainOutline')
  for(let i=0;i<6;i++){
    const calls=draw()
    assert.deepEqual(calls.filter(c=>c.code===12).map(c=>c.label),['ok'])
    assert.equal(calls.filter(c=>c.code===22 && c.words[0]===4).length,4)
    assert.equal(calls.filter(c=>c.code===24).length,1)
  }
})
