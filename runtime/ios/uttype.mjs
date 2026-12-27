// The shared Oil module owns the type catalog, graph, symbol tables and both
// frameworks' guest dispatch. Only immutable entries have permanent ordinals.
import { oilRefs } from '../oil-refs.mjs'
import makeFileTypes from '../wasm/filetypes.mjs'
import makeUTTypeBridge from '../wasm/ios-uttype-bridge.mjs'

const catalog = Object.create(null)
const ordinals = new Map()
const builtins = [null]
const typeSymbols = new Map()
const extensions = new Map()
const mimes = new Map()
const filters = new Map()
const photoSymbols = new Map()
const objcFilters = new Map()
const dynamic = new Map()
const declared = new Map()
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const { access, methods, refs, pin, call, value } = oilRefs()
const uttypeBridge = makeUTTypeBridge({})
const policy = makeFileTypes({
  ...access, ...methods,
  mark: () => refs.length,
  reset: mark => { refs.length = mark },
  fail: message => { throw new Error(message) },
  range_error: i => { throw new RangeError(refs[i]) },
  is_bytes: i => refs[i] instanceof Uint8Array,
  is_object: i => refs[i] != null && typeof refs[i] === 'object',
  defined: (i, key) => refs[i][key] !== undefined,
  is_number: i => typeof refs[i] === 'number',
  is_integer: i => Number.isInteger(refs[i]),
  greater: (a, b) => refs[a] > refs[b],
  last_after: (i, part) => refs[i].lastIndexOf(part) + 1,
  trim: i => pin(refs[i].trim()),
  split: (i, sep) => pin(refs[i].split(sep)),
  index_of: (i, part) => {
    const at = refs[i].indexOf(part)
    return at < 0 ? refs[i].length : at
  },
  utf8: i => pin(encoder.encode(refs[i])),
  copy_bytes: (i, offset, start, count) => policy.bytes.set(refs[i].subarray(offset, offset + count), start),
  decode_bytes: (start, count) => pin(decoder.decode(policy.bytes.subarray(start, start + count))),
  numeric_item: (i, k) => refs[i][k] ?? 0,
  pop: i => pin(refs[i].pop()),
  dictionary: () => pin(Object.create(null)),
  reg: (g, i) => pin(refs[g].x(i)),
  unsigned_reg: (g, i) => pin(Number(refs[g].reg(i))),
  signed_word: (g, i) => refs[g].reg(i),
  guest_value: (g, ptr) => refs[ptr] ? pin(refs[g].objects.get(refs[ptr])?.value) : 0,
  record_of: (g, ptr) => refs[ptr] ? pin(refs[g].objects.get(refs[ptr])) : 0,
  indirect_record: (g, ptr) => {
    try {
      const address = refs[g].ptr?.(refs[ptr])
      if (address) return pin(refs[g].objects.get(address))
    } catch {} // An indirect Swift argument can point outside mapped memory.
    return 0
  },
  new_guest: (g, name, i, cls) => pin(refs[g].object(name, refs[i] ?? null, refs[cls])),
  guest_result: (g, i) => refs[g].ret(refs[i] ?? 0),
  swift_string: (g, i) => refs[g].retPair(refs[i] ?? null),
  type_class: i => typeClasses.has(refs[i]),
  publish_filter: (kind, positive, negative, objc, swift) => {
    filters.set(kind, [refs[positive], refs[negative]])
    objcFilters.set(refs[objc], kind)
    if (swift) photoSymbols.set(refs[swift], kind)
  },
  filter_kind: selector => pin(objcFilters.get(selector)),
  filter_list: (kind, negative) => pin(filters.get(refs[kind])?.[+negative]),
  tag_index: mime => pin(mime ? mimes : extensions),
  registry: isDynamic => pin(isDynamic ? dynamic : declared),
  ordinal: i => ordinals.get(refs[i]) ?? 0,
  catalog_entry: n => pin(builtins[n]),
  freeze: i => { Object.freeze(refs[i]); return i },
  publish: (i, swift, constant) => {
    const entry = refs[i]
    if (swift) typeSymbols.set(refs[swift], entry)
    if (constant) typeSymbols.set(refs[constant], entry)
    catalog[entry.identifier] = entry
    ordinals.set(entry.identifier, builtins.length)
    return builtins.push(entry) - 1
  },
})

call(policy.load_catalog)
call(policy.type_symbols, typeSymbols)
call(policy.photo_symbols, photoSymbols)
call(policy.load_filters)
const typeClasses = new Set(value(policy.type_classes))

export const UTTYPE_CATALOG = Object.freeze(catalog)
export const UT_TAG_CLASS_FILENAME_EXTENSION = policy.extension_class()
export const UT_TAG_CLASS_MIME_TYPE = policy.mime_class()
export const uttypeHostNames = new Set([...typeClasses, ...typeSymbols.keys()])

function normalizeId(raw) {
  const str = raw && typeof raw === 'object' ? raw.identifier : raw
  return typeof str === 'string' ? str.trim() || null : null
}

function bridgeConformanceId(id) {
  return !!id && (catalog[id] !== undefined ||
    (id.startsWith('dyn.') && !dynamic.has(id) && !declared.has(id)))
}

export function uttypeConforms(id, ancestorId) {
  const child = normalizeId(id)
  const parent = normalizeId(ancestorId)
  if (!child || !parent) return false
  const n = ordinals.get(child)
  if (n) return policy.builtin_conforms(n, ordinals.get(parent) ?? 0)
  if (bridgeConformanceId(child) && bridgeConformanceId(parent)) {
    return uttypeBridge.uttype_conforms(child, parent)
  }
  return call(policy.conforms, child, parent)
}

function bridgeResolveTag(spec, parent) {
  const parentId = parent ?? ''
  if (spec.filenameExtension !== undefined || spec.ext !== undefined) {
    const raw = spec.filenameExtension ?? spec.ext
    if (typeof raw !== 'string') return undefined
    return uttypeBridge.uttype_resolve_extension(raw, parentId)
  }
  if (spec.mimeType !== undefined || spec.mime !== undefined) {
    const raw = spec.mimeType ?? spec.mime
    if (typeof raw !== 'string') return undefined
    return uttypeBridge.uttype_resolve_mime(raw, parentId)
  }
  if (typeof spec.tag === 'string' && typeof spec.tagClass === 'string') {
    return uttypeBridge.uttype_resolve_tag(spec.tag, spec.tagClass, parentId)
  }
  return undefined
}

// Cache only scalar keys for the common immutable tag lookups. The caller
// may mutate or reuse a spec object, so never use its identity as a key.
const tagCache = new Map()
export function resolveUTType(spec) {
  if (typeof spec === 'string') {
    const id = uttypeBridge.uttype_normalize_identifier(spec)
    return id ? catalog[id] ?? value(policy.resolve_id, id) ?? null : null
  }
  if (!spec || typeof spec !== 'object') return null
  if (spec.identifier) {
    if (!spec.filenameExtension && !spec.ext && !spec.mimeType && !spec.mime && !spec.tag) {
      return resolveUTType(spec.identifier)
    }
    return value(policy.resolve_spec, spec) ?? null
  }
  const tag = spec.filenameExtension ?? spec.ext ?? spec.mimeType ?? spec.mime ?? spec.tag
  if (typeof tag !== 'string' || tag.length >= 256) return value(policy.resolve_spec, spec) ?? null
  const base = normalizeId(spec.conformingTo)
  const hit = tagCache.get(tag)
  if (hit && hit.base === base && hit.ext === spec.ext && hit.filenameExtension === spec.filenameExtension &&
      hit.mime === spec.mime && hit.mimeType === spec.mimeType && hit.tag === spec.tag && hit.tagClass === spec.tagClass) {
    return hit.entry
  }
  const { ext, filenameExtension, mime, mimeType, tagClass } = spec
  const cacheable = [ext, filenameExtension, mime, mimeType, spec.tag, tagClass, base].every(s =>
    s == null || typeof s === 'string' && s.length < 256)
  const cacheEntry = entry => {
    if (tagCache.size >= 256) tagCache.clear()
    tagCache.set(tag, { ext, filenameExtension, mime, mimeType, tag: spec.tag, tagClass, base, entry })
    return entry
  }
  const resolved = bridgeResolveTag(spec, base)
  if (resolved !== undefined) {
    if (!resolved) return null
    const builtin = catalog[resolved]
    if (builtin) return cacheable ? cacheEntry(builtin) : builtin
  }
  const entry = value(policy.resolve_spec, spec) ?? null
  if (entry && cacheable) return cacheEntry(entry)
  return entry
}

export function isUTTypeClass(name) { return typeClasses.has(name) }
export function createUTTypeObject(g, entry) { return value(policy.type_object, g, entry) }

export function uttypeMessage(g, obj, nameOrSelector, maybeSelector) {
  const hasName = typeof maybeSelector === 'string'
  const name = hasName ? nameOrSelector : g.objName(obj)
  const selector = hasName ? maybeSelector : nameOrSelector
  return isUTTypeClass(name) && typeof selector === 'string' && selector.length <= 128 &&
    call((guest, receiver) => policy.type_message(guest, receiver, selector), g, obj)
}

export function uttypeImport(g, name) {
  const op = typeSymbols.get(name)
  if (!op) return false
  return typeof op === 'string' ? call(guest => policy.type_import(guest, op), g) : call(policy.type_constant, g, op)
}

// The PhotosUI adapter supplies the browser picker, codec and guest-block
// services. No scoped reference (including the host) escapes these calls.
const photoClasses = new Set(value(policy.photo_classes))
const defaultAccept = value(policy.accept_list, null)
export const pickerPolicy = Object.freeze({
  names: new Set([...photoClasses, ...photoSymbols.keys()]),
  isClass: name => photoClasses.has(name),
  accept(filter) {
    const list = filter ? filters.get(filter.kind)?.[0] ?? value(policy.accept_list, filter) : defaultAccept
    return list.slice()
  },
  provide: (h, g, options) => value(policy.create_provider, h, g, options),
  item: (h, g, options) => value(policy.create_picker_item, h, g, options),
  present: (h, g, obj) => value(policy.present_picker, h, g, obj),
  deliver: (h, g, id, files) => call(policy.deliver_selection, h, g, id, files),
  complete: (h, g, job) => call(policy.complete_load, h, g, job),
  message(h, g, obj, name, selector) {
    return photoClasses.has(name) && typeof selector === 'string' && selector.length <= 128 &&
      call((host, guest, receiver) => policy.photo_message(host, guest, receiver, name, selector), h, g, obj)
  },
  imported(h, g, name) {
    const op = photoSymbols.get(name)
    return !!op && call(policy.photo_import, h, g, op)
  },
})
