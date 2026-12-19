import { invokeGuestBlock, retainGuestBlock } from './services.mjs'

const APPLE_EPOCH_SEC = 978307200

const COMBINE_CLASSES = new Set([
  'PassthroughSubject',
  'CurrentValueSubject',
  'AnyCancellable',
  'AnyPublisher',
  'CombinePublisher',
  'Published',
  'PublishedPublisher',
  'Just',
  'Empty',
  'Fail',
  'NotificationCenterPublisher',
  'TimerPublisher',
  'AutoconnectPublisher',
  'CombineSubscription',
  'ObservableObjectPublisher',
  'CombineScheduler',
])

export const combineHostNames = new Set([
  // Trampolines for guest blocks/timers
  '__combine_notification_trampoline',
  // PassthroughSubject
  '_$s7Combine18PassthroughSubjectCMa',
  '_$s7Combine18PassthroughSubjectCACyxq_GycfC',
  '_$s7Combine18PassthroughSubjectCACyxq_Gycfc',
  '_$s7Combine18PassthroughSubjectC4sendyyxF',
  '_$s7Combine18PassthroughSubjectC4sendyyytRszlF',
  '_$s7Combine18PassthroughSubjectC4send10completionyAA11SubscribersO10CompletionOy_q_G_tF',
  // CurrentValueSubject
  '_$s7Combine19CurrentValueSubjectCMa',
  '_$s7Combine19CurrentValueSubjectCyACyxq_GxcfC',
  '_$s7Combine19CurrentValueSubjectCyACyxq_Gxcfc',
  '_$s7Combine19CurrentValueSubjectC5valuexvg',
  '_$s7Combine19CurrentValueSubjectC5valuexvs',
  '_$s7Combine19CurrentValueSubjectC5valuexvM',
  '_$s7Combine19CurrentValueSubjectC4sendyyxF',
  '_$s7Combine19CurrentValueSubjectC4send10completionyAA11SubscribersO10CompletionOy_q_G_tF',
  // ObservableObjectPublisher
  '_$s7Combine25ObservableObjectPublisherCMa',
  '_$s7Combine25ObservableObjectPublisherCACycfC',
  '_$s7Combine25ObservableObjectPublisherC4sendyyF',
  // Published
  '_$s7Combine9PublishedVMa',
  '_$s7Combine9PublishedV9PublisherVMa',
  '_$s7Combine9PublishedV12wrappedValueACyxGx_tcfC',
  '_$s7Combine9PublishedV12initialValueACyxGx_tcfC',
  '_$s7Combine9PublishedV12wrappedValuexvg',
  '_$s7Combine9PublishedV12wrappedValuexvs',
  '_$s7Combine9PublishedV14projectedValueAC9PublisherVyx_Gvg',
  // AnyCancellable
  '_$s7Combine14AnyCancellableCMa',
  '_$s7Combine14AnyCancellableCyACyyccfC',
  '_$s7Combine14AnyCancellableCyACyyccfc',
  '_$s7Combine14AnyCancellableC6cancelyyF',
  '_$s7Combine14AnyCancellableC5store2inyShyACGz_tF',
  '_$s7Combine14AnyCancellableC5store2inyxz_tSmRzAC7ElementRtzlF',
  // Just, Empty, Fail, AnyPublisher
  '_$s7Combine4JustVMa',
  '_$s7Combine4JustVyACyxGxcfC',
  '_$s7Combine5EmptyVMa',
  '_$s7Combine5EmptyV19completeImmediatelyACyxq_GSb_tcfC',
  '_$s7Combine4FailVMa',
  '_$s7Combine4FailV5errorACyxq_Gq__tcfC',
  '_$s7Combine12AnyPublisherVMa',
  '_$s7Combine12AnyPublisherVyACyxq_Gqd__c7FailureQyd__Rs_6OutputQyd__RszAA0C0Rd__lufC',
  // Publisher operators
  '_$s7Combine9PublisherPAAE4sink12receiveValueAA14AnyCancellableCy6OutputQzc_ts5NeverO7FailureRtzlF',
  '_$s7Combine9PublisherPAAE4sink17receiveCompletion0D5ValueAA14AnyCancellableCyAA11SubscribersO0E0Oy_7FailureQzGc_y6OutputQzcFtF',
  '_$s7Combine9PublisherPAAE4sink17receiveCompletion0D5ValueAA14AnyCancellableCyAA11SubscribersO0E0Oy_7FailureQzGc_y6OutputQzctF',
  '_$s7Combine9PublisherPAAE6assign2to2onAA14AnyCancellableCs24ReferenceWritableKeyPathCyqd__6OutputQzG_qd__ts5NeverO7FailureRtzlF',
  '_$s7Combine9PublisherPAAE3mapyAA10PublishersO3MapVy_xqd__Gqd__6OutputQzclF',
  '_$s7Combine9PublisherPAAE10compactMapyAA10PublishersO07CompactD0Vy_xqd__Gqd__Sg6OutputQzclF',
  '_$s7Combine9PublisherPAAE6filteryAA10PublishersO6FilterVy_xGSb6OutputQzclF',
  '_$s7Combine9PublisherPAAE16removeDuplicatesAA10PublishersO06RemoveD0Vy_xGySQ6OutputRpzlF',
  '_$s7Combine9PublisherPAAE16removeDuplicates2byAA10PublishersO06RemoveD0Vy_xGSb6OutputQz_AItclF',
  '_$s7Combine9PublisherPAAE9dropFirstyAA10PublishersO4DropVy_xGSiF',
  '_$s7Combine9PublisherPAAE6prefixyAA10PublishersO6OutputVy_xGSiF',
  '_$s7Combine9PublisherPAAE5firstAA10PublishersO5FirstVy_xGyF',
  '_$s7Combine9PublisherPAAE5first5whereAA10PublishersO10FirstWhereVy_xGSb6OutputQzclF',
  '_$s7Combine9PublisherPAAE4scanyAA10PublishersO4ScanVy_xqd__Gqd___qd__qd___6OutputQztclF',
  '_$s7Combine9PublisherPAAE13combineLatestyAA10PublishersO07CombineD0Vy_xqd__Gqd__AaBRd__7FailureQyd__AHRtzlF',
  '_$s7Combine9PublisherPAAE13combineLatestyyAA10PublishersO07CombineD0Vy_xqd__Gqd__AaBRd__7FailureQyd__AHRtzlF',
  '_$s7Combine9PublisherPAAE5merge4withAA10PublishersO5MergeVy_xqd__Gqd___tAaBRd__7FailureQyd__AHRtz6OutputQyd__AIRtzlF',
  '_$s7Combine9PublisherPAAE3zipyAA10PublishersO3ZipVy_xqd__Gqd__AaBRd__7FailureQyd__AHRtzlF',
  '_$s7Combine9PublisherPAAE8debounce3for9scheduler7optionsAA10PublishersO8DebounceVy_xqd__G17SchedulerTimeType_6StrideQYd___qd__0I7OptionsQyd__SgtAA0H0Rd__lF',
  '_$s7Combine9PublisherPAAE7receive2on7optionsAA10PublishersO9ReceiveOnVy_xqd__Gqd___16SchedulerOptionsQyd__SgtAA9SchedulerRd__lF',
  '_$s7Combine9PublisherPAAE15eraseToAnyPublisherAA0eF0Vy6OutputQz7FailureQzGyF',
  // Connectable / NotificationCenter / Timer
  '_$s7Combine20ConnectablePublisherPAAE11autoconnectAA10PublishersO11AutoconnectVy_xGyF',
  '_$sSo20NSNotificationCenterC7CombineE9publisher3for6objectAC9PublisherVSo18NSNotificationNamea_yXlSgtF',
  '_$sSo7NSTimerC7CombineE7publish5every9tolerance2on2in7optionsAC14TimerPublisherCSd_SdSgSo9NSRunLoopCSo0jK4ModeaAL16SchedulerOptionsVSgtFZ',
  '_$sSo7NSTimerC7CombineE14TimerPublisherC7connectAA11Cancellable_pyF',
])

export function isCombineClass(name) {
  if (typeof name !== 'string' || !name.length) return false
  if (COMBINE_CLASSES.has(name)) return true
  if (name.startsWith('Combine.') || name.startsWith('_TtGC7Combine') || name.startsWith('_TtC7Combine')) return true
  return false
}

// --- Guest Clock & Value Helpers ---

function nowMs(g) {
  if (typeof g?._combineClock === 'function') return g._combineClock()
  if (typeof g?._combineNowMs === 'number') return g._combineNowMs
  return performance.now()
}

function sameBytes(a, b) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function valuesEqual(a, b) {
  if (Object.is(a, b)) return true
  if (a == null || b == null) return false
  if (a.__combineSwiftValue && b.__combineSwiftValue) {
    return sameBytes(a.bytes, b.bytes)
  }
  if (a instanceof Uint8Array && b instanceof Uint8Array) return sameBytes(a, b)
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime()
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!valuesEqual(a[i], b[i])) return false
    return true
  }
  return false
}

function wrapSwiftBytes(bytes, meta = 0) {
  return { __combineSwiftValue: true, bytes: bytes.slice(), meta }
}

function isSwiftValueBox(v) {
  return Boolean(v && typeof v === 'object' && v.__combineSwiftValue && v.bytes instanceof Uint8Array)
}

function safeSizeOf(g, meta, fallback = 8) {
  if (!meta || typeof g?.sizeOf !== 'function') return fallback
  try {
    const s = g.sizeOf(meta)
    return s > 0 && s <= 65536 ? s : fallback
  } catch {
    return fallback
  }
}

function readSwiftArg(g, ptr, meta = 0) {
  if (!ptr) return undefined
  const size = safeSizeOf(g, meta, 8)
  if (typeof g?.read === 'function') {
    try {
      const bytes = g.read(ptr, size)
      return wrapSwiftBytes(bytes, meta)
    } catch {
      return ptr
    }
  }
  return ptr
}

function materializeSwiftPtr(g, value, meta = 0) {
  if (isSwiftValueBox(value)) {
    const len = Math.max(8, value.bytes.length)
    const buf = g.alloc(len)
    g.write(buf, value.bytes)
    return { ptr: buf, size: value.bytes.length, meta: meta || value.meta || 0 }
  }
  const buf = g.alloc(16)
  if (typeof value === 'number') {
    if (Number.isInteger(value)) g.put(buf, BigInt.asUintN(64, BigInt(value)))
    else {
      const dv = new DataView(new ArrayBuffer(8))
      dv.setFloat64(0, value, true)
      g.write(buf, new Uint8Array(dv.buffer))
    }
    return { ptr: buf, size: 8, meta }
  }
  if (typeof value === 'bigint') {
    g.put(buf, BigInt.asUintN(64, value))
    return { ptr: buf, size: 8, meta }
  }
  if (typeof value === 'boolean') {
    g.put8 ? g.put8(buf, value ? 1 : 0) : g.put(buf, value ? 1 : 0)
    return { ptr: buf, size: 1, meta }
  }
  if (typeof value === 'string' && typeof g.pair === 'function') {
    const [lo, hi] = g.pair(value)
    g.put(buf, lo, hi)
    return { ptr: buf, size: 16, meta }
  }
  if (Array.isArray(value)) {
    // Pack tuple elements sequentially into guest buffer (e.g. combineLatest/zip)
    const parts = value.map(item => materializeSwiftPtr(g, item))
    const total = parts.reduce((sum, p) => sum + p.size, 0)
    const tupBuf = g.alloc(Math.max(8, total))
    let off = 0
    for (const p of parts) {
      g.write(tupBuf + off, g.read(p.ptr, p.size))
      off += p.size
    }
    return { ptr: tupBuf, size: total, meta }
  }
  g.put(buf, 0)
  return { ptr: buf, size: 8, meta }
}

function writeSwiftResult(g, outPtr, value, meta = 0) {
  if (!outPtr) return
  const mat = materializeSwiftPtr(g, value, meta)
  if (typeof g.read === 'function' && typeof g.write === 'function') {
    g.write(outPtr, g.read(mat.ptr, mat.size))
  }
}

function unwrapGuestObject(g, ref) {
  if (typeof ref !== 'number' || !ref) return ref === 0 ? null : ref
  const rec = g?.objects?.get(ref)
  if (!rec) return ref
  if (rec.name === 'NSNull') return null
  if (rec.name === 'NSString' || rec.name === 'NSNumber' || rec.name === 'NSDate' || rec.name === 'NSData') {
    return rec.value
  }
  return rec.value !== undefined ? rec.value : ref
}

function wrapGuestObject(g, value) {
  if (value === null || value === undefined) return 0
  if (typeof value === 'number' && g?.objects?.has(value)) return value
  if (typeof value === 'string') return g.object('NSString', value)
  if (typeof value === 'number') return g.object('NSNumber', value)
  if (typeof value === 'boolean') return g.object('NSNumber', value ? 1 : 0)
  if (value instanceof Uint8Array) return g.object('NSData', value.slice())
  if (value instanceof Date) return g.object('NSDate', value.getTime() / 1000 - APPLE_EPOCH_SEC)
  if (Array.isArray(value)) return g.object('NSArray', value.map(v => wrapGuestObject(g, v)))
  if (isSwiftValueBox(value)) {
    const dv = new DataView(value.bytes.buffer, value.bytes.byteOffset, value.bytes.byteLength)
    if (value.bytes.length === 8) return g.object('NSNumber', Number(dv.getBigInt64(0, true)))
    return g.object('NSData', value.bytes.slice())
  }
  if (typeof value === 'object') return g.object('NSDictionary', value)
  return 0
}

function resolvePublisherState(g, pubOrRef) {
  if (!pubOrRef) return null
  if (typeof pubOrRef === 'object' && typeof pubOrRef.subscribe === 'function') return pubOrRef
  if (typeof pubOrRef === 'number') {
    const direct = g?.objects?.get(pubOrRef)?.value
    if (direct && typeof direct.subscribe === 'function') return direct
    // Swift protocol extension passes pointer to struct containing ref
    if (typeof g?.ptr === 'function') {
      try {
        const inner = g.ptr(pubOrRef)
        const indirect = inner ? g.objects.get(inner)?.value : null
        if (indirect && typeof indirect.subscribe === 'function') return indirect
      } catch {}
    }
  }
  return null
}

function resolveCancellableState(g, refOrObj) {
  if (!refOrObj) return null
  if (typeof refOrObj === 'object' && typeof refOrObj.cancel === 'function') return refOrObj
  if (typeof refOrObj === 'number') {
    const rec = g?.objects?.get(refOrObj)
    if (rec?.value && typeof rec.value.cancel === 'function') return rec.value
  }
  return null
}

function allocPublisherObj(g, className, state) {
  const ref = g.object(className, state)
  state.ref = ref
  state.className = className
  return ref
}

// --- Callback Invocation (JS Function, ObjC Block, Swift Closure) ---

function makeValueCallback(g, cb) {
  if (!cb) return () => {}
  if (typeof cb === 'function') return cb
  if (typeof cb === 'number') {
    const retained = retainGuestBlock(g, cb)
    return val => invokeGuestBlock(g, retained, wrapGuestObject(g, val))
  }
  if (cb.kind === 'block') {
    const retained = retainGuestBlock(g, cb.block)
    return val => invokeGuestBlock(g, retained, wrapGuestObject(g, val))
  }
  if (cb.kind === 'swift') {
    const fn = cb.fn
    const ctx = cb.ctx || 0
    const meta = cb.meta || 0
    return val => {
      if (!fn) return
      const mat = materializeSwiftPtr(g, val, meta)
      g.call(fn, { 0: mat.ptr, 20: ctx, 21: 0 })
    }
  }
  return () => {}
}

function makeCompletionCallback(g, cb) {
  if (!cb) return () => {}
  if (typeof cb === 'function') return cb
  if (typeof cb === 'number') {
    const retained = retainGuestBlock(g, cb)
    return comp => {
      const errObj = comp?.type === 'failure' ? wrapGuestObject(g, comp.error) : 0
      invokeGuestBlock(g, retained, comp?.type === 'failure' ? 1 : 0, errObj)
    }
  }
  if (cb.kind === 'block') {
    const retained = retainGuestBlock(g, cb.block)
    return comp => {
      const errObj = comp?.type === 'failure' ? wrapGuestObject(g, comp.error) : 0
      invokeGuestBlock(g, retained, comp?.type === 'failure' ? 1 : 0, errObj)
    }
  }
  if (cb.kind === 'swift') {
    const fn = cb.fn
    const ctx = cb.ctx || 0
    return comp => {
      if (!fn) return
      if (comp?.type === 'failure') {
        const errRef = typeof comp.error === 'number' ? comp.error : wrapGuestObject(g, comp.error)
        g.call(fn, { 0: errRef || 1, 1: 1, 20: ctx, 21: 0 })
      } else {
        g.call(fn, { 0: 0, 1: 0, 20: ctx, 21: 0 })
      }
    }
  }
  return () => {}
}

function makeTransformCallback(g, cb, { isBool = false, isOptional = false, outMeta = 0 } = {}) {
  if (typeof cb === 'function') return cb
  if (typeof cb === 'number') {
    const retained = retainGuestBlock(g, cb)
    return val => {
      const res = Number(invokeGuestBlock(g, retained, wrapGuestObject(g, val)))
      if (isBool) return res !== 0
      if (isOptional && res === 0) return null
      return unwrapGuestObject(g, res)
    }
  }
  if (cb?.kind === 'block') {
    const retained = retainGuestBlock(g, cb.block)
    return val => {
      const res = Number(invokeGuestBlock(g, retained, wrapGuestObject(g, val)))
      if (isBool) return res !== 0
      if (isOptional && res === 0) return null
      return unwrapGuestObject(g, res)
    }
  }
  if (cb?.kind === 'swift') {
    const fn = cb.fn
    const ctx = cb.ctx || 0
    const inMeta = cb.inMeta || 0
    const resultMeta = cb.outMeta || outMeta || 0
    return val => {
      const mat = materializeSwiftPtr(g, val, inMeta)
      if (isBool) {
        const regs = g.call(fn, { 0: mat.ptr, 20: ctx, 21: 0 })
        return (regs[0] & 1n) !== 0n
      }
      const outSize = safeSizeOf(g, resultMeta, 8)
      const allocSize = isOptional ? outSize + 8 : Math.max(8, outSize)
      const outBuf = g.alloc(allocSize)
      g.call(fn, { 0: mat.ptr, 8: outBuf, 20: ctx, 21: 0 })
      if (isOptional) {
        const tag = g.byte(outBuf + outSize)
        if ((tag & 1) !== 0) return null
      }
      return wrapSwiftBytes(g.read(outBuf, outSize), resultMeta)
    }
  }
  return v => v
}

function makeBinaryCallback(g, cb, { isBool = false, outMeta = 0 } = {}) {
  if (typeof cb === 'function') return cb
  if (cb?.kind === 'swift') {
    const fn = cb.fn
    const ctx = cb.ctx || 0
    return (a, b) => {
      const matA = materializeSwiftPtr(g, a)
      const matB = materializeSwiftPtr(g, b)
      if (isBool) {
        const regs = g.call(fn, { 0: matA.ptr, 1: matB.ptr, 20: ctx, 21: 0 })
        return (regs[0] & 1n) !== 0n
      }
      const outSize = safeSizeOf(g, cb.outMeta || outMeta, 8)
      const outBuf = g.alloc(Math.max(8, outSize))
      g.call(fn, { 0: matA.ptr, 1: matB.ptr, 8: outBuf, 20: ctx, 21: 0 })
      return wrapSwiftBytes(g.read(outBuf, outSize), cb.outMeta || outMeta)
    }
  }
  if (typeof cb === 'number' || cb?.kind === 'block') {
    const block = retainGuestBlock(g, typeof cb === 'number' ? cb : cb.block)
    return (a, b) => {
      const res = Number(invokeGuestBlock(g, block, wrapGuestObject(g, a), wrapGuestObject(g, b)))
      return isBool ? res !== 0 : unwrapGuestObject(g, res)
    }
  }
  return (a, b) => valuesEqual(a, b)
}

// --- AnyCancellable ---

export function createCancellable(g, cancelAction = null) {
  let onCancel = null
  if (typeof cancelAction === 'function') {
    onCancel = cancelAction
  } else if (typeof cancelAction === 'number' && cancelAction) {
    const retained = retainGuestBlock(g, cancelAction)
    onCancel = () => invokeGuestBlock(g, retained)
  } else if (cancelAction?.kind === 'swift' && cancelAction.fn) {
    const fn = cancelAction.fn
    const ctx = cancelAction.ctx || 0
    onCancel = () => g.call(fn, { 20: ctx, 21: 0 })
  }
  const state = {
    cancelled: false,
    retainCount: 1,
    ref: 0,
    cancel() {
      if (state.cancelled) return
      state.cancelled = true
      const fn = onCancel
      onCancel = null
      if (fn) fn()
    },
  }
  const ref = g.object('AnyCancellable', state)
  state.ref = ref
  return ref
}

export function storeCancellable(g, cancellableOrRef, bag) {
  const ref = typeof cancellableOrRef === 'number' ? cancellableOrRef : cancellableOrRef?.ref
  if (!bag) return
  if (bag instanceof Set) {
    bag.add(ref ?? cancellableOrRef)
    return
  }
  if (Array.isArray(bag)) {
    bag.push(ref ?? cancellableOrRef)
    return
  }
  if (typeof bag === 'number') {
    const rec = g?.objects?.get(bag)
    if (rec && Array.isArray(rec.value)) {
      if (rec.name === 'NSSet' || rec.name === 'NSMutableSet') {
        if (!rec.value.includes(ref)) rec.value.push(ref)
      } else {
        rec.value.push(ref)
      }
      return
    }
    // Swift inout Set<AnyCancellable> / Array<AnyCancellable> pointer:
    // keep a side table keyed by the guest storage address so clearing/cancelling works reliably.
    g._cancellableBags ??= new Map()
    let set = g._cancellableBags.get(bag)
    if (!set) {
      set = new Set()
      g._cancellableBags.set(bag, set)
    }
    set.add(ref)
  }
}

export function cancelAllCancellables(g, bag) {
  if (!bag) return
  let items = null
  if (bag instanceof Set) {
    items = [...bag]
    bag.clear()
  } else if (Array.isArray(bag)) {
    items = bag.splice(0, bag.length)
  } else if (typeof bag === 'number') {
    const rec = g?.objects?.get(bag)
    if (rec && Array.isArray(rec.value)) {
      items = rec.value.splice(0, rec.value.length)
    } else if (g?._cancellableBags?.has(bag)) {
      const set = g._cancellableBags.get(bag)
      items = [...set]
      set.clear()
      g._cancellableBags.delete(bag)
    }
  }
  if (!items) return
  for (const item of items) {
    const st = resolveCancellableState(g, item)
    st?.cancel()
  }
}

// --- Core Publishers ---

function createSubjectState(g, kind, initialValue, opts = {}) {
  const isCurrent = kind === 'currentValue' || kind === 'published'
  const state = {
    kind,
    hasValue: isCurrent,
    value: isCurrent ? initialValue : undefined,
    valueMeta: opts.valueMeta || 0,
    subscribers: [],
    completed: null,
    onWillChange: opts.onWillChange || null,
    send(val) {
      if (state.completed) return
      if (isCurrent) {
        if (state.onWillChange) state.onWillChange(val)
        state.value = val
      }
      const list = state.subscribers.slice()
      for (const sub of list) {
        if (!sub.cancelled && state.subscribers.includes(sub)) {
          sub.receiveValue(val)
        }
      }
    },
    sendCompletion(completion) {
      if (state.completed) return
      const comp = normalizeCompletion(completion)
      state.completed = comp
      const list = state.subscribers.splice(0, state.subscribers.length)
      for (const sub of list) {
        if (!sub.cancelled) sub.receiveCompletion(comp)
      }
    },
    subscribe(subscriber) {
      if (state.completed) {
        if (!subscriber.cancelled) subscriber.receiveCompletion(state.completed)
        return () => {}
      }
      state.subscribers.push(subscriber)
      if (isCurrent && !subscriber.cancelled) {
        subscriber.receiveValue(state.value)
      }
      return () => {
        const idx = state.subscribers.indexOf(subscriber)
        if (idx >= 0) state.subscribers.splice(idx, 1)
      }
    },
  }
  return state
}

function normalizeCompletion(completion) {
  if (!completion || completion === 'finished' || completion.type === 'finished') {
    return { type: 'finished' }
  }
  if (completion.type === 'failure') {
    return { type: 'failure', error: completion.error }
  }
  return { type: 'failure', error: completion }
}

export function createSubject(g, kindOrInitial, initialValue) {
  let kind = 'passthrough'
  let initVal = undefined
  let valueMeta = 0
  if (arguments.length <= 1 || kindOrInitial === undefined ||
      kindOrInitial === 'passthrough' || kindOrInitial === 'PassthroughSubject') {
    kind = 'passthrough'
  } else if (kindOrInitial === 'currentValue' || kindOrInitial === 'CurrentValueSubject') {
    kind = 'currentValue'
    initVal = initialValue
  } else if (kindOrInitial === 'published' || kindOrInitial === 'Published') {
    kind = 'published'
    initVal = initialValue
  } else if (kindOrInitial && typeof kindOrInitial === 'object' &&
      ('kind' in kindOrInitial || 'initialValue' in kindOrInitial || 'value' in kindOrInitial)) {
    kind = kindOrInitial.kind || (('initialValue' in kindOrInitial || 'value' in kindOrInitial) ? 'currentValue' : 'passthrough')
    initVal = 'initialValue' in kindOrInitial ? kindOrInitial.initialValue : kindOrInitial.value
    valueMeta = kindOrInitial.valueMeta || 0
  } else {
    kind = 'currentValue'
    initVal = kindOrInitial
  }
  const className = kind === 'currentValue'
    ? 'CurrentValueSubject'
    : (kind === 'published' ? 'PublishedPublisher' : 'PassthroughSubject')
  const state = createSubjectState(g, kind, initVal, { valueMeta })
  return allocPublisherObj(g, className, state)
}

export function createPublished(g, initialValue, onWillChange = null) {
  const subjectState = createSubjectState(g, 'published', initialValue, {
    onWillChange: val => {
      onWillChange?.(val)
      g?.bumpMutation?.()
    },
  })
  const pubRef = allocPublisherObj(g, 'PublishedPublisher', subjectState)
  const wrapper = {
    kind: 'publishedWrapper',
    publisherRef: pubRef,
    publisher: subjectState,
    get wrappedValue() { return subjectState.value },
    set wrappedValue(v) { subjectState.send(v) },
  }
  const ref = g.object('Published', wrapper)
  wrapper.ref = ref
  return ref
}

export function createJust(g, value) {
  const state = {
    kind: 'just',
    output: value,
    subscribe(subscriber) {
      if (!subscriber.cancelled) subscriber.receiveValue(value)
      if (!subscriber.cancelled) subscriber.receiveCompletion({ type: 'finished' })
      return () => {}
    },
  }
  return allocPublisherObj(g, 'Just', state)
}

export function createEmpty(g, completeImmediately = true) {
  const state = {
    kind: 'empty',
    completeImmediately: Boolean(completeImmediately),
    subscribe(subscriber) {
      if (state.completeImmediately && !subscriber.cancelled) {
        subscriber.receiveCompletion({ type: 'finished' })
      }
      return () => {}
    },
  }
  return allocPublisherObj(g, 'Empty', state)
}

export function createFail(g, error) {
  const state = {
    kind: 'fail',
    error,
    subscribe(subscriber) {
      if (!subscriber.cancelled) {
        subscriber.receiveCompletion({ type: 'failure', error })
      }
      return () => {}
    },
  }
  return allocPublisherObj(g, 'Fail', state)
}

function ensureNotificationRegistry(g) {
  g._combineNotifications ??= new Map()
  return g._combineNotifications
}

function createNotificationTrampolineBlock(g, subId) {
  if (!g || typeof g.alloc !== 'function' || typeof g.put !== 'function' || typeof g.symbol !== 'function') {
    return 0
  }
  const block = g.alloc(40)
  const isa = g.symbol('__NSConcreteGlobalBlock')
  const imp = g.symbol('__combine_notification_trampoline')
  g.put(block, isa, 0, imp, 0, subId)
  return block
}

export function postCombineNotification(g, name, object = 0, userInfo = null) {
  const noteObj = g.object('NSNotification', { name, object: object || 0, userInfo: userInfo || 0 })
  const reg = g?._combineNotifications
  if (!reg) return noteObj
  const entries = [...reg.values()]
  for (const entry of entries) {
    if (entry.cancelled) continue
    if (entry.name !== null && entry.name !== name) continue
    if (entry.object !== 0 && entry.object !== (object || 0)) continue
    entry.deliver(noteObj)
  }
  return noteObj
}

export function createNotificationPublisher(g, name, object = 0, centerObj = 0) {
  const normName = typeof name === 'number' ? unwrapGuestObject(g, name) : name
  const filterName = typeof normName === 'string' ? normName : null
  const filterObj = object || 0
  const state = {
    kind: 'notification',
    name: filterName,
    object: filterObj,
    center: centerObj || 0,
    subscribe(subscriber) {
      const reg = ensureNotificationRegistry(g)
      g._combineNextNotifId = (g._combineNextNotifId || 0) + 1
      const id = g._combineNextNotifId
      const entry = {
        id,
        name: filterName,
        object: filterObj,
        cancelled: false,
        deliver(noteObj) {
          if (!entry.cancelled && !subscriber.cancelled) {
            subscriber.receiveValue(noteObj)
          }
        },
      }
      reg.set(id, entry)
      // Also register a trampoline block observer on NSNotificationCenter if available
      let centerEntry = null
      let centerList = null
      let centerRef = centerObj || g?.shared?.get?.('NSNotificationCenter') || 0
      if (!centerRef && typeof g?.sharedObject === 'function') {
        centerRef = g.sharedObject('NSNotificationCenter')
      }
      const centerRec = centerRef ? g.objects?.get(centerRef) : null
      if (centerRec) {
        if (!centerRec.value || !Array.isArray(centerRec.value.observers)) {
          centerRec.value = { observers: [] }
        }
        const block = createNotificationTrampolineBlock(g, id)
        if (block) {
          centerEntry = {
            kind: 'block',
            token: block,
            block,
            name: filterName,
            object: filterObj,
          }
          centerList = centerRec.value.observers
          centerList.push(centerEntry)
        }
      }
      return () => {
        entry.cancelled = true
        reg.delete(id)
        if (centerEntry && centerList) {
          const idx = centerList.indexOf(centerEntry)
          if (idx >= 0) centerList.splice(idx, 1)
        }
      }
    },
  }
  return allocPublisherObj(g, 'NotificationCenterPublisher', state)
}

export function createTimerPublisher(g, intervalSec, options = {}) {
  const cleanInterval = Number.isFinite(intervalSec) && intervalSec > 0 ? intervalSec : 0.001
  const state = {
    kind: 'timer',
    interval: cleanInterval,
    tolerance: options.tolerance ?? 0,
    connected: false,
    autoconnected: false,
    subscribers: [],
    waiter: null,
    scheduleNext() {
      if (!state.connected) return
      removeWaiter(g, state.waiter)
      const waiter = {
        reason: 'dispatch',
        kind: 'combine_timer',
        publisher: state.ref,
        until: nowMs(g) + cleanInterval * 1000,
        roots: state.ref ? [state.ref] : [],
        complete() {
          if (state.waiter === waiter) state.waiter = null
          if (!state.connected) return
          state.fire()
          if (state.connected) state.scheduleNext()
        },
      }
      state.waiter = waiter
      g.waiters?.push(waiter)
    },
    fire(dateValue) {
      const val = dateValue !== undefined ? dateValue : (Date.now() / 1000 - APPLE_EPOCH_SEC)
      const list = state.subscribers.slice()
      for (const sub of list) {
        if (!sub.cancelled && state.subscribers.includes(sub)) {
          sub.receiveValue(val)
        }
      }
    },
    connect() {
      if (!state.connected) {
        state.connected = true
        state.scheduleNext()
      }
      return createCancellable(g, () => {
        state.connected = false
        removeWaiter(g, state.waiter)
        state.waiter = null
      })
    },
    autoconnect() {
      const autoState = {
        kind: 'autoconnect',
        upstream: state,
        activeCount: 0,
        connection: null,
        subscribe(subscriber) {
          autoState.activeCount++
          const unsub = state.subscribe(subscriber)
          if (autoState.activeCount === 1 && !autoState.connection) {
            autoState.connection = state.connect()
          }
          return () => {
            unsub()
            autoState.activeCount = Math.max(0, autoState.activeCount - 1)
            if (autoState.activeCount === 0 && autoState.connection) {
              const conn = resolveCancellableState(g, autoState.connection)
              autoState.connection = null
              conn?.cancel()
            }
          }
        },
      }
      return allocPublisherObj(g, 'AutoconnectPublisher', autoState)
    },
    subscribe(subscriber) {
      state.subscribers.push(subscriber)
      return () => {
        const idx = state.subscribers.indexOf(subscriber)
        if (idx >= 0) state.subscribers.splice(idx, 1)
      }
    },
  }
  return allocPublisherObj(g, 'TimerPublisher', state)
}

export function publishValue(g, subjectOrPub, value) {
  const pub = resolvePublisherState(g, subjectOrPub)
  if (!pub) return false
  if (typeof pub.send === 'function') {
    pub.send(value)
    return true
  }
  if (pub.kind === 'publishedWrapper' && pub.publisher) {
    pub.publisher.send(value)
    return true
  }
  return false
}

export function finishPublisher(g, subjectOrPub, error = null) {
  const pub = resolvePublisherState(g, subjectOrPub)
  if (!pub || typeof pub.sendCompletion !== 'function') return false
  pub.sendCompletion(error == null ? { type: 'finished' } : { type: 'failure', error })
  return true
}

// --- Waiter Helpers (Timer & Debounce) ---

function removeWaiter(g, waiter) {
  if (!waiter || !Array.isArray(g?.waiters)) return
  const idx = g.waiters.indexOf(waiter)
  if (idx >= 0) g.waiters.splice(idx, 1)
}

export function resumeCombineWaiter(g, waiter) {
  if (!waiter || (waiter.kind !== 'combine_debounce' && waiter.kind !== 'combine_timer')) {
    return false
  }
  removeWaiter(g, waiter)
  if (typeof waiter.complete === 'function') {
    waiter.complete()
    return true
  }
  return false
}

export function flushCombineWaiters(g, targetNowMs) {
  if (!Array.isArray(g?.waiters)) return 0
  const cutoff = targetNowMs !== undefined ? targetNowMs : nowMs(g)
  let fired = 0
  // Snapshot ready combine waiters to avoid infinite loop on repeating timers
  const ready = g.waiters.filter(
    w => (w.kind === 'combine_debounce' || w.kind === 'combine_timer') && w.until <= cutoff
  )
  for (const w of ready) {
    if (g.waiters.includes(w) && resumeCombineWaiter(g, w)) fired++
  }
  return fired
}

// --- Subscribers & Sinks ---

export function sinkPublisher(g, pubOrRef, receiveValue, receiveCompletion = null) {
  const pub = resolvePublisherState(g, pubOrRef)
  if (!pub) return createCancellable(g, null)
  const onVal = makeValueCallback(g, receiveValue)
  const onComp = makeCompletionCallback(g, receiveCompletion)
  let upstreamCancel = null
  const subscriber = {
    cancelled: false,
    receiveValue(v) {
      if (subscriber.cancelled) return
      onVal(v)
    },
    receiveCompletion(c) {
      if (subscriber.cancelled) return
      subscriber.cancelled = true
      upstreamCancel = null
      onComp(c)
    },
  }
  const cancellable = createCancellable(g, () => {
    subscriber.cancelled = true
    const fn = upstreamCancel
    upstreamCancel = null
    if (fn) fn()
  })
  upstreamCancel = pub.subscribe(subscriber)
  if (subscriber.cancelled && upstreamCancel) {
    const fn = upstreamCancel
    upstreamCancel = null
    fn()
  }
  return cancellable
}

export function assignPublisher(g, pubOrRef, keyPath, target) {
  const key = typeof keyPath === 'number' ? unwrapGuestObject(g, keyPath) : keyPath
  return sinkPublisher(g, pubOrRef, value => {
    if (!target || !key) return
    if (typeof target === 'number') {
      const rec = g?.objects?.get(target)
      if (rec?.value && typeof rec.value === 'object') {
        if (rec.value.fields && typeof rec.value.fields === 'object') {
          rec.value.fields[key] = value
        } else {
          rec.value[key] = value
        }
      }
      return
    }
    if (typeof target === 'object') {
      const parts = String(key).split('.')
      let cur = target
      for (let i = 0; i < parts.length - 1; i++) {
        if (cur == null || typeof cur !== 'object') return
        cur = cur[parts[i]]
      }
      if (cur != null && typeof cur === 'object') {
        cur[parts[parts.length - 1]] = value
      }
    }
  })
}

// --- Operators ---

function makeOperatorPublisher(g, name, subscribeFn) {
  const state = {
    kind: 'operator',
    operator: name,
    subscribe: subscribeFn,
  }
  return allocPublisherObj(g, 'CombinePublisher', state)
}

export function eraseToAnyPublisher(g, pubOrRef) {
  const upstream = resolvePublisherState(g, pubOrRef)
  const state = {
    kind: 'any',
    upstream,
    subscribe(subscriber) {
      if (!upstream) return () => {}
      return upstream.subscribe(subscriber)
    },
  }
  return allocPublisherObj(g, 'AnyPublisher', state)
}

export function mapPublisher(g, pubOrRef, transform) {
  const upstream = resolvePublisherState(g, pubOrRef)
  const fn = makeTransformCallback(g, transform)
  return makeOperatorPublisher(g, 'map', downstream => {
    if (!upstream) return () => {}
    return upstream.subscribe({
      get cancelled() { return downstream.cancelled },
      set cancelled(v) { downstream.cancelled = v },
      receiveValue(v) {
        if (downstream.cancelled) return
        downstream.receiveValue(fn(v))
      },
      receiveCompletion(c) {
        if (!downstream.cancelled) downstream.receiveCompletion(c)
      },
    })
  })
}

export function compactMapPublisher(g, pubOrRef, transform) {
  const upstream = resolvePublisherState(g, pubOrRef)
  const fn = makeTransformCallback(g, transform, { isOptional: true })
  return makeOperatorPublisher(g, 'compactMap', downstream => {
    if (!upstream) return () => {}
    return upstream.subscribe({
      get cancelled() { return downstream.cancelled },
      set cancelled(v) { downstream.cancelled = v },
      receiveValue(v) {
        if (downstream.cancelled) return
        const mapped = fn(v)
        if (mapped !== null && mapped !== undefined && !downstream.cancelled) {
          downstream.receiveValue(mapped)
        }
      },
      receiveCompletion(c) {
        if (!downstream.cancelled) downstream.receiveCompletion(c)
      },
    })
  })
}

export function filterPublisher(g, pubOrRef, predicate) {
  const upstream = resolvePublisherState(g, pubOrRef)
  const pred = makeTransformCallback(g, predicate, { isBool: true })
  return makeOperatorPublisher(g, 'filter', downstream => {
    if (!upstream) return () => {}
    return upstream.subscribe({
      get cancelled() { return downstream.cancelled },
      set cancelled(v) { downstream.cancelled = v },
      receiveValue(v) {
        if (downstream.cancelled) return
        if (pred(v) && !downstream.cancelled) {
          downstream.receiveValue(v)
        }
      },
      receiveCompletion(c) {
        if (!downstream.cancelled) downstream.receiveCompletion(c)
      },
    })
  })
}

export function removeDuplicatesPublisher(g, pubOrRef, comparator = null) {
  const upstream = resolvePublisherState(g, pubOrRef)
  const eq = comparator ? makeBinaryCallback(g, comparator, { isBool: true }) : valuesEqual
  return makeOperatorPublisher(g, 'removeDuplicates', downstream => {
    if (!upstream) return () => {}
    let hasPrev = false
    let prev = undefined
    return upstream.subscribe({
      get cancelled() { return downstream.cancelled },
      set cancelled(v) { downstream.cancelled = v },
      receiveValue(v) {
        if (downstream.cancelled) return
        if (hasPrev && eq(prev, v)) return
        hasPrev = true
        prev = v
        if (!downstream.cancelled) downstream.receiveValue(v)
      },
      receiveCompletion(c) {
        if (!downstream.cancelled) downstream.receiveCompletion(c)
      },
    })
  })
}

export function dropFirstPublisher(g, pubOrRef, count = 1) {
  const upstream = resolvePublisherState(g, pubOrRef)
  const dropCount = Math.max(0, Math.trunc(Number(count) || 0))
  return makeOperatorPublisher(g, 'dropFirst', downstream => {
    if (!upstream) return () => {}
    let remaining = dropCount
    return upstream.subscribe({
      get cancelled() { return downstream.cancelled },
      set cancelled(v) { downstream.cancelled = v },
      receiveValue(v) {
        if (downstream.cancelled) return
        if (remaining > 0) {
          remaining--
          return
        }
        downstream.receiveValue(v)
      },
      receiveCompletion(c) {
        if (!downstream.cancelled) downstream.receiveCompletion(c)
      },
    })
  })
}

export function prefixPublisher(g, pubOrRef, maxLength) {
  const upstream = resolvePublisherState(g, pubOrRef)
  const limit = Math.max(0, Math.trunc(Number(maxLength) || 0))
  return makeOperatorPublisher(g, 'prefix', downstream => {
    if (!upstream) return () => {}
    if (limit === 0) {
      if (!downstream.cancelled) downstream.receiveCompletion({ type: 'finished' })
      return () => {}
    }
    let taken = 0
    let done = false
    let unsub = null
    const sub = {
      get cancelled() { return done || downstream.cancelled },
      set cancelled(v) { if (v) done = true; downstream.cancelled = v },
      receiveValue(v) {
        if (done || downstream.cancelled) return
        taken++
        downstream.receiveValue(v)
        if (taken >= limit && !done) {
          done = true
          const fn = unsub
          unsub = null
          if (fn) fn()
          if (!downstream.cancelled) downstream.receiveCompletion({ type: 'finished' })
        }
      },
      receiveCompletion(c) {
        if (done || downstream.cancelled) return
        done = true
        unsub = null
        downstream.receiveCompletion(c)
      },
    }
    unsub = upstream.subscribe(sub)
    if (done && unsub) {
      const fn = unsub
      unsub = null
      fn()
    }
    return () => {
      done = true
      const fn = unsub
      unsub = null
      if (fn) fn()
    }
  })
}

export function firstPublisher(g, pubOrRef, predicate = null) {
  if (!predicate) return prefixPublisher(g, pubOrRef, 1)
  const upstream = resolvePublisherState(g, pubOrRef)
  const pred = makeTransformCallback(g, predicate, { isBool: true })
  return makeOperatorPublisher(g, 'firstWhere', downstream => {
    if (!upstream) return () => {}
    let done = false
    let unsub = null
    const sub = {
      get cancelled() { return done || downstream.cancelled },
      set cancelled(v) { if (v) done = true; downstream.cancelled = v },
      receiveValue(v) {
        if (done || downstream.cancelled) return
        if (!pred(v)) return
        done = true
        const fn = unsub
        unsub = null
        if (fn) fn()
        if (!downstream.cancelled) downstream.receiveValue(v)
        if (!downstream.cancelled) downstream.receiveCompletion({ type: 'finished' })
      },
      receiveCompletion(c) {
        if (done || downstream.cancelled) return
        done = true
        unsub = null
        downstream.receiveCompletion(c)
      },
    }
    unsub = upstream.subscribe(sub)
    if (done && unsub) {
      const fn = unsub
      unsub = null
      fn()
    }
    return () => {
      done = true
      const fn = unsub
      unsub = null
      if (fn) fn()
    }
  })
}

export function scanPublisher(g, pubOrRef, initialResult, nextPartialResult) {
  const upstream = resolvePublisherState(g, pubOrRef)
  const combine = makeBinaryCallback(g, nextPartialResult)
  return makeOperatorPublisher(g, 'scan', downstream => {
    if (!upstream) return () => {}
    let acc = initialResult
    return upstream.subscribe({
      get cancelled() { return downstream.cancelled },
      set cancelled(v) { downstream.cancelled = v },
      receiveValue(v) {
        if (downstream.cancelled) return
        acc = combine(acc, v)
        if (!downstream.cancelled) downstream.receiveValue(acc)
      },
      receiveCompletion(c) {
        if (!downstream.cancelled) downstream.receiveCompletion(c)
      },
    })
  })
}

export function combineLatestPublishers(g, ...pubRefs) {
  const upstreams = pubRefs.flat().map(p => resolvePublisherState(g, p)).filter(Boolean)
  return makeOperatorPublisher(g, 'combineLatest', downstream => {
    const n = upstreams.length
    if (n === 0) {
      if (!downstream.cancelled) downstream.receiveCompletion({ type: 'finished' })
      return () => {}
    }
    const hasValue = new Array(n).fill(false)
    const latest = new Array(n)
    const finished = new Array(n).fill(false)
    const unsubs = new Array(n).fill(null)
    let terminated = false

    const cancelAll = () => {
      terminated = true
      for (let i = 0; i < n; i++) {
        const fn = unsubs[i]
        unsubs[i] = null
        if (fn) fn()
      }
    }

    for (let i = 0; i < n; i++) {
      if (terminated || downstream.cancelled) break
      const idx = i
      const sub = {
        get cancelled() { return terminated || downstream.cancelled },
        set cancelled(v) { if (v) cancelAll() },
        receiveValue(v) {
          if (terminated || downstream.cancelled) return
          hasValue[idx] = true
          latest[idx] = v
          if (hasValue.every(Boolean)) {
            downstream.receiveValue(latest.slice())
          }
        },
        receiveCompletion(c) {
          if (terminated || downstream.cancelled) return
          if (c.type === 'failure') {
            cancelAll()
            if (!downstream.cancelled) downstream.receiveCompletion(c)
            return
          }
          finished[idx] = true
          if (!hasValue[idx] || finished.every(Boolean)) {
            cancelAll()
            if (!downstream.cancelled) downstream.receiveCompletion({ type: 'finished' })
          }
        },
      }
      unsubs[idx] = upstreams[idx].subscribe(sub)
      if (terminated && unsubs[idx]) {
        const fn = unsubs[idx]
        unsubs[idx] = null
        fn()
      }
    }
    return cancelAll
  })
}

export function mergePublishers(g, ...pubRefs) {
  const upstreams = pubRefs.flat().map(p => resolvePublisherState(g, p)).filter(Boolean)
  return makeOperatorPublisher(g, 'merge', downstream => {
    const n = upstreams.length
    if (n === 0) {
      if (!downstream.cancelled) downstream.receiveCompletion({ type: 'finished' })
      return () => {}
    }
    const finished = new Array(n).fill(false)
    const unsubs = new Array(n).fill(null)
    let terminated = false

    const cancelAll = () => {
      terminated = true
      for (let i = 0; i < n; i++) {
        const fn = unsubs[i]
        unsubs[i] = null
        if (fn) fn()
      }
    }

    for (let i = 0; i < n; i++) {
      if (terminated || downstream.cancelled) break
      const idx = i
      const sub = {
        get cancelled() { return terminated || downstream.cancelled },
        set cancelled(v) { if (v) cancelAll() },
        receiveValue(v) {
          if (terminated || downstream.cancelled) return
          downstream.receiveValue(v)
        },
        receiveCompletion(c) {
          if (terminated || downstream.cancelled) return
          if (c.type === 'failure') {
            cancelAll()
            if (!downstream.cancelled) downstream.receiveCompletion(c)
            return
          }
          finished[idx] = true
          if (finished.every(Boolean)) {
            cancelAll()
            if (!downstream.cancelled) downstream.receiveCompletion({ type: 'finished' })
          }
        },
      }
      unsubs[idx] = upstreams[idx].subscribe(sub)
      if (terminated && unsubs[idx]) {
        const fn = unsubs[idx]
        unsubs[idx] = null
        fn()
      }
    }
    return cancelAll
  })
}

export function zipPublishers(g, ...pubRefs) {
  const upstreams = pubRefs.flat().map(p => resolvePublisherState(g, p)).filter(Boolean)
  return makeOperatorPublisher(g, 'zip', downstream => {
    const n = upstreams.length
    if (n === 0) {
      if (!downstream.cancelled) downstream.receiveCompletion({ type: 'finished' })
      return () => {}
    }
    const queues = Array.from({ length: n }, () => [])
    const finished = new Array(n).fill(false)
    const unsubs = new Array(n).fill(null)
    let terminated = false

    const cancelAll = () => {
      terminated = true
      for (let i = 0; i < n; i++) {
        const fn = unsubs[i]
        unsubs[i] = null
        if (fn) fn()
      }
    }

    const checkFinish = () => {
      for (let i = 0; i < n; i++) {
        if (finished[i] && queues[i].length === 0) {
          cancelAll()
          if (!downstream.cancelled) downstream.receiveCompletion({ type: 'finished' })
          return true
        }
      }
      return false
    }

    for (let i = 0; i < n; i++) {
      if (terminated || downstream.cancelled) break
      const idx = i
      const sub = {
        get cancelled() { return terminated || downstream.cancelled },
        set cancelled(v) { if (v) cancelAll() },
        receiveValue(v) {
          if (terminated || downstream.cancelled) return
          queues[idx].push(v)
          while (!terminated && !downstream.cancelled && queues.every(q => q.length > 0)) {
            const tuple = queues.map(q => q.shift())
            downstream.receiveValue(tuple)
          }
          if (!terminated && !downstream.cancelled) checkFinish()
        },
        receiveCompletion(c) {
          if (terminated || downstream.cancelled) return
          if (c.type === 'failure') {
            cancelAll()
            if (!downstream.cancelled) downstream.receiveCompletion(c)
            return
          }
          finished[idx] = true
          checkFinish()
        },
      }
      unsubs[idx] = upstreams[idx].subscribe(sub)
      if (terminated && unsubs[idx]) {
        const fn = unsubs[idx]
        unsubs[idx] = null
        fn()
      }
    }
    return cancelAll
  })
}

export function debouncePublisher(g, pubOrRef, dueTimeSec, scheduler = null) {
  const upstream = resolvePublisherState(g, pubOrRef)
  const delayMs = Math.max(0, (Number(dueTimeSec) || 0) * 1000)
  return makeOperatorPublisher(g, 'debounce', downstream => {
    if (!upstream) return () => {}
    let pendingWaiter = null
    let hasPending = false
    let pendingValue = undefined
    let terminated = false

    const clearPending = () => {
      if (pendingWaiter) {
        removeWaiter(g, pendingWaiter)
        pendingWaiter = null
      }
      hasPending = false
      pendingValue = undefined
    }

    const unsub = upstream.subscribe({
      get cancelled() { return terminated || downstream.cancelled },
      set cancelled(v) { if (v) { terminated = true; clearPending() } },
      receiveValue(v) {
        if (terminated || downstream.cancelled) return
        if (pendingWaiter) removeWaiter(g, pendingWaiter)
        hasPending = true
        pendingValue = v
        const waiter = {
          reason: 'dispatch',
          kind: 'combine_debounce',
          scheduler,
          until: nowMs(g) + delayMs,
          roots: [],
          complete() {
            if (pendingWaiter !== waiter) return
            pendingWaiter = null
            if (!hasPending || terminated || downstream.cancelled) return
            const toEmit = pendingValue
            hasPending = false
            pendingValue = undefined
            downstream.receiveValue(toEmit)
          },
        }
        pendingWaiter = waiter
        g.waiters?.push(waiter)
      },
      receiveCompletion(c) {
        if (terminated || downstream.cancelled) return
        terminated = true
        clearPending()
        downstream.receiveCompletion(c)
      },
    })

    return () => {
      terminated = true
      clearPending()
      if (unsub) unsub()
    }
  })
}

function isImmediateScheduler(scheduler) {
  if (scheduler === 'immediate' || scheduler === 'sync') return true
  if (scheduler && typeof scheduler === 'object' && scheduler.immediate === true) return true
  return false
}

export function receiveOnPublisher(g, pubOrRef, scheduler = 'main') {
  const upstream = resolvePublisherState(g, pubOrRef)
  const sync = isImmediateScheduler(scheduler)
  return makeOperatorPublisher(g, 'receiveOn', downstream => {
    if (!upstream) return () => {}
    let cancelled = false
    const schedule = fn => {
      if (sync || !Array.isArray(g?.workQueue)) {
        if (!cancelled && !downstream.cancelled) fn()
      } else {
        g.workQueue.push(() => {
          if (!cancelled && !downstream.cancelled) fn()
        })
      }
    }
    const unsub = upstream.subscribe({
      get cancelled() { return cancelled || downstream.cancelled },
      set cancelled(v) { if (v) cancelled = true },
      receiveValue(v) {
        if (cancelled || downstream.cancelled) return
        schedule(() => downstream.receiveValue(v))
      },
      receiveCompletion(c) {
        if (cancelled || downstream.cancelled) return
        schedule(() => downstream.receiveCompletion(c))
      },
    })
    return () => {
      cancelled = true
      if (unsub) unsub()
    }
  })
}

// --- Swift ABI Dispatch (`combineImport`) ---

function writeOptionalOut(g, handle) {
  if (g.x(8)) g.put(g.x(8), handle)
  g.ret(handle)
}

function swiftSelfPublisher(g) {
  const raw = g.x(20)
  if (!raw) return null
  return resolvePublisherState(g, raw)
}

export function combineImport(g, name) {
  if (name === '__combine_notification_trampoline') {
    const block = g.x(0)
    const noteObj = g.x(1)
    const subId = block ? Number(g.word(block + 32)) : 0
    const entry = g._combineNotifications?.get(subId)
    if (entry && !entry.cancelled) entry.deliver(noteObj)
    return true
  }

  // Fast reject non-Combine symbols
  if (!name.startsWith('_$s7Combine') &&
      !name.startsWith('_$sSo20NSNotificationCenterC7Combine') &&
      !name.startsWith('_$sSo7NSTimerC7Combine')) {
    return false
  }

  // Type metadata accessors (*Ma)
  if (name.endsWith('Ma')) {
    const key = name.slice(3, -2)
    const meta = typeof g.frameworkType === 'function' ? g.frameworkType('Combine.' + key, 0, 8) : g.alloc(64)
    g.ret(meta, 0)
    return true
  }

  // --- PassthroughSubject ---
  if (name.includes('18PassthroughSubjectC')) {
    if (name.endsWith('cfC') || name.endsWith('cfc')) {
      const valueMeta = g.x(0) || 0
      const ref = createSubject(g, { kind: 'passthrough', valueMeta })
      g.ret(ref)
      return true
    }
    if (name.includes('4send10completion')) {
      const pub = swiftSelfPublisher(g)
      if (pub) {
        const tagOrErr = g.x(0)
        const isFailure = name.includes('s5NeverO') ? false : Boolean(g.x(1) || tagOrErr)
        pub.sendCompletion(isFailure ? { type: 'failure', error: tagOrErr } : { type: 'finished' })
      }
      return true
    }
    if (name.includes('4send')) {
      const pub = swiftSelfPublisher(g)
      if (pub) {
        const isVoid = name.includes('ytRsz')
        const val = isVoid ? undefined : readSwiftArg(g, g.x(0), pub.valueMeta)
        pub.send(val)
      }
      return true
    }
  }

  // --- CurrentValueSubject ---
  if (name.includes('19CurrentValueSubjectC')) {
    if (name.endsWith('cfC') || name.endsWith('cfc')) {
      const valPtr = g.x(0)
      const valueMeta = g.x(1) || 0
      const initVal = readSwiftArg(g, valPtr, valueMeta)
      const ref = createSubject(g, { kind: 'currentValue', initialValue: initVal, valueMeta })
      g.ret(ref)
      return true
    }
    if (name.includes('5value') && name.endsWith('vg')) {
      const pub = swiftSelfPublisher(g)
      if (pub) writeSwiftResult(g, g.x(8), pub.value, pub.valueMeta)
      return true
    }
    if (name.includes('5value') && name.endsWith('vs')) {
      const pub = swiftSelfPublisher(g)
      if (pub) {
        const nextVal = readSwiftArg(g, g.x(0), pub.valueMeta)
        pub.send(nextVal)
      }
      return true
    }
    if (name.includes('4send10completion')) {
      const pub = swiftSelfPublisher(g)
      if (pub) {
        const tagOrErr = g.x(0)
        const isFailure = name.includes('s5NeverO') ? false : Boolean(g.x(1) || tagOrErr)
        pub.sendCompletion(isFailure ? { type: 'failure', error: tagOrErr } : { type: 'finished' })
      }
      return true
    }
    if (name.includes('4send')) {
      const pub = swiftSelfPublisher(g)
      if (pub) {
        const val = readSwiftArg(g, g.x(0), pub.valueMeta)
        pub.send(val)
      }
      return true
    }
  }

  // --- ObservableObjectPublisher ---
  if (name.includes('25ObservableObjectPublisherC')) {
    if (name.endsWith('cfC') || name.endsWith('cfc')) {
      g.ret(createSubject(g, 'passthrough'))
      return true
    }
    if (name.includes('4send')) {
      const pub = swiftSelfPublisher(g)
      pub?.send(undefined)
      g.bumpMutation?.()
      return true
    }
  }

  // --- Published ---
  if (name.includes('9PublishedV')) {
    if (name.endsWith('cfC') || name.endsWith('cfc')) {
      const initVal = readSwiftArg(g, g.x(0), g.x(1) || 0)
      const ref = createPublished(g, initVal)
      writeOptionalOut(g, ref)
      return true
    }
    if (name.includes('12wrappedValue') && name.endsWith('vg')) {
      const raw = g.x(20)
      const rec = g.objects.get(raw)?.value || (raw ? g.objects.get(g.ptr(raw))?.value : null)
      if (rec?.publisher) writeSwiftResult(g, g.x(8), rec.publisher.value, rec.publisher.valueMeta)
      return true
    }
    if (name.includes('12wrappedValue') && name.endsWith('vs')) {
      const raw = g.x(20)
      const rec = g.objects.get(raw)?.value || (raw ? g.objects.get(g.ptr(raw))?.value : null)
      if (rec?.publisher) {
        rec.publisher.send(readSwiftArg(g, g.x(0), rec.publisher.valueMeta))
      }
      return true
    }
    if (name.includes('14projectedValue') && name.endsWith('vg')) {
      const raw = g.x(20)
      const rec = g.objects.get(raw)?.value || (raw ? g.objects.get(g.ptr(raw))?.value : null)
      writeOptionalOut(g, rec?.publisherRef || 0)
      return true
    }
  }

  // --- AnyCancellable ---
  if (name.includes('14AnyCancellableC')) {
    if (name.endsWith('cfC') || name.endsWith('cfc')) {
      const fn = g.x(0), ctx = g.x(1)
      g.ret(createCancellable(g, fn ? { kind: 'swift', fn, ctx } : null))
      return true
    }
    if (name.includes('6cancel')) {
      const st = resolveCancellableState(g, g.x(20))
      st?.cancel()
      return true
    }
    if (name.includes('5store2in')) {
      const cancellableRef = g.x(20)
      const bagPtr = g.x(0)
      storeCancellable(g, cancellableRef, bagPtr)
      return true
    }
  }

  // --- Just / Empty / Fail / AnyPublisher ---
  if (name.includes('4JustV') && (name.endsWith('cfC') || name.endsWith('cfc'))) {
    const val = readSwiftArg(g, g.x(0), g.x(1) || 0)
    writeOptionalOut(g, createJust(g, val))
    return true
  }
  if (name.includes('5EmptyV') && (name.endsWith('cfC') || name.endsWith('cfc'))) {
    const completeImmediately = (g.x(0) & 1) !== 0
    writeOptionalOut(g, createEmpty(g, completeImmediately))
    return true
  }
  if (name.includes('4FailV') && (name.endsWith('cfC') || name.endsWith('cfc'))) {
    const err = readSwiftArg(g, g.x(0), g.x(1) || 0)
    writeOptionalOut(g, createFail(g, err))
    return true
  }
  if (name.includes('12AnyPublisherV') && (name.endsWith('cfC') || name.endsWith('cfc'))) {
    const pub = resolvePublisherState(g, g.x(0))
    writeOptionalOut(g, eraseToAnyPublisher(g, pub))
    return true
  }

  // --- NotificationCenter.publisher(for:object:) ---
  if (name.includes('NSNotificationCenter') && name.includes('9publisher')) {
    const noteName = unwrapGuestObject(g, g.x(0))
    const filterObj = g.x(1) || 0
    const center = g.x(20) || 0
    writeOptionalOut(g, createNotificationPublisher(g, noteName, filterObj, center))
    return true
  }

  // --- Timer.publish(every:...) & connect/autoconnect ---
  if (name.includes('NSTimer') && name.includes('7publish')) {
    const interval = typeof g.double === 'function' ? g.double(0) : 1
    writeOptionalOut(g, createTimerPublisher(g, interval))
    return true
  }
  if (name.includes('TimerPublisher') && name.includes('7connect')) {
    const pub = swiftSelfPublisher(g)
    const conn = pub?.connect ? pub.connect() : createCancellable(g, null)
    writeOptionalOut(g, conn)
    return true
  }
  if (name.includes('11autoconnect')) {
    const pub = swiftSelfPublisher(g)
    const auto = pub?.autoconnect ? pub.autoconnect() : eraseToAnyPublisher(g, pub)
    writeOptionalOut(g, auto)
    return true
  }

  // --- Publisher Extension Operators ---
  if (name.includes('9PublisherPAAE')) {
    const pub = swiftSelfPublisher(g)

    if (name.includes('4sink17receiveCompletion')) {
      const compFn = g.x(0), compCtx = g.x(1)
      const valFn = g.x(2), valCtx = g.x(3)
      const c = sinkPublisher(
        g,
        pub,
        valFn ? { kind: 'swift', fn: valFn, ctx: valCtx, meta: pub?.valueMeta || 0 } : null,
        compFn ? { kind: 'swift', fn: compFn, ctx: compCtx } : null
      )
      g.ret(c)
      return true
    }
    if (name.includes('4sink12receiveValue') || name.includes('4sink')) {
      const valFn = g.x(0), valCtx = g.x(1)
      const c = sinkPublisher(g, pub, valFn ? { kind: 'swift', fn: valFn, ctx: valCtx, meta: pub?.valueMeta || 0 } : null)
      g.ret(c)
      return true
    }
    if (name.includes('6assign2to2on')) {
      const keyPath = g.x(0)
      const target = g.x(1)
      g.ret(assignPublisher(g, pub, keyPath, target))
      return true
    }
    if (name.includes('10compactMap')) {
      const fn = g.x(0), ctx = g.x(1)
      const outMeta = g.x(4) || 0
      writeOptionalOut(g, compactMapPublisher(g, pub, { kind: 'swift', fn, ctx, inMeta: pub?.valueMeta || 0, outMeta }))
      return true
    }
    if (name.includes('3map')) {
      const fn = g.x(0), ctx = g.x(1)
      const outMeta = g.x(4) || 0
      writeOptionalOut(g, mapPublisher(g, pub, { kind: 'swift', fn, ctx, inMeta: pub?.valueMeta || 0, outMeta }))
      return true
    }
    if (name.includes('6filter')) {
      const fn = g.x(0), ctx = g.x(1)
      writeOptionalOut(g, filterPublisher(g, pub, { kind: 'swift', fn, ctx, inMeta: pub?.valueMeta || 0 }))
      return true
    }
    if (name.includes('16removeDuplicates2by')) {
      const fn = g.x(0), ctx = g.x(1)
      writeOptionalOut(g, removeDuplicatesPublisher(g, pub, { kind: 'swift', fn, ctx }))
      return true
    }
    if (name.includes('16removeDuplicates')) {
      writeOptionalOut(g, removeDuplicatesPublisher(g, pub))
      return true
    }
    if (name.includes('9dropFirst')) {
      const count = Number(BigInt.asIntN(64, g.reg(0)))
      writeOptionalOut(g, dropFirstPublisher(g, pub, count))
      return true
    }
    if (name.includes('6prefix')) {
      const count = Number(BigInt.asIntN(64, g.reg(0)))
      writeOptionalOut(g, prefixPublisher(g, pub, count))
      return true
    }
    if (name.includes('5first5where')) {
      const fn = g.x(0), ctx = g.x(1)
      writeOptionalOut(g, firstPublisher(g, pub, { kind: 'swift', fn, ctx, inMeta: pub?.valueMeta || 0 }))
      return true
    }
    if (name.includes('5first')) {
      writeOptionalOut(g, firstPublisher(g, pub))
      return true
    }
    if (name.includes('4scan')) {
      const initVal = readSwiftArg(g, g.x(0))
      const fn = g.x(1), ctx = g.x(2)
      writeOptionalOut(g, scanPublisher(g, pub, initVal, { kind: 'swift', fn, ctx }))
      return true
    }
    if (name.includes('13combineLatest')) {
      const other = resolvePublisherState(g, g.x(0))
      writeOptionalOut(g, combineLatestPublishers(g, pub, other))
      return true
    }
    if (name.includes('5merge')) {
      const other = resolvePublisherState(g, g.x(0))
      writeOptionalOut(g, mergePublishers(g, pub, other))
      return true
    }
    if (name.includes('3zip')) {
      const other = resolvePublisherState(g, g.x(0))
      writeOptionalOut(g, zipPublishers(g, pub, other))
      return true
    }
    if (name.includes('8debounce')) {
      const dueSec = typeof g.double === 'function' ? g.double(0) : 0
      const sched = g.x(1) || 'main'
      writeOptionalOut(g, debouncePublisher(g, pub, dueSec, sched))
      return true
    }
    if (name.includes('7receive2on')) {
      const sched = g.x(0) || 'main'
      writeOptionalOut(g, receiveOnPublisher(g, pub, sched))
      return true
    }
    if (name.includes('15eraseToAnyPublisher')) {
      writeOptionalOut(g, eraseToAnyPublisher(g, pub))
      return true
    }
  }

  return false
}

// --- ObjC / Message Dispatch (`combineMessage`) ---

export function combineMessage(g, obj, selectorOrName, maybeSelector) {
  const hasExplicitName = arguments.length >= 4 && typeof maybeSelector === 'string'
  const name = hasExplicitName ? selectorOrName : g.objName(obj)
  const selector = hasExplicitName ? maybeSelector : selectorOrName

  if (!isCombineClass(name)) return false

  if (selector === 'alloc') {
    const isClassRef = !g.objects.has(obj)
    g.ret(g.object(name, null, isClassRef ? obj : 0))
    return true
  }

  // --- AnyCancellable ---
  if (name === 'AnyCancellable') {
    if (selector === 'initWithCancel:') {
      const cancelBlock = g.x(2)
      const ref = createCancellable(g, cancelBlock)
      const st = g.objects.get(ref).value
      g.objects.get(obj).value = st
      st.ref = obj
      g.ret(obj)
      return true
    }
    const st = resolveCancellableState(g, obj)
    switch (selector) {
      case 'cancel':
        st?.cancel()
        return true
      case 'isCancelled':
        g.ret(st?.cancelled ? 1 : 0)
        return true
      case 'storeIn:':
        storeCancellable(g, obj, g.x(2))
        return true
      case 'retain':
        if (st) st.retainCount++
        g.ret(obj)
        return true
      case 'release':
        if (st) {
          st.retainCount--
          if (st.retainCount <= 0) st.cancel()
        }
        return true
      case 'dealloc':
        st?.cancel()
        return true
    }
    return false
  }

  // --- PassthroughSubject ---
  if (name === 'PassthroughSubject') {
    if (selector === 'new' || selector === 'subject') {
      g.ret(createSubject(g, 'passthrough'))
      return true
    }
    if (selector === 'init') {
      const st = createSubjectState(g, 'passthrough')
      st.ref = obj
      st.className = 'PassthroughSubject'
      g.objects.get(obj).value = st
      g.ret(obj)
      return true
    }
  }

  // --- CurrentValueSubject ---
  if (name === 'CurrentValueSubject') {
    if (selector === 'subjectWithValue:') {
      g.ret(createSubject(g, 'currentValue', unwrapGuestObject(g, g.x(2))))
      return true
    }
    if (selector === 'initWithValue:') {
      const st = createSubjectState(g, 'currentValue', unwrapGuestObject(g, g.x(2)))
      st.ref = obj
      st.className = 'CurrentValueSubject'
      g.objects.get(obj).value = st
      g.ret(obj)
      return true
    }
    const st = resolvePublisherState(g, obj)
    if (selector === 'value') {
      g.ret(wrapGuestObject(g, st?.value))
      return true
    }
    if (selector === 'setValue:') {
      st?.send(unwrapGuestObject(g, g.x(2)))
      return true
    }
  }

  // --- Published / PublishedPublisher ---
  if (name === 'Published' || name === 'PublishedPublisher') {
    if (selector === 'initWithValue:') {
      const val = unwrapGuestObject(g, g.x(2))
      const created = createPublished(g, val)
      g.objects.get(obj).value = g.objects.get(created).value
      g.ret(obj)
      return true
    }
    const rec = g.objects.get(obj)?.value
    if (selector === 'wrappedValue' || selector === 'value') {
      const val = rec?.publisher ? rec.publisher.value : rec?.value
      g.ret(wrapGuestObject(g, val))
      return true
    }
    if (selector === 'setWrappedValue:' || selector === 'setValue:') {
      const next = unwrapGuestObject(g, g.x(2))
      if (rec?.publisher) rec.publisher.send(next)
      else rec?.send?.(next)
      return true
    }
    if (selector === 'projectedValue') {
      g.ret(rec?.publisherRef || obj)
      return true
    }
  }

  // --- Just / Empty / Fail ---
  if (name === 'Just') {
    if (selector === 'justWithValue:') {
      g.ret(createJust(g, unwrapGuestObject(g, g.x(2))))
      return true
    }
    if (selector === 'initWithValue:') {
      const ref = createJust(g, unwrapGuestObject(g, g.x(2)))
      g.objects.get(obj).value = g.objects.get(ref).value
      g.ret(obj)
      return true
    }
    if (selector === 'output') {
      g.ret(wrapGuestObject(g, g.objects.get(obj)?.value?.output))
      return true
    }
  }

  if (name === 'Empty') {
    if (selector === 'empty') {
      g.ret(createEmpty(g, true))
      return true
    }
    if (selector === 'emptyWithCompleteImmediately:') {
      g.ret(createEmpty(g, Boolean(g.x(2))))
      return true
    }
  }

  if (name === 'Fail') {
    if (selector === 'failWithError:') {
      g.ret(createFail(g, unwrapGuestObject(g, g.x(2))))
      return true
    }
    if (selector === 'error') {
      g.ret(wrapGuestObject(g, g.objects.get(obj)?.value?.error))
      return true
    }
  }

  // --- NotificationCenterPublisher ---
  if (name === 'NotificationCenterPublisher') {
    if (selector === 'publisherForName:object:' || selector === 'publisherForName:object:center:') {
      const noteName = unwrapGuestObject(g, g.x(2))
      const filterObj = g.x(3) || 0
      const center = selector === 'publisherForName:object:center:' ? (g.x(4) || 0) : 0
      g.ret(createNotificationPublisher(g, noteName, filterObj, center))
      return true
    }
  }

  // --- TimerPublisher ---
  if (name === 'TimerPublisher') {
    if (selector === 'publishEvery:') {
      g.ret(createTimerPublisher(g, g.double(0)))
      return true
    }
    if (selector === 'publishEvery:tolerance:') {
      g.ret(createTimerPublisher(g, g.double(0), { tolerance: g.double(1) }))
      return true
    }
    const pub = resolvePublisherState(g, obj)
    if (selector === 'connect') {
      g.ret(pub?.connect ? pub.connect() : createCancellable(g, null))
      return true
    }
    if (selector === 'autoconnect') {
      g.ret(pub?.autoconnect ? pub.autoconnect() : eraseToAnyPublisher(g, pub))
      return true
    }
    if (selector === 'fire') {
      pub?.fire?.()
      return true
    }
  }

  // --- Common Publisher / Subject Messages ---
  const pub = resolvePublisherState(g, obj)
  if (!pub) return false

  switch (selector) {
    case 'send:':
      pub.send?.(unwrapGuestObject(g, g.x(2)))
      return true
    case 'send':
      pub.send?.(undefined)
      return true
    case 'sendCompletion:': {
      const arg = g.x(2)
      pub.sendCompletion?.(arg ? { type: 'failure', error: unwrapGuestObject(g, arg) } : { type: 'finished' })
      return true
    }
    case 'sendFinished':
      pub.sendCompletion?.({ type: 'finished' })
      return true
    case 'sendFailure:':
      pub.sendCompletion?.({ type: 'failure', error: unwrapGuestObject(g, g.x(2)) })
      return true
    case 'eraseToAnyPublisher':
      g.ret(eraseToAnyPublisher(g, pub))
      return true
    case 'sinkWithReceiveValue:':
      g.ret(sinkPublisher(g, pub, g.x(2)))
      return true
    case 'sinkWithReceiveCompletion:receiveValue:':
      g.ret(sinkPublisher(g, pub, g.x(3), g.x(2)))
      return true
    case 'assignToKeyPath:onObject:':
      g.ret(assignPublisher(g, pub, unwrapGuestObject(g, g.x(2)), g.x(3)))
      return true
    case 'map:':
      g.ret(mapPublisher(g, pub, g.x(2)))
      return true
    case 'compactMap:':
      g.ret(compactMapPublisher(g, pub, g.x(2)))
      return true
    case 'filter:':
      g.ret(filterPublisher(g, pub, g.x(2)))
      return true
    case 'removeDuplicates':
      g.ret(removeDuplicatesPublisher(g, pub))
      return true
    case 'removeDuplicatesBy:':
      g.ret(removeDuplicatesPublisher(g, pub, g.x(2)))
      return true
    case 'dropFirst:':
      g.ret(dropFirstPublisher(g, pub, Number(BigInt.asIntN(64, g.reg(2)))))
      return true
    case 'prefix:':
      g.ret(prefixPublisher(g, pub, Number(BigInt.asIntN(64, g.reg(2)))))
      return true
    case 'first':
      g.ret(firstPublisher(g, pub))
      return true
    case 'firstWhere:':
      g.ret(firstPublisher(g, pub, g.x(2)))
      return true
    case 'scan:nextPartialResult:':
      g.ret(scanPublisher(g, pub, unwrapGuestObject(g, g.x(2)), g.x(3)))
      return true
    case 'combineLatest:':
      g.ret(combineLatestPublishers(g, pub, g.x(2)))
      return true
    case 'mergeWith:':
      g.ret(mergePublishers(g, pub, g.x(2)))
      return true
    case 'zipWith:':
      g.ret(zipPublishers(g, pub, g.x(2)))
      return true
    case 'debounce:scheduler:':
      g.ret(debouncePublisher(g, pub, g.double(0), unwrapGuestObject(g, g.x(2))))
      return true
    case 'receiveOn:':
      g.ret(receiveOnPublisher(g, pub, unwrapGuestObject(g, g.x(2)) || 'main'))
      return true
  }

  return false
}
