import assert from 'node:assert/strict'
import test from 'node:test'
import {compileJava,runtime,sdkTest} from './dex-helpers.mjs'

const source = `
import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.widget.TextView;
import java.util.concurrent.Executor;
import java.util.Objects;

abstract class Screen extends Activity {
    String text = "";
    TextView view;
    Handler handler;
    void note(String value) {
        text += Looper.myLooper()==Looper.getMainLooper() ? value : "worker";
        view.setText(text);
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        view=new TextView(this);
        handler=new Handler(Looper.getMainLooper());
        view.setText("pending");
        start();
        setContentView(view);
    }
    abstract void start();
}
class MovePost extends Screen {
    void start() {
        view.setOnTouchListener((target,event) -> {
            if (event.getActionMasked() == 2) {
                note("M");
                target.post(() -> note("P"));
            }
            return true;
        });
    }
}
class Ordered extends Screen {
    void start() {
        Executor executor = getMainExecutor();
        if (executor != getApplicationContext().getMainExecutor()) note("wrong");
        executor.execute(()->note("A"));
        view.post(()->note("B"));
        view.postDelayed(()->note("Z"),60);
        Runnable cancelled = ()->note("gone");
        view.postDelayed(cancelled,30);
        view.removeCallbacks(cancelled);
        handler.postDelayed(()->note("C"),20);
        view.postDelayed(()->note("D"),20);
        view.postDelayed(()->note("E"),20);
        handler.postAtTime(()->note("F"),SystemClock.uptimeMillis()+50);
    }
}
class Front extends Screen {
    void start() {
        Runnable removed = () -> note("bad");
        handler.post(() -> note("E"));
        handler.postAtFrontOfQueue(() -> note("D"));
        handler.postAtFrontOfQueue(() -> {
            note("A");
            handler.postAtFrontOfQueue(() -> note("C"));
            handler.postAtFrontOfQueue(() -> note("B"));
        });
        if (!handler.postAtFrontOfQueue(removed) || !handler.hasCallbacks(removed)) note("missing");
        handler.removeCallbacks(removed);
        if (handler.hasCallbacks(removed)) note("still queued");
        note("S");
    }
}
class Tokens extends Screen {
    void start() {
        Object first = new Object(), second = new Object();
        Runnable kept = ()->note("kept");
        Runnable gone = ()->note("gone");
        handler.postDelayed(gone,first,9);
        handler.postDelayed(kept,second,9);
        handler.removeCallbacksAndMessages(first);
        if (handler.hasCallbacks(gone) || !handler.hasCallbacks(kept)) note("wrong");
        handler.postAtTime(gone,second,SystemClock.uptimeMillis()+5);
        handler.removeCallbacks(gone,second);
        handler.postDelayed(()->{ note("/A"); handler.removeCallbacks(gone); },20);
        handler.postDelayed(gone,20);
        view.postDelayed(gone,20);
    }
}
class Animating extends Screen implements Runnable {
    int count;
    void start() {
        view.postOnAnimation(this);
        view.postOnAnimationDelayed(()->note("F"),24);
        view.postDelayed(()->note("T"),12);
    }
    public void run() {
        note(Integer.toString(++count));
        if (count<3) view.postOnAnimation(this);
    }
}
class Repost extends Screen implements Runnable {
    void start() { view.postDelayed(this,3); }
    public void run() {
        for(int i=0;i<600;i++) new Object();
        note(".");
        view.postDelayed(this,3);
    }
}
class Overload extends Screen {
    void start() {
        for(int i=0;i<129;i++) handler.postDelayed(()->note("X"),50);
    }
}
class GuestMethods extends Screen {
    static class Value {
        int code;
        Value(int n) { code=n; }
        public int hashCode() { return code+10; }
        public String toString() { return "V"+code; }
        public boolean equals(Object x) { return x instanceof Value && ((Value)x).code==code; }
    }
    void start() {
        Value value = new Value(7);
        if (Objects.requireNonNull(value)!=value || !Objects.equals(value,new Value(7))
            || Objects.equals(null,value) || Objects.hashCode(value)!=17 || Objects.hashCode(null)!=0) note("wrong");
        note(Objects.toString(value)+"/"+Objects.toString(null,"missing")+"/");
        int a = Objects.hash(value,new Value(1),null,"x");
        note(Integer.toString(a));
        try { Objects.requireNonNull(null,"empty"); }
        catch (NullPointerException expected) { note("/"+expected.getMessage()); }
    }
}
class Logger extends Screen {
    void start() {
        Throwable e = new IllegalArgumentException("test");
        int result = Log.v("tag","msg")+Log.d("tag","msg",e)+Log.i("tag","msg")+Log.w("tag",e)
            +Log.e("tag","msg")+Log.println(Log.ERROR,"tag","msg");
        note(result+"/"+Log.isLoggable("tag",Log.INFO)+"/"+Log.getStackTraceString(e));
    }
}
`
let image
function open(t,name) {
  image??=compileJava(source,33)
  let now=2000
  const timer=t.mock.method(performance,'now',()=>now)
  t.after(()=>timer.mock.restore())
  const result=runtime(image,name)
  t.after(()=>result.guest.close())
  return {...result,advance:ms=>{now+=ms}}
}

test('View and Handler deadlines agree with uptime, attachment, cancellation and main executor order',sdkTest,t=>{
  const {guest,advance,draw}=open(t,'Ordered')
  assert.deepEqual(draw(),['AB'])
  assert.equal(guest.wakeDelay(),20)
  advance(19)
  assert.equal(guest.wake(),false)
  advance(1)
  assert.equal(guest.wake(),true)
  assert.deepEqual(draw(),['ABCDE'])
  assert.equal(guest.wakeDelay(),30)
  advance(40)
  assert.equal(guest.wake(),true)
  assert.deepEqual(draw(),['ABCDEFZ'])
  assert.equal(guest.wakeDelay(),0)
})

test('View.post from a motion sample runs on the next turn with a separate callback budget',sdkTest,t=>{
  const {guest,draw}=open(t,'MovePost')
  assert.deepEqual(draw(),['pending'])
  assert.equal(guest.pointer(0,50,300),true)
  assert.equal(guest.pointer(2,55,300),true)
  assert.deepEqual(draw(),['M'])
  assert.equal(guest.wakeDelay(),1)
  assert.equal(guest.wake(),true)
  assert.deepEqual(draw(),['MP'])
  assert.equal(guest.wakeDelay(),0)
})

test('front-of-queue posts are LIFO, cancellable and never interrupt the current callback',sdkTest,t=>{
  const {guest,draw}=open(t,'Front')
  assert.deepEqual(draw(),['SABCDE'])
  assert.equal(guest.wakeDelay(),0)
})

test('cancellation by object token, by owner and during sibling dispatch',sdkTest,t=>{
  const {guest,advance,draw}=open(t,'Tokens')
  assert.equal(guest.wakeDelay(),9)
  advance(25)
  assert.equal(guest.wake(),true)
  assert.deepEqual(draw(),['kept/Agone'])
  assert.equal(guest.wakeDelay(),0)
})

test('View.postOnAnimation is frame-bound and self-reposting waits for a fresh frame',sdkTest,t=>{
  const {guest,draw,advance}=open(t,'Animating')
  for(let i=0;i<3;i++) {
    assert.equal(guest.frameDelay(),1)
    assert.equal(guest.frame(i),true)
    assert.deepEqual(draw(),['123'.slice(0,i+1)])
  }
  assert.equal(guest.frameDelay(),24)
  assert.equal(guest.wakeDelay(),12)
  advance(12)
  assert.equal(guest.wake(),true)
  assert.deepEqual(draw(),['123T'])
  assert.equal(guest.frame(20),false)
  advance(12)
  assert.equal(guest.frame(22),true)
  assert.deepEqual(draw(),['123TF'])
  assert.equal(guest.wakeDelay(),0)
  assert.equal(guest.frameDelay(),0)
})

test('delayed posts remain traced during collection and pause in background',sdkTest,t=>{
  const {guest,draw,advance}=open(t,'Repost')
  for(let i=0;i<20;i++) {
    if(i===10) {
      guest.suspend(true)
      advance(99)
      assert.equal(guest.wakeDelay(),0)
      assert.equal(guest.wake(),false)
      guest.suspend(false)
    }
    advance(3)
    assert.equal(guest.wake(),true)
    assert.deepEqual(draw(),['.'.repeat(i+1)])
  }
  assert.equal(guest.wakeDelay(),3)
  guest.close()
  assert.equal(guest.wake(),false)
  assert.equal(guest.wakeDelay(),0)
})

test('pending main-looper records have a hard cap',sdkTest,t=>{
  assert.throws(()=>open(t,'Overload'),/Too many pending Android callbacks/)
})

test('Objects helpers dispatch to the guest and preserve null semantics',sdkTest,t=>{
  const {draw}=open(t,'GuestMethods')
  assert.deepEqual(draw(),['V7/missing/'+((((1*31+17)*31+11)*31+0)*31+120)+'/empty'])
})

test('Log returns zero bytes written and supplies guest diagnostics without a host sink',sdkTest,t=>{
  const {draw}=open(t,'Logger')
  assert.deepEqual(draw(),['0/true/java.lang.IllegalArgumentException: test\n'])
})

