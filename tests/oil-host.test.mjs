import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFileSync} from 'node:fs'
import makeLibrary from '../runtime/wasm/library.mjs'
import makeDevice from '../runtime/wasm/device.mjs'
import makeSystem from '../runtime/wasm/system.mjs'
import makeAgent from '../runtime/wasm/agent.mjs'
import makeUI from '../runtime/wasm/iosui.mjs'
import makeView from '../runtime/wasm/uiview.mjs'

test('Blood Wasm host keeps workspace views aliased, independent state and checked imports',()=>{
  const view=makeView(new Proxy({},{get:()=>()=>0}))
  const library=makeLibrary()
  assert.equal(library.blood,true)
  assert.equal(library.cells,undefined)
  assert.equal(library.bytes,undefined)
  for(const kernel of [makeUI(),view,makeAgent(),makeDevice()]) {
    assert.equal(kernel.blood,true)
    assert.ok(kernel.cells instanceof BigUint64Array)
    assert.ok(kernel.bytes instanceof Uint8Array)
    assert.equal(kernel.cells.buffer,kernel.raw.memory.buffer)
    assert.equal(kernel.bytes.buffer,kernel.raw.memory.buffer)
    assert.equal(kernel.bytes.byteOffset,kernel.cells.byteOffset)
    assert.equal(kernel.bytes.byteLength,kernel.cells.length*8)
    assert.ok(kernel.cells.byteOffset+kernel.bytes.byteLength<=kernel.raw.memory.buffer.byteLength)
    kernel.cells[2]=0x102n
    assert.deepEqual([...kernel.bytes.subarray(16,18)],[2,1])
  }
  assert.equal(makeDevice().cells[2],0n)
  const system=makeSystem()
  assert.equal(system.blood,true)
  assert.equal(system.cells.length,131*8192)
  system.cells[1065983]=5n
  assert.equal(makeSystem().cells[1065983],0n)
  assert.throws(()=>makeView(),/Missing Blood host service/)
})

test('checked-in Blood Wasm bindings enforce scratch bounds and pure Wasm host contracts',()=>{
  const device=makeDevice()
  for(const name of ['α'.repeat(32768),new Uint8Array(65536)])assert.equal(device.platform_allowed(3,name),false)
  assert.throws(()=>device.platform_allowed(1,'🍉'.repeat(16385)),/Blood input scratch exceeded 65536 bytes/)
  assert.throws(()=>device.platform_allowed(2,undefined),/string or byte view/)
  assert.equal(device.platform_allowed(1,'ios'),true)
  assert.equal(device.catalog_tabs(1),'All|iPhone|iPad')
  assert.equal(device.catalog_tabs(2),'All|Phones|Foldables|Tablets')
  const source=readFileSync('runtime/wasm/device.mjs','utf8')
  assert.match(source,/import \{ bloodModule \} from '\.\.\/blood-host\.mjs'/)
  const binary=Buffer.from(source.match(/bloodModule\('([^']+)'/)[1],'base64')
  const module=new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.customSections(module,'oil.abi').length,0)
  assert.deepEqual(WebAssembly.Module.imports(module),[])
  const abi=JSON.parse(readFileSync('blood/device/abi.json','utf8'))
  const exports=new Set(WebAssembly.Module.exports(module).map(item=>item.name))
  for(const exp of abi.exports)assert.ok(exports.has(exp.wasm??exp.name),`missing ${exp.name}`)
})
