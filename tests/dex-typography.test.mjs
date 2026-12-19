import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { byId,metrics } from '../runtime/devices.mjs'
import { compileJava,sdkTest } from './dex-helpers.mjs'

// A real SDK text layout centers the line box within a fixed-height
// surface. The visible host canvas deliberately uses a middle baseline.
// Its metrics would move the label 11 px upwards in this example.
const source=`
import android.app.Activity;
import android.os.Bundle;
import android.text.Layout;
import android.text.StaticLayout;
import android.text.TextPaint;
import android.text.SpannableString;
import android.text.style.LineHeightSpan;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.view.View;

public class Probe extends Activity {
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        setContentView(new View(this) {
            protected void onDraw(Canvas canvas) {
                TextPaint p = new TextPaint();
                p.setTextSize(20);
                Paint.FontMetricsInt fm = p.getFontMetricsInt();
                if (fm.top != -18 || fm.ascent != -18 || fm.descent != 5 || fm.bottom != 5)
                    throw new AssertionError("alpha");
                SpannableString title=new SpannableString("Tap");
                title.setSpan(new LineHeightSpan.Standard(30),0,3,33);
                Layout line = StaticLayout.Builder.obtain(title,0,3,p,220)
                    .setIncludePad(false).setAlignment(Layout.Alignment.ALIGN_CENTER).build();
                if (line.getHeight()!=30 || line.getLineBaseline(0)!=23) throw new AssertionError("span");
                int checkpoint=canvas.save();
                canvas.translate(0,(110-line.getHeight())/2f);
                line.draw(canvas);
                canvas.restoreToCount(checkpoint);
            }
        });
    }
}
`

test('StaticLayout and LineHeightSpan center native-pixel text independently of the panel baseline',sdkTest,async t=>{
  const dex=compileJava(source,29)
  const built=buildSync({entryPoints:['web/dex.ts'],bundle:true,format:'iife',globalName:'ui',write:false})
  const errors=[],probes=[],labels=[]
  const measurement={
    measureText(value){
      assert.equal(this.textBaseline,'alphabetic')
      if (value==='Hg') probes.push(this.font)
      return {width:value.length*10,fontBoundingBoxAscent:18,fontBoundingBoxDescent:5,
        actualBoundingBoxAscent:8,actualBoundingBoxDescent:1}
    },
  }
  const canvas={getContext:()=>measurement}
  measurement.canvas=canvas
  const stack=[]
  let tx=0,ty=0
  const visible={
    clearRect(){},beginPath(){},roundRect(){},fill(){},stroke(){},fillRect(){},rect(){},clip(){},
    arc(){},moveTo(){},lineTo(){},scale(){},transform(){},
    setTransform(a,b,c,d,x,y){tx=x||0;ty=y||0},
    getTransform(){return {e:tx,f:ty}},
    translate(x,y){tx+=x;ty+=y},
    save(){stack.push([tx,ty,this.textBaseline])},
    restore(){[tx,ty,this.textBaseline]=stack.pop()},
    measureText(value){
      assert.notEqual(value,'Hg','font metrics must come from the measurement context')
      return {width:value.length*10,fontBoundingBoxAscent:7,fontBoundingBoxDescent:16}
    },
    fillText(value,x,y) {
      if (value==='Tap') labels.push({x:tx+x,y:ty+y,baseline:this.textBaseline,font:this.font})
    },
  }
  const surface={getContext:()=>visible,setAttribute(){},remove(){}}
  let elements=0
  const {dexActivity}=runInNewContext(built.outputFiles[0].text+';ui',{
    queueMicrotask,performance,TextEncoder,TextDecoder,Intl,
    document:{createElement:()=>elements++ ? canvas : surface},
  })
  const device=byId.get('galaxy-z-fold8')
  const display=metrics(device,true)
  const guest=dexActivity({
    app:{title:'Typography',bundle:'example.typography',android:{target:35,activity:'Probe'}},
    device,display,dark:false,mount:{append(){}},error:e=>errors.push(e),
    frame(){},source(){},ready(){},home(){},log(){},
  },dex)
  t.after(()=>guest.dispose())
  await Promise.resolve()
  for(const [open,rotated] of [[true,false],[false,false],[true,true],[false,true]]) {
    const panel=metrics(device,open,rotated)
    guest.resize(device,panel)
    assert.deepEqual(errors,[])
    const label=labels.at(-1)
    assert.ok(label)
    assert.equal(label.baseline,'alphabetic')
    assert.match(label.font,/20px/)
    assert.equal(label.x,95+Math.round(panel.left*panel.px/panel.width))
    assert.equal(label.y,63+(panel.exact?.top ?? Math.round(panel.top*panel.py/panel.height)))
    assert.equal(surface.width,panel.px)
    assert.equal(surface.height,panel.py)
    assert.deepEqual([canvas.width,canvas.height],[1,1])
    assert.equal(stack.length,0)
  }
  assert.ok(probes.length>=4)
  assert.ok(probes.every(font=>font.includes('20px')))
  assert.ok(probes.length<=labels.length*2,'each metrics batch reuses the same probe')
})

