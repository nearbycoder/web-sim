import assert from 'node:assert/strict'
import {test} from 'node:test'
import {spawnSync} from 'node:child_process'
import {existsSync,readFileSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {oilModule} from '../runtime/oil-host.mjs'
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

const compiler='.work/sim-oil-wasm'
const optional={skip:!existsSync(compiler)&&'Run npm run build:oil to exercise the compiler'}
function compile(input) {
  return spawnSync(compiler,['--runtime','--cell-pages=1','--locations'],{input})
}
test('Oil imports preserve argument order, signed values, nested Unicode spans and raw 64-bit results',optional,()=>{
  const result=compile([
    'export fn widen(x:u32) -> u64 { x }',
    'export fn signed_value(x:i64) -> i64 { x }',
    'export fn echo(b:bytes) -> bytes { b }',
    'extern fn host_call(b:bytes,x:i64,n:u64,yes:bool) -> i64 needs { native };',
    'export fn nested(x:i64,b:bytes) -> i64 needs { native } { host_call(b,x,77,true) }',
    'extern fn verify(b:bytes) -> bool needs { native };',
    'export fn invoke_nested(x:i64,b:bytes) -> bool needs { native } { nested(x,b)==x && verify(b) }',
    'export fn save(at:u64,n:u64) -> u64 needs { native } { put_cell(at,n) }',
  ].join('\n'))
  assert.equal(result.status,0,result.stderr.toString())
  const make=oilModule(result.stdout.toString('base64'))
  const guest=make({
    host_call:(value,x,n,yes)=>{
      assert.equal(value,'callback ☕')
      assert.deepEqual([x,n,yes],[-31,77,true])
      assert.equal(guest.echo('🍉 ∎'),'🍉 ∎')
      assert.throws(()=>guest.echo('x'.repeat(65536)),/64 KiB/)
      return x
    },
    verify:s=>s==='callback ☕',
  })
  assert.equal(guest.widen(0xffffffff),4294967295)
  assert.equal(guest.signed_value(-19),-19)
  assert.equal(guest.raw.signed_value(-(1n<<63n)),-(1n<<63n))
  assert.equal(guest.invoke_nested(-31,'callback ☕'),true)
  guest.raw.save(8191n,0xffffffffffffffffn)
  assert.equal(guest.cells[8191],0xffffffffffffffffn)
  assert.throws(()=>guest.save(8192,3),WebAssembly.RuntimeError)
  assert.equal(guest.cells[0],0n)
  assert.equal(guest.echo('ok'),'ok')
})

test('compact workspace refuses unbounded access, byte primitives and invalid host declarations',optional,()=>{
  for(const source of [
    'export fn peek() -> u64 needs { native } { cell(8192) }',
    'export fn peek(p:u64) -> u64 needs { native } { packed_get(p) }',
    'extern fn label() -> bytes needs { native }; export fn sample() -> bool { false }',
    'extern fn label(a:u64) -> u64; export fn sample() -> bool { true }',
  ]) {
    const result=compile(source)
    assert.notEqual(result.status,0)
    assert.equal(result.stdout.length,0)
    assert.match(result.stderr.toString(),/unproved workspace index|compact workspace requires cells|extern requires/)
  }
})

test('bounded byte workspaces check the entire copy, adjacent scans and word accesses before narrowing',optional,()=>{
  const compilerRun=source=>spawnSync(compiler,['--runtime','--workspace-pages=1','--locations'],{input:source})
  const code=[
    'export fn copy(d:u64,s:u64,n:u64) -> u64 needs { native } { packed_copy(d,s,n) }',
    'export fn locate(p:u64,n:u64,key:u64) -> u64 needs { native } { packed_find_pair(p,n,key) }',
    'export fn read(p:u64) -> u64 needs { native } { packed_word(p) }',
    'export fn store(p:u64,n:u64) -> u64 needs { native } { packed_put_word(p,n) }',
    'export fn peek(p:u64) -> u64 needs { native } { packed_get(p) }',
  ]
  const result=compilerRun(code.join('\n'))
  assert.equal(result.status,0,result.stderr.toString())
  const w=oilModule(result.stdout.toString('base64'))()
  const bytes=w.bytes
  assert.equal(bytes.length,65536)
  const ref=Uint8Array.from(bytes,(_,i)=>(i*3+17)&255)
  bytes.set(ref)
  for (const [d,s,n] of [[0,0,65536],[1,0,65535],[0,1,65535],[100,37,59000],[65536,0,0],[0,65536,0]]) {
    assert.equal(w.copy(d,s,n),n)
    ref.copyWithin(d,s,s+n)
    assert.deepEqual(bytes,ref)
  }
  const limit=1n<<32n
  for(const args of [[65536,0,1],[0,65536,1],[65533,0,4],[0,65533,4],[0,0,65537],[0,0,limit],[0,limit,0],[limit,0,0]]) {
    assert.throws(()=>w.copy(...args),WebAssembly.RuntimeError)
    assert.deepEqual(bytes,ref)
  }
  w.raw.store(65528n,0x4321000000000000n)
  assert.equal(w.raw.read(65528n),0x4321000000000000n)
  assert.equal(w.peek(65535),0x43)
  assert.equal(w.locate(65534,1,0x4321),65534)
  assert.equal(w.locate(65536,0,0),65536)
  for(const call of [()=>w.peek(65536),()=>w.read(65529),()=>w.store(65529,1),()=>w.read(limit),
    ()=>w.locate(65535,1,1),()=>w.locate(65534,2,1),()=>w.locate(0,limit,1)])assert.throws(call,WebAssembly.RuntimeError)
  for(const expr of ['packed_get(65536)','packed_word(65529)','packed_copy(0,65535,2)','packed_find_pair(65535,1,0)']) {
    const bad=compilerRun('export fn test() -> u64 needs { native } { '+expr+' }')
    assert.notEqual(bad.status,0,expr)
    assert.match(bad.stderr.toString(),/unproved (workspace index|packed span)/)
  }
})

test('packed Oil source preserves high-offset names, bytes, separators and file locations',optional,t=>{
  const dir=mkdtempSync(join(tmpdir(),'sim-oil-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const files=['first','second','third'].map(name=>join(dir,name+'.oil'))
  const code=[
    'fn combine(n:u64) -> u64 { wrap_add(n,2) }\n//',
    'extern fn imported(b:bytes) -> u64 needs { native };',
    'export fn high_offset() -> u64 needs { native } { combine(imported("byte🌏")) }'
  ]
  // Each pair of files consumes a synthetic newline in the packed input.
  code[0]=code[0].padEnd(1048576-Buffer.byteLength(code.slice(1).join('\n'))-1,'x')
  files.forEach((file,i)=>writeFileSync(file,code[i]))
  const build=()=>spawnSync(compiler,['--runtime','--locations',...files])
  const exact=build()
  assert.equal(exact.status,0,exact.stderr.toString())
  const run=oilModule(exact.stdout.toString('base64'))({imported:b=>b==='byte🌏'?40:0})
  assert.equal(run.high_offset(),42)
  const compact=compile(code.join('\n').replace(/\/\/x+/,''))
  assert.deepEqual(exact.stdout,compact.stdout,compact.stderr.toString())
  writeFileSync(files[2],code[2]+' ')
  assert.match(build().stderr.toString(),/input 3:1:\d+: source too large 1048576/)
  writeFileSync(files[2],'\n\n?')
  assert.match(build().stderr.toString(),/input 3:3:1:/)
  writeFileSync(files[2],'\n\n\0')
  assert.match(build().stderr.toString(),/input 3:3:1: zero byte in source/)
})

test('Oil source, literal and token tables enforce independent bounds',optional,()=>{
  for(const [input,diagnostic] of [
    ['//'.padEnd(1048577,'x'),/source too large 1048576/],
    ['+'.repeat(262144),/input 1:1:1: fn 0/],
    ['+'.repeat(262145),/too many source tokens 262144/],
    ['+'.repeat(262144)+'""',/too many source tokens 262144/],
    ['"'+'b'.repeat(65537)+'"',/literal pool too large/]
  ]) {
    const r=compile(input)
    assert.equal(r.status,2)
    assert.equal(r.stdout.length,0)
    assert.match(r.stderr.toString(),diagnostic)
  }
  const legacy=spawnSync(compiler,['--locations'],{input:'//'.padEnd(65537,'x')})
  assert.match(legacy.stderr.toString(),/source too large 65536/)
})

test('Oil literal interning accepts an exact page and repeated references in multiple files',optional,t=>{
  const dir=mkdtempSync(join(tmpdir(),'sim-oil-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const inputs=['first','second'].map(name=>join(dir,name+'.oil'))
  const data='ℤ'.repeat(21845)+'!'
  const code=(id,value)=>'export fn '+id+'() -> bytes { "'+value+'" }'
  writeFileSync(inputs[0],code('a',data))
  writeFileSync(inputs[1],code('b',data)+'\n'+code('e',''))
  const build=()=>spawnSync(compiler,['--runtime','--intern-literals','--locations','--cell-pages=1',...inputs])
  const result=build()
  assert.equal(result.status,0,result.stderr.toString())
  const run=oilModule(result.stdout.toString('base64'))()
  assert.equal(run.a(),data)
  assert.equal(run.b(),data)
  assert.equal(run.e(),'')
  assert.equal(run.raw.memory.buffer.byteLength,2*65536)
  assert.deepEqual(result.stdout,build().stdout)
  assert.match(spawnSync(compiler,['--runtime',...inputs]).stderr.toString(),/literal pool too large/)
  writeFileSync(inputs[1],code('b','z'))
  assert.match(build().stderr.toString(),/input 2:1:\d+: literal pool too large/)
  writeFileSync(inputs[0],code('a',data+'!'))
  assert.match(build().stderr.toString(),/input 1:1:\d+: literal pool too large/)
})

test('Oil interning checks bytes on collisions and preserves escaped strings',optional,()=>{
  const bucket=value=>{
    let h=5381n
    for(const byte of Buffer.from(value))h=BigInt.asUintN(64,h*65599n+BigInt(byte))
    return Number((h^(h>>17n))&131071n)
  }
  const seen=new Map()
  let a,b
  for(let n=0;n<10000;n++){
    b='string'+String(n).padStart(5,'0')
    a=seen.get(bucket(b))
    if(a)break
    seen.set(bucket(b),b)
  }
  assert.ok(a&&a!==b)
  const input=[a,b,b,a,'a\\nb\\t\\\\','a\\nb\\t\\\\'].map((s,i)=>
    'export fn str'+i+'() -> bytes { "'+s+'" }').join('\n')
  const result=spawnSync(compiler,['--runtime','--intern-literals'],{input})
  assert.equal(result.status,0,result.stderr.toString())
  const run=oilModule(result.stdout.toString('base64'))()
  assert.deepEqual([run.str0(),run.str1(),run.str2(),run.str3()],[a,b,b,a])
  assert.equal(run.str4(),'a\nb\t\\')
  assert.equal(run.str5(),run.str4())
  assert.equal(run.raw.str0(),run.raw.str3())
  assert.equal(run.raw.str2(),run.raw.str1())
  assert.notEqual(run.raw.str0(),run.raw.str1())
})
test('the runtime compiler keeps 2048 source functions and their Wasm adapters disjoint',optional,()=>{
  const source=Array.from({length:2048},(_,i)=>
    'export fn take'+i+'(n:u32) -> u64 { wrap_add(n,'+i+') }')
  const result=compile(source.join('\n'))
  assert.equal(result.status,0,result.stderr.toString())
  const engine=oilModule(result.stdout.toString('base64'))()
  for(let i=0;i<2048;i++)assert.equal(engine['take'+i](4294967295),4294967295+i)
  const overflow=compile(source.join('\n')+'\nfn another() -> u64 { 0 }')
  assert.equal(overflow.status,2)
  assert.match(overflow.stderr.toString(),/too many functions/)
  // Host import indices are tracked independently for each declaration,
  // including higher-numbered entries after ordinary local functions.
  source[2046]='extern fn high_import(n:u64) -> u64 needs { native };'
  source[2047]='export fn through(n:u32) -> u64 needs { native } { high_import(take2045(n)) }'
  const imports=compile(source.join('\n'))
  assert.equal(imports.status,0,imports.stderr.toString())
  const instance=oilModule(imports.stdout.toString('base64'))({high_import:n=>n*2})
  assert.equal(instance.through(27),4144)
  assert.equal(instance.take0(27),27)
})

test('wide Oil literals move the checked workspace without widening individual host spans',optional,()=>{
  const flags=['--runtime','--wide-literals','--workspace-pages=1','--locations']
  const build=input=>spawnSync(compiler,flags,{input})
  const code=(id,value)=>'export fn '+id+'() -> bytes { "'+value+'" }'
  const common=[
    'export fn echo(value:bytes) -> bytes { value }',
    'export fn copy(d:u64,s:u64,n:u64) -> u64 needs { native } { packed_copy(d,s,n) }',
    'export fn read(p:u64) -> u64 needs { native } { packed_word(p) }',
    'export fn store_cell(i:u64,n:u64) -> u64 needs { native } { put_cell(i,n) }',
  ]
  const source=(values,extra='')=>[...common,...values.map((v,i)=>code('v'+i,v)),code('again',values.at(-1)),extra].join('\n')
  for(const pages of [1,2,3,4]){
    const values=Array.from({length:pages},(_,i)=>String.fromCharCode(65+i).repeat(65536))
    const input=source(values)
    const result=build(input)
    assert.equal(result.status,0,result.stderr.toString())
    const vm=oilModule(result.stdout.toString('base64'))()
    assert.equal(vm.bytes.byteOffset,(1+pages)*65536)
    assert.equal(vm.bytes.byteLength,65536)
    assert.equal(vm.cells.length,8192)
    const last=vm.raw.again()
    assert.equal(vm.raw.echo(last),last)
    assert.equal(Number(last&0xffffffffn),pages*65536)
    assert.equal(vm.echo(values[0]),values[0])
    assert.throws(()=>vm.echo(values[0]+'!'),/64 KiB/)
    assert.equal(vm.raw.echo((1n<<32n)|BigInt(vm.bytes.byteOffset)),0n)
    vm.store_cell(0,123456)
    assert.equal(vm.cells[0],123456n)
    vm.copy(65528,0,8)
    assert.equal(vm.read(65528),123456)
    assert.throws(()=>vm.read(65529))
    assert.deepEqual(values.map((_,i)=>vm['v'+i]()),values)
    assert.equal(vm.again(),values.at(-1))
    if(pages===4) {
      assert.deepEqual(build(input).stdout,result.stdout)
      assert.match(build(source(values,code('overflow','z'))).stderr.toString(),/literal pool too large/)
    }
  }
  assert.match(build(code('a','a'.repeat(65537))).stderr.toString(),/literal pool too large/)
  const split=['x'.repeat(65534),'a🌏b','done']
  const result=build(source(split))
  assert.equal(result.status,0,result.stderr.toString())
  const vm=oilModule(result.stdout.toString('base64'))()
  assert.equal(vm.v1(),split[1])
  assert.equal(vm.again(),'done')
})

test('specialized host ABI wrappers preserve all arities, types, spans and callbacks',optional,()=>{
  const result=compile([
    'export fn z_unit() -> unit {}',
    'export fn z_bool() -> bool { true }',
    'export fn z_u64() -> u64 { 9007199254740991 }',
    'export fn z_i64() -> i64 { -42 }',
    'export fn z_empty() -> bytes { "" }',
    'export fn u1(a:u64) -> u64 { wrap_add(a,1) }',
    'export fn u2(a:u64,b:u64) -> u64 { wrap_add(a,b) }',
    'export fn u3(a:u64,b:u64,c:u64) -> u64 { wrap_add(wrap_add(a,b),c) }',
    'export fn mix6(a:u64,b:i64,c:u32,d:bool,e:bytes,f:u64) -> i64 { if d && equal(e,"ok") { b } else { -1 } }',
    'export fn sum8(a:u64,b:u64,c:u64,d:u64,e:u64,f:u64,g:u64,h:u64) -> u64 {',
    '  wrap_add(wrap_add(wrap_add(a,b),wrap_add(c,d)),wrap_add(wrap_add(e,f),wrap_add(g,h)))',
    '}',
    'export fn echo_len(a:bytes,b:bytes) -> u64 { wrap_add(len(a),len(b)) }',
    'extern fn cb0() -> u64 needs { native };',
    'extern fn cb1(x:u64) -> bool needs { native };',
    'extern fn cb2(a:u64,b:u64) -> u64 needs { native };',
    'extern fn cb7(a:u64,b:i64,c:bool,d:bytes,e:u64,f:u64,g:u64) -> i64 needs { native };',
    'export fn run_cbs(s:bytes) -> i64 needs { native } {',
    '  let base = wrap_add(cb0(), cb2(10, 20));',
    '  if cb1(base) { cb7(base, -9, true, s, 1, 2, 3) } else { 0 }',
    '}',
  ].join('\n'))
  assert.equal(result.status,0,result.stderr.toString())
  const vm=oilModule(result.stdout.toString('base64'))({
    cb0:()=>7,
    cb1:x=>x===37,
    cb2:(a,b)=>a+b,
    cb7:(a,b,c,d,e,f,g)=>a===37&&b===-9&&c===true&&d==='héllo'&&e===1&&f===2&&g===3?123:-1,
  })
  assert.equal(vm.z_unit(),undefined)
  assert.equal(vm.z_bool(),true)
  assert.equal(vm.z_u64(),9007199254740991)
  assert.equal(vm.z_i64(),-42)
  assert.equal(vm.z_empty(),'')
  assert.equal(vm.z_empty(),'')
  assert.equal(vm.u1(41),42)
  assert.equal(vm.u2(19,23),42)
  assert.equal(vm.u3(10,20,12),42)
  assert.equal(vm.mix6(1,-77,0xffffffff,true,'ok',2),-77)
  assert.equal(vm.mix6(1,-77,0xffffffff,true,'no',2),-1)
  assert.equal(vm.sum8(1,2,3,4,5,6,7,8),36)
  assert.equal(vm.echo_len('',''),0)
  assert.equal(vm.echo_len('a'.repeat(128),'b'.repeat(129)),257)
  assert.equal(vm.echo_len(new Uint8Array([65,66,67]),'café'),8)
  assert.equal(vm.run_cbs('héllo'),123)
})

test('compiler optimizations preserve exact arithmetic, saturating, workspace, br_table and inlining semantics',optional,()=>{
  const result=compile([
    'const SHIFT: u64 = 4294967296;',
    'fn tiny_add(x:u64,y:u64) -> u64 { wrap_add(x,y) }',
    'fn tiny_bit(b:bool) -> u64 { if b { 1 } else { 0 } }',
    'fn tiny_inv(b:bool) -> u64 { if b { 0 } else { 1 } }',
    'export fn pow2_ops(x:u64) -> u64 {',
    '  let a = x / SHIFT;',
    '  let b = x % 256;',
    '  let c = wrap_mul(b, 65536);',
    '  let d = wrap_mul(8, a);',
    '  tiny_add(c, d)',
    '}',
    'export fn const_fold() -> u64 { ((100 + 28) * 4 - 12) / 5 + (15 % 4) + (6 & 3) + (4 | 1) + (5 ^ 3) }',
    'export fn signed_fold() -> i64 { (10 - 25) * 3 + (-7 / 2) }',
    'export fn sat_ops(x:u64) -> u64 {',
    '  let a = sat_add(x, 5);',
    '  let b = sat_add(5, x);',
    '  let c = sat_sub(a, 5);',
    '  if a == b { c } else { 999 }',
    '}',
    'export fn sat_bounded(x:u32) -> u64 { sat_add(x, 100) }',
    'export fn sat_sub_edge(x:u64) -> u64 { sat_sub(x, 10) }',
    'export fn bits(b:bool) -> u64 { wrap_add(wrap_mul(tiny_bit(b), 10), tiny_inv(b)) }',
    'export fn expr_sw(k:u64) -> u64 {',
    '  if k == 10 { 100 } else {',
    '  if k == 11 { 110 } else {',
    '  if k == 13 || k == 14 { 135 } else {',
    '  if k == 15 { 150 } else {',
    '  if k == 11 { 999 } else { 7 } }}}}',
    '}',
    'export fn stmt_sw(n:u64) -> u64 needs { native } {',
    '  let z = put_cell(0, 0);',
    '  for i in range(n) {',
    '    let k = i % 16;',
    '    if k <= 2 { let s = put_cell(0, wrap_add(cell(0), 1)); };',
    '    if k == 3 || k == 5 { let s = put_cell(0, wrap_add(cell(0), 10)); };',
    '    if k >= 6 && k <= 8 { let s = put_cell(0, wrap_add(cell(0), 100)); };',
    '    if k == 10 { let s = put_cell(0, wrap_add(cell(0), 1000)); };',
    '    if k >= 12 { let s = put_cell(0, wrap_add(cell(0), 10000)); }',
    '  };',
    '  cell(0)',
    '}',
    'export fn fused_load(a:u64,b:u64) -> u64 needs { native } { cell(sat_add(a, b)) }',
    'export fn fused_load_k(a:u64) -> u64 needs { native } { cell(sat_add(10, a)) }',
    'export fn fused_store(a:u64,b:u64,v:u64) -> u64 needs { native } { put_cell(sat_add(a, b), v) }',
    'export fn fused_store_k(a:u64,v:u64) -> u64 needs { native } { put_cell(sat_add(10, a), v) }',
  ].join('\n'))
  assert.equal(result.status,0,result.stderr.toString())
  // Verify br_table (0x0e) was emitted in the Wasm binary.
  assert.ok(result.stdout.includes(0x0e))
  const vm=oilModule(result.stdout.toString('base64'))()
  assert.equal(vm.raw.pow2_ops((5n<<32n)|0xabn),(0xabn<<16n)|40n)
  assert.equal(vm.const_fold(),100+3+2+5+6)
  assert.equal(vm.signed_fold(),-48)
  const MAX=(1n<<64n)-1n
  const u64=n=>BigInt.asUintN(64,n)
  assert.equal(u64(vm.raw.sat_ops(0n)),0n)
  assert.equal(u64(vm.raw.sat_ops(100n)),100n)
  assert.equal(u64(vm.raw.sat_ops(MAX)),MAX-5n)
  assert.equal(u64(vm.raw.sat_ops(MAX-4n)),MAX-5n)
  assert.equal(u64(vm.raw.sat_ops(MAX-5n)),MAX-5n)
  assert.equal(vm.sat_bounded(0xffffffff),4294967395)
  assert.equal(vm.raw.sat_sub_edge(0n),0n)
  assert.equal(vm.raw.sat_sub_edge(9n),0n)
  assert.equal(vm.raw.sat_sub_edge(10n),0n)
  assert.equal(vm.raw.sat_sub_edge(25n),15n)
  assert.equal(vm.bits(true),10)
  assert.equal(vm.bits(false),1)
  assert.equal(vm.expr_sw(0),7)
  assert.equal(vm.expr_sw(9),7)
  assert.equal(vm.expr_sw(10),100)
  assert.equal(vm.expr_sw(11),110)
  assert.equal(vm.expr_sw(12),7)
  assert.equal(vm.expr_sw(13),135)
  assert.equal(vm.expr_sw(14),135)
  assert.equal(vm.expr_sw(15),150)
  assert.equal(vm.expr_sw(16),7)
  assert.equal(vm.raw.expr_sw(MAX),7n)
  // One full cycle k=0..15: 3*1 + 2*10 + 3*100 + 1*1000 + 4*10000 = 41323
  assert.equal(vm.stmt_sw(16),41323)
  assert.equal(vm.stmt_sw(32),82646)
  // Fused sat_add + workspace bounds checks (8192 cells: 0..8191)
  assert.equal(vm.fused_store(100,23,777),777)
  assert.equal(vm.fused_load(100,23),777)
  assert.equal(vm.fused_store_k(8181,888),888)
  assert.equal(vm.fused_load_k(8181),888)
  assert.throws(()=>vm.fused_load(8191,1),WebAssembly.RuntimeError)
  assert.throws(()=>vm.raw.fused_load(MAX,1n),WebAssembly.RuntimeError)
  assert.throws(()=>vm.fused_load_k(8182),WebAssembly.RuntimeError)
  assert.throws(()=>vm.raw.fused_load_k(MAX),WebAssembly.RuntimeError)
  assert.throws(()=>vm.fused_store(8191,1,5),WebAssembly.RuntimeError)
  assert.throws(()=>vm.raw.fused_store(MAX,1n,5n),WebAssembly.RuntimeError)
  assert.throws(()=>vm.fused_store_k(8182,5),WebAssembly.RuntimeError)
})

