import assert from 'node:assert/strict'
import test from 'node:test'
import { openDex } from '../runtime/android/dex.mjs'
import { compileJava, phone, sdkTest } from './dex-helpers.mjs'

// Compile real SDK calls with D8. Inspect both the guest's own contract
// checks and the native-pixel commands observed by the Canvas host.
const source = `
import android.app.Activity;
import android.graphics.*;
import android.os.Bundle;
import android.view.View;

@SuppressWarnings("deprecation")
abstract class Screen extends Activity {
    Paint pen = new Paint();
    RenderNode root = new RenderNode("root");
    RenderNode child = new RenderNode("child");
    int frame;
    String trace = "";
    public void onCreate(Bundle state) {
        super.onCreate(state);
        root.setPosition(0,0,120,100);
        child.setPosition(0,0,20,20);
        prepare();
        setContentView(new View(this) {
            protected void onDraw(Canvas canvas) { paint(canvas); frame++; }
        });
    }
    void prepare() {}
    void paint(Canvas c) { c.drawRenderNode(root); }
    void title(RenderNode node,String value) {
        RecordingCanvas rec = node.beginRecording();
        rec.drawText(value,1,10,pen);
        node.endRecording();
    }
    void churn() {
        Object[] garbage = new Object[580];
        for(int i=0;i<garbage.length;i++) garbage[i]=new Object();
        if (garbage[0]==garbage[579]) trace += "!";
    }
}

class Recording extends Screen {
    void prepare() {
        if (root.hasDisplayList()) trace += "!";
        RecordingCanvas rec = root.beginRecording(81,71);
        if (rec.getWidth()==81 && rec.getHeight()==71 && rec.isHardwareAccelerated()
            && !rec.isOpaque() && rec.getSaveCount()==1 && root.getWidth()==120) trace += "S";
        try { root.beginRecording(); } catch (IllegalStateException nested) { trace += "B"; }
        try { rec.setBitmap(null); } catch (UnsupportedOperationException invalid) { trace += "U"; }
        rec.save();
        rec.translate(4,5);
        rec.drawText("recorded",6,7,pen);
        root.endRecording();
        if (root.hasDisplayList()) trace += "P";
        try { root.endRecording(); } catch (IllegalStateException twice) { trace += "E"; }
        try { rec.drawColor(0xffaabbcc); } catch (IllegalStateException stale) { trace += "X"; }
        try { new Canvas().drawRenderNode(root); } catch (IllegalArgumentException software) { trace += "C"; }
        Bitmap bitmap = Bitmap.createBitmap(1,1,Bitmap.Config.ARGB_8888);
        try { new Canvas(bitmap).drawRenderNode(root); } catch (IllegalArgumentException software) { trace += "M"; }
    }
    void paint(Canvas c) {
        if (c.isHardwareAccelerated()) trace += "V";
        c.drawRenderNode(root);
        c.drawText(trace+"#"+c.getSaveCount(),0,15,pen);
    }
}

@SuppressWarnings("deprecation")
class Nested extends Screen {
    void prepare() {
        root.setPosition(10,20,130,120);
        root.setTranslationX(4); root.setAlpha(.75f);
        child.setPosition(2,3,22,23);
        child.setPivotX(0); child.setPivotY(0);
        child.setScaleX(2); child.setScaleY(3); child.setAlpha(.5f);
        Rect box = new Rect(1,2,15,17);
        child.setClipRect(box);
        box.setEmpty();
        Outline outline = new Outline();
        outline.setRoundRect(0,0,19,19,3);
        child.setOutline(outline);
        child.setClipToOutline(true);
        outline.setEmpty();
        RecordingCanvas nested = child.beginRecording();
        nested.translate(1,0);
        pen.setColor(0xff214b5a);
        nested.drawRect(1,2,3,4,pen);
        nested.translate(1,0);
        nested.drawText("child",1,8,pen);
        nested.setMatrix(null);
        nested.drawText("local",2,10,pen);
        child.endRecording();
        pen.setColor(0xffabc123);
        RecordingCanvas parent = root.beginRecording();
        parent.save();
        parent.translate(3,4);
        parent.scale(2,2);
        parent.drawRenderNode(child);
        parent.restore();
        parent.drawText("parent",0,12,pen);
        root.endRecording();
    }
    void paint(Canvas c) {
        c.translate(5,6);
        Matrix before = c.getMatrix();
        c.drawRenderNode(root);
        if (c.getSaveCount()!=1 || !before.equals(c.getMatrix())) trace="!";
        c.drawText(trace+"after",0,16,pen);
    }
}

@SuppressWarnings("deprecation")
class RepeatedTransforms extends Screen {
    void prepare() {
        child.setPosition(3,4,23,24);
        RecordingCanvas leaf = child.beginRecording();
        leaf.translate(4,5);
        leaf.translate(0,0);
        leaf.drawText("child",1,8,pen);
        child.endRecording();
        Matrix m = new Matrix();
        m.setTranslate(2,3);
        RecordingCanvas p = root.beginRecording();
        // End the first chunk with a child, then span a Canvas batch flush.
        for (int i=0;i<7;i++) p.setMatrix(m);
        p.drawRenderNode(child);
        for (int i=0;i<2403;i++) p.setMatrix(m);
        m.setScale(2,1); p.setMatrix(m);
        m.setScale(2,3); p.setMatrix(m);
        m.postTranslate(6,7); p.setMatrix(m);
        p.drawText("tail",1,17,pen);
        root.endRecording();
    }
    void paint(Canvas c) {
        root.setTranslationX(frame*10);
        c.drawRenderNode(root);
    }
}

class RepeatedLimit extends RepeatedTransforms {
    void paint(Canvas c) {
        for (int i=0;i<14;i++) c.drawRenderNode(root);
    }
}

class NewChild extends Screen {
    void prepare() {
        RecordingCanvas p = root.beginRecording();
        p.drawRenderNode(child);
        p.drawText("tail",1,17,pen);
        root.endRecording();
    }
    void paint(Canvas c) {
        if(frame==1) title(child,"first");
        if(frame==2) {
            child.setTranslationX(7);
            RecordingCanvas edit=child.beginRecording();
            edit.drawText("second",1,2,pen);
        }
        if(frame==3) child.endRecording();
        if(frame==4) child.discardDisplayList();
        if(frame==5) root.discardDisplayList();
        c.drawRenderNode(root);
        c.drawText((root.hasDisplayList()?"R":"-")+(child.hasDisplayList()?"C":"-"),1,26,pen);
    }
}

class KeptPixels extends Screen {
    Bitmap recycled;
    void prepare() {
        recycled=Bitmap.createBitmap(3,2,Bitmap.Config.ARGB_8888);
        RecordingCanvas rec=root.beginRecording();
        pen.setColor(0xff2576ac);
        for(int i=0;i<19;i++) rec.drawRect(i,1,i+1,8,pen);
        String label = "skip:" + System.currentTimeMillis() + " 🌟 done";
        rec.drawText(label,5,label.length()-5,10,11,pen);
        rec.drawBitmap(recycled,4,5,null);
        root.endRecording();
        pen.setColor(0xffcc1155);
        recycled.recycle();
    }
    void paint(Canvas c) {
        if (frame==2) root.discardDisplayList();
        c.drawRenderNode(root);
        if (recycled.isRecycled() && recycled.getWidth()==3) c.drawText("retired",1,20,pen);
        churn();
    }
}

@SuppressWarnings("deprecation")
class Cycles extends Screen {
    void prepare() {
        RecordingCanvas p = root.beginRecording();
        p.save(); p.translate(12,4); p.drawRenderNode(child);
        root.endRecording();
        RecordingCanvas q = child.beginRecording();
        q.save(); q.drawRenderNode(root);
        child.endRecording();
    }
    void paint(Canvas c) {
        c.save();
        c.translate(2,3);
        try { c.drawRenderNode(root); } catch (IllegalStateException bad) { trace += "C"; }
        if(c.getSaveCount()==2) trace+="S";
        c.restore();
        if(c.getMatrix().isIdentity()) trace += "I";
        title(child,"recovered");
        c.drawRenderNode(root);
        c.drawText(trace,0,8,pen);
    }
}

class Profile extends Screen {
    void prepare() {
        if(root.hasIdentityMatrix() && root.getPivotX()==60 && root.getPivotY()==50 && !root.isPivotExplicitlySet()) trace+="M";
        root.offsetLeftAndRight(4); root.offsetTopAndBottom(6);
        if(root.getLeft()==4 && root.getTop()==6 && root.getRight()==124 && root.getBottom()==106) trace+="O";
        root.setPivotX(0); root.setPivotY(0);
        root.setRotationZ(90);
        Matrix m = new Matrix(), inv = new Matrix();
        root.getMatrix(m); root.getInverseMatrix(inv);
        float[] point = {2,3};
        m.mapPoints(point);
        if(point[0]==-3 && point[1]==2 && !root.hasIdentityMatrix()) trace+="R";
        inv.mapPoints(point);
        if(point[0]==2 && point[1]==3) trace+="I";
        root.setRotationZ(0); root.resetPivot();
        root.setClipToBounds(false);
        title(root,"ok");
    }
    void paint(Canvas c) {
        root.setRotationX(30);
        try { c.drawRenderNode(root); } catch (UnsupportedOperationException bad) { trace+="3"; }
        root.setRotationX(0);
        c.drawRenderNode(root);
        c.drawText(trace,0,9,pen);
    }
}
class DepthLimit extends Screen {
    void prepare() {
        RenderNode next = root;
        for (int i=0;i<32;i++) {
            RenderNode sub = new RenderNode(null);
            sub.setPosition(0,0,16,16);
            RecordingCanvas rec = next.beginRecording();
            rec.drawRenderNode(sub);
            next.endRecording();
            next = sub;
        }
        title(next,"deep");
        title(child,"after");
    }
    void paint(Canvas canvas) {
        try { canvas.drawRenderNode(root); } catch (IllegalStateException expected) { trace+="bounded"; }
        canvas.drawRenderNode(child);
        canvas.drawText(trace+"="+canvas.getSaveCount(),0,18,pen);
    }
}

class PathReplay extends Screen {
    void prepare() {
        RecordingCanvas rec=root.beginRecording();
        Path path = new Path();
        path.moveTo(2,3); path.lineTo(12,5); path.lineTo(15,8); path.close();
        rec.save();
        rec.clipPath(path);
        path.offset(1,4);
        pen.setColor(0xff416ca4); pen.setStrokeWidth(3.5f); pen.setStyle(Paint.Style.STROKE);
        rec.drawPath(path,pen);
        rec.restore();
        rec.clipOutRect(0,0,8,11);
        rec.drawRect(9,12,22,23,pen);
        root.endRecording();
        path.reset();
        pen.reset();
    }
}

class SharedChild extends Screen {
    void prepare() {
        title(child,"shared");
        RecordingCanvas rec=root.beginRecording();
        rec.drawRenderNode(child);
        rec.translate(25,10);
        rec.drawRenderNode(child);
        root.endRecording();
    }
    void paint(Canvas c) {
        if(frame==1) child.setAlpha(0);
        if(frame==2) child.setAlpha(1);
        c.drawRenderNode(root);
        c.drawText("done",1,35,pen);
    }
}
`

let image
function open(t,activity) {
  image ??= compileJava(source)
  const commands=[],rasters=[]
  const guest=openDex(image,{android:{activity,target:35},bundle:'example.rendernode',title:'RenderNode'},{
    measure:(value,size)=>value.length*size/2, box(){},label(){},control(){},
    operation(code,words,scalars,text,target) {
      commands.push({code,w:[...words],f:[...scalars],text,target})
    },
    raster(op,id,x,y,w,h) { rasters.push({op,id,w,h}) }
  })
  t.after(()=>guest.close())
  guest.configure(phone,false)
  assert.deepEqual(commands,[],'recording emitted drawing commands before replay')
  return {guest,rasters,draw(){
    commands.length=0
    guest.render()
    const frame=commands.slice()
    assert.equal(frame.filter(c=>c.code===1).length,frame.filter(c=>c.code===2).length)
    assert.equal(frame.some(c=>c.code===31),false,'nested node escaped to the host')
    return frame
  }}
}

const labels=commands=>commands.filter(c=>c.code===12).map(c=>c.text)
const geometry=(commands,code,n)=>commands.filter(c=>c.code===code).map(c=>c.f.slice(0,n))

test('RecordingCanvas records offscreen before layout and finalizes only on endRecording',sdkTest,t=>{
  const {draw}=open(t,'Recording')
  const frame=draw()
  assert.deepEqual(labels(frame),['recorded','SBUPEXCMV#1'])
  assert.deepEqual(geometry(frame,12,2),[[6,7],[0,15]])
  assert.deepEqual(geometry(frame,4,6),[[1,0,0,1,0,0],[1,0,0,1,4,5]])
})

test('nested display lists compose live transforms, clips and alpha while preserving caller state',sdkTest,t=>{
  const {draw}=open(t,'Nested')
  const frame=draw()
  assert.deepEqual(labels(frame),['child','local','parent','after'])
  assert.deepEqual(geometry(frame,4,6),[
    [1,0,0,1,5,6],[1,0,0,1,19,26],
    [1,0,0,1,22,30],[2,0,0,2,22,30],[4,0,0,6,26,36],
    [4,0,0,6,30,36],[4,0,0,6,34,36],[4,0,0,6,26,36],
  ])
  assert.deepEqual(geometry(frame,30,1),[[.75],[.5]])
  assert.deepEqual(geometry(frame,5,4),[[0,0,120,100],[0,0,20,20],[1,2,15,17]])
  assert.ok(frame.some(c=>c.code===24),'rounded outline was not applied')
  assert.deepEqual(frame.filter(c=>c.code===12).map(c=>c.w[8]),[0xff214b5a,0xff214b5a,0xffabc123,0xffabc123])
})

test('repeated transforms rebase across child lists, Canvas batch flushes and later draws',sdkTest,t=>{
  const {draw}=open(t,'RepeatedTransforms')
  for (const dx of [0,10]) {
    const frame=draw()
    assert.deepEqual(labels(frame),['child','tail'])
    const transforms=geometry(frame,4,6)
    const shifted=(x,y)=>[1,0,0,1,dx+x,y]
    assert.deepEqual(transforms.slice(0,11),[
      shifted(0,0),...Array(7).fill(shifted(2,3)),shifted(5,7),shifted(9,12),shifted(9,12),
    ])
    assert.equal(transforms.length,11+2403+3)
    for (const m of transforms.slice(11,-3)) assert.deepEqual(m,shifted(2,3))
    assert.deepEqual(transforms.slice(-3),[[2,0,0,1,dx,0],[2,0,0,3,dx,0],[2,0,0,3,dx+6,7]])
  }
})

test('repeated display-list transforms still count toward the Canvas command limit',sdkTest,t=>{
  const {draw}=open(t,'RepeatedLimit')
  assert.throws(draw,/Android Canvas command limit exceeded/)
})

test('an unchanged parent observes child publication, live translation, re-recording and discard',sdkTest,t=>{
  const {draw}=open(t,'NewChild')
  assert.deepEqual(labels(draw()),['tail','R-'])
  assert.deepEqual(labels(draw()),['first','tail','RC'])
  const editing=draw()
  assert.deepEqual(labels(editing),['first','tail','RC'])
  assert.equal(geometry(editing,4,6).at(-1)[4],7)
  assert.deepEqual(labels(draw()),['second','tail','RC'])
  assert.deepEqual(labels(draw()),['tail','R-'])
  assert.deepEqual(labels(draw()),['--'])
})

test('compaction preserves multi-chunk geometry, substring text and pixel handles until discard',sdkTest,t=>{
  t.mock.method(Date,'now',()=>1700000000000)
  const {rasters,draw}=open(t,'KeptPixels')
  const id=rasters.find(op=>op.op===1)?.id
  assert.ok(id>256)
  for(let i=0;i<2;i++) {
    const frame=draw()
    assert.deepEqual(labels(frame),['1700000000000 🌟','retired'])
    assert.equal(frame.find(c=>c.code===20)?.w[8],id)
    assert.deepEqual(geometry(frame,7,4),Array.from({length:19},(_,x)=>[x,1,x+1,8]))
    assert.equal(rasters.some(op=>op.op===2),false)
  }
  assert.deepEqual(labels(draw()),['retired'])
  assert.deepEqual(labels(draw()),['retired'])
  assert.equal(rasters.filter(op=>op.op===2 && op.id===id).length,1)
})

test('recursive display lists fail through Java, unwind Canvas saves and allow another draw',sdkTest,t=>{
  const {draw}=open(t,'Cycles')
  assert.deepEqual(labels(draw()),['recovered','CSI'])
})

test('RenderNode matrices omit layout position and unsupported perspective cannot silently draw',sdkTest,t=>{
  const {draw}=open(t,'Profile')
  const frame=draw()
  assert.deepEqual(labels(frame),['ok','MORI3'])
  assert.equal(frame.some(c=>c.code===5),false,'clipToBounds was disabled')
})

test('depth exhaustion unwinds all node frames before the caller continues drawing',sdkTest,t=>{
  const {draw}=open(t,'DepthLimit')
  assert.deepEqual(labels(draw()),['after','bounded=1'])
})

test('recorded path commands, clip differences and paint survive source mutation',sdkTest,t=>{
  const {draw}=open(t,'PathReplay')
  const frame=draw()
  const points=frame.filter(c=>c.code===22).map(c=>[c.w[0],c.f[1],c.f[2]])
  assert.deepEqual(points,[
    [1,2,3],[2,12,5],[2,15,8],[5,0,0],
    [1,3,7],[2,13,9],[2,16,12],[5,0,0],
  ])
  assert.equal(frame.filter(c=>c.code===24).length,1)
  const stroke=frame.find(c=>c.code===23)
  assert.equal(stroke.w[8],0xff416ca4)
  assert.equal(stroke.f[10],3.5)
  assert.deepEqual(geometry(frame,14,4),[[0,0,8,11]])
  assert.deepEqual(geometry(frame,7,4),[[9,12,22,23]])
})

test('a repeated non-cyclic child draws twice and observes alpha changes without new recordings',sdkTest,t=>{
  const {draw}=open(t,'SharedChild')
  assert.deepEqual(labels(draw()),['shared','shared','done'])
  assert.deepEqual(labels(draw()),['done'])
  assert.deepEqual(labels(draw()),['shared','shared','done'])
})
