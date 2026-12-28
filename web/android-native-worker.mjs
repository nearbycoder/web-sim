// Dedicated Web Worker running Android ARM64 SDL3 + OpenGL ES 3.0 native APKs
// on Unicorn ARM64 + Blood Arm64Jit, rendering directly to an OffscreenCanvas WebGL2 context.
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { AndroidNativeRuntime } from '../runtime/android/native-runtime.mjs'

importScripts('/ui/unicorn_aarch64.js')
const provider = loadUnicorn(MUnicorn)

let rt = null
let gl = null
let disposed = false
let paused = false
let running = false
let readySent = false
let tickTimer = 0
let lastStatsMs = 0

function post(msg, transfer) {
  try {
    if (transfer) self.postMessage(msg, transfer)
    else self.postMessage(msg)
  } catch {}
}

function scheduleTick(delay = 0) {
  if (disposed || paused || !rt || tickTimer) return
  tickTimer = setTimeout(tick, delay)
}

function tick() {
  tickTimer = 0
  if (disposed || paused || !rt || !running) return
  try {
    // Use smaller slices before first swap so resize/dispose/input stay responsive,
    // and full frame slices once rendering.
    const budget = readySent ? 45_000_000 : 12_000_000
    const res = rt.stepFrame(budget)
    const now = performance.now()
    if (!readySent && rt.gles.stats.swaps >= 1) {
      readySent = true
      post({ kind: 'ready', stats: rt.gles.stats })
    }
    if (now - lastStatsMs > 1000) {
      lastStatsMs = now
      post({
        kind: 'stats',
        swaps: rt.gles.stats.swaps,
        draws: rt.gles.stats.drawCalls,
        shaders: rt.gles.stats.shadersCompiled,
        textures: rt.gles.stats.texturesUploaded,
        insns: rt.totalInstructions,
      })
    }
    if (res === 'exit' || rt.mainDone || rt.sdl.quitRequested) {
      running = false
      post({ kind: 'exit', code: rt.exitCode })
      return
    }
    // After a swap, yield ~4ms to let the compositor present the OffscreenCanvas frame.
    scheduleTick(res === 'swap' ? 4 : 0)
  } catch (error) {
    running = false
    const glSummary = rt ? JSON.stringify(rt.gles.stats) : ''
    post({ kind: 'error', message: (error instanceof Error ? error.message : String(error)) + (glSummary ? ' | gl=' + glSummary : '') })
  }
}

async function start(msg) {
  try {
    const uc = await provider
    if (disposed) return
    const canvas = msg.canvas
    const width = Math.max(1, Math.round(msg.width || 1280))
    const height = Math.max(1, Math.round(msg.height || 720))
    const pixelDensity = Number(msg.pixelDensity) || 2.0
    canvas.width = width
    canvas.height = height
    gl = canvas.getContext('webgl2', {
      alpha: false,
      depth: true,
      stencil: true,
      antialias: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    })
    if (!gl) throw new Error('WebGL 2 is unavailable in this browser.')
    // Clear initial frame to deep charcoal so the viewport is clean while loading.
    gl.viewport(0, 0, width, height)
    gl.clearColor(0.06, 0.06, 0.08, 1.0)
    gl.clear(gl.COLOR_BUFFER_BIT)

    const apkBytes = new Uint8Array(msg.apk)
    rt = new AndroidNativeRuntime(uc, apkBytes, {
      gl,
      width,
      height,
      pixelDensity,
      packageName: msg.packageName || 'app.android.native',
      onLog: (text) => post({ kind: 'log', text }),
      onSwap: (frame, stats) => {
        if (!readySent) {
          readySent = true
          post({ kind: 'ready', stats })
        }
        post({ kind: 'frame', frame, stats })
      },
      onAudio: (chunk) => {
        const buf = chunk.bytes.buffer
        post({ kind: 'audio', format: chunk.format, channels: chunk.channels, freq: chunk.freq, buffer: buf }, [buf])
      },
    })
    rt.initialize()
    running = true
    // Signal ready right after ELF initialization + first clear so long procedural
    // asset bootstraps never trip the shell's initial launch timeout; live frames
    // stream into the OffscreenCanvas as each SDL_GL_SwapWindow fires.
    if (!readySent) {
      readySent = true
      post({ kind: 'ready', stats: rt.gles.stats })
    }
    scheduleTick(0)
  } catch (error) {
    post({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}

self.onmessage = ({ data }) => {
  if (!data || disposed) return
  if (data.kind === 'start') {
    void start(data)
    return
  }
  if (data.kind === 'dispose') {
    disposed = true
    running = false
    if (tickTimer) { clearTimeout(tickTimer); tickTimer = 0 }
    try { rt?.close?.() } catch {}
    rt = null
    return
  }
  if (!rt) return
  if (data.kind === 'pause') {
    paused = !!data.paused
    if (!paused && running) scheduleTick(0)
  } else if (data.kind === 'resize') {
    rt.sdl.resize(data.width, data.height, data.pixelDensity)
  } else if (data.kind === 'finger') {
    rt.sdl.pushFinger(data.phase, data.id, data.x, data.y, data.dx, data.dy, data.pressure)
  } else if (data.kind === 'mouse_move') {
    rt.sdl.pushMouseMotion(data.x, data.y, data.dx, data.dy, data.buttons)
  } else if (data.kind === 'mouse_button') {
    rt.sdl.pushMouseButton(data.button, data.down, data.x, data.y, data.clicks)
  } else if (data.kind === 'wheel') {
    rt.sdl.pushMouseWheel(data.dx, data.dy, data.x, data.y)
  } else if (data.kind === 'key') {
    rt.sdl.setKey(data.scancode, data.keycode, data.down, data.mod, data.repeat)
  } else if (data.kind === 'text') {
    rt.sdl.pushTextInput(data.text)
  }
}
