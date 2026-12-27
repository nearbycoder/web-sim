import makePerformance from '../runtime/wasm/performance.mjs'
import type { Session } from './types'

// Browser callbacks identify opportunities to present a canvas. The browser
// does not report whether the physical display scanned out that update.
export const performanceRules = makePerformance({})
export const micros = (ms: number) => Math.round(ms * 1000)
export const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
export const oilText = (bytes: Uint8Array, at: number, n: number) =>
  decodeURIComponent(Array.from(bytes.subarray(at, at + n), b => '%' + b.toString(16).padStart(2, '0')).join(''))

export const FRAME_HISTORY_LIMIT = 60
export const JANK_FRAME_MS = 20
export const LONG_FRAME_MS = 33
export const TARGET_60FPS_MS = 16.6
export const TARGET_30FPS_MS = 33.3
// Wave 8 frame-budget jank thresholds. The historical counters above stay
// unchanged for compatibility with the agent protocol.
export const JANK_16_7_MS = 16.7
export const JANK_33_3_MS = 33.3
export const FRAME_BUDGET_MS = 1000 / 60

export type FrameTier = 'good' | 'warn' | 'poor'

export type MemoryStats = {
  jsHeapBytes?: number
  jsHeapTotalBytes?: number
  jsHeapLimitBytes?: number
  guestBytes?: number
  runtime?: string
}

export type FrameTelemetry = {
  fps: number
  avgFrameMs: number
  p50FrameMs: number
  p95FrameMs: number
  maxFrameMs: number
  jankFrames: number
  longFrames: number
  droppedFrames: number
  totalFrames: number
  jank16Frames: number
  jank33Frames: number
  over16Frames: number
  over33Frames: number
  history: number[]
  jsHeapBytes?: number
  jsHeapTotalBytes?: number
  jsHeapLimitBytes?: number
  guestBytes?: number
  runtime?: string
}

export type FrameJankCounts = {
  jank16Frames: number
  jank33Frames: number
  over16Frames: number
  over33Frames: number
}

export type FrameBreakdown = {
  frames: number
  budgetMs: number
  totalMs: number
  guestMs: number
  paintMs: number
  idleMs: number
  guestPct: number
  paintPct: number
  idlePct: number
  guest: number
  paint: number
  idle: number
  jank16Frames: number
  jank33Frames: number
}

export type SampleOptions = {
  detailed?: boolean
  session?: Session
  runtime?: string
}

type PerformanceWithMemory = Performance & {
  memory?: {
    usedJSHeapSize?: number
    totalJSHeapSize?: number
    jsHeapSizeLimit?: number
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100

export function countJankFrames(samples: readonly number[]): FrameJankCounts {
  return computeJankCounts(samples)
}

export function computeJankCounts(samples: readonly number[]): FrameJankCounts {
  let over16Frames = 0
  let over33Frames = 0
  for (const raw of samples) {
    const ms = Number(raw)
    if (!Number.isFinite(ms) || ms < 0) continue
    if (ms > JANK_16_7_MS) over16Frames++
    if (ms > JANK_33_3_MS) over33Frames++
  }
  return {
    jank16Frames: over16Frames,
    jank33Frames: over33Frames,
    over16Frames,
    over33Frames,
  }
}

// Approximate the guest/paint/idle split for the frame-time ring buffer.
// Paint work is capped at 4ms and guest execution takes the remaining active
// frame cost; anything under the 60fps budget counts as idle headroom.
export function frameBreakdown(
  samples: readonly number[],
  budgetMs = FRAME_BUDGET_MS,
): FrameBreakdown {
  return computeFrameBreakdown(samples, budgetMs)
}

export function computeFrameBreakdown(
  samples: readonly number[],
  budgetMs = FRAME_BUDGET_MS,
): FrameBreakdown {
  const budget = Number.isFinite(budgetMs) && budgetMs > 0 ? budgetMs : FRAME_BUDGET_MS
  let totalMs = 0
  let guestMs = 0
  let paintMs = 0
  let idleMs = 0
  let frames = 0
  for (const raw of samples) {
    const dt = Number(raw)
    if (!Number.isFinite(dt) || dt < 0) continue
    frames++
    const paint = Math.min(dt * 0.25, 4)
    const guest = Math.max(0, dt - paint)
    const idle = Math.max(0, budget - dt)
    guestMs += guest
    paintMs += paint
    idleMs += idle
    totalMs += Math.max(dt, budget)
  }
  const pct = (value: number) => totalMs > 0 ? round2((value / totalMs) * 100) : 0
  const guestPct = frames > 0 ? pct(guestMs) : 0
  const paintPct = frames > 0 ? pct(paintMs) : 0
  const idlePct = frames > 0 ? Math.max(0, round2(100 - guestPct - paintPct)) : 100
  const jank = computeJankCounts(samples)
  return {
    frames,
    budgetMs: round2(budget),
    totalMs: round2(totalMs),
    guestMs: round2(guestMs),
    paintMs: round2(paintMs),
    idleMs: round2(idleMs),
    guestPct,
    paintPct,
    idlePct,
    guest: guestPct,
    paint: paintPct,
    idle: idlePct,
    jank16Frames: jank.jank16Frames,
    jank33Frames: jank.jank33Frames,
  }
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) return csvCell(value.join('|'))
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value)
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

const CSV_COLUMNS = [
  'timestamp', 'app', 'device', 'runtime', 'fps', 'avgFrameMs', 'p50FrameMs',
  'p95FrameMs', 'maxFrameMs', 'jankFrames', 'jank16Frames', 'jank33Frames',
  'longFrames', 'droppedFrames', 'totalFrames', 'guestBytes', 'jsHeapBytes',
  'history',
] as const

export function performanceCsv(report: Record<string, unknown>): string {
  const header = CSV_COLUMNS.join(',')
  const row = CSV_COLUMNS.map(column => csvCell(report[column])).join(',')
  return `${header}\r\n${row}\r\n`
}

export function performanceJson(report: Record<string, unknown>): string {
  return JSON.stringify(report, null, 2)
}

export const formatPerformanceCsv = performanceCsv
export const formatPerformanceJson = performanceJson
export const performanceToCsv = performanceCsv
export const performanceToJson = performanceJson
export const exportPerformanceCsv = performanceCsv
export const exportPerformanceJson = performanceJson
export const performanceReportCsv = performanceCsv
export const performanceReportJson = performanceJson
export const computeJankFrameCounts = computeJankCounts

export function buildPerformanceExport(report: Record<string, unknown>, format: 'csv' | 'json') {
  const normalized = format === 'csv' ? 'csv' : 'json'
  const stamp = String(report.timestamp || new Date().toISOString()).replace(/[:.]/g, '-')
  return {
    format: normalized,
    filename: `performance-${stamp}.${normalized}`,
    mimeType: normalized === 'csv' ? 'text/csv' : 'application/json',
    content: normalized === 'csv' ? performanceCsv(report) : performanceJson(report),
  }
}

export function allocateMeter() {
  const id = performanceRules.allocate(micros(performance.now()))
  if (!id) throw new Error('Too many active frame counters.')
  return id
}

const oil = performanceRules
const reportText = (n = oil.report_len()) => oilText(oil.bytes, oil.report_offset(), n)

export function frameTimeTier(ms: number): FrameTier {
  const tier = oil.frame_tier(micros(Math.max(0, Number.isFinite(ms) ? ms : 0)))
  return tier >= 2 ? 'poor' : tier === 1 ? 'warn' : 'good'
}

export function readMemorySnapshot(session?: Session, runtime?: string): MemoryStats {
  const out: MemoryStats = {}
  const perfMem = (globalThis.performance as PerformanceWithMemory | undefined)?.memory
  if (perfMem && typeof perfMem === 'object') {
    if (typeof perfMem.usedJSHeapSize === 'number' && Number.isFinite(perfMem.usedJSHeapSize) && perfMem.usedJSHeapSize >= 0) {
      out.jsHeapBytes = Math.round(perfMem.usedJSHeapSize)
    }
    if (typeof perfMem.totalJSHeapSize === 'number' && Number.isFinite(perfMem.totalJSHeapSize) && perfMem.totalJSHeapSize >= 0) {
      out.jsHeapTotalBytes = Math.round(perfMem.totalJSHeapSize)
    }
    if (typeof perfMem.jsHeapSizeLimit === 'number' && Number.isFinite(perfMem.jsHeapSizeLimit) && perfMem.jsHeapSizeLimit >= 0) {
      out.jsHeapLimitBytes = Math.round(perfMem.jsHeapSizeLimit)
    }
  }
  try {
    const guest = session?.memory?.()
    if (typeof guest === 'number' && Number.isFinite(guest) && guest >= 0) {
      out.guestBytes = Math.round(guest)
    } else if (guest && typeof guest === 'object') {
      const bytes = guest.guestBytes ?? guest.usedBytes ?? guest.heapBytes
      if (typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 0) {
        out.guestBytes = Math.round(bytes)
      }
      if (typeof guest.runtime === 'string' && guest.runtime) {
        out.runtime = guest.runtime
      }
    }
  } catch {}
  if (!out.runtime && runtime) out.runtime = runtime
  return out
}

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
  private ring = new Float64Array(FRAME_HISTORY_LIMIT)
  private ringHead = 0
  private ringCount = 0
  private lastFrameAt: number | null = null
  private jankCount = 0
  private longCount = 0
  private droppedCount = 0
  private frameCount = 0
  private jank16Count = 0
  private jank33Count = 0

  constructor() {
    if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', this.visibility)
    this.visibility()
  }
  private visibility = () => {
    const active = this.foreground && !(typeof document !== 'undefined' && document.hidden)
    if (!active) this.lastFrameAt = null
    const act = oil.meter_hide(this.id, active, micros(performance.now()))
    if (act & 1) { clearTimeout(this.timer); this.timer = 0 }
    if (act & 2) this.unschedule()
  }
  focus(active: boolean) { this.foreground = active; this.visibility() }
  private refresh = () => {
    this.timer = 0
    const next = oil.meter_refresh(this.id, this.foreground && !(typeof document !== 'undefined' && document.hidden), micros(performance.now()))
    if (!next) return
    const counter = typeof document !== 'undefined' ? document.getElementById('fps') : null
    if (counter) counter.textContent = reportText()
    if (next > 1) this.timer = Number(setTimeout(this.refresh, oil.fps_window_ms()))
  }
  private tick = () => {
    this.raf = 0
    const act = oil.meter_tick(this.id, micros(performance.now()), !!this.timer)
    if (act & 1) this.timer = Number(setTimeout(this.refresh, oil.fps_window_ms()))
    if (act & 2) this.schedule()
  }
  private schedule() { if (!this.raf && typeof requestAnimationFrame === 'function') this.raf = requestAnimationFrame(this.tick) }
  private unschedule() { if (this.raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.raf); this.raf = 0 }
  private pushInterval(dtMs: number) {
    if (!Number.isFinite(dtMs) || dtMs < 0) return
    this.ring[this.ringHead] = dtMs
    this.ringHead = (this.ringHead + 1) % FRAME_HISTORY_LIMIT
    if (this.ringCount < FRAME_HISTORY_LIMIT) this.ringCount++
    if (dtMs > JANK_FRAME_MS) this.jankCount++
    if (dtMs > LONG_FRAME_MS) this.longCount++
    if (dtMs > JANK_16_7_MS) this.jank16Count++
    if (dtMs > JANK_33_3_MS) this.jank33Count++
    this.droppedCount += oil.estimated_dropped(micros(dtMs))
  }
  get fps(): number { return oil.current_fps(this.id) }
  get jankFrames(): number { return this.jankCount }
  get longFrames(): number { return this.longCount }
  get droppedFrames(): number { return this.droppedCount }
  get totalFrames(): number { return this.frameCount }
  get jank16Frames(): number { return this.jank16Count }
  get jank33Frames(): number { return this.jank33Count }
  get history(): number[] {
    const out: number[] = []
    if (this.ringCount === 0) return out
    const start = this.ringCount < FRAME_HISTORY_LIMIT ? 0 : this.ringHead
    for (let i = 0; i < this.ringCount; i++) {
      out.push(round2(this.ring[(start + i) % FRAME_HISTORY_LIMIT]))
    }
    return out
  }
  input() { if (this.id) oil.record_input(this.id, micros(performance.now())) }
  source() { oil.source_frame(this.id) }
  frame(now = performance.now()) {
    this.frameCount++
    if (this.lastFrameAt !== null) {
      const dt = now - this.lastFrameAt
      if (dt >= 0 && Number.isFinite(dt)) this.pushInterval(dt)
    }
    this.lastFrameAt = now
    if (this.id && oil.rendered_frame(this.id, micros(now))) this.schedule()
  }
  recordFrame(dtMs: number, now = performance.now()) {
    if (!Number.isFinite(dtMs) || dtMs < 0) return
    this.frameCount++
    this.pushInterval(dtMs)
    this.lastFrameAt = now
  }
  reset() {
    this.ring.fill(0)
    this.ringHead = 0
    this.ringCount = 0
    this.lastFrameAt = null
    this.jankCount = 0
    this.longCount = 0
    this.droppedCount = 0
    this.frameCount = 0
    this.jank16Count = 0
    this.jank33Count = 0
  }
  snapshot(options?: { session?: Session, runtime?: string }): FrameTelemetry {
    const history = this.history
    const n = history.length
    let sum = 0
    let maxFrameMs = 0
    for (let i = 0; i < n; i++) {
      const v = history[i]
      sum += v
      if (v > maxFrameMs) maxFrameMs = v
    }
    const avgFrameMs = n > 0 ? round2(sum / n) : 0
    const sorted = n > 0 ? history.slice().sort((a, b) => a - b) : []
    const p50FrameMs = n > 0 ? round2(sorted[Math.floor((n - 1) * 0.5)]) : 0
    const p95FrameMs = n > 0 ? round2(sorted[Math.floor((n - 1) * 0.95)]) : 0
    const oilFps = this.fps
    const now = performance.now()
    const stale = this.lastFrameAt !== null && (now - this.lastFrameAt) > 2000
    const fps = oilFps > 0 ? oilFps : (!stale && avgFrameMs > 0 ? Math.round((1000 / avgFrameMs) * 10) / 10 : 0)
    const mem = readMemorySnapshot(options?.session, options?.runtime)
    const result: FrameTelemetry = {
      fps,
      avgFrameMs,
      p50FrameMs,
      p95FrameMs,
      maxFrameMs: round2(maxFrameMs),
      jankFrames: this.jankCount,
      longFrames: this.longCount,
      droppedFrames: this.droppedCount,
      totalFrames: this.frameCount,
      jank16Frames: this.jank16Count,
      jank33Frames: this.jank33Count,
      over16Frames: this.jank16Count,
      over33Frames: this.jank33Count,
      history,
    }
    if (mem.jsHeapBytes !== undefined) result.jsHeapBytes = mem.jsHeapBytes
    if (mem.jsHeapTotalBytes !== undefined) result.jsHeapTotalBytes = mem.jsHeapTotalBytes
    if (mem.jsHeapLimitBytes !== undefined) result.jsHeapLimitBytes = mem.jsHeapLimitBytes
    if (mem.guestBytes !== undefined) result.guestBytes = mem.guestBytes
    if (mem.runtime !== undefined) result.runtime = mem.runtime
    return result
  }
  dispose() {
    if (!this.id) return
    if (typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', this.visibility)
    this.unschedule(); clearTimeout(this.timer); oil.release(this.id); this.id = 0
  }
  async sample(duration: number, options?: SampleOptions): Promise<Record<string, unknown>> {
    const id = this.id
    if (!oil.sample_begin(id, micros(performance.now())))
      throw new Error('This frame counter is unavailable or already sampling.')
    try {
      this.schedule(); await delay(duration)
      const base = JSON.parse(reportText(oil.sample_report(id, micros(performance.now()), !(typeof document !== 'undefined' && document.hidden)))) as Record<string, unknown>
      if (!options?.detailed) return base
      const stats = this.snapshot({ session: options.session, runtime: options.runtime })
      const memory: MemoryStats = {}
      if (stats.jsHeapBytes !== undefined) memory.jsHeapBytes = stats.jsHeapBytes
      if (stats.jsHeapTotalBytes !== undefined) memory.jsHeapTotalBytes = stats.jsHeapTotalBytes
      if (stats.jsHeapLimitBytes !== undefined) memory.jsHeapLimitBytes = stats.jsHeapLimitBytes
      if (stats.guestBytes !== undefined) memory.guestBytes = stats.guestBytes
      if (stats.runtime !== undefined) memory.runtime = stats.runtime
      const p50 = typeof base.medianFrameMs === 'number' ? base.medianFrameMs : stats.p50FrameMs
      const p95 = typeof base.p95FrameMs === 'number' ? base.p95FrameMs : stats.p95FrameMs
      return {
        ...base,
        detailed: true,
        avgFrameMs: stats.avgFrameMs,
        p50FrameMs: p50,
        p95FrameMs: p95,
        maxFrameMs: stats.maxFrameMs,
        jankFrames: stats.jankFrames,
        jank16Frames: stats.jank16Frames,
        jank33Frames: stats.jank33Frames,
        over16Frames: stats.over16Frames,
        over33Frames: stats.over33Frames,
        longFrames: stats.longFrames,
        droppedFrames: stats.droppedFrames,
        history: stats.history,
        memory,
        ...(stats.jsHeapBytes !== undefined ? { jsHeapBytes: stats.jsHeapBytes } : {}),
        ...(stats.guestBytes !== undefined ? { guestBytes: stats.guestBytes } : {}),
      }
    } finally { if (oil.sample_finish_end(id, !!this.id)) this.unschedule() }
  }
}
