import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { Views } from '../runtime/ios/views.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'
import {
  combineImport,
  combineMessage,
  isCombineClass,
  combineHostNames,
  createSubject,
  publishValue,
  finishPublisher,
  createPublished,
  createJust,
  createEmpty,
  createFail,
  createNotificationPublisher,
  postCombineNotification,
  createTimerPublisher,
  createCancellable,
  storeCancellable,
  cancelAllCancellables,
  sinkPublisher,
  assignPublisher,
  mapPublisher,
  compactMapPublisher,
  filterPublisher,
  removeDuplicatesPublisher,
  dropFirstPublisher,
  prefixPublisher,
  firstPublisher,
  scanPublisher,
  combineLatestPublishers,
  mergePublishers,
  zipPublishers,
  debouncePublisher,
  receiveOnPublisher,
  eraseToAnyPublisher,
  flushCombineWaiters,
} from '../runtime/ios/combine.mjs'
import {
  swiftDataImport,
  swiftDataMessage,
  isSwiftDataClass,
  swiftDataHostNames,
  evaluatePredicate,
  sortRecords,
  snapshotSwiftData,
  restoreSwiftData,
  createModelConfiguration,
  createModelContainer,
  createModelContext,
  createFetchDescriptor,
  createSwiftDataModel,
} from '../runtime/ios/swiftdata.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))

// Build an ARM64 test image with small helper functions/closures for real guest execution:
// 0x200: ret (no-op / trivial block)
// 0x220: sink Int recorder closure: reads int64 at [x0], appends to buffer at [x20 + 8], increments count at [x20]
//   ldr x9, [x0]            ; 0xf9400009
//   ldr x10, [x20]          ; 0xf940028a (count)
//   ldr x11, [x20, #8]      ; 0xf940068b (array ptr)
//   str x9, [x11, x10, lsl #3] ; 0xf82a7969
//   add x10, x10, #1        ; 0x9100054a
//   str x10, [x20]          ; 0xf900028a
//   ret                     ; 0xd65f03c0
// 0x260: map Int * 2 closure: reads int64 at [x0], doubles it, writes to [x8]
//   ldr x9, [x0]            ; 0xf9400009
//   lsl x9, x9, #1          ; 0xd37ff929
//   str x9, [x8]            ; 0xf9000109
//   ret                     ; 0xd65f03c0
// 0x280: filter Int > 5 closure: reads int64 at [x0], sets x0 = (val > 5 ? 1 : 0)
//   ldr x9, [x0]            ; 0xf9400009
//   cmp x9, #5              ; 0xf100153f
//   cset x0, gt             ; 0x9a9fd7e0
//   ret                     ; 0xd65f03c0
// 0x2a0: ObjC block callback: stores x1 (arg1) into [x0 + 32], increments [x0 + 40]
//   str x1, [x0, #32]       ; 0xf9001001
//   ldr x9, [x0, #40]       ; 0xf9401409
//   add x9, x9, #1          ; 0x91000529
//   str x9, [x0, #40]       ; 0xf9001409
//   ret                     ; 0xd65f03c0
const image = arm64Fixture(words => {
  words(0x200, 0xd65f03c0)
  words(
    0x220,
    0xf9400009,
    0xf940028a,
    0xf940068b,
    0xf82a7969,
    0x9100054a,
    0xf900028a,
    0xd65f03c0,
  )
  words(
    0x260,
    0xf9400009,
    0xd37ff929,
    0xf9000109,
    0xd65f03c0,
  )
  words(
    0x280,
    0xf9400009,
    0xf100153f,
    0x9a9fd7e0,
    0xd65f03c0,
  )
  words(
    0x2a0,
    0xf9001001,
    0xf9401409,
    0x91000529,
    0xf9001409,
    0xd65f03c0,
  )
})

const CODE_BASE = 0x100000000
const FN_NOOP = CODE_BASE + 0x200
const FN_SINK_INT = CODE_BASE + 0x220
const FN_MAP_DOUBLE = CODE_BASE + 0x260
const FN_FILTER_GT5 = CODE_BASE + 0x280
const FN_BLOCK_RECORD = CODE_BASE + 0x2a0

// Subclass Views only in tests to wire combineImport/combineMessage and swiftDataImport/swiftDataMessage
// the exact way the runtime coordinator will wire them.
class TestGuest extends Views {
  dispatch(name) {
    if (combineImport(this, name)) return
    if (swiftDataImport(this, name)) return
    return super.dispatch(name)
  }
  message(superclass = false, obj = superclass ? this.ptr(this.x(0)) : this.x(0), selector = this.string(this.x(1))) {
    if (obj) {
      const clsName = this.objName(obj)
      if (isCombineClass(clsName) && combineMessage(this, obj, selector)) return
      if (isSwiftDataClass(clsName) && swiftDataMessage(this, obj, selector)) return
    }
    return super.message(superclass, obj, selector)
  }
}

function makeGuest(t) {
  const g = new TestGuest(uc, image, { oil })
  t.after(() => g.close())
  return g
}

function objcSend(g, target, selName, ...args) {
  const selPtr = g.alloc(selName.length + 1)
  g.write(selPtr, new TextEncoder().encode(selName + '\0'))
  const regs = { 0: target, 1: selPtr }
  for (let i = 0; i < args.length; i++) regs[2 + i] = args[i]
  return Number(g.call(g.symbol('_objc_msgSend'), regs)[0])
}

function makeGuestBlock(g, imp) {
  const block = g.alloc(48)
  g.put(block, g.symbol('__NSConcreteGlobalBlock'), 0, imp, 0, 0, 0)
  return block
}

function drainWorkQueue(g) {
  let ran = 0
  while (g.workQueue.length) {
    const item = g.workQueue.shift()
    if (typeof item === 'function') { item(); ran++ }
  }
  return ran
}

// ============================================================================
// COMBINE TESTS
// ============================================================================

test('Combine: PassthroughSubject & CurrentValueSubject reactive semantics and completion', t => {
  const g = makeGuest(t)
  assert.equal(isCombineClass('PassthroughSubject'), true)
  assert.equal(isCombineClass('CurrentValueSubject'), true)
  assert.equal(isCombineClass('AnyCancellable'), true)
  assert.equal(isCombineClass('UIView'), false)
  assert.ok(combineHostNames.has('_$s7Combine18PassthroughSubjectCACyxq_GycfC'))

  // PassthroughSubject
  const pt = createSubject(g, 'passthrough')
  const aVals = [], bVals = [], aComps = [], bComps = []
  const c1 = sinkPublisher(g, pt, v => aVals.push(v), c => aComps.push(c))
  publishValue(g, pt, 1)
  const c2 = sinkPublisher(g, pt, v => bVals.push(v), c => bComps.push(c))
  publishValue(g, pt, 2)
  g.objects.get(c1).value.cancel()
  publishValue(g, pt, 3)
  finishPublisher(g, pt)
  publishValue(g, pt, 4) // dropped after completion

  assert.deepEqual(aVals, [1, 2])
  assert.deepEqual(aComps, [])
  assert.deepEqual(bVals, [2, 3])
  assert.deepEqual(bComps, [{ type: 'finished' }])

  // Late subscriber after completion receives completion immediately
  const lateVals = [], lateComps = []
  sinkPublisher(g, pt, v => lateVals.push(v), c => lateComps.push(c))
  assert.deepEqual(lateVals, [])
  assert.deepEqual(lateComps, [{ type: 'finished' }])
  assert.ok(c2)

  // CurrentValueSubject
  const cv = createSubject(g, 'currentValue', 10)
  const cvVals = [], cvComps = []
  sinkPublisher(g, cv, v => cvVals.push(v), c => cvComps.push(c))
  assert.deepEqual(cvVals, [10])
  publishValue(g, cv, 20)
  // ObjC value getter/setter
  assert.equal(g.objects.get(objcSend(g, cv, 'value')).value, 20)
  objcSend(g, cv, 'setValue:', g.object('NSNumber', 30))
  assert.deepEqual(cvVals, [10, 20, 30])
  finishPublisher(g, cv, 'boom')
  assert.deepEqual(cvComps, [{ type: 'failure', error: 'boom' }])

  // Late subscriber after failure receives only failure (no value replay)
  const lateCvVals = [], lateCvComps = []
  sinkPublisher(g, cv, v => lateCvVals.push(v), c => lateCvComps.push(c))
  assert.deepEqual(lateCvVals, [])
  assert.deepEqual(lateCvComps, [{ type: 'failure', error: 'boom' }])
})

test('Combine: Just, Empty, Fail, Published.Publisher', t => {
  const g = makeGuest(t)

  // Just
  const justVals = [], justComps = []
  sinkPublisher(g, createJust(g, 'hello'), v => justVals.push(v), c => justComps.push(c))
  assert.deepEqual(justVals, ['hello'])
  assert.deepEqual(justComps, [{ type: 'finished' }])

  // Empty (completeImmediately: true vs false)
  const emptyTrueComps = []
  sinkPublisher(g, createEmpty(g, true), () => assert.fail('Empty must not emit'), c => emptyTrueComps.push(c))
  assert.deepEqual(emptyTrueComps, [{ type: 'finished' }])

  const emptyFalseComps = []
  sinkPublisher(g, createEmpty(g, false), () => assert.fail('Empty must not emit'), c => emptyFalseComps.push(c))
  assert.deepEqual(emptyFalseComps, [])

  // Fail
  const failComps = []
  sinkPublisher(g, createFail(g, { code: 404 }), () => assert.fail('Fail must not emit'), c => failComps.push(c))
  assert.deepEqual(failComps, [{ type: 'failure', error: { code: 404 } }])

  // Published.Publisher
  let willChangeCount = 0
  const pubWrapper = createPublished(g, 'init', () => willChangeCount++)
  const proj = objcSend(g, pubWrapper, 'projectedValue')
  const pubVals = []
  sinkPublisher(g, proj, v => pubVals.push(v))
  objcSend(g, pubWrapper, 'setWrappedValue:', g.object('NSString', 'next'))
  assert.equal(g.objects.get(objcSend(g, pubWrapper, 'wrappedValue')).value, 'next')
  assert.deepEqual(pubVals, ['init', 'next'])
  assert.equal(willChangeCount, 1)
})

test('Combine: operators map, compactMap, filter, removeDuplicates, dropFirst, prefix, first, scan, eraseToAnyPublisher', t => {
  const g = makeGuest(t)

  // Chained pipeline: map -> compactMap -> filter -> removeDuplicates -> dropFirst -> scan -> eraseToAnyPublisher
  const src = createSubject(g, 'passthrough')
  const pipeline = eraseToAnyPublisher(
    g,
    scanPublisher(
      g,
      dropFirstPublisher(
        g,
        removeDuplicatesPublisher(
          g,
          filterPublisher(
            g,
            compactMapPublisher(
              g,
              mapPublisher(g, src, s => s.trim()),
              s => (s === '' ? null : Number(s)),
            ),
            n => Number.isFinite(n) && n >= 0,
          ),
        ),
        1,
      ),
      0,
      (acc, n) => acc + n,
    ),
  )

  const out = [], comps = []
  sinkPublisher(g, pipeline, v => out.push(v), c => comps.push(c))
  for (const raw of ['  ', ' -5 ', ' 10 ', '10', ' 20 ', '20', ' 5 ', 'abc', ' 0 ', '0', ' 7 ']) {
    publishValue(g, src, raw)
  }
  finishPublisher(g, src)
  // After map+compactMap+filter: [10, 10, 20, 20, 5, 0, 0, 7]
  // After removeDuplicates: [10, 20, 5, 0, 7]
  // After dropFirst(1): [20, 5, 0, 7]
  // After scan(0, +): [20, 25, 25, 32]
  assert.deepEqual(out, [20, 25, 25, 32])
  assert.deepEqual(comps, [{ type: 'finished' }])

  // removeDuplicates with custom comparator
  const sDup = createSubject(g, 'passthrough')
  const dupOut = []
  sinkPublisher(
    g,
    removeDuplicatesPublisher(g, sDup, (a, b) => a.id === b.id),
    v => dupOut.push(v.label),
  )
  publishValue(g, sDup, { id: 1, label: 'a' })
  publishValue(g, sDup, { id: 1, label: 'b' })
  publishValue(g, sDup, { id: 2, label: 'c' })
  assert.deepEqual(dupOut, ['a', 'c'])

  // prefix & first & first(where:)
  const sPref = createSubject(g, 'passthrough')
  const prefOut = [], prefComp = []
  sinkPublisher(g, prefixPublisher(g, sPref, 2), v => prefOut.push(v), c => prefComp.push(c))
  const firstOut = [], firstComp = []
  sinkPublisher(g, firstPublisher(g, sPref), v => firstOut.push(v), c => firstComp.push(c))
  const firstWhereOut = [], firstWhereComp = []
  sinkPublisher(g, firstPublisher(g, sPref, x => x > 15), v => firstWhereOut.push(v), c => firstWhereComp.push(c))

  for (const n of [5, 10, 20, 30]) publishValue(g, sPref, n)
  assert.deepEqual(prefOut, [5, 10])
  assert.deepEqual(prefComp, [{ type: 'finished' }])
  assert.deepEqual(firstOut, [5])
  assert.deepEqual(firstComp, [{ type: 'finished' }])
  assert.deepEqual(firstWhereOut, [20])
  assert.deepEqual(firstWhereComp, [{ type: 'finished' }])

  // prefix(0) finishes immediately
  const zeroComp = []
  sinkPublisher(g, prefixPublisher(g, sPref, 0), () => assert.fail('must not emit'), c => zeroComp.push(c))
  assert.deepEqual(zeroComp, [{ type: 'finished' }])
})

test('Combine: combineLatest, merge, zip', t => {
  const g = makeGuest(t)

  // combineLatest
  const a = createSubject(g, 'passthrough')
  const b = createSubject(g, 'passthrough')
  const clOut = [], clComp = []
  sinkPublisher(g, combineLatestPublishers(g, a, b), v => clOut.push(v), c => clComp.push(c))
  publishValue(g, a, 'A1')
  assert.deepEqual(clOut, [])
  publishValue(g, b, 1)
  publishValue(g, a, 'A2')
  publishValue(g, b, 2)
  finishPublisher(g, a)
  assert.deepEqual(clComp, []) // b still alive
  publishValue(g, b, 3)
  finishPublisher(g, b)
  assert.deepEqual(clOut, [['A1', 1], ['A2', 1], ['A2', 2], ['A2', 3]])
  assert.deepEqual(clComp, [{ type: 'finished' }])

  // merge
  const m1 = createSubject(g, 'passthrough')
  const m2 = createSubject(g, 'passthrough')
  const mOut = [], mComp = []
  sinkPublisher(g, mergePublishers(g, m1, m2), v => mOut.push(v), c => mComp.push(c))
  publishValue(g, m1, 'x')
  publishValue(g, m2, 'y')
  finishPublisher(g, m1)
  assert.deepEqual(mComp, [])
  publishValue(g, m2, 'z')
  finishPublisher(g, m2)
  assert.deepEqual(mOut, ['x', 'y', 'z'])
  assert.deepEqual(mComp, [{ type: 'finished' }])

  // zip
  const z1 = createSubject(g, 'passthrough')
  const z2 = createSubject(g, 'passthrough')
  const zOut = [], zComp = []
  sinkPublisher(g, zipPublishers(g, z1, z2), v => zOut.push(v), c => zComp.push(c))
  publishValue(g, z1, 1)
  publishValue(g, z1, 2)
  publishValue(g, z1, 3)
  assert.deepEqual(zOut, [])
  publishValue(g, z2, 'a')
  publishValue(g, z2, 'b')
  finishPublisher(g, z2)
  assert.deepEqual(zOut, [[1, 'a'], [2, 'b']])
  assert.deepEqual(zComp, [{ type: 'finished' }])
})

test('Combine: debounce, receive(on:), assign(to:on:), Timer.TimerPublisher, NotificationCenter.Publisher', t => {
  const g = makeGuest(t)
  let fakeNow = 1000
  g._combineClock = () => fakeNow

  // debounce via guest clock/waiters
  const input = createSubject(g, 'passthrough')
  const debounced = []
  const cDeb = sinkPublisher(g, debouncePublisher(g, input, 0.3), v => debounced.push(v))
  publishValue(g, input, 'h')
  fakeNow += 100
  publishValue(g, input, 'he')
  fakeNow += 100
  publishValue(g, input, 'hello')
  assert.equal(flushCombineWaiters(g, fakeNow + 200), 0)
  assert.deepEqual(debounced, [])
  fakeNow += 300
  assert.equal(flushCombineWaiters(g, fakeNow), 1)
  assert.deepEqual(debounced, ['hello'])
  g.objects.get(cDeb).value.cancel()

  // receive(on:) deferred via workQueue vs immediate sync
  const rSrc = createSubject(g, 'passthrough')
  const deferredOut = [], syncOut = []
  const cDef = sinkPublisher(g, receiveOnPublisher(g, rSrc, 'main'), v => deferredOut.push(v))
  sinkPublisher(g, receiveOnPublisher(g, rSrc, 'immediate'), v => syncOut.push(v))
  publishValue(g, rSrc, 'first')
  publishValue(g, rSrc, 'second')
  assert.deepEqual(syncOut, ['first', 'second'])
  assert.deepEqual(deferredOut, [])
  assert.equal(drainWorkQueue(g), 2)
  assert.deepEqual(deferredOut, ['first', 'second'])

  // Cancellation prevents already-queued workQueue items from delivering
  publishValue(g, rSrc, 'third')
  g.objects.get(cDef).value.cancel()
  drainWorkQueue(g)
  assert.deepEqual(deferredOut, ['first', 'second'])

  // assign(to:on:)
  const model = { profile: { name: '' } }
  const aSrc = createSubject(g, 'passthrough')
  const cAssign = assignPublisher(g, aSrc, 'profile.name', model)
  publishValue(g, aSrc, 'Ada')
  assert.equal(model.profile.name, 'Ada')
  g.objects.get(cAssign).value.cancel()
  publishValue(g, aSrc, 'Grace')
  assert.equal(model.profile.name, 'Ada')

  // Timer.TimerPublisher + autoconnect
  const timerPub = createTimerPublisher(g, 0.5)
  const auto = g.objects.get(timerPub).value.autoconnect()
  const ticks = []
  const cTimer = sinkPublisher(g, auto, v => ticks.push(v))
  assert.equal(g.waiters.some(w => w.kind === 'combine_timer'), true)
  fakeNow += 500
  flushCombineWaiters(g, fakeNow)
  fakeNow += 500
  flushCombineWaiters(g, fakeNow)
  assert.equal(ticks.length, 2)
  g.objects.get(cTimer).value.cancel()
  assert.equal(g.waiters.some(w => w.kind === 'combine_timer'), false)

  // NotificationCenter.Publisher (both real NSNotificationCenter postNotificationName AND postCombineNotification)
  const ncPub = createNotificationPublisher(g, 'UserDidSignIn')
  const notes = []
  const cNote = sinkPublisher(g, ncPub, noteRef => notes.push(g.objects.get(noteRef)?.value?.name))

  // Post through real NSNotificationCenter ObjC message!
  const center = objcSend(g, g.symbol('_OBJC_CLASS_$_NSNotificationCenter'), 'defaultCenter')
  objcSend(g, center, 'postNotificationName:object:', g.object('NSString', 'OtherEvent'), 0)
  objcSend(g, center, 'postNotificationName:object:', g.object('NSString', 'UserDidSignIn'), 0)
  postCombineNotification(g, 'UserDidSignIn')
  assert.deepEqual(notes, ['UserDidSignIn', 'UserDidSignIn'])

  // Cancel unsubscribes
  g.objects.get(cNote).value.cancel()
  objcSend(g, center, 'postNotificationName:object:', g.object('NSString', 'UserDidSignIn'), 0)
  assert.equal(notes.length, 2)
})

test('Combine: AnyCancellable store(in:), idempotent cancel(), and release/dealloc auto-cancellation', t => {
  const g = makeGuest(t)
  let cleanups = 0
  const c1 = createCancellable(g, () => cleanups++)
  const bag = new Set()
  storeCancellable(g, c1, bag)
  assert.equal(bag.size, 1)
  cancelAllCancellables(g, bag)
  assert.equal(cleanups, 1)
  assert.equal(bag.size, 0)
  // Idempotent second cancel
  g.objects.get(c1).value.cancel()
  assert.equal(cleanups, 1)

  // Auto-cancel on ObjC release (retain count hits 0) and dealloc
  let released = 0
  const c2 = createCancellable(g, () => released++)
  objcSend(g, c2, 'retain')
  objcSend(g, c2, 'release')
  assert.equal(released, 0)
  objcSend(g, c2, 'release')
  assert.equal(released, 1)
  assert.equal(objcSend(g, c2, 'isCancelled'), 1)

  let deallocated = 0
  const c3 = createCancellable(g, () => deallocated++)
  objcSend(g, c3, 'dealloc')
  assert.equal(deallocated, 1)
})

test('Combine: Swift mangled ABI symbols execute real ARM64 closures end-to-end', t => {
  const g = makeGuest(t)

  // PassthroughSubject<Int, Never>()
  const subjectRef = Number(g.call(g.symbol('_$s7Combine18PassthroughSubjectCACyxq_GycfC'), {})[0])
  assert.ok(subjectRef)

  // map { $0 * 2 } -> filter { $0 > 5 } -> removeDuplicates() -> eraseToAnyPublisher()
  const mappedBuf = g.alloc(8)
  g.call(g.symbol('_$s7Combine9PublisherPAAE3mapyAA10PublishersO3MapVy_xqd__Gqd__6OutputQzclF'), {
    0: FN_MAP_DOUBLE, 1: 0, 8: mappedBuf, 20: subjectRef,
  })
  const mappedRef = g.ptr(mappedBuf)

  const filteredBuf = g.alloc(8)
  g.call(g.symbol('_$s7Combine9PublisherPAAE6filteryAA10PublishersO6FilterVy_xGSb6OutputQzclF'), {
    0: FN_FILTER_GT5, 1: 0, 8: filteredBuf, 20: mappedRef,
  })
  const filteredRef = g.ptr(filteredBuf)

  const dedupBuf = g.alloc(8)
  g.call(g.symbol('_$s7Combine9PublisherPAAE16removeDuplicatesAA10PublishersO06RemoveD0Vy_xGySQ6OutputRpzlF'), {
    8: dedupBuf, 20: filteredRef,
  })
  const dedupRef = g.ptr(dedupBuf)

  const anyBuf = g.alloc(8)
  g.call(g.symbol('_$s7Combine9PublisherPAAE15eraseToAnyPublisherAA0eF0Vy6OutputQz7FailureQzGyF'), {
    8: anyBuf, 20: dedupRef,
  })
  const anyRef = g.ptr(anyBuf)

  // Sink context: [0] = count, [8] = output array ptr
  const outArr = g.alloc(64)
  const sinkCtx = g.alloc(16)
  g.put(sinkCtx, 0, outArr)

  const cancellable = Number(g.call(
    g.symbol('_$s7Combine9PublisherPAAE4sink12receiveValueAA14AnyCancellableCy6OutputQzc_ts5NeverO7FailureRtzlF'),
    { 0: FN_SINK_INT, 1: sinkCtx, 20: anyRef },
  )[0])
  assert.ok(cancellable)

  // Store in inout Set<AnyCancellable> bag pointer
  const setBagPtr = g.alloc(16)
  g.call(g.symbol('_$s7Combine14AnyCancellableC5store2inyShyACGz_tF'), { 0: setBagPtr, 20: cancellable })

  // Send [2, 3, 3, 5, 4] -> *2 => [4, 6, 6, 10, 8] -> >5 => [6, 6, 10, 8] -> dedup => [6, 10, 8]
  const valBox = g.alloc(8)
  for (const n of [2, 3, 3, 5, 4]) {
    g.put(valBox, n)
    g.call(g.symbol('_$s7Combine18PassthroughSubjectC4sendyyxF'), { 0: valBox, 20: subjectRef })
  }

  // Cancel via Swift symbol and send 99 (must be ignored)
  g.call(g.symbol('_$s7Combine14AnyCancellableC6cancelyyF'), { 20: cancellable })
  g.put(valBox, 99)
  g.call(g.symbol('_$s7Combine18PassthroughSubjectC4sendyyxF'), { 0: valBox, 20: subjectRef })

  const count = Number(g.word(sinkCtx))
  const recorded = []
  for (let i = 0; i < count; i++) recorded.push(Number(g.word(outArr + i * 8)))
  assert.deepEqual(recorded, [6, 10, 8])

  // CurrentValueSubject via Swift ABI (init, value getter, value setter)
  g.put(valBox, 42)
  const cvsRef = Number(g.call(g.symbol('_$s7Combine19CurrentValueSubjectCyACyxq_GxcfC'), { 0: valBox })[0])
  const readBack = g.alloc(8)
  g.call(g.symbol('_$s7Combine19CurrentValueSubjectC5valuexvg'), { 8: readBack, 20: cvsRef })
  assert.equal(Number(g.word(readBack)), 42)
  g.put(valBox, 100)
  g.call(g.symbol('_$s7Combine19CurrentValueSubjectC5valuexvs'), { 0: valBox, 20: cvsRef })
  g.call(g.symbol('_$s7Combine19CurrentValueSubjectC5valuexvg'), { 8: readBack, 20: cvsRef })
  assert.equal(Number(g.word(readBack)), 100)

  // combineLatest + receive(on:) via Swift ABI symbols
  const sA = Number(g.call(g.symbol('_$s7Combine18PassthroughSubjectCACyxq_GycfC'), {})[0])
  const sB = Number(g.call(g.symbol('_$s7Combine18PassthroughSubjectCACyxq_GycfC'), {})[0])
  const clBuf = g.alloc(8)
  g.call(g.symbol('_$s7Combine9PublisherPAAE13combineLatestyAA10PublishersO07CombineD0Vy_xqd__Gqd__AaBRd__7FailureQyd__AHRtzlF'), {
    0: sB, 8: clBuf, 20: sA,
  })
  const recBuf = g.alloc(8)
  g.call(g.symbol('_$s7Combine9PublisherPAAE7receive2on7optionsAA10PublishersO9ReceiveOnVy_xqd__Gqd___16SchedulerOptionsQyd__SgtAA9SchedulerRd__lF'), {
    0: 0, 8: recBuf, 20: g.ptr(clBuf),
  })
  const clReceived = []
  sinkPublisher(g, g.ptr(recBuf), pair => clReceived.push(pair.map(v => Number(new DataView(v.bytes.buffer).getBigInt64(0, true)))))
  g.put(valBox, 7)
  g.call(g.symbol('_$s7Combine18PassthroughSubjectC4sendyyxF'), { 0: valBox, 20: sA })
  g.put(valBox, 11)
  g.call(g.symbol('_$s7Combine18PassthroughSubjectC4sendyyxF'), { 0: valBox, 20: sB })
  assert.deepEqual(clReceived, []) // deferred on workQueue via receive(on:)
  drainWorkQueue(g)
  assert.deepEqual(clReceived, [[7, 11]])
})

// ============================================================================
// NSPREDICATE & NSSORTDESCRIPTOR TESTS
// ============================================================================

test('NSPredicate: full parser & evaluator covering all operators, [cd], logical ops, parens, keyPaths, placeholders', () => {
  const rec = {
    name: 'Café Racer',
    age: 29,
    score: 92.5,
    active: true,
    note: null,
    tags: ['swift', 'ios', 'mobile'],
    author: { name: 'Élodie', address: { city: 'Montréal' } },
  }

  // Equality & Inequality & Relational
  assert.equal(evaluatePredicate(rec, 'age == 29'), true)
  assert.equal(evaluatePredicate(rec, 'age = 29'), true)
  assert.equal(evaluatePredicate(rec, 'age != 30'), true)
  assert.equal(evaluatePredicate(rec, 'age <> 29'), false)
  assert.equal(evaluatePredicate(rec, 'age < 30 AND score >= 92.5'), true)
  assert.equal(evaluatePredicate(rec, 'age <= 29 && score > 90'), true)
  assert.equal(evaluatePredicate(rec, 'note == nil'), true)
  assert.equal(evaluatePredicate(rec, 'note != nil'), false)

  // CONTAINS, BEGINSWITH, ENDSWITH (case & diacritic sensitive vs [cd])
  assert.equal(evaluatePredicate(rec, "name CONTAINS 'Café'"), true)
  assert.equal(evaluatePredicate(rec, "name CONTAINS 'cafe'"), false)
  assert.equal(evaluatePredicate(rec, "name CONTAINS[cd] 'cafe'"), true)
  assert.equal(evaluatePredicate(rec, "name BEGINSWITH 'Café'"), true)
  assert.equal(evaluatePredicate(rec, "name BEGINSWITH[cd] 'cafe'"), true)
  assert.equal(evaluatePredicate(rec, "name ENDSWITH 'Racer'"), true)
  assert.equal(evaluatePredicate(rec, "name ENDSWITH[cd] 'racer'"), true)
  assert.equal(evaluatePredicate(rec, "tags CONTAINS 'ios'"), true)
  assert.equal(evaluatePredicate(rec, "tags CONTAINS[c] 'SWIFT'"), true)

  // IN & BETWEEN
  assert.equal(evaluatePredicate(rec, "age IN {20, 29, 40}"), true)
  assert.equal(evaluatePredicate(rec, "age IN {1, 2, 3}"), false)
  assert.equal(evaluatePredicate(rec, "author.address.city IN[cd] {'paris', 'montreal'}"), true)
  assert.equal(evaluatePredicate(rec, 'age BETWEEN {18, 30}'), true)
  assert.equal(evaluatePredicate(rec, 'age BETWEEN {30, 40}'), false)
  assert.equal(evaluatePredicate(rec, 'score BETWEEN %@', [[90, 95]]), true)

  // Dotted keyPaths & collection aggregates
  assert.equal(evaluatePredicate(rec, "author.name ==[cd] 'elodie'"), true)
  assert.equal(evaluatePredicate(rec, "author.address.city BEGINSWITH[cd] 'montreal'"), true)
  assert.equal(evaluatePredicate(rec, 'tags.@count == 3'), true)

  // Logical operators, precedence, parentheses, NOT/!, TRUEPREDICATE/FALSEPREDICATE
  assert.equal(evaluatePredicate(rec, 'TRUEPREDICATE'), true)
  assert.equal(evaluatePredicate(rec, 'FALSEPREDICATE'), false)
  assert.equal(evaluatePredicate(rec, 'age == 10 OR age == 29 AND score > 100'), false) // AND binds tighter than OR
  assert.equal(evaluatePredicate(rec, '(age == 10 OR age == 29) AND score > 90'), true)
  assert.equal(evaluatePredicate(rec, 'NOT (age < 18 || active == NO)'), true)
  assert.equal(evaluatePredicate(rec, '!(age > 50)'), true)

  // Format placeholders: %@, %d, %ld, %f, %K
  assert.equal(evaluatePredicate(rec, '%K ==[cd] %@ AND age >= %d AND score > %f', ['author.name', 'elodie', 25, 90.25]), true)
  assert.equal(evaluatePredicate(rec, 'age == %ld', [29]), true)
  assert.equal(evaluatePredicate(rec, '%K IN %@', ['author.address.city', ['Montréal', 'Paris']]), true)
})

test('NSSortDescriptor & sortRecords: multi-key, ascending/descending, dotted keyPaths, selectors, reversedSortDescriptor', t => {
  const g = makeGuest(t)
  const records = [
    { id: 1, group: 'b', title: 'beta', priority: 2, author: { name: 'Zoe' } },
    { id: 2, group: 'a', title: 'Alpha', priority: 1, author: { name: 'Amy' } },
    { id: 3, group: 'a', title: 'aardvark', priority: 3, author: { name: 'Bob' } },
    { id: 4, group: 'b', title: null, priority: 1, author: { name: 'Cal' } },
  ]

  // Multi-key sort: group ASC, priority DESC
  const sorted = sortRecords(records, [
    { key: 'group', ascending: true },
    { key: 'priority', ascending: false },
  ])
  assert.deepEqual(sorted.map(r => r.id), [3, 2, 1, 4])
  // Original array not mutated
  assert.deepEqual(records.map(r => r.id), [1, 2, 3, 4])

  // Dotted keyPath sort
  const byAuthor = sortRecords(records, [{ key: 'author.name', ascending: true }])
  assert.deepEqual(byAuthor.map(r => r.author.name), ['Amy', 'Bob', 'Cal', 'Zoe'])

  // Case-insensitive selector sort (nil sorts first on ascending)
  const byTitle = sortRecords(records, [{ key: 'title', ascending: true, selector: 'localizedCaseInsensitiveCompare:' }])
  assert.deepEqual(byTitle.map(r => r.title), [null, 'aardvark', 'Alpha', 'beta'])

  // ObjC NSSortDescriptor + reversedSortDescriptor
  const sdCls = g.symbol('_OBJC_CLASS_$_NSSortDescriptor')
  const sd = objcSend(g, sdCls, 'sortDescriptorWithKey:ascending:', g.object('NSString', 'priority'), 1)
  assert.equal(g.objects.get(objcSend(g, sd, 'key')).value, 'priority')
  assert.equal(objcSend(g, sd, 'ascending'), 1)
  const rev = objcSend(g, sd, 'reversedSortDescriptor')
  assert.equal(g.objects.get(objcSend(g, rev, 'key')).value, 'priority')
  assert.equal(objcSend(g, rev, 'ascending'), 0)
})

// ============================================================================
// COREDATA STACK & PERSISTENCE ROUND-TRIP TESTS
// ============================================================================

test('CoreData: NSPersistentContainer, NSManagedObjectContext CRUD, fetch/filter/sort/limit/offset, rollback, KVC, blocks & relaunch persistence', t => {
  const g1 = makeGuest(t)
  assert.equal(isSwiftDataClass('NSPersistentContainer'), true)
  assert.equal(isSwiftDataClass('NSManagedObjectContext'), true)
  assert.equal(isSwiftDataClass('NSPredicate'), true)
  assert.equal(isSwiftDataClass('ModelContext'), true)
  assert.ok(swiftDataHostNames.has('_$s9SwiftData12ModelContextC4saveyyKF'))

  const ContainerCls = g1.symbol('_OBJC_CLASS_$_NSPersistentContainer')
  const EntityCls = g1.symbol('_OBJC_CLASS_$_NSEntityDescription')
  const FetchCls = g1.symbol('_OBJC_CLASS_$_NSFetchRequest')
  const PredCls = g1.symbol('_OBJC_CLASS_$_NSPredicate')
  const SortCls = g1.symbol('_OBJC_CLASS_$_NSSortDescriptor')

  const container = objcSend(g1, ContainerCls, 'persistentContainerWithName:', g1.object('NSString', 'NotesDB'))
  assert.equal(g1.objects.get(objcSend(g1, container, 'name')).value, 'NotesDB')

  // loadPersistentStoresWithCompletionHandler invokes ARM64 guest block
  const loadBlock = makeGuestBlock(g1, FN_BLOCK_RECORD)
  objcSend(g1, container, 'loadPersistentStoresWithCompletionHandler:', loadBlock)
  assert.equal(Number(g1.word(loadBlock + 40)), 1)
  const storeDescRef = Number(g1.word(loadBlock + 32))
  assert.ok(storeDescRef)
  const descs = g1.objects.get(objcSend(g1, container, 'persistentStoreDescriptions')).value
  assert.equal(descs.length, 1)

  const ctx = objcSend(g1, container, 'viewContext')
  assert.equal(objcSend(g1, ctx, 'hasChanges'), 0)

  // Insert Author & Books with relationship + KVC + Date + NSData
  const author = objcSend(g1, EntityCls, 'insertNewObjectForEntityForName:inManagedObjectContext:', g1.object('NSString', 'Author'), ctx)
  objcSend(g1, author, 'setValue:forKey:', g1.object('NSString', 'Ada Lovelace'), g1.object('NSString', 'name'))
  assert.equal(objcSend(g1, author, 'isInserted'), 1)
  assert.equal(objcSend(g1, ctx, 'hasChanges'), 1)
  assert.equal(g1.objects.get(objcSend(g1, ctx, 'insertedObjects')).value.length, 1)

  const makeBook = (title, pages, publishedMs) => {
    const b = objcSend(g1, EntityCls, 'insertNewObjectForEntityForName:inManagedObjectContext:', g1.object('NSString', 'Book'), ctx)
    objcSend(g1, b, 'setValue:forKey:', g1.object('NSString', title), g1.object('NSString', 'title'))
    objcSend(g1, b, 'setValue:forKey:', g1.object('NSNumber', pages), g1.object('NSString', 'pages'))
    objcSend(g1, b, 'setValue:forKey:', author, g1.object('NSString', 'author'))
    objcSend(g1, b, 'setValue:forKey:', g1.object('NSDate', publishedMs / 1000 - 978307200), g1.object('NSString', 'publishedAt'))
    return b
  }

  const b1 = makeBook('Analytical Engine', 320, Date.UTC(1843, 8, 1))
  const b2 = makeBook('Café Algorithms', 150, Date.UTC(1844, 0, 1))
  const b3 = makeBook('Zephyr Notes', 480, Date.UTC(1845, 5, 1))
  const b4 = makeBook('Binary Poetry', 220, Date.UTC(1846, 2, 1))

  // KVC valueForKeyPath through relationship
  assert.equal(g1.objects.get(objcSend(g1, b1, 'valueForKeyPath:', g1.object('NSString', 'author.name'))).value, 'Ada Lovelace')
  assert.equal(g1.objects.get(objcSend(g1, objcSend(g1, b1, 'entity'), 'name')).value, 'Book')
  assert.equal(objcSend(g1, b1, 'managedObjectContext'), ctx)

  // Save to store
  const errPtr = g1.alloc(8)
  assert.equal(objcSend(g1, ctx, 'save:', errPtr), 1)
  assert.equal(Number(g1.word(errPtr)), 0)
  assert.equal(objcSend(g1, ctx, 'hasChanges'), 0)
  assert.equal(objcSend(g1, b1, 'isInserted'), 0)

  // Fetch with predicate (CONTAINS[cd] + relationship keyPath), sort, offset & limit
  const req = objcSend(g1, FetchCls, 'fetchRequestWithEntityName:', g1.object('NSString', 'Book'))
  const pred = objcSend(
    g1,
    PredCls,
    'predicateWithFormat:argumentArray:',
    g1.object('NSString', 'author.name == %@ AND pages >= %d'),
    g1.object('NSArray', [g1.object('NSString', 'Ada Lovelace'), g1.object('NSNumber', 200)]),
  )
  objcSend(g1, req, 'setPredicate:', pred)
  const sortPages = objcSend(g1, SortCls, 'sortDescriptorWithKey:ascending:', g1.object('NSString', 'pages'), 0)
  objcSend(g1, req, 'setSortDescriptors:', g1.object('NSArray', [sortPages]))

  assert.equal(objcSend(g1, ctx, 'countForFetchRequest:error:', req, errPtr), 3)

  objcSend(g1, req, 'setFetchOffset:', 1)
  objcSend(g1, req, 'setFetchLimit:', 2)
  const fetched = g1.objects.get(objcSend(g1, ctx, 'executeFetchRequest:error:', req, errPtr)).value
  assert.equal(fetched.length, 2)
  assert.deepEqual(
    fetched.map(ref => g1.objects.get(objcSend(g1, ref, 'valueForKey:', g1.object('NSString', 'title'))).value),
    ['Analytical Engine', 'Binary Poetry'],
  )

  // Update + Delete + Rollback verification
  objcSend(g1, b2, 'setValue:forKey:', g1.object('NSString', 'Mutated Title'), g1.object('NSString', 'title'))
  objcSend(g1, ctx, 'deleteObject:', b4)
  const tempBook = makeBook('Unsaved Draft', 10, Date.UTC(1847, 0, 1))
  assert.equal(objcSend(g1, ctx, 'hasChanges'), 1)
  assert.equal(objcSend(g1, b2, 'isUpdated'), 1)
  assert.equal(objcSend(g1, b4, 'isDeleted'), 1)
  assert.equal(g1.objects.get(objcSend(g1, ctx, 'updatedObjects')).value.length, 1)
  assert.equal(g1.objects.get(objcSend(g1, ctx, 'deletedObjects')).value.length, 1)
  assert.equal(g1.objects.get(objcSend(g1, ctx, 'insertedObjects')).value.length, 1)

  objcSend(g1, ctx, 'rollback')
  assert.equal(objcSend(g1, ctx, 'hasChanges'), 0)
  assert.equal(objcSend(g1, b2, 'isUpdated'), 0)
  assert.equal(objcSend(g1, b4, 'isDeleted'), 0)
  assert.equal(g1.objects.get(objcSend(g1, b2, 'valueForKey:', g1.object('NSString', 'title'))).value, 'Café Algorithms')
  assert.equal(objcSend(g1, tempBook, 'isInserted'), 0)

  // performBlockAndWait (sync) & performBlock (workQueue)
  const syncBlock = makeGuestBlock(g1, FN_BLOCK_RECORD)
  objcSend(g1, ctx, 'performBlockAndWait:', syncBlock)
  assert.equal(Number(g1.word(syncBlock + 40)), 1)

  const asyncBlock = makeGuestBlock(g1, FN_BLOCK_RECORD)
  objcSend(g1, ctx, 'performBlock:', asyncBlock)
  assert.equal(Number(g1.word(asyncBlock + 40)), 0)
  drainWorkQueue(g1)
  assert.equal(Number(g1.word(asyncBlock + 40)), 1)

  // Background context sees persisted data & can commit deletions
  const bgCtx = objcSend(g1, container, 'newBackgroundContext')
  const bgReq = objcSend(g1, FetchCls, 'fetchRequestWithEntityName:', g1.object('NSString', 'Book'))
  objcSend(g1, bgReq, 'setPredicate:', objcSend(g1, PredCls, 'predicateWithFormat:', g1.object('NSString', "title CONTAINS[cd] 'cafe'")))
  const bgFound = g1.objects.get(objcSend(g1, bgCtx, 'executeFetchRequest:error:', bgReq, errPtr)).value
  assert.equal(bgFound.length, 1)
  objcSend(g1, bgCtx, 'deleteObject:', bgFound[0])
  objcSend(g1, bgCtx, 'save:', errPtr)

  // Snapshot -> JSON round-trip -> Restore into a completely fresh guest (simulating app relaunch!)
  const snapJson = JSON.stringify(snapshotSwiftData(g1))
  const g2 = makeGuest(t)
  restoreSwiftData(g2, JSON.parse(snapJson))

  const c2 = objcSend(g2, g2.symbol('_OBJC_CLASS_$_NSPersistentContainer'), 'persistentContainerWithName:', g2.object('NSString', 'NotesDB'))
  const ctx2 = objcSend(g2, c2, 'viewContext')
  const req2 = objcSend(g2, g2.symbol('_OBJC_CLASS_$_NSFetchRequest'), 'fetchRequestWithEntityName:', g2.object('NSString', 'Book'))
  const sd2 = objcSend(g2, g2.symbol('_OBJC_CLASS_$_NSSortDescriptor'), 'sortDescriptorWithKey:ascending:', g2.object('NSString', 'pages'), 1)
  objcSend(g2, req2, 'setSortDescriptors:', g2.object('NSArray', [sd2]))
  const restored = g2.objects.get(objcSend(g2, ctx2, 'executeFetchRequest:error:', req2, 0)).value
  assert.equal(restored.length, 3)
  assert.deepEqual(
    restored.map(ref => g2.objects.get(objcSend(g2, ref, 'valueForKey:', g2.object('NSString', 'title'))).value),
    ['Binary Poetry', 'Analytical Engine', 'Zephyr Notes'],
  )
  // Relationship re-hydrated across relaunch!
  assert.equal(
    g2.objects.get(objcSend(g2, restored[0], 'valueForKeyPath:', g2.object('NSString', 'author.name'))).value,
    'Ada Lovelace',
  )
  // Date preserved across relaunch!
  const pubDateSec = g2.objects.get(objcSend(g2, restored[1], 'valueForKey:', g2.object('NSString', 'publishedAt'))).value
  assert.equal(Math.round((pubDateSec + 978307200) * 1000), Date.UTC(1843, 8, 1))

  // NSCompoundPredicate & predicateWithValue:
  const pCls = g2.symbol('_OBJC_CLASS_$_NSPredicate')
  const cpCls = g2.symbol('_OBJC_CLASS_$_NSCompoundPredicate')
  const pA = objcSend(g2, pCls, 'predicateWithFormat:', g2.object('NSString', 'pages >= 300'))
  const pB = objcSend(g2, pCls, 'predicateWithFormat:', g2.object('NSString', "title BEGINSWITH 'Analytical'"))
  const pAnd = objcSend(g2, cpCls, 'andPredicateWithSubpredicates:', g2.object('NSArray', [pA, pB]))
  assert.equal(objcSend(g2, pAnd, 'evaluateWithObject:', restored[1]), 1)
  assert.equal(objcSend(g2, pAnd, 'evaluateWithObject:', restored[2]), 0)
  const pTrue = objcSend(g2, pCls, 'predicateWithValue:', 1)
  const pFalse = objcSend(g2, pCls, 'predicateWithValue:', 0)
  assert.equal(objcSend(g2, pTrue, 'evaluateWithObject:', restored[0]), 1)
  assert.equal(objcSend(g2, pFalse, 'evaluateWithObject:', restored[0]), 0)

  // Standalone NSManagedObject initWithEntity:insertIntoManagedObjectContext: + insertObject: + objectID + reset
  const entDesc = objcSend(g2, g2.symbol('_OBJC_CLASS_$_NSEntityDescription'), 'entityForName:inManagedObjectContext:', g2.object('NSString', 'Tag'), ctx2)
  const rawMo = objcSend(g2, g2.symbol('_OBJC_CLASS_$_NSManagedObject'), 'alloc')
  const tagMo = objcSend(g2, rawMo, 'initWithEntity:insertIntoManagedObjectContext:', entDesc, 0)
  objcSend(g2, tagMo, 'setValue:forKey:', g2.object('NSString', 'classic'), g2.object('NSString', 'label'))
  const tempOid = objcSend(g2, tagMo, 'objectID')
  assert.equal(objcSend(g2, tempOid, 'isTemporaryID'), 1)
  objcSend(g2, ctx2, 'insertObject:', tagMo)
  assert.equal(objcSend(g2, ctx2, 'hasChanges'), 1)
  objcSend(g2, ctx2, 'reset')
  assert.equal(objcSend(g2, ctx2, 'hasChanges'), 0)
})

// ============================================================================
// SWIFTDATA MODELCONTAINER / MODELCONTEXT TESTS
// ============================================================================

test('SwiftData: ModelConfiguration, ModelContainer, ModelContext CRUD, rollback, Swift ABI & snapshot isolation', t => {
  const g1 = makeGuest(t)

  // Persistent SwiftData container
  const cfg = createModelConfiguration(g1, { name: 'TodoStore', isStoredInMemoryOnly: false, allowsSave: true })
  const container = createModelContainer(g1, { configuration: cfg })
  const ctxRef = g1.objects.get(container).value.mainContextRef
  const ctx = g1.objects.get(ctxRef).value

  assert.equal(ctx.autosaveEnabled, true)
  assert.equal(ctx.hasChanges, false)

  const t1 = createSwiftDataModel(g1, 'TodoItem', { title: 'Buy milk', done: false, priority: 2, payload: Uint8Array.of(1, 2, 3) })
  const t2 = createSwiftDataModel(g1, 'TodoItem', { title: 'Ship Combine', done: true, priority: 1 })
  const t3 = createSwiftDataModel(g1, 'TodoItem', { title: 'Write tests', done: false, priority: 3 })

  // Insert via Swift mangled symbol!
  g1.call(g1.symbol('_$s9SwiftData12ModelContextC6insertyyxAA15PersistentModelRzlF'), { 0: t1, 20: ctxRef })
  g1.call(g1.symbol('_$s9SwiftData12ModelContextC6insertyyxAA15PersistentModelRzlF'), { 0: t2, 20: ctxRef })
  g1.call(g1.symbol('_$s9SwiftData12ModelContextC6insertyyxAA15PersistentModelRzlF'), { 0: t3, 20: ctxRef })
  assert.equal(Number(g1.call(g1.symbol('_$s9SwiftData12ModelContextC10hasChangesSbvg'), { 20: ctxRef })[0]), 1)

  // Save via Swift mangled symbol!
  g1.call(g1.symbol('_$s9SwiftData12ModelContextC4saveyyKF'), { 20: ctxRef })
  assert.equal(Number(g1.call(g1.symbol('_$s9SwiftData12ModelContextC10hasChangesSbvg'), { 20: ctxRef })[0]), 0)

  // Fetch via FetchDescriptor with predicate + sortBy + fetchCount
  const openDesc = createFetchDescriptor(g1, {
    entityName: 'TodoItem',
    predicate: 'done == NO',
    sortBy: [{ key: 'priority', ascending: false }],
  })
  assert.equal(Number(g1.call(g1.symbol('_$s9SwiftData12ModelContextC10fetchCountySiAA15FetchDescriptorVyxGKAA15PersistentModelRzlF'), { 0: openDesc, 20: ctxRef })[0]), 2)
  const openArrRef = Number(g1.call(g1.symbol('_$s9SwiftData12ModelContextC5fetchySayxGAA15FetchDescriptorVyxGKAA15PersistentModelRzlF'), { 0: openDesc, 20: ctxRef })[0])
  const openItems = g1.objects.get(openArrRef).value
  assert.deepEqual(openItems.map(r => g1.objects.get(r).value.fields.title), ['Write tests', 'Buy milk'])

  // Update + rollback via Swift symbol
  g1.objects.get(t1).value.set('title', 'Changed')
  assert.equal(ctx.hasChanges, true)
  g1.call(g1.symbol('_$s9SwiftData12ModelContextC8rollbackyyF'), { 20: ctxRef })
  assert.equal(ctx.hasChanges, false)
  assert.equal(g1.objects.get(t1).value.fields.title, 'Buy milk')

  // In-memory-only container must NOT leak into snapshotSwiftData
  const memCfg = createModelConfiguration(g1, { name: 'VolatileCache', isStoredInMemoryOnly: true })
  const memContainer = createModelContainer(g1, { configuration: memCfg })
  const memCtx = g1.objects.get(g1.objects.get(memContainer).value.mainContextRef).value
  memCtx.insert(createSwiftDataModel(g1, 'CacheEntry', { key: 'ephemeral' }))
  memCtx.save()
  assert.equal(memCtx.fetchCount({ entityName: 'CacheEntry' }), 1)

  // Snapshot & restore into g2
  const snap = snapshotSwiftData(g1)
  assert.equal('VolatileCache' in snap.containers, false)
  assert.equal('TodoStore' in snap.containers, true)

  const g2 = makeGuest(t)
  restoreSwiftData(g2, JSON.parse(JSON.stringify(snap)))
  const c2 = createModelContainer(g2, { name: 'TodoStore' })
  const ctx2 = g2.objects.get(g2.objects.get(c2).value.mainContextRef).value
  const all2 = ctx2.fetch({ entityName: 'TodoItem', sortBy: [{ key: 'priority', ascending: true }] })
  assert.deepEqual(all2.map(m => m.fields.title), ['Ship Combine', 'Buy milk', 'Write tests'])
  assert.deepEqual([...all2[1].fields.payload], [1, 2, 3])

  // Separate guest g3 without restore is completely isolated
  const g3 = makeGuest(t)
  const c3 = createModelContainer(g3, { name: 'TodoStore' })
  const ctx3 = g3.objects.get(g3.objects.get(c3).value.mainContextRef).value
  assert.equal(ctx3.fetchCount({ entityName: 'TodoItem' }), 0)

  // allowsSave: false prevents saving
  const roCfg = createModelConfiguration(g3, { name: 'ReadOnlyStore', allowsSave: false })
  const roContainer = createModelContainer(g3, { configuration: roCfg })
  const roCtx = g3.objects.get(g3.objects.get(roContainer).value.mainContextRef).value
  roCtx.insert(createSwiftDataModel(g3, 'Note', { body: 'blocked' }))
  assert.equal(roCtx.save(), false)
  assert.equal(roCtx.hasChanges, true)

  // Standalone ModelContext + autosaveEnabled toggle via Swift symbols
  const ctxStandalone = createModelContext(g3, c3)
  g3.call(g3.symbol('_$s9SwiftData12ModelContextC15autosaveEnabledSbvs'), { 0: 0, 20: ctxStandalone })
  assert.equal(Number(g3.call(g3.symbol('_$s9SwiftData12ModelContextC15autosaveEnabledSbvg'), { 20: ctxStandalone })[0]), 0)
})
