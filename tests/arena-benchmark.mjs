// Exercise one unmodified guest with a searchable list. Supply an action ID
// only if the guest requires an initial gesture to open the list.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { Views } from '../runtime/ios/views.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { devices, metrics } from '../runtime/devices.mjs'

const [file, app = 'App', action = '0', rounds = '12'] = process.argv.slice(2)
if (!file || !Number.isSafeInteger(+rounds) || +rounds < 1 || !Number.isSafeInteger(+action) || +action < 0) {
  throw new Error('Usage: node tests/arena-benchmark.mjs PROGRAM [APP_NAME] [ACTION_ID] [ROUNDS]')
}
const program = await readFile(file)
const digest = value => createHash('sha256').update(value).digest('hex')
const original = digest(program)
const oil = await loadOil(await readFile('public/ios.wasm'))
const fold = devices.find(d => d.os === 'ios' && d.inner)
const tablet = devices.find(d => d.family === 'iPad')
const phone = devices.find(d => d.family === 'iPhone' && !d.inner)
const vm = new Views(await MUnicorn(), program, { oil, display: metrics(fold, false) })
const field = () => vm.tree.flatMap(page => page.elements).find(e =>
  e.kind === 'search' || e.kind === 'field' && e.placement === 'bottomBar')
let steps = 0, peakBytes = 0, opened = 0
const samples = []
function step(fn) {
  const t = performance.now()
  fn()
  samples.push(performance.now() - t)
  assert.ok(vm.tree.some(page => page.elements.length), 'Empty guest display')
  peakBytes = Math.max(peakBytes, vm.stats().heapBytes)
  steps++
}

try {
  vm.launch(app)
  vm.advance()
  if (+action) vm.activate(+action)
  assert.ok(field(), 'Guest did not reach a searchable list')
  for (let i = 0; i < +rounds; i++) {
    const text = 'Local search 🪐 ' + i
    for (const value of ['a', 'ab', text]) {
      step(() => vm.input(field().action, value))
      assert.equal(field().value, value)
    }
    for (const [device, open, rotated] of [
      [fold, true, false], [fold, true, true], [fold, false, true],
      [tablet, false, true], [phone, false, false], [fold, false, false],
    ]) {
      const display = metrics(device, open, rotated)
      Object.assign(vm.options, { display, tablet: display.pad })
      step(() => { vm.begin(); vm.refresh() })
      assert.equal(field()?.value, text, 'Search binding lost on ' + device.name)
    }
    step(() => vm.input(field().action, ''))
    const route = [...vm.actions].find(([, a]) => a.route)
    if (route) {
      step(() => vm.activate(route[0]))
      assert.ok(vm.canGoBack)
      step(() => vm.back())
      opened++
    }
    assert.equal(field()?.value, '')
  }
  assert.equal(digest(program), original)
  samples.sort((a, b) => a - b)
  const ms = percentile => Math.round(samples[Math.ceil(percentile * steps) - 1])
  const { collections, reclaimed, ms: total } = vm.arena.stats
  console.log({ steps, opened, peakBytes, mappedBytes: vm.heapEnd - vm.arena.base, collections, reclaimed,
    meanCollectionMs: collections ? +(total / collections).toFixed(2) : 0, medianMs: ms(.5), p95Ms: ms(.95) })
} finally { vm.close() }
