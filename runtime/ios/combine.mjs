// Combine's publisher graph and dispatch live in Oil. JS keeps only the VM
// calling convention, object references, mutable property hooks and clocks.
import { invokeGuestBlock, retainGuestBlock } from './services.mjs'
import { oilRefs } from '../oil-refs.mjs'
import makeCombine from '../wasm/combine.mjs'

const APPLE_EPOCH_SEC = 978307200
const { refs, pin, access, methods, call, value } = oilRefs({ preserveNull: true })
const bindings = new WeakMap()
const oil = makeCombine({
  ...access, ...methods,
  mark: () => refs.length,
  reset: n => { refs.length = n },
  null_ref: () => pin(null),
  is_nil: i => refs[i] == null,
  is_number: i => typeof refs[i] === 'number',
  is_function: i => typeof refs[i] === 'function',
  is_object: i => refs[i] !== null && typeof refs[i] === 'object',
  is_bytes: i => refs[i] instanceof Uint8Array,
  is_set: i => refs[i] instanceof Set,
  flag: (i, k) => !!refs[i]?.[k],
  method: (i, k) => typeof refs[i]?.[k] === 'function',
  at_index: (i, k, v) => refs[i][k] === refs[v],
  index_after: (i, v) => refs[i].indexOf(refs[v]) + 1,
  notify: (i, k, arg) => { refs[i][k](refs[arg]) },
  guest_value: (g, i) => pin(refs[g]?.objects?.get(refs[i])?.value),
  has: (i, k) => k in refs[i],
  set_key: (i, k, v) => { refs[i][refs[k]] = refs[v] },
  new_set: () => pin(new Set()),
  set_add: (i, v) => refs[i].add(refs[v]),
  remove(i, v) {
    const list = refs[i], index = list.indexOf(refs[v])
    if (index >= 0) list.splice(index, 1)
  },
  drain: i => pin(refs[i].splice(0)),
  split: (s, sep) => pin(refs[s].split(sep)),
  count_arg: i => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(Number(refs[i]) || 0))),
  positive_finite: i => Number.isFinite(refs[i]) && refs[i] > 0,
  milliseconds: i => pin(Number(refs[i]) * 1000),
  ratio: (a, b) => pin(a / b),
  add: (a, b) => pin(refs[a] + refs[b]),
  subtract: (a, b) => pin(refs[a] - refs[b]),
  le: (a, b) => refs[a] <= refs[b],
  now_ms: g => pin(nowMs(refs[g])),
  date_now: () => pin(Date.now() / 1000 - APPLE_EPOCH_SEC),
  date_seconds: i => pin(refs[i].getTime() / 1000 - APPLE_EPOCH_SEC),
  signed_word(i) {
    const bytes = refs[i]
    return pin(Number(new DataView(bytes.buffer, bytes.byteOffset, 8).getBigInt64(0, true)))
  },
  stage_bytes: (i, offset, start, count) => oil.bytes.set(refs[i].subarray(offset, offset + count), start),
  identical: (a, b) => Object.is(refs[a], refs[b]),
  equal_item: (a, b) => oil.values_equal(a, b),
  box_item: (g, v) => oil.box(g, v),
  call0: i => (0, refs[i])(),
  call1: (i, a) => pin((0, refs[i])(refs[a])),
  call2: (i, a, b) => pin((0, refs[i])(refs[a], refs[b])),
  // Copy ordinary values out of the frame before installing any delayed work.
  callback(g, method, i, j) {
    const fn = oil[method], guest = refs[g], owner = refs[i], context = refs[j]
    const bound = arg => call(fn, guest, owner, context, arg)
    bindings.set(bound, { method, owner, context })
    return pin(bound)
  },
  bound_to(i, key, method) {
    const entry = bindings.get(refs[i]?.[key])
    return entry?.method === method && entry.owner === refs[i]
  },
  forward(i, key, method, arg) {
    const owner = refs[i], target = owner[key], entry = bindings.get(target)
    if (entry?.method === method && entry.owner === owner && typeof entry.context === 'function') {
      (0, entry.context)(refs[arg])
    } else target.call(owner, refs[arg])
  },
  subscribe_method(g, i) {
    const guest = refs[g], plan = refs[i]
    const subscribe = sub => value(oil.subscribe, guest, plan, sub)
    bindings.set(subscribe, { guest, plan })
    return pin(subscribe)
  },
  subscription_plan(g, i) {
    if (!i) return 0
    const entry = bindings.get(Object.getOwnPropertyDescriptor(refs[i], 'subscribe')?.value)
    return entry && entry.guest === refs[g] ? pin(entry.plan) : 0
  },
  observe_cancel(g, i, j, k) {
    const guest = refs[g], link = refs[j], downstream = refs[k]
    Object.defineProperty(refs[i], 'cancelled', {
      enumerable: true, configurable: true,
      get: () => link.cancelled || downstream.cancelled,
      set: v => call(oil.change_cancelled, guest, link, v),
    })
  },
  wrapped_property(i, j) {
    const subject = refs[j]
    Object.defineProperty(refs[i], 'wrappedValue', {
      enumerable: true, configurable: true,
      get: () => subject.value, set: v => subject.send(v),
    })
  },
  timer_methods(g, i) {
    const guest = refs[g], timer = refs[i]
    timer.connect = () => value(oil.connect, guest, timer)
    timer.autoconnect = () => value(oil.autoconnect, guest, timer)
  },
  future_promise(g, s) {
    const guest = refs[g], state = refs[s]
    const promise = result => call(oil.resolve_future, guest, state, 0, result)
    promise.success = v => call(oil.resolve_future, guest, state, 0, { type: 'success', value: v })
    promise.failure = err => call(oil.resolve_future, guest, state, 0, { type: 'failure', error: err })
    return pin(promise)
  },
  write_words: (g, ptr, values) => refs[g].put(refs[ptr], ...refs[values]),
  read_word: (g, ptr) => pin(Number(refs[g].word(refs[ptr]))),
  deref(g, ref) {
    try { return pin(refs[g]?.ptr?.(refs[ref])) } catch { return 0 }
  },
  retain: (g, b) => pin(retainGuestBlock(refs[g], refs[b])),
  block0: (g, b) => invokeGuestBlock(refs[g], refs[b]),
  block1: (g, b, a) => pin(Number(invokeGuestBlock(refs[g], refs[b], refs[a]))),
  block2: (g, b, a, c) => pin(Number(invokeGuestBlock(refs[g], refs[b], refs[a], refs[c]))),
  metadata_size(g, meta) {
    try {
      const n = refs[g].sizeOf?.(refs[meta])
      return Number.isSafeInteger(n) ? n : 0
    } catch { return 0 }
  },
  try_read(g, ptr, n) {
    try { return pin(refs[g].read?.(refs[ptr], n)) } catch { return 0 }
  },
  allocate: (g, n) => pin(refs[g].alloc(n)),
  write_bytes: (g, ptr, v) => refs[g].write(refs[ptr], refs[v]),
  write_word: (g, ptr, v) => refs[g].put(refs[ptr], BigInt.asUintN(64, BigInt(refs[v]))),
  write_double(g, ptr, v) {
    const bytes = new Uint8Array(8)
    new DataView(bytes.buffer).setFloat64(0, refs[v], true)
    refs[g].write(refs[ptr], bytes)
  },
  is_bigint: i => typeof refs[i] === 'bigint',
  integral: i => Number.isInteger(refs[i]),
  tuple_member: (g, v) => oil.nested_tuple(g, v),
  invoke_swift(g, cb, x0, x1, x8) {
    const { fn, ctx } = refs[cb]
    const regs = { 20: ctx, 21: 0 }
    if (x0) regs[0] = refs[x0]
    if (x1) regs[1] = refs[x1]
    if (x8) regs[8] = refs[x8]
    return pin(refs[g].call(fn, regs)?.[0])
  },
  reg: (g, i) => pin(refs[g].x(i)),
  signed_reg: (g, i) => pin(Number(BigInt.asIntN(64, refs[g].reg(i)))),
  low_bit: i => typeof refs[i] === 'bigint' ? (refs[i] & 1n) !== 0n : (refs[i] & 1) !== 0,
  contains: (s, term) => refs[s].includes(term),
  ends: (s, term) => refs[s].endsWith(term),
})

const classes = new Set(value(oil.classes))
export const combineHostNames = new Set(value(oil.symbols))
export function isCombineClass(name) {
  return typeof name === 'string' && (classes.has(name) || name.startsWith('Combine.') ||
    name.startsWith('_TtGC7Combine') || name.startsWith('_TtC7Combine'))
}

function nowMs(g) {
  if (typeof g?._combineClock === 'function') return g._combineClock()
  if (typeof g?._combineNowMs === 'number') return g._combineNowMs
  return performance.now()
}

export function createCancellable(g, action = null) { return value(oil.cancellable, g, action) }
export function storeCancellable(g, token, bag) { call(oil.store, g, token, bag) }
export function cancelAllCancellables(g, bag) { call(oil.cancel_bag, g, bag) }
export function createSubject(g, spec, initial) { return value(oil.subject, g, spec, initial) }
export function createPublished(g, initial, hook = null) { return value(oil.published, g, initial, hook) }
export function createJust(g, v) { return value(oil.just, g, v) }
export function createEmpty(g, immediate = true) { return value(oil.empty, g, immediate) }
export function createFail(g, error) { return value(oil.failure, g, error) }
export function createFuture(g, executor) { return value(oil.future, g, executor) }
export function createDeferred(g, factory) { return value(oil.deferred, g, factory) }
export function postCombineNotification(g, name, object = 0, info = null) { return value(oil.post, g, name, object, info) }
export function createNotificationPublisher(g, name, object = 0, center = 0) { return value(oil.notification, g, name, object, center) }
export function createTimerPublisher(g, interval, options = {}) { return value(oil.timer, g, interval, options.tolerance) }
export function publishValue(g, pub, v) { return call(oil.publish, g, pub, v) }
export function finishPublisher(g, pub, error = null) { return call(oil.end_publisher, g, pub, error) }
export function resumeCombineWaiter(g, waiter) { return call(oil.resume, g, waiter) }
export function flushCombineWaiters(g, now) { return call(oil.flush, g, now) }
export function sinkPublisher(g, pub, receive, complete = null) { return value(oil.sink, g, pub, receive, complete) }
export function assignPublisher(g, pub, path, target) { return value(oil.assign, g, pub, path, target) }
export function eraseToAnyPublisher(g, pub) { return value(oil.erase, g, pub) }
export function mapPublisher(g, pub, fn) { return value(oil.operate, g, pub, 'map', fn, undefined) }
export function compactMapPublisher(g, pub, fn) { return value(oil.operate, g, pub, 'compactMap', fn, undefined) }
export function filterPublisher(g, pub, fn) { return value(oil.operate, g, pub, 'filter', fn, undefined) }
export function removeDuplicatesPublisher(g, pub, fn = null) { return value(oil.operate, g, pub, 'removeDuplicates', fn, undefined) }
export function dropFirstPublisher(g, pub, count = 1) { return value(oil.operate, g, pub, 'dropFirst', count, undefined) }
export function prefixPublisher(g, pub, count) { return value(oil.operate, g, pub, 'prefix', count, undefined) }
export function firstPublisher(g, pub, fn = null) { return value(oil.first, g, pub, fn) }
export function scanPublisher(g, pub, seed, fn) { return value(oil.operate, g, pub, 'scan', seed, fn) }
export function combineLatestPublishers(g, ...pubs) { return value(oil.multiple, g, 'combineLatest', pubs) }
export function mergePublishers(g, ...pubs) { return value(oil.multiple, g, 'merge', pubs) }
export function zipPublishers(g, ...pubs) { return value(oil.multiple, g, 'zip', pubs) }
export function debouncePublisher(g, pub, due, scheduler = null) { return value(oil.operate, g, pub, 'debounce', due, scheduler) }
export function throttlePublisher(g, pub, interval, scheduler = null, latest = true) { return value(oil.throttle_op, g, pub, interval, scheduler, latest) }
export function flatMapPublisher(g, pub, transformOrMax, maybeTransform = null) {
  const isMaxFirst = typeof transformOrMax === 'number'
  const fn = isMaxFirst ? maybeTransform : transformOrMax
  const max = isMaxFirst ? transformOrMax : maybeTransform
  return value(oil.flat_map, g, pub, fn, max)
}
export function switchToLatestPublisher(g, pub) { return value(oil.operate, g, pub, 'switchToLatest', undefined, undefined) }
export function catchPublisher(g, pub, handler) { return value(oil.operate, g, pub, 'catch', handler, undefined) }
export function replaceErrorPublisher(g, pub, output) { return value(oil.operate, g, pub, 'replaceError', output, undefined) }
export function mapErrorPublisher(g, pub, transform) { return value(oil.operate, g, pub, 'mapError', transform, undefined) }
export function handleEventsPublisher(g, pub, handlers = {}) { return value(oil.handle_events, g, pub, handlers) }
export function receiveOnPublisher(g, pub, scheduler = 'main') { return value(oil.operate, g, pub, 'receiveOn', scheduler, undefined) }

// Most imports belong to another framework. Avoid allocating a reference
// frame for those on the Foundation dispatch path.
export function combineImport(g, name) {
  if (!name.startsWith('_$s7Combine') && !name.startsWith('_$sSo20NSNotificationCenterC7Combine') &&
      !name.startsWith('_$sSo7NSTimerC7Combine') && name !== '__combine_notification_trampoline') return false
  return call(oil.swift_import, g, name)
}
export function combineMessage(g, obj, nameOrSelector, maybeSelector) {
  const explicit = typeof maybeSelector === 'string'
  const name = explicit ? nameOrSelector : g.objName(obj)
  return isCombineClass(name) && call(oil.message, g, obj, name, explicit ? maybeSelector : nameOrSelector)
}
