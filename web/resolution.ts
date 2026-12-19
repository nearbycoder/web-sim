import { makeEngine } from '../runtime/engines.mjs'
import { allocateMeter, micros, performanceRules as oil } from './performance'
import type { Display, Quality } from './types'

export function resolution(display: Display, budget: number) {
  const finite = Number.isFinite(budget)
  const ratio = oil.render_size(display.px, display.py, finite, finite ? Math.max(0, Math.round(budget)) : 0)
  return { w: oil.render_w(), h: oil.render_h(), scale: display.scale * ratio / 1e6 }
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
