import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { byId } from '../runtime/devices.mjs'
import { openDex } from '../runtime/android/dex.mjs'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

const source = `
import android.app.Activity;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.Point;
import android.graphics.Rect;
import android.os.Bundle;
import android.view.DragEvent;
import android.view.GestureDetector;
import android.view.MotionEvent;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.TextView;

@SuppressWarnings("deprecation")
abstract class Screen extends Activity {
    FrameLayout root, pane;
    TextView report;
    String log = "";
    FrameLayout.LayoutParams place(int x,int y,int w,int h) {
        FrameLayout.LayoutParams p = new FrameLayout.LayoutParams(w,h);
        p.leftMargin=x; p.topMargin=y;
        return p;
    }
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().setDecorFitsSystemWindows(false);
        root = new FrameLayout(this);
        pane = makePane();
        root.addView(pane,place(100,120,300,200));
        report = new TextView(this);
        root.addView(report,place(0,800,1000,180));
        install();
        setContentView(root);
    }
    FrameLayout makePane() { return new FrameLayout(this); }
    abstract void install();
    void expect(boolean good,String key) { if (!good) log += key + "/"; }
    String rect(Rect r) { return r.left + "," + r.top + "," + r.right + "," + r.bottom; }
    boolean point(Matrix m,float x,float y,float a,float b) {
        float[] pair = {x,y};
        m.mapPoints(pair);
        return Math.abs(pair[0]-a)<.001f && Math.abs(pair[1]-b)<.001f;
    }
    void zoom(View child) {
        pane.setPivotX(0); pane.setPivotY(0);
        pane.setScaleX(2); pane.setScaleY(2);
        pane.setTranslationX(6); pane.setTranslationY(-4);
        pane.setAlpha(.5f); pane.scrollTo(10,8);
        child.setPivotX(0); child.setPivotY(0);
        child.setScaleX(1.5f); child.setAlpha(.25f);
        child.setTranslationX(3); child.setTranslationY(2);
        child.scrollTo(4,5);
        pane.addView(child,place(40,30,60,40));
    }
}
class Properties extends Screen {
    void install() {
        View v = new View(this);
        expect(!v.isPivotSet() && v.getAlpha()==1 && v.getScaleX()==1 && v.getScaleY()==1 &&
            v.getRotation()==0 && v.getTranslationX()==0 && v.getTranslationY()==0 && v.getMatrix().isIdentity(),"default");
        v.setRotationX(0); v.setRotationY(-0f); v.setCameraDistance(1234);
        expect(v.getRotationX()==0 && v.getRotationY()==0 && v.getCameraDistance()==1234,"camera");
        v.layout(9,11,109,71);
        expect(v.getPivotX()==50 && v.getPivotY()==30,"auto");
        v.setRotation(90); v.setScaleX(2); v.setScaleY(0.5f);
        v.setX(13.5f); v.setY(6);
        expect(v.getLeft()==9 && v.getTop()==11 && v.getX()==13.5f && v.getY()==6 &&
            v.getTranslationX()==4.5f && v.getTranslationY()==-5 && v.getRotation()==90,"translation");
        expect(point(v.getMatrix(),52,34,52.5f,29),"pivot");
        v.getMatrix().reset();
        expect(point(v.getMatrix(),52,34,52.5f,29),"matrix copy");
        v.setPivotX(0); v.setPivotY(0);
        expect(v.isPivotSet() && point(v.getMatrix(),2,4,2.5f,-1),"explicit");
        v.layout(9,11,89,111);
        expect(v.getPivotX()==0 && v.getPivotY()==0 && point(v.getMatrix(),2,4,2.5f,-1),"fixed");
        v.resetPivot();
        expect(!v.isPivotSet() && v.getPivotX()==40 && v.getPivotY()==50 && point(v.getMatrix(),42,54,42.5f,49),"reset");
        v.layout(9,11,29,91);
        expect(point(v.getMatrix(),12,44,12.5f,39),"resize");
        v.setScaleX(1); v.setScaleY(1); v.setRotation(0); v.setTranslationX(0); v.setTranslationY(0);
        expect(v.getMatrix().isIdentity() && v.getX()==9 && v.getY()==11,"identity");
        report.setText(log+"done");
    }
}
class Coordinates extends Screen {
    void install() {
        View child = new View(this);
        zoom(child);
        child.setContentDescription("target");
        child.setOnClickListener(v -> {
            pane.setScaleX(3);
            pane.scrollBy(4,-2);
            v.setTranslationY(12);
        });
        root.getViewTreeObserver().addOnGlobalLayoutListener(() -> {
            int[] p = new int[2];
            Point offset = new Point();
            Rect hit = new Rect(), global = new Rect(), local = new Rect(), draw = new Rect();
            child.getLocationInWindow(p); child.getHitRect(hit); child.getDrawingRect(draw);
            if (!child.getGlobalVisibleRect(global,offset) || !child.getLocalVisibleRect(local)) {
                report.setText("hidden"); return;
            }
            if (pane.getScaleX()==2) {
                Matrix m = new Matrix();
                m.setTranslate(5,9); child.transformMatrixToGlobal(m);
                expect(point(m,1,2,180,177),"global");
                m.setTranslate(3,4); child.transformMatrixToLocal(m);
                expect(point(m,178,174,3,7),"inverse");
            }
            report.setText(log + p[0]+","+p[1]+"/"+rect(global)+"/"+offset.x+","+offset.y+"/"+
                rect(local)+"/"+rect(draw)+"/"+rect(hit));
        });
    }
}
class Touch extends Screen {
    void install() {
        View child = new View(this);
        zoom(child);
        child.setOnTouchListener((v,e) -> {
            log += e.getAction()+":"+Math.round(2*e.getX())+","+Math.round(2*e.getY(0))+
                ":"+(int)e.getRawX()+","+(int)e.getRawY()+"/";
            report.setText(log);
            return true;
        });
        report.setText("start");
    }
}
class Corner extends Screen {
    void install() {
        View child = new View(this);
        child.setRotation(45);
        child.setContentDescription("square");
        pane.addView(child,place(50,40,100,100));
        child.setOnClickListener(v -> {
            child.setRotation(0);
            child.setScaleX(-1);
            child.setTranslationX(150);
            report.setText("mirror");
            child.setOnTouchListener((target,e) -> {
                if (e.getAction()==MotionEvent.ACTION_UP) {
                    report.setText((int)e.getX()+","+(int)e.getY());
                    child.setRotation(45); child.setScaleY(0);
                }
                return true;
            });
        });
        report.setText("rotated");
    }
}
class Clipped extends Screen {
    void install() {
        pane.setPadding(20,10,10,10);
        pane.setPivotX(0); pane.setPivotY(0);
        pane.setRotation(90);
        pane.setTranslationX(250); pane.setTranslationY(40);
        View child = new View(this);
        child.setTranslationX(-15); child.setTranslationY(-10);
        pane.addView(child,place(0,0,100,80));
        child.setContentDescription("inside");
        child.setOnClickListener(v -> pane.setClipToPadding(false));
        child.setOnTouchListener((v,e) -> {
            log = (int)e.getX()+","+(int)e.getY()+"/";
            return false;
        });
        root.getViewTreeObserver().addOnGlobalLayoutListener(() -> {
            Rect b = new Rect();
            report.setText(log + (child.getLocalVisibleRect(b) ? rect(b) : "invisible"));
        });
    }
}
class Scroll extends Screen {
    void install() {
        View child = new View(this);
        zoom(child);
        GestureDetector detector = new GestureDetector(this,new GestureDetector.SimpleOnGestureListener() {
            public boolean onDown(MotionEvent e) { return true; }
            public boolean onScroll(MotionEvent a, MotionEvent b, float dx, float dy) {
                log += Math.round(dx*2)+","+Math.round(dy*2)+"/";
                report.setText(log);
                return true;
            }
        });
        child.setOnTouchListener((v,e) -> detector.onTouchEvent(e));
        report.setText("ready");
    }
}
class Drag extends Screen {
    void install() {
        View child = new View(this);
        zoom(child);
        View source = new View(this);
        root.addView(source,place(20,650,80,80));
        source.setOnTouchListener((v,e) -> {
            if (e.getAction()==MotionEvent.ACTION_DOWN) {
                v.startDragAndDrop(android.content.ClipData.newPlainText("title","text"),
                    new View.DragShadowBuilder(v),null,0);
            }
            return true;
        });
        child.setOnDragListener((v,e) -> {
            if (e.getAction()==DragEvent.ACTION_DROP) report.setText(Math.round(2*e.getX())+","+Math.round(2*e.getY()));
            return true;
        });
        report.setText("ready");
    }
}
@SuppressWarnings("deprecation")
class Draw extends Screen {
    class Group extends FrameLayout {
        Group(Context context) { super(context); }
        protected void dispatchDraw(Canvas c) {
            c.translate(7,9);
            super.dispatchDraw(c);
            c.translate(5,0);
            drawChild(c,getChildAt(0),getDrawingTime());
            c.translate(-5,0);
            Paint p = new Paint(); p.setColor(0xff345678);
            c.drawRect(12,15,16,18,p);
        }
    }
    class Tile extends View {
        Tile(Context context) { super(context); }
        protected void onDraw(Canvas c) {
            String bounds = rect(c.getClipBounds());
            if (!bounds.equals("4,5,64,45")) report.setText("bad "+bounds);
            Paint p = new Paint(); p.setColor(0xff234567);
            c.drawRect(6,8,20,19,p);
            c.setMatrix(null); c.drawRect(2,3,5,8,p);
            Bitmap icon = Bitmap.createBitmap(16,16,Bitmap.Config.ARGB_8888);
            Canvas off = new Canvas(icon);
            // Interleave absolute matrix runs on the two canvases. The
            // bitmap must keep its own transform across panel operations.
            off.translate(7,5);
            off.translate(-3,-3);
            c.translate(1,1);
            c.translate(-1,-1);
            off.translate(-2,1);
            off.drawRect(1,1,3,4,p);
            off.save();
            off.translate(3,4);
            off.translate(5,3);
            off.drawRect(1,1,3,4,p);
            off.restore();
            off.drawRect(1,1,3,4,p);
        }
    }
    FrameLayout makePane() { return new Group(this); }
    void install() {
        Tile tile = new Tile(this);
        zoom(tile);
        tile.setBackgroundColor(0xff123456);
        report.setBackgroundColor(0xff456789);
        report.setText("ok");
    }
}
class Fractional extends Screen {
    void install() {
        View child = new View(this);
        zoom(child);
        child.setTranslationX(3.375f); child.setTranslationY(1.875f);
        child.setBackgroundColor(0xff977534);
        child.setContentDescription("fraction");
        child.setOnClickListener(v -> {
            v.setTranslationX(3.5f);
            v.setAlpha(1);
            pane.setAlpha(1);
        });
        root.getViewTreeObserver().addOnGlobalLayoutListener(() -> {
            Rect b = new Rect(); int[] loc = new int[2]; child.getLocationOnScreen(loc);
            String s = loc[0]+","+loc[1]+"/";
            if (child.getGlobalVisibleRect(b)) s += rect(b)+"/";
            if (child.getLocalVisibleRect(b)) s += rect(b);
            report.setText(s);
        });
    }
}
class Perspective extends Screen {
    void install() { pane.setRotationY(45); }
}
`

let image
function dex() { return image ??= compileJava(source,26) }
function launch(t,activity) {
  const session = runtime(dex(),activity)
  t.after(() => session.guest.destroy())
  return session
}
function bounds(controls) { return controls.map(c=>[c.label,c.x,c.y,c.w,c.h]) }

test('View matrices use implicit or explicit pivots, signed translations and rotation after scale',sdkTest,t=>{
  assert.deepEqual(launch(t,'Properties').draw(),['done'])
})

test('nested scales project matrix queries, parent scrolling, hit rects and accessibility frames',sdkTest,t=>{
  const {draw,click,controls} = launch(t,'Coordinates')
  assert.deepEqual(draw(),['172,164/172,164,352,244/160,154/4,5,64,45/4,5,64,45/43,32,133,72'])
  assert.deepEqual(bounds(controls),[['target',172,164,180,80]])
  assert.deepEqual(click(),['193,188/193,188,463,268/175,178/4,5,64,45/4,5,64,45/43,42,133,82'])
  assert.deepEqual(bounds(controls),[['target',193,188,270,80]])
})

test('captured MotionEvents preserve fractional local pixels outside a zoomed, scrolled child',sdkTest,t=>{
  const {draw,guest} = launch(t,'Touch')
  assert.deepEqual(draw(),['start'])
  assert.equal(guest.pointer(0,145,153),false)
  assert.equal(guest.pointer(0,178,165),true)
  assert.equal(guest.pointer(2,355,263),true)
  assert.equal(guest.pointer(1,169,161),true)
  assert.deepEqual(draw(),['0:4,1:178,165/2:122,99:355,263/1:-2,-3:169,161/'])
})

test('hit tests exclude rotated corners, reflect mirrored coordinates and reject singular views',sdkTest,t=>{
  const {draw,guest,click,controls} = launch(t,'Corner')
  assert.deepEqual(draw(),['rotated'])
  assert.deepEqual(bounds(controls),[['square',129,139,142,142]])
  assert.equal(guest.pointer(0,134,144),false)
  assert.deepEqual(click(),['mirror'])
  assert.deepEqual(bounds(controls),[['square',300,160,100,100]])
  assert.equal(guest.pointer(0,322,182),true)
  guest.pointer(1,322,182)
  assert.deepEqual(draw(),['78,22'])
  assert.deepEqual(controls,[])
  assert.equal(guest.pointer(0,322,182),false)
})

test('rotated parent padding clips both hit tests and child-local visibility',sdkTest,t=>{
  const {draw,guest,controls} = launch(t,'Clipped')
  assert.deepEqual(draw(),['15,10,100,80'])
  assert.deepEqual(bounds(controls),[['inside',270,180,70,85]])
  assert.equal(guest.pointer(0,345,170),false)
  assert.equal(guest.pointer(0,330,200),true)
  guest.pointer(1,330,200)
  assert.deepEqual(draw(),['35,20/0,0,100,80'])
  assert.deepEqual(bounds(controls),[['inside',270,165,80,100]])
  assert.equal(guest.pointer(0,345,170),true)
  guest.pointer(3,345,170)
})

test('GestureDetector forwards subpixel scroll deltas after projection',sdkTest,t=>{
  const {draw,guest} = launch(t,'Scroll')
  assert.deepEqual(draw(),['ready'])
  guest.pointer(0,178,165)
  guest.pointer(2,304,240)
  guest.pointer(2,307,239)
  guest.pointer(3,307,239)
  assert.deepEqual(draw(),['-84,-75/-2,1/'])
})

test('drop coordinates use the inverse transform of the receiving view',sdkTest,t=>{
  const {draw,guest} = launch(t,'Drag')
  assert.deepEqual(draw(),['ready'])
  guest.pointer(0,40,675)
  guest.pointer(2,178,165)
  guest.pointer(1,178,165)
  assert.deepEqual(draw(),['4,1'])
})

// Evaluate the production Canvas adapter in a JS realm. This context
// tracks the actual device-space transforms, clip paths and alpha reaching
// the canvas, without depending on a browser, font engine or rasterizer.
function surface() {
  let matrix = [1,0,0,1,0,0], path
  const stack = [], fills = [], clips = []
  const layer = {setAttribute(){},remove(){},getContext(){return ctx}}
  const ctx = {
    canvas:layer, stack, fills, clips, globalAlpha:1,
    save(){ stack.push([matrix,this.globalAlpha,this.fillStyle]) },
    restore(){ assert.ok(stack.length); [matrix,this.globalAlpha,this.fillStyle]=stack.pop() },
    getTransform(){return matrix},
    setTransform(...args){matrix=args.length===1 ? args[0] : args},
    resetTransform(){matrix=[1,0,0,1,0,0]},
    transform(a,b,c,d,x,y){
      const [u,v,r,s,tx,ty] = matrix
      matrix=[u*a+r*b,v*a+s*b,u*c+r*d,v*c+s*d,u*x+r*y+tx,v*x+s*y+ty]
    },
    translate(x,y){this.transform(1,0,0,1,x,y)},
    scale(x,y){this.transform(x,0,0,y,0,0)},
    beginPath(){path=undefined},
    rect(x,y,w,h){
      const [a,b,c,d,tx,ty] = matrix
      path=[a*x+c*y+tx,b*x+d*y+ty,a*w+c*h,b*w+d*h].map(Math.round)
    },
    clip(){if(path) clips.push(path)},
    fill(){if(path) fills.push([this.fillStyle,this.globalAlpha,...path])},
    fillRect(...args){this.rect(...args);this.fill()},
    closePath(){},roundRect(){},arc(){},moveTo(){},lineTo(){},stroke(){},clearRect(){},
    measureText(value){return {width:value.length*8}}, fillText(){},
  }
  return layer
}

test('browser Canvas composes nested dispatchDraw once, restores siblings and isolates mutable bitmaps',sdkTest,async t=>{
  const entry = fileURLToPath(new URL('../web/dex.ts',import.meta.url))
  const output = buildSync({entryPoints:[entry],bundle:true,format:'iife',globalName:'ui',write:false}).outputFiles[0]
  const layers = [], errors = []
  function createElement() {
    const layer=surface()
    layers.push(layer.getContext())
    return layer
  }
  const {dexActivity}=runInNewContext(output.text+';ui',{document:{createElement},
    queueMicrotask,TextEncoder,TextDecoder,performance,setTimeout,clearTimeout})
  const session = dexActivity({
    app:{android:{activity:'Draw',target:35},bundle:'example.projection',title:'Draw'},
    device:byId.get('pixel-7'),display:phone,dark:false,mount:{append(){}},
    ready(){},home(){},log(){},source(){},frame(){},error(message){errors.push(message)},
  },dex())
  t.after(()=>session.dispose())
  await Promise.resolve()
  assert.deepEqual(errors,[])
  assert.deepEqual([...session.inspect().text],['ok'])
  const [panel,image] = layers
  assert.equal(panel.stack.length,0)
  assert.equal(panel.globalAlpha,1)
  assert.ok(panel.clips.some(b=>b.join()==='186,182,180,80'))
  assert.deepEqual(panel.fills.filter(([color])=>['#123456ff','#234567ff','#345678ff','#456789ff'].includes(color)),[
    ['#123456ff',.125,186,182,180,80], // stock background, parent dispatch translation
    ['#234567ff',.125,192,188,42,22], // child scroll
    ['#234567ff',.125,192,188,9,10],  // setMatrix(null) resets only the local Canvas
    ['#123456ff',.125,196,182,180,80], // explicit drawChild on the same Canvas
    ['#234567ff',.125,202,188,42,22],
    ['#234567ff',.125,202,188,9,10],
    ['#345678ff',.5,124,148,8,6],     // resumed parent
    ['#456789ff',1,0,800,1000,180],   // untransformed sibling
  ])
  assert.deepEqual(image.fills,[
    ['#234567ff',1,3,4,2,3],['#234567ff',1,11,11,2,3],['#234567ff',1,3,4,2,3],
  ])
})

test('nested axis-aligned transforms use one exact clip packet and keep API rectangles outward-rounded',sdkTest,t=>{
  const packets = [], text = []
  const guest = openDex(dex(),{android:{activity:'Fractional',target:35},bundle:'example.projection',title:'Draw'},{
    measure:(s,size)=>s.length*size/2,
    box(){}, control(){}, label(value){text.push(value)},
    operation(code,w,f){packets.push(code===25?[code,...f.slice(0,7),w[7],...f.slice(8,12)]:[code])},
  })
  t.after(()=>guest.destroy())
  guest.configure(phone,false)
  guest.render()
  assert.deepEqual(packets,[[25,3,0,0,2,172.75,163.75,.125,7,0,0,60,40],[26]])
  assert.deepEqual(text,['173,164/172,163,353,244/4,5,64,45'])
  assert.equal(guest.pointer(0,172,180),false)
  assert.equal(guest.pointer(0,173,180),true)
  guest.pointer(1,173,180)
  packets.length = 0
  guest.render()
  assert.deepEqual(packets,[[25,3,0,0,2,173,163.75,1,7,0,0,60,40],[26]])
})

test('nonzero out-of-plane rotation reports the unsupported projection',sdkTest,()=>{
  assert.throws(()=>runtime(dex(),'Perspective'),/Unsupported Android 3D View rotation/)
})
