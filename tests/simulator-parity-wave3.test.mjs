import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { runInNewContext } from 'node:vm'
import 'fake-indexeddb/auto'
import { build, buildSync } from 'esbuild'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { listenControl } from '../runtime/control.mjs'
import { byId, metrics } from '../runtime/devices.mjs'
import { imageFromData } from '../runtime/ios/image-codecs.mjs'
import {
  cliArguments,
  cliConfig,
  cliHelp,
  cliInvocation,
  commands,
  parseCommand,
} from '../agent/protocol.mjs'
import {
  SNAPSHOT_FORMAT,
  SNAPSHOT_VERSION,
  exportStateSnapshot,
  importStateSnapshot,
  openAppStorage,
  validateStateSnapshot,
} from '../web/storage.mjs'

const wave3Bundle = buildSync({
  stdin: {
    contents: `
      export {
        Services,
        LOCATION_ROUTES,
        haversineDistanceMeters,
        computeBearingDegrees,
        interpolateRoutePosition,
      } from './web/services'
      export { Phone, SimulatorControls } from './web/system'
      export {
        SAMPLE_PHOTOS,
        filePrompt,
        generateSampleImage,
        hasActivePicker,
        getActivePickerInfo,
        respondToActivePicker,
      } from './web/file-picker'
      export {
        startRecording,
        stopRecordingAsync,
        getRecordingStatus,
        isRecording,
      } from './web/capture'
      export { control } from './web/control'
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'iife',
  globalName: 'wave3',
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
  const intervals = new Map()
  let nextTimer = 1
  const winListeners = new Map()
  const makeEl = tag => {
    const attrs = new Map()
    const classes = new Set()
    const listeners = new Map()
    const style = new Proxy({}, {
      get: (o, k) => (k === 'setProperty' ? (n, v) => { o[n] = String(v) } : o[k] ?? ''),
      set: (o, k, v) => { o[k] = String(v); return true },
    })
    const ctx = new Proxy({
      fillStyle: '',
      strokeStyle: '',
      font: '',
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
      open: false,
      isConnected: true,
      width: 0,
      height: 0,
      style,
      dataset: {},
      children: [],
      files: [],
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
      showModal() { this.open = true },
      close() { this.open = false },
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
            if (sel.startsWith('[data-sample=')) {
              const want = sel.slice('[data-sample='.length, -1).replace(/^["']|["']$/g, '')
              if (c.getAttribute?.('data-sample') === want) return c
            }
            if (c.tagName === sel.toUpperCase()) return c
            const hit = walk(c)
            if (hit) return hit
          }
          return null
        }
        return walk(this)
      },
      querySelectorAll(sel) {
        const hits = []
        const walk = node => {
          for (const c of node.children || []) {
            if (!c || typeof c !== 'object') continue
            if (sel.startsWith('.') && c.classList?.contains(sel.slice(1))) hits.push(c)
            else if (c.tagName === sel.toUpperCase()) hits.push(c)
            walk(c)
          }
        }
        walk(this)
        return hits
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
      captureStream: () => ({ getTracks: () => [{ stop() {} }] }),
      focus() { doc.activeElement = this },
      blur() { if (doc.activeElement === this) doc.activeElement = null },
      remove() {
        this.isConnected = false
        if (this.parentNode?.children) {
          const idx = this.parentNode.children.indexOf(this)
          if (idx >= 0) this.parentNode.children.splice(idx, 1)
        }
      },
    }
    return el
  }
  const body = makeEl('body')
  const recordBtn = makeEl('button')
  recordBtn.id = 'record'
  const toastEl = makeEl('div')
  toastEl.id = 'toast'
  const doc = {
    hidden: false,
    activeElement: null,
    body,
    getElementById: id => (id === 'record' ? recordBtn : id === 'toast' ? toastEl : null),
    createElement: makeEl,
    createElementNS: (_ns, tag) => makeEl(tag),
    createTextNode: textContent => ({ textContent, remove() {} }),
    addEventListener() {},
    removeEventListener() {},
  }
  const setTimeoutMock = (fn, ms) => {
    const id = nextTimer++
    timers.set(id, { fn, ms })
    return id
  }
  const clearTimeoutMock = id => { timers.delete(id) }
  const setIntervalMock = (fn, ms) => {
    const id = nextTimer++
    intervals.set(id, { fn, ms })
    return id
  }
  const clearIntervalMock = id => { intervals.delete(id) }
  const sessionStorage = makeStorage()
  const recorders = []
  class MockMediaRecorder {
    static isTypeSupported(mime) { return mime.includes('webm') }
    constructor(stream, opts) {
      this.stream = stream
      this.mimeType = opts?.mimeType || 'video/webm;codecs=vp8'
      this.state = 'inactive'
      recorders.push(this)
    }
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      this.ondataavailable?.({ data: new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02])], { type: this.mimeType }) })
      this.onstop?.()
    }
  }
  const win = {
    MediaRecorder: MockMediaRecorder,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set())
      winListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn) },
    setTimeout: setTimeoutMock,
    clearTimeout: clearTimeoutMock,
    setInterval: setIntervalMock,
    clearInterval: clearIntervalMock,
    dispatchEvent() {},
  }
  const ctx = {
    document: doc,
    window: win,
    MediaRecorder: MockMediaRecorder,
    Blob,
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL() {} },
    sessionStorage,
    crypto,
    atob,
    btoa,
    performance: { now: () => 100 },
    queueMicrotask,
    setTimeout: setTimeoutMock,
    clearTimeout: clearTimeoutMock,
    setInterval: setIntervalMock,
    clearInterval: clearIntervalMock,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    Image: class {},
    Path2D: class {},
    XMLSerializer: class { serializeToString() { return '<svg/>' } },
  }
  runInNewContext(wave3Bundle, ctx)
  return { ...ctx.wave3, makeEl, doc, win, timers, intervals, sessionStorage, recorders }
}

test('picker_respond and record protocol parsing, CLI formatting, file I/O, and MCP registration', async t => {
  assert.ok(Object.hasOwn(commands, 'picker_respond'))
  assert.ok(Object.hasOwn(commands, 'record'))

  // picker_respond validation
  assert.deepEqual(parseCommand('picker_respond', { sample: 'sunset' }), { sample: 'sunset' })
  assert.deepEqual(parseCommand('picker_respond', { sample: 'qr' }), { sample: 'qr' })
  assert.deepEqual(parseCommand('picker_respond', { file: '/tmp/sample.png' }), { file: '/tmp/sample.png' })
  assert.deepEqual(parseCommand('picker_respond', { cancel: true }), { cancel: true })
  assert.throws(() => parseCommand('picker_respond', {}), /exactly one of sample, file, or cancel/)
  assert.throws(() => parseCommand('picker_respond', { sample: 'sunset', cancel: true }), /exactly one/)
  assert.throws(() => parseCommand('picker_respond', { sample: 'unknown' }))

  // record validation
  assert.deepEqual(parseCommand('record', { action: 'start' }), { action: 'start' })
  assert.deepEqual(parseCommand('record', { action: 'stop' }), { action: 'stop' })
  assert.deepEqual(parseCommand('record', { action: 'status' }), { action: 'status' })
  assert.throws(() => parseCommand('record', { action: 'pause' }))
  assert.throws(() => parseCommand('record', {}))

  // configure accessibility & route validation
  assert.deepEqual(parseCommand('configure', {
    settings: { boldText: true, increaseContrast: true, reduceTransparency: true, route: 'walk-sf' },
  }), {
    settings: { boldText: true, increaseContrast: true, reduceTransparency: true, route: 'walk-sf' },
  })
  assert.throws(() => parseCommand('configure', { settings: { route: 'teleport' } }))

  // CLI argument parsing & help
  const { flags } = cliConfig()
  assert.equal(cliInvocation('picker_respond', false, 1), 'command')
  assert.equal(cliInvocation('picker_respond', false, 2), 'unexpected')
  assert.equal(cliInvocation('record', false, 1), 'command')
  assert.equal(cliInvocation('record', false, 2), 'unexpected')
  assert.deepEqual(cliArguments('picker_respond', ['receipt'], {}, flags, 'tab1'), { sample: 'receipt', session: 'tab1' })
  assert.deepEqual(cliArguments('picker_respond', [], { cancel: true }, flags, 'tab1'), { cancel: true, session: 'tab1' })
  assert.deepEqual(cliArguments('record', ['start'], {}, flags, 'tab1'), { action: 'start', session: 'tab1' })
  assert.match(cliHelp('picker_respond'), /picker_respond/)
  assert.match(cliHelp('record'), /record/)

  // Live CLI & MCP round-trip over isolated private control socket
  const cwd = await mkdtemp(join(tmpdir(), 'web-sim-wave3-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const sampleFile = join(cwd, 'note.txt')
  await writeFile(sampleFile, 'hello picker fixture')

  const token = process.pid * 100000 + (Date.now() % 100000) + 37
  const env = { ...process.env, PORT: String(token), WEB_SIM_SESSION: 'wave3-tab' }
  const received = []
  const fakeVideoBase64 = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0xde, 0xad, 0xbe, 0xef]).toString('base64')
  const local = await listenControl(token, async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const { name, args } = JSON.parse(raw)
    received.push({ name, args })
    if (name === 'record' && args.action === 'stop') {
      res.end(JSON.stringify({
        result: {
          ok: true, recording: false, size: 8, bytes: 8,
          mimeType: 'video/webm;codecs=vp8', durationMs: 1200,
          filename: 'clip.webm', dataBase64: fakeVideoBase64,
        },
      }))
      return
    }
    res.end(JSON.stringify({ result: { ok: true, echoed: name } }))
  })
  t.after(() => { local.close(); local.closeAllConnections() })

  const cli = async (...args) => {
    const { stdout } = await promisify(execFile)(process.execPath, [resolve('agent/cli.mjs'), ...args, '--json'], { env, cwd })
    return JSON.parse(stdout.trim())
  }

  // CLI picker_respond --file reads file and sends inline base64 + mimeType
  await cli('picker_respond', '--file', sampleFile)
  assert.equal(received.at(-1).name, 'picker_respond')
  assert.equal(received.at(-1).args.fileName, 'note.txt')
  assert.equal(received.at(-1).args.mimeType, 'text/plain')
  assert.equal(Buffer.from(received.at(-1).args.dataBase64, 'base64').toString('utf8'), 'hello picker fixture')

  // CLI record stop --out writes recording file and strips dataBase64 from stdout
  const outPath = join(cwd, 'out/test-recording.webm')
  const stopRes = await cli('record', 'stop', '--out', outPath)
  assert.equal(stopRes.path, outPath)
  assert.equal(stopRes.dataBase64, undefined)
  assert.equal((await readFile(outPath)).toString('base64'), fakeVideoBase64)

  // MCP server exposes sim_picker_respond & sim_record and dispatches cleanly
  const client = new Client({ name: 'wave3-mcp-test', version: '1' })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [resolve('agent/mcp.mjs')], env, cwd }))
  t.after(() => client.close())
  const { tools } = await client.listTools()
  const pickerTool = tools.find(tool => tool.name === 'sim_picker_respond')
  const recordTool = tools.find(tool => tool.name === 'sim_record')
  assert.ok(pickerTool, 'MCP must expose sim_picker_respond')
  assert.ok(recordTool, 'MCP must expose sim_record')
  assert.deepEqual(pickerTool.inputSchema.properties.sample.enum, ['sunset', 'receipt', 'qr', 'diagram', 'portrait'])
  assert.deepEqual(recordTool.inputSchema.properties.action.enum, ['start', 'stop', 'status'])

  const mcpPicker = await client.callTool({ name: 'sim_picker_respond', arguments: { sample: 'diagram' } })
  assert.equal(mcpPicker.isError, undefined)
  assert.equal(received.at(-1).name, 'picker_respond')
  assert.equal(received.at(-1).args.sample, 'diagram')

  const mcpRecordStop = await client.callTool({ name: 'sim_record', arguments: { action: 'stop' } })
  assert.equal(mcpRecordStop.isError, undefined)
  const mcpRecordPayload = JSON.parse(mcpRecordStop.content[0].text)
  assert.equal(mcpRecordPayload.size, 8)
  assert.equal(mcpRecordPayload.hasData, true)
  assert.equal(mcpRecordPayload.dataBase64, undefined)
})

test('web/file-picker.ts generates valid procedural PNGs for all 5 presets and supports UI & automated picker_respond', async () => {
  const env = makeMockEnv()
  assert.deepEqual(Array.from(env.SAMPLE_PHOTOS, s => s.id), ['sunset', 'receipt', 'qr', 'diagram', 'portrait'])

  // 1. All 5 procedural samples produce valid, decodable, distinct PNG binaries
  const seenBuffers = new Set()
  for (const spec of env.SAMPLE_PHOTOS) {
    const sample = await env.generateSampleImage(spec.id)
    assert.equal(sample.name, spec.filename)
    assert.equal(sample.type, 'image/png')
    assert.ok(sample.bytes instanceof Uint8Array || sample.bytes.byteLength > 0)
    const raw = new Uint8Array(sample.bytes)
    assert.deepEqual([...raw.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], `PNG magic for ${spec.id}`)
    const decoded = imageFromData(raw)
    assert.ok(decoded && decoded.width > 0 && decoded.height > 0, `Decodable PNG for ${spec.id}`)
    seenBuffers.add(Buffer.from(raw).toString('base64'))
  }
  assert.equal(seenBuffers.size, 5, 'Each sample preset must generate distinct image bytes')

  // 2. filePrompt renders both computer file input and 5 Simulated Camera / Sample Photos cards
  let uiReply = null
  const dialog = env.filePrompt('Photos Demo', { id: 1, kind: 'photo', accept: ['image/*'], multiple: true, limit: 3 }, files => {
    uiReply = files
  })
  assert.equal(env.hasActivePicker(), true)
  assert.equal(env.getActivePickerInfo().app, 'Photos Demo')
  const fileInput = dialog.querySelector('input')
  assert.ok(fileInput && fileInput.type === 'file', 'Picker must offer computer file input')
  const sampleButtons = dialog.querySelectorAll('.guest-file-sample')
  assert.equal(sampleButtons.length, 5, 'Picker must render all 5 simulated sample cards')

  // Click two sample cards and click Open
  const sunsetBtn = dialog.querySelector('[data-sample=sunset]')
  const qrBtn = dialog.querySelector('[data-sample=qr]')
  sunsetBtn.onclick()
  qrBtn.onclick()
  assert.equal(sunsetBtn.getAttribute('aria-pressed'), 'true')
  assert.equal(qrBtn.getAttribute('aria-pressed'), 'true')
  const openBtn = dialog.querySelectorAll('button').find(b => b.textContent === 'Open')
  assert.ok(openBtn && !openBtn.disabled)
  await openBtn.onclick()
  assert.equal(env.hasActivePicker(), false)
  assert.equal(uiReply.length, 2)
  assert.deepEqual(Array.from(uiReply, f => f.name), ['sunset-landscape.png', 'qr-test-card.png'])

  // 3. Automated respondToActivePicker: sample, cancel, and error when none open
  await assert.rejects(() => env.respondToActivePicker({ sample: 'portrait' }), /No active file or photo picker/)

  let autoReply = null
  env.filePrompt('Camera Demo', { id: 2, kind: 'photo', accept: ['image/*'], multiple: false, limit: 1 }, files => {
    autoReply = files
  })
  const autoRes = await env.respondToActivePicker({ sample: 'receipt' })
  assert.equal(autoRes.ok, true)
  assert.equal(autoRes.cancelled, false)
  assert.equal(autoRes.sample, 'receipt')
  assert.equal(autoRes.count, 1)
  assert.equal(autoReply.length, 1)
  assert.equal(autoReply[0].name, 'document-receipt.png')
  assert.equal(env.hasActivePicker(), false)

  // Cancel via respondToActivePicker
  let cancelReply = null
  env.filePrompt('Docs Demo', { id: 3, kind: 'file', accept: ['*/*'], multiple: false, limit: 1 }, files => {
    cancelReply = files
  })
  const cancelRes = await env.respondToActivePicker({ cancel: true })
  assert.equal(cancelRes.ok, true)
  assert.equal(cancelRes.cancelled, true)
  assert.deepEqual([...cancelReply], [])
  assert.equal(env.hasActivePicker(), false)
})

test('GPX / route playback interpolates coordinates, bearing, speed, emits location events, and stops cleanly', () => {
  const env = makeMockEnv()
  const services = new env.Services(makeStorage())

  // Pure interpolation checks for all presets
  for (const id of ['walk-sf', 'bike-nyc', 'drive-tokyo', 'freeway']) {
    const spec = env.LOCATION_ROUTES[id]
    assert.ok(spec.waypoints.length >= 4, `${id} has waypoint loop`)
    const p0 = env.interpolateRoutePosition(id, 0)
    const p1 = env.interpolateRoutePosition(id, 10_000)
    const p2 = env.interpolateRoutePosition(id, 25_000)
    assert.equal(p0.route, id)
    assert.equal(p0.speed, spec.speedMps)
    assert.ok(p0.bearing >= 0 && p0.bearing < 360, `valid bearing for ${id}`)
    const dist01 = env.haversineDistanceMeters(p0, p1)
    assert.ok(dist01 > 0, `${id} moves between t=0 and t=10s (moved ${dist01}m)`)
    assert.notDeepEqual([p1.latitude, p1.longitude], [p2.latitude, p2.longitude])
    // Bearing between waypoint 0 and 1 matches p0.bearing
    const expectedBrng = env.computeBearingDegrees(spec.waypoints[0], spec.waypoints[1])
    assert.equal(p0.bearing, expectedBrng)
  }

  // Services route playback emits 'location' events on start and on ticks, and cleans up on 'off' and dispose
  const receivedEvents = []
  const receivedCallback = []
  const unsub = services.on('location', loc => receivedEvents.push(loc))
  services.onLocation = loc => receivedCallback.push(loc)

  assert.equal(services.route, 'off')
  services.configure({ route: 'walk-sf' })
  assert.equal(services.route, 'walk-sf')
  assert.equal(services.state.hardware.route, 'walk-sf')
  assert.equal(env.intervals.size, 1, 'Route playback starts one interval timer')
  assert.equal(receivedEvents.length, 1)
  assert.equal(receivedCallback.length, 1)
  assert.equal(receivedEvents[0].route, 'walk-sf')
  assert.equal(receivedEvents[0].speed, 1.4)

  // Deterministic step along route
  const moved = services.stepRoute(15_000)
  assert.equal(receivedEvents.length, 2)
  assert.ok(env.haversineDistanceMeters(receivedEvents[0], moved) > 10)
  assert.equal(services.state.hardware.latitude, moved.latitude)
  assert.equal(services.state.hardware.longitude, moved.longitude)

  // Clean stop via 'off'
  services.setRoute('off')
  assert.equal(services.route, 'off')
  assert.equal(env.intervals.size, 0, 'Route timer cleared on off')
  assert.equal(services.stepRoute(30_000), null)

  // Start another route and verify dispose() stops it cleanly
  services.setRoute('drive-tokyo')
  assert.equal(env.intervals.size, 1)
  services.dispose()
  assert.equal(services.route, 'off')
  assert.equal(env.intervals.size, 0, 'Route timer cleared on dispose')
  unsub()
})

test('web/storage.mjs state snapshot export/import round-trip and corruption rejection', async () => {
  const app = { bundle: 'com.websim.snapshot.test', revision: 'c'.repeat(64) }
  const profileA = crypto.randomUUID()
  const profileB = crypto.randomUUID()

  const storeA = await openAppStorage(profileA, app)
  const payload = {
    preferences: [
      ['theme', 'dark'],
      ['nested', { big: 2n ** 62n, negZero: -0, nan: NaN, date: new Date(1700000000000), undef: undefined }],
      ['map', new Map([['k', new Uint8Array([9, 8, 7])]])],
    ],
    files: [['/docs/readme.bin', new Uint8Array([1, 2, 3, 4]).buffer]],
    keychain: [['session', new Uint8Array([42, 43, 44])]],
    cookies: { cookies: [{ name: 'sid', value: 'demo' }] },
  }
  await storeA.save(payload)

  const snapshot = await exportStateSnapshot(profileA, app)
  assert.equal(snapshot.format, SNAPSHOT_FORMAT)
  assert.equal(snapshot.version, SNAPSHOT_VERSION)
  assert.equal(snapshot.app.bundle, app.bundle)
  assert.match(snapshot.sha256, /^[0-9a-f]{64}$/)
  assert.deepEqual(Object.keys(snapshot.fields).sort(), ['cookies', 'files', 'keychain', 'preferences'])

  // Round-trip through JSON into a completely separate profile
  const jsonText = JSON.stringify(snapshot)
  const imported = await importStateSnapshot(profileB, app, jsonText)
  assert.equal(imported.ok, true)
  assert.equal(imported.fieldCount, 4)

  const storeB = await openAppStorage(profileB, app)
  const loaded = await storeB.load(['preferences', 'files', 'keychain', 'cookies'])
  assert.deepEqual(loaded, payload)

  // Corruption & integrity rejection checks (must NOT overwrite existing storeB data)
  await assert.rejects(() => validateStateSnapshot('not valid json {'), /Invalid state snapshot JSON/)
  await assert.rejects(() => validateStateSnapshot({ ...snapshot, format: 'other' }), /Unsupported state snapshot format/)
  await assert.rejects(() => validateStateSnapshot({ ...snapshot, version: 99 }), /Unsupported state snapshot version/)
  await assert.rejects(() => validateStateSnapshot({ ...snapshot, sha256: 'deadbeef' }), /SHA-256/)

  // Tampered field fails SHA-256 integrity check
  const tampered = structuredClone(snapshot)
  tampered.fields.preferences = Buffer.from('tampered').toString('base64')
  await assert.rejects(() => storeB.importSnapshot(tampered), /integrity check failed/i)

  // Bundle mismatch rejected unless force:true
  const otherApp = { bundle: 'com.websim.other', revision: 'd'.repeat(64) }
  await assert.rejects(() => importStateSnapshot(profileB, otherApp, snapshot), /does not match target app/)
  const forced = await importStateSnapshot(profileB, otherApp, snapshot, { force: true })
  assert.equal(forced.ok, true)

  // Malformed binary payload with recomputed SHA-256 still rejected atomically before mutation
  const badBytes = Buffer.from([1, 2, 3]).toString('base64')
  const canonicalBad = JSON.stringify({
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    app: { bundle: app.bundle, revision: app.revision },
    fields: { preferences: badBytes },
  })
  const digestBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalBad))
  const badSha = Array.from(new Uint8Array(digestBuf), b => b.toString(16).padStart(2, '0')).join('')
  await assert.rejects(() => storeB.importSnapshot({
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    app: { bundle: app.bundle, revision: app.revision },
    fields: { preferences: badBytes },
    sha256: badSha,
  }), /Invalid guest storage header/)

  // Verify storeB data survived all rejected imports intact
  assert.deepEqual(await storeB.load(['preferences', 'files', 'keychain', 'cookies']), payload)
})

test('Accessibility fields (boldText, increaseContrast, reduceTransparency), SimulatorControls, and control.ts record/picker bridge', async () => {
  const env = makeMockEnv()
  const storage = makeStorage()
  const services = new env.Services(storage)

  // Defaults are false
  assert.equal(services.state.hardware.boldText, false)
  assert.equal(services.state.hardware.increaseContrast, false)
  assert.equal(services.state.hardware.reduceTransparency, false)

  // Configure & describe & persistence round-trip
  services.configure({ boldText: true, increaseContrast: true, reduceTransparency: true })
  assert.equal(services.state.hardware.boldText, true)
  assert.equal(services.state.hardware.increaseContrast, true)
  assert.equal(services.state.hardware.reduceTransparency, true)
  const desc = services.describe('demo.app')
  assert.equal(desc.boldText, true)
  assert.equal(desc.increaseContrast, true)
  assert.equal(desc.reduceTransparency, true)

  const restored = new env.Services(storage)
  assert.equal(restored.state.hardware.boldText, true)
  assert.equal(restored.state.hardware.increaseContrast, true)
  assert.equal(restored.state.hardware.reduceTransparency, true)

  // SimulatorControls exposes checkboxes, route selector, and snapshot buttons
  const mount = env.makeEl('div')
  let exportedCount = 0
  let importedCount = 0
  const routesChosen = []
  const controls = new env.SimulatorControls(mount, {
    services,
    getDevice: () => byId.get('iphone-15'),
    getApp: () => ({ id: 'demo', title: 'Demo' }),
    biometricKind: () => 'faceId',
    onScreenshot() {},
    onShake() {},
    onToggleKeyboard() {},
    isKeyboardVisible: () => false,
    onBiometrics: m => services.authenticateBiometrics(m),
    onRoute: r => { routesChosen.push(r); services.setRoute(r) },
    onExportSnapshot: () => { exportedCount++ },
    onImportSnapshot: () => { importedCount++ },
  })
  const boldBox = controls.root.querySelector('#sim-bold-text')
  const contrastBox = controls.root.querySelector('#sim-increase-contrast')
  const transpBox = controls.root.querySelector('#sim-reduce-transparency')
  const routeSelect = controls.root.querySelector('#sim-location-route')
  const exportBtn = controls.root.querySelector('#sim-export-snapshot')
  const importBtn = controls.root.querySelector('#sim-import-snapshot')

  assert.ok(boldBox && contrastBox && transpBox, 'Accessibility checkboxes mounted')
  assert.equal(boldBox.checked, true)
  assert.equal(contrastBox.checked, true)
  assert.equal(transpBox.checked, true)
  boldBox.checked = false
  boldBox.onchange()
  assert.equal(services.state.hardware.boldText, false)

  assert.ok(routeSelect, 'Location route selector mounted')
  routeSelect.value = 'bike-nyc'
  routeSelect.onchange()
  assert.deepEqual(routesChosen, ['bike-nyc'])
  assert.equal(services.route, 'bike-nyc')
  services.dispose()

  assert.ok(exportBtn && importBtn, 'Snapshot buttons mounted')
  exportBtn.onclick()
  importBtn.onclick()
  assert.equal(exportedCount, 1)
  assert.equal(importedCount, 1)

  // control.ts bridge handles picker_respond and record start/status/stop
  let wsInstance = null
  const sent = []
  class FakeWebSocket {
    static OPEN = 1
    constructor() { this.readyState = 1; wsInstance = this; queueMicrotask(() => this.onopen?.()) }
    send(data) { sent.push(JSON.parse(data)) }
    close() { this.readyState = 3 }
  }
  const controlEnv = makeMockEnv()
  const ctrlCtx = {
    document: controlEnv.doc,
    window: { ...controlEnv.win, addEventListener() {} },
    MediaRecorder: controlEnv.win.MediaRecorder,
    Blob,
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL() {} },
    URLSearchParams,
    WebSocket: FakeWebSocket,
    location: { host: 'localhost:4173', hash: '', pathname: '/', search: '' },
    history: { replaceState() {} },
    sessionStorage: makeStorage(),
    crypto,
    atob,
    btoa,
    performance: { now: () => 100 },
    queueMicrotask,
    setTimeout: controlEnv.win.setTimeout,
    clearTimeout: controlEnv.win.clearTimeout,
    setInterval: controlEnv.win.setInterval,
    clearInterval: controlEnv.win.clearInterval,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  }
  runInNewContext(wave3Bundle, ctrlCtx)
  const ctrlServices = new ctrlCtx.wave3.Services(makeStorage())
  const device = byId.get('iphone-15')
  const display = metrics(device)
  const fakeCanvas = { width: 320, height: 240 }
  ctrlCtx.wave3.control({
    get: () => ({
      app: 'demo', device, display, state: 'live', runtime: 'ios', angle: 180,
      session: { capture: () => fakeCanvas }, meter: {}, screen: 'app',
    }),
    key() {}, select() {}, fold() {}, restart() {}, connected() {},
    phone: { services: ctrlServices },
    gestures: {},
    apps: () => [],
    install: async () => {},
  })
  await new Promise(r => setTimeout(r, 10))

  // Trigger picker_respond via WebSocket control message
  let bridgePickerFiles = null
  ctrlCtx.wave3.filePrompt('BridgeApp', { id: 9, kind: 'photo', accept: ['image/*'], multiple: false, limit: 1 }, f => {
    bridgePickerFiles = f
  })
  await wsInstance.onmessage({ data: JSON.stringify({ id: 'm1', name: 'picker_respond', args: { sample: 'portrait' } }) })
  const r1 = sent.find(m => m.id === 'm1')
  assert.equal(r1.result.ok, true)
  assert.equal(r1.result.sample, 'portrait')
  assert.equal(bridgePickerFiles[0].name, 'portrait.png')

  // Trigger record start -> status -> stop via WebSocket control message
  await wsInstance.onmessage({ data: JSON.stringify({ id: 'm2', name: 'record', args: { action: 'start' } }) })
  const r2 = sent.find(m => m.id === 'm2')
  assert.equal(r2.result.ok, true)
  assert.equal(r2.result.recording, true)

  await wsInstance.onmessage({ data: JSON.stringify({ id: 'm3', name: 'record', args: { action: 'status' } }) })
  const r3 = sent.find(m => m.id === 'm3')
  assert.equal(r3.result.recording, true)

  await wsInstance.onmessage({ data: JSON.stringify({ id: 'm4', name: 'record', args: { action: 'stop' } }) })
  const r4 = sent.find(m => m.id === 'm4')
  assert.equal(r4.result.ok, true)
  assert.equal(r4.result.recording, false)
  assert.equal(r4.result.size, 6)
  assert.ok(typeof r4.result.dataBase64 === 'string' && r4.result.dataBase64.length > 0)
})

test('Haptic Visual Pulse on #device in web/main.ts respects reduceMotion and CSS rules exist', async () => {
  const css = readFileSync(resolve('web/style.css'), 'utf8')
  assert.match(css, /@keyframes ios-haptic-pulse/, 'CSS defines ios-haptic-pulse keyframes')
  assert.match(css, /#device\.haptic-pulse/, 'CSS styles #device.haptic-pulse')
  assert.match(css, /\.guest-file-sample-strip/, 'CSS styles Simulated Camera / Sample Photos strip')

  // Boot web/main.ts in a lightweight DOM sandbox and verify haptic pulse + reduceMotion
  const html = readFileSync(resolve('public/index.html'), 'utf8')
  const idMatches = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1])
  const byDomId = new Map()
  const makeNode = (tag, id = '') => {
    const classes = new Set()
    const attrs = new Map()
    const node = {
      tagName: tag.toUpperCase(),
      id,
      hidden: false,
      disabled: false,
      checked: false,
      value: '',
      children: [],
      dataset: {},
      style: new Proxy({}, { get: (o, k) => (k === 'setProperty' ? () => {} : o[k] ?? ''), set: (o, k, v) => { o[k] = String(v); return true } }),
      offsetWidth: 390,
      classList: {
        add: (...ns) => ns.forEach(n => classes.add(n)),
        remove: (...ns) => ns.forEach(n => classes.delete(n)),
        contains: n => classes.has(n),
        toggle: (n, b) => (b ? classes.add(n) : classes.delete(n), !!b),
      },
      setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'id') { this.id = String(v); byDomId.set(this.id, this) } else if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v) },
      getAttribute: k => attrs.get(k) ?? null,
      append(...xs) { for (const x of xs) { this.children.push(x); if (x?.id) byDomId.set(x.id, x) } },
      appendChild(x) { this.append(x); return x },
      insertBefore(x) { this.append(x); return x },
      replaceChildren(...xs) { this.children = []; this.append(...xs) },
      querySelector: sel => (sel.startsWith('#') ? (byDomId.get(sel.slice(1)) ?? null) : makeNode('span')),
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 844 }),
      getContext: () => new Proxy({ measureText: () => ({ width: 20 }), createLinearGradient: () => ({ addColorStop() {} }) }, { get: (o, k) => o[k] ?? (() => {}) }),
      remove() {},
    }
    if (id) byDomId.set(id, node)
    return node
  }
  for (const id of idMatches) makeNode('div', id)
  const toolsBar = makeNode('div')
  const hapticEvents = []
  let mountedLaunch = null
  const timers = new Map()
  let nextTimer = 1
  const win = {
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent(evt) { if (evt?.type === 'websim:haptic') hapticEvents.push(evt.detail) },
    setTimeout(fn, ms) { const id = nextTimer++; timers.set(id, { fn, ms }); return id },
    clearTimeout(id) { timers.delete(id) },
    setInterval: () => 1,
    clearInterval() {},
    matchMedia: () => ({ matches: false, onchange: null }),
  }
  const doc = {
    hidden: false,
    documentElement: makeNode('html'),
    body: makeNode('body'),
    getElementById: id => byDomId.get(id) ?? null,
    createElement: tag => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
    createTextNode: textContent => ({ textContent, remove() {} }),
    querySelector: sel => (sel === 'header .tools' ? toolsBar : makeNode('meta')),
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  }
  const demoBuild = {
    id: 'haptic-demo', title: 'Haptic Demo', version: '1.0', bundle: 'com.demo.haptic',
    source: 'local', engine: 'IPA', targets: ['ios', 'android'],
  }
  const loc = new URL('http://isolated.invalid/?app=haptic-demo')
  const sandbox = {
    window: win,
    document: doc,
    location: loc,
    URL,
    URLSearchParams,
    AbortController,
    history: { replaceState(_s, _t, u) { loc.href = u } },
    sessionStorage: { getItem: () => null, setItem() {} },
    matchMedia: win.matchMedia,
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail } },
    ResizeObserver: class { observe() {} },
    WebSocket: class { close() {} },
    fetch: async () => ({ ok: true, json: async () => ({ builds: [demoBuild] }) }),
    mount: launch => {
      mountedLaunch = launch
      return { dispose() {}, sound() {}, resize() {}, capture: () => null, restart() {}, key() {}, touch() {} }
    },
    crypto,
    performance: { now: () => 100 },
    queueMicrotask,
    setTimeout: win.setTimeout,
    clearTimeout: win.clearTimeout,
    setInterval: win.setInterval,
    clearInterval: win.clearInterval,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    Image: class {},
    Path2D: class {},
    XMLSerializer: class { serializeToString() { return '<svg/>' } },
  }
  runInNewContext(mainBundle, sandbox)

  const findById = (node, id) => {
    if (!node || typeof node !== 'object') return null
    if (node.id === id) return node
    for (const c of node.children || []) {
      const hit = findById(c, id)
      if (hit) return hit
    }
    return null
  }
  const detailsEl = byDomId.get('details')
  const reduceMotionBox = findById(detailsEl, 'sim-reduce-motion')
  const boldTextBox = findById(detailsEl, 'sim-bold-text')
  const contrastBox = findById(detailsEl, 'sim-increase-contrast')
  const transpBox = findById(detailsEl, 'sim-reduce-transparency')
  const deviceEl = byDomId.get('device')
  assert.ok(reduceMotionBox && boldTextBox && contrastBox && transpBox, 'SimulatorControls mounted inside #details')

  // Wait for async boot() + dynamic guest mount
  for (let i = 0; i < 20 && !mountedLaunch; i++) await new Promise(r => setTimeout(r, 15))
  assert.ok(mountedLaunch, 'Guest launch mounted with live log hook')

  // Accessibility checkboxes update #device dataset
  boldTextBox.checked = true; boldTextBox.onchange()
  contrastBox.checked = true; contrastBox.onchange()
  transpBox.checked = true; transpBox.onchange()
  assert.equal(deviceEl.dataset.boldText, 'true')
  assert.equal(deviceEl.dataset.increaseContrast, 'true')
  assert.equal(deviceEl.dataset.reduceTransparency, 'true')

  // Guest haptic event triggers crisp haptic-pulse class and clears after timer
  mountedLaunch.log('haptic', { style: 'heavy' })
  assert.equal(deviceEl.classList.contains('haptic-pulse'), true, 'Guest haptic adds .haptic-pulse on #device')
  assert.equal(deviceEl.dataset.hapticStyle, 'heavy')
  assert.equal(hapticEvents.at(-1).style, 'heavy')
  assert.equal(hapticEvents.at(-1).reduced, false)
  for (const [id, t] of [...timers]) {
    if (t.ms === 190) { timers.delete(id); t.fn() }
  }
  assert.equal(deviceEl.classList.contains('haptic-pulse'), false, '.haptic-pulse clears after animation')

  // reduceMotion suppresses haptic-pulse animation while still emitting observability event
  reduceMotionBox.checked = true; reduceMotionBox.onchange()
  assert.equal(deviceEl.dataset.reducedMotion, 'true')
  mountedLaunch.log('android.haptic', { effect: 4 })
  assert.equal(deviceEl.classList.contains('haptic-pulse'), false, 'reduceMotion suppresses .haptic-pulse')
  assert.equal(hapticEvents.at(-1).style, 'light')
  assert.equal(hapticEvents.at(-1).reduced, true)
})
