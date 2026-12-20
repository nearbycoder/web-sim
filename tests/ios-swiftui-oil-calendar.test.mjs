import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))

test('DatePicker writes wall dates in the guest zone and advances across both DST changes', t => {
  const guest = new Views(uc, arm64Fixture(words => words(0x200, 0xd65f03c0)), {
    oil, timeZone: 'America/Los_Angeles',
  })
  t.after(() => guest.close())
  const id = guest.alloc(8), value = guest.alloc(8)
  const type = guest.frameworkType('Date', 0, 8)
  guest.states.set(id, { id, view: 0, type, value })
  const seconds = () => guest.readFloatAt(value, 8)
  const date = () => new Date((seconds() + 978307200) * 1000).toISOString()
  const edit = text => guest.customControl({ datePicker: true, binding: id }, true, text)
  const advance = () => guest.customControl({ datePicker: true, binding: id, seconds: seconds() }, false)
  assert.ok(edit('2024-03-01'))
  assert.equal(date(), '2024-03-01T08:00:00.000Z')
  assert.ok(edit('2024-03-10'))
  assert.ok(advance())
  assert.equal(date(), '2024-03-11T07:00:00.000Z')
  assert.ok(edit('2024-11-03'))
  assert.ok(advance())
  assert.equal(date(), '2024-11-04T08:00:00.000Z')
  assert.ok(edit('2024-03-01T12:34:56+02:00'))
  assert.equal(date(), '2024-03-01T10:34:56.000Z')
  assert.equal(edit('invalid date'), false)
  assert.equal(date(), '2024-03-01T10:34:56.000Z')
})

test('DatePicker reads resilient components and bounded date ranges directly from Swift values', t => {
  const guest = new Views(uc, arm64Fixture(words => words(0x200, 0xd65f03c0)), {
    oil, timeZone: 'Asia/Kathmandu',
  })
  t.after(() => guest.close())
  const id = guest.alloc(8), value = guest.alloc(8), binding = guest.alloc(24)
  const mask = guest.alloc(8), range = guest.alloc(16), out = guest.alloc(8)
  guest.states.set(id, { id, view: 0, type: guest.frameworkType('Date', 0, 8), value })
  const seconds = text => Date.parse(text + 'Z') / 1000 - 978307200
  const read = () => guest.readFloatAt(value, 8)
  guest.put(binding, 0, id, 0)
  guest.writeFloatAt(value, seconds('2032-05-01T10:00'), 8)
  guest.writeFloatAt(range, seconds('2032-05-01T08:00'), 8)
  guest.writeFloatAt(range + 8, seconds('2032-05-01T12:00'), 8)
  const picker = guest.symbol('_$s7SwiftUI10DatePickerVA2A4TextVRszrlE_9selection2in19displayedComponentsACyAEGAA18LocalizedStringKeyV_AA7BindingVy10Foundation0C0VGSNyAPGAA0cdI0VtcfC')
  const [a,b] = guest.pair('Meeting')
  const show = () => {
    guest.call(picker, { 0: a, 1: b, 2: 0, 3: 0, 4: binding, 5: range, 6: mask, 8: out })
    return guest.property(guest.ptr(out))
  }
  for (const [raw, symbol] of [[1, '4date'], [2, '13hourAndMinute']]) {
    guest.call(guest.symbol('_$s7SwiftUI20DatePickerComponentsV' + symbol + 'ACvgZ'), { 8: mask })
    assert.equal(guest.read(mask, 1)[0], raw)
    assert.equal(show().components, raw)
  }
  guest.put(mask, 3)
  const item = show()
  assert.equal(item.components, 3)
  assert.equal(item.minWall, '2032-05-01T13:45')
  assert.equal(item.maxWall, '2032-05-01T17:45')
  assert.equal(item.wallValue, '2032-05-01T15:45')
  const edit = text => guest.customControl(guest.actions.get(item.action), true, text)
  assert.equal(edit('2032-05-01T13:44'), false)
  assert.equal(edit('2032-05-01T17:46'), false)
  assert.equal(read(), seconds('2032-05-01T10:00'))
  assert.ok(edit('2032-05-01T17:45'))
  assert.equal(read(), seconds('2032-05-01T12:00'))
  assert.ok(edit('2032-05-01T13:45'))
  assert.equal(read(), seconds('2032-05-01T08:00'))
})
