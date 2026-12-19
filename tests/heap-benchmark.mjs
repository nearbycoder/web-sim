// Run with node tests/heap-benchmark.mjs. Isolate guest allocation and
// tracing from app launch, drawing and network activity. Every round uses
// the same size sequence and validates its survivors after the timed part.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import {Arm64} from '../runtime/ios/cpu.mjs'
import {loadOil} from '../runtime/ios/oil.mjs'
import {arm64Fixture} from './arm64-fixture.mjs'

const image=arm64Fixture(words=>words(0x200,0xd65f03c0))
const oil=await loadOil(await readFile('public/ios.wasm'))
const guest=new Arm64(await MUnicorn(),image,{oil})
const rounds=10,perRound=100000
const median=times=>{
  const sorted=times.toSorted((a,b)=>a-b),mid=Math.floor(sorted.length/2)
  return Number(((sorted[mid]+sorted[sorted.length-1-mid])/2).toFixed(2))
}
const allocate=[],collect=[]
try {
  for(let i=0;i<rounds;i++) {
    const live=guest.roots=[]
    const start=performance.now()
    for(let n=0;n<perRound;n++) {
      const p=guest.alloc(n*17%251,n%6000===0?128:16)
      if(n%13===0)live.push(p)
    }
    const allocated=performance.now()
    const done=guest.collectHeap(true)
    const end=performance.now()
    assert.ok(done)
    for (const [index,p] of live.entries()) assert.equal(guest.allocations.get(p),index*13*17%251)
    allocate.push(allocated-start)
    collect.push(end-allocated)
  }
  const {collections,reclaimed}=guest.arena.stats
  console.log({rounds,perRound,allocateMedianMs:median(allocate),collectMedianMs:median(collect),
    heapBytes:guest.stats().heapBytes,collections,reclaimed})
} finally { guest.close() }
