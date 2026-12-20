import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

// Compile real guest callbacks, including an Application entry point with
// no Runnable or activity on the stack. Host time stays frozen throughout.
const source = `
import android.app.Activity;
import android.app.Application;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.Button;
import android.widget.CheckBox;
import java.util.concurrent.*;
import java.util.concurrent.locks.LockSupport;

class Startup extends Application {
    static String state = "";
    public void onCreate() {
        super.onCreate();
        Thread main = Thread.currentThread();
        Object gate = new Object();
        new Thread(() -> {
            if (LockSupport.getBlocker(main) == gate && Thread.currentThread() != main
                && Looper.myLooper() == null) state += "worker";
            LockSupport.unpark(main);
        }).start();
        LockSupport.parkNanos(gate, Long.MAX_VALUE);
        if (Thread.currentThread() == main && LockSupport.getBlocker(main) == null) state += "/app";
    }
}
class Started extends Activity {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Button output = new Button(this);
        output.setAllCaps(false);
        output.setText(Startup.state + "/activity");
        setContentView(output);
    }
}
abstract class Screen extends Activity {
    Thread main, worker;
    Button label;
    Handler ui;
    String trace = "";
    Object gate = new Object();
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        main = Thread.currentThread();
        ui = new Handler(Looper.getMainLooper());
        label = new Button(this);
        label.setAllCaps(false);
        label.setText("ready");
        label.setOnClickListener(v -> pressed());
        setContentView(label);
        begin();
    }
    abstract void begin();
    void pressed() {}
    Thread start(Runnable task) {
        Thread t = new Thread(task);
        t.start();
        return t;
    }
    void show(String s) {
        label.setText(Thread.currentThread() == main && ui.getLooper() == Looper.myLooper() ? s : "wrong thread");
    }
}
class OrderedWait extends Screen {
    ThreadLocal<String> local = new ThreadLocal<>();
    long nested(long value) {
        LockSupport.park(gate);
        return value + 1;
    }
    void begin() {
        local.set("main");
        ui.post(() -> {
            trace += "A";
            ui.post(() -> show(trace + "/" + local.get()));
            worker = start(() -> {
                local.set("worker");
                trace += LockSupport.getBlocker(main) == gate ? "B" : "!";
                ui.postAtFrontOfQueue(() -> trace += "F");
                LockSupport.park(gate);
                trace += local.get().equals("worker") && worker == Thread.currentThread() ? "D" : "!";
                LockSupport.unpark(main);
            });
            start(() -> {
                trace += LockSupport.getBlocker(worker) == gate ? "C" : "!";
                LockSupport.unpark(worker);
            });
            long after = nested(0x123456789L);
            trace += after == 0x12345678aL && !worker.isAlive() && LockSupport.getBlocker(main) == null ? "E" : "!";
        });
        ui.post(() -> trace += "G");
        ui.post(() -> trace += "H");
    }
}
class RepeatWait extends Screen {
    void begin() {
        start(() -> {
            trace += "A";
            LockSupport.unpark(main);
            LockSupport.unpark(main);
        });
        start(() -> { trace += "C"; main.interrupt(); });
        LockSupport.park();
        trace += "B";
        LockSupport.parkUntil(gate,System.currentTimeMillis() + 5000);
        if (main.isInterrupted()) {
            LockSupport.park();
            trace += Thread.interrupted() && !Thread.interrupted() ? "D" : "!";
        }
        show(trace);
    }
}
class LaterWait extends Screen {
    void begin() {
        worker = start(() -> {
            LockSupport.park(gate);
            trace += "worker";
            LockSupport.unpark(main);
            LockSupport.parkNanos(gate,5000000L);
            ui.post(() -> show(trace + "/timer"));
        });
    }
    void pressed() {
        LockSupport.unpark(worker);
        LockSupport.park();
        trace += "/main";
        show(trace);
    }
}
class CancelWait extends Screen {
    void begin() {
        ExecutorService pool = Executors.newSingleThreadExecutor();
        Future<?> task = pool.submit(() -> {
            LockSupport.park();
            if (Thread.interrupted()) trace += "interrupted";
            LockSupport.unpark(main);
        });
        start(() -> { if (task.cancel(true)) trace += "cancelled/"; });
        LockSupport.park();
        try { task.get(); }
        catch (CancellationException expected) { show(trace); }
        catch (Exception bad) { show("wrong failure"); }
        pool.shutdown();
    }
}
class MonitorWait extends Screen {
    void begin() {
        synchronized (gate) {
            synchronized (gate) {
                start(() -> {
                    synchronized (gate) { trace += "C"; }
                    ui.post(() -> show(trace));
                });
                start(() -> { trace += "A"; LockSupport.unpark(main); });
                LockSupport.park();
                trace += "B";
            }
        }
    }
}
class NestedWait extends Screen {
    void begin() {
        ThreadLocal<String> local = new ThreadLocal<String>() {
            protected String initialValue() {
                start(() -> { trace += "A"; LockSupport.unpark(main); });
                LockSupport.park();
                return "B";
            }
        };
        CheckBox box = new CheckBox(this);
        box.setOnCheckedChangeListener((button, checked) -> {
            String value = local.get();
            trace += value;
            button.setChecked(false);
        });
        box.setChecked(true);
        box.setChecked(true);
        show(trace + "/" + box.isChecked());
    }
}
class NotifiedWait extends Screen {
    void begin() {
        synchronized (gate) {
            synchronized (gate) {
                worker = start(() -> {
                    synchronized (gate) {
                        trace += LockSupport.getBlocker(main) == null ? "A" : "!";
                        gate.notify();
                        LockSupport.park();
                        trace += "C";
                    }
                });
                start(() -> { trace += "B"; LockSupport.unpark(worker); });
                try { gate.wait(); trace += "D"; }
                catch (InterruptedException unexpected) { trace += "!"; }
            }
        }
        show(trace);
    }
}
class InterruptedWait extends Screen {
    void begin() {
        synchronized (gate) {
            start(() -> {
                synchronized (gate) {
                    LockSupport.unpark(main);
                    main.interrupt();
                }
            });
            try { gate.wait(9000); trace += "!"; }
            catch (InterruptedException expected) {
                if (!Thread.interrupted()) trace += "cleared";
                gate.notifyAll();
            }
        }
        LockSupport.park();
        show(trace + "/permit");
    }
}
class InterruptedSleep extends Screen {
    void begin() {
        start(() -> main.interrupt());
        try { Thread.sleep(1000); show("bad"); }
        catch (InterruptedException expected) { show(main.isInterrupted() ? "bad flag" : "interrupted"); }
    }
}
class TimedMonitor extends Screen {
    void begin() {
        worker = start(() -> {
            synchronized (gate) {
                try { gate.wait(4,1); }
                catch (InterruptedException unexpected) { trace += "!"; }
            }
            trace += "timeout";
            LockSupport.park();
            ui.post(() -> show(trace + "/permit"));
        });
    }
    void pressed() { LockSupport.unpark(worker); }
}
class TimeoutReentry extends Screen {
    void signal() {}
    void begin() {
        start(() -> {
            synchronized (gate) {
                try { gate.wait(3); trace += "B"; }
                catch (InterruptedException unexpected) { trace += "!"; }
            }
            ui.post(() -> show(trace));
        });
        worker = start(() -> {
            synchronized (gate) {
                signal();
                LockSupport.park();
                trace += "A";
            }
        });
    }
    void pressed() { LockSupport.unpark(worker); }
}
class NotifiedReentry extends TimeoutReentry {
    void signal() { gate.notifyAll(); }
}
class InvalidMonitor extends Screen {
    void begin() {
        try { gate.notify(); } catch (IllegalMonitorStateException expected) { trace += "A"; }
        try { gate.wait(1); }
        catch (IllegalMonitorStateException expected) { trace += "B"; }
        catch (InterruptedException unexpected) {}
        synchronized (gate) {
            try { gate.wait(0,1000000); }
            catch (IllegalArgumentException expected) { trace += "C"; }
            catch (InterruptedException unexpected) {}
        }
        show(trace);
    }
}
class WaitWithoutNotifier extends Screen {
    void begin() {
        synchronized (gate) {
            try { gate.wait(); } catch (InterruptedException unexpected) {}
        }
    }
}
class UnrelatedNotify extends Screen {
    void begin() {
        start(() -> { synchronized (gate) { gate.notifyAll(); } });
        LockSupport.park(gate);
    }
}
class OnlyUi extends Screen {
    void begin() {
        ui.post(() -> LockSupport.unpark(main));
        LockSupport.park();
    }
}
class WorkerCycle extends Screen {
    void begin() {
        start(() -> { LockSupport.park(); LockSupport.unpark(main); });
        LockSupport.parkNanos(Long.MAX_VALUE);
    }
}
class MonitorCycle extends Screen {
    void begin() {
        synchronized (gate) {
            start(() -> { synchronized (gate) { LockSupport.unpark(main); } });
            LockSupport.park();
        }
    }
}
class DelayedOnly extends Screen {
    void begin() {
        start(() -> { LockSupport.parkNanos(5000000L); LockSupport.unpark(main); });
        LockSupport.park();
    }
}
class BusyWorker extends Screen {
    void begin() {
        start(() -> { while (true) {} });
        LockSupport.park();
    }
}
class WorkerFlood extends Screen {
    void spawn() { start(() -> spawn()); }
    void begin() { spawn(); LockSupport.park(); }
}
`

let dex
function open(t, activity, application) {
  dex ??= compileJava(source)
  let now = 1000
  t.mock.method(performance, 'now', () => now)
  const app = runtime(dex, activity, {application})
  t.after(() => app.guest.close())
  return {...app, advance: ms => { now += ms }}
}

for (const [activity, expected, application] of [
  ['Started', 'worker/app/activity', 'Startup'],
  ['OrderedWait', 'ABCDEFGH/main'],
  ['RepeatWait', 'ABCD'],
  ['CancelWait', 'cancelled/interrupted'],
  ['MonitorWait', 'ABC'],
  ['NestedWait', 'ABB/false'],
  ['NotifiedWait', 'ABCD'],
  ['InterruptedWait', 'cleared/permit'],
  ['InterruptedSleep', 'interrupted'],
  ['InvalidMonitor', 'ABC'],
]) test(activity + ' restores the main stack before the next UI callback', sdkTest, t => {
  const {draw, guest} = open(t, activity, application)
  assert.deepEqual(draw(), [expected])
  assert.equal(guest.wakeDelay(), 0)
  assert.equal(guest.wake(), false)
})

test('a parked worker can wake a waiting click and park again on its own deadline', sdkTest, t => {
  const {draw, click, advance, guest} = open(t, 'LaterWait')
  assert.deepEqual(draw(), ['ready'])
  assert.deepEqual(click(), ['worker/main'])
  assert.equal(guest.workerDelay(), 5)
  assert.equal(guest.wake(), false)
  advance(5)
  assert.equal(guest.wake(), true)
  assert.deepEqual(draw(), ['worker/main/timer'])
  assert.equal(guest.workerDelay(), 0)
})

test('a timed monitor wait preserves independent LockSupport permits and reacquires its monitor', sdkTest, t => {
  const {draw, click, guest, advance} = open(t, 'TimedMonitor')
  assert.deepEqual(draw(), ['ready'])
  assert.equal(guest.workerDelay(), 5)
  assert.deepEqual(click(), ['ready'])
  advance(4)
  assert.equal(guest.wake(), false)
  advance(1)
  assert.equal(guest.wake(), true)
  assert.deepEqual(draw(), ['timeout/permit'])
  assert.equal(guest.wakeDelay(), 0)
})

for (const activity of ['TimeoutReentry', 'NotifiedReentry']) {
  test(activity + ' retires the deadline while another worker holds the monitor', sdkTest, t => {
    const {draw, click, guest, advance} = open(t, activity)
    assert.deepEqual(draw(), ['ready'])
    if (activity === 'TimeoutReentry') {
      assert.equal(guest.workerDelay(), 3)
      advance(3)
      assert.equal(guest.wake(), false)
    }
    assert.equal(guest.wakeDelay(), 0)
    assert.deepEqual(click(), ['AB'])
    assert.equal(guest.wakeDelay(), 0)
    assert.equal(guest.wake(), false)
  })
}

for (const activity of ['OnlyUi', 'WorkerCycle', 'MonitorCycle', 'DelayedOnly', 'WaitWithoutNotifier', 'UnrelatedNotify']) {
  test(activity + ' fails without polling, advancing time or reentering the looper', sdkTest, t => {
    assert.throws(() => open(t, activity), /Cannot park the Android main thread.*no runnable worker/)
  })
}

test('workers share the blocked event’s instruction budget', sdkTest, t => {
  assert.throws(() => open(t, 'BusyWorker'), /DEX instruction limit exceeded/)
})
test('a worker chain cannot replenish the blocked event’s callback budget', sdkTest, t => {
  assert.throws(() => open(t, 'WorkerFlood'), /Android callback limit exceeded/)
})
