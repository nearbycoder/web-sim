// Wave 3: pure-Blood ios-swiftui-bridge engine and its SwiftUI/Views wiring.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import makeBridge from '../runtime/wasm/ios-swiftui-bridge.mjs'
import { SwiftUI } from '../runtime/ios/swiftui.mjs'
import { Views } from '../runtime/ios/views.mjs'

const api = makeBridge()
const abi = JSON.parse(readFileSync(new URL('../blood/ios-swiftui-bridge/abi.json', import.meta.url), 'utf8'))
const source = readFileSync(new URL('../blood/ios-swiftui-bridge/src/lib.blood', import.meta.url), 'utf8')
const pkg = readFileSync(new URL('../blood/ios-swiftui-bridge/package.blood', import.meta.url), 'utf8')

test('ios-swiftui-bridge is pure Blood with zero host imports and generated Wasm wrapper', () => {
  assert.equal(abi.imports.length, 0)
  assert.equal(source.includes('std.Unsafe'), false)
  assert.equal(source.includes('needs {'), false)
  assert.equal(pkg.includes('ld_flags'), false)
  assert.equal(source.includes('namespace ios_swiftui_bridge;'), true)

  const generated = readFileSync(new URL('../runtime/wasm/ios-swiftui-bridge.mjs', import.meta.url), 'utf8')
  assert.match(generated, /Generated from blood\/ios-swiftui-bridge\//)
  assert.match(generated, /bloodModule\(/)

  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded)
  const wasm = new WebAssembly.Module(Buffer.from(encoded[1], 'base64'))
  assert.equal(WebAssembly.Module.imports(wasm).length, 0)
  const names = new Set(WebAssembly.Module.exports(wasm).map(entry => entry.name))
  for (const spec of abi.exports) assert.equal(names.has(spec.name), true, spec.name)
  assert.equal(api.blood, true)
  assert.ok(api.raw)
})

test('view-node normalization and structural identity hashing', () => {
  assert.equal(api.normalize_view_kind('  BUTTON '), 'button')
  assert.equal(api.normalize_view_kind('secure_text_field'), 'field')
  assert.equal(api.normalize_view_kind('VStack'), 'container')
  assert.equal(api.normalize_view_kind('Switch'), 'toggle')
  assert.equal(api.normalize_view_kind('DatePicker'), 'datepicker')

  assert.equal(api.normalize_node_label('  Hello \t  world \n '), 'Hello world')
  assert.deepEqual(JSON.parse(api.normalize_node(' Button ', ' Retry ', ' go ')), {
    kind: 'button', label: 'Retry', identifier: 'go',
  })
  assert.deepEqual(JSON.parse(api.normalize_view_node('secure_text_field', 'Email', 'email')), {
    kind: 'field', label: 'Email', identifier: 'email',
  })
  assert.equal(api.node_identity(' Button ', ' Retry ', ' go '), 'button|Retry|go')

  assert.equal(api.structural_hash(''), api.structural_hash(''))
  assert.equal(api.identity_hash('hello'), api.structural_hash('hello'))
  assert.notEqual(api.structural_hash('hello'), api.structural_hash('hell'))
  assert.equal(api.structural_hash_hex('hello'), 'a430d84680aabd0b')
  assert.equal(api.structural_hash_seed(1, 'a'), api.structural_hash_seed(1, 'a'))
  assert.notEqual(api.structural_hash_seed(1, 'a'), api.structural_hash_seed(7, 'xyz'))
  assert.equal(api.hash_combine(1, 2), api.hash_combine(1, 2))
  assert.notEqual(api.hash_combine(0, 0), api.hash_combine(100, 100))
  assert.equal(api.view_identity('  Row ', ' item ', 7), 'Row#item@7')
  assert.equal(api.structural_identity('Row', '', 0), 'Row#0')
  assert.equal(api.view_identity('', '', 3), 'View#3')
  assert.equal(api.view_identity_hex('Row', 'item', 7), 'ee7090b9fcc2b986')
  assert.equal(api.view_identity_hash('Row', 'item', 7), api.view_identity_hash('Row', 'item', 7))
  assert.notEqual(api.view_identity_hash('Row', 'item', 7), api.view_identity_hash('Row', 'item', 8))
  assert.equal(api.view_node_hash('button', 'Retry', 'go'), api.view_node_hash('Button', ' Retry ', ' go '))
})

test('modifier, color, edge-insets and frame geometry resolution', () => {
  assert.equal(api.normalize_modifier_name('foregroundColor'), 'foregroundStyle')
  assert.equal(api.normalize_modifier_name('  .padding '), 'padding')
  assert.equal(api.normalize_modifier_name('accessibility_identifier'), 'accessibilityIdentifier')
  assert.equal(api.normalize_modifier_name('someCustomModifier'), 'somecustommodifier')

  assert.equal(api.modifier_flags('padding'), 1)
  assert.equal(api.modifier_flags('foregroundColor'), 2)
  assert.equal(api.modifier_flags('accessibilityLabel'), 4)
  assert.equal(api.modifier_flags('buttonStyle'), 8)
  assert.equal(api.modifier_flags('sheet'), 16)
  assert.equal(api.modifier_flags('animation'), 32)
  assert.equal(api.modifier_flags('lineLimit'), 64)
  assert.equal(api.modifier_flags('environment'), 128)
  assert.equal(api.modifier_flags('unknownModifier'), 0)
  assert.equal(api.modifier_is_visual('foregroundColor'), true)
  assert.equal(api.modifier_is_layout('frame'), true)
  assert.equal(api.modifier_is_accessibility('accessibilityHint'), true)
  assert.equal(api.modifier_is_presentation('confirmationDialog'), true)

  assert.equal(api.resolve_padding(8, 100), 8)
  assert.equal(api.resolve_padding(12, 10), 10)
  assert.equal(api.resolve_padding(-4, 100), 0)
  assert.equal(api.resolve_opacity(-1), 0)
  assert.equal(api.resolve_opacity(2), 1)
  assert.equal(api.resolve_corner_radius(80, 100, 40), 20)
  assert.equal(api.resolve_modifier_value('opacity', 1.5, 100, 100), 1)
  assert.deepEqual(JSON.parse(api.resolve_modifier('opacity', false, 2, 100, 100)), {
    name: 'opacity', enabled: false, value: 1, flags: 2,
  })

  assert.equal(api.resolve_color(' #34C759 '), '#34c759')
  assert.equal(api.resolve_color('#abc'), '#aabbcc')
  assert.equal(api.resolve_color('#abcd'), '#aabbccdd')
  assert.equal(api.resolve_color('red'), '#ff0000')
  assert.equal(api.resolve_color('rebeccapurple'), '#663399')
  assert.equal(api.resolve_color('rgb(255, 0, 0)'), 'rgba(255,0,0,1)')
  assert.equal(api.resolve_color('rgba(128, 128, 128, 0.8)'), 'rgba(128,128,128,0.8)')
  assert.equal(api.resolve_color('hsl(120, 100%, 50%)'), '#00ff00')
  assert.equal(api.resolve_color('transparent'), 'transparent')
  assert.equal(api.resolve_color('primary'), 'primary')
  assert.equal(api.resolve_color('not-a-color'), 'not-a-color')
  assert.equal(api.normalize_color('red'), '#ff0000')
  assert.equal(api.color_valid('#34c759'), true)
  assert.equal(api.color_valid('nope'), false)
  assert.equal(api.color_opacity('#ff0000', 0.5), 'rgba(255,0,0,0.5)')

  assert.deepEqual(JSON.parse(api.edge_insets_uniform(8)), { top: 8, right: 8, bottom: 8, left: 8 })
  assert.deepEqual(JSON.parse(api.resolve_edge_insets(1, -2, 3, 4)), { top: 1, right: 0, bottom: 3, left: 4 })
  assert.deepEqual(JSON.parse(api.edge_insets_axis(10, 4)), { top: 4, right: 10, bottom: 4, left: 10 })
  assert.deepEqual(JSON.parse(api.parse_edge_insets('1, 2, 3')), { top: 1, right: 2, bottom: 3, left: 2 })
  assert.deepEqual(JSON.parse(api.parse_edge_insets('1 2 3 4')), { top: 1, right: 2, bottom: 3, left: 4 })
  assert.deepEqual(JSON.parse(api.inset_rect(10, 20, 100, 50, 5, 10, 5, 20)), {
    x: 30, y: 25, width: 70, height: 40,
  })
  assert.equal(api.inset_contains(10, 20, 100, 50, 5, 10, 5, 20, 30, 25), true)
  assert.equal(api.inset_contains(10, 20, 100, 50, 5, 10, 5, 20, 29, 25), false)

  assert.equal(api.frame_length(300, 120, 40, 200), 120)
  assert.equal(api.frame_length(300, 0, 40, 200), 40)
  assert.equal(api.frame_length(300, 240, 40, 200), 200)
  assert.equal(api.frame_length(300, -1, 0, 200), 200)
  assert.equal(api.resolve_frame_width(300, 120, 40, 200), 120)
  assert.equal(api.resolve_frame_height(300, 0, 40, 200), 40)
  assert.deepEqual(JSON.parse(api.resolve_frame_size(393, 852, 0, 0, 44, 44, 320, 600)), {
    width: 44, height: 44,
  })
  assert.deepEqual(JSON.parse(api.resolve_frame(393, 852, 120, 480, 44, 44, 320, 600)), {
    width: 120, height: 480,
  })
  assert.equal(api.frame_origin(300, 100, 0), 0)
  assert.equal(api.frame_origin(300, 100, 1), 100)
  assert.equal(api.frame_origin(300, 100, 2), 200)
  assert.equal(api.frame_contains(10, 20, 100, 50, 109, 69), true)
  assert.equal(api.frame_contains(10, 20, 100, 50, 110, 40), false)
})

test('accessibility tree, summary and hit helpers', () => {
  const records = [
    'button\tRetry\t\tgo\t2\t10\t20\t80\t30',
    'group\t\t\t\t0\t0\t0\t100\t100',
    'text\tHello\t\thello\t0\t2\t4\t50\t20',
    'button\tHidden\t\t\t9\t300\t300\t10\t10',
    'image\tphoto\t\timg\t32\t200\t10\t40\t40',
  ].join('\n')
  assert.equal(api.accessibility_role('secure_text_field'), 'textField')
  assert.equal(api.accessibility_label('button', ' Save ', ' Save changes ', 'save'), 'Save changes')
  assert.equal(api.accessibility_label('button', ' Save ', '', 'save'), 'Save')
  assert.equal(api.accessibility_label('image', '', '', ''), 'Image')
  assert.equal(api.accessibility_traits('button', 0), 1)
  assert.equal(api.accessibility_traits('button', 2), 3)
  assert.equal(api.accessibility_traits('button', 4), 5)
  assert.equal(api.accessibility_traits('button', 8), 9)
  assert.equal(api.accessibility_is_element('button', 16), true)
  assert.equal(api.accessibility_is_element('group', 0), false)
  assert.equal(api.accessibility_is_element('button', 24), false)
  assert.equal(api.accessibility_order('heading'), 0)
  assert.equal(api.accessibility_order('group'), 5)
  assert.deepEqual(JSON.parse(api.accessibility_token('button', ' Retry ', '', 'retry', 0)), {
    role: 'button', label: 'Retry', value: '', identifier: 'retry', traits: 1, hidden: false,
  })

  assert.deepEqual(JSON.parse(api.accessibility_tree(records)), [
    { role: 'button', label: 'Retry', value: '', identifier: 'go', traits: 3, hidden: false, frame: [10, 20, 80, 30] },
    { role: 'text', label: 'Hello', value: '', identifier: 'hello', traits: 2048, hidden: false, frame: [2, 4, 50, 20] },
    { role: 'image', label: 'photo', value: '', identifier: 'img', traits: 32, hidden: false, frame: [200, 10, 40, 40] },
  ])
  assert.equal(JSON.parse(api.accessibility_tree_all(records)).length, 5)
  assert.deepEqual(JSON.parse(api.accessibility_summary(records)), {
    total: 5, accessible: 3, hidden: 1, buttons: 1, fields: 0, images: 1, headings: 0, links: 0, texts: 1,
  })
  assert.equal(api.accessibility_hit(records, 20, 25), 'Retry')
  assert.equal(api.accessibility_hit(records, 205, 20), 'photo')
  assert.equal(api.accessibility_hit(records, 305, 305), '')
  assert.equal(api.accessibility_hit(records, 500, 500), '')
})

test('Views and SwiftUI expose the bridge helpers and normalize created nodes/colors', () => {
  const view = Object.create(Views.prototype)
  view.objects = new Map()
  view.objects.set(1, {})
  view.colors = []
  view.options = {}
  view.page = { elements: [] }
  view.object = (kind, value) => {
    const ref = view.objects.size + 1
    view.objects.set(ref, { kind, value })
    return ref
  }
  const ref = view.element('  Button ', { text: 'Retry' })
  assert.equal(view.objects.get(ref).kind, 'button')
  assert.equal(view.page.elements[0].kind, 'button')
  const color = view.color(' #34C759 ')
  assert.equal(view.objects.get(color).value, '#34c759')
  assert.equal(view.resolveColorValue('rebeccapurple'), '#663399')
  assert.equal(view.normalizeViewKind('secure_text_field'), 'field')
  assert.deepEqual(view.normalizeViewNode(' Button ', ' Retry ', ' go '), {
    kind: 'button', label: 'Retry', identifier: 'go',
  })
  assert.equal(view.structuralIdentity('  Row ', ' item ', 7), 'Row#item@7')
  assert.equal(view.structuralHash('hello'), 'a430d84680aabd0b')
  assert.equal(view.viewIdentityHash('Row', 'item', 7), 'ee7090b9fcc2b986')
  assert.equal(view.modifierName('foregroundColor'), 'foregroundStyle')
  assert.equal(view.modifierFlags('foregroundColor'), 2)
  assert.equal(view.resolveModifierValue('opacity', 2, 10, 10), 1)
  assert.deepEqual(view.modifierDescriptor('opacity', false, 2, 10, 10), {
    name: 'opacity', enabled: false, value: 1, flags: 2,
  })
  assert.equal(view.colorOpacity('#ff0000', 0.5), 'rgba(255,0,0,0.5)')
  assert.deepEqual(view.resolveEdgeInsets(1, -2, 3, 4), { top: 1, right: 0, bottom: 3, left: 4 })
  assert.deepEqual(view.parseEdgeInsets('1, 2, 3'), { top: 1, right: 2, bottom: 3, left: 2 })
  assert.deepEqual(view.insetRect(10, 20, 100, 50, 5, 10, 5, 20), { x: 30, y: 25, width: 70, height: 40 })
  assert.deepEqual(view.resolveFrame(393, 852, 0, 0, 44, 44, 320, 600), { width: 44, height: 44 })
  assert.equal(view.frameOrigin(300, 100, 1), 100)
  assert.equal(view.accessibilityRole('secure_text_field'), 'textField')
  assert.equal(view.accessibilityLabel('button', ' Save ', ' Save changes ', 'save'), 'Save changes')
  assert.equal(view.accessibilityTraits('button', true, false, false), 3)
  assert.equal(view.accessibilityIsElement('button', false, true), true)
  assert.equal(view.accessibilityOrder('heading'), 0)
  assert.deepEqual(view.accessibilityToken('button', ' Retry ', '', 'retry', false), {
    role: 'button', label: 'Retry', value: '', identifier: 'retry', traits: 1, hidden: false,
  })

  view.tree = [{
    type: 'Body',
    elements: [
      { kind: 'button', text: 'Retry', identifier: 'go', selected: true, x: 10, y: 20, width: 80, height: 30 },
      { kind: 'text', text: 'Hello', identifier: 'hello', x: 2, y: 4, width: 50, height: 20 },
      { kind: 'group', children: [
        { kind: 'image', label: 'photo', identifier: 'img', x: 200, y: 10, width: 40, height: 40 },
        { kind: 'button', text: 'Hidden', hidden: true, x: 300, y: 300, width: 10, height: 10 },
      ] },
    ],
  }]
  assert.deepEqual(view.accessibilityTree(), [
    { role: 'button', label: 'Retry', value: '', identifier: 'go', traits: 3, hidden: false, frame: [10, 20, 80, 30] },
    { role: 'text', label: 'Hello', value: '', identifier: 'hello', traits: 2048, hidden: false, frame: [2, 4, 50, 20] },
    { role: 'image', label: 'photo', value: '', identifier: 'img', traits: 32, hidden: false, frame: [200, 10, 40, 40] },
  ])
  assert.equal(view.accessibilityTree(undefined, { includeHidden: true }).length, 5)
  assert.deepEqual(view.accessibilitySummary(), {
    total: 5, accessible: 3, hidden: 1, buttons: 1, fields: 0, images: 1, headings: 0, links: 0, texts: 1,
  })
  assert.equal(view.accessibilityHit(view.tree, 20, 25), 'Retry')
  assert.equal(view.accessibilityHit(view.tree, 305, 305), '')

  const swift = Object.create(SwiftUI.prototype)
  assert.equal(swift.viewIdentity('  Row ', ' item ', 7), 'Row#item@7')
  assert.equal(swift.viewIdentityHash('Row', 'item', 7), 'ee7090b9fcc2b986')
  assert.equal(swift.structuralHash('hello'), 'a430d84680aabd0b')
  assert.deepEqual(swift.normalizeViewNode(' Button ', ' Retry ', ' go '), {
    kind: 'button', label: 'Retry', identifier: 'go',
  })
  assert.equal(swift.resolveColorCSS('rebeccapurple'), '#663399')
  assert.equal(swift.resolveColorCSS('#ff0000', 0.5), 'rgba(255,0,0,0.5)')
  assert.deepEqual(swift.resolveModifierDescriptor('opacity', false, 2, 10, 10), {
    name: 'opacity', enabled: false, value: 1, flags: 2,
  })
  assert.deepEqual(swift.resolveFrameGeometry(393, 852, 120, 480, 44, 44, 320, 600), {
    width: 120, height: 480,
  })
  assert.deepEqual(swift.resolveInsets(1, -2, 3, 4), { top: 1, right: 0, bottom: 3, left: 4 })
  assert.equal(swift.accessibilityRole('secure_text_field'), 'textField')
  swift.tree = view.tree
  assert.equal(swift.accessibilityTree().length, 3)
  assert.equal(swift.accessibilitySummary().accessible, 3)
})
