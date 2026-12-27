import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'esbuild'
import { shell, callback, workers } from '../scripts/browser-options.mjs'

// Build the import graph without writing or executing the application. The
// worker, shell, HTTP server, CLI and MCP are independent entry points.
test('every production JS/TS module and Oil/Blood Wasm binding has a live entry point',async()=>{
  const web=[...shell.entryPoints,...callback.entryPoints,...workers.entryPoints]
  const graph={
    outdir:'dist/graph',format:'esm',packages:'external',external:['/fonts/*'],
    bundle:true,metafile:true,write:false,logLevel:'silent',
  }
  const {metafile}=await build({...graph,platform:'node',
    entryPoints:[...web,'runtime/server.mjs','agent/cli.mjs','agent/mcp.mjs'],
  })
  // Conditional imports can supply different production modules for the
  // browser and Node, including the offline SQLite Wasm loader.
  const browser=await build({...graph,platform:'browser',entryPoints:web})
  const inputs=new Set([...Object.keys(metafile.inputs),...Object.keys(browser.metafile.inputs)])
  const bloodModules=new Set()
  for(const item of await readdir('blood',{withFileTypes:true})) {
    if(!item.isDirectory())continue
    const abiPath=join('blood',item.name,'abi.json')
    if(!existsSync(abiPath))continue
    const abi=JSON.parse(await readFile(abiPath,'utf8'))
    bloodModules.add(abi.output??item.name)
  }
  const kernels=await readdir('oil',{withFileTypes:true})
  const oilModules=new Set(kernels.filter(item=>item.isDirectory()).map(item=>item.name))
  // Blood Wasm bindings that have not yet replaced a production caller are
  // still checked by tests/blood-native-*.test.mjs.
  const standaloneBlood=new Set([...bloodModules].filter(name=>!inputs.has('runtime/wasm/'+name+'.mjs')))
  // Type-only definitions correctly have no generated JavaScript.
  const types=new Set(['web/types.ts'])
  const orphans=[]
  for (const dir of ['web','runtime','agent']) {
    for (const name of await readdir(dir,{recursive:true})) {
      const path=(dir+'/'+name).replaceAll('\\','/')
      if(!/\.[cm]?[jt]s$/.test(name)||name.endsWith('.d.ts')||types.has(path))continue
      if(path==='runtime/oil-host.mjs')continue
      if(path.startsWith('runtime/wasm/')&&standaloneBlood.has(path.slice('runtime/wasm/'.length,-4)))continue
      if(!inputs.has(path))orphans.push(path)
    }
  }
  assert.deepEqual(orphans.sort(),[])
  assert.ok(inputs.has('runtime/blood-host.mjs'),'Blood Wasm host must be reachable')
  const generated=(await readdir('runtime/wasm')).filter(file=>file.endsWith('.mjs'))
  assert.deepEqual(generated.sort(),[...new Set([...oilModules,...bloodModules])].map(name=>name+'.mjs').sort())
})
