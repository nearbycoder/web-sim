import assert from 'node:assert/strict'
import test from 'node:test'
import { openDex } from '../runtime/android/dex.mjs'
import { byId, metrics } from '../runtime/devices.mjs'
import { compileJava, phone, sdkTest } from './dex-helpers.mjs'

// All drawing commands come from guest Java compiled with the Android SDK.
// Exercise the native-pixel drawing ABI independently of any HTML renderer.
const source = `
import android.app.Activity;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.RectF;
import android.os.Bundle;
import android.text.TextPaint;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.TextView;

@SuppressWarnings("deprecation")
abstract class Screen extends Activity {
    Paint pen = new Paint();
    class Surface extends View {
        Surface() { super(Screen.this); }
        protected void onDraw(Canvas c) {
            super.onDraw(c);
            if (!isAttachedToWindow() || !isLaidOut() || c.getWidth() != getWidth() || c.getHeight() != getHeight()
                || c.getSaveCount() != 1 || !c.isHardwareAccelerated() || c.isOpaque()) {
                c.drawText("bad canvas",1,1,pen);
                return;
            }
            paint(this,c);
        }
    }
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        FrameLayout root = new FrameLayout(this);
        root.setPadding(13,21,9,7);
        root.addView(new Surface(),300,200);
        setContentView(root);
    }
    abstract void paint(View view,Canvas c);
}

@SuppressWarnings("deprecation")
class Redraw extends Screen {
    Canvas prior;
    int frame;
    void paint(View view,Canvas c) {
        if (prior != null) {
            prior.drawColor(0xffabcdef);
            if (prior.getWidth() != 0 || prior.getHeight() != 0 || !prior.getClipBounds().isEmpty()) {
                c.drawText("retained",0,0,pen); return;
            }
        }
        prior = c;
        c.drawText("frame "+(++frame)+" at "+c.getDensity(),3.5f,17.25f,pen);
        c.setDensity(17);
        if (c.getDensity() != 17) c.drawText("density",0,0,pen);
        c.save(); c.translate(1,2); // Deliberately leave this scope open.
        if (frame == 1) {
            view.invalidate(); view.invalidate(0,0,20,20); view.postInvalidateOnAnimation();
        } else if (frame == 2) view.postInvalidate();
    }
}

@SuppressWarnings("deprecation")
class Transforms extends Screen {
    void paint(View v,Canvas c) {
        int outer = c.save();
        c.translate(10,20); c.scale(2,4);
        int inner = c.save();
        c.rotate(90,2,3);
        Matrix m = new Matrix(); c.getMatrix(m);
        float[] a = {2,3,3,3}; m.mapPoints(a);
        if (a[0]!=14 || a[1]!=32 || a[2]!=14 || a[3]!=36 || outer!=1 || inner!=2 || c.getSaveCount()!=3)
            c.drawText("pivot",0,0,pen);
        c.restoreToCount(inner);
        m.setTranslate(2,-4); c.concat(m); m.reset();
        c.skew(0.5f,0.25f);
        if (c.getMatrix().isIdentity()) c.drawText("lost",0,0,pen);
        c.setMatrix(m);
        if (!c.getMatrix().isIdentity()) c.drawText("reset",0,0,pen);
        c.scale(2,3,4,5); c.setMatrix(null); c.restore();
        if (c.getSaveCount()!=1 || !c.getMatrix().isIdentity()) c.drawText("restore",0,0,pen);
        try { c.restore(); c.drawText("underflow",0,0,pen); } catch (IllegalStateException ok) {}
        try { c.restoreToCount(0); c.drawText("zero",0,0,pen); } catch (IllegalStateException ok) {}
        c.drawText("done",0,0,pen);
    }
}

@SuppressWarnings("deprecation")
class SaveSiblings extends Screen {
    void paint(View v, Canvas c) {
        int outer = c.save();
        c.translate(5,7);
        c.clipRect(0,0,8,9);
        Matrix first = c.getMatrix();
        c.save();
        c.scale(2,3);
        c.clipRect(1,1,2,2);
        Matrix second = new Matrix();
        c.getMatrix(second);
        c.restoreToCount(outer);

        // Both save levels now inherit a different parent transform and clip.
        c.clipRect(2,3,79,88);
        c.translate(12,19);
        c.save();
        Rect clip = c.getClipBounds();
        if (clip.left != -10 || clip.top != -16 || clip.right != 67 || clip.bottom != 69)
            c.drawText("stale outer clip",0,0,pen);
        c.translate(-4,-8);
        c.save();
        Matrix current = c.getMatrix();
        clip = c.getClipBounds();
        if (clip.left != -6 || clip.top != -8 || clip.right != 71 || clip.bottom != 77)
            c.drawText("stale inner clip",0,0,pen);
        float[] point = {1,1};
        current.mapPoints(point);
        if (point[0] != 9 || point[1] != 12) c.drawText("stale transform",0,0,pen);
        first.mapPoints(point);
        if (point[0] != 14 || point[1] != 19) c.drawText("changed first",0,0,pen);
        second.mapPoints(point);
        if (point[0] != 33 || point[1] != 64) c.drawText("changed second",0,0,pen);
        c.restoreToCount(outer);
        c.drawText("done",0,0,pen);
    }
}

class Clipping extends Screen {
    boolean bounds(Canvas c,int l,int t,int r,int b) {
        Rect out = new Rect();
        return c.getClipBounds(out) && out.left == l && out.top == t && out.right == r && out.bottom == b;
    }
    void paint(View view,Canvas c) {
        boolean good = bounds(c,0,0,300,200);
        int base = c.save(); c.translate(10,20); c.scale(2,4);
        good &= c.clipRect(new RectF(2,4,52,24)) && bounds(c,2,4,52,24);
        good &= c.quickReject(-10,0,2,10) && !c.quickReject(new RectF(2,4,3,5));
        good &= c.clipOutRect(new Rect(2,4,12,24)) && bounds(c,12,4,52,24);
        good &= c.quickReject(2,4,9,10);
        c.save();
        good &= !c.clipRect(0,0,2,2) && c.getClipBounds().isEmpty();
        c.drawText("clipped out",0,0,pen);
        c.restore();
        good &= bounds(c,12,4,52,24);
        c.drawLine(12,4,52,24,pen);
        good &= !c.clipOutRect(12,4,52,24);
        c.drawRect(1,1,240,140,pen);
        c.restoreToCount(base);
        good &= bounds(c,0,0,300,200);
        c.drawText(good ? "ok" : "bad clip",0,0,pen);
    }
}

class Shapes extends Screen {
    void paint(View v,Canvas c) {
        c.drawColor(0x7f000102); c.drawRGB(10,20,30); c.drawARGB(85,40,50,60);
        pen.setARGB(127,18,52,86); pen.setStyle(Paint.Style.STROKE);
        pen.setStrokeWidth(3.5f); pen.setStrokeMiter(6);
        pen.setStrokeCap(Paint.Cap.ROUND); pen.setStrokeJoin(Paint.Join.BEVEL);
        c.drawPaint(pen);
        RectF r = new RectF(1.5f,2.25f,17.5f,19.75f);
        c.drawRect(r,pen); c.drawRect(new Rect(4,5,22,23),pen);
        c.drawRect(-4,-5,3,7,pen);
        c.drawRoundRect(r,0.5f,1.5f,pen); c.drawRoundRect(1,2,3,4,5,6,pen);
        c.drawCircle(12.5f,-3.25f,4.5f,pen);
        c.drawOval(r,pen); c.drawOval(7,8,9,10,pen);
        c.drawArc(r,30,-90,true,pen); c.drawArc(1,2,30,40,-5,180,false,pen);
        c.drawLine(-1,0,25,27.25f,pen);
        c.drawLines(new float[]{99,98,1,2,4,5,6,7,8,9,90},2,8,pen);
        c.drawLines(new float[]{20,21,22,23},pen);
        c.drawPoint(7.75f,9,pen);
        c.drawPoints(new float[]{99,98,8,7,6,5},2,4,pen);
        c.drawPoints(new float[]{3,2},pen);
        try { c.drawPoints(new float[3],1,4,pen); c.drawText("range",0,0,pen); }
        catch (IndexOutOfBoundsException ok) {}
        pen.setAlpha(0); c.drawRect(0,0,1,1,pen);
    }
}

class Typography extends Screen {
    void paint(View v,Canvas c) {
        TextPaint p = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        p.setColor(0x884411cc); p.setTextSize(19.5f); p.setTextAlign(Paint.Align.RIGHT);
        p.setTextScaleX(1.25f); p.setTextSkewX(-0.25f); p.setFakeBoldText(true);
        p.setUnderlineText(true); p.setStrikeThruText(true);
        p.setLetterSpacing(0.125f); p.setWordSpacing(2.5f);
        p.setShadowLayer(3.25f,1.5f,-2,0x66223344);
        c.drawText("full",5.5f,21.25f,p);
        c.drawText("a🚀z",1,3,11,22,p);
        c.drawText(new char[]{'!', 'A', 'Ω', '?'},1,2,17,33,p);
        p.clearShadowLayer(); p.setColor(0xff223344);
        c.drawText((CharSequence)new StringBuilder("xabc!"),1,4,23,44,p);
    }
}

class Layers extends Activity {
    Paint ink = new Paint();
    StringBuilder order;
    void note(Canvas c,String name) {
        order.append("|").append(name);
        c.drawText(name,0,0,ink);
    }
    class Tile extends View {
        String name;
        Tile(Context context,String id) { super(context); name=id; }
        protected void onDraw(Canvas c) { note(c,name); }
    }
    class Group extends FrameLayout {
        final String prefix;
        boolean allow = true;
        Group(String name) { super(Layers.this); prefix=name; setWillNotDraw(false); }
        protected void onDraw(Canvas c) {
            if (prefix.length() == 0) order = new StringBuilder("guest");
            note(c,prefix+"base");
        }
        protected void dispatchDraw(Canvas c) {
            int depth = c.save();
            note(c,prefix+"before");
            if (allow) super.dispatchDraw(c);
            if (c.getSaveCount() != depth+1 || c.getWidth() != getWidth() || c.getHeight() != getHeight())
                note(c,"parent scope lost");
            c.translate(1,2);
            note(c,prefix+"after");
            c.restoreToCount(depth);
            if (prefix.length() == 0) c.drawText(order.toString(),0,10,ink);
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Group root = new Group(""), nested = new Group("inner ");
        root.setPadding(8,12,0,0);
        nested.setPadding(6,7,0,0);
        root.addView(new Tile(this,"one"),65,50);
        TextView plain = new TextView(this);
        plain.setText("stock");
        root.addView(plain,200,70);
        nested.addView(new Tile(this,"middle"),35,25);
        root.addView(nested,100,80);
        Tile hidden = new Tile(this,"hidden"); hidden.setVisibility(View.INVISIBLE);
        root.addView(hidden,65,50);
        Tile silent = new Tile(this,"silent"); silent.setWillNotDraw(true);
        root.addView(silent,65,50);
        root.addView(new Tile(this,"two"),65,50);
        root.setOnClickListener(v -> { root.allow = !root.allow; root.invalidate(); });
        setContentView(root);
    }
}

class Siblings extends Activity {
    Canvas stale;
    Paint p = new Paint();
    class Dirty extends View {
        Dirty() { super(Siblings.this); }
        protected void onDraw(Canvas c) {
            stale = c;
            c.save(); c.translate(8,9); c.clipRect(0,0,10,10);
            c.drawText("left",1,2,p);
        }
    }
    class Clean extends View {
        Clean() { super(Siblings.this); }
        protected void onDraw(Canvas c) {
            stale.save(); stale.scale(4,5); stale.drawColor(0xff654321); stale.restore();
            Rect r = c.getClipBounds();
            if (c.getSaveCount() != 1 || r.left != 0 || r.top != 0 || r.right != 80 || r.bottom != 60)
                c.drawText("leak",0,0,p);
            c.drawText("right",1,2,p);
            new View(Siblings.this).postInvalidateOnAnimation();
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout root = new FrameLayout(this);
        root.addView(new Dirty(),70,50);
        root.addView(new Clean(),80,60);
        setContentView(root);
    }
}

class Replay extends Activity {
    Paint pen = new Paint();
    StringBuilder order;
    int attempts;
    void note(Canvas c,String name) {
        order.append("|").append(name);
        c.drawText(name,0,0,pen);
    }
    class Leaf extends View {
        String name;
        Leaf(String value) { super(Replay.this); name=value; }
        protected void onDraw(Canvas c) {
            note(c,name);
            if ("first".equals(name) && ++attempts == 1) throw new IllegalArgumentException("caught");
        }
    }
    class Inner extends FrameLayout {
        Inner() { super(Replay.this); }
        protected void dispatchDraw(Canvas c) {
            int depth = c.save();
            try { super.dispatchDraw(c); }
            finally { c.restoreToCount(depth); note(c,"finally"); }
        }
    }
    class Outer extends FrameLayout {
        Outer() { super(Replay.this); }
        protected void dispatchDraw(Canvas c) {
            attempts = 0;
            order = new StringBuilder("guest");
            try { super.dispatchDraw(c); note(c,"missed"); }
            catch (IllegalArgumentException e) { note(c,e.getMessage()); }
            super.dispatchDraw(c);
            note(c,"repeat");
            super.dispatchDraw(c);
            c.drawText(order.toString(),1,2,pen);
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Inner inner = new Inner();
        inner.addView(new Leaf("first"),70,40);
        Leaf gone = new Leaf("gone"); gone.setVisibility(View.GONE);
        inner.addView(gone,70,40);
        inner.addView(new Leaf("second"),70,40);
        Outer outer = new Outer();
        outer.addView(inner,200,150);
        outer.addView(new Leaf("last"),70,50);
        setContentView(outer);
    }
}

class Absent extends Screen {
    void paint(View v,Canvas c) {
        Canvas detached = new Canvas();
        detached.save(); detached.translate(30,40); detached.drawColor(0xff123456); detached.restore();
        if (detached.getWidth() != 0 || detached.getHeight() != 0 || detached.clipRect(0,0,2,3))
            c.drawText("detached",1,1,pen);
        c.drawText("attached",1,2,pen);
    }
}
`

let dex
function open(t,activity,withCanvas=true) {
  const commands = [], painted = []
  const host = {
    measure:(text,size)=>text.length*size/2, box(){}, label:text=>painted.push(text), control(){},
  }
  if (withCanvas) host.operation = (code,words,scalars,label)=>{
    // Each callback borrows the same record. Snapshot both views before
    // the next command overwrites their shared backing bytes.
    assert.equal(words.length,26)
    assert.equal(scalars.length,26)
    assert.equal(scalars.byteOffset,words.byteOffset)
    assert.equal(scalars.buffer,words.buffer)
    commands.push({code,words:[...words],scalars:[...scalars],label})
    if (code === 12) painted.push(label)
  }
  const guest = openDex(dex ??= compileJava(source),{
    android:{activity,target:35},bundle:'example.drawing',title:'Canvas',
  },host)
  t.after(()=>guest.close())
  guest.configure(phone,false)
  function draw() {
    commands.length = painted.length = 0
    guest.render()
    return commands.slice()
  }
  return {guest,draw,painted}
}

const labels = commands=>commands.filter(c=>c.code===12).map(c=>c.label)
const codes = commands=>commands.map(c=>c.code)
const geometry = (commands,code,n)=>commands.filter(c=>c.code===code).map(c=>c.scalars.slice(0,n))

test('onDraw receives raw widget pixels and coalesces invalidations into the next active frame',sdkTest,t=>{
  const {guest,draw} = open(t,'Redraw')
  const top = Math.round(phone.top*phone.py/phone.height)
  const first = draw()
  assert.deepEqual(codes(first),[0,12,1,4,2,3])
  assert.deepEqual(first[0].words.slice(0,4),[13,top+21,300,200])
  assert.deepEqual(labels(first),['frame 1 at '+phone.dpi])
  assert.deepEqual(geometry(first,12,2),[[3.5,17.25]])
  assert.equal(guest.frameDelay(),1)
  guest.suspend(true)
  assert.equal(guest.frameDelay(),0)
  assert.equal(guest.frame(10),false)
  guest.suspend(false)
  assert.equal(guest.frame(11),true)
  const second = draw()
  assert.deepEqual(codes(second),codes(first))
  assert.deepEqual(labels(second),['frame 2 at '+phone.dpi])
  assert.equal(guest.frameDelay(),1)
  assert.equal(guest.frame(19),true)
  assert.deepEqual(labels(draw()),['frame 3 at '+phone.dpi])
  assert.equal(guest.frameDelay(),0)
  assert.equal(guest.frame(27),false)
  const panel = metrics(byId.get('galaxy-z-trifold'),true)
  guest.configure(panel,true)
  const unfolded = draw()
  assert.deepEqual(labels(unfolded),['frame 1 at '+panel.dpi])
  const left = Math.round(panel.left*panel.px/panel.width)
  const inset = panel.exact?.top ?? Math.round(panel.top*panel.py/panel.height)
  assert.deepEqual(unfolded[0].words.slice(0,4),[left+13,inset+21,300,200])
})

test('Canvas state tracks the complete transform, nested save counts and catchable restore underflow',sdkTest,t=>{
  const commands = open(t,'Transforms').draw()
  assert.deepEqual(labels(commands),['done'])
  assert.deepEqual(codes(commands),[0,1,4,4,1,4,2,4,4,4,4,4,2,12,3])
  assert.deepEqual(geometry(commands,4,6),[
    [1,0,0,1,10,20], [2,0,0,4,10,20], [0,4,-2,0,20,24],
    [2,0,0,4,14,4], [2,1,1,4,14,4], [1,0,0,1,0,0],
    [2,0,0,3,-4,-10], [1,0,0,1,0,0],
  ])
})

test('sibling Canvas saves copy the current clip and transform without mutating retained matrices',sdkTest,t=>{
  const commands = open(t,'SaveSiblings').draw()
  assert.deepEqual(labels(commands),['done'])
  assert.deepEqual(codes(commands),[0,1,4,5,1,4,5,2,2,5,4,1,4,1,2,2,12,3])
  assert.deepEqual(geometry(commands,4,6),[
    [1,0,0,1,5,7], [2,0,0,3,5,7], [1,0,0,1,12,19], [1,0,0,1,8,11],
  ])
})

test('Canvas queries local clip bounds while the host receives transformed clip operations',sdkTest,t=>{
  const commands = open(t,'Clipping').draw()
  assert.deepEqual(labels(commands),['ok'])
  assert.deepEqual(codes(commands),[0,1,4,4,5,14,1,5,2,10,5,2,12,3])
  assert.deepEqual(geometry(commands,5,4),[[2,4,52,24],[0,0,0,0],[0,0,0,0]])
  assert.deepEqual(geometry(commands,14,4),[[2,4,12,24]])
  assert.deepEqual(geometry(commands,10,4),[[12,4,52,24]])
})

test('Canvas emits ARGB, raw shape coordinates, style, stroke and bounded coordinate array slices',sdkTest,t=>{
  const commands = open(t,'Shapes').draw()
  assert.deepEqual(codes(commands),[0,6,6,6,6,7,7,7,8,8,9,11,11,15,15,10,10,10,10,13,13,13,13,3])
  assert.deepEqual(commands.filter(c=>c.code===6).map(c=>c.words[8]),[0x7f000102,0xff0a141e,0x5528323c,0x7f123456])
  const r = [1.5,2.25,17.5,19.75]
  assert.deepEqual(geometry(commands,7,4),[r,[4,5,22,23],[-4,-5,3,7]])
  assert.deepEqual(geometry(commands,8,6),[[...r,0.5,1.5],[1,2,3,4,5,6]])
  assert.deepEqual(geometry(commands,9,3),[[12.5,-3.25,4.5]])
  assert.deepEqual(geometry(commands,11,4),[r,[7,8,9,10]])
  assert.deepEqual(geometry(commands,15,6),[[...r,30,-90],[1,2,30,40,-5,180]])
  assert.deepEqual(commands.filter(c=>c.code===15).map(c=>c.words[6]),[1,0])
  assert.deepEqual(geometry(commands,10,4),[[-1,0,25,27.25],[1,2,4,5],[6,7,8,9],[20,21,22,23]])
  assert.deepEqual(geometry(commands,13,2),[[7.75,9],[8,7],[6,5],[3,2]])
  for (const {words,scalars} of commands.slice(4,-1)) {
    assert.deepEqual(words.slice(8,10),[0x7f123456,1])
    assert.deepEqual(scalars.slice(10,12),[3.5,6])
    assert.deepEqual(words.slice(12,14),[1,2])
  }
})

test('TextPaint preserves UTF-16 slices, baseline, styling, spacing and shadow state',sdkTest,t=>{
  const commands = open(t,'Typography').draw()
  assert.deepEqual(labels(commands),['full','🚀','AΩ','abc'])
  assert.deepEqual(geometry(commands,12,2),[[5.5,21.25],[11,22],[17,33],[23,44]])
  for (const {words,scalars} of commands.slice(1,4)) {
    assert.equal(words[8],0x884411cc)
    assert.equal(scalars[14],19.5)
    assert.equal(words[15],2)
    assert.deepEqual(scalars.slice(16,18),[1.25,-0.25])
    assert.equal(words[18],1)
    assert.equal(words[19]&57,57)
    assert.deepEqual(scalars.slice(20,22),[0.125,2.5])
    assert.equal(words[22],0x66223344)
    assert.deepEqual(scalars.slice(23),[3.25,1.5,-2])
  }
  assert.equal(commands[4].words[8],0xff223344)
  assert.equal(commands[4].scalars[23],0)
})

test('dispatchDraw surrounds visible children in sibling order and can suppress their entire pass',sdkTest,t=>{
  const {guest,draw,painted} = open(t,'Layers')
  const all = ['base','before','one','inner base','inner before','middle','inner after','two','after']
  const alone = ['base','before','after']
  // Check both the host command order and the independently recorded trace
  // from inside the guest, before the outer dispatchDraw returns.
  const trace = order=>[...order,['guest',...order].join('|')]
  const initial = draw()
  guest.pointer(0,200,400); guest.pointer(1,200,400)
  assert.deepEqual(labels(draw()),trace(alone))
  assert.deepEqual(painted,trace(alone))
  guest.pointer(0,200,400); guest.pointer(1,200,400)
  assert.deepEqual(labels(initial),trace(all))
  assert.deepEqual(geometry(initial,4,6),[[1,0,0,1,1,2],[1,0,0,1,1,2]])
  assert.deepEqual(labels(draw()),trace(all))
  const mixed = trace(all)
  mixed.splice(3,0,'stock')
  assert.deepEqual(painted,mixed)
})

test('unfinished saves and retained canvases cannot leak drawing into sibling views',sdkTest,t=>{
  const {guest,draw} = open(t,'Siblings')
  const commands = draw()
  assert.deepEqual(codes(commands),[0,1,4,5,12,2,3,0,12,3])
  assert.deepEqual(labels(commands),['left','right'])
  assert.deepEqual(commands.filter(c=>c.code===0).map(c=>c.words.slice(2,4)),[[70,50],[80,60]])
  assert.equal(guest.frameDelay(),0)
})

test('a thrown child skips siblings, unwinds a nested canvas and can be drawn twice after catch',sdkTest,t=>{
  const {draw} = open(t,'Replay')
  const pass = ['first','second','finally','last']
  const order = ['first','finally','caught',...pass,'repeat',...pass]
  for (let i=0;i<2;i++) {
    const commands = draw()
    assert.deepEqual(labels(commands),[...order,['guest',...order].join('|')])
    const switches = codes(commands).filter(code=>code===16 || code===17)
    assert.deepEqual(switches,[16,16,17,17,16,16,17,17,16,16,17,17])
  }
})

test('repeated drawing survives guest heap collections without stale canvas or clip state',sdkTest,t=>{
  const {draw} = open(t,'Redraw')
  // Each callback creates a fresh Canvas, clip and saved transform. This
  // crosses the guest's 512-object threshold more than once.
  for (let i=1;i<=240;i++) {
    const frame = draw()
    assert.deepEqual(codes(frame),[0,12,1,4,2,3])
    assert.deepEqual(labels(frame),['frame '+i+' at '+phone.dpi])
  }
})

test('only attached drawing is emitted, and an absent Canvas host is reported explicitly',sdkTest,t=>{
  const commands = open(t,'Absent').draw()
  assert.deepEqual(codes(commands),[0,12,3])
  assert.deepEqual(labels(commands),['attached'])
  assert.throws(()=>open(t,'Absent',false).draw(),/Canvas host/)
})
