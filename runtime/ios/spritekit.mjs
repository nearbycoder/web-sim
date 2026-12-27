// SpriteKit VM and display-list adapters. The framework owns traversal,
// transforms, action scheduling and delegate order in oil/spritekit.
import createSpriteKit from '../wasm/spritekit.mjs'
import { motionBridge } from './animation.mjs'
import { doubleBits } from './oil.mjs'

function resolveColor(g, ref) {
  if (!ref) return undefined
  if (typeof ref === 'string') return ref
  const rec = g.objects?.get(ref)
  const v = rec?.value
  return typeof v === 'string' ? v : undefined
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

// The same rows feed drawing, picking, conversion and physics. All values
// are copied synchronously. The branch stack stores the actual JS arrays,
// never reference handles, while Oil descends into the next subtree.
const kinds = { SKSpriteNode: 1, SKLabelNode: 2, SKShapeNode: 3, SKScene: 4, SKEmitterNode: 5 }
const nodeKinds = ['', 'sprite', 'label', 'shape', 'scene', 'emitter']
const align = ['center', 'left', 'right']
const NODE_START = 128, NODE_STRIDE = 32
function transform(c, i, r) {
  c[i] = r?.position?.x || 0
  c[i + 1] = r?.position?.y || 0
  c[i + 2] = r?.xScale ?? 1
  c[i + 3] = r?.yScale ?? 1
  c[i + 4] = r?.zRotation ?? 0
  c[i + 5] = r?.alpha ?? 1
  c[i + 6] = r?.zPosition ?? 0
  c[i + 7] = !!r?.hidden
}
function measureLabel(r) {
  const fontSize = Number.isFinite(r?.fontSize) && r.fontSize > 0 ? r.fontSize : 32
  const charW = fontSize * 0.6
  const raw = typeof r?.text === 'string' ? r.text : ''
  const paragraphs = raw.split('\n')
  const preferred = Number.isFinite(r?.preferredMaxLayoutWidth) ? r.preferredMaxLayoutWidth : 0
  const maxChars = preferred > 0 ? Math.max(1, Math.floor(preferred / charW)) : 0
  let lines = []
  for (const para of paragraphs) {
    if (!maxChars || para.length <= maxChars) {
      lines.push(para)
      continue
    }
    const words = para.split(' ')
    let current = ''
    for (const word of words) {
      if (word.length > maxChars) {
        if (current) { lines.push(current); current = '' }
        for (let at = 0; at < word.length; at += maxChars) lines.push(word.slice(at, at + maxChars))
        continue
      }
      const next = current ? current + ' ' + word : word
      if (next.length <= maxChars) current = next
      else { if (current) lines.push(current); current = word }
    }
    if (current || !words.length) lines.push(current)
  }
  const limit = Number.isFinite(r?.numberOfLines) ? r.numberOfLines : 1
  if (limit > 0 && lines.length > limit) lines = lines.slice(0, limit)
  const lineCount = Math.max(1, lines.length)
  const longest = lines.reduce((n, line) => Math.max(n, line.length), 0)
  const natural = Math.max(fontSize, longest * charW)
  const width = preferred > 0 ? Math.min(preferred, natural) : natural
  const height = lineCount * fontSize * 1.2
  return { width, height, lines, lineCount, fontSize, lineHeight: fontSize * 1.2 }
}
function localBounds(c, i, r) {
  const kind = kinds[r?.skKind] || 0
  c[i] = kind
  if (kind === 1 || kind === 4) {
    c[i + 1] = r.size?.width ?? 0
    c[i + 2] = r.size?.height ?? 0
    c[i + 3] = r.anchorPoint?.x
    c[i + 4] = r.anchorPoint?.y
    c[i + 5] = r.anchorPoint?.x != null
    c[i + 6] = r.anchorPoint?.y != null
    if (kind === 1) c[i + 7] = r.colorBlendFactor ?? 0
  } else if (kind === 2) {
    const label = measureLabel(r)
    c[i + 1] = label.width
    c[i + 2] = label.height
    c[i + 7] = label.fontSize
    c[i + 8] = r.text?.length || 0
    c[i + 9] = r.horizontalAlignmentMode
    c[i + 10] = r.verticalAlignmentMode
  } else if (kind === 3) {
    c[i + 1] = r.rect?.width || 0
    c[i + 2] = r.rect?.height || 0
    c[i + 5] = r.rect?.x || 0
    c[i + 6] = r.rect?.y || 0
    c[i + 11] = r.radius || 0
    c[i + 12] = r.cornerRadius || 0
  } else if (kind === 5) {
    c[i + 1] = 0
    c[i + 2] = 0
  }
}
function stageNodes(g, c, list, start, count) {
  for (let j = 0, i = NODE_START; j < count; j++, i += NODE_STRIDE) {
    const p = list[start + j], node = g.objects.get(p)
    transform(c, i, node)
    localBounds(c, i + 8, node)
    c[i + 21] = node?.children?.length || 0
    c[i + 22] = p
    c[i + 23] = node?.shapeKind === 'circle'
    if (c[i + 21]) return j + 1
  }
  return count
}
function flushNodes(g, c, out, count, testing) {
  for (let j = 0, i = NODE_START; j < count; j++, i += NODE_STRIDE) {
    const kind = c[i + 24]
    if (!kind) continue
    const node = c[i + 22], zPosition = c[i + 6]
    if (testing) {
      out.push({ node, zPosition })
      continue
    }
    const r = g.objects.get(node)
    const el = {
      kind: 'uikit', nodeKind: nodeKinds[kind], node,
      bounds: { x: c[i + 25], y: c[i + 26], width: c[i + 27], height: c[i + 28] },
      opacity: c[i + 8], zPosition,
    }
    if (r.name) el.name = r.name
    if (c[i + 9]) el.rotation = c[i + 9]
    if (kind === 1) {
      const color = resolveColor(g, r.colorRef)
      if (color) el.background = color
      const image = r.textureRef && g.objects.get(r.textureRef)?.value?.imageNamed
      if (image) el.texture = image
      el.colorBlendFactor = c[i + 29]
    } else if (kind === 2) {
      const label = measureLabel(r)
      el.text = r.text || ''
      el.color = resolveColor(g, r.fontColorRef) || '#ffffff'
      const fontName = r.fontName || 'HelveticaNeue'
      el.font = { name: fontName, family: fontName, size: c[i + 29] }
      el.align = align[c[i + 30]]
      el.horizontalAlignmentMode = r.horizontalAlignmentMode ?? 0
      el.verticalAlignmentMode = r.verticalAlignmentMode ?? 0
      el.numberOfLines = r.numberOfLines ?? 1
      el.preferredMaxLayoutWidth = r.preferredMaxLayoutWidth ?? 0
      el.multiline = label.lineCount > 1
      el.lines = label.lines
      el.lineHeight = label.lineHeight
      el.glowWidth = r.glowWidth || 0
    } else if (kind === 3) {
      el.shape = r.shapeKind || 'rect'
      const fill = resolveColor(g, r.fillColorRef), stroke = resolveColor(g, r.strokeColorRef)
      if (fill) { el.background = fill; el.fillColor = fill }
      if (stroke) { el.borderColor = stroke; el.strokeColor = stroke }
      const lineWidth = Number(r.lineWidth) || 0
      const glowWidth = Number(r.glowWidth) || 0
      if (lineWidth > 0) el.borderWidth = lineWidth
      el.lineWidth = lineWidth
      el.glowWidth = glowWidth
      if (c[i + 31]) el.cornerRadius = c[i + 29]
    } else if (kind === 5) {
      const particles = Array.isArray(r.particles) ? r.particles : []
      const pose = nodeWorldPose(g, node)
      const angle = pose.angle || 0, cos = Math.cos(angle), sin = Math.sin(angle)
      const sx = Number.isFinite(r.xScale) ? r.xScale : 1
      const sy = Number.isFinite(r.yScale) ? r.yScale : 1
      const size = r.particleSize || { width: 8, height: 8 }
      const pw = Number.isFinite(size.width) ? size.width : 8
      const ph = Number.isFinite(size.height) ? size.height : 8
      const color = resolveColor(g, r.particleColorRef) || '#ffffff'
      const originX = c[i + 25], originY = c[i + 26]
      const summary = []
      el.nodeKind = 'emitter'
      el.particleCount = particles.length
      for (let pi = 0; pi < particles.length; pi++) {
        const p = particles[pi]
        if (!p) continue
        const lx = (Number(p.x) || 0) * sx
        const ly = (Number(p.y) || 0) * sy
        const dx = lx * cos - ly * sin
        const dy = lx * sin + ly * cos
        const scale = Math.max(0, Number.isFinite(p.scale) ? p.scale : 1)
        const pOpacity = Math.max(0, Math.min(1, (Number.isFinite(p.alpha) ? p.alpha : 1) * (c[i + 8] ?? 1)))
        const w = pw * scale, h = ph * scale
        const cx = originX + dx, cy = originY - dy
        const particle = {
          kind: 'uikit', nodeKind: 'particle', node,
          name: r.name ? r.name + ':particle' : undefined,
          background: color,
          bounds: { x: cx - w / 2, y: cy - h / 2, width: w, height: h },
          opacity: pOpacity, zPosition,
          particleIndex: pi, age: Number(p.age) || 0, life: Number(p.life) || 0,
          scale, velocity: { dx: Number(p.vx) || 0, dy: Number(p.vy) || 0 },
        }
        out.push(particle)
        summary.push({ x: cx, y: cy, width: w, height: h, opacity: pOpacity, age: particle.age, life: particle.life, scale })
      }
      el.particles = summary
    }
    out.push(el)
  }
}

// These are numeric ABI transfers to oil/motion. Slots and flags are
// shared with actions.oil and physics.oil in that module.
function stepTimedAction(motion, v, node, runner, dt, speed, repeats) {
  const { spec } = runner
  v[0] = dt
  v[1] = speed
  v[2] = runner.elapsed
  v[3] = spec.duration || 0
  v[4] = spec.timingMode ?? 0
  v[5] = runner.prevEased
  v[6] = node.position.x
  v[7] = node.position.y
  v[8] = node.xScale
  v[9] = node.yScale
  v[10] = node.zRotation
  v[11] = node.alpha
  v[12] = runner.startA
  v[13] = runner.startB
  v[14] = runner.argA
  v[15] = runner.argB
  v[16] = runner.timed
  v[17] = repeats
  runner.done = motion.step_action()
  runner.elapsed = v[2]
  runner.prevEased = v[5]
  runner.startA = v[12]
  runner.startB = v[13]
  runner.timed = v[16]
  node.position.x = v[6]
  node.position.y = v[7]
  node.xScale = v[8]
  node.yScale = v[9]
  node.zRotation = v[10]
  node.alpha = v[11]
}

// Pack speeds along the current sequence/repeat chain and up to four
// active leaves. Oil checks every end time before advancing any of them.
function stagePending(c, i, pin, entries) {
  let r = entries.length === 1 ? entries[0].runner : null
  let depth = 0
  while (r && (r.seqChild || r.repeatChild)) {
    if (depth === 4 || r.done) return false
    c[i + 5 + depth++] = r.spec.speed ?? 1
    r = r.seqChild || r.repeatChild
  }
  const children = r?.groupChildren
  const n = children ? children.length : entries.length
  if (!n || n > 4) return false
  c[i] = 5
  c[i + 2] = depth
  c[i + 3] = n
  for (let k = 0, at = i + 12; k < n; k++, at += 4) {
    const child = children ? children[k] : r || entries[k].runner
    if (!child?.timed || child.done) return false
    c[at] = pin(child)
    c[at + 1] = child.spec.speed ?? 1
    c[at + 2] = child.elapsed
    c[at + 3] = child.spec.duration
  }
  if (children) {
    if (depth === 4) return false
    c[i + 5 + depth] = r.spec.speed ?? 1
    c[i + 2] = depth + 1
  }
  return true
}

// Stop at the first entry that needs the general walker. Cache only a
// pristine runner template. Each node owns its progress.
const repeatSeeds = new WeakMap()
function stageActions(g, c, pin, list, start, count) {
  for (let j = 0, i = 64; j < count; j++, i += 28) {
    const node = g.objects.get(list[start + j])
    const entries = node?.actions
    const entry = entries?.[0], runner = entry?.runner
    c[i + 9] = !node || !!node.paused
    c[i + 11] = !!runner?.done
    if (node?.children?.length) {
      c[i] = 4
      return j + 1
    }
    if (!runner) {
      c[i] = 0
      continue
    }
    c[i + 1] = node.speed ?? 1
    c[i + 4] = pin(node)
    if (entries.length > 1 || runner.seqChild || (runner.repeatChild && !runner.repeatChild.timed)) {
      if (stagePending(c, i, pin, entries)) continue
      c[i] = 4
      return j + 1
    }
    c[i + 2] = runner.spec.speed ?? 1
    c[i + 5] = pin(runner)
    c[i + 10] = entry.completion ? pin(entry.completion) : 0
    if (runner.timed) {
      c[i] = 1
      continue
    }
    const children = runner.groupChildren
    if (children && children.length <= 8) {
      c[i] = 2
      c[i + 3] = children.length
      for (let k = 0, at = i + 12; k < children.length; k++, at += 2) {
        const child = children[k]
        if (!child.timed) {
          c[i] = 4
          return j + 1
        }
        c[at] = child.done ? 0 : pin(child)
        c[at + 1] = child.spec.speed ?? 1
      }
      continue
    }
    const seed = repeatSeeds.get(runner)
    if (seed && seed.actionPtr === runner.spec.action && g.objects.get(seed.actionPtr)?.value === seed.spec) {
      const child = runner.repeatChild ?? { ...seed }
      c[i] = 3
      c[i + 3] = child.spec.speed ?? 1
      c[i + 6] = pin(child)
      c[i + 7] = runner.spec.forever ? Infinity : runner.spec.count
      c[i + 8] = runner.repeatDone
      continue
    }
    c[i] = 4
    return j + 1
  }
  return count
}

const BODY_START = 16, BODY_SIZE = 25, CONTACT_START = BODY_START + 512 * BODY_SIZE

function stageBodies(g, c, entries, list, start, count) {
  for (let j = 0, i = 64; j < count; j++, i += 8) {
    const ptr = list[start + j], node = g.objects.get(ptr)
    const bodyPtr = node?.physicsBody
    const body = bodyPtr && g.objects.get(bodyPtr)?.value
    c[i] = node?.children?.length || 0
    c[i + 1] = body ? entries.push({ ptr, node, bodyPtr, body, index: 0, end: 0, links: 0 }) : 0
    c[i + 2] = node?.parent || 0
    c[i + 3] = body?.node || 0
    c[i + 4] = body?.shape === 'edgeLoop'
    c[i + 5] = !!body?.dynamic
    c[i + 6] = !!body?.pinned
    c[i + 7] = ptr
    if (c[i]) return j + 1
  }
  return count
}

function integrateBodies(motion, v, entries, world, dt, batchSize) {
  v[0] = dt
  v[1] = world.gravity?.dx ?? 0
  v[2] = world.gravity?.dy ?? -9.8
  for (let start = 0; start < entries.length; start += batchSize) {
    const count = Math.min(entries.length - start, batchSize)
    v[3] = count
    for (let i = 0, p = BODY_START; i < count; i++, p += 16) {
      const { node, body: b } = entries[start + i]
      v[p] = node.position.x
      v[p + 1] = node.position.y
      v[p + 2] = b.velocity.dx
      v[p + 3] = b.velocity.dy
      v[p + 4] = node.zRotation
      v[p + 5] = b.angularVelocity
      v[p + 6] = b.force.dx
      v[p + 7] = b.force.dy
      v[p + 8] = b.torque
      v[p + 9] = b.mass || 1
      v[p + 10] = b.linearDamping ?? 0.1
      v[p + 11] = b.angularDamping ?? 0.1
      v[p + 12] = (b.dynamic && !b.pinned && b.shape !== 'edgeLoop' ? 1 : 0) |
        (b.affectedByGravity ? 2 : 0) | (b.allowsRotation ? 4 : 0)
    }
    motion.integrate()
    for (let i = 0, p = BODY_START; i < count; i++, p += 16) {
      const { node, body: b } = entries[start + i]
      node.position.x = v[p]
      node.position.y = v[p + 1]
      b.velocity.dx = v[p + 2]
      b.velocity.dy = v[p + 3]
      node.zRotation = v[p + 4]
      b.angularVelocity = v[p + 5]
      b.force.dx = v[p + 6]
      b.force.dy = v[p + 7]
      b.torque = v[p + 8]
    }
  }
}

function packBody(v, p, { node, body: b, links }, c) {
  v[p] = node.position.x
  v[p + 1] = node.position.y
  v[p + 2] = b.velocity.dx
  v[p + 3] = b.velocity.dy
  v[p + 4] = b.mass || 1
  v[p + 5] = b.restitution ?? 0.2
  v[p + 6] = b.friction ?? 0.2
  v[p + 7] = b.categoryBitMask >>> 0
  v[p + 8] = b.collisionBitMask >>> 0
  v[p + 9] = b.contactTestBitMask >>> 0
  const edge = b.shape === 'edgeLoop'
  const circle = b.shape === 'circle'
  v[p + 10] = links | (b.dynamic && !b.pinned ? 4 : 0) | (edge ? 2 : circle ? 1 : 0)
  v[p + 11] = c[16]
  v[p + 12] = c[17]
  v[p + 13] = c[18]
  v[p + 14] = c[19]
  v[p + 15] = c[20]
  v[p + 16] = c[21]
  v[p + 17] = c[18] * (node.xScale ?? 1)
  v[p + 18] = c[19] * (node.yScale ?? 1)
  const offset = edge ? b.edgeRect : b.center
  const size = edge ? b.edgeRect : b.size
  v[p + 19] = offset?.x || 0
  v[p + 20] = offset?.y || 0
  v[p + 21] = (circle ? b.radius : size?.width) || 0
  v[p + 22] = size?.height || 0
}

function uploadBodies(v, c, batch, start, end) {
  const parent = batch[start].node.parent
  let i = start
  while (i < end && batch[i].node.parent === parent) {
    packBody(v, BODY_START + BODY_SIZE * i, batch[i], c)
    i++
  }
  return i
}
function contactsPage(motion, v, c, batch, mode, more) {
  v[0] = batch.length
  v[1] = mode
  const next = motion.contacts(more)
  c[8] = v[2]
  for (let i = 0, p = CONTACT_START, q = 64; i < v[2]; i++, p += 6, q += 2) {
    const pair = v[p]
    c[q] = batch[pair >> 9].bodyPtr
    c[q + 1] = batch[pair & 511].bodyPtr
  }
  return next
}
function contactRow(v, batch, i) {
  const p = CONTACT_START + i * 6, pair = v[p]
  return {
    bodyA: batch[pair >> 9].bodyPtr, bodyB: batch[pair & 511].bodyPtr,
    contactPoint: { x: v[p + 1], y: v[p + 2] },
    contactNormal: { dx: v[p + 3], dy: v[p + 4] },
    collisionImpulse: v[p + 5],
  }
}
function commitBodies(v, batch) {
  for (let i = 0, p = BODY_START; i < batch.length; i++, p += BODY_SIZE) {
    const { node, body } = batch[i]
    node.position.x = v[p]
    node.position.y = v[p + 1]
    body.velocity.dx = v[p + 2]
    body.velocity.dy = v[p + 3]
  }
}

function parseImageDimensions(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 4) return null
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR width/height at offsets 16 and 20
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const width = dv.getUint32(16, false)
    const height = dv.getUint32(20, false)
    return width > 0 && height > 0 ? { width, height } : null
  }
  // JPEG: FF D8 followed by marker segments; SOF0..SOF15 (except DHT/DAC/JPG) carry height/width
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let pos = 2
    while (pos + 1 < bytes.length) {
      while (pos < bytes.length && bytes[pos] !== 0xff) pos++
      while (pos < bytes.length && bytes[pos] === 0xff) pos++
      if (pos >= bytes.length) break
      const marker = bytes[pos++]
      if (marker === 0xd9 || marker === 0xda) break
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue
      if (pos + 2 > bytes.length) break
      const segLen = dv.getUint16(pos, false)
      if (segLen < 2 || pos + segLen > bytes.length) break
      const isSof = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)
      if (isSof && segLen >= 7) {
        const height = dv.getUint16(pos + 3, false)
        const width = dv.getUint16(pos + 5, false)
        return width > 0 && height > 0 ? { width, height } : null
      }
      pos += segLen
    }
  }
  return null
}

function readImageBytes(g, name) {
  if (!name || typeof name !== 'string') return null
  const tryRead = key => {
    try {
      const fromBundle = g.bundleResources?.read?.(key)
      if (fromBundle instanceof Uint8Array) return fromBundle
    } catch {}
    try {
      const fromFiles = g.files?.get?.(key)
      if (fromFiles instanceof Uint8Array) return fromFiles
    } catch {}
    return null
  }
  const direct = tryRead(name)
  if (direct) return direct
  if (!/\.[a-z0-9]+$/i.test(name)) {
    for (const ext of ['.png', '@2x.png', '@3x.png', '.jpg', '.jpeg']) {
      const found = tryRead(name + ext)
      if (found) return found
    }
  }
  return null
}

function parseColorRGBA(css) {
  if (typeof css !== 'string') return null
  const s = css.trim()
  if ((s.length === 7 || s.length === 9) && s[0] === '#') {
    const r = parseInt(s.slice(1, 3), 16)
    const gr = parseInt(s.slice(3, 5), 16)
    const b = parseInt(s.slice(5, 7), 16)
    const a = s.length === 9 ? parseInt(s.slice(7, 9), 16) / 255 : 1
    return Number.isFinite(r) && Number.isFinite(gr) && Number.isFinite(b) ? [r, gr, b, a] : null
  }
  const m = /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(s)
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] !== undefined ? Number(m[4]) : 1]
}

function blendColorRef(g, startRef, targetRef, t) {
  if (!targetRef) return startRef
  if (t >= 1 || !startRef || startRef === targetRef) return targetRef
  if (t <= 0) return startRef
  const from = parseColorRGBA(resolveColor(g, startRef))
  const to = parseColorRGBA(resolveColor(g, targetRef))
  if (!from || !to) return targetRef
  const r = Math.round(from[0] + (to[0] - from[0]) * t)
  const gr = Math.round(from[1] + (to[1] - from[1]) * t)
  const b = Math.round(from[2] + (to[2] - from[2]) * t)
  const a = from[3] + (to[3] - from[3]) * t
  const css = a >= 0.9999
    ? `#${r.toString(16).padStart(2, '0')}${gr.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`
    : `rgba(${r},${gr},${b},${Number(a.toFixed(4))})`
  return g.object('UIColor', css)
}

function nodeWorldPose(g, nodePtr) {
  const chain = []
  let cur = nodePtr
  for (let i = 0; i < 256 && cur; i++) {
    const rec = g.objects?.get(cur)
    if (!rec) break
    chain.push(rec)
    cur = rec.parent || 0
  }
  let x = 0, y = 0, sx = 1, sy = 1, angle = 0
  for (let i = chain.length - 1; i >= 0; i--) {
    const rec = chain[i]
    const c = Math.cos(angle), s = Math.sin(angle)
    const dx = (rec.position?.x || 0) * sx
    const dy = (rec.position?.y || 0) * sy
    x += dx * c - dy * s
    y += dx * s + dy * c
    sx *= rec.xScale ?? 1
    sy *= rec.yScale ?? 1
    angle += rec.zRotation ?? 0
  }
  return { x, y, angle }
}

function toBodyLocalAnchor(pose, worldPt) {
  const dx = (worldPt?.x || 0) - pose.x
  const dy = (worldPt?.y || 0) - pose.y
  const c = Math.cos(-pose.angle), s = Math.sin(-pose.angle)
  return { x: dx * c - dy * s, y: dx * s + dy * c }
}

function bindJointAnchors(g, joint) {
  if (!joint) return
  const bA = joint.bodyA && g.objects?.get(joint.bodyA)?.value
  const bB = joint.bodyB && g.objects?.get(joint.bodyB)?.value
  const aA = joint.anchorA || { x: 0, y: 0 }
  const aB = joint.anchorB || aA
  if (joint.kind === 'spring' && joint.restLength == null) {
    joint.restLength = Math.hypot((aB.x || 0) - (aA.x || 0), (aB.y || 0) - (aA.y || 0))
  }
  if (!bA?.node || !bB?.node) return
  joint.localAnchorA = toBodyLocalAnchor(nodeWorldPose(g, bA.node), aA)
  joint.localAnchorB = toBodyLocalAnchor(nodeWorldPose(g, bB.node), aB)
  joint.anchorsBound = true
}

const JOINT_BODIES = 16, JOINT_BODY_SIZE = 12, JOINTS_START = 6400, JOINT_SIZE = 16

function bodyMomentOfInertia(body) {
  const m = Math.max(1e-4, body.mass || 1)
  if (body.shape === 'circle') {
    const r = Math.max(1, body.radius || 1)
    return 0.5 * m * r * r
  }
  const w = Math.max(1, body.size?.width || 1)
  const h = Math.max(1, body.size?.height || 1)
  return (m * (w * w + h * h)) / 12
}

function solveJointsBatch(g, motion, v, entries, jointPtrs, dt) {
  if (!entries.length || !jointPtrs.length) return
  const bodyIndex = new Map()
  const count = Math.min(entries.length, 512)
  for (let i = 0; i < count; i++) bodyIndex.set(entries[i].bodyPtr, i)
  const active = []
  for (const jp of jointPtrs) {
    if (active.length >= 256) break
    const j = g.objects?.get(jp)?.value
    if (!j) continue
    if (!j.anchorsBound) bindJointAnchors(g, j)
    const idxA = bodyIndex.get(j.bodyA)
    const idxB = bodyIndex.get(j.bodyB)
    if (idxA === undefined || idxB === undefined) continue
    active.push({ j, idxA, idxB })
  }
  if (!active.length) return
  v[0] = dt
  v[1] = count
  v[2] = active.length
  v[3] = 6
  for (let i = 0, p = JOINT_BODIES; i < count; i++, p += JOINT_BODY_SIZE) {
    const { node, body: b } = entries[i]
    const movable = b.dynamic && !b.pinned && b.shape !== 'edgeLoop'
    const invMass = movable ? 1 / Math.max(1e-4, b.mass || 1) : 0
    const invInertia = movable && b.allowsRotation ? 1 / Math.max(1e-4, bodyMomentOfInertia(b)) : 0
    const angle = node.zRotation || 0
    v[p] = node.position.x || 0
    v[p + 1] = node.position.y || 0
    v[p + 2] = b.velocity.dx || 0
    v[p + 3] = b.velocity.dy || 0
    v[p + 4] = angle
    v[p + 5] = b.angularVelocity || 0
    v[p + 6] = invMass
    v[p + 7] = invInertia
    v[p + 8] = Math.cos(angle)
    v[p + 9] = Math.sin(angle)
    v[p + 10] = 0
    v[p + 11] = 0
  }
  for (let i = 0, p = JOINTS_START; i < active.length; i++, p += JOINT_SIZE) {
    const { j, idxA, idxB } = active[i]
    const isPin = j.kind === 'pin'
    const lA = j.localAnchorA || { x: 0, y: 0 }
    const lB = j.localAnchorB || { x: 0, y: 0 }
    v[p] = isPin ? 1 : 2
    v[p + 1] = idxA
    v[p + 2] = idxB
    v[p + 3] = lA.x || 0
    v[p + 4] = lA.y || 0
    v[p + 5] = lB.x || 0
    v[p + 6] = lB.y || 0
    if (isPin) {
      v[p + 7] = j.shouldEnableLimits ? 1 : 0
      v[p + 8] = j.lowerAngleLimit || 0
      v[p + 9] = j.upperAngleLimit || 0
      v[p + 10] = j.frictionTorque || 0
      v[p + 11] = j.rotationSpeed || 0
    } else {
      v[p + 7] = j.restLength || 0
      v[p + 8] = j.frequency || 0
      v[p + 9] = j.damping || 0
      v[p + 10] = 0
      v[p + 11] = 0
    }
  }
  motion.solve_joints()
  for (let i = 0, p = JOINT_BODIES; i < count; i++, p += JOINT_BODY_SIZE) {
    const { node, body: b } = entries[i]
    node.position.x = v[p]
    node.position.y = v[p + 1]
    b.velocity.dx = v[p + 2]
    b.velocity.dy = v[p + 3]
    node.zRotation = v[p + 4]
    b.angularVelocity = v[p + 5]
  }
}

function sceneAdapter({ get, pin, current, send, invokeBlock, motion, values, cells }) {
  // Keep large guest records in a stable shape. Define each field once,
  // without replacing VM records that subclasses may already reference.
  const layouts = new Map()
  return {
    cached_layout: cls => pin(layouts.get(cls)),
    cache_layout: (cls, h) => {
      const fields = Object.entries(get(h))
      layouts.set(cls, fields)
      return pin(fields)
    },
    apply_defaults: (h, layout) => {
      const record = get(h)
      for (const [key, initial] of get(layout)) {
        if (record[key] != null) continue
        const value = typeof initial !== 'object' ? initial : Array.isArray(initial) ? [] : { ...initial }
        if (key in record) record[key] = value
        else Object.defineProperty(record, key, { value, writable: true, configurable: true, enumerable: true })
      }
    },
    allocate_instance: (p, cls) => allocateSKObject(current(), p, cls),
    invoke0_guest: (p, sel) => send(current(), p, sel, []),
    invoke1_guest: (p, sel, a) => send(current(), p, sel, [a]),
    invoke2_guest: (p, sel, a, b) => send(current(), p, sel, [a, b]),
    invoke_time: (p, sel, t, scene) => send(current(), p, sel, scene ? [scene] : [], get(t)),
    info: (kind, event) => current().info?.(kind, get(event)),
    take_number: a => get(a).pop(),
    insert_number: (a, i, v) => get(a).splice(i, 0, v),
    prepend: (a, h) => get(a).unshift(get(h)),
    stop_flag: () => {
      const g = current()
      if (!g.alloc || !g.put8) return 0
      const stop = g.alloc(8)
      g.put8(stop, 0)
      return stop
    },
    enumerate_block: (h, p, stop) => {
      const g = current()
      invokeBlock(g, get(h), p, stop)
      return !!(stop && g.read && g.read(stop, 1)[0])
    },
    enumerate_ray_block: (h, hitH, stop) => {
      const g = current(), blk = get(h), hit = get(hitH)
      if (!blk || !hit) return false
      if (typeof blk === 'function') {
        blk(hit.bodyPtr, { x: hit.x, y: hit.y }, { dx: hit.nx, dy: hit.ny }, stop)
      } else if (typeof g.ptr === 'function' && typeof g.call === 'function') {
        const imp = g.ptr(blk + 16)
        if (imp) {
          g.call(imp, {
            0: blk, 1: hit.bodyPtr, 2: stop,
            D0: doubleBits(hit.x), D1: doubleBits(hit.y), D2: doubleBits(hit.nx), D3: doubleBits(hit.ny),
            21: 0,
          })
        }
      }
      return !!(stop && g.read && g.read(stop, 1)[0])
    },
    custom_action_block: (h, nodePtr) => {
      const g = current(), blk = get(h), elapsed = cells()[0]
      if (!blk) return
      if (typeof blk === 'function') { blk(nodePtr, elapsed); return }
      if (typeof g.ptr !== 'function' || typeof g.call !== 'function') return
      const imp = g.ptr(blk + 16)
      if (imp) g.call(imp, { 0: blk, 1: nodePtr, D0: doubleBits(elapsed), 21: 0 })
    },
    blend_color: (startRef, targetRef) => blendColorRef(current(), startRef, targetRef, cells()[0]),
    image_size: h => {
      const dims = parseImageDimensions(readImageBytes(current(), get(h)))
      if (!dims) return false
      const c = cells()
      c[1] = dims.width
      c[2] = dims.height
      return true
    },
    bind_joint_anchors: h => bindJointAnchors(current(), get(h)),
    query_point_batch: batchH => {
      const m = motion(), v = values(), c = cells(), batch = get(batchH)
      v[0] = batch.length
      v[1] = c[0]
      v[2] = c[1]
      const count = m.query_point()
      const hits = []
      for (let i = 0; i < count; i++) hits.push(batch[v[CONTACT_START + i]].bodyPtr)
      return pin(hits)
    },
    query_rect_batch: batchH => {
      const m = motion(), v = values(), c = cells(), batch = get(batchH)
      v[0] = batch.length
      v[1] = c[0]
      v[2] = c[1]
      v[3] = c[2]
      v[4] = c[3]
      const count = m.query_rect()
      const hits = []
      for (let i = 0; i < count; i++) hits.push(batch[v[CONTACT_START + i]].bodyPtr)
      return pin(hits)
    },
    query_ray_batch: batchH => {
      const m = motion(), v = values(), c = cells(), batch = get(batchH)
      v[0] = batch.length
      v[1] = c[0]
      v[2] = c[1]
      v[3] = c[2]
      v[4] = c[3]
      const count = m.query_ray()
      const hits = []
      for (let i = 0; i < count; i++) {
        const slot = CONTACT_START + i * 6
        hits.push({
          bodyPtr: batch[v[slot]].bodyPtr,
          t: v[slot + 1],
          x: v[slot + 2],
          y: v[slot + 3],
          nx: v[slot + 4],
          ny: v[slot + 5],
        })
      }
      hits.sort((a, b) => a.t - b.t)
      return pin(hits)
    },
    solve_joints_batch: (entriesH, jointsH) =>
      solveJointsBatch(current(), motion(), values(), get(entriesH), get(jointsH), cells()[0]),
    timed_leaf: (node, r) => {
      const m = motion(), v = values(), c = cells(), runner = get(r)
      stepTimedAction(m, v, get(node), runner, c[0], c[1], c[2])
      c[0] = v[0]
      c[3] = v[18]
      c[4] = runner.done
      c[5] = v[16]
    },
    push_siblings: (stack, list, start, limit) => get(stack).push({ list: get(list), start, limit, dt: cells()[0] }),
    pop_siblings: stack => {
      const { list, start, limit, dt } = get(stack).pop(), c = cells()
      c[0] = dt
      c[1] = start
      c[2] = limit
      return pin(list)
    },
    cache_leaf: (r, template) => repeatSeeds.set(get(r), get(template)),
    stage_actions: (list, i, n) => stageActions(current(), cells(), pin, get(list), i, n),
    publish_repeat: (r, child, count, done) => {
      const parent = get(r)
      parent.repeatChild = get(child) ?? null
      parent.repeatDone = count
      parent.done = done
    },
    stage_bodies: (entries, list, i, n) => stageBodies(current(), cells(), get(entries), get(list), i, n),
    integrate: (entries, world, n) => integrateBodies(motion(), values(), get(entries), get(world), cells()[0], n),
    upload_bodies: (batch, i, end) => {
      motion()
      return uploadBodies(values(), cells(), get(batch), i, end)
    },
    contacts_page: (batch, mode, more) => contactsPage(motion(), values(), cells(), get(batch), mode, more),
    contact_row: (batch, i) => pin(contactRow(values(), get(batch), i)),
    commit_bodies: batch => commitBodies(values(), get(batch)),
    add_ref: (s, h) => get(s).add(get(h)),
    has_ref: (s, h) => get(s).has(get(h)),
    parse_address: h => Number(get(h)),
    timed_factory: s => {
      const op = motion().action_factory(s)
      const c = cells(), v = values()
      c[1] = v[0]
      c[2] = v[1]
      c[3] = v[2]
      return op
    },
    sin_cos: () => {
      const c = cells()
      c[1] = Math.cos(c[0])
      c[2] = Math.sin(c[0])
    },
    read_transform: (p, i) => {
      const r = current().objects.get(p)
      transform(cells(), i, r)
      return r?.parent || 0
    },
    read_bounds: (r, i) => localBounds(cells(), i, get(r)),
    color_ref: h => pin(resolveColor(current(), get(h))),
    push_branch: (stack, list, start, depth) => {
      get(stack).push({ list: get(list), start, depth, transform: cells().slice(48, 56) })
    },
    pop_branch: stack => {
      const top = get(stack).pop(), c = cells()
      c.set(top.transform, 48)
      c[56] = top.start
      c[57] = top.depth
      return pin(top.list)
    },
    stage_nodes: (list, start, count) => stageNodes(current(), cells(), get(list), start, count),
    flush_nodes: (out, n, testing) => flushNodes(current(), cells(), get(out), n, testing),
    sorted_nodes: (a, testing) => {
      const items = get(a)
      items.sort((x, y) => x.zPosition - y.zPosition)
      return testing ? pin(items.reverse().map(item => item.node)) : a
    },
  }
}

const sprite = motionBridge(createSpriteKit, sceneAdapter)
export const spriteKitHostNames = sprite.names
export const isSpriteKitClass = name => spriteKitHostNames.has(name)
export const spriteKitMessage = sprite.message
export const spriteKitImport = sprite.imported
export const emitSpriteKitScene = (g, view) => sprite.run(g, 'emit', [view ?? 0], [], true)
export const dispatchSpriteKitTouch = (g, view, phase, x, y) =>
  sprite.run(g, 'dispatch_touch', [view ?? 0], [phase, x, y], true) ?? null
export const stepSpriteKit = (g, dt, views = g._skViews) => sprite.run(g, 'step', [], [dt, views])
