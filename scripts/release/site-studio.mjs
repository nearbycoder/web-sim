import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { rootCertificates } from 'node:tls'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { unzipSync } from 'fflate'
import { unpackIPA } from '../../runtime/ios/package.mjs'
import { unpackAPK } from '../../runtime/android/package.mjs'
import { publicIssuers } from '../../runtime/android/issuers.mjs'
import { parseSteps } from '../../studio/pages/steps.mjs'
import { workers } from '../browser-options.mjs'
import { staticHost } from './site-guest.mjs'

const root=fileURLToPath(new URL('../../',import.meta.url))
const studio=join(root,'studio/pages')
const read=path=>readFile(join(studio,path),'utf8')
const hash=(data,encoding='hex')=>createHash('sha256').update(data).digest(encoding)
const counter='tap "Reset"\ntap "Add one"\nexpect "Tap recorded"'
const catalog=[
  ['daylight','Daylight.ipa','local.websim.daylight','CloudSun','sky','tap "Switch to Celsius"\nexpect "20°"\ntap "Switch to Fahrenheit"\nexpect "68°"'],
  ['focus','FocusDial.apk','example.dial','Timer','lime','tap "Reset"\ntap "Start"\nexpect "Pause"\ntap "Reset"'],
  ['ios-tally','Tally.ipa','local.websim.tally','Plus','violet',counter],
  ['android-tally','Tally.apk','example.tally','Plus','blue',counter],
  ['touch','TouchLab.apk','example.touch','Fingerprint','coral','tap "Tap or hold"\nexpect "Tapped"\nswipe .2 .4 .8 .4\nexpect "Released"\nexpect "Right"'],
  ['alerts','LocalAlerts.apk','example.notices','BellRing','gold','# Allow simulated alerts\nrestart\ntap "Enable alerts"\nexpect "Alert posted"\ntap "Alert posted"\nexpect "Alert updated"\ntap "Alert updated"\nexpect "Alert removed"'],
]

// The Pages artifact is an allowlist. It never reads local install directories,
// project histories, CLI data, browser profiles or files selected by a user.
export async function buildStudio(directory,archive,{icon,version,home}) {
  const api=join(directory,'ui'), samples=join(directory,'examples')
  const assets=unzipSync(await readFile(archive),{
    filter:entry=>catalog.some(row=>row[1]===entry.name),
  })
  await Promise.all([mkdir(api,{recursive:true}),mkdir(samples,{recursive:true})])
  const examples=await Promise.all(catalog.map(async ([key,file,bundle,symbol,color,test])=>{
    parseSteps(test)
    const data=assets[file]
    if(!data)throw new Error('Missing release example '+file)
    const {app}=await (file.endsWith('.ipa')?unpackIPA(data):unpackAPK(data))
    if(app.bundle!==bundle||app.android?.internet)throw new Error('Unexpected Studio example '+file)
    await writeFile(join(samples,file),data)
    return {key,file,label:app.title,sha256:hash(data),icon:symbol,color,test}
  }))
  const roots=publicIssuers(rootCertificates)
  if(!roots)throw new Error('Cannot identify the public Node root bundle.')
  const shared={...workers, absWorkingDir:root, outdir:api, metafile:true, plugins:[staticHost(studio),...workers.plugins]}
  const [main,children,theme,css,html]=await Promise.all([
    build({...shared, entryPoints:{studio:join(studio,'main.ts')},format:'esm',splitting:true,
      entryNames:'[name]-[hash]',chunkNames:'[name]-[hash]',define:{STUDIO_SAMPLES:JSON.stringify(examples)}}),
    build(shared),
    readFile(join(root,'site/theme.js'),'utf8').then(s=>s.replaceAll('\r\n','\n').trim()),
    read('style.css'),read('index.html'),
    writeFile(join(api,'roots.json'),JSON.stringify(roots)),
    copyFile(join(root,'public/ios.wasm'),join(api,'ios.wasm')),
    copyFile(join(root,'public/lzfse.wasm'),join(api,'lzfse.wasm')),
    copyFile(join(root,'node_modules/@alexaltea/unicorn-js/dist/unicorn_aarch64.js'),join(api,'unicorn_aarch64.js')),
    copyFile(join(root,'node_modules/@fontsource-variable/nunito/files/nunito-latin-wght-normal.woff2'),join(api,'nunito.woff2')),
  ])
  for(const graph of [main,children]) {
    for(const name of Object.keys(graph.metafile.inputs)) {
      if(/(?:^|\/)(?:web\/(?:transport\.mjs|ios-webview\.ts|ios-auth\.ts|file-picker\.ts)|studio\/(?:host|agent|device|server)|runtime\/server\.mjs)/.test(name.replaceAll('\\','/')))
        throw new Error('Desktop host in Pages build: '+name)
    }
  }
  const entry=Object.entries(main.metafile.outputs).find(([,data])=>data.entryPoint?.endsWith('studio/pages/main.ts'))?.[0]
  if(!entry)throw new Error('Missing browser entry point.')
  const vars={version,home,theme,themeHash:hash(theme,'base64'),css:hash(css).slice(0,12),
    entry:entry.replaceAll('\\','/').split('/').at(-1)}
  const index=html.replace(/\{\{(\w+)(?::(\w+))?\}\}/g,(_,name,key)=>{
    if(name==='icon')return icon(key).replace('<svg ', '<svg data-icon="'+key+'" ')
    if(!Object.hasOwn(vars,name))throw new Error('Unknown Studio template variable '+name)
    return vars[name]
  })
  // The deploy can retain exactly one generation for visitors with cached
  // HTML or an open tab that hasn't loaded its second engine yet.
  const modules=Object.keys(main.metafile.outputs)
    .map(path=>'studio/ui/'+path.replaceAll('\\','/').split('/').at(-1)).sort()
  await Promise.all([
    writeFile(join(directory,'index.html'),index),
    writeFile(join(directory,'style.css'),css),
    writeFile(join(directory,'modules.txt'),modules.join('\n')+'\n'),
  ])
}
