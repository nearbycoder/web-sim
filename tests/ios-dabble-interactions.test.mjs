import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import 'fake-indexeddb/auto'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId, metrics } from '../runtime/devices.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { digest, unpackIPA } from '../runtime/ios/package.mjs'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { IOSState, savedFields } from '../web/ios-state.mjs'

const ipaPath = '.work/github-ipas/Dabble-iOS-unsigned.ipa'

async function dabble(t, device) {
  let bytes
  try { bytes = new Uint8Array(await readFile(ipaPath)) }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
    return t.skip('Local unsigned Dabble IPA unavailable')
  }
  const { app, binary, resources, images } = await unpackIPA(bytes)
  const display = metrics(byId.get(device), false, false)
  const profile = crypto.randomUUID()
  let requests = 0
  const deny = () => { requests++; assert.fail('Offline guest attempted network access') }
  let guest, state
  t.after(async () => {
    guest?.close()
    assert.equal(requests, 0)
    assert.equal(await digest(binary), app.hashes.executable)
    assert.equal(await digest(bytes), app.hashes.ipa)
  })
  async function launch() {
    if (guest) {
      await state.flush()
      guest.close()
    }
    // A new worker instance reads only persisted fields from this test's
    // isolated IndexedDB. No guest objects survive the restart.
    const { openAppStorage } = await import('../web/storage.mjs?' + crypto.randomUUID())
    const store = await openAppStorage(profile, app)
    const storage = await store.load(savedFields)
    const oil = await loadOil(await readFile('public/ios.wasm'))
    guest = new Views(await loadUnicorn(MUnicorn), binary, {
      oil, app, bundle: app.bundle, resources, images, display, tablet: display.pad,
      storage, locale: 'en-US', timeZone: 'UTC', online: false, airplane: true,
      request: deny, nwTransport: deny, webSocket: deny, openURL: deny, authenticate: deny,
    })
    state = new IOSState(guest, store, event => assert.fail(event.kind))
    guest.launch(app.bundle)
    guest.advance()
    return guest
  }
  // Drive the same suspended tasks that ios-worker resumes on a timer.
  // An edit can cancel a previous autosave and queue another.
  function wakeTimers() {
    let count = 0
    while (guest.waiters.length) {
      const [next] = [...guest.waiters].sort((a, b) => a.until - b.until)
      assert.equal(next.reason, 'sleep')
      assert.ok(Number.isFinite(next.until))
      assert.ok(++count <= 32, 'Guest did not settle')
      if (guest.resume(next)) guest.advance()
    }
    return count
  }
  // Action numbers are rebuilt as SwiftUI changes pages and search results.
  function node(page, kind, text) {
    const elements = typeof page === 'string'
      ? guest.tree.filter(p => p.type === page).flatMap(p => p.elements)
      : page.elements
    const found = elements.filter(el => el.kind === kind &&
      (text === undefined || el.text === text || el.system === text ||
        el.children?.some(c => c.text === text || c.system === text)))
    assert.equal(found.length, 1, `Expected one ${kind} ${text ?? ''} on ${page}`)
    return found[0]
  }
  const tap = (page, kind, text) => guest.activate(node(page, kind, text).action)
  const field = name => node('EditableText', 'field', name)
  const edit = (name, value) => guest.input(field(name).action, value)
  const done = () => tap('ToDoDetailView', 'button', 'Done')
  const checked = () => !!node('CheckBox', 'button').children?.some(c => c.system === 'checkmark')
  const checklist = () => guest.tree.filter(p => p.type === 'EditableText' &&
    guest.tree[p.parent]?.type === 'ChecklistRow').map(p => ({
    field: p.elements.find(el => el.kind === 'field'),
    button: guest.tree[p.parent].elements.find(el => el.kind === 'button'),
  }))
  function addEntry(value) {
    tap('ToDoDetailView', 'button', 'checklist')
    const blank = checklist().filter(row => row.field.value === '')
    assert.equal(blank.length, 1)
    guest.input(blank[0].field.action, value)
  }
  await launch()
  return { guest, launch, wakeTimers, node, tap, field, edit, done, checked, checklist, addEntry }
}

test('Dabble autosaves, finds, edits and completes a to-do across cold launches on iPhone', async t => {
  const app = await dabble(t, 'iphone-18-pro')
  if (!app) return
  let { guest } = app
  const { launch, wakeTimers, node, tap, field, edit, done, checked, checklist, addEntry } = app
  const search = value => guest.input(node('HomeView', 'search', 'Quick Find').action, value)
  const inbox = () => tap('HomeView', 'link', 'Inbox')
  function verifyEntries() {
    const rows = checklist()
    assert.equal(rows.length, 3)
    assert.deepEqual(Object.fromEntries(rows.map(row => [row.field.value, row.button.children[0].system])), {
      'First entry': 'checkmark.circle.fill', 'Second entry': 'circle', 'Third entry': 'circle',
    })
  }

  tap('HomeView', 'button', 'New To-Do')
  assert.ok(wakeTimers() > 0, 'Expected the initial delayed autosave')
  assert.equal(guest.sheets.length, 1)
  assert.equal(field('New To-Do').value, '')
  assert.equal(field('Notes').value, '')
  edit('New To-Do', 'Frost test')
  edit('Notes', 'Local memo\nSecond line')
  assert.equal(field('New To-Do').value, 'Frost test')
  assert.equal(field('Notes').value, 'Local memo\nSecond line')
  addEntry('First entry')
  addEntry('Second entry')
  addEntry('Third entry')
  guest.activate(checklist().find(row => row.field.value === 'First entry').button.action)
  verifyEntries()
  done()
  assert.ok(wakeTimers() > 0)
  assert.equal(guest.sheets.length, 0)
  guest = await launch()
  search('memo')
  tap('SearchResults', 'button', 'Frost test')
  assert.equal(field('New To-Do').value, 'Frost test')
  assert.equal(field('Notes').value, 'Local memo\nSecond line')
  verifyEntries()
  edit('New To-Do', 'Frost test edited')
  edit('Notes', 'Revised local details')
  // The editor keeps drafts in local State until its commit callback.
  // Dismissing the sheet also has to run the guest's onDisappear.
  guest.back()
  assert.equal(guest.sheets.length, 0)
  assert.ok(wakeTimers() > 0)
  node('SearchResults', 'empty')
  search('')
  inbox()
  const row = node('ToDoRow', 'text', 'Frost test edited')
  assert.equal(node('ToDoRow', 'image', 'doc.text').action, row.action)
  assert.equal(node('ToDoRow', 'image', 'checklist').action, row.action)
  assert.notEqual(node('CheckBox', 'button').action, row.action)
  guest.activate(row.action)
  assert.equal(field('Notes').value, 'Revised local details')
  verifyEntries()
  done()
  wakeTimers()
  assert.equal(checked(), false)
  tap('CheckBox', 'button')
  assert.equal(checked(), true)
  assert.ok(wakeTimers() > 0)
  node('EmptyListView', 'text', 'Your Inbox is empty. New to-dos land here until you sort them.')
  guest = await launch()
  assert.ok(!node('HomeView', 'link', 'Inbox').children.some(c => c.text === '1'))
  tap('HomeView', 'link', 'Logbook')
  assert.equal(checked(), true)
  tap('ToDoRow', 'text', 'Frost test edited')
  assert.equal(field('Notes').value, 'Revised local details')
  verifyEntries()
  done()
  wakeTimers()
  guest.back()
  inbox()
  node('EmptyListView', 'text', 'Your Inbox is empty. New to-dos land here until you sort them.')
  guest.back()
  tap('HomeView', 'link', 'Logbook')
  tap('CheckBox', 'button')
  wakeTimers()
  node('EmptyListView', 'text', 'Completed to-dos are kept here.')
  guest = await launch()
  assert.ok(node('HomeView', 'link', 'Inbox').children.some(c => c.text === '1'))
  search('details')
  tap('SearchResults', 'button', 'Frost test edited')
  assert.equal(field('Notes').value, 'Revised local details')
  verifyEntries()
  done()
  wakeTimers()
})

test('Dabble duplicates a to-do from its menu and moves only the edited copy to Trash', async t => {
  const app = await dabble(t, 'iphone-18-pro')
  if (!app) return
  let { guest } = app
  const { launch, wakeTimers, node, tap, field, edit, done } = app
  function menu(label) {
    tap('ToDoDetailView', 'button', 'ellipsis')
    tap(guest.menu, 'button', label)
  }
  tap('HomeView', 'button', 'New To-Do')
  wakeTimers()
  edit('New To-Do', 'Original')
  edit('Notes', 'Original notes')
  done()
  wakeTimers()
  tap('HomeView', 'link', 'Inbox')
  tap('ToDoRow', 'text', 'Original')
  menu('Duplicate')
  assert.ok(wakeTimers() > 0)
  assert.equal(guest.tree.filter(page => page.type === 'ToDoRow').length, 2)
  assert.equal(field('Notes').value, 'Original notes')
  edit('New To-Do', 'Second copy')
  edit('Notes', 'Only in copy')
  done()
  wakeTimers()
  node('ToDoRow', 'text', 'Original')
  tap('ToDoRow', 'text', 'Second copy')
  menu('Delete')
  assert.equal(guest.alert.title, 'Delete this to-do?')
  tap(guest.alert, 'button', 'Cancel')
  assert.equal(field('Notes').value, 'Only in copy')
  menu('Delete')
  tap(guest.alert, 'button', 'Move to Trash')
  wakeTimers()
  assert.equal(guest.sheets.length, 0)
  guest = await launch()
  assert.ok(node('HomeView', 'link', 'Inbox').children.some(c => c.text === '1'))
  tap('HomeView', 'link', 'Inbox')
  tap('ToDoRow', 'text', 'Original')
  assert.equal(field('Notes').value, 'Original notes')
  done()
  wakeTimers()
  guest.back()
  tap('HomeView', 'link', 'Trash')
  tap('ToDoRow', 'text', 'Second copy')
  assert.equal(field('Notes').value, 'Only in copy')
  done()
  wakeTimers()
})

test('Dabble schedules an item and creates a tag from nested iPad sheets, then restores Upcoming', async t => {
  const app = await dabble(t, 'ipad-pro-13-m5')
  if (!app) return
  const { guest, launch, wakeTimers, node, tap, field, edit, done } = app
  const year = new Date().getUTCFullYear() + 6
  const date = 'Mar 1, ' + year
  node('ListTitleHeader', 'text', 'Today')
  tap('HomeView', 'link', 'Inbox')
  node('ListTitleHeader', 'text', 'Inbox')
  tap('HomeView', 'button', 'New To-Do')
  wakeTimers()
  edit('New To-Do', 'Scheduled task')
  edit('Notes', 'Local notes')
  tap('ToDoDetailView', 'button', 'calendar')
  assert.equal(guest.sheets.length, 2)
  guest.input(node('WhenPicker', 'datepicker', 'Date').action, year + '-03-01')
  assert.equal(guest.sheets.length, 1)
  node('ToDoDetailView', 'text', date)
  tap('ToDoDetailView', 'button', 'tag')
  guest.input(node('TagPicker', 'search').action, 'Slate')
  tap('TagPicker', 'button', 'Create “Slate”')
  assert.ok(node('TagPicker', 'button', 'Slate').children.some(c => c.system === 'checkmark'))
  tap('TagPicker', 'button', 'Done')
  node('ToDoDetailView', 'button', 'Slate')
  done()
  wakeTimers()
  const restored = await launch()
  tap('HomeView', 'link', 'Upcoming')
  node('ListTitleHeader', 'text', 'Upcoming')
  node('TagPill', 'text', 'Slate')
  tap('ToDoRow', 'text', 'Scheduled task')
  assert.equal(field('Notes').value, 'Local notes')
  node('ToDoDetailView', 'text', date)
  tap('ToDoDetailView', 'button', 'tag')
  assert.ok(node('TagPicker', 'button', 'Slate').children.some(c => c.system === 'checkmark'))
  tap('TagPicker', 'button', 'Slate')
  assert.ok(!node('TagPicker', 'button', 'Slate').children.some(c => c.system === 'checkmark'))
  tap('TagPicker', 'button', 'Done')
  tap('ToDoDetailView', 'button', 'calendar')
  const picker = node('WhenPicker', 'datepicker', 'Date')
  assert.equal(picker.value, year + '-03-01T00:00:00.000Z')
  restored.input(picker.action, year + '-04-04')
  node('ToDoDetailView', 'text', 'Apr 4, ' + year)
  tap('ToDoDetailView', 'button', 'calendar')
  tap('WhenPicker', 'button', 'Clear')
  node('ToDoDetailView', 'text', 'Anytime')
  done()
  wakeTimers()
  const unscheduled = await launch()
  tap('HomeView', 'link', 'Anytime')
  node('ToDoRow', 'text', 'Scheduled task')
  assert.ok(!unscheduled.tree.some(page => page.type === 'TagPill'))
})
