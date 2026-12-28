import { build } from 'esbuild'
import { unzipSync } from 'fflate'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unpackAPK } from '../../runtime/android/package.mjs'
import { unpackIPA } from '../../runtime/ios/package.mjs'
import { library } from '../../runtime/library.mjs'
import { workers } from '../browser-options.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const web = name => join(root, 'web', name)
const site = name => join(root, 'site', name)

function once(source, from, to) {
  const parts = source.split(from)
  if (parts.length !== 2) throw new Error('Expected one production binding for ' + from)
  return parts.join(to)
}

// Restrict substitutions to the entry points and exact imports of the two
// production engines. All substitutions are local to this esbuild invocation.
export const staticHost = (studio) => ({
  name: 'static-guest-host',
  setup(builder) {
    const offline = studio ? join(studio,'offline.ts') : site('guest-offline.ts')
    const ports = new Set(['storage.mjs', 'transport.mjs', 'file-picker', 'ios-auth', 'ios-webview'].map(web))
    if (studio) ports.delete(web('storage.mjs'))
    builder.onResolve({ filter: /^\./ }, ({ importer, path }) => {
      const destination = resolve(dirname(importer), path)
      if (ports.has(destination) && importer !== offline) return { path: offline }
      if (studio && (importer === web('ios.ts') || importer === resolve(studio,'../ui/simulator.ts')) &&
          destination === web('packages')) return { path: join(studio,'packages.ts') }
      if (studio && importer === web('import-worker.mjs') && destination === web('packages.ts')) return { path: offline }
      if (importer === web('ios.ts') && destination === web('packages')) return { path: site('guest-ios.ts') }
      // el() and describe() in dom.ts do not need the desktop shell.
      if (importer === web('dom.ts') && destination === web('presentation')) {
        return { path: web('presentation.ts'), sideEffects: false }
      }
    })
    if (studio) {
      builder.onLoad({filter:/[\\/]dex\.ts$/}, async ({path})=>{
        if (path!==web('dex.ts')) return
        const contents = once(await readFile(path,'utf8'), "online:true, dark:launch.dark, wifi:true, airplane:false",
          "online:false, dark:launch.dark, wifi:false, airplane:false")
        return {contents,loader:'ts'}
      })
      builder.onLoad({filter:/[\\/]packages\.ts$/}, async ({path})=>{
        if (path!==web('packages.ts')) return
        const contents = once(await readFile(path,'utf8'), "new Worker('/ui/import-worker.js',",
          "new Worker(new URL('./import-worker.js',import.meta.url),")
        return {contents,loader:'ts'}
      })
      builder.onLoad({filter:/[\\/]import-worker\.mjs$/}, async ({path})=>{
        if (path!==web('import-worker.mjs')) return
        const contents = once(await readFile(path,'utf8'), "fetch(library.lzfse_path())",
          "fetch('./lzfse.wasm',{mode:'same-origin',credentials:'omit',redirect:'error'})")
        return {contents,loader:'js'}
      })
    }
    builder.onLoad({ filter: /[\\/]ios\.ts$/ }, async ({ path }) => {
      if (path !== web('ios.ts')) return
      let contents = await readFile(path, 'utf8')
      contents = once(contents, "new Worker('/ui/ios-worker.js',", "new Worker(new URL('./ios-worker.js',import.meta.url),")
      // Only the pinned localProgram provider is available on Pages.
      contents = once(contents,
        "fetch('/api/ios/'+encodeURIComponent(id)+'/'+part,{headers:{'X-Web-Sim-Runtime':'ios'},cache:'no-store'})",
        "Promise.reject(new Error('Only local builds can run on this page.'))")
      return { contents, loader: 'ts' }
    })
    builder.onLoad({ filter: /[\\/]ios-worker\.mjs$/ }, async ({ path }) => {
      if (path !== web('ios-worker.mjs')) return
      let contents = await readFile(path, 'utf8')
      contents = once(contents, "importScripts('/ui/unicorn_aarch64.js')", "importScripts('./unicorn_aarch64.js')")
      contents = once(contents, "fetch('/ios.wasm')", "fetch('./ios.wasm',{mode:'same-origin',credentials:'omit',redirect:'error'})")
      return { contents, loader: 'js' }
    })
    builder.onLoad({ filter: /[\\/]android-native\.ts$/ }, async ({ path }) => {
      if (path !== web('android-native.ts')) return
      let contents = await readFile(path, 'utf8')
      contents = once(contents, "new Worker('/ui/android-native-worker.js',", "new Worker(new URL('./android-native-worker.js',import.meta.url),")
      return { contents, loader: 'ts' }
    })
    builder.onLoad({ filter: /[\\/]android-native-worker\.mjs$/ }, async ({ path }) => {
      if (path !== web('android-native-worker.mjs')) return
      let contents = await readFile(path, 'utf8')
      contents = once(contents, "importScripts('/ui/unicorn_aarch64.js')", "importScripts('./unicorn_aarch64.js')")
      return { contents, loader: 'js' }
    })
  },
})

export async function buildGuest(out, examples) {
  const samples = unzipSync(await readFile(examples), {
    filter: item => item.name === 'Daylight.ipa' || item.name === 'FocusDial.apk',
  })
  const ios = samples['Daylight.ipa'], android = samples['FocusDial.apk']
  if (!ios || !android) throw new Error('The examples ZIP must contain Daylight.ipa and FocusDial.apk.')
  const { app: daylight } = await unpackIPA(ios)
  const { app: focus } = await unpackAPK(android)
  if (daylight.bundle !== 'local.websim.daylight' || focus.bundle !== 'example.dial' ||
    focus.android?.internet !== false || focus.android.permissions.length) {
    throw new Error('Expected the two offline release examples.')
  }
  daylight.id = library.local_ios_prefix() + daylight.revision.slice(0, library.local_ios_length())
  const common = { ...workers, absWorkingDir: root, outdir: out, plugins: [staticHost(), ...workers.plugins] }
  await mkdir(out, { recursive: true })
  await Promise.all([
    build({ ...common, entryPoints: { player: site('guest.ts') }, format: 'esm', splitting: true,
      chunkNames: '[name]-[hash]', define: { DAYLIGHT_APP: JSON.stringify(daylight), FOCUS_APP: JSON.stringify(focus) } }),
    build({ ...common, entryPoints: [web('ios-worker.mjs'), web('android-native-worker.mjs')] }),
    writeFile(join(out, 'Daylight.ipa'), ios),
    writeFile(join(out, 'FocusDial.apk'), android),
    copyFile(join(root, 'public/ios.wasm'), join(out, 'ios.wasm')),
    copyFile(join(root, 'node_modules/@alexaltea/unicorn-js/dist/unicorn_aarch64.js'), join(out, 'unicorn_aarch64.js')),
  ])
}
