import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { build } from 'esbuild'

// Build the import graph without writing or executing the application. The
// worker, shell, HTTP server, CLI and MCP are independent entry points.
test('every production JS/TS module and Oil binding has a live entry point',async()=>{
  const {metafile}=await build({
    entryPoints:['web/main.ts','web/auth-return.ts','web/ios-worker.mjs','web/import-worker.mjs',
      'runtime/server.mjs','agent/cli.mjs','agent/mcp.mjs'],
    outdir:'dist/graph',platform:'node',format:'esm',packages:'external',external:['/fonts/*'],
    bundle:true,metafile:true,write:false,logLevel:'silent',
  })
  const inputs=new Set(Object.keys(metafile.inputs))
  // Type-only definitions correctly have no generated JavaScript.
  const types=new Set(['web/types.ts'])
  const orphans=[]
  for (const dir of ['web','runtime','agent']) {
    for (const name of await readdir(dir,{recursive:true})) {
      const path=(dir+'/'+name).replaceAll('\\','/')
      if(!/\.[cm]?[jt]s$/.test(name)||name.endsWith('.d.ts')||types.has(path))continue
      if(!inputs.has(path))orphans.push(path)
    }
  }
  assert.deepEqual(orphans.sort(),[])
  const kernels=await readdir('oil',{withFileTypes:true})
  const generated=(await readdir('runtime/wasm')).filter(file=>file.endsWith('.mjs'))
  assert.deepEqual(generated.sort(),kernels.filter(item=>item.isDirectory()).map(item=>item.name+'.mjs').sort())
})
