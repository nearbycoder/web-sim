import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { short, swift, swiftCall } from '../runtime/ios/swift-wasm.mjs'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { viewCall, views } from '../runtime/ios/views-wasm.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await loadUnicorn(MUnicorn)
const oil = await loadOil(await readFile('public/ios.wasm'))

function fixture(t, assemble) {
  const guest = new Views(uc, arm64Fixture(words => {
    words(0x200, 0xd65f03c0, 0xd65f03c0)
    assemble?.(words)
  }), { oil })
  t.after(() => guest.close())
  return guest
}

test('a concrete Swift witness instantiator fills a private table and leaves the image pattern intact', t => {
  const g = fixture(t, words => {
    // str x1, [x0,#8]; stur x1, [x0,#-8]; ret
    words(0x220, 0xf9000401, 0xf81f8001, 0xd65f03c0)
    // One retroactive context, a three-word pattern and two private words.
    words(0x300, 0x380 - 0x300, 0, 0x400 - 0x308, 0x20040, 0, 0x50003, 0x220 - 0x318, 0)
    words(0x400, 0x300, 1, 0, 0, 0x5a5a, 0)
  })
  const desc = g.image.base + 0x300, pattern = g.image.base + 0x400
  const meta = g.frameworkType('Concrete', 0, 8)
  const lookup = () => Number(g.call(g.symbol('_swift_getWitnessTable'), [desc, meta])[0])
  const table = lookup()
  assert.notEqual(table, pattern)
  assert.deepEqual([-16, -8, 0, 8, 16].map(offset => g.ptr(table + offset)), [0, meta, desc, meta, 0x5a5a])
  assert.equal(g.ptr(pattern + 8), 0)
  g.put(table + 8, 42)
  assert.equal(lookup(), table)
  assert.equal(g.ptr(table + 8), 42)
})

test('invalid Swift instantiators cannot publish a partial table and a direct pattern needs no call', t => {
  const g = fixture(t, words => {
    words(0x300, 0x80, 0, 0x400 - 0x308, 0x20000, 0x10002, 0x221 - 0x314, 0)
    words(0x340, 0x40, 0, 0x400 - 0x348, 0x20000, 0x10002, 0, 0)
  })
  const desc = g.image.base + 0x300, meta = g.frameworkType('Plain', 0, 8)
  assert.throws(() => g.witness(desc, meta), /Invalid Swift witness instantiator/)
  assert.equal(g.tables.has(desc), false)
  assert.equal(g.witness(desc + 0x40, meta), g.image.base + 0x400)
})

test('struct and tuple layouts propagate the largest field extra-inhabitant count independently of alignment', t => {
  const g = fixture(t), meta = g.frameworkType('Record', 0, 8)
  const plain = g.alloc(24), flag = g.alloc(24), fields = g.alloc(16), offsets = g.alloc(16)
  const dest = g.alloc(24), header = g.ptr(meta - 8) + 64
  g.put(plain, 16, 16, 7)
  g.put(flag, 1, 1, 254n << 32n)
  g.put(fields, plain, flag)
  g.call(g.symbol('_swift_initStructMetadata'), [meta, 0, 2, fields, offsets])
  assert.deepEqual([g.u32(offsets), g.u32(offsets + 4)], [0, 16])
  assert.deepEqual([g.sizeOf(meta), g.ptr(header + 8), g.u32(header + 20)], [17, 24, 254])
  for (const extra of [0, 123, 0xfedcba98]) {
    g.put32(plain + 20, extra)
    g.call(g.symbol('_swift_getTupleTypeLayout2'), [dest, flag, plain])
    assert.equal(g.u32(dest + 16), 7)
    assert.equal(g.u32(dest + 20), Math.max(254, extra))
  }
})

test('UUID? has a separate nil byte for generic accessors, symbolic references and State', t => {
  const g = fixture(t), uuid = g.frameworkType('UUID'), vwt = g.ptr(uuid - 8)
  const optional = Number(g.call(g.symbol('_$sSqMa'), { 1: uuid })[0])
  assert.equal(g.sizeOf(optional), 17)
  const source = g.alloc(16), uuidRef = g.alloc(8), stateRef = g.alloc(8)
  g.names.set(uuidRef, '_$s10Foundation4UUIDVMn')
  g.names.set(stateRef, '_$s7SwiftUI5StateVMn')
  // [State]y[UUID]SgG, with the optional also resolved on its own.
  g.put8(source, 1)
  g.put32(source + 1, stateRef - (source + 1))
  g.put8(source + 5, 121)
  g.put8(source + 6, 1)
  g.put32(source + 7, uuidRef - (source + 7))
  g.write(source + 11, new TextEncoder().encode('SgG'))
  assert.equal(g.sizeOf(g.lookup(source + 6, 7)), 17)
  const state = g.lookup(source, 14)
  assert.equal(g.sizeOf(state), 32)
  assert.equal(g.u32(state + 20), 24)
  const value = g.alloc(24)
  g.put(value, 0, 0, 0x5500)
  const tag = () => g.call(g.ptr(vwt + 48), { 0: value, 1: 1, 2: uuid })[0]
  assert.equal(tag(), 0n)
  g.call(g.ptr(vwt + 56), { 0: value, 1: 1, 2: 1, 3: uuid })
  assert.equal(tag(), 1n)
  assert.equal(g.word(value + 16), 0x5501n)
})

test('separated inline appearance modifiers capture only the matching short substitution', t => {
  const g = fixture(t), source = g.alloc(512), output = g.alloc(512), entry = g.image.entry
  const copy = g.symbol('witness.copy')
  const view = g.building = {}
  g.page = { elements: [] }
  const input = '[Focus]y[TextField]y[Text]G_Qo_[_AppearanceActionModifier]G'
  const wrapped = '[ModifiedContent]y[Change]yAAy' + input + '_Qo_'
  function metadata(key) {
    const meta = g.frameworkType(key, 0, 512), entry = g.typeAt(meta)
    const ref = entry.typeref = { key, parts: [] }
    viewCall({ guest: g, entry, ref }, views.view_layout, meta, key, 'ModifiedContent', 512)
    return meta
  }
  const appear = metadata('[ModifiedContent]y' + input)
  const disappear = metadata(wrapped + 'AFG')
  const unrelated = metadata(wrapped + 'AEG')
  g.put(source, entry, 12, 0, 0)
  g.call(copy, [output, source, appear])
  assert.deepEqual([...view.appearanceActions], [entry])
  g.put(source, 0, 0, entry + 4, 19)
  g.call(copy, [output, source, unrelated])
  assert.equal(view.disappear, undefined)
  g.call(copy, [output, source, disappear])
  assert.deepEqual(view.disappear, { action: entry + 4, context: 19 })
})

test('appearance capture skips a saved return PC between Mach-O function starts', t => {
  const g = fixture(t, words => {
    words(16, 4, 128)
    words(144, 0x26, 16, 0x410, 4) // LC_FUNCTION_STARTS
    words(0x410, 0x00080480) // ULEB128 deltas 0x200, 8, terminator
    words(0x208, 0xd65f03c0)
  })
  const entry = g.image.entry, source = g.alloc(32), meta = g.alloc(48)
  const view = {}
  const capture = () => viewCall({ guest: g, view }, views.capture_appearances, meta, source, false)
  g.put(source, entry + 4, 0, entry + 4, 0)
  capture()
  assert.deepEqual(view, {})
  g.put(source, entry, 0, entry + 8, 19)
  capture()
  assert.deepEqual([...view.appearanceActions], [entry])
  assert.deepEqual(view.disappear, { action: entry + 8, context: 19 })
})

test('a delayed builder retains a borrowed argument only through a valid guest frame chain', t => {
  const g = fixture(t), source = 0x300100000, fp = source + 64
  const caller = fp + 64, owner = caller + 96, value = caller + 16
  const heap = g.alloc(16), pc = g.image.entry
  g.put(source, value, heap, source + 24, 99, source - 16, source + 32768)
  g.put(fp, caller, pc)
  g.put(caller, owner, pc + 4)
  g.put(owner, 0, 0)
  g.put(value, 41, value + 16, 42)
  const retain = () => swiftCall(g, swift.saved_context, source, fp)
  const saved = retain(), copy = saved + (value - source)
  g.put(value, 0, 0, 0)
  assert.equal(g.ptr(saved), copy)
  assert.deepEqual([g.ptr(copy), g.ptr(copy + 8), g.ptr(copy + 16)], [41, copy + 16, 42])
  assert.equal(g.ptr(saved + 8), heap)
  assert.equal(g.ptr(saved + 16), saved + 24)
  assert.equal(g.ptr(saved + 32), source - 16)
  assert.equal(g.ptr(saved + 40), source + 32768)
  assert.equal(g.ptr(source), value)
  for (const [next, lr] of [[fp, pc], [owner + 1, pc], [owner, heap], [source + 32784, pc]]) {
    g.put(caller, next, lr)
    assert.equal(g.ptr(retain()), value)
  }
  g.put(caller, owner, pc + 4)
  for (const record of [caller, caller + 8]) {
    g.put(source, record)
    assert.equal(g.ptr(retain()), record)
  }
})

test('integer descriptions honor nominal widths and ignore adjacent stack bytes', t => {
  const g = fixture(t), slot = g.alloc(16)
  const describe = g.symbol('_$ss23CustomStringConvertibleP11descriptionSSvgTj')
  for (const [type, expected] of [
    ['Int8', '-2'], ['UInt8', '254'], ['Int16', '-2'], ['UInt16', '65534'],
    ['Int32', '-2'], ['UInt32', '4294967294'], ['Int64', '-2'], ['UInt64', '18446744073709551614'],
  ]) {
    const name = '_$ss' + type.length + type + 'VN'
    assert.equal(short(name), type)
    g.put(slot, 0xfffffffffffffffen)
    const [lo, hi] = g.call(describe, { 0: g.frameworkType(type), 20: slot })
    assert.equal(g.swiftString(lo, hi), expected, type)
  }
  g.put(slot, 0x1a200000003n)
  const [lo, hi] = g.call(describe, { 0: g.frameworkType('Int32'), 20: slot })
  assert.equal(g.swiftString(lo, hi), '3')
})

test('keyed Swift.Int64 encoding distinguishes a missing optional from zero and keeps signed values', t => {
  const g = fixture(t), slot = g.alloc(8), key = g.alloc(8)
  const output = Object.create(null)
  const record = { keys: ['value', 'maybe', 'omitted'], stringKey: false, output }
  g.put(slot, g.object('KeyedEncodingContainer', record))
  const encode = g.symbol('_$ss22KeyedEncodingContainerV6encode_6forKeyys5Int64V_xtKF')
  const optional = g.symbol('_$ss22KeyedEncodingContainerV15encodeIfPresent_6forKeyys5Int64VSg_xtKF')
  g.call(encode, { 0: BigInt.asUintN(64, -123n), 1: key, 20: slot, 21: 0 })
  g.put8(key, 1)
  g.call(optional, { 0: 0, 1: 0, 2: key, 20: slot, 21: 0 })
  g.put8(key, 2)
  g.call(optional, { 0: 45, 1: 1, 2: key, 20: slot, 21: 0 })
  assert.deepEqual({ ...output }, { value: -123, maybe: 0 })
})

test('Foundation.UUID JSON uses canonical bytes and rejects a malformed value without a partial write', t => {
  const g = fixture(t), meta = g.frameworkType('UUID'), p = g.alloc(24)
  const canonical = '00010203-0405-0607-8899-AABBCCDDEEFF'
  g.put(p, 0x0706050403020100n, 0xffeeddccbbaa9988n, 42)
  assert.equal(g.encodable(p, meta, 0), canonical)
  g.put(p, 0, 0)
  g.decode(canonical.toLowerCase(), meta, 0, p)
  assert.equal(g.word(p), 0x0706050403020100n)
  assert.equal(g.word(p + 8), 0xffeeddccbbaa9988n)
  assert.equal(g.word(p + 16), 42n)
  for (const invalid of [null, 123, 'short', canonical.replace('-', '_'), canonical.slice(0, -1) + 'Z']) {
    g.reg(21, 0n)
    g.decode(invalid, meta, 0, p)
    assert.notEqual(g.reg(21), 0n)
    assert.equal(g.encodable(p, meta, 0), canonical)
  }
  const array = g.frameworkType('Array<Say[UUID]G>', 0, 8)
  g.typeAt(array).typeref = { key: 'Say[UUID]G', parts: [{ name: 'UUID' }] }
  const output = g.alloc(8)
  g.reg(21, 0n)
  g.put(output, 42)
  g.decode(['bad', canonical], array, 0, output)
  assert.notEqual(g.reg(21), 0n)
  assert.equal(g.ptr(output), 42)
  g.reg(21, 0n)
  g.decode([canonical, canonical], array, 0, output)
  assert.equal(g.reg(21), 0n)
  const first = g.ptr(output) + 32
  assert.equal(g.encodable(first + 16, meta, 0), canonical)
})

test('a tuple can repeat the leading nominal as a labelled Optional without aliasing its first field', t => {
  const g = fixture(t), nominal = g.alloc(8), spelling = g.alloc(64)
  g.names.set(nominal, '_$s10Foundation4UUIDVMn')
  g.put8(spelling, 1)
  g.put32(spelling + 1, nominal - (spelling + 1))
  const tuple = suffix => {
    g.write(spelling + 5, new TextEncoder().encode(suffix))
    return g.lookup(spelling, 5 + suffix.length)
  }
  const pair = tuple('_AASg4tailt')
  assert.equal(g.ptr(pair), 0x301)
  assert.equal(g.string(g.ptr(pair + 16)), ' tail ')
  assert.equal(g.ptr(pair + 24), g.frameworkType('UUID'))
  assert.equal(g.ptr(pair + 32), 0)
  assert.equal(g.ptr(pair + 40), tuple('Sg'))
  assert.equal(g.ptr(pair + 48), 16)
  assert.equal(g.sizeOf(pair), 33)
  const triple = tuple('4head_AASg4tailAAt')
  assert.equal(g.string(g.ptr(triple + 16)), 'head tail  ')
  assert.equal(g.ptr(triple + 40), tuple('Sg'))
  assert.equal(g.ptr(triple + 56), g.frameworkType('UUID'))
  assert.equal(g.ptr(triple + 64), 40)
  assert.equal(g.sizeOf(triple), 56)
  assert.equal(swift.tuple_fields('[T]_AASg6tailt', 1), 0)
  assert.equal(swift.tuple_fields('[T]_AASg4tailt', 2), 0)
})

test('a zipped nominal and its array keep distinct tuple offsets and an in-payload optional tag', t => {
  const g = fixture(t), nominal = g.alloc(8), spelling = g.alloc(24)
  g.names.set(nominal, '_$s10Foundation4UUIDVMn')
  g.put8(spelling, 1)
  g.put32(spelling + 1, nominal - (spelling + 1))
  g.write(spelling + 5, new TextEncoder().encode('_SayAAGtSg'))
  const optional = g.lookup(spelling, 15), pair = g.lookup(spelling, 13)
  assert.equal(g.ptr(pair), 0x301)
  assert.equal(g.sizeOf(pair), 24)
  assert.equal(g.sizeOf(optional), 24)
  assert.equal(g.ptr(pair + 24), g.frameworkType('UUID'))
  assert.equal(g.ptr(pair + 48), 16)
  assert.equal(g.typeAt(g.ptr(pair + 40)).typeref.key, 'Say[UUID]G')
  const payload = g.alloc(32), vwt = g.ptr(pair - 8)
  const tag = () => g.call(g.ptr(vwt + 48), { 0: payload, 1: 1, 2: pair })[0]
  g.put(payload, 0, 0, g.emptyArray, 42)
  assert.equal(tag(), 0n)
  g.call(g.ptr(vwt + 56), { 0: payload, 1: 1, 2: 1, 3: pair })
  assert.equal(tag(), 1n)
  assert.equal(g.ptr(payload + 16), 0)
  assert.equal(g.ptr(payload + 24), 42)
})

test('Swift dictionary storage marks padding occupied for native collision probes', t => {
  const g = fixture(t)
  const allocate = g.symbol('_$ss18_DictionaryStorageC8allocate8capacityAByxq_GSi_tFZ')
  const meta = g.frameworkType('Dictionary', 0, 8)
  for (const count of [1, 2, 4, 9, 20, 40, 64]) {
    const direct = Number(g.call(allocate, { 0: count, 20: meta })[0])
    const decoded = swiftCall(g, swift.make_dictionary, meta, count, 16, 8)
    for (const table of [direct, decoded]) {
      const slots = 1 << g.byte(table + 32)
      const expected = BigInt.asUintN(64, -1n << BigInt(slots))
      assert.equal(g.word(table + 64), expected, 'bucket count ' + slots)
      if (slots >= 64) continue
      assert.equal(swiftCall(g, swift.claim_bucket, table, slots - 1, BigInt(slots - 1)), slots - 1)
      assert.equal(g.word(table + 64) >> BigInt(slots - 1), expected >> BigInt(slots - 1) | 1n)
      assert.equal(swiftCall(g, swift.claim_bucket, table, slots - 1, BigInt(slots - 1)), 0)
    }
  }
})

test('a compressed run of standard substitutions preserves following symbolic references and layout', t => {
  const g = fixture(t), id = g.alloc(8), date = g.alloc(8), spelling = g.alloc(16)
  g.names.set(id, '_$s10Foundation4UUIDVMn')
  g.names.set(date, '_$s10Foundation4DateVMn')
  g.put8(spelling, 1)
  g.put32(spelling + 1, id - (spelling + 1))
  g.write(spelling + 5, new TextEncoder().encode('_S2S'))
  g.put8(spelling + 9, 1)
  g.put32(spelling + 10, date - (spelling + 10))
  g.put8(spelling + 14, 116)
  const tuple = g.lookup(spelling, 15)
  assert.equal(g.ptr(tuple), 0x301)
  assert.equal(g.ptr(tuple + 8), 4)
  assert.deepEqual([32,48,64,80].map(at => g.ptr(tuple + at)), [0,16,32,48])
  assert.equal(g.ptr(tuple + 24), g.frameworkType('UUID'))
  assert.equal(g.ptr(tuple + 40), g.ptr(tuple + 56))
  assert.equal(g.sizeOf(g.ptr(tuple + 40)), 16)
  assert.equal(g.ptr(tuple + 72), g.frameworkType('Date'))
  assert.equal(g.sizeOf(tuple), 56)
  assert.equal(swift.tuple_fields('[T]_S63St', 1), 64)
  for (const suffix of ['S64S', 'S1S', 'S02S', 'S2X']) {
    assert.equal(swift.tuple_fields('[T]_' + suffix + 't', 1), 0)
  }
})
