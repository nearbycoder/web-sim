import assert from 'node:assert/strict'
import test from 'node:test'
import {javaFixture, runtime, sdkTest} from './dex-helpers.mjs'

// One SDK/D8 image contains both the desktop Java comparison cases and
// the Android-only scheduling probes. The JDK harness bounds the process,
// and every desktop executor shuts down even if an assertion path throws.
const imports=`
import java.util.concurrent.*;
import java.util.concurrent.locks.LockSupport;
`
const comparisons={
  Immediate:`
    Thread caller=Thread.currentThread();
    ThreadLocal<String> state=new ThreadLocal<>();
    state.set("main");
    Future<Object> result=pool.submit(() -> {
        boolean separate=Thread.currentThread()!=caller && state.get()==null;
        state.set("worker");
        return separate ? marker : null;
    });
    Object first=result.get();
    return (first==marker)+"/"+(result.get(0,TimeUnit.NANOSECONDS)==first)+"/"+result.isDone()
        +"/"+result.isCancelled()+"/"+result.cancel(false)+"/"+state.get();`,
  RunnableValues:`
    String[] trace={""};
    Future<?> plain=pool.submit(() -> { trace[0]+="A"; });
    boolean empty=plain.get()==null;
    Future<Object> value=pool.submit(() -> { trace[0]+="B"; },marker);
    boolean exact=value.get(2,TimeUnit.SECONDS)==marker;
    Future<Object> nullable=pool.submit((Callable<Object>)() -> null);
    return empty+"/"+exact+"/"+(nullable.get()==null)+"/"+trace[0];`,
  Factory:`
    Thread caller=Thread.currentThread();
    Factory factory=new Factory();
    pool.shutdown();
    pool=Executors.newSingleThreadExecutor(factory);
    Future<Thread> first=pool.submit(() -> Thread.currentThread());
    boolean before=factory.submitter==caller && factory.calls==1;
    Thread one=first.get();
    Future<Thread> second=pool.submit(() -> Thread.currentThread());
    Thread two=second.get();
    return before+"/"+(one==two)+"/"+(one==factory.thread)+"/"+one.getName()+"/"+factory.calls;`,
  ExceptionCause:`
    IllegalStateException cause=new IllegalStateException("problem");
    Future<Object> failure=pool.submit((Callable<Object>)() -> { throw cause; });
    String trace="";
    try { failure.get(); }
    catch(ExecutionException e){ trace+=(e.getCause()==cause)+"/"+e.getCause().getMessage(); }
    try { failure.get(0,TimeUnit.MILLISECONDS); }
    catch(ExecutionException e){ trace+="/"+(e.getCause()==cause); }
    Future<?> bad=pool.submit((Runnable)() -> { throw cause; });
    try { bad.get(); }
    catch(ExecutionException e){ trace+="/"+(e.getCause()==cause); }
    return trace+"/"+failure.isDone()+"/"+failure.isCancelled()+"/"+failure.cancel(true)
        +"/"+pool.submit(() -> "again").get();`,
  Backlog:`
    StringBuilder trace=new StringBuilder();
    Future<?> a=pool.submit(() -> { trace.append("A"); });
    Future<String> b=pool.submit(() -> { trace.append("B"); return "B"; });
    Future<String> c=pool.submit(() -> { trace.append("C"); return trace.toString(); });
    String finalTrace=c.get();
    return finalTrace+"/"+a.isDone()+"/"+b.isDone()+"/"+b.get();`,
  RetryFactory:`
    int[] attempts={0};
    pool.shutdown();
    pool=Executors.newSingleThreadExecutor(task -> {
        if(++attempts[0]==1) throw new IllegalStateException("factory");
        return new Thread(task,"retry");
    });
    String trace="";
    try { pool.submit(() -> marker); } catch(IllegalStateException expected){ trace+=expected.getMessage(); }
    return trace+"/"+pool.submit(() -> Thread.currentThread().getName()).get()+"/"+attempts[0];`,
  Rejected:`
    String trace="";
    pool.shutdown();
    try { pool.submit((Callable<Object>)() -> marker); } catch(RejectedExecutionException expected){ trace+="C"; }
    try { pool.submit(() -> {}); } catch(RejectedExecutionException expected){ trace+="R"; }
    try { pool.submit(() -> {},marker); } catch(RejectedExecutionException expected){ trace+="V"; }
    return trace+"/"+pool.isShutdown();`,
  NullJobs:`
    String trace="";
    try { pool.submit((Runnable)null); } catch(NullPointerException expected){ trace+="R"; }
    try { pool.submit((Callable<Object>)null); } catch(NullPointerException expected){ trace+="C"; }
    try { pool.submit(null,marker); } catch(NullPointerException expected){ trace+="V"; }
    return trace+"/"+pool.submit(() -> marker).isCancelled();`,
}
const names=Object.keys(comparisons)
const checks=`
class Factory implements ThreadFactory {
    int calls;
    Thread submitter,thread;
    public Thread newThread(Runnable target){
        calls++;
        submitter=Thread.currentThread();
        return thread=new Thread(target,"custom");
    }
}
class Checks {
    ${names.map(name=>`
    static String ${name}() throws Exception {
        Object marker=new Object();
        ExecutorService pool=Executors.newSingleThreadExecutor();
        try { ${comparisons[name]} } finally { pool.shutdown(); }
    }`).join('\n')}
}
`

const android=`
abstract class Screen extends Activity {
    final ExecutorService pool=Executors.newSingleThreadExecutor();
    final ThreadLocal<String> local=new ThreadLocal<>();
    android.os.Handler ui;
    android.widget.Button label;
    Thread main,producer;
    Future<String> result;
    public void onCreate(Bundle state){
        super.onCreate(state);
        main=Thread.currentThread();
        ui=new android.os.Handler(android.os.Looper.getMainLooper());
        label=new android.widget.Button(this);
        label.setAllCaps(false);
        label.setOnClickListener(v -> pressed());
        label.setText("start");
        setContentView(label);
        local.set("ui");
        begin();
    }
    abstract void begin();
    void pressed(){ LockSupport.unpark(producer); }
    void show(String text){
        boolean onUI=Thread.currentThread()==main && android.os.Looper.myLooper()==ui.getLooper();
        label.setText(onUI && "ui".equals(local.get()) ? text : "wrong thread");
    }
    void gate(boolean fail){
        result=pool.submit(() -> {
            producer=Thread.currentThread();
            local.set("producer");
            LockSupport.park(this);
            if(fail) throw new IllegalStateException("from task");
            return producer!=main && "producer".equals(local.get()) ? "ready" : "wrong producer";
        });
    }
    void worker(Runnable task){ new Thread(task).start(); }
}
class Serial extends Screen {
    String trace="";
    Thread first;
    Future<?> runnable;
    Future<Object> supplied;
    Object marker=new Object();
    void begin(){
        pool.execute(() -> { first=Thread.currentThread(); trace+="A"; });
        runnable=pool.submit(() -> { trace+=first==Thread.currentThread()?"B":"!"; });
        supplied=pool.submit(() -> { trace+=first==Thread.currentThread()?"C":"!"; },marker);
        result=pool.submit(() -> {
            trace+=first==Thread.currentThread()?"D":"!";
            return trace;
        });
        pool.execute(() -> ui.post(() -> {
            try {
                show(result.get()+"/"+(runnable.get()==null)+"/"+(supplied.get()==marker)
                    +"/"+runnable.isDone()+"/"+supplied.isDone()+"/"+pool.isTerminated());
            } catch(Exception e){ show("unexpected"); }
        }));
        pool.shutdown();
    }
}
class Cancelled extends Screen {
    String trace="";
    void begin(){
        gate(false);
        Future<String> dropped=pool.submit(() -> { trace+="wrong"; return "bad"; });
        String state=dropped.isDone()+"/"+dropped.cancel(false)+"/"+dropped.cancel(true)+"/"
            +dropped.isDone()+"/"+dropped.isCancelled();
        try { dropped.get(); } catch(CancellationException expected){ trace+="C"; }
        catch(Exception other){ trace+="!"; }
        try { dropped.get(1,TimeUnit.NANOSECONDS); } catch(CancellationException expected){ trace+="T"; }
        catch(Exception other){ trace+="!"; }
        pool.execute(() -> ui.post(() -> show(trace+"/drained")));
        pool.shutdown();
        show(state+"/"+trace);
    }
}
class Waiting extends Screen {
    int clicks;
    void begin(){
        gate(false);
        worker(() -> {
            Thread me=Thread.currentThread();
            local.set("consumer");
            ui.post(() -> show("waiting/"+result.isDone()));
            try {
                String answer=result.get();
                boolean resumed=me==Thread.currentThread() && me!=producer && me!=main;
                String summary=answer+"/"+resumed+"/"+local.get()+"/"+result.isDone();
                ui.post(() -> show(summary));
            } catch(Exception e){ ui.post(() -> show("error")); }
        });
    }
    void pressed(){
        if(++clicks==1){
            Object[] fill=new Object[600];
            for(int i=0;i<fill.length;i++) fill[i]=new Object();
            show(fill[0]!=fill[599] && !result.isDone() ? "responsive" : "early");
        } else super.pressed();
    }
}
class Failure extends Screen {
    void begin(){
        gate(true);
        worker(() -> {
            ui.post(() -> show("waiting"));
            try { result.get(); ui.post(() -> show("returned")); }
            catch(ExecutionException expected){
                Throwable cause=expected.getCause();
                String summary=(cause instanceof IllegalStateException)+"/"+cause.getMessage()+"/"+result.isDone();
                ui.post(() -> show(summary));
            } catch(InterruptedException e){ ui.post(() -> show("interrupted")); }
        });
    }
}
class Timed extends Screen {
    void begin(){
        gate(false);
        worker(() -> {
            try {
                try { result.get(0,TimeUnit.NANOSECONDS); }
                catch(TimeoutException expected){ ui.post(() -> show("pending")); }
                String value=result.get(12,TimeUnit.MILLISECONDS);
                ui.post(() -> show("early/"+value));
            } catch(TimeoutException expected){
                ui.post(() -> show("timeout/"+result.isDone()+"/"+result.isCancelled()));
                try {
                    String value=result.get();
                    ui.post(() -> show("later/"+value));
                } catch(Exception e){ ui.post(() -> show("lost")); }
            } catch(Exception other){ ui.post(() -> show("error")); }
        });
    }
}
class Fanout extends Screen {
    int done,clicks;
    Thread interrupted;
    void begin(){
        gate(false);
        for(int i=0;i<3;i++) {
            final int id=i;
            Thread reader=new Thread(() -> {
                String summary;
                try { summary=result.get(); }
                catch(InterruptedException e){ summary="interrupt/"+Thread.currentThread().isInterrupted(); }
                catch(ExecutionException e){ summary="failed"; }
                String answer=summary;
                ui.post(() -> {
                    if(id==0) show(answer+"/"+result.isDone());
                    else { done|=1<<id; show(answer+"/"+done); }
                });
            });
            if(i==0) interrupted=reader;
            reader.start();
        }
        show("waiting");
    }
    void pressed(){ if(++clicks==1) interrupted.interrupt(); else super.pressed(); }
}
class CancelWait extends Screen {
    boolean ran;
    Future<String> pending;
    void begin(){
        gate(false);
        pending=pool.submit(() -> { ran=true; return "late"; });
        worker(() -> {
            try { pending.get(); ui.post(() -> show("returned")); }
            catch(CancellationException expected){ ui.post(() -> show("cancel/"+ran)); }
            catch(Exception other){ ui.post(() -> show("error")); }
        });
        pool.execute(() -> ui.post(() -> show("drained/"+ran)));
        show("pending");
    }
    void pressed(){ if(!pending.isDone()) pending.cancel(true); else super.pressed(); }
}
class CancelHead extends Screen {
    void begin(){
        Future<?> first=pool.submit(() -> { show("wrong"); });
        boolean cancelled=first.cancel(false);
        Future<String> next=pool.submit(() -> "next");
        try { show(cancelled+"/"+next.get()); } catch(Exception other){ show("error"); }
    }
}
class BlockInside extends Screen {
    void begin(){
        gate(false);
        try { show(result.get()); } catch(Exception other){ show("error"); }
    }
}
class BusyMain extends Screen {
    void begin(){ gate(false); show("pending"); }
    void pressed(){
        try { show(result.get()); } catch(Exception e){ show("unexpected"); }
    }
}
`

let fixture
test.before(()=>{
  if(!sdkTest.skip) fixture=javaFixture({imports,checks,names,android})
})

function open(t,name){
  let now=1000
  const timer=t.mock.method(performance,'now',()=>now)
  t.after(()=>timer.mock.restore())
  const app=runtime(fixture.dex,name)
  t.after(()=>app.guest.close())
  return {...app,advance:ms=>{now+=ms}}
}

for(const [index,name] of names.entries()){
  test('Submitted futures agree with the JDK on '+name.replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase(),sdkTest,t=>{
    assert.deepEqual(open(t,'Check'+name).draw(),[fixture.expected[index]])
  })
}
test('Serial execute and submit tasks share their worker and drain in FIFO order after shutdown',sdkTest,t=>{
  assert.deepEqual(open(t,'Serial').draw(),['ABCD/true/true/true/true/true'])
})
test('Cancelling a queued callable skips it, wakes get immediately and preserves later work',sdkTest,t=>{
  const {draw,click}=open(t,'Cancelled')
  assert.deepEqual(draw(),['false/true/false/true/true/CT'])
  assert.deepEqual(click(),['CT/drained'])
})
test('A waiting worker preserves its stack and local state while the UI and collection continue',sdkTest,t=>{
  const {draw,click,guest}=open(t,'Waiting')
  assert.deepEqual(draw(),['waiting/false'])
  assert.equal(guest.workerDelay(),0)
  assert.deepEqual(click(),['responsive'])
  assert.deepEqual(click(),['ready/true/consumer/true'])
  assert.equal(guest.wake(),false)
})
test('A parked get resumes with the original task failure wrapped in ExecutionException',sdkTest,t=>{
  const {draw,click}=open(t,'Failure')
  assert.deepEqual(draw(),['waiting'])
  assert.deepEqual(click(),['true/from task/true'])
})
test('Timed get expires at its deadline without cancelling the future, then permits a second wait',sdkTest,t=>{
  const {guest,draw,click,advance}=open(t,'Timed')
  assert.deepEqual(draw(),['pending'])
  assert.equal(guest.workerDelay(),12)
  advance(11)
  assert.equal(guest.wake(),false)
  assert.equal(guest.workerDelay(),1)
  advance(1)
  assert.equal(guest.wake(),true)
  assert.deepEqual(draw(),['timeout/false/false'])
  assert.deepEqual(click(),['later/ready'])
  assert.equal(guest.workerDelay(),0)
})
test('Completion before the deadline removes the timer and delivers the result exactly once',sdkTest,t=>{
  const {guest,draw,click,advance}=open(t,'Timed')
  assert.deepEqual(draw(),['pending'])
  advance(4)
  assert.deepEqual(click(),['early/ready'])
  advance(100)
  assert.equal(guest.workerDelay(),0)
  assert.equal(guest.wake(),false)
})
test('A UI get cannot block the browser on a parked worker',sdkTest,t=>{
  const {draw,click}=open(t,'BusyMain')
  assert.deepEqual(draw(),['pending'])
  assert.throws(()=>click(),/Future.get would block the Android main thread/)
})

test('An interrupted waiter clears its own flag, while the remaining waiters receive the result',sdkTest,t=>{
  const {draw,click}=open(t,'Fanout')
  assert.deepEqual(draw(),['waiting'])
  assert.deepEqual(click(),['interrupt/false/false'])
  assert.deepEqual(click(),['ready/6'])
})
test('Cancelling a pending task wakes its waiting reader without running the cancelled callback',sdkTest,t=>{
  const {draw,click}=open(t,'CancelWait')
  assert.deepEqual(draw(),['pending'])
  assert.deepEqual(click(),['cancel/false'])
  assert.deepEqual(click(),['drained/false'])
})
test('UI get skips a cancelled queue head when a runnable future follows',sdkTest,t=>{
  assert.deepEqual(open(t,'CancelHead').draw(),['true/next'])
})
test('UI get cannot turn an inline parking callback into a suspended Activity launch',sdkTest,t=>{
  assert.throws(()=>open(t,'BlockInside'),/Cannot suspend a Java framework callback|Future.get would block the Android main thread/)
})
