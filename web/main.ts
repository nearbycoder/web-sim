import './style.css'
import './panels.css'
import { metrics, profileIndex, deviceRules as oil } from '../runtime/devices.mjs'
import { appCatalog, attachCompanion } from '../runtime/library.mjs'
import { supportsPlatform } from '../runtime/platforms.mjs'
import { $, help, notice, setup } from './dom'
import { installFile, packages } from './packages'
import { shellView, windowView } from './presentation'
import { catalog } from './catalog'
import { screenshot, stopRecording, toggleRecord } from './capture'
import { Phone } from './system'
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
const select = (next: Selection) => run('shell_select', next)
const choose = (d: Device) => run('shell_choose', d)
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
s.phone = new Phone({
  get: () => phoneState,
  screen: page => run('shell_screen', page),
  launch(item, message) { select({ app: item.id }); if (message) s.tasks.event(item.id, 'notification', JSON.stringify(message)) },
  install: item => run('shell_install', item),
  close(item) { s.tasks.close(item); sync() },
  preview: id => s.tasks.get(id)?.session?.capture() || null,
  receive: item => s.tasks.event(item.app, 'push', JSON.stringify(item)),
  update() { syncAppearance(); s.tasks.broadcast(); s.tasks.statusBar(s.display, showing()); s.announce?.() },
  importBuild: () => $('import').click(),
}, screen)
s.tasks = new TaskList($('surface'), s.phone.services, sync, () => s.phone.go('home'), $('status'))
const syncAppearance = () => windowView.appearance(s.phone.services)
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
$('restart').onclick = restart
$('rotate').onclick = () => run('shell_rotate')
$('fold').onclick = () => run('shell_flip')
$('sound').onclick = () => run('shell_mute')
windowView.controls(key => { keyEvent(key); keyEvent(key, true) }, delta => run('shell_zoom', delta), picker, help)
const name = () => shellView.read('shell_capture_name', s, Date.now()) as string
$('shot').onclick = async () => {
  try { const player = current(); screenshot(await player?.snapshot?.() ?? player?.capture(), name()) }
  catch (error) { notice(String(error)) }
}
$('record').onclick = () => toggleRecord(() => current()?.capture(), name())
$('expand').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await document.documentElement.requestFullscreen()
  } catch { notice('Full screen is unavailable in this window.') }
}
document.onfullscreenchange = windowView.fullscreen
const keyboard = (e: KeyboardEvent) => run('shell_keyboard', e)
window.addEventListener('keydown', keyboard)
window.addEventListener('keyup', keyboard)
window.addEventListener('pagehide', () => { stopRecording(); s.tasks.shutdown() })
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
    select, fold: foldTo, restart, key: keyEvent,
    connected(id) { s.sessionId = id; document.documentElement.dataset.session = id; run('shell_show_details', false) },
  })
}
boot().catch(error => windowView.bootError(String(error)))
