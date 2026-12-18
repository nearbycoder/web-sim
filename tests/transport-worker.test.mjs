import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import 'fake-indexeddb/auto'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId, metrics } from '../runtime/devices.mjs'
import { pack, unpack } from '../runtime/http-protocol.mjs'
import { unpackIPA } from '../runtime/ios/package.mjs'
import { openAppStorage } from '../web/storage.mjs'

// Exercise the actual worker queue, guest CPU, framework adapters and store.
// Only worker globals and the network boundary are substituted. Never forward
// a guest request, print its contents or include a private IPA in fixtures.
const demo = process.env.WEB_SIM_TEST_DEMO_IPA
test('worker resumes authentication, permissions and search, then restores or clears a local demo',
  { skip: !demo, timeout: 45000 }, async t => {
  const { app, binary, resources } = await unpackIPA(await readFile(demo))
  const profile = crypto.randomUUID(), display = metrics(byId.get('iphone-18-pro'))
  const options = { app, bundle: app.bundle, resources, display, profile, tablet: display.pad, dark: false }
  const store = await openAppStorage(profile, app)
  const reports = [], requests = [], writes = []
  let frame, permission, auth, failed = false, delivered = false, notify
  const globals = {
    MUnicorn, importScripts() {}, onmessage: undefined,
    fetch: async (path, init) => {
      if (path === '/ios.wasm') return new Response(await readFile('public/ios.wasm'))
      if (path !== '/api/http') throw new Error('This test only accepts the local transport.')
      const request = unpack(init.body)
      requests.push(request.method === 'POST' && request.body.length > 0)
      return new Response(pack({ error: -1009 }))
    },
    postMessage(message) {
      const data = structuredClone(message)
      if (data.type === 'error') failed = true
      if (data.type === 'authentication') auth = data
      if (data.type === 'permission') permission = data.permission
      if (data.type === 'frame') {
        frame = data
        reports.push(JSON.stringify([data.diagnostics, data.events]))
        writes.push(...data.events.filter(e => e.kind === 'clipboard.write'))
        if (data.events.some(e => e.kind === 'network.response' && e.error === -1009)) delivered = true
      }
      notify?.()
    },
  }
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else delete globalThis[key]
    })
  }
  await import('../web/ios-worker.mjs')
  async function send(type, payload) {
    await globalThis.onmessage({ data: structuredClone({ type, ...payload }) })
    assert.equal(failed, false, 'Guest worker reported an error')
  }
  async function waitFor(predicate) {
    if (predicate()) return
    const { promise, resolve, reject } = Promise.withResolvers()
    const timeout = setTimeout(() => reject(new Error('No matching guest frame arrived.')), 10000)
    notify = () => {
      if (failed) reject(new Error('Guest worker reported an error'))
      else if (predicate()) resolve()
    }
    try { await promise } finally { clearTimeout(timeout); notify = undefined }
  }
  const elements = () => frame.tree.flatMap(view => view.elements)
  const button = label => elements().find(e => e.children?.some(child => label.test(child.text)))?.action
  const control = kind => elements().find(e => e.kind === kind)?.action

  await send('start', { program: binary, options })
  assert.equal(frame.diagnostics.phase, 'running')
  const signIn = button(/sign in/i)
  assert.ok(signIn)
  await send('action', { id: signIn })
  assert.ok(auth?.id)
  await send('authentication', { id: auth.id, error: 1 })
  assert.equal(requests.length, 0)
  await send('action', { id: button(/sign in/i) })
  assert.ok(URL.canParse(auth.url))
  const params = new URL(auth.url).searchParams
  assert.ok(params.has('state') && URL.canParse(params.get('redirect_uri')))
  const callback = new URL(params.get('redirect_uri'))
  callback.searchParams.set('state', params.get('state'))
  callback.searchParams.set('code', 'test-only')
  await send('authentication', { id: auth.id, url: callback.href })
  await waitFor(() => delivered)
  assert.deepEqual(requests, [true])

  await send('action', { id: button(/try demo/i) })
  assert.equal(permission, 'notifications')
  await send('permission', { permission, granted: true })
  assert.ok(control('link'))
  const saved = await store.load()
  assert.ok(saved.preferences.length && saved.keychain.length)
  const views = frame.diagnostics.views
  assert.equal(new Set(views).size, views.length)
  assert.ok(views.length < frame.tree.length)
  assert.equal(typeof frame.canGoBack, 'boolean')

  const query = crypto.randomUUID()
  const row = elements().find(e => e.kind === 'link')
  const rename = row.menu?.find(e => e.children?.some(c => /^rename(?:…|\.\.\.)?$/i.test(c.text)))
  if (rename) {
    await send('action', { id: rename.action })
    assert.equal(frame.alert?.kind, 'alert')
    const editor = frame.alert.elements.find(e => e.kind === 'field')
    assert.ok(editor)
    await send('input', { id: editor.action, text: query, kind: editor.kind, placeholder: editor.text })
    assert.ok(frame.alert?.elements.some(e => e.kind === 'field' && e.value === query))
    const cancel = frame.alert.elements.find(e => e.role === 'cancel')
    assert.ok(cancel?.action)
    await send('action', { id: cancel.action })
    assert.ok(!frame.alert && control('link'))
  }
  const search = elements().find(e => e.kind === 'search')
  const field = { id: search.action, kind: search.kind, placeholder: search.text }
  await Promise.all([
    send('input', { ...field, text: query.slice(0, 6) }),
    send('input', { ...field, text: query }),
  ])
  await waitFor(() => control('search') && !control('link'))
  assert.ok(elements().some(e => e.kind === 'search' && e.value === query))
  await send('input', { id: control('search'), text: '' })
  await waitFor(() => control('link'))
  await send('action', { id: control('link') })
  assert.equal(frame.canGoBack, true)
  const copy = name => elements().find(e => e.accessibility === name)?.action
  await waitFor(() => copy('Copy code') && copy('Copy response'))
  const firstCode = frame.tree.find(p => p.type === 'CodeBlockView').elements.at(-1).text
  assert.ok(firstCode)
  await send('action', { id: copy('Copy code') })
  await send('action', { id: copy('Copy response') })
  assert.equal(writes.length, 2)
  assert.deepEqual(writes[0], { kind: 'clipboard.write', changeCount: 1, length: firstCode.length })
  assert.ok(writes[1].changeCount === 2 && writes[1].length > firstCode.length)
  assert.deepEqual(Object.keys(writes[1]).sort(), ['changeCount', 'kind', 'length'])
  // The guest reorders the inset controls when a draft becomes nonempty.
  // Replay two queued keystrokes with the first frame's action ID. Open
  // the menus but never select a file, change a model or send a message.
  const inlineEditor = () => elements().find(e => e.kind === 'field' && e.placement === 'bottomBar')
  const insetButton = name => elements().find(e => e.kind === 'button' && e.placement === 'bottomBar' && e.accessibility === name)
  const attachments = insetButton('Add attachment')
  assert.ok(attachments?.children?.some(e => e.system === 'plus'))
  await send('action', { id: attachments.action })
  assert.ok(frame.menu?.filter(e => e.kind === 'button').length >= 2)
  await send('back')
  assert.ok(!frame.menu && inlineEditor())
  const composer = inlineEditor()
  assert.ok(composer?.multiline && composer.identifier)
  const editor = { id: composer.action, kind: composer.kind, placeholder: composer.text, identifier: composer.identifier }
  await Promise.all([
    send('input', { ...editor, text: query.slice(0, 2) }),
    send('input', { ...editor, text: query }),
  ])
  assert.ok(inlineEditor()?.value === query)
  await send('input', { ...editor, id: inlineEditor().action, identifier: crypto.randomUUID(), text: 'wrong target' })
  assert.ok(inlineEditor()?.value === query)
  const settings = insetButton('Model and tools')
  assert.ok(insetButton('Add attachment') && settings?.action)
  await send('action', { id: settings.action })
  assert.ok(frame.tree.some(page => page.sheet && page.elements.length))
  await send('back')
  assert.ok(inlineEditor()?.value === query)
  await send('input', { ...editor, id: inlineEditor().action, text: '' })
  assert.ok(inlineEditor()?.value === '')
  await send('back')
  assert.ok(control('link'))
  await send('refresh')
  await send('resize', { display: metrics(byId.get('iphone-duo'), true) })
  await send('restart')
  // The wide sidebar presents a button that selects its detail in place.
  assert.ok(elements().some(e => e.kind === 'button' && e.action &&
    frame.tree.some(page => page.type === 'SessionRow' && page.owner === e.action)))
  assert.ok(!button(/try demo/i))
  await send('clear')
  assert.ok(button(/try demo/i))
  assert.equal(requests.length, 1)
  for (const report of reports) {
    for (const value of [auth.url, callback.href, params.get('state'), query, firstCode, 'test-only'])
      assert.ok(!report.includes(value), 'Worker diagnostics included private content')
  }
})
