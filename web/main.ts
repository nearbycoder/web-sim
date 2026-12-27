import './style.css'
import './panels.css'
import { byId, metrics, profileIndex, deviceRules as oil } from '../runtime/devices.mjs'
import { appCatalog, attachCompanion } from '../runtime/library.mjs'
import { supportsPlatform } from '../runtime/platforms.mjs'
import {
  $, CONSOLE_FILTER_CHIPS, DEVICE_PRESETS, NETWORK_METHOD_FILTERS, NETWORK_STATUS_FILTERS,
  VISION_FILTER_MODES, applyVisionFilter, buildConsoleExport, computeDevicePresetDelta,
  consoleEventCategory, consoleEventSeverity, controlPointFromClient, deviceForPreset,
  devicePresetForDevice, filterConsoleEvents, filterNetworkEntries, formatCurlCommand,
  formatDevicePresetDelta, hasWorkspacePreferences, help, hitTestControl, icon,
  loadWorkspacePreferences, networkResponseDetails, notice,
  normalizeDevicePresetId, normalizeVisionFilter, renderVisionFilterDefs, resolveDevicePreset,
  saveTextFile, saveWorkspacePreferences, setup, type WorkspacePreferences,
} from './dom'
import { installFile, packages, refreshPackageIcons } from './packages'
import { shellView, windowView } from './presentation'
import { catalog } from './catalog'
import {
  copyScreenshot, exportRecordingPngStrip, framedScreenshot, getRecordingStatus,
  isRecording, renderFramedScreenshot, screenshot, startRecording, stopRecording,
  stopRecordingAsync, toggleRecord, toggleRecordingPause,
} from './capture'
import { DynamicIsland, FpsHud, Phone, SimulatorControls, SoftKeyboard, VolumeHud, renderSafeAreaOverlay } from './system'
import { pageNames } from './launcher'
import { TaskList, type Runtime } from './tasks'
import { Gestures } from './gestures'
import { control, type Selection } from './control'
import {
  FRAME_HISTORY_LIMIT, FrameMeter, JANK_16_7_MS, JANK_33_3_MS, TARGET_30FPS_MS,
  TARGET_60FPS_MS, buildPerformanceExport, computeFrameBreakdown, computeJankCounts,
  frameTimeTier, measurePanel,
} from './performance'
import type { AppearanceMode, LocationRouteId, MotionState, NetworkLogEntry } from './services'
import type { App, Control, Device, Display, Session } from './types'

setup()
const compact = matchMedia('(max-width:780px)')
const collapse = (hide: boolean) => shellView.call('shell_collapse', hide)
collapse(compact.matches)
compact.onchange = () => collapse(compact.matches)
$('show-nav').onclick = () => collapse(false)
$('hide-nav').onclick = $('veil').onclick = () => collapse(true)

const params = new URLSearchParams(location.search)
const initialWorkspacePrefs = loadWorkspacePreferences()
const hadWorkspacePrefs = hasWorkspacePreferences()
const restoredDevice = !params.has('device') && initialWorkspacePrefs.device
  ? byId.get(initialWorkspacePrefs.device) as Device | undefined
  : undefined
const initialDevice: Device = restoredDevice ?? appCatalog.initialDevice(sessionStorage, params)
const viewport = $('viewport'), screen = $('screen')
function persistWorkspacePreferences(patch: Partial<WorkspacePreferences>) {
  saveWorkspacePreferences(patch)
}
const run = (fn: string, ...args: unknown[]) => shellView.call(fn as never, s, ...args)
const select = (next: Selection) => { run('shell_select', next); syncHostUX?.() }
const choose = (d: Device) => { run('shell_choose', d); syncHostUX?.() }
const foldTo = (degrees: number) => run('shell_fold', degrees)
const restart = () => run('shell_restart')
let volumeHud: VolumeHud | undefined
const keyEvent = (key: string, up = false) => {
  if (!up && (key === 'VolumeUp' || key === 'VolumeDown' || key === 'Mute')) {
    const reduced = !!s.phone?.services.state.hardware.reduceMotion
    const target = showing() && s.app ? s.app.id : 'system'
    if (key === 'VolumeUp' || key === 'VolumeDown') {
      const delta = key === 'VolumeUp' ? 10 : -10
      const level = volumeHud?.adjust(delta, reduced) ?? 70
      s.phone?.services.log(target, 'device.volume', { direction: key === 'VolumeUp' ? 'up' : 'down', level })
    } else {
      const nextQuiet = !s.phone?.services.state.hardware.quiet
      s.phone?.services.configure({ quiet: nextQuiet })
      volumeHud?.showMute(nextQuiet, reduced)
      notice(nextQuiet ? 'Silent mode enabled' : 'Silent mode off')
    }
  }
  run('shell_key', key, up)
}
const settings = (open: boolean) => run('shell_settings', open)
const sync = () => run('shell_sync'), start = () => run('shell_start')
const saveLocation = () => run('shell_save_location'), sizeDevice = () => { run('shell_size'); renderLayoutOverlay?.(); renderSafeAreaGuides?.(); syncDynamicIsland?.() }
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
let hapticTimer = 0
let simControls: SimulatorControls | undefined
let keyboardButton: HTMLButtonElement | undefined
let transportNetworkSync: ((patch: unknown) => unknown) | undefined
let transportClearLog: (() => void) | undefined
let unsubscribeNetworkLog: (() => void) | undefined
let transportLoading = false
let renderLayoutOverlay: (() => void) | undefined
let renderSafeAreaGuides: (() => void) | undefined
let refreshLayoutInspector: (() => void) | undefined
let dynamicIsland: DynamicIsland | undefined
let syncDynamicIsland: (() => void) | undefined
let islandRecordTimer = 0
let devicePresetSelect: HTMLSelectElement | undefined
let devicePresetDeltaEl: HTMLElement | undefined
let lastPersistedDeviceId = initialDevice.id
let visionFilterSelect: HTMLSelectElement | undefined
let visionFilterDescriptionEl: HTMLElement | undefined
let currentVisionFilter = normalizeVisionFilter(initialWorkspacePrefs.visionFilter)
let recordPauseButton: HTMLButtonElement | undefined
let recordStripButton: HTMLButtonElement | undefined

function syncNetworkCondition(hw: unknown) {
  if (transportNetworkSync) {
    transportNetworkSync(hw)
    return
  }
  if (transportLoading || typeof TextEncoder !== 'function') return
  transportLoading = true
  void import('./transport.mjs').then(mod => {
    transportNetworkSync = mod.setNetworkCondition
    transportClearLog = mod.clearNetworkLog
    mod.setNetworkCondition(s.phone.services.state.hardware)
    if (s.phone.services.networkLogs.length === 0) {
      for (const entry of mod.getNetworkLog()) s.phone.services.recordNetwork(entry)
    }
    unsubscribeNetworkLog = mod.subscribeNetworkLog((entry: Partial<NetworkLogEntry>) => {
      s.phone.services.recordNetwork(entry)
    })
  }).catch(() => { transportLoading = false })
}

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
  current()?.shake?.()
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

function hapticStyleFor(detail: unknown): 'light' | 'medium' | 'heavy' {
  if (detail && typeof detail === 'object') {
    const rec = detail as Record<string, unknown>
    const raw = String(rec.style ?? rec.kind ?? rec.type ?? rec.effect ?? '').toLowerCase()
    if (raw.includes('heavy') || raw.includes('error') || raw.includes('rigid') || raw.includes('pop') || raw.includes('long') || rec.effect === 0) return 'heavy'
    if (raw.includes('light') || raw.includes('selection') || raw.includes('soft') || raw.includes('peek') || raw.includes('tick') || rec.effect === 4) return 'light'
  }
  return 'medium'
}

function animateHapticPulse(detail: unknown, ev?: unknown) {
  const style = hapticStyleFor(detail)
  const reduced = !!s.phone?.services.state.hardware.reduceMotion
  const targets = [$('device'), $('phone')].filter(Boolean) as HTMLElement[]
  for (const target of targets) {
    target.dataset.reducedMotion = reduced ? 'true' : 'false'
    target.dataset.hapticStyle = style
  }
  if (typeof CustomEvent === 'function') {
    window.dispatchEvent?.(new CustomEvent('websim:haptic', { detail: { style, event: ev ?? null, reduced } }))
  }
  if (reduced) return
  clearTimeout(hapticTimer)
  for (const target of targets) {
    target.classList.remove('haptic-pulse')
    void target.offsetWidth
    target.classList.add('haptic-pulse')
  }
  hapticTimer = window.setTimeout(() => {
    for (const target of targets) target.classList.remove('haptic-pulse')
  }, 190)
}

s.phone = new Phone({
  get: () => phoneState,
  screen: page => { run('shell_screen', page); syncHostUX() },
  launch(item, message) { select({ app: item.id }); if (message) s.tasks.event(item.id, 'notification', JSON.stringify(message)) },
  install: item => run('shell_install', item),
  close(item) { s.tasks.close(item); sync() },
  preview: id => s.tasks.get(id)?.session?.capture() || null,
  receive: item => {
    s.tasks.event(item.app, 'push', JSON.stringify(item))
    const appObj = s.apps.find(a => a.id === item.app)
    dynamicIsland?.setActivity({
      id: 'notice-' + item.id,
      kind: 'notification',
      app: appObj?.title || item.app,
      title: item.title || appObj?.title || 'Notification',
      subtitle: item.body || 'Tap Open to view notification',
      badge: 'NEW',
      notificationId: item.id,
      timestamp: item.time,
      onOpen: () => {
        try { s.phone.openNotification(item.id) } catch {}
      },
      onDismiss: () => {
        dynamicIsland?.clearActivity('notice-' + item.id)
      },
    })
  },
  update() {
    syncNetworkCondition(s.phone.services.state.hardware)
    syncAppearance()
    s.tasks.broadcast()
    s.tasks.statusBar(s.display, showing())
    syncHostUX()
    s.announce?.()
  },
  importBuild: () => $('import').click(),
  shake(event) {
    animateBezelShake()
    if (typeof CustomEvent === 'function') window.dispatchEvent?.(new CustomEvent('websim:shake', { detail: event }))
  },
  location(loc) {
    if (typeof CustomEvent === 'function') window.dispatchEvent?.(new CustomEvent('websim:location', { detail: loc }))
  },
  rotate() {
    run('shell_rotate')
    s.phone.draw()
  },
  isRecording: () => isRecording(),
  toggleRecording() {
    toggleRecord(() => current()?.capture(), name())
    syncRecordingIsland()
    s.phone.draw()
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
volumeHud = new VolumeHud(screen)
dynamicIsland = new DynamicIsland(screen, {
  onOpen(activity) {
    if (!activity) {
      s.phone.go('notifications')
      return
    }
    if (activity.kind === 'recording') {
      stopRecording()
      syncRecordingIsland()
      return
    }
    if (activity.kind === 'timer') {
      s.phone.go('clock')
      return
    }
    if (activity.notificationId) {
      try { s.phone.openNotification(activity.notificationId) } catch {}
    }
  },
  onDismiss(activity) {
    if (activity?.kind === 'recording') {
      stopRecording()
      syncRecordingIsland()
    } else if (activity?.kind === 'audio' && !oil.muted()) {
      toggleAudio()
    }
  },
})
function formatIslandDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(totalSec / 60)
  const sec = totalSec % 60
  return `${m}:${String(sec).padStart(2, '0')}`
}
function syncRecordingIsland() {
  const rec = getRecordingStatus()
  if (recordPauseButton) {
    recordPauseButton.hidden = !rec.recording
    recordPauseButton.classList?.toggle?.('on', rec.paused)
    recordPauseButton.setAttribute('aria-pressed', String(rec.paused))
    recordPauseButton.setAttribute('data-state', rec.paused ? 'paused' : 'recording')
    recordPauseButton.setAttribute('data-frames', String(rec.frameCount))
    const label = rec.paused ? 'Resume recording' : 'Pause recording'
    recordPauseButton.title = label
    recordPauseButton.setAttribute('aria-label', label)
    recordPauseButton.textContent = rec.paused ? '▶' : '❚❚'
  }
  if (recordStripButton) recordStripButton.hidden = !rec.recording
  if (rec.recording) {
    dynamicIsland?.setActivity({
      id: 'recording',
      kind: 'recording',
      app: s.app?.title || 'Screen Recording',
      title: rec.paused ? 'Recording Paused' : 'Recording Screen',
      subtitle: rec.paused ? `Paused · ${rec.frameCount} frames` : 'Tap Stop to finish recording',
      badge: formatIslandDuration(rec.elapsedMs),
      onOpen: () => {
        stopRecording()
        syncRecordingIsland()
      },
      onDismiss: () => {
        stopRecording()
        syncRecordingIsland()
      },
    })
    if (!islandRecordTimer && typeof window.setInterval === 'function') {
      islandRecordTimer = window.setInterval(() => {
        if (!isRecording()) {
          clearInterval(islandRecordTimer)
          islandRecordTimer = 0
          dynamicIsland?.clearActivity('recording')
          return
        }
        syncRecordingIsland()
      }, 1000)
    }
  } else {
    if (islandRecordTimer) {
      clearInterval(islandRecordTimer)
      islandRecordTimer = 0
    }
    dynamicIsland?.clearActivity('recording')
  }
}
syncDynamicIsland = () => {
  const hw = s.phone?.services.state.hardware
  dynamicIsland?.syncDevice(s.device, {
    reduceMotion: !!hw?.reduceMotion,
    landscape: !!s.display.landscape,
    appTitle: s.app?.title || 'Web Sim',
  })
  if (isRecording()) {
    syncRecordingIsland()
  } else if (s.phone?.services.oil.watch_running?.()) {
    const cur = dynamicIsland?.activity
    if (!cur || cur.kind === 'timer' || cur.kind === 'audio') {
      dynamicIsland?.setActivity({
        id: 'stopwatch',
        kind: 'timer',
        app: 'Clock',
        title: 'Stopwatch Running',
        subtitle: 'Tap Open to view stopwatch',
        badge: 'LIVE',
        onOpen: () => s.phone.go('clock'),
      })
    }
  } else if (dynamicIsland?.activity?.id === 'stopwatch') {
    dynamicIsland.clearActivity('stopwatch')
  }
}
syncNetworkCondition(s.phone.services.state.hardware)
s.phone.services.on('motion', motion => {
  current()?.event?.('motion', JSON.stringify(motion))
  if (typeof CustomEvent === 'function') window.dispatchEvent?.(new CustomEvent('websim:motion', { detail: motion }))
  simControls?.sync()
})
const colorScheme = matchMedia('(prefers-color-scheme: dark)')
if (s.phone.services.appearanceMode === 'system') {
  s.phone.services.applySystemDark(colorScheme.matches)
}
colorScheme.onchange = () => {
  if (s.phone.services.appearanceMode === 'system') {
    s.phone.services.applySystemDark(colorScheme.matches)
  }
}
const syncAppearance = () => windowView.appearance(s.phone.services)
function setAppearanceMode(mode: AppearanceMode) {
  s.phone.services.setAppearanceMode(mode, colorScheme.matches)
  syncAppearance()
  simControls?.sync()
  persistWorkspacePreferences({ appearance: mode, theme: mode })
}
function syncHostUX() {
  const hw = s.phone?.services.state.hardware
  const reduced = !!hw?.reduceMotion
  const isIOS = s.device.os === 'ios'
  const deviceEl = $('device')
  if (deviceEl) {
    deviceEl.dataset.reducedMotion = reduced ? 'true' : 'false'
    deviceEl.dataset.boldText = hw?.boldText ? 'true' : 'false'
    deviceEl.dataset.increaseContrast = hw?.increaseContrast ? 'true' : 'false'
    deviceEl.dataset.reduceTransparency = hw?.reduceTransparency ? 'true' : 'false'
  }
  softKeyboard?.syncDevice(isIOS, reduced)
  if (keyboardButton) keyboardButton.hidden = !isIOS && !softKeyboard.androidFocused
  const preset = devicePresetForDevice(s.device)
  if (devicePresetSelect) devicePresetSelect.value = preset?.id || ''
  if (s.device?.id && s.device.id !== lastPersistedDeviceId) {
    lastPersistedDeviceId = s.device.id
    persistWorkspacePreferences({ device: s.device.id, devicePreset: preset?.id || '' })
  }
  syncDynamicIsland?.()
  simControls?.sync()
  refreshLayoutInspector?.()
}
$('appearance').onclick = () => {
  const currentMode = s.phone.services.appearanceMode
  const next: AppearanceMode = currentMode === 'light' ? 'dark' : currentMode === 'dark' ? 'system' : 'light'
  setAppearanceMode(next)
}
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
  catch { if (s.app === selected) notice('Could not reach the reference device.') }
  finally { referenceButton.disabled = false }
}
function toggleAudio() {
  run('shell_mute')
  if (!oil.muted()) {
    const cur = dynamicIsland?.activity
    if (!cur || cur.kind === 'audio') {
      dynamicIsland?.setActivity({
        id: 'audio',
        kind: 'audio',
        app: s.app?.title || 'Audio',
        title: 'Audio Active',
        subtitle: 'Simulator sound output enabled',
        badge: 'ON',
        onOpen: () => { if (showing()) s.phone.go('app') },
        onDismiss: () => { if (!oil.muted()) toggleAudio() },
      })
    }
  } else {
    dynamicIsland?.clearActivity('audio')
  }
  syncHostUX()
}
$('restart').onclick = restart
$('rotate').onclick = () => run('shell_rotate')
$('fold').onclick = () => run('shell_flip')
$('sound').onclick = toggleAudio
windowView.controls(key => { keyEvent(key); keyEvent(key, true) }, delta => run('shell_zoom', delta), picker, help)
const pressKey = (code: string) => { keyEvent(code); keyEvent(code, true) }
const bezelPower = $('bezel-power')
if (bezelPower) bezelPower.onclick = () => pressKey('Lock')
const bezelVolume = $('bezel-volume')
if (bezelVolume) {
  bezelVolume.onclick = (event: MouseEvent) => {
    const rect = bezelVolume.getBoundingClientRect?.()
    const isLower = rect && rect.height > 0 && typeof event?.clientY === 'number' && event.clientY > rect.top + rect.height / 2
    pressKey(isLower ? 'VolumeDown' : 'VolumeUp')
  }
  bezelVolume.onkeydown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowUp') { event.preventDefault(); pressKey('VolumeUp') }
    else if (event.key === 'ArrowDown') { event.preventDefault(); pressKey('VolumeDown') }
  }
}
const bezelSilent = $('bezel-silent')
if (bezelSilent) bezelSilent.onclick = () => pressKey('Mute')
const bezelHome = $('bezel-home')
if (bezelHome) bezelHome.onclick = () => pressKey('Home')

async function openDeepLink(url: string) {
  const target = showing() && s.app ? s.app.id : 'system'
  s.phone.services.log(target, 'device.open_url', { url })
  const session = current()
  let handled = false
  if (typeof session?.openURL === 'function') {
    handled = (await session.openURL(url)) !== false
  } else {
    session?.event?.('open_url', JSON.stringify({ url }))
  }
  notice('Opened ' + url)
  return { ok: true, url, handled }
}

async function handleClipboard(action: 'get' | 'set', text?: string) {
  const session = current()
  if (action === 'set') {
    const value = String(text ?? '')
    s.phone.services.setClipboard(value)
    if (typeof session?.clipboard === 'function') await session.clipboard('set', value)
    else session?.event?.('clipboard', JSON.stringify({ action: 'set', text: value }))
    return { ok: true, action: 'set', text: value }
  }
  let value = s.phone.services.clipboardText
  if (typeof session?.clipboard === 'function') {
    const guest = await session.clipboard('get')
    if (typeof guest === 'string') {
      value = guest
      s.phone.services.setClipboard(guest, false)
    }
  }
  return { ok: true, action: 'get', text: value }
}

async function clearAppData(appId?: string) {
  const targetApp = (appId ? s.apps.find(a => a.id === appId) : undefined) ?? s.app
  const id = appId || targetApp?.id || 'system'
  if (!appId || appId === s.app?.id) {
    await s.session?.clearData?.()
  }
  if (targetApp && typeof indexedDB !== 'undefined' && typeof TextEncoder === 'function') {
    try {
      const { openAppStorage, profileId } = await import('./storage.mjs')
      const store = await openAppStorage(profileId(), targetApp)
      await store.clear()
    } catch {}
  }
  s.phone.services.log(id, 'app.clear_data', {})
  notice(targetApp ? 'Cleared data for ' + targetApp.title : 'App data cleared')
  return { ok: true, app: id }
}

async function exportAppSnapshot() {
  const targetApp = s.app
  if (!targetApp) { notice('Select an app before exporting a state snapshot.'); return }
  try {
    const { exportStateSnapshot, profileId } = await import('./storage.mjs')
    const snapshot = await exportStateSnapshot(profileId(), targetApp)
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${targetApp.id}-snapshot.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 60000)
    s.phone.services.log(targetApp.id, 'app.snapshot.export', { fields: Object.keys(snapshot.fields).length })
    notice(`Exported state snapshot for ${targetApp.title}`)
  } catch (err) {
    notice('Snapshot export failed: ' + (err instanceof Error ? err.message : String(err)))
  }
}

function importAppSnapshot() {
  const targetApp = s.app
  if (!targetApp) { notice('Select an app before importing a state snapshot.'); return }
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.json,application/json'
  input.onchange = async () => {
    const file = input.files?.[0]
    if (!file) return
    try {
      const raw = await file.text()
      const { importStateSnapshot, profileId } = await import('./storage.mjs')
      const res = await importStateSnapshot(profileId(), targetApp, raw)
      s.phone.services.log(targetApp.id, 'app.snapshot.import', { fields: res.fieldCount })
      notice(`Restored ${res.fieldCount} storage field${res.fieldCount === 1 ? '' : 's'} for ${targetApp.title}`)
      if (showing()) restart()
    } catch (err) {
      notice('Snapshot import failed: ' + (err instanceof Error ? err.message : String(err)))
    }
  }
  input.click()
}
const name = () => shellView.read('shell_capture_name', s, Date.now()) as string
async function captureCanvas() {
  const player = current()
  const canvas = await player?.snapshot?.() ?? player?.capture()
  if (canvas) flashShutter()
  return canvas
}
async function captureScreenshot(framed = false) {
  try {
    const canvas = await captureCanvas()
    if (framed) {
      framedScreenshot(canvas, s.device, s.display, !!s.phone.services.state.hardware.dark, name())
    } else {
      screenshot(canvas, name())
    }
  } catch (error) { notice(String(error)) }
}
async function copyCurrentScreenshot(framed = false) {
  try {
    const canvas = await captureCanvas()
    if (!canvas) { await copyScreenshot(null); return }
    const target = framed
      ? renderFramedScreenshot(canvas, s.device, s.display, !!s.phone.services.state.hardware.dark)
      : canvas
    await copyScreenshot(target, framed ? 'Framed screenshot' : 'Screenshot')
  } catch (error) { notice(String(error)) }
}
const shotMenu = $('shot-menu')
const shotMenuToggle = $<HTMLButtonElement>('shot-menu-toggle')
function setShotMenuOpen(open: boolean) {
  if (!shotMenu || !shotMenuToggle) return
  shotMenu.hidden = !open
  shotMenuToggle.setAttribute('aria-expanded', String(open))
  shotMenuToggle.classList.toggle('on', open)
}
if (shotMenuToggle && shotMenu) {
  shotMenuToggle.onclick = e => {
    e?.stopPropagation?.()
    setShotMenuOpen(Boolean(shotMenu.hidden))
  }
  const shotRawBtn = $('shot-raw')
  const shotFramedBtn = $('shot-framed')
  const shotCopyBtn = $('shot-copy')
  const shotCopyFramedBtn = $('shot-copy-framed')
  if (shotRawBtn) shotRawBtn.onclick = () => { setShotMenuOpen(false); void captureScreenshot(false) }
  if (shotFramedBtn) shotFramedBtn.onclick = () => { setShotMenuOpen(false); void captureScreenshot(true) }
  if (shotCopyBtn) shotCopyBtn.onclick = () => { setShotMenuOpen(false); void copyCurrentScreenshot(false) }
  if (shotCopyFramedBtn) shotCopyFramedBtn.onclick = () => { setShotMenuOpen(false); void copyCurrentScreenshot(true) }
  document.addEventListener?.('pointerdown', e => {
    if (shotMenu.hidden) return
    const target = e.target as Node | null
    if (target && (shotMenu.contains?.(target) || shotMenuToggle.contains?.(target))) return
    setShotMenuOpen(false)
  }, true)
}
$('shot').title = 'Save screenshot (S / ⌘S)'
$('shot').onclick = () => { setShotMenuOpen(false); void captureScreenshot(false) }
$('record').onclick = () => {
  toggleRecord(() => current()?.capture(), name())
  syncRecordingIsland()
  if (s.phone.page === 'quick') s.phone.draw()
}
function toggleShortcutsModal() {
  const dialog = $<HTMLDialogElement>('help')
  if (dialog?.open && dialog.getAttribute?.('data-mode') === 'shortcuts') {
    dialog.close?.()
    return false
  }
  help(true)
  return true
}
const shortcutsToolbarBtn = $('shortcuts-btn')
if (shortcutsToolbarBtn) shortcutsToolbarBtn.onclick = () => { toggleShortcutsModal() }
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

  recordPauseButton = document.createElement('button')
  recordPauseButton.id = 'record-pause'
  recordPauseButton.className = 'icon record-pause'
  recordPauseButton.hidden = true
  recordPauseButton.title = 'Pause recording'
  recordPauseButton.setAttribute('aria-label', 'Pause recording')
  recordPauseButton.setAttribute('aria-pressed', 'false')
  recordPauseButton.textContent = '❚❚'
  recordPauseButton.onclick = () => {
    const result = toggleRecordingPause()
    syncRecordingIsland()
    if (s.phone.page === 'quick') s.phone.draw()
    if (result.recording) notice(result.paused ? 'Recording paused' : 'Recording resumed')
  }

  recordStripButton = document.createElement('button')
  recordStripButton.id = 'record-export-strip'
  recordStripButton.className = 'icon record-strip'
  recordStripButton.hidden = true
  recordStripButton.title = 'Export recording PNG strip'
  recordStripButton.setAttribute('aria-label', 'Export recording PNG strip')
  recordStripButton.textContent = 'PNG'
  recordStripButton.onclick = () => {
    void exportRecordingPngStrip(name()).then(result => {
      notice(result.ok ? `Exported ${result.filename}` : 'No recorded frames for PNG strip.')
    })
  }

  if (typeof toolsBar.insertBefore === 'function') {
    toolsBar.insertBefore(keyboardButton, toolsDivider)
    toolsBar.insertBefore(shakeButton, toolsDivider)
    toolsBar.insertBefore(recordPauseButton, toolsDivider)
    toolsBar.insertBefore(recordStripButton, toolsDivider)
  } else {
    toolsBar.append?.(keyboardButton, shakeButton, recordPauseButton, recordStripButton)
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
  onRoute: (route: LocationRouteId) => s.phone.services.setRoute(route),
  isMuted: () => oil.muted(),
  onToggleAudio: toggleAudio,
  isFpsHudVisible: () => fpsHud.visible,
  onToggleFpsHud: visible => { fpsHud.setEnabled(visible) },
  onOpenURL: url => { void openDeepLink(url) },
  onClipboard: (action, text) => {
    if (action === 'set') { void handleClipboard('set', text); return }
    const cached = s.phone.services.clipboardText
    void handleClipboard('get').then(res => {
      const field = $<HTMLInputElement>('sim-clipboard-text')
      if (field && typeof res.text === 'string') field.value = res.text
    })
    return cached
  },
  onClearData: () => { void clearAppData() },
  onExportSnapshot: () => { void exportAppSnapshot() },
  onImportSnapshot: () => { importAppSnapshot() },
  onAppearanceMode: setAppearanceMode,
  onNotice: notice,
})

let visionDefsMounted = false
/* Wave 8 · Accessibility vision filters (Device Settings) */
function mountVisionFilterControls() {
  const defs = renderVisionFilterDefs()
  if (defs && !visionDefsMounted && typeof document !== 'undefined') {
    const host = document.body ?? document.documentElement
    if (host) {
      host.appendChild?.(defs)
      visionDefsMounted = true
    }
  }
  const host = simControls?.root ?? $('details')
  if (!host || typeof document.createElement !== 'function') return
  const section = document.createElement('section')
  section.id = 'vision-filter-panel'
  section.className = 'vision-filter-panel'
  const heading = document.createElement('h2')
  heading.textContent = 'Vision Simulation'
  const label = document.createElement('label')
  label.textContent = 'Color vision filter'
  const select = document.createElement('select')
  select.id = 'vision-filter-select'
  select.setAttribute('aria-label', 'Vision deficiency filter')
  for (const spec of VISION_FILTER_MODES) {
    const option = document.createElement('option')
    option.value = spec.id
    option.textContent = spec.label
    select.appendChild(option)
  }
  select.value = currentVisionFilter
  label.appendChild(select)
  const description = document.createElement('p')
  description.id = 'vision-filter-description'
  description.className = 'sim-status-hint'
  section.append(heading, label, description)
  visionFilterSelect = select
  visionFilterDescriptionEl = description
  if (typeof host.appendChild === 'function') host.appendChild(section)
  else host.append?.(section)
  select.onchange = () => setVisionFilter(select.value, true)
}
function setVisionFilter(mode: unknown, persist = true) {
  const applied = applyVisionFilter(screen, mode)
  currentVisionFilter = applied
  if (visionFilterSelect) visionFilterSelect.value = applied
  const spec = VISION_FILTER_MODES.find(item => item.id === applied)
  if (visionFilterDescriptionEl) visionFilterDescriptionEl.textContent = spec?.description || ''
  if (screen) {
    screen.dataset.visionFilter = applied
    screen.setAttribute('data-vision-filter', applied)
  }
  const deviceEl = $('device')
  if (deviceEl) {
    deviceEl.dataset.visionFilter = applied
    deviceEl.setAttribute('data-vision-filter', applied)
  }
  if (persist) {
    persistWorkspacePreferences({ visionFilter: applied })
    notice(`Vision filter: ${spec?.label || applied}`)
  }
  return applied
}
mountVisionFilterControls()
setVisionFilter(currentVisionFilter, false)

/* Wave 8 · Quick multi-device comparison preset switcher */
function switchDevicePreset(presetOrDevice: unknown) {
  const resolved = resolveDevicePreset(presetOrDevice)
  const target = resolved?.device ?? deviceForPreset(presetOrDevice)
  if (!target) return false
  if (s.device.id === target.id) {
    if (devicePresetSelect) devicePresetSelect.value = devicePresetForDevice(target)?.id || ''
    return false
  }
  const fromDevice = s.device
  const fromDisplay = s.display
  const rotated = !!s.display.landscape
  const toDisplay = metrics(target, !!(target.inner && oil.unfolded()), rotated, oil.angle()) as Display
  const predicted = computeDevicePresetDelta(fromDevice, fromDisplay, target, toDisplay)
  choose(target)
  const actual = computeDevicePresetDelta(fromDevice, fromDisplay, s.device, s.display)
  const summary = formatDevicePresetDelta(actual.viewport.width === 0 && actual.viewport.height === 0 && fromDevice.id === s.device.id ? predicted : actual)
  if (devicePresetDeltaEl) devicePresetDeltaEl.textContent = summary
  notice(summary)
  if (devicePresetSelect) {
    devicePresetSelect.value = devicePresetForDevice(s.device)?.id || (resolved?.preset.id || normalizeDevicePresetId(presetOrDevice) || '')
  }
  return true
}
function mountDevicePresetSwitcher() {
  const header = document.querySelector<HTMLElement>('header')
  if (!header || typeof document.createElement !== 'function') return
  const wrapper = document.createElement('div')
  wrapper.id = 'device-preset-switcher'
  wrapper.className = 'device-preset-switcher'
  const select = document.createElement('select')
  select.id = 'device-preset-select'
  select.setAttribute('aria-label', 'Quick device comparison preset')
  select.title = 'Compare form factors without losing session state'
  const placeholder = document.createElement('option')
  placeholder.value = ''
  placeholder.textContent = 'Compare preset…'
  select.appendChild(placeholder)
  for (const preset of DEVICE_PRESETS) {
    const option = document.createElement('option')
    option.value = preset.id
    option.textContent = preset.label
    option.title = preset.description
    select.appendChild(option)
  }
  select.value = devicePresetForDevice(s.device)?.id || ''
  select.onchange = () => { void switchDevicePreset(select.value) }
  const delta = document.createElement('span')
  delta.id = 'device-preset-delta'
  delta.className = 'device-preset-delta'
  delta.setAttribute('role', 'status')
  wrapper.append(select, delta)
  devicePresetSelect = select
  devicePresetDeltaEl = delta
  const runtimeEl = header.querySelector?.('#runtime')
  if (runtimeEl && typeof header.insertBefore === 'function') header.insertBefore(wrapper, runtimeEl)
  else if (typeof header.appendChild === 'function') header.appendChild(wrapper)
  else header.append?.(wrapper)
}
mountDevicePresetSwitcher()

// Collapsible Developer Inspector Drawer & Layout Bounds Overlay
type InspectorTab = 'console' | 'network' | 'layout' | 'performance'
const BOUND_COLORS = ['#0ea5e9', '#ec4899', '#8b5cf6', '#10b981', '#f59e0b', '#06b6d4']
let inspectorOpen = false
let inspectorTab: InspectorTab = 'console'
let showLayoutBounds = false
let showSafeAreaOverlay = false
let hoveredControlIndex = -1
let selectedControlIndex = -1
let layoutPickerActive = false
let inspectedControls: Control[] = []
let layoutRows: HTMLButtonElement[] = []
let layoutPickerBtn: HTMLButtonElement | undefined
let layoutReticleEl: HTMLElement | undefined
let activeConsoleChip = 'all'
let selectedNetworkId: number | null = null
let selectedNetworkEntry: NetworkLogEntry | null = null
let networkMethodSelect: HTMLSelectElement | undefined
let networkStatusSelect: HTMLSelectElement | undefined
let networkDetailEl: HTMLElement | undefined
let networkDetailTitleEl: HTMLElement | undefined
let networkDetailMetaEl: HTMLElement | undefined
let networkDetailCurlEl: HTMLElement | undefined
let networkDetailRequestHeadersEl: HTMLElement | undefined
let networkDetailResponseHeadersEl: HTMLElement | undefined
let networkDetailPreviewEl: HTMLElement | undefined
let networkDetailCopyBtn: HTMLButtonElement | undefined
let networkDetailCloseBtn: HTMLButtonElement | undefined
let perfBreakdownEl: HTMLElement | undefined
let perfSegGuestEl: HTMLElement | undefined
let perfSegPaintEl: HTMLElement | undefined
let perfSegIdleEl: HTMLElement | undefined
let perfJankSplitEl: HTMLElement | undefined
let layoutPollTimer = 0
let perfPollTimer = 0

const inspectorEl = $('dev-inspector')
const inspectorToggleBtn = $<HTMLButtonElement>('dev-inspector-toggle')
const inspectorCloseBtn = $<HTMLButtonElement>('dev-inspector-close')
const boundsChipBtn = $<HTMLButtonElement>('dev-bounds-chip')
const boundsOverlayEl = $('layout-bounds-overlay')
const boundsFrameEl = $('layout-bounds-frame')
const boundsToggleInput = $<HTMLInputElement>('dev-layout-bounds-toggle')
const safeAreaOverlayEl = $('safe-area-overlay')
const safeAreaFrameEl = $('safe-area-frame')
const safeAreaToggleInput = $<HTMLInputElement>('dev-safe-area-toggle')
const consoleFilterInput = $<HTMLInputElement>('dev-console-filter')
const consoleCategorySelect = $<HTMLSelectElement>('dev-console-category')
const consoleListEl = $('dev-console-list')
const consoleCountEl = $('dev-count-console')
const networkFilterInput = $<HTMLInputElement>('dev-network-filter')
const networkBodyEl = $('dev-network-body')
const networkEmptyEl = $('dev-network-empty')
const networkSummaryEl = $('dev-network-summary')
const networkCountEl = $('dev-count-network')
const layoutListEl = $('dev-layout-list')
const layoutSummaryEl = $('dev-layout-summary')
const layoutCountEl = $('dev-count-layout')
const perfCountEl = $('dev-count-performance')
const perfKpiFpsEl = $('dev-kpi-fps')
const perfFpsValEl = $('dev-perf-fps')
const perfAvgValEl = $('dev-perf-avg')
const perfKpiP95El = $('dev-kpi-p95')
const perfP95ValEl = $('dev-perf-p95')
const perfKpiJankEl = $('dev-kpi-jank')
const perfJankValEl = $('dev-perf-jank')
const perfMemoryValEl = $('dev-perf-memory')
const perfSummaryEl = $('dev-perf-summary')
const perfSparklineEl = $('dev-perf-sparkline')
const perfCopyBtn = $('dev-perf-copy')
const perfResetBtn = $('dev-perf-reset')
const consolePanelEl = $('dev-panel-console')
const networkPanelEl = $('dev-panel-network')
const layoutPanelEl = $('dev-panel-layout')
const performancePanelEl = $('dev-panel-performance')

function makeElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  id?: string,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (id) node.id = id
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}
function appendNode(parent: Element | null | undefined, child: Element): void {
  if (!parent) return
  if (typeof parent.appendChild === 'function') parent.appendChild(child)
  else parent.append?.(child)
}
function insertAfterToolbar(panel: Element | null | undefined, node: Element, before?: Element | null) {
  if (!panel) return
  if (before && typeof panel.insertBefore === 'function') panel.insertBefore(node, before)
  else appendNode(panel, node)
}

/* Wave 8 · Console filter chips & export buttons */
const consoleChipsEl = makeElement('div', 'dev-console-chips', 'dev-console-chips')
for (const chip of CONSOLE_FILTER_CHIPS) {
  const btn = makeElement('button', `dev-console-chip-${chip.id}`, 'dev-chip dev-console-chip', chip.label)
  btn.type = 'button'
  btn.setAttribute('data-chip', chip.id)
  btn.setAttribute('data-console-chip', chip.id)
  btn.setAttribute('aria-pressed', String(chip.id === 'all'))
  btn.onclick = () => setConsoleChip(chip.id)
  consoleChipsEl.appendChild(btn)
}
insertAfterToolbar(consolePanelEl, consoleChipsEl, consoleListEl)
const consoleToolbar = consolePanelEl?.querySelector?.('.dev-toolbar')
if (consoleToolbar) {
  const exportJsonBtn = makeElement('button', 'dev-console-export-json', 'dev-action', 'Export JSON')
  exportJsonBtn.type = 'button'
  exportJsonBtn.onclick = () => exportConsoleTab('json')
  const exportLogBtn = makeElement('button', 'dev-console-export-log', 'dev-action', 'Export .log')
  exportLogBtn.type = 'button'
  exportLogBtn.onclick = () => exportConsoleTab('log')
  appendNode(consoleToolbar, exportJsonBtn)
  appendNode(consoleToolbar, exportLogBtn)
}
function setConsoleChip(chip: string) {
  activeConsoleChip = chip
  if (consoleChipsEl) {
    const buttons = consoleChipsEl.children ? Array.from(consoleChipsEl.children as ArrayLike<Element>) : []
    for (const btn of buttons) {
      const id = btn.getAttribute?.('data-chip') || ''
      btn.setAttribute('aria-pressed', String(id === chip))
      btn.classList?.toggle?.('on', id === chip)
    }
  }
  renderConsoleTab()
}
function exportConsoleTab(format: 'json' | 'log') {
  const payload = buildConsoleExport(filteredConsoleEvents(), format)
  const saved = saveTextFile(payload.filename, payload.content, payload.mimeType)
  notice(saved ? `Exported ${payload.filename}` : `Prepared ${payload.filename}`)
  return payload
}

/* Wave 8 · Network method/status filters & detail drawer */
const networkToolbar = networkPanelEl?.querySelector?.('.dev-toolbar')
if (networkToolbar) {
  const methodSelect = makeElement('select', 'dev-network-method-filter', 'dev-select')
  methodSelect.setAttribute('aria-label', 'Filter network requests by HTTP method')
  for (const method of NETWORK_METHOD_FILTERS) {
    const option = makeElement('option')
    option.value = method
    option.textContent = method === 'ALL' ? 'All methods' : method
    methodSelect.appendChild(option)
  }
  methodSelect.value = 'ALL'
  methodSelect.onchange = () => renderNetworkTab()
  const statusSelect = makeElement('select', 'dev-network-status-filter', 'dev-select')
  statusSelect.setAttribute('aria-label', 'Filter network requests by status')
  for (const status of NETWORK_STATUS_FILTERS) {
    const option = makeElement('option')
    option.value = status
    option.textContent = status === 'ALL' ? 'All status' : status
    statusSelect.appendChild(option)
  }
  statusSelect.value = 'ALL'
  statusSelect.onchange = () => renderNetworkTab()
  networkMethodSelect = methodSelect
  networkStatusSelect = statusSelect
  appendNode(networkToolbar, methodSelect)
  appendNode(networkToolbar, statusSelect)
  const clearFiltersBtn = makeElement('button', 'dev-network-clear-filters', 'dev-action', 'Reset Filters')
  clearFiltersBtn.type = 'button'
  clearFiltersBtn.onclick = () => resetNetworkFilters()
  appendNode(networkToolbar, clearFiltersBtn)
}
function resetNetworkFilters() {
  if (networkFilterInput) networkFilterInput.value = ''
  if (networkMethodSelect) networkMethodSelect.value = 'ALL'
  if (networkStatusSelect) networkStatusSelect.value = 'ALL'
  renderNetworkTab()
}
const networkDetail = makeElement('div', 'dev-network-detail', 'dev-network-detail')
networkDetail.hidden = true
networkDetail.setAttribute('aria-hidden', 'true')
const netDetailHead = makeElement('div', 'dev-network-detail-head', 'dev-network-detail-head')
networkDetailTitleEl = makeElement('strong', 'dev-network-detail-title', 'dev-network-detail-title', 'Request')
netDetailHead.appendChild(networkDetailTitleEl)
const detailActions = makeElement('div', 'dev-network-detail-actions', 'dev-network-detail-actions')
networkDetailCopyBtn = makeElement('button', 'dev-network-copy-curl', 'dev-action', 'Copy as cURL')
networkDetailCopyBtn.type = 'button'
networkDetailCopyBtn.onclick = () => copySelectedNetworkCurl()
networkDetailCloseBtn = makeElement('button', 'dev-network-detail-close', 'dev-action', 'Close')
networkDetailCloseBtn.type = 'button'
networkDetailCloseBtn.onclick = () => closeNetworkDetail()
detailActions.append(networkDetailCopyBtn, networkDetailCloseBtn)
netDetailHead.appendChild(detailActions)
networkDetailMetaEl = makeElement('div', 'dev-network-detail-meta', 'dev-network-detail-meta', '')
networkDetailCurlEl = makeElement('pre', 'dev-network-curl', 'dev-curl', '')
networkDetailRequestHeadersEl = makeElement('pre', 'dev-network-request-headers', 'dev-net-headers', '')
networkDetailResponseHeadersEl = makeElement('pre', 'dev-network-response-headers', 'dev-net-headers', '')
networkDetailPreviewEl = makeElement('pre', 'dev-network-preview', 'dev-net-preview', '')
networkDetail.append(
  netDetailHead,
  networkDetailMetaEl,
  makeElement('h3', undefined, 'dev-net-section-title', 'cURL'),
  networkDetailCurlEl,
  makeElement('h3', undefined, 'dev-net-section-title', 'Request headers'),
  networkDetailRequestHeadersEl,
  makeElement('h3', undefined, 'dev-net-section-title', 'Response headers'),
  networkDetailResponseHeadersEl,
  makeElement('h3', undefined, 'dev-net-section-title', 'Response preview'),
  networkDetailPreviewEl,
)
networkDetailEl = networkDetail
appendNode(networkPanelEl, networkDetail)
function formatHeadersForDisplay(headers: Record<string, string>): string {
  return Object.entries(headers).map(([key, value]) => `${key}: ${value}`).join('\n')
}
function openNetworkDetail(entry: NetworkLogEntry) {
  selectedNetworkId = entry.id
  selectedNetworkEntry = entry
  if (!networkDetailEl) return
  const details = networkResponseDetails(entry)
  if (networkDetailTitleEl) networkDetailTitleEl.textContent = `${details.method} ${details.url || '/'}`
  if (networkDetailMetaEl) {
    const statusLabel = details.status !== null ? `${details.status} ${details.statusText}` : details.error !== null ? `ERR ${details.error}` : details.statusText
    networkDetailMetaEl.textContent = `${statusLabel} · ${details.timeMs} ms · ${formatBytes(details.bytes)} · ${details.profile}`
  }
  if (networkDetailCurlEl) networkDetailCurlEl.textContent = formatCurlCommand(entry)
  if (networkDetailRequestHeadersEl) networkDetailRequestHeadersEl.textContent = formatHeadersForDisplay(details.requestHeaders)
  if (networkDetailResponseHeadersEl) networkDetailResponseHeadersEl.textContent = formatHeadersForDisplay(details.responseHeaders)
  if (networkDetailPreviewEl) {
    networkDetailPreviewEl.dataset.format = details.isJson ? 'json' : 'text'
    networkDetailPreviewEl.setAttribute('data-format', details.isJson ? 'json' : 'text')
    networkDetailPreviewEl.textContent = details.formattedBody
  }
  networkDetailEl.hidden = false
  networkDetailEl.setAttribute('aria-hidden', 'false')
  networkDetailEl.setAttribute('data-net-id', String(entry.id))
  renderNetworkTab()
}
function closeNetworkDetail() {
  selectedNetworkId = null
  selectedNetworkEntry = null
  if (networkDetailEl) {
    networkDetailEl.hidden = true
    networkDetailEl.setAttribute('aria-hidden', 'true')
  }
  renderNetworkTab()
}
function copySelectedNetworkCurl() {
  if (!selectedNetworkEntry) return ''
  const curl = formatCurlCommand(selectedNetworkEntry)
  void navigator?.clipboard?.writeText?.(curl)
  notice('Copied cURL command')
  return curl
}

/* Wave 8 · Layout crosshair picker */
const layoutToolbar = layoutPanelEl?.querySelector?.('.dev-toolbar')
if (layoutToolbar) {
  const pickerBtn = makeElement('button', 'dev-layout-picker-toggle', 'dev-action', 'Crosshair')
  pickerBtn.type = 'button'
  pickerBtn.setAttribute('aria-pressed', 'false')
  pickerBtn.setAttribute('aria-label', 'Toggle crosshair element picker')
  pickerBtn.setAttribute('data-layout-picker-toggle', 'true')
  pickerBtn.title = 'Pick an element on the device screen'
  pickerBtn.onclick = () => setLayoutPickerActive(!layoutPickerActive)
  layoutPickerBtn = pickerBtn
  appendNode(layoutToolbar, pickerBtn)
}
{
  const stageEl = $('stage')
  const reticle = makeElement('div', 'layout-picker-reticle', 'layout-picker-reticle')
  reticle.hidden = true
  reticle.setAttribute('aria-hidden', 'true')
  const ring = makeElement('div', undefined, 'layout-picker-reticle-ring')
  const label = makeElement('span', 'layout-picker-reticle-label', 'layout-picker-reticle-label', '')
  reticle.append(ring, label)
  layoutReticleEl = reticle
  appendNode(stageEl, reticle)
}

/* Wave 8 · Performance breakdown bar & CSV/JSON exports */
const perfActionsEl = performancePanelEl?.querySelector?.('.dev-perf-actions')
if (perfActionsEl) {
  const csvBtn = makeElement('button', 'dev-perf-export-csv', 'dev-action', 'Export CSV')
  csvBtn.type = 'button'
  csvBtn.onclick = () => exportPerformanceTab('csv')
  const jsonBtn = makeElement('button', 'dev-perf-export-json', 'dev-action', 'Export JSON')
  jsonBtn.type = 'button'
  jsonBtn.onclick = () => exportPerformanceTab('json')
  appendNode(perfActionsEl, csvBtn)
  appendNode(perfActionsEl, jsonBtn)
}
{
  const breakdown = makeElement('div', 'dev-perf-breakdown', 'dev-perf-breakdown')
  const bar = makeElement('div', 'dev-perf-breakdown-bar', 'dev-perf-breakdown-bar')
  perfSegGuestEl = makeElement('span', 'dev-perf-seg-guest', 'dev-perf-segment guest dev-perf-breakdown-guest', 'Guest')
  perfSegPaintEl = makeElement('span', 'dev-perf-seg-paint', 'dev-perf-segment paint dev-perf-breakdown-paint', 'Paint')
  perfSegIdleEl = makeElement('span', 'dev-perf-seg-idle', 'dev-perf-segment idle dev-perf-breakdown-idle', 'Idle')
  perfSegGuestEl.setAttribute('data-segment', 'guest')
  perfSegPaintEl.setAttribute('data-segment', 'paint')
  perfSegIdleEl.setAttribute('data-segment', 'idle')
  bar.append(perfSegGuestEl, perfSegPaintEl, perfSegIdleEl)
  perfJankSplitEl = makeElement('span', 'dev-perf-jank-split', 'dev-perf-jank-split', `>${JANK_16_7_MS}ms 0 · >${JANK_33_3_MS}ms 0`)
  breakdown.append(bar, perfJankSplitEl)
  perfBreakdownEl = breakdown
  const perfBodyEl = performancePanelEl?.querySelector?.('.dev-perf-body')
  appendNode(perfBodyEl ?? performancePanelEl, breakdown)
}
function exportPerformanceTab(format: 'csv' | 'json') {
  const payload = buildPerformanceExport(buildPerformanceReport(), format)
  const saved = saveTextFile(payload.filename, payload.content, payload.mimeType)
  notice(saved ? `Exported ${payload.filename}` : `Prepared ${payload.filename}`)
  return payload
}

function formatBytes(bytes: number): string {
  if (!(bytes > 0)) return '0 B'
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB'
}
function formatEventTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
}
function filteredConsoleEvents() {
  const q = (consoleFilterInput?.value || '').trim().toLowerCase()
  const cat = consoleCategorySelect?.value || 'all'
  return filterConsoleEvents(s.phone.services.events, { query: q, category: cat, chip: activeConsoleChip })
}
function renderConsoleTab() {
  if (consoleCountEl) consoleCountEl.textContent = String(s.phone.services.events.length)
  if (!consoleListEl || !inspectorOpen || inspectorTab !== 'console') return
  const rows = filteredConsoleEvents()
  if (!rows.length) {
    const empty = document.createElement('div')
    empty.className = 'dev-empty'
    empty.textContent = s.phone.services.events.length ? 'No events match this filter.' : 'No simulator events yet.'
    consoleListEl.replaceChildren(empty)
    return
  }
  const nodes = rows.slice(-200).reverse().map(ev => {
    const row = document.createElement('div')
    const severity = consoleEventSeverity(ev)
    const category = consoleEventCategory(ev)
    row.className = `dev-event-row severity-${severity}`
    row.setAttribute('data-severity', severity)
    row.setAttribute('data-category', category)
    const seq = document.createElement('span')
    seq.className = 'dev-event-seq'
    seq.textContent = '#' + ev.sequence
    const ts = document.createElement('span')
    ts.className = 'dev-event-time'
    ts.textContent = formatEventTime(ev.time)
    const app = document.createElement('span')
    app.className = 'dev-event-app'
    app.textContent = ev.app
    app.title = ev.app
    const type = document.createElement('span')
    type.className = 'dev-event-type'
    type.textContent = ev.type
    type.title = ev.type
    const detail = document.createElement('span')
    detail.className = 'dev-event-detail'
    const text = ev.detail == null ? '' : typeof ev.detail === 'string' ? ev.detail : JSON.stringify(ev.detail)
    detail.textContent = text
    detail.title = text
    row.append(seq, ts, app, type, detail)
    return row
  })
  consoleListEl.replaceChildren(...nodes)
}
function renderNetworkTab() {
  const logs = s.phone.services.networkLogs
  if (networkCountEl) networkCountEl.textContent = String(logs.length)
  if (!networkBodyEl || !inspectorOpen || inspectorTab !== 'network') return
  const filtered = filterNetworkEntries(logs, {
    query: networkFilterInput?.value || '',
    method: networkMethodSelect?.value || 'ALL',
    status: networkStatusSelect?.value || 'ALL',
  }) as NetworkLogEntry[]
  const errors = filtered.filter(e => !e.ok).length
  if (networkSummaryEl) {
    networkSummaryEl.textContent = `${filtered.length} request${filtered.length === 1 ? '' : 's'}${errors ? ` · ${errors} err` : ''}`
  }
  if (networkEmptyEl) networkEmptyEl.hidden = filtered.length > 0
  if (selectedNetworkEntry && selectedNetworkId !== null) {
    const match = logs.find(entry => entry.id === selectedNetworkId)
    if (match) {
      const details = networkResponseDetails(match)
      if (networkDetailMetaEl) {
        const statusLabel = details.status !== null ? `${details.status} ${details.statusText}` : details.error !== null ? `ERR ${details.error}` : details.statusText
        networkDetailMetaEl.textContent = `${statusLabel} · ${details.timeMs} ms · ${formatBytes(details.bytes)} · ${details.profile}`
      }
    }
  }
  const rows = filtered.slice().reverse().map(entry => {
    const tr = document.createElement('tr')
    tr.setAttribute('data-net-id', String(entry.id))
    tr.setAttribute('tabindex', '0')
    tr.className = selectedNetworkId === entry.id ? 'selected' : ''
    tr.onclick = () => openNetworkDetail(entry)
    tr.onkeydown = (event: KeyboardEvent) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault?.()
        openNetworkDetail(entry)
      }
    }
    const tdMethod = document.createElement('td')
    const methodBadge = document.createElement('span')
    methodBadge.className = 'dev-method'
    methodBadge.setAttribute('data-method', entry.method)
    methodBadge.textContent = entry.method
    tdMethod.append(methodBadge)

    const tdEndpoint = document.createElement('td')
    const endpoint = (entry.origin || '') + (entry.path || '')
    tdEndpoint.textContent = endpoint || '/'
    tdEndpoint.title = endpoint || '/'

    const tdStatus = document.createElement('td')
    const statusPill = document.createElement('span')
    statusPill.className = 'dev-status'
    const tier = entry.error !== null ? 'err'
      : entry.status !== null && entry.status >= 200 && entry.status < 300 ? 'ok'
      : entry.status !== null && entry.status >= 300 && entry.status < 400 ? 'redirect'
      : 'err'
    statusPill.setAttribute('data-tier', tier)
    statusPill.textContent = entry.status !== null ? String(entry.status) : (entry.error !== null ? 'ERR ' + entry.error : 'ERR')
    tdStatus.append(statusPill)

    const tdTime = document.createElement('td')
    tdTime.textContent = entry.ms + ' ms'

    const tdSize = document.createElement('td')
    tdSize.textContent = formatBytes(entry.bytes)

    const tdProfile = document.createElement('td')
    const profPill = document.createElement('span')
    profPill.className = 'dev-profile-pill'
    profPill.textContent = entry.profile
    tdProfile.append(profPill)

    tr.append(tdMethod, tdEndpoint, tdStatus, tdTime, tdSize, tdProfile)
    return tr
  })
  networkBodyEl.replaceChildren(...rows)
  if (networkDetailEl) networkDetailEl.hidden = !(selectedNetworkId !== null && selectedNetworkEntry !== null)
}
renderLayoutOverlay = () => {
  if (!boundsOverlayEl || !boundsFrameEl) return
  const hasHover = hoveredControlIndex >= 0 && hoveredControlIndex < inspectedControls.length
  const active = showLayoutBounds || hasHover
  boundsOverlayEl.hidden = !active
  if (!active) {
    boundsFrameEl.replaceChildren()
    return
  }
  const stageEl = $('stage')
  const stageRect = stageEl?.getBoundingClientRect?.()
  const screenRect = screen?.getBoundingClientRect?.()
  const d = s.display
  const hasScreenBox = !!stageRect && !!screenRect && screenRect.width > 0 && screenRect.height > 0
  const frameLeft = hasScreenBox ? screenRect.left - stageRect.left : 0
  const frameTop = hasScreenBox ? screenRect.top - stageRect.top : 0
  const frameWidth = hasScreenBox ? screenRect.width : d.width
  const frameHeight = hasScreenBox ? screenRect.height : d.height
  boundsFrameEl.style.left = frameLeft + 'px'
  boundsFrameEl.style.top = frameTop + 'px'
  boundsFrameEl.style.width = frameWidth + 'px'
  boundsFrameEl.style.height = frameHeight + 'px'
  const sx = d.px > 0 ? frameWidth / d.px : 1
  const sy = d.py > 0 ? frameHeight / d.py : 1

  const boxes: HTMLElement[] = []
  const appendBox = (ctrl: Control, idx: number, hovered: boolean) => {
    const box = document.createElement('div')
    box.className = hovered ? 'layout-bounds-box hovered' : 'layout-bounds-box'
    box.setAttribute('data-control-index', String(idx))
    const color = BOUND_COLORS[idx % BOUND_COLORS.length]
    box.style.setProperty('--bound-color', color)
    box.style.left = (ctrl.x * sx) + 'px'
    box.style.top = (ctrl.y * sy) + 'px'
    box.style.width = Math.max(1, ctrl.width * sx) + 'px'
    box.style.height = Math.max(1, ctrl.height * sy) + 'px'
    const tag = document.createElement('span')
    tag.className = 'layout-bounds-tag'
    const baseLabel = ctrl.label || ctrl.role || ('#' + idx)
    tag.textContent = hovered
      ? `${baseLabel} · ${Math.round(ctrl.width)}×${Math.round(ctrl.height)}`
      : (ctrl.role ? `${ctrl.role}: ${baseLabel}` : baseLabel)
    box.append(tag)
    boxes.push(box)
  }
  if (showLayoutBounds) {
    for (let i = 0; i < inspectedControls.length; i++) {
      appendBox(inspectedControls[i], i, i === hoveredControlIndex)
    }
  } else if (hasHover) {
    appendBox(inspectedControls[hoveredControlIndex], hoveredControlIndex, true)
  }
  boundsFrameEl.replaceChildren(...boxes)
}
renderSafeAreaGuides = () => {
  if (!safeAreaOverlayEl || !safeAreaFrameEl) return
  safeAreaOverlayEl.hidden = !showSafeAreaOverlay
  safeAreaOverlayEl.setAttribute('data-visible', String(showSafeAreaOverlay))
  if (!showSafeAreaOverlay) {
    safeAreaFrameEl.replaceChildren()
    return
  }
  const stageEl = $('stage')
  const stageRect = stageEl?.getBoundingClientRect?.()
  const screenRect = screen?.getBoundingClientRect?.()
  const d = s.display
  const hasScreenBox = !!stageRect && !!screenRect && screenRect.width > 0 && screenRect.height > 0
  const frameLeft = hasScreenBox ? screenRect.left - stageRect.left : 0
  const frameTop = hasScreenBox ? screenRect.top - stageRect.top : 0
  const frameWidth = hasScreenBox ? screenRect.width : d.width
  const frameHeight = hasScreenBox ? screenRect.height : d.height
  safeAreaFrameEl.style.left = frameLeft + 'px'
  safeAreaFrameEl.style.top = frameTop + 'px'
  safeAreaFrameEl.style.width = frameWidth + 'px'
  safeAreaFrameEl.style.height = frameHeight + 'px'
  renderSafeAreaOverlay(safeAreaFrameEl, d, s.device, frameWidth, frameHeight)
}
function renderLayoutTab() {
  if (layoutCountEl) layoutCountEl.textContent = String(inspectedControls.length)
  if (layoutSummaryEl) {
    const base = `${inspectedControls.length} control${inspectedControls.length === 1 ? '' : 's'}`
    layoutSummaryEl.textContent = selectedControlIndex >= 0 && selectedControlIndex < inspectedControls.length
      ? `${base} · selected #${selectedControlIndex}`
      : base
  }
  if (!layoutListEl || !inspectorOpen || inspectorTab !== 'layout') return
  if (!inspectedControls.length) {
    layoutRows = []
    const empty = document.createElement('div')
    empty.className = 'dev-empty'
    empty.textContent = 'No accessible controls reported by the active screen.'
    layoutListEl.replaceChildren(empty)
    return
  }
  const rows = inspectedControls.map((ctrl, idx) => {
    const btn = document.createElement('button')
    btn.type = 'button'
    const active = idx === hoveredControlIndex || idx === selectedControlIndex
    btn.className = 'dev-layout-row' + (active ? ' active' : '') + (idx === selectedControlIndex ? ' selected' : '')
    btn.setAttribute('data-control-index', String(idx))
    btn.setAttribute('data-selected', String(idx === selectedControlIndex))
    const role = document.createElement('span')
    role.className = 'dev-layout-role'
    role.textContent = ctrl.role || 'control'
    const label = document.createElement('span')
    label.className = 'dev-layout-label'
    label.textContent = ctrl.label || '(unlabeled)'
    label.title = ctrl.label || '(unlabeled)'
    const rect = document.createElement('span')
    rect.className = 'dev-layout-rect'
    rect.textContent = `${Math.round(ctrl.x)}, ${Math.round(ctrl.y)} · ${Math.round(ctrl.width)}×${Math.round(ctrl.height)}`
    btn.append(role, label, rect)
    const enter = () => {
      hoveredControlIndex = idx
      renderLayoutOverlay?.()
      if (idx === selectedControlIndex) btn.classList?.add?.('selected')
    }
    const leave = () => {
      if (hoveredControlIndex === idx) {
        hoveredControlIndex = -1
        renderLayoutOverlay?.()
        renderLayoutTab()
      }
    }
    btn.onpointerenter = enter
    btn.onmouseenter = enter
    btn.onfocus = enter
    btn.onpointerleave = leave
    btn.onmouseleave = leave
    btn.onblur = leave
    btn.onclick = () => selectLayoutControl(idx)
    return btn
  })
  layoutRows = rows
  layoutListEl.replaceChildren(...rows)
}
function selectLayoutControl(idx: number) {
  if (idx < 0 || idx >= inspectedControls.length) {
    selectedControlIndex = -1
    renderLayoutTab()
    return false
  }
  selectedControlIndex = idx
  hoveredControlIndex = idx
  renderLayoutTab()
  renderLayoutOverlay?.()
  const row = layoutRows[idx]
  row?.scrollIntoView?.({ block: 'nearest' })
  row?.focus?.()
  const ctrl = inspectedControls[idx]
  if (layoutReticleEl) {
    const labelEl = layoutReticleEl.querySelector?.('#layout-picker-reticle-label') as HTMLElement | null
    if (labelEl && ctrl) labelEl.textContent = `${ctrl.role || 'control'}: ${ctrl.label || '(unlabeled)'} · ${Math.round(ctrl.width)}×${Math.round(ctrl.height)}`
  }
  return true
}
function setLayoutPickerActive(on: boolean) {
  layoutPickerActive = !!on
  if (layoutPickerBtn) {
    layoutPickerBtn.setAttribute('aria-pressed', String(layoutPickerActive))
    layoutPickerBtn.classList?.toggle?.('on', layoutPickerActive)
    layoutPickerBtn.classList?.toggle?.('active', layoutPickerActive)
  }
  if (screen) {
    screen.dataset.layoutPicker = String(layoutPickerActive)
    screen.setAttribute('data-layout-picker', String(layoutPickerActive))
    screen.classList?.toggle?.('layout-picker-active', layoutPickerActive)
  }
  if (layoutReticleEl) layoutReticleEl.hidden = !layoutPickerActive
  if (!layoutPickerActive) {
    hoveredControlIndex = -1
    renderLayoutOverlay?.()
  } else {
    refreshLayoutInspector?.()
  }
  syncLayoutTimer()
}
function updateLayoutPickerFromPointer(
  event: { clientX?: number, clientY?: number } | null | undefined,
  select: boolean,
) {
  if (!layoutPickerActive || !event) return
  const clientX = Number(event.clientX), clientY = Number(event.clientY)
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return
  const rect = screen?.getBoundingClientRect?.()
  const stageRect = $('stage')?.getBoundingClientRect?.()
  const point = controlPointFromClient(clientX, clientY, rect, s.display)
  const idx = point ? hitTestControl(inspectedControls, point.x, point.y) : -1
  hoveredControlIndex = idx
  renderLayoutOverlay?.()
  if (layoutReticleEl) {
    layoutReticleEl.hidden = false
    if (stageRect) {
      layoutReticleEl.style.left = (clientX - stageRect.left) + 'px'
      layoutReticleEl.style.top = (clientY - stageRect.top) + 'px'
    }
    layoutReticleEl.setAttribute('data-control-index', String(idx))
    layoutReticleEl.setAttribute('data-hit', String(idx >= 0))
    const labelEl = layoutReticleEl.querySelector?.('#layout-picker-reticle-label') as HTMLElement | null
    if (labelEl) {
      const ctrl = idx >= 0 ? inspectedControls[idx] : undefined
      labelEl.textContent = ctrl
        ? `${ctrl.role || 'control'}: ${ctrl.label || '(unlabeled)'}`
        : `${Math.round(clientX)}, ${Math.round(clientY)}`
    }
  }
  if (select) {
    if (idx >= 0) selectLayoutControl(idx)
    else {
      selectedControlIndex = -1
      renderLayoutTab()
    }
  }
}
refreshLayoutInspector = () => {
  if (!showLayoutBounds && !layoutPickerActive && !(inspectorOpen && inspectorTab === 'layout')) return
  let controls: Control[] = []
  try {
    const info = current()?.inspect?.()
    if (Array.isArray(info?.controls)) controls = info.controls
  } catch {}
  inspectedControls = controls
  if (hoveredControlIndex >= inspectedControls.length) hoveredControlIndex = -1
  if (selectedControlIndex >= inspectedControls.length) selectedControlIndex = -1
  renderLayoutTab()
  renderLayoutOverlay?.()
}
function buildPerformanceReport() {
  const activeRuntime = showing() && s.app ? runtime() : 'system'
  const stats = s.meter.snapshot({ session: current(), runtime: activeRuntime })
  return {
    timestamp: new Date().toISOString(),
    app: showing() && s.app ? s.app.id : 'home',
    device: s.device.id,
    runtime: activeRuntime,
    ...stats,
    jankCounts: computeJankCounts(stats.history),
    breakdown: computeFrameBreakdown(stats.history),
  }
}
function renderPerformanceSparkline(history: number[]) {
  if (!perfSparklineEl) return
  const SVG_NS = 'http://www.w3.org/2000/svg'
  const width = 600
  const height = 112
  const padTop = 10
  const padBottom = 14
  const plotH = height - padTop - padBottom
  const baselineY = padTop + plotH
  const samples = history.slice(-FRAME_HISTORY_LIMIT)
  let peak = 50
  for (let i = 0; i < samples.length; i++) {
    if (samples[i] > peak) peak = samples[i]
  }
  const yOf = (ms: number) => padTop + plotH - (Math.min(Math.max(0, ms), peak) / peak) * plotH
  const mk = (tag: string, attrs: Record<string, string>) => {
    const node = document.createElementNS(SVG_NS, tag)
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
    return node
  }

  const nodes: Element[] = []
  nodes.push(mk('line', {
    class: 'dev-perf-baseline',
    x1: '0',
    y1: baselineY.toFixed(1),
    x2: String(width),
    y2: baselineY.toFixed(1),
    stroke: 'currentColor',
    'stroke-opacity': '0.18',
    'stroke-width': '1',
  }))

  const y60 = yOf(TARGET_60FPS_MS)
  nodes.push(mk('line', {
    class: 'dev-perf-threshold threshold-60',
    'data-threshold': '16.6',
    x1: '0',
    y1: y60.toFixed(1),
    x2: String(width),
    y2: y60.toFixed(1),
    stroke: '#34c759',
    'stroke-opacity': '0.65',
    'stroke-width': '1',
    'stroke-dasharray': '4 3',
  }))
  const label60 = mk('text', {
    class: 'dev-perf-axis-label',
    'data-threshold': '16.6',
    x: '4',
    y: Math.max(9, y60 - 2.5).toFixed(1),
    fill: '#34c759',
    'font-size': '9.5',
  })
  label60.textContent = '16.6ms (60fps)'
  nodes.push(label60)

  const y30 = yOf(TARGET_30FPS_MS)
  nodes.push(mk('line', {
    class: 'dev-perf-threshold threshold-30',
    'data-threshold': '33.3',
    x1: '0',
    y1: y30.toFixed(1),
    x2: String(width),
    y2: y30.toFixed(1),
    stroke: '#ff9f0a',
    'stroke-opacity': '0.7',
    'stroke-width': '1',
    'stroke-dasharray': '4 3',
  }))
  const label30 = mk('text', {
    class: 'dev-perf-axis-label',
    'data-threshold': '33.3',
    x: '4',
    y: Math.max(9, y30 - 2.5).toFixed(1),
    fill: '#ff9f0a',
    'font-size': '9.5',
  })
  label30.textContent = '33.3ms (30fps)'
  nodes.push(label30)

  const slotWidth = width / FRAME_HISTORY_LIMIT
  const barWidth = slotWidth - 2.5
  const startSlot = FRAME_HISTORY_LIMIT - samples.length
  const points: string[] = []
  for (let i = 0; i < samples.length; i++) {
    const ms = samples[i]
    const tier = frameTimeTier(ms)
    const color = tier === 'poor' ? '#ff453a' : tier === 'warn' ? '#ff9f0a' : '#34c759'
    const x = (startSlot + i) * slotWidth + 1.25
    const y = yOf(ms)
    const barH = Math.max(2, baselineY - y)
    nodes.push(mk('rect', {
      class: 'dev-perf-bar',
      'data-tier': tier,
      'data-ms': String(ms),
      x: x.toFixed(2),
      y: y.toFixed(2),
      width: barWidth.toFixed(2),
      height: barH.toFixed(2),
      rx: '1.5',
      fill: color,
    }))
    points.push(`${(x + barWidth / 2).toFixed(2)},${y.toFixed(2)}`)
  }
  if (points.length >= 2) {
    nodes.push(mk('polyline', {
      class: 'dev-perf-line',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-opacity': '0.45',
      'stroke-width': '1.25',
      points: points.join(' '),
    }))
  }
  perfSparklineEl.replaceChildren(...nodes)
}
function renderPerformanceTab() {
  const activeRuntime = showing() && s.app ? runtime() : 'system'
  const stats = s.meter.snapshot({ session: current(), runtime: activeRuntime })
  const roundedFps = Math.round(stats.fps)
  if (perfCountEl) perfCountEl.textContent = `${roundedFps} fps`
  if (!inspectorOpen || inspectorTab !== 'performance') return
  if (perfFpsValEl) perfFpsValEl.textContent = String(roundedFps)
  if (perfKpiFpsEl) {
    const fpsTier = stats.fps <= 0 ? 'idle' : stats.fps >= 50 ? 'good' : stats.fps >= 30 ? 'warn' : 'poor'
    perfKpiFpsEl.setAttribute('data-tier', fpsTier)
  }
  if (perfAvgValEl) perfAvgValEl.textContent = `${stats.avgFrameMs.toFixed(1)} ms`
  if (perfP95ValEl) perfP95ValEl.textContent = `${stats.p95FrameMs.toFixed(1)} ms`
  if (perfKpiP95El) {
    perfKpiP95El.setAttribute('data-tier', stats.history.length === 0 ? 'idle' : frameTimeTier(stats.p95FrameMs))
  }
  if (perfJankValEl) perfJankValEl.textContent = String(stats.jankFrames)
  if (perfKpiJankEl) {
    perfKpiJankEl.setAttribute('data-tier', stats.jankFrames === 0 ? 'good' : stats.jankFrames <= 5 ? 'warn' : 'poor')
    perfKpiJankEl.setAttribute('data-jank16', String(stats.jank16Frames))
    perfKpiJankEl.setAttribute('data-jank33', String(stats.jank33Frames))
    perfKpiJankEl.title = `${stats.jankFrames} frames >20ms · ${stats.longFrames} frames >33ms · ${stats.droppedFrames} dropped · >16.7ms ${stats.jank16Frames} · >33.3ms ${stats.jank33Frames}`
  }
  const breakdown = computeFrameBreakdown(stats.history)
  if (perfBreakdownEl) {
    perfBreakdownEl.setAttribute('data-jank16', String(stats.jank16Frames))
    perfBreakdownEl.setAttribute('data-jank33', String(stats.jank33Frames))
    perfBreakdownEl.setAttribute('data-frames', String(breakdown.frames))
    perfBreakdownEl.title = `Guest ${breakdown.guestMs.toFixed(1)}ms · Paint ${breakdown.paintMs.toFixed(1)}ms · Idle ${breakdown.idleMs.toFixed(1)}ms`
  }
  const setSegment = (el: HTMLElement | undefined, label: string, pct: number) => {
    if (!el) return
    el.style.width = `${pct.toFixed(1)}%`
    el.setAttribute('data-pct', pct.toFixed(1))
    el.textContent = `${label} ${Math.round(pct)}%`
  }
  setSegment(perfSegGuestEl, 'Guest', breakdown.guestPct)
  setSegment(perfSegPaintEl, 'Paint', breakdown.paintPct)
  setSegment(perfSegIdleEl, 'Idle', breakdown.idlePct)
  if (perfJankSplitEl) {
    perfJankSplitEl.textContent = `>${JANK_16_7_MS}ms ${stats.jank16Frames} · >${JANK_33_3_MS}ms ${stats.jank33Frames}`
    perfJankSplitEl.setAttribute('data-jank16', String(stats.jank16Frames))
    perfJankSplitEl.setAttribute('data-jank33', String(stats.jank33Frames))
  }
  if (perfMemoryValEl) {
    if (stats.guestBytes !== undefined && stats.jsHeapBytes !== undefined) {
      perfMemoryValEl.textContent = `${formatBytes(stats.guestBytes)} · JS ${formatBytes(stats.jsHeapBytes)}`
    } else if (stats.guestBytes !== undefined) {
      perfMemoryValEl.textContent = `${formatBytes(stats.guestBytes)} (${stats.runtime || activeRuntime})`
    } else if (stats.jsHeapBytes !== undefined) {
      perfMemoryValEl.textContent = formatBytes(stats.jsHeapBytes)
    } else {
      perfMemoryValEl.textContent = '—'
    }
  }
  if (perfSummaryEl) {
    perfSummaryEl.textContent = `${stats.totalFrames} frames · p50 ${stats.p50FrameMs.toFixed(1)}ms · ${stats.longFrames} >33ms · ${stats.droppedFrames} dropped · >16.7ms ${stats.jank16Frames} · >33.3ms ${stats.jank33Frames}`
  }
  renderPerformanceSparkline(stats.history)
}
function syncPerfTimer() {
  const needsPoll = inspectorOpen && inspectorTab === 'performance'
  if (needsPoll && !perfPollTimer && typeof window.setInterval === 'function') {
    perfPollTimer = window.setInterval(() => renderPerformanceTab(), 250)
  } else if (!needsPoll && perfPollTimer) {
    clearInterval(perfPollTimer)
    perfPollTimer = 0
  }
}
function syncLayoutTimer() {
  const needsPoll = showLayoutBounds || layoutPickerActive || (inspectorOpen && inspectorTab === 'layout')
  if (needsPoll && !layoutPollTimer && typeof window.setInterval === 'function') {
    layoutPollTimer = window.setInterval(() => refreshLayoutInspector?.(), 350)
  } else if (!needsPoll && layoutPollTimer) {
    clearInterval(layoutPollTimer)
    layoutPollTimer = 0
  }
}
function setLayoutBounds(on: boolean) {
  showLayoutBounds = !!on
  if (boundsToggleInput) boundsToggleInput.checked = showLayoutBounds
  if (boundsChipBtn) {
    boundsChipBtn.setAttribute('aria-pressed', String(showLayoutBounds))
    boundsChipBtn.classList.toggle('on', showLayoutBounds)
  }
  if (!showLayoutBounds && hoveredControlIndex < 0) renderLayoutOverlay?.()
  else refreshLayoutInspector?.()
  syncLayoutTimer()
}
function setSafeAreaOverlay(on: boolean, persist = true) {
  showSafeAreaOverlay = !!on
  if (safeAreaToggleInput) safeAreaToggleInput.checked = showSafeAreaOverlay
  renderSafeAreaGuides?.()
  if (persist) persistWorkspacePreferences({ safeAreaOverlay: showSafeAreaOverlay })
}
function setInspectorTab(tab: InspectorTab, persist = true) {
  inspectorTab = tab
  for (const name of ['console', 'network', 'layout', 'performance'] as const) {
    const tabBtn = $('dev-tab-' + name)
    const panelEl = $('dev-panel-' + name)
    if (tabBtn) tabBtn.setAttribute('aria-selected', String(name === tab))
    if (panelEl) panelEl.hidden = name !== tab
  }
  if (tab !== 'layout' && hoveredControlIndex >= 0) {
    hoveredControlIndex = -1
    renderLayoutOverlay?.()
  }
  if (tab === 'console') renderConsoleTab()
  else if (tab === 'network') renderNetworkTab()
  else if (tab === 'performance') renderPerformanceTab()
  else refreshLayoutInspector?.()
  if (persist) persistWorkspacePreferences({ inspectorTab: tab })
  syncLayoutTimer()
  syncPerfTimer()
}
function setInspectorOpen(open: boolean, persist = true) {
  inspectorOpen = !!open
  if (inspectorEl) inspectorEl.hidden = !inspectorOpen
  if (inspectorToggleBtn) {
    inspectorToggleBtn.setAttribute('aria-pressed', String(inspectorOpen))
    inspectorToggleBtn.classList.toggle('on', inspectorOpen)
  }
  if (!inspectorOpen && hoveredControlIndex >= 0) {
    hoveredControlIndex = -1
    renderLayoutOverlay?.()
  }
  if (inspectorOpen) {
    renderPerformanceTab()
    setInspectorTab(inspectorTab)
  }
  if (persist) persistWorkspacePreferences({ inspectorOpen: inspectorOpen })
  syncLayoutTimer()
  syncPerfTimer()
  requestAnimationFrame(() => { if (s.app) sizeDevice() })
}
if (inspectorToggleBtn) inspectorToggleBtn.onclick = () => setInspectorOpen(!inspectorOpen)
if (inspectorCloseBtn) inspectorCloseBtn.onclick = () => setInspectorOpen(false)
if (boundsChipBtn) boundsChipBtn.onclick = () => setLayoutBounds(!showLayoutBounds)
if (boundsToggleInput) boundsToggleInput.onchange = () => setLayoutBounds(boundsToggleInput.checked)
if (safeAreaToggleInput) safeAreaToggleInput.onchange = () => setSafeAreaOverlay(safeAreaToggleInput.checked)
for (const tab of ['console', 'network', 'layout', 'performance'] as const) {
  const btn = $('dev-tab-' + tab)
  if (btn) btn.onclick = () => setInspectorTab(tab)
}
if (hadWorkspacePrefs) {
  setInspectorTab(initialWorkspacePrefs.inspectorTab, false)
  if (safeAreaToggleInput) safeAreaToggleInput.checked = initialWorkspacePrefs.safeAreaOverlay
  setSafeAreaOverlay(initialWorkspacePrefs.safeAreaOverlay, false)
  if (initialWorkspacePrefs.inspectorOpen) setInspectorOpen(true, false)
}
if (perfCopyBtn) {
  perfCopyBtn.onclick = () => {
    const payload = JSON.stringify(buildPerformanceReport(), null, 2)
    void navigator?.clipboard?.writeText?.(payload)
    notice('Copied performance report JSON')
  }
}
if (perfResetBtn) {
  perfResetBtn.onclick = () => {
    s.meter.reset()
    renderPerformanceTab()
    notice('Performance metrics reset')
  }
}
if (consoleFilterInput) consoleFilterInput.oninput = () => renderConsoleTab()
if (consoleCategorySelect) consoleCategorySelect.onchange = () => renderConsoleTab()
const consoleCopyBtn = $('dev-console-copy')
if (consoleCopyBtn) {
  consoleCopyBtn.onclick = () => {
    const payload = JSON.stringify(filteredConsoleEvents(), null, 2)
    void navigator?.clipboard?.writeText?.(payload)
    notice('Copied events JSON')
  }
}
const consoleClearBtn = $('dev-console-clear')
if (consoleClearBtn) {
  consoleClearBtn.onclick = () => {
    s.phone.services.clearEvents()
    renderConsoleTab()
  }
}
if (networkFilterInput) networkFilterInput.oninput = () => renderNetworkTab()
const networkClearBtn = $('dev-network-clear')
if (networkClearBtn) {
  networkClearBtn.onclick = () => {
    transportClearLog?.()
    s.phone.services.clearNetworkLogs()
    if (networkFilterInput) networkFilterInput.value = ''
    if (networkMethodSelect) networkMethodSelect.value = 'ALL'
    if (networkStatusSelect) networkStatusSelect.value = 'ALL'
    selectedNetworkId = null
    selectedNetworkEntry = null
    if (networkDetailEl) {
      networkDetailEl.hidden = true
      networkDetailEl.setAttribute('aria-hidden', 'true')
    }
    renderNetworkTab()
  }
}
const layoutRefreshBtn = $('dev-layout-refresh')
if (layoutRefreshBtn) layoutRefreshBtn.onclick = () => refreshLayoutInspector?.()
screen?.addEventListener?.('pointermove', e => {
  if (layoutPickerActive) updateLayoutPickerFromPointer(e as PointerEvent, false)
})
screen?.addEventListener?.('pointerdown', e => {
  if (!layoutPickerActive) return
  preventLayoutPickerEvent(e as Event)
  updateLayoutPickerFromPointer(e as PointerEvent, true)
})
screen?.addEventListener?.('click', e => {
  if (!layoutPickerActive) return
  preventLayoutPickerEvent(e as Event)
  updateLayoutPickerFromPointer(e as PointerEvent, true)
})
screen?.addEventListener?.('pointerleave', () => {
  if (!layoutPickerActive) return
  hoveredControlIndex = -1
  renderLayoutOverlay?.()
})
function preventLayoutPickerEvent(event: Event | null | undefined) {
  event?.preventDefault?.()
  event?.stopPropagation?.()
}
viewport?.addEventListener?.('scroll', () => { renderLayoutOverlay?.(); renderSafeAreaGuides?.() }, { passive: true })
s.phone.services.on('event', ev => {
  renderConsoleTab()
  if (ev && (ev.type === 'haptic' || ev.type === 'android.haptic' || ev.type === 'audio.haptics.play' || ev.type === 'device.haptic')) {
    animateHapticPulse(ev.detail, ev)
  }
})
s.phone.services.on('network', () => renderNetworkTab())
syncHostUX()

document.onfullscreenchange = windowView.fullscreen
const keyboard = (e: KeyboardEvent) => {
  if (e.type === 'keydown' && !e.isComposing && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (e.key === 'Escape') {
      if (layoutPickerActive) {
        e.preventDefault()
        setLayoutPickerActive(false)
        return
      }
      if (shotMenu && !shotMenu.hidden) {
        e.preventDefault()
        setShotMenuOpen(false)
        return
      }
      if (dynamicIsland?.expanded) {
        e.preventDefault()
        dynamicIsland.collapse()
        return
      }
      const helpDialog = $<HTMLDialogElement>('help')
      if (helpDialog?.open) {
        e.preventDefault()
        helpDialog.close?.()
        return
      }
    }
    if (e.key === '?') {
      const target = e.target as HTMLElement | null
      const tag = target?.tagName?.toUpperCase?.()
      const isEditing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!target?.isContentEditable
      if (!isEditing) {
        const helpDialog = $<HTMLDialogElement>('help')
        const otherDialogOpen = !!document.querySelector?.('dialog[open]:not(#help)')
        if (!otherDialogOpen) {
          e.preventDefault()
          toggleShortcutsModal()
          return
        }
        if (helpDialog?.open) {
          e.preventDefault()
          helpDialog.close?.()
          return
        }
      }
    }
  }
  if (e.type === 'keydown' && !e.isComposing && !e.altKey && (e.ctrlKey || e.metaKey)) {
    const code = e.code
    const key = e.key.toLowerCase()
    if (e.shiftKey && (code === 'KeyI' || key === 'i')) {
      e.preventDefault()
      setInspectorOpen(!inspectorOpen)
      return
    }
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
      void captureScreenshot(false)
      return
    }
  }
  run('shell_keyboard', e)
}
window.addEventListener('keydown', keyboard)
window.addEventListener('keyup', keyboard)
window.addEventListener('pagehide', () => {
  if (layoutPollTimer) { clearInterval(layoutPollTimer); layoutPollTimer = 0 }
  if (perfPollTimer) { clearInterval(perfPollTimer); perfPollTimer = 0 }
  if (islandRecordTimer) { clearInterval(islandRecordTimer); islandRecordTimer = 0 }
  unsubscribeNetworkLog?.()
  s.phone.services.dispose()
  dynamicIsland?.dispose()
  stopRecording(); softKeyboard.dispose(); fpsHud.dispose(); s.tasks.shutdown()
})
new ResizeObserver(() => { if (s.app) sizeDevice() }).observe(viewport)

async function boot() {
  // Sampling schedules its own frames. Paint and load the catalog immediately.
  const stopMeasuring = measurePanel()
  window.addEventListener('pagehide', stopMeasuring, { once: true })
  const [info, local] = await Promise.all([fetch('/api/builds' + (oil.reference() ? '?reference=1' : ''), { cache: 'no-store' }).then(r => r.json()), packages()])
  const initial = appCatalog.open(sessionStorage, params, info, local, s.device)
  Object.assign(s, { available: initial.available, apps: initial.apps, installed: initial.installed, app: initial.app, device: initial.device })
  if (hadWorkspacePrefs) setAppearanceMode(initialWorkspacePrefs.appearance)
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
        app: showing() && s.app ? s.app.id : 'home', device: s.device, display: s.display, state,
        runtime: showing() && s.app ? runtime() : 'system', angle: oil.angle(), session: current(), meter: s.meter,
        screen: s.phone.view, error: state === 'error' ? $('load-message').textContent || 'Unknown error' : undefined,
      }
    },
    select: next => { select(next); syncHostUX() },
    fold: foldTo, restart, key: keyEvent,
    shake: source => triggerShake(source),
    biometrics({ enrolled, match, fail, cancel }) {
      if (typeof enrolled === 'boolean') s.phone.services.setBiometricsEnrolled(enrolled, s.phone.biometricKind())
      if (cancel === true) return s.phone.cancelBiometrics()
      if (fail === true) return s.phone.triggerBiometrics(false)
      if (typeof match === 'boolean') return s.phone.triggerBiometrics(match)
      syncHostUX()
      return { ok: true, biometrics: s.phone.services.biometrics }
    },
    openURL: openDeepLink,
    clipboard: handleClipboard,
    clearData: clearAppData,
    motion(patch: Partial<MotionState>) {
      const hasUpdate = Object.keys(patch).length > 0
      const next = hasUpdate
        ? s.phone.services.setMotion(patch, showing() && s.app ? s.app.id : 'system')
        : s.phone.services.motion
      return { ok: true, motion: next }
    },
    logs({ kind, limit, after }) {
      const data = s.phone.services.getLogs(kind ?? 'all', limit ?? 50, after ?? 0)
      return { ok: true, ...data }
    },
    record(action) {
      if (action === 'status') return { ok: true, ...getRecordingStatus() }
      if (action === 'start') {
        const res = startRecording(() => current()?.capture(), name(), { autoDownload: false })
        syncRecordingIsland()
        if (s.phone.page === 'quick') s.phone.draw()
        return res
      }
      return stopRecordingAsync().finally(() => {
        syncRecordingIsland()
        if (s.phone.page === 'quick') s.phone.draw()
      })
    },
    connected(id) { s.sessionId = id; document.documentElement.dataset.session = id; run('shell_show_details', false) },
  })
}
boot().catch(error => windowView.bootError(String(error)))
