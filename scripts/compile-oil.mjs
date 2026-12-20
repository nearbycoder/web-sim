// Bundle each Oil directory as a synchronous Wasm module for the worker,
// browser and Node. No handwritten host logic lives in generated files.
import {execFileSync} from 'node:child_process'
import {mkdirSync,readFileSync,readdirSync,writeFileSync,existsSync,renameSync,statSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

process.chdir(fileURLToPath(new URL('../',import.meta.url)))
const args=process.argv.slice(2)
const check=args.includes('--check')
const requested=args.filter(n=>!n.startsWith('--'))
const dirs=requested.length?requested:readdirSync('oil',{withFileTypes:true}).filter(d=>d.isDirectory()).map(d=>d.name).sort()
// 8,192 u64 cells per 64 KiB page. Use smaller heaps only for modules
// whose entire address range is bounded. The compiler checks every access.
const budgets=new Map([
  ['iosdraw',208],['guestworker',1],['capture',1],['engines',1],['device',1],['dexhost',1],
  ['swiftdata',1],['combine',1],['iosservices',1],['iosaudio',1],['audiohost',1],['webview',1],['network',1],['cryptokit',1],
  ['quartz',1],['spritekit',1],['pencilkit',1],['launcher',1],
  ['uiview',1],['iosui',1],['agent',1],['system',131],['performance',225],['motion',2],['filetypes',1],['fileprompt',1],['sqlite',1],
])
// Packed workspaces also permit checked byte loads, scans and moves.
const packed=new Map([['dex',2048],['arena',434],['ipa',146],['foundation',64],['stream',1],['swift',32],['jit',12]])
const compiler='.work/sim-oil-wasm'
const inputs=['scripts/oil/compiler.sh','scripts/oil/host-abi.patch','scripts/oil/input.sha256']
if(!existsSync(compiler)||inputs.some(file=>statSync(file).mtimeMs>statSync(compiler).mtimeMs))
  execFileSync('bash',[inputs[0]],{stdio:'inherit'})
mkdirSync('runtime/wasm',{recursive:true})
for(const name of dirs) {
  if(!/^[a-z][a-z0-9_-]*$/.test(name))throw new Error('Invalid Oil module name')
  const sources=readdirSync('oil/'+name).filter(n=>n.endsWith('.oil')).sort().map(n=>'oil/'+name+'/'+n)
  if(!sources.length)throw new Error('No Oil sources for '+name)
  const flags=budgets.has(name)?['--cell-pages='+budgets.get(name)]:
    packed.has(name)?['--workspace-pages='+packed.get(name)]:[]
  // Wide mode gives DEX a 3 MiB frontend and four pages of interned literals.
  if(name==='dex')flags.push('--wide-literals')
  if(name==='views'||name==='foundation')flags.push('--intern-literals')
  const binary=execFileSync(compiler,['--runtime','--locations',...flags,...sources],{
    stdio:['ignore','pipe','inherit'],maxBuffer:3*1024*1024
  })
  const mod=new WebAssembly.Module(binary)
  const host=WebAssembly.Module.imports(mod)
  if(host.some(m=>m.module!=='host'))throw new Error(name+' may only import declared host functions')
  if(WebAssembly.Module.customSections(mod,'oil.abi').length!==1)throw new Error('Missing Oil ABI')
  const file='runtime/wasm/'+name+'.mjs'
  const result="// Generated from oil/"+name+"/ by npm run build:oil.\nimport {oilModule} from '../oil-host.mjs'\nexport default oilModule('"+binary.toString('base64')+"')\n"
  if(check) {
    if(!existsSync(file)||readFileSync(file,'utf8')!==result)throw new Error('Stale Oil module '+name)
  } else {
    const temp=file+'.'+process.pid
    writeFileSync(temp,result)
    renameSync(temp,file)
  }
  console.log(name+' · '+binary.length+' Wasm bytes, '+host.length+' host imports')
}
if(!requested.length)for(const file of readdirSync('runtime/wasm')) {
  if(file.endsWith('.mjs')&&!dirs.includes(file.slice(0,-4)))throw new Error('Orphaned Oil module '+file)
}
