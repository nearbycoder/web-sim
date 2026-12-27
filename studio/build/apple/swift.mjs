import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import makeStudioBuildIos from '../../../runtime/wasm/studio-build-ios.mjs'

const iosCore = makeStudioBuildIos({})
const flagArgs = text => text ? text.split('\n') : []

const moduleOutputs = ['SwiftUI.o', 'SwiftUI.swiftmodule']

// Cache only our SwiftUI library. Compile it before writing project files, then
// publish a complete pair atomically. The guest compiler gets disposable copies.
async function prepareModule({ tools, root, apple, ui, dir, sdk, resources, flags, swiftc }) {
  const inputs = (await readdir(ui)).sort().filter(n => /\.(swift|h|modulemap)$/.test(n)).map(n => join(ui, n))
  inputs.push(join(apple, 'StudioStyles.swift'), join(apple, 'StudioStorage.swift'), join(apple, 'StudioNotes.swift'))
  const hash = createHash('sha256').update('studio-text-v1').update(JSON.stringify(flags))
  for (const file of inputs) hash.update(file).update(await readFile(file))
  for (const tool of [tools.swiftc, tools.sdk]) hash.update(tool).update(String((await stat(tool)).mtimeMs))
  const rootCache = join(root, '.work/studio/ios')
  const cache = join(rootCache, hash.digest('hex'))
  const destination = join(dir, '.swiftui')
  await mkdir(destination, { mode: 0o700 })
  async function copy(from, to) {
    for (const file of moduleOutputs) await copyFile(join(from, file), join(to, file))
  }
  try {
    await copy(cache, destination)
    return
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
  // Studio's vertical text field owns the uiText C entry point. Keep the
  // original Swift function for ordinary input in this private module only.
  // Neither the shared simulator nor any app source is rewritten.
  const runtime = inputs.indexOf(join(ui, 'Runtime.swift'))
  const entry = '@_cdecl("uiText")'
  const base = await readFile(inputs[runtime], 'utf8')
  if (base.split(entry).length !== 2) throw new Error('Unexpected SwiftUI text input interface.')
  inputs[runtime] = join(destination, 'Runtime.swift')
  await writeFile(inputs[runtime], base.replace(entry, ''), { flag: 'wx', mode: 0o600 })
  const sources = inputs.filter(path => path.endsWith('.swift'))
  await swiftc(flagArgs(iosCore.swift_module_args(sdk, resources, ui, sources.join('\n'))))
  await mkdir(rootCache, { recursive: true, mode: 0o700 })
  const temp = await mkdtemp(join(rootCache, 'building-'))
  try {
    await copy(destination, temp)
    await rename(temp, cache)
  } catch (e) {
    // Another build may have just published the same module.
    if (!['ENOTEMPTY', 'EEXIST'].includes(e.code)) throw e
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

export async function buildSwift({ dir, app, name, names, tools, root, apple, ui, compile, stage, warnings }) {
  const sdk = join(tools.sdk, 'WASI.sdk')
  const resources = join(tools.sdk, 'swift.xctoolchain/usr/lib')
  const flags = flagArgs(iosCore.swift_common_flags(sdk, resources, ui))
  const env = { PATH: dirname(tools.swiftc) + ':/usr/bin:/bin' }
  if (tools.compat) env.LD_LIBRARY_PATH = tools.compat
  const swiftc = args => compile(tools.swiftc, args, env)
  await prepareModule({ tools, root, apple, ui, dir, sdk, resources, flags, swiftc })
  await stage()
  // Swift considers two files with equal basenames to be a duplicate even
  // when they are in different folders. Leave Preview.swift free for apps.
  await copyFile(join(apple, 'Preview.swift'), join(dir, '.swiftui/.entry.swift'))
  await swiftc(flagArgs(iosCore.swift_app_args(sdk, resources, ui, tools.wasmLD, names.join('\n'))))
  const bytes = await readFile(join(dir, '.swiftui/app.wasm'))
  const revision = createHash('sha256').update(bytes).digest('hex')
  const manifest = {
    id: 'studio-' + revision.slice(0, 24), title: app.name, version: '1.0', bundle: app.id, source: 'Studio',
    engine: 'Swift', platforms: ['ios'], targets: ['ios'], files: ['app.wasm'], hashes: { 'app.wasm': revision }, revision,
  }
  return { bytes, filename: name + '.wasm', format: 'wasm', manifest, warnings }
}
