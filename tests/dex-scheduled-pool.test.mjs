import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

const source = `
import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.Button;
import java.lang.reflect.Method;
import java.util.concurrent.*;
import java.util.concurrent.locks.LockSupport;

abstract class ScheduledProbe extends Activity {
    ScheduledThreadPoolExecutor pool = new ScheduledThreadPoolExecutor(1);
    Handler handler;
    Button label;
    String trace = "";
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        handler = new Handler(Looper.getMainLooper());
        label = new Button(this);
        label.setAllCaps(false);
        label.setText("ready");
        label.setOnClickListener(v -> pressed());
        setContentView(label);
        try { runTest(); }
        catch (Exception unexpected) { show("unexpected"); }
    }
    void show(String value) { label.setText(value); }
    abstract void runTest() throws Exception;
    void pressed() {}
}
class PolicyLookup extends ScheduledProbe {
    void runTest() throws Exception {
        Method setter = ScheduledThreadPoolExecutor.class.getMethod("setRemoveOnCancelPolicy", boolean.class);
        Method getter = ScheduledThreadPoolExecutor.class.getDeclaredMethod("getRemoveOnCancelPolicy");
        ExecutorService plain = Executors.newSingleThreadExecutor();
        if (setter.getReturnType() != void.class || setter.getParameterCount() != 1 ||
            setter.getParameterTypes()[0] != boolean.class || getter.getReturnType() != boolean.class ||
            getter.getParameterCount() != 0 || setter.getDeclaringClass() != pool.getClass() ||
            getter.getModifiers() != 1 || plain instanceof ScheduledThreadPoolExecutor ||
            !Boolean.FALSE.equals(getter.invoke(pool))) return;
        try { ScheduledThreadPoolExecutor.class.getMethod("setRemoveOnCancelPolicy", Boolean.class); }
        catch (NoSuchMethodException expected) { trace += "signature"; }
        try { setter.invoke(plain,true); }
        catch (IllegalArgumentException expected) { trace += "/receiver"; }
        try { setter.invoke(pool,1); }
        catch (IllegalArgumentException expected) { trace += "/argument"; }
        try { setter.invoke(null,true); }
        catch (NullPointerException expected) { trace += "/null"; }
        if (setter.invoke(pool, true) == null && pool.getRemoveOnCancelPolicy() &&
            Boolean.TRUE.equals(getter.invoke(pool))) trace += "/set";
        pool.setRemoveOnCancelPolicy(false);
        show(trace + "/" + getter.invoke(pool));
    }
}
class RemoveDelayed extends ScheduledProbe {
    ScheduledFuture<?> delayed;
    void runTest() throws Exception {
        ScheduledThreadPoolExecutor.class.getMethod("setRemoveOnCancelPolicy", boolean.class).invoke(pool,true);
        for (int i=0;i<140;i++) {
            ScheduledFuture<?> job = pool.schedule(() -> { trace += "!"; },1,TimeUnit.DAYS);
            if (!job.cancel(false) || job.cancel(true) || !job.isDone() || !job.isCancelled()) return;
        }
        ScheduledFuture<?> first = pool.schedule(() -> { trace += "!"; },10,TimeUnit.MILLISECONDS);
        delayed = pool.schedule(() -> {
            trace += Looper.myLooper() == null ? "worker" : "!";
            handler.post(() -> show(trace + "/" + delayed.isDone() + "/" + pool.getQueue().isEmpty()));
        },20,TimeUnit.MILLISECONDS);
        handler.postDelayed(() -> trace += "handler/",15);
        first.cancel(false);
        try { first.get(); }
        catch (CancellationException expected) { show("remaining " + pool.getQueue().size()); }
    }
}
class RetainCancelled extends ScheduledProbe {
    void runTest() {
        ScheduledFuture<?> cancelled = pool.schedule(() -> { show("unexpected"); },1,TimeUnit.NANOSECONDS);
        cancelled.cancel(true);
        show(pool.getRemoveOnCancelPolicy() + "/" + pool.getQueue().size());
    }
    void pressed() { show("after " + pool.getQueue().size()); }
}
class ShutdownDelayed extends ScheduledProbe {
    void runTest() {
        pool.schedule(() -> handler.post(() -> show("drained/" + pool.isTerminated())),5,TimeUnit.MILLISECONDS);
        pool.shutdown();
        show("shutdown/" + pool.isTerminated());
    }
}
class DrainDelayed extends ScheduledProbe {
    void runTest() {
        pool.schedule(() -> { show("unexpected"); },10,TimeUnit.MILLISECONDS);
        pool.schedule(() -> { show("unexpected"); },20,TimeUnit.MILLISECONDS);
        show(pool.shutdownNow().size() + "/" + pool.isTerminated() + "/" + pool.getQueue().size());
    }
}
class FactoryWait extends ScheduledProbe {
    void runTest() throws Exception {
        ScheduledExecutorService factory = Executors.newScheduledThreadPool(1, r -> new Thread(r, "custom"));
        if (!(factory instanceof ScheduledThreadPoolExecutor)) return;
        Thread main = Thread.currentThread();
        ScheduledFuture<String> result = factory.schedule(() -> {
            LockSupport.unpark(main);
            return Thread.currentThread().getName();
        },0,TimeUnit.SECONDS);
        LockSupport.park();
        show(result.get());
    }
}
class DueDuringWait extends ScheduledProbe {
    void runTest() {
        Thread main = Thread.currentThread();
        handler.postDelayed(() -> { trace += "/ui"; show(trace); }, 2);
        pool.schedule(() -> { trace += "!"; }, 3, TimeUnit.MILLISECONDS).cancel(false);
        pool.schedule(() -> {
            trace += Looper.myLooper() == null ? "worker" : "!";
            LockSupport.unpark(main);
        }, 4, TimeUnit.MILLISECONDS);
        pool.schedule(() -> show(trace + "/later"), 8, TimeUnit.MILLISECONDS);
    }
    void pressed() {
        LockSupport.park();
        trace += "/main";
        show(trace);
    }
}
class DelayedFactory extends ScheduledProbe {
    Thread worker;
    int calls;
    ScheduledFuture<String> answer;
    void runTest() {
        Thread main = Thread.currentThread();
        pool = new ScheduledThreadPoolExecutor(1, r -> {
            calls++;
            if (Thread.currentThread() != main) trace += "!";
            return worker = new Thread(r,"custom");
        });
        pool.setRemoveOnCancelPolicy(true);
        pool.schedule(() -> { trace += "!"; },1,TimeUnit.HOURS).cancel(false);
        answer = pool.schedule(() -> {
            LockSupport.unpark(main);
            return Thread.currentThread().getName();
        },5,TimeUnit.MILLISECONDS);
        handler.postDelayed(() -> show(trace + "/ui"),3);
        pool.shutdown();
        show(calls + "/" + worker.isAlive() + "/" + answer.isDone());
    }
    void pressed() {
        LockSupport.park();
        try { trace += answer.get() + "/" + worker.isAlive() + "/" + pool.isTerminated(); }
        catch (Exception unexpected) { trace = "!"; }
        show(trace);
    }
}
class OverdueGet extends ScheduledProbe {
    ScheduledFuture<String> answer;
    void runTest() {
        handler.postDelayed(() -> show(trace + "/handler"),1);
        pool.schedule(() -> { trace += "a"; },1,TimeUnit.MILLISECONDS);
        pool.schedule(() -> { trace += "!"; },2,TimeUnit.MILLISECONDS).cancel(false);
        answer = pool.schedule(() -> trace + "b",3,TimeUnit.MILLISECONDS);
        pool.schedule(() -> show(trace + "/last"),4,TimeUnit.MILLISECONDS);
    }
    void pressed() {
        try { trace = answer.get(); show(trace + "/" + pool.getQueue().size()); }
        catch (Exception unexpected) { show("!"); }
    }
}
class FactoryFailure extends ScheduledProbe {
    int calls;
    void runTest() {
        pool = new ScheduledThreadPoolExecutor(1, r -> {
            if (++calls == 1) throw new IllegalStateException();
            return new Thread(r,"retry");
        });
        try { pool.schedule(() -> { trace += "!"; },1,TimeUnit.MILLISECONDS); }
        catch (IllegalStateException expected) { trace = "failed"; }
        pool.schedule(() -> show(trace + "/" + Thread.currentThread().getName()),3,TimeUnit.MILLISECONDS);
        show(trace + "/" + calls + "/" + pool.getQueue().size());
    }
}
class CancelAfterShutdown extends ScheduledProbe {
    Thread worker;
    void runTest() {
        pool = new ScheduledThreadPoolExecutor(1, r -> worker = new Thread(r));
        pool.setRemoveOnCancelPolicy(true);
        ScheduledFuture<?> job = pool.schedule(() -> show("!"),1,TimeUnit.HOURS);
        pool.shutdown();
        boolean before = worker.isAlive();
        job.cancel(true);
        show(before + "/" + worker.isAlive() + "/" + pool.isTerminated());
    }
}
class ParallelFactory extends ScheduledProbe {
    int count;
    void runTest() {
        Thread main = Thread.currentThread();
        pool = new ScheduledThreadPoolExecutor(2, r -> new Thread(r,"timer" + ++count));
        pool.schedule(() -> { trace += "!"; },1,TimeUnit.MILLISECONDS).cancel(false);
        pool.schedule(() -> {
            trace += Thread.currentThread().getName();
            LockSupport.unpark(main);
        },3,TimeUnit.MILLISECONDS);
        show("workers/" + count);
    }
    void pressed() {
        LockSupport.park();
        show(trace + "/" + pool.getQueue().size());
    }
}
`

let dex
function open(t, name) {
  dex ??= compileJava(source)
  let now = 1000
  t.mock.method(performance, 'now', () => now)
  const app = runtime(dex, name)
  t.after(() => app.guest.close())
  return {...app, advance: ms => { now += ms }}
}

test('scheduled executor policy reflection checks signatures, argument types and receiver', sdkTest, t => {
  const {draw} = open(t, 'PolicyLookup')
  assert.deepEqual(draw(), ['signature/receiver/argument/null/set/false'])
})

test('remove-on-cancel frees bounded timer slots and preserves neighboring UI and worker deadlines', sdkTest, t => {
  const {draw, guest, advance} = open(t, 'RemoveDelayed')
  assert.deepEqual(draw(), ['remaining 1'])
  assert.equal(guest.wakeDelay(), 15)
  advance(15)
  assert.equal(guest.wake(), true)
  assert.equal(guest.wakeDelay(), 5)
  advance(5)
  assert.equal(guest.wake(), true)
  assert.deepEqual(draw(), ['handler/worker/true/true'])
  assert.equal(guest.wakeDelay(), 0)
  assert.equal(guest.wake(), false)
})

test('a cancelled delay stays queued by default, never runs and retires on its rounded deadline', sdkTest, t => {
  const {draw, guest, click, advance} = open(t, 'RetainCancelled')
  assert.deepEqual(draw(), ['false/1'])
  assert.equal(guest.wakeDelay(), 1)
  assert.equal(guest.wake(), false)
  advance(1)
  assert.equal(guest.wake(), true)
  assert.deepEqual(draw(), ['false/1'])
  assert.deepEqual(click(), ['after 0'])
  assert.equal(guest.wakeDelay(), 0)
})

test('graceful shutdown preserves delayed tasks and immediate shutdown returns them without running', sdkTest, t => {
  const {guest, draw, advance} = open(t, 'ShutdownDelayed')
  assert.deepEqual(draw(), ['shutdown/false'])
  advance(5)
  assert.equal(guest.wake(), true)
  assert.deepEqual(draw(), ['drained/true'])
  assert.equal(guest.wakeDelay(), 0)
})
test('shutdownNow removes future deadlines', sdkTest, t => {
  const {guest, draw} = open(t, 'DrainDelayed')
  assert.deepEqual(draw(), ['2/true/0'])
  assert.equal(guest.wakeDelay(), 0)
})
test('zero-delay Callable completes through the supplied worker factory while the main thread waits', sdkTest, t => {
  const {guest, draw} = open(t, 'FactoryWait')
  assert.deepEqual(draw(), ['custom'])
  assert.equal(guest.wakeDelay(), 0)
})

test('an overdue executor can wake a click without delivering overdue UI or future callbacks', sdkTest, t => {
  const {guest, click, draw, advance} = open(t, 'DueDuringWait')
  assert.deepEqual(draw(), ['ready'])
  advance(4)
  assert.deepEqual(click(), ['worker/main'])
  assert.equal(guest.wakeDelay(), 1)
  assert.equal(guest.wake(), true)
  assert.deepEqual(draw(), ['worker/main/ui'])
  assert.equal(guest.wakeDelay(), 4)
  advance(4)
  assert.equal(guest.wake(), true)
  assert.deepEqual(draw(), ['worker/main/ui/later'])
  assert.equal(guest.wakeDelay(), 0)
})

test('a serial timer creates and retains its factory worker before the first deadline and releases it after shutdown', sdkTest, t => {
  const {guest, draw, click, advance} = open(t, 'DelayedFactory')
  assert.deepEqual(draw(), ['1/true/false'])
  advance(5)
  assert.deepEqual(click(), ['custom/false/true'])
  assert.equal(guest.wakeDelay(), 1)
  assert.equal(guest.wake(), true)
  assert.deepEqual(draw(), ['custom/false/true/ui'])
  assert.equal(guest.wakeDelay(), 0)
})

test('get on an overdue scheduled future drains earlier same-pool tasks and leaves UI posts queued', sdkTest, t => {
  const {guest, draw, click, advance} = open(t, 'OverdueGet')
  assert.deepEqual(draw(), ['ready'])
  advance(3)
  assert.deepEqual(click(), ['ab/1'])
  assert.equal(guest.wake(), true)
  assert.deepEqual(draw(), ['ab/handler'])
  advance(1)
  assert.equal(guest.wake(), true)
  assert.deepEqual(draw(), ['ab/last'])
  assert.equal(guest.wakeDelay(), 0)
})

test('an idle worker terminates if the last outstanding delay is cancelled after shutdown', sdkTest, t => {
  const {guest, draw} = open(t, 'CancelAfterShutdown')
  assert.deepEqual(draw(), ['true/false/true'])
  assert.equal(guest.wakeDelay(), 0)
})

test('a nonserial executor preserves the supplied worker for a due task while skipping a cancelled neighbor', sdkTest, t => {
  const {guest, draw, click, advance} = open(t, 'ParallelFactory')
  assert.deepEqual(draw(), ['workers/2'])
  advance(3)
  assert.deepEqual(click(), ['timer2/0'])
  assert.equal(guest.wakeDelay(), 0)
})

test('a failed timer worker factory throws to the caller without leaving a delayed callback', sdkTest, t => {
  const {guest, draw, advance} = open(t, 'FactoryFailure')
  assert.deepEqual(draw(), ['failed/2/1'])
  assert.equal(guest.wakeDelay(), 3)
  advance(3)
  assert.equal(guest.wake(), true)
  assert.deepEqual(draw(), ['failed/retry'])
})
