// Wave 6 pure-Blood code-diff-core engine tests.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeCodeDiff from '../runtime/wasm/code-diff-core.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = resolve(root, 'blood/code-diff-core')
const core = makeCodeDiff({})
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const generatedPath = resolve(root, 'runtime/wasm/code-diff-core.mjs')
const generated = readFileSync(generatedPath, 'utf8')

const parse = (fn, ...args) => JSON.parse(fn(...args))

function splitLines(text) {
  if (text === '') return []
  const out = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') {
      out.push({ text: text.slice(start, i), hasNewline: true })
      start = i + 1
    }
  }
  if (start < text.length) out.push({ text: text.slice(start), hasNewline: false })
  return out
}

function lcsLength(a, b) {
  const rows = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1))
  const same = (x, y) => x.text === y.text && x.hasNewline === y.hasNewline
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      rows[i][j] = same(a[i - 1], b[j - 1])
        ? rows[i - 1][j - 1] + 1
        : Math.max(rows[i - 1][j], rows[i][j - 1])
    }
  }
  return rows[a.length][b.length]
}

function modifiedSource(text) {
  assert.ok(text.length > 200, 'real source fixture should be non-trivial')
  const trailing = text.endsWith('\n')
  const lines = text.split('\n')
  if (trailing) lines.pop()
  const top = Math.min(2, lines.length)
  lines.splice(top, 0, '// code-diff-core inserted line', '// second inserted line')
  const middle = Math.floor(lines.length / 2)
  lines[middle] = '// replaced middle line'
  const collapse = Math.min(lines.length - 3, middle + 5)
  lines.splice(collapse, 2, '// collapsed deletion pair')
  lines.push('// appended tail line')
  return lines.join('\n') + (trailing ? '\n' : '')
}

test('code-diff-core is a pure zero-unsafe zero-import Blood Wasm engine', t => {
  for (const file of ['package.blood', 'abi.json', 'src/lib.blood', 'src/lib_tests.blood']) {
    assert.ok(existsSync(resolve(pkg, file)), `missing ${file}`)
  }
  assert.match(manifest, /name:\s*"code-diff-core"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  const combined = source + '\n' + nativeTests
  assert.doesNotMatch(combined, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b|\bneeds\s*\{/)
  assert.equal(abi.name, 'code-diff-core')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.scratchBytes >= 1024 * 1024)
  assert.ok(abi.outBytes >= 1024 * 1024)

  const exported = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(exported.length, abi.exports.length)
  assert.equal(exported.length, 11)
  for (const name of exported) {
    assert.ok(abi.exports.some(spec => spec.name === name), `ABI missing ${name}`)
  }
  for (const name of [
    'line_diff', 'line_ops', 'unified_diff', 'apply_patch',
    'detect_conflicts', 'has_conflicts', 'conflict_count',
    'normalize_line_endings', 'trim_trailing_whitespace',
    'normalize_indentation', 'normalize_whitespace',
  ]) {
    assert.ok(exported.includes(name), `missing engine export ${name}`)
  }
  const nativeCount = (nativeTests.match(/^test "/gm) ?? []).length
  assert.ok(nativeCount >= 10, `expected at least 10 native tests, got ${nativeCount}`)

  assert.match(generated, /^\/\/ Generated from blood\/code-diff-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)[1]
  const binary = Buffer.from(encoded, 'base64')
  const module = new WebAssembly.Module(binary)
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
  assert.equal(core.blood, true)
  assert.ok(core.raw && typeof core.raw === 'object')
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing Wasm export ${spec.name}`)
  }
  t.diagnostic(`code-diff-core.wasm ${binary.length} bytes, ${abi.exports.length} exports, ${nativeCount} native tests`)
})

test('line diff reports counts, hunk descriptors and line operations', () => {
  const oldText = 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\n'
  const newText = 'l1\nl2x\nl3\nl4\nl5\nl6\nl7\nl8x\n'
  assert.equal(
    core.line_diff(oldText, newText, 1),
    '{"added":2,"removed":2,"unchanged":6,"changed":true,"hunks":[{"oldStart":1,"oldLines":3,"newStart":1,"newLines":3,"added":1,"removed":1},{"oldStart":7,"oldLines":2,"newStart":7,"newLines":2,"added":1,"removed":1}]}',
  )
  assert.equal(
    core.line_diff(oldText, newText, 3),
    '{"added":2,"removed":2,"unchanged":6,"changed":true,"hunks":[{"oldStart":1,"oldLines":8,"newStart":1,"newLines":8,"added":2,"removed":2}]}',
  )
  assert.equal(
    core.line_ops(oldText, newText),
    '{"ops":[{"t":"=","old":1,"new":1},{"t":"-","old":2},{"t":"+","new":2},{"t":"=","old":3,"new":3},{"t":"=","old":4,"new":4},{"t":"=","old":5,"new":5},{"t":"=","old":6,"new":6},{"t":"=","old":7,"new":7},{"t":"-","old":8},{"t":"+","new":8}]}',
  )

  assert.deepEqual(parse(core.line_diff, 'same\nlines\n', 'same\nlines\n', 3), {
    added: 0, removed: 0, unchanged: 2, changed: false, hunks: [],
  })
  assert.deepEqual(parse(core.line_diff, '', 'one\ntwo\n', 3), {
    added: 2,
    removed: 0,
    unchanged: 0,
    changed: true,
    hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 2, added: 2, removed: 0 }],
  })
  assert.deepEqual(parse(core.line_diff, 'one\ntwo\n', '', 3), {
    added: 0,
    removed: 2,
    unchanged: 0,
    changed: true,
    hunks: [{ oldStart: 1, oldLines: 2, newStart: 0, newLines: 0, added: 0, removed: 2 }],
  })
  assert.deepEqual(parse(core.line_diff, '', '', 3), {
    added: 0, removed: 0, unchanged: 0, changed: false, hunks: [],
  })

  // A trailing-newline difference marks the final line as changed so patches round-trip.
  const nlStats = parse(core.line_diff, 'alpha\nbeta', 'alpha\nbeta\n', 1)
  assert.equal(nlStats.changed, true)
  assert.equal(nlStats.added, 1)
  assert.equal(nlStats.removed, 1)
  assert.equal(nlStats.unchanged, 1)
})

test('unified diff formats headers, context and zero-range hunks', () => {
  assert.equal(
    core.unified_diff('a\nb\nc\n', 'a\nB\nc\n', 1, 'a', 'b'),
    '--- a\n+++ b\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n',
  )
  assert.equal(
    core.unified_diff('a\nb\nc\n', 'a\nB\nc\n', 0, 'a', 'b'),
    '--- a\n+++ b\n@@ -2,1 +2,1 @@\n-b\n+B\n',
  )
  assert.equal(
    core.unified_diff('a\nc\n', 'a\nb\nc\n', 0, '', ''),
    '--- a\n+++ b\n@@ -1,0 +2,1 @@\n+b\n',
  )
  assert.equal(
    core.unified_diff('a\nb\nc\n', 'c\n', 0, 'old.txt', 'new.txt'),
    '--- old.txt\n+++ new.txt\n@@ -1,2 +0,0 @@\n-a\n-b\n',
  )
  assert.equal(core.unified_diff('same\n', 'same\n', 3, 'a', 'b'), '')
  assert.equal(
    core.unified_diff('one\ntwo', 'one\nTWO', 1, 'a', 'b'),
    '--- a\n+++ b\n@@ -1,2 +1,2 @@\n one\n-two\n\\ No newline at end of file\n+TWO\n\\ No newline at end of file\n',
  )
})

test('diff -> unified patch -> apply round-trips real repository source files', () => {
  const fixtures = [
    'blood/code-diff-core/src/lib.blood',
    'runtime/blood-host.mjs',
    'scripts/compile-blood.mjs',
    'tests/blood-w5-compare.test.mjs',
  ]
  for (const rel of fixtures) {
    const oldText = readFileSync(resolve(root, rel), 'utf8')
    const newText = modifiedSource(oldText)
    assert.notEqual(newText, oldText, `${rel} mutation`)
    let sawMultiHunk = false
    for (const context of [0, 1, 3, 5]) {
      const patch = core.unified_diff(oldText, newText, context, `a/${rel}`, `b/${rel}`)
      assert.ok(patch.startsWith(`--- a/${rel}\n+++ b/${rel}\n`), `${rel} header`)
      const hunkHeaders = patch.match(/^@@ -\d+,\d+ \+\d+,\d+ @@$/gm) ?? []
      assert.ok(hunkHeaders.length >= 1, `${rel} hunk header`)
      if (context === 1 && hunkHeaders.length >= 2) sawMultiHunk = true
      const result = parse(core.apply_patch, oldText, patch)
      assert.equal(result.ok, true, `${rel} ctx=${context} apply: ${result.error ?? ''}`)
      assert.equal(result.text, newText, `${rel} ctx=${context} round-trip`)
      const stats = parse(core.line_diff, oldText, newText, context)
      assert.equal(stats.changed, true, `${rel} changed`)
      assert.ok(stats.added > 0 && stats.removed > 0, `${rel} counts`)
    }
    assert.ok(sawMultiHunk, `${rel} should produce a multi-hunk patch at context 1`)
  }
})

test('patch application handles CRLF, no-newline files and empty patches', () => {
  const crlfOld = 'alpha\r\nbeta\r\ngamma\r\n'
  const crlfNew = 'alpha\r\nBETA\r\ngamma\r\ndelta\r\n'
  const crlfPatch = core.unified_diff(crlfOld, crlfNew, 1, 'a', 'b')
  assert.ok(crlfPatch.includes('-beta\r\n+BETA\r\n'))
  const crlfResult = parse(core.apply_patch, crlfOld, crlfPatch)
  assert.deepEqual(crlfResult, { ok: true, text: crlfNew })

  const realRel = 'blood/code-diff-core/src/lib.blood'
  const real = readFileSync(resolve(root, realRel), 'utf8')
  const noNlOld = real.replace(/\n+$/, '')
  const noNlNew = modifiedSource(noNlOld).replace(/\n+$/, '')
  for (const [oldText, newText] of [[real, noNlOld], [noNlOld, real], [noNlOld, noNlNew]]) {
    const patch = core.unified_diff(oldText, newText, 2, 'a', 'b')
    assert.ok(patch.includes('\\ No newline at end of file'))
    const result = parse(core.apply_patch, oldText, patch)
    assert.equal(result.ok, true)
    assert.equal(result.text, newText)
  }
  const singlePatch = core.unified_diff('single', 'single\n', 0, 'a', 'b')
  assert.equal(singlePatch, '--- a\n+++ b\n@@ -1,1 +1,1 @@\n-single\n\\ No newline at end of file\n+single\n')
  assert.equal(parse(core.apply_patch, 'single', singlePatch).ok, true)

  assert.deepEqual(parse(core.apply_patch, 'base\n', ''), { ok: true, text: 'base\n' })
  assert.deepEqual(parse(core.apply_patch, 'base\n', '--- a\n+++ b\n'), { ok: true, text: 'base\n' })
  assert.deepEqual(parse(core.apply_patch, '', '--- a\n+++ b\n@@ -0,0 +1,1 @@\n+created\n'), {
    ok: true, text: 'created\n',
  })
  assert.deepEqual(parse(core.apply_patch, 'removed\n', '--- a\n+++ b\n@@ -1,1 +0,0 @@\n-removed\n'), {
    ok: true, text: '',
  })
})

test('patch application rejects mismatched hunks and malformed patches cleanly', () => {
  const rel = 'runtime/blood-host.mjs'
  const oldText = readFileSync(resolve(root, rel), 'utf8')
  const newText = modifiedSource(oldText)
  const patch = core.unified_diff(oldText, newText, 3, 'a', 'b')
  assert.ok(patch.length > 0)

  const corruptedLines = oldText.split('\n')
  corruptedLines[0] = `${corruptedLines[0]} // corrupted base context`
  const corrupted = corruptedLines.join('\n')
  const mismatch = parse(core.apply_patch, corrupted, patch)
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.error, 'context_mismatch')
  assert.equal(mismatch.hunk, 1)
  assert.ok(mismatch.line >= 1)

  const wrongLinePatch = patch.replace(/^ ([^\n]*)$/m, ' corrupted context line')
  const mismatch2 = parse(core.apply_patch, oldText, wrongLinePatch)
  assert.equal(mismatch2.ok, false)
  assert.equal(mismatch2.error, 'context_mismatch')

  const countPatch = patch.replace(/^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/m,
    (_, a, b, c, d) => `@@ -${a},${Number(b) + 1} +${c},${d} @@`)
  assert.equal(parse(core.apply_patch, oldText, countPatch).error, 'count_mismatch')

  const badHeader = patch.replace(/^@@ -/m, '@@ -x')
  assert.equal(parse(core.apply_patch, oldText, badHeader).error, 'bad_header')

  const malformed = patch.replace(/^ /m, '!')
  assert.equal(parse(core.apply_patch, oldText, malformed).error, 'malformed_hunk')

  const range = parse(core.apply_patch, 'alpha\nbeta\n',
    '--- a\n+++ b\n@@ -99,1 +99,1 @@\n-alpha\n+ALPHA\n')
  assert.equal(range.ok, false)
  assert.equal(range.error, 'hunk_out_of_range')

  const reversed = parse(core.apply_patch, 'a\nb\nc\nd\n',
    '--- a\n+++ b\n@@ -3,1 +3,1 @@\n-c\n+C\n@@ -1,1 +1,1 @@\n-a\n+A\n')
  assert.equal(reversed.ok, false)
  assert.equal(reversed.error, 'hunk_out_of_order')

  const garbage = parse(core.apply_patch, 'a\n', 'not a unified diff\n')
  assert.equal(garbage.ok, false)
  assert.equal(garbage.error, 'malformed_patch')

  const missingMarker = parse(core.apply_patch, 'a\n',
    '--- a\n+++ b\n@@ -1,1 +1,1 @@\n-a\n\\ No newline at end of file\n+b\n')
  assert.equal(missingMarker.ok, false)
  assert.equal(missingMarker.error, 'context_mismatch')
})

test('conflict detector finds Git conflict markers and ignores marker-like lines', () => {
  const merged = 'line1\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> branch\nline7\n'
  assert.equal(core.has_conflicts(merged), true)
  assert.equal(core.conflict_count(merged), 1)
  assert.equal(
    core.detect_conflicts(merged),
    '{"conflicts":1,"complete":1,"malformed":0,"unclosed":0,"markerCount":3,"markers":[{"kind":"start","line":2},{"kind":"separator","line":4},{"kind":"end","line":6}]}',
  )

  const clean = 'normal text\n====== six equals is not a marker\n<<<<<<<< eight is not a marker\n>>>>>>>> neither is this\n'
  assert.equal(core.has_conflicts(clean), false)
  assert.equal(core.conflict_count(clean), 0)
  assert.deepEqual(parse(core.detect_conflicts, clean), {
    conflicts: 0, complete: 0, malformed: 0, unclosed: 0, markerCount: 0, markers: [],
  })

  const realSource = readFileSync(resolve(root, 'blood/code-diff-core/src/lib.blood'), 'utf8')
  assert.equal(core.has_conflicts(realSource), false)

  const two = '<<<<<<< one\na\n=======\nb\n>>>>>>> one\nmid\n<<<<<<< two\nc\n=======\nd\n>>>>>>> two\n'
  assert.equal(core.conflict_count(two), 2)
  const twoReport = parse(core.detect_conflicts, two)
  assert.equal(twoReport.conflicts, 2)
  assert.equal(twoReport.complete, 2)
  assert.equal(twoReport.markerCount, 6)
  assert.equal(twoReport.markers[0].kind, 'start')
  assert.equal(twoReport.markers[5].kind, 'end')

  const crlf = parse(core.detect_conflicts, '<<<<<<< HEAD\r\nours\r\n=======\r\ntheirs\r\n>>>>>>> x\r\n')
  assert.equal(crlf.conflicts, 1)
  assert.equal(crlf.complete, 1)
  assert.equal(crlf.markerCount, 3)

  const unclosed = parse(core.detect_conflicts, '<<<<<<< HEAD\nours\n')
  assert.equal(unclosed.unclosed, 1)
  assert.equal(unclosed.complete, 0)
  assert.equal(core.has_conflicts('<<<<<<< HEAD\nours\n'), true)

  const stray = parse(core.detect_conflicts, '=======\n>>>>>>> branch\n')
  assert.equal(stray.conflicts, 0)
  assert.equal(stray.malformed, 2)
  assert.equal(stray.markerCount, 2)
  assert.equal(core.has_conflicts('=======\n>>>>>>> branch\n'), true)
  assert.equal(core.conflict_count('=======\n>>>>>>> branch\n'), 0)
})

test('whitespace normalizers handle line endings, trailing blanks and indentation', () => {
  assert.equal(core.normalize_line_endings('one\r\ntwo\rthree\nfour\r\n'), 'one\ntwo\nthree\nfour\n')
  assert.equal(core.normalize_line_endings('plain\n'), 'plain\n')
  assert.equal(core.normalize_line_endings(''), '')
  const crlfOnce = core.normalize_line_endings('a\r\nb\rc\r\n')
  assert.equal(core.normalize_line_endings(crlfOnce), crlfOnce)

  assert.equal(core.trim_trailing_whitespace('a  \n b\t\n  \t \n'), 'a\n b\n\n')
  assert.equal(core.trim_trailing_whitespace('one  \r\ntwo\t\r\nthree  '), 'one\r\ntwo\r\nthree')
  assert.equal(core.trim_trailing_whitespace('   '), '')
  assert.equal(core.trim_trailing_whitespace('keep  inner  spaces  \n'), 'keep  inner  spaces\n')

  assert.equal(core.normalize_indentation('\tone\n  \ttwo\n    \tthree\n', 4),
    '    one\n    two\n        three\n')
  assert.equal(core.normalize_indentation('\tx\n', 2), '  x\n')
  assert.equal(core.normalize_indentation('\tx\n', 0), '    x\n')
  assert.equal(core.normalize_indentation('a\tb\tc\n', 4), 'a\tb\tc\n')
  assert.equal(core.normalize_indentation('no newline\n\tend', 4), 'no newline\n    end')

  const raw = 'a  \r\n\tb\t\r\n  \tc  \r\n'
  assert.equal(core.normalize_whitespace(raw, 7, 4), 'a\n    b\n    c\n')
  assert.equal(core.normalize_whitespace(raw, 1, 4), 'a  \n\tb\t\n  \tc  \n')
  assert.equal(core.normalize_whitespace(raw, 2, 4), 'a\r\n\tb\r\n  \tc\r\n')
  assert.equal(core.normalize_whitespace('\tx\n', 4, 4), '    x\n')
  assert.equal(core.normalize_whitespace('plain\n', 0, 4), 'plain\n')
  const normalized = core.normalize_whitespace(raw, 7, 4)
  assert.equal(core.normalize_whitespace(normalized, 7, 4), normalized)

  const real = readFileSync(resolve(root, 'scripts/compile-blood.mjs'), 'utf8')
  assert.equal(core.normalize_line_endings(real.replace(/\n/g, '\r\n')), real)
  assert.equal(core.normalize_whitespace(real.replace(/\n/g, '\r\n'), 1, 4), real)
  const stats = parse(core.line_diff, core.normalize_whitespace(raw, 7, 4),
    core.normalize_whitespace(raw, 7, 4), 3)
  assert.equal(stats.changed, false)
})

test('random line files satisfy minimal diff and patch round-trip invariants', () => {
  const alphabet = ['a', 'b', 'c', 'd', 'e', 'f', 'x', '', '// comment', '  indented', '\tTabbed']
  let seed = 0x5eed1234
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed
  }
  for (let trial = 0; trial < 150; trial++) {
    const oldLines = []
    const newLines = []
    const oldCount = next() % 18
    const newCount = next() % 18
    for (let i = 0; i < oldCount; i++) oldLines.push(alphabet[next() % alphabet.length])
    for (let i = 0; i < newCount; i++) newLines.push(alphabet[next() % alphabet.length])
    const oldText = oldCount === 0 ? '' : oldLines.join('\n') + (next() % 4 === 0 ? '' : '\n')
    const newText = newCount === 0 ? '' : newLines.join('\n') + (next() % 4 === 0 ? '' : '\n')

    const expected = splitLines(oldText).length + splitLines(newText).length -
      2 * lcsLength(splitLines(oldText), splitLines(newText))
    const stats = parse(core.line_diff, oldText, newText, 3)
    assert.equal(stats.added + stats.removed, expected, `trial ${trial} minimal edit script`)
    assert.equal(stats.unchanged, lcsLength(splitLines(oldText), splitLines(newText)))

    for (const context of [0, 1, 3]) {
      const patch = core.unified_diff(oldText, newText, context, 'a', 'b')
      const applied = parse(core.apply_patch, oldText, patch)
      assert.equal(applied.ok, true, `trial ${trial} ctx=${context} apply`)
      assert.equal(applied.text, newText, `trial ${trial} ctx=${context} round-trip`)
    }
  }
})
