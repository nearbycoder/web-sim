import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { Foundation } from '../runtime/ios/foundation.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { unpackIPA } from '../runtime/ios/package.mjs'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await loadUnicorn(MUnicorn)
const oil = await loadOil(await readFile('public/ios.wasm'))
const enc = new TextEncoder()
const dec = new TextDecoder()

function fixture(t, options = {}) {
  const image = arm64Fixture(put => {
    // 0x200: Swift closure trampoline for enumerateLines (x0,x1 = String, x2 = stopPtr, x20 = ctxBuf)
    // Appends count in [x20+0], stores last lo/hi at [x20+8]/[x20+16], stops when count == [x20+24]
    put(0x200,
      0xf9400289, // ldr x9, [x20]
      0x91000529, // add x9, x9, #1
      0xf9000289, // str x9, [x20]
      0xf9000680, // str x0, [x20, #8]
      0xf9000a81, // str x1, [x20, #16]
      0xf9400e8a, // ldr x10, [x20, #24]
      0xeb0a013f, // cmp x9, x10
      0x54000061, // b.ne +12 (skip stop)
      0x5280002b, // mov w11, #1
      0x3900004b, // strb w11, [x2]
      0xd65f03c0, // ret
    )
    // 0x240: Swift closure trampoline for concurrentPerform / undo handler (x0 = arg, x20 = ctxBuf)
    // Increments [x20+0] and adds x0 into [x20+8]
    put(0x240,
      0xf9400289, // ldr x9, [x20]
      0x91000529, // add x9, x9, #1
      0xf9000289, // str x9, [x20]
      0xf940068a, // ldr x10, [x20, #8]
      0x8b00014a, // add x10, x10, x0
      0xf900068a, // str x10, [x20, #8]
      0xd65f03c0, // ret
    )
    // 0x280: ObjC block trampoline (x0 = block with buf at +32, x1 = arg1)
    put(0x280,
      0xf9401009, // ldr x9, [x0, #32]
      0xf940012a, // ldr x10, [x9]
      0x9100054a, // add x10, x10, #1
      0xf900012a, // str x10, [x9]
      0xf9000521, // str x1, [x9, #8]
      0xd65f03c0, // ret
    )
    // 0x2c0: Swift closure trampoline for enumerateSubstrings (x0,x1 = Substring?, x6 = stopPtr, x20 = ctxBuf)
    put(0x2c0,
      0xf9400289, // ldr x9, [x20]
      0x91000529, // add x9, x9, #1
      0xf9000289, // str x9, [x20]
      0xf9000680, // str x0, [x20, #8]
      0xf9000a81, // str x1, [x20, #16]
      0xf9400e8a, // ldr x10, [x20, #24]
      0xeb0a013f, // cmp x9, x10
      0x54000061, // b.ne +12
      0x5280002b, // mov w11, #1
      0x390000cb, // strb w11, [x6]
      0xd65f03c0, // ret
    )
    // 0x300: Call symbol in x8 and copy D0 raw bits into x0
    put(0x300,
      0xa9bf7bfd, // stp x29, x30, [sp, #-16]!
      0xd63f0100, // blr x8
      0x9e660000, // fmov x0, d0
      0xa8c17bfd, // ldp x29, x30, [sp], #16
      0xd65f03c0, // ret
    )
  })
  const guest = new Foundation(uc, image, { oil, ...options })
  t.after(() => guest.close())
  const prop = ptr => guest.objects.get(ptr)?.value
  const call = (name, ...args) => guest.call(guest.symbol(name), args)
  const callRegs = (name, regs) => guest.call(guest.symbol(name), regs)
  const send = (obj, selector, ...args) => Number(call('_objc_msgSend', obj, guest.cstring(selector), ...args)[0])
  const callD0 = (name, regs = {}) => {
    const bits = guest.call(guest.image.base + 0x300, { ...regs, 8: guest.symbol(name) })[0]
    const dv = new DataView(new ArrayBuffer(8))
    dv.setBigUint64(0, bits, true)
    return dv.getFloat64(0, true)
  }
  const readSwiftStringArray = ptr => {
    const n = guest.ptr(ptr + 16)
    return Array.from({ length: n }, (_, i) => guest.strAt(ptr + 32 + i * 16))
  }
  const makeURLBox = urlStr => {
    const slot = guest.alloc(8)
    guest.put(slot, guest.object('NSURL', urlStr))
    return slot
  }
  return { guest, prop, call, callRegs, send, callD0, readSwiftStringArray, makeURLBox }
}

test('Foundation.URL full path, component, fileURL, host, scheme, equality and ObjC bridge API', t => {
  const { guest: g, prop, callRegs, send, makeURLBox } = fixture(t)
  const out = g.alloc(8)

  // URL(fileURLWithPath:isDirectory:) & URL(fileURLWithPath:)
  const [pLo, pHi] = g.pair('/guest/Library/Application Support')
  callRegs('_$s10Foundation3URLV15fileURLWithPath11isDirectoryACSSh_SbtcfC', { 0: pLo, 1: pHi, 2: 1, 8: out })
  const baseUrlStr = prop(g.ptr(out))
  assert.equal(baseUrlStr, 'file:///guest/Library/Application%20Support/')

  // appendingPathComponent(_:isDirectory:)
  const baseSlot = makeURLBox(baseUrlStr)
  const [dLo, dHi] = g.pair('Dabble')
  callRegs('_$s10Foundation3URLV22appendingPathComponent_11isDirectoryACSS_SbtF', { 0: dLo, 1: dHi, 2: 1, 8: out, 20: baseSlot })
  assert.equal(prop(g.ptr(out)), 'file:///guest/Library/Application%20Support/Dabble/')

  // appendingPathComponent(_:)
  const dirSlot = makeURLBox(prop(g.ptr(out)))
  const [fLo, fHi] = g.pair('notes db.sqlite')
  callRegs('_$s10Foundation3URLV22appendingPathComponentyACSSF', { 0: fLo, 1: fHi, 8: out, 20: dirSlot })
  const dbUrlStr = prop(g.ptr(out))
  assert.equal(dbUrlStr, 'file:///guest/Library/Application%20Support/Dabble/notes%20db.sqlite')

  // URL.path (decoded) & URL.path(percentEncoded:)
  const dbSlot = makeURLBox(dbUrlStr)
  assert.equal(g.swiftString(...callRegs('_$s10Foundation3URLV4pathSSvg', { 20: dbSlot })),
    '/guest/Library/Application Support/Dabble/notes db.sqlite')
  assert.equal(g.swiftString(...callRegs('_$s10Foundation3URLV4path14percentEncodedSSSb_tF', { 0: 1, 20: dbSlot })),
    '/guest/Library/Application%20Support/Dabble/notes%20db.sqlite')
  assert.equal(g.swiftString(...callRegs('_$s10Foundation3URLV4path14percentEncodedSSSb_tF', { 0: 0, 20: dbSlot })),
    '/guest/Library/Application Support/Dabble/notes db.sqlite')

  // lastPathComponent & pathExtension
  assert.equal(g.swiftString(...callRegs('_$s10Foundation3URLV17lastPathComponentSSvg', { 20: dbSlot })), 'notes db.sqlite')
  assert.equal(g.swiftString(...callRegs('_$s10Foundation3URLV13pathExtensionSSvg', { 20: dbSlot })), 'sqlite')

  // deletingPathExtension & deletingLastPathComponent
  callRegs('_$s10Foundation3URLV21deletingPathExtensionACyF', { 8: out, 20: dbSlot })
  assert.equal(prop(g.ptr(out)), 'file:///guest/Library/Application%20Support/Dabble/notes%20db')
  callRegs('_$s10Foundation3URLV25deletingLastPathComponentACyF', { 8: out, 20: dbSlot })
  assert.equal(prop(g.ptr(out)), 'file:///guest/Library/Application%20Support/Dabble/')

  // mutating appendPathComponent(_:)
  const mutSlot = makeURLBox('file:///guest/Documents')
  const [mLo, mHi] = g.pair('journal.md')
  callRegs('_$s10Foundation3URLV19appendPathComponentyySSF', { 0: mLo, 1: mHi, 20: mutSlot })
  assert.equal(prop(g.ptr(mutSlot)), 'file:///guest/Documents/journal.md')

  // standardizedFileURL
  const messySlot = makeURLBox('file:///guest/Documents//sub/../notes/./a.txt')
  callRegs('_$s10Foundation3URLV016standardizedFileB0ACvg', { 8: out, 20: messySlot })
  assert.equal(prop(g.ptr(out)), 'file:///guest/Documents/notes/a.txt')

  // startAccessingSecurityScopedResource / stopAccessingSecurityScopedResource
  assert.equal(callRegs('_$s10Foundation3URLV36startAccessingSecurityScopedResourceSbyF', { 20: dbSlot })[0], 1n)
  callRegs('_$s10Foundation3URLV35stopAccessingSecurityScopedResourceyyF', { 20: dbSlot })

  // host & scheme (file URL has nil host; https URL has host)
  assert.deepEqual(callRegs('_$s10Foundation3URLV4hostSSSgvg', { 20: dbSlot }).slice(0, 2), [0n, 0n])
  assert.equal(g.swiftString(...callRegs('_$s10Foundation3URLV6schemeSSSgvg', { 20: dbSlot })), 'file')
  const webSlot = makeURLBox('https://api.example.com:8443/v1/items?a=1')
  assert.equal(g.swiftString(...callRegs('_$s10Foundation3URLV4hostSSSgvg', { 20: webSlot })), 'api.example.com')
  assert.equal(g.swiftString(...callRegs('_$s10Foundation3URLV4host14percentEncodedSSSgSb_tF', { 0: 1, 20: webSlot })), 'api.example.com')

  // Bridge to/from Objective-C & URL.==
  const nsUrl = Number(callRegs('_$s10Foundation3URLV19_bridgeToObjectiveCSo5NSURLCyF', { 20: dbSlot })[0])
  assert.equal(prop(nsUrl), dbUrlStr)
  callRegs('_$s10Foundation3URLV36_unconditionallyBridgeFromObjectiveCyACSo5NSURLCSgFZ', { 0: nsUrl, 8: out })
  assert.equal(callRegs('_$s10Foundation3URLV2eeoiySbAC_ACtFZ', { 0: dbSlot, 1: out })[0], 1n)
  assert.equal(callRegs('_$s10Foundation3URLV2eeoiySbAC_ACtFZ', { 0: dbSlot, 1: webSlot })[0], 0n)

  // NSURL ObjC messaging
  const cls = g.symbol('_OBJC_CLASS_$_NSURL')
  const objUrl = send(cls, 'fileURLWithPath:isDirectory:', g.object('NSString', '/guest/Documents/sub'), 1)
  assert.equal(prop(objUrl), 'file:///guest/Documents/sub/')
  assert.equal(send(objUrl, 'isFileURL'), 1)
  const child = send(objUrl, 'URLByAppendingPathComponent:', g.object('NSString', 'note.txt'))
  assert.equal(prop(send(child, 'path')), '/guest/Documents/sub/note.txt')
  assert.equal(prop(send(child, 'lastPathComponent')), 'note.txt')
  assert.equal(prop(send(child, 'pathExtension')), 'txt')
  assert.equal(prop(send(child, 'URLByDeletingPathExtension')), 'file:///guest/Documents/sub/note')
})

test('Data and String file I/O interoperate across percent-encoded URLs and raw paths', t => {
  const { guest: g, prop, callRegs, send, makeURLBox } = fixture(t)
  const urlSlot = makeURLBox('file:///guest/Library/Application%20Support/Dabble/data.bin')
  const payload = enc.encode('hello dabble 🪶')
  const [dLo, dHi] = g.dataPair(payload)

  // Data.write(to:options:)
  const writeRegs = callRegs('_$s10Foundation4DataV5write2to7optionsyAA3URLV_So20NSDataWritingOptionsVtKF', { 0: urlSlot, 1: 0, 2: dLo, 3: dHi, 21: 0 })
  assert.equal(writeRegs[8], 0n)

  // withoutOverwriting (bit 1 = 2) fails with CocoaError 516
  const dupRegs = callRegs('_$s10Foundation4DataV5write2to7optionsyAA3URLV_So20NSDataWritingOptionsVtKF', { 0: urlSlot, 1: 2, 2: dLo, 3: dHi, 21: 0 })
  assert.deepEqual(prop(Number(dupRegs[8])), { domain: 'NSCocoaErrorDomain', code: 516 })

  // NSFileManager.fileExistsAtPath: with decoded path finds percent-encoded file!
  const fm = send(g.symbol('_OBJC_CLASS_$_NSFileManager'), 'defaultManager')
  assert.equal(send(fm, 'fileExistsAtPath:', g.object('NSString', '/guest/Library/Application Support/Dabble/data.bin')), 1)

  // Data(contentsOf:options:) reads via decoded URL too
  const decodedSlot = makeURLBox('file:///guest/Library/Application Support/Dabble/data.bin')
  const readRegs = callRegs('_$s10Foundation4DataV10contentsOf7optionsAcA3URLVh_So20NSDataReadingOptionsVtKcfC', { 0: decodedSlot, 1: 0, 21: 0 })
  assert.equal(readRegs[8], 0n)
  assert.equal(dec.decode(g.data(readRegs[0], readRegs[1])), 'hello dabble 🪶')

  // Data._Representation subscript & hash(into:)
  assert.equal(callRegs('_$s10Foundation4DataV15_RepresentationOys5UInt8VSicig', { 0: 0, 1: readRegs[0], 2: readRegs[1] })[0], BigInt('h'.charCodeAt(0)))
  assert.equal(callRegs('_$s10Foundation4DataV15_RepresentationOys5UInt8VSicig', { 0: 6, 1: readRegs[0], 2: readRegs[1] })[0], BigInt('d'.charCodeAt(0)))
  const hasher = g.alloc(8)
  g.put(hasher, 42n)
  callRegs('_$s10Foundation4DataV4hash4intoys6HasherVz_tF', { 0: hasher, 1: readRegs[0], 2: readRegs[1] })
  assert.notEqual(g.word(hasher), 42n)

  // String.write(to:atomically:encoding:) & String(contentsOf:encoding:)
  const txtSlot = makeURLBox('file:///guest/Documents/note.md')
  const strSlot = g.alloc(16)
  g.put(strSlot, ...g.pair('# Title\nLine 2'))
  const swRegs = callRegs('_$sSy10FoundationE5write2to10atomically8encodingyAA3URLV_SbSSAAE8EncodingVtKF', {
    0: txtSlot, 1: 1, 2: 4, 3: g.frameworkType('SS'), 20: strSlot, 21: 0,
  })
  assert.equal(swRegs[8], 0n)
  const srRegs = callRegs('_$sSS10FoundationE10contentsOf8encodingSSAA3URLVh_SSAAE8EncodingVtKcfC', { 0: txtSlot, 1: 4, 21: 0 })
  assert.equal(srRegs[8], 0n)
  assert.equal(g.swiftString(srRegs[0], srRegs[1]), '# Title\nLine 2')

  // Missing file sets CocoaError 260
  const missSlot = makeURLBox('file:///guest/Documents/missing.md')
  const mrRegs = callRegs('_$sSS10FoundationE10contentsOf8encodingSSAA3URLVh_SSAAE8EncodingVtKcfC', { 0: missSlot, 1: 4, 21: 0 })
  assert.deepEqual(prop(Number(mrRegs[8])), { domain: 'NSCocoaErrorDomain', code: 260 })

  // String.utf8CString produces null-terminated ContiguousArray<Int8>
  const [cArr] = callRegs('_$sSS11utf8CStrings15ContiguousArrayVys4Int8VGvg', { 0: g.pair('/guest/a.db')[0], 1: g.pair('/guest/a.db')[1] })
  const arrPtr = Number(cArr)
  assert.equal(g.ptr(arrPtr + 16), 12)
  assert.equal(g.string(arrPtr + 32), '/guest/a.db')
  assert.equal(g.byte(arrPtr + 32 + 11), 0)

  // String._forceBridgeFromObjectiveC & _conditionallyBridgeFromObjectiveC
  const bridgeOut = g.alloc(16)
  const nsStr = g.object('NSString', 'bridged text')
  assert.equal(callRegs('_$sSS10FoundationE34_conditionallyBridgeFromObjectiveC_6resultSbSo8NSStringC_SSSgztFZ', { 0: nsStr, 1: bridgeOut })[0], 1n)
  assert.equal(g.strAt(bridgeOut), 'bridged text')
  const nonStr = g.object('NSNumber', 99)
  assert.equal(callRegs('_$sSS10FoundationE34_conditionallyBridgeFromObjectiveC_6resultSbSo8NSStringC_SSSgztFZ', { 0: nonStr, 1: bridgeOut })[0], 0n)
})

test('CharacterSet, StringProtocol splitting, percent encoding, line and substring enumeration', t => {
  const { guest: g, callRegs, readSwiftStringArray } = fixture(t)
  const cs = g.alloc(8)
  const ssMeta = g.frameworkType('SS')

  // CharacterSet.newlines + components(separatedBy:)
  callRegs('_$s10Foundation12CharacterSetV8newlinesACvgZ', { 8: cs })
  const src = g.alloc(16)
  g.put(src, ...g.pair('alpha\nbeta\rgamma'))
  const [partsPtr] = callRegs('_$sSy10FoundationE10components11separatedBySaySSGAA12CharacterSetV_tF', { 0: cs, 1: ssMeta, 20: src })
  assert.deepEqual(readSwiftStringArray(Number(partsPtr)), ['alpha', 'beta', 'gamma'])

  // CharacterSet.letters & alphanumerics contains
  callRegs('_$s10Foundation12CharacterSetV7lettersACvgZ', { 8: cs })
  assert.equal(callRegs('_$s10Foundation12CharacterSetV8containsySbs7UnicodeO6ScalarVF', { 0: 'é'.codePointAt(0), 20: cs })[0], 1n)
  assert.equal(callRegs('_$s10Foundation12CharacterSetV8containsySbs7UnicodeO6ScalarVF', { 0: '5'.codePointAt(0), 20: cs })[0], 0n)
  callRegs('_$s10Foundation12CharacterSetV13alphanumericsACvgZ', { 8: cs })
  assert.equal(callRegs('_$s10Foundation12CharacterSetV8containsySbs7UnicodeO6ScalarVF', { 0: '5'.codePointAt(0), 20: cs })[0], 1n)

  // CharacterSet.urlPathAllowed + addingPercentEncoding
  callRegs('_$s10Foundation12CharacterSetV14urlPathAllowedACvgZ', { 8: cs })
  g.put(src, ...g.pair('/folder/hello world?x=1'))
  const encoded = g.swiftString(...callRegs('_$sSy10FoundationE21addingPercentEncoding21withAllowedCharactersSSSgAA12CharacterSetV_tF', { 0: cs, 1: ssMeta, 20: src }))
  assert.equal(encoded, '/folder/hello%20world%3Fx=1')

  // enumerateLines with early stop after 2 lines
  g.put(src, ...g.pair('first\nsecond\nthird\n'))
  const ctx = g.alloc(32)
  g.put(ctx, 0n, 0n, 0n, 2n)
  callRegs('_$sSy10FoundationE14enumerateLines8invokingyySS_Sbztc_tF', { 0: g.image.base + 0x200, 1: ctx, 2: ssMeta, 20: src })
  assert.equal(g.word(ctx), 2n)
  assert.equal(g.swiftString(g.word(ctx + 8), g.word(ctx + 16)), 'second')

  // enumerateSubstrings byWords (option = 3)
  const text = 'hello, world! 42'
  g.put(src, ...g.pair(text))
  const rangePtr = g.alloc(16)
  g.put(rangePtr, 15n, (BigInt(Buffer.byteLength(text)) << 16n) | 7n)
  g.put(ctx, 0n, 0n, 0n, 99n)
  callRegs('_$sSy10FoundationE19enumerateSubstrings2in7options_yqd___So26NSStringEnumerationOptionsVySSSg_SnySS5IndexVGAJSbztctSXRd__AI5BoundRtd__lF', {
    0: rangePtr, 1: 3, 2: g.image.base + 0x2c0, 3: ctx, 4: ssMeta, 20: src,
  })
  assert.equal(g.word(ctx), 3n)
  assert.equal(g.swiftString(g.word(ctx + 8), g.word(ctx + 16)), '42')
})

test('UUID, Calendar, DateComponents, Date, CocoaError, NSRange, NSUndoManager, UserDefaults and UIDevice', t => {
  const { guest: g, prop, callRegs, send, callD0, readSwiftStringArray } = fixture(t, { locale: 'en-US', timeZone: 'UTC' })

  // UUID(uuidString:) valid & invalid
  const uuidOut = g.alloc(24)
  const sample = '550E8400-E29B-41D4-A716-446655440000'
  callRegs('_$s10Foundation4UUIDV10uuidStringACSgSSh_tcfC', { 0: g.pair(sample)[0], 1: g.pair(sample)[1], 8: uuidOut })
  assert.equal(g.byte(uuidOut + 16), 0)
  assert.equal(g.swiftString(...callRegs('_$s10Foundation4UUIDV10uuidStringSSvg', { 20: uuidOut })), sample)
  callRegs('_$s10Foundation4UUIDV10uuidStringACSgSSh_tcfC', { 0: g.pair('not-a-uuid')[0], 1: g.pair('not-a-uuid')[1], 8: uuidOut })
  assert.equal(g.byte(uuidOut + 16), 1)

  // Calendar symbols, firstWeekday, isDate(_:equalTo:toGranularity:), date(bySettingHour:...)
  const calSlot = g.alloc(8)
  callRegs('_$s10Foundation8CalendarV19autoupdatingCurrentACvgZ', { 8: calSlot })
  assert.equal(callRegs('_$s10Foundation8CalendarV12firstWeekdaySivg', { 20: calSlot })[0], 1n)
  const months = readSwiftStringArray(Number(callRegs('_$s10Foundation8CalendarV12monthSymbolsSaySSGvg', { 20: calSlot })[0]))
  assert.equal(months.length, 12)
  assert.equal(months[0], 'January')
  const days = readSwiftStringArray(Number(callRegs('_$s10Foundation8CalendarV19shortWeekdaySymbolsSaySSGvg', { 20: calSlot })[0]))
  assert.deepEqual(days, ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'])

  const d1 = g.alloc(8), d2 = g.alloc(8), comp = g.alloc(8), dOut = g.alloc(16)
  // 2001-01-01 09:00:00Z vs 2001-01-01 15:30:00Z
  const dv = new DataView(new ArrayBuffer(8))
  dv.setFloat64(0, 9 * 3600, true); g.put(d1, dv.getBigUint64(0, true))
  dv.setFloat64(0, 15 * 3600 + 1800, true); g.put(d2, dv.getBigUint64(0, true))
  g.put8(comp, 3) // day
  assert.equal(callRegs('_$s10Foundation8CalendarV6isDate_7equalTo13toGranularitySbAA0D0V_AhC9ComponentOtF', { 0: d1, 1: d2, 2: comp, 20: calSlot })[0], 1n)
  g.put8(comp, 4) // hour
  assert.equal(callRegs('_$s10Foundation8CalendarV6isDate_7equalTo13toGranularitySbAA0D0V_AhC9ComponentOtF', { 0: d1, 1: d2, 2: comp, 20: calSlot })[0], 0n)

  callRegs('_$s10Foundation8CalendarV4date13bySettingHour6minute6second2of14matchingPolicy012repeatedTimeK09directionAA4DateVSgSi_S2iAmC08MatchingK0OAC08RepeatedmK0OAC15SearchDirectionOtF', {
    0: 14, 1: 30, 2: 0, 3: d1, 8: dOut, 20: calSlot,
  })
  assert.equal(g.byte(dOut + 8), 0)
  dv.setBigUint64(0, g.word(dOut), true)
  assert.equal(dv.getFloat64(0, true), 14 * 3600 + 30 * 60)

  // Date.timeIntervalSinceNow
  const futureSlot = g.alloc(8)
  const futureRef = Date.now() / 1000 - 978307200 + 60
  dv.setFloat64(0, futureRef, true); g.put(futureSlot, dv.getBigUint64(0, true))
  const delta = callD0('_$s10Foundation4DateV20timeIntervalSinceNowSdvg', { 20: futureSlot })
  assert.ok(delta > 55 && delta < 65)

  // NSIntersectionRange & NSUnionRange & NSNotFound
  assert.deepEqual(callRegs('_NSIntersectionRange', { 0: 5n, 1: 10n, 2: 10n, 3: 10n }).slice(0, 2), [10n, 5n])
  assert.deepEqual(callRegs('_NSIntersectionRange', { 0: 0n, 1: 3n, 2: 10n, 3: 5n }).slice(0, 2), [0n, 0n])
  assert.deepEqual(callRegs('_NSUnionRange', { 0: 5n, 1: 5n, 2: 12n, 3: 3n }).slice(0, 2), [5n, 10n])
  assert.equal(callRegs('_$s10Foundation10NSNotFoundSivg', {})[0], 0x7fffffffffffffffn)

  // CocoaError codes & _BridgedStoredNSError
  const codeOut = g.alloc(8), errOut = g.alloc(8)
  callRegs('_$s10Foundation10CocoaErrorV4CodeV16coderReadCorruptAEvgZ', { 8: codeOut })
  assert.equal(g.word(codeOut), 4864n)
  callRegs('_$s10Foundation21_BridgedStoredNSErrorPAAE_8userInfox4CodeQz_SDySSypGtcfC', { 0: codeOut, 1: 0, 8: errOut })
  assert.deepEqual(prop(g.ptr(errOut)), { domain: 'NSCocoaErrorDomain', code: 4864 })

  // DispatchQueue.concurrentPerform
  const sumBuf = g.alloc(16)
  g.put(sumBuf, 0n, 0n)
  callRegs('_$sSo17OS_dispatch_queueC8DispatchE17concurrentPerform10iterations7executeySi_ySiXEtFZ', {
    0: 5, 1: g.image.base + 0x240, 2: sumBuf,
  })
  assert.equal(g.word(sumBuf), 5n)
  assert.equal(g.word(sumBuf + 8), 10n) // 0+1+2+3+4

  // NSUndoManager registerUndo + undo
  const um = send(send(g.symbol('_OBJC_CLASS_$_NSUndoManager'), 'alloc'), 'init')
  assert.equal(send(um, 'canUndo'), 0)
  g.put(sumBuf, 0n, 0n)
  callRegs('_$sSo13NSUndoManagerC10FoundationE12registerUndo10withTarget7handleryx_yxctRlzClF', {
    0: 7, 1: g.image.base + 0x240, 2: sumBuf, 20: um,
  })
  assert.equal(send(um, 'canUndo'), 1)
  send(um, 'undo')
  assert.equal(g.word(sumBuf), 1n)
  assert.equal(g.word(sumBuf + 8), 7n)
  assert.equal(send(um, 'canUndo'), 0)

  // NSUserDefaults.registerDefaults: preserves existing prefs and populates defaults
  const ud = send(g.symbol('_OBJC_CLASS_$_NSUserDefaults'), 'standardUserDefaults')
  send(ud, 'setObject:forKey:', g.object('NSString', 'custom'), g.object('NSString', 'theme'))
  send(ud, 'registerDefaults:', g.object('NSDictionary', { theme: 'default', fontSize: 16 }))
  assert.equal(prop(send(ud, 'stringForKey:', g.object('NSString', 'theme'))), 'custom')
  assert.equal(send(ud, 'integerForKey:', g.object('NSString', 'fontSize')), 16)

  // UIDevice & NSProcessInfo & NSFileCoordinator
  const dev = send(g.symbol('_OBJC_CLASS_$_UIDevice'), 'currentDevice')
  assert.equal(prop(send(dev, 'name')), 'iPhone')
  assert.equal(prop(send(dev, 'systemName')), 'iOS')
  const proc = send(g.symbol('_OBJC_CLASS_$_NSProcessInfo'), 'processInfo')
  assert.equal(send(proc, 'processorCount'), 4)
  const coord = send(send(g.symbol('_OBJC_CLASS_$_NSFileCoordinator'), 'alloc'), 'initWithFilePresenter:', 0)
  const blkBuf = g.alloc(16); g.put(blkBuf, 0n, 0n)
  const blk = g.alloc(40), desc = g.alloc(16)
  g.put(desc, 0, 40)
  g.put(blk, g.symbol('__NSConcreteGlobalBlock'), 0, g.image.base + 0x280, desc, blkBuf)
  const targetUrl = g.object('NSURL', 'file:///guest/Documents/a.txt')
  send(coord, 'coordinateReadingItemAtURL:options:error:byAccessor:', targetUrl, 0, 0, blk)
  assert.equal(g.word(blkBuf), 1n)
  assert.equal(g.ptr(blkBuf + 8), targetUrl)

  // NS document constants bound by bootstrap.oil
  for (const sym of ['_NSDocumentTypeDocumentOption', '_NSCharacterEncodingDocumentOption', '_NSHTMLTextDocumentType', '_NSRTFTextDocumentType']) {
    const addr = g.symbol(sym)
    g.foundation.run('bind_symbol', sym, addr)
    assert.equal(prop(g.ptr(addr)), sym.slice(1))
  }
})

test('Dabble and Axolotl IPAs clear all Foundation boot imports cleanly', async t => {
  for (const [ipaPath, expectedDir, nonFoundationStop] of [
    ['.work/github-ipas/Dabble-iOS-unsigned.ipa', 'file:///guest/Library/Application%20Support/Dabble/', /SwiftUI|sqlite3/],
    ['.work/github-ipas/Axolotl-iOS.ipa', 'file:///guest/Library/Application%20Support/Axolotl/', /sqlite3|SwiftUI/],
  ]) {
    if (!existsSync(ipaPath)) continue
    const bytes = new Uint8Array(await readFile(ipaPath))
    const { app, binary, resources } = await unpackIPA(bytes)
    const guest = new Views(uc, binary, { oil, app, resources, size: { width: 393, height: 852 } })
    t.after(() => guest.close())
    let err = null
    try {
      guest.launch()
    } catch (e) {
      err = e
    }
    assert.ok(guest.files.has(expectedDir), `Expected ${ipaPath} to create ${expectedDir}`)
    if (err) {
      assert.doesNotMatch(err.message, /10Foundation|NSFileManager|NSUserDefaults|UIDevice|NSProcessInfo|NSURL|utf8CString/,
        `${ipaPath} should not fail on Foundation/ObjC boot imports: ${err.message}`)
      assert.match(err.message, nonFoundationStop)
    }
  }
})
