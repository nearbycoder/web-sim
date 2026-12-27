import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, extname, join, relative, resolve } from 'node:path'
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
  const [client,tools]=await Promise.all([read('site/site.mjs'),read('site/site-tools.js')])
  return {style:styles.join('\n'), client, tools}
}

export const SITE_BUDGETS = Object.freeze({
  html: 128 * 1024,
  css: 128 * 1024,
  jsChunk: 8 * 1024 * 1024,
  jsTotal: 40 * 1024 * 1024,
  total: 52 * 1024 * 1024,
})

function bytesLabel(bytes) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KiB'
  return (bytes / 1024 / 1024).toFixed(2) + ' MiB'
}

export function extractLocalReferences(html) {
  const references = []
  const pattern = /\b(?:href|src|poster)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi
  for (const match of String(html).matchAll(pattern)) {
    const value = (match[1] ?? match[2] ?? '').trim()
    if (!value || value.startsWith('#') || value.startsWith('?') || value.startsWith('//')) continue
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) continue
    if (value.includes('{{')) continue
    const path = value.split(/[?#]/)[0].trim()
    if (!path) continue
    if (!references.includes(path)) references.push(path)
  }
  return references
}

async function htmlFilesUnder(dir) {
  const found = []
  async function walk(current) {
    const entries = await readdir(current, { withFileTypes: true })
    for (const entry of entries) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (entry.isFile() && /\.html?$/i.test(entry.name)) found.push(path)
    }
  }
  await walk(dir)
  return found.sort()
}

export async function verifyLocalReferences(directory, options = {}) {
  const base = resolve(directory)
  const files = options.htmlFiles
    ? options.htmlFiles.map(file => resolve(base, file))
    : await htmlFilesUnder(base)
  const checked = []
  const missing = []
  for (const absolute of files) {
    const html = await readFile(absolute, 'utf8')
    for (const ref of extractLocalReferences(html)) {
      const clean = ref.split(/[?#]/)[0]
      const target = clean.startsWith('/')
        ? resolve(base, clean.slice(1))
        : resolve(dirname(absolute), clean)
      let final = target
      try {
        const info = await stat(final)
        if (info.isDirectory()) final = join(final, 'index.html')
        await access(final, constants.F_OK)
        checked.push({ from: relative(base, absolute).replaceAll('\\', '/'), ref, target: relative(base, final).replaceAll('\\', '/') })
      } catch {
        missing.push({ from: relative(base, absolute).replaceAll('\\', '/'), ref, target: relative(base, final).replaceAll('\\', '/') })
      }
    }
  }
  if (missing.length && options.throwOnMissing !== false) {
    const list = missing.map(item => item.from + ' -> ' + item.ref).join(', ')
    throw new Error('Broken local references in generated HTML: ' + list)
  }
  return { checked, missing, files: files.map(file => relative(base, file).replaceAll('\\', '/')) }
}

export async function collectFileSizes(directory, prefix = '') {
  const base = resolve(directory)
  const files = []
  async function walk(current) {
    const entries = await readdir(current, { withFileTypes: true })
    for (const entry of entries) {
      const absolute = join(current, entry.name)
      if (entry.isDirectory()) await walk(absolute)
      else if (entry.isFile()) {
        const info = await stat(absolute)
        files.push({
          path: (prefix ? prefix + '/' : '') + relative(base, absolute).replaceAll('\\', '/'),
          bytes: info.size,
        })
      }
    }
  }
  await walk(base)
  return files.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path))
}

function categoryFor(path) {
  const extension = extname(path).toLowerCase()
  if (extension === '.html' || extension === '.htm') return 'html'
  if (extension === '.css') return 'css'
  if (extension === '.js' || extension === '.mjs') return 'js'
  if (extension === '.woff2' || extension === '.woff' || extension === '.ttf') return 'fonts'
  if (['.webp', '.png', '.jpg', '.jpeg', '.svg', '.ico'].includes(extension)) return 'images'
  if (['.zip', '.apk', '.ipa', '.wasm'].includes(extension)) return 'archives'
  return 'other'
}

export function checkSizeBudgets(files, budgets = SITE_BUDGETS) {
  const violations = []
  const categories = { html: 0, css: 0, js: 0, fonts: 0, images: 0, archives: 0, other: 0 }
  let total = 0
  let jsTotal = 0
  for (const file of files) {
    const category = categoryFor(file.path)
    categories[category] += file.bytes
    total += file.bytes
    if (category === 'js') {
      jsTotal += file.bytes
      if (file.bytes > budgets.jsChunk) {
        violations.push(file.path + ' is ' + bytesLabel(file.bytes) + ', over the ' + bytesLabel(budgets.jsChunk) + ' per-chunk budget')
      }
    }
    if (category === 'html' && file.bytes > budgets.html) {
      violations.push(file.path + ' is ' + bytesLabel(file.bytes) + ', over the ' + bytesLabel(budgets.html) + ' HTML budget')
    }
    if (category === 'css' && file.bytes > budgets.css) {
      violations.push(file.path + ' is ' + bytesLabel(file.bytes) + ', over the ' + bytesLabel(budgets.css) + ' CSS budget')
    }
  }
  if (jsTotal > budgets.jsTotal) violations.push('JavaScript total is ' + bytesLabel(jsTotal) + ', over the ' + bytesLabel(budgets.jsTotal) + ' budget')
  if (total > budgets.total) violations.push('Static artifact total is ' + bytesLabel(total) + ', over the ' + bytesLabel(budgets.total) + ' budget')
  return { categories, jsTotal, total, violations }
}

export function summarizeFileSizes(files, budgets = SITE_BUDGETS) {
  const sorted = [...files].sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path))
  const budgetsResult = checkSizeBudgets(sorted, budgets)
  const chunks = sorted.filter(file => ['html', 'css', 'js'].includes(categoryFor(file.path)))
  return { ...budgetsResult, files: sorted, chunks }
}

export function formatSizeReport(summary) {
  const lines = ['Static build size summary:']
  for (const chunk of summary.chunks) {
    const label = chunk.path.padEnd(52)
    lines.push('  ' + label + ' ' + bytesLabel(chunk.bytes).padStart(10))
  }
  const categories = summary.categories
  lines.push('  ' + 'HTML'.padEnd(52) + ' ' + bytesLabel(categories.html).padStart(10))
  lines.push('  ' + 'CSS'.padEnd(52) + ' ' + bytesLabel(categories.css).padStart(10))
  lines.push('  ' + 'JavaScript'.padEnd(52) + ' ' + bytesLabel(categories.js).padStart(10))
  lines.push('  ' + 'Fonts / images / archives / other'.padEnd(52) + ' ' + bytesLabel(categories.fonts + categories.images + categories.archives + categories.other).padStart(10))
  lines.push('  ' + 'Total'.padEnd(52) + ' ' + bytesLabel(summary.total).padStart(10))
  if (summary.violations.length) {
    lines.push('Size budget violations:')
    for (const violation of summary.violations) lines.push('  - ' + violation)
  }
  return lines.join('\n')
}

export async function inspectStaticBuild(directory, options = {}) {
  const files = await collectFileSizes(directory)
  const summary = summarizeFileSizes(files, options.budgets ?? SITE_BUDGETS)
  const links = await verifyLocalReferences(directory, { throwOnMissing: options.throwOnMissing })
  if (summary.violations.length && options.throwOnBudget !== false) {
    throw new Error('Static build size budget exceeded:\n' + summary.violations.join('\n'))
  }
  return { ...summary, links, report: formatSizeReport(summary) }
}

export async function renderSite(files) {
  const {style,client,tools=''} = files || await assets()
  const html = await read('site/index.html')
  const theme = (await read('site/theme.js')).replaceAll('\r\n','\n').trim()
  const themeHash = createHash('sha256').update(theme).digest('base64')
  const fingerprint = data => createHash('sha256').update(data).digest('hex').slice(0,12)
  const vars = {repo,home,release,download,version,count:devices.length,downloads:platforms(),contours:contours(),sourceName,
    theme,themeHash,cssVersion:fingerprint(style),jsVersion:fingerprint(client+tools)}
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
    writeFile(join(out,'site-tools.js'),files.tools),
    copyFile(join(src,'art/social.png'),join(out,'social.png')),
    copyFile(join(root,'public/mark.svg'),join(out,'mark.svg')),
    copyFile(join(root,'node_modules/@fontsource/instrument-serif/files/instrument-serif-latin-400-italic.woff2'),join(out,'fonts/instrument.woff2')),
    ...['inter','jetbrains-mono'].map((font,i)=>copyFile(
      join(root,'node_modules/@fontsource-variable/'+font+'/files/'+font+'-latin-wght-normal.woff2'),join(out,'fonts',i?'mono.woff2':'inter.woff2'))),
    ...['iphone','dial','duo','ipad'].map(key=>copyFile(join(src,'art',key+'.webp'),join(out,'art',key+'.webp'))),
    buildGuest(join(out,'guest'),join(folder,examples)),
    buildStudio(join(out,'studio'),join(folder,examples),{icon,version,home}),
  ])
  await verifyLocalReferences(out)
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
    const report = await inspectStaticBuild(join(stage,'site'))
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
    console.log(report.report)
    console.log('Built Web Sim '+version+' Pages in '+out)
  } finally { await rm(stage,{recursive:true,force:true}) }
}
