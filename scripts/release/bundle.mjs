import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { build } from 'esbuild'
import { buildBrowser } from '../build.mjs'
import { generate } from './notices.mjs'
import { finishExecutable, nodeVersion, prepareNode } from './targets.mjs'

export const host = (process.platform === 'win32' ? 'win' : process.platform) + '-' + process.arch
const staticFiles = ['auth/return.html', 'index.html', 'ios.wasm', 'lzfse.wasm', 'mark.svg']

export async function browserAssets(folder) {
  const assets = Object.fromEntries(staticFiles.map(name => ['public/' + name, resolve('public', name)]))
  for (const path of await buildBrowser(folder)) {
    const name = relative(folder, path).split(sep).join('/')
    if (isAbsolute(name) || !/^(?:fonts|ui)\//.test(name) || name.includes('..')) {
      throw new Error('Unexpected browser output ' + name)
    }
    assets['public/' + name] = resolve(path)
  }
  return assets
}

export async function prepareBundle(directory, {source=false, offline=false}={}) {
  const main = join(directory, 'web-sim.mjs')
  const notices = join(directory, 'THIRD-PARTY-NOTICES.txt')
  await mkdir(directory, {recursive:true})
  await generate({out:directory, nodeVersion, offline, source})
  // Some CommonJS dependencies use require() to reach Node builtins.
  // Never resolve optional modules from beside a downloaded executable.
  await build({
    entryPoints:['scripts/release/launcher.mjs'], bundle:true, outfile:main,
    platform:'node', target:'node26', format:'esm', legalComments:'eof',
    minify:true, logLevel:'warning',
    banner:{js:`import { createRequire, isBuiltin } from 'node:module';
const require = name => {
  if (!isBuiltin(name)) throw new Error('External modules are unavailable in Web Sim');
  return createRequire(import.meta.url)(name)
};`},
  })
  const assets = await browserAssets(join(directory, 'public'))
  assets.LICENSE = resolve('LICENSE')
  assets['THIRD-PARTY-NOTICES.txt'] = notices
  return {main, assets}
}

export async function makeExecutable(directory, bundle, target, output, settings = {}) {
  const builder = await prepareNode(host, settings)
  const executable = await prepareNode(target, settings)
  const file = join(directory, target + '.json')
  await writeFile(file, JSON.stringify({
    ...bundle, main:basename(bundle.main), mainFormat:'module', executable, output:resolve(output),
    disableExperimentalSEAWarning:true, execArgvExtension:'none',
    useCodeCache:false, useSnapshot:false,
  }, null, 2))
  execFileSync(builder, ['--build-sea', basename(file)], {
    cwd:directory,
    stdio:['ignore','ignore','inherit'], env:{...process.env,NODE_OPTIONS:''},
  })
  await finishExecutable(target, output, settings)
}
