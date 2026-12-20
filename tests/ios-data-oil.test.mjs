import assert from 'node:assert/strict'
import test from 'node:test'
import {
  cancelAllCancellables, combineLatestPublishers, createCancellable, createEmpty, createFail,
  createJust, createSubject, createTimerPublisher, debouncePublisher, finishPublisher, firstPublisher,
  flushCombineWaiters, mapPublisher, mergePublishers, prefixPublisher, publishValue, receiveOnPublisher,
  removeDuplicatesPublisher, scanPublisher, sinkPublisher, storeCancellable, zipPublishers,
} from '../runtime/ios/combine.mjs'
import {
  createModelContainer, createModelContext, createSwiftDataModel, evaluatePredicate, restoreSwiftData,
  snapshotSwiftData, sortRecords,
} from '../runtime/ios/swiftdata.mjs'

// Deliberately reuse the same handle numbers in every guest. No Oil handle
// may survive a call, including callbacks and queued work that run later.
function guest() {
  const objects = new Map()
  return {
    objects, workQueue: [], waiters: [], _combineNowMs: 0,
    object(name, value) {
      const ref = 0x10000 + objects.size
      objects.set(ref, { name, value })
      return ref
    },
    value(ref) { return objects.get(ref).value },
    context(name) { return this.value(this.value(createModelContainer(this, name)).mainContextRef) },
  }
}

test('reentrant sends use a fresh audience and unwind failed callbacks without losing outer values', () => {
  const g = guest(), h = guest(), events = []
  const a = createSubject(g), b = createSubject(h)
  assert.equal(a, b)
  sinkPublisher(h, b, v => {
    events.push(['other', v])
    if (v === 2) throw new Error('nested send')
  })
  sinkPublisher(g, a, v => {
    events.push(['first', v])
    if (v === 1) {
      g.value(later).cancel()
      sinkPublisher(g, a, n => events.push(['new', n]))
      assert.throws(() => publishValue(h, b, 2), /nested send/)
      publishValue(g, a, 3)
    }
  })
  const later = sinkPublisher(g, a, () => assert.fail('cancelled during delivery'))
  sinkPublisher(g, a, v => events.push(['last', v]))
  publishValue(g, a, 1)
  publishValue(h, b, 4)
  assert.deepEqual(events, [
    ['first', 1], ['other', 2], ['first', 3], ['last', 3], ['new', 3], ['last', 1], ['other', 4],
  ])
  const bag = new Set(), calls = []
  const token = createCancellable(g, () => {
    calls.push('old')
    g.value(token).cancel()
    storeCancellable(g, createCancellable(g, () => calls.push('new')), bag)
  })
  storeCancellable(g, token, bag)
  cancelAllCancellables(g, bag)
  assert.deepEqual(calls, ['old'])
  cancelAllCancellables(g, bag)
  assert.deepEqual(calls, ['old', 'new'])
})

test('synchronous completions release upstreams even before subscribe returns', () => {
  const g = guest()
  const current = createSubject(g, 'currentValue', 12)
  const events = []
  function observe(source) {
    sinkPublisher(g, source, v => events.push(v), c => events.push(c.type === 'failure' ? c.error : 'done'))
    assert.equal(g.value(current).subscribers.length, 0)
  }
  observe(firstPublisher(g, current, n => n > 10))
  observe(prefixPublisher(g, current, 0))
  observe(zipPublishers(g, current, createJust(g, 3)))
  observe(combineLatestPublishers(g, [current, createEmpty(g)]))
  observe(mergePublishers(g, current, createFail(g, 'failed')))
  for (const many of [zipPublishers, combineLatestPublishers, mergePublishers]) observe(many(g))
  assert.deepEqual(events, [12, 'done', 'done', [12, 3], 'done', 'done', 12, 'failed', 'done', 'done', 'done'])
})

test('zip drains a finished producer, scan state is per subscriber and cancellation detaches both inputs', () => {
  const g = guest(), left = createSubject(g), right = createSubject(g)
  const zip = zipPublishers(g, left, right)
  const total = scanPublisher(g, zip, 0, (sum, [a, b]) => sum + a * b)
  const early = [], late = []
  const subscribe = list => sinkPublisher(g, total, v => list.push(v), c => list.push(c.type))
  subscribe(early)
  publishValue(g, left, 2)
  publishValue(g, right, 5)
  const token = subscribe(late)
  publishValue(g, left, 3)
  publishValue(g, left, 4)
  finishPublisher(g, left)
  publishValue(g, right, 6)
  g.value(token).cancel()
  publishValue(g, right, 7)
  assert.deepEqual(early, [10, 28, 56, 'finished'])
  assert.deepEqual(late, [18])
  assert.equal(g.value(right).subscribers.length, 0)
})

test('duplicate suppression handles partial byte windows, sliced buffers and distinct nil values', () => {
  const g = guest(), source = createSubject(g), received = []
  sinkPublisher(g, removeDuplicatesPublisher(g, source), v => received.push(v))
  const publish = v => publishValue(g, source, v)
  for (const v of [NaN, NaN, 0, -0, -0, null, null, undefined, undefined]) publish(v)
  assert.deepEqual(received.splice(0), [NaN, 0, -0, null, undefined])
  for (const n of [0, 1, 7, 8, 32767, 32768, 32769, 65539]) {
    const bytes = new Uint8Array(n + 13).fill(75).subarray(4, n + 4)
    const wrap = v => [new Date(100), { __combineSwiftValue: true, bytes: v }, v]
    publish(wrap(bytes))
    publish(wrap(bytes.slice()))
    assert.equal(received.length, 1)
    if (n) {
      const different = bytes.slice()
      different[n - 1]++
      publish(wrap(different))
      assert.equal(received.length, 2)
    }
    received.length = 0
  }
})

test('debounce ignores superseded waiters and receive(on:) observes cancellation before its queue drains', () => {
  const g = guest(), source = createSubject(g), seen = []
  const delayed = debouncePublisher(g, source, 0.005)
  const queued = receiveOnPublisher(g, mapPublisher(g, delayed, x => [x]))
  const token = sinkPublisher(g, queued, v => seen.push(v), c => seen.push(c.type))
  publishValue(g, source, 'old')
  const stale = g.waiters[0]
  g._combineNowMs = 2
  publishValue(g, source, undefined)
  stale.complete()
  assert.equal(flushCombineWaiters(g, 6), 0)
  assert.equal(flushCombineWaiters(g, 7), 1)
  assert.deepEqual(seen, [])
  g.workQueue.shift()()
  assert.deepEqual(seen, [[undefined]])
  publishValue(g, source, 'ignored')
  flushCombineWaiters(g, 10)
  finishPublisher(g, source)
  assert.equal(g.workQueue.length, 2)
  g.value(token).cancel()
  for (const task of g.workQueue.splice(0)) task()
  assert.deepEqual(seen, [[undefined]])
  assert.equal(g.waiters.length, 0)
})

test('autoconnect shares a single timer per publisher and leaves unrelated waiters alone', () => {
  const g = guest(), unrelated = { kind: 'other', until: 0 }
  g.waiters.push(unrelated)
  const timer = g.value(createTimerPublisher(g, 0.125))
  const auto = timer.autoconnect()
  let count = 0
  const tick = () => { count++ }
  const a = sinkPublisher(g, auto, tick), b = sinkPublisher(g, auto, tick)
  assert.equal(g.waiters.length, 2)
  assert.deepEqual(g.waiters[1].roots, [timer.ref])
  g._combineNowMs = 125
  assert.equal(flushCombineWaiters(g), 1)
  assert.equal(count, 2)
  assert.equal(g.waiters[1].until, 250)
  g.value(a).cancel()
  assert.equal(flushCombineWaiters(g, 1000), 1)
  assert.equal(count, 3)
  g.value(b).cancel()
  assert.equal(timer.connected, false)
  assert.deepEqual(g.waiters, [unrelated])
})

test('SwiftData round-trips the version 1 wire format with cyclic relationships, dates and byte slices', () => {
  const g = guest(), ctx = g.context('Store')
  const parent = ctx.insert({ entity: 'Parent', fields: { title: 'A' } })
  const bytes = Uint8Array.of(9, 0, 1, 255, 9).subarray(1, 4)
  const child = ctx.insert({ entity: 'Child', fields: { parent, flags: [true, false, null, new Date(987), bytes] } })
  parent.set('child', child)
  assert.equal(ctx.save(), true)
  bytes[0] = 7
  child.get('flags')[3].setTime(0)
  const parentFields = { title: 'A', child: { __sdType: 'Ref', entity: 'Child', id: 2 } }
  const childFields = {
    parent: { __sdType: 'Ref', entity: 'Parent', id: 1 },
    flags: [true, false, null, { __sdType: 'Date', ms: 987 }, { __sdType: 'Bytes', data: [0, 1, 255] }],
  }
  const entities = {
    Parent: [{ id: 1, entity: 'Parent', fields: parentFields }],
    Child: [{ id: 2, entity: 'Child', fields: childFields }],
  }
  const wire = { version: 1, containers: { Store: { name: 'Store', nextId: 3, entities } } }
  assert.deepEqual(snapshotSwiftData(g), wire)
  const restored = guest()
  restoreSwiftData(restored, JSON.parse(JSON.stringify(wire)))
  assert.deepEqual(snapshotSwiftData(restored), wire)
  const [row] = restored.context('Store').fetch({ entityName: 'Child' })
  assert.deepEqual(row.get('flags'), [true, false, null, new Date(987), Uint8Array.of(0, 1, 255)])
})

test('decoding skips malformed records and reserved keys and advances the next ID past stored rows', () => {
  const g = guest()
  const data = JSON.parse('{"title":"ok","__proto__":{"x":1},"constructor":2,"prototype":3}')
  const entities = { Note: [null, 12, { id: 20, fields: data }], bad: false }
  restoreSwiftData(g, { containers: { A: { nextId: 2, entities }, broken: null } })
  const ctx = g.context('A')
  const [row] = ctx.fetch({ entityName: 'Note' })
  assert.deepEqual(Object.keys(row.fields), ['title'])
  const next = ctx.insert({ entity: 'Note', fields: { title: 'next' } })
  ctx.save()
  assert.equal(next.id, 21)
  assert.equal(ctx.fetchCount({ entityName: 'bad' }), 0)
  restoreSwiftData(g, null)
  assert.deepEqual(snapshotSwiftData(g), { version: 1, containers: {} })
})

test('copying deeply nested values permits shared branches and rejects cycles outside relationships', () => {
  const g = guest()
  let node = { v: 'last' }
  for (let i = 0; i < 3000; i++) node = [node]
  const model = g.value(createSwiftDataModel(g, 'Data', { a: node, b: node }))
  assert.notEqual(model.get('a'), model.get('b'))
  let cur = model.get('a')
  for (let i = 0; i < 3000; i++) cur = cur[0]
  assert.equal(cur.v, 'last')
  const cycle = {}
  cycle.back = [cycle]
  assert.throws(() => createSwiftDataModel(g, 'Data', cycle), RangeError)
  assert.equal(g.value(createSwiftDataModel(g, 'Data', { v: 12 })).get('v'), 12)
})

test('dirty objects retain identity across background saves, rollback and pending delete queries', () => {
  const g = guest(), store = createModelContainer(g, 'Records')
  const main = g.value(g.value(store).mainContextRef)
  const other = g.value(createModelContext(g, store))
  const query = { entityName: 'Record' }
  const row = main.insert({ entity: 'Record', fields: { title: 'start' } })
  assert.equal(main.fetchCount({ ...query, includePendingChanges: false }), 0)
  main.save()
  const [copy] = other.fetch(query)
  assert.notEqual(copy, row)
  row.set('title', 'draft')
  copy.set('title', 'saved elsewhere')
  other.save()
  assert.equal(main.fetch(query)[0], row)
  assert.equal(row.get('title'), 'draft')
  main.rollback()
  assert.equal(row.get('title'), 'saved elsewhere')
  assert.equal(main.deleteWhere('Record', 'title BEGINSWITH %@', ['saved']), 1)
  assert.equal(main.fetchCount(query), 0)
  assert.equal(main.fetchCount({ ...query, includePendingChanges: false }), 1)
  main.rollback()
  assert.equal(main.fetch(query)[0], row)
  assert.equal(main.hasChanges, false)
})

test('cached predicates isolate guest references, short-circuit getters and recover from nested parse errors', () => {
  const g = guest(), h = guest()
  const key = g.object('NSString', 'name')
  assert.equal(h.object('NSString', 'other'), key)
  const fmt = '%K ==[cd] %@ OR missing == 0'
  const record = {
    get name() {
      assert.throws(() => evaluatePredicate({}, '(TRUEPREDICATE'), /Missing '\)'/)
      assert.equal(evaluatePredicate({ other: 'SÜß' }, fmt, [key, 'suß'], h), true)
      return 'Cafe\u0301'
    },
    get missing() { assert.fail('evaluated a short-circuited operand') },
  }
  assert.equal(evaluatePredicate(record, fmt, [key, 'CAFÉ'], g), true)
  assert.equal(evaluatePredicate({ name: 'Tea' }, fmt, [key, 'CAFÉ'], g), false)
  assert.equal(evaluatePredicate({ date: new Date(NaN) }, 'date == date'), false)
  assert.equal(evaluatePredicate({ x: 'a+b' }, "x LIKE 'a+b' AND NOT (x MATCHES '[')"), true)
  assert.throws(() => evaluatePredicate({}, "a = 'x"), { message: "Unterminated string literal in NSPredicate: a = 'x" })
  assert.throws(() => evaluatePredicate({}, 'a == %@ AND'), { message: 'Unexpected end of NSPredicate: a == %@ AND' })
})

test('predicate evaluation handles long UTF-16 literals, deep expressions and nested aggregate re-entry', () => {
  const name = 'Ω😺'.repeat(23000)
  assert.equal(evaluatePredicate({ name }, "name == '" + name + "'"), true)
  const depth = 3000
  const fmt = '('.repeat(depth) + 'NOT '.repeat(depth) + 'TRUEPREDICATE' + ')'.repeat(depth)
  assert.equal(evaluatePredicate({}, fmt), true)
  const lines = new Set([{ n: -2 }, { n: 0.75 }, { n: Infinity }, {
    get n() {
      assert.equal(evaluatePredicate({ values: [1, 2, 3] }, 'values.@sum == 6'), true)
      return 2
    },
  }])
  const record = { lines, notes: new Map([['x', 10]]) }
  assert.equal(evaluatePredicate(record, 'lines.@sum.n == 0.75 AND lines.@avg.n == 0.25'), true)
  assert.equal(evaluatePredicate(record, 'lines.@min.n == -2 AND lines.@max.n == 2'), true)
  assert.equal(evaluatePredicate(record, 'lines.@count == 4 AND notes.x == 10'), true)
})

test('filtering, stable sorting, offset and limit agree with an independent numeric oracle', () => {
  const g = guest(), ctx = g.context('Numbers')
  const rows = Array.from({ length: 127 }, (_, i) => ({ i, a: i * 23 % 13, b: i * 19 % 4 }))
  for (const fields of rows) ctx.insert({ entity: 'N', fields })
  ctx.save()
  const sortBy = [{ key: 'a' }, { key: 'b', ascending: false }]
  const compare = (x, y) => x.a - y.a || y.b - x.b
  const sorted = sortRecords(rows, sortBy)
  assert.deepEqual(sorted, rows.slice().sort(compare))
  assert.equal(sorted[4], rows[sorted[4].i])
  // With a guest active, a raw zero denotes a nil object pointer.
  const zero = g.object('NSNumber', 0)
  for (let min = 0; min < 13; min++) {
    const query = {
      entityName: 'N', predicate: '(a >= %d AND b IN %@) OR a == %d',
      predicateArgs: [g.object('NSNumber', min), [1, 3], zero], sortBy, fetchOffset: min, fetchLimit: 11,
    }
    const expected = rows.filter(r => (r.a >= min && r.b % 2) || !r.a).sort(compare).slice(min, min + 11)
    assert.deepEqual(ctx.fetch(query).map(r => r.get('i')), expected.map(r => r.i))
    assert.equal(ctx.fetchCount(query), expected.length)
  }
})

test('long synchronous pipelines keep operator order, per-subscriber state and cancellation during a transform', () => {
  const g = guest(), source = createSubject(g)
  let stream = source
  for (let i = 0; i < 1024; i++) stream = mapPublisher(g, stream, n => n + 1)
  let calls = 0
  const interrupt = mapPublisher(g, stream, n => {
    if (++calls === 2) early.cancel()
    return n * 2
  })
  const running = scanPublisher(g, interrupt, 1, (x, y) => x + y)
  const a = [], b = []
  const early = g.value(sinkPublisher(g, running, n => a.push(n)))
  publishValue(g, source, 1)
  const late = g.value(sinkPublisher(g, running, n => b.push(n)))
  publishValue(g, source, 4)
  publishValue(g, source, 8)
  assert.deepEqual(a, [2051])
  assert.deepEqual(b, [2057, 4121])
  late.cancel()
  assert.equal(g.value(source).subscribers.length, 0)
})

test('publisher and subscriber overrides stay observable across built-in graph boundaries', () => {
  const g = guest(), source = createSubject(g, { kind: 'just' })
  const first = mapPublisher(g, source, x => x + 1)
  const wrapped = g.value(first)
  const original = wrapped.subscribe
  let subscriptions = 0
  wrapped.subscribe = function (sub) {
    assert.equal(this, wrapped)
    subscriptions++
    return original(sub)
  }
  const second = mapPublisher(g, first, n => n * 2)
  const seen = []
  sinkPublisher(g, second, n => seen.push(n))
  const subject = g.value(source), send = subject.send
  subject.send = function (v) { assert.equal(this, subject); send(v + 4) }
  publishValue(g, source, 3)
  assert.deepEqual(seen, [16])
  assert.equal(subscriptions, 1)
  const sub = subject.subscribers[0]
  sub.receiveValue = function (v) { assert.equal(this, sub); seen.push(v) }
  publishValue(g, source, 5)
  assert.deepEqual(seen, [16, 9])
})

test('large numeric sorts skip unused getters and preserve order through ties, descending order and mixed values', () => {
  const rows = Array.from({ length: 131 }, (_, id) => ({
    id, key: (id * 73) % 131,
    get unused() { assert.fail('a distinct primary key should decide the comparison') },
  }))
  const terms = [{ key: 'key', ascending: false }, { key: 'unused' }]
  assert.deepEqual(sortRecords(rows, terms).map(r => r.key), rows.map((_, i) => 130 - i))
  const tied = rows.map(({ id }) => ({ id, key: [0, -0, 2.5, Infinity, -Infinity][id % 5], next: id % 2 }))
  const numeric = [{ key: 'key', ascending: false }, { key: 'next' }]
  const expected = tied.slice().sort((a, b) => b.key - a.key || a.next - b.next)
  assert.deepEqual(sortRecords(tied, numeric), expected)
  const mixed = rows.map(({ id }) => ({ id, key: id < 125 ? 1 : null }))
  assert.deepEqual(sortRecords(mixed, [{ key: 'key' }]), mixed.slice(125).concat(mixed.slice(0, 125)))
})

test('newly committed field types and nested mutations cannot escape the store through a fetch or snapshot', () => {
  const g = guest(), ctx = g.context('Types')
  const row = ctx.insert({ entity: 'Entry', fields: { x: 2 } })
  const query = { entityName: 'Entry' }
  ctx.save()
  row.set('x', { nested: [new Date(12), Uint8Array.of(4, 5)] })
  ctx.save()
  const snap = snapshotSwiftData(g)
  snap.containers.Types.entities.Entry[0].fields.x.nested[1].data[0] = 9
  ctx.fetch(query)[0].get('x').nested[0].setTime(42)
  const current = ctx.fetch(query)[0]
  assert.deepEqual(current.get('x').nested, [new Date(12), Uint8Array.of(4, 5)])
  current.set('x', 'string')
  ctx.save()
  current.fields.x = 'unsaved'
  assert.equal(ctx.fetch(query)[0].get('x'), 'string')
})

test('prepared model filters short-circuit field reads and resolve changing arguments on each row', () => {
  const g = guest(), ctx = g.context('Filter')
  const reads = [], args = [900]
  for (let i = 1; i <= 24; i++) {
    const row = ctx.insert({ entity: 'Row', fields: { index: i } })
    Object.defineProperties(row.fields, {
      enabled: { get() {
        args[0] = i % 4 === 0 ? i : i + 1
        return i % 2 === 0
      } },
      score: { get() {
        reads.push(i)
        assert.equal(evaluatePredicate({ i }, 'i > 0'), true)
        return i
      } },
    })
  }
  const select = predicate => ctx.fetch({ entityName: 'Row', predicate, predicateArgs: args }).map(row => row.get('index'))
  const evens = Array.from({ length: 12 }, (_, i) => 2 * (i + 1))
  assert.deepEqual(select('enabled == TRUE AND score >= %d'), [4, 8, 12, 16, 20, 24])
  assert.deepEqual(reads.splice(0), evens)
  assert.deepEqual(select('enabled == FALSE OR score >= %d'),
    [1, 3, 4, 5, 7, 8, 9, 11, 12, 13, 15, 16, 17, 19, 20, 21, 23, 24])
  assert.deepEqual(reads, evens)
})

test('a wide audience resumes after a callback cancels itself and a neighbor during delivery', () => {
  const g = guest(), source = createSubject(g), tokens = [], seen = []
  const count = 2048
  for (let i = 0; i < count; i++) {
    tokens.push(sinkPublisher(g, source, () => {
      seen.push(i)
      if (i === 0) {
        g.value(tokens[0]).cancel()
        g.value(tokens[1]).cancel()
        sinkPublisher(g, source, () => seen.push(count))
      }
    }))
  }
  const list = g.value(source).subscribers
  let searches = 0
  for (const key of ['includes', 'indexOf']) {
    const search = list[key]
    list[key] = function (...args) { searches++; return search.apply(this, args) }
  }
  const remaining = Array.from({ length: count - 2 }, (_, i) => i + 2)
  publishValue(g, source, 'first')
  assert.deepEqual(seen.splice(0), [0, ...remaining])
  publishValue(g, source, 'next')
  assert.deepEqual(seen, [...remaining, count])
  // Two removals plus one search to find the new position of the next sink.
  assert.ok(searches <= 3)
})
