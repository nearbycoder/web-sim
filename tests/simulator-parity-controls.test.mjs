import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { build, buildSync } from 'esbuild'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { listenControl } from '../runtime/control.mjs'
import { httpGateway } from '../runtime/http.mjs'
import { pack } from '../runtime/http-protocol.mjs'
import { byId, metrics } from '../runtime/devices.mjs'
import {
  cliArguments,
  cliConfig,
  cliHelp,
  cliInvocation,
  commands,
  parseCommand,
} from '../agent/protocol.mjs'
import {
  NETWORK_PROFILES,
  createTransport,
  getNetworkCondition,
  normalizeNetworkCondition,
  resetNetworkCondition,
  setNetworkCondition,
} from '../web/transport.mjs'

const bundle = buildSync({
  stdin: {
    contents: `
      export { Services, NETWORK_PROFILES } from './web/services'
      export { Phone, BiometricPill, VolumeHud, SimulatorControls } from './web/system'
      export { time, simulatedDate, status } from './web/launcher'
      export { Paint } from './web/paint'
      export { control } from './web/control'
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'iife',
  globalName: 'sim',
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

function makeStorage(initial = null) {
  let raw = initial ? JSON.stringify(initial) : null
  return {
    getItem: () => raw,
    setItem: (_k, v) => { raw = String(v) },
  }
}

function makeMockEnv() {
  const timers = new Map()
  let nextTimer = 1
  const makeEl = tag => {
    const attrs = new Map()
    const classes = new Set()
    const listeners = new Map()
    const fillRects = []
    const drawnText = []
    const ctx = new Proxy({
      fillStyle: '',
      strokeStyle: '',
      measureText: t => ({ width: String(t).length * 7 }),
      fillText: (t, x, y) => drawnText.push({ text: t, x, y, fill: ctx.fillStyle }),
      fill: () => fillRects.push({ fill: ctx.fillStyle }),
      createLinearGradient: () => ({ addColorStop() {} }),
    }, { get: (o, k) => (k in o ? o[k] : () => {}) })
    const el = {
      tagName: tag.toUpperCase(),
      id: '',
      type: '',
      value: '',
      checked: false,
      hidden: false,
      disabled: false,
      isConnected: true,
      style: {},
      dataset: {},
      children: [],
      _fillRects: fillRects,
      _drawnText: drawnText,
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
      setAttribute(name, val) {
        const s = String(val)
        attrs.set(name, s)
        if (name === 'id') this.id = s
        else if (name === 'class') this.className = s
        else if (name.startsWith('data-')) {
          const prop = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())
          this.dataset[prop] = s
        }
      },
      getAttribute: name => attrs.get(name) ?? null,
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
      querySelector(sel) {
        const walk = node => {
          for (const c of node.children || []) {
            if (!c || typeof c !== 'object') continue
            if (sel.startsWith('#') && c.id === sel.slice(1)) return c
            if (sel.startsWith('.') && c.classList?.contains(sel.slice(1))) return c
            const attrMatch = sel.match(/^\[([^=\]]+)="([^"]*)"\]$/)
            if (attrMatch && c.getAttribute?.(attrMatch[1]) === attrMatch[2]) return c
            const hit = walk(c)
            if (hit) return hit
          }
          return null
        }
        return walk(this)
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, [])
        listeners.get(type).push(fn)
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type)
        if (list) { const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1) }
      },
      getContext: () => ctx,
      focus() { doc.activeElement = this },
      blur() { if (doc.activeElement === this) doc.activeElement = null },
      remove() { this.isConnected = false },
    }
    return el
  }
  const doc = {
    hidden: false,
    activeElement: null,
    createElement: makeEl,
    createElementNS: (_ns, tag) => makeEl(tag),
    addEventListener() {},
    removeEventListener() {},
  }
  const setTimeoutMock = (fn, ms) => {
    const id = nextTimer++
    timers.set(id, { fn, ms })
    return id
  }
  const clearTimeoutMock = id => { timers.delete(id) }
  const sessionStorage = makeStorage()
  const win = {
    addEventListener() {},
    removeEventListener() {},
    setTimeout: setTimeoutMock,
    clearTimeout: clearTimeoutMock,
    dispatchEvent() {},
  }
  const ctx = {
    document: doc,
    window: win,
    sessionStorage,
    crypto,
    performance: { now: () => 100 },
    queueMicrotask,
    setTimeout: setTimeoutMock,
    clearTimeout: clearTimeoutMock,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    Image: class {},
    Path2D: class {},
    XMLSerializer: class { serializeToString() { return '<svg/>' } },
  }
  runInNewContext(bundle, ctx)
  return { ...ctx.sim, makeEl, doc, timers, sessionStorage }
}

test('Protocol schema parses shake, biometrics, open_url, clipboard, clear_data, hardware keys and new configure fields', () => {
  // New commands present in schema
  for (const name of ['shake', 'biometrics', 'open_url', 'clipboard', 'clear_data']) {
    assert.ok(Object.hasOwn(commands, name), 'Missing command ' + name)
  }
  assert.deepEqual(parseCommand('shake', {}), {})
  assert.deepEqual(parseCommand('biometrics', { enrolled: true, match: true }), { enrolled: true, match: true })
  assert.deepEqual(parseCommand('biometrics', { fail: true }), { fail: true })
  assert.deepEqual(parseCommand('biometrics', { cancel: true }), { cancel: true })
  assert.throws(() => parseCommand('biometrics', { match: true, fail: true }), /at most one/)
  assert.throws(() => parseCommand('biometrics', { fail: true, cancel: true }), /at most one/)

  assert.deepEqual(parseCommand('open_url', { url: 'myapp://settings/profile' }), { url: 'myapp://settings/profile' })
  assert.deepEqual(parseCommand('open_url', { url: 'https://example.com/invite?id=42' }), { url: 'https://example.com/invite?id=42' })
  assert.throws(() => parseCommand('open_url', { url: 'not a url' }), /Invalid URL/)

  assert.deepEqual(parseCommand('clipboard', { action: 'get' }), { action: 'get' })
  assert.deepEqual(parseCommand('clipboard', { action: 'set', text: 'hello sim' }), { action: 'set', text: 'hello sim' })
  assert.throws(() => parseCommand('clipboard', { action: 'set' }), /requires text/)

  assert.deepEqual(parseCommand('clear_data', {}), {})
  assert.deepEqual(parseCommand('clear_data', { app: 'demo-app' }), { app: 'demo-app' })

  // Extended hardware keys
  for (const code of ['VolumeUp', 'VolumeDown', 'Mute']) {
    assert.equal(parseCommand('key', { code }).code, code)
  }
  assert.throws(() => parseCommand('key', { code: 'UnknownHardwareKey' }))

  // Extended configure settings
  const cfg = parseCommand('configure', {
    settings: {
      networkProfile: '3g',
      latencyMs: 250,
      kbps: 1024,
      locale: 'ja-JP',
      timeZone: 'Asia/Tokyo',
      hour24: true,
      clockMs: 1735689600000,
      lowPower: true,
      appearance: 'system',
    },
  })
  assert.equal(cfg.settings.networkProfile, '3g')
  assert.equal(cfg.settings.latencyMs, 250)
  assert.equal(cfg.settings.kbps, 1024)
  assert.equal(cfg.settings.locale, 'ja-JP')
  assert.equal(cfg.settings.timeZone, 'Asia/Tokyo')
  assert.equal(cfg.settings.hour24, true)
  assert.equal(cfg.settings.clockMs, 1735689600000)
  assert.equal(cfg.settings.lowPower, true)
  assert.equal(cfg.settings.appearance, 'system')

  // Nullable hour24 and clockMs reset cleanly
  const resetCfg = parseCommand('configure', { settings: { hour24: null, clockMs: null } })
  assert.equal(resetCfg.settings.hour24, null)
  assert.equal(resetCfg.settings.clockMs, null)
  assert.throws(() => parseCommand('configure', { settings: { latencyMs: 20000 } }))
  assert.throws(() => parseCommand('configure', { settings: { networkProfile: '5g-invalid' } }))

  // CLI argument parsing & help
  const { flags, options } = cliConfig()
  assert.equal(options.enrolled.type, 'boolean')
  assert.equal(options.match.type, 'boolean')
  assert.equal(options.fail.type, 'boolean')
  assert.equal(options.cancel.type, 'boolean')
  assert.equal(cliInvocation('open_url', false, 1), 'command')
  assert.equal(cliInvocation('open_url', false, 2), 'unexpected')
  assert.equal(cliInvocation('clipboard', false, 2), 'command')
  assert.deepEqual(cliArguments('open_url', ['myapp://go'], {}, flags, 'tab1'), { url: 'myapp://go', session: 'tab1' })
  assert.deepEqual(cliArguments('clipboard', ['set', 'copied'], {}, flags, 'tab1'), { action: 'set', text: 'copied', session: 'tab1' })
  assert.match(cliHelp('open_url'), /open_url url/)
})

test('MCP exposes sim_shake, sim_biometrics, sim_open_url, sim_clipboard, sim_clear_data and dispatches arguments', async t => {
  const token = process.pid * 100000 + (Date.now() % 100000) + 77
  const received = []
  const local = await listenControl(token, async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const msg = JSON.parse(raw)
    received.push(msg)
    res.end(JSON.stringify({ result: { ok: true, echoed: msg.name } }))
  })
  t.after(() => { local.close(); local.closeAllConnections() })

  const env = { ...process.env, PORT: String(token), WEB_SIM_SESSION: 'tab-parity' }
  const client = new Client({ name: 'parity-mcp-test', version: '1' })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [resolve('agent/mcp.mjs')], env }))
  t.after(() => client.close())

  const { tools } = await client.listTools()
  const byName = new Map(tools.map(tool => [tool.name, tool]))
  for (const toolName of ['sim_shake', 'sim_biometrics', 'sim_open_url', 'sim_clipboard', 'sim_clear_data']) {
    assert.ok(byName.has(toolName), 'Missing MCP tool ' + toolName)
  }
  assert.equal(byName.get('sim_clear_data').annotations.destructiveHint, true)

  await client.callTool({ name: 'sim_shake', arguments: { session: 'tab-parity' } })
  await client.callTool({ name: 'sim_biometrics', arguments: { session: 'tab-parity', enrolled: true, cancel: true } })
  await client.callTool({ name: 'sim_open_url', arguments: { session: 'tab-parity', url: 'myapp://home' } })
  await client.callTool({ name: 'sim_clipboard', arguments: { session: 'tab-parity', action: 'set', text: 'abc' } })
  await client.callTool({ name: 'sim_clear_data', arguments: { session: 'tab-parity', app: 'demo' } })

  assert.deepEqual(received.map(r => [r.name, r.args]), [
    ['shake', { session: 'tab-parity' }],
    ['biometrics', { session: 'tab-parity', enrolled: true, cancel: true }],
    ['open_url', { session: 'tab-parity', url: 'myapp://home' }],
    ['clipboard', { session: 'tab-parity', action: 'set', text: 'abc' }],
    ['clear_data', { session: 'tab-parity', app: 'demo' }],
  ])
})

test('Network Link Conditioner enforces offline, latency, deterministic lossy drops, bandwidth shaping, and gateway shaping', async t => {
  t.after(() => resetNetworkCondition())

  // Profile presets & normalization
  assert.equal(NETWORK_PROFILES.lte.latencyMs, 50)
  assert.equal(NETWORK_PROFILES['3g'].latencyMs, 150)
  assert.equal(NETWORK_PROFILES.edge.latencyMs, 400)
  assert.equal(NETWORK_PROFILES.lossy.lossRate, 0.25)
  assert.equal(NETWORK_PROFILES.offline.offline, true)
  assert.equal(normalizeNetworkCondition({ online: false }).offline, true)
  assert.equal(normalizeNetworkCondition({ airplane: true }).offline, true)
  assert.equal(normalizeNetworkCondition({ networkProfile: 'offline' }).offline, true)
  assert.equal(normalizeNetworkCondition({ networkProfile: '3g', latencyMs: 320 }).latencyMs, 320)

  let fetchHits = 0
  const okFetcher = async () => {
    fetchHits++
    return new Response(pack({ status: 200, headers: {} }, new Uint8Array([1, 2, 3, 4])))
  }
  const request = createTransport({
    profile: crypto.randomUUID(),
    app: { bundle: 'test.net', revision: 'c'.repeat(64) },
    fetcher: okFetcher,
    WebSocketImpl: class FakeWS { constructor(url) { this.url = url } close() {} },
  })

  // Offline enforcement via online=false, airplane=true, and networkProfile='offline' BEFORE hitting /api/http
  for (const cond of [{ online: false }, { airplane: true }, { networkProfile: 'offline' }]) {
    resetNetworkCondition()
    setNetworkCondition(cond)
    assert.equal(getNetworkCondition().offline, true)
    const reply = await request({ url: 'https://example.invalid/ping' })
    assert.deepEqual(reply, { error: -1009 })
    assert.throws(() => request.webSocket({ url: 'wss://example.invalid/ws' }), err => err.code === -1009)
  }
  assert.equal(fetchHits, 0, 'Offline requests must never hit /api/http')

  // Latency injection + abort during latency
  resetNetworkCondition()
  setNetworkCondition({ networkProfile: 'normal', latencyMs: 45 })
  const t0 = performance.now()
  const delayed = await request({ url: 'https://example.invalid/latency' })
  const elapsed = performance.now() - t0
  assert.equal(delayed.status, 200)
  assert.ok(elapsed >= 35, `Expected >= 35ms latency, got ${elapsed}ms`)

  const ac = new AbortController()
  setNetworkCondition({ latencyMs: 500 })
  const pending = request({ url: 'https://example.invalid/abort', signal: ac.signal })
  setTimeout(() => ac.abort(), 15)
  assert.deepEqual(await pending, { error: -999 })

  // Deterministic lossy profile drops 1 in 4 requests with -1005
  resetNetworkCondition()
  const lossyClient = createTransport({
    profile: crypto.randomUUID(),
    app: { bundle: 'test.lossy', revision: 'd'.repeat(64) },
    fetcher: okFetcher,
    condition: { networkProfile: 'lossy', latencyMs: 1, kbps: 0 },
  })
  const results = []
  for (let i = 0; i < 4; i++) results.push(await lossyClient({ url: 'https://example.invalid/lossy-' + i }))
  assert.deepEqual(results.map(r => r.status ?? r.error), [200, 200, 200, -1005])

  // Bandwidth delay calculation (e.g. 2000 bytes at 400 kbps => 40ms)
  resetNetworkCondition()
  const bigFetcher = async () => new Response(pack({ status: 200, headers: {} }, new Uint8Array(2000)))
  const shapedClient = createTransport({
    profile: crypto.randomUUID(),
    app: { bundle: 'test.bw', revision: 'e'.repeat(64) },
    fetcher: bigFetcher,
    condition: { networkProfile: 'normal', latencyMs: 0, kbps: 400 },
  })
  const bwStart = performance.now()
  const bwReply = await shapedClient({ url: 'https://example.invalid/bw' })
  assert.equal(bwReply.status, 200)
  assert.ok(performance.now() - bwStart >= 30, 'Expected bandwidth delay for 2000 bytes at 400 kbps')

  // Server-side gateway shaping in runtime/http.mjs
  const upstream = createServer((_req, res) => res.end('ok')).listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  t.after(() => { upstream.close(); upstream.closeAllConnections() })
  const apiUrl = 'http://127.0.0.1:' + upstream.address().port

  let gatewayCond = { online: true, networkProfile: 'normal', latencyMs: 0 }
  const gw = createServer()
  gw.listen(0, '127.0.0.1')
  await once(gw, 'listening')
  t.after(() => { gw.close(); gw.closeAllConnections() })
  const origin = 'http://127.0.0.1:' + gw.address().port
  gw.on('request', httpGateway({ port: gw.address().port, allow: apiUrl, condition: () => gatewayCond }))

  const gwRequest = createTransport({
    profile: crypto.randomUUID(),
    app: { bundle: 'test.gw', revision: 'f'.repeat(64) },
    fetcher: (path, init) => fetch(origin + path, {
      ...init,
      headers: { ...init.headers, origin, 'sec-fetch-site': 'same-origin' },
    }),
  })
  gatewayCond = { networkProfile: 'offline' }
  assert.deepEqual(await gwRequest({ url: apiUrl }), { error: -1009 })
  gatewayCond = { networkProfile: 'normal', latencyMs: 35 }
  const gwStart = performance.now()
  const gwOk = await gwRequest({ url: apiUrl })
  assert.equal(gwOk.status, 200)
  assert.ok(performance.now() - gwStart >= 25)
})

test('Services locale, timeZone, hour24, clockMs, lowPower, status bar clock formatting & amber battery', () => {
  const env = makeMockEnv()
  const storage = makeStorage()
  const services = new env.Services(storage)

  // Defaults
  assert.equal(services.state.hardware.networkProfile, 'normal')
  assert.equal(services.state.hardware.locale, 'en-US')
  assert.equal(services.state.hardware.timeZone, 'system')
  assert.equal(services.state.hardware.hour24, null)
  assert.equal(services.state.hardware.clockMs, null)
  assert.equal(services.state.hardware.lowPower, false)

  // Configure & persist across reload
  const frozenMs = Date.UTC(2026, 5, 15, 14, 5, 0) // 2026-06-15 14:05:00 UTC
  services.configure({
    networkProfile: 'offline',
    latencyMs: 300,
    kbps: 512,
    locale: 'ja-JP',
    timeZone: 'Asia/Tokyo',
    hour24: true,
    clockMs: frozenMs,
    lowPower: true,
    appearance: 'system',
  })
  assert.equal(services.describe('demo').online, false)
  assert.equal(services.oil.appearance_mode(), 'system')

  const reloaded = new env.Services(storage)
  assert.equal(reloaded.state.hardware.networkProfile, 'offline')
  assert.equal(reloaded.state.hardware.latencyMs, 300)
  assert.equal(reloaded.state.hardware.kbps, 512)
  assert.equal(reloaded.state.hardware.locale, 'ja-JP')
  assert.equal(reloaded.state.hardware.timeZone, 'Asia/Tokyo')
  assert.equal(reloaded.state.hardware.hour24, true)
  assert.equal(reloaded.state.hardware.clockMs, frozenMs)
  assert.equal(reloaded.state.hardware.lowPower, true)
  assert.equal(reloaded.appearanceMode, 'system')

  // Clock formatting across locales, timezones, 12h/24h, midnight, and frozen clock
  assert.equal(env.simulatedDate({ clockMs: frozenMs }).getTime(), frozenMs)
  assert.equal(env.time(undefined, { clockMs: frozenMs, locale: 'en-US', timeZone: 'UTC', hour24: false }), '2:05')
  assert.equal(env.time(undefined, { clockMs: frozenMs, locale: 'en-US', timeZone: 'UTC', hour24: true }), '14:05')
  assert.equal(env.time(undefined, { clockMs: frozenMs, locale: 'en-GB', timeZone: 'UTC', hour24: null }), '14:05')
  assert.equal(env.time(undefined, { clockMs: frozenMs, locale: 'ja-JP', timeZone: 'Asia/Tokyo', hour24: true }), '23:05')
  assert.equal(env.time(undefined, { clockMs: Date.UTC(2026, 0, 1, 0, 5, 0), locale: 'en-US', timeZone: 'UTC', hour24: true }), '00:05')
  assert.equal(env.time(undefined, { clockMs: frozenMs, locale: 'ar-SA', timeZone: 'UTC', hour24: true }), '١٤:٠٥')

  // Status bar draws amber battery (#f5b800) in Low Power Mode and respects frozen clock
  const device = byId.get('iphone-15')
  const display = metrics(device)
  const canvas = env.makeEl('canvas')
  const paint = new env.Paint(canvas, display)
  env.status(paint, display, true, {
    ...reloaded.state.hardware,
    battery: 65,
    charging: false,
    lowPower: true,
    online: true,
    networkProfile: 'normal',
    locale: 'en-US',
    timeZone: 'UTC',
    hour24: true,
    clockMs: frozenMs,
  }, '#fff', 'app')
  assert.ok(canvas._fillRects.some(r => r.fill === '#f5b800'), 'Expected amber #f5b800 battery fill in lowPower mode')
  assert.ok(canvas._drawnText.some(t => t.text === '14:05'), 'Expected status bar clock to show 14:05')
})

test('a guest biometric prompt stays with its app and answers the running session', () => {
  const env = makeMockEnv()
  const device = byId.get('pixel-9-pro')
  const bank = { id: 'bank', title: 'Bank', engine: 'APK', targets: ['android'] }, notes = { id: 'notes', title: 'Notes', engine: 'APK', targets: ['android'] }
  const events = []
  let app = bank
  const phone = new env.Phone({
    get: () => ({ device, display: metrics(device), apps: [bank, notes], available: [bank, notes], app, tasks: [bank, notes],
      session: { capture: () => null, event: (type, value) => events.push([type, JSON.parse(value)]) } }),
    screen() {}, launch() {}, install() {}, close() {}, preview: () => null, update() {}, receive() {}, importBuild() {},
  }, env.makeEl('div'))
  const pill = phone.biometricPill
  const press = action => pill.root.querySelector(`[data-bio-action="${action}"]`).onclick()
  const answers = () => events.splice(0).filter(([type]) => type === 'biometrics').map(([, v]) => v.cancelled ? 'cancelled' : v.matched ?? v.ok)
  phone.services.setBiometricsEnrolled(true)
  phone.go('app')
  phone.services.onBiometricRequest('bank', { title: 'Pay $4', reason: 'Card 1234', negative: 'Not now' })
  assert.equal(pill.pending, true)
  assert.equal(pill.titleEl.textContent, 'Pay $4')
  assert.equal(pill.subtitleEl.textContent, 'Card 1234')
  phone.go('home')
  assert.equal(pill.root.hidden, true, 'Home hides the sheet')
  assert.deepEqual(answers(), [], 'without answering it')
  app = notes; phone.go('app')
  assert.equal(pill.root.hidden, true, 'another app does not inherit the sheet')
  phone.go('home'); app = bank; phone.go('app')
  assert.equal(pill.pending, true, 'returning to the app shows it again')
  press('match')
  assert.deepEqual(answers(), [true])
  phone.go('home'); phone.go('app')
  assert.equal(pill.pending, false, 'an answered request does not return')

  phone.services.onBiometricRequest('bank', { title: 'Again' })
  press('cancel')
  assert.deepEqual(answers(), ['cancelled'])
  phone.services.onBiometricRequest('bank', { title: 'Withdrawn' })
  phone.services.onBiometricRequest('bank')
  assert.equal(pill.root.hidden, true)
  assert.deepEqual(answers(), [], 'the guest withdrew the request itself')
})

test('Interactive BiometricPill sheet, VolumeHud, SimulatorControls full sidebar, and control.ts bridge work end-to-end', async () => {
  const env = makeMockEnv()
  const root = env.makeEl('div')
  const device = byId.get('iphone-15')
  const app = { id: 'com.example.bank', title: 'Bank', engine: 'IPA' }
  const sessionEvents = []
  const openedUrls = []
  let guestClipboard = 'initial-guest'
  let clearedCount = 0
  let shakeCount = 0

  const session = {
    capture: () => null,
    event: (type, value) => sessionEvents.push({ type, value: JSON.parse(value) }),
    openURL: url => { openedUrls.push(url); return true },
    clipboard: (action, text) => {
      if (action === 'set') { guestClipboard = text ?? ''; return }
      return guestClipboard
    },
    shake: () => { shakeCount++ },
    clearData: () => { clearedCount++ },
  }
  const phone = new env.Phone({
    get: () => ({ device, display: metrics(device), apps: [app], available: [app], app, tasks: [app], session }),
    screen() {}, launch() {}, install() {}, close() {}, preview: () => null, update() {}, receive() {}, importBuild() {},
  }, root)
  phone.go('app')

  // Interactive BiometricPill sheet: prompt -> Match button resolves promise
  const matchPromise = phone.requestBiometrics('Unlock vault')
  assert.equal(phone.biometricPill.pending, true)
  assert.equal(phone.biometricPill.root.hidden, false)
  assert.equal(phone.biometricPill.root.getAttribute('data-state'), 'prompt')
  assert.equal(phone.biometricPill.root.getAttribute('data-interactive'), 'true')
  const matchBtn = phone.biometricPill.root.querySelector('[data-bio-action="match"]')
  const failBtn = phone.biometricPill.root.querySelector('[data-bio-action="fail"]')
  const cancelBtn = phone.biometricPill.root.querySelector('[data-bio-action="cancel"]')
  assert.ok(matchBtn && failBtn && cancelBtn, 'Interactive sheet must render Match, Fail and Cancel buttons')
  matchBtn.onclick()
  const matched = await matchPromise
  assert.equal(matched.ok, true)
  assert.equal(matched.result, 'matched')
  assert.equal(phone.biometricPill.pending, false)

  // Interactive sheet: Cancel button resolves with cancelled: true
  const cancelPromise = phone.requestBiometrics('Confirm transfer')
  phone.biometricPill.root.querySelector('[data-bio-action="cancel"]').onclick()
  const cancelled = await cancelPromise
  assert.equal(cancelled.ok, false)
  assert.equal(cancelled.cancelled, true)
  assert.equal(cancelled.result, 'cancelled')
  assert.equal(phone.biometricPill.root.getAttribute('data-state'), 'cancelled')

  // VolumeHud adjust + mute
  const vhud = new env.VolumeHud(root)
  assert.equal(vhud.root.hidden, true)
  assert.equal(vhud.adjust(10), 80)
  assert.equal(vhud.root.hidden, false)
  assert.equal(vhud.root.getAttribute('data-level'), '80')
  assert.equal(vhud.adjust(-200), 0)
  assert.equal(vhud.showMute(true), true)
  assert.equal(vhud.root.getAttribute('data-muted'), 'true')

  // Complete SimulatorControls sidebar
  const sidebar = env.makeEl('aside')
  const notices = []
  let clipActionLog = []
  let appearancePicked = ''
  const controls = new env.SimulatorControls(sidebar, {
    services: phone.services,
    getDevice: () => device,
    getApp: () => app,
    biometricKind: () => phone.biometricKind(),
    onScreenshot() {},
    onShake() {},
    onToggleKeyboard() {},
    isKeyboardVisible: () => false,
    onBiometrics: m => phone.triggerBiometrics(m),
    onOpenURL: url => { openedUrls.push(url) },
    onClipboard: (action, text) => {
      clipActionLog.push([action, text])
      if (action === 'set') { phone.services.setClipboard(text ?? ''); return }
      return phone.services.clipboardText
    },
    onClearData: () => { clearedCount++ },
    onAppearanceMode: mode => { appearancePicked = mode; phone.services.setAppearanceMode(mode, true) },
    onNotice: msg => notices.push(msg),
  })

  // Network profile, toggles, battery slider, locale/tz/hour24, deep link, clipboard, clear data
  const profileEl = sidebar.querySelector('#sim-network-profile')
  profileEl.value = 'edge'
  profileEl.onchange()
  assert.equal(phone.services.state.hardware.networkProfile, 'edge')

  const lowPowerEl = sidebar.querySelector('#sim-low-power')
  lowPowerEl.checked = true
  lowPowerEl.onchange()
  assert.equal(phone.services.state.hardware.lowPower, true)

  const batteryEl = sidebar.querySelector('#sim-battery')
  batteryEl.value = '42'
  batteryEl.oninput()
  assert.equal(phone.services.state.hardware.battery, 42)
  assert.equal(sidebar.querySelector('#sim-battery-label').textContent, 'Battery · 42%')

  const localeEl = sidebar.querySelector('#sim-locale')
  localeEl.value = 'en-GB'
  localeEl.onchange()
  assert.equal(phone.services.state.hardware.locale, 'en-GB')

  const tzEl = sidebar.querySelector('#sim-timezone')
  tzEl.value = 'Europe/London'
  tzEl.onchange()
  assert.equal(phone.services.state.hardware.timeZone, 'Europe/London')

  const h24El = sidebar.querySelector('#sim-hour24')
  h24El.value = '24'
  h24El.onchange()
  assert.equal(phone.services.state.hardware.hour24, true)
  h24El.value = 'auto'
  h24El.onchange()
  assert.equal(phone.services.state.hardware.hour24, null)

  const appearanceEl = sidebar.querySelector('#sim-appearance')
  appearanceEl.value = 'system'
  appearanceEl.onchange()
  assert.equal(appearancePicked, 'system')
  assert.equal(phone.services.appearanceMode, 'system')

  const urlInput = sidebar.querySelector('#sim-open-url')
  urlInput.value = 'bank://transfer/123'
  sidebar.querySelector('#sim-open-url-go').onclick()
  assert.equal(openedUrls.at(-1), 'bank://transfer/123')

  const clipInput = sidebar.querySelector('#sim-clipboard-text')
  clipInput.value = 'paste-me'
  sidebar.querySelector('#sim-clipboard-set').onclick()
  assert.equal(phone.services.clipboardText, 'paste-me')
  clipInput.value = ''
  sidebar.querySelector('#sim-clipboard-get').onclick()
  assert.equal(clipInput.value, 'paste-me')

  sidebar.querySelector('#sim-clear-data').onclick()
  assert.equal(clearedCount, 1)
  controls.sync()

  // WebSocket control bridge dispatches shake, biometrics cancel/fail, open_url, clipboard, clear_data
  let wsInstance
  const sent = []
  const wsRealm = {
    document: env.doc,
    window: { addEventListener() {} },
    sessionStorage: makeStorage(),
    crypto,
    performance: { now: () => 0 },
    location: { host: '127.0.0.1:4173', hash: '', href: 'http://127.0.0.1:4173/', pathname: '/', search: '' },
    history: { replaceState() {} },
    URLSearchParams,
    setTimeout,
    clearTimeout,
    WebSocket: class {
      static OPEN = 1
      readyState = 1
      constructor() { wsInstance = this }
      send(data) { sent.push(JSON.parse(data)) }
      close() {}
    },
  }
  runInNewContext(bundle, wsRealm)
  wsRealm.sim.control({
    get: () => ({ app: app.id, device, display: metrics(device), state: 'live', runtime: 'ios', angle: 180, session, meter: {}, screen: 'app' }),
    key() {}, select() {}, fold() {}, restart() {}, connected() {},
    phone, gestures: {}, apps: () => [app], install: async () => {},
  })
  const sendCmd = async (id, name, args) => {
    await wsInstance.onmessage({ data: JSON.stringify({ id, name, args }) })
    return sent.find(m => m.id === id)
  }
  const rShake = await sendCmd('c1', 'shake', {})
  assert.equal(rShake.result.ok, true)
  assert.equal(shakeCount, 1)

  const rUrl = await sendCmd('c2', 'open_url', { url: 'bank://deep' })
  assert.equal(rUrl.result.handled, true)
  assert.equal(openedUrls.at(-1), 'bank://deep')

  const rClipSet = await sendCmd('c3', 'clipboard', { action: 'set', text: 'bridge-copy' })
  assert.equal(rClipSet.result.text, 'bridge-copy')
  assert.equal(guestClipboard, 'bridge-copy')
  const rClipGet = await sendCmd('c4', 'clipboard', { action: 'get' })
  assert.equal(rClipGet.result.text, 'bridge-copy')

  const rBioCancel = await sendCmd('c5', 'biometrics', { cancel: true })
  assert.equal(rBioCancel.result.cancelled, true)

  const rClear = await sendCmd('c6', 'clear_data', {})
  assert.equal(rClear.result.ok, true)
  assert.equal(clearedCount, 2)
})

test('Clickable bezel buttons (.power, .volume, .silent, .home-key) and System auto theme work in web/main.ts', async () => {
  const html = readFileSync('public/index.html', 'utf8')
  assert.match(html, /<button[^>]+class="power"[^>]+id="bezel-power"/)
  assert.match(html, /<button[^>]+class="volume"[^>]+id="bezel-volume"/)
  assert.match(html, /<button[^>]+class="silent"[^>]+id="bezel-silent"/)
  assert.match(html, /<button[^>]+class="home-key"[^>]+id="bezel-home"/)

  const nodes = new Map()
  const saved = new Map()
  const keysSent = []
  let prefersDark = false
  let schemeQuery
  const makeEvents = () => {
    const map = new Map()
    return {
      addEventListener(n, fn) { if (!map.has(n)) map.set(n, new Set()); map.get(n).add(fn) },
      removeEventListener(n, fn) { map.get(n)?.delete(fn) },
      emit(n) { for (const fn of map.get(n) || []) fn() },
    }
  }
  const makeEl = tag => {
    const ctx = new Proxy({ createLinearGradient: () => ({ addColorStop() {} }), measureText: t => ({ width: t.length * 6 }) },
      { get: (o, k) => o[k] ?? (() => {}) })
    const classes = new Set(), attrs = new Map()
    return {
      tagName: tag.toUpperCase(), id: '', value: '', checked: false, hidden: false, children: [],
      style: { setProperty(k, v) { this[k] = v }, removeProperty(k) { delete this[k] } }, dataset: {},
      clientWidth: 900, clientHeight: 760, ...makeEvents(),
      classList: { add: n => classes.add(n), remove: n => classes.delete(n), contains: n => classes.has(n), toggle: (n, b) => (b ? classes.add(n) : classes.delete(n)) },
      getContext: () => ctx,
      getBoundingClientRect: () => ({ top: 100, height: 100, left: 0, width: 10 }),
      append(...items) { for (const item of items) { this.children.push(item); if (item?.id) nodes.set(item.id, item) } },
      appendChild(item) { this.append(item); return item },
      replaceChildren(...items) { this.children = items },
      setAttribute(k, v) { attrs.set(k, String(v)); this[k] = String(v); if (k === 'id') nodes.set(String(v), this) },
      getAttribute: k => attrs.get(k) ?? null,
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
  const doc = {
    ...makeEvents(), hidden: false, createElement: makeEl, createElementNS: (_, tag) => makeEl(tag),
    getElementById: id => nodes.get(id), querySelectorAll: () => [], querySelector: () => makeEl('div'),
    documentElement: makeEl('html'), body: makeEl('body'),
  }
  const win = { ...makeEvents(), setTimeout: () => 1 }
  const loc = new URL('http://isolated.invalid/?app=demo')
  const realm = {
    URL, URLSearchParams, document: doc, window: win, location: loc,
    Image: class { complete = true; naturalWidth = 96 },
    XMLSerializer: class { serializeToString() { return '<svg/>' } },
    Path2D: class {}, crypto, performance: { now: () => 0 },
    history: { replaceState(_s, _t, u) { loc.href = u } },
    matchMedia: q => {
      if (q.includes('prefers-color-scheme')) {
        schemeQuery = { get matches() { return prefersDark }, onchange: null }
        return schemeQuery
      }
      return { matches: false, onchange: null }
    },
    ResizeObserver: class { observe() {} },
    sessionStorage: { getItem: k => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) },
    AbortController, queueMicrotask, clearTimeout, setTimeout: () => 1,
    requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
    WebSocket: class { static OPEN = 1; readyState = 1; send() {}; close() {} },
    fetch: async () => ({ ok: true, json: async () => ({ builds: [{ id: 'demo', title: 'Demo', engine: 'Unity', version: '1' }] }) }),
    mount(launch) {
      queueMicrotask(launch.ready)
      return {
        framebuffer: () => ({ width: launch.display.px, height: launch.display.py }),
        capture: () => null, dispose() {}, sound() {}, resize() {},
        key(code, up) { if (!up) keysSent.push(code) },
        event() {},
      }
    },
  }
  runInNewContext(mainBundle, realm)
  await new Promise(r => setImmediate(r))

  // Volume bezel click: top half -> VolumeUp, bottom half -> VolumeDown
  const volHud = nodes.get('ios-volume-hud')
  assert.ok(volHud, 'Expected #ios-volume-hud mounted')
  nodes.get('bezel-volume').onclick({ clientY: 110 })
  assert.equal(volHud.getAttribute('data-level'), '80')
  nodes.get('bezel-volume').onclick({ clientY: 185 })
  assert.equal(volHud.getAttribute('data-level'), '70')

  // Silent switch toggles mute HUD + quiet state
  nodes.get('bezel-silent').onclick()
  assert.equal(volHud.getAttribute('data-muted'), 'true')

  // Power locks, then unlocks; Home navigates home
  nodes.get('bezel-power').onclick()
  nodes.get('bezel-home').onclick()

  // Appearance toolbar cycles light -> dark -> system and responds to prefers-color-scheme changes
  const appearanceBtn = nodes.get('appearance')
  assert.equal(doc.documentElement.dataset.theme, 'light')
  appearanceBtn.click()
  assert.equal(doc.documentElement.dataset.theme, 'dark')
  appearanceBtn.click()
  assert.equal(doc.documentElement.dataset.appearanceMode, 'system')
  assert.equal(doc.documentElement.dataset.theme, 'light')
  prefersDark = true
  schemeQuery.onchange()
  assert.equal(doc.documentElement.dataset.theme, 'dark')

  win.emit('pagehide')
})

test('docs/transport.md accurately documents WebSocket support and Network Link Conditioner profiles', () => {
  const doc = readFileSync(new URL('../docs/transport.md', import.meta.url), 'utf8')
  assert.doesNotMatch(doc, /provides no arbitrary sockets or WebSockets/i)
  assert.match(doc, /WebSocket/i)
  assert.match(doc, /Network Link Conditioner/)
  for (const profile of ['normal', 'lte', '3g', 'edge', 'lossy', 'offline']) {
    assert.ok(doc.includes('`' + profile + '`'), 'Missing profile in docs/transport.md: ' + profile)
  }
})
