import './style.css'
import './panels.css'
import { metrics, profileIndex, deviceRules as oil } from '../runtime/devices.mjs'
import { appCatalog, attachCompanion } from '../runtime/library.mjs'
import { supportsPlatform } from '../runtime/platforms.mjs'
import { $, help, icon, notice, setup } from './dom'
import { installFile, packages, refreshPackageIcons } from './packages'
import { shellView, windowView } from './presentation'
import { catalog } from './catalog'
import { screenshot, stopRecording, toggleRecord } from './capture'
import { FpsHud, Phone, SimulatorControls, SoftKeyboard } from './system'
import { pageNames } from './launcher'
import { TaskList, type Runtime } from './tasks'
import { Gestures } from './gestures'
import { control, type Selection } from './control'
import { FrameMeter, measurePanel } from './performance'
import type { App, Device, Display, Session } from './types'

setup()
const compact = matchMedia('(max-width:780px)')
const collapse = (hide: boolean) => shellView.call('shell_collapse', hide)
collapse(compact.matches)
compact.onchange = () => collapse(compact.matches)
$('show-nav').onclick = () => collapse(false)
$('hide-nav').onclick = $('veil').onclick = () => collapse(true)

const params = new URLSearchParams(location.search)
const initialDevice: Device = appCatalog.initialDevice(sessionStorage, params)
const viewport = $('viewport'), screen = $('screen')
const run = (fn: string, ...args: unknown[]) => shellView.call(fn as never, s, ...args)
const select = (next: Selection) => { run('shell_select', next); syncHostUX?.() }
const choose = (d: Device) => { run('shell_choose', d); syncHostUX?.() }
const foldTo = (degrees: number) => run('shell_fold', degrees)
const restart = () => run('shell_restart')
const keyEvent = (key: string, up = false) => run('shell_key', key, up)
const settings = (open: boolean) => run('shell_settings', open)
const sync = () => run('shell_sync'), start = () => run('shell_start')
const saveLocation = () => run('shell_save_location'), sizeDevice = () => run('shell_size')
const s = {
  device: initialDevice, display: metrics(initialDevice, oil.unfolded(), oil.rotated(), oil.angle()) as Display,
  available: [] as App[], apps: [] as App[], installed: [] as string[],
  app: undefined as unknown as App, session: undefined as Session | undefined,
  state: 'loading', meter: new FrameMeter(), announce: undefined as (() => void) | undefined, sessionId: '',
  compact, pageNames, saveAngle: 0, appRows: new Map<string, HTMLButtonElement>(),
  hingeLabel: windowView.slider(foldTo, saveLocation),
  phone: undefined as unknown as Phone, tasks: undefined as unknown as TaskList, gestures: undefined as unknown as Gestures,
  choose, selectApp: (item: App) => run('shell_select_app', item), saveLocation, stopRecording,
  retireTask: (previous: App, leave: boolean) => { s.tasks.close(previous); if (leave) s.phone.go('home') },
  onFrame: (v: boolean) => { oil.frame_enabled(v); sizeDevice() },
  onGuides: (v: boolean) => { oil.guides_enabled(v); sizeDevice() },
  onReference: (v: boolean) => { oil.use_reference(v); start(); sizeDevice() },
  keyActions: { settings, collapse, key: keyEvent },
}
const compatible = (item: App) => supportsPlatform(item, s.device.os)
const currentApps = () => s.apps.filter(compatible)
const runtime = (): Runtime => appCatalog.runtime(s.app, s.device, s.installed)
const showing = () => s.phone.page === 'app'
const current = () => s.phone.active ? s.phone.session : s.session
// Pointer movement reads only the current display. Resolve app and task
// handles lazily so a drag never enumerates the library or the task list.
const phoneState = {
  get device() { return s.device }, get display() { return s.display }, get app() { return s.app },
  get apps() { return currentApps() }, get available() { return s.available.filter(compatible) },
  get session() { return compatible(s.app) ? s.session : undefined },
  get tasks() { return s.tasks.recent.filter(compatible) },
}
let shakeTimer = 0
let shutterTimer = 0
let simControls: SimulatorControls | undefined
let keyboardButton: HTMLButtonElement | undefined

function animateBezelShake() {
  const frame = $('device')
  const reduced = !!s.phone?.services.state.hardware.reduceMotion
  frame.dataset.reducedMotion = reduced ? 'true' : 'false'
  if (reduced) return
  clearTimeout(shakeTimer)
  frame.classList.remove('shaking')
  void frame.offsetWidth
  frame.classList.add('shaking')
  shakeTimer = window.setTimeout(() => frame.classList.remove('shaking'), 480)
}

function triggerShake(source: 'ui' | 'shortcut' | 'agent' = 'ui') {
  s.phone.triggerShake(source)
  notice('Shake gesture sent')
}

function flashShutter() {
  if (s.phone.services.state.hardware.reduceMotion) return
  clearTimeout(shutterTimer)
  screen.classList.remove('shutter-flash')
  void screen.offsetWidth
  screen.classList.add('shutter-flash')
  shutterTimer = window.setTimeout(() => screen.classList.remove('shutter-flash'), 260)
}

s.phone = new Phone({
  get: () => phoneState,
  screen: page => { run('shell_screen', page); syncHostUX() },
  launch(item, message) { select({ app: item.id }); if (message) s.tasks.event(item.id, 'notification', JSON.stringify(message)) },
  install: item => run('shell_install', item),
  close(item) { s.tasks.close(item); sync() },
  preview: id => s.tasks.get(id)?.session?.capture() || null,
  receive: item => s.tasks.event(item.app, 'push', JSON.stringify(item)),
  update() { syncAppearance(); s.tasks.broadcast(); s.tasks.statusBar(s.display, showing()); syncHostUX(); s.announce?.() },
  importBuild: () => $('import').click(),
  shake(event) {
    animateBezelShake()
    if (typeof CustomEvent === 'function') window.dispatchEvent?.(new CustomEvent('websim:shake', { detail: event }))
  },
  location(loc) {
    if (typeof CustomEvent === 'function') window.dispatchEvent?.(new CustomEvent('websim:location', { detail: loc }))
  },
}, screen)
s.tasks = new TaskList($('surface'), s.phone.services, sync, () => s.phone.go('home'), $('status'))
const softKeyboard = new SoftKeyboard(screen, {
  isIOS: () => s.device.os === 'ios',
  onChange({ visible }) {
    if (keyboardButton) keyboardButton.hidden = s.device.os !== 'ios' && !softKeyboard.androidFocused
    keyboardButton?.setAttribute('aria-pressed', String(visible))
    keyboardButton?.classList.toggle('on', visible)
    simControls?.sync()
  },
})
const fpsHud = new FpsHud($('stage'), {
  onChange() { simControls?.sync() },
})
const syncAppearance = () => windowView.appearance(s.phone.services)
function syncHostUX() {
  const reduced = !!s.phone?.services.state.hardware.reduceMotion
  const isIOS = s.device.os === 'ios'
  $('device').dataset.reducedMotion = reduced ? 'true' : 'false'
  softKeyboard?.syncDevice(isIOS, reduced)
  if (keyboardButton) keyboardButton.hidden = !isIOS && !softKeyboard.androidFocused
  simControls?.sync()
}
$('appearance').onclick = () => run('shell_toggle_appearance')
syncAppearance()
s.gestures = new Gestures({
  get: () => ({ device: s.device, display: s.display, session: current(), app: showing(), active: s.phone.active, reduce: s.phone.services.state.hardware.reduceMotion }),
  go: s.phone.go,
  cycle(back) { const recent = s.tasks.recent.filter(compatible), i = oil.recent_offset(recent.length, back); if (i) select({ app: recent[i].id }) },
  input: () => s.meter.input(),
  back: () => { keyEvent('Back'); keyEvent('Back', true) },
  log: (name, data) => s.phone.services.log(showing() ? s.app.id : 'system', name, data),
}, screen)

async function installFromLibrary(id: string) {
  const response = await fetch('/api/builds', { cache: 'no-store' })
  if (!response.ok) throw new Error('Cannot refresh the local app library.')
  run('shell_publish', appCatalog.release((await response.json()).builds, id))
}
const filePicker = $<HTMLInputElement>('app-file'), importButton = $<HTMLButtonElement>('import')
shellView.call('shell_setup_import', filePicker, importButton)
importButton.onclick = () => filePicker.click()
filePicker.onchange = () => { const file = filePicker.files?.[0]; if (file) void importApp(file); filePicker.value = '' }
async function importApp(file: File) {
  if (importButton.disabled) return
  importButton.disabled = true
  notice('Reading ' + file.name + '…')
  try {
    const item = attachCompanion(await installFile(file, s.available), s.available)
    run('shell_publish', item)
    if (compact.matches) collapse(true)
    select({ app: item.id })
  } catch (e) { windowView.importError(e instanceof Error ? e.message : String(e)) }
  finally { importButton.disabled = false }
}
window.addEventListener('dragover', e => {
  if (!e.dataTransfer?.types.includes('Files')) return
  e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; document.body.classList.add('dropping')
})
window.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dropping') })
window.addEventListener('drop', e => {
  e.preventDefault(); document.body.classList.remove('dropping')
  const file = e.dataTransfer?.files[0]; if (file) void importApp(file)
})

const picker = catalog(() => s.device, choose, () => showing() ? s.app : undefined)
$('inspect').onclick = () => run('shell_toggle_details')
$('close-details').onclick = () => settings(false)
$('retry').onclick = start
const referenceButton = $<HTMLButtonElement>('reference')
referenceButton.onclick = async () => {
  const selected = s.app
  referenceButton.disabled = true
  try { run('shell_reference', selected, (await (await fetch('/api/builds?reference=1', { cache: 'no-store' })).json()).device) }
  catch { if (s.app === selected) $('load-message').textContent = 'Could not reach the Android emulator.' }
  finally { referenceButton.disabled = false }
}
function toggleAudio() {
  run('shell_mute')
  syncHostUX()
}
$('restart').onclick = restart
$('rotate').onclick = () => run('shell_rotate')
$('fold').onclick = () => run('shell_flip')
$('sound').onclick = toggleAudio
windowView.controls(key => { keyEvent(key); keyEvent(key, true) }, delta => run('shell_zoom', delta), picker, help)
const name = () => shellView.read('shell_capture_name', s, Date.now()) as string
async function captureScreenshot() {
  try {
    const player = current()
    const canvas = await player?.snapshot?.() ?? player?.capture()
    if (canvas) flashShutter()
    screenshot(canvas, name())
  } catch (error) { notice(String(error)) }
}
$('shot').title = 'Save screenshot (S / ⌘S)'
$('shot').onclick = () => { void captureScreenshot() }
$('record').onclick = () => toggleRecord(() => current()?.capture(), name())
$('expand').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await document.documentElement.requestFullscreen()
  } catch { notice('Full screen is unavailable in this window.') }
}

function toggleSoftKeyboard() {
  if (s.device.os !== 'ios' && !softKeyboard.androidFocused) {
    notice('Focus an Android text field to use the software keyboard.')
    return
  }
  softKeyboard.toggle()
}

// Mount Xcode-style toolbar actions (Toggle Keyboard & Shake) alongside Screenshot/Record.
const toolsBar = document.querySelector<HTMLElement>('header .tools')
const toolsDivider = typeof toolsBar?.querySelector === 'function' ? toolsBar.querySelector('.divider') : null
if (toolsBar) {
  keyboardButton = document.createElement('button')
  keyboardButton.id = 'toggle-keyboard'
  keyboardButton.className = 'icon'
  keyboardButton.title = 'Toggle software keyboard (Ctrl+Shift+K)'
  keyboardButton.setAttribute('aria-label', 'Toggle software keyboard')
  keyboardButton.setAttribute('aria-pressed', 'false')
  keyboardButton.append(icon('Keyboard'))
  keyboardButton.onpointerdown = event=>event.preventDefault()
  keyboardButton.onclick = toggleSoftKeyboard

  const shakeButton = document.createElement('button')
  shakeButton.id = 'shake'
  shakeButton.className = 'icon'
  shakeButton.title = 'Shake device (Ctrl+Shift+Z)'
  shakeButton.setAttribute('aria-label', 'Shake device')
  const shakeSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  shakeSvg.setAttribute('viewBox', '0 0 24 24')
  shakeSvg.setAttribute('width', '18')
  shakeSvg.setAttribute('height', '18')
  shakeSvg.setAttribute('fill', 'none')
  shakeSvg.setAttribute('stroke', 'currentColor')
  shakeSvg.setAttribute('stroke-width', '1.8')
  shakeSvg.setAttribute('stroke-linecap', 'round')
  shakeSvg.setAttribute('stroke-linejoin', 'round')
  shakeSvg.setAttribute('aria-hidden', 'true')
  for (const d of [
    'M9 4h6a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z',
    'M11 17h2',
    'M4 8l-2 4 2 4',
    'M20 8l2 4-2 4',
  ]) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', d)
    shakeSvg.append(path)
  }
  shakeButton.append(shakeSvg)
  shakeButton.onclick = () => triggerShake('ui')

  if (typeof toolsBar.insertBefore === 'function') {
    toolsBar.insertBefore(keyboardButton, toolsDivider)
    toolsBar.insertBefore(shakeButton, toolsDivider)
  } else {
    toolsBar.append?.(keyboardButton, shakeButton)
  }
}

simControls = new SimulatorControls($('details'), {
  services: s.phone.services,
  getDevice: () => s.device,
  getApp: () => s.app,
  biometricKind: () => s.phone.biometricKind(),
  onScreenshot: () => { void captureScreenshot() },
  onShake: () => triggerShake('ui'),
  onToggleKeyboard: toggleSoftKeyboard,
  isKeyboardVisible: () => softKeyboard.visible,
  onBiometrics: matched => s.phone.triggerBiometrics(matched),
  onLocation: loc => s.phone.setLocation(loc),
  isMuted: () => oil.muted(),
  onToggleAudio: toggleAudio,
  isFpsHudVisible: () => fpsHud.visible,
  onToggleFpsHud: visible => { fpsHud.setEnabled(visible) },
  onNotice: notice,
})
syncHostUX()

document.onfullscreenchange = windowView.fullscreen
const keyboard = (e: KeyboardEvent) => {
  if (e.type === 'keydown' && !e.isComposing && !e.altKey && (e.ctrlKey || e.metaKey)) {
    const code = e.code
    const key = e.key.toLowerCase()
    if (e.shiftKey && (code === 'KeyK' || key === 'k')) {
      e.preventDefault()
      toggleSoftKeyboard()
      return
    }
    if (e.shiftKey && (code === 'KeyZ' || key === 'z')) {
      const target = e.target as HTMLElement | null
      const inHostForm = !!target?.closest?.('#details, dialog[open]')
      if (!inHostForm) {
        e.preventDefault()
        triggerShake('shortcut')
        return
      }
    }
    if (!e.shiftKey && (code === 'KeyS' || key === 's') && !document.querySelector('dialog[open]')) {
      e.preventDefault()
      void captureScreenshot()
      return
    }
  }
  run('shell_keyboard', e)
}
window.addEventListener('keydown', keyboard)
window.addEventListener('keyup', keyboard)
window.addEventListener('pagehide', () => { stopRecording(); softKeyboard.dispose(); fpsHud.dispose(); s.tasks.shutdown() })
new ResizeObserver(() => { if (s.app) sizeDevice() }).observe(viewport)

async function boot() {
  // Sampling schedules its own frames. Paint and load the catalog immediately.
  const stopMeasuring = measurePanel()
  window.addEventListener('pagehide', stopMeasuring, { once: true })
  const [info, local] = await Promise.all([fetch('/api/builds' + (oil.reference() ? '?reference=1' : ''), { cache: 'no-store' }).then(r => r.json()), packages()])
  const initial = appCatalog.open(sessionStorage, params, info, local, s.device)
  Object.assign(s, { available: initial.available, apps: initial.apps, installed: initial.installed, app: initial.app, device: initial.device })
  oil.focus_profile(profileIndex(s.device), true, initial.launch && !!s.app.landscapeOnly)
  run('shell_audio')
  if (initial.launch) start()
  else s.phone.go('home')
  syncHostUX()
  void refreshPackageIcons(s.available, (app, src) => {
    const image = s.appRows.get(app.id)?.querySelector('img')
    if (image) image.src = src
    if (s.app === app) $<HTMLImageElement>('launch-icon').src = src
    if (s.phone.active && compatible(app)) s.phone.refresh()
  })
  s.announce = control({
    phone: s.phone, gestures: s.gestures, apps: currentApps, install: installFromLibrary,
    get: () => {
      const state = shellView.read('shell_visible_state', s) as string
      return {
        app: showing() ? s.app.id : 'home', device: s.device, display: s.display, state,
        runtime: showing() ? runtime() : 'system', angle: oil.angle(), session: current(), meter: s.meter,
        screen: s.phone.view, error: state === 'error' ? $('load-message').textContent || 'Unknown error' : undefined,
      }
    },
    select: next => { select(next); syncHostUX() },
    fold: foldTo, restart, key: keyEvent,
    shake: source => triggerShake(source),
    biometrics({ enrolled, match }) {
      if (typeof enrolled === 'boolean') s.phone.services.setBiometricsEnrolled(enrolled, s.phone.biometricKind())
      if (typeof match === 'boolean') return s.phone.triggerBiometrics(match)
      syncHostUX()
      return { ok: true, biometrics: s.phone.services.biometrics }
    },
    connected(id) { s.sessionId = id; document.documentElement.dataset.session = id; run('shell_show_details', false) },
  })
}
boot().catch(error => windowView.bootError(String(error)))
