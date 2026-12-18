import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId, metrics } from '../runtime/devices.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { digest, unpackIPA } from '../runtime/ios/package.mjs'
import { Views } from '../runtime/ios/views.mjs'

const demo = process.env.WEB_SIM_TEST_DEMO_IPA
test('a local demo renders three inbox rows across compact and split layouts and handles mark-all-read',
  { skip: !demo, timeout: 45000 }, async t => {
    const { app, binary } = await unpackIPA(await readFile(demo))
    const oil = await loadOil(await readFile('public/ios.wasm'))
    const display = metrics(byId.get('iphone-15'))
    let loads = 0, unreadCount
    class Observed extends Views {
      protocolResponse(request, ...rest) {
        const reply = super.protocolResponse(request, ...rest)
        if (new URL(this.objects.get(request.url).value).pathname.endsWith('/ListInAppNotifications')) {
          loads++
          unreadCount = JSON.parse(new TextDecoder().decode(reply.body)).unreadCount
        }
        return reply
      }
    }
    const guest = new Observed(await MUnicorn(), binary, {
      oil, display, bundle: app.bundle, request: () => ({ error: -1009 }),
    })
    t.after(() => guest.close())
    function fold(open) {
      const display = metrics(byId.get('iphone-duo'), open)
      Object.assign(guest.options, { display, tablet: display.pad })
      guest.begin()
      guest.refresh()
      guest.advance()
    }
    const controls = () => guest.tree.flatMap(page => page.elements)
    const bell = () => controls().find(e => e.accessibility?.startsWith('Inbox'))
    const button = pattern => controls().find(e => e.kind === 'button' && e.children?.some(c => pattern.test(c.text)))
    function rows(column) {
      const page = guest.tree.find(page => page.elements.some(e => e.kind === 'title' && e.text === 'Inbox'))
      assert.equal(page?.column, column)
      const rows = page.elements.filter(e => e.kind === 'button' && e.children.some(c => c.kind === 'image'))
      assert.equal(rows.length, 3)
      assert.ok(rows.every(e => guest.actions.has(e.action)))
      return rows.map(row => row.children.find(c => c.kind === 'text')?.text)
    }
    guest.launch(app.bundle)
    guest.advance()
    guest.activate(button(/Try demo/i).action)
    assert.ok(unreadCount > 0)
    assert.equal(bell().accessibility, 'Inbox, ' + unreadCount + ' unread')
    guest.activate(bell().action)
    const initial = rows()
    assert.equal(new Set(initial).size, 3)
    guest.back()
    assert.ok(bell())
    fold(true)
    guest.activate(bell().action)
    assert.deepEqual(rows('detail'), initial)
    assert.ok(guest.tree.some(page => page.column === 'sidebar'))
    fold(false)
    assert.deepEqual(rows(), initial)
    guest.activate(button(/Mark all read/i).action)
    assert.deepEqual(rows(), initial)
    assert.equal(button(/Mark all read/i), undefined)
    guest.back()
    assert.equal(bell()?.accessibility, 'Inbox')
    const before = loads
    guest.activate(bell().action)
    assert.equal(loads, before + 1)
    for (const [name, destination] of [[/Repair/, 'AutomationsView'], [/View comment/, 'VFSFileSheet'], [/Grant access/, 'GrantAccessSheet']]) {
      guest.activate(button(name).action)
      assert.ok(guest.tree.some(page => page.type === destination), destination)
      if (destination === 'GrantAccessSheet') {
        const picker = guest.tree.find(page => page.type === destination).elements.find(e => e.kind === 'picker')
        assert.deepEqual(picker.children.map(e => e.text), ['Can view', 'Can edit'])
        assert.ok(picker.children.every(e => guest.actions.has(e.action)))
      }
      guest.back()
      assert.deepEqual(rows(), initial)
      assert.equal(guest.canGoBack, true)
    }
    guest.back()
    // The new Inbox task consults the app's protocol again. Its fixture
    // may return the original unread flags on each new visit.
    assert.match(bell()?.accessibility, /^Inbox\b/)
    assert.equal(await digest(binary), app.hashes.executable)
  })
