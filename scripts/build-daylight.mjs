// Build an offline UIKit example with an ad-hoc signature using LLVM.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'
import { compileUIKit } from './build-uikit.mjs'
import { landscape } from '../examples/daylight/Landscapes.mjs'
import { icons } from '../examples/daylight/Icons.mjs'

const example = fileURLToPath(new URL('../examples/daylight/', import.meta.url))

export async function buildDaylight() {
  const app = {
    'Info.plist': await readFile(join(example, 'Info.plist')),
    Daylight: [await compileUIKit(join(example, 'Daylight.m')), { os: 3, attrs: 0o100755 << 16 }],
    ...icons(),
  }
  for (const name of ['Alpine', 'Harbor', 'Summit']) {
    app[name + '.png'] = [landscape(name), { level: 0 }]
  }
  return zipSync({ 'Payload/Daylight.app': app }, { mtime: new Date(2025, 0, 1) })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = resolve(process.argv[2] || '.work/Daylight.ipa')
  const bytes = await buildDaylight()
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, bytes)
  console.log('Built', file, '(' + bytes.length + ' bytes)')
}
