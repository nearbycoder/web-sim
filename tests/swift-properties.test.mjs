import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { Views } from '../runtime/ios/views.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))

function fixture(t) {
  const image = arm64Fixture(words => {
    words(0x200, 0xd65f03c0) // ret, an empty view builder
    // Swift computed key-path accessor: ldr x9,[x0] ; str x9,[x8] ; ret.
    words(0x220, 0xf9400009, 0xf9000109, 0xd65f03c0)
    // Increment a task's captured counter. Equatable compares the first
    // byte only, so padding or unrelated fields must not restart a task.
    words(0x260, 0xf9400289, 0x91000529, 0xf9000289, 0xd65f03c0)
    words(0x280, 0x39400009, 0x3940002a, 0x6b0a013f, 0x1a9f17e0, 0xd65f03c0)
    // Count calls and record the bytes pointed to by the old/new arguments.
    words(0x2a0, 0xf9400289, 0x91000529, 0xf9000289, 0x39400009, 0x3940002a, 0x39002289, 0x3900268a, 0xd65f03c0)
    // Getter returning true indirectly for an EnvironmentValues -> Bool path.
    words(0x2d0, 0x52800029, 0x39000109, 0xd65f03c0)
    words(0x408, 0x451 - 0x408, 0x461 - 0x40c, 0, 0x8000000c, 0x02000002, 0, 0x2d0 - 0x420)
    words(0x450, 1 | ((0x480 - 0x451) << 8), 0)
    words(0x460, 0x6253)
    words(0x380, 0x260 - 0x380, 64)
    words(0x300 + 20, 0x8000000c, 0x02000002, 0, 0x220 - 0x320)
    words(0x340 + 20, 0x80000018, 1, 0, 0, 0x02000002, 0, 0x220 - 0x36c)
  })
  const guest = new Views(uc, image, { oil })
  t.after(() => guest.close())
  return guest
}

test('native tuple, struct and class TypeLayout vectors agree with static field layouts', t => {
  const g = fixture(t)
  const out = g.alloc(24), vector = g.alloc(4096 * 8), dest = g.alloc(4096 * 8)
  const shape = g.frameworkType('GeneratedStruct'), object = g.frameworkType('GeneratedClass')
  const initializers = ['_swift_initStructMetadata', '_swift_initClassMetadata2']
  const fields = Array.from({ length: 4096 }, (_, i) => {
    const p = g.alloc(24), size = (i * 53) % 127, mask = (1 << (i % 5)) - 1
    const flags = mask | (i % 2 ? 0x010000 : 0x100000) | 0x200000
    g.put(p, size, 0, flags)
    return { p, size, mask, flags }
  })
  g.put(vector, ...fields.map(({p}) => p))
  const offsets = (n, words) => Array.from({ length: n }, (_, i) => words ? g.ptr(dest + 8 * i) : g.u32(dest + 4 * i))
  for (const n of [0, 1, 2, 3, 15, 16, 17, 64, 511, 512, 513, 4096]) {
    const members = fields.slice(0, n)
    const { size, offsets: expected, alignment } = oil.layout(members, false)
    const stride = Math.max(1, Math.ceil(size / alignment) * alignment)
    const inherited = members.reduce((f, m) => f | (m.flags & 0x110000), 0)
    const flags = (alignment - 1) | (size > 24 ? 0x20000 : 0)
    const triple = p => [g.ptr(p), g.ptr(p + 8), g.ptr(p + 16)]
    const tuple = '_swift_getTupleTypeLayout'
    g.call(g.symbol(tuple), [out, dest, n, vector])
    assert.deepEqual(offsets(n, true), expected)
    assert.deepEqual(triple(out), [size, stride, flags | inherited])
    if (n === 2 || n === 3) {
      g.put(out, 0, 0, 0)
      g.call(g.symbol(tuple + n), [out, ...members.map(({p}) => p)])
      assert.deepEqual(triple(out), [size, stride, flags | inherited])
    }
    g.call(g.symbol(initializers[0]), [shape, 0, n, vector, dest])
    assert.deepEqual(offsets(n, false), expected)
    assert.deepEqual(triple(g.ptr(shape - 8) + 64), [size, stride, flags])
    assert.deepEqual(g.typeAt(shape).layout, expected)
    g.call(g.symbol(initializers[1]), [object, 0, n, vector, dest])
    const instance = oil.layout(members, true)
    assert.deepEqual(offsets(n, true), instance.offsets)
    assert.deepEqual(g.typeAt(object).layout, instance.offsets)
    assert.equal(g.u32(object + 48), instance.size)
    assert.equal(g.u32(object + 52), instance.alignment - 1)
  }
})

test('native tuple output can alias the vector and malformed layouts do not publish offsets', t => {
  const g = fixture(t)
  const out = g.alloc(24), vector = g.alloc(128), field = g.alloc(24)
  const tuple = g.symbol('_swift_getTupleTypeLayout')
  g.put(field, 3, 0, 3)
  g.put(vector, ...Array(16).fill(field))
  g.call(tuple, [out, vector, 16, vector])
  assert.deepEqual(Array.from({ length: 16 }, (_, i) => g.ptr(vector + 8 * i)), Array.from({ length: 16 }, (_, i) => i * 4))
  g.put(out, 33, 44, 55)
  g.put(vector, ...Array(16).fill(field))
  assert.throws(() => g.call(tuple, [out, vector, 4097, vector]), /tuple arity/)
  assert.throws(() => g.call(tuple, [g.heapEnd - 8, vector, 16, vector]), /tuple output/)
  g.put(g.heapEnd - 8, 77)
  assert.throws(() => g.call(tuple, [out, g.heapEnd - 8, 16, vector]), /tuple output/)
  assert.equal(g.ptr(g.heapEnd - 8), 77)
  g.put(field, 0x400001, 0, 3)
  assert.throws(() => g.call(tuple, [out, vector, 16, vector]), /field layout/)
  g.put(field, 3, 0, 6)
  assert.throws(() => g.call(tuple, [out, vector, 16, vector]), /field layout/)
  assert.equal(g.ptr(vector), field)
  assert.deepEqual([g.ptr(out), g.ptr(out + 8), g.ptr(out + 16)], [33, 44, 55])
})

test('a localized accessibility label returns the original Text and labels only that value', t => {
  const guest = fixture(t)
  guest.page = {type: 'Body', elements: []}
  const target = guest.element('text', {text: 'Title'})
  const next = guest.element('text', {text: 'Subtitle'})
  const modifier = guest.symbol('_$s7SwiftUI4TextV18accessibilityLabelyAcA18LocalizedStringKeyVF')
  const result = guest.call(modifier, [...guest.pair('Title label'), 0, guest.emptyArray, target, 7, 8, 9])
  assert.deepEqual(result.slice(0, 4), [BigInt(target), 7n, 8n, 9n])
  assert.equal(guest.property(target).accessibility, 'Title label')
  assert.equal(guest.property(next).accessibility, undefined)
})

test('computed key paths call direct and externally substituted getters only inside guest text', t => {
  const guest = fixture(t)
  const source = guest.alloc(8), output = guest.alloc(8)
  const text = { addr: guest.image.entry, size: 64 }
  guest.image.sections.set('__text', text)
  for (const offset of [0x300, 0x340]) {
    const [path] = guest.call(guest.symbol('_swift_getKeyPath'), { 0: guest.image.base + offset })
    const read = () => guest.call(guest.symbol('_swift_getAtKeyPath'), { 0: source, 1: path, 8: output })
    guest.put(source, offset)
    read()
    assert.equal(guest.ptr(output), offset)
    text.size = 32
    assert.throws(read, /Invalid Swift key path getter/)
    text.size = 64
  }
})

test('a Bool environment key evaluates its guest default and resolves the nearest enclosing override', t => {
  const guest = fixture(t)
  const base = guest.image.base
  guest.names.set(base + 0x480, '_$s7SwiftUI17EnvironmentValuesVMn')
  guest.image.sections.set('__text', { addr: guest.image.entry, size: 256 })
  guest.image.sections.set('__swift5_typeref', { addr: base + 0x450, size: 32 })
  const path = Number(guest.call(guest.symbol('_swift_getKeyPath'), { 0: base + 0x400 })[0])
  const field = guest.alloc(16), source = guest.alloc(48), meta = guest.frameworkType('Container', 0, 48)
  guest.typesByAddress.get(meta).environmentSlot = { offset: 32 }
  guest.put(field, path)
  const view = { value: field, parent: 1 }
  guest.views = [{}, { parent: 0 }, view]
  assert.equal(guest.environmentBool(view, 0), true)
  guest.put(field, 1)
  guest.put(source + 32, path, 0)
  guest.captureEnvironment(meta, source, guest.views[0])
  assert.equal(guest.environmentBool(view, 0), false)
  guest.put8(source + 40, 1)
  guest.captureEnvironment(meta, source, guest.views[1])
  assert.equal(guest.environmentBool(view, 0), true)
  assert.equal(guest.booleanKey(guest.alloc(32)), undefined)
})

test('onChange snapshots borrowed inputs and delivers initial, changed and remounted values once', t => {
  const guest = fixture(t)
  const base = guest.image.base
  const prefix = '_$s7SwiftUI4ViewPAAE8onChange2of7initial_Qrqd___Sby'
  const pair = guest.symbol(prefix + 'qd___qd__tctSQRd__lF')
  const noArgs = guest.symbol(prefix + 'yctSQRd__lF')
  const input = guest.alloc(8), output = guest.alloc(16), log = guest.alloc(16), count = guest.alloc(8)
  const view = guest.building = {}
  const run = value => {
    guest.put8(input, value)
    const regs = { 0: input, 4: guest.frameworkType('Text'), 5: guest.frameworkType('Sb'), 8: output, 20: output }
    guest.call(pair, { ...regs, 1: 1, 2: base + 0x2a0, 3: log })
    guest.call(noArgs, { ...regs, 1: 0, 2: base + 0x260, 3: count })
    guest.put8(input, 127)
    guest.deliverChanges(view)
    return [guest.ptr(log), guest.byte(log + 8), guest.byte(log + 9), guest.ptr(count)]
  }
  assert.deepEqual(run(1), [1, 1, 1, 0])
  assert.deepEqual(run(1), [1, 1, 1, 0])
  assert.deepEqual(run(0), [2, 1, 0, 1])
  guest.deliverChanges(view)
  assert.deepEqual(run(0), [3, 0, 0, 1])
})

test('an Optional of a tagged resilient enum preserves nil beside a following Bool', t => {
  const guest = fixture(t)
  const meta = guest.frameworkType('TaggedValue', 0, 25)
  guest.typesByAddress.get(meta).enumTag = 1
  const optional = Number(guest.call(guest.symbol('_$sSqMa'), { 1: meta })[0])
  const size = guest.sizeOf(optional)
  assert.equal(size, 26)
  const value = guest.alloc(size + 1), table = guest.ptr(meta - 8)
  guest.call(guest.ptr(table + 56), { 0: value, 1: 1, 2: 1, 3: meta })
  guest.put8(value + size, 0)
  assert.equal(guest.call(guest.ptr(table + 48), { 0: value, 1: 1, 2: meta })[0], 1n)
})

test('AppStorage shares persisted Bool, String and Data values with projected bindings', t => {
  const guest = fixture(t)
  const invoke = (name, registers) => guest.call(guest.symbol('_$s7SwiftUI10AppStorageV' + name), registers)
  const out = guest.alloc(32), source = guest.alloc(16)
  for (const [suffix, fallback, updated, encode, decode] of [
    ['SbGSb_SSSo14NSUserDefaultsCSgtcSbRszlufC', true, false, v => [+v], p => !!guest.byte(p)],
    ['SSGSS_SSSo14NSUserDefaultsCSgtcSSRszlufC', 'default', 'long UTF-8 string ☕', v => guest.pair(v), p => guest.strAt(p)],
    ['10Foundation4DataVGAH_SSSo14NSUserDefaultsCSgtcAHRszlufC', Uint8Array.of(1, 2), new Uint8Array(19).fill(3),
      v => guest.dataPair(v), p => guest.data(guest.word(p), guest.word(p + 8))],
  ]) {
    const key = typeof fallback
    const create = () => invoke('12wrappedValue_5storeACy' + suffix, [...encode(fallback), ...guest.pair(key)])[0]
    const ref = create()
    invoke('12wrappedValuexvg', { 0: ref, 8: out })
    assert.deepEqual(decode(out), fallback)
    assert.equal(guest.prefs.has(key), false)
    guest.put(source, ...encode(updated))
    invoke('12wrappedValuexvs', { 0: source, 1: ref })
    assert.deepEqual(guest.prefs.get(key), updated)
    invoke('14projectedValueAA7BindingVyxGvg', { 0: create(), 8: out })
    assert.deepEqual(decode(out + 16), updated)
    guest.put(source, ...encode(fallback))
    guest.dirty = false
    guest.setBinding(guest.ptr(out + 8), source, typeof fallback === 'boolean' ? 1 : 16)
    assert.deepEqual(guest.prefs.get(key), fallback)
    assert.equal(guest.dirty, true)
  }
})

test('DismissAction pops presented bindings and nested paths before dismissing the enclosing sheet', t => {
  const guest = fixture(t)
  const dismiss = () => guest.call(guest.symbol('_$s7SwiftUI13DismissActionV14callAsFunctionyyF'))
  const state = value => {
    const id = guest.alloc(8), slot = guest.alloc(8)
    guest.put(slot, value)
    guest.states.set(id, { value: slot, view: 1 })
    return { id, slot }
  }
  const sheet = state(1), presented = state(1)
  const path = guest.alloc(40)
  guest.put(path, 0, 3, 1, 3, 42)
  const local = state(path)
  const parent = { count: 2 }
  guest.navigation = parent
  guest.activeView = 1
  guest.views.length = 2
  guest.modifiers.push({ name: 'sheet', level: 0, owner: 1, shown: true, binding: sheet.id,
    content: guest.image.entry, context: 0, target: 0 })
  guest.renderSheets(0, [])
  assert.equal(guest.navigation, undefined)
  guest.activeSheet.dismissDisabled = true
  assert.equal(guest.canGoBack, false)
  guest.navigation = { count: 1, binding: local.id, array: path, stride: 8, meta: 0 }
  const present = '_$s7SwiftUI4ViewPAAE21navigationDestination11isPresented11destinationQrAA7BindingVySbG_qd__yXEtAaBRd__lF'
  guest.call(guest.symbol(present), { 1: presented.id, 2: 1, 3: guest.image.entry, 8: guest.alloc(8) })
  assert.equal(guest.canGoBack, true)
  dismiss()
  assert.equal(guest.byte(presented.slot), 0)
  assert.equal(guest.ptr(local.slot), path)
  assert.equal(guest.byte(sheet.slot), 1)
  guest.modifiers.pop() // The destination leaves the hierarchy.
  dismiss()
  assert.equal(guest.ptr(guest.ptr(local.slot) + 16), 0)
  assert.equal(guest.byte(sheet.slot), 1)
  guest.navigation = undefined
  // Disabling an interactive swipe must still allow the app to close itself.
  guest.back()
  assert.equal(guest.byte(sheet.slot), 1)
  dismiss()
  assert.equal(guest.byte(sheet.slot), 0)
  guest.beginSheets(1)
  assert.equal(guest.navigation, parent)
})

test('view tasks restart on re-entry and ID changes, preserving guest Equatable semantics across redraws', t => {
  const guest = fixture(t)
  const simple = guest.symbol('_$s7SwiftUI14_TaskModifier2V4name18executorPreference8priority6actionACSS_Sch_pSgScPyyYaYAcntcfC')
  const keyed = guest.symbol('_$s7SwiftUI19_TaskValueModifier2V2id4name18executorPreference8priority6actionACyxGx_SSSch_pSgScPyyYaYAcntcfC')
  const desc = guest.image.base + 0x380
  const out = guest.alloc(48), source = guest.alloc(16), witness = guest.alloc(16)
  const fixed = guest.alloc(8), byName = guest.alloc(8), custom = guest.alloc(8)
  const string = guest.frameworkType('SS'), record = guest.frameworkType('Record', 0, 16)
  guest.put(witness, desc)
  guest.tables.set(desc, { requirements: new Map([['_$sSQ2eeoiySbx_xtFZTq', guest.image.base + 0x280]]) })
  const counts = () => [fixed, byName, custom].map(p => guest.ptr(p))
  const draw = (name, id, padding) => {
    guest.modifiers.length = 0
    guest.activeView = 0
    guest.building = { meta: 1 }
    guest.call(simple, { 0: 0, 1: 0, 5: desc, 6: fixed, 8: out })
    guest.put(guest.x('SP'), string, 0)
    guest.put(source, ...guest.pair(name))
    guest.call(keyed, { 0: source, 1: 0, 2: 0, 6: desc, 7: byName, 8: out })
    guest.put(guest.x('SP'), record, witness)
    guest.put(source, id, padding)
    guest.call(keyed, { 0: source, 1: 0, 2: 0, 6: desc, 7: custom, 8: out })
    guest.building = undefined
    guest.advance()
  }
  draw('long name with ☕', 1, 0)
  assert.deepEqual(counts(), [1, 1, 1])
  draw('long name with ☕', 1, 42)
  assert.deepEqual(counts(), [1, 1, 1])
  draw('another name', 1, 17)
  assert.deepEqual(counts(), [1, 2, 1])
  draw('another name', 2, 17)
  assert.deepEqual(counts(), [1, 2, 2])
  const task = guest.tasks.find(t => t.context === fixed)
  task.status = 'waiting'
  const frame = guest.alloc(16)
  guest.put(frame, 0, guest.image.entry)
  guest.waiters.push({ task, frame, reason: 'sleep' })
  guest.refresh()
  guest.advance()
  assert.ok(task.cancelled)
  assert.equal(guest.waiters.length, 0)
  assert.equal(guest.tasks.length, 0)
  draw('another name', 2, 17)
  assert.deepEqual(counts(), [2, 3, 3])
})
