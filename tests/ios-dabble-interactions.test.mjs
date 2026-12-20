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

async function dabble(t, device, notices = {}) {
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
      ...notices, storage, locale: 'en-US', timeZone: 'UTC', online: false, airplane: true,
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
    // Leave the app's midnight refresh and periodic sync parked, as the
    // worker does. Notification timers have their own delivery deadlines.
    while (true) {
      const now = performance.now()
      const [next] = guest.waiters.filter(w => w.reason === 'sleep' &&
        state.policy.delay_ms(w.reason, Math.ceil(w.until - now)) >= 0).sort((a, b) => a.until - b.until)
      if (!next) break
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

  // A new installation seeds a task in Inbox. Exercise its real swipe
  // action before this test verifies the app's empty-Inbox transitions.
  inbox()
  const starter = node('ToDoRow', 'text', 'Buy oat milk')
  tap({ elements: starter.trailing }, 'button', 'Delete')
  wakeTimers()
  guest.back()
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

test('Dabble edits project headings and moves an Inbox task to a heading across iPhone restarts', async t => {
  const app = await dabble(t, 'iphone-18-pro')
  if (!app) return
  let { guest } = app
  const { launch, wakeTimers, node, tap, edit, done, field } = app
  const headings = () => guest.tree.filter(p => p.type === 'GroupHeaderRow')
    .map(p => node(p, 'text').text)
  function menu(name, action) {
    const { menu } = node('GroupHeaderRow', 'text', name)
    tap({ elements: menu }, 'button', action)
  }
  function prompt(before, after, action) {
    const input = node(guest.alert, 'field', 'Heading')
    assert.equal(input.value, before)
    guest.input(input.action, after)
    tap(guest.alert, 'button', action)
    assert.ok(!guest.alert)
    wakeTimers()
  }
  tap('HomeView', 'button', 'New Project')
  edit('New Project', 'Voyage')
  for (const name of ['Launch', 'Landing']) {
    tap('ListScreen', 'button', 'New Heading')
    assert.equal(guest.alert?.title, 'New Heading')
    prompt('', name, 'Add')
  }
  assert.deepEqual(headings(), ['Launch', 'Landing'])
  menu('Landing', 'Rename')
  assert.equal(guest.alert?.title, 'Rename Heading')
  prompt('Landing', 'Discard', 'Cancel')
  assert.deepEqual(headings(), ['Launch', 'Landing'])
  menu('Launch', 'Rename')
  prompt('Launch', 'Lift-off 🚀', 'Save')
  guest.back()
  wakeTimers()
  tap('HomeView', 'button', 'New To-Do')
  edit('New To-Do', 'Unpack')
  tap('ToDoDetailView', 'button', 'arrow.right.circle')
  tap('PickerRow', 'button', 'Landing')
  done()
  wakeTimers()
  guest = await launch()
  tap('HomeView', 'link', 'Voyage')
  assert.deepEqual(headings(), ['Lift-off 🚀', 'Landing'])
  tap('ToDoRow', 'text', 'Unpack')
  assert.equal(field('New To-Do').value, 'Unpack')
  node('ToDoDetailView', 'text', 'Voyage › Landing')
  done()
  menu('Lift-off 🚀', 'Delete Heading')
  wakeTimers()
  assert.deepEqual(headings(), ['Landing'])
  guest = await launch()
  tap('HomeView', 'link', 'Voyage')
  assert.deepEqual(headings(), ['Landing'])
  node('ToDoRow', 'text', 'Unpack')
})

test('Dabble names an area, renames a nested project and logs both the project and its task on iPhone', async t => {
  const app = await dabble(t, 'iphone-18-pro')
  if (!app) return
  let { guest } = app
  const { launch, wakeTimers, node, tap, field, edit, done, checked } = app
  tap('HomeView', 'button', 'New Area')
  edit('New Area', 'Lab')
  guest.back()
  wakeTimers()
  tap('HomeView', 'link', 'Lab')
  tap('ListScreen', 'button', 'New Project')
  edit('New Project', 'Orbit')
  edit('Notes', 'Flight plan')
  guest.back()
  wakeTimers()
  tap('ProjectRow', 'text', 'Orbit')
  tap('ListScreen', 'button', 'New To-Do')
  edit('New To-Do', 'Launch')
  done()
  wakeTimers()
  node('ToDoRow', 'text', 'Launch')
  edit('New Project', 'Lunar')
  guest.back()
  wakeTimers()
  node('ProjectRow', 'text', 'Lunar')
  node('ProjectRow', 'text', '1')
  guest = await launch()
  tap('HomeView', 'link', 'Lab')
  assert.equal(field('New Area').value, 'Lab')
  tap('ProjectRow', 'text', 'Lunar')
  assert.equal(field('New Project').value, 'Lunar')
  assert.equal(field('Notes').value, 'Flight plan')
  node('ToDoRow', 'text', 'Launch')
  assert.equal(checked(), false)
  tap('CheckBox', 'button')
  wakeTimers()
  node('ListScreen', 'button', 'Show 1 logged item')
  tap('ListScreen', 'button', 'ellipsis.circle')
  tap(guest.menu, 'button', 'Complete Project')
  wakeTimers()
  node('EmptyListView', 'text', 'No projects or to-dos in this area yet.')
  guest = await launch()
  tap('HomeView', 'link', 'Logbook')
  node('ProjectRow', 'text', 'Lunar')
  node('ProjectRow', 'text', 'Lab')
  node('ToDoRow', 'text', 'Launch')
  node('ToDoRow', 'text', 'Lunar')
  assert.equal(checked(), true)
})

test('Dabble commits the iPad project title and notes when changing the selected column', async t => {
  const app = await dabble(t, 'ipad-pro-13-m5')
  if (!app) return
  const { launch, wakeTimers, tap, field, edit } = app
  tap('HomeView', 'button', 'New Project')
  edit('New Project', 'Ranger')
  edit('Notes', 'Keep this text')
  tap('HomeView', 'link', 'Inbox')
  wakeTimers()
  tap('HomeView', 'link', 'Ranger')
  assert.equal(field('New Project').value, 'Ranger')
  edit('New Project', 'Jupiter')
  tap('HomeView', 'link', 'Today')
  wakeTimers()
  await launch()
  tap('HomeView', 'link', 'Jupiter')
  assert.equal(field('New Project').value, 'Jupiter')
  assert.equal(field('Notes').value, 'Keep this text')
})

test('Dabble delivers context and swipe commands to the selected Inbox row across redraws', async t => {
  const app = await dabble(t, 'iphone-18-pro')
  if (!app) return
  let { guest } = app
  const { launch, wakeTimers, node, tap, edit, done } = app
  const row = name => node('ToDoRow', 'text', name)
  const select = (name, edge, label) => tap({ elements: row(name)[edge] }, 'button', label)
  for (const title of ['Post letter', 'Check mail']) {
    tap('HomeView', 'button', 'New To-Do')
    edit('New To-Do', title)
    done()
    wakeTimers()
  }
  tap('HomeView', 'link', 'Inbox')
  assert.equal(guest.tree.some(p => p.type === 'ItemMenu'), false)
  const label = button => button.children[0].text
  for (const title of ['Post letter', 'Check mail']) {
    const item = row(title)
    assert.deepEqual(item.leading?.map(label), ['When'])
    assert.deepEqual(item.trailing?.map(label), ['Delete', 'Move'])
    assert.equal(item.leadingFullSwipe, true)
    assert.equal(item.trailingFullSwipe, true)
    assert.equal(item.trailing[0].role, 'destructive')
    assert.ok(item.menu.some(n => n.kind === 'button' && label(n) === 'Repeat'))
  }
  select('Check mail', 'menu', 'Repeat')
  node('RepeatPicker', 'picker', 'Frequency')
  tap('RepeatPicker', 'button', 'Cancel')
  select('Post letter', 'leading', 'When')
  node('WhenPicker', 'datepicker', 'Date')
  tap('WhenPicker', 'button', 'Cancel')
  select('Check mail', 'trailing', 'Move')
  tap('MovePicker', 'button', 'Cancel')
  select('Post letter', 'trailing', 'Delete')
  wakeTimers()
  assert.equal(guest.tree.filter(p => p.type === 'ToDoRow').length, 2)
  row('Buy oat milk')
  row('Check mail')
  select('Check mail', 'menu', 'Complete')
  wakeTimers()
  guest = await launch()
  tap('HomeView', 'link', 'Trash')
  row('Post letter')
  guest.back()
  tap('HomeView', 'link', 'Logbook')
  row('Check mail')
})

test('Dabble schedules two daily tasks and creates just the next occurrence of the completed one', async t => {
  const app = await dabble(t, 'iphone-18-pro')
  if (!app) return
  let { guest } = app
  const { launch, wakeTimers, node, tap, edit, done } = app
  const row = title => node('ToDoRow', 'text', title)
  const command = (title, name) => tap({ elements: row(title).menu }, 'button', name)
  for (const title of ['Water plants', 'Feed fish']) {
    tap('HomeView', 'button', 'New To-Do')
    edit('New To-Do', title)
    done()
    wakeTimers()
  }
  tap('HomeView', 'link', 'Inbox')
  for (const title of ['Water plants', 'Feed fish']) {
    command(title, 'Repeat')
    tap({ elements: node('RepeatPicker', 'picker', 'Frequency').children }, 'text', 'Daily')
    tap('RepeatPicker', 'stepper', 'Every day')
    const interval = node('RepeatPicker', 'stepper', 'Every 2 days')
    assert.equal(interval.value, 2)
    guest.activate(interval.decrementAction)
    assert.equal(node('RepeatPicker', 'stepper', 'Every day').value, 1)
    node('RepeatPicker', 'text', 'Every day. Completing one schedules the next.')
    tap('RepeatPicker', 'button', 'Save')
    wakeTimers()
  }
  guest.back()
  tap('HomeView', 'link', 'Today')
  row('Water plants')
  row('Feed fish')
  command('Water plants', 'Complete')
  wakeTimers()
  row('Feed fish')
  row('Welcome to Dabble 👋')
  assert.equal(guest.tree.filter(p => p.type === 'ToDoRow').length, 2)
  guest = await launch()
  for (const [list, title] of [['Today', 'Feed fish'], ['Logbook', 'Water plants'], ['Upcoming', 'Water plants']]) {
    tap('HomeView', 'link', list)
    assert.equal(guest.tree.filter(p => p.type === 'ToDoRow').length, list === 'Today' ? 2 : 1)
    row(title)
    if (list === 'Upcoming') node('GroupHeaderRow', 'text', 'Tomorrow')
    guest.back()
  }
})

test('Dabble restores a swipe-set reminder and converts the scheduled task to a project', async t => {
  const app = await dabble(t, 'iphone-18-pro')
  if (!app) return
  let { guest } = app
  const { launch, wakeTimers, node, tap, edit, done, field } = app
  const year = new Date().getUTCFullYear() + 6
  const date = year + '-03-01'
  const task = () => node('ToDoRow', 'text', 'Orchard')
  const swipe = () => tap({ elements: task().leading }, 'button', 'When')
  tap('HomeView', 'button', 'New To-Do')
  edit('New To-Do', 'Orchard')
  edit('Notes', 'Prune the pear trees')
  done()
  wakeTimers()
  tap('HomeView', 'link', 'Inbox')
  swipe()
  tap('WhenPicker', 'toggle', 'Add Reminder')
  guest.input(node('WhenPicker', 'datepicker', 'Date').action, date)
  guest.input(node('WhenPicker', 'datepicker', 'Time').action, date + 'T11:30:00Z')
  tap('WhenPicker', 'button', 'Done')
  wakeTimers()
  guest = await launch()
  tap('HomeView', 'link', 'Upcoming')
  node('ToDoRow', 'image', 'bell.fill')
  swipe()
  assert.equal(node('WhenPicker', 'datepicker', 'Date').value, date + 'T00:00:00.000Z')
  assert.match(node('WhenPicker', 'datepicker', 'Time').value, /T11:30:00\.000Z$/)
  tap('WhenPicker', 'button', 'Cancel')
  tap({ elements: task().menu }, 'button', 'Convert to Project')
  assert.equal(field('New Project').value, 'Orchard')
  wakeTimers()
  await launch()
  tap('HomeView', 'link', 'Orchard')
  assert.equal(field('Notes').value, 'Prune the pear trees')
  node('ListTitleHeader', 'button', 'Mar 1, ' + year)
})

for (const grant of [false, true]) test('Dabble requests local permission and ' +
  (grant ? 'reschedules, restores, delivers and cancels real calendar reminders' : 'keeps a declined reminder unscheduled'), async t => {
  // Advance only the simulated calendar clock. All callbacks still enter
  // the original executable through its Swift tasks and ObjC completions.
  let now = Date.parse('2032-02-28T12:00:00Z')
  t.mock.method(Date, 'now', () => now)
  const prompts = [], posts = [], messages = []
  const notices = {
    permissions: { notifications: 'ask' },
    permission: name => prompts.push(name),
    post: (notice, ack) => { posts.push({ notice, ack }); return true },
    objc: name => { if (name.startsWith('UN')) messages.push(name) },
  }
  const app = await dabble(t, 'iphone-18-pro', notices)
  if (!app) return
  let { guest } = app
  const { tap, edit, node, done, launch, wakeTimers } = app
  const pending = () => guest.waiters.filter(w => w.notificationRequest)
  const row = () => node('ToDoRow', 'text', 'Post the letter')
  const time = value => guest.input(node('WhenPicker', 'datepicker', 'Time').action, '2032-03-01T' + value + ':00Z')
  const changeTime = value => {
    tap({ elements: row().leading }, 'button', 'When')
    time(value)
    tap('WhenPicker', 'button', 'Done')
    wakeTimers()
  }
  const request = (at, identifier) => {
    const items = pending()
    assert.equal(items.length, 1)
    const [item] = items
    assert.equal(item.kind, 'timer')
    assert.equal(item.reason, 'dispatch')
    assert.equal(item.when, Date.parse('2032-03-01T' + at + ':00Z'))
    assert.equal(item.notice.title, 'Post the letter')
    assert.equal(item.notice.body, 'Reminder')
    assert.match(item.notice.data.id, /^[0-9A-F-]{36}$/)
    assert.equal(item.notice.identifier, 'dabble.reminder.' + item.notice.data.id)
    if (identifier) assert.equal(item.notice.identifier, identifier)
    return item
  }
  assert.deepEqual(prompts, ['notifications'])
  assert.ok(messages.includes('UNUserNotificationCenter.requestAuthorizationWithOptions:completionHandler:'))
  assert.equal(guest.permissionResult('notifications', grant), 1)
  guest.advance()
  wakeTimers()
  assert.equal(guest.options.permissions.notifications, grant ? 'granted' : 'denied')
  assert.equal(guest.continuations.size, 0)
  tap('HomeView', 'button', 'New To-Do')
  edit('New To-Do', 'Post the letter')
  tap('ToDoDetailView', 'button', 'calendar')
  tap('WhenPicker', 'toggle', 'Add Reminder')
  guest.input(node('WhenPicker', 'datepicker', 'Date').action, '2032-03-01')
  time('11:30')
  tap('WhenPicker', 'button', 'Done')
  done()
  wakeTimers()
  assert.equal(posts.length, 0)
  const add = 'UNUserNotificationCenter.addNotificationRequest:withCompletionHandler:'
  if (!grant) {
    assert.ok(messages.includes('UNNotificationSettings.authorizationStatus'))
    assert.ok(!messages.includes(add))
    assert.deepEqual(pending(), [])
    tap('HomeView', 'link', 'Upcoming')
    row()
    return
  }
  assert.ok(messages.includes('UNCalendarNotificationTrigger.triggerWithDateMatchingComponents:repeats:'))
  assert.ok(messages.includes(add))
  assert.equal(guest.continuations.size, 0)
  const first = request('11:30')
  const identifier = first.notice.identifier
  tap('HomeView', 'link', 'Upcoming')
  changeTime('10:45')
  const edited = request('10:45', identifier)
  assert.notEqual(edited, first)
  assert.equal(guest.resume(first), false)
  assert.ok(messages.includes('UNNotificationRequest.identifier'))
  // The device remembers the decision. The new guest must restore the
  // saved task and repopulate its own queue after launch.
  notices.permissions = { ...guest.options.permissions }
  guest = await launch()
  assert.deepEqual(prompts, ['notifications'])
  assert.deepEqual(pending(), [])
  wakeTimers()
  const restored = request('10:45', identifier)
  assert.notEqual(restored, edited)
  now = Date.parse('2032-03-01T10:44:59Z')
  assert.ok(guest.resume(restored))
  guest.advance()
  assert.equal(posts.length, 0)
  const due = request('10:45', identifier)
  now += 1000
  assert.ok(guest.resume(due))
  guest.advance()
  assert.equal(guest.resume(due), false)
  assert.deepEqual(posts, [{ notice: edited.notice, ack: false }])
  assert.deepEqual(pending(), [])

  tap('HomeView', 'link', 'Upcoming')
  changeTime('11:30')
  const later = request('11:30', identifier)
  const start = messages.length
  tap('CheckBox', 'button')
  wakeTimers()
  assert.ok(messages.slice(start).includes('UNUserNotificationCenter.removePendingNotificationRequestsWithIdentifiers:'))
  assert.deepEqual(pending(), [])
  now = later.when
  assert.equal(guest.resume(later), false)
  assert.equal(posts.length, 1)
  assert.equal(guest.continuations.size, 0)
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
  assert.equal(guest.tree.filter(page => page.type === 'ToDoRow').length, 3)
  node('ToDoRow', 'text', 'Buy oat milk')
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
  assert.ok(node('HomeView', 'link', 'Inbox').children.some(c => c.text === '2'))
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
