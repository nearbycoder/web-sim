import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {oilModule} from '../runtime/oil-host.mjs'

const compiler='.work/sim-oil-wasm'
const optional={skip:!existsSync(compiler)&&'Run npm run build:oil to exercise the compiler'}
const flags=['--runtime','--locations','--wide-literals']
function build(input,files=[]) {
  const result=spawnSync(compiler,[...flags,...files],{input,maxBuffer:3*1024*1024,timeout:30000})
  if(result.error)throw result.error
  return result
}
function accepted(input,files) {
  const result=build(input,files)
  assert.equal(result.status,0,result.stderr.toString())
  assert.equal(result.stderr.length,0)
  assert.ok(WebAssembly.validate(result.stdout))
  return result.stdout
}
function rejected(input,reason,files) {
  const result=build(input,files)
  assert.equal(result.status,2,result.stderr.toString())
  assert.equal(result.stdout.length,0)
  assert.match(result.stderr.toString(),reason)
}

test('wide source accepts 3 MiB including separators and diagnoses the original file',optional,t=>{
  const dir=mkdtempSync(join(tmpdir(),'oil-size-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const files=['first','empty','last'].map(name=>join(dir,name+'.oil'))
  const last='private fn same()->u64{42}\nexport fn answer()->u64{same()}\nexport fn text()->bytes{"🎲"}'
  const head='private fn same()->u64{1}//'
  writeFileSync(files[0],head.padEnd(3145728-2-Buffer.byteLength(last),'x'))
  writeFileSync(files[1],'')
  writeFileSync(files[2],last)
  const bytes=accepted('',files)
  const api=oilModule(bytes.toString('base64'))()
  assert.equal(api.answer(),42)
  assert.equal(api.text(),'🎲')
  writeFileSync(files[0],head)
  assert.deepEqual(accepted('',files),bytes)
  writeFileSync(files[0],head.padEnd(3145728-2-Buffer.byteLength(last),'x'))
  writeFileSync(files[2],last+' ')
  rejected('',/input 3:1:\d+: source too large 3145728/,files)
  writeFileSync(files[2],'\n\n\0')
  rejected('',/input 3:3:1: zero byte in source/,files)
  writeFileSync(files[2],'\n\nfn ?')
  rejected('',/input 3:3:4: /,files)
})

test('wide tokens keep late integer, call, literal and array update indices distinct from constants',optional,()=>{
  const limit=917504
  const head='const BASE:u64=40; fn tick()->unit{} export fn high()->u64{'
  const tail='let a=[3,4,5]; array_with(a,1,wrap_add(BASE,len("ok")))[1]}'
  // tick(); is four tokens. if true {}; is five. The final brace uses
  // the last available non-EOF slot and sits above the old constant rows.
  const count=(head+tail).match(/\w+|->|"ok"|\S/g).length
  const guards=(limit-count)%4
  const input=head+'tick();'.repeat((limit-count-5*guards)/4)+'if true {};'.repeat(guards)+tail
  const wasm=accepted(input)
  assert.equal(oilModule(wasm.toString('base64'))().high(),42)
  for(const extra of ['+','""'])rejected(input+extra,/too many source tokens/)
  rejected('+'.repeat(limit+1),/too many source tokens 917504/)
})

test('4096 named constants resolve across the old limit and reject one extra declaration',optional,()=>{
  const rows=Array.from({length:4096},(_,i)=>`const ITEM_${i}:u64=${i?'ITEM_'+(i-1)+'+1':'0'};\n`).join('')
  const body='export fn answer()->u64{ITEM_0+ITEM_2047+ITEM_2048+ITEM_4095}'
  const module=oilModule(accepted(rows+body).toString('base64'))()
  assert.equal(module.answer(),8190)
  rejected(rows+'const EXTRA:u64=4096;'+body,/too many constants/)
  rejected(rows+'const ITEM_2048:u64=4096;'+body,/duplicate constant/)
})

test('wide source functions keep 4096 adapters, bounds, imports and forward calls independent',optional,()=>{
  const rows=Array.from({length:4096},(_,i)=>'export fn f'+i+'(n:u32)->u64{wrap_add(n,'+i+')}\n')
  const module=oilModule(accepted(rows.join('')).toString('base64'))()
  for(let i=0;i<rows.length;i++)assert.equal(module['f'+i](4294967295),4294967295+i)
  rejected(rows.join('')+'fn extra()->unit{}',/too many functions/)
  rows[0]='export fn answer(n:u32)->u64 needs {native}{through(n)}\n'
  rows[4094]='extern fn imported(n:u64)->u64 needs {native};\n'
  rows[4095]='fn through(n:u32)->u64 needs {native}{imported(f4093(n))}\n'
  const mixed=oilModule(accepted(rows.join('')).toString('base64'))({imported:n=>n*2})
  assert.equal(mixed.answer(3),8192)
})

test('wide function bodies fit exactly 1,920 KiB and fail before writing a partial module',optional,()=>{
  // Each large i64.const + direct call takes 13 bytes. The two ends and
  // result use four bytes. Two small calls take eight bytes. A named
  // constant keeps the source itself within the three MiB frontend.
  const head='const N:u64=9223372036854775807; fn f(n:u64)->unit{} export fn body()->u64{'+'f(N);'.repeat(151236)+'f(0);'
  const bytes=accepted(head+'f(0);7}')
  assert.ok(bytes.length>1966080)
  assert.equal(new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports.body(),7n)
  rejected(head+'f(64);7}',/Wasm output too large \(function bodies\)/)
})

test('packed code patches preserve nested blocks, record local updates and interpolation',optional,()=>{
  const input=`
    record Row(left:u64,right:u64);
    fn swapped(row:Row)->Row { Row(right:row.left,left:row.right,..row) }
    export fn local()->u64 { swapped(Row(4,8)).left }
    fn main()->unit needs { native,stdout } {
      if true {
        match format(0,128,f"answer {42}") { ok(s) { print(s) } err(e) { print(e) } }
      }
    }`
  const output=[]
  const instance=new WebAssembly.Instance(new WebAssembly.Module(accepted(input)),{oil:{emit_byte:n=>output.push(n)}})
  assert.equal(instance.exports.local(),8n)
  instance.exports.main()
  assert.equal(Buffer.from(output).toString().trim(),'answer 42')
})

test('wide source crosses the packed input boundary inside a literal and a private declaration',optional,()=>{
  const split=2*1024*1024
  const body='private fn tag()->bytes{"a🎲b"} export fn read()->bytes{tag()}'
  const expected=accepted(body)
  for(const distance of [1,11,24,27,31,44,57]) {
    const input='//'.padEnd(split-1-distance,' ')+'\n'+body
    assert.deepEqual(accepted(input),expected)
  }
})
