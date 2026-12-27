import { browserInput } from './engine-input.mjs'
import makeWebUnityCore from '../runtime/wasm/web-unity-core.mjs'
import type { Display, Launch, Quality, Session } from './types'
import { oilText } from './performance'

type GameWindow = Window & {
  game?: { Quit(): Promise<void>, Module:{pauseMainLoop:()=>void,resumeMainLoop:()=>void} }
  simSound?: (muted: boolean) => void
  simResize?: (scale: number, padding: string, width:number, height:number) => void
  simSave?: () => void
  simFrame?: () => void
  simGL?: WebGL2RenderingContext
  simTouch?: boolean
}

type Engine = ReturnType<typeof browserInput>['oil']
type UnityCore = ReturnType<typeof makeWebUnityCore>
type CanvasResolution = { w: number, h: number, scale: number }

const micros = (ms: number) => Math.round(ms * 1000)

class UnitySizing {
  private id: number
  private probe = 0
  constructor(private engine: Engine, private core: UnityCore, now: number) {
    this.id = Number(core.governor_allocate(micros(now)))
    if (!this.id) throw new Error('Too many active Unity sessions.')
    document.addEventListener?.('visibilitychange', this.visibility)
  }
  private visibility = () => this.measure()
  private measure = (time?: number) => {
    if (time === undefined && this.probe) cancelAnimationFrame(this.probe)
    const again = this.engine.unity_probe(this.id, document.hidden) &&
      Boolean(this.core.governor_step(this.id, time === undefined, micros(time ?? performance.now())))
    this.probe = again ? requestAnimationFrame(this.measure) : 0
  }
  pause(value: boolean) { if (this.engine.unity_pause(value)) this.measure() }
  setup(mode: Quality = this.engine.unity_mode(), software: boolean = this.engine.unity_software()) {
    this.engine.unity_setup(mode, software)
    this.core.governor_setup(this.id, mode, software, micros(performance.now()))
    this.measure()
  }
  renderer(mode: Quality, software: boolean): boolean {
    return Boolean(this.core.governor_renderer(this.id, mode, software, micros(performance.now())))
  }
  get cadence(): number { return Number(this.core.governor_cadence(this.id)) / 1000 }
  get goal(): number { return Number(this.core.governor_goal(this.id)) / 1000 }
  get pixels(): number { return Number(this.core.governor_budget(this.id)) || Infinity }
  reset(display: Display) {
    this.core.governor_viewport(this.id, display.px, display.py, micros(performance.now()))
  }
  frame(now: number, display: Display, capturing = false): boolean {
    return Boolean(this.core.governor_frame(this.id, micros(now), display.px, display.py, capturing || document.hidden))
  }
  capture(display: Display, target: HTMLCanvasElement, active: boolean, same: boolean, expired = false): string {
    return String(this.core.capture_state(
      this.id, active, same, expired, target.width, target.height, display.px, display.py,
    ))
  }
  get captureTimeout(): number { return Number(this.core.capture_timeout()) }
  dispose() {
    document.removeEventListener?.('visibilitychange', this.visibility)
    if (this.probe) cancelAnimationFrame(this.probe)
    this.core.governor_release(this.id)
    this.probe = 0; this.id = 0
  }
}

export function unity(launch: Launch): Session {
  const frame = document.createElement('iframe')
  frame.title = launch.app.title
  frame.setAttribute('allow', 'autoplay; fullscreen; gamepad')
  const page = () => frame.contentWindow as GameWindow | null
  const canvas = () => frame.contentDocument?.querySelector('canvas') || null
  let screen = launch.display, timer: number | undefined, renderer = 'WebGL 2'
  const {oil,inputFrame,...input} = browserInput(canvas, () => screen, true)
  const unityCore = makeWebUnityCore({})
  const readText = (n = oil.text_len()) => oilText(oil.bytes, oil.text_offset(), n)
  const sizing = new UnitySizing(oil, unityCore, performance.now())
  const metrics = new Float64Array(oil.cells.buffer, oil.cells.byteOffset + oil.unity_metrics() * 8, 5)
  let captureFrame: ((expired?: boolean) => void) | undefined
  oil.surface_mute(launch.muted)
  const canvasResolution = (display: Display, budget: number): CanvasResolution =>
    JSON.parse(String(unityCore.canvas_resolution_json(display.px, display.py, display.scale, budget))) as CanvasResolution
  function quality(next?: Quality) {
    if (next) { sizing.setup(next); resize() }
    const mode = String(unityCore.governor_mode_name(unityCore.governor_mode_code(oil.unity_mode()))) as Quality
    const target = Number(unityCore.governor_target_fps(!!oil.unity_is_auto(), sizing.goal))
    return { mode, renderer, estimatedRafHz: sizing.cadence || undefined, targetFps: target > 0 ? target : undefined }
  }
  function viewport() {
    const w = String(unityCore.canvas_css_width(screen.width))
    const h = String(unityCore.canvas_css_height(screen.height))
    if (frame.style.width !== w) frame.style.width = w
    if (frame.style.height !== h) frame.style.height = h
  }
  function resize(_device = launch.device, next = screen) {
    const r = canvasResolution(next, oil.unity_capturing() ? Infinity : sizing.pixels)
    metrics.set([r.scale, next.top, next.right, next.bottom, next.left])
    const layout = oil.unity_layout(next.px, next.py, r.w, r.h)
    if (layout === 2) input.cancel()
    screen = next; viewport()
    if (layout) {
      const [padding, label] = readText(oil.unity_resize_strings(String(next.top), String(next.right), String(next.bottom), String(next.left), r.w, r.h)).split('\0')
      page()?.simResize?.(r.scale, padding, r.w, r.h)
      const sizeLabel = document.getElementById('buffer-size')
      if (sizeLabel) sizeLabel.textContent = label
      sizing.reset(next)
    }
    captureFrame?.()
  }
  function sound(m: boolean) { oil.surface_mute(m); page()?.simSound?.(m) }
  function start() {
    const ticket = oil.unity_begin(screen.px, screen.py)
    if (!ticket) return
    input.cancel(); captureFrame?.(); window.clearInterval(timer)
    sizing.pause(false); sizing.setup(); viewport()
    const initial = canvasResolution(screen, sizing.pixels)
    frame.onload = () => loaded(ticket)
    frame.src = readText(oil.unity_url(launch.app.id, launch.app.companion?.id ?? '', String(initial.scale), initial.w, initial.h))
  }
  function loaded(ticket: number) {
    if (!oil.unity_loaded(ticket)) return
    const host = page()
    if (!host) return launch.error('The WebGL host failed to load.')
    oil.game_touch(!!host.simTouch)
    function rendererReady(ready: boolean) {
      const early = host?.simGL
      if (!oil.unity_inspect(!!early, ready)) return false
      const gl = early ?? canvas()?.getContext('webgl2')
      if (!gl) return false
      const details = gl.getExtension('WEBGL_debug_renderer_info')
      if (details) renderer = gl.getParameter(details.UNMASKED_RENDERER_WEBGL) || 'WebGL 2'
      return sizing.renderer(oil.unity_mode(), oil.unity_renderer(renderer))
    }
    host.simFrame = () => {
      const state = oil.unity_frame(ticket)
      if (!state) return
      inputFrame()
      launch.source(); launch.frame()
      if (state === 2 && sizing.frame(performance.now(), screen, oil.unity_capturing()))
        queueMicrotask(() => { if (oil.unity_active(ticket)) resize() })
      captureFrame?.()
    }
    window.clearInterval(timer); sound(oil.surface_muted()); rendererReady(false); resize()
    timer = window.setInterval(() => {
      const error = frame.contentDocument?.querySelector('.failed')
      const ready = !!host.game
      if (ready && !error && rendererReady(true)) resize()
      const target = ready ? canvas() : null
      const state = oil.unity_poll(ticket, !!error, ready, !!target, target?.width ?? 0, target?.height ?? 0)
      if (state === 1) { window.clearInterval(timer); return launch.error(readText(oil.unity_error(error!.textContent ?? ''))) }
      if (state < 3) return
      if (state === 4) resize()
      launch.ready(); window.clearInterval(timer)
    }, 100)
  }
  const framebuffer = () => oil.surface_ready() ? canvas() : null
  start(); launch.mount.append(frame)
  return {
    resize, sound, quality, framebuffer, capture: framebuffer, ...input,
    async snapshot(maxWidth = 0) {
      const target = canvas(), before = screen
      const request = oil.unity_snapshot(!!target, !!target && sizing.capture(screen, target, true, true) === 'copy',
        target?.width ?? 0, target?.height ?? 0, maxWidth)
      if (target && request === 'copy') return target
      if (!target || request !== 'wait') throw new Error(request)
      let timeout = 0
      try {
        return await new Promise<HTMLCanvasElement>((resolve, reject) => {
          const finish = captureFrame = (expired = false) => {
            if (captureFrame !== finish) return
            const state = sizing.capture(screen, target, oil.surface_active(), before === screen, expired)
            if (state === 'wait') return
            captureFrame = undefined
            if (state !== 'copy') return reject(new Error(state))
            try {
              const copy = document.createElement('canvas')
              copy.width = target.width; copy.height = target.height
              copy.getContext('2d')!.drawImage(target, 0, 0); resolve(copy)
            } catch (error) { reject(error) }
          }
          timeout = window.setTimeout(() => finish(true), sizing.captureTimeout); resize()
        })
      } finally { clearTimeout(timeout); captureFrame = undefined; if (oil.unity_captured()) resize() }
    },
    event(name) {
      const engine = page()?.game?.Module
      const transition = oil.unity_event(!!engine, name)
      if (transition === 'pause') { input.cancel(); sizing.pause(true); page()?.simSave?.(); engine!.pauseMainLoop(); captureFrame?.() }
      else if (transition === 'resume') { sizing.pause(false); engine!.resumeMainLoop() }
    },
    key(raw, up) {
      const keyCode = oil.unity_key(raw, !!up)
      if (keyCode === 65536) return canvas()?.focus()
      if (!keyCode) throw new Error('Unsupported key in Unity.')
      const [type, key, code] = readText().split('\0')
      canvas()?.dispatchEvent(new KeyboardEvent(type, { key, code, keyCode, which: keyCode, bubbles: true, cancelable: true, view: page() }))
    },
    restart() { page()?.simSave?.(); start() },
    dispose() {
      const closed = oil.unity_dispose()
      if (!closed) return
      input.cancel(); captureFrame?.(); sizing.dispose(); window.clearInterval(timer)
      page()?.simSave?.(); page()?.simSound?.(true)
      const game = page()?.game
      if (game) {
        if (closed === 2) game.Module.resumeMainLoop()
        frame.style.position = 'fixed'; frame.style.visibility = 'hidden'
        game.Quit().catch(() => {}).finally(() => frame.remove())
        setTimeout(() => frame.remove(), 1200)
      } else frame.remove()
    },
  }
}
