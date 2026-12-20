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
