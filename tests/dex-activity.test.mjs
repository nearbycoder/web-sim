import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { primaryDex, unpackAPK } from '../runtime/android/package.mjs'
import { byId, devices, metrics } from '../runtime/devices.mjs'
import { phone, runtime, sampleAPK, sdkTest } from './dex-helpers.mjs'

let source
async function sample() {
  if (!source) {
    const bytes = sampleAPK()
    const {app} = await unpackAPK(bytes)
    source = {bytes,app,dex:primaryDex(bytes)}
  }
  return source
}

test('SDK-built Tally executes its original DEX and keeps Bundle state across every Android display',sdkTest,async t=>{
  const {bytes,app,dex} = await sample()
  assert.deepEqual(bytes,sampleAPK(),'the unsigned build is reproducible')
  assert.equal(app.android.activity,'example.tally.TallyActivity')
  const original = dex.slice()
  const {guest,draw,click,labels,controls,boxes} = runtime(dex,app.android.activity)
  t.after(()=>guest.destroy())
  assert.deepEqual(draw(),['Tally','0','Taps recorded','＋ Add one','Reset'])
  assert.deepEqual(controls.map(c=>c.label),['＋ Add one','Reset'])
  assert.equal(labels[1].color,0xff00694e)
  assert.equal(boxes.find(b=>b.color===0xff00694e).radius,Math.round(28*phone.scale))
  const previous = controls[0].id
  assert.deepEqual(click().slice(1,3),['1','Tap recorded'])
  assert.deepEqual(click().slice(1,3),['2','Taps recorded'])
  assert.equal(guest.configure(phone,true),true)
  assert.equal(guest.activate(previous),false,'stale controls stop working before the next frame')
  assert.equal(draw()[1],'2')
  assert.equal(labels[1].color,0xff8ce6c5)
  assert.equal(guest.activate(previous),false,'a retired view cannot be activated')
  assert.equal(guest.configure(phone,true),false,'identical configuration leaves the activity in place')
  let checked = 0
  for (const device of devices.filter(d=>d.os==='android')) {
    for (const open of device.inner ? [false,true] : [false]) for (const rotated of [false,true]) {
      const display = metrics(device,open,rotated)
      guest.configure(display,!!(checked++%2))
      assert.equal(draw()[1],'2')
      assert.equal(controls.length,2,device.name)
      for (const {x,y,w,h} of controls) {
        assert.ok(x >= 0 && y >= 0 && w > 0 && h > 0 && x+w <= display.px && y+h <= display.py,device.name)
      }
      assert.ok(controls[0].y+controls[0].h <= controls[1].y,device.name)
      assert.ok(labels[2].y < controls[0].y,device.name)
    }
  }
  assert.equal(click(1)[1],'0')
  assert.deepEqual(dex,original)
  t.diagnostic('Verified '+checked+' Android device, fold and rotation combinations')
})

test('dexActivity draws through Paint and handles native-pixel touches, configuration, lifecycle and restart',sdkTest,async()=>{
  const {app,dex} = await sample()
  const {outputFiles} = buildSync({entryPoints:['web/dex.ts'],bundle:true,format:'iife',globalName:'ui',write:false})
  const drawn = []
  const ctx = {
    clearRect(){drawn.length=0}, setTransform(){}, beginPath(){}, roundRect(){}, fill(){}, stroke(){},
    arc(){}, moveTo(){}, lineTo(){}, measureText(value){ return {width:value.length*10} },
    fillText(text,x,y){ drawn.push({text,x,y,color:this.fillStyle}) },
  }
  let mounted = false, frames = 0, ready = 0, home = 0
  const surface = {getContext:()=>ctx,setAttribute(){},remove:()=>{mounted=false}}
  const measure = {measureText(text) {
    assert.equal(this.textBaseline,'alphabetic')
    return {width:text.length*10}
  }}
  const metricsCanvas = {getContext:()=>measure}
  measure.canvas = metricsCanvas
  let elements = 0
  const realm = {queueMicrotask,performance,TextEncoder,TextDecoder,document:{
    createElement:()=>elements++ ? metricsCanvas : surface,
  }}
  const {dexActivity} = runInNewContext(outputFiles[0].text+';ui',realm)
  const errors = []
  const preferences={save(bytes){this.snapshot=bytes.slice()},invalid(){assert.fail('Lost counter state')}}
  const session = dexActivity({
    app, device:byId.get('pixel-7'), display:phone, dark:false, mount:{append:()=>{mounted=true}},
    frame:()=>frames++, source(){}, ready:()=>ready++, home:()=>{home++;session.event('pause')}, log(){}, error:message=>errors.push(message),
  },dex,undefined,preferences)
  await Promise.resolve()
  assert.equal(ready,1)
  assert.equal(mounted,true)
  assert.equal(session.capture(),surface)
  assert.equal(surface.width,phone.px)
  assert.equal(surface.height,phone.py)
  assert.equal(ctx.textBaseline,'middle')
  assert.deepEqual([metricsCanvas.width,metricsCanvas.height],[1,1])
  const press = (action,i=0)=>{
    const {x,y,width,height} = session.inspect().controls[i]
    session.touch(action,{x:x+width/2,y:y+height/2})
  }
  const count = () => session.inspect().text[1]
  const tap = i=>{ press('down',i); press('up',i) }
  press('down')
  session.cancel()
  press('up')
  assert.equal(count(),'0')
  press('down')
  press('move',1)
  press('up')
  assert.equal(count(),'0')
  tap()
  assert.equal(count(),'1')
  session.event('pause')
  tap()
  assert.equal(count(),'1')
  session.event('resume')
  session.event('configuration',JSON.stringify({dark:true}))
  assert.equal(count(),'1')
  assert.equal(drawn.find(row=>row.text==='1').color,'#8ce6c5ff')
  const fold = byId.get('pixel-fold')
  const screen = metrics(fold,true)
  session.resize(fold,screen)
  assert.equal(count(),'1')
  assert.equal(surface.width,screen.px)
  assert.equal(surface.height,screen.py)
  tap()
  assert.equal(count(),'2')
  tap(1)
  assert.equal(count(),'0')
  session.key('Tab')
  session.key('Enter')
  assert.equal(count(),'1')
  assert.ok(preferences.snapshot.length)
  session.restart()
  assert.deepEqual(errors,[])
  assert.equal(count(),'1')
  tap(1)
  assert.equal(count(),'0')
  session.restart()
  assert.equal(count(),'0')
  session.key('Back')
  assert.equal(home,1)
  // Studio pauses inside the home callback. Resume must open a fresh
  // activity even though Back finished the previous one during dispatch.
  session.event('resume')
  tap()
  assert.equal(count(),'1')
  assert.equal(home,1)
  assert.ok(frames>=10)
  assert.deepEqual(errors,[])
  session.dispose()
  assert.equal(session.capture(),null)
  assert.equal(mounted,false)
  assert.deepEqual([metricsCanvas.width,metricsCanvas.height],[0,0])
})

test('repeated activity recreation reclaims old heaps and never revives stale input targets',sdkTest,async t=>{
  const {app,dex} = await sample()
  const {guest,draw,controls,click} = runtime(dex,app.android.activity)
  t.after(()=>guest.destroy())
  draw()
  const stale = controls[0].id
  for (let i = 1; i <= 512; i++) {
    assert.equal(click()[1],String(i))
    guest.configure(phone,!!(i%2))
    assert.equal(draw()[1],String(i))
    assert.equal(guest.activate(stale),false)
  }
  assert.equal(click(1)[1],'0')
})
