import test from 'node:test'
import assert from 'node:assert/strict'
import {
  addLayerAnimation, animationMessage, layerAnimationKeys, removeLayerAnimation,
  stepAnimations, stepDisplayLinks,
} from '../runtime/ios/animation.mjs'
import {
  dispatchSpriteKitTouch, emitSpriteKitScene, spriteKitMessage, stepSpriteKit,
} from '../runtime/ios/spritekit.mjs'
import createMotion from '../runtime/wasm/motion.mjs'
import createQuartz from '../runtime/wasm/quartz.mjs'
import createSpriteKit from '../runtime/wasm/spritekit.mjs'

// A message-level guest, including synchronous block callbacks. The
// separate ARM64 fixture covers stack copies and actual register access.
function guest() {
  const objects = new Map(), classes = new Map()
  let next = 0x1000, args, doubles, output
  const g = {
    objects, _mediaTimeSec: 0,
    object(name, value, cls) {
      const p = next += 16
      objects.set(p, { name, value, cls })
      return p
    },
    x: i => typeof args[i - 2] === 'bigint' ? Number(args[i - 2]) : args[i - 2] ?? 0,
    reg: i => BigInt.asUintN(64, BigInt(args[i - 2] ?? 0)),
    double(i, value) {
      if (value === undefined) return doubles[i] ?? 0
      doubles[i] = value
    },
    ret(result) { output = result },
    string: p => objects.get(p)?.value || '',
    objName: p => objects.get(p)?.name || '',
    str: s => g.object('NSString', s),
    rec: p => objects.get(p),
    send(receiver, selector, x = [], d = []) {
      const prior = [args, doubles, output]
      args = x
      doubles = [...d]
      output = undefined
      try {
        if (typeof receiver === 'string') {
          if (!classes.has(receiver)) classes.set(receiver, g.object(receiver))
          receiver = classes.get(receiver)
        }
        const handled = spriteKitMessage(g, receiver, selector) || animationMessage(g, receiver, selector)
        assert.ok(handled, selector)
        return output ?? doubles
      } finally {
        [args, doubles, output] = prior
      }
    },
  }
  return g
}

function scene(g, width = 200, height = 100) {
  const view = g.send('SKView', 'alloc')
  g.send(view, 'initWithFrame:', [], [7, 11, width, height])
  const root = g.send('SKScene', 'sceneWithSize:', [], [width, height])
  g.send(view, 'presentScene:', [root])
  return { view, root }
}

function scalar(g, path, duration, delegate = 0) {
  return g.object('CABasicAnimation', {
    kind: 'basic', keyPath: path, duration, explicitDuration: true, delegate,
    fromValue: { kind: 'number', value: 0 }, toValue: { kind: 'number', value: 2 },
  })
}

test('the two framework workspaces are bounded independently of the import-free motion engine', () => {
  const noCalls = new Proxy({}, { get: () => () => assert.fail('unexpected guest access') })
  assert.equal(createMotion().cells.byteLength, 2 * 65536)
  for (const create of [createQuartz, createSpriteKit]) {
    const oil = create(noCalls)
    assert.equal(oil.cells.byteLength, 65536)
    assert.ok(oil.class_names().length > 0)
    assert.equal(oil.dispatch('_unrelated_symbol'), false)
  }
})

test('full-width nonzero flags survive register transfer even when x() rounds to 2**64', () => {
  const g = guest()
  const allBits = 0xffffffffffffffffn
  const node = g.send('SKNode', 'node')
  g.send(node, 'setHidden:', [allBits])
  assert.equal(g.send(node, 'isHidden'), 1)
  g.send('CATransaction', 'setDisableActions:', [allBits])
  assert.equal(g.send('CATransaction', 'disableActions'), 1)
})

test('nested display links isolate guest clocks, waiter roots and exceptions', () => {
  const a = guest(), b = guest()
  function link(g, fps) {
    const target = g.object('Receiver')
    const ptr = g.send('CADisplayLink', 'displayLinkWithTarget:selector:', [target, g.str('tick:')])
    g.send(ptr, 'setPreferredFramesPerSecond:', [fps])
    for (const name of ['tracking', 'default']) g.send(ptr, 'addToRunLoop:forMode:', [1, g.str(name)])
    g.send(ptr, 'removeFromRunLoop:forMode:', [1, g.str('tracking')])
    assert.equal(g.waiters.length, 1)
    assert.deepEqual(g.waiters[0].roots, [ptr, target])
    return ptr
  }
  const fast = link(a, 120), slow = link(b, 30)
  b.invokeSelector = () => { throw new Error('guest exception') }
  a.invokeSelector = () => {
    assert.throws(() => stepDisplayLinks(b, 8), /guest exception/)
    a.send(fast, 'setFrameInterval:', [2])
  }
  assert.equal(stepDisplayLinks(a, 2), 1)
  assert.deepEqual(a.send(fast, 'timestamp'), [2])
  assert.deepEqual(b.send(slow, 'timestamp'), [8])
  assert.equal(a.waiters[0].until, (2 + 1 / 120) * 1000)
  b.invokeSelector = () => b.send(slow, 'invalidate')
  assert.equal(stepDisplayLinks(b, 9), 1)
  assert.equal(b.waiters.length, 0)
  assert.equal(a.waiters.length, 1)
})

test('scalar pages stop at callbacks and a sibling replacement survives the old transaction', () => {
  const g = guest(), events = []
  const slow = scalar(g, 'opacity', 2)
  const layers = Array.from({ length: 520 }, () => g.object('CALayer'))
  for (const layer of layers) addLayerAnimation(g, layer, slow, 'pulse')
  const first = g.object('CALayer'), second = g.object('CALayer')
  const a = scalar(g, 'zPosition', 1, 100)
  const b = scalar(g, 'zPosition', 1, 101)
  g.send('CATransaction', 'begin')
  g.send('CATransaction', 'setCompletionBlock:', [() => events.push('commit')])
  addLayerAnimation(g, first, a, 'a')
  addLayerAnimation(g, second, b, 'b')
  g.send('CATransaction', 'commit')
  g.invokeSelector = (receiver, selector, ptr, finished) => {
    if (selector !== 'animationDidStop:finished:') return false
    events.push([ptr, finished])
    if (receiver === 100) {
      assert.equal(removeLayerAnimation(g, second, 'b'), true)
      addLayerAnimation(g, second, slow, 'b')
    }
    return true
  }
  assert.equal(stepAnimations(g, 1), 522)
  assert.deepEqual(events, [[a, 1], [b, 0], 'commit'])
  assert.deepEqual(layerAnimationKeys(g, second), ['b'])
  assert.equal(g.rec(second).opacity, 0)
  assert.equal(g.rec(second).zPosition, undefined)
  assert.equal(stepAnimations(g, 1.5), 521)
  for (const p of [layers[0], layers[511], layers[512], layers.at(-1)]) {
    assert.equal(g.rec(p).presentationValues.opacity, 1.5)
    assert.equal(g.rec(p).opacity, 1)
  }
  assert.equal(g.rec(second).opacity, 0.5)
  assert.equal(stepAnimations(g, 3), 521)
  assert.equal(g._animatedLayers.size, 0)
})

test('axis animations read the latest owner frame and preserve independent layer frames', () => {
  const g = guest()
  const owner = g.object('UIView'), a = g.object('CALayer'), b = g.object('CALayer')
  g.rec(owner).frame = { x: 5, y: 10, width: 30, height: 14 }
  g.rec(a).ownerView = g.rec(b).ownerView = owner
  g.rec(a).frame = { x: 15, y: 20, width: 10, height: 8, extra: 'retained' }
  addLayerAnimation(g, a, scalar(g, 'position.x', 2), 'x')
  addLayerAnimation(g, b, scalar(g, 'position.y', 2), 'y')
  assert.equal(stepAnimations(g, 1), 2)
  assert.deepEqual(g.rec(a).position, { x: 1, y: 24 })
  assert.deepEqual(g.rec(b).position, { x: 1, y: 1 })
  assert.deepEqual(g.rec(owner).frame, { x: -4, y: -3, width: 10, height: 8, extra: 'retained' })
  assert.notEqual(g.rec(owner).frame, g.rec(b).frame)
  assert.equal(stepAnimations(g, 1.5), 2)
  assert.deepEqual(g.rec(a).position, { x: 1.5, y: 24 })
  assert.deepEqual(g.rec(b).position, { x: 1, y: 1.5 })
  assert.deepEqual(g.rec(owner).frame, g.rec(b).frame)
})

test('Quartz parses boxed CSS endpoints and publishes the same rounded color to the owning view', () => {
  const g = guest()
  const owner = g.object('UIView'), layer = g.object('CALayer')
  g.rec(layer).ownerView = owner
  const a = g.send('CABasicAnimation', 'animationWithKeyPath:', [g.str('backgroundColor')])
  g.send(a, 'setFromValue:', [g.object('CGColor', '#03050280')])
  g.send(a, 'setToValue:', [g.object('CGColor', ' RGBA( 300, 10, 5.5, .25 ) ')])
  g.send(a, 'setDuration:', [], [2])
  g.send(layer, 'addAnimation:forKey:', [a, g.str('color')])
  for (const [t, css] of [[1, 'rgba(152,8,4,0.376)'], [2, 'rgba(255,10,6,0.25)']]) {
    assert.equal(stepAnimations(g, t), 1)
    assert.equal(g.rec(layer).presentationValues.backgroundColor, css)
    assert.equal(g.rec(layer).backgroundColor, g.rec(owner).backgroundRef)
    assert.equal(g.rec(owner).background, g.rec(g.rec(layer).backgroundColor))
    assert.equal(g.rec(owner).background.value, css)
  }
})

test('flat action runs resume after completion callbacks and use live sibling actions', () => {
  const g = guest()
  const { root } = scene(g)
  const nodes = Array.from({ length: 270 }, () => {
    const p = g.send('SKNode', 'node')
    g.send(root, 'addChild:', [p])
    return p
  })
  const move = g.send('SKAction', 'moveByX:y:duration:', [], [10, 6, 0.5])
  const spin = g.send('SKAction', 'rotateByAngle:duration:', [], [2, 1])
  const group = g.send('SKAction', 'group:', [g.object('NSArray', [move, spin])])
  const repeat = g.send('SKAction', 'repeatAction:count:', [move, 3])
  const key = g.str('motion')
  for (const p of nodes) g.send(p, 'runAction:withKey:', [group, key])
  g.send(nodes[1], 'removeAllActions')
  g.send(nodes[1], 'runAction:completion:', [move, () => {
    g.send(nodes[2], 'runAction:withKey:', [repeat, key])
    g.send(nodes[258], 'setPaused:', [1])
  }])
  assert.equal(stepSpriteKit(g, 0.5), 1)
  assert.equal(g.rec(nodes[0]).zRotation, 1)
  assert.deepEqual(g.rec(nodes[2]).position, { x: 10, y: 6 })
  assert.equal(g.rec(nodes[2]).zRotation, 0)
  assert.deepEqual(g.rec(nodes[258]).position, { x: 0, y: 0 })
  assert.equal(g.rec(nodes[269]).zRotation, 1)
  stepSpriteKit(g, 0.75)
  assert.deepEqual(g.rec(nodes[2]).position, { x: 25, y: 15 })
  assert.equal(g.send(nodes[0], 'hasActions'), 0)
  assert.equal(g.send(nodes[2], 'hasActions'), 1)
  stepSpriteKit(g, 0.25)
  assert.deepEqual(g.rec(nodes[2]).position, { x: 30, y: 18 })
  assert.equal(g.send(nodes[2], 'hasActions'), 0)
})

test('simultaneous finishes retire once and a reentrant completion mounts a child for the current frame', () => {
  const g = guest(), nested = guest()
  const { root } = scene(g)
  scene(nested)
  const move = g.send('SKAction', 'moveByX:y:duration:', [], [1, 2, 0.5])
  const child = g.send('SKNode', 'node')
  g.send(child, 'runAction:', [move])
  const nodes = [], callbacks = []
  for (let i = 0; i < 520; i++) {
    const p = g.send('SKNode', 'node')
    g.send(root, 'addChild:', [p])
    nodes.push(p)
    if (i < 255 || i > 264) g.send(p, 'runAction:', [move])
    else g.send(p, 'runAction:completion:', [move, () => {
      callbacks.push(i)
      assert.equal(g.send(p, 'hasActions'), 0)
      assert.equal(stepSpriteKit(nested, 1), 1)
      if (i === 255) {
        g.send(p, 'addChild:', [child])
        g.send(p, 'runAction:', [move])
      }
      if (i === 256) assert.deepEqual(g.rec(child).position, { x: 1, y: 2 })
    }])
  }
  assert.equal(stepSpriteKit(g, 0.5), 1)
  assert.deepEqual(callbacks, Array.from({ length: 10 }, (_, i) => i + 255))
  for (const p of nodes) {
    assert.deepEqual(g.rec(p).position, { x: 1, y: 2 })
    assert.equal(g.rec(p).actions.length, Number(p === nodes[255]))
  }
  assert.equal(stepSpriteKit(g, 0.5), 1)
  assert.deepEqual(g.rec(nodes[255]).position, { x: 2, y: 4 })
  assert.equal(callbacks.length, 10)
})

test('pending composites respect each speed and hand the whole row back at a child boundary', () => {
  const g = guest()
  const { root } = scene(g)
  const p = g.send('SKNode', 'node'), other = g.send('SKNode', 'node')
  g.send(root, 'addChild:', [p])
  g.send(root, 'addChild:', [other])
  const move = g.send('SKAction', 'moveByX:y:duration:', [], [10, 6, 1])
  const spin = g.send('SKAction', 'rotateByAngle:duration:', [], [2, 2])
  const call = g.send('SKAction', 'runBlock:', [() => g.send(p, 'setZPosition:', [], [7])])
  const seq = g.send('SKAction', 'sequence:', [g.object('NSArray', [move, call])])
  const twice = g.send('SKAction', 'repeatAction:count:', [seq, 2])
  g.send(p, 'runAction:', [twice])
  g.send(other, 'runAction:', [spin])
  g.send(other, 'runAction:', [move])
  stepSpriteKit(g, 0.25)
  g.send(seq, 'setSpeed:', [], [-1])
  g.send(move, 'setSpeed:', [], [-1])
  stepSpriteKit(g, 0.25)
  assert.deepEqual(g.rec(p).position, { x: 2.5, y: 1.5 })
  assert.deepEqual(g.rec(other).position, { x: 2.5, y: 1.5 })
  assert.equal(g.rec(other).zRotation, 0.5)
  g.send(seq, 'setSpeed:', [], [0.5])
  g.send(move, 'setSpeed:', [], [2])
  stepSpriteKit(g, 0.25)
  assert.deepEqual(g.rec(p).position, { x: 5, y: 3 })
  assert.deepEqual(g.rec(other).position, { x: 7.5, y: 4.5 })
  stepSpriteKit(g, 0.75)
  assert.equal(g.rec(p).zPosition, 7)
  assert.deepEqual(g.rec(p).position, { x: 12.5, y: 7.5 })
  assert.deepEqual(g.rec(other).position, { x: 10, y: 6 })
  assert.equal(g.rec(other).zRotation, 1.5)
  assert.equal(g.rec(other).actions.length, 1)
})

test('deep mixed composites unwind through an Oil stack, including a guest callback in the innermost sequence', () => {
  const g = guest(), { root } = scene(g)
  const p = g.send('SKNode', 'node')
  g.send(root, 'addChild:', [p])
  const move = g.send('SKAction', 'moveByX:y:duration:', [], [1, 2, 1])
  let calls = 0
  const call = g.send('SKAction', 'runBlock:', [() => {
    assert.deepEqual(g.send(p, 'position'), [1, 2])
    g.send(p, 'setZRotation:', [], [0.75])
    calls++
  }])
  let action = g.send('SKAction', 'sequence:', [g.object('NSArray', [move, call])])
  for (let i = 0; i < 2048; i++) {
    if (i % 3 === 2) action = g.send('SKAction', 'repeatAction:count:', [action, 1])
    else action = g.send('SKAction', i % 3 ? 'group:' : 'sequence:', [g.object('NSArray', [action])])
  }
  g.send(p, 'runAction:', [action])
  stepSpriteKit(g, 0.5)
  assert.deepEqual(g.rec(p).position, { x: 0.5, y: 1 })
  stepSpriteKit(g, 0.5)
  assert.equal(calls, 1)
  assert.equal(g.rec(p).zRotation, 0.75)
  assert.equal(g.rec(p).actions.length, 0)
})

test('action graph traversal ignores ancestor cycles while preserving repeated siblings', () => {
  const g = guest(), { root } = scene(g)
  const move = g.send('SKAction', 'moveByX:y:duration:', [], [1, 2, 1])
  const group = g.send('SKAction', 'group:', [g.object('NSArray', [move, move])])
  // A malformed graph imported from guest storage can point back to itself.
  g.rec(group).value.actions.unshift(group)
  const seq = g.send('SKAction', 'sequence:', [g.object('NSArray', [group])])
  g.rec(seq).value.actions.unshift(seq)
  assert.ok(g.send(seq, 'reversedAction'))
  g.send(root, 'runAction:', [seq])
  stepSpriteKit(g, 1)
  assert.deepEqual(g.rec(root).position, { x: 2, y: 4 })
  assert.equal(g.rec(root).actions.length, 0)
})

test('node defaults preserve guest-owned fields and allocate fresh geometry and lists', () => {
  const g = guest()
  const a = g.object('SKSpriteNode'), b = g.send('SKSpriteNode', 'node')
  const supplied = g.rec(a)
  supplied.position = { x: 10, y: 20 }
  supplied.alpha = 0
  supplied.speed = 0
  assert.equal(g.send(a, 'init'), a)
  assert.equal(g.rec(a), supplied)
  assert.deepEqual(g.send(a, 'position'), [10, 20])
  assert.deepEqual(g.send(a, 'alpha'), [0])
  assert.deepEqual(g.send(a, 'speed'), [0])
  for (const key of ['size', 'anchorPoint', 'children', 'actions']) {
    assert.notEqual(g.rec(a)[key], g.rec(b)[key])
  }
  const root = g.send('SKNode', 'node')
  g.send(root, 'addChild:', [a])
  g.send(root, 'insertChild:atIndex:', [b, -1])
  assert.deepEqual(g.rec(root).children, [a, b])
  assert.equal(stepSpriteKit(g, undefined, false), 0)
  assert.deepEqual(emitSpriteKitScene(g, undefined), [])
  assert.equal(dispatchSpriteKitTouch(g, null, 'began', 1, 1), null)
  assert.equal(addLayerAnimation(g, null, undefined), false)
  assert.deepEqual(layerAnimationKeys(g, undefined), [])
})

test('scene traversal preserves stable z order, literal wildcard punctuation and hit order across rows', () => {
  const g = guest()
  const { view, root } = scene(g)
  const color = g.object('UIColor', '#123456')
  function add(parent, name) {
    const p = g.send('SKSpriteNode', 'spriteNodeWithColor:size:', [color], [10, 8])
    g.send(p, 'setName:', [g.str(name)])
    g.send(parent, 'addChild:', [p])
    return p
  }
  const row = Array.from({ length: 245 }, (_, i) => add(root, 'tile.' + i))
  const parent = row[119]
  const first = add(parent, '[a]+😀'), last = add(parent, '[a]+XY')
  const found = []
  g.send(root, 'enumerateChildNodesWithName:usingBlock:', [g.str('//[a]+??'), p => {
    found.push(p)
    if (p === first) g.send(last, 'setName:', [g.str('SKScene')])
  }])
  assert.deepEqual(found, [first, last])
  assert.equal(g.send(root, 'childNodeWithName:', [g.str('tile.119/SK*')]), last)
  g.send(last, 'setUserInteractionEnabled:', [1])
  g.send(first, 'setUserInteractionEnabled:', [1])
  g.send(parent, 'setPosition:', [], [50, 20])
  g.send(parent, 'setAlpha:', [], [0.5])
  g.send(parent, 'setZRotation:', [], [Math.PI / 2])
  g.send(parent, 'setZPosition:', [], [1])
  g.send(last, 'setPosition:', [], [2, 0])
  const elements = emitSpriteKitScene(g, view)
  assert.deepEqual(elements.slice(-3).map(el => el.node), [parent, first, last])
  assert.equal(elements.at(-1).opacity, 0.5)
  assert.deepEqual(elements.at(-1).bounds, { x: 52, y: 85, width: 10, height: 8 })
  assert.equal(g.send(root, 'atPoint:', [], [50, 22]), last)
  g.invokeSelector = (p, s) => p === last && s === 'touchesBegan:withEvent:'
  const hit = dispatchSpriteKitTouch(g, view, 'began', 50, 78)
  assert.equal(hit.deliveredTo, last)
  assert.deepEqual(g.send(hit.touch, 'locationInNode:', [last]), [0, 0])
})

test('sprite cycles are rejected beyond the world transform window without losing the previous parent', () => {
  const g = guest()
  const { root } = scene(g)
  let p = root
  for (let i = 0; i < 265; i++) {
    const child = g.send('SKNode', 'node')
    g.send(p, 'addChild:', [child])
    p = child
  }
  g.send(p, 'addChild:', [root])
  assert.equal(g.send(root, 'parent'), 0)
  assert.deepEqual(g.rec(p).children, [])
  assert.equal(stepSpriteKit(g, 0), 1)
})
