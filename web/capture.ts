import { $, notice } from './dom'
let active: MediaRecorder | undefined
let raf = 0, ticker = 0
function save(file: Blob, name: string) {
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}
export function screenshot(canvas: HTMLCanvasElement | null | undefined, name: string) {
  if (!canvas) return notice('Wait for the first frame.')
  canvas.toBlob(blob => {
    if (!blob) return notice('Screenshot unavailable.')
    save(blob,name + '.png')
    notice('Screenshot saved · ' + canvas.width + ' × ' + canvas.height)
  })
}
export function stopRecording() {
  if (active?.state === 'recording') {
    active.stop()
    cancelAnimationFrame(raf)
    clearInterval(ticker)
    active.stream.getTracks().forEach(t => t.stop())
    active = undefined
    $('record').classList.remove('on')
    $('record').innerHTML = '<i class="rec-dot"></i>'
    $('record').title = 'Start recording'
    $('record').setAttribute('aria-label','Start recording')
  }
}
export function toggleRecord(capture: () => HTMLCanvasElement | null | undefined, name: string) {
  if (active) return stopRecording()
  const initial = capture()
  if (!initial) return notice('Wait for the first frame.')
  if (!window.MediaRecorder) return notice('This browser does not support recording.')
  const canvas = document.createElement('canvas')
  canvas.width = initial.width
  canvas.height = initial.height
  const ctx = canvas.getContext('2d',{alpha:false})!
  // Keep the recording dimensions fixed. Rotated devices are letterboxed.
  const draw = () => {
    const frame = capture()
    if (frame) {
      const ratio = Math.min(canvas.width / frame.width, canvas.height / frame.height)
      const w = frame.width * ratio, h = frame.height * ratio
      ctx.fillRect(0,0,canvas.width,canvas.height)
      ctx.drawImage(frame,(canvas.width-w)/2,(canvas.height-h)/2,w,h)
    }
    raf = requestAnimationFrame(draw)
  }
  draw()
  const parts: Blob[] = []
  try {
    const mimeType = ['video/webm;codecs=vp8','video/mp4','video/webm'].find(m => MediaRecorder.isTypeSupported(m))
    const recorder = new MediaRecorder(canvas.captureStream(30),{mimeType,videoBitsPerSecond:8_000_000})
    recorder.ondataavailable = event => { if (event.data.size) parts.push(event.data) }
    recorder.onstop = () => {
      if (!parts.length) return notice('No video frames were recorded.')
      save(new Blob(parts,{type:recorder.mimeType}), name + (recorder.mimeType.includes('mp4') ? '.mp4' : '.webm'))
      notice('Screen recording saved')
    }
    recorder.onerror = () => { stopRecording(); notice('Recording failed on this display.') }
    recorder.start(1000)
    active = recorder
    $('record').classList.add('on')
    $('record').title = 'Stop recording'
    $('record').setAttribute('aria-label','Stop recording')
    const time = document.createTextNode('0:00')
    $('record').append(time)
    const start = Date.now()
    ticker = window.setInterval(() => {
      const elapsed = Math.floor((Date.now()-start)/1000)
      time.textContent = Math.floor(elapsed/60) + ':' + String(elapsed%60).padStart(2,'0')
      if (elapsed >= 300) stopRecording()
    }, 500)
  } catch {
    cancelAnimationFrame(raf)
    notice('Video recording is unavailable for this display.')
  }
}
