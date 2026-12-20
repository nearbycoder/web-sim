import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import * as icons from 'lucide'
import { siApple, siAndroid, siGithub, siLinux, siModelcontextprotocol } from 'simple-icons'
import { devices } from '../runtime/devices.mjs'
import { buildStudio } from './release/site-studio.mjs'
import { buildGuest } from './release/site-guest.mjs'
import { sourceName } from './release/notices-unicorn.mjs'

const root = fileURLToPath(new URL('../',import.meta.url))
const src = join(root,'site')
const read = file => readFile(join(root,file),'utf8')
const {version,homepage:home} = JSON.parse(await read('package.json'))
const repo = 'https://github.com/nearbycoder/web-sim'
const release = repo+'/releases/tag/v'+version
const download = repo+'/releases/download/v'+version
const systems = [
  ['macos','macOS','Apple','Intel','Apple silicon','./web-sim'],
  ['windows','Windows','Windows','Intel / AMD','Arm','.'+String.fromCharCode(92)+'web-sim.exe'],
  ['linux','Linux','Linux','Intel / AMD','AArch64','./web-sim'],
]
const brands = {Apple:siApple, Android:siAndroid, GitHub:siGithub, Linux:siLinux, MCP:siModelcontextprotocol}
const custom = {
  Windows:'<path fill="currentColor" stroke="none" d="M1 1h10.3v10.3H1zm11.7 0H23v10.3H12.7zM1 12.7h10.3V23H1zm11.7 0H23V23H12.7z"/>',
  Fold:'<rect x="2" y="4" width="20" height="16" rx="3"/><path d="M12 4v16" stroke-dasharray="2 3"/>',
}

function icon(key) {
  const content = custom[key] || (brands[key]
    ? '<path fill="currentColor" stroke="none" d="'+brands[key].path+'"/>'
    : icons[key].map(([el,attrs])=>'<'+el+' '+Object.entries(attrs).map(([k,v])=>k+'="'+v+'"').join(' ')+'/>').join(''))
  return '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">'+content+'</svg>'
}

function contours() {
  // Contour ribbons crest behind the handsets. Keep the left column quiet.
  const paths = []
  for (let i=0;i<37;i++) {
    const k=i/36
    paths.push('<path d="M-100 '+(755+160*k)+' C206 '+(825+176*k)+' 479 '+(715+205*k)+' 794 '+(580+197*k)+' S1194 '+(234+260*k)+' 1590 '+(92+296*k)+'"/>')
  }
  return '<svg aria-hidden="true" viewBox="0 0 1440 860" preserveAspectRatio="none"><defs><linearGradient id="wave"><stop stop-color="#b2a6ff" stop-opacity=".22"/><stop offset=".28" stop-color="#aca1fe" stop-opacity=".45"/><stop offset=".6" stop-color="#fcfbff" stop-opacity=".9"/><stop offset="1" stop-color="#a393ea" stop-opacity=".52"/></linearGradient></defs><g fill="none" stroke="url(#wave)" stroke-width=".95">'+paths.join('')+'</g></svg>'
}

function device(key,lazy) {
  const [width,height,alt] = {
    iphone:[825,1794,'Daylight on iPhone 18 Pro'],
    dial:[825,1841,'Focus Dial on Pixel 10 Pro'],
    ipad:[960,1393,'Daylight on iPad Pro'],
    duo:[1540,1083,'Daylight on unfolded iPhone Duo'],
  }[key]
  const loading = lazy ? 'loading="lazy"' : 'fetchpriority="high"'
  return '<span class="phone '+key+'"><span class="glass"><img src="art/'+key+'.webp" width="'+width+'" height="'+height+'" alt="'+alt+'" '+loading+'></span><span class="lens"></span><span class="phone-buttons"></span></span>'
}

function platforms() {
  return systems.map(([id,name,glyph,x64,arm64,command]) => {
    const target = (arch,label) => '<a href="'+download+'/web-sim-'+id+'-'+arch+'.zip" aria-label="Download '+name+' for '+label+' ('+arch+')">'+label+'<small>'+arch+'</small>'+icon('Download')+'</a>'
    return '<article id="'+id+'"><h3>'+icon(glyph)+name+'</h3>'+target('x64',x64)+target('arm64',arm64)+
      '<div class="run"><code translate="no">'+command+'</code><button type="button" aria-label="Copy '+name+' launch command" title="Copy command" class="icon-button">'+icon('Copy')+'</button></div></article>'
  }).join('')
}

async function assets() {
  const styles = await Promise.all(['base','sections','small','theme'].map(name=>read('site/'+name+'.css')))
  return {style:styles.join('\n'), client:await read('site/site.mjs')}
}

export async function renderSite(files) {
  const {style,client} = files || await assets()
  const html = await read('site/index.html')
  const theme = (await read('site/theme.js')).replaceAll('\r\n','\n').trim()
  const themeHash = createHash('sha256').update(theme).digest('base64')
  const fingerprint = data => createHash('sha256').update(data).digest('hex').slice(0,12)
  const vars = {repo,home,release,download,version,count:devices.length,downloads:platforms(),contours:contours(),sourceName,
    theme,themeHash,cssVersion:fingerprint(style),jsVersion:fingerprint(client)}
  const start = html.indexOf('id="devices"')
  return html.replace(/\{\{(\w+)(?::(\w+))?\}\}/g, (_,key,value,index) => {
    if (key==='icon') return icon(value)
    if (key==='device') return device(value,index>start)
    if (!Object.hasOwn(vars,key)) throw new Error('Unknown template variable '+key)
    return String(vars[key])
  })
}

const examples = 'web-sim-examples.zip', notices = 'THIRD-PARTY-NOTICES.txt'
async function released(downloads,fetchRemote) {
  const needed = ['SHA256SUMS',examples,notices]
  if (fetchRemote) {
    for (const file of needed) {
      const response = await fetch(download+'/'+file,{signal:AbortSignal.timeout(60000)})
      if (!response.ok) throw new Error('Cannot download '+file+' ('+response.status+')')
      await writeFile(join(downloads,file),new Uint8Array(await response.arrayBuffer()))
    }
  }
  const lines = (await readFile(join(downloads,'SHA256SUMS'),'utf8')).trim().split(/\r?\n/)
  const sums = new Map()
  for (const line of lines) {
    const match = /^([a-f0-9]{64})  ([A-Za-z0-9._-]+)$/.exec(line)
    if (!match || sums.has(match[2])) throw new Error('Invalid or duplicate release checksum')
    sums.set(match[2],match[1])
  }
  for (const name of [sourceName,...systems.flatMap(([key])=>['x64','arm64'].map(arch=>'web-sim-'+key+'-'+arch+'.zip'))]) {
    if (!sums.has(name)) throw new Error('Missing release asset '+name)
  }
  for (const file of [examples,notices]) {
    const digest = createHash('sha256').update(await readFile(join(downloads,file))).digest('hex')
    if (sums.get(file)!==digest) throw new Error('Release checksum mismatch for '+file)
  }
}

export async function buildPages(out,folder) {
  await mkdir(join(out,'fonts'),{recursive:true})
  await mkdir(join(out,'art'))
  const providers = [
    'node_modules/@fontsource-variable/inter/LICENSE',
    'node_modules/@fontsource-variable/jetbrains-mono/LICENSE',
    'node_modules/@fontsource/instrument-serif/LICENSE',
    'node_modules/lucide/LICENSE','node_modules/simple-icons/LICENSE.md',
  ]
  const credits = ['Web Sim — '+repo,await read('LICENSE'),'Site typography and icons']
  for (const file of providers) credits.push(file.split('/').at(-2),await read(file))
  credits.push(await readFile(join(folder,notices),'utf8'))
  const files = await assets()
  await Promise.all([
    writeFile(join(out,'index.html'),await renderSite(files)),
    writeFile(join(out,'web-sim.css'),files.style),
    writeFile(join(out,'.nojekyll'),''),
    writeFile(join(out,'notices.txt'),credits.join('\n\n')),
    writeFile(join(out,'web-sim.js'),files.client),
    copyFile(join(src,'art/social.png'),join(out,'social.png')),
    copyFile(join(root,'public/mark.svg'),join(out,'mark.svg')),
    copyFile(join(root,'node_modules/@fontsource/instrument-serif/files/instrument-serif-latin-400-italic.woff2'),join(out,'fonts/instrument.woff2')),
    ...['inter','jetbrains-mono'].map((font,i)=>copyFile(
      join(root,'node_modules/@fontsource-variable/'+font+'/files/'+font+'-latin-wght-normal.woff2'),join(out,'fonts',i?'mono.woff2':'inter.woff2'))),
    ...['iphone','dial','duo','ipad'].map(key=>copyFile(join(src,'art',key+'.webp'),join(out,'art',key+'.webp'))),
    buildGuest(join(out,'guest'),join(folder,examples)),
    buildStudio(join(out,'studio'),join(folder,examples),{icon,version,home}),
  ])
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const {values} = parseArgs({options:{downloads:{type:'string'},fetch:{type:'boolean'}}})
  if (values.fetch && values.downloads) throw new Error('Choose --fetch or --downloads DIR')
  const dist = join(root,'dist'), out=join(dist,'pages')
  await mkdir(dist,{recursive:true})
  const stage=await mkdtemp(join(dist,'.pages-'))
  try {
    const folder = values.fetch ? stage : resolve(values.downloads||join(dist,'v'+version))
    await released(folder,values.fetch)
    await buildPages(join(stage,'site'),folder)
    // Replace only an earlier site build, leaving desktop downloads alone.
    const exists = await access(out,constants.F_OK).then(()=>true,error=>{
      if (error.code!=='ENOENT') throw error
      return false
    })
    if (exists) {
      await access(join(out,'.nojekyll'))
      await rm(out,{recursive:true})
    }
    await rename(join(stage,'site'),out)
    console.log('Built Web Sim '+version+' Pages in '+out)
  } finally { await rm(stage,{recursive:true,force:true}) }
}
