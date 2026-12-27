import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeActivityCore from '../runtime/wasm/ios-activity-core.mjs'
import {
  activityMessage,
  classifyActivityItem,
  classifyActivityItems,
  filterExcludedActivityTypes,
  normalizeExcludedActivityTypes,
} from '../runtime/ios/activity.mjs'
import {
  Alerts,
  formatAlertPresentation,
  formatSharePresentation,
  normalizeSharePayload,
  orderAlertActions,
  validatePreferredAction,
} from '../runtime/ios/alerts.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const core = makeActivityCore({})

test('ios-activity-core is a pure zero-unsafe, zero-import Blood Wasm package', () => {
  const source = readFileSync(resolve(root, 'blood/ios-activity-core/src/lib.blood'), 'utf8')
  const manifest = readFileSync(resolve(root, 'blood/ios-activity-core/package.blood'), 'utf8')
  const abi = JSON.parse(readFileSync(resolve(root, 'blood/ios-activity-core/abi.json'), 'utf8'))
  const generated = readFileSync(resolve(root, 'runtime/wasm/ios-activity-core.mjs'), 'utf8')

  assert.ok(existsSync(resolve(root, 'blood/ios-activity-core/src/lib_tests.blood')))
  assert.equal(abi.name, 'ios-activity-core')
  assert.deepEqual(abi.imports, [])
  assert.ok(!/std\.Unsafe/.test(source), 'core must not use std.Unsafe')
  assert.ok(!/\bextern\b/.test(source), 'core must not declare host externs')
  assert.ok(!/\bneeds\s*\{/.test(source), 'core must have no host service needs')
  assert.ok(!/\blet\s+mut\b/.test(source), 'Blood code must use let, not let mut')
  assert.ok(!/ld_flags/.test(manifest), 'pure Wasm package must not declare ld_flags')
  assert.match(generated, /Generated from blood\/ios-activity-core\//)
  assert.match(generated, /bloodModule\(/)

  const encoded = generated.match(/bloodModule\('([^']+)'/)[1]
  const wasmModule = new WebAssembly.Module(Buffer.from(encoded, 'base64'))
  assert.deepEqual(WebAssembly.Module.imports(wasmModule), [])
  assert.equal(core.blood, true)
  assert.ok(core.raw && typeof core.raw === 'object')
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing export ${spec.name}`)
  }
})

test('activity item classification and excluded activity filtering', () => {
  assert.equal(core.classify_activity_item('NSString', 'hello'), 1)
  assert.equal(core.activity_item_class('NSURL', ''), 2)
  assert.equal(core.classify_activity_item('UIImage', ''), 3)
  assert.equal(core.classify_activity_item('NSData', ''), 4)
  assert.equal(core.classify_activity_item('PDFDocument', ''), 5)
  assert.equal(core.classify_activity_item('AVAudioPlayerItem', ''), 6)
  assert.equal(core.classify_activity_item('AVMovie', ''), 7)
  assert.equal(core.classify_activity_item('NSArray', ''), 0)
  assert.equal(core.classify_activity_item('', 'https://example.invalid/share'), 2)
  assert.equal(core.classify_activity_item('', 'mailto:person@example.invalid'), 2)
  assert.equal(core.classify_activity_item('', 'plain text'), 1)
  assert.equal(core.classify_activity_item('', ''), 0)
  assert.equal(core.activity_item_class_name(3), 'image')
  assert.equal(core.activity_item_kind_name('NSURL', ''), 'url')

  assert.deepEqual(JSON.parse(core.classify_activity_items(JSON.stringify([
    { kind: 'NSString', value: 'hello' },
    { kind: 'NSURL', value: 'https://example.invalid' },
    'https://example.invalid/fallback',
    { kind: 'UIImage' },
  ]))).map(item => [item.index, item.kind, item.category, item.label]), [
    [0, 'NSString', 1, 'text'],
    [1, 'NSURL', 2, 'url'],
    [2, '', 2, 'url'],
    [3, 'UIImage', 3, 'image'],
  ])

  assert.deepEqual(JSON.parse(core.normalize_excluded_activity_types(
    JSON.stringify([' Print ', 'Mail', 'print', '', 'Mail'])
  )), ['Print', 'Mail'])
  assert.deepEqual(JSON.parse(core.filter_excluded_activities(
    JSON.stringify(['com.apple.UIKit.activity.Print', 'com.apple.UIKit.activity.Mail',
      'com.apple.UIKit.activity.CopyToPasteboard', 'com.apple.UIKit.activity.Mail']),
    JSON.stringify(['com.apple.uikit.activity.mail', 'com.apple.UIKit.activity.Missing'])
  )), ['com.apple.UIKit.activity.Print', 'com.apple.UIKit.activity.CopyToPasteboard'])
  assert.equal(core.activity_type_excluded('com.apple.UIKit.activity.Print',
    JSON.stringify(['com.apple.UIKit.activity.print'])), true)
  assert.equal(core.activity_type_excluded('com.apple.UIKit.activity.Mail',
    JSON.stringify(['com.apple.UIKit.activity.print'])), false)
})

test('share payload normalization keeps private previews and Unicode lengths', () => {
  assert.equal(core.utf16_units('abc'), 3)
  assert.equal(core.utf16_units('A😀B'), 4)
  assert.equal(core.utf16_units('👋'), 2)
  assert.equal(core.share_origin('https://EXAMPLE.COM:443/a?x=1#frag'), 'https://example.com')
  assert.equal(core.share_origin('http://example.com:8080/x'), 'http://example.com:8080')
  assert.equal(core.share_origin('http://user:pw@example.com/a'), 'http://example.com')
  assert.equal(core.share_origin('mailto:person@example.invalid'), '')
  assert.equal(core.share_origin('https://[::1]:8443/a'), 'https://[::1]:8443')

  assert.equal(core.share_preview_message('https://example.invalid/a/private?q=1', true),
    'https://example.invalid')
  assert.equal(core.format_share_message('mailto:person@example.invalid', true), 'Link')
  assert.equal(core.share_preview_message('👋👋', false), 'Text (4 characters)')
  assert.equal(core.share_preview_message('Example', false), 'Text (7 characters)')

  assert.deepEqual(JSON.parse(core.normalize_share_payload(JSON.stringify({
    value: 'https://EXAMPLE.COM:443/a?b', link: true,
  }))), {
    value: 'https://EXAMPLE.COM:443/a?b',
    link: true,
    kind: 'link',
    message: 'https://example.com',
    length: 27,
    origin: 'https://example.com',
  })
  assert.deepEqual(JSON.parse(core.normalize_share(JSON.stringify({ value: null }))), {
    value: '', link: false, kind: 'empty', message: 'Text (0 characters)', length: 0, origin: '',
  })
  assert.deepEqual(JSON.parse(core.normalize_share_payload('"plain"')), {
    value: 'plain', link: false, kind: 'text', message: 'Text (5 characters)', length: 5, origin: '',
  })
  const large = '👋'.repeat(40000)
  const normalized = JSON.parse(core.normalize_share_payload(JSON.stringify({ value: large, link: false })))
  assert.equal(normalized.length, 80000)
  assert.equal(normalized.message, 'Text (80000 characters)')
  assert.equal(normalized.value, large)
  assert.deepEqual(JSON.parse(core.format_share_presentation(JSON.stringify({ value: 'Example' }))), {
    title: 'Share',
    value: 'Example',
    link: false,
    kind: 'text',
    message: 'Text (7 characters)',
    length: 7,
    origin: '',
    copyLabel: 'Copy',
    cancelLabel: 'Cancel',
  })
})

test('button role ordering, defaults and preferred-action validation', () => {
  assert.equal(core.normalize_button_role(' Destructive '), 'destructive')
  assert.equal(core.normalize_button_role('CANCEL'), 'cancel')
  assert.equal(core.normalize_button_role(''), 'default')
  assert.equal(core.uikit_alert_action_role(1), 'cancel')
  assert.equal(core.uikit_alert_action_role(2), 'destructive')
  assert.equal(core.swiftui_button_role(1), 'destructive')
  assert.equal(core.swiftui_button_role(2), 'cancel')
  assert.equal(core.button_role_rank('destructive'), 0)
  assert.equal(core.button_role_rank('default'), 1)
  assert.equal(core.button_role_rank('cancel'), 2)

  const ordered = JSON.parse(core.order_alert_actions(JSON.stringify([
    { role: 'cancel', title: 'Cancel' },
    { role: 'default', title: 'Save' },
    { role: 'destructive', title: 'Delete' },
    { title: 'Later' },
  ])))
  assert.deepEqual(ordered.map(item => [item.index, item.role, item.title]), [
    [2, 'destructive', 'Delete'],
    [1, 'default', 'Save'],
    [3, 'default', 'Later'],
    [0, 'cancel', 'Cancel'],
  ])
  assert.deepEqual(JSON.parse(core.order_action_sheet_buttons(JSON.stringify([
    { role: 'cancel', title: 'Cancel' },
    { role: 'destructive', title: 'Delete' },
  ]))).map(item => item.title), ['Delete', 'Cancel'])
  assert.deepEqual(JSON.parse(core.order_button_roles(JSON.stringify([
    'cancel', 'default', 'destructive', 'default',
  ]))), ['destructive', 'default', 'cancel'])

  assert.equal(core.alert_default_label(true, false, true, false), 'Cancel')
  assert.equal(core.alert_default_label(true, false, true, true), '')
  assert.equal(core.alert_default(false, true, false, false), 'OK')
  assert.equal(core.alert_default(false, false, false, false), '')
  assert.deepEqual(JSON.parse(core.alert_role_flags(JSON.stringify([
    { role: 'destructive' }, { role: 'cancel' },
  ]), true)), {
    hasDestructive: true,
    hasCancel: true,
    hasDefault: false,
    hasDisabled: false,
    count: 2,
    defaultLabel: '',
  })

  const actions = [
    { title: 'Save', role: 'default' },
    { title: 'Delete', role: 'destructive', disabled: true },
    { title: 'Cancel', role: 'cancel' },
  ]
  assert.deepEqual(JSON.parse(core.validate_preferred_action(JSON.stringify(actions), 0)), {
    valid: true, index: 0, requested: 0, role: 'default', title: 'Save', reason: 'ok', hasPreferred: true,
  })
  assert.deepEqual(JSON.parse(core.validate_preferred_action(JSON.stringify(actions), 1)), {
    valid: false, index: 1, requested: 1, role: 'destructive', title: 'Delete', reason: 'disabled',
    hasPreferred: true,
  })
  assert.deepEqual(JSON.parse(core.validate_preferred_action(JSON.stringify(actions), 2)), {
    valid: false, index: 2, requested: 2, role: 'cancel', title: 'Cancel', reason: 'cancel_role',
    hasPreferred: true,
  })
  assert.deepEqual(JSON.parse(core.validate_preferred_action(JSON.stringify(actions), 9)), {
    valid: false, index: -1, requested: 9, role: '', title: '', reason: 'out_of_range', hasPreferred: true,
  })
  assert.deepEqual(JSON.parse(core.validate_preferred_action(JSON.stringify(actions), -1)), {
    valid: true, index: -1, requested: -1, role: '', title: '', reason: 'none', hasPreferred: false,
  })
  assert.deepEqual(JSON.parse(core.validate_preferred_action_ref(JSON.stringify(actions), '"save"')), {
    valid: true, index: 0, requested: -1, role: 'default', title: 'Save', reason: 'ok', hasPreferred: true,
  })
  assert.deepEqual(JSON.parse(core.validate_preferred_action_ref(JSON.stringify(actions), '"missing"')), {
    valid: false, index: -1, requested: -1, role: '', title: 'missing', reason: 'not_found',
    hasPreferred: true,
  })
  assert.equal(core.preferred_action_valid(JSON.stringify(actions), 0), true)
  assert.equal(core.preferred_action_valid(JSON.stringify(actions), 1), false)
  assert.equal(core.preferred_action_valid(JSON.stringify(actions), 2), false)
  assert.equal(core.preferred_action_index(JSON.stringify([
    { role: 'cancel' }, { role: 'default' },
  ]), 0), 1)
  assert.equal(core.preferred_action_index(JSON.stringify([
    { role: 'cancel' }, { role: 'default', disabled: true },
  ]), 0), -1)
})

test('alert and activity presentation formatting', () => {
  const alert = JSON.parse(core.format_alert_presentation(JSON.stringify({
    kind: 'dialog',
    title: 'T',
    message: 'M',
    elements: [
      { kind: 'button', role: 'cancel', title: 'Cancel' },
      { kind: 'button', role: 'destructive', title: 'Delete' },
    ],
  })))
  assert.equal(alert.kind, 'dialog')
  assert.equal(alert.title, 'T')
  assert.equal(alert.message, 'M')
  assert.deepEqual(alert.elements.map(item => [item.role, item.title]), [
    ['destructive', 'Delete'],
    ['cancel', 'Cancel'],
  ])
  assert.deepEqual(alert.buttons, alert.elements)
  assert.equal(alert.defaultLabel, '')
  assert.equal(alert.hasDestructive, true)
  assert.equal(alert.hasCancel, true)
  assert.equal(alert.hasDefault, false)

  const empty = JSON.parse(core.format_presentation(JSON.stringify({ kind: 'alert', elements: [] })))
  assert.equal(empty.title, 'Alert')
  assert.equal(empty.defaultLabel, 'OK')
  assert.equal(empty.buttonCount, 0)

  const activity = JSON.parse(core.format_activity_presentation(JSON.stringify({
    items: [{ kind: 'NSString', value: 'hi' }],
    candidates: ['Print', 'Mail', 'Mail'],
    excluded: ['print'],
  })))
  assert.deepEqual(activity, {
    items: [{ index: 0, kind: 'NSString', category: 1, label: 'text', supported: true }],
    activities: ['Mail'],
    excluded: ['print'],
  })
  assert.deepEqual(JSON.parse(core.activity_presentation('{}')), {
    items: [], activities: [], excluded: [],
  })
})

test('runtime activity and alert modules delegate to the Blood core', () => {
  assert.equal(classifyActivityItem('NSURL', ''), 2)
  assert.deepEqual(classifyActivityItems([{ kind: 'NSString', value: 'a' }]),
    [{ index: 0, kind: 'NSString', category: 1, label: 'text', supported: true }])
  assert.deepEqual(normalizeExcludedActivityTypes([' A ', 'a', '', 'B']), ['A', 'B'])
  assert.deepEqual(filterExcludedActivityTypes(['Print', 'Mail', 'Mail'], ['mail']), ['Print'])

  assert.deepEqual(normalizeSharePayload({
    share: 'https://example.invalid/private/path?q=1#frag', link: true,
  }), {
    value: 'https://example.invalid/private/path?q=1#frag',
    link: true,
    kind: 'link',
    message: 'https://example.invalid',
    length: 45,
    origin: 'https://example.invalid',
  })
  assert.deepEqual(normalizeSharePayload({ share: 'Example' }), {
    value: 'Example', link: false, kind: 'text', message: 'Text (7 characters)', length: 7, origin: '',
  })
  assert.equal(formatSharePresentation({ share: 'Example' }).title, 'Share')
  assert.equal(formatSharePresentation({ share: 'https://example.invalid/a', link: true }).message,
    'https://example.invalid')

  const cancel = { kind: 'button', role: 'cancel', text: 'Cancel', action: 3 }
  const save = { kind: 'button', role: 'default', text: 'Save', action: 2 }
  const remove = { kind: 'button', role: 'destructive', text: 'Delete', action: 1 }
  assert.deepEqual(orderAlertActions([cancel, save, remove]), [remove, save, cancel])

  assert.equal(validatePreferredAction([save, cancel], 0).valid, true)
  assert.equal(validatePreferredAction([save, cancel], 1).reason, 'cancel_role')
  assert.equal(validatePreferredAction([save, cancel], 'save').index, 0)
  assert.equal(validatePreferredAction([save, cancel], undefined).reason, 'none')

  const presented = formatAlertPresentation({
    kind: 'dialog', title: 'T', message: 'M', elements: [cancel, remove],
  })
  assert.equal(presented.kind, 'dialog')
  assert.equal(presented.title, 'T')
  assert.deepEqual(presented.elements.map(item => item.title), ['Delete', 'Cancel'])

  const guest = Object.create(Alerts.prototype)
  guest.page = { type: 'Test', elements: [] }
  guest.resultBuffer = () => 0
  guest.call = () => {
    guest.page.elements.push(cancel, save, remove)
  }
  assert.deepEqual(guest.alertBuilder(1, 2, 3).map(element => element.text),
    ['Delete', 'Save', 'Cancel'])
  assert.equal(guest.page.type, 'Test')
  assert.deepEqual(guest.orderAlertButtons([cancel, save, remove]), [remove, save, cancel])
  assert.equal(guest.preferredActionValidation([save, cancel], 1).reason, 'cancel_role')
  assert.equal(guest.formatPresentation({ kind: 'alert', elements: [] }).title, 'Alert')
})

test('activityMessage classifies items and filters excluded activity refs', () => {
  const objects = new Map()
  const add = (name, value) => {
    const id = 100 + objects.size
    objects.set(id, { name, value })
    return id
  }
  const text = add('NSString', 'Share text')
  const url = add('NSURL', 'https://example.invalid')
  const items = add('NSArray', [text, url])
  const controller = add('UIActivityViewController', undefined)
  const excludedNames = [
    add('NSString', ' com.apple.UIKit.activity.Print '),
    add('NSString', 'com.apple.UIKit.activity.Mail'),
    add('NSString', 'com.apple.UIKit.activity.print'),
  ]
  const excluded = add('NSArray', excludedNames)
  let registers = []
  const guest = {
    objects,
    x: index => registers[index] ?? 0,
    ret: () => {},
    object: (name, value) => add(name, value),
  }

  registers = [controller, 0, items, 0]
  assert.equal(activityMessage(guest, controller, 'UIActivityViewController',
    'initWithActivityItems:applicationActivities:'), true)
  const record = objects.get(controller).value
  assert.equal(record.activityItems.length, 2)
  assert.deepEqual(record.activityItemKinds.map(item => item.label), ['text', 'url'])
  assert.ok(record.availableActivityTypes.includes('com.apple.UIKit.activity.Mail'))

  registers = [controller, 0, excluded]
  assert.equal(activityMessage(guest, controller, 'UIActivityViewController',
    'setExcludedActivityTypes:'), true)
  assert.equal(record.excludedActivityTypes.length, 2)
  assert.deepEqual(record.excludedActivityNames,
    ['com.apple.UIKit.activity.Print', 'com.apple.UIKit.activity.Mail'])
  assert.ok(!record.availableActivityTypes.includes('com.apple.UIKit.activity.Print'))
  assert.ok(!record.availableActivityTypes.includes('com.apple.UIKit.activity.Mail'))
})
