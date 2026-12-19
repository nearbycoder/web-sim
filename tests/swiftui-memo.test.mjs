import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId, metrics } from '../runtime/devices.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { unpackIPA } from '../runtime/ios/package.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn(), oil = await loadOil(await readFile('public/ios.wasm'))
function fixture(t, opts = {}) {
  const guest = new Views(uc, arm64Fixture(words => words(0x200, 0xd65f03c0)), { oil, ...opts })
  t.after(() => guest.close())
  return guest
}

test('per-state-slot memoization invalidates only readers of the mutated slot', t => {
  const guest = fixture(t)
  const metaA = guest.frameworkType('ViewA', 0, 32)
  const metaB = guest.frameworkType('ViewB', 0, 32)
  const valA = guest.alloc(32), valB = guest.alloc(32)
  const slotA = guest.alloc(8), slotB = guest.alloc(8)
  const storeA = guest.alloc(8), storeB = guest.alloc(8)
  guest.put(storeA, 10)
  guest.put(storeB, 20)
  guest.states.set(slotA, { id: slotA, view: 0, type: guest.frameworkType('Si'), value: storeA })
  guest.states.set(slotB, { id: slotB, view: 1, type: guest.frameworkType('Si'), value: storeB })
  // Embed slot IDs into view values (mirrors LazyState/Binding storage)
  guest.put(valA + 24, slotA)
  guest.put(valB + 24, slotB)

  const runs = { A: 0, B: 0 }
  guest.call = fn => {
    if (fn === 0x1000) {
      runs.A++
      guest.noteStateRead(slotA)
      guest.element('text', { text: 'A=' + Number(guest.word(storeA)) })
    } else if (fn === 0x2000) {
      runs.B++
      guest.noteStateRead(slotB)
      guest.element('text', { text: 'B=' + Number(guest.word(storeB)) })
    }
  }
  const viewA = { meta: metaA, type: { name: 'ViewA' }, body: 0x1000, value: valA }
  const viewB = { meta: metaB, type: { name: 'ViewB' }, body: 0x2000, value: valB }
  guest.views = [viewA, viewB]
  guest.render()
  assert.deepEqual(runs, { A: 1, B: 1 })
  assert.equal(guest.tree[0].elements[0].text, 'A=10')
  assert.equal(guest.tree[1].elements[0].text, 'B=20')

  // Full dirty redraw with no mutations hits memo for both views
  guest.dirtyFrom = 0; guest.dirty = true; guest.refresh()
  assert.deepEqual(runs, { A: 1, B: 1 })

  // Mutate slotA via write_binding -> ONLY ViewA re-executes, ViewB hits memo!
  const nextVal = guest.alloc(8)
  guest.put(nextVal, 99)
  guest.setBinding(slotA, nextVal, 8)
  guest.dirtyFrom = 0; guest.dirty = true; guest.refresh()
  assert.deepEqual(runs, { A: 2, B: 1 })
  assert.equal(guest.tree[0].elements[0].text, 'A=99')
  assert.equal(guest.tree[1].elements[0].text, 'B=20')

  // Mutate slotB -> ONLY ViewB re-executes, ViewA hits memo!
  guest.put(nextVal, 42)
  guest.setBinding(slotB, nextVal, 8)
  guest.dirtyFrom = 0; guest.dirty = true; guest.refresh()
  assert.deepEqual(runs, { A: 2, B: 2 })
  assert.equal(guest.tree[0].elements[0].text, 'A=99')
  assert.equal(guest.tree[1].elements[0].text, 'B=42')
})

test('embedded state slot in view bytes still invalidates even without a JS read trap', t => {
  const guest = fixture(t)
  const metaA = guest.frameworkType('StubViewA', 0, 32)
  const metaB = guest.frameworkType('StubViewB', 0, 32)
  const valA = guest.alloc(32), valB = guest.alloc(32)
  const slotA = guest.alloc(8), slotB = guest.alloc(8)
  const storeA = guest.alloc(8), storeB = guest.alloc(8)
  guest.put(storeA, 0)
  guest.put(storeB, 0)
  guest.states.set(slotA, { id: slotA, view: 0, type: guest.frameworkType('Sb'), value: storeA })
  guest.states.set(slotB, { id: slotB, view: 1, type: guest.frameworkType('Sb'), value: storeB })
  guest.put(valA + 24, slotA)
  guest.put(valB + 24, slotB)

  const runs = { A: 0, B: 0 }
  // Deliberately do NOT call noteStateRead (simulates native ARM64 LazyState/Binding getter stub)
  guest.call = fn => {
    if (fn === 0x1000) {
      runs.A++
      guest.element('text', { text: 'expanded=' + guest.byte(storeA) })
    } else if (fn === 0x2000) {
      runs.B++
      guest.element('text', { text: 'other=' + guest.byte(storeB) })
    }
  }
  guest.views = [
    { meta: metaA, type: { name: 'StubViewA' }, body: 0x1000, value: valA },
    { meta: metaB, type: { name: 'StubViewB' }, body: 0x2000, value: valB },
  ]
  guest.render()
  assert.deepEqual(runs, { A: 1, B: 1 })

  const one = guest.alloc(8)
  guest.put8(one, 1)
  guest.setBinding(slotA, one, 1)
  guest.dirtyFrom = 0; guest.dirty = true; guest.refresh()
  assert.deepEqual(runs, { A: 2, B: 1 })
  assert.equal(guest.tree[0].elements[0].text, 'expanded=1')
  assert.equal(guest.tree[1].elements[0].text, 'other=0')
})

test('per-ObservationRegistrar invalidation only re-evaluates readers of the mutated registrar', t => {
  const guest = fixture(t)
  const registrar = '_$s11Observation0A9RegistrarV'
  const create = guest.symbol(registrar + 'ACycfC')
  const access = guest.symbol(registrar + '6access_7keyPathyx_s03KeyE0Cyxq_GtAA10ObservableRzr0_lF')
  const didSet = guest.symbol(registrar + '6didSet_7keyPathyx_s03KeyF0Cyxq_GtAA10ObservableRzr0_lF')

  const reg1 = guest.alloc(8), reg2 = guest.alloc(8)
  guest.call(create, { 8: reg1 })
  guest.call(create, { 8: reg2 })
  const meta1 = guest.frameworkType('Obs1', 0, 16)
  const meta2 = guest.frameworkType('Obs2', 0, 16)
  const val1 = guest.alloc(16), val2 = guest.alloc(16)
  guest.put(val1, 1); guest.put(val2, 2)

  let ver1 = 1, ver2 = 1
  const runs = { v1: 0, v2: 0 }
  const origCall = guest.call.bind(guest)
  guest.call = (fn, regs) => {
    if (fn === 0x3000) {
      runs.v1++
      origCall(access, { 1: guest.alloc(16), 20: reg1 })
      guest.element('text', { text: 'r1=' + ver1 })
      return [0n]
    }
    if (fn === 0x4000) {
      runs.v2++
      origCall(access, { 1: guest.alloc(16), 20: reg2 })
      guest.element('text', { text: 'r2=' + ver2 })
      return [0n]
    }
    return origCall(fn, regs)
  }

  guest.views = [
    { meta: meta1, type: { name: 'Obs1' }, body: 0x3000, value: val1 },
    { meta: meta2, type: { name: 'Obs2' }, body: 0x4000, value: val2 },
  ]
  guest.render()
  assert.deepEqual(runs, { v1: 1, v2: 1 })

  // Mutate only reg1
  ver1 = 2
  origCall(didSet, { 1: guest.alloc(16), 20: reg1 })
  guest.dirtyFrom = 0; guest.dirty = true; guest.refresh()
  assert.deepEqual(runs, { v1: 2, v2: 1 })
  assert.equal(guest.tree[0].elements[0].text, 'r1=2')
  assert.equal(guest.tree[1].elements[0].text, 'r2=1')

  // Mutate only reg2
  ver2 = 3
  origCall(didSet, { 1: guest.alloc(16), 20: reg2 })
  guest.dirtyFrom = 0; guest.dirty = true; guest.refresh()
  assert.deepEqual(runs, { v1: 2, v2: 2 })
  assert.equal(guest.tree[1].elements[0].text, 'r2=3')
})

test('dark mode and opaque mutations invalidate dependent views while preserving pure/independent memo hits', t => {
  const guest = fixture(t)
  const metaDark = guest.frameworkType('DarkReader', 0, 16)
  const metaPure = guest.frameworkType('PureView', 0, 16)
  const metaOpaque = guest.frameworkType('OpaqueView', 0, 16)
  const vDark = guest.alloc(16), vPure = guest.alloc(16), vOpaque = guest.alloc(16)
  guest.put(vDark, 1); guest.put(vPure, 2); guest.put(vOpaque, 3)

  let opaqueVal = 'v1'
  const runs = { dark: 0, pure: 0, opaque: 0 }
  guest.call = fn => {
    if (fn === 0x5000) {
      runs.dark++
      guest.noteDarkRead()
      guest.element('text', { text: guest.options.dark ? 'dark' : 'light' })
    } else if (fn === 0x6000) {
      runs.pure++
      guest.element('text', { text: 'static' })
    } else if (fn === 0x7000) {
      runs.opaque++
      guest.noteBodyDynamic(false)
      guest.element('text', { text: opaqueVal })
    }
  }
  guest.views = [
    { meta: metaDark, type: { name: 'DarkReader' }, body: 0x5000, value: vDark },
    { meta: metaPure, type: { name: 'PureView' }, body: 0x6000, value: vPure },
    { meta: metaOpaque, type: { name: 'OpaqueView' }, body: 0x7000, value: vOpaque },
  ]
  guest.render()
  assert.deepEqual(runs, { dark: 1, pure: 1, opaque: 1 })
  assert.equal(guest.tree[0].elements[0].text, 'light')

  // Toggling dark mode invalidates DarkReader, NOT PureView or OpaqueView
  guest.options.dark = true
  guest.dirtyFrom = 0; guest.dirty = true; guest.refresh()
  assert.deepEqual(runs, { dark: 2, pure: 1, opaque: 1 })
  assert.equal(guest.tree[0].elements[0].text, 'dark')

  // Opaque mutation invalidates OpaqueView, NOT DarkReader or PureView
  opaqueVal = 'v2'
  guest.bumpMutation()
  guest.dirtyFrom = 0; guest.dirty = true; guest.refresh()
  assert.deepEqual(runs, { dark: 2, pure: 1, opaque: 2 })
  assert.equal(guest.tree[2].elements[0].text, 'v2')
})

const demo = process.env.WEB_SIM_TEST_DEMO_IPA
test('Cosmos iOS composer typing reuses unchanged chat subtrees and dark mode matches full redraw identically',
  { skip: !demo, timeout: 60000 }, async t => {
    const { app, binary, resources } = await unpackIPA(await readFile(demo))
    class Measured extends Views {
      execs = new Map()
      renderBody(view, page) {
        const c0 = this.calls
        const out = super.renderBody(view, page)
        if (this.calls > c0) this.execs.set(page.type, (this.execs.get(page.type) || 0) + 1)
        return out
      }
    }
    const guest = new Measured(uc, binary, {
      oil, resources, app, bundle: app.bundle,
      display: metrics(byId.get('iphone-18-pro')),
      request: () => ({ error: -1009 }),
    })
    t.after(() => guest.close())

    const controls = () => guest.tree.flatMap(p => p.elements)
    const rows = type => guest.tree.filter(p => p.type === type)
    guest.launch(app.bundle)
    guest.advance()
    guest.activate(controls().find(e => e.children?.some(c => /^try demo$/i.test(c.text))).action)
    guest.activate(controls().find(e => e.kind === 'link').action)
    for (let i = 0; i < 20 && !rows('ReplyActionsRow').length; i++) {
      const next = guest.waiters.filter(w => w.reason === 'dispatch' && w.until - performance.now() < 1000)
        .sort((a, b) => a.until - b.until)[0]
      if (!next) break
      guest.resume(next)
      guest.advance()
    }
    assert.ok(rows('MarkdownBlockView').length >= 10)
    assert.ok(rows('CodeBlockView').length >= 2)

    // Typing multiple keystrokes in Composer must NOT re-execute MarkdownBlockView,
    // TableBlockView, CodeBlockView, ReplyActionsRow, LiveMarkdown, or MarkdownView!
    const composer = () => rows('Composer').flatMap(p => p.elements)
    guest.execs.clear()
    for (const s of ['H', 'He', 'Hel', 'Hello']) {
      guest.input(composer().find(e => e.kind === 'field').action, s)
    }
    assert.equal(composer().find(e => e.kind === 'field').value, 'Hello')
    for (const cached of ['MarkdownBlockView', 'TableBlockView', 'CodeBlockView', 'ReplyActionsRow', 'LiveMarkdown', 'MarkdownView']) {
      assert.equal(guest.execs.get(cached) || 0, 0, `${cached} should hit memo during Composer input`)
    }

    // Memoized dark mode redraw must produce the EXACT same tree as an unmemoized redraw
    guest.options.dark = true
    guest.begin(); guest.dirtyFrom = 0; guest.dirty = true; guest.refresh()
    const memoDark = JSON.stringify(guest.tree)
    guest.clearMemo()
    guest.begin(); guest.dirtyFrom = 0; guest.dirty = true; guest.refresh()
    const coldDark = JSON.stringify(guest.tree)
    assert.equal(memoDark, coldDark, 'Memoized dark mode tree must match unmemoized dark mode tree exactly')
  })
