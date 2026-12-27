import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeCore from '../runtime/wasm/ios-changes-core.mjs'
import {
  changesCore,
  diffSequences,
  diffArrays,
  diffDistance,
  diffEqual,
  applyPatch,
  patchSequence,
  coalesceRanges,
  coalesceRangeCount,
  rangeTotalCount,
  rangeContains,
  rangeUnion,
  rangeIntersection,
  rangeDifference,
  rangeSymmetricDifference,
  indexSetCoalesce,
  indexSetCount,
  indexSetContains,
  indexSetUnion,
  indexSetIntersection,
  indexSetDifference,
  indexSetSymmetricDifference,
  indexSetInsert,
  indexSetInsertRange,
  indexSetRemove,
  indexSetRemoveRange,
  indexSetToIndices,
  indicesToRanges,
  lowerBound,
  upperBound,
  binarySearch,
  containsSorted,
  lowerBoundSigned,
  upperBoundSigned,
  binarySearchSigned,
  sortValues,
  sortValuesDesc,
  stableOrderIndices,
  stableOrderIndicesDesc,
  orderIndices,
  isSorted,
  isStrictlySorted,
  insertSorted,
  moveCollection,
  collectionMove,
  moveValues,
  moveStart,
  Changes,
} from '../runtime/ios/changes.mjs'
import {
  collectionsCore,
  coalesceRanges as collectionRanges,
  indexSetUnion as collectionUnion,
  binarySearch as collectionBinarySearch,
  sortValues as collectionSort,
  moveCollection as collectionMoveMethod,
  moveValues as collectionMoveValues,
  moveStart as collectionMoveStart,
  Collections,
} from '../runtime/ios/collections.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkgDir = resolve(root, 'blood/ios-changes-core')
const fresh = () => makeCore({})
const U64_MAX = 0xffffffffffffffffn
const MAX_SAFE = 9007199254740991n

function encode(values) {
  const bytes = new Uint8Array(values.length * 8)
  const view = new DataView(bytes.buffer)
  values.forEach((value, i) => {
    const raw = typeof value === 'bigint' ? value : BigInt(Math.trunc(Number(value) || 0))
    view.setBigUint64(i * 8, BigInt.asUintN(64, raw), true)
  })
  return bytes
}

function decode(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const out = []
  for (let at = 0; at + 8 <= bytes.byteLength; at += 8) {
    const value = view.getBigUint64(at, true)
    out.push(value <= MAX_SAFE ? Number(value) : value)
  }
  return out
}

function cells(api, count) {
  const raw = api.cells
  const out = []
  for (let i = 0; i < count; i++) out.push(raw[i] <= MAX_SAFE ? Number(raw[i]) : raw[i])
  return out
}

function ranges(api, count) {
  const raw = api.cells
  const out = []
  for (let i = 0; i < count; i++) {
    out.push([
      raw[i * 2] <= MAX_SAFE ? Number(raw[i * 2]) : raw[i * 2],
      raw[i * 2 + 1] <= MAX_SAFE ? Number(raw[i * 2 + 1]) : raw[i * 2 + 1],
    ])
  }
  return out
}

function coreRanges(name, ...args) {
  const api = fresh()
  const count = Number(api[name](...args))
  return ranges(api, count)
}

function coreValues(name, ...args) {
  const api = fresh()
  const count = Number(api[name](...args))
  return cells(api, count)
}

function normalizeRanges(input) {
  const list = input.filter(([start, end]) => start < end).sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const out = []
  for (const [start, end] of list) {
    if (!out.length || start > out.at(-1)[1]) out.push([start, end])
    else out.at(-1)[1] = Math.max(out.at(-1)[1], end)
  }
  return out
}

function rangeUnionRef(a, b) {
  return normalizeRanges([...a, ...b])
}

function rangeIntersectionRef(a, b) {
  const left = normalizeRanges(a)
  const right = normalizeRanges(b)
  const out = []
  let i = 0
  let j = 0
  while (i < left.length && j < right.length) {
    const start = Math.max(left[i][0], right[j][0])
    const end = Math.min(left[i][1], right[j][1])
    if (start < end) out.push([start, end])
    if (left[i][1] <= right[j][1]) i++
    else j++
  }
  return out
}

function rangeDifferenceRef(a, b) {
  const left = normalizeRanges(a)
  const right = normalizeRanges(b)
  const out = []
  for (const [start, end] of left) {
    let cur = start
    for (const [rs, re] of right) {
      if (re <= cur) continue
      if (rs >= end) break
      if (rs > cur) out.push([cur, rs])
      cur = Math.max(cur, re)
      if (cur >= end) break
    }
    if (cur < end) out.push([cur, end])
  }
  return out
}

function rangeSymDiffRef(a, b) {
  return normalizeRanges([...rangeDifferenceRef(a, b), ...rangeDifferenceRef(b, a)])
}

function lcsLength(a, b) {
  const prev = new Uint32Array(b.length + 1)
  for (let i = 1; i <= a.length; i++) {
    let diag = 0
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j]
      if (a[i - 1] === b[j - 1]) prev[j] = diag + 1
      else if (prev[j - 1] > prev[j]) prev[j] = prev[j - 1]
      diag = up
    }
  }
  return prev[b.length]
}

function movePlanRef(count, selected, destination) {
  const mask = Array(count).fill(false)
  for (const value of selected) if (value >= 0 && value < count) mask[value] = true
  const selectedCount = mask.filter(Boolean).length
  const offset = destination < 0 ? 0 : Math.min(count, Math.trunc(destination))
  let target = offset
  for (let i = 0; i < count && i < target; i++) if (mask[i]) target--
  const start = Math.min(target, count - selectedCount)
  const perm = Array(count).fill(0)
  let previous = 0
  for (let i = 0; i < count; i++) {
    const kept = i - previous
    if (mask[i]) {
      const dest = start + previous
      if (dest < count) perm[dest] = i
      previous++
    } else {
      const dest = kept < start ? kept : kept + selectedCount
      if (dest < count) perm[dest] = i
    }
  }
  return { perm, start }
}

function rng(seed) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state
  }
}

test('ios-changes-core is a standalone zero-unsafe, zero-import, no-ld-flags Blood Wasm package', () => {
  assert.ok(existsSync(resolve(root, 'runtime/wasm/ios-changes-core.mjs')), 'compile ios-changes-core first')
  const abi = JSON.parse(readFileSync(resolve(pkgDir, 'abi.json'), 'utf8'))
  const source = readFileSync(resolve(pkgDir, 'src/lib.blood'), 'utf8')
  const tests = readFileSync(resolve(pkgDir, 'src/lib_tests.blood'), 'utf8')
  const manifest = readFileSync(resolve(pkgDir, 'package.blood'), 'utf8')
  const generated = readFileSync(resolve(root, 'runtime/wasm/ios-changes-core.mjs'), 'utf8')

  assert.equal(abi.name, 'ios-changes-core')
  assert.equal(abi.ws.kind, 'cells')
  assert.equal(abi.ws.count, 65536)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.exports.length >= 44, `expected broad pure export surface, got ${abi.exports.length}`)
  const names = new Set(abi.exports.map(item => item.name))
  for (const mandatory of [
    'coalesce_ranges', 'coalesce_range_count', 'range_total_count', 'range_contains',
    'range_union', 'range_intersection', 'range_difference', 'range_symmetric_difference',
    'index_set_coalesce', 'index_set_count', 'index_set_contains', 'index_set_union',
    'index_set_intersection', 'index_set_difference', 'index_set_symmetric_difference',
    'index_set_insert', 'index_set_insert_range', 'index_set_remove', 'index_set_remove_range',
    'index_set_to_indices', 'indices_to_ranges',
    'diff_sequences', 'diff_arrays', 'diff_distance', 'diff_equal', 'apply_patch', 'patch_sequence',
    'lower_bound', 'upper_bound', 'binary_search', 'contains_sorted',
    'lower_bound_i64', 'upper_bound_i64', 'binary_search_i64',
    'sort_values', 'sort_values_desc', 'stable_order_indices', 'stable_order_indices_desc',
    'order_indices', 'is_sorted', 'is_strictly_sorted', 'insert_sorted',
    'move_collection', 'collection_move', 'move_values', 'move_start',
  ]) assert.ok(names.has(mandatory), `missing export ${mandatory}`)

  assert.ok(!/ld_flags/.test(manifest), 'pure Wasm core must not declare wasm-only ld_flags')
  assert.ok(!/std\.Unsafe|\bextern\b/.test(source), 'must stay zero-unsafe with no externs')
  assert.ok(!/\blet\s+mut\b/.test(source), 'must not use let mut')
  assert.ok(!/^\s*static\b/m.test(source), 'must not use static globals')
  assert.ok(!/std\.Unsafe|\bextern\b/.test(tests), 'tests must stay zero-unsafe')
  assert.match(tests, /\btest\s+"/)

  assert.match(generated, /Generated from blood\/ios-changes-core\//)
  assert.match(generated, /"imports":\[\]/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module embeds the Wasm binary')
  const module = new WebAssembly.Module(Buffer.from(encoded[1], 'base64'))
  assert.deepEqual(WebAssembly.Module.imports(module), [])

  const core = fresh()
  assert.equal(core.blood, true)
  assert.ok(core.cells instanceof BigUint64Array)
  assert.equal(core.cells.length, 65536)
  assert.equal(changesCore.blood, true)
  assert.equal(collectionsCore.blood, true)
})

test('runtime/ios/changes.mjs and collections.mjs wire the generated core', () => {
  const changesSource = readFileSync(resolve(root, 'runtime/ios/changes.mjs'), 'utf8')
  const collectionsSource = readFileSync(resolve(root, 'runtime/ios/collections.mjs'), 'utf8')
  assert.match(changesSource, /from '\.\.\/wasm\/ios-changes-core\.mjs'/)
  assert.match(collectionsSource, /from '\.\.\/wasm\/ios-changes-core\.mjs'/)
  assert.match(changesSource, /makeChangesCore\(\{\}\)/)
  assert.match(collectionsSource, /makeChangesCore\(\{\}\)/)
  assert.match(changesSource, /export class Changes extends Environment/)
  assert.match(collectionsSource, /export class Collections extends TaskGroups/)
  for (const name of ['diff_sequences', 'apply_patch', 'coalesce_ranges', 'index_set_union']) {
    assert.ok(changesSource.includes(name), `changes.mjs should use ${name}`)
  }
  for (const name of ['move_collection', 'sort_values', 'binary_search', 'index_set_union']) {
    assert.ok(collectionsSource.includes(name), `collections.mjs should use ${name}`)
  }
  for (const method of ['diffChanges', 'applyChangePatch', 'coalesceRanges', 'indexSetUnion']) {
    assert.equal(typeof Changes.prototype[method], 'function', `Changes.${method}`)
  }
  for (const method of [
    'moveCollection', 'moveValues', 'moveStart', 'sortValues', 'stableOrderIndices',
    'binarySearch', 'lowerBound', 'upperBound', 'coalesceRanges', 'indexSetUnion',
    'indexSetInsert', 'indexSetToIndices',
  ]) assert.equal(typeof Collections.prototype[method], 'function', `Collections.${method}`)
})

test('range coalescing and IndexSet algebra cover ordering, adjacency and boundaries', () => {
  const core = fresh()
  assert.equal(Number(core.coalesce_range_count(encode([]))), 0)
  const raw = [[5, 8], [1, 3], [3, 4], [10, 12], [7, 9], [12, 12], [0, 0], [0, 1]]
  const expected = [[0, 4], [5, 9], [10, 12]]
  assert.deepEqual(coreRanges('coalesce_ranges', encode(raw.flat())), expected)
  assert.equal(Number(core.coalesce_range_count(encode(raw.flat()))), expected.length)
  assert.equal(Number(core.range_total_count(encode(raw.flat()))), 10)
  assert.equal(core.range_contains(encode(raw.flat()), 0), true)
  assert.equal(core.range_contains(encode(raw.flat()), 4), false)
  assert.equal(core.range_contains(encode(raw.flat()), 9), false)
  assert.equal(core.range_contains(encode(raw.flat()), 11), true)
  assert.equal(Number(core.index_set_count(encode(raw.flat()))), 10)
  assert.equal(core.index_set_contains(encode(raw.flat()), 5), true)
  assert.deepEqual(coreRanges('index_set_coalesce', encode(raw.flat())), expected)

  const a = [[1, 4], [8, 10]]
  const b = [[2, 6], [9, 12]]
  assert.deepEqual(coreRanges('range_union', encode(a.flat()), encode(b.flat())), [[1, 6], [8, 12]])
  assert.deepEqual(coreRanges('range_intersection', encode(a.flat()), encode(b.flat())), [[2, 4], [9, 10]])
  assert.deepEqual(coreRanges('range_difference', encode(a.flat()), encode(b.flat())), [[1, 2], [8, 9]])
  assert.deepEqual(coreRanges('range_symmetric_difference', encode(a.flat()), encode(b.flat())), [
    [1, 2], [4, 6], [8, 9], [10, 12],
  ])
  assert.deepEqual(coreRanges('index_set_union', encode(a.flat()), encode(b.flat())), [[1, 6], [8, 12]])
  assert.deepEqual(coreRanges('index_set_intersection', encode(a.flat()), encode(b.flat())), [[2, 4], [9, 10]])
  assert.deepEqual(coreRanges('index_set_difference', encode(a.flat()), encode(b.flat())), [[1, 2], [8, 9]])
  assert.deepEqual(coreRanges('index_set_symmetric_difference', encode(a.flat()), encode(b.flat())), [
    [1, 2], [4, 6], [8, 9], [10, 12],
  ])

  assert.deepEqual(coreRanges('index_set_insert', encode(a.flat()), 4n), [[1, 5], [8, 10]])
  assert.deepEqual(coreRanges('index_set_insert', encode(a.flat()), 7n), [[1, 4], [7, 10]])
  assert.deepEqual(coreRanges('index_set_insert_range', encode(a.flat()), 3n, 8n), [[1, 10]])
  assert.deepEqual(coreRanges('index_set_remove', encode(a.flat()), 2n), [[1, 2], [3, 4], [8, 10]])
  assert.deepEqual(coreRanges('index_set_remove_range', encode(a.flat()), 2n, 9n), [[1, 2], [9, 10]])
  assert.deepEqual(coreValues('index_set_to_indices', encode(a.flat())), [1, 2, 3, 8, 9])
  assert.deepEqual(coreRanges('indices_to_ranges', encode([3, 1, 2, 8, 2, 9])), [[1, 4], [8, 10]])

  // Runtime wrappers accept pairs, {start,end} and {location,length} records.
  assert.deepEqual(coalesceRanges([[5, 8], [1, 3], [3, 4]]), [[1, 4], [5, 8]])
  assert.deepEqual(coalesceRanges([{ start: 2, end: 5 }, { location: 5, length: 2 }]), [[2, 7]])
  assert.equal(coalesceRangeCount([[5, 8], [1, 3]]), 2)
  assert.equal(rangeTotalCount([[5, 8], [1, 3]]), 5)
  assert.equal(rangeContains([[5, 8], [1, 3]], 6), true)
  assert.equal(rangeContains([[5, 8], [1, 3]], 4), false)
  assert.deepEqual(rangeUnion(a, b), [[1, 6], [8, 12]])
  assert.deepEqual(rangeIntersection(a, b), [[2, 4], [9, 10]])
  assert.deepEqual(rangeDifference(a, b), [[1, 2], [8, 9]])
  assert.deepEqual(rangeSymmetricDifference(a, b), [[1, 2], [4, 6], [8, 9], [10, 12]])
  assert.deepEqual(indexSetCoalesce([[3, 6], [1, 2], [2, 4]]), [[1, 6]])
  assert.equal(indexSetCount([[3, 6], [1, 2], [2, 4]]), 5)
  assert.equal(indexSetContains([[3, 6], [1, 2]], 3), true)
  assert.equal(indexSetContains([[3, 6], [1, 2]], 2), false)
  assert.equal(indexSetContains([[3, 6], [1, 2]], 6), false)
  assert.deepEqual(indexSetUnion(a, b), [[1, 6], [8, 12]])
  assert.deepEqual(indexSetIntersection(a, b), [[2, 4], [9, 10]])
  assert.deepEqual(indexSetDifference(a, b), [[1, 2], [8, 9]])
  assert.deepEqual(indexSetSymmetricDifference(a, b), [[1, 2], [4, 6], [8, 9], [10, 12]])
  assert.deepEqual(indexSetInsert(a, 4), [[1, 5], [8, 10]])
  assert.deepEqual(indexSetInsertRange(a, 3, 8), [[1, 10]])
  assert.deepEqual(indexSetRemove(a, 2), [[1, 2], [3, 4], [8, 10]])
  assert.deepEqual(indexSetRemoveRange(a, 2, 9), [[1, 2], [9, 10]])
  assert.deepEqual(indexSetToIndices(a), [1, 2, 3, 8, 9])
  assert.deepEqual(indicesToRanges([3, 1, 2, 8, 2, 9]), [[1, 4], [8, 10]])
  assert.deepEqual(collectionRanges([[2, 5], [5, 7]]), [[2, 7]])
  assert.deepEqual(collectionUnion(a, b), [[1, 6], [8, 12]])

  const rand = rng(0x51a7)
  for (let iteration = 0; iteration < 40; iteration++) {
    const make = () => {
      const out = []
      const count = rand() % 7
      for (let i = 0; i < count; i++) {
        const start = rand() % 20
        const end = start + (rand() % 8) - 1
        out.push([start, end])
      }
      return out
    }
    const x = make()
    const y = make()
    const flat = list => encode(list.flat())
    assert.deepEqual(coreRanges('coalesce_ranges', flat(x)), normalizeRanges(x))
    assert.deepEqual(coreRanges('range_union', flat(x), flat(y)), rangeUnionRef(x, y))
    assert.deepEqual(coreRanges('range_intersection', flat(x), flat(y)), rangeIntersectionRef(x, y))
    assert.deepEqual(coreRanges('range_difference', flat(x), flat(y)), rangeDifferenceRef(x, y))
    assert.deepEqual(coreRanges('range_symmetric_difference', flat(x), flat(y)), rangeSymDiffRef(x, y))
  }
})

test('sequence diffing and patch application reconstruct old and new sequences', () => {
  const core = fresh()
  const cases = [
    [[1, 2, 3, 4, 5], [1, 3, 4, 6, 5]],
    [[], []],
    [[], [1, 2, 3]],
    [[1, 2, 3], []],
    [[1, 1, 1, 1], [1, 1]],
    [[1, 2, 1], [1, 1]],
    [[5, 5, 5], [5, 5, 5]],
    [[1, 2, 3, 4, 5, 6], [6, 5, 4, 3, 2, 1]],
  ]
  const rand = rng(0xd1ff)
  for (let i = 0; i < 30; i++) {
    const make = () => Array.from({ length: rand() % 12 }, () => rand() % 6)
    cases.push([make(), make()])
  }
  for (const [before, after] of cases) {
    const oldBytes = encode(before)
    const newBytes = encode(after)
    const count = Number(core.diff_sequences(oldBytes, newBytes))
    assert.ok(count !== Number(U64_MAX), 'diff fit workspace')
    const raw = core.cells
    const ops = []
    for (let i = 0; i < count; i++) {
      const at = i * 4
      const operation = Number(raw[at])
      const oldIndex = raw[at + 1] === U64_MAX ? null : Number(raw[at + 1])
      const newIndex = raw[at + 2] === U64_MAX ? null : Number(raw[at + 2])
      const value = Number(raw[at + 3])
      ops.push({ operation, oldIndex, newIndex, value })
    }
    const rebuilt = ops.filter(op => op.operation !== 1).map(op => op.value)
    assert.deepEqual(rebuilt, after, `reconstructed new for ${JSON.stringify([before, after])}`)
    const keptOld = ops.filter(op => op.operation !== 2).map(op => op.value)
    assert.deepEqual(keptOld, before, `reconstructed old for ${JSON.stringify([before, after])}`)
    const edits = ops.filter(op => op.operation !== 0).length
    assert.equal(edits, before.length + after.length - 2 * lcsLength(before, after))
    assert.equal(Number(core.diff_distance(oldBytes, newBytes)), edits)
    assert.equal(core.diff_equal(oldBytes, newBytes), JSON.stringify(before) === JSON.stringify(after))

    const patchBytes = encode(ops.flatMap(op => [
      op.operation, op.oldIndex ?? U64_MAX, op.newIndex ?? U64_MAX, op.value,
    ]))
    const outCount = Number(core.apply_patch(oldBytes, patchBytes))
    assert.deepEqual(cells(core, outCount), after)
    assert.deepEqual(cells(core, Number(core.patch_sequence(oldBytes, patchBytes))), after)
    assert.equal(Number(core.diff_arrays(oldBytes, newBytes)), count)

    // Runtime adapters mirror the same records and patch behavior.
    const runtimeOps = diffSequences(before, after)
    assert.equal(runtimeOps.length, count)
    assert.deepEqual(runtimeOps.filter(op => op.kind === 'delete').map(op => op.oldIndex), ops.filter(op => op.operation === 1).map(op => op.oldIndex))
    assert.deepEqual(applyPatch(before, runtimeOps), after)
    assert.deepEqual(patchSequence(before, runtimeOps), after)
    assert.deepEqual(diffArrays(before, after), runtimeOps)
    assert.equal(diffDistance(before, after), edits)
    assert.equal(diffEqual(before, after), JSON.stringify(before) === JSON.stringify(after))
  }
})

test('binary search and ordering match sorted-array and stable-sort references', () => {
  const core = fresh()
  const rand = rng(0xb1a5)
  for (let iteration = 0; iteration < 50; iteration++) {
    const length = rand() % 24
    const values = Array.from({ length }, () => rand() % 10)
    values.sort((a, b) => a - b)
    const bytes = encode(values)
    for (let key = 0; key <= 11; key++) {
      const lower = values.findIndex(value => value >= key)
      const upper = values.findIndex(value => value > key)
      const wantLower = lower === -1 ? values.length : lower
      const wantUpper = upper === -1 ? values.length : upper
      assert.equal(Number(core.lower_bound(bytes, BigInt(key))), wantLower)
      assert.equal(Number(core.upper_bound(bytes, BigInt(key))), wantUpper)
      const exact = values.indexOf(key)
      const found = Number(core.binary_search(bytes, BigInt(key)))
      assert.equal(found, exact === -1 ? Number(U64_MAX) : exact)
      assert.equal(core.contains_sorted(bytes, BigInt(key)), exact !== -1)
      assert.equal(lowerBound(values, key), wantLower)
      assert.equal(upperBound(values, key), wantUpper)
      assert.equal(binarySearch(values, key), exact)
      assert.equal(containsSorted(values, key), exact !== -1)
      assert.equal(collectionBinarySearch(values, key), exact)
    }
  }

  const signed = [-9, -4, -4, -1, 0, 3, 12]
  const signedBytes = encode(signed)
  for (const key of [-20, -9, -4, -2, -1, 0, 3, 12, 99]) {
    const lower = signed.findIndex(value => value >= key)
    const upper = signed.findIndex(value => value > key)
    assert.equal(Number(core.lower_bound_i64(signedBytes, BigInt(key))), lower === -1 ? signed.length : lower)
    assert.equal(Number(core.upper_bound_i64(signedBytes, BigInt(key))), upper === -1 ? signed.length : upper)
    const exact = signed.indexOf(key)
    assert.equal(Number(core.binary_search_i64(signedBytes, BigInt(key))), exact === -1 ? Number(U64_MAX) : exact)
    assert.equal(lowerBoundSigned(signed, key), lower === -1 ? signed.length : lower)
    assert.equal(upperBoundSigned(signed, key), upper === -1 ? signed.length : upper)
    assert.equal(binarySearchSigned(signed, key), exact)
  }

  for (let iteration = 0; iteration < 40; iteration++) {
    const values = Array.from({ length: rand() % 20 }, () => rand() % 8)
    const bytes = encode(values)
    const asc = [...values].sort((a, b) => a - b)
    const desc = [...values].sort((a, b) => b - a)
    const order = values.map((_, i) => i).sort((a, b) => values[a] - values[b] || a - b)
    const revOrder = values.map((_, i) => i).sort((a, b) => values[b] - values[a] || a - b)
    assert.deepEqual(coreValues('sort_values', bytes), asc)
    assert.deepEqual(coreValues('sort_values_desc', bytes), desc)
    assert.deepEqual(coreValues('stable_order_indices', bytes), order)
    assert.deepEqual(coreValues('stable_order_indices_desc', bytes), revOrder)
    assert.deepEqual(coreValues('order_indices', bytes), order)
    assert.equal(core.is_sorted(bytes), values.every((value, i) => i === 0 || values[i - 1] <= value))
    assert.equal(core.is_strictly_sorted(bytes), values.every((value, i) => i === 0 || values[i - 1] < value))
    assert.deepEqual(sortValues(values), asc)
    assert.deepEqual(sortValuesDesc(values), desc)
    assert.deepEqual(stableOrderIndices(values), order)
    assert.deepEqual(orderIndices(values), order)
    assert.deepEqual(stableOrderIndicesDesc(values), revOrder)
    assert.deepEqual(collectionSort(values), asc)
    assert.equal(isSorted(values), values.every((value, i) => i === 0 || values[i - 1] <= value))
    assert.equal(isStrictlySorted(values), values.every((value, i) => i === 0 || values[i - 1] < value))
    const insert = rand() % 9
    const insertAt = asc.findIndex(value => value >= insert)
    const split = insertAt === -1 ? asc.length : insertAt
    const expectedInsert = [...asc.slice(0, split), insert, ...asc.slice(split)]
    assert.deepEqual(coreValues('insert_sorted', encode(asc), BigInt(insert)), expectedInsert)
    assert.deepEqual(insertSorted(asc, insert), expectedInsert)
  }
})

test('collection move matches the guest reorder algorithm for arbitrary IndexSets', () => {
  const core = fresh()
  const rand = rng(0xc011)
  const selectedCases = [
    [], [0], [0, 1], [1, 3], [0, 2, 4], [4, 2, 0], [1, 1, 3], [9, -1, 2],
  ]
  for (let count = 0; count <= 7; count++) {
    for (const selected of selectedCases) {
      for (const destination of [-4, 0, 1, Math.floor(count / 2), count, count + 3]) {
        const plan = movePlanRef(count, selected, destination)
        const perm = coreValues('move_collection', BigInt(count), encode(selected), BigInt(destination))
        assert.deepEqual(perm, plan.perm, `perm count=${count} selected=${selected} dest=${destination}`)
        assert.deepEqual(
          coreValues('collection_move', BigInt(count), encode(selected), BigInt(destination)),
          plan.perm,
        )
        assert.equal(Number(core.move_start(BigInt(count), encode(selected), BigInt(destination))), plan.start)
        assert.deepEqual(moveCollection(count, selected, destination), plan.perm)
        assert.deepEqual(collectionMove(count, selected, destination), plan.perm)
        assert.equal(moveStart(count, selected, destination), plan.start)
        const values = Array.from({ length: count }, (_, i) => i * 11 + 3)
        const expectedValues = plan.perm.map(index => values[index])
        assert.deepEqual(
          coreValues('move_values', encode(values), encode(selected), BigInt(destination)),
          expectedValues,
        )
        assert.deepEqual(moveValues(values, selected, destination), expectedValues)
        assert.deepEqual(collectionMoveValues(values, selected, destination), expectedValues)
        assert.deepEqual(collectionMoveStart(count, selected, destination), plan.start)
      }
    }
  }
  for (let iteration = 0; iteration < 60; iteration++) {
    const count = rand() % 12
    const selected = Array.from({ length: rand() % 8 }, () => rand() % (count + 2))
    const destination = (rand() % (count + 6)) - 3
    const plan = movePlanRef(count, selected, destination)
    assert.deepEqual(moveCollection(count, selected, destination), plan.perm)
    assert.equal(moveStart(count, selected, destination), plan.start)
    assert.deepEqual(collectionMove(count, selected, destination), plan.perm)
  }
})
