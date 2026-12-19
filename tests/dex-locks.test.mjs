import assert from 'node:assert/strict'
import test from 'node:test'
import {javaFixture, runtime, sdkTest} from './dex-helpers.mjs'

// Compare the synchronous Java methods with the JDK. All concurrency
// checks use real D8 workers and the simulator's cooperative event queue.
const imports = `
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.*;
`
const checks = `
class Owner extends ReentrantLock {
    Owner() { super(true); }
    Thread owner() { return getOwner(); }
    java.util.Collection<Thread> queued() { return getQueuedThreads(); }
    java.util.Collection<Thread> waiting(Condition c) { return getWaitingThreads(c); }
}
class SharedReader extends ReentrantReadWriteLock.ReadLock {
    SharedReader(ReentrantReadWriteLock rw) { super(rw); }
}
class SharedWriter extends ReentrantReadWriteLock.WriteLock {
    SharedWriter(ReentrantReadWriteLock rw) { super(rw); }
}
class Checks {
    static String Reentrant() throws Exception {
        Owner mutex = new Owner();
        Lock handle = mutex;
        String result = mutex.isFair() + "/" + new ReentrantLock().isFair() + "/" + mutex.isLocked();
        handle.lock();
        handle.lockInterruptibly();
        result += "/" + handle.tryLock() + "/" + handle.tryLock(-1,TimeUnit.SECONDS);
        result += "/" + mutex.getHoldCount() + "/" + mutex.isHeldByCurrentThread()
            + "/" + (mutex.owner() == Thread.currentThread());
        for (int i=0;i<4;i++) handle.unlock();
        return result + "/" + mutex.isLocked() + "/" + (mutex.owner() == null)
            + "/" + mutex.getHoldCount() + "/" + mutex.hasQueuedThreads() + "/" + mutex.getQueueLength();
    }
    static String ReadWrite() throws Exception {
        ReentrantReadWriteLock rw = new ReentrantReadWriteLock(true);
        ReadWriteLock pair = rw;
        Lock read = pair.readLock(), write = pair.writeLock();
        String result = rw.isFair() + "/" + (rw.readLock() == read) + "/" + (rw.writeLock() == write);
        write.lock();
        write.lockInterruptibly();
        read.lock();
        result += "/" + rw.isWriteLocked() + "/" + rw.getWriteHoldCount()
            + "/" + rw.writeLock().getHoldCount() + "/" + rw.writeLock().isHeldByCurrentThread();
        write.unlock(); write.unlock();
        read.lock();
        result += "/" + rw.getReadHoldCount() + "/" + rw.getReadLockCount()
            + "/" + rw.isWriteLockedByCurrentThread() + "/" + write.tryLock() + "/" + write.tryLock(0,TimeUnit.SECONDS);
        read.unlock(); read.unlock();
        write.lock();
        Condition changed = write.newCondition();
        changed.signalAll();
        result += "/" + rw.hasWaiters(changed) + "/" + rw.getWaitQueueLength(changed);
        write.unlock();
        return result + "/" + rw.getReadLockCount() + "/" + rw.isWriteLocked();
    }
    static String Handles() throws Exception {
        ReentrantReadWriteLock rw = new ReentrantReadWriteLock();
        SharedWriter a = new SharedWriter(rw);
        SharedReader b = new SharedReader(rw);
        a.lock();
        b.lock();
        String result = rw.writeLock().isHeldByCurrentThread() + "/" + rw.getReadHoldCount();
        rw.writeLock().unlock(); rw.readLock().unlock();
        return result + "/" + rw.getReadLockCount() + "/" + a.getHoldCount();
    }
    static String Errors() throws Exception {
        ReentrantReadWriteLock rw = new ReentrantReadWriteLock();
        ReentrantLock mutex = new ReentrantLock();
        Condition changed = mutex.newCondition(), other = new ReentrantLock().newCondition();
        String s = "";
        try { mutex.unlock(); } catch (IllegalMonitorStateException e) { s += "L"; }
        try { rw.writeLock().unlock(); } catch (IllegalMonitorStateException e) { s += "W"; }
        try { rw.readLock().unlock(); } catch (IllegalMonitorStateException e) { s += "R"; }
        try { rw.readLock().newCondition(); } catch (UnsupportedOperationException e) { s += "U"; }
        try { changed.signal(); } catch (IllegalMonitorStateException e) { s += "S"; }
        try { changed.signalAll(); } catch (IllegalMonitorStateException e) { s += "M"; }
        try { changed.await(); } catch (IllegalMonitorStateException e) { s += "A"; }
        try { mutex.hasWaiters(changed); } catch (IllegalMonitorStateException e) { s += "H"; }
        try { mutex.hasQueuedThread(null); } catch (NullPointerException e) { s += "Q"; }
        try { mutex.tryLock(1,null); } catch (NullPointerException e) { s += "T"; }
        mutex.lock();
        try { mutex.getWaitQueueLength(other); } catch (IllegalArgumentException e) { s += "F"; }
        try { mutex.hasWaiters(null); } catch (NullPointerException e) { s += "N"; }
        try { changed.await(1,null); } catch (NullPointerException e) { s += "D"; }
        mutex.unlock();
        return s;
    }
    static String Interrupted() throws Exception {
        ReentrantLock mutex = new ReentrantLock();
        Condition changed = mutex.newCondition();
        Thread me = Thread.currentThread();
        String s = "";
        me.interrupt();
        mutex.lock();
        s += me.isInterrupted() + "/";
        try { mutex.lockInterruptibly(); } catch (InterruptedException e) { s += "L"; }
        me.interrupt();
        try { mutex.tryLock(0,TimeUnit.NANOSECONDS); } catch (InterruptedException e) { s += "T"; }
        me.interrupt();
        try { changed.await(); } catch (InterruptedException e) { s += "A"; }
        s += "/" + mutex.getHoldCount() + "/" + me.isInterrupted();
        mutex.unlock();
        return s;
    }
    static String Immediate() throws Exception {
        ReentrantLock mutex = new ReentrantLock();
        Condition changed = mutex.newCondition();
        mutex.lock(); mutex.lock();
        changed.signal();
        changed.signalAll();
        String s = changed.await(0,TimeUnit.SECONDS) + "/" + changed.await(-1,TimeUnit.DAYS)
            + "/" + (changed.awaitNanos(0) <= 0) + "/" + mutex.getHoldCount();
        mutex.unlock(); mutex.unlock();
        return s;
    }
}
`

const android = `
abstract class Screen extends Activity {
    final android.os.Handler ui = new android.os.Handler(android.os.Looper.getMainLooper());
    final Owner lock = new Owner();
    final Condition condition = lock.newCondition();
    android.widget.Button label;
    Thread first, second;
    Object trash;
    String error;
    int phase;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        label = new android.widget.Button(this);
        label.setAllCaps(false);
        label.setText("waiting");
        label.setOnClickListener(v -> pressed());
        setContentView(label);
        begin();
    }
    abstract void begin();
    void pressed() {}
    void check(boolean ok,String message) { if (!ok && error == null) error = message; }
    void show(String message) { label.setText(error == null ? message : error); }
    void post(String message) { ui.post(() -> show(message)); }
    Thread start(Runnable work) {
        Thread t = new Thread(work);
        t.start();
        return t;
    }
    void collect() { for (int i=0;i<720;i++) trash = new Object(); }
}
class Contention extends Screen {
    String order = "";
    void begin() {
        lock.lock(); lock.lock();
        first = start(() -> take("1"));
        second = start(() -> take("2"));
    }
    void take(String name) {
        check(lock.isLocked() && !lock.isHeldByCurrentThread() && lock.getHoldCount() == 0, "foreign hold");
        check(!lock.tryLock(), "foreign try");
        try { lock.unlock(); show("unlocked someone else's lock"); return; }
        catch (IllegalMonitorStateException ok) {}
        Thread me = Thread.currentThread();
        LockSupport.unpark(me);
        lock.lock();
        LockSupport.park();
        check(lock.isHeldByCurrentThread() && lock.getHoldCount() == 1, "missing owner");
        order += name;
        lock.unlock();
        post(order);
    }
    void pressed() {
        check(lock.hasQueuedThreads() && lock.getQueueLength() == 2 && lock.hasQueuedThread(first)
            && lock.hasQueuedThread(second) && !lock.hasQueuedThread(Thread.currentThread()), "queue");
        java.util.Collection<Thread> snapshot = lock.queued();
        check(snapshot.contains(first) && snapshot.contains(second), "queue snapshot");
        snapshot.clear();
        check(lock.hasQueuedThreads() && lock.getQueueLength() == 2, "changed queue");
        lock.unlock();
        if (lock.isLocked()) { collect(); show("still locked"); }
    }
}
class Timeout extends Screen {
    void begin() {
        lock.lock();
        first = start(() -> {
            try {
                check(!lock.tryLock(25,TimeUnit.MILLISECONDS), "false success");
                post("expired");
                boolean entered = lock.tryLock(1,TimeUnit.SECONDS);
                check(entered && lock.getHoldCount() == 1,"second timeout");
                if (entered) lock.unlock();
                post("acquired");
            } catch (InterruptedException e) { post("interrupted"); }
        });
    }
    void pressed() { lock.unlock(); }
}
class InterruptLock extends Screen {
    void begin() {
        lock.lock();
        first = start(() -> {
            try { lock.lockInterruptibly(); post("unexpected success"); }
            catch (InterruptedException e) {
                check(!Thread.interrupted() && !lock.isHeldByCurrentThread(), "bad flag");
                post("caught");
            }
        });
        second = start(() -> {
            lock.lock();
            check(Thread.interrupted() && !Thread.interrupted(), "lost interrupt");
            lock.unlock();
            post("preserved");
        });
    }
    void pressed() {
        if (phase++ == 0) { first.interrupt(); second.interrupt(); }
        else {
            check(!lock.hasQueuedThread(first) && lock.hasQueuedThread(second) && lock.getQueueLength() == 1,"wrong removal");
            lock.unlock();
        }
    }
}
class Signals extends Screen {
    final Condition unrelated = lock.newCondition();
    String order = "";
    void begin() {
        first = start(() -> waitFor("1"));
        second = start(() -> waitFor("2"));
        start(() -> waitFor("3"));
    }
    void waitFor(String id) {
        lock.lock(); lock.lock();
        try {
            condition.await();
            check(lock.getHoldCount() == 2, "lost reentrancy");
            order += id;
            post(order);
        } catch (InterruptedException e) { post("interrupt"); }
        finally { lock.unlock(); lock.unlock(); }
    }
    void pressed() {
        lock.lock();
        check(!lock.hasQueuedThreads() && !lock.hasWaiters(unrelated) && lock.hasWaiters(condition), "wrong queue");
        if (phase++ == 0) {
            check(lock.getWaitQueueLength(condition) == 3 && lock.waiting(condition).contains(first),"initial size");
            unrelated.signalAll();
            condition.signal();
            check(lock.getWaitQueueLength(condition) == 2 && lock.getQueueLength() == 1 && lock.hasQueuedThread(first),
                "transfer");
            collect();
        } else {
            condition.signalAll();
            check(!lock.hasWaiters(condition) && lock.getQueueLength() == 2, "drain");
        }
        lock.unlock();
    }
}
class InterruptCondition extends Screen {
    void begin() {
        first = start(() -> {
            lock.lock(); lock.lock();
            try { condition.await(); post("wrong return"); }
            catch (InterruptedException e) {
                check(!Thread.interrupted() && lock.getHoldCount() == 2, "lost owner");
                post("restored");
            } finally { lock.unlock(); lock.unlock(); }
        });
    }
    void pressed() {
        if (phase++ == 0) { lock.lock(); first.interrupt(); show("held"); }
        else {
            check(!lock.hasWaiters(condition) && lock.hasQueuedThread(first), "not moved");
            lock.unlock();
        }
    }
}
class TimedCondition extends Screen {
    void begin() {
        first = start(() -> {
            lock.lock(); lock.lock();
            try {
                long left = condition.awaitNanos(10000001L);
                check(left <= 0 && lock.getHoldCount() == 2,"not expired");
                post("timeout");
                boolean ok = condition.await(100,TimeUnit.MILLISECONDS);
                check(ok && lock.getHoldCount() == 2,"lost signal");
                post("signaled");
            } catch (InterruptedException e) { post("interrupted"); }
            finally { lock.unlock(); lock.unlock(); }
        });
    }
    void pressed() {
        if (phase++ == 0) { lock.lock(); condition.signal(); show("signaling"); }
        else { lock.unlock(); }
    }
}
class ReadShared extends Screen {
    static class Monitor extends ReentrantReadWriteLock {
        Monitor() { super(true); }
        boolean writerOnly(Thread t) {
            return getQueuedWriterThreads().contains(t) && getQueuedReaderThreads().isEmpty();
        }
    }
    final Monitor rw = new Monitor();
    final Lock read = rw.readLock(), write = rw.writeLock();
    void begin() {
        read.lock();
        first = start(() -> {
            read.lock(); read.lock();
            check(rw.getReadLockCount() == 3 && rw.getReadHoldCount() == 2, "worker counts");
            LockSupport.park();
            read.unlock(); read.unlock();
            post("one reader");
        });
        second = start(() -> {
            check(!write.tryLock() && rw.getReadHoldCount() == 0,"writer entered");
            write.lock();
            check(rw.isWriteLockedByCurrentThread() && rw.getReadLockCount() == 0, "missing writer");
            write.unlock();
            post("writer");
        });
    }
    void pressed() {
        if (phase++ == 0) {
            check(rw.hasQueuedThread(second) && rw.writerOnly(second)
                && rw.getReadLockCount() == 3 && rw.getReadHoldCount() == 1, "owner counts");
            LockSupport.unpark(first);
        } else { read.unlock(); }
    }
}
class WriteCondition extends Screen {
    final ReentrantReadWriteLock rw = new ReentrantReadWriteLock();
    final Condition gate = rw.writeLock().newCondition();
    void begin() {
        first = start(() -> {
            rw.writeLock().lock(); rw.writeLock().lock();
            rw.readLock().lock();
            gate.awaitUninterruptibly();
            check(Thread.interrupted() && rw.getWriteHoldCount() == 2 && rw.getReadHoldCount() == 1,"restore");
            rw.writeLock().unlock(); rw.writeLock().unlock();
            rw.readLock().unlock();
            post("restored");
        });
    }
    void pressed() {
        if (phase++ == 0) {
            check(!rw.isWriteLocked() && rw.getReadLockCount() == 0,"release");
            first.interrupt();
            show("interrupted");
        } else {
            rw.writeLock().lock();
            check(rw.hasWaiters(gate), "cancelled");
            gate.signal();
            rw.writeLock().unlock();
        }
    }
}
class Fairness extends Screen {
    void begin() {
        lock.lock();
        first = start(() -> {
            lock.lock();
            post("queued acquired");
            lock.unlock();
        });
    }
    void pressed() {
        if (phase++ == 0) {
            lock.unlock();
            try {
                check(!lock.tryLock(0,TimeUnit.SECONDS),"timed barged");
                check(lock.tryLock(),"immediate refused");
                check(lock.owner() == Thread.currentThread() && lock.hasQueuedThread(first),"not held");
                show("immediate acquired");
            } catch (InterruptedException e) { show("interrupted"); }
        } else { lock.unlock(); }
    }
}
class Remaining extends Screen {
    void begin() {
        first = start(() -> {
            lock.lock();
            try {
                long left = condition.awaitNanos(40000001L);
                check(left == 33000001L && Thread.interrupted(),"bad remaining time or interrupt");
                post("returned");
            } catch (InterruptedException e) { post("late exception"); }
            finally { lock.unlock(); }
        });
    }
    void pressed() {
        lock.lock();
        condition.signal();
        first.interrupt();
        lock.unlock();
    }
}
class Serial extends Screen {
    final java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newSingleThreadExecutor();
    String order = "";
    void begin() {
        pool.execute(() -> {
            first = Thread.currentThread();
            lock.lock();
            try { order += "A"; condition.await(); order += "B"; }
            catch (InterruptedException e) { post("interrupted"); }
            finally { lock.unlock(); }
        });
        pool.execute(() -> {
            check(first == Thread.currentThread() && !lock.hasQueuedThreads(), "wrong worker");
            lock.lock();
            order += "C";
            lock.unlock();
            post(order);
        });
        pool.shutdown();
    }
    void pressed() {
        check("A".equals(order), "worker ran through park");
        lock.lock(); condition.signal(); lock.unlock();
    }
}
class MainBlock extends Screen {
    void begin() {
        first = start(() -> { lock.lock(); LockSupport.park(); });
        ui.post(() -> lock.lock());
    }
}
class MainWait extends Screen {
    void begin() {
        lock.lock();
        try { condition.await(); } catch (InterruptedException unexpected) {}
    }
}
`
const names = ['Reentrant','ReadWrite','Handles','Errors','Interrupted','Immediate']
let fixture
function load() { return fixture ??= javaFixture({imports,checks,names,android}) }
for (const [i,name] of names.entries()) {
  test('guest Lock and Condition match the JDK for '+name,sdkTest,t=>{
    const {dex,expected} = load()
    const {guest,draw} = runtime(dex,'Check'+name)
    t.after(()=>guest.destroy())
    assert.deepEqual(draw(),[expected[i]])
  })
}
function open(t,name) {
  const {dex} = load()
  let now = 1000
  const clock = t.mock.method(performance,'now',()=>now)
  t.after(()=>clock.mock.restore())
  const app = runtime(dex,name)
  t.after(()=>app.guest.destroy())
  return {...app,advance:ms=>{ now+=ms }}
}
test('a queued worker waits for the final unlock, preserving queue order, identity and LockSupport permits',sdkTest,t=>{
  const {guest,draw,click} = open(t,'Contention')
  assert.deepEqual(draw(),['waiting'])
  assert.deepEqual(click(),['still locked'])
  assert.deepEqual(click(),['12'])
  assert.equal(guest.wake(),false)
})
test('timed acquisition expires at its deadline and a second attempt acquires on release',sdkTest,t=>{
  const {guest,advance,draw,click} = open(t,'Timeout')
  assert.deepEqual(draw(),['waiting'])
  assert.equal(guest.workerDelay(),25)
  advance(24)
  assert.equal(guest.wake(),false)
  assert.equal(guest.workerDelay(),1)
  advance(1)
  assert.equal(guest.wake(),true)
  assert.deepEqual(draw(),['expired'])
  assert.equal(guest.workerDelay(),1000)
  assert.deepEqual(click(),['acquired'])
  assert.equal(guest.workerDelay(),0)
})
test('worker interrupt cancels lockInterruptibly while lock waits and retains the flag',sdkTest,t=>{
  const {draw,click} = open(t,'InterruptLock')
  assert.deepEqual(draw(),['waiting'])
  assert.deepEqual(click(),['caught'])
  assert.deepEqual(click(),['preserved'])
})
test('signal and signalAll transfer FIFO waiters to the lock before restoring their hold counts',sdkTest,t=>{
  const {draw,click} = open(t,'Signals')
  assert.deepEqual(draw(),['waiting'])
  assert.deepEqual(click(),['1'])
  assert.deepEqual(click(),['123'])
})
test('an interrupted condition waiter throws in the guest only after reacquiring its lock',sdkTest,t=>{
  const {draw,click} = open(t,'InterruptCondition')
  assert.deepEqual(draw(),['waiting'])
  assert.deepEqual(click(),['held'])
  assert.deepEqual(click(),['restored'])
})
test('condition deadlines round up to worker ticks and a signal cancels the deadline even if reacquisition waits',sdkTest,t=>{
  const {guest,draw,click,advance} = open(t,'TimedCondition')
  assert.deepEqual(draw(),['waiting'])
  assert.equal(guest.workerDelay(),11)
  advance(11)
  assert.equal(guest.wake(),true)
  assert.deepEqual(draw(),['timeout'])
  assert.equal(guest.workerDelay(),100)
  assert.deepEqual(click(),['signaling'])
  assert.equal(guest.workerDelay(),0)
  advance(200)
  assert.equal(guest.wake(),false)
  assert.deepEqual(click(),['signaled'])
})
test('shared readers keep independent counts and exclude a writer until the last release',sdkTest,t=>{
  const {draw,click} = open(t,'ReadShared')
  assert.deepEqual(draw(),['waiting'])
  assert.deepEqual(click(),['one reader'])
  assert.deepEqual(click(),['writer'])
})
test('write conditions fully release and restore read and write counts, retaining uninterruptible status',sdkTest,t=>{
  const {draw,click} = open(t,'WriteCondition')
  assert.deepEqual(draw(),['waiting'])
  assert.deepEqual(click(),['interrupted'])
  assert.deepEqual(click(),['restored'])
})
test('untimed tryLock can barge while a timed attempt respects the fair queue',sdkTest,t=>{
  const {draw,click} = open(t,'Fairness')
  assert.deepEqual(draw(),['waiting'])
  assert.deepEqual(click(),['immediate acquired'])
  assert.deepEqual(click(),['queued acquired'])
})
test('awaitNanos preserves sub-millisecond remainders and an interrupt after signal',sdkTest,t=>{
  const {draw,click,advance,guest} = open(t,'Remaining')
  assert.deepEqual(draw(),['waiting'])
  assert.equal(guest.workerDelay(),41)
  advance(7)
  assert.deepEqual(click(),['returned'])
  assert.equal(guest.workerDelay(),0)
})
test('a serial executor cannot reuse its worker while the first job is waiting',sdkTest,t=>{
  const {draw,click} = open(t,'Serial')
  assert.deepEqual(draw(),['waiting'])
  assert.deepEqual(click(),['ABC'])
})
test('two guest processes never share waiters or signals',sdkTest,t=>{
  const {dex} = load()
  const a = runtime(dex,'Signals'), b = runtime(dex,'Signals')
  t.after(()=>{ a.guest.destroy(); b.guest.destroy() })
  assert.deepEqual(a.draw(),['waiting'])
  assert.deepEqual(b.draw(),['waiting'])
  assert.deepEqual(b.click(),['1'])
  assert.deepEqual(a.draw(),['waiting'])
  assert.deepEqual(a.click(),['1'])
  assert.deepEqual(a.click(),['123'])
  assert.deepEqual(b.draw(),['1'])
  assert.deepEqual(b.click(),['123'])
})
test('blocking the main guest never blocks the host or silently grants a contended lock',sdkTest,()=>{
  const {dex} = load()
  assert.throws(()=>runtime(dex,'MainBlock'),/Contended Java lock.*main thread/)
  assert.throws(()=>runtime(dex,'MainWait'),/Condition\.await.*main thread/)
})
