import { observations } from '../runtime/agent.mjs'
import { supportsPlatform } from '../runtime/platforms.mjs'
import { readShell, runShell, shell, compose, pageNames, type SystemPage } from './launcher'
import { Paint } from './paint'
import {
  DYNAMIC_TYPE_PRESETS,
  Services,
  dynamicTypePresetForScale,
  type BiometricKind,
  type BiometricOutcome,
  type Notification,
  type ShakeEvent,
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
  private pushTitle:HTMLInputElement
  private pushBody:HTMLInputElement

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
    this.keyboardBtn.classList.add('sim-btn-wide')
    hwGrid.append(shotBtn, shakeBtn, this.keyboardBtn)
    hwSection.append(hwGrid)

    // 2. Biometrics (Face ID / Touch ID)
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

    // 3. Accessibility & Appearance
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

    // 4. Quick Push Notification Tester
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

    this.root.append(hwSection, bioSection, a11ySection, pushSection)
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
