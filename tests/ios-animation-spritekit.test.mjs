import test from 'node:test'
import assert from 'node:assert/strict'
import {
  animationHostNames,
  isAnimationClass,
  animationImport,
  animationMessage,
  stepDisplayLinks,
  stepAnimations,
  addLayerAnimation,
  removeLayerAnimation,
  removeAllLayerAnimations,
  layerAnimationKeys,
} from '../runtime/ios/animation.mjs'
import {
  spriteKitHostNames,
  isSpriteKitClass,
  spriteKitImport,
  spriteKitMessage,
  stepSpriteKit,
  dispatchSpriteKitTouch,
  emitSpriteKitScene,
} from '../runtime/ios/spritekit.mjs'

// Minimal deterministic ARM64/ObjC guest mock matching the exact runtime/ios ABI:
// g.objects, g.object, g.x(i), g.reg(i,v), g.double(i,v), g.ret(...), g.call(imp,regs),
// g.read/g.write/g.put/g.put8/g.ptr/g.word/g.alloc, g.string, g.waiters, g.info.
function createMockGuest() {
  const f32 = new Float32Array(1)
  const u32 = new Uint32Array(f32.buffer)
  const f64 = new Float64Array(1)
  const u64 = new BigUint64Array(f64.buffer)

  let nextAddr = 0x10000
  const mem = new Map() // byte address -> byte value
  const words = new Map() // word address -> BigInt
  const cStrings = new Map() // ptr -> string
  const xRegs = new BigUint64Array(32)
  const dRegs = new Float64Array(32)
  const sRegs = new Float32Array(32)
  const symbols = new Map()
  const names = new Map()
  const objects = new Map()
  const methods = new Map() // `${cls}:${sel}` -> { imp, sel }
  const imps = new Map() // imp -> fn(regs)
  const logs = []

  const g = {
    objects,
    symbols,
    names,
    waiters: [],
    dirty: false,
    options: {},
    logs,
    alloc(bytes = 64) {
      const addr = nextAddr
      nextAddr += Math.max(16, (bytes + 15) & ~15)
      return addr
    },
    symbol(name) {
      let p = symbols.get(name)
      if (!p) {
        p = g.alloc(16)
        symbols.set(name, p)
        names.set(p, name)
      }
      return p
    },
    cString(str) {
      const p = g.alloc(str.length + 1)
      cStrings.set(p, str)
      return p
    },
    string(ptr) {
      if (cStrings.has(ptr)) return cStrings.get(ptr)
      const rec = objects.get(ptr)
      if (rec && typeof rec.value === 'string') return rec.value
      return ''
    },
    put(addr, ...vals) {
      for (let i = 0; i < vals.length; i++) {
        words.set(addr + i * 8, BigInt.asUintN(64, BigInt(vals[i])))
      }
    },
    put8(addr, byte) {
      mem.set(addr, byte & 0xff)
    },
    read(addr, len) {
      const out = new Uint8Array(len)
      for (let i = 0; i < len; i++) out[i] = mem.get(addr + i) || 0
      return out
    },
    write(addr, bytes) {
      for (let i = 0; i < bytes.length; i++) mem.set(addr + i, bytes[i])
    },
    word(addr) {
      return words.get(addr) ?? 0n
    },
    ptr(addr) {
      return Number(words.get(addr) ?? 0n)
    },
    object(name, value, cls = 0) {
      const addr = g.alloc(64)
      const isa = cls || g.symbol('_OBJC_CLASS_$_' + name)
      g.put(addr, isa)
      objects.set(addr, { name, value, cls: cls || isa })
      return addr
    },
    objName(addr) {
      const rec = objects.get(addr)
      if (rec?.name) return rec.name
      const sym = names.get(addr)
      if (sym?.startsWith('_OBJC_CLASS_$_')) return sym.slice(14)
      return sym || ''
    },
    cls(name) {
      return g.symbol('_OBJC_CLASS_$_' + name)
    },
    defineMethod(clsPtr, selector, fn) {
      const imp = g.alloc(16)
      const sel = g.cString(selector)
      methods.set(`${clsPtr}:${selector}`, { imp, sel })
      imps.set(imp, fn)
      return { imp, sel }
    },
    method(clsPtr, selector) {
      return methods.get(`${clsPtr}:${selector}`) || null
    },
    makeBlock(fn) {
      const block = g.alloc(32)
      const imp = g.alloc(16)
      g.put(block, g.symbol('__NSConcreteGlobalBlock'), 0, imp, 0)
      imps.set(imp, fn)
      return block
    },
    reg(index, value) {
      if (typeof index === 'number') {
        if (value === undefined) return xRegs[index]
        xRegs[index] = BigInt.asUintN(64, BigInt(value))
        return
      }
      if (typeof index === 'string' && index.startsWith('S')) {
        const i = Number(index.slice(1))
        if (value === undefined) {
          f32[0] = sRegs[i]
          return BigInt(u32[0])
        }
        u32[0] = Number(BigInt(value) & 0xffffffffn) >>> 0
        sRegs[i] = f32[0]
        return
      }
      if (typeof index === 'string' && index.startsWith('D')) {
        const i = Number(index.slice(1))
        if (value === undefined) {
          f64[0] = dRegs[i]
          return u64[0]
        }
        u64[0] = BigInt.asUintN(64, BigInt(value))
        dRegs[i] = f64[0]
        return
      }
      return 0n
    },
    x(i) {
      return Number(g.reg(i))
    },
    double(i, value) {
      if (value === undefined) return dRegs[i]
      dRegs[i] = Number(value)
    },
    ret(...vals) {
      for (let i = 0; i < vals.length; i++) g.reg(i, vals[i])
    },
    call(imp, regs = {}) {
      const fn = imps.get(imp)
      if (!fn) return [0n]
      // Decode D0 back into float64 for convenient inspection in callbacks
      const decoded = { ...regs }
      if ('D0' in regs) {
        u64[0] = BigInt.asUintN(64, BigInt(regs.D0))
        decoded.D0Float = f64[0]
      }
      const res = fn(decoded)
      return [res !== undefined ? BigInt(res) : 0n]
    },
    info(topic, data) {
      logs.push({ topic, data })
    },
  }

  // Helper to send ObjC message with args
  g.msg = (handler, receiver, selector, { x = [], d = [], s = [] } = {}) => {
    xRegs.fill(0n)
    dRegs.fill(0)
    sRegs.fill(0)
    g.reg(0, receiver)
    for (let i = 0; i < x.length; i++) g.reg(2 + i, x[i])
    for (let i = 0; i < d.length; i++) g.double(i, d[i])
    for (let i = 0; i < s.length; i++) {
      f32[0] = s[i]
      g.reg('S' + i, u32[0])
    }
    const ok = handler(g, receiver, selector)
    assert.equal(ok, true, `Expected handler to handle ${g.objName(receiver)}.${selector}`)
    return g.x(0)
  }

  g.nsString = s => g.object('NSString', s)
  g.nsNumber = n => g.object('NSNumber', n)
  g.nsArray = arr => g.object('NSArray', arr)
  g.uiColor = css => g.object('UIColor', css)

  return g
}

// ============================================================================
// 1. CoreAnimation & CADisplayLink Tests
// ============================================================================

test('CADisplayLink steps at 60Hz and 120Hz, manages waiters, and honors pause/invalidate', () => {
  const g = createMockGuest()
  assert.equal(isAnimationClass('CADisplayLink'), true)
  assert.equal(animationHostNames.has('CABasicAnimation'), true)

  const targetCls = g.cls('FrameController')
  const target = g.object('FrameController', {}, targetCls)
  const ticks = []
  const { sel } = g.defineMethod(targetCls, 'onFrame:', regs => {
    const linkPtr = regs[2]
    g.msg(animationMessage, linkPtr, 'timestamp')
    const ts = g.double(0)
    g.msg(animationMessage, linkPtr, 'targetTimestamp')
    const targetTs = g.double(0)
    g.msg(animationMessage, linkPtr, 'duration')
    const dur = g.double(0)
    ticks.push({ linkPtr, ts, targetTs, dur })
  })

  // Create displayLink and add to run loop
  const link = g.msg(animationMessage, g.cls('CADisplayLink'), 'displayLinkWithTarget:selector:', {
    x: [target, sel],
  })
  assert.ok(link > 0)
  assert.equal(g.waiters.length, 0)

  const runLoop = g.object('NSRunLoop', {})
  g.msg(animationMessage, link, 'addToRunLoop:forMode:', {
    x: [runLoop, g.nsString('NSRunLoopCommonModes')],
  })
  assert.equal(g.waiters.length, 1)
  assert.equal(g.waiters[0].reason, 'dispatch')
  assert.equal(g.waiters[0].kind, 'displaylink')
  assert.equal(g.waiters[0].fps, 60)

  // Step 60Hz: t = 0.000 fires immediately, t = 0.008 too early, t = 1/60 fires second tick
  assert.equal(stepDisplayLinks(g, 0.0), 1)
  assert.equal(stepDisplayLinks(g, 0.008), 0)
  assert.equal(stepDisplayLinks(g, 1 / 60), 1)
  assert.equal(ticks.length, 2)
  assert.ok(Math.abs(ticks[1].dur - 1 / 60) < 1e-6)
  assert.ok(Math.abs(ticks[1].targetTs - 2 / 60) < 1e-6)

  // _CACurrentMediaTime reflects stepped simulation clock
  assert.equal(animationImport(g, '_CACurrentMediaTime'), true)
  assert.ok(Math.abs(g.double(0) - 1 / 60) < 1e-6)

  // Switch to 120Hz via preferredFramesPerSecond
  g.msg(animationMessage, link, 'setPreferredFramesPerSecond:', { x: [120] })
  assert.equal(g.msg(animationMessage, link, 'preferredFramesPerSecond'), 120)
  assert.equal(g.waiters[0].fps, 120)

  // Now 1/120s later should fire!
  assert.equal(stepDisplayLinks(g, 1 / 60 + 1 / 120), 1)
  assert.equal(ticks.length, 3)
  assert.ok(Math.abs(ticks[2].dur - 1 / 120) < 1e-6)

  // preferredFrameRateRange via _CAFrameRateRangeMake
  g.reg('S0', 0); g.reg('S1', 0); g.reg('S2', 0)
  const f32 = new Float32Array([30, 120, 60])
  const u32 = new Uint32Array(f32.buffer)
  g.reg('S0', u32[0]); g.reg('S1', u32[1]); g.reg('S2', u32[2])
  assert.equal(animationImport(g, '_CAFrameRateRangeMake'), true)
  g.msg(animationMessage, link, 'setPreferredFrameRateRange:', { s: [30, 120, 60] })
  g.msg(animationMessage, link, 'preferredFrameRateRange')
  const readF = idx => {
    const out = new Uint32Array([Number(g.reg('S' + idx) & 0xffffffffn)])
    return new Float32Array(out.buffer)[0]
  }
  assert.deepEqual([readF(0), readF(1), readF(2)], [30, 120, 60])

  // Pause stops firing and removes waiter
  g.msg(animationMessage, link, 'setPaused:', { x: [1] })
  assert.equal(g.msg(animationMessage, link, 'isPaused'), 1)
  assert.equal(g.waiters.length, 0)
  assert.equal(stepDisplayLinks(g, 1.0), 0)
  assert.equal(ticks.length, 3)

  // Unpause re-adds waiter and resumes firing
  g.msg(animationMessage, link, 'setPaused:', { x: [0] })
  assert.equal(g.waiters.length, 1)
  assert.equal(stepDisplayLinks(g, 1.1), 1)
  assert.equal(ticks.length, 4)

  // Invalidate permanently disables and removes waiter
  g.msg(animationMessage, link, 'invalidate')
  assert.equal(g.waiters.length, 0)
  assert.equal(stepDisplayLinks(g, 2.0), 0)
  assert.equal(ticks.length, 4)
})

test('CABasicAnimation, CASpringAnimation, CAKeyframeAnimation, CAAnimationGroup, and CATransaction interpolate and fire callbacks', () => {
  const g = createMockGuest()
  g._mediaTimeSec = 10.0

  const layerPtr = g.object('CALayer', {})
  const layer = g.objects.get(layerPtr)
  layer.opacity = 1.0
  layer.cornerRadius = 0
  layer.position = { x: 0, y: 0 }

  // Delegate tracking animationDidStart: & animationDidStop:finished:
  const delCls = g.cls('AnimDelegate')
  const delegate = g.object('AnimDelegate', {}, delCls)
  const events = []
  g.defineMethod(delCls, 'animationDidStart:', regs => events.push({ ev: 'start', anim: regs[2] }))
  g.defineMethod(delCls, 'animationDidStop:finished:', regs => events.push({ ev: 'stop', anim: regs[2], finished: regs[3] }))

  // CATransaction with completion block & custom duration
  let txCompleted = 0
  const txBlock = g.makeBlock(() => { txCompleted++ })
  g.msg(animationMessage, g.cls('CATransaction'), 'begin')
  g.msg(animationMessage, g.cls('CATransaction'), 'setAnimationDuration:', { d: [0.5] })
  g.msg(animationMessage, g.cls('CATransaction'), 'animationDuration')
  assert.equal(g.double(0), 0.5)
  g.msg(animationMessage, g.cls('CATransaction'), 'setCompletionBlock:', { x: [txBlock] })

  // CABasicAnimation inheriting 0.5s transaction duration, easeInEaseOut timing
  const fadeAnim = g.msg(animationMessage, g.cls('CABasicAnimation'), 'animationWithKeyPath:', {
    x: [g.nsString('opacity')],
  })
  const easeFn = g.msg(animationMessage, g.cls('CAMediaTimingFunction'), 'functionWithName:', {
    x: [g.nsString('easeInEaseOut')],
  })
  g.msg(animationMessage, fadeAnim, 'setFromValue:', { x: [g.nsNumber(0.0)] })
  g.msg(animationMessage, fadeAnim, 'setToValue:', { x: [g.nsNumber(1.0)] })
  g.msg(animationMessage, fadeAnim, 'setTimingFunction:', { x: [easeFn] })
  g.msg(animationMessage, fadeAnim, 'setDelegate:', { x: [delegate] })

  assert.equal(addLayerAnimation(g, layerPtr, fadeAnim, 'fadeIn'), true)
  assert.deepEqual(layerAnimationKeys(g, layerPtr), ['fadeIn'])
  assert.equal(events.length, 1)
  assert.equal(events[0].ev, 'start')

  // Commit transaction: completion should NOT fire yet because fadeIn is still active
  g.msg(animationMessage, g.cls('CATransaction'), 'commit')
  assert.equal(txCompleted, 0)

  // Step halfway (t = 10.25 -> rawT = 0.5, easeInEaseOut(0.5) == 0.5)
  stepAnimations(g, 10.25)
  assert.ok(Math.abs(layer.opacity - 0.5) < 0.02, `expected ~0.5, got ${layer.opacity}`)
  assert.equal(txCompleted, 0)

  // Step to end (t = 10.50 -> complete!)
  stepAnimations(g, 10.5)
  assert.equal(layer.opacity, 1.0)
  assert.deepEqual(layerAnimationKeys(g, layerPtr), [])
  assert.equal(events.length, 2)
  assert.equal(events[1].ev, 'stop')
  assert.equal(events[1].finished, 1)
  assert.equal(txCompleted, 1)

  // CASpringAnimation: underdamped spring overshoots target before settling
  const spring = g.msg(animationMessage, g.cls('CASpringAnimation'), 'animationWithKeyPath:', {
    x: [g.nsString('position.x')],
  })
  g.msg(animationMessage, spring, 'setMass:', { d: [1.0] })
  g.msg(animationMessage, spring, 'setStiffness:', { d: [180.0] })
  g.msg(animationMessage, spring, 'setDamping:', { d: [10.0] })
  g.msg(animationMessage, spring, 'setInitialVelocity:', { d: [2.0] })
  g.msg(animationMessage, spring, 'settlingDuration')
  const settling = g.double(0)
  assert.ok(settling > 0.3 && settling < 3.0, `settlingDuration=${settling}`)

  g.msg(animationMessage, spring, 'setFromValue:', { x: [g.nsNumber(0)] })
  g.msg(animationMessage, spring, 'setToValue:', { x: [g.nsNumber(100)] })
  addLayerAnimation(g, layerPtr, spring, 'springX')

  let maxSeenX = 0
  for (let i = 1; i <= 40; i++) {
    stepAnimations(g, 10.5 + i * (settling / 40))
    if (layer.position.x > maxSeenX) maxSeenX = layer.position.x
  }
  assert.ok(maxSeenX > 102, `expected underdamped spring overshoot > 102, got ${maxSeenX}`)
  assert.ok(Math.abs(layer.position.x - 100) < 1e-6, `expected settled at 100, got ${layer.position.x}`)

  // CAKeyframeAnimation + CAAnimationGroup
  const kf = g.msg(animationMessage, g.cls('CAKeyframeAnimation'), 'animationWithKeyPath:', {
    x: [g.nsString('cornerRadius')],
  })
  g.msg(animationMessage, kf, 'setValues:', { x: [g.nsArray([g.nsNumber(0), g.nsNumber(20), g.nsNumber(10)])] })
  g.msg(animationMessage, kf, 'setKeyTimes:', { x: [g.nsArray([g.nsNumber(0), g.nsNumber(0.5), g.nsNumber(1.0)])] })

  const scaleAnim = g.msg(animationMessage, g.cls('CABasicAnimation'), 'animationWithKeyPath:', {
    x: [g.nsString('transform.scale')],
  })
  g.msg(animationMessage, scaleAnim, 'setFromValue:', { x: [g.nsNumber(1.0)] })
  g.msg(animationMessage, scaleAnim, 'setToValue:', { x: [g.nsNumber(2.0)] })

  const group = g.msg(animationMessage, g.cls('CAAnimationGroup'), 'animation')
  g.msg(animationMessage, group, 'setDuration:', { d: [1.0] })
  g.msg(animationMessage, group, 'setAnimations:', { x: [g.nsArray([kf, scaleAnim])] })

  const tBase = 20.0
  g._mediaTimeSec = tBase
  addLayerAnimation(g, layerPtr, group, 'combo')
  stepAnimations(g, tBase + 0.5)
  assert.ok(Math.abs(layer.cornerRadius - 20) < 1e-5)
  assert.ok(Math.abs(layer.transformProps['transform.scale'] - 1.5) < 1e-5)
  stepAnimations(g, tBase + 1.0)
  assert.ok(Math.abs(layer.cornerRadius - 10) < 1e-5)
  assert.ok(Math.abs(layer.transformProps['transform.scale'] - 2.0) < 1e-5)

  // Cancelling an active animation delivers finished = 0
  const cancelAnim = g.msg(animationMessage, g.cls('CABasicAnimation'), 'animationWithKeyPath:', {
    x: [g.nsString('opacity')],
  })
  g.msg(animationMessage, cancelAnim, 'setDuration:', { d: [2.0] })
  g.msg(animationMessage, cancelAnim, 'setFromValue:', { x: [g.nsNumber(1)] })
  g.msg(animationMessage, cancelAnim, 'setToValue:', { x: [g.nsNumber(0)] })
  g.msg(animationMessage, cancelAnim, 'setDelegate:', { x: [delegate] })
  addLayerAnimation(g, layerPtr, cancelAnim, 'cancellable')
  assert.equal(removeLayerAnimation(g, layerPtr, 'cancellable'), true)
  const lastEv = events[events.length - 1]
  assert.equal(lastEv.ev, 'stop')
  assert.equal(lastEv.finished, 0)

  // Empty CATransaction fires completion block synchronously on commit
  let emptyTxFired = 0
  g.msg(animationMessage, g.cls('CATransaction'), 'begin')
  g.msg(animationMessage, g.cls('CATransaction'), 'setDisableActions:', { x: [1] })
  assert.equal(g.msg(animationMessage, g.cls('CATransaction'), 'disableActions'), 1)
  g.msg(animationMessage, g.cls('CATransaction'), 'setCompletionBlock:', { x: [g.makeBlock(() => { emptyTxFired++ })] })
  g.msg(animationMessage, g.cls('CATransaction'), 'commit')
  assert.equal(emptyTxFired, 1)

  removeAllLayerAnimations(g, layerPtr)
  assert.deepEqual(layerAnimationKeys(g, layerPtr), [])
})

// ============================================================================
// 2. SpriteKit 2D Game Loop Tests
// ============================================================================

test('SpriteKit full multi-frame game loop: SKView, SKScene, sprites/labels/shapes, SKAction, physics + contact delegate, hit-testing, touches & emitSpriteKitScene', () => {
  const g = createMockGuest()
  assert.equal(isSpriteKitClass('SKView'), true)
  assert.equal(spriteKitHostNames.has('SKPhysicsContact'), true)

  // Subclass SKScene to verify didMoveToView:, update:, didEvaluateActions, didSimulatePhysics, touchesBegan:withEvent:
  const sceneCls = g.cls('ArcadeScene')
  const lifecycle = { moved: 0, updates: [], evaluated: 0, simulated: 0, touches: [] }
  g.defineMethod(sceneCls, 'didMoveToView:', regs => { lifecycle.moved++; assert.ok(regs[2] > 0) })
  g.defineMethod(sceneCls, 'update:', regs => { lifecycle.updates.push(regs.D0Float) })
  g.defineMethod(sceneCls, 'didEvaluateActions', () => { lifecycle.evaluated++ })
  g.defineMethod(sceneCls, 'didSimulatePhysics', () => { lifecycle.simulated++ })
  g.defineMethod(sceneCls, 'touchesBegan:withEvent:', regs => {
    const touchesSet = regs[2]
    const touch = g.msg(spriteKitMessage, touchesSet, 'anyObject')
    g.msg(spriteKitMessage, touch, 'locationInNode:', { x: [regs[0]] })
    lifecycle.touches.push({ x: g.double(0), y: g.double(1) })
  })

  // Create SKView (400x600) & ArcadeScene (400x600)
  const skView = g.msg(spriteKitMessage, g.cls('SKView'), 'alloc')
  g.msg(spriteKitMessage, skView, 'initWithFrame:', { d: [0, 0, 400, 600] })
  g.msg(spriteKitMessage, skView, 'setShowsFPS:', { x: [1] })
  g.msg(spriteKitMessage, skView, 'setShowsNodeCount:', { x: [1] })

  const scene = g.object('SKScene', undefined, sceneCls)
  g.objects.get(scene).base = 'SKScene'
  g.msg(spriteKitMessage, scene, 'initWithSize:', { d: [400, 600] })
  g.msg(spriteKitMessage, scene, 'setBackgroundColor:', { x: [g.uiColor('#101828')] })

  // Present scene with transition
  const transition = g.msg(spriteKitMessage, g.cls('SKTransition'), 'fadeWithDuration:', { d: [0.3] })
  g.msg(spriteKitMessage, skView, 'presentScene:transition:', { x: [scene, transition] })
  assert.equal(lifecycle.moved, 1)
  assert.equal(g.msg(spriteKitMessage, skView, 'scene'), scene)
  assert.equal(g.msg(spriteKitMessage, scene, 'view'), skView)

  // --- Sprites, Labels, Shapes & Hierarchy ---
  const hero = g.msg(spriteKitMessage, g.cls('SKSpriteNode'), 'spriteNodeWithColor:size:', {
    x: [g.uiColor('#22c55e')],
    d: [40, 40],
  })
  g.msg(spriteKitMessage, hero, 'setName:', { x: [g.nsString('hero')] })
  g.msg(spriteKitMessage, hero, 'setPosition:', { d: [100, 200] })
  g.msg(spriteKitMessage, hero, 'setZPosition:', { d: [10] })
  g.msg(spriteKitMessage, scene, 'addChild:', { x: [hero] })
  assert.equal(g.msg(spriteKitMessage, hero, 'parent'), scene)
  assert.equal(g.msg(spriteKitMessage, hero, 'scene'), scene)

  const scoreLabel = g.msg(spriteKitMessage, g.cls('SKLabelNode'), 'labelNodeWithText:', {
    x: [g.nsString('SCORE 0')],
  })
  g.msg(spriteKitMessage, scoreLabel, 'setName:', { x: [g.nsString('hud_score')] })
  g.msg(spriteKitMessage, scoreLabel, 'setFontName:', { x: [g.nsString('AvenirNext-Bold')] })
  g.msg(spriteKitMessage, scoreLabel, 'setFontSize:', { d: [24] })
  g.msg(spriteKitMessage, scoreLabel, 'setFontColor:', { x: [g.uiColor('#facc15')] })
  g.msg(spriteKitMessage, scoreLabel, 'setPosition:', { d: [200, 560] })
  g.msg(spriteKitMessage, scoreLabel, 'setZPosition:', { d: [100] })
  g.msg(spriteKitMessage, scene, 'addChild:', { x: [scoreLabel] })

  const badge = g.msg(spriteKitMessage, g.cls('SKShapeNode'), 'shapeNodeWithRectOfSize:cornerRadius:', {
    d: [120, 40, 12],
  })
  g.msg(spriteKitMessage, badge, 'setName:', { x: [g.nsString('hud_badge')] })
  g.msg(spriteKitMessage, badge, 'setFillColor:', { x: [g.uiColor('rgba(30,41,59,0.8)')] })
  g.msg(spriteKitMessage, badge, 'setStrokeColor:', { x: [g.uiColor('#38bdf8')] })
  g.msg(spriteKitMessage, badge, 'setLineWidth:', { d: [2] })
  g.msg(spriteKitMessage, badge, 'setPosition:', { d: [200, 560] })
  g.msg(spriteKitMessage, badge, 'setZPosition:', { d: [50] })
  g.msg(spriteKitMessage, scene, 'addChild:', { x: [badge] })

  // Hidden node should not appear in emitSpriteKitScene or nodesAtPoint:
  const hiddenGhost = g.msg(spriteKitMessage, g.cls('SKSpriteNode'), 'spriteNodeWithColor:size:', {
    x: [g.uiColor('#ff0000')],
    d: [40, 40],
  })
  g.msg(spriteKitMessage, hiddenGhost, 'setName:', { x: [g.nsString('ghost')] })
  g.msg(spriteKitMessage, hiddenGhost, 'setPosition:', { d: [100, 200] })
  g.msg(spriteKitMessage, hiddenGhost, 'setZPosition:', { d: [20] })
  g.msg(spriteKitMessage, hiddenGhost, 'setHidden:', { x: [1] })
  g.msg(spriteKitMessage, scene, 'addChild:', { x: [hiddenGhost] })

  // Texture sprite
  const tex = g.msg(spriteKitMessage, g.cls('SKTexture'), 'textureWithImageNamed:', { x: [g.nsString('coin.png')] })
  g.msg(spriteKitMessage, tex, 'size')
  assert.deepEqual([g.double(0), g.double(1)], [64, 64])
  const coin = g.msg(spriteKitMessage, g.cls('SKSpriteNode'), 'spriteNodeWithTexture:size:', { x: [tex], d: [24, 24] })
  g.msg(spriteKitMessage, coin, 'setName:', { x: [g.nsString('coin')] })
  g.msg(spriteKitMessage, coin, 'setPosition:', { d: [100, 200] })
  g.msg(spriteKitMessage, coin, 'setZPosition:', { d: [5] })
  g.msg(spriteKitMessage, scene, 'addChild:', { x: [coin] })

  // Wildcard lookup & enumerateChildNodesWithName:usingBlock:
  assert.equal(g.msg(spriteKitMessage, scene, 'childNodeWithName:', { x: [g.nsString('hero')] }), hero)
  const hudFound = []
  g.msg(spriteKitMessage, scene, 'enumerateChildNodesWithName:usingBlock:', {
    x: [g.nsString('hud_*'), g.makeBlock(regs => hudFound.push(regs[1]))],
  })
  assert.deepEqual(hudFound, [scoreLabel, badge])

  // Hit-testing: nodesAtPoint:(100, 200) -> hero (z=10), coin (z=5), scene (z=0), excluding hiddenGhost!
  const hitArrPtr = g.msg(spriteKitMessage, scene, 'nodesAtPoint:', { d: [100, 200] })
  const hitArr = g.objects.get(hitArrPtr).value
  assert.deepEqual(hitArr, [hero, coin, scene])
  assert.equal(g.msg(spriteKitMessage, scene, 'atPoint:', { d: [100, 200] }), hero)
  assert.equal(g.msg(spriteKitMessage, hero, 'intersectsNode:', { x: [coin] }), 1)
  assert.equal(g.msg(spriteKitMessage, hero, 'intersectsNode:', { x: [badge] }), 0)

  // --- SKAction: sequence + group + repeatForever + runBlock + playSound + completion ---
  let blockRan = 0
  let seqDone = 0
  const moveRight = g.msg(spriteKitMessage, g.cls('SKAction'), 'moveByX:y:duration:', { d: [100, 0, 0.5] })
  const scaleUp = g.msg(spriteKitMessage, g.cls('SKAction'), 'scaleTo:duration:', { d: [2.0, 0.5] })
  const grp = g.msg(spriteKitMessage, g.cls('SKAction'), 'group:', { x: [g.nsArray([moveRight, scaleUp])] })
  const playSfx = g.msg(spriteKitMessage, g.cls('SKAction'), 'playSoundFileNamed:waitForCompletion:', {
    x: [g.nsString('jump.wav'), 0],
  })
  const runBlk = g.msg(spriteKitMessage, g.cls('SKAction'), 'runBlock:', { x: [g.makeBlock(() => { blockRan++ })] })
  const fadeHalf = g.msg(spriteKitMessage, g.cls('SKAction'), 'fadeAlphaTo:duration:', { d: [0.5, 0.5] })
  const seq = g.msg(spriteKitMessage, g.cls('SKAction'), 'sequence:', { x: [g.nsArray([grp, playSfx, runBlk, fadeHalf])] })

  g.msg(spriteKitMessage, hero, 'runAction:completion:', { x: [seq, g.makeBlock(() => { seqDone++ })] })
  assert.equal(g.msg(spriteKitMessage, hero, 'hasActions'), 1)

  // Spinning coin using repeatActionForever:
  const spin = g.msg(spriteKitMessage, g.cls('SKAction'), 'rotateByAngle:duration:', { d: [Math.PI, 1.0] })
  const spinForever = g.msg(spriteKitMessage, g.cls('SKAction'), 'repeatActionForever:', { x: [spin] })
  g.msg(spriteKitMessage, coin, 'runAction:withKey:', { x: [spinForever, g.nsString('spin')] })
  assert.equal(g.msg(spriteKitMessage, coin, 'actionForKey:', { x: [g.nsString('spin')] }), spinForever)

  // --- 2D Physics: Ball falling onto static floor with collision + contact delegate ---
  const world = g.msg(spriteKitMessage, scene, 'physicsWorld')
  g.msg(spriteKitMessage, world, 'setGravity:', { d: [0, -200] })

  const contactDelCls = g.cls('PhysicsHandler')
  const contactDelegate = g.object('PhysicsHandler', {}, contactDelCls)
  const contacts = []
  g.defineMethod(contactDelCls, 'didBeginContact:', regs => {
    const c = regs[2]
    const bA = g.msg(spriteKitMessage, c, 'bodyA')
    const bB = g.msg(spriteKitMessage, c, 'bodyB')
    g.msg(spriteKitMessage, c, 'collisionImpulse')
    const imp = g.double(0)
    contacts.push({ bA, bB, imp })
  })
  g.msg(spriteKitMessage, world, 'setContactDelegate:', { x: [contactDelegate] })

  const CAT_BALL = 1 << 0
  const CAT_GROUND = 1 << 1

  const ball = g.msg(spriteKitMessage, g.cls('SKShapeNode'), 'shapeNodeWithCircleOfRadius:', { d: [20] })
  g.msg(spriteKitMessage, ball, 'setName:', { x: [g.nsString('ball')] })
  g.msg(spriteKitMessage, ball, 'setFillColor:', { x: [g.uiColor('#ef4444')] })
  g.msg(spriteKitMessage, ball, 'setPosition:', { d: [200, 120] })
  g.msg(spriteKitMessage, ball, 'setZPosition:', { d: [15] })
  const ballBody = g.msg(spriteKitMessage, g.cls('SKPhysicsBody'), 'bodyWithCircleOfRadius:', { d: [20] })
  g.msg(spriteKitMessage, ballBody, 'setRestitution:', { d: [0.8] })
  g.msg(spriteKitMessage, ballBody, 'setCategoryBitMask:', { x: [CAT_BALL] })
  g.msg(spriteKitMessage, ballBody, 'setCollisionBitMask:', { x: [CAT_GROUND] })
  g.msg(spriteKitMessage, ballBody, 'setContactTestBitMask:', { x: [CAT_GROUND] })
  g.msg(spriteKitMessage, ball, 'setPhysicsBody:', { x: [ballBody] })
  g.msg(spriteKitMessage, scene, 'addChild:', { x: [ball] })
  assert.equal(g.msg(spriteKitMessage, ballBody, 'node'), ball)

  const ground = g.msg(spriteKitMessage, g.cls('SKSpriteNode'), 'spriteNodeWithColor:size:', {
    x: [g.uiColor('#475569')],
    d: [400, 40],
  })
  g.msg(spriteKitMessage, ground, 'setName:', { x: [g.nsString('ground')] })
  g.msg(spriteKitMessage, ground, 'setPosition:', { d: [200, 20] })
  g.msg(spriteKitMessage, ground, 'setZPosition:', { d: [1] })
  const groundBody = g.msg(spriteKitMessage, g.cls('SKPhysicsBody'), 'bodyWithRectangleOfSize:', { d: [400, 40] })
  g.msg(spriteKitMessage, groundBody, 'setDynamic:', { x: [0] })
  g.msg(spriteKitMessage, groundBody, 'setAffectedByGravity:', { x: [0] })
  g.msg(spriteKitMessage, groundBody, 'setCategoryBitMask:', { x: [CAT_GROUND] })
  g.msg(spriteKitMessage, groundBody, 'setCollisionBitMask:', { x: [CAT_BALL] })
  g.msg(spriteKitMessage, groundBody, 'setContactTestBitMask:', { x: [CAT_BALL] })
  g.msg(spriteKitMessage, ground, 'setPhysicsBody:', { x: [groundBody] })
  g.msg(spriteKitMessage, scene, 'addChild:', { x: [ground] })

  // Step 60 frames (1.0 second at 60Hz)
  const dt = 1 / 60
  for (let f = 0; f < 60; f++) {
    assert.equal(stepSpriteKit(g, dt), 1)
  }

  // Verify lifecycle hooks ran 60 times
  assert.equal(lifecycle.updates.length, 60)
  assert.equal(lifecycle.evaluated, 60)
  assert.equal(lifecycle.simulated, 60)
  assert.ok(Math.abs(lifecycle.updates[59] - 1.0) < 1e-6)

  // Verify hero sequence completed: moved +100 X, scaled to 2.0, faded to 0.5, ran block & sound & completion
  g.msg(spriteKitMessage, hero, 'position')
  assert.ok(Math.abs(g.double(0) - 200) < 1e-4, `hero.x=${g.double(0)}`)
  g.msg(spriteKitMessage, hero, 'xScale')
  assert.ok(Math.abs(g.double(0) - 2.0) < 1e-4)
  g.msg(spriteKitMessage, hero, 'alpha')
  assert.ok(Math.abs(g.double(0) - 0.5) < 1e-4)
  assert.equal(blockRan, 1)
  assert.equal(seqDone, 1)
  assert.equal(g.msg(spriteKitMessage, hero, 'hasActions'), 0)
  assert.ok(g.logs.some(l => l.topic === 'spritekit.sound' && l.data.file === 'jump.wav'))

  // Verify coin kept spinning via repeatActionForever (~PI radians after 1.0s)
  g.msg(spriteKitMessage, coin, 'zRotation')
  assert.ok(Math.abs(g.double(0) - Math.PI) < 0.05, `coin.zRotation=${g.double(0)}`)
  assert.equal(g.msg(spriteKitMessage, coin, 'hasActions'), 1)

  // Verify ball fell, collided with ground (top at y=40), bounced upward, and triggered contactDelegate!
  assert.ok(contacts.length >= 1, 'expected at least 1 physics contact with ground')
  assert.ok(contacts[0].imp > 0, `expected positive collisionImpulse, got ${contacts[0].imp}`)
  const pair = new Set([contacts[0].bA, contacts[0].bB])
  assert.equal(pair.has(ballBody), true)
  assert.equal(pair.has(groundBody), true)
  g.msg(spriteKitMessage, ball, 'position')
  assert.ok(g.double(1) >= 59.5, `ball should not sink through ground (center y >= 60), got ${g.double(1)}`)

  // Verify touch dispatch converts view Y-down (200, 400) -> scene Y-up (200, 200)
  const touchRes = dispatchSpriteKitTouch(g, skView, 'began', 200, 400)
  assert.equal(touchRes.deliveredTo, scene)
  assert.equal(lifecycle.touches.length, 1)
  assert.ok(Math.abs(lifecycle.touches[0].x - 200) < 1e-6)
  assert.ok(Math.abs(lifecycle.touches[0].y - 200) < 1e-6)

  // Verify emitSpriteKitScene output: z-sorted, honors anchorPoint, alpha, hidden, shapes, labels, colors
  const emitted = emitSpriteKitScene(g, skView)
  assert.ok(emitted.every(el => el.kind === 'uikit'))
  // Scene background is first
  assert.equal(emitted[0].nodeKind, 'scene')
  assert.equal(emitted[0].background, '#101828')
  assert.deepEqual(emitted[0].bounds, { x: 0, y: 0, width: 400, height: 600 })

  // Hidden ghost must NOT be emitted
  assert.equal(emitted.some(el => el.name === 'ghost'), false)

  // Nodes sorted back-to-front by zPosition: ground(1) < coin(5) < hero(10) < ball(15) < badge(50) < scoreLabel(100)
  const namesOrder = emitted.slice(1).map(el => el.name)
  assert.deepEqual(namesOrder, ['ground', 'coin', 'hero', 'ball', 'hud_badge', 'hud_score'])

  // Check ground bounds: SK center (200, 20), size (400, 40) -> SK top=40 -> Canvas y = 600 - 40 = 560!
  const groundEl = emitted.find(el => el.name === 'ground')
  assert.deepEqual(groundEl.bounds, { x: 0, y: 560, width: 400, height: 40 })
  assert.equal(groundEl.background, '#475569')

  // Check hero bounds: SK center (200, 200), size 40x40 * scale 2 = 80x80 -> SK left=160, top=240 -> Canvas x=160, y=360
  const heroEl = emitted.find(el => el.name === 'hero')
  assert.ok(Math.abs(heroEl.bounds.x - 160) < 1e-3)
  assert.ok(Math.abs(heroEl.bounds.y - 360) < 1e-3)
  assert.ok(Math.abs(heroEl.bounds.width - 80) < 1e-3)
  assert.ok(Math.abs(heroEl.bounds.height - 80) < 1e-3)
  assert.ok(Math.abs(heroEl.opacity - 0.5) < 1e-3)

  // Check ball shape cornerRadius == radius (20)
  const ballEl = emitted.find(el => el.name === 'ball')
  assert.equal(ballEl.nodeKind, 'shape')
  assert.equal(ballEl.cornerRadius, 20)
  assert.equal(ballEl.background, '#ef4444')

  // Check rounded rect badge cornerRadius == 12
  const badgeEl = emitted.find(el => el.name === 'hud_badge')
  assert.equal(badgeEl.cornerRadius, 12)
  assert.equal(badgeEl.borderColor, '#38bdf8')
  assert.equal(badgeEl.borderWidth, 2)

  // Check label text & color
  const labelEl = emitted.find(el => el.name === 'hud_score')
  assert.equal(labelEl.nodeKind, 'label')
  assert.equal(labelEl.text, 'SCORE 0')
  assert.equal(labelEl.color, '#facc15')

  // SKAction.removeFromParent removes node cleanly during stepSpriteKit
  const rmAction = g.msg(spriteKitMessage, g.cls('SKAction'), 'removeFromParent')
  g.msg(spriteKitMessage, coin, 'runAction:', { x: [rmAction] })
  stepSpriteKit(g, dt)
  assert.equal(g.msg(spriteKitMessage, coin, 'parent'), 0)
  assert.equal(emitSpriteKitScene(g, skView).some(el => el.name === 'coin'), false)
})

test('SKPhysicsBody applyImpulse, applyForce, and repeatAction:count: work deterministically', () => {
  const g = createMockGuest()
  assert.equal(spriteKitImport(g, '_CGVectorMake'), true)

  const skView = g.msg(spriteKitMessage, g.cls('SKView'), 'alloc')
  g.msg(spriteKitMessage, skView, 'initWithFrame:', { d: [0, 0, 300, 300] })
  const scene = g.msg(spriteKitMessage, g.cls('SKScene'), 'sceneWithSize:', { d: [300, 300] })
  g.msg(spriteKitMessage, skView, 'presentScene:', { x: [scene] })

  const world = g.msg(spriteKitMessage, scene, 'physicsWorld')
  g.msg(spriteKitMessage, world, 'setGravity:', { d: [0, 0] })

  const puck = g.msg(spriteKitMessage, g.cls('SKSpriteNode'), 'spriteNodeWithColor:size:', {
    x: [g.uiColor('#ffffff')],
    d: [20, 20],
  })
  g.msg(spriteKitMessage, puck, 'setPosition:', { d: [50, 50] })
  const body = g.msg(spriteKitMessage, g.cls('SKPhysicsBody'), 'bodyWithCircleOfRadius:', { d: [10] })
  g.msg(spriteKitMessage, body, 'setMass:', { d: [2.0] })
  g.msg(spriteKitMessage, body, 'setLinearDamping:', { d: [0] })
  g.msg(spriteKitMessage, body, 'setAffectedByGravity:', { x: [0] })
  g.msg(spriteKitMessage, puck, 'setPhysicsBody:', { x: [body] })
  g.msg(spriteKitMessage, scene, 'addChild:', { x: [puck] })

  // Impulse (20, 0) on mass 2 -> velocity (10, 0)
  g.msg(spriteKitMessage, body, 'applyImpulse:', { d: [20, 0] })
  g.msg(spriteKitMessage, body, 'velocity')
  assert.deepEqual([g.double(0), g.double(1)], [10, 0])

  // Force (0, 40) on mass 2 for dt=0.5 -> vy += 10 -> position += (5, 5)
  g.msg(spriteKitMessage, body, 'applyForce:', { d: [0, 40] })
  stepSpriteKit(g, 0.5)
  g.msg(spriteKitMessage, puck, 'position')
  assert.ok(Math.abs(g.double(0) - 55) < 1e-6)
  assert.ok(Math.abs(g.double(1) - 55) < 1e-6)

  // repeatAction:count: 3 times of moveBy(+10, 0, 0.1) + wait(0.1)
  const hopper = g.msg(spriteKitMessage, g.cls('SKNode'), 'node')
  g.msg(spriteKitMessage, hopper, 'setPosition:', { d: [0, 0] })
  g.msg(spriteKitMessage, scene, 'addChild:', { x: [hopper] })
  const hop = g.msg(spriteKitMessage, g.cls('SKAction'), 'moveByX:y:duration:', { d: [10, 0, 0.1] })
  const pause = g.msg(spriteKitMessage, g.cls('SKAction'), 'waitForDuration:', { d: [0.1] })
  const stepSeq = g.msg(spriteKitMessage, g.cls('SKAction'), 'sequence:', { x: [g.nsArray([hop, pause])] })
  const rep3 = g.msg(spriteKitMessage, g.cls('SKAction'), 'repeatAction:count:', { x: [stepSeq, 3] })
  g.msg(spriteKitMessage, hopper, 'runAction:', { x: [rep3] })

  for (let i = 0; i < 6; i++) stepSpriteKit(g, 0.1)
  g.msg(spriteKitMessage, hopper, 'position')
  assert.ok(Math.abs(g.double(0) - 30) < 1e-5, `expected hopper.x == 30, got ${g.double(0)}`)
  assert.equal(g.msg(spriteKitMessage, hopper, 'hasActions'), 0)

  // Paused SKView skips stepping
  g.msg(spriteKitMessage, skView, 'setPaused:', { x: [1] })
  assert.equal(stepSpriteKit(g, 0.5), 0)
})

test('CALayer message routing, autoreverses, byValue, and color interpolation', () => {
  const g = createMockGuest()
  g._mediaTimeSec = 0

  const layerPtr = g.object('CALayer', {})
  const layer = g.objects.get(layerPtr)
  layer.borderWidth = 2
  layer.backgroundColor = g.uiColor('rgba(0,0,0,1)')

  // byValue + autoreverses on borderWidth: 2 -> 6 -> 2 over 1.0s (0.5s each way)
  const pulse = g.msg(animationMessage, g.cls('CABasicAnimation'), 'animationWithKeyPath:', {
    x: [g.nsString('borderWidth')],
  })
  g.msg(animationMessage, pulse, 'setByValue:', { x: [g.nsNumber(4)] })
  g.msg(animationMessage, pulse, 'setDuration:', { d: [0.5] })
  g.msg(animationMessage, pulse, 'setAutoreverses:', { x: [1] })
  g.msg(animationMessage, pulse, 'setRepeatCount:', { s: [1] })
  assert.equal(g.msg(animationMessage, pulse, 'autoreverses'), 1)

  // Attach via CALayer ObjC selector addAnimation:forKey:
  g.msg(animationMessage, layerPtr, 'addAnimation:forKey:', { x: [pulse, g.nsString('pulse')] })
  assert.equal(g.msg(animationMessage, layerPtr, 'animationForKey:', { x: [g.nsString('pulse')] }), pulse)
  const keysArr = g.objects.get(g.msg(animationMessage, layerPtr, 'animationKeys')).value
  assert.equal(keysArr.length, 1)
  assert.equal(g.objects.get(keysArr[0]).value, 'pulse')

  stepAnimations(g, 0.5)
  assert.ok(Math.abs(layer.borderWidth - 6) < 1e-4, `peak borderWidth=${layer.borderWidth}`)
  stepAnimations(g, 0.75)
  assert.ok(Math.abs(layer.borderWidth - 4) < 1e-4, `return borderWidth=${layer.borderWidth}`)
  stepAnimations(g, 1.0)
  assert.ok(Math.abs(layer.borderWidth - 2) < 1e-4, `final borderWidth=${layer.borderWidth}`)

  // Color interpolation on backgroundColor: rgb(0,0,0) -> rgb(200,100,50)
  const colorAnim = g.msg(animationMessage, g.cls('CABasicAnimation'), 'animationWithKeyPath:', {
    x: [g.nsString('backgroundColor')],
  })
  g.msg(animationMessage, colorAnim, 'setToValue:', { x: [g.uiColor('rgba(200,100,50,1)')] })
  g.msg(animationMessage, colorAnim, 'setDuration:', { d: [1.0] })
  g.msg(animationMessage, layerPtr, 'addAnimation:forKey:', { x: [colorAnim, g.nsString('bg')] })

  stepAnimations(g, 1.5)
  assert.equal(g.objects.get(layer.backgroundColor).value, 'rgba(100,50,25,1)')
  stepAnimations(g, 2.0)
  assert.equal(g.objects.get(layer.backgroundColor).value, 'rgba(200,100,50,1)')
})

test('SpriteKit centered anchorPoint, AspectFit projection, interactive child touches, stop flag, and circle-circle contact end', () => {
  const g = createMockGuest()
  const skView = g.msg(spriteKitMessage, g.cls('SKView'), 'alloc')
  g.msg(spriteKitMessage, skView, 'initWithFrame:', { d: [0, 0, 400, 200] })
  const scene = g.msg(spriteKitMessage, g.cls('SKScene'), 'sceneWithSize:', { d: [200, 200] })
  g.msg(spriteKitMessage, scene, 'setScaleMode:', { x: [2] }) // AspectFit -> 200x200 centered at x=[100..300]
  g.msg(spriteKitMessage, scene, 'setAnchorPoint:', { d: [0.5, 0.5] })
  g.msg(spriteKitMessage, skView, 'presentScene:', { x: [scene] })

  // Interactive button sprite at scene origin (0, 0) -> center of view (200, 100)
  const btnCls = g.cls('TouchSprite')
  const btnTouches = []
  g.defineMethod(btnCls, 'touchesBegan:withEvent:', regs => {
    const t = g.msg(spriteKitMessage, regs[2], 'anyObject')
    g.msg(spriteKitMessage, t, 'locationInNode:', { x: [regs[0]] })
    btnTouches.push({ x: g.double(0), y: g.double(1) })
  })
  const btn = g.object('SKSpriteNode', undefined, btnCls)
  g.objects.get(btn).base = 'SKSpriteNode'
  g.msg(spriteKitMessage, btn, 'initWithColor:size:', { x: [g.uiColor('#3b82f6')], d: [40, 40] })
  g.msg(spriteKitMessage, btn, 'setName:', { x: [g.nsString('btn')] })
  g.msg(spriteKitMessage, btn, 'setUserInteractionEnabled:', { x: [1] })
  g.msg(spriteKitMessage, scene, 'addChild:', { x: [btn] })

  // Emit should place 40x40 sprite at view center (200, 100) -> bounds { x: 180, y: 80, width: 40, height: 40 }
  const els = emitSpriteKitScene(g, skView)
  assert.equal(els.length, 1)
  assert.deepEqual(els[0].bounds, { x: 180, y: 80, width: 40, height: 40 })

  // Touch at view (205, 95) hits btn -> local (5, 5)
  const res = dispatchSpriteKitTouch(g, skView, 'began', 205, 95)
  assert.equal(res.deliveredTo, btn)
  assert.equal(btnTouches.length, 1)
  assert.ok(Math.abs(btnTouches[0].x - 5) < 1e-6)
  assert.ok(Math.abs(btnTouches[0].y - 5) < 1e-6)

  // enumerateChildNodesWithName:usingBlock: stops early when *stop = 1
  for (let i = 0; i < 3; i++) {
    const n = g.msg(spriteKitMessage, g.cls('SKNode'), 'node')
    g.msg(spriteKitMessage, n, 'setName:', { x: [g.nsString('enemy_' + i)] })
    g.msg(spriteKitMessage, scene, 'insertChild:atIndex:', { x: [n, i] })
  }
  const visited = []
  g.msg(spriteKitMessage, scene, 'enumerateChildNodesWithName:usingBlock:', {
    x: [g.nsString('enemy_*'), g.makeBlock(regs => {
      visited.push(regs[1])
      if (visited.length === 2) g.put8(regs[2], 1)
    })],
  })
  assert.equal(visited.length, 2)

  // Circle-to-circle elastic collision + didBeginContact: followed by didEndContact:
  const world = g.msg(spriteKitMessage, scene, 'physicsWorld')
  g.msg(spriteKitMessage, world, 'setGravity:', { d: [0, 0] })
  const delCls = g.cls('ElasticDelegate')
  const del = g.object('ElasticDelegate', {}, delCls)
  let began = 0, ended = 0
  g.defineMethod(delCls, 'didBeginContact:', () => { began++ })
  g.defineMethod(delCls, 'didEndContact:', () => { ended++ })
  g.msg(spriteKitMessage, world, 'setContactDelegate:', { x: [del] })

  const mkBall = (x, vx) => {
    const n = g.msg(spriteKitMessage, g.cls('SKShapeNode'), 'shapeNodeWithCircleOfRadius:', { d: [10] })
    g.msg(spriteKitMessage, n, 'setPosition:', { d: [x, 0] })
    const b = g.msg(spriteKitMessage, g.cls('SKPhysicsBody'), 'bodyWithCircleOfRadius:', { d: [10] })
    g.msg(spriteKitMessage, b, 'setAffectedByGravity:', { x: [0] })
    g.msg(spriteKitMessage, b, 'setLinearDamping:', { d: [0] })
    g.msg(spriteKitMessage, b, 'setRestitution:', { d: [1.0] })
    g.msg(spriteKitMessage, b, 'setVelocity:', { d: [vx, 0] })
    g.msg(spriteKitMessage, b, 'setCategoryBitMask:', { x: [1] })
    g.msg(spriteKitMessage, b, 'setCollisionBitMask:', { x: [1] })
    g.msg(spriteKitMessage, b, 'setContactTestBitMask:', { x: [1] })
    g.msg(spriteKitMessage, n, 'setPhysicsBody:', { x: [b] })
    g.msg(spriteKitMessage, scene, 'addChild:', { x: [n] })
    return b
  }

  const b1 = mkBall(-15, 50)
  const b2 = mkBall(15, -50)

  for (let i = 0; i < 30; i++) stepSpriteKit(g, 0.05)

  assert.equal(began, 1)
  assert.equal(ended, 1)
  // After elastic head-on collision of equal masses, velocities swap signs!
  g.msg(spriteKitMessage, b1, 'velocity')
  assert.ok(g.double(0) < -40, `expected b1 bounced left, vx=${g.double(0)}`)
  g.msg(spriteKitMessage, b2, 'velocity')
  assert.ok(g.double(0) > 40, `expected b2 bounced right, vx=${g.double(0)}`)
})

function motionScene(g = createMockGuest()) {
  const sk = (obj, sel, d = [], x = []) => g.msg(spriteKitMessage, obj, sel, { d, x })
  const view = sk(g.cls('SKView'), 'alloc')
  const scene = sk(g.cls('SKScene'), 'sceneWithSize:', [320, 240])
  sk(view, 'presentScene:', [], [scene])
  const world = sk(scene, 'physicsWorld')
  sk(world, 'setGravity:', [0, 0])
  function addBody(x, y, shape = 'circle', parent = scene) {
    const node = sk(g.cls('SKNode'), 'node')
    sk(node, 'setPosition:', [x, y])
    const body = shape === 'circle'
      ? sk(g.cls('SKPhysicsBody'), 'bodyWithCircleOfRadius:', [5])
      : sk(g.cls('SKPhysicsBody'), 'bodyWithRectangleOfSize:', [10, 10])
    sk(body, 'setLinearDamping:', [0])
    sk(node, 'setPhysicsBody:', [], [body])
    sk(parent, 'addChild:', [], [node])
    return { node, body, record: g.objects.get(node), value: g.objects.get(body).value }
  }
  return { g, sk, view, scene, world, addBody }
}

test('filtered SpriteKit steps snapshot the selected views and preserve node identity after renaming', () => {
  const { g, sk, view, scene } = motionScene()
  const second = motionScene(g)
  const initialViews = g._skViews
  const selected = new Set([view])
  g.defineMethod(g.cls('SKScene'), 'update:', () => { selected.add(second.view) })
  assert.equal(stepSpriteKit(g, 0.25, selected), 1)
  assert.equal(stepSpriteKit(g, 0.1, [second.view]), 1)
  assert.equal(stepSpriteKit(g, 0.01, []), 0)
  assert.equal(g._skViews, initialViews)
  assert.deepEqual([...g._skViews], [view, second.view])
  assert.equal(g.objects.get(scene).currentTime, 0.25)
  assert.equal(g.objects.get(second.scene).currentTime, 0.1)
  assert.equal(stepSpriteKit(g, 0.5), 2)

  const sprite = sk(g.cls('SKSpriteNode'), 'spriteNodeWithColor:size:', [7, 8], [g.uiColor('#abcdef')])
  sk(scene, 'addChild:', [], [sprite])
  for (const name of ['SKAction', 'actor']) {
    sk(sprite, 'setName:', [], [g.nsString(name)])
    sk(sprite, 'size')
    assert.deepEqual([g.double(0), g.double(1)], [7, 8])
    assert.equal(sk(scene, 'childNodeWithName:', [], [g.nsString(name)]), sprite)
  }
})

test('timed action factories select both axes, shortest arcs and easing, with no cross-node state', () => {
  const { g, sk, scene } = motionScene()
  const turns = 1e100 % (2 * Math.PI)
  const cases = [
    ['moveTo:duration:', [8, 16, 1], 'position', { x: 2, y: 4 }],
    ['moveToX:duration:', [8, 1], 'position', { x: 2, y: 0 }],
    ['moveToY:duration:', [8, 1], 'position', { x: 0, y: 2 }],
    ['moveBy:duration:', [12, -4, 1], 'position', { x: 3, y: -1 }],
    ['scaleXTo:y:duration:', [5, -3, 1], 'yScale', 0],
    ['scaleXTo:duration:', [5, 1], 'xScale', 2],
    ['scaleYTo:duration:', [5, 1], 'yScale', 2],
    ['scaleBy:duration:', [5, 1], 'yScale', 2],
    ['scaleXBy:y:duration:', [3, 5, 1], 'xScale', 1.5],
    ['rotateToAngle:duration:', [1.5 * Math.PI, 1], 'zRotation', 0.375 * Math.PI],
    ['rotateToAngle:duration:shortestUnitArc:', [1.5 * Math.PI, 1], 'zRotation', -Math.PI / 8],
    ['rotateToAngle:duration:shortestUnitArc:', [1e100, 1], 'zRotation', (turns > Math.PI ? turns - 2 * Math.PI : turns) / 4],
    ['fadeOutWithDuration:', [1], 'alpha', 0.75],
    ['fadeAlphaBy:duration:', [-1.5, 1], 'alpha', 0.625],
  ]
  const nodes = cases.map(([selector, args]) => {
    const node = sk(g.cls('SKNode'), 'node')
    sk(scene, 'addChild:', [], [node])
    const action = sk(g.cls('SKAction'), selector, args, [1])
    sk(action, 'setTimingMode:', [], [1])
    sk(node, 'runAction:', [], [action])
    return g.objects.get(node)
  })
  stepSpriteKit(g, 0.5)
  for (const [i, [selector, , key, expected]] of cases.entries()) assert.deepEqual(nodes[i][key], expected, selector)
})

test('sequences consume speed-adjusted leftovers and capture starts after guest callbacks', () => {
  const { g, sk, scene } = motionScene()
  const action = g.cls('SKAction')
  const node = sk(g.cls('SKNode'), 'node')
  sk(scene, 'addChild:', [], [node])
  const wait = sk(action, 'waitForDuration:withRange:', [0.5, 0.1])
  sk(wait, 'setSpeed:', [2])
  const move = sk(action, 'moveToX:duration:', [12, 1])
  sk(move, 'setTimingMode:', [], [2])
  const callback = g.makeBlock(() => {
    sk(node, 'setPosition:', [4, 5])
    // Force another motion call before the next child captures its start.
    sk(action, 'fadeOutWithDuration:', [1])
  })
  const run = sk(action, 'runBlock:', [], [callback])
  const sequence = sk(action, 'sequence:', [], [g.nsArray([wait, run, move])])
  sk(node, 'runAction:', [], [sequence])
  stepSpriteKit(g, 0.75)
  assert.deepEqual(g.objects.get(node).position, { x: 10, y: 5 })
  stepSpriteKit(g, 0.5)
  assert.deepEqual(g.objects.get(node).position, { x: 12, y: 5 })
  assert.equal(sk(node, 'hasActions'), 0)
})

test('collision impulses include friction and use the live parent transform for later pairs', () => {
  const { g, sk, world, addBody } = motionScene()
  const a = addBody(0, 0)
  const b = addBody(9, 0.5, 'box')
  const child = addBody(-10, 0, 'circle', a.node)
  const sensor = addBody(-20.5, 0.5)
  sk(a.body, 'setMass:', [2])
  sk(a.body, 'setVelocity:', [4, 2])
  sk(a.body, 'setRestitution:', [0.5])
  sk(a.body, 'setFriction:', [0.25])
  sk(b.body, 'setFriction:', [0.25])
  sk(b.body, 'setDynamic:', [], [0])
  for (const { body } of [child, sensor]) {
    sk(body, 'setDynamic:', [], [0])
    sk(body, 'setCollisionBitMask:', [], [0])
  }
  sk(child.body, 'setCategoryBitMask:', [], [0x80000000])
  sk(sensor.body, 'setContactTestBitMask:', [], [0x80000000])
  sk(a.body, 'setContactTestBitMask:', [], [1])
  const contacts = []
  const listener = g.object('Listener', {})
  g.defineMethod(g.cls('Listener'), 'didBeginContact:', regs => {
    contacts.push(g.objects.get(regs[2]).value)
  })
  sk(world, 'setContactDelegate:', [], [listener])
  stepSpriteKit(g, 0.25)
  assert.deepEqual(a.record.position, { x: -1, y: 0.5 })
  assert.deepEqual(a.value.velocity, { dx: -2, dy: 0.5 })
  assert.deepEqual(contacts[0], {
    bodyA: a.body, bodyB: b.body, contactPoint: { x: 4, y: 0.5 },
    contactNormal: { dx: 1, dy: 0 }, collisionImpulse: 12,
  })
  assert.deepEqual(contacts.map(c => [c.bodyA, c.bodyB]), [[a.body, b.body], [child.body, sensor.body]])
})

test('edge loops, angular damping and pinned bodies clear only consumed forces', () => {
  const { g, sk, scene, addBody } = motionScene()
  const loop = sk(g.cls('SKPhysicsBody'), 'bodyWithEdgeLoopFromRect:', [0, 0, 100, 80])
  sk(loop, 'setRestitution:', [0.5])
  sk(scene, 'setPhysicsBody:', [], [loop])
  const ball = addBody(94, 6)
  sk(ball.body, 'setVelocity:', [8, -12])
  sk(ball.body, 'setAngularDamping:', [0.5])
  sk(ball.body, 'applyTorque:', [8])
  const pinned = addBody(50, 20)
  sk(pinned.body, 'setPinned:', [], [1])
  sk(pinned.body, 'applyForce:', [20, 40])
  sk(pinned.body, 'applyTorque:', [4])
  stepSpriteKit(g, 0.5)
  assert.deepEqual(ball.record.position, { x: 95, y: 5 })
  assert.deepEqual(ball.value.velocity, { dx: -4, dy: 6 })
  assert.equal(ball.record.zRotation, 1.5)
  assert.equal(ball.value.angularVelocity, 3)
  assert.equal(ball.value.torque, 0)
  assert.deepEqual(pinned.record.position, { x: 50, y: 20 })
  assert.deepEqual(pinned.value.force, { dx: 0, dy: 0 })
  assert.equal(pinned.value.torque, 0)
})

test('dense contacts resume without losing pairs and deliver begin/end callbacks just once', () => {
  const { g, sk, world, addBody } = motionScene()
  const listener = g.object('Listener', {})
  const events = []
  for (const selector of ['didBeginContact:', 'didEndContact:']) {
    g.defineMethod(g.cls('Listener'), selector, regs => {
      const c = g.objects.get(regs[2]).value
      events.push([selector, c.bodyA, c.bodyB])
    })
  }
  sk(world, 'setContactDelegate:', [], [listener])
  const ids = Array.from({ length: 34 }, () => {
    const { body } = addBody(0, 0)
    sk(body, 'setDynamic:', [], [0])
    sk(body, 'setContactTestBitMask:', [], [1])
    return body
  })
  const pairs = ids.flatMap((a, i) => ids.slice(i + 1).map(b => [a, b]))
  stepSpriteKit(g, 1 / 60)
  stepSpriteKit(g, 1 / 60)
  for (const id of ids) sk(id, 'setContactTestBitMask:', [], [0])
  stepSpriteKit(g, 1 / 60)
  assert.deepEqual(events, ['didBeginContact:', 'didEndContact:'].flatMap(sel => pairs.map(pair => [sel, ...pair])))
})

test('a begin callback can reenter the solver before the same frame delivers ended contacts', () => {
  const { g, sk, world, addBody } = motionScene()
  const [a, b, c] = [0, 2, 24].map(x => addBody(x, 0))
  for (const { body } of [a, b, c]) {
    sk(body, 'setDynamic:', [], [0])
    sk(body, 'setContactTestBitMask:', [], [1])
  }
  const events = []
  for (const selector of ['didBeginContact:', 'didEndContact:']) {
    g.defineMethod(g.cls('Listener'), selector, regs => {
      const { bodyA, bodyB } = g.objects.get(regs[2]).value
      events.push([selector, bodyA, bodyB])
      if (events.length === 2) stepSpriteKit(g, 1 / 60)
    })
  }
  sk(world, 'setContactDelegate:', [], [g.object('Listener', {})])
  stepSpriteKit(g, 1 / 60)
  sk(a.node, 'setPosition:', [23, 0])
  stepSpriteKit(g, 1 / 60)
  assert.deepEqual(events, [
    ['didBeginContact:', a.body, b.body],
    ['didBeginContact:', a.body, c.body],
    ['didEndContact:', a.body, b.body],
  ])
})

test('body batches preserve cross-boundary collision order without double stepping', () => {
  const { g, sk, addBody } = motionScene()
  const first = addBody(0, 0)
  for (let i = 1; i <= 511; i++) addBody(50 * i, 0)
  const last = addBody(9, 0)
  sk(first.body, 'setRestitution:', [1])
  sk(first.body, 'setVelocity:', [4, 0])
  stepSpriteKit(g, 0.25)
  assert.equal(first.record.position.x, 0)
  assert.equal(last.record.position.x, 10)
  assert.equal(first.value.velocity.dx, 0)
  assert.equal(last.value.velocity.dx, 4)
})

test('timed repeats carry unused time into the next action and bound zero-duration loops', () => {
  const { g, sk, scene } = motionScene()
  const action = g.cls('SKAction')
  const node = sk(g.cls('SKNode'), 'node')
  sk(scene, 'addChild:', [], [node])
  const hop = sk(action, 'moveByX:y:duration:', [3, 1, 0.25])
  sk(hop, 'setSpeed:', [2])
  const triple = sk(action, 'repeatAction:count:', [], [hop, 3])
  sk(triple, 'setSpeed:', [0.5])
  const scale = sk(action, 'scaleTo:duration:', [3, 0.5])
  const sequence = sk(action, 'sequence:', [], [g.nsArray([triple, scale])])
  sk(node, 'runAction:', [], [sequence])
  stepSpriteKit(g, 1)
  const rec = g.objects.get(node)
  assert.deepEqual(rec.position, { x: 9, y: 3 })
  assert.equal(rec.xScale, 2)
  stepSpriteKit(g, 0.25)
  assert.equal(rec.yScale, 3)
  assert.equal(sk(node, 'hasActions'), 0)

  const jump = sk(action, 'moveBy:duration:', [1, 0, 0])
  const many = sk(action, 'repeatAction:count:', [], [jump, 1025])
  const forever = sk(action, 'repeatActionForever:', [], [jump])
  sk(node, 'runAction:', [], [many])
  sk(node, 'runAction:', [], [forever])
  stepSpriteKit(g, 0.5)
  assert.equal(rec.position.x, 9 + 1024 + 1)
  stepSpriteKit(g, 0.5)
  assert.equal(rec.position.x, 9 + 1025 + 2)
  assert.equal(rec.actions.length, 1)
})

test('a display-link callback can change cadence and invalidate during the next frame', () => {
  const g = createMockGuest()
  g._mediaTimeSec = 0
  const send = (obj, selector, args) => g.msg(animationMessage, obj, selector, args)
  const target = g.object('Target', {})
  const times = []
  const { sel } = g.defineMethod(g.cls('Target'), 'tick:', regs => {
    const link = regs[2]
    send(link, 'targetTimestamp')
    times.push(g.double(0))
    if (times.length === 1) send(link, 'setPreferredFrameRateRange:', { s: [10, 300, 300] })
    else send(link, 'invalidate')
  })
  const link = send(g.cls('CADisplayLink'), 'displayLinkWithTarget:selector:', { x: [target, sel] })
  send(link, 'setFrameInterval:', { x: [3] })
  send(link, 'addToRunLoop:forMode:', { x: [1, 0] })
  assert.equal(stepDisplayLinks(g, 0), 1)
  assert.equal(g.waiters[0].fps, 240)
  assert.equal(stepDisplayLinks(g, 1 / 480), 0)
  assert.equal(stepDisplayLinks(g, 1 / 240), 1)
  assert.deepEqual(times, [1 / 20, 1 / 120])
  assert.equal(g.waiters.length, 0)
  assert.equal(g._displayLinks.size, 0)
})
