import './style.css'
import './panels.css'
import { byId, metrics } from '../runtime/devices.mjs'
import { assertCompatible, defaultDeviceId, supportedPlatforms, supportsPlatform } from '../runtime/platforms.mjs'
import { $, button, describe, el, help, icon, notice, press, setup, symbol } from './dom'
import { contentSize, fit, innerPanel, loadDisplay } from './display'
import { installFile, packages } from './packages'
import { catalog } from './catalog'
import { screenshot, stopRecording, toggleRecord } from './capture'
import { Phone } from './system'
import { pageNames } from './launcher'
import { TaskList } from './tasks'
import { Gestures } from './gestures'
import { control, type Selection } from './control'
import { FrameMeter } from './performance'
import type { App, Device, Session } from './types'

setup()
const compact = matchMedia('(max-width:780px)')
const collapse = (hide: boolean) => { document.body.classList.toggle('collapsed', hide) }
collapse(compact.matches)
compact.onchange = () => collapse(compact.matches)
$('show-nav').onclick = () => collapse(false)
$('hide-nav').onclick = $('veil').onclick = () => collapse(true)

const params = new URLSearchParams(location.search)
let device: Device = byId.get(params.get('device')) || byId.get('pixel-7')
let angle = params.get('fold') === 'open' ? 180 : 0
let open = angle === 180, rotated = params.get('rotate') === '1'
let display = metrics(device, open, rotated)
let muted = true, guides = false, bezel = true, zoom = 0, fitted = 1
let available: App[] = [], apps: App[] = [], installed: string[] = []
let app: App, session: Session | undefined
let state = 'loading', meter = new FrameMeter()
let reference = params.get('runtime') === 'reference'
let announce: (()=>void) | undefined, sessionId = ''
const viewport = $('viewport')
const screen = $('screen')
const frame = $('device')
const panel = $('details')
const runtime = () => app.engine === 'IPA' ? 'ios' : app.engine === 'Swift' ? 'swift' : app.engine === 'Compose' ? 'compose' :
  reference && device.os === 'android' && installed.includes(app.id) ? 'android' : 'unity'
const runtimeLabel = () => ({ios:'ARM64 · Wasm',android:'Android 15 · Reference APK', compose:'Kotlin · Wasm', swift:'Swift · Wasm', unity:'Unity · Web'}[runtime()])
const appIcon = (item: App) => item.icon || '/builds/' + item.id + '/icon.png'
const compatible = (item:App) => supportsPlatform(item,device.os)
const currentApps = () => apps.filter(compatible)
function preferredDevice(item:App) {
  if (compatible(item)) return device
  const os = supportedPlatforms(item)[0]
  const saved = byId.get(sessionStorage.getItem('web-sim.last.'+os))
  return saved && supportsPlatform(item,saved.os) ? saved : byId.get(defaultDeviceId(item))
}
const phone:Phone = new Phone({
  get:()=>({device,display,apps:currentApps(),available:available.filter(compatible),app,
    session:compatible(app) ? session : undefined,tasks:tasks.recent.filter(compatible)}),
  screen(page) {
    if (page !== 'app') {
      tasks.focus(false,muted)
      rotated = display.rotated && !app.landscapeOnly
    } else {
      if (app.landscapeOnly) rotated=!metrics(device,open,false).landscape
      tasks.focus(true,muted)
    }
    updateDevice()
    if (page==='app') session?.resize(device,display)
    sync()
  },
  launch(item,message) {
    select({app:item.id})
    if (message) tasks.event(item.id,'notification',JSON.stringify(message))
  },
  install:installApp,
  close(item) { tasks.close(item); sync() },
  preview:id=>tasks.get(id)?.session?.capture() || null,
  receive:item=>tasks.event(item.app,'push',JSON.stringify(item)),
  update() { tasks.broadcast();announce?.() },
  importBuild:()=>$('import').click(),
},screen)
const tasks:TaskList=new TaskList($('surface'),phone.services,sync,()=>phone.go('home'))
const current = () => phone.active ? phone.session : session
const showing = () => phone.page==='app'
const gestures=new Gestures({
  get:()=>({device,display,session:current(),app:showing(),active:phone.active,reduce:phone.services.state.hardware.reduceMotion}),
  go:phone.go,
  cycle(back) {
    const recent=tasks.recent.filter(compatible)
    if (recent.length>1) select({app:recent[back ? 1:recent.length-1].id})
  },
  back:()=>{keyEvent('Back');keyEvent('Back',true)},
  log:(name,data)=>phone.services.log(showing()?app.id:'system',name,data),
},screen)
const visibleState=()=>showing()?state:'live'
const title=()=>showing()?app.title:pageNames[phone.page]
function installApp(item:App) {
  if (!apps.some(a=>a.id===item.id)) apps.push(item)
  sessionStorage.setItem('web-sim.installed',JSON.stringify(apps.map(a=>a.id)))
  phone.services.log(item.id,'install',{version:item.version})
  fillLibrary()
  phone.draw()
  notice(item.title+' installed'+(compatible(item)?'':' in the iOS library'))
}

async function installFromLibrary(id:string) {
  const response=await fetch('/api/builds',{cache:'no-store'})
  if(!response.ok)throw new Error('Cannot refresh the local app library.')
  const builds:App[]=(await response.json()).builds
  const item=builds.find(a=>a.id===id && a.engine==='IPA')
  if(!item)throw new Error('The installed IPA is missing from the local app library.')
  const previous=available.find(a=>a.id===id)
  if(!previous)available.push(item)
  else if(previous.revision!==item.revision) {
    // A running task owns the previous executable. Retire just that task
    // before selecting an updated build so a launch cannot resume stale code.
    if(showing() && app===previous)phone.go('home')
    tasks.close(previous)
    Object.assign(previous,item)
    sync()
  }
  installApp(previous||item)
}

const filePicker=el('input')
filePicker.type='file'
filePicker.accept='.ipa'
const importButton=$<HTMLButtonElement>('import')
importButton.title='Install a development IPA'
importButton.onclick=()=>filePicker.click()
filePicker.onchange=()=>{
  const file=filePicker.files?.[0]
  if(file)void importApp(file)
  filePicker.value=''
}
async function importApp(file:File) {
  if(importButton.disabled)return
  importButton.disabled=true
  notice('Reading '+file.name+'…')
  try {
    const item=await installFile(file,available)
    if(!available.some(a=>a.id===item.id))available.push(item)
    installApp(item)
    if(compact.matches)collapse(true)
    select({app:item.id})
  } catch(e) {
    const dialog=$<HTMLDialogElement>('help')
    dialog.querySelector('h1')!.textContent='Couldn’t install this app'
    $('help-copy').replaceChildren(el('p',e instanceof Error?e.message:String(e)))
    if(!dialog.open)dialog.showModal()
  } finally {importButton.disabled=false}
}
window.addEventListener('dragover',e=>{
  if(!e.dataTransfer?.types.includes('Files'))return
  e.preventDefault()
  e.dataTransfer.dropEffect='copy'
  document.body.classList.add('dropping')
})
window.addEventListener('dragleave',e=>{if(!e.relatedTarget)document.body.classList.remove('dropping')})
window.addEventListener('drop',e=>{
  e.preventDefault()
  document.body.classList.remove('dropping')
  const file=e.dataTransfer?.files[0]
  if(file)void importApp(file)
})
function fillLibrary() {
  $('app-count').textContent = String(apps.length)
  const library=$('apps')
  library.replaceChildren()
  const groups = new Map<string,HTMLElement>()
  for (const item of apps) {
    const platforms = supportedPlatforms(item)
    if (!platforms.length) continue
    const name = platforms.length > 1 ? 'iOS & Android' : platforms[0] === 'ios' ? 'iOS' : 'Android'
    if (!groups.has(name)) {
      const group=el('div',undefined,'platform-group')
      group.setAttribute('role','group')
      group.setAttribute('aria-label',name)
      group.append(el('h3',name))
      groups.set(name,group)
    }
    const row = button('',() => {
      if (compact.matches) collapse(true)
      select({app:item.id})
    },'app')
    press(row,showing() && item.id === app.id)
    const image = el('img')
    image.src = appIcon(item)
    image.alt = ''
    const label = el('span')
    const engine=item.engine==='Swift'?'SwiftUI · Wasm':item.engine==='Compose'?'Compose · Wasm':
      item.engine==='Unity'?'Unity · Web':item.engine==='IPA'?'IPA · Wasm':item.engine
    label.append(el('b',item.title),el('small',engine+' · '+item.version))
    row.title=item.title+' · '+name+' · '+engine
    row.append(image, label)
    groups.get(name)!.append(row)
  }
  for (const name of ['iOS','Android','iOS & Android']) {
    const group=groups.get(name)
    if (group) library.append(group)
  }
  const limited=showing() && supportedPlatforms(app).length===1
  const platform=device.os==='ios'?'iOS':'Android'
  $('device-group').textContent=limited?platform+' devices':'Quick devices'
  $('device-options').textContent=limited?'All '+platform+' devices':'All devices'
  const pins = ['iphone-18-pro','iphone-duo','ipad-pro-13-m5','pixel-7','pixel-10-pro-fold','pixel-tablet']
  if (!pins.includes(device.id)) pins.unshift(device.id)
  $('pins').replaceChildren(...pins.filter(id=>!limited||supportsPlatform(app,byId.get(id)?.os)).map(id => {
    const d = byId.get(id)
    const row = button(d.name, () => choose(d), 'nav-row')
    row.prepend(symbol(d))
    press(row,device.id === d.id)
    if (d.id === device.id) row.append(icon('Check',15))
    return row
  }))
}
function runtimeText() {
  announce?.()
  gestures.enable(visibleState()==='live')
  $('runtime').textContent = showing() ? runtimeLabel() : (device.os === 'ios' ? 'iOS' : 'Android')+' · '+title()
  const state=visibleState()
  $('stage').classList.toggle('native',runtime() === 'android')
  const meta = $('meta')
  meta.dataset.state = state
  meta.replaceChildren(el('span', state === 'live' ? 'Running' : state === 'loading' ? 'Starting' : 'Disconnected'),
    display.px+' × '+display.py+' px')
}
function statusBar() {
  // Native iOS now paints live indicators into the captured guest canvas.
  if (runtime() === 'ios') { $('status').replaceChildren();return }
  const icons = el('span',undefined,'status-icons')
  icons.append(icon('Signal'),icon('Wifi'),el('i',undefined,'battery'))
  $('status').replaceChildren(el('span',display.pad ? '9:41 AM     ' + app.title : '9:41'), icons)
}
function sizeDevice() {
  const m = display
  const border = bezel ? (m.pad ? 25 : device.os === 'android' ? 12 : 13) : 0
  const chin = device.shell === 'home' && bezel ? (m.pad ? 86 : 73) : border
  const x = m.landscape ? chin : border, y = m.landscape ? border : chin
  const w = m.width + 2*x, h = m.height + 2*y
  const vw = viewport.clientWidth, vh = viewport.clientHeight
  const gap = compact.matches ? 12 : 24
  fitted = Math.min(1.8,Math.max(.1,fit(vw-2*gap,vh-2*gap,w,h)))
  const scale = zoom || fitted
  viewport.classList.toggle("fitting",!zoom)
  frame.className = [device.shell, m.landscape ? 'landscape' : '', m.pad ? 'pad':'',
    m.rotated ? 'rotated':'',m.open ? 'unfolded':'',runtime() === 'ios' ? 'swift-ui native-ios':runtime() === 'swift' ? 'swift-ui':runtime()==='compose'?'swift-ui compose-ui':'',
    !showing() ? 'system-active' : '', guides ? 'guides' : '',bezel ? '' : 'frameless'].join(' ')
  $('stage').classList.toggle('android', device.os==='android')
  frame.dataset.os = device.os
  frame.dataset.pixelWidth = String(m.px)
  frame.dataset.pixelHeight = String(m.py)
  frame.style.setProperty('--radius', (bezel ? m.radius : 0)+'px')
  frame.style.setProperty('--border',border+'px')
  frame.style.setProperty('--inset-top',m.top+'px')
  if (device.shell === 'home') frame.style.setProperty('--case-radius','36px')
  else frame.style.removeProperty('--case-radius')
  Object.assign(frame.style, {
    width:w+'px',height:h+'px',left:Math.max(gap,(vw-w*scale)/2)+'px',top:Math.max(gap,(vh-h*scale)/2)+'px',
    transform:'scale('+scale+')'
  })
  Object.assign(screen.style,{left:x+'px',top:y+'px',width:m.width+'px',height:m.height+'px'})
  $('safe').style.inset = [m.top,m.right,m.bottom,m.left].map(n=>n+'px').join(' ')
  $('zoom').textContent = zoom ? Math.round(zoom*100)+'%' : 'Fit'
  $('zoom').title = 'Fit to window · ' + Math.round(fitted*100) + '% (0)'
  $<HTMLButtonElement>('minus').disabled = scale <= .15
  $<HTMLButtonElement>('plus').disabled = scale >= 3
}
function updateDevice() {
  sessionStorage.setItem('web-sim.last.'+device.os,device.id)
  if (device.inner) sessionStorage.setItem('web-sim.fold.'+device.id,open?'open':'closed')
  display = metrics(device, open, rotated)
  document.title = title() + ' · ' + device.name + ' — Web Sim'
  const url = new URL(location.href)
  url.searchParams.set('device',device.id)
  url.searchParams.set('app',showing()?app.id:'home')
  if (reference) url.searchParams.set('runtime','reference')
  else url.searchParams.delete('runtime')
  if (open && device.inner) url.searchParams.set('fold','open')
  else url.searchParams.delete('fold')
  if (rotated) url.searchParams.set('rotate','1')
  else url.searchParams.delete('rotate')
  history.replaceState(null,'',url)
  $('dev-icon').replaceChildren(symbol(device))
  $('model').textContent = device.name + (device.inner ? open ? ' · Inner' : ' · Outer' : '')
  const fold = $('fold')
  fold.hidden = !device.inner
  fold.replaceChildren(icon(open ? 'FoldHorizontal':'UnfoldHorizontal'),open ? 'Fold' : 'Unfold')
  fold.title = open ? 'Fold device (U)' : 'Unfold device (U)'
  fold.setAttribute('aria-label',fold.title.slice(0,-4))
  $<HTMLButtonElement>('rotate').disabled = showing() && !!app.landscapeOnly
  viewport.scrollTo(0,0)
  statusBar()
  sizeDevice()
  fillLibrary()
  runtimeText()
  phone.draw()
  showDetails()
}
function choose(d: Device) {
  if (compact.matches) collapse(true)
  select({device:d.id,fold:d.inner ? 'open' : undefined})
}
function select(next: Selection) {
  if (next.app==='home') {phone.go('home'); return select({...next,app:undefined})}
  const target = next.app ? apps.find(a=>a.id === next.app) : app
  if (!target) throw new Error('Unknown app.')
  const running=!!next.app || showing()
  const model: Device = next.device ? byId.get(next.device) : next.app ? preferredDevice(target) : device
  if (!model) throw new Error('Unknown device.')
  if (running) assertCompatible(target,model)
  if (next.fold && !model.inner) throw new Error('Choose a foldable device.')
  if (running && target.landscapeOnly && next.orientation === 'portrait') throw new Error('This app requires landscape.')
  const changed = app !== target, same = device.id === model.id
  const prev = runtime()
  device = model
  app = target
  if (!same) phone.deviceChanged()
  open = !!model.inner && (next.fold ? next.fold === 'open' :
    same ? open : !next.device && sessionStorage.getItem('web-sim.fold.'+model.id)==='open')
  if (next.fold || !same) angle = open ? 180 : 0
  const landscape = metrics(device,open,false).landscape
  rotated = running && app.landscapeOnly ? !landscape : next.orientation ? (next.orientation === 'landscape') !== landscape : same && !changed && rotated
  zoom = 0
  if (next.app || (running && (changed || prev !== runtime() || state === 'error'))) start()
  else resize()
}
function resize() {
  updateDevice()
  if (showing()) session?.resize(device,display)
}
function foldTo(degrees: number) {
  angle = degrees
  const next = innerPanel(angle, open)
  if (!device.inner || next === open) return
  open = next
  if (showing() && app.landscapeOnly) rotated = !metrics(device,open,false).landscape
  zoom = 0
  resize()
}
function sync() {
  const task=tasks.current
  state=task?.state || 'live'
  session=task?.session
  if (task) meter=task.meter
  $('loading').hidden = !showing() || state==='live'
  $('loading').querySelector<HTMLElement>('.loader')!.hidden = state==='error'
  $('retry').hidden = state!=='error'
  $('load-message').textContent = task?.message || ''
  $('launch-title').textContent = app.title
  if (app.id) $<HTMLImageElement>('launch-icon').src=appIcon(app)
  runtimeText()
  showDetails()
}
function start() {
  stopRecording()
  display = metrics(device, open, rotated)
  tasks.open(app,device,display,runtime(),muted)
  if (!showing() || phone.active) phone.go('app')
  else updateDevice()
}
function showDetails() {
  if (panel.hidden) return
  const body = $('detail-body'), d = display
  const content = contentSize(d)
  const info = el('section')
  const rows = [
    ['Resolution', d.px+' × '+d.py+' px'],
    ['Layout', d.width+' × '+d.height+(device.os === 'ios' ? ' pt':' dp')],
    ['Scale', d.scale+'×' + (d.dpi ? ' · '+d.dpi+' dpi':'')],
    ['Orientation', d.landscape ? 'Landscape':'Portrait'],
  ]
  if (d.px !== d.panelWidth || d.py !== d.panelHeight) rows.splice(1,0,['Panel', d.panelWidth+' × '+d.panelHeight+' px'])
  if (runtime() !== 'android') rows.push(['Safe area',content.width+' × '+content.height])
  info.append(el('h2','Display'),el('h3',device.name),describe(rows))
  function toggle(title: string, checked: boolean, change: (v:boolean) => void) {
    const label = el('label',title)
    const input = el('input')
    input.type = 'checkbox'
    input.checked = checked
    input.onchange = () => { change(input.checked); sizeDevice() }
    label.append(input)
    info.append(label)
  }
  toggle('Show frame',bezel, v => bezel = v)
  toggle('Safe area guides',guides,v => guides = v)
  if (device.inner) {
    const range = el('input')
    range.type = 'range'
    range.min = '0'; range.max = '180'; range.value = String(angle)
    const label = el('label','Hinge · '+angle+'°')
    range.setAttribute('aria-label','Hinge angle')
    range.oninput = () => {
      label.firstChild!.textContent = 'Hinge · '+range.value+'°'
      foldTo(Number(range.value))
    }
    label.append(range)
    info.append(label)
  }
  if (!showing()) {
    info.append(describe([['Agent session',sessionId || 'Connecting…']]))
    body.replaceChildren(info)
    return
  }
  const build = el('section')
  build.append(el('h2','Build'),el('h3',app.title))
  const detail = describe([['Version',app.version],['Runtime',runtimeLabel()],['Bundle',app.bundle]])
  if (runtime() === 'unity' || runtime() === 'android') {
    const rate = el('div'), dd = el('dd',meter.fps ? meter.fps+' fps':'Measuring…')
    dd.id = 'fps'
    rate.append(el('dt',runtime() === 'android' ? 'Video stream':'Game loop'),dd)
    detail.append(rate)
  }
  build.append(detail)
  if (session?.quality) {
    const mode=el('select')
    for (const [value,text] of [['auto','Adaptive'],['native','Native pixels'],['fast','Performance']]) {
      const item=el('option',text)
      item.value=value
      mode.append(item)
    }
    mode.value=session.quality().mode
    mode.onchange=()=>session?.quality?.(mode.value as 'auto'|'native'|'fast')
    const label=el('label','Rendering')
    label.append(mode)
    const buffer=session.capture()
    const size=describe([['Render buffer',buffer ? buffer.width+' × '+buffer.height:'Starting']])
    size.querySelector('dd')!.id='buffer-size'
    build.append(label,size,el('p','Adaptive adjusts the live render resolution. Screenshots request a fresh frame at full device resolution.'))
  }
  if (device.os === 'android' && installed.includes(app.id)) {
    toggle('Use reference APK',reference, v => { reference = v; start() })
  }
  if (sessionId) build.append(describe([['Agent session',sessionId]]))
  build.append(el('p',runtime() === 'android' ?
    'A local Android 15 emulator runs the installed APK at the selected display size and density.' :
    runtime() === 'ios' ? 'This tab runs the IPA’s ARM64 code through WebAssembly. The SwiftUI renderer and platform services are experimental. App requests use the simulator’s network settings.' :
    runtime() === 'compose' ? 'Kotlin and Compose Multiplatform run in this tab. This build uses local preferences and an offline catalog.' :
    runtime() === 'unity' ? 'The matching Unity web build runs in this viewport with simulated screen insets.' :
    'Compiled Swift source runs in this tab with a subset of SwiftUI.'))
  const link = el('a','View source')
  link.href = app.source
  link.target = '_blank'; link.rel = 'noreferrer'
  link.append(icon('ExternalLink',13))
  if(app.source)build.append(link)
  body.replaceChildren(info)
  if (session?.options) body.append(session.options())
  body.append(build)
}
function settings(open: boolean) {
  panel.hidden = !open
  $('inspect').classList.toggle('on',open)
  showDetails()
}
const picker = catalog(() => device,choose,()=>showing()?app:undefined)
$('inspect').onclick = () => settings(!!panel.hidden)
$('close-details').onclick = () => settings(false)
$('picker').onclick = $('all-devices').onclick = picker
$('shortcuts').onclick = () => help(true)
$('about').onclick = () => help(false)
$('retry').onclick = start
function restart() {
  if (!showing()) return phone.go('home')
  if (state !== 'live') return start()
  session?.restart()
  notice('Restarting ' + app.title)
}
$('restart').onclick = restart
$('rotate').onclick = () => { rotated = !rotated; zoom = 0; resize() }
$('fold').onclick = () => foldTo(open ? 0 : 180)
function audio() {
  $('sound').replaceChildren(icon(muted ? 'VolumeX':'Volume2'))
  $('sound').title = (muted?'Enable':'Mute')+' audio (M)'
  $('sound').setAttribute('aria-label',muted?'Enable audio':'Mute audio')
  if(showing()) session?.sound(muted)
}
$('sound').onclick = () => { muted = !muted; audio() }
function zoomBy(delta: number) {
  zoom = delta === 0 ? 0 : Math.min(3,Math.max(.15,Math.round(((zoom||fitted)+delta)*10)/10))
  sizeDevice()
  requestAnimationFrame(() => viewport.scrollTo((viewport.scrollWidth-viewport.clientWidth)/2,(viewport.scrollHeight-viewport.clientHeight)/2))
}
$('minus').onclick = () => zoomBy(-.1)
$('plus').onclick = () => zoomBy(.1)
$('zoom').onclick = () => zoomBy(0)
function keyEvent(key:string,up=false) {
  if (phone.active || (['Home','Recents','Notifications','Lock'].includes(key) && runtime()!=='android')) return phone.key(key,up)
  if (key==='Back' && runtime()==='unity') { if (!up) phone.go('home');return }
  session?.key(key,up)
}
for (const [id,key] of [['home','Home'],['back','Back'],['recent','Recents'],['lock','Lock'],['notifications','Notifications']]) {
  $(id).onclick = () => { keyEvent(key);keyEvent(key,true) }
}
const name = () => (showing()?app.id:phone.page)+'-'+device.id+'-'+Date.now()
$('shot').onclick = async () => {
  try {
    const player=current()
    screenshot(await player?.snapshot?.() ?? player?.capture(),name())
  } catch(error) { notice(String(error)) }
}
$('record').onclick = () => toggleRecord(() => current()?.capture(),name())
$('expand').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await document.documentElement.requestFullscreen()
  } catch { notice('Full screen is unavailable in this window.') }
}
document.onfullscreenchange = () => {
  $('expand').replaceChildren(icon(document.fullscreenElement?'Minimize':'Maximize'))
  $('expand').title = document.fullscreenElement ? 'Exit full screen (F)' : 'Full screen (F)'
}
const shortcuts: Record<string,string> = {
  h:'home',l:'lock',n:'notifications',d:'picker', o:'rotate', m:'sound', u:'fold', r:'restart', f:'expand', s:'shot', i:'inspect', '?':'shortcuts',
  '0':'zoom', '=':'plus', '+':'plus', '-':'minus',
}
function keyboard(e: KeyboardEvent) {
  if (document.querySelector('dialog[open]') || e.ctrlKey || e.metaKey || e.altKey || !app ||
      (e.target instanceof HTMLElement && e.target.matches('input,select,textarea,[contenteditable]'))) return
  if (e.key === 'Escape' && !panel.hidden) { settings(false); return }
  if (e.key === 'Escape' && compact.matches && !document.body.classList.contains('collapsed')) return collapse(true)
  const shortcut = shortcuts[e.key.toLowerCase()]
  if (shortcut && !(e.key === '0' && runtime() === 'swift')) {
    if (e.type === 'keydown' && !e.repeat && !$(shortcut).hidden) $(shortcut).click()
    return
  }
  if (e.key === 'Tab' || (['Space','Enter'].includes(e.code) && e.target instanceof HTMLButtonElement)) return
  if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault()
  keyEvent(e.code, e.type === 'keyup')
}
window.addEventListener('keydown',keyboard)
window.addEventListener('keyup',keyboard)
window.addEventListener('pagehide', () => { stopRecording(); tasks.shutdown() })
new ResizeObserver(() => { if (app) sizeDevice() }).observe(viewport)

async function boot() {
  const [info,local] = await Promise.all([fetch('/api/builds'+(reference?'?reference=1':''),{cache:'no-store'}).then(r => r.json()),packages(),loadDisplay()])
  available=[...info.builds,...local.filter(item=>!info.builds.some((a:App)=>a.id===item.id))]
  const saved:string[]|null=JSON.parse(sessionStorage.getItem('web-sim.installed')||'null')
  apps=available.filter(item=>item.engine==='IPA'||!saved || saved.includes(item.id) || item.id===params.get('app'))
  installed = info.device?.games || []
  const initial = apps.find(a=>a.id === params.get('app'))
  app = initial || apps[0] || {id:'',title:'Home',engine:'',source:'',version:'',bundle:'',targets:[]}
  if (initial && !compatible(initial)) {
    device=preferredDevice(initial)
    open=!!device.inner && (params.get('fold')==='open' || (!params.has('fold')&&sessionStorage.getItem('web-sim.fold.'+device.id)==='open'))
    angle=open?180:0
  }
  if (initial?.landscapeOnly) rotated = !metrics(device,open,false).landscape
  audio()
  if (initial) start()
  else phone.go('home')
  announce = control({
    phone,gestures,apps:currentApps,install:installFromLibrary,
    get:()=>({app:showing()?app.id:'home',device,display,state:visibleState(),runtime:showing()?runtime():'system',angle,session:current(),meter,
      screen:phone.view,
      error:state === 'error' ? $('load-message').textContent || 'Unknown error' : undefined}),
    select,fold:foldTo,restart,key:keyEvent,
    connected(id) { sessionId = id; document.documentElement.dataset.session=id; showDetails() },
  })
}
boot().catch(error => {
  $('loading').hidden = false
  $('load-message').textContent = String(error)
  $('device').style.cssText = 'inset:0;width:100%;height:100%'
  $('screen').style.inset = '0'
})
