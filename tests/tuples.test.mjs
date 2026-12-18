import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId, metrics } from '../runtime/devices.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { digest, unpackIPA } from '../runtime/ios/package.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
function fixture(t) {
  const binary=arm64Fixture(words=>words(0x200,0xd65f03c0))
  const guest=new Views(uc,binary,{oil,timeZone:'UTC',request:()=>assert.fail('No network')})
  t.after(()=>guest.close())
  function lookup(spelling) {
    // Reproduce a mangled typeref with five-byte, relative symbolic references.
    const start=guest.alloc(spelling.length*5+1)
    let p=start
    for(const token of spelling.match(/\[\w+\]|./g)) {
      if(token[0]!=='[')guest.put8(p++,token.charCodeAt(0))
      else {
        const ref=guest.alloc(16),name=token.slice(1,-1)
        guest.names.set(ref,'_$s4Test'+name.length+name+'VMn')
        guest.put8(p++,1)
        guest.put32(p,ref-p)
        p+=4
      }
    }
    return guest.lookup(start,p-start)
  }
  return {guest,lookup}
}

test('a labeled tuple stores distinct offsets after arrays and optional dates',t=>{
  const {guest,lookup}=fixture(t)
  const spelling='SS2id_SS4nameSay[Item]G5itemsSay[Line]G5lines[Date]Sg7seen_atSS5ownert'
  const meta=lookup(spelling)
  assert.equal(guest.ptr(meta),0x301)
  assert.equal(guest.ptr(meta+8),6)
  assert.equal(guest.string(guest.ptr(meta+16)),'id name items lines seen_at owner ')
  assert.deepEqual(Array.from({length:6},(_,i)=>guest.ptr(meta+32+16*i)),[0,16,32,40,48,56])
  assert.equal(guest.sizeOf(meta),72)
  const tuple=guest.alloc(guest.sizeOf(meta))
  guest.put(tuple,...guest.pair('record-id'))
  guest.put(tuple+guest.ptr(meta+112),...guest.pair(''))
  assert.equal(guest.strAt(tuple),'record-id')
  assert.equal(guest.strAt(tuple+56),'')
  assert.equal(lookup(spelling),meta)
})

test('Oil aligns scalar fields and array handles using their guest type metadata',t=>{
  const {guest,lookup}=fixture(t)
  const pair=lookup('SS4name_Say[Choice]G7choicest')
  assert.equal(guest.sizeOf(pair),24)
  assert.equal(guest.ptr(guest.ptr(pair-8)+72),24)
  const flags=lookup('Sb_SbSbt')
  assert.equal(guest.sizeOf(flags),3)
  assert.equal(guest.u32(guest.ptr(flags-8)+80)&255,0)
  assert.equal(guest.ptr(flags+16),0)
  const fields=lookup('Sb_SiSSSbt')
  assert.equal(guest.sizeOf(fields),33)
  assert.deepEqual([32,48,64,80].map(offset=>guest.ptr(fields+offset)),[0,8,16,32])
  const nested=lookup('SS_SaySDySSypGGt')
  assert.equal(guest.sizeOf(nested),24)
  assert.equal(guest.sizeOf(lookup('SS_SitSg')),24)
  assert.equal(guest.sizeOf(lookup('Si_SitSg')),17)
})

test('a repeated nominal tuple uses two independently aligned instances of one type',t=>{
  const {guest,lookup}=fixture(t)
  const meta=lookup('[Text]_AAt')
  assert.equal(guest.ptr(meta),0x301)
  assert.equal(guest.ptr(meta+8),2)
  assert.equal(guest.ptr(meta+24),guest.ptr(meta+40))
  assert.equal(guest.ptr(meta+48),32)
  assert.equal(guest.sizeOf(meta),64)
})

test('Calendar date comparisons use the copied calendar’s local day',t=>{
  const {guest}=fixture(t)
  const invoke=(symbol,registers)=>Number(guest.call(guest.symbol('_$s10Foundation8CalendarV'+symbol),registers)[0])
  const utc=guest.alloc(8),local=guest.alloc(8),zone=guest.alloc(8)
  const date=iso=>{
    const address=guest.alloc(8)
    guest.write(address,new Uint8Array(new Float64Array([Date.parse(iso)/1000-978307200]).buffer))
    return address
  }
  invoke('7currentACvgZ',{8:utc})
  guest.copy(local,utc,8)
  guest.put(zone,guest.object('NSTimeZone','America/Chicago'))
  invoke('8timeZoneAA04TimeD0Vvs',{0:zone,20:local})
  const a=date('2025-07-01T23:45:00Z'),b=date('2025-07-02T00:15:00Z')
  const sameDay=calendar=>invoke('6isDate_11inSameDayAsSbAA0D0V_AGtF',{0:a,1:b,20:calendar})
  assert.equal(sameDay(utc),0)
  assert.equal(sameDay(local),1)
  invoke('8timeZoneAA04TimeD0Vvg',{8:zone,20:utc})
  assert.equal(guest.property(guest.ptr(zone)),'UTC')
  assert.equal(invoke('13isDateInTodayySbAA0D0VF',{0:date('2000-01-01T12:00:00Z'),20:utc}),0)
})

const demo=process.env.WEB_SIM_TEST_DEMO_IPA
test('offline follow-up reaches the app protocol and keeps both user bubbles through a fold',
  {skip:!demo,timeout:90000},async t=>{
    const {app,binary,resources}=await unpackIPA(await readFile(demo))
    const prompt='What should we test first?'
    let network=0,submitted=false
    class Observed extends Views {
      protocolResponse(request,...args) {
        const local=super.protocolResponse(request,...args)
        if(local&&request.body&&new TextDecoder().decode(request.body).includes(prompt))submitted=true
        return local
      }
    }
    const guest=new Observed(uc,binary,{oil,resources,app,bundle:app.bundle,
      display:metrics(byId.get('iphone-18-pro')),
      request:()=>{network++;return {error:-1009}}})
    t.after(()=>guest.close())
    const rows=type=>guest.tree.filter(page=>page.type===type)
    const controls=()=>guest.tree.flatMap(page=>page.elements)
    const composer=()=>rows('Composer').flatMap(page=>page.elements)
    function tick() {
      const next=guest.waiters.filter(w=>w.reason==='dispatch'&&w.until-performance.now()<1000)
        .sort((a,b)=>a.until-b.until)[0]
      if(!next)return false
      assert.ok(guest.resume(next))
      guest.advance()
      return true
    }
    guest.launch(app.bundle)
    guest.advance()
    guest.activate(controls().find(e=>e.children?.some(c=>/^try demo$/i.test(c.text))).action)
    guest.activate(controls().find(e=>e.kind==='link').action)
    for(let i=0;i<4;i++)if(!tick())break
    const users=()=>rows('UserBubble').map(p=>p.elements[0]?.text)
    const [original]=users()
    assert.ok(original&&users().length===1&&rows('ReplyActionsRow').length===1)
    assert.equal(network,0)
    guest.input(composer().find(e=>e.kind==='field').action,prompt)
    guest.activate(composer().find(e=>e.accessibility==='Send message').action)
    for(let i=0;i<12&&rows('ReplyActionsRow').length<2;i++)if(!tick())break
    function verify() {
      assert.equal(network,0)
      assert.ok(submitted)
      assert.equal(users().length,2)
      assert.ok(users()[0]===original&&users()[1]===prompt)
      assert.equal(rows('ReplyActionsRow').length,2)
      assert.equal(rows('ActivityView').length,2)
    }
    verify()
    for(const open of [true,false]) {
      const display=metrics(byId.get('iphone-duo'),open)
      Object.assign(guest.options,{display,tablet:display.pad})
      guest.begin()
      guest.refresh()
      guest.advance()
      verify()
    }
    assert.equal(await digest(binary),app.hashes.program)
  })
