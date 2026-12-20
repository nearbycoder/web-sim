import assert from 'node:assert/strict'
import test from 'node:test'
import makePerformance from '../runtime/wasm/performance.mjs'

const intervalLimit=65535

function verify(p,id,values,elapsedUs=0,expectedDrop=Math.max(0,values.length-intervalLimit)) {
  assert.equal(p.sample_begin(id,0),true)
  let clock=0
  p.rendered_frame(id,0)
  for(const dt of values) p.rendered_frame(id,clock+=dt)
  elapsedUs=Math.max(clock,elapsedUs)
  p.sample_finish(id,elapsedUs)
  const result=key=>p.sample_value(id,key)
  const recent=values.slice(expectedDrop).sort((a,b)=>a-b)
  assert.equal(result('frames'),values.length+1)
  assert.equal(result('discardedIntervals'),expectedDrop)
  assert.equal(result('intervals'),recent.length)
  assert.equal(result('over25ms'),values.filter(n=>n>25000).length)
  assert.equal(result('deliveredFps'),elapsedUs?Math.round((values.length+1)*1e7/elapsedUs):0)
  for(const [name,rank] of [['medianFrameMs',50],['p95FrameMs',95]]) {
    const dt=recent[Math.floor((recent.length-1)*rank/100)]??0
    assert.equal(result(name),Math.round(dt/10),name+' for '+values.length+' frame intervals')
  }
  p.sample_end(id)
}

test('packed intervals preserve both ranks, 25 ms boundary counts, rounding and tail lanes',()=>{
  const p=makePerformance(),id=p.allocate(0)
  const boundaries=[0,4,5,6,9995,24999,25000,25001,655334,655344,655345,655346,655355,900000]
  for(const dt of boundaries) verify(p,id,[dt])
  for(let n=0;n<=3*boundaries.length;n++)
    verify(p,id,Array.from({length:n},(_,i)=>boundaries[i%boundaries.length]))
  for(const hz of [30,60,90,120,144,240,360,1000]) {
    const n=hz*30
    const frames=Array.from({length:n},(_,i)=>Math.round((i+1)*1e6/hz)-Math.round(i*1e6/hz))
    verify(p,id,frames,30000000)
  }
})

test('30-second sampling keeps overall rates and rolls percentiles to the most recent 65,535 intervals',()=>{
  const p=makePerformance(),id=p.allocate(0)
  for(const n of [intervalLimit-1,intervalLimit,intervalLimit+1,intervalLimit*2+137]) {
    const frames=Array.from({length:n},(_,i)=>i<intervalLimit?180:80)
    verify(p,id,frames,30000000)
  }
  const slow=Array.from({length:45},(_,i)=>655345+i*100)
  assert.ok(slow.reduce((a,b)=>a+b,0)<30000000)
  verify(p,id,slow,30000000)
  // A stale sample's long-interval table must never leak into the next run.
  verify(p,id,[900000,700000,0,0,0])
})

test('suspension beyond a 30-second window evicts an exact prefix without aliasing older stalls',()=>{
  const p=makePerformance(),id=p.allocate(0)
  const overrun=Array.from({length:53},(_,i)=>[655345+i*17000,1000+i,8100+i]).flat()
  verify(p,id,overrun,0,13)
  const rolled=[...Array.from({length:65532},()=>1000),...overrun]
  verify(p,id,rolled,0,65532+13)
})

test('all task records and concurrent measurement slots remain independently addressable',()=>{
  const p=makePerformance()
  for(let id=1;id<=65535;id++) assert.equal(p.allocate(0),id)
  assert.equal(p.allocate(0),0)
  p.quality_setup(65535,'native',false,0)
  p.quality_frame(65535,1,100,200,false)
  assert.equal(p.capture_state(65535,true,true,false,100,200,100,200),'wait')
  p.quality_frame(65535,2,100,200,false)
  assert.equal(p.capture_state(65535,true,true,false,100,200,100,200),'copy')
  for(let id=1;id<=48;id++) {
    assert.ok(p.sample_begin(id,0))
    p.rendered_frame(id,0)
    for(let i=1;i<=48;i++)p.rendered_frame(id,(700000+id*10)*i)
  }
  assert.equal(p.sample_begin(49,0),false)
  for(let id=1;id<=48;id++) {
    p.sample_finish(id,40000000)
    assert.equal(p.sample_value(id,'medianFrameMs'),70000+id)
    assert.equal(p.sample_value(id,'p95FrameMs'),70000+id)
    p.sample_end(id)
  }
  verify(p,49,[25,325000,25000])
})

test('disposing a sampled task defers slot reuse until its own timer finishes',()=>{
  const p=makePerformance(),first=p.allocate(0)
  assert.equal(p.sample_begin(0,0),false)
  assert.equal(p.sample_begin(first+1,0),false)
  assert.ok(p.sample_begin(first,0))
  assert.equal(p.sample_begin(first,0),false)
  p.rendered_frame(first,0)
  p.release(first)
  p.release(first)
  const second=p.allocate(0)
  assert.notEqual(second,first)
  assert.ok(p.sample_begin(second,0))
  p.sample_finish(first,100)
  assert.equal(p.sample_value(first,'frames'),1)
  p.sample_end(first)
  assert.equal(p.sample_value(second,'frames'),0)
  assert.equal(p.allocate(0),first)
  p.sample_end(second)
  p.release(second)
  p.release(second)
  assert.equal(p.allocate(0),second)
  assert.notEqual(p.allocate(0),second)
})

test('input waits for a subsequent draw and visible update and survives bulk coalescing',()=>{
  const p=makePerformance(),id=p.allocate(0)
  const input=key=>p.input_result(id,key)
  p.record_input(id,0)
  assert.ok(p.sample_begin(id,0))
  assert.equal(input('events'),0)
  // One event arrived after the most recent draw. An intervening browser
  // callback must not count it as having received an update yet.
  p.rendered_frame(id,100)
  p.record_input(id,200)
  p.animation_frame(id,300)
  assert.equal(input('groups'),0)
  p.rendered_frame(id,400)
  assert.equal(input('drawMean'),0)
  p.record_input(id,500)
  p.animation_frame(id,1000)
  assert.equal(input('groups'),1)
  assert.equal(input('unobservedEvents'),1)
  assert.equal(input('min'),800)
  assert.equal(input('drawMin'),200)
  p.rendered_frame(id,1100)
  p.animation_frame(id,2500)
  assert.equal(input('groups'),2)
  assert.equal(input('mean'),1400)
  assert.equal(input('drawMean'),400)
  for(let i=0;i<150000;i++)p.record_input(id,3000+i)
  p.rendered_frame(id,160000)
  p.record_input(id,162000)
  p.rendered_frame(id,169000)
  p.animation_frame(id,180000)
  assert.equal(input('events'),150003)
  assert.equal(input('groups'),3)
  assert.equal(input('coalescedEvents'),150000)
  assert.equal(input('max'),177000)
  // Multiple draws in one visible group use the first draw that
  // followed the oldest input, even if more input has since arrived.
  assert.equal(input('drawMax'),157000)
  assert.equal(input('drawMean'),Math.round((200+600+157000)/3))
  assert.equal(input('mean'),Math.round((800+2000+177000)/3))
  p.record_input(id,200000)
  p.rendered_frame(id,201000)
  p.record_input(id,202000)
  p.meter_visible(id,false,205000)
  p.record_input(id,206000)
  p.meter_visible(id,true,210000)
  p.rendered_frame(id,211000)
  p.animation_frame(id,212000)
  p.record_input(id,213000)
  p.sample_finish(id,300000)
  assert.equal(p.sample_value(id,'backgrounded'),1)
  assert.equal(input('events'),150006)
  assert.equal(input('groups'),3)
  assert.equal(input('unobservedEvents'),3)
  assert.equal(input('drawMean'),Math.round((200+600+157000)/3))
  p.sample_end(id)
  assert.ok(p.sample_begin(id,305000))
  for(const key of ['events','groups','mean','min','max','unobservedEvents','coalescedEvents','drawMin','drawMean','drawMax']) assert.equal(input(key),0)
})

test('all 48 active input records remain independent through the full sample capacity',()=>{
  const p=makePerformance()
  for(let i=1;i<=48;i++){
    const id=p.allocate(0)
    assert.ok(p.sample_begin(id,0))
    p.record_input(id,1000)
    p.rendered_frame(id,1002+i)
    p.animation_frame(id,2000+i)
  }
  for(let i=1;i<=48;i++){
    p.sample_report(i,4000,true)
    assert.equal(p.input_result(i,'max'),1000+i)
    assert.equal(p.input_result(i,'drawMax'),2+i)
    assert.equal(p.input_result(i,'groups'),1)
  }
})
