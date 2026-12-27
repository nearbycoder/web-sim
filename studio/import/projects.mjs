// Read-only Studio imports. Keep the ZIP in memory and inflate just the selected
// sources. Neither archive paths nor repository configuration go to the OS.
import { crc32, inflateRawSync } from 'node:zlib'
import { checkedProject } from '../host/project.mjs'

const MiB = 1024 * 1024
const maxArchive = 16 * MiB
const maxFile = 256 * 1024
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function decode(bytes) {
  try { return utf8.decode(bytes) }
  catch { throw new Error('Expected UTF-8 text in the project ZIP.') }
}

function checkZip(ok) {
  if (!ok) throw new Error('Invalid or unsupported project ZIP.')
}

// Read the ordinary single-disk ZIP directory first. Trust neither header for
// allocation. The inflater has a separate hard stop even when both sizes lie.
function directory(input) {
  if (input instanceof ArrayBuffer) input = new Uint8Array(input)
  if (!(input instanceof Uint8Array)) throw new Error('Expected ZIP bytes.')
  if (input.length > maxArchive) throw new Error('Project ZIP exceeds 16 MiB.')
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  const u16 = offset => bytes.readUInt16LE(offset)
  const u32 = offset => bytes.readUInt32LE(offset)
  const min = Math.max(0, bytes.length - 22 - 65535)
  let end = bytes.length - 22
  while (end >= min && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--
  checkZip(end >= min && u32(end + 4) === 0 && u16(end + 8) === u16(end + 10))
  const count = u16(end + 10)
  const central = u32(end + 16)
  checkZip(central + u32(end + 12) === end)
  if (count > 4096) throw new Error('Project ZIP exceeds 4096 entries.')
  const entries = new Map(), ranges = []
  let total = 0, at = central
  for (let i = 0; i < count; i++) {
    checkZip(at + 46 <= end && u32(at) === 0x02014b50)
    const flags = u16(at + 8), method = u16(at + 10), crc = u32(at + 16)
    const packed = u32(at + 20), size = u32(at + 24), n = u16(at + 28)
    const local = u32(at + 42)
    checkZip(n > 0 && n <= 1024 && at + 46 + n <= end && u16(at + 34) === 0)
    checkZip(!(flags & ~0x80e) && (method === 0 || method === 8))
    const name = bytes.subarray(at + 46, at + 46 + n)
    const path = decode(name)
    if (/[\\:\x00-\x1f\x7f]/.test(path) || path.replace(/\/$/, '').split('/').some(p => !p || p === '.' || p === '..')) {
      throw new Error('Unsafe path in project ZIP.')
    }
    if (entries.has(path)) throw new Error('Duplicate path in project ZIP.')
    const type = (u32(at + 38) >>> 16) & 0xf000
    if (type && type !== (path.endsWith('/') ? 0x4000 : 0x8000)) {
      throw new Error('Links and special files are not supported in project ZIPs.')
    }
    total += size
    if (total > 64 * MiB) throw new Error('Uncompressed project ZIP exceeds 64 MiB.')
    checkZip(local + 30 <= central && u32(local) === 0x04034b50)
    const start = local + 30 + n + u16(local + 28)
    checkZip(start + packed <= central && u16(local + 26) === n &&
      bytes.subarray(local + 30, local + 30 + n).equals(name) &&
      u16(local + 6) === flags && u16(local + 8) === method)
    // Streaming writers may defer the sizes and CRC to a data descriptor.
    let finish = start + packed
    const matches = p => p + 12 <= central && u32(p) === crc && u32(p + 4) === packed && u32(p + 8) === size
    if (flags & 8) {
      if (!matches(finish)) {
        checkZip(finish + 16 <= central && u32(finish) === 0x08074b50 && matches(finish + 4))
        finish += 4
      }
      finish += 12
    } else checkZip(matches(local + 14))
    ranges.push([local, finish])
    if (!method) checkZip(size === packed)
    if (!path.endsWith('/')) entries.set(path, (limit = maxFile) => {
      if (size > limit) throw new Error(limit === maxFile ? 'Source file exceeds 256 KiB.' : 'studio.json is too large.')
      const payload = bytes.subarray(start, start + packed)
      let data = payload
      if (method === 8) {
        try {
          const { buffer, engine } = inflateRawSync(payload, { info: true, maxOutputLength: Math.max(1, size) })
          checkZip(engine.bytesWritten === packed)
          data = buffer
        }
        catch { throw new Error('Corrupt or oversized compressed ZIP entry.') }
      }
      checkZip(data.length === size && crc32(data) === crc)
      return decode(data)
    })
    at += 46 + n + u16(at + 30) + u16(at + 32)
  }
  checkZip(at === end)
  ranges.sort((a, b) => a[0] - b[0])
  for (let i = 1; i < ranges.length; i++) checkZip(ranges[i][0] >= ranges[i - 1][1])
  return entries
}

function checkPath(path) {
  if (typeof path !== 'string' || path.length > 128 || path.split('/').some(part =>
    !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(part) || part.endsWith('.') || ['__proto__', 'constructor', 'prototype'].includes(part))) {
    throw new Error('Unsafe project path. Use letters, digits, underscores, dots and hyphens, up to 128 characters.')
  }
}

const skipped = 'Skipped unsupported files. Studio imports only app sources and Android XML. Build scripts, Gradle plugins and external dependencies are not run.'
const contentView = /(?:^|\/)ContentView\.swift$/
const missingView = 'SwiftUI import requires ContentView.swift without @main.'

function supported(platform, path) {
  if (platform === 'ios') return /\.(?:m|h|swift)$/.test(path) && !/(?:^|\/)Package\.swift$/.test(path)
  if (path.startsWith('res/')) return /^res\/[\w-]+\/\w+\.xml$/.test(path)
  return path === 'AndroidManifest.xml' || /\.(?:java|kt)$/.test(path)
}

// Ignore references in comments and text literals. Do not remove or rewrite
// snippets within a file that contains the native application entry point.
function swiftEntry(text) {
  if (!text.includes('@main')) return false
  let line = false, block = 0, quote = ''
  for (const [token] of text.matchAll(/\/\/|\/\*|\*\/|"""|"|\\.|@main\b|[\r\n]/g)) {
    if (line) line = token !== '\n' && token !== '\r'
    else if (quote) { if (token === quote) quote = '' }
    else if (token === '/*') block++
    else if (block) { if (token === '*/') block-- }
    else if (token === '//') line = true
    else if (token.startsWith('"')) quote = token
    else if (token === '@main') return true
  }
  return false
}

function collect(sources, warnings, draft = false) {
  const result = { ios: null, android: null }
  let total = 0
  for (const platform of ['ios', 'android']) {
    const files = {}
    if (sources[platform].length > 96) throw new Error('A platform may contain at most 96 files.')
    for (const [path, read] of sources[platform]) {
      checkPath(path)
      if (!supported(platform, path)) {
        warnings.add(skipped)
        continue
      }
      if (Object.hasOwn(files, path)) throw new Error('Duplicate source path in the project.')
      const value = read()
      if (typeof value !== 'string' || !value.isWellFormed() || value.includes('\0')) {
        throw new Error('Expected UTF-8 source text.')
      }
      // Count decoded bytes before skipping any source, so discarded Swift
      // launchers and other rejected files cannot bypass the inflation budget.
      const size = Buffer.byteLength(value)
      if (size > maxFile) throw new Error('Source file exceeds 256 KiB.')
      total += size
      if (total > MiB) throw new Error('Project source exceeds 1 MiB.')
      if (/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/.test(value)) {
        warnings.add('Skipped a file containing private key material.')
        continue
      }
      if (!draft && path.endsWith('.swift') && swiftEntry(value)) {
        if (contentView.test(path)) throw new Error(missingView)
        warnings.add('Skipped the Swift @main entry point. Studio previews ContentView directly.')
        continue
      }
      if (path.endsWith('.xml') && /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(value)) {
        throw new Error('Android XML cannot contain DOCTYPE or ENTITY declarations.')
      }
      files[path] = value
    }
    if (Object.keys(files).length) result[platform] = files
  }
  const ios = Object.keys(result.ios ?? {})
  if (!draft && ios.some(path => path.endsWith('.swift'))) {
    if (ios.some(path => !path.endsWith('.swift'))) throw new Error('Choose a folder with either SwiftUI or Objective-C sources.')
    if (!ios.some(path => contentView.test(path))) throw new Error(missingView)
  }
  if (!result.ios && !result.android) throw new Error('No supported project files found.')
  return result
}

function result(metadata, sources, warnings) {
  const { app, ios, android } = checkedProject({ app: metadata, ...sources })
  return { app, ios, android, warnings: [...warnings].slice(0, 10) }
}

function editable(read) {
  const text = read(3 * MiB)
  let data
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')) }
  catch { throw new Error('Could not read studio.json. Expected valid JSON.') }
  if (data?.version !== 1) throw new Error('Expected studio.json version 1.')
  function files(values) {
    if (values == null) return []
    if (typeof values !== 'object' || Array.isArray(values)) throw new Error('Expected a file map in studio.json.')
    const paths = Object.keys(values)
    if (paths.length > 96) throw new Error('A platform may contain at most 96 files.')
    return paths.map(path => [path, () => values[path]])
  }
  const warnings = new Set()
  // A local source backup can be restored halfway through a file rename.
  // Keep all path, size, XML and secret filters even for unfinished sources.
  const draft = data.draft === true
  if (draft) warnings.add('Restored a source backup. Check entry points and platform files before building.')
  const filesByPlatform = collect({ ios: files(data.ios), android: files(data.android) }, warnings, draft)
  return result(data.app, filesByPlatform, warnings)
}

// codeload and many desktop ZIP tools add a single outer directory. A folder
// selects an exact subtree, relative to either that wrapper or the ZIP root.
function select(entries, folder) {
  const files = [...entries].filter(([path]) => !path.startsWith('__MACOSX/') && !path.endsWith('.DS_Store'))
  const first = files[0]?.[0].split('/')[0]
  const wrapper = first && files.every(([path]) => path.startsWith(first + '/')) ? first + '/' : ''
  let prefix = ['ios', 'android', 'src'].includes(first) ? '' : wrapper
  if (folder) {
    const direct = folder + '/'
    prefix = files.some(([path]) => path.startsWith(direct)) ? direct : wrapper + direct
    if (!files.some(([path]) => path.startsWith(prefix))) throw new Error('Project folder not found in ZIP.')
  } else {
    // A root README may sit beside a wrapped project. Never combine sibling apps.
    const roots = new Set()
    for (const [path] of files) {
      const relative = path.slice(prefix.length)
      if (!candidate(relative)) continue
      if (/^(?:studio\.json$|ios\/|android\/|AndroidManifest\.xml$|[^/]+\.xcodeproj\/)/.test(relative)) {
        roots.clear()
        break
      }
      const nested = /^([^/]+\/)(?:studio\.json$|ios\/|android\/)/.exec(relative)
      if (nested) roots.add(nested[1])
    }
    if (roots.size > 1) throw new Error('Multiple projects found. Choose one project folder.')
    if (roots.size) prefix += roots.values().next().value
  }
  return {
    name: prefix.split('/').at(-2),
    files: new Map(files.filter(([path]) => path.startsWith(prefix)).map(([path, read]) => [path.slice(prefix.length), read])),
  }
}

function withoutComments(xml) {
  return xml.replace(/<!--[\s\S]*?(?:-->|$)/g, part => ' '.repeat(part.length))
}

// Match only the literal header emitted by the native Android exporter. No
// interpolation, evaluation, plugins or other files participate in this step.
function gradleLiterals(read) {
  if (!read) return {}
  const header = /^\s*plugins\s*\{\s*id\("com\.android\.application"\)\s*\}\s*android\s*\{([^{}]*)defaultConfig\s*\{([^{}]*)\}/.exec(read())
  if (!header || /\/\*|"""/.test(header[0])) return {}
  const namespace = /^[ \t]*namespace[ \t]*=[ \t]*"([A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)+)"[ \t]*$/m.exec(header[1])?.[1]
  const min = /^[ \t]*minSdk[ \t]*=[ \t]*([1-9]\d?)[ \t]*$/m.exec(header[2])?.[1]
  const target = /^[ \t]*targetSdk[ \t]*=[ \t]*([1-9]\d?)[ \t]*$/m.exec(header[2])?.[1]
  return { namespace, min, target }
}

function restoreManifest(android, read, warnings) {
  if (!android) return
  const original = android['AndroidManifest.xml']
  if (!original) {
    warnings.add('Add AndroidManifest.xml before building the Android app.')
    return
  }
  const xml = withoutComments(original)
  const start = /<manifest\b[^<>]*>/.exec(xml)
  if (!start || start[0].endsWith('/>')) return
  const needsId = !/\spackage\s*=/.test(start[0])
  const needsSdk = !/<uses-sdk\b/.test(xml) && /\sxmlns:android\s*=/.test(start[0])
  if (!needsId && !needsSdk) return
  const { namespace, min, target } = gradleLiterals(read)
  const id = needsId && namespace?.length <= 150 ? ' package="' + namespace + '"' : ''
  const newline = original.includes('\r\n') ? '\r\n' : '\n'
  const sdk = needsSdk && Number(min) <= Number(target)
    ? newline + '    <uses-sdk android:minSdkVersion="' + min + '" android:targetSdkVersion="' + target + '" />' : ''
  if (needsId && !id) warnings.add('Add a literal package name to AndroidManifest.xml before building in Studio.')
  if (!id && !sdk) return
  const end = start.index + start[0].length - 1
  android['AndroidManifest.xml'] = original.slice(0, end) + id + '>' + sdk + original.slice(end + 1)
  const fields = [id && 'package', sdk && 'SDK versions'].filter(Boolean).join(' and ')
  warnings.add('Restored ' + fields + ' in the imported AndroidManifest.xml from literal build.gradle.kts settings.')
}

function appInfo(android, fallback, xcode) {
  const manifest = withoutComments(android?.['AndroidManifest.xml'] || '')
  let label = /<application\b[^<>]*?\sandroid:label\s*=\s*["']([^"'<>]+)["']/.exec(manifest)?.[1]
  const packageId = /<manifest\b[^<>]*?\spackage\s*=\s*["']([^"'<>]+)["']/.exec(manifest)?.[1]
  if (label?.startsWith('@string/')) {
    const strings = android['res/values/strings.xml'] || ''
    for (const [, key, value] of strings.matchAll(/<string\s+name=["'](\w+)["'][^<>]*>([^<>]*)<\/string>/g)) {
      if (key === label.slice(8)) { label = value; break }
    }
  }
  const title = label && !label.startsWith('@') ? label : xcode.name || fallback
  const name = title?.replace(/^[^A-Za-z]+/, '').replace(/[^A-Za-z0-9 _-]/g, ' ').slice(0, 48).trim() || 'Imported App'
  const slug = name.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^[0-9]+/, '') || 'app'
  const id = packageId || xcode.id
  const valid = id?.length <= 150 && /^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)+$/.test(id)
  return { name, id: valid ? id : 'dev.websim.' + slug }
}

const excluded = /(?:^|\/)(?:\.[^/]+|Pods|Carthage|DerivedData|node_modules|vendor|build|androidTest|buildSrc|gradle|signing|keystores?|[^/]*Tests|[^/]+\.(?:xcframework|framework|bundle|xcassets))\//i

function candidate(path) {
  // A segment such as "test" can be a package name inside the main source set.
  const main = path.search(/(?:^|\/)src\/main\/(?:java|kotlin)\//)
  const prefix = main < 0 ? path : path.slice(0, main + 1)
  return !excluded.test(prefix) && !/^(?:ios\/|android\/)?test\/|(?:^|\/)src\/test\//i.test(prefix)
}

function xcodeProject(files, paths) {
  const dir = paths.some(path => path.startsWith('ios/')) ? 'ios/' : ''
  const projects = paths.filter(path => path.startsWith(dir) && path.endsWith('.xcodeproj/project.pbxproj'))
  if (projects.length > 1) throw new Error('Multiple Xcode projects found. Choose one app folder.')
  if (!projects.length) return { root: dir }

  const path = projects[0], stem = path.slice(0, -'.xcodeproj/project.pbxproj'.length)
  const parent = stem.slice(0, stem.lastIndexOf('/') + 1)
  const root = [stem + '/', parent + 'Sources/'].find(prefix =>
    paths.some(path => path.startsWith(prefix) && supported('ios', path))) ?? parent
  // Read literal metadata only. Ignore build phases, paths and substitutions.
  const settings = files.get(path)()
  const id = /\bPRODUCT_BUNDLE_IDENTIFIER\s*=\s*"?([A-Za-z0-9.]+)"?\s*;/.exec(settings)?.[1]
  const display = /\bINFOPLIST_KEY_CFBundleDisplayName\s*=\s*"?([A-Za-z][\w -]{0,47})"?\s*;/.exec(settings)?.[1]
  return { root, name: display || stem.split('/').at(-1), id }
}

// Choose the application source set, never the union of every module,
// build variant, Gradle plugin and test target in the repository.
function androidRoot(paths) {
  const roots = paths.filter(path => /(?:^|\/)AndroidManifest\.xml$/.test(path) &&
    (!path.includes('src/') || path.endsWith('src/main/AndroidManifest.xml')))
    .map(path => path.slice(0, -'AndroidManifest.xml'.length))
  for (const root of ['', 'app/src/main/', 'src/main/']) {
    if (roots.includes(root)) return root
  }
  if (roots.length > 1) throw new Error('Multiple Android projects found. Choose one app folder.')
  return roots[0] || ''
}

function native(files, name) {
  const warnings = new Set(), sources = { ios: [], android: [] }
  const paths = [...files.keys()].filter(candidate)
  const xcode = xcodeProject(files, paths)
  const androidDir = paths.some(path => path.startsWith('android/')) ? 'android/' : ''
  const root = androidRoot(paths.filter(path => path.startsWith(androidDir) && !path.startsWith('ios/'))
    .map(path => path.slice(androidDir.length)))
  const androidBase = androidDir + root
  const mainSet = /(?:^|\/)src\/main\/$/.test(root)
  const hasAndroid = androidBase || files.has('AndroidManifest.xml')
  const hasIOS = xcode.root || xcode.name
  for (const path of paths) {
    if ((hasIOS || !hasAndroid) && path.startsWith(xcode.root) && !path.startsWith('android/') && supported('ios', path)) {
      sources.ios.push([path.slice(xcode.root.length), files.get(path)])
    } else if ((hasAndroid || !hasIOS) && path.startsWith(androidBase) && !path.startsWith('ios/')) {
      let relative = path.slice(androidBase.length)
      if (mainSet) {
        if (/^(java|kotlin)\/.*\.(java|kt)$/.test(relative)) relative = relative.slice(relative.indexOf('/') + 1)
        else if (relative !== 'AndroidManifest.xml' && !relative.startsWith('res/')) continue
      }
      if (supported('android', relative)) sources.android.push([relative, files.get(path)])
    }
  }
  if (!sources.ios.some(([path]) => /\.(?:swift|m)$/.test(path))) sources.ios = []
  if (sources.ios.length + sources.android.length < files.size) warnings.add(skipped)
  const maps = collect(sources, warnings)
  const gradle = mainSet ? files.get(androidBase.slice(0, -'src/main/'.length) + 'build.gradle.kts') : null
  restoreManifest(maps.android, gradle, warnings)
  return result(appInfo(maps.android, name, xcode), maps, warnings)
}

export function importArchive(bytes, { folder = '' } = {}) {
  if (folder !== '') checkPath(folder)
  const { files, name } = select(directory(bytes), folder)
  const read = files.get('studio.json')
  return read ? editable(read) : native(files, name)
}

function githubRepo(repo) {
  // Match the original input, before any URL parser can normalize away path
  // traversal, backslashes, a port or embedded credentials.
  const match = typeof repo === 'string' &&
    /^(?:https:\/\/github\.com\/)?([a-z\d][a-z\d-]{0,38})\/([a-z\d._-]{1,104})\/?$/i.exec(repo)
  const name = match && match[2].replace(/\.git$/i, '')
  if (!name || name.length > 100 || /^\.+$/.test(name) || /--|-$/.test(match[1])) {
    throw new Error('Enter a public GitHub repository as owner/name or https://github.com/owner/name.')
  }
  return match[1] + '/' + name
}

async function download(url, signal) {
  signal.throwIfAborted()
  const response = await fetch(url, { redirect: 'error', credentials: 'omit', signal })
  if (response.redirected || (response.url && response.url !== url) || !response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error('GitHub download failed. Check that the repository is public and the branch or tag exists.')
  }
  if (Number(response.headers.get('content-length')) > maxArchive) {
    await response.body.cancel()
    throw new Error('GitHub ZIP exceeds 16 MiB.')
  }
  // Content-Length may be absent or describe a compressed HTTP entity.
  let bytes = new Uint8Array(64 * 1024), used = 0
  for await (const part of response.body) {
    signal.throwIfAborted()
    const size = used + part.byteLength
    if (size > maxArchive) throw new Error('GitHub ZIP exceeds 16 MiB.')
    if (size > bytes.length) {
      const next = new Uint8Array(Math.min(maxArchive, Math.max(size, bytes.length * 2)))
      next.set(bytes.subarray(0, used))
      bytes = next
    }
    bytes.set(part, used)
    used = size
  }
  signal.throwIfAborted()
  return bytes.subarray(0, used)
}

export async function importGitHub({ repo, ref = '', folder = '', signal } = {}) {
  const slug = githubRepo(repo)
  if (folder !== '') checkPath(folder)
  if (ref === '') ref = 'HEAD'
  if (typeof ref !== 'string' || ref.length > 128 || ref.includes('..') ||
      ref.split('/').some(part => !/^[\w][\w.+-]*$/.test(part) || /\.lock$|\.$/i.test(part))) {
    throw new Error('Invalid GitHub branch or tag.')
  }
  const timeout = AbortSignal.timeout(20000)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  const bytes = await download('https://codeload.github.com/' + slug + '/zip/' + ref, combined)
  return { ...importArchive(bytes, { folder }), source: slug + '@' + ref + (folder ? ' · ' + folder : '') }
}
