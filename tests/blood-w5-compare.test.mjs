import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { decode as decodePNG, encode as encodePNG } from 'fast-png'
import makeCompareTool from '../runtime/wasm/compare-tool.mjs'
import { comparePng } from '../agent/compare.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = resolve(root, 'blood/compare-tool')
const tool = makeCompareTool({})
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const generated = readFileSync(resolve(root, 'runtime/wasm/compare-tool.mjs'), 'utf8')
const compareSource = readFileSync(resolve(root, 'agent/compare.mjs'), 'utf8')

const near = (actual, expected, epsilon = 1e-6, message = '') => {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `${message} expected ${expected}, got ${actual}`,
  )
}

const rectBytes = (...rects) => {
  const bytes = new Uint8Array(rects.length * 16)
  const view = new DataView(bytes.buffer)
  rects.forEach(([x, y, width, height], index) => {
    const at = index * 16
    view.setUint32(at, x, true)
    view.setUint32(at + 4, y, true)
    view.setUint32(at + 8, width, true)
    view.setUint32(at + 12, height, true)
  })
  return bytes
}

const compareJson = (fn, ...args) => JSON.parse(fn(...args))
const diffBytes = (fn, ...args) => {
  const length = Number(fn(...args))
  return tool.bytes.slice(0, length)
}

// Independent JS reference for the exact semantics historically implemented
// by agent/compare.mjs (also shared with runtime-helpers).
function referenceCompare(actual, baseline, diff = false) {
  const width = Math.max(actual.width, baseline.width)
  const height = Math.max(actual.height, baseline.height)
  const totalPixels = width * height
  const diffData = diff ? new Uint8Array(width * height * 4) : null
  let diffPixels = 0
  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4
      const inActual = x < actual.width && y < actual.height
      const inBaseline = x < baseline.width && y < baseline.height
      let changed = !inActual || !inBaseline
      let ar = 0, ag = 0, ab = 0, aa = 0
      if (inActual) {
        const ai = (y * actual.width + x) * 4
        ar = actual.rgba[ai]
        ag = actual.rgba[ai + 1]
        ab = actual.rgba[ai + 2]
        aa = actual.rgba[ai + 3]
      }
      if (inBaseline) {
        const bi = (y * baseline.width + x) * 4
        const br = baseline.rgba[bi]
        const bg = baseline.rgba[bi + 1]
        const bb = baseline.rgba[bi + 2]
        const ba = baseline.rgba[bi + 3]
        if (!changed && (ar !== br || ag !== bg || ab !== bb || aa !== ba)) changed = true
      }
      if (changed) {
        diffPixels++
        if (x < minX) minX = x
        if (y < minY) minY = y
        if (x > maxX) maxX = x
        if (y > maxY) maxY = y
        if (diffData) {
          diffData[index] = 255
          diffData[index + 1] = 48
          diffData[index + 2] = 48
          diffData[index + 3] = 255
        }
      } else if (diffData) {
        const gray = Math.round((ar * 0.299 + ag * 0.587 + ab * 0.114) * 0.35 + 150)
        diffData[index] = gray
        diffData[index + 1] = gray
        diffData[index + 2] = gray
        diffData[index + 3] = 255
      }
    }
  }
  return {
    width: actual.width,
    height: actual.height,
    baselineWidth: baseline.width,
    baselineHeight: baseline.height,
    totalPixels,
    diffPixels,
    diffPercentage: totalPixels === 0 ? 0 : Math.round((diffPixels / totalPixels) * 1000000) / 10000,
    changedBBox: diffPixels > 0 ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null,
    dimensionMismatch: actual.width !== baseline.width || actual.height !== baseline.height,
    match: diffPixels === 0,
    diffData,
  }
}

test('compare-tool is a pure zero-unsafe zero-import Blood Wasm engine', t => {
  for (const file of ['package.blood', 'abi.json', 'src/lib.blood', 'src/lib_tests.blood']) {
    assert.ok(existsSync(resolve(pkg, file)), `missing ${file}`)
  }
  assert.match(manifest, /name:\s*"compare-tool"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  const combined = source + '\n' + nativeTests
  assert.doesNotMatch(combined, /std\.Unsafe|@unsafe|\bextern\b|\bstatic\b|\blet\s+mut\b|\bneeds\s*\{/)
  assert.ok((nativeTests.match(/^test "/gm) ?? []).length >= 10)
  assert.equal(abi.name, 'compare-tool')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws.kind, 'bytes')
  assert.ok(abi.ws.count >= 4 * 1024 * 1024)
  assert.ok(abi.scratchBytes >= 4 * 1024 * 1024)
  assert.deepEqual(abi.imports, [])

  assert.match(generated, /^\/\/ Generated from blood\/compare-tool\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  assert.match(compareSource, /from '\.\.\/runtime\/wasm\/compare-tool\.mjs'/)
  assert.match(compareSource, /compareTool\.compare_rgba_exact/)
  assert.match(compareSource, /compareTool\.diff_rgba_exact/)

  const binary = Buffer.from(generated.match(/bloodModule\('([^']+)'/)[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  assert.ok(binary.length > 0 && binary.length < 128 * 1024, `unexpected Wasm size ${binary.length}`)
  assert.equal(tool.blood, true)
  for (const spec of abi.exports) {
    assert.equal(typeof tool[spec.name], 'function', `missing export ${spec.name}`)
  }
  for (const exported of [
    'channel_delta', 'pixel_diff_exact', 'pixel_diff_tolerance', 'yiq_delta',
    'luminance_delta', 'pixel_diff_perceptual', 'rect_mask_count',
    'rect_mask_hit', 'compare_rgba_exact', 'compare_rgba_tolerance',
    'compare_rgba_perceptual', 'compare_rgba', 'compare_rgba_masked',
    'diff_rgba_exact', 'diff_rgba', 'diff_rgba_masked', 'mismatch_count',
    'mismatch_ratio', 'rmse', 'psnr',
  ]) {
    assert.ok(abi.exports.some(spec => spec.name === exported), `missing abi export ${exported}`)
  }
  t.diagnostic(`compare-tool.wasm ${binary.length} bytes, ${abi.exports.length} exports, ${(nativeTests.match(/^test "/gm) ?? []).length} native tests`)
})

test('pixel helpers cover exact tolerance YIQ luminance and alpha rules', () => {
  assert.equal(tool.channel_delta(5, 9), 4)
  assert.equal(tool.channel_delta(9, 5), 4)
  assert.equal(tool.channel_delta(7, 7), 0)

  assert.equal(tool.pixel_diff_exact(1, 2, 3, 255, 1, 2, 3, 255), false)
  assert.equal(tool.pixel_diff_exact(1, 2, 3, 255, 1, 2, 4, 255), true)
  assert.equal(tool.pixel_diff_exact(1, 2, 3, 255, 1, 2, 3, 254), true)

  assert.equal(tool.pixel_diff_tolerance(100, 100, 100, 255, 105, 96, 100, 250, 5), false)
  assert.equal(tool.pixel_diff_tolerance(100, 100, 100, 255, 106, 100, 100, 255, 5), true)
  assert.equal(tool.pixel_diff_tolerance(100, 100, 100, 255, 100, 100, 100, 248, 5), true)

  near(tool.yiq_delta(0, 0, 0, 0, 0, 0), 0, 1e-9)
  near(tool.yiq_delta(0, 0, 0, 255, 255, 255), 0.7108445681, 1e-6)
  near(tool.luminance_delta(0, 0, 0, 255, 255, 255), 1, 1e-9)
  near(tool.luminance_delta(255, 0, 0, 0, 255, 0), 0.288, 1e-6)
  assert.ok(tool.yiq_delta(255, 0, 0, 0, 255, 0) > 0)

  assert.equal(tool.pixel_diff_perceptual(10, 20, 30, 255, 10, 20, 30, 255, 0.05, 0.05), false)
  assert.equal(tool.pixel_diff_perceptual(10, 20, 30, 255, 10, 20, 30, 200, 1, 1), true)
  assert.equal(tool.pixel_diff_perceptual(0, 0, 0, 255, 1, 1, 1, 255, 0.1, 0.1), false)
  assert.equal(tool.pixel_diff_perceptual(0, 0, 0, 255, 255, 255, 255, 255, 0.1, 0.1), true)
  assert.equal(tool.pixel_diff_perceptual(0, 0, 0, 255, 255, 255, 255, 255, 10, 0.5), true)
})

test('comparePng preserves the exact API and pixel-for-pixel reference behavior', () => {
  let seed = 123456789
  const nextByte = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed >>> 24
  }
  const randomRgba = (width, height, fill = nextByte) => {
    const out = new Uint8Array(width * height * 4)
    for (let i = 0; i < out.length; i++) out[i] = fill()
    return out
  }
  const makePng = (width, height, rgba) => encodePNG({ width, height, channels: 4, depth: 8, data: rgba })

  const cases = []
  const base = randomRgba(6, 5)
  const partial = base.slice()
  partial[(2 * 6 + 3) * 4] ^= 0x7f
  partial[(4 * 6 + 1) * 4 + 3] = 12
  cases.push(['identical', 6, 5, base.slice(), 6, 5, base.slice()])
  cases.push(['partial', 6, 5, partial, 6, 5, base.slice()])
  cases.push(['different dims', 4, 3, randomRgba(4, 3), 7, 2, randomRgba(7, 2)])
  cases.push(['empty actual?', 1, 1, randomRgba(1, 1), 3, 3, randomRgba(3, 3)])
  for (const [name, aw, ah, a, bw, bh, b] of cases) {
    const actual = makePng(aw, ah, a)
    const baseline = makePng(bw, bh, b)
    const actualObj = { width: aw, height: ah, rgba: a }
    const baselineObj = { width: bw, height: bh, rgba: b }
    const expected = referenceCompare(actualObj, baselineObj, true)
    const got = comparePng(actual, baseline, { diff: true })
    const { diffPng, ...metrics } = got
    const { diffData, ...expectedMetrics } = expected
    assert.deepEqual(metrics, expectedMetrics, `${name} metrics`)
    assert.deepEqual(Object.keys(metrics), [
      'width', 'height', 'baselineWidth', 'baselineHeight', 'totalPixels',
      'diffPixels', 'diffPercentage', 'changedBBox', 'dimensionMismatch', 'match',
    ])
    const decodedDiff = decodePNG(diffPng)
    assert.equal(decodedDiff.width, Math.max(aw, bw), `${name} diff width`)
    assert.equal(decodedDiff.height, Math.max(ah, bh), `${name} diff height`)
    assert.deepEqual(Buffer.from(decodedDiff.data), Buffer.from(diffData), `${name} diff pixels`)

    const withoutDiff = comparePng(actual, baseline)
    assert.deepEqual(withoutDiff, expectedMetrics, `${name} no-diff API`)
    assert.equal('diffPng' in withoutDiff, false)
    assert.equal('rmse' in withoutDiff, false)
    assert.equal('psnr' in withoutDiff, false)
  }
})

test('engine exact JSON matches reference metrics across random RGBA buffers', () => {
  let seed = 987654321
  const nextByte = () => {
    seed = (seed * 1103515245 + 12345) >>> 0
    return seed >>> 16
  }
  const randomRgba = (width, height) => {
    const out = new Uint8Array(width * height * 4)
    for (let i = 0; i < out.length; i++) out[i] = nextByte()
    return out
  }
  for (let round = 0; round < 6; round++) {
    const aw = 1 + round
    const ah = 1 + (round % 3)
    const bw = round % 2 === 0 ? aw : aw + 1
    const bh = round % 2 === 0 ? ah : ah
    const a = randomRgba(aw, ah)
    const b = randomRgba(bw, bh)
    if (round === 0) b.set(a)
    const expected = referenceCompare({ width: aw, height: ah, rgba: a }, { width: bw, height: bh, rgba: b }, false)
    const got = compareJson(tool.compare_rgba_exact, a, aw, ah, b, bw, bh)
    assert.equal(got.width, expected.width)
    assert.equal(got.height, expected.height)
    assert.equal(got.baselineWidth, expected.baselineWidth)
    assert.equal(got.baselineHeight, expected.baselineHeight)
    assert.equal(got.totalPixels, expected.totalPixels)
    assert.equal(got.diffPixels, expected.diffPixels)
    assert.equal(got.diffPercentage, expected.diffPercentage)
    assert.deepEqual(got.changedBBox, expected.changedBBox)
    assert.equal(got.dimensionMismatch, expected.dimensionMismatch)
    assert.equal(got.match, expected.match)
    assert.equal(got.ignoredPixels, 0)
    assert.equal(got.evaluatedPixels, expected.totalPixels)
    near(got.mismatchRatio, expected.totalPixels ? expected.diffPixels / expected.totalPixels : 0, 1e-6)
  }
})

test('tolerance and perceptual comparison modes classify near and far pixels', () => {
  const actual = Uint8Array.from([
    10, 20, 30, 255, 10, 20, 30, 255,
    100, 100, 100, 255, 100, 100, 100, 255,
  ])
  const baseline = Uint8Array.from([
    14, 16, 35, 255, 10, 20, 30, 255,
    103, 102, 98, 255, 240, 240, 240, 255,
  ])

  const tolerant = compareJson(tool.compare_rgba_tolerance, actual, 2, 2, baseline, 2, 2, 5)
  assert.equal(tolerant.diffPixels, 1)
  assert.equal(tolerant.match, false)
  assert.deepEqual(tolerant.changedBBox, { x: 1, y: 1, width: 1, height: 1 })

  const strict = compareJson(tool.compare_rgba_tolerance, actual, 2, 2, baseline, 2, 2, 2)
  assert.equal(strict.diffPixels, 3)

  const perceptual = compareJson(tool.compare_rgba_perceptual, actual, 2, 2, baseline, 2, 2, 0.05, 0.05)
  assert.equal(perceptual.diffPixels, 1)
  assert.deepEqual(perceptual.changedBBox, { x: 1, y: 1, width: 1, height: 1 })

  const combined = compareJson(tool.compare_rgba, actual, 2, 1, baseline, 2, 1, 1, 5, 0, 0)
  assert.equal(combined.diffPixels, 0)
  assert.equal(combined.match, true)
})

test('ignore-region rectangles mask pixel counts ratios RMSE PSNR and bbox', () => {
  const actual = Uint8Array.from([
    0, 0, 0, 255, 50, 50, 50, 255,
    0, 0, 0, 255, 0, 0, 0, 255,
  ])
  const baseline = Uint8Array.from([
    0, 0, 0, 255, 0, 0, 0, 255,
    0, 0, 0, 255, 80, 80, 80, 255,
  ])
  const mask = rectBytes([1, 0, 1, 1], [0, 1, 2, 1])
  assert.equal(tool.rect_mask_count(mask), 2)
  assert.equal(tool.rect_mask_hit(1, 0, mask), true)
  assert.equal(tool.rect_mask_hit(0, 1, mask), true)
  assert.equal(tool.rect_mask_hit(1, 1, mask), true)
  assert.equal(tool.rect_mask_hit(0, 0, mask), false)
  assert.equal(tool.rect_mask_count(Uint8Array.from([1, 2, 3])), 0)
  assert.equal(tool.rect_mask_hit(0, 0, Uint8Array.from([1, 2, 3])), false)

  const masked = compareJson(tool.compare_rgba_masked, actual, 2, 2, baseline, 2, 2, 0, 0, 0, 0, mask)
  assert.equal(masked.totalPixels, 4)
  assert.equal(masked.ignoredPixels, 3)
  assert.equal(masked.evaluatedPixels, 1)
  assert.equal(masked.diffPixels, 0)
  assert.equal(masked.match, true)
  assert.equal(masked.changedBBox, null)
  assert.equal(masked.mismatchRatio, 0)
  assert.equal(masked.rmse, 0)
  assert.equal(masked.psnr, 100)

  const unmasked = compareJson(tool.compare_rgba_exact, actual, 2, 2, baseline, 2, 2)
  assert.equal(unmasked.diffPixels, 2)
  assert.deepEqual(unmasked.changedBBox, { x: 1, y: 0, width: 1, height: 2 })

  const oneMask = rectBytes([1, 0, 1, 1])
  const partial = compareJson(tool.compare_rgba_masked, actual, 2, 2, baseline, 2, 2, 0, 0, 0, 0, oneMask)
  assert.equal(partial.ignoredPixels, 1)
  assert.equal(partial.evaluatedPixels, 3)
  assert.equal(partial.diffPixels, 1)
  assert.deepEqual(partial.changedBBox, { x: 1, y: 1, width: 1, height: 1 })
  assert.equal(tool.mismatch_count(actual, 2, 2, baseline, 2, 2, 0, 0, 0, 0, oneMask), 1)
  near(tool.mismatch_ratio(actual, 2, 2, baseline, 2, 2, 0, 0, 0, 0, oneMask), 1 / 3, 1e-9)
})

test('RMSE PSNR mismatch ratio and bounding box match analytic values', () => {
  const actual = Uint8Array.from([
    0, 0, 0, 255, 20, 10, 0, 255,
    0, 0, 0, 255, 0, 0, 0, 255,
  ])
  const baseline = Uint8Array.from([
    0, 0, 0, 255, 10, 10, 0, 255,
    0, 0, 0, 255, 0, 0, 0, 255,
  ])
  const result = compareJson(tool.compare_rgba_exact, actual, 2, 2, baseline, 2, 2)
  assert.equal(result.diffPixels, 1)
  assert.equal(result.mismatchRatio, 0.25)
  assert.equal(result.diffPercentage, 25)
  near(result.rmse, 2.5, 1e-6)
  near(result.psnr, 20 * Math.log10(255 / 2.5), 1e-3)
  assert.deepEqual(result.changedBBox, { x: 1, y: 0, width: 1, height: 1 })
  assert.equal(result.dimensionMismatch, false)
  assert.equal(result.match, false)

  assert.equal(tool.mismatch_count(actual, 2, 2, baseline, 2, 2, 0, 0, 0, 0, new Uint8Array(0)), 1)
  near(tool.mismatch_ratio(actual, 2, 2, baseline, 2, 2, 0, 0, 0, 0, new Uint8Array(0)), 0.25, 1e-9)
  near(tool.rmse(actual, 2, 2, baseline, 2, 2, 0, 0, 0, 0, new Uint8Array(0)), 2.5, 1e-9)
  near(tool.psnr(actual, 2, 2, baseline, 2, 2, 0, 0, 0, 0, new Uint8Array(0)), 20 * Math.log10(255 / 2.5), 1e-6)
  near(tool.psnr(actual, 2, 2, actual, 2, 2, 0, 0, 0, 0, new Uint8Array(0)), 100, 1e-9)
})

test('visual diff RGBA buffers highlight changed pixels red over dimmed original', () => {
  const actual = Uint8Array.from([
    255, 0, 0, 255, 100, 150, 200, 255,
    0, 0, 0, 255, 12, 34, 56, 255,
  ])
  const baseline = Uint8Array.from([
    255, 0, 0, 255, 0, 0, 0, 255,
    0, 0, 0, 255, 12, 34, 56, 255,
  ])
  const diff = diffBytes(tool.diff_rgba_exact, actual, 2, 2, baseline, 2, 2)
  assert.equal(diff.length, 16)
  // Matching pure red dims to round((255*0.299)*0.35+150) = 177.
  assert.deepEqual([...diff.subarray(0, 4)], [177, 177, 177, 255])
  // Changed pixel is red 255,48,48,255.
  assert.deepEqual([...diff.subarray(4, 8)], [255, 48, 48, 255])
  // Matching black dims to round(150)=150.
  assert.deepEqual([...diff.subarray(8, 12)], [150, 150, 150, 255])
  const gray = Math.round((12 * 0.299 + 34 * 0.587 + 56 * 0.114) * 0.35 + 150)
  assert.deepEqual([...diff.subarray(12, 16)], [gray, gray, gray, 255])

  const masked = diffBytes(tool.diff_rgba_masked, actual, 2, 2, baseline, 2, 2,
    0, 0, 0, 0, rectBytes([1, 0, 1, 1]))
  assert.equal(masked.length, 16)
  // Ignored changed pixel (100,150,200) is dimmed, not highlighted.
  const ignoredGray = Math.round((100 * 0.299 + 150 * 0.587 + 200 * 0.114) * 0.35 + 150)
  assert.deepEqual([...masked.subarray(4, 8)], [ignoredGray, ignoredGray, ignoredGray, 255])
  assert.deepEqual([...masked.subarray(0, 4)], [177, 177, 177, 255])

  const combined = diffBytes(tool.diff_rgba, actual, 2, 1, baseline, 2, 1, 1, 200, 0, 0)
  assert.equal(combined.length, 8)
  assert.deepEqual([...combined.subarray(0, 4)], [177, 177, 177, 255])
  assert.deepEqual([...combined.subarray(4, 8)], [199, 199, 199, 255])
})

test('dimension mismatch and zero-sized canvases stay safe', () => {
  const small = Uint8Array.from([0, 0, 0, 255])
  const large = new Uint8Array(2 * 2 * 4)
  for (let i = 3; i < large.length; i += 4) large[i] = 255
  const result = compareJson(tool.compare_rgba_exact, small, 1, 1, large, 2, 2)
  assert.equal(result.width, 1)
  assert.equal(result.height, 1)
  assert.equal(result.baselineWidth, 2)
  assert.equal(result.baselineHeight, 2)
  assert.equal(result.unionWidth, 2)
  assert.equal(result.unionHeight, 2)
  assert.equal(result.totalPixels, 4)
  assert.equal(result.diffPixels, 3)
  assert.equal(result.diffPercentage, 75)
  assert.equal(result.dimensionMismatch, true)
  assert.deepEqual(result.changedBBox, { x: 0, y: 0, width: 2, height: 2 })

  const empty = new Uint8Array(1)
  const zero = compareJson(tool.compare_rgba_exact, empty, 0, 0, empty, 0, 0)
  assert.equal(zero.totalPixels, 0)
  assert.equal(zero.diffPixels, 0)
  assert.equal(zero.match, true)
  assert.equal(zero.changedBBox, null)
  assert.equal(diffBytes(tool.diff_rgba_exact, empty, 0, 0, empty, 0, 0).length, 0)
  assert.deepEqual(
    compareJson(tool.compare_rgba_masked, empty, 0, 0, empty, 0, 0, 0, 0, 0, 0, rectBytes([0, 0, 5, 5])).ignoredPixels,
    0,
  )
})
