import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { byId, metrics } from '../runtime/devices.mjs'

const bundle = buildSync({
  stdin: {
    contents: `
      export { Services, DYNAMIC_TYPE_PRESETS, dynamicTypePresetForScale } from './web/services'
      export { Phone, SoftKeyboard, BiometricPill, SimulatorControls, KEYBOARD_LAYOUTS, applyKeyToInput } from './web/system'
      export { control } from './web/control'
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'iife',
  globalName: 'hostSim',
  write: false,
}).outputFiles[0].text

function makeStorage() {
  const data = new Map()
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, String(value)) },
  }
}

function makeMockDOM() {
  const docListeners = new Map()
  const winListeners = new Map()
  let activeElement = null
  let timerId = 0
  const timers = new Map()

  function makeEl(tag = 'div') {
    const attrs = new Map()
    const classes = new Set()
    const listeners = new Map()
    const node = {
      tagName: tag.toUpperCase(),
      type: '',
      id: '',
      value: '',
      checked: false,
      hidden: false,
      disabled: false,
      isConnected: true,
      selectionStart: null,
      selectionEnd: null,
      enterKeyHint: '',
      style: {},
      dataset: {},
      children: [],
      get textContent() {
        return this._text ?? this.children.map(c => c.textContent ?? '').join('')
      },
      set textContent(v) {
        this._text = String(v)
        this.children = []
      },
      get className() { return [...classes].join(' ') },
      set className(v) {
        classes.clear()
        for (const part of String(v || '').split(/\s+/).filter(Boolean)) classes.add(part)
      },
      classList: {
        add: (...names) => names.forEach(n => classes.add(n)),
        remove: (...names) => names.forEach(n => classes.delete(n)),
        contains: name => classes.has(name),
        toggle: (name, force) => {
          const on = force === undefined ? !classes.has(name) : !!force
          if (on) classes.add(name); else classes.delete(name)
          return on
        },
      },
      setAttribute(name, value) {
        const str = String(value)
        attrs.set(name, str)
        if (name === 'class') this.className = str
        else if (name === 'id') this.id = str
        else if (name.startsWith('data-')) {
          const prop = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())
          this.dataset[prop] = str
        }
      },
      getAttribute(name) { return attrs.get(name) ?? null },
      append(...items) {
        delete this._text
        for (const item of items) {
          if (item && typeof item === 'object') item.parentNode = this
          this.children.push(item)
        }
      },
      appendChild(item) { this.append(item); return item },
      replaceChildren(...items) {
        delete this._text
        this.children = []
        this.append(...items)
      },
      remove() { this.isConnected = false },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, [])
        listeners.get(type).push(fn)
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type)
        if (!list) return
        const idx = list.indexOf(fn)
        if (idx >= 0) list.splice(idx, 1)
      },
      dispatchEvent(evt) {
        evt.target ??= this
        const list = listeners.get(evt.type) || []
        for (const fn of [...list]) fn(evt)
        if (evt.type === 'input') this.oninput?.(evt)
        if (evt.type === 'keydown') this.onkeydown?.(evt)
        if (evt.type === 'keyup') this.onkeyup?.(evt)
        return !evt.defaultPrevented
      },
      focus() {
        activeElement = this
        for (const fn of docListeners.get('focusin') || []) fn({ target: this })
      },
      blur() {
        if (activeElement === this) activeElement = null
        for (const fn of docListeners.get('focusout') || []) fn({ target: this })
      },
      setSelectionRange(start, end) {
        this.selectionStart = start
        this.selectionEnd = end
      },
      querySelector(sel) {
        return this.findAll(n => matchesSelector(n, sel))[0] ?? null
      },
      querySelectorAll(sel) {
        return this.findAll(n => matchesSelector(n, sel))
      },
      findAll(pred) {
        const out = []
        for (const child of this.children) {
          if (!child || typeof child !== 'object') continue
          if (pred(child)) out.push(child)
          if (typeof child.findAll === 'function') out.push(...child.findAll(pred))
        }
        return out
      },
      getContext() {
        return new Proxy({
          createLinearGradient: () => ({ addColorStop() {} }),
          measureText: t => ({ width: t.length * 6 }),
        }, { get: (o, k) => o[k] ?? (() => {}) })
      },
    }
    return node
  }

  function matchesSelector(node, sel) {
    if (sel.startsWith('#')) return node.id === sel.slice(1)
    if (sel.startsWith('.')) return node.classList.contains(sel.slice(1))
    const attrMatch = sel.match(/^\[([^=\]]+)="([^"]+)"\]$/)
    if (attrMatch) return node.getAttribute(attrMatch[1]) === attrMatch[2]
    return node.tagName.toLowerCase() === sel.toLowerCase()
  }

  const document = {
    get activeElement() { return activeElement },
    set activeElement(v) { activeElement = v },
    createElement: tag => makeEl(tag),
    createElementNS: (_ns, tag) => makeEl(tag),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, [])
      docListeners.get(type).push(fn)
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type)
      if (!list) return
      const idx = list.indexOf(fn)
      if (idx >= 0) list.splice(idx, 1)
    },
  }

  const window = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, [])
      winListeners.get(type).push(fn)
    },
    setTimeout(fn, ms) {
      const id = ++timerId
      timers.set(id, { fn, ms })
      return id
    },
    clearTimeout(id) { timers.delete(id) },
  }

  const sandbox = {
    document,
    window,
    sessionStorage: makeStorage(),
    crypto,
    performance,
    queueMicrotask,
    clearTimeout: id => timers.delete(id),
    setTimeout: window.setTimeout,
    requestAnimationFrame: () => 1,
    URLSearchParams,
    location: { host: 'sim.local', hash: '' },
    Image: class { complete = true; naturalWidth = 96 },
    Path2D: class {},
    XMLSerializer: class { serializeToString() { return '<svg/>' } },
  }
  runInNewContext(bundle, sandbox)
  return { ...sandbox.hostSim, document, window, makeEl, timers, sessionStorage: sandbox.sessionStorage }
}

function tapKey(kbd, keyId) {
  const btn = kbd.root.querySelector(`[data-key="${keyId}"]`)
  assert.ok(btn, `Expected key "${keyId}" to exist in current layout`)
  let prevented = false
  let stopped = false
  btn.dispatchEvent({
    type: 'pointerdown',
    preventDefault() { prevented = true },
    stopPropagation() { stopped = true },
  })
  btn.dispatchEvent({
    type: 'pointerup',
    preventDefault() {},
    stopPropagation() {},
  })
  assert.equal(prevented, true, `Key "${keyId}" pointerdown must call preventDefault() to preserve input focus`)
  assert.equal(stopped, true, `Key "${keyId}" pointerdown must stopPropagation()`)
  return btn
}

test('SoftKeyboard supports QWERTY, Shift/Caps, 123/symbols modes, Backspace, Return and Dismiss without blurring active guest input', async () => {
  const env = makeMockDOM()
  const host = env.makeEl('div')
  let isIOS = true
  const states = []
  const kbd = new env.SoftKeyboard(host, {
    isIOS: () => isIOS,
    onChange: st => states.push(st),
  })

  // Initially hidden so it never interferes when no text field is focused
  assert.equal(kbd.visible, false)
  assert.equal(kbd.root.hidden, true)

  // Focusing an iOS .guest-text-input automatically opens the keyboard
  const input = env.makeEl('input')
  input.className = 'guest-text-input'
  const inputEvents = []
  const keyEvents = []
  input.addEventListener('input', e => inputEvents.push({ data: e.data, inputType: e.inputType, value: input.value }))
  input.addEventListener('keydown', e => {
    keyEvents.push(e.key)
    if (e.key === 'Enter') e.preventDefault()
  })
  input.focus()
  assert.equal(kbd.visible, true)
  assert.equal(kbd.root.hidden, false)
  assert.equal(env.document.activeElement, input)

  // Shift once -> uppercase 'H', auto-releases to lowercase 'i'
  tapKey(kbd, 'shift')
  assert.equal(kbd.shift, 'once')
  tapKey(kbd, 'h')
  assert.equal(kbd.shift, 'off')
  tapKey(kbd, 'i')
  tapKey(kbd, 'space')
  assert.equal(input.value, 'Hi ')
  assert.equal(env.document.activeElement, input, 'Focused guest input must never lose focus on key taps')

  // Switch to 123 numbers mode, type digits, then #+= symbols, then back to ABC
  tapKey(kbd, 'mode-123')
  assert.equal(kbd.mode, 'numbers')
  tapKey(kbd, '2')
  tapKey(kbd, '6')
  tapKey(kbd, 'mode-sym')
  assert.equal(kbd.mode, 'symbols')
  tapKey(kbd, '!')
  tapKey(kbd, 'mode-abc')
  assert.equal(kbd.mode, 'letters')
  assert.equal(input.value, 'Hi 26!')

  // Backspace deletes last character
  tapKey(kbd, 'backspace')
  assert.equal(input.value, 'Hi 26')
  assert.equal(inputEvents.at(-1).inputType, 'deleteContentBackward')

  // Return dispatches Enter keydown (submitted via preventDefault) and hides keyboard
  tapKey(kbd, 'return')
  assert.equal(keyEvents.at(-1), 'Enter')
  assert.equal(kbd.visible, false)

  // Textarea Return inserts newline when not defaultPrevented, and Dismiss blurs + hides
  const area = env.makeEl('textarea')
  area.className = 'guest-text-input'
  const areaKeys = []
  area.addEventListener('keydown', e => areaKeys.push(e.key))
  area.focus()
  assert.equal(kbd.visible, true)
  tapKey(kbd, 'a')
  tapKey(kbd, 'return')
  tapKey(kbd, 'b')
  assert.equal(area.value, 'a\nb')
  tapKey(kbd, 'dismiss')
  assert.ok(areaKeys.includes('Escape'))
  assert.equal(env.document.activeElement, null)
  assert.equal(kbd.visible, false)

  // Switching to Android hides keyboard cleanly
  kbd.toggle()
  assert.equal(kbd.visible, true)
  isIOS = false
  kbd.syncDevice(false, true)
  assert.equal(kbd.visible, false)
  assert.equal(kbd.root.getAttribute('data-reduced-motion'), 'true')
  assert.ok(states.length > 0)
  kbd.dispose()
})

test('Face ID / Touch ID biometrics state, enrollment persistence, and Liquid Glass pill feedback work end-to-end', () => {
  const env = makeMockDOM()
  const root = env.makeEl('div')
  const sessionEvents = []
  let device = byId.get('iphone-15')
  const app = { id: 'com.example.vault', title: 'Vault', engine: 'IPA' }
  const phone = new env.Phone({
    get: () => ({
      device,
      display: metrics(device),
      apps: [app],
      available: [app],
      app,
      tasks: [app],
      session: {
        capture: () => null,
        event: (type, value) => sessionEvents.push({ type, value: JSON.parse(value) }),
      },
    }),
    screen() {},
    launch() {},
    install() {},
    close() {},
    preview: () => null,
    update() {},
    receive() {},
    importBuild() {},
  }, root)
  phone.go('app')

  // Default state: Face ID enrolled on modern iPhone
  assert.equal(phone.biometricKind(), 'faceId')
  assert.equal(phone.services.biometrics.enrolled, true)
  assert.equal(phone.biometricPill.root.hidden, true)

  // Matching Face shows green Liquid Glass pill and emits session event + audit log
  const matched = phone.triggerBiometrics(true)
  assert.equal(matched.ok, true)
  assert.equal(matched.result, 'matched')
  assert.equal(phone.services.state.hardware.biometricsResult, 'matched')
  assert.equal(phone.biometricPill.root.hidden, false)
  assert.equal(phone.biometricPill.root.getAttribute('data-state'), 'matched')
  assert.match(phone.biometricPill.root.textContent, /Face ID/)
  assert.match(phone.biometricPill.root.textContent, /Authenticated/)
  assert.equal(sessionEvents.at(-1).type, 'biometrics')
  assert.equal(sessionEvents.at(-1).value.ok, true)

  // Non-Matching Face triggers failed pill feedback
  const failed = phone.triggerBiometrics(false)
  assert.equal(failed.ok, false)
  assert.equal(failed.result, 'failed')
  assert.equal(phone.biometricPill.root.getAttribute('data-state'), 'failed')
  assert.match(phone.biometricPill.root.textContent, /Face Not Recognized/)

  // Un-enrolling persists to storage and forces authentication attempts to report Not Enrolled
  phone.services.setBiometricsEnrolled(false, 'faceId')
  assert.equal(phone.services.biometrics.enrolled, false)
  const unEnrolled = phone.triggerBiometrics(true)
  assert.equal(unEnrolled.ok, false)
  assert.equal(unEnrolled.enrolled, false)
  assert.match(phone.biometricPill.root.textContent, /Not Enrolled/)

  // Reloading Services restores biometrics enrollment state
  const reloaded = new env.Services(env.sessionStorage)
  assert.equal(reloaded.biometrics.enrolled, false)

  // Home-button iPhone switches automatically to Touch ID
  device = { ...device, shell: 'home' }
  assert.equal(phone.biometricKind(), 'touchId')
  phone.services.setBiometricsEnrolled(true, 'touchId')
  const touchFail = phone.triggerBiometrics(false)
  assert.equal(touchFail.kind, 'touchId')
  assert.match(phone.biometricPill.root.textContent, /Touch ID/)
  assert.match(phone.biometricPill.root.textContent, /Try Again/)

  // Auto-dismiss timer hides pill cleanly
  const lastTimer = [...env.timers.values()].at(-1)
  lastTimer.fn()
  assert.equal(phone.biometricPill.root.hidden, true)
})

test('Shake gesture logs device.shake, animates host hook, dispatches to active session and works over control bridge', async () => {
  const env = makeMockDOM()
  const root = env.makeEl('div')
  const device = byId.get('iphone-15')
  const app = { id: 'com.example.notes', title: 'Notes', engine: 'IPA' }
  const hostShakes = []
  const sessionEvents = []
  const phone = new env.Phone({
    get: () => ({
      device,
      display: metrics(device),
      apps: [app],
      available: [app],
      app,
      tasks: [app],
      session: {
        capture: () => null,
        event: (type, value) => sessionEvents.push({ type, value: JSON.parse(value) }),
      },
    }),
    screen() {},
    launch() {},
    install() {},
    close() {},
    preview: () => null,
    update() {},
    receive() {},
    importBuild() {},
    shake: ev => hostShakes.push(ev),
  }, root)
  phone.go('app')

  const event = phone.triggerShake('shortcut')
  assert.equal(event.app, app.id)
  assert.equal(event.source, 'shortcut')
  assert.equal(hostShakes.length, 1)
  assert.equal(sessionEvents.length, 1)
  assert.equal(sessionEvents[0].type, 'device.shake')
  assert.equal(sessionEvents[0].value.source, 'shortcut')
  assert.ok(phone.services.events.some(e => e.type === 'device.shake' && e.app === app.id))

  // Also test WebSocket control bridge shake + biometrics commands
  let ws
  const replies = []
  const wsCtx = {
    document: env.document,
    window: env.window,
    sessionStorage: makeStorage(),
    crypto,
    performance,
    queueMicrotask,
    clearTimeout: env.window.clearTimeout,
    setTimeout: env.window.setTimeout,
    requestAnimationFrame: () => 1,
    URLSearchParams,
    location: { host: 'sim.local', hash: '' },
    Image: class {},
    Path2D: class {},
    XMLSerializer: class { serializeToString() { return '<svg/>' } },
    WebSocket: class {
      static OPEN = 1
      readyState = 1
      constructor() { ws = this }
      send(raw) { replies.push(JSON.parse(raw)) }
      close() { this.readyState = 3 }
    },
  }
  runInNewContext(bundle, wsCtx)
  wsCtx.hostSim.control({
    get: () => ({ app: app.id, device, display: metrics(device), state: 'live', runtime: 'ios', angle: 0, screen: 'app', meter: { fps: 60 } }),
    phone,
    gestures: {},
    apps: () => [app],
    install: async () => {},
    select() {},
    fold() {},
    restart() {},
    key() {},
    connected() {},
  })

  await ws.onmessage({ data: JSON.stringify({ id: '1', name: 'shake', args: {} }) })
  assert.deepEqual(replies.pop(), { id: '1', result: { ok: true, event: 'device.shake' } })
  assert.equal(hostShakes.length, 2)
  assert.equal(hostShakes[1].source, 'agent')

  await ws.onmessage({ data: JSON.stringify({ id: '2', name: 'biometrics', args: { enrolled: true, match: true } }) })
  const bioReply = replies.pop()
  assert.equal(bioReply.id, '2')
  assert.equal(bioReply.result.ok, true)
  assert.equal(bioReply.result.result, 'matched')
})

test('SimulatorControls wires Dark Mode, Reduce Motion, Dynamic Type presets, Biometrics, Actions and Quick Push Tester', () => {
  const env = makeMockDOM()
  const services = new env.Services(env.sessionStorage)
  const container = env.makeEl('aside')
  const device = byId.get('iphone-15')
  const app = { id: 'com.example.chat', title: 'Chat', engine: 'IPA' }
  const calls = []
  const notices = []
  let kbVisible = false

  const controls = new env.SimulatorControls(container, {
    services,
    getDevice: () => device,
    getApp: () => app,
    biometricKind: () => 'faceId',
    onScreenshot: () => calls.push('screenshot'),
    onShake: () => calls.push('shake'),
    onToggleKeyboard: () => { kbVisible = !kbVisible; calls.push('keyboard') },
    isKeyboardVisible: () => kbVisible,
    onBiometrics: matched => {
      calls.push(matched ? 'bio-match' : 'bio-fail')
      return services.authenticateBiometrics(matched, app.id, 'faceId')
    },
    onNotice: msg => notices.push(msg),
  })

  // Hardware action buttons
  container.querySelector('[data-action="screenshot"]').onclick()
  container.querySelector('[data-action="shake"]').onclick()
  container.querySelector('[data-action="keyboard"]').onclick()
  assert.deepEqual(calls, ['screenshot', 'shake', 'keyboard'])
  assert.equal(container.querySelector('[data-action="keyboard"]').getAttribute('aria-pressed'), 'true')

  // Accessibility & Appearance controls broadcast via services
  const darkBox = container.querySelector('#sim-dark')
  darkBox.checked = true
  darkBox.onchange()
  assert.equal(services.state.hardware.dark, true)

  const reduceBox = container.querySelector('#sim-reduce-motion')
  reduceBox.checked = true
  reduceBox.onchange()
  assert.equal(services.state.hardware.reduceMotion, true)

  const dynSelect = container.querySelector('#sim-dynamic-type')
  assert.deepEqual(dynSelect.children.map(o => o.textContent), ['Small', 'Default', 'Large', 'Accessibility'])
  dynSelect.value = '1.5'
  dynSelect.onchange()
  assert.equal(services.state.hardware.fontScale, 1.5)
  assert.equal(env.dynamicTypePresetForScale(1.5), 'accessibility')
  assert.equal(env.dynamicTypePresetForScale(0.85), 'small')
  assert.equal(env.dynamicTypePresetForScale(1.2), 'large')

  // Biometrics buttons & Enrolled toggle
  const bioMatch = container.querySelector('#sim-bio-match')
  const bioFail = container.querySelector('#sim-bio-fail')
  const bioEnrolled = container.querySelector('#sim-bio-enrolled')
  bioMatch.onclick()
  assert.match(container.querySelector('#sim-bio-status').textContent, /Face ID matched/)
  bioFail.onclick()
  assert.match(container.querySelector('#sim-bio-status').textContent, /Face ID not recognized/)
  bioEnrolled.checked = false
  bioEnrolled.onchange()
  assert.equal(services.biometrics.enrolled, false)
  assert.match(container.querySelector('#sim-bio-status').textContent, /Not enrolled/)

  // Quick Push Notification Tester delivers custom title & body via services.deliver
  const titleInput = container.querySelector('#sim-push-title')
  const bodyInput = container.querySelector('#sim-push-body')
  titleInput.value = 'New Message'
  bodyInput.value = 'Liquid Glass is live!'
  const delivered = controls.sendPush()
  assert.equal(delivered.delivered, true)
  assert.equal(delivered.protocol, 'apns')
  assert.equal(services.state.notifications[0].title, 'New Message')
  assert.equal(services.state.notifications[0].body, 'Liquid Glass is live!')
  assert.match(notices.at(-1), /Notification sent to Chat/)
})

test('web/style.css defines iOS 26 Liquid Glass software keyboard, Face ID pill, bezel shake and reduced-motion rules', () => {
  const css = readFileSync(new URL('../web/style.css', import.meta.url), 'utf8')
  assert.match(css, /\.ios-soft-keyboard\{/)
  assert.match(css, /\.ios-kbd-dock\{[\s\S]*backdrop-filter:\s*blur\(28px\)\s+saturate\(185%\)/)
  assert.match(css, /\.ios-kbd-key-return\{[\s\S]*linear-gradient/)
  assert.match(css, /\.ios-biometric-pill\{[\s\S]*backdrop-filter:\s*blur\(28px\)\s+saturate\(185%\)/)
  assert.match(css, /\.ios-biometric-pill\[data-state=matched\]/)
  assert.match(css, /\.ios-biometric-pill\[data-state=failed\]/)
  assert.match(css, /@keyframes ios-device-shake\{[\s\S]*translate:/)
  assert.match(css, /#device\.shaking:not\(\[data-reduced-motion=true\]\)/)
  assert.match(css, /#sim-controls section\{/)
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)[\s\S]*\.ios-soft-keyboard[\s\S]*\.ios-biometric-pill[\s\S]*#device\.shaking/)
})
