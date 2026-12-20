import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { rootCertificates } from 'node:tls'
import { openDex } from '../runtime/android/dex.mjs'
import { publicIssuers } from '../runtime/android/issuers.mjs'
import { dexProgram, readClassResource, readResourceFile, readResourceFont, readResourceXML,
  refreshResources, unpackAPK } from '../runtime/android/package.mjs'
import { byId, metrics } from '../runtime/devices.mjs'
import { openDexPreferences } from '../web/dex-preferences.mjs'

// Optional original APK, in demo mode only. Use node --permission with read
// access to this test, the APK, package.json, node_modules, web and runtime.
const file = process.env.WEB_SIM_TEST_COSMOS_APK
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

test('Cosmos · navigate a demo sheet, rename a chat and restore a queued message offline', {
  skip: file ? false : 'Set WEB_SIM_TEST_COSMOS_APK to the local APK with Try demo',
  timeout: 60000,
}, async t => {
  assert.equal(process.permission?.has('net'), false)
  assert.equal(process.permission.has('fs.write'), false)
  let attempts = 0, warnings = 0, clock = 10000
  t.mock.method(globalThis, 'fetch', () => { attempts++; throw new Error('Unexpected network request') })
  t.mock.method(performance, 'now', () => clock)
  const profile = crypto.randomUUID()
  const display = metrics(byId.get('pixel-7'))
  const bytes = new Uint8Array(await readFile(file))
  const revision = digest(bytes)
  const issuers = publicIssuers(rootCertificates).map(value => Buffer.from(value, 'base64'))
  const original = 'Review chat streaming reconnect path'
  const renamed = 'Offline demo'
  const draft = 'Local draft'
  let saved
  for (const visit of [0, 1, 2]) {
    // Start with a new program link, resource map, heap and app storage
    // handle. Only the encrypted browser records survive between visits.
    const { app, binary } = await unpackAPK(bytes)
    app.revision ??= revision
    const resources = { density: display.dpi, dark: false, strings: new Map() }
    const program = dexProgram(binary, resources)
    const { strings, resourceNames, resourceValues, resourceConfiguration, density, dark, ...verified } = resources
    Object.assign(app.android, verified)
    const prefs = await openDexPreferences(app, () => warnings++, profile)
    if (visit) assert.equal(digest(prefs.snapshot), saved)
    else assert.equal(prefs.snapshot, undefined)
    const actions = [], update = fn => actions.push(fn)
    let prompts = 0
    const labels = []
    const attachments = new Set()
    let drewAttachment = false
    const guest = openDex(program, app, {
      measure: (s, size) => s.length * size / 2, box() {}, label() {}, control() {},
      raster(action, id, x, y, w, h, rgba) {
        if (action === 2) attachments.delete(id)
        if (action === 5 && !x && !y && w === 1800 && h === 720 && rgba.length === w * h * 4) {
          assert.ok(rgba.some(byte => byte !== rgba[0]))
          attachments.add(id)
        }
      },
      operation(code, words, floats, label, target) {
        if (code === 12 && !target) labels.push(label)
        if (code === 20 && !target && attachments.has(words[8]) &&
            floats[6] > floats[4] && floats[7] > floats[5]) drewAttachment = true
      },
    }, strings, {
      profile, update, issuers, fetcher: globalThis.fetch,
      localHttp: verified.localHttp, verifiedBaseConfig: verified.verifiedBaseConfig,
      store: { async load() { return { cookies: [] } }, async save() {} },
    }, prefs, {
      update, cooperativeIO: true, resourceNames, resourceValues,
      offerURL(request, reply) {
        // Observe the real handoff without opening a page, using credentials
        // or printing the URL. Cancel, then simulate a provider denial.
        const url = new URL(request.url)
        assert.equal(request.type, 'authentication')
        assert.equal(url.protocol, 'https:')
        assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
        assert.equal(url.searchParams.get('code_challenge')?.length, 43)
        const state = url.searchParams.get('state')
        assert.ok(state && request.callback)
        if (++prompts === 1) reply()
        else reply(url.searchParams.get('redirect_uri') + '?error=access_denied&state=' + encodeURIComponent(state))
      },
      request: (_name, reply) => reply(false),
      classResource: path => readClassResource(binary, path),
      resourceXML: id => readResourceXML(binary, resources, id),
      resourceFont: (id, i) => readResourceFont(binary, resources, id, i),
      resourceFile: id => readResourceFile(binary, resources, id),
      selectResources: (dpi, dark) => refreshResources(binary, resources, dpi, dark),
    })
    async function advance(count) {
      for (let i = 0; i < count; i++) {
        await setImmediate()
        clock += 50
        if (guest.responsePending()) guest.continueResponse()
        else if (guest.slicedWork() || guest.wakeDelay() === 1) guest.wake()
        else for (const run of actions.splice(0, 16)) run()
        if (guest.responsePending()) continue
        guest.frame(clock)
        labels.length = 0
        guest.render()
      }
    }
    const find = label => guest.accessibility().find(n => !n.disabled && (n.actions & 16) && n.label?.includes(label))
    const field = () => guest.accessibility().find(n => n.role === 'android.widget.EditText' &&
      !n.disabled && (n.actions & 16))
    async function tap(label) {
      const node = typeof label === 'string' ? find(label) : label
      assert.ok(node, 'Expected a tappable demo control')
      const x = node.x + node.width / 2, y = node.y + node.height / 2
      assert.ok(guest.pointer(0, x, y))
      clock += 32
      assert.ok(guest.pointer(1, x, y))
      await advance(24)
    }
    // The demo publishes its file list as the simulated stream runs.
    const changedFile = () => guest.accessibility().find(n => !n.disabled && (n.actions & 16) &&
      n.width >= display.px * .95 && n.label?.toLowerCase().includes('reconnect'))
    async function expandChanges() {
      await tap('Session details')
      await tap('Changes')
      assert.ok(find('Overview'))
      const collapsed = find('Close details').y
      const x = display.px / 2, y = display.py * .9
      assert.ok(guest.pointer(0, x, y))
      for (let i = 1; i <= 12; i++) {
        clock += 18
        assert.ok(guest.pointer(2, x, y - display.py * i / 60))
        await advance(1)
      }
      clock += 30
      assert.ok(guest.pointer(1, x, y - display.py / 5))
      await advance(24)
      assert.ok(find('Close details').y < collapsed)
      return collapsed
    }
    async function openDiff() {
      await tap(changedFile())
      assert.ok(find('Back'))
      assert.ok(guest.accessibility().some(n => (n.actions & 16) && n.label?.toLowerCase().includes('diff')))
      guest.back()
      await advance(24)
      assert.ok(changedFile())
    }
    try {
      guest.connectivity(false, false)
      guest.configure(display, false)
      await advance(24)
      if (!visit) {
        await tap('Sign in with Augment')
        assert.equal(prompts, 1)
        await tap('Sign in with Augment')
        assert.equal(prompts, 2)
        assert.equal(attempts, 0)
        await tap('Try demo')
        await advance(32)
      }
      assert.equal(find('Try demo'), undefined)
      assert.ok(find('New session'))
      assert.ok(labels.includes('Mine'))
      if (visit < 2) assert.ok(find(original))
      if (!visit) {
        // Opening this demo builds a 113,521-unit string, then probes,
        // decodes and draws a PNG larger than a megapixel.
        await tap('Draft ADR')
        await advance(72)
        assert.ok(find('Session details'))
        assert.ok(labels.some(s => s.includes('ADR-014')))
        // The preview sits above the newest messages on Pixel 7.
        const x = display.px / 2, y = display.py * 0.3
        assert.ok(guest.pointer(0, x, y))
        for (let i = 1; i <= 10; i++) {
          clock += 18
          assert.ok(guest.pointer(2, x, y + display.py * i / 25))
          await advance(1)
        }
        assert.ok(guest.pointer(1, x, y + display.py * 0.4))
        await advance(24)
        assert.ok(drewAttachment)
        await tap('Back')
        assert.ok(find(original))
      }
      if (visit === 1) {
        await tap(original)
        assert.ok(labels.some(s => s.includes('Offline')))
        assert.ok(labels.some(s => s.includes('chat stream')))
        const collapsed = await expandChanges()
        for (let i = 0; i < 32 && !changedFile(); i++) await advance(10)
        await openDiff()
        await tap('Files')
        assert.ok(labels.some(s => s.includes('Workspace')) && labels.some(s => s.includes('Filter')))
        const workspaceRow = () => {
          const input = field()
          return input && guest.accessibility().find(n => !n.disabled && (n.actions & 16) &&
            n.y >= input.y + input.height && n.width >= display.px * .95)
        }
        assert.ok(workspaceRow())
        await tap(field())
        const filter = guest.editor()
        assert.ok(filter && !filter.secure)
        const absent = 'z_unlisted_entry_5'
        assert.ok(guest.edit(absent, absent.length, absent.length, filter.id))
        await advance(24)
        assert.ok(guest.editor()?.value === absent && !workspaceRow())
        assert.ok(guest.edit('', 0, 0, filter.id))
        await advance(24)
        await tap(workspaceRow())
        assert.ok(find('Back') && !field())
        guest.back()
        await advance(24)
        assert.ok(workspaceRow())
        await tap('Changes')
        // The guest's dialog callback first collapses the sheet, then
        // dismisses it. Neither Back should leave the conversation.
        guest.back()
        await advance(24)
        assert.equal(find('Close details').y, collapsed)
        assert.ok(find('Files'))
        guest.back()
        await advance(24)
        assert.ok(!find('Close details'))
        await tap('Session actions')
        await tap('Rename')
        await tap(field())
        const title = guest.editor()
        assert.ok(title && !title.secure && title.value.includes('Review chat'))
        assert.ok(guest.edit(renamed, renamed.length, renamed.length, title.id))
        await advance(24)
        await tap('Save')
        assert.ok(labels.includes(renamed))
        const composer = field()
        await tap(composer)
        const editor = guest.editor()
        assert.ok(editor?.multiline && !editor.secure && editor.id !== title.id)
        assert.ok(guest.keyboardHeight(650))
        await advance(24)
        assert.ok(field().y < composer.y)
        assert.ok(guest.edit(draft, draft.length, draft.length, editor.id))
        await advance(24)
        assert.ok(guest.editor()?.value === draft && labels.includes(draft))
        await tap('Queue message')
      }
      if (visit === 2) await tap(find(renamed) ?? find(original))
      if (visit) {
        // Both before and after a cold launch the draft has left the
        // editor and is a message awaiting delivery in the guest UI.
        assert.ok(!guest.editor()?.value)
        assert.ok(guest.accessibility().some(n => n.role === 'android.widget.TextView' && n.label === draft))
        assert.ok(labels.some(s => s.includes('Waiting')))
      }
      if (visit === 2) {
        // With the whole demo transcript retained, building a diff after
        // switching tabs used to exhaust the single-image value bank.
        await expandChanges()
        for (let i = 0; i < 64 && !labels.some(s => s.includes('stream_service')); i++) await advance(10)
        assert.ok(changedFile())
        for (let i = 0; i < 2; i++) {
          await tap('Files')
          await tap('Overview')
          await tap('Changes')
          await openDiff()
        }
      }
      guest.destroy()
      assert.equal(await prefs.flush(), true)
      assert.ok(prefs.snapshot?.byteLength)
      saved = digest(prefs.snapshot)
    } finally {
      guest.close()
      await prefs.dispose()
    }
  }
  assert.equal(warnings, 0)
  assert.equal(attempts, 0)
  assert.equal(digest(bytes), revision)
})
