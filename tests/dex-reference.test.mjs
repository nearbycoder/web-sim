import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

// All weak edges, collections and worker callbacks live in the guest. A
// burst of short-lived Java objects crosses the VM's collection threshold.
const source = `
import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.Button;
import java.lang.ref.Reference;
import java.lang.ref.ReferenceQueue;
import java.lang.ref.WeakReference;
import java.util.concurrent.locks.LockSupport;

abstract class Screen extends Activity {
    Button label;
    Handler ui;
    Thread worker;
    final ReferenceQueue<Object> queue = new ReferenceQueue<>();
    Object churn;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        ui = new Handler(Looper.getMainLooper());
        label = new Button(this);
        label.setAllCaps(false);
        label.setText("waiting");
        label.setOnClickListener(v -> pressed());
        setContentView(label);
        begin();
    }
    abstract void begin();
    void pressed() {}
    void load() { for (int i=0;i<750;i++) churn=new Object(); }
    void start(Runnable work) { worker = new Thread(work); worker.start(); }
    void post(String text) { ui.post(() -> label.setText(text)); }
}

@SuppressWarnings("deprecation")
class Manual extends Screen {
    void begin() {
        try { label.setText(check()); }
        catch (InterruptedException e) { label.setText("unexpected interrupt"); }
    }
    String check() throws InterruptedException {
        Object value = new Object();
        WeakReference<Object> unregistered = new WeakReference<>(value);
        WeakReference<Object> noQueue = new WeakReference<>(value,null);
        if (unregistered.enqueue() || noQueue.enqueue() || queue.poll() != null) return "unregistered";
        Reference<Object> first = new WeakReference<>(value,queue);
        WeakReference<Object> second = new WeakReference<>(value,queue);
        if (first.get() != value || !first.refersTo(value) || first.refersTo(null)
            || first.refersTo(new Object()) || first.isEnqueued()) return "registration";
        first.clear();
        if (first.get() != null || !first.refersTo(null) || first.isEnqueued() || queue.poll() != null) return "clear";
        if (!first.enqueue() || first.enqueue() || !first.isEnqueued()) return "manual";
        if (!second.enqueue() || second.get() != null || !second.isEnqueued()) return "release";
        if (queue.poll() != first || first.isEnqueued() || first.enqueue() || !second.isEnqueued()) return "head";
        if (queue.remove() != second || queue.poll() != null || second.isEnqueued()) return "tail";
        WeakReference<Object> again = new WeakReference<>(null,queue);
        if (!again.enqueue() || queue.remove(10L) != again || queue.poll() != null) return "again";
        try { queue.remove(-1L); return "negative"; } catch (IllegalArgumentException expected) {}
        Reference.reachabilityFence(value);
        return "ok";
    }
}

@SuppressWarnings("deprecation")
class Collected extends Screen {
    Object keep = new Object();
    Reference<Object> kept, gone, cleared, empty;
    Reference<String> dynamic;
    int clicks;
    void begin() {
        kept = new WeakReference<>(keep,queue);
        gone = new WeakReference<>(new Object(),queue);
        dynamic = new WeakReference<>(new String(new char[]{'t','m','p'}),queue);
        cleared = new WeakReference<>(new Object(),queue); cleared.clear();
        empty = new WeakReference<>(null,queue);
        load();
    }
    void pressed() {
        clicks++;
        if (clicks == 1) {
            boolean live = kept.get() == keep && !kept.isEnqueued();
            boolean released = gone.get() == null && dynamic.get() == null
                && gone.isEnqueued() && dynamic.isEnqueued() && !cleared.isEnqueued() && !empty.isEnqueued();
            Reference<?> a = queue.poll(), b = queue.poll();
            boolean both = (a == gone && b == dynamic || a == dynamic && b == gone) && queue.poll() == null;
            label.setText(live && released && both ? "collected" : "wrong reachability");
            keep = null;
        } else if (clicks == 2) {
            label.setText(kept.get() == null && queue.poll() == kept && queue.poll() == null ? "released" : "wrong release");
        } else {
            label.setText(queue.poll() == null && !kept.enqueue() && !gone.enqueue() ? "once" : "duplicate");
        }
        load();
    }
}

class Ownership extends Screen {
    Reference<Reference<Object>> dropped, held;
    void begin() {
        dropped = new WeakReference<Reference<Object>>(new WeakReference<Object>(new Object(),queue));
        Reference<Object> item = new WeakReference<>(new Object(),queue);
        held = new WeakReference<>(item);
        item.enqueue();
        load();
    }
    void pressed() {
        Reference<Object> item = held.get();
        if (item == null) {
            label.setText(queue.poll() == null ? "retired" : "unexpected entry");
        } else {
            label.setText(dropped.get() == null && queue.poll() == item && queue.poll() == null ? "rooted" : "lost");
        }
        load();
    }
}

@SuppressWarnings("deprecation")
class Worker extends Screen {
    Reference<Object> item = new WeakReference<>(null,queue);
    ReferenceQueue<Object> other = new ReferenceQueue<>();
    int starts;
    void begin() {
        start(() -> {
            starts++;
            LockSupport.unpark(Thread.currentThread());
            try {
                Reference<?> result = queue.remove();
                LockSupport.park();
                post(result == item && starts == 1 && !item.isEnqueued() && Thread.currentThread() == worker
                    ? "resumed" : "bad continuation");
            } catch (InterruptedException e) { post("unexpected interrupt"); }
        });
    }
    void pressed() {
        if (other.poll() == null) {
            new WeakReference<>(null,other).enqueue();
            label.setText("other queue");
        } else item.enqueue();
    }
}

class Expiry extends Screen {
    void begin() {
        start(() -> {
            try {
                if (queue.remove(35L) != null) { post("unexpected entry"); return; }
                post("timeout");
                queue.remove(0L);
                post("unexpected removal");
            } catch (InterruptedException e) {
                post(Thread.currentThread().isInterrupted() ? "flag stuck" : "interrupted");
            }
        });
    }
    void pressed() { worker.interrupt(); }
}

class Tagged extends WeakReference<Object> {
    final String name;
    Tagged(Object value,ReferenceQueue<Object> queue,String name) {
        super(value,queue);
        this.name = name;
    }
}
class GcWake extends Screen {
    Tagged watched;
    Object referent = new Object();
    void begin() {
        watched = new Tagged(referent,queue,new String(new char[]{'t','a','g'}));
        start(() -> {
            try {
                Reference<?> item = queue.remove();
                post(item == watched && "tag".equals(watched.name) && item.get() == null ? "woken" : "lost");
            } catch (InterruptedException e) { post("unexpected interrupt"); }
        });
    }
    void pressed() { referent = null; load(); }
}

class Multiple extends Screen {
    int count;
    Reference<Object> first = new WeakReference<>(null,queue);
    Reference<Object> second = new WeakReference<>(null,queue);
    void begin() {
        start(this::take);
        start(this::take);
    }
    void take() {
        try {
            Reference<?> item = queue.remove(1000L);
            if (item != (count == 0 ? first : second)) { post("wrong item"); return; }
            count++;
            post(count == 1 ? "one" : "two");
        } catch (InterruptedException e) { post("unexpected interrupt"); }
    }
    void pressed() { (count == 0 ? first : second).enqueue(); }
}

class MainBlock extends Screen {
    void begin() {
        try { queue.remove(); } catch (InterruptedException e) { label.setText("interrupt"); }
    }
}
`
let dex
function open(t,name) {
  dex ??= compileJava(source)
  let now = 1000
  const clock = t.mock.method(performance,'now',()=>now)
  t.after(()=>clock.mock.restore())
  const app = runtime(dex,name)
  t.after(()=>app.guest.destroy())
  return {...app,advance:ms=>{now+=ms}}
}

test('registered references clear independently, enqueue once and drain with poll or immediate remove',sdkTest,t=>{
  assert.deepEqual(open(t,'Manual').draw(),['ok'])
})

test('guest GC clears and enqueues dead objects and dynamic strings only once',sdkTest,t=>{
  const {draw,click} = open(t,'Collected')
  assert.deepEqual(draw(),['waiting'])
  assert.deepEqual(click(),['collected'])
  assert.deepEqual(click(),['released'])
  assert.deepEqual(click(),['once'])
})

test('queues retain enqueued wrappers only until poll and never root registrations',sdkTest,t=>{
  const {draw,click} = open(t,'Ownership')
  assert.deepEqual(draw(),['waiting'])
  assert.deepEqual(click(),['rooted'])
  assert.deepEqual(click(),['retired'])
})

test('remove yields only the current worker and preserves an independent LockSupport permit',sdkTest,t=>{
  const {draw,click,guest} = open(t,'Worker')
  assert.deepEqual(draw(),['waiting'])
  assert.equal(guest.workerDelay(),0)
  assert.deepEqual(click(),['other queue'])
  assert.deepEqual(click(),['resumed'])
  assert.equal(guest.wake(),false)
})

test('timed remove resumes at its deadline and interrupt clears the flag on an indefinite retry',sdkTest,t=>{
  const {draw,click,guest,advance} = open(t,'Expiry')
  assert.deepEqual(draw(),['waiting'])
  assert.equal(guest.workerDelay(),35)
  advance(34)
  assert.equal(guest.wake(),false)
  assert.equal(guest.workerDelay(),1)
  advance(1)
  assert.equal(guest.wake(),true)
  assert.deepEqual(draw(),['timeout'])
  assert.equal(guest.workerDelay(),0)
  assert.deepEqual(click(),['interrupted'])
  assert.equal(guest.wake(),false)
})

test('GC enqueue wakes a parked worker at the next turn with the original reference subclass',sdkTest,t=>{
  const {draw,guest,controls} = open(t,'GcWake')
  assert.deepEqual(draw(),['waiting'])
  const {x,y,w,h} = controls[0]
  guest.pointer(0,x+w/2,y+h/2)
  guest.pointer(1,x+w/2,y+h/2)
  if(guest.workerDelay()===0) {
    // If GC did not run during the pointer release, a cancel with no active
    // contact starts an event (and GC) without dispatching guest callbacks.
    assert.equal(guest.pointer(3,0,0),false)
  }
  assert.equal(guest.workerDelay(),1)
  assert.equal(guest.wakeDelay(),1)
  assert.equal(guest.wake(),true)
  assert.deepEqual(draw(),['woken'])
  assert.equal(guest.workerDelay(),0)
  assert.equal(guest.wake(),false)
})

test('two waiting workers consume distinct entries and preserve the second deadline',sdkTest,t=>{
  const {draw,click,guest,advance} = open(t,'Multiple')
  assert.deepEqual(draw(),['waiting'])
  assert.equal(guest.workerDelay(),1000)
  advance(30)
  assert.deepEqual(click(),['one'])
  assert.equal(guest.workerDelay(),970)
  assert.equal(guest.wake(),false)
  assert.deepEqual(click(),['two'])
  assert.equal(guest.workerDelay(),0)
})

test('an empty blocking ReferenceQueue operation cannot freeze the browser main thread',sdkTest,()=>{
  assert.throws(()=>runtime(dex ??= compileJava(source),'MainBlock'),/ReferenceQueue\.remove.*main thread/)
})
