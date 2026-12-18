// Optional offline comparison using a local development app with its own
// demo chat protocol. Only aggregate timings and work counts are printed.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId, metrics } from '../runtime/devices.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { digest, unpackIPA } from '../runtime/ios/package.mjs'
import { Views } from '../runtime/ios/views.mjs'

const [file,count='3']=process.argv.slice(2)
if(!file||!Number.isSafeInteger(+count)||+count<1)throw new Error('Usage: node tests/collection-benchmark.mjs DEMO_IPA [PAIRS]')
const {app,binary,resources}=await unpackIPA(await readFile(file))
const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
const display=metrics(byId.get('iphone-18-pro'))
const measurements={shared:[],fresh:[]}
async function measure(mode) {
  class Guest extends Views {
    allocateTable(...args) {
      const result=super.allocateTable(...args)
      // Change just one decision. Keep the same clock, budget, alias checks,
      // array ownership and instruction translator on both sides.
      if(mode==='shared')this.freshCollections.delete(this.x(0))
      return result
    }
  }
  const guest=new Guest(uc,binary,{oil,app,resources,bundle:app.bundle,display,
    request:()=>assert.fail('The benchmark requires an offline app protocol')})
  const elements=()=>guest.tree.flatMap(p=>p.elements)
  const rows=type=>guest.tree.filter(p=>p.type===type)
  const composer=()=>rows('Composer').flatMap(p=>p.elements)
  function settle(expected) {
    for(let i=0;i<12&&rows('ReplyActionsRow').length<expected;i++) {
      const next=guest.waiters.filter(w=>w.reason==='dispatch'&&w.until-performance.now()<1000)
        .sort((a,b)=>a.until-b.until)[0]
      if(!next)break
      assert.ok(guest.resume(next))
      guest.advance()
    }
    for(const type of ['ReplyActionsRow','ActivityView','UserBubble'])assert.equal(rows(type).length,expected)
  }
  try {
    guest.launch(app.bundle)
    guest.advance()
    guest.activate(elements().find(e=>e.children?.some(c=>/^try demo$/i.test(c.text))).action)
    const owners=new Set(rows('SessionRow').map(p=>p.owner))
    guest.activate(elements().find(e=>e.action&&owners.has(e.action)).action)
    settle(1)
    const prompt='What should we test first?'
    guest.input(composer().find(e=>e.kind==='field').action,prompt)
    const send=composer().find(e=>e.accessibility==='Send message')
    const calls=guest.calls,ins=guest.instructions,start=performance.now()
    guest.activate(send.action)
    settle(2)
    const sample={ms:performance.now()-start,calls:guest.calls-calls,
      instructions:guest.instructions-ins,heapBytes:guest.stats().heapBytes}
    assert.ok(rows('UserBubble').at(-1).elements[0].text===prompt)
    assert.equal(await digest(binary),app.hashes.program)
    return sample
  } finally {guest.close()}
}
for(let round=0;round<=+count;round++) {
  for(const mode of round%2?['shared','fresh']:['fresh','shared']) {
    const sample=await measure(mode)
    if(round)measurements[mode].push(sample)
  }
}
function median(samples) {
  return Object.fromEntries(Object.keys(samples[0]).map(key=>{
    const values=samples.map(s=>s[key]).sort((a,b)=>a-b)
    const middle=(values[(values.length-1)>>1]+values[values.length>>1])/2
    return [key,Math.round(middle)]
  }))
}
console.log({pairs:+count,warmupPairs:1,shared:median(measurements.shared),fresh:median(measurements.fresh)})
