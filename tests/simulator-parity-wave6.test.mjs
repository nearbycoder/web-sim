import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { runInNewContext } from 'node:vm'
import { build, buildSync } from 'esbuild'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { listenControl } from '../runtime/control.mjs'
import { byId, metrics } from '../runtime/devices.mjs'
import {
  cliArguments,
  cliConfig,
  cliHelp,
  commands,
  parseCommand,
} from '../agent/protocol.mjs'

const wave6Bundle = buildSync({
  stdin: {
    contents: `
      export {
        DynamicIsland,
        NotificationBanner,
        Phone,
        extractNotificationActions,
        hasDynamicIsland,
      } from './web/system'
      export {
        renderFramedScreenshot,
        framedScreenshot,
        copyScreenshot,
        screenshot,
      } from './web/capture'
      export {
        SHORTCUT_GROUPS,
        renderShortcutsSheet,
        windowView,
      } from './web/presentation'
      export { control } from './web/control'
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'iife',
  globalName: 'wave6',
  write: false,
}).outputFiles[0].text

const mainBundle = (await build({
  stdin: {
    contents: `import './web/main'`,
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

// Lightweight RGBA pixel rasterizer so renderFramedScreenshot tests assert
// real composited pixel output (bezel, framebuffer content, cutout) in Node.
function parseColor(style) {
  if (typeof style !== 'string') return [90, 94, 108, 255]
  const hex = style.match(/^#([0-9a-f]{6}|[0-9a-f]{3})$/i)
  if (hex) {
    const h = hex[1]
    if (h.length === 3) {
      return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16), 255]
    }
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 255]
  }
  const rgba = style.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i)
  if (rgba) {
    return [
      Math.round(Number(rgba[1])),
      Math.round(Number(rgba[2])),
      Math.round(Number(rgba[3])),
      rgba[4] !== undefined ? Math.round(Number(rgba[4]) * 255) : 255,
    ]
  }
  return [80, 84, 96, 255]
}

function makePixelCanvas(width = 0, height = 0, initialRgba = null) {
  let w = width
  let h = height
  let pixels = new Uint8ClampedArray(Math.max(1, w * h * 4))
  const resize = (nw, nh) => {
    w = Math.max(0, Math.round(nw))
    h = Math.max(0, Math.round(nh))
    pixels = new Uint8ClampedArray(Math.max(1, w * h * 4))
  }
  if (initialRgba && w > 0 && h > 0) {
    for (let i = 0; i < w * h * 4; i += 4) {
      pixels[i] = initialRgba[0]
      pixels[i + 1] = initialRgba[1]
      pixels[i + 2] = initialRgba[2]
      pixels[i + 3] = initialRgba[3]
    }
  }
  let shape = null
  const paintRect = (x, y, rw, rh, rgba) => {
    const x0 = Math.max(0, Math.floor(x))
    const y0 = Math.max(0, Math.floor(y))
    const x1 = Math.min(w, Math.ceil(x + rw))
    const y1 = Math.min(h, Math.ceil(y + rh))
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const idx = (py * w + px) * 4
        pixels[idx] = rgba[0]
        pixels[idx + 1] = rgba[1]
        pixels[idx + 2] = rgba[2]
        pixels[idx + 3] = rgba[3]
      }
    }
  }
  const ctx = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    font: '',
    textAlign: 'left',
    textBaseline: 'middle',
    lineCap: 'butt',
    filter: 'none',
    save() {},
    restore() {},
    clip() {},
    setTransform() {},
    scale() {},
    clearRect() {},
    measureText: t => ({ width: String(t).length * 7 }),
    fillText() {},
    beginPath() { shape = null },
    closePath() {},
    moveTo() {},
    lineTo() {},
    arcTo() {},
    roundRect(x, y, rw, rh) { shape = { kind: 'rect', x, y, w: rw, h: rh } },
    rect(x, y, rw, rh) { shape = { kind: 'rect', x, y, w: rw, h: rh } },
    arc(cx, cy, r) { shape = { kind: 'rect', x: cx - r, y: cy - r, w: r * 2, h: r * 2 } },
    createLinearGradient() {
      const stops = []
      return {
        addColorStop(o, c) { stops.push([o, c]) },
        get _first() { return stops[0]?.[1] ?? '#666872' },
      }
    },
    createRadialGradient() {
      const stops = []
      return {
        addColorStop(o, c) { stops.push([o, c]) },
        get _first() { return stops[0]?.[1] ?? '#141c2c' },
      }
    },
    fillRect(x, y, rw, rh) {
      const color = typeof this.fillStyle === 'string' ? this.fillStyle : this.fillStyle?._first
      paintRect(x, y, rw, rh, parseColor(color))
    },
    fill() {
      if (!shape) return
      const color = typeof this.fillStyle === 'string' ? this.fillStyle : this.fillStyle?._first
      paintRect(shape.x, shape.y, shape.w, shape.h, parseColor(color))
    },
    stroke() {},
    drawImage(src, dx, dy, dw, dh) {
      if (!src || !src._pixels || !(src.width > 0 && src.height > 0)) return
      const sw = src.width, sh = src.height
      const x0 = Math.max(0, Math.floor(dx))
      const y0 = Math.max(0, Math.floor(dy))
      const x1 = Math.min(w, Math.ceil(dx + dw))
      const y1 = Math.min(h, Math.ceil(dy + dh))
      for (let py = y0; py < y1; py++) {
        const sy = Math.min(sh - 1, Math.max(0, Math.floor(((py - dy) / dh) * sh)))
        for (let px = x0; px < x1; px++) {
          const sx = Math.min(sw - 1, Math.max(0, Math.floor(((px - dx) / dw) * sw)))
          const sIdx = (sy * sw + sx) * 4
          const dIdx = (py * w + px) * 4
          pixels[dIdx] = src._pixels[sIdx]
          pixels[dIdx + 1] = src._pixels[sIdx + 1]
          pixels[dIdx + 2] = src._pixels[sIdx + 2]
          pixels[dIdx + 3] = src._pixels[sIdx + 3]
        }
      }
    },
    getImageData(x, y, rw, rh) {
      const data = new Uint8ClampedArray(rw * rh * 4)
      for (let py = 0; py < rh; py++) {
        for (let px = 0; px < rw; px++) {
          const sx = x + px, sy = y + py
          if (sx < 0 || sy < 0 || sx >= w || sy >= h) continue
          const sIdx = (sy * w + sx) * 4
          const dIdx = (py * rw + px) * 4
          data[dIdx] = pixels[sIdx]
          data[dIdx + 1] = pixels[sIdx + 1]
          data[dIdx + 2] = pixels[sIdx + 2]
          data[dIdx + 3] = pixels[sIdx + 3]
        }
      }
      return { width: rw, height: rh, data }
    },
  }
  const canvas = {
    tagName: 'CANVAS',
    get width() { return w },
    set width(v) { resize(v, h) },
    get height() { return h },
    set height(v) { resize(w, v) },
    get _pixels() { return pixels },
    getContext: () => ctx,
    toBlob: cb => cb(new Blob([`png:${w}x${h}`], { type: 'image/png' })),
    toDataURL: () => 'data:image/png;base64,' + Buffer.from(`png:${w}x${h}`).toString('base64'),
    pixelAt(px, py) {
      const i = (Math.floor(py) * w + Math.floor(px)) * 4
      return [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]]
    },
  }
  return canvas
}

function makeDomFixture() {
  const byIdMap = new Map()
  const docListeners = new Map()
  const winListeners = new Map()
  const downloads = []
  const clipboardWrites = []
  let nextTimer = 1
  const timers = new Map()

  const addListener = (map, type, fn) => {
    if (!map.has(type)) map.set(type, new Set())
    map.get(type).add(fn)
  }
  const removeListener = (map, type, fn) => map.get(type)?.delete(fn)
  const dispatchMap = (map, type, event) => {
    for (const fn of [...(map.get(type) ?? [])]) fn(event)
  }

  function makeEl(tag) {
    if (tag.toLowerCase() === 'canvas') {
      const c = makePixelCanvas(0, 0)
      c.style = {}
      c.dataset = {}
      c.attrs = {}
      c.hidden = false
      c.setAttribute = (k, v) => { c.attrs[k] = String(v); if (k === 'id') { c.id = String(v); byIdMap.set(c.id, c) } }
      c.getAttribute = k => c.attrs[k] ?? null
      return c
    }
    const classes = new Set()
    const listeners = new Map()
    const el = {
      tagName: tag.toUpperCase(),
      _id: '',
      get id() { return this._id },
      set id(v) { this._id = String(v); if (this._id) byIdMap.set(this._id, this) },
      type: '',
      value: '',
      hidden: false,
      disabled: false,
      open: false,
      isContentEditable: false,
      parentNode: null,
      style: {
        setProperty(k, v) { this[k] = String(v) },
        removeProperty(k) { delete this[k] },
      },
      dataset: {},
      attrs: {},
      children: [],
      get textContent() { return this._text ?? this.children.map(c => c.textContent ?? '').join('') },
      set textContent(v) { this._text = String(v); this.children = [] },
      get className() { return [...classes].join(' ') },
      set className(v) {
        classes.clear()
        for (const p of String(v || '').split(/\s+/).filter(Boolean)) classes.add(p)
      },
      classList: {
        add: (...ns) => ns.forEach(n => classes.add(n)),
        remove: (...ns) => ns.forEach(n => classes.delete(n)),
        contains: n => classes.has(n),
        toggle: (n, b) => (b === undefined ? (classes.has(n) ? (classes.delete(n), false) : (classes.add(n), true)) : (b ? classes.add(n) : classes.delete(n), !!b)),
      },
      setAttribute(k, v) {
        this.attrs[k] = String(v)
        if (k === 'id') this.id = String(v)
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())
          this.dataset[camel] = String(v)
        }
      },
      getAttribute(k) { return this.attrs[k] ?? null },
      append(...nodes) {
        delete this._text
        for (const n of nodes) {
          if (n && typeof n === 'object') n.parentNode = this
          this.children.push(n)
        }
      },
      appendChild(n) { this.append(n); return n },
      replaceChildren(...nodes) {
        delete this._text
        this.children = []
        this.append(...nodes)
      },
      remove() {
        if (!this.parentNode) return
        const idx = this.parentNode.children.indexOf(this)
        if (idx >= 0) this.parentNode.children.splice(idx, 1)
        this.parentNode = null
      },
      contains(target) {
        if (target === this) return true
        return this.children.some(c => typeof c?.contains === 'function' && c.contains(target))
      },
      closest(selector) {
        let cur = this
        while (cur) {
          if (selector === 'button' && cur.tagName === 'BUTTON') return cur
          cur = cur.parentNode
        }
        return null
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] ?? null
      },
      querySelectorAll(sel) {
        const out = []
        const matches = node => {
          if (!node || typeof node !== 'object' || !node.tagName) return false
          if (sel.startsWith('#')) return node.id === sel.slice(1)
          if (sel.startsWith('.')) return node.classList?.contains(sel.slice(1))
          const attrMatch = sel.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/)
          if (attrMatch) {
            const val = node.getAttribute?.(attrMatch[1])
            return attrMatch[2] !== undefined ? val === attrMatch[2] : val !== null
          }
          return node.tagName.toLowerCase() === sel.toLowerCase()
        }
        const walk = node => {
          for (const child of node.children ?? []) {
            if (matches(child)) out.push(child)
            if (child?.children) walk(child)
          }
        }
        walk(this)
        return out
      },
      addEventListener(type, fn) { addListener(listeners, type, fn) },
      removeEventListener(type, fn) { removeListener(listeners, type, fn) },
      dispatchEvent(ev) {
        if (!ev.target) ev.target = this
        dispatchMap(listeners, ev.type, ev)
        this['on' + ev.type]?.(ev)
        return true
      },
      setPointerCapture() {},
      releasePointerCapture() {},
      click() {
        if (this.tagName === 'A') {
          downloads.push({ href: this.href, download: this.download })
          return
        }
        this.onclick?.({ type: 'click', target: this, stopPropagation() {}, preventDefault() {} })
      },
      showModal() { this.open = true },
      close() { this.open = false },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 844, right: 390, bottom: 844 }),
    }
    return el
  }

  const toast = makeEl('div')
  toast.id = 'toast'
  const helpDialog = makeEl('dialog')
  helpDialog.id = 'help'
  const helpTitle = makeEl('h1')
  helpTitle.id = 'help-title'
  const helpCopy = makeEl('div')
  helpCopy.id = 'help-copy'
  helpDialog.append(helpTitle, helpCopy)

  const document = {
    createElement: makeEl,
    createElementNS: (_ns, tag) => makeEl(tag),
    createTextNode: t => ({ textContent: String(t), remove() {} }),
    getElementById: id => byIdMap.get(id) ?? null,
    addEventListener: (type, fn) => addListener(docListeners, type, fn),
    removeEventListener: (type, fn) => removeListener(docListeners, type, fn),
    dispatchEvent: ev => dispatchMap(docListeners, ev.type, ev),
    hidden: false,
    documentElement: { dataset: {} },
  }

  class MockClipboardItem {
    constructor(items) { this.items = items }
  }
  const storageMap = new Map()
  const sandbox = {
    document,
    Blob,
    URL: { createObjectURL: b => b, revokeObjectURL() {} },
    URLSearchParams,
    ClipboardItem: MockClipboardItem,
    navigator: {
      clipboard: {
        async write(items) { clipboardWrites.push(items) },
      },
    },
    sessionStorage: {
      getItem: k => storageMap.get(k) ?? null,
      setItem: (k, v) => storageMap.set(k, String(v)),
    },
    location: { host: '127.0.0.1:4173', hash: '', pathname: '/', search: '', href: 'http://127.0.0.1:4173/' },
    history: { replaceState() {} },
    crypto,
    performance: { now: () => 100 },
    Date,
    Image: class {},
    Path2D: class {},
    XMLSerializer: class { serializeToString() { return '<svg/>' } },
    setTimeout: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, ms }); return id },
    clearTimeout: id => timers.delete(id),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    queueMicrotask,
    addEventListener: (type, fn) => addListener(winListeners, type, fn),
    removeEventListener: (type, fn) => removeListener(winListeners, type, fn),
  }
  sandbox.window = sandbox
  runInNewContext(wave6Bundle, sandbox)

  return {
    api: sandbox.wave6,
    document,
    sandbox,
    toast,
    helpDialog,
    helpTitle,
    helpCopy,
    downloads,
    clipboardWrites,
    dispatchDoc: (type, ev) => dispatchMap(docListeners, type, { type, preventDefault() {}, stopPropagation() {}, ...ev }),
    dispatchWin: (type, ev) => dispatchMap(winListeners, type, { type, preventDefault() {}, stopPropagation() {}, ...ev }),
    makeEl,
  }
}

// ---------------------------------------------------------------------------
// 1. Bezel-Framed Screenshots (`--framed` protocol, CLI, MCP, render helper, control.ts)
// ---------------------------------------------------------------------------

test('screenshot --framed protocol schema, CLI config/args/help, and MCP tool schema agree', async t => {
  assert.deepEqual(parseCommand('screenshot', {}), {})
  assert.deepEqual(parseCommand('screenshot', { framed: true }), { framed: true })
  assert.deepEqual(parseCommand('screenshot', { framed: false, maxWidth: 640 }), { framed: false, maxWidth: 640 })
  assert.throws(() => parseCommand('screenshot', { framed: 'yes' }))

  const { flags, options } = cliConfig()
  assert.equal(options.framed?.type, 'boolean')
  assert.equal(flags.get('framed'), 'framed')
  assert.match(cliHelp('screenshot'), /--framed/)

  const parsedArgs = cliArguments('screenshot', ['shot.png'], { framed: true }, flags, 'sess-1')
  assert.deepEqual(parsedArgs, { out: 'shot.png', framed: true, session: 'sess-1' })

  // End-to-end CLI & MCP transport verification against isolated control server
  const cwd = await mkdtemp(join(tmpdir(), 'web-sim-wave6-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const token = process.pid * 100000 + (Date.now() + 31) % 100000
  const env = { ...process.env, PORT: String(token), WEB_SIM_SESSION: 'tab-w6' }
  const received = []
  const png = Buffer.from('framed-png-bytes').toString('base64')
  const local = await listenControl(token, async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const { name, args } = JSON.parse(raw)
    received.push({ name, args })
    res.end(JSON.stringify({ result: { width: 460, height: 920, framed: !!args.framed, png } }))
  })
  t.after(() => { local.close(); local.closeAllConnections() })

  const { stdout } = await promisify(execFile)(
    process.execPath,
    [resolve('agent/cli.mjs'), 'screenshot', 'framed.png', '--framed', '--json'],
    { env, cwd },
  )
  const cliResult = JSON.parse(stdout.trim())
  assert.equal(cliResult.framed, true)
  assert.equal(cliResult.path, join(cwd, 'framed.png'))
  assert.equal((await readFile(cliResult.path)).toString('base64'), png)
  assert.deepEqual(received.splice(0), [{ name: 'screenshot', args: { session: 'tab-w6', framed: true } }])

  const client = new Client({ name: 'wave6-framed-test', version: '1' })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [resolve('agent/mcp.mjs')], env, cwd }))
  t.after(() => client.close())
  const { tools } = await client.listTools()
  const shotTool = tools.find(tool => tool.name === 'sim_screenshot')
  assert.equal(shotTool.inputSchema.properties.framed.type, 'boolean')

  const reply = await client.callTool({ name: 'sim_screenshot', arguments: { session: 'tab-w6', framed: true } })
  const meta = JSON.parse(reply.content[0].text)
  assert.equal(meta.framed, true)
  assert.equal(reply.content[1].data, png)
  assert.deepEqual(received, [{ name: 'screenshot', args: { session: 'tab-w6', framed: true } }])
})

test('renderFramedScreenshot composites non-blank bezel, screen pixels, and cutouts across device families', async () => {
  const { api, downloads, clipboardWrites, toast } = makeDomFixture()

  // iPhone 16 Pro (Dynamic Island)
  const iphone = byId.get('iphone-16-pro')
  const iphoneDisplay = metrics(iphone)
  const appColor = [34, 156, 240, 255]
  const screenCanvas = makePixelCanvas(390, 844, appColor)
  const framed = api.renderFramedScreenshot(screenCanvas, iphone, iphoneDisplay, false)

  assert.ok(framed.width > screenCanvas.width + 40, 'framed width includes bezel + shadow padding')
  assert.ok(framed.height > screenCanvas.height + 40, 'framed height includes bezel + shadow padding')

  // Center of framed image should contain the composited app framebuffer pixel
  const centerPx = framed.pixelAt(framed.width / 2, framed.height / 2)
  assert.deepEqual(centerPx, appColor, 'screen center preserves app framebuffer color')

  // Outer chassis rim right next to the screen should be non-blank metallic/dark bezel
  const bezelX = Math.floor((framed.width - screenCanvas.width) / 2) - 5
  const bezelPx = framed.pixelAt(bezelX, framed.height / 2)
  assert.equal(bezelPx[3], 255, 'bezel pixel is opaque')
  assert.notDeepEqual(bezelPx, appColor, 'bezel pixel differs from screen framebuffer')

  // Dynamic Island pill at top-center of screen should be dark #050608
  const screenTopY = Math.floor((framed.height - screenCanvas.height) / 2)
  const islandPx = framed.pixelAt(framed.width / 2, screenTopY + 24)
  assert.deepEqual(islandPx, [5, 6, 8, 255], 'Dynamic Island cutout rendered over top-center')

  // Dark mode bezel renders without throwing and produces non-blank output
  const framedDark = api.renderFramedScreenshot(screenCanvas, iphone, iphoneDisplay, true)
  assert.equal(framedDark.width, framed.width)
  assert.equal(framedDark.height, framed.height)
  assert.equal(framedDark.pixelAt(bezelX, framedDark.height / 2)[3], 255)

  // Android punch-hole device (Pixel 7)
  const pixel = byId.get('pixel-7')
  const pixelDisplay = metrics(pixel)
  const pixelScreen = makePixelCanvas(412, 915, [240, 220, 40, 255])
  const pixelFramed = api.renderFramedScreenshot(pixelScreen, pixel, pixelDisplay, false)
  assert.ok(pixelFramed.width > pixelScreen.width)
  assert.ok(pixelFramed.height > pixelScreen.height)
  assert.deepEqual(pixelFramed.pixelAt(pixelFramed.width / 2, pixelFramed.height / 2), [240, 220, 40, 255])

  // Notch device (iPhone 14)
  const notchDev = byId.get('iphone-14')
  const notchDisplay = metrics(notchDev)
  const notchScreen = makePixelCanvas(390, 844, [220, 100, 180, 255])
  const notchFramed = api.renderFramedScreenshot(notchScreen, notchDev, notchDisplay, false)
  assert.ok(notchFramed.width > notchScreen.width)
  assert.ok(notchFramed.height > notchScreen.height)
  assert.deepEqual(notchFramed.pixelAt(notchFramed.width / 2, notchFramed.height / 2), [220, 100, 180, 255])

  // Home-button iPhone (iPhone SE 3) adds top/bottom chin extra height
  const se = byId.get('iphone-se-3')
  const seDisplay = metrics(se)
  const seScreen = makePixelCanvas(375, 667, [120, 210, 140, 255])
  const seFramed = api.renderFramedScreenshot(seScreen, se, seDisplay, false)
  assert.ok(seFramed.height - seScreen.height > framed.height - screenCanvas.height, 'home-button chassis adds chin height')

  // framedScreenshot downloads *-framed.png and copyScreenshot writes image/png to clipboard
  api.framedScreenshot(screenCanvas, iphone, iphoneDisplay, false, 'demo-app')
  assert.equal(downloads.length, 1)
  assert.equal(downloads[0].download, 'demo-app-framed.png')
  assert.match(toast.textContent, /Framed screenshot saved/)

  const copied = await api.copyScreenshot(framed, 'Framed screenshot')
  assert.equal(copied, true)
  assert.equal(clipboardWrites.length, 1)
  assert.ok(clipboardWrites[0][0].items['image/png'] instanceof Blob)
  assert.match(toast.textContent, /Framed screenshot copied/)
})

test('web/control.ts screenshot command supports framed:true and raw default cleanly', async () => {
  const { api, sandbox } = makeDomFixture()
  const device = byId.get('iphone-16-pro')
  const display = metrics(device)
  const rawCanvas = makePixelCanvas(390, 844, [20, 140, 220, 255])

  let wsInstance
  class MockWebSocket {
    static OPEN = 1
    readyState = 1
    sent = []
    constructor() { wsInstance = this }
    send(msg) { this.sent.push(JSON.parse(msg)) }
    close() { this.readyState = 3 }
  }
  sandbox.WebSocket = MockWebSocket

  const session = {
    framebuffer: () => ({ width: rawCanvas.width, height: rawCanvas.height }),
    capture: () => rawCanvas,
    snapshot: async () => rawCanvas,
  }
  const host = {
    get: () => ({
      app: 'demo', device, display, state: 'live', runtime: 'ios', angle: 0,
      session, meter: {}, screen: 'app',
    }),
    key() {}, select() {}, fold() {}, restart() {}, connected() {},
    phone: { services: { state: { hardware: { dark: false } } } },
    gestures: {}, apps: () => [], install: async () => {},
  }
  api.control(host)
  assert.ok(wsInstance)

  // Raw screenshot
  await wsInstance.onmessage({ data: JSON.stringify({ id: 1, name: 'screenshot', args: {} }) })
  const rawReply = wsInstance.sent.find(m => m.id === 1)
  assert.equal(rawReply.error, undefined)
  assert.equal(rawReply.result.width, 390)
  assert.equal(rawReply.result.height, 844)
  assert.equal(rawReply.result.framed, undefined)

  // Framed screenshot
  await wsInstance.onmessage({ data: JSON.stringify({ id: 2, name: 'screenshot', args: { framed: true } }) })
  const framedReply = wsInstance.sent.find(m => m.id === 2)
  assert.equal(framedReply.error, undefined)
  assert.equal(framedReply.result.framed, true)
  assert.ok(framedReply.result.width > 390)
  assert.ok(framedReply.result.height > 844)
  assert.ok(typeof framedReply.result.png === 'string' && framedReply.result.png.length > 0)
})

// ---------------------------------------------------------------------------
// 2. Dynamic Island Interactive Expansion & Live Activity Pill
// ---------------------------------------------------------------------------

test('Dynamic Island expands/collapses on tap, outside tap, Escape, and displays Live Activities', () => {
  const { api, makeEl, dispatchDoc } = makeDomFixture()
  const host = makeEl('div')
  const transitions = []
  const opened = []
  const dismissed = []

  assert.equal(api.hasDynamicIsland(byId.get('iphone-14-pro')), true)
  assert.equal(api.hasDynamicIsland(byId.get('iphone-16-pro-max')), true)
  assert.equal(api.hasDynamicIsland(byId.get('iphone-18-pro-max')), true)
  assert.equal(api.hasDynamicIsland(byId.get('iphone-air')), true)
  assert.equal(api.hasDynamicIsland(byId.get('iphone-se-3')), false)
  assert.equal(api.hasDynamicIsland(byId.get('pixel-7')), false)

  const island = new api.DynamicIsland(host, {
    onOpen: act => opened.push(act?.id ?? 'idle'),
    onDismiss: act => dismissed.push(act?.id ?? 'idle'),
    onStateChange: (state, act) => transitions.push([state, act?.kind ?? 'idle']),
  })

  // Unsupported device hides Dynamic Island and blocks expand
  assert.equal(island.syncDevice(byId.get('pixel-7')), false)
  assert.equal(island.state, 'hidden')
  assert.equal(island.root.hidden, true)
  assert.equal(island.expand(), false)

  // Dynamic Island device starts in compact idle pill
  assert.equal(island.syncDevice(byId.get('iphone-16-pro'), { appTitle: 'Notes' }), true)
  assert.equal(island.state, 'compact')
  assert.equal(island.root.hidden, false)
  assert.equal(island.root.getAttribute('data-kind'), 'idle')

  // Direct tap on compact pill expands smoothly
  const compactBtn = island.root.querySelector('.ios-island-compact')
  compactBtn.click()
  assert.equal(island.state, 'expanded')
  assert.equal(island.expanded, true)
  assert.equal(island.root.getAttribute('aria-expanded'), 'true')
  assert.equal(island.root.querySelector('.ios-island-expanded').hidden, false)

  // Outside tap collapses cleanly
  const outside = makeEl('div')
  dispatchDoc('pointerdown', { target: outside })
  assert.equal(island.state, 'compact')
  assert.equal(island.expanded, false)

  // Live Activity (notification) updates compact & expanded state
  let customOpened = 0
  let customDismissed = 0
  island.setActivity({
    id: 'notice-42',
    kind: 'notification',
    app: 'Mail',
    title: 'New Message',
    subtitle: 'Flight boarding gate updated',
    badge: 'NEW',
    onOpen: () => { customOpened++ },
    onDismiss: () => { customDismissed++ },
  })
  assert.equal(island.root.getAttribute('data-kind'), 'notification')
  assert.equal(island.root.getAttribute('data-has-activity'), 'true')
  assert.equal(island.root.querySelector('.ios-island-trailing').textContent, 'NEW')

  // Expand then collapse via Escape key
  assert.equal(island.expand(), true)
  assert.match(island.root.querySelector('.ios-island-copy').textContent, /Mail · New Message/)
  dispatchDoc('keydown', { key: 'Escape' })
  assert.equal(island.state, 'compact')

  // Quick Open action triggers activity callback and collapses
  island.expand()
  island.root.querySelector('[data-island-action="open"]').click()
  assert.equal(customOpened, 1)
  assert.equal(island.state, 'compact')

  // Quick Dismiss action clears Live Activity and collapses
  island.expand()
  island.root.querySelector('[data-island-action="dismiss"]').click()
  assert.equal(customDismissed, 1)
  assert.equal(island.activity, null)
  assert.equal(island.root.getAttribute('data-kind'), 'idle')
  assert.equal(island.state, 'compact')

  // Recording / audio / timer Live Activity updates tag and button label
  island.setActivity({ id: 'rec-1', kind: 'recording', title: 'Recording Screen', badge: '0:07' }, { expand: true })
  assert.equal(island.state, 'expanded')
  assert.equal(island.root.querySelector('[data-island-action="open"]').textContent, 'Stop')
  island.clearActivity('rec-1')
  assert.equal(island.activity, null)
  assert.equal(island.state, 'compact')
  assert.ok(transitions.length >= 6)
  island.dispose()
})

// ---------------------------------------------------------------------------
// 3. Interactive Notification Banner Actions, Swipe-to-Dismiss & Notification Center
// ---------------------------------------------------------------------------

test('Notification banners support Open, Dismiss, custom payload actions, swipe-up dismiss, and grouped Notification Center', () => {
  const { api, makeEl } = makeDomFixture()

  // Action extraction helper
  const extracted = api.extractNotificationActions({
    id: 'n1', app: 'chat', title: 'Ping', body: 'Hi', time: Date.now(), read: false, protocol: 'apns',
    data: {
      actions: [
        { id: 'reply', title: 'Reply' },
        { id: 'archive', title: 'Archive', destructive: true },
        'Mute',
        { id: 'open', title: 'Open' }, // reserved, ignored
      ],
    },
  })
  assert.deepEqual(JSON.parse(JSON.stringify(extracted)), [
    { id: 'reply', title: 'Reply' },
    { id: 'archive', title: 'Archive', destructive: true },
    { id: 'mute', title: 'Mute' },
  ])

  // Full Phone integration
  const device = byId.get('iphone-16-pro')
  const display = { ...metrics(device) }
  const apps = [
    { id: 'chat', title: 'Chat', engine: 'IPA' },
    { id: 'mail', title: 'Mail', engine: 'IPA' },
  ]
  const launched = []
  const sessionEvents = []
  const model = {
    device,
    display,
    apps,
    tasks: [...apps],
    available: [],
    app: apps[0],
    session: {
      capture: () => null,
      event: (type, payload) => sessionEvents.push({ type, payload: JSON.parse(payload) }),
    },
  }
  const host = {
    get: () => model,
    launch: (app, msg) => launched.push({ app: app.id, id: msg?.id }),
    screen() {}, close() {}, preview: () => null, receive() {}, update() {}, importBuild() {},
  }
  const mount = makeEl('div')
  const phone = new api.Phone(host, mount)
  phone.go('app')
  phone.services.decide(apps[0], 'notifications', 'granted')
  phone.services.decide(apps[1], 'notifications', 'granted')

  // Deliver push with custom actions -> interactive banner renders custom + Open + Dismiss
  const delivered = phone.services.deliver(apps[0], {
    aps: { alert: { title: 'Direct Message', body: 'Are we still on for lunch?' } },
    actions: [
      { id: 'reply', title: 'Quick Reply' },
      { id: 'delete', title: 'Delete', destructive: true },
    ],
  })
  assert.equal(delivered.delivered, true)
  assert.equal(phone.notificationBanner.visible, true)
  assert.equal(phone.notificationBanner.actions.length, 2)

  const actionBtns = phone.notificationBanner.root.querySelectorAll('.ios-banner-btn')
  assert.deepEqual(actionBtns.map(b => b.textContent), ['Quick Reply', 'Delete', 'Open', 'Dismiss'])

  // Trigger custom quick action -> logs notification.action, emits to session, and dismisses banner
  actionBtns[0].click()
  assert.equal(phone.notificationBanner.visible, false)
  assert.ok(phone.services.events.some(e => e.type === 'notification.action' && e.detail?.action === 'reply'))
  assert.ok(sessionEvents.some(e => e.type === 'notification.action' && e.payload.action === 'reply'))

  // Deliver second push -> test swipe-up-to-dismiss via pointer gesture
  phone.services.deliver(apps[1], { title: 'Weekly Digest', body: '3 new updates' })
  assert.equal(phone.notificationBanner.visible, true)

  // Short drag (-10px) does NOT dismiss
  phone.notificationBanner.root.dispatchEvent({ type: 'pointerdown', pointerId: 1, clientY: 100, stopPropagation() {} })
  phone.notificationBanner.root.dispatchEvent({ type: 'pointermove', pointerId: 1, clientY: 90, stopPropagation() {} })
  phone.notificationBanner.root.dispatchEvent({ type: 'pointerup', pointerId: 1, clientY: 90, stopPropagation() {} })
  assert.equal(phone.notificationBanner.visible, true)

  // Upward swipe (-48px) cleanly dismisses banner
  phone.notificationBanner.root.dispatchEvent({ type: 'pointerdown', pointerId: 2, clientY: 120, stopPropagation() {} })
  phone.notificationBanner.root.dispatchEvent({ type: 'pointermove', pointerId: 2, clientY: 72, stopPropagation() {} })
  phone.notificationBanner.root.dispatchEvent({ type: 'pointerup', pointerId: 2, clientY: 72, stopPropagation() {} })
  assert.equal(phone.notificationBanner.visible, false)
  assert.equal(phone.notificationBanner.root.getAttribute('data-dismiss-reason'), 'swipe')

  // Deliver third push -> click Open quick action button
  phone.services.deliver(apps[0], { title: 'Tap Open', body: 'Open me' })
  assert.equal(phone.notificationBanner.visible, true)
  phone.notificationBanner.root.querySelector('[data-banner-action="open"]').click()
  assert.equal(phone.notificationBanner.visible, false)
  assert.equal(launched.length, 1)
  assert.equal(launched[0].app, 'chat')

  // Grouped Notification Center header + Clear all button
  phone.go('notifications')
  const inspected = phone.session.inspect()
  assert.ok(
    inspected.text.some(t => /NOTIFICATION CENTER · \d+ NOTIFICATIONS?/.test(t)),
    'Notification Center renders grouped header with notification count',
  )
  const clearControl = inspected.controls.find(c => c.label === 'Clear all')
  assert.ok(clearControl, 'Notification Center exposes Clear all control')
  const clearBtn = mount.children[1].children.find(b => b.getAttribute?.('aria-label') === 'Clear all')
  clearBtn.onclick()
  assert.equal(phone.notifications.length, 0)
  assert.ok(phone.session.inspect().text.includes('No notifications'))
})

// ---------------------------------------------------------------------------
// 4. Keyboard Shortcuts Cheat Sheet Modal (`?` key, Escape, toolbar button)
// ---------------------------------------------------------------------------

test('Shortcuts cheat sheet lists all simulator shortcuts and toggles via ?, Escape, and toolbar button', async () => {
  const { api, helpDialog, helpCopy } = makeDomFixture()

  // Verify SHORTCUT_GROUPS covers all required shortcuts
  const allText = api.SHORTCUT_GROUPS.flatMap(g => [g.title, ...g.items.flatMap(i => [i.label, i.keys])]).join(' | ')
  for (const required of [
    'D', 'O', 'U', 'Ctrl+Shift+I', 'Ctrl+Shift+K', 'Ctrl+Shift+Z',
    'Alt+drag', 'Alt+Shift+drag', 'Bezel', 'Lock', 'Home', '?',
  ]) {
    assert.ok(allText.includes(required), `Missing shortcut entry: ${required}`)
  }

  api.windowView.help(true)
  assert.equal(helpDialog.open, true)
  assert.equal(helpDialog.getAttribute('data-mode'), 'shortcuts')
  assert.ok(helpCopy.querySelectorAll('.shortcut-group').length >= 4)

  // Verify public/index.html wires the subtle ? button and capture menu buttons
  const html = readFileSync('public/index.html', 'utf8')
  assert.match(html, /id="shortcuts-btn"/)
  assert.match(html, /id="shot-menu-toggle"/)
  assert.match(html, /id="shot-framed"/)
  assert.match(html, /id="shot-copy"/)

  // Boot web/main.ts in an isolated mock DOM to verify ? / Escape / toolbar button toggling
  const { makeEl } = makeDomFixture()
  const ids = new Map()
  const winListeners = new Map()
  const docListeners = new Map()
  const register = (tag, id) => {
    const node = makeEl(tag)
    node.id = id
    ids.set(id, node)
    return node
  }
  const body = register('body', 'body')
  const header = register('header', 'header')
  const tools = register('div', 'tools')
  tools.className = 'tools'
  const divider = register('span', 'tools-divider')
  divider.className = 'divider'
  tools.append(divider)
  header.append(tools)
  body.append(header)

  for (const id of [
    'app-file', 'library', 'hide-nav', 'app-count', 'import', 'apps', 'device-group', 'pins',
    'all-devices', 'device-options', 'shortcuts', 'about', 'veil', 'workspace', 'show-nav',
    'picker', 'dev-icon', 'model', 'runtime', 'notifications', 'lock', 'restart', 'shot',
    'shot-menu-toggle', 'shot-menu', 'shot-raw', 'shot-framed', 'shot-copy', 'shot-copy-framed',
    'record', 'appearance', 'dev-inspector-toggle', 'inspect', 'shortcuts-btn', 'expand',
    'stage', 'viewport', 'device', 'bezel-power', 'bezel-volume', 'bezel-silent', 'bezel-home',
    'screen', 'surface', 'overlay', 'status', 'cutout', 'handle', 'crease', 'second-crease',
    'safe', 'loading', 'launch-icon', 'launch-title', 'load-message', 'retry', 'reference',
    'layout-bounds-overlay', 'layout-bounds-frame', 'hud', 'dock', 'back', 'home', 'recent',
    'rotate', 'fold', 'sound', 'minus', 'zoom', 'plus', 'meta', 'toast', 'dev-inspector',
    'dev-tab-console', 'dev-tab-network', 'dev-tab-layout', 'dev-count-console', 'dev-count-network',
    'dev-count-layout', 'dev-bounds-chip', 'dev-inspector-close', 'dev-panel-console',
    'dev-panel-network', 'dev-panel-layout', 'dev-console-filter', 'dev-console-category',
    'dev-console-copy', 'dev-console-clear', 'dev-console-list', 'dev-network-filter',
    'dev-network-summary', 'dev-network-clear', 'dev-network-table', 'dev-network-body',
    'dev-network-empty', 'dev-layout-bounds-toggle', 'dev-layout-summary', 'dev-layout-refresh',
    'dev-layout-list', 'details', 'close-details', 'detail-body', 'catalog', 'query', 'filters',
    'results',
  ]) {
    const tag = id === 'status' ? 'canvas' : id === 'catalog' ? 'dialog' : 'div'
    const node = register(tag, id)
    if (id === 'shot-menu' || id === 'details' || id === 'dev-inspector') node.hidden = true
    body.append(node)
  }
  const helpEl = register('dialog', 'help')
  const h1 = register('h1', 'help-title')
  const closeBtn = register('button', 'help-close')
  closeBtn.setAttribute('data-close', '')
  const copyEl = register('div', 'help-copy')
  helpEl.append(h1, closeBtn, copyEl)
  body.append(helpEl)

  const themeMeta = register('meta', 'theme-meta')
  const doc = {
    body,
    documentElement: { dataset: {}, style: {} },
    hidden: false,
    title: 'Web Sim',
    createElement: tag => makeEl(tag),
    createElementNS: (_ns, tag) => makeEl(tag),
    createTextNode: t => ({ textContent: String(t), remove() {} }),
    getElementById: id => ids.get(id) ?? null,
    querySelector: sel => {
      if (sel === 'header .tools') return tools
      if (sel === 'meta[name=theme-color]') return themeMeta
      if (sel === 'dialog[open]') return helpEl.open ? helpEl : null
      if (sel === 'dialog[open]:not(#help)') return null
      return null
    },
    querySelectorAll: () => [],
    addEventListener: (t, fn) => { if (!docListeners.has(t)) docListeners.set(t, new Set()); docListeners.get(t).add(fn) },
    removeEventListener: (t, fn) => docListeners.get(t)?.delete(fn),
  }

  const storage = new Map()
  const env = {
    document: doc,
    location: { search: '', hash: '', host: '127.0.0.1:4173', href: 'http://127.0.0.1:4173/', pathname: '/' },
    history: { replaceState() {} },
    sessionStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    matchMedia: () => ({ matches: false, onchange: null }),
    ResizeObserver: class { observe() {} disconnect() {} },
    WebSocket: class { static OPEN = 1; readyState = 3; close() {} },
    fetch: async () => ({ ok: true, json: async () => ({ builds: [] }) }),
    URL,
    URLSearchParams,
    Blob,
    crypto,
    performance: { now: () => 100 },
    Date,
    Image: class {},
    Path2D: class {},
    XMLSerializer: class { serializeToString() { return '<svg/>' } },
    HTMLElement: Object,
    HTMLButtonElement: Object,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail } },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    queueMicrotask,
    addEventListener: (t, fn) => { if (!winListeners.has(t)) winListeners.set(t, new Set()); winListeners.get(t).add(fn) },
    removeEventListener: (t, fn) => winListeners.get(t)?.delete(fn),
    dispatchEvent() {},
    navigator: {},
  }
  env.window = env
  runInNewContext(mainBundle, env)

  const fireKey = (key, target = body) => {
    const ev = {
      type: 'keydown', key, code: key === '?' ? 'Slash' : key,
      target, ctrlKey: false, metaKey: false, altKey: false, shiftKey: key === '?',
      isComposing: false, repeat: false,
      preventDefault() { this.defaultPrevented = true },
      stopPropagation() {},
    }
    for (const fn of [...(winListeners.get('keydown') ?? [])]) fn(ev)
    return ev
  }

  // Typing ? inside an input must NOT open the shortcuts dialog
  const input = makeEl('input')
  fireKey('?', input)
  assert.equal(helpEl.open, false)

  // Pressing ? outside an input opens the Shortcuts modal
  const openEv = fireKey('?', body)
  assert.equal(openEv.defaultPrevented, true)
  assert.equal(helpEl.open, true)
  assert.equal(helpEl.getAttribute('data-mode'), 'shortcuts')
  assert.equal(h1.textContent, 'Keyboard shortcuts')
  assert.ok(copyEl.textContent.includes('Ctrl+Shift+I'))
  assert.ok(copyEl.textContent.includes('Alt+Shift+drag'))

  // Pressing Escape closes the Shortcuts modal cleanly
  fireKey('Escape', body)
  assert.equal(helpEl.open, false)

  // Pressing ? toggles open -> closed
  fireKey('?', body)
  assert.equal(helpEl.open, true)
  fireKey('?', body)
  assert.equal(helpEl.open, false)

  // Clicking the toolbar ? icon button toggles the modal
  ids.get('shortcuts-btn').click()
  assert.equal(helpEl.open, true)
  ids.get('shortcuts-btn').click()
  assert.equal(helpEl.open, false)

  // Capture popover menu toggles via chevron button and closes on Escape
  const shotMenu = ids.get('shot-menu')
  const shotToggle = ids.get('shot-menu-toggle')
  assert.equal(shotMenu.hidden, true)
  shotToggle.click()
  assert.equal(shotMenu.hidden, false)
  assert.equal(shotToggle.getAttribute('aria-expanded'), 'true')
  fireKey('Escape', body)
  assert.equal(shotMenu.hidden, true)
  assert.equal(shotToggle.getAttribute('aria-expanded'), 'false')
})
