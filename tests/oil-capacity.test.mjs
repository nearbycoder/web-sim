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

test('wide source accepts 2 MiB including separators and diagnoses the original file',optional,t=>{
  const dir=mkdtempSync(join(tmpdir(),'oil-size-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const files=['first','empty','last'].map(name=>join(dir,name+'.oil'))
  const last='private fn same()->u64{42}\nexport fn answer()->u64{same()}\nexport fn text()->bytes{"🎲"}'
  const head='private fn same()->u64{1}//'
  writeFileSync(files[0],head.padEnd(2097152-2-Buffer.byteLength(last),'x'))
  writeFileSync(files[1],'')
  writeFileSync(files[2],last)
  const bytes=accepted('',files)
  const api=oilModule(bytes.toString('base64'))()
  assert.equal(api.answer(),42)
  assert.equal(api.text(),'🎲')
  writeFileSync(files[0],head)
  assert.deepEqual(accepted('',files),bytes)
  writeFileSync(files[0],head.padEnd(2097152-2-Buffer.byteLength(last),'x'))
  writeFileSync(files[2],last+' ')
  rejected('',/input 3:1:\d+: source too large 2097152/,files)
  writeFileSync(files[2],'\n\n\0')
  rejected('',/input 3:3:1: zero byte in source/,files)
  writeFileSync(files[2],'\n\nfn ?')
  rejected('',/input 3:3:4: /,files)
})

test('wide tokens keep late integer, call, literal and array update indices distinct from constants',optional,()=>{
  const limit=524288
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
  rejected('+'.repeat(limit+1),/too many source tokens 524288/)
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

test('wide function bodies fit exactly one MiB and fail before writing a partial module',optional,()=>{
  // Each large i64.const + direct call takes 13 bytes. The two ends and
  // result use four bytes. The final call takes five or six bytes.
  const head='fn f(n:u64)->unit{} export fn body()->u64{'+'f(9223372036854775807);'.repeat(80659)
  const bytes=accepted(head+'f(64);7}')
  assert.ok(bytes.length>1048576)
  assert.equal(new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports.body(),7n)
  rejected(head+'f(8192);7}',/Wasm output too large \(function bodies\)/)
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
