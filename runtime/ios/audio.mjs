import { oilRefs } from '../oil-refs.mjs'
import makeAudio from '../wasm/iosaudio.mjs'
import { invokeGuestBlock, retainGuestBlock } from './services.mjs'

// Commands and guest records keep the actual values. Oil references exist for
// one synchronous entry, including when a host callback re-enters another VM.
const { refs, pin, call, value, access, methods } = oilRefs()
let guest
function enter(g, fn, ...args) {
  const previous = guest, saved = refs.length
  guest = g
  try { return fn(...args) }
  finally { refs.length = saved; guest = previous }
}

function notify(delegate, selector, a, b, deferred) {
  const g = guest
  function invoke() {
    let method
    try { method = g.method(g.ptr(delegate), selector) } catch { return }
    if (method?.imp) g.call(method.imp, { 0: delegate, 1: method.sel, 2: a, 3: b, 21: 0 })
  }
  if (deferred) g.workQueue.push(invoke)
  else invoke()
}

function bits(number) {
  floats[0] = number
  return oil.cells[0]
}
const oil = makeAudio({
  ...access, ...methods,
  mark: () => refs.length,
  reset: saved => { refs.length = saved },
  guest: () => pin(guest),
  is_object: i => refs[i] !== null && typeof refs[i] === 'object',
  is_bytes: i => refs[i] instanceof Uint8Array,
  is_number: i => typeof refs[i] === 'number',
  as_number: i => Number.isInteger(refs[i]) ? refs[i] : 0,
  new_set: () => pin(new Set()),
  set_add: (i, k) => refs[i].add(refs[k]),
  data_view(i) {
    const data = refs[i]
    return pin(new DataView(data.buffer, data.byteOffset, data.byteLength))
  },
  le16: (i, offset) => refs[i].getUint16(offset, true),
  le32: (i, offset) => refs[i].getUint32(offset, true),
  float_bits: i => bits(Number(refs[i])),
  float_ref: () => pin(floats[0]),
  reg: i => guest.x(i),
  reg_ref: i => pin(guest.x(i)),
  raw_reg: i => guest.reg(i),
  single_bits: () => guest.reg('D0') ?? 0,
  double_bits: i => bits(guest.double(i)),
  set_single: word => guest.reg('D0', BigInt(word)),
  set_double: i => guest.double(0, refs[i]),
  guest_ret: n => guest.ret(n),
  guest_ret_word: () => guest.ret(oil.cells[0]),
  guest_record: address => pin(guest.objects.get(address)),
  class_name: address => pin(guest.objName(address)),
  make_object: (name, i) => guest.object(name, refs[i]),
  shared_object: (name, i) => guest.sharedObject(name, refs[i]),
  alloc: length => guest.alloc(length),
  write_word: (address, n) => guest.put(address, n),
  write32: (address, n) => guest.put32(address, n),
  retain_block: ptr => retainGuestBlock(guest, ptr),
  enqueue_block(ptr, withError) {
    const g = guest
    g.workQueue.push(() => withError ? invokeGuestBlock(g, ptr, 0) : invokeGuestBlock(g, ptr))
  },
  notify,
  info: (kind, fields) => guest.info?.(kind, refs[fields]),
  emit(i) {
    if (typeof guest.options?.audio === 'function') guest.options.audio(refs[i])
  },
})
const floats = new Float64Array(oil.cells.buffer, oil.cells.byteOffset, 1)

// Keep other frameworks' selectors and imports off the Wasm path.
const classes = new Map(), symbols = new Map()
call(oil.registry, classes, symbols)
export const audioHostNames = new Set(symbols.keys())
export const isAudioClass = name => classes.has(name)
export const parseWavHeader = data => value(oil.wav_header, data) ?? null

export function audioImport(g, name) {
  const op = symbols.get(name)
  return !!op && enter(g, oil.audio_import, op)
}
export function audioMessage(g, obj, nameOrSelector, maybeSelector) {
  const explicit = maybeSelector !== undefined
  const kind = classes.get(explicit ? nameOrSelector : g.objName(obj))
  const selector = explicit ? maybeSelector : nameOrSelector
  return !!kind && typeof selector === 'string' && selector.length < 256 && enter(g, oil.message, obj, kind, selector)
}
export function finishPlayback(g, playerId, success = true) {
  return enter(g, call, oil.finish, playerId, success)
}
export function cleanupAudio(g) {
  enter(g, oil.cleanup)
}
