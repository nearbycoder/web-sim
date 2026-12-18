import type { Device, Display, Launch, Quality, Session } from './types'
import { resolution, Resolution } from './resolution'

type GameWindow = Window & {
  game?: { Quit(): Promise<void>, Module:{pauseMainLoop:()=>void,resumeMainLoop:()=>void} }
  simSound?: (muted: boolean) => void
  simResize?: (scale: number, padding: string, width:number, height:number) => void
  simSave?: () => void
  simFrame?: () => void
}

export function unity(launch: Launch): Session {
  const frame = document.createElement('iframe')
  frame.title = launch.app.title
  frame.setAttribute('allow', 'autoplay; fullscreen; gamepad')
  const page = () => frame.contentWindow as GameWindow | null
  let screen = launch.display, muted = launch.muted, disposed = false
  let timer: number | undefined
  let ready = false, paused = false
  const sizing=new Resolution()
  let mode:Quality='auto', renderer='WebGL 2'
  let fullCapture=false
  function quality(next?:Quality) {
    if (next) {
      mode=next
      sizing.setup(mode,/swiftshader|llvmpipe|software/i.test(renderer))
      resize(launch.device,screen)
    }
    return {mode,renderer}
  }
  const canvas = () => frame.contentDocument?.querySelector('canvas') || null
  function resize(_device: Device, next: Display) {
    screen = next
    frame.style.width = next.width + 'px'
    frame.style.height = next.height + 'px'
    const r=resolution(next,fullCapture?Infinity:sizing.pixels)
    page()?.simResize?.(r.scale, [next.top,next.right,next.bottom,next.left].map(n => n + 'px').join(' '),r.w,r.h)
    const sizeLabel=document.getElementById('buffer-size')
    if (sizeLabel) sizeLabel.textContent=r.w+' × '+r.h
    sizing.reset()
  }
  function sound(m: boolean) {
    muted = m
    page()?.simSound?.(m)
  }
  function start() {
    ready = false
    window.clearInterval(timer)
    frame.src = '/builds/' + launch.app.id + '/web/?scale=' + screen.scale + '&muted=' + Number(muted) + '&w=' + screen.px + '&h=' + screen.py
  }
  frame.onload = () => {
    if (disposed) return
    const host = page()
    if (!host) return launch.error('The WebGL host failed to load.')
    host.simFrame = () => {
      launch.source(); launch.frame()
      if (ready && !fullCapture && sizing.frame(performance.now(),screen)) {
        queueMicrotask(()=>{ if (!disposed && !paused) resize(launch.device,screen) })
      }
    }
    window.clearInterval(timer)
    sound(muted)
    resize(launch.device, screen)
    timer = window.setInterval(() => {
      const error = frame.contentDocument?.querySelector('.failed')
      if (error) {
        window.clearInterval(timer)
        return launch.error(error.textContent?.trim().slice(0,250) || 'WebGL failed to start.')
      }
      if (!page()?.game) return
      ready = true
      const gl=canvas()?.getContext('webgl2')
      const details=gl?.getExtension('WEBGL_debug_renderer_info')
      if (gl && details) renderer=gl.getParameter(details.UNMASKED_RENDERER_WEBGL)
      quality(mode)
      launch.ready()
      window.clearInterval(timer)
    }, 100)
  }
  resize(launch.device, screen)
  start()
  launch.mount.append(frame)
  return {
    resize, sound,quality,
    async snapshot() {
      if (!ready || paused || disposed) throw new Error('Wait for the game to be active.')
      const target=canvas()!
      if (target.width===screen.px && target.height===screen.py) return target
      fullCapture=true
      const before=screen
      try {
        resize(launch.device,screen)
        // Let the engine apply the new backbuffer and redraw, then copy before
        // returning to the interactive resolution. No image upscaling.
        for (let i=0;i<3;i++) await new Promise<void>(ok=>requestAnimationFrame(()=>ok()))
        if (before!==screen || disposed || paused) throw new Error('Display changed while capturing.')
        const copy=document.createElement('canvas')
        copy.width=target.width;copy.height=target.height
        copy.getContext('2d')!.drawImage(target,0,0)
        return copy
      } finally {
        fullCapture=false
        if (!disposed) resize(launch.device,screen)
      }
    },
    event(name) {
      const engine = page()?.game?.Module
      if (!engine) return
      if (name === 'pause' && !paused) {
        page()?.simSave?.()
        engine.pauseMainLoop()
        paused = true
      } else if (name === 'resume' && paused) {
        engine.resumeMainLoop()
        paused = false
      }
    },
    capture: () => ready ? canvas() : null,
    touch(action, point) {
      const target = canvas()
      if (!target) return
      const box = target.getBoundingClientRect()
      const init = {view:page(),bubbles:true,cancelable:true,buttons:action === 'up' ? 0 : 1,button:0,
        clientX:box.left+point.x*box.width/screen.px,clientY:box.top+point.y*box.height/screen.py}
      if (action === 'down') target.focus({preventScroll:true})
      target.dispatchEvent(new PointerEvent('pointer'+action,{...init,pointerId:1,pointerType:'mouse',isPrimary:true}))
      target.dispatchEvent(new MouseEvent('mouse'+action,init))
      if (action === 'up') target.dispatchEvent(new MouseEvent('click',init))
    },
    key(code, up) {
      if (code === 'Launch') return canvas()?.focus()
      if (code === 'Back') code = 'Escape'
      const codes:Record<string,number> = {Enter:13,Escape:27,Space:32,Backspace:8,Tab:9,ArrowLeft:37,ArrowUp:38,ArrowRight:39,ArrowDown:40}
      const key = code === 'Space' ? ' ' : code.replace(/^(Digit|Key)/,'')
      const keyCode = codes[code] || (key.length === 1 ? key.charCodeAt(0) : 0)
      if (!keyCode) throw new Error('Unsupported key in Unity.')
      canvas()?.dispatchEvent(new KeyboardEvent(up?'keyup':'keydown',{
        key,code,keyCode,which:keyCode,bubbles:true,cancelable:true,view:page(),
      }))
    },
    restart() {
      page()?.simSave?.()
      start()
    },
    dispose() {
      disposed = true
      window.clearInterval(timer)
      page()?.simSave?.()
      page()?.simSound?.(true)
      const game = page()?.game
      if (game) {
        if (paused) game.Module.resumeMainLoop()
        frame.style.position = 'fixed'
        frame.style.visibility = 'hidden'
        game.Quit().catch(() => {}).finally(() => frame.remove())
        setTimeout(() => frame.remove(), 1200)
      } else frame.remove()
    },
  }
}
