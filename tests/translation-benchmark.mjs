// node tests/translation-benchmark.mjs path/to/arm64/program [iterations]
// Times include the Oil input copy and construction of the result Map.
// No application code is executed, modified or transmitted.
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { parseImage } from '../runtime/ios/image.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'

const [path,repeats='25']=process.argv.slice(2)
const samples=Number(repeats)
if(!path||!Number.isInteger(samples)||samples<1||samples>1000)
  throw new Error('Expected an ARM64 program path and 1 to 1000 samples')
const image=parseImage(await readFile(path))
const oil=await loadOil(await readFile('public/ios.wasm'))
const text=image.sections.get('__text')
if(!text)throw new Error('No __text section in the input')
const code=image.image.subarray(text.addr-image.base,text.addr-image.base+text.size)
const words=new Uint32Array(code.buffer,code.byteOffset,code.length>>>2)
function javascript() {
  const stops=new Map()
  let start=0,count=0
  for(let i=0;i<words.length;i++) {
    const word=words[i],op=word>>>24
    if((op&28)===20&&op!==0xd5){start=i+1;count=0;continue}
    if((word&0x3e800000)===0x3c800000)count++
    else if((op&254)===0xac)count+=2
    if(count>=48) {
      stops.set(text.addr+start*4,text.addr+(i+1)*4)
      start=i+1
      count=0
    }
  }
  return stops
}
const wasm=()=>oil.translationStops(code,text.addr)
const reference=javascript()
assert.deepEqual(wasm(),reference)

// Decode each signed PC-relative immediate independently of the Wasm
// candidate bitmap. Compare exact keys and exclusive stops, not just counts.
function javascriptBranches() {
  const pages=new Map(),result=new Map()
  if(!reference.size)return result
  for(const [start,end] of reference) {
    for(let p=(start-text.addr)>>>8;p<=((end-text.addr-1)>>>8);p++){
      if(!pages.has(p))pages.set(p,[])
      pages.get(p).push({start,end})
    }
  }
  for(let i=0;i<words.length;i++) {
    const op=words[i],top=op>>>24
    let delta
    if((top&0x7c)===0x14)delta=op<<6>>6
    else if((top&0x7e)===0x36)delta=op<<13>>18
    else if(top===0x54||(top&0x7e)===0x34)delta=op<<8>>13
    else continue
    const target=i+delta,pc=text.addr+target*4
    const interval=pages.get(target>>>6)?.find(range=>pc>=range.start&&pc<range.end)
    if(interval)result.set(text.addr+(i+1)*4,interval.end)
  }
  return result
}
const wasmBranches=()=>oil.translationBranches(code,text.addr,reference)
const branches=javascriptBranches()
assert.deepEqual(wasmBranches(),branches)
const times={javascript:[],wasm:[],javascriptBranches:[],wasmBranches:[]}
for(let i=-3;i<samples;i++) {
  const scans=[javascript,wasm,javascriptBranches,wasmBranches]
  for(const scan of i%2?scans:scans.reverse()) {
    const start=performance.now()
    const map=scan()
    const elapsed=performance.now()-start
    if(i>=0)times[scan.name].push(elapsed)
    assert.deepEqual(map,scan===javascript||scan===wasm?reference:branches)
  }
}
const ms={}
for(const [name,values] of Object.entries(times)) {
  values.sort((a,b)=>a-b)
  const percentile=p=>+values[Math.ceil(values.length*p)-1].toFixed(3)
  ms[name]={median:percentile(.5),p95:percentile(.95)}
}
console.log(JSON.stringify({instructions:words.length,stops:reference.size,branches:branches.size,samples,ms}))
