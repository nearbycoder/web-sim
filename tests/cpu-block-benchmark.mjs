// node tests/cpu-block-benchmark.mjs [comparison-root] [iterations] [samples]
// Warm both engines, alternate their order, and time only the guest call.
// An optional comparison checkout needs runtime/ios and public/ios.wasm.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { arm64Fixture } from './arm64-fixture.mjs'

const [comparison, iterations='1000000', repeats='11'] = process.argv.slice(2)
const count=Number(iterations), samples=Number(repeats), warmups=3
if(!Number.isSafeInteger(count)||count<1||count>10000000||!Number.isSafeInteger(samples)||samples<1||samples>1000)
  throw new Error('Expected 1 to 10000000 iterations and 1 to 1000 samples')

const uc=await MUnicorn()
const roots=comparison?[comparison,'.']:['.']
const engines=[]
const binary=arm64Fixture(words=>{
  // subs x0,x0,#1 / b.ne loop / ret. Exactly one two-word block per
  // iteration. Keep a real, untaken branch into a SIMD split in the index
  // so the lookup path is live on both implementations.
  words(0x200,0xf1000400,0x54ffffe1,0xd65f03c0)
  words(0x300,0x14000001,...Array(48).fill(0x3dc00000),0xd65f03c0)
})
const original=binary.slice()
try {
  for(const root of roots) {
    const load=path=>import(pathToFileURL(resolve(root,'runtime/ios',path)))
    const {Arm64}=await load('cpu.mjs'), {loadOil}=await load('oil.mjs')
    const oil=await loadOil(await readFile(resolve(root,'public/ios.wasm')))
    const guest=new Arm64(uc,binary,{oil,budget:2*count+1})
    engines.push({root,guest,times:[]})
    assert.equal(guest.translationStops.size,1)
  }
  for(let i=-warmups;i<samples;i++) {
    for(const {guest,times} of i%2?engines:engines.toReversed()) {
      guest.begin()
      const blocks=guest.blocks, instructions=guest.instructions
      const start=performance.now()
      const [result]=guest.call(guest.image.entry,[count])
      const elapsed=performance.now()-start
      assert.equal(result,0n)
      assert.equal(guest.blocks-blocks,count+1)
      assert.equal(guest.instructions-instructions,2*count+1)
      assert.equal(guest.calls,0)
      if(i>=0)times.push(elapsed)
    }
  }
  assert.deepEqual(binary,original)
  const ms=engines.map(({root,times})=>{
    times.sort((a,b)=>a-b)
    const median=(times[(samples-1)>>1]+times[samples>>1])/2
    return {root,median:+median.toFixed(3),p95:+times[Math.ceil(samples*.95)-1].toFixed(3)}
  })
  console.log(JSON.stringify({blocks:count+1,instructions:2*count+1,samples,warmups,ms},null,2))
} finally {
  for(const {guest} of engines)guest.close()
}
