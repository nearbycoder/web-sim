import { observations } from '../runtime/agent.mjs'
import { supportsPlatform } from '../runtime/platforms.mjs'
import { readShell, runShell, shell, compose, pageNames, type SystemPage } from './launcher'
import { Paint } from './paint'
import {
  DYNAMIC_TYPE_PRESETS,
  SIMULATOR_LOCATIONS,
  Services,
  dynamicTypePresetForScale,
  matchLocationPreset,
  type BiometricKind,
  type BiometricOutcome,
  type Notification,
  type ShakeEvent,
  type SimulatedLocation,
  type SimulatorLocationPresetId,
} from './services'
import type { App, Device, Display, Session, Touch } from './types'

type Host = {
  get:()=>{device:Device,display:Display,apps:App[],available:App[],app?:App,session?:Session,tasks:App[]}
  screen:(page:SystemPage,old:SystemPage)=>void
  launch:(app:App,message?:Notification)=>void
  install:(app:App)=>void
  close:(app:App)=>void
  preview:(id:string)=>HTMLCanvasElement|null
  update:()=>void
  receive:(message:Notification)=>void
  importBuild:()=>void
  shake?:(event:ShakeEvent)=>void
  location?:(loc:SimulatedLocation)=>void
}
type View = SystemPage|'permission'
const milli=(value:number)=>Math.round(value*1000)
const SVG_NS = 'http://www.w3.org/2000/svg'

function svgIcon(paths:string[], size = 18, viewBox = '0 0 24 24') {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', viewBox)
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path')
    p.setAttribute('d', d)
    svg.appendChild(p)
  }
  return svg
}

const ICONS = {
  faceId: [
    'M7 3H5a2 2 0 0 0-2 2v2',
    'M17 3h2a2 2 0 0 1 2 2v2',
    'M7 21H5a2 2 0 0 1-2-2v-2',
    'M17 21h2a2 2 0 0 0 2-2v-2',
    'M9 9v2',
    'M15 9v2',
    'M12 9v4h-1',
    'M9 16c1.5 1.3 4.5 1.3 6 0',
  ],
  touchId: [
    'M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4',
    'M14 13.12c0 2.38 0 6.38-1 8.88',
    'M17.29 21.02c.12-.6.43-2.3.5-3.02',
    'M2 12a10 10 0 0 1 18-6',
    'M2 16h.01',
    'M21.8 16c.2-2 .131-5.354 0-6',
    'M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2',
    'M8.65 22c.21-.66.45-1.32.57-2',
    'M9 6.8a6 6 0 0 1 9 5.2v2',
  ],
  check: ['M5 12.5l4.2 4.2L19 7'],
  cross: ['M18 6L6 18', 'M6 6l12 12'],
  shift: ['M12 4l8 8h-5v8H9v-8H4l8-8z'],
  backspace: ['M21 5H9l-7 7 7 7h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2z', 'M12 9l6 6', 'M18 9l-6 6'],
  dismiss: ['M6 9l6 6 6-6'],
}

export type KeyboardMode = 'letters'|'numbers'|'symbols'
export type ShiftState = 'off'|'once'|'caps'
export type KeySpec = {
  id:string, label:string, kind:'char'|'shift'|'backspace'|'mode'|'space'|'return'|'dismiss',
  value?:string, targetMode?:KeyboardMode, ariaLabel?:string,
}

export const KEYBOARD_LAYOUTS:Record<KeyboardMode, KeySpec[][]> = {
  letters: [
    ['q','w','e','r','t','y','u','i','o','p'].map(c => ({ id:c, label:c, kind:'char', value:c })),
    ['a','s','d','f','g','h','j','k','l'].map(c => ({ id:c, label:c, kind:'char', value:c })),
    [
      { id:'shift', label:'⇧', kind:'shift', ariaLabel:'Shift' },
      ...['z','x','c','v','b','n','m'].map(c => ({ id:c, label:c, kind:'char' as const, value:c })),
      { id:'backspace', label:'⌫', kind:'backspace', ariaLabel:'Delete' },
    ],
    [
      { id:'mode-123', label:'123', kind:'mode', targetMode:'numbers', ariaLabel:'Numbers and symbols' },
      { id:'space', label:'space', kind:'space', value:' ', ariaLabel:'Space' },
      { id:'return', label:'return', kind:'return', ariaLabel:'Return' },
      { id:'dismiss', label:'⌄', kind:'dismiss', ariaLabel:'Dismiss keyboard' },
    ],
  ],
  numbers: [
    ['1','2','3','4','5','6','7','8','9','0'].map(c => ({ id:c, label:c, kind:'char', value:c })),
    ['-','/',':',';','(',')','$','&','@','"'].map(c => ({ id:c, label:c, kind:'char', value:c })),
    [
      { id:'mode-sym', label:'#+=', kind:'mode', targetMode:'symbols', ariaLabel:'More symbols' },
      ...['.',',','?','!','\''].map(c => ({ id:c, label:c, kind:'char' as const, value:c })),
      { id:'backspace', label:'⌫', kind:'backspace', ariaLabel:'Delete' },
    ],
    [
      { id:'mode-abc', label:'ABC', kind:'mode', targetMode:'letters', ariaLabel:'Letters' },
      { id:'space', label:'space', kind:'space', value:' ', ariaLabel:'Space' },
      { id:'return', label:'return', kind:'return', ariaLabel:'Return' },
      { id:'dismiss', label:'⌄', kind:'dismiss', ariaLabel:'Dismiss keyboard' },
    ],
  ],
  symbols: [
    ['[',']','{','}','#','%','^','*','+','='].map(c => ({ id:c, label:c, kind:'char', value:c })),
    ['_','\\','|','~','<','>','€','£','¥','•'].map(c => ({ id:c, label:c, kind:'char', value:c })),
    [
      { id:'mode-123', label:'123', kind:'mode', targetMode:'numbers', ariaLabel:'Numbers' },
      ...['.',',','?','!','\''].map(c => ({ id:c, label:c, kind:'char' as const, value:c })),
      { id:'backspace', label:'⌫', kind:'backspace', ariaLabel:'Delete' },
    ],
    [
      { id:'mode-abc', label:'ABC', kind:'mode', targetMode:'letters', ariaLabel:'Letters' },
      { id:'space', label:'space', kind:'space', value:' ', ariaLabel:'Space' },
      { id:'return', label:'return', kind:'return', ariaLabel:'Return' },
      { id:'dismiss', label:'⌄', kind:'dismiss', ariaLabel:'Dismiss keyboard' },
    ],
  ],
}

export function isGuestTextInput(node:unknown):node is HTMLInputElement|HTMLTextAreaElement {
  if (!node || typeof node !== 'object') return false
  const el = node as HTMLElement
  const tag = el.tagName?.toUpperCase?.()
  if (tag !== 'INPUT' && tag !== 'TEXTAREA') return false
  if (typeof el.classList?.contains === 'function') return el.classList.contains('guest-text-input')
  return typeof el.className === 'string' && el.className.split(/\s+/).includes('guest-text-input')
}

function isEditableTarget(node:unknown):boolean {
  if (!node || typeof node !== 'object') return false
  if (typeof HTMLInputElement !== 'undefined' && node instanceof HTMLInputElement) return true
  if (typeof HTMLTextAreaElement !== 'undefined' && node instanceof HTMLTextAreaElement) return true
  if (typeof HTMLSelectElement !== 'undefined' && node instanceof HTMLSelectElement) return true
  const tag = (node as HTMLElement).tagName?.toUpperCase?.()
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

function dispatchInputEvent(target:HTMLElement, data:string|null, inputType:string) {
  const evt = typeof InputEvent === 'function'
    ? new InputEvent('input', { bubbles:true, cancelable:false, data, inputType })
    : typeof Event === 'function'
      ? new Event('input', { bubbles:true })
      : ({ type:'input', bubbles:true, data, inputType, isComposing:false } as unknown as Event)
  if (typeof target.dispatchEvent === 'function') target.dispatchEvent(evt)
  else (target as HTMLInputElement).oninput?.(evt as InputEvent)
}

function dispatchKeyEvent(target:HTMLElement, type:'keydown'|'keyup', key:string, code:string) {
  let evt:KeyboardEvent
  if (typeof KeyboardEvent === 'function') {
    evt = new KeyboardEvent(type, { key, code, bubbles:true, cancelable:true })
  } else {
    const mock = {
      type, key, code, bubbles:true, cancelable:true, defaultPrevented:false,
      metaKey:false, ctrlKey:false, shiftKey:false, isComposing:false,
      preventDefault() { mock.defaultPrevented = true },
    }
    evt = mock as unknown as KeyboardEvent
  }
  if (typeof target.dispatchEvent === 'function') target.dispatchEvent(evt)
  else if (type === 'keydown') (target as HTMLInputElement).onkeydown?.(evt)
  else (target as HTMLInputElement).onkeyup?.(evt)
  return evt
}

export function applyKeyToInput(target:HTMLInputElement|HTMLTextAreaElement, action:'insert'|'backspace'|'return'|'dismiss', text = '') {
  const value = target.value ?? ''
  const start = typeof target.selectionStart === 'number' ? target.selectionStart : value.length
  const end = typeof target.selectionEnd === 'number' ? target.selectionEnd : value.length
  if (action === 'insert') {
    target.value = value.slice(0, start) + text + value.slice(end)
    const caret = start + text.length
    target.setSelectionRange?.(caret, caret)
    dispatchInputEvent(target, text, 'insertText')
    return { value:target.value, submitted:false }
  }
  if (action === 'backspace') {
    if (end > start) {
      target.value = value.slice(0, start) + value.slice(end)
      target.setSelectionRange?.(start, start)
      dispatchInputEvent(target, null, 'deleteContentBackward')
    } else if (start > 0) {
      target.value = value.slice(0, start - 1) + value.slice(end)
      target.setSelectionRange?.(start - 1, start - 1)
      dispatchInputEvent(target, null, 'deleteContentBackward')
    }
    return { value:target.value, submitted:false }
  }
  if (action === 'return') {
    const down = dispatchKeyEvent(target, 'keydown', 'Enter', 'Enter')
    const submitted = !!down.defaultPrevented
    if (!submitted && target.tagName?.toUpperCase?.() === 'TEXTAREA') {
      target.value = value.slice(0, start) + '\n' + value.slice(end)
      const caret = start + 1
      target.setSelectionRange?.(caret, caret)
      dispatchInputEvent(target, '\n', 'insertLineBreak')
    }
    dispatchKeyEvent(target, 'keyup', 'Enter', 'Enter')
    return { value:target.value, submitted }
  }
  dispatchKeyEvent(target, 'keydown', 'Escape', 'Escape')
  dispatchKeyEvent(target, 'keyup', 'Escape', 'Escape')
  target.blur?.()
  return { value:target.value, submitted:false }
}

export class SoftKeyboard {
  readonly root:HTMLElement
  private readonly dock:HTMLElement
  mode:KeyboardMode = 'letters'
  shift:ShiftState = 'off'
  enabled = true
  visible = false
  private pinned = false
  private lastShiftTap = 0
  private lastTarget?:HTMLInputElement|HTMLTextAreaElement
  private isIOS:()=>boolean
  private onChange?:(state:{ visible:boolean, enabled:boolean })=>void
  private onFocusIn:(e:Event)=>void
  private onFocusOut:()=>void

  constructor(host:HTMLElement, options:{ isIOS?:()=>boolean, onChange?:(state:{ visible:boolean, enabled:boolean })=>void } = {}) {
    this.isIOS = options.isIOS ?? (() => true)
    this.onChange = options.onChange
    this.root = document.createElement('div')
    this.root.id = 'ios-soft-keyboard'
    this.root.className = 'ios-soft-keyboard'
    this.root.setAttribute('role', 'region')
    this.root.setAttribute('aria-label', 'iOS software keyboard')
    this.root.hidden = true
    this.dock = document.createElement('div')
    this.dock.className = 'ios-kbd-dock'
    this.root.appendChild(this.dock)
    const stop = (e:Event) => { e.stopPropagation() }
    this.root.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation() })
    this.root.addEventListener('mousedown', e => { e.preventDefault(); e.stopPropagation() })
    this.root.addEventListener('pointerup', stop)
    this.root.addEventListener('click', stop)
    host.appendChild(this.root)
    this.render()

    this.onFocusIn = (e:Event) => {
      if (!isGuestTextInput(e.target)) return
      this.lastTarget = e.target
      if (this.enabled && this.isIOS()) {
        this.pinned = false
        this.show()
      }
    }
    this.onFocusOut = () => {
      queueMicrotask(() => {
        const active = typeof document !== 'undefined' ? document.activeElement : null
        if (isGuestTextInput(active)) { this.lastTarget = active; return }
        if (!this.pinned && this.visible) this.hide()
      })
    }
    document.addEventListener?.('focusin', this.onFocusIn, true)
    document.addEventListener?.('focusout', this.onFocusOut, true)
  }

  private resolveTarget():HTMLInputElement|HTMLTextAreaElement|undefined {
    const active = typeof document !== 'undefined' ? document.activeElement : null
    if (isGuestTextInput(active)) {
      this.lastTarget = active
      return active
    }
    if (this.lastTarget && this.lastTarget.isConnected !== false) return this.lastTarget
    return undefined
  }

  private returnLabel():string {
    const target = this.resolveTarget()
    if (!target) return 'Return'
    if (target.tagName?.toUpperCase?.() === 'TEXTAREA') return 'return'
    if ((target as HTMLInputElement).type === 'search') return 'Search'
    if (target.enterKeyHint === 'send') return 'Send'
    return 'Return'
  }

  syncDevice(isIOS:boolean, reduceMotion = false) {
    this.root.setAttribute('data-reduced-motion', reduceMotion ? 'true' : 'false')
    if (!isIOS && this.visible) {
      this.pinned = false
      this.hide()
    }
  }

  show(pinned = false) {
    if (!this.isIOS()) return false
    if (pinned) this.pinned = true
    this.visible = true
    this.root.hidden = false
    this.root.setAttribute('data-visible', 'true')
    this.render()
    this.onChange?.({ visible:this.visible, enabled:this.enabled })
    return true
  }

  hide() {
    this.visible = false
    this.pinned = false
    this.root.hidden = true
    this.root.setAttribute('data-visible', 'false')
    this.onChange?.({ visible:this.visible, enabled:this.enabled })
  }

  toggle():boolean {
    if (this.visible) {
      const active = typeof document !== 'undefined' ? document.activeElement : null
      if (isGuestTextInput(active)) this.enabled = false
      this.hide()
      return false
    }
    this.enabled = true
    if (!this.isIOS()) {
      this.onChange?.({ visible:false, enabled:this.enabled })
      return false
    }
    const active = typeof document !== 'undefined' ? document.activeElement : null
    return this.show(!isGuestTextInput(active))
  }

  pressKey(spec:KeySpec) {
    if (spec.kind === 'shift') {
      const now = Date.now()
      if (this.shift === 'off') this.shift = 'once'
      else if (this.shift === 'once' && now - this.lastShiftTap < 400) this.shift = 'caps'
      else this.shift = 'off'
      this.lastShiftTap = now
      this.render()
      return
    }
    if (spec.kind === 'mode' && spec.targetMode) {
      this.mode = spec.targetMode
      if (this.mode !== 'letters') this.shift = 'off'
      this.render()
      return
    }
    const target = this.resolveTarget()
    if (spec.kind === 'dismiss') {
      if (target) applyKeyToInput(target, 'dismiss')
      this.hide()
      return
    }
    if (spec.kind === 'backspace') {
      if (target) applyKeyToInput(target, 'backspace')
      return
    }
    if (spec.kind === 'return') {
      if (target) {
        const res = applyKeyToInput(target, 'return')
        if (res.submitted) this.hide()
      }
      return
    }
    const raw = spec.value ?? spec.label
    const text = this.mode === 'letters' && spec.kind === 'char' && this.shift !== 'off' ? raw.toUpperCase() : raw
    if (target) applyKeyToInput(target, 'insert', text)
    if (this.mode === 'letters' && spec.kind === 'char' && this.shift === 'once') {
      this.shift = 'off'
      this.render()
    }
  }

  render() {
    const rows = KEYBOARD_LAYOUTS[this.mode]
    this.dock.setAttribute('data-mode', this.mode)
    this.dock.setAttribute('data-shift', this.shift)
    const nodes:HTMLElement[] = []
    rows.forEach((row, rowIndex) => {
      const rowEl = document.createElement('div')
      rowEl.className = rowIndex === 1 && this.mode === 'letters' ? 'ios-kbd-row ios-kbd-row-inset' : 'ios-kbd-row'
      for (const spec of row) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.tabIndex = -1
        btn.setAttribute('data-key', spec.id)
        btn.setAttribute('data-kind', spec.kind)
        const classes = ['ios-kbd-key']
        if (spec.kind === 'shift' || spec.kind === 'backspace' || spec.kind === 'mode' || spec.kind === 'dismiss') {
          classes.push('ios-kbd-key-fn')
        }
        if (spec.kind === 'space') classes.push('ios-kbd-key-space')
        if (spec.kind === 'return') classes.push('ios-kbd-key-return')
        if (spec.kind === 'dismiss') classes.push('ios-kbd-key-dismiss')
        btn.className = classes.join(' ')
        if (spec.kind === 'shift') {
          btn.setAttribute('aria-pressed', String(this.shift !== 'off'))
          btn.setAttribute('aria-label', this.shift === 'caps' ? 'Caps Lock on' : this.shift === 'once' ? 'Shift on' : 'Shift')
          btn.appendChild(svgIcon(ICONS.shift, 16))
        } else if (spec.kind === 'backspace') {
          btn.setAttribute('aria-label', spec.ariaLabel || 'Delete')
          btn.appendChild(svgIcon(ICONS.backspace, 17))
        } else if (spec.kind === 'dismiss') {
          btn.setAttribute('aria-label', spec.ariaLabel || 'Dismiss keyboard')
          btn.appendChild(svgIcon(ICONS.dismiss, 17))
        } else if (spec.kind === 'return') {
          const text = this.returnLabel()
          btn.textContent = text
          btn.setAttribute('aria-label', text)
        } else {
          const label = this.mode === 'letters' && spec.kind === 'char' && this.shift !== 'off'
            ? spec.label.toUpperCase()
            : spec.label
          btn.textContent = label
          btn.setAttribute('aria-label', spec.ariaLabel || label)
        }
        btn.addEventListener('pointerdown', e => {
          e.preventDefault()
          e.stopPropagation()
          this.pressKey(spec)
        })
        btn.addEventListener('mousedown', e => { e.preventDefault(); e.stopPropagation() })
        rowEl.appendChild(btn)
      }
      nodes.push(rowEl)
    })
    this.dock.replaceChildren(...nodes)
  }

  dispose() {
    document.removeEventListener?.('focusin', this.onFocusIn, true)
    document.removeEventListener?.('focusout', this.onFocusOut, true)
    this.root.remove?.()
  }
}

export class BiometricPill {
  readonly root:HTMLElement
  private readonly iconSlot:HTMLElement
  private readonly titleEl:HTMLElement
  private readonly subtitleEl:HTMLElement
  private timer = 0

  constructor(host:HTMLElement) {
    this.root = document.createElement('div')
    this.root.id = 'ios-biometric-pill'
    this.root.className = 'ios-biometric-pill'
    this.root.setAttribute('role', 'status')
    this.root.setAttribute('aria-live', 'polite')
    this.root.hidden = true

    this.iconSlot = document.createElement('span')
    this.iconSlot.className = 'ios-biometric-icon'
    const copy = document.createElement('span')
    copy.className = 'ios-biometric-copy'
    this.titleEl = document.createElement('strong')
    this.subtitleEl = document.createElement('small')
    copy.append(this.titleEl, this.subtitleEl)
    this.root.append(this.iconSlot, copy)
    host.append(this.root)
  }

  show(outcome:BiometricOutcome, reduceMotion = false) {
    clearTimeout(this.timer)
    const label = outcome.kind === 'touchId' ? 'Touch ID' : 'Face ID'
    const subtitle = !outcome.enrolled
      ? 'Not Enrolled'
      : outcome.ok
        ? 'Authenticated'
        : outcome.kind === 'touchId'
          ? 'Try Again'
          : 'Face Not Recognized'
    this.root.setAttribute('data-state', outcome.result)
    this.root.setAttribute('data-kind', outcome.kind)
    this.root.setAttribute('data-reduced-motion', reduceMotion ? 'true' : 'false')
    this.titleEl.textContent = label
    this.subtitleEl.textContent = subtitle
    const glyph = outcome.ok ? ICONS.check : outcome.kind === 'touchId' ? ICONS.touchId : ICONS.faceId
    this.iconSlot.replaceChildren(svgIcon(glyph, 20))
    this.root.hidden = false
    this.timer = window.setTimeout(() => { this.root.hidden = true }, 1800)
  }

  hide() {
    clearTimeout(this.timer)
    this.root.hidden = true
  }
}

export type FpsHudTier = 'good'|'warn'|'poor'|'idle'

export function fpsHudTier(fps:number):FpsHudTier {
  if (!Number.isFinite(fps) || fps <= 0) return 'idle'
  if (fps >= 50) return 'good'
  if (fps >= 30) return 'warn'
  return 'poor'
}

export function formatFpsHud(fps:number, frameTimeMs:number):string {
  if (!Number.isFinite(fps) || fps <= 0 || !Number.isFinite(frameTimeMs) || frameTimeMs <= 0) {
    return '-- FPS · --.- ms'
  }
  return `${Math.round(fps)} FPS · ${frameTimeMs.toFixed(1)} ms`
}

export class FpsHud {
  readonly root:HTMLElement
  private readonly dotEl:HTMLElement
  private readonly readoutEl:HTMLElement
  private enabled = false
  private rafId = 0
  private hasTimestamp = false
  private lastTimestamp = 0
  private lastRenderTime = 0
  private frameDeltas:number[] = []
  private currentFps = 0
  private currentFrameMs = 0
  private onChange?:(enabled:boolean)=>void
  private onVisibility:()=>void

  constructor(host:HTMLElement, options:{ onChange?:(enabled:boolean)=>void } = {}) {
    this.onChange = options.onChange
    this.root = document.createElement('div')
    this.root.id = 'ios-fps-hud'
    this.root.className = 'ios-fps-hud'
    this.root.setAttribute('role', 'status')
    this.root.setAttribute('aria-live', 'off')
    this.root.setAttribute('aria-label', 'Performance HUD')
    this.root.setAttribute('data-tier', 'idle')
    this.root.setAttribute('data-visible', 'false')
    this.root.hidden = true

    this.dotEl = document.createElement('span')
    this.dotEl.className = 'ios-fps-dot'
    this.dotEl.setAttribute('aria-hidden', 'true')
    this.readoutEl = document.createElement('span')
    this.readoutEl.className = 'ios-fps-readout'
    this.readoutEl.textContent = formatFpsHud(0, 0)
    this.root.append(this.dotEl, this.readoutEl)
    host.append(this.root)

    this.onVisibility = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        this.stopLoop()
      } else if (this.enabled) {
        this.startLoop()
      }
    }
    if (typeof document !== 'undefined') {
      document.addEventListener?.('visibilitychange', this.onVisibility)
    }
  }

  get visible():boolean { return this.enabled }
  get active():boolean { return this.rafId !== 0 }
  get fps():number { return this.currentFps }
  get frameTimeMs():number { return this.currentFrameMs }

  setEnabled(on:boolean):boolean {
    const next = !!on
    this.enabled = next
    this.root.hidden = !next
    this.root.setAttribute('data-visible', String(next))
    if (next) {
      this.hasTimestamp = false
      this.lastTimestamp = 0
      this.lastRenderTime = 0
      this.frameDeltas = []
      this.currentFps = 0
      this.currentFrameMs = 0
      this.renderReadout(0, 0)
      if (typeof document === 'undefined' || !document.hidden) {
        this.startLoop()
      }
    } else {
      this.stopLoop()
    }
    this.onChange?.(next)
    return next
  }

  toggle():boolean { return this.setEnabled(!this.enabled) }
  show():boolean { return this.setEnabled(true) }
  hide():boolean { return this.setEnabled(false) }

  private renderReadout(fps:number, frameMs:number) {
    this.readoutEl.textContent = formatFpsHud(fps, frameMs)
    this.root.setAttribute('data-tier', fpsHudTier(fps))
  }

  private startLoop() {
    if (this.rafId || !this.enabled) return
    if (typeof document !== 'undefined' && document.hidden) return
    if (typeof requestAnimationFrame !== 'function') return
    this.rafId = requestAnimationFrame(this.tick)
  }

  private stopLoop() {
    if (this.rafId) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId)
      this.rafId = 0
    }
    this.hasTimestamp = false
    this.lastTimestamp = 0
    this.lastRenderTime = 0
    this.frameDeltas = []
  }

  private tick = (now:number) => {
    this.rafId = 0
    if (!this.enabled || (typeof document !== 'undefined' && document.hidden)) return
    if (this.hasTimestamp) {
      const delta = now - this.lastTimestamp
      if (delta > 0 && delta < 1000) {
        this.frameDeltas.push(delta)
        if (this.frameDeltas.length > 30) this.frameDeltas.shift()
        let sum = 0
        for (let i = 0; i < this.frameDeltas.length; i++) sum += this.frameDeltas[i]
        const avgMs = sum / this.frameDeltas.length
        const fps = 1000 / avgMs
        this.currentFrameMs = avgMs
        this.currentFps = fps
        if (this.lastRenderTime === 0 || now - this.lastRenderTime >= 150) {
          this.lastRenderTime = now
          this.renderReadout(fps, avgMs)
        }
      }
    }
    this.lastTimestamp = now
    this.hasTimestamp = true
    this.startLoop()
  }

  dispose() {
    this.setEnabled(false)
    if (typeof document !== 'undefined') {
      document.removeEventListener?.('visibilitychange', this.onVisibility)
    }
    this.root.remove?.()
  }
}

export type SimulatorControlsHost = {
  services:Services
  getDevice:()=>Device
  getApp:()=>App|undefined
  biometricKind:()=>BiometricKind
  onScreenshot:()=>void
  onShake:()=>void
  onToggleKeyboard:()=>void
  isKeyboardVisible:()=>boolean
  onBiometrics:(matched:boolean)=>BiometricOutcome
  onNotice?:(message:string)=>void
  onLocation?:(location:SimulatedLocation)=>SimulatedLocation|void
  isMuted?:()=>boolean
  onToggleAudio?:()=>void
  isFpsHudVisible?:()=>boolean
  onToggleFpsHud?:(visible:boolean)=>void
}

export class SimulatorControls {
  readonly root:HTMLElement
  private darkInput:HTMLInputElement
  private reduceInput:HTMLInputElement
  private dynamicSelect:HTMLSelectElement
  private bioEnrolledInput:HTMLInputElement
  private bioMatchBtn:HTMLButtonElement
  private bioFailBtn:HTMLButtonElement
  private bioHeading:HTMLElement
  private bioStatus:HTMLElement
  private keyboardBtn:HTMLButtonElement
  private audioBtn:HTMLButtonElement
  private fpsHudInput:HTMLInputElement
  private locPresetSelect:HTMLSelectElement
  private locLatInput:HTMLInputElement
  private locLonInput:HTMLInputElement
  private locStatus:HTMLElement
  private pushTitle:HTMLInputElement
  private pushBody:HTMLInputElement
  private fallbackMuted = false
  private fallbackFpsHud = false

  constructor(parent:HTMLElement, private host:SimulatorControlsHost) {
    this.root = document.createElement('div')
    this.root.id = 'sim-controls'

    // 1. Hardware & Developer Actions
    const hwSection = this.section('Hardware & Actions')
    const hwGrid = document.createElement('div')
    hwGrid.className = 'sim-btn-grid'
    const shotBtn = this.actionButton('Save Screenshot', 'screenshot', () => this.host.onScreenshot())
    shotBtn.title = 'Save PNG screenshot (S / ⌘S)'
    const shakeBtn = this.actionButton('Shake Gesture', 'shake', () => this.host.onShake())
    shakeBtn.title = 'Simulate device shake (Ctrl+Shift+Z)'
    this.keyboardBtn = this.actionButton('Software Keyboard', 'keyboard', () => {
      this.host.onToggleKeyboard()
      this.sync()
    })
    this.keyboardBtn.title = 'Toggle iOS software keyboard (Ctrl+Shift+K)'
    this.audioBtn = this.actionButton('Audio: On', 'audio-mute', () => {
      if (this.host.onToggleAudio) this.host.onToggleAudio()
      else this.fallbackMuted = !this.fallbackMuted
      this.sync()
    })
    this.audioBtn.id = 'sim-audio-mute'
    hwGrid.append(shotBtn, shakeBtn, this.keyboardBtn, this.audioBtn)
    hwSection.append(hwGrid)
    this.fpsHudInput = this.checkboxRow(hwSection, 'Show FPS HUD', 'sim-fps-hud', checked => {
      if (this.host.onToggleFpsHud) this.host.onToggleFpsHud(checked)
      else this.fallbackFpsHud = checked
      this.sync()
    })

    // 2. Simulated Location
    const locSection = this.section('Location')
    const presetLabel = document.createElement('label')
    presetLabel.textContent = 'Preset'
    this.locPresetSelect = document.createElement('select')
    this.locPresetSelect.id = 'sim-location-preset'
    this.locPresetSelect.setAttribute('aria-label', 'Simulated location preset')
    for (const preset of Object.values(SIMULATOR_LOCATIONS)) {
      const opt = document.createElement('option')
      opt.value = preset.preset
      opt.textContent = preset.name
      this.locPresetSelect.append(opt)
    }
    const customOpt = document.createElement('option')
    customOpt.value = 'custom'
    customOpt.textContent = 'Custom'
    this.locPresetSelect.append(customOpt)
    this.locPresetSelect.onchange = () => {
      const val = this.locPresetSelect.value
      if (val !== 'custom' && val in SIMULATOR_LOCATIONS) {
        const preset = SIMULATOR_LOCATIONS[val as SimulatorLocationPresetId]
        this.locLatInput.value = preset.latitude.toFixed(4)
        this.locLonInput.value = preset.longitude.toFixed(4)
        this.applyLocation()
      } else {
        this.locLatInput.focus?.()
      }
    }
    presetLabel.append(this.locPresetSelect)

    const coordGrid = document.createElement('div')
    coordGrid.className = 'sim-coord-grid'
    const latField = document.createElement('div')
    latField.className = 'sim-coord-field'
    const latCaption = document.createElement('span')
    latCaption.textContent = 'Lat'
    this.locLatInput = document.createElement('input')
    this.locLatInput.id = 'sim-location-lat'
    this.locLatInput.type = 'number'
    this.locLatInput.step = 'any'
    this.locLatInput.min = '-90'
    this.locLatInput.max = '90'
    this.locLatInput.placeholder = '37.3346'
    this.locLatInput.setAttribute('aria-label', 'Latitude')
    latField.append(latCaption, this.locLatInput)

    const lonField = document.createElement('div')
    lonField.className = 'sim-coord-field'
    const lonCaption = document.createElement('span')
    lonCaption.textContent = 'Lon'
    this.locLonInput = document.createElement('input')
    this.locLonInput.id = 'sim-location-lon'
    this.locLonInput.type = 'number'
    this.locLonInput.step = 'any'
    this.locLonInput.min = '-180'
    this.locLonInput.max = '180'
    this.locLonInput.placeholder = '-122.0090'
    this.locLonInput.setAttribute('aria-label', 'Longitude')
    lonField.append(lonCaption, this.locLonInput)

    const onCoordEdit = () => {
      const lat = Number(this.locLatInput.value)
      const lon = Number(this.locLonInput.value)
      const matched = matchLocationPreset(lat, lon)
      this.locPresetSelect.value = matched ? matched.preset : 'custom'
    }
    this.locLatInput.oninput = onCoordEdit
    this.locLonInput.oninput = onCoordEdit
    const onCoordKey = (e:KeyboardEvent) => {
      if (e.key === 'Enter') { e.preventDefault?.(); this.applyLocation() }
    }
    this.locLatInput.onkeydown = onCoordKey
    this.locLonInput.onkeydown = onCoordKey
    coordGrid.append(latField, lonField)

    const applyLocBtn = this.actionButton('Apply', 'location-apply', () => this.applyLocation(), 'sim-btn-wide sim-btn-primary')
    applyLocBtn.id = 'sim-location-apply'
    this.locStatus = document.createElement('p')
    this.locStatus.className = 'sim-status-hint'
    this.locStatus.id = 'sim-location-status'
    locSection.append(presetLabel, coordGrid, applyLocBtn, this.locStatus)

    // 3. Biometrics (Face ID / Touch ID)
    const bioSection = this.section('Biometrics')
    this.bioHeading = (typeof bioSection.querySelector === 'function' ? bioSection.querySelector('h2') : bioSection.firstChild) as HTMLElement
    this.bioEnrolledInput = this.checkboxRow(bioSection, 'Enrolled', 'sim-bio-enrolled', checked => {
      this.host.services.setBiometricsEnrolled(checked, this.host.biometricKind())
      this.sync()
    })
    const bioGrid = document.createElement('div')
    bioGrid.className = 'sim-btn-grid'
    this.bioMatchBtn = this.actionButton('Matching Face', 'bio-match', () => {
      this.host.onBiometrics(true)
      this.sync()
    }, 'sim-btn-ok')
    this.bioMatchBtn.id = 'sim-bio-match'
    this.bioFailBtn = this.actionButton('Non-Matching Face', 'bio-fail', () => {
      this.host.onBiometrics(false)
      this.sync()
    }, 'sim-btn-warn')
    this.bioFailBtn.id = 'sim-bio-fail'
    bioGrid.append(this.bioMatchBtn, this.bioFailBtn)
    this.bioStatus = document.createElement('p')
    this.bioStatus.className = 'sim-status-hint'
    this.bioStatus.id = 'sim-bio-status'
    bioSection.append(bioGrid, this.bioStatus)

    // 4. Accessibility & Appearance
    const a11ySection = this.section('Accessibility & Appearance')
    this.darkInput = this.checkboxRow(a11ySection, 'Dark Mode', 'sim-dark', checked => {
      this.host.services.configure({ dark:checked })
    })
    this.reduceInput = this.checkboxRow(a11ySection, 'Reduce Motion', 'sim-reduce-motion', checked => {
      this.host.services.configure({ reduceMotion:checked })
    })
    const typeLabel = document.createElement('label')
    typeLabel.textContent = 'Dynamic Type'
    this.dynamicSelect = document.createElement('select')
    this.dynamicSelect.id = 'sim-dynamic-type'
    this.dynamicSelect.setAttribute('aria-label', 'Dynamic Type size')
    for (const preset of DYNAMIC_TYPE_PRESETS) {
      const opt = document.createElement('option')
      opt.value = String(preset.scale)
      opt.dataset.preset = preset.id
      opt.textContent = preset.label
      this.dynamicSelect.append(opt)
    }
    this.dynamicSelect.onchange = () => {
      const scale = Number(this.dynamicSelect.value)
      if (Number.isFinite(scale)) this.host.services.configure({ fontScale:scale })
    }
    typeLabel.append(this.dynamicSelect)
    a11ySection.append(typeLabel)

    // 5. Quick Push Notification Tester
    const pushSection = this.section('Notifications')
    const pushDetails = document.createElement('details')
    pushDetails.id = 'sim-push-details'
    const summary = document.createElement('summary')
    summary.textContent = 'Quick Push Notification Tester'
    const form = document.createElement('div')
    form.className = 'sim-push-form'
    this.pushTitle = document.createElement('input')
    this.pushTitle.id = 'sim-push-title'
    this.pushTitle.type = 'text'
    this.pushTitle.placeholder = 'Notification title'
    this.pushTitle.value = 'Test Notification'
    this.pushTitle.setAttribute('aria-label', 'Notification title')
    this.pushBody = document.createElement('input')
    this.pushBody.id = 'sim-push-body'
    this.pushBody.type = 'text'
    this.pushBody.placeholder = 'Notification body'
    this.pushBody.value = 'Hello from iOS Simulator'
    this.pushBody.setAttribute('aria-label', 'Notification body')
    const sendBtn = this.actionButton('Send Notification', 'push-send', () => this.sendPush(), 'sim-btn-wide sim-btn-primary')
    sendBtn.id = 'sim-push-send'
    form.append(this.pushTitle, this.pushBody, sendBtn)
    pushDetails.append(summary, form)
    pushSection.append(pushDetails)

    this.root.append(hwSection, locSection, bioSection, a11ySection, pushSection)
    parent.append(this.root)
    this.sync()
  }

  private section(title:string) {
    const sec = document.createElement('section')
    const h2 = document.createElement('h2')
    h2.textContent = title
    sec.append(h2)
    return sec
  }

  private actionButton(text:string, action:string, onClick:()=>void, extraClass = '') {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = extraClass ? `sim-btn ${extraClass}` : 'sim-btn'
    btn.setAttribute('data-action', action)
    btn.textContent = text
    btn.onclick = onClick
    return btn
  }

  private checkboxRow(parent:HTMLElement, labelText:string, id:string, onChange:(checked:boolean)=>void) {
    const label = document.createElement('label')
    label.textContent = labelText
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.id = id
    input.onchange = () => onChange(input.checked)
    label.append(input)
    parent.append(label)
    return input
  }

  applyLocation():SimulatedLocation|null {
    const rawLat = String(this.locLatInput.value ?? '').trim()
    const rawLon = String(this.locLonInput.value ?? '').trim()
    const lat = rawLat === '' ? NaN : Number(rawLat)
    const lon = rawLon === '' ? NaN : Number(rawLon)
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      this.host.onNotice?.('Enter valid latitude (-90 to 90) and longitude (-180 to 180).')
      return null
    }
    const selectedPreset = this.locPresetSelect.value
    let loc:SimulatedLocation
    if (selectedPreset !== 'custom' && selectedPreset in SIMULATOR_LOCATIONS) {
      const preset = SIMULATOR_LOCATIONS[selectedPreset as SimulatorLocationPresetId]
      const matchesSelected = Math.abs(lat - preset.latitude) < 5e-4 && Math.abs(lon - preset.longitude) < 5e-4
      loc = matchesSelected
        ? { preset: preset.preset, name: preset.name, latitude: lat, longitude: lon }
        : { preset: 'custom', name: 'Custom', latitude: lat, longitude: lon }
    } else {
      loc = { preset: 'custom', name: 'Custom', latitude: lat, longitude: lon }
    }
    const applied = this.host.onLocation
      ? (this.host.onLocation(loc) ?? this.host.services.location)
      : this.host.services.setLocation(loc)
    this.host.onNotice?.(`Location set to ${applied.name} (${applied.latitude.toFixed(4)}, ${applied.longitude.toFixed(4)})`)
    this.sync()
    return applied
  }

  sendPush() {
    const app = this.host.getApp()
    if (!app) {
      this.host.onNotice?.('Open or select an app before sending a test notification.')
      return { delivered:false as const, reason:'no_app' as const }
    }
    const title = this.pushTitle.value.trim() || app.title
    const body = this.pushBody.value.trim() || 'Test notification from Web Sim'
    if (this.host.services.decision(app.id, 'notifications') === 'ask') {
      this.host.services.decide(app, 'notifications', 'granted')
    }
    const result = this.host.services.deliver(app, {
      aps:{ alert:{ title, body } },
      title,
      body,
    })
    if (result.delivered) {
      this.host.onNotice?.(`Notification sent to ${app.title}`)
    } else {
      this.host.onNotice?.(`Notifications are ${result.reason} for ${app.title}.`)
    }
    return result
  }

  sync() {
    const hw = this.host.services.state.hardware
    const bio = this.host.services.biometrics
    const loc = this.host.services.location
    const kind = this.host.biometricKind()
    const isTouch = kind === 'touchId'
    this.darkInput.checked = !!hw.dark
    this.reduceInput.checked = !!hw.reduceMotion
    const presetId = dynamicTypePresetForScale(hw.fontScale)
    const preset = DYNAMIC_TYPE_PRESETS.find(p => p.id === presetId) ?? DYNAMIC_TYPE_PRESETS[1]
    this.dynamicSelect.value = String(preset.scale)

    this.bioHeading.textContent = isTouch ? 'Biometrics · Touch ID' : 'Biometrics · Face ID'
    this.bioEnrolledInput.checked = bio.enrolled
    this.bioMatchBtn.textContent = isTouch ? 'Matching Touch' : 'Matching Face'
    this.bioFailBtn.textContent = isTouch ? 'Non-Matching Touch' : 'Non-Matching Face'
    this.bioStatus.textContent = !bio.enrolled
      ? 'Not enrolled — authentication attempts will fail.'
      : bio.lastResult === 'matched'
        ? `${isTouch ? 'Touch ID' : 'Face ID'} matched`
        : bio.lastResult === 'failed'
          ? `${isTouch ? 'Touch ID' : 'Face ID'} not recognized`
          : `${isTouch ? 'Touch ID' : 'Face ID'} enrolled and ready`

    const visible = this.host.isKeyboardVisible()
    this.keyboardBtn.setAttribute('aria-pressed', String(visible))
    this.keyboardBtn.classList?.toggle?.('active', visible)

    const muted = this.host.isMuted ? this.host.isMuted() : this.fallbackMuted
    this.audioBtn.textContent = muted ? 'Audio: Muted' : 'Audio: On'
    this.audioBtn.title = muted ? 'Enable audio (M)' : 'Mute audio (M)'
    this.audioBtn.setAttribute('aria-label', muted ? 'Enable audio' : 'Mute audio')
    this.audioBtn.setAttribute('aria-pressed', String(muted))
    this.audioBtn.setAttribute('data-muted', String(muted))
    this.audioBtn.classList?.toggle?.('active', !muted)

    const fpsVisible = this.host.isFpsHudVisible ? this.host.isFpsHudVisible() : this.fallbackFpsHud
    this.fpsHudInput.checked = !!fpsVisible

    const activeEl = typeof document !== 'undefined' ? document.activeElement : null
    if (activeEl !== this.locLatInput && activeEl !== this.locLonInput) {
      this.locPresetSelect.value = loc.preset in SIMULATOR_LOCATIONS ? loc.preset : 'custom'
      this.locLatInput.value = loc.latitude.toFixed(4)
      this.locLonInput.value = loc.longitude.toFixed(4)
    }
    this.locStatus.textContent = `${loc.name} · ${loc.latitude.toFixed(4)}, ${loc.longitude.toFixed(4)}`
  }
}

export class Phone {
  services = new Services(sessionStorage)
  private oil=this.services.oil
  get page():SystemPage { return this.oil.page() }
  canvas=document.createElement('canvas')
  readonly biometricPill:BiometricPill
  private background={}
  private paint?:Paint
  private timer=0
  private updateTimer=0
  private query=''
  private summary?:string
  private pendingFrame=0
  private hits=document.createElement('div')
  constructor(private host:Host,root:HTMLElement) {
    const c=this.canvas
    c.id='system'; c.hidden=true; c.tabIndex=0; c.setAttribute('aria-label','Simulated operating system')
    this.hits.id='system-actions'
    root.append(c,this.hits)
    this.biometricPill=new BiometricPill(root)
    this.services.active=app=>supportsPlatform(app,host.get().device.os)
    this.services.changed=()=>{ this.draw(); host.update() }
    this.services.onBiometrics=outcome=>{
      this.biometricPill.show(outcome,this.services.state.hardware.reduceMotion)
      const {app,session}=this.host.get()
      if (this.page==='app' && app && session?.event) {
        session.event('biometrics',JSON.stringify(outcome))
      }
    }
    this.services.onShake=event=>{
      this.host.shake?.(event)
      const {session}=this.host.get()
      if (this.page==='app' && session?.event) {
        session.event('device.shake',JSON.stringify(event))
      }
    }
    this.services.onLocation=loc=>{
      this.host.location?.(loc)
      const {session}=this.host.get()
      if (this.page==='app' && session?.event) {
        session.event('location',JSON.stringify(loc))
      }
    }
    this.services.receive=(message,alert,token)=>{
      const duration=runShell(shell.receive_message,this,message,alert,token)
      if (!duration) return
      clearTimeout(this.timer)
      this.timer=window.setTimeout(()=>this.dismissBanner(token),duration)
      this.draw()
    }
    window.addEventListener('keydown',e=>runShell(shell.search_keydown,this,e,isEditableTarget(e.target)),true)
  }
  biometricKind():BiometricKind {
    return this.host.get().device.shell==='home' ? 'touchId' : 'faceId'
  }
  triggerBiometrics(matched:boolean):BiometricOutcome {
    const {app}=this.host.get()
    const targetApp = this.page==='app' && app ? app.id : 'system'
    return this.services.authenticateBiometrics(matched,targetApp,this.biometricKind())
  }
  triggerShake(source:ShakeEvent['source']='ui'):ShakeEvent {
    const {app}=this.host.get()
    const targetApp = this.page==='app' && app ? app.id : 'system'
    return this.services.shake(targetApp,source)
  }
  setLocation(loc:Partial<SimulatedLocation>|string):SimulatedLocation {
    const {app}=this.host.get()
    const targetApp = this.page==='app' && app ? app.id : 'system'
    return this.services.setLocation(loc,targetApp)
  }
  get notifications():Notification[] {
    return observations.notifications(this.host.get().apps,this.services.state.notifications)
  }
  deviceChanged() { runShell(shell.reset_display,this) }
  get view():View { return this.oil.shell_view() }
  get active():boolean { return this.oil.shell_active() }
  private dismissBanner(token=this.oil.banner_id()) {
    if (this.oil.dismiss_banner(token)) { clearTimeout(this.timer); this.draw() }
  }
  refresh=()=>{
    if (!this.pendingFrame) this.pendingFrame=requestAnimationFrame(()=>{this.pendingFrame=0; this.draw()})
  }
  go=(page:SystemPage)=>runShell(shell.change_page,this,page)
  unlock() { runShell(shell.unlock_phone,this) }
  answer(granted:boolean) { runShell(shell.answer_prompt,this,granted) }
  openNotification(id?:string) { runShell(shell.open_notification,this,id) }
  key=(code:string,up=false)=>runShell(shell.dispatch,this,this.oil.shell_key(code,up),undefined)
  private search(value:string) { runShell(shell.search_apps,this,value) }
  private touch:Touch=(action,point)=>{
    const {display:m,device}=this.host.get(),pt={x:point.x*m.width/m.px,y:point.y*m.height/m.py}
    runShell(shell.dispatch,this,this.oil.shell_touch(action,milli(pt.x),milli(pt.y),milli(m.width),milli(m.height),device.os==='ios'),pt)
  }
  readonly session:Session={
    cancel:()=>this.oil.cancel_touch(),
    scroll:dy=>{this.oil.scroll_by(milli(dy));this.refresh()},
    restart:()=>this.go('home'),resize:()=>this.draw(),framebuffer:()=>this.canvas,
    capture:()=>readShell(shell.capture_phone,this)??null,
    inspect:()=>({...this.paint!.inspect(),description:this.summary}),
    key:this.key,touch:this.touch,sound:()=>{},dispose:()=>{},text:v=>this.search(v),
  }
  draw() {
    const c=this.canvas
    clearTimeout(this.updateTimer)
    c.hidden=this.hits.hidden=!this.active
    this.hits.replaceChildren()
    this.oil.set_max(0)
    if (c.hidden) { this.paint=undefined; return }
    const {device,display,apps}=this.host.get(),{hardware:hw,badges,notifications}=this.services.state
    const p=this.paint=new Paint(c,display)
    const summary=this.summary=shell.view_summary(this.view,this.page)
    c.setAttribute('aria-label',summary)
    c.style.clipPath=''
    compose(p,this,this.background,{
      apps,apple:device.os==='ios',hw,badges,go:this.go,launch:app=>this.host.launch(app),refresh:this.refresh,
    },page=>{
      const data=observations.panel(page,this.host.get(),this.query,notifications,this.services.banner)
      return {rows:{...data,phone:this,hw,prompt:this.services.prompt,names:pageNames},preview:i=>this.host.preview(data.tasks[i].id)}
    })
    for (const control of p.controls) {
      const button=document.createElement('button')
      button.setAttribute('aria-label',control.label)
      Object.assign(button.style,{left:control.x+'px',top:control.y+'px',width:control.width+'px',height:control.height+'px'})
      button.onclick=control.perform
      this.hits.append(button)
    }
    const tick=this.oil.refresh_delay(Date.now())
    if (tick) this.updateTimer=window.setTimeout(this.refresh,tick)
  }
}
