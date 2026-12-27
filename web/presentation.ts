import makeBrowser from '../runtime/wasm/browser.mjs'
import makeWebPresentationCore from '../runtime/wasm/web-presentation-core.mjs'
import { oilRefs } from '../runtime/oil-refs.mjs'
import { appCatalog, library, publishPackage, sourceLink } from '../runtime/library.mjs'
import { byId, devices, deviceRules, metrics, profileIndex } from '../runtime/devices.mjs'
import { matchesDevice } from '../runtime/agent.mjs'
import { platformMask } from '../runtime/platforms.mjs'
import { $, appendRow, el, icon, notice, press, symbol } from './dom'
import type { App, Device, Display, Quality, Session } from './types'
import type { Services } from './services'
import type { FrameMeter } from './performance'
import type { Phone } from './system'

const {refs,access,call,pin,value,methods}=oilRefs()
const presentationCore = makeWebPresentationCore({})

export type WindowGeometry = {
  border: number, padX: number, padY: number, caseWidth: number, caseHeight: number,
  radius: number, fitted: number, originX: number, originY: number, scale: number,
}
function parseWindowGeometry(raw: string): WindowGeometry {
  const values = String(raw).split('\0').map(Number)
  return {
    border: values[0] ?? 0, padX: values[1] ?? 0, padY: values[2] ?? 0,
    caseWidth: values[3] ?? 0, caseHeight: values[4] ?? 0, radius: values[5] ?? 0,
    fitted: values[6] ?? 0, originX: values[7] ?? 0, originY: values[8] ?? 0, scale: values[9] ?? 0,
  }
}

export function layoutWindowGeometry(model: {
  viewportWidth: number, viewportHeight: number, width: number, height: number, radius: number,
  frame: boolean, compact: boolean, tablet: boolean, apple: boolean, button: boolean, zoom?: number,
}): WindowGeometry {
  const clamp = (value: number) => Math.max(0, Math.trunc(Number.isFinite(value) ? value : 0))
  return parseWindowGeometry(String(presentationCore.window_geometry(
    clamp(model.viewportWidth), clamp(model.viewportHeight), clamp(model.width), clamp(model.height),
    clamp(model.radius), model.frame, model.compact, model.tablet, model.apple, model.button,
    clamp(model.zoom ?? 0),
  )))
}

export function zoomStep(current: number, steps: number): number {
  return Number(presentationCore.step_zoom(Math.trunc(current), Math.trunc(steps)))
}

export function zoomLabel(scale: number, manual: boolean): string {
  return String(presentationCore.zoom_label(Math.max(0, Math.trunc(scale)), manual))
}

export function zoomTitle(fitted: number): string {
  return String(presentationCore.zoom_title(Math.max(0, Math.trunc(fitted))))
}

export function frameClassName(
  shell: string, landscape: boolean, pad: boolean, rotated: boolean, unfolded: boolean,
  runtime: string, active: boolean, guides: boolean, frameShown: boolean,
): string {
  return String(presentationCore.frame_class_name(
    shell, landscape, pad, rotated, unfolded, runtime, active, guides, frameShown,
  ))
}

export function safeAreaInset(display: Pick<Display, 'top' | 'right' | 'bottom' | 'left'>): string {
  const clamp = (value: number) => Math.max(0, Math.trunc(Number.isFinite(value) ? value : 0))
  return String(presentationCore.safe_area_inset(
    clamp(display.top), clamp(display.right), clamp(display.bottom), clamp(display.left),
  ))
}

export type BackdropGeometry = {
  valid: boolean, start: number, extent: number, sample: number, origin: number, length: number,
}

export function backdropGeometry(input: {
  scale: number, translation: number, origin: number, extent: number, bound: number, bleed: number,
}): BackdropGeometry {
  const raw = String(presentationCore.backdrop_axis(
    input.scale, input.translation, input.origin, input.extent, input.bound, input.bleed,
  ))
  const parts = raw.split('\0')
  return {
    start: Number(parts[0] ?? 0), extent: Number(parts[1] ?? 0), sample: Number(parts[2] ?? 0),
    origin: Number(parts[3] ?? 0), length: Number(parts[4] ?? 0), valid: parts[5] === '1',
  }
}

export function centerScrollOffset(scrollExtent: number, clientExtent: number): number {
  const clamp = (value: number) => Math.max(0, Math.trunc(Number.isFinite(value) ? value : 0))
  return Number(presentationCore.center_offset(clamp(scrollExtent), clamp(clientExtent)))
}

const appIcon = (item:App) => String(presentationCore.app_icon(item.icon ?? '', item.id))

function applyLayout(device:Device, d:Display, runtime:string, active:boolean, compact:boolean) {
  const viewport=$<HTMLElement>('viewport'), frame=$<HTMLElement>('device'), screen=$<HTMLElement>('screen')
  const safe=$<HTMLElement>('safe'), stage=$<HTMLElement>('stage'), zoom=$<HTMLElement>('zoom')
  if (!viewport || !frame || !screen || !safe || !stage || !zoom) return
  const frameShown = !!deviceRules.show_frame()
  const apple = device.os === 'ios'
  const home = device.shell === 'home'
  const tablet = !!d.pad
  const manual = !!deviceRules.manual_zoom()
  const currentScale = Number(deviceRules.window_scale())
  const vw = Math.max(0, Math.trunc(Number(viewport.clientWidth) || 0))
  const vh = Math.max(0, Math.trunc(Number(viewport.clientHeight) || 0))
  deviceRules.place_window(vw, vh, d.width, d.height, d.radius, compact, tablet, apple, home)
  const geometry = layoutWindowGeometry({
    viewportWidth: vw, viewportHeight: vh, width: d.width, height: d.height, radius: d.radius,
    frame: frameShown, compact, tablet, apple, button: home,
    zoom: manual ? currentScale : 0,
  })
  viewport.classList.toggle('fitting', !manual)
  stage.classList.toggle('android', device.os === 'android')
  frame.className = frameClassName(device.shell, !!d.landscape, !!d.pad, !!d.rotated, !!d.open,
    runtime, active, !!deviceRules.show_guides(), frameShown)
  frame.setAttribute('data-os', device.os)
  frame.setAttribute('data-brand', String(device.brand ?? ''))
  frame.setAttribute('data-hinges', String(device.hinges ?? 0))
  frame.setAttribute('data-pixel-width', String(d.px))
  frame.setAttribute('data-pixel-height', String(d.py))
  frame.style.setProperty('--radius', geometry.radius + 'px')
  frame.style.setProperty('--border', geometry.border + 'px')
  if (home) frame.style.setProperty('--case-radius', '36px')
  else frame.style.removeProperty('--case-radius')
  frame.style.left = (geometry.originX / 1e6) + 'px'
  frame.style.top = (geometry.originY / 1e6) + 'px'
  frame.style.width = geometry.caseWidth + 'px'
  frame.style.height = geometry.caseHeight + 'px'
  frame.style.transform = 'scale(' + (geometry.scale / 1e6) + ')'
  screen.style.left = geometry.padX + 'px'
  screen.style.top = geometry.padY + 'px'
  screen.style.width = d.width + 'px'
  screen.style.height = d.height + 'px'
  safe.style.setProperty('inset', safeAreaInset(d))
  zoom.textContent = zoomLabel(geometry.scale, manual)
  zoom.title = zoomTitle(geometry.fitted)
  const minus = $<HTMLButtonElement>('minus'), plus = $<HTMLButtonElement>('plus')
  if (minus) minus.disabled = !presentationCore.can_zoom_out(geometry.scale)
  if (plus) plus.disabled = !presentationCore.can_zoom_in(geometry.scale)
}
const pins=deviceRules.pinned_models().split('|').map((id:string)=>byId.get(id))
const groups=library.app_groups().split('|'), sections=deviceRules.catalog_sections().split('|')
const browser=makeBrowser({
  ...access,...methods,...deviceRules,
  key_route:(code:number,runtime:number,active:boolean)=>pin(deviceRules.key_route(refs[code],refs[runtime],active)),
  keyboard_action:(key:number,code:number,...flags:boolean[])=>pin(deviceRules.keyboard_action(refs[key],refs[code],...flags)),
  editing:(i:number)=>refs[i] instanceof HTMLElement && refs[i].matches('input,select,textarea,[contenteditable]'),
  is_button:(i:number)=>refs[i] instanceof HTMLButtonElement,
  image:(i:number)=>pin(icon(refs[i])),
  sound_action:()=>pin(deviceRules.sound_action()),
  sound_symbol:()=>pin(deviceRules.sound_symbol()),
  full_screen_title:(full:boolean)=>pin(deviceRules.full_screen_title(full)),
  full_screen_symbol:(full:boolean)=>pin(deviceRules.full_screen_symbol(full)),
  listen_slider:(i:number,drag:number,done:number)=>{
    const input:HTMLInputElement=refs[i], move=refs[drag]
    input.oninput=()=>move(input.valueAsNumber); input.onchange=refs[done]
  },
  toggle_class:(i:number,name:string,on:boolean)=>refs[i].classList.toggle(name,on),
  css:(i:number,key:string,v:number)=>v ? refs[i].style.setProperty(key,refs[v]) : refs[i].style.removeProperty(key),
  fraction:(v:number)=>pin(v/1e6),
  surface_class:(i:number)=>pin(deviceRules.surface_class(refs[i])),
  parameter:(q:number,key:string,v:number)=>refs[v] ? refs[q].set(key,refs[v]) : refs[q].delete(key),
  panel_parameter:()=>pin(deviceRules.panel_parameter()),
  display_name:(folds:boolean)=>pin(deviceRules.display_name(folds)),
  fold_action:()=>pin(deviceRules.fold_action()),
  fold_icon:()=>pin(icon(deviceRules.fold_symbol())),
  remember:(k:number,v:number)=>sessionStorage.setItem(refs[k],refs[v]),
  document_title:(v:number)=>{document.title=refs[v]},
  live_label:(s:number)=>pin(deviceRules.live_label(refs[s])),
  can_offer_reference:(r:number,failed:boolean,installed:boolean)=>library.can_offer_reference(refs[r],failed,installed),
  find:(i:number,key:string)=>pin(refs[i].querySelector(key)),
  find_all:(i:number,key:string)=>pin(Array.from(refs[i].querySelectorAll(key))),
  by_id:(id:string)=>pin($(id)),
  element:(parent:number,tag:keyof HTMLElementTagNameMap,label:number)=>{
    const node=el(tag,refs[label]); refs[parent]?.append(node); return pin(node)
  },
  attach:(parent:number,child:number)=>refs[parent].append(refs[child]),
  replace:(parent:number,child:number)=>child ? refs[parent].replaceChildren(refs[child]) : refs[parent].replaceChildren(),
  press:(i:number,selected:boolean)=>press(refs[i],selected),
  click:(i:number,action:number,arg:number)=>{ const cb=refs[action],item=refs[arg]; refs[i].onclick=()=>cb(item) },
  symbol:(i:number,d:number)=>refs[i].append(symbol(refs[d])),
  checkmark:(i:number,n:number)=>refs[i].append(icon('Check',n)),
  platform_mask:(i:number)=>platformMask(refs[i]),
  catalog_heading:(mask:number)=>pin(deviceRules.catalog_heading(mask)),
  catalog_tabs:(mask:number)=>pin(deviceRules.catalog_tabs(mask).split('|')),
  catalog_result:(d:number,mask:number,f:number)=>pin(deviceRules.catalog_result(profileIndex(refs[d]),mask,refs[f])),
  catalog_title:(i:number)=>pin(deviceRules.catalog_title(refs[i])),
  matches:(d:number,q:number)=>matchesDevice(refs[d],refs[q]),
  metrics:(d:number,open:boolean)=>pin(metrics(refs[d],open)),
  model_list:()=>pin(devices), section_list:()=>pin(sections),
  navigation_plan:(apps:number,app:number,d:number,mask:number,revised:boolean)=>pin(deviceRules.navigation_plan(
    refs[apps].length,app?refs[apps].indexOf(refs[app])+1:0,devices.indexOf(refs[d]),mask,revised)),
  group_heading:(limited:boolean,apple:boolean)=>pin(library.group_heading(limited,apple)),
  device_label:(limited:boolean,apple:boolean)=>pin(library.device_option(limited,apple)),
  model_allowed:(mask:number,d:number)=>deviceRules.platform_allowed(mask,refs[d].os),
  pins:()=>pin(pins), app_groups:()=>pin(groups),
  group:(mask:number)=>pin(library.group(mask)),
  engine_label:(i:number)=>pin(library.library_label(refs[i].engine,refs[i].companion?.engine||'',!!refs[i].hashes?.appZip)),
  app_icon:(i:number)=>pin(appIcon(refs[i])),
  attribute:(i:number,name:string,value:number)=>refs[i].setAttribute(name,refs[value]),
  link:(parent:number,title:string,source:number,size:number)=>{
    const href=sourceLink(refs[source])
    if (!href) return
    const a=el('a',title); a.href=href; a.target='_blank'; a.rel='noreferrer'
    a.append(icon('ExternalLink',size)); refs[parent].append(a)
  },
  row:(i:number,title:string,value:number,id:string)=>{ const dd=appendRow(refs[i],title,refs[value]); if (id) dd.id=id },
  update_geometry:(i:number)=>$('geometry').replaceWith(refs[i]),
  checkbox:(parent:number,title:string,checked:boolean,action:number)=>{
    const label=el('label',title),input=el('input'),change=refs[action]
    input.type='checkbox'; input.checked=checked; input.onchange=()=>change(input.checked)
    label.append(input); refs[parent].append(label)
  },
  quality_picker:(i:number,s:number)=>{
    const menu:HTMLSelectElement=refs[i],session:Session=refs[s]
    menu.value=session.quality!().mode; menu.onchange=()=>session.quality?.(menu.value as Quality)
  },
  render_buffer:(s:number)=>pin(refs[s].framebuffer ? refs[s].framebuffer() : refs[s].capture()),
  session_options:(parent:number,s:number)=>{ if (refs[s]?.options) refs[parent].append(refs[s].options()) },
  runtime_label:(r:number)=>pin(library.runtime_label(refs[r])),
  runtime_description:(r:number,apk:boolean)=>pin(library.runtime_description(refs[r],apk)),
  doc:()=>pin(document),
  current_url:()=>pin(new URL(location.href)),
  replace_url:(u:number)=>{ if (refs[u].href!==location.href) history.replaceState(null,'',refs[u]) },
  current_metrics:(d:number)=>pin(metrics(refs[d],deviceRules.unfolded(),deviceRules.rotated(),deviceRules.angle())),
  app_runtime:(a:number,d:number,inst:number)=>pin(appCatalog.runtime(refs[a],refs[d],refs[inst])),
  view_state_ref:(show:boolean,st:number)=>pin(deviceRules.view_state(show,refs[st])),
  input_enabled_ref:(act:boolean,st:number)=>deviceRules.input_enabled(act,refs[st]),
  adjust_hinge_ref:(d:number,deg:number,show:boolean,land:boolean)=>pin(deviceRules.adjust_hinge(profileIndex(refs[d]),refs[deg],show,land)),
  restart_action_ref:(show:boolean,st:number)=>pin(deviceRules.restart_action(show,refs[st])),
  focus_device:(d:number,act:boolean,land:boolean)=>deviceRules.focus_profile(profileIndex(refs[d]),act,land),
  catalog_install:(apps:number,avail:number,item:number,d:number)=>pin(appCatalog.install(sessionStorage,refs[apps],refs[avail],refs[item],refs[d])),
  catalog_publish:(avail:number,apps:number,item:number,act:number,retire:number)=>pin(publishPackage(refs[avail],refs[apps],refs[item],refs[act],refs[retire])),
  catalog_select:(next:number,apps:number,app:number,d:number,inst:number,show:boolean,st:number)=>
    pin(appCatalog.select(sessionStorage,refs[next],refs[apps],refs[app],refs[d],refs[inst],show,refs[st])),
  reference_busy:()=>pin(library.reference_busy()),
  reference_hint:()=>pin(library.reference_hint()),
  open_task_view:(tasks:number,a:number,d:number,m:number,r:number,q:boolean)=>refs[tasks].open(refs[a],refs[d],refs[m],refs[r],q),
  show_notice:(m:number)=>notice(refs[m]),
  debounce_location:(s:number)=>{ const st=refs[s]; clearTimeout(st.saveAngle); st.saveAngle=window.setTimeout(st.saveLocation,120) },
  signed_value:(i:number)=>refs[i],
  accepted_files:()=>pin(library.accepted()),
  center_viewport:()=>requestAnimationFrame(()=>{ const v=$('viewport'); v.scrollTo(centerScrollOffset(v.scrollWidth,v.clientWidth),centerScrollOffset(v.scrollHeight,v.clientHeight)) }),
})

type Toggle=(enabled:boolean)=>void
export function inspect(model:{
  device:Device,display:Display,content:{width:number,height:number},runtime:string,
  app?:App,session?:Session,sessionId:string,fps:number,installed:boolean,
  hingeOnly:boolean,hinge:HTMLElement,frame:Toggle,guides:Toggle,reference:Toggle
}) { call(browser.inspect,model) }

type Selection={device:Device,app?:App,choose:(device:Device)=>void}
export function renderCatalog(model:Selection & {
  query:string,filter:string,heading:HTMLElement,tab:(name:string)=>void
}) { call(browser.catalog,model) }
export function renderLibrary(model:Selection & {
  apps:App[],rows:Map<string,HTMLButtonElement>,revised:boolean,select:(app:App)=>void
}) { call(browser.library,model) }

export type ShortcutEntry = { label: string, keys: string }
export type ShortcutGroup = { title: string, items: readonly ShortcutEntry[] }

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = Object.freeze([
  Object.freeze({
    title: 'Device & Display',
    items: Object.freeze([
      { label: 'Choose a device', keys: 'D' },
      { label: 'Rotate device', keys: 'O' },
      { label: 'Fold or unfold', keys: 'U' },
      { label: 'Device settings', keys: 'I' },
      { label: 'Full screen', keys: 'F' },
      { label: 'Zoom in / out', keys: '+ / −' },
      { label: 'Fit to window', keys: '0' },
    ]),
  }),
  Object.freeze({
    title: 'Developer & Input',
    items: Object.freeze([
      { label: 'Developer Inspector', keys: 'Ctrl+Shift+I' },
      { label: 'Soft Keyboard', keys: 'Ctrl+Shift+K' },
      { label: 'Shake device', keys: 'Ctrl+Shift+Z' },
      { label: 'Save screenshot', keys: 'S / ⌘S' },
      { label: 'Restart app', keys: 'R' },
      { label: 'Toggle sound', keys: 'M' },
    ]),
  }),
  Object.freeze({
    title: 'Multi-Touch & Gestures',
    items: Object.freeze([
      { label: 'Two-finger Pinch / Rotate', keys: 'Alt+drag' },
      { label: 'Two-finger Pan', keys: 'Alt+Shift+drag' },
    ]),
  }),
  Object.freeze({
    title: 'System & Bezel Buttons',
    items: Object.freeze([
      { label: 'Home / Back / Recents', keys: 'Dock / Esc' },
      { label: 'Lock or unlock', keys: 'L / Power' },
      { label: 'Notifications', keys: 'N' },
      { label: 'Volume / Silent / Home', keys: 'Bezel buttons' },
      { label: 'Keyboard shortcuts', keys: '?' },
    ]),
  }),
])

export function renderShortcutsSheet(container: HTMLElement) {
  const sections = SHORTCUT_GROUPS.map(group => {
    const sec = el('section', undefined, 'shortcut-group')
    sec.append(el('h2', group.title))
    const dl = el('dl')
    for (const item of group.items) {
      const row = el('div')
      const dd = el('dd')
      dd.append(el('kbd', item.keys))
      row.append(el('dt', item.label), dd)
      dl.append(row)
    }
    sec.append(dl)
    return sec
  })
  container.replaceChildren(...sections)
}

function showHelpDialog(shortcuts: boolean) {
  const dialog = $<HTMLDialogElement>('help')
  const copy = $('help-copy')
  if (!shortcuts || !dialog || !copy) {
    dialog?.setAttribute?.('data-mode', 'about')
    call(browser.help, shortcuts)
    return
  }
  const heading = dialog.querySelector?.('h1')
  if (heading) heading.textContent = 'Keyboard shortcuts'
  dialog.setAttribute('data-mode', 'shortcuts')
  renderShortcutsSheet(copy)
  if (!dialog.open) dialog.showModal?.()
}

type KeyActions={settings:Toggle,collapse:Toggle,key:(code:string,up:boolean)=>void}
export const windowView={
  key:(phone:Phone,session:Session|undefined,meter:FrameMeter,runtime:string,code:string,up:boolean)=>
    call(browser.key_event,phone,session,meter,runtime,code,up),
  keyboard:(e:KeyboardEvent,runtime:string|undefined,compact:boolean,actions:KeyActions)=>
    call(browser.keyboard,e,document,runtime,compact,actions),
  controls:(key:(code:string)=>void,zoom:(step:number)=>void,picker:()=>void,help:Toggle)=>call(browser.bind_controls,key,zoom,picker,help),
  slider:(drag:(degrees:number)=>void,done:()=>void):HTMLLabelElement=>value(browser.slider,drag,done),
  hinge:(slider:HTMLLabelElement)=>call(browser.update_hinge,slider),
  appearance:(s:Services)=>call(browser.appearance,document,s.oil,s.state.hardware.dark),
  fullscreen:()=>call(browser.fullscreen,!!document.fullscreenElement),
  volume:()=>call(browser.volume),
  settings:(open:boolean)=>call(browser.settings,open),
  layout:(device:Device,d:Display,runtime:string,active:boolean,compact:boolean)=>applyLayout(device,d,runtime,active,compact),
  toolbar:(device:Device,app:App|undefined,title:string)=>call(browser.toolbar,device,app,title),
  location:(query:URLSearchParams,device:Device,app?:App)=>call(browser.location,query,device,app),
  loading:(app:App,runtime:string,active:boolean,state:string,message?:string,installed:string[]=[])=>call(browser.loading,app,runtime,active,state,message,installed),
  status:(device:Device,d:Display,runtime:string,active:boolean,title:string,state:string)=>call(browser.status,device,d,runtime,active,title,state),
  help:showHelpDialog,
  importError:(message:string)=>call(browser.import_error,message),
  bootError:(message:string)=>call(browser.boot_error,message),
  catalogQueryKey:(e:KeyboardEvent)=>call(browser.catalog_query_key,e),
  catalogDialogKey:(e:KeyboardEvent,query:HTMLInputElement)=>call(browser.catalog_dialog_key,e,query),
  catalogOpen:(dialog:HTMLDialogElement,query:HTMLInputElement,render:()=>void)=>call(browser.catalog_open,dialog,query,render),
}
export const shellView={
  call:(fn:keyof typeof browser,...args:unknown[])=>call(browser[fn],...args),
  read:(fn:keyof typeof browser,...args:unknown[])=>value(browser[fn],...args),
}
