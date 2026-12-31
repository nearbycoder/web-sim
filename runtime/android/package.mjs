import { digest } from '../digest.mjs'
import { inflateSync } from 'fflate'
import { assetRules, imageInput } from '../assets.mjs'
import { decodeImage } from '../bitmap.mjs'
import { oilRefs } from '../oil-refs.mjs'
import makeAPK from '../wasm/apk.mjs'
import makeZipDeflate from '../wasm/zip-deflate.mjs'

const U64_MAX = 0xffffffffffffffff
const nativeZlib = typeof process === 'object' && process !== null &&
  typeof process.getBuiltinModule === 'function'
  ? process.getBuiltinModule('node:zlib')
  : undefined
const zipNameDecoder = new TextDecoder('utf-8')
let zip, zipIn, zipInSize, zipOut, zipOutSize

function zipEngine() {
  if (!zip) {
    zip = makeZipDeflate({})
    zipIn = zip.input_base()
    zipInSize = zip.input_size()
    zipOut = zip.output_base()
    zipOutSize = zip.output_size()
  }
  return zip
}

function zipError() {
  const error = new Error('invalid zip data')
  error.code = 13
  return error
}

function byteAt(bytes, at) {
  return at >= 0 && at < bytes.length ? bytes[at] : 0
}

function readU16(bytes, at) {
  return byteAt(bytes, at) | (byteAt(bytes, at + 1) << 8)
}

function readU32(bytes, at) {
  return (byteAt(bytes, at) | (byteAt(bytes, at + 1) << 8) |
    (byteAt(bytes, at + 2) << 16) | (byteAt(bytes, at + 3) << 24)) >>> 0
}

function readU64(bytes, at) {
  return readU32(bytes, at) + readU32(bytes, at + 4) * 0x100000000
}

function decodeZipName(raw, flags) {
  if (flags & 0x800) return zipNameDecoder.decode(raw)
  let text = ''
  for (let at = 0; at < raw.length; at += 8192) {
    text += String.fromCharCode.apply(null, raw.subarray(at, at + 8192))
  }
  return text
}

// Node's native zlib handles buffers beyond the Blood workspace. fflate
// remains the browser fallback and preserves its error/truncation behavior.
function fallbackInflateRaw(source, capacity) {
  if (nativeZlib) {
    try {
      const output = nativeZlib.inflateRawSync(source)
      return new Uint8Array(output.subarray(0, Math.min(output.length, capacity)))
    } catch {}
  }
  return new Uint8Array(inflateSync(source, { out: new Uint8Array(capacity) }))
}

function inflateRawBytes(source, capacity) {
  const engine = zipEngine()
  if (source.length <= zipInSize && capacity <= zipOutSize) {
    engine.bytes.set(source, zipIn)
    const written = engine.inflate(zipIn, source.length, zipOut, capacity)
    if (written !== U64_MAX) return engine.bytes.slice(zipOut, zipOut + written)
  }
  return fallbackInflateRaw(source, capacity)
}

function localDataStart(bytes, local) {
  return local + 30 + readU16(bytes, local + 26) + readU16(bytes, local + 28)
}

function validateZipEntry(bytes, entry) {
  const start = localDataStart(bytes, entry.local)
  if (start + entry.compressed > bytes.length) throw zipError()
  if (entry.method === 8 && entry.uncompressed > entry.compressed * 1032) throw zipError()
}

function parseZipFallback(bytes) {
  const length = bytes.length
  let e = length - 22
  let found = -1
  for (; e >= 0 && length - e <= 65558; --e) {
    if (readU32(bytes, e) === 0x06054b50) {
      found = e
      break
    }
  }
  if (found < 0) throw zipError()
  let count = readU16(bytes, found + 8)
  let directory = readU32(bytes, found + 16)
  if (found >= 20 && readU32(bytes, found - 20) === 0x07064b50) {
    const record = readU64(bytes, found - 12)
    if (record + 56 <= length && readU32(bytes, record) === 0x06064b50) {
      count = readU32(bytes, record + 32)
      directory = readU64(bytes, record + 48)
    }
  }
  const entries = []
  let at = directory
  for (let i = 0; i < count; i++) {
    if (at + 46 > length || readU32(bytes, at) !== 0x02014b50) throw zipError()
    const flags = readU16(bytes, at + 8)
    const method = readU16(bytes, at + 10)
    const crc = readU32(bytes, at + 16)
    let compressed = readU32(bytes, at + 20)
    let uncompressed = readU32(bytes, at + 24)
    const nameLength = readU16(bytes, at + 28)
    const extraLength = readU16(bytes, at + 30)
    const commentLength = readU16(bytes, at + 32)
    let local = readU32(bytes, at + 42)
    const end = at + 46 + nameLength + extraLength + commentLength
    if (end > length) throw zipError()
    if (compressed === 0xffffffff || uncompressed === 0xffffffff || local === 0xffffffff) {
      const extraEnd = at + 46 + nameLength + extraLength
      for (let x = at + 46 + nameLength; x + 4 <= extraEnd;) {
        const id = readU16(bytes, x), size = readU16(bytes, x + 2)
        const payload = x + 4
        if (payload + size > extraEnd) break
        if (id === 1) {
          let p = payload
          if (uncompressed === 0xffffffff && p + 8 <= payload + size) {
            uncompressed = readU64(bytes, p)
            p += 8
          }
          if (compressed === 0xffffffff && p + 8 <= payload + size) {
            compressed = readU64(bytes, p)
            p += 8
          }
          if (local === 0xffffffff && p + 8 <= payload + size) {
            local = readU64(bytes, p)
          }
          break
        }
        x += 4 + size
      }
    }
    const name = decodeZipName(bytes.subarray(at + 46, at + 46 + nameLength), flags)
    entries.push({name, method, flags, crc, compressed, uncompressed, local})
    at = end
  }
  return entries
}

function listZip(bytes) {
  const engine = zipEngine()
  let entries, opened = false
  if (bytes.length <= zipInSize) {
    engine.bytes.set(bytes, zipIn)
    if (engine.zip_open(zipIn, bytes.length) !== U64_MAX) {
      const count = engine.zip_entry_count()
      entries = new Array(count)
      for (let i = 0; i < count; i++) {
        const nameLength = engine.zip_entry_name_length(i)
        const wrote = engine.zip_entry_name(i, zipOut, nameLength)
        if (wrote === U64_MAX) throw zipError()
        const raw = engine.bytes.subarray(zipOut, zipOut + wrote)
        const flags = engine.zip_entry_flags(i)
        entries[i] = {
          index: i,
          name: decodeZipName(raw, flags),
          method: engine.zip_entry_method(i),
          flags,
          crc: engine.zip_entry_crc32(i),
          compressed: engine.zip_entry_compressed_size(i),
          uncompressed: engine.zip_entry_uncompressed_size(i),
          local: engine.zip_entry_local_offset(i),
        }
      }
      opened = true
    }
  }
  if (!opened) entries = parseZipFallback(bytes)
  for (const entry of entries) validateZipEntry(bytes, entry)
  return {entries, blood: opened}
}

function inflateZipEntry(source, size) {
  if (nativeZlib) {
    try {
      const output = nativeZlib.inflateRawSync(source)
      if (output.length !== size) throw zipError()
      return new Uint8Array(output)
    } catch (error) {
      if (error?.message === 'invalid zip data') throw error
      throw zipError()
    }
  }
  const output = inflateSync(source, { out: new Uint8Array(size + 1) })
  if (output.length !== size) throw zipError()
  return new Uint8Array(output)
}

function extractZipEntry(bytes, listing, entry) {
  const engine = zipEngine()
  if (listing.blood && entry.index !== undefined && entry.uncompressed <= zipOutSize) {
    const written = engine.zip_extract(entry.index, zipOut, entry.uncompressed)
    if (written === U64_MAX) throw zipError()
    return engine.bytes.slice(zipOut, zipOut + written)
  }
  if (entry.flags & 1) throw zipError()
  const start = localDataStart(bytes, entry.local)
  if (entry.method === 0) {
    if (entry.compressed !== entry.uncompressed) throw zipError()
    return new Uint8Array(bytes.subarray(start, start + entry.compressed))
  }
  if (entry.method === 8) {
    return inflateZipEntry(bytes.subarray(start, start + entry.compressed), entry.uncompressed)
  }
  throw zipError()
}

const utf8 = new TextDecoder('utf-8', { fatal: true }), utf16 = new TextDecoder('utf-16le', { fatal: true })
const directories = new WeakMap()
const { refs, pin, access, call, value } = oilRefs()
let used = 0

// Only bounded PNG and JPEG frames accepted by the Oil image reader can
// enter a drawing. Its RGBA output is borrowed until the next decode.
function iconImage(file) {
  const bytes = refs[file]
  const kind = imageInput(bytes, assetRules.image_kind)
  if (!kind) return 0
  const width = assetRules.width(), height = assetRules.height()
  const decoded = decodeImage({ [kind]: bytes, width, height })
  return decoded ? pin({ [kind]: bytes, width, height, rgba: decoded.data.slice() }) : 0
}

const scalar = new DataView(new ArrayBuffer(8))
function floatBits(n) {
  scalar.setFloat64(0, n)
  return scalar.getBigUint64(0)
}

function stage(slice) {
  if (slice.length > limit) throw new Error('Malformed Android resource or manifest.')
  apk.bytes.set(slice, base)
  if (slice.length > used) used = slice.length
  return slice.length
}

function extract(archive, select) {
  apk.pass()
  const bytes = archiveBytes(archive)
  if (!bytes) return undefined
  const listing = listZip(bytes)
  let result
  for (const entry of listing.entries) {
    if (!select(entry.name, entry.uncompressed)) continue
    if (!apk.valid_payload(entry.uncompressed, entry.compressed, entry.method)) continue
    const data = extractZipEntry(bytes, listing, entry)
    if (result === undefined) result = data
  }
  return result
}

// The ZIP adapter never extracts paths onto disk. Oil chooses entries,
// accounts for inflated sizes and validates all binary resource offsets.
let base = 65536
const apk = makeAPK({
  ...access,
  invalid: reason => { throw new Error(reason) },
  decode: (at, n, wide) => pin((wide ? utf16 : utf8).decode(apk.bytes.subarray(at, at + n))),
  scope_mark: () => refs.length,
  scope_release: i => { refs.length = i },
  null_object: () => pin(Object.create(null)),
  put_key: (i, k, v) => { refs[i][refs[k]] = refs[v] },
  map_get_n: (i, k) => pin(refs[i].get(k)),
  map_set_n: (i, k, v) => { refs[i].set(k, refs[v]) },
  u32_prop: (i, k) => refs[i]?.[k] >>> 0,
  as_int: i => refs[i],
  stage_bytes: i => stage(refs[i]),
  stage_slice: (i, s, e) => stage(refs[i].subarray(s, e)),
  extract_entry: (bytes, kind) => pin(extract(refs[bytes], kind === 0 ? apk.scan : apk.table_entry)),
  inflate_slice: (bytes, start, packed, method, size, exact) => {
    const source = refs[bytes].subarray(start, start + packed)
    if (method === 0) return pin(new Uint8Array(source))
    // One guard byte detects streams which expand beyond the central
    // directory size; the raw inflater returns a detached workspace copy.
    return pin(inflateRawBytes(source, size + (exact ? 1 : 0)))
  },
  dir_get: i => pin(directories.get(refs[i])),
  dir_set: (i, v) => { directories.set(refs[i], refs[v]) },
  // Optional artwork is isolated from required metadata. Oil can try
  // another declared variant when a drawable or codec rejects input.
  optional_icon: (bytes, table) => {
    try { return apk.launcher_icon(bytes, table) } catch { return 0 }
  },
  try_icon: (id, legacy) => {
    const mark = refs.length
    try { return apk.icon_candidate(id, legacy) } catch { refs.length = mark; return 0 }
  },
  icon_image: iconImage,
  webp_available: () => typeof createImageBitmap === 'function' && typeof OffscreenCanvas === 'function',
  icon_float: (lo, hi) => {
    scalar.setUint32(0, hi)
    scalar.setUint32(4, lo)
    return pin(scalar.getFloat64(0))
  },
  icon_decimal: (s, from, to) => floatBits(Number(refs[s].slice(from, to))),
  icon_cos: x => floatBits(Math.cos(refs[x])),
  icon_sin: x => floatBits(Math.sin(refs[x])),
  icon_atan2: (y, x) => floatBits(Math.atan2(refs[y], refs[x])),
  // An unreadable optional network policy may only disable the provider.
  optional_policy: (b, xml, table, launch) => {
    try { return apk.check_base_config(b, xml, table, launch) }
    catch { return false }
  },
}, { reentrantWsBytes: () => base + used })
base = apk.start_offset()
const limit = apk.input_limit()

function clear() {
  if (used) { apk.bytes.fill(0, base, base + used); used = 0 }
}

function archiveBytes(archive) {
  const bytes = Object.prototype.toString.call(archive) === '[object ArrayBuffer]' ? new Uint8Array(archive) : archive
  return ArrayBuffer.isView(bytes) && Object.prototype.toString.call(bytes) === '[object Uint8Array]' ? bytes : undefined
}

function sync(fn, ...args) {
  try { return value(fn, ...args) } finally { clear() }
}

function optional(fn) {
  try { return fn() } catch { return undefined } finally { clear() }
}

async function webpPixels({ webp, width, height }) {
  const bitmap = await createImageBitmap(new Blob([webp], { type: 'image/webp' }))
  try {
    if (bitmap.width !== width || bitmap.height !== height) throw new Error('Image dimensions changed.')
    const ctx = new OffscreenCanvas(width, height).getContext('2d')
    ctx.drawImage(bitmap, 0, 0)
    return ctx.getImageData(0, 0, width, height).data
  } finally { bitmap.close() }
}

async function iconPNG(icon) {
  if (!icon?.commands) return icon
  try {
    // Reuse Oil's software compositor. No DOM, URL, or SVG document is
    // involved. DEX/resource-only consumers never initialize this renderer.
    const { renderPNG } = await import('../ios/graphics.mjs')
    for (const image of icon.bitmaps) image.rgba = await webpPixels(image)
    return renderPNG(icon.renderer, icon.commands)
  } catch { return iconPNG(icon.fallback) }
}

export async function unpackAPK(bytes) {
  // Finish all ZIP passes before yielding so concurrent imports never retain workspace state.
  const { app, icon: drawing } = sync(apk.unpack_apk, bytes)
  const [revision, icon] = await Promise.all([digest(bytes), iconPNG(drawing)])
  app.id = 'apk-' + revision.slice(0, 32)
  app.revision = revision
  app.hashes = { apk: revision }
  return { app, icon, binary: bytes }
}

export const primaryDex = (bytes, launch) => sync(apk.primary_dex, bytes, launch)

// Ordinary apps keep their single transferable buffer. Large and multidex
// builds pass the original file boundaries to the Oil linker.
export const dexProgram = (bytes, launch) => sync(apk.dex_program, bytes, launch)

export const refreshResources = (archive, launch, density, dark) =>
  !!optional(() => call((b, l) => apk.refresh_resources(b, l, density >>> 0, !!dark), archiveBytes(archive), launch))

const resource = (archive, launch, id, drawing, xml, font, ttc) =>
  optional(() => value((a, b, l, i, t) => apk.read_resource(a, b, l, i, drawing, xml, font, t),
    archive, archiveBytes(archive), launch, id, ttc))

export const readResourceFile = (bytes, launch, id) => resource(bytes, launch, id, false, false, false)
export const readClassResource = (archive, path) =>
  optional(() => value(apk.read_class_resource, archive, archiveBytes(archive), path))
export const readResourceFont = (bytes, launch, id, ttcIndex = 0) => resource(bytes, launch, id, false, false, true, ttcIndex)
export const readResourceXML = (bytes, launch, id) => resource(bytes, launch, id, false, true, false)
export const readDrawableXML = (bytes, launch, id) => resource(bytes, launch, id, true, true, false)

const ASSET_LIMIT = 4 * 1024 * 1024

function validAssetPath(path, allowEmpty) {
  if (typeof path !== 'string' || path.length > 1024) return undefined
  const clean = allowEmpty && path.endsWith('/') ? path.slice(0, -1) : path
  if (!clean.length) return allowEmpty ? '' : undefined
  if (clean.startsWith('/') || clean.endsWith('/')) return undefined
  for (let i = 0; i < clean.length; i++) {
    const c = clean.charCodeAt(i)
    if (c < 32 || c >= 127 || c === 92 || c === 58) return undefined
    const first = i === 0 || clean.charCodeAt(i - 1) === 47
    if (first && c === 47) return undefined
    if (first && c === 46) {
      const next = i + 1
      if (next === clean.length || clean.charCodeAt(next) === 47) return undefined
      if (clean.charCodeAt(next) === 46 && (next + 1 === clean.length || clean.charCodeAt(next + 1) === 47)) return undefined
    }
  }
  return clean
}

function assetDirectory(archive) {
  const bytes = archiveBytes(archive)
  if (!bytes) return undefined
  let index = directories.get(archive)
  if (!index) {
    optional(() => value(apk.read_class_resource, archive, bytes, 'assets'))
    index = directories.get(archive)
  }
  return index?.entries ? { bytes, index } : undefined
}

export function readAsset(archive, path) {
  const clean = validAssetPath(path, false)
  if (!clean) return undefined
  const full = 'assets/' + clean
  const dir = assetDirectory(archive)
  if (!dir) return undefined
  const entry = dir.index.entries.get(full)
  if (!entry) return undefined
  if (entry.size <= 262144) return readClassResource(archive, full)
  if (entry.size > ASSET_LIMIT) return undefined
  return optional(() => {
    apk.pass()
    if (!apk.valid_payload(entry.size, entry.packed, entry.method)) return undefined
    const { bytes, index } = dir
    const h = entry.header
    if (h + 30 + full.length > index.start) return undefined
    const view = new DataView(bytes.buffer, bytes.byteOffset + h, 30)
    if (view.getUint32(0, true) !== 0x04034b50) return undefined
    if ((view.getUint16(6, true) & 1) !== 0 || view.getUint16(8, true) !== entry.method) return undefined
    const nameLen = view.getUint16(26, true), extraLen = view.getUint16(28, true)
    if (nameLen !== full.length) return undefined
    for (let i = 0; i < nameLen; i++) {
      if (bytes[h + 30 + i] !== full.charCodeAt(i)) return undefined
    }
    const start = h + 30 + nameLen + extraLen
    if (start + entry.packed > index.start) return undefined
    if (entry.method === 0) {
      return entry.packed === entry.size ? bytes.slice(start, start + entry.size) : undefined
    }
    if (entry.method === 8) {
      const out = inflateRawBytes(bytes.subarray(start, start + entry.packed), entry.size + 1)
      return out.length === entry.size ? out : undefined
    }
    return undefined
  })
}

export function listAssets(archive, path = '') {
  const clean = validAssetPath(path, true)
  if (clean === undefined) return []
  const dir = assetDirectory(archive)
  if (!dir) return []
  const prefix = clean ? 'assets/' + clean + '/' : 'assets/'
  const children = new Set()
  for (const [name, entry] of dir.index.entries) {
    if (!entry || !name.startsWith(prefix)) continue
    const rest = name.slice(prefix.length)
    if (!rest) continue
    const slash = rest.indexOf('/')
    const child = slash >= 0 ? rest.slice(0, slash) : rest
    if (child) children.add(child)
  }
  return [...children].sort()
}
