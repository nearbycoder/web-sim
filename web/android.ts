import type { Device, Display, Launch, Session } from './types'
import { project } from './display'

// Linear PCM from Android's playback capture, 48 kHz interleaved stereo.
// A short lookahead smooths packet jitter without building an unbounded queue.
class Speaker {
  context?: AudioContext
  next = 0
  enable() {
    this.context ??= new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' })
    this.context.resume().catch(() => {})
  }
  disable() {
    this.context?.close().catch(() => {})
    this.context = undefined
    this.next = 0
  }
  play(samples: Int16Array) {
    const ctx = this.context
    if (!ctx || ctx.state !== 'running' || samples.length < 2) return
    const block = ctx.createBuffer(2, samples.length / 2, 48000)
    const l = block.getChannelData(0), r = block.getChannelData(1)
    for (let i = 0; i < l.length; i++) {
      l[i] = samples[i * 2] / 32768
      r[i] = samples[i * 2 + 1] / 32768
    }
    if (this.next < ctx.currentTime || this.next > ctx.currentTime + .3) this.next = ctx.currentTime + .055
    const node = ctx.createBufferSource()
    node.buffer = block
    node.connect(ctx.destination)
    node.start(this.next)
    this.next += block.duration
  }
}

export function android(launch: Launch): Session {
  if (!('VideoDecoder' in window)) throw new Error('Android streaming needs WebCodecs. Use a current Chrome, Edge or Safari browser.')
  const surface = document.createElement('canvas')
  surface.tabIndex = 0
  surface.setAttribute('aria-label', launch.app.title + ' on Android')
  const ctx = surface.getContext('2d', { alpha: false })!
  launch.mount.append(surface)
  const ws = new WebSocket('ws://' + location.host + '/android/' + launch.app.id)
  ws.binaryType = 'arraybuffer'
  const speaker = new Speaker()
  let closed = false, initialized = false, started = false, muted = launch.muted
  let config = new Uint8Array()
  let needKey = true
  let decoder: VideoDecoder
  let device = launch.device, display = launch.display
  let width = 0, height = 0
  const fingers = new Map<number, { x:number, y:number }>()
  function send(data: Record<string, unknown>) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data))
  }
  function resize(next: Device, screen: Display) {
    device = next
    display = screen
    if (initialized) send({ type: 'profile', id: next.id, open: screen.open, rotated: screen.rotated })
  }
  function sound(value: boolean) {
    muted = value
    if (muted) speaker.disable()
    else speaker.enable()
    send({ type: 'sound', enabled: !muted })
  }
  function release() {
    fingers.forEach(({ x,y }, id) => send({ type:'tap', id, action:1, x, y }))
    fingers.clear()
  }
  function touch(event: PointerEvent) {
    if (event.button > 0 || event.type !== 'pointerdown' && !fingers.has(event.pointerId)) return
    event.preventDefault()
    const id = event.pointerId
    if (event.type === 'pointerdown') {
      surface.focus({ preventScroll: true })
      surface.setPointerCapture(id)
      if (!muted) speaker.enable()
    }
    const box = surface.getBoundingClientRect()
    const x = project(event.clientX - box.left, box.width, width) / Math.max(1, width-1)
    const y = project(event.clientY - box.top, box.height, height) / Math.max(1, height-1)
    const action = event.type === 'pointerdown' ? 0 : event.type === 'pointermove' ? 2 : 1
    if (action === 1) fingers.delete(id)
    else fingers.set(id, { x,y })
    send({ type:'tap', action, id, x, y })
  }
  for (const name of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture'] as const) {
    surface.addEventListener(name, touch)
  }
  surface.oncontextmenu = e => e.preventDefault()
  window.addEventListener('blur', release)

  function configure(bytes: Uint8Array) {
    if (decoder && decoder.state !== 'closed') decoder.close()
    decoder = new VideoDecoder({
      output(frame) {
        try {
          if (surface.width !== width || surface.height !== height) {
            surface.width = width
            surface.height = height
          }
          ctx.drawImage(frame, 0, 0, width, height)
          launch.frame()
          if (!started) { started = true; launch.ready() }
        } finally { frame.close() }
      },
      error(error) {
        if (!closed) launch.error('Video decode failed. ' + error.message)
      }
    })
    const sps = bytes.findIndex((b, i) => (b & 31) === 7 && bytes[i - 1] === 1)
    const codec = sps < 0 ? 'avc1.42c032' : 'avc1.' + Array.from(bytes.slice(sps + 1, sps + 4), n => n.toString(16).padStart(2,'0')).join('')
    decoder.configure({ codec, optimizeForLatency: true })
    needKey = true
  }
  ws.onmessage = ({ data }) => {
    if (closed) return
    if (typeof data === 'string') {
      const msg = JSON.parse(data)
      if (msg.type === 'connected') {
        initialized = true
        resize(device,display)
        sound(muted)
      } else if (msg.type === 'size') {
        release()
        width = msg.width
        height = msg.height
      } else if (msg.type === 'silent' && !muted) launch.notice('This emulator did not provide audio.')
      return
    }
    const view = new DataView(data)
    const flags = view.getUint8(0)
    if (flags & 0x80) {
      if (!muted) speaker.play(new Int16Array(data, 12))
      return
    }
    const packet = new Uint8Array(data, 12)
    if (flags & 0x40) {
      config = packet.slice()
      configure(config)
      return
    }
    if (!decoder || decoder.state !== 'configured') return
    launch.source()
    const sync = Boolean(flags & 0x20)
    if (decoder.decodeQueueSize > 5) needKey = true
    if (needKey && !sync) return
    const bytes = sync ? new Uint8Array(config.length + packet.length) : packet
    if (sync) {
      bytes.set(config)
      bytes.set(packet, config.length)
      needKey = false
    }
    try {
      decoder.decode(new EncodedVideoChunk({
        type: sync ? 'key' : 'delta', data: bytes,
        timestamp: Number(view.getBigUint64(0) & ((1n << 61n) - 1n))
      }))
    } catch (error) { launch.error(String(error)) }
  }
  ws.onclose = e => {
    if (!closed) launch.error(e.reason || 'Android disconnected. Check that WebSim is running.')
  }
  return {
    resize, sound,
    touch(action, point) {
      send({type:'tap', action:{down:0,move:2,up:1}[action],id:1000000,
        x:point.x / Math.max(1,width-1),y:point.y / Math.max(1,height-1)})
    },
    capture: () => started ? surface : null,
    restart: () => send({ type: 'launch', restart:true }),
    key: (code, up = false) => {
      if (code === 'Launch') { if (!up) send({ type: 'launch' }) }
      else send({ type: 'key', code, up })
    },
    dispose() {
      closed = true
      window.removeEventListener('blur', release)
      release()
      speaker.disable()
      ws.close()
      if (decoder && decoder.state !== 'closed') decoder.close()
      surface.remove()
    },
  }
}
