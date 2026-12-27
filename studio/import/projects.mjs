// Read-only Studio imports. Keep the ZIP in memory and inflate just the selected
// sources. Neither archive paths nor repository configuration go to the OS.
import { crc32, inflateRawSync } from 'node:zlib'
import { checkedProject } from '../host/project.mjs'
import makeStudioImportCore from '../../runtime/wasm/studio-import-core.mjs'

const core = makeStudioImportCore({})
const MiB = 1024 * 1024
const maxArchive = core.max_archive_bytes()
const maxFile = core.max_file_bytes()
const maxProject = core.max_project_bytes()
const maxFiles = core.max_platform_files()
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
    if (!core.zip_path_safe(name)) throw new Error('Unsafe path in project ZIP.')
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
  if (typeof path !== 'string' || !core.path_valid(path)) {
    throw new Error('Unsafe project path. Use letters, digits, underscores, dots and hyphens, up to 128 characters.')
  }
}

const skipped = 'Skipped unsupported files. Studio imports only app sources and Android XML. Build scripts, Gradle plugins and external dependencies are not run.'
const missingView = 'SwiftUI import requires ContentView.swift without @main.'

// Classification and content filtering live in the Blood Wasm engine.
function supported(platform, path) {
  return core.supported(platform, path)
}

function collect(sources, warnings, draft = false) {
  const result = { ios: null, android: null }
  let total = 0
  for (const platform of ['ios', 'android']) {
    const files = {}
    if (sources[platform].length > maxFiles) throw new Error('A platform may contain at most 96 files.')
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
      if (total > maxProject) throw new Error('Project source exceeds 1 MiB.')
      const kind = core.classify_source(platform, path, value, draft)
      if (kind === 2) {
        warnings.add('Skipped a file containing private key material.')
        continue
      }
      if (kind === 3) {
        warnings.add('Skipped the Swift @main entry point. Studio previews ContentView directly.')
        continue
      }
      if (kind === 4) throw new Error(missingView)
      if (kind === 5) throw new Error('Android XML cannot contain DOCTYPE or ENTITY declarations.')
      files[path] = value
    }
    if (Object.keys(files).length) result[platform] = files
  }
  const ios = Object.keys(result.ios ?? {})
  if (!draft) {
    const status = core.ios_sources_status(ios.join('\0'))
    if (status === 1) throw new Error('Choose a folder with either SwiftUI or Objective-C sources.')
    if (status === 2) throw new Error(missingView)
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
    if (paths.length > maxFiles) throw new Error('A platform may contain at most 96 files.')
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
// Wrapper, folder and nested project classification run in the Blood engine.
function select(entries, folder) {
  const all = [...entries]
  const picked = core.select_prefix(all.map(([path]) => path).join('\0'), folder)
  const status = picked.charCodeAt(0)
  if (status === 49) throw new Error('Project folder not found in ZIP.')
  if (status === 50) throw new Error('Multiple projects found. Choose one project folder.')
  const prefix = picked.slice(2)
  return {
    name: prefix.split('/').at(-2),
    files: new Map(all
      .filter(([path]) => !core.zip_path_ignored(path) && path.startsWith(prefix))
      .map(([path, read]) => [path.slice(prefix.length), read])),
  }
}

function restoreManifest(android, read, warnings) {
  if (!android) return
  const original = android['AndroidManifest.xml']
  if (!original) {
    warnings.add('Add AndroidManifest.xml before building the Android app.')
    return
  }
  if (!core.manifest_needs_restore(original)) return
  const restored = core.restore_manifest(original, read ? read() : '', !!read)
  const flags = restored.charCodeAt(0) - 48
  if (flags & 1) warnings.add('Add a literal package name to AndroidManifest.xml before building in Studio.')
  if (flags & 6) {
    android['AndroidManifest.xml'] = restored.slice(2)
    const fields = [flags & 2 && 'package', flags & 4 && 'SDK versions'].filter(Boolean).join(' and ')
    warnings.add('Restored ' + fields + ' in the imported AndroidManifest.xml from literal build.gradle.kts settings.')
  }
}

function appInfo(android, fallback, xcode) {
  const info = core.app_info(
    android?.['AndroidManifest.xml'] || '',
    android?.['res/values/strings.xml'] || '',
    xcode?.name ?? '',
    xcode?.id ?? '',
    fallback ?? '')
  const split = info.indexOf('\0')
  return { name: info.slice(0, split), id: info.slice(split + 1) }
}

function candidate(path) {
  return core.source_candidate(path)
}

function xcodeProject(files, paths) {
  const scan = core.xcode_scan(paths.join('\0'))
  if (scan.charCodeAt(0) === 49) throw new Error('Multiple Xcode projects found. Choose one app folder.')
  const [, root, path] = scan.split('\0')
  if (!path) return { root }
  // Read literal metadata only. Ignore build phases, paths and substitutions.
  const settings = files.get(path)()
  const id = core.xcode_bundle_id(settings) || undefined
  const display = core.xcode_display_name(settings) || undefined
  const stem = path.slice(0, -'.xcodeproj/project.pbxproj'.length)
  return { root, name: display || stem.split('/').at(-1), id }
}

// Choose the application source set, never the union of every module,
// build variant, Gradle plugin and test target in the repository.
function androidRoot(paths) {
  const scan = core.android_scan(paths.join('\0'))
  if (scan.charCodeAt(0) === 49) throw new Error('Multiple Android projects found. Choose one app folder.')
  return scan.slice(2)
}

function native(files, name) {
  const warnings = new Set(), sources = { ios: [], android: [] }
  const paths = [...files.keys()].filter(candidate)
  const xcode = xcodeProject(files, paths)
  const androidDir = paths.some(path => path.startsWith('android/')) ? 'android/' : ''
  const root = androidRoot(paths.filter(path => path.startsWith(androidDir) && !path.startsWith('ios/'))
    .map(path => path.slice(androidDir.length)))
  const androidBase = androidDir + root
  const mainSet = core.android_main_root(root)
  const hasAndroid = androidBase || files.has('AndroidManifest.xml')
  const hasIOS = xcode.root || xcode.name
  for (const path of paths) {
    if ((hasIOS || !hasAndroid) && path.startsWith(xcode.root) && !path.startsWith('android/') && supported('ios', path)) {
      sources.ios.push([path.slice(xcode.root.length), files.get(path)])
    } else if ((hasAndroid || !hasIOS) && path.startsWith(androidBase) && !path.startsWith('ios/')) {
      let relative = path.slice(androidBase.length)
      if (mainSet) {
        const kind = core.android_main_member_kind(relative)
        if (kind === 0) continue
        if (kind === 2) relative = relative.slice(relative.indexOf('/') + 1)
      }
      if (supported('android', relative)) sources.android.push([relative, files.get(path)])
    }
  }
  if (!core.ios_has_implementation(sources.ios.map(([path]) => path).join('\0'))) sources.ios = []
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
  const slug = typeof repo === 'string' ? core.github_repo(repo) : ''
  if (!slug) {
    throw new Error('Enter a public GitHub repository as owner/name or https://github.com/owner/name.')
  }
  return slug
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
  if (typeof ref !== 'string' || !core.github_ref_valid(ref)) {
    throw new Error('Invalid GitHub branch or tag.')
  }
  const timeout = AbortSignal.timeout(20000)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  const bytes = await download('https://codeload.github.com/' + slug + '/zip/' + ref, combined)
  return { ...importArchive(bytes, { folder }), source: slug + '@' + ref + (folder ? ' · ' + folder : '') }
}
