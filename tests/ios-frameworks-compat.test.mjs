import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { decode, encode } from 'fast-png'
import jpeg from 'jpeg-js'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { encodedResource } from '../runtime/ios/resources.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))
const enc = s => new TextEncoder().encode(s)

function fixture(t, options = {}) {
  const guest = new Views(uc, arm64Fixture(words => words(0x200, 0xd65f03c0)), { oil, ...options })
  t.after(() => guest.close())
  const origCall = guest.call.bind(guest)
  const blocks = new Map()
  guest.call = (address, regs) => {
    const block = blocks.get(address)
    if (!block) return origCall(address, regs)
    block(regs[1])
    return [0n]
  }
  function actions(fn) {
    const p = guest.alloc(24)
    guest.put(p + 16, p)
    blocks.set(p, fn)
    return p
  }
  function send(obj, selector, args = [], scalars = []) {
    scalars.forEach((v, i) => guest.double(i, v))
    return Number(guest.call(guest.symbol('_objc_msgSend'), [obj, guest.cstring(selector), ...args])[0])
  }
  function sendRaw(obj, selector, args = [], scalars = []) {
    scalars.forEach((v, i) => guest.double(i, v))
    return guest.call(guest.symbol('_objc_msgSend'), [obj, guest.cstring(selector), ...args])[0]
  }
  function sendFloats(obj, selector, count = 1, args = [], scalars = []) {
    guest.reg(0, obj)
    guest.reg(1, guest.cstring(selector))
    args.forEach((v, i) => guest.reg(i + 2, v))
    scalars.forEach((v, i) => guest.double(i, v))
    guest.reg(30, guest.returnAddress)
    guest.run(guest.symbol('_objc_msgSend'))
    return Array.from({ length: count }, (_, i) => guest.double(i))
  }
  function callSym(sym, args = [], scalars = []) {
    scalars.forEach((v, i) => guest.double(i, v))
    return guest.call(guest.symbol(sym), args)
  }
  const str = s => guest.object('NSString', s)
  const val = ref => guest.objects.get(ref)?.value
  const pixelAt = (png, x, y) => {
    const off = (y * png.width + x) * 4
    return [...png.data.subarray(off, off + 4)]
  }
  return { guest, actions, send, sendRaw, sendFloats, callSym, str, val, pixelAt }
}

// ============================================================================
// 1. CoreGraphics: CGContext state, CTM, clipping, paths, fill rules, alpha,
//    shadows, gradients, UIGraphicsImageRenderer & legacy image contexts
// ============================================================================

test('CGContext save/restore GState, affine transforms (Translate/Scale/Rotate/Concat), and clipping', t => {
  const { guest, actions, send, callSym, val, pixelAt } = fixture(t)
  const renderer = send(guest.object('UIGraphicsImageRenderer'), 'initWithSize:', [], [16, 16])
  const red = send(send(guest.object('UIColor'), 'redColor'), 'CGColor')
  const blue = send(send(guest.object('UIColor'), 'blueColor'), 'CGColor')
  const green = send(send(guest.object('UIColor'), 'greenColor'), 'CGColor')

  const img = send(renderer, 'imageWithActions:', [actions(ctx => {
    const cg = send(ctx, 'CGContext')
    // Save state, translate by (4, 4), scale by (2, 2), fill [0,0,2,2] -> device [4..8, 4..8]
    callSym('_CGContextSaveGState', [cg])
    callSym('_CGContextTranslateCTM', [cg], [4, 4])
    callSym('_CGContextScaleCTM', [cg], [2, 2])
    callSym('_CGContextSetFillColorWithColor', [cg, red])
    callSym('_CGContextFillRect', [cg], [0, 0, 2, 2])
    callSym('_CGContextRestoreGState', [cg])

    // Verify CTM restored to identity via CGContextGetCTM
    const ctmBuf = guest.alloc(48)
    guest.call(guest.symbol('_CGContextGetCTM'), { 0: cg, 8: ctmBuf })
    const ctm = Array.from(new Float64Array(guest.read(ctmBuf, 48).buffer))
    assert.deepEqual(ctm, [1, 0, 0, 1, 0, 0])

    // Clip to [10, 0, 4, 16], fill entire canvas with blue -> only x in [10..14) becomes blue
    callSym('_CGContextSaveGState', [cg])
    callSym('_CGContextClipToRect', [cg], [10, 0, 4, 16])
    callSym('_CGContextSetFillColorWithColor', [cg, blue])
    callSym('_CGContextFillRect', [cg], [0, 0, 16, 16])
    callSym('_CGContextRestoreGState', [cg])

    // After restore, clip is gone: ConcatCTM translation to (0, 12) + green rect [0,0,4,4]
    const matPtr = guest.alloc(48)
    guest.write(matPtr, new Uint8Array(new Float64Array([1, 0, 0, 1, 0, 12]).buffer))
    callSym('_CGContextConcatCTM', [cg, matPtr])
    callSym('_CGContextSetFillColorWithColor', [cg, green])
    callSym('_CGContextFillRect', [cg], [0, 0, 4, 4])
  })])

  const png = decode(val(img).png)
  assert.deepEqual([png.width, png.height], [16, 16])
  // Inside translated+scaled red rect [4..8, 4..8]
  assert.deepEqual(pixelAt(png, 5, 5), [255, 0, 0, 255])
  assert.deepEqual(pixelAt(png, 3, 5), [0, 0, 0, 0])
  // Inside clipped blue strip [10..14, 0..16]
  assert.deepEqual(pixelAt(png, 11, 2), [0, 0, 255, 255])
  assert.deepEqual(pixelAt(png, 9, 2), [0, 0, 0, 0])
  assert.deepEqual(pixelAt(png, 14, 2), [0, 0, 0, 0])
  // Green rect after restore + ConcatCTM at [0..4, 12..16]
  assert.deepEqual(pixelAt(png, 1, 13), [0, 255, 0, 255])
})

test('CGContext rotates CTM, fills with nonzero vs evenodd rules, rounds bezier paths, and applies alpha & shadows', t => {
  const { guest, actions, send, callSym, val, pixelAt } = fixture(t)
  const renderer = send(guest.object('UIGraphicsImageRenderer'), 'initWithSize:', [], [40, 40])
  const white = send(send(guest.object('UIColor'), 'whiteColor'), 'CGColor')
  const red = send(send(guest.object('UIColor'), 'redColor'), 'CGColor')

  // Test even-odd donut hole: outer [4,4,20,20], inner [10,10,8,8]
  const eoImg = send(renderer, 'imageWithActions:', [actions(ctx => {
    const cg = send(ctx, 'CGContext')
    callSym('_CGContextSetFillColorWithColor', [cg, red])
    callSym('_CGContextAddRect', [cg], [4, 4, 20, 20])
    callSym('_CGContextAddRect', [cg], [10, 10, 8, 8])
    callSym('_CGContextEOFillPath', [cg])
  })])
  const eoPng = decode(val(eoImg).png)
  assert.deepEqual(pixelAt(eoPng, 6, 6), [255, 0, 0, 255])  // ring is filled
  assert.deepEqual(pixelAt(eoPng, 14, 14), [0, 0, 0, 0])    // center hole is transparent!

  // Test rounded rect via UIBezierPath + alpha + shadow + radial gradient
  const fxImg = send(renderer, 'imageWithActions:', [actions(ctx => {
    const cg = send(ctx, 'CGContext')
    // Shadow behind a rounded rect
    callSym('_CGContextSaveGState', [cg])
    callSym('_CGContextSetShadowWithColor', [cg, white], [6, 6, 0])
    callSym('_CGContextSetAlpha', [cg], [0.5])
    const rounded = send(guest.object('UIBezierPath'), 'bezierPathWithRoundedRect:cornerRadius:', [], [4, 4, 20, 20, 8])
    send(send(guest.object('UIColor'), 'redColor'), 'setFill')
    send(rounded, 'fill')
    callSym('_CGContextRestoreGState', [cg])
  })])
  const fxPng = decode(val(fxImg).png)
  // Top-left corner of rounded rect (4,4) should be outside corner radius -> transparent
  assert.equal(pixelAt(fxPng, 4, 4)[3], 0)
  // Center of rounded rect (14,14) should be red over white shadow (blended)
  assert.ok(pixelAt(fxPng, 14, 14)[0] > 200)
  // Offset shadow visible at (26, 20) (inside shifted rect [10..30, 10..30], outside [4..24, 4..24])
  assert.deepEqual(pixelAt(fxPng, 26, 20), [255, 255, 255, 255])

  // Test radial gradient + CGPathCreateMutable + RotateCTM
  const gradColors = guest.object('NSArray', ['#ff0000', '#0000ff'])
  const gradient = Number(callSym('_CGGradientCreateWithColors', [0, gradColors, 0])[0])
  const radImg = send(renderer, 'imageWithActions:', [actions(ctx => {
    const cg = send(ctx, 'CGContext')
    callSym('_CGContextDrawRadialGradient', [cg, gradient, 0], [20, 20, 0, 20, 20, 20])
  })])
  const radPng = decode(val(radImg).png)
  const center = pixelAt(radPng, 20, 20)
  const edge = pixelAt(radPng, 0, 20)
  assert.ok(center[0] > 230 && center[2] < 30, 'radial center is red')
  assert.ok(edge[2] > 230 && edge[0] < 30, 'radial edge is blue')

  // Test CGPath + RotateCTM (90 deg rotation around origin + translate)
  const rotImg = send(renderer, 'imageWithActions:', [actions(ctx => {
    const cg = send(ctx, 'CGContext')
    callSym('_CGContextTranslateCTM', [cg], [20, 10])
    callSym('_CGContextRotateCTM', [cg], [Math.PI / 2])
    const path = Number(callSym('_CGPathCreateMutable', [])[0])
    callSym('_CGPathAddRect', [path], [0, 0, 10, 4])
    callSym('_CGContextAddPath', [cg, path])
    callSym('_CGContextSetFillColorWithColor', [cg, white])
    callSym('_CGContextFillPath', [cg])
  })])
  const rotPng = decode(val(rotImg).png)
  // Original [0..10, 0..4] rotated +90 deg -> [-4..0, 0..10], translated +(20, 10) -> [16..20, 10..20]
  assert.deepEqual(pixelAt(rotPng, 18, 15), [255, 255, 255, 255])
  assert.deepEqual(pixelAt(rotPng, 25, 12), [0, 0, 0, 0])
})

test('UIGraphicsImageRenderer scale, bounds, pngData, jpegData and legacy UIGraphicsBeginImageContextWithOptions', t => {
  const { guest, actions, send, sendFloats, callSym, val } = fixture(t)
  const fmt = send(guest.object('UIGraphicsImageRendererFormat'), 'defaultFormat')
  send(fmt, 'setScale:', [], [2])
  send(fmt, 'setOpaque:', [1])
  assert.equal(send(fmt, 'opaque'), 1)

  const renderer = send(guest.object('UIGraphicsImageRenderer'), 'initWithBounds:format:', [fmt], [0, 0, 12, 8])
  const img = send(renderer, 'imageWithActions:', [actions(ctx => {
    send(send(guest.object('UIColor'), 'redColor'), 'setFill')
    send(ctx, 'fillRect:', [], [0, 0, 12, 8])
  })])

  // Check UIImage.size (points) and UIImage.scale (2x)
  assert.deepEqual(sendFloats(img, 'size', 2), [12, 8])
  assert.equal(sendFloats(img, 'scale', 1)[0], 2)

  // Check PNGDataWithActions: & JPEGDataWithCompressionQuality:actions:
  const pngData = send(renderer, 'PNGDataWithActions:', [actions(ctx => {
    send(send(guest.object('UIColor'), 'blueColor'), 'setFill')
    send(ctx, 'fillRect:', [], [0, 0, 12, 8])
  })])
  const decodedPng = decode(val(pngData))
  assert.deepEqual([decodedPng.width, decodedPng.height], [24, 16])

  const jpgData = send(renderer, 'JPEGDataWithCompressionQuality:actions:', [actions(ctx => {
    send(send(guest.object('UIColor'), 'redColor'), 'setFill')
    send(ctx, 'fillRect:', [], [0, 0, 12, 8])
  })], [0.9])
  const jpgBytes = val(jpgData)
  assert.equal(jpgBytes[0], 0xff)
  assert.equal(jpgBytes[1], 0xd8)
  const decodedJpg = jpeg.decode(jpgBytes)
  assert.deepEqual([decodedJpg.width, decodedJpg.height], [24, 16])

  // Legacy UIGraphicsBeginImageContextWithOptions stack
  callSym('_UIGraphicsBeginImageContextWithOptions', [0], [10, 6, 3])
  const curCtx = Number(callSym('_UIGraphicsGetCurrentContext', [])[0])
  assert.ok(curCtx > 0)
  const green = send(send(guest.object('UIColor'), 'greenColor'), 'CGColor')
  callSym('_CGContextSetFillColorWithColor', [curCtx, green])
  callSym('_CGContextFillRect', [curCtx], [0, 0, 10, 6])
  const legacyImg = Number(callSym('_UIGraphicsGetImageFromCurrentImageContext', [])[0])
  callSym('_UIGraphicsEndImageContext', [])
  assert.equal(Number(callSym('_UIGraphicsGetCurrentContext', [])[0]), 0)
  assert.equal(sendFloats(legacyImg, 'scale', 1)[0], 3)
  const legacyPng = decode(val(legacyImg).png)
  assert.deepEqual([legacyPng.width, legacyPng.height], [30, 18])
})

// ============================================================================
// 2. UIImage & Codecs: renderingMode, tintColor, resizableImageWithCapInsets,
//    CGImage properties, CGImageCreateWithImageInRect, PNG/JPEG representation
// ============================================================================

test('UIImage renderingMode, tintColor, capInsets, CGImage inspection, cropping and PNG/JPEG encoding', t => {
  const { guest, send, sendFloats, callSym, val } = fixture(t)
  // Build a 4x4 RGBA image: top-left 2x2 opaque red, bottom-right 2x2 opaque blue, rest transparent
  const rgba = new Uint8Array(4 * 4 * 4)
  for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) rgba.set([255, 0, 0, 255], (y * 4 + x) * 4)
  for (let y = 2; y < 4; y++) for (let x = 2; x < 4; x++) rgba.set([0, 0, 255, 255], (y * 4 + x) * 4)
  const pngBytes = encode({ width: 4, height: 4, data: rgba, channels: 4, depth: 8 })

  const img = send(guest.object('UIImage'), 'initWithData:scale:', [guest.object('NSData', pngBytes)], [2])
  assert.deepEqual(sendFloats(img, 'size', 2), [2, 2])
  assert.equal(sendFloats(img, 'scale', 1)[0], 2)

  // renderingMode (does not mutate original)
  const template = send(img, 'imageWithRenderingMode:', [2])
  assert.equal(send(img, 'renderingMode'), 0)
  assert.equal(send(template, 'renderingMode'), 2)

  // imageWithTintColor:renderingMode:
  const greenColor = send(guest.object('UIColor'), 'greenColor')
  const tinted = send(img, 'imageWithTintColor:renderingMode:', [greenColor, 1])
  assert.equal(send(tinted, 'renderingMode'), 1)
  const tintedPng = decode(val(tinted).png)
  // Pixel (0,0) was opaque red -> now opaque green; pixel (3,0) was transparent -> stays transparent
  assert.deepEqual([...tintedPng.data.subarray(0, 4)], [0, 255, 0, 255])
  assert.deepEqual([...tintedPng.data.subarray(3 * 4, 4 * 4)], [0, 0, 0, 0])
  // Original untouched
  assert.deepEqual([...decode(val(img).png).data.subarray(0, 4)], [255, 0, 0, 255])

  // resizableImageWithCapInsets:resizingMode:
  const resizable = send(img, 'resizableImageWithCapInsets:resizingMode:', [1], [2, 3, 4, 5])
  assert.equal(send(resizable, 'resizingMode'), 1)
  assert.deepEqual(sendFloats(resizable, 'capInsets', 4), [2, 3, 4, 5])

  // CGImage getters & CGImageCreateWithImageInRect
  const cg = send(img, 'CGImage')
  assert.equal(Number(callSym('_CGImageGetWidth', [cg])[0]), 4)
  assert.equal(Number(callSym('_CGImageGetHeight', [cg])[0]), 4)
  assert.equal(Number(callSym('_CGImageGetBitsPerComponent', [cg])[0]), 8)
  assert.equal(Number(callSym('_CGImageGetBitsPerPixel', [cg])[0]), 32)
  assert.equal(Number(callSym('_CGImageGetBytesPerRow', [cg])[0]), 16)
  assert.equal(Number(callSym('_CGImageGetAlphaInfo', [cg])[0]), 1)

  // Crop bottom-right 2x2 blue quadrant [2, 2, 2, 2]
  const cropped = Number(callSym('_CGImageCreateWithImageInRect', [cg], [2, 2, 2, 2])[0])
  assert.ok(cropped > 0)
  assert.equal(Number(callSym('_CGImageGetWidth', [cropped])[0]), 2)
  assert.equal(Number(callSym('_CGImageGetHeight', [cropped])[0]), 2)
  const croppedData = decode(val(cropped).png).data
  assert.deepEqual([...croppedData.subarray(0, 4)], [0, 0, 255, 255])

  // Out-of-bounds crop returns nil (0)
  assert.equal(Number(callSym('_CGImageCreateWithImageInRect', [cg], [10, 10, 2, 2])[0]), 0)

  // UIImagePNGRepresentation & UIImageJPEGRepresentation
  const repPng = Number(callSym('_UIImagePNGRepresentation', [img])[0])
  assert.deepEqual([...val(repPng).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47])
  const repJpg = Number(callSym('_UIImageJPEGRepresentation', [img], [0.85])[0])
  assert.deepEqual([...val(repJpg).subarray(0, 2)], [0xff, 0xd8])

  // CGImageSourceCreateWithData / Count / Properties / CreateImageAtIndex
  const src = Number(callSym('_CGImageSourceCreateWithData', [guest.object('NSData', pngBytes), 0])[0])
  assert.equal(Number(callSym('_CGImageSourceGetCount', [src])[0]), 1)
  const props = Number(callSym('_CGImageSourceCopyPropertiesAtIndex', [src, 0, 0])[0])
  assert.equal(val(props).PixelWidth, 4)
  assert.equal(val(props).PixelHeight, 4)
  const srcImg = Number(callSym('_CGImageSourceCreateImageAtIndex', [src, 0, 0])[0])
  assert.equal(Number(callSym('_CGImageGetWidth', [srcImg])[0]), 4)
})

// ============================================================================
// 3. NSAttributedString, NSMutableAttributedString & NSParagraphStyle
// ============================================================================

test('NSAttributedString & NSMutableAttributedString preserve runs, effectiveRange, slicing, and mutableCopy', t => {
  const { guest, send, sendFloats, str, val } = fixture(t)
  const rangeBuf = guest.alloc(16)
  const readRange = () => [Number(guest.word(rangeBuf)), Number(guest.word(rangeBuf + 8))]

  const font14 = guest.object('UIFont', { family: 'system', size: 14 })
  const red = send(guest.object('UIColor'), 'redColor')
  const yellow = send(guest.object('UIColor'), 'yellowColor')
  const link = guest.object('NSURL', 'https://example.com')
  const pStyle = send(guest.object('NSMutableParagraphStyle'), 'init')
  send(pStyle, 'setAlignment:', [1])
  send(pStyle, 'setLineSpacing:', [], [4.5])
  assert.equal(send(pStyle, 'alignment'), 1)
  assert.equal(sendFloats(pStyle, 'lineSpacing', 1)[0], 4.5)

  const baseAttrs = guest.object('NSDictionary', {
    NSFontAttributeName: font14,
    NSParagraphStyleAttributeName: pStyle,
  })
  const imm = send(guest.object('NSAttributedString'), 'initWithString:attributes:', [str('Hello World'), baseAttrs])
  assert.equal(send(imm, 'length'), 11)
  assert.equal(val(send(imm, 'string')), 'Hello World')

  // mutableCopy creates independent mutable copy
  const mut = send(imm, 'mutableCopy')
  send(mut, 'addAttribute:value:range:', [str('NSForegroundColorAttributeName'), red, 0, 5])
  send(mut, 'addAttributes:range:', [guest.object('NSDictionary', {
    NSBackgroundColorAttributeName: yellow,
    NSUnderlineStyleAttributeName: guest.object('NSNumber', 1),
    NSStrikethroughStyleAttributeName: guest.object('NSNumber', 1),
    NSLinkAttributeName: link,
  }), 6, 5])

  // Original immutable string is unchanged (no foreground color at index 0)
  assert.equal(send(imm, 'attribute:atIndex:effectiveRange:', [str('NSForegroundColorAttributeName'), 0, rangeBuf]), 0)
  assert.deepEqual(readRange(), [0, 11])

  // attributesAtIndex:effectiveRange: splits at run boundary [0, 5)
  const d0 = send(mut, 'attributesAtIndex:effectiveRange:', [0, rangeBuf])
  assert.deepEqual(readRange(), [0, 5])
  assert.equal(val(send(d0, 'objectForKey:', [str('NSForegroundColorAttributeName')])), '#ff0000')

  // Single-attribute effectiveRange coalesces across runs for NSFontAttributeName ([0, 11))!
  const queriedFont = send(mut, 'attribute:atIndex:effectiveRange:', [str('NSFontAttributeName'), 2, rangeBuf])
  assert.deepEqual(readRange(), [0, 11])
  assert.deepEqual(val(queriedFont), { family: 'system', size: 14 })

  // Verify link, underline, strikethrough, background color, and paragraph style at index 7
  const d7 = send(mut, 'attributesAtIndex:effectiveRange:', [7, rangeBuf])
  assert.deepEqual(readRange(), [6, 5])
  assert.equal(val(send(d7, 'objectForKey:', [str('NSLinkAttributeName')])), 'https://example.com')
  assert.equal(val(send(d7, 'objectForKey:', [str('NSUnderlineStyleAttributeName')])), 1)
  assert.equal(val(send(d7, 'objectForKey:', [str('NSStrikethroughStyleAttributeName')])), 1)
  assert.equal(val(send(d7, 'objectForKey:', [str('NSBackgroundColorAttributeName')])), '#ffff00')
  assert.equal(val(send(d7, 'objectForKey:', [str('NSParagraphStyleAttributeName')])).lineSpacing, 4.5)

  // removeAttribute:range:
  send(mut, 'removeAttribute:range:', [str('NSUnderlineStyleAttributeName'), 6, 5])
  assert.equal(send(mut, 'attribute:atIndex:effectiveRange:', [str('NSUnderlineStyleAttributeName'), 7, 0]), 0)

  // appendAttributedString:
  const tail = send(guest.object('NSAttributedString'), 'initWithString:attributes:', [
    str('!'),
    guest.object('NSDictionary', { NSForegroundColorAttributeName: red }),
  ])
  send(mut, 'appendAttributedString:', [tail])
  assert.equal(val(send(mut, 'string')), 'Hello World!')
  assert.equal(send(mut, 'length'), 12)
  assert.equal(val(send(mut, 'attribute:atIndex:effectiveRange:', [str('NSForegroundColorAttributeName'), 11, rangeBuf])), '#ff0000')
  assert.deepEqual(readRange(), [11, 1])

  // attributedSubstringFromRange: slices text & shifts run offsets cleanly
  const sub = send(mut, 'attributedSubstringFromRange:', [6, 6])
  assert.equal(val(send(sub, 'string')), 'World!')
  assert.equal(val(send(sub, 'attribute:atIndex:effectiveRange:', [str('NSLinkAttributeName'), 0, rangeBuf])), 'https://example.com')
  assert.deepEqual(readRange(), [0, 5])
  assert.equal(val(send(sub, 'attribute:atIndex:effectiveRange:', [str('NSForegroundColorAttributeName'), 5, rangeBuf])), '#ff0000')
  assert.deepEqual(readRange(), [5, 1])
})

// ============================================================================
// 4. Calendar, DateFormatter, ISO8601DateFormatter, RelativeDateTimeFormatter,
//    NumberFormatter & ByteCountFormatter
// ============================================================================

test('DateFormatter, ISO8601DateFormatter and RelativeDateTimeFormatter format and parse dates accurately', t => {
  const { guest, send, str, val } = fixture(t, { locale: 'en-US', timeZone: 'UTC' })
  // 2025-03-15T14:30:45.250Z -> reference seconds since 2001-01-01T00:00:00Z
  const targetMs = Date.UTC(2025, 2, 15, 14, 30, 45, 250)
  const targetRef = targetMs / 1000 - 978307200
  const date = guest.object('NSDate', targetRef)

  // DateFormatter with custom pattern + timezone + locale
  const df = send(guest.object('NSDateFormatter'), 'init')
  const tokyo = send(guest.object('NSTimeZone'), 'timeZoneWithName:', [str('Asia/Tokyo')])
  send(df, 'setTimeZone:', [tokyo])
  send(df, 'setLocale:', [send(guest.object('NSLocale'), 'localeWithLocaleIdentifier:', [str('en_US')])])
  send(df, 'setDateFormat:', [str("yyyy-MM-dd'T'HH:mm:ss")])
  const formatted = val(send(df, 'stringFromDate:', [date]))
  assert.equal(formatted, '2025-03-15T23:30:45')

  // Round-trip dateFromString: in Asia/Tokyo -> exact same UTC timestamp (whole seconds)
  const parsed = send(df, 'dateFromString:', [str('2025-03-15T23:30:45')])
  assert.ok(parsed > 0)
  assert.equal(Math.round(val(parsed)), Math.floor(targetRef))
  assert.equal(send(df, 'dateFromString:', [str('not-a-date')]), 0)

  // DateFormatter with dateStyle & timeStyle
  const styled = send(guest.object('NSDateFormatter'), 'init')
  send(styled, 'setTimeZone:', [send(guest.object('NSTimeZone'), 'timeZoneWithName:', [str('UTC')])])
  send(styled, 'setDateStyle:', [2]) // medium
  send(styled, 'setTimeStyle:', [1]) // short
  const styledStr = val(send(styled, 'stringFromDate:', [date]))
  assert.match(styledStr, /Mar 15, 2025/)
  assert.match(styledStr, /2:30/)

  // ISO8601DateFormatter with fractionalSeconds + internetDateTime + custom timeZone
  const iso = send(guest.object('NSISO8601DateFormatter'), 'init')
  const withFrac = 1907 | 2048 // withInternetDateTime | withFractionalSeconds
  send(iso, 'setFormatOptions:', [withFrac])
  assert.equal(val(send(iso, 'stringFromDate:', [date])), '2025-03-15T14:30:45.250Z')
  const isoParsed = send(iso, 'dateFromString:', [str('2025-03-15T14:30:45.250Z')])
  assert.ok(Math.abs(val(isoParsed) - targetRef) < 1e-6)
  // With Tokyo timeZone
  send(iso, 'setTimeZone:', [tokyo])
  assert.equal(val(send(iso, 'stringFromDate:', [date])), '2025-03-15T23:30:45.250+09:00')

  // RelativeDateTimeFormatter: localizedStringForDate:relativeToDate: & localizedStringFromTimeInterval:
  const rel = send(guest.object('NSRelativeDateTimeFormatter'), 'init')
  send(rel, 'setLocale:', [send(guest.object('NSLocale'), 'localeWithLocaleIdentifier:', [str('en_US')])])
  send(rel, 'setDateTimeStyle:', [1]) // named -> "yesterday", "tomorrow"
  const oneDayAgo = guest.object('NSDate', targetRef - 86400)
  assert.equal(val(send(rel, 'localizedStringForDate:relativeToDate:', [oneDayAgo, date])), 'yesterday')
  send(rel, 'setDateTimeStyle:', [0]) // numeric -> "1 day ago"
  assert.equal(val(send(rel, 'localizedStringForDate:relativeToDate:', [oneDayAgo, date])), '1 day ago')
  send(rel, 'setUnitsStyle:', [2]) // short -> "in 2 hr."
  const relInterval = val(send(rel, 'localizedStringFromTimeInterval:', [], [7200]))
  assert.match(relInterval, /in 2 hr/i)
})

test('NSCalendar components, diffs, dateByAddingComponents, startOfDay and day predicates', t => {
  const { guest, send, sendRaw, str, val } = fixture(t, { locale: 'en-US', timeZone: 'UTC' })
  const cal = send(guest.object('NSCalendar'), 'currentCalendar')
  const utc = send(guest.object('NSTimeZone'), 'timeZoneWithName:', [str('UTC')])
  send(cal, 'setTimeZone:', [utc])

  // 2024-01-31T15:45:30Z (2024 is a leap year!)
  const jan31 = guest.object('NSDate', Date.UTC(2024, 0, 31, 15, 45, 30) / 1000 - 978307200)
  const mask = 4 | 8 | 16 | 32 | 64 | 128 | 512 // year|month|day|hour|minute|second|weekday
  const comps = send(cal, 'components:fromDate:', [mask, jan31])
  assert.equal(send(comps, 'year'), 2024)
  assert.equal(send(comps, 'month'), 1)
  assert.equal(send(comps, 'day'), 31)
  assert.equal(send(comps, 'hour'), 15)
  assert.equal(send(comps, 'minute'), 45)
  assert.equal(send(comps, 'second'), 30)
  assert.equal(send(comps, 'weekday'), 4) // Wednesday (Sun=1..Sat=7)

  // dateByAddingComponents:toDate:options: (Jan 31, 2024 + 1 month -> Feb 29, 2024!)
  const delta = send(guest.object('NSDateComponents'), 'init')
  send(delta, 'setMonth:', [1])
  const feb29 = send(cal, 'dateByAddingComponents:toDate:options:', [delta, jan31, 0])
  const febComps = send(cal, 'components:fromDate:', [4 | 8 | 16, feb29])
  assert.equal(send(febComps, 'year'), 2024)
  assert.equal(send(febComps, 'month'), 2)
  assert.equal(send(febComps, 'day'), 29)

  // components:fromDate:toDate:options:
  const mar15 = guest.object('NSDate', Date.UTC(2024, 2, 15, 15, 45, 30) / 1000 - 978307200)
  const diff = send(cal, 'components:fromDate:toDate:options:', [8 | 16, jan31, mar15, 0])
  assert.equal(send(diff, 'month'), 1)
  assert.equal(send(diff, 'day'), 15)

  // startOfDayForDate: & isDate:inSameDayAsDate:
  const sod = send(cal, 'startOfDayForDate:', [jan31])
  const sodComps = send(cal, 'components:fromDate:', [4 | 8 | 16 | 32 | 64 | 128, sod])
  assert.deepEqual(
    [send(sodComps, 'year'), send(sodComps, 'month'), send(sodComps, 'day'), send(sodComps, 'hour'), send(sodComps, 'minute'), send(sodComps, 'second')],
    [2024, 1, 31, 0, 0, 0],
  )
  assert.equal(send(cal, 'isDate:inSameDayAsDate:', [jan31, sod]), 1)
  assert.equal(send(cal, 'isDate:inSameDayAsDate:', [jan31, feb29]), 0)

  // isDateInToday:, isDateInYesterday:, isDateInTomorrow:
  const now = send(guest.object('NSDate'), 'date')
  const yest = send(now, 'dateByAddingTimeInterval:', [], [-86400])
  const tom = send(now, 'dateByAddingTimeInterval:', [], [86400])
  assert.equal(send(cal, 'isDateInToday:', [now]), 1)
  assert.equal(send(cal, 'isDateInToday:', [yest]), 0)
  assert.equal(send(cal, 'isDateInYesterday:', [yest]), 1)
  assert.equal(send(cal, 'isDateInTomorrow:', [tom]), 1)

  // Unset component returns NSDateComponentUndefined (0x7fffffffffffffff)
  assert.equal(sendRaw(delta, 'year'), 0x7fffffffffffffffn)
})

test('NumberFormatter and ByteCountFormatter handle styles, locales, fraction digits, and parsing', t => {
  const { guest, send, str, val } = fixture(t, { locale: 'en-US' })
  const num = n => send(guest.object('NSNumber'), 'numberWithDouble:', [], [n])

  // Decimal with grouping & min/max fraction digits
  const nf = send(guest.object('NSNumberFormatter'), 'init')
  send(nf, 'setNumberStyle:', [1]) // decimal
  send(nf, 'setMinimumFractionDigits:', [2])
  send(nf, 'setMaximumFractionDigits:', [2])
  assert.equal(val(send(nf, 'stringFromNumber:', [num(12345.6)])), '12,345.60')
  send(nf, 'setUsesGroupingSeparator:', [0])
  assert.equal(val(send(nf, 'stringFromNumber:', [num(12345.6)])), '12345.60')

  // Currency (USD & de_DE EUR)
  const cur = send(guest.object('NSNumberFormatter'), 'init')
  send(cur, 'setNumberStyle:', [2]) // currency
  send(cur, 'setCurrencyCode:', [str('USD')])
  assert.equal(val(send(cur, 'stringFromNumber:', [num(1999.5)])), '$1,999.50')
  send(cur, 'setLocale:', [send(guest.object('NSLocale'), 'localeWithLocaleIdentifier:', [str('de_DE')])])
  send(cur, 'setCurrencyCode:', [str('EUR')])
  const eurStr = val(send(cur, 'stringFromNumber:', [num(1234.5)]))
  assert.match(eurStr, /1\.234,50/)
  assert.match(eurStr, /€/)
  // Parse back German currency string
  const parsedEur = send(cur, 'numberFromString:', [str(eurStr)])
  assert.equal(val(parsedEur), 1234.5)

  // Percent & Scientific
  const pct = send(guest.object('NSNumberFormatter'), 'init')
  send(pct, 'setNumberStyle:', [3]) // percent
  assert.equal(val(send(pct, 'stringFromNumber:', [num(0.42)])), '42%')
  assert.equal(val(send(pct, 'numberFromString:', [str('42%')])), 0.42)

  const sci = send(guest.object('NSNumberFormatter'), 'init')
  send(sci, 'setNumberStyle:', [4]) // scientific
  assert.equal(val(send(sci, 'stringFromNumber:', [num(1500)])), '1.5E3')

  // ByteCountFormatter: class & instance methods
  const bcf = send(guest.object('NSByteCountFormatter'), 'init')
  assert.equal(val(send(bcf, 'stringFromByteCount:countStyle:', [1500000, 0])), '1.5 MB')
  assert.equal(val(send(bcf, 'stringFromByteCount:countStyle:', [1048576, 1])), '1 MB')
  send(bcf, 'setCountStyle:', [0])
  send(bcf, 'setIncludesActualByteCount:', [1])
  assert.equal(val(send(bcf, 'stringFromByteCount:', [2000])), '2 KB (2,000 bytes)')
  send(bcf, 'setIncludesActualByteCount:', [0])
  send(bcf, 'setAllowedUnits:', [2]) // KB only
  assert.equal(val(send(bcf, 'stringFromByteCount:', [2000000])), '2,000 KB')
})

// ============================================================================
// 5. Bundle/Resources (@2x/@3x scale, .lproj, .strings), Pasteboard & Activity
// ============================================================================

test('NSBundle resolves @2x/@3x images, .lproj fallback, .strings tables, and Info.plist keys', t => {
  const png1x = encode({ width: 4, height: 4, data: new Uint8Array(4 * 4 * 4).fill(10), channels: 4, depth: 8 })
  const png2x = encode({ width: 8, height: 8, data: new Uint8Array(8 * 8 * 4).fill(20), channels: 4, depth: 8 })
  const png3x = encode({ width: 12, height: 12, data: new Uint8Array(12 * 12 * 4).fill(30), channels: 4, depth: 8 })
  const resources = {
    'Icon.png': encodedResource(png1x),
    'Icon@2x.png': encodedResource(png2x),
    'Icon@3x.png': encodedResource(png3x),
    'Hero@2x.png': encodedResource(png2x),
    'fr.lproj/Localizable.strings': encodedResource(enc('/* French */\n"greeting" = "Bonjour\\nmonde";\n')),
    'Base.lproj/Localizable.strings': encodedResource(enc('// Base\n"greeting" = "Hello world";\n"only_base" = "Fallback";\n')),
    'en.lproj/Errors.strings': encodedResource(enc('"net.offline" = "No connection";\n')),
  }
  const { guest, send, sendFloats, str, val } = fixture(t, {
    locale: 'fr-CA',
    scale: 3,
    resources,
    app: { bundle: 'com.test.compat', title: 'CompatApp', version: '2.4.1', build: '42' },
  })
  const bundle = send(guest.object('NSBundle'), 'mainBundle')

  // @3x resolution at scale 3, fallback to @2x when @3x absent
  assert.equal(val(send(bundle, 'pathForResource:ofType:', [str('Icon'), str('png')])), '/app/Icon@3x.png')
  assert.equal(val(send(bundle, 'URLForResource:withExtension:', [str('Hero'), str('png')])), 'file:///app/Hero%402x.png')

  // At scale 2, prefers @2x
  guest.options.scale = 2
  assert.equal(val(send(bundle, 'pathForResource:ofType:', [str('Icon'), str('png')])), '/app/Icon@2x.png')

  // At scale 1, prefers 1x
  guest.options.scale = 1
  assert.equal(val(send(bundle, 'pathForResource:ofType:', [str('Icon'), str('png')])), '/app/Icon.png')

  // UIImage.imageNamed: resolves scaled bundle image and sets pixelWidth/scale properly
  guest.options.scale = 2
  const namedImg = send(guest.object('UIImage'), 'imageNamed:', [str('Icon')])
  assert.ok(namedImg > 0)
  assert.equal(sendFloats(namedImg, 'scale', 1)[0], 2)
  assert.deepEqual(sendFloats(namedImg, 'size', 2), [4, 4])

  // localizedStringForKey:value:table: with fr-CA -> fr.lproj -> Base.lproj -> en.lproj
  assert.equal(val(send(bundle, 'localizedStringForKey:value:table:', [str('greeting'), str(''), 0])), 'Bonjour\nmonde')
  assert.equal(val(send(bundle, 'localizedStringForKey:value:table:', [str('only_base'), str(''), 0])), 'Fallback')
  assert.equal(val(send(bundle, 'localizedStringForKey:value:table:', [str('net.offline'), str(''), str('Errors')])), 'No connection')
  assert.equal(val(send(bundle, 'localizedStringForKey:value:table:', [str('missing'), str('DefaultVal'), 0])), 'DefaultVal')
  assert.equal(val(send(bundle, 'localizedStringForKey:value:table:', [str('missing'), str(''), 0])), 'missing')

  // Switch locale to de-DE -> falls back to Base.lproj
  guest.options.locale = 'de-DE'
  assert.equal(val(send(bundle, 'localizedStringForKey:value:table:', [str('greeting'), str(''), 0])), 'Hello world')

  // objectForInfoDictionaryKey:
  assert.equal(val(send(bundle, 'objectForInfoDictionaryKey:', [str('CFBundleShortVersionString')])), '2.4.1')
  assert.equal(val(send(bundle, 'objectForInfoDictionaryKey:', [str('CFBundleIdentifier')])), 'com.test.compat')

  // Reject path traversal
  assert.equal(send(bundle, 'pathForResource:ofType:', [str('../Icon'), str('png')]), 0)
})

test('UIPasteboard handles string, strings, URL, URLs, hasStrings, hasURLs, and changeCount', t => {
  const { guest, send, str, val } = fixture(t)
  const pb = send(guest.object('UIPasteboard'), 'generalPasteboard')
  assert.equal(send(pb, 'changeCount'), 0)
  assert.equal(send(pb, 'hasStrings'), 0)
  assert.equal(send(pb, 'hasURLs'), 0)

  // Single string
  send(pb, 'setString:', [str('hello')])
  assert.equal(val(send(pb, 'string')), 'hello')
  assert.equal(send(pb, 'hasStrings'), 1)
  assert.equal(send(pb, 'hasURLs'), 0)
  assert.equal(send(pb, 'changeCount'), 1)

  // Multiple strings
  send(pb, 'setStrings:', [guest.object('NSArray', [str('alpha'), str('beta')])])
  assert.equal(val(send(pb, 'string')), 'alpha')
  const stringsArr = val(send(pb, 'strings')).map(ref => val(ref))
  assert.deepEqual(stringsArr, ['alpha', 'beta'])
  assert.equal(send(pb, 'numberOfItems'), 2)
  assert.equal(send(pb, 'changeCount'), 2)

  // URL
  send(pb, 'setURL:', [guest.object('NSURL', 'https://example.org/item')])
  assert.equal(send(pb, 'hasURLs'), 1)
  assert.equal(send(pb, 'hasStrings'), 0)
  assert.equal(val(send(pb, 'URL')), 'https://example.org/item')
  assert.equal(send(pb, 'string'), 0)
  assert.equal(send(pb, 'changeCount'), 3)

  // Multiple URLs
  send(pb, 'setURLs:', [guest.object('NSArray', [
    guest.object('NSURL', 'https://a.test'),
    guest.object('NSURL', 'https://b.test'),
  ])])
  assert.deepEqual(val(send(pb, 'URLs')).map(ref => val(ref)), ['https://a.test', 'https://b.test'])
  assert.equal(send(pb, 'changeCount'), 4)
})

test('UIActivityViewController and NSUserActivity store items, exclusions, and metadata', t => {
  const { guest, send, str, val } = fixture(t)
  const items = guest.object('NSArray', [str('Share text'), guest.object('NSURL', 'https://example.com')])
  const vc = send(guest.object('UIActivityViewController'), 'initWithActivityItems:applicationActivities:', [items, 0])
  assert.equal(val(send(vc, 'activityItems')).length, 2)
  send(vc, 'setExcludedActivityTypes:', [guest.object('NSArray', [str('com.apple.UIKit.activity.Print')])])
  assert.equal(val(send(vc, 'excludedActivityTypes')).length, 1)
  const popover = send(vc, 'popoverPresentationController')
  assert.equal(guest.objName(popover), 'UIPopoverPresentationController')

  const ua = send(guest.object('NSUserActivity'), 'initWithActivityType:', [str('com.test.viewItem')])
  send(ua, 'setTitle:', [str('Viewing Item')])
  send(ua, 'setWebpageURL:', [guest.object('NSURL', 'https://example.com/item/1')])
  send(ua, 'setEligibleForSearch:', [1])
  assert.equal(val(send(ua, 'activityType')), 'com.test.viewItem')
  assert.equal(val(send(ua, 'title')), 'Viewing Item')
  assert.equal(val(send(ua, 'webpageURL')), 'https://example.com/item/1')
  assert.equal(send(ua, 'isEligibleForSearch'), 1)
})
