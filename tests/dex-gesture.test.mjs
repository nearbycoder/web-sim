import assert from 'node:assert/strict'
import test from 'node:test'
import { byId, metrics } from '../runtime/devices.mjs'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

// The host supplies only pointer events and an uptime clock. The text is
// produced by Android callbacks in the compiled Activity and its listeners.
const source = `
import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.GestureDetector;
import android.view.GestureDetector.SimpleOnGestureListener;
import android.view.MotionEvent;
import android.view.View;
import android.widget.Button;

public class Probe extends Activity implements View.OnTouchListener {
    Button button;
    GestureDetector detector;
    String log = "";
    long first;
    void note(String value) { log += value; button.setText(log); }
    class Listener extends SimpleOnGestureListener {
        public boolean onDown(MotionEvent e) {
            if (super.onDown(e) || e.getAction() != MotionEvent.ACTION_DOWN) note("bad down");
            first = e.getDownTime();
            note("D"); return true;
        }
        public void onShowPress(MotionEvent e) {
            super.onShowPress(e);
            note(e.getEventTime() == first && e.getAction() == 0 ? "S" : "bad show");
        }
        public void onLongPress(MotionEvent e) {
            super.onLongPress(e);
            note(e.getEventTime() == first && e.getAction() == 0 ? "L" : "bad long");
        }
        public boolean onSingleTapUp(MotionEvent e) {
            note(e.getAction() == MotionEvent.ACTION_UP ? "T" : "bad tap");
            return super.onSingleTapUp(e);
        }
        public boolean onSingleTapConfirmed(MotionEvent e) { note("C" + e.getAction()); return true; }
        public boolean onDoubleTap(MotionEvent e) {
            note(e.getEventTime() == first ? "B" + (int)e.getX() : "bad double");
            return button.performClick();
        }
        public boolean onDoubleTapEvent(MotionEvent e) {
            note("E" + e.getAction());
            return e.getAction() == MotionEvent.ACTION_MOVE;
        }
        public boolean onScroll(MotionEvent a, MotionEvent b, float x, float y) {
            if (a.getAction() != 0 || b.getAction() != 2 || a.getDownTime() != b.getDownTime()) note("bad scroll");
            note("M" + (int)x + "," + (int)y); return true;
        }
        public boolean onFling(MotionEvent a, MotionEvent b, float x, float y) {
            if (a.getAction() != 0 || b.getAction() != 1 || a.getDownTime() != b.getDownTime()) note("bad fling");
            note("F" + (int)x + "," + (int)y); return true;
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        button = new Button(this);
        button.setText("ready");
        button.setAllCaps(false);
        button.setOnTouchListener(this);
        button.setOnClickListener(v -> note("!"));
        setContentView(button);
        detector = new GestureDetector(this,new Listener(),new Handler(Looper.getMainLooper()));
    }
    public boolean onTouch(View view, MotionEvent e) {
        boolean handled = detector.onTouchEvent(e);
        note(handled ? "+" : "-");
        return true;
    }
}
@SuppressWarnings("deprecation")
class Constructors extends Probe {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Handler handler = new Handler(Looper.getMainLooper());
        SimpleOnGestureListener listener = new SimpleOnGestureListener();
        GestureDetector[] instances = new GestureDetector[] {
            new GestureDetector(listener), new GestureDetector(listener,handler),
            new GestureDetector(this,listener), new GestureDetector(this,listener,handler),
            new GestureDetector(this,listener,null,true)
        };
        for (GestureDetector d : instances) {
            if (!d.isLongpressEnabled()) note("bad default");
            d.setIsLongpressEnabled(false);
            if (d.isLongpressEnabled()) note("bad disable");
            d.setOnDoubleTapListener(null);
            d.setOnDoubleTapListener(listener);
        }
        detector = instances[1];
        try { new GestureDetector(this,(GestureDetector.OnGestureListener)null); }
        catch (NullPointerException expected) { note("null"); }
    }
    public boolean onTouch(View v,MotionEvent e) { return detector.onTouchEvent(e); }
}
class NoLong extends Probe {
    public void onCreate(Bundle state) { super.onCreate(state); detector.setIsLongpressEnabled(false); }
}
class NoDouble extends Probe {
    public void onCreate(Bundle state) { super.onCreate(state); detector.setOnDoubleTapListener(null); }
}
class Interfaces extends Probe implements GestureDetector.OnGestureListener, GestureDetector.OnDoubleTapListener {
    public void onCreate(Bundle state) { super.onCreate(state); detector = new GestureDetector(this,this); }
    public boolean onDown(MotionEvent e) { note("d"); return false; }
    public void onShowPress(MotionEvent e) { note("s"); }
    public void onLongPress(MotionEvent e) { note("l"); }
    public boolean onSingleTapUp(MotionEvent e) { note("t"); return true; }
    public boolean onSingleTapConfirmed(MotionEvent e) { note("c"); return false; }
    public boolean onDoubleTap(MotionEvent e) { note("b"); return true; }
    public boolean onDoubleTapEvent(MotionEvent e) { note("e"); return false; }
    public boolean onScroll(MotionEvent a, MotionEvent b, float dx, float dy) { return true; }
    public boolean onFling(MotionEvent a, MotionEvent b, float vx, float vy) { return true; }
}
class Multiple extends Probe {
    GestureDetector other;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        other = new GestureDetector(this,new SimpleOnGestureListener() {
            public void onLongPress(MotionEvent e) { note("H"); }
            public boolean onSingleTapConfirmed(MotionEvent e) { note("K"); return true; }
        });
        other.setIsLongpressEnabled(false);
    }
    public boolean onTouch(View view, MotionEvent event) {
        other.onTouchEvent(event);
        return super.onTouch(view,event);
    }
}
class Rooted extends Probe {
    Object data;
    public boolean onTouch(View view, MotionEvent event) {
        super.onTouch(view,event);
        if (event.getAction() == MotionEvent.ACTION_UP) {
            detector = null;
            for (int i=0; i<600; i++) data = new Object();
        }
        return true;
    }
}
`

let dex
function start(t,name='Probe') {
  // Exercise 64-bit deadlines, including a timer crossing 2^32.
  let now = 0xfffffff0
  t.mock.method(performance,'now',()=>now)
  const app = runtime(dex ??= compileJava(source),name)
  t.after(()=>app.guest.destroy())
  app.draw()
  const {x,y} = app.controls[0]
  const send = (action,elapsed=0,localX=70,localY=90)=>{
    now += elapsed
    return app.guest.pointer(action,x+localX,y+localY)
  }
  return {...app,send,advance(ms){now+=ms}}
}

test('SDK constructors, Handler overloads and SimpleOnGestureListener fallthrough keep normal view clicks',sdkTest,t=>{
  const {send,draw} = start(t,'Constructors')
  assert.deepEqual(draw(),['null'])
  send(0); send(1,45)
  assert.deepEqual(draw(),['null!'])
})

test('single-tap confirmation is delayed from DOWN and receives the retained original event',sdkTest,t=>{
  const {send,draw,advance,guest} = start(t)
  send(0)
  assert.equal(guest.touchDelay(),100)
  send(1,35)
  assert.deepEqual(draw(),['D+T-'])
  assert.equal(guest.touchDelay(),265)
  advance(264)
  assert.deepEqual(draw(),['D+T-'])
  advance(1)
  assert.deepEqual(draw(),['D+T-C0'])
  assert.equal(guest.touchDelay(),0)
  advance(400)
  assert.deepEqual(draw(),['D+T-C0'])
})

test('a stationary hold shows press, suppresses tap and fires long once at 500ms',sdkTest,t=>{
  const {send,draw,guest,advance} = start(t)
  send(0); advance(100)
  assert.deepEqual(draw(),['D+S'])
  advance(200)
  assert.deepEqual(draw(),['D+S'])
  assert.equal(guest.touchDelay(),200)
  advance(199)
  assert.deepEqual(draw(),['D+S'])
  advance(1)
  assert.deepEqual(draw(),['D+SL'])
  assert.equal(guest.touchDelay(),0)
  send(1,800)
  assert.deepEqual(draw(),['D+SL-'])
})

test('late UP drains due press callbacks, disabled long press defers confirmation to UP',sdkTest,t=>{
  const {send,draw,guest} = start(t,'NoLong')
  send(0); send(1,700)
  assert.deepEqual(draw(),['D+STC1-'])
  assert.equal(guest.touchDelay(),0)
})

test('the second tap invokes previous DOWN, nested performClick and current events in guest order',sdkTest,t=>{
  const {send,draw,guest,advance} = start(t)
  send(0); send(1,40); send(0,80,84); send(2,10,125); send(1,12,140)
  assert.deepEqual(draw(),['D+T-B70!E0D+E2+E1-'])
  assert.equal(guest.touchDelay(),0)
  advance(500)
  assert.deepEqual(draw(),['D+T-B70!E0D+E2+E1-'])
})

test('plain listener interfaces OR double-tap results even when onDown returns false',sdkTest,t=>{
  const {send,draw} = start(t,'Interfaces')
  send(0); send(1,40); send(0,50); send(1,15)
  assert.deepEqual(draw(),['d-t+bed+e-'])
})

test('drag distances follow the last accepted movement and fling uses signed physical velocity',sdkTest,t=>{
  const {send,draw,guest} = start(t)
  send(0); send(2,6,72,89)
  assert.deepEqual(draw(),['D+-'])
  send(2,34,150,50)
  assert.equal(guest.touchDelay(),0)
  send(2,30,210,20)
  send(1,10,230,10)
  assert.deepEqual(draw(),['D+-M-80,40+M-60,30+F2000,-1000+'])
})

test('a paused drag has no fling, and a canceled press has no late confirmation',sdkTest,t=>{
  const {send,draw,guest,advance} = start(t)
  send(0); send(2,10,230,95); send(1,200,230,95)
  assert.deepEqual(draw(),['D+M-160,-5+-'])
  send(0); send(3,650)
  assert.equal(guest.touchDelay(),0)
  advance(600)
  assert.deepEqual(draw(),['D+M-160,-5+-D+-'])
})

test('removing the double listener allows independent immediate taps',sdkTest,t=>{
  const {send,draw,guest} = start(t,'NoDouble')
  send(0); send(1,20); send(0,85); send(1,20)
  assert.deepEqual(draw(),['D+T-D+T-'])
  assert.equal(guest.touchDelay(),0)
})

test('multiple detectors on the same stream retain independent timers',sdkTest,t=>{
  const {send,draw,advance,guest} = start(t,'Multiple')
  send(0); send(1,10); advance(290)
  assert.deepEqual(draw(),['D+T-KC0'])
  assert.equal(guest.touchDelay(),0)
})

test('pending confirmation keeps the detector, listener and event alive across guest collection',sdkTest,t=>{
  const {send,draw,advance} = start(t,'Rooted')
  send(0); send(1,40); advance(300)
  assert.deepEqual(draw(),['D+T-C0'])
})

test('pause and Activity replacement retire confirmations from the previous lifecycle',sdkTest,t=>{
  const {send,draw,advance,guest} = start(t)
  send(0); send(1,40)
  guest.suspend(true); guest.suspend(false)
  advance(350)
  assert.equal(guest.touchDelay(),0)
  assert.deepEqual(draw(),['D+T-'])
  send(0); send(1,40)
  guest.configure(metrics(byId.get('pixel-7'),false,true),true)
  advance(400)
  assert.equal(guest.touchDelay(),0)
  assert.deepEqual(draw(),['ready'])
})

test('a fresh pointer event can deliver an overdue long press before UP without an intervening frame',sdkTest,t=>{
  const {send,draw,guest} = start(t)
  send(0); send(1,650)
  assert.deepEqual(draw(),['D+SL-'])
  assert.equal(guest.touchDelay(),0)
})

test('outside the spatial or temporal double-tap window a second DOWN starts a fresh tap',sdkTest,t=>{
  const {send,draw,advance} = start(t)
  send(0); send(1,10); send(0,45,700); send(1,10,700)
  assert.deepEqual(draw(),['D+T-D+T-'])
  advance(350)
  send(0); send(1,20)
  assert.deepEqual(draw(),['D+T-D+T-C0D+T-'])
})

test('releasing the second touch through CANCEL clears double-tap recognition and all timers',sdkTest,t=>{
  const {send,draw,advance,guest} = start(t)
  send(0); send(1,25); send(0,60); send(3,5)
  advance(900)
  assert.deepEqual(draw(),['D+T-B70!E0D+-'])
  assert.equal(guest.touchDelay(),0)
})
