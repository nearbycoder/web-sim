import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { createContext, runInContext } from 'node:vm'
import { build, buildSync } from 'esbuild'
import { parseSteps, STEP_COMMANDS } from '../studio/pages/steps.mjs'

test('parseSteps supports all Wave 2B declarative device and gesture commands', () => {
  const script = [
    '# Parity commands',
    'rotate',
    'rotate portrait',
    'rotate Landscape',
    'fold',
    'fold open',
    'fold closed',
    'fold 0',
    'fold 90',
    'fold 125.5',
    'fold 180',
    'appearance light',
    'appearance dark',
    'appearance system',
    'shake',
    'location 37.7749,-122.4194',
    'location -33.8688, 151.2093',
    'key Back',
    'key Enter',
    'key Escape',
    'key VolumeUp',
    'longpress "Hold me"',
    'longpress 0.5 0.75',
    'expect-absent "Loading…"',
  ].join('\n')

  const steps = parseSteps(script)
  assert.equal(steps.length, 23)
  assert.deepEqual(steps.slice(0, 3).map(s => [s.command, s.value]), [
    ['rotate', ''],
    ['rotate', 'portrait'],
    ['rotate', 'landscape'],
  ])
  assert.deepEqual(steps.slice(3, 10).map(s => [s.command, s.value, s.numbers]), [
    ['fold', '', []],
    ['fold', 'open', []],
    ['fold', 'closed', []],
    ['fold', 'angle', [0]],
    ['fold', 'angle', [90]],
    ['fold', 'angle', [125.5]],
    ['fold', 'angle', [180]],
  ])
  assert.deepEqual(steps.slice(10, 13).map(s => [s.command, s.value]), [
    ['appearance', 'light'],
    ['appearance', 'dark'],
    ['appearance', 'system'],
  ])
  assert.equal(steps[13].command, 'shake')
  assert.deepEqual(steps[14].numbers, [37.7749, -122.4194])
  assert.deepEqual(steps[15].numbers, [-33.8688, 151.2093])
  assert.deepEqual(steps.slice(16, 20).map(s => [s.command, s.value]), [
    ['key', 'Back'],
    ['key', 'Enter'],
    ['key', 'Escape'],
    ['key', 'VolumeUp'],
  ])
  assert.equal(steps[20].command, 'longpress')
  assert.equal(steps[20].value, 'Hold me')
  assert.equal(steps[21].command, 'longpress')
  assert.deepEqual(steps[21].numbers, [0.5, 0.75])
  assert.equal(steps[22].command, 'expect-absent')
  assert.equal(steps[22].value, 'Loading…')

  const commandNames = new Set(STEP_COMMANDS.map(c => c.command))
  for (const name of ['rotate', 'fold', 'appearance', 'shake', 'location', 'key', 'longpress', 'expect-absent']) {
    assert.ok(commandNames.has(name), 'STEP_COMMANDS includes ' + name)
  }

  for (const invalid of [
    'rotate upside-down',
    'fold 181',
    'fold -10',
    'fold half',
    'appearance',
    'appearance auto',
    'shake hard',
    'location 37.7749',
    'location 91,0',
    'location 0,-181',
    'location abc,def',
    'key',
    'key Back Extra',
    'key a-b',
    'longpress ""',
    'longpress "   "',
    'longpress 1.2 0.5',
    'longpress 0.5',
    'expect-absent ""',
    'expect-absent "   "',
    'expect-absent 123',
  ]) {
    assert.throws(() => parseSteps(invalid), 'Expected rejection for: ' + invalid)
  }
})

test('Existing Cosmos Android and iOS .websim session scripts parse with zero regressions', async () => {
  const cosmosAndroid = '.work/pages-studio/Cosmos-sessions.websim'
  const cosmosIOS = '.work/pages-studio/Cosmos-iOS-sessions.websim'
  if (existsSync(cosmosAndroid)) {
    const steps = parseSteps(await readFile(cosmosAndroid, 'utf8'))
    assert.equal(steps.length, 34)
    assert.equal(steps[0].command, 'expect')
    assert.equal(steps[0].value, 'Sort & filter')
    assert.ok(steps.some(s => s.command === 'back'))
    assert.equal(steps.at(-1).value, 'Sort & filter')
  }
  if (existsSync(cosmosIOS)) {
    const steps = parseSteps(await readFile(cosmosIOS, 'utf8'))
    assert.equal(steps.length, 34)
    assert.equal(steps[0].command, 'expect')
    assert.equal(steps[0].value, 'Filter sessions')
    assert.ok(steps.some(s => s.command === 'tap' && s.value === 'Back'))
    assert.equal(steps.at(-1).value, 'Filter sessions')
  }
})

function makeElement(tagName = 'div') {
  const attrs = new Map()
  const classes = new Set()
  const listeners = new Map()
  const el = {
    tagName: tagName.toUpperCase(),
    id: '',
    type: '',
    title: '',
    value: '',
    textContent: '',
    hidden: false,
    disabled: false,
    readOnly: false,
    tabIndex: 0,
    isConnected: true,
    selectionStart: 0,
    selectionEnd: 0,
    clientWidth: 420,
    clientHeight: 820,
    offsetWidth: 420,
    style: {
      setProperty(k, v) { this[k] = v },
    },
    dataset: {},
    children: [],
    className: '',
    classList: {
      add(...names) { for (const n of names) classes.add(n) },
      remove(...names) { for (const n of names) classes.delete(n) },
      contains(name) { return classes.has(name) || el.className.split(/\s+/).includes(name) },
    },
    get firstElementChild() { return el.children[0] ?? null },
    setAttribute(k, v) { attrs.set(k, String(v)) },
    getAttribute(k) { return attrs.get(k) ?? null },
    append(...items) {
      for (const item of items) {
        if (!item) continue
        if (item._isFragment) el.children.push(...item.children)
        else el.children.push(item)
      }
    },
    appendChild(item) { el.append(item); return item },
    replaceChildren(...items) { el.children = []; el.append(...items) },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(fn)
    },
    dispatchEvent(evt) {
      for (const fn of listeners.get(evt.type) ?? []) fn(evt)
      if (evt.type === 'wheel' && el.onwheel) el.onwheel(evt)
      return !evt.defaultPrevented
    },
    querySelector(sel) {
      if (sel === 'kbd') return el._kbd ?? (el._kbd = makeElement('kbd'))
      if (sel === '[data-state=running]') return el.children.find(c => c.dataset?.state === 'running') ?? null
      if (sel === '.guest-text-input') return el.children.find(c => c.classList?.contains('guest-text-input')) ?? null
      return null
    },
    getBoundingClientRect() { return { x: 10, y: 20, width: 200, height: 400 } },
    setPointerCapture() {},
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b },
    focus() {},
    content: { querySelector: () => ({ cloneNode: () => makeElement('svg') }) },
  }
  return el
}

function editorHarness() {
  const nodes = new Map()
  function node(id) {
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
      createDocumentFragment: () => ({ _isFragment: true, children: [], append(...items) { this.children.push(...items) }, appendChild(item) { this.children.push(item); return item } }),
    },
    setTimeout(callback, ms) { time += ms; queueMicrotask(callback) },
    clearTimeout() {},
  }))
  const log = []
  let showSpinner = true
  const sim = {
    running: true,
    paused: false,
    frameCount: 0,
    display: { width: 100, height: 200, px: 200, py: 400 },
    session: {
      key(code, up) { log.push(['key', code, !!up]) },
      touch(action, pt) { log.push(['touch', action, pt.x, pt.y]) },
      text(val) { log.push(['text', val]) },
      shake() { log.push(['session.shake']) },
    },
    inspect() {
      return {
        controls: [{ label: 'Hold item', x: 20, y: 40, width: 60, height: 40 }],
        text: showSpinner && time < 3000 ? ['Loading…'] : ['Ready'],
      }
    },
    setOrientation(mode) { log.push(['orientation', mode]) },
    setFold(state) { log.push(['fold', state]) },
    setHinge(angle) { log.push(['hinge', angle]) },
    setAppearance(mode) { log.push(['appearance', mode]) },
    shake(source) { log.push(['shake', source]) },
    setLocation(loc) { log.push(['location', loc.latitude, loc.longitude]) },
    async longPress(target, ms) { log.push(['longPress', target, ms]); showSpinner = false },
    async tap(target) { log.push(['tap', target]) },
  }
  const api = testEditor(sim, action => log.push(['change', action]), assert.fail, async () => true)
  return {
    api, sim, log, node,
    setSpinner(v) { showSpinner = v },
    async run(script) {
      api.select('parity', script)
      await node('run').onclick()
      return node('test-state').textContent
    },
  }
}

test('editor executes all new .websim commands and enforces expect-absent timeout', async () => {
  const h = editorHarness()
  const script = [
    'rotate portrait',
    'rotate landscape',
    'fold open',
    'fold 90',
    'fold closed',
    'appearance dark',
    'appearance system',
    'shake',
    'location 35.6762,139.6503',
    'key Enter',
    'longpress 0.5 0.5',
    'longpress "Hold item"',
    'expect-absent "Loading…"',
  ].join('\n')

  assert.equal(await h.run(script), '13 steps passed')
  assert.deepEqual(JSON.parse(JSON.stringify(h.log)), [
    ['orientation', 'portrait'],
    ['orientation', 'landscape'],
    ['fold', 'open'],
    ['hinge', 90],
    ['fold', 'closed'],
    ['appearance', 'dark'],
    ['appearance', 'system'],
    ['shake', 'ui'],
    ['location', 35.6762, 139.6503],
    ['key', 'Enter', false],
    ['key', 'Enter', true],
    ['longPress', { x: 50, y: 100 }, 600],
    ['longPress', 'Hold item', 600],
  ])

  // Verify expect-absent fails when text stays visible
  const stuck = editorHarness()
  stuck.sim.inspect = () => ({ controls: [], text: ['Still here'] })
  assert.match(await stuck.run('expect-absent "Still here"'), /still visible after four seconds/i)

  // Verify autocomplete step hints populate for prefix and apply on Tab
  const editorEl = h.node('script')
  const hintsEl = h.node('step-hints')
  editorEl.value = 'app'
  editorEl.setSelectionRange(3, 3)
  editorEl.oninput()
  assert.equal(hintsEl.hidden, false)
  assert.ok(hintsEl.children.length >= 1)
  let prevented = false
  editorEl.onkeydown({ key: 'Tab', preventDefault() { prevented = true } })
  assert.equal(prevented, true)
  assert.equal(editorEl.value, 'appearance dark')
})

async function simulatorHarness() {
  const { outputFiles } = await build({
    entryPoints: ['studio/ui/simulator.ts'],
    bundle: true,
    format: 'iife',
    globalName: 'SimMod',
    write: false,
    plugins: [{
      name: 'stub-runtimes',
      setup(build) {
        build.onResolve({ filter: /\.\.\/\.\.\/web\/(ios|dex|packages)$/ }, args => ({
          path: args.path,
          namespace: 'stub',
        }))
        build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: 'export const apkProgram = async () => ({}); export const dexActivity = () => ({}); export const ios = () => ({});',
          loader: 'js',
        }))
      },
    }],
  })
  const byIdMap = new Map()
  const storageMap = new Map()
  const storage = {
    get length() { return storageMap.size },
    clear() { storageMap.clear() },
    getItem(k) { return storageMap.get(k) ?? null },
    key(i) { return [...storageMap.keys()][i] ?? null },
    removeItem(k) { storageMap.delete(k) },
    setItem(k, v) { storageMap.set(k, String(v)) },
  }
  class MockInput {
    constructor(tagName = 'INPUT') {
      Object.assign(this, makeElement(tagName))
      this.className = 'guest-text-input'
      this.classList.add('guest-text-input')
      this.dispatched = []
      const orig = this.dispatchEvent
      this.dispatchEvent = (evt) => { this.dispatched.push(evt); return orig(evt) }
    }
  }
  let activeEl = null
  const document = {
    get activeElement() { return activeEl },
    getElementById(id) { return byIdMap.get(id) ?? null },
    createElement(tag) {
      const el = makeElement(tag)
      return el
    },
    createDocumentFragment() {
      return { _isFragment: true, children: [], append(...items) { this.children.push(...items) }, appendChild(item) { this.children.push(item); return item } }
    },
  }
  const mod = runInContext(outputFiles[0].text + ';SimMod', createContext({
    document,
    window: { setTimeout, clearTimeout },
    sessionStorage: storage,
    localStorage: storage,
    navigator: { onLine: true },
    performance: { now: () => Date.now() },
    HTMLInputElement: MockInput,
    HTMLTextAreaElement: class MockTextarea extends MockInput {},
    InputEvent: class MockInputEvent {
      constructor(type, init = {}) { Object.assign(this, { type }, init) }
    },
    KeyboardEvent: class MockKeyboardEvent {
      constructor(type, init = {}) { Object.assign(this, { type, defaultPrevented: false }, init) }
      preventDefault() { this.defaultPrevented = true }
    },
    Event: class MockEvent {
      constructor(type, init = {}) { Object.assign(this, { type }, init) }
    },
    crypto, Date, Math, Object, Array, Map, Set, Number, String, Boolean, JSON, Intl, Error,
    Float64Array, BigUint64Array, WebAssembly, Uint8Array, TextEncoder, TextDecoder,
    URL, queueMicrotask, setTimeout, clearTimeout, setInterval, clearInterval, Blob,
    matchMedia: () => ({ matches: false }),
  }))

  const stage = makeElement('div')
  const shell = makeElement('div')
  const mount = makeElement('div')
  const plane = makeElement('div')
  const mark = makeElement('div')
  mark.hidden = true
  plane.appendChild(mark)

  const events = []
  let changedCount = 0
  const sim = new mod.Simulator(stage, shell, mount, plane, {
    offline: true,
    notice: () => {},
    error: () => {},
    event: (kind, data) => events.push([kind, data]),
    changed: () => { changedCount++ },
    permission: async () => true,
  })

  const sessionEvents = []
  const scrolls = []
  const keys = []
  let shakes = 0
  const controls = [
    { label: 'Submit', x: 40, y: 120, width: 160, height: 48, role: 'Button' },
    { label: 'Cancel', x: 40, y: 190, width: 160, height: 48, role: 'Button' },
  ]
  sim.running = true
  sim.session = {
    dispose() {},
    sound() {},
    resize() {},
    capture: () => null,
    restart() {},
    key(code, up) { keys.push([code, !!up]) },
    touch() {},
    scroll(dy, dx, pt) { scrolls.push({ dy, dx, pt }) },
    shake() { shakes++ },
    inspect: () => ({ controls, text: ['Hello'] }),
    event(type, value) { sessionEvents.push([type, value ? JSON.parse(value) : null]) },
  }

  return {
    mod, sim, shell, mount, plane, events, sessionEvents, scrolls, keys,
    getShakes: () => shakes,
    getChanged: () => changedCount,
    controls,
    MockInput,
    setActiveEl(el) { activeEl = el },
  }
}

test('Simulator wires Device Controls, Soft Keyboard, Layout Bounds Overlay, and wheel scroll', async () => {
  const h = await simulatorHarness()
  const { sim, shell, mount, plane, sessionEvents, scrolls, keys, controls, MockInput } = h

  // Appearance (light / dark / system)
  sim.setAppearance('dark')
  assert.equal(sim.dark, true)
  assert.equal(sim.appearanceMode, 'dark')
  assert.equal(shell.dataset.dark, 'true')
  sim.setAppearance('system', false)
  assert.equal(sim.appearanceMode, 'system')
  assert.equal(sim.dark, false)
  sim.applySystemDark(true)
  assert.equal(sim.dark, true)

  // Dynamic Type, Reduce Motion, Locale, 24h Clock
  sim.setFontScale(1.5)
  sim.setReduceMotion(true)
  sim.setLocale('ja-JP')
  sim.setHour24(true)
  const lastConfig = [...sessionEvents].reverse().find(([type]) => type === 'configuration')[1]
  assert.equal(lastConfig.fontScale, 1.5)
  assert.equal(lastConfig.reduceMotion, true)
  assert.equal(lastConfig.locale, 'ja-JP')
  assert.equal(lastConfig.hour24, true)
  assert.throws(() => sim.setFontScale(99))

  // Location presets (including Sydney) + custom coordinates + GPX Location Route
  const sydney = sim.setLocation('sydney')
  assert.equal(sydney.preset, 'sydney')
  assert.equal(sydney.name, 'Sydney')
  assert.equal(sydney.latitude, -33.8688)
  const custom = sim.setLocation({ latitude: 48.8566, longitude: 2.3522 })
  assert.equal(custom.preset, 'custom')
  assert.equal(custom.latitude, 48.8566)
  // Matching Sydney coordinates snaps cleanly back to preset
  assert.equal(sim.setLocation({ latitude: -33.8688, longitude: 151.2093 }).preset, 'sydney')

  // GPX Location Route presets (Off / Walk SF / Bike NYC / Drive Tokyo)
  assert.equal(sim.route, 'off')
  assert.equal(sim.setRoute('walk-sf'), 'walk-sf')
  assert.equal(sim.route, 'walk-sf')
  assert.equal(sim.location.route, 'walk-sf')
  assert.ok(sessionEvents.some(([t, p]) => t === 'location' && p.route === 'walk-sf'))
  assert.equal(sim.setRoute('bike-nyc'), 'bike-nyc')
  assert.equal(sim.route, 'bike-nyc')
  assert.equal(sim.setRoute('drive-tokyo'), 'drive-tokyo')
  assert.equal(sim.route, 'drive-tokyo')
  assert.equal(sim.setRoute('off'), 'off')
  assert.equal(sim.route, 'off')
  // Selecting a static location preset cancels any active GPX route
  sim.setRoute('walk-sf')
  assert.equal(sim.route, 'walk-sf')
  sim.setLocation('tokyo')
  assert.equal(sim.route, 'off')

  // Screenshot PNG blob + snapshot import validation before stopping
  await assert.rejects(() => sim.snapshotBlob(), /first rendered frame/)
  const origCapture = sim.session.capture
  sim.session.capture = () => ({ toBlob: cb => cb(new Blob(['png'], { type: 'image/png' })) })
  const pngBlob = await sim.snapshotBlob()
  assert.equal(pngBlob.type, 'image/png')
  assert.equal(pngBlob.size, 3)
  sim.session.capture = origCapture

  sim.app = { id: 'app1', bundle: 'example.app', title: 'App', version: '1', engine: 'IPA', revision: 'rev1' }
  await assert.rejects(() => sim.importStorageSnapshot('{not valid json'), /Invalid state snapshot JSON/)
  assert.equal(sim.running, true)
  sim.app = undefined

  // Shake & Biometrics
  sim.setReduceMotion(false)
  sim.shake('ui')
  assert.equal(h.getShakes(), 1)
  assert.ok(shell.classList.contains('shaking'))
  const bioMatch = sim.biometrics(true)
  assert.equal(bioMatch.ok, true)
  assert.equal(bioMatch.kind, 'faceId')
  const bioFail = sim.biometrics(false)
  assert.equal(bioFail.ok, false)
  assert.ok(sessionEvents.some(([t, p]) => t === 'biometrics' && p.matched === true))
  assert.ok(sessionEvents.some(([t, p]) => t === 'biometrics' && p.matched === false))

  // Layout Bounds Overlay + hover highlight
  const boundsLayer = shell.children.find(c => c.className === 'layout-bounds')
  assert.ok(boundsLayer)
  assert.equal(boundsLayer.hidden, true)
  sim.setLayoutBounds(true)
  assert.equal(boundsLayer.hidden, false)
  assert.equal(boundsLayer.children.length, 2)
  assert.equal(boundsLayer.children[0].children[0].textContent, 'Submit')
  sim.highlight(controls[1])
  assert.equal(boundsLayer.children[0].dataset.active, undefined)
  assert.equal(boundsLayer.children[1].dataset.active, 'true')
  sim.setLayoutBounds(false)
  assert.equal(boundsLayer.hidden, true)

  // Soft Keyboard toggle & typing into guest input
  const kbd = shell.children.find(c => c.className === 'studio-soft-keyboard')
  assert.ok(kbd)
  assert.equal(kbd.id, 'ios-soft-keyboard')
  assert.equal(kbd.hidden, true)
  assert.equal(sim.toggleSoftKeyboard(), true)
  assert.equal(kbd.hidden, false)
  const guestInput = new MockInput('INPUT')
  mount.appendChild(guestInput)
  h.setActiveEl(guestInput)
  const findKey = name => kbd.children.flatMap(r => r.children).find(btn => btn.dataset.key === name)
  findKey('h').dispatchEvent({ type: 'pointerdown', preventDefault() {}, stopPropagation() {} })
  findKey('i').dispatchEvent({ type: 'pointerdown', preventDefault() {}, stopPropagation() {} })
  assert.equal(guestInput.value, 'hi')
  assert.equal(guestInput.dispatched.length, 2)
  findKey('backspace').dispatchEvent({ type: 'pointerdown', preventDefault() {}, stopPropagation() {} })
  assert.equal(guestInput.value, 'h')
  findKey('return').dispatchEvent({ type: 'pointerdown', preventDefault() {}, stopPropagation() {} })
  assert.ok(keys.some(([code]) => code === 'Enter'))
  findKey('dismiss').dispatchEvent({ type: 'pointerdown', preventDefault() {}, stopPropagation() {} })
  assert.equal(sim.softKeyboard, false)
  assert.equal(kbd.hidden, true)

  // Mouse-wheel scrolling on both iOS and Android
  let prevented = false
  plane.dispatchEvent({
    type: 'wheel',
    deltaY: 45,
    deltaX: -10,
    deltaMode: 0,
    clientX: 110,
    clientY: 220,
    preventDefault() { prevented = true },
  })
  assert.equal(prevented, true)
  assert.equal(scrolls.length, 1)
  assert.equal(scrolls[0].dy, 45)
  assert.equal(scrolls[0].dx, -10)
  assert.ok(Math.abs(scrolls[0].pt.x - sim.display.px / 2) < 1)

  sim.setOS('android')
  plane.dispatchEvent({
    type: 'wheel',
    deltaY: 3,
    deltaX: 0,
    deltaMode: 1,
    clientX: 110,
    clientY: 220,
    preventDefault() {},
  })
  assert.equal(scrolls.length, 2)
  assert.equal(scrolls[1].dy, 48)

  // Paused simulator ignores wheel events
  sim.pause(true)
  plane.dispatchEvent({
    type: 'wheel',
    deltaY: 20,
    deltaX: 0,
    deltaMode: 0,
    clientX: 110,
    clientY: 220,
    preventDefault() {},
  })
  assert.equal(scrolls.length, 2)
})

test('Browser Studio HTML, CSS, and bundle maintain offline safety and complete Device Controls markup', async () => {
  const html = await readFile('studio/pages/index.html', 'utf8')
  const css = await readFile('studio/pages/style.css', 'utf8')

  // Unique IDs across index.html
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1])
  assert.equal(new Set(ids).size, ids.length, 'Every id in studio/pages/index.html must be unique')

  // All Device Controls & editor hints present
  for (const requiredId of [
    'controls-toggle',
    'device-controls',
    'close-controls',
    'ctrl-appearance',
    'ctrl-font-scale',
    'ctrl-reduce-motion',
    'ctrl-layout-bounds',
    'ctrl-soft-keyboard',
    'ctrl-location-preset',
    'ctrl-lat',
    'ctrl-lon',
    'ctrl-location-apply',
    'ctrl-location-route',
    'ctrl-locale',
    'ctrl-hour24',
    'ctrl-shake',
    'ctrl-bio-match',
    'ctrl-bio-fail',
    'copy-screenshot',
    'export-data',
    'import-data',
    'snapshot-file',
    'shortcuts-title',
    'shortcuts-reference',
    'step-hints',
  ]) {
    assert.ok(ids.includes(requiredId), 'Missing required Studio element id=' + requiredId)
  }

  for (const preset of ['san_francisco', 'new_york', 'london', 'tokyo', 'sydney']) {
    assert.ok(html.includes('value="' + preset + '"'), 'Missing location preset ' + preset)
  }

  for (const route of ['off', 'walk-sf', 'bike-nyc', 'drive-tokyo']) {
    assert.ok(html.includes('data-route="' + route + '"'), 'Missing GPX route preset ' + route)
  }

  for (const shortcutLabel of ['Run test', 'Rotate', 'Fold', 'Device Controls', 'Layout Bounds', 'Soft Keyboard']) {
    assert.ok(html.includes(shortcutLabel), 'Missing keyboard shortcut reference for ' + shortcutLabel)
  }

  for (const cls of ['.device-controls', '.layout-bounds', '.layout-bound', '.studio-soft-keyboard', '.step-hints', '#shell.shaking', '.data-actions']) {
    assert.ok(css.includes(cls), 'Missing CSS rule for ' + cls)
  }

  // Ensure studio/pages/main.ts never bundles desktop host modules
  const result = buildSync({
    entryPoints: ['studio/pages/main.ts'],
    bundle: true,
    format: 'esm',
    write: false,
    metafile: true,
    define: { STUDIO_SAMPLES: '[]' },
    external: ['../../web/ios', '../../web/dex', '../../web/packages'],
  })
  for (const input of Object.keys(result.metafile.inputs)) {
    const normalized = input.replaceAll('\\', '/')
    assert.doesNotMatch(
      normalized,
      /(?:^|\/)(?:web\/(?:transport\.mjs|ios-webview\.ts|ios-auth\.ts|file-picker\.ts)|studio\/(?:host|agent|device|server)|runtime\/server\.mjs)/,
      'Desktop host leaked into Pages Studio bundle: ' + normalized,
    )
  }
})
