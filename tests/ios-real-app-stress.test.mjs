import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import 'fake-indexeddb/auto'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId, metrics } from '../runtime/devices.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { digest, unpackIPA } from '../runtime/ios/package.mjs'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { IOSState, savedFields } from '../web/ios-state.mjs'
import { openAppStorage } from '../web/storage.mjs'

const demoPath = process.env.WEB_SIM_TEST_DEMO_IPA
const tallyPath = process.env.WEB_SIM_TEST_IPA

const uc = await loadUnicorn(MUnicorn)
const oil = await loadOil(await readFile('public/ios.wasm'))

const CHUNK_MASK = 0xfffffn
const CHUNK_SIZE = 0x100000n

/**
 * Inspects a single-step ARM64 JIT bailout instruction to distinguish an intentional
 * 1 MiB Unicorn heap-chunk straddle (e.g., 16-byte STR Q / STP crossing 0x...ffff8)
 * from an unsupported ARM64 opcode bailout.
 */
function classifyBailout(guest, pcBig) {
  const pc = Number(pcBig)
  const word = guest.u32(pc)
  const rn = (word >>> 5) & 31
  const base = BigInt(guest.x(rn))
  // Unsigned-offset load/store (including SIMD Q 128-bit STR/LDR): op0=x11100xx
  const isUnsignedLdSt = (word & 0x3b000000) === 0x39000000
  // Register-offset load/store (e.g. STR Q0, [X19, X9] / LDR Xd, [Xn, Xm, LSL #scale])
  const isRegOffsetLdSt = (word & 0x3b200c00) === 0x38200800
  // Load/store pair (STP/LDP 64-bit or 128-bit): op0=x01010xx / x01011xx
  const isPairLdSt = (word & 0x3a000000) === 0x28000000
  // Unscaled immediate LDUR/STUR
  const isUnscaledLdSt = (word & 0x3b200c00) === 0x38000000
  let addr = base
  let width = 16n
  if (isUnsignedLdSt) {
    const size = (word >>> 30) & 3
    const isVec = ((word >>> 26) & 1) === 1
    const opc = (word >>> 22) & 3
    const scale = isVec && (opc & 2) ? 4 : size
    const imm12 = BigInt((word >>> 10) & 0xfff)
    width = 1n << BigInt(scale)
    addr = base + (imm12 << BigInt(scale))
  } else if (isRegOffsetLdSt) {
    const size = (word >>> 30) & 3
    const isVec = ((word >>> 26) & 1) === 1
    const opc = (word >>> 22) & 3
    const scale = isVec && (opc & 2) ? 4 : size
    const rm = (word >>> 16) & 31
    const option = (word >>> 13) & 7
    const shift = ((word >>> 12) & 1) ? scale : 0
    let idx = rm === 31 ? 0n : BigInt(guest.x(rm))
    if (option === 2) idx = BigInt.asUintN(32, idx) // UXTW
    else if (option === 6) idx = BigInt.asIntN(32, idx) // SXTW
    else if (option === 7) idx = BigInt.asIntN(64, idx) // SXTX
    width = 1n << BigInt(scale)
    addr = base + (idx << BigInt(shift))
  } else if (isPairLdSt) {
    const opc = (word >>> 30) & 3
    const isVec = ((word >>> 26) & 1) === 1
    const scale = isVec ? (2 + opc) : (2 + (opc >>> 1))
    let imm7 = (word >>> 15) & 0x7f
    if (imm7 & 0x40) imm7 -= 0x80
    width = (1n << BigInt(scale)) * 2n
    addr = base + (BigInt(imm7) << BigInt(scale))
  } else if (isUnscaledLdSt) {
    let imm9 = (word >>> 12) & 0x1ff
    if (imm9 & 0x100) imm9 -= 0x200
    addr = base + BigInt(imm9)
    width = 16n
  }
  const offsetInChunk = addr & CHUNK_MASK
  const crossesChunk = (isUnsignedLdSt || isRegOffsetLdSt || isPairLdSt || isUnscaledLdSt) && (offsetInChunk + width > CHUNK_SIZE)
  return {
    pc: '0x' + pc.toString(16),
    word: '0x' + word.toString(16).padStart(8, '0'),
    addr: '0x' + addr.toString(16),
    width: Number(width),
    kind: crossesChunk ? 'cross-chunk-boundary' : 'opcode-bailout',
  }
}

function instrumentBailouts(t, getGuest) {
  const bailouts = []
  const origStart = uc._uc_emu_start.bind(uc)
  uc._uc_emu_start = (handle, begin, until, timeout, count) => {
    const guest = getGuest()
    if (guest && count === 1 && until === begin + 4n) {
      bailouts.push(classifyBailout(guest, begin))
    }
    return origStart(handle, begin, until, timeout, count)
  }
  t.after(() => { uc._uc_emu_start = origStart })
  return bailouts
}

function allNodes(tree) {
  const out = []
  const walk = node => {
    if (!node || typeof node !== 'object') return
    out.push(node)
    if (Array.isArray(node.elements)) node.elements.forEach(walk)
    if (Array.isArray(node.children)) node.children.forEach(walk)
  }
  tree.forEach(walk)
  return out
}

function findButton(tree, rx) {
  return allNodes(tree).find(e => e.kind === 'button' && e.action && (
    rx.test(e.text || '') ||
    rx.test(e.accessibility || '') ||
    e.children?.some(c => rx.test(c.text || ''))
  ))
}

function measure(fn) {
  const start = performance.now()
  const value = fn()
  return { ms: Math.round((performance.now() - start) * 10) / 10, value }
}

test('Cosmos iOS live stress: cold boot, demo, ScrollGeometry, menu normalization, Details tabs, composer, Dark/Light & Duo fold',
  { skip: !demoPath ? 'Set WEB_SIM_TEST_DEMO_IPA to run Cosmos iOS live stress tests' : false, timeout: 120000 },
  async t => {
    const ipaBytes = await readFile(demoPath)
    const ipaHash = await digest(ipaBytes)
    const { app, binary, resources } = await unpackIPA(ipaBytes)
    const binHash = await digest(binary)

    let activeGuest = null
    const bailoutLog = instrumentBailouts(t, () => activeGuest)

    let hostNetworkCalls = 0
    const unhandledSymbols = []
    const guest = new Views(uc, binary, {
      oil,
      app,
      resources,
      bundle: app.bundle,
      display: metrics(byId.get('iphone-18-pro')),
      request: () => { hostNetworkCalls++; return { error: -1009 } },
      permissions: { notifications: 'denied' },
    })
    activeGuest = guest
    t.after(() => {
      activeGuest = null
      guest.close()
    })

    // Wrap dispatch to detect any unhandled iOS symbol traps cleanly
    const origDispatch = guest.dispatch.bind(guest)
    guest.dispatch = name => {
      try {
        return origDispatch(name)
      } catch (err) {
        if (/Unimplemented iOS import/i.test(String(err?.message || err))) {
          unhandledSymbols.push(name)
        }
        throw err
      }
    }

    // Intercept offline URLProtocol GetMessages so we verify real pagination + ScrollGeometry end-to-end
    let getMessagesCalls = 0
    const messageRequests = []
    const origProto = guest.protocolResponse.bind(guest)
    guest.protocolResponse = (req, ...rest) => {
      const url = guest.property(req.url)
      const res = origProto(req, ...rest)
      if (url.endsWith('/GetMessages') && res?.status === 200) {
        getMessagesCalls++
        messageRequests.push(req.body ? JSON.parse(new TextDecoder().decode(req.body)) : {})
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

    const opcodeBailouts = () => bailoutLog.filter(b => b.kind === 'opcode-bailout')
    const timings = {}

    // 1. Cold boot -> assert 0 bailouts, startup timing & view tree
    timings.bootMs = measure(() => {
      guest.launch(app.bundle)
      guest.advance()
    }).ms
    assert.ok(guest.tree.length > 0, 'Cold boot must render initial SwiftUI view tree')
    assert.equal(guest.jitStats.bailouts, 0, 'Cold boot must have 0 JIT bailouts')
    assert.equal(opcodeBailouts().length, 0, 'Cold boot must have 0 JIT opcode bailouts')
    assert.ok(guest.jitStats.jitInstructions > 10000, 'Cold boot must execute via ARM64-to-Wasm JIT')
    const tryDemo = findButton(guest.tree, /^try demo$/i)
    assert.ok(tryDemo, 'Cold boot must expose Try demo button')

    // 2. Tap Try demo -> verify session list renders cleanly
    timings.tryDemoMs = measure(() => {
      guest.activate(tryDemo.action)
    }).ms
    const sessionRows = guest.tree.filter(p => p.type === 'SessionRow')
    assert.ok(sessionRows.length > 0, 'Try demo must populate SessionRow list')
    assert.equal(opcodeBailouts().length, 0, 'Try demo must have 0 JIT opcode bailouts')

    // 3. Open a session -> verify defaultScrollAnchor bottom anchor & ScrollGeometry update
    const rowOwners = new Set(sessionRows.map(p => p.owner))
    const firstRow = allNodes(guest.tree).find(e => e.action && rowOwners.has(e.action))
    assert.ok(firstRow, 'Expected interactive session row link')
    timings.openSessionMs = measure(() => {
      guest.activate(firstRow.action)
    }).ms

    const transcript = () => guest.tree.find(p => p.type === 'ChatTranscript')
    assert.equal(transcript()?.anchor, 'bottom', 'ChatTranscript must report defaultScrollAnchor(.bottom)')
    assert.ok(guest.modifiers.filter(m => m.name === 'scrollGeometry').length >= 3, 'Expected scrollGeometry modifiers')
    assert.ok(guest.modifiers.filter(m => m.name === 'scrollPhase').length >= 1, 'Expected scrollPhase modifier')
    assert.ok(transcript().elements.some(e => e.kind === 'progress'), 'Expected top pagination ProgressView before loading older page')

    timings.scrollGeometryMs = measure(() => {
      guest.updateScrollGeometry({ offsetY: 0, contentHeight: 1500, containerHeight: 700, phase: 'interacting' })
    }).ms
    assert.equal(getMessagesCalls, 2, 'Scrolling to top must trigger older page GetMessages fetch')
    assert.equal(messageRequests[1].beforeTimestamp, '2026-12-19T20:00:00Z')
    assert.ok(!transcript().elements.some(e => e.kind === 'progress'), 'ProgressView must clear once pagination completes')
    assert.equal(opcodeBailouts().length, 0, 'Open session + ScrollGeometry must have 0 JIT opcode bailouts')

    // 4. Open ••• menu -> verify leading items, section divider normalization, Archive, and close
    const chatPage = guest.tree.find(p => p.type === 'ChatScreen')
    const menuBtn = chatPage?.elements.find(e => e.action && guest.actions.get(e.action)?.menu)
    assert.ok(menuBtn, 'Expected ChatScreen ••• toolbar menu button')
    timings.menuMs = measure(() => {
      guest.activate(menuBtn.action)
    }).ms
    const menuItems = guest.menu?.elements || []
    assert.ok(menuItems.length >= 6, 'Expected populated toolbar menu')
    assert.equal(menuItems[0].kind, 'text', 'Menu must lead with Workers section heading')
    assert.equal(menuItems[0].text, 'Workers')
    assert.equal(menuItems[0].role, 'heading')
    assert.notEqual(menuItems[0].kind, 'divider', 'Menu must not start with a leading divider')
    assert.notEqual(menuItems.at(-1).kind, 'divider', 'Menu must not end with a trailing divider')
    let dividerCount = 0
    for (let i = 0; i < menuItems.length; i++) {
      if (menuItems[i].kind === 'divider') {
        dividerCount++
        assert.notEqual(menuItems[i - 1]?.kind, 'divider', 'Menu must not contain consecutive duplicate dividers')
      }
    }
    assert.ok(dividerCount >= 1, 'Menu must normalize section boundaries into clean dividers')
    const archiveItem = menuItems.find(e => e.kind === 'button' && e.children?.some(c => /^Archive$/i.test(c.text || '')))
    assert.ok(archiveItem, 'Menu must include Archive item')
    assert.ok(archiveItem.children.some(c => c.system === 'archivebox'), 'Archive item must preserve archivebox SF Symbol')
    guest.closeMenu()
    assert.equal(guest.menu, undefined, 'closeMenu() must dismiss active menu')

    // 5. Open Details sheet, switch tabs (Preview / Changes / Terminal), and dismiss
    const infoBtn = allNodes(guest.tree).find(e => e.action && e.children?.some(c => c.system === 'info.circle'))
    assert.ok(infoBtn, 'Expected Details info.circle button')
    timings.detailsSheetMs = measure(() => {
      guest.activate(infoBtn.action)
      assert.equal(guest.sheets.length, 1, 'Details sheet must be presented')
      assert.ok(guest.tree.some(p => p.type === 'DetailsOverview'), 'DetailsOverview must render')

      const tapDetailsTab = label => {
        const tabBtn = guest.tree
          .filter(p => p.type === 'DetailsTabBar')
          .flatMap(p => p.elements)
          .find(e => e.action && e.children?.some(c => c.text === label))
        assert.ok(tabBtn, `Missing Details tab "${label}"`)
        guest.activate(tabBtn.action)
      }
      tapDetailsTab('Preview')
      assert.ok(guest.tree.some(p => p.type === 'PreviewRow'), 'Preview tab must render PreviewRow items')
      tapDetailsTab('Changes')
      assert.ok(guest.tree.some(p => p.type === 'ChangedFileRow'), 'Changes tab must render ChangedFileRow items')
      tapDetailsTab('Terminal')
      assert.ok(guest.tree.some(p => p.type === 'TerminalTab'), 'Terminal tab must render TerminalTab')
      guest.back()
      assert.equal(guest.sheets.length, 0, 'Dismissing Details sheet must return to conversation')
    }).ms
    assert.equal(opcodeBailouts().length, 0, 'Menu + Details sheet flow must have 0 JIT opcode bailouts')

    // 6. Type into composer & send follow-up
    const composerText = 'Stress test follow-up prompt'
    timings.composerSendMs = measure(() => {
      const field = allNodes(guest.tree).find(e => e.kind === 'field' && e.action)
      assert.ok(field, 'Expected active composer input field')
      guest.input(field.action, composerText)
      const updatedField = allNodes(guest.tree).find(e => e.kind === 'field' && e.value === composerText)
      assert.ok(updatedField, 'Composer field must reflect typed prompt')
      const sendBtn = allNodes(guest.tree).find(e => e.kind === 'button' && e.action && e.children?.some(c => c.system === 'arrow.up'))
      assert.ok(sendBtn, 'Expected composer send arrow.up button')
      guest.activate(sendBtn.action)
    }).ms
    const bubbles = guest.tree
      .filter(p => p.type === 'UserBubble')
      .flatMap(p => p.elements)
      .map(e => e.text)
    assert.ok(bubbles.includes(composerText), 'Sent follow-up prompt must appear in ChatTranscript UserBubble')

    // 7. Switch Dark <-> Light mode
    timings.themeToggleMs = measure(() => {
      for (const dark of [true, false, true, false]) {
        guest.options.dark = dark
        guest.begin()
        guest.refresh()
        guest.advance()
        assert.ok(guest.tree.some(p => p.type === 'ChatTranscript'), `ChatTranscript missing in dark=${dark}`)
      }
    }).ms

    // 8. Switch iPhone 18 Pro <-> iPhone Duo Open <-> iPhone Duo Cover
    timings.deviceSwitchMs = measure(() => {
      const profiles = [
        ['iphone-18-pro', false, false],
        ['iphone-duo', true, true],
        ['iphone-duo', false, false],
        ['iphone-18-pro', false, false],
      ]
      for (const [id, open, expectWide] of profiles) {
        const display = metrics(byId.get(id), open)
        assert.equal(display.open, open, `${id} open state mismatch`)
        Object.assign(guest.options, { display, tablet: display.pad })
        guest.begin()
        guest.refresh()
        guest.advance()
        assert.ok(guest.tree.some(p => p.elements.length > 0), `Empty tree on ${id} open=${open}`)
        if (expectWide) {
          assert.ok(guest.tree.some(p => p.column === 'sidebar'), 'iPhone Duo Open must render split sidebar column')
        }
      }
    }).ms

    // 9. Final integrity, zero unhandled traps, zero JIT opcode bailouts, byte-identical IPA/binary
    const opBailouts = opcodeBailouts()
    assert.equal(unhandledSymbols.length, 0, `Unexpected unhandled iOS symbols: ${unhandledSymbols.join(', ')}`)
    assert.equal(hostNetworkCalls, 0, 'Offline Cosmos stress flow must make 0 host network requests')
    assert.equal(opBailouts.length, 0, `Expected 0 JIT opcode bailouts, got: ${JSON.stringify(opBailouts)}`)
    assert.equal(await digest(ipaBytes), ipaHash, 'IPA bytes must remain untouched')
    assert.equal(await digest(binary), binHash, 'Mach-O executable bytes must remain untouched')

    const jit = guest.jitStats
    const stats = guest.stats()
    const totalMs = Math.round(Object.values(timings).reduce((a, b) => a + b, 0) * 10) / 10
    const jitCoverage = ((jit.jitInstructions / (jit.jitInstructions + jit.bailouts)) * 100).toFixed(6)
    t.diagnostic(
      `Cosmos iOS stress timings: total=${totalMs}ms ` +
      `(boot=${timings.bootMs}ms, tryDemo=${timings.tryDemoMs}ms, openSession=${timings.openSessionMs}ms, ` +
      `scrollGeo=${timings.scrollGeometryMs}ms, menu=${timings.menuMs}ms, details=${timings.detailsSheetMs}ms, ` +
      `composerSend=${timings.composerSendMs}ms, themeToggle=${timings.themeToggleMs}ms, deviceSwitch=${timings.deviceSwitchMs}ms) | ` +
      `JIT: ${jit.jitInstructions.toLocaleString()} insns, ${jit.jitBlocks.toLocaleString()} blocks, ` +
      `${jit.regionsCompiled} regions, compile=${jit.compileMs.toFixed(1)}ms, ` +
      `opcodeBailouts=0, chunkBoundaryFallbacks=${bailoutLog.length}, coverage=${jitCoverage}%, heap=${(stats.heapBytes / 1048576).toFixed(1)}MiB`
    )
  })

test('Tally iOS live stress: cold boot 100% JIT, 20-tap burst, Reset, 5 taps, persistent storage relaunch',
  { skip: !tallyPath ? 'Set WEB_SIM_TEST_IPA to run Tally iOS live stress tests' : false, timeout: 45000 },
  async t => {
    const ipaBytes = await readFile(tallyPath)
    const ipaHash = await digest(ipaBytes)
    const { app, binary, resources } = await unpackIPA(ipaBytes)
    const binHash = await digest(binary)

    const profile = randomUUID()
    const store = await openAppStorage(profile, { bundle: app.bundle, revision: app.hashes.ipa })

    const unhandledSymbols = []
    const launchGuest = (storage = undefined) => {
      const guest = new Views(uc, binary, {
        oil,
        app,
        resources,
        bundle: app.bundle,
        display: metrics(byId.get('iphone-18-pro')),
        storage,
      })
      const origDispatch = guest.dispatch.bind(guest)
      guest.dispatch = name => {
        try { return origDispatch(name) }
        catch (err) {
          if (/Unimplemented iOS import/i.test(String(err?.message || err))) unhandledSymbols.push(name)
          throw err
        }
      }
      return guest
    }

    const countText = g => g.tree.flatMap(p => p.elements).find(e => e.identifier === 'count')?.text
    const buttonById = (g, id) => g.tree.flatMap(p => p.elements).find(e => e.kind === 'button' && e.identifier === id)

    // 1. Cold boot -> assert 0 bailouts (100% JIT coverage)
    const guest1 = launchGuest()
    t.after(() => guest1.close())
    const state1 = new IOSState(guest1, store, () => {})

    const bootMs = measure(() => {
      guest1.launch(app.bundle)
      guest1.advance()
    }).ms
    assert.equal(countText(guest1), '0', 'Initial Tally count must be 0')
    assert.equal(guest1.jitStats.bailouts, 0, 'Tally cold boot must have 0 JIT bailouts (100% JIT coverage)')
    assert.ok(guest1.jitStats.jitInstructions > 0)

    // 2. Rapid 20-tap "+ Add one" burst (0 -> 20)
    const burstMs = measure(() => {
      for (let i = 1; i <= 20; i++) {
        const addBtn = buttonById(guest1, 'increment')
        assert.ok(addBtn?.action, 'Missing + Add one button')
        guest1.activate(addBtn.action)
        assert.equal(countText(guest1), String(i), `Counter mismatch on tap ${i}`)
        assert.equal(guest1.prefs.get('total'), i, `Preferences total mismatch on tap ${i}`)
      }
    }).ms
    assert.equal(guest1.jitStats.bailouts, 0, '20-tap burst must maintain 0 JIT bailouts')

    // 3. Tap Reset (20 -> 0)
    const resetMs = measure(() => {
      const resetBtn = buttonById(guest1, 'reset')
      assert.ok(resetBtn?.action, 'Missing Reset button')
      guest1.activate(resetBtn.action)
    }).ms
    assert.equal(countText(guest1), '0', 'Reset must zero counter')
    assert.equal(guest1.prefs.get('total'), 0, 'Reset must zero persisted total preference')

    // 4. Tap 5 more times (0 -> 5) and flush encrypted persistence
    for (let i = 1; i <= 5; i++) {
      guest1.activate(buttonById(guest1, 'increment').action)
    }
    assert.equal(countText(guest1), '5')
    assert.equal(guest1.prefs.get('total'), 5)
    await state1.flush()

    const jit1 = { ...guest1.jitStats }
    guest1.close()

    // 5. Relaunch fresh guest with saved storage and verify count restores to 5
    const restoredStorage = await store.load(savedFields)
    assert.deepEqual(restoredStorage.preferences, [['total', 5]], 'Encrypted store must persist total=5')

    const guest2 = launchGuest(restoredStorage)
    t.after(() => guest2.close())
    const relaunchMs = measure(() => {
      guest2.launch(app.bundle)
      guest2.advance()
    }).ms
    assert.equal(countText(guest2), '5', 'Relaunched Tally guest must restore count to 5')
    assert.equal(guest2.jitStats.bailouts, 0, 'Relaunched guest must have 0 JIT bailouts')

    // Verify continuing from restored state increments cleanly (5 -> 6)
    guest2.activate(buttonById(guest2, 'increment').action)
    assert.equal(countText(guest2), '6', 'Restored Tally must increment cleanly from 5 to 6')
    assert.equal(guest2.jitStats.bailouts, 0)
    assert.equal(unhandledSymbols.length, 0)
    assert.equal(await digest(ipaBytes), ipaHash)
    assert.equal(await digest(binary), binHash)

    t.diagnostic(
      `Tally iOS stress timings: boot=${bootMs}ms, 20-tap-burst=${burstMs}ms (${(burstMs / 20).toFixed(2)}ms/tap), ` +
      `reset=${resetMs}ms, relaunch=${relaunchMs}ms | ` +
      `JIT run1: ${jit1.jitInstructions} insns, 0 bailouts (100.0%), compile=${jit1.compileMs.toFixed(1)}ms | ` +
      `JIT relaunch: ${guest2.jitStats.jitInstructions} insns, 0 bailouts (100.0%)`
    )
  })

test('Tally iOS device & appearance matrix: iPhone 18 Pro, iPhone Duo Cover/Open, iPad Air 13 in Dark & Light modes',
  { skip: !tallyPath ? 'Set WEB_SIM_TEST_IPA to run Tally iOS live stress tests' : false, timeout: 45000 },
  async t => {
    const ipaBytes = await readFile(tallyPath)
    const { app, binary, resources } = await unpackIPA(ipaBytes)
    const guest = new Views(uc, binary, {
      oil,
      app,
      resources,
      bundle: app.bundle,
      display: metrics(byId.get('iphone-18-pro')),
    })
    t.after(() => guest.close())

    guest.launch(app.bundle)
    guest.advance()
    guest.activate(guest.tree.flatMap(p => p.elements).find(e => e.identifier === 'increment').action)

    const matrix = [
      ['iphone-18-pro', false],
      ['iphone-duo', false],
      ['iphone-duo', true],
      ['ipad-air-13', false],
    ]

    const matrixMs = measure(() => {
      for (const [id, open] of matrix) {
        const display = metrics(byId.get(id), open)
        for (const dark of [false, true]) {
          Object.assign(guest.options, { display, tablet: display.pad, dark })
          guest.begin()
          guest.refresh()
          guest.advance()

          assert.equal(guest.tree.length, 1, `${id} open=${open} dark=${dark}: expected single TallyController root`)
          const page = guest.tree[0]
          assert.equal(page.framework, 'UIKit')
          assert.equal(page.background, dark ? '#000000' : '#ffffff', `${id} dark=${dark} background mismatch`)

          const count = page.elements.find(e => e.identifier === 'count')
          const inc = page.elements.find(e => e.identifier === 'increment')
          const reset = page.elements.find(e => e.identifier === 'reset')
          assert.equal(count?.text, '1', `${id} open=${open} dark=${dark}: count lost across resize/theme`)
          assert.equal(count?.color, dark ? '#ffffff' : '#000000', `${id} dark=${dark} label color mismatch`)

          for (const el of [count, inc, reset]) {
            assert.ok(el?.bounds, `${id}: missing bounds`)
            assert.ok(el.bounds.width > 0 && el.bounds.height > 0, `${id}: non-positive bounds`)
            assert.ok(el.bounds.x >= 0 && el.bounds.y >= 0, `${id}: negative origin`)
            assert.ok(el.bounds.x + el.bounds.width <= display.width + 0.5, `${id}: overflows viewport width`)
            assert.ok(el.bounds.y + el.bounds.height <= display.height + 0.5, `${id}: overflows viewport height`)
          }
          if (display.pad || display.open) {
            assert.ok(inc.bounds.width <= 360.5 && inc.bounds.x > 100, `${id} wide layout must center capped column`)
          }
        }
      }
    }).ms

    assert.equal(guest.jitStats.bailouts, 0, 'Tally device/appearance matrix must have 0 JIT bailouts')
    t.diagnostic(
      `Tally iOS matrix (${matrix.length * 2} device×theme states): ${matrixMs}ms | ` +
      `JIT: ${guest.jitStats.jitInstructions} insns, 0 bailouts (100.0%)`
    )
  })
