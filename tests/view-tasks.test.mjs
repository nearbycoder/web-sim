import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId, metrics } from '../runtime/devices.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { unpackIPA } from '../runtime/ios/package.mjs'
import { Views } from '../runtime/ios/views.mjs'

const demo = process.env.WEB_SIM_TEST_DEMO_IPA
const duo = open => metrics(byId.get('iphone-duo'), open)
async function fixture(t, display, storage) {
  const { app, binary } = await unpackIPA(await readFile(demo))
  const oil = await loadOil(await readFile('public/ios.wasm'))
  class Observed extends Views {
    requests = 0
    protocolResponse(...args) {
      this.requests++
      return super.protocolResponse(...args)
    }
  }
  const guest = new Observed(await MUnicorn(), binary, {
    oil, display, storage, bundle: app.bundle, request: () => assert.fail('Unexpected host request'),
  })
  t.after(() => guest.close())
  const controls = () => guest.tree.flatMap(v => v.elements)
  const sessions = () => {
    const owners = new Set(guest.tree.filter(v => v.type === 'SessionRow').map(v => v.owner))
    return controls().filter(e => e.action && owners.has(e.action))
  }
  const open = () => guest.activate(sessions()[0].action)
  const composer = () => guest.tree.find(v => v.type === 'Composer')?.elements.find(e => e.kind === 'field')
  const chatTasks = () => {
    const owner = guest.views.find(v => v.type.name === 'ChatScreen')
    assert.ok(owner?.taskSlot)
    return [...guest.startedModifiers].flatMap(([slot, records]) =>
      slot.startsWith(owner.taskSlot + '/') ? records.map(r => r.task) : [])
  }
  function redraw(display = guest.options.display) {
    const before = guest.requests, active = chatTasks()
    Object.assign(guest.options, { display, tablet: display.pad })
    guest.begin()
    guest.refresh()
    guest.advance()
    const after = chatTasks()
    assert.equal(after.length, active.length)
    assert.ok(after.every(t => active.includes(t)))
    assert.equal(guest.requests, before)
  }
  guest.launch(app.bundle)
  guest.advance()
  const demoButton = controls().find(e => e.children?.some(c => /Try demo/i.test(c.text)))
  if (storage) assert.ok(!demoButton, 'Guest did not restore the saved demo session')
  else guest.activate(demoButton.action)
  return { guest, controls, open, sessions, composer, chatTasks, redraw }
}

test('local chat keeps its view tasks on redraw and restarts them after leaving the navigation route',
  { skip: !demo, timeout: 45000 }, async t => {
    const { guest, controls, open, composer, chatTasks, redraw } = await fixture(t, metrics(byId.get('iphone-15')))
    let previous = []
    const unsent = 'Test draft 🪐'
    for (let i = 0; i < 2; i++) {
      open()
      assert.equal(composer().value, i ? unsent : '')
      const active = chatTasks()
      assert.ok(active.length > 0)
      assert.ok(active.every(t => !previous.includes(t)))
      assert.ok(!guest.waiters.some(w => w.reason === 'sleep' && w.task?.viewTask && w.task.cancelled))
      redraw()
      if (!i) {
        guest.input(composer().action, unsent)
        assert.equal(composer().value, unsent)
        redraw(duo(true))
        assert.equal(composer().value, unsent)
        redraw(duo(false))
        assert.equal(composer().value, unsent)
      }
      guest.back()
      assert.ok(controls().some(e => e.kind === 'link'))
      assert.ok(active.every(t => t.cancelled))
      previous = active
    }
  })

test('split navigation isolates drafts and the guest restores a debounced preference on relaunch',
  { skip: !demo, timeout: 45000 }, async t => {
    const { guest, composer, chatTasks, sessions } = await fixture(t, duo(true))
    const title = e => e.children.filter(c => c.kind === 'text')
      .sort((a, b) => (b.font?.size || 0) - (a.font?.size || 0))[0]?.text
    const [first, second] = sessions().slice(0, 2).map(title)
    assert.ok(first && second && first !== second)
    const select = target => guest.activate(sessions().find(e => title(e) === target).action)
    select(first)
    const before = new Set(guest.waiters)
    const unsent = 'Unsent 🪐 ' + crypto.randomUUID()
    guest.input(composer().action, unsent)
    const save = guest.waiters.find(w => !before.has(w) && w.reason === 'sleep' && w.task?.viewTask)
    assert.ok(save && guest.resume(save))
    guest.advance()
    const storage = structuredClone({
      preferences: [...guest.prefs], files: [...guest.files], keychain: [...guest.keychain],
    })
    assert.ok(storage.preferences.some(([, value]) =>
      value instanceof Uint8Array && new TextDecoder().decode(value).includes(unsent)))
    const active = chatTasks()
    select(second)
    assert.ok(active.length && active.every(t => t.cancelled))
    assert.equal(composer().value, '')
    for (const type of ['UserBubble', 'MarkdownBlockView', 'ReplyActionsRow'])
      assert.ok(guest.tree.some(v => v.column === 'detail' && v.type === type && v.elements.length))
    select(first)
    assert.equal(composer().value, unsent)
    guest.close()
    const restored = await fixture(t, metrics(byId.get('iphone-15')), storage)
    restored.open()
    assert.equal(restored.composer().value, unsent)
  })

test('a wide launch preserves the guest route payload and rendered local reply through folding',
  { skip: !demo, timeout: 45000 }, async t => {
    const { guest, open, redraw } = await fixture(t, duo(true))
    open()
    const rendered = type => guest.tree.some(v => v.type === type && v.elements.length)
    // A protocol block can schedule its next chunk during advance().
    for (let i = 0; i < 12 && !rendered('ReplyActionsRow'); i++) {
      const [next] = guest.waiters.filter(w => w.reason === 'dispatch' && w.until - performance.now() < 1000)
        .sort((a, b) => a.until - b.until)
      if (!next) break
      if (guest.resume(next)) guest.advance()
    }
    function checkReply(column) {
      assert.ok(guest.tree.some(v => v.type === 'ChatTranscript' && v.column === column))
      assert.ok(rendered('UserBubble'))
      assert.ok(rendered('ReplyActionsRow'))
      assert.ok(rendered('MarkdownBlockView'))
    }
    checkReply('detail')
    redraw(duo(false))
    checkReply(undefined)
    redraw(duo(true))
    checkReply('detail')
  })
