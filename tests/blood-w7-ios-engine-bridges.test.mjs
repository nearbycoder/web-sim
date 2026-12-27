// Wave 7: pure-Blood ios-engine-bridges engine and its SpriteKit, Swift and
// Views engine adapter wiring.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeEngineBridges from '../runtime/wasm/ios-engine-bridges.mjs'
import { Swift } from '../runtime/ios/swift.mjs'
import { spriteKitHostNames } from '../runtime/ios/spritekit.mjs'
import { views } from '../runtime/ios/views-wasm.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = resolve(root, 'blood/ios-engine-bridges')
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const generatedPath = resolve(root, 'runtime/wasm/ios-engine-bridges.mjs')
const generated = readFileSync(generatedPath, 'utf8')
const bridge = makeEngineBridges({})

test('ios-engine-bridges is a pure zero-unsafe zero-import --opt s Blood Wasm package', () => {
  for (const file of ['src/lib.blood', 'src/lib_tests.blood', 'package.blood', 'abi.json', 'blood-lint.json']) {
    assert.ok(existsSync(resolve(pkg, file)), `missing ${file}`)
  }
  assert.equal(abi.name, 'ios-engine-bridges')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.exports.length >= 35)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.match(manifest, /name:\s*"ios-engine-bridges"/)
  for (const text of [source, nativeTests]) {
    assert.doesNotMatch(text, /std\.Unsafe|\bUnsafe\b/, 'must stay zero-unsafe')
    assert.doesNotMatch(text, /\bextern\b/, 'must declare no host externs')
    assert.doesNotMatch(text, /\bstatic\b/, 'must not use static globals')
    assert.doesNotMatch(text, /\blet\s+mut\b/, 'Blood uses let, not let mut')
    assert.doesNotMatch(text, /needs\s*\{/, 'must not require host services')
  }
  assert.match(source, /^namespace ios_engine_bridges;/m)
  assert.ok((nativeTests.match(/^test "/gm) ?? []).length >= 5)

  assert.match(generated, /^\/\/ Generated from blood\/ios-engine-bridges\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module should embed base64 Wasm')
  const binary = Buffer.from(encoded[1], 'base64')
  const wasm = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(wasm).length, 0)
  assert.ok(binary.length > 0 && binary.length < 512 * 1024)
  const wasmExports = new Set(WebAssembly.Module.exports(wasm).filter(e => e.kind === 'function').map(e => e.name))
  for (const spec of abi.exports) assert.equal(wasmExports.has(spec.name), true, `missing Wasm export ${spec.name}`)
  assert.equal(bridge.blood, true)
  assert.equal(bridge.raw.memory instanceof WebAssembly.Memory, true)
  for (const spec of abi.exports) assert.equal(typeof bridge[spec.name], 'function', `missing API export ${spec.name}`)
})

test('SpriteKit metadata, bitmasks, geometry and classification helpers', () => {
  assert.equal(bridge.sprite_kind_id('SKSpriteNode'), 1)
  assert.equal(bridge.sprite_kind_id('SKLabelNode'), 2)
  assert.equal(bridge.sprite_kind_id('SKShapeNode'), 3)
  assert.equal(bridge.sprite_kind_id('SKScene'), 4)
  assert.equal(bridge.sprite_kind_id('SKEmitterNode'), 5)
  assert.equal(bridge.sprite_kind_id('SKNode'), 0)
  assert.equal(bridge.sprite_kind_id(''), 0)

  assert.equal(bridge.sprite_kind_name(0), '')
  assert.equal(bridge.sprite_kind_name(1), 'sprite')
  assert.equal(bridge.sprite_kind_name(2), 'label')
  assert.equal(bridge.sprite_kind_name(3), 'shape')
  assert.equal(bridge.sprite_kind_name(4), 'scene')
  assert.equal(bridge.sprite_kind_name(5), 'emitter')
  assert.equal(bridge.sprite_kind_name(9), '')
  assert.equal(bridge.sprite_alignment_name(0), 'center')
  assert.equal(bridge.sprite_alignment_name(1), 'left')
  assert.equal(bridge.sprite_alignment_name(2), 'right')
  assert.equal(bridge.sprite_alignment_name(3), '')
  assert.equal(bridge.sprite_shape_kind('rect'), 0)
  assert.equal(bridge.sprite_shape_kind('circle'), 1)
  assert.equal(bridge.sprite_shape_kind('edgeLoop'), 2)
  assert.equal(bridge.sprite_shape_kind('other'), 0)

  assert.equal(bridge.sprite_node_start(), 128)
  assert.equal(bridge.sprite_node_stride(), 32)
  assert.equal(bridge.sprite_body_start(), 16)
  assert.equal(bridge.sprite_body_size(), 25)
  assert.equal(bridge.sprite_contact_start(), 12816)
  assert.equal(bridge.sprite_joint_bodies(), 16)
  assert.equal(bridge.sprite_joint_body_size(), 12)
  assert.equal(bridge.sprite_joint_start(), 6400)
  assert.equal(bridge.sprite_joint_size(), 16)

  assert.equal(bridge.sprite_body_integration_flags(1, 0, 0, 1, 1), 7)
  assert.equal(bridge.sprite_body_integration_flags(1, 1, 0, 0, 1), 4)
  assert.equal(bridge.sprite_body_integration_flags(1, 0, 1, 1, 0), 2)
  assert.equal(bridge.sprite_body_integration_flags(0, 0, 0, 0, 0), 0)
  assert.equal(bridge.sprite_pack_flags(0, 1, 0, 0), 4)
  assert.equal(bridge.sprite_pack_flags(0, 1, 0, 1), 5)
  assert.equal(bridge.sprite_pack_flags(0, 0, 0, 2), 2)
  assert.equal(bridge.sprite_pack_flags(8, 1, 1, 1), 9)

  assert.equal(bridge.sprite_moment_of_inertia(2, 1, 10, 0, 0), 100)
  assert.equal(bridge.sprite_moment_of_inertia(12, 0, 0, 4, 4), 32)
  assert.equal(bridge.sprite_moment_of_inertia(0, 1, 0, 0, 0), 0.5)
  assert.ok(Math.abs(bridge.sprite_moment_of_inertia(1, 0, 0, 0, 0) - 1 / 6) < 1e-12)

  assert.deepEqual(JSON.parse(bridge.sprite_local_anchor(10, 20, 0, 13, 24)), { x: 3, y: 4 })
  const rotated = JSON.parse(bridge.sprite_local_anchor(0, 0, Math.PI / 2, 4, 0))
  assert.ok(Math.abs(rotated.x) < 1e-12)
  assert.ok(Math.abs(rotated.y + 4) < 1e-12)

  assert.deepEqual(JSON.parse(bridge.sprite_label_metrics(20, 0, 2, 4, 0)), {
    fontSize: 20, charWidth: 12, maxChars: 0, lineCount: 2, longest: 4,
    width: 48, height: 48, lineHeight: 24,
  })
  assert.deepEqual(JSON.parse(bridge.sprite_label_metrics(20, 30, 2, 4, 1)), {
    fontSize: 20, charWidth: 12, maxChars: 2, lineCount: 1, longest: 4,
    width: 30, height: 24, lineHeight: 24,
  })
  assert.deepEqual(JSON.parse(bridge.sprite_label_metrics(0, 0, 0, 0, 0)), {
    fontSize: 32, charWidth: 19.2, maxChars: 0, lineCount: 1, longest: 0,
    width: 32, height: 38.4, lineHeight: 38.4,
  })

  assert.equal(bridge.image_magic_kind(new Uint8Array([0x89, 0x50, 0x4e, 0x47])), 1)
  assert.equal(bridge.image_magic_kind(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), 2)
  assert.equal(bridge.image_magic_kind(new Uint8Array([0x47, 0x49, 0x46, 0x38])), 0)
  assert.equal(bridge.image_magic_kind(new Uint8Array([0x89, 0x50])), 0)
  assert.equal(bridge.jpeg_marker_kind(0xd9), 1)
  assert.equal(bridge.jpeg_marker_kind(0xda), 1)
  assert.equal(bridge.jpeg_marker_kind(0x01), 2)
  assert.equal(bridge.jpeg_marker_kind(0xd0), 2)
  assert.equal(bridge.jpeg_marker_kind(0xd8), 2)
  assert.equal(bridge.jpeg_marker_kind(0xe0), 0)
  assert.equal(bridge.jpeg_marker_is_sof(0xc0), true)
  assert.equal(bridge.jpeg_marker_is_sof(0xc4), false)
  assert.equal(bridge.jpeg_marker_is_sof(0xcf), true)

  assert.deepEqual(JSON.parse(bridge.css_color_rgba('#34C759')), [52, 199, 89, 1])
  assert.deepEqual(JSON.parse(bridge.css_color_rgba(' #ff0000 ')), [255, 0, 0, 1])
  assert.deepEqual(JSON.parse(bridge.css_color_rgba('rgb(255, 0, 0)')), [255, 0, 0, 1])
  assert.deepEqual(JSON.parse(bridge.css_color_rgba('RGBA( 128 , 64 , 32 , 0.5 )')), [128, 64, 32, 0.5])
  const alpha = JSON.parse(bridge.css_color_rgba('#aabbccdd'))
  assert.equal(alpha[0], 170)
  assert.equal(alpha[3], 221 / 255)
  for (const bad of ['', '#12345', '#abcd', '#gggggg', 'rgb(1,2)', 'rgb(1,2,3) trailing']) {
    assert.equal(bridge.css_color_rgba(bad), '', bad)
  }
})

test('Swift type classification, bitmask, geometry and runtime methods', () => {
  assert.equal(bridge.swift_integer_is_unsigned('Su'), true)
  assert.equal(bridge.swift_integer_is_unsigned('UInt64'), true)
  assert.equal(bridge.swift_integer_is_unsigned('s6UInt32'), true)
  assert.equal(bridge.swift_integer_is_unsigned('Si'), false)
  assert.equal(bridge.swift_integer_is_unsigned(''), false)
  assert.equal(bridge.swift_string_kind('SS'), 1)
  assert.equal(bridge.swift_string_kind('String'), 1)
  assert.equal(bridge.swift_string_kind('Ss'), 2)
  assert.equal(bridge.swift_string_kind('Substring'), 2)
  assert.equal(bridge.swift_string_kind('Si'), 0)
  assert.equal(bridge.swift_data_kind('Data'), 1)
  assert.equal(bridge.swift_data_kind('4DataV'), 1)
  assert.equal(bridge.swift_data_kind('CollectionOfOne'), 2)
  assert.equal(bridge.swift_data_kind('Array'), 0)

  assert.equal(bridge.swift_nominal_key('SwiftUI.Font<A,B>'), 'SwiftUI.Font')
  assert.equal(bridge.swift_nominal_key('Array<Int>'), 'Array')
  assert.equal(bridge.swift_nominal_key('Foo:Bar'), 'Foo')
  assert.equal(bridge.swift_nominal_key('Foo Bar'), 'Foo')
  assert.equal(bridge.swift_nominal_key('Simple'), 'Simple')
  assert.equal(bridge.swift_nominal_key(''), '')

  assert.equal(bridge.swift_symbol_category('_swift_allocateGenericValueMetadata'), 1)
  assert.equal(bridge.swift_symbol_category('_$sScA15unownedExecutorScevgTj'), 2)
  assert.equal(bridge.swift_symbol_category('_$ss6HasherV5_hash4seed_S2i_s6UInt64VtFZ'), 4)
  assert.equal(bridge.swift_symbol_category('_$sSS9repeating5countS2S_SitcfC'), 8)
  assert.equal(bridge.swift_symbol_category('_$ss22KeyedDecodingContainerV10codingPathSays9CodingKey_pGvg'), 16)
  assert.equal(bridge.swift_symbol_category('_$sSl5countSivgTj'), 32)
  assert.equal(bridge.swift_symbol_category('_$ss5ErrorPsE5_codeSivg'), 64)
  assert.equal(bridge.swift_symbol_category('_$ss13DecodingErrorO7ContextV10codingPath16debugDescription'), 80)
  assert.equal(bridge.swift_symbol_category('_$sSS10FoundationE19_bridgeToObjectiveC'), 136)
  assert.equal(bridge.swift_symbol_category('_$s7SwiftUI4ViewPAAE4body'), 0)
  assert.equal(bridge.swift_symbol_is_stdlib('_$sSS'), true)
  assert.equal(bridge.swift_symbol_is_stdlib('_$s7SwiftUI4ViewPAAE4body'), false)

  assert.equal(bridge.swift_tuple_alignment(1), 1)
  assert.equal(bridge.swift_tuple_alignment(2), 2)
  assert.equal(bridge.swift_tuple_alignment(3), 2)
  assert.equal(bridge.swift_tuple_alignment(4), 4)
  assert.equal(bridge.swift_tuple_alignment(8), 8)
  assert.equal(bridge.swift_tuple_alignment(16), 8)
  assert.equal(bridge.swift_align_up(0, 8), 0)
  assert.equal(bridge.swift_align_up(1, 8), 8)
  assert.equal(bridge.swift_align_up(9, 4), 12)
  assert.equal(bridge.swift_align_up(5, 1), 5)

  assert.equal(Swift.prototype.symbolCategory.call({}, '_$sSS9repeating5countS2S_SitcfC'), 8)
  assert.equal(Swift.prototype.isStdlibSymbol.call({}, '_$ss6HasherV5_hash4seed_S2i_s6UInt64VtFZ'), true)
  assert.equal(Swift.prototype.isStdlibSymbol.call({}, '_$s7SwiftUI4ViewPAAE4body'), false)
})

test('Views fixed-point, color, environment and field layout helpers', () => {
  assert.equal(bridge.view_fixed_unit(), 1048576)
  assert.equal(bridge.view_fixed_points(0), 0)
  assert.equal(bridge.view_fixed_points(1), 1048576)
  assert.equal(bridge.view_fixed_points(393.5), 412614656)
  assert.equal(bridge.view_fixed_points(-4), 0)
  assert.equal(bridge.view_fixed_points(1e20), 9007199254740990)
  assert.equal(bridge.view_fixed_points(NaN), 0)
  assert.equal(bridge.view_fixed_points(Infinity), 9007199254740990)
  assert.equal(bridge.view_fixed_points(-Infinity), 0)
  assert.equal(bridge.view_point_value(1048576), 1)
  assert.equal(bridge.view_point_value(524288), 0.5)
  assert.equal(bridge.view_point_value(0), 0)

  assert.equal(bridge.view_channel_clamp(-1), 0)
  assert.equal(bridge.view_channel_clamp(0.5), 0.5)
  assert.equal(bridge.view_channel_clamp(2), 1)
  assert.equal(bridge.view_channel_clamp(NaN), 0)
  assert.equal(bridge.view_color_unit(0.5), 500000000)
  assert.equal(bridge.view_color_unit(2), 1000000000)
  assert.equal(bridge.view_color_unit(-1), 0)
  assert.equal(bridge.view_color_unit(NaN), 0)
  assert.equal(bridge.view_color_byte(0.5), 128)
  assert.equal(bridge.view_color_byte(1), 255)
  assert.equal(bridge.view_color_byte(-1), 0)
  assert.equal(bridge.view_color_byte(NaN), 0)

  assert.equal(bridge.view_environment_kind('Sb', 0), 1)
  assert.equal(bridge.view_environment_kind('Si', 1), 1)
  assert.equal(bridge.view_environment_kind('SS', 0), 2)
  for (const spelling of ['[ColorScheme]', '[DynamicTypeSize]', '[ScenePhase]',
    '[UserInterfaceSizeClass]', '[LayoutDirection]']) {
    assert.equal(bridge.view_environment_kind(spelling, 0), 3, spelling)
  }
  assert.equal(bridge.view_environment_kind('Si', 0), 0)
  assert.equal(bridge.view_environment_kind('[Other]', 0), 0)

  assert.deepEqual(bridge.view_field_names('').split('\n'), [''])
  assert.deepEqual(bridge.view_field_names('a b').split('\n'), ['a', 'b'])
  assert.deepEqual(bridge.view_field_names('a  b ').split('\n'), ['a', '', 'b', ''])
  assert.equal(bridge.view_type_key_valid(''), true)
  assert.equal(bridge.view_type_key_valid('x'.repeat(32)), true)
  assert.equal(bridge.view_type_key_valid('x'.repeat(33)), false)
  assert.equal(bridge.view_effect_active(3, 1), true)
  assert.equal(bridge.view_effect_active(3, 2), true)
  assert.equal(bridge.view_effect_active(3, 4), false)
})

test('SpriteKit, Swift and Views adapters are wired to the Blood bridge', () => {
  const spriteSource = readFileSync(resolve(root, 'runtime/ios/spritekit.mjs'), 'utf8')
  const swiftSource = readFileSync(resolve(root, 'runtime/ios/swift.mjs'), 'utf8')
  const viewsSource = readFileSync(resolve(root, 'runtime/ios/views-wasm.mjs'), 'utf8')
  assert.match(spriteSource, /from '\.\.\/wasm\/ios-engine-bridges\.mjs'/)
  assert.match(swiftSource, /from '\.\.\/wasm\/ios-engine-bridges\.mjs'/)
  assert.match(viewsSource, /from '\.\.\/wasm\/ios-engine-bridges\.mjs'/)

  for (const name of [
    'sprite_kind_id', 'sprite_kind_name', 'sprite_alignment_name', 'sprite_shape_kind',
    'sprite_body_integration_flags', 'sprite_pack_flags', 'sprite_moment_of_inertia',
    'sprite_local_anchor', 'image_magic_kind', 'jpeg_marker_kind', 'jpeg_marker_is_sof',
    'css_color_rgba',
  ]) assert.match(spriteSource, new RegExp(`engine\\.${name}\\b`), `spritekit should use ${name}`)

  for (const name of [
    'swift_integer_is_unsigned', 'swift_string_kind', 'swift_data_kind',
    'swift_nominal_key', 'swift_symbol_category', 'swift_symbol_is_stdlib',
    'swift_tuple_alignment', 'swift_align_up',
  ]) assert.match(swiftSource, new RegExp(`engine\\.${name}\\b`), `swift should use ${name}`)

  for (const name of [
    'view_fixed_points', 'view_point_value', 'view_channel_clamp',
    'view_color_unit', 'view_color_byte', 'view_environment_kind',
    'view_field_names', 'view_type_key_valid', 'view_effect_active',
  ]) assert.match(viewsSource, new RegExp(`engine\\.${name}\\b`), `views-wasm should use ${name}`)

  assert.equal(spriteKitHostNames.has('SKView'), true)
  assert.equal(typeof views.layout_columns, 'function')
})
