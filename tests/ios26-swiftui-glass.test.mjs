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

function makeGuestBlock(guest, imp) {
  const block = guest.alloc(32)
  guest.put(block, guest.symbol('__NSConcreteGlobalBlock'), 0, imp, 0)
  return block
}

function objcSend(guest, receiver, selector, ...args) {
  const sel = guest.alloc(selector.length + 1)
  guest.write(sel, new TextEncoder().encode(selector + '\0'))
  const regs = { 0: receiver, 1: sel }
  for (let i = 0; i < args.length; i++) regs[i + 2] = args[i]
  return guest.call(guest.symbol('_objc_msgSend'), regs)
}

test('Glass value type supports regular, clear, identity, tint(Color?), interactive(_:), and Equatable', t => {
  const guest = fixture(t)
  const glassRegular = guest.symbol('_$s7SwiftUI5GlassV7regularACvgZ')
  const glassClear = guest.symbol('_$s7SwiftUI5GlassV5clearACvgZ')
  const glassIdentity = guest.symbol('_$s7SwiftUI5GlassV8identityACvgZ')
  const glassTint = guest.symbol('_$s7SwiftUI5GlassV4tintyAcA5ColorVSgF')
  const glassInteractive = guest.symbol('_$s7SwiftUI5GlassV11interactiveyACSbF')
  const glassInteractiveDefault = guest.symbol('_$s7SwiftUI5GlassV11interactiveyACSbFfA_')
  const glassEq = guest.symbol('_$s7SwiftUI5GlassV2eeoiySbAC_ACtFZ')
  const colorBlue = guest.symbol('_$s7SwiftUI5ColorV4blueACvgZ')
  const colorOrange = guest.symbol('_$s7SwiftUI5ColorV6orangeACvgZ')

  const gReg = guest.alloc(32)
  const gClr = guest.alloc(32)
  const gId = guest.alloc(32)
  guest.call(glassRegular, { 8: gReg })
  guest.call(glassClear, { 8: gClr })
  guest.call(glassIdentity, { 8: gId })

  assert.deepEqual(guest.readGlassStruct(gReg), { style: 'regular', tint: undefined, interactive: false })
  assert.deepEqual(guest.readGlassStruct(gClr), { style: 'clear', tint: undefined, interactive: false })
  assert.deepEqual(guest.readGlassStruct(gId), { style: 'identity', tint: undefined, interactive: false })

  // Default arg generator for .interactive(_ isEnabled: Bool = true)
  const defArg = guest.call(glassInteractiveDefault, {})
  assert.equal(defArg[0] & 1n, 1n)

  // Fluent chaining: Glass.clear.tint(.blue).interactive(true)
  const blueHandle = Number(guest.call(colorBlue, {})[0])
  const orangeHandle = Number(guest.call(colorOrange, {})[0])
  const gTinted = guest.alloc(32)
  guest.call(glassTint, { 0: blueHandle, 8: gTinted, 20: gClr })
  assert.deepEqual(guest.readGlassStruct(gTinted), { style: 'clear', tint: '#007aff', interactive: false })

  const gInteractive = guest.alloc(32)
  guest.call(glassInteractive, { 0: 1, 8: gInteractive, 20: gTinted })
  assert.deepEqual(guest.readGlassStruct(gInteractive), { style: 'clear', tint: '#007aff', interactive: true })

  // Clearing tint with nil and disabling interactive
  const gClearedTint = guest.alloc(32)
  guest.call(glassTint, { 0: 0, 8: gClearedTint, 20: gInteractive })
  assert.deepEqual(guest.readGlassStruct(gClearedTint), { style: 'clear', tint: undefined, interactive: true })

  const gNonInteractive = guest.alloc(32)
  guest.call(glassInteractive, { 0: 0, 8: gNonInteractive, 20: gClearedTint })
  assert.deepEqual(guest.readGlassStruct(gNonInteractive), { style: 'clear', tint: undefined, interactive: false })

  // Equatable compares style, resolved tint CSS, and interactive flag
  assert.equal(guest.call(glassEq, { 0: gClr, 1: gNonInteractive })[0], 1n)
  assert.equal(guest.call(glassEq, { 0: gReg, 1: gClr })[0], 0n)

  const gOrange = guest.alloc(32)
  guest.call(glassTint, { 0: orangeHandle, 8: gOrange, 20: gClr })
  assert.equal(guest.call(glassEq, { 0: gTinted, 1: gOrange })[0], 0n)
})

test('.glassEffect annotates elements with glass schema, honors shapes, and skips when isEnabled=false or identity', t => {
  const guest = fixture(t)
  const glassRegular = guest.symbol('_$s7SwiftUI5GlassV7regularACvgZ')
  const glassClear = guest.symbol('_$s7SwiftUI5GlassV5clearACvgZ')
  const glassIdentity = guest.symbol('_$s7SwiftUI5GlassV8identityACvgZ')
  const glassTint = guest.symbol('_$s7SwiftUI5GlassV4tintyAcA5ColorVSgF')
  const glassInteractive = guest.symbol('_$s7SwiftUI5GlassV11interactiveyACSbF')
  const colorPurple = guest.symbol('_$s7SwiftUI5ColorV6purpleACvgZ')

  const glassEffectFull = guest.symbol('_$s7SwiftUI4ViewPAAE11glassEffect_2in9isEnabledQrAA5GlassV_qd__SbtAA5ShapeRd__lF')
  const glassEffectIn = guest.symbol('_$s7SwiftUI4ViewPAAE11glassEffect_2inQrAA5GlassV_qd__tAA5ShapeRd__lF')
  const glassEffectBare = guest.symbol('_$s7SwiftUI4ViewPAAE11glassEffectQryF')
  const glassDefArg0 = guest.symbol('_$s7SwiftUI4ViewPAAE11glassEffect_2in9isEnabledQrAA5GlassV_qd__SbtAA5ShapeRd__lFfA_')
  const glassDefArg2 = guest.symbol('_$s7SwiftUI4ViewPAAE11glassEffect_2in9isEnabledQrAA5GlassV_qd__SbtAA5ShapeRd__lFfA1_')

  const capsuleMeta = guest.frameworkType('Capsule', 0, 8)
  const circleMeta = guest.frameworkType('Circle', 0, 8)
  const roundedRectMeta = guest.frameworkType('RoundedRectangle', 0, 16)

  // Verify default argument generators
  const defGlassBuf = guest.alloc(32)
  guest.call(glassDefArg0, { 8: defGlassBuf })
  assert.deepEqual(guest.readGlassStruct(defGlassBuf), { style: 'regular', tint: undefined, interactive: false })
  assert.equal(guest.call(glassDefArg2, {})[0] & 1n, 1n)

  guest.page = { type: 'GlassTest', elements: [] }
  const shapeBuf = guest.alloc(16)
  const outBuf = guest.alloc(16)

  // 1. Bare .glassEffect() -> regular, capsule
  const el0Ref = guest.element('text', { text: 'Default Glass' })
  const self0 = guest.alloc(8); guest.put(self0, el0Ref)
  guest.call(glassEffectBare, { 0: 0, 8: outBuf, 20: self0 })
  assert.equal(guest.page.elements[0].glass, true)
  assert.equal(guest.page.elements[0].glassStyle, 'regular')
  assert.equal(guest.page.elements[0].glassShape, 'capsule')
  assert.equal(guest.page.elements[0].glassTint, undefined)
  assert.equal(guest.page.elements[0].glassInteractive, undefined)

  // 2. .glassEffect(.clear.tint(.purple).interactive(), in: Circle())
  const gClr = guest.alloc(32), gClrTint = guest.alloc(32), gClrInt = guest.alloc(32)
  guest.call(glassClear, { 8: gClr })
  const purple = Number(guest.call(colorPurple, {})[0])
  guest.call(glassTint, { 0: purple, 8: gClrTint, 20: gClr })
  guest.call(glassInteractive, { 0: 1, 8: gClrInt, 20: gClrTint })

  const el1Ref = guest.element('button', { text: 'Play' })
  const self1 = guest.alloc(8); guest.put(self1, el1Ref)
  guest.call(glassEffectIn, { 0: gClrInt, 1: shapeBuf, 2: 0, 3: circleMeta, 8: outBuf, 20: self1 })
  assert.equal(guest.page.elements[1].glass, true)
  assert.equal(guest.page.elements[1].glassStyle, 'clear')
  assert.equal(guest.page.elements[1].glassTint, '#af52de')
  assert.equal(guest.page.elements[1].glassInteractive, true)
  assert.equal(guest.page.elements[1].glassShape, 'circle')

  // 3. .glassEffect(.regular, in: RoundedRectangle, isEnabled: true) -> rect
  const gReg = guest.alloc(32)
  guest.call(glassRegular, { 8: gReg })
  const el2Ref = guest.element('text', { text: 'Card' })
  const self2 = guest.alloc(8); guest.put(self2, el2Ref)
  guest.call(glassEffectFull, { 0: gReg, 1: shapeBuf, 2: 1, 3: 0, 4: roundedRectMeta, 8: outBuf, 20: self2 })
  assert.equal(guest.page.elements[2].glass, true)
  assert.equal(guest.page.elements[2].glassStyle, 'regular')
  assert.equal(guest.page.elements[2].glassShape, 'rect')

  // 4. isEnabled: false -> glass NOT applied!
  const el3Ref = guest.element('text', { text: 'Disabled Glass' })
  const self3 = guest.alloc(8); guest.put(self3, el3Ref)
  guest.call(glassEffectFull, { 0: gReg, 1: shapeBuf, 2: 0, 3: 0, 4: capsuleMeta, 8: outBuf, 20: self3 })
  assert.equal(guest.page.elements[3].glass, undefined)
  assert.equal(guest.page.elements[3].glassStyle, undefined)

  // 5. Glass.identity -> glass NOT applied!
  const gId = guest.alloc(32)
  guest.call(glassIdentity, { 8: gId })
  const el4Ref = guest.element('text', { text: 'Identity Glass' })
  const self4 = guest.alloc(8); guest.put(self4, el4Ref)
  guest.call(glassEffectFull, { 0: gId, 1: shapeBuf, 2: 1, 3: 0, 4: capsuleMeta, 8: outBuf, 20: self4 })
  assert.equal(guest.page.elements[4].glass, undefined)
  assert.equal(guest.page.elements[4].glassStyle, undefined)
})

test('GlassEffectContainer annotates children with glassContainer=true, preserves order and memoization', t => {
  const guest = fixture(t)
  const containerInit = guest.symbol('_$s7SwiftUI20GlassEffectContainerV7spacing7contentACyxG12CoreGraphics7CGFloatVSg_xyXEtcfC')
  const containerDefaultSpacing = guest.symbol('_$s7SwiftUI20GlassEffectContainerV7spacing7contentACyxG12CoreGraphics7CGFloatVSg_xyXEtcfCfA_')
  const glassEffectBare = guest.symbol('_$s7SwiftUI4ViewPAAE11glassEffectQryF')

  // Default spacing returns nil Optional<CGFloat> (tag 1)
  assert.equal(guest.call(containerDefaultSpacing, {})[0] & 1n, 1n)

  const rootMeta = guest.frameworkType('GlassContainerRoot', 0, 16)
  const rootVal = guest.alloc(16); guest.put(rootVal, 1)
  let bodyRuns = 0
  const origCall = guest.call.bind(guest)
  guest.call = (fn, regs) => {
    if (fn === 0x4000) {
      bodyRuns++
      origCall(containerInit, { 0: 0, 1: 0x4004, 2: 0, 3: 0, 8: guest.alloc(8) })
      return [0n]
    }
    if (fn === 0x4004) {
      const a = guest.element('button', { text: 'First' })
      const sa = guest.alloc(8); guest.put(sa, a)
      origCall(glassEffectBare, { 0: 0, 8: guest.alloc(8), 20: sa })

      guest.element('text', { text: 'Second' })

      const c = guest.element('button', { text: 'Third' })
      const sc = guest.alloc(8); guest.put(sc, c)
      origCall(glassEffectBare, { 0: 0, 8: guest.alloc(8), 20: sc })
      return [0n]
    }
    return origCall(fn, regs)
  }

  guest.views = [{ meta: rootMeta, type: { name: 'GlassContainerRoot' }, body: 0x4000, value: rootVal }]
  guest.render()
  assert.equal(bodyRuns, 1)
  const els1 = guest.tree[0].elements
  assert.deepEqual(els1.map(e => e.text), ['First', 'Second', 'Third'])
  assert.deepEqual(els1.map(e => e.glassContainer), [true, true, true])
  assert.equal(els1[0].glass, true)
  assert.equal(els1[1].glass, undefined)
  assert.equal(els1[2].glass, true)

  // Pure memoization hit on refresh preserves exact child order and glassContainer=true
  guest.refresh()
  assert.equal(bodyRuns, 1, 'GlassEffectContainer must not defeat pure view memoization')
  const els2 = guest.tree[0].elements
  assert.deepEqual(els2.map(e => e.text), ['First', 'Second', 'Third'])
  assert.deepEqual(els2.map(e => e.glassContainer), [true, true, true])
  assert.equal(els2[0].glass, true)
  assert.equal(els2[2].glass, true)
})

test('.glassEffectID and .glassEffectUnion annotate glassGroupId without breaking view identity', t => {
  const guest = fixture(t)
  const nsInit = guest.symbol('_$s7SwiftUI9NamespaceVACycfC')
  const nsWrapped = guest.symbol('_$s7SwiftUI9NamespaceV12wrappedValueAC2IDVvg')
  const glassId = guest.symbol('_$s7SwiftUI4ViewPAAE13glassEffectID_2inQrqd__Sg_AA9NamespaceV0F0VtSHRd__s8SendableRd__lF')
  const glassUnion = guest.symbol('_$s7SwiftUI4ViewPAAE16glassEffectUnion2id9namespaceQrqd__Sg_AA9NamespaceV2IDVtSHRd__s8SendableRd__lF')
  const strMeta = guest.frameworkType('SS', 0, 16)
  const intMeta = guest.frameworkType('Si', 0, 8)

  const ns1Buf = guest.alloc(8), ns2Buf = guest.alloc(8)
  guest.call(nsInit, { 8: ns1Buf })
  guest.call(nsInit, { 8: ns2Buf })
  const ns1 = Number(guest.call(nsWrapped, { 20: ns1Buf })[0])
  const ns2 = Number(guest.call(nsWrapped, { 20: ns2Buf })[0])
  assert.notEqual(ns1, ns2)

  guest.page = { type: 'GroupTest', elements: [] }
  const outBuf = guest.alloc(8)

  // String id in ns1 via .glassEffectID
  const strIdPtr = guest.alloc(16)
  guest.put(strIdPtr, ...guest.pair('toolbar-pill'))
  const el0 = guest.element('button', { text: 'Edit' })
  const s0 = guest.alloc(8); guest.put(s0, el0)
  guest.call(glassId, { 0: strIdPtr, 1: ns1, 2: 0, 3: strMeta, 8: outBuf, 20: s0 })
  assert.equal(guest.ptr(outBuf), el0, '.glassEffectID should preserve wrapped view reference')
  assert.equal(guest.page.elements[0].glassGroupId, `${ns1}:toolbar-pill`)

  // Same string id in ns1 via .glassEffectUnion -> matches same groupId!
  const el1 = guest.element('button', { text: 'Share' })
  const s1 = guest.alloc(8); guest.put(s1, el1)
  guest.call(glassUnion, { 0: strIdPtr, 1: ns1, 2: 0, 3: strMeta, 8: outBuf, 20: s1 })
  assert.equal(guest.page.elements[1].glassGroupId, guest.page.elements[0].glassGroupId)

  // Same string id in ns2 -> distinct groupId!
  const el2 = guest.element('button', { text: 'Other' })
  const s2 = guest.alloc(8); guest.put(s2, el2)
  guest.call(glassUnion, { 0: strIdPtr, 1: ns2, 2: 0, 3: strMeta, 8: outBuf, 20: s2 })
  assert.equal(guest.page.elements[2].glassGroupId, `${ns2}:toolbar-pill`)
  assert.notEqual(guest.page.elements[2].glassGroupId, guest.page.elements[0].glassGroupId)

  // Optional nil Int id -> no glassGroupId set
  const nilIntPtr = guest.alloc(16)
  guest.put(nilIntPtr, 42)
  guest.put8(nilIntPtr + 8, 1) // Optional<Int>.none
  const el3 = guest.element('button', { text: 'Ungrouped' })
  const s3 = guest.alloc(8); guest.put(s3, el3)
  guest.call(glassId, { 0: nilIntPtr, 1: ns1, 2: 0, 3: intMeta, 8: outBuf, 20: s3 })
  assert.equal(guest.page.elements[3].glassGroupId, undefined)
})

test('.buttonStyle(.glass) and .buttonStyle(.glassProminent) emit Liquid Glass button schema', t => {
  const guest = fixture(t)
  const btnStyle = guest.symbol('_$s7SwiftUI4ViewPAAE11buttonStyleyQrqd__AA015PrimitiveButtonE0Rd__lF')
  const glassStyleInit = guest.symbol('_$s7SwiftUI16GlassButtonStyleVACycfC')
  const glassStyleWithGlass = guest.symbol('_$s7SwiftUI16GlassButtonStyleVyAcA5GlassVcfC')
  const glassProminentInit = guest.symbol('_$s7SwiftUI25GlassProminentButtonStyleVACycfC')
  const glassClear = guest.symbol('_$s7SwiftUI5GlassV5clearACvgZ')
  const glassTint = guest.symbol('_$s7SwiftUI5GlassV4tintyAcA5ColorVSgF')
  const colorGreen = guest.symbol('_$s7SwiftUI5ColorV5greenACvgZ')

  const glassStyleMeta = guest.frameworkType('GlassButtonStyle', 0, 32)
  const glassProminentMeta = guest.frameworkType('GlassProminentButtonStyle', 0, 8)
  const plainMeta = guest.frameworkType('PlainButtonStyle', 0, 8)

  guest.page = { type: 'Buttons', elements: [] }
  const styleBuf = guest.alloc(32), outBuf = guest.alloc(8)

  // 1. .buttonStyle(.glass)
  guest.call(glassStyleInit, { 8: styleBuf })
  const b0 = guest.element('button', { text: 'Cancel' })
  const sb0 = guest.alloc(8); guest.put(sb0, b0)
  guest.call(btnStyle, { 0: styleBuf, 1: 0, 2: glassStyleMeta, 8: outBuf, 20: sb0 })
  assert.equal(guest.page.elements[0].glass, true)
  assert.equal(guest.page.elements[0].glassStyle, 'regular')
  assert.equal(guest.page.elements[0].glassInteractive, true)
  assert.equal(guest.page.elements[0].glassShape, 'capsule')

  // 2. .buttonStyle(.glassProminent) in light and dark mode
  const promBuf = guest.alloc(8)
  guest.call(glassProminentInit, { 8: promBuf })
  const b1 = guest.element('button', { text: 'Save' })
  const sb1 = guest.alloc(8); guest.put(sb1, b1)
  guest.call(btnStyle, { 0: promBuf, 1: 0, 2: glassProminentMeta, 8: outBuf, 20: sb1 })
  assert.equal(guest.page.elements[1].glass, true)
  assert.equal(guest.page.elements[1].glassStyle, 'regular')
  assert.equal(guest.page.elements[1].glassInteractive, true)
  assert.equal(guest.page.elements[1].glassShape, 'capsule')
  assert.equal(guest.page.elements[1].glassTint, '#007aff')
  assert.equal(guest.page.elements[1].style, 'prominent')

  guest.options.dark = true
  const b2 = guest.element('button', { text: 'Save Dark' })
  const sb2 = guest.alloc(8); guest.put(sb2, b2)
  guest.call(btnStyle, { 0: promBuf, 1: 0, 2: glassProminentMeta, 8: outBuf, 20: sb2 })
  assert.equal(guest.page.elements[2].glassTint, '#0a84ff')
  assert.equal(guest.page.elements[2].style, 'prominent')

  // 3. .buttonStyle(GlassButtonStyle(.clear.tint(.green)))
  const gClr = guest.alloc(32), gClrGreen = guest.alloc(32), customStyle = guest.alloc(32)
  guest.call(glassClear, { 8: gClr })
  const green = Number(guest.call(colorGreen, {})[0])
  guest.call(glassTint, { 0: green, 8: gClrGreen, 20: gClr })
  guest.call(glassStyleWithGlass, { 0: gClrGreen, 8: customStyle })
  const b3 = guest.element('button', { text: 'Go' })
  const sb3 = guest.alloc(8); guest.put(sb3, b3)
  guest.call(btnStyle, { 0: customStyle, 1: 0, 2: glassStyleMeta, 8: outBuf, 20: sb3 })
  assert.equal(guest.page.elements[3].glass, true)
  assert.equal(guest.page.elements[3].glassStyle, 'clear')
  assert.equal(guest.page.elements[3].glassTint, '#34c759')
  assert.equal(guest.page.elements[3].glassInteractive, true)
  assert.equal(guest.page.elements[3].glassShape, 'capsule')

  // 4. PlainButtonStyle does NOT set glass
  const b4 = guest.element('button', { text: 'Plain' })
  const sb4 = guest.alloc(8); guest.put(sb4, b4)
  guest.call(btnStyle, { 0: promBuf, 1: 0, 2: plainMeta, 8: outBuf, 20: sb4 })
  assert.equal(guest.page.elements[4].glass, undefined)
  assert.equal(guest.page.elements[4].style, 'PlainButtonStyle')
})

test('iOS 26 layout/presentation modifiers pass through content without trapping or marking views opaque', t => {
  const guest = fixture(t)
  const scrollEdgeStyle = guest.symbol('_$s7SwiftUI21ScrollEdgeEffectStyleV4softACvgZ')
  const scrollEdgeMod = guest.symbol('_$s7SwiftUI4ViewPAAE21scrollEdgeEffectStyle_3forQrAA06ScrollefG0VSg_AA4EdgeO3SetVtF')
  const tabMinimizeVal = guest.symbol('_$s7SwiftUI22TabBarMinimizeBehaviorV12onScrollDownACvgZ')
  const tabMinimizeMod = guest.symbol('_$s7SwiftUI4ViewPAAE22tabBarMinimizeBehavioryQrAA03TabeF0VF')
  const toolbarVisMod = guest.symbol('_$s7SwiftUI4ViewPAAE17toolbarVisibility_3forQrAA0E0O_AA16ToolbarPlacementVdtF')
  const presBgMod = guest.symbol('_$s7SwiftUI4ViewPAAE22presentationBackgroundyQrqd__AA10ShapeStyleRd__lF')
  const containerBgPlace = guest.symbol('_$s7SwiftUI28ContainerBackgroundPlacementV10navigationACvgZ')
  const containerBgMod = guest.symbol('_$s7SwiftUI4ViewPAAE19containerBackground_3forQrqd___AA09ContainerE9PlacementVtAA10ShapeStyleRd__lF')
  const materialThin = guest.symbol('_$s7SwiftUI8MaterialV12thinMaterialACvgZ')

  const rootMeta = guest.frameworkType('ModernLayoutRoot', 0, 16)
  const rootVal = guest.alloc(16); guest.put(rootVal, 7)
  let runs = 0
  const origCall = guest.call.bind(guest)
  guest.call = (fn, regs) => {
    if (fn === 0x4100) {
      runs++
      const tmp = guest.alloc(16)
      const el = guest.element('text', { text: 'Modern Chrome' })
      const slot = guest.alloc(8); guest.put(slot, el)
      origCall(scrollEdgeStyle, { 8: tmp })
      origCall(scrollEdgeMod, { 0: tmp, 1: 1, 8: slot, 20: slot })
      origCall(tabMinimizeVal, { 8: tmp })
      origCall(tabMinimizeMod, { 0: tmp, 8: slot, 20: slot })
      origCall(toolbarVisMod, { 0: 1, 1: 0, 8: slot, 20: slot })
      origCall(materialThin, { 8: tmp })
      origCall(containerBgPlace, { 8: tmp + 8 })
      origCall(containerBgMod, { 0: tmp, 1: tmp + 8, 8: slot, 20: slot })
      origCall(presBgMod, { 0: tmp, 8: guest.alloc(16), 20: slot })
      return [0n]
    }
    return origCall(fn, regs)
  }

  guest.views = [{ meta: rootMeta, type: { name: 'ModernLayoutRoot' }, body: 0x4100, value: rootVal }]
  guest.render()
  assert.equal(runs, 1)
  assert.equal(guest.tree[0].elements[0].text, 'Modern Chrome')

  // Must remain pure (not marked opaque!)
  guest.refresh()
  assert.equal(runs, 1, 'iOS 26 layout/presentation modifiers must keep views pure and memoizable')
})

test('FoundationModels fallback reports SystemLanguageModel.default as unavailable(.deviceNotEligible)', t => {
  const guest = fixture(t)
  const defaultModel = guest.symbol('_$s16FoundationModels19SystemLanguageModelC7defaultACvgZ')
  const availability = guest.symbol('_$s16FoundationModels19SystemLanguageModelC12availabilityAC12AvailabilityOvg')
  const isAvailable = guest.symbol('_$s16FoundationModels19SystemLanguageModelC11isAvailableSbvg')
  const availEq = guest.symbol('_$s16FoundationModels19SystemLanguageModelC12AvailabilityO2eeoiySbAE_AEtFZ')
  const availCaseAvailable = guest.symbol('_$s16FoundationModels19SystemLanguageModelC12AvailabilityO9availableyA2EmFWC')
  const availCaseUnavailable = guest.symbol('_$s16FoundationModels19SystemLanguageModelC12AvailabilityO11unavailableyAeC17UnavailableReasonOcAEmFWC')
  const reasonDeviceNotEligible = guest.symbol('_$s16FoundationModels19SystemLanguageModelC12AvailabilityO17UnavailableReasonO17deviceNotEligibleyA2GmFWC')
  const reasonNotEnabled = guest.symbol('_$s16FoundationModels19SystemLanguageModelC12AvailabilityO17UnavailableReasonO27appleIntelligenceNotEnabledyA2GmFWC')
  const reasonNotReady = guest.symbol('_$s16FoundationModels19SystemLanguageModelC12AvailabilityO17UnavailableReasonO13modelNotReadyyA2GmFWC')
  const availAvailableCtor = guest.symbol('_$s16FoundationModels19SystemLanguageModelC12AvailabilityO9availableyA2EmF')
  const sessionInit = guest.symbol('_$s16FoundationModels20LanguageModelSessionC5model12instructionsACAA06SystemcD0C_SSSgtcfC')
  const sessionRespond = guest.symbol('_$s16FoundationModels20LanguageModelSessionC7respond2to7optionsAC8ResponseVySSGSS_AA17GenerationOptionsVtYaKF')

  const model = Number(guest.call(defaultModel, {})[0])
  assert.ok(model > 0)
  assert.equal(guest.objects.get(model)?.name, 'SystemLanguageModel')
  assert.equal(Number(guest.call(defaultModel, {})[0]), model, 'SystemLanguageModel.default should return singleton')

  assert.equal(guest.call(isAvailable, { 20: model })[0], 0n)

  const availBuf = guest.alloc(16)
  guest.put(availBuf, 0xdeadbeef)
  guest.call(availability, { 8: availBuf, 20: model })
  const tagUnavail = guest.view(availCaseUnavailable, 4).getUint32(0, true)
  const tagAvail = guest.view(availCaseAvailable, 4).getUint32(0, true)
  const tagNotEligible = guest.view(reasonDeviceNotEligible, 4).getUint32(0, true)
  const tagNotEnabled = guest.view(reasonNotEnabled, 4).getUint32(0, true)
  const tagNotReady = guest.view(reasonNotReady, 4).getUint32(0, true)
  assert.equal(tagUnavail, 0)
  assert.equal(tagAvail, 1)
  assert.equal(tagNotEligible, 0)
  assert.equal(tagNotEnabled, 1)
  assert.equal(tagNotReady, 2)
  assert.equal(guest.byte(availBuf), tagUnavail, 'availability tag should be .unavailable')
  assert.equal(guest.byte(availBuf + 1), tagNotEligible, 'unavailable reason should be .deviceNotEligible')

  const availOther = guest.alloc(16)
  guest.call(availAvailableCtor, { 8: availOther })
  assert.equal(guest.call(availEq, { 0: availBuf, 1: availOther })[0], 0n)
  assert.equal(guest.call(availEq, { 0: availBuf, 1: availBuf })[0], 1n)

  // LanguageModelSession degrades cleanly without trapping
  const session = Number(guest.call(sessionInit, { 0: model })[0])
  assert.equal(guest.objects.get(session)?.name, 'LanguageModelSession')
  const respRegs = guest.call(sessionRespond, { 20: session })
  assert.ok(respRegs[8] !== 0n, 'respond() should return a clean Swift error in x21')
})

test('Speech fallback handles SFSpeechRecognizer authorizationStatus, requestAuthorization:, and isAvailable=false', t => {
  const guest = fixture(t)
  const cls = guest.symbol('_OBJC_CLASS_$_SFSpeechRecognizer')

  // authorizationStatus -> restricted (2)
  const auth = objcSend(guest, cls, 'authorizationStatus')
  assert.equal(auth[0], 2n)

  // requestAuthorization: invokes completion block with status 2
  let callbackStatus = -1
  const origCall = guest.call.bind(guest)
  guest.call = (fn, regs) => {
    if (fn === 0x4200) {
      callbackStatus = Number(regs[1])
      return [0n]
    }
    return origCall(fn, regs)
  }
  const authBlock = makeGuestBlock(guest, 0x4200)
  objcSend(guest, cls, 'requestAuthorization:', authBlock)
  assert.equal(callbackStatus, 2)

  // Instance alloc/init and isAvailable -> false (0)
  const allocd = Number(objcSend(guest, cls, 'alloc')[0])
  const recognizer = Number(objcSend(guest, allocd, 'init')[0])
  assert.equal(guest.objects.get(recognizer)?.name, 'SFSpeechRecognizer')
  assert.equal(objcSend(guest, recognizer, 'isAvailable')[0], 0n)
  assert.equal(objcSend(guest, recognizer, 'supportsOnDeviceRecognition')[0], 0n)
})

test('AppIntents fallback handles AppShortcutsProvider and AppIntent metadata & registration safely', t => {
  const guest = fixture(t)
  const updateShortcuts = guest.symbol('_$s10AppIntents20AppShortcutsProviderPAAE06updateB18ShortcutParametersyyFZ')
  const intentMeta = guest.symbol('_$s10AppIntents12IntentDialogVMa')
  const shortcutInit = guest.symbol('_$s10AppIntents11AppShortcutV6intent7phrases10shortTitle15systemImageNameACx_SaySSG10Foundation23LocalizedStringResourceVSSgtcAA0B6IntentRzlufC')
  const openAppWhenRun = guest.symbol('_$s10AppIntents9AppIntentPAAE14openAppWhenRunSbvgZ')
  const isDiscoverable = guest.symbol('_$s10AppIntents9AppIntentPAAE14isDiscoverableSbvgZ')
  const intentResult = guest.symbol('_$s10AppIntents9AppIntentPAAE6resultQryF')
  const depManager = guest.symbol('_$s10AppIntents20AppDependencyManagerC6sharedACvgZ')

  guest.call(updateShortcuts, {})
  const meta = Number(guest.call(intentMeta, {})[0])
  assert.ok(meta > 0)
  const shortcutOut = guest.alloc(32)
  guest.call(shortcutInit, { 8: shortcutOut })
  assert.equal(guest.call(openAppWhenRun, {})[0], 0n)
  assert.equal(guest.call(isDiscoverable, {})[0], 1n)
  guest.call(intentResult, { 8: guest.alloc(16) })
  const mgr = Number(guest.call(depManager, {})[0])
  assert.equal(guest.objects.get(mgr)?.name, 'AppDependencyManager')
})

test('EventKit fallback supports EKEventStore permissions, CRUD, date predicates, and per-guest isolation', t => {
  const guestA = fixture(t)
  const guestB = fixture(t)
  const storeCls = guestA.symbol('_OBJC_CLASS_$_EKEventStore')
  const eventCls = guestA.symbol('_OBJC_CLASS_$_EKEvent')

  // Authorization status & async-style completion callbacks
  assert.equal(objcSend(guestA, storeCls, 'authorizationStatusForEntityType:', 0)[0], 3n)
  assert.equal(objcSend(guestA, storeCls, 'authorizationStatusForEntityType:', 1)[0], 3n)

  const store = Number(objcSend(guestA, Number(objcSend(guestA, storeCls, 'alloc')[0]), 'init')[0])
  const grants = []
  const origCall = guestA.call.bind(guestA)
  guestA.call = (fn, regs) => {
    if (fn === 0x4300 || fn === 0x4304) {
      grants.push({ fn, granted: Number(regs[1]), err: Number(regs[2]) })
      return [0n]
    }
    return origCall(fn, regs)
  }
  objcSend(guestA, store, 'requestFullAccessToEventsWithCompletion:', makeGuestBlock(guestA, 0x4300))
  objcSend(guestA, store, 'requestFullAccessToRemindersWithCompletion:', makeGuestBlock(guestA, 0x4304))
  assert.deepEqual(grants, [
    { fn: 0x4300, granted: 1, err: 0 },
    { fn: 0x4304, granted: 1, err: 0 },
  ])

  // Create & save two events at different dates
  const ev1 = Number(objcSend(guestA, eventCls, 'eventWithEventStore:', store)[0])
  objcSend(guestA, ev1, 'setTitle:', guestA.object('NSString', 'Design Review'))
  objcSend(guestA, ev1, 'setNotes:', guestA.object('NSString', 'Liquid Glass polish'))
  objcSend(guestA, ev1, 'setStartDate:', guestA.object('NSDate', 1000))
  objcSend(guestA, ev1, 'setEndDate:', guestA.object('NSDate', 2000))
  const errPtr = guestA.alloc(8)
  guestA.put(errPtr, 0x1234)
  assert.equal(objcSend(guestA, store, 'saveEvent:span:error:', ev1, 0, errPtr)[0], 1n)
  assert.equal(guestA.ptr(errPtr), 0, 'successful save should clear error out-param')

  const ev2 = Number(objcSend(guestA, eventCls, 'eventWithEventStore:', store)[0])
  objcSend(guestA, ev2, 'setTitle:', guestA.object('NSString', 'Next Week'))
  objcSend(guestA, ev2, 'setStartDate:', guestA.object('NSDate', 50000))
  objcSend(guestA, ev2, 'setEndDate:', guestA.object('NSDate', 51000))
  assert.equal(objcSend(guestA, store, 'saveEvent:span:error:', ev2, 0, errPtr)[0], 1n)

  // Predicate query filters by date range
  const pred = Number(objcSend(guestA, store, 'predicateForEventsWithStartDate:endDate:calendars:',
    guestA.object('NSDate', 0), guestA.object('NSDate', 5000), 0)[0])
  const matched = Number(objcSend(guestA, store, 'eventsMatchingPredicate:', pred)[0])
  const matchedArr = guestA.objects.get(matched)?.value
  assert.equal(matchedArr.length, 1)
  const titleObj = Number(objcSend(guestA, matchedArr[0], 'title')[0])
  assert.equal(guestA.objects.get(titleObj)?.value, 'Design Review')

  // Lookup by eventIdentifier
  const idObj = Number(objcSend(guestA, ev1, 'eventIdentifier')[0])
  assert.ok(guestA.objects.get(idObj)?.value)
  assert.equal(Number(objcSend(guestA, store, 'eventWithIdentifier:', idObj)[0]), ev1)

  // Per-guest isolation: guestB has 0 events!
  const storeB = Number(objcSend(guestB, Number(objcSend(guestB, guestB.symbol('_OBJC_CLASS_$_EKEventStore'), 'alloc')[0]), 'init')[0])
  const allB = Number(objcSend(guestB, storeB, 'eventsMatchingPredicate:', 0)[0])
  assert.equal(guestB.objects.get(allB)?.value?.length, 0)

  // Remove event from guestA
  assert.equal(objcSend(guestA, store, 'removeEvent:span:error:', ev1, 0, errPtr)[0], 1n)
  const afterRemove = Number(objcSend(guestA, store, 'eventsMatchingPredicate:', pred)[0])
  assert.equal(guestA.objects.get(afterRemove)?.value?.length, 0)
  const allRemaining = Number(objcSend(guestA, store, 'eventsMatchingPredicate:', 0)[0])
  assert.equal(guestA.objects.get(allRemaining)?.value?.length, 1)
})

test('QuickLook SwiftUI .quickLookPreview(_:) and UIKit QLPreviewController emit quicklook schema and dismiss cleanly', t => {
  const guest = fixture(t)
  const qlMod = guest.symbol('_$s7SwiftUI4ViewP9QuickLookE05quickD7PreviewyQrAA7BindingVy10Foundation3URLVSgGF')
  const urlState = makeState(guest, 'URL', 8)
  guest.put(urlState.storage, 0) // initially nil

  const rootMeta = guest.frameworkType('QLRoot', 0, 16)
  const rootVal = guest.alloc(16); guest.put(rootVal, 1)
  const origCall = guest.call.bind(guest)
  guest.call = (fn, regs) => {
    if (fn === 0x4400) {
      const content = guest.element('text', { text: 'Documents' })
      const selfBuf = guest.alloc(8); guest.put(selfBuf, content)
      const curUrl = guest.ptr(urlState.storage)
      origCall(qlMod, { 0: 0, 1: urlState.id, 2: curUrl, 3: 0, 8: guest.alloc(8), 20: selfBuf })
      return [0n]
    }
    return origCall(fn, regs)
  }

  guest.views = [{ meta: rootMeta, type: { name: 'QLRoot' }, body: 0x4400, value: rootVal }]
  guest.render()
  assert.equal(guest.tree[0].elements.filter(e => e.kind === 'quicklook').length, 0)

  // Present a PDF via Binding<URL?>
  const pdfUrl = guest.object('NSURL', 'file:///docs/Quarterly%20Report.pdf')
  const setBuf = guest.alloc(8); guest.put(setBuf, pdfUrl)
  guest.setBinding(urlState.id, setBuf, 8)
  guest.refresh()
  const qlNodes = guest.tree[0].elements.filter(e => e.kind === 'quicklook')
  assert.equal(qlNodes.length, 1)
  assert.equal(qlNodes[0].text, 'Quarterly Report.pdf')
  assert.equal(qlNodes[0].value, 'file:///docs/Quarterly%20Report.pdf')
  assert.equal(qlNodes[0].system, 'doc.richtext')
  assert.ok(qlNodes[0].action > 0)

  // Activating the QuickLook dismiss action writes nil to the binding and clears preview
  guest.activate(qlNodes[0].action)
  assert.equal(guest.ptr(urlState.storage), 0)
  assert.equal(guest.tree[0].elements.filter(e => e.kind === 'quicklook').length, 0)

  // UIKit QLPreviewController emits quicklook element on reloadData
  const qlCls = guest.symbol('_OBJC_CLASS_$_QLPreviewController')
  const photoUrl = guest.object('NSURL', 'file:///photos/Sunset.heic')
  assert.equal(objcSend(guest, qlCls, 'canPreviewItem:', photoUrl)[0], 1n)
  const ctrl = Number(objcSend(guest, Number(objcSend(guest, qlCls, 'alloc')[0]), 'init')[0])
  const ds = guest.object('MockQLDataSource', { items: [photoUrl] })
  objcSend(guest, ctrl, 'setDataSource:', ds)
  guest.page = { type: 'QLUIKit', elements: [] }
  objcSend(guest, ctrl, 'reloadData')
  assert.equal(guest.page.elements.length, 1)
  assert.equal(guest.page.elements[0].kind, 'quicklook')
  assert.equal(guest.page.elements[0].text, 'Sunset.heic')
  assert.equal(guest.page.elements[0].value, 'file:///photos/Sunset.heic')
  assert.equal(guest.page.elements[0].system, 'photo')
  assert.ok(guest.page.elements[0].action > 0)
})
