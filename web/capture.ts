import { $, notice } from './dom'
import makeCapture from '../runtime/wasm/capture.mjs'
import makeStateCodec from '../runtime/wasm/state-codec.mjs'
import type { Device, Display } from './types'

export type FramedDeviceSpec = Pick<Device, 'id' | 'os' | 'shell' | 'brand' | 'name' | 'hinges'>
export type FramedDisplaySpec = Pick<Display, 'width' | 'height' | 'px' | 'py' | 'radius' | 'landscape' | 'pad' | 'open'>

export type RecordingStatus = {
  recording: boolean
  paused: boolean
  startedAt: number | null
  elapsedMs: number
  durationMs: number
  frameCount: number
  mimeType: string | null
  name: string | null
}
export type RecordingControlResult = RecordingStatus & { ok: boolean }
export type RecordingArtifact = {
  ok: boolean
  recording: boolean
  size: number
  bytes: number
  mimeType: string | null
  durationMs: number
  frameCount: number
  filename: string | null
  dataBase64?: string
}
type ActiveRecording = {
  stop: () => void
  pause: () => void
  resume: () => void
  toggle: () => void
  elapsed: () => number
  startedAt: number
  name: string
  mimeType: string
  readonly paused: boolean
  readonly frameCount: number
  frames: HTMLCanvasElement[]
  finished: Promise<{ blob: Blob | null, mimeType: string, suffix: string, durationMs: number }>
}

let active: ActiveRecording | undefined
let lastFrames: HTMLCanvasElement[] = []
const MAX_INLINE_RECORD_BYTES = 24 * 1024 * 1024
const messages = makeCapture(new Proxy({ notice }, { get: (h: Record<string, Function>, k: string) => h[k] ?? (() => {}) }))
const captureCodec = makeStateCodec({})

function save(file: Blob, name: string) {
  const url = URL.createObjectURL(file), a = document.createElement('a')
  a.href = url; a.download = name; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}
function bytesToBase64(bytes: Uint8Array): string {
  let out = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(out)
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, rad)
    return
  }
  ctx.moveTo(x + rad, y)
  ctx.lineTo(x + w - rad, y)
  if (rad > 0) ctx.arcTo(x + w, y, x + w, y + rad, rad)
  ctx.lineTo(x + w, y + h - rad)
  if (rad > 0) ctx.arcTo(x + w, y + h, x + w - rad, y + h, rad)
  ctx.lineTo(x + rad, y + h)
  if (rad > 0) ctx.arcTo(x, y + h, x, y + h - rad, rad)
  ctx.lineTo(x, y + rad)
  if (rad > 0) ctx.arcTo(x, y, x + rad, y, rad)
  ctx.closePath()
}

function makeLinear(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  stops: [number, string][],
  fallback: string,
): string | CanvasGradient {
  if (typeof ctx.createLinearGradient !== 'function') return fallback
  const g = ctx.createLinearGradient(x0, y0, x1, y1)
  if (!g || typeof g.addColorStop !== 'function') return fallback
  for (const [offset, color] of stops) g.addColorStop(offset, color)
  return g
}

function drawCameraLens(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number) {
  ctx.save()
  ctx.beginPath()
  ctx.arc(cx, cy, radius, 0, Math.PI * 2)
  if (typeof ctx.createRadialGradient === 'function') {
    const grad = ctx.createRadialGradient(
      cx + radius * 0.2,
      cy - radius * 0.25,
      radius * 0.1,
      cx,
      cy,
      radius,
    )
    grad.addColorStop(0, '#2a3d5a')
    grad.addColorStop(0.38, '#121826')
    grad.addColorStop(0.75, '#090c13')
    grad.addColorStop(1, '#1a1d26')
    ctx.fillStyle = grad
  } else {
    ctx.fillStyle = '#141c2c'
  }
  ctx.fill()
  ctx.restore()
}

export function renderFramedScreenshot(
  screenCanvas: HTMLCanvasElement,
  device: FramedDeviceSpec,
  display: FramedDisplaySpec,
  dark = false,
): HTMLCanvasElement {
  const sw = Math.max(1, Math.round(screenCanvas.width || display.px || display.width || 390))
  const sh = Math.max(1, Math.round(screenCanvas.height || display.py || display.height || 844))
  const logicalW = display.width > 0 ? display.width : sw
  const scale = Math.max(0.5, Math.min(4, sw / logicalW))
  const landscape = !!display.landscape || sw > sh
  const isPad = !!display.pad
  const isHome = device.shell === 'home'
  const isIOS = device.os === 'ios'

  const bezel = Math.max(8, Math.round((isPad ? 18 : 13) * scale))
  const topExtra = isHome && !landscape ? Math.round(30 * scale) : 0
  const bottomExtra = isHome && !landscape ? Math.round(46 * scale) : 0
  const leftExtra = isHome && landscape ? Math.round(30 * scale) : 0
  const rightExtra = isHome && landscape ? Math.round(46 * scale) : 0

  const padX = Math.max(20, Math.round(34 * scale))
  const padY = Math.max(24, Math.round(38 * scale))
  const frameW = sw + bezel * 2 + leftExtra + rightExtra
  const frameH = sh + bezel * 2 + topExtra + bottomExtra
  const outW = frameW + padX * 2
  const outH = frameH + padY * 2

  const fx = padX
  const fy = padY
  const sx = fx + bezel + leftExtra
  const sy = fy + bezel + topExtra

  const screenR = Math.max(0, Math.min(Math.round((display.radius || 0) * scale), Math.min(sw, sh) / 2))
  const outerR = Math.min(screenR + bezel, Math.min(frameW, frameH) / 2)
  const edgeInset = Math.max(1.5, Math.round(1.5 * scale))
  const rimInset = Math.max(3, Math.round(4 * scale))

  const out = document.createElement('canvas')
  out.width = outW
  out.height = outH
  const ctx = out.getContext('2d')!

  // Side hardware buttons (drawn behind chassis edge so they protrude cleanly)
  if (!landscape && !isPad) {
    const btnW = Math.max(3, Math.round(3.5 * scale))
    const btnR = Math.max(1.5, Math.round(2 * scale))
    const btnFill = dark ? '#3c3e47' : '#6c6f7a'
    const drawSideButton = (bx: number, by: number, bw: number, bh: number) => {
      ctx.save()
      roundedRectPath(ctx, bx, by, bw, bh, btnR)
      ctx.fillStyle = makeLinear(ctx, bx, by, bx + bw, by, [
        [0, dark ? '#2a2c33' : '#4a4c56'],
        [0.45, dark ? '#6e717c' : '#9b9ea8'],
        [1, dark ? '#1d1f24' : '#33353d'],
      ], btnFill)
      ctx.fill()
      ctx.restore()
    }
    if (isIOS) {
      // Right: power button
      drawSideButton(fx + frameW - 1, fy + Math.round(frameH * 0.27), btnW + 1, Math.round(frameH * 0.11))
      // Left: silent/action + volume up + volume down
      drawSideButton(fx - btnW, fy + Math.round(frameH * 0.14), btnW + 1, Math.round(frameH * 0.04))
      drawSideButton(fx - btnW, fy + Math.round(frameH * 0.22), btnW + 1, Math.round(frameH * 0.072))
      drawSideButton(fx - btnW, fy + Math.round(frameH * 0.315), btnW + 1, Math.round(frameH * 0.072))
    } else {
      // Android: right power + volume rocker
      drawSideButton(fx + frameW - 1, fy + Math.round(frameH * 0.25), btnW + 1, Math.round(frameH * 0.07))
      drawSideButton(fx + frameW - 1, fy + Math.round(frameH * 0.36), btnW + 1, Math.round(frameH * 0.13))
    }
  }

  // Outer metallic chassis with subtle multi-tier drop shadow
  ctx.save()
  ctx.shadowColor = dark ? 'rgba(0, 0, 0, 0.58)' : 'rgba(16, 18, 42, 0.28)'
  ctx.shadowBlur = Math.round(28 * scale)
  ctx.shadowOffsetX = 0
  ctx.shadowOffsetY = Math.round(14 * scale)
  roundedRectPath(ctx, fx, fy, frameW, frameH, outerR)
  ctx.fillStyle = makeLinear(
    ctx,
    fx,
    fy,
    fx + frameW,
    fy + frameH,
    dark
      ? [[0, '#4d4e58'], [0.22, '#24252c'], [0.5, '#121318'], [0.78, '#30323a'], [1, '#1d1f24']]
      : [[0, '#787a86'], [0.2, '#3d3f4a'], [0.36, '#5c606d'], [0.6, '#1a1c22'], [0.85, '#7a7d88'], [1, '#34373e']],
    dark ? '#23242b' : '#4a4c56',
  )
  ctx.fill()
  ctx.restore()

  // Metallic chamfer edge
  ctx.save()
  roundedRectPath(
    ctx,
    fx + edgeInset,
    fy + edgeInset,
    frameW - edgeInset * 2,
    frameH - edgeInset * 2,
    Math.max(0, outerR - edgeInset),
  )
  ctx.fillStyle = makeLinear(
    ctx,
    fx,
    fy,
    fx + frameW,
    fy + frameH * 0.35,
    dark
      ? [[0, '#6a6c74'], [0.18, '#2d2f36'], [0.55, '#181a1f'], [0.92, '#4a4c54'], [1, '#686a72']]
      : [[0, '#c7c8cc'], [0.14, '#50525a'], [0.3, '#979ba2'], [0.55, '#26282c'], [0.92, '#92959c'], [1, '#b6b8bc']],
    '#52545c',
  )
  ctx.fill()
  ctx.restore()

  // Inner black glass rim
  ctx.save()
  roundedRectPath(
    ctx,
    fx + rimInset,
    fy + rimInset,
    frameW - rimInset * 2,
    frameH - rimInset * 2,
    Math.max(0, outerR - rimInset),
  )
  ctx.fillStyle = '#08090b'
  ctx.fill()
  ctx.restore()

  // Clipped screen framebuffer + cutout overlay
  ctx.save()
  roundedRectPath(ctx, sx, sy, sw, sh, screenR)
  ctx.clip()
  ctx.fillStyle = dark ? '#0b0c10' : '#ffffff'
  ctx.fillRect(sx, sy, sw, sh)
  ctx.drawImage(screenCanvas, sx, sy, sw, sh)

  // Screen cutout (Dynamic Island / Notch / Punch-hole)
  const hideSamsungCutout = !!display.open && device.brand === 'Samsung'
  if (!hideSamsungCutout) {
    if (device.shell === 'island') {
      const iw = Math.round((landscape ? 36 : 124) * scale)
      const ih = Math.round((landscape ? 124 : 36) * scale)
      const ix = landscape ? sx + Math.round(11 * scale) : sx + Math.round((sw - iw) / 2)
      const iy = landscape ? sy + Math.round((sh - ih) / 2) : sy + Math.round(11 * scale)
      roundedRectPath(ctx, ix, iy, iw, ih, Math.min(iw, ih) / 2)
      ctx.fillStyle = '#050608'
      ctx.fill()
      const lensR = Math.max(2.5, Math.round(5.5 * scale))
      const lx = landscape ? ix + iw / 2 : ix + iw - Math.round(18 * scale)
      const ly = landscape ? iy + ih - Math.round(18 * scale) : iy + ih / 2
      drawCameraLens(ctx, lx, ly, lensR)
    } else if (device.shell === 'notch') {
      const nw = landscape ? Math.round(31 * scale) : Math.round(sw * 0.46)
      const nh = landscape ? Math.round(sh * 0.46) : Math.round(31 * scale)
      const nx = landscape ? sx : sx + Math.round((sw - nw) / 2)
      const ny = landscape ? sy + Math.round((sh - nh) / 2) : sy
      const nr = Math.round(20 * scale)
      ctx.beginPath()
      if (landscape) {
        ctx.moveTo(nx, ny)
        ctx.lineTo(nx + nw - nr, ny)
        ctx.arcTo(nx + nw, ny, nx + nw, ny + nr, nr)
        ctx.lineTo(nx + nw, ny + nh - nr)
        ctx.arcTo(nx + nw, ny + nh, nx + nw - nr, ny + nh, nr)
        ctx.lineTo(nx, ny + nh)
      } else {
        ctx.moveTo(nx, ny)
        ctx.lineTo(nx + nw, ny)
        ctx.lineTo(nx + nw, ny + nh - nr)
        ctx.arcTo(nx + nw, ny + nh, nx + nw - nr, ny + nh, nr)
        ctx.lineTo(nx + nr, ny + nh)
        ctx.arcTo(nx, ny + nh, nx, ny + nh - nr, nr)
      }
      ctx.closePath()
      ctx.fillStyle = '#050608'
      ctx.fill()
    } else if (device.shell === 'punch') {
      const pr = Math.max(4, Math.round(8 * scale))
      const px = landscape ? sx + Math.round(16 * scale) : sx + Math.round(sw / 2)
      const py = landscape ? sy + Math.round(sh / 2) : sy + Math.round(16 * scale)
      ctx.beginPath()
      ctx.arc(px, py, pr, 0, Math.PI * 2)
      ctx.fillStyle = '#050608'
      ctx.fill()
      drawCameraLens(ctx, px, py, pr * 0.62)
    }
  }
  ctx.restore()

  // Classic Home button ring (iPhone SE / Touch ID chassis)
  if (isHome) {
    const hr = Math.round(22 * scale)
    const hx = landscape ? fx + frameW - Math.round((bezel + rightExtra) / 2) : fx + Math.round(frameW / 2)
    const hy = landscape ? fy + Math.round(frameH / 2) : fy + frameH - Math.round((bezel + bottomExtra) / 2)
    ctx.save()
    ctx.beginPath()
    ctx.arc(hx, hy, hr, 0, Math.PI * 2)
    ctx.fillStyle = '#111216'
    ctx.fill()
    ctx.lineWidth = Math.max(1.5, 2 * scale)
    ctx.strokeStyle = '#3c3e45'
    ctx.stroke()
    ctx.restore()
  }

  // Subtle screen inner bezel hairline
  ctx.save()
  roundedRectPath(ctx, sx, sy, sw, sh, screenR)
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)'
  ctx.lineWidth = Math.max(1, scale * 0.65)
  ctx.stroke()
  ctx.restore()

  return out
}

export function screenshot(canvas: HTMLCanvasElement | null | undefined, name: string) {
  if (!canvas) return notice(messages.screenshot_notice(false, false))
  canvas.toBlob(blob => {
    const issue = messages.screenshot_notice(true, !!blob)
    if (issue || !blob) return notice(issue)
    save(blob, name + '.png')
    notice('Screenshot saved · ' + canvas.width + ' × ' + canvas.height)
  })
}

export function framedScreenshot(
  canvas: HTMLCanvasElement | null | undefined,
  device: FramedDeviceSpec,
  display: FramedDisplaySpec,
  dark: boolean,
  name: string,
) {
  if (!canvas) return notice(messages.screenshot_notice(false, false))
  const framed = renderFramedScreenshot(canvas, device, display, dark)
  framed.toBlob(blob => {
    const issue = messages.screenshot_notice(true, !!blob)
    if (issue || !blob) return notice(issue)
    save(blob, name + '-framed.png')
    notice('Framed screenshot saved · ' + framed.width + ' × ' + framed.height)
  })
}

export async function copyScreenshot(
  canvas: HTMLCanvasElement | null | undefined,
  label = 'Screenshot',
): Promise<boolean> {
  if (!canvas) {
    notice(messages.screenshot_notice(false, false))
    return false
  }
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(b => resolve(b), 'image/png'))
  const issue = messages.screenshot_notice(true, !!blob)
  if (issue || !blob) {
    notice(issue)
    return false
  }
  const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
  const Item = typeof ClipboardItem === 'function' ? ClipboardItem : undefined
  if (!clip || typeof clip.write !== 'function' || !Item) {
    notice('Clipboard image copy is unavailable in this browser.')
    return false
  }
  try {
    await clip.write([new Item({ 'image/png': blob })])
    notice(`${label} copied · ${canvas.width} × ${canvas.height}`)
    return true
  } catch {
    notice('Could not copy PNG to clipboard.')
    return false
  }
}

export function isRecording(): boolean { return !!active }

function formatClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  return Math.floor(totalSec / 60) + ':' + String(totalSec % 60).padStart(2, '0')
}

export function getRecordingStatus(): RecordingStatus {
  if (!active) {
    return {
      recording: false, paused: false, startedAt: null, elapsedMs: 0, durationMs: 0,
      frameCount: 0, mimeType: null, name: null,
    }
  }
  const elapsedMs = Math.max(0, active.elapsed())
  return {
    recording: true,
    paused: !!active.paused,
    startedAt: active.startedAt,
    elapsedMs,
    durationMs: elapsedMs,
    frameCount: active.frameCount,
    mimeType: active.mimeType || null,
    name: active.name,
  }
}

export function isRecordingPaused(): boolean { return !!active?.paused }

export function pauseRecording(): RecordingControlResult {
  if (!active) return { ok: false, ...getRecordingStatus() }
  active.pause()
  return { ok: true, ...getRecordingStatus() }
}

export function resumeRecording(): RecordingControlResult {
  if (!active) return { ok: false, ...getRecordingStatus() }
  active.resume()
  return { ok: true, ...getRecordingStatus() }
}

export function toggleRecordingPause(): RecordingControlResult {
  if (!active) return { ok: false, ...getRecordingStatus() }
  active.toggle()
  return { ok: true, ...getRecordingStatus() }
}

export const toggleRecordPause = toggleRecordingPause

export function stopRecording() { active?.stop() }

/* -------------------------------------------------------------------------- */
/* Wave 8 · PNG Strip Layout & Export Helpers                                 */
/* -------------------------------------------------------------------------- */

export type PngStripOptions = {
  columns?: number
  gap?: number
  padding?: number
  background?: string
}

export type PngStripLayout = {
  width: number
  height: number
  columns: number
  rows: number
  frameWidth: number
  frameHeight: number
  gap: number
  padding: number
  frames: { index: number, x: number, y: number, width: number, height: number }[]
}

export function computePngStripLayout(
  frameWidth: number,
  frameHeight: number,
  frameCount: number,
  options: PngStripOptions = {},
): PngStripLayout {
  const fw = Math.max(1, Math.round(Number.isFinite(frameWidth) ? frameWidth : 1))
  const fh = Math.max(1, Math.round(Number.isFinite(frameHeight) ? frameHeight : 1))
  const count = Math.max(0, Math.trunc(Number.isFinite(frameCount) ? frameCount : 0))
  const gap = Math.max(0, Math.round(Number.isFinite(options.gap) ? Number(options.gap) : 4))
  const padding = Math.max(0, Math.round(Number.isFinite(options.padding) ? Number(options.padding) : 0))
  const requestedColumns = Number.isFinite(options.columns) ? Math.max(1, Math.trunc(Number(options.columns))) : 0
  const columns = requestedColumns || Math.max(1, count || 1)
  const stored = Number(captureCodec.strip_layout(fw, fh, count, columns, gap, padding))
  const field = (index: number) => Number(captureCodec.strip_field(index))
  const widthOut = field(0)
  const heightOut = field(1)
  const columnsOut = field(2)
  const rowsOut = field(3)
  const frameWidthOut = field(4)
  const frameHeightOut = field(5)
  const gapOut = field(6)
  const paddingOut = field(7)
  const frameField = (index: number, fieldIndex: number) => Number(captureCodec.strip_frame_field(index, fieldIndex))
  const frames = Array.from({ length: count }, (_, index) => {
    if (index < stored) {
      return {
        index: frameField(index, 0),
        x: frameField(index, 1),
        y: frameField(index, 2),
        width: frameField(index, 3),
        height: frameField(index, 4),
      }
    }
    return {
      index,
      x: paddingOut + (index % columnsOut) * (frameWidthOut + gapOut),
      y: paddingOut + Math.floor(index / columnsOut) * (frameHeightOut + gapOut),
      width: frameWidthOut,
      height: frameHeightOut,
    }
  })
  return {
    width: widthOut,
    height: heightOut,
    columns: columnsOut,
    rows: rowsOut,
    frameWidth: frameWidthOut,
    frameHeight: frameHeightOut,
    gap: gapOut,
    padding: paddingOut,
    frames,
  }
}

export function renderPngStrip(
  frames: readonly (HTMLCanvasElement | CanvasImageSource)[],
  options: PngStripOptions = {},
): HTMLCanvasElement | null {
  if (!frames.length || typeof document === 'undefined' || typeof document.createElement !== 'function') return null
  const first = frames[0] as { width?: number, height?: number, videoWidth?: number, videoHeight?: number }
  const frameWidth = Number(first?.width || first?.videoWidth || 0)
  const frameHeight = Number(first?.height || first?.videoHeight || 0)
  if (!(frameWidth > 0) || !(frameHeight > 0)) return null
  const layout = computePngStripLayout(frameWidth, frameHeight, frames.length, options)
  const canvas = document.createElement('canvas')
  canvas.width = layout.width
  canvas.height = layout.height
  const ctx = canvas.getContext?.('2d')
  if (!ctx) return canvas
  if (ctx.fillStyle !== undefined) ctx.fillStyle = options.background || '#0b0c10'
  ctx.fillRect?.(0, 0, layout.width, layout.height)
  for (let i = 0; i < layout.frames.length; i++) {
    const cell = layout.frames[i]
    try { ctx.drawImage(frames[i] as CanvasImageSource, cell.x, cell.y, cell.width, cell.height) } catch {}
  }
  return canvas
}

export function recordingFileExtension(mimeType: string | null | undefined): string {
  return captureCodec.recording_file_extension(String(mimeType || ''))
}

export function recordingFileName(name: string, mimeType: string | null | undefined): string {
  return captureCodec.recording_file_name(String(name ?? ''), String(mimeType || ''))
}

export const buildWebmFilename = recordingFileName

export function exportPngStrip(
  frames: readonly (HTMLCanvasElement | CanvasImageSource)[],
  name: string,
  options: PngStripOptions = {},
): Promise<{ ok: boolean, size: number, filename: string }> {
  return new Promise(resolve => {
    const canvas = renderPngStrip(frames, options)
    if (!canvas) {
      resolve({ ok: false, size: 0, filename: name + '-strip.png' })
      return
    }
    const finish = (blob: Blob | null) => {
      if (!blob) {
        resolve({ ok: false, size: 0, filename: name + '-strip.png' })
        return
      }
      try { save(blob, name + '-strip.png') } catch {}
      resolve({ ok: true, size: blob.size, filename: name + '-strip.png' })
    }
    if (typeof canvas.toBlob === 'function') canvas.toBlob(finish, 'image/png')
    else finish(null)
  })
}

export const downloadPngStrip = exportPngStrip
export const pngStripLayout = computePngStripLayout
export const buildPngStrip = renderPngStrip

export function exportRecordingPngStrip(
  nameOrFrames?: string | readonly HTMLCanvasElement[],
  options: PngStripOptions = {},
  frames?: readonly HTMLCanvasElement[],
) {
  const explicit = Array.isArray(nameOrFrames) ? nameOrFrames as readonly HTMLCanvasElement[] : frames
  const name = typeof nameOrFrames === 'string' ? nameOrFrames : active?.name || 'recording'
  return exportPngStrip(explicit ?? active?.frames ?? lastFrames, name, options)
}

export const exportRecordingStrip = exportRecordingPngStrip

export function getRecordingFrames(): readonly HTMLCanvasElement[] {
  return active?.frames ?? lastFrames
}

export function startRecording(
  capture: () => HTMLCanvasElement | null | undefined,
  name: string,
  options: { autoDownload?: boolean } = {},
): { ok: boolean, recording: boolean, alreadyRecording?: boolean, paused: boolean, startedAt: number | null, frameCount: number, mimeType: string | null, name: string | null, error?: string } {
  if (active) {
    return {
      ok: true,
      recording: true,
      alreadyRecording: true,
      paused: !!active.paused,
      startedAt: active.startedAt,
      frameCount: active.frameCount,
      mimeType: active.mimeType || null,
      name: active.name,
    }
  }
  const autoDownload = options.autoDownload !== false
  let frame: ReturnType<typeof capture>, ctx: CanvasRenderingContext2D
  let stream: MediaStream | undefined, recorder: MediaRecorder | undefined
  let raf: number | undefined, ticker: number | undefined
  let resolved = false
  let chosenMime = ''
  const startedAt = Date.now()
  const recordCodec = makeStateCodec({})
  recordCodec.record_reset()
  recordCodec.record_start(startedAt)
  const elapsed = () => Math.max(0, Number(recordCodec.record_elapsed(Date.now())))
  let resolveFinished!: (v: { blob: Blob | null, mimeType: string, suffix: string, durationMs: number }) => void
  const finished = new Promise<{ blob: Blob | null, mimeType: string, suffix: string, durationMs: number }>(r => {
    resolveFinished = r
  })
  const settle = (blob: Blob | null, mimeType: string, suffix: string) => {
    if (resolved) return
    resolved = true
    resolveFinished({ blob, mimeType, suffix, durationMs: elapsed() })
  }
  const canvas = document.createElement('canvas'), control = $('record'), time = document.createTextNode('0:00'), parts: Blob[] = []
  const badge = control && typeof Element !== 'undefined' && typeof document.createElement === 'function' ? document.createElement('span') : null
  if (badge) {
    badge.className = 'rec-frames'
    badge.setAttribute('aria-hidden', 'true')
    badge.textContent = '0f'
  }
  let lastPaused = false
  function syncChrome() {
    time.textContent = formatClock(elapsed())
    if (badge) badge.textContent = (current?.frameCount ?? 0) + 'f'
    if (!control) return
    const pausedNow = !!current?.paused
    if (pausedNow !== lastPaused) {
      lastPaused = pausedNow
      control.classList?.toggle?.('paused', pausedNow)
    }
    control.setAttribute?.('data-paused', String(pausedNow))
    control.setAttribute?.('data-frames', String(current?.frameCount ?? 0))
  }
  function recording(on: boolean) {
    if (!control) return
    const title = messages.record_title(on)
    control.classList?.toggle?.('on', on); control.title = title; control.setAttribute?.('aria-label', title)
    if (on) {
      control.append?.(time)
      if (badge) control.append?.(badge)
      syncChrome()
    } else {
      time.remove?.()
      badge?.remove?.()
      if (lastPaused) {
        lastPaused = false
        control.classList?.toggle?.('paused', false)
      }
      control.setAttribute?.('data-paused', 'false')
    }
  }
  let current: ActiveRecording | undefined
  const pauseActive = () => {
    if (recordCodec.record_paused()) return
    if (!recordCodec.record_pause(Date.now())) return
    try {
      const media = recorder as (MediaRecorder & { pause?: () => void }) | undefined
      if (media && typeof media.pause === 'function' && media.state === 'recording') media.pause()
    } catch {}
    syncChrome()
  }
  const resumeActive = () => {
    if (!recordCodec.record_paused()) return
    if (!recordCodec.record_resume(Date.now())) return
    try {
      const media = recorder as (MediaRecorder & { resume?: () => void }) | undefined
      if (media && typeof media.resume === 'function' && media.state === 'paused') media.resume()
    } catch {}
    syncChrome()
  }
  const toggleActive = () => {
    const wasPaused = recordCodec.record_paused()
    if (!recordCodec.record_toggle(Date.now())) return
    try {
      const media = recorder as (MediaRecorder & { pause?: () => void, resume?: () => void }) | undefined
      if (wasPaused) {
        if (media && typeof media.resume === 'function' && media.state === 'paused') media.resume()
      } else if (media && typeof media.pause === 'function' && media.state === 'recording') media.pause()
    } catch {}
    syncChrome()
  }
  const policy = makeCapture({
    notice, now_ms: Date.now,
    supported: (mime: string) => window.MediaRecorder.isTypeSupported?.(mime),
    paint: (x: number, y: number, w: number, h: number, d: number) => {
      ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.drawImage(frame!, x / (2 * d), y / (2 * d), w / d, h / d)
    },
    open_video(mime: string, fps: number, videoBitsPerSecond: number, slice: number) {
      chosenMime = mime
      stream = canvas.captureStream(fps)
      const video = recorder = new window.MediaRecorder(stream, { mimeType: mime || undefined, videoBitsPerSecond })
      video.ondataavailable = ({ data }) => { if (policy.chunk(data.size)) parts.push(data) }
      video.onstop = () => {
        const type = video.mimeType || parts[0]?.type || mime, suffix = policy.finish(parts.length, type)
        const blob = suffix ? new Blob(parts, { type }) : null
        if (blob && autoDownload) save(blob, recordingFileName(name, suffix || type))
        settle(blob, type, suffix)
      }
      video.onerror = () => { policy.failed(); settle(null, chosenMime, '') }
      video.start(slice)
    },
    elapsed: (minutes: number, seconds: number) => { time.textContent = minutes + ':' + String(seconds).padStart(2, '0') },
    release(stop: boolean) {
      if (raf !== undefined) cancelAnimationFrame(raf)
      if (ticker !== undefined) clearInterval(ticker)
      if (stop && recorder && recorder.state !== 'inactive') { try { recorder.stop() } catch { settle(null, chosenMime, '') } }
      else if (!recorder || recorder.state === 'inactive') {
        if (!parts.length) settle(null, chosenMime, '')
      }
      stream?.getTracks().forEach(track => track.stop())
      if (current && active === current) {
        if (recordCodec.record_recording()) recordCodec.record_stop(Date.now())
        lastFrames = current.frames.slice()
        active = undefined
        recording(false)
      }
    },
  })
  const stopActive = () => {
    if (recordCodec.record_recording()) recordCodec.record_stop(Date.now())
    policy.stop()
  }
  const MAX_STRIP_FRAMES = 12
  function captureThumbnail(src: HTMLCanvasElement | null | undefined) {
    if (!src || !current || current.frames.length >= MAX_STRIP_FRAMES) return
    try {
      const width = src.width || 0, height = src.height || 0
      if (!(width > 0) || !(height > 0)) return
      const size = Number(captureCodec.thumbnail_size(width, height))
      if (!size) return
      const tw = Math.floor(size / 4294967296)
      const th = size % 4294967296
      if (!(tw > 0) || !(th > 0)) return
      const thumb = document.createElement('canvas')
      thumb.width = tw
      thumb.height = th
      thumb.getContext?.('2d')?.drawImage?.(src, 0, 0, thumb.width, thumb.height)
      current.frames.push(thumb)
    } catch {}
  }
  function draw() {
    if (!policy.live()) return
    try {
      frame = capture()
      if (!recordCodec.record_paused() && current && frame) {
        const width = frame.width || 0, height = frame.height || 0
        if (width > 0 && height > 0) {
          const thumbnails = Number(recordCodec.record_thumbnail_count())
          recordCodec.record_frame(width, height)
          if (Number(recordCodec.record_thumbnail_count()) > thumbnails) captureThumbnail(frame)
          syncChrome()
        }
      }
      if (policy.frame(frame?.width || 0, frame?.height || 0)) raf = requestAnimationFrame(draw)
    }
    catch { policy.failed() }
  }
  try {
    frame = capture()
    const w = frame?.width || 0, h = frame?.height || 0
    if (w && h && window.MediaRecorder) { canvas.width = w; canvas.height = h; ctx = canvas.getContext('2d', { alpha: false })! }
    const interval = policy.begin(w, h, !!window.MediaRecorder)
    if (!interval) {
      settle(null, '', '')
      return { ok: false, recording: false, paused: false, startedAt: null, frameCount: 0, mimeType: null, name: null, error: 'Screen recording could not be started.' }
    }
    current = {
      stop: stopActive, pause: pauseActive, resume: resumeActive, toggle: toggleActive, elapsed,
      startedAt, name, mimeType: chosenMime,
      get paused() { return !!recordCodec.record_paused() },
      get frameCount() { return Number(recordCodec.record_frame_count()) },
      frames: [], finished,
    }
    active = current
    recording(true)
    const tick = () => {
      if (!current || !policy.live()) return
      if (recordCodec.record_paused()) return
      syncChrome()
      if (elapsed() >= 300000) stopActive()
    }
    ticker = window.setInterval(tick, interval)
    raf = requestAnimationFrame(draw)
    return { ok: true, recording: true, paused: false, startedAt, frameCount: 0, mimeType: chosenMime || null, name }
  } catch (err) {
    policy.failed()
    settle(null, chosenMime, '')
    return { ok: false, recording: false, paused: false, startedAt: null, frameCount: 0, mimeType: null, name: null, error: String(err) }
  }
}

export async function stopRecordingAsync(): Promise<RecordingArtifact> {
  const current = active
  if (!current) {
    return { ok: true, recording: false, size: 0, bytes: 0, mimeType: null, durationMs: 0, frameCount: 0, filename: null }
  }
  current.stop()
  const result = await Promise.race([
    current.finished,
    new Promise<{ blob: Blob | null, mimeType: string, suffix: string, durationMs: number }>(resolve =>
      setTimeout(() => resolve({ blob: null, mimeType: current.mimeType, suffix: '', durationMs: current.elapsed() }), 3000)
    ),
  ])
  const size = result.blob?.size ?? 0
  let dataBase64: string | undefined
  if (result.blob && size > 0 && size <= MAX_INLINE_RECORD_BYTES && typeof result.blob.arrayBuffer === 'function') {
    dataBase64 = bytesToBase64(new Uint8Array(await result.blob.arrayBuffer()))
  }
  return {
    ok: true,
    recording: false,
    size,
    bytes: size,
    mimeType: result.mimeType || null,
    durationMs: result.durationMs,
    frameCount: current.frameCount,
    filename: result.suffix ? current.name + result.suffix : null,
    ...(dataBase64 !== undefined ? { dataBase64 } : {}),
  }
}

export function toggleRecord(capture: () => HTMLCanvasElement | null | undefined, name: string) {
  if (active) return stopRecording()
  startRecording(capture, name, { autoDownload: true })
}
