import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
import { relative, join, extname } from 'node:path'
import { root,studio } from './project.mjs'
import { workers } from '../../scripts/browser-options.mjs'

const types = {
  '.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.html':'text/html; charset=utf-8',
  '.woff2':'font/woff2','.wasm':'application/wasm','.svg':'image/svg+xml',
}
export async function studioAssets() {
  // Don't overwrite public/ui or interfere with the main simulator server.
  const outdir = join(studio,'dist')
  const assets = new Map()
  const add = (path,bytes) => assets.set(path,{type:types[extname(path)],bytes})
  const options = {absWorkingDir:root,bundle:true,minify:true,write:false,target:'es2022',outdir}
  const builds = await Promise.all([
    build({...options,entryPoints:['studio/ui/main.ts'],format:'esm',splitting:true,external:['/fonts/*'],chunkNames:'chunks/[name]-[hash]'}),
    build({...workers,...options}),
  ])
  for (const result of builds) for (const file of result.outputFiles) add('/ui/'+relative(outdir,file.path),file.contents)
  add('/ui/unicorn_aarch64.js',await readFile(join(root,'node_modules/@alexaltea/unicorn-js/dist/unicorn_aarch64.js')))
  for(const name of ['ios.wasm','lzfse.wasm'])add('/'+name,await readFile(join(root,'public',name)))
  for(const name of ['jetbrains-mono','inter','nunito']){
    add('/fonts/'+name+'.woff2',await readFile(join(root,'node_modules/@fontsource-variable',name,'files',name+'-latin-wght-normal.woff2')))
  }
  add('/index.html',await readFile(join(studio,'ui/index.html')))
  add('/mark.svg',await readFile(join(studio,'ui/mark.svg')))
  return assets
}
