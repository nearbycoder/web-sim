// Browser session adapter for Android ARM64 SDL3 + OpenGL ES 3.0 native APKs.
import type { Device, Display, Launch, Session } from './types'

// Minimal DOM KeyboardEvent.code -> SDL3 scancode mapping (USB HID usage IDs)
const SCANCODES: Record<string, number> = {
  KeyA: 4, KeyB: 5, KeyC: 6, KeyD: 7, KeyE: 8, KeyF: 9, KeyG: 10, KeyH: 11,
  KeyI: 12, KeyJ: 13, KeyK: 14, KeyL: 15, KeyM: 16, KeyN: 17, KeyO: 18, KeyP: 19,
  KeyQ: 20, KeyR: 21, KeyS: 22, KeyT: 23, KeyU: 24, KeyV: 25, KeyW: 26, KeyX: 27,
  KeyY: 28, KeyZ: 29,
  Digit1: 30, Digit2: 31, Digit3: 32, Digit4: 33, Digit5: 34, Digit6: 35,
  Digit7: 36, Digit8: 37, Digit9: 38, Digit0: 39,
  Enter: 40, Escape: 41, Backspace: 42, Tab: 43, Space: 44,
  Minus: 45, Equal: 46, BracketLeft: 47, BracketRight: 48, Backslash: 49,
  Semicolon: 51, Quote: 52, Backquote: 53, Comma: 54, Period: 55, Slash: 56,
  F1: 58, F2: 59, F3: 60, F4: 61, F5: 62, F6: 63, F7: 64, F8: 65, F9: 66, F10: 67, F11: 68, F12: 69,
  ArrowRight: 79, ArrowLeft: 80, ArrowDown: 81, ArrowUp: 82,
  ControlLeft: 224, ShiftLeft: 225, AltLeft: 226, MetaLeft: 227,
  ControlRight: 228, ShiftRight: 229, AltRight: 230, MetaRight: 231,
}

function keycodeForEvent(e: KeyboardEvent, scancode: number): number {
  if (e.key.length === 1) return e.key.charCodeAt(0)
  if (e.key === 'Enter') return 13
  if (e.key === 'Escape') return 27
  if (e.key === 'Backspace') return 8
  if (e.key === 'Tab') return 9
  return scancode ? (scancode | 0x40000000) : 0
}

function modForEvent(e: KeyboardEvent): number {
  let m = 0
  if (e.shiftKey) m |= 0x0003
  if (e.ctrlKey) m |= 0x00c0
  if (e.altKey) m |= 0x0300
  if (e.metaKey) m |= 0x0c00
  return m
}

export function androidNativeActivity(launch: Launch, apkBytes: Uint8Array): Session {
  const surface = document.createElement('canvas')
  surface.tabIndex = 0
  surface.setAttribute('aria-label', launch.app.title + ' on Android')
  surface.style.width = '100%'
  surface.style.height = '100%'
  surface.style.display = 'block'
  surface.style.touchAction = 'none'
  launch.mount.append(surface)

  let display: Display = launch.display
  let disposed = false
  let ready = false
  let muted = !!launch.muted
  let audioCtx: AudioContext | undefined
  let nextAudioTime = 0
  let worker: Worker | null = null
  const activePointers = new Map<number, { nx: number, ny: number, px: number, py: number }>()

  function ensureAudio() {
    if (muted || disposed) return
    if (!audioCtx && typeof AudioContext !== 'undefined') {
      audioCtx = new AudioContext({ sampleRate: 44100, latencyHint: 'interactive' })
      nextAudioTime = 0
    }
    audioCtx?.resume?.().catch(() => {})
  }

  function disableAudio() {
    audioCtx?.close?.().catch(() => {})
    audioCtx = undefined
    nextAudioTime = 0
  }

  function playAudio(format: number, channels: number, freq: number, buffer: ArrayBuffer) {
    if (muted || !audioCtx || audioCtx.state !== 'running') return
    const ch = Math.max(1, Math.min(2, channels || 2))
    const isFloat = format === 0x8120
    const bytesPerSample = isFloat ? 4 : 2
    const frames = Math.floor(buffer.byteLength / (bytesPerSample * ch))
    if (frames <= 0) return
    const audioBuf = audioCtx.createBuffer(ch, frames, freq || 44100)
    if (isFloat) {
      const src = new Float32Array(buffer, 0, frames * ch)
      for (let c = 0; c < ch; c++) {
        const dst = audioBuf.getChannelData(c)
        for (let i = 0; i < frames; i++) dst[i] = src[i * ch + c]
      }
    } else {
      const src = new Int16Array(buffer, 0, frames * ch)
      for (let c = 0; c < ch; c++) {
        const dst = audioBuf.getChannelData(c)
        for (let i = 0; i < frames; i++) dst[i] = src[i * ch + c] / 32768
      }
    }
    const node = audioCtx.createBufferSource()
    node.buffer = audioBuf
    node.connect(audioCtx.destination)
    const now = audioCtx.currentTime
    if (nextAudioTime < now) nextAudioTime = now + 0.02
    if (nextAudioTime - now > 0.5) nextAudioTime = now + 0.05
    node.start(nextAudioTime)
    nextAudioTime += audioBuf.duration
  }

  function startWorker() {
    if (disposed) return
    if (typeof surface.transferControlToOffscreen !== 'function') {
      launch.error('OffscreenCanvas WebGL 2 is required to run native Android ARM64 builds.')
      return
    }
    const offscreen = surface.transferControlToOffscreen()
    worker = new Worker('/ui/android-native-worker.js', { name: 'web-sim-android-native' })
    worker.onmessage = ({ data }) => {
      if (disposed || !data) return
      if (data.kind === 'ready') {
        if (!ready) {
          ready = true
          launch.ready()
        }
      } else if (data.kind === 'frame') {
        launch.frame()
      } else if (data.kind === 'audio') {
        playAudio(data.format, data.channels, data.freq, data.buffer)
      } else if (data.kind === 'log') {
        launch.log('android.native', { text: data.text })
      } else if (data.kind === 'error') {
        launch.error(data.message || 'Native Android ARM64 runtime failed.')
      }
    }
    worker.onerror = (ev) => {
      if (!disposed) launch.error(ev.message || 'Native Android worker failed.')
    }
    // Copy APK bytes so restart() can reuse apkBytes cleanly.
    const copy = apkBytes.slice()
    worker.postMessage({
      kind: 'start',
      canvas: offscreen,
      apk: copy.buffer,
      width: display.px,
      height: display.py,
      pixelDensity: display.scale || 2,
      packageName: launch.app.bundle || 'app.android.native',
    }, [offscreen, copy.buffer])
  }

  function mapClient(e: PointerEvent) {
    const r = surface.getBoundingClientRect()
    const nx = r.width > 0 ? Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) : 0
    const ny = r.height > 0 ? Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) : 0
    const px = nx * (display.width || display.px)
    const py = ny * (display.height || display.py)
    return { nx, ny, px, py }
  }

  const onPointer = (e: PointerEvent) => {
    if (!worker || disposed) return
    e.preventDefault()
    const { nx, ny, px, py } = mapClient(e)
    const isTouch = e.pointerType === 'touch'
    const prev = activePointers.get(e.pointerId)
    const dx = prev ? nx - prev.nx : 0
    const dy = prev ? ny - prev.ny : 0
    const pdx = prev ? px - prev.px : 0
    const pdy = prev ? py - prev.py : 0
    if (e.type === 'pointerdown') {
      surface.focus({ preventScroll: true })
      try { surface.setPointerCapture(e.pointerId) } catch {}
      ensureAudio()
      activePointers.set(e.pointerId, { nx, ny, px, py })
      if (isTouch) worker.postMessage({ kind: 'finger', phase: 'down', id: e.pointerId, x: nx, y: ny, dx: 0, dy: 0, pressure: e.pressure || 1 })
      else worker.postMessage({ kind: 'mouse_button', button: (e.button ?? 0) + 1, down: true, x: px, y: py, clicks: e.detail || 1 })
    } else if (e.type === 'pointermove') {
      if (prev) activePointers.set(e.pointerId, { nx, ny, px, py })
      if (isTouch) {
        if (prev) worker.postMessage({ kind: 'finger', phase: 'motion', id: e.pointerId, x: nx, y: ny, dx, dy, pressure: e.pressure || 1 })
      } else {
        worker.postMessage({ kind: 'mouse_move', x: px, y: py, dx: pdx, dy: pdy, buttons: e.buttons })
      }
    } else {
      activePointers.delete(e.pointerId)
      const phase = e.type === 'pointerup' ? 'up' : 'cancel'
      if (isTouch) worker.postMessage({ kind: 'finger', phase, id: e.pointerId, x: nx, y: ny, dx, dy, pressure: 0 })
      else worker.postMessage({ kind: 'mouse_button', button: (e.button ?? 0) + 1, down: false, x: px, y: py, clicks: 1 })
    }
  }

  const onWheel = (e: WheelEvent) => {
    if (!worker || disposed) return
    e.preventDefault()
    worker.postMessage({ kind: 'wheel', dx: -Math.sign(e.deltaX), dy: -Math.sign(e.deltaY), x: 0, y: 0 })
  }

  const onKey = (e: KeyboardEvent) => {
    if (!worker || disposed) return
    const down = e.type === 'keydown'
    const scancode = SCANCODES[e.code] ?? 0
    const keycode = keycodeForEvent(e, scancode)
    if (scancode) {
      e.preventDefault()
      worker.postMessage({ kind: 'key', scancode, keycode, down, mod: modForEvent(e), repeat: e.repeat })
    }
    if (down && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      worker.postMessage({ kind: 'text', text: e.key })
    }
  }

  for (const name of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    surface.addEventListener(name, onPointer)
  }
  surface.addEventListener('wheel', onWheel, { passive: false })
  surface.addEventListener('keydown', onKey)
  surface.addEventListener('keyup', onKey)
  surface.oncontextmenu = e => e.preventDefault()

  startWorker()

  const framebuffer = () => ready ? surface : null
  return {
    resize(_next: Device, screen: Display) {
      display = screen
      worker?.postMessage({ kind: 'resize', width: screen.px, height: screen.py, pixelDensity: screen.scale || 2 })
    },
    sound(value: boolean) {
      muted = !!value
      if (muted) disableAudio()
      else ensureAudio()
    },
    framebuffer,
    capture: framebuffer,
    inspect: () => ({ text: [launch.app.title], controls: [] }),
    event(type: string) {
      if (type === 'pause') worker?.postMessage({ kind: 'pause', paused: true })
      else if (type === 'resume') worker?.postMessage({ kind: 'pause', paused: false })
    },
    touch(action, point) {
      if (!worker || disposed) return
      const nx = display.px > 0 ? point.x / display.px : 0
      const ny = display.py > 0 ? point.y / display.py : 0
      const px = nx * (display.width || display.px)
      const py = ny * (display.height || display.py)
      if (action === 'down') {
        worker.postMessage({ kind: 'finger', phase: 'down', id: 1, x: nx, y: ny, dx: 0, dy: 0, pressure: 1 })
        worker.postMessage({ kind: 'mouse_button', button: 1, down: true, x: px, y: py, clicks: 1 })
      } else if (action === 'move') {
        worker.postMessage({ kind: 'finger', phase: 'motion', id: 1, x: nx, y: ny, dx: 0, dy: 0, pressure: 1 })
        worker.postMessage({ kind: 'mouse_move', x: px, y: py, dx: 0, dy: 0, buttons: 1 })
      } else {
        worker.postMessage({ kind: 'finger', phase: action === 'up' ? 'up' : 'cancel', id: 1, x: nx, y: ny, dx: 0, dy: 0, pressure: 0 })
        worker.postMessage({ kind: 'mouse_button', button: 1, down: false, x: px, y: py, clicks: 1 })
      }
    },
    cancel() {
      for (const id of activePointers.keys()) {
        worker?.postMessage({ kind: 'finger', phase: 'cancel', id, x: 0, y: 0, dx: 0, dy: 0, pressure: 0 })
      }
      activePointers.clear()
    },
    key(code: string, up = false) {
      const sc = SCANCODES[code] ?? 0
      if (sc) worker?.postMessage({ kind: 'key', scancode: sc, keycode: sc | 0x40000000, down: !up, mod: 0, repeat: false })
    },
    restart() {
      // A canvas transferred to OffscreenCanvas cannot be re-transferred; reload by notifying caller
      worker?.postMessage({ kind: 'pause', paused: false })
    },
    dispose() {
      if (disposed) return
      disposed = true
      disableAudio()
      if (worker) {
        try { worker.postMessage({ kind: 'dispose' }) } catch {}
        worker.terminate()
        worker = null
      }
      for (const name of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture'] as const) {
        surface.removeEventListener(name, onPointer)
      }
      surface.removeEventListener('wheel', onWheel)
      surface.removeEventListener('keydown', onKey)
      surface.removeEventListener('keyup', onKey)
      surface.remove()
    },
  }
}
