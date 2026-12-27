import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { decode } from 'fast-png'
import { graphicsDispatch, renderPDF, renderPNG } from '../runtime/ios/graphics.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { pencilCanvas } from '../runtime/ios/pencilkit.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn(), oil = await loadOil(await readFile('public/ios.wasm'))
const drawingType = '_$s9PencilKit9PKDrawingV'
const bridge = drawingType + '36_unconditionallyBridgeFromObjectiveCyACSoABCSgFZ'
const strokeList = drawingType + '7strokesSayAA8PKStrokeVGvg'

const image = (width, height, ops) => decode(renderPNG({ width, height }, ops))
const pixel = (img, x, y) => {
  const i = (y * img.width + x) * 4
  return [...img.data.slice(i, i + 4)]
}
const pdfText = bytes => new TextDecoder().decode(bytes)

function verifyPDF(bytes, pages) {
  const pdf = pdfText(bytes)
  assert.equal(pdf.length, bytes.length)
  assert.match(pdf, /^%PDF-1\.4\n/)
  const xref = Number(pdf.match(/startxref\n(\d+)\n%%EOF\n$/)[1])
  const lines = pdf.slice(xref).split('\n')
  const count = 4 + pages * 2
  assert.deepEqual(lines.slice(0, 3), ['xref', '0 ' + count, '0000000000 65535 f '])
  for (let id = 1; id < count; id++) {
    const loc = lines[id + 2]
    assert.match(loc, /^\d{10} 00000 n $/)
    assert.ok(pdf.startsWith(id + ' 0 obj\n', Number(loc.slice(0, 10))))
  }
  const streams = [...pdf.matchAll(/<< \/Length (\d+) >>\nstream\n([\s\S]*?)endstream\n/g)]
  assert.equal(streams.length, pages)
  for (const [, size, body] of streams) assert.equal(body.length, Number(size))
  return { pdf, streams: streams.map(m => m[2]) }
}

function fixture(t, options = {}) {
  const g = new Views(uc, arm64Fixture(put => put(0x200, 0xd65f03c0)), { oil, ...options })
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
  const png = imgRef => decode(g.property(call('_UIImagePNGRepresentation', [imgRef])))
  const color = (r, gch, b, a = 1) => send(g.object('UIColor'), 'colorWithRed:green:blue:alpha:', [], [r, gch, b, a])
  const str = s => g.object('NSString', s)
  const strokeCount = drawingRef => {
    const ref = g.alloc(32)
    call(bridge, { 0: drawingRef, 8: ref })
    return Number(g.ptr(call(strokeList, { 20: ref }) + 16))
  }
  return { g, floats, call, send, writeDoubles, png, color, str, strokeCount }
}

test('PencilKit PKInkingTool renders per-stroke color, width and inkType opacity/cap', t => {
  const { g, send, png, color, str } = fixture(t)
  const canvas = send(g.object('PKCanvasView'), 'init')
  const node = {}

  const redPen = send(g.object('PKInkingTool'), 'initWithInkType:color:width:', [str('com.apple.ink.pen'), color(1, 0, 0, 1)], [6])
  assert.equal(g.property(send(redPen, 'inkType')), 'com.apple.ink.pen')
  assert.equal(g.property(send(redPen, 'color')), 'rgba(255,0,0,1)')
  send(redPen, 'width')
  assert.equal(g.double(0), 6)

  const blueMarker = send(g.object('PKInkingTool'), 'initWithInkType:color:width:', [str('com.apple.ink.marker'), color(0, 0, 1, 1)], [8])
  const greenPencil = send(g.object('PKInkingTool'), 'initWithInkType:color:width:', [str('com.apple.ink.pencil'), color(0, 1, 0, 1)], [4])

  send(canvas, 'setTool:', [redPen])
  assert.equal(send(canvas, 'tool'), redPen)
  assert.equal(pencilCanvas(g, canvas, node, [10, 10, 30, 10]), true)

  send(canvas, 'setTool:', [blueMarker])
  assert.equal(pencilCanvas(g, canvas, node, [10, 26, 30, 26]), true)

  send(canvas, 'setTool:', [greenPencil])
  assert.equal(pencilCanvas(g, canvas, node, [10, 40, 30, 40]), true)

  assert.equal(node.strokes.length, 3)
  assert.equal(node.strokes[0].color, 'rgba(255,0,0,1)')
  assert.equal(node.strokes[0].width, 6)
  assert.equal(node.strokes[0].inkType, 'pen')
  assert.equal(node.strokes[0].alpha, 1)
  assert.equal(node.strokes[0].cap, 'round')

  assert.equal(node.strokes[1].color, 'rgba(0,0,255,1)')
  assert.equal(node.strokes[1].width, 8)
  assert.equal(node.strokes[1].inkType, 'marker')
  assert.equal(node.strokes[1].alpha, 0.5)
  assert.equal(node.strokes[1].cap, 'square')

  assert.equal(node.strokes[2].color, 'rgba(0,255,0,1)')
  assert.equal(node.strokes[2].width, 4)
  assert.equal(node.strokes[2].inkType, 'pencil')
  assert.equal(node.strokes[2].alpha, 0.75)
  assert.equal(node.strokes[2].cap, 'round')

  const rendered = png(send(send(canvas, 'drawing'), 'imageFromRect:scale:', [], [0, 0, 40, 50, 1]))
  // Red pen stroke: full opacity, width 6 around y=10
  assert.deepEqual(pixel(rendered, 20, 10), [255, 0, 0, 255])
  assert.deepEqual(pixel(rendered, 20, 12), [255, 0, 0, 255])
  assert.deepEqual(pixel(rendered, 20, 14), [0, 0, 0, 0])
  // Blue marker stroke: 50% opacity, width 8, square cap extends past x=10 to x=6..9 including corner (7, 23)
  assert.deepEqual(pixel(rendered, 20, 26), [0, 0, 255, 128])
  assert.deepEqual(pixel(rendered, 7, 23), [0, 0, 255, 128])
  // Green pencil stroke: 75% opacity
  assert.deepEqual(pixel(rendered, 20, 40), [0, 255, 0, 191])
})

test('PencilKit PKEraserTool vector erasing removes intersected strokes and bitmap erasing clears touched pixels', t => {
  const { g, send, png, color, str } = fixture(t)
  const canvas = send(g.object('PKCanvasView'), 'init')
  const node = {}

  const pen = send(g.object('PKInkingTool'), 'initWithInkType:color:width:', [str('pen'), color(1, 0, 0, 1)], [6])
  send(canvas, 'setTool:', [pen])
  assert.equal(pencilCanvas(g, canvas, node, [10, 10, 30, 10]), true)
  assert.equal(pencilCanvas(g, canvas, node, [10, 30, 30, 30]), true)
  assert.equal(node.strokes.length, 2)

  // Vector eraser (eraserType = 0) crossing only the top stroke
  const vectorEraser = send(g.object('PKEraserTool'), 'initWithEraserType:', [0])
  assert.equal(send(vectorEraser, 'eraserType'), 0)
  send(canvas, 'setTool:', [vectorEraser])
  // Miss both strokes first
  assert.equal(pencilCanvas(g, canvas, node, [60, 60, 70, 60]), true)
  assert.equal(node.strokes.length, 2)
  // Hit only the top stroke
  assert.equal(pencilCanvas(g, canvas, node, [20, 5, 20, 15]), true)
  assert.equal(node.strokes.length, 1)
  assert.deepEqual(node.strokes[0].points, [10, 30, 30, 30])

  // Bitmap eraser (eraserType = 1) erases only the middle of the remaining stroke
  const bitmapEraser = send(g.object('PKEraserTool'), 'initWithEraserType:width:', [1], [8])
  assert.equal(send(bitmapEraser, 'eraserType'), 1)
  send(bitmapEraser, 'width')
  assert.equal(g.double(0), 8)
  send(canvas, 'setTool:', [bitmapEraser])
  assert.equal(pencilCanvas(g, canvas, node, [20, 24, 20, 36]), true)

  const rendered = png(send(send(canvas, 'drawing'), 'imageFromRect:scale:', [], [0, 0, 40, 40, 1]))
  assert.deepEqual(pixel(rendered, 12, 30), [255, 0, 0, 255])
  assert.deepEqual(pixel(rendered, 20, 30), [0, 0, 0, 0])
  assert.deepEqual(pixel(rendered, 28, 30), [255, 0, 0, 255])
})

test('PencilKit PKToolPicker selectedTool syncs canvas tool and dispatches toolPickerSelectedToolDidChange:', t => {
  const observed = []
  const { g, send, color, str } = fixture(t, { objc: key => observed.push(key) })
  const canvas = send(g.object('PKCanvasView'), 'init')
  const customObserver = g.object('ToolObserver', {})
  const picker = send(g.object('PKToolPicker'), 'init')
  const marker = send(g.object('PKInkingTool'), 'initWithInkType:color:width:', [str('marker'), color(0, 0.5, 1, 1)], [10])
  const eraser = send(g.object('PKEraserTool'), 'initWithEraserType:', [0])

  send(picker, 'addObserver:', [canvas])
  send(picker, 'addObserver:', [customObserver])
  send(picker, 'setSelectedTool:', [marker])

  assert.equal(send(picker, 'selectedTool'), marker)
  assert.equal(send(canvas, 'tool'), marker)
  assert.ok(observed.includes('PKCanvasView.toolPickerSelectedToolDidChange:'))
  assert.ok(observed.includes('ToolObserver.toolPickerSelectedToolDidChange:'))

  observed.length = 0
  send(picker, 'removeObserver:', [customObserver])
  send(picker, 'setSelectedTool:', [eraser])
  assert.equal(send(canvas, 'tool'), eraser)
  assert.ok(observed.includes('PKCanvasView.toolPickerSelectedToolDidChange:'))
  assert.ok(!observed.includes('ToolObserver.toolPickerSelectedToolDidChange:'))
})

test('PencilKit PKCanvasView undo/redo snapshot stack and PKDrawing serialization + appending round-trip', t => {
  const { g, send, png, color, str, strokeCount } = fixture(t)
  const canvas = send(g.object('PKCanvasView'), 'init')
  const node = {}

  assert.equal(send(canvas, 'canUndo'), 0)
  assert.equal(send(canvas, 'canRedo'), 0)

  const redPen = send(g.object('PKInkingTool'), 'initWithInkType:color:width:', [str('pen'), color(1, 0, 0, 1)], [4])
  const blueMarker = send(g.object('PKInkingTool'), 'initWithInkType:color:width:', [str('marker'), color(0, 0, 1, 1)], [6])

  send(canvas, 'setTool:', [redPen])
  assert.equal(pencilCanvas(g, canvas, node, [4, 8, 16, 8]), true)
  const afterFirst = send(canvas, 'drawing')
  assert.equal(send(canvas, 'canUndo'), 1)
  assert.equal(send(canvas, 'canRedo'), 0)

  send(canvas, 'setTool:', [blueMarker])
  assert.equal(pencilCanvas(g, canvas, node, [4, 20, 16, 20]), true)
  assert.equal(strokeCount(send(canvas, 'drawing')), 2)

  // Undo back to 1 stroke, then to 0 strokes
  assert.equal(send(canvas, 'undo'), 1)
  assert.equal(strokeCount(send(canvas, 'drawing')), 1)
  assert.equal(send(canvas, 'canUndo'), 1)
  assert.equal(send(canvas, 'canRedo'), 1)

  assert.equal(send(canvas, 'undo'), 1)
  assert.equal(strokeCount(send(canvas, 'drawing')), 0)
  assert.equal(send(canvas, 'canUndo'), 0)
  assert.equal(send(canvas, 'canRedo'), 1)
  assert.equal(send(canvas, 'undo'), 0)

  // Redo twice back to 2 strokes
  assert.equal(send(canvas, 'redo'), 1)
  assert.equal(send(canvas, 'redo'), 1)
  assert.equal(strokeCount(send(canvas, 'drawing')), 2)
  assert.equal(send(canvas, 'canRedo'), 0)

  // New stroke after undo clears redo stack
  assert.equal(send(canvas, 'undo'), 1)
  assert.equal(send(canvas, 'canRedo'), 1)
  assert.equal(pencilCanvas(g, canvas, node, [4, 26, 16, 26]), true)
  assert.equal(send(canvas, 'canRedo'), 0)

  // PKDrawing dataRepresentation -> initWithData:error: round-trip
  const original = send(canvas, 'drawing')
  const encoded = send(original, 'dataRepresentation')
  assert.equal(g.objName(encoded), 'NSData')
  assert.ok(g.property(encoded) instanceof Uint8Array)

  const errSlot = g.alloc(8)
  const restored = send(g.object('PKDrawing'), 'initWithData:error:', [encoded, errSlot])
  assert.ok(restored !== 0)
  assert.equal(g.ptr(errSlot), 0)
  assert.equal(strokeCount(restored), 2)

  const imgOrig = png(send(original, 'imageFromRect:scale:', [], [0, 0, 24, 32, 1]))
  const imgRestored = png(send(restored, 'imageFromRect:scale:', [], [0, 0, 24, 32, 1]))
  assert.deepEqual([...imgRestored.data], [...imgOrig.data])

  // Corrupt data sets NSError and returns 0
  const badData = g.object('NSData', new TextEncoder().encode('not valid drawing json'))
  const failed = send(g.object('PKDrawing'), 'initWithData:error:', [badData, errSlot])
  assert.equal(failed, 0)
  assert.equal(g.objName(g.ptr(errSlot)), 'NSError')

  // drawingByAppendingDrawing: produces immutable combined drawing
  const combined = send(afterFirst, 'drawingByAppendingDrawing:', [restored])
  assert.equal(strokeCount(afterFirst), 1)
  assert.equal(strokeCount(restored), 2)
  assert.equal(strokeCount(combined), 3)
})

test('CoreGraphics CGBlendMode composites normal, separable and Porter-Duff modes accurately', t => {
  const { g, call } = fixture(t)
  const renderBlend = (mode, src, dst = [200, 100, 50, 1]) => {
    call('_UIGraphicsBeginImageContext', [], [2, 1])
    const ctx = call('_UIGraphicsGetCurrentContext')
    call('_CGContextSetRGBFillColor', [ctx], [dst[0] / 255, dst[1] / 255, dst[2] / 255, dst[3]])
    call('_CGContextFillRect', [ctx], [0, 0, 1, 1])
    call('_CGContextSetBlendMode', [ctx, mode])
    call('_CGContextSetRGBFillColor', [ctx], [src[0] / 255, src[1] / 255, src[2] / 255, src[3]])
    call('_CGContextFillRect', [ctx], [0, 0, 2, 1])
    const out = decode(g.property(call('_UIGraphicsGetImageFromCurrentImageContext')).png)
    call('_UIGraphicsEndImageContext')
    return { overDst: pixel(out, 0, 0), overEmpty: pixel(out, 1, 0) }
  }

  // 0: normal
  assert.deepEqual(renderBlend(0, [0, 255, 0, 1]).overDst, [0, 255, 0, 255])
  // 1: multiply (200*128/255 ≈ 100, 100*255/255 = 100, 50*0 = 0)
  assert.deepEqual(renderBlend(1, [128, 255, 0, 1]).overDst, [100, 100, 0, 255])
  // 2: screen (255 - (255-200)*(255-128)/255 ≈ 228)
  assert.deepEqual(renderBlend(2, [128, 0, 255, 1]).overDst, [228, 100, 255, 255])
  // 3: overlay (r: cd=200/255>0.5 => 1-2*(1-cd)*(1-cs), g: cd=100/255<0.5 => 2*cd*cs)
  const ov = renderBlend(3, [128, 128, 255, 1]).overDst
  assert.ok(ov[0] > 195 && ov[0] < 205)
  assert.ok(ov[1] > 95 && ov[1] < 105)
  assert.ok(ov[2] > 95 && ov[2] < 105)
  // 4: darken
  assert.deepEqual(renderBlend(4, [120, 180, 30, 1]).overDst, [120, 100, 30, 255])
  // 5: lighten
  assert.deepEqual(renderBlend(5, [120, 180, 30, 1]).overDst, [200, 180, 50, 255])
  // 16: clear
  assert.deepEqual(renderBlend(16, [255, 255, 255, 1]).overDst, [0, 0, 0, 0])
  // 17: copy (replaces destination alpha and color)
  assert.deepEqual(renderBlend(17, [0, 200, 100, 0.5]).overDst, [0, 200, 100, 128])
  // 18: sourceIn (only inside destination)
  const sIn = renderBlend(18, [0, 255, 0, 1])
  assert.deepEqual(sIn.overDst, [0, 255, 0, 255])
  assert.deepEqual(sIn.overEmpty, [0, 0, 0, 0])
  // 19: sourceOut (only outside destination)
  const sOut = renderBlend(19, [0, 255, 0, 1])
  assert.deepEqual(sOut.overDst, [0, 0, 0, 0])
  assert.deepEqual(sOut.overEmpty, [0, 255, 0, 255])
  // 20: sourceAtop (blends inside destination, transparent outside)
  const sAtop = renderBlend(20, [0, 255, 0, 0.5])
  assert.deepEqual(sAtop.overDst, [100, 178, 25, 255])
  assert.deepEqual(sAtop.overEmpty, [0, 0, 0, 0])
  // 21: destinationOver (dest stays on top, source fills transparent area)
  const dOver = renderBlend(21, [0, 255, 0, 1])
  assert.deepEqual(dOver.overDst, [200, 100, 50, 255])
  assert.deepEqual(dOver.overEmpty, [0, 255, 0, 255])
  // 22: destinationIn (masks destination by source alpha)
  const dIn = renderBlend(22, [0, 255, 0, 0.5])
  assert.deepEqual(dIn.overDst, [200, 100, 50, 128])
  assert.deepEqual(dIn.overEmpty, [0, 0, 0, 0])
  // 23: destinationOut (erases destination where source is opaque)
  const dOut = renderBlend(23, [0, 255, 0, 1])
  assert.deepEqual(dOut.overDst, [0, 0, 0, 0])
  assert.deepEqual(dOut.overEmpty, [0, 0, 0, 0])
})

test('CoreGraphics line caps (butt/round/square), line joins (miter/bevel/round), miterLimit and dashes', t => {
  const { g, call, send, writeDoubles } = fixture(t)

  // Compare butt (0), round (1), square (2) on horizontal stroke (10,10)->(20,10) width 6 (half=3)
  const strokeCap = cap => {
    call('_UIGraphicsBeginImageContext', [], [30, 20])
    const ctx = call('_UIGraphicsGetCurrentContext')
    call('_CGContextSetRGBStrokeColor', [ctx], [1, 0, 0, 1])
    call('_CGContextSetLineWidth', [ctx], [6])
    call('_CGContextSetLineCap', [ctx, cap])
    call('_CGContextMoveToPoint', [ctx], [10, 10])
    call('_CGContextAddLineToPoint', [ctx], [20, 10])
    call('_CGContextStrokePath', [ctx])
    const out = decode(g.property(call('_UIGraphicsGetImageFromCurrentImageContext')).png)
    call('_UIGraphicsEndImageContext')
    return out
  }
  const butt = strokeCap(0), round = strokeCap(1), square = strokeCap(2)
  // Interior pixel stroked in all three
  assert.deepEqual(pixel(butt, 15, 10), [255, 0, 0, 255])
  assert.deepEqual(pixel(round, 15, 10), [255, 0, 0, 255])
  assert.deepEqual(pixel(square, 15, 10), [255, 0, 0, 255])
  // Extension along axis at x=8, y=10 (dist=1.5 from (10,10)): butt=empty, round=hit, square=hit
  assert.deepEqual(pixel(butt, 8, 10), [0, 0, 0, 0])
  assert.deepEqual(pixel(round, 8, 10), [255, 0, 0, 255])
  assert.deepEqual(pixel(square, 8, 10), [255, 0, 0, 255])
  // Outer corner of square cap at x=7, y=7 (center (7.5,7.5), dist^2=12.5 > 9): butt=empty, round=empty, square=hit
  assert.deepEqual(pixel(butt, 7, 7), [0, 0, 0, 0])
  assert.deepEqual(pixel(round, 7, 7), [0, 0, 0, 0])
  assert.deepEqual(pixel(square, 7, 7), [255, 0, 0, 255])

  // Compare miter (0) vs bevel (2) vs miterLimit fallback on a 90-degree corner (4,12)->(14,12)->(14,22), width 6
  const strokeJoin = (join, miterLimit = 10) => {
    call('_UIGraphicsBeginImageContext', [], [24, 28])
    const ctx = call('_UIGraphicsGetCurrentContext')
    call('_CGContextSetRGBStrokeColor', [ctx], [0, 0, 1, 1])
    call('_CGContextSetLineWidth', [ctx], [6])
    call('_CGContextSetLineJoin', [ctx, join])
    call('_CGContextSetMiterLimit', [ctx], [miterLimit])
    call('_CGContextMoveToPoint', [ctx], [4, 12])
    call('_CGContextAddLineToPoint', [ctx], [14, 12])
    call('_CGContextAddLineToPoint', [ctx], [14, 22])
    call('_CGContextStrokePath', [ctx])
    const out = decode(g.property(call('_UIGraphicsGetImageFromCurrentImageContext')).png)
    call('_UIGraphicsEndImageContext')
    return out
  }
  const miter = strokeJoin(0, 10)
  const miterClamped = strokeJoin(0, 1.2) // 90 deg requires sqrt(2)≈1.414 > 1.2 => bevel fallback
  const bevel = strokeJoin(2, 10)
  // Outer corner tip pixel (16, 9) center (16.5, 9.5) is inside miter quad [14..17]x[9..12], outside bevel triangle
  assert.deepEqual(pixel(miter, 16, 9), [0, 0, 255, 255])
  assert.deepEqual(pixel(bevel, 16, 9), [0, 0, 0, 0])
  assert.deepEqual(pixel(miterClamped, 16, 9), [0, 0, 0, 0])

  // Dashed stroke via _CGContextSetLineDash (dash [4, 4], phase 0) and phase 2
  const lengthsPtr = writeDoubles([4, 4])
  call('_UIGraphicsBeginImageContext', [], [20, 6])
  const ctx = call('_UIGraphicsGetCurrentContext')
  call('_CGContextSetRGBStrokeColor', [ctx], [0, 1, 0, 1])
  call('_CGContextSetLineWidth', [ctx], [2])
  call('_CGContextSetLineCap', [ctx, 0])
  call('_CGContextSetLineDash', [ctx, lengthsPtr, 2], [0])
  call('_CGContextMoveToPoint', [ctx], [0, 3])
  call('_CGContextAddLineToPoint', [ctx], [16, 3])
  call('_CGContextStrokePath', [ctx])
  const dashed = decode(g.property(call('_UIGraphicsGetImageFromCurrentImageContext')).png)
  call('_UIGraphicsEndImageContext')
  // Dash 0..4 ON, 4..8 OFF, 8..12 ON, 12..16 OFF
  assert.deepEqual(pixel(dashed, 1, 3), [0, 255, 0, 255])
  assert.deepEqual(pixel(dashed, 5, 3), [0, 0, 0, 0])
  assert.deepEqual(pixel(dashed, 9, 3), [0, 255, 0, 255])
  assert.deepEqual(pixel(dashed, 13, 3), [0, 0, 0, 0])

  // UIBezierPath.setLineDash:count:phase: with phase=2 shifts first dash to 0..2, gap 2..6, dash 6..10
  call('_UIGraphicsBeginImageContext', [], [20, 6])
  const ctx2 = call('_UIGraphicsGetCurrentContext')
  call('_CGContextSetRGBStrokeColor', [ctx2], [1, 1, 0, 1])
  const bez = send(g.object('UIBezierPath'), 'bezierPath')
  send(bez, 'setLineWidth:', [], [2])
  send(bez, 'setLineCapStyle:', [0])
  send(bez, 'setLineDash:count:phase:', [lengthsPtr, 2], [2])
  send(bez, 'moveToPoint:', [], [0, 3])
  send(bez, 'addLineToPoint:', [], [16, 3])
  send(bez, 'stroke')
  const phased = decode(g.property(call('_UIGraphicsGetImageFromCurrentImageContext')).png)
  call('_UIGraphicsEndImageContext')
  assert.deepEqual(pixel(phased, 1, 3), [255, 255, 0, 255])
  assert.deepEqual(pixel(phased, 3, 3), [0, 0, 0, 0])
  assert.deepEqual(pixel(phased, 7, 3), [255, 255, 0, 255])
})

test('CoreGraphics PDF emits dash operator, miter limit, and real Type 2 & Type 3 /Shading dictionaries', t => {
  const { g, call, writeDoubles } = fixture(t)

  // Verify _CGContextDrawLinearGradient works directly via graphicsDispatch as well
  call('_UIGraphicsBeginImageContext', [], [4, 1])
  const ctx = call('_UIGraphicsGetCurrentContext')
  const comps = writeDoubles([1, 0, 0, 1, 0, 0, 1, 1])
  const locs = writeDoubles([0, 1])
  const grad = call('_CGGradientCreateWithColorComponents', [0, comps, locs, 2])
  g.reg(0, ctx); g.reg(1, grad); g.reg(2, 0)
  g.double(0, 0); g.double(1, 0); g.double(2, 4); g.double(3, 0)
  assert.equal(graphicsDispatch(g, '_CGContextDrawLinearGradient'), true)
  const linPng = decode(g.property(call('_UIGraphicsGetImageFromCurrentImageContext')).png)
  call('_UIGraphicsEndImageContext')
  assert.ok(pixel(linPng, 0, 0)[0] > pixel(linPng, 3, 0)[0])
  assert.ok(pixel(linPng, 3, 0)[2] > pixel(linPng, 0, 0)[2])

  // Render PDF with dashed path + Type 2 axial gradient + Type 3 radial 3-stop gradient
  const ops = [
    {
      extended: true,
      segments: [['M', 2, 4], ['L', 40, 4]],
      stroke: 2,
      strokeColor: [255, 0, 0, 1],
      lineCap: 2,
      lineJoin: 1,
      miterLimit: 4,
      lineDash: [6, 3],
      lineDashPhase: 1.5,
    },
    {
      gradient: [{ offset: 0, color: [255, 0, 0, 1] }, { offset: 1, color: [0, 0, 255, 1] }],
      line: [0, 0, 50, 0],
    },
    {
      extended: true,
      gradient: [
        { offset: 0, color: [255, 0, 0, 1] },
        { offset: 0.5, color: [0, 255, 0, 1] },
        { offset: 1, color: [0, 0, 255, 1] },
      ],
      radial: [25, 25, 2, 25, 25, 20],
    },
  ]
  const bytes = renderPDF({ x: 0, y: 0, width: 50, height: 50 }, [ops])
  const { pdf, streams } = verifyPDF(bytes, 1)

  // Dash operator, cap, join, miterLimit in stream
  assert.ok(streams[0].includes('2 J\n'))
  assert.ok(streams[0].includes('1 j\n'))
  assert.ok(streams[0].includes('4 M\n'))
  assert.ok(streams[0].includes('[6 3] 1.5 d\n'))

  // Shading resources in page dictionary and sh operators in stream
  assert.ok(pdf.includes('/Shading <<'))
  assert.ok(pdf.includes('/Sh1 << /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 50 0]'))
  assert.ok(pdf.includes('/FunctionType 2 /Domain [0 1] /C0 [1.0000 0.0000 0.0000] /C1 [0.0000 0.0000 1.0000] /N 1'))
  assert.ok(pdf.includes('/Sh2 << /ShadingType 3 /ColorSpace /DeviceRGB /Coords [25 25 2 25 25 20]'))
  assert.ok(pdf.includes('/FunctionType 3 /Domain [0 1] /Functions ['))
  assert.ok(pdf.includes('/Bounds [0.5]'))
  assert.ok(pdf.includes('/Encode [0 1 0 1]'))
  assert.ok(pdf.includes('/Extend [true true]'))
  assert.ok(streams[0].includes('/Sh1 sh\n'))
  assert.ok(streams[0].includes('/Sh2 sh\n'))
})
