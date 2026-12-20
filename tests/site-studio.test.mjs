import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { createContext, runInContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { unzipSync } from 'fflate'
import { buildPages } from '../scripts/build-site.mjs'
import { parseSteps, stepFor } from '../studio/pages/steps.mjs'

const { version, homepage } = JSON.parse(await readFile('package.json','utf8'))
const dir = resolve('dist/v'+version)
const zip = join(dir,'web-sim-examples.zip')

test('Studio parses gestures and quoted labels as data, with bounded execution',()=>{
  const steps=parseSteps('# demo\r\ntap "Add one"\ntype "a\\nb"\nswipe .2 .9 1 0\nwait 50\nrotate\nfold\nback\nrestart\nexpect "✓"')
  assert.equal(steps[0].line,2)
  assert.equal(steps[1].value,'a\nb')
  assert.deepEqual(steps[2].numbers,[.2,.9,1,0])
  assert.equal(steps.at(-1).value,'✓')
  for(const invalid of ['',' # empty','wait -1','wait 5001','tap -1 0','tap .5 1.01',
      'tap null','expect [1]','tap "ok"\nstart()','fold then','swipe 1 0 0 Infinity',
      'type "hello" + "world"','tap "ok"\\nfetch()','rotate\n'.repeat(81),'#'.repeat(16385)])
    assert.throws(()=>parseSteps(invalid),invalid.slice(0,40))
})

test('inspector preserves text literally and uses a precise point for ambiguous labels',()=>{
  const control = {label:'Text "Here"\nrestart',x:40,y:25,width:20,height:50}
  const lines = parseSteps(stepFor(control,[control],100,200))
  assert.equal(lines.length,1)
  assert.equal(lines[0].value,control.label)
  assert.equal(stepFor(control,[control,control],100,200),'tap 0.5 0.25')
})

// Run the actual editor with a simulated clock. The event loop advances
// independently from the guest's painted frames and permission response.
function harness() {
  const nodes=new Map()
  const element=()=>({
    dataset:{},value:'',append(){},replaceChildren(){},setSelectionRange(){},
    content:{querySelector:()=>({cloneNode(){}})},
  })
  function node(id) {
    if(!nodes.has(id))nodes.set(id,element())
    return nodes.get(id)
  }
  let time=0
  const {outputFiles}=buildSync({entryPoints:['studio/pages/editor.ts'],bundle:true,format:'iife',globalName:'editor',write:false})
  const {testEditor}=runInContext(outputFiles[0].text+';editor',createContext({
    navigator:{platform:'Linux'},AbortController,performance:{now:()=>time},
    document:{getElementById:node,createElement:element,createDocumentFragment:element},
    setTimeout(callback,ms){time+=ms;queueMicrotask(callback)},
  }))
  const sim={session:{},running:true,display:{width:100,height:200},frameCount:0}
  return {time:()=>time,sim,dialog:node('confirm'),async run(text,change=()=>{}) {
    const api=testEditor(sim,change,assert.fail)
    api.select('sample',text)
    await node('run').onclick()
    return node('test-state').textContent
  }}
}

test('Studio waits for the visitor to answer a prompt and bounds unanswered requests',async()=>{
  const h=harness()
  let requested=false
  Object.defineProperty(h.dialog,'open',{get:()=>requested&&h.time()<6000})
  h.sim.inspect=()=>({controls:[{label:'Enable alerts'}],text:h.time()>=6300?['Alert posted']:[]})
  h.sim.tap=()=>{requested=true}
  assert.equal(await h.run('tap "Enable alerts"\nexpect "Alert posted"'),'2 steps passed')
  assert.ok(h.time()>=6300)
  const stalled=harness()
  stalled.dialog.open=true
  assert.match(await stalled.run('restart',assert.fail),/one-minute limit/)
})

test('Studio lets screen transitions finish while continuously animated apps keep progressing',async()=>{
  const h=harness()
  h.sim.inspect=()=>({controls:[{label:'Session'}],text:[]})
  h.sim.tap=()=>{}
  Object.defineProperty(h.sim,'frameCount',{get:()=>Math.min(8,Math.floor(h.time()/50))})
  let back=0
  assert.equal(await h.run('tap "Session"\nback',()=>{back=h.time()}),'2 steps passed')
  assert.ok(back>=500&&back<=650)
  const busy=harness()
  Object.defineProperty(busy.sim,'frameCount',{get:()=>busy.time()})
  assert.equal(await busy.run('rotate'),'1 step passed')
  assert.ok(busy.time()<=650)
})

test('Back waits for a moving row to reach its final position before the next tap',async()=>{
  const h=harness()
  const label='Bottom row'
  const bounds=()=>h.time()<800?{y:2164,height:88}:{y:2063,height:189}
  Object.defineProperty(h.sim,'frameCount',{get:()=>Math.min(16,Math.floor(h.time()/50))})
  h.sim.inspect=()=>({controls:[{label,...bounds()}],text:[]})
  const taps=[]
  h.sim.tap=()=>taps.push(bounds())
  assert.equal(await h.run('back\nexpect "Bottom row"\ntap "Bottom row"'),'3 steps passed')
  assert.deepEqual(taps,[{y:2063,height:189}])
  assert.ok(h.time()<1500,'Stop waiting promptly when frames settle')
})

// Rehearse the delivered import worker with a real File and a transport
// that permits only the static iOS codec. No server, upload or app store.
async function importer(ui) {
  const requests=[]
  let answer
  const realm=createContext({
    TextEncoder, TextDecoder, crypto, URL, atob, btoa, performance, queueMicrotask,
    postMessage(data,transfer){answer=structuredClone(data,{transfer})},
    async fetch(path,options) {
      assert.equal(path,'./lzfse.wasm')
      assert.equal(options.mode,'same-origin')
      assert.equal(options.redirect,'error')
      assert.equal(options.credentials,'omit')
      requests.push(path)
      return new Response(await readFile(join(ui,'lzfse.wasm')))
    },
  })
  realm.self=realm
  runInContext(await readFile(join(ui,'import-worker.js'),'utf8'),realm)
  async function open(data) {
    answer=undefined
    await realm.onmessage({data})
    assert.ok(answer)
    assert.equal(answer.error,undefined)
    return answer
  }
  return {requests,open}
}

test('Pages builds a standalone Studio with only the six release apps and a local import path', {
  skip: !existsSync(zip) && 'Download the release inputs described in docs/site.md.',
  timeout: 30000,
},async t=>{
  const out=await mkdtemp(join(tmpdir(),'web-sim-pages-'))
  t.after(()=>rm(out,{recursive:true,force:true}))
  await buildPages(out,dir)
  const studio=join(out,'studio'), ui=join(studio,'ui')
  const html=await readFile(join(studio,'index.html'),'utf8')
  const modules=(await readFile(join(studio,'modules.txt'),'utf8')).trim().split('\n')
  const hashed=(await readdir(ui)).filter(name=>/-[A-Z2-7]{8}\.js$/.test(name)).sort()
  assert.deepEqual(modules,hashed.map(name=>'studio/ui/'+name))
  for(const name of ['studio','ios','dex'])assert.ok(hashed.some(module=>module.startsWith(name+'-')))
  assert.match(await readFile(join(out,'index.html'),'utf8'),/href="studio\/"/)
  assert.ok(html.includes('href="'+homepage+'studio/"'))
  assert.doesNotMatch(html,/\{\{|\b(?:src|href)="\/|localhost:|127\.0\.0\.1:/)
  const script=html.match(/<script>([\s\S]*?)<\/script>/)[1]
  const hash=createHash('sha256').update(script).digest('base64')
  assert.ok(html.includes("script-src 'self' 'wasm-unsafe-eval' 'sha256-"+hash+"'"))
  assert.ok(html.includes("connect-src 'self'"))
  assert.ok(html.includes("form-action 'none'"))
  const names=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1])
  assert.equal(new Set(names).size,names.length)
  for(const m of html.matchAll(/(?:href|src)="([^":]+)"/g)) {
    const path=m[1].split(/[?#]/)[0]
    assert.ok(existsSync(resolve(studio,path)),path)
  }
  const archive=unzipSync(await readFile(zip))
  const files=(await readdir(join(studio,'examples'))).sort()
  assert.deepEqual(files,['Daylight.ipa','FocusDial.apk','LocalAlerts.apk','Tally.apk','Tally.ipa','TouchLab.apk'])
  const {requests,open}=await importer(ui)
  for(const name of files) {
    const bytes=await readFile(join(studio,'examples',name))
    assert.equal(Buffer.compare(bytes,archive[name]),0)
    const {app,program}=await open(new File([bytes],name))
    const android=name.endsWith('.apk')
    assert.equal(app.engine,android?'APK':'IPA')
    assert.equal(app.revision,createHash('sha256').update(bytes).digest('hex'))
    if(android) {
      const result=await open({archive:program,sha256:app.revision,density:420,dark:false})
      assert.ok(result.dex.length>0)
      assert.equal(result.needsIssuers,false)
    }
  }
  assert.deepEqual(requests,['./lzfse.wasm','./lzfse.wasm'])
})
