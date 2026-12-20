import assert from 'node:assert/strict'
import test from 'node:test'
import { openDex } from '../runtime/android/dex.mjs'
import { compileJava, phone, sdkTest } from './dex-helpers.mjs'

const rejected = [
  ['Odd','new float[]{1,2,3}','0',/dash interval count/],
  ['Excess','new float[66]','0',/dash interval count/],
  ['Negative','new float[]{1,-1}','0',/dash interval/],
  ['Zero','new float[]{0,0}','0',/dash interval/],
  ['Infinite','new float[]{1,Float.POSITIVE_INFINITY}','0',/dash interval/],
  ['NaN','new float[]{1,2}','Float.NaN',/dash phase/],
  ['Phase','new float[]{1,2}','1e15f',/dash phase limit/],
  ['Dense','new float[]{.0001f,.0001f}','0',/line dash limit/],
  ['Shape','new float[]{1,2}','0',/dashed geometry/,'canvas.drawRect(0,0,12,6,pen)'],
]
const source = `
import android.app.Activity;
import android.os.Bundle;
import android.graphics.*;
import android.view.View;

abstract class DashScreen extends Activity {
    Paint pen = new Paint();
    abstract void drawLines(Canvas canvas);
    public void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(new View(this) {
            protected void onDraw(Canvas canvas) { drawLines(canvas); }
        });
    }
}
class Direct extends DashScreen {
    void drawLines(Canvas c) {
        float[] pattern = {3,2};
        PathEffect fx = new DashPathEffect(pattern,0);
        if (pen.setPathEffect(fx)!=fx || pen.getPathEffect()!=fx) return;
        Paint copy = new Paint(pen);
        Paint other = new Paint();
        other.set(copy);
        copy.reset();
        pattern[0] = 40;
        if (pen.setPathEffect(null)!=null || pen.getPathEffect()!=null ||
                copy.getPathEffect()!=null || other.getPathEffect()!=fx) return;
        c.drawLine(0,1,13,1,other);
        pen.setPathEffect(new DashPathEffect(new float[]{3,2},7));
        c.drawLine(0,2,10,2,pen);
        pen.setPathEffect(new DashPathEffect(new float[]{3,2},-2));
        c.drawLine(0,3,10,3,pen);
        pen.setPathEffect(new DashPathEffect(new float[]{5,5},0));
        c.drawLine(6,8,0,0,pen);
        pen.setPathEffect(new DashPathEffect(new float[]{1,2,3,4},0));
        c.drawLines(new float[]{100,200,4,0,4,10,5,0,5,4,300,400},2,8,pen);
        pen.reset();
        c.drawLine(0,6,10,6,pen);
    }
}
class Recorded extends DashScreen {
    void drawLines(Canvas c) {
        RenderNode node = new RenderNode("dashed");
        node.setPosition(0,0,20,20);
        RecordingCanvas r = node.beginRecording();
        pen.setPathEffect(new DashPathEffect(new float[]{2.5f,1.5f},0.5f));
        r.drawLine(0,1,10,1,pen);
        node.endRecording();
        pen.reset();
        c.drawRenderNode(node);
    }
}
class Bounds extends DashScreen {
    void drawLines(Canvas c) {
        try { new DashPathEffect(null,0); }
        catch (NullPointerException e) { c.drawLine(0,0,4,0,pen); }
        try { new DashPathEffect(new float[]{1},0); }
        catch (ArrayIndexOutOfBoundsException e) { c.drawLine(1,0,5,0,pen); }
    }
}
${rejected.map(([name,values,phase,,operation='canvas.drawLine(0,0,10,0,pen)'])=>`
class Reject${name} extends DashScreen {
    void drawLines(Canvas canvas) {
        pen.setPathEffect(new DashPathEffect(${values},${phase}));
        ${operation};
    }
}`).join('\n')}
`
let dex
function lines(activity) {
  const output=[]
  const guest = openDex(dex ??= compileJava(source,29),{
    android:{activity,target:35},bundle:'example.drawing',title:'Dashes',
  },{
    measure:(s,n)=>s.length*n/2,box(){},label(){},control(){},
    operation(code,words,scalars) {
      if (code===10) output.push([...scalars.slice(0,4)])
    },
  })
  try {
    guest.configure(phone,false)
    guest.render()
    return output
  } finally { guest.close() }
}

test('DashPathEffect snapshots intervals and restarts the phase for each line',sdkTest,()=>{
  assert.deepEqual(lines('Direct'),[
    [0,1,3,1],[5,1,8,1],[10,1,13,1],
    [0,2,1,2],[3,2,6,2],[8,2,10,2],
    [2,3,5,3],[7,3,10,3],
    [6,8,3,4],
    [4,0,4,1],[4,3,4,6],[5,0,5,1],[5,3,5,4],
    [0,6,10,6],
  ])
})
test('DashPathEffect persists fractional offsets through RenderNode recording',sdkTest,()=>{
  assert.deepEqual(lines('Recorded'),[[0,1,2,1],[3.5,1,6,1],[7.5,1,10,1]])
})
test('DashPathEffect reports Java array errors and rejects unsupported or excessive work',sdkTest,()=>{
  assert.deepEqual(lines('Bounds'),[[0,0,4,0],[1,0,5,0]])
  for(const [name,,,expected] of rejected)assert.throws(()=>lines('Reject'+name),expected,name)
})
