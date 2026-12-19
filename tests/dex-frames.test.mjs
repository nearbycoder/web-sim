import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

// One stock D8 image. Keep uptime and the host's presentation timestamp
// independent so a frame tick cannot accidentally satisfy a delayed job.
const source = `
import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Choreographer;
import android.view.Choreographer.FrameCallback;
import android.widget.Button;
import java.util.concurrent.locks.LockSupport;

abstract class Screen extends Activity {
    Thread main;
    Handler handler;
    Choreographer clock;
    Button label;
    String trace = "";
    public void onCreate(Bundle state) {
        super.onCreate(state);
        main = Thread.currentThread();
        handler = new Handler(Looper.getMainLooper());
        clock = Choreographer.getInstance();
        label = new Button(this);
        label.setAllCaps(false);
        label.setText("pending");
        label.setOnClickListener(v -> pressed());
        setContentView(label);
        begin();
    }
    abstract void begin();
    void pressed() {}
    void show(String text) {
        label.setText(Thread.currentThread() == main && Looper.myLooper() == handler.getLooper() &&
            Choreographer.getInstance() == clock ? text : "wrong clock");
    }
}
class Repost extends Screen implements FrameCallback {
    int count;
    void begin() { clock.postFrameCallback(this); }
    public void doFrame(long nanos) {
        show(++count + "/" + nanos);
        if (count < 3) clock.postFrameCallback(this);
    }
}
class Batch extends Screen {
    void begin() {
        FrameCallback b = time -> trace += "B" + time;
        clock.postFrameCallback(time -> {
            trace += "A" + time;
            clock.removeFrameCallback(b);
            clock.postFrameCallback(next -> show(trace + "/C" + next));
            handler.post(() -> show(trace + "/main"));
        });
        clock.postFrameCallback(b);
    }
}
class Cancel extends Screen {
    FrameCallback removed = time -> show("unexpected");
    FrameCallback next = time -> show("next");
    void begin() {
        clock.postFrameCallback(removed);
        clock.postFrameCallbackDelayed(t -> show("kept"),10);
        clock.postFrameCallback(removed);
        clock.postFrameCallbackDelayed(removed,1);
        clock.removeFrameCallback(removed);
        clock.removeFrameCallback(removed);
        clock.postFrameCallbackDelayed(next,40);
    }
    void pressed() {
        clock.removeFrameCallback(next);
        show("cancelled");
    }
}
class Deferred extends Screen {
    void begin() {
        clock.postFrameCallbackDelayed(t -> show(trace += "L"),50);
        clock.postFrameCallbackDelayed(t -> show(trace += "E"),10);
        clock.postFrameCallbackDelayed(t -> show(trace += "I"),-1);
        clock.postFrameCallbackDelayed(t -> show(trace += "Z"),0);
    }
}
class Lifetime extends Screen {
    void begin() {
        String token = "retained-" + System.currentTimeMillis();
        clock.postFrameCallback(t -> show(token + "/" + t));
    }
    void pressed() {
        Object[] p = new Object[550];
        for (int i=0; i<p.length; i++) p[i] = new Object();
        if(p[0] != p[549]) show("ready");
    }
}
class FrameSignal extends Screen {
    Thread worker;
    void begin() {
        worker = new Thread(() -> {
            LockSupport.park(this);
            trace += "W";
            handler.post(() -> show(trace));
        });
        worker.start();
        clock.postFrameCallback(time -> {
            if (LockSupport.getBlocker(worker) == this) trace += "F";
            LockSupport.unpark(worker);
            handler.post(() -> trace += "M");
        });
    }
}
class MixedClocks extends Screen {
    void begin() {
        clock.postFrameCallbackDelayed(t -> show(trace += "F"),40);
        new Thread(() -> waitFor(10000000L,"A")).start();
        new Thread(() -> waitFor(80000000L,"B")).start();
    }
    void waitFor(long nanos,String token) {
        LockSupport.parkNanos(nanos);
        handler.post(() -> show(trace += token));
    }
}
class WorkerClock extends Screen {
    void begin() { new Thread(() -> Choreographer.getInstance()).start(); }
}
class Overflow extends Screen {
    void begin() {
        FrameCallback event = n -> {};
        for (int i=0; i<65; i++) clock.postFrameCallback(event);
    }
}
`

let image
function open(t,name) {
  image??=compileJava(source)
  let now=2000
  const timer=t.mock.method(performance,'now',()=>now)
  t.after(()=>timer.mock.restore())
  const result=runtime(image,name)
  t.after(()=>result.guest.close())
  return {...result,advance:ms=>{now+=ms}}
}

test('one guest callback per frame receives rounded nanoseconds, including the full high word',sdkTest,t=>{
  const {guest,draw}=open(t,'Repost')
  assert.deepEqual(draw(),['pending'])
  for(const [i,ms] of [99.25000065,4294.967297,86400000.125001].entries()) {
    assert.equal(guest.frameDelay(),1)
    assert.equal(guest.frame(ms),true)
    assert.deepEqual(draw(),[(i+1)+'/'+Math.round(ms*1e6)])
  }
  assert.equal(guest.frameDelay(),0)
  assert.equal(guest.frame(86400001),false)
})

test('ready callbacks form one ordered batch and a post from doFrame waits for the next tick',sdkTest,t=>{
  const {guest,draw}=open(t,'Batch')
  assert.equal(guest.frame(10.5),true)
  assert.deepEqual(draw(),['A10500000B10500000/main'])
  assert.equal(guest.frameDelay(),1)
  assert.equal(guest.frame(12),true)
  assert.deepEqual(draw(),['A10500000B10500000/C12000000'])
  assert.equal(guest.frameDelay(),0)
})

test('removing one listener cancels all of its pending records and keeps its neighbors',sdkTest,t=>{
  const {guest,draw,click,advance}=open(t,'Cancel')
  assert.equal(guest.frameDelay(),10)
  advance(1)
  assert.equal(guest.frame(1),false)
  assert.deepEqual(draw(),['pending'])
  advance(9)
  assert.equal(guest.frame(10),true)
  assert.deepEqual(draw(),['kept'])
  assert.equal(guest.frameDelay(),30)
  assert.deepEqual(click(),['cancelled'])
  advance(100)
  assert.equal(guest.frameDelay(),0)
  assert.equal(guest.frame(110),false)
})

test('uptime gates delayed frames independently of the presentation time and pauses delivery',sdkTest,t=>{
  const {guest,draw,advance}=open(t,'Deferred')
  assert.equal(guest.frameDelay(),1)
  assert.equal(guest.frame(12000),true)
  assert.deepEqual(draw(),['IZ'])
  assert.equal(guest.frameDelay(),10)
  advance(9)
  assert.equal(guest.frameDelay(),1)
  assert.equal(guest.frame(12009),false)
  advance(1)
  assert.equal(guest.frame(12010),true)
  assert.deepEqual(draw(),['IZE'])
  assert.equal(guest.frameDelay(),40)
  guest.suspend(true)
  advance(55)
  assert.equal(guest.frameDelay(),0)
  assert.equal(guest.frame(12065),false)
  guest.suspend(false)
  assert.equal(guest.frameDelay(),1)
  assert.equal(guest.frame(12066),true)
  assert.deepEqual(draw(),['IZEL'])
  assert.equal(guest.frameDelay(),0)
})

test('a queued guest listener and its captured string survive heap collection',sdkTest,t=>{
  t.mock.method(Date,'now',()=>1700000000000)
  const {guest,draw,click}=open(t,'Lifetime')
  assert.deepEqual(draw(),['pending'])
  assert.deepEqual(click(),['ready'])
  assert.equal(guest.frame(1.25),true)
  assert.deepEqual(draw(),['retained-1700000000000/1250000'])
})

test('a frame can unpark a worker after main-loop callbacks drain',sdkTest,t=>{
  const {guest,draw}=open(t,'FrameSignal')
  assert.equal(guest.workerDelay(),0)
  assert.equal(guest.frame(123.5),true)
  assert.deepEqual(draw(),['FMW'])
  assert.equal(guest.frameDelay(),0)
  assert.equal(guest.wake(),false)
})

test('the shared wakeup follows the nearest timer and leaves ready frames to requestAnimationFrame',sdkTest,t=>{
  const {guest,draw,advance}=open(t,'MixedClocks')
  assert.equal(guest.workerDelay(),10)
  assert.equal(guest.frameDelay(),40)
  assert.equal(guest.wakeDelay(),10)
  advance(10)
  assert.equal(guest.wake(),true)
  assert.deepEqual(draw(),['A'])
  assert.equal(guest.wakeDelay(),30)
  advance(30)
  assert.equal(guest.wake(),false)
  assert.equal(guest.frameDelay(),1)
  assert.equal(guest.wakeDelay(),40)
  assert.equal(guest.frame(40.5),true)
  assert.deepEqual(draw(),['AF'])
  advance(40)
  assert.equal(guest.wake(),true)
  assert.deepEqual(draw(),['AFB'])
  assert.equal(guest.wakeDelay(),0)
})

test('closing a task invalidates queued frame and worker callbacks',sdkTest,t=>{
  const {guest,advance}=open(t,'MixedClocks')
  assert.equal(guest.frameDelay(),40)
  assert.equal(guest.workerDelay(),10)
  guest.close()
  advance(100)
  assert.equal(guest.frameDelay(),0)
  assert.equal(guest.workerDelay(),0)
  assert.equal(guest.wakeDelay(),0)
  assert.equal(guest.frame(100),false)
  assert.equal(guest.wake(),false)
})

test('workers without a main Looper cannot get a guest Choreographer',sdkTest,t=>{
  assert.throws(()=>open(t,'WorkerClock'),/Choreographer requires a main looper/)
})
test('the guest frame queue is bounded',sdkTest,t=>{
  assert.throws(()=>open(t,'Overflow'),/Too many pending Android frame callbacks/)
})
