import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { createContext, runInContext } from 'node:vm'
import { buildSync } from 'esbuild'
import makeStudioPagesEditor from '../runtime/wasm/studio-pages-editor.mjs'
import { maxScript, maxSteps, parseSteps, STEP_COMMANDS, stepFor } from '../studio/pages/steps.mjs'

const root = resolve(import.meta.dirname, '..')
const pkg = resolve(root, 'blood/studio-pages-editor')
const generatedPath = resolve(root, 'runtime/wasm/studio-pages-editor.mjs')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const generated = readFileSync(generatedPath, 'utf8')
const stepsSource = readFileSync(resolve(root, 'studio/pages/steps.mjs'), 'utf8')
const editorSource = readFileSync(resolve(root, 'studio/pages/editor.ts'), 'utf8')
const core = makeStudioPagesEditor({})

const expectedCommands = [
  ['tap', 'tap "Label" | tap 0.5 0.8', 'tap ""', 'Tap a unique control or normalized point.'],
  ['longpress', 'longpress "Label" | longpress 0.5 0.5', 'longpress ""', 'Press and hold a control or point.'],
  ['expect', 'expect "Text"', 'expect ""', 'Wait up to 4s for text or control.'],
  ['expect-absent', 'expect-absent "Text"', 'expect-absent ""', 'Wait up to 4s for text or control to disappear.'],
  ['type', 'type "Text"', 'type ""', 'Enter text into a focused field.'],
  ['swipe', 'swipe 0.5 0.8 0.5 0.2', 'swipe 0.5 0.8 0.5 0.2', 'Drag between two normalized points.'],
  ['wait', 'wait 300', 'wait 300', 'Pause 0 to 5,000 milliseconds.'],
  ['rotate', 'rotate [portrait|landscape]', 'rotate', 'Toggle or set device orientation.'],
  ['fold', 'fold [open|closed|0-180]', 'fold', 'Toggle a foldable display or set hinge angle.'],
  ['appearance', 'appearance light|dark|system', 'appearance dark', 'Switch simulated device appearance.'],
  ['shake', 'shake', 'shake', 'Trigger device shake gesture.'],
  ['location', 'location 37.7749,-122.4194', 'location 37.7749,-122.4194', 'Set simulated GPS latitude,longitude.'],
  ['key', 'key Back|Enter|Escape|VolumeUp', 'key Back', 'Send a hardware or navigation key.'],
  ['back', 'back', 'back', 'Go back on Android.'],
  ['restart', 'restart', 'restart', 'Relaunch the guest app.'],
]

test('studio-pages-editor is a pure zero-unsafe zero-import Wasm Blood package', () => {
  for (const file of ['package.blood', 'abi.json', 'src/lib.blood', 'src/lib_tests.blood']) {
    assert.ok(existsSync(resolve(pkg, file)), file)
  }
  assert.match(manifest, /name:\s*"studio-pages-editor"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  for (const text of [source, nativeTests]) {
    assert.doesNotMatch(text, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|needs\s*\{/)
  }
  assert.equal(abi.name, 'studio-pages-editor')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  const sourceExports = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(new Set(sourceExports).size, sourceExports.length)
  assert.equal(abi.exports.length, sourceExports.length)
  assert.ok(abi.exports.length >= 30)
  const declared = new Set(abi.exports.map(spec => spec.name))
  for (const name of sourceExports) assert.ok(declared.has(name), name)

  assert.ok((nativeTests.match(/^test "/gm) ?? []).length >= 8)
  assert.match(generated, /^\/\/ Generated from blood\/studio-pages-editor\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded)
  const binary = Buffer.from(encoded[1], 'base64')
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  const wasmExports = new Set(WebAssembly.Module.exports(module).map(item => item.name))
  for (const spec of abi.exports) assert.ok(wasmExports.has(spec.wasm ?? spec.name), spec.name)
  assert.equal(core.blood, true)
  assert.ok(core.raw && typeof core.raw === 'object')
  for (const spec of abi.exports) assert.equal(typeof core[spec.name], 'function', spec.name)
})

test('step catalog metadata, limits and guide formatting match Studio', () => {
  assert.equal(core.max_script(), 16384)
  assert.equal(core.max_steps(), 80)
  assert.equal(core.step_count(), 15)
  assert.equal(maxScript, 16384)
  assert.equal(maxSteps, 80)
  assert.deepEqual(STEP_COMMANDS.map(item => [
    item.command, item.syntax, item.insert, item.description,
  ]), expectedCommands)
  for (const item of STEP_COMMANDS) {
    assert.equal(Object.isFrozen(item), true)
    assert.equal(core.step_command_known(item.command), true)
    assert.equal(core.step_command_index(item.command), expectedCommands.findIndex(row => row[0] === item.command))
  }
  assert.equal(core.step_command_known('missing'), false)
  assert.equal(core.step_command_index('missing'), -1)
  assert.deepEqual(JSON.parse(core.step_commands_json()), STEP_COMMANDS)

  assert.equal(core.step_display('type', 'type "secret"'), 'type ••••')
  assert.equal(core.step_display('tap', 'tap "Go"'), 'tap "Go"')
  assert.equal(core.step_for_label('Hold item', 1), 'tap "Hold item"')
  assert.equal(core.step_for_label('Hold item', 2), '')
  assert.equal(core.step_for_label('   ', 1), '')
  assert.equal(core.step_for('Hold item', 1, 40, 25, 20, 50, 100, 200), 'tap "Hold item"')
  assert.equal(core.step_for('Hold item', 2, 40, 25, 20, 50, 100, 200), 'tap 0.5 0.25')
  assert.equal(core.tap_point(25, 10, 50, 10, 100, 100), 'tap 0.5 0.15')
  assert.equal(core.tap_point(-90, 190, 0, 0, 100, 100), 'tap 0 1')

  const control = { label: 'Text "Here"\nrestart', x: 40, y: 25, width: 20, height: 50 }
  const line = stepFor(control, [control], 100, 200)
  assert.equal(line, 'tap "Text \\"Here\\"\\nrestart"')
  const parsed = parseSteps(line)
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].value, control.label)
  assert.equal(stepFor(control, [control, control], 100, 200), 'tap 0.5 0.25')
  assert.equal(stepFor({ x: 10, y: 20, width: 10, height: 20 }, [], 100, 200), 'tap 0.15 0.15')
})

test('parseSteps validates declarative commands with exact errors and numbers', () => {
  const script = [
    '# demo',
    'tap "Add one"',
    'type "a\\nb"',
    'swipe .2 .9 1 0',
    'wait 50',
    'rotate',
    'fold',
    'back',
    'restart',
    'expect "✓"',
    'rotate Landscape',
    'fold 125.5',
    'appearance System',
    'location -33.8688, 151.2093',
    'key Enter',
    'longpress "Hold me"',
    'longpress 0.5 0.75',
    'expect-absent "Loading…"',
    'fold open',
    'fold closed',
    'location 37.7749,-122.4194',
  ].join('\n')
  const steps = parseSteps(script)
  assert.equal(steps.length, 20)
  assert.deepEqual(steps.map(step => [
    step.line, step.command, step.value, step.numbers,
  ]), [
    [2, 'tap', 'Add one', []],
    [3, 'type', 'a\nb', []],
    [4, 'swipe', '', [0.2, 0.9, 1, 0]],
    [5, 'wait', '', [50]],
    [6, 'rotate', '', []],
    [7, 'fold', '', []],
    [8, 'back', '', []],
    [9, 'restart', '', []],
    [10, 'expect', '✓', []],
    [11, 'rotate', 'landscape', []],
    [12, 'fold', 'angle', [125.5]],
    [13, 'appearance', 'system', []],
    [14, 'location', '', [-33.8688, 151.2093]],
    [15, 'key', 'Enter', []],
    [16, 'longpress', 'Hold me', []],
    [17, 'longpress', '', [0.5, 0.75]],
    [18, 'expect-absent', 'Loading…', []],
    [19, 'fold', 'open', []],
    [20, 'fold', 'closed', []],
    [21, 'location', '', [37.7749, -122.4194]],
  ])
  assert.equal(steps[2].text, 'swipe .2 .9 1 0')
  assert.deepEqual(JSON.parse(core.parse_steps_json(script)), { ok: true, steps })
  assert.deepEqual(JSON.parse(core.parse_steps(script)), steps)
  assert.equal(core.parse_steps_error(script), '')
  assert.equal(core.steps_valid(script), true)
  assert.throws(() => parseSteps(42), /Use at most 16,384 characters\./)

  const escaped = 'tap "Quote \\" and \\\\ slash\\n\\t\\u2603 \\uD83D\\uDE00"'
  const escapedSteps = parseSteps(escaped)
  assert.equal(escapedSteps[0].value, 'Quote " and \\ slash\n\t☃ 😀')
  const odd = parseSteps('tap .5 .5\ntap 1.0 0\nfold 180\nlocation -.5, .25\nwait 0000\nrotate portrait\nfold OPEN\nappearance LIGHT')
  assert.deepEqual(odd.map(step => step.numbers), [[0.5, 0.5], [1, 0], [180], [-0.5, 0.25], [0], [], [], []])
  assert.deepEqual(odd.slice(5).map(step => step.value), ['portrait', 'open', 'light'])

  const cases = [
    ['', 'Add a step or choose an example.'],
    ['# only comment\n\n', 'Add a step or choose an example.'],
    ['tap "ok"\nstart()', 'Line 2 · Unknown command. See the step reference.'],
    ['wait -1', 'Line 1 · Wait accepts 0 to 5,000 milliseconds.'],
    ['wait 5001', 'Line 1 · Wait accepts 0 to 5,000 milliseconds.'],
    ['tap -1 0', 'Line 1 · Use 2 coordinates from 0 to 1.'],
    ['tap .5 1.01', 'Line 1 · Use 2 coordinates from 0 to 1.'],
    ['swipe 1 0 0', 'Line 1 · Use 4 coordinates from 0 to 1.'],
    ['tap "ok" extra', 'Line 1 · Use double quotes around the text.'],
    ['expect 123', 'Line 1 · Use double quotes around the text.'],
    ['tap ""', 'Line 1 · Enter text in double quotes.'],
    ['longpress "   "', 'Line 1 · Enter text in double quotes.'],
    ['rotate upside-down', 'Line 1 · Use “rotate”, “rotate portrait” or “rotate landscape”.'],
    ['fold 181', 'Line 1 · Use “fold”, “fold open”, “fold closed” or an angle from 0 to 180.'],
    ['fold half', 'Line 1 · Use “fold”, “fold open”, “fold closed” or an angle from 0 to 180.'],
    ['appearance auto', 'Line 1 · Use “appearance light”, “appearance dark” or “appearance system”.'],
    ['shake hard', 'Line 1 · Use “shake” on its own.'],
    ['location 37.7749', 'Line 1 · Use “location <lat>,<lon>”.'],
    ['location abc,def', 'Line 1 · Use numeric latitude and longitude.'],
    ['location 91,0', 'Line 1 · Latitude must be -90 to 90 and longitude -180 to 180.'],
    ['location 0,-181', 'Line 1 · Latitude must be -90 to 90 and longitude -180 to 180.'],
    ['key Back Extra', 'Line 1 · Use a single key name such as Back, Enter, Escape or VolumeUp.'],
    ['expect "bad\\qescape"', 'Line 1 · Use double quotes around the text.'],
    ['expect "unterminated', 'Line 1 · Use double quotes around the text.'],
  ]
  for (const [input, message] of cases) {
    assert.throws(() => parseSteps(input), error => error instanceof Error && error.message === message, input)
    const result = JSON.parse(core.parse_steps_json(input))
    assert.equal(result.ok, false, input)
    assert.equal(result.error, message, input)
    assert.equal(core.parse_steps(input), '')
  }
  assert.throws(() => parseSteps('wait 5001'), {
    message: 'Line 1 · Wait accepts 0 to 5,000 milliseconds.',
  })
  assert.throws(() => parseSteps('x'.repeat(16385)), {
    message: 'Use at most 16,384 characters.',
  })
  assert.throws(() => parseSteps('back\n'.repeat(81)), {
    message: 'Line 81 · Use at most 80 steps.',
  })
})

test('buffer, selection, highlight, hint and insertion helpers are exact', () => {
  assert.equal(core.line_start('one\ntwo\nthree', 0), 0)
  assert.equal(core.line_end('one\ntwo\nthree', 0), 3)
  assert.equal(core.line_start('one\ntwo\nthree', 3), 0)
  assert.equal(core.line_end('one\ntwo\nthree', 3), 3)
  assert.equal(core.line_start('one\ntwo\nthree', 4), 4)
  assert.equal(core.line_end('one\ntwo\nthree', 99), 13)
  assert.equal(core.current_line('one\ntwo\nthree', 5), 'two')
  assert.deepEqual(JSON.parse(core.line_bounds_json('one\ntwo\nthree', 10)), {
    pos: 10, start: 8, end: 13, line: 'three',
  })
  const unicode = 'a✓b\nc'
  assert.equal(core.line_start(unicode, 4), 4)
  assert.equal(core.current_line(unicode, 3), 'a✓b')
  assert.deepEqual(JSON.parse(core.line_bounds_json(unicode, 4)), {
    pos: 4, start: 4, end: 5, line: 'c',
  })
  assert.equal(core.script_length(unicode), 5)
  assert.equal(core.script_length('tap "✓"'), 7)

  assert.equal(core.apply_snippet('before\ntap 0.5 0.5\nafter', 9, 'tap ""'), 'before\ntap ""\nafter')
  assert.equal(core.snippet_caret('before\ntap 0.5 0.5\nafter', 9, 'tap ""'), 12)
  assert.deepEqual(JSON.parse(core.apply_snippet_json('before\ntap 0.5 0.5\nafter', 9, 'tap ""')), {
    value: 'before\ntap ""\nafter', caret: 12,
  })
  assert.deepEqual(JSON.parse(core.apply_hint('one\ntwo', 99, 'back')), {
    value: 'one\nback', caret: 8,
  })
  assert.deepEqual(JSON.parse(core.apply_snippet_json('✓\ntap', 2, 'tap ""')), {
    value: '✓\ntap ""', caret: 7,
  })

  assert.deepEqual(JSON.parse(core.hint_matches('app', 3)), ['appearance'])
  assert.deepEqual(JSON.parse(core.hint_matches('APP', 3)), ['appearance'])
  assert.deepEqual(JSON.parse(core.hint_matches('  t', 3)), ['tap', 'type'])
  assert.deepEqual(JSON.parse(core.hint_matches('tap', 3)), ['tap'])
  assert.deepEqual(JSON.parse(core.hint_matches('tap ', 4)), [])
  assert.deepEqual(JSON.parse(core.hint_matches('#ta', 3)), [])
  assert.deepEqual(JSON.parse(core.hint_matches('l', 1)), ['longpress', 'location'])
  assert.deepEqual(JSON.parse(core.hint_matches('expect "Hi"', 6)), ['expect-absent'])
  assert.deepEqual(JSON.parse(core.hint_matches('expect', 6)), ['expect', 'expect-absent'])
  assert.deepEqual(JSON.parse(core.hint_matches('back x', 4)), [])

  assert.deepEqual(JSON.parse(core.highlight_line_json('# comment')), { comment: true })
  assert.deepEqual(JSON.parse(core.highlight_line_json('  # note')), { comment: true })
  assert.deepEqual(JSON.parse(core.highlight_line_json('tap "Hello"')), {
    comment: false, start: 'tap', end: ' "Hello"', class: 'quoted',
  })
  assert.deepEqual(JSON.parse(core.highlight_line_json('rotate portrait')), {
    comment: false, start: 'rotate', end: ' portrait', class: 'keyword',
  })
  assert.deepEqual(JSON.parse(core.highlight_line_json('wait 300')), {
    comment: false, start: 'wait', end: ' 300', class: 'number',
  })
  assert.deepEqual(JSON.parse(core.highlight_line_json('key Back')), {
    comment: false, start: 'key', end: ' Back', class: 'keyword',
  })
  assert.deepEqual(JSON.parse(core.highlight_line_json('back')), {
    comment: false, start: 'back', end: '', class: 'number',
  })
  assert.deepEqual(JSON.parse(core.highlight_script_json('tap "A"\n# hi\n')), [
    { comment: false, start: 'tap', end: ' "A"', class: 'quoted' },
    { comment: true },
    { comment: false, start: '', end: '', class: 'number' },
  ])
  assert.equal(core.line_numbers('tap "A"\n# hi\n'), '1\n2\n3')
  assert.equal(core.line_numbers(''), '1')

  assert.equal(core.insert_step('tap "A"\n\n', 'back'), 'tap "A"\nback')
  assert.equal(core.insert_step('  \n', 'back'), 'back')
  assert.equal(core.insert_step('tap "A"  ', ''), 'tap "A"')
  assert.deepEqual(JSON.parse(core.insert_step_json('tap "A"', 'back')), {
    ok: true, value: 'tap "A"\nback', caret: 12,
  })
  assert.equal(core.insert_step_error('tap "A"', 'back'), '')
  assert.equal(core.script_file_size_valid(65536), true)
  assert.equal(core.script_file_size_valid(65537), false)
  assert.equal(core.script_valid('a\0b'), false)
  const full = 'a'.repeat(16384)
  assert.equal(core.script_length(full), 16384)
  assert.equal(core.script_too_long(full), false)
  assert.equal(core.script_valid(full), true)
  assert.equal(core.insert_step(full, 'b'), '')
  assert.equal(core.insert_step_error(full, 'b'), 'The test is full.')
  assert.deepEqual(JSON.parse(core.insert_step_json(full, 'b')), {
    ok: false, error: 'The test is full.',
  })
})

test('studio steps, editor and tests wire through the Blood engine', () => {
  for (const call of [
    'max_script()', 'max_steps()', 'step_commands_json()', 'parse_steps_json(',
    'step_for(',
  ]) assert.ok(stepsSource.includes(call), `steps.mjs should use ${call}`)
  assert.match(stepsSource, /from '\.\.\/\.\.\/runtime\/wasm\/studio-pages-editor\.mjs'/)
  assert.doesNotMatch(stepsSource, /JSON\.parse\(input\)|\^\(\?:0\|1/)

  for (const call of [
    'line_numbers(', 'highlight_script_json(', 'line_bounds_json(',
    'apply_snippet_json(', 'hint_matches(', 'script_file_size_valid(',
    'script_valid(', 'step_display(', 'insert_step_json(',
  ]) assert.ok(editorSource.includes(call), `editor.ts should use ${call}`)
  assert.match(editorSource, /from '\.\.\/\.\.\/runtime\/wasm\/studio-pages-editor\.mjs'/)
})

function makeElement(tagName = 'div') {
  const el = {
    tagName: tagName.toUpperCase(),
    id: '', type: '', title: '', value: '', textContent: '', className: '',
    hidden: false, disabled: false, readOnly: false,
    selectionStart: 0, selectionEnd: 0, scrollTop: 0, scrollLeft: 0, scrollHeight: 0,
    dataset: {}, children: [],
    append(...items) {
      for (const item of items) {
        if (!item) continue
        if (item._isFragment) el.children.push(...item.children)
        else el.children.push(item)
      }
    },
    replaceChildren(...items) { el.children = []; el.append(...items) },
    setSelectionRange(a, b) { el.selectionStart = a; el.selectionEnd = b },
    focus() {},
    querySelector(selector) {
      if (selector === 'kbd') return el._kbd ?? (el._kbd = makeElement('kbd'))
      if (selector === '[data-state=running]') return el.children.find(c => c.dataset?.state === 'running') ?? null
      return null
    },
    content: { querySelector: () => ({ cloneNode: () => makeElement('svg') }) },
  }
  return el
}

function editorContext() {
  const nodes = new Map()
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, makeElement('div'))
    return nodes.get(id)
  }
  let time = 0
  const { outputFiles } = buildSync({
    entryPoints: ['studio/pages/editor.ts'],
    bundle: true,
    format: 'iife',
    globalName: 'editor',
    write: false,
  })
  const { testEditor } = runInContext(outputFiles[0].text + ';editor', createContext({
    navigator: { platform: 'Linux' },
    AbortController,
    performance: { now: () => time },
    document: {
      getElementById: node,
      createElement: makeElement,
      createDocumentFragment: () => ({
        _isFragment: true, children: [],
        append(...items) { this.children.push(...items) },
      }),
    },
    setTimeout(callback, ms) { time += ms; queueMicrotask(callback) },
    clearTimeout() {},
  }))
  const notices = []
  const sim = {
    running: true, paused: false, frameCount: 0,
    display: { width: 100, height: 200, px: 200, py: 400 },
    session: {},
    inspect: () => ({ controls: [], text: [] }),
  }
  const api = testEditor(sim, () => {}, text => notices.push(text), async () => true)
  return { api, node, notices }
}

test('bundled editor uses Blood highlighting, hint patching and insertion', () => {
  const h = editorContext()
  const editorEl = h.node('script')
  const hintsEl = h.node('step-hints')
  const numbersEl = h.node('numbers')
  const syntaxEl = h.node('syntax')

  h.api.select('sample', 'tap "Go"\n# note')
  assert.equal(editorEl.value, 'tap "Go"\n# note')
  assert.equal(numbersEl.textContent, '1\n2')
  assert.equal(syntaxEl.children[1].className, 'quoted')
  assert.equal(syntaxEl.children[3].className, 'comment')

  editorEl.value = 'app'
  editorEl.setSelectionRange(3, 3)
  editorEl.oninput()
  assert.equal(hintsEl.hidden, false)
  assert.equal(hintsEl.children.length, 1)
  assert.equal(hintsEl.children[0].children[0].textContent, 'appearance light|dark|system')
  let prevented = false
  editorEl.onkeydown({ key: 'Tab', preventDefault() { prevented = true } })
  assert.equal(prevented, true)
  assert.equal(editorEl.value, 'appearance dark')
  assert.equal(editorEl.selectionStart, 15)

  editorEl.value = 'ta'
  editorEl.setSelectionRange(2, 2)
  editorEl.oninput()
  assert.equal(hintsEl.children.length, 1)
  editorEl.onkeydown({ key: 'Tab', preventDefault() {} })
  assert.equal(editorEl.value, 'tap ""')
  assert.equal(editorEl.selectionStart, 5)

  editorEl.value = 'tap "A"'
  editorEl.setSelectionRange(7, 7)
  h.api.insert('back')
  assert.equal(editorEl.value, 'tap "A"\nback')
  assert.equal(editorEl.selectionStart, 12)
  assert.deepEqual(h.notices, [])

  const full = 'a'.repeat(16384)
  editorEl.value = full
  editorEl.setSelectionRange(full.length, full.length)
  h.api.insert('b')
  assert.deepEqual(h.notices, ['The test is full.'])
})
