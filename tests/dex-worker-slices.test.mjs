import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { byId } from '../runtime/devices.mjs'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

// Each fixture uses the ordinary Activity, Java file APIs and background
// threads. Nothing in the program knows when the VM is about to yield.
const source = `
import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.Button;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

public class Probe extends Activity {
    Button output;
    Handler main;
    boolean started;
    int starts, exits, paints, touches;
    File file;
    int bytes() { return 131072; }
    int iterations() { return 300000; }
    void runJob() { new Thread(() -> work(1)).start(); }
    public void onCreate(Bundle b) {
        super.onCreate(b);
        main = new Handler(Looper.getMainLooper());
        output = new Button(this);
        output.setAllCaps(false);
        output.setText("start");
        output.setOnClickListener(v -> press());
        setContentView(output);
    }
    void press() {
        if (started) { output.setText("tap" + (++touches)); return; }
        started = true;
        try {
            byte[] data = new byte[bytes()];
            Arrays.fill(data, (byte) 65);
            file = new File(getFilesDir(),"a");
            FileOutputStream s = new FileOutputStream(file);
            s.write(data); s.close();
        } catch (IOException e) { throw new RuntimeException(e); }
        output.setText("started");
        runJob();
    }
    int read() throws IOException {
        Reader r = new InputStreamReader(new FileInputStream(file),StandardCharsets.UTF_8);
        char[] block = new char[8192];
        int n, total = 0;
        while ((n = r.read(block)) != -1) total += n;
        r.close();
        return total;
    }
    int mix(int n, int count) {
        for (int i=0; i<count; ++i) n = n*31+i;
        return n;
    }
    void compute(int id, String[] label) {
        int hash = mix(id,iterations());
        label[0] += ":" + hash;
        throw new IllegalStateException("caught");
    }
    void work(int id) {
        ++starts;
        try {
            String[] held = { id + ":" + read() };
            try { compute(id,held); }
            catch (IllegalStateException e) {
                if (!"caught".equals(e.getMessage())) throw e;
                done(held[0]);
            }
        } catch (IOException e) { throw new RuntimeException(e); }
        finally { ++exits; }
    }
    void done(String value) {
        main.post(() -> output.setText(value + ":" + starts + ":" + exits + ":" + (++paints)));
    }
}
class ShortRead extends Probe {
    int bytes() { return 32768; }
}
class Endless extends Probe {
    int bytes() { return 32769; }
    int iterations() { return 50000000; }
}
class Two extends Probe {
    void runJob() { super.runJob(); new Thread(() -> work(2)).start(); }
    String result = "";
    void done(String value) {
        main.post(() -> {
            result += value + "/";
            output.setText(result + starts + ":" + exits + ":" + (++paints));
        });
    }
}
class OnMain extends Probe {
    int rounds() { return 2600000; }
    void done(String value) {
        main.post(() -> {
            synchronized (output) {
                try {
                    int result = mix(++paints,rounds());
                    throw new IllegalArgumentException(Integer.toString(result));
                } catch (IllegalArgumentException done) {
                    output.setText(value + "/" + done.getMessage() + "/" + paints);
                }
            }
        });
        main.post(() -> output.setText(output.getText().toString() + ":after"));
    }
}
class EndlessMain extends OnMain {
    int rounds() { return 50000000; }
}
class Input extends OnMain {
    int moves;
    public void onCreate(Bundle b) {
        super.onCreate(b);
        output.setOnTouchListener((v,e) -> {
            if (e.getAction()==2) moves++;
            return false;
        });
    }
    void press() {
        if (!started) { super.press(); return; }
        output.setText("tap" + (++touches) + "/" + moves);
    }
}
class Cancel extends Probe {
    boolean ready;
    Runnable pending = () -> output.setText("cancel failed");
    void press() {
        if (ready) {
            boolean queued = main.hasCallbacks(pending);
            main.removeCallbacks(pending);
            output.setText(queued && !main.hasCallbacks(pending) ? "cancelled" : "missing");
        } else if (!started) { super.press(); }
        else { output.setText("waiting"); }
    }
    void done(String value) {
        main.post(() -> {
            ready = true;
            output.setText("ready:" + mix(5,100000));
        });
        main.post(pending);
        main.post(() -> output.setText(output.getText().toString() + ":tail"));
    }
}
`
let dex
function open(t, activity = 'Probe', cooperativeIO = false) {
  const app = runtime(dex ??= compileJava(source), activity, {cooperativeIO})
  t.after(() => app.guest.close())
  assert.deepEqual(app.draw(), ['start'])
  return app
}
function hash(n, count = 300000) {
  for (let i=0; i<count; ++i) n = Math.imul(n,31)+i|0
  return n
}
function drain(guest) {
  let ticks = 0
  while (guest.workerDelay()) {
    assert.ok(++ticks < 96, 'worker must stop or fail within its finite allowance')
    guest.wake()
  }
  assert.equal(guest.wake(),false)
  assert.equal(guest.wakeDelay(),0)
  return ticks
}

test('a large read yields without replaying Java calls and survives pause, input and collection',sdkTest,t=>{
  const {guest,draw,click} = open(t)
  assert.deepEqual(click(),['started'])
  assert.equal(guest.workerDelay(),1)
  assert.equal(guest.wake(),false)
  assert.deepEqual(click(),['tap1'])
  guest.suspend(true)
  assert.equal(guest.workerDelay(),0)
  assert.equal(guest.wake(),false)
  guest.suspend(false)
  assert.equal(guest.workerDelay(),1)
  assert.deepEqual(click(),['tap2'])
  assert.ok(drain(guest)>2)
  assert.deepEqual(draw(),['1:131072:'+hash(1)+':1:1:1'])
})
test('small file readers preserve synchronous worker dispatch',sdkTest,t=>{
  const {guest,click} = open(t,'ShortRead')
  assert.deepEqual(click(),['1:32768:'+hash(1)+':1:1:1'])
  assert.equal(drain(guest),0)
})
test('two busy workers both finish with their own registers and callback objects',sdkTest,t=>{
  const {guest,click,draw} = open(t,'Two')
  assert.deepEqual(click(),['started'])
  assert.ok(drain(guest)>4)
  assert.deepEqual(draw(),['1:131072:'+hash(1)+'/2:131072:'+hash(2)+'/2:2:2'])
})
test('a resumed Handler batch preserves cancellation and its original delivery order',sdkTest,t=>{
  const {guest,click,draw} = open(t,'Cancel')
  assert.deepEqual(click(),['started'])
  let attempts = 0
  while (guest.workerDelay() && !draw()[0].startsWith('ready:') && ++attempts<60) guest.wake()
  assert.deepEqual(draw(),['ready:'+hash(5,100000)])
  assert.deepEqual(click(),['cancelled'])
  assert.ok(drain(guest)>0)
  assert.deepEqual(draw(),['cancelled:tail'])
})
test('extra worker time is finite even across repeated wakes',sdkTest,t=>{
  const {guest,click} = open(t,'Endless')
  assert.deepEqual(click(),['started'])
  assert.throws(()=>drain(guest), /DEX (instruction|work) limit exceeded/)
})

function dispatch(guest) {
  let turns = 0, wakes = 0
  while (guest.workerDelay()) {
    assert.ok(++wakes < 96)
    guest.wake()
    while (guest.responsePending()) {
      assert.ok(++turns < 400, 'a yield must not grant a fresh instruction allowance')
      guest.continueResponse()
    }
  }
  return turns
}
for (const cooperative of [false,true]) {
  test('large main-looper callback preserves result, lock, catch and posted tail ' +
    (cooperative ? 'across browser tasks' : 'in a synchronous host'),sdkTest,t=>{
    const {guest,draw,click} = open(t,'OnMain',cooperative)
    assert.deepEqual(click(),['started'])
    assert.equal(dispatch(guest)>10,cooperative)
    assert.deepEqual(draw(),['1:131072:'+hash(1)+'/'+hash(1,2600000)+'/1:after'])
    assert.equal(guest.responsePending(),false)
    assert.equal(guest.wakeDelay(),0)
  })
}
test('a nonterminating main callback exhausts its grant even with host yields',sdkTest,t=>{
  const {guest,click} = open(t,'EndlessMain',true)
  click()
  assert.throws(()=>dispatch(guest),/DEX instruction limit exceeded/)
})

// Drive the shipped browser entry with a real guest. Only the Canvas and
// browser event loop are substitutes. Retain stale messages deliberately to
// exercise callbacks already posted when the page pauses or replaces a VM.
let browser
async function session(t,activity) {
  browser ??= buildSync({entryPoints:['web/dex.ts'],bundle:true,write:false,format:'iife',globalName:'ui'}).outputFiles[0].text
  let live=0,painted=0,now=10000,afterPaint
  const messages=[],errors=[],timers=new Set(),frames=new Set()
  class MessageChannel {
    constructor() {
      live+=2
      this.port1={close:()=>live--}
      this.port2={close:()=>live--,postMessage:()=>messages.push(this.port1.onmessage)}
    }
  }
  const ctx={
    setTransform(){},clearRect(){},fillRect(){},beginPath(){},roundRect(){},fill(){},stroke(){},
    arc(){},moveTo(){},lineTo(){},measureText:s=>({width:s.length*8}),fillText(){},
  }
  const canvas={getContext:()=>ctx,setAttribute(){},remove(){}}
  const realm={MessageChannel,queueMicrotask,TextEncoder,TextDecoder,document:{createElement:()=>canvas},
    performance:{now:()=>now},setTimeout(fn){timers.add(fn);return fn},clearTimeout(fn){timers.delete(fn)},
    requestAnimationFrame(fn){frames.add(fn);return fn},cancelAnimationFrame(fn){frames.delete(fn)}}
  const {dexActivity}=runInNewContext(browser+';ui',realm)
  const s=dexActivity({
    app:{android:{activity,target:35},bundle:'example.probe',title:'Probe',version:'2.3',build:'7'},
    device:byId.get('pixel-7'),display:phone,mount:{append(){}},dark:false,ready(){},home(){},log(){},
    source(){},frame(){painted++;afterPaint?.()},error(e){errors.push(e)},
  },dex??=compileJava(source))
  t.after(()=>{
    s.dispose()
    assert.deepEqual(errors,[])
    assert.equal(live+timers.size+frames.size,0)
  })
  await Promise.resolve()
  const box=s.inspect().controls.find(c=>c.label==='start')
  const point={x:Math.round(box.x+box.width/2),y:Math.round(box.y+box.height/2)}
  const label=()=>s.inspect().controls[0]?.label
  function tap() {s.touch('down',point);s.touch('up',point)}
  function next() {
    assert.equal(messages.length,1,'one posted turn')
    const fn=messages.shift()
    now+=2
    fn()
    assert.ok(live<=2)
  }
  function drain(){
    let count=0
    while(messages.length) {assert.ok(++count<450);next()}
    assert.equal(live+timers.size+frames.size,0)
    return count
  }
  tap()
  assert.equal(label(),'started')
  for(let i=0;i<35;i++)next()
  return {s,tap,label,point,next,drain,messages,state:()=>({live,painted}),onPaint:fn=>afterPaint=fn}
}

test('a synchronous configuration broadcast cannot recursively repaint the entire queue',sdkTest,async t=>{
  const {s,state,drain,messages,onPaint}=await session(t,'Input')
  drain()
  const start=state().painted
  let echoes=0
  onPaint(()=>{
    if(echoes===30)return
    // The shell can broadcast consecutive snapshots from one inbox update.
    s.event('configuration',JSON.stringify({dark:false}))
    s.event('configuration',JSON.stringify({dark:!!(++echoes%2)}))
  })
  s.event('configuration',JSON.stringify({dark:true}))
  assert.ok(state().painted-start<=2,'at most one immediate flush per browser turn')
  assert.equal(messages.length,1)
  drain()
  assert.equal(echoes,30)
  assert.equal(state().painted-start,31,'only the latest snapshot per broadcast is needed')
})

test('browser pauses and resumes a held looper without reentering it or replaying any stale tasks',sdkTest,async t=>{
  const {s,state,label,messages,drain}=await session(t,'OnMain')
  const {painted}=state()
  s.event('pause')
  assert.deepEqual(state(),{live:0,painted})
  const stale=messages.shift()
  s.event('resume')
  stale()
  assert.deepEqual(state(),{live:2,painted})
  assert.equal(label(),'started')
  assert.ok(drain()>100)
  assert.equal(label(),'1:131072:'+hash(1)+'/'+hash(1,2600000)+'/1:after')
})

test('browser preserves all queued input samples and accepts new touches in order while draining',sdkTest,async t=>{
  const {s,label,point,next,drain}=await session(t,'Input')
  s.touch('down',point)
  for(let i=1;i<=4;i++)s.touch('move',{x:point.x+i,y:point.y})
  s.touch('up',point)
  assert.equal(label(),'started')
  for(let i=0;i<300 && label()==='started';i++)next()
  // The first paint after the callback may only have consumed DOWN.
  s.touch('down',point)
  s.touch('up',point)
  drain()
  assert.match(label(),/^tap2\/4(:after)?$/)
})

for(const operation of ['restart','dispose']) {
  test('browser '+operation+' drops a held Java stack and any queued input',sdkTest,async t=>{
    const {s,state,label,tap,messages}=await session(t,'Input')
    tap()
    const stale=messages.shift()
    s[operation]()
    const after=state()
    assert.equal(after.live,0)
    stale()
    assert.deepEqual(state(),after)
    if(operation==='restart')assert.equal(label(),'start')
    else assert.equal(s.capture(),null)
  })
}
