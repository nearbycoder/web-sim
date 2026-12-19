import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'
import { byId, metrics } from '../runtime/devices.mjs'

const source = `
import android.app.Activity;
import android.os.Bundle;
import android.animation.*;
import android.graphics.Path;
import android.view.Choreographer;
import android.view.WindowInsetsAnimation;
import android.view.animation.*;
import android.widget.Button;

abstract class Screen extends Activity {
    Button label;
    String trace = "";
    ValueAnimator anim;
    int step;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        label = new Button(this);
        label.setAllCaps(false);
        label.setText("pending");
        label.setOnClickListener(v -> pressed());
        setContentView(label);
        begin();
    }
    abstract void begin();
    void pressed() {}
    void show(String value) { label.setText(value); }
    void log(String token) { trace += token; show(trace); }
    int percent(float value) { return Math.round(100 * value); }
    ValueAnimator linear() {
        ValueAnimator a = ValueAnimator.ofFloat(0f,1f).setDuration(100);
        a.setInterpolator(null);
        return a;
    }
    class Events extends AnimatorListenerAdapter {
        public void onAnimationStart(Animator a) { log("S"); }
        public void onAnimationEnd(Animator a) { log(a.isStarted() || a.isRunning() ? "!" : "E"); }
        public void onAnimationCancel(Animator a) { log("C"); }
        public void onAnimationRepeat(Animator a) { log("R"); }
        public void onAnimationPause(Animator a) { log(a.isPaused() ? "P" : "!"); }
        public void onAnimationResume(Animator a) { log(a.isPaused() ? "!" : "U"); }
    }
}
class FramePulse extends Screen {
    void begin() {
        float[] values = new float[] { 2,12,22 };
        anim = ValueAnimator.ofFloat(values);
        values[1] = 42;
        Animator base = anim;
        if (base.getDuration() != 300 || base.getStartDelay() != 0 ||
            base.getListeners() != null || !(base.getInterpolator() instanceof AccelerateDecelerateInterpolator)) {
            show("defaults"); return;
        }
        if (base.setDuration(100) != base) { show("duration"); return; }
        base.addListener(new Events());
        anim.addUpdateListener(a -> {
            if (!a.isStarted() || !a.isRunning()) { log("!"); return; }
            log("/" + percent(a.getAnimatedFraction()) + "," + Math.round((Float)a.getAnimatedValue())
                + "," + a.getCurrentPlayTime() + "," + AnimationUtils.currentAnimationTimeMillis());
        });
        base.start();
        log("|");
    }
}
class DelayRepeat extends Screen {
    void begin() {
        anim = linear();
        anim.setStartDelay(20);
        anim.setRepeatCount(1);
        anim.setRepeatMode(ValueAnimator.REVERSE);
        anim.addListener(new Events());
        anim.addUpdateListener(a -> log("/" + percent(a.getAnimatedFraction())));
        anim.start();
        if (!anim.isStarted() || anim.isRunning() || anim.getTotalDuration() != 220) show("wrong");
    }
    void pressed() { anim.cancel(); anim.cancel(); }
}
class SeekPause extends Screen {
    void begin() {
        anim = ValueAnimator.ofInt(20).setDuration(100);
        anim.setInterpolator(new LinearInterpolator());
        Events events = new Events();
        anim.addListener(events);
        anim.addPauseListener(events);
        anim.addUpdateListener(a -> log(":" + a.getAnimatedValue()));
        anim.setCurrentFraction(.25f);
        if (anim.isStarted() || anim.isRunning() || anim.getCurrentPlayTime()!=25) { log("!"); return; }
        anim.start();
    }
    void pressed() {
        if (++step == 1) anim.pause();
        else if (step == 2) anim.resume();
        else if (step == 3) anim.setCurrentPlayTime(75);
        else anim.end();
    }
}
class NestedCancel extends Screen {
    void begin() {
        anim = linear();
        anim.addListener(new Events());
        anim.addUpdateListener(a -> { log("A"); if(a.getAnimatedFraction() >= .5f) a.cancel(); });
        anim.addUpdateListener(a -> log("B"));
        anim.start();
        log("|");
    }
}
class GuestCurve extends Screen {
    void begin() {
        anim = linear();
        anim.setInterpolator(t -> t*t);
        anim.addUpdateListener(a -> log("/" + percent((Float)a.getAnimatedValue())));
        anim.setCurrentFraction(.5f);
        anim.start();
        log("|");
    }
}
class Curves extends Screen {
    void begin() {
        TimeInterpolator[] curves = {
            new LinearInterpolator(),new AccelerateDecelerateInterpolator(),new AccelerateInterpolator(),
            new DecelerateInterpolator(1.5f),new CycleInterpolator(1),new AnticipateInterpolator(),
            new OvershootInterpolator(),new AnticipateOvershootInterpolator(),new BounceInterpolator(),
            new PathInterpolator(.5f,0),new PathInterpolator(1f/3,0,2f/3,0)
        };
        for (TimeInterpolator c:curves) log("/" + percent(c.getInterpolation(.25f)));
        WindowInsetsAnimation inset = new WindowInsetsAnimation(1,new AccelerateInterpolator(.5f),100);
        inset.setFraction(.5f);
        log("/" + percent(inset.getInterpolatedFraction()));
        Path p = new Path();
        p.moveTo(0,0); p.lineTo(.25f,.5f); p.lineTo(1,1);
        PathInterpolator c = new PathInterpolator(p);
        p.reset();
        log("/" + percent(c.getInterpolation(.625f)));
        try { new PathInterpolator(-1,1); } catch (IllegalArgumentException e) { log("X"); }
        try { new PathInterpolator(p); } catch (IllegalArgumentException e) { log("Y"); }
    }
}
class ListenerSnapshot extends Screen {
    ValueAnimator.AnimatorUpdateListener next = value -> log("N");
    ValueAnimator.AnimatorUpdateListener first = new ValueAnimator.AnimatorUpdateListener() {
        public void onAnimationUpdate(ValueAnimator a) {
            log("A");
            a.removeUpdateListener(this);
            a.addUpdateListener(next);
            Choreographer.getInstance().postFrameCallback(nanos -> log("F"));
        }
    };
    void begin() {
        anim = linear();
        anim.addUpdateListener(first);
        anim.addUpdateListener(value -> log("B"));
        anim.start();
        log("|");
    }
    void pressed() {
        anim.removeAllUpdateListeners();
        anim.addUpdateListener(value -> log("C"));
    }
}
class AnimatorChurn extends Screen {
    static int count;
    void begin() {
        if (++count != 1) { show("fresh"); return; }
        ValueAnimator local = linear();
        local.setRepeatCount(ValueAnimator.INFINITE);
        if (local.getTotalDuration()!=Animator.DURATION_INFINITE) { show("!"); return; }
        local.addUpdateListener(a -> show("value="+percent((Float)a.getAnimatedValue())));
        local.start();
    }
    void pressed() {
        Object[] churn = new Object[600];
        for (int i=0;i<churn.length;i++) churn[i]=new Object();
        show("retained");
    }
}
class AnimationToggle extends Screen {
    void begin() { show("ready"); }
    void pressed() {
        if (ValueAnimator.areAnimatorsEnabled() || ValueAnimator.getDurationScale()!=0f) { show("!"); return; }
        anim = linear();
        anim.addListener(new Events());
        anim.addUpdateListener(a -> log("/" + percent(a.getAnimatedFraction())));
        anim.start();
    }
}
class AnimateOther extends Screen {
    void begin() {
        anim = linear();
        ValueAnimator other = linear();
        other.addUpdateListener(v->log("B"));
        anim.addUpdateListener(v->{
            log("A");
            if (++step==2) {
                other.start();
                Choreographer.getInstance().postFrameCallback(nanos -> log("F"));
            }
            if (step==3) other.cancel();
        });
        anim.start();
    }
}
class Throws extends Screen {
    void begin() {
        ValueAnimator a = linear();
        try { a.setDuration(-50); } catch (IllegalArgumentException bad) { log("D"); }
        a.setStartDelay(-5);
        if (a.getStartDelay()!=0) log("!");
        a.setInterpolator(value -> { throw new IllegalArgumentException("curve"); });
        try { a.setCurrentFraction(0); } catch (IllegalArgumentException e) { log("I"); }
        a.setInterpolator(null);
        a.addUpdateListener(v -> { throw new IllegalArgumentException("update"); });
        try { a.start(); } catch (IllegalArgumentException e) { log("L"); }
        a.removeAllUpdateListeners();
        a.cancel();
        a.addUpdateListener(v -> log("U"));
        a.setCurrentFraction(.5f);
    }
}
class Flip extends Screen {
    void begin() {
        anim = linear();
        anim.addListener(new AnimatorListenerAdapter() {
            public void onAnimationStart(Animator a,boolean reversed) { log(reversed ? "R" : "S"); }
            public void onAnimationEnd(Animator a,boolean reversed) { log(reversed ? "r" : "e"); }
        });
        anim.addUpdateListener(a->log("/" + percent(a.getAnimatedFraction())));
        anim.reverse();
    }
    void pressed() { anim.reverse(); }
}
class PauseScreen extends Screen {
    void begin() {
        anim = linear();
        anim.addUpdateListener(a -> log("/" + percent(a.getAnimatedFraction())));
        anim.start();
    }
    protected void onPause() { super.onPause(); anim.pause(); }
    protected void onResume() { super.onResume(); anim.resume(); }
}
`

let dex
function open(t,name) {
  dex ??= compileJava(source)
  let now=2000
  const clock=t.mock.method(performance,'now',()=>now)
  t.after(()=>clock.mock.restore())
  const session=runtime(dex,name)
  t.after(()=>session.guest.close())
  return {...session,at:ms=>{now=2000+ms},pulse(ms) {
    now=2000+ms
    assert.equal(session.guest.frame(now),true)
    return session.draw()[0]
  }}
}

test('ValueAnimator runs an immediate sample then locked frame callbacks and releases the frame clock',sdkTest,t=>{
  const {guest,draw,pulse}=open(t,'FramePulse')
  const start='S/0,2,0,2000|'
  assert.deepEqual(draw(),[start])
  assert.equal(guest.frameDelay(),1)
  const first=start+'/0,2,0,2010'
  assert.equal(pulse(10.5),first)
  const quarter=first+'/15,5,25,2035'
  assert.equal(pulse(35),quarter)
  const middle=quarter+'/50,12,50,2060'
  assert.equal(pulse(60),middle)
  assert.equal(pulse(110),middle+'/100,22,100,2110E')
  assert.equal(guest.frameDelay(),0)
  assert.equal(guest.frame(2120),false)
})

test('a delayed reverse repeat uses the first frame as its epoch, sleeps and ends at the original endpoint',sdkTest,t=>{
  const {guest,draw,pulse}=open(t,'DelayRepeat')
  assert.deepEqual(draw(),['pending'])
  assert.equal(guest.frame(2000),false)
  assert.equal(guest.frameDelay(),20)
  assert.equal(guest.wakeDelay(),20)
  assert.equal(pulse(20),'S/0')
  assert.equal(pulse(120),'S/0R/100')
  assert.equal(pulse(160),'S/0R/100/60')
  assert.equal(pulse(220),'S/0R/100/60/0E')
  assert.equal(guest.frameDelay(),0)
})

test('cancelling before a delay expires delivers start/cancel/end synchronously exactly once',sdkTest,t=>{
  const {guest,draw,click}=open(t,'DelayRepeat')
  draw()
  assert.deepEqual(click(),['SCE'])
  assert.equal(guest.frameDelay(),0)
})

test('seek and pause preserve the time offset, boxed integer values and listener order',sdkTest,t=>{
  const {guest,draw,click,pulse,at}=open(t,'SeekPause')
  assert.deepEqual(draw(),[':5S:5'])
  assert.equal(pulse(0),':5S:5:5')
  assert.equal(pulse(25),':5S:5:5:10')
  assert.deepEqual(click(),[':5S:5:5:10P'])
  assert.equal(guest.frameDelay(),0)
  at(225)
  assert.deepEqual(click(),[':5S:5:5:10PU'])
  assert.equal(pulse(235),':5S:5:5:10PU:12')
  assert.deepEqual(click(),[':5S:5:5:10PU:12:15'])
  assert.deepEqual(click(),[':5S:5:5:10PU:12:15:20E'])
  assert.equal(guest.frameDelay(),0)
})

test('a guest update can cancel synchronously inside a frame callback',sdkTest,t=>{
  const {guest,draw,pulse}=open(t,'NestedCancel')
  assert.deepEqual(draw(),['SAB|'])
  assert.equal(pulse(0),'SAB|AB')
  assert.equal(pulse(50),'SAB|ABACEB')
  assert.equal(guest.frameDelay(),0)
})

test('custom DEX interpolators run synchronously on seek, start and actual frame delivery',sdkTest,t=>{
  const {draw,pulse}=open(t,'GuestCurve')
  assert.deepEqual(draw(),['/25/25|'])
  assert.equal(pulse(0),'/25/25|/25')
  assert.equal(pulse(25),'/25/25|/25/56')
})

test('SDK interpolation, path ownership and WindowInsetsAnimation share float behavior',sdkTest,t=>{
  const {draw}=open(t,'Curves')
  assert.deepEqual(draw(),['/25/15/6/58/100/-8/86/-12/63/6/2/50/75XY'])
})

test('listener mutation is safe and applies to the next update',sdkTest,t=>{
  const {draw,click,pulse}=open(t,'ListenerSnapshot')
  assert.deepEqual(draw(),['AB|'])
  assert.equal(pulse(0),'AB|FBN')
  click()
  assert.equal(pulse(10),'AB|FBNC')
})

test('a running local animator survives GC and releases callbacks on activity recreation',sdkTest,t=>{
  const {guest,draw,click,pulse}=open(t,'AnimatorChurn')
  assert.deepEqual(draw(),['value=0'])
  pulse(0)
  for(let i=0;i<4;i++) assert.deepEqual(click(),['retained'])
  assert.equal(pulse(75),'value=75')
  guest.configure(metrics(byId.get('galaxy-z-fold8'),true,false),false)
  assert.deepEqual(draw(),['fresh'])
  assert.equal(guest.frameDelay(),0)
  assert.equal(guest.frame(2080),false)
})

test('disabled motion ends at the target on the next frame with no idle animation loop',sdkTest,t=>{
  const {guest,draw,click,pulse}=open(t,'AnimationToggle')
  draw()
  guest.reduceMotion(true)
  assert.deepEqual(click(),['S/0'])
  assert.equal(pulse(0),'S/0/100E')
  assert.equal(guest.frameDelay(),0)
})

test('starting another animation in a frame samples immediately but defers its pulse',sdkTest,t=>{
  const {draw,pulse}=open(t,'AnimateOther')
  assert.deepEqual(draw(),['A'])
  assert.equal(pulse(0),'AAB')
  assert.equal(pulse(25),'AABFA')
})

test('guest exceptions cross nested animator delivery and remain catchable by the SDK caller',sdkTest,t=>{
  const {guest,draw}=open(t,'Throws')
  assert.deepEqual(draw(),['DILU'])
  assert.equal(guest.frameDelay(),0)
})

test('reverse from idle and in flight carries direction to the two-argument adapter',sdkTest,t=>{
  const {draw,click,pulse}=open(t,'Flip')
  assert.deepEqual(draw(),['R/100'])
  assert.equal(pulse(0),'R/100/100')
  assert.equal(pulse(25),'R/100/100/75')
  click()
  assert.equal(pulse(50),'R/100/100/75/100e')
})

test('Activity pause suspends frame demand, preserving explicit pause duration on resume',sdkTest,t=>{
  const {guest,draw,pulse,at}=open(t,'PauseScreen')
  assert.deepEqual(draw(),['/0'])
  assert.equal(pulse(0),'/0/0')
  assert.equal(pulse(20),'/0/0/20')
  guest.suspend(true)
  assert.equal(guest.frameDelay(),0)
  assert.equal(guest.frame(2080),false)
  at(120)
  guest.suspend(false)
  assert.equal(pulse(130),'/0/0/20/30')
})
