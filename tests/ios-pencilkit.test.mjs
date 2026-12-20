import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { decode, encode } from 'fast-png'
import { imageFromData, imageThumbnail } from '../runtime/ios/image-codecs.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { pencilCanvas } from '../runtime/ios/pencilkit.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn(), oil = await loadOil(await readFile('public/ios.wasm'))
const drawingType = '_$s9PencilKit9PKDrawingV'
const bridge = drawingType + '36_unconditionallyBridgeFromObjectiveCyACSoABCSgFZ'
const image = drawingType + '5image4from5scaleSo7UIImageCSo6CGRectV_12CoreGraphics7CGFloatVtF'
const strokeList = drawingType + '7strokesSayAA8PKStrokeVGvg'
const opaque = [17, 17, 17, 255], transparent = [0, 0, 0, 0]
function pixel(image, x, y) {
  const at = 4 * (image.width * y + x)
  return [...image.data.slice(at, at + 4)]
}
function fixture(t) {
  const g = new Views(uc, arm64Fixture(put => put(0x200, 0xd65f03c0)), { oil })
  t.after(() => g.close())
  const floats = values => values.forEach((value, i) => g.double(i, value))
  const call = (name, args = {}, values = []) => {
    floats(values)
    return Number(g.call(g.symbol(name), args)[0])
  }
  const send = (obj, selector, ...args) => call('_objc_msgSend', [obj, g.cstring(selector), ...args])
  const canvas = send(g.object('PKCanvasView'), 'init')
  const drawing = () => send(canvas, 'drawing')
  const snapshot = () => {
    const ref = g.alloc(32)
    call(bridge, { 0: drawing(), 8: ref })
    assert.equal(g.ptr(ref), drawing())
    return ref
  }
  const bounds = ref => {
    g.reg(20, ref)
    g.dispatch(drawingType + '6boundsSo6CGRectVvg')
    return [0, 1, 2, 3].map(i => g.double(i))
  }
  const png = ref => decode(g.property(call('_UIImagePNGRepresentation', [ref])))
  const node = {}
  const stroke = points => pencilCanvas(g, canvas, node, points)
  assert.equal(pencilCanvas(g, canvas, node), true)
  return { g, floats, call, send, canvas, drawing, snapshot, bounds, png, stroke, node }
}

test('Swift drawing values retain their own count and crop as the canvas changes', t => {
  const { g, call, send, canvas, drawing, snapshot, bounds, stroke, node } = fixture(t)
  const empty = snapshot()
  const list = ref => call(strokeList, { 20: ref })
  assert.deepEqual(bounds(empty), [Infinity, Infinity, 0, 0])
  assert.equal(g.ptr(list(empty) + 16), 0)
  assert.equal(stroke([3.5, 4, 6, 7.5]), true)
  const first = snapshot()
  assert.equal(stroke([1, 2, 25.5, 28]), true)
  const both = snapshot()
  assert.deepEqual(bounds(first), [2, 2.5, 5.5, 6.5])
  assert.deepEqual(bounds(both), [-0.5, 0.5, 27.5, 29])
  assert.equal(g.ptr(list(first) + 16), 1)
  const array = list(both)
  assert.equal(g.ptr(array + 16), 2)
  assert.equal(g.objName(g.ptr(array + 32)), 'PKStroke')
  assert.equal(g.objName(g.ptr(array + 40)), 'PKStroke')
  assert.deepEqual(bounds(empty), [Infinity, Infinity, 0, 0])
  send(canvas, 'setDrawing:', g.ptr(first))
  assert.equal(drawing(), g.ptr(first))
  assert.equal(pencilCanvas(g, canvas, node), true)
  assert.deepEqual(node.strokes.map(s => s.points), [[3.5, 4, 6, 7.5]])
  assert.equal(stroke([40, 40]), true)
  assert.deepEqual(bounds(both), [-0.5, 0.5, 27.5, 29])
  assert.deepEqual(bounds(first), [2, 2.5, 5.5, 6.5])
})

test('tool picker visibility follows its first responder, policy and observer removal', t => {
  const { g, send, canvas, node, stroke } = fixture(t)
  const picker = send(g.object('PKToolPicker'), 'init')
  send(picker, 'setVisible:forFirstResponder:', 1, canvas)
  send(picker, 'addObserver:', canvas)
  assert.equal(g.objects.get(canvas).toolPicker, picker)
  assert.equal(send(picker, 'isVisible'), 0)
  assert.equal(send(canvas, 'becomeFirstResponder'), 1)
  assert.equal(send(canvas, 'isFirstResponder'), 1)
  assert.equal(send(picker, 'isVisible'), 1)
  assert.equal(send(canvas, 'resignFirstResponder'), 1)
  assert.equal(send(picker, 'isVisible'), 0)
  send(picker, 'removeObserver:', canvas)
  assert.equal(g.objects.get(canvas).toolPicker, 0)
  send(canvas, 'setDrawingPolicy:', 2)
  assert.equal(send(canvas, 'drawingPolicy'), 2)
  assert.equal(stroke([4, 6]), false)
  send(canvas, 'setDrawingPolicy:', 1)
  assert.equal(send(canvas, 'isDrawingEnabled'), 1)
  assert.equal(stroke([4, 6]), true)
  assert.equal(node.strokes.length, 1)
})

test('crop coordinates, scale and round caps survive nested UIImage compositing', t => {
  const { g, floats, call, canvas, drawing, send, snapshot, png, stroke } = fixture(t)
  assert.equal(stroke([10, 20, 19, 20]), true)
  assert.equal(stroke([28, 25]), true)
  const ref = snapshot()
  floats([11, 22, 24, 17, -2.5, 3])
  g.dispatch('_CGRectInset')
  assert.deepEqual([0, 1, 2, 3].map(i => g.double(i)), [8.5, 25, 29, 11])
  const source = call(image, { 20: ref }, [8, 18, 24, 12, 2])
  const current = g.property(source)
  assert.equal(g.objName(source), 'UIImage')
  assert.deepEqual([current.width, current.height, current.scale], [24, 12, 2])
  const output = png(source)
  assert.deepEqual([output.width, output.height], [48, 24])
  assert.deepEqual(pixel(output, 0, 0), transparent)
  assert.deepEqual(pixel(output, 2, 4), opaque)
  assert.deepEqual(pixel(output, 21, 4), opaque)
  assert.deepEqual(pixel(output, 40, 14), opaque)
  assert.deepEqual(pixel(output, 32, 9), transparent)
  floats([8, 18, 24, 12, 2])
  assert.deepEqual(png(send(drawing(), 'imageFromRect:scale:')), output)
  call('_UIGraphicsBeginImageContext', [], [80, 32])
  floats([2, 4])
  send(source, 'drawAtPoint:')
  floats([30, 2, 48, 24])
  send(source, 'drawInRect:')
  const result = png(call('_UIGraphicsGetImageFromCurrentImageContext'))
  call('_UIGraphicsEndImageContext')
  assert.deepEqual(pixel(result, 4, 6), opaque)
  assert.deepEqual(pixel(result, 22, 11), opaque)
  assert.deepEqual(pixel(result, 34, 6), opaque)
  assert.deepEqual(pixel(result, 70, 16), opaque)
  assert.deepEqual(pixel(result, 27, 11), transparent)
  assert.deepEqual(png(source), output)
  send(canvas, 'setDrawing:', 0)
  assert.equal(g.ptr(call(strokeList, { 20: snapshot() }) + 16), 0)
})

test('tablet drawings use one proportional scale inside the existing renderer allocation', t => {
  const { g, call, snapshot, stroke } = fixture(t)
  assert.equal(stroke([100, 200]), true)
  const ref = snapshot()
  for (const [width, height] of [[996, 1255], [1340, 910], [2300.25, 112.75]]) {
    const value = g.property(call(image, { 20: ref }, [0, 0, width, height, 2]))
    assert.deepEqual([value.width, value.height], [width, height])
    assert.ok(value.scale > 1 && value.scale < 2)
    assert.ok(value.pixelWidth <= 4096 && value.pixelHeight <= 4096)
    assert.equal(value.pixelWidth, Math.ceil(value.scale * width))
    assert.equal(value.pixelHeight, Math.ceil(value.scale * height))
    assert.equal(value.rgba.length, value.pixelWidth * value.pixelHeight * 4)
    assert.ok(value.rgba.length <= 4 * 4194304)
  }
  for (const bad of [[0,0,0,1,1], [NaN,0,4,4,1], [0,0,3,3,-1], [0,0,3,3,Infinity]]) {
    assert.equal(call(image, { 20: ref }, bad), 0)
  }
})

test('gesture, sample and stroke ceilings reject the entire edit and preserve the previous value', t => {
  const { send, canvas, drawing, stroke, node } = fixture(t)
  const empty = drawing()
  assert.equal(stroke(Array(4098).fill(0)), false)
  assert.equal(drawing(), empty)
  const points = Array.from({ length: 4096 }, (_, i) => i / 2)
  for (let i = 0; i < 8; i++) assert.equal(stroke(points), true)
  const full = drawing()
  assert.equal(stroke([1, 2]), false)
  assert.equal(drawing(), full)
  assert.equal(node.strokes.length, 8)
  send(canvas, 'setDrawing:', empty)
  for (let i = 0; i < 256; i++) assert.equal(stroke([i, i]), true)
  const last = drawing()
  assert.equal(stroke([256, 256]), false)
  assert.equal(drawing(), last)
  assert.equal(node.strokes.length, 256)
})

test('repeated full-surface diagonals also bound the raster work and preserve document geometry', t => {
  const { g, call, snapshot, stroke } = fixture(t)
  const path = Array.from({ length: 2048 }, (_, i) => i % 2 ? [1024, 1024] : [0, 0]).flat()
  assert.equal(stroke(path), true)
  const value = g.property(call(image, { 20: snapshot() }, [0, 0, 1024, 1024, 2]))
  assert.deepEqual([value.width, value.height], [1024, 1024])
  assert.equal(value.pixelWidth, value.pixelHeight)
  assert.ok(value.pixelWidth > 0 && value.pixelWidth < 256)
  assert.deepEqual([...value.rgba.slice(0, 4)], opaque)
  assert.deepEqual([...value.rgba.slice(-4)], opaque)
})

test('large display PNG resampling preserves source pixels, limits and center alignment', () => {
  const width = 1137, height = 1059
  const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => (i >> 6) + (i & 3))
  const bytes = encode({ width, height, data, channels: 4 })
  const input = imageFromData(bytes)
  assert.equal(imageThumbnail(input, 2000), input)
  for (const edge of [1, 96, 384, 1100]) {
    const result = imageThumbnail(input, edge, true)
    const out = decode(result.png)
    assert.equal(out.width, edge)
    assert.equal(out.height, Math.round(height * edge / width))
    for (let j = 0; j < 12; j++) {
      const x = Math.floor(j * out.width / 12), y = Math.floor((11 - j) * out.height / 12)
      const sx = Math.floor((x + 0.5) * width / out.width), sy = Math.floor((y + 0.5) * height / out.height)
      const at = (sy * width + sx) * 4
      assert.deepEqual(pixel(out, x, y), [...data.slice(at, at + 4)])
    }
  }
  assert.equal(imageThumbnail({ ...input, width: 4097 }, 240), undefined)
  assert.equal(imageThumbnail({ ...input, height: 1058 }, 240), undefined)
  assert.equal(imageThumbnail({ ...input, png: bytes.slice(0, 22) }, 240), undefined)
})
