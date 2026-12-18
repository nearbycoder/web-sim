// Build an ordinary iOS ARM64 Mach-O, with no host SDK, signing identity,
// simulator-specific imports or runtime code linked into the application.
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'
import { encode } from 'fast-png'

const example = fileURLToPath(new URL('../examples/uikit/', import.meta.url))

function tallyIcon() {
  const size = 180, data = new Uint8Array(size * size * 4)
  // Four upright marks and a diagonal fifth stroke, with rounded ends.
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const distance = Math.min(...[48, 76, 104, 132].map(cx =>
      Math.hypot(cx - x, Math.max(0, Math.abs(90 - y) - 47))))
    const t = Math.min(1, Math.max(0, ((x - 29) * 122 + (y - 125) * -70) / (122 ** 2 + 70 ** 2)))
    const cross = Math.hypot(x - 29 - t * 122, y - 125 + t * 70)
    const color = cross < 7 ? [184, 250, 199] : distance < 7 ? [255, 255, 255] : [5, 117, 89]
    data.set([...color, 255], (y * size + x) * 4)
  }
  return encode({width:size, height:size, data, channels:4})
}

export async function compileUIKit(file,{debug=false}={}) {
  const source=resolve(file), name=basename(source,'.m')
  const dir = await mkdtemp(join(tmpdir(), 'web-sim-uikit-'))
  try {
    execFileSync('clang', ['-target', 'arm64-apple-ios16', debug?'-O0':'-Oz', '-fobjc-arc',
      '-nostdinc', '-I', example, '-c', source, '-o', name+'.o'], {cwd:dir})
    execFileSync('ld64.lld', ['-arch', 'arm64', '-platform_version', 'ios', '16', '16',
      '-fixup_chains', '-adhoc_codesign', '-undefined', 'dynamic_lookup', '-o', name, name+'.o'], {cwd:dir})
    return await readFile(join(dir, name))
  } finally {
    await rm(dir, {recursive:true, force:true})
  }
}

export async function buildUIKit() {
  const binary = await compileUIKit(join(example, 'Tally.m'))
  return zipSync({
    'Payload/Tally.app/Info.plist': await readFile(join(example, 'Info.plist')),
    'Payload/Tally.app/Tally': [binary, {os:3, attrs:0o100755 << 16}],
    'Payload/Tally.app/AppIcon.png': tallyIcon(),
  }, {mtime:new Date(2025, 0, 1)})
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = resolve(process.argv[2] || '.work/Tally.ipa')
  const bytes = await buildUIKit()
  await mkdir(dirname(file), {recursive:true})
  await writeFile(file, bytes)
  console.log('Built', file, '(' + bytes.length + ' bytes)')
}
