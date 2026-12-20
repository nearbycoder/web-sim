import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { byId, metrics } from '../runtime/devices.mjs'
import makeLauncher from '../runtime/wasm/launcher.mjs'

const bundle = buildSync({
  stdin: {
    contents: `
      export { Phone } from './web/system'
      export { Paint } from './web/paint'
      export { drawLiquidGlass, GLASS_SPECS, launcher, panel } from './web/launcher'
      export { filePrompt } from './web/file-picker'
      export { webRequest } from './web/ios-auth'
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'iife',
  globalName: 'chrome',
  write: false,
}).outputFiles[0].text

function makeMockElement(tag = 'div', ctxFactory) {
  const attrs = new Map()
  const classes = new Set()
  const el = {
    tagName: tag.toUpperCase(),
    style: {},
    dataset: {},
    children: [],
    open: false,
    disabled: false,
    value: '',
    textContent: '',
    id: '',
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
      const s = String(value)
      attrs.set(name, s)
      if (name === 'class') this.className = s
      else this[name] = s
    },
    getAttribute(name) { return attrs.get(name) ?? null },
    removeAttribute(name) { attrs.delete(name); delete this[name] },
    append(...nodes) { this.children.push(...nodes) },
    appendChild(node) { this.children.push(node); return node },
    insertBefore(node) { this.children.push(node); return node },
    replaceChildren(...nodes) { this.children = [...nodes] },
    querySelector(sel) {
      for (const child of this.children) {
        if (child?.tagName?.toLowerCase() === sel) return child
      }
      return null
    },
    addEventListener(name, fn) { (this._listeners ??= {})[name] = fn },
    showModal() { this.open = true },
    close() { this.open = false; this._listeners?.close?.() },
    remove() { this.removed = true },
    getContext: ctxFactory ? () => ctxFactory() : () => null,
  }
  return el
}

test('Oil launcher emits iOS 26 Liquid Glass surfaces for SpringBoard, Dock, Search Pill and Widgets', () => {
  const glassCalls = []
  const hits = []
  const layout = makeLauncher(new Proxy({
    glass: (x, y, w, h, r, style) => glassCalls.push({ x, y, w, h, r, style }),
    hit: (route, title, x, y, w, h) => hits.push({ route, title, x, y, w, h }),
    local_seconds: () => 10 * 3600 + 9 * 60 + 30,
  }, { get: (host, name) => host[name] ?? (() => 0) }))

  layout.home(393000, 852000, 0, 0, 59000, 34000, true, 4, 0)
  const styles = glassCalls.map(c => c.style)
  assert.ok(styles.includes('widget-light'), 'iOS calendar widget should use widget-light glass')
  assert.ok(styles.includes('widget-dark'), 'iOS clock widget should use widget-dark glass')
  assert.ok(styles.includes('pill'), 'iOS search pill should use pill glass')
  assert.ok(styles.includes('dock'), 'iOS floating dock should use dock glass')
  const dockCall = glassCalls.find(c => c.style === 'dock')
  assert.ok(dockCall.r >= 28000, 'iOS dock should use generous Liquid Glass pill radius')
  assert.ok(hits.some(h => h.title === 'Search apps' && h.route === 'library'))

  glassCalls.length = 0
  layout.home(412000, 915000, 0, 0, 32000, 24000, false, 4, 0)
  assert.equal(glassCalls.length, 0, 'Android home screen should not emit iOS Liquid Glass calls')
})

test('Oil launcher emits iOS 26 Liquid Glass App Switcher bezels, header pills, close pill and counter pill', () => {
  const glassCalls = []
  const actions = []
  const layout = makeLauncher(new Proxy({
    glass: (x, y, w, h, r, style) => glassCalls.push({ x, y, w, h, r, style }),
    bind_action: (key, index, title, x, y, w, h) => actions.push({ key, index, title, x, y, w, h }),
    preview_image: () => 0,
    number: () => 0,
  }, { get: (host, name) => host[name] ?? (() => 0) }))

  layout.panel('recents', 393000, 852000, 0, 0, 59000, 34000, true, true, 0, 0, 0, 0, 2, 0, '')
  const styles = glassCalls.map(c => c.style)
  assert.ok(styles.includes('scrim-blur'))
  assert.ok(styles.includes('header-focus'))
  assert.ok(styles.includes('header'))
  assert.ok(styles.includes('card-focus'))
  assert.ok(styles.includes('card'))
  assert.ok(styles.includes('rim-focus'))
  assert.ok(styles.includes('rim'))
  assert.ok(styles.includes('close'))
  assert.ok(styles.includes('pill'))
  assert.ok(actions.some(a => a.key === 'resume' && a.index === 0))
  assert.ok(actions.some(a => a.key === 'close' && a.index === 0))
  assert.ok(actions.some(a => a.key === 'switch' && a.index === 1))

  // Empty switcher state on iOS uses glass pill badge
  glassCalls.length = 0
  layout.panel('recents', 393000, 852000, 0, 0, 59000, 34000, true, false, 0, 0, 0, 0, 0, 0, '')
  assert.deepEqual(glassCalls.map(c => c.style), ['scrim-blur', 'pill'])

  // Android switcher remains native flat chrome
  glassCalls.length = 0
  layout.panel('recents', 412000, 915000, 0, 0, 32000, 24000, false, false, 0, 0, 0, 0, 2, 0, '')
  assert.equal(glassCalls.length, 0)
})

test('Oil launcher adapts iOS Liquid Glass notices, permission sheets and subpages to light & dark mode', () => {
  const glassCalls = []
  let readFlag = false
  const layout = makeLauncher(new Proxy({
    glass: (x, y, w, h, r, style) => glassCalls.push({ x, y, w, h, r, style }),
    checked: key => key === 'read' ? readFlag : false,
    active_rows: () => 0,
  }, { get: (host, name) => host[name] ?? (() => 0) }))

  // Light unread banner
  readFlag = false
  const clipLight = layout.panel('banner', 393000, 852000, 0, 0, 59000, 34000, true, false, 0, 0, 0, 1, 0, 0, '')
  assert.equal(clipLight, 59000 + 88000)
  assert.deepEqual(glassCalls.map(c => c.style), ['notice'])
  assert.equal(glassCalls[0].r, 24000)

  // Dark read banner
  glassCalls.length = 0
  readFlag = true
  layout.panel('banner', 393000, 852000, 0, 0, 59000, 34000, true, true, 0, 0, 0, 1, 0, 0, '')
  assert.deepEqual(glassCalls.map(c => c.style), ['notice-read-dark'])

  // Permission dialog light vs dark
  glassCalls.length = 0
  layout.panel('permission', 393000, 852000, 0, 0, 59000, 34000, true, false, 0, 0, 0, 0, 0, 0, 'camera')
  assert.deepEqual(glassCalls.map(c => c.style), ['alert-light', 'control-light'])
  assert.equal(glassCalls[0].r, 28000)

  glassCalls.length = 0
  layout.panel('permission', 393000, 852000, 0, 0, 59000, 34000, true, true, 0, 0, 0, 0, 0, 0, 'notifications')
  assert.deepEqual(glassCalls.map(c => c.style), ['alert-dark', 'control-dark'])

  // Settings & library subpage glass pills and rows
  glassCalls.length = 0
  layout.panel('library', 393000, 852000, 0, 0, 59000, 34000, true, true, 0, 1, 0, 0, 0, 0, '')
  const libStyles = glassCalls.map(c => c.style)
  assert.ok(libStyles.includes('control-dark'))
  assert.ok(libStyles.includes('row-dark'))
})

test('drawLiquidGlass uses offscreen backdrop blur when Canvas2D filter is available and falls back cleanly on minimal mocks', () => {
  const ops = []
  const filterLog = []
  const scratchOps = []

  class FakeHTMLCanvasElement {
    constructor(w = 0, h = 0, ctx) {
      this.width = w
      this.height = h
      this._ctx = ctx
    }
    getContext() { return this._ctx }
  }

  const scratchCtx = {
    filter: 'none',
    clearRect: (...a) => scratchOps.push(['clearRect', ...a]),
    drawImage: (...a) => scratchOps.push(['drawImage', ...a]),
  }
  const scratchCanvas = new FakeHTMLCanvasElement(0, 0, scratchCtx)

  let currentFilter = 'none'
  const richCtx = {
    get filter() { return currentFilter },
    set filter(v) { currentFilter = v; filterLog.push(v) },
    save: () => ops.push('save'),
    restore: () => ops.push('restore'),
    beginPath: () => ops.push('beginPath'),
    roundRect: (...a) => ops.push(['roundRect', ...a]),
    clip: () => ops.push('clip'),
    fill: () => ops.push('fill'),
    stroke: () => ops.push('stroke'),
    drawImage: (...a) => ops.push(['drawImage', ...a]),
    getTransform: () => ({ a: 3, b: 0, c: 0, d: 3, e: 0, f: 0 }),
    createLinearGradient: (...a) => {
      const stops = []
      ops.push(['gradient', ...a])
      return { addColorStop: (o, c) => stops.push([o, c]), stops }
    },
    clearRect() {},
    setTransform() {},
  }
  const mainCanvas = new FakeHTMLCanvasElement(1179, 2556, richCtx)
  const sandbox = {
    HTMLCanvasElement: FakeHTMLCanvasElement,
    document: { createElement: () => scratchCanvas },
    window: { addEventListener() {}, setTimeout: () => 1 },
    crypto, performance, sessionStorage: { getItem: () => null, setItem() {} },
    clearTimeout, queueMicrotask, requestAnimationFrame: () => 1,
    Image: class {}, Path2D: class {}, XMLSerializer: class { serializeToString() { return '<svg/>' } },
  }
  runInNewContext(bundle, sandbox)
  const { Paint, drawLiquidGlass, GLASS_SPECS } = sandbox.chrome
  const display = metrics(byId.get('iphone-15'))
  const paint = new Paint(mainCanvas, display)

  drawLiquidGlass(paint, 16, 740, 361, 88, 36, 'dock')
  assert.ok(scratchOps.some(op => op[0] === 'drawImage'), 'Should sample live canvas into offscreen scratch buffer')
  assert.ok(filterLog.some(f => f.includes('blur(') && f.includes('saturate(')), 'Should apply backdrop blur + saturation filter')
  assert.equal(filterLog.at(-1), 'none', 'Should reset ctx.filter to none after blurred draw')
  assert.ok(ops.some(op => Array.isArray(op) && op[0] === 'gradient'), 'Should create linear gradients for luminous fill & specular rim')
  assert.equal(ops.filter(op => op === 'save').length, ops.filter(op => op === 'restore').length, 'save/restore must stay balanced')

  // Degenerate sizes safely no-op
  const before = ops.length
  drawLiquidGlass(paint, 10, 10, 0, 50, 12, 'pill')
  drawLiquidGlass(paint, 10, 10, 50, -4, 12, 'pill')
  assert.equal(ops.length, before)

  // Minimal headless mock canvas: no filter, no createLinearGradient, no roundRect, no getTransform, no document
  const minOps = []
  const minimalCtx = {
    save: () => minOps.push('save'),
    restore: () => minOps.push('restore'),
    beginPath: () => minOps.push('beginPath'),
    rect: (...a) => minOps.push(['rect', ...a]),
    fill: () => minOps.push('fill'),
    stroke: () => minOps.push('stroke'),
  }
  const minimalSandbox = {
    window: { addEventListener() {}, setTimeout: () => 1 },
    crypto, performance, sessionStorage: { getItem: () => null, setItem() {} },
    clearTimeout, queueMicrotask, requestAnimationFrame: () => 1,
    Image: class {}, Path2D: class {}, XMLSerializer: class { serializeToString() { return '<svg/>' } },
  }
  runInNewContext(bundle, minimalSandbox)
  const mockPaint = { canvas: { width: 0, height: 0 }, ctx: minimalCtx, m: { width: 393, height: 852, px: 393, py: 852, scale: 1 } }
  for (const style of Object.keys(GLASS_SPECS)) {
    minimalSandbox.chrome.drawLiquidGlass(mockPaint, 10, 20, 140, 60, 22, style)
  }
  assert.ok(minOps.some(op => Array.isArray(op) && op[0] === 'rect'), 'Should fall back to rect when roundRect is absent')
  assert.ok(minOps.includes('fill') && minOps.includes('stroke'), 'Should still render fallback fills and strokes')
  assert.equal(minOps.filter(op => op === 'save').length, minOps.filter(op => op === 'restore').length)
})

test('iOS file picker and auth sheets attach Liquid Glass classes, datasets and accessibility links', () => {
  const body = makeMockElement('body')
  const sandbox = {
    URL, URLSearchParams, location: { origin: 'https://sim.example' },
    document: {
      body,
      createElement: tag => makeMockElement(tag),
      createElementNS: (_ns, tag) => makeMockElement(tag),
      createTextNode: s => ({ nodeType: 3, textContent: s }),
    },
    window: {
      addEventListener() {},
      removeEventListener() {},
      setTimeout: () => 1,
      open: () => ({}),
    },
    crypto, performance, sessionStorage: { getItem: () => null, setItem() {} },
    clearTimeout, queueMicrotask, requestAnimationFrame: () => 1,
    Image: class {}, Path2D: class {}, XMLSerializer: class { serializeToString() { return '<svg/>' } },
  }
  runInNewContext(bundle, sandbox)
  const { filePrompt, webRequest } = sandbox.chrome

  let pickerReply
  const pickerDialog = filePrompt('Notes', { id: 1, kind: 'photo', accept: ['image/*'], multiple: true, limit: 3 }, files => { pickerReply = files })
  assert.ok(pickerDialog.classList.contains('guest-browser'))
  assert.ok(pickerDialog.classList.contains('guest-file'))
  assert.ok(pickerDialog.classList.contains('ios-glass-sheet'))
  assert.equal(pickerDialog.dataset.iosSheet, 'photo')
  assert.equal(pickerDialog.getAttribute('aria-labelledby'), 'guest-picker-title')
  assert.equal(pickerDialog.getAttribute('aria-describedby'), 'guest-picker-summary')
  assert.equal(pickerDialog.open, true)
  pickerDialog.oncancel({ preventDefault() {} })
  assert.deepEqual([...pickerReply], [])

  let authReply = 'unset'
  const authDialog = webRequest('Mail', {
    type: 'authentication',
    url: 'https://login.example/authorize?response_type=code&redirect_uri=mail://cb&state=s1',
    callback: { scheme: 'mail' },
  }, value => { authReply = value })
  assert.ok(authDialog)
  assert.ok(authDialog.classList.contains('guest-browser'))
  assert.ok(authDialog.classList.contains('ios-glass-sheet'))
  assert.equal(authDialog.dataset.iosSheet, 'authentication')
  assert.equal(authDialog.open, true)
  authDialog.oncancel({ preventDefault() {} })
  assert.equal(authReply, undefined)
})

test('web/style.css defines iOS 26 Liquid Glass tokens, backdrop blur, specular rim, pill buttons and reduced-motion guards', () => {
  const css = readFileSync(new URL('../web/style.css', import.meta.url), 'utf8')
  assert.match(css, /backdrop-filter:\s*blur\(28px\)\s+saturate\(180%\)/)
  assert.match(css, /inset 0 1px 0 rgba\(255,255,255,0\.22\)/)
  assert.match(css, /dialog\.guest-browser[\s\S]*border-radius:\s*26px/)
  assert.match(css, /dialog\.guest-browser footer button[\s\S]*border-radius:\s*999px/)
  assert.match(css, /#stage #toast[\s\S]*\.ios-notification-banner[\s\S]*border-radius:\s*24px/)
  assert.match(css, /@keyframes ios-glass-spring/)
  assert.match(css, /@keyframes ios-banner-spring/)
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)/)
})
