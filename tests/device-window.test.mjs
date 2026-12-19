import assert from 'node:assert/strict'
import test from 'node:test'
import makeDevice from '../runtime/wasm/device.mjs'
import { devices, metrics } from '../runtime/devices.mjs'

test('Oil centers and fits the enclosure of every supported display and orientation',()=>{
  const w=makeDevice()
  for(const d of devices)for(const panel of d.inner?[true,false]:[false])for(const turn of [false,true]) {
    const m=metrics(d,panel,turn)
    for(const [vw,vh] of [[320,571],[480,280],[780,501],[1280,720],[8192,4096],[4,1]])for(const bezel of [true,false]) {
      w.boot_window(!!d.inner,panel,181,turn,false)
      w.frame_enabled(bezel)
      w.place_window(vw,vh,m.width,m.height,m.radius,vw<=780,m.pad,d.os==='ios',d.shell==='home')
      const border=bezel?(m.pad?25:d.os==='ios'?13:12):0
      const button=bezel && d.shell==='home' ? m.pad?86:73 : border
      const x=m.landscape?button:border,y=m.landscape?border:button
      const width=m.width+2*x,height=m.height+2*y,gap=vw<=780?12:24
      const ppm=Math.max(100000,Math.min(1800000,Math.floor(1e6*Math.min((vw-2*gap)/width,(vh-2*gap)/height))))
      assert.deepEqual([w.inset_x(),w.inset_y(),w.border(),w.radius()],[x,y,border,bezel?m.radius:0],d.id)
      assert.deepEqual([w.case_width(),w.case_height(),w.window_scale()],[width,height,ppm],d.id)
      assert.equal(w.origin_x(),Math.max(gap*1e6,Math.floor((vw*1e6-width*ppm)/2)),d.id)
      assert.equal(w.origin_y(),Math.max(gap*1e6,Math.floor((vh*1e6-height*ppm)/2)),d.id)
    }
  }
})

test('a reload inside hinge hysteresis preserves the display for both directions',()=>{
  const w=makeDevice()
  for(const wasOpen of [false,true])for(let angle=0;angle<=180;angle++) {
    w.boot_window(true,wasOpen,181,false,false)
    const desired=wasOpen?angle>20:angle>=30
    assert.equal(w.hinge(angle,false,false,true),desired!==wasOpen)
    assert.equal(w.unfolded(),desired)
    assert.equal(w.angle(),angle)
    assert.equal(w.panel_parameter(),desired?'open':angle?'closed':'')
    const reload=makeDevice()
    const param=w.partial_hinge()?String(w.angle()):''
    reload.boot_window(true,w.panel_parameter()==='open',reload.parse_hinge(param),false,false)
    assert.equal(reload.angle(),angle)
    assert.equal(reload.unfolded(),desired)
  }
  for(const bad of ['','-1','0.5','1°','1801','181','999','1e2','NaN',' 9','٠٣'])assert.equal(w.parse_hinge(bad),181,bad)
  w.boot_window(false,true,165,false,false)
  assert.deepEqual([w.angle(),w.unfolded()],[0,false])
})

test('independent tabs own their frames, audio, zoom, orientations and reference selection',()=>{
  const a=makeDevice(), b=makeDevice()
  for (const w of [a,b]) w.boot_window(true,false,181,false,true)
  a.step_zoom(1)
  assert.equal(a.window_scale(),1100000)
  a.toggle_sound()
  a.guides_enabled(true)
  a.frame_enabled(false)
  a.step_rotate()
  assert.equal(a.manual_zoom(),false)
  assert.deepEqual([a.rotated(),a.muted(),a.show_guides(),a.show_frame()],[true,false,true,false])
  assert.deepEqual([b.rotated(),b.muted(),b.show_guides(),b.show_frame()],[false,true,false,true])
  for(let i=0;i<45;i++)a.step_zoom(-1)
  assert.equal(a.can_zoom_out(),false)
  assert.equal(a.window_scale(),150000)
  for(let i=0;i<45;i++)a.step_zoom(1)
  assert.equal(a.can_zoom_in(),false)
  assert.equal(a.window_scale(),3000000)
  a.step_zoom(0)
  assert.equal(a.window_scale(),1000000)
  a.switch_window(true,'open',true,false,false,true,true,false,true,'')
  assert.deepEqual([a.reference(),a.unfolded(),a.rotated()],[false,true,false])
  assert.deepEqual([b.reference(),b.unfolded(),b.rotated()],[true,false,false])
  assert.equal(a.hinge(19,true,false,true),true)
  assert.equal(a.rotated(),true)
  a.focus_window(false,true,false)
  assert.equal(a.rotated(),false)
  a.focus_window(true,true,false)
  assert.equal(a.rotated(),true)
})

test('fractional CSS coordinates stay inside the last physical pixel',()=>{
  const w=makeDevice()
  assert.equal(w.project(1,0,1440),0)
  assert.equal(w.project(0,32768,1440),0)
  assert.equal(w.project(32768,32768,1440),1439)
  assert.equal(w.project(100000,32768,1440),1439)
  for(let i=0;i<10000;i++)assert.equal(w.project(i,30671,1848),Math.floor(i*1848/30671))
})

test('library refresh preserves row focus through resize and only replaces changed sections',()=>{
  const w=makeDevice()
  const navigate=(app,model,mask,count=4,revision=false)=>w.navigation_plan(count,app,model,mask,revision)
  assert.equal(navigate(0,0,0,0),'rebuild')
  assert.equal(navigate(0,0,0,0),'')
  assert.equal(navigate(1,0,1),'rebuild')
  assert.equal(navigate(1,0,1),'')
  assert.equal(navigate(2,0,1),'app')
  assert.equal(navigate(2,3,1),'pins')
  assert.equal(navigate(3,4,2),'both')
  assert.equal(navigate(0,4,0),'both')
  assert.equal(navigate(0,4,0,4,true),'rebuild')
  assert.equal(navigate(0,4,0,3),'rebuild')
  assert.deepEqual([0,1,2,3].map(w.menu_restricted),[false,true,true,false])
  assert.deepEqual([0,1,2,4].map(n=>w.recent_offset(n,false)),[0,0,1,3])
  assert.deepEqual([0,1,2,4].map(n=>w.recent_offset(n,true)),[0,0,1,1])
  assert.equal(w.restart_action(false,'failed'),'home')
  assert.equal(w.restart_action(true,'live'),'restart')
  assert.equal(w.restart_action(true,'failed'),'open')
  assert.equal(w.view_state(false,'failed'),'live')
  assert.equal(w.view_state(true,'failed'),'failed')
})

test('a shortcut, held Escape or browser focus never sends an unmatched release to the guest',()=>{
  const w=makeDevice()
  function key(code,{down=true,repeat=false,swift=false,button=false,details=false,drawer=false,blocked=false}={}) {
    return w.keyboard_action(code.replace(/^(Key|Digit)/,'').toLowerCase(),code,down,repeat,swift,button,details,drawer,blocked)
  }
  assert.equal(key('Escape',{details:true,drawer:true}),'@details')
  assert.equal(key('Escape',{repeat:true,drawer:true}),'')
  assert.equal(key('Escape',{down:false}),'')
  assert.equal(key('Escape',{drawer:true}),'@drawer')
  assert.equal(key('Escape',{down:false,blocked:true}),'')
  assert.equal(key('Escape'),'@app')
  assert.equal(key('Escape',{down:false}),'@app')
  assert.equal(key('KeyU'),'fold')
  assert.equal(key('KeyU',{repeat:true}),'')
  assert.equal(key('KeyU',{down:false}),'')
  assert.equal(key('KeyH',{blocked:true}),'')
  assert.equal(key('Digit0',{swift:true}),'@app')
  assert.equal(key('Digit0'),'zoom')
  assert.equal(key('Tab'),'')
  for(const down of [false,true]) {
    assert.equal(key('Enter',{down,button:true}),'')
    assert.equal(key('Space',{down,button:true}),'')
    assert.equal(key('Space',{down}),'@navigate')
    assert.equal(key('ArrowLeft',{down}),'@navigate')
  }
})

