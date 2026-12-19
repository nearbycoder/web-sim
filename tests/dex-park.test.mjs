import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

// One SDK-built image. Worker code and the main looper both run inside the
// guest. The host advances time explicitly, with no real waits or timers.
const source = `
import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.Button;
import java.util.concurrent.*;
import java.util.concurrent.locks.LockSupport;

abstract class Probe extends Activity {
    Button output;
    Handler ui;
    Thread main,worker;
    Object blocker = new Object();
    String trace = "";
    public void onCreate(Bundle state) {
        super.onCreate(state);
        main = Thread.currentThread();
        ui = new Handler(Looper.getMainLooper());
        output = new Button(this);
        output.setAllCaps(false);
        output.setText("waiting");
        output.setOnClickListener(v -> pressed());
        setContentView(output);
        begin();
    }
    abstract void begin();
    void pressed() {}
    Thread start(Runnable task) {
        Thread t = new Thread(task);
        t.start();
        return t;
    }
    void show(String value) {
        output.setText(Thread.currentThread() == main && Looper.myLooper() == ui.getLooper() ? value : "wrong looper");
    }
}
class Ordered extends Probe {
    ThreadLocal<String> local = new ThreadLocal<>();
    long nested(long initial) {
        LockSupport.park(blocker);
        return initial+1;
    }
    void begin() {
        local.set("ui");
        worker = start(() -> {
            trace += "A";
            local.set("guest");
            long value = nested(0x123456789L);
            boolean ok = Thread.currentThread() == worker && worker.isAlive() && Looper.myLooper() == null
                && LockSupport.getBlocker(worker) == null && value == 0x12345678aL && "guest".equals(local.get());
            trace += ok ? "a" : "!";
            ui.post(() -> show(trace + "/" + local.get() + "/" + worker.isAlive()));
        });
        start(() -> {
            trace += worker.isAlive() && LockSupport.getBlocker(worker) == blocker ? "B" : "!";
            LockSupport.unpark(worker);
            trace += "b";
        });
        ui.post(() -> trace += "U");
    }
}
class Permits extends Probe {
    void begin() {
        worker = start(() -> {
            Thread me = Thread.currentThread();
            LockSupport.unpark(null);
            LockSupport.unpark(me);
            LockSupport.unpark(me);
            LockSupport.parkNanos(0L);
            LockSupport.parkNanos(blocker,-1L);
            LockSupport.park();
            ui.post(() -> show(LockSupport.getBlocker(worker) == blocker ? "first" : "wrong blocker"));
            LockSupport.park(blocker);
            ui.post(() -> show(worker.isAlive() && LockSupport.getBlocker(worker) == null ? "second" : "wrong state"));
            LockSupport.park();
            ui.post(() -> show("done"));
        });
    }
    void pressed() {
        LockSupport.unpark(worker);
        LockSupport.unpark(worker);
    }
}
class Interrupted extends Probe {
    ExecutorService pool = Executors.newSingleThreadExecutor();
    void begin() {
        pool.execute(() -> {
            worker = Thread.currentThread();
            LockSupport.parkNanos(blocker,7000000000L);
            boolean signalled = worker.isInterrupted() && worker.isInterrupted() && LockSupport.getBlocker(worker) == null;
            LockSupport.park();
            boolean cleared = Thread.interrupted() && !Thread.interrupted() && !worker.isInterrupted();
            trace += signalled && cleared ? "W" : "!";
            worker.interrupt();
        });
        pool.execute(() -> {
            boolean clean = Thread.currentThread() == worker && !Thread.interrupted();
            trace += clean ? "N" : "!";
            ui.post(() -> show(trace + "/" + pool.isTerminated()));
        });
        pool.shutdown();
    }
    void pressed() {
        worker.interrupt();
        trace += worker.isInterrupted() && !main.isInterrupted() && !Thread.interrupted() ? "M" : "!";
    }
}
class Consecutive extends Probe {
    void begin() {
        worker = start(() -> {
            LockSupport.parkNanos(blocker,2000001L);
            ui.post(() -> show("first"));
            LockSupport.parkNanos(1L);
            ui.post(() -> show("second"));
        });
    }
}
class Deadlines extends Probe {
    void begin() {
        start(() -> waitFor("A",40000000L));
        start(() -> waitFor("B",15000000L));
    }
    void waitFor(String name,long delay) {
        LockSupport.parkNanos(delay);
        trace += name;
        ui.post(() -> show(trace));
    }
}
class Absolute extends Probe {
    void begin() {
        worker = start(() -> {
            long now = System.currentTimeMillis();
            LockSupport.parkUntil(now-1);
            LockSupport.parkUntil(blocker,now+50);
            ui.post(() -> show("absolute"));
        });
    }
}
class EarlyWake extends Probe {
    void begin() {
        worker = start(() -> {
            LockSupport.parkNanos(5000000L);
            ui.post(() -> show("early"));
            LockSupport.parkNanos(20000000L);
            ui.post(() -> show("done"));
        });
    }
    void pressed() { LockSupport.unpark(worker); }
}
class Retained extends Probe {
    int step;
    void begin() {
        worker = start(() -> {
            int[] held = {7};
            String name = "local-" + held[0];
            for (int i=0; i<3; i++) {
                LockSupport.park("gate-" + i);
                held[0] = held[0] * 3 + 1;
                String label = name + "/" + held[0];
                ui.post(() -> show(label));
            }
        });
    }
    void pressed() {
        if (step++ % 2 == 0) {
            Object[] pressure = new Object[550];
            for(int i=0;i<pressure.length;i++) pressure[i] = new Object();
            show(pressure[0] != pressure[549] ? "pressure" : "!");
        } else if (("gate-" + (step/2-1)).equals(LockSupport.getBlocker(worker))) {
            LockSupport.unpark(worker);
        } else show("lost blocker");
    }
}
class Independent extends Probe {
    Thread[] threads = new Thread[3];
    int finished, interrupted;
    void begin() {
        for(int i=0;i<threads.length;i++) {
            final int index = i;
            threads[i] = start(() -> {
                LockSupport.park("slot-" + index);
                if (Thread.interrupted()) interrupted |= 1 << index;
                finished |= 1 << index;
                ui.post(() -> show(finished + "/" + interrupted));
            });
        }
    }
    void pressed() {
        if (finished == 0) {
            LockSupport.unpark(threads[2]);
            threads[1].interrupt();
            LockSupport.unpark(threads[2]);
        } else if ("slot-0".equals(LockSupport.getBlocker(threads[0])) &&
            !threads[1].isAlive() && !threads[2].isAlive()) LockSupport.unpark(threads[0]);
        else show("lost waiter");
    }
}
class LongWait extends Probe {
    void begin() {
        worker = start(() -> {
            LockSupport.parkNanos(Long.MAX_VALUE);
            ui.post(() -> show("awake"));
        });
    }
    void pressed() { LockSupport.unpark(worker); }
}
class MainPark extends Probe {
    void begin() { LockSupport.park(); }
}
class MainTimer extends Probe {
    void begin() { ui.post(() -> LockSupport.parkNanos(blocker,1L)); }
}
`

let image
function open(t,name) {
  image??=compileJava(source)
  let now=1000
  const timer=t.mock.method(performance,'now',()=>now)
  t.after(()=>timer.mock.restore())
  const app=runtime(image,name)
  t.after(()=>app.guest.close())
  return {...app,advance:ms=>{now+=ms}}
}

test('park yields to queued workers and UI jobs before restoring the original stack and thread',sdkTest,t=>{
  const {draw,guest}=open(t,'Ordered')
  assert.deepEqual(draw(),['ABbUa/ui/false'])
  assert.equal(guest.workerDelay(),0)
  assert.equal(guest.wake(),false)
})

test('early and repeated unpark calls grant one permit each, and an indefinite park keeps input live',sdkTest,t=>{
  const {draw,guest,click,advance}=open(t,'Permits')
  assert.deepEqual(draw(),['first'])
  advance(100000)
  assert.equal(guest.workerDelay(),0)
  assert.equal(guest.wake(),false)
  assert.deepEqual(click(),['second'])
  assert.deepEqual(click(),['done'])
  assert.equal(guest.wake(),false)
})

test('interrupt wakes only its worker, interrupted clears the flag and serial execution resumes',sdkTest,t=>{
  const {draw,guest,click,advance}=open(t,'Interrupted')
  assert.deepEqual(draw(),['waiting'])
  assert.equal(guest.workerDelay(),7000)
  assert.deepEqual(click(),['MWN/true'])
  advance(7000)
  assert.equal(guest.workerDelay(),0)
  assert.equal(guest.wake(),false)
})

test('parkNanos rounds positive intervals up and each timer resumes only its own continuation',sdkTest,t=>{
  const {draw,guest,advance}=open(t,'Consecutive')
  assert.equal(guest.workerDelay(),3)
  advance(2)
  assert.equal(guest.wake(),false)
  assert.deepEqual(draw(),['waiting'])
  advance(1)
  assert.equal(guest.workerDelay(),1)
  assert.equal(guest.wake(),true)
  assert.deepEqual(draw(),['first'])
  assert.equal(guest.workerDelay(),1)
  assert.equal(guest.wake(),false)
  advance(1)
  assert.equal(guest.wake(),true)
  assert.deepEqual(draw(),['second'])
  assert.equal(guest.workerDelay(),0)
  assert.equal(guest.wake(),false)
})

test('workerDelay chooses the earliest deadline and pause suppresses overdue workers',sdkTest,t=>{
  const {draw,guest,advance}=open(t,'Deadlines')
  assert.equal(guest.workerDelay(),15)
  advance(15)
  assert.equal(guest.wake(),true)
  assert.deepEqual(draw(),['B'])
  assert.equal(guest.workerDelay(),25)
  guest.suspend(true)
  advance(100)
  assert.equal(guest.workerDelay(),0)
  assert.equal(guest.wake(),false)
  guest.suspend(false)
  if(guest.workerDelay())assert.equal(guest.wake(),true)
  assert.deepEqual(draw(),['BA'])
  assert.equal(guest.wake(),false)
})

test('parkUntil translates a future wall-clock deadline and ignores a past one',sdkTest,t=>{
  t.mock.method(Date,'now',()=>1700000000000)
  const {draw,guest,advance}=open(t,'Absolute')
  assert.equal(guest.workerDelay(),50)
  advance(49)
  assert.equal(guest.wake(),false)
  advance(1)
  assert.equal(guest.wake(),true)
  assert.deepEqual(draw(),['absolute'])
})

test('unpark retires an early timer before a worker begins its next wait',sdkTest,t=>{
  const {draw,guest,click,advance}=open(t,'EarlyWake')
  assert.deepEqual(draw(),['waiting'])
  assert.equal(guest.workerDelay(),5)
  advance(2)
  assert.deepEqual(click(),['early'])
  assert.equal(guest.workerDelay(),20)
  advance(3)
  assert.equal(guest.wake(),false)
  assert.equal(guest.workerDelay(),17)
  advance(17)
  assert.equal(guest.wake(),true)
  assert.deepEqual(draw(),['done'])
})

test('consecutive parks retain local arrays, dynamic strings and blockers across collection',sdkTest,t=>{
  const {draw,click,guest}=open(t,'Retained')
  assert.deepEqual(draw(),['waiting'])
  for(const expected of [22,67,202]) {
    assert.deepEqual(click(),['pressure'])
    assert.deepEqual(click(),['local-7/'+expected])
  }
  assert.equal(guest.workerDelay(),0)
})

test('unpark and interrupt in a single UI callback leave unrelated workers parked',sdkTest,t=>{
  const {draw,click,guest}=open(t,'Independent')
  assert.deepEqual(draw(),['waiting'])
  assert.deepEqual(click(),['6/2'])
  assert.equal(guest.wake(),false)
  assert.deepEqual(click(),['7/2'])
})

test('a wide positive timeout is capped for browser timers without truncating its guest deadline',sdkTest,t=>{
  const {draw,click,guest,advance}=open(t,'LongWait')
  assert.deepEqual(draw(),['waiting'])
  assert.equal(guest.workerDelay(),2147483647)
  advance(2147483647)
  assert.equal(guest.wake(),false)
  assert.equal(guest.workerDelay(),2147483647)
  assert.deepEqual(click(),['awake'])
  assert.equal(guest.workerDelay(),0)
})

test('a stale worker wake after close cannot resume the previous task',sdkTest,t=>{
  const {guest,advance}=open(t,'Consecutive')
  assert.equal(guest.workerDelay(),3)
  advance(4)
  guest.close()
  assert.equal(guest.wakeDelay(),0)
  assert.equal(guest.workerDelay(),0)
  assert.equal(guest.wake(),false)
})

for(const name of ['MainPark','MainTimer'])test(name+' rejects blocking the Android main thread',sdkTest,t=>{
  assert.throws(()=>open(t,name),/Cannot park the Android main thread/)
})
