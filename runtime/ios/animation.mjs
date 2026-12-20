// QuartzCore and SpriteKit share the same Objective-C calling convention.
// Each Oil entry holds temporary references until its last synchronous
// callback returns. No VM, guest object or register is retained by Wasm.
import createMotion from '../wasm/motion.mjs'
import createQuartz from '../wasm/quartz.mjs'
import { doubleBits, recordScope } from './oil.mjs'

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
function retainBlock(g, block) {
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
function invokeBlock(g, block, ...args) {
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

function sampleTrack(g, motion, v, entry, cells, pin) {
  const { track, keyframeValues } = entry
  const flags = upload(g, motion, v, entry, cells[0])
  cells[4] = cells[5] = 0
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

// A scalar row carries the channel, guest handles, sampled value and
// optional frame/position inputs. Oil writes the model value in slot 4.
// Stop before reading an owner's frame. An earlier write may change it.
function stageScalars(g, m, v, c, pin, list, start, count) {
  for (let i = 0, at = 16; i < count; i++, at += 12) {
    const layer = g.objects?.get(list[start + i])
    const entries = layer?.animations
    if (entries?.size !== 1) return i
    const entry = entries.values().next().value
    const tag = entry?.track?.[channel]
    if (!tag || entry.completed) return i
    if (tag > 4) {
      const owner = layer.ownerView && g.objects.get(layer.ownerView)
      if (owner && (!layer.frame || owner.animations?.size)) return i
      c[at + 10] = owner ? pin(owner) : 0
    }
    if (upload(g, m, v, entry, c[0]) !== 2) return i
    c[at] = tag
    c[at + 1] = pin(layer)
    c[at + 2] = pin(entry.anim.keyPath)
    c[at + 3] = v[2]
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
    layer.presentationValues ??= Object.create(null)
    layer.presentationValues[key] = value
    if (tag <= 4) {
      layer[key] = model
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
}))

export const animationHostNames = quartz.names
export const isAnimationClass = name => animationHostNames.has(name)
export const animationMessage = quartz.message
export const animationImport = quartz.imported
export const stepDisplayLinks = (g, now) => quartz.run(g, 'step_links', [], [now])
export const stepAnimations = (g, now) => quartz.run(g, 'step_layers', [], [now])
export const addLayerAnimation = (g, layer, anim, key) => quartz.run(g, 'add', [layer ?? 0, anim ?? 0], [key])
export const removeLayerAnimation = (g, layer, key) => quartz.run(g, 'remove', [layer ?? 0], [key])
export const removeAllLayerAnimations = (g, layer) => quartz.run(g, 'remove_all', [layer ?? 0])
export const layerAnimationKeys = (g, layer) => quartz.run(g, 'keys_for_layer', [layer ?? 0], [], true)
