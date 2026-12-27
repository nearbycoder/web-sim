import type { Device, Display, Launch, Session } from './types'
import { makeEngine } from '../runtime/engines.mjs'
import makeWebDexCanvasCore from '../runtime/wasm/web-dex-canvas-core.mjs'
import { micros, oilText } from './performance'

const canvasCore = makeWebDexCanvasCore({})

export function android(launch: Launch): Session {
  if (!('VideoDecoder' in window)) throw new Error('Android streaming needs WebCodecs. Use a current Chrome, Edge or Safari browser.')
  const surface = document.createElement('canvas')
  surface.tabIndex = 0
  surface.setAttribute('aria-label', launch.app.title + ' on Android')
  const ctx = surface.getContext('2d', { alpha: false })!
  launch.mount.append(surface)
  const oil = makeEngine({
    emit(action:number,id:number,x:number,y:number) { sendRaw(JSON.stringify({type:'tap',action,id,x:x/1e9,y:y/1e9})) },
  })
  const readText = (n=oil.text_len()) => oilText(oil.bytes,oil.text_offset(),n)
  const ws = new WebSocket(readText(oil.android_ws_url(location.host,launch.app.id)))
  ws.binaryType = 'arraybuffer'
  const sendRaw = (text: string) => { if (text && ws.readyState === WebSocket.OPEN) ws.send(text) }
  const sendBuf = (n:number) => { if (n) sendRaw(readText(n)) }
  let audio: AudioContext | undefined
  const enableAudio = () => { (audio ??= new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' })).resume().catch(() => {}) }
  const disableAudio = () => { audio?.close().catch(() => {}); audio = undefined; oil.reset_audio() }
  function playAudio(samples: Int16Array) {
    if (!audio || audio.state !== 'running' || samples.length < 2) return
    const block = audio.createBuffer(2, samples.length / 2, 48000)
    const l = block.getChannelData(0), r = block.getChannelData(1)
    for (let i = 0; i < l.length; i++) { l[i] = samples[i * 2] / 32768; r[i] = samples[i * 2 + 1] / 32768 }
    const node = audio.createBufferSource()
    node.buffer = block; node.connect(audio.destination)
    node.start(oil.audio_time(micros(audio.currentTime), l.length) / 1e6)
  }
  const ticket = oil.begin_surface()
  oil.surface_mute(launch.muted)
  oil.surface_theme(launch.dark)
  let config = new Uint8Array(), decoder: VideoDecoder
  let device = launch.device, display = launch.display
  function resize(next: Device, screen: Display) {
    device = next; display = screen
    sendBuf(oil.android_profile(next.id, !!screen.open, !!screen.rotated))
  }
  function sound(value: boolean) {
    const n = oil.android_sound(value)
    if (value) disableAudio(); else enableAudio()
    sendBuf(n)
  }
  const release = () => oil.cancel_contacts()
  function touch(event: PointerEvent) {
    const b = surface.getBoundingClientRect()
    const state = oil.android_pointer_event(event.type, event.button, event.pointerId,
      canvasCore.pointer_axis(event.clientX, b.left), canvasCore.pointer_axis(event.clientY, b.top),
      canvasCore.pointer_extent(b.width), canvasCore.pointer_extent(b.height))
    if (!state) return
    event.preventDefault()
    if (state >= 2) {
      surface.focus({ preventScroll: true }); surface.setPointerCapture(event.pointerId)
      if (state === 3) enableAudio()
    }
  }
  for (const name of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture'] as const)
    surface.addEventListener(name, touch)
  surface.oncontextmenu = e => e.preventDefault()
  window.addEventListener('blur', release)

  function configure(bytes: Uint8Array) {
    const id = oil.next_decoder()
    if (decoder && decoder.state !== 'closed') decoder.close()
    decoder = new VideoDecoder({
      output(frame) {
        try {
          const flags = oil.android_frame_output(id, ticket, frame.displayWidth || 0, frame.displayHeight || 0, surface.width || 0, surface.height || 0)
          if (!flags) return
          const w = oil.video_width(), h = oil.video_height()
          if (flags & 2) { surface.width = w; surface.height = h }
          ctx.drawImage(frame, 0, 0, w, h); launch.frame()
          if (flags & 4) launch.ready()
        } finally { frame.close() }
      },
      error(error) { if (oil.current_decoder(id)) launch.error(readText(oil.android_decode_error(error.message))) },
    })
    decoder.configure({ codec: readText(oil.avc_codec(bytes.subarray(0, 65536))), optimizeForLatency: true })
  }
  ws.onmessage = ({ data }) => {
    if (oil.disposed()) return
    if (typeof data === 'string') {
      const msg = JSON.parse(data)
      const action = oil.android_message(msg.type || '', msg.width || 0, msg.height || 0)
      if (action === 'connected') {
        const mode = oil.android_connect_messages(device.id, !!display.open, !!display.rotated)
        if (mode === 1) disableAudio(); else enableAudio()
        for (const line of readText().split('\n')) sendRaw(line)
      } else if (action) launch.notice(action)
      return
    }
    const view = data.byteLength >= 12 ? new DataView(data) : null
    const type = oil.android_packet(data.byteLength, view ? view.getUint8(0) : 0, decoder?.state === 'configured', decoder?.decodeQueueSize ?? 0)
    if (type === 'ignore') return
    if (type === 'audio') return playAudio(new Int16Array(data, 12))
    const packet = new Uint8Array(data, 12)
    if (type === 'config') return configure(config = packet)
    launch.source()
    if (type === 'drop') return
    const sync = type === 'key', bytes = sync ? new Uint8Array(config.length + packet.length) : packet
    if (sync) { bytes.set(config); bytes.set(packet, config.length) }
    try {
      decoder.decode(new EncodedVideoChunk({
        type: sync ? 'key' : 'delta', data: bytes,
        timestamp: Number(view!.getBigUint64(0) & ((1n << 61n) - 1n)),
      }))
    } catch (error) { launch.error(String(error)) }
  }
  ws.onclose = e => { const msg = oil.android_close_reason(e.reason || ''); if (msg) launch.error(msg) }
  const framebuffer = () => oil.surface_ready() ? surface : null
  return {
    resize, sound, framebuffer, capture: framebuffer,
    event(type, value) {
      const dark = type === 'configuration' && value ? JSON.parse(value).dark : undefined
      sendBuf(oil.android_event(type, typeof dark === 'boolean', !!dark))
    },
    touch(action, point) { oil.android_agent_touch(action, canvasCore.agent_axis(point.x), canvasCore.agent_axis(point.y), display.px, display.py) },
    cancel() { oil.android_agent_cancel() },
    restart: () => sendRaw(oil.android_restart()),
    key: (code, up = false) => sendBuf(oil.android_key(code, up)),
    dispose() {
      if (!oil.close_surface()) return
      window.removeEventListener('blur', release); release(); disableAudio(); ws.close()
      if (decoder && decoder.state !== 'closed') decoder.close()
      surface.remove()
    },
  }
}
