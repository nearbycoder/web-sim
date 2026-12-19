import assert from 'node:assert/strict'
import test from 'node:test'
import {workerIssue,workerPolicy} from '../web/ios-state.mjs'

function harness() {
  const events=[]
  const record=name=>()=>events.push(name)
  const worker=workerPolicy({
    shutdown(){worker.shutdown();events.push('shutdown')},
    start:record('options'),replaceEpoch:record('epoch'),advance:record('advance'),
    startupTime:record('elapsed'),armDelays:record('timers'),
    hasAlert:()=>false,hasControls:()=>true,
    publish:(stage,background)=>events.push(background?'background':stage),
  })
  const run=route=>{
    events.length=0
    for(let step=worker.begin_work(route);step;step=worker.finish_work())events.push(step)
    return events.slice()
  }
  return {worker,run,events}
}

test('initial, recovered and background frames publish after their own save barrier',()=>{
  const {worker,run}=harness()
  const boot=['shutdown','install','flush','initial','advance','elapsed','timers','flush','running']
  assert.deepEqual(run('start'),['shutdown','options','open',...boot])
  assert.deepEqual(run('restart'),['epoch',...boot])
  assert.deepEqual(run('clear'),['epoch','shutdown','clear',...boot])
  assert.deepEqual(run('recover'),['shutdown','install','advance','elapsed','timers','flush','running'])
  assert.deepEqual(run('background'),['timers','flush','background'])
  assert.deepEqual(run('frame'),['timers','flush','running'])
  assert.deepEqual(run('unknown'),[])
  assert.equal(worker.finish_work(),'')
})

test('shutdown invalidates a pending save and a pending install',()=>{
  const {worker,events}=harness()
  for (const [entry,operation] of [['frame','flush'],['restart','install']]){
    assert.equal(worker.begin_work(entry),operation)
    worker.shutdown()
    events.length=0
    assert.equal(worker.finish_work(),'')
    assert.deepEqual(events,[])
  }
})

test('worker scans long metadata past its display cap and retires every sample',()=>{
  const p=workerPolicy()
  const clean=()=>assert.equal(p.bytes.subarray(4096,4096+16424).some(Boolean),false)
  for(const [kind,text,retained] of [
    [2,'',1],[2,'🙂'.repeat(70000),121],[2,'x'.repeat(65536)+'?',0],
    [3,'0x',0],[3,'0x1',4],[3,'0x'+'f'.repeat(32768)+'!',0],
    [4,'valid.window',13],[4,'wŁ',0],[4,'',0],[4,'z'.repeat(81),0],
  ]){
    assert.equal(p.inspect(kind,text),retained)
    clean()
  }
  for(const offset of [16381,16383,16384,32767,65535]){
    const head='界'.repeat(offset-1)+' '
    assert.equal(workerIssue(new Error(head+'authorization details'),p).category,'response')
    assert.equal(workerIssue(new Error(head+'budget reached'),p).category,'limit')
    assert.equal(workerIssue(new Error(head+'custom://example.invalid/path'),p).category,'response')
    clean()
  }
  assert.equal(p.safe_window('another.window'),true)
  assert.equal(p.field_chunk(3,'0x1f',true),true)
  assert.equal(p.scan_issue('Cookie',false,6,0)&1,1)
})
