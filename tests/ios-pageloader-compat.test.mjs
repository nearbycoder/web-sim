import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId, metrics } from '../runtime/devices.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { unpackIPA } from '../runtime/ios/package.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { views } from '../runtime/ios/views-wasm.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn(), oil = await loadOil(await readFile('public/ios.wasm'))
const demo = process.env.WEB_SIM_TEST_DEMO_IPA

const { outputFiles } = buildSync({
  stdin: { contents: `export { IOSScroll } from './web/ios-scroll'`, resolveDir: process.cwd() },
  bundle: true, format: 'iife', globalName: 'scrollBundle', write: false,
})
const scrollRealm = { clearTimeout }
runInNewContext(outputFiles[0].text, scrollRealm)
const { IOSScroll } = scrollRealm.scrollBundle

function fixture(t, opts = {}) {
  const guest = new Views(uc, arm64Fixture(words => words(0x200, 0xd65f03c0)), { oil, ...opts })
  t.after(() => guest.close())
  return guest
}

test('ProgressView is never stuck in pure/subtree memo and disappears once loading completes', t => {
  const guest = fixture(t)
  const meta = guest.frameworkType('LoaderView', 0, 32)
  const val = guest.alloc(32)
  let loading = true
  let bodyRuns = 0

  guest.call = fn => {
    if (fn === 0x1000) {
      bodyRuns++
      if (loading) {
        guest.element('progress', {})
      } else {
        guest.element('text', { text: 'Loaded content' })
      }
    }
  }
  guest.views = [{ meta, type: { name: 'LoaderView' }, body: 0x1000, value: val }]
  guest.render()
  assert.equal(bodyRuns, 1)
  assert.deepEqual(guest.tree[0].elements, [{ kind: 'progress' }])

  // Even without calling bumpMutation/noteStateMutation, a view that emitted a
  // ProgressView must re-evaluate on redraw so loading spinners can never stick in memo.
  loading = false
  guest.dirtyFrom = 0; guest.dirty = true; guest.refresh()
  assert.equal(bodyRuns, 2)
  assert.deepEqual(guest.tree[0].elements, [{ kind: 'text', text: 'Loaded content' }])
})

test('ProgressView(value:total:) emits determinate value/total and indeterminate when nil', t => {
  const guest = fixture(t)
  const sym = guest.symbol('_$s7SwiftUI12ProgressViewV5value5totalACyAA05EmptyD0VAGGqd__Sg_qd__tcAGRszAGRs_SBRd__lufC')
  const doubleMeta = guest.frameworkType('Sd', 0, 8)
  const opt = guest.alloc(16), tot = guest.alloc(8), out = guest.alloc(16)
  guest.page = { type: 'Test', elements: [] }

  // Determinate: .some(0.35) of 1.0
  const writeF64 = (addr, n) => {
    const b = new ArrayBuffer(8)
    new DataView(b).setFloat64(0, n, true)
    guest.write(addr, new Uint8Array(b))
  }
  writeF64(opt, 0.35)
  guest.put8(opt + 8, 0) // .some
  writeF64(tot, 1.0)
  guest.call(sym, { 0: opt, 1: tot, 2: doubleMeta, 8: out })
  assert.deepEqual(guest.page.elements[0], { kind: 'progress', value: 0.35, total: 1 })

  // Indeterminate: .none
  guest.put8(opt + 8, 1) // .none
  guest.call(sym, { 0: opt, 1: tot, 2: doubleMeta, 8: out })
  assert.deepEqual(guest.page.elements[1], { kind: 'progress' })
})

test('View.opacity(_:) and View.hidden() suppress invisible elements without breaking visible ones', t => {
  const guest = fixture(t)
  const opacitySym = guest.symbol('_$s7SwiftUI4ViewPAAE7opacityyQrSdF')
  const hiddenSym = guest.symbol('_$s7SwiftUI4ViewPAAE6hiddenQryF')
  const selfBuf = guest.alloc(16), out = guest.alloc(16)
  guest.page = { type: 'Test', elements: [] }

  // Invisible ProgressView via .opacity(0)
  const p0 = guest.element('progress', {})
  guest.put(selfBuf, p0)
  guest.double(0, 0)
  guest.call(opacitySym, { 8: out, 20: selfBuf })
  assert.equal(guest.page.elements[0].opacity, 0)
  assert.equal(guest.page.elements[0].hidden, true)

  // Translucent Text via .opacity(0.6) stays visible
  const t1 = guest.element('text', { text: 'Half' })
  guest.put(selfBuf, t1)
  guest.double(0, 0.6)
  guest.call(opacitySym, { 8: out, 20: selfBuf })
  assert.equal(guest.page.elements[1].opacity, 0.6)
  assert.equal(guest.page.elements[1].hidden, undefined)

  // Hidden ProgressView via .hidden()
  const p2 = guest.element('progress', {})
  guest.put(selfBuf, p2)
  guest.call(hiddenSym, { 8: out, 20: selfBuf })
  assert.equal(guest.page.elements[2].hidden, true)
})

test('defaultScrollAnchor sets page.anchor and IOSScroll anchors bottom-anchored panes on open and growth', () => {
  const phone = metrics(byId.get('iphone-15'))
  const scroll = new IOSScroll()

  // Initial open of a bottom-anchored chat transcript (e.g. ChatTranscript)
  const sceneA = {
    tree: [
      { type: 'ChatScreen', elements: [{ kind: 'title', text: 'Sentry Spend Reduction' }] },
      { type: 'ChatTranscript', anchor: 'bottom', elements: [{ kind: 'progress' }, { kind: 'text', text: 'Reply' }] },
    ],
    colors: [],
  }
  scroll.update(sceneA, phone)
  assert.equal(scroll.isBottomAnchored('content'), true)
  scroll.rangeChanged = false
  scroll.limit('content', 420)
  assert.equal(scroll.position('content'), 420)
  assert.equal(scroll.rangeChanged, true)

  // New message grows maxScroll while user is near the bottom -> stays pinned to bottom
  scroll.rangeChanged = false
  scroll.limit('content', 600)
  assert.equal(scroll.position('content'), 600)
  assert.equal(scroll.rangeChanged, true)

  // User scrolls up away from the bottom -> subsequent growth does NOT yank them back down
  scroll.pan(100)
  assert.equal(scroll.position('content'), 100)
  scroll.rangeChanged = false
  scroll.limit('content', 750)
  assert.equal(scroll.position('content'), 100)
  assert.equal(scroll.rangeChanged, false)

  // Opening a different bottom-anchored conversation anchors the new session at the bottom
  const sceneB = {
    tree: [
      { type: 'ChatScreen', elements: [{ kind: 'title', text: 'Another Session' }] },
      { type: 'ChatTranscript', anchor: 'bottom', elements: [{ kind: 'text', text: 'Hello' }] },
    ],
    colors: [],
  }
  scroll.update(sceneB, phone)
  scroll.rangeChanged = false
  scroll.limit('content', 300)
  assert.equal(scroll.position('content'), 300)
  assert.equal(scroll.rangeChanged, true)
})

test('Menu normalizes Section dividers and explicit Dividers without leading, trailing, or duplicate dividers', t => {
  const guest = fixture(t)
  const dividerSym = guest.symbol('_$s7SwiftUI7DividerVACycfC')
  const sectionSym = guest.symbol('_$s7SwiftUI7SectionV6create10isExpanded7content6header6footerACyxq_q0_GAA7BindingVySbGSg_q_xq0_tFZ')
  const roleBtnSym = guest.symbol('_$s7SwiftUI6ButtonV4role6action5labelACyxGAA0C4RoleVSg_yycxyXEtcfC')
  const destructiveSym = guest.symbol('_$s7SwiftUI10ButtonRoleV11destructiveACvgZ')
  const emptyMeta = guest.frameworkType('EmptyView', 0, 1)
  const out = guest.alloc(32), roleBuf = guest.alloc(16)

  guest.call(destructiveSym, { 8: roleBuf })
  assert.equal(guest.byte(roleBuf), 1)

  const builderFn = guest.image.entry
  const origCall = guest.call.bind(guest)
  guest.call = (pc, regs) => {
    if (pc === builderFn) {
      // Leading divider (must be stripped)
      origCall(dividerSym, { 8: out })
      // First section with two buttons
      guest.element('button', { action: 1, children: [{ kind: 'text', text: 'Rename' }] })
      guest.element('button', { action: 2, children: [{ kind: 'text', text: 'Share' }] })
      origCall(sectionSym, { 4: 0, 5: 0, 6: emptyMeta, 8: out })
      // Explicit extra divider right after section (must collapse, not duplicate!)
      origCall(dividerSym, { 8: out })
      origCall(dividerSym, { 8: out })
      // Second section with destructive button
      guest.element('button', { action: 3, role: 'destructive', children: [{ kind: 'text', text: 'Archive' }] })
      origCall(sectionSym, { 4: 0, 5: 0, 6: emptyMeta, 8: out })
      // Trailing divider (must be stripped)
      origCall(dividerSym, { 8: out })
      return [0n]
    }
    return origCall(pc, regs)
  }

  guest.openMenu({ action: builderFn, context: 0, content: 0 })
  const kinds = guest.menu.elements.map(e => e.kind === 'divider' ? 'divider' : `${e.children[0].text}:${e.role || ''}`)
  assert.deepEqual(kinds, ['Rename:', 'Share:', 'divider', 'Archive:destructive'])

  // Also confirm Button(role:action:label:) preserves role: 'destructive'
  const labelFn = guest.image.entry
  guest.call = (pc, regs) => {
    if (pc === labelFn) {
      guest.element('text', { text: 'Delete' })
      return [0n]
    }
    return origCall(pc, regs)
  }
  guest.page = { type: 'Menu', elements: [] }
  origCall(roleBtnSym, { 0: roleBuf, 1: 0x2000, 2: 0, 3: labelFn, 4: 0, 8: out })
  assert.equal(guest.page.elements[0].role, 'destructive')
  assert.equal(guest.page.elements[0].children[0].text, 'Delete')
})

test('iOS 15-17 _TaskModifier and _TaskValueModifier symbols are mapped alongside v2 modifiers', () => {
  assert.notEqual(views.view_import('_$s7SwiftUI13_TaskModifierV8priority6actionACScP_yyYaYbctcfC'), 0)
  assert.notEqual(views.view_import('_$s7SwiftUI18_TaskValueModifierV2id8priority6actionACyxGx_ScPyyYaYbctcfC'), 0)
  assert.notEqual(views.view_import('_$s7SwiftUI14ScrollGeometryV13contentOffsetSo7CGPointVvg'), 0)
  assert.notEqual(views.view_import('_$s7SwiftUI14ScrollGeometryV11contentSizeSo6CGSizeVvg'), 0)
  assert.notEqual(views.view_import('_$s7SwiftUI14ScrollGeometryV13containerSizeSo6CGSizeVvg'), 0)
  assert.notEqual(views.view_import('_$s7SwiftUI14ScrollGeometryV11visibleRectSo6CGRectVvg'), 0)
  assert.notEqual(views.view_import('_$s7SwiftUI14ScrollGeometryV13contentInsetsAA04EdgeF0Vvg'), 0)
})

test('Cosmos iOS ChatTranscript anchors to bottom, loads older page via onScrollGeometryChange/onScrollPhaseChange, and clears ProgressView',
  { skip: !demo, timeout: 45000 }, async t => {
    const { app, binary, resources } = await unpackIPA(await readFile(demo))
    const guest = new Views(uc, binary, {
      oil, resources, app, bundle: app.bundle,
      display: metrics(byId.get('iphone-15')),
      request: () => ({ error: -1009 }),
    })
    t.after(() => guest.close())

    let getMessagesCalls = 0
    const requests = []
    const origProto = guest.protocolResponse.bind(guest)
    guest.protocolResponse = (req, ...rest) => {
      const url = guest.property(req.url)
      const res = origProto(req, ...rest)
      if (url.endsWith('/GetMessages') && res?.status === 200) {
        getMessagesCalls++
        requests.push(req.body ? JSON.parse(new TextDecoder().decode(req.body)) : {})
        const json = JSON.parse(new TextDecoder().decode(res.body))
        if (getMessagesCalls === 1) {
          json.hasMore = true
          json.oldestTimestamp = '2026-12-19T20:00:00Z'
        } else {
          json.hasMore = false
        }
        res.body = new TextEncoder().encode(JSON.stringify(json))
      }
      return res
    }

    guest.launch(app.bundle)
    guest.advance()
    const items = () => guest.tree.flatMap(p => p.elements)
    guest.activate(items().find(e => e.children?.some(c => /^try demo$/i.test(c.text))).action)
    const owners = new Set(guest.tree.filter(p => p.type === 'SessionRow').map(p => p.owner))
    guest.activate(items().find(e => e.action && owners.has(e.action)).action)

    // 1. ChatTranscript must report bottom defaultScrollAnchor and register scroll modifiers
    const transcript = () => guest.tree.find(p => p.type === 'ChatTranscript')
    assert.equal(transcript()?.anchor, 'bottom')
    assert.ok(guest.modifiers.filter(m => m.name === 'scrollGeometry').length >= 3)
    assert.ok(guest.modifiers.filter(m => m.name === 'scrollPhase').length >= 1)
    assert.ok(transcript().elements.some(e => e.kind === 'progress'))

    // 2. Scrolling to the top fires onScrollPhaseChange(.interacting) + onScrollGeometryChange(nearTop),
    //    fetching the older page and removing the ProgressView permanently!
    guest.updateScrollGeometry({ offsetY: 0, contentHeight: 1500, containerHeight: 700, phase: 'interacting' })
    assert.equal(getMessagesCalls, 2)
    assert.equal(requests[1].beforeTimestamp, '2026-12-19T20:00:00Z')
    assert.ok(!transcript().elements.some(e => e.kind === 'progress'))

    // 3. ChatScreen toolbar Menu places Section("Workers") heading first with clean dividers
    const chatPage = guest.tree.find(p => p.type === 'ChatScreen')
    const menuBtn = chatPage.elements.find(e => e.action && guest.actions.get(e.action)?.menu)
    assert.ok(menuBtn)
    guest.activate(menuBtn.action)
    const menuItems = guest.menu.elements
    assert.equal(menuItems[0].kind, 'text')
    assert.equal(menuItems[0].text, 'Workers')
    assert.equal(menuItems[0].role, 'heading')
    assert.notEqual(menuItems[0].kind, 'divider')
    assert.notEqual(menuItems.at(-1).kind, 'divider')
    for (let i = 1; i < menuItems.length; i++) {
      assert.ok(!(menuItems[i].kind === 'divider' && menuItems[i - 1].kind === 'divider'), 'No consecutive duplicate dividers')
    }
    guest.closeMenu()

    // 4. SessionRow context menu preserves ButtonRole.destructive on Delete
    guest.back()
    const rowWithMenu = items().find(e => e.menu?.length)
    const del = rowWithMenu?.menu?.find(e => e.children?.some(c => c.text === 'Delete'))
    assert.equal(del?.role, 'destructive')
  })
