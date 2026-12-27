import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { build, buildSync } from 'esbuild'
import { byId, metrics } from '../runtime/devices.mjs'

const wave8Bundle = buildSync({
  stdin: {
    contents: `
      export {
        ACCENT_LETTERS,
        ACCENT_POPUP_TABLE,
        ACCENT_TABLE,
        BACKSPACE_REPEAT_DELAY_MS,
        BACKSPACE_REPEAT_INTERVAL_MS,
        LONG_PRESS_ACCENT_DELAY_MS,
        SoftKeyboard,
        SPACEBAR_SCRUB_THRESHOLD_PX,
        accentsFor,
        computeSafeAreaGeometry,
        renderSafeAreaOverlay,
        scrubSpacebarCaret,
      } from './web/system'
      export {
        CONSOLE_FILTER_CHIPS,
        DEFAULT_VISION_FILTER,
        DEFAULT_WORKSPACE_PREFERENCES,
        DEVICE_PRESETS,
        DEVICE_PRESET_MAP,
        NETWORK_METHOD_FILTERS,
        NETWORK_STATUS_FILTERS,
        VISION_FILTERS,
        VISION_FILTER_MODES,
        WORKSPACE_PREFERENCES_KEY,
        applyVisionFilter,
        buildConsoleExport,
        buildCurlCommand,
        clearWorkspacePreferences,
        computeDevicePresetDelta,
        consoleEventCategory,
        consoleEventSeverity,
        controlAtClientPoint,
        controlPointFromClient,
        curlForNetworkEntry,
        deviceForPreset,
        devicePointFromClient,
        devicePresetForDevice,
        filterConsoleEvents,
        filterNetworkEntries,
        formatConsoleEventsJson,
        formatConsoleEventsLog,
        formatCurlCommand,
        formatDevicePresetDelta,
        formatNetworkResponsePreview,
        hasWorkspacePreferences,
        hitTestControl,
        loadWorkspacePreferences,
        networkEntryCurl,
        networkEntryUrl,
        networkRequestHeaders,
        networkResponseDetails,
        networkResponseHeaders,
        normalizeDevicePresetId,
        normalizeVisionFilter,
        normalizeWorkspacePreferences,
        pickControlAt,
        readWorkspacePreferences,
        renderVisionFilterDefs,
        resolveDevicePreset,
        saveWorkspacePreferences,
        updateWorkspacePreferences,
        visionFilterCss,
        visionFilterMatrix,
      } from './web/dom'
      export {
        FRAME_BUDGET_MS,
        FRAME_HISTORY_LIMIT,
        FrameMeter,
        JANK_16_7_MS,
        JANK_33_3_MS,
        buildPerformanceExport,
        computeFrameBreakdown,
        computeJankCounts,
        formatPerformanceCsv,
        formatPerformanceCsv as perfCsv,
        formatPerformanceJson,
        performanceCsv,
        performanceJson,
        performanceToCsv,
        performanceToJson,
      } from './web/performance'
      export {
        computePngStripLayout,
        exportPngStrip,
        exportRecordingPngStrip,
        getRecordingFrames,
        getRecordingStatus,
        isRecording,
        isRecordingPaused,
        pauseRecording,
        recordingFileExtension,
        recordingFileName,
        renderPngStrip,
        resumeRecording,
        startRecording,
        stopRecordingAsync,
        toggleRecordingPause,
      } from './web/capture'
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'iife',
  globalName: 'wave8',
  write: false,
}).outputFiles[0].text

const mainBundle = (await build({
  stdin: {
    contents: `import './web/main'`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'iife',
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

function makeElementFixture(options = {}) {
  const documentRef = options.document ?? null
  const attrs = new Map()
  const classes = new Set()
  const events = new Map()
  const children = []
  const queries = new Map()
  let now = 100
  let nextTimer = 1
  const timers = new Map()
  const el = {
    tagName: (options.tag || 'div').toUpperCase(),
    id: options.id || '',
    children,
    dataset: {},
    style: {
      setProperty(name, value) { this[name] = String(value) },
      removeProperty(name) { delete this[name] },
    },
    hidden: false,
    value: '',
    checked: false,
    textContent: '',
    selectionStart: 0,
    selectionEnd: 0,
    isConnected: true,
    disabled: false,
    title: '',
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
      addClass(name) { classes.add(name) },
    },
    setAttribute(name, value) {
      attrs.set(name, String(value))
      this[name] = String(value)
      if (name === 'id' && documentRef?.nodes) documentRef.nodes.set(String(value), this)
    },
    getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null },
    removeAttribute(name) { attrs.delete(name) },
    addEventListener(name, fn) {
      if (!events.has(name)) events.set(name, new Set())
      events.get(name).add(fn)
    },
    removeEventListener(name, fn) { events.get(name)?.delete(fn) },
    dispatchEvent(evt) {
      const list = events.get(evt.type)
      if (list) for (const fn of [...list]) fn(evt)
      this['on' + evt.type]?.(evt)
      return !evt.defaultPrevented
    },
    append(...nodes) {
      for (const node of nodes) {
        children.push(node)
        if (node?.id && documentRef?.nodes) documentRef.nodes.set(node.id, node)
      }
    },
    appendChild(node) { this.append(node); return node },
    insertBefore(node, before) {
      const index = before ? children.indexOf(before) : -1
      if (index >= 0) children.splice(index, 0, node)
      else children.push(node)
      if (node?.id && documentRef?.nodes) documentRef.nodes.set(node.id, node)
      return node
    },
    replaceChildren(...nodes) {
      children.length = 0
      for (const node of nodes) {
        children.push(node)
        if (node?.id && documentRef?.nodes) documentRef.nodes.set(node.id, node)
      }
    },
    remove() { this.isConnected = false },
    querySelector(sel) {
      if (sel.startsWith('#')) return documentRef?.nodes?.get(sel.slice(1)) ?? null
      if (sel.startsWith('.')) {
        const cls = sel.slice(1)
        for (const child of children) if (child?.classList?.contains?.(cls)) return child
        if (!queries.has(sel)) {
          const child = makeElementFixture({ tag: 'div', document: documentRef })
          child.className = cls
          children.push(child)
          queries.set(sel, child)
        }
        return queries.get(sel)
      }
      if (!queries.has(sel)) {
        const child = makeElementFixture({ tag: sel, document: documentRef })
        children.push(child)
        queries.set(sel, child)
      }
      return queries.get(sel)
    },
    querySelectorAll() { return [] },
    getBoundingClientRect() {
      if (this.id === 'stage') return { left: 100, top: 64, width: 800, height: 700, right: 900, bottom: 764 }
      if (this.id === 'screen') return { left: 260, top: 100, width: 393, height: 852, right: 653, bottom: 952 }
      if (this.tagName === 'BUTTON' && this.getAttribute('data-key') === 'space') {
        return { left: 20, top: 100, width: 240, height: 40, right: 260, bottom: 140 }
      }
      return { left: 20, top: 100, width: 32, height: 40, right: 52, bottom: 140 }
    },
    focus() { if (documentRef) documentRef.activeElement = this },
    blur() { if (documentRef?.activeElement === this) documentRef.activeElement = null },
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end },
    scrollIntoView() {},
    scrollTo() {},
    showModal() { this.open = true },
    close() { this.open = false },
    click() {
      const tag = this.tagName
      if (tag === 'A' && options.onDownload) options.onDownload(this)
      this.onclick?.()
    },
    getContext() {
      const ctx = new Proxy({
        fillStyle: '#000',
        strokeStyle: '#000',
        measureText: text => ({ width: String(text).length * 8 }),
        createLinearGradient: () => ({ addColorStop() {} }),
        canvas: null,
      }, { get: (o, k) => o[k] ?? (() => {}) })
      return ctx
    },
  }
  return el
}

function makeKeyboardFixture() {
  const doc = { activeElement: null, hidden: false, nodes: new Map() }
  const docListeners = new Map()
  const winListeners = new Map()
  let now = 1000
  let nextTimer = 1
  const timers = new Map()
  function makeElement(tag) {
    const el = makeElementFixture({ tag, document: doc })
    el.focus = () => {
      doc.activeElement = el
      doc.dispatchEvent({ type: 'focusin', target: el })
    }
    el.blur = () => {
      if (doc.activeElement === el) doc.activeElement = null
      doc.dispatchEvent({ type: 'focusout', target: el })
    }
    return el
  }
  doc.createElement = makeElement
  doc.createElementNS = (_, tag) => makeElement(tag)
  doc.getElementById = id => doc.nodes.get(id) || null
  doc.addEventListener = (name, fn) => {
    if (!docListeners.has(name)) docListeners.set(name, new Set())
    docListeners.get(name).add(fn)
  }
  doc.removeEventListener = (name, fn) => docListeners.get(name)?.delete(fn)
  doc.dispatchEvent = evt => {
    for (const fn of [...(docListeners.get(evt.type) || [])]) fn(evt)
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
    document: doc, window: windowObj,
    setTimeout: windowObj.setTimeout, clearTimeout: windowObj.clearTimeout,
    setInterval: windowObj.setInterval, clearInterval: windowObj.clearInterval,
    crypto, queueMicrotask,
    Date: class extends Date { static now() { return now } },
    performance: { now: () => now },
    sessionStorage: { getItem: () => null, setItem() {} },
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    Image: class {}, Path2D: class {}, XMLSerializer: class { serializeToString() { return '<svg/>' } },
  }
  runInNewContext(wave8Bundle, sandbox)
  const root = makeElement('div')
  function walk(node, predicate, out = []) {
    if (!node) return out
    if (predicate(node)) out.push(node)
    for (const child of node.children || []) walk(child, predicate, out)
    return out
  }
  const find = (predicate, start = root) => walk(start, predicate)[0]
  function pointer(node, type, props = {}) {
    let prevented = false
    let stopped = false
    node.dispatchEvent({
      type, ...props,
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
      if (nextEntry.interval > 0) nextEntry.at = now + nextEntry.interval
      else timers.delete(nextId)
      nextEntry.fn()
    }
    now = target
  }
  return {
    ...sandbox.wave8, root, document: doc, window: windowObj, makeElement, walk, find, pointer,
    advance, activeTimers: () => timers.size,
  }
}

function makeCaptureFixture() {
  const doc = { activeElement: null, hidden: false, nodes: new Map() }
  let clock = 1000
  const rafQueue = []
  const recorders = []
  const downloads = []
  const intervals = new Map()
  let nextInterval = 1
  function makeElement(tag) {
    const el = makeElementFixture({ tag, document: doc, onDownload: a => downloads.push(a.download) })
    if (tag === 'canvas') {
      let ctx = null
      el.getContext = () => {
        if (!ctx) {
          ctx = {
            fillStyle: '#000', strokeStyle: '#000',
            fillRect() {},
            drawImage() {},
            createLinearGradient: () => ({ addColorStop() {} }),
          }
        }
        return ctx
      }
      el.captureStream = () => ({ getTracks: () => [{ stop() {} }] })
      el.toBlob = cb => cb(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }))
    }
    return el
  }
  doc.createElement = makeElement
  doc.createElementNS = (_, tag) => makeElement(tag)
  doc.createTextNode = text => ({ textContent: text, remove() {} })
  doc.getElementById = id => doc.nodes.get(id) || null
  doc.addEventListener = () => {}
  doc.removeEventListener = () => {}
  const recordBtn = makeElement('button')
  recordBtn.id = 'record'
  doc.nodes.set('record', recordBtn)
  const toast = makeElement('div')
  toast.id = 'toast'
  doc.nodes.set('toast', toast)
  class MockMediaRecorder {
    static isTypeSupported(mime) { return mime.includes('webm') }
    constructor(stream, opts) {
      this.stream = stream
      this.mimeType = opts?.mimeType || 'video/webm;codecs=vp8'
      this.state = 'inactive'
      recorders.push(this)
    }
    start() { this.state = 'recording' }
    pause() { if (this.state === 'recording') this.state = 'paused' }
    resume() { if (this.state === 'paused') this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      this.ondataavailable?.({ data: new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])], { type: this.mimeType }) })
      this.onstop?.()
    }
  }
  const win = {
    MediaRecorder: MockMediaRecorder,
    addEventListener() {}, removeEventListener() {},
    setTimeout: (fn, ms) => { const id = nextInterval++; intervals.set(id, { fn, ms, once: true }); return id },
    clearTimeout: id => intervals.delete(id),
    setInterval: (fn, ms) => { const id = nextInterval++; intervals.set(id, { fn, ms, interval: true }); return id },
    clearInterval: id => intervals.delete(id),
  }
  const sandbox = {
    document: doc, window: win, MediaRecorder: MockMediaRecorder, Blob,
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL() {} },
    sessionStorage: { getItem: () => null, setItem() {} },
    crypto, atob, btoa, queueMicrotask,
    Date: class extends Date { static now() { return clock } },
    performance: { now: () => clock },
    setTimeout: win.setTimeout, clearTimeout: win.clearTimeout,
    setInterval: win.setInterval, clearInterval: win.clearInterval,
    requestAnimationFrame: fn => { rafQueue.push(fn); return rafQueue.length },
    cancelAnimationFrame: () => {},
    Image: class {}, Path2D: class {}, XMLSerializer: class { serializeToString() { return '<svg/>' } },
  }
  runInNewContext(wave8Bundle, sandbox)
  return {
    ...sandbox.wave8, doc, downloads, recorders, recordBtn,
    advanceClock: ms => { clock += ms },
    stepFrame: (dt = 16) => {
      clock += dt
      const fn = rafQueue.shift()
      if (fn) fn(clock)
    },
    pendingRafs: () => rafQueue.length,
  }
}

test('Wave 8 vision deficiency helpers cover all modes, matrices, CSS filters, SVG defs, and screen application', () => {
  const fx = makeKeyboardFixture()
  const modes = Array.from(fx.VISION_FILTER_MODES, spec => spec.id)
  assert.deepEqual(modes, ['none', 'protanopia', 'deuteranopia', 'tritanopia', 'achromatopsia', 'high-contrast'])
  assert.equal(fx.DEFAULT_VISION_FILTER, 'none')
  assert.equal(fx.normalizeVisionFilter('bogus'), 'none')
  assert.equal(fx.normalizeVisionFilter('Deuteranopia'), 'deuteranopia')
  assert.equal(fx.visionFilterCss('none'), 'none')
  assert.equal(fx.visionFilterCss('protanopia'), 'url(#vision-protanopia)')
  assert.match(fx.visionFilterMatrix('deuteranopia'), /^0\.625 0\.375/)
  assert.match(fx.visionFilterMatrix('tritanopia'), /^0\.95 0\.05/)
  assert.match(fx.visionFilterMatrix('achromatopsia'), /^0\.299 0\.587 0\.114/)
  assert.equal(fx.visionFilterMatrix('high-contrast'), null)

  const svg = fx.renderVisionFilterDefs(fx.document)
  assert.ok(svg)
  assert.equal(svg.getAttribute('id'), 'vision-filter-defs')
  const defs = svg.children[0]
  assert.equal(defs.children.length, 5)
  const filterIds = defs.children.map(node => node.getAttribute('id'))
  assert.deepEqual(filterIds, [
    'vision-protanopia', 'vision-deuteranopia', 'vision-tritanopia', 'vision-achromatopsia', 'vision-high-contrast',
  ])
  const highContrast = defs.children[4]
  assert.ok(highContrast.children.some(node => node.tagName === 'FECOMPONENTTRANSFER'))

  const target = fx.makeElement('div')
  const applied = fx.applyVisionFilter(target, 'tritanopia')
  assert.equal(applied, 'tritanopia')
  assert.equal(target.dataset.visionFilter, 'tritanopia')
  assert.equal(target.style.filter, 'url(#vision-tritanopia)')
  assert.equal(fx.applyVisionFilter(target, 'nope'), 'none')
  assert.equal(target.style.filter, 'none')
})

test('Wave 8 layout inspector crosshair helpers hit-test controls and map client coordinates to framebuffer pixels', () => {
  const fx = makeKeyboardFixture()
  const controls = [
    { label: 'Back', role: 'button', x: 0, y: 0, width: 100, height: 50 },
    { label: 'Overlay', role: 'button', x: 40, y: 20, width: 100, height: 50 },
  ]
  assert.equal(fx.hitTestControl(controls, 10, 10), 0)
  assert.equal(fx.hitTestControl(controls, 50, 30), 1)
  assert.equal(fx.hitTestControl(controls, -1, 10), -1)
  assert.equal(fx.hitTestControl(controls, 200, 200), -1)
  assert.equal(fx.pickControlAt(controls, 60, 40), 1)

  const display = { width: 393, height: 852, px: 1179, py: 2556 }
  const rect = { left: 260, top: 100, width: 393, height: 852 }
  const point = fx.devicePointFromClient(260 + 130, 100 + 213, rect, display)
  assert.ok(point)
  assert.ok(Math.abs(point.x - 390) < 0.01)
  assert.ok(Math.abs(point.y - 639) < 0.01)
  assert.equal(fx.controlPointFromClient(260 + 10, 100 + 10, rect, display).x + 0 < 40, true)
  assert.equal(fx.controlAtClientPoint(controls, 260 + 20, 100 + 10, rect, { width: 393, height: 852, px: 393, py: 852 }), 0)
})

test('Wave 8 network helpers filter by URL/method/status, build cURL, and format JSON/text previews', () => {
  const fx = makeKeyboardFixture()
  const entries = [
    { id: 1, method: 'GET', origin: 'https://api.example.com', path: '/v1/users', status: 200, ok: true, ms: 12, bytes: 120, profile: 'normal', error: null },
    { id: 2, method: 'POST', origin: 'https://api.example.com', path: '/v1/login', status: 401, ok: false, ms: 90, bytes: 64, profile: '3g', error: null, requestHeaders: { 'Content-Type': 'application/json', 'X-Trace': 'abc' }, requestBody: { user: 'ada' }, responseBody: '{"error":"unauthorized","retry":false}' },
    { id: 3, method: 'DELETE', origin: 'https://cdn.example.com', path: '/assets/old.png', status: 503, ok: false, ms: 300, bytes: 0, profile: 'lossy', error: null, responseBody: 'upstream down' },
    { id: 4, method: 'PUT', origin: 'https://api.example.com', path: '/v1/profile', status: null, ok: false, ms: 0, bytes: 0, profile: 'offline', error: -7 },
  ]
  assert.deepEqual(Array.from(fx.NETWORK_METHOD_FILTERS), ['ALL', 'GET', 'POST', 'PUT', 'DELETE'])
  assert.ok(fx.NETWORK_STATUS_FILTERS.includes('4xx') && fx.NETWORK_STATUS_FILTERS.includes('5xx'))

  assert.deepEqual(fx.filterNetworkEntries(entries, { query: 'example.com' }).map(e => e.id), [1, 2, 3, 4])
  assert.deepEqual(fx.filterNetworkEntries(entries, { query: 'login' }).map(e => e.id), [2])
  assert.deepEqual(fx.filterNetworkEntries(entries, { method: 'POST' }).map(e => e.id), [2])
  assert.deepEqual(fx.filterNetworkEntries(entries, { status: '4xx' }).map(e => e.id), [2])
  assert.deepEqual(fx.filterNetworkEntries(entries, { status: '5xx' }).map(e => e.id), [3])
  assert.deepEqual(fx.filterNetworkEntries(entries, { method: 'DELETE', status: '5xx' }).map(e => e.id), [3])
  assert.deepEqual(fx.filterNetworkEntries(entries, { query: 'api', method: 'GET', status: '2xx' }).map(e => e.id), [1])

  const curls = fx.formatCurlCommand(entries[1])
  assert.match(curls, /^curl -X POST 'https:\/\/api\.example\.com\/v1\/login'/)
  assert.match(curls, /-H 'Content-Type: application\/json'/)
  assert.match(curls, /-H 'X-Trace: abc'/)
  assert.match(curls, /-d '\{"user":"ada"\}'/)
  assert.equal(fx.buildCurlCommand(entries[1]), curls)
  assert.equal(fx.curlForNetworkEntry(entries[1]), curls)
  assert.equal(fx.networkEntryCurl(entries[1]), curls)
  assert.equal(fx.networkEntryUrl(entries[0]), 'https://api.example.com/v1/users')
  assert.equal(fx.networkRequestHeaders({ method: 'GET', origin: 'https://a', path: '/', requestBody: { a: 1 } })['Content-Type'], 'application/json')

  assert.equal(fx.formatNetworkResponsePreview(entries[1]), '{\n  "error": "unauthorized",\n  "retry": false\n}')
  assert.equal(fx.formatNetworkResponsePreview(entries[2]), 'upstream down')
  assert.equal(fx.formatNetworkResponsePreview(entries[3]), 'Request failed with network error -7.')
  assert.equal(fx.formatNetworkResponsePreview({ status: 204 }), '(empty response body)')

  const details = fx.networkResponseDetails(entries[1])
  assert.equal(details.method, 'POST')
  assert.equal(details.status, 401)
  assert.equal(details.statusText, 'Unauthorized')
  assert.equal(details.isJson, true)
  assert.equal(details.contentType, 'application/json')
  assert.equal(details.formattedBody, '{\n  "error": "unauthorized",\n  "retry": false\n}')
  assert.equal(details.curl, curls)
  assert.equal(details.requestHeaders['X-Trace'], 'abc')
  assert.equal(details.responseHeaders['X-Web-Sim-Profile'], '3g')
})

test('Wave 8 console helpers classify severity/category, filter chips, and export JSON/log formats', () => {
  const fx = makeKeyboardFixture()
  assert.deepEqual(Array.from(fx.CONSOLE_FILTER_CHIPS, c => c.label), ['All', 'Errors', 'Warnings', 'Input', 'Network', 'System'])
  const events = [
    { sequence: 1, time: 1700000000000, app: 'system', type: 'device.volume', detail: { level: 50 } },
    { sequence: 2, time: 1700000001000, app: 'demo', type: 'network.error', detail: { status: 500 } },
    { sequence: 3, time: 1700000002000, app: 'demo', type: 'device.warning', detail: 'slow motion' },
    { sequence: 4, time: 1700000003000, app: 'demo', type: 'gesture.tap', detail: { x: 1, y: 2 } },
    { sequence: 5, time: 1700000004000, app: 'demo', type: 'push.delivered', detail: { ok: true } },
  ]
  assert.equal(fx.consoleEventSeverity(events[1]), 'error')
  assert.equal(fx.consoleEventSeverity(events[2]), 'warning')
  assert.equal(fx.consoleEventSeverity(events[0]), 'info')
  assert.equal(fx.consoleEventCategory('gesture.tap'), 'input')
  assert.equal(fx.consoleEventCategory('network.request'), 'network')
  assert.equal(fx.consoleEventCategory('device.volume'), 'device')
  assert.equal(fx.consoleEventCategory('app.launch'), 'system')

  assert.deepEqual(fx.filterConsoleEvents(events, { chip: 'errors' }).map(e => e.sequence), [2])
  assert.deepEqual(fx.filterConsoleEvents(events, { chip: 'warnings' }).map(e => e.sequence), [3])
  assert.deepEqual(fx.filterConsoleEvents(events, { chip: 'input' }).map(e => e.sequence), [4])
  assert.deepEqual(fx.filterConsoleEvents(events, { chip: 'network' }).map(e => e.sequence), [2, 5])
  assert.deepEqual(fx.filterConsoleEvents(events, { chip: 'system' }).map(e => e.sequence), [1, 3])
  assert.deepEqual(fx.filterConsoleEvents(events, { query: 'demo', chip: 'network' }).map(e => e.sequence), [2, 5])
  assert.deepEqual(fx.filterConsoleEvents(events, { category: 'device' }).map(e => e.sequence), [1, 3])

  const json = fx.formatConsoleEventsJson(events)
  assert.equal(JSON.parse(json).length, 5)
  const log = fx.formatConsoleEventsLog(events)
  assert.match(log, /ERROR demo network\.error/)
  assert.match(log, /WARNING demo device\.warning slow motion/)
  assert.match(log, /system device\.volume/)
  const exportedJson = fx.buildConsoleExport(events, 'json')
  assert.equal(exportedJson.format, 'json')
  assert.match(exportedJson.filename, /\.json$/)
  assert.equal(exportedJson.mimeType, 'application/json')
  assert.equal(JSON.parse(exportedJson.content).length, 5)
  const exportedLog = fx.buildConsoleExport(events, 'log')
  assert.match(exportedLog.filename, /\.log$/)
  assert.equal(exportedLog.mimeType, 'text/plain')
  assert.match(exportedLog.content, /network\.error/)
})

test('Wave 8 performance helpers compute >16.7ms and >33.3ms jank counts, guest/paint/idle breakdown, and CSV/JSON exports', () => {
  const fx = makeKeyboardFixture()
  assert.equal(fx.FRAME_HISTORY_LIMIT, 60)
  assert.equal(fx.JANK_16_7_MS, 16.7)
  assert.equal(fx.JANK_33_3_MS, 33.3)
  const counts = fx.computeJankCounts([10, 16.7, 16.71, 24, 33.3, 33.31, 42])
  assert.equal(counts.jank16Frames, 5)
  assert.equal(counts.jank33Frames, 2)
  assert.equal(counts.over16Frames, 5)
  assert.equal(counts.over33Frames, 2)

  const breakdown = fx.computeFrameBreakdown([16, 25, 40], 1000 / 60)
  assert.equal(breakdown.frames, 3)
  assert.ok(breakdown.guestPct > 0 && breakdown.paintPct > 0)
  assert.ok(Math.abs(breakdown.guestPct + breakdown.paintPct + breakdown.idlePct - 100) < 0.2)
  assert.ok(breakdown.guestMs > breakdown.paintMs)
  assert.equal(breakdown.jank16Frames, 2)
  assert.equal(breakdown.jank33Frames, 1)
  assert.equal(fx.computeFrameBreakdown([]).idlePct, 100)

  const meter = new fx.FrameMeter()
  for (const dt of [14, 16, 16.5, 24, 28, 42]) meter.recordFrame(dt)
  const snap = meter.snapshot()
  assert.equal(snap.jankFrames, 3) // >20ms
  assert.equal(snap.jank16Frames, 3) // >16.7ms
  assert.equal(snap.jank33Frames, 1) // >33.3ms
  assert.equal(snap.over16Frames, 3)
  assert.equal(snap.over33Frames, 1)
  assert.equal(fx.formatPerformanceJson({ a: 1 }).includes('\n'), true)
  assert.equal(fx.perfCsv({ a: 1 }), fx.formatPerformanceCsv({ a: 1 }))
  const report = {
    timestamp: '2026-01-02T03:04:05.000Z', app: 'demo', device: 'iphone-15', runtime: 'ios',
    fps: 58.5, avgFrameMs: 17.1, p50FrameMs: 16.5, p95FrameMs: 24.2, maxFrameMs: 42,
    jankFrames: 3, jank16Frames: 3, jank33Frames: 1, longFrames: 1, droppedFrames: 1,
    totalFrames: 7, guestBytes: 1024, jsHeapBytes: 2048, history: [14, 16, 16.5, 24, 28, 42],
  }
  const csv = fx.performanceCsv(report)
  const lines = csv.trim().split(/\r?\n/)
  assert.equal(lines.length, 2)
  assert.match(lines[0], /^timestamp,app,device,runtime,fps,/)
  assert.match(lines[0], /jank16Frames/)
  assert.match(lines[1], /2026-01-02T03:04:05\.000Z,demo,iphone-15,ios,58\.5/)
  assert.match(lines[1], /14\|16\|16\.5\|24\|28\|42/)
  assert.equal(fx.performanceJson(report), JSON.stringify(report, null, 2))
  const exp = fx.buildPerformanceExport(report, 'csv')
  assert.equal(exp.format, 'csv')
  assert.match(exp.filename, /^performance-.*\.csv$/)
  assert.equal(exp.mimeType, 'text/csv')
  assert.equal(exp.content, csv)
  assert.equal(JSON.parse(fx.buildPerformanceExport(report, 'json').content).jank33Frames, 1)
  meter.reset()
  assert.equal(meter.snapshot().jank16Frames, 0)
  assert.equal(meter.snapshot().jank33Frames, 0)
  meter.dispose()
})

test('Wave 8 device preset helpers resolve form factors and report viewport and safe-area deltas', () => {
  const fx = makeKeyboardFixture()
  assert.deepEqual(Array.from(fx.DEVICE_PRESETS, p => p.id), ['compact-phone', 'large-phone', 'tablet', 'android'])
  assert.deepEqual(Array.from(fx.DEVICE_PRESETS, p => p.label), ['Compact Phone', 'Large Phone', 'Tablet', 'Android'])
  for (const preset of fx.DEVICE_PRESETS) {
    assert.ok(byId.has(preset.deviceId), `preset device ${preset.deviceId}`)
  }
  const compact = byId.get('iphone-se-3')
  const large = byId.get('iphone-15-pro-max')
  const tablet = byId.get('ipad-air-11')
  assert.equal(fx.normalizeDevicePresetId('compact'), 'compact-phone')
  assert.equal(fx.normalizeDevicePresetId('unknown-preset'), null)
  assert.equal(fx.normalizeDevicePresetId('compact-phone'), 'compact-phone')
  assert.equal(fx.normalizeDevicePresetId('iphone-se-3'), 'compact-phone')
  assert.equal(fx.devicePresetForDevice(compact).id, 'compact-phone')
  assert.equal(fx.deviceForPreset('tablet').id, tablet.id)
  assert.equal(fx.resolveDevicePreset('android').device.id, 'pixel-7')

  const compactDisplay = metrics(compact, false, false)
  const largeDisplay = metrics(large, false, false)
  const delta = fx.computeDevicePresetDelta(compact, compactDisplay, large, largeDisplay)
  assert.equal(delta.from.id, compact.id)
  assert.equal(delta.to.id, large.id)
  assert.equal(delta.viewport.width, largeDisplay.width - compactDisplay.width)
  assert.equal(delta.viewport.height, largeDisplay.height - compactDisplay.height)
  assert.equal(delta.safeArea.top, largeDisplay.top - compactDisplay.top)
  assert.equal(delta.safeArea.bottom, largeDisplay.bottom - compactDisplay.bottom)
  assert.equal(delta.unit, 'pt')
  assert.match(fx.formatDevicePresetDelta(delta), /iPhone SE 3 → iPhone 15 Pro Max/)
  assert.match(delta.summary, /viewport/)
  const androidDisplay = metrics(byId.get('pixel-7'), false, false)
  const androidDelta = fx.computeDevicePresetDelta(tablet, metrics(tablet, false, false), byId.get('pixel-7'), androidDisplay)
  assert.equal(androidDelta.unit, 'dp')
})

test('Wave 8 SoftKeyboard long-press accents for vowels/common letters and spacebar caret scrubbing work interactively', () => {
  const fx = makeKeyboardFixture()
  const { SoftKeyboard, accentsFor, ACCENT_LETTERS, ACCENT_TABLE, root, makeElement, walk, find, pointer, advance, activeTimers } = fx
  assert.deepEqual([...ACCENT_LETTERS], ['a', 'e', 'i', 'o', 'u', 'c', 'n'])
  for (const key of ACCENT_LETTERS) {
    assert.ok(ACCENT_TABLE[key].length >= 4, `accent table for ${key}`)
    assert.ok(accentsFor(key.toUpperCase()).includes(ACCENT_TABLE[key][0]))
  }
  assert.equal(accentsFor('b').length, 0)
  assert.equal(fx.LONG_PRESS_ACCENT_DELAY_MS, 400)
  assert.equal(fx.SPACEBAR_SCRUB_THRESHOLD_PX, 4)
  assert.equal(fx.scrubSpacebarCaret(5, 0, 240, 10), 5)
  assert.equal(fx.scrubSpacebarCaret(5, 48, 240, 10), 7)
  assert.equal(fx.scrubSpacebarCaret(5, -48, 240, 10), 3)
  assert.equal(fx.scrubSpacebarCaret(5, 10, 240, 1), 1)
  assert.equal(fx.scrubSpacebarCaret(5, -1000, 240, 10), 0)

  const kbd = new SoftKeyboard(root, { isIOS: () => true })
  const input = makeElement('input')
  input.className = 'guest-text-input'
  input.focus()

  // Hold 'a' for 400ms -> accent popup opens without inserting base 'a'
  const keyA = find(n => n.getAttribute('data-key') === 'a')
  assert.ok(keyA)
  pointer(keyA, 'pointerdown')
  advance(399)
  assert.equal(kbd.accentPopup.hidden, true)
  assert.equal(input.value, '')
  advance(1)
  assert.equal(kbd.accentPopup.hidden, false)
  assert.equal(kbd.accentPopup.getAttribute('data-visible'), 'true')
  assert.equal(kbd.accentPopup.getAttribute('data-key'), 'a')
  const accentButtons = walk(root, n => n.getAttribute('data-accent') !== null)
  assert.equal(accentButtons.length, ACCENT_TABLE.a.length)
  const accentA = find(n => n.getAttribute('data-accent') === 'á')
  assert.ok(accentA)
  pointer(accentA, 'pointerdown')
  assert.equal(input.value, 'á')
  assert.equal(kbd.accentPopup.hidden, true)
  assert.equal(input.selectionStart, 1)

  // Normal quick tap still inserts a single letter immediately on release
  const keyH = find(n => n.getAttribute('data-key') === 'h')
  pointer(keyH, 'pointerdown')
  advance(100)
  pointer(keyH, 'pointerup')
  assert.equal(input.value, 'áh')
  assert.equal(kbd.accentPopup.hidden, true)

  // Long-press 'c' chooses ç
  const keyC = find(n => n.getAttribute('data-key') === 'c')
  pointer(keyC, 'pointerdown')
  advance(450)
  const accentC = find(n => n.getAttribute('data-accent') === 'ç')
  assert.ok(accentC)
  pointer(accentC, 'pointerdown')
  assert.equal(input.value, 'áhç')

  // Spacebar tap inserts a space
  const space = find(n => n.getAttribute('data-key') === 'space')
  assert.ok(space, 'space key')
  pointer(space, 'pointerdown')
  pointer(space, 'pointerup')
  assert.equal(input.value, 'áhç ')

  // Spacebar drag moves the caret left/right without inserting a space
  input.value = 'hello world'
  input.setSelectionRange(5, 5)
  const before = input.value
  pointer(space, 'pointerdown', { clientX: 200, pointerId: 1 })
  pointer(space, 'pointermove', { clientX: 120, pointerId: 1 })
  assert.ok(input.selectionStart < 5, 'dragging left moves caret left')
  assert.equal(input.value, before)
  pointer(space, 'pointermove', { clientX: 280, pointerId: 1 })
  assert.ok(input.selectionStart > 5, 'dragging right moves caret right')
  assert.equal(input.value, before)
  pointer(space, 'pointerup', { clientX: 280, pointerId: 1 })
  assert.equal(input.value, before, 'scrub release must not insert a space')
  assert.equal(space.getAttribute('data-scrubbing'), 'false')

  // Tap space again after scrub still inserts a space
  input.setSelectionRange(11, 11)
  pointer(space, 'pointerdown', { clientX: 200 })
  pointer(space, 'pointerup', { clientX: 200 })
  assert.equal(input.value, 'hello world ')

  // Hiding/disposing cancels pending timers cleanly
  pointer(keyA, 'pointerdown')
  kbd.hide()
  advance(500)
  kbd.dispose()
  assert.equal(activeTimers(), 0)
})

test('Wave 8 recorder pause/resume keeps active duration accurate, counts frames, and exports PNG strips/WebM names', async () => {
  const fx = makeCaptureFixture()
  const canvas = fx.doc.createElement('canvas')
  canvas.width = 100
  canvas.height = 200
  const started = fx.startRecording(() => canvas, 'clip', { autoDownload: false })
  assert.equal(started.ok, true)
  assert.equal(started.recording, true)
  assert.equal(started.paused, false)
  assert.equal(started.frameCount, 0)

  // Each rAF callback captures one frame and schedules the next one.
  for (let i = 0; i < 5; i++) fx.stepFrame(16)
  let status = fx.getRecordingStatus()
  assert.equal(status.recording, true)
  assert.equal(status.frameCount, 5)
  assert.equal(fx.isRecordingPaused(), false)
  assert.equal(fx.getRecordingFrames().length, 1)
  const elapsedBeforePause = status.elapsedMs

  const paused = fx.pauseRecording()
  assert.equal(paused.ok, true)
  assert.equal(paused.paused, true)
  assert.equal(fx.isRecordingPaused(), true)
  assert.equal(fx.recorders[0].state, 'paused')
  fx.advanceClock(2000)
  fx.stepFrame(16)
  status = fx.getRecordingStatus()
  assert.equal(status.paused, true)
  assert.equal(status.elapsedMs, elapsedBeforePause, 'paused wall time must not accrue')
  assert.equal(status.durationMs, elapsedBeforePause)
  assert.equal(status.frameCount, 5, 'frames drawn while paused are not recorded')
  assert.equal(fx.getRecordingFrames().length, 1)

  const resumed = fx.resumeRecording()
  assert.equal(resumed.ok, true)
  assert.equal(resumed.paused, false)
  assert.equal(fx.recorders[0].state, 'recording')
  fx.advanceClock(500)
  status = fx.getRecordingStatus()
  assert.equal(status.elapsedMs, elapsedBeforePause + 500)
  assert.equal(status.frameCount, 5)

  // Double pause/resume is idempotent
  assert.equal(fx.pauseRecording().paused, true)
  assert.equal(fx.pauseRecording().paused, true)
  assert.equal(fx.resumeRecording().paused, false)
  assert.equal(fx.resumeRecording().paused, false)

  // Toggle helper flips state
  assert.equal(fx.toggleRecordingPause().paused, true)
  assert.equal(fx.toggleRecordingPause().paused, false)
  fx.stepFrame(16)
  assert.equal(fx.getRecordingStatus().frameCount, 6)

  const artifact = await fx.stopRecordingAsync()
  assert.equal(artifact.ok, true)
  assert.equal(artifact.recording, false)
  assert.equal(artifact.frameCount, 6)
  assert.ok(artifact.durationMs >= elapsedBeforePause + 500)
  assert.equal(fx.isRecording(), false)
  assert.equal(fx.pauseRecording().ok, false)
  assert.equal(fx.getRecordingStatus().paused, false)
  assert.equal(fx.getRecordingStatus().frameCount, 0)

  assert.equal(fx.recordingFileExtension('video/webm;codecs=vp8'), '.webm')
  assert.equal(fx.recordingFileExtension('video/mp4'), '.mp4')
  assert.equal(fx.recordingFileExtension(''), '')
  assert.equal(fx.recordingFileName('demo', 'video/webm'), 'demo.webm')
  assert.equal(fx.recordingFileName('demo.webm', 'video/webm'), 'demo.webm')

  const layout = fx.computePngStripLayout(100, 200, 5, { columns: 3, gap: 4, padding: 2 })
  assert.equal(layout.columns, 3)
  assert.equal(layout.rows, 2)
  assert.equal(layout.width, 2 * 2 + 3 * 100 + 2 * 4)
  assert.equal(layout.height, 2 * 2 + 2 * 200 + 1 * 4)
  assert.deepEqual({ ...layout.frames[1] }, { index: 1, x: 106, y: 2, width: 100, height: 200 })
  assert.deepEqual({ ...layout.frames[3] }, { index: 3, x: 2, y: 206, width: 100, height: 200 })
  assert.equal(fx.computePngStripLayout(100, 200, 0).width, 100)

  const frames = Array.from({ length: 5 }, () => ({ width: 100, height: 200 }))
  const strip = fx.renderPngStrip(frames, { columns: 2, gap: 2, padding: 0 })
  assert.ok(strip)
  assert.equal(strip.width, 202)
  assert.equal(strip.height, 604)
  const exported = await fx.exportPngStrip(frames, 'shots', { columns: 3 })
  assert.equal(exported.ok, true)
  assert.equal(exported.filename, 'shots-strip.png')
  assert.equal(exported.size, 3)
  assert.ok(fx.downloads.includes('shots-strip.png'))
})

test('Wave 8 workspace preferences persist/restore with safe JSON fallback in non-browser environments', () => {
  const fx = makeKeyboardFixture()
  const memory = new Map()
  const storage = {
    getItem: key => memory.has(key) ? memory.get(key) : null,
    setItem: (key, value) => { memory.set(key, String(value)) },
    removeItem: key => { memory.delete(key) },
  }
  assert.equal(fx.WORKSPACE_PREFERENCES_KEY, 'web-sim.workspace.v1')
  assert.deepEqual({ ...fx.loadWorkspacePreferences(storage) }, { ...fx.DEFAULT_WORKSPACE_PREFERENCES })
  assert.equal(fx.hasWorkspacePreferences(storage), false)

  const saved = fx.saveWorkspacePreferences({
    theme: 'dark', appearance: 'dark', device: 'iphone-se-3',
    inspectorOpen: true, inspectorTab: 'performance', safeAreaOverlay: true, visionFilter: 'protanopia',
  }, storage)
  assert.equal(saved.appearance, 'dark')
  assert.equal(saved.theme, 'dark')
  assert.equal(saved.device, 'iphone-se-3')
  assert.equal(saved.devicePreset, 'compact-phone')
  assert.equal(saved.inspectorOpen, true)
  assert.equal(saved.inspectorTab, 'performance')
  assert.equal(saved.safeAreaOverlay, true)
  assert.equal(saved.visionFilter, 'protanopia')
  assert.equal(fx.hasWorkspacePreferences(storage), true)
  assert.deepEqual({ ...fx.loadWorkspacePreferences(storage) }, { ...saved })
  assert.deepEqual({ ...fx.readWorkspacePreferences(storage) }, { ...saved })

  // Device preset patch fills the matching device id automatically
  const presetPatch = fx.saveWorkspacePreferences({ devicePreset: 'tablet' }, storage)
  assert.equal(presetPatch.devicePreset, 'tablet')
  assert.equal(presetPatch.device, 'ipad-air-11')
  assert.equal(presetPatch.inspectorTab, 'performance', 'unrelated keys survive a patch')

  // Invalid values normalize back to safe defaults
  memory.set(fx.WORKSPACE_PREFERENCES_KEY, JSON.stringify({
    appearance: 'neon', inspectorTab: 'bogus', device: 'no-such-device', devicePreset: 'nope',
    inspectorOpen: 'yes', safeAreaOverlay: 1, visionFilter: 'ultraviolet',
  }))
  const normalized = fx.loadWorkspacePreferences(storage)
  assert.equal(normalized.appearance, 'system')
  assert.equal(normalized.inspectorTab, 'console')
  assert.equal(normalized.device, '')
  assert.equal(normalized.devicePreset, '')
  assert.equal(normalized.inspectorOpen, false)
  assert.equal(normalized.safeAreaOverlay, false)
  assert.equal(normalized.visionFilter, 'none')

  // Malformed JSON and throwing storage never throw
  memory.set(fx.WORKSPACE_PREFERENCES_KEY, '{not json')
  assert.deepEqual({ ...fx.loadWorkspacePreferences(storage) }, { ...fx.DEFAULT_WORKSPACE_PREFERENCES })
  const broken = { getItem() { throw new Error('denied') }, setItem() { throw new Error('denied') } }
  assert.deepEqual({ ...fx.loadWorkspacePreferences(broken) }, { ...fx.DEFAULT_WORKSPACE_PREFERENCES })
  const fallbackSaved = fx.saveWorkspacePreferences({ visionFilter: 'achromatopsia' }, broken)
  assert.equal(fallbackSaved.visionFilter, 'achromatopsia')
  assert.equal(fx.hasWorkspacePreferences(broken), false)
  assert.deepEqual({ ...fx.loadWorkspacePreferences(null) }, { ...fx.DEFAULT_WORKSPACE_PREFERENCES })
  assert.deepEqual({ ...fx.normalizeWorkspacePreferences(null) }, { ...fx.DEFAULT_WORKSPACE_PREFERENCES })

  const updated = fx.updateWorkspacePreferences({ visionFilter: 'tritanopia' }, storage)
  assert.equal(updated.visionFilter, 'tritanopia')
  fx.clearWorkspacePreferences(storage)
  assert.equal(memory.has(fx.WORKSPACE_PREFERENCES_KEY), false)
  assert.equal(fx.hasWorkspacePreferences(undefined), false)
})

test('Wave 8 main UI mounts vision filter, preset switcher, crosshair picker, export controls, breakdown bar, and restores workspace preferences', async () => {
  const html = readFileSync('public/index.html', 'utf8')
  const nodes = new Map()
  const sessionSaved = new Map()
  const localSaved = new Map()
  const downloads = []
  let copiedText = ''
  let capturedLaunch = null
  let clock = 5000
  const prefs = {
    appearance: 'dark', theme: 'dark', device: 'iphone-se-3', devicePreset: 'compact-phone',
    inspectorOpen: true, inspectorTab: 'network', safeAreaOverlay: true, visionFilter: 'deuteranopia',
  }
  localSaved.set('web-sim.workspace.v1', JSON.stringify(prefs))

  const makeEvents = () => {
    const map = new Map()
    return {
      addEventListener(n, fn) { if (!map.has(n)) map.set(n, new Set()); map.get(n).add(fn) },
      removeEventListener(n, fn) { map.get(n)?.delete(fn) },
      emit(n, arg) { for (const fn of map.get(n) || []) fn(arg) },
    }
  }
  const doc = { nodes, activeElement: null, hidden: false }
  const makeEl = tag => {
    const el = makeElementFixture({
      tag, document: doc, onDownload: a => downloads.push({ filename: a.download, href: a.href }),
    })
    const ctx = new Proxy({
      fillStyle: '', strokeStyle: '', measureText: t => ({ width: String(t).length * 6 }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
    }, { get: (o, k) => (k in o ? o[k] : () => {}) })
    el.getContext = () => ctx
    el.captureStream = () => ({ getTracks: () => [{ stop() {} }] })
    el.toBlob = cb => cb(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }))
    Object.assign(el, makeEvents())
    return el
  }
  // Attach events/classList helpers after fixture creation.
  const originalCreate = makeEl
  const createElement = tag => {
    const el = originalCreate(tag)
    const events = makeEvents()
    el.addEventListener = events.addEventListener
    el.removeEventListener = events.removeEventListener
    el.dispatchEvent = evt => {
      events.emit(evt.type, evt)
      el['on' + evt.type]?.(evt)
    }
    return el
  }
  for (const [, tag, id, attrs] of html.matchAll(/<([a-z0-9]+)\b[^>]*?\bid="([^"]+)"([^>]*)>/g)) {
    const el = createElement(tag)
    el.id = id
    el.hidden = /\bhidden\b/.test(attrs)
    nodes.set(id, el)
  }
  const headerEl = createElement('header')
  const toolsEl = createElement('div')
  toolsEl.className = 'tools'
  const divider = createElement('span')
  divider.className = 'divider'
  toolsEl.appendChild(divider)
  headerEl.appendChild(toolsEl)

  doc.createElement = createElement
  doc.createElementNS = (_, tag) => createElement(tag)
  doc.createTextNode = text => ({ textContent: text, remove() {} })
  doc.getElementById = id => nodes.get(id) || null
  doc.querySelectorAll = () => []
  doc.querySelector = sel => {
    if (sel === 'header') return headerEl
    if (sel === 'header .tools') return toolsEl
    if (sel.startsWith('#')) return nodes.get(sel.slice(1)) || null
    return createElement('div')
  }
  doc.documentElement = createElement('html')
  doc.body = createElement('body')
  doc.addEventListener = () => {}
  doc.removeEventListener = () => {}

  const intervals = new Map()
  let nextInterval = 1
  const win = {
    ...makeEvents(),
    setTimeout: () => 1,
    setInterval(fn, ms) { const id = nextInterval++; intervals.set(id, fn); return id },
    clearInterval(id) { intervals.delete(id) },
  }
  const loc = new URL('http://isolated.invalid/?app=demo')
  const local = {
    getItem: key => localSaved.has(key) ? localSaved.get(key) : null,
    setItem: (key, value) => { localSaved.set(key, String(value)) },
    removeItem: key => { localSaved.delete(key) },
  }
  class FixtureURL extends URL {
    static createObjectURL() { return 'blob:mock' }
    static revokeObjectURL() {}
  }
  const realm = {
    URL: FixtureURL,
    URLSearchParams, document: doc, window: win, location: loc,
    navigator: { clipboard: { writeText: async text => { copiedText = text } } },
    Image: class { complete = true; naturalWidth = 96 },
    XMLSerializer: class { serializeToString() { return '<svg/>' } },
    Path2D: class {}, crypto, Blob,
    performance: {
      now: () => clock,
      memory: { usedJSHeapSize: 14 * 1024 * 1024, totalJSHeapSize: 28 * 1024 * 1024, jsHeapSizeLimit: 256 * 1024 * 1024 },
    },
    history: { replaceState(_s, _t, u) { loc.href = u } },
    matchMedia: () => ({ matches: false, onchange: null }),
    ResizeObserver: class { observe() {} },
    sessionStorage: { getItem: k => sessionSaved.get(k) ?? null, setItem: (k, v) => sessionSaved.set(k, v) },
    localStorage: local,
    AbortController, queueMicrotask, clearTimeout, setTimeout: () => 1,
    setInterval: win.setInterval, clearInterval: win.clearInterval,
    requestAnimationFrame: fn => { fn(clock); return 1 }, cancelAnimationFrame: () => {},
    WebSocket: class { static OPEN = 1; readyState = 1; send() {}; close() {} },
    fetch: async () => ({ ok: true, json: async () => ({ builds: [{ id: 'demo', title: 'Demo', engine: 'IPA', version: '1' }] }) }),
    mount(launch) {
      capturedLaunch = launch
      queueMicrotask(launch.ready)
      return {
        framebuffer: () => ({ width: launch.display.px, height: launch.display.py }),
        memory: () => ({ guestBytes: 6 * 1024 * 1024, runtime: 'ios' }),
        capture: () => null, dispose() {}, sound() {}, resize() {}, key() {}, touch() {},
        event() {},
        inspect: () => ({
          text: ['Welcome', 'Sign In'],
          controls: [
            { label: 'Sign In', role: 'button', x: 60, y: 120, width: 300, height: 90 },
            { label: 'Settings', role: 'link', x: 60, y: 240, width: 240, height: 60 },
          ],
        }),
      }
    },
  }
  runInNewContext(mainBundle, realm)
  await new Promise(r => setImmediate(r))
  await new Promise(r => setImmediate(r))

  assert.ok(capturedLaunch, 'app should mount')

  // 60 · Workspace prefs restored theme, device, inspector tab/open, safe-area overlay, vision filter
  assert.equal(nodes.get('dev-inspector').hidden, false)
  assert.equal(nodes.get('dev-tab-network').getAttribute('aria-selected'), 'true')
  assert.equal(nodes.get('dev-panel-network').hidden, false)
  assert.equal(nodes.get('dev-safe-area-toggle').checked, true)
  assert.equal(nodes.get('vision-filter-select').value, 'deuteranopia')
  assert.equal(nodes.get('screen').dataset.visionFilter, 'deuteranopia')
  assert.equal(nodes.get('screen').style.filter, 'url(#vision-deuteranopia)')
  assert.ok(nodes.get('vision-filter-defs'), 'SVG vision filter defs mounted')
  assert.equal(nodes.get('device-preset-select').value, 'compact-phone')
  assert.equal(doc.documentElement.dataset.theme, 'dark')

  // 51 · Changing vision filter applies live and persists
  const visionSelect = nodes.get('vision-filter-select')
  visionSelect.value = 'tritanopia'
  visionSelect.onchange()
  assert.equal(nodes.get('screen').style.filter, 'url(#vision-tritanopia)')
  assert.equal(JSON.parse(localSaved.get('web-sim.workspace.v1')).visionFilter, 'tritanopia')

  // 52 · Layout crosshair picker hover/select scrolls to node
  nodes.get('dev-tab-layout').onclick()
  assert.ok(nodes.get('dev-layout-picker-toggle'), 'crosshair toggle mounted')
  nodes.get('dev-layout-picker-toggle').onclick()
  assert.equal(nodes.get('dev-layout-picker-toggle').getAttribute('aria-pressed'), 'true')
  assert.equal(nodes.get('screen').dataset.layoutPicker, 'true')
  assert.equal(nodes.get('layout-picker-reticle').hidden, false)
  const restoredDevice = byId.get('iphone-se-3')
  const restoredDisplay = metrics(restoredDevice, false, false)
  const screenA = nodes.get('screen')
  const screenRect = screenA.getBoundingClientRect()
  const targetX = 60 + 150, targetY = 120 + 45
  const clientX = screenRect.left + targetX / restoredDisplay.px * screenRect.width
  const clientY = screenRect.top + targetY / restoredDisplay.py * screenRect.height
  screenA.dispatchEvent({
    type: 'click', clientX, clientY,
    preventDefault() {}, stopPropagation() {},
  })
  assert.match(nodes.get('dev-layout-summary').textContent, /selected #0/)
  const layoutRows = nodes.get('dev-layout-list').children
  assert.equal(layoutRows[0].getAttribute('data-selected'), 'true')
  assert.equal(nodes.get('layout-picker-reticle').getAttribute('data-hit'), 'true')

  // 55 · Console chips and export buttons exist and copy/export events
  assert.ok(nodes.get('dev-console-chip-errors'))
  assert.ok(nodes.get('dev-console-chip-warnings'))
  assert.ok(nodes.get('dev-console-chip-input'))
  assert.ok(nodes.get('dev-console-chip-network'))
  assert.ok(nodes.get('dev-console-chip-system'))
  nodes.get('dev-console-chip-errors').onclick()
  assert.equal(nodes.get('dev-console-chip-errors').getAttribute('aria-pressed'), 'true')
  assert.equal(nodes.get('dev-console-chip-all').getAttribute('aria-pressed'), 'false')
  nodes.get('dev-tab-console').onclick()
  nodes.get('dev-console-export-json').onclick()
  nodes.get('dev-console-export-log').onclick()
  assert.ok(downloads.some(d => /\.json$/.test(d.filename)))
  assert.ok(downloads.some(d => /\.log$/.test(d.filename)))

  // 53/54 · Network method/status selects and detail drawer exist
  assert.ok(nodes.get('dev-network-method-filter'))
  assert.ok(nodes.get('dev-network-status-filter'))
  assert.ok(nodes.get('dev-network-detail'))
  assert.equal(nodes.get('dev-network-detail').hidden, true)
  nodes.get('dev-network-method-filter').value = 'POST'
  nodes.get('dev-network-method-filter').onchange()
  assert.match(nodes.get('dev-network-summary').textContent, /^0 requests/)
  nodes.get('dev-network-clear-filters').onclick()
  assert.equal(nodes.get('dev-network-method-filter').value, 'ALL')
  assert.equal(nodes.get('dev-network-status-filter').value, 'ALL')

  // 56 · Performance breakdown bar, jank split, CSV/JSON export buttons live-render
  capturedLaunch.frame()
  for (const dt of [14, 16, 16.5, 24, 28, 42]) {
    clock += dt
    capturedLaunch.frame()
  }
  nodes.get('dev-tab-performance').onclick()
  assert.ok(nodes.get('dev-perf-breakdown'))
  assert.match(nodes.get('dev-perf-jank-split').textContent, />16\.7ms 3 · >33\.3ms 1/)
  assert.ok(nodes.get('dev-perf-seg-guest').style.width.endsWith('%'))
  assert.ok(nodes.get('dev-perf-seg-paint').style.width.endsWith('%'))
  assert.ok(nodes.get('dev-perf-seg-idle').style.width.endsWith('%'))
  assert.ok(nodes.get('dev-perf-export-csv'))
  assert.ok(nodes.get('dev-perf-export-json'))
  nodes.get('dev-perf-export-csv').onclick()
  nodes.get('dev-perf-export-json').onclick()
  assert.ok(downloads.some(d => /^performance-.*\.csv$/.test(d.filename)))
  assert.ok(downloads.some(d => /^performance-.*\.json$/.test(d.filename)))
  assert.deepEqual(
    { jank: nodes.get('dev-perf-jank').textContent, p95: nodes.get('dev-perf-p95').textContent },
    { jank: '3', p95: '28.0 ms' },
  )

  // 57 · Quick device preset switcher reports viewport/safe-area delta and keeps prefs in sync
  const presetSelect = nodes.get('device-preset-select')
  presetSelect.value = 'tablet'
  presetSelect.onchange()
  assert.match(nodes.get('device-preset-delta').textContent, /→/)
  assert.match(nodes.get('device-preset-delta').textContent, /viewport/)
  const savedAfterPreset = JSON.parse(localSaved.get('web-sim.workspace.v1'))
  assert.equal(savedAfterPreset.devicePreset, 'tablet')
  assert.equal(savedAfterPreset.device, 'ipad-air-11')

  // 59 · Recorder pause/resume & PNG strip buttons are mounted
  assert.ok(nodes.get('record-pause'))
  assert.ok(nodes.get('record-pause').hidden)
  assert.ok(nodes.get('record-export-strip'))
  assert.ok(nodes.get('record-export-strip').hidden)

  // 60 · Inspector close persists
  nodes.get('dev-inspector-close').onclick()
  assert.equal(nodes.get('dev-inspector').hidden, true)
  assert.equal(JSON.parse(localSaved.get('web-sim.workspace.v1')).inspectorOpen, false)
})

test('Wave 8 CSS hooks style vision filters, picker reticle, network drawer, chips, breakdown, presets, accents, and recorder', () => {
  const css = readFileSync('web/style.css', 'utf8')
  assert.match(css, /\.vision-filter-panel\{/)
  assert.match(css, /#screen\[data-layout-picker=true\][\s\S]*cursor:crosshair/)
  assert.match(css, /\.layout-picker-reticle\{[\s\S]*pointer-events:none/)
  assert.match(css, /\.dev-network-detail\{/)
  assert.match(css, /\.dev-curl,\.dev-net-headers,\.dev-net-preview\{/)
  assert.match(css, /\.dev-console-chips\{/)
  assert.match(css, /\.dev-console-chip\[aria-pressed=true\]/)
  assert.match(css, /\.dev-perf-breakdown-bar\{/)
  assert.match(css, /\.dev-perf-segment\.guest\{/)
  assert.match(css, /\.dev-perf-segment\.paint\{/)
  assert.match(css, /\.dev-perf-segment\.idle\{/)
  assert.match(css, /\.device-preset-switcher\{/)
  assert.match(css, /\.ios-kbd-accent-popup\{/)
  assert.match(css, /\.ios-kbd-accent-key\{/)
  assert.match(css, /\.ios-kbd-key-space\[data-scrubbing=true\]/)
  assert.match(css, /#record \.rec-frames\{/)
  assert.match(css, /\.record-pause\{/)
  assert.match(css, /\.record-strip\{/)
})
