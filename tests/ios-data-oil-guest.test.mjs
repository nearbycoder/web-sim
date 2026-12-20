import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { createNotificationPublisher, createSubject, publishValue, sinkPublisher } from '../runtime/ios/combine.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { createModelContainer, createSwiftDataModel, snapshotSwiftData } from '../runtime/ios/swiftdata.mjs'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

// Use production Foundation dispatch throughout. The ARM64 closures exercise
// the indirect result, Swift context, optional tag and completion registers.
const uc = await loadUnicorn(MUnicorn)
const oil = await loadOil(await readFile('public/ios.wasm'))
const base = 0x100000000
const image = arm64Fixture(words => {
  words(0x200, 0xd65f03c0)
  // compactMap even Ints. The low bit of the input is the optional tag.
  words(0x220, 0xf9400009, 0xf9000109, 0x39002109, 0xd65f03c0)
  // scan. Add the Ints at x0 and x1 and store at x8.
  words(0x240, 0xf9400009, 0xf940002a, 0x8b0a0129, 0xf9000109, 0xd65f03c0)
  // sink. Store the indirect Int at x20.
  words(0x260, 0xf9400009, 0xf9000289, 0xd65f03c0)
  // completion. Store the payload and discriminator at x20.
  words(0x280, 0xf9000280, 0xf9000681, 0xd65f03c0)
  // Store the argument address itself to inspect a mixed tuple after delivery.
  words(0x2a0, 0xf9000280, 0xd65f03c0)
})

function fixture(t) {
  const g = new Views(uc, image, { oil })
  t.after(() => g.close())
  const call = (name, regs) => g.call(g.symbol(name), regs)
  const value = ref => g.objects.get(ref).value
  const string = s => g.object('NSString', s)
  function message(obj, selector, ...args) {
    const bytes = new TextEncoder().encode(selector + '\0')
    const ptr = g.alloc(bytes.length)
    g.write(ptr, bytes)
    const regs = { 0: typeof obj === 'string' ? g.symbol('_OBJC_CLASS_$_' + obj) : obj, 1: ptr }
    args.forEach((v, i) => { regs[2 + i] = v })
    return call('_objc_msgSend', regs)[0]
  }
  const send = (...args) => Number(message(...args))
  return { g, call, send, message, value, string }
}

test('Combine delivers Swift optionals, a running total and a failure to ARM64 closures', t => {
  const { g, call, send, value } = fixture(t)
  const subject = Number(call('_$s7Combine18PassthroughSubjectCACyxq_GycfC', {})[0])
  const indirect = g.alloc(8), input = g.alloc(8), last = g.alloc(8), done = g.alloc(16)
  call('_$s7Combine9PublisherPAAE10compactMapyAA10PublishersO07CompactD0Vy_xqd__Gqd__Sg6OutputQzclF',
    { 0: base + 0x220, 8: indirect, 20: subject })
  const mapped = g.ptr(indirect)
  g.put(input, 100)
  call('_$s7Combine9PublisherPAAE4scanyAA10PublishersO4ScanVy_xqd__Gqd___qd__qd___6OutputQztclF',
    { 0: input, 1: base + 0x240, 8: indirect, 20: mapped })
  const token = Number(call(
    '_$s7Combine9PublisherPAAE4sink17receiveCompletion0D5ValueAA14AnyCancellableCyAA11SubscribersO0E0Oy_7FailureQzGc_y6OutputQzcFtF',
    { 0: base + 0x280, 1: done, 2: base + 0x260, 3: last, 20: g.ptr(indirect) },
  )[0])
  const publish = n => {
    g.put(input, n)
    call('_$s7Combine18PassthroughSubjectC4sendyyxF', { 0: input, 20: subject })
    return Number(g.word(last))
  }
  assert.deepEqual([2, 3, 4, 7].map(publish), [102, 102, 106, 106])
  const error = g.object('NSError', { code: 9 })
  call('_$s7Combine18PassthroughSubjectC4send10completionyAA11SubscribersO10CompletionOy_q_G_tF',
    { 0: error, 1: 1, 20: subject })
  assert.equal(g.ptr(done), error)
  assert.equal(g.word(done + 8), 1n)
  assert.equal(publish(8), 106)
  assert.deepEqual(value(subject).subscribers, [])
  send(token, 'cancel')
  assert.equal(send(token, 'isCancelled'), 1)
})

test('SwiftData resolves indirect descriptors and transports signed optional limits through x0 and x1', t => {
  const { g, call, value } = fixture(t)
  const ctx = value(createModelContainer(g, 'Window')).mainContextRef
  for (const n of [5, 6, 7, 8]) {
    call('_$s9SwiftData12ModelContextC6insertyyxAA15PersistentModelRzlF',
      { 0: createSwiftDataModel(g, 'Model', { n }), 20: ctx })
  }
  const ptr = g.alloc(8)
  call('_$s9SwiftData15FetchDescriptorV9predicate6sortByACyxG10Foundation9PredicateVyxGSg_SayAF14SortDescriptorVyxGGtcfC',
    { 0: 0, 1: 0, 2: 0, 8: ptr })
  const limit = '_$s9SwiftData15FetchDescriptorV10fetchLimitSiSg'
  const offset = '_$s9SwiftData15FetchDescriptorV11fetchOffsetSiSg'
  const set = (name, n, tag = 0) => call(name + 'vs', { 0: n, 1: tag, 20: ptr })
  const get = name => call(name + 'vg', { 20: ptr }).slice(0, 2)
  assert.deepEqual(get(limit), [0n, 1n])
  set(offset, BigInt.asUintN(64, -2n))
  assert.equal(value(g.ptr(ptr)).fetchOffset, -2)
  set(offset, 1)
  set(limit, 2)
  assert.deepEqual(get(limit), [2n, 0n])
  const fetch = () => value(Number(call(
    '_$s9SwiftData12ModelContextC5fetchySayxGAA15FetchDescriptorVyxGKAA15PersistentModelRzlF',
    { 0: ptr, 20: ctx, 21: 1 },
  )[0])).map(ref => value(ref).get('n'))
  assert.deepEqual(fetch(), [6, 7])
  set(limit, 2, 1)
  assert.deepEqual(get(limit), [0n, 1n])
  assert.deepEqual(fetch(), [6, 7, 8])
})

test('Swift sinks receive a contiguous nested tuple with unaligned scalars and sliced data', t => {
  const { g } = fixture(t)
  const source = createSubject(g), out = g.alloc(8)
  sinkPublisher(g, source, { kind: 'swift', fn: base + 0x2a0, ctx: out })
  const bytes = Uint8Array.of(0, 7, 2, 9, 0).subarray(1, 4)
  publishValue(g, source, [true, [-42, 0x123456789abcdef0n, -3.125], 'Swift', { __combineSwiftValue: true, bytes }])
  bytes.fill(0)
  const raw = g.read(g.ptr(out), 44)
  const view = new DataView(raw.buffer, raw.byteOffset, raw.length)
  assert.equal(view.getUint8(0), 1)
  assert.equal(view.getBigInt64(1, true), -42n)
  assert.equal(view.getBigUint64(9, true), 0x123456789abcdef0n)
  assert.equal(view.getFloat64(17, true), -3.125)
  assert.deepEqual([view.getBigUint64(25, true), view.getBigUint64(33, true)], g.pair('Swift'))
  assert.deepEqual([...raw.subarray(41)], [7, 2, 9])
})

test('Core Data saves from a Combine notification and preserves object IDs and KVC state across contexts', t => {
  const { g, send, string, value } = fixture(t)
  const store = send('NSPersistentContainer', 'persistentContainerWithName:', string('Special / café'))
  const ctx = send(store, 'viewContext'), other = send(store, 'newBackgroundContext')
  const row = send('NSEntityDescription', 'insertNewObjectForEntityForName:inManagedObjectContext:', string('A/B'), ctx)
  const key = string('title')
  send(row, 'setPrimitiveValue:forKey:', string('Original'), key)
  const temporary = send(row, 'objectID')
  assert.equal(send(temporary, 'isTemporaryID'), 1)
  const err = g.alloc(8)
  const center = send('NSNotificationCenter', 'defaultCenter')
  const publisher = createNotificationPublisher(g, 'Save', row, center)
  const token = sinkPublisher(g, publisher, () => assert.equal(send(ctx, 'save:', err), 1))
  const post = source => send(center, 'postNotificationName:object:', string('Save'), source)
  post(other)
  assert.equal(send(ctx, 'hasChanges'), 1)
  post(row)
  assert.equal(send(ctx, 'hasChanges'), 0)
  assert.equal(g.word(err), 0n)
  const oid = send(row, 'objectID')
  assert.notEqual(temporary, oid)
  assert.equal(send(oid, 'isTemporaryID'), 0)
  assert.equal(value(send(oid, 'URIRepresentation')), 'x-coredata://Special%20%2F%20caf%C3%A9/A%2FB/p1')
  const copy = send(other, 'existingObjectWithID:error:', oid, err)
  assert.notEqual(copy, row)
  assert.equal(send(other, 'objectWithID:', oid), copy)
  send(token, 'cancel')
  assert.equal(g._combineNotifications.size, 0)
  assert.equal(value(center).observers.length, 0)
  send(row, 'setValue:forKey:', string('Draft'), key)
  post(row)
  assert.equal(value(send(row, 'changedValues')).title, 'Draft')
  assert.equal(value(send(row, 'committedValuesForKeys:', g.object('NSArray', [key]))).title, 'Original')
  assert.equal(value(send(copy, 'valueForKey:', key)), 'Original')
  send(ctx, 'rollback')
  assert.equal(value(send(row, 'primitiveValueForKey:', key)), 'Original')
  send(ctx, 'deleteObject:', row)
  send(ctx, 'save:', err)
  assert.equal(send(other, 'existingObjectWithID:error:', oid, err), 0)
  assert.deepEqual(value(g.ptr(err)), { domain: 'NSCocoaErrorDomain', code: 133000 })
  assert.deepEqual(snapshotSwiftData(g).containers['Special / café'].entities['A/B'], [])
})

test('Foundation combines format and constant predicates and returns signed comparison results', t => {
  const { g, send, message, string, value } = fixture(t)
  const pred = send('NSPredicate', 'predicateWithFormat:', string('%K ==[cd] %@'), string('title'), string('CAFE'))
  const no = send('NSPredicate', 'predicateWithValue:', 0)
  const compound = send('NSCompoundPredicate', 'orPredicateWithSubpredicates:', g.object('NSArray', [no, pred]))
  const negated = send('NSCompoundPredicate', 'notPredicateWithSubpredicate:', compound)
  const a = createSwiftDataModel(g, 'Row', { title: 'Café', weight: 1 })
  const b = createSwiftDataModel(g, 'Row', { title: 'Soup', weight: 2 })
  assert.equal(send(compound, 'evaluateWithObject:', a), 1)
  assert.equal(send(negated, 'evaluateWithObject:', a), 0)
  assert.equal(send(negated, 'evaluateWithObject:', b), 1)
  assert.equal(value(send(compound, 'predicateFormat')), '(FALSEPREDICATE) OR (%K ==[cd] %@)')
  const desc = send('NSSortDescriptor', 'sortDescriptorWithKey:ascending:', string('weight'), 1)
  assert.equal(BigInt.asIntN(64, message(desc, 'compareObject:toObject:', a, b)), -1n)
  assert.equal(send(desc, 'compareObject:toObject:', b, a), 1)
  assert.equal(send(desc, 'compareObject:toObject:', b, b), 0)
})
