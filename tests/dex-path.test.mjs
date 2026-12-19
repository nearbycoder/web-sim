import assert from 'node:assert/strict'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {runInNewContext} from 'node:vm'
import {buildSync} from 'esbuild'
import {openDex} from '../runtime/android/dex.mjs'
import {byId} from '../runtime/devices.mjs'
import {compileJava, phone, runtime, sdkTest} from './dex-helpers.mjs'

// SDK classes in this fixture are stock Android APIs. javac and D8 emit
// genuine Path calls, including overloads with optional destinations.
const source = `
import android.app.Activity;
import android.graphics.Canvas;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.Rect;
import android.view.View;
import android.graphics.Path;
import android.graphics.PathMeasure;
import android.graphics.Path.Direction;
import android.graphics.Path.FillType;
import android.graphics.RectF;
import android.os.Bundle;
import android.widget.Button;

@SuppressWarnings("deprecation")
abstract class Screen extends Activity {
    String failures = "";
    Button label;
    final void expect(boolean ok,String tag) {
        if (!ok) failures += tag + " ";
    }
    final void bounds(Path p,float l,float t,float r,float b) {
        RectF box = new RectF();
        p.computeBounds(box,true);
        if (box.left!=l || box.top!=t || box.right!=r || box.bottom!=b)
            failures += "bounds(" + (int)box.left + "," + (int)box.top + "," + (int)box.right + "," + (int)box.bottom + ") ";
    }
    final void show() { label.setText(failures.equals("") ? "pass" : failures); }
    abstract void check();
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        label = new Button(this);
        label.setAllCaps(false);
        setContentView(label);
        check();
        show();
    }
}

@SuppressWarnings("deprecation")
class Fill extends Screen {
    void check() {
        Path p = new Path((Path)null);
        expect(p.isEmpty() && p.getFillType()==FillType.WINDING,"default");
        p.close();
        expect(p.isEmpty(),"close empty");
        p.setFillType(FillType.EVEN_ODD);
        p.toggleInverseFillType();
        expect(p.isInverseFillType() && p.getFillType()==FillType.INVERSE_EVEN_ODD,"toggle");
        p.moveTo(3,4);
        expect(!p.isEmpty(),"move");
        p.reset();
        expect(p.isEmpty() && p.getFillType()==FillType.INVERSE_EVEN_ODD,"reset");
        p.rLineTo(-2,7);
        p.toggleInverseFillType();
        expect(!p.isInverseFillType() && p.getFillType()==FillType.EVEN_ODD,"toggle back");
        bounds(p,-2,0,0,7);
        p.rewind();
        expect(p.isEmpty() && p.getFillType()==FillType.WINDING,"rewind");
        bounds(p,0,0,0,0);
        try { p.setFillType(null); failures += "null fill"; } catch (NullPointerException expected) {}
        try { p.set(null); failures += "null copy"; } catch (NullPointerException expected) {}
        try { p.computeBounds(null,false); failures += "null bounds"; } catch (NullPointerException expected) {}
    }
}
class Verbs extends Screen {
    void check() {
        Path p = new Path();
        p.incReserve(16);
        p.moveTo(10,15);
        p.rLineTo(5,-1);
        p.rQuadTo(-20,36,2,-4);
        p.rCubicTo(-25,-15,70,5,2,1);
        bounds(p,-8,-5,87,50);
        p.close(); p.close();
        p.rMoveTo(100,100);
        p.rLineTo(1,2);
        bounds(p,-8,-5,111,117);
        p.rewind();
        p.quadTo(8,12,3,4);
        p.cubicTo(1,-7,-25,1,32,0);
        p.setLastPoint(25,0);
        bounds(p,-25,-7,25,12);
        p.reset();
        p.setLastPoint(5,7);
        p.rLineTo(3,4);
        p.close();
        p.rLineTo(-5,-8);
        bounds(p,0,-1,8,11);
    }
}
class Transfer extends Screen {
    void check() {
        Path p = new Path();
        p.moveTo(2,3); p.lineTo(10,20); p.close();
        p.setFillType(FillType.INVERSE_WINDING);
        Path q = new Path(p);
        q.offset(-2,-3);
        bounds(q,0,0,8,17);
        bounds(p,2,3,10,20);
        p.offset(8,6,q);
        bounds(q,10,9,18,26);
        p.offset(3,-3,null);
        bounds(p,5,0,13,17);
        Matrix m = new Matrix();
        m.setRotate(90);
        p.transform(m,q);
        expect(q.getFillType()==FillType.INVERSE_WINDING,"copy fill");
        bounds(q,-17,5,0,13);
        bounds(p,5,0,13,17);
        q.transform(m);
        bounds(q,-13,-17,-5,0);
        q.set(p);
        q.set(q);
        q.addPath(p,m);
        q.addPath(p,40,60);
        q.addPath(q);
        q.rLineTo(3,30);
        bounds(q,-17,0,53,90);
        Path r = new Path();
        r.addPath(p);
        expect(r.getFillType()==FillType.WINDING,"append keeps fill");
        r.offset(4,2,r);
        bounds(r,9,2,17,19);
        bounds(p,5,0,13,17);
        try { r.transform(null); failures += "null matrix"; } catch (NullPointerException expected) {}
    }
}

@SuppressWarnings("deprecation")
class Shapes extends Screen {
    void check() {
        Path p = new Path();
        RectF r = new RectF(20,30,80,100);
        RectF out = new RectF();
        expect(p.isConvex() && !p.isRect(null),"empty classification");
        p.addRect(r,Direction.CW);
        expect(p.isConvex() && p.isRect(out) && out.equals(r),"clockwise rectangle");
        p.addRect(0,20,30,80,Direction.CCW);
        expect(!p.isConvex() && !p.isRect(null),"multiple contours");
        bounds(p,0,20,80,100);
        p.reset();
        p.addRoundRect(r,10,20,Direction.CCW);
        expect(p.isConvex() && !p.isRect(null),"round rect");
        bounds(p,20,30,80,100);
        p.reset();
        p.addRoundRect(20,30,80,100,100,50,Direction.CW);
        expect(p.isConvex(),"large radii");
        bounds(p,20,30,80,100);
        p.reset();
        p.addRoundRect(r,new float[]{0,10,25,15,22,27,8,9},Direction.CW);
        expect(p.isConvex() && !p.isRect(null),"per corner");
        bounds(p,20,30,80,100);
        p.reset();
        p.addRoundRect(2,4,8,9,new float[8],Direction.CCW);
        expect(p.isRect(null),"zero corners");
        bounds(p,2,4,8,9);
        p.reset();
        p.addCircle(40,50,0,Direction.CW);
        expect(p.isEmpty(),"empty circle");
        p.addCircle(-3,2,4,Direction.CCW);
        bounds(p,-7,-2,1,6);
        expect(p.isConvex() && !p.isRect(out) && out.equals(r),"circle classification");
        p.reset();
        p.addOval(r,Direction.CW);
        expect(p.isConvex(),"oval");
        p.addOval(-5,0,5,10,Direction.CCW);
        bounds(p,-5,0,80,100);
        try { p.addRect(null,Direction.CW); failures += "null rect"; } catch (NullPointerException expected) {}
        try { p.addRect(r,null); failures += "null dir"; } catch (NullPointerException expected) {}
        try { p.addRoundRect(r,new float[7],Direction.CW); failures += "short"; } catch (ArrayIndexOutOfBoundsException expected) {}
        try { p.addRoundRect(r,null,Direction.CW); failures += "null radii"; } catch (NullPointerException expected) {}
    }
}
@SuppressWarnings("deprecation")
class Polygons extends Screen {
    void check() {
        Path p = new Path();
        p.moveTo(0,0); p.lineTo(4,0); p.lineTo(8,0); p.lineTo(8,9); p.lineTo(0,9);
        expect(p.isConvex() && p.isRect(null),"implicit close");
        p.rLineTo(3,-4);
        expect(!p.isConvex() && !p.isRect(null),"concave");
        p.reset();
        p.moveTo(0,0); p.lineTo(9,9); p.lineTo(9,0); p.lineTo(0,9);
        expect(!p.isConvex(),"bowtie");
        p.reset();
        p.moveTo(5,0); p.lineTo(8,10); p.lineTo(0,4); p.lineTo(10,4); p.lineTo(2,10); p.close();
        expect(!p.isConvex(),"pentagram");
        p.reset();
        p.addRect(0,-4,8,7,Direction.CW);
        Matrix m = new Matrix();
        m.setRotate(45);
        p.transform(m,null);
        expect(p.isConvex() && !p.isRect(null),"tilted");
    }
}

class SurviveGC extends Screen {
    final Path retained = new Path();
    int count;
    void check() {
        retained.incReserve(Integer.MAX_VALUE);
        retained.incReserve(-5);
        retained.addRect(4,12,20,70,Direction.CW);
        retained.setFillType(FillType.EVEN_ODD);
        label.setOnClickListener(v -> {
            int[] churn = new int[31000];
            churn[0] = ++count;
            retained.rLineTo(2,3);
            retained.offset(1,2);
            expect(retained.getFillType()==FillType.EVEN_ODD,"fill");
            bounds(retained,4+count,12+count*2,20+count,70+count*2);
            if (failures.equals("")) label.setText("frame " + churn[0]);
            else show();
        });
    }
}

class Artwork extends Activity {
    class Badge extends View {
        final Paint ink = new Paint(Paint.ANTI_ALIAS_FLAG);
        final Path path = new Path();
        Badge() { super(Artwork.this); }
        void expect(boolean value) {
            if (!value) throw new IllegalStateException("Path Canvas contract failed");
        }
        @Override protected void onDraw(Canvas canvas) {
            int save = canvas.save();
            canvas.translate(8,6);
            path.reset();
            path.setFillType(FillType.WINDING);
            path.addRoundRect(4,8,160,104,12,10,Direction.CCW);
            expect(!canvas.quickReject(path));
            expect(canvas.clipPath(path));
            expect(canvas.getClipBounds().equals(new Rect(4,8,160,104)));
            path.reset();
            path.addCircle(80,50,20,Direction.CW);
            expect(canvas.clipOutPath(path));
            canvas.drawColor(0xff1c7894);
            path.reset();
            path.setFillType(FillType.EVEN_ODD);
            path.moveTo(8,16); path.lineTo(50,26);
            path.rQuadTo(8,-6,18,8);
            path.rCubicTo(-5,16,14,18,12,22);
            path.close();
            ink.setStyle(Paint.Style.FILL_AND_STROKE);
            ink.setColor(0xff246ace);
            ink.setStrokeWidth(3);
            canvas.drawPath(path,ink);
            ink.setAlpha(0);
            canvas.drawPath(path,ink);
            ink.setAlpha(255);
            path.reset();
            path.addRect(4,8,20,104,Direction.CW);
            path.toggleInverseFillType();
            expect(canvas.clipPath(path));
            expect(canvas.getClipBounds().equals(new Rect(20,8,160,104)));
            ink.setStyle(Paint.Style.FILL);
            canvas.drawPath(path,ink);
            path.rewind();
            path.addRect(220,150,260,180,Direction.CW);
            expect(canvas.quickReject(path));
            expect(!canvas.clipPath(path));
            canvas.drawPath(path,ink);
            canvas.restoreToCount(save);
            path.rewind();
            expect(!canvas.quickReject(10,12,14,16));
            try { canvas.drawPath(null,ink); expect(false); } catch (NullPointerException expected) {}
            try { canvas.drawPath(path,null); expect(false); } catch (NullPointerException expected) {}
            try { canvas.clipPath(null); expect(false); } catch (NullPointerException expected) {}
            try { canvas.clipOutPath(null); expect(false); } catch (NullPointerException expected) {}
            try { canvas.quickReject((Path)null); expect(false); } catch (NullPointerException expected) {}
        }
    }
    public void onCreate(Bundle saved) { super.onCreate(saved); setContentView(new Badge()); }
}

@SuppressWarnings("deprecation")
abstract class MeasureScreen extends Screen {
    void near(float a,float b,String tag) {
        if (!(Math.abs(a-b)<0.08f)) failures += tag + " milli=" + (int)(a*1000) + " ";
    }
    void sample(PathMeasure m,float distance,float x,float y,float tx,float ty) {
        float[] pt = new float[2], dir = new float[2];
        expect(m.getPosTan(distance,pt,dir),"sample");
        near(pt[0],x,"x"); near(pt[1],y,"y"); near(dir[0],tx,"tx"); near(dir[1],ty,"ty");
    }
}
class Contours extends MeasureScreen {
    void check() {
        PathMeasure m = new PathMeasure();
        float[] p = {9,3};
        expect(m.getLength()==0 && !m.isClosed() && !m.nextContour(),"default");
        expect(!m.getPosTan(5,p,null) && p[0]==9 && p[1]==3,"empty sample");
        Matrix a = new Matrix();
        a.setTranslate(8,7);
        expect(!m.getMatrix(5,a,3) && !a.isIdentity(),"empty matrix");
        Path path = new Path();
        path.moveTo(7,8); path.moveTo(1,2); path.lineTo(1,2);
        path.lineTo(4,6); path.lineTo(4,14);
        path.moveTo(10,20); path.lineTo(13,20); path.lineTo(13,24); path.close();
        m.setPath(path,false);
        expect(!m.isClosed(),"first open");
        near(m.getLength(),13,"first length");
        sample(m,-3,1,2,0.6f,0.8f);
        sample(m,2.5f,2.5f,4,0.6f,0.8f);
        sample(m,9,4,10,0,1);
        sample(m,90,4,14,0,1);
        expect(m.getPosTan(2,null,null),"optional arrays");
        expect(m.getMatrix(9,a,PathMeasure.POSITION_MATRIX_FLAG|PathMeasure.TANGENT_MATRIX_FLAG),"matrix");
        float[] points = {0,0,1,0};
        a.mapPoints(points);
        expect(points[0]==4 && points[1]==10 && points[2]==4 && points[3]==11,"mapped");
        m.getMatrix(9,a,PathMeasure.TANGENT_MATRIX_FLAG);
        a.mapPoints(points);
        expect(points[0]==-10 && points[1]==4,"rotate only");
        m.getMatrix(9,a,PathMeasure.POSITION_MATRIX_FLAG);
        a.mapPoints(points);
        expect(points[0]==-6 && points[1]==14,"position only");
        expect(m.nextContour() && m.isClosed(),"second closed");
        near(m.getLength(),12,"second length");
        sample(m,9.5f,11.5f,22,-.6f,-.8f);
        expect(!m.nextContour() && !m.isClosed() && m.getLength()==0,"exhaust");
        m.setPath(path,true);
        expect(m.isClosed(),"forced");
        near(m.getLength(),13+(float)Math.sqrt(153),"forced length");
        sample(m,m.getLength(),1,2,-.2425356f,-.9701425f);
        m.setPath(null,true);
        expect(!m.isClosed() && m.getLength()==0,"cleared");
        try { m.getMatrix(5,null,3); failures += "matrix null "; } catch (NullPointerException ok) {}
        try { m.getPosTan(2,null,new float[1]); failures += "short "; } catch (ArrayIndexOutOfBoundsException ok) {}
    }
}
class Slice extends MeasureScreen {
    void check() {
        Path p = new Path();
        p.moveTo(2,3); p.lineTo(5,3); p.lineTo(5,7);
        PathMeasure m = new PathMeasure(p,true);
        Path dst = new Path();
        dst.moveTo(0,0);
        expect(!m.getSegment(3,3,dst,true),"zero segment");
        expect(!m.getSegment(10,8,dst,false),"reversed segment");
        expect(!m.getSegment(18,19,null,false),"out of range");
        expect(m.getSegment(1,5,dst,false),"append");
        bounds(dst,0,0,5,5);
        dst.reset();
        expect(m.getSegment(3,10,dst,true),"across close");
        near(new PathMeasure(dst,false).getLength(),7,"span length");
        dst.reset();
        expect(m.getSegment(-10,20,dst,true),"pinned");
        near(new PathMeasure(dst,false).getLength(),12,"roundtrip");
        expect(m.getSegment(1,2,p,true),"source alias");
        try {m.getSegment(0,3,null,true); failures += "null destination ";} catch (NullPointerException expected) {}
    }
}
class Beziers extends MeasureScreen {
    @SuppressWarnings("deprecation")
    void check() {
        Path p = new Path();
        p.quadTo(10,10,20,0);
        p.moveTo(0,0);
        p.cubicTo(0,20,20,20,20,0);
        PathMeasure m = new PathMeasure(p,false);
        near(m.getLength(),22.956f,"quad length");
        sample(m,m.getLength()/2,10,5,1,0);
        Path dst = new Path();
        expect(m.getSegment(0,m.getLength()/2,dst,true),"quad half");
        RectF r = new RectF();
        dst.computeBounds(r,false);
        near(r.right,10,"q right");
        near(r.bottom,5,"q bottom");
        near(new PathMeasure(dst,false).getLength(),m.getLength()/2,"quad slice");
        expect(m.nextContour(),"cubic");
        near(m.getLength(),40,"cubic length");
        sample(m,m.getLength()/2,10,15,1,0);
        dst.rewind();
        expect(m.getSegment(m.getLength()/4,m.getLength()*0.75f,dst,true),"cubic half");
        near(new PathMeasure(dst,false).getLength(),20,"cubic slice");
        p.rewind();
        p.addCircle(4,5,10,Direction.CW);
        m.setPath(p,false);
        near(m.getLength(),62.832f,"circle");
        sample(m,m.getLength()/4,4,15,-1,0);
    }
}
class MetricGC extends MeasureScreen {
    final PathMeasure m = new PathMeasure();
    int count;
    void check() {
        Path p = new Path();
        p.moveTo(0,0);
        for(int i=0;i<64;i++) p.lineTo(i+1,0);
        p.moveTo(10,2); p.lineTo(10,42);
        m.setPath(p,false);
        label.setOnClickListener(v -> {
            int[] churn = new int[31000];
            churn[0] = ++count;
            if (count < 4) sample(m,31.5f,31.5f,0,1,0);
            else {
                if (count == 4) expect(m.nextContour(),"new contour");
                sample(m,20,10,22,0,1);
            }
            if (failures.equals("")) label.setText("frame " + churn[0]);
            else show();
        });
    }
}
`

let image
function dex() { return image ??= compileJava(source,26) }
function launch(t,activity) {
  const session = runtime(dex(),activity)
  t.after(() => session.guest.destroy())
  return session
}
function check(activity) {
  return t => assert.deepEqual(launch(t,activity).draw(),['pass'])
}

test('Path preserves reset fill, rewinds to WINDING and handles empty and invalid input', sdkTest, check('Fill'))
test('Path supports implicit moves, relative curve controls, closing contours and endpoint edits', sdkTest, check('Verbs'))
test('Path copies, current contour, addPath and transform overloads support aliased destinations', sdkTest, check('Transfer'))
test('Path classifies SDK rectangles, per-corner round rectangles, circles and ovals', sdkTest, check('Shapes'))
test('Path rejects concave, crossing and multiply winding polygons as convex', sdkTest, check('Polygons'))

test('compacting heap preserves owned geometry and capacity for later appends', sdkTest, t=>{
  const {draw,click} = launch(t,'SurviveGC')
  assert.deepEqual(draw(),['pass'])
  for (let i=1;i<=6;i++) assert.deepEqual(click(),['frame '+i])
})

const app = {android:{activity:'Artwork',target:35},bundle:'example.path',title:'Path'}
test('Canvas emits compact path verbs, fill, clipping and stroke on a real SDK custom View', sdkTest, t=>{
  const groups = []
  const guest = openDex(dex(),app,{
    measure:()=>0,box(){},label(){},control(){},
    operation(code,w,f) {
      if (code===21) groups.push({mode:w[0],commands:[]})
      if (code===22) groups.at(-1).commands.push([w[0],...f.slice(1,[0,3,3,5,7,1][w[0]])])
      if (code===23) groups.at(-1).draw = [w[0],w[8],w[9],f[10]]
      if (code===24) groups.at(-1).clip = [w[0],w[1]]
    },
  })
  t.after(()=>guest.destroy())
  guest.configure(phone,false)
  guest.render()
  assert.deepEqual(groups.map(g=>g.clip??g.draw),[[0,0],[0,1],[1,0xff246ace,2,3],[3,0],[3,0xff246ace,0,3],[0,0]])
  assert.deepEqual(groups[0].commands.map(([op])=>op),[1,2,4,2,4,2,4,2,4,5])
  assert.deepEqual(groups[1].commands.map(([op])=>op),[1,4,4,4,4,5])
  assert.deepEqual(groups[2].commands,[
    [1,8,16],[2,50,26],[3,58,20,68,34],[4,63,50,82,52,80,56],[5],
  ])
  assert.deepEqual(groups[3].commands,[[1,4,8],[2,20,8],[2,20,104],[2,4,104],[5]])
  assert.deepEqual(groups[4].commands,groups[3].commands)
})

test('the web Canvas bridge replays the same SDK View with original curves and fill rules', sdkTest, async t=>{
  const entry = fileURLToPath(new URL('../web/dex.ts',import.meta.url))
  const code = buildSync({entryPoints:[entry],bundle:true,format:'iife',globalName:'ui',write:false}).outputFiles[0].text
  const calls = [], errors = []
  class Outline {
    commands = []
    moveTo(...args) { this.commands.push(['M',...args]) }
    lineTo(...args) { this.commands.push(['L',...args]) }
    quadraticCurveTo(...args) { this.commands.push(['Q',...args]) }
    bezierCurveTo(...args) { this.commands.push(['C',...args]) }
    closePath() { this.commands.push(['Z']) }
    rect(...args) { this.commands.push(['R',...args]) }
    addPath(shape,transform) { this.commands.push(['add',shape.commands,transform]) }
  }
  const ctx = {
    setTransform(){}, resetTransform(){}, getTransform(){return {a:1,d:1,e:8,f:90}},
    save(){}, restore(){}, clearRect(){}, fillRect(){}, beginPath(){}, rect(){}, roundRect(){},
    arc(){},moveTo(){},lineTo(){},
    measureText(value){return {width:value.length*8}}, fillText(){},
    clip(shape,rule){ if (shape instanceof Outline) calls.push(['clip',rule,shape.commands]) },
    fill(shape,rule){ if (shape instanceof Outline) calls.push(['fill',rule,shape.commands]) },
    stroke(shape){ if (shape instanceof Outline) calls.push(['stroke',this.lineWidth,shape.commands]) },
  }
  const surface = {getContext:()=>ctx,setAttribute(){},remove(){}}
  const realm = {queueMicrotask, TextEncoder, TextDecoder, performance, setTimeout, clearTimeout,
    Path2D:Outline, document:{createElement:()=>surface}}
  const {dexActivity} = runInNewContext(code+';ui',realm)
  const session = dexActivity({
    app, device:byId.get('pixel-7'), display:phone, mount:{append(){}}, dark:false,
    ready(){},home(){},log(){},source(){},frame(){},error(message){errors.push(message)},
  },dex())
  t.after(()=>session.dispose())
  await Promise.resolve()
  assert.deepEqual(errors,[])
  assert.deepEqual(calls.map(row=>row.slice(0,2)),[
    ['clip','nonzero'],['clip','evenodd'],['fill','evenodd'],['stroke',3],
    ['clip','evenodd'],['fill','evenodd'],['clip','nonzero'],
  ])
  assert.deepEqual(calls[2][2],[['M',8,16],['L',50,26],['Q',58,20,68,34],['C',63,50,82,52,80,56],['Z']])
  assert.equal(calls[2][2],calls[3][2])
  assert.deepEqual(calls[1][2][0],['R',0,0,phone.px,phone.py])
  assert.deepEqual(calls[1][2][1][2],{a:1,d:1,e:8,f:90})
})

test('PathMeasure pins distances, skips empty contours and applies position/tangent matrix flags', sdkTest, check('Contours'))
test('PathMeasure appends partial line and closure segments and handles an aliased source', sdkTest, check('Slice'))
test('PathMeasure samples and trims Bézier contours using arc length', sdkTest, check('Beziers'))
test('PathMeasure retains contour and sample indices across collection', sdkTest, t=>{
  const {draw,click} = launch(t,'MetricGC')
  assert.deepEqual(draw(),['pass'])
  for (let i=1;i<=6;i++) assert.deepEqual(click(),['frame '+i])
})
