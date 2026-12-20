import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import 'fake-indexeddb/auto'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId, metrics } from '../runtime/devices.mjs'
import { GuestCookies } from '../runtime/guest-cookies.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { digest, unpackIPA } from '../runtime/ios/package.mjs'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { IOSState, savedFields } from '../web/ios-state.mjs'

const path = '.work/github-ipas/Axolotl-iOS.ipa'

// Use the same worker save path as a browser, with an isolated IndexedDB in
// this Node process. Only the IPA's own controls create or change records.
test('Axolotl reopens an edited note by title across Duo folds and two encrypted VM restarts', {
  skip: !existsSync(path) && 'Axolotl development IPA is unavailable',
  timeout: 90_000,
}, async t => {
  const ipa = await readFile(path)
  const { app, binary, resources, images } = await unpackIPA(ipa, await readFile('public/lzfse.wasm'))
  const profile = crypto.randomUUID()
  const display = metrics(byId.get('ipad-pro-13-m5'))
  const blocked = t.mock.fn(() => assert.fail('Unexpected external request'))
  let guest, state
  t.after(() => guest?.close())

  async function launch() {
    guest?.close()
    const { openAppStorage } = await import('../web/storage.mjs?' + crypto.randomUUID())
    const store = await openAppStorage(profile, app)
    const storage = await store.load(savedFields)
    const oil = await loadOil(await readFile('public/ios.wasm'))
    guest = new Views(await loadUnicorn(MUnicorn), binary, {
      oil, app, bundle: app.bundle, resources, images, display, tablet: display.pad,
      storage, cookieStore: new GuestCookies(storage.cookies), timeZone: 'UTC',
      request: blocked, webSocket: blocked, openURL: blocked, authenticate: blocked,
    })
    state = new IOSState(guest, store, event => assert.fail(event.kind))
    guest.launch(app.bundle)
    guest.advance()
    await state.flush()
  }
  const elements = type => guest.tree.filter(p => p.type === type).flatMap(p => p.elements)
  const noteCount = () => elements('SidebarView').find(e => e.text === 'Notes')?.badge
  const editor = () => elements('MarkdownEditor').find(e => e.kind === 'field' && e.multiline)
  function rows(name) {
    const [store] = guest._sqlite.pathStores.values()
    const table = store.tables.get(name)
    return table.rows.map(r => Object.fromEntries(table.columns.map((c, i) => [c.name, r.vals[i]])))
  }
  const bodies = () => rows('records').filter(r => r.entity === 'note' && r.field === 'body')
  const noteIds = () => bodies().map(r => r.id).sort()
  async function fold(open) {
    const display = metrics(byId.get('iphone-duo'), open)
    Object.assign(guest.options, { display, tablet: display.pad })
    guest.begin()
    guest.refresh()
    guest.advance()
    await state.flush()
  }

  await launch()
  const original = noteIds()
  assert.equal(original.length, 2)
  assert.equal(noteCount(), original.length)
  const button = elements('NoteListView').find(e =>
    e.kind === 'button' && e.children?.some(c => c.text === 'New Note'))
  assert.ok(button?.action)
  guest.activate(button.action)
  await state.flush()
  const created = noteIds()
  assert.equal(created.length, original.length + 1)
  assert.equal(noteCount(), created.length)
  assert.ok(original.every(id => created.includes(id)))

  const id = created.find(key => !original.includes(key))
  const title = 'Field notes 📝'
  async function edit(detail) {
    const text = '# ' + title + '\n' + detail
    const prior = new Set(guest.waiters)
    const field = editor()
    assert.ok(field?.action)
    guest.input(field.action, text)
    await state.flush()
    // Resume just the app's short autosave task, using the worker's delay
    // policy to leave unrelated background tasks suspended.
    const save = guest.waiters.find(w => !prior.has(w) && w.reason === 'sleep' &&
      state.policy.delay_ms(w.reason, Math.ceil(w.until - performance.now())) >= 0)
    assert.ok(save)
    guest.resume(save)
    guest.advance()
    await state.flush()
    const body = bodies().find(r => r.id === id)
    const revision = rows('revisions').find(r => r.note === id && r.rev === body.hlc)
    assert.equal(JSON.parse(body.value).t, text)
    assert.equal(revision?.text, text)
    return { body, revision, text }
  }
  async function reopen({ body, revision, text }) {
    await launch()
    assert.equal(noteCount(), created.length)
    assert.deepEqual(noteIds(), created)
    assert.deepEqual(bodies().find(r => r.id === id), body)
    assert.deepEqual(rows('revisions').find(r => r.note === id && r.rev === body.hlc), revision)
    assert.ok(rows('known_revs').some(r => r.note === id && r.rev === body.hlc))
    const row = elements('NoteRow').find(e => e.text === title && e.action)
    assert.ok(row)
    guest.activate(row.action)
    await state.flush()
    assert.equal(editor()?.value, text)
  }

  const first = await edit('Saved across folding and relaunch')
  for (const open of [true, false, true]) {
    await fold(open)
    assert.equal(editor()?.value, first.text)
    assert.deepEqual(noteIds(), created)
  }
  await reopen(first)
  const second = await edit('Edited after reopening')
  assert.ok(second.body.seq > first.body.seq)
  await reopen(second)
  assert.ok(guest.stats().translatedInstructions > 0)
  assert.equal(blocked.mock.callCount(), 0)
  assert.equal(await digest(binary), app.hashes.executable)
  assert.equal(await digest(await readFile(path)), app.hashes.ipa)
})
