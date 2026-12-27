// Only the host selects this standalone JAR. Project imports cannot supply
// runtimes, signing material, bundle configuration or additional modules.
import { constants } from 'node:fs'
import { access, readFile, stat, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unzipSync, zipSync } from 'fflate'
import makeStudioBuildRunner from '../../runtime/wasm/studio-build-runner.mjs'

const runner = makeStudioBuildRunner({})
const installed = fileURLToPath(new URL('../../.work/studio/tools/bundletool.jar', import.meta.url))
const bundletool = resolve(process.env.STUDIO_BUNDLETOOL || installed)

export async function bundleAvailable() {
  try {
    await access(bundletool, constants.R_OK)
    return (await stat(bundletool)).isFile()
  } catch { return false }
}

// AAPT2 reports resolved Android namespaces and typed values, including
// escaped literals. A resource reference can vary across device profiles,
// so a release-only switch must be absent or a literal false.
export function checkReleaseManifest(tree) {
  const message = runner.release_manifest_error(String(tree))
  if (message) throw new Error(message)
}

export async function packageBundle({ dir, source, linked, dex, jvmRun, zipOptions, signal }) {
  const files = unzipSync(await readFile(linked, { signal }))
  const manifest = files['AndroidManifest.xml'], resources = files['resources.pb']
  const manifestSize = manifest?.length ?? 0, resourcesSize = resources?.length ?? 0
  if (!runner.bundle_archive_valid(manifestSize, resourcesSize))
    throw new Error(runner.bundle_archive_error(manifestSize, resourcesSize))
  const entries = Object.create(null)
  entries[runner.bundle_entry_target('AndroidManifest.xml', 1)] = manifest
  entries[runner.bundle_entry_target('resources.pb', 2)] = resources
  for (const [path, bytes] of Object.entries(files)) {
    const kind = runner.bundle_entry_kind(path)
    if (kind === 3) entries[runner.bundle_entry_target(path, kind)] = bytes
  }
  for (const [path, bytes] of Object.entries(dex)) {
    const target = runner.bundle_entry_target(path, 4)
    if (target) entries[target] = bytes
  }

  const module = join(dir, 'base.zip'), output = join(dir, 'unsigned.aab')
  await writeFile(module, zipSync(entries, zipOptions), { signal, mode: 0o600, flag: 'wx' })
  // The CLI treats commas as module separators, even in a checkout name.
  await jvmRun(['-jar', bundletool, 'build-bundle', '--modules=' + relative(source, module), '--output=' + output])
  await jvmRun(['-jar', bundletool, 'validate', '--bundle=' + output])
  return readFile(output, { signal })
}
