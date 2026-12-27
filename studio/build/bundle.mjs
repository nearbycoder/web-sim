// Only the host selects this standalone JAR. Project imports cannot supply
// runtimes, signing material, bundle configuration or additional modules.
import { constants } from 'node:fs'
import { access, readFile, stat, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unzipSync, zipSync } from 'fflate'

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
  let application = false, line = 1
  const fail = message => { throw new Error(`AndroidManifest.xml:${line}: error: ${message}`) }
  for (const row of tree.split('\n')) {
    const element = /^\s*E: ([\w.-]+) \(line=(\d+)\)/.exec(row)
    if (element) {
      line = Number(element[2])
      if (element[1] === 'application') application = true
      if (element[1] === 'instrumentation') fail('Remove test instrumentation from the release manifest.')
    }
    const flag = /^\s*A: http:\/\/schemas\.android\.com\/apk\/res\/android:(debuggable|testOnly|shell)(?:\(0x[\da-f]+\))?=(\S+)/i.exec(row)
    if (flag && flag[2] !== 'false')
      fail(`Remove android:${flag[1]} or set it to false for an unsigned release App Bundle.`)
  }
  if (!application) fail('AAPT2 could not verify the release application element.')
}

export async function packageBundle({ dir, source, linked, dex, jvmRun, zipOptions, signal }) {
  const files = unzipSync(await readFile(linked, { signal }))
  if (!files['AndroidManifest.xml']?.length || !files['resources.pb']?.length)
    throw new Error('AAPT2 did not produce the required protobuf manifest and resources.')
  const entries = Object.create(null)
  entries['manifest/AndroidManifest.xml'] = files['AndroidManifest.xml']
  entries['resources.pb'] = files['resources.pb']
  for (const [path, bytes] of Object.entries(files)) {
    if (path.startsWith('res/')) entries[path] = bytes
  }
  for (const [path, bytes] of Object.entries(dex)) entries['dex/' + path] = bytes

  const module = join(dir, 'base.zip'), output = join(dir, 'unsigned.aab')
  await writeFile(module, zipSync(entries, zipOptions), { signal, mode: 0o600, flag: 'wx' })
  // The CLI treats commas as module separators, even in a checkout name.
  await jvmRun(['-jar', bundletool, 'build-bundle', '--modules=' + relative(source, module), '--output=' + output])
  await jvmRun(['-jar', bundletool, 'validate', '--bundle=' + output])
  return readFile(output, { signal })
}
