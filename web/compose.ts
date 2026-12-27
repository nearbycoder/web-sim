import { browserInput } from './engine-input.mjs'
import type { Device, Display, Inspection, Launch, Session } from './types'
import { openAppStorage, profileId } from './storage.mjs'
import { createTransport } from './transport.mjs'
import makeWebComposeCore from '../runtime/wasm/web-compose-core.mjs'

type ActivityWindow = Window & typeof globalThis & {
  webSim?: { resize:()=>void, send:(name:string,value?:string)=>void }
}
type ComposeLayout = {
  width:number, height:number, px:number, py:number, dpi:number, left:number, top:number,
  right:number, bottom:number, exact:boolean, exactTop:number, exactBottom:number,
}
declare global { interface Window { webSimActivities: WeakMap<Window, object> } }
const core = makeWebComposeCore({})
const activities = window.webSimActivities = new WeakMap<Window, object>()

export function compose(launch: Launch): Session {
  const frame = document.createElement('iframe')
  frame.title = launch.app.title
  const page = () => frame.contentWindow as ActivityWindow
  const scene = () => frame.contentDocument?.querySelector('compose-component > div')?.shadowRoot
  const canvas = () => scene()?.querySelector('canvas')
  let screen = launch.display
  const {oil,...input} = browserInput(canvas, () => screen, false)
  const decoder = new TextDecoder()
  const text = (n = oil.text_len(), at = oil.text_offset()) => decoder.decode(oil.bytes.subarray(at, at + n))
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
    const layout = JSON.parse(core.layout_normalize(screen.width, screen.height,
      screen.px, screen.py, screen.dpi ?? -1, screen.left ?? 0, screen.top ?? 0,
      screen.right ?? 0, screen.bottom ?? 0, !!screen.exact,
      screen.exact?.top ?? 0, screen.exact?.bottom ?? 0)) as ComposeLayout
    frame.style.width = layout.width + 'px'; frame.style.height = layout.height + 'px'
    oil.compose_layout(layout.px, layout.py, layout.dpi, layout.left, layout.top,
      layout.right, layout.bottom, layout.exact, layout.exactTop, layout.exactBottom)
    page()?.webSim?.resize()
  }
  function capture() {
    const source = canvas()
    const mode = oil.capture_scene(!!source?.width && !!source.height,
      core.same_canvas_size(result.width, result.height, screen.px ?? -1, screen.py ?? -1))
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
    const hidden = oil.compose_hidden_selector(), group: string = oil.compose_group_selector(), clip = oil.compose_clip_selector()
    const clips = new Map<Element, DOMRect>()
    function include(element: Element, first: boolean) {
      let box = clips.get(element)
      if (!box) {
        box = element.getBoundingClientRect()
        if (!first) clips.set(element, box)
      }
      return oil.compose_clip(core.milli(box.left), core.milli(box.top), core.milli(box.right), core.milli(box.bottom), first)
    }
    const root = scene()
    if (!root) return { text: [], controls }
    nodes: for (const node of root.querySelectorAll<HTMLElement>(oil.compose_inspect_selector())) {
      if (node.closest(hidden) || !include(node, true)) continue
      for (let parent = node.parentElement?.closest(clip); parent; parent = parent.parentElement?.closest(clip))
        if (!include(parent, false)) continue nodes
      // Bound DOM input before crossing the 64 KiB Oil span ABI.
      const kind = oil.compose_inspect_node(
        node.getAttribute('aria-label')?.slice(0,4096) ?? '', node.getAttribute('placeholder')?.slice(0,4096) ?? '',
        node.matches(group) ? '' : node.innerText?.slice(0,4096) ?? '', node.matches(controlSel), !!node.closest(disabledSel),
        screen.width, screen.height, screen.px, screen.py)
      if (!kind) continue
      const label = text()
      labels.add(label)
      if (kind >= 2) controls.push({
        label, role: node.getAttribute('role') ?? undefined,
        x: Number(bounds[0]), y: Number(bounds[1]), width: Number(bounds[2]), height: Number(bounds[3]), disabled: kind === 3,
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
      const unchanged = core.preference_unchanged(preferences.has(key), preferences.get(key) ?? '', value)
      if (!oil.compose_write_pref(ticket, unchanged)) return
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
