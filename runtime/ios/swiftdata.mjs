// SwiftData, Core Data, NSPredicate and NSSortDescriptor share one Oil
// runtime. The bridge stores ordinary guest objects and supplies VM access,
// JS intrinsics and synchronous methods that re-enter the module.
import { invokeGuestBlock, retainGuestBlock } from './services.mjs'
import { oilRefs } from '../oil-refs.mjs'
import makeSwiftData from '../wasm/swiftdata.mjs'

const APPLE_EPOCH_SEC = 978307200
const { refs, pin, access, methods, call, value } = oilRefs({ preserveNull: true })
const cache = new Map()
const columns = new WeakMap()
const oil = makeSwiftData({
  ...access, ...methods,
  retain_block: (g, b) => pin(retainGuestBlock(refs[g], refs[b])),
  invoke_block: (g, b) => invokeGuestBlock(refs[g], refs[b]),
  block_callback(g, b) {
    const guest = refs[g], block = refs[b]
    return pin(() => invokeGuestBlock(guest, block))
  },
  reg: (g, i) => pin(refs[g].x(i)),
  signed_reg: (g, i) => pin(Number(BigInt.asIntN(64, refs[g].reg(i)))),
  low_bit: i => (refs[i] & 1) !== 0,
  clear_error: g => refs[g].reg(21, 0n),
  set_error: (g, err) => refs[g].reg(21, BigInt(refs[err] || 0)),
  contains: (s, term) => refs[s].includes(term),
  ends: (s, term) => refs[s].endsWith(term),
  compare_result: (g, order) => refs[g].ret(BigInt.asUintN(64, BigInt(order - 2))),
  raw_string(g, ref) {
    try { return pin(refs[g].string(refs[ref])) } catch { return pin('') }
  },
  stack_pointer(g) {
    try { return pin(refs[g].x('SP')) } catch { return 0 }
  },
  try_reg(g, i) {
    try { return pin(refs[g].x(i)) } catch { return 0 }
  },
  stack_word(g, sp, offset, floating) {
    try {
      const word = refs[g].word(refs[sp] + offset)
      if (!floating) return pin(Number(word))
      const view = new DataView(new ArrayBuffer(8))
      view.setBigUint64(0, word, true)
      return pin(view.getFloat64(0, true))
    } catch { return 0 }
  },
  load_completion(g, b, desc) {
    const guest = refs[g]
    invokeGuestBlock(guest, retainGuestBlock(guest, refs[b]), refs[desc], 0)
  },
  count_arg: i => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(Number(refs[i]) || 0))),
  locale_order(a, b, numeric) {
    const options = numeric ? { numeric: true, sensitivity: 'base' } : undefined
    return Math.sign(refs[a].localeCompare(refs[b], undefined, options)) + 2
  },
  stable_sort(g, i, terms) {
    const guest = refs[g], order = refs[terms]
    refs[i].sort((a, b) => call(oil.compare_rows, guest, a, b, order) - 2)
  },
  from_epoch: i => pin(new Date((Number(refs[i]) + APPLE_EPOCH_SEC) * 1000)),
  to_epoch: i => pin(refs[i].getTime() / 1000 - APPLE_EPOCH_SEC),
  unbox_item: (g, v) => oil.unbox(g, v),
  box_item: (g, v) => oil.box(g, v),
  nested_path: (g, v, path) => oil.path(g, v, path),
  stage_number: i => { numbers[0] = Number(refs[i]) },
  read_number: () => pin(numbers[0]),
  predicate_cache: () => pin(cache),
  node_code: (i, k) => codes.get(refs[i]?.[k]) ?? 0,
  predicate_fn: (fn, record) => !!(0, refs[fn])(refs[record]),
  nested_predicate: (g, pred, record) => oil.evaluate_state(g, pred, record),
  code_at: (s, index) => index < refs[s].length ? refs[s].charCodeAt(index) : 65536,
  index_from(s, literal, start) {
    const end = refs[s].indexOf(literal, start)
    return end < 0 ? refs[s].length : end
  },
  upper: i => pin(refs[i].toUpperCase()),
  trim: i => pin(refs[i].trim()),
  trunc: i => pin(Math.trunc(Number(refs[i]))),
  less: (a, b) => refs[a] < refs[b],
  strip_marks: i => pin(refs[i].normalize('NFD').replace(/\p{M}/gu, '')),
  regexp(target, pattern, flags) {
    try { return new RegExp(refs[pattern], flags).test(refs[target]) } catch { return false }
  },
  raise_error: i => { throw new Error(refs[i]) },
  mark: () => refs.length,
  reset: n => { refs.length = n },
  null_ref: () => pin(null),
  is_nil: i => refs[i] == null,
  is_object: i => refs[i] !== null && typeof refs[i] === 'object',
  is_function: i => typeof refs[i] === 'function',
  is_number: i => typeof refs[i] === 'number',
  is_scalar(i) {
    const v = refs[i]
    return v === null || typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean'
  },
  is_bytes: i => refs[i] instanceof Uint8Array,
  is_map: i => refs[i] instanceof Map,
  is_set: i => refs[i] instanceof Set,
  flag: (i, k) => !!refs[i]?.[k],
  method: (i, k) => typeof refs[i]?.[k] === 'function',
  new_set: () => pin(new Set()),
  set_add: (i, v) => refs[i].add(refs[v]),
  dictionary: () => pin(Object.create(null)),
  copy_dictionary: i => pin(Object.assign(Object.create(null), refs[i])),
  remember_columns: (i, fields) => columns.set(refs[i], refs[fields]),
  known_columns: i => pin(columns.get(refs[i])),
  reserved_key: i => reserved.has(refs[i]),
  own: (i, k) => Object.hasOwn(refs[i], refs[k]),
  own_value: (i, k) => Object.hasOwn(refs[i], refs[k]) ? pin(refs[i][refs[k]]) : 0,
  set_key(i, k, v) {
    const key = refs[k]
    if (key === '__proto__') Object.defineProperty(refs[i], key, {
      value: refs[v], enumerable: true, writable: true, configurable: true,
    })
    else refs[i][key] = refs[v]
  },
  pop: i => pin(refs[i].pop()),
  new_date: ms => pin(new Date(refs[ms])),
  new_array: n => pin(new Array(n)),
  float_column: n => pin(new Float64Array(n)),
  new_bytes: i => pin(Uint8Array.from(refs[i])),
  byte_list: i => pin(Array.from(refs[i])),
  split: (i, separator) => pin(refs[i].split(separator)),
  numeric: i => pin(Number(refs[i])),
  plus_one: i => pin(Number(refs[i]) + 1),
  at_least: (i, j) => refs[i] >= refs[j],
  uri_part: i => pin(encodeURIComponent(refs[i])),
  record_key: (name, id) => pin(refs[name] + '\0' + refs[id]),
  range_error: message => { throw new RangeError(message) },
  model_methods(i) {
    const model = refs[i]
    model.get = key => model.fields[key]
    model.set = (key, v) => call(oil.set_field, model, key, v)
  },
  context_methods(g, i) {
    const guest = refs[g], ctx = refs[i]
    Object.defineProperty(ctx, 'hasChanges', {
      configurable: true, enumerable: true, get: () => call(oil.has_changes, ctx),
    })
    ctx.insert = model => value(oil.insert, guest, ctx, model)
    ctx.delete = model => call(oil.delete_model, guest, ctx, model)
    ctx.deleteWhere = (entity, predicate = null, args = []) => call(oil.delete_where, guest, ctx, entity, predicate, args)
    ctx.fetch = desc => value(oil.fetch, guest, ctx, desc)
    ctx.fetchCount = desc => call(oil.fetch_count, guest, ctx, desc)
    ctx.save = () => call(oil.save, guest, ctx)
    ctx.rollback = () => call(oil.rollback, ctx)
  },
})

const numbers = new Float64Array(oil.cells.buffer, oil.cells.byteOffset, 1)
const codes = value(oil.predicate_codes)
const reserved = value(oil.reserved_keys)
const classes = new Set(value(oil.classes))
export const swiftDataHostNames = new Set(value(oil.symbols))
export function isSwiftDataClass(name) {
  return typeof name === 'string' && (classes.has(name) || name.startsWith('SwiftData.') ||
    name.startsWith('_TtC9SwiftData') || name.startsWith('_TtGC9SwiftData'))
}

export function createModelConfiguration(g, opts = {}) { return value(oil.configuration, g, opts) }
export function createModelContainer(g, opts = {}) { return value(oil.container, g, opts) }
export function registerSwiftDataSchema(g, containerOrCtx, schema) { call(oil.register_container_schema, g, containerOrCtx, schema) }
export function createModelContext(g, owner) { return value(oil.model_context, g, owner) }
export function createSwiftDataModel(g, name, fields = {}) { return value(oil.model, g, name, fields) }
export function createFetchDescriptor(g, opts = {}) { return value(oil.descriptor, g, opts) }
export function snapshotSwiftData(g) { return value(oil.snapshot, g) }
export function restoreSwiftData(g, data) { call(oil.restore, g, data) }
export function sortRecords(records, descriptors, g = null) { return value(oil.sort_records, g, records, descriptors) }
export function evaluatePredicate(record, format, args = [], g = null) { return call(oil.evaluate, g, record, format, args) }

export function swiftDataImport(g, name) {
  if (!name.startsWith('_$s9SwiftData') && !name.startsWith('_$sSo21NSPersistentContainer') &&
      !name.startsWith('_$sSo14NSFetchRequest') && !name.startsWith('_$sSo11NSPredicate') &&
      !name.startsWith('_$sSo16NSSortDescriptor')) return false
  return call(oil.swift_import, g, name)
}
export function swiftDataMessage(g, obj, nameOrSelector, maybeSelector) {
  const explicit = typeof maybeSelector === 'string'
  const name = explicit ? nameOrSelector : g.objName(obj)
  return isSwiftDataClass(name) && call(oil.message, g, obj, name, explicit ? maybeSelector : nameOrSelector)
}
