import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import createPerformance from '../runtime/wasm/performance.mjs'

// Simulated timestamps test the estimator and scheduling, not a claim
// about the refresh rate or presentation count on a physical monitor.
function panel() {
  const frames=new Map(), events=new Map()
  let id=0, now=0
  const document={
    hidden:false,
    addEventListener:(name,cb)=>events.set(name,cb),
    removeEventListener:(name,cb)=>{ if (events.get(name)===cb) events.delete(name) },
  }
  const built=buildSync({entryPoints:['web/performance.ts'],bundle:true,format:'iife',globalName:'perf',write:false})
  const {performanceRules:oil,measurePanel}=runInNewContext(built.outputFiles[0].text+';perf',{
    document,performance:{now:()=>now},TextEncoder,TextDecoder,
    requestAnimationFrame:cb=>{frames.set(++id,cb);return id},cancelAnimationFrame:key=>frames.delete(key),
  })
  const tick=ms=>{
    assert.equal(frames.size,1)
    const [key,callback]=frames.entries().next().value
    frames.delete(key)
    callback(now+=ms)
  }
  const visible=value=>{ document.hidden=!value; events.get('visibilitychange')?.() }
  return {oil,measurePanel,frames,events,tick,visible}
}

test('the browser has one short panel probe, cancels while hidden and resamples on resume',()=>{
  const {oil,measurePanel,frames,events,tick,visible}=panel()
  const cleanup=measurePanel()
  for (const hz of [60,72,90,120,144,165,240]) {
    visible(false)
    assert.equal(frames.size,0)
    visible(true)
    assert.equal(oil.panel_rate(),0)
    for (let i=0;i<25;i++) tick(1000/hz)
    assert.equal(oil.panel_rate(),hz*1000)
    assert.equal(frames.size,0)
  }
  visible(true)
  tick(1)
  visible(true)
  tick(1)
  cleanup()
  assert.equal(frames.size,0)
  assert.equal(events.size,0)
  visible(true)
  assert.equal(frames.size,0)
})

test('a blocked startup window cannot contaminate the panel or app quality counters',()=>{
  const oil=createPerformance()
  const meter=oil.allocate(0)
  oil.quality_setup(meter,'auto',false,0)
  oil.panel_reset()
  for (let i=0;i<=24;i++) {
    oil.quality_refresh(meter,Math.round(i*1e6/60))
    oil.panel_sample(Math.round(i*1e6/120)+(i>=2?1_100_000:0))
  }
  assert.equal(oil.quality_cadence(meter),60000)
  assert.equal(oil.panel_rate(),120000)
  assert.equal(oil.panel_sample(3_000_000),false)
  oil.release(meter)
  assert.equal(oil.panel_rate(),120000)
  oil.panel_reset()
  for (let i=0;i<25;i++) oil.panel_sample(1)
  assert.equal(oil.panel_rate(),0,'identical timestamps supply no cadence')
})

