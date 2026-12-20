import { digest } from '../digest.mjs'
import { inflateSync, unzipSync } from 'fflate'
import { assetRules, imageInput } from '../assets.mjs'
import { decodeImage } from '../bitmap.mjs'
import { oilRefs } from '../oil-refs.mjs'
import makeAPK from '../wasm/apk.mjs'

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
  return Object.values(unzipSync(archive, { filter: e => select(e.name, e.originalSize) &&
    apk.valid_payload(e.originalSize, e.size, e.compression) }))[0]
}

// The ZIP adapter never extracts paths onto disk. Oil chooses entries,
// accounts for inflated sizes and validates all binary resource offsets.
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
    // One guard byte detects streams which expand beyond the central
    // directory size. fflate returns a view, so no full-size copy is needed.
    return pin(method === 0 ? new Uint8Array(source) : inflateSync(source, { out: new Uint8Array(size + (exact ? 1 : 0)) }))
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
})
const base = apk.start_offset(), limit = apk.input_limit()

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
