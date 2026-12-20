import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId, metrics } from '../runtime/devices.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { digest, unpackIPA } from '../runtime/ios/package.mjs'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { workerPolicy } from '../web/ios-state.mjs'
import { Views } from '../runtime/ios/views.mjs'

const path = '.work/github-ipas/Dabble-iOS-unsigned.ipa'

test('Dabble schedules local midnight and advances its live picker across the spring clock change', {
  skip: !existsSync(path) && 'Dabble development IPA is unavailable',
  timeout: 60000,
}, async t => {
  const bytes = await readFile(path)
  const { app, binary, resources, images } = await unpackIPA(bytes)
  const oil = await loadOil(await readFile('public/ios.wasm'))
  const display = metrics(byId.get('ipad-pro-13-m5'))
  const blocked = t.mock.fn(() => assert.fail('Unexpected external request'))
  const timeZone = 'America/Los_Angeles'
  const guest = new Views(await loadUnicorn(MUnicorn), binary, {
    oil, app, bundle: app.bundle, resources, images, display, tablet: display.pad,
    locale: 'en-US', timeZone, online: false, airplane: true,
    request: blocked, nwTransport: blocked, webSocket: blocked, openURL: blocked,
    permissions: { notifications: 'denied' }, authenticate: blocked, permission: blocked,
  })
  t.after(() => guest.close())
  guest.launch(app.bundle)
  guest.advance()
  function find(page, kind, label) {
    const matches = guest.tree.filter(p => p.type === page).flatMap(p => p.elements).filter(e =>
      e.kind === kind && (e.text === label || e.system === label ||
        e.children?.some(c => c.text === label || c.system === label)))
    assert.equal(matches.length, 1, 'Expected ' + page + ' to show ' + label)
    return matches[0]
  }
  const tap = (...args) => guest.activate(find(...args).action)
  function picker() {
    tap('ToDoDetailView', 'button', 'calendar')
    return find('WhenPicker', 'datepicker', 'Date')
  }
  tap('HomeView', 'link', 'Inbox')
  tap('HomeView', 'button', 'New To-Do')
  const policy = workerPolicy()
  for (let i = 0; ; i++) {
    const now = performance.now()
    const [next] = guest.waiters.filter(w => w.reason === 'sleep' &&
      policy.delay_ms(w.reason, Math.ceil(w.until - now)) >= 0).sort((a, b) => a.until - b.until)
    if (!next) break
    assert.ok(i < 32, 'Guest did not settle')
    if (guest.resume(next)) guest.advance()
  }
  guest.input(find('EditableText', 'field', 'New To-Do').action, 'Spring schedule')

  // The second Sunday of March starts in standard time and ends in daylight
  // time. Treating the input as UTC shows Saturday in the actual detail sheet.
  const year = new Date().getUTCFullYear() + 6
  const sunday = 8 + (7 - new Date(Date.UTC(year, 2, 8)).getUTCDay()) % 7
  guest.input(picker().action, year + '-03-' + String(sunday).padStart(2, '0'))
  find('ToDoDetailView', 'text', 'Mar ' + sunday + ', ' + year)
  const before = picker()
  assert.equal(Date.parse(before.value), Date.UTC(year, 2, sunday, 8))
  guest.activate(before.action)
  find('ToDoDetailView', 'text', 'Mar ' + (sunday + 1) + ', ' + year)
  const after = picker()
  assert.equal(Date.parse(after.value) - Date.parse(before.value), 23 * 3600000)
  assert.equal(blocked.mock.callCount(), 0)
  assert.equal(await digest(binary), app.hashes.executable)
  assert.equal(await digest(bytes), app.hashes.ipa)
})
