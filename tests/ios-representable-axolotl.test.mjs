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
import { IOSState } from '../web/ios-state.mjs'

const path = '.work/github-ipas/Axolotl-iOS.ipa'

test('a SwiftUI identity switch commits each UITextView draft to its own note before autosave', {
  skip: !existsSync(path) && 'Axolotl development IPA is unavailable',
  timeout: 90_000,
}, async t => {
  const { app, binary, resources, images } = await unpackIPA(await readFile(path), await readFile('public/lzfse.wasm'))
  const oil = await loadOil(await readFile('public/ios.wasm'))
  const uc = await loadUnicorn(MUnicorn)
  const display = metrics(byId.get('ipad-pro-13-m5'))
  const blocked = t.mock.fn(() => assert.fail('Unexpected external request'))
  const stored = {}
  const store = { async save(patch) { Object.assign(stored, structuredClone(patch)) } }
  let guest, state
  t.after(() => guest?.close())
  async function launch() {
    guest?.close()
    const storage = structuredClone(stored)
    guest = new Views(uc, binary, {
      oil, app, bundle: app.bundle, resources, images, display, tablet: display.pad,
      storage, cookieStore: new GuestCookies(storage.cookies), timeZone: 'UTC',
      request: blocked, webSocket: blocked, openURL: blocked, authenticate: blocked,
    })
    state = new IOSState(guest, store, event => assert.fail(event.kind))
    guest.launch(app.bundle)
    guest.advance()
    await state.flush()
  }
  const elements = type => guest.tree.filter(page => page.type === type).flatMap(page => page.elements)
  const field = () => elements('MarkdownEditor').find(e => e.kind === 'field' && e.multiline)
  const mounted = () => guest.views.find(v => v.uiView)?.uiView
  const select = async title => {
    const action = title
      ? elements('NoteRow').find(e => e.text === title && e.action)?.action
      : elements('NoteListView').find(e => e.children?.some(c => c.text === 'New Note'))?.action
    assert.ok(action, title || 'New Note')
    guest.activate(action)
    await state.flush()
    assert.ok(field()?.action)
    assert.ok(mounted()?.context)
    return field().value
  }
  const edit = async text => {
    const prior = mounted()
    guest.input(field().action, text)
    await state.flush()
    assert.equal(field().value, text)
    assert.equal(guest.firstResponder, prior.view)
    assert.equal(mounted().context, prior.context)
  }
  await launch()
  const welcome = await select('Welcome to Axolotl')
  const example = await select('Markdown Cheatsheet')
  assert.match(welcome, /^# Welcome to Axolotl\n/)
  assert.match(example, /^# Markdown Cheatsheet\n/)
  assert.equal(await select(), '')
  const first = '# First draft\nA 🤔 and some **bold** text.'
  const second = '# Second draft\nA distinct body.'
  const original = mounted()
  await edit(first.replace('🤔', '🤐'))
  await edit(first)
  // The guest's pending Task.sleep is deliberately left suspended. The
  // coordinator must flush the *old* note when its IDView leaves the tree.
  assert.equal(await select(), '')
  assert.notEqual(mounted().context, original.context)
  assert.notEqual(mounted().view, original.view)
  await edit(second)
  assert.equal(await select('Welcome to Axolotl'), welcome)
  await launch()
  assert.equal(await select('Second draft'), second)
  assert.equal(await select('First draft'), first)
  assert.equal(await select('Markdown Cheatsheet'), example)
  assert.equal(await select('Welcome to Axolotl'), welcome)
  assert.equal(blocked.mock.callCount(), 0)
  assert.equal(await digest(binary), app.hashes.executable)
  assert.equal(await digest(await readFile(path)), app.hashes.ipa)
})

// Exercise the actual worker FIFO with a pending edit followed immediately
// by a toolbar tap. Older builds use a custom NSTextStorage instead of a
// storage delegate. Every available build must execute its guest actions.
for (const archive of [path, ...[2, 1, 0].map(v => `.work/github-ipas/axolotl-v1.${v}.0.ipa`)]) {
  test('Axolotl input accessory sends the selected range through the worker · ' + archive.split('/').at(-1), {
    skip: !existsSync(archive) && 'Axolotl development IPA is unavailable',
    timeout: 90_000,
  }, async t => {
    const { app, binary, resources, images } = await unpackIPA(await readFile(archive), await readFile('public/lzfse.wasm'))
    const display = metrics(byId.get('ipad-pro-13-m5'))
    const options = { app, profile: crypto.randomUUID(), display, tablet: display.pad, bundle: app.bundle, resources, images }
    const frames = [], errors = [], restore = [], endpoints = []
    const globals = {
      MUnicorn, importScripts() {}, onmessage: undefined,
      async fetch(endpoint) {
        endpoints.push(endpoint)
        assert.equal(endpoint, '/ios.wasm')
        return new Response(await readFile('public/ios.wasm'))
      },
      postMessage(data) {
        if (data.type === 'frame') frames.push(structuredClone(data))
        if (data.type === 'error') errors.push(data.reason)
      },
    }
    for (const [key, value] of Object.entries(globals)) {
      const old = Object.getOwnPropertyDescriptor(globalThis, key)
      Object.defineProperty(globalThis, key, { value, writable: true, configurable: true })
      restore.push(() => old ? Object.defineProperty(globalThis, key, old) : Reflect.deleteProperty(globalThis, key))
    }
    t.after(async () => {
      try { await globalThis.onmessage?.({ data: { type: 'stop' } }) }
      finally { for (const undo of restore) undo() }
    })
    await import('../web/ios-worker.mjs?accessory=' + crypto.randomUUID())
    const send = async data => {
      await globalThis.onmessage({ data: structuredClone(data) })
      assert.deepEqual(errors, [])
    }
    const elements = type => frames.at(-1).tree.filter(page => page.type === type).flatMap(page => page.elements)
    const field = () => elements('MarkdownEditor').find(e => e.multiline)
    const tap = async (key, selectedRange) => {
      const input = field()
      const choices = input.inputAccessoryView.flatMap(e => [e, ...e.menu || []])
      const id = choices.find(e => e.system === key || e.text === key)?.action
      assert.ok(id, key)
      await send({ type: 'action', id, inputAccessory: { id: input.action, selectedRange } })
      const reply = frames.findLast(frame => frame.inputAccessoryID === id)
      assert.ok(reply, 'missing action acknowledgement for ' + key)
      return reply.tree.flatMap(page => page.elements).find(e => e.multiline)
    }
    await send({ type: 'start', program: binary, options })
    const noteCount = () => elements('SidebarView').find(e => e.text === 'Notes')?.badge
    const count = noteCount()
    assert.deepEqual(frames.at(-1).tree.filter(p => p.parent === 0).map(p => p.column),
      ['sidebar', 'detail', 'supplementary'])
    assert.ok(elements('NoteRow').some(e => e.text === 'Welcome to Axolotl' && e.action))
    assert.ok(elements('NoteRow').some(e => e.text === 'Markdown Cheatsheet' && e.action))
    const create = elements('NoteListView').find(e => e.children?.some(c => c.text === 'New Note'))
    assert.ok(create?.action)
    await send({ type: 'action', id: create.action })
    const input = field()
    assert.ok(input?.action)
    assert.ok(input.inputAccessoryView.some(e => e.system === 'bold'))
    const text = '🌐 Sample text 📝'
    const edit = send({ type: 'input', id: input.action, kind: input.kind, placeholder: input.text, text })
    const bold = tap('bold', { location: 10, length: 4 })
    const [, result] = await Promise.all([edit, bold])
    assert.equal(result.value, '🌐 Sample **text** 📝')
    assert.deepEqual(result.selectedRange, { location: 12, length: 4 })
    assert.equal(frames.filter(f => f.inputAccessoryID).length, 1)
    const quote = await tap('text.quote', result.selectedRange)
    assert.equal(quote.value, '> 🌐 Sample **text** 📝')
    const dismissed = await tap('keyboard.chevron.compact.down', quote.selectedRange)
    assert.equal(dismissed.resignedFirstResponder, true)
    await send({ type: 'restart' })
    assert.equal(frames.at(-1).inputAccessoryID, undefined)
    assert.equal(noteCount(), count + 1)
    const row = elements('NoteRow').find(e => e.text?.includes('Sample text') && e.action)
    assert.ok(row?.action)
    await send({ type: 'action', id: row.action })
    assert.equal(field().value, quote.value)
    assert.deepEqual(endpoints, ['/ios.wasm'])
    assert.equal(await digest(binary), app.hashes.executable)
    assert.equal(await digest(await readFile(archive)), app.hashes.ipa)
  })
}
