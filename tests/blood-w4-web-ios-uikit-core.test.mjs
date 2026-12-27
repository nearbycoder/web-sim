import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeUIKitCore from '../runtime/wasm/web-ios-uikit-core.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const sourceFile = resolve(root, 'blood/web-ios-uikit-core/src/lib.blood')
const testSourceFile = resolve(root, 'blood/web-ios-uikit-core/src/lib_tests.blood')
const packageFile = resolve(root, 'blood/web-ios-uikit-core/package.blood')
const abiFile = resolve(root, 'blood/web-ios-uikit-core/abi.json')
const generatedFile = resolve(root, 'runtime/wasm/web-ios-uikit-core.mjs')
const uikitSourceFile = resolve(root, 'web/ios-uikit.ts')

const source = readFileSync(sourceFile, 'utf8')
const testSource = readFileSync(testSourceFile, 'utf8')
const manifest = readFileSync(packageFile, 'utf8')
const abi = JSON.parse(readFileSync(abiFile, 'utf8'))
const generated = readFileSync(generatedFile, 'utf8')
const uikitSource = readFileSync(uikitSourceFile, 'utf8')
const core = makeUIKitCore({})

const close = (actual, expected, eps = 1e-9, label = '') => {
  assert.ok(Math.abs(actual - expected) <= eps, `${label} expected ${expected}, got ${actual} (eps ${eps})`)
}
const json = value => JSON.parse(String(value))

function referenceWrap(raw, width, size) {
  const maxChars = Math.max(1, Math.floor(width / Math.max(1, size * 0.56)))
  const out = []
  for (const para of raw.split('\n')) {
    if (!para) { out.push(''); continue }
    let line = ''
    for (const word of para.split(/\s+/)) {
      if (!line) line = word
      else if ((line + ' ' + word).length <= maxChars) line += ' ' + word
      else { out.push(line); line = word }
    }
    out.push(line)
  }
  return out
}

function referenceSwipeWidth(width, count) {
  return Math.min(width * 0.7, Math.min(78, Math.max(56, width * 0.24)) * count)
}

function referenceColorWithAlpha(color, alpha) {
  const a = Math.max(0, Math.min(1, alpha))
  const s = color.trim()
  if (s.startsWith('#')) {
    const hex = s.slice(1)
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16), g = parseInt(hex[1] + hex[1], 16), b = parseInt(hex[2] + hex[2], 16)
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return `rgba(${r},${g},${b},${a.toFixed(3)})`
    } else if (hex.length === 6) {
      const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16)
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return `rgba(${r},${g},${b},${a.toFixed(3)})`
    }
  }
  const m = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/)
  if (m) {
    const baseA = m[4] !== undefined ? Number(m[4]) : 1
    return `rgba(${m[1]},${m[2]},${m[3]},${(baseA * a).toFixed(3)})`
  }
  return s
}

test('web-ios-uikit-core is a pure zero-unsafe, zero-import Blood Wasm engine', () => {
  assert.ok(existsSync(sourceFile))
  assert.ok(existsSync(testSourceFile))
  assert.ok(existsSync(generatedFile))
  assert.equal(abi.name, 'web-ios-uikit-core')
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.ws, null)
  assert.ok(abi.exports.length >= 45, `expected broad renderer surface, got ${abi.exports.length}`)
  assert.ok(!/std\.Unsafe|@unsafe|\bextern\b|\bneeds\s*\{|\blet\s+mut\b|\bstatic\b/.test(source),
    'core must stay zero-unsafe with no host services or static state')
  assert.ok(!/std\.Unsafe|@unsafe|\bextern\b|\bneeds\s*\{|\blet\s+mut\b|\bstatic\b/.test(testSource),
    'native tests must stay zero-unsafe with no host services or static state')
  assert.ok(!/ld_flags/.test(manifest), 'pure Wasm package must not declare ld_flags')
  assert.match(testSource, /test "/, 'native lib_tests.blood must contain test blocks')

  assert.match(generated, /^\/\/ Generated from blood\/web-ios-uikit-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  const binary = Buffer.from(encoded[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  assert.equal(core.blood, true)
  assert.ok(core.raw && typeof core.raw === 'object')
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing export ${spec.name}`)
  }
})

test('web/ios-uikit.ts delegates renderer geometry, hit-testing and colors to the Blood core', () => {
  assert.match(uikitSource, /from '\.\.\/runtime\/wasm\/web-ios-uikit-core\.mjs'/)
  assert.match(uikitSource, /makeWebIosUikitCore\(\{\}\)/)
  for (const name of [
    'slider_hit_test', 'scroll_view_hit_test', 'swipe_row_hit_test', 'swipe_width',
    'has_custom_transform', 'is_custom_node', 'color_with_alpha', 'wrap_text_view_lines',
    'switch_geometry', 'progress_geometry', 'page_control_geometry',
    'nav_bar_geometry', 'nav_back_geometry', 'tab_bar_separator_y', 'tab_item_geometry',
    'date_picker_layout', 'search_bar_layout', 'visual_effect_alpha', 'visual_effect_dark',
    'opacity_mul', 'toolbar_item_width', 'toolbar_flex_width', 'table_delete_width',
    'table_cell_geometry', 'swipe_action_each_width', 'swipe_action_x', 'swipe_ready',
    'picker_column_width', 'picker_row_height', 'alert_layout', 'activity_sheet_layout',
    'spinner_phase', 'spinner_alpha',
  ]) {
    assert.ok(uikitSource.includes(`uiCore.${name}(`), `web/ios-uikit.ts should call uiCore.${name}`)
  }
  assert.ok(!uikitSource.includes("const padY=node.controlKind==='slider'?8:0"), 'slider hit padding moved to core')
  assert.ok(!uikitSource.includes('Math.min(width*0.7'), 'swipe width moved to core')
  assert.ok(!uikitSource.includes("const pillW=51,pillH=31"), 'switch geometry moved to core')
  assert.ok(!uikitSource.includes('const maxChars=Math.max(1,Math.floor(width'), 'text wrapping moved to core')
})

test('hit testing, transforms, swipe widths and custom node classification match the renderer', () => {
  for (const [width, count] of [[320, 1], [320, 2], [100, 3], [1000, 2], [0, 4], [78, 5]]) {
    close(core.swipe_width(width, count), referenceSwipeWidth(width, count), 1e-9, `swipe ${width}/${count}`)
  }
  assert.equal(core.swipe_row_hit_test(0, 0, 0, 0, 10, 10), true)
  assert.equal(core.swipe_row_hit_test(10, 10, 0, 0, 10, 10), true)
  assert.equal(core.swipe_row_hit_test(10.1, 5, 0, 0, 10, 10), false)
  assert.equal(core.scroll_view_hit_test(0, 0, 0, 0, 100, 100, true), true)
  assert.equal(core.scroll_view_hit_test(100, 100, 0, 0, 100, 100, true), true)
  assert.equal(core.scroll_view_hit_test(50, 50, 0, 0, 100, 100, false), false)
  assert.equal(core.scroll_view_hit_test(101, 50, 0, 0, 100, 100, true), false)
  assert.equal(core.slider_hit_test(10, 4, 0, 10, 100, 20, true), true)
  assert.equal(core.slider_hit_test(10, 1, 0, 10, 100, 20, true), false)
  assert.equal(core.slider_hit_test(100, 12, 0, 10, 100, 20, false), false)
  assert.equal(core.slider_hit_test(99.9, 12, 0, 10, 100, 20, false), true)

  assert.equal(core.has_custom_transform(1, 0, 0, 1, 0, 0), false)
  assert.equal(core.has_custom_transform(1, 0, 0, 1, 0.00001, 0), false)
  assert.equal(core.has_custom_transform(1, 0, 0, 1, 0, 0.0002), true)
  assert.equal(core.has_custom_transform(1.01, 0, 0, 1, 0, 0), true)

  for (const kind of ['switch', 'progress', 'navbar', 'navback', 'tabbar', 'tabitem', 'tablecell', 'picker', 'colorpicker']) {
    assert.equal(core.is_custom_node(kind, false, false, false), true, kind)
  }
  assert.equal(core.is_custom_node('button', false, false, false), false)
  assert.equal(core.is_custom_node('button', true, false, false), true)
  assert.equal(core.is_custom_node('button', false, true, false), true)
  assert.equal(core.is_custom_node('button', false, false, true), true)
})

test('switch, slider, segmented, progress, page-control and scroll-indicator geometry', () => {
  const on = json(core.switch_geometry(10, 20, 80, 44, true))
  assert.deepEqual(on, {
    pillX: 24.5, pillY: 26.5, pillW: 51, pillH: 31, pillR: 15.5,
    thumbX: 46.5, thumbY: 28.5, thumbD: 27, thumbR: 13.5,
    hitX: 10, hitY: 20, hitW: 80, hitH: 44,
  })
  const off = json(core.switch_geometry(10, 20, 80, 44, false))
  assert.equal(off.thumbX, 26.5)
  assert.equal(core.switch_pill_x(10, 80), 24.5)
  assert.equal(core.switch_pill_y(20, 44), 26.5)
  assert.equal(core.switch_thumb_x(24.5, true), 46.5)
  assert.equal(core.switch_thumb_x(24.5, false), 26.5)

  assert.equal(core.progress_ratio(0.625), 0.625)
  assert.equal(core.progress_ratio(2), 1)
  assert.equal(core.progress_ratio(-1), 0)
  assert.deepEqual(json(core.progress_geometry(20, 220, 200, 4, 0.625)), {
    x: 20, barY: 220, width: 200, barH: 4, barR: 2, ratio: 0.625, fillW: 125,
  })
  assert.deepEqual(json(core.progress_geometry(20, 220, 200, 4, 1.5)), {
    x: 20, barY: 220, width: 200, barH: 4, barR: 2, ratio: 1, fillW: 200,
  })
  assert.equal(core.progress_fill_width(200, 0.25), 50)

  assert.deepEqual(json(core.page_control_geometry(0, 0, 100, 20, 3, 1)), {
    count: 3, current: 1, spacing: 14, radius: 3.5, totalW: 28, startX: 36, cy: 10, hitY: 0, hitH: 20,
  })
  assert.equal(json(core.page_control_geometry(0, 0, 100, 20, 3, 9)).current, 2)
  assert.equal(core.page_control_dot_x(0, 100, 3, 1), 50)

  const seg = json(core.segmented_geometry(4, 8, 204, 32, 3, 1))
  assert.equal(seg.width, 204)
  assert.equal(seg.height, 32)
  assert.equal(seg.radius, 16)
  assert.equal(seg.side, 200 / 3)
  assert.equal(seg.selected, 1)
  assert.equal(core.segmented_segment_x(4, 204, 3, 2), 6 + 400 / 3)
  assert.equal(json(core.segmented_geometry(0, 0, 10, 10, 0, 0)).width, 40)

  const slider = json(core.slider_geometry(20, 80, 200, 34, 0.5))
  assert.equal(slider.trackW, 200)
  assert.equal(slider.trackH, 4)
  assert.equal(slider.thumbD, 28)
  assert.equal(slider.thumbCx, 120)
  assert.equal(slider.fillW, 100)

  assert.deepEqual(json(core.scroll_indicator_thumb(100, 1000, 200, 400, 24)), {
    track: 100, thumbLen: 24, thumbPos: 38, maxOffset: 800, visible: true,
  })
  assert.equal(json(core.scroll_indicator_thumb(100, 150, 200, 10, 24)).visible, false)
  assert.deepEqual(json(core.scroll_indicator_geometry(400, 1000, 200, 200, 100, 400, 24)), {
    vertical: { thumbLen: 40, thumbPos: 80, maxOffset: 800, visible: true },
    horizontal: { thumbLen: 100, thumbPos: 50, maxOffset: 200, visible: true },
  })
})

test('navigation bar, tab bar, date picker, search bar, toolbar and table layout', () => {
  const large = json(core.nav_bar_geometry(0, 44, 390, 44, 44, 44, true, 17, 34, 52, false, true))
  assert.equal(large.separatorY, 87.5)
  assert.equal(large.titleX, 16)
  assert.equal(large.titleY, 114)
  assert.equal(large.fontSize, 34)
  assert.equal(large.weight, 700)
  assert.equal(large.align, 'left')
  const rtl = json(core.nav_bar_geometry(0, 44, 390, 44, 44, 44, true, 17, 34, 52, true, true))
  assert.equal(rtl.titleX, 374)
  assert.equal(rtl.align, 'right')
  const centered = json(core.nav_bar_geometry(0, 44, 390, 44, 44, 44, false, 17, 34, 52, false, true))
  assert.equal(centered.titleX, 195)
  assert.equal(centered.align, 'center')
  assert.equal(json(core.nav_bar_geometry(0, 0, 390, 44, 0, 44, false, 17, 34, 52, false, false)).hasTitle, false)

  const back = json(core.nav_back_geometry(0, 44, 90, 44, false))
  assert.equal(back.chevron, '‹')
  assert.equal(back.chevronX, 10)
  assert.equal(back.titleX, 24)
  assert.equal(back.titleW, 62)
  const backRtl = json(core.nav_back_geometry(0, 44, 90, 44, true))
  assert.equal(backRtl.chevron, '›')
  assert.equal(backRtl.chevronX, 80)
  assert.equal(backRtl.titleX, 66)
  assert.equal(core.tab_bar_separator_y(700), 700.5)

  const tab = json(core.tab_item_geometry(0, 700, 78, 49, true, true, 2))
  assert.deepEqual(tab, {
    cx: 39, iconX: 29, iconY: 707, iconSize: 20, iconR: 5, labelY: 738, labelW: 70,
    pillX: 47, pillY: 704, pillW: 22, pillH: 16, pillR: 8,
    hitX: 0, hitY: 700, hitW: 78, hitH: 49,
  })
  assert.equal(json(core.tab_item_geometry(0, 700, 78, 49, false, false, 0)).labelY, 724.5)

  const split = json(core.date_picker_layout(200, 44, true))
  assert.deepEqual(split, {
    pillH: 36, pillY: 4, radius: 10, gap: 8, dateW: 119, timeW: 73, timeX: 127,
    dateLabelW: 103, timeLabelW: 61, singleLabelW: 180,
  })
  assert.equal(json(core.date_picker_layout(200, 44, false)).dateW, 200)

  const search = json(core.search_bar_layout(390, 44, true))
  assert.deepEqual(search, {
    cancelW: 64, padX: 8, padY: 4, pillX: 8, pillY: 4, pillW: 304, pillH: 36, pillR: 18,
    iconX: 23, iconY: 21, iconR: 4.5, cancelX: 318, labelW: 266,
  })
  assert.equal(json(core.search_bar_layout(300, 36, false)).cancelW, 0)

  assert.equal(core.toolbar_item_width(false, false, 0, 4), 58)
  assert.equal(core.toolbar_item_width(false, false, 0, 1), 44)
  assert.equal(core.toolbar_item_width(false, false, 0, 40), 140)
  assert.equal(core.toolbar_item_width(false, true, 0, 0), 16)
  assert.equal(core.toolbar_item_width(false, true, 80, 0), 80)
  assert.equal(core.toolbar_item_width(true, false, 80, 0), 0)
  assert.equal(core.toolbar_flex_width(300, 100, 2), 100)
  assert.equal(core.toolbar_flex_width(300, 500, 2), 0)

  assert.equal(core.table_delete_width(100), 64)
  assert.equal(core.table_delete_width(400), 96)
  assert.deepEqual(json(core.table_cell_geometry(0, 100, 320, 44, 0, 36, true, false, false, false, false, 78)), {
    minusCx: 22, minusHitX: 0, deleteX: 242, deleteW: 78, reorderX: 302,
    mainX: 0, mainW: 284, accessoryX: 284, accessoryW: 36, mainHit: false,
  })
  assert.equal(json(core.table_cell_geometry(0, 100, 320, 44, 78, 52, true, false, true, true, true, 78)).mainW, 68)
  assert.equal(json(core.table_cell_geometry(0, 100, 320, 44, 0, 36, true, true, false, false, false, 78)).mainX, 36)

  assert.equal(core.swipe_action_each_width(120, 2), 60)
  assert.equal(core.swipe_action_x(0, 320, 60, 0), 260)
  assert.equal(core.swipe_action_x(0, 320, 60, 1), 200)
  assert.equal(core.swipe_ready(80, 320, 1), true)
  assert.equal(core.swipe_ready(50, 320, 1), false)
  assert.equal(core.picker_column_width(320, 3), 320 / 3)
  assert.equal(core.picker_row_height(100), 20)
  assert.equal(core.picker_row_height(300), 32)
})

test('alert, activity sheet layout and spinner timing', () => {
  assert.deepEqual(json(core.alert_layout(390, 844, true, true, true, 1, 2)), {
    cardW: 270, headerH: 76, tfH: 38, twoSideBySide: false, btnAreaH: 88, cardH: 202,
    cardX: 60, cardY: 608, contentX: 74, contentW: 242,
  })
  assert.deepEqual(json(core.alert_layout(390, 844, false, false, false, 0, 2)), {
    cardW: 270, headerH: 32, tfH: 0, twoSideBySide: true, btnAreaH: 44, cardH: 76,
    cardX: 60, cardY: 384, contentX: 74, contentW: 242,
  })
  assert.deepEqual(json(core.activity_sheet_layout(390, 844, 2)), {
    cardW: 374, cardX: 8, headerH: 52, previewH: 68, copyRowH: 50, closeRowH: 48,
    sheetH: 262, sheetY: 570, innerX: 22, innerW: 346, innerTop: 626, previewLabelW: 318,
  })
  assert.equal(json(core.activity_sheet_layout(390, 200, 0)).sheetY, 40)

  assert.equal(core.spinner_phase(180, true, 10), 2)
  assert.equal(core.spinner_phase(180, false, 10), 0)
  assert.equal(core.spinner_phase(905, true, 10), 0)
  assert.equal(core.spinner_phase(900, true, 0), 0)
  assert.equal(core.spinner_alpha(0, 0, 10, false), 0.45)
  close(core.spinner_alpha(0, 0, 10, true), 0.262, 1e-12)
  close(core.spinner_alpha(0, 2, 10, true), 0.918, 1e-12)
  assert.equal(core.spinner_alpha(9, 0, 10, true), 1)
})

test('color parsing, alpha formatting, blending, opacity and text wrapping', () => {
  const colors = [
    '#0a84ff', '#FFF', ' #123456 ', 'rgba(10, 20, 30, 0.5)', 'rgb(1,2,3)',
    'rgba(10,20,30,0.25)', 'red', '#12', 'not-a-color', 'rgba( 10 , 20 , 30 )',
  ]
  const alphas = [0.5, 0.25, 0, 0.125, 1, 1.5, -0.5, 0.333, 2, 0.75]
  for (let i = 0; i < colors.length; i++) {
    for (const alpha of alphas) {
      assert.equal(core.color_with_alpha(colors[i], alpha), referenceColorWithAlpha(colors[i], alpha),
        `${colors[i]} @ ${alpha}`)
    }
  }
  assert.deepEqual(json(core.parse_color('#0a84ff')), { valid: true, format: 'hex', r: 10, g: 132, b: 255, a: 1 })
  assert.deepEqual(json(core.parse_color('rgba(10,20,30,0.5)')), { valid: true, format: 'rgba', r: 10, g: 20, b: 30, a: 0.5 })
  assert.deepEqual(json(core.parse_color('bad')), { valid: false, format: 'other', r: 0, g: 0, b: 0, a: 1 })

  assert.equal(core.blend_channel(0, 100, 0.25), 25)
  assert.equal(core.blend_channel(0, 100, 2), 100)
  assert.equal(core.blend_channel(0, 100, -1), 0)
  assert.deepEqual(json(core.blend_rgba(0, 0, 0, 0, 255, 200, 100, 1, 0.5)), {
    r: 127.5, g: 100, b: 50, a: 0.5, t: 0.5,
  })
  assert.equal(core.blend_colors('#000000', '#ffffff', 0.25), 'rgba(64,64,64,1.000)')
  assert.equal(core.blend_colors('bad', '#ffffff', 0.25), 'bad')

  assert.equal(core.visual_effect_alpha('regular'), 0.68)
  assert.equal(core.visual_effect_alpha('systemUltraThinMaterial'), 0.42)
  assert.equal(core.visual_effect_alpha('systemThinMaterial'), 0.56)
  assert.equal(core.visual_effect_alpha('systemThickMaterial'), 0.80)
  assert.equal(core.visual_effect_alpha('prominent'), 0.80)
  assert.equal(core.visual_effect_alpha('extraLight'), 0.80)
  assert.equal(core.visual_effect_dark('dark', false), true)
  assert.equal(core.visual_effect_dark('light', true), false)
  assert.equal(core.visual_effect_dark('extraLight', true), false)
  assert.equal(core.visual_effect_dark('regular', true), true)
  assert.equal(core.visual_effect_dark('systemUltraThinMaterialDark', false), true)
  close(core.opacity_mul(0.8, 0.45), 0.36, 1e-12)
  assert.equal(core.opacity_mul(0.8, -1), 0)

  const texts = [
    'hello world again', 'one\n\ntwo three four five', '   ', '', 'a b c',
    'quote " slash \\', 'alpha beta gamma delta epsilon', '\n', 'single', 'a\nb\nc',
  ]
  for (const width of [1, 20, 60, 100, 200, 400]) {
    for (const text of texts) {
      assert.deepEqual(json(core.wrap_text_view_lines(text, width, 16)), referenceWrap(text, width, 16),
        `wrap ${JSON.stringify(text)} @ ${width}`)
    }
  }
})
