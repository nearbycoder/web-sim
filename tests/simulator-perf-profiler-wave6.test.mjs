import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { runInNewContext } from 'node:vm'
import { build, buildSync } from 'esbuild'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import makePerformance from '../runtime/wasm/performance.mjs'
import { listenControl } from '../runtime/control.mjs'
import { byId, metrics } from '../runtime/devices.mjs'
import {
  cliArguments,
  cliConfig,
  cliHelp,
  commands,
  parseCommand,
} from '../agent/protocol.mjs'

const perfBundle = buildSync({
  stdin: {
    contents: `
      export {
        FRAME_HISTORY_LIMIT,
        FrameMeter,
        JANK_FRAME_MS,
        LONG_FRAME_MS,
        TARGET_30FPS_MS,
        TARGET_60FPS_MS,
        frameTimeTier,
        readMemorySnapshot,
      } from './web/performance'
      export { control } from './web/control'
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'iife',
  globalName: 'perfMod',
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

function loadPerfRealm(overrides = {}) {
  let clock = 1000
  const realm = {
    URL,
    URLSearchParams,
    WebSocket: class { static OPEN = 1; readyState = 1; send() {}; close() {} },
    document: { hidden: false, addEventListener() {}, removeEventListener() {}, getElementById: () => null },
    window: { setTimeout, clearTimeout, addEventListener() {} },
    location: { host: 'isolated.invalid', hash: '', href: 'http://isolated.invalid/' },
    history: { replaceState() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    performance: { now: () => clock },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    setTimeout,
    clearTimeout,
    ...overrides,
  }
  runInNewContext(perfBundle, realm)
  return {
    perfMod: realm.perfMod,
    realm,
    getClock: () => clock,
    setClock: v => { clock = v },
    advance: dt => { clock += dt; return clock },
  }
}

test('Oil performance module classifies frame tiers and dropped frame estimates accurately', () => {
  const oil = makePerformance({})
  assert.equal(oil.frame_budget_us(), 16667)
  assert.equal(oil.jank_threshold_us(), 20000)
  assert.equal(oil.long_threshold_us(), 33000)

  // Tier 0 = green (<= 16.7ms), Tier 1 = amber (16.7..33.333ms), Tier 2 = red (> 33.333ms)
  assert.equal(oil.frame_tier(0), 0)
  assert.equal(oil.frame_tier(16600), 0)
  assert.equal(oil.frame_tier(16670), 0)
  assert.equal(oil.frame_tier(16700), 0)
  assert.equal(oil.frame_tier(16701), 1)
  assert.equal(oil.frame_tier(20000), 1)
  assert.equal(oil.frame_tier(33333), 1)
  assert.equal(oil.frame_tier(33334), 2)
  assert.equal(oil.frame_tier(50000), 2)

  // Dropped frames estimate relative to 60Hz (16.667ms) budget
  assert.equal(oil.estimated_dropped(0), 0)
  assert.equal(oil.estimated_dropped(16667), 0)
  assert.equal(oil.estimated_dropped(20000), 0)
  assert.equal(oil.estimated_dropped(25001), 1)
  assert.equal(oil.estimated_dropped(33333), 1)
  assert.equal(oil.estimated_dropped(50000), 2)
  assert.equal(oil.estimated_dropped(100000), 5)
})

test('FrameMeter tracks 60-frame ring buffer, p50/p95/avg, jank/long/dropped counts, reset, and memory stats', async () => {
  const perfMemory = {
    usedJSHeapSize: 18 * 1024 * 1024,
    totalJSHeapSize: 32 * 1024 * 1024,
    jsHeapSizeLimit: 256 * 1024 * 1024,
  }
  const { perfMod, advance } = loadPerfRealm()
  perfMod // ensure loaded
  const { FrameMeter, FRAME_HISTORY_LIMIT, frameTimeTier, readMemorySnapshot } = perfMod

  assert.equal(FRAME_HISTORY_LIMIT, 60)
  assert.equal(frameTimeTier(16.6), 'good')
  assert.equal(frameTimeTier(24.5), 'warn')
  assert.equal(frameTimeTier(41.2), 'poor')

  const meter = new FrameMeter()

  // Drive 85 intervals through frame() so the 60-frame ring buffer wraps around.
  // First 25 intervals are 10ms (evicted), last 60 intervals have known distribution:
  // 50 smooth frames (16ms), 6 jank frames (25ms), 4 long frames (40ms).
  let t = advance(0)
  meter.frame(t)
  for (let i = 0; i < 25; i++) {
    t = advance(10)
    meter.frame(t)
  }
  const expectedWindow = [
    ...Array(50).fill(16),
    ...Array(6).fill(25),
    ...Array(4).fill(40),
  ]
  for (const dt of expectedWindow) {
    t = advance(dt)
    meter.frame(t)
  }

  assert.equal(meter.history.length, 60)
  assert.deepEqual(Array.from(meter.history), expectedWindow)
  assert.equal(meter.totalFrames, 86)
  assert.equal(meter.jankFrames, 10) // 6 * 25ms + 4 * 40ms (> 20ms)
  assert.equal(meter.longFrames, 4)  // 4 * 40ms (> 33ms)
  assert.equal(meter.droppedFrames, 4) // 4 * 40ms => 1 dropped frame each at 60Hz

  // Attach Chromium performance.memory and test session.memory() variants
  const { perfMod: memMod, realm: memRealm } = loadPerfRealm()
  memRealm.performance.memory = perfMemory
  const objSession = {
    memory: () => ({ guestBytes: 12 * 1024 * 1024, runtime: 'ios' }),
  }
  const numSession = {
    memory: () => 4 * 1024 * 1024,
  }
  const throwingSession = {
    memory: () => { throw new Error('guest disposed') },
  }

  const m2 = new memMod.FrameMeter()
  for (const dt of expectedWindow) m2.recordFrame(dt)
  const snap = m2.snapshot({ session: objSession, runtime: 'ios' })

  assert.equal(snap.history.length, 60)
  assert.equal(snap.avgFrameMs, Math.round(((50 * 16 + 6 * 25 + 4 * 40) / 60) * 100) / 100)
  assert.equal(snap.p50FrameMs, 16)
  assert.equal(snap.p95FrameMs, 40) // index floor(59 * 0.95) = 56 -> in the 40ms tail [56..59]
  assert.equal(snap.maxFrameMs, 40)
  assert.equal(snap.jankFrames, 10)
  assert.equal(snap.longFrames, 4)
  assert.ok(snap.droppedFrames >= 4)
  assert.ok(snap.fps > 40 && snap.fps < 65)
  assert.equal(snap.jsHeapBytes, 18 * 1024 * 1024)
  assert.equal(snap.jsHeapTotalBytes, 32 * 1024 * 1024)
  assert.equal(snap.jsHeapLimitBytes, 256 * 1024 * 1024)
  assert.equal(snap.guestBytes, 12 * 1024 * 1024)
  assert.equal(snap.runtime, 'ios')

  // Numeric session.memory() and throwing session.memory() fallback
  const numMem = memMod.readMemorySnapshot(numSession, 'apk')
  assert.equal(numMem.guestBytes, 4 * 1024 * 1024)
  assert.equal(numMem.runtime, 'apk')
  const errMem = memMod.readMemorySnapshot(throwingSession, 'unity')
  assert.equal(errMem.guestBytes, undefined)
  assert.equal(errMem.jsHeapBytes, 18 * 1024 * 1024)
  assert.equal(errMem.runtime, 'unity')

  // sample() backwards compatibility vs detailed:true
  const basic = await m2.sample(10)
  assert.equal(Object.hasOwn(basic, 'detailed'), false)
  assert.equal(Object.hasOwn(basic, 'history'), false)
  assert.equal(Object.hasOwn(basic, 'memory'), false)
  assert.equal(typeof basic.elapsedMs, 'number')

  const detailed = await m2.sample(10, { detailed: true, session: objSession, runtime: 'ios' })
  assert.equal(detailed.detailed, true)
  assert.equal(detailed.avgFrameMs, snap.avgFrameMs)
  assert.equal(detailed.p50FrameMs, 16)
  assert.equal(detailed.p95FrameMs, 40)
  assert.equal(detailed.jankFrames, 10)
  assert.equal(detailed.longFrames, 4)
  assert.deepEqual(Array.from(detailed.history), expectedWindow)
  assert.equal(detailed.jsHeapBytes, 18 * 1024 * 1024)
  assert.equal(detailed.guestBytes, 12 * 1024 * 1024)
  assert.equal(detailed.memory.guestBytes, 12 * 1024 * 1024)
  assert.equal(detailed.memory.jsHeapBytes, 18 * 1024 * 1024)

  // reset() zeroes all counters and history while keeping the meter functional
  m2.reset()
  const afterReset = m2.snapshot({ session: objSession, runtime: 'ios' })
  assert.deepEqual(Array.from(afterReset.history), [])
  assert.equal(afterReset.totalFrames, 0)
  assert.equal(afterReset.jankFrames, 0)
  assert.equal(afterReset.longFrames, 0)
  assert.equal(afterReset.droppedFrames, 0)
  assert.equal(afterReset.avgFrameMs, 0)
  assert.equal(afterReset.p50FrameMs, 0)
  assert.equal(afterReset.p95FrameMs, 0)

  m2.recordFrame(16.5)
  assert.deepEqual(Array.from(m2.history), [16.5])
  assert.equal(m2.totalFrames, 1)

  meter.dispose()
  m2.dispose()
  void readMemorySnapshot
})

test('performance --detailed protocol schema, CLI config/args/help, and MCP sim_performance agree', async t => {
  // Backwards-compatible default without detailed
  const defaultParsed = parseCommand('performance', {})
  assert.deepEqual(defaultParsed, { duration: 3000 })
  assert.equal(Object.hasOwn(defaultParsed, 'detailed'), false)

  // Explicit detailed boolean
  assert.deepEqual(parseCommand('performance', { detailed: true }), { duration: 3000, detailed: true })
  assert.deepEqual(parseCommand('performance', { duration: 1500, detailed: false }), { duration: 1500, detailed: false })
  assert.throws(() => parseCommand('performance', { detailed: 'yes' }))

  // CLI config, help, and argument parsing
  const { flags, options } = cliConfig()
  assert.deepEqual(options.detailed, { type: 'boolean' })
  assert.equal(flags.get('detailed'), 'detailed')
  assert.match(cliHelp('performance'), /--detailed/)
  assert.deepEqual(
    cliArguments('performance', ['1200'], { detailed: true }, flags, 'tab-1'),
    { duration: 1200, detailed: true, session: 'tab-1' },
  )
  assert.equal(commands.performance.read, true)

  // Live CLI & MCP transport round-trip against an isolated local control socket
  const cwd = await mkdtemp(join(tmpdir(), 'web-sim-perf-wave6-'))
  const prevLocal = process.env.LOCALAPPDATA
  if (process.platform === 'win32') process.env.LOCALAPPDATA = cwd
  t.after(async () => {
    if (prevLocal === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = prevLocal
    await rm(cwd, { recursive: true, force: true })
  })

  const token = process.pid * 100000 + (Date.now() % 100000) + 77
  const env = { ...process.env, PORT: String(token), WEB_SIM_SESSION: 'perf-tab' }
  const received = []
  const local = await listenControl(token, async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const { name, args } = JSON.parse(raw)
    received.push({ name, args })
    const result = args.detailed
      ? {
          elapsedMs: args.duration,
          frames: 60,
          deliveredFps: 60,
          detailed: true,
          avgFrameMs: 16.6,
          p50FrameMs: 16.5,
          p95FrameMs: 19.2,
          jankFrames: 1,
          longFrames: 0,
          droppedFrames: 0,
          history: [16.5, 16.6, 19.2],
          memory: { jsHeapBytes: 10485760, guestBytes: 4194304, runtime: 'ios' },
        }
      : { elapsedMs: args.duration, frames: 60, deliveredFps: 60 }
    res.end(JSON.stringify({ result }))
  })
  t.after(() => { local.close(); local.closeAllConnections() })

  const cli = async (...args) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [resolve('agent/cli.mjs'), ...args, '--json'],
      { env, cwd },
    )
    return JSON.parse(stdout.trim())
  }

  const cliBasic = await cli('performance', '1000')
  assert.equal(cliBasic.frames, 60)
  assert.equal(Object.hasOwn(cliBasic, 'detailed'), false)

  const cliDetailed = await cli('performance', '1200', '--detailed')
  assert.equal(cliDetailed.detailed, true)
  assert.equal(cliDetailed.p95FrameMs, 19.2)
  assert.deepEqual(cliDetailed.history, [16.5, 16.6, 19.2])

  assert.deepEqual(received.splice(0), [
    { name: 'performance', args: { session: 'perf-tab', duration: 1000 } },
    { name: 'performance', args: { session: 'perf-tab', duration: 1200, detailed: true } },
  ])

  const client = new Client({ name: 'perf-wave6-test', version: '1' })
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [resolve('agent/mcp.mjs')],
    env,
    cwd,
  }))
  t.after(() => client.close())

  const { tools } = await client.listTools()
  const perfTool = tools.find(tool => tool.name === 'sim_performance')
  assert.ok(perfTool)
  assert.equal(perfTool.annotations.readOnlyHint, true)
  assert.equal(perfTool.inputSchema.properties.detailed.type, 'boolean')

  const mcpReply = await client.callTool({
    name: 'sim_performance',
    arguments: { session: 'perf-tab', duration: 1500, detailed: true },
  })
  assert.ok(!mcpReply.isError)
  const parsed = JSON.parse(mcpReply.content[0].text)
  assert.equal(parsed.detailed, true)
  assert.equal(parsed.memory.guestBytes, 4194304)
  assert.deepEqual(received, [
    { name: 'performance', args: { session: 'perf-tab', duration: 1500, detailed: true } },
  ])
})

test('web/control.ts performance bridge supports detailed:true while preserving backwards compatibility', async () => {
  let wsInstance = null
  const replies = []
  const { perfMod, realm } = loadPerfRealm({
    WebSocket: class {
      static OPEN = 1
      readyState = 1
      constructor() { wsInstance = this }
      send(msg) { replies.push(JSON.parse(msg)) }
      close() {}
    },
  })
  realm.performance.memory = {
    usedJSHeapSize: 22 * 1024 * 1024,
    totalJSHeapSize: 40 * 1024 * 1024,
    jsHeapSizeLimit: 512 * 1024 * 1024,
  }

  const device = byId.get('iphone-17-pro')
  const display = metrics(device, true, false, 180)
  const meter = new perfMod.FrameMeter()
  meter.recordFrame(15.2)
  meter.recordFrame(16.4)
  meter.recordFrame(24.8)
  meter.recordFrame(39.5)

  const session = {
    framebuffer: () => ({ width: display.px, height: display.py }),
    capture: () => null,
    memory: () => ({ guestBytes: 9 * 1024 * 1024, runtime: 'ios' }),
    dispose() {}, sound() {}, resize() {}, restart() {}, key() {}, touch() {},
  }

  perfMod.control({
    get: () => ({
      app: 'demo',
      device,
      display,
      state: 'live',
      runtime: 'ios',
      angle: 180,
      session,
      meter,
      screen: 'app',
    }),
    key() {}, select() {}, fold() {}, restart() {}, connected() {},
    phone: { services: { state: { hardware: { dark: false } }, log() {} } },
    gestures: { contact: null, touch() {}, pinch: async () => ({}) },
    apps: () => [],
    install: async () => {},
  })

  // Plain performance request (no detailed flag)
  await wsInstance.onmessage({ data: JSON.stringify({ id: 'p1', name: 'performance', args: { duration: 15 } }) })
  const plainReply = replies.find(r => r.id === 'p1')
  assert.ok(plainReply && !plainReply.error, plainReply?.error)
  assert.equal(plainReply.result.app, 'demo')
  assert.equal(Object.hasOwn(plainReply.result, 'detailed'), false)
  assert.equal(Object.hasOwn(plainReply.result, 'history'), false)
  assert.equal(Object.hasOwn(plainReply.result, 'memory'), false)

  // Detailed performance request
  await wsInstance.onmessage({ data: JSON.stringify({ id: 'p2', name: 'performance', args: { duration: 15, detailed: true } }) })
  const detReply = replies.find(r => r.id === 'p2')
  assert.ok(detReply && !detReply.error, detReply?.error)
  assert.equal(detReply.result.app, 'demo')
  assert.equal(detReply.result.detailed, true)
  assert.deepEqual(Array.from(detReply.result.history), [15.2, 16.4, 24.8, 39.5])
  assert.equal(detReply.result.jankFrames, 2)
  assert.equal(detReply.result.longFrames, 1)
  assert.equal(detReply.result.p50FrameMs, 16.4)
  assert.equal(detReply.result.p95FrameMs, 24.8)
  assert.equal(detReply.result.jsHeapBytes, 22 * 1024 * 1024)
  assert.equal(detReply.result.guestBytes, 9 * 1024 * 1024)
  assert.equal(detReply.result.memory.jsHeapBytes, 22 * 1024 * 1024)
  assert.equal(detReply.result.memory.guestBytes, 9 * 1024 * 1024)
  assert.equal(detReply.result.memory.runtime, 'ios')

  meter.dispose()
})

test('Developer Inspector Performance tab renders KPI pills, 60-frame SVG sparkline with 16.6/33.3ms lines, Reset, and Copy JSON', async () => {
  const html = readFileSync('public/index.html', 'utf8')
  const css = readFileSync('web/style.css', 'utf8')

  // Verify HTML & CSS hooks
  assert.match(html, /id="dev-tab-performance"/)
  assert.match(html, /id="dev-panel-performance"/)
  assert.match(html, /id="dev-perf-sparkline"/)
  assert.match(html, /id="dev-perf-fps"/)
  assert.match(html, /id="dev-perf-avg"/)
  assert.match(html, /id="dev-perf-p95"/)
  assert.match(html, /id="dev-perf-jank"/)
  assert.match(html, /id="dev-perf-memory"/)
  assert.match(html, /id="dev-perf-copy"/)
  assert.match(html, /id="dev-perf-reset"/)
  assert.match(css, /\.dev-perf-sparkline/)
  assert.match(css, /\.dev-kpi\[data-tier=good\]/)

  const nodes = new Map()
  const saved = new Map()
  let copiedText = ''
  let clock = 5000
  let capturedLaunch = null

  const makeEvents = () => {
    const map = new Map()
    return {
      addEventListener(n, fn) { if (!map.has(n)) map.set(n, new Set()); map.get(n).add(fn) },
      removeEventListener(n, fn) { map.get(n)?.delete(fn) },
      emit(n, arg) { for (const fn of map.get(n) || []) fn(arg) },
    }
  }
  const makeEl = tag => {
    const ctx = new Proxy({ createLinearGradient: () => ({ addColorStop() {} }), measureText: t => ({ width: t.length * 6 }) },
      { get: (o, k) => o[k] ?? (() => {}) })
    const classes = new Set(), attrs = new Map()
    const style = { setProperty(k, v) { this[k] = String(v) }, removeProperty(k) { delete this[k] } }
    return {
      tagName: tag.toUpperCase(), id: '', value: '', checked: false, hidden: false, children: [], textContent: '',
      style, dataset: {}, clientWidth: 900, clientHeight: 760, ...makeEvents(),
      classList: { add: n => classes.add(n), remove: n => classes.delete(n), contains: n => classes.has(n), toggle: (n, b) => (b ? classes.add(n) : classes.delete(n)) },
      getContext: () => ctx,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 393, height: 852 }),
      append(...items) { for (const item of items) { this.children.push(item); if (item?.id) nodes.set(item.id, item) } },
      appendChild(item) { this.append(item); return item },
      replaceChildren(...items) { this.children = [...items] },
      setAttribute(k, v) { attrs.set(k, String(v)); this[k] = String(v); if (k === 'id') nodes.set(String(v), this) },
      getAttribute: k => attrs.get(k) ?? null,
      removeAttribute(k) { attrs.delete(k) },
      querySelector(sel) {
        if (sel.startsWith('#')) return nodes.get(sel.slice(1)) ?? null
        return makeEl('span')
      },
      click() { this.onclick?.() },
      remove() {}, scrollTo() {}, focus() {},
    }
  }
  for (const [, tag, id, attrs] of html.matchAll(/<([a-z0-9]+)\b[^>]*?\bid="([^"]+)"([^>]*)>/g)) {
    const el = makeEl(tag); el.id = id; el.hidden = /\bhidden\b/.test(attrs); nodes.set(id, el)
  }

  const intervals = new Map()
  let nextInterval = 1
  const win = {
    ...makeEvents(),
    setTimeout: () => 1,
    setInterval: fn => { const id = nextInterval++; intervals.set(id, fn); return id },
    clearInterval: id => { intervals.delete(id) },
  }
  const doc = {
    ...makeEvents(), hidden: false, createElement: makeEl, createElementNS: (_, tag) => makeEl(tag),
    getElementById: id => nodes.get(id) ?? null, querySelectorAll: () => [], querySelector: () => makeEl('div'),
    documentElement: makeEl('html'), body: makeEl('body'),
  }
  const loc = new URL('http://isolated.invalid/?app=demo')
  const realm = {
    URL, URLSearchParams, document: doc, window: win, location: loc,
    navigator: { clipboard: { writeText: async text => { copiedText = text } } },
    Image: class { complete = true; naturalWidth = 96 },
    XMLSerializer: class { serializeToString() { return '<svg/>' } },
    Path2D: class {}, crypto,
    performance: {
      now: () => clock,
      memory: { usedJSHeapSize: 14 * 1024 * 1024, totalJSHeapSize: 28 * 1024 * 1024, jsHeapSizeLimit: 256 * 1024 * 1024 },
    },
    history: { replaceState(_s, _t, u) { loc.href = u } },
    matchMedia: () => ({ matches: false, onchange: null }),
    ResizeObserver: class { observe() {} },
    sessionStorage: { getItem: k => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) },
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
      }
    },
  }

  runInNewContext(mainBundle, realm)
  await new Promise(r => setImmediate(r))
  await new Promise(r => setImmediate(r))

  assert.ok(capturedLaunch, 'app should have mounted')

  // Emit live frames covering green (<=16.6ms), amber (16.7..33.3ms), and red (>33.3ms)
  capturedLaunch.frame()
  for (const dt of [14, 16, 16.5, 24, 28, 42]) {
    clock += dt
    capturedLaunch.frame()
  }

  // Open Developer Inspector and switch to the 4th Performance tab
  nodes.get('dev-inspector-toggle').onclick()
  assert.equal(nodes.get('dev-inspector').hidden, false)
  nodes.get('dev-tab-performance').onclick()

  assert.equal(nodes.get('dev-tab-performance').getAttribute('aria-selected'), 'true')
  assert.equal(nodes.get('dev-tab-console').getAttribute('aria-selected'), 'false')
  assert.equal(nodes.get('dev-panel-performance').hidden, false)
  assert.equal(nodes.get('dev-panel-console').hidden, true)
  assert.equal(nodes.get('dev-panel-network').hidden, true)
  assert.equal(nodes.get('dev-panel-layout').hidden, true)

  // Verify live KPI pills
  assert.ok(Number(nodes.get('dev-perf-fps').textContent) > 0)
  assert.match(nodes.get('dev-perf-avg').textContent, /\d+\.\d ms/)
  assert.equal(nodes.get('dev-perf-p95').textContent, '28.0 ms')
  assert.equal(nodes.get('dev-perf-jank').textContent, '3') // 24, 28, 42ms > 20ms
  assert.match(nodes.get('dev-perf-memory').textContent, /6\.00 MB · JS 14\.00 MB/)
  assert.match(nodes.get('dev-perf-summary').textContent, /7 frames/)

  // Verify 60-frame SVG sparkline graph: 16.6ms & 33.3ms threshold lines + green/amber/red bars + polyline
  const svg = nodes.get('dev-perf-sparkline')
  const lines = svg.children.filter(c => c.tagName === 'LINE')
  const line16 = lines.find(l => l.getAttribute('data-threshold') === '16.6')
  const line33 = lines.find(l => l.getAttribute('data-threshold') === '33.3')
  assert.ok(line16, 'missing 16.6ms (60fps) threshold line')
  assert.ok(line33, 'missing 33.3ms (30fps) threshold line')
  assert.ok(Number(line33.getAttribute('y1')) < Number(line16.getAttribute('y1')), '33.3ms line should sit above 16.6ms line')

  const labels = svg.children.filter(c => c.tagName === 'TEXT').map(t => t.textContent)
  assert.ok(labels.some(t => t.includes('16.6ms')))
  assert.ok(labels.some(t => t.includes('33.3ms')))

  const bars = svg.children.filter(c => c.tagName === 'RECT' && c.getAttribute('class') === 'dev-perf-bar')
  assert.equal(bars.length, 6)
  assert.deepEqual(bars.map(b => b.getAttribute('data-tier')), ['good', 'good', 'good', 'warn', 'warn', 'poor'])
  assert.equal(bars[0].getAttribute('fill'), '#34c759')
  assert.equal(bars[3].getAttribute('fill'), '#ff9f0a')
  assert.equal(bars[5].getAttribute('fill'), '#ff453a')

  const polyline = svg.children.find(c => c.tagName === 'POLYLINE')
  assert.ok(polyline && polyline.getAttribute('points').split(' ').length === 6)

  // Copy Report JSON exports complete telemetry JSON
  nodes.get('dev-perf-copy').onclick()
  const report = JSON.parse(copiedText)
  assert.equal(report.app, 'demo')
  assert.equal(report.jankFrames, 3)
  assert.equal(report.longFrames, 1)
  assert.equal(report.guestBytes, 6 * 1024 * 1024)
  assert.equal(report.jsHeapBytes, 14 * 1024 * 1024)
  assert.deepEqual(report.history, [14, 16, 16.5, 24, 28, 42])

  // Reset Metrics clears KPIs and bars while keeping threshold lines
  nodes.get('dev-perf-reset').onclick()
  assert.equal(nodes.get('dev-perf-fps').textContent, '0')
  assert.equal(nodes.get('dev-perf-avg').textContent, '0.0 ms')
  assert.equal(nodes.get('dev-perf-p95').textContent, '0.0 ms')
  assert.equal(nodes.get('dev-perf-jank').textContent, '0')
  const barsAfterReset = svg.children.filter(c => c.tagName === 'RECT' && c.getAttribute('class') === 'dev-perf-bar')
  assert.equal(barsAfterReset.length, 0)
  assert.ok(svg.children.some(c => c.tagName === 'LINE' && c.getAttribute('data-threshold') === '16.6'))
  assert.ok(svg.children.some(c => c.tagName === 'LINE' && c.getAttribute('data-threshold') === '33.3'))
})
