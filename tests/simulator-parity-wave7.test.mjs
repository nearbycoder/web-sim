import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { byId, metrics } from '../runtime/devices.mjs'

const wave7Bundle = buildSync({
  stdin: {
    contents: `
      export {
        BACKSPACE_REPEAT_DELAY_MS,
        BACKSPACE_REPEAT_INTERVAL_MS,
        EMOJI_CATEGORIES,
        KEYBOARD_LAYOUTS,
        Phone,
        SoftKeyboard,
        computeSafeAreaGeometry,
        predictWords,
        renderSafeAreaOverlay,
      } from './web/system'
      export { status } from './web/launcher'
      export { Paint } from './web/paint'
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'iife',
  globalName: 'wave7',
  write: false,
}).outputFiles[0].text

function makeKeyboardFixture() {
  let now = 1000
  let nextTimer = 1
  const timers = new Map()
  const docListeners = new Map()
  const winListeners = new Map()

  function makeElement(tag) {
    const attrs = new Map()
    const events = new Map()
    const classes = new Set()
    const node = {
      tagName: tag.toUpperCase(),
      id: '',
      children: [],
      dataset: {},
      style: {},
      hidden: false,
      value: '',
      textContent: '',
      selectionStart: 0,
      selectionEnd: 0,
      isConnected: true,
      get className() { return Array.from(classes).join(' ') },
      set className(v) {
        classes.clear()
        for (const token of String(v || '').split(/\s+/)) if (token) classes.add(token)
      },
      classList: {
        add: (...names) => names.forEach(n => classes.add(n)),
        remove: (...names) => names.forEach(n => classes.delete(n)),
        contains: name => classes.has(name),
        toggle(name, force) {
          const on = force === undefined ? !classes.has(name) : !!force
          if (on) classes.add(name)
          else classes.delete(name)
          return on
        },
      },
      append(...nodes) { this.children.push(...nodes) },
      appendChild(child) { this.children.push(child); return child },
      replaceChildren(...nodes) { this.children = [...nodes] },
      remove() { this.isConnected = false },
      setAttribute(name, value) { attrs.set(name, String(value)) },
      getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null },
      addEventListener(name, fn) {
        if (!events.has(name)) events.set(name, new Set())
        events.get(name).add(fn)
      },
      removeEventListener(name, fn) { events.get(name)?.delete(fn) },
      dispatchEvent(evt) {
        const list = events.get(evt.type)
        if (list) for (const fn of [...list]) fn(evt)
        this['on' + evt.type]?.(evt)
        if (evt.bubbles && docListeners.has(evt.type)) {
          for (const fn of [...docListeners.get(evt.type)]) fn({ ...evt, target: this })
        }
        return !evt.defaultPrevented
      },
      focus() {
        document.activeElement = this
        for (const fn of [...(docListeners.get('focusin') || [])]) fn({ target: this })
      },
      blur() {
        document.activeElement = null
        for (const fn of [...(docListeners.get('focusout') || [])]) fn({ target: this })
      },
      setSelectionRange(start, end) {
        this.selectionStart = start
        this.selectionEnd = end
      },
      getBoundingClientRect() {
        return { left: 20, top: 100, width: 32, height: 40, right: 52, bottom: 140 }
      },
    }
    return node
  }

  const document = {
    activeElement: null,
    hidden: false,
    createElement: makeElement,
    createElementNS: (_, tag) => makeElement(tag),
    addEventListener(name, fn) {
      if (!docListeners.has(name)) docListeners.set(name, new Set())
      docListeners.get(name).add(fn)
    },
    removeEventListener(name, fn) { docListeners.get(name)?.delete(fn) },
  }

  const windowObj = {
    addEventListener(name, fn) {
      if (!winListeners.has(name)) winListeners.set(name, new Set())
      winListeners.get(name).add(fn)
    },
    removeEventListener(name, fn) { winListeners.get(name)?.delete(fn) },
    setTimeout(fn, ms = 0) {
      const id = nextTimer++
      timers.set(id, { fn, at: now + ms, interval: 0 })
      return id
    },
    clearTimeout(id) { timers.delete(id) },
    setInterval(fn, ms = 0) {
      const id = nextTimer++
      timers.set(id, { fn, at: now + ms, interval: Math.max(1, ms) })
      return id
    },
    clearInterval(id) { timers.delete(id) },
  }

  const sandbox = {
    document,
    window: windowObj,
    setTimeout: windowObj.setTimeout,
    clearTimeout: windowObj.clearTimeout,
    setInterval: windowObj.setInterval,
    clearInterval: windowObj.clearInterval,
    crypto,
    queueMicrotask,
    Date: class extends Date { static now() { return now } },
    performance: { now: () => now },
    sessionStorage: { getItem: () => null, setItem() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    Image: class {},
    Path2D: class {},
    XMLSerializer: class { serializeToString() { return '<svg/>' } },
  }
  runInNewContext(wave7Bundle, sandbox)

  const root = makeElement('div')

  function walk(node, predicate, out = []) {
    if (!node) return out
    if (predicate(node)) out.push(node)
    for (const child of node.children || []) walk(child, predicate, out)
    return out
  }

  function find(predicate, start = root) {
    return walk(start, predicate)[0]
  }

  function pointer(node, type) {
    let prevented = false
    let stopped = false
    node.dispatchEvent({
      type,
      preventDefault() { prevented = true },
      stopPropagation() { stopped = true },
    })
    return { prevented, stopped }
  }

  function advance(ms) {
    const target = now + ms
    while (true) {
      let nextEntry = null
      let nextId = null
      for (const [id, entry] of timers.entries()) {
        if (entry.at <= target && (!nextEntry || entry.at < nextEntry.at)) {
          nextEntry = entry
          nextId = id
        }
      }
      if (!nextEntry) break
      now = nextEntry.at
      if (nextEntry.interval > 0) {
        nextEntry.at = now + nextEntry.interval
      } else {
        timers.delete(nextId)
      }
      nextEntry.fn()
    }
    now = target
  }

  return {
    ...sandbox.wave7,
    root,
    document,
    window: windowObj,
    makeElement,
    walk,
    find,
    pointer,
    advance,
    activeTimers: () => timers.size,
  }
}

test('SoftKeyboard predictive suggestion bar offers live completions, contractions, and replaces partial words with a trailing space', () => {
  const fx = makeKeyboardFixture()
  const { SoftKeyboard, predictWords, root, makeElement, find, pointer } = fx

  // Pure predictor behavior
  assert.deepEqual([...predictWords('')], ['I', 'The', 'Hey'])
  assert.deepEqual([...predictWords('hel')], ['hello', 'help', 'helpful'])
  assert.deepEqual([...predictWords('Hel')], ['Hello', 'Help', 'Helpful'])
  assert.deepEqual([...predictWords('HEL')], ['HELLO', 'HELP', 'HELPFUL'])
  assert.equal(predictWords('dont')[0], "don't")
  assert.equal(predictWords('im')[0], "I'm")
  assert.deepEqual([...predictWords('thank ')], ['you', 'you!', 'so'])

  // Interactive SoftKeyboard suggestion bar
  const kbd = new SoftKeyboard(root, { isIOS: () => true })
  const input = makeElement('input')
  input.className = 'guest-text-input'
  let inputEvents = 0
  input.addEventListener('input', () => { inputEvents++ })
  input.focus()

  assert.equal(kbd.visible, true)
  assert.equal(kbd.suggestionBar.hidden, false)
  assert.equal(kbd.suggestionBar.children.length, 3)
  assert.deepEqual([...kbd.suggestions], ['I', 'The', 'Hey'])

  for (const ch of 'hel') {
    const btn = find(n => n.getAttribute('data-key') === ch)
    assert.ok(btn, 'key ' + ch)
    pointer(btn, 'pointerdown')
    pointer(btn, 'pointerup')
  }
  assert.equal(input.value, 'hel')
  assert.deepEqual([...kbd.suggestions], ['hello', 'help', 'helpful'])

  // Tap first suggestion ("hello") -> replaces "hel" and appends trailing space
  const slot0 = find(n => n.getAttribute('data-suggestion-index') === '0')
  assert.equal(slot0.textContent, 'hello')
  pointer(slot0, 'pointerdown')
  assert.equal(input.value, 'hello ')
  assert.equal(input.selectionStart, 6)
  assert.equal(input.selectionEnd, 6)
  assert.ok(inputEvents >= 4)

  // Next-word suggestions immediately update after "hello "
  assert.deepEqual([...kbd.suggestions], ['there', 'world', 'everyone'])
  const slot1 = find(n => n.getAttribute('data-suggestion-index') === '1')
  pointer(slot1, 'pointerdown')
  assert.equal(input.value, 'hello world ')

  // Contraction completion ("dont" -> "don't ")
  for (const ch of 'dont') {
    const btn = find(n => n.getAttribute('data-key') === ch)
    pointer(btn, 'pointerdown')
    pointer(btn, 'pointerup')
  }
  assert.equal(kbd.suggestions[0], "don't")
  pointer(find(n => n.getAttribute('data-suggestion-index') === '0'), 'pointerdown')
  assert.equal(input.value, "hello world don't ")

  kbd.dispose()
})

test('SoftKeyboard emoji quick-picker toggles from letters/123, filters categories, inserts Unicode into iOS & Android fields, and returns to ABC', () => {
  const fx = makeKeyboardFixture()
  const { SoftKeyboard, EMOJI_CATEGORIES, root, makeElement, find, walk, pointer } = fx

  assert.deepEqual(Array.from(EMOJI_CATEGORIES, c => c.label), ['Smileys', 'Gestures', 'Objects', 'Symbols'])
  const totalEmojis = EMOJI_CATEGORIES.reduce((sum, c) => sum + c.emojis.length, 0)
  assert.ok(totalEmojis >= 32 && totalEmojis <= 48, `Expected 32-48 emojis, got ${totalEmojis}`)

  // 1) iOS editor flow
  let isIOS = true
  const kbd = new SoftKeyboard(root, { isIOS: () => isIOS })
  const iosInput = makeElement('input')
  iosInput.className = 'guest-text-input'
  iosInput.focus()

  const emojiToggle = find(n => n.getAttribute('data-key') === 'mode-emoji')
  assert.ok(emojiToggle, 'Emoji toggle key should exist on letters layout')
  assert.equal(emojiToggle.textContent, '😀')

  pointer(emojiToggle, 'pointerdown')
  assert.equal(kbd.mode, 'emoji')
  assert.equal(kbd.suggestionBar.hidden, true)

  // All 4 category sections rendered by default
  const sections = walk(root, n => n.getAttribute('data-emoji-category') !== null)
  assert.deepEqual(sections.map(s => s.getAttribute('data-emoji-category')), ['smileys', 'gestures', 'objects', 'symbols'])

  // Filter to Objects category and insert 🚀
  const objectsTab = find(n => n.getAttribute('data-emoji-tab') === 'objects')
  assert.ok(objectsTab)
  pointer(objectsTab, 'pointerdown')
  assert.equal(kbd.activeEmojiCategory, 'objects')
  const filteredSections = walk(root, n => n.getAttribute('data-emoji-category') !== null)
  assert.deepEqual(filteredSections.map(s => s.getAttribute('data-emoji-category')), ['objects'])

  const rocketBtn = find(n => n.getAttribute('data-emoji') === '🚀')
  assert.ok(rocketBtn)
  pointer(rocketBtn, 'pointerdown')
  assert.equal(iosInput.value, '🚀')

  // Switch back to ABC
  const abcBtn = find(n => n.getAttribute('data-key') === 'mode-abc')
  assert.ok(abcBtn)
  pointer(abcBtn, 'pointerdown')
  assert.equal(kbd.mode, 'letters')
  assert.equal(kbd.suggestionBar.hidden, false)

  // 2) Android editor flow
  iosInput.blur()
  isIOS = false
  kbd.syncDevice(false)
  const androidInput = makeElement('input')
  androidInput.className = 'guest-text-input android-text-input'
  androidInput.focus()
  assert.equal(kbd.visible, true)
  assert.equal(kbd.root.getAttribute('data-os'), 'android')

  pointer(find(n => n.getAttribute('data-key') === 'mode-emoji'), 'pointerdown')
  assert.equal(kbd.mode, 'emoji')
  pointer(find(n => n.getAttribute('data-emoji-tab') === 'all'), 'pointerdown')
  const thumbsUp = find(n => n.getAttribute('data-emoji') === '👍')
  assert.ok(thumbsUp)
  pointer(thumbsUp, 'pointerdown')
  assert.equal(androidInput.value, '👍')

  // Single backspace deletes full UTF-16 surrogate pair
  const bs = find(n => n.getAttribute('data-key') === 'backspace')
  pointer(bs, 'pointerdown')
  pointer(bs, 'pointerup')
  assert.equal(androidInput.value, '')

  pointer(find(n => n.getAttribute('data-key') === 'mode-abc'), 'pointerdown')
  assert.equal(kbd.mode, 'letters')
  kbd.dispose()
})

test('SoftKeyboard hold-to-repeat backspace fires after 380ms every 65ms and cleans up on pointerup, pointercancel, and hide; iOS callout respects reduceMotion', () => {
  const fx = makeKeyboardFixture()
  const {
    BACKSPACE_REPEAT_DELAY_MS,
    BACKSPACE_REPEAT_INTERVAL_MS,
    SoftKeyboard,
    root,
    makeElement,
    find,
    pointer,
    advance,
    activeTimers,
  } = fx

  assert.equal(BACKSPACE_REPEAT_DELAY_MS, 380)
  assert.equal(BACKSPACE_REPEAT_INTERVAL_MS, 65)

  const kbd = new SoftKeyboard(root, { isIOS: () => true })
  const input = makeElement('input')
  input.className = 'guest-text-input'
  input.value = 'abcdefghij'
  input.setSelectionRange(10, 10)
  input.focus()

  const bs = find(n => n.getAttribute('data-key') === 'backspace')
  assert.ok(bs)

  // Hold backspace: 1 immediate delete, none at 379ms, 2nd at 380ms, then every 65ms
  pointer(bs, 'pointerdown')
  assert.equal(input.value, 'abcdefghi')
  advance(379)
  assert.equal(input.value, 'abcdefghi')
  advance(1)
  assert.equal(input.value, 'abcdefgh')
  advance(65)
  assert.equal(input.value, 'abcdefg')
  advance(130)
  assert.equal(input.value, 'abcde')

  // Pointerup cancels repeat cleanly
  pointer(bs, 'pointerup')
  advance(500)
  assert.equal(input.value, 'abcde')
  assert.equal(activeTimers(), 0)

  // Pointercancel also cancels repeat cleanly
  pointer(bs, 'pointerdown')
  assert.equal(input.value, 'abcd')
  pointer(bs, 'pointercancel')
  advance(600)
  assert.equal(input.value, 'abcd')
  assert.equal(activeTimers(), 0)

  // Hiding keyboard while held cancels repeat cleanly
  pointer(bs, 'pointerdown')
  assert.equal(input.value, 'abc')
  kbd.hide()
  advance(600)
  assert.equal(input.value, 'abc')
  assert.equal(activeTimers(), 0)

  // Key-press pop-up callout on iOS respects shift and reduceMotion
  input.focus()
  kbd.syncDevice(true, false)
  const keyA = find(n => n.getAttribute('data-key') === 'a')
  pointer(keyA, 'pointerdown')
  assert.equal(kbd.callout.hidden, false)
  assert.equal(kbd.callout.getAttribute('data-visible'), 'true')
  assert.equal(kbd.callout.textContent, 'a')
  pointer(keyA, 'pointerup')
  assert.equal(kbd.callout.hidden, true)

  // Shifted key shows uppercase in callout
  pointer(find(n => n.getAttribute('data-key') === 'shift'), 'pointerdown')
  pointer(keyA, 'pointerdown')
  assert.equal(kbd.callout.hidden, false)
  assert.equal(kbd.callout.textContent, 'A')
  pointer(keyA, 'pointerup')
  assert.equal(kbd.callout.hidden, true)

  // reduceMotion disables key-press callout
  kbd.syncDevice(true, true)
  pointer(keyA, 'pointerdown')
  assert.equal(kbd.callout.hidden, true)
  assert.equal(kbd.callout.getAttribute('data-visible'), 'false')
  pointer(keyA, 'pointerup')

  kbd.dispose()
  assert.equal(activeTimers(), 0)
})

function makePhoneFixture(deviceId) {
  const fills = []
  const strokes = []
  const drawnText = []
  let now = 100
  let recording = false
  let rotated = false
  let device = byId.get(deviceId)
  let display = { ...metrics(device, false, rotated) }

  const ctx = new Proxy({
    fillStyle: '#000',
    strokeStyle: '#000',
    measureText: text => ({ width: Array.from(String(text)).length * 8 }),
    fillText: (text, ...rest) => drawnText.push([String(text), ...rest]),
    fill() { fills.push(this.fillStyle) },
    stroke() { strokes.push(this.strokeStyle) },
    fillRect() { fills.push(this.fillStyle) },
    createLinearGradient: () => ({ addColorStop() {} }),
  }, { get: (target, k) => target[k] ?? (() => {}) })

  function makeEl() {
    return {
      style: {},
      children: [],
      hidden: false,
      getContext: () => ctx,
      append(...nodes) { this.children.push(...nodes) },
      appendChild(n) { this.children.push(n); return n },
      replaceChildren(...nodes) { this.children = [...nodes] },
      setAttribute(name, value) { this[name] = String(value) },
      getAttribute(name) { return this[name] ?? null },
      addEventListener() {},
      removeEventListener() {},
    }
  }

  let scheduledTick = 0
  const sandbox = {
    document: { createElement: makeEl, createElementNS: makeEl },
    window: {
      addEventListener() {},
      setTimeout: (_fn, ms) => { scheduledTick = ms; return 1 },
    },
    crypto,
    performance: { now: () => now },
    sessionStorage: { getItem: () => null, setItem() {} },
    clearTimeout() {},
    queueMicrotask,
    requestAnimationFrame: () => 1,
    Image: class {},
    Path2D: class {},
    XMLSerializer: class { serializeToString() { return '<svg/>' } },
  }
  runInNewContext(wave7Bundle, sandbox)

  const { Phone } = sandbox.wave7
  const app = { id: 'demo-app', title: 'Demo', engine: 'Unity' }
  const model = {
    get device() { return device },
    get display() { return display },
    apps: [app],
    tasks: [app],
    available: [],
    app,
    session: { capture: () => null },
  }
  const host = {
    get: () => model,
    screen() {},
    launch() {},
    install() {},
    close() {},
    preview: () => null,
    update() {},
    receive() {},
    importBuild() {},
    rotate() {
      rotated = !rotated
      display = { ...metrics(device, false, rotated) }
    },
    isRecording: () => recording,
    toggleRecording() {
      recording = !recording
    },
  }
  const mount = makeEl()
  const phone = new Phone(host, mount)

  function tap(label) {
    const info = phone.session.inspect()
    const ctrl = info.controls.find(c => c.label === label)
    assert.ok(ctrl, `Missing control "${label}" on ${deviceId}; available: ${info.controls.map(c => c.label).join(', ')}`)
    const pt = { x: ctrl.x + ctrl.width / 2, y: ctrl.y + ctrl.height / 2 }
    phone.session.touch('down', pt)
    phone.session.touch('up', pt)
  }

  return {
    phone,
    tap,
    fills,
    strokes,
    drawnText,
    getDisplay: () => display,
    getRecording: () => recording,
    setRecording: v => { recording = v },
    getScheduledTick: () => scheduledTick,
    advanceNow: ms => { now += ms },
    clearDrawLogs: () => { fills.length = 0; strokes.length = 0; drawnText.length = 0 },
  }
}

test('Control Center (iOS) and Quick Settings (Android) tiles live-sync Airplane, Wi-Fi, Dark Mode, Low Power (amber), Silent, Orientation, Network Profile, and pulsing Screen Recording', () => {
  for (const [deviceId, expectedTitle] of [['iphone-15', 'Control Center'], ['pixel-7', 'Quick Settings']]) {
    const fx = makePhoneFixture(deviceId)
    const { phone, tap, fills, clearDrawLogs, getDisplay, getRecording, advanceNow, getScheduledTick } = fx
    phone.services.configure({
      online: true,
      airplane: false,
      wifi: true,
      dark: false,
      lowPower: false,
      quiet: false,
      networkProfile: 'normal',
    })
    phone.go('quick')
    assert.ok(phone.session.inspect().text.includes(expectedTitle), `Expected "${expectedTitle}" header on ${deviceId}`)

    // 1. Airplane Mode
    tap('Airplane Mode')
    assert.equal(phone.services.state.hardware.airplane, true)
    assert.ok(phone.session.inspect().text.includes('✈'))
    tap('Airplane Mode')
    assert.equal(phone.services.state.hardware.airplane, false)

    // 2. Wi-Fi
    tap('Wi-Fi')
    assert.equal(phone.services.state.hardware.wifi, false)
    tap('Wi-Fi')
    assert.equal(phone.services.state.hardware.wifi, true)

    // 3. Dark Mode
    tap('Dark Mode')
    assert.equal(phone.services.state.hardware.dark, true)
    assert.ok(phone.session.inspect().text.includes('Dark'))
    tap('Dark Mode')
    assert.equal(phone.services.state.hardware.dark, false)

    // 4. Low Power Mode -> amber battery icon (#f5b800) in tile & status bar
    clearDrawLogs()
    tap('Low Power Mode')
    assert.equal(phone.services.state.hardware.lowPower, true)
    assert.ok(fills.includes('#f5b800'), `Expected amber battery fill #f5b800 on ${deviceId}`)
    tap('Low Power Mode')
    assert.equal(phone.services.state.hardware.lowPower, false)

    // 5. Silent / Quiet
    tap('Silent Mode')
    assert.equal(phone.services.state.hardware.quiet, true)
    assert.ok(phone.session.inspect().text.includes('Silent'))
    tap('Silent Mode')
    assert.equal(phone.services.state.hardware.quiet, false)

    // 6. Orientation / Rotate
    assert.equal(getDisplay().landscape, false)
    assert.ok(phone.session.inspect().text.includes('Portrait'))
    tap('Orientation')
    assert.equal(getDisplay().landscape, true)
    assert.ok(phone.session.inspect().text.includes('Landscape'))
    tap('Orientation')
    assert.equal(getDisplay().landscape, false)

    // 7. Network Profile cycling: normal -> 3g -> offline -> normal
    assert.equal(phone.services.state.hardware.networkProfile, 'normal')
    assert.ok(phone.session.inspect().text.includes('Normal'))
    tap('Network')
    assert.equal(phone.services.state.hardware.networkProfile, '3g')
    assert.equal(phone.services.state.hardware.online, true)
    assert.ok(phone.session.inspect().text.includes('3G'))
    tap('Network')
    assert.equal(phone.services.state.hardware.networkProfile, 'offline')
    assert.equal(phone.services.state.hardware.online, false)
    assert.ok(phone.session.inspect().text.includes('Offline'))
    tap('Network')
    assert.equal(phone.services.state.hardware.networkProfile, 'normal')
    assert.equal(phone.services.state.hardware.online, true)

    // 8. Screen Recording pulsing red active state
    clearDrawLogs()
    tap('Screen Recording')
    assert.equal(getRecording(), true)
    assert.ok(phone.session.inspect().text.includes('Recording'))
    assert.ok(fills.includes('#ff3b30') || fills.includes('#d92b24'), 'Recording tile should paint red fill')
    assert.equal(getScheduledTick(), 450, 'Recording pulse should schedule live redraw tick')
    const firstRed = fills.includes('#ff3b30') ? '#ff3b30' : '#d92b24'
    clearDrawLogs()
    advanceNow(450)
    phone.draw()
    const secondRed = fills.includes('#ff3b30') ? '#ff3b30' : '#d92b24'
    assert.notEqual(secondRed, firstRed, 'Recording tile red shade should pulse between phases')
    tap('Screen Recording')
    assert.equal(getRecording(), false)

    // 9. All settings route stays reachable and exposes Low Power Mode
    tap('All settings')
    assert.equal(phone.page, 'settings')
    tap('Low Power Mode')
    assert.equal(phone.services.state.hardware.lowPower, true)
  }
})

test('Safe-Area Guides & 8pt/8dp Pixel Grid overlay renders accurate inset bands, pills, grid, center axes, and fold creases across portrait, landscape, Android, and foldables', () => {
  const fx = makeKeyboardFixture()
  const { computeSafeAreaGeometry, renderSafeAreaOverlay, makeElement, walk, find } = fx

  // 1) Portrait iPhone 15
  const iphone = byId.get('iphone-15')
  const iphonePortrait = metrics(iphone, false, false)
  const frameEl = makeElement('div')
  const geomPortrait = renderSafeAreaOverlay(frameEl, iphonePortrait, iphone, 393, 852)

  assert.equal(geomPortrait.unit, 'pt')
  assert.equal(geomPortrait.gridStep, 8)
  assert.equal(geomPortrait.orientation, 'portrait')
  assert.equal(geomPortrait.foldable, false)
  assert.deepEqual(
    Array.from(geomPortrait.bands, b => [b.side, b.label]),
    [['top', `Top ${iphonePortrait.top}pt`], ['bottom', `Bottom ${iphonePortrait.bottom}pt`]],
  )
  assert.equal(find(n => n.getAttribute('data-safe-pill') === 'top', frameEl)?.textContent, `Top ${iphonePortrait.top}pt`)
  assert.equal(find(n => n.getAttribute('data-safe-pill') === 'bottom', frameEl)?.textContent, `Bottom ${iphonePortrait.bottom}pt`)
  assert.equal(find(n => n.getAttribute('data-safe-pill') === 'left', frameEl), undefined)
  assert.equal(find(n => n.getAttribute('data-axis') === 'vertical', frameEl)?.getAttribute('x1'), String(iphonePortrait.width / 2))
  assert.equal(find(n => n.getAttribute('data-axis') === 'horizontal', frameEl)?.getAttribute('y1'), String(iphonePortrait.height / 2))
  assert.equal(find(n => n.getAttribute('id') === 'safe-grid-minor-8', frameEl)?.getAttribute('width'), '8')

  // 2) Landscape iPhone 15 (rotated -> left/right safe-area inset bands appear!)
  const iphoneLandscape = metrics(iphone, false, true)
  const geomLandscape = renderSafeAreaOverlay(frameEl, iphoneLandscape, iphone, 852, 393)
  assert.equal(geomLandscape.orientation, 'landscape')
  assert.ok(geomLandscape.bands.some(b => b.side === 'left' && b.label === `Left ${iphoneLandscape.left}pt`))
  assert.ok(geomLandscape.bands.some(b => b.side === 'right' && b.label === `Right ${iphoneLandscape.right}pt`))
  assert.ok(geomLandscape.bands.some(b => b.side === 'bottom' && b.label === `Bottom ${iphoneLandscape.bottom}pt`))
  assert.equal(find(n => n.getAttribute('data-safe-pill') === 'left', frameEl)?.textContent, `Left ${iphoneLandscape.left}pt`)
  assert.equal(find(n => n.getAttribute('data-safe-pill') === 'right', frameEl)?.textContent, `Right ${iphoneLandscape.right}pt`)

  // 3) Android Pixel 7 -> uses dp units
  const pixel = byId.get('pixel-7')
  const pixelDisplay = metrics(pixel, false, false)
  const geomAndroid = renderSafeAreaOverlay(frameEl, pixelDisplay, pixel, pixelDisplay.width, pixelDisplay.height)
  assert.equal(geomAndroid.unit, 'dp')
  assert.ok(geomAndroid.bands.every(b => b.label.endsWith('dp')))
  assert.equal(frameEl.getAttribute('data-unit'), 'dp')

  // 4) Foldable unfolded (Galaxy Z TriFold -> 2 hinge creases, closed -> 0 hinge creases)
  const trifold = byId.get('galaxy-z-trifold')
  const trifoldClosed = metrics(trifold, false, false)
  const geomClosed = computeSafeAreaGeometry(trifoldClosed, trifold, trifoldClosed.width, trifoldClosed.height)
  assert.equal(geomClosed.foldable, true)
  assert.equal(geomClosed.open, false)
  assert.equal(geomClosed.foldCreases.length, 0)

  const trifoldOpen = metrics(trifold, true, false)
  const geomOpen = renderSafeAreaOverlay(frameEl, trifoldOpen, trifold, trifoldOpen.width, trifoldOpen.height)
  assert.equal(geomOpen.foldable, true)
  assert.equal(geomOpen.open, true)
  assert.equal(geomOpen.foldCreases.length, trifold.hinges)
  const creaseNodes = walk(frameEl, n => n.getAttribute('data-fold-crease') !== null)
  assert.equal(creaseNodes.length, trifold.hinges)
})

test('index.html and style.css wire #dev-safe-area-toggle, non-interactive #safe-area-overlay, predictive bar, emoji picker, and callout styles', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8')
  const css = readFileSync(new URL('../web/style.css', import.meta.url), 'utf8')

  // Safe-Area toggle lives inside #dev-panel-layout alongside #dev-layout-bounds-toggle
  const layoutPanelMatch = html.match(/id="dev-panel-layout"[\s\S]*?<\/div>\s*<div class="dev-panel"/)
  assert.ok(layoutPanelMatch, 'Expected #dev-panel-layout in index.html')
  assert.match(layoutPanelMatch[0], /id="dev-layout-bounds-toggle"/)
  assert.match(layoutPanelMatch[0], /id="dev-safe-area-toggle"/)
  assert.match(html, /id="safe-area-overlay"[^>]*hidden/)
  assert.match(html, /id="safe-area-frame"/)

  // CSS rules for Wave 7 keyboard polish & safe-area overlay
  assert.match(css, /\.ios-kbd-suggestions\{[\s\S]*order:-1/)
  assert.match(css, /\.ios-kbd-callout\{/)
  assert.match(css, /\.ios-kbd-emoji-grid\{/)
  assert.match(css, /\.safe-area-overlay\{[\s\S]*pointer-events:none/)
  assert.match(css, /\.safe-area-band-top[\s\S]*rgba\(236,72,153/)
  assert.match(css, /\.safe-area-band-left[\s\S]*rgba\(6,182,212/)
  assert.match(css, /\.safe-area-pill\{/)
})
