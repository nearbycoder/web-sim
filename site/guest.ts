import { byId, metrics } from '../runtime/devices.mjs'
import type { Inspection, Launch, Point, Session } from '../web/types'

type Options = {
  onFrame?: () => void
  onError?: (message: string) => void
  signal?: AbortSignal
  dark?: boolean
  rotated?: boolean
}
type Player = {
  readonly width: number
  readonly height: number
  inspect(): Inspection
  capture(): HTMLCanvasElement | null
  touch(action: 'down' | 'move' | 'up' | 'cancel', point: Point): void
  setDark(dark: boolean): void
  setRotated(rotated: boolean): void
  dispose(): void
}

// The guest has a dedicated mount. Only its engine knows about the logical
// points, display density and safe insets behind the physical framebuffer.
export async function start(kind: 'ios' | 'android', mount: HTMLDivElement, options: Options = {}): Promise<Player> {
  let session: Session | undefined, disposed = false
  let abort: (() => void) | undefined
  const dispose = () => {
    if (disposed) return
    disposed = true
    if (abort) options.signal?.removeEventListener('abort', abort)
    session?.dispose()
  }
  const noop = () => {}
  try {
    options.signal?.throwIfAborted()
    if (kind !== 'ios' && kind !== 'android') throw new Error('Unknown demo platform.')
    const device = byId.get(kind === 'ios' ? 'iphone-18-pro' : 'pixel-10-pro')!
    let currentDisplay = metrics(device, false, !!options.rotated)
    let currentDark = !!options.dark
    const engine = kind === 'ios' ? await import('./guest-ios') : await import('./guest-android')
    options.signal?.throwIfAborted()
    const { app, open } = await engine.prepare(currentDisplay)
    options.signal?.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      abort = () => { dispose(); reject(options.signal!.reason) }
      options.signal?.addEventListener('abort',abort,{once:true})
      let ready = false, painted = false, running = false
      function present() {
        if (disposed || running || !ready || !painted) return
        running = true
        resolve()
      }
      const launch: Launch = {
        app, device, display: currentDisplay, mount, muted: true, dark: currentDark, permissions: {},
        isActive: () => !disposed,
        ready() { ready = true; present() },
        frame() {
          if (disposed) return
          painted = true
          present()
          options.onFrame?.()
        },
        error(message) {
          if (disposed) return
          if (!running) reject(new Error(message))
          else { dispose(); options.onError?.(message) }
        },
        request: (_, reply) => reply(false),
        post: () => false,
        notice: noop, home: dispose, source: noop, log: noop,
      }
      session = open(launch)
      // Supply the simulated status indicators before the iOS worker's
      // first frame. Android initializes its own display configuration.
      if (kind === 'ios') session.event?.('configuration', JSON.stringify({
        battery: 87, charging: false, wifi: true, online: true, airplane: false, dark: currentDark,
      }))
    })
    return {
      get width() { return currentDisplay.px },
      get height() { return currentDisplay.py },
      inspect: () => !disposed && session?.inspect?.() || { text: [], controls: [] },
      capture: () => !disposed && session?.capture() || null,
      touch(action, point) {
        if (disposed) return
        if (action === 'cancel') session?.cancel?.()
        else session?.touch(action, point)
      },
      setDark(dark: boolean) {
        if (disposed) return
        currentDark = !!dark
        session?.event?.('configuration', JSON.stringify({
          battery: 87, charging: false, wifi: true, online: true, airplane: false, dark: currentDark,
        }))
      },
      setRotated(rotated: boolean) {
        if (disposed) return
        const next = metrics(device, false, !!rotated)
        if (next.px === currentDisplay.px && next.py === currentDisplay.py) return
        currentDisplay = next
        session?.resize?.(device, next)
      },
      dispose,
    }
  } catch (error) {
    dispose()
    if (!options.signal?.aborted) options.onError?.(error instanceof Error ? error.message : String(error))
    throw error
  }
}
