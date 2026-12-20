import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import 'fake-indexeddb/auto'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId, metrics } from '../runtime/devices.mjs'
import { digest, unpackIPA } from '../runtime/ios/package.mjs'

test('Dabble posts a restored reminder once through the foreground worker after its due time passes in suspension',
  { timeout: 30000 }, async t => {
    let bytes
    try { bytes = new Uint8Array(await readFile('.work/github-ipas/Dabble-iOS-unsigned.ipa')) }
    catch (error) {
      if (error.code !== 'ENOENT') throw error
      return t.skip('Local unsigned Dabble IPA unavailable')
    }
    const { app, binary, resources, images } = await unpackIPA(bytes)
    const display = metrics(byId.get('iphone-18-pro'), false, false)
    const options = { app, resources, images, display, bundle: app.bundle, profile: crypto.randomUUID(),
      permissions: { notifications: 'ask' }, online: false, airplane: true, epoch: 1,
      locale: 'en-US', timeZone: 'America/Los_Angeles' }
    let now = 0, id = 0
    const wall = Date.parse('2032-03-13T18:00:00Z')
    const due = Date.parse('2032-03-15T17:45:00Z') - wall
    const pending = new Map(), messages = [], requests = []
    t.mock.method(Date, 'now', () => wall + now)
    t.mock.method(performance, 'now', () => now)
    // Use the real worker's timer queue and storage, with a deterministic
    // host clock and no host access to notifications or the network.
    const globals = {
      MUnicorn, importScripts() {}, onmessage: undefined,
      postMessage: message => messages.push(structuredClone(message)),
      async fetch(path) {
        if (path !== '/ios.wasm') { requests.push(path); throw Error('Offline') }
        return new Response(await readFile('public/ios.wasm'))
      },
      setTimeout(fn, delay) { pending.set(++id, { fn, when: now + delay }); return id },
      clearTimeout(token) { pending.delete(token) },
    }
    for (const [key, value] of Object.entries(globals)) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, key)
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
      t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key))
    }
    await import('../web/ios-worker.mjs?dabble-reminder')
    const all = type => messages.filter(m => m.type === type)
    const send = async (type, body) => {
      await globalThis.onmessage({ data: { type, ...body } })
      assert.deepEqual(all('error'), [])
    }
    async function until(deadline) {
      for (let count = 0; ; count++) {
        const next = [...pending].sort((a, b) => a[1].when - b[1].when)[0]
        if (!next || next[1].when > deadline) break
        assert.ok(count < 100, 'Guest timers did not settle')
        pending.delete(next[0])
        now = next[1].when
        await next[1].fn()
        assert.deepEqual(all('error'), [])
      }
      now = deadline
    }
    function field(page, kind, text) {
      const nodes = all('frame').at(-1).tree.filter(p => p.type === page).flatMap(p => p.elements)
      const matches = nodes.filter(el => el.kind === kind && (el.text === text || el.system === text ||
        el.children?.some(c => c.text === text || c.system === text)))
      assert.equal(matches.length, 1, 'Expected ' + text + ' on ' + page)
      return matches[0]
    }
    const tap = (page, kind, text) => send('action', { id: field(page, kind, text).action })
    const input = (page, kind, placeholder, text) => {
      const { action, identifier } = field(page, kind, placeholder)
      return send('input', { id: action, kind, identifier, placeholder, text })
    }
    try {
      await send('start', { options, program: binary })
      const [prompt] = all('permission')
      assert.equal(prompt.permission, 'notifications')
      await send('permission', { ...prompt, granted: true })
      await until(3000)
      await tap('HomeView', 'button', 'New To-Do')
      await input('EditableText', 'field', 'New To-Do', 'Bring boots')
      await tap('ToDoDetailView', 'button', 'calendar')
      await tap('WhenPicker', 'toggle', 'Add Reminder')
      const picker = label => field('WhenPicker', 'datepicker', label)
      const date = picker('Date')
      assert.equal(date.components, 1)
      assert.equal(date.minWall, '2032-03-13T00:00')
      assert.equal(picker('Time').components, 2)
      await send('input', { id: date.action + 200, kind: 'datepicker', placeholder: 'Date', text: '2032-03-18' })
      await send('input', { id: date.action, text: '2032-03-18' })
      await input('WhenPicker', 'datepicker', 'Date', '2032-03-12')
      assert.equal(picker('Date').value, date.value)
      // Pacific daylight time begins between the launch and the reminder.
      await input('WhenPicker', 'datepicker', 'Date', '2032-03-15')
      assert.equal(picker('Date').wallValue, '2032-03-15T00:00')
      assert.equal(picker('Date').value, '2032-03-15T07:00:00.000Z')
      await input('WhenPicker', 'datepicker', 'Time', picker('Time').wallValue.slice(0, 11) + '10:45')
      assert.equal(picker('Time').wallValue.slice(11), '10:45')
      await tap('WhenPicker', 'button', 'Done')
      await tap('ToDoDetailView', 'button', 'Done')
      await until(8000)
      const first = [...pending.values()].find(item => item.when === due)
      assert.ok(first)
      await send('restart', { epoch: 2 })
      await until(13000)
      assert.equal(all('permission').length, 1)
      assert.equal([...pending.values()].filter(item => item.when === due).length, 1)
      await until(due - 100)
      await send('pause')
      await until(due + 5000)
      assert.deepEqual(all('notification'), [])
      await send('resume')
      await first.fn()
      assert.deepEqual(all('notification'), [])
      await until(due + 10000)
      const posts = all('notification')
      assert.equal(posts.length, 1)
      assert.equal(posts[0].epoch, 2)
      assert.equal(posts[0].title, 'Bring boots')
      assert.equal(posts[0].body, 'Reminder')
      assert.equal(posts[0].identifier, 'dabble.reminder.' + posts[0].data.id)
      assert.equal(posts[0].reply, false)
      assert.deepEqual(all('authentication'), [])
      assert.deepEqual(all('external'), [])
      assert.deepEqual(requests, [])
    } finally {
      await send('stop')
    }
    assert.equal(pending.size, 0)
    assert.equal(await digest(binary), app.hashes.executable)
    assert.equal(await digest(bytes), app.hashes.ipa)
  })
