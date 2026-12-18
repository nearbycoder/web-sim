// Run locally with node tests/cpu-benchmark.mjs PROGRAM [APP_NAME] [ACTION_ID] [SAMPLES].
// This times the CPU and framework adapters. There is no network or browser presentation.
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { Views } from '../runtime/ios/views.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'

const [file, app = 'App', action = '0', samples = '10'] = process.argv.slice(2)
if (!file || !Number.isSafeInteger(+samples) || +samples < 1 || !Number.isSafeInteger(+action) || +action < 0) {
  throw new Error('Usage: node tests/cpu-benchmark.mjs PROGRAM [APP_NAME] [ACTION_ID] [SAMPLES]')
}
const input = await readFile(file)
const hash = () => createHash('sha256').update(input).digest('hex')
const original = hash()
const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))
// Keep both sides of a timing comparison on the same bounded CPU budget.
const limits = { timeout: 20000, maxCalls: 240000 }
const runs = []
let status, stats
for (let i = -2; i < +samples; i++) {
  const start = performance.now()
  const guest = new Views(uc, input, { oil, ...limits })
  const loaded = performance.now()
  try {
    guest.launch(app)
    guest.advance()
    const launched = performance.now()
    let result = 'ok'
    if (+action) {
      try { guest.activate(+action); guest.advance() }
      catch (error) { result = String(error); process.exitCode = 1 }
    }
    const end = performance.now()
    if (i >= 0) runs.push({ load: loaded - start, launch: launched - loaded, action: end - launched, total: end - start })
    status ??= result
    assert.equal(result, status, 'Guest did not reach the same boundary on every run.')
    stats = guest.stats()
  } finally { guest.close() }
}
assert.equal(hash(), original, 'The guest binary changed.')
const ms = {}
for (const stage of Object.keys(runs[0])) {
  const times = runs.map(run => run[stage]).sort((a,b) => a-b)
  const n = times.length
  const median = (times[Math.floor((n-1)/2)] + times[Math.floor(n/2)]) / 2
  ms[stage] = { median: +median.toFixed(2), p95: +times[Math.ceil(n*0.95)-1].toFixed(2) }
}
console.log(JSON.stringify({ status, samples: runs.length, warmups: 2, limits, ms, stats }, null, 2))
