import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import makeSymbolsCore from '../runtime/wasm/web-ios-symbols-core.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const core = makeSymbolsCore({})
const abi = JSON.parse(readFileSync(resolve(root, 'blood/web-ios-symbols-core/abi.json'), 'utf8'))
const source = readFileSync(resolve(root, 'blood/web-ios-symbols-core/src/lib.blood'), 'utf8')
const bloodTests = readFileSync(resolve(root, 'blood/web-ios-symbols-core/src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(root, 'blood/web-ios-symbols-core/package.blood'), 'utf8')
const generated = readFileSync(resolve(root, 'runtime/wasm/web-ios-symbols-core.mjs'), 'utf8')

test('web-ios-symbols-core is a pure zero-unsafe, zero-import Blood Wasm package', () => {
  assert.ok(existsSync(resolve(root, 'blood/web-ios-symbols-core/src/lib_tests.blood')))
  assert.equal(abi.name, 'web-ios-symbols-core')
  assert.deepEqual(abi.imports, [])
  assert.ok(!/std\.Unsafe/.test(source), 'core must not use std.Unsafe')
  assert.ok(!/\bextern\b/.test(source), 'core must not declare host externs')
  assert.ok(!/\bneeds\s*\{/.test(source), 'core must have no host service needs')
  assert.ok(!/\blet\s+mut\b/.test(source + '\n' + bloodTests), 'Blood code must use let, not let mut')
  assert.ok(!/ld_flags/.test(manifest), 'pure Wasm package must not declare ld_flags')
  assert.match(bloodTests, /^test "/m)
  assert.match(bloodTests, /^namespace web_ios_symbols_core;/m)
  assert.match(generated, /Generated from blood\/web-ios-symbols-core\//)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /bloodModule\(/)

  const encoded = generated.match(/bloodModule\('([^']+)'/)[1]
  const binary = Buffer.from(encoded, 'base64')
  const wasmModule = new WebAssembly.Module(binary)
  assert.deepEqual(WebAssembly.Module.imports(wasmModule), [])
  assert.ok(binary.length > 0 && binary.length < 512 * 1024)
  assert.equal(core.blood, true)
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing export ${spec.name}`)
  }
})

test('symbol aliases, mirroring, variants, weights and rendering modes resolve', () => {
  assert.equal(core.symbol_alias('sidebar.leading'), 'sidebar.left')
  assert.equal(core.symbol_alias('sidebar.trailing'), 'sidebar.right')
  assert.equal(core.symbol_alias('rectangle.leadinghalf.inset.filled'), 'sidebar.left')
  assert.equal(core.symbol_alias('rectangle.trailinghalf.inset.filled'), 'sidebar.right')
  assert.equal(core.symbol_alias('bell'), 'bell')

  assert.equal(core.mirror_symbol('chevron.left', true), 'chevron.right')
  assert.equal(core.mirror_symbol('chevron.left', false), 'chevron.left')
  assert.equal(core.mirror_symbol('chevron.left.circle.fill', true), 'chevron.right.circle.fill')
  assert.equal(core.mirror_symbol('arrow.down.left', true), 'arrow.down.right')
  assert.equal(core.mirror_symbol('chevron.backward', true), 'chevron.forward')
  assert.equal(core.mirror_symbol('bell', true), 'bell')

  assert.equal(core.symbol_variant_bits('none'), 0)
  assert.equal(core.symbol_variant_bits('fill'), 1)
  assert.equal(core.symbol_variant_bits('circle.fill'), 5)
  assert.equal(core.symbol_variant_bits('slash,fill'), 3)
  assert.equal(core.symbol_variant_name(5), 'circle.fill')
  assert.equal(core.symbol_variant_suffix(5), '.circle.fill')
  assert.equal(core.symbol_variant_suffix(0), '')
  assert.equal(core.apply_symbol_variant('xmark', 5), 'xmark.circle.fill')
  assert.equal(core.apply_symbol_variant('star.fill', 1), 'star.fill')
  assert.equal(core.apply_symbol_variant('network.slash', 2), 'network.slash')
  assert.equal(core.resolve_symbol_name('sidebar.leading', false, 1), 'sidebar.left.fill')
  assert.equal(core.resolve_symbol_name('arrow.down.left', true, 5), 'arrow.down.right.circle.fill')

  assert.equal(core.symbol_valid_name(''), false)
  assert.equal(core.symbol_valid_name('bell'), true)
  assert.equal(core.symbol_filled('star.fill'), true)
  assert.equal(core.symbol_filled('star'), false)
  assert.equal(core.symbol_scale(48), 2)
  assert.deepEqual(JSON.parse(core.symbol_geometry(10, 20, 48)), {
    x: 10, y: 20, size: 48, scale: 2, grid: 24,
  })

  assert.equal(core.symbol_weight_code('ultraLight'), 1)
  assert.equal(core.symbol_weight_code('Medium'), 5)
  assert.equal(core.symbol_weight_code('semi-bold'), 6)
  assert.equal(core.symbol_weight_code('bold'), 7)
  assert.equal(core.symbol_weight_code('700'), 7)
  assert.equal(core.symbol_weight_code('unknown'), 4)
  assert.equal(core.symbol_weight_name(7), 'bold')
  assert.equal(core.symbol_weight_name(99), 'regular')
  assert.equal(core.symbol_weight_value(7), 700)
  assert.equal(core.symbol_weight_stroke(4), 1)
  assert.ok(core.symbol_weight_stroke(7) > core.symbol_weight_stroke(4))
  assert.equal(core.symbol_weight_from_bits(0.62), 9)
  assert.equal(core.symbol_weight_from_bits(0.56), 8)
  assert.equal(core.symbol_weight_from_bits(0.4), 7)
  assert.equal(core.symbol_weight_from_bits(0.3), 6)
  assert.equal(core.symbol_weight_from_bits(0.23), 5)
  assert.equal(core.symbol_weight_from_bits(0), 4)
  assert.equal(core.symbol_weight_from_bits(-0.4), 3)
  assert.equal(core.symbol_weight_from_bits(-0.6), 2)
  assert.equal(core.symbol_weight_from_bits(-0.8), 1)

  assert.equal(core.symbol_rendering_mode_code('monochrome'), 0)
  assert.equal(core.symbol_rendering_mode_code('hierarchical'), 1)
  assert.equal(core.symbol_rendering_mode_code('Palette'), 2)
  assert.equal(core.symbol_rendering_mode_code('multiColor'), 3)
  assert.equal(core.symbol_rendering_mode_code('unknown'), 0)
  assert.equal(core.symbol_rendering_mode_name(1), 'hierarchical')
  assert.equal(core.symbol_rendering_mode_name(2), 'palette')
  assert.equal(core.symbol_rendering_mode_name(3), 'multicolor')
  assert.equal(core.symbol_rendering_mode_name(9), 'monochrome')
  assert.equal(core.symbol_rendering_layers(0), 1)
  assert.equal(core.symbol_rendering_layers(1), 3)
  assert.equal(core.symbol_rendering_alpha(1, 0), 1)
  assert.equal(core.symbol_rendering_alpha(1, 1), 0.6)
  assert.equal(core.symbol_rendering_alpha(1, 2), 0.35)
  assert.equal(core.symbol_rendering_uses_tint(1), true)
  assert.equal(core.symbol_rendering_uses_tint(2), false)

  assert.deepEqual(JSON.parse(core.symbol_info('chevron.left', true, 1, 'bold', 'hierarchical')), {
    input: 'chevron.left',
    base: 'chevron.left',
    name: 'chevron.right.fill',
    mirrored: true,
    variant: 'fill',
    variantBits: 1,
    weight: 'bold',
    weightCode: 7,
    weightValue: 700,
    stroke: 1.38,
    renderingMode: 'hierarchical',
    renderingCode: 1,
    layers: 3,
    usesTint: true,
  })
})

test('content traits, preview validation, aspect-fit/fill and clipping geometry', () => {
  assert.equal(core.content_trait_bits(3n, true, true, false, true, true, false, false, true, false, true, true), 27059)
  assert.equal(core.content_trait_bits(1n, false, false, false, false, true, false, false, false, true, false, false), 4353)
  assert.equal(core.content_preview_url('data:image/png;base64,aA=='), true)
  assert.equal(core.content_preview_url('https://example.invalid/a.png'), false)

  assert.equal(core.content_scale(100, 50, 200, 200, false), 2)
  assert.equal(core.content_scale(100, 50, 200, 200, true), 4)
  assert.equal(core.content_scale(0, 50, 200, 200, false), 0)
  assert.equal(core.content_fit_scale(100, 50, 200, 200), 2)
  assert.equal(core.content_fill_scale(100, 50, 200, 200), 4)
  assert.deepEqual(JSON.parse(core.content_fit_size(100, 50, 200, 200)), {
    mode: 'fit', width: 200, height: 100, scale: 2,
  })
  assert.deepEqual(JSON.parse(core.content_fill_size(100, 50, 200, 200)), {
    mode: 'fill', width: 400, height: 200, scale: 4,
  })
  assert.equal(core.content_draw_width(100, 50, 200, 200, true), 400)
  assert.equal(core.content_draw_height(100, 50, 200, 200, true), 200)
  assert.equal(core.content_draw_x(100, 50, 0, 0, 200, 200, true), -100)
  assert.equal(core.content_draw_y(100, 50, 0, 0, 200, 200, false), 50)
  assert.deepEqual(JSON.parse(core.content_image_rect(100, 50, 0, 0, 200, 200, false)), {
    mode: 'fit', x: 0, y: 50, width: 200, height: 100, scale: 2, cx: 100, cy: 100,
  })
  assert.deepEqual(JSON.parse(core.content_image_rect(100, 50, 0, 0, 200, 200, true)), {
    mode: 'fill', x: -100, y: 0, width: 400, height: 200, scale: 4, cx: 100, cy: 100,
  })

  assert.equal(core.content_clip_radius(200, 100, 500), 50)
  assert.equal(core.content_clip_radius(0, 100, 20), 0)
  assert.deepEqual(JSON.parse(core.content_clip_rect(1, 2, 200, 100, 500)), {
    x: 1, y: 2, width: 200, height: 100, radius: 50, enabled: true,
  })
  assert.deepEqual(JSON.parse(core.content_clip_rect(1, 2, 0, 100, 20)), {
    x: 1, y: 2, width: 0, height: 100, radius: 0, enabled: false,
  })
  assert.deepEqual(JSON.parse(core.content_surface_geometry(100, 50, 0, 0, 200, 200, true, 20)), {
    mode: 'fill', imageX: -100, imageY: 0, imageWidth: 400, imageHeight: 200,
    scale: 4, centerX: 100, centerY: 100, clipX: 0, clipY: 0, clipWidth: 200,
    clipHeight: 200, radius: 20, clip: true,
  })
  assert.deepEqual(JSON.parse(core.content_inner_box(10, 20, 200, 100, 5, 10, 15, 20, 24, 24)), {
    x: 20, y: 25, width: 170, height: 80,
  })
  assert.deepEqual(JSON.parse(core.content_phase_layout(60, 100, 200)), {
    startY: 170, availHeight: 188, centered: true,
  })
  assert.deepEqual(JSON.parse(core.content_viewport_geometry(390, 844, 0, 0, 44, 34, 120)), {
    x: 0, y: 44, width: 390, height: 766, panelWidth: 120, contentWidth: 270, landingWidth: 390,
  })
})

const realm = {
  Path2D: class { constructor(path) { this.path = path } },
  clearTimeout,
  Image: class { complete = true; naturalWidth = 96 },
}
const { outputFiles } = buildSync({
  stdin: {
    contents: `
      export { Paint } from './web/paint'
      export { iosSymbol, resolveSymbolName, mirrorSymbol, symbolAlias, symbolVariantBits,
        symbolVariantName, symbolVariantSuffix, applySymbolVariant, symbolWeightCode,
        symbolWeightName, symbolWeightValue, symbolWeightStroke, symbolWeightFromBits,
        symbolRenderingModeCode, symbolRenderingModeName, symbolRenderingLayers,
        symbolRenderingAlpha, symbolRenderingUsesTint, symbolInfo } from './web/ios-symbols'
      export { contentTraits, preview, contentScale, contentFitScale, contentFillScale,
        contentFitSize, contentFillSize, contentDrawWidth, contentDrawHeight,
        contentDrawX, contentDrawY, contentImageRect, contentClipRadius,
        contentClipRect, contentSurfaceGeometry, contentInnerBox, contentPhaseLayout,
        contentViewportGeometry } from './web/ios-content'
    `,
    resolveDir: process.cwd(),
  },
  bundle: true, format: 'iife', globalName: 'ui', write: false,
})
runInNewContext(outputFiles[0].text, realm)
const ui = realm.ui
const plain = value => JSON.parse(JSON.stringify(value))

test('web wrappers delegate symbol and content resolution/geometry to the Blood core', () => {
  assert.equal(ui.symbolAlias('sidebar.leading'), 'sidebar.left')
  assert.equal(ui.resolveSymbolName('chevron.left', true, 'fill'), 'chevron.right.fill')
  assert.equal(ui.mirrorSymbol('arrow.up.left', true), 'arrow.up.right')
  assert.equal(ui.symbolVariantBits('circle.fill'), 5)
  assert.equal(ui.symbolVariantName(5), 'circle.fill')
  assert.equal(ui.symbolVariantSuffix(5), '.circle.fill')
  assert.equal(ui.applySymbolVariant('xmark', 'circle.fill'), 'xmark.circle.fill')
  assert.equal(ui.symbolWeightCode('semibold'), 6)
  assert.equal(ui.symbolWeightName(6), 'semibold')
  assert.equal(ui.symbolWeightValue(6), 600)
  assert.equal(ui.symbolWeightFromBits(0.4), 7)
  assert.equal(ui.symbolWeightStroke(7), 1.38)
  assert.equal(ui.symbolRenderingModeCode('palette'), 2)
  assert.equal(ui.symbolRenderingModeName(2), 'palette')
  assert.equal(ui.symbolRenderingLayers(1), 3)
  assert.equal(ui.symbolRenderingAlpha(1, 1), 0.6)
  assert.equal(ui.symbolRenderingUsesTint(2), false)
  assert.deepEqual(plain(ui.symbolInfo('chevron.left', {
    rtl: true, variant: 'fill', weight: 'bold', renderingMode: 'hierarchical',
  })), {
    input: 'chevron.left',
    base: 'chevron.left',
    name: 'chevron.right.fill',
    mirrored: true,
    variant: 'fill',
    variantBits: 1,
    weight: 'bold',
    weightCode: 7,
    weightValue: 700,
    stroke: 1.38,
    renderingMode: 'hierarchical',
    renderingCode: 1,
    layers: 3,
    usesTint: true,
  })

  assert.equal(ui.contentTraits({
    kind: 'button', placement: 'bottomBar', text: '•', width: 120,
    font: { family: 'Bold Mono' }, thumbnail: 'x', system: 'xmark',
  }), 32563)
  assert.equal(ui.contentTraits({
    kind: 'text', text: '1.', children: [{ kind: 'image', system: 'xmark' }],
  }), 20737)
  assert.equal(ui.contentTraits({
    kind: 'text', text: '1.', children: [{ kind: 'image', system: 'xmark', hidden: true }],
  }), 4353)

  assert.equal(ui.contentScale(100, 50, 200, 200, false), 2)
  assert.equal(ui.contentFitScale(100, 50, 200, 200), 2)
  assert.equal(ui.contentFillScale(100, 50, 200, 200), 4)
  assert.deepEqual(plain(ui.contentFitSize(100, 50, 200, 200)), {
    mode: 'fit', width: 200, height: 100, scale: 2,
  })
  assert.deepEqual(plain(ui.contentFillSize(100, 50, 200, 200)), {
    mode: 'fill', width: 400, height: 200, scale: 4,
  })
  assert.equal(ui.contentDrawWidth(100, 50, 200, 200, true), 400)
  assert.equal(ui.contentDrawHeight(100, 50, 200, 200, true), 200)
  assert.equal(ui.contentDrawX(100, 50, 0, 0, 200, 200, true), -100)
  assert.equal(ui.contentDrawY(100, 50, 0, 0, 200, 200, false), 50)
  assert.deepEqual(plain(ui.contentImageRect(100, 50, 0, 0, 200, 200, true)), {
    mode: 'fill', x: -100, y: 0, width: 400, height: 200, scale: 4, cx: 100, cy: 100,
  })
  assert.equal(ui.contentClipRadius(200, 100, 500), 50)
  assert.deepEqual(plain(ui.contentClipRect(1, 2, 200, 100, 500)), {
    x: 1, y: 2, width: 200, height: 100, radius: 50, enabled: true,
  })
  assert.equal(ui.contentSurfaceGeometry(100, 50, 0, 0, 200, 200, true, 20).radius, 20)
  assert.deepEqual(plain(ui.contentInnerBox(10, 20, 200, 100, 5, 10, 15, 20, 24, 24)), {
    x: 20, y: 25, width: 170, height: 80,
  })
  assert.deepEqual(plain(ui.contentPhaseLayout(60, 100, 200)), {
    startY: 170, availHeight: 188, centered: true,
  })
  assert.deepEqual(plain(ui.contentViewportGeometry(390, 844, 0, 0, 44, 34, 120)), {
    x: 0, y: 44, width: 390, height: 766, panelWidth: 120, contentWidth: 270, landingWidth: 390,
  })

  const dataUrl = { thumbnail: 'data:image/png;base64,aA==' }
  assert.ok(ui.preview(dataUrl, () => {}))
  assert.equal(ui.preview({ thumbnail: 'https://example.invalid/a.png' }, () => {}), undefined)

  const drawn = []
  const ctx = new Proxy({
    stroke(path) { if (path?.path) drawn.push(path.path) },
    fill(path) { if (path?.path) drawn.push(path.path) },
  }, {
    get: (target, key) => key in target ? target[key] : () => {},
    set: (target, key, value) => { target[key] = value; return true },
  })
  const paint = new ui.Paint({ width: 390, height: 844, getContext: () => ctx },
    { px: 1170, py: 2532, width: 390, height: 844 })
  drawn.length = 0
  assert.equal(ui.iosSymbol(paint, 'sidebar.leading', 10, 20, 24, '#111'), true)
  const aliasPaths = drawn.slice()
  assert.ok(aliasPaths.length > 0)
  drawn.length = 0
  ui.iosSymbol(paint, 'sidebar.left', 10, 20, 24, '#111')
  assert.deepEqual(drawn, aliasPaths)

  drawn.length = 0
  ui.iosSymbol(paint, 'chevron.left', 0, 0, 24, '#111', { rtl: true })
  const mirroredPaths = drawn.slice()
  drawn.length = 0
  ui.iosSymbol(paint, 'chevron.right', 0, 0, 24, '#111')
  assert.deepEqual(mirroredPaths, drawn)

  drawn.length = 0
  assert.equal(ui.iosSymbol(paint, 'x'.repeat(70000), 0, 0, 24, '#111'), false)
  assert.equal(drawn.length, 1)
})
