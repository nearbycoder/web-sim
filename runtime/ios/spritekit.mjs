// SpriteKit VM and display-list adapters. The framework owns traversal,
// transforms, action scheduling and delegate order in oil/spritekit.
import createSpriteKit from '../wasm/spritekit.mjs'
import { motionBridge } from './animation.mjs'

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
const kinds = { SKSpriteNode: 1, SKLabelNode: 2, SKShapeNode: 3, SKScene: 4 }
const nodeKinds = ['', 'sprite', 'label', 'shape']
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
  } else if (kind === 2) {
    c[i + 7] = r.fontSize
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
    if (c[i + 4]) el.rotation = c[i + 4]
    if (kind === 1) {
      const color = resolveColor(g, r.colorRef)
      if (color) el.background = color
      const image = r.textureRef && g.objects.get(r.textureRef)?.value?.imageNamed
      if (image) el.texture = image
    } else if (kind === 2) {
      el.text = r.text || ''
      el.color = resolveColor(g, r.fontColorRef) || '#ffffff'
      el.font = { name: r.fontName || 'HelveticaNeue', size: c[i + 29] }
      el.align = align[c[i + 30]]
    } else {
      el.shape = r.shapeKind || 'rect'
      const fill = resolveColor(g, r.fillColorRef), stroke = resolveColor(g, r.strokeColorRef)
      if (fill) el.background = fill
      if (stroke) el.borderColor = stroke
      if (r.lineWidth > 0) el.borderWidth = r.lineWidth
      if (c[i + 31]) el.cornerRadius = c[i + 29]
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
    read_resource: h => {
      try {
        const bytes = current().bundleResources?.read?.(get(h))
        return bytes instanceof Uint8Array ? pin(bytes) : 0
      } catch { return 0 }
    },
    u32_be: (h, offset) => {
      const b = get(h)
      return new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(offset)
    },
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
    upload_bodies: (batch, i, end) => uploadBodies(values(), cells(), get(batch), i, end),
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
