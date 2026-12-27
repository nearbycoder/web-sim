import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { runInNewContext } from 'node:vm'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { buildSync } from 'esbuild'
import { encode as encodePng } from 'fast-png'
import { WebSocket } from 'ws'
import { commands } from '../agent/protocol.mjs'
import { agent } from '../agent/rules.mjs'
import { control } from '../runtime/control.mjs'
import { byId, metrics } from '../runtime/devices.mjs'

const execFileAsync = promisify(execFile)

const e2eBundle = buildSync({
  stdin: {
    contents: `
      export { control } from './web/control'
      export { Services } from './web/services'
      export { VolumeHud } from './web/system'
      export { Gestures } from './web/gestures'
      export { FrameMeter } from './web/performance'
      export { filePrompt, respondToActivePicker } from './web/file-picker'
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'iife',
  globalName: 'e2eSim',
  write: false,
}).outputFiles[0].text

function makeStorage(initial = null) {
  let raw = initial ? JSON.stringify(initial) : null
  return {
    getItem: () => raw,
    setItem: (_k, v) => { raw = String(v) },
    removeItem: () => { raw = null },
  }
}

function makeCanvas(width = 0, height = 0) {
  const canvas = {
    tagName: 'CANVAS',
    id: '',
    width,
    height,
    hidden: false,
    tabIndex: 0,
    style: {},
    dataset: {},
    children: [],
    className: '',
    classList: { add() {}, remove() {}, contains: () => false, toggle() { return false } },
    setAttribute() {},
    getAttribute: () => null,
    removeAttribute() {},
    append() {},
    replaceChildren() {},
    addEventListener() {},
    removeEventListener() {},
    getContext() {
      const ctx = {
        fillStyle: '#000000',
        strokeStyle: '#000000',
        lineWidth: 1,
        font: '',
        textAlign: 'left',
        textBaseline: 'middle',
        lineCap: 'butt',
        shadowColor: 'transparent',
        shadowBlur: 0,
        shadowOffsetX: 0,
        shadowOffsetY: 0,
        filter: 'none',
        save() {},
        restore() {},
        clip() {},
        setTransform() {},
        scale() {},
        clearRect() {},
        fillRect() {},
        strokeRect() {},
        drawImage() {},
        beginPath() {},
        closePath() {},
        moveTo() {},
        lineTo() {},
        arc() {},
        arcTo() {},
        roundRect() {},
        fill() {},
        stroke() {},
        fillText() {},
        measureText: t => ({ width: String(t).length * 7 }),
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
      }
      return ctx
    },
    captureStream() {
      return { getTracks: () => [{ stop() {} }] }
    },
    toDataURL(mime) {
      const w = Math.max(1, Math.round(this.width || 1))
      const h = Math.max(1, Math.round(this.height || 1))
      const data = new Uint8Array(w * h * 4)
      for (let i = 0; i < data.length; i += 4) {
        data[i] = 42
        data[i + 1] = 110
        data[i + 2] = 220
        data[i + 3] = 255
      }
      const pngBytes = encodePng({ width: w, height: h, data })
      return `data:${mime || 'image/png'};base64,${Buffer.from(pngBytes).toString('base64')}`
    },
  }
  return canvas
}

function makeMockEnv() {
  const winListeners = new Map()
  const docListeners = new Map()

  const makeEl = (tag) => {
    if (String(tag).toLowerCase() === 'canvas') return makeCanvas(0, 0)
    const attrs = new Map()
    const classes = new Set()
    const listeners = new Map()
    const style = new Proxy({}, {
      get: (o, k) => (k === 'setProperty' ? (n, v) => { o[n] = String(v) } : k === 'removeProperty' ? n => { delete o[n] } : o[k] ?? ''),
      set: (o, k, v) => { o[k] = String(v); return true },
    })
    const el = {
      tagName: String(tag).toUpperCase(),
      id: '',
      type: '',
      value: '',
      title: '',
      hidden: false,
      disabled: false,
      open: false,
      files: [],
      children: [],
      showModal() { this.open = true },
      close() { this.open = false },
      style,
      dataset: {},
      classList: {
        add: (...ns) => ns.forEach(n => classes.add(n)),
        remove: (...ns) => ns.forEach(n => classes.delete(n)),
        contains: n => classes.has(n),
        toggle: (n, b) => (b === undefined ? (classes.has(n) ? (classes.delete(n), false) : (classes.add(n), true)) : (b ? classes.add(n) : classes.delete(n), !!b)),
      },
      get className() { return [...classes].join(' ') },
      set className(v) {
        classes.clear()
        for (const p of String(v || '').split(/\s+/).filter(Boolean)) classes.add(p)
      },
      get textContent() { return this._text ?? this.children.map(c => c.textContent ?? '').join('') },
      set textContent(v) { this._text = String(v); this.children = [] },
      setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'id') this.id = String(v) },
      getAttribute: k => attrs.get(k) ?? null,
      removeAttribute: k => attrs.delete(k),
      append(...items) {
        delete this._text
        for (const item of items) {
          if (item && typeof item === 'object') item.parentNode = this
          this.children.push(item)
        }
      },
      appendChild(item) { this.append(item); return item },
      replaceChildren(...items) { delete this._text; this.children = []; this.append(...items) },
      remove() {},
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
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type).add(fn)
      },
      removeEventListener(type, fn) { listeners.get(type)?.delete(fn) },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 844 }),
    }
    return el
  }

  class MockMediaRecorder {
    static isTypeSupported = mime => mime.includes('webm')
    constructor(_stream, opts = {}) {
      this.mimeType = opts.mimeType || 'video/webm;codecs=vp8'
      this.state = 'inactive'
      this.ondataavailable = null
      this.onstop = null
      this.onerror = null
    }
    start() {
      this.state = 'recording'
    }
    stop() {
      this.state = 'inactive'
      this.ondataavailable?.({ data: new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02])], { type: this.mimeType }) })
      this.onstop?.()
    }
  }

  const root = makeEl('div')
  const surface = makeEl('div')
  surface.id = 'surface'
  root.append(surface)
  const recordBtn = makeEl('button')
  recordBtn.id = 'record'
  const fpsNode = makeEl('span')
  fpsNode.id = 'fps'
  const toastEl = makeEl('div')
  toastEl.id = 'toast'

  const doc = {
    hidden: false,
    body: root,
    documentElement: makeEl('html'),
    createElement: makeEl,
    createElementNS: (_ns, tag) => makeEl(tag),
    createTextNode: text => ({ textContent: String(text), remove() {} }),
    getElementById: id => (id === 'surface' ? surface : id === 'record' ? recordBtn : id === 'fps' ? fpsNode : id === 'toast' ? toastEl : null),
    querySelector: sel => (sel === '#surface' ? surface : null),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set())
      docListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) { docListeners.get(type)?.delete(fn) },
  }

  const win = {
    MediaRecorder: MockMediaRecorder,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set())
      winListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn) },
    dispatchEvent(type, ev = {}) {
      for (const fn of winListeners.get(type) ?? []) fn(ev)
    },
  }

  return { doc, win, root, MockMediaRecorder }
}

async function createWorkspace(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'web-sim-w7-e2e-'))
  const previousLocalAppData = process.env.LOCALAPPDATA
  if (process.platform === 'win32') process.env.LOCALAPPDATA = cwd
  t.after(async () => {
    if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = previousLocalAppData
    await rm(cwd, { recursive: true, force: true })
  })
  return cwd
}

test('scripts/release/smoke.mjs MCP tool contract matches live agent/mcp.mjs tools/list (all tools)', async t => {
  const cwd = await createWorkspace(t)
  const smokeSource = await readFile(resolve('scripts/release/smoke.mjs'), 'utf8')
  const expectedInSmoke = [...smokeSource.matchAll(/'(sim_[a-z_]+)'/g)].map(m => m[1])
  assert.ok(expectedInSmoke.length >= 10, 'smoke.mjs declares expected Wave 1-6 MCP tools')
  assert.match(smokeSource, /tools\.size\s*,\s*Object\.keys\(commands\)\.length/)

  const client = new Client({ name: 'w7-smoke-contract-test', version: '1' })
  const env = { ...process.env, PORT: String(48000 + (process.pid % 1000)) }
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [resolve('agent/mcp.mjs')],
    env,
    cwd,
  }))
  t.after(() => client.close())

  const { tools } = await client.listTools()
  const expectedNames = Object.keys(commands).map(name => agent.mcp_prefix() + agent.mcp_tool_command(name))
  assert.equal(expectedNames.length, Object.keys(commands).length)
  assert.equal(tools.length, Object.keys(commands).length)
  assert.equal(tools.length, expectedNames.length)

  const byName = new Map(tools.map(tool => [tool.name, tool]))
  for (const smokeTool of expectedInSmoke) {
    assert.ok(byName.has(smokeTool), `Live MCP tools/list must include smoke.mjs tool ${smokeTool}`)
  }

  for (const [name, def] of Object.entries(commands)) {
    const tool = byName.get(agent.mcp_prefix() + agent.mcp_tool_command(name))
    assert.ok(tool, `Missing MCP tool for command ${name}`)
    assert.equal(tool.annotations?.readOnlyHint, def.read, `${name} readOnlyHint`)
    assert.equal(tool.annotations?.destructiveHint, agent.changes_session(name) || name === 'clear_data', `${name} destructiveHint`)
    assert.equal(tool.annotations?.openWorldHint, false, `${name} openWorldHint`)
    const props = Object.keys(tool.inputSchema?.properties ?? {}).sort()
    assert.deepEqual(props, Object.keys(def.schema.shape).sort(), `${name} inputSchema properties`)
  }
})

test('End-to-end CLI + MCP + runtime/control + web/control across all Wave 1-6 simulator commands', { timeout: 25000 }, async t => {
  const cwd = await createWorkspace(t)
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  const builds = [{ id: 'demo-app', title: 'Demo App', engine: 'IPA', platforms: ['ios'] }]
  const channel = control(port, async () => ({ builds }))
  server.on('upgrade', channel.upgrade)
  await channel.listen()

  const env = makeMockEnv()
  let nowMs = 1000
  const realm = {
    URL,
    URLSearchParams,
    Blob,
    WebSocket,
    MediaRecorder: env.MockMediaRecorder,
    document: env.doc,
    window: env.win,
    location: { host: `127.0.0.1:${port}`, hash: '', pathname: '/', search: '' },
    history: { replaceState() {} },
    sessionStorage: makeStorage(),
    performance: {
      now: () => nowMs,
      memory: { usedJSHeapSize: 16 * 1024 * 1024, totalJSHeapSize: 32 * 1024 * 1024, jsHeapSizeLimit: 256 * 1024 * 1024 },
    },
    requestAnimationFrame: cb => setTimeout(() => { nowMs += 16; cb(nowMs) }, 16),
    cancelAnimationFrame: id => clearTimeout(id),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    crypto,
    atob,
    btoa,
    Uint8Array,
    Float64Array,
    BigInt64Array,
  }
  runInNewContext(e2eBundle, realm)

  const services = new realm.e2eSim.Services(makeStorage())
  const volumeHud = new realm.e2eSim.VolumeHud(env.root)
  const meter = new realm.e2eSim.FrameMeter()
  for (const dt of [12.5, 16.0, 24.5, 14.0, 38.0, 15.5]) {
    nowMs += dt
    meter.recordFrame(dt, nowMs)
  }

  const device = byId.get('iphone-18-pro')
  const display = metrics(device)
  const rawCanvas = makeCanvas(display.px, display.py)

  const telemetry = {
    shakes: [],
    openURLs: [],
    clearDataCount: 0,
    pinches: [],
    keys: [],
    clipboards: [],
  }

  const sessionObj = {
    capture: () => rawCanvas,
    memory: () => ({ runtime: 'ios', guestBytes: 12 * 1024 * 1024 }),
    shake() { telemetry.shakes.push('session.shake') },
    openURL(url) { telemetry.openURLs.push(url); return true },
    clipboard(action, text) {
      telemetry.clipboards.push({ action, text })
      if (action === 'set') return text
      return services.clipboardText
    },
    clearData() { telemetry.clearDataCount++ },
    pinch(ev) { telemetry.pinches.push(ev) },
    key(code, up) { telemetry.keys.push({ code, up: !!up }) },
    touch() {},
    event() {},
  }

  let currentHostState = {
    app: 'demo-app',
    device,
    display,
    state: 'live',
    runtime: 'ios',
    angle: 180,
    session: sessionObj,
    meter,
    screen: 'app',
  }

  const gestures = new realm.e2eSim.Gestures({
    get: () => ({ device, display, session: sessionObj, app: true, active: true, reduce: !!services.state.hardware.reduceMotion }),
    go() {},
    cycle() {},
    back() {},
    log(name, value) { services.log('demo-app', name, value) },
  }, env.root)

  const phone = {
    services,
    biometricKind: () => 'face',
    triggerShake(source = 'agent') {
      return services.shake('demo-app', source)
    },
    triggerBiometrics(matched) {
      return services.authenticateBiometrics(matched, 'demo-app', 'face')
    },
    cancelBiometrics() {
      const bio = services.biometrics
      services.log('demo-app', 'biometrics.cancel', { enrolled: bio.enrolled, kind: 'face', result: 'cancelled' })
      return { ok: false, enrolled: bio.enrolled, kind: 'face', result: 'cancelled', cancelled: true, app: 'demo-app' }
    },
  }

  const connectedPromise = Promise.withResolvers()
  realm.e2eSim.control({
    get: () => currentHostState,
    key(code, up = false) {
      if (!up && (code === 'VolumeUp' || code === 'VolumeDown' || code === 'Mute')) {
        const reduced = !!services.state.hardware.reduceMotion
        if (code === 'VolumeUp' || code === 'VolumeDown') {
          const delta = code === 'VolumeUp' ? 10 : -10
          const level = volumeHud.adjust(delta, reduced)
          services.log('demo-app', 'device.volume', { direction: code === 'VolumeUp' ? 'up' : 'down', level })
        } else {
          const nextQuiet = !services.state.hardware.quiet
          services.configure({ quiet: nextQuiet })
          volumeHud.showMute(nextQuiet, reduced)
        }
      }
      sessionObj.key(code, up)
    },
    select() {},
    fold() {},
    restart() {},
    connected(id) {
      if (id) connectedPromise.resolve(id)
    },
    phone,
    gestures,
    apps: () => builds,
    install: async () => {},
  })

  const mcpClient = new Client({ name: 'w7-e2e-client', version: '1' })
  t.after(async () => {
    env.win.dispatchEvent('pagehide')
    services.dispose()
    meter.dispose()
    await mcpClient.close().catch(() => {})
    channel.close()
    server.close()
  })

  const sessionId = await Promise.race([
    connectedPromise.promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('Timed out waiting for WebSocket session')), 5000)),
  ])

  const procEnv = { ...process.env, PORT: String(port), WEB_SIM_SESSION: sessionId }
  await mcpClient.connect(new StdioClientTransport({
    command: process.execPath,
    args: [resolve('agent/mcp.mjs')],
    env: procEnv,
    cwd,
  }))

  const cli = async (...args) => {
    const { stdout } = await execFileAsync(process.execPath, [resolve('agent/cli.mjs'), ...args, '--json'], { env: procEnv, cwd })
    return JSON.parse(stdout.trim())
  }
  const mcp = async (name, args = {}) => {
    const reply = await mcpClient.callTool({ name, arguments: { session: sessionId, ...args } })
    assert.ok(!reply.isError, `${name} failed: ${reply.content?.[0]?.text}`)
    const json = JSON.parse(reply.content[0].text)
    const image = reply.content.find(c => c.type === 'image')
    return { json, image }
  }

  // 1. status (CLI + MCP)
  const cliStatus = await cli('status')
  const { json: mcpStatus } = await mcp('sim_status')
  assert.equal(cliStatus.app, 'demo-app')
  assert.equal(cliStatus.device, 'iphone-18-pro')
  assert.equal(cliStatus.runtime, 'ios')
  assert.equal(mcpStatus.session, sessionId)
  assert.equal(mcpStatus.width, display.px)
  assert.equal(mcpStatus.height, display.py)

  // 2. configure (all Wave 1-6 settings)
  const waveSettings = {
    networkProfile: '3g',
    locale: 'ja-JP',
    timeZone: 'Asia/Tokyo',
    hour24: true,
    lowPower: true,
    route: 'walk-sf',
    boldText: true,
    increaseContrast: true,
    reduceTransparency: true,
  }
  const cliConfigured = await cli('configure', JSON.stringify(waveSettings))
  for (const [k, v] of Object.entries(waveSettings)) {
    assert.equal(cliConfigured[k], v, `CLI configure ${k}`)
  }
  const { json: mcpConfigured } = await mcp('sim_configure', {
    settings: {
      networkProfile: 'lte',
      locale: 'en-US',
      timeZone: 'UTC',
      hour24: false,
      lowPower: false,
      route: 'off',
      boldText: false,
      increaseContrast: false,
      reduceTransparency: false,
    },
  })
  assert.equal(mcpConfigured.networkProfile, 'lte')
  assert.equal(mcpConfigured.route, 'off')
  assert.equal(mcpConfigured.hour24, false)
  assert.equal(mcpConfigured.boldText, false)

  // 3. shake (CLI + MCP)
  assert.equal((await cli('shake')).event, 'device.shake')
  assert.equal((await mcp('sim_shake')).json.ok, true)
  assert.equal(telemetry.shakes.length, 2)

  // 4. biometrics (enrolled true/false, match, fail, cancel)
  assert.equal((await mcp('sim_biometrics', { enrolled: false })).json.biometrics.enrolled, false)
  const bioMatch = await cli('biometrics', '--enrolled', '--match')
  assert.equal(bioMatch.enrolled, true)
  assert.equal(bioMatch.ok, true)
  assert.equal(bioMatch.result, 'matched')
  const bioFail = await cli('biometrics', '--fail')
  assert.equal(bioFail.ok, false)
  assert.equal(bioFail.result, 'failed')
  const bioCancel = await cli('biometrics', '--cancel')
  assert.equal(bioCancel.ok, false)
  assert.equal(bioCancel.cancelled, true)
  assert.equal(bioCancel.result, 'cancelled')
  assert.equal((await mcp('sim_biometrics', { match: true })).json.result, 'matched')
  assert.equal((await mcp('sim_biometrics', { fail: true })).json.result, 'failed')
  assert.equal((await mcp('sim_biometrics', { cancel: true })).json.cancelled, true)

  // 5. open_url (CLI + MCP)
  const cliUrl = await cli('open_url', 'myapp://item/42?src=cli')
  assert.deepEqual(cliUrl, { ok: true, url: 'myapp://item/42?src=cli', handled: true, session: sessionId })
  const mcpUrl = await mcp('sim_open_url', { url: 'https://example.test/universal/99' })
  assert.equal(mcpUrl.json.handled, true)
  assert.deepEqual(telemetry.openURLs, ['myapp://item/42?src=cli', 'https://example.test/universal/99'])

  // 6. clipboard (set + get across CLI and MCP)
  assert.equal((await cli('clipboard', 'set', 'Hello from CLI')).text, 'Hello from CLI')
  assert.equal((await mcp('sim_clipboard', { action: 'get' })).json.text, 'Hello from CLI')
  assert.equal((await mcp('sim_clipboard', { action: 'set', text: 'Hello from MCP' })).json.text, 'Hello from MCP')
  assert.equal((await cli('clipboard', 'get')).text, 'Hello from MCP')

  // 7. clear_data (CLI + MCP)
  assert.equal((await cli('clear_data')).app, 'demo-app')
  assert.equal((await mcp('sim_clear_data', { app: 'demo-app' })).json.ok, true)
  assert.equal(telemetry.clearDataCount, 2)

  // 8. pinch (scale, cx, cy, rotation)
  const cliPinch = await cli('pinch', '1.75', '180', '320', '--rotation', '25', '--duration', '40')
  assert.equal(cliPinch.ok, true)
  assert.equal(cliPinch.scale, 1.75)
  assert.equal(cliPinch.rotation, 25)
  assert.deepEqual(cliPinch.center, { x: 180, y: 320 })
  const mcpPinch = await mcp('sim_pinch', { scale: 0.6, cx: 0.5, cy: 0.5, units: 'normalized', rotation: -15, duration: 40 })
  assert.equal(mcpPinch.json.scale, 0.6)
  assert.equal(mcpPinch.json.rotation, -15)
  assert.ok(telemetry.pinches.some(ev => ev.phase === 'end' && Math.abs(ev.scale - 1.75) < 0.01))
  assert.ok(telemetry.pinches.some(ev => ev.phase === 'end' && Math.abs(ev.scale - 0.6) < 0.01))

  // 9. motion (preset + explicit ax..yaw)
  const cliMotionPreset = await cli('motion', 'landscape-left')
  assert.equal(cliMotionPreset.motion.preset, 'landscape-left')
  assert.equal(cliMotionPreset.motion.roll, -90)
  const cliMotionCustom = await cli(
    'motion',
    '--ax=-0.85', '--ay', '0.1', '--az=-0.4',
    '--gx', '0.05', '--gy=-0.02', '--gz', '0.01',
    '--roll=-90', '--pitch', '5', '--yaw', '45',
  )
  assert.equal(cliMotionCustom.motion.preset, 'custom')
  assert.equal(cliMotionCustom.motion.ax, -0.85)
  assert.equal(cliMotionCustom.motion.yaw, 45)
  const mcpMotionPreset = await mcp('sim_motion', { preset: 'portrait' })
  assert.equal(mcpMotionPreset.json.motion.preset, 'portrait')
  assert.equal(mcpMotionPreset.json.motion.pitch, 90)
  const mcpMotionCustom = await mcp('sim_motion', { ax: 0.25, ay: -0.5, az: 0.75, gx: 0.1, gy: -0.1, gz: 0.2, roll: 10, pitch: 20, yaw: 30 })
  assert.equal(mcpMotionCustom.json.motion.preset, 'custom')
  assert.equal(mcpMotionCustom.json.motion.ax, 0.25)
  assert.equal(mcpMotionCustom.json.motion.yaw, 30)

  // 10. hardware keys VolumeUp, VolumeDown, Mute
  await cli('key', 'VolumeUp', '--duration', '20')
  await cli('key', 'VolumeDown', '--duration', '20')
  await mcp('sim_key', { code: 'Mute', duration: 20 })
  assert.equal(services.state.hardware.quiet, true)
  await mcp('sim_key', { code: 'Mute', duration: 20 })
  assert.equal(services.state.hardware.quiet, false)
  assert.deepEqual(
    telemetry.keys.map(k => `${k.code}:${k.up ? 'up' : 'down'}`),
    ['VolumeUp:down', 'VolumeUp:up', 'VolumeDown:down', 'VolumeDown:up', 'Mute:down', 'Mute:up', 'Mute:down', 'Mute:up'],
  )

  // 11. logs (events + sanitized network)
  services.recordNetwork({
    method: 'GET',
    origin: 'https://user:secret@api.example.test',
    path: '/v1/items?token=abc',
    status: 200,
    ms: 35,
    bytes: 512,
    profile: '3g',
  })
  const cliEventLogs = await cli('logs', 'events', '--limit', '15')
  assert.equal(cliEventLogs.kind, 'events')
  assert.ok(cliEventLogs.events.length > 0 && cliEventLogs.events.length <= 15)
  assert.ok(cliEventLogs.events.some(e => e.type === 'device.volume'))
  const mcpNetLogs = await mcp('sim_logs', { kind: 'network', limit: 10 })
  assert.equal(mcpNetLogs.json.kind, 'network')
  assert.equal(mcpNetLogs.json.network.length, 1)
  assert.equal(mcpNetLogs.json.network[0].origin, 'https://api.example.test')
  assert.equal(mcpNetLogs.json.network[0].path, '/v1/items')

  // 12. performance --detailed (CLI + MCP)
  const cliPerf = await cli('performance', '500', '--detailed')
  assert.equal(cliPerf.detailed, true)
  assert.ok(Array.isArray(cliPerf.history) && cliPerf.history.length >= 6)
  assert.equal(typeof cliPerf.avgFrameMs, 'number')
  assert.equal(typeof cliPerf.p50FrameMs, 'number')
  assert.equal(typeof cliPerf.p95FrameMs, 'number')
  assert.equal(cliPerf.jankFrames, 2)
  assert.equal(cliPerf.longFrames, 1)
  assert.equal(cliPerf.memory.guestBytes, 12 * 1024 * 1024)
  assert.equal(cliPerf.memory.runtime, 'ios')

  const mcpPerf = await mcp('sim_performance', { duration: 500, detailed: true })
  assert.equal(mcpPerf.json.detailed, true)
  assert.equal(mcpPerf.json.memory.guestBytes, 12 * 1024 * 1024)
  assert.ok(mcpPerf.json.history.length >= 6)

  // 13. screenshot raw vs screenshot --framed (CLI + MCP)
  const rawOut = await cli('screenshot', 'raw.png')
  assert.equal(rawOut.width, display.px)
  assert.equal(rawOut.height, display.py)
  const framedOut = await cli('screenshot', 'framed.png', '--framed')
  assert.equal(framedOut.framed, true)
  assert.ok(framedOut.width > display.px && framedOut.height > display.py, 'Framed screenshot includes device bezel')
  const framedPng = await readFile(framedOut.path)
  assert.equal(framedPng.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(framedPng.readUInt32BE(16), framedOut.width)
  assert.equal(framedPng.readUInt32BE(20), framedOut.height)

  const mcpFramed = await mcp('sim_screenshot', { framed: true })
  assert.equal(mcpFramed.json.framed, true)
  assert.equal(mcpFramed.json.width, framedOut.width)
  assert.equal(mcpFramed.image?.mimeType, 'image/png')
  const mcpPng = Buffer.from(mcpFramed.image.data, 'base64')
  assert.equal(mcpPng.readUInt32BE(16), framedOut.width)

  // 14. picker_respond (--sample and --cancel)
  const sampleSelection = Promise.withResolvers()
  realm.e2eSim.filePrompt('demo-app', { id: 1, kind: 'photo', accept: ['image/*'], multiple: false, limit: 1 }, files => {
    sampleSelection.resolve(files)
  })
  const cliPickerSample = await cli('picker_respond', '--sample', 'receipt')
  assert.equal(cliPickerSample.ok, true)
  assert.equal(cliPickerSample.sample, 'receipt')
  assert.equal((await sampleSelection.promise)[0].name, 'document-receipt.png')

  const cancelSelection = Promise.withResolvers()
  realm.e2eSim.filePrompt('demo-app', { id: 2, kind: 'photo', accept: ['image/*'], multiple: false, limit: 1 }, files => {
    cancelSelection.resolve(files)
  })
  const mcpPickerCancel = await mcp('sim_picker_respond', { cancel: true })
  assert.equal(mcpPickerCancel.json.cancelled, true)
  assert.equal((await cancelSelection.promise).length, 0)

  // 15. record (start, status, stop) across CLI + MCP
  const cliRecStart = await cli('record', 'start')
  assert.equal(cliRecStart.recording, true)
  const mcpRecStatus = await mcp('sim_record', { action: 'status' })
  assert.equal(mcpRecStatus.json.recording, true)
  const cliRecStop = await cli('record', 'stop', '--out', 'clip.webm')
  assert.equal(cliRecStop.recording, false)
  assert.equal(cliRecStop.bytes, 6)
  assert.equal((await readFile(cliRecStop.path)).length, 6)

  const mcpRecStart = await mcp('sim_record', { action: 'start' })
  assert.equal(mcpRecStart.json.recording, true)
  const mcpRecStop = await mcp('sim_record', { action: 'stop' })
  assert.equal(mcpRecStop.json.recording, false)
  assert.equal(mcpRecStop.json.bytes, 6)
  assert.equal(mcpRecStop.json.hasData, true)
})
