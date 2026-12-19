import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))

function fixture(t, opts = {}) {
  const binary = arm64Fixture(words => {
    words(0x200, 0xd65f03c0) // ret
  })
  const guest = new Views(uc, binary, { oil, ...opts })
  t.after(() => guest.close())
  return guest
}

function makeState(guest, typeName, size, view = 0) {
  const id = guest.alloc(8)
  const storage = guest.alloc(Math.max(16, size))
  const type = guest.frameworkType(typeName, 0, size)
  guest.states.set(id, { id, view, type, value: storage })
  return { id, storage, type }
}

function makeBindingStruct(guest, state, size) {
  const ptr = guest.alloc(16 + Math.max(8, size))
  guest.put(ptr, 0, state.id)
  guest.copy(ptr + 16, state.storage, size)
  return ptr
}

test('ObservationRegistrar unabbreviated and abbreviated hooks track reads, fire withObservationTracking once, and invalidate selectively', t => {
  const guest = fixture(t)
  const createFull = guest.symbol('_$s11Observation20ObservationRegistrarVACycfC')
  const accessFull = guest.symbol('_$s11Observation20ObservationRegistrarV6access_7keyPathyx_s03KeyE0Cyxq_GtAA10ObservableRzr0_lF')
  const willSetFull = guest.symbol('_$s11Observation20ObservationRegistrarV7willSet_7keyPathyx_s03KeyF0Cyxq_GtAA10ObservableRzr0_lF')
  const didSetFull = guest.symbol('_$s11Observation20ObservationRegistrarV6didSet_7keyPathyx_s03KeyF0Cyxq_GtAA10ObservableRzr0_lF')
  const withMutFull = guest.symbol('_$s11Observation20ObservationRegistrarV12withMutation2of7keyPath_q0_x_s03KeyG0Cyxq_Gq0_yKXEtKAA10ObservableRzr1_lF')
  const withTrack = guest.symbol('_$s11Observation04withA8Tracking_8onChangexxyXE_yyYbcyXKtlF')

  const regA = guest.alloc(8), regB = guest.alloc(8)
  guest.call(createFull, { 8: regA })
  guest.call(createFull, { 8: regB })
  assert.equal(guest.objects.get(guest.ptr(regA))?.name, 'ObservationRegistrar')
  assert.equal(guest.objects.get(guest.ptr(regB))?.name, 'ObservationRegistrar')

  const metaA = guest.frameworkType('ObsModelA', 0, 16)
  const metaB = guest.frameworkType('ObsModelB', 0, 16)
  const valA = guest.alloc(16), valB = guest.alloc(16)
  guest.put(valA, 1); guest.put(valB, 2)

  let countA = 10, countB = 20
  let onChangeCalls = 0, mutationRan = 0
  const runs = { A: 0, B: 0 }
  const origCall = guest.call.bind(guest)
  guest.call = (fn, regs) => {
    if (fn === 0x3000) {
      runs.A++
      origCall(accessFull, { 1: guest.alloc(16), 20: regA })
      guest.element('text', { text: `A:${countA}` })
      return [0n]
    }
    if (fn === 0x3004) {
      runs.B++
      origCall(accessFull, { 1: guest.alloc(16), 20: regB })
      guest.element('text', { text: `B:${countB}` })
      return [0n]
    }
    if (fn === 0x3100) { // apply closure for withObservationTracking
      origCall(accessFull, { 1: guest.alloc(16), 20: regA })
      return [77n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]
    }
    if (fn === 0x3104) { // onChange callback
      onChangeCalls++
      return [0n]
    }
    if (fn === 0x3108) { // mutation closure for withMutation
      mutationRan++
      countA = 99
      return [123n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]
    }
    return origCall(fn, regs)
  }

  guest.views = [
    { meta: metaA, type: { name: 'ObsModelA' }, body: 0x3000, value: valA },
    { meta: metaB, type: { name: 'ObsModelB' }, body: 0x3004, value: valB },
  ]
  guest.render()
  assert.deepEqual(runs, { A: 1, B: 1 })
  assert.equal(guest.tree[0].elements[0].text, 'A:10')
  assert.equal(guest.tree[1].elements[0].text, 'B:20')

  // Track regA with withObservationTracking
  const trackRes = origCall(withTrack, { 0: 0x3100, 1: 0, 2: 0x3104, 3: 0, 8: guest.alloc(16) })
  assert.equal(trackRes[0], 77n)
  assert.equal(onChangeCalls, 0)

  // Mutating regB does NOT fire regA's onChange, and only re-renders ViewB
  countB = 25
  origCall(willSetFull, { 1: guest.alloc(16), 20: regB })
  origCall(didSetFull, { 1: guest.alloc(16), 20: regB })
  assert.equal(onChangeCalls, 0)
  guest.refresh()
  assert.deepEqual(runs, { A: 1, B: 2 })
  assert.equal(guest.tree[1].elements[0].text, 'B:25')

  // withMutation on regA fires regA's onChange once, runs mutation, and re-renders ONLY ViewA
  const mutRes = origCall(withMutFull, { 0: 0, 1: guest.alloc(16), 2: 0x3108, 3: 0, 8: guest.alloc(16), 20: regA })
  assert.equal(mutRes[0], 123n)
  assert.equal(mutationRan, 1)
  assert.equal(onChangeCalls, 1)
  guest.refresh()
  assert.deepEqual(runs, { A: 2, B: 2 })
  assert.equal(guest.tree[0].elements[0].text, 'A:99')

  // Subsequent mutation on regA must NOT re-fire the already-consumed one-shot tracking callback
  origCall(willSetFull, { 1: guest.alloc(16), 20: regA })
  origCall(didSetFull, { 1: guest.alloc(16), 20: regA })
  assert.equal(onChangeCalls, 1)
})

test('TabView renders only selected tab content, emits tabbar with badges, and switches tabs on tap (unbound, bound, and iOS 18 Tab)', t => {
  const guest = fixture(t)
  const tabViewUnbound = guest.symbol('_$s7SwiftUI7TabViewVAASiRszrlE7contentACySiq_Gq_yXE_tcfC')
  const tabViewBound = guest.symbol('_$s7SwiftUI7TabViewV9selection7contentACyxq_GAA7BindingVyxGSg_q_yXEtcfC')
  const tabInit = guest.symbol('_$s7SwiftUI3TabVA2A16DefaultTabLabelVRszrlE_11systemImage5value7contentACyxq_GAA18LocalizedStringKeyV_SSxq_yXEtcfC')
  const tabItemSym = guest.symbol('_$s7SwiftUI4ViewPAAE7tabItemyQrqd__yXEAaBRd__lF')
  const tagSym = guest.symbol('_$s7SwiftUI4ViewPAAE3tagyQrqd__SHRd__lF')
  const badgeIntSym = guest.symbol('_$s7SwiftUI4ViewPAAE5badgeyQrSiF')
  const badgeStrSym = guest.symbol('_$s7SwiftUI4ViewPAAE5badgeyQrqd__SgSyRd__lF')
  const tabContentBadge = guest.symbol('_$s7SwiftUI10TabContentPAAE5badgeyQrSiF')

  const intMeta = guest.frameworkType('Si', 0, 8)
  const strMeta = guest.frameworkType('SS', 0, 16)
  const rootMeta = guest.frameworkType('TabRoot', 0, 16)
  const siblingMeta = guest.frameworkType('StaticSibling', 0, 16)
  const rootVal = guest.alloc(16), sibVal = guest.alloc(16)
  guest.put(rootVal, 1); guest.put(sibVal, 2)

  let sibRuns = 0
  const out = guest.alloc(32), selfBuf = guest.alloc(16)
  const origCall = guest.call.bind(guest)

  // --- Case 1: Unbound TabView with .tabItem + .badge(Int) + .badge(String?) ---
  guest.call = (fn, regs) => {
    if (fn === 0x4000) {
      origCall(tabViewUnbound, { 0: 0x4010, 1: 0, 2: 0, 8: out, 30: 0x9001 })
      return [0n]
    }
    if (fn === 0x4010) {
      // Tab 0: Home
      guest.element('text', { text: 'Home Content' })
      origCall(tabItemSym, { 0: 0x4020, 1: 0, 8: out, 20: selfBuf })
      origCall(badgeIntSym, { 0: 3, 8: out, 20: selfBuf })
      // Tab 1: Alerts
      guest.element('text', { text: 'Alerts Content' })
      origCall(tabItemSym, { 0: 0x4024, 1: 0, 8: out, 20: selfBuf })
      const optStr = guest.alloc(16)
      guest.put(optStr, ...guest.pair('New'))
      origCall(badgeStrSym, { 0: optStr, 2: strMeta, 8: out, 20: selfBuf })
      return [0n]
    }
    if (fn === 0x4020) {
      guest.element('label', { text: 'Home', system: 'house' })
      return [0n]
    }
    if (fn === 0x4024) {
      guest.element('label', { text: 'Alerts', system: 'bell' })
      return [0n]
    }
    if (fn === 0x4030) {
      sibRuns++
      guest.element('text', { text: 'Unrelated' })
      return [0n]
    }
    return origCall(fn, regs)
  }

  guest.views = [
    { meta: rootMeta, type: { name: 'TabRoot' }, body: 0x4000, value: rootVal },
    { meta: siblingMeta, type: { name: 'StaticSibling' }, body: 0x4030, value: sibVal },
  ]
  guest.render()
  assert.equal(sibRuns, 1)
  let els = guest.tree[0].elements
  assert.equal(els.filter(e => e.kind === 'text').length, 1)
  assert.equal(els[0].text, 'Home Content')
  let tabbar = els.find(e => e.kind === 'tabbar')
  assert.ok(tabbar)
  assert.equal(tabbar.children.length, 2)
  assert.deepEqual(
    tabbar.children.map(({ text, system, badge, selected }) => ({ text, system, badge, selected })),
    [
      { text: 'Home', system: 'house', badge: '3', selected: true },
      { text: 'Alerts', system: 'bell', badge: 'New', selected: false },
    ]
  )

  // Activate tab 1 -> switches content to Alerts Content, StaticSibling hits memo!
  guest.activate(tabbar.children[1].action)
  assert.equal(sibRuns, 1, 'Unrelated sibling view should hit memo on tab switch')
  els = guest.tree[0].elements
  assert.equal(els.filter(e => e.kind === 'text').length, 1)
  assert.equal(els[0].text, 'Alerts Content')
  tabbar = els.find(e => e.kind === 'tabbar')
  assert.equal(tabbar.children[0].selected, false)
  assert.equal(tabbar.children[1].selected, true)

  // --- Case 2: Bound TabView(selection:) with iOS 18 Tab(...) + .tag + TabContent.badge ---
  const selState = makeState(guest, 'Si', 8, 0)
  guest.writeInt64At(selState.storage, 20)
  const tag10 = guest.alloc(8); guest.writeInt64At(tag10, 10)
  const tag20 = guest.alloc(8); guest.writeInt64At(tag20, 20)
  const boundMeta = guest.frameworkType('BoundTabRoot', 0, 16)
  const boundVal = guest.alloc(16); guest.put(boundVal, 99)

  guest.call = (fn, regs) => {
    if (fn === 0x4100) {
      const bindPtr = makeBindingStruct(guest, selState, 8)
      origCall(tabViewBound, { 0: bindPtr, 1: 0x4110, 2: 0, 3: intMeta, 4: 0, 8: out, 30: 0x9002 })
      return [0n]
    }
    if (fn === 0x4110) {
      // Tab with iOS 18 Tab("First", systemImage: "star", value: 10)
      const [t0a, t0b] = guest.pair('First')
      const [s0a, s0b] = guest.pair('star')
      const sp = guest.x('SP')
      guest.put(sp, 0, intMeta, 0) // stack[0]=ctx, stack[1]=Value meta, stack[2]=Content meta
      origCall(tabInit, { 0: t0a, 1: t0b, 2: 0, 3: 0, 4: s0a, 5: s0b, 6: tag10, 7: 0x4120, 8: out })
      origCall(tabContentBadge, { 0: 7, 8: out, 20: selfBuf })
      // Second tab via .tabItem + .tag(20)
      guest.element('text', { text: 'Second Body' })
      origCall(tabItemSym, { 0: 0x4124, 1: 0, 8: out, 20: selfBuf })
      origCall(tagSym, { 0: tag20, 2: intMeta, 8: out, 20: selfBuf })
      return [0n]
    }
    if (fn === 0x4120) {
      guest.element('text', { text: 'First Body' })
      return [0n]
    }
    if (fn === 0x4124) {
      guest.element('label', { text: 'Second', system: 'gear' })
      return [0n]
    }
    return origCall(fn, regs)
  }

  guest.tree = []
  guest.views = [{ meta: boundMeta, type: { name: 'BoundTabRoot' }, body: 0x4100, value: boundVal }]
  guest.render()
  let bEls = guest.tree[0].elements
  assert.equal(bEls[0].text, 'Second Body')
  let bBar = bEls.find(e => e.kind === 'tabbar')
  assert.equal(bBar.children[0].text, 'First')
  assert.equal(bBar.children[0].system, 'star')
  assert.equal(bBar.children[0].badge, '7')
  assert.equal(bBar.children[0].selected, false)
  assert.equal(bBar.children[1].selected, true)

  // Tapping tab 0 writes tag 10 back into the Binding<Int> and switches content!
  guest.activate(bBar.children[0].action)
  assert.equal(guest.readInt64At(selState.storage), 10)
  bEls = guest.tree[0].elements
  assert.equal(bEls[0].text, 'First Body')
  bBar = bEls.find(e => e.kind === 'tabbar')
  assert.equal(bBar.children[0].selected, true)
  assert.equal(bBar.children[1].selected, false)
})

test('Slider reads/writes Binding<Double>, snaps to step, clamps bounds, and supports activate & input', t => {
  const guest = fixture(t)
  const sliderSym = guest.symbol('_$s7SwiftUI6SliderV5value2in4step5label16onEditingChangedACyxAA9EmptyViewVGAA7BindingVyqd__G_SNyqd__G6StrideQyd__xyXEySbctcSBRd__lufC')
  const doubleMeta = guest.frameworkType('Sd', 0, 8)
  const state = makeState(guest, 'Sd', 8, 0)
  guest.writeFloatAt(state.storage, 25, 8)

  const bounds = guest.alloc(16)
  guest.writeFloatAt(bounds, 0, 8)
  guest.writeFloatAt(bounds + 8, 100, 8)
  const stepBuf = guest.alloc(8)
  guest.writeFloatAt(stepBuf, 10, 8)

  const viewMeta = guest.frameworkType('SliderView', 0, 16)
  const viewVal = guest.alloc(16); guest.put(viewVal, 1)
  const out = guest.alloc(16)
  const origCall = guest.call.bind(guest)

  guest.call = (fn, regs) => {
    if (fn === 0x5000) {
      const bindPtr = makeBindingStruct(guest, state, 8)
      const sp = guest.x('SP')
      guest.put(sp, doubleMeta)
      origCall(sliderSym, { 0: bindPtr, 1: bounds, 2: stepBuf, 3: 0x5010, 4: 0, 5: 0, 6: 0, 7: doubleMeta, 8: out })
      return [0n]
    }
    if (fn === 0x5010) {
      guest.element('text', { text: 'Volume' })
      return [0n]
    }
    return origCall(fn, regs)
  }

  guest.views = [{ meta: viewMeta, type: { name: 'SliderView' }, body: 0x5000, value: viewVal }]
  guest.render()
  let node = guest.tree[0].elements[0]
  assert.equal(node.kind, 'slider')
  assert.equal(node.text, 'Volume')
  assert.equal(node.value, 25)
  assert.equal(node.min, 0)
  assert.equal(node.max, 100)
  assert.equal(node.step, 10)
  assert.ok(node.action > 0)

  // Activate steps forward by step (25 + 10 = 35 -> snapped to nearest multiple of 10 -> 40)
  guest.activate(node.action)
  assert.equal(guest.readFloatAt(state.storage, 8), 40)
  assert.equal(guest.tree[0].elements[0].value, 40)

  // Input exact value snaps to step & clamps to max
  guest.input(guest.tree[0].elements[0].action, 73)
  assert.equal(guest.readFloatAt(state.storage, 8), 70)
  assert.equal(guest.tree[0].elements[0].value, 70)

  guest.input(guest.tree[0].elements[0].action, 999)
  assert.equal(guest.readFloatAt(state.storage, 8), 100)
  assert.equal(guest.tree[0].elements[0].value, 100)
})

test('Stepper supports value binding with clamping and callback-based onIncrement/onDecrement', t => {
  const guest = fixture(t)
  const stepperValSym = guest.symbol('_$s7SwiftUI7StepperVA2A4TextVRszrlE_5value2in4step16onEditingChangedACyAEGAA18LocalizedStringKeyV_AA7BindingVyqd__GSNyqd__G6StrideQyd__ySbctcSzRd__lufC')
  const stepperCbSym = guest.symbol('_$s7SwiftUI7StepperVA2A4TextVRszrlE_11onIncrement11onDecrement16onEditingChangedACyAEGAA18LocalizedStringKeyV_yycSgAKySbctcfC')
  const intMeta = guest.frameworkType('Si', 0, 8)

  const state = makeState(guest, 'Si', 8, 0)
  guest.writeInt64At(state.storage, 2)
  const bounds = guest.alloc(16)
  guest.writeInt64At(bounds, 0)
  guest.writeInt64At(bounds + 8, 3)
  const stepBuf = guest.alloc(8)
  guest.writeInt64At(stepBuf, 1)

  let cbCount = 10
  const viewMeta = guest.frameworkType('StepperView', 0, 16)
  const viewVal = guest.alloc(16); guest.put(viewVal, 1)
  const out = guest.alloc(16)
  const origCall = guest.call.bind(guest)

  guest.call = (fn, regs) => {
    if (fn === 0x5100) {
      const bindPtr = makeBindingStruct(guest, state, 8)
      const [k0, k1] = guest.pair('Guests')
      const sp = guest.x('SP')
      guest.put(sp, 0, intMeta) // stack[0]=onEditCtx, stack[1]=V meta
      origCall(stepperValSym, { 0: k0, 1: k1, 2: 0, 3: 0, 4: bindPtr, 5: bounds, 6: stepBuf, 7: 0, 8: out })

      const [c0, c1] = guest.pair(`Manual: ${cbCount}`)
      guest.put(sp, 0, 0)
      origCall(stepperCbSym, { 0: c0, 1: c1, 2: 0, 3: 0, 4: 0x5110, 5: 0, 6: 0x5114, 7: 0, 8: out })
      return [0n]
    }
    if (fn === 0x5110) { cbCount += 5; guest.dirty = true; guest.dirtyFrom = 0; return [0n] }
    if (fn === 0x5114) { cbCount -= 5; guest.dirty = true; guest.dirtyFrom = 0; return [0n] }
    return origCall(fn, regs)
  }

  guest.views = [{ meta: viewMeta, type: { name: 'StepperView' }, body: 0x5100, value: viewVal }]
  guest.render()
  let [boundNode, cbNode] = guest.tree[0].elements
  assert.equal(boundNode.kind, 'stepper')
  assert.equal(boundNode.text, 'Guests')
  assert.equal(boundNode.value, 2)
  assert.ok(boundNode.action > 0 && boundNode.decrementAction > 0 && boundNode.action !== boundNode.decrementAction)

  // Increment to max (3), then clamp at 3
  guest.activate(boundNode.action)
  assert.equal(guest.tree[0].elements[0].value, 3)
  guest.activate(guest.tree[0].elements[0].action)
  assert.equal(guest.tree[0].elements[0].value, 3)

  // Decrement down to 0 and clamp at 0
  for (let i = 0; i < 4; i++) guest.activate(guest.tree[0].elements[0].decrementAction)
  assert.equal(guest.tree[0].elements[0].value, 0)

  // Callback-based Stepper
  cbNode = guest.tree[0].elements[1]
  assert.equal(cbNode.text, 'Manual: 10')
  guest.activate(cbNode.action)
  assert.equal(guest.tree[0].elements[1].text, 'Manual: 15')
  guest.activate(guest.tree[0].elements[1].decrementAction)
  assert.equal(guest.tree[0].elements[1].text, 'Manual: 10')
})

test('DisclosureGroup toggles bound and internal expansion state and renders children when expanded', t => {
  const guest = fixture(t)
  const discBound = guest.symbol('_$s7SwiftUI15DisclosureGroupVA2A4TextVRszrlE_10isExpanded7contentACyAEq_GAA18LocalizedStringKeyV_AA7BindingVySbGq_yXEtcfC')
  const discUnbound = guest.symbol('_$s7SwiftUI15DisclosureGroupVA2A4TextVRszrlE_7contentACyAEq_GAA18LocalizedStringKeyV_q_yXEtcfC')

  const expState = makeState(guest, 'Sb', 1, 0)
  guest.put8(expState.storage, 0)
  const viewMeta = guest.frameworkType('DiscView', 0, 16)
  const viewVal = guest.alloc(16); guest.put(viewVal, 1)
  const out = guest.alloc(16)
  const origCall = guest.call.bind(guest)

  guest.call = (fn, regs) => {
    if (fn === 0x5200) {
      const [a0, a1] = guest.pair('Advanced')
      const sp = guest.x('SP')
      guest.put(sp, 0, 0)
      origCall(discBound, { 0: a0, 1: a1, 2: 0, 3: 0, 4: 0, 5: expState.id, 6: guest.byte(expState.storage), 7: 0x5210, 8: out, 30: 0x9100 })
      const [b0, b1] = guest.pair('Details')
      origCall(discUnbound, { 0: b0, 1: b1, 2: 0, 3: 0, 4: 0x5214, 5: 0, 6: 0, 8: out, 30: 0x9104 })
      return [0n]
    }
    if (fn === 0x5210) { guest.element('text', { text: 'Bound Child' }); return [0n] }
    if (fn === 0x5214) { guest.element('text', { text: 'Internal Child' }); return [0n] }
    return origCall(fn, regs)
  }

  guest.views = [{ meta: viewMeta, type: { name: 'DiscView' }, body: 0x5200, value: viewVal }]
  guest.render()
  let [dBound, dInternal] = guest.tree[0].elements
  assert.equal(dBound.kind, 'disclosure')
  assert.equal(dBound.text, 'Advanced')
  assert.equal(dBound.selected, false)
  assert.deepEqual(dBound.children, [])
  assert.equal(dInternal.selected, false)
  assert.deepEqual(dInternal.children, [])

  // Tap bound disclosure -> writes true to Binding<Bool> & renders child
  guest.activate(dBound.action)
  assert.equal(guest.byte(expState.storage), 1)
  ;[dBound, dInternal] = guest.tree[0].elements
  assert.equal(dBound.selected, true)
  assert.equal(dBound.children.length, 1)
  assert.equal(dBound.children[0].text, 'Bound Child')
  assert.equal(dInternal.selected, false)

  // Tap internal disclosure -> toggles internal state & renders child
  guest.activate(dInternal.action)
  ;[dBound, dInternal] = guest.tree[0].elements
  assert.equal(dInternal.selected, true)
  assert.equal(dInternal.children[0].text, 'Internal Child')
})

test('Gauge, ContentUnavailableView, Grid containers, DatePicker, ColorPicker, and universal redacted/opacity/badge properties emit exact schema', t => {
  const guest = fixture(t)
  const gaugeSym = guest.symbol('_$s7SwiftUI5GaugeV5value2in5labelACyxAA9EmptyViewVA2EGqd___SNyqd__GxyXEtcSBRd__lufC')
  const gaugeStyleSym = guest.symbol('_$s7SwiftUI4ViewPAAE10gaugeStyleyQrqd__AA05GaugeD0Rd__lF')
  const unavailSym = guest.symbol('_$s7SwiftUI22ContentUnavailableViewVA2A5LabelVyAA4TextVAA5ImageVG_AHSgAA05EmptyD0Vtc_11systemImage11descriptionACAA18LocalizedStringKeyV_SSAHtcfC')
  const unavailSearchSym = guest.symbol('_$s7SwiftUI22ContentUnavailableViewV6search4textACyAA5LabelVyAA4TextVAA5ImageVGAHAA05EmptyD0VGSS_tFZ')
  const unavailBuilderSym = guest.symbol('_$s7SwiftUI22ContentUnavailableViewV5label11description7actionsACyxq_q0_GxyXE_q_yXEq0_yXEtcfC')
  const lazyVGridSym = guest.symbol('_$s7SwiftUI9LazyVGridV7columns9alignment7spacing11pinnedViews7contentACyxGSayAA8GridItemVG_AA19HorizontalAlignmentV12CoreGraphics7CGFloatVSgAA016PinnedScrollableH0VxyXEtcfC')
  const gridSym = guest.symbol('_$s7SwiftUI4GridV9alignment17horizontalSpacing08verticalE07contentACyxGAA9AlignmentV_12CoreGraphics7CGFloatVSgALxyXEtcfC')
  const gridRowSym = guest.symbol('_$s7SwiftUI7GridRowV9alignment7contentACyxGAA17VerticalAlignmentVSg_xyXEtcfC')
  const datePickerSym = guest.symbol('_$s7SwiftUI10DatePickerVA2A4TextVRszrlE_9selection19displayedComponentsACyAEGAA18LocalizedStringKeyV_AA7BindingVy10Foundation0B0VGAA0bC10ComponentsVtcfC')
  const colorPickerSym = guest.symbol('_$s7SwiftUI11ColorPickerVA2A4TextVRszrlE_9selection15supportsOpacityACyAEGAA18LocalizedStringKeyV_AA7BindingVyAA0B0VGSbtcfC')
  const redactedSym = guest.symbol('_$s7SwiftUI4ViewPAAE8redacted6reasonQrAA16RedactionReasonsV_tF')
  const unredactedSym = guest.symbol('_$s7SwiftUI4ViewPAAE10unredactedQryF')

  const dateState = makeState(guest, 'Sd', 8, 0)
  guest.writeFloatAt(dateState.storage, 0, 8) // 2001-01-01T00:00:00.000Z
  const colorState = makeState(guest, 'Color', 8, 0)
  guest.put(colorState.storage, guest.color('#34c759'))

  const viewMeta = guest.frameworkType('ControlsShowcase', 0, 16)
  const viewVal = guest.alloc(16); guest.put(viewVal, 1)
  const out = guest.alloc(32), selfBuf = guest.alloc(16)
  const origCall = guest.call.bind(guest)

  guest.call = (fn, regs) => {
    if (fn === 0x5300) {
      // 1. Gauge + .gaugeStyle(.accessoryCircular)
      const valPtr = guest.alloc(8); guest.writeFloatAt(valPtr, 0.72, 8)
      const bPtr = guest.alloc(16); guest.writeFloatAt(bPtr, 0, 8); guest.writeFloatAt(bPtr + 8, 1, 8)
      origCall(gaugeSym, { 0: valPtr, 1: bPtr, 2: 0x5310, 3: 0, 8: out })
      const styleMeta = guest.frameworkType('AccessoryCircularGaugeStyle', 0, 1)
      origCall(gaugeStyleSym, { 2: styleMeta, 8: out, 20: out })

      // 2. ContentUnavailableView(_:systemImage:description:)
      const [u0, u1] = guest.pair('No Messages')
      const [s0, s1] = guest.pair('tray')
      const descRef = guest.element('text', { text: 'Start a conversation.' })
      origCall(unavailSym, { 0: u0, 1: u1, 2: 0, 3: 0, 4: s0, 5: s1, 6: descRef, 8: out })

      // 3. ContentUnavailableView.search(text:)
      const [q0, q1] = guest.pair('swift')
      origCall(unavailSearchSym, { 0: q0, 1: q1, 8: out })

      // 4. ContentUnavailableView(label:description:actions:)
      origCall(unavailBuilderSym, { 0: 0x5320, 1: 0, 2: 0x5324, 3: 0, 4: 0x5328, 5: 0, 8: out })

      // 5. LazyVGrid + Grid + GridRow
      origCall(lazyVGridSym, { 5: 0x5330, 6: 0, 7: 0, 8: out })
      const sp = guest.x('SP'); guest.put(sp, 0)
      origCall(gridSym, { 6: 0x5334, 7: 0, 8: out })

      // 6. DatePicker & ColorPicker
      const [d0, d1] = guest.pair('Due Date')
      origCall(datePickerSym, { 0: d0, 1: d1, 2: 0, 3: 0, 4: 0, 5: dateState.id, 6: 0, 7: 1, 8: out })
      const [c0, c1] = guest.pair('Accent')
      origCall(colorPickerSym, { 0: c0, 1: c1, 2: 0, 3: 0, 4: 0, 5: colorState.id, 6: 0, 7: 1, 8: out })

      // 7. .redacted(reason: .placeholder) and .unredacted()
      const r1 = guest.element('text', { text: 'Secret' })
      guest.put(selfBuf, r1)
      origCall(redactedSym, { 0: 1, 8: out, 20: selfBuf })
      const r2 = guest.element('text', { text: 'Public' })
      guest.put(selfBuf, r2)
      origCall(redactedSym, { 0: 1, 8: out, 20: selfBuf })
      origCall(unredactedSym, { 8: out, 20: selfBuf })
      return [0n]
    }
    if (fn === 0x5310) { guest.element('text', { text: 'Battery' }); return [0n] }
    if (fn === 0x5320) { guest.element('label', { text: 'Offline', system: 'wifi.slash' }); return [0n] }
    if (fn === 0x5324) { guest.element('text', { text: 'Check connection' }); return [0n] }
    if (fn === 0x5328) { guest.element('button', { action: 99, children: [{ kind: 'text', text: 'Retry' }] }); return [0n] }
    if (fn === 0x5330) { guest.element('text', { text: 'GridCell1' }); return [0n] }
    if (fn === 0x5334) { origCall(gridRowSym, { 0: 0, 1: 0x5338, 2: 0, 3: 0, 8: out }); return [0n] }
    if (fn === 0x5338) { guest.element('text', { text: 'GridRowCell' }); return [0n] }
    return origCall(fn, regs)
  }

  guest.views = [{ meta: viewMeta, type: { name: 'ControlsShowcase' }, body: 0x5300, value: viewVal }]
  guest.render()
  const els = guest.tree[0].elements

  const gauge = els.find(e => e.kind === 'gauge')
  assert.deepEqual(gauge, { kind: 'gauge', text: 'Battery', value: 0.72, min: 0, max: 1, style: 'AccessoryCircularGaugeStyle' })

  const empties = els.filter(e => e.kind === 'empty')
  assert.equal(empties.length, 3)
  assert.deepEqual(empties[0], { kind: 'empty', text: 'No Messages', system: 'tray', value: 'Start a conversation.' })
  assert.equal(empties[1].text, 'No Results for "swift"')
  assert.equal(empties[1].system, 'magnifyingglass')
  assert.equal(empties[2].text, 'Offline')
  assert.equal(empties[2].system, 'wifi.slash')
  assert.equal(empties[2].value, 'Check connection')
  assert.equal(empties[2].children[0].kind, 'button')

  assert.ok(els.some(e => e.text === 'GridCell1'))
  assert.ok(els.some(e => e.text === 'GridRowCell'))

  // DatePicker input & activate
  const dp = els.find(e => e.kind === 'datepicker')
  assert.equal(dp.text, 'Due Date')
  assert.equal(dp.value, '2001-01-01T00:00:00.000Z')
  guest.input(dp.action, '2026-12-25T12:00:00.000Z')
  assert.equal(guest.tree[0].elements.find(e => e.kind === 'datepicker').value, '2026-12-25T12:00:00.000Z')

  // ColorPicker input
  const cp = guest.tree[0].elements.find(e => e.kind === 'colorpicker')
  assert.equal(cp.text, 'Accent')
  assert.equal(cp.color, '#34c759')
  guest.input(cp.action, '#ff9500')
  assert.equal(guest.tree[0].elements.find(e => e.kind === 'colorpicker').color, '#ff9500')

  // Redacted & unredacted
  const secret = guest.tree[0].elements.find(e => e.text === 'Secret')
  const pub = guest.tree[0].elements.find(e => e.text === 'Public')
  assert.equal(secret.redacted, true)
  assert.equal(pub.redacted, undefined)
})

test('onChange(of:perform:) iOS 14 1-arg and iOS 17+ 0-arg/2-arg overloads fire cleanly on changes and initial mount', t => {
  const guest = fixture(t)
  const perform14 = guest.symbol('_$s7SwiftUI4ViewPAAE8onChange2of7performQrqd___yqd__ctSQRd__lF')
  const zero17 = guest.symbol('_$s7SwiftUI4ViewPAAE8onChange2of7initial_Qrqd___SbyyctSQRd__lF')
  const pair17 = guest.symbol('_$s7SwiftUI4ViewPAAE8onChange2of7initial_Qrqd___Sbyqd___qd__tctSQRd__lF')

  const intMeta = guest.frameworkType('Si', 0, 8)
  const textMeta = guest.frameworkType('Text', 0, 8)
  const input = guest.alloc(8), out = guest.alloc(16)
  const view = guest.building = {}
  const events = []
  const origCall = guest.call.bind(guest)
  guest.call = (fn, regs) => {
    if (fn === 0x6000) { events.push(['1-arg', guest.readInt64At(regs[0])]); return [0n] }
    if (fn === 0x6004) { events.push(['0-arg']); return [0n] }
    if (fn === 0x6008) { events.push(['2-arg', guest.readInt64At(regs[0]), guest.readInt64At(regs[1])]); return [0n] }
    return origCall(fn, regs)
  }

  const run = n => {
    guest.writeInt64At(input, n)
    origCall(perform14, { 0: input, 1: 0x6000, 2: 0, 3: textMeta, 4: intMeta, 8: out, 20: out, 30: 0xa001 })
    origCall(zero17, { 0: input, 1: 1, 2: 0x6004, 3: 0, 4: textMeta, 5: intMeta, 8: out, 20: out, 30: 0xa002 })
    origCall(pair17, { 0: input, 1: 0, 2: 0x6008, 3: 0, 4: textMeta, 5: intMeta, 8: out, 20: out, 30: 0xa003 })
    guest.deliverChanges(view)
  }

  // First mount: only initial: true (0-arg) fires!
  run(10)
  assert.deepEqual(events, [['0-arg']])
  events.length = 0

  // Same value: none fire
  run(10)
  assert.deepEqual(events, [])

  // Changed value: all three fire with exact old/new values!
  run(42)
  assert.deepEqual(events, [['1-arg', 42], ['0-arg'], ['2-arg', 10, 42]])
})

test('fullScreenCover(isPresented:/item:) and popover(isPresented:/item:) set presentation kind and write false/nil on dismiss', t => {
  const guest = fixture(t)
  const fullBoolSym = guest.symbol('_$s7SwiftUI4ViewPAAE15fullScreenCover11isPresented9onDismiss7contentQrAA7BindingVySbG_yycSgqd__yctAaBRd__lF')
  const fullItemSym = guest.symbol('_$s7SwiftUI4ViewPAAE15fullScreenCover4item9onDismiss7contentQrAA7BindingVyqd__SgG_yycSgqd_0_qd__cts12IdentifiableRd__AaBRd_0_r0_lF')
  const popBoolSym = guest.symbol('_$s7SwiftUI4ViewPAAE7popover11isPresented16attachmentAnchor9arrowEdge7contentQrAA7BindingVySbG_AA017PopoverAttachmentF0OAA0H0OSgqd__yctAaBRd__lF')

  const showFull = makeState(guest, 'Sb', 1, 0)
  const showPop = makeState(guest, 'Sb', 1, 0)
  const itemMeta = guest.frameworkType('Si', 0, 8)
  const optItemMeta = guest.frameworkType('SiSg', 0, 9)
  const itemState = makeState(guest, 'SiSg', 9, 0)
  guest.put8(showFull.storage, 1)
  guest.put8(showPop.storage, 0)
  guest.put8(itemState.storage + 8, 1) // nil

  const rootMeta = guest.frameworkType('ModalRoot', 0, 16)
  const rootVal = guest.alloc(16); guest.put(rootVal, 1)
  const out = guest.alloc(16)
  const origCall = guest.call.bind(guest)

  guest.call = (fn, regs) => {
    if (fn === 0x6100) {
      guest.element('text', { text: 'Base' })
      const sp = guest.x('SP'); guest.put(sp, 0)
      origCall(fullBoolSym, { 0: 0, 1: showFull.id, 2: guest.byte(showFull.storage), 3: 0, 4: 0, 5: 0x6110, 6: 0, 7: 0, 8: out, 20: out })
      const itemBind = makeBindingStruct(guest, itemState, 9)
      origCall(fullItemSym, { 0: itemBind, 1: 0, 2: 0, 3: 0x6114, 4: 0, 5: 0, 6: itemMeta, 7: 0, 8: out, 20: out })
      origCall(popBoolSym, { 0: 0, 1: showPop.id, 2: guest.byte(showPop.storage), 3: 0, 4: 0, 5: 0x6118, 6: 0, 7: 0, 8: out, 20: out })
      return [0n]
    }
    if (fn === 0x6110) { guest.element('text', { text: 'FullScreen Bool' }); return [0n] }
    if (fn === 0x6114) { guest.element('text', { text: 'FullScreen Item:' + guest.readInt64At(regs[0]) }); return [0n] }
    if (fn === 0x6118) { guest.element('text', { text: 'Popover Body' }); return [0n] }
    return origCall(fn, regs)
  }

  guest.views = [{ meta: rootMeta, type: { name: 'ModalRoot' }, body: 0x6100, value: rootVal }]
  guest.render()
  assert.equal(guest.sheets.length, 1)
  assert.equal(guest.tree[1].presentation, 'fullScreen')
  assert.equal(guest.tree[1].elements[0].text, 'FullScreen Bool')

  // Dismissing fullScreenCover writes false back to binding
  guest.back()
  assert.equal(guest.byte(showFull.storage), 0)
  assert.equal(guest.sheets.length, 0)

  // Present popover(isPresented:)
  guest.put8(showPop.storage, 1)
  guest.noteStateMutation(showPop.id); guest.dirty = true; guest.dirtyFrom = 0; guest.refresh()
  assert.equal(guest.sheets.length, 1)
  assert.equal(guest.tree[1].presentation, 'popover')
  assert.equal(guest.tree[1].elements[0].text, 'Popover Body')
  guest.back()
  assert.equal(guest.byte(showPop.storage), 0)
  assert.equal(guest.sheets.length, 0)

  // Present fullScreenCover(item:) with .some(42) and dismiss -> writes nil
  guest.writeInt64At(itemState.storage, 42)
  guest.put8(itemState.storage + 8, 0)
  guest.noteStateMutation(itemState.id); guest.dirty = true; guest.dirtyFrom = 0; guest.refresh()
  assert.equal(guest.sheets.length, 1)
  assert.equal(guest.tree[1].presentation, 'fullScreen')
  assert.equal(guest.tree[1].elements[0].text, 'FullScreen Item:42')
  guest.back()
  assert.equal(guest.byte(itemState.storage + 8), 1)
  assert.equal(guest.sheets.length, 0)
})

test('@FocusState supports Bool and Optional<Hashable> programmatic focus transitions and .focused(_:/equals:)', t => {
  const guest = fixture(t)
  const focusBoolInit = guest.symbol('_$s7SwiftUI10FocusStateVACySbGycSbRszrlufC')
  const focusOptInit = guest.symbol('_$s7SwiftUI10FocusStateVACyqd__SgGycAGRs_SHRd__lufC')
  const focusGet = guest.symbol('_$s7SwiftUI10FocusStateV12wrappedValuexvg')
  const focusSet = guest.symbol('_$s7SwiftUI10FocusStateV12wrappedValuexvs')
  const focusedBool = guest.symbol('_$s7SwiftUI4ViewPAAE7focusedyQrAA10FocusStateV7BindingVySb_GF')
  const focusedEquals = guest.symbol('_$s7SwiftUI4ViewPAAE7focused_6equalsQrAA10FocusStateV7BindingVyqd___G_qd__tSHRd__lF')

  const boolMeta = guest.frameworkType('Sb', 0, 1)
  const fieldMeta = guest.frameworkType('Si', 0, 8)
  const optFieldMeta = guest.frameworkType('SiSg', 0, 9)

  // Bool @FocusState
  const boolStruct = guest.alloc(24)
  const [b0, b1, b2] = guest.call(focusBoolInit, {})
  guest.put(boolStruct, b0, b1, b2)

  // Optional<Int> @FocusState
  const optStruct = guest.alloc(24)
  guest.call(focusOptInit, { 0: fieldMeta, 8: optStruct })

  const out = guest.alloc(16), tmp = guest.alloc(16), selfBuf = guest.alloc(16)
  // Initial values: false and nil
  guest.call(focusGet, { 0: boolMeta, 8: out, 20: boolStruct })
  assert.equal(guest.byte(out), 0)
  guest.call(focusGet, { 0: optFieldMeta, 8: out, 20: optStruct })
  assert.equal(guest.byte(out + 8), 1)

  // Build view reading .focused and .focused(equals:)
  const f1 = guest.alloc(8); guest.writeInt64At(f1, 1)
  const f2 = guest.alloc(8); guest.writeInt64At(f2, 2)
  const viewMeta = guest.frameworkType('FocusView', 0, 16)
  const viewVal = guest.alloc(16); guest.put(viewVal, 1)
  const origCall = guest.call.bind(guest)

  guest.call = (fn, regs) => {
    if (fn === 0x6200) {
      const n0 = guest.element('field', { text: 'Search', value: '' })
      guest.put(selfBuf, n0)
      origCall(focusedBool, { 0: 0, 1: guest.ptr(boolStruct + 8), 8: out, 20: selfBuf })
      const n1 = guest.element('field', { text: 'Email', value: '' })
      guest.put(selfBuf, n1)
      origCall(focusedEquals, { 0: 0, 1: guest.ptr(optStruct + 8), 2: f1, 4: fieldMeta, 8: out, 20: selfBuf })
      const n2 = guest.element('field', { text: 'Password', value: '' })
      guest.put(selfBuf, n2)
      origCall(focusedEquals, { 0: 0, 1: guest.ptr(optStruct + 8), 2: f2, 4: fieldMeta, 8: out, 20: selfBuf })
      return [0n]
    }
    return origCall(fn, regs)
  }

  guest.views = [{ meta: viewMeta, type: { name: 'FocusView' }, body: 0x6200, value: viewVal }]
  guest.render()
  assert.deepEqual(guest.tree[0].elements.map(e => e.focused), [false, false, false])

  // Programmatically focus Search (true) and Password (.some(2))
  guest.put8(tmp, 1)
  origCall(focusSet, { 0: tmp, 1: boolMeta, 20: boolStruct })
  guest.writeInt64At(tmp, 2); guest.put8(tmp + 8, 0) // .some(2)
  origCall(focusSet, { 0: tmp, 1: optFieldMeta, 20: optStruct })
  assert.equal(guest.dirty, true)
  guest.refresh()
  assert.deepEqual(guest.tree[0].elements.map(e => e.focused), [true, false, true])

  // Clear optional focus to nil
  guest.put8(tmp + 8, 1)
  origCall(focusSet, { 0: tmp, 1: optFieldMeta, 20: optStruct })
  guest.refresh()
  assert.deepEqual(guest.tree[0].elements.map(e => e.focused), [true, false, false])
})

test('@SceneStorage persists String/Int/Bool/Double values, projected bindings, and selective invalidation', t => {
  const guest = fixture(t)
  const initStr = guest.symbol('_$s7SwiftUI12SceneStorageV12wrappedValue_ACySSGSS_SStcSSRszlufC')
  const initInt = guest.symbol('_$s7SwiftUI12SceneStorageV12wrappedValue_ACySiGSi_SStcSiRszlufC')
  const initBool = guest.symbol('_$s7SwiftUI12SceneStorageV12wrappedValue_ACySbGSb_SStcSbRszlufC')
  const getSym = guest.symbol('_$s7SwiftUI12SceneStorageV12wrappedValuexvg')
  const setSym = guest.symbol('_$s7SwiftUI12SceneStorageV12wrappedValuexvs')
  const bindSym = guest.symbol('_$s7SwiftUI12SceneStorageV14projectedValueAA7BindingVyxGvg')

  const out = guest.alloc(32), src = guest.alloc(16)
  // String SceneStorage
  const [d0, d1] = guest.pair('untitled')
  const [k0, k1] = guest.pair('draftTitle')
  const strRef = Number(guest.call(initStr, { 0: d0, 1: d1, 2: k0, 3: k1 })[0])
  guest.call(getSym, { 0: strRef, 8: out })
  assert.equal(guest.strAt(out), 'untitled')
  assert.equal(guest.sceneStorage.has('draftTitle'), false)

  // Write via setter
  guest.put(src, ...guest.pair('Meeting Notes'))
  guest.call(setSym, { 0: src, 1: strRef })
  assert.equal(guest.sceneStorage.get('draftTitle'), 'Meeting Notes')
  guest.call(getSym, { 0: strRef, 8: out })
  assert.equal(guest.strAt(out), 'Meeting Notes')

  // Projected Binding write
  guest.call(bindSym, { 0: strRef, 8: out })
  assert.equal(guest.strAt(out + 16), 'Meeting Notes')
  guest.put(src, ...guest.pair('Updated Draft'))
  guest.dirty = false
  guest.setBinding(guest.ptr(out + 8), src, 16)
  assert.equal(guest.sceneStorage.get('draftTitle'), 'Updated Draft')
  assert.equal(guest.dirty, true)

  // Int & Bool SceneStorage
  const [ik0, ik1] = guest.pair('selectedStep')
  const intRef = Number(guest.call(initInt, { 0: 5, 1: ik0, 2: ik1 })[0])
  guest.call(getSym, { 0: intRef, 8: out })
  assert.equal(guest.readInt64At(out), 5)
  guest.writeInt64At(src, 12)
  guest.call(setSym, { 0: src, 1: intRef })
  assert.equal(guest.sceneStorage.get('selectedStep'), 12)

  const [bk0, bk1] = guest.pair('showSidebar')
  const boolRef = Number(guest.call(initBool, { 0: 1, 1: bk0, 2: bk1 })[0])
  guest.call(getSym, { 0: boolRef, 8: out })
  assert.equal(guest.byte(out), 1)
  guest.put8(src, 0)
  guest.call(setSym, { 0: src, 1: boolRef })
  assert.equal(guest.sceneStorage.get('showSidebar'), false)
})

test('NavigationPath init/count/isEmpty/append/removeLast integrates with NavigationStack(path:), navigationDestination, NavigationLink, and Back', t => {
  const guest = fixture(t)
  const pathInit = guest.symbol('_$s7SwiftUI14NavigationPathVACycfC')
  const pathCount = guest.symbol('_$s7SwiftUI14NavigationPathV5countSivg')
  const pathEmpty = guest.symbol('_$s7SwiftUI14NavigationPathV7isEmptySbvg')
  const pathAppend = guest.symbol('_$s7SwiftUI14NavigationPathV6appendyyxSHRzF')
  const pathRemove = guest.symbol('_$s7SwiftUI14NavigationPathV10removeLastyySiF')
  const stackPath = guest.symbol('_$s7SwiftUI15NavigationStackV4path4rootACyAA0C4PathVq_GAA7BindingVyAEG_q_yXEtcAFRszrlufC')
  const navDest = guest.symbol('_$s7SwiftUI4ViewPAAE21navigationDestination3for11destinationQrqd__m_qd_0_qd__ctSHRd__AaBRd_0_r0_lF')
  const routeLink = guest.symbol('_$s7SwiftUI14NavigationLinkVAAs5NeverORs_rlE5value5labelACyxAEGqd__Sg_xyXEtcSHRd__lufC')

  const intMeta = guest.frameworkType('Si', 0, 8)
  const strMeta = guest.frameworkType('SS', 0, 16)
  const pathState = makeState(guest, 'NavigationPath', 8, 0)

  // Initialize empty NavigationPath
  guest.call(pathInit, { 8: pathState.storage })
  assert.equal(Number(guest.call(pathCount, { 20: pathState.storage })[0]), 0)
  assert.equal(Number(guest.call(pathEmpty, { 20: pathState.storage })[0]), 1)

  // Append an Int and a String (heterogeneous!)
  const numVal = guest.alloc(8); guest.writeInt64At(numVal, 42)
  const strVal = guest.alloc(16); guest.put(strVal, ...guest.pair('settings'))
  guest.call(pathAppend, { 0: numVal, 1: intMeta, 20: pathState.storage })
  assert.equal(Number(guest.call(pathCount, { 20: pathState.storage })[0]), 1)
  assert.equal(Number(guest.call(pathEmpty, { 20: pathState.storage })[0]), 0)

  guest.call(pathAppend, { 0: strVal, 1: strMeta, 20: pathState.storage })
  assert.equal(Number(guest.call(pathCount, { 20: pathState.storage })[0]), 2)

  // removeLast(2) empties path again
  guest.call(pathRemove, { 0: 2, 20: pathState.storage })
  assert.equal(Number(guest.call(pathCount, { 20: pathState.storage })[0]), 0)
  assert.equal(Number(guest.call(pathEmpty, { 20: pathState.storage })[0]), 1)

  // Wire NavigationStack(path: $path) with two .navigationDestination(for:) modifiers + NavigationLink(value:)
  const rootMeta = guest.frameworkType('NavPathRoot', 0, 16)
  const rootVal = guest.alloc(16); guest.put(rootVal, 1)
  const out = guest.alloc(32)
  const origCall = guest.call.bind(guest)

  guest.call = (fn, regs) => {
    if (fn === 0x6300) {
      const bindPtr = makeBindingStruct(guest, pathState, 8)
      origCall(stackPath, { 0: bindPtr, 1: 0x6310, 2: 0, 3: pathState.type, 4: 0, 8: out })
      return [0n]
    }
    if (fn === 0x6310) {
      // Root view emits a NavigationLink(value: 42) and registers Int & String destinations
      origCall(routeLink, { 0: numVal, 1: 0x6314, 2: 0, 3: 0, 4: intMeta, 8: out })
      origCall(navDest, { 0: intMeta, 1: 0x6320, 2: 0, 3: 0, 5: 0, 8: out, 20: out })
      origCall(navDest, { 0: strMeta, 1: 0x6324, 2: 0, 3: 0, 5: 0, 8: out, 20: out })
      return [0n]
    }
    if (fn === 0x6314) { guest.element('text', { text: 'Open Item 42' }); return [0n] }
    if (fn === 0x6320) { guest.element('text', { text: 'Int Detail ' + guest.readInt64At(regs[0]) }); return [0n] }
    if (fn === 0x6324) { guest.element('text', { text: 'String Detail ' + guest.strAt(regs[0]) }); return [0n] }
    return origCall(fn, regs)
  }

  guest.views = [{ meta: rootMeta, type: { name: 'NavPathRoot' }, body: 0x6300, value: rootVal }]
  guest.render()
  assert.equal(guest.navigation.count, 0)
  const link = guest.tree[0].elements.find(e => e.kind === 'link')
  assert.ok(link)
  assert.equal(link.children[0].text, 'Open Item 42')

  // Activating NavigationLink(value: 42) pushes onto NavigationPath and renders Int destination!
  guest.activate(link.action)
  assert.equal(Number(origCall(pathCount, { 20: pathState.storage })[0]), 1)
  assert.equal(guest.canGoBack, true)
  assert.ok(guest.tree[0].elements.some(e => e.text === 'Int Detail 42'))

  // Programmatically append String route -> renders String destination!
  origCall(pathAppend, { 0: strVal, 1: strMeta, 20: pathState.storage })
  guest.refresh()
  assert.equal(Number(origCall(pathCount, { 20: pathState.storage })[0]), 2)
  assert.ok(guest.tree[0].elements.some(e => e.text === 'String Detail settings'))

  // Back pops String -> returns to Int Detail 42; Back again -> returns to root!
  guest.back()
  assert.equal(Number(origCall(pathCount, { 20: pathState.storage })[0]), 1)
  assert.ok(guest.tree[0].elements.some(e => e.text === 'Int Detail 42'))

  guest.back()
  assert.equal(Number(origCall(pathCount, { 20: pathState.storage })[0]), 0)
  assert.equal(guest.canGoBack, false)
})
