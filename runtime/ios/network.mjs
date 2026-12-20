// The Oil module owns Network.framework objects, state transitions, local
// pairing, discovery and the C, Swift and Objective-C entrypoints. A bridge
// binds the guest ABI and its optional asynchronous transport to that module.
import { network, networkCall, networkValue } from '../http-protocol.mjs'
import { invokeGuestBlock, retainGuestBlock } from './services.mjs'

const encoder = new TextEncoder()
const constants = networkValue(network.nw_constants)
export const NW_PATH_STATUS = Object.freeze(constants.NW_PATH_STATUS)
export const NW_INTERFACE_TYPE = Object.freeze(constants.NW_INTERFACE_TYPE)
export const NW_CONNECTION_STATE = Object.freeze(constants.NW_CONNECTION_STATE)
export const NW_LISTENER_STATE = Object.freeze(constants.NW_LISTENER_STATE)
export const NW_BROWSER_STATE = Object.freeze(constants.NW_BROWSER_STATE)
export const NW_ENDPOINT_TYPE = Object.freeze(constants.NW_ENDPOINT_TYPE)
export const NW_BROWSE_RESULT_CHANGE = Object.freeze(constants.NW_BROWSE_RESULT_CHANGE)

const classes = new Set(networkValue(network.nw_classes))
const symbols = networkValue(network.nw_symbols)
export const networkHostNames = new Set(symbols.keys())

export function isNetworkClass(name) {
  return typeof name === 'string' && (classes.has(name) || name.startsWith('Network.') ||
    name.startsWith('_TtC7Network') || name.startsWith('_TtV7Network'))
}

function safeCString(g, ptr) {
  if (!ptr) return ''
  const rec = g.objects?.get(ptr)
  if (rec && typeof rec.value === 'string') return rec.value
  try { return g.string(ptr) } catch { return '' }
}

function allocCString(g, str) {
  const bytes = encoder.encode(String(str ?? ''))
  const ptr = g.alloc(bytes.length + 1)
  const buf = new Uint8Array(bytes.length + 1)
  buf.set(bytes, 0)
  buf[bytes.length] = 0
  g.write(ptr, buf)
  return ptr
}

function isSentinelBlock(addr) {
  if (!addr) return true
  if (typeof addr === 'bigint') {
    return addr === 0n || addr === 0xffffffffffffffffn || addr < 0x1000n
  }
  if (typeof addr === 'number') {
    return addr <= 0 || addr < 0x1000 || !Number.isSafeInteger(addr)
  }
  return false
}

function retainCallback(g, cb, ctx = 0) {
  if (!cb) return null
  if (typeof cb === 'function') return cb
  if (typeof cb === 'object' && cb.fn) return cb
  if (isSentinelBlock(cb)) return null
  // Check if ObjC block (isa starts with __NSConcrete)
  try {
    const isa = g.ptr(cb)
    const sym = g.names?.get(isa)
    if (typeof sym === 'string' && sym.startsWith('__NSConcrete')) {
      return { kind: 'block', ptr: retainGuestBlock(g, cb) }
    }
  } catch { /* fall through */ }
  // Otherwise treat as Swift function pointer + optional context or block
  if (ctx) return { kind: 'swiftClosure', fn: cb, ctx }
  try {
    const imp = g.ptr(cb + 16)
    if (imp) return { kind: 'block', ptr: retainGuestBlock(g, cb) }
  } catch { /* ignore */ }
  return { kind: 'swiftClosure', fn: cb, ctx: 0 }
}

function invokeCallback(g, cb, ...args) {
  if (!cb) return 0n
  if (typeof cb === 'function') return cb(...args)
  if (cb.kind === 'block') return invokeGuestBlock(g, cb.ptr, ...args)
  if (cb.kind === 'swiftClosure') {
    const regs = { 20: cb.ctx || 0, 21: 0 }
    for (let i = 0; i < args.length; i++) regs[i] = args[i]
    return g.call(cb.fn, regs)[0]
  }
  return 0n
}

// Only ordinary JS values may escape a networkCall. The host table is
// process-scoped, so a callback may re-enter this or another guest safely.
const bridges = new WeakMap()
function bridge(g) {
  let host = bridges.get(g)
  if (host) return host
  host = {
    guest: g,
    reg: i => g.x(i),
    reg32: i => Number(g.reg(i) & 0xffffffffn),
    isAllOnes: i => g.reg(i) === 0xffffffffffffffffn,
    symbol: address => g.names?.get(address),
    pointer(address) { try { return g.ptr(address) } catch { return 0 } },
    clearError: () => g.reg(21, 0n),
    ret: v => g.ret(v ?? 0),
    metadata: key => g.ret(typeof g.frameworkType === 'function' ? g.frameworkType(key, 0, 8) : g.alloc(64), 0),
    wrap: (kind, value) => g.object(kind, value),
    cstring: ptr => safeCString(g, ptr),
    swiftString: i => typeof g.str === 'function' ? g.str(i) : safeCString(g, g.x(i)),
    allocCString: value => allocCString(g, value),
    readBytes: (address, count) => g.read(address, count),
    allocBytes(bytes) {
      const ptr = g.alloc(bytes.length)
      g.write(ptr, bytes)
      return ptr
    },
    storeWord: (address, value) => g.put(address, value),
    newSet: () => new Set(),
    isObject: v => v !== null && typeof v === 'object',
    isNull: (v, key) => v?.[key] === null,
    isBytes: v => v instanceof Uint8Array,
    encode: s => encoder.encode(s),
    parseInt: s => Number.parseInt(s, 10) || 0,
    retain: (callback, context) => retainCallback(g, callback, context),
    call: (callback, args) => invokeCallback(g, callback, ...args),
    enqueue(job) {
      const run = () => networkCall(network.nw_run, host, job)
      if (Array.isArray(g.workQueue)) g.workQueue.push(run)
      else run()
    },
    connect(factory, api) {
      const { connection } = api
      api.onData = (data, complete = false) => {
        const bytes = data instanceof Uint8Array ? data : encoder.encode(String(data ?? ''))
        networkCall(network.nw_incoming, host, connection, bytes, complete)
      }
      api.onState = (state, code = 0) => networkCall(network.nw_transport_state, host, connection, state, code, '')
      api.onError = (code = 54, message = '') => networkCall(network.nw_transport_state, host, connection, undefined, code, message)
      if (typeof factory === 'function') return factory(api)
      if (typeof factory.connect === 'function') return factory.connect(api)
    },
    send(transport, { bytes, isComplete, isFinal }) {
      try {
        if (typeof transport.send === 'function') transport.send(bytes, { isComplete, isFinal })
      } catch (error) { return error?.message || '' }
    },
    cancel(transport) { try { transport.cancel?.() } catch {} },
  }
  bridges.set(g, host)
  return host
}

export function notifyNetworkPathChange(g, status) {
  return networkCall(network.nw_notify, bridge(g), status)
}

export function cleanupNetwork(g) {
  if (g?._network) networkCall(network.nw_cleanup, bridge(g))
}

export function networkImport(g, name) {
  if (typeof name !== 'string') return false
  const op = symbols.get(name)
  if (!op && !name.startsWith('_$s7Network')) return false
  return networkCall((h, n) => network.nw_import(h, n, op ?? ''), bridge(g), name)
}

export function networkMessage(g, obj, selector) {
  const name = g.objects.get(obj)?.name || g.objName?.(obj)
  if (!isNetworkClass(name) || typeof selector !== 'string' || selector.length > 128) return false
  return networkCall((h, id, n) => network.nw_message(h, id, n, selector), bridge(g), obj, name)
}
