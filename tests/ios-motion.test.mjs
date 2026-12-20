import test from 'node:test'
import assert from 'node:assert/strict'
import { addLayerAnimation, layerAnimationKeys, stepAnimations } from '../runtime/ios/animation.mjs'
import createMotion from '../runtime/wasm/motion.mjs'

function attach(options) {
  const layer = { name: 'CALayer' }
  const anim = {
    kind: 'basic', keyPath: 'zPosition', duration: 1, explicitDuration: true,
    fromValue: { kind: 'number', value: 0 }, toValue: { kind: 'number', value: 1 },
    ...options,
  }
  const g = { _mediaTimeSec: 0, objects: new Map([[1, layer], [2, { value: anim }]]) }
  assert.equal(addLayerAnimation(g, 1, 2, 'motion'), true)
  return { g, layer, at(t) { stepAnimations(g, t); return layer.zPosition } }
}

function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) <= 2e-12, `${actual} should match ${expected}`)
}

test('the motion module instantiates without host services and uses two cell pages', () => {
  const motion = createMotion()
  assert.equal(motion.cells.byteLength, 2 * 65536)
})

test('repeat phase matches JS remainder even at fractional boundaries and after large clock jumps', () => {
  for (const duration of [0.1, 0.125, 0.3, 1 / 60, 1e-300, Number.MIN_VALUE]) {
    for (const autoreverses of [true, false]) {
      const { at } = attach({ duration, autoreverses, repeatCount: 1e20 })
      const period = autoreverses ? duration * 2 : duration
      for (const t of [0, duration, period * 3, 0.3, 0.7, 123.456, 2 ** 46 + 0.125, Number.MAX_VALUE]) {
        const phase = t % period
        const elapsed = phase > duration ? duration - (phase - duration) : phase
        assert.equal(at(t), elapsed / duration)
      }
    }
  }
})

test('backwards fill, time offset, repeat duration and zero-duration endpoints stay distinct', () => {
  const { g, at } = attach({
    beginTime: 1, timeOffset: -0.5, speed: 2, repeatDuration: 2.75, autoreverses: true,
    fillMode: 'kCAFillModeBoth',
  })
  assert.equal(at(0), 0)
  assert.equal(at(1.5), 0.5)
  assert.equal(at(2.375), 0.25)
  assert.equal(at(2.625), 0)
  assert.deepEqual(layerAnimationKeys(g, 1), [])
  const instant = attach({ beginTime: 0.5, duration: 0, autoreverses: true, repeatCount: Infinity })
  assert.equal(instant.at(0), undefined)
  assert.equal(instant.at(0.5), 1)
  assert.deepEqual(layerAnimationKeys(instant.g, 1), [])
})

test('custom timing curve solves x(t) with stationary tangents and unbounded y controls', () => {
  const { g, at } = attach({ timingFunction: 3 })
  // x(u) = u^3, y(u) = 6(1-u)^2 u - 3(1-u)u^2 + u^3.
  g.objects.set(3, { value: { c1x: 0, c1y: 2, c2x: 0, c2y: -1 } })
  for (const t of [0, 0.0001, 0.01, 0.125, 0.5, 0.9, 1]) {
    const u = Math.cbrt(t)
    const expected = 6 * (1 - u) ** 2 * u - 3 * (1 - u) * u ** 2 + u ** 3
    assert.ok(Math.abs(at(t) - expected) < 0.0002)
  }
})

test('spring samples agree with the damped oscillator in all three regimes', () => {
  const velocity = -1.25
  for (const damping of [6, 20, 34]) {
    const { at } = attach({ kind: 'spring', mass: 1, stiffness: 100, damping, initialVelocity: velocity })
    for (const t of [0, 1 / 120, 0.125, 0.31, 0.95]) {
      const decay = damping / 2
      const w = Math.sqrt(Math.abs(100 - decay ** 2))
      const c = decay < 10 ? Math.cos(w * t) : Math.cosh(w * t)
      const s = !w ? t : (decay < 10 ? Math.sin(w * t) : Math.sinh(w * t)) / w
      close(at(t), 1 + Math.exp(-decay * t) * (-c + (velocity - decay) * s))
    }
    assert.equal(at(1), 1)
  }
})

test('large keyframe lists interpolate across workspace boundaries and preserve key-time ties', () => {
  const n = 6000
  const values = Array.from({ length: n + 1 }, (_, i) => ({ kind: 'number', value: i }))
  const { at } = attach({ kind: 'keyframe', values })
  for (const index of [0, 2726.5, 2727, 2727.25, 5453.75, 5454, 5454.25, n]) close(at(index / n), index)
  const ties = attach({
    kind: 'keyframe',
    values: values.slice(0, 4),
    keyTimes: [0, 0.5, 0.5, 1].map(value => ({ kind: 'number', value })),
  })
  assert.equal(ties.at(0.5), 1)
  assert.equal(ties.at(0.75), 2.5)
})

test('relative CGRect tracks preserve fractional components and update the owning view', () => {
  const { g, layer, at } = attach({
    keyPath: 'bounds',
    fromValue: { x: 0.125, y: -0.5, width: 18.75, height: 20 },
    byValue: { x: -0.5, y: 1, width: 5, height: -4 },
    toValue: 0,
  })
  const owner = { frame: { x: 3, y: 4, width: 10, height: 15 } }
  g.objects.set(3, owner)
  layer.ownerView = 3
  at(0.25)
  assert.deepEqual(layer.bounds, { x: 0, y: -0.25, width: 20, height: 19 })
  assert.deepEqual(owner.frame, { x: 3, y: 4, width: 20, height: 19 })
})
