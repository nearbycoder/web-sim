// Native build by default. Linux and macOS can also produce all six targets.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { zipSync } from 'fflate'
import { host, prepareBundle, makeExecutable } from './bundle.mjs'
import { targets } from './targets.mjs'
import { sourceName } from './notices-unicorn.mjs'
import { buildUIKit } from '../build-uikit.mjs'
import { buildDaylight } from '../build-daylight.mjs'

const {values} = parseArgs({options:{
  target:{type:'string'}, all:{type:'boolean'}, source:{type:'boolean'}, examples:{type:'boolean'},
  out:{type:'string'}, offline:{type:'boolean'}, help:{type:'boolean',short:'h'},
}})
if (values.help) {
  console.log('npm run package -- [--all | --target ' + targets.join('|') + '] [--examples] [--source] [--offline] [--out DIR]')
  process.exit(0)
}

const { version } = JSON.parse(await readFile('package.json','utf8'))
const out = resolve(values.out || 'dist/v' + version)
const selected = values.all ? targets : [values.target || host]
if ((values.all && values.target) || !targets.includes(host) || !selected.every(t => targets.includes(t)))
  throw new Error('Choose one supported --target or --all. See npm run package -- --help.')
const settings = {
  offline:values.offline || process.env.WEB_SIM_OFFLINE === '1',
  source:values.source || (values.all && process.platform === 'linux'),
}

// Writing each artifact in the destination and renaming it prevents
// interrupted builds from replacing a working ZIP with a partial file.
await mkdir(out, {recursive:true})
const stage = await mkdtemp(join(out, '.build-'))
const sums = new Map()
async function publish(name, data) {
  const tmp = join(stage, name + '.tmp')
  await writeFile(tmp, data)
  await rename(tmp, join(out, name))
  sums.set(name, createHash('sha256').update(data).digest('hex'))
  console.log('  ' + name + '  ' + (data.length / 1048576).toFixed(2) + ' MiB')
}

const mtime = new Date(2026, 0, 1)
function archive(files) {
  const items = {}
  for (const [name, data] of Object.entries(files)) {
    const mode = /^web-sim(\.exe)?$/.test(name) ? 0o100755 : 0o100644
    items[name] = [data, {os:3, attrs:mode << 16, mtime}]
  }
  return zipSync(items, {level:6})
}

async function exampleApps() {
  const samples = {'Tally.ipa':await buildUIKit(), 'Daylight.ipa':await buildDaylight()}
  for (const [name, ...options] of [
    ['Tally.apk'], ['FocusDial.apk','--dial'], ['LocalAlerts.apk','--notifications'], ['TouchLab.apk','--touch'],
  ]) {
    const file = join(stage, name)
    execFileSync('bash', ['scripts/build-apk.sh', ...options, file], {stdio:['ignore','ignore','inherit']})
    samples[name] = await readFile(file)
  }
  samples.LICENSE = await readFile('LICENSE')
  samples['README.txt'] = Buffer.from(`Drop one of these example apps into Web Sim. Each runs offline.

Tally.ipa        ARM64 UIKit counter
Daylight.ipa     ARM64 UIKit weather demo with three illustrated places
Tally.apk        Android Activity counter
FocusDial.apk    Android timer with a draggable dial
LocalAlerts.apk  Simulated notification permissions and delivery
TouchLab.apk     Android multi-touch input

Sources and instructions
https://github.com/nearbycoder/web-sim/tree/v${version}/examples
`)
  await publish('web-sim-examples.zip', archive(samples))
}

async function buildPlatform(bundle, target) {
  const exe = target.startsWith('win-') ? 'web-sim.exe' : 'web-sim'
  const name = 'web-sim-' + target.replace(/^win-/, 'windows-').replace(/^darwin-/, 'macos-') + '.zip'
  const folder = join(stage, target)
  const file = join(folder, exe)
  await mkdir(folder)
  console.log('Building ' + target)
  await makeExecutable(stage, bundle, target, file, settings)
  const bytes = await readFile(file)
  if (bytes.includes(Buffer.from(stage)) || bytes.includes(Buffer.from(process.cwd() + '/.work/')))
    throw new Error('Local build path in executable')
  const cmd = exe.endsWith('.exe') ? '.\\web-sim.exe' : './web-sim'
  const start = `Web Sim ${version}  •  ${target}

Extract this archive. Open a terminal in the extracted folder and run

  ${cmd}

Keep the terminal open while testing. Press Ctrl+C to stop.
Use a recent Chromium browser and only run builds you trust.
If the browser does not open, follow the printed loopback URL.

To test your own build, drop an APK or unencrypted ARM64 iOS device build
into the page. You can also pass the local path when starting Web Sim.

  ${cmd} "My App.apk"

In a second terminal, list browser tabs, inspect the app or take a screenshot.

  ${cmd} sessions
  ${cmd} inspect
  ${cmd} screenshot screen.png
  ${cmd} --help

Use the absolute executable path with arguments mcp and --serve for a
stdio MCP client. It will reuse an existing instance or start its own.

Guides and current compatibility
https://github.com/nearbycoder/web-sim/blob/v${version}/docs/desktop.md

Example apps, checksums and corresponding Unicorn.js source
https://github.com/nearbycoder/web-sim/releases/tag/v${version}

The executable includes the license texts. Run ${cmd} licenses to print them.
`
  await publish(name, archive({
    [exe]:bytes, LICENSE:await readFile('LICENSE'),
    'THIRD-PARTY-NOTICES.txt':await readFile(bundle.assets['THIRD-PARTY-NOTICES.txt']),
    'START-HERE.txt':Buffer.from(start),
  }))
}

try {
  console.log('Web Sim v' + version + '  →  ' + out)
  const bundle = await prepareBundle(stage, settings)
  if (values.examples) await exampleApps()
  for (const target of selected) await buildPlatform(bundle, target)
  if (settings.source) await publish(sourceName, await readFile(join(stage, sourceName)))
  await publish('THIRD-PARTY-NOTICES.txt', await readFile(bundle.assets['THIRD-PARTY-NOTICES.txt']))
  const manifest = [...sums.keys()].sort().map(name => sums.get(name) + '  ' + name + '\n').join('')
  await publish('SHA256SUMS', Buffer.from(manifest))
} finally {
  await rm(stage, {recursive:true, force:true})
}
