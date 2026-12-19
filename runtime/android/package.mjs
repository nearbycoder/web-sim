import { digest } from '../digest.mjs'
import { inflateSync, unzipSync } from 'fflate'
import { oilRefs } from '../oil-refs.mjs'
import makeAPK from '../wasm/apk.mjs'

const utf8 = new TextDecoder('utf-8', { fatal: true }), utf16 = new TextDecoder('utf-16le', { fatal: true })
const directories = new WeakMap()
const { refs, pin, access, call, value } = oilRefs()
let used = 0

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
  extract_entry: (bytes, kind, path) => pin(extract(refs[bytes],
    kind === 0 ? apk.scan : kind === 1 ? apk.table_entry : kind === 3 ? apk.dex_entrypoint :
    (name, size) => apk.icon_entry(name, size, refs[path]))),
  inflate_slice: (bytes, start, packed, method, size) => {
    const source = refs[bytes].subarray(start, start + packed)
    return pin(method === 0 ? new Uint8Array(source) : inflateSync(source, { out: new Uint8Array(size) }))
  },
  dir_get: i => pin(directories.get(refs[i])),
  dir_set: (i, v) => { directories.set(refs[i], refs[v]) },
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

export async function unpackAPK(bytes) {
  // Finish all ZIP passes before yielding so concurrent imports never retain workspace state.
  const { app, icon } = sync(apk.unpack_apk, bytes)
  const revision = await digest(bytes)
  app.id = 'apk-' + revision.slice(0, 32)
  app.revision = revision
  app.hashes = { apk: revision }
  return { app, icon, binary: bytes }
}

export const primaryDex = (bytes, launch) => sync(apk.primary_dex, bytes, launch)

export const refreshResources = (archive, launch, density, dark) =>
  !!optional(() => call((b, l) => apk.refresh_resources(b, l, density >>> 0, !!dark), archiveBytes(archive), launch))

const resource = (archive, launch, id, drawing, xml, font, ttc) =>
  optional(() => value((a, b, l, i, t) => apk.read_resource(a, b, l, i, drawing, xml, font, t),
    archive, archiveBytes(archive), launch, id, ttc))

export const readResourceFile = (bytes, launch, id) => resource(bytes, launch, id, false, false, false)
export const readResourceFont = (bytes, launch, id, ttcIndex = 0) => resource(bytes, launch, id, false, false, true, ttcIndex)
export const readResourceXML = (bytes, launch, id) => resource(bytes, launch, id, false, true, false)
export const readDrawableXML = (bytes, launch, id) => resource(bytes, launch, id, true, true, false)
