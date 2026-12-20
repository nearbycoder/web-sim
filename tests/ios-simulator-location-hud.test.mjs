import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'
import { build, buildSync } from 'esbuild'
import { byId, metrics } from '../runtime/devices.mjs'

const simBundle = buildSync({
  stdin: {
    contents: `
      export { Services, SIMULATOR_LOCATIONS, matchLocationPreset } from './web/services'
      export { Phone, FpsHud, SimulatorControls, formatFpsHud, fpsHudTier } from './web/system'
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'iife',
  globalName: 'simHost',
  write: false,
}).outputFiles[0].text

const mainBundle = (await build({
  stdin: {
    contents: `
      import './web/main'
      export { deviceRules } from './runtime/devices.mjs'
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'iife',
  globalName: 'mainBoot',
  loader: { '.css': 'empty' },
  write: false,
  plugins: [{
    name: 'guest-endpoints',
    setup(b) {
      b.onResolve({ filter: /^\.\/(android|compose|dex|dex-preferences\.mjs|ios|swiftsource|unity)$/ }, args =>
        args.kind === 'dynamic-import' ? { path: args.path.slice(2), namespace: 'guest' } : undefined)
      b.onLoad({ filter: /.*/, namespace: 'guest' }, ({ path }) => {
        const name = path === 'dex-preferences.mjs' ? 'openDexPreferences' : path === 'dex' ? 'dexActivity' : path
        return { contents: 'export const ' + name + '=launch=>globalThis.mount(launch)' }
      })
    },
  }],
})).outputFiles[0].text

function makeStorage() {
  const data = new Map()
  let writes = 0
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { writes++; data.set(key, String(value)) },
    get writes() { return writes },
    resetWrites() { writes = 0 },
  }
}

function makeMockDOM(initialHidden = false) {
  const docListeners = new Map()
  const winListeners = new Map()
  const rafCallbacks = new Map()
  let rafSerial = 0
  let cancelledRafs = 0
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
      focus() { activeElement = this },
      blur() { if (activeElement === this) activeElement = null },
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
    hidden: initialHidden,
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
    emit(type) {
      for (const fn of [...(docListeners.get(type) || [])]) fn({ type })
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

  const storage = makeStorage()
  const sandbox = {
    document,
    window,
    sessionStorage: storage,
    crypto,
    performance,
    queueMicrotask,
    clearTimeout: id => timers.delete(id),
    setTimeout: window.setTimeout,
    requestAnimationFrame(fn) {
      const id = ++rafSerial
      rafCallbacks.set(id, fn)
      return id
    },
    cancelAnimationFrame(id) {
      if (rafCallbacks.delete(id)) cancelledRafs++
    },
    URLSearchParams,
    location: { host: 'sim.local', hash: '' },
    Image: class { complete = true; naturalWidth = 96 },
    Path2D: class {},
    XMLSerializer: class { serializeToString() { return '<svg/>' } },
  }
  runInNewContext(simBundle, sandbox)

  function stepRaf(timestamp) {
    const pending = [...rafCallbacks.entries()]
    rafCallbacks.clear()
    for (const [, fn] of pending) fn(timestamp)
  }

  return {
    ...sandbox.simHost,
    document,
    window,
    makeEl,
    storage,
    rafCallbacks,
    get cancelledRafs() { return cancelledRafs },
    stepRaf,
  }
}

test('SIMULATOR_LOCATIONS defines all 5 Xcode Simulator presets with exact coordinates', () => {
  const env = makeMockDOM()
  const { SIMULATOR_LOCATIONS, matchLocationPreset } = env

  assert.deepEqual(Object.keys(SIMULATOR_LOCATIONS), [
    'cupertino',
    'san_francisco',
    'new_york',
    'london',
    'tokyo',
  ])
  assert.deepEqual({ ...SIMULATOR_LOCATIONS.cupertino }, {
    preset: 'cupertino',
    name: 'Apple Park',
    latitude: 37.3346,
    longitude: -122.009,
  })
  assert.deepEqual({ ...SIMULATOR_LOCATIONS.san_francisco }, {
    preset: 'san_francisco',
    name: 'San Francisco',
    latitude: 37.7749,
    longitude: -122.4194,
  })
  assert.deepEqual({ ...SIMULATOR_LOCATIONS.new_york }, {
    preset: 'new_york',
    name: 'New York',
    latitude: 40.7128,
    longitude: -74.006,
  })
  assert.deepEqual({ ...SIMULATOR_LOCATIONS.london }, {
    preset: 'london',
    name: 'London',
    latitude: 51.5074,
    longitude: -0.1278,
  })
  assert.deepEqual({ ...SIMULATOR_LOCATIONS.tokyo }, {
    preset: 'tokyo',
    name: 'Tokyo',
    latitude: 35.6762,
    longitude: 139.6503,
  })

  assert.equal(matchLocationPreset(37.3349, -122.0090)?.preset, 'cupertino')
  assert.equal(matchLocationPreset(35.6762, 139.6503)?.preset, 'tokyo')
  assert.equal(matchLocationPreset(48.8566, 2.3522), undefined)
})

test('Services.setLocation persists across reload, fires onLocation hook, clamps coords, and preserves zero-write constructor restore', () => {
  const env = makeMockDOM()
  const storage = makeStorage()

  // Fresh Services constructor performs zero storage writes
  const services = new env.Services(storage)
  assert.equal(storage.writes, 0, 'Fresh Services constructor must not write to storage')
  assert.equal(services.location.preset, 'cupertino')
  assert.equal(services.location.name, 'Apple Park')

  const hookCalls = []
  services.onLocation = loc => hookCalls.push(loc)

  // Set preset by object
  const tokyo = services.setLocation(env.SIMULATOR_LOCATIONS.tokyo, 'com.example.maps')
  assert.deepEqual({ ...tokyo }, {
    preset: 'tokyo',
    name: 'Tokyo',
    latitude: 35.6762,
    longitude: 139.6503,
  })
  assert.equal(services.state.hardware.latitude, 35.6762)
  assert.equal(services.state.hardware.longitude, 139.6503)
  assert.equal(hookCalls.length, 1)
  assert.deepEqual({ ...hookCalls[0] }, { ...tokyo })
  assert.ok(services.events.some(e => e.type === 'device.location' && e.app === 'com.example.maps' && e.detail.preset === 'tokyo'))

  // Location privacy: describe() still hides coordinates unless location permission is granted
  assert.equal(services.describe('com.example.maps').location, null)
  services.decide({ id: 'com.example.maps', title: 'Maps' }, 'location', 'granted')
  assert.deepEqual({ ...services.describe('com.example.maps').location }, {
    latitude: 35.6762,
    longitude: 139.6503,
  })

  // Reload from storage: zero-write constructor restore preserves saved location
  storage.resetWrites()
  const reloaded = new env.Services(storage)
  assert.equal(storage.writes, 0, 'Restoring Services from storage must not perform any writes')
  assert.deepEqual({ ...reloaded.location }, { ...tokyo })
  assert.equal(reloaded.state.hardware.latitude, 35.6762)
  assert.equal(reloaded.state.hardware.longitude, 139.6503)

  // Custom location + clamping out-of-range coordinates
  const custom = reloaded.setLocation({
    preset: 'custom',
    name: 'Paris',
    latitude: 48.8566,
    longitude: 2.3522,
  })
  assert.deepEqual({ ...custom }, { preset: 'custom', name: 'Paris', latitude: 48.8566, longitude: 2.3522 })
  storage.resetWrites()
  const reloadedCustom = new env.Services(storage)
  assert.equal(storage.writes, 0)
  assert.deepEqual({ ...reloadedCustom.location }, { ...custom })

  const clamped = reloadedCustom.setLocation({ preset: 'custom', latitude: 120, longitude: -250, name: 'Clamped' })
  assert.equal(clamped.latitude, 90)
  assert.equal(clamped.longitude, -180)
})

test('Phone.setLocation emits session.event("location", JSON) and logs device.location for active apps', () => {
  const env = makeMockDOM()
  const root = env.makeEl('div')
  const device = byId.get('iphone-15')
  const app = { id: 'com.example.runner', title: 'Runner', engine: 'IPA' }
  const sessionEvents = []
  const hostLocations = []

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
    location: loc => hostLocations.push(loc),
  }, root)

  phone.go('app')
  const applied = phone.setLocation(env.SIMULATOR_LOCATIONS.london)
  assert.deepEqual({ ...applied }, {
    preset: 'london',
    name: 'London',
    latitude: 51.5074,
    longitude: -0.1278,
  })
  assert.equal(hostLocations.length, 1)
  assert.deepEqual({ ...hostLocations[0] }, { ...applied })
  assert.equal(sessionEvents.length, 1)
  assert.equal(sessionEvents[0].type, 'location')
  assert.deepEqual({ ...sessionEvents[0].value }, { ...applied })
  assert.ok(phone.services.events.some(e => e.type === 'device.location' && e.app === app.id && e.detail.name === 'London'))

  // On Home screen, setLocation still persists and logs under 'system', without spamming an inactive app session
  phone.go('home')
  const ny = phone.setLocation('new_york')
  assert.equal(ny.preset, 'new_york')
  assert.equal(sessionEvents.length, 1)
  assert.ok(phone.services.events.some(e => e.type === 'device.location' && e.app === 'system' && e.detail.preset === 'new_york'))
})

test('SimulatorControls wires Location preset/custom inputs, Audio Mute toggle, and Show FPS HUD toggle', () => {
  const env = makeMockDOM()
  const services = new env.Services(env.storage)
  const container = env.makeEl('aside')
  const stage = env.makeEl('div')
  const device = byId.get('iphone-15')
  const app = { id: 'com.example.maps', title: 'Maps', engine: 'IPA' }
  const notices = []
  const locations = []
  let muted = true
  let audioToggles = 0

  const fpsHud = new env.FpsHud(stage)
  const controls = new env.SimulatorControls(container, {
    services,
    getDevice: () => device,
    getApp: () => app,
    biometricKind: () => 'faceId',
    onScreenshot() {},
    onShake() {},
    onToggleKeyboard() {},
    isKeyboardVisible: () => false,
    onBiometrics: m => services.authenticateBiometrics(m, app.id, 'faceId'),
    onLocation: loc => {
      const saved = services.setLocation(loc, app.id)
      locations.push(saved)
      return saved
    },
    isMuted: () => muted,
    onToggleAudio: () => { muted = !muted; audioToggles++ },
    isFpsHudVisible: () => fpsHud.visible,
    onToggleFpsHud: visible => { fpsHud.setEnabled(visible) },
    onNotice: msg => notices.push(msg),
  })

  // Preset dropdown lists Apple Park, San Francisco, New York, London, Tokyo, Custom
  const presetSelect = container.querySelector('#sim-location-preset')
  assert.deepEqual(presetSelect.children.map(o => o.textContent), [
    'Apple Park',
    'San Francisco',
    'New York',
    'London',
    'Tokyo',
    'Custom',
  ])
  const latInput = container.querySelector('#sim-location-lat')
  const lonInput = container.querySelector('#sim-location-lon')
  const applyBtn = container.querySelector('#sim-location-apply')
  const statusEl = container.querySelector('#sim-location-status')

  // Selecting San Francisco applies preset and updates Lat/Lon & status
  presetSelect.value = 'san_francisco'
  presetSelect.onchange()
  assert.equal(locations.at(-1).preset, 'san_francisco')
  assert.equal(latInput.value, '37.7749')
  assert.equal(lonInput.value, '-122.4194')
  assert.match(statusEl.textContent, /San Francisco · 37\.7749, -122\.4194/)

  // Editing Lat/Lon switches preset to Custom and Apply sends custom location
  latInput.value = '48.8566'
  lonInput.value = '2.3522'
  latInput.oninput()
  assert.equal(presetSelect.value, 'custom')
  applyBtn.onclick()
  assert.deepEqual({ ...locations.at(-1) }, {
    preset: 'custom',
    name: 'Custom',
    latitude: 48.8566,
    longitude: 2.3522,
  })
  assert.match(statusEl.textContent, /Custom · 48\.8566, 2\.3522/)

  // Out-of-range coordinates are rejected cleanly with notice
  const countBefore = locations.length
  latInput.value = '999'
  lonInput.value = '0'
  assert.equal(controls.applyLocation(), null)
  assert.equal(locations.length, countBefore)
  assert.match(notices.at(-1), /valid latitude/i)

  // Audio Mute / Unmute toggle syncs cleanly
  const audioBtn = container.querySelector('#sim-audio-mute')
  assert.equal(audioBtn.textContent, 'Audio: Muted')
  assert.equal(audioBtn.getAttribute('aria-pressed'), 'true')
  audioBtn.onclick()
  assert.equal(audioToggles, 1)
  assert.equal(muted, false)
  assert.equal(audioBtn.textContent, 'Audio: On')
  assert.equal(audioBtn.getAttribute('aria-pressed'), 'false')
  audioBtn.onclick()
  assert.equal(muted, true)
  assert.equal(audioBtn.textContent, 'Audio: Muted')

  // Show FPS HUD toggle starts off (0 rAFs), enables HUD, and stops rAF immediately when turned off
  const fpsCheckbox = container.querySelector('#sim-fps-hud')
  assert.equal(fpsCheckbox.checked, false)
  assert.equal(fpsHud.visible, false)
  assert.equal(env.rafCallbacks.size, 0)

  fpsCheckbox.checked = true
  fpsCheckbox.onchange()
  assert.equal(fpsHud.visible, true)
  assert.equal(fpsHud.root.hidden, false)
  assert.equal(env.rafCallbacks.size, 1)

  fpsCheckbox.checked = false
  fpsCheckbox.onchange()
  assert.equal(fpsHud.visible, false)
  assert.equal(fpsHud.root.hidden, true)
  assert.equal(env.rafCallbacks.size, 0)
  fpsHud.dispose()
})

test('FpsHud formats FPS & frame time, classifies green/amber/red tiers, and stops rAF on hide, visibilitychange, and dispose', () => {
  const env = makeMockDOM()
  assert.equal(env.formatFpsHud(60, 16.64), '60 FPS · 16.6 ms')
  assert.equal(env.formatFpsHud(0, 0), '-- FPS · --.- ms')
  assert.equal(env.fpsHudTier(60), 'good')
  assert.equal(env.fpsHudTier(45), 'warn')
  assert.equal(env.fpsHudTier(20), 'poor')
  assert.equal(env.fpsHudTier(0), 'idle')

  const stage = env.makeEl('div')
  const hud = new env.FpsHud(stage)
  assert.equal(hud.root.id, 'ios-fps-hud')
  assert.equal(hud.root.hidden, true)
  assert.equal(hud.active, false)
  assert.equal(env.rafCallbacks.size, 0)

  // Enable and drive 60 FPS frames (16.6 ms)
  hud.show()
  assert.equal(hud.root.hidden, false)
  assert.equal(hud.active, true)
  assert.equal(env.rafCallbacks.size, 1)

  let t = 100
  env.stepRaf(t)
  t += 16.6
  env.stepRaf(t)
  assert.equal(hud.root.getAttribute('data-tier'), 'good')
  assert.equal(hud.root.querySelector('.ios-fps-readout').textContent, '60 FPS · 16.6 ms')

  // Drop to ~40 FPS (25 ms) over window -> amber ('warn')
  hud.hide()
  assert.equal(hud.active, false)
  assert.equal(env.rafCallbacks.size, 0)
  assert.ok(env.cancelledRafs >= 1)

  hud.show()
  t = 1000
  env.stepRaf(t)
  t += 25
  env.stepRaf(t)
  assert.equal(hud.root.getAttribute('data-tier'), 'warn')
  assert.equal(hud.root.querySelector('.ios-fps-readout').textContent, '40 FPS · 25.0 ms')

  // Drop to 20 FPS (50 ms) -> red ('poor')
  hud.hide()
  hud.show()
  t = 2000
  env.stepRaf(t)
  t += 50
  env.stepRaf(t)
  assert.equal(hud.root.getAttribute('data-tier'), 'poor')
  assert.equal(hud.root.querySelector('.ios-fps-readout').textContent, '20 FPS · 50.0 ms')

  // Document becoming hidden pauses rAF immediately; returning resumes rAF
  env.document.hidden = true
  env.document.emit('visibilitychange')
  assert.equal(hud.visible, true)
  assert.equal(hud.active, false)
  assert.equal(env.rafCallbacks.size, 0)

  env.document.hidden = false
  env.document.emit('visibilitychange')
  assert.equal(hud.active, true)
  assert.equal(env.rafCallbacks.size, 1)

  // Dispose stops rAF permanently and unsubscribes from visibilitychange
  hud.dispose()
  assert.equal(hud.visible, false)
  assert.equal(hud.active, false)
  assert.equal(env.rafCallbacks.size, 0)
  env.document.emit('visibilitychange')
  assert.equal(env.rafCallbacks.size, 0)
})

test('main.ts boots with #sound synced to SimulatorControls and #ios-fps-hud off by default', async () => {
  const html = readFileSync('public/index.html', 'utf8')
  const nodes = new Map()
  const frames = new Map()
  const saved = new Map()
  const soundCalls = []
  let socket
  let ticket = 0

  function makeEvents() {
    const map = new Map()
    return {
      addEventListener(name, fn) { if (!map.has(name)) map.set(name, new Set()); map.get(name).add(fn) },
      removeEventListener(name, fn) { map.get(name)?.delete(fn) },
      emit(name) { for (const fn of map.get(name) || []) fn() },
    }
  }

  function makeEl(tag) {
    const context = new Proxy({
      createLinearGradient: () => ({ addColorStop() {} }),
      measureText: text => ({ width: text.length * 6 }),
      fillRect() {},
    }, { get: (o, k) => o[k] ?? (() => {}) })
    const classes = new Set()
    const attrs = new Map()
    const el = {
      tagName: tag.toUpperCase(),
      id: '',
      value: '',
      checked: false,
      hidden: false,
      children: [],
      style: { setProperty(k, v) { this[k] = v }, removeProperty(k) { delete this[k] } },
      dataset: {},
      ...makeEvents(),
      clientWidth: 900,
      clientHeight: 760,
      classList: {
        add: n => classes.add(n),
        remove: n => classes.delete(n),
        contains: n => classes.has(n),
        toggle: (n, b) => (b ? classes.add(n) : classes.delete(n)),
      },
      getContext: () => context,
      append(...items) {
        for (const item of items) {
          this.children.push(item)
          if (item && typeof item === 'object' && item.id) nodes.set(item.id, item)
        }
      },
      appendChild(item) { this.append(item); return item },
      replaceChildren(...items) { this.children = items },
      setAttribute(k, v) {
        attrs.set(k, String(v))
        this[k] = String(v)
        if (k === 'id') nodes.set(String(v), this)
      },
      getAttribute(k) { return attrs.get(k) ?? null },
      removeAttribute(k) { attrs.delete(k); delete this[k] },
      querySelector(sel) {
        if (sel.startsWith('#')) return nodes.get(sel.slice(1)) ?? null
        for (const c of this.children) {
          if (c && typeof c === 'object') {
            if (c.tagName?.toLowerCase() === sel.toLowerCase()) return c
            const nested = c.querySelector?.(sel)
            if (nested) return nested
          }
        }
        return makeEl('span')
      },
      click() { this.onclick?.() },
      remove() {},
      scrollTo() {},
      focus() {},
    }
    return el
  }

  for (const [, tag, id, attrs] of html.matchAll(/<([a-z0-9]+)\b[^>]*?\bid="([^"]+)"([^>]*)>/g)) {
    const el = makeEl(tag)
    el.id = id
    el.hidden = /\bhidden\b/.test(attrs)
    nodes.set(id, el)
  }

  const doc = {
    ...makeEvents(),
    hidden: false,
    createElement: makeEl,
    createElementNS: (_, tag) => makeEl(tag),
    getElementById: id => nodes.get(id),
    querySelectorAll: () => [],
    querySelector: () => makeEl('div'),
    documentElement: makeEl('html'),
    body: makeEl('body'),
  }
  const win = { ...makeEvents(), setTimeout: () => 1 }
  const loc = new URL('http://isolated.invalid/?app=demo')
  const realm = {
    URL, URLSearchParams, document: doc, window: win, location: loc,
    Image: class { complete = true; naturalWidth = 96 },
    XMLSerializer: class { serializeToString() { return '<svg/>' } },
    Path2D: class {},
    crypto,
    performance: { now: () => 0 },
    history: { replaceState(_s, _t, u) { loc.href = u } },
    matchMedia: () => ({ matches: false }),
    ResizeObserver: class { observe() {} },
    sessionStorage: { getItem: k => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) },
    AbortController, queueMicrotask, clearTimeout, setTimeout: () => 1,
    requestAnimationFrame(fn) { frames.set(++ticket, fn); return ticket },
    cancelAnimationFrame: id => frames.delete(id),
    WebSocket: class {
      static OPEN = 1
      readyState = 1
      constructor() { socket = this }
      send() {}
      close() { this.readyState = 3; this.onclose?.() }
    },
    fetch: async () => ({ ok: true, json: async () => ({ builds: [{ id: 'demo', title: 'Demo', engine: 'Unity', version: '1' }] }) }),
    mount(launch) {
      queueMicrotask(launch.ready)
      return {
        framebuffer: () => ({ width: launch.display.px, height: launch.display.py }),
        capture: () => null,
        dispose() {},
        sound(muted) { soundCalls.push(muted) },
        resize() {},
        key() {},
        event() {},
      }
    },
  }

  runInNewContext(mainBundle, realm)
  await setImmediate()
  assert.ok(socket)

  // FPS HUD is mounted in #stage and hidden by default
  const hudEl = nodes.get('ios-fps-hud')
  assert.ok(hudEl, 'Expected #ios-fps-hud to be mounted in #stage')
  assert.equal(hudEl.hidden, true)

  // #sound toolbar button and #sim-audio-mute stay synced
  const audioBtn = nodes.get('sim-audio-mute')
  assert.ok(audioBtn)
  assert.equal(realm.mainBoot.deviceRules.muted(), true)
  assert.equal(audioBtn.textContent, 'Audio: Muted')

  nodes.get('sound').click()
  assert.equal(realm.mainBoot.deviceRules.muted(), false)
  assert.equal(audioBtn.textContent, 'Audio: On')
  assert.equal(soundCalls.at(-1), false)

  audioBtn.onclick()
  assert.equal(realm.mainBoot.deviceRules.muted(), true)
  assert.equal(audioBtn.textContent, 'Audio: Muted')
  assert.equal(soundCalls.at(-1), true)

  win.emit('pagehide')
})

test('web/style.css defines Liquid Glass FPS HUD pill, status dot tiers, coordinate grid, and reduced-motion guard', () => {
  const css = readFileSync(new URL('../web/style.css', import.meta.url), 'utf8')
  assert.match(css, /#ios-fps-hud,\s*\.ios-fps-hud\{[\s\S]*pointer-events:\s*none/)
  assert.match(css, /#ios-fps-hud,\s*\.ios-fps-hud\{[\s\S]*backdrop-filter:\s*blur\(28px\)\s+saturate\(185%\)/)
  assert.match(css, /\.ios-fps-hud\[data-tier=good\]\s+\.ios-fps-dot\{[\s\S]*#34c759/)
  assert.match(css, /\.ios-fps-hud\[data-tier=warn\]\s+\.ios-fps-dot\{[\s\S]*#ff9f0a/)
  assert.match(css, /\.ios-fps-hud\[data-tier=poor\]\s+\.ios-fps-dot\{[\s\S]*#ff453a/)
  assert.match(css, /\.sim-coord-grid\{[\s\S]*grid-template-columns:\s*repeat\(2/)
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)[\s\S]*\.ios-fps-hud/)
})
