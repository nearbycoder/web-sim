import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import makeIosRuntimeHelpers from '../runtime/wasm/ios-runtime-helpers.mjs'
import { Foundation } from '../runtime/ios/foundation.mjs'
import { UIKit } from '../runtime/ios/uikit.mjs'

const engine = makeIosRuntimeHelpers({})
const source = readFileSync('blood/ios-runtime-helpers/src/lib.blood', 'utf8')
const tests = readFileSync('blood/ios-runtime-helpers/src/lib_tests.blood', 'utf8')
const packageSource = readFileSync('blood/ios-runtime-helpers/package.blood', 'utf8')
const abi = JSON.parse(readFileSync('blood/ios-runtime-helpers/abi.json', 'utf8'))
const generatedPath = 'runtime/wasm/ios-runtime-helpers.mjs'
const generated = readFileSync(generatedPath, 'utf8')
const foundationSource = readFileSync('runtime/ios/foundation.mjs', 'utf8')
const uikitSource = readFileSync('runtime/ios/uikit.mjs', 'utf8')

function referenceParseCssColor(value) {
  const source = typeof value === 'string' ? value : (value && typeof value.value === 'string' ? value.value : '')
  let s = source.trim().toLowerCase()
  if (!s || s === 'transparent' || s === 'none') return [0, 0, 0, 0]
  if (s[0] === '#') {
    const hex = s.slice(1)
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16), g = parseInt(hex[1] + hex[1], 16), b = parseInt(hex[2] + hex[2], 16)
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1
      if ([r, g, b, a].every(Number.isFinite)) return [r, g, b, a]
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16)
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1
      if ([r, g, b, a].every(Number.isFinite)) return [r, g, b, a]
    }
    return [0, 122, 255, 1]
  }
  const m = s.match(/^rgba?\(([^)]+)\)$/)
  if (m) {
    const parts = m[1].split(/[,\s/]+/).filter(Boolean).map(v => v.endsWith('%') ? parseFloat(v) * 2.55 : parseFloat(v))
    if (parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite)) {
      const a = Number.isFinite(parts[3]) ? (parts[3] > 1 ? parts[3] / 100 : parts[3]) : 1
      return [
        Math.max(0, Math.min(255, parts[0])),
        Math.max(0, Math.min(255, parts[1])),
        Math.max(0, Math.min(255, parts[2])),
        Math.max(0, Math.min(1, a)),
      ]
    }
  }
  return [0, 122, 255, 1]
}

function referenceFormatCssColor([r, g, b, a]) {
  const alpha = Math.round(Math.max(0, Math.min(1, a)) * 1000000) / 1000000
  return `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${alpha})`
}

test('ios-runtime-helpers is a pure zero-unsafe zero-import Blood Wasm package', () => {
  assert.ok(existsSync(generatedPath))
  assert.match(packageSource, /name:\s*"ios-runtime-helpers"/)
  assert.doesNotMatch(packageSource, /ld_flags/)
  assert.match(source, /namespace ios_runtime_helpers;/)
  assert.doesNotMatch(source, /std\.Unsafe|@unsafe|\bextern\b\s+service|\bstatic\b/)
  assert.doesNotMatch(tests, /std\.Unsafe|@unsafe|\bextern\b\s+service|\bstatic\b/)
  assert.doesNotMatch(source, /\bneeds\s*\{/)
  assert.ok((tests.match(/^test "/gm) ?? []).length >= 8)
  assert.equal(abi.name, 'ios-runtime-helpers')
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.ws, null)
  assert.ok(abi.exports.length >= 60)

  const exported = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(exported.length, abi.exports.length)
  for (const name of exported) assert.ok(abi.exports.some(spec => spec.name === name), `ABI missing ${name}`)
  for (const spec of abi.exports) assert.ok(exported.includes(spec.name), `unexpected ABI export ${spec.name}`)

  assert.match(generated, /^\/\/ Generated from blood\/ios-runtime-helpers\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)[1]
  const binary = Buffer.from(encoded, 'base64')
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
  const module = new WebAssembly.Module(binary)
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  const wasmExports = new Set(WebAssembly.Module.exports(module).map(row => row.name))
  for (const spec of abi.exports) assert.ok(wasmExports.has(spec.name), `missing Wasm export ${spec.name}`)
  assert.equal(engine.blood, true)
  assert.ok(engine.raw && typeof engine.raw === 'object')
  for (const spec of abi.exports) assert.equal(typeof engine[spec.name], 'function', spec.name)
})

test('Foundation and UIKit wire the shared Blood helpers without duplicating hot paths', () => {
  assert.match(foundationSource, /from '\.\.\/wasm\/ios-runtime-helpers\.mjs'/)
  assert.match(foundationSource, /makeIosRuntimeHelpers\(\{\}\)/)
  for (const name of [
    'iosHelpers.spell_number', 'iosHelpers.duration_mask',
    'iosHelpers.regex_normalize_flags', 'iosHelpers.regex_match_flags',
    'iosHelpers.normalize_locale', 'iosHelpers.url_kind',
  ]) assert.ok(foundationSource.includes(name), `foundation.mjs should call ${name}`)
  assert.ok(!foundationSource.includes('const NUMBER_WORDS ='), 'number spelling moved to Blood')

  assert.match(uikitSource, /from '\.\.\/wasm\/ios-runtime-helpers\.mjs'/)
  assert.match(uikitSource, /makeIosRuntimeHelpers\(\{\}\)/)
  for (const name of [
    'iosHelpers.parse_css_color', 'iosHelpers.format_css_color',
    'iosHelpers.clamp_scroll', 'iosHelpers.render_scale', 'iosHelpers.is_identity_affine',
    'iosHelpers.picker_row_height', 'iosHelpers.clamp_unit', 'iosHelpers.clamp_channel',
    'iosHelpers.selector_key', 'iosHelpers.resolve_edge_insets',
    'iosHelpers.font_weight', 'iosHelpers.font_weight_clamp',
    'iosHelpers.font_style_kind', 'iosHelpers.font_metrics',
  ]) assert.ok(uikitSource.includes(name), `uikit.mjs should call ${name}`)
  assert.ok(!uikitSource.includes('Math.max(18,Math.min(32,fh/5))'), 'picker row height moved to Blood')
  assert.ok(!uikitSource.includes('const parts=m[1].split'), 'CSS color parsing moved to Blood')

  assert.deepEqual(Foundation.prototype.normalizeLocale.call({ options: {} }, ' ZH_hans_cn '), {
    locale: 'zh-Hans-CN', language: 'zh', region: 'CN', script: 'Hans', rtl: false,
  })
  assert.deepEqual(Foundation.prototype.normalizeLocale.call({ options: {} }, 'he_IL'), {
    locale: 'he-IL', language: 'he', region: 'IL', script: '', rtl: true,
  })
  assert.equal(Foundation.prototype.urlKind.call({}, ' HTTPS://example.test/a '), 'https')
  assert.equal(Foundation.prototype.urlKind.call({}, 'mailto:user@example.test'), 'custom')

  assert.equal(UIKit.prototype.normalizeSelector.call({}, ' setFrame: '), 'setFrame:')
  assert.equal(UIKit.prototype.selectorArity.call({}, 'setFrame:animated:'), 2)
  assert.deepEqual(UIKit.prototype.resolveEdgeInsets.call({}, 1, -2, 3, 4), {
    top: 1, right: 0, bottom: 3, left: 4,
  })
  assert.deepEqual(UIKit.prototype.resolveFontMetrics.call({}, {
    size: 20, weight: 'bold', style: 'italic', scale: 1,
  }), {
    size: 20, scaledSize: 20, lineHeight: 24, ascent: 19, descent: 5, leading: 0,
    weight: 700, bold: true, italic: true, style: 'italic',
  })
  assert.equal(UIKit.prototype.defaultFontSize.call({}, 1), 34)
})

test('CSS color parsing and formatting match the runtime reference rules', () => {
  const inputs = [
    '', '   ', 'transparent', 'NONE', ' #fff ', '#0a84ff', '#ABCDEF', '#f00f', '#11223380',
    'rgb(1,2,3)', 'rgb(1 2 3 / 0.5)', 'rgba(10, 20, 30, 0.5)', 'rgb(100%, 0%, 50%)',
    'rgb(300,-20,12.6)', 'rgba(10,20,30,50%)', 'rgba(10,20,30,2)', ' #12 ', '#xyzxyz',
    'rgb()', 'rgb(1,2)', 'not-a-color', 'rgba(1,2,3,4,5)',
  ]
  for (const input of inputs) {
    const expected = referenceParseCssColor(input)
    const actual = JSON.parse(engine.parse_css_color(input))
    assert.deepEqual(actual, expected, input)
    assert.deepEqual(JSON.parse(engine.parse_color(input)), expected, `${input} alias`)
    assert.deepEqual(JSON.parse(engine.parse_css_color_info(input)), {
      valid: !['', '   ', ' #12 ', '#xyzxyz', 'rgb()', 'rgb(1,2)', 'not-a-color'].includes(input),
      r: expected[0], g: expected[1], b: expected[2], a: expected[3],
    }, input)
  }
  assert.equal(engine.css_color_valid('transparent'), true)
  assert.equal(engine.css_color_valid('#fff'), true)
  assert.equal(engine.css_color_valid('bogus'), false)
  assert.equal(engine.css_color_valid(''), false)

  const formatting = [
    [10, 20, 30, 0.5], [1.4, 2.6, 3, 2], [0, 0, 0, 0], [1, 2, 3, 0.3333334],
    [255, 255, 255, 0.000001], [10, 20, 30, 0.1234567], [0.5, -1.5, 254.6, 1.9999999],
  ]
  for (const color of formatting) {
    assert.equal(
      engine.format_css_color(...color),
      referenceFormatCssColor(color),
      `format ${color.join(',')}`,
    )
    assert.equal(engine.format_color(...color), referenceFormatCssColor(color), `alias ${color.join(',')}`)
  }
  assert.equal(engine.clamp_channel(-5), 0)
  assert.equal(engine.clamp_channel(300), 255)
  assert.equal(engine.clamp_channel(12.5), 12.5)
  assert.equal(engine.clamp_alpha(-1), 0)
  assert.equal(engine.clamp_alpha(2), 1)
  assert.equal(engine.clamp_alpha(NaN), 0)
  assert.equal(engine.pack_rgba(10, 20, 30, 1), 0xff1e140a)
})

test('font weight, style and size metrics normalize consistently', () => {
  assert.equal(engine.font_weight_clamp(0), 400)
  assert.equal(engine.font_weight_clamp(100), 100)
  assert.equal(engine.font_weight_clamp(5000), 1000)
  assert.equal(engine.font_weight('normal'), 400)
  assert.equal(engine.font_weight(' regular '), 400)
  assert.equal(engine.font_weight('BOLD'), 700)
  assert.equal(engine.font_weight('bolder'), 700)
  assert.equal(engine.font_weight('lighter'), 300)
  assert.equal(engine.font_weight('semi-bold'), 600)
  assert.equal(engine.font_weight('extra-light'), 200)
  assert.equal(engine.font_weight('black'), 900)
  assert.equal(engine.font_weight('650'), 650)
  assert.equal(engine.font_weight('abc'), 400)
  assert.equal(engine.font_weight_from_text('medium'), 500)
  assert.equal(engine.normalize_font_weight('thin'), 100)
  assert.equal(engine.font_weight_name(100), 'thin')
  assert.equal(engine.font_weight_name(400), 'regular')
  assert.equal(engine.font_weight_name(600), 'semi-bold')
  assert.equal(engine.font_weight_name(700), 'bold')
  assert.equal(engine.font_weight_name(900), 'black')
  assert.equal(engine.font_weight_bold(699), true)
  assert.equal(engine.font_weight_bold(599), false)

  assert.equal(engine.font_style_kind('normal'), 0)
  assert.equal(engine.font_style_kind('italic'), 1)
  assert.equal(engine.font_style_kind('Oblique 14deg'), 2)
  assert.equal(engine.font_style_kind('inherit'), 3)
  assert.equal(engine.font_style_kind('unknown'), 4)
  assert.equal(engine.font_style_valid('italic'), true)
  assert.equal(engine.font_style_valid('unknown'), false)
  assert.equal(engine.normalize_font_style(' ITALIC '), 'italic')
  assert.equal(engine.normalize_font_style('oblique 10deg'), 'oblique')
  assert.equal(engine.normalize_font_style('initial'), 'inherit')
  assert.equal(engine.normalize_font_style('bogus'), '')

  assert.equal(engine.font_size_clamp(12, 0, 100), 12)
  assert.equal(engine.font_size_clamp(-5, 0, 100), 0)
  assert.equal(engine.font_size_clamp(200, 0, 100), 100)
  assert.equal(engine.font_size_clamp(12, 8, 4), 8)
  assert.equal(engine.font_size_clamp(NaN, 8, 100), 8)
  assert.equal(engine.font_default_size(1), 34)
  assert.equal(engine.font_default_size(6), 17)
  assert.equal(engine.font_default_size(11), 11)
  assert.equal(engine.font_default_size(99), 17)
  assert.equal(engine.font_line_height(20, 0), 24)
  assert.equal(engine.font_line_height(10, 1.5), 15)
  assert.equal(engine.font_metrics(20, 600, 1, 1), JSON.stringify({
    size: 20, scaledSize: 20, lineHeight: 24, ascent: 19, descent: 5, leading: 0,
    weight: 600, bold: true, italic: true, style: 'italic',
  }))
  assert.equal(engine.font_metrics(10, 400, 0, 2), JSON.stringify({
    size: 10, scaledSize: 20, lineHeight: 24, ascent: 19, descent: 5, leading: 0,
    weight: 400, bold: false, italic: false, style: 'normal',
  }))
})

test('edge insets and geometry clamping resolve finite bounds', () => {
  assert.deepEqual(JSON.parse(engine.resolve_edge_insets(1, -2, 3, 4)), {
    top: 1, right: 0, bottom: 3, left: 4,
  })
  assert.deepEqual(JSON.parse(engine.clamp_edge_insets(1, -2, 3, 4)), {
    top: 1, right: 0, bottom: 3, left: 4,
  })
  assert.deepEqual(JSON.parse(engine.edge_insets_uniform(8)), { top: 8, right: 8, bottom: 8, left: 8 })
  assert.deepEqual(JSON.parse(engine.edge_insets_axis(10, 4)), { top: 4, right: 10, bottom: 4, left: 10 })
  assert.deepEqual(JSON.parse(engine.parse_edge_insets('1, 2, 3')), { top: 1, right: 2, bottom: 3, left: 2 })
  assert.deepEqual(JSON.parse(engine.parse_edge_insets('1 2 3 4')), { top: 1, right: 2, bottom: 3, left: 4 })
  assert.deepEqual(JSON.parse(engine.parse_edge_insets('  ')), { top: 0, right: 0, bottom: 0, left: 0 })
  assert.deepEqual(JSON.parse(engine.inset_rect(10, 20, 100, 50, 5, 10, 5, 20)), {
    x: 30, y: 25, width: 70, height: 40,
  })
  assert.equal(engine.inset_contains(10, 20, 100, 50, 5, 10, 5, 20, 30, 25), true)
  assert.equal(engine.inset_contains(10, 20, 100, 50, 5, 10, 5, 20, 29, 25), false)
  assert.equal(engine.frame_contains(10, 20, 100, 50, 109, 69), true)
  assert.equal(engine.frame_contains(10, 20, 100, 50, 110, 40), false)
  assert.equal(engine.edge_inset_value(-1), 0)
  assert.equal(engine.edge_inset_value(4), 4)
  assert.equal(engine.clamp_f64(5, 0, 10), 5)
  assert.equal(engine.clamp_f64(-5, 0, 10), 0)
  assert.equal(engine.clamp_f64(15, 0, 10), 10)
  assert.equal(engine.clamp_finite(3, 0, 1), 1)
  assert.equal(engine.clamp_finite(NaN, 0, 1), 0)
  assert.equal(engine.clamp_unit(0.25), 0.25)
  assert.equal(engine.clamp_unit(3), 1)
  assert.equal(engine.clamp_unit(NaN), 0)
  assert.equal(engine.clamp_scroll(-4, 100), 0)
  assert.equal(engine.clamp_scroll(30, 100), 30)
  assert.equal(engine.clamp_scroll(140, 100), 100)
  assert.equal(engine.clamp_scroll(NaN, 100), 0)
  assert.equal(engine.picker_row_height(0), 18)
  assert.equal(engine.picker_row_height(100), 20)
  assert.equal(engine.picker_row_height(500), 32)
  assert.equal(engine.render_scale(3, 100, 200), 3)
  assert.equal(engine.render_scale(100, 2048, 2048), 1)
  assert.equal(engine.render_scale(0, 100, 100), 1)
  assert.equal(engine.is_identity_affine(1, 0, 0, 1, 0, 0), true)
  assert.equal(engine.is_identity_affine(1.0000001, 0, 0, 1, 0.00001, 0), true)
  assert.equal(engine.is_identity_affine(1.1, 0, 0, 1, 0, 0), false)
})

test('selector key normalization validates selectors and extracts components', () => {
  assert.equal(engine.normalize_selector('  setFrame:  '), 'setFrame:')
  assert.equal(engine.normalize_selector('  view \t  frame  '), 'view frame')
  assert.equal(engine.normalize_key('  some   key  '), 'some key')
  assert.equal(engine.selector_key(' UIView ', ' setFrame: '), 'UIView.setFrame:')
  assert.equal(engine.selector_key('', ' frame '), 'frame')
  assert.equal(engine.selector_key(' UIView ', ''), 'UIView')
  assert.equal(engine.selector_key('', ''), '')
  assert.equal(engine.selector_is_valid('setFrame:'), true)
  assert.equal(engine.selector_is_valid('view_frame'), true)
  assert.equal(engine.selector_is_valid(''), false)
  assert.equal(engine.selector_is_valid('set frame'), false)
  assert.equal(engine.selector_valid('setFrame:'), true)
  assert.equal(engine.selector_arity('setFrame:animated:'), 2)
  assert.equal(engine.selector_arity('frame'), 0)
  assert.equal(engine.selector_has_colon('initWithFrame:'), true)
  assert.equal(engine.selector_has_colon('frame'), false)
  assert.equal(engine.selector_base_name('setFrame:animated:'), 'setFrame')
  assert.equal(engine.selector_base_name('frame'), 'frame')
})

test('locale and URL helpers normalize and classify tags and protocols', () => {
  assert.equal(engine.normalize_locale(' EN_us '), 'en-US')
  assert.equal(engine.normalize_locale(' zh_hans_cn '), 'zh-Hans-CN')
  assert.equal(engine.normalize_locale('pt-br'), 'pt-BR')
  assert.equal(engine.normalize_locale('en--US'), '')
  assert.equal(engine.normalize_locale('en US'), '')
  assert.equal(engine.normalize_locale('e'), '')
  assert.equal(engine.locale_valid('en-US'), true)
  assert.equal(engine.locale_valid('zh_Hans_CN'), true)
  assert.equal(engine.locale_valid(''), false)
  assert.equal(engine.locale_valid('en US'), false)
  assert.equal(engine.locale_language('en_US'), 'en')
  assert.equal(engine.locale_region('en_US'), 'US')
  assert.equal(engine.locale_region('zh-Hans-CN'), 'CN')
  assert.equal(engine.locale_region('en'), '')
  assert.equal(engine.locale_script('zh-hans-cn'), 'Hans')
  assert.equal(engine.locale_script('en-US'), '')
  for (const tag of ['ar', 'AR', 'ar-SA', 'he_IL', 'fa', 'ur', 'iw', 'ckb-IQ']) {
    assert.equal(engine.locale_is_rtl(tag), true, tag)
  }
  for (const tag of ['en', 'en-US', 'arx', 'fr-FR', '']) {
    assert.equal(engine.locale_is_rtl(tag), false, tag)
  }

  assert.equal(engine.url_scheme(' HTTPS://Example.com/a?b=c '), 'https')
  assert.equal(engine.url_scheme('File:///tmp/a.txt'), 'file')
  assert.equal(engine.url_scheme('/relative/path'), '')
  assert.equal(engine.url_scheme('not a scheme: value'), '')
  assert.equal(engine.url_scheme('1bad:thing'), '')
  assert.equal(engine.url_kind('https://example.test/a'), 'https')
  assert.equal(engine.url_kind('HTTP://EXAMPLE.TEST'), 'http')
  assert.equal(engine.url_kind('file:///tmp/note'), 'file')
  assert.equal(engine.url_kind('mailto:user@example.test'), 'custom')
  assert.equal(engine.url_kind('/a/relative/path'), 'relative')
  assert.equal(engine.url_kind(''), 'invalid')
  assert.equal(engine.url_kind('bad\nurl'), 'invalid')
  assert.equal(engine.url_is_absolute('https://example.test'), true)
  assert.equal(engine.url_is_absolute('file:///tmp/a'), true)
  assert.equal(engine.url_is_absolute('/relative'), false)
  assert.equal(engine.url_is_relative('/relative/path'), true)
  assert.equal(engine.url_is_relative('page.html?x=1'), true)
  assert.equal(engine.url_is_relative('https://example.test'), false)
  assert.equal(engine.url_is_file('file:///tmp/a'), true)
  assert.equal(engine.url_is_file('https://example.test'), false)
  assert.equal(engine.url_is_web('https://example.test'), true)
  assert.equal(engine.url_is_web('http://example.test'), true)
  assert.equal(engine.url_is_web('file:///tmp/a'), false)
  assert.equal(engine.url_protocol_kind('file:///tmp/a'), 2)
  assert.equal(engine.url_protocol_kind('http://a'), 3)
  assert.equal(engine.url_protocol_kind('https://a'), 4)
  assert.equal(engine.url_protocol_kind('data:text/plain,x'), 5)
  assert.equal(engine.url_protocol_kind('about:blank'), 6)
  assert.equal(engine.url_protocol_kind('custom://x'), 7)
  assert.equal(engine.url_protocol_kind('/x'), 1)
  assert.equal(engine.url_protocol_kind(''), 0)
})

test('regex flag rules, escaping and capture counts match JavaScript semantics', () => {
  assert.equal(engine.regex_flags_valid(''), true)
  assert.equal(engine.regex_flags_valid('gim'), true)
  assert.equal(engine.regex_flags_valid('dgimsuy'), true)
  assert.equal(engine.regex_flags_valid('gg'), false)
  assert.equal(engine.regex_flags_valid('uv'), false)
  assert.equal(engine.regex_flags_valid('z'), false)
  assert.equal(engine.regex_flags_valid('G'), false)
  assert.equal(engine.regex_normalize_flags('yusmig'), 'gimsuy')
  assert.equal(engine.regex_normalize_flags(''), '')
  assert.equal(engine.regex_normalize_flags('gg'), '!')
  assert.equal(engine.regex_normalize_flags('uv'), '!')
  assert.equal(engine.regex_match_flags('im'), 'dgim')
  assert.equal(engine.regex_match_flags('gds'), 'dgs')
  assert.equal(engine.regex_match_flags('v'), 'dgv')
  assert.equal(engine.regex_match_flags('gg'), '!')

  const patterns = ['a.b*c+(d)?[e]^$|{f}\\', 'plain', '[a-z]+/g', 'x-y_z']
  const escapeReference = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  for (const pattern of patterns) {
    assert.equal(engine.regex_escape(pattern), escapeReference(pattern), pattern)
  }
  assert.equal(engine.regex_capture_count('(a)(?:b)(?<n>c)[(]\\(d)'), 2)
  assert.equal(engine.regex_capture_count('abc'), 0)
  assert.equal(engine.regex_capture_count('(?=x)(?!y)(?<=z)(?<!w)'), 0)
  assert.equal(engine.regex_capture_count('((a)|(b))'), 3)
})

test('duration, number spelling and Unicode category lookup rules', () => {
  assert.equal(engine.duration_mask(0), 252)
  assert.equal(engine.duration_mask(8), 8)
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map(index => engine.duration_unit_bit(index)), [
    4, 8, 8192, 16, 32, 64, 128, 0,
  ])
  const words = ['zero', 'one', 'nineteen', 'twenty', 'forty-two', 'ninety-nine', '100', '123456']
  const numbers = [0, 1, 19, 20, 42, 99, 100, 123456]
  for (let i = 0; i < numbers.length; i++) {
    assert.equal(engine.spell_number(numbers[i]), words[i], String(numbers[i]))
  }
  assert.equal(engine.unicode_category_kind('Uppercase'), 1)
  assert.equal(engine.unicode_category_kind('Lu'), 1)
  assert.equal(engine.unicode_category_kind('L'), 2)
  assert.equal(engine.unicode_category_kind('N'), 3)
  assert.equal(engine.unicode_category_kind('Nd'), 4)
  assert.equal(engine.unicode_category_kind('Z'), 0)
  assert.equal(engine.unicode_category_valid('Nd'), true)
  assert.equal(engine.unicode_category_valid('Z'), false)
})
