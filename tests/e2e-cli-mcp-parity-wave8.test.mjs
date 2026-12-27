import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { runInNewContext } from 'node:vm'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { buildSync } from 'esbuild'
import { decode as decodePng, encode as encodePng } from 'fast-png'
import { WebSocket } from 'ws'
import { commands } from '../agent/protocol.mjs'
import { control } from '../runtime/control.mjs'
import { byId, metrics } from '../runtime/devices.mjs'

const execFileAsync = promisify(execFile)

const e2eBundle = buildSync({
  stdin: {
    contents: `
      export { control } from './web/control'
      export { Services } from './web/services'
      export { Gestures } from './web/gestures'
      export { FrameMeter } from './web/performance'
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
      return {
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
    },
    captureStream() { return { getTracks: () => [{ stop() {} }] } },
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
    return {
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
    start() { this.state = 'recording' }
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
  const doc = {
    hidden: false,
    body: root,
    documentElement: makeEl('html'),
    createElement: makeEl,
    createElementNS: (_ns, tag) => makeEl(tag),
    createTextNode: text => ({ textContent: String(text), remove() {} }),
    getElementById: id => (id === 'surface' ? surface : null),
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
  return { doc, win }
}

async function createWorkspace(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'web-sim-w8-e2e-'))
  const previousLocalAppData = process.env.LOCALAPPDATA
  if (process.platform === 'win32') process.env.LOCALAPPDATA = cwd
  t.after(async () => {
    if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = previousLocalAppData
    await rm(cwd, { recursive: true, force: true })
  })
  return cwd
}

test('Wave 8 protocol exposes assert, batch, audit, network_mock and location tools', async t => {
  assert.equal(Object.keys(commands).length, 44)
  const cwd = await createWorkspace(t)
  const client = new Client({ name: 'w8-tools-test', version: '1' })
  const env = { ...process.env, PORT: String(49000 + (process.pid % 1000)) }
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [resolve('agent/mcp.mjs')],
    env,
    cwd,
  }))
  t.after(() => client.close())
  const { tools } = await client.listTools()
  assert.equal(tools.length, Object.keys(commands).length)
  const names = new Set(tools.map(tool => tool.name))
  for (const tool of ['sim_assert', 'sim_batch', 'sim_accessibility_audit', 'sim_network_mock', 'sim_location']) {
    assert.ok(names.has(tool), `Missing MCP tool ${tool}`)
  }
  const { resources } = await client.listResources()
  assert.deepEqual(resources.map(resource => resource.uri).sort(), [
    'web-sim://active/tree',
    'web-sim://devices',
    'web-sim://sessions',
  ])
})

test('End-to-end Wave 8 CLI and MCP parity across all ten improvements', { timeout: 35000 }, async t => {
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
    MediaRecorder: env.win.MediaRecorder,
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
  const meter = new realm.e2eSim.FrameMeter()
  for (const dt of [12.5, 16.0, 24.5, 14.0, 38.0, 15.5]) {
    nowMs += dt
    meter.recordFrame(dt, nowMs)
  }

  const device = byId.get('iphone-18-pro')
  const display = metrics(device)
  const rawCanvas = makeCanvas(display.px, display.py)

  let inspection = { text: ['Welcome screen'], controls: [] }
  let clipboardText = ''
  const sessionObj = {
    capture: () => rawCanvas,
    memory: () => ({ runtime: 'ios', guestBytes: 12 * 1024 * 1024 }),
    inspect: () => inspection,
    shake() {},
    openURL() { return true },
    clipboard(action, text) {
      if (action === 'set') { clipboardText = text; return text }
      return clipboardText
    },
    clearData() {},
    pinch() {},
    key() {},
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
    get: () => ({ device, display, session: sessionObj, app: true, active: true, reduce: false }),
    go() {},
    cycle() {},
    back() {},
    log() {},
  }, env.doc.body)
  const phone = {
    services,
    biometricKind: () => 'face',
  }
  const connectedPromise = Promise.withResolvers()
  realm.e2eSim.control({
    get: () => currentHostState,
    key(code, up = false) { sessionObj.key(code, up) },
    select() {},
    fold() {},
    restart() {},
    connected(id) { if (id) connectedPromise.resolve(id) },
    phone,
    gestures,
    apps: () => builds,
    install: async () => {},
  })

  const mcpClient = new Client({ name: 'w8-e2e-client', version: '1' })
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

  const cliRaw = async (...args) => {
    try {
      const { stdout, stderr } = await execFileAsync(process.execPath, [resolve('agent/cli.mjs'), ...args, '--json'], { env: procEnv, cwd })
      return { code: 0, stdout, stderr }
    } catch (error) {
      return { code: typeof error.code === 'number' ? error.code : 1, stdout: error.stdout || '', stderr: error.stderr || '' }
    }
  }
  const cli = async (...args) => {
    const result = await cliRaw(...args)
    assert.equal(result.code, 0, `CLI ${args.join(' ')} failed: ${result.stderr || result.stdout}`)
    return JSON.parse(result.stdout.trim())
  }
  const mcpRaw = async (name, args = {}) => {
    const reply = await mcpClient.callTool({ name, arguments: { session: sessionId, ...args } })
    const text = reply.content?.[0]?.text || ''
    let json
    try { json = JSON.parse(text) } catch { json = undefined }
    return { isError: !!reply.isError, text, json, image: reply.content.find(content => content.type === 'image') }
  }
  const mcp = async (name, args = {}) => {
    const reply = await mcpRaw(name, args)
    assert.ok(!reply.isError, `${name} failed: ${reply.text}`)
    return reply
  }

  // 1. inspect --tree --bounds with hierarchy and layout diagnostics
  inspection = {
    text: ['Welcome screen', 'Loading'],
    description: 'Home screen',
    controls: [
      { label: 'Panel', role: 'group', x: 0, y: 0, width: 600, height: 400 },
      { label: 'Continue', role: 'button', x: 10, y: 10, width: 200, height: 120 },
      { label: 'Zero', role: 'button', x: 5, y: 5, width: 0, height: 0 },
      { label: 'Offscreen', role: 'button', x: display.px + 100, y: display.py + 100, width: 30, height: 30 },
      { label: 'Clipped', role: 'button', x: display.px - 20, y: 10, width: 80, height: 40 },
      { label: 'ParentClip', role: 'button', x: 550, y: 10, width: 80, height: 40 },
    ],
  }
  const plainInspect = await cli('inspect')
  assert.equal(plainInspect.tree, undefined)
  assert.equal(plainInspect.diagnostics, undefined)
  const cliInspect = await cli('inspect', '--tree', '--bounds')
  assert.match(cliInspect.tree, /viewport/)
  assert.match(cliInspect.tree, /group "Panel"/)
  assert.match(cliInspect.tree, /\n    button "Continue"/)
  assert.match(cliInspect.tree, /zero-size/)
  const diagTypes = new Set(cliInspect.diagnostics.map(issue => issue.type))
  assert.ok(diagTypes.has('zero-size'))
  assert.ok(diagTypes.has('offscreen'))
  assert.ok(diagTypes.has('clipped'))
  assert.ok(cliInspect.diagnostics.some(issue => issue.reason === 'parent' && issue.parentIndex === 0))
  assert.equal(cliInspect.boundsSummary.controls, 6)
  assert.ok(cliInspect.boundsSummary.total >= 4)
  const mcpInspect = await mcp('sim_inspect', { tree: true, bounds: true })
  assert.match(mcpInspect.json.tree, /button "Continue"/)
  assert.ok(mcpInspect.json.diagnostics.some(issue => issue.type === 'offscreen'))

  // 2. assert CLI and MCP with polling, structured diff payload and exit code 2
  inspection = {
    text: ['Welcome screen', 'Alpha'],
    description: 'Home screen',
    controls: [
      { label: 'Continue', role: 'button', x: 10, y: 10, width: 200, height: 120 },
      { label: 'Cancel', role: 'button', x: 230, y: 10, width: 200, height: 120 },
    ],
  }
  const passedAssert = await cli(
    'assert', '--text', 'Welcome', '--label', 'Continue', '--absent', 'Session mismatch',
    '--count', '2', '--runtime', 'ios', '--orientation', 'portrait',
  )
  assert.equal(passedAssert.ok, true)
  assert.equal(passedAssert.assertions, 6)
  assert.deepEqual(passedAssert.checks.map(check => check.type), ['text', 'label', 'absent', 'count', 'runtime', 'orientation'])
  assert.equal(passedAssert.timedOut, false)
  assert.ok(passedAssert.attempts >= 1)
  const mcpAssert = await mcp('sim_assert', { text: 'Alpha', label: 'Cancel', count: 2 })
  assert.equal(mcpAssert.json.ok, true)

  const failedAssert = await cliRaw('assert', '--label', 'Missing', '--timeout', '100')
  assert.equal(failedAssert.code, 2)
  const failedPayload = JSON.parse(failedAssert.stdout.trim())
  assert.equal(failedPayload.ok, false)
  assert.equal(failedPayload.timedOut, true)
  assert.equal(failedPayload.failed[0].type, 'label')
  assert.deepEqual(failedPayload.diff[0], { predicate: 'label', expected: 'Missing', actual: 'absent' })
  assert.deepEqual(failedPayload.observed.labels, ['Continue', 'Cancel'])
  const mcpAssertFail = await mcpRaw('sim_assert', { label: 'Missing', timeout: 100 })
  assert.equal(mcpAssertFail.isError, true)
  assert.equal(mcpAssertFail.json.ok, false)
  assert.equal(mcpAssertFail.json.diff[0].predicate, 'label')

  // 3. extended wait --label / --absent predicates and timeout exit code 2
  inspection = { text: ['Loading'], controls: [] }
  setTimeout(() => {
    inspection = { text: ['Loaded'], controls: [{ label: 'Done', role: 'button', x: 10, y: 10, width: 200, height: 120 }] }
  }, 120)
  const waited = await cli('wait', '--absent', 'Loading', '--label', 'Done', '--text', 'Loaded', '--timeout', '2000')
  assert.equal(waited.app, 'demo-app')
  assert.equal(waited.runtime, 'ios')
  inspection = { text: ['Loading'], controls: [] }
  const waitTimeout = await cliRaw('wait', '--label', 'Never', '--timeout', '150')
  assert.equal(waitTimeout.code, 2)
  assert.match(waitTimeout.stderr, /Wait timed out/)

  // 4. batch / sim_batch ordered macros with per-step latency and stopOnError
  const batch = await cli('batch', JSON.stringify([
    { command: 'status' },
    { command: 'clipboard', args: { action: 'set', text: 'batch-note' } },
    { command: 'clipboard', args: { action: 'get' } },
  ]))
  assert.equal(batch.ok, true)
  assert.equal(batch.completed, 3)
  assert.equal(batch.steps.length, 3)
  assert.ok(batch.steps.every(step => step.ok && typeof step.latencyMs === 'number' && step.latencyMs >= 0))
  assert.equal(batch.steps[0].result.app, 'demo-app')
  assert.equal(batch.steps[2].result.text, 'batch-note')

  const batchContinue = await mcpRaw('sim_batch', {
    stopOnError: false,
    steps: [
      { command: 'assert', args: { label: 'NoSuch', timeout: 100 } },
      { command: 'status' },
    ],
  })
  assert.equal(batchContinue.isError, true)
  assert.equal(batchContinue.json.ok, false)
  assert.equal(batchContinue.json.completed, 2)
  assert.equal(batchContinue.json.stopped, false)
  assert.equal(batchContinue.json.steps[0].ok, false)
  assert.match(batchContinue.json.steps[0].error, /Assertion/)
  assert.equal(batchContinue.json.steps[1].ok, true)
  assert.equal(batchContinue.json.steps[1].result.app, 'demo-app')

  const batchStop = await cliRaw('batch', JSON.stringify([
    { command: 'assert', args: { label: 'NoSuch', timeout: 100 } },
    { command: 'status' },
  ]))
  assert.equal(batchStop.code, 2)
  const batchStopPayload = JSON.parse(batchStop.stdout.trim())
  assert.equal(batchStopPayload.ok, false)
  assert.equal(batchStopPayload.completed, 1)
  assert.equal(batchStopPayload.stopped, true)

  // 5. screenshot --compare and --diff-out
  const baselineOut = await cli('screenshot', 'baseline.png', '--max-width', '64')
  assert.ok(baselineOut.path.endsWith('baseline.png'))
  const baselineBytes = await readFile(baselineOut.path)
  const baselineImage = decodePng(baselineBytes)
  const mutated = new Uint8Array(baselineImage.data)
  for (const [dx, dy] of [[3, 4], [4, 4], [3, 5], [4, 5]]) {
    const index = (dy * baselineImage.width + dx) * 4
    mutated[index] = 240
    mutated[index + 1] = 10
    mutated[index + 2] = 10
    mutated[index + 3] = 255
  }
  const mutatedPath = join(cwd, 'baseline-changed.png')
  await writeFile(mutatedPath, encodePng({ width: baselineImage.width, height: baselineImage.height, data: mutated }))
  const identical = await cli('screenshot', 'same.png', '--max-width', '64', '--compare', 'baseline.png')
  assert.equal(identical.compare.match, true)
  assert.equal(identical.compare.diffPixels, 0)
  assert.equal(identical.compare.changedBBox, null)
  const compared = await cli('screenshot', 'changed.png', '--max-width', '64', '--compare', 'baseline-changed.png', '--diff-out', 'diff.png')
  assert.equal(compared.compare.match, false)
  assert.equal(compared.compare.diffPixels, 4)
  assert.equal(compared.compare.dimensionMismatch, false)
  assert.deepEqual(compared.compare.changedBBox, { x: 3, y: 4, width: 2, height: 2 })
  assert.ok(compared.compare.diffPercentage > 0)
  assert.ok(compared.compare.diffPath.endsWith('diff.png'))
  assert.equal(compared.diffPixels, 4)
  const diffPng = decodePng(await readFile(compared.compare.diffPath))
  const diffIndex = (4 * diffPng.width + 3) * 4
  assert.deepEqual(Array.from(diffPng.data.slice(diffIndex, diffIndex + 4)), [255, 48, 48, 255])
  const mcpShot = await mcp('sim_screenshot', { maxWidth: 64, compare: 'baseline-changed.png', diffOut: 'mcp-diff.png' })
  assert.equal(mcpShot.json.compare.diffPixels, 4)
  assert.equal(mcpShot.json.compare.changedBBox.width, 2)
  assert.ok(mcpShot.image?.mimeType === 'image/png')
  assert.equal((await readFile(join(cwd, 'mcp-diff.png'))).subarray(0, 8).toString('hex'), '89504e470d0a1a0a')

  // 6. audit / sim_accessibility_audit
  const minPixels = 44 * display.scale
  const large = Math.ceil(minPixels + 30)
  inspection = {
    text: ['Audit'],
    controls: [
      { label: '', role: 'button', x: 10, y: 10, width: large, height: large },
      { label: 'Small', role: 'button', x: 10, y: 400, width: 20, height: 20 },
      { label: 'A', role: 'button', x: 300, y: 400, width: large, height: large },
      { label: 'B', role: 'button', x: 340, y: 420, width: large, height: large },
      { label: 'Off', role: 'button', x: display.px + 100, y: display.py + 100, width: large, height: large },
    ],
  }
  const audit = await cli('audit')
  assert.equal(audit.platform, 'ios')
  assert.equal(audit.minTouchTarget.unit, 'pt')
  assert.equal(audit.minTouchTarget.value, 44)
  assert.ok(Math.abs(audit.minTouchTarget.pixels - minPixels) < 0.1)
  assert.equal(audit.ok, false)
  assert.equal(audit.summary.missingLabels, 1)
  assert.ok(audit.summary.undersized >= 1)
  assert.ok(audit.summary.overlaps >= 1)
  assert.ok(audit.summary.offscreen >= 1)
  const issueTypes = new Set(audit.issues.map(issue => issue.type))
  for (const type of ['missing-label', 'undersized', 'overlap', 'offscreen']) assert.ok(issueTypes.has(type), type)
  const mcpAudit = await mcp('sim_accessibility_audit')
  assert.equal(mcpAudit.json.summary.missingLabels, 1)
  assert.equal(mcpAudit.json.issues.length, audit.issues.length)

  // 7. network_mock add / list / clear and regex validation
  const mockAdd = await cli(
    'network_mock', 'add', '--url', 'https://api.example.test/v1', '--match-mode', 'substring',
    '--status', '201', '--headers', '{"x-mock":"yes"}', '--body', '{"ok":true}', '--delay-ms', '25', '--id', 'rule-1',
  )
  assert.equal(mockAdd.ok, true)
  assert.equal(mockAdd.rule.id, 'rule-1')
  assert.equal(mockAdd.rule.status, 201)
  assert.deepEqual(mockAdd.rule.headers, { 'x-mock': 'yes' })
  assert.equal(mockAdd.rule.body, '{"ok":true}')
  assert.equal(mockAdd.rule.delayMs, 25)
  assert.equal(mockAdd.count, 1)
  const mockRegex = await cli('network_mock', 'add', '--url', '^https://regex\\.test/', '--match-mode', 'regex', '--id', 'rule-re', '--status', '204')
  assert.equal(mockRegex.count, 2)
  const badRegex = await cliRaw('network_mock', 'add', '--url', '[', '--match-mode', 'regex')
  assert.equal(badRegex.code, 1)
  assert.match(badRegex.stderr, /not a valid regular expression/)
  const listed = await mcp('sim_network_mock', { action: 'list' })
  assert.equal(listed.json.count, 2)
  assert.deepEqual(listed.json.rules.map(rule => rule.id), ['rule-1', 'rule-re'])
  const clearedOne = await mcp('sim_network_mock', { action: 'clear', id: 'rule-1' })
  assert.equal(clearedOne.json.removed, 1)
  assert.equal(clearedOne.json.count, 1)
  const clearedAll = await mcp('sim_network_mock', { action: 'clear' })
  assert.equal(clearedAll.json.count, 0)
  assert.equal(clearedAll.json.removed, 1)

  // 8. location preset + GPX route playback and stop
  const location = await cli('location', '--route', 'walk', '--speed', '2')
  assert.equal(location.ok, true)
  assert.equal(location.action, 'start')
  assert.equal(location.route, 'walk')
  assert.equal(location.source, 'preset')
  assert.equal(location.loop, true)
  assert.equal(location.points, 5)
  assert.equal(location.speed, 2)
  assert.equal(location.active, true)
  assert.ok(Math.abs(location.position.latitude - 37.7955) < 0.001)
  assert.ok(Math.abs(services.location.latitude - location.position.latitude) < 0.05)
  const stopped = await cli('location', '--stop')
  assert.equal(stopped.stopped, true)
  assert.equal(stopped.active, false)
  assert.equal(stopped.route, 'walk')
  assert.ok(stopped.position)
  const idleStop = await cli('location', '--stop')
  assert.equal(idleStop.stopped, false)

  await writeFile(join(cwd, 'route.gpx'), `<?xml version="1.0"?>
<gpx version="1.1"><trk><trkseg>
<trkpt lat="37.1000" lon="-122.1000"/>
<trkpt lat="37.1010" lon="-122.1000"/>
<trkpt lat="37.1010" lon="-122.0990"/>
</trkseg></trk></gpx>`)
  const gpx = await cli('location', '--route', 'route.gpx', '--speed', '10')
  assert.equal(gpx.source, 'gpx')
  assert.equal(gpx.points, 3)
  assert.equal(gpx.loop, false)
  assert.ok(gpx.durationMs > 1000)
  const gpxStop = await mcp('sim_location', { stop: true })
  assert.equal(gpxStop.json.stopped, true)
  assert.equal(gpxStop.json.route, 'route.gpx')
  const preset = await mcp('sim_location', { route: 'city-loop', speed: 4 })
  assert.equal(preset.json.source, 'preset')
  assert.equal(preset.json.route, 'city-loop')
  assert.equal(preset.json.points, 4)
  assert.equal((await mcp('sim_location', { stop: true })).json.stopped, true)

  // 9. MCP read resources expose live sessions, devices and active tree
  inspection = {
    text: ['Resource screen'],
    controls: [
      { label: 'Panel', role: 'group', x: 0, y: 0, width: 600, height: 400 },
      { label: 'Continue', role: 'button', x: 10, y: 10, width: 200, height: 200 },
    ],
  }
  const { resources } = await mcpClient.listResources()
  const uris = resources.map(resource => resource.uri).sort()
  assert.deepEqual(uris, ['web-sim://active/tree', 'web-sim://devices', 'web-sim://sessions'])
  const sessionsResource = await mcpClient.readResource({ uri: 'web-sim://sessions' })
  const sessionsJson = JSON.parse(sessionsResource.contents[0].text)
  assert.ok(Array.isArray(sessionsJson))
  assert.equal(sessionsJson[0].session, sessionId)
  assert.equal(sessionsJson[0].app, 'demo-app')
  const devicesResource = await mcpClient.readResource({ uri: 'web-sim://devices' })
  const devicesJson = JSON.parse(devicesResource.contents[0].text)
  assert.ok(Array.isArray(devicesJson))
  assert.ok(devicesJson.some(item => item.id === 'iphone-18-pro'))
  const treeResource = await mcpClient.readResource({ uri: 'web-sim://active/tree' })
  const treeJson = JSON.parse(treeResource.contents[0].text)
  assert.equal(treeJson.session, sessionId)
  assert.match(treeJson.tree, /viewport/)
  assert.match(treeJson.tree, /button "Continue"/)
  assert.ok(Array.isArray(treeJson.diagnostics))

  // 10. CLI exit codes and shell completions
  for (const shell of ['bash', 'zsh', 'fish']) {
    const { stdout } = await execFileAsync(process.execPath, [resolve('agent/cli.mjs'), 'completion', shell], { env: procEnv, cwd })
    assert.match(stdout, /web-sim/)
    assert.match(stdout, /sessions/)
    assert.match(stdout, /network_mock/)
    if (shell === 'bash') assert.match(stdout, /complete -F/)
    if (shell === 'zsh') assert.match(stdout, /^#compdef web-sim/)
    if (shell === 'fish') assert.match(stdout, /complete -c web-sim/)
  }
  const badShell = await cliRaw('completion', 'powershell')
  assert.equal(badShell.code, 1)
  assert.match(badShell.stderr, /Unsupported shell/)
  const unknown = await cliRaw('not_a_command')
  assert.equal(unknown.code, 1)
  const help = await execFileAsync(process.execPath, [resolve('agent/cli.mjs'), 'help'], { env: procEnv, cwd })
  assert.match(help.stdout, /completion bash\|zsh\|fish/)
  assert.match(help.stdout, /assert /)
  assert.match(help.stdout, /network_mock action/)
})
