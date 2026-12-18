// Run the local app's own demo protocol on both sides. No credentials,
// mock transcript, request transport, or external account is involved.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId, metrics } from '../runtime/devices.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { digest, unpackIPA } from '../runtime/ios/package.mjs'
import { Views } from '../runtime/ios/views.mjs'

const [file,count='3']=process.argv.slice(2)
if(!file||!Number.isSafeInteger(+count)||+count<1)
  throw new Error('Usage: node tests/render-benchmark.mjs DEMO_IPA [PAIRS]')
const {app,binary,resources}=await unpackIPA(await readFile(file))
const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
const display=metrics(byId.get('iphone-duo'),true)

class Measured extends Views {
  renders=0
  rows=0
  render(...args) {
    this.renders++
    return super.render(...args)
  }
  info(kind,data) {
    if(kind==='view.body'&&data.type==='SessionRow')this.rows++
    return super.info(kind,data)
  }
}
// Keep the same CPU, heap, budgets, registrar reads and app binary. Use
// the previous root invalidation, scalar writes and one-pass child mount.
class Baseline extends Measured {
  invalidateObservation() {this.invalidateView()}
  sameScalarState() {return false}
  renderBody(view,page) {
    const output=this.resultBuffer()
    this.call(view.body,{0:view.meta,8:output,20:view.value,21:0})
    if(!page.elements.length)this.renderSplit(view,output,page)
    this.deliverChanges(view)
    return output
  }
}

async function run(Guest) {
  const guest=new Guest(uc,binary,{oil,app,resources,display,bundle:app.bundle,
    request:()=>assert.fail('The benchmark requires an offline guest protocol')})
  const page=type=>guest.tree.find(p=>p.type===type)
  const stamp=()=>({ms:performance.now(),calls:guest.calls,instructions:guest.instructions,
    renders:guest.renders,rows:guest.rows})
  const delta=(start,end)=>Object.fromEntries(Object.keys(start).map(key=>[key,end[key]-start[key]]))
  try {
    const initial=stamp()
    guest.launch(app.bundle)
    guest.advance()
    guest.activate(guest.tree.flatMap(p=>p.elements).find(e=>e.children?.some(c=>/^try demo$/i.test(c.text))).action)
    guest.activate(page('SessionRow').owner)
    for(let i=0;i<12&&!page('ReplyActionsRow');i++) {
      const next=guest.waiters.filter(w=>w.reason==='dispatch'&&w.until-performance.now()<1000)
        .sort((a,b)=>a.until-b.until)[0]
      if(!next)break
      assert.ok(guest.resume(next))
      guest.advance()
    }
    assert.ok(page('ReplyActionsRow')&&page('MarkdownBlockView')&&page('ActivityView'))
    const original=page('UserBubble').elements[0].text
    const button=page('ChatScreen').elements.find(e=>e.children?.some(c=>c.system==='sidebar.trailing'))
    const firstReply=stamp()
    guest.activate(button.action)
    const details=stamp()
    assert.equal(page('ChatScreen').columnWidth,597)
    assert.equal(page('SessionDetailsView').columnWidth,270)
    assert.ok(page('DetailsOverview').elements.length&&page('DetailsTabBar').elements.length)
    assert.ok(!page('SessionsView')&&page('ReplyActionsRow')&&page('MarkdownBlockView'))
    assert.ok(page('UserBubble').elements[0].text===original)
    assert.equal(await digest(binary),app.hashes.program)
    return {throughReply:delta(initial,firstReply),details:delta(firstReply,details)}
  } finally {guest.close()}
}

const samples={baseline:[],optimized:[]}
for(let pair=0;pair<=+count;pair++) {
  for(const mode of pair%2?['baseline','optimized']:['optimized','baseline']) {
    const sample=await run(mode==='baseline'?Baseline:Measured)
    if(pair)samples[mode].push(sample)
  }
}
function median(mode,phase) {
  const samplesForPhase=samples[mode].map(s=>s[phase])
  return Object.fromEntries(Object.keys(samplesForPhase[0]).map(key=>{
    const numbers=samplesForPhase.map(s=>s[key]).sort((a,b)=>a-b)
    return [key,Math.round((numbers[(numbers.length-1)>>1]+numbers[numbers.length>>1])/2)]
  }))
}
for(const phase of ['throughReply','details']) {
  const baseline=median('baseline',phase),optimized=median('optimized',phase)
  console.log({pairs:+count,warmupPairs:1,phase,baseline,optimized})
  assert.ok(optimized.calls<baseline.calls)
  if(phase==='details')assert.equal(optimized.rows,0)
}
