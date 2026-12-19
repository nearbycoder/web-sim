import assert from 'node:assert/strict'
import test from 'node:test'
import { byId, metrics } from '../runtime/devices.mjs'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

// Compile Android callbacks with javac and D8. The host only supplies input
// and a monotonic clock. All decisions and the visible traces are Java code.
const source = `
import android.app.Activity;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.View;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.FrameLayout;
import android.widget.TextView;

class Trace extends Activity implements View.OnTouchListener {
    static String log = "";
    Button button;
    FrameLayout root;
    void note(String text) { log += text; button.setText(log); }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        root = new FrameLayout(this);
        root.setPadding(67,52,0,0);
        button = new Button(this);
        button.setAllCaps(false);
        button.setText(log.length() == 0 ? "ready" : log);
        button.setOnTouchListener(this);
        button.setOnClickListener(v -> note("!"));
        root.addView(button,600,254);
        setContentView(root);
    }
    public boolean onTouch(View v, MotionEvent e) {
        int action = e.getActionMasked();
        note(action == MotionEvent.ACTION_DOWN ? "D" : action == MotionEvent.ACTION_UP ? "U"
            : action == MotionEvent.ACTION_MOVE ? "M" : "C");
        return false;
    }
}

public class Probe extends Trace {
    long down;
    public boolean onTouch(View v, MotionEvent e) {
        int action = e.getAction();
        if (action == MotionEvent.ACTION_DOWN) down = SystemClock.uptimeMillis();
        if (v != button || e.getActionMasked() != action || e.getActionIndex() != 0
            || e.getPointerCount() != 1 || e.getPointerId(0) != 0 || e.findPointerIndex(0) != 0
            || e.findPointerIndex(23) != -1 || e.getHistorySize() != 0 || e.getMetaState() != 0
            || e.getButtonState() != 0 || e.getToolType(0) != MotionEvent.TOOL_TYPE_FINGER
            || e.getSource() != InputDevice.SOURCE_TOUCHSCREEN || !e.isFromSource(InputDevice.SOURCE_TOUCHSCREEN)
            || e.getDownTime() != down || e.getEventTime() != SystemClock.uptimeMillis()
            || e.getX() != e.getX(0) || e.getY() != e.getY(0)
            || e.getRawX() != e.getRawX(0) || e.getRawY() != e.getRawY(0)
            || e.getPressure(0) != ((action == 0 || action == 2) ? 1f : 0f)) {
            button.setText("wrong event"); return true;
        }
        try { e.getX(1); button.setText("bad pointer"); return true; }
        catch (IllegalArgumentException expected) {}
        button.setText(action + ":" + (int)e.getX() + "," + (int)e.getY() + "/"
            + (int)e.getRawX() + "," + (int)e.getRawY() + "+" + (e.getEventTime()-e.getDownTime()));
        return true;
    }
}

class Consume extends Trace {
    int sequence;
    public boolean onTouch(View v, MotionEvent e) {
        super.onTouch(v,e);
        if (e.getAction() == MotionEvent.ACTION_DOWN) sequence++;
        if (sequence == 1) return true;
        if (sequence == 2) return e.getAction() == MotionEvent.ACTION_UP;
        if (sequence == 3) return e.getAction() == MotionEvent.ACTION_DOWN;
        if (e.getAction() == MotionEvent.ACTION_UP) v.setOnTouchListener(null);
        return false;
    }
}

class Layers extends Activity {
    String log = "";
    public void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout root = new FrameLayout(this);
        TextView child = new TextView(this);
        root.addView(child);
        child.setOnTouchListener((v,e) -> {
            log += "c" + e.getAction();
            child.setText(log);
            return e.getX() > 250;
        });
        root.setOnTouchListener((v,e) -> { log += "p" + e.getAction(); return false; });
        root.setOnClickListener(v -> { log += "!"; child.setText(log); });
        setContentView(root);
    }
}

class Hold extends Trace {
    int holds;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        button.setOnLongClickListener(v -> {
            note(v == button && v.isLongClickable() && v.isPressed() ? "L" : "wrong long");
            return ++holds == 1;
        });
    }
}

class BlockHold extends Hold {
    public boolean onTouch(View v, MotionEvent e) {
        super.onTouch(v,e);
        return true;
    }
}

class Disabled extends Hold {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        button.setEnabled(false);
    }
}

class DisableDuringMove extends Hold {
    public boolean onTouch(View v, MotionEvent e) {
        super.onTouch(v,e);
        if (e.getAction() == MotionEvent.ACTION_MOVE) v.setEnabled(false);
        return false;
    }
}

class LongOnly extends Activity {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView text = new TextView(this);
        text.setText("ready");
        text.setOnLongClickListener(v -> {
            text.setText("held");
            v.setOnLongClickListener(null);
            return true;
        });
        setContentView(text);
    }
}

class Teardown extends Trace {
    public boolean onTouch(View v, MotionEvent e) {
        if (e.getAction() == MotionEvent.ACTION_CANCEL) finish();
        return true;
    }
}

class Explicit extends Trace {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        button.setOnLongClickListener(v -> { note("L"); return true; });
        button.setLongClickable(false);
        button.setOnClickListener(v -> { note("!"); v.setOnClickListener(null); });
    }
    public boolean onTouch(View v, MotionEvent e) {
        if (e.getAction() == MotionEvent.ACTION_UP) {
            if (!v.isClickable() || v.isLongClickable()) note("wrong flags");
            note(v.performLongClick() ? "yes" : "no");
            note(v.performClick() ? "yes" : "no");
            note(v.performClick() ? "yes" : "no");
        }
        return true;
    }
}

class Toggle extends Activity {
    String log = "";
    public void onCreate(Bundle state) {
        super.onCreate(state);
        CheckBox box = new CheckBox(this);
        box.setText("ready");
        box.setOnCheckedChangeListener((v,checked) -> log += checked ? "on" : "off");
        box.setOnClickListener(v -> log += "!");
        box.setOnTouchListener((v,e) -> {
            if (e.getAction() == MotionEvent.ACTION_UP) {
                boolean handled = v.performClick();
                log += handled ? "yes" : "no";
                v.setOnClickListener(null);
                box.setText(log);
            }
            return true;
        });
        setContentView(box);
    }
}

class Replace extends Trace {
    public boolean onTouch(View v, MotionEvent e) {
        super.onTouch(v,e);
        if (e.getAction() == MotionEvent.ACTION_MOVE || e.getAction() == MotionEvent.ACTION_UP) {
            button = new Button(this);
            button.setAllCaps(false);
            button.setText(log);
            setContentView(button);
        }
        return false;
    }
}

class Series extends Trace {
    int count;
    long down;
    public boolean onTouch(View v, MotionEvent e) {
        if (e.getAction() == 0) down = e.getDownTime();
        if (v == button && e.getDownTime() == down && e.getEventTime()-down == count) count++;
        if (e.getAction() == MotionEvent.ACTION_UP) button.setText("events " + count);
        return true;
    }
}
`

let dex
function start(t,name) {
  // Cross the 32-bit boundary to catch truncated Android uptime values.
  let now = 0xfffffff0
  t.mock.method(performance,'now',()=>now)
  const app = runtime(dex ??= compileJava(source),name)
  t.after(()=>app.guest.destroy())
  app.draw()
  const {x,y} = app.controls[0]
  const send = (action,ms=0,dx=50,dy=60)=>{
    now += ms
    return app.guest.pointer(action,x+dx,y+dy)
  }
  return {...app,x,y,send,advance(ms){now+=ms}}
}

test('one finger remains captured across a drag with signed local coordinates and monotonic event times',sdkTest,t=>{
  const {send,draw,x,y} = start(t,'Probe')
  assert.ok(x>0 && y>0)
  assert.equal(send(0),true)
  assert.deepEqual(draw(),['0:50,60/'+(x+50)+','+(y+60)+'+0'])
  assert.equal(send(2,35,-25,-14),true)
  assert.deepEqual(draw(),['2:-25,-14/'+(x-25)+','+(y-14)+'+35'])
  assert.equal(send(1,77,680,310),true)
  assert.deepEqual(draw(),['1:680,310/'+(x+680)+','+(y+310)+'+112'])
  assert.equal(send(2),false)
  assert.equal(send(1),false)
  send(0)
  assert.equal(send(3,14,32,21),true)
  assert.deepEqual(draw(),['3:32,21/'+(x+32)+','+(y+21)+'+14'])
})

test('passive touches preserve native clicks, and a drag outside never re-arms the original press',sdkTest,t=>{
  const {send,draw,guest,controls} = start(t,'Trace')
  send(0); send(2,12,54,58); send(1,38)
  assert.deepEqual(draw(),['DMU!'])
  send(0); send(2,8,630,64); send(2,10); send(1)
  assert.deepEqual(draw(),['DMU!DMMU'])
  assert.equal(guest.activate(controls[0].id),true)
  assert.deepEqual(draw(),['DMU!DMMU!'])
})

test('consuming DOWN or UP suppresses the automatic click and removing the listener restores defaults',sdkTest,t=>{
  const {send,draw} = start(t,'Consume')
  for (const expected of ['DU','DUDU','DUDUDU','DUDUDUDU!','DUDUDUDU!!']) {
    send(0); send(1,50)
    assert.deepEqual(draw(),[expected])
  }
})

test('a touch-only child may consume DOWN or let the ancestor own subsequent events',sdkTest,t=>{
  const {send,draw} = start(t,'Layers')
  send(0); send(1)
  assert.deepEqual(draw(),['c0p0p1!'])
  send(0,0,300); send(2,6,50); send(1)
  assert.deepEqual(draw(),['c0p0p1!c0c2c1'])
})

test('stationary holds fire once at the deadline and an unhandled long press falls through to click',sdkTest,t=>{
  const {guest,advance,send,draw} = start(t,'Hold')
  send(0)
  assert.equal(guest.touchDelay(),500)
  advance(499)
  assert.equal(guest.touchDelay(),1)
  assert.deepEqual(draw(),['D'])
  advance(1)
  assert.equal(guest.touchDelay(),1)
  assert.deepEqual(draw(),['DL'])
  assert.equal(guest.touchDelay(),0)
  advance(700)
  assert.deepEqual(draw(),['DL'])
  send(1)
  assert.deepEqual(draw(),['DLU'])
  send(0); send(2,20,51,60); send(1,480)
  assert.deepEqual(draw(),['DLUDMLU!'])
})

test('movement beyond slop disarms a hold while a small move can deliver a delayed long click',sdkTest,t=>{
  const {guest,send,draw} = start(t,'Hold')
  send(0); send(2,480,180,60)
  assert.equal(guest.touchDelay(),0)
  send(3,90)
  assert.deepEqual(draw(),['DMC'])
  send(0); send(2,530,51,61)
  assert.equal(guest.touchDelay(),0)
  send(1)
  assert.deepEqual(draw(),['DMCDLMU'])
})

test('an intercepted stream never starts long-press recognition',sdkTest,t=>{
  const {guest,send,draw} = start(t,'BlockHold')
  send(0)
  assert.equal(guest.touchDelay(),0)
  send(1,700)
  assert.deepEqual(draw(),['DU'])
})

test('disabled targets receive no motion, long clicks or semantic activation',sdkTest,t=>{
  const {guest,send,draw,controls} = start(t,'Disabled')
  assert.equal(send(0),false)
  assert.equal(guest.touchDelay(),0)
  assert.equal(send(1,700),false)
  assert.equal(guest.activate(controls[0].id),false)
  assert.deepEqual(draw(),['ready'])
})

test('disabling a view inside MOVE cancels capture and its pending hold immediately',sdkTest,t=>{
  const {guest,send,draw} = start(t,'DisableDuringMove')
  send(0); send(2,300)
  assert.equal(guest.touchDelay(),0)
  assert.equal(send(1,300),false)
  assert.deepEqual(draw(),['DMC'])
})

test('a view with only a long-click listener can arm, consume and remove its own listener',sdkTest,t=>{
  let now = 1000
  t.mock.method(performance,'now',()=>now)
  const {guest,draw} = runtime(dex ??= compileJava(source),'LongOnly')
  t.after(()=>guest.destroy())
  assert.deepEqual(draw(),['ready'])
  assert.equal(guest.pointer(0,100,300),true)
  assert.equal(guest.touchDelay(),500)
  now += 500
  assert.deepEqual(draw(),['held'])
  guest.pointer(1,100,300)
  assert.equal(guest.pointer(0,100,300),false)
  assert.equal(guest.touchDelay(),0)
})

test('a listener may explicitly perform clicks synchronously without a second default action',sdkTest,t=>{
  const {guest,send,draw} = start(t,'Explicit')
  send(0)
  assert.equal(guest.touchDelay(),0)
  send(1)
  assert.deepEqual(draw(),['Lyes!yesno'])
})

test('performClick on a checkbox toggles and notifies before the click listener and caller resume',sdkTest,t=>{
  const {send,draw} = start(t,'Toggle')
  send(0); send(1)
  assert.deepEqual(draw(),['✓','on!yes'])
  send(0); send(1)
  assert.deepEqual(draw(),['on!yesoffno'])
})

test('cancel, another DOWN, pause and recreation each terminate the previous stream once',sdkTest,t=>{
  const {guest,send,draw} = start(t,'Hold')
  send(0); send(3,550)
  assert.equal(guest.touchDelay(),0)
  assert.equal(send(3),false)
  assert.equal(send(1),false)
  assert.deepEqual(draw(),['DC'])
  send(0); send(0); send(1)
  assert.deepEqual(draw(),['DCDCDU!'])
  send(0); guest.suspend(true)
  assert.equal(guest.touchDelay(),0)
  assert.equal(send(0),false)
  guest.suspend(false)
  assert.equal(send(1),false)
  assert.deepEqual(draw(),['DCDCDU!DC'])
  send(0)
  assert.equal(guest.configure(metrics(byId.get('pixel-7'),false,true),true),true)
  assert.equal(guest.touchDelay(),0)
  assert.equal(send(1),false)
  assert.deepEqual(draw(),['DCDCDU!DCDC'])
})

test('content replacement during MOVE queues one cancellation without re-entering DEX',sdkTest,t=>{
  const {send,draw} = start(t,'Replace')
  send(0); send(2,40)
  assert.deepEqual(draw(),['DMC'])
  assert.equal(send(1),false)
})

test('content replacement inside UP ends the gesture without a second cancellation or click',sdkTest,t=>{
  const {send,draw} = start(t,'Replace')
  send(0); send(1,40)
  assert.deepEqual(draw(),['DU'])
})

test('final teardown sends CANCEL while the guest can still handle it',sdkTest,()=>{
  const {guest,draw,controls} = runtime(dex ??= compileJava(source),'Teardown')
  try {
    draw()
    guest.pointer(0,controls[0].x+10,controls[0].y+10)
    assert.equal(guest.finished(),false)
  } finally { guest.destroy() }
  assert.equal(guest.finished(),true)
})

test('a captured drag survives repeated guest collections and preserves down time',sdkTest,t=>{
  const {send,draw} = start(t,'Series')
  send(0)
  for(let i=0;i<1200;i++) send(2,1,i%500,61)
  send(1,1)
  assert.deepEqual(draw(),['events 1202'])
})
