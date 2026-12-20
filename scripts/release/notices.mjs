// Run after npm ci. The ordinary build and the Linux --source job produce
// identical notices. See docs/third-party.md for the release procedure.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { sourceName, unicorn, verifyProvider } from './notices-unicorn.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const scratch = join(root, '.work/oss-notices')
const read = path => readFileSync(join(root, path), 'utf8')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const raw = 'https://raw.githubusercontent.com/'
const nodeLicenses = {
  '26.15.1': '1566d3e45ef9276ddbf693d9eb7e4fa60d25261c13f9feebb800158294d88cc8',
  '26.10.0': '6b85ee1983d01fa2cdcdd5d1a3053c6221fae41d6a54e43b416bf35969fc4128',
}

function write(path, bytes) {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = path + '.' + randomUUID()
  try {
    writeFileSync(tmp, bytes, { flag: 'wx' })
    renameSync(tmp, path)
  } finally {
    rmSync(tmp, { force: true })
  }
}

// Cache verified, decompressed bytes by digest. Recheck every read, including
// offline builds. A download error or integrity mismatch stops the release.
export function cachedDownloads(cache, offline = false) {
  const pending = new Map()
  async function get(url, digest, compressed) {
    const file = join(cache, digest)
    const cached = existsSync(file)
    let bytes
    if (cached) {
      bytes = readFileSync(file)
    } else {
      if (offline) throw new Error('Offline cache miss for ' + url)
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const response = await fetch(url, { signal: AbortSignal.timeout(60000) })
          if (!response.ok) throw new Error('HTTP ' + response.status)
          bytes = Buffer.from(await response.arrayBuffer())
          break
        } catch (cause) {
          if (attempt === 3) throw new Error('Cannot download ' + url, { cause })
          await new Promise(done => setTimeout(done, attempt * 1000))
        }
      }
      if (compressed) bytes = gunzipSync(bytes, { maxOutputLength: 64 * 1024 * 1024 })
    }
    if (sha256(bytes) !== digest) throw new Error('SHA-256 mismatch for ' + (cached ? file : url))
    if (!cached) write(file, bytes)
    return bytes
  }
  return (url, digest, compressed = false) => {
    if (!pending.has(digest)) pending.set(digest, get(url, digest, compressed))
    return pending.get(digest)
  }
}

// These five npm archives omit the monorepo LICENSE. Use the exact gitHead
// recorded by npm for each version, including the different 2025 attribution.
const plist = {
  '1.1.0': ['c300f9fa63b3bba2f9ec3e246ef03b9c06b10027', '207845b8b75afa533678c5bf6db8dd9fe1f1d56840044e962a9c22b29b42bba2'],
  '1.1.1': ['373d357c55e6f60d5ff87f68c3270eb2db359c9e', '11632efa9014e688e4bb2b9b99f45286707e93be15ec9d814f8bc74bc6a66146'],
}
const plistPackages = new Set(['@plist/binary.parse@1.1.0', '@plist/common@1.1.0',
  '@plist/openstep.parse@1.1.1', '@plist/parse@1.1.0', '@plist/xml.parse@1.1.0'])

function embedded(file, keyword) {
  const comment = read(file).match(/\/\*[\s\S]*?\*\//g)?.find(s => s.includes(keyword))
  if (!comment) throw new Error('Missing embedded notice in ' + file)
  return comment
}

// Git checkouts and the npm LZFSE tarball differ in trailing whitespace.
function localTerms(file, hash) {
  const text = read(file).replaceAll('\r\n', '\n').replace(/[ \t]+$/gm, '').trimEnd() + '\n'
  if (sha256(text) !== hash) throw new Error('Review changed upstream terms in ' + file)
  return text
}

export async function packageNotices(packages, download) {
  const notices = new Map()
  // Include the entire production lockfile closure, even tree-shaken code.
  // Keep nested versions, and collapse only identical package notices.
  for (const path of Object.keys(packages).sort()) {
    const { dev, version, license } = packages[path]
    if (!path || dev) continue
    const [prefix, ...names] = ('/' + path).split('/node_modules/')
    if (prefix || !names.every(part => /^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(part)))
      throw new Error('Unexpected lockfile path ' + path)
    const name = names.at(-1)
    const id = name + '@' + version
    const pkg = JSON.parse(read(path + '/package.json'))
    if (pkg.name !== name || pkg.version !== version || !license || pkg.license !== license)
      throw new Error('Installed package differs from package-lock.json for ' + id + '. Run npm ci.')
    const files = readdirSync(join(root, path), { withFileTypes: true })
      .filter(entry => entry.isFile() && /^(licen[sc]e|unlicense|copying|copyright|notice)(?:[.-].*)?$/i.test(entry.name))
      .map(entry => entry.name).sort()
    const texts = files.map(file => {
      const text = read(path + '/' + file)
      if (!text.trim()) throw new Error('Empty ' + file + ' for ' + id)
      return file + '\n\n' + text
    })
    if (plistPackages.has(id)) {
      const [commit, hash] = plist[version]
      const url = raw + 'mat-sz/plist/' + commit + '/LICENSE'
      texts.push(url + '\n\n' + await download(url, hash))
    } else if (!files.some(file => /^(licen[sc]e|unlicense|copying)/i.test(file))) {
      throw new Error('No license text for ' + id + '. Review its upstream terms before shipping.')
    }
    if (name === 'jpeg-js') {
      texts.push('lib/encoder.js (the browser build supplies Uint8Array as Buffer)\n' +
        embedded(path + '/lib/encoder.js', 'Adobe Systems Incorporated'))
      texts.push('lib/decoder.js\n' + embedded(path + '/lib/decoder.js', 'Copyright 2011 notmasteryet'))
    }
    if (name === 'tough-cookie') texts.push(embedded(path + '/dist/index.js', 'Salesforce.com'))
    if (name === '@sqlite.org/sqlite-wasm') {
      texts.push(embedded(path + '/dist/node.mjs', 'LICENSE for the sqlite3'))
      texts.push(embedded(path + '/dist/node.mjs', 'Emscripten SDK: 6.0.13'))
    }
    const text = [id + '  (' + license + ')', ...texts].join('\n\n')
    if (notices.has(id) && notices.get(id) !== text) throw new Error('Conflicting notices for ' + id)
    notices.set(id, text)
  }
  return [...notices.keys()].sort().map(id => notices.get(id))
}

const psl = '52389f110536e0a394bb64e93ed532183506f2da'
const wasi = 'WebAssembly/wasi-libc/2fc32bc81b9f07f8d9525edea59bfbaf760c06d6/'
const additional = [
  ['Public Suffix List data used by tldts@7.6.9 (Mozilla Public License 2.0)\n' +
    'List source https://github.com/publicsuffix/list/blob/' + psl + '/public_suffix_list.dat\n' +
    'Generator and trie https://github.com/remusao/tldts/tree/597457f250c01dbc8781b73a5802402139433b28',
    'publicsuffix/list/' + psl + '/LICENSE', '66a3107d5ad6a058aab753eaac2047ccb2ed0e39465dd0fe5844da3e300d5172'],
  ['Emscripten runtime (identical terms in 5.0.7 and 6.0.13)',
    'emscripten-core/emscripten/5.0.7/LICENSE', '620a78084fc7ca97c0b5dea9abf891f3ffcadfdbf305276f099c9c4e12fc1d86'],
  ['musl libc in Emscripten 5.0.7 and wasi-libc (wasi-sdk-31)',
    'emscripten-core/emscripten/5.0.7/system/lib/libc/musl/COPYRIGHT', 'f9bc4423732350eb0b3f7ed7e91d530298476f8fec0c6c427a1c04ade22655af'],
  ['musl libc in Emscripten 6.0.13',
    'emscripten-core/emscripten/6.0.13/system/lib/libc/musl/COPYRIGHT', 'b870108ec5e7790e9f9919064f1b9421d62d5f9b0e6c230c6adf7ea2da62e97b'],
  ['WASI libc for the LZFSE decoder (wasi-sdk-31)', wasi + 'LICENSE',
    '2711a8b5a5cdfef0e639f96c1aca12ae23d7d64a02d0507f1bdf14d2b27bbc3a'],
  ['WASI libc, MIT option', wasi + 'LICENSE-MIT',
    '23f18e03dc49df91622fe2a76176497404e46ced8a715d9d2b67a7446571cca3'],
]

export async function generate({ out, nodeVersion = process.version, offline, source }) {
  const target = nodeVersion.replace(/^v/, '')
  if (!Object.hasOwn(nodeLicenses, target))
    throw new Error('Unverified Node.js version ' + nodeVersion + '. Pin its official LICENSE first.')
  const { packages } = JSON.parse(read('package-lock.json'))
  verifyProvider(root, packages)
  if (packages['node_modules/tldts']?.version !== '7.6.9' ||
      sha256(read('node_modules/tldts/src/data/trie.ts')) !== '297f271f8706bf1923e721fe883c2c204f9a9769272aae803e9b8e19d5708bc8')
    throw new Error('Review the tldts Public Suffix List source revision.')
  mkdirSync(scratch, { recursive: true })
  const download = cachedDownloads(join(scratch, 'cache'), offline)
  const esbuild = packages['node_modules/esbuild'].version
  const remote = [['Node.js v' + target + ' and bundled components',
    'nodejs/node/v' + target + '/LICENSE', nodeLicenses[target]],
    ['JavaScript helpers emitted by esbuild@' + esbuild, 'evanw/esbuild/v' + esbuild + '/LICENSE.md',
      'b40ec5baec7bb34fa5b1c09521fa3cd52d5fad7adafed74932a2010d3612a681'], ...additional]
  const [provider, npm, terms] = await Promise.all([
    unicorn({ root, scratch, download, source }),
    packageNotices(packages, download),
    Promise.all(remote.map(async ([title, path, hash]) =>
      title + '\n' + raw + path + '\n\n' + await download(raw + path, hash))),
  ])
  const sections = [
    'Web Sim third-party notices\n\n' +
    'These notices accompany the browser UI, server, agent and Node.js runtime.\n' +
    'The npm inventory includes the full production dependency graph. Some code\n' +
    'may be unused in a particular build. The original terms below apply to each component.\n\n' +
    'Inter, Nunito and JetBrains Mono are Latin variable WOFF2 fonts under SIL OFL 1.1.\n' +
    'Lucide includes the Feather-derived icons listed in its license.\n' +
    'Web Sim uses the unmodified sqlite3.wasm. SQLite is public domain. The npm wrapper\n' +
    'and type declarations have separate terms. https://sqlite.org/copyright.html\n\n' +
    'References to platform APIs describe compatibility. The executables do not include\n' +
    'iOS or Android system images, platform SDKs, build toolchains, test apps or user data.',
    provider.notices,
    'Apple LZFSE decoder from node-lzfse@1.0.2 (BSD-3-Clause)\n\n' +
    localTerms('docs/lzfse-license.txt', 'd7ca50feb21e9cae41dc2b24db5efaa06c59d345b432de7bab533e2b659fa4f4'),
    'Oil v0.4.2 compiler patch (scripts/oil/host-abi.patch)\n' +
    'https://github.com/nearbycoder/oil/tree/19422db59d8602dc89de0fc9cdcff7ef168e0325\n\n' +
    localTerms('scripts/oil/LICENSE', '55def053419b8311fe66fcc6dcd70aa88109b642d242f2f1d46936c7609e8c06'),
    ...terms, ...npm,
  ]
  const text = sections.map(section => section.replaceAll('\r\n', '\n').trimEnd())
    .join('\n\n' + '='.repeat(78) + '\n\n') + '\n'
  if (/[\0\uFFFD]/.test(text)) throw new Error('Invalid UTF-8 license text')
  if (source) write(join(out, sourceName), provider.archive)
  write(join(out, 'THIRD-PARTY-NOTICES.txt'), text)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: {
    out: { type: 'string' }, 'node-version': { type: 'string' },
    source: { type: 'boolean' }, offline: { type: 'boolean' },
  } })
  if (!values.out) throw new Error('Usage: node scripts/release/notices.mjs --out DIR [--node-version vX.Y.Z] [--source] [--offline]')
  await generate({ ...values, nodeVersion: values['node-version'] })
}
