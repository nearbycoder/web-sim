// The npm tarball lacks the JS/Wasm build inputs. Pin all source trees,
// including both gitlinks. See docs/third-party.md for verification commands.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'fflate'

const name = '@alexaltea/unicorn-js'
const version = '2.1.4'
const directory = 'unicorn-js-' + version
export const sourceName = directory + '-source.tar.gz'
const npmHead = '560284c59c11c8d6c94d537f4354339f069ddcdf'
const tree = 'a228bab5cf114db215c5474c3792542fd7d107a3'
const integrity = 'sha512-UAml23tgHyXEuP2A7Y50qDCNYMIRHJobsjlhetPRrtH+PXg0+BNAyvPQEKoCd+VHAF1nDfPHE4yJCqSLVtOrXA=='
const umd = 'b497aa99d973f0a5eb27fe7e14e8d32f76298bf6cc6008f9035c4a8d8b91cb37'

// SHA-256 of uncompressed git archive output, independently checked against
// each repository. Use the reachable release commit with npm's exact tree.
const sources = [
  ['.', 'AlexAltea/unicorn.js', 'fdfcc4fd5e7d4ceeebe6b4d65b19eea4aa655e5d',
    '8a620cb1b332d1ebfcd08ed58fa8ce9f275e625c549cbc626a1fae06d774e0d6'],
  ['unicorn', 'unicorn-engine/unicorn', '8028ec436f2d9376525352dd38ed9ed6b9f6be10',
    'f61b3872fef1cae69198f5180ea30a62d6a99811acb46ecc9e7f735d2cd33731'],
  ['unicorn/docs/Unicorn_Engine_Documentation', 'kabeor/Unicorn-Engine-Documentation',
    'db5434ad4e40c6657766aa6a54eafd92af38192e',
    'a8fe20155143c0e10ed18e086aac8b0df2f75611aa33b243e6b76c7b7815245c'],
]

export function verifyProvider(root, packages) {
  const pkg = packages['node_modules/' + name]
  if (pkg?.version !== version || pkg.integrity !== integrity || pkg.license !== 'GPL-2.0')
    throw new Error('Unreviewed Unicorn.js package. Update its corresponding source and notices.')
  const provider = readFileSync(join(root, 'node_modules', name, 'dist/unicorn_aarch64.js'))
  if (createHash('sha256').update(provider).digest('hex') !== umd)
    throw new Error('The installed ARM64 provider differs from the verified npm release.')
}

const provenance = [
  name + '@' + version + ' (GPL-2.0)',
  'The iOS worker loads the unmodified ARM64 UMD file, including its embedded Wasm.',
  'Corresponding source is available beside the executables as ' + sourceName + '.',
  'https://registry.npmjs.org/@alexaltea%2funicorn-js/' + version,
  'npm gitHead  ' + npmHead,
  'npm integrity  ' + integrity,
  'SHA-256  ' + umd + '  dist/unicorn_aarch64.js',
  'The npm commit and the v' + version + ' tag share Git tree ' + tree + '.',
  ...sources.map(([path, repo, commit]) => path + '  https://github.com/' + repo + '/tree/' + commit),
].join('\n')

const buildNote = [
  provenance, '',
  'Build from this directory on Linux with Python 3, Git, Bash, CMake, Make',
  'and the activated Emscripten SDK 5.0.7. Both submodules are already here.',
  'The upstream build.py applies its patches to the local engine sources.',
  'Use a fresh extraction for each build. No npm install is needed.', '',
  '  GIT_CEILING_DIRECTORIES="$PWD" CFLAGS="-ffile-prefix-map=$PWD=/home/alexandro/Projects/unicorn.js" python3 build.py aarch64',
  '  sha256sum dist/unicorn_aarch64.js', '',
  'The prefix map reproduces the __FILE__ strings embedded in the npm artifact.',
  'It does not write to the mapped directory. Web Sim copies this file unchanged',
  'to public/ui/unicorn_aarch64.js. See LICENSE and unicorn/COPYING for GPLv2.',
  'Unrelated browser demos, the VB screenshot and two prebuilt x86 regression',
  'test binaries are omitted. All build inputs and original terms are retained.', '',
].join('\n')

function engineNotices(dir) {
  const read = file => readFileSync(join(dir, file), 'utf8')
  const terms = [provenance, read('src/unicorn-wrapper.js').split('*/', 1)[0] + '*/']
  for (const file of ['AUTHORS.TXT', 'CREDITS.TXT', 'COPYING', 'COPYING.LGPL2', 'COPYING_GLIB',
    'qemu/LICENSE', 'qemu/COPYING.LIB']) {
    terms.push('unicorn/' + file + '\n\n' + read('unicorn/' + file))
  }

  // QEMU's top-level GPL text does not replace the BSD/MIT and SoftFloat
  // notices in individual files, including the TCI files added by the port.
  const headers = new Map()
  for (const base of ['externals', 'unicorn/qemu']) {
    const paths = readdirSync(join(dir, base), { recursive: true }).map(file => file.replaceAll('\\', '/'))
    for (const file of paths.sort()) {
      if (!/\.[ch]$/.test(file)) continue
      const path = base + '/' + file
      for (const [comment] of read(path).matchAll(/\/\*[\s\S]*?\*\//g)) {
        if (!/permission is hereby|redistribution and use|redistributions in binary|this software is distributed as is, for free|permission to use, copy/i.test(comment)) continue
        if (!headers.has(comment)) headers.set(comment, [])
        headers.get(comment).push(path)
      }
    }
  }
  terms.push('QEMU includes a derivative of John R. Hauser’s SoftFloat Release 2a.')
  for (const [text, paths] of headers) terms.push(paths.join('\n') + '\n\n' + text)
  return terms.join('\n\n')
}

function tar(args, cwd, input) {
  const env = { ...process.env, LC_ALL: 'C' }
  delete env.TAR_OPTIONS
  return execFileSync('tar', args, { cwd, env, input, maxBuffer: 64 * 1024 * 1024 })
}

export async function unicorn({ root, scratch, download, source }) {
  const archives = await Promise.all(sources.slice(0, source ? 3 : 2).map(([, repo, commit, hash]) =>
    download('https://codeload.github.com/' + repo + '/tar.gz/' + commit, hash, true)))
  const work = mkdtempSync(join(scratch, 'unicorn-'))
  const dir = join(work, directory)
  try {
    // Extract only digest-checked upstream archives into a new, private tree.
    for (const [i, bytes] of archives.entries()) {
      const dest = join(dir, sources[i][0])
      mkdirSync(dest, { recursive: true })
      tar(['-xf', '-', '--strip-components=1'], dest, bytes)
    }
    for (const file of ['package.json', 'LICENSE', 'README.md']) {
      if (!readFileSync(join(dir, file)).equals(readFileSync(join(root, 'node_modules', name, file))))
        throw new Error('Unicorn.js source does not match the installed ' + file)
    }
    const notices = engineNotices(dir)
    if (!source) return { notices }
    for (const file of ['demos', 'demo.html', 'index.html', 'unicorn/bindings/vb6/screenshot.png',
      'unicorn/tests/regress/x86_self_modifying.elf', 'unicorn/tests/regress/x86_vex']) {
      rmSync(join(dir, file), { recursive: true })
    }
    writeFileSync(join(dir, 'BUILD-WEB-SIM.txt'), buildNote, { flag: 'wx' })
    // Linux release job. Normalize owner, time, ordering and umask, keeping
    // executable bits. No checkout, Git metadata, local apps or build output.
    const raw = tar(['--create', '--format=gnu', '--sort=name', '--mtime=@0', '--owner=0',
      '--group=0', '--numeric-owner', '--mode=u+rwX,go+rX,go-w', '--file=-', directory], work)
    return { notices, archive: gzipSync(raw, { level: 9, mtime: 0 }) }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
