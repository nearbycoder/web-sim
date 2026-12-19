import makePerformance from '../runtime/wasm/performance.mjs'

// Browser callbacks identify opportunities to present a canvas. The browser
// does not report whether the physical display scanned out that update.
export const performanceRules = makePerformance({})
export const micros = (ms: number) => Math.round(ms * 1000)
export const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
export const oilText = (bytes: Uint8Array, at: number, n: number) =>
  decodeURIComponent(Array.from(bytes.subarray(at, at + n), b => '%' + b.toString(16).padStart(2, '0')).join(''))

export function allocateMeter() {
  const id = performanceRules.allocate(micros(performance.now()))
  if (!id) throw new Error('Too many active frame counters.')
  return id
}

const oil = performanceRules
const reportText = (n = oil.report_len()) => oilText(oil.bytes, oil.report_offset(), n)

// Sample briefly when a tab becomes visible. No permanent idle rAF loop.
export function measurePanel() {
  let frame = 0
  const sample = (now: number) => { frame = oil.panel_sample(micros(now)) ? requestAnimationFrame(sample) : 0 }
  const start = () => {
    if (frame) cancelAnimationFrame(frame)
    frame = oil.panel_start(document.hidden) ? requestAnimationFrame(sample) : 0
  }
  document.addEventListener('visibilitychange', start); start()
  return () => { document.removeEventListener('visibilitychange', start); if (frame) cancelAnimationFrame(frame) }
}

export class FrameMeter {
  private id = allocateMeter()
  private foreground = true
  private raf = 0
  private timer = 0
  constructor() { document.addEventListener?.('visibilitychange', this.visibility); this.visibility() }
  private visibility = () => {
    const act = oil.meter_hide(this.id, this.foreground && !document.hidden, micros(performance.now()))
    if (act & 1) { clearTimeout(this.timer); this.timer = 0 }
    if (act & 2) this.unschedule()
  }
  focus(active: boolean) { this.foreground = active; this.visibility() }
  private refresh = () => {
    this.timer = 0
    const next = oil.meter_refresh(this.id, this.foreground && !document.hidden, micros(performance.now()))
    if (!next) return
    const counter = document.getElementById('fps')
    if (counter) counter.textContent = reportText()
    if (next > 1) this.timer = window.setTimeout(this.refresh, oil.fps_window_ms())
  }
  private tick = () => {
    this.raf = 0
    const act = oil.meter_tick(this.id, micros(performance.now()), !!this.timer)
    if (act & 1) this.timer = window.setTimeout(this.refresh, oil.fps_window_ms())
    if (act & 2) this.schedule()
  }
  private schedule() { if (!this.raf) this.raf = requestAnimationFrame(this.tick) }
  private unschedule() { if (this.raf) cancelAnimationFrame(this.raf); this.raf = 0 }
  get fps(): number { return oil.current_fps(this.id) }
  input() { if (this.id) oil.record_input(this.id, micros(performance.now())) }
  source() { oil.source_frame(this.id) }
  frame() { if (this.id && oil.rendered_frame(this.id, micros(performance.now()))) this.schedule() }
  dispose() {
    if (!this.id) return
    document.removeEventListener?.('visibilitychange', this.visibility)
    this.unschedule(); clearTimeout(this.timer); oil.release(this.id); this.id = 0
  }
  async sample(duration: number): Promise<Record<string, unknown>> {
    const id = this.id
    if (!oil.sample_begin(id, micros(performance.now())))
      throw new Error('This frame counter is unavailable or already sampling.')
    try {
      this.schedule(); await delay(duration)
      return JSON.parse(reportText(oil.sample_report(id, micros(performance.now()), !document.hidden)))
    } finally { if (oil.sample_finish_end(id, !!this.id)) this.unschedule() }
  }
}
