import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { basename, extname, relative } from 'node:path'
import test from 'node:test'
import { Script } from 'node:vm'
import { build } from 'esbuild'
import { shell, callback, workers } from '../scripts/browser-options.mjs'
import { returnPath } from '../web/auth-delivery.mjs'

async function bundle(options) {
  const {metafile,outputFiles}=await build({...options,write:false,metafile:true,logLevel:'silent'})
  const files=new Map(outputFiles.map(file=>[relative(process.cwd(),file.path).replaceAll('\\','/'),file]))
  return {...metafile,files}
}

function attributes(tag) {
  return Object.fromEntries([...tag.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)]
    .map(([,key,double,single,bare])=>[key.toLowerCase(),double??single??bare]))
}

function script(html) {
  const tags=html.match(/<script\b[^>]*>/gi)
  assert.equal(tags?.length,1)
  return attributes(tags[0])
}

// Follow output edges, since a static shared chunk may contain guest code
// even when none of the inputs contributing directly to main.js do.
function reachable(outputs,entry,includeDynamic) {
  const seen=new Set()
  function visit(file) {
    if(seen.has(file))return
    assert.ok(outputs[file],`Unresolved browser output ${file}`)
    seen.add(file)
    for(const edge of outputs[file].imports) {
      if(!includeDynamic&&edge.kind==='dynamic-import')continue
      assert.ok(!edge.external,`Unbundled browser import ${edge.path} from ${file}`)
      visit(edge.path)
    }
  }
  visit(entry)
  return seen
}

const engines=['android','compose','dex','ios','swiftsource','unity'].map(name=>'web/'+name+'.ts')
function guestCode(input) {
  // ios-oil.ts contains only the fixed-point conversion used by shell drawing.
  if(input==='web/ios-oil.ts')return false
  if(input==='web/file-picker.ts'||input==='runtime/wasm/fileprompt.mjs')return true
  return engines.includes(input) || /^web\/(?:ios-|dex-|swiftsource-|android-native|engine-input|import-worker)/.test(input)
    || /^runtime\/(?:android|ios)\//.test(input)
    || /^runtime\/wasm\/(?:dex|dexhost|engines|iosdraw|iosui|swift|swiftsource|guestworker|machine|uikit|uiview|views|foundation|foundation-ui|graphics|macho|arena)\.mjs$/.test(input)
    || /^node_modules\/(?:@alexaltea\/unicorn-js|@bjorn3\/browser_wasi_shim)\//.test(input)
}

test('deployed home loads only shell code across static chunks and can fetch each engine on demand',async()=>{
  const {outputs,files}=await bundle(shell)
  const html=await readFile('public/index.html','utf8')
  const entry='public/ui/main.js'
  assert.equal(outputs[entry]?.entryPoint,'web/main.ts')
  assert.equal(outputs[entry].cssBundle,'public/ui/main.css')
  assert.ok(files.has(outputs[entry].cssBundle))
  const links=[...html.matchAll(/<link\b[^>]*>/gi)].map(([tag])=>attributes(tag))
  assert.ok(links.some(link=>link.rel==='stylesheet'&&link.href==='/ui/main.css'))
  const main=script(html)
  assert.equal(main.type,'module')
  assert.equal(main.src,'/ui/main.js')

  const eager=reachable(outputs,entry,false),all=reachable(outputs,entry,true)
  const leaks=[]
  for(const file of eager) {
    for(const [input,contribution] of Object.entries(outputs[file].inputs))
      if(contribution.bytesInOutput&&guestCode(input))leaks.push({file,input})
  }
  assert.deepEqual(leaks,[],'Guest code in the initial page load')
  for(const {rel,href,as} of links) {
    if(rel==='modulepreload'||(['preload','prefetch'].includes(rel)&&(as==='script'||/\.js\b/.test(href))))
      assert.ok(eager.has('public'+href),`Unexpected script preload ${href}`)
  }
  const deferred=new Set()
  const deployed=file=>new URL(file.slice('public'.length),'https://web-sim.invalid').href
  for(const file of all) {
    if(file!==entry)assert.match(file,/^public\/ui\/chunks\/[^/]+\.js$/)
    assert.ok(files.has(file),`Missing deployed chunk ${file}`)
    // publicPath can rewrite the actual import URLs without changing the
    // metafile's paths. Resolve the emitted specifiers like a browser would.
    const imports=files.get(file).text.matchAll(/\b(?:from|import\s*\(?)\s*["']([^"']+\.js)["']/g)
    const urls=new Set(Array.from(imports,([,path])=>new URL(path,deployed(file)).href))
    for(const edge of outputs[file].imports)
      assert.ok(urls.has(deployed(edge.path)),`Broken URL from ${file} to ${edge.path}`)
    if(!eager.has(file))deferred.add(outputs[file].entryPoint)
  }
  for(const source of engines)assert.ok(deferred.has(source),`Missing lazy entry for ${source}`)
  // The pinned SQLite engine belongs to the lazy DEX graph alone. A
  // second copy or a shared static edge would charge unrelated launches.
  const sqlite=Object.keys(outputs).filter(file=>Object.entries(outputs[file].inputs)
    .some(([input,info])=>input.endsWith('/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm')&&info.bytesInOutput))
  assert.equal(sqlite.length,1)
  for(const [file,{entryPoint}] of Object.entries(outputs)) {
    if(entryPoint)assert.equal(reachable(outputs,file,false).has(sqlite[0]),entryPoint==='web/dex.ts',entryPoint)
  }
  // Worker URLs are literals rather than esbuild import edges.
  const urls=[...all].flatMap(file=>[...files.get(file).text.matchAll(/new Worker\(["']([^"']+)["']/g)].map(m=>'public'+m[1]))
  assert.deepEqual(urls.sort(),workers.entryPoints.map(p=>workers.outdir+'/'+basename(p,extname(p))+'.js').sort())
})

test('the return document uses one self-contained classic script with no import or Wasm dependency',async()=>{
  const {inputs,outputs,files}=await bundle(callback)
  const html=await readFile('public'+returnPath,'utf8')
  const redirect=script(html)
  assert.equal(redirect.src,'/ui/auth-return.js')
  assert.ok(!redirect.type||redirect.type==='text/javascript')
  assert.equal(callback.format,'iife')
  assert.match(html,/\bscript-src 'self';/)
  const entry='public/ui/auth-return.js'
  assert.deepEqual([...files.keys()],[entry])
  assert.equal(outputs[entry].entryPoint,'web/auth-return.ts')
  assert.deepEqual(outputs[entry].imports,[])
  for(const [source,info] of Object.entries(inputs)) {
    assert.ok(!info.imports.some(edge=>edge.kind==='dynamic-import'),`Dynamic import from ${source}`)
    assert.ok(!guestCode(source),`Guest dependency from ${source}`)
    assert.doesNotMatch(source,/^runtime\/wasm\/|\.wasm$/)
  }
  const code=files.get(entry).text
  // Parsing as a classic script rejects module syntax. Nonliteral import()
  // expressions may survive bundling without creating a metafile edge.
  new Script(code,{filename:entry})
  assert.doesNotMatch(code,/\bimport\s*\(|\bWebAssembly\b|\.wasm\b/)
})
