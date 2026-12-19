// CoreAnimation (QuartzCore) & CADisplayLink runtime for iOS guest execution.
// Self-contained module designed for clean hook-in from uikit.mjs / foundation.mjs.

const f32 = new Float32Array(1)
const u32 = new Uint32Array(f32.buffer)
const f64 = new Float64Array(1)
const u64 = new BigUint64Array(f64.buffer)

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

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

function signedInt(v) {
  const b = typeof v === 'bigint' ? v : BigInt(v)
  return Number(BigInt.asIntN(64, b))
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

function readArray(g, ptr) {
  if (!ptr) return []
  if (Array.isArray(ptr)) return ptr
  const val = g.objects?.get(ptr)?.value
  return Array.isArray(val) ? val : []
}

function safeCString(g, ptr) {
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

function invokeTargetSelector(g, target, selectorOrPtr, ...args) {
  if (!target || !selectorOrPtr) return false
  const selName = safeCString(g, selectorOrPtr)
  if (!selName) return false
  const method = lookupGuestMethod(g, target, selName)
  if (method?.imp && typeof g.call === 'function') {
    const regs = { 0: target, 1: method.sel || (typeof selectorOrPtr === 'number' ? selectorOrPtr : 0), 21: 0 }
    for (let i = 0; i < args.length; i++) regs[i + 2] = args[i]
    g.call(method.imp, regs)
    return true
  }
  if (typeof g.invokeSelector === 'function') {
    return Boolean(g.invokeSelector(target, selName, ...args))
  }
  return false
}

export const animationHostNames = new Set([
  'CADisplayLink',
  'CAAnimation',
  'CAPropertyAnimation',
  'CABasicAnimation',
  'CASpringAnimation',
  'CAKeyframeAnimation',
  'CAAnimationGroup',
  'CATransition',
  'CAMediaTimingFunction',
  'CATransaction',
])

const LAYER_CLASS_NAMES = new Set([
  'CALayer',
  'CAGradientLayer',
  'CAShapeLayer',
  'CATextLayer',
])

export function isAnimationClass(name) {
  return animationHostNames.has(name)
}

function resolveClassName(g, obj) {
  const rec = g.objects?.get(obj)
  if (rec?.base && animationHostNames.has(rec.base)) return rec.base
  if (rec?.name && animationHostNames.has(rec.name)) return rec.name
  const direct = typeof g.objName === 'function' ? g.objName(obj) : ''
  if (animationHostNames.has(direct)) return direct
  const classes = g.uiKit?.classes || g.hostedClasses
  let cls = rec?.cls || (classes?.has(obj) ? obj : 0)
  for (let i = 0; i < 64 && cls && classes?.has(cls); i++) {
    const info = classes.get(cls)
    if (animationHostNames.has(info.name)) return info.name
    cls = info.parent
  }
  if (cls && typeof g.objName === 'function') {
    const pn = g.objName(cls)
    if (animationHostNames.has(pn)) return pn
  }
  return rec?.base || rec?.name || direct
}

// --- Monotonic Media Time ---
function currentMediaTime(g) {
  if (typeof g._mediaTimeSec === 'number' && Number.isFinite(g._mediaTimeSec)) {
    return g._mediaTimeSec
  }
  return performance.now() / 1000
}

// --- C Function Imports ---
export function animationImport(g, name) {
  switch (name) {
    case '_CACurrentMediaTime': {
      g.double(0, currentMediaTime(g))
      return true
    }
    case '_CAFrameRateRangeMake': {
      const min = readFloat(g, 0)
      const max = readFloat(g, 1)
      const pref = readFloat(g, 2)
      writeFloat(g, 0, min)
      writeFloat(g, 1, max)
      writeFloat(g, 2, pref)
      return true
    }
    case '_CAFrameRateRangeIsEqualToRange': {
      const a0 = readFloat(g, 0), a1 = readFloat(g, 1), a2 = readFloat(g, 2)
      const b0 = readFloat(g, 3), b1 = readFloat(g, 4), b2 = readFloat(g, 5)
      g.ret(a0 === b0 && a1 === b1 && a2 === b2 ? 1 : 0)
      return true
    }
    default:
      return false
  }
}

// --- CAMediaTimingFunction ---
const NAMED_TIMING_CURVES = {
  linear: [0, 0, 1, 1],
  kCAMediaTimingFunctionLinear: [0, 0, 1, 1],
  easeIn: [0.42, 0, 1, 1],
  kCAMediaTimingFunctionEaseIn: [0.42, 0, 1, 1],
  easeOut: [0, 0, 0.58, 1],
  kCAMediaTimingFunctionEaseOut: [0, 0, 0.58, 1],
  easeInEaseOut: [0.42, 0, 0.58, 1],
  kCAMediaTimingFunctionEaseInEaseOut: [0.42, 0, 0.58, 1],
  default: [0.25, 0.1, 0.25, 1],
  kCAMediaTimingFunctionDefault: [0.25, 0.1, 0.25, 1],
}

function cubicBezier(p1, p2, u) {
  const mu = 1 - u
  return 3 * mu * mu * u * p1 + 3 * mu * u * u * p2 + u * u * u
}

function cubicBezierDeriv(p1, p2, u) {
  const mu = 1 - u
  return 3 * mu * mu * p1 + 6 * mu * u * (p2 - p1) + 3 * u * u * (1 - p2)
}

function evalTimingFunction(fn, t) {
  const x = clamp(t, 0, 1)
  if (!fn || (fn.c1x === 0 && fn.c1y === 0 && fn.c2x === 1 && fn.c2y === 1)) return x
  if (x <= 0) return 0
  if (x >= 1) return 1
  const { c1x, c1y, c2x, c2y } = fn
  // Solve x(u) = x via Newton-Raphson with bisection fallback
  let u = x
  for (let i = 0; i < 8; i++) {
    const err = cubicBezier(c1x, c2x, u) - x
    if (Math.abs(err) < 1e-6) break
    const d = cubicBezierDeriv(c1x, c2x, u)
    if (Math.abs(d) < 1e-6) break
    u = clamp(u - err / d, 0, 1)
  }
  if (Math.abs(cubicBezier(c1x, c2x, u) - x) >= 1e-5) {
    let lo = 0, hi = 1
    u = x
    for (let i = 0; i < 16; i++) {
      const val = cubicBezier(c1x, c2x, u)
      if (val < x) lo = u
      else hi = u
      u = (lo + hi) * 0.5
    }
  }
  return cubicBezier(c1y, c2y, u)
}

// --- Spring Physics (CASpringAnimation) ---
function computeSpringSettlingDuration(mass, stiffness, damping, initialVelocity = 0) {
  const m = Math.max(1e-4, Number(mass) || 1)
  const k = Math.max(1e-4, Number(stiffness) || 100)
  const c = Math.max(0, Number(damping) || 10)
  const omega0 = Math.sqrt(k / m)
  const zeta = c / (2 * Math.sqrt(k * m))
  const eps = 0.001
  if (zeta <= 0) return 10.0
  let t
  if (zeta < 1) {
    const decay = zeta * omega0
    const vBoost = Math.abs(initialVelocity) > 0 ? Math.log1p(Math.abs(initialVelocity) / omega0) / decay : 0
    t = (-Math.log(eps) / decay) + vBoost
  } else if (Math.abs(zeta - 1) < 1e-5) {
    // Critically damped: (1 + (omega0 - v0)*t) * exp(-omega0*t) ~ eps
    t = -Math.log(eps) / omega0 * 1.45
  } else {
    const r1 = omega0 * (zeta - Math.sqrt(zeta * zeta - 1))
    t = -Math.log(eps) / Math.max(1e-4, r1)
  }
  return clamp(Number.isFinite(t) ? t : 1.0, 0.05, 10.0)
}

// Evaluates normalized displacement from 0 -> 1 at elapsed time `t` seconds.
function evalSpringNormalized(t, mass, stiffness, damping, initialVelocity = 0) {
  if (t <= 0) return 0
  const m = Math.max(1e-4, Number(mass) || 1)
  const k = Math.max(1e-4, Number(stiffness) || 100)
  const c = Math.max(0, Number(damping) || 10)
  const omega0 = Math.sqrt(k / m)
  const zeta = c / (2 * Math.sqrt(k * m))
  // Initial displacement from target y(0) = -1, velocity y'(0) = initialVelocity
  const y0 = -1
  const v0 = Number(initialVelocity) || 0
  let y
  if (zeta < 1 - 1e-6) {
    const wd = omega0 * Math.sqrt(1 - zeta * zeta)
    const env = Math.exp(-zeta * omega0 * t)
    const A = y0
    const B = (v0 + zeta * omega0 * y0) / wd
    y = env * (A * Math.cos(wd * t) + B * Math.sin(wd * t))
  } else if (Math.abs(zeta - 1) <= 1e-6) {
    const env = Math.exp(-omega0 * t)
    const A = y0
    const B = v0 + omega0 * y0
    y = env * (A + B * t)
  } else {
    const sq = Math.sqrt(zeta * zeta - 1)
    const r1 = -omega0 * (zeta - sq)
    const r2 = -omega0 * (zeta + sq)
    const A = (v0 - r2 * y0) / (r1 - r2)
    const B = y0 - A
    y = A * Math.exp(r1 * t) + B * Math.exp(r2 * t)
  }
  return 1 + y
}

// --- CADisplayLink Management ---
function effectiveDisplayLinkFps(link) {
  if (link.preferredFrameRateRange && link.preferredFrameRateRange.preferred > 0) {
    return clamp(link.preferredFrameRateRange.preferred, 1, 240)
  }
  if (link.preferredFramesPerSecond > 0) {
    if (link.preferredFramesPerSecond >= 120) return 120
    return clamp(link.preferredFramesPerSecond, 1, 240)
  }
  if (link.frameInterval > 1) {
    return clamp(60 / link.frameInterval, 1, 60)
  }
  return 60
}

function removeDisplayLinkWaiter(g, link) {
  if (!link.waiter) return
  if (Array.isArray(g.waiters)) {
    const idx = g.waiters.indexOf(link.waiter)
    if (idx >= 0) g.waiters.splice(idx, 1)
  }
  link.waiter = null
}

function syncDisplayLinkWaiter(g, link, baseSec) {
  if (link.invalidated || link.paused || !link.scheduled) {
    removeDisplayLinkWaiter(g, link)
    return
  }
  const fps = effectiveDisplayLinkFps(link)
  const dt = 1 / fps
  link.duration = dt
  const refSec = baseSec !== undefined ? baseSec : (link.lastFireSec ?? currentMediaTime(g))
  const nextSec = link.lastFireSec === null ? refSec : refSec + dt
  link.targetTimestamp = nextSec
  g.waiters ??= []
  if (!link.waiter) {
    link.waiter = {
      reason: 'dispatch',
      kind: 'displaylink',
      displayLink: link.obj,
      fps,
      intervalMs: dt * 1000,
      until: nextSec * 1000,
      roots: [link.obj, ...(link.target ? [link.target] : [])],
    }
    g.waiters.push(link.waiter)
  } else {
    link.waiter.fps = fps
    link.waiter.intervalMs = dt * 1000
    link.waiter.until = nextSec * 1000
    link.waiter.roots = [link.obj, ...(link.target ? [link.target] : [])]
    if (!g.waiters.includes(link.waiter)) g.waiters.push(link.waiter)
  }
}

function invalidateDisplayLink(g, link) {
  if (!link) return
  link.invalidated = true
  link.scheduled = false
  link.runLoops.clear()
  removeDisplayLinkWaiter(g, link)
  link.target = 0
  g._displayLinks?.delete(link)
}

export function stepDisplayLinks(g, nowSec) {
  const t = (typeof nowSec === 'number' && Number.isFinite(nowSec)) ? nowSec : currentMediaTime(g)
  g._mediaTimeSec = t
  if (!g._displayLinks?.size) return 0
  const snapshot = [...g._displayLinks]
  let fired = 0
  for (const link of snapshot) {
    if (link.invalidated || link.paused || !link.scheduled) {
      removeDisplayLinkWaiter(g, link)
      continue
    }
    const fps = effectiveDisplayLinkFps(link)
    const dt = 1 / fps
    link.duration = dt
    const shouldFire = link.lastFireSec === null || (t - link.lastFireSec) >= (dt - 1e-6)
    if (!shouldFire) {
      syncDisplayLinkWaiter(g, link, link.lastFireSec)
      continue
    }
    link.timestamp = t
    link.targetTimestamp = t + dt
    link.lastFireSec = t
    fired++
    const target = link.target
    const sel = link.selectorName || link.selector
    if (target && sel) {
      invokeTargetSelector(g, target, sel, link.obj)
    }
    // Re-check state in case callback paused or invalidated the link
    if (!link.invalidated && !link.paused && link.scheduled) {
      syncDisplayLinkWaiter(g, link, t)
    } else {
      removeDisplayLinkWaiter(g, link)
    }
  }
  return fired
}

// --- CATransaction Management ---
function ensureTransactionStack(g) {
  g._caTransactions ??= []
  return g._caTransactions
}

function currentTransaction(g) {
  const stack = ensureTransactionStack(g)
  if (stack.length > 0) return stack[stack.length - 1]
  g._caImplicitTransaction ??= {
    animationDuration: 0.25,
    disableActions: false,
    completionBlock: 0,
    timingFunction: 0,
    tracker: null,
  }
  return g._caImplicitTransaction
}

function createCompletionTracker(block) {
  return {
    block,
    pending: 0,
    committed: false,
    fired: false,
  }
}

function finishTransactionTrackerItem(g, tracker) {
  if (!tracker || tracker.fired) return
  tracker.pending = Math.max(0, tracker.pending - 1)
  if (tracker.committed && tracker.pending === 0 && tracker.block) {
    tracker.fired = true
    const block = tracker.block
    tracker.block = 0
    invokeBlock(g, block)
  }
}

// --- Value Unwrapping & Interpolation Helpers ---
function parseCssColor(str) {
  if (typeof str !== 'string') return null
  const s = str.trim()
  if (s.startsWith('#')) {
    const hex = s.slice(1)
    if (hex.length === 6) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
        1,
      ]
    }
    if (hex.length === 8) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
        parseInt(hex.slice(6, 8), 16) / 255,
      ]
    }
  }
  const m = /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(s)
  if (m) {
    return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] !== undefined ? Number(m[4]) : 1]
  }
  return null
}

function formatCssColor(rgba) {
  const r = Math.round(clamp(rgba[0], 0, 255))
  const g = Math.round(clamp(rgba[1], 0, 255))
  const b = Math.round(clamp(rgba[2], 0, 255))
  const a = clamp(rgba[3], 0, 1)
  return `rgba(${r},${g},${b},${Number(a.toFixed(4))})`
}

function unwrapAnimValue(g, ref) {
  if (ref === null || ref === undefined || ref === 0) return null
  if (typeof ref === 'number') {
    const rec = g.objects?.get(ref)
    if (!rec) return null
    const v = rec.value
    if (typeof v === 'number') return { kind: 'number', value: v }
    if (typeof v === 'string') {
      const c = parseCssColor(v)
      if (c) return { kind: 'color', value: c }
      const n = Number(v)
      if (Number.isFinite(n)) return { kind: 'number', value: n }
      return null
    }
    if (v && typeof v === 'object') {
      if ('x' in v && 'y' in v && 'width' in v && 'height' in v) {
        return { kind: 'rect', value: { x: v.x, y: v.y, width: v.width, height: v.height } }
      }
      if ('x' in v && 'y' in v) {
        return { kind: 'point', value: { x: v.x, y: v.y } }
      }
      if ('width' in v && 'height' in v) {
        return { kind: 'size', value: { width: v.width, height: v.height } }
      }
    }
    return null
  }
  if (typeof ref === 'object') {
    if ('kind' in ref && 'value' in ref) return ref
    if ('x' in ref && 'y' in ref && 'width' in ref && 'height' in ref) return { kind: 'rect', value: { ...ref } }
    if ('x' in ref && 'y' in ref) return { kind: 'point', value: { ...ref } }
    if ('width' in ref && 'height' in ref) return { kind: 'size', value: { ...ref } }
  }
  return null
}

function addAnimValues(a, b) {
  if (!a || !b || a.kind !== b.kind) return b || a
  if (a.kind === 'number') return { kind: 'number', value: a.value + b.value }
  if (a.kind === 'point') return { kind: 'point', value: { x: a.value.x + b.value.x, y: a.value.y + b.value.y } }
  if (a.kind === 'size') return { kind: 'size', value: { width: a.value.width + b.value.width, height: a.value.height + b.value.height } }
  if (a.kind === 'rect') {
    return {
      kind: 'rect',
      value: {
        x: a.value.x + b.value.x,
        y: a.value.y + b.value.y,
        width: a.value.width + b.value.width,
        height: a.value.height + b.value.height,
      },
    }
  }
  if (a.kind === 'color') {
    return { kind: 'color', value: a.value.map((c, i) => c + b.value[i]) }
  }
  return b
}

function lerpAnimValues(a, b, t) {
  if (!a && !b) return null
  if (!a) return b
  if (!b) return a
  if (a.kind !== b.kind) return t < 0.5 ? a : b
  if (a.kind === 'number') {
    return { kind: 'number', value: a.value + (b.value - a.value) * t }
  }
  if (a.kind === 'point') {
    return {
      kind: 'point',
      value: {
        x: a.value.x + (b.value.x - a.value.x) * t,
        y: a.value.y + (b.value.y - a.value.y) * t,
      },
    }
  }
  if (a.kind === 'size') {
    return {
      kind: 'size',
      value: {
        width: a.value.width + (b.value.width - a.value.width) * t,
        height: a.value.height + (b.value.height - a.value.height) * t,
      },
    }
  }
  if (a.kind === 'rect') {
    return {
      kind: 'rect',
      value: {
        x: a.value.x + (b.value.x - a.value.x) * t,
        y: a.value.y + (b.value.y - a.value.y) * t,
        width: a.value.width + (b.value.width - a.value.width) * t,
        height: a.value.height + (b.value.height - a.value.height) * t,
      },
    }
  }
  if (a.kind === 'color') {
    return {
      kind: 'color',
      value: [
        a.value[0] + (b.value[0] - a.value[0]) * t,
        a.value[1] + (b.value[1] - a.value[1]) * t,
        a.value[2] + (b.value[2] - a.value[2]) * t,
        a.value[3] + (b.value[3] - a.value[3]) * t,
      ],
    }
  }
  return b
}

function readLayerKeyPath(g, layer, keyPath) {
  if (!layer || !keyPath) return null
  switch (keyPath) {
    case 'opacity': return { kind: 'number', value: layer.opacity ?? 1 }
    case 'cornerRadius': return { kind: 'number', value: layer.cornerRadius ?? layer.radius ?? 0 }
    case 'borderWidth': return { kind: 'number', value: layer.borderWidth ?? 0 }
    case 'shadowOpacity': return { kind: 'number', value: layer.shadowOpacity ?? 0 }
    case 'shadowRadius': return { kind: 'number', value: layer.shadowRadius ?? 3 }
    case 'zPosition': return { kind: 'number', value: layer.zPosition ?? 0 }
    case 'position': {
      const f = layer.frame || g.objects?.get(layer.ownerView)?.frame || { x: 0, y: 0, width: 0, height: 0 }
      const p = layer.position || { x: (f.x || 0) + (f.width || 0) / 2, y: (f.y || 0) + (f.height || 0) / 2 }
      return { kind: 'point', value: { x: p.x || 0, y: p.y || 0 } }
    }
    case 'position.x': {
      const f = layer.frame || g.objects?.get(layer.ownerView)?.frame || { x: 0, y: 0, width: 0, height: 0 }
      const x = layer.position?.x ?? ((f.x || 0) + (f.width || 0) / 2)
      return { kind: 'number', value: x }
    }
    case 'position.y': {
      const f = layer.frame || g.objects?.get(layer.ownerView)?.frame || { x: 0, y: 0, width: 0, height: 0 }
      const y = layer.position?.y ?? ((f.y || 0) + (f.height || 0) / 2)
      return { kind: 'number', value: y }
    }
    case 'bounds': {
      const f = layer.bounds || layer.frame || g.objects?.get(layer.ownerView)?.frame || { x: 0, y: 0, width: 0, height: 0 }
      return { kind: 'rect', value: { x: f.x || 0, y: f.y || 0, width: f.width || 0, height: f.height || 0 } }
    }
    case 'bounds.size': {
      const f = layer.bounds || layer.frame || g.objects?.get(layer.ownerView)?.frame || { width: 0, height: 0 }
      return { kind: 'size', value: { width: f.width || 0, height: f.height || 0 } }
    }
    case 'bounds.size.width': {
      const f = layer.bounds || layer.frame || g.objects?.get(layer.ownerView)?.frame || { width: 0 }
      return { kind: 'number', value: f.width || 0 }
    }
    case 'bounds.size.height': {
      const f = layer.bounds || layer.frame || g.objects?.get(layer.ownerView)?.frame || { height: 0 }
      return { kind: 'number', value: f.height || 0 }
    }
    case 'backgroundColor':
    case 'borderColor':
    case 'shadowColor': {
      const ref = layer[keyPath]
      const css = typeof ref === 'number' ? g.objects?.get(ref)?.value : ref
      const rgba = parseCssColor(css)
      return rgba ? { kind: 'color', value: rgba } : null
    }
    case 'transform.scale':
    case 'transform.scale.x':
    case 'transform.scale.y':
      return { kind: 'number', value: layer.transformProps?.[keyPath] ?? 1 }
    case 'transform.rotation':
    case 'transform.rotation.z':
    case 'transform.translation.x':
    case 'transform.translation.y':
      return { kind: 'number', value: layer.transformProps?.[keyPath] ?? 0 }
    default: {
      const cur = layer[keyPath]
      if (typeof cur === 'number') return { kind: 'number', value: cur }
      return { kind: 'number', value: 0 }
    }
  }
}

function writeLayerKeyPath(g, layer, keyPath, wrapped) {
  if (!layer || !keyPath || !wrapped) return
  layer.presentationValues ??= Object.create(null)
  layer.presentationValues[keyPath] = wrapped.kind === 'color' ? formatCssColor(wrapped.value) : wrapped.value
  const owner = layer.ownerView ? g.objects?.get(layer.ownerView) : null
  switch (keyPath) {
    case 'opacity': {
      const v = clamp(wrapped.value, 0, 1)
      layer.opacity = v
      break
    }
    case 'cornerRadius': {
      const v = Math.max(0, wrapped.value)
      layer.cornerRadius = v
      layer.radius = v
      break
    }
    case 'borderWidth':
      layer.borderWidth = Math.max(0, wrapped.value)
      break
    case 'shadowOpacity':
      layer.shadowOpacity = clamp(wrapped.value, 0, 1)
      break
    case 'shadowRadius':
      layer.shadowRadius = Math.max(0, wrapped.value)
      break
    case 'zPosition':
      layer.zPosition = wrapped.value
      break
    case 'position': {
      const { x, y } = wrapped.value
      layer.position = { x, y }
      const f = layer.frame || owner?.frame || { x: 0, y: 0, width: 0, height: 0 }
      const nextFrame = { x: x - (f.width || 0) / 2, y: y - (f.height || 0) / 2, width: f.width || 0, height: f.height || 0 }
      layer.frame = nextFrame
      if (owner) owner.frame = { ...nextFrame }
      break
    }
    case 'position.x': {
      const f = layer.frame || owner?.frame || { x: 0, y: 0, width: 0, height: 0 }
      const curY = layer.position?.y ?? ((f.y || 0) + (f.height || 0) / 2)
      layer.position = { x: wrapped.value, y: curY }
      const nextFrame = { ...f, x: wrapped.value - (f.width || 0) / 2 }
      layer.frame = nextFrame
      if (owner) owner.frame = { ...nextFrame }
      break
    }
    case 'position.y': {
      const f = layer.frame || owner?.frame || { x: 0, y: 0, width: 0, height: 0 }
      const curX = layer.position?.x ?? ((f.x || 0) + (f.width || 0) / 2)
      layer.position = { x: curX, y: wrapped.value }
      const nextFrame = { ...f, y: wrapped.value - (f.height || 0) / 2 }
      layer.frame = nextFrame
      if (owner) owner.frame = { ...nextFrame }
      break
    }
    case 'bounds': {
      layer.bounds = { ...wrapped.value }
      const f = layer.frame || owner?.frame || { x: 0, y: 0, width: 0, height: 0 }
      layer.frame = { ...f, width: wrapped.value.width, height: wrapped.value.height }
      if (owner) owner.frame = { ...layer.frame }
      break
    }
    case 'bounds.size': {
      const b = layer.bounds || { x: 0, y: 0, width: 0, height: 0 }
      layer.bounds = { ...b, width: wrapped.value.width, height: wrapped.value.height }
      const f = layer.frame || owner?.frame || { x: 0, y: 0, width: 0, height: 0 }
      layer.frame = { ...f, width: wrapped.value.width, height: wrapped.value.height }
      if (owner) owner.frame = { ...layer.frame }
      break
    }
    case 'bounds.size.width': {
      const b = layer.bounds || { x: 0, y: 0, width: 0, height: 0 }
      layer.bounds = { ...b, width: wrapped.value }
      const f = layer.frame || owner?.frame || { x: 0, y: 0, width: 0, height: 0 }
      layer.frame = { ...f, width: wrapped.value }
      if (owner) owner.frame = { ...layer.frame }
      break
    }
    case 'bounds.size.height': {
      const b = layer.bounds || { x: 0, y: 0, width: 0, height: 0 }
      layer.bounds = { ...b, height: wrapped.value }
      const f = layer.frame || owner?.frame || { x: 0, y: 0, width: 0, height: 0 }
      layer.frame = { ...f, height: wrapped.value }
      if (owner) owner.frame = { ...layer.frame }
      break
    }
    case 'backgroundColor':
    case 'borderColor':
    case 'shadowColor': {
      const css = formatCssColor(wrapped.value)
      const colorRef = g.object('CGColor', css)
      layer[keyPath] = colorRef
      if (keyPath === 'backgroundColor' && owner) {
        owner.backgroundRef = colorRef
        owner.background = g.objects.get(colorRef)
      }
      break
    }
    case 'transform.scale':
    case 'transform.scale.x':
    case 'transform.scale.y':
    case 'transform.rotation':
    case 'transform.rotation.z':
    case 'transform.translation.x':
    case 'transform.translation.y': {
      layer.transformProps ??= Object.create(null)
      layer.transformProps[keyPath] = wrapped.value
      if (keyPath === 'transform.scale') {
        layer.transformProps['transform.scale.x'] = wrapped.value
        layer.transformProps['transform.scale.y'] = wrapped.value
      }
      break
    }
    default: {
      layer[keyPath] = wrapped.value
      break
    }
  }
}

// --- CAAnimation Creation & Cloning ---
function defaultAnimState(kind, keyPath = '') {
  return {
    kind,
    keyPath,
    duration: 0.25,
    explicitDuration: false,
    beginTime: 0,
    speed: 1,
    timeOffset: 0,
    repeatCount: 0,
    repeatDuration: 0,
    autoreverses: false,
    fillMode: 'removed',
    removedOnCompletion: true,
    timingFunction: 0,
    delegate: 0,
    fromValue: 0,
    toValue: 0,
    byValue: 0,
    mass: 1.0,
    stiffness: 100.0,
    damping: 10.0,
    initialVelocity: 0.0,
    values: null,
    keyTimes: null,
    calculationMode: 'linear',
    animations: null,
  }
}

function animKindForClass(clsName) {
  switch (clsName) {
    case 'CABasicAnimation': return 'basic'
    case 'CASpringAnimation': return 'spring'
    case 'CAKeyframeAnimation': return 'keyframe'
    case 'CAAnimationGroup': return 'group'
    case 'CATransition': return 'transition'
    default: return 'base'
  }
}

function cloneAnimState(src) {
  return {
    ...src,
    values: src.values ? [...src.values] : null,
    keyTimes: src.keyTimes ? [...src.keyTimes] : null,
    animations: src.animations ? [...src.animations] : null,
  }
}

function buildActiveEntry(g, layer, animPtr, animState, key, nowSec, inheritedDuration, parentStartTime) {
  const anim = cloneAnimState(animState)
  let duration = anim.explicitDuration ? anim.duration : inheritedDuration
  if (anim.kind === 'spring' && !anim.explicitDuration) {
    duration = computeSpringSettlingDuration(anim.mass, anim.stiffness, anim.damping, anim.initialVelocity)
  }
  if (!Number.isFinite(duration) || duration < 0) duration = 0.25
  const startTime = parentStartTime !== undefined
    ? parentStartTime + (anim.beginTime || 0)
    : (anim.beginTime > 0 ? anim.beginTime : nowSec)

  const entry = {
    key,
    animPtr,
    anim,
    duration,
    startTime,
    completed: false,
    tracker: null,
    fromResolved: null,
    toResolved: null,
    keyframeValues: null,
    keyframeTimes: null,
    children: null,
  }

  if (anim.kind === 'group') {
    const childRefs = Array.isArray(anim.animations) ? anim.animations : readArray(g, anim.animations)
    entry.children = []
    for (const childPtr of childRefs) {
      const childState = g.objects?.get(childPtr)?.value
      if (!childState) continue
      entry.children.push(buildActiveEntry(g, layer, childPtr, childState, key, nowSec, duration, startTime))
    }
  } else if (anim.kind === 'keyframe') {
    const rawVals = Array.isArray(anim.values) ? anim.values : readArray(g, anim.values)
    entry.keyframeValues = rawVals.map(r => unwrapAnimValue(g, r)).filter(Boolean)
    const rawTimes = Array.isArray(anim.keyTimes) ? anim.keyTimes : readArray(g, anim.keyTimes)
    if (rawTimes.length === entry.keyframeValues.length && rawTimes.length >= 2) {
      entry.keyframeTimes = rawTimes.map(r => {
        const w = unwrapAnimValue(g, r)
        return w?.kind === 'number' ? clamp(w.value, 0, 1) : 0
      })
    } else if (entry.keyframeValues.length >= 2) {
      const n = entry.keyframeValues.length - 1
      entry.keyframeTimes = entry.keyframeValues.map((_, i) => i / n)
    } else {
      entry.keyframeTimes = [0, 1]
    }
  } else if (anim.kind === 'basic' || anim.kind === 'spring') {
    const current = readLayerKeyPath(g, layer, anim.keyPath)
    const fromW = unwrapAnimValue(g, anim.fromValue)
    const toW = unwrapAnimValue(g, anim.toValue)
    const byW = unwrapAnimValue(g, anim.byValue)
    if (fromW && toW) {
      entry.fromResolved = fromW
      entry.toResolved = toW
    } else if (fromW && byW) {
      entry.fromResolved = fromW
      entry.toResolved = addAnimValues(fromW, byW)
    } else if (byW && toW) {
      entry.fromResolved = current || toW
      entry.toResolved = toW
    } else if (fromW) {
      entry.fromResolved = fromW
      entry.toResolved = current || fromW
    } else if (toW) {
      entry.fromResolved = current || toW
      entry.toResolved = toW
    } else if (byW) {
      entry.fromResolved = current || { kind: 'number', value: 0 }
      entry.toResolved = addAnimValues(entry.fromResolved, byW)
    }
  }

  return entry
}

// --- Layer Animation Attachment Helpers ---
export function addLayerAnimation(g, layerPtr, animPtr, key) {
  const layer = g.objects?.get(layerPtr)
  const animRec = g.objects?.get(animPtr)
  if (!layer || !animRec?.value) return false
  const tx = currentTransaction(g)
  const resolvedKey = (key === 0 || key === null || key === undefined || key === '')
    ? '__ca_anim_' + ((g._caAnonSeq = (g._caAnonSeq || 0) + 1))
    : (typeof key === 'string' ? key : readString(g, key))

  layer.animations ??= new Map()
  if (layer.animations.has(resolvedKey)) {
    removeLayerAnimation(g, layerPtr, resolvedKey)
  }

  const nowSec = currentMediaTime(g)
  const inheritedDuration = tx.disableActions ? 0 : (tx.animationDuration ?? 0.25)
  const entry = buildActiveEntry(g, layer, animPtr, animRec.value, resolvedKey, nowSec, inheritedDuration)

  if (tx.tracker && !tx.disableActions) {
    tx.tracker.pending++
    entry.tracker = tx.tracker
  }

  layer.animations.set(resolvedKey, entry)
  g._animatedLayers ??= new Set()
  g._animatedLayers.add(layerPtr)
  g.dirty = true

  if (entry.anim.delegate) {
    invokeTargetSelector(g, entry.anim.delegate, 'animationDidStart:', animPtr)
  }
  return true
}

export function removeLayerAnimation(g, layerPtr, key) {
  const layer = g.objects?.get(layerPtr)
  if (!layer?.animations?.size) return false
  const resolvedKey = typeof key === 'string' ? key : readString(g, key)
  const entry = layer.animations.get(resolvedKey)
  if (!entry) return false
  layer.animations.delete(resolvedKey)
  if (layer.animations.size === 0) g._animatedLayers?.delete(layerPtr)
  if (!entry.completed) {
    entry.completed = true
    if (entry.anim.delegate) {
      invokeTargetSelector(g, entry.anim.delegate, 'animationDidStop:finished:', entry.animPtr, 0)
    }
    if (entry.tracker) finishTransactionTrackerItem(g, entry.tracker)
  }
  g.dirty = true
  return true
}

export function removeAllLayerAnimations(g, layerPtr) {
  const layer = g.objects?.get(layerPtr)
  if (!layer?.animations?.size) return false
  const entries = [...layer.animations.values()]
  layer.animations.clear()
  g._animatedLayers?.delete(layerPtr)
  for (const entry of entries) {
    if (!entry.completed) {
      entry.completed = true
      if (entry.anim.delegate) {
        invokeTargetSelector(g, entry.anim.delegate, 'animationDidStop:finished:', entry.animPtr, 0)
      }
      if (entry.tracker) finishTransactionTrackerItem(g, entry.tracker)
    }
  }
  g.dirty = true
  return true
}

export function layerAnimationKeys(g, layerPtr) {
  const layer = g.objects?.get(layerPtr)
  if (!layer?.animations?.size) return []
  return [...layer.animations.keys()]
}

function evaluateEntryAt(g, layer, entry, nowSec) {
  const anim = entry.anim
  if (anim.kind === 'group') {
    const dur = Math.max(0, entry.duration)
    const elapsed = (nowSec - entry.startTime) * (anim.speed ?? 1) + (anim.timeOffset || 0)
    if (elapsed < 0) return false
    for (const child of (entry.children || [])) {
      evaluateEntryAt(g, layer, child, nowSec)
    }
    const repeats = anim.repeatCount > 0 ? anim.repeatCount : 1
    const cycleSpan = anim.autoreverses ? dur * 2 : dur
    const total = anim.repeatDuration > 0
      ? anim.repeatDuration
      : (Number.isFinite(repeats) && repeats < 1e20 ? cycleSpan * repeats : Infinity)
    return elapsed >= total - 1e-9
  }

  const dur = Math.max(0, entry.duration)
  const speed = anim.speed ?? 1
  const elapsed = (nowSec - entry.startTime) * speed + (anim.timeOffset || 0)
  const fillMode = anim.fillMode || 'removed'
  const fillBackwards = fillMode === 'backwards' || fillMode === 'both' || fillMode === 'kCAFillModeBackwards' || fillMode === 'kCAFillModeBoth'

  if (elapsed < 0) {
    if (fillBackwards) applyAnimationProgress(g, layer, entry, 0, 0)
    return false
  }

  const repeats = anim.repeatCount > 0 ? anim.repeatCount : 1
  const infinite = !Number.isFinite(repeats) || repeats >= 1e20
  const cycleSpan = anim.autoreverses ? dur * 2 : dur
  const total = anim.repeatDuration > 0
    ? anim.repeatDuration
    : (infinite ? Infinity : cycleSpan * repeats)

  const finished = dur === 0 || elapsed >= total - 1e-9
  let localT
  let localElapsed
  if (dur <= 0) {
    localT = 1
    localElapsed = 0
  } else if (finished) {
    localT = anim.autoreverses ? 0 : 1
    localElapsed = dur
  } else {
    const cyclePos = cycleSpan > 0 ? (elapsed % cycleSpan) : 0
    if (anim.autoreverses && cyclePos > dur) {
      localElapsed = dur - (cyclePos - dur)
    } else {
      localElapsed = cyclePos
    }
    localT = clamp(localElapsed / dur, 0, 1)
  }

  applyAnimationProgress(g, layer, entry, localT, localElapsed)
  return finished
}

function applyAnimationProgress(g, layer, entry, localT, localElapsed) {
  const anim = entry.anim
  if (anim.kind === 'keyframe') {
    const vals = entry.keyframeValues
    const times = entry.keyframeTimes
    if (!vals?.length) return
    if (vals.length === 1) {
      writeLayerKeyPath(g, layer, anim.keyPath, vals[0])
      return
    }
    const tf = anim.timingFunction ? g.objects?.get(anim.timingFunction)?.value : null
    const p = evalTimingFunction(tf, localT)
    let seg = 0
    while (seg < times.length - 2 && p > times[seg + 1]) seg++
    const t0 = times[seg], t1 = times[seg + 1]
    const segT = t1 > t0 ? clamp((p - t0) / (t1 - t0), 0, 1) : 1
    const interp = lerpAnimValues(vals[seg], vals[seg + 1], segT)
    writeLayerKeyPath(g, layer, anim.keyPath, interp)
    return
  }

  if (anim.kind === 'spring') {
    const progress = localT >= 1
      ? 1
      : evalSpringNormalized(localElapsed, anim.mass, anim.stiffness, anim.damping, anim.initialVelocity)
    const interp = lerpAnimValues(entry.fromResolved, entry.toResolved, progress)
    writeLayerKeyPath(g, layer, anim.keyPath, interp)
    return
  }

  if (anim.kind === 'basic') {
    const tf = anim.timingFunction ? g.objects?.get(anim.timingFunction)?.value : null
    const eased = evalTimingFunction(tf, localT)
    const interp = lerpAnimValues(entry.fromResolved, entry.toResolved, eased)
    writeLayerKeyPath(g, layer, anim.keyPath, interp)
  }
}

export function stepAnimations(g, nowSec) {
  const t = (typeof nowSec === 'number' && Number.isFinite(nowSec)) ? nowSec : currentMediaTime(g)
  g._mediaTimeSec = t
  if (!g._animatedLayers?.size) return 0
  let stepped = 0
  const layerPtrs = [...g._animatedLayers]
  for (const layerPtr of layerPtrs) {
    const layer = g.objects?.get(layerPtr)
    if (!layer?.animations?.size) {
      g._animatedLayers.delete(layerPtr)
      continue
    }
    const entries = [...layer.animations.entries()]
    for (const [key, entry] of entries) {
      if (entry.completed) continue
      stepped++
      const done = evaluateEntryAt(g, layer, entry, t)
      g.dirty = true
      if (done) {
        entry.completed = true
        if (entry.anim.removedOnCompletion !== false) {
          layer.animations.delete(key)
        }
        if (entry.anim.delegate) {
          invokeTargetSelector(g, entry.anim.delegate, 'animationDidStop:finished:', entry.animPtr, 1)
        }
        if (entry.tracker) {
          finishTransactionTrackerItem(g, entry.tracker)
        }
      }
    }
    if (layer.animations.size === 0) {
      g._animatedLayers.delete(layerPtr)
    }
  }
  return stepped
}

// --- Objective-C Message Dispatch ---
function handleDisplayLinkMessage(g, obj, rec, selector) {
  if (selector === 'displayLinkWithTarget:selector:') {
    const target = g.x(2)
    const selPtr = g.x(3)
    const selName = safeCString(g, selPtr)
    const link = {
      obj: 0,
      target,
      selector: selPtr,
      selectorName: selName,
      paused: false,
      invalidated: false,
      preferredFramesPerSecond: 0,
      preferredFrameRateRange: { minimum: 0, maximum: 0, preferred: 0 },
      frameInterval: 1,
      runLoops: new Set(),
      scheduled: false,
      timestamp: 0,
      targetTimestamp: 0,
      duration: 1 / 60,
      lastFireSec: null,
      waiter: null,
    }
    const ptr = g.object('CADisplayLink', link)
    link.obj = ptr
    g._displayLinks ??= new Set()
    g._displayLinks.add(link)
    g.ret(ptr)
    return true
  }

  const link = rec?.value
  if (!link) return false

  switch (selector) {
    case 'addToRunLoop:forMode:': {
      if (!link.invalidated) {
        const runLoop = g.x(2)
        const mode = readString(g, g.x(3)) || 'NSDefaultRunLoopMode'
        link.runLoops.add(runLoop + ':' + mode)
        link.scheduled = true
        syncDisplayLinkWaiter(g, link)
      }
      return true
    }
    case 'removeFromRunLoop:forMode:': {
      const runLoop = g.x(2)
      const mode = readString(g, g.x(3)) || 'NSDefaultRunLoopMode'
      link.runLoops.delete(runLoop + ':' + mode)
      if (link.runLoops.size === 0) {
        link.scheduled = false
        removeDisplayLinkWaiter(g, link)
      }
      return true
    }
    case 'invalidate': {
      invalidateDisplayLink(g, link)
      return true
    }
    case 'isPaused':
    case 'paused':
      g.ret(link.paused ? 1 : 0)
      return true
    case 'setPaused:': {
      link.paused = g.x(2) !== 0
      if (link.paused) {
        removeDisplayLinkWaiter(g, link)
      } else if (link.scheduled && !link.invalidated) {
        syncDisplayLinkWaiter(g, link)
      }
      return true
    }
    case 'preferredFramesPerSecond':
      g.ret(link.preferredFramesPerSecond ?? 0)
      return true
    case 'setPreferredFramesPerSecond:': {
      link.preferredFramesPerSecond = Math.max(0, signedInt(g.reg(2)))
      link.duration = 1 / effectiveDisplayLinkFps(link)
      if (link.scheduled && !link.paused && !link.invalidated) {
        syncDisplayLinkWaiter(g, link)
      }
      return true
    }
    case 'frameInterval':
      g.ret(link.frameInterval ?? 1)
      return true
    case 'setFrameInterval:': {
      link.frameInterval = Math.max(1, signedInt(g.reg(2)))
      link.duration = 1 / effectiveDisplayLinkFps(link)
      if (link.scheduled && !link.paused && !link.invalidated) {
        syncDisplayLinkWaiter(g, link)
      }
      return true
    }
    case 'preferredFrameRateRange': {
      const r = link.preferredFrameRateRange || { minimum: 0, maximum: 0, preferred: 0 }
      writeFloat(g, 0, r.minimum)
      writeFloat(g, 1, r.maximum)
      writeFloat(g, 2, r.preferred)
      return true
    }
    case 'setPreferredFrameRateRange:': {
      const minimum = readFloat(g, 0)
      const maximum = readFloat(g, 1)
      const preferred = readFloat(g, 2)
      link.preferredFrameRateRange = { minimum, maximum, preferred }
      link.duration = 1 / effectiveDisplayLinkFps(link)
      if (link.scheduled && !link.paused && !link.invalidated) {
        syncDisplayLinkWaiter(g, link)
      }
      return true
    }
    case 'timestamp':
      g.double(0, link.timestamp)
      return true
    case 'targetTimestamp':
      g.double(0, link.targetTimestamp || (link.timestamp + link.duration))
      return true
    case 'duration':
      g.double(0, link.duration)
      return true
    default:
      return false
  }
}

function handleTimingFunctionMessage(g, obj, rec, selector) {
  switch (selector) {
    case 'functionWithName:': {
      const name = readString(g, g.x(2)) || 'default'
      const pts = NAMED_TIMING_CURVES[name] || NAMED_TIMING_CURVES.default
      const ptr = g.object('CAMediaTimingFunction', {
        name,
        c1x: pts[0],
        c1y: pts[1],
        c2x: pts[2],
        c2y: pts[3],
      })
      g.ret(ptr)
      return true
    }
    case 'functionWithControlPoints::::': {
      const c1x = readFloat(g, 0), c1y = readFloat(g, 1)
      const c2x = readFloat(g, 2), c2y = readFloat(g, 3)
      g.ret(g.object('CAMediaTimingFunction', { name: 'custom', c1x, c1y, c2x, c2y }))
      return true
    }
    case 'initWithControlPoints::::': {
      if (rec) {
        rec.value = {
          name: 'custom',
          c1x: readFloat(g, 0),
          c1y: readFloat(g, 1),
          c2x: readFloat(g, 2),
          c2y: readFloat(g, 3),
        }
      }
      g.ret(obj)
      return true
    }
    default:
      return false
  }
}

function handleTransactionMessage(g, selector) {
  const stack = ensureTransactionStack(g)
  switch (selector) {
    case 'begin': {
      const parent = stack.length ? stack[stack.length - 1] : null
      stack.push({
        animationDuration: parent ? parent.animationDuration : 0.25,
        disableActions: parent ? parent.disableActions : false,
        completionBlock: 0,
        timingFunction: parent ? parent.timingFunction : 0,
        tracker: null,
      })
      return true
    }
    case 'commit': {
      const tx = stack.pop()
      if (tx?.tracker) {
        tx.tracker.committed = true
        if (tx.tracker.pending === 0 && !tx.tracker.fired && tx.tracker.block) {
          tx.tracker.fired = true
          const block = tx.tracker.block
          tx.tracker.block = 0
          invokeBlock(g, block)
        }
      } else if (tx?.completionBlock) {
        const block = tx.completionBlock
        tx.completionBlock = 0
        invokeBlock(g, block)
      }
      g.dirty = true
      return true
    }
    case 'flush': {
      g.dirty = true
      return true
    }
    case 'animationDuration': {
      g.double(0, currentTransaction(g).animationDuration ?? 0.25)
      return true
    }
    case 'setAnimationDuration:': {
      currentTransaction(g).animationDuration = Math.max(0, g.double(0) || 0)
      return true
    }
    case 'disableActions': {
      g.ret(currentTransaction(g).disableActions ? 1 : 0)
      return true
    }
    case 'setDisableActions:': {
      currentTransaction(g).disableActions = g.x(2) !== 0
      return true
    }
    case 'completionBlock': {
      g.ret(currentTransaction(g).completionBlock || 0)
      return true
    }
    case 'setCompletionBlock:': {
      const tx = currentTransaction(g)
      const block = retainBlock(g, g.x(2))
      tx.completionBlock = block
      tx.tracker = block ? createCompletionTracker(block) : null
      return true
    }
    case 'animationTimingFunction': {
      g.ret(currentTransaction(g).timingFunction || 0)
      return true
    }
    case 'setAnimationTimingFunction:': {
      currentTransaction(g).timingFunction = g.x(2)
      return true
    }
    default:
      return false
  }
}

function handleCAAnimationMessage(g, obj, rec, clsName, selector) {
  // Class factory methods
  if (selector === 'alloc') {
    const ptr = g.object(clsName, defaultAnimState(animKindForClass(clsName)))
    g.ret(ptr)
    return true
  }
  if (selector === 'animation') {
    const ptr = g.object(clsName, defaultAnimState(animKindForClass(clsName)))
    g.ret(ptr)
    return true
  }
  if (selector === 'animationWithKeyPath:') {
    const keyPath = readString(g, g.x(2))
    const ptr = g.object(clsName, defaultAnimState(animKindForClass(clsName), keyPath))
    g.ret(ptr)
    return true
  }

  if (!rec) return false
  if (!rec.value || typeof rec.value !== 'object') {
    rec.value = defaultAnimState(animKindForClass(clsName))
  }
  const anim = rec.value

  switch (selector) {
    case 'init':
      g.ret(obj)
      return true
    case 'copy':
    case 'copyWithZone:': {
      const copyPtr = g.object(clsName, cloneAnimState(anim))
      g.ret(copyPtr)
      return true
    }
    // CAPropertyAnimation
    case 'keyPath':
      g.ret(anim.keyPath ? g.object('NSString', anim.keyPath) : 0)
      return true
    case 'setKeyPath:':
      anim.keyPath = readString(g, g.x(2))
      return true
    // CAMediaTiming / CAAnimation common properties
    case 'duration':
      g.double(0, anim.duration ?? 0.25)
      return true
    case 'setDuration:':
      anim.duration = Math.max(0, g.double(0) || 0)
      anim.explicitDuration = true
      return true
    case 'beginTime':
      g.double(0, anim.beginTime ?? 0)
      return true
    case 'setBeginTime:':
      anim.beginTime = g.double(0) || 0
      return true
    case 'speed':
      writeFloat(g, 0, anim.speed ?? 1)
      return true
    case 'setSpeed:':
      anim.speed = readFloat(g, 0)
      return true
    case 'timeOffset':
      g.double(0, anim.timeOffset ?? 0)
      return true
    case 'setTimeOffset:':
      anim.timeOffset = g.double(0) || 0
      return true
    case 'repeatCount':
      writeFloat(g, 0, anim.repeatCount ?? 0)
      return true
    case 'setRepeatCount:':
      anim.repeatCount = readFloat(g, 0)
      return true
    case 'repeatDuration':
      g.double(0, anim.repeatDuration ?? 0)
      return true
    case 'setRepeatDuration:':
      anim.repeatDuration = Math.max(0, g.double(0) || 0)
      return true
    case 'autoreverses':
      g.ret(anim.autoreverses ? 1 : 0)
      return true
    case 'setAutoreverses:':
      anim.autoreverses = g.x(2) !== 0
      return true
    case 'fillMode':
      g.ret(g.object('NSString', anim.fillMode || 'removed'))
      return true
    case 'setFillMode:':
      anim.fillMode = readString(g, g.x(2)) || 'removed'
      return true
    case 'isRemovedOnCompletion':
    case 'removedOnCompletion':
      g.ret(anim.removedOnCompletion !== false ? 1 : 0)
      return true
    case 'setRemovedOnCompletion:':
      anim.removedOnCompletion = g.x(2) !== 0
      return true
    case 'timingFunction':
      g.ret(anim.timingFunction || 0)
      return true
    case 'setTimingFunction:':
      anim.timingFunction = g.x(2)
      return true
    case 'delegate':
      g.ret(anim.delegate || 0)
      return true
    case 'setDelegate:':
      anim.delegate = g.x(2)
      return true
    // CABasicAnimation
    case 'fromValue':
      g.ret(anim.fromValue || 0)
      return true
    case 'setFromValue:':
      anim.fromValue = g.x(2)
      return true
    case 'toValue':
      g.ret(anim.toValue || 0)
      return true
    case 'setToValue:':
      anim.toValue = g.x(2)
      return true
    case 'byValue':
      g.ret(anim.byValue || 0)
      return true
    case 'setByValue:':
      anim.byValue = g.x(2)
      return true
    // CASpringAnimation
    case 'mass':
      g.double(0, anim.mass ?? 1)
      return true
    case 'setMass:':
      anim.mass = Math.max(1e-4, g.double(0) || 1)
      return true
    case 'stiffness':
      g.double(0, anim.stiffness ?? 100)
      return true
    case 'setStiffness:':
      anim.stiffness = Math.max(1e-4, g.double(0) || 100)
      return true
    case 'damping':
      g.double(0, anim.damping ?? 10)
      return true
    case 'setDamping:':
      anim.damping = Math.max(0, g.double(0) || 0)
      return true
    case 'initialVelocity':
      g.double(0, anim.initialVelocity ?? 0)
      return true
    case 'setInitialVelocity:':
      anim.initialVelocity = g.double(0) || 0
      return true
    case 'settlingDuration':
      g.double(0, computeSpringSettlingDuration(anim.mass, anim.stiffness, anim.damping, anim.initialVelocity))
      return true
    // CAKeyframeAnimation
    case 'values':
      g.ret(anim.values ? g.object('NSArray', [...anim.values]) : 0)
      return true
    case 'setValues:':
      anim.values = readArray(g, g.x(2)).slice()
      return true
    case 'keyTimes':
      g.ret(anim.keyTimes ? g.object('NSArray', [...anim.keyTimes]) : 0)
      return true
    case 'setKeyTimes:':
      anim.keyTimes = readArray(g, g.x(2)).slice()
      return true
    case 'calculationMode':
      g.ret(g.object('NSString', anim.calculationMode || 'linear'))
      return true
    case 'setCalculationMode:':
      anim.calculationMode = readString(g, g.x(2)) || 'linear'
      return true
    // CAAnimationGroup
    case 'animations':
      g.ret(anim.animations ? g.object('NSArray', [...anim.animations]) : 0)
      return true
    case 'setAnimations:':
      anim.animations = readArray(g, g.x(2)).slice()
      return true
    default:
      return false
  }
}

export function animationMessage(g, obj, selector) {
  if (!obj || !selector) return false
  const rec = g.objects?.get(obj)
  const clsName = resolveClassName(g, obj)

  if (clsName === 'CADisplayLink') {
    return handleDisplayLinkMessage(g, obj, rec, selector)
  }
  if (clsName === 'CAMediaTimingFunction') {
    return handleTimingFunctionMessage(g, obj, rec, selector)
  }
  if (clsName === 'CATransaction') {
    return handleTransactionMessage(g, selector)
  }
  if (animationHostNames.has(clsName)) {
    return handleCAAnimationMessage(g, obj, rec, clsName, selector)
  }

  // Layer animation attachment selectors if routed here for a CALayer
  if (LAYER_CLASS_NAMES.has(clsName) && rec) {
    switch (selector) {
      case 'addAnimation:forKey:':
        addLayerAnimation(g, obj, g.x(2), g.x(3))
        return true
      case 'removeAnimationForKey:':
        removeLayerAnimation(g, obj, g.x(2))
        return true
      case 'removeAllAnimations':
        removeAllLayerAnimations(g, obj)
        return true
      case 'animationForKey:': {
        const key = readString(g, g.x(2))
        const entry = rec.animations?.get(key)
        g.ret(entry ? entry.animPtr : 0)
        return true
      }
      case 'animationKeys': {
        const keys = layerAnimationKeys(g, obj).map(k => g.object('NSString', k))
        g.ret(keys.length ? g.object('NSArray', keys) : 0)
        return true
      }
      case 'presentationLayer':
      case 'modelLayer':
        g.ret(obj)
        return true
      default:
        return false
    }
  }

  return false
}
