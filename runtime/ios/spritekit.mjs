// SpriteKit 2D Game Engine runtime for iOS guest execution.
// Self-contained module designed for clean hook-in from uikit.mjs / foundation.mjs.

const f64 = new Float64Array(1)
const u64 = new BigUint64Array(f64.buffer)

function f64Bits(v) {
  f64[0] = Number(v ?? 0)
  return u64[0]
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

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

function resolveColor(g, ref) {
  if (!ref) return undefined
  if (typeof ref === 'string') return ref
  const rec = g.objects?.get(ref)
  const v = rec?.value
  return typeof v === 'string' ? v : undefined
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

function invokeGuestMethod(g, receiver, selector, ...args) {
  const entry = lookupGuestMethod(g, receiver, selector)
  if (entry?.imp && typeof g.call === 'function') {
    const regs = { 0: receiver, 1: entry.sel || 0, 21: 0 }
    for (let i = 0; i < args.length; i++) regs[i + 2] = args[i]
    const res = g.call(entry.imp, regs)
    return { found: true, value: Array.isArray(res) ? res[0] : (res ?? 0n) }
  }
  if (typeof g.invokeSelector === 'function') {
    const called = g.invokeSelector(receiver, selector, ...args)
    if (called !== undefined && called !== false) return { found: true, value: called }
  }
  return { found: false, value: 0n }
}

function invokeGuestMethodDouble(g, receiver, selector, doubleVal, ...intArgs) {
  const entry = lookupGuestMethod(g, receiver, selector)
  if (entry?.imp && typeof g.call === 'function') {
    const regs = { 0: receiver, 1: entry.sel || 0, D0: f64Bits(doubleVal), 21: 0 }
    for (let i = 0; i < intArgs.length; i++) regs[i + 2] = intArgs[i]
    const res = g.call(entry.imp, regs)
    return { found: true, value: Array.isArray(res) ? res[0] : (res ?? 0n) }
  }
  if (typeof g.invokeSelector === 'function') {
    const called = g.invokeSelector(receiver, selector, doubleVal, ...intArgs)
    if (called !== undefined && called !== false) return { found: true, value: called }
  }
  return { found: false, value: 0n }
}

export const spriteKitHostNames = new Set([
  'SKView',
  'SKScene',
  'SKNode',
  'SKSpriteNode',
  'SKLabelNode',
  'SKShapeNode',
  'SKTexture',
  'SKAction',
  'SKPhysicsBody',
  'SKPhysicsWorld',
  'SKPhysicsContact',
  'SKTransition',
  'SKCameraNode',
  'SKEffectNode',
  'SKCropNode',
  'SKAudioNode',
])

const NODE_SUBCLASSES = new Set([
  'SKNode',
  'SKScene',
  'SKSpriteNode',
  'SKLabelNode',
  'SKShapeNode',
  'SKCameraNode',
  'SKEffectNode',
  'SKCropNode',
  'SKAudioNode',
])

export function isSpriteKitClass(name) {
  return spriteKitHostNames.has(name)
}

function resolveSKClassName(g, obj) {
  const rec = g.objects?.get(obj)
  if (rec?.base && spriteKitHostNames.has(rec.base)) return rec.base
  if (rec?.name && spriteKitHostNames.has(rec.name)) return rec.name
  const direct = typeof g.objName === 'function' ? g.objName(obj) : ''
  if (spriteKitHostNames.has(direct)) return direct
  const classes = g.uiKit?.classes || g.hostedClasses
  let cls = rec?.cls || (classes?.has(obj) ? obj : 0)
  for (let i = 0; i < 64 && cls && classes?.has(cls); i++) {
    const info = classes.get(cls)
    if (spriteKitHostNames.has(info.name)) return info.name
    cls = info.parent
  }
  if (cls && typeof g.objName === 'function') {
    const pn = g.objName(cls)
    if (spriteKitHostNames.has(pn)) return pn
  }
  return rec?.base || rec?.name || direct
}

function allocateSKObject(g, clsOrClassPtr, baseName) {
  const classes = g.uiKit?.classes || g.hostedClasses
  if (typeof clsOrClassPtr === 'number' && classes?.has(clsOrClassPtr)) {
    const info = classes.get(clsOrClassPtr)
    const bytes = Math.max(8, info.size || 8)
    const ptr = g.alloc(bytes)
    g.put(ptr, clsOrClassPtr)
    g.objects.set(ptr, { name: info.name, cls: clsOrClassPtr, base: baseName, hosted: !g.uiKit })
    return ptr
  }
  return g.object(baseName, undefined, typeof clsOrClassPtr === 'number' ? clsOrClassPtr : 0)
}

// --- Node Initialization ---
function ensureNode(g, obj, kind = 'SKNode') {
  const rec = g.objects?.get(obj)
  if (!rec) return null
  if (rec._skNodeInit) return rec
  rec._skNodeInit = true
  rec.skKind = kind
  rec.position ??= { x: 0, y: 0 }
  rec.zPosition ??= 0
  rec.zRotation ??= 0
  rec.xScale ??= 1
  rec.yScale ??= 1
  rec.alpha ??= 1
  rec.hidden ??= false
  rec.paused ??= false
  rec.speed ??= 1
  rec.name ??= ''
  rec.nameRef ??= 0
  rec.children ??= []
  rec.parent ??= 0
  rec.actions ??= []
  rec.userData ??= 0
  rec.physicsBody ??= 0
  rec.userInteractionEnabled ??= (kind === 'SKScene')

  if (kind === 'SKScene') {
    rec.size ??= { width: 390, height: 844 }
    rec.anchorPoint ??= { x: 0, y: 0 }
    rec.scaleMode ??= 0 // SKSceneScaleModeFill
    rec.backgroundColorRef ??= 0
    rec.view ??= 0
    rec.camera ??= 0
    rec.delegate ??= 0
    rec.currentTime ??= 0
  } else if (kind === 'SKSpriteNode') {
    rec.anchorPoint ??= { x: 0.5, y: 0.5 }
    rec.size ??= { width: 0, height: 0 }
    rec.colorRef ??= 0
    rec.textureRef ??= 0
    rec.colorBlendFactor ??= 0
  } else if (kind === 'SKLabelNode') {
    rec.text ??= ''
    rec.textRef ??= 0
    rec.fontName ??= 'HelveticaNeue'
    rec.fontNameRef ??= 0
    rec.fontSize ??= 32
    rec.fontColorRef ??= 0
    rec.horizontalAlignmentMode ??= 0 // Center
    rec.verticalAlignmentMode ??= 0   // Baseline
  } else if (kind === 'SKShapeNode') {
    rec.shapeKind ??= 'rect'
    rec.rect ??= { x: 0, y: 0, width: 0, height: 0 }
    rec.cornerRadius ??= 0
    rec.fillColorRef ??= 0
    rec.strokeColorRef ??= 0
    rec.lineWidth ??= 1
    rec.glowWidth ??= 0
    rec.pathRef ??= 0
  }
  return rec
}

function ensurePhysicsWorld(g, sceneRec) {
  if (sceneRec.physicsWorld) return sceneRec.physicsWorld
  const world = {
    gravity: { dx: 0, dy: -9.8 },
    speed: 1.0,
    contactDelegate: 0,
    activeContacts: new Set(),
  }
  const ptr = g.object('SKPhysicsWorld', world)
  sceneRec.physicsWorld = ptr
  return ptr
}

function ensureSKView(g, obj) {
  const rec = g.objects?.get(obj)
  if (!rec) return null
  if (!rec._skViewInit) {
    rec._skViewInit = true
    rec.frame ??= { x: 0, y: 0, width: 390, height: 844 }
    rec.scene ??= 0
    rec.paused ??= false
    rec.preferredFramesPerSecond ??= 60
    rec.showsFPS ??= false
    rec.showsNodeCount ??= false
    rec.showsDrawCount ??= false
    rec.showsPhysics ??= false
    rec.ignoresSiblingOrder ??= false
    g._skViews ??= new Set()
    g._skViews.add(obj)
  }
  return rec
}

function getNodeScene(g, obj) {
  let cur = obj
  for (let i = 0; i < 256 && cur; i++) {
    const rec = g.objects?.get(cur)
    if (!rec) break
    if (rec.skKind === 'SKScene' || resolveSKClassName(g, cur) === 'SKScene') return cur
    cur = rec.parent || 0
  }
  return 0
}

// --- Tree Operations ---
function detachNodeFromParent(g, childPtr) {
  const child = g.objects?.get(childPtr)
  if (!child) return
  const oldParent = child.parent
  if (oldParent) {
    const parent = g.objects?.get(oldParent)
    if (parent?.children) {
      const idx = parent.children.indexOf(childPtr)
      if (idx >= 0) parent.children.splice(idx, 1)
    }
  }
  child.parent = 0
}

function attachNodeToParent(g, parentPtr, childPtr, index = -1) {
  const parent = g.objects?.get(parentPtr)
  const child = g.objects?.get(childPtr)
  if (!parent || !child || parentPtr === childPtr) return false
  let cur = parentPtr
  for (let i = 0; i < 256 && cur; i++) {
    if (cur === childPtr) return false
    cur = g.objects?.get(cur)?.parent || 0
  }
  detachNodeFromParent(g, childPtr)
  parent.children ??= []
  if (index >= 0) {
    parent.children.splice(clamp(index, 0, parent.children.length), 0, childPtr)
  } else {
    parent.children.push(childPtr)
  }
  child.parent = parentPtr
  g.dirty = true
  return true
}

// Wildcard pattern matcher for SpriteKit node name queries
function matchNamePattern(name, pattern) {
  if (!pattern || pattern === '*') return true
  if (pattern === name) return true
  if (!pattern.includes('*') && !pattern.includes('?')) return false
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp('^' + escaped + '$').test(name || '')
}

function findMatchingNodes(g, rootPtr, query) {
  if (!query) return []
  const matches = []
  if (query.startsWith('//')) {
    const pat = query.slice(2)
    const walk = ptr => {
      const rec = g.objects?.get(ptr)
      if (!rec?.children?.length) return
      for (const childPtr of rec.children) {
        const c = g.objects?.get(childPtr)
        if (!c) continue
        if (matchNamePattern(c.name || '', pat)) matches.push(childPtr)
        walk(childPtr)
      }
    }
    walk(rootPtr)
    return matches
  }
  const segments = query.split('/').filter(Boolean)
  if (!segments.length) return []
  const walkPath = (ptr, segIdx) => {
    const rec = g.objects?.get(ptr)
    if (!rec?.children?.length) return
    const pat = segments[segIdx]
    const last = segIdx === segments.length - 1
    for (const childPtr of rec.children) {
      const c = g.objects?.get(childPtr)
      if (!c) continue
      if (matchNamePattern(c.name || '', pat)) {
        if (last) matches.push(childPtr)
        else walkPath(childPtr, segIdx + 1)
      }
    }
  }
  walkPath(rootPtr, 0)
  return matches
}

// --- Geometry, Local Bounds & Coordinate Transforms ---
function getNodeLocalRect(g, rec) {
  const kind = rec.skKind || 'SKNode'
  if (kind === 'SKSpriteNode') {
    const w = rec.size?.width ?? 0
    const h = rec.size?.height ?? 0
    const ax = rec.anchorPoint?.x ?? 0.5
    const ay = rec.anchorPoint?.y ?? 0.5
    return { x: -ax * w, y: -ay * h, width: w, height: h }
  }
  if (kind === 'SKShapeNode') {
    const r = rec.rect || { x: 0, y: 0, width: 0, height: 0 }
    return { x: r.x || 0, y: r.y || 0, width: r.width || 0, height: r.height || 0 }
  }
  if (kind === 'SKLabelNode') {
    const text = rec.text || ''
    const fontSize = rec.fontSize || 32
    const w = Math.max(fontSize, text.length * fontSize * 0.6)
    const h = fontSize * 1.2
    const hMode = rec.horizontalAlignmentMode ?? 0
    const vMode = rec.verticalAlignmentMode ?? 0
    const x = hMode === 1 ? 0 : (hMode === 2 ? -w : -w / 2)
    const y = vMode === 2 ? -h : (vMode === 1 ? -h / 2 : 0)
    return { x, y, width: w, height: h }
  }
  if (kind === 'SKScene') {
    const w = rec.size?.width ?? 0
    const h = rec.size?.height ?? 0
    const ax = rec.anchorPoint?.x ?? 0
    const ay = rec.anchorPoint?.y ?? 0
    return { x: -ax * w, y: -ay * h, width: w, height: h }
  }
  return { x: 0, y: 0, width: 0, height: 0 }
}

function getWorldTransform(g, nodePtr) {
  const chain = []
  let cur = nodePtr
  for (let i = 0; i < 256 && cur; i++) {
    const rec = g.objects?.get(cur)
    if (!rec) break
    chain.push(rec)
    cur = rec.parent || 0
  }
  let x = 0, y = 0, sx = 1, sy = 1, rot = 0, alpha = 1, z = 0, hidden = false
  for (let i = chain.length - 1; i >= 0; i--) {
    const r = chain[i]
    const px = r.position?.x || 0
    const py = r.position?.y || 0
    const cos = Math.cos(rot), sin = Math.sin(rot)
    x += px * sx * cos - py * sy * sin
    y += px * sx * sin + py * sy * cos
    sx *= (r.xScale ?? 1)
    sy *= (r.yScale ?? 1)
    rot += (r.zRotation ?? 0)
    alpha *= (r.alpha ?? 1)
    z += (r.zPosition ?? 0)
    if (r.hidden) hidden = true
  }
  return { x, y, sx, sy, rot, alpha, z, hidden }
}

function localToWorldPoint(xf, lx, ly) {
  const cos = Math.cos(xf.rot), sin = Math.sin(xf.rot)
  return {
    x: xf.x + (lx * xf.sx * cos - ly * xf.sy * sin),
    y: xf.y + (lx * xf.sx * sin + ly * xf.sy * cos),
  }
}

function worldToLocalPoint(xf, wx, wy) {
  const dx = wx - xf.x
  const dy = wy - xf.y
  const cos = Math.cos(-xf.rot), sin = Math.sin(-xf.rot)
  const rx = dx * cos - dy * sin
  const ry = dx * sin + dy * cos
  return {
    x: Math.abs(xf.sx) > 1e-9 ? rx / xf.sx : 0,
    y: Math.abs(xf.sy) > 1e-9 ? ry / xf.sy : 0,
  }
}

function getWorldAABB(g, nodePtr) {
  const rec = g.objects?.get(nodePtr)
  if (!rec) return { x: 0, y: 0, width: 0, height: 0 }
  const local = getNodeLocalRect(g, rec)
  const xf = getWorldTransform(g, nodePtr)
  const corners = [
    localToWorldPoint(xf, local.x, local.y),
    localToWorldPoint(xf, local.x + local.width, local.y),
    localToWorldPoint(xf, local.x, local.y + local.height),
    localToWorldPoint(xf, local.x + local.width, local.y + local.height),
  ]
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const c of corners) {
    if (c.x < minX) minX = c.x
    if (c.y < minY) minY = c.y
    if (c.x > maxX) maxX = c.x
    if (c.y > maxY) maxY = c.y
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

function nodeContainsWorldPoint(g, nodePtr, wx, wy) {
  const rec = g.objects?.get(nodePtr)
  if (!rec) return false
  const local = getNodeLocalRect(g, rec)
  if (local.width <= 0 || local.height <= 0) return false
  const xf = getWorldTransform(g, nodePtr)
  if (xf.hidden || xf.alpha <= 0) return false
  const lp = worldToLocalPoint(xf, wx, wy)
  if (rec.skKind === 'SKShapeNode' && rec.shapeKind === 'circle' && rec.radius > 0) {
    const cx = local.x + local.width / 2
    const cy = local.y + local.height / 2
    const dx = lp.x - cx, dy = lp.y - cy
    return dx * dx + dy * dy <= rec.radius * rec.radius
  }
  return lp.x >= local.x && lp.x <= local.x + local.width &&
         lp.y >= local.y && lp.y <= local.y + local.height
}

function collectNodesAtWorldPoint(g, rootPtr, wx, wy) {
  const hits = []
  let order = 0
  const walk = (ptr, parentZ, parentHidden) => {
    const rec = g.objects?.get(ptr)
    if (!rec) return
    const hidden = parentHidden || Boolean(rec.hidden)
    if (hidden) return
    const z = parentZ + (rec.zPosition ?? 0)
    const idx = order++
    if (nodeContainsWorldPoint(g, ptr, wx, wy)) {
      hits.push({ ptr, z, idx })
    }
    if (rec.children?.length) {
      for (const childPtr of rec.children) walk(childPtr, z, hidden)
    }
  }
  const rootXf = getWorldTransform(g, rootPtr)
  const rootRec = g.objects?.get(rootPtr)
  walk(rootPtr, rootXf.z - (rootRec?.zPosition ?? 0), false)
  // Front-to-back: highest zPosition first, then later tree order first
  hits.sort((a, b) => (b.z - a.z) || (b.idx - a.idx))
  return hits.map(h => h.ptr)
}

// --- SKAction Evaluation Engine ---
function applyActionTiming(mode, t) {
  const x = clamp(t, 0, 1)
  switch (mode) {
    case 1: return x * x // EaseIn
    case 2: return x * (2 - x) // EaseOut
    case 3: return x < 0.5 ? 2 * x * x : -1 + (4 - 2 * x) * x // EaseInEaseOut
    default: return x
  }
}

function makeActionRunner(g, actionPtr) {
  const spec = g.objects?.get(actionPtr)?.value
  if (!spec) return null
  const runner = {
    actionPtr,
    spec,
    elapsed: 0,
    started: false,
    done: false,
    prevEased: 0,
    startX: 0,
    startY: 0,
    startScaleX: 1,
    startScaleY: 1,
    startRot: 0,
    startAlpha: 1,
    // For composites:
    seqIndex: 0,
    seqChild: null,
    groupChildren: null,
    repeatChild: null,
    repeatDone: 0,
  }
  if (spec.type === 'group') {
    runner.groupChildren = (spec.actions || []).map(p => makeActionRunner(g, p)).filter(Boolean)
  }
  return runner
}

// Steps a runner by `dt` seconds. Returns leftover unused `dt` (>= 0) when done, or 0 if still running.
function stepActionRunner(g, nodePtr, node, runner, dt) {
  if (!runner || runner.done) return dt
  const spec = runner.spec
  const speed = spec.speed ?? 1
  const effDt = dt * speed
  if (effDt < 0) return 0

  switch (spec.type) {
    case 'sequence': {
      const list = spec.actions || []
      let rem = effDt
      let guard = 0
      while (runner.seqIndex < list.length && guard++ < 1024) {
        if (!runner.seqChild) {
          runner.seqChild = makeActionRunner(g, list[runner.seqIndex])
          if (!runner.seqChild) {
            runner.seqIndex++
            continue
          }
        }
        rem = stepActionRunner(g, nodePtr, node, runner.seqChild, rem)
        if (runner.seqChild.done) {
          runner.seqChild = null
          runner.seqIndex++
          if (rem <= 0 && runner.seqIndex < list.length) {
            // Check if next action is instantaneous (duration === 0)
            const nextSpec = g.objects?.get(list[runner.seqIndex])?.value
            if (!nextSpec || (nextSpec.duration ?? 0) > 0) break
          }
        } else {
          break
        }
      }
      if (runner.seqIndex >= list.length) {
        runner.done = true
        return speed > 0 ? rem / speed : 0
      }
      return 0
    }

    case 'group': {
      const children = runner.groupChildren || []
      if (!children.length) {
        runner.done = true
        return dt
      }
      let allDone = true
      let minLeftover = Infinity
      for (const child of children) {
        if (!child.done) {
          const left = stepActionRunner(g, nodePtr, node, child, effDt)
          if (!child.done) allDone = false
          else if (left < minLeftover) minLeftover = left
        }
      }
      if (allDone) {
        runner.done = true
        const rem = Number.isFinite(minLeftover) ? minLeftover : 0
        return speed > 0 ? rem / speed : 0
      }
      return 0
    }

    case 'repeat': {
      const targetCount = spec.forever ? Infinity : Math.max(0, spec.count | 0)
      if (targetCount === 0 || !spec.action) {
        runner.done = true
        return dt
      }
      let rem = effDt
      let guard = 0
      const maxIters = spec.forever ? 32 : 1024
      while (runner.repeatDone < targetCount && guard++ < maxIters) {
        if (!runner.repeatChild) {
          runner.repeatChild = makeActionRunner(g, spec.action)
          if (!runner.repeatChild) {
            runner.done = true
            return speed > 0 ? rem / speed : 0
          }
        }
        const beforeRem = rem
        rem = stepActionRunner(g, nodePtr, node, runner.repeatChild, rem)
        if (runner.repeatChild.done) {
          runner.repeatChild = null
          runner.repeatDone++
          // Prevent infinite loop on 0-duration forever action
          if (spec.forever && Math.abs(rem - beforeRem) < 1e-12) break
          if (rem <= 0) break
        } else {
          break
        }
      }
      if (!spec.forever && runner.repeatDone >= targetCount) {
        runner.done = true
        return speed > 0 ? rem / speed : 0
      }
      return 0
    }

    case 'removeFromParent': {
      detachNodeFromParent(g, nodePtr)
      runner.done = true
      return dt
    }

    case 'hide': {
      node.hidden = true
      runner.done = true
      return dt
    }

    case 'unhide': {
      node.hidden = false
      runner.done = true
      return dt
    }

    case 'runBlock': {
      if (spec.block) invokeBlock(g, spec.block)
      runner.done = true
      return dt
    }

    case 'playSound': {
      g.info?.('spritekit.sound', {
        file: spec.file || '',
        waitForCompletion: Boolean(spec.waitForCompletion),
      })
      runner.done = true
      return dt
    }

    case 'wait': {
      const dur = Math.max(0, spec.duration || 0)
      if (dur <= 0) {
        runner.done = true
        return dt
      }
      runner.elapsed += effDt
      if (runner.elapsed >= dur - 1e-9) {
        const over = Math.max(0, runner.elapsed - dur)
        runner.done = true
        return speed > 0 ? over / speed : 0
      }
      return 0
    }

    default: {
      // Timed interpolation actions
      if (!runner.started) {
        runner.started = true
        runner.startX = node.position.x
        runner.startY = node.position.y
        runner.startScaleX = node.xScale
        runner.startScaleY = node.yScale
        runner.startRot = node.zRotation
        runner.startAlpha = node.alpha
        runner.prevEased = 0
      }
      const dur = Math.max(0, spec.duration || 0)
      let rawT, over = 0
      if (dur <= 0) {
        rawT = 1
        over = effDt
      } else {
        runner.elapsed += effDt
        if (runner.elapsed >= dur - 1e-9) {
          rawT = 1
          over = Math.max(0, runner.elapsed - dur)
        } else {
          rawT = clamp(runner.elapsed / dur, 0, 1)
        }
      }
      const eased = applyActionTiming(spec.timingMode ?? 0, rawT)
      const deltaEased = eased - runner.prevEased
      runner.prevEased = eased

      switch (spec.type) {
        case 'moveTo':
          node.position.x = runner.startX + (spec.x - runner.startX) * eased
          node.position.y = runner.startY + (spec.y - runner.startY) * eased
          break
        case 'moveToX':
          node.position.x = runner.startX + (spec.x - runner.startX) * eased
          break
        case 'moveToY':
          node.position.y = runner.startY + (spec.y - runner.startY) * eased
          break
        case 'moveBy':
          node.position.x += spec.dx * deltaEased
          node.position.y += spec.dy * deltaEased
          break
        case 'scaleTo':
          node.xScale = runner.startScaleX + (spec.sx - runner.startScaleX) * eased
          node.yScale = runner.startScaleY + (spec.sy - runner.startScaleY) * eased
          break
        case 'scaleXTo':
          node.xScale = runner.startScaleX + (spec.sx - runner.startScaleX) * eased
          break
        case 'scaleYTo':
          node.yScale = runner.startScaleY + (spec.sy - runner.startScaleY) * eased
          break
        case 'scaleBy': {
          const targetX = runner.startScaleX * spec.fx
          const targetY = runner.startScaleY * spec.fy
          node.xScale = runner.startScaleX + (targetX - runner.startScaleX) * eased
          node.yScale = runner.startScaleY + (targetY - runner.startScaleY) * eased
          break
        }
        case 'rotateBy':
          node.zRotation += spec.angle * deltaEased
          break
        case 'rotateTo': {
          let diff = spec.angle - runner.startRot
          if (spec.shortestUnitArc) {
            while (diff > Math.PI) diff -= 2 * Math.PI
            while (diff < -Math.PI) diff += 2 * Math.PI
          }
          node.zRotation = runner.startRot + diff * eased
          break
        }
        case 'fadeTo':
          node.alpha = clamp(runner.startAlpha + (spec.alpha - runner.startAlpha) * eased, 0, 1)
          break
        case 'fadeBy':
          node.alpha = clamp(node.alpha + spec.delta * deltaEased, 0, 1)
          break
      }

      if (rawT >= 1) {
        runner.done = true
        return speed > 0 ? over / speed : 0
      }
      return 0
    }
  }
}

function stepNodeActionsRecursive(g, nodePtr, dt) {
  const node = g.objects?.get(nodePtr)
  if (!node || node.paused) return
  const localDt = dt * (node.speed ?? 1)
  if (node.actions?.length) {
    const entries = node.actions.slice()
    const completed = []
    for (const entry of entries) {
      if (!node.actions.includes(entry)) continue
      stepActionRunner(g, nodePtr, node, entry.runner, localDt)
      if (entry.runner.done) {
        completed.push(entry)
      }
    }
    if (completed.length) {
      node.actions = node.actions.filter(e => !completed.includes(e))
      for (const entry of completed) {
        if (entry.completion) invokeBlock(g, entry.completion)
      }
    }
  }
  if (node.children?.length) {
    for (const childPtr of node.children.slice()) {
      stepNodeActionsRecursive(g, childPtr, localDt)
    }
  }
}

// --- 2D Physics Simulation ---
function collectPhysicsEntries(g, scenePtr) {
  const list = []
  const walk = ptr => {
    const node = g.objects?.get(ptr)
    if (!node) return
    if (node.physicsBody) {
      const bodyRec = g.objects?.get(node.physicsBody)
      if (bodyRec?.value) {
        list.push({ nodePtr: ptr, node, bodyPtr: node.physicsBody, body: bodyRec.value })
      }
    }
    if (node.children?.length) {
      for (const childPtr of node.children.slice()) walk(childPtr)
    }
  }
  walk(scenePtr)
  return list
}

function bodyWorldShape(g, entry) {
  const xf = getWorldTransform(g, entry.nodePtr)
  const b = entry.body
  const cx = xf.x + (b.center?.x || 0) * xf.sx
  const cy = xf.y + (b.center?.y || 0) * xf.sy
  if (b.shape === 'circle') {
    const r = (b.radius || 0) * Math.max(Math.abs(xf.sx), Math.abs(xf.sy))
    return { shape: 'circle', cx, cy, r }
  }
  if (b.shape === 'edgeLoop') {
    const er = b.edgeRect || { x: 0, y: 0, width: 0, height: 0 }
    return {
      shape: 'edgeLoop',
      minX: xf.x + er.x * xf.sx,
      minY: xf.y + er.y * xf.sy,
      maxX: xf.x + (er.x + er.width) * xf.sx,
      maxY: xf.y + (er.y + er.height) * xf.sy,
    }
  }
  const hw = ((b.size?.width || 0) * Math.abs(xf.sx)) / 2
  const hh = ((b.size?.height || 0) * Math.abs(xf.sy)) / 2
  return { shape: 'rect', cx, cy, hw, hh }
}

function testBodyOverlap(sa, sb) {
  if (sa.shape === 'edgeLoop' || sb.shape === 'edgeLoop') return null

  if (sa.shape === 'circle' && sb.shape === 'circle') {
    const dx = sb.cx - sa.cx
    const dy = sb.cy - sa.cy
    const distSq = dx * dx + dy * dy
    const rSum = sa.r + sb.r
    if (distSq >= rSum * rSum) return null
    const dist = Math.sqrt(distSq)
    const nx = dist > 1e-6 ? dx / dist : 1
    const ny = dist > 1e-6 ? dy / dist : 0
    const penetration = rSum - dist
    return {
      nx, ny, penetration,
      point: { x: sa.cx + nx * sa.r, y: sa.cy + ny * sa.r },
    }
  }

  if (sa.shape === 'rect' && sb.shape === 'rect') {
    const dx = sb.cx - sa.cx
    const dy = sb.cy - sa.cy
    const ox = (sa.hw + sb.hw) - Math.abs(dx)
    const oy = (sa.hh + sb.hh) - Math.abs(dy)
    if (ox <= 0 || oy <= 0) return null
    if (ox < oy) {
      const nx = dx >= 0 ? 1 : -1
      return {
        nx, ny: 0, penetration: ox,
        point: { x: sa.cx + nx * sa.hw, y: (sa.cy + sb.cy) * 0.5 },
      }
    }
    const ny = dy >= 0 ? 1 : -1
    return {
      nx: 0, ny, penetration: oy,
      point: { x: (sa.cx + sb.cx) * 0.5, y: sa.cy + ny * sa.hh },
    }
  }

  // Circle vs Rect
  const circleFirst = sa.shape === 'circle'
  const c = circleFirst ? sa : sb
  const r = circleFirst ? sb : sa
  const closestX = clamp(c.cx, r.cx - r.hw, r.cx + r.hw)
  const closestY = clamp(c.cy, r.cy - r.hh, r.cy + r.hh)
  const dx = closestX - c.cx
  const dy = closestY - c.cy
  const distSq = dx * dx + dy * dy
  if (distSq >= c.r * c.r) return null
  const dist = Math.sqrt(distSq)
  let nx, ny, penetration
  if (dist > 1e-6) {
    nx = dx / dist
    ny = dy / dist
    penetration = c.r - dist
  } else {
    // Circle center inside rect: push out along nearest axis
    const leftPen = (c.cx - (r.cx - r.hw)) + c.r
    const rightPen = ((r.cx + r.hw) - c.cx) + c.r
    const botPen = (c.cy - (r.cy - r.hh)) + c.r
    const topPen = ((r.cy + r.hh) - c.cy) + c.r
    const minPen = Math.min(leftPen, rightPen, botPen, topPen)
    if (minPen === leftPen) { nx = 1; ny = 0; penetration = leftPen }
    else if (minPen === rightPen) { nx = -1; ny = 0; penetration = rightPen }
    else if (minPen === botPen) { nx = 0; ny = 1; penetration = botPen }
    else { nx = 0; ny = -1; penetration = topPen }
  }
  if (!circleFirst) { nx = -nx; ny = -ny }
  return { nx, ny, penetration, point: { x: closestX, y: closestY } }
}

function simulatePhysicsStep(g, scenePtr, sceneRec, dtSec) {
  const worldPtr = sceneRec.physicsWorld
  if (!worldPtr) return
  const world = g.objects?.get(worldPtr)?.value
  if (!world) return
  const dt = dtSec * (world.speed ?? 1)
  if (dt <= 0) return

  const entries = collectPhysicsEntries(g, scenePtr)
  if (!entries.length) return

  // 1. Integrate forces, gravity, damping, and positions
  const gx = world.gravity?.dx ?? 0
  const gy = world.gravity?.dy ?? -9.8
  for (const e of entries) {
    const b = e.body
    if (!b.dynamic || b.pinned || b.shape === 'edgeLoop') {
      b.force.dx = 0
      b.force.dy = 0
      b.torque = 0
      continue
    }
    const mass = Math.max(1e-4, b.mass || 1)
    if (b.affectedByGravity) {
      b.velocity.dx += gx * dt
      b.velocity.dy += gy * dt
    }
    if (b.force.dx || b.force.dy) {
      b.velocity.dx += (b.force.dx / mass) * dt
      b.velocity.dy += (b.force.dy / mass) * dt
      b.force.dx = 0
      b.force.dy = 0
    }
    const linDamp = Math.max(0, 1 - (b.linearDamping ?? 0.1) * dt)
    b.velocity.dx *= linDamp
    b.velocity.dy *= linDamp
    e.node.position.x += b.velocity.dx * dt
    e.node.position.y += b.velocity.dy * dt

    if (b.allowsRotation) {
      if (b.torque) {
        b.angularVelocity += (b.torque / mass) * dt
        b.torque = 0
      }
      const angDamp = Math.max(0, 1 - (b.angularDamping ?? 0.1) * dt)
      b.angularVelocity *= angDamp
      e.node.zRotation += b.angularVelocity * dt
    }
  }

  // 2. Edge loop containment (if any body has shape === 'edgeLoop')
  const edgeLoops = entries.filter(e => e.body.shape === 'edgeLoop')
  for (const loop of edgeLoops) {
    const ls = bodyWorldShape(g, loop)
    for (const e of entries) {
      if (e === loop || !e.body.dynamic || e.body.pinned) continue
      const collide = ((e.body.categoryBitMask & loop.body.collisionBitMask) !== 0) ||
                      ((loop.body.categoryBitMask & e.body.collisionBitMask) !== 0)
      if (!collide) continue
      const s = bodyWorldShape(g, e)
      const extX = s.shape === 'circle' ? s.r : s.hw
      const extY = s.shape === 'circle' ? s.r : s.hh
      const rest = Math.max(e.body.restitution ?? 0.2, loop.body.restitution ?? 0.2)
      if (s.cx - extX < ls.minX) {
        e.node.position.x += ls.minX - (s.cx - extX)
        if (e.body.velocity.dx < 0) e.body.velocity.dx = -e.body.velocity.dx * rest
      } else if (s.cx + extX > ls.maxX) {
        e.node.position.x -= (s.cx + extX) - ls.maxX
        if (e.body.velocity.dx > 0) e.body.velocity.dx = -e.body.velocity.dx * rest
      }
      if (s.cy - extY < ls.minY) {
        e.node.position.y += ls.minY - (s.cy - extY)
        if (e.body.velocity.dy < 0) e.body.velocity.dy = -e.body.velocity.dy * rest
      } else if (s.cy + extY > ls.maxY) {
        e.node.position.y -= (s.cy + extY) - ls.maxY
        if (e.body.velocity.dy > 0) e.body.velocity.dy = -e.body.velocity.dy * rest
      }
    }
  }

  // 3. Pairwise collision & contact detection
  const currentContacts = new Map()
  const begunContacts = []

  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i], b = entries[j]
      if (a.body.shape === 'edgeLoop' || b.body.shape === 'edgeLoop') continue
      const sa = bodyWorldShape(g, a)
      const sb = bodyWorldShape(g, b)
      const hit = testBodyOverlap(sa, sb)
      if (!hit) continue

      const aMovable = a.body.dynamic && !a.body.pinned
      const bMovable = b.body.dynamic && !b.body.pinned
      const shouldCollide = (aMovable || bMovable) && (
        ((a.body.categoryBitMask & b.body.collisionBitMask) !== 0) ||
        ((b.body.categoryBitMask & a.body.collisionBitMask) !== 0)
      )
      const shouldContact = (
        ((a.body.categoryBitMask & b.body.contactTestBitMask) !== 0) ||
        ((b.body.categoryBitMask & a.body.contactTestBitMask) !== 0)
      )

      let impulseMag = 0
      if (shouldCollide) {
        const invMassA = aMovable ? 1 / Math.max(1e-4, a.body.mass || 1) : 0
        const invMassB = bMovable ? 1 / Math.max(1e-4, b.body.mass || 1) : 0
        const invSum = invMassA + invMassB
        if (invSum > 0) {
          // Positional separation
          const sepA = hit.penetration * (invMassA / invSum)
          const sepB = hit.penetration * (invMassB / invSum)
          if (aMovable) {
            a.node.position.x -= hit.nx * sepA
            a.node.position.y -= hit.ny * sepA
          }
          if (bMovable) {
            b.node.position.x += hit.nx * sepB
            b.node.position.y += hit.ny * sepB
          }
          // Relative velocity along normal (B relative to A)
          const rvx = b.body.velocity.dx - a.body.velocity.dx
          const rvy = b.body.velocity.dy - a.body.velocity.dy
          const vn = rvx * hit.nx + rvy * hit.ny
          if (vn < 0) {
            const e = Math.max(a.body.restitution ?? 0.2, b.body.restitution ?? 0.2)
            const jImp = -(1 + e) * vn / invSum
            impulseMag = Math.abs(jImp)
            if (aMovable) {
              a.body.velocity.dx -= jImp * invMassA * hit.nx
              a.body.velocity.dy -= jImp * invMassA * hit.ny
            }
            if (bMovable) {
              b.body.velocity.dx += jImp * invMassB * hit.nx
              b.body.velocity.dy += jImp * invMassB * hit.ny
            }
            // Tangential friction
            const tx = -hit.ny, ty = hit.nx
            const vt = rvx * tx + rvy * ty
            const mu = Math.sqrt(Math.max(0, (a.body.friction ?? 0.2) * (b.body.friction ?? 0.2)))
            const jt = clamp(-vt / invSum, -jImp * mu, jImp * mu)
            if (aMovable) {
              a.body.velocity.dx -= jt * invMassA * tx
              a.body.velocity.dy -= jt * invMassA * ty
            }
            if (bMovable) {
              b.body.velocity.dx += jt * invMassB * tx
              b.body.velocity.dy += jt * invMassB * ty
            }
          }
        }
      }

      if (shouldContact) {
        const key = a.bodyPtr < b.bodyPtr ? `${a.bodyPtr}:${b.bodyPtr}` : `${b.bodyPtr}:${a.bodyPtr}`
        const info = {
          bodyA: a.bodyPtr,
          bodyB: b.bodyPtr,
          contactPoint: hit.point,
          contactNormal: { dx: hit.nx, dy: hit.ny },
          collisionImpulse: impulseMag,
        }
        currentContacts.set(key, info)
        if (!world.activeContacts.has(key)) {
          begunContacts.push(info)
        }
      }
    }
  }

  const endedKeys = []
  for (const key of world.activeContacts) {
    if (!currentContacts.has(key)) endedKeys.push(key)
  }
  world.activeContacts = new Set(currentContacts.keys())

  // 4. Deliver contact delegate callbacks
  const delegate = world.contactDelegate
  if (delegate) {
    for (const c of begunContacts) {
      const contactPtr = g.object('SKPhysicsContact', c)
      invokeGuestMethod(g, delegate, 'didBeginContact:', contactPtr)
    }
    for (const key of endedKeys) {
      const [pA, pB] = key.split(':').map(Number)
      const contactPtr = g.object('SKPhysicsContact', {
        bodyA: pA,
        bodyB: pB,
        contactPoint: { x: 0, y: 0 },
        contactNormal: { dx: 0, dy: 0 },
        collisionImpulse: 0,
      })
      invokeGuestMethod(g, delegate, 'didEndContact:', contactPtr)
    }
  }
}

// --- Frame Loop Stepping ---
export function stepSpriteKit(g, dtSec) {
  const dt = Number.isFinite(dtSec) && dtSec >= 0 ? dtSec : (1 / 60)
  if (!g._skViews?.size) return 0
  let steppedViews = 0
  for (const viewPtr of [...g._skViews]) {
    const view = g.objects?.get(viewPtr)
    if (!view || view.paused || !view.scene) continue
    const scenePtr = view.scene
    const scene = g.objects?.get(scenePtr)
    if (!scene || scene.paused) continue
    steppedViews++
    scene.currentTime = (scene.currentTime || 0) + dt

    // 1. Scene update:
    invokeGuestMethodDouble(g, scenePtr, 'update:', scene.currentTime)
    if (scene.delegate) {
      invokeGuestMethodDouble(g, scene.delegate, 'update:forScene:', scene.currentTime, scenePtr)
    }

    // 2. Evaluate SKActions
    stepNodeActionsRecursive(g, scenePtr, dt)

    // 3. didEvaluateActions
    invokeGuestMethod(g, scenePtr, 'didEvaluateActions')
    if (scene.delegate) {
      invokeGuestMethod(g, scene.delegate, 'didEvaluateActionsForScene:', scenePtr)
    }

    // 4. Simulate Physics
    simulatePhysicsStep(g, scenePtr, scene, dt)

    // 5. didSimulatePhysics
    invokeGuestMethod(g, scenePtr, 'didSimulatePhysics')
    if (scene.delegate) {
      invokeGuestMethod(g, scene.delegate, 'didSimulatePhysicsForScene:', scenePtr)
    }

    // 6. didApplyConstraints & didFinishUpdate
    invokeGuestMethod(g, scenePtr, 'didApplyConstraints')
    invokeGuestMethod(g, scenePtr, 'didFinishUpdate')

    g.dirty = true
  }
  return steppedViews
}

// --- View <-> Scene Mapping ---
function computeSceneProjection(view, scene) {
  const vf = view?.frame || { x: 0, y: 0, width: scene.size?.width || 390, height: scene.size?.height || 844 }
  const vx = vf.x || 0, vy = vf.y || 0
  const vw = vf.width || scene.size?.width || 390
  const vh = vf.height || scene.size?.height || 844
  const sw = scene.size?.width || vw || 1
  const sh = scene.size?.height || vh || 1
  const mode = scene.scaleMode ?? 0
  let scaleX = vw / sw, scaleY = vh / sh, offsetX = 0, offsetY = 0
  if (mode === 1) { // AspectFill
    const s = Math.max(vw / sw, vh / sh)
    scaleX = scaleY = s
    offsetX = (vw - sw * s) / 2
    offsetY = (vh - sh * s) / 2
  } else if (mode === 2) { // AspectFit
    const s = Math.min(vw / sw, vh / sh)
    scaleX = scaleY = s
    offsetX = (vw - sw * s) / 2
    offsetY = (vh - sh * s) / 2
  }
  const ax = scene.anchorPoint?.x ?? 0
  const ay = scene.anchorPoint?.y ?? 0
  return { vx, vy, vw, vh, sw, sh, scaleX, scaleY, offsetX, offsetY, ax, ay }
}

function viewPointToScenePoint(proj, x, y) {
  const lx = x - proj.offsetX
  const ly = y - proj.offsetY
  return {
    x: (lx / (proj.scaleX || 1)) - proj.ax * proj.sw,
    y: (proj.sh - (ly / (proj.scaleY || 1))) - proj.ay * proj.sh,
  }
}

function scenePointToViewPoint(proj, sx, sy) {
  return {
    x: proj.offsetX + (sx + proj.ax * proj.sw) * proj.scaleX,
    y: proj.offsetY + (proj.sh - (sy + proj.ay * proj.sh)) * proj.scaleY,
  }
}

// --- Touch Dispatch ---
const TOUCH_PHASE_MAP = {
  began: { code: 0, selector: 'touchesBegan:withEvent:' },
  moved: { code: 1, selector: 'touchesMoved:withEvent:' },
  ended: { code: 3, selector: 'touchesEnded:withEvent:' },
  cancelled: { code: 4, selector: 'touchesCancelled:withEvent:' },
  0: { code: 0, selector: 'touchesBegan:withEvent:' },
  1: { code: 1, selector: 'touchesMoved:withEvent:' },
  3: { code: 3, selector: 'touchesEnded:withEvent:' },
  4: { code: 4, selector: 'touchesCancelled:withEvent:' },
}

export function dispatchSpriteKitTouch(g, skView, phase, x, y) {
  const view = g.objects?.get(skView)
  if (!view || !view.scene) return null
  const scenePtr = view.scene
  const scene = g.objects?.get(scenePtr)
  if (!scene) return null

  const entry = TOUCH_PHASE_MAP[phase] || TOUCH_PHASE_MAP.began
  const proj = computeSceneProjection(view, scene)
  const scenePt = viewPointToScenePoint(proj, x, y)
  const prevViewPos = view._lastTouchViewPos || { x, y }
  const prevScenePos = view._lastTouchScenePos || scenePt
  view._lastTouchViewPos = { x, y }
  view._lastTouchScenePos = scenePt
  if (entry.code === 3 || entry.code === 4) {
    view._lastTouchViewPos = null
    view._lastTouchScenePos = null
  }

  const touchPtr = g.object('UITouch', {
    view: skView,
    scene: scenePtr,
    viewPos: { x, y },
    prevViewPos,
    scenePos: scenePt,
    prevScenePos,
    phase: entry.code,
    tapCount: 1,
    timestamp: scene.currentTime || 0,
  })
  const touchesPtr = g.object('NSSet', [touchPtr])
  g.objects.get(touchesPtr).isSKTouchSet = true
  const eventPtr = g.object('UIEvent', { type: 0, timestamp: scene.currentTime || 0, touches: [touchPtr] })

  // Check for an interactive descendant hit at scenePt first, then fall back to scene
  let deliveredTo = 0
  const hitNodes = collectNodesAtWorldPoint(g, scenePtr, scenePt.x, scenePt.y)
  for (const nodePtr of hitNodes) {
    if (nodePtr === scenePtr) continue
    const nodeRec = g.objects?.get(nodePtr)
    if (nodeRec?.userInteractionEnabled) {
      const res = invokeGuestMethod(g, nodePtr, entry.selector, touchesPtr, eventPtr)
      if (res.found) {
        deliveredTo = nodePtr
        break
      }
    }
  }
  if (!deliveredTo) {
    invokeGuestMethod(g, scenePtr, entry.selector, touchesPtr, eventPtr)
    deliveredTo = scenePtr
  }

  g.dirty = true
  return {
    touch: touchPtr,
    touches: touchesPtr,
    event: eventPtr,
    scenePoint: scenePt,
    deliveredTo,
  }
}

// --- Scene Emitter (SpriteKit Scene Graph -> UIKit/Canvas Elements) ---
export function emitSpriteKitScene(g, skView) {
  const view = g.objects?.get(skView)
  if (!view || !view.scene) return []
  const scenePtr = view.scene
  const scene = g.objects?.get(scenePtr)
  if (!scene || scene.hidden) return []

  const proj = computeSceneProjection(view, scene)
  const elements = []

  const sceneBg = resolveColor(g, scene.backgroundColorRef)
  const sceneAlpha = clamp(scene.alpha ?? 1, 0, 1)
  if (sceneBg && sceneAlpha > 0) {
    const bgEl = {
      kind: 'uikit',
      nodeKind: 'scene',
      bounds: { x: proj.vx, y: proj.vy, width: proj.vw, height: proj.vh },
      background: sceneBg,
      opacity: sceneAlpha,
    }
    if (scene.name) bgEl.name = scene.name
    elements.push(bgEl)
  }

  // Traverse scene graph collecting all renderable nodes with accumulated transforms
  const collected = []
  let order = 0
  const walk = (nodePtr, pxf) => {
    const rec = g.objects?.get(nodePtr)
    if (!rec || rec.hidden) return
    const px = rec.position?.x || 0
    const py = rec.position?.y || 0
    const cos = Math.cos(pxf.rot), sin = Math.sin(pxf.rot)
    const xf = {
      x: pxf.x + (px * pxf.sx * cos - py * pxf.sy * sin),
      y: pxf.y + (px * pxf.sx * sin + py * pxf.sy * cos),
      sx: pxf.sx * (rec.xScale ?? 1),
      sy: pxf.sy * (rec.yScale ?? 1),
      rot: pxf.rot + (rec.zRotation ?? 0),
      alpha: pxf.alpha * (rec.alpha ?? 1),
      z: pxf.z + (rec.zPosition ?? 0),
    }
    if (xf.alpha <= 0) return

    const idx = order++
    const kind = rec.skKind || 'SKNode'
    if (kind === 'SKSpriteNode' || kind === 'SKLabelNode' || kind === 'SKShapeNode') {
      collected.push({ ptr: nodePtr, rec, kind, xf, idx })
    }

    if (rec.children?.length) {
      for (const childPtr of rec.children) {
        walk(childPtr, xf)
      }
    }
  }

  const rootXf = { x: 0, y: 0, sx: 1, sy: 1, rot: 0, alpha: sceneAlpha, z: scene.zPosition ?? 0 }
  if (scene.children?.length) {
    for (const childPtr of scene.children) walk(childPtr, rootXf)
  }

  // Sort back-to-front by zPosition (stable by tree traversal order)
  collected.sort((a, b) => (a.xf.z - b.xf.z) || (a.idx - b.idx))

  for (const item of collected) {
    const { ptr, rec, kind, xf } = item
    const local = getNodeLocalRect(g, rec)
    const absSx = Math.abs(xf.sx)
    const absSy = Math.abs(xf.sy)
    const skLeft = xf.x + local.x * absSx
    const skBottom = xf.y + local.y * absSy
    const skW = local.width * absSx
    const skH = local.height * absSy
    const skTop = skBottom + skH

    const bounds = {
      x: proj.vx + proj.offsetX + (skLeft + proj.ax * proj.sw) * proj.scaleX,
      y: proj.vy + proj.offsetY + (proj.sh - (skTop + proj.ay * proj.sh)) * proj.scaleY,
      width: skW * proj.scaleX,
      height: skH * proj.scaleY,
    }

    const el = {
      kind: 'uikit',
      nodeKind: kind === 'SKSpriteNode' ? 'sprite' : (kind === 'SKLabelNode' ? 'label' : 'shape'),
      node: ptr,
      bounds,
      opacity: clamp(xf.alpha, 0, 1),
      zPosition: xf.z,
    }
    if (rec.name) el.name = rec.name
    if (xf.rot) el.rotation = xf.rot

    if (kind === 'SKSpriteNode') {
      const bg = resolveColor(g, rec.colorRef)
      if (bg) el.background = bg
      if (rec.textureRef) {
        const tex = g.objects?.get(rec.textureRef)?.value
        if (tex?.imageNamed) el.texture = tex.imageNamed
      }
    } else if (kind === 'SKLabelNode') {
      el.text = rec.text || ''
      el.color = resolveColor(g, rec.fontColorRef) || '#ffffff'
      el.font = {
        name: rec.fontName || 'HelveticaNeue',
        size: (rec.fontSize || 32) * absSy * proj.scaleY,
      }
      el.align = rec.horizontalAlignmentMode === 1 ? 'left' : (rec.horizontalAlignmentMode === 2 ? 'right' : 'center')
    } else if (kind === 'SKShapeNode') {
      el.shape = rec.shapeKind || 'rect'
      const fill = resolveColor(g, rec.fillColorRef)
      if (fill) el.background = fill
      const stroke = resolveColor(g, rec.strokeColorRef)
      if (stroke) el.borderColor = stroke
      if (rec.lineWidth > 0) el.borderWidth = rec.lineWidth
      if (rec.shapeKind === 'circle') {
        el.cornerRadius = Math.min(bounds.width, bounds.height) / 2
      } else if (rec.cornerRadius > 0) {
        el.cornerRadius = rec.cornerRadius * Math.min(absSx * proj.scaleX, absSy * proj.scaleY)
      }
    }

    elements.push(el)
  }

  return elements
}

// --- C Imports ---
export function spriteKitImport(g, name) {
  switch (name) {
    case '_CGVectorMake': {
      // dx in D0, dy in D1 -> returned in D0, D1 (pass-through)
      g.double(0, g.double(0))
      g.double(1, g.double(1))
      return true
    }
    default:
      return false
  }
}

// --- Class Message Handlers ---
function handleSKViewMessage(g, obj, rec, selector) {
  if (selector === 'alloc') {
    const ptr = allocateSKObject(g, obj, 'SKView')
    ensureSKView(g, ptr)
    g.ret(ptr)
    return true
  }
  if (!rec) return false
  ensureSKView(g, obj)

  switch (selector) {
    case 'init':
      g.ret(obj)
      return true
    case 'initWithFrame:': {
      rec.frame = { x: g.double(0), y: g.double(1), width: g.double(2), height: g.double(3) }
      g.ret(obj)
      return true
    }
    case 'frame': {
      const f = rec.frame || { x: 0, y: 0, width: 0, height: 0 }
      g.double(0, f.x); g.double(1, f.y); g.double(2, f.width); g.double(3, f.height)
      return true
    }
    case 'setFrame:':
      rec.frame = { x: g.double(0), y: g.double(1), width: g.double(2), height: g.double(3) }
      g.dirty = true
      return true
    case 'bounds': {
      const f = rec.frame || { width: 0, height: 0 }
      g.double(0, 0); g.double(1, 0); g.double(2, f.width); g.double(3, f.height)
      return true
    }
    case 'presentScene:':
    case 'presentScene:transition:': {
      const prevScenePtr = rec.scene
      if (prevScenePtr && prevScenePtr !== g.x(2)) {
        invokeGuestMethod(g, prevScenePtr, 'willMoveFromView:', obj)
        const prevScene = g.objects?.get(prevScenePtr)
        if (prevScene) prevScene.view = 0
      }
      const scenePtr = g.x(2)
      rec.scene = scenePtr
      if (scenePtr) {
        const sceneRec = ensureNode(g, scenePtr, 'SKScene')
        if (sceneRec) {
          sceneRec.view = obj
          if (sceneRec.scaleMode === 3 && rec.frame?.width > 0 && rec.frame?.height > 0) {
            sceneRec.size = { width: rec.frame.width, height: rec.frame.height }
          }
          invokeGuestMethod(g, scenePtr, 'didMoveToView:', obj)
        }
      }
      g.dirty = true
      return true
    }
    case 'scene':
      g.ret(rec.scene || 0)
      return true
    case 'paused':
    case 'isPaused':
      g.ret(rec.paused ? 1 : 0)
      return true
    case 'setPaused:':
      rec.paused = g.x(2) !== 0
      return true
    case 'preferredFramesPerSecond':
      g.ret(rec.preferredFramesPerSecond ?? 60)
      return true
    case 'setPreferredFramesPerSecond:':
      rec.preferredFramesPerSecond = Math.max(1, signedInt(g.reg(2)))
      return true
    case 'showsFPS':
      g.ret(rec.showsFPS ? 1 : 0)
      return true
    case 'setShowsFPS:':
      rec.showsFPS = g.x(2) !== 0
      return true
    case 'showsNodeCount':
      g.ret(rec.showsNodeCount ? 1 : 0)
      return true
    case 'setShowsNodeCount:':
      rec.showsNodeCount = g.x(2) !== 0
      return true
    case 'showsDrawCount':
      g.ret(rec.showsDrawCount ? 1 : 0)
      return true
    case 'setShowsDrawCount:':
      rec.showsDrawCount = g.x(2) !== 0
      return true
    case 'showsPhysics':
      g.ret(rec.showsPhysics ? 1 : 0)
      return true
    case 'setShowsPhysics:':
      rec.showsPhysics = g.x(2) !== 0
      return true
    case 'ignoresSiblingOrder':
      g.ret(rec.ignoresSiblingOrder ? 1 : 0)
      return true
    case 'setIgnoresSiblingOrder:':
      rec.ignoresSiblingOrder = g.x(2) !== 0
      return true
    case 'convertPoint:toScene:': {
      const px = g.double(0), py = g.double(1)
      const scenePtr = g.x(2) || rec.scene
      const sceneRec = g.objects?.get(scenePtr)
      if (sceneRec) {
        const pt = viewPointToScenePoint(computeSceneProjection(rec, sceneRec), px, py)
        g.double(0, pt.x); g.double(1, pt.y)
      }
      return true
    }
    case 'convertPoint:fromScene:': {
      const sx = g.double(0), sy = g.double(1)
      const scenePtr = g.x(2) || rec.scene
      const sceneRec = g.objects?.get(scenePtr)
      if (sceneRec) {
        const pt = scenePointToViewPoint(computeSceneProjection(rec, sceneRec), sx, sy)
        g.double(0, pt.x); g.double(1, pt.y)
      }
      return true
    }
    default:
      return false
  }
}

function handleSKTextureMessage(g, obj, rec, selector) {
  if (selector === 'textureWithImageNamed:') {
    const name = readString(g, g.x(2))
    let width = 64, height = 64
    if (g.bundleResources?.read) {
      try {
        const raw = g.bundleResources.read(name)
        if (raw instanceof Uint8Array && raw.length >= 24 && raw[0] === 0x89 && raw[1] === 0x50) {
          const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
          width = dv.getUint32(16, false) || width
          height = dv.getUint32(20, false) || height
        }
      } catch {}
    }
    g.ret(g.object('SKTexture', { imageNamed: name, size: { width, height }, filteringMode: 1 }))
    return true
  }
  if (selector === 'textureWithImage:') {
    const img = g.objects?.get(g.x(2))?.value
    const width = img?.width || 64
    const height = img?.height || 64
    g.ret(g.object('SKTexture', { imageRef: g.x(2), size: { width, height }, filteringMode: 1 }))
    return true
  }
  if (!rec?.value) return false
  switch (selector) {
    case 'size':
      g.double(0, rec.value.size?.width ?? 0)
      g.double(1, rec.value.size?.height ?? 0)
      return true
    case 'filteringMode':
      g.ret(rec.value.filteringMode ?? 1)
      return true
    case 'setFilteringMode:':
      rec.value.filteringMode = g.x(2)
      return true
    default:
      return false
  }
}

function makeAction(g, spec) {
  return g.object('SKAction', { timingMode: 0, speed: 1, ...spec })
}

function reverseActionSpec(g, spec) {
  if (!spec) return null
  switch (spec.type) {
    case 'moveBy': return { ...spec, dx: -spec.dx, dy: -spec.dy }
    case 'rotateBy': return { ...spec, angle: -spec.angle }
    case 'scaleBy': return { ...spec, fx: spec.fx ? 1 / spec.fx : 1, fy: spec.fy ? 1 / spec.fy : 1 }
    case 'fadeBy': return { ...spec, delta: -spec.delta }
    case 'fadeTo': return { ...spec, alpha: spec.alpha === 0 ? 1 : (spec.alpha === 1 ? 0 : spec.alpha) }
    case 'sequence': {
      const rev = (spec.actions || []).slice().reverse().map(p => {
        const r = reverseActionSpec(g, g.objects?.get(p)?.value)
        return r ? makeAction(g, r) : p
      })
      return { ...spec, actions: rev }
    }
    case 'group': {
      const rev = (spec.actions || []).map(p => {
        const r = reverseActionSpec(g, g.objects?.get(p)?.value)
        return r ? makeAction(g, r) : p
      })
      return { ...spec, actions: rev }
    }
    default: return { ...spec }
  }
}

function handleSKActionMessage(g, obj, rec, selector) {
  switch (selector) {
    case 'moveTo:duration:':
      g.ret(makeAction(g, { type: 'moveTo', x: g.double(0), y: g.double(1), duration: Math.max(0, g.double(2)) }))
      return true
    case 'moveToX:duration:':
      g.ret(makeAction(g, { type: 'moveToX', x: g.double(0), duration: Math.max(0, g.double(1)) }))
      return true
    case 'moveToY:duration:':
      g.ret(makeAction(g, { type: 'moveToY', y: g.double(0), duration: Math.max(0, g.double(1)) }))
      return true
    case 'moveByX:y:duration:':
    case 'moveBy:duration:':
      g.ret(makeAction(g, { type: 'moveBy', dx: g.double(0), dy: g.double(1), duration: Math.max(0, g.double(2)) }))
      return true
    case 'scaleTo:duration:': {
      const s = g.double(0)
      g.ret(makeAction(g, { type: 'scaleTo', sx: s, sy: s, duration: Math.max(0, g.double(1)) }))
      return true
    }
    case 'scaleXTo:y:duration:':
      g.ret(makeAction(g, { type: 'scaleTo', sx: g.double(0), sy: g.double(1), duration: Math.max(0, g.double(2)) }))
      return true
    case 'scaleXTo:duration:':
      g.ret(makeAction(g, { type: 'scaleXTo', sx: g.double(0), duration: Math.max(0, g.double(1)) }))
      return true
    case 'scaleYTo:duration:':
      g.ret(makeAction(g, { type: 'scaleYTo', sy: g.double(0), duration: Math.max(0, g.double(1)) }))
      return true
    case 'scaleBy:duration:': {
      const f = g.double(0)
      g.ret(makeAction(g, { type: 'scaleBy', fx: f, fy: f, duration: Math.max(0, g.double(1)) }))
      return true
    }
    case 'scaleXBy:y:duration:':
      g.ret(makeAction(g, { type: 'scaleBy', fx: g.double(0), fy: g.double(1), duration: Math.max(0, g.double(2)) }))
      return true
    case 'rotateByAngle:duration:':
      g.ret(makeAction(g, { type: 'rotateBy', angle: g.double(0), duration: Math.max(0, g.double(1)) }))
      return true
    case 'rotateToAngle:duration:':
      g.ret(makeAction(g, { type: 'rotateTo', angle: g.double(0), duration: Math.max(0, g.double(1)), shortestUnitArc: false }))
      return true
    case 'rotateToAngle:duration:shortestUnitArc:':
      g.ret(makeAction(g, { type: 'rotateTo', angle: g.double(0), duration: Math.max(0, g.double(1)), shortestUnitArc: g.x(2) !== 0 }))
      return true
    case 'fadeInWithDuration:':
      g.ret(makeAction(g, { type: 'fadeTo', alpha: 1, duration: Math.max(0, g.double(0)) }))
      return true
    case 'fadeOutWithDuration:':
      g.ret(makeAction(g, { type: 'fadeTo', alpha: 0, duration: Math.max(0, g.double(0)) }))
      return true
    case 'fadeAlphaTo:duration:':
      g.ret(makeAction(g, { type: 'fadeTo', alpha: clamp(g.double(0), 0, 1), duration: Math.max(0, g.double(1)) }))
      return true
    case 'fadeAlphaBy:duration:':
      g.ret(makeAction(g, { type: 'fadeBy', delta: g.double(0), duration: Math.max(0, g.double(1)) }))
      return true
    case 'waitForDuration:':
    case 'waitForDuration:withRange:':
      g.ret(makeAction(g, { type: 'wait', duration: Math.max(0, g.double(0)) }))
      return true
    case 'removeFromParent':
      g.ret(makeAction(g, { type: 'removeFromParent', duration: 0 }))
      return true
    case 'hide':
      g.ret(makeAction(g, { type: 'hide', duration: 0 }))
      return true
    case 'unhide':
      g.ret(makeAction(g, { type: 'unhide', duration: 0 }))
      return true
    case 'sequence:': {
      const actions = readArray(g, g.x(2)).slice()
      const totalDur = actions.reduce((sum, p) => sum + (g.objects?.get(p)?.value?.duration || 0), 0)
      g.ret(makeAction(g, { type: 'sequence', actions, duration: totalDur }))
      return true
    }
    case 'group:': {
      const actions = readArray(g, g.x(2)).slice()
      const maxDur = actions.reduce((m, p) => Math.max(m, g.objects?.get(p)?.value?.duration || 0), 0)
      g.ret(makeAction(g, { type: 'group', actions, duration: maxDur }))
      return true
    }
    case 'repeatAction:count:': {
      const action = g.x(2), count = Math.max(0, signedInt(g.reg(3)))
      const childDur = g.objects?.get(action)?.value?.duration || 0
      g.ret(makeAction(g, { type: 'repeat', action, count, forever: false, duration: childDur * count }))
      return true
    }
    case 'repeatActionForever:': {
      const action = g.x(2)
      g.ret(makeAction(g, { type: 'repeat', action, count: Infinity, forever: true, duration: Infinity }))
      return true
    }
    case 'runBlock:':
    case 'runBlock:queue:': {
      const block = retainBlock(g, g.x(2))
      g.ret(makeAction(g, { type: 'runBlock', block, duration: 0 }))
      return true
    }
    case 'playSoundFileNamed:waitForCompletion:': {
      const file = readString(g, g.x(2))
      const waitForCompletion = g.x(3) !== 0
      g.ret(makeAction(g, { type: 'playSound', file, waitForCompletion, duration: 0 }))
      return true
    }
    // Instance properties on SKAction
    case 'duration':
      g.double(0, rec?.value?.duration ?? 0)
      return true
    case 'setDuration:':
      if (rec?.value) rec.value.duration = Math.max(0, g.double(0))
      return true
    case 'timingMode':
      g.ret(rec?.value?.timingMode ?? 0)
      return true
    case 'setTimingMode:':
      if (rec?.value) rec.value.timingMode = g.x(2)
      return true
    case 'speed':
      g.double(0, rec?.value?.speed ?? 1)
      return true
    case 'setSpeed:':
      if (rec?.value) rec.value.speed = g.double(0)
      return true
    case 'reversedAction': {
      const rev = reverseActionSpec(g, rec?.value)
      g.ret(rev ? makeAction(g, rev) : 0)
      return true
    }
    default:
      return false
  }
}

function makePhysicsBody(g, shapeProps) {
  return g.object('SKPhysicsBody', {
    dynamic: true,
    affectedByGravity: true,
    allowsRotation: true,
    pinned: false,
    velocity: { dx: 0, dy: 0 },
    angularVelocity: 0,
    force: { dx: 0, dy: 0 },
    torque: 0,
    restitution: 0.2,
    friction: 0.2,
    linearDamping: 0.1,
    angularDamping: 0.1,
    mass: 1.0,
    density: 1.0,
    categoryBitMask: 0xffffffff,
    collisionBitMask: 0xffffffff,
    contactTestBitMask: 0,
    fieldBitMask: 0xffffffff,
    usesPreciseCollisionDetection: false,
    node: 0,
    center: { x: 0, y: 0 },
    ...shapeProps,
  })
}

function handleSKPhysicsBodyMessage(g, obj, rec, selector) {
  switch (selector) {
    case 'bodyWithCircleOfRadius:': {
      const r = Math.max(0, g.double(0))
      g.ret(makePhysicsBody(g, { shape: 'circle', radius: r, center: { x: 0, y: 0 } }))
      return true
    }
    case 'bodyWithCircleOfRadius:center:': {
      const r = Math.max(0, g.double(0))
      const cx = g.double(1), cy = g.double(2)
      g.ret(makePhysicsBody(g, { shape: 'circle', radius: r, center: { x: cx, y: cy } }))
      return true
    }
    case 'bodyWithRectangleOfSize:': {
      const w = Math.max(0, g.double(0)), h = Math.max(0, g.double(1))
      g.ret(makePhysicsBody(g, { shape: 'rect', size: { width: w, height: h }, center: { x: 0, y: 0 } }))
      return true
    }
    case 'bodyWithRectangleOfSize:center:': {
      const w = Math.max(0, g.double(0)), h = Math.max(0, g.double(1))
      const cx = g.double(2), cy = g.double(3)
      g.ret(makePhysicsBody(g, { shape: 'rect', size: { width: w, height: h }, center: { x: cx, y: cy } }))
      return true
    }
    case 'bodyWithEdgeLoopFromRect:': {
      const edgeRect = { x: g.double(0), y: g.double(1), width: g.double(2), height: g.double(3) }
      g.ret(makePhysicsBody(g, { shape: 'edgeLoop', edgeRect, dynamic: false, affectedByGravity: false }))
      return true
    }
  }

  const b = rec?.value
  if (!b) return false

  switch (selector) {
    case 'dynamic':
    case 'isDynamic':
      g.ret(b.dynamic ? 1 : 0)
      return true
    case 'setDynamic:':
      b.dynamic = g.x(2) !== 0
      return true
    case 'affectedByGravity':
      g.ret(b.affectedByGravity ? 1 : 0)
      return true
    case 'setAffectedByGravity:':
      b.affectedByGravity = g.x(2) !== 0
      return true
    case 'allowsRotation':
      g.ret(b.allowsRotation ? 1 : 0)
      return true
    case 'setAllowsRotation:':
      b.allowsRotation = g.x(2) !== 0
      return true
    case 'pinned':
    case 'isPinned':
      g.ret(b.pinned ? 1 : 0)
      return true
    case 'setPinned:':
      b.pinned = g.x(2) !== 0
      return true
    case 'velocity':
      g.double(0, b.velocity.dx)
      g.double(1, b.velocity.dy)
      return true
    case 'setVelocity:':
      b.velocity = { dx: g.double(0), dy: g.double(1) }
      return true
    case 'angularVelocity':
      g.double(0, b.angularVelocity)
      return true
    case 'setAngularVelocity:':
      b.angularVelocity = g.double(0)
      return true
    case 'restitution':
      g.double(0, b.restitution)
      return true
    case 'setRestitution:':
      b.restitution = clamp(g.double(0), 0, 1)
      return true
    case 'friction':
      g.double(0, b.friction)
      return true
    case 'setFriction:':
      b.friction = clamp(g.double(0), 0, 1)
      return true
    case 'linearDamping':
      g.double(0, b.linearDamping)
      return true
    case 'setLinearDamping:':
      b.linearDamping = Math.max(0, g.double(0))
      return true
    case 'angularDamping':
      g.double(0, b.angularDamping)
      return true
    case 'setAngularDamping:':
      b.angularDamping = Math.max(0, g.double(0))
      return true
    case 'mass':
      g.double(0, b.mass)
      return true
    case 'setMass:':
      b.mass = Math.max(1e-4, g.double(0))
      return true
    case 'density':
      g.double(0, b.density)
      return true
    case 'setDensity:':
      b.density = Math.max(1e-4, g.double(0))
      return true
    case 'categoryBitMask':
      g.ret(b.categoryBitMask >>> 0)
      return true
    case 'setCategoryBitMask:':
      b.categoryBitMask = g.x(2) >>> 0
      return true
    case 'contactTestBitMask':
      g.ret(b.contactTestBitMask >>> 0)
      return true
    case 'setContactTestBitMask:':
      b.contactTestBitMask = g.x(2) >>> 0
      return true
    case 'collisionBitMask':
      g.ret(b.collisionBitMask >>> 0)
      return true
    case 'setCollisionBitMask:':
      b.collisionBitMask = g.x(2) >>> 0
      return true
    case 'fieldBitMask':
      g.ret(b.fieldBitMask >>> 0)
      return true
    case 'setFieldBitMask:':
      b.fieldBitMask = g.x(2) >>> 0
      return true
    case 'usesPreciseCollisionDetection':
      g.ret(b.usesPreciseCollisionDetection ? 1 : 0)
      return true
    case 'setUsesPreciseCollisionDetection:':
      b.usesPreciseCollisionDetection = g.x(2) !== 0
      return true
    case 'node':
      g.ret(b.node || 0)
      return true
    case 'applyImpulse:':
    case 'applyImpulse:atPoint:': {
      const ix = g.double(0), iy = g.double(1)
      const invM = 1 / Math.max(1e-4, b.mass || 1)
      b.velocity.dx += ix * invM
      b.velocity.dy += iy * invM
      return true
    }
    case 'applyForce:':
    case 'applyForce:atPoint:': {
      b.force.dx += g.double(0)
      b.force.dy += g.double(1)
      return true
    }
    case 'applyAngularImpulse:': {
      const invM = 1 / Math.max(1e-4, b.mass || 1)
      b.angularVelocity += g.double(0) * invM
      return true
    }
    case 'applyTorque:':
      b.torque += g.double(0)
      return true
    default:
      return false
  }
}

function handleSKPhysicsWorldMessage(g, obj, rec, selector) {
  const w = rec?.value
  if (!w) return false
  switch (selector) {
    case 'gravity':
      g.double(0, w.gravity.dx)
      g.double(1, w.gravity.dy)
      return true
    case 'setGravity:':
      w.gravity = { dx: g.double(0), dy: g.double(1) }
      return true
    case 'speed':
      g.double(0, w.speed ?? 1)
      return true
    case 'setSpeed:':
      w.speed = Math.max(0, g.double(0))
      return true
    case 'contactDelegate':
      g.ret(w.contactDelegate || 0)
      return true
    case 'setContactDelegate:':
      w.contactDelegate = g.x(2)
      return true
    default:
      return false
  }
}

function handleSKPhysicsContactMessage(g, obj, rec, selector) {
  const c = rec?.value
  if (!c) return false
  switch (selector) {
    case 'bodyA':
      g.ret(c.bodyA || 0)
      return true
    case 'bodyB':
      g.ret(c.bodyB || 0)
      return true
    case 'contactPoint':
      g.double(0, c.contactPoint?.x ?? 0)
      g.double(1, c.contactPoint?.y ?? 0)
      return true
    case 'contactNormal':
      g.double(0, c.contactNormal?.dx ?? 0)
      g.double(1, c.contactNormal?.dy ?? 0)
      return true
    case 'collisionImpulse':
      g.double(0, c.collisionImpulse ?? 0)
      return true
    default:
      return false
  }
}

function handleSKTransitionMessage(g, selector) {
  switch (selector) {
    case 'fadeWithDuration:':
    case 'crossFadeWithDuration:':
    case 'doorsOpenHorizontalWithDuration:':
    case 'doorsOpenVerticalWithDuration:':
    case 'doorsCloseHorizontalWithDuration:':
    case 'doorsCloseVerticalWithDuration:':
    case 'flipHorizontalWithDuration:':
    case 'flipVerticalWithDuration:':
      g.ret(g.object('SKTransition', { kind: selector, duration: Math.max(0, g.double(0)) }))
      return true
    case 'pushWithDirection:duration:':
    case 'moveInWithDirection:duration:':
    case 'revealWithDirection:duration:':
      g.ret(g.object('SKTransition', { kind: selector, direction: g.x(2), duration: Math.max(0, g.double(0)) }))
      return true
    default:
      return false
  }
}

function handleSKNodeFamilyMessage(g, obj, rec, clsName, selector) {
  // Class factory / alloc methods
  if (selector === 'alloc') {
    const ptr = allocateSKObject(g, obj, clsName)
    ensureNode(g, ptr, clsName)
    g.ret(ptr)
    return true
  }
  if (selector === 'node') {
    const ptr = allocateSKObject(g, obj, clsName)
    ensureNode(g, ptr, clsName)
    g.ret(ptr)
    return true
  }

  // Subclass factory methods
  if (clsName === 'SKScene' && selector === 'sceneWithSize:') {
    const ptr = allocateSKObject(g, obj, 'SKScene')
    const r = ensureNode(g, ptr, 'SKScene')
    r.size = { width: g.double(0), height: g.double(1) }
    g.ret(ptr)
    return true
  }

  if (clsName === 'SKSpriteNode') {
    if (selector === 'spriteNodeWithColor:size:') {
      const ptr = allocateSKObject(g, obj, 'SKSpriteNode')
      const r = ensureNode(g, ptr, 'SKSpriteNode')
      r.colorRef = g.x(2)
      r.colorBlendFactor = 1.0
      r.size = { width: g.double(0), height: g.double(1) }
      g.ret(ptr)
      return true
    }
    if (selector === 'spriteNodeWithImageNamed:') {
      const ptr = allocateSKObject(g, obj, 'SKSpriteNode')
      const r = ensureNode(g, ptr, 'SKSpriteNode')
      const name = readString(g, g.x(2))
      const texPtr = g.object('SKTexture', { imageNamed: name, size: { width: 64, height: 64 }, filteringMode: 1 })
      r.textureRef = texPtr
      r.size = { width: 64, height: 64 }
      g.ret(ptr)
      return true
    }
    if (selector === 'spriteNodeWithTexture:') {
      const ptr = allocateSKObject(g, obj, 'SKSpriteNode')
      const r = ensureNode(g, ptr, 'SKSpriteNode')
      const texPtr = g.x(2)
      r.textureRef = texPtr
      const tex = g.objects?.get(texPtr)?.value
      r.size = tex?.size ? { ...tex.size } : { width: 0, height: 0 }
      g.ret(ptr)
      return true
    }
    if (selector === 'spriteNodeWithTexture:size:') {
      const ptr = allocateSKObject(g, obj, 'SKSpriteNode')
      const r = ensureNode(g, ptr, 'SKSpriteNode')
      r.textureRef = g.x(2)
      r.size = { width: g.double(0), height: g.double(1) }
      g.ret(ptr)
      return true
    }
    if (selector === 'spriteNodeWithTexture:color:size:') {
      const ptr = allocateSKObject(g, obj, 'SKSpriteNode')
      const r = ensureNode(g, ptr, 'SKSpriteNode')
      r.textureRef = g.x(2)
      r.colorRef = g.x(3)
      r.size = { width: g.double(0), height: g.double(1) }
      g.ret(ptr)
      return true
    }
  }

  if (clsName === 'SKLabelNode') {
    if (selector === 'labelNodeWithText:') {
      const ptr = allocateSKObject(g, obj, 'SKLabelNode')
      const r = ensureNode(g, ptr, 'SKLabelNode')
      r.textRef = g.x(2)
      r.text = readString(g, g.x(2))
      g.ret(ptr)
      return true
    }
    if (selector === 'labelNodeWithFontNamed:') {
      const ptr = allocateSKObject(g, obj, 'SKLabelNode')
      const r = ensureNode(g, ptr, 'SKLabelNode')
      r.fontNameRef = g.x(2)
      r.fontName = readString(g, g.x(2)) || 'HelveticaNeue'
      g.ret(ptr)
      return true
    }
  }

  if (clsName === 'SKShapeNode') {
    if (selector === 'shapeNodeWithRect:') {
      const ptr = allocateSKObject(g, obj, 'SKShapeNode')
      const r = ensureNode(g, ptr, 'SKShapeNode')
      r.shapeKind = 'rect'
      r.rect = { x: g.double(0), y: g.double(1), width: g.double(2), height: g.double(3) }
      r.cornerRadius = 0
      g.ret(ptr)
      return true
    }
    if (selector === 'shapeNodeWithRect:cornerRadius:') {
      const ptr = allocateSKObject(g, obj, 'SKShapeNode')
      const r = ensureNode(g, ptr, 'SKShapeNode')
      r.shapeKind = 'rect'
      r.rect = { x: g.double(0), y: g.double(1), width: g.double(2), height: g.double(3) }
      r.cornerRadius = Math.max(0, g.double(4))
      g.ret(ptr)
      return true
    }
    if (selector === 'shapeNodeWithRectOfSize:') {
      const ptr = allocateSKObject(g, obj, 'SKShapeNode')
      const r = ensureNode(g, ptr, 'SKShapeNode')
      const w = g.double(0), h = g.double(1)
      r.shapeKind = 'rect'
      r.rect = { x: -w / 2, y: -h / 2, width: w, height: h }
      r.cornerRadius = 0
      g.ret(ptr)
      return true
    }
    if (selector === 'shapeNodeWithRectOfSize:cornerRadius:') {
      const ptr = allocateSKObject(g, obj, 'SKShapeNode')
      const r = ensureNode(g, ptr, 'SKShapeNode')
      const w = g.double(0), h = g.double(1)
      r.shapeKind = 'rect'
      r.rect = { x: -w / 2, y: -h / 2, width: w, height: h }
      r.cornerRadius = Math.max(0, g.double(2))
      g.ret(ptr)
      return true
    }
    if (selector === 'shapeNodeWithCircleOfRadius:') {
      const ptr = allocateSKObject(g, obj, 'SKShapeNode')
      const r = ensureNode(g, ptr, 'SKShapeNode')
      const rad = Math.max(0, g.double(0))
      r.shapeKind = 'circle'
      r.radius = rad
      r.rect = { x: -rad, y: -rad, width: rad * 2, height: rad * 2 }
      r.cornerRadius = rad
      g.ret(ptr)
      return true
    }
  }

  if (!rec) return false
  ensureNode(g, obj, clsName)

  // Subclass-specific instance messages
  if (clsName === 'SKScene') {
    switch (selector) {
      case 'initWithSize:':
        rec.size = { width: g.double(0), height: g.double(1) }
        g.ret(obj)
        return true
      case 'size':
        g.double(0, rec.size?.width ?? 0)
        g.double(1, rec.size?.height ?? 0)
        return true
      case 'setSize:':
        rec.size = { width: g.double(0), height: g.double(1) }
        g.dirty = true
        return true
      case 'scaleMode':
        g.ret(rec.scaleMode ?? 0)
        return true
      case 'setScaleMode:':
        rec.scaleMode = g.x(2)
        g.dirty = true
        return true
      case 'backgroundColor':
        g.ret(rec.backgroundColorRef || 0)
        return true
      case 'setBackgroundColor:':
        rec.backgroundColorRef = g.x(2)
        g.dirty = true
        return true
      case 'anchorPoint':
        g.double(0, rec.anchorPoint?.x ?? 0)
        g.double(1, rec.anchorPoint?.y ?? 0)
        return true
      case 'setAnchorPoint:':
        rec.anchorPoint = { x: g.double(0), y: g.double(1) }
        g.dirty = true
        return true
      case 'physicsWorld':
        g.ret(ensurePhysicsWorld(g, rec))
        return true
      case 'view':
        g.ret(rec.view || 0)
        return true
      case 'camera':
        g.ret(rec.camera || 0)
        return true
      case 'setCamera:':
        rec.camera = g.x(2)
        return true
      case 'delegate':
        g.ret(rec.delegate || 0)
        return true
      case 'setDelegate:':
        rec.delegate = g.x(2)
        return true
      case 'didMoveToView:':
      case 'willMoveFromView:':
      case 'update:':
      case 'didEvaluateActions':
      case 'didSimulatePhysics':
      case 'didApplyConstraints':
      case 'didFinishUpdate':
      case 'touchesBegan:withEvent:':
      case 'touchesMoved:withEvent:':
      case 'touchesEnded:withEvent:':
      case 'touchesCancelled:withEvent:':
        return true
    }
  }

  if (clsName === 'SKSpriteNode') {
    switch (selector) {
      case 'initWithColor:size:':
        rec.colorRef = g.x(2)
        rec.colorBlendFactor = 1.0
        rec.size = { width: g.double(0), height: g.double(1) }
        g.ret(obj)
        return true
      case 'initWithImageNamed:': {
        const name = readString(g, g.x(2))
        rec.textureRef = g.object('SKTexture', { imageNamed: name, size: { width: 64, height: 64 }, filteringMode: 1 })
        rec.size = { width: 64, height: 64 }
        g.ret(obj)
        return true
      }
      case 'initWithTexture:': {
        rec.textureRef = g.x(2)
        const tex = g.objects?.get(rec.textureRef)?.value
        rec.size = tex?.size ? { ...tex.size } : { width: 0, height: 0 }
        g.ret(obj)
        return true
      }
      case 'initWithTexture:color:size:':
        rec.textureRef = g.x(2)
        rec.colorRef = g.x(3)
        rec.size = { width: g.double(0), height: g.double(1) }
        g.ret(obj)
        return true
      case 'color':
        g.ret(rec.colorRef || 0)
        return true
      case 'setColor:':
        rec.colorRef = g.x(2)
        g.dirty = true
        return true
      case 'size':
        g.double(0, rec.size?.width ?? 0)
        g.double(1, rec.size?.height ?? 0)
        return true
      case 'setSize:':
        rec.size = { width: g.double(0), height: g.double(1) }
        g.dirty = true
        return true
      case 'texture':
        g.ret(rec.textureRef || 0)
        return true
      case 'setTexture:':
        rec.textureRef = g.x(2)
        g.dirty = true
        return true
      case 'anchorPoint':
        g.double(0, rec.anchorPoint?.x ?? 0.5)
        g.double(1, rec.anchorPoint?.y ?? 0.5)
        return true
      case 'setAnchorPoint:':
        rec.anchorPoint = { x: g.double(0), y: g.double(1) }
        g.dirty = true
        return true
      case 'colorBlendFactor':
        g.double(0, rec.colorBlendFactor ?? 0)
        return true
      case 'setColorBlendFactor:':
        rec.colorBlendFactor = clamp(g.double(0), 0, 1)
        g.dirty = true
        return true
    }
  }

  if (clsName === 'SKLabelNode') {
    switch (selector) {
      case 'initWithFontNamed:':
        rec.fontNameRef = g.x(2)
        rec.fontName = readString(g, g.x(2)) || 'HelveticaNeue'
        g.ret(obj)
        return true
      case 'text':
        g.ret(rec.textRef || (rec.text ? g.object('NSString', rec.text) : 0))
        return true
      case 'setText:':
        rec.textRef = g.x(2)
        rec.text = readString(g, g.x(2))
        g.dirty = true
        return true
      case 'fontName':
        g.ret(rec.fontNameRef || g.object('NSString', rec.fontName || 'HelveticaNeue'))
        return true
      case 'setFontName:':
        rec.fontNameRef = g.x(2)
        rec.fontName = readString(g, g.x(2)) || 'HelveticaNeue'
        g.dirty = true
        return true
      case 'fontSize':
        g.double(0, rec.fontSize ?? 32)
        return true
      case 'setFontSize:':
        rec.fontSize = Math.max(1, g.double(0))
        g.dirty = true
        return true
      case 'fontColor':
        g.ret(rec.fontColorRef || 0)
        return true
      case 'setFontColor:':
        rec.fontColorRef = g.x(2)
        g.dirty = true
        return true
      case 'horizontalAlignmentMode':
        g.ret(rec.horizontalAlignmentMode ?? 0)
        return true
      case 'setHorizontalAlignmentMode:':
        rec.horizontalAlignmentMode = g.x(2)
        g.dirty = true
        return true
      case 'verticalAlignmentMode':
        g.ret(rec.verticalAlignmentMode ?? 0)
        return true
      case 'setVerticalAlignmentMode:':
        rec.verticalAlignmentMode = g.x(2)
        g.dirty = true
        return true
    }
  }

  if (clsName === 'SKShapeNode') {
    switch (selector) {
      case 'fillColor':
        g.ret(rec.fillColorRef || 0)
        return true
      case 'setFillColor:':
        rec.fillColorRef = g.x(2)
        g.dirty = true
        return true
      case 'strokeColor':
        g.ret(rec.strokeColorRef || 0)
        return true
      case 'setStrokeColor:':
        rec.strokeColorRef = g.x(2)
        g.dirty = true
        return true
      case 'lineWidth':
        g.double(0, rec.lineWidth ?? 1)
        return true
      case 'setLineWidth:':
        rec.lineWidth = Math.max(0, g.double(0))
        g.dirty = true
        return true
      case 'glowWidth':
        g.double(0, rec.glowWidth ?? 0)
        return true
      case 'setGlowWidth:':
        rec.glowWidth = Math.max(0, g.double(0))
        g.dirty = true
        return true
      case 'path':
        g.ret(rec.pathRef || 0)
        return true
      case 'setPath:':
        rec.pathRef = g.x(2)
        g.dirty = true
        return true
    }
  }

  // Base SKNode instance selectors (shared across all SKNode subclasses)
  switch (selector) {
    case 'init':
      g.ret(obj)
      return true
    case 'position':
      g.double(0, rec.position.x)
      g.double(1, rec.position.y)
      return true
    case 'setPosition:':
      rec.position = { x: g.double(0), y: g.double(1) }
      g.dirty = true
      return true
    case 'zPosition':
      g.double(0, rec.zPosition ?? 0)
      return true
    case 'setZPosition:':
      rec.zPosition = g.double(0)
      g.dirty = true
      return true
    case 'zRotation':
      g.double(0, rec.zRotation ?? 0)
      return true
    case 'setZRotation:':
      rec.zRotation = g.double(0)
      g.dirty = true
      return true
    case 'xScale':
      g.double(0, rec.xScale ?? 1)
      return true
    case 'setXScale:':
      rec.xScale = g.double(0)
      g.dirty = true
      return true
    case 'yScale':
      g.double(0, rec.yScale ?? 1)
      return true
    case 'setYScale:':
      rec.yScale = g.double(0)
      g.dirty = true
      return true
    case 'setScale:': {
      const s = g.double(0)
      rec.xScale = s
      rec.yScale = s
      g.dirty = true
      return true
    }
    case 'alpha':
      g.double(0, rec.alpha ?? 1)
      return true
    case 'setAlpha:':
      rec.alpha = clamp(g.double(0), 0, 1)
      g.dirty = true
      return true
    case 'hidden':
    case 'isHidden':
      g.ret(rec.hidden ? 1 : 0)
      return true
    case 'setHidden:':
      rec.hidden = g.x(2) !== 0
      g.dirty = true
      return true
    case 'paused':
    case 'isPaused':
      g.ret(rec.paused ? 1 : 0)
      return true
    case 'setPaused:':
      rec.paused = g.x(2) !== 0
      return true
    case 'speed':
      g.double(0, rec.speed ?? 1)
      return true
    case 'setSpeed:':
      rec.speed = Math.max(0, g.double(0))
      return true
    case 'isUserInteractionEnabled':
    case 'userInteractionEnabled':
      g.ret(rec.userInteractionEnabled ? 1 : 0)
      return true
    case 'setUserInteractionEnabled:':
      rec.userInteractionEnabled = g.x(2) !== 0
      return true
    case 'name':
      g.ret(rec.nameRef || (rec.name ? g.object('NSString', rec.name) : 0))
      return true
    case 'setName:':
      rec.nameRef = g.x(2)
      rec.name = readString(g, g.x(2))
      return true
    case 'children':
      g.ret(g.object('NSArray', [...(rec.children || [])]))
      return true
    case 'parent':
      g.ret(rec.parent || 0)
      return true
    case 'scene':
      g.ret(getNodeScene(g, obj))
      return true
    case 'addChild:':
      attachNodeToParent(g, obj, g.x(2))
      return true
    case 'insertChild:atIndex:':
      attachNodeToParent(g, obj, g.x(2), g.x(3))
      return true
    case 'removeFromParent':
      detachNodeFromParent(g, obj)
      g.dirty = true
      return true
    case 'removeAllChildren': {
      for (const childPtr of (rec.children || []).slice()) {
        detachNodeFromParent(g, childPtr)
      }
      rec.children = []
      g.dirty = true
      return true
    }
    case 'removeChildrenInArray:': {
      const list = readArray(g, g.x(2))
      for (const childPtr of list) {
        if (g.objects?.get(childPtr)?.parent === obj) detachNodeFromParent(g, childPtr)
      }
      g.dirty = true
      return true
    }
    case 'childNodeWithName:': {
      const query = readString(g, g.x(2))
      const found = findMatchingNodes(g, obj, query)
      g.ret(found.length ? found[0] : 0)
      return true
    }
    case 'enumerateChildNodesWithName:usingBlock:': {
      const query = readString(g, g.x(2))
      const block = g.x(3)
      const found = findMatchingNodes(g, obj, query)
      if (!found.length || !block) return true
      let stopPtr = 0
      if (typeof g.alloc === 'function' && typeof g.put8 === 'function') {
        stopPtr = g.alloc(8)
        g.put8(stopPtr, 0)
      }
      for (const childPtr of found) {
        invokeBlock(g, block, childPtr, stopPtr)
        if (stopPtr && typeof g.read === 'function') {
          const stopped = g.read(stopPtr, 1)[0] !== 0
          if (stopped) break
        }
      }
      return true
    }
    case 'runAction:': {
      const actionPtr = g.x(2)
      const runner = makeActionRunner(g, actionPtr)
      if (runner) rec.actions.push({ key: null, actionPtr, runner, completion: 0 })
      return true
    }
    case 'runAction:completion:': {
      const actionPtr = g.x(2)
      const completion = retainBlock(g, g.x(3))
      const runner = makeActionRunner(g, actionPtr)
      if (runner) rec.actions.push({ key: null, actionPtr, runner, completion })
      else if (completion) invokeBlock(g, completion)
      return true
    }
    case 'runAction:withKey:': {
      const actionPtr = g.x(2)
      const key = readString(g, g.x(3))
      if (key) rec.actions = rec.actions.filter(e => e.key !== key)
      const runner = makeActionRunner(g, actionPtr)
      if (runner) rec.actions.push({ key, actionPtr, runner, completion: 0 })
      return true
    }
    case 'actionForKey:': {
      const key = readString(g, g.x(2))
      const found = rec.actions.find(e => e.key === key)
      g.ret(found ? found.actionPtr : 0)
      return true
    }
    case 'removeActionForKey:': {
      const key = readString(g, g.x(2))
      rec.actions = rec.actions.filter(e => e.key !== key)
      return true
    }
    case 'removeAllActions':
      rec.actions = []
      return true
    case 'hasActions':
      g.ret(rec.actions.length > 0 ? 1 : 0)
      return true
    case 'atPoint:': {
      const lx = g.double(0), ly = g.double(1)
      const xf = getWorldTransform(g, obj)
      const wp = localToWorldPoint(xf, lx, ly)
      const hits = collectNodesAtWorldPoint(g, obj, wp.x, wp.y)
      g.ret(hits.length ? hits[0] : obj)
      return true
    }
    case 'nodesAtPoint:': {
      const lx = g.double(0), ly = g.double(1)
      const xf = getWorldTransform(g, obj)
      const wp = localToWorldPoint(xf, lx, ly)
      const hits = collectNodesAtWorldPoint(g, obj, wp.x, wp.y)
      g.ret(g.object('NSArray', hits))
      return true
    }
    case 'containsPoint:': {
      const lx = g.double(0), ly = g.double(1)
      const local = getNodeLocalRect(g, rec)
      const inside = local.width > 0 && local.height > 0 &&
        lx >= local.x && lx <= local.x + local.width &&
        ly >= local.y && ly <= local.y + local.height
      g.ret(inside ? 1 : 0)
      return true
    }
    case 'intersectsNode:': {
      const otherPtr = g.x(2)
      const a = getWorldAABB(g, obj)
      const b = getWorldAABB(g, otherPtr)
      const hit = a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 &&
        a.x < b.x + b.width && a.x + a.width > b.x &&
        a.y < b.y + b.height && a.y + a.height > b.y
      g.ret(hit ? 1 : 0)
      return true
    }
    case 'frame':
    case 'calculateAccumulatedFrame': {
      const local = getNodeLocalRect(g, rec)
      const sx = Math.abs(rec.xScale ?? 1), sy = Math.abs(rec.yScale ?? 1)
      const x = rec.position.x + local.x * sx
      const y = rec.position.y + local.y * sy
      g.double(0, x); g.double(1, y); g.double(2, local.width * sx); g.double(3, local.height * sy)
      return true
    }
    case 'convertPoint:fromNode:': {
      const px = g.double(0), py = g.double(1)
      const fromPtr = g.x(2)
      const fromXf = getWorldTransform(g, fromPtr)
      const wp = localToWorldPoint(fromXf, px, py)
      const toXf = getWorldTransform(g, obj)
      const lp = worldToLocalPoint(toXf, wp.x, wp.y)
      g.double(0, lp.x); g.double(1, lp.y)
      return true
    }
    case 'convertPoint:toNode:': {
      const px = g.double(0), py = g.double(1)
      const toPtr = g.x(2)
      const fromXf = getWorldTransform(g, obj)
      const wp = localToWorldPoint(fromXf, px, py)
      const toXf = getWorldTransform(g, toPtr)
      const lp = worldToLocalPoint(toXf, wp.x, wp.y)
      g.double(0, lp.x); g.double(1, lp.y)
      return true
    }
    case 'userData':
      g.ret(rec.userData || 0)
      return true
    case 'setUserData:':
      rec.userData = g.x(2)
      return true
    case 'physicsBody':
      g.ret(rec.physicsBody || 0)
      return true
    case 'setPhysicsBody:': {
      if (rec.physicsBody) {
        const old = g.objects?.get(rec.physicsBody)?.value
        if (old && old.node === obj) old.node = 0
      }
      const nextPtr = g.x(2)
      rec.physicsBody = nextPtr
      if (nextPtr) {
        const b = g.objects?.get(nextPtr)?.value
        if (b) b.node = obj
      }
      return true
    }
    default:
      return false
  }
}

function handleTouchSupportMessage(g, obj, rec, clsName, selector) {
  if (clsName === 'UITouch' && rec?.value) {
    const t = rec.value
    switch (selector) {
      case 'locationInNode:': {
        const nodePtr = g.x(2)
        const xf = getWorldTransform(g, nodePtr)
        const lp = worldToLocalPoint(xf, t.scenePos.x, t.scenePos.y)
        g.double(0, lp.x); g.double(1, lp.y)
        return true
      }
      case 'previousLocationInNode:': {
        const nodePtr = g.x(2)
        const xf = getWorldTransform(g, nodePtr)
        const lp = worldToLocalPoint(xf, t.prevScenePos.x, t.prevScenePos.y)
        g.double(0, lp.x); g.double(1, lp.y)
        return true
      }
      case 'locationInView:':
        g.double(0, t.viewPos.x); g.double(1, t.viewPos.y)
        return true
      case 'previousLocationInView:':
        g.double(0, t.prevViewPos.x); g.double(1, t.prevViewPos.y)
        return true
      case 'phase':
        g.ret(t.phase ?? 0)
        return true
      case 'tapCount':
        g.ret(t.tapCount ?? 1)
        return true
      case 'timestamp':
        g.double(0, t.timestamp ?? 0)
        return true
      case 'view':
        g.ret(t.view || 0)
        return true
    }
  }
  if (clsName === 'NSSet' && rec?.isSKTouchSet && Array.isArray(rec.value)) {
    switch (selector) {
      case 'anyObject':
        g.ret(rec.value[0] || 0)
        return true
      case 'allObjects':
        g.ret(g.object('NSArray', [...rec.value]))
        return true
      case 'count':
        g.ret(rec.value.length)
        return true
      case 'containsObject:':
        g.ret(rec.value.includes(g.x(2)) ? 1 : 0)
        return true
    }
  }
  return false
}

export function spriteKitMessage(g, obj, selector) {
  if (!obj || !selector) return false
  const rec = g.objects?.get(obj)
  const clsName = resolveSKClassName(g, obj)

  if (clsName === 'UITouch' || (clsName === 'NSSet' && rec?.isSKTouchSet)) {
    return handleTouchSupportMessage(g, obj, rec, clsName, selector)
  }
  if (clsName === 'SKView') return handleSKViewMessage(g, obj, rec, selector)
  if (clsName === 'SKTexture') return handleSKTextureMessage(g, obj, rec, selector)
  if (clsName === 'SKAction') return handleSKActionMessage(g, obj, rec, selector)
  if (clsName === 'SKPhysicsBody') return handleSKPhysicsBodyMessage(g, obj, rec, selector)
  if (clsName === 'SKPhysicsWorld') return handleSKPhysicsWorldMessage(g, obj, rec, selector)
  if (clsName === 'SKPhysicsContact') return handleSKPhysicsContactMessage(g, obj, rec, selector)
  if (clsName === 'SKTransition') return handleSKTransitionMessage(g, selector)
  if (NODE_SUBCLASSES.has(clsName)) return handleSKNodeFamilyMessage(g, obj, rec, clsName, selector)

  return false
}
