import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test, { before } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkgDir = resolve(root, 'blood/scroll-bench')
const binary = resolve(root, 'dist/blood/scroll-bench')

const near = (actual, expected, epsilon = 0.01) =>
  assert.ok(typeof actual === 'number' && Math.abs(actual - expected) <= epsilon,
    `expected ${expected}, got ${actual}`)

before(() => {
  if (existsSync(binary)) return
  const built = spawnSync(process.execPath, [resolve(root, 'scripts/compile-blood.mjs'), 'scroll-bench'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 180000,
  })
  assert.equal(built.status, 0, built.stderr || built.stdout)
  assert.ok(existsSync(binary), 'native scroll-bench binary was not produced')
})

function run(args, { input, cwd = root } = {}) {
  return spawnSync(binary, args, {
    cwd,
    input,
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024,
  })
}

function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'blood-scroll-bench-'))
  try {
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const TRACE = [16, 16, 16, 16, 16, 16, 16, 16, 25, 60]
const BAD_TRACE = [16, 16, 40, 70, 16, 60, 16, 55]

test('native scroll-bench package is pure zero-unsafe Blood with a built binary', () => {
  assert.ok(existsSync(binary), 'run node scripts/compile-blood.mjs scroll-bench first')
  const info = statSync(binary)
  assert.ok(info.isFile() && info.size > 0, 'native binary must be non-empty')

  const pkg = readFileSync(resolve(pkgDir, 'package.blood'), 'utf8')
  assert.match(pkg, /name:\s*"scroll_bench\.main"/)
  assert.match(pkg, /entry:\s*"scroll_bench\.main"/)

  const main = readFileSync(resolve(pkgDir, 'src/main.blood'), 'utf8')
  const libTests = readFileSync(resolve(pkgDir, 'src/lib_tests.blood'), 'utf8')
  for (const source of [main, libTests]) {
    assert.doesNotMatch(source, /std\.Unsafe|\bUnsafe\b|extern\s+service|ld_flags/)
    assert.doesNotMatch(source, /\blet\s+mut\b/)
  }
  assert.match(main, /pub fn main\(\) -> u8/)
  assert.match(libTests, /^test "/m)
})

test('analyze JSON trace computes percentiles, jank, streaks, dropped frames, hitch rate and histogram', () => {
  const result = run(['analyze', '--json'], { input: JSON.stringify(TRACE) })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.equal(result.stderr, '')
  const data = JSON.parse(result.stdout)
  assert.equal(data.command, 'analyze')
  assert.equal(data.frames, 10)
  assert.equal(data.frameCount, 10)
  near(data.durationMs, 213, 0.001)
  near(data.fps, 1000 * 10 / 213, 0.01)
  near(data.minMs, 16, 0.001)
  near(data.meanMs, 21.3, 0.001)
  near(data.medianMs, 16, 0.001)
  near(data.p90Ms, 28.5, 0.001)
  near(data.p95Ms, 44.25, 0.001)
  near(data.p99Ms, 56.85, 0.001)
  near(data.maxMs, 60, 0.001)
  near(data.meanFrameMs, data.meanMs, 0.001)
  near(data.p95FrameMs, data.p95Ms, 0.001)
  near(data.maxFrameMs, data.maxMs, 0.001)
  assert.equal(data.budgetMs, 16.67)
  assert.equal(data.jankFrames, 2)
  assert.equal(data.longFrames, 1)
  assert.equal(data.droppedFrames, 3)
  assert.equal(data.longestJankStreak, 2)
  assert.equal(data.hitchCount, 1)
  near(data.hitchRate, 1000 / 213, 0.01)
  near(data.jankRatePct, 20, 0.001)
  near(data.smoothFramePct, 80, 0.001)
  assert.ok(data.smoothnessScore > 0 && data.smoothnessScore < 100)
  assert.equal(data.histogram.length, 6)
  assert.equal(data.histogram.reduce((sum, bin) => sum + bin.count, 0), 10)
  assert.equal(data.histogram[0].count, 8)
  assert.equal(data.histogram[1].count, 1)
  assert.equal(data.histogram[3].count, 1)
  assert.match(data.histogramText, /#/)
  assert.match(data.asciiHistogram, /<= 16\.67ms/)
})

test('analyze supports custom budgets and threshold boundaries', () => {
  const trace = [10, 20, 20, 10, 60, 10]
  const base = JSON.parse(run(['analyze', '--json'], { input: JSON.stringify(trace) }).stdout)
  assert.equal(base.jankFrames, 3)
  assert.equal(base.longFrames, 1)
  assert.equal(base.longestJankStreak, 2)

  const relaxed = JSON.parse(run(['analyze', '--json', '--budget-ms', '30'], {
    input: JSON.stringify(trace),
  }).stdout)
  assert.equal(relaxed.budgetMs, 30)
  assert.equal(relaxed.jankFrames, 1)
  assert.equal(relaxed.longestJankStreak, 1)
  assert.equal(relaxed.longFrames, 1)

  const equals = JSON.parse(run(['analyze', '--json', '--budget-ms=16.67'], {
    input: JSON.stringify([16.67, 16.68, 50, 50.01]),
  }).stdout)
  assert.equal(equals.jankFrames, 3) // strict > budget, 50 is not strictly > 50ms long frame
  assert.equal(equals.longFrames, 1)
})

test('analyze reads JSON files, NDJSON records, measure-scroll summaries and CSV', () => {
  withTemp(dir => {
    const jsonPath = join(dir, 'trace.json')
    writeFileSync(jsonPath, JSON.stringify({ frames: TRACE }))
    const jsonResult = run(['analyze', jsonPath, '--json'])
    assert.equal(jsonResult.status, 0, jsonResult.stderr)
    const jsonData = JSON.parse(jsonResult.stdout)
    assert.equal(jsonData.frames, 10)
    near(jsonData.p95Ms, 44.25, 0.001)

    const ndjsonPath = join(dir, 'trace.ndjson')
    writeFileSync(ndjsonPath, [
      JSON.stringify({ sample: 1, frames: [16, 16, 16], moves: 10, rate: 120 }),
      JSON.stringify({ sample: 2, frames: [25, 60] }),
      '',
    ].join('\n'))
    const ndjson = JSON.parse(run(['analyze', ndjsonPath, '--json']).stdout)
    assert.equal(ndjson.frames, 5)
    assert.equal(ndjson.jankFrames, 2)

    const summaryPath = join(dir, 'measure-scroll.ndjson')
    writeFileSync(summaryPath, [
      JSON.stringify({ sample: 1, moves: 50, rate: 120, frames: 10, elapsedMs: 500 }),
      JSON.stringify({ sample: 2, moves: 52, rate: 120, frames: 10, elapsedMs: 500 }),
      '',
    ].join('\n'))
    const summary = JSON.parse(run(['analyze', summaryPath, '--json']).stdout)
    assert.equal(summary.frames, 20)
    near(summary.durationMs, 1000, 0.001)
    near(summary.fps, 20, 0.001)
    near(summary.meanMs, 50, 0.001)

    const csvPath = join(dir, 'trace.csv')
    writeFileSync(csvPath, ['frame_ms,note', ...TRACE.map((value, i) => `${value},row${i}`), ''].join('\n'))
    const csv = JSON.parse(run(['analyze', csvPath, '--json']).stdout)
    assert.equal(csv.frames, 10)
    for (const key of ['fps', 'meanMs', 'medianMs', 'p90Ms', 'p95Ms', 'p99Ms', 'maxMs', 'hitchRate']) {
      near(csv[key], jsonData[key], 0.001)
    }
    assert.equal(csv.jankFrames, 2)
    assert.equal(csv.droppedFrames, 3)

    const headerless = JSON.parse(run(['analyze', '--json'], {
      input: TRACE.join('\n') + '\n',
    }).stdout)
    assert.equal(headerless.frames, 10)
    near(headerless.p95Ms, 44.25, 0.001)

    const perfCsv = join(dir, 'performance.csv')
    writeFileSync(perfCsv,
      'timestamp,app,device,runtime,fps,avgFrameMs,p50FrameMs,p95FrameMs,maxFrameMs,jankFrames,jank16Frames,jank33Frames,longFrames,droppedFrames,totalFrames,guestBytes,jsHeapBytes,history\r\n' +
      '2026-01-02T03:04:05.000Z,demo,iphone-15,ios,58.5,17.1,16.5,24.2,42,3,3,1,1,1,7,1024,2048,14|16|16.5|24|28|42\r\n')
    const perf = JSON.parse(run(['analyze', perfCsv, '--json']).stdout)
    assert.equal(perf.frames, 6)
    near(perf.minMs, 14, 0.001)
    near(perf.maxMs, 42, 0.001)
  })
})

test('analyze stdin keyword, text report, anomalies and error paths', () => {
  const stdinResult = run(['analyze', 'stdin'], { input: JSON.stringify(TRACE) })
  assert.equal(stdinResult.status, 0, stdinResult.stderr)
  assert.match(stdinResult.stdout, /Scroll trace analysis/)
  assert.match(stdinResult.stdout, /FPS:/)
  assert.match(stdinResult.stdout, /Jank frames: 2/)
  assert.match(stdinResult.stdout, /Histogram:/)
  assert.match(stdinResult.stdout, /#/)

  const dash = run(['analyze', '-', '--json'], { input: JSON.stringify(TRACE) })
  assert.equal(dash.status, 0, dash.stderr)
  assert.equal(JSON.parse(dash.stdout).frames, 10)

  const invalid = run(['analyze', '--json'], { input: 'not a trace at all\n' })
  assert.equal(invalid.status, 1)
  assert.match(invalid.stderr, /scroll-bench:/)

  const missing = run(['analyze', join(tmpdir(), 'does-not-exist-scroll-bench.json')])
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /not found/)

  const wrongBudget = run(['analyze', '--budget-ms', 'nope'], { input: '16\n' })
  assert.equal(wrongBudget.status, 1)
  assert.match(wrongBudget.stderr, /budget-ms/)

  const help = run(['analyze', '--help'])
  assert.equal(help.status, 0)
  assert.match(help.stdout, /scroll-bench analyze/)
})

test('compare reports latency deltas, speedups and regression alerts for slower candidate', () => {
  withTemp(dir => {
    const baselineJson = run(['analyze', '--json'], { input: JSON.stringify(TRACE) }).stdout
    const candidateJson = run(['analyze', '--json'], { input: JSON.stringify(BAD_TRACE) }).stdout
    const basePath = join(dir, 'baseline.json')
    const badPath = join(dir, 'candidate.json')
    writeFileSync(basePath, baselineJson)
    writeFileSync(badPath, candidateJson)

    const result = run(['compare', basePath, badPath, '--json'])
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.equal(result.stderr, '')
    const report = JSON.parse(result.stdout)
    assert.equal(report.command, 'compare')
    assert.equal(report.regressed, true)
    assert.ok(report.regressionCount >= 4)
    assert.ok(report.regressions.some(item => item.metric === 'p95Ms'))
    assert.ok(report.regressions.some(item => item.metric === 'fps'))
    assert.ok(report.regressions.some(item => item.metric === 'jankFrames'))

    const p95 = report.metrics.p95Ms
    near(p95.baseline, 44.25, 0.01)
    assert.ok(p95.candidate > p95.baseline)
    near(p95.deltaMs, p95.candidate - p95.baseline, 0.01)
    assert.ok(p95.deltaPct > 0)
    assert.ok(p95.speedup < 1)
    assert.ok(p95.ratio > 1)
    assert.equal(p95.regressed, true)
    near(report.deltas.p95Ms, p95.delta, 0.01)
    near(report.speedups.p95Ms, p95.speedup, 0.01)

    const fps = report.metrics.fps
    assert.ok(fps.delta < 0)
    assert.ok(fps.speedup < 1)
    assert.equal(fps.regressed, true)

    const jank = report.metrics.jankFrames
    assert.ok(jank.candidate > jank.baseline)
    assert.equal(jank.regressed, true)
    assert.equal(jank.deltaFrames, jank.candidate - jank.baseline)

    const text = run(['compare', basePath, badPath])
    assert.equal(text.status, 0, text.stderr)
    assert.match(text.stdout, /Scroll bench comparison: REGRESSION/)
    assert.match(text.stdout, /Regression alerts:/)
    assert.match(text.stdout, /p95Ms/)

    const gated = run(['compare', basePath, badPath, '--fail-on-regression'])
    assert.equal(gated.status, 1)
  })
})

test('compare flags improvements and honors regression thresholds', () => {
  withTemp(dir => {
    const base = {
      fps: 60, minMs: 15.5, meanMs: 16.7, medianMs: 16.6, p90Ms: 16.9, p95Ms: 17,
      p99Ms: 17.5, maxMs: 18, jankFrames: 0, longFrames: 0, droppedFrames: 0,
      longestJankStreak: 0, hitchRate: 0, smoothnessScore: 100,
    }
    const improved = {
      fps: 120, minMs: 8, meanMs: 8.3, medianMs: 8.2, p90Ms: 8.6, p95Ms: 8.8,
      p99Ms: 9, maxMs: 9.2, jankFrames: 0, longFrames: 0, droppedFrames: 0,
      longestJankStreak: 0, hitchRate: 0, smoothnessScore: 100,
    }
    const slight = { ...base, p95Ms: 17.5 }
    const basePath = join(dir, 'base.json')
    const improvedPath = join(dir, 'improved.json')
    const slightPath = join(dir, 'slight.json')
    writeFileSync(basePath, JSON.stringify(base))
    writeFileSync(improvedPath, JSON.stringify(improved))
    writeFileSync(slightPath, JSON.stringify(slight))

    const better = JSON.parse(run(['compare', basePath, improvedPath, '--json']).stdout)
    assert.equal(better.regressed, false)
    assert.equal(better.regressionCount, 0)
    assert.ok(better.improvementCount >= 7)
    assert.equal(better.metrics.fps.improved, true)
    near(better.metrics.fps.speedup, 2, 0.01)
    assert.equal(better.metrics.p95Ms.improved, true)
    near(better.metrics.p95Ms.speedup, 17 / 8.8, 0.01)
    near(better.metrics.p95Ms.deltaMs, 8.8 - 17, 0.01)
    assert.equal(better.metrics.p95Ms.status, 'improvement')

    const strict = JSON.parse(run(['compare', basePath, slightPath, '--json']).stdout)
    assert.equal(strict.regressed, true) // default threshold is 0%: any slowdown alerts
    assert.equal(strict.metrics.p95Ms.regressed, true)

    const tolerant = JSON.parse(run(['compare', basePath, slightPath, '--json', '--threshold', '5']).stdout)
    assert.equal(tolerant.regressed, false)
    assert.equal(tolerant.metrics.p95Ms.regressed, false)
    assert.equal(tolerant.metrics.p95Ms.status, 'unchanged')

    const text = run(['compare', basePath, improvedPath])
    assert.match(text.stdout, /IMPROVEMENT/)
  })
})

test('compare rejects missing metrics, missing files and bad arguments', () => {
  withTemp(dir => {
    const empty = join(dir, 'empty.json')
    const base = join(dir, 'base.json')
    writeFileSync(empty, '{}')
    writeFileSync(base, JSON.stringify({ fps: 60 }))
    const noMetrics = run(['compare', empty, base, '--json'])
    assert.equal(noMetrics.status, 1)
    assert.match(noMetrics.stderr, /baseline/)

    const noMetrics2 = run(['compare', base, empty, '--json'])
    assert.equal(noMetrics2.status, 1)
    assert.match(noMetrics2.stderr, /candidate/)

    const missing = run(['compare', base, join(dir, 'missing.json')])
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /not found/)

    const usage = run(['compare', base])
    assert.equal(usage.status, 1)
    assert.match(usage.stderr, /requires/)
  })
})
