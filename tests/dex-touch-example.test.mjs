import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { primaryDex, unpackAPK } from '../runtime/android/package.mjs'
import { devices, metrics } from '../runtime/devices.mjs'
import { runtime, sdkTest } from './dex-helpers.mjs'

// Use the packaged launcher and original classes.dex. Tests never install the
// APK on a device and do not depend on an existing copy in .work.
function build() {
  const dir = mkdtempSync(join(tmpdir(),'web-sim-touch-'))
  const file = join(dir,'TouchLab.apk')
  try {
    execFileSync('bash',['scripts/build-apk.sh','--touch',file])
    return new Uint8Array(readFileSync(file))
  } finally { rmSync(dir,{recursive:true,force:true}) }
}

let sample
async function fixture() {
  if (!sample) {
    const bytes = build()
    const {app} = await unpackAPK(bytes)
    sample = {bytes,app,dex:primaryDex(bytes)}
  }
  return sample
}

async function launch(t) {
  const {app,dex} = await fixture()
  let now = 12000
  t.mock.method(performance,'now',()=>now)
  const task = runtime(dex,app.android.activity)
  t.after(()=>task.guest.destroy())
  const advance = ms=>{ now += ms }
  const target = name=>{
    const control = task.controls.find(c=>c.label===name)
    assert.ok(control,name)
    return control
  }
  const center = name=>{
    const {x,y,w,h} = target(name)
    return [Math.round(x+w/2),Math.round(y+h/2)]
  }
  const send = (action,point,ms=0)=>{
    advance(ms)
    task.guest.pointer(action,...point)
    return task.draw()
  }
  task.draw()
  return {...task,advance,target,center,send}
}

function values(labels,names) {
  return names.map(name=>{
    const index = labels.indexOf(name)
    assert.notEqual(index,-1,name)
    return labels[index+1]
  })
}
const counts = labels=>values(labels,['Taps','Holds','Swipes'])
const motion = labels=>values(labels,['Raw X','Raw Y','Time (ms)'])

test('Touch Lab builds reproducibly with a permission-free Android launcher',sdkTest,async()=>{
  const {bytes,app} = await fixture()
  assert.deepEqual(bytes,build())
  assert.equal(app.title,'Touch Lab')
  assert.equal(app.bundle,'example.touch')
  assert.equal(app.android.activity,'example.touch.Probe')
  assert.equal(app.android.target,35)
  assert.deepEqual(app.android.permissions,[])
  assert.equal(app.android.internet,false)
})

test('Touch Lab measures raw coordinates, duration and four swipe directions without counting a canceled contact',sdkTest,async t=>{
  const {send,center,target,draw} = await launch(t)
  const pad = target('Gesture pad')
  const [x,y] = center('Gesture pad')
  const d = Math.round(Math.min(pad.w,pad.h)/4)
  assert.deepEqual(motion(draw()),['—','—','—'])
  let swipes = 0
  for (const [name,dx,dy] of [['Left',-d,0],['Down',0,d],['Right',d,0],['Up',0,-d]]) {
    const end = [x+dx,y+dy]
    const down = send(0,[x,y])
    assert.ok(down.includes('Tracking'))
    assert.deepEqual(motion(down),[String(x),String(y),'0'])
    const move = send(2,end,42)
    assert.ok(move.includes(name))
    assert.deepEqual(motion(move),[...end.map(String),'42'])
    const up = send(1,end,83)
    assert.ok(up.includes('Released'))
    assert.deepEqual(motion(up),[...end.map(String),'125'])
    assert.deepEqual(counts(up),['0','0',String(++swipes)])
  }
  send(0,[x,y])
  send(2,[x+d,y],16)
  assert.ok(send(3,[x+d,y],24).includes('Canceled'))
  assert.deepEqual(counts(send(1,[x,y])),['0','0','4'])
})

test('pad clicks, accessibility actions and the native button distinguish taps from a consumed long press',sdkTest,async t=>{
  const {guest,draw,center,target,send,advance} = await launch(t)
  const pad = center('Gesture pad')
  const button = center('Tap or hold')
  send(0,pad)
  assert.deepEqual(counts(send(1,pad,45)),['1','0','0'])
  assert.equal(guest.activate(target('Gesture pad').id),true)
  assert.deepEqual(counts(draw()),['2','0','0'])
  send(0,button)
  assert.deepEqual(counts(send(1,button,90)),['3','0','0'])
  assert.equal(guest.touchDelay(),0)
  send(0,button)
  const delay = guest.touchDelay()
  assert.ok(delay > 90)
  advance(delay-1)
  assert.deepEqual(counts(draw()),['3','0','0'])
  advance(1)
  const held = draw()
  assert.ok(held.includes('Held'))
  assert.deepEqual(counts(held),['3','1','0'])
  assert.equal(guest.touchDelay(),0)
  advance(800)
  assert.deepEqual(counts(draw()),['3','1','0'])
  assert.deepEqual(counts(send(1,button)),['3','1','0'])
  send(0,button)
  send(3,button,20)
  advance(delay)
  assert.deepEqual(counts(draw()),['3','1','0'])
})

test('Touch Lab keeps its counters and usable targets across Android screens, rotations and night mode',sdkTest,async t=>{
  const {guest,draw,center,send,advance,labels,controls} = await launch(t)
  const original = sample.dex.slice()
  const button = center('Tap or hold')
  send(0,button)
  send(1,button,40)
  send(0,button)
  advance(800)
  draw()
  send(1,button)
  const [x,y] = center('Gesture pad')
  send(0,[x,y])
  send(1,[x+90,y],80)
  let checked = 0
  for (const device of devices.filter(d=>d.os==='android')) {
    for (const open of device.inner ? [false,true] : [false]) for (const rotated of [false,true]) {
      const m = metrics(device,open,rotated)
      const profile = [device.id,open,rotated].join('/')
      const left = Math.round(m.left*m.px/m.width), right = m.px-Math.round(m.right*m.px/m.width)
      const top = Math.round(m.top*m.py/m.height), bottom = m.py-Math.round(m.bottom*m.py/m.height)
      for (const dark of [true,false]) {
        guest.configure(m,dark)
        const text = draw()
        assert.deepEqual(counts(text),['1','1','1'],profile)
        assert.deepEqual(motion(text),['—','—','—'],profile)
        assert.equal(labels.find(l=>l.text==='Touch Lab').color,dark ? 0xfff3f9fa : 0xff13262e,profile)
        assert.deepEqual(controls.map(c=>c.label),['Gesture pad','Tap or hold'],profile)
        const [pad,key] = controls
        for (const c of controls) {
          assert.ok(c.x>=left && c.y>=top && c.x+c.w<=right && c.y+c.h<=bottom,profile)
          assert.ok(!c.disabled && Math.min(c.w,c.h)>=Math.round(48*m.dpi/160),profile)
        }
        assert.ok(pad.y+pad.h<=key.y || pad.x+pad.w<=key.x,profile)
      }
      checked++
    }
  }
  assert.deepEqual(sample.dex,original)
  t.diagnostic('Verified '+checked+' Android display profiles in both themes')
})
