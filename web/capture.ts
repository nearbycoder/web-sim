import { $, notice } from './dom'
import makeCapture from '../runtime/wasm/capture.mjs'

let active: (() => void) | undefined
const messages = makeCapture(new Proxy({ notice }, { get: (h: Record<string, Function>, k: string) => h[k] ?? (() => {}) }))
function save(file: Blob, name: string) {
  const url = URL.createObjectURL(file), a = document.createElement('a')
  a.href = url; a.download = name; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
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
export function stopRecording() { active?.() }

export function toggleRecord(capture: () => HTMLCanvasElement | null | undefined, name: string) {
  if (active) return stopRecording()
  let frame: ReturnType<typeof capture>, ctx: CanvasRenderingContext2D
  let stream: MediaStream | undefined, recorder: MediaRecorder | undefined
  let raf: number | undefined, ticker: number | undefined
  const canvas = document.createElement('canvas'), control = $('record'), time = document.createTextNode('0:00'), parts: Blob[] = []
  function recording(on: boolean) {
    const title = messages.record_title(on)
    control.classList.toggle('on', on); control.title = title; control.setAttribute('aria-label', title)
    on ? control.append(time) : time.remove()
  }
  const policy = makeCapture({
    notice, now_ms: Date.now,
    supported: (mime: string) => window.MediaRecorder.isTypeSupported?.(mime),
    paint: (x: number, y: number, w: number, h: number, d: number) => {
      ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.drawImage(frame!, x / (2 * d), y / (2 * d), w / d, h / d)
    },
    open_video(mime: string, fps: number, videoBitsPerSecond: number, slice: number) {
      stream = canvas.captureStream(fps)
      const video = recorder = new window.MediaRecorder(stream, { mimeType: mime || undefined, videoBitsPerSecond })
      video.ondataavailable = ({ data }) => { if (policy.chunk(data.size)) parts.push(data) }
      video.onstop = () => {
        const type = video.mimeType || parts[0]?.type || mime, suffix = policy.finish(parts.length, type)
        if (suffix) save(new Blob(parts, { type }), name + suffix)
      }
      video.onerror = () => policy.failed()
      video.start(slice)
    },
    elapsed: (minutes: number, seconds: number) => { time.textContent = minutes + ':' + String(seconds).padStart(2, '0') },
    release(stop: boolean) {
      if (raf !== undefined) cancelAnimationFrame(raf)
      if (ticker !== undefined) clearInterval(ticker)
      if (stop && recorder && recorder.state !== 'inactive') { try { recorder.stop() } catch {} }
      stream?.getTracks().forEach(track => track.stop())
      if (active === policy.stop) { active = undefined; recording(false) }
    },
  })
  function draw() {
    if (!policy.live()) return
    try { frame = capture(); if (policy.frame(frame?.width || 0, frame?.height || 0)) raf = requestAnimationFrame(draw) }
    catch { policy.failed() }
  }
  try {
    frame = capture()
    const w = frame?.width || 0, h = frame?.height || 0
    if (w && h && window.MediaRecorder) { canvas.width = w; canvas.height = h; ctx = canvas.getContext('2d', { alpha: false })! }
    const interval = policy.begin(w, h, !!window.MediaRecorder)
    if (!interval) return
    active = policy.stop; recording(true)
    ticker = window.setInterval(policy.tick, interval)
    raf = requestAnimationFrame(draw)
  } catch { policy.failed() }
}
