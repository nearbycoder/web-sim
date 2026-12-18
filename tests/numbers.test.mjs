import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
function fixture(t) {
  const binary=arm64Fixture(words=>words(0x200,0xd65f03c0))
  const guest=new Views(uc,binary,{oil})
  t.after(()=>guest.close())
  return guest
}

test('Swift C-locale Double parsing returns the first unconsumed guest byte',t=>{
  const guest=fixture(t),dest=guest.alloc(8)
  function parse(text) {
    const source=guest.cstring(text)
    const [end]=guest.call(guest.symbol('__swift_stdlib_strtod_clocale'),[source,dest])
    if(!end)return null
    return [guest.view(dest,8).getFloat64(0,true),Number(end)-source]
  }
  assert.deepEqual(parse('-1.25e2x'),[-125,7])
  assert.deepEqual(parse('  +.5'),[.5,5])
  assert.deepEqual(parse('-0'),[-0,2])
  assert.deepEqual(parse('-Infinity'),[-Infinity,9])
  assert.deepEqual(parse('1e'),[1,1])
  assert.equal(parse('bad'),null)
})

test('String(format:) reads typed CVarArg values with bounds and no host varargs',t=>{
  const guest=fixture(t),args=guest.alloc(32+4*40)
  guest.put(args,0,3,4,9)
  guest.write(args+32,new Uint8Array(new Float64Array([1.25]).buffer))
  guest.put(args+56,guest.frameworkType('Sd'))
  guest.put(args+72,7)
  guest.put(args+96,guest.frameworkType('Si'))
  guest.write(args+112,new Uint8Array(new Float32Array([-0]).buffer))
  guest.put(args+136,guest.frameworkType('Sf'))
  guest.put(args+152,...guest.pair('guest'))
  guest.put(args+176,guest.frameworkType('SS'))
  function format(text) {
    const fn=guest.symbol('_$sSS10FoundationE6format_S2Sh_s7CVarArg_pdtcfC')
    return guest.swiftString(...guest.call(fn,[...guest.pair(text),args]))
  }
  assert.equal(format('%.2f %% %02d %.1f %@'),'1.25 % 07 -0.0 guest')
  assert.equal(format('%2$04X %1$+.2e'),'0007 +1.25e+00')
  assert.throws(()=>format('%5$d'),/Invalid format argument/)
  assert.throws(()=>format('%4097f'),/Invalid format argument/)
  assert.throws(()=>format('%.101f'),/Invalid format argument/)
  assert.throws(()=>format('%n'),/Unsupported format conversion/)
})
