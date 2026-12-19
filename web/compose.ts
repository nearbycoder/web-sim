import { browserInput } from './engine-input.mjs'
import type { Device, Display, Inspection, Launch, Session } from './types'
import { openAppStorage, profileId } from './storage.mjs'
import { createTransport } from './transport.mjs'

type ActivityWindow = Window & typeof globalThis & {
  webSim?: { resize:()=>void, send:(name:string,value?:string)=>void }
}
declare global { interface Window { webSimActivities: WeakMap<Window, object> } }
const milli = (value: number) => Math.round(value * 1000)
const activities = window.webSimActivities = new WeakMap<Window, object>()

export function compose(launch: Launch): Session {
  const frame = document.createElement('iframe')
  frame.title = launch.app.title
  const page = () => frame.contentWindow as ActivityWindow
  const scene = () => frame.contentDocument?.querySelector('compose-component > div')?.shadowRoot
  const canvas = () => scene()?.querySelector('canvas')
  let screen = launch.display
  const {oil,...input} = browserInput(canvas, () => screen, false)
  const text = (n = oil.text_len(), at = oil.text_offset()) =>
    decodeURIComponent(Array.from(oil.bytes.subarray(at, at + n) as Uint8Array, b => '%' + b.toString(16).padStart(2, '0')).join(''))
  const bounds = oil.cells.subarray(oil.control_rect(), oil.control_rect() + 4)
  const content = oil.cells.subarray(oil.content_rect(), oil.content_rect() + 4)
  oil.surface_theme(launch.dark)
  const result = document.createElement('canvas'), ctx = result.getContext('2d', { alpha: false })!
  const profile = profileId(), transport = createTransport({ profile, app: launch.app, log: launch.log })
  const preferences = new Map<string, string>()
  let store: Awaited<ReturnType<typeof openAppStorage>> | undefined
  const storageError = () => { const msg = oil.compose_storage_error(); if (msg) launch.notice(msg) }
  // Kotlin calls read() synchronously during its first composition.
  const restored = openAppStorage(profile, launch.app).then(async source => {
    for (const [key, value] of (await source.load(['preferences'])).preferences) preferences.set(key, value)
    store = source
  }).catch(storageError)
  const send = (name: string, value?: string) => page()?.webSim?.send(name, value)

  function resize(_device: Device, next: Display) {
    screen = next
    frame.style.width = screen.width + 'px'; frame.style.height = screen.height + 'px'
    const { px, py, dpi = 160, left, top, right, bottom, exact } = screen
    oil.compose_layout(px || 0, py || 0, dpi, left || 0, top || 0, right || 0, bottom || 0, !!exact, exact?.top || 0, exact?.bottom || 0)
    page()?.webSim?.resize()
  }
  function capture() {
    const source = canvas()
    const mode = oil.capture_scene(!!source?.width && !!source.height, result.width === screen.px && result.height === screen.py)
    if (mode === 'missing') return null
    if (mode === 'cached') return result
    if (mode === 'resize') { result.width = screen.px; result.height = screen.py }
    ctx.fillStyle = oil.surface_background()
    ctx.fillRect(0, 0, result.width, result.height)
    ctx.drawImage(source!, Number(content[0]), Number(content[1]), Number(content[2]), Number(content[3]))
    oil.captured_scene()
    return result
  }
  function inspect(): Inspection {
    const controls: Inspection['controls'] = [], labels = new Set<string>()
    const controlSel = oil.compose_control_selector(), disabledSel = oil.compose_disabled_selector()
    for (const node of scene()!.querySelectorAll<HTMLElement>(oil.compose_inspect_selector())) {
      const box = node.getBoundingClientRect()
      const kind = oil.compose_inspect_node(
        node.getAttribute('aria-label') ?? '', node.getAttribute('placeholder') ?? '', node.innerText ?? '',
        node.getAttribute('aria-hidden') ?? '', node.matches(controlSel), node.matches(disabledSel),
        milli(box.left), milli(box.top), milli(box.right), milli(box.bottom), screen.width, screen.height, screen.px, screen.py)
      if (!kind) continue
      const label = text()
      labels.add(label)
      if (kind >= 2) controls.push({
        label, x: Number(bounds[0]), y: Number(bounds[1]), width: Number(bounds[2]), height: Number(bounds[3]), disabled: kind === 3,
      })
    }
    return { text: Array.from(labels), controls, description: text(oil.compose_page_len(), oil.compose_page_offset()) }
  }
  async function start() {
    const ticket = oil.begin_surface()
    await restored
    if (!oil.current_surface(ticket)) return
    activities.set(page(), host(ticket))
    frame.src = text(oil.compose_url(launch.app.id, launch.app.companion?.id ?? ''))
  }
  const host = (ticket: number) => ({
    display: () => screen, request: transport,
    read: (key: string) => preferences.get(key) ?? '',
    write(key: string, value: string) {
      if (!oil.compose_write_pref(ticket, preferences.has(key), preferences.get(key) ?? '', value)) return
      preferences.set(key, value); store?.save({ preferences: [...preferences] }).catch(storageError)
      launch.log('preferences', { changed: true })
    },
    permission: (name: string, reply: (granted: boolean) => void) => launch.request(name, reply),
    post: (name: string) => launch.post(launch.app.title, text(oil.compose_post_body(name)), { game: name }),
    report(message: string) {
      const action = oil.compose_report(message)
      if (action === 'home') launch.home()
      else if (action === 'page') launch.log('navigation', text(oil.compose_page_len(), oil.compose_page_offset()))
    },
    error: (message: string) => { if (oil.current_surface(ticket)) launch.error(message) },
    register: () => send('dark', oil.compose_dark_text()),
    frame() {
      const signal = oil.compose_frame(ticket, !!canvas()?.width)
      if (!signal) return
      launch.source(); launch.frame()
      if (signal === 2) launch.ready()
    },
  })
  resize(launch.device, screen); launch.mount.append(frame); start()
  return {
    resize, capture, inspect, restart: start, sound() {}, text(value) { send('text', value) }, ...input,
    framebuffer() {
      const source = canvas()
      return oil.compose_framebuffer(!!(source?.width && source.height)) ? { width: screen.px, height: screen.py } : null
    },
    scroll(dy, dx) {
      canvas()?.dispatchEvent(new (page().WheelEvent)('wheel', {
        view: page(), clientX: screen.width / 2, clientY: screen.height / 2, deltaX: dx, deltaY: dy, bubbles: true, cancelable: true,
      }))
    },
    event(type, value) {
      const next = type === 'configuration' && value ? JSON.parse(value).dark : undefined
      const dark = oil.compose_theme_event(type, typeof next === 'boolean', !!next)
      if (dark) send('dark', dark)
      send(type, value)
    },
    key(code, up) {
      const kind = oil.compose_key(code, !!up)
      if (!kind) return
      if (kind === 'back') return send('back')
      const target = frame.contentDocument?.activeElement || canvas()
      target?.dispatchEvent(new (page().KeyboardEvent)(kind, { bubbles: true, cancelable: true, view: page(), code, key: code }))
    },
    dispose() {
      if (!oil.close_surface()) return
      input.cancel(); transport.close(); activities.delete(page()); frame.remove()
    },
  }
}
