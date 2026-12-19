import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {test} from 'node:test'

const compiler = '.work/sim-oil-wasm'
const optional = {skip:!existsSync(compiler) && 'Build the Oil compiler to exercise float intrinsics'}
function compile(input) {
  return spawnSync(compiler,['--runtime','--cell-pages=1','--locations'],{input})
}

const bytes = new ArrayBuffer(8)
const u32 = new Uint32Array(bytes), u64 = new BigUint64Array(bytes)
const f32 = new Float32Array(bytes), f64 = new Float64Array(bytes)
function single(n) { f32[0]=n; return BigInt(u32[0]) }
function wide(n) { f64[0]=n; return u64[0] }

test('Oil IEEE instructions stay inside Wasm and expose raw words or comparisons',optional,()=>{
  const cases = []
  const add = (name,args,result,type='u64')=>cases.push({name,args,result,type})
  for (const [size,bits] of [[32,single],[64,wide]]) {
    const prefix = 'f'+size+'_'
    const unary = (name,x,y)=>add(prefix+name+'_bits',[bits(x)],bits(y))
    const binary = (name,a,b,y)=>add(prefix+name+'_bits',[bits(a),bits(b)],bits(y))
    for (const [name,result] of Object.entries({eq:0,ne:1,lt:1,gt:0,le:1,ge:0}))
      add(prefix+name+'_bits',[bits(-2),bits(1)],result,'bool')
    unary('abs',-2.5,2.5)
    unary('neg',0,-0)
    unary('ceil',-0.25,-0)
    unary('floor',-2.75,-3)
    unary('trunc',-2.75,-2)
    unary('nearest',-2.5,-2)
    unary('sqrt',6.25,2.5)
    binary('add',-1.5,2.25,.75)
    binary('sub',-1.5,2.25,-3.75)
    binary('mul',-1.5,2.25,-3.375)
    binary('div',1,-0,-Infinity)
    binary('min',+0,-0,-0)
    binary('max',-0,+0,+0)
    binary('copysign',1.5,-0,-1.5)
    add(prefix+'from_i32_bits',[0xfffffff9n],bits(-7))
    add(prefix+'from_i64_bits',[-12345678901234n],bits(-12345678901234))
    add('i32_trunc_sat_f'+size+'_bits',[bits(-Infinity)],0x80000000n)
    add('i64_trunc_sat_f'+size+'_bits',[bits(Infinity)],0x7fffffffffffffffn)
  }
  add('f64_promote_f32_bits',[single(-0)],wide(-0))
  add('f32_demote_f64_bits',[wide(1+2**-24)],single(1))
  assert.equal(new Set(cases.map(c=>c.name)).size,50)
  const source = cases.map(({name,args,type},i)=>{
    const params=args.length===1?'x:u64':'x:u64,y:u64'
    return 'export fn test'+i+'('+params+') -> '+type+' { '+name+'('+(args.length===1?'x':'x,y')+') }'
  })
  source.push(
    'export fn nested(x:u64,y:u64) -> u64[0..=4294967295] {',
    '  f32_mul_bits(x,if f64_gt_bits(y,0) { f32_demote_f64_bits(y) } else { 0 })',
    '}',
    'export fn nan(x:u64) -> u64 { i64_trunc_sat_f64_bits(f64_sqrt_bits(x)) }',
    'export fn midway(x:u64) -> u64 { f32_from_i64_bits(x) }'
  )
  const built=compile(source.join('\n'))
  assert.equal(built.status,0,built.stderr.toString())
  const mod=new WebAssembly.Module(built.stdout)
  assert.deepEqual(WebAssembly.Module.imports(mod),[])
  const api=new WebAssembly.Instance(mod).exports
  cases.forEach(({name,args,result,type},i)=>{
    const raw=api['test'+i](...args)
    assert.equal(type==='bool'?raw:BigInt.asUintN(64,raw),result,name)
  })
  assert.equal(api.nested(0xdeadbeef00000000n|single(4),wide(2)),single(8))
  assert.equal(api.nested(single(-1),wide(-42)),single(-0))
  assert.equal(api.nan(wide(-1)),0n)
  // One unit above a binary32 midpoint. A double intermediate loses it.
  assert.equal(api.midway(0x4000004000000001n),0x5e800001n)
})

test('Oil rejects invalid floating calls before lowering to Wasm',optional,()=>{
  for(const body of [
    'f32_add_bits(1)','f64_sqrt_bits(1,2)','f32_neg_bits(true)',
    'i32_trunc_sat_f64_bits("3")','f64_eq_bits(0,0)','f32_mul_bits(1,2,3)',
  ]) {
    const result=compile('export fn bad() -> u64 { '+body+' }')
    assert.notEqual(result.status,0,body)
    assert.match(result.stderr.toString(),/(argument|type|return)/,body)
  }
})
