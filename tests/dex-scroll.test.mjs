import assert from 'node:assert/strict'
import test from 'node:test'
import { openDex } from '../runtime/android/dex.mjs'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

const source = `
import android.app.Activity;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Point;
import android.graphics.Rect;
import android.os.Bundle;
import android.view.MotionEvent;
import android.view.View;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.TextView;

abstract class Screen extends Activity {
    Button text;
    String log = "";
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        text = new Button(this);
        text.setAllCaps(false);
        setContentView(text);
        probe();
    }
    abstract void probe();
}

class Dispatch extends Screen {
    class Track extends View {
        Track() { super(Dispatch.this); }
        public void scrollTo(int x, int y) {
            log += "T";
            super.scrollTo(x,y);
        }
        protected void onScrollChanged(int x, int y, int oldX, int oldY) {
            log += "[";
            if (getScrollX() != x || getScrollY() != y) log += "stale";
            if (x != 11) super.onScrollChanged(x,y,oldX,oldY);
            log += "]";
        }
    }
    void probe() {
        Track view = new Track();
        view.setOnScrollChangeListener((v,x,y,ox,oy) -> {
            if (v != view || v.getScrollX() != x || v.getScrollY() != y) log += "bad";
            log += ox + "," + oy + ">" + x + "," + y;
        });
        view.scrollTo(-7,3);
        view.scrollTo(-7,3);
        view.scrollBy(5,-8);
        view.setScrollX(11);
        view.setScrollY(4);
        view.setScrollX(0);
        view.setOnScrollChangeListener(null);
        view.scrollBy(-1,-5);
        text.setText(log + "/" + view.getScrollX() + "," + view.getScrollY());
    }
}

class Failure extends Screen {
    void probe() {
        View view = new View(this);
        view.setOnScrollChangeListener((v,x,y,ox,oy) -> {
            if (x == 6) throw new IllegalArgumentException("cancel");
            log += x + "/" + y + "/";
            if (x == 7) v.scrollTo(8, -3);
        });
        try { view.scrollTo(6,12); } catch (IllegalArgumentException expected) { log += "caught/"; }
        view.scrollBy(1,-1);
        log += view.getScrollX() + "/";
        view.setOnScrollChangeListener(null);
        view.scrollTo(Integer.MAX_VALUE, Integer.MIN_VALUE);
        view.scrollBy(1,-1);
        int[] point = {33,44};
        view.getLocationOnScreen(point);
        try { view.getLocationInWindow(new int[1]); } catch (IllegalArgumentException expected) { log += "short/"; }
        text.setText(log + (view.getScrollX() == Integer.MIN_VALUE && view.getScrollY() == Integer.MAX_VALUE)
            + "/" + point[0] + "," + point[1]);
    }
}

class Coalesce extends Screen {
    int count, frames;
    void probe() {
        text.setText("ready");
        text.setOnScrollChangeListener((v,x,y,ox,oy) -> count++);
        text.getViewTreeObserver().addOnScrollChangedListener(() -> text.setText(count + "/" + (++frames)));
        text.setOnClickListener(v -> {
            v.scrollTo(4,-5);
            v.scrollBy(2,1);
            v.setScrollY(-4);
        });
    }
}

abstract class Window extends Activity {
    FrameLayout root, pane;
    TextView report;
    FrameLayout.LayoutParams place(int x,int y,int w,int h) {
        FrameLayout.LayoutParams p = new FrameLayout.LayoutParams(w,h);
        p.leftMargin=x; p.topMargin=y;
        return p;
    }
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        root = new FrameLayout(this);
        pane = makePane();
        pane.scrollTo(50,25);
        root.addView(pane,place(20,40,200,120));
        report = new TextView(this);
        root.addView(report,place(0,400,1000,180));
        install();
        setContentView(root);
    }
    FrameLayout makePane() { return new FrameLayout(this); }
    abstract void install();
    String rect(Rect r) { return r.left + "," + r.top + "," + r.right + "," + r.bottom; }
}
class Coordinates extends Window {
    Button child;
    String motion = "";
    void install() {
        child = new Button(this);
        child.setAllCaps(false);
        child.setText("target");
        child.setBackgroundColor(0xff124578);
        child.scrollTo(-5,6);
        pane.addView(child,place(16,18,100,80));
        child.setOnClickListener(v -> { motion += "/tap"; pane.scrollBy(160,0); });
        child.setOnTouchListener((v,event) -> {
            if (event.getActionMasked() == MotionEvent.ACTION_DOWN) {
                motion += (int)event.getX() + "," + (int)event.getY() + ":" +
                    (int)event.getRawX() + "," + (int)event.getRawY();
            }
            return false;
        });
        root.getViewTreeObserver().addOnGlobalLayoutListener(() -> {
            Rect global = new Rect();
            Point offset = new Point();
            if (!child.getGlobalVisibleRect(global,offset)) {
                report.setText("hidden/" + motion);
                return;
            }
            Rect local = new Rect(), draw = new Rect(), hit = new Rect();
            int[] screen = new int[2], window = new int[2], surface = new int[2];
            child.getLocationOnScreen(screen);
            child.getLocationInWindow(window);
            child.getLocationInSurface(surface);
            child.getDrawingRect(draw);
            child.getHitRect(hit);
            if (!child.getLocalVisibleRect(local) || child.getLeft() != 16 || child.getTop() != 18 ||
                child.getX() != 16f || child.getY() != 18f || screen[0] != window[0] ||
                screen[1] != window[1] || screen[0] != surface[0] || screen[1] != surface[1]) {
                report.setText("bad local position"); return;
            }
            report.setText(screen[0] + "," + screen[1] + "/" + rect(global) + "/" +
                offset.x + "," + offset.y + "/" + rect(local) + "/" + rect(draw) + "/" + rect(hit));
        });
    }
}

class Nested extends Window {
    int step;
    void install() {
        pane.setPadding(10,12,10,14);
        pane.scrollTo(20,10);
        FrameLayout inside = new FrameLayout(this);
        pane.addView(inside,place(8,14,140,80));
        inside.scrollTo(8,-7);
        Button child = new Button(this);
        child.setAllCaps(false);
        child.setText("moving");
        inside.addView(child,place(4,2,100,50));
        child.setOnClickListener(v -> {
            if (step++ == 0) pane.setClipToPadding(false);
            else {
                inside.scrollBy(-16,0);
                pane.scrollBy(9,-4);
            }
        });
        root.getViewTreeObserver().addOnGlobalLayoutListener(() -> {
            int[] position = new int[2];
            Rect global = new Rect();
            child.getLocationOnScreen(position);
            if (!child.getGlobalVisibleRect(global) || child.getLeft() != 4 || child.getTop() != 2) {
                report.setText("bad nested bounds"); return;
            }
            report.setText(position[0] + "," + position[1] + "/" + rect(global));
        });
    }
}

class Mutating extends Window {
    class Ink extends View {
        Ink(Context c) { super(c); }
        protected void onDraw(Canvas canvas) {
            pane.scrollBy(10,0);
        }
    }
    void install() {
        pane.scrollTo(10,0);
        for (int i=0;i<4;i++) {
            View child = i==1 ? new Ink(this) : new Button(this);
            child.setOnClickListener(v -> {});
            pane.addView(child,place(60,24*i,60,20));
        }
    }
}

class Painted extends Window {
    class Group extends FrameLayout {
        Group(Context c) { super(c); }
        protected void dispatchDraw(Canvas canvas) { super.dispatchDraw(canvas); }
    }
    class Ink extends View {
        Paint paint = new Paint();
        Ink(Context c) { super(c); }
        protected void onDraw(Canvas canvas) {
            report.setText(rect(canvas.getClipBounds()));
            canvas.drawRect(0,0,80,50,paint);
        }
    }
    FrameLayout makePane() { return new Group(this); }
    void install() {
        Ink ink = new Ink(this);
        ink.scrollTo(-5,6);
        pane.addView(ink,place(16,18,100,80));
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

test('scroll callbacks are synchronous, honor virtual scrollTo and only notify a listener through super', sdkTest, t => {
  const {draw} = launch(t,'Dispatch')
  assert.deepEqual(draw(), ['T[0,0>-7,3]TT[-7,3>-2,-5]T[]T[]T[11,4>0,4]T[]/-1,-1'])
})

test('scrolling supports signed overflow, guest exception recovery, reentrant changes and detached coordinates', sdkTest, t => {
  assert.deepEqual(launch(t,'Failure').draw(), ['caught/7/11/8/-3/8/short/true/0,0'])
})

test('the view listener sees each change and the window observer coalesces them into one event per frame', sdkTest, t => {
  const {draw,click} = launch(t,'Coalesce')
  assert.deepEqual(draw(), ['ready'])
  assert.deepEqual(click(), ['2/1'])
  assert.deepEqual(draw(), ['2/1'])
  assert.deepEqual(click(), ['4/2'])
})

test('scrolling affects projected bounds, clipped controls and local MotionEvent axes without relayout', sdkTest, t => {
  const {draw,guest,controls,boxes} = launch(t,'Coordinates')
  const geometry = '-14,117/20,124,86,197/-9,111/29,13,95,86/-5,6,95,86/16,18,116,98'
  assert.ok(draw().includes(geometry))
  const hit = controls.find(c => c.label === 'target')
  assert.deepEqual([hit.x,hit.y,hit.w,hit.h],[20,124,66,73])
  const bg = boxes.find(b => b.color === 0xff124578)
  assert.deepEqual([bg.x,bg.y,bg.w,bg.h],[-14,117,100,80])
  assert.equal(guest.pointer(0,10,130),false)
  assert.equal(guest.pointer(0,30,130),true)
  guest.pointer(1,30,130)
  assert.deepEqual(draw(), ['hidden/44,13:30,130/tap'])
  assert.deepEqual(controls,[])
  assert.equal(guest.pointer(0,30,130),false)
})

test('nested offsets accumulate once and ancestor clip-to-padding follows the latest layout flags', sdkTest, t => {
  const {draw,click,controls,guest} = launch(t,'Nested')
  const target = () => controls.map(({x,y,w,h}) => [x,y,w,h])
  assert.deepEqual(draw(),['moving','14,149/30,149,114,199'])
  assert.deepEqual(target(),[[30,149,84,50]])
  assert.equal(guest.pointer(0,24,160),false)
  assert.deepEqual(click(),['moving','14,149/20,149,114,199'])
  assert.deepEqual(target(),[[20,149,94,50]])
  assert.deepEqual(click(),['moving','21,153/21,153,121,203'])
  assert.deepEqual(target(),[[21,153,100,50]])
})

test('a custom draw can scroll its parent before the next stock sibling is painted', sdkTest, t => {
  const {draw,controls} = launch(t,'Mutating')
  draw()
  assert.deepEqual(controls.map(c => c.x),[70,70,60,60])
  draw()
  assert.deepEqual(controls.map(c => c.x),[60,60,50,50])
})

function recordDraw(t,activity) {
  const ops = [], labels = []
  const guest = openDex(dex(),{android:{activity,target:35},bundle:'example.scroll',title:'Scroll'},{
    measure:(s,size)=>s.length*size/2,
    box(){}, control(){}, label(s){ labels.push(s) },
    operation(code,words,scalars){ops.push({code,words:[...words],values:[...scalars]})},
  })
  t.after(() => guest.destroy())
  guest.configure(phone,false)
  guest.render()
  return {ops,labels}
}

test('clipped stock controls bracket content drawing in one balanced viewport clip', sdkTest, t => {
  const {ops} = recordDraw(t,'Coordinates')
  assert.deepEqual(ops.map(op=>op.code),[18,19])
  assert.deepEqual(ops[0].words.slice(0,4),[20,124,66,73])
})

test('custom Canvas inherits clipped parent scrolling exactly once and applies its own content transform', sdkTest, t => {
  const {ops,labels} = recordDraw(t,'Painted')
  assert.deepEqual(labels,['29,13,95,86'])
  assert.deepEqual(ops.filter(op=>op.code===0).map(op=>op.words.slice(0,4).map(v=>v|0)),
    [[20,124,200,120],[-14,117,100,80]])
  assert.deepEqual(ops.filter(op=>op.code===4).map(op=>op.values.slice(4,6)),[[-50,-25],[5,-6]])
  assert.deepEqual(ops.find(op=>op.code===16).words.slice(0,2),[50,25])
  assert.deepEqual(ops.filter(op=>op.code===5).at(-1).values.slice(0,4),[34,7,100,80])
})
