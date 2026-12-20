import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { primaryDex, unpackAPK } from '../runtime/android/package.mjs'
import { byId, metrics } from '../runtime/devices.mjs'
import { compileJava, sdkTest } from './dex-helpers.mjs'

function touchLab() {
  if (existsSync('.work/TouchLab.apk')) return readFileSync('.work/TouchLab.apk')
  const dir = mkdtempSync(join(tmpdir(),'web-sim-presentation-'))
  try {
    const path = join(dir,'TouchLab.apk')
    execFileSync('bash',['scripts/build-apk.sh','--touch',path])
    return readFileSync(path)
  } finally { rmSync(dir,{recursive:true,force:true}) }
}

// Timeouts can expire while the compositor is idle. Advancing the monotonic
// clock and letting the browser run its next rAF are separate operations.
function clock(tickOnRead) {
  let now = 10000, next = 0, reads = 0
  const timers = new Map(), frames = new Map()
  const host = {
    performance:{now(){ if (++reads === tickOnRead) now++; return now }},
    requestAnimationFrame(fn) { frames.set(++next,fn); return next },
    cancelAnimationFrame(id) { frames.delete(id) },
    setTimeout(fn,delay) { timers.set(++next,{fn,due:now+delay}); return next },
    clearTimeout(id) { timers.delete(id) },
  }
  function advance(ms) {
    const stop = now+ms
    for (let i=0; i<100; i++) {
      const first = [...timers].sort((a,b)=>a[1].due-b[1].due)[0]
      if (!first || first[1].due>stop) { now=stop; return }
      timers.delete(first[0])
      now = first[1].due
      first[1].fn()
    }
    assert.fail('Unexpected Android timer loop')
  }
  function present() {
    for (const [id,fn] of [...frames]) if (frames.delete(id)) fn(now)
  }
  return {host,timers,frames,advance,present,reads:()=>reads}
}

let fixture
async function launch(t, activity, tickOnRead) {
  if (!fixture) {
    const bytes = touchLab()
    const {app} = await unpackAPK(bytes)
    assert.equal(app.android.activity,'example.touch.Probe')
    const bundle = buildSync({entryPoints:['web/dex.ts'],bundle:true,format:'iife',globalName:'ui',write:false})
    fixture = {app,dex:primaryDex(bytes),code:bundle.outputFiles[0].text+';ui'}
  }
  const {app,dex,code} = {...fixture,...activity}
  const device = byId.get('galaxy-z-fold8'), display = metrics(device,true)
  const tick = clock(tickOnRead)
  const text = [], errors = []
  let draws = 0, sources = 0
  const ctx = {
    setTransform(){}, clearRect(){}, fillRect(){}, beginPath(){}, roundRect(){}, fill(){}, stroke(){},
    arc(){}, moveTo(){}, lineTo(){}, measureText(value){return {width:value.length*8}},
    fillText(value){text.push(value)},
  }
  const surface = {getContext:()=>ctx,setAttribute(){},remove(){}}
  const realm = {...tick.host,queueMicrotask,TextEncoder,TextDecoder,document:{createElement:()=>surface}}
  const {dexActivity} = runInNewContext(code,realm)
  const session = dexActivity({
    app,device,display,mount:{append(){}},dark:false,ready(){},home(){},log(){},
    source(){sources++}, frame(){draws++}, error(message){errors.push(message)},
  },dex)
  t.after(()=>{
    session.dispose()
    assert.deepEqual(errors,[])
    assert.equal(tick.frames.size+tick.timers.size,0)
  })
  await Promise.resolve()
  const point = label=>{
    const view = session.inspect().controls.find(c=>c.label===label)
    assert.ok(view,label)
    return {x:Math.round(view.x+view.width/2),y:Math.round(view.y+view.height/2)}
  }
  const report = ()=>({draws,sources})
  function idle() {
    assert.equal(tick.frames.size,0)
    assert.equal(tick.timers.size,0)
    const before = report()
    tick.advance(1000)
    tick.present()
    assert.deepEqual(report(),before)
  }
  if (activity) return {...tick,session,surface,text,report,idle}
  const pad = point('Gesture pad'), key = point('Tap or hold')
  idle()
  return {...tick,session,pad,key,surface,text,report,idle}
}

const probe = body => ({
  app:{android:{activity:'Probe',target:35},bundle:'example.probe',title:'Probe'},
  dex:compileJava(`
    import android.app.Activity;
    import android.os.Bundle;
    import android.view.Choreographer;
    import android.widget.TextView;
    class Probe extends Activity {
      public void onCreate(Bundle b) {
        super.onCreate(b);
        TextView label = new TextView(this);
        setContentView(label);
        label.setText("waiting");
        Choreographer clock = Choreographer.getInstance();
        ${body}
      }
    }
  `),
})

test('the first delayed frame stays scheduled when its deadline crosses during scheduling',sdkTest,async t=>{
  const sample = probe('clock.postFrameCallbackDelayed(nanos -> label.setText("ran"), 2);')
  // Move time by 1 ms at every possible clock read during launch.
  let count = 0
  for (let index=0; index<=count; index++) {
    const {text,reads,advance,present,idle,session} = await launch(t,sample,index)
    if (!index) count = reads()
    assert.ok(text.includes('waiting'))
    advance(5)
    present()
    assert.ok(text.includes('ran'),'missed delayed frame at clock read '+index)
    idle()
    session.dispose()
  }
})

test('timer work during a pending frame runs on time and presents both changes together',sdkTest,async t=>{
  const sample = probe(`
    new android.os.Handler(getMainLooper()).postDelayed(() -> label.setText("timer"), 5);
    clock.postFrameCallback(nanos -> label.setText(label.getText() + " frame"));
  `)
  const {advance,present,report,text,idle,frames} = await launch(t,sample)
  const initial = report()
  advance(8)
  assert.deepEqual(report(),initial)
  assert.equal(frames.size,1)
  present()
  assert.ok(text.includes('timer frame'))
  assert.equal(report().draws,initial.draws+1)
  idle()
})

test('removing the last frame from a timer still paints its changes once',sdkTest,async t=>{
  const sample = probe(`
    Choreographer.FrameCallback frame = nanos -> label.setText("cancelled frame ran");
    clock.postFrameCallback(frame);
    new android.os.Handler(getMainLooper()).postDelayed(() -> {
      clock.removeFrameCallback(frame);
      label.setText("updated");
    }, 5);
  `)
  const {advance,present,report,text,idle,frames} = await launch(t,sample)
  const initial = report()
  advance(8)
  assert.equal(frames.size,1)
  present()
  assert.ok(text.includes('updated'))
  assert.ok(!text.includes('cancelled frame ran'))
  assert.equal(report().draws,initial.draws+1)
  idle()
})

test('Touch Lab receives every MOVE while the Android bridge paints one frame per burst',sdkTest,async t=>{
  const {session,pad,frames,present,advance,report,text,idle} = await launch(t)
  // One above-threshold excursion at a different position in each burst
  // leaves a direction even though the finger returns to the starting point.
  // Sending only the last MOVE to the guest would lose the earlier swipe.
  const directions = [['Left',-160,0],['Right',160,0],['Up',0,-160],['Down',0,160]]
  for (const [index,[name,dx,dy]] of directions.entries()) {
    session.touch('down',pad)
    const before = report()
    text.length = 0
    for (let i=0; i<directions.length; i++) {
      advance(3)
      session.touch('move',i===index ? {x:pad.x+dx,y:pad.y+dy} : pad)
      assert.equal(frames.size,1)
    }
    assert.deepEqual(report(),before)
    present()
    assert.deepEqual(report(),{draws:before.draws+1,sources:before.sources+1})
    assert.ok(text.includes(name),name)
    assert.ok(text.includes('12'),'the guest received the last event timestamp')
    assert.equal(frames.size,0)
    session.touch('up',pad)
    assert.ok(session.inspect().text.includes('Released'))
  }
  idle()
})

test('framebuffer reads the size cheaply and capture or inspection flushes a pending MOVE exactly once',sdkTest,async t=>{
  const {session,pad,frames,surface,report,text,idle} = await launch(t)
  session.touch('down',pad)
  for (const method of ['capture','inspect']) {
    const before = report()
    text.length = 0
    const x = pad.x+(method==='capture' ? 135 : -135)
    session.touch('move',{x,y:pad.y})
    const buffer = session.framebuffer()
    assert.deepEqual([buffer.width,buffer.height],[2448,1848])
    assert.deepEqual(report(),before)
    assert.equal(frames.size,1)
    if (method==='capture') assert.equal(session.capture(),surface)
    else assert.ok(session.inspect().text.includes(String(x)))
    assert.ok(text.includes(String(x)))
    assert.deepEqual(report(),{draws:before.draws+1,sources:before.sources+1})
    idle()
  }
  session.touch('up',pad)
})

for (const action of ['up','cancel','pause','restart','dispose']) {
  test('a pending MOVE cannot redraw after '+action,sdkTest,async t=>{
    const {session,pad,frames,idle} = await launch(t)
    session.touch('down',pad)
    const end = {x:pad.x+120,y:pad.y}
    session.touch('move',end)
    assert.equal(frames.size,1)
    if (action==='up') session.touch('up',end)
    else if (action==='pause') session.event('pause')
    else session[action]()
    idle()
    if (action==='dispose') assert.equal(session.capture(),null)
    else if (action!=='pause') {
      const state = {up:'Released',cancel:'Canceled',restart:'Ready'}[action]
      assert.ok(session.inspect().text.includes(state))
    }
  })
}

test('missed taps stay idle and one stationary hold fires without any MOVE or animation frame',sdkTest,async t=>{
  const {session,key,advance,frames,timers,report,text,idle} = await launch(t)
  const before = report()
  session.touch('down',{x:1,y:1})
  session.touch('up',{x:1,y:1})
  assert.deepEqual(report(),before)
  idle()
  session.touch('down',key)
  advance(60)
  session.touch('up',key)
  assert.ok(session.inspect().text.includes('Tapped'))
  idle()
  session.touch('down',key)
  const pressed = report()
  text.length = 0
  assert.equal(timers.size,1)
  assert.equal(frames.size,0)
  advance(499)
  assert.deepEqual(report(),pressed)
  advance(1)
  assert.ok(text.includes('Held'))
  assert.equal(report().draws,pressed.draws+1)
  idle()
  session.touch('up',key)
  assert.ok(session.inspect().text.includes('Held'),'a consumed hold suppresses the tap')
  idle()
})
