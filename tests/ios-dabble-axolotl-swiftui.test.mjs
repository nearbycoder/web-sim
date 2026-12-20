import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { unpackIPA } from '../runtime/ios/package.mjs'
import { SWIFT_STDLIB_DISPATCH } from '../runtime/ios/swift.mjs'
import { swift } from '../runtime/ios/swift-wasm.mjs'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { views } from '../runtime/ios/views-wasm.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await loadUnicorn(MUnicorn)
const oil = await loadOil(await readFile('public/ios.wasm'))

function fixture(t, opts = {}) {
  const binary = arm64Fixture(words => {
    words(0x200, 0xd65f03c0) // ret
  })
  const guest = new Views(uc, binary, { oil, ...opts })
  t.after(() => guest.close())
  return guest
}

async function fileExists(p) {
  try { await access(p); return true } catch { return false }
}

test('SwiftUI.State<T> uses state_offset layout and supports init, get, set, and projectedValue', t => {
  const guest = fixture(t)
  const stateMa = guest.symbol('_$s7SwiftUI5StateVMa')
  const stateInit = guest.symbol('_$s7SwiftUI5StateV12wrappedValueACyxGx_tcfC')
  const stateGet = guest.symbol('_$s7SwiftUI5StateV12wrappedValuexvg')
  const stateSet = guest.symbol('_$s7SwiftUI5StateV12wrappedValuexvs')
  const stateProj = guest.symbol('_$s7SwiftUI5StateV14projectedValueAA7BindingVyxGvg')

  const intMeta = guest.frameworkType('Si', 0, 8)
  const bigMeta = guest.frameworkType('BigPayload', 0, 40)

  const [sIntMeta] = guest.call(stateMa, { 0: 0, 1: intMeta })
  const [sBigMeta] = guest.call(stateMa, { 0: 0, 1: bigMeta })
  assert.equal(guest.sizeOf(Number(sIntMeta)), 16)
  assert.equal(guest.sizeOf(Number(sBigMeta)), 48)
  assert.equal(guest.u32(Number(sIntMeta) + 20), 8)
  assert.equal(guest.u32(Number(sBigMeta) + 20), 40)

  // Initialize State<Int>(wrappedValue: 42)
  const initVal = guest.alloc(8)
  guest.put(initVal, 42)
  const stateSlot = guest.alloc(16)
  guest.call(stateInit, { 0: initVal, 1: intMeta, 8: stateSlot })

  const outVal = guest.alloc(8)
  guest.call(stateGet, { 0: Number(sIntMeta), 8: outVal, 20: stateSlot })
  assert.equal(guest.word(outVal), 42n)

  // Mutate via wrappedValue setter
  const nextVal = guest.alloc(8)
  guest.put(nextVal, 99)
  guest.call(stateSet, { 0: nextVal, 1: Number(sIntMeta), 20: stateSlot })
  guest.call(stateGet, { 0: Number(sIntMeta), 8: outVal, 20: stateSlot })
  assert.equal(guest.word(outVal), 99n)

  // Project Binding<Int>
  const bindingOut = guest.alloc(32)
  guest.call(stateProj, { 0: Number(sIntMeta), 8: bindingOut, 20: stateSlot })
  assert.equal(guest.word(bindingOut + 16), 99n)
  assert.ok(guest.states.has(guest.ptr(bindingOut + 8)))

  // Large payload (40 bytes) must not overflow its 48-byte @frozen State<BigPayload> slot
  const bigInit = guest.alloc(40)
  for (let i = 0; i < 5; i++) guest.put(bigInit + i * 8, 1000 + i)
  const bigGuard = guest.alloc(64)
  guest.put(bigGuard + 48, 0xdeadbeefn)
  guest.call(stateInit, { 0: bigInit, 1: bigMeta, 8: bigGuard })
  assert.equal(guest.word(bigGuard + 48), 0xdeadbeefn, 'State<BigPayload> must not write past 48 bytes')
  const bigOut = guest.alloc(40)
  guest.call(stateGet, { 0: Number(sBigMeta), 8: bigOut, 20: bigGuard })
  assert.equal(guest.word(bigOut + 32), 1004n)
})

test('SwiftUI.Link(destination:label:) and Link(_:destination:) emit link buttons and call openURL', t => {
  const opened = []
  const guest = fixture(t, { openURL: u => opened.push(u) })
  guest.page = { type: 'Root', elements: [] }

  const linkText = guest.symbol('_$s7SwiftUI4LinkVA2A4TextVRszrlE_11destinationACyAEGAA18LocalizedStringKeyV_10Foundation3URLVtcfC')
  const linkLabel = guest.symbol('_$s7SwiftUI4LinkV11destination5labelACyxG10Foundation3URLV_xyXEtcfC')

  const url1 = guest.object('NSURL', 'https://example.com/docs')
  const urlPtr1 = guest.alloc(8)
  guest.put(urlPtr1, url1)
  const [lo, hi] = guest.pair('Visit Docs')
  const out1 = guest.alloc(16)
  guest.call(linkText, { 0: lo, 1: hi, 2: 0, 3: 0, 4: urlPtr1, 8: out1 })

  const node1 = guest.page.elements.find(e => e.text === 'Visit Docs')
  assert.ok(node1)
  assert.equal(node1.kind, 'button')
  assert.equal(node1.role, 'link')
  assert.equal(node1.url, 'https://example.com/docs')
  guest.activate(node1.action)
  assert.deepEqual(opened, ['https://example.com/docs'])

  // Link(destination:label:)
  const url2 = guest.object('NSURL', 'https://example.com/about')
  const urlPtr2 = guest.alloc(8)
  guest.put(urlPtr2, url2)
  const origCall = guest.call.bind(guest)
  guest.call = (fn, regs) => {
    if (fn === 0x4000) {
      guest.element('text', { text: 'About Us' })
      return [0n]
    }
    return origCall(fn, regs)
  }
  const out2 = guest.alloc(16)
  origCall(linkLabel, { 0: urlPtr2, 1: 0x4000, 2: 0, 8: out2 })
  const node2 = guest.page.elements.find(e => e.url === 'https://example.com/about')
  assert.ok(node2)
  assert.equal(node2.kind, 'button')
  assert.equal(node2.role, 'link')
  assert.equal(node2.children?.[0]?.text, 'About Us')
  guest.activate(node2.action)
  assert.deepEqual(opened, ['https://example.com/docs', 'https://example.com/about'])
})

test('SwiftUI .fileExporter and _QuickLook_SwiftUI .quickLookPreview avoid double-capture', t => {
  const guest = fixture(t)
  guest.page = { type: 'Root', elements: [] }

  const fileExporter = guest.symbol('_$s7SwiftUI4ViewPAAE12fileExporter11isPresented8document11contentType15defaultFilename12onCompletionQrAA7BindingVySbG_qd__Sg07UniformJ11Identifiers6UTTypeVSSSgys6ResultOy10Foundation3URLVs5Error_pGctAA12FileDocumentRd__lF')
  const qlPreview = guest.symbol('_$s7SwiftUI4ViewP011_QuickLook_aB0E05quickE7PreviewyQrAA7BindingVy10Foundation3URLVSgGF')

  // Primitive self passthrough for fileExporter
  const btnRef = guest.element('button', { text: 'Export' })
  const selfBuf = guest.alloc(8)
  guest.put(selfBuf, btnRef)
  const outBuf = guest.alloc(8)
  guest.call(fileExporter, { 0: 0, 1: 0, 2: 0, 8: outBuf, 20: selfBuf })
  assert.equal(guest.ptr(outBuf), btnRef)

  // _QuickLook_SwiftUI quickLookPreview with active URL binding
  const urlHandle = guest.object('NSURL', 'file:///guest/Documents/report.pdf')
  const outQl = guest.alloc(8)
  guest.call(qlPreview, { 0: 0, 1: 0, 2: urlHandle, 8: outQl, 20: selfBuf })
  const qlNode = guest.page.elements.find(e => e.kind === 'quicklook')
  assert.ok(qlNode)
  assert.equal(qlNode.text, 'report.pdf')
  assert.equal(qlNode.system, 'doc.richtext')
})

test('SwiftUI Section, Label(title:icon:), LabeledContent, Menu, PasteButton, Color, Path, EditMode, EnvironmentValues', t => {
  const guest = fixture(t)
  guest.page = { type: 'Root', elements: [] }

  const origCall = guest.call.bind(guest)
  guest.call = (fn, regs) => {
    if (fn === 0x4100) { guest.element('text', { text: 'Row Inside Section' }); return [0n] }
    if (fn === 0x4104) { guest.element('text', { text: 'Custom Title' }); return [0n] }
    if (fn === 0x4108) { guest.element('image', { system: 'star.fill' }); return [0n] }
    return origCall(fn, regs)
  }

  // Section(_ titleKey:content:)
  const sectionKey = guest.symbol('_$s7SwiftUI7SectionVA2A4TextVRszAA4ViewR_AA05EmptyE0VRs0_rlE_7contentACyAEq_AHGAA18LocalizedStringKeyV_q_yXEtcfC')
  const [sLo, sHi] = guest.pair('General')
  origCall(sectionKey, { 0: sLo, 1: sHi, 2: 0, 3: 0, 4: 0x4100, 5: 0, 6: 0, 8: guest.alloc(16) })
  assert.ok(guest.page.elements.some(e => e.text === 'General' && e.role === 'heading'))
  assert.ok(guest.page.elements.some(e => e.text === 'Row Inside Section'))

  // Label(title:icon:)
  const labelBuilder = guest.symbol('_$s7SwiftUI5LabelV5title4iconACyxq_GxyXE_q_yXEtcfC')
  origCall(labelBuilder, { 0: 0x4104, 1: 0, 2: 0x4108, 3: 0, 8: guest.alloc(16) })
  const lbl = guest.page.elements.find(e => e.kind === 'label' && e.text === 'Custom Title')
  assert.ok(lbl)
  assert.equal(lbl.system, 'star.fill')

  // LabeledContent(_:value:) StringProtocol
  const labeledStr = guest.symbol('_$s7SwiftUI14LabeledContentVA2A4TextVRszAERs_rlE_5valueACyA2EGqd___qd_0_tcSyRd__SyRd_0_r0_lufC')
  const strMeta = guest.frameworkType('SS', 0, 16)
  const p1 = guest.alloc(16), p2 = guest.alloc(16)
  guest.put(p1, ...guest.pair('Version'))
  guest.put(p2, ...guest.pair('1.3.0'))
  origCall(labeledStr, { 0: p1, 1: p2, 2: strMeta, 3: strMeta, 8: guest.alloc(16) })
  assert.ok(guest.page.elements.some(e => e.text === 'Version' && e.role === 'term'))
  assert.ok(guest.page.elements.some(e => e.text === '1.3.0' && e.role === 'value'))

  // Color.accentColor & Color(_:white:opacity:)
  const accentFn = guest.symbol('_$s7SwiftUI5ColorV06accentC0ACvgZ')
  const [accentRef] = origCall(accentFn, {})
  assert.equal(guest.objects.get(Number(accentRef))?.value, '#007aff')

  const whiteColorFn = guest.symbol('_$s7SwiftUI5ColorV_5white7opacityA2C13RGBColorSpaceO_S2dtcfC')
  guest.double(0, 0.5); guest.double(1, 0.8)
  const [grayRef] = origCall(whiteColorFn, { 0: 0 })
  assert.equal(guest.objects.get(Number(grayRef))?.value, 'rgba(128,128,128,0.8)')

  // Path init / move / close
  const pathInit = guest.symbol('_$s7SwiftUI4PathVACycfC')
  const pathMove = guest.symbol('_$s7SwiftUI4PathV4move2toySo7CGPointV_tF')
  const pathClose = guest.symbol('_$s7SwiftUI4PathV12closeSubpathyyF')
  const pathSlot = guest.alloc(8)
  const [pathRef] = origCall(pathInit, { 8: pathSlot })
  guest.double(0, 10); guest.double(1, 20)
  origCall(pathMove, { 20: pathSlot })
  origCall(pathClose, { 20: pathSlot })
  assert.equal(guest.objects.get(Number(pathRef))?.value?.ops?.length, 2)

  // EditMode.isEditing
  const isEditingFn = guest.symbol('_$s7SwiftUI8EditModeO9isEditingSbvg')
  const emSlot = guest.alloc(8)
  guest.put8(emSlot, 0) // active
  assert.equal(origCall(isEditingFn, { 20: emSlot })[0], 1n)
  guest.put8(emSlot, 1) // inactive
  assert.equal(origCall(isEditingFn, { 20: emSlot })[0], 0n)

  // EnvironmentValues getters
  const isEnabledFn = guest.symbol('_$s7SwiftUI17EnvironmentValuesV9isEnabledSbvg')
  assert.equal(origCall(isEnabledFn, {})[0], 1n)
  const sizeClassFn = guest.symbol('_$s7SwiftUI17EnvironmentValuesV19horizontalSizeClassAA013UserInterfacefG0OSgvg')
  const scOut = guest.alloc(8)
  origCall(sizeClassFn, { 8: scOut })
  assert.equal(guest.byte(scOut), 0) // compact on default 393pt width
  assert.equal(guest.byte(scOut + 1), 0) // .some
})

test('Swift Stdlib String, Hasher, AnyHashable, SingleValue Codable, Tuple metadata, and AppIntents', t => {
  const guest = fixture(t)

  // String(repeating:count:)
  const repeatFn = guest.symbol('_$sSS9repeating5countS2S_SitcfC')
  const [abLo, abHi] = guest.pair('ab')
  const [rLo, rHi] = guest.call(repeatFn, { 0: abLo, 1: abHi, 2: 3 })
  assert.equal(guest.swiftString(rLo, rHi), 'ababab')

  // String(_:radix:uppercase:)
  const radixFn = guest.symbol('_$sSS_5radix9uppercaseSSx_SiSbtcSzRzlufC')
  const intMeta = guest.frameworkType('Si', 0, 8)
  const numPtr = guest.alloc(8)
  guest.put(numPtr, 255)
  const [hexLo, hexHi] = guest.call(radixFn, { 0: numPtr, 1: 16, 2: 1, 3: intMeta })
  assert.equal(guest.swiftString(hexLo, hexHi), 'FF')

  // String(cString:) & utf8CString
  const utf8CStrFn = guest.symbol('_$sSS11utf8CStrings15ContiguousArrayVys4Int8VGvg')
  const fromCStrFn = guest.symbol('_$sSS7cStringSSSPys4Int8VG_tcfC')
  const [hLo, hHi] = guest.pair('hello')
  const [arrBuf] = guest.call(utf8CStrFn, { 0: hLo, 1: hHi })
  assert.equal(Number(guest.word(Number(arrBuf) + 16)), 6) // "hello\0"
  const [cLo, cHi] = guest.call(fromCStrFn, { 0: Number(arrBuf) + 32 })
  assert.equal(guest.swiftString(cLo, cHi), 'hello')

  // Hasher._hash & AnyHashable equality
  const hashFn = guest.symbol('_$ss6HasherV5_hash4seed_S2i_s6UInt64VtFZ')
  const [h1] = guest.call(hashFn, { 0: 7, 1: 42 })
  const [h2] = guest.call(hashFn, { 0: 7, 1: 42 })
  const [h3] = guest.call(hashFn, { 0: 7, 1: 43 })
  assert.equal(h1, h2)
  assert.notEqual(h1, h3)

  const ahInit = guest.symbol('_$ss11AnyHashableVyABxcSHRzlufC')
  const ahEq = guest.symbol('_$ss11AnyHashableV2eeoiySbAB_ABtFZ')
  const strMeta = guest.frameworkType('SS', 0, 16)
  const s1 = guest.alloc(16), s2 = guest.alloc(16), s3 = guest.alloc(16)
  guest.put(s1, ...guest.pair('alpha'))
  guest.put(s2, ...guest.pair('alpha'))
  guest.put(s3, ...guest.pair('beta'))
  const a1 = guest.alloc(40), a2 = guest.alloc(40), a3 = guest.alloc(40)
  guest.call(ahInit, { 0: s1, 1: strMeta, 8: a1 })
  guest.call(ahInit, { 0: s2, 1: strMeta, 8: a2 })
  guest.call(ahInit, { 0: s3, 1: strMeta, 8: a3 })
  assert.equal(guest.call(ahEq, { 0: a1, 1: a2 })[0], 1n)
  assert.equal(guest.call(ahEq, { 0: a1, 1: a3 })[0], 0n)

  // SingleValueDecodingContainer & SingleValueEncodingContainer
  const decSingle = guest.symbol('_$ss7DecoderP20singleValueContainers06Singlec8DecodingD0_pyKFTj')
  const decStr = guest.symbol('_$ss28SingleValueDecodingContainerP6decodeyS2SmKFTj')
  const decObj = guest.object('Decoder', { input: 'codable-ok', snake: false })
  const decSlot = guest.alloc(8); guest.put(decSlot, decObj)
  const svDec = guest.alloc(40)
  guest.call(decSingle, { 8: svDec, 20: decSlot })
  const [dLo, dHi] = guest.call(decStr, { 20: svDec })
  assert.equal(guest.swiftString(dLo, dHi), 'codable-ok')

  const encSingle = guest.symbol('_$ss7EncoderP20singleValueContainers06Singlec8EncodingD0_pyFTj')
  const encStr = guest.symbol('_$ss28SingleValueEncodingContainerP6encodeyySSKFTj')
  const encRec = { value: undefined }
  const encObj = guest.object('Encoder', encRec)
  const encSlot = guest.alloc(8); guest.put(encSlot, encObj)
  const svEnc = guest.alloc(40)
  guest.call(encSingle, { 8: svEnc, 20: encSlot })
  const [eLo, eHi] = guest.pair('encoded-val')
  guest.call(encStr, { 0: eLo, 1: eHi, 20: svEnc })
  assert.equal(encRec.value, 'encoded-val')

  // _swift_getTupleTypeMetadata
  const tupleMetaFn = guest.symbol('_swift_getTupleTypeMetadata')
  const elems = guest.alloc(16)
  guest.put(elems, intMeta, strMeta)
  const [tMeta] = guest.call(tupleMetaFn, { 0: 0, 1: 2, 2: elems, 3: 0, 4: 0 })
  assert.equal(guest.word(Number(tMeta)), 0x301n)
  assert.equal(guest.sizeOf(Number(tMeta)), 24)

  // AppIntents: IntentParameter + AppShortcutsBuilder + String.IntentInputOptions
  const paramInit = guest.symbol('_$s10AppIntents15IntentParameterCAASS9ValueTypeRtzrlE5title11description7default12inputOptions07requestE6Dialog0J18ConnectionBehaviorACyxG10Foundation23LocalizedStringResourceV_AOSg09UnwrappedF0QzSgYtSSAAE0c5InputK0VSgAA0cM0VSgAA0unO0OYttcfC')
  const [paramObj] = guest.call(paramInit, {})
  assert.ok(guest.objects.has(Number(paramObj)))
  const inputOpts = guest.symbol('_$sSS10AppIntentsE18IntentInputOptionsV12keyboardType014capitalizationG09multiline11autocorrect11smartQuotes0K6DashesA2C08KeyboardG0OYt_AC014CapitalizationG0OYtSbYtSbYtSbYtSbYttcfC')
  guest.call(inputOpts, { 8: guest.alloc(32) })
})

test('Dabble & Axolotl IPAs achieve 100% SwiftUI, AppIntents, and pure SwiftStdlib symbol coverage + Dabble end-to-end navigation', async t => {
  const dabblePath = '.work/github-ipas/Dabble-iOS-unsigned.ipa'
  const axolotlPath = '.work/github-ipas/Axolotl-iOS.ipa'
  if (!(await fileExists(dabblePath)) || !(await fileExists(axolotlPath))) {
    t.skip('Dabble/Axolotl IPAs not present in .work/github-ipas/')
    return
  }

  const isData = name => name.startsWith('_$s') && (
    /(?:Mn|Mf|Mc|Mp|ML|Tu|WP|Wv|WV|WS|Tq|TL|Tl|Tn|Tb|MV|Wvd|QOMQ|FWC|Mb|MT|MM|Mm|MH|MK|MZ|Mi|Bo|Bs|Bn|Mo|Mr|Ms|Mt|Mu|Mw|Mx|My|Mz)$/.test(name) ||
    (/(?:[A-Za-z0-9_])N$/.test(name) && !/(?:vg|vs|vM)$/.test(name))
  )

  const handledByActivity = new Set([
    '_$s7SwiftUI4FontV6system_6design6weightA2C9TextStyleO_AC6DesignOSgAC6WeightVSgtFZ',
    '_$s7SwiftUI4ViewPAAE9draggableyQrqd__yXA16CoreTransferable0F0Rd__lF',
    '_$s7SwiftUI19AccessibilityTraitsV10isSelectedACvgZ',
    '_$s7SwiftUI19AccessibilityTraitsV7isImageACvgZ',
    '_$s7SwiftUI4TextV13strikethrough_5colorACSb_AA5ColorVSgtF',
  ])

  for (const ipaPath of [dabblePath, axolotlPath]) {
    const { binary } = await unpackIPA(new Uint8Array(await readFile(ipaPath)))
    const g = new Views(uc, binary, { oil })
    t.after(() => g.close())
    const unhandledSwiftUI = []
    const unhandledAppIntents = []
    for (const name of g.symbols.keys()) {
      if (isData(name)) continue
      const handled = !!(views.view_import(name) || swift.bind_intrinsic(name) || SWIFT_STDLIB_DISPATCH.has(name) || handledByActivity.has(name))
      if ((name.startsWith('_$s7SwiftUI') || name.startsWith('_$s11SwiftUICore') || name.includes('7SwiftUI')) && !handled) {
        unhandledSwiftUI.push(name)
      }
      if ((name.startsWith('_$s10AppIntents') || name.includes('10AppIntents')) && !handled && !g.dispatchModernFramework) {
        unhandledAppIntents.push(name)
      }
    }
    assert.deepEqual(unhandledSwiftUI, [], `Unhandled SwiftUI symbols in ${ipaPath}`)
    assert.deepEqual(unhandledAppIntents, [], `Unhandled AppIntents symbols in ${ipaPath}`)
  }

  // End-to-end launch + navigation + Settings sheet + iPad NavigationSplitView on real Dabble IPA
  const { binary, resources, images } = await unpackIPA(new Uint8Array(await readFile(dabblePath)))
  const phone = new Views(uc, binary, { oil, resources, images, width: 393, height: 852 })
  t.after(() => phone.close())
  phone.launch()

  const home = phone.tree.find(p => p.type === 'HomeView')
  assert.ok(home, 'Dabble should mount HomeView')
  assert.ok(home.elements.some(e => e.kind === 'title' && e.text === 'Dabble'))
  const todayLink = home.elements.find(e => e.kind === 'link' && e.children?.some(c => c.text === 'Today'))
  assert.ok(todayLink, 'HomeView should contain Today link')

  // Tap Today -> ListScreen
  phone.activate(todayLink.action)
  const listScreen = phone.tree.find(p => p.type === 'ListScreen')
  assert.ok(listScreen, 'Tapping Today should navigate to ListScreen')
  assert.ok(listScreen.elements.some(e => e.kind === 'title' && e.text === 'Today'))

  // Go back -> HomeView
  assert.equal(phone.canGoBack, true)
  phone.back()
  assert.ok(phone.tree.some(p => p.type === 'HomeView'))

  // Tap Settings gear -> SettingsView sheet
  const settingsBtn = phone.tree.find(p => p.type === 'HomeView')?.elements.find(e => e.kind === 'button' && e.children?.some(c => c.system === 'gearshape'))
  assert.ok(settingsBtn)
  phone.activate(settingsBtn.action)
  const settings = phone.tree.find(p => p.type === 'SettingsView')
  assert.ok(settings && settings.elements.length >= 10, 'SettingsView sheet should render')

  // iPad NavigationSplitView (sidebar + detail)
  const ipad = new Views(uc, binary, { oil, resources, images, display: { width: 1024, height: 1366 }, tablet: true })
  t.after(() => ipad.close())
  ipad.launch()
  assert.ok(ipad.tree.some(p => p.type === 'HomeView' && p.column === 'sidebar'))
  assert.ok(ipad.tree.some(p => p.type === 'ListScreen' && p.column === 'detail'))
})
