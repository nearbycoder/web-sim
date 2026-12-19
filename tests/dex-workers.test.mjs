import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

// Compile all Activities together, then observe their actual buttons in
// independent guest VMs. Every task posts UI work through Android's Handler.
const source = `
import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.Button;
import java.util.concurrent.*;

abstract class Screen extends Activity {
    Thread main;
    Handler ui;
    Button output;
    public final void onCreate(Bundle state) {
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
    boolean worker() {
        Thread t = Thread.currentThread();
        return t != main && t.getId() != main.getId() && t.isAlive()
            && Looper.myLooper() == null && !Looper.getMainLooper().isCurrentThread();
    }
    void show(String value) {
        boolean onMain = Thread.currentThread() == main && Looper.myLooper() == ui.getLooper()
            && Looper.getMainLooper().getThread() == main && Looper.getMainLooper().isCurrentThread();
        output.setText(onMain ? value : "wrong looper");
    }
}

class Reuse extends Screen {
    ExecutorService pool = Executors.newSingleThreadExecutor();
    ThreadLocal<String> local = new ThreadLocal<>();
    Thread first;
    void begin() {
        local.set("ui");
        pool.execute(() -> {
            first = Thread.currentThread();
            String state = worker() + "/" + first.isDaemon() + "/" + local.get();
            first.setName("retained");
            local.set("guest");
            ui.post(() -> show(state + "/" + local.get() + "/" + first.isAlive()));
        });
    }
    void pressed() {
        pool.execute(() -> {
            Thread t = Thread.currentThread();
            String state = (first == t) + "/" + t.getName() + "/" + local.get();
            ui.post(() -> {
                pool.shutdown();
                pool.shutdown();
                show(state + "/" + local.get() + "/" + pool.isShutdown() + "/" + first.isAlive());
            });
        });
    }
}

class Factory implements ThreadFactory {
    int calls;
    Thread last;
    public Thread newThread(Runnable task) {
        Thread thread = new Thread(task, "custom-" + (++calls));
        thread.setDaemon(true);
        last = thread;
        return thread;
    }
}
class NestedQueue extends Screen {
    Factory factory = new Factory();
    ExecutorService pool = Executors.newSingleThreadExecutor(factory);
    String trace = "";
    Thread first;
    void begin() {
        pool.execute(() -> {
            first = Thread.currentThread();
            trace += "A";
            pool.execute(() -> {
                trace += "C";
                boolean same = first == Thread.currentThread() && first == factory.last;
                String s = trace + "/" + same + "/" + worker() + "/" + first.isDaemon()
                    + "/" + first.getName() + "/" + factory.calls;
                ui.post(() -> show(s + "/" + first.isAlive()));
            });
            pool.shutdown();
            trace += "a";
        });
        pool.execute(() -> trace += (Thread.currentThread() == first && pool.isShutdown()) ? "B" : "!");
    }
}

class Seed extends ThreadLocal<String> {
    int calls;
    protected String initialValue() {
        return (Looper.myLooper() == null ? "worker-" : "ui-") + (++calls);
    }
}
class DerivedSeed extends Seed {}
class Overrides extends Screen {
    Seed seeded = new DerivedSeed();
    Seed bypassed = new Seed();
    ExecutorService pool = Executors.newSingleThreadExecutor();
    String trace;
    void begin() {
        trace = seeded.get();
        pool.execute(() -> {
            trace += "/" + seeded.get() + "/" + seeded.get();
            seeded.set(null);
            bypassed.set("set");
        });
        pool.execute(() -> {
            trace += "/" + seeded.get() + "/" + seeded.calls + "/" + bypassed.get() + "/" + bypassed.calls;
            seeded.remove();
            seeded.remove();
            trace += "/" + seeded.get() + "/" + seeded.get();
            ui.post(() -> show(trace + "/" + seeded.get() + "/" + seeded.calls));
        });
        pool.shutdown();
    }
}

class Suppliers extends Screen {
    int calls;
    int nulls;
    ThreadLocal<String> base = ThreadLocal.withInitial(() -> "seed-" + (++calls));
    ThreadLocal<String> wrapped = ThreadLocal.withInitial(() -> "[" + base.get() + "]");
    ThreadLocal<String> nullable = ThreadLocal.withInitial(() -> { nulls++; return null; });
    ExecutorService pool = Executors.newSingleThreadExecutor();
    String trace;
    void begin() {
        trace = wrapped.get();
        pool.execute(() -> {
            trace += "/" + wrapped.get() + "/" + nullable.get() + "/" + nullable.get();
            base.set("changed");
        });
        pool.execute(() -> {
            trace += "/" + wrapped.get();
            wrapped.remove();
            trace += "/" + wrapped.get() + "/" + nullable.get() + "/" + nulls;
            nullable.remove();
            nullable.get();
            ui.post(() -> show(trace + "/" + nulls + "/" + wrapped.get() + "/" + calls));
        });
        pool.shutdown();
    }
}

class RetryInitialization extends Screen {
    int calls;
    ThreadLocal<String> value = ThreadLocal.withInitial(() -> {
        if (++calls == 1) throw new IllegalStateException("retry");
        return "ready";
    });
    void begin() {
        ExecutorService pool = Executors.newSingleThreadExecutor();
        pool.execute(() -> {
            String status = "no exception";
            try { value.get(); }
            catch (IllegalStateException expected) { status = expected.getMessage(); }
            String result = status + "/" + value.get() + "/" + value.get() + "/" + calls;
            ui.post(() -> show(result));
        });
        pool.shutdown();
    }
}

class TwoPools extends Screen {
    ThreadLocal<String> value = ThreadLocal.withInitial(() -> "fresh");
    Thread[] workers = new Thread[2];
    String[] results = new String[2];
    int done;
    void begin() {
        value.set("main");
        launch(0, Executors.newFixedThreadPool(1), "left");
        launch(1, Executors.newSingleThreadExecutor(), "right");
    }
    void launch(int i, ExecutorService pool, String name) {
        pool.execute(() -> {
            workers[i] = Thread.currentThread();
            results[i] = value.get();
            value.set(name);
        });
        pool.execute(() -> {
            results[i] += "/" + value.get() + "/" + (workers[i] == Thread.currentThread());
            ui.post(() -> {
                if (++done == 2) show(results[0] + "|" + results[1] + "|"
                    + (workers[0] != workers[1]) + "/" + value.get());
            });
        });
        pool.shutdown();
    }
}

class FailedWorker extends Screen {
    Factory factory = new Factory();
    ThreadLocal<String> local = new ThreadLocal<>();
    Thread failed;
    String caught;
    void begin() {
        Thread.setDefaultUncaughtExceptionHandler((thread, error) -> {
            failed = thread;
            caught = error.getMessage() + "/" + local.get() + "/" + (thread == Thread.currentThread());
        });
        ExecutorService pool = Executors.newSingleThreadExecutor(factory);
        pool.execute(() -> { local.set("private"); throw new IllegalStateException("lost"); });
        pool.execute(() -> {
            Thread next = Thread.currentThread();
            String s = caught + "/" + (next != failed) + "/" + failed.isAlive()
                + "/" + local.get() + "/" + next.getName() + "/" + factory.calls;
            ui.post(() -> show(s));
        });
        pool.shutdown();
    }
}

class ContextLoaders extends Screen {
    String trace;
    void begin() {
        ClassLoader image = Screen.class.getClassLoader();
        Thread original = new Thread("original");
        main.setContextClassLoader(null);
        Thread bootstrap = new Thread("bootstrap");
        ExecutorService pool = Executors.newSingleThreadExecutor();
        pool.execute(() -> {
            Thread worker = Thread.currentThread();
            trace = (original.getContextClassLoader() == image) + "/"
                + (bootstrap.getContextClassLoader() == null) + "/" + (worker.getContextClassLoader() == null);
            worker.setContextClassLoader(image);
            Thread child = new Thread("child");
            trace += "/" + (child.getContextClassLoader() == image);
        });
        main.setContextClassLoader(image);
        pool.execute(() -> {
            Thread worker = Thread.currentThread();
            trace += "/" + (worker.getContextClassLoader() == image);
            worker.setContextClassLoader(null);
            ui.post(() -> show(trace + "/" + (main.getContextClassLoader() == image)));
        });
        pool.shutdown();
    }
}
class NestedFactory extends Screen {
    ThreadLocal<String> marker = new ThreadLocal<>();
    String factoryState, childState, nextState;
    int done;
    void complete() {
        if (++done == 2) show(childState + "/" + marker.get() + "/" + nextState);
    }
    void begin() {
        marker.set("ui");
        ExecutorService outer = Executors.newSingleThreadExecutor();
        outer.execute(() -> {
            Thread creator = Thread.currentThread();
            marker.set("submitter");
            creator.setContextClassLoader(null);
            ExecutorService inner = Executors.newSingleThreadExecutor(job -> {
                factoryState = marker.get() + "/" + (Thread.currentThread() == creator);
                return new Thread(job, "child");
            });
            inner.execute(() -> {
                Thread child = Thread.currentThread();
                childState = factoryState + "/" + (child.getContextClassLoader() == null)
                    + "/" + marker.get() + "/" + child.getName();
                ui.post(() -> complete());
            });
            inner.shutdown();
        });
        outer.execute(() -> {
            nextState = marker.get() + "/" + worker();
            ui.post(() -> complete());
        });
        outer.shutdown();
    }
}
class FactorySnapshot extends Screen {
    ThreadLocal<String> marker = new ThreadLocal<>();
    // The factory call itself must be able to suspend for a guest supplier.
    ThreadLocal<String> lookup = ThreadLocal.withInitial(() -> marker.get());
    String observed = "not called";
    String atReturn;
    void begin() {
        ClassLoader image = main.getContextClassLoader();
        main.setContextClassLoader(null);
        marker.set("before");
        ExecutorService pool = Executors.newSingleThreadExecutor(job -> {
            observed = lookup.get();
            return new Thread(job);
        });
        pool.execute(() -> {
            boolean inherited = Thread.currentThread().getContextClassLoader() == null;
            ui.post(() -> show(observed + "/" + atReturn + "/" + inherited + "/" + marker.get()));
        });
        atReturn = observed;
        marker.set("after");
        main.setContextClassLoader(image);
        pool.shutdown();
    }
}
class RetryFactory extends Screen {
    String trace = "";
    int calls;
    void begin() {
        ExecutorService pool = Executors.newSingleThreadExecutor(job -> {
            if (++calls == 1) throw new IllegalStateException("factory");
            return new Thread(job, "retry");
        });
        try { pool.execute(() -> trace += "unexpected"); }
        catch (IllegalStateException e) { trace += e.getMessage() + "/"; }
        pool.execute(() -> trace += Thread.currentThread().getName() + "/");
        pool.execute(() -> ui.post(() -> show(trace + calls + "/" + pool.isTerminated())));
        pool.shutdown();
    }
}
class NullArguments extends Screen {
    void begin() {
        String trace = "";
        try { Executors.newSingleThreadExecutor(null); }
        catch (NullPointerException expected) { trace += "factory/"; }
        try { ThreadLocal.withInitial(null); }
        catch (NullPointerException expected) { trace += "supplier/"; }
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try { pool.execute(null); }
        catch (NullPointerException expected) { trace += "job/"; }
        pool.shutdown();
        try { pool.execute(null); }
        catch (NullPointerException expected) { trace += "closed/"; }
        show(trace + pool.isShutdown() + "/" + pool.isTerminated());
    }
}
class RejectedJob extends Screen {
    String trace = "";
    String rejected = "";
    void begin() {
        Factory factory = new Factory();
        ExecutorService pool = Executors.newSingleThreadExecutor(factory);
        if (pool.isShutdown() || pool.isTerminated()) rejected += "initial/";
        pool.execute(() -> trace += "A");
        pool.execute(() -> {
            trace += pool.isTerminated() ? "early" : "B";
            ui.post(() -> show(rejected + trace + "/" + factory.calls + "/" + factory.last.isAlive()
                + "/" + pool.isTerminated()));
        });
        pool.shutdown();
        if (!pool.isShutdown() || pool.isTerminated()) rejected += "early/";
        try { pool.execute(() -> trace += "lost"); }
        catch (RejectedExecutionException expected) { rejected += "rejected/"; }
        try { pool.execute(() -> trace += "bad"); }
        catch (RuntimeException expected) { rejected += "caught/"; }
    }
}
class QueueOverflow extends Screen {
    void begin() {
        ExecutorService pool = Executors.newSingleThreadExecutor();
        for (int i=0; i<130; i++) pool.execute(() -> {});
    }
}
class WorkerState {
    int count;
    int[] last = {0};
}
class LongQueue extends Screen {
    ExecutorService pool = Executors.newSingleThreadExecutor();
    ThreadLocal<WorkerState> local = ThreadLocal.withInitial(() -> new WorkerState());
    int issued;
    boolean failed;
    void begin() { show("ready"); }
    void pressed() {
        for (int i=0; i<64; i++) {
            final int job = ++issued;
            pool.execute(() -> {
                WorkerState state = local.get();
                if (state.last[0] != job-1 || ++state.count != job) failed = true;
                state.last = new int[]{job};
                if (job % 64 == 0) {
                    int finished = state.count;
                    ui.post(() -> show((failed ? "failed" : "completed") + " " + finished));
                }
            });
        }
    }
}
`

let dex
function start(t,name) {
  const app = runtime(dex ??= compileJava(source),name)
  t.after(()=>app.guest.destroy())
  return app
}

test('a single worker and its ThreadLocal survive idle time between main-thread button presses',sdkTest,t=>{
  const app = start(t,'Reuse')
  assert.deepEqual(app.draw(),['true/false/null/ui/true'])
  assert.deepEqual(app.click(),['true/retained/guest/ui/true/false'])
})

test('a custom factory creates one worker and nested jobs run after queued work during shutdown',sdkTest,t=>{
  assert.deepEqual(start(t,'NestedQueue').draw(),['AaBC/true/true/true/custom-1/1/false'])
})

test('inherited initialValue runs once per thread until remove, including an explicit null set',sdkTest,t=>{
  assert.deepEqual(start(t,'Overrides').draw(),['ui-1/worker-2/worker-2/null/2/set/0/worker-3/worker-3/ui-1/3'])
})

test('nested withInitial suppliers cache both null and non-null results per thread',sdkTest,t=>{
  assert.deepEqual(start(t,'Suppliers').draw(),['[seed-1]/[seed-2]/null/null/[seed-2]/[changed]/null/1/2/[seed-1]/2'])
})

test('a throwing supplier unwinds to guest code and initialization retries on the next get',sdkTest,t=>{
  assert.deepEqual(start(t,'RetryInitialization').draw(),['retry/ready/ready/2'])
})

test('independent one-thread pools and the main thread have three distinct ThreadLocal maps',sdkTest,t=>{
  assert.deepEqual(start(t,'TwoPools').draw(),['fresh/left/true|fresh/right/true|true/main'])
})

test('an uncaught worker exception replaces the worker while preserving the pending task',sdkTest,t=>{
  assert.deepEqual(start(t,'FailedWorker').draw(),['lost/private/true/true/false/null/custom-2/2'])
})

test('new threads inherit a snapshot of their creator’s bootstrap or image class loader',sdkTest,t=>{
  assert.deepEqual(start(t,'ContextLoaders').draw(),['true/true/true/true/true/true'])
})

test('nested ThreadFactory runs in the submitting worker and its child inherits only the context loader',sdkTest,t=>{
  assert.deepEqual(start(t,'NestedFactory').draw(),['submitter/true/true/null/child/ui/submitter/true'])
})

test('ThreadFactory observes submitter state before execute returns or the caller changes its loader',sdkTest,t=>{
  assert.deepEqual(start(t,'FactorySnapshot').draw(),['before/before/true/after'])
})

test('a factory exception reaches execute and a fresh submission can create the worker',sdkTest,t=>{
  assert.deepEqual(start(t,'RetryFactory').draw(),['factory/retry/2/true'])
})

test('null factory, supplier and job arguments throw guest NullPointerException',sdkTest,t=>{
  assert.deepEqual(start(t,'NullArguments').draw(),['factory/supplier/job/closed/true/true'])
})

test('shutdown rejects new jobs with catchable exceptions and drains previously accepted jobs',sdkTest,t=>{
  assert.deepEqual(start(t,'RejectedJob').draw(),['rejected/caught/AB/1/false/true'])
})

test('oversized serial queues hit the existing callback budget',sdkTest,t=>{
  assert.throws(()=>start(t,'QueueOverflow'),/Android callback limit exceeded/)
})

test('a retained worker preserves FIFO order and local object graphs through queue wrap and GC',sdkTest,t=>{
  const app = start(t,'LongQueue')
  assert.deepEqual(app.draw(),['ready'])
  // Each job allocates a captured Runnable and a new array, exceeding the
  // VM's 4,096 object slots over these independent button events.
  for(let i=1;i<=36;i++) assert.deepEqual(app.click(),['completed '+i*64])
})
