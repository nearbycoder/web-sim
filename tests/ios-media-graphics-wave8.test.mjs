import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { decode } from 'fast-png'
import { loadOil } from '../runtime/ios/oil.mjs'
import {
  animationMessage,
  addLayerAnimation,
  stepAnimations,
} from '../runtime/ios/animation.mjs'
import {
  spriteKitMessage,
  spriteKitHostNames,
  stepSpriteKit,
  emitSpriteKitScene,
} from '../runtime/ios/spritekit.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { renderPDF } from '../runtime/ios/graphics.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))

// ---------------------------------------------------------------------------
// Views / CoreGraphics / PencilKit / Audio guest fixture
// ---------------------------------------------------------------------------
function viewsFixture(t, options = {}) {
  const image = arm64Fixture(put => {
    put(0x200, 0xd65f03c0) // ret
    // 0x280: call target in x8 and return raw D0 bits in x0 (fmov x0, d0)
    put(0x280,
      0xa9bf7bfd, // stp x29, x30, [sp, #-16]!
      0xd63f0100, // blr x8
      0x9e660000, // fmov x0, d0
      0xa8c17bfd, // ldp x29, x30, [sp], #16
      0xd65f03c0, // ret
    )
  })
  const g = new Views(uc, image, { oil, ...options })
  t.after(() => g.close())
  const floats = values => values.forEach((v, i) => g.double(i, v))
  const call = (symbol, args = {}, values = []) => {
    floats(values)
    return Number(g.call(g.symbol(symbol), args)[0])
  }
  const send = (obj, sel, args = [], values = []) => call('_objc_msgSend', [obj, g.cstring(sel), ...args], values)
  const writeDoubles = values => {
    const p = g.alloc(values.length * 8)
    g.write(p, new Uint8Array(new Float64Array(values).buffer))
    return p
  }
  const sendD0Bits = (obj, sel, ...args) => {
    const regs = { 0: obj, 1: g.cstring(sel), 8: g.symbol('_objc_msgSend') }
    args.forEach((v, i) => { regs[i + 2] = v })
    floats([])
    return g.call(g.image.base + 0x280, regs)[0]
  }
  const sendFloatArg = (obj, sel, value, args = []) => {
    const f32 = new Float32Array([value])
    const bits = BigInt(new Uint32Array(f32.buffer)[0])
    const regs = { 0: obj, 1: g.cstring(sel), D0: bits }
    args.forEach((v, i) => { regs[i + 2] = v })
    return Number(g.call(g.symbol('_objc_msgSend'), regs)[0])
  }
  const decodeBits = bits => {
    const dv = new DataView(new ArrayBuffer(8))
    dv.setBigUint64(0, BigInt.asUintN(64, bits), true)
    return dv.getFloat64(0, true)
  }
  const decodeF32 = bits => {
    const dv = new DataView(new ArrayBuffer(8))
    dv.setBigUint64(0, BigInt.asUintN(64, bits), true)
    return dv.getFloat32(0, true)
  }
  return { g, call, send, writeDoubles, sendD0Bits, sendFloatArg, decodeBits, decodeF32 }
}

const pixel = (img, x, y) => {
  const i = (y * img.width + x) * 4
  return [...img.data.slice(i, i + 4)]
}

// ---------------------------------------------------------------------------
// Deterministic ObjC motion guest (CoreAnimation + SpriteKit)
// ---------------------------------------------------------------------------
function createMotionGuest() {
  const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer)
  const f64 = new Float64Array(1), u64 = new BigUint64Array(f64.buffer)
  let nextAddr = 0x10000
  const mem = new Map(), words = new Map(), cStrings = new Map(), objects = new Map()
  const symbols = new Map(), names = new Map(), methods = new Map(), imps = new Map()
  const xRegs = new BigUint64Array(32), dRegs = new Float64Array(32), sRegs = new Float32Array(32)
  const g = {
    objects, symbols, names, waiters: [], dirty: false, options: {}, logs: [],
    alloc(bytes = 64) { const addr = nextAddr; nextAddr += Math.max(16, (bytes + 15) & ~15); return addr },
    symbol(name) {
      let p = symbols.get(name)
      if (!p) { p = g.alloc(16); symbols.set(name, p); names.set(p, name) }
      return p
    },
    cString(str) { const p = g.alloc(str.length + 1); cStrings.set(p, str); return p },
    string(ptr) {
      if (cStrings.has(ptr)) return cStrings.get(ptr)
      const rec = objects.get(ptr)
      if (rec && typeof rec.value === 'string') return rec.value
      return ''
    },
    put(addr, ...vals) { vals.forEach((v, i) => words.set(addr + i * 8, BigInt.asUintN(64, BigInt(v)))) },
    put8(addr, byte) { mem.set(addr, byte & 0xff) },
    read(addr, len) {
      const out = new Uint8Array(len)
      for (let i = 0; i < len; i++) out[i] = mem.get(addr + i) || 0
      return out
    },
    write(addr, bytes) { for (let i = 0; i < bytes.length; i++) mem.set(addr + i, bytes[i]) },
    word(addr) { return words.get(addr) ?? 0n },
    ptr(addr) { return Number(words.get(addr) ?? 0n) },
    view(addr, bytes) { const b = g.read(addr, bytes); return new DataView(b.buffer, b.byteOffset, b.byteLength) },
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
    cls(name) { return g.symbol('_OBJC_CLASS_$_' + name) },
    defineMethod(clsPtr, selector, fn) {
      const imp = g.alloc(16), sel = g.cString(selector)
      methods.set(`${clsPtr}:${selector}`, { imp, sel })
      imps.set(imp, fn)
      return { imp, sel }
    },
    method(clsPtr, selector) { return methods.get(`${clsPtr}:${selector}`) || null },
    reg(index, value) {
      if (typeof index === 'number') {
        if (value === undefined) return xRegs[index]
        xRegs[index] = BigInt.asUintN(64, BigInt(value)); return
      }
      if (typeof index === 'string' && index.startsWith('S')) {
        const i = Number(index.slice(1))
        if (value === undefined) { f32[0] = sRegs[i]; return BigInt(u32[0]) }
        u32[0] = Number(BigInt(value) & 0xffffffffn) >>> 0; sRegs[i] = f32[0]; return
      }
      if (typeof index === 'string' && index.startsWith('D')) {
        const i = Number(index.slice(1))
        if (value === undefined) { f64[0] = dRegs[i]; return u64[0] }
        u64[0] = BigInt.asUintN(64, BigInt(value)); dRegs[i] = f64[0]; return
      }
      return 0n
    },
    x(i) { return Number(g.reg(i)) },
    double(i, value) { if (value === undefined) return dRegs[i]; dRegs[i] = Number(value) },
    ret(...vals) { vals.forEach((v, i) => g.reg(i, v)) },
    call(imp, regs = {}) {
      const fn = imps.get(imp)
      if (!fn) return [0n]
      const res = fn({ ...regs })
      return [res !== undefined ? BigInt(res) : 0n]
    },
    info(topic, data) { g.logs.push({ topic, data }) },
  }
  g.msg = (handler, receiver, selector, { x = [], d = [], s = [] } = {}) => {
    xRegs.fill(0n); dRegs.fill(0); sRegs.fill(0)
    g.reg(0, receiver)
    for (let i = 0; i < x.length; i++) g.reg(2 + i, x[i])
    for (let i = 0; i < d.length; i++) g.double(i, d[i])
    for (let i = 0; i < s.length; i++) { f32[0] = s[i]; g.reg('S' + i, u32[0]) }
    const ok = handler(g, receiver, selector)
    assert.equal(ok, true, `Expected handler for ${g.objName(receiver)}.${selector}`)
    return g.x(0)
  }
  g.nsString = s => g.object('NSString', s)
  g.nsNumber = n => g.object('NSNumber', n)
  g.nsArray = arr => g.object('NSArray', arr)
  g.uiColor = css => g.object('UIColor', css)
  return g
}

function motionScene(g) {
  const view = g.msg(spriteKitMessage, g.cls('SKView'), 'alloc')
  g.msg(spriteKitMessage, view, 'initWithFrame:', { d: [0, 0, 400, 300] })
  const scene = g.msg(spriteKitMessage, g.cls('SKScene'), 'sceneWithSize:', { d: [400, 300] })
  g.msg(spriteKitMessage, view, 'presentScene:', { x: [scene] })
  return { view, scene }
}

// ===========================================================================
// 31. CoreGraphics multi-stop gradients and drawing options
// ===========================================================================
test('#31 CoreGraphics gradients support multi-stop locations and before/after draw options', t => {
  const { g, call, writeDoubles } = viewsFixture(t)
  const locations = writeDoubles([0, 0.25, 1])
  const colors = g.object('NSArray', ['#ff0000', '#00ff00', '#0000ff'])
  const gradient = call('_CGGradientCreateWithColors', [0, colors, locations])
  assert.ok(gradient)

  const render = options => {
    call('_UIGraphicsBeginImageContext', [], [8, 1])
    const ctx = call('_UIGraphicsGetCurrentContext')
    call('_CGContextDrawLinearGradient', [ctx, gradient, options], [2, 0, 6, 0])
    const img = decode(g.property(call('_UIGraphicsGetImageFromCurrentImageContext')).png)
    call('_UIGraphicsEndImageContext')
    return img
  }

  const none = render(0)
  assert.equal(pixel(none, 0, 0)[3], 0, 'before start is unpainted with options 0')
  assert.equal(pixel(none, 7, 0)[3], 0, 'after end is unpainted with options 0')
  const mid = pixel(none, 3, 0)
  assert.ok(mid[3] === 255 && mid[1] > 180 && mid[0] < 40 && mid[2] < 80, `three-stop custom location color ${mid}`)
  const early = pixel(none, 2, 0)
  assert.ok(early[0] > 0 && early[1] > 0 && early[2] === 0 && early[3] === 255, `first custom stop blends red to green ${early}`)

  const before = render(1)
  assert.ok(pixel(before, 0, 0)[0] > 200 && pixel(before, 0, 0)[3] === 255, 'draws before start')
  assert.equal(pixel(before, 7, 0)[3], 0, 'does not draw after end')
  const after = render(2)
  assert.equal(pixel(after, 0, 0)[3], 0, 'does not draw before start')
  assert.ok(pixel(after, 7, 0)[2] > 200 && pixel(after, 7, 0)[3] === 255, 'draws after end')
  const both = render(3)
  assert.ok(pixel(both, 0, 0)[3] === 255 && pixel(both, 7, 0)[3] === 255, 'draws both ends')

  // Radial options clip the inner disk and outer region.
  const radialRender = options => {
    call('_UIGraphicsBeginImageContext', [], [9, 9])
    const ctx = call('_UIGraphicsGetCurrentContext')
    call('_CGContextDrawRadialGradient', [ctx, gradient, options], [4, 4, 1, 4, 4, 3])
    const img = decode(g.property(call('_UIGraphicsGetImageFromCurrentImageContext')).png)
    call('_UIGraphicsEndImageContext')
    return img
  }
  const r0 = radialRender(0)
  assert.ok(r0.width === 9 && r0.height === 9)
  const center0 = pixel(r0, 4, 4), center1 = pixel(radialRender(1), 4, 4)
  assert.equal(center0[3], 0, 'radial inner disk is not filled with options 0')
  assert.ok(center1[3] === 255, 'radial draw-before fills inner disk')

  // PDF shading extend flags reflect options.
  const pdfOff = new TextDecoder().decode(renderPDF({ width: 8, height: 2 }, [[
    { gradient: [{ offset: 0, color: [255, 0, 0, 1] }, { offset: 1, color: [0, 0, 255, 1] }], line: [0, 0, 8, 0], gradientOptions: 0 },
  ]]))
  const pdfBoth = new TextDecoder().decode(renderPDF({ width: 8, height: 2 }, [[
    { gradient: [{ offset: 0, color: [255, 0, 0, 1] }, { offset: 1, color: [0, 0, 255, 1] }], line: [0, 0, 8, 0], gradientOptions: 3 },
  ]]))
  assert.ok(pdfOff.includes('/Extend [false false]'))
  assert.ok(pdfBoth.includes('/Extend [true true]'))
})

// ===========================================================================
// 32. Shadows across gstate save/restore and stroked path copies
// ===========================================================================
test('#32 CoreGraphics shadows preserve gstate state and CGPathCreateCopyByStrokingPath outlines strokes', t => {
  const { g, call, send } = viewsFixture(t)
  const blue = send(send(g.object('UIColor'), 'blueColor'), 'CGColor')
  call('_UIGraphicsBeginImageContext', [], [12, 12])
  const ctx = call('_UIGraphicsGetCurrentContext')
  call('_CGContextSetRGBFillColor', [ctx], [1, 0, 0, 1])
  call('_CGContextSaveGState', [ctx])
  call('_CGContextSetShadowWithColor', [ctx, blue], [2, 2, 0])
  call('_CGContextFillRect', [ctx], [0, 0, 2, 2])
  call('_CGContextSaveGState', [ctx])
  call('_CGContextFillRect', [ctx], [6, 0, 2, 2])
  call('_CGContextRestoreGState', [ctx])
  call('_CGContextFillRect', [ctx], [0, 6, 2, 2])
  call('_CGContextRestoreGState', [ctx])
  call('_CGContextFillRect', [ctx], [6, 6, 2, 2])
  const img = decode(g.property(call('_UIGraphicsGetImageFromCurrentImageContext')).png)
  call('_UIGraphicsEndImageContext')

  assert.deepEqual(pixel(img, 3, 3), [0, 0, 255, 255], 'shadow drawn with offset')
  assert.deepEqual(pixel(img, 9, 3), [0, 0, 255, 255], 'shadow persists across nested save/restore')
  assert.deepEqual(pixel(img, 3, 9), [0, 0, 255, 255], 'shadow remains after inner restore')
  assert.equal(pixel(img, 9, 9)[3], 0, 'outer restore clears shadow')
  assert.deepEqual(pixel(img, 7, 7), [255, 0, 0, 255])

  const renderStroke = (cap, join, miter = 10) => {
    call('_UIGraphicsBeginImageContext', [], [14, 10])
    const c = call('_UIGraphicsGetCurrentContext')
    const path = call('_CGPathCreateMutable')
    call('_CGPathMoveToPoint', [path], [2, 5])
    call('_CGPathAddLineToPoint', [path], [10, 5])
    const strokePath = call('_CGPathCreateCopyByStrokingPath', [path, 0, cap, join], [4, miter])
    call('_CGContextAddPath', [c, strokePath])
    call('_CGContextSetRGBFillColor', [c], [0, 0, 1, 1])
    call('_CGContextFillPath', [c])
    const out = decode(g.property(call('_UIGraphicsGetImageFromCurrentImageContext')).png)
    call('_UIGraphicsEndImageContext')
    return out
  }
  const butt = renderStroke(0, 0)
  assert.equal(pixel(butt, 6, 5)[3], 255, 'stroke body filled')
  assert.deepEqual(pixel(butt, 6, 5), [0, 0, 255, 255])
  assert.equal(pixel(butt, 1, 5)[3], 0, 'butt cap stops at endpoint')
  assert.equal(pixel(butt, 6, 2)[3], 0, 'outside stroke width stays empty')
  const round = renderStroke(1, 1)
  assert.equal(pixel(round, 1, 5)[3], 255, 'round cap extends past endpoint')
  const square = renderStroke(2, 1)
  assert.equal(pixel(square, 0, 4)[3], 255, 'square cap extends into corner')

  // Miter vs bevel at a right-angle corner.
  const renderCorner = (join, limit = 10) => {
    call('_UIGraphicsBeginImageContext', [], [20, 20])
    const c = call('_UIGraphicsGetCurrentContext')
    const path = call('_CGPathCreateMutable')
    call('_CGPathMoveToPoint', [path], [4, 6])
    call('_CGPathAddLineToPoint', [path], [12, 6])
    call('_CGPathAddLineToPoint', [path], [12, 14])
    const strokePath = call('_CGPathCreateCopyByStrokingPath', [path, 0, 0, join], [4, limit])
    call('_CGContextAddPath', [c, strokePath])
    call('_CGContextSetRGBFillColor', [c], [0, 0, 1, 1])
    call('_CGContextFillPath', [c])
    const out = decode(g.property(call('_UIGraphicsGetImageFromCurrentImageContext')).png)
    call('_UIGraphicsEndImageContext')
    return out
  }
  assert.equal(pixel(renderCorner(0, 10), 13, 4)[3], 255, 'miter tip filled')
  assert.equal(pixel(renderCorner(0, 1.1), 13, 4)[3], 0, 'miter limit falls back to bevel')
  assert.equal(pixel(renderCorner(2, 10), 13, 4)[3], 0, 'bevel join omits miter tip')
})

// ===========================================================================
// 33. CAKeyframeAnimation values, keyTimes, calculationMode and NSValue
// ===========================================================================
test('#33 CAKeyframeAnimation interpolates position, opacity, scale and rotation with linear/discrete modes', () => {
  const g = createMotionGuest()
  g._mediaTimeSec = 10
  const layerPtr = g.object('CALayer', {})
  const layer = g.objects.get(layerPtr)
  layer.opacity = 1; layer.position = { x: 0, y: 0 }; layer.frame = { x: -50, y: -50, width: 100, height: 100 }

  // NSValue point values for position.
  const p0 = g.msg(animationMessage, g.cls('NSValue'), 'valueWithCGPoint:', { d: [0, 0] })
  const p1 = g.msg(animationMessage, g.cls('NSValue'), 'valueWithCGPoint:', { d: [100, 0] })
  const p2 = g.msg(animationMessage, g.cls('NSValue'), 'valueWithCGPoint:', { d: [100, 100] })
  const pos = g.msg(animationMessage, g.cls('CAKeyframeAnimation'), 'animationWithKeyPath:', { x: [g.nsString('position')] })
  g.msg(animationMessage, pos, 'setValues:', { x: [g.nsArray([p0, p1, p2])] })
  g.msg(animationMessage, pos, 'setKeyTimes:', { x: [g.nsArray([g.nsNumber(0), g.nsNumber(0.5), g.nsNumber(1)])] })
  g.msg(animationMessage, pos, 'setDuration:', { d: [1] })
  addLayerAnimation(g, layerPtr, pos, 'pos')
  stepAnimations(g, 10.25)
  assert.ok(Math.abs(layer.position.x - 50) < 1e-5 && Math.abs(layer.position.y) < 1e-5, `pos mid1=${JSON.stringify(layer.position)}`)
  stepAnimations(g, 10.75)
  assert.ok(Math.abs(layer.position.x - 100) < 1e-5 && Math.abs(layer.position.y - 50) < 1e-5, `pos mid2=${JSON.stringify(layer.position)}`)
  stepAnimations(g, 11)
  assert.ok(Math.abs(layer.position.x - 100) < 1e-5 && Math.abs(layer.position.y - 100) < 1e-5)

  // Opacity keyframes
  const fade = g.msg(animationMessage, g.cls('CAKeyframeAnimation'), 'animationWithKeyPath:', { x: [g.nsString('opacity')] })
  g.msg(animationMessage, fade, 'setValues:', { x: [g.nsArray([g.nsNumber(1), g.nsNumber(0.2), g.nsNumber(1)])] })
  g.msg(animationMessage, fade, 'setKeyTimes:', { x: [g.nsArray([g.nsNumber(0), g.nsNumber(0.5), g.nsNumber(1)])] })
  g.msg(animationMessage, fade, 'setDuration:', { d: [1] })
  g._mediaTimeSec = 11
  addLayerAnimation(g, layerPtr, fade, 'fade')
  stepAnimations(g, 11.25)
  assert.ok(Math.abs(layer.opacity - 0.6) < 1e-5, `opacity midpoint=${layer.opacity}`)

  // Transform scale and rotation keyframes
  const scale = g.msg(animationMessage, g.cls('CAKeyframeAnimation'), 'animationWithKeyPath:', { x: [g.nsString('transform.scale')] })
  g.msg(animationMessage, scale, 'setValues:', { x: [g.nsArray([g.nsNumber(1), g.nsNumber(3)])] })
  g.msg(animationMessage, scale, 'setDuration:', { d: [1] })
  g._mediaTimeSec = 11.25
  addLayerAnimation(g, layerPtr, scale, 'scale')
  const rot = g.msg(animationMessage, g.cls('CAKeyframeAnimation'), 'animationWithKeyPath:', { x: [g.nsString('transform.rotation.z')] })
  g.msg(animationMessage, rot, 'setValues:', { x: [g.nsArray([g.nsNumber(0), g.nsNumber(Math.PI)])] })
  g.msg(animationMessage, rot, 'setDuration:', { d: [1] })
  addLayerAnimation(g, layerPtr, rot, 'rot')
  stepAnimations(g, 11.75)
  assert.ok(Math.abs(layer.transformProps['transform.scale'] - 2) < 1e-5)
  assert.ok(Math.abs(layer.transformProps['transform.rotation.z'] - Math.PI / 2) < 1e-5)

  // Discrete calculation mode holds the preceding value until the next key time.
  layer.cornerRadius = 0
  const disc = g.msg(animationMessage, g.cls('CAKeyframeAnimation'), 'animationWithKeyPath:', { x: [g.nsString('cornerRadius')] })
  g.msg(animationMessage, disc, 'setValues:', { x: [g.nsArray([g.nsNumber(10), g.nsNumber(20), g.nsNumber(30)])] })
  g.msg(animationMessage, disc, 'setKeyTimes:', { x: [g.nsArray([g.nsNumber(0), g.nsNumber(0.5), g.nsNumber(1)])] })
  g.msg(animationMessage, disc, 'setCalculationMode:', { x: [g.nsString('discrete')] })
  g.msg(animationMessage, disc, 'setDuration:', { d: [1] })
  g._mediaTimeSec = 12
  addLayerAnimation(g, layerPtr, disc, 'disc')
  stepAnimations(g, 12.25)
  assert.ok(Math.abs(layer.cornerRadius - 10) < 1e-5, `discrete t=.25 -> ${layer.cornerRadius}`)
  stepAnimations(g, 12.6)
  assert.ok(Math.abs(layer.cornerRadius - 20) < 1e-5, `discrete t=.6 -> ${layer.cornerRadius}`)
  stepAnimations(g, 13)
  assert.ok(Math.abs(layer.cornerRadius - 30) < 1e-5, `discrete end -> ${layer.cornerRadius}`)
})

// ===========================================================================
// 34. CAAnimationGroup and CASpringAnimation
// ===========================================================================
test('#34 CASpringAnimation damped harmonic motion and CAAnimationGroup child timing', () => {
  const g = createMotionGuest()
  g._mediaTimeSec = 20
  const layerPtr = g.object('CALayer', {})
  const layer = g.objects.get(layerPtr)
  layer.position = { x: 0, y: 0 }; layer.cornerRadius = 0

  const spring = g.msg(animationMessage, g.cls('CASpringAnimation'), 'animationWithKeyPath:', { x: [g.nsString('position.x')] })
  g.msg(animationMessage, spring, 'setMass:', { d: [2] })
  g.msg(animationMessage, spring, 'setStiffness:', { d: [200] })
  g.msg(animationMessage, spring, 'setDamping:', { d: [8] })
  g.msg(animationMessage, spring, 'setInitialVelocity:', { d: [5] })
  g.msg(animationMessage, spring, 'settlingDuration')
  const settling = g.double(0)
  assert.ok(settling > 0.3 && settling < 4, `settlingDuration=${settling}`)
  g.msg(animationMessage, spring, 'setFromValue:', { x: [g.nsNumber(0)] })
  g.msg(animationMessage, spring, 'setToValue:', { x: [g.nsNumber(10)] })
  addLayerAnimation(g, layerPtr, spring, 'spring')
  let peak = 0
  for (let i = 1; i <= 60; i++) {
    stepAnimations(g, 20 + i * (settling / 60))
    peak = Math.max(peak, layer.position.x)
  }
  assert.ok(peak > 10, `underdamped spring should overshoot target, peak=${peak}`)
  assert.ok(Math.abs(layer.position.x - 10) < 1e-4, `spring settled at ${layer.position.x}`)

  // Group runs children concurrently with parent duration inheritance.
  const fade = g.msg(animationMessage, g.cls('CABasicAnimation'), 'animationWithKeyPath:', { x: [g.nsString('opacity')] })
  g.msg(animationMessage, fade, 'setFromValue:', { x: [g.nsNumber(1)] })
  g.msg(animationMessage, fade, 'setToValue:', { x: [g.nsNumber(0)] })
  const radius = g.msg(animationMessage, g.cls('CAKeyframeAnimation'), 'animationWithKeyPath:', { x: [g.nsString('cornerRadius')] })
  g.msg(animationMessage, radius, 'setValues:', { x: [g.nsArray([g.nsNumber(0), g.nsNumber(20), g.nsNumber(40)])] })
  g.msg(animationMessage, radius, 'setKeyTimes:', { x: [g.nsArray([g.nsNumber(0), g.nsNumber(0.5), g.nsNumber(1)])] })
  const group = g.msg(animationMessage, g.cls('CAAnimationGroup'), 'animation')
  g.msg(animationMessage, group, 'setDuration:', { d: [1] })
  g.msg(animationMessage, group, 'setAnimations:', { x: [g.nsArray([fade, radius])] })
  g._mediaTimeSec = 30
  layer.opacity = 1; layer.cornerRadius = 0
  addLayerAnimation(g, layerPtr, group, 'group')
  stepAnimations(g, 30.25)
  assert.ok(Math.abs(layer.opacity - 0.75) < 1e-5, `group opacity=${layer.opacity}`)
  assert.ok(Math.abs(layer.cornerRadius - 10) < 1e-5, `group radius=${layer.cornerRadius}`)
  stepAnimations(g, 30.5)
  assert.ok(Math.abs(layer.opacity - 0.5) < 1e-5)
  assert.ok(Math.abs(layer.cornerRadius - 20) < 1e-5)
  stepAnimations(g, 31)
  assert.ok(Math.abs(layer.opacity - 0) < 1e-5)
  assert.ok(Math.abs(layer.cornerRadius - 40) < 1e-5)
})

// ===========================================================================
// 35. CAReplicatorLayer
// ===========================================================================
test('#35 CAReplicatorLayer replicates sublayers with instance transform, alpha offset and delay', () => {
  const g = createMotionGuest()
  assert.ok(spriteKitHostNames.size > 0)
  const rep = g.object('CAReplicatorLayer', {})
  const child = g.object('CALayer', {})
  Object.assign(g.objects.get(child), {
    frame: { x: 10, y: 0, width: 20, height: 20 },
    opacity: 1,
    backgroundColor: 'rgba(255,0,0,1)',
  })
  g.msg(animationMessage, rep, 'setInstanceCount:', { x: [4] })
  const ptr = g.alloc(128)
  const m = new Float64Array(16)
  m[0] = 1; m[5] = 1; m[10] = 1; m[15] = 1; m[12] = 25; m[13] = 0
  g.write(ptr, new Uint8Array(m.buffer))
  g.msg(animationMessage, rep, 'setInstanceTransform:', { x: [ptr] })
  g.msg(animationMessage, rep, 'setInstanceAlphaOffset:', { s: [-0.2] })
  g.msg(animationMessage, rep, 'setInstanceDelay:', { d: [0.25] })
  g.msg(animationMessage, rep, 'addSublayer:', { x: [child] })
  const clones = g.objects.get(rep).sublayers
  assert.equal(clones.length, 4, 'instanceCount clones')
  for (let i = 0; i < 4; i++) {
    const rec = g.objects.get(clones[i])
    assert.ok(Math.abs(rec.frame.x - (10 + 25 * i)) < 1e-5, `clone ${i} x=${rec.frame.x}`)
    assert.ok(Math.abs(rec.opacity - (1 - 0.2 * i)) < 1e-5, `clone ${i} opacity=${rec.opacity}`)
    assert.ok(Math.abs(rec.animationDelay - i * 0.25) < 1e-5, `clone ${i} delay=${rec.animationDelay}`)
    assert.equal(rec.instanceIndex, i)
  }
  g.msg(animationMessage, rep, 'setInstanceCount:', { x: [2] })
  assert.equal(g.objects.get(rep).sublayers.length, 2)
})

// ===========================================================================
// 36. SpriteKit SKShapeNode & SKLabelNode parity
// ===========================================================================
test('#36 SKShapeNode and SKLabelNode emit stroke/fill/glow and multiline alignment properties', () => {
  const g = createMotionGuest()
  const { view, scene } = motionScene(g)

  const label = g.msg(spriteKitMessage, g.cls('SKLabelNode'), 'labelNodeWithText:', { x: [g.nsString('hello world wrap')] })
  g.msg(spriteKitMessage, label, 'setFontSize:', { d: [10] })
  g.msg(spriteKitMessage, label, 'setNumberOfLines:', { x: [2] })
  g.msg(spriteKitMessage, label, 'setPreferredMaxLayoutWidth:', { d: [60] })
  g.msg(spriteKitMessage, label, 'setHorizontalAlignmentMode:', { x: [1] })
  g.msg(spriteKitMessage, label, 'setVerticalAlignmentMode:', { x: [1] })
  g.msg(spriteKitMessage, label, 'setPosition:', { d: [100, 80] })
  g.msg(spriteKitMessage, scene, 'addChild:', { x: [label] })
  assert.equal(g.msg(spriteKitMessage, label, 'numberOfLines'), 2)
  g.msg(spriteKitMessage, label, 'preferredMaxLayoutWidth')
  assert.equal(g.double(0), 60)

  const shape = g.msg(spriteKitMessage, g.cls('SKShapeNode'), 'shapeNodeWithRectOfSize:', { d: [40, 20] })
  g.msg(spriteKitMessage, shape, 'setFillColor:', { x: [g.uiColor('#112233')] })
  g.msg(spriteKitMessage, shape, 'setStrokeColor:', { x: [g.uiColor('#445566')] })
  g.msg(spriteKitMessage, shape, 'setLineWidth:', { d: [3] })
  g.msg(spriteKitMessage, shape, 'setGlowWidth:', { d: [5] })
  g.msg(spriteKitMessage, shape, 'setPosition:', { d: [200, 100] })
  g.msg(spriteKitMessage, scene, 'addChild:', { x: [shape] })

  const els = emitSpriteKitScene(g, view)
  const labelEl = els.find(e => e.node === label)
  const shapeEl = els.find(e => e.node === shape)
  assert.ok(labelEl && shapeEl)
  assert.equal(labelEl.text, 'hello world wrap')
  assert.deepEqual(labelEl.lines, ['hello', 'world wrap'])
  assert.equal(labelEl.multiline, true)
  assert.equal(labelEl.numberOfLines, 2)
  assert.equal(labelEl.horizontalAlignmentMode, 1)
  assert.equal(labelEl.verticalAlignmentMode, 1)
  assert.equal(labelEl.font.family, 'HelveticaNeue')
  assert.equal(shapeEl.fillColor, '#112233')
  assert.equal(shapeEl.strokeColor, '#445566')
  assert.equal(shapeEl.lineWidth, 3)
  assert.equal(shapeEl.glowWidth, 5)
  assert.equal(shapeEl.borderWidth, 3)
})

// ===========================================================================
// 37. SKEmitterNode particle simulation
// ===========================================================================
test('#37 SKEmitterNode steps particle birth, lifetime, speed, alpha and scale on foreground clock', () => {
  const g = createMotionGuest()
  const { view, scene } = motionScene(g)
  const emitter = g.msg(spriteKitMessage, g.cls('SKEmitterNode'), 'node')
  g.msg(spriteKitMessage, emitter, 'setParticleBirthRate:', { d: [20] })
  g.msg(spriteKitMessage, emitter, 'setParticleLifetime:', { d: [1] })
  g.msg(spriteKitMessage, emitter, 'setParticleSpeed:', { d: [100] })
  g.msg(spriteKitMessage, emitter, 'setEmissionAngle:', { d: [Math.PI / 2] })
  g.msg(spriteKitMessage, emitter, 'setParticleAlpha:', { d: [1] })
  g.msg(spriteKitMessage, emitter, 'setParticleAlphaSpeed:', { d: [-0.5] })
  g.msg(spriteKitMessage, emitter, 'setParticleScale:', { d: [1] })
  g.msg(spriteKitMessage, emitter, 'setParticleScaleSpeed:', { d: [0.5] })
  g.msg(spriteKitMessage, emitter, 'setParticleColor:', { x: [g.uiColor('#ff8800')] })
  g.msg(spriteKitMessage, emitter, 'setParticlePosition:', { d: [200, 150] })
  g.msg(spriteKitMessage, emitter, 'setPosition:', { d: [200, 150] })
  g.msg(spriteKitMessage, scene, 'addChild:', { x: [emitter] })

  stepSpriteKit(g, 0.1)
  assert.equal(g.msg(spriteKitMessage, emitter, 'particleCount'), 2)
  stepSpriteKit(g, 0.1)
  assert.equal(g.msg(spriteKitMessage, emitter, 'particleCount'), 4)
  let els = emitSpriteKitScene(g, view)
  let emitterEl = els.find(e => e.node === emitter && e.nodeKind === 'emitter')
  assert.ok(emitterEl, 'emitter element emitted')
  assert.equal(emitterEl.particleCount, 4)
  const particles = els.filter(e => e.nodeKind === 'particle')
  assert.equal(particles.length, 4)
  const older = particles.find(p => Math.abs(p.age - 0.1) < 1e-6)
  const fresh = particles.find(p => p.age === 0)
  assert.ok(older && fresh)
  assert.ok(Math.abs(older.opacity - 0.95) < 1e-5, `alpha speed=${older.opacity}`)
  assert.ok(Math.abs(older.scale - 1.05) < 1e-5, `scale speed=${older.scale}`)
  assert.ok(older.bounds.y < fresh.bounds.y, 'upward speed moves particle upward on canvas')
  assert.equal(fresh.background, '#ff8800')

  // Stop births and let existing particles expire.
  g.msg(spriteKitMessage, emitter, 'setParticleBirthRate:', { d: [0] })
  stepSpriteKit(g, 1.1)
  assert.equal(g.msg(spriteKitMessage, emitter, 'particleCount'), 0)
  els = emitSpriteKitScene(g, view)
  emitterEl = els.find(e => e.node === emitter && e.nodeKind === 'emitter')
  assert.equal(emitterEl.particleCount, 0)
})

// ===========================================================================
// 38. SKPhysicsContactDelegate contactTestBitMask begin/end
// ===========================================================================
test('#38 SKPhysicsContactDelegate filters contacts by contactTestBitMask and dispatches begin/end', () => {
  const g = createMotionGuest()
  const { scene } = motionScene(g)
  const world = g.msg(spriteKitMessage, scene, 'physicsWorld')
  g.msg(spriteKitMessage, world, 'setGravity:', { d: [0, 0] })

  const makeBodyNode = (x, y, category, testMask) => {
    const node = g.msg(spriteKitMessage, g.cls('SKSpriteNode'), 'spriteNodeWithColor:size:', { x: [g.uiColor('#ffffff')], d: [20, 20] })
    g.msg(spriteKitMessage, node, 'setPosition:', { d: [x, y] })
    const body = g.msg(spriteKitMessage, g.cls('SKPhysicsBody'), 'bodyWithRectangleOfSize:', { d: [20, 20] })
    g.msg(spriteKitMessage, body, 'setAffectedByGravity:', { x: [0] })
    g.msg(spriteKitMessage, body, 'setCategoryBitMask:', { x: [category] })
    g.msg(spriteKitMessage, body, 'setCollisionBitMask:', { x: [0] })
    g.msg(spriteKitMessage, body, 'setContactTestBitMask:', { x: [testMask] })
    g.msg(spriteKitMessage, node, 'setPhysicsBody:', { x: [body] })
    g.msg(spriteKitMessage, scene, 'addChild:', { x: [node] })
    return { node, body }
  }
  const a = makeBodyNode(100, 100, 1, 2)
  const b = makeBodyNode(105, 100, 2, 0)
  const c = makeBodyNode(200, 100, 4, 0)
  assert.equal(c.body > 0, true)

  const delCls = g.cls('ContactDelegate')
  const delegate = g.object('ContactDelegate', {}, delCls)
  const events = []
  const pair = (regs) => {
    const contact = regs[2]
    g.msg(spriteKitMessage, contact, 'bodyA')
    const bodyA = g.x(0)
    g.msg(spriteKitMessage, contact, 'bodyB')
    const bodyB = g.x(0)
    return [bodyA, bodyB].sort((x, y) => x - y)
  }
  g.defineMethod(delCls, 'didBeginContact:', regs => events.push(['begin', ...pair(regs)]))
  g.defineMethod(delCls, 'didEndContact:', regs => events.push(['end', ...pair(regs)]))
  g.msg(spriteKitMessage, world, 'setContactDelegate:', { x: [delegate] })

  stepSpriteKit(g, 1 / 60)
  assert.deepEqual(events, [['begin', ...[a.body, b.body].sort((x, y) => x - y)]], 'only overlapping tested pair begins')

  g.msg(spriteKitMessage, a.node, 'setPosition:', { d: [300, 100] })
  stepSpriteKit(g, 1 / 60)
  assert.deepEqual(events, [
    ['begin', ...[a.body, b.body].sort((x, y) => x - y)],
    ['end', ...[a.body, b.body].sort((x, y) => x - y)],
  ])
})

// ===========================================================================
// 39. PencilKit ink styles + Catmull-Rom smoothing (Oil and web)
// ===========================================================================
test('#39 PencilKit ink styles and Catmull-Rom smoothing in Oil and web renderer', async t => {
  const { g, call, send } = viewsFixture(t)
  const canvas = send(g.object('PKCanvasView'), 'init')
  const node = {}
  const color = (r, gg, b, a = 1) => send(g.object('UIColor'), 'colorWithRed:green:blue:alpha:', [], [r, gg, b, a])
  const str = s => g.object('NSString', s)
  const pen = send(g.object('PKInkingTool'), 'initWithInkType:color:width:', [str('com.apple.ink.pen'), color(1, 0, 0, 1)], [2])
  send(canvas, 'setTool:', [pen])
  // Curved 3-point polyline; Catmull-Rom bows above the straight segment.
  const { pencilCanvas } = await import('../runtime/ios/pencilkit.mjs')
  assert.equal(pencilCanvas(g, canvas, node, [2, 10, 30, 10, 30, 38]), true)
  assert.equal(node.strokes.length, 1)
  assert.equal(node.strokes[0].inkType, 'pen')
  assert.equal(node.strokes[0].alpha, 1)
  const curvedImage = send(send(canvas, 'drawing'), 'imageFromRect:scale:', [], [0, 0, 40, 40, 1])
  const curved = decode(g.property(call('_UIImagePNGRepresentation', [curvedImage])))
  assert.ok(pixel(curved, 16, 8)[3] > 0, 'Catmull-Rom curve reaches rounded shoulder pixel')
  assert.equal(pixel(curved, 16, 9)[3], 0, 'straight chord pixel above smoothing path remains empty')

  // Marker highlighter and pencil grain metadata.
  const marker = send(g.object('PKInkingTool'), 'initWithInkType:color:width:', [str('com.apple.ink.marker'), color(0, 0, 1, 1)], [8])
  send(canvas, 'setTool:', [marker])
  assert.equal(pencilCanvas(g, canvas, node, [4, 30, 20, 30]), true)
  assert.equal(node.strokes[1].inkType, 'marker')
  assert.equal(node.strokes[1].alpha, 0.5)
  assert.equal(node.strokes[1].cap, 'square')
  const pencil = send(g.object('PKInkingTool'), 'initWithInkType:color:width:', [str('com.apple.ink.pencil'), color(0, 1, 0, 1)], [4])
  send(canvas, 'setTool:', [pencil])
  assert.equal(pencilCanvas(g, canvas, node, [4, 38, 20, 38]), true)
  assert.equal(node.strokes[2].inkType, 'pencil')
  assert.equal(node.strokes[2].alpha, 0.75)

  // Web renderer uses Catmull-Rom Béziers, translucent marker and pencil grain.
  const bundle = buildSync({
    entryPoints: ['web/ios-pencil.ts'], bundle: true, format: 'iife', globalName: 'pencilWeb', write: false,
  }).outputFiles[0].text
  const sandbox = { Math, Number, Array, Object, String, Map, Set, Uint8Array, console }
  runInNewContext(bundle, sandbox)
  const calls = []
  const stack = []
  const ctx = {
    globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: 'butt', lineJoin: 'miter', lineDashOffset: 0,
    save() { stack.push({ alpha: this.globalAlpha, cap: this.lineCap, join: this.lineJoin }); calls.push(['save', this.globalAlpha]) },
    restore() { const top = stack.pop(); if (top) { this.globalAlpha = top.alpha; this.lineCap = top.cap; this.lineJoin = top.join }; calls.push(['restore']) },
    translate() {},
    beginPath() {}, moveTo(x, y) { calls.push(['move', x, y]) },
    lineTo(x, y) { calls.push(['line', x, y]) }, bezierCurveTo(...a) { calls.push(['bezier', ...a]) },
    stroke() { calls.push(['stroke', this.globalAlpha, this.lineWidth, this.lineCap]) },
    fill() {}, arc() {}, fillRect() {}, setLineDash(p) { calls.push(['dash', [...p]]) },
  }
  const paint = { ctx, box() {}, hit() {}, label() {}, m: { width: 100, height: 100 } }
  sandbox.pencilWeb.paintDrawing(paint, { strokes: [
    { points: [0, 0, 10, 10, 20, 0], color: '#ff0000', width: 2, inkType: 'pen' },
    { points: [0, 20, 10, 30, 20, 20], color: '#00ff00', width: 4, inkType: 'pencil' },
    { points: [0, 40, 10, 50, 20, 40], color: '#0000ff', width: 8, inkType: 'marker' },
  ] }, {}, { x: 0, y: 0, width: 100, height: 100 }, 0, 100, false)
  assert.ok(calls.filter(c => c[0] === 'bezier').length >= 6, 'Catmull-Rom emits cubic segments')
  assert.ok(calls.some(c => c[0] === 'dash'), 'pencil uses dashed grain texture')
  assert.ok(calls.some(c => c[0] === 'stroke' && c[3] === 'square' && Math.abs(c[1] - 0.5) < 1e-6), 'marker is translucent square highlighter')
  assert.ok(calls.some(c => c[0] === 'stroke' && Math.abs(c[1] - 0.75) < 1e-6), 'pencil default opacity is 0.75')
})

// ===========================================================================
// 40. AVAudioPlayer.pan + StereoPannerNode and AVAudioSession queries
// ===========================================================================
test('#40 AVAudioPlayer.pan routes through StereoPannerNode and AVAudioSession exposes route/volume/hint', async t => {
  const commands = []
  const { g, call, send, sendD0Bits, sendFloatArg, decodeF32 } = viewsFixture(t, {
    audio: cmd => commands.push(cmd),
    outputVolume: 0.75,
    otherAudioPlaying: true,
  })
  // Minimal 16-bit mono WAV header with 4 frames.
  const wav = new Uint8Array(44 + 8)
  const dv = new DataView(wav.buffer)
  const putStr = (off, s) => { for (let i = 0; i < s.length; i++) wav[off + i] = s.charCodeAt(i) }
  putStr(0, 'RIFF'); dv.setUint32(4, 36 + 8, true); putStr(8, 'WAVE'); putStr(12, 'fmt ')
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true)
  dv.setUint32(24, 8000, true); dv.setUint32(28, 16000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true)
  putStr(36, 'data'); dv.setUint32(40, 8, true)
  const data = g.object('NSData', wav)
  const errSlot = g.alloc(8); g.put(errSlot, 0)
  const player = send(send(g.symbol('_OBJC_CLASS_$_AVAudioPlayer'), 'alloc'), 'initWithData:error:', [data, errSlot])
  assert.ok(player > 0)
  const panBefore = decodeF32(sendD0Bits(player, 'pan'))
  assert.ok(Math.abs(panBefore) < 1e-5)
  sendFloatArg(player, 'setPan:', -0.75)
  const panNegBits = sendD0Bits(player, 'pan')
  assert.ok(Math.abs(decodeF32(panNegBits) + 0.75) < 1e-5)
  sendFloatArg(player, 'setPan:', 2)
  const panMaxBits = sendD0Bits(player, 'pan')
  assert.equal(decodeF32(panMaxBits), 1)
  const panCmd = commands.filter(c => c.type === 'pan').at(-1)
  assert.ok(panCmd && panCmd.pan === 1)
  send(player, 'play')
  const playCmd = commands.filter(c => c.type === 'play').at(-1)
  assert.ok(playCmd && playCmd.pan === 1)

  // AVAudioSession queries.
  const sessionCls = g.symbol('_OBJC_CLASS_$_AVAudioSession')
  const session = call('_objc_msgSend', [sessionCls, g.cstring('sharedInstance')])
  assert.ok(session > 0)
  const volumeBits = sendD0Bits(session, 'outputVolume')
  assert.ok(Math.abs(decodeF32(volumeBits) - 0.75) < 1e-5)
  assert.equal(send(session, 'secondaryAudioShouldBeSilencedHint'), 1)
  assert.equal(send(session, 'isOtherAudioPlaying'), 1)
  const route = send(session, 'currentRoute')
  assert.equal(g.objName(route), 'AVAudioSessionRouteDescription')
  const outputs = send(route, 'outputs')
  const inputs = send(route, 'inputs')
  assert.equal(g.objName(outputs), 'NSArray')
  assert.equal(g.objName(inputs), 'NSArray')
  assert.equal(Array.isArray(g.property(outputs)) ? g.property(outputs).length : 0, 0)

  // StereoPannerNode wiring in the web audio host.
  const bundle = buildSync({
    entryPoints: ['web/ios-audio.ts'], bundle: true, format: 'iife', globalName: 'audio', write: false,
  }).outputFiles[0].text
  const sandbox = { atob, Uint8Array, console }
  runInNewContext(bundle, sandbox)
  const Host = sandbox.audio.IOSAudioHost
  const sources = [], panners = [], gains = []
  const ctx = {
    state: 'running', currentTime: 0, destination: {},
    async close() { ctx.state = 'closed' },
    createGain() {
      const node = { connect(t) { this.target = t }, disconnect() {}, gain: { value: 1 } }
      gains.push(node); return node
    },
    createStereoPanner() {
      const node = { connect(t) { this.target = t }, disconnect() {}, pan: { value: 0 } }
      panners.push(node); return node
    },
    createBufferSource() {
      const node = {
        connect(t) { this.target = t }, disconnect() {}, start() {}, stop() {},
        playbackRate: { value: 1 },
      }
      sources.push(node); return node
    },
    async decodeAudioData() { return { duration: 1 } },
  }
  const host = new Host({ createAudioContext: () => ctx })
  await host.handle({ type: 'play', playerId: 1, data: Uint8Array.of(1, 2), pan: 0.75 })
  assert.equal(panners.length, 1)
  assert.ok(Math.abs(panners[0].pan.value - 0.75) < 1e-6)
  assert.equal(sources[0].target, panners[0])
  assert.equal(gains[0].target, ctx.destination)
  assert.equal(panners[0].target, gains[1])
  await host.handle({ type: 'pan', playerId: 1, pan: -0.5 })
  assert.ok(Math.abs(panners[0].pan.value + 0.5) < 1e-6)
  await host.handle({ type: 'pan', playerId: 1, pan: -9 })
  assert.equal(panners[0].pan.value, -1)
  await host.dispose()
})

