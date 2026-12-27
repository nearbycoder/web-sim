import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { runInNewContext } from 'node:vm'
import { build, buildSync } from 'esbuild'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { listenControl } from '../runtime/control.mjs'
import { pack } from '../runtime/http-protocol.mjs'
import { byId, deviceRules, metrics } from '../runtime/devices.mjs'
import {
  cliArguments,
  cliConfig,
  cliHelp,
  cliInvocation,
  commands,
  parseCommand,
} from '../agent/protocol.mjs'
import {
  NETWORK_LOG_LIMIT,
  clearNetworkLog,
  createTransport,
  getNetworkLog,
  recordNetworkEntry,
  resetNetworkCondition,
  sanitizeNetworkEntry,
  setNetworkCondition,
  subscribeNetworkLog,
} from '../web/transport.mjs'

const simBundle = buildSync({
  stdin: {
    contents: `
      export { Services, MOTION_PRESETS, NETWORK_LOG_LIMIT } from './web/services'
      export { Phone, SimulatorControls } from './web/system'
      export { Gestures, mirrorPoint, pinchPoints, computePinchSequence } from './web/gestures'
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
  const winListeners = new Map()
  const makeEl = tag => {
    const attrs = new Map()
    const classes = new Set()
    const listeners = new Map()
    const styleProps = new Map()
    const style = new Proxy({}, {
      get: (o, k) => {
        if (k === 'setProperty') return (n, v) => { styleProps.set(n, String(v)); o[n] = String(v) }
        if (k === 'removeProperty') return n => { styleProps.delete(n); delete o[n] }
        return o[k] ?? ''
      },
      set: (o, k, v) => { o[k] = String(v); return true },
    })
    const ctx = new Proxy({
      fillStyle: '',
      strokeStyle: '',
      measureText: t => ({ width: String(t).length * 7 }),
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
      style,
      dataset: {},
      children: [],
      _captured: new Set(),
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
      removeAttribute(name) { attrs.delete(name) },
      setPointerCapture(id) { this._captured.add(id) },
      hasPointerCapture(id) { return this._captured.has(id) },
      releasePointerCapture(id) { this._captured.delete(id) },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 393, height: 852 }),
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
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set())
      winListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn) },
    emit(type, evt) { for (const fn of winListeners.get(type) || []) fn(evt) },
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
  runInNewContext(simBundle, ctx)
  return { ...ctx.sim, makeEl, doc, win, timers, sessionStorage }
}

test('pinch, motion, and logs protocol parsing, CLI formatting, and MCP tool registration', async t => {
  // 1. Protocol schemas & validation
  for (const name of ['pinch', 'motion', 'logs']) {
    assert.ok(Object.hasOwn(commands, name), 'Missing command ' + name)
  }

  // pinch parsing & defaults
  assert.deepEqual(parseCommand('pinch', { scale: 2.0 }), {
    scale: 2,
    units: 'px',
    duration: 320,
  })
  assert.deepEqual(parseCommand('pinch', {
    scale: 0.5, cx: 0.5, cy: 0.4, units: 'normalized', duration: 240, rotation: -30,
  }), {
    scale: 0.5, cx: 0.5, cy: 0.4, units: 'normalized', duration: 240, rotation: -30,
  })
  assert.throws(() => parseCommand('pinch', { scale: 2, cx: 100 }), /both cx and cy/)
  assert.throws(() => parseCommand('pinch', { scale: 0.01 }))
  assert.throws(() => parseCommand('pinch', { scale: 20 }))

  // motion parsing & validation
  assert.deepEqual(parseCommand('motion', { preset: 'flat' }), { preset: 'flat' })
  assert.deepEqual(parseCommand('motion', {
    preset: 'landscape-left', ax: -0.98, ay: 0.02, az: 0.1, gx: 0.1, gy: -0.2, gz: 0.3, roll: -90, pitch: 5, yaw: 180,
  }), {
    preset: 'landscape-left', ax: -0.98, ay: 0.02, az: 0.1, gx: 0.1, gy: -0.2, gz: 0.3, roll: -90, pitch: 5, yaw: 180,
  })
  assert.throws(() => parseCommand('motion', { preset: 'upside-down-invalid' }))
  assert.throws(() => parseCommand('motion', { ax: 99 }))

  // logs parsing & defaults
  assert.deepEqual(parseCommand('logs', {}), { kind: 'all', limit: 50, after: 0 })
  assert.deepEqual(parseCommand('logs', { kind: 'network', limit: 25, after: 4 }), { kind: 'network', limit: 25, after: 4 })
  assert.deepEqual(parseCommand('logs', { kind: 'events', limit: 10 }), { kind: 'events', limit: 10, after: 0 })
  assert.throws(() => parseCommand('logs', { kind: 'invalid' }))
  assert.throws(() => parseCommand('logs', { limit: 500 }))

  // 2. CLI config, invocation, argument parsing, and help output
  const { flags, options } = cliConfig()
  for (const flag of ['scale', 'cx', 'cy', 'rotation', 'preset', 'ax', 'ay', 'az', 'gx', 'gy', 'gz', 'roll', 'pitch', 'yaw', 'kind']) {
    assert.ok(Object.hasOwn(options, flag), 'Missing CLI option --' + flag)
  }
  assert.equal(cliInvocation('pinch', false, 3), 'command')
  assert.equal(cliInvocation('pinch', false, 4), 'unexpected')
  assert.equal(cliInvocation('motion', false, 1), 'command')
  assert.equal(cliInvocation('motion', false, 2), 'unexpected')
  assert.equal(cliInvocation('logs', false, 1), 'command')
  assert.equal(cliInvocation('logs', false, 2), 'unexpected')

  assert.deepEqual(
    cliArguments('pinch', ['2.0', '180', '320'], { rotation: '45', duration: '400' }, flags, 'tab-w2'),
    { scale: 2, cx: 180, cy: 320, rotation: 45, duration: 400, session: 'tab-w2' },
  )
  assert.deepEqual(
    cliArguments('motion', ['face-down'], { ax: '0', az: '1', roll: '180' }, flags, 'tab-w2'),
    { preset: 'face-down', ax: 0, az: 1, roll: 180, session: 'tab-w2' },
  )
  assert.deepEqual(
    cliArguments('logs', ['network'], { limit: '15' }, flags, 'tab-w2'),
    { kind: 'network', limit: 15, session: 'tab-w2' },
  )
  assert.match(cliHelp('pinch'), /pinch scale cx cy/)
  assert.match(cliHelp('motion'), /motion preset/)
  assert.match(cliHelp('logs'), /logs kind/)

  // 3. Live CLI + MCP registration and dispatch
  const token = process.pid * 100000 + (Date.now() % 100000) + 193
  const received = []
  const local = await listenControl(token, async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const msg = JSON.parse(raw)
    received.push(msg)
    res.end(JSON.stringify({ result: { ok: true, echoed: msg.name } }))
  })
  t.after(() => { local.close(); local.closeAllConnections() })

  const env = { ...process.env, PORT: String(token), WEB_SIM_SESSION: 'tab-w2' }
  const cli = async (...args) => {
    const { stdout } = await promisify(execFile)(process.execPath, [resolve('agent/cli.mjs'), ...args, '--json'], { env })
    return JSON.parse(stdout.trim())
  }
  await cli('pinch', '1.8', '--cx', '200', '--cy', '300', '--rotation', '15')
  await cli('motion', '--preset', 'landscape-right')
  await cli('logs', '--kind', 'network', '--limit', '20')
  assert.deepEqual(received.splice(0), [
    { name: 'pinch', args: { session: 'tab-w2', scale: 1.8, cx: 200, cy: 300, units: 'px', duration: 320, rotation: 15 } },
    { name: 'motion', args: { session: 'tab-w2', preset: 'landscape-right' } },
    { name: 'logs', args: { session: 'tab-w2', kind: 'network', limit: 20, after: 0 } },
  ])

  const client = new Client({ name: 'wave2-mcp-test', version: '1' })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [resolve('agent/mcp.mjs')], env }))
  t.after(() => client.close())
  const { tools } = await client.listTools()
  const byName = new Map(tools.map(tool => [tool.name, tool]))
  assert.ok(byName.has('sim_pinch'), 'Missing MCP tool sim_pinch')
  assert.ok(byName.has('sim_motion'), 'Missing MCP tool sim_motion')
  assert.ok(byName.has('sim_logs'), 'Missing MCP tool sim_logs')
  assert.equal(byName.get('sim_logs').annotations.readOnlyHint, true)
  assert.equal(byName.get('sim_pinch').annotations.readOnlyHint, false)
  assert.equal(byName.get('sim_motion').annotations.readOnlyHint, false)

  await client.callTool({ name: 'sim_pinch', arguments: { session: 'tab-w2', scale: 0.5, rotation: 90 } })
  await client.callTool({ name: 'sim_motion', arguments: { session: 'tab-w2', preset: 'flat', yaw: 45 } })
  await client.callTool({ name: 'sim_logs', arguments: { session: 'tab-w2', kind: 'all', limit: 10 } })
  assert.deepEqual(received.map(r => [r.name, r.args]), [
    ['pinch', { session: 'tab-w2', scale: 0.5, units: 'px', duration: 320, rotation: 90 }],
    ['motion', { session: 'tab-w2', preset: 'flat', yaw: 45 }],
    ['logs', { session: 'tab-w2', kind: 'all', limit: 10, after: 0 }],
  ])
})

test('web/transport.mjs network log ring buffer (max 200) and strict redaction of auth, cookies, query and bodies', async t => {
  t.after(() => {
    resetNetworkCondition()
    clearNetworkLog()
  })
  clearNetworkLog()
  assert.equal(NETWORK_LOG_LIMIT, 200)

  // Direct sanitization strips credentials, query strings, fragments, headers, cookies, and bodies
  const sanitized = sanitizeNetworkEntry({
    method: 'post',
    url: 'https://alice:topsecret@api.example.com/v2/orders?api_key=leak123&token=xyz#secret-frag',
    status: 201,
    ms: 42.6,
    bytes: 512,
    profile: 'lte',
    headers: { Authorization: 'Bearer super-secret', Cookie: 'sid=private-cookie' },
    cookies: ['sid=private-cookie'],
    body: '{"password":"hunter2"}',
  })
  assert.deepEqual(Object.keys(sanitized).sort(), ['bytes', 'error', 'id', 'method', 'ms', 'ok', 'origin', 'path', 'profile', 'status', 'ts'])
  assert.equal(sanitized.method, 'POST')
  assert.equal(sanitized.origin, 'https://api.example.com')
  assert.equal(sanitized.path, '/v2/orders')
  assert.equal(sanitized.status, 201)
  assert.equal(sanitized.ok, true)
  assert.equal(sanitized.ms, 43)
  assert.equal(sanitized.bytes, 512)
  assert.equal(sanitized.profile, 'lte')
  assert.equal(sanitized.error, null)
  const serialized = JSON.stringify(sanitized)
  for (const secret of ['alice', 'topsecret', 'api_key', 'leak123', 'secret-frag', 'Bearer', 'super-secret', 'private-cookie', 'hunter2']) {
    assert.ok(!serialized.includes(secret), 'Telemetry leaked sensitive string: ' + secret)
  }

  // Live createTransport records sanitized telemetry + notifies subscribers + handles offline errors
  const seen = []
  const unsub = subscribeNetworkLog(entry => seen.push(entry))
  t.after(unsub)

  const secretRespBody = new TextEncoder().encode('{"secretToken":"never-log-me"}')
  const fetcher = async () => new Response(pack({
    status: 200,
    headers: { 'content-type': 'application/json', 'x-secret': 'nope' },
    cookies: ['session=do-not-log; Path=/; HttpOnly'],
  }, secretRespBody))

  const req = createTransport({
    profile: crypto.randomUUID(),
    app: { bundle: 'test.netlog', revision: 'a'.repeat(64) },
    fetcher,
  })
  const okReply = await req({
    url: 'https://api.example.org/v1/account?access_token=tok_live_999',
    method: 'POST',
    headers: { Authorization: 'Bearer tok_header_888', Cookie: 'raw_cookie=777' },
    body: '{"pin":"4321"}',
  })
  assert.equal(okReply.status, 200)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].method, 'POST')
  assert.equal(seen[0].origin, 'https://api.example.org')
  assert.equal(seen[0].path, '/v1/account')
  assert.equal(seen[0].status, 200)
  assert.equal(seen[0].ok, true)
  assert.equal(seen[0].bytes, secretRespBody.byteLength)
  const liveDump = JSON.stringify(seen[0])
  for (const secret of ['tok_live_999', 'tok_header_888', 'raw_cookie', 'do-not-log', 'never-log-me', '4321']) {
    assert.ok(!liveDump.includes(secret), 'Live transport log leaked: ' + secret)
  }

  // Offline error is also logged with status: null, ok: false, error: -1009, profile: 'offline'
  setNetworkCondition({ networkProfile: 'offline' })
  const offReply = await req({ url: 'https://api.example.org/v1/sync?secret=1' })
  assert.deepEqual(offReply, { error: -1009 })
  assert.equal(seen.length, 2)
  assert.equal(seen[1].status, null)
  assert.equal(seen[1].ok, false)
  assert.equal(seen[1].error, -1009)
  assert.equal(seen[1].profile, 'offline')
  assert.equal(seen[1].path, '/v1/sync')

  // Bounded ring buffer enforces max 200 entries with FIFO eviction
  clearNetworkLog()
  for (let i = 1; i <= 235; i++) {
    recordNetworkEntry({ method: 'GET', url: `https://ring.example/item/${i}`, status: 200, ms: i, bytes: i * 10 })
  }
  const all = getNetworkLog()
  assert.equal(all.length, 200)
  assert.equal(all[0].path, '/item/36')
  assert.equal(all.at(-1).path, '/item/235')
  assert.equal(getNetworkLog(5).length, 5)
  assert.equal(getNetworkLog(5)[0].path, '/item/231')
})

test('web/services.ts motion presets, custom vectors, event emission, network ring buffer, and getLogs', () => {
  const env = makeMockEnv()
  const storage = makeStorage()
  const services = new env.Services(storage)

  // Default motion state is portrait
  assert.deepEqual(services.motion, env.MOTION_PRESETS.portrait)

  const emitted = []
  const unsub = services.on('motion', m => emitted.push(m))
  const onMotionCalls = []
  services.onMotion = m => onMotionCalls.push(m)

  // Every named preset sets expected gravity vector & attitude and emits 'motion'
  for (const preset of ['flat', 'portrait', 'landscape-left', 'landscape-right', 'face-down']) {
    const next = services.setMotion(preset)
    assert.equal(next.preset, preset)
    assert.deepEqual(next, env.MOTION_PRESETS[preset])
    assert.equal(services.oil.motion_preset_name(services.oil.motion_preset()), preset)
  }
  assert.equal(emitted.length, 5)
  assert.equal(onMotionCalls.length, 5)
  assert.equal(emitted[0].preset, 'flat')
  assert.equal(emitted[0].az, -1)
  assert.equal(emitted[2].preset, 'landscape-left')
  assert.equal(emitted[2].ax, -1)
  assert.equal(emitted[2].roll, -90)
  assert.equal(emitted[4].preset, 'face-down')
  assert.equal(emitted[4].az, 1)
  assert.equal(emitted[4].roll, 180)

  // Custom sensor values clamp safely and switch preset to 'custom'
  const custom = services.setMotion({ ax: 0.25, ay: -0.75, az: -0.5, gx: 1.5, roll: 22.5, pitch: 45, yaw: 999 })
  assert.equal(custom.preset, 'custom')
  assert.equal(custom.ax, 0.25)
  assert.equal(custom.yaw, 360)
  assert.equal(emitted.at(-1).preset, 'custom')

  unsub()
  services.setMotion('flat')
  assert.equal(emitted.length, 6, 'Unsubscribed listener should not fire again')

  // Persists across Services reload
  const reloaded = new env.Services(storage)
  assert.equal(reloaded.motion.preset, 'flat')
  assert.equal(reloaded.motion.az, -1)

  // Network log ring buffer + getLogs('all'|'events'|'network', limit, after)
  const netSeen = []
  services.on('network', e => netSeen.push(e))
  for (let i = 1; i <= 210; i++) {
    services.recordNetwork({
      id: 1, // duplicate external id must still get monotonic internal id
      method: 'GET',
      origin: 'https://user:pass@api.test?drop=1',
      path: `/r/${i}?token=secret`,
      status: i % 10 === 0 ? 500 : 200,
      ms: 12,
      bytes: 64,
      profile: '3g',
    })
  }
  assert.equal(services.networkLogs.length, 200)
  assert.equal(services.networkLogs[0].path, '/r/11')
  assert.equal(services.networkLogs[0].origin, 'https://api.test')
  assert.equal(services.networkLogs.at(-1).id, 210)
  assert.equal(netSeen.length, 210)

  const netOnly = services.getLogs('network', 5, 207)
  assert.equal(netOnly.events, undefined)
  assert.deepEqual(Array.from(netOnly.network, e => e.id), [208, 209, 210])

  const evOnly = services.getLogs('events', 3, 0)
  assert.equal(evOnly.network, undefined)
  assert.equal(evOnly.events.length, 3)

  const allLogs = services.getLogs('all', 4, 0)
  assert.equal(allLogs.events.length, 4)
  assert.equal(allLogs.network.length, 4)
})

test('web/gestures.ts two-finger symmetric math, Alt+drag pinch/rotate, Alt+Shift+drag pan, and pinch() dispatch', async () => {
  const env = makeMockEnv()
  const device = byId.get('iphone-15')
  const display = metrics(device) // 393x852 logical, 1179x2556 px

  // Oil mirror_axis and JS mirrorPoint symmetry + clamping
  assert.equal(deviceRules.mirror_axis(300000, 500000, 1000000), 700000)
  assert.equal(deviceRules.mirror_axis(950000, 500000, 1000000), 50000)
  assert.equal(deviceRules.mirror_axis(1200000, 500000, 1000000), 0)
  const center = { x: display.px / 2, y: display.py / 2 }
  const mirrored = env.mirrorPoint({ x: center.x + 120, y: center.y - 80 }, center, display)
  assert.ok(Math.abs(mirrored.x - (center.x - 120)) < 0.01)
  assert.ok(Math.abs(mirrored.y - (center.y + 80)) < 0.01)

  // computePinchSequence zoom-in (2.0), zoom-out (0.5), and rotation (90 deg)
  const zoomIn = env.computePinchSequence({ scale: 2.0, center, display, steps: 8, rotationDeg: 90 })
  assert.equal(zoomIn.length, 9)
  assert.equal(zoomIn[0].scale, 1)
  assert.equal(zoomIn.at(-1).scale, 2)
  assert.ok(Math.abs(zoomIn.at(-1).rotation - Math.PI / 2) < 1e-6)
  const d0 = Math.hypot(zoomIn[0].p1.x - zoomIn[0].p2.x, zoomIn[0].p1.y - zoomIn[0].p2.y)
  const d1 = Math.hypot(zoomIn.at(-1).p1.x - zoomIn.at(-1).p2.x, zoomIn.at(-1).p1.y - zoomIn.at(-1).p2.y)
  assert.ok(d1 > d0 * 1.9, `Zoom-in finger distance should roughly double (${d0} -> ${d1})`)
  // Symmetric around center at every step
  for (const step of zoomIn) {
    assert.ok(Math.abs((step.p1.x + step.p2.x) / 2 - center.x) < 1)
    assert.ok(Math.abs((step.p1.y + step.p2.y) / 2 - center.y) < 1)
  }

  const zoomOut = env.computePinchSequence({ scale: 0.5, center, display, steps: 6 })
  const od0 = Math.hypot(zoomOut[0].p1.x - zoomOut[0].p2.x, zoomOut[0].p1.y - zoomOut[0].p2.y)
  const od1 = Math.hypot(zoomOut.at(-1).p1.x - zoomOut.at(-1).p2.x, zoomOut.at(-1).p1.y - zoomOut.at(-1).p2.y)
  assert.ok(od1 < od0 * 0.55, `Zoom-out finger distance should roughly halve (${od0} -> ${od1})`)

  // Mount Gestures on mock screen with pointer + pinch + scroll sessions
  const root = env.makeEl('div')
  const surface = env.makeEl('div')
  surface.id = 'surface'
  root.append(surface)
  const logged = []
  const pointerCalls = []
  const pinchCalls = []
  const scrollCalls = []
  let activeSession = {
    touch() {},
    pointer(action, point, finger) { pointerCalls.push({ action, point, finger }) },
  }
  const gestures = new env.Gestures({
    get: () => ({ device, display, session: activeSession, app: true, active: false, reduce: false }),
    go() {}, cycle() {}, back() {}, input() {},
    log: (name, value) => logged.push({ name, value }),
  }, root)
  const pad = root.querySelector('#touch-plane')
  const finger1 = root.querySelector('#finger')

  // Alt+hover previews dual translucent reticle dots
  pad.onpointermove({ pointerId: 1, clientX: 250, clientY: 300, altKey: true, shiftKey: false, pointerType: 'mouse', buttons: 0, timeStamp: 10 })
  const finger2 = root.querySelector('#finger-2')
  assert.ok(finger1.classList.contains('visible'))
  assert.ok(finger1.classList.contains('alt-reticle'))
  assert.ok(finger2 && finger2.classList.contains('visible') && finger2.classList.contains('alt-reticle'))

  // Alt+drag symmetric pinch/rotate -> pointer(finger=1 & finger=2)
  pad.onpointerdown({ pointerId: 7, clientX: 250, clientY: 300, altKey: true, shiftKey: false, button: 0, preventDefault() {} })
  assert.ok(finger1.classList.contains('pressed'))
  assert.ok(finger2.classList.contains('pressed'))
  pad.onpointermove({ pointerId: 7, clientX: 300, clientY: 240, altKey: true, shiftKey: false })
  // Alt+Shift+drag two-finger pan translates both fingers together
  const beforePan = pointerCalls.slice(-2)
  pad.onpointermove({ pointerId: 7, clientX: 320, clientY: 260, altKey: true, shiftKey: true })
  const afterPan = pointerCalls.slice(-2)
  assert.ok(afterPan[0].point.x > beforePan[0].point.x && afterPan[1].point.x > beforePan[1].point.x, 'Alt+Shift+drag must pan both fingers in the same direction')
  pad.onpointerup({ pointerId: 7, clientX: 320, clientY: 260, altKey: true, shiftKey: true, button: 0 })
  assert.ok(!finger1.classList.contains('visible'))
  assert.equal(pointerCalls[0].action, 'down')
  assert.equal(pointerCalls[1].finger, 2)
  assert.equal(pointerCalls.at(-1).action, 'up')
  assert.equal(logged.at(-1).name, 'pinch')

  // Programmatic gestures.pinch() with session.pinch()
  activeSession = { touch() {}, pinch(evt) { pinchCalls.push(evt) } }
  const resPinch = await gestures.pinch({ scale: 2.0, center, duration: 0, rotation: 30 })
  assert.equal(resPinch.mode, 'pinch')
  assert.equal(resPinch.scale, 2)
  assert.equal(pinchCalls[0].phase, 'start')
  assert.equal(pinchCalls.at(-1).phase, 'end')
  assert.equal(pinchCalls.at(-1).scale, 2)

  // Programmatic gestures.pinch() fallback to scroll + event('pinch')
  const customEvents = []
  activeSession = {
    touch() {},
    scroll(dy, dx, at) { scrollCalls.push({ dy, dx, at }) },
    event(type, value) { customEvents.push({ type, value: JSON.parse(value) }) },
  }
  const resScroll = await gestures.pinch({ scale: 0.5, duration: 0 })
  assert.equal(resScroll.mode, 'scroll')
  assert.ok(scrollCalls.length > 0 && scrollCalls.every(c => c.dy > 0), 'Zoom-out fallback should send positive deltaY scroll events')
  assert.equal(customEvents[0].type, 'pinch')
  assert.equal(customEvents.at(-1).value.phase, 'end')
})

test('SimulatorControls Motion & Tilt selector and control.ts pinch/motion/logs bridge', async () => {
  const env = makeMockEnv()
  const root = env.makeEl('div')
  const device = byId.get('iphone-15')
  const display = metrics(device)
  const app = { id: 'com.example.maps', title: 'Maps', engine: 'IPA' }
  const sessionEvents = []
  const pinchHistory = []
  const session = {
    capture: () => null,
    touch() {},
    pinch: evt => pinchHistory.push(evt),
    event: (type, value) => sessionEvents.push({ type, value: JSON.parse(value) }),
  }
  const phone = new env.Phone({
    get: () => ({ device, display, apps: [app], available: [app], app, tasks: [app], session }),
    screen() {}, launch() {}, install() {}, close() {}, preview: () => null, update() {}, receive() {}, importBuild() {},
  }, root)
  phone.go('app')

  // SimulatorControls Motion & Tilt dropdown
  const sidebar = env.makeEl('aside')
  const notices = []
  const controls = new env.SimulatorControls(sidebar, {
    services: phone.services,
    getDevice: () => device,
    getApp: () => app,
    biometricKind: () => phone.biometricKind(),
    onScreenshot() {}, onShake() {}, onToggleKeyboard() {}, isKeyboardVisible: () => false,
    onBiometrics: m => phone.triggerBiometrics(m),
    onNotice: msg => notices.push(msg),
  })
  const motionSelect = sidebar.querySelector('#sim-motion-preset')
  const motionStatus = sidebar.querySelector('#sim-motion-status')
  assert.ok(motionSelect && motionStatus, 'Expected Motion & Tilt preset selector in SimulatorControls')
  assert.equal(motionSelect.value, 'portrait')

  motionSelect.value = 'landscape-left'
  motionSelect.onchange()
  assert.equal(phone.services.motion.preset, 'landscape-left')
  assert.equal(phone.services.motion.roll, -90)
  assert.match(motionStatus.textContent, /landscape-left/)
  assert.match(notices.at(-1), /Motion set to landscape-left/)
  controls.sync()

  // control.ts bridge for pinch, motion, logs
  const gestureRoot = env.makeEl('div')
  const surface = env.makeEl('div'); surface.id = 'surface'; gestureRoot.append(surface)
  const gestures = new env.Gestures({
    get: () => ({ device, display, session, app: true, active: false, reduce: false }),
    go() {}, cycle() {}, back() {}, input() {},
    log: (name, value) => phone.services.log(app.id, name, value),
  }, gestureRoot)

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
  runInNewContext(simBundle, wsRealm)
  wsRealm.sim.control({
    get: () => ({ app: app.id, device, display, state: 'live', runtime: 'ios', angle: 180, session, meter: {}, screen: 'app' }),
    key() {}, select() {}, fold() {}, restart() {}, connected() {},
    phone, gestures, apps: () => [app], install: async () => {},
  })
  const sendCmd = async (id, name, args) => {
    await wsInstance.onmessage({ data: JSON.stringify({ id, name, args }) })
    return sent.find(m => m.id === id)
  }

  // pinch via control bridge with normalized center
  const rPinch = await sendCmd('w1', 'pinch', { scale: 2.0, cx: 0.5, cy: 0.25, units: 'normalized', duration: 0, rotation: 45 })
  assert.equal(rPinch.result.ok, true)
  assert.equal(rPinch.result.scale, 2)
  assert.equal(rPinch.result.rotation, 45)
  assert.equal(rPinch.result.center.x, Math.round(display.px * 0.5))
  assert.equal(rPinch.result.center.y, Math.round(display.py * 0.25))
  assert.ok(pinchHistory.length >= 2)

  // motion via control bridge
  const rMotion = await sendCmd('w2', 'motion', { preset: 'face-down' })
  assert.equal(rMotion.result.ok, true)
  assert.equal(rMotion.result.motion.preset, 'face-down')
  assert.equal(sessionEvents.at(-1).type, 'motion')
  assert.equal(sessionEvents.at(-1).value.az, 1)

  // logs via control bridge
  phone.services.recordNetwork({ method: 'GET', origin: 'https://maps.test', path: '/tiles/1', status: 200, ms: 18, bytes: 2048, profile: 'lte' })
  const rLogs = await sendCmd('w3', 'logs', { kind: 'all', limit: 20, after: 0 })
  assert.equal(rLogs.result.ok, true)
  assert.ok(rLogs.result.events.length >= 2)
  assert.equal(rLogs.result.network.length, 1)
  assert.equal(rLogs.result.network[0].path, '/tiles/1')
})

test('Developer Inspector Drawer, Ctrl+Shift+I shortcut, Layout Bounds Overlay, and alt-reticle CSS in web/main.ts', async () => {
  const html = readFileSync('public/index.html', 'utf8')
  const css = readFileSync('web/style.css', 'utf8')

  // Verify required HTML & CSS hooks exist
  assert.match(html, /id="dev-inspector-toggle"/)
  assert.match(html, /id="dev-inspector"/)
  assert.match(html, /id="layout-bounds-overlay"/)
  assert.match(css, /\.alt-reticle:before/)
  assert.match(css, /\.layout-bounds-overlay/)
  assert.match(css, /#dev-inspector/)

  const nodes = new Map()
  const saved = new Map()
  let copiedText = ''
  const motionEvents = []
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
      tagName: tag.toUpperCase(), id: '', value: '', checked: false, hidden: false, children: [],
      style, dataset: {}, clientWidth: 900, clientHeight: 760, ...makeEvents(),
      classList: { add: n => classes.add(n), remove: n => classes.delete(n), contains: n => classes.has(n), toggle: (n, b) => (b ? classes.add(n) : classes.delete(n)) },
      getContext: () => ctx,
      getBoundingClientRect() {
        if (this.id === 'stage') return { left: 100, top: 64, width: 800, height: 700 }
        if (this.id === 'screen') return { left: 260, top: 100, width: 393, height: 852 }
        return { left: 0, top: 0, width: 100, height: 40 }
      },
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
  const doc = {
    ...makeEvents(), hidden: false, createElement: makeEl, createElementNS: (_, tag) => makeEl(tag),
    getElementById: id => nodes.get(id), querySelectorAll: () => [], querySelector: () => makeEl('div'),
    documentElement: makeEl('html'), body: makeEl('body'),
  }
  const win = { ...makeEvents(), setTimeout: () => 1, setInterval: () => 1, clearInterval() {} }
  const loc = new URL('http://isolated.invalid/?app=demo')
  let wsSocket
  const wsReplies = []
  const realm = {
    URL, URLSearchParams, document: doc, window: win, location: loc,
    navigator: { clipboard: { writeText: async text => { copiedText = text } } },
    Image: class { complete = true; naturalWidth = 96 },
    XMLSerializer: class { serializeToString() { return '<svg/>' } },
    Path2D: class {}, crypto, performance: { now: () => 0 },
    history: { replaceState(_s, _t, u) { loc.href = u } },
    matchMedia: () => ({ matches: false, onchange: null }),
    ResizeObserver: class { observe() {} },
    sessionStorage: { getItem: k => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) },
    AbortController, queueMicrotask, clearTimeout, setTimeout: () => 1, setInterval: () => 1, clearInterval() {},
    requestAnimationFrame: fn => { fn(0); return 1 }, cancelAnimationFrame: () => {},
    WebSocket: class {
      static OPEN = 1
      readyState = 1
      constructor() { wsSocket = this }
      send(txt) { wsReplies.push(JSON.parse(txt)) }
      close() {}
    },
    fetch: async () => ({ ok: true, json: async () => ({ builds: [{ id: 'demo', title: 'Demo', engine: 'IPA', version: '1' }] }) }),
    mount(launch) {
      queueMicrotask(launch.ready)
      return {
        framebuffer: () => ({ width: launch.display.px, height: launch.display.py }),
        capture: () => null, dispose() {}, sound() {}, resize() {}, key() {}, touch() {},
        event(type, value) { if (type === 'motion') motionEvents.push(JSON.parse(value)) },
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

  const inspector = nodes.get('dev-inspector')
  const toggleBtn = nodes.get('dev-inspector-toggle')
  assert.equal(inspector.hidden, true)

  // Ctrl+Shift+I opens Developer Inspector drawer
  let prevented = false
  win.emit('keydown', {
    type: 'keydown', ctrlKey: true, shiftKey: true, altKey: false, metaKey: false,
    isComposing: false, code: 'KeyI', key: 'I', preventDefault() { prevented = true },
  })
  assert.equal(prevented, true)
  assert.equal(inspector.hidden, false)
  assert.equal(toggleBtn.getAttribute('aria-pressed'), 'true')

  // Trigger a motion command over control bridge -> flows to guest session + Console tab
  await wsSocket.onmessage({ data: JSON.stringify({ id: 'm1', name: 'motion', args: { preset: 'flat' } }) })
  assert.equal(motionEvents.length, 1)
  assert.equal(motionEvents[0].preset, 'flat')

  // Console tab lists events and Copy JSON copies valid JSON
  const consoleList = nodes.get('dev-console-list')
  assert.ok(consoleList.children.length >= 1)
  nodes.get('dev-console-copy').onclick()
  const parsedCopied = JSON.parse(copiedText)
  assert.ok(Array.isArray(parsedCopied) && parsedCopied.some(ev => ev.type === 'motion'))

  // Clear Console tab empties events
  nodes.get('dev-console-clear').onclick()
  assert.equal(nodes.get('dev-count-console').textContent, '0')

  // Switch to Network tab -> renders sanitized guest HTTP traffic rows and Clear works
  nodes.get('dev-tab-network').onclick()
  assert.equal(nodes.get('dev-panel-network').hidden, false)
  assert.equal(nodes.get('dev-panel-console').hidden, true)
  const netEmpty = nodes.get('dev-network-empty')
  assert.equal(netEmpty.hidden, false)
  nodes.get('dev-network-clear').onclick()
  assert.equal(nodes.get('dev-count-network').textContent, '0')

  // Switch to Layout tab -> populates controls from session.inspect()
  nodes.get('dev-tab-layout').onclick()
  assert.equal(nodes.get('dev-panel-layout').hidden, false)
  assert.equal(nodes.get('dev-panel-network').hidden, true)
  const layoutList = nodes.get('dev-layout-list')
  assert.equal(layoutList.children.length, 2)
  assert.equal(nodes.get('dev-count-layout').textContent, '2')

  // Hovering a control row highlights its exact rectangle on screen even when Show Layout Bounds is off
  const overlay = nodes.get('layout-bounds-overlay')
  const frame = nodes.get('layout-bounds-frame')
  assert.equal(overlay.hidden, true)
  layoutList.children[0].onpointerenter()
  assert.equal(overlay.hidden, false)
  assert.equal(frame.style.left, '160px') // screen.left (260) - stage.left (100)
  assert.equal(frame.style.top, '36px')   // screen.top (100) - stage.top (64)
  assert.equal(frame.children.length, 1)
  assert.ok(frame.children[0].className.includes('hovered'))
  layoutList.children[0].onpointerleave()
  assert.equal(overlay.hidden, true)

  // Enabling Show Layout Bounds draws hairline colored boxes + labels for every control
  const boundsToggle = nodes.get('dev-layout-bounds-toggle')
  boundsToggle.checked = true
  boundsToggle.onchange()
  assert.equal(overlay.hidden, false)
  assert.equal(frame.children.length, 2)
  assert.match(frame.children[0].children[0].textContent, /Sign In/)
  assert.match(frame.children[1].children[0].textContent, /Settings/)

  // Close drawer via Close button; bounds overlay remains active while toggled on
  nodes.get('dev-inspector-close').onclick()
  assert.equal(inspector.hidden, true)
  assert.equal(overlay.hidden, false)
})
