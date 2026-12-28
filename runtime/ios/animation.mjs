// QuartzCore and SpriteKit share the same Objective-C calling convention.
// Each Oil entry holds temporary references until its last synchronous
// callback returns. No VM, guest object or register is retained by Wasm.
import createAnimationCore from '../wasm/ios-animation-core.mjs'
import createMotion from '../wasm/motion.mjs'
import createQuartz from '../wasm/quartz.mjs'
import { doubleBits, recordScope } from './oil.mjs'

const animationCore = createAnimationCore({})
const animationValues = () => {
  const cells = animationCore.cells
  return new Float64Array(cells.buffer, cells.byteOffset, cells.length)
}

function readString(g, ptr) {
  if (!ptr) return ''
  if (typeof ptr === 'string') return ptr
  const rec = g.objects?.get(ptr)
  if (rec && typeof rec.value === 'string') return rec.value
  try {
    return typeof g.string === 'function' ? g.string(ptr) : ''
  } catch {
    return ''
  }
}
export function retainBlock(g, block) {
  if (!block) return 0
  if (typeof block === 'function') return block
  if (typeof g.symbol === 'function' && typeof g.ptr === 'function' && typeof g.copy === 'function') {
    const stackIsa = g.symbol('__NSConcreteStackBlock')
    if (g.ptr(block) === stackIsa) {
      const desc = g.ptr(block + 24)
      const length = g.ptr(desc + 8)
      if (length >= 32 && length <= 65536) {
        const copy = g.alloc(length)
        g.copy(copy, block, length)
        return copy
      }
    }
  }
  return block
}
export function invokeBlock(g, block, ...args) {
  if (!block) return 0n
  if (typeof block === 'function') return block(...args)
  if (typeof g.ptr !== 'function' || typeof g.call !== 'function') return 0n
  const imp = g.ptr(block + 16)
  if (!imp) return 0n
  const regs = { 0: block, 21: 0 }
  for (let i = 0; i < args.length; i++) regs[i + 1] = args[i]
  const res = g.call(imp, regs)
  return Array.isArray(res) ? res[0] : (res ?? 0n)
}
function lookupGuestMethod(g, receiver, selector) {
  if (!receiver || !selector) return null
  const classes = g.uiKit?.classes || g.hostedClasses
  const rec = g.objects?.get(receiver)
  let cls = rec?.cls || (classes?.has(receiver) && typeof g.word === 'function' ? Number(g.word(receiver)) : 0)
  if (classes?.size && cls) {
    for (let i = 0; i < 64 && cls && classes.has(cls); i++) {
      const info = classes.get(cls)
      if (!info.methods.has(selector)) info.methods.set(selector, g.method(cls, selector))
      const entry = info.methods.get(selector)
      if (entry) return entry
      cls = info.parent
    }
  }
  if (typeof g.method === 'function') {
    let directCls = cls
    if (!directCls && typeof g.ptr === 'function') {
      try { directCls = g.ptr(receiver) } catch { directCls = 0 }
    }
    if (directCls) {
      try {
        const m = g.method(directCls, selector)
        if (m) return m
      } catch {}
    }
  }
  return null
}

function send(g, target, selector, args, d0) {
  const name = readString(g, selector)
  if (!target || !name) return false
  const method = lookupGuestMethod(g, target, name)
  if (method?.imp && typeof g.call === 'function') {
    const regs = { 0: target, 1: method.sel || (typeof selector === 'number' ? selector : 0), 21: 0 }
    if (d0 !== undefined) regs.D0 = doubleBits(d0)
    for (let i = 0; i < args.length; i++) regs[i + 2] = args[i]
    g.call(method.imp, regs)
    return true
  }
  if (!g.invokeSelector) return false
  const result = d0 === undefined ? g.invokeSelector(target, name, ...args) : g.invokeSelector(target, name, d0, ...args)
  return result !== undefined && result !== false
}

function resolveClass(g, obj, names) {
  const rec = g.objects?.get(obj)
  if (names.has(rec?.skKind)) return rec.skKind
  if (names.has(rec?.base)) return rec.base
  if (names.has(rec?.name)) return rec.name
  const direct = g.objName?.(obj) || ''
  if (names.has(direct)) return direct
  const classes = g.uiKit?.classes || g.hostedClasses
  let cls = rec?.cls || (classes?.has(obj) ? obj : 0)
  for (let i = 0; i < 64 && cls && classes?.has(cls); i++) {
    const info = classes.get(cls)
    if (names.has(info.name)) return info.name
    cls = info.parent
  }
  if (cls) {
    const name = g.objName?.(cls)
    if (names.has(name)) return name
  }
  return rec?.base || rec?.name || direct
}

function doubles(api) {
  return new Float64Array(api.cells.buffer, api.cells.byteOffset, api.cells.length)
}

// Both one-page frameworks reserve their final double for direct record
// transfers, avoiding a temporary reference and BigInt for every field.
const REAL_IO = 8191

export function motionBridge(create, adapters) {
  let guest, cells, engine, workspace
  const current = () => guest
  const { refs, get, pin, host } = recordScope(current)
  const motion = () => {
    if (!engine) {
      engine = createMotion()
      workspace = doubles(engine)
    }
    return engine
  }
  const api = create({
    ...host,
    record_of: p => pin(guest.objects?.get(p)),
    class_of: p => pin(resolveClass(guest, p, names)),
    guest_string: i => pin(readString(guest, get(i))),
    input_ref: i => pin(guest.x(i)),
    result_ref: i => guest.ret(get(i) || 0),
    x: i => guest.x(i),
    reg: i => guest.reg?.(i) ?? guest.x(i),
    retain: i => pin(retainBlock(guest, get(i))),
    block: i => { invokeBlock(guest, get(i)) },
    block_finished: (i, finished) => { invokeBlock(guest, get(i), finished ? 1 : 0) },
    take_last: a => pin(get(a).pop()),
    snapshot: a => pin([...get(a)]),
    map_size: a => get(a)?.size ?? 0,
    remove_ref: (a, i) => {
      const list = get(a), index = list?.indexOf(get(i)) ?? -1
      if (index >= 0) list.splice(index, 1)
    },
    double_in: i => doubleBits(guest.double(i)),
    read_real: (h, key) => {
      const value = get(h)?.[key]
      if (value == null) return false
      cells[REAL_IO] = value
      return true
    },
    write_real: (h, key) => { get(h)[key] = cells[REAL_IO] },
    box_cell: () => pin(cells[0]),
    write_double: i => guest.double(i, cells[0]),
    ...adapters({ get, pin, current, send, invokeBlock, motion, values: () => workspace, cells: () => cells }),
  })
  cells = doubles(api)
  const names = new Set(api.class_names().split(' '))
  function run(g, name, args, objects, unbox = false) {
    const prev = guest, mark = refs.length
    guest = g
    try {
      const result = objects ? api[name](...args, ...objects.map(pin)) : api[name](...args)
      return unbox ? get(result) : result
    } finally {
      refs.length = mark
      guest = prev
    }
  }
  function message(g, obj, selector) {
    if (!obj || typeof selector !== 'string' || !selector || selector.length > 128) return false
    const cls = resolveClass(g, obj, names)
    return typeof cls === 'string' && cls.length <= 128 && run(g, 'message', [obj, cls, selector])
  }
  const imported = (g, name) => typeof name === 'string' && name.length <= 128 && run(g, 'dispatch', [name])
  return { names, run, message, imported }
}

const f32 = new Float32Array(1)
const u32 = new Uint32Array(f32.buffer)

function readFloat(g, i) {
  if (typeof g.float === 'function') return g.float(i)
  u32[0] = g.x('S' + i) >>> 0
  return f32[0]
}

function writeFloat(g, i, v) {
  if (typeof g.float === 'function') {
    g.float(i, Number(v ?? 0))
    return
  }
  f32[0] = Number(v ?? 0)
  g.reg('S' + i, u32[0])
}

// Track layout is shared with oil/motion/tracks.oil. One six-cell row
// represents a key time, a type and up to four components, for all paths.
const trackKinds = { basic: 1, keyframe: 2, spring: 3, group: 4 }
const valueKinds = { number: 1, point: 2, size: 3, rect: 4, color: 5 }

function packValue(buffer, p, wrapped) {
  const { kind, value } = wrapped
  buffer[p + 1] = valueKinds[kind] || 0
  if (kind === 'number') buffer[p + 2] = value
  if (kind === 'point' || kind === 'rect') {
    buffer[p + 2] = value.x
    buffer[p + 3] = value.y
  }
  if (kind === 'size' || kind === 'rect') {
    const at = kind === 'rect' ? p + 4 : p + 2
    buffer[at] = value.width
    buffer[at + 1] = value.height
  }
  if (kind === 'color') {
    for (let i = 0; i < 4; i++) buffer[p + 2 + i] = value[i]
  }
}

function unpackValue(wrapped, v, p) {
  switch (wrapped.kind) {
    case 'number': return v[p]
    case 'point': return { x: v[p], y: v[p + 1] }
    case 'size': return { width: v[p], height: v[p + 1] }
    case 'rect': return { x: v[p], y: v[p + 1], width: v[p + 2], height: v[p + 3] }
    case 'color': return [v[p], v[p + 1], v[p + 2], v[p + 3]]
    default: return wrapped.value
  }
}

const channel = Symbol('channel')
const trackMeta = Symbol('trackMeta')
const oneEntry = Symbol('oneEntry')

// Track-kind codes mirror the packed workspace layout used by motion.
const KIND_KEYFRAME = 2
const KIND_SPRING = 3
const KIND_GROUP = 4
const ROW_LIMIT = 2728
const TIME_EPSILON = 1e-9
const TIMING_EPSILON = 1e-6
const TIMING_TOLERANCE = 1e-5

let sample0 = 0, sample1 = 0, sample2 = 0, sample3 = 0, sampleIndex = 0

function cubicAt(a, b, t) {
  const m = 1.0 - t
  const p = 3.0 * m
  const first = ((p * m) * t) * a
  const second = ((p * t) * t) * b
  return (first + second) + ((t * t) * t)
}

function cubicSlopeAt(a, b, t) {
  const m = 1.0 - t
  const first = ((3.0 * m) * m) * a
  const second = ((6.0 * m) * t) * (b - a)
  const third = ((3.0 * t) * t) * (1.0 - b)
  return (first + second) + third
}

function solveTiming(x, c1x, c1y, c2x, c2y) {
  if (x <= 0.0 || x >= 1.0 ||
      (c1x === 0.0 && c1y === 0.0 && c2x === 1.0 && c2y === 1.0)) return x
  let t = x
  for (let i = 0; i < 8; i++) {
    const m = 1.0 - t
    const p = 3.0 * m
    const c = ((((p * m) * t) * c1x) + (((p * t) * t) * c2x)) + ((t * t) * t)
    const err = c - x
    if (Math.abs(err) < TIMING_EPSILON) break
    const d = cubicSlopeAt(c1x, c2x, t)
    if (Math.abs(d) < TIMING_EPSILON) break
    const nt = t - err / d
    t = nt < 0.0 ? 0.0 : (nt > 1.0 ? 1.0 : nt)
  }
  const root = t
  if (Math.abs(cubicAt(c1x, c2x, root) - x) >= TIMING_TOLERANCE) {
    let lo = 0.0
    let hi = 1.0
    let mid = x
    for (let i = 0; i < 16; i++) {
      if (cubicAt(c1x, c2x, mid) < x) lo = mid
      else hi = mid
      mid = (lo + hi) * 0.5
    }
    return cubicAt(c1y, c2y, mid)
  }
  return cubicAt(c1y, c2y, root)
}

function phaseOf(x, period) {
  if (!(x >= period)) return x
  if (Math.abs(x) >= Infinity || !(period > 0.0)) return x - x
  if (x < period * 2.0) return x - period
  let rem = x
  let step = period
  while (step * 2.0 <= x) step = step * 2.0
  while (rem >= period) {
    if (rem >= step) rem = rem - step
    step = step * 0.5
  }
  return rem
}

function interpolateAt(track, index, t) {
  const row = 16 + 6 * index
  const kind = track[row + 1]
  const nextKind = track[row + 7]
  if (kind === 0 || kind !== nextKind) {
    const left = kind !== nextKind && t < 0.5
    const p = left ? row : row + 6
    sampleIndex = left ? index : index + 1
    sample0 = track[p + 2]
    sample1 = track[p + 3]
    sample2 = track[p + 4]
    sample3 = track[p + 5]
  } else {
    sampleIndex = index
    if (kind === 1) {
      const av = track[row + 2]
      const bv = track[row + 8]
      sample0 = av + ((bv - av) * t)
    } else if (kind === 2 || kind === 3) {
      const a0 = track[row + 2]
      const b0 = track[row + 8]
      const a1 = track[row + 3]
      const b1 = track[row + 9]
      sample0 = a0 + ((b0 - a0) * t)
      sample1 = a1 + ((b1 - a1) * t)
    } else {
      for (let i = 0; i < 4; i++) {
        const av = track[row + 2 + i]
        const bv = track[row + 8 + i]
        const mix = av + ((bv - av) * t)
        if (i === 0) sample0 = mix
        else if (i === 1) sample1 = mix
        else if (i === 2) sample2 = mix
        else sample3 = mix
      }
    }
  }
}

// Evaluate one packed track without crossing the JS/Wasm boundary. The input
// layout and floating-point operation order match blood/motion's sample_track
// so results stay bit-identical while avoiding per-layer temporary buffers.
function samplePacked(g, entry, now) {
  const meta = entry[trackMeta]
  const track = meta.track
  const elapsed = ((now - meta.start) * meta.speed) + meta.offset
  const duration = meta.duration
  const kind = meta.kind
  const reverse = meta.reverse
  const before = elapsed < 0.0
  const instant = duration === 0.0
  const done = !before && ((instant && kind !== KIND_GROUP) || elapsed >= meta.totalEps)
  let state = 0
  if (!(before && (kind === KIND_GROUP || !meta.backwards))) {
    let pos
    if (before) pos = 0.0
    else if (done) pos = duration
    else if (!(elapsed >= meta.span)) pos = elapsed
    else pos = phaseOf(elapsed, meta.span)
    const local = reverse && pos > duration ? duration - (pos - duration) : pos
    let t
    if (before) t = 0.0
    else if (instant) t = 1.0
    else if (done && reverse) t = 0.0
    else {
      const r = local / duration
      t = r < 0.0 ? 0.0 : (r > 1.0 ? 1.0 : r)
    }
    let sampleBits = 0
    if (!(kind === KIND_GROUP || meta.rows < 2)) {
      if (kind === KIND_KEYFRAME) {
        let c1x = meta.c1x, c1y = meta.c1y, c2x = meta.c2x, c2y = meta.c2y
        if (meta.tfPtr) {
          const tf = g.objects?.get(meta.tfPtr)?.value
          if (tf) { c1x = tf.c1x; c1y = tf.c1y; c2x = tf.c2x; c2y = tf.c2y }
        }
        const pf = solveTiming(t, c1x, c1y, c2x, c2y)
        const n = meta.rows
        const stop = n - 1
        let lo = 0
        let hi = stop
        while (lo < hi) {
          const mid = (lo + hi) >> 1
          const row = 16 + 6 * mid
          const ef = track[row + 6]
          if (mid + 2 < n && pf > ef) lo = mid + 1
          else hi = mid
        }
        if (lo < stop) {
          const row = 16 + 6 * lo
          const sf = track[row]
          const ef = track[row + 6]
          let tf = 1.0
          if (ef > sf) {
            const r = (pf - sf) / (ef - sf)
            tf = r < 0.0 ? 0.0 : (r > 1.0 ? 1.0 : r)
          }
          interpolateAt(track, lo, tf)
        } else sampleIndex = -1
      } else if (kind === KIND_SPRING) {
        if (t >= 1.0 || local <= 0.0) {
          interpolateAt(track, 0, t >= 1.0 ? 1.0 : 0.0)
        } else {
          const branch = meta.springBranch
          const envelope = Math.exp(meta.springR1 * local)
          const arg = meta.springR2 * local
          let trig = arg
          let cos = 0.0
          if (branch === 0) {
            cos = Math.cos(arg)
            trig = Math.sin(arg)
          } else if (branch === 2) {
            trig = Math.exp(arg)
          }
          let y
          if (branch === 2) {
            y = (meta.springA * envelope) + (meta.springB * trig)
          } else {
            y = envelope * ((branch === 1 ? -1.0 : -cos) + (meta.springA * trig))
          }
          interpolateAt(track, 0, 1.0 + y)
          sampleBits = 4
        }
      } else {
        let c1x = meta.c1x, c1y = meta.c1y, c2x = meta.c2x, c2y = meta.c2y
        if (meta.tfPtr) {
          const tf = g.objects?.get(meta.tfPtr)?.value
          if (tf) { c1x = tf.c1x; c1y = tf.c1y; c2x = tf.c2x; c2y = tf.c2y }
        }
        interpolateAt(track, 0, solveTiming(t, c1x, c1y, c2x, c2y))
      }
    }
    state = 2 | sampleBits
  }
  return done ? (state | 1) : state
}

function valueFromKind(kind, fallback) {
  switch (kind) {
    case 'number': return sample0
    case 'point': return { x: sample0, y: sample1 }
    case 'size': return { width: sample0, height: sample1 }
    case 'rect': return { x: sample0, y: sample1, width: sample2, height: sample3 }
    case 'color': return [sample0, sample1, sample2, sample3]
    default: return fallback
  }
}

function prepareTrack(motion, v, entry, relative, spring, path) {
  const { anim, fromResolved, toResolved, keyframeValues, keyframeTimes } = entry
  const rows = keyframeValues || (fromResolved && toResolved ? [fromResolved, toResolved] : [])
  const track = new Float64Array(16 + 6 * rows.length)
  track[0] = relative ? 1 : 0
  track[1] = entry.startTime
  track[2] = entry.duration
  track[3] = anim.speed ?? 1
  track[4] = anim.timeOffset || 0
  track[5] = anim.repeatCount || 0
  track[6] = anim.repeatDuration || 0
  track[7] = anim.autoreverses ? 1 : 0
  track[8] = trackKinds[anim.kind] || 0
  if (spring) track.set(v.subarray(10, 15), 10)
  else track[12] = track[13] = 1
  track[15] = rows.length
  for (let i = 0, p = 16; i < rows.length; i++, p += 6) {
    track[p] = keyframeTimes ? keyframeTimes[i] : i
    packValue(track, p, rows[i])
  }
  const head = track.subarray(0, 28)
  v.set(head)
  const fill = anim.fillMode
  motion.prepare_track(typeof fill === 'string' && fill.length <= 32 ? fill : '')
  head.set(v.subarray(0, head.length))
  if (relative && fromResolved.kind === toResolved.kind) {
    entry.toResolved = { kind: toResolved.kind, value: unpackValue(toResolved, track, 24) }
  }
  if (path) Object.defineProperty(track, channel, { value: path })
  entry.track = track
  Object.defineProperty(entry, trackMeta, { configurable: true, value: {
    track,
    rows: rows.length,
    start: track[1],
    duration: track[2],
    speed: track[3],
    offset: track[4],
    span: track[5],
    totalEps: track[6],
    reverse: track[7] !== 0,
    kind: track[8],
    backwards: track[9] !== 0,
    tfPtr: anim.timingFunction && anim.kind !== 'spring' ? anim.timingFunction : 0,
    c1x: track[10],
    c1y: track[11],
    c2x: track[12],
    c2y: track[13],
    springBranch: track[10],
    springR1: track[11],
    springR2: track[12],
    springA: track[13],
    springB: track[14],
    channel: path || 0,
  } })
}

// A track larger than the engine's two pages is read through overlapping
// windows. No host callback can interleave an upload and its result.
function upload(g, motion, v, entry, now) {
  const { anim, track } = entry
  v.set(track.length <= v.length ? track : track.subarray(0, v.length))
  v[0] = now
  if (anim.timingFunction && anim.kind !== 'spring') {
    const tf = g.objects?.get(anim.timingFunction)?.value
    if (tf) {
      v[10] = tf.c1x
      v[11] = tf.c1y
      v[12] = tf.c2x
      v[13] = tf.c2y
    }
  }
  motion.sample_track()
  return v[0]
}

function sampleTrackSlow(g, motion, v, entry, cells, pin) {
  const { track, keyframeValues } = entry
  const flags = upload(g, motion, v, entry, cells[0])
  if (!(flags & 2) || !track[15]) return flags
  if (track[15] === 1) {
    cells[4] = pin(keyframeValues[0].kind)
    cells[5] = pin(keyframeValues[0].value)
    return flags
  }
  if (flags & 4) {
    // Wasm has no exp/sin/cos opcodes. Return these as a single vector.
    v[6] = Math.exp(v[6])
    if (v[10] === 0) {
      v[8] = Math.cos(v[7])
      v[7] = Math.sin(v[7])
    } else if (v[10] === 2) v[7] = Math.exp(v[7])
    motion.spring_result()
  }
  let offset = 0
  while (v[1] < 0) {
    offset += (v.length - 16) / 6 - 1
    const start = 16 + offset * 6
    v.set(track.subarray(start, start + v.length - 16), 16)
    v[15] = track[15] - offset
    motion.keyframes()
  }
  const source = keyframeValues ? keyframeValues[offset + v[1]] : (v[1] ? entry.toResolved : entry.fromResolved)
  cells[4] = pin(source.kind)
  cells[5] = pin(unpackValue(source, v, 2))
  return flags
}

function sampleTrack(g, motion, v, entry, cells, pin) {
  cells[4] = cells[5] = 0
  const meta = entry[trackMeta]
  if (!meta || meta.rows > ROW_LIMIT) return sampleTrackSlow(g, motion, v, entry, cells, pin)
  const flags = samplePacked(g, entry, cells[0])
  if (!(flags & 2) || !meta.rows) return flags
  if (meta.rows === 1) {
    const frame = entry.keyframeValues[0]
    cells[4] = pin(frame.kind)
    cells[5] = pin(frame.value)
    return flags
  }
  const source = entry.keyframeValues ? entry.keyframeValues[sampleIndex] : (sampleIndex ? entry.toResolved : entry.fromResolved)
  cells[4] = pin(source.kind)
  cells[5] = pin(valueFromKind(source.kind, source.value))
  return flags
}

const FAST_PATHS = new Set([
  'opacity', 'shadowOpacity', 'borderWidth', 'shadowRadius',
  'cornerRadius', 'zPosition', 'position',
])
const fastLayers = []

function cacheOneEntry(layer, entry) {
  Object.defineProperty(layer, oneEntry, { configurable: true, value: entry })
  return entry
}

function validTime(value) {
  return typeof value === 'number' && Math.abs(value) < Infinity
}

function fieldReal(owner, key, fallback) {
  if (owner == null) return fallback
  const value = owner[key]
  if (value == null) return fallback
  return Number(value)
}

function positiveValue(value) {
  if (Number.isNaN(value)) return NaN
  return value > 0 ? value : 0
}

function clampUnit(value) {
  if (Number.isNaN(value)) return NaN
  return value > 1 ? 1 : (value > 0 ? value : 0)
}

// Mirrors quartz write_path for the common scalar and position channels.
function applySimplePath(layer, key, value) {
  let pv = layer.presentationValues
  if (!pv) pv = layer.presentationValues = Object.create(null)
  pv[key] = value
  if (key === 'position') {
    const frame = layer.frame
    const width = fieldReal(frame, 'width', 0)
    const height = fieldReal(frame, 'height', 0)
    const x = fieldReal(value, 'x', 0)
    const y = fieldReal(value, 'y', 0)
    layer.position = { x, y }
    const next = { width, height }
    next.x = x - (width * 0.5)
    next.y = y - (height * 0.5)
    layer.frame = next
    return
  }
  let channel
  if (key === 'opacity' || key === 'shadowOpacity') channel = 1
  else if (key === 'borderWidth' || key === 'shadowRadius') channel = 2
  else if (key === 'cornerRadius') channel = 3
  else if (key === 'zPosition') channel = 4
  else channel = 0
  const raw = Number(value)
  let model
  if (channel === 1) model = clampUnit(raw)
  else if (channel >= 2 && channel <= 3) model = positiveValue(raw)
  else model = raw
  if (!(channel === 1 && key === 'opacity' && layer._uiViewAlphaAnim)) layer[key] = model
  if (channel === 3) layer.radius = model
}

// Step simple layers in one JS pass. Complex layers (callbacks, groups,
// transactions, colour/transform paths) fall back to the Quartz engine.
function fastStep(g, request) {
  const live = g._animatedLayers
  if (!live || live.size === 0) {
    const t = validTime(request) ? request
      : (validTime(g._mediaTimeSec) ? g._mediaTimeSec : performance.now() / 1000)
    g._mediaTimeSec = t
    return 0
  }
  if (!g.objects || typeof live[Symbol.iterator] !== 'function') return -1
  fastLayers.length = 0
  for (const ptr of live) {
    const layer = g.objects.get(ptr)
    if (!layer) return -1
    const entries = layer.animations
    if (!entries || entries.size !== 1) return -1
    let entry = layer[oneEntry]
    if (!entry || entries.get(entry.key) !== entry) {
      entry = cacheOneEntry(layer, entries.values().next().value)
    }
    if (!entry) return -1
    const meta = entry[trackMeta]
    const anim = entry.anim
    const key = anim?.keyPath
    if (!meta || meta.rows < 2 || meta.rows > ROW_LIMIT || meta.kind === KIND_GROUP ||
        entry.completed || entry.children != null || entry.tracker != null ||
        anim?.delegate || layer.ownerView || layer._uiViewAlphaAnim ||
        !FAST_PATHS.has(key)) return -1
    fastLayers.push(ptr, layer, entry)
  }
  const t = validTime(request) ? request
    : (validTime(g._mediaTimeSec) ? g._mediaTimeSec : performance.now() / 1000)
  g._mediaTimeSec = t
  const count = fastLayers.length / 3
  for (let i = 0; i < fastLayers.length; i += 3) {
    const ptr = fastLayers[i]
    const layer = fastLayers[i + 1]
    const entry = fastLayers[i + 2]
    const meta = entry[trackMeta]
    const anim = entry.anim
    const flags = samplePacked(g, entry, t)
    if (flags & 2) {
      let value
      if (entry.keyframeValues) {
        const frame = entry.keyframeValues[sampleIndex]
        value = valueFromKind(frame.kind, frame.value)
      } else {
        const source = sampleIndex ? entry.toResolved : entry.fromResolved
        value = valueFromKind(source.kind, source.value)
      }
      applySimplePath(layer, anim.keyPath, value)
    }
    if (flags & 1) {
      const removes = typeof anim.removedOnCompletion !== 'boolean' || anim.removedOnCompletion
      if (removes) {
        const entries = layer.animations
        entries.delete(entry.key)
        if (anim.keyPath === 'opacity') clearLayerAlphaAnim(layer)
        if (entries.size === 0) live.delete(ptr)
      }
      entry.completed = true
    }
  }
  if (count) g.dirty = true
  return count
}

// A scalar row carries the channel, guest handles, sampled value and
// optional frame/position inputs. Oil writes the model value in slot 4.
// Stop before reading an owner's frame. An earlier write may change it.
function stageScalars(g, m, v, c, pin, list, start, count) {
  const objects = g.objects
  const now = c[0]
  for (let i = 0, at = 16; i < count; i++, at += 12) {
    const layer = objects?.get(list[start + i])
    const entries = layer?.animations
    if (entries?.size !== 1) return i
    let entry = layer[oneEntry]
    if (!entry || entries.get(entry.key) !== entry) {
      entry = entries.values().next().value
      cacheOneEntry(layer, entry)
    }
    const meta = entry?.[trackMeta]
    const tag = meta ? meta.channel : entry?.track?.[channel]
    if (!tag || entry.completed) return i
    if (tag > 4) {
      const owner = layer.ownerView && objects.get(layer.ownerView)
      if (owner && (!layer.frame || owner.animations?.size)) return i
      c[at + 10] = owner ? pin(owner) : 0
    }
    let value
    if (meta && meta.rows <= ROW_LIMIT) {
      if (samplePacked(g, entry, now) !== 2) return i
      value = sample0
    } else {
      if (upload(g, m, v, entry, now) !== 2) return i
      value = v[2]
    }
    c[at] = tag
    c[at + 1] = pin(layer)
    c[at + 2] = pin(entry.anim.keyPath)
    c[at + 3] = value
    if (tag > 4) {
      const frame = layer.frame
      const other = tag === 5 ? 'y' : 'x'
      c[at + 5] = frame?.width || 0
      c[at + 6] = frame?.height || 0
      c[at + 7] = frame?.[other] || 0
      c[at + 8] = layer.position?.[other]
      c[at + 9] = layer.position?.[other] != null
    }
  }
  return count
}
function publishScalars(c, get, count) {
  for (let i = 0, at = 16; i < count; i++, at += 12) {
    const tag = c[at], layer = get(c[at + 1]), key = get(c[at + 2])
    const value = c[at + 3], model = c[at + 4]
    let pv = layer.presentationValues
    if (!pv) pv = layer.presentationValues = Object.create(null)
    pv[key] = value
    if (tag <= 4) {
      if (!(tag === 1 && key === 'opacity' && layer._uiViewAlphaAnim)) {
        layer[key] = model
      }
      if (tag === 3) layer.radius = model
    } else {
      const frame = layer.frame ?? { x: 0, y: 0, width: 0, height: 0 }
      const other = c[at + 8]
      layer.position = tag === 5 ? { x: value, y: other } : { x: other, y: value }
      layer.frame = tag === 5 ? { ...frame, x: model } : { ...frame, y: model }
      const owner = get(c[at + 10])
      if (owner) owner.frame = { ...layer.frame }
    }
  }
}

export function decomposeAffine(m) {
  const [a = 1, b = 0, c = 0, d = 1, tx = 0, ty = 0] = Array.isArray(m) ? m : [1, 0, 0, 1, 0, 0]
  animationCore.decompose_affine(a, b, c, d, tx, ty)
  const v = animationValues()
  return { sx: v[0], sy: v[1], rot: v[2], tx: v[3], ty: v[4] }
}

export function composeAffine({ sx = 1, sy = 1, rot = 0, tx = 0, ty = 0 }) {
  animationCore.compose_affine(sx, sy, rot, tx, ty)
  return Array.from(animationValues().subarray(0, 6))
}

function syncLayerTransform(g, layer) {
  if (!layer?.transformProps) return
  const tp = layer.transformProps
  const sx = tp['transform.scale.x'] ?? tp['transform.scale'] ?? 1
  const sy = tp['transform.scale.y'] ?? tp['transform.scale'] ?? 1
  const rot = tp['transform.rotation.z'] ?? tp['transform.rotation'] ?? 0
  const tx = tp['transform.translation.x'] ?? 0
  const ty = tp['transform.translation.y'] ?? 0
  const m = composeAffine({ sx, sy, rot, tx, ty })
  layer.transform = m
  if (layer.ownerView) {
    const owner = g.objects?.get(layer.ownerView)
    if (owner) owner.transform = [...m]
  }
}

function clearLayerAlphaAnim(layer) {
  if (!layer?._uiViewAlphaAnim) return
  let hasOpacity = false
  if (layer.animations) {
    for (const entry of layer.animations.values()) {
      if (entry?.anim?.keyPath === 'opacity' && !entry.completed) { hasOpacity = true; break }
    }
  }
  if (!hasOpacity) {
    layer._uiViewAlphaAnim = false
    if (layer.presentationValues) delete layer.presentationValues.opacity
  }
}

const f64View = new DataView(new ArrayBuffer(8))
function writeDoubleMem(g, addr, val) {
  f64View.setFloat64(0, Number.isFinite(val) ? val : 0, true)
  g.put(addr, f64View.getBigUint64(0, true))
}
function readDoubleMem(g, addr) {
  f64View.setBigUint64(0, BigInt.asUintN(64, g.word(addr)), true)
  return f64View.getFloat64(0, true)
}

function handleTransform3DImport(g, name) {
  if (!name.startsWith('_CATransform3D')) return false
  const write16 = call => {
    call()
    const dst = g.x(8)
    if (dst) {
      const v = animationValues()
      for (let i = 0; i < 16; i++) writeDoubleMem(g, dst + i * 8, v[i])
    }
    return true
  }
  if (name === '_CATransform3DMakeScale') {
    const sx = g.double(0), sy = g.double(1), sz = g.double(2)
    return write16(() => animationCore.transform3d_make_scale(sx, sy, sz))
  }
  if (name === '_CATransform3DMakeTranslation') {
    const tx = g.double(0), ty = g.double(1), tz = g.double(2)
    return write16(() => animationCore.transform3d_make_translation(tx, ty, tz))
  }
  if (name === '_CATransform3DMakeRotation') {
    const angle = g.double(0), ax = g.double(1), ay = g.double(2), az = g.double(3)
    return write16(() => animationCore.transform3d_make_rotation(angle, ax, ay, az))
  }
  if (name === '_CATransform3DMakeAffineTransform') {
    const src = g.x(0)
    const m = src ? Array.from({ length: 6 }, (_, i) => readDoubleMem(g, src + i * 8)) : [1, 0, 0, 1, 0, 0]
    return write16(() => animationCore.transform3d_make_affine(m[0], m[1], m[2], m[3], m[4], m[5]))
  }
  if (name === '_CATransform3DGetAffineTransform') {
    const src = g.x(0), dst = g.x(8)
    const m = src
      ? Array.from({ length: 16 }, (_, i) => readDoubleMem(g, src + i * 8))
      : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    animationCore.transform3d_get_affine(...m)
    if (dst) {
      const v = animationValues()
      for (let i = 0; i < 6; i++) writeDoubleMem(g, dst + i * 8, v[i])
    }
    return true
  }
  if (name === '_CATransform3DIsIdentity') {
    const src = g.x(0)
    if (!src) { g.ret(1); return true }
    const m = Array.from({ length: 16 }, (_, i) => readDoubleMem(g, src + i * 8))
    g.ret(animationCore.transform3d_is_identity(...m) ? 1 : 0)
    return true
  }
  return false
}

const quartz = motionBridge(createQuartz, ({ get, pin, current, send, motion, values, cells }) => ({
  clock_seconds: () => doubleBits(performance.now() / 1000),
  float_in: i => doubleBits(readFloat(current(), i)),
  write_float: i => writeFloat(current(), i, cells()[0]),
  dictionary: () => pin(Object.create(null)),
  add_ref: (s, h) => get(s).add(get(h)),
  delete_ref: (s, h) => get(s)?.delete(get(h)),
  first_value: m => pin(get(m).values().next().value),
  numeric_string: h => pin(Number(get(h))),
  hex_number: h => pin(parseInt(get(h), 16)),
  trim: h => pin(get(h).trim()),
  color_channels: h => {
    const rgba = get(h), c = cells()
    for (let i = 0; i < 4; i++) c[i + 1] = rgba[i]
  },
  rgba_text: () => {
    const c = cells()
    return pin(`rgba(${c[1]},${c[2]},${c[3]},${Number(c[4].toFixed(4))})`)
  },
  start_callback: (target, sel, p) => send(current(), target, sel, [p]),
  stop_callback: (target, sel, p, done) => send(current(), target, sel, [p, Number(done)]),
  fire_link: (target, sel, p) => send(current(), target, get(sel), [p]),
  cadence: h => {
    const m = motion(), v = values(), c = cells(), link = get(h)
    v[0] = link.preferredFrameRateRange?.preferred ?? 0
    v[1] = link.preferredFramesPerSecond
    v[2] = link.frameInterval
    v[3] = c[0]
    v[4] = link.lastFireSec
    const due = m.display_link(link.lastFireSec === null)
    c[1] = v[1]
    c[2] = v[2]
    c[3] = v[0]
    return due
  },
  curve: h => {
    const name = get(h)
    motion().timing_curve(name.length <= 48 ? name : '')
    cells().set(values().subarray(0, 4), 1)
  },
  spring_roots: () => {
    const m = motion(), v = values(), c = cells()
    v[10] = c[1]
    v[11] = c[2]
    v[12] = c[3]
    v[13] = v[12] ? Math.log1p(Math.abs(v[12]) / v[10]) : 0
    v[14] = 0
    m.spring_parameters()
    return m.cells[0]
  },
  pack_track: (e, relative, spring, path) => prepareTrack(motion(), values(), get(e), relative, spring, path),
  stage_scalars: (a, i, n) => stageScalars(current(), motion(), values(), cells(), pin, get(a), i, n),
  publish_scalars: n => publishScalars(cells(), get, n),
  sample: e => sampleTrack(current(), motion(), values(), get(e), cells(), pin),
  sync_transform: l => syncLayerTransform(current(), get(l)),
  clear_alpha_anim: l => clearLayerAlphaAnim(get(l)),
  transform3d_import: name => handleTransform3DImport(current(), name),
}))

function parseColorRGBA(css) {
  if (typeof css !== 'string') return null
  if (!animationCore.parse_color_rgba(css)) return null
  const v = animationValues()
  return [v[0], v[1], v[2], v[3]]
}

function resolveRecColor(g, rec, key) {
  const src = rec?.[key]
  if (!src) return null
  const target = typeof src === 'number' ? g.objects?.get(src) : src
  const val = target?.value
  return typeof val === 'string' ? val : null
}

function isLayerRec(rec) {
  const n = rec?.base || rec?.name || ''
  return n === 'CALayer' || n === 'CAGradientLayer' || n === 'CAShapeLayer' || n === 'CATextLayer'
}

function isViewOrLayerRec(rec) {
  if (!rec) return false
  if (isLayerRec(rec)) return true
  if (rec.frame || rec.layer || rec.alpha !== undefined || rec.transform || rec.background) return true
  const n = rec.base || rec.name || ''
  return n.startsWith('UI') && n !== 'UIColor' && n !== 'UIFont' && n !== 'UIImage' && n !== 'UIScreen' &&
    n !== 'UIApplication' && n !== 'UILayoutGuide' && !n.endsWith('Controller') && !n.endsWith('Item') && !n.endsWith('Action')
}

function snapshotAnimatedState(g) {
  const snap = new Map()
  if (!g.objects) return snap
  for (const [ptr, rec] of g.objects) {
    if (!isViewOrLayerRec(rec)) continue
    const layerPtr = isLayerRec(rec) ? ptr : (rec.layer || 0)
    const layerRec = layerPtr ? g.objects.get(layerPtr) : null
    const bg = isLayerRec(rec)
      ? resolveRecColor(g, rec, 'backgroundColor')
      : (resolveRecColor(g, rec, 'background') || resolveRecColor(g, layerRec, 'backgroundColor'))
    const cornerRadius = layerRec ? (layerRec.cornerRadius ?? layerRec.radius ?? 0) : (rec.radius ?? 0)
    snap.set(ptr, {
      isLayer: isLayerRec(rec),
      alpha: typeof rec.alpha === 'number' ? rec.alpha : 1,
      opacity: typeof rec.opacity === 'number' ? rec.opacity : 1,
      frame: rec.frame ? { x: rec.frame.x || 0, y: rec.frame.y || 0, width: rec.frame.width || 0, height: rec.frame.height || 0 } : null,
      bg,
      cornerRadius: typeof cornerRadius === 'number' ? cornerRadius : 0,
      transform: Array.isArray(rec.transform) ? [...rec.transform] : (Array.isArray(layerRec?.transform) ? [...layerRec.transform] : [1, 0, 0, 1, 0, 0]),
    })
  }
  return snap
}

const UIVIEW_CURVE_NAMES = ['easeInEaseOut', 'easeIn', 'easeOut', 'linear']

export function recordUIViewAnimation(g, opts, animationsBlock, completionBlock) {
  const { duration = 0, delay = 0, damping = 1, velocity = 0, options = 0, spring = false, withoutAnimation = false, transition = false } = opts || {}
  g._uiViewAnimStack ??= []

  if (withoutAnimation) {
    const outer = g._uiViewAnimStack.at(-1)
    const preNoAnim = outer && !outer.disable ? snapshotAnimatedState(g) : null
    g._uiViewAnimStack.push({ disable: true })
    try { invokeBlock(g, animationsBlock) } finally { g._uiViewAnimStack.pop() }
    if (preNoAnim && outer && !outer.disable) {
      const postNoAnim = snapshotAnimatedState(g)
      for (const [ptr, post] of postNoAnim) {
        const pre = preNoAnim.get(ptr)
        const base = outer.snapshot.get(ptr)
        if (!pre || !base) continue
        if (Math.abs(post.alpha - pre.alpha) > 1e-6) base.alpha = post.alpha
        if (Math.abs(post.opacity - pre.opacity) > 1e-6) base.opacity = post.opacity
        if (post.frame && pre.frame && (Math.abs(post.frame.x - pre.frame.x) > 1e-4 ||
            Math.abs(post.frame.y - pre.frame.y) > 1e-4 ||
            Math.abs(post.frame.width - pre.frame.width) > 1e-4 ||
            Math.abs(post.frame.height - pre.frame.height) > 1e-4)) {
          base.frame = { ...post.frame }
        }
        if (post.bg !== pre.bg) base.bg = post.bg
        if (Math.abs(post.cornerRadius - pre.cornerRadius) > 1e-4) base.cornerRadius = post.cornerRadius
        if (post.transform.some((v, i) => Math.abs(v - pre.transform[i]) > 1e-5)) {
          base.transform = [...post.transform]
        }
      }
    }
    return
  }

  if (transition || !(duration > 0) || g._uiViewAnimStack.some(s => s.disable)) {
    invokeBlock(g, animationsBlock)
    if (completionBlock) invokeBlock(g, completionBlock, 1)
    return
  }

  const before = snapshotAnimatedState(g)
  const frameCtx = { disable: false, snapshot: before }
  g._uiViewAnimStack.push(frameCtx)
  try { invokeBlock(g, animationsBlock) } finally { g._uiViewAnimStack.pop() }

  const baseline = frameCtx.snapshot
  const now = typeof g._mediaTimeSec === 'number' && Number.isFinite(g._mediaTimeSec)
    ? g._mediaTimeSec : (performance.now() / 1000)
  const curveName = UIVIEW_CURVE_NAMES[(Number(options) >>> 16) & 3] || UIVIEW_CURVE_NAMES[0]
  animationCore.timing_curve(curveName)
  const tv = animationValues()
  const timingFnPtr = g.object('CAMediaTimingFunction', {
    name: curveName, c1x: tv[0], c1y: tv[1], c2x: tv[2], c2y: tv[3],
  })
  animationCore.uiview_spring_plan(duration, delay, damping)
  const sv = animationValues()
  const d = sv[0]
  const del = sv[1]
  const stiffness = sv[4]
  const springDamping = sv[5]

  const tracker = completionBlock ? {
    block: retainBlock(g, completionBlock),
    pending: 0,
    committed: false,
    fired: false,
    withFinished: true,
    allFinished: true,
  } : null

  let tracksAdded = 0
  const ensureBackingLayer = (viewPtr, viewRec) => {
    if (viewRec.layer && g.objects.has(viewRec.layer)) return viewRec.layer
    const lp = g.object('CALayer', undefined)
    const lr = g.objects.get(lp)
    lr.ownerView = viewPtr
    if (viewRec.frame) {
      lr.frame = { ...viewRec.frame }
      lr.bounds = { x: 0, y: 0, width: viewRec.frame.width || 0, height: viewRec.frame.height || 0 }
    }
    if (viewRec.clipsToBounds !== undefined) lr.masksToBounds = !!viewRec.clipsToBounds
    viewRec.layer = lp
    return lp
  }

  const attachTrack = (layerPtr, keyPath, fromWrapped, toWrapped) => {
    const cls = spring ? 'CASpringAnimation' : 'CABasicAnimation'
    const animState = {
      kind: spring ? 'spring' : 'basic',
      keyPath,
      duration: d,
      explicitDuration: true,
      beginTime: del > 0 ? now + del : 0,
      speed: 1,
      timeOffset: 0,
      repeatCount: 0,
      repeatDuration: 0,
      autoreverses: false,
      fillMode: del > 0 ? 'backwards' : 'removed',
      removedOnCompletion: true,
      timingFunction: spring ? 0 : timingFnPtr,
      delegate: 0,
      fromValue: fromWrapped,
      toValue: toWrapped,
      byValue: 0,
      mass: 1,
      stiffness,
      damping: springDamping,
      initialVelocity: Number(velocity) || 0,
      values: null,
      keyTimes: null,
      calculationMode: 'linear',
      animations: null,
    }
    const animPtr = g.object(cls, animState)
    g._uiAnimSeq = (g._uiAnimSeq || 0) + 1
    const key = 'uiview.' + keyPath + '.' + g._uiAnimSeq
    if (addLayerAnimation(g, layerPtr, animPtr, key)) {
      const layerRec = g.objects.get(layerPtr)
      const entry = layerRec?.animations?.get(key)
      if (entry && tracker) {
        entry.tracker = tracker
        tracker.pending++
      }
      tracksAdded++
    }
  }

  for (const [ptr, old] of baseline) {
    const rec = g.objects.get(ptr)
    if (!rec) continue
    if (old.isLayer && rec.ownerView) continue // handled via ownerView to avoid duplicates

    const layerPtr = old.isLayer ? ptr : (rec.layer || 0)
    const layerRec = layerPtr ? g.objects.get(layerPtr) : null
    const getLayerPtr = () => old.isLayer ? ptr : ensureBackingLayer(ptr, rec)

    // 1. Alpha / Opacity
    if (!old.isLayer) {
      const newAlpha = typeof rec.alpha === 'number' ? rec.alpha : 1
      if (Math.abs(newAlpha - old.alpha) > 1e-6) {
        const lp = getLayerPtr()
        const lr = g.objects.get(lp)
        lr._uiViewAlphaAnim = true
        attachTrack(lp, 'opacity', { kind: 'number', value: old.alpha }, { kind: 'number', value: newAlpha })
      }
    } else {
      const newOpacity = typeof rec.opacity === 'number' ? rec.opacity : 1
      if (Math.abs(newOpacity - old.opacity) > 1e-6) {
        attachTrack(ptr, 'opacity', { kind: 'number', value: old.opacity }, { kind: 'number', value: newOpacity })
      }
    }

    // 2. Frame (position + bounds.size)
    if (old.frame && rec.frame) {
      const nf = { x: rec.frame.x || 0, y: rec.frame.y || 0, width: rec.frame.width || 0, height: rec.frame.height || 0 }
      const of = old.frame
      const oldCx = of.x + of.width / 2, oldCy = of.y + of.height / 2
      const newCx = nf.x + nf.width / 2, newCy = nf.y + nf.height / 2
      const posChanged = Math.abs(newCx - oldCx) > 1e-4 || Math.abs(newCy - oldCy) > 1e-4
      const sizeChanged = Math.abs(nf.width - of.width) > 1e-4 || Math.abs(nf.height - of.height) > 1e-4
      if (posChanged || sizeChanged) {
        const lp = getLayerPtr()
        const lr = g.objects.get(lp)
        lr.frame = { ...nf }
        lr.bounds = { x: 0, y: 0, width: nf.width, height: nf.height }
        if (posChanged) {
          attachTrack(lp, 'position', { kind: 'point', value: { x: oldCx, y: oldCy } }, { kind: 'point', value: { x: newCx, y: newCy } })
        }
        if (sizeChanged) {
          attachTrack(lp, 'bounds.size', { kind: 'size', value: { width: of.width, height: of.height } }, { kind: 'size', value: { width: nf.width, height: nf.height } })
        }
      }
    }

    // 3. Background Color
    const newBg = old.isLayer
      ? resolveRecColor(g, rec, 'backgroundColor')
      : (resolveRecColor(g, rec, 'background') || resolveRecColor(g, layerRec, 'backgroundColor'))
    if (newBg && newBg !== old.bg) {
      const toRGBA = parseColorRGBA(newBg)
      const fromRGBA = parseColorRGBA(old.bg) || (toRGBA ? [toRGBA[0], toRGBA[1], toRGBA[2], 0] : null)
      if (fromRGBA && toRGBA) {
        attachTrack(getLayerPtr(), 'backgroundColor', { kind: 'color', value: fromRGBA }, { kind: 'color', value: toRGBA })
      }
    }

    // 4. Corner Radius
    const curLayer = old.isLayer ? rec : (rec.layer ? g.objects.get(rec.layer) : null)
    const newRadius = curLayer ? (curLayer.cornerRadius ?? curLayer.radius ?? 0) : (rec.radius ?? 0)
    if (Math.abs(newRadius - old.cornerRadius) > 1e-4) {
      attachTrack(getLayerPtr(), 'cornerRadius', { kind: 'number', value: old.cornerRadius }, { kind: 'number', value: newRadius })
    }

    // 5. Transform (scale, rotation, translation)
    const newT = Array.isArray(rec.transform) ? rec.transform : (Array.isArray(curLayer?.transform) ? curLayer.transform : [1, 0, 0, 1, 0, 0])
    const tChanged = newT.some((v, i) => Math.abs(v - (old.transform[i] ?? (i === 0 || i === 3 ? 1 : 0))) > 1e-5)
    if (tChanged) {
      const lp = getLayerPtr()
      const lr = g.objects.get(lp)
      const d0 = decomposeAffine(old.transform)
      const d1 = decomposeAffine(newT)
      lr.transformProps = {
        'transform.scale.x': d1.sx,
        'transform.scale.y': d1.sy,
        'transform.rotation.z': d1.rot,
        'transform.translation.x': d1.tx,
        'transform.translation.y': d1.ty,
      }
      if (Math.abs(d1.sx - d0.sx) > 1e-5) attachTrack(lp, 'transform.scale.x', { kind: 'number', value: d0.sx }, { kind: 'number', value: d1.sx })
      if (Math.abs(d1.sy - d0.sy) > 1e-5) attachTrack(lp, 'transform.scale.y', { kind: 'number', value: d0.sy }, { kind: 'number', value: d1.sy })
      if (Math.abs(d1.rot - d0.rot) > 1e-5) attachTrack(lp, 'transform.rotation.z', { kind: 'number', value: d0.rot }, { kind: 'number', value: d1.rot })
      if (Math.abs(d1.tx - d0.tx) > 1e-4) attachTrack(lp, 'transform.translation.x', { kind: 'number', value: d0.tx }, { kind: 'number', value: d1.tx })
      if (Math.abs(d1.ty - d0.ty) > 1e-4) attachTrack(lp, 'transform.translation.y', { kind: 'number', value: d0.ty }, { kind: 'number', value: d1.ty })
    }
  }

  if (tracker) {
    tracker.committed = true
    if (tracksAdded === 0) {
      tracker.fired = true
      invokeBlock(g, tracker.block, 1)
    }
  }
}

export const animationHostNames = quartz.names
export const isAnimationClass = name => animationHostNames.has(name)
export const animationMessage = quartz.message
export const animationImport = quartz.imported
export const stepDisplayLinks = (g, now) => quartz.run(g, 'step_links', [], [now])
export const stepAnimations = (g, now) => {
  const fast = fastStep(g, now)
  return fast >= 0 ? fast : quartz.run(g, 'step_layers', [], [now])
}
export const addLayerAnimation = (g, layer, anim, key) => quartz.run(g, 'add', [layer ?? 0, anim ?? 0], [key])
export const removeLayerAnimation = (g, layer, key) => quartz.run(g, 'remove', [layer ?? 0], [key])
export const removeAllLayerAnimations = (g, layer) => quartz.run(g, 'remove_all', [layer ?? 0])
export const layerAnimationKeys = (g, layer) => quartz.run(g, 'keys_for_layer', [layer ?? 0], [], true)
