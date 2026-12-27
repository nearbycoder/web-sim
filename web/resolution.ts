import { makeEngine } from '../runtime/engines.mjs'
import makeWebResolutionCore from '../runtime/wasm/web-resolution-core.mjs'
import { allocateMeter, micros, performanceRules as oil } from './performance'
import type { Display, Quality } from './types'

const resolutionCore = makeWebResolutionCore({})

export type FitRect = { scale: number, width: number, height: number, x: number, y: number }
export type RotatedPoint = { x: number, y: number }

export const viewportDpr = (dpr: number): number => Number(resolutionCore.viewport_dpr(dpr))
export const dprScale = (css: number, dpr: number): number => Number(resolutionCore.dpr_scale(css, dpr))
export const dprPixels = (css: number, dpr: number): number => Number(resolutionCore.dpr_pixels(css, dpr))
export const fitScale = (contentWidth: number, contentHeight: number, viewportWidth: number, viewportHeight: number): number =>
  Number(resolutionCore.fit_scale(contentWidth, contentHeight, viewportWidth, viewportHeight))
export const fitRect = (contentWidth: number, contentHeight: number, viewportWidth: number, viewportHeight: number): FitRect =>
  JSON.parse(String(resolutionCore.fit_json(contentWidth, contentHeight, viewportWidth, viewportHeight))) as FitRect
export const orientation = (width: number, height: number): string =>
  String(resolutionCore.orientation_name(width, height))
export const rotatePoint = (x: number, y: number, width: number, height: number, turns = 1): RotatedPoint =>
  JSON.parse(String(resolutionCore.rotate_json(x, y, width, height, turns))) as RotatedPoint

export function resolution(display: Display, budget: number) {
  const finite = Number.isFinite(budget)
  const ratio = Number(resolutionCore.render_ratio(
    display.px,
    display.py,
    finite,
    finite ? Math.max(0, Math.round(budget)) : 0,
  ))
  return {
    w: Number(resolutionCore.render_edge(display.px, ratio)),
    h: Number(resolutionCore.render_edge(display.py, ratio)),
    scale: Number(resolutionCore.resolution_scale(display.scale, ratio)),
  }
}

export class Resolution {
  private id = allocateMeter()
  private probe = 0
  constructor(private engine = makeEngine()) { document.addEventListener?.('visibilitychange', this.visibility) }
  private visibility = () => this.measure()
  private measure = (time?: number) => {
    if (time === undefined && this.probe) cancelAnimationFrame(this.probe)
    const again = this.engine.unity_probe(this.id, document.hidden) &&
      oil.quality_step(this.id, time === undefined, micros(time ?? performance.now()))
    this.probe = again ? requestAnimationFrame(this.measure) : 0
  }
  pause(value: boolean) { if (this.engine.unity_pause(value)) this.measure() }
  setup(mode: Quality = this.engine.unity_mode(), software: boolean = this.engine.unity_software()) {
    this.engine.unity_setup(mode, software)
    oil.quality_setup(this.id, mode, software, micros(performance.now()))
    this.measure()
  }
  renderer(mode: Quality, software: boolean): boolean { return oil.quality_renderer(this.id, mode, software, micros(performance.now())) }
  get cadence(): number { return oil.quality_cadence(this.id) / 1000 }
  get goal(): number { return oil.quality_goal(this.id) / 1000 }
  get pixels(): number { return oil.quality_budget(this.id) || Infinity }
  reset(display: Display) { oil.quality_viewport(this.id, display.px, display.py, micros(performance.now())) }
  frame(now: number, display: Display, capturing = false): boolean {
    return oil.quality_frame(this.id, micros(now), display.px, display.py, capturing || document.hidden)
  }
  capture(display: Display, target: HTMLCanvasElement, active: boolean, same: boolean, expired = false): string {
    return oil.capture_state(this.id, active, same, expired, target.width, target.height, display.px, display.py)
  }
  get captureTimeout(): number { return oil.capture_timeout() }
  dispose() {
    document.removeEventListener?.('visibilitychange', this.visibility)
    if (this.probe) cancelAnimationFrame(this.probe)
    oil.release(this.id); this.probe = this.id = 0
  }
}
