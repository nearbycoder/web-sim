import { BrowserSimulator, examples, type Sample } from './packages'
import { models, STUDIO_LOCATIONS, type AppearanceMode, type LocationRouteId } from '../ui/simulator'
import { inspectStorage } from '../ui/inspector'
import { button, byId, download, icon, message, nodes, tag, titled } from './dom'
import { stepFor } from './steps.mjs'
import { testEditor } from './editor'
import {
  buildAppMetadata, buildPaletteCommands, filterCommands, filterLogEntries, inspectBuildFile,
  makeLogEntry, parseStudioQuery, safeAreaInsets,
} from './studio-kit.mjs'
import makeStudioPagesMain from '../../runtime/wasm/studio-pages-main.mjs'
import type { Control } from '../../web/types'

const pages=makeStudioPagesMain({})

type Entry={key:string,source:Sample|File,title:string,icon?:string}
const samples:Entry[]=examples.map(item=>({key:item.key,source:item,title:item.label}))
const files:Entry[]=[]
const file=byId<HTMLInputElement>('file'), device=byId<HTMLSelectElement>('device')
const dialog=byId<HTMLDialogElement>('confirm'), guide=byId<HTMLDialogElement>('guide-sheet')
const wide=matchMedia('(min-width: 1041px)'), small=matchMedia('(max-width: 749px)')
const systemColorScheme=matchMedia('(prefers-color-scheme: dark)')
const filter=byId<HTMLInputElement>('filter'),items=byId('items')
const active=button('active-app')
const controlsPopover=byId('device-controls')
const controlsToggle=button('controls-toggle')
const locationPreset=byId<HTMLSelectElement>('ctrl-location-preset')
const latInput=byId<HTMLInputElement>('ctrl-lat')
const lonInput=byId<HTMLInputElement>('ctrl-lon')
const localeSelect=byId<HTMLSelectElement>('ctrl-locale')
let current:Entry=samples[0]
let loading:AbortController|undefined
let tab='tests', drawer='', timer=0, refreshTimer=0, failed=false, controlsOpen=false
let previousScan='', sequence=0, pendingSave:Promise<void>=Promise.resolve()
let safeGrid=false, miniOpen=false, logFilter='all', logSequence=0
let logEntries:ReturnType<typeof makeLogEntry>[]=[]
let paletteItems:ReturnType<typeof buildPaletteCommands>=[]
let paletteIndex=0

const bootQuery=parseStudioQuery(location.search,{devices:models})
if(bootQuery.device){
  const requestedModel=models.find(m=>m.id===bootQuery.device)
  if(requestedModel){
    try{localStorage.setItem('studio-device-'+requestedModel.os,requestedModel.id)}catch{}
  }
}

function notice(text:string) {
  const el=byId('toast')
  el.hidden=false
  el.textContent=pages.format_toast(text)
  clearTimeout(timer)
  timer=window.setTimeout(()=>{el.hidden=true},4000)
}
function ask(title:string,copy:string,agree:string) {
  if(dialog.open)return Promise.resolve(false)
  byId('confirm-title').textContent=title
  byId('confirm-copy').textContent=copy
  button('agree').textContent=agree
  dialog.returnValue=''
  return new Promise<boolean>(resolve=>{
    dialog.addEventListener('close',()=>resolve(dialog.returnValue==='ok'),{once:true})
    dialog.showModal()
  })
}
function showGuide(reference=false) {
  byId('about').hidden=reference
  byId('guide-title').textContent=reference?'Test commands':'Using Studio'
  guide.showModal()
  guide.scrollTop=0
}
button('guide').onclick=button('limits').onclick=()=>showGuide()
button('commands').onclick=()=>showGuide(true)
button('dismiss-guide').onclick=()=>guide.close()
guide.onclick=e=>{if(e.target===guide){
  const r=guide.getBoundingClientRect()
  if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)guide.close()
}}

const sim=new BrowserSimulator(byId('stage'),byId('shell'),byId('mount'),byId('plane'),{
  offline:true,notice,error:problem,changed:sync,event:(kind,data)=>logEvent(kind,data),
  permission:name=>ask('Simulate permission?',current.title+' requested '+name+'. This only changes the simulated device.','Allow'),
})
const editor=testEditor(sim,action,notice,()=>ask('Restore steps?',
  'Replace the current test with the original steps for this app.','Restore'))

function logEvent(kind:string,data:unknown) {
  const entry=makeLogEntry(kind,data,Date.now())
  entry.time=Date.now()+logSequence++
  logEntries.unshift(entry)
  if(logEntries.length>150)logEntries.length=150
  renderLog()
}
function renderLog() {
  const list=byId('log-list'), empty=byId('mini-empty')
  if(!list)return
  const visible=filterLogEntries(logEntries,logFilter)
  const fragment=document.createDocumentFragment()
  for(const entry of visible){
    const li=tag('li',undefined,'log-entry')
    li.dataset.channel=entry.channel
    const stamp=entry.time?new Date(entry.time).toLocaleTimeString([], {hour12:false, hour:'2-digit', minute:'2-digit', second:'2-digit'}):''
    li.append(
      tag('span',stamp,'log-time'),
      tag('span',entry.channel==='network'?'NET':'LOG','log-channel'),
      tag('strong',entry.title,'log-title'),
      tag('code',entry.detail,'log-detail'),
    )
    fragment.append(li)
  }
  list.replaceChildren(fragment)
  empty.hidden=visible.length>0
  byId('log-count').textContent=pages.format_event_count(logEntries.length)
}
function setMini(open:boolean) {
  miniOpen=open
  byId('mini-drawer').hidden=!open
  const toggle=button('quick-console')
  toggle.setAttribute('aria-expanded',String(open))
  toggle.setAttribute('aria-pressed',String(open))
  renderLog()
}
function renderSafeArea() {
  const overlay=byId('safe-area-grid')
  if(!overlay)return
  const live=sim.running&&!loading&&!failed
  overlay.hidden=!safeGrid||!live
  if(overlay.hidden){overlay.replaceChildren();return}
  const insets=safeAreaInsets(sim.display)
  const fragment=document.createDocumentFragment()
  for(const edge of ['top','bottom','left','right'] as const){
    const band=tag('i')
    band.dataset.edge=edge
    const value=insets.percentages[edge]
    if(edge==='top'||edge==='bottom')band.style.height=value+'%'
    else band.style.width=value+'%'
    fragment.append(band)
  }
  overlay.replaceChildren(fragment)
}
function toggleSafeGrid(force?:boolean) {
  if(!sim.running||loading||failed){
    notice('Run a build to show the safe-area grid.')
    return
  }
  safeGrid=typeof force==='boolean'?force:!safeGrid
  renderSafeArea()
  sync()
  logEvent('console',{level:'info',message:safeGrid?'Safe-area grid shown':'Safe-area grid hidden'})
}

function action(command:string) {
  if(!sim.running)return
  if(command==='rotate'){sim.rotated=!sim.rotated;sim.resize()}
  if(command==='fold'){
    if(!sim.device.inner)throw Error('Select a foldable device first.')
    sim.unfolded=!sim.unfolded;sim.resize()
  }
  if(command==='appearance'){sim.setAppearance(pages.toggle_appearance(sim.dark))}
  if(command==='sound'){sim.muted=!sim.muted;sim.syncAudio()}
  if(command==='back'){
    if(sim.device.os!=='android')throw Error('Back requires an Android device.')
    sim.session?.key('Back')
  }
  if(command==='pause')sim.pause(!sim.paused)
  if(command==='restart')sim.restart()
  sync()
}
function showControls(open:boolean) {
  controlsOpen=open
  controlsPopover.hidden=!open
  controlsToggle.setAttribute('aria-expanded',String(open))
  if(open)syncControls()
}
function syncControls() {
  const live=sim.running&&!loading&&!failed
  const mode=sim.appearanceMode
  for(const b of nodes<HTMLButtonElement>('#ctrl-appearance [data-appearance]')){
    b.setAttribute('aria-pressed',String(pages.appearance_pressed(b.dataset.appearance??'',mode)))
  }
  const scale=sim.fontScale
  const scaleButtons=Array.from(nodes<HTMLButtonElement>('#ctrl-font-scale [data-scale]'))
  const closest=scaleButtons[Number(pages.closest_font_scale_index(scale,scaleButtons.map(b=>b.dataset.scale??'0').join('|')))]??scaleButtons[0]
  for(const b of scaleButtons)b.setAttribute('aria-pressed',String(b===closest))
  button('ctrl-reduce-motion').setAttribute('aria-checked',String(sim.reduceMotion))
  button('ctrl-layout-bounds').setAttribute('aria-checked',String(sim.layoutBounds))
  button('ctrl-soft-keyboard').setAttribute('aria-checked',String(sim.softKeyboard))
  const loc=sim.location
  const presetKnown=STUDIO_LOCATIONS.some(item=>item.preset===loc.preset)
  locationPreset.value=presetKnown?loc.preset:'custom'
  if(document.activeElement!==latInput&&document.activeElement!==lonInput){
    latInput.value=String(Number(loc.latitude.toFixed(4)))
    lonInput.value=String(Number(loc.longitude.toFixed(4)))
  }
  if(Array.from(localeSelect.options).some(opt=>opt.value===sim.locale)){
    localeSelect.value=sim.locale
  }
  const hourMode=pages.hour_mode(sim.hour24===true?1:sim.hour24===false?0:-1)
  for(const b of nodes<HTMLButtonElement>('#ctrl-hour24 [data-hour24]')){
    b.setAttribute('aria-pressed',String(b.dataset.hour24===hourMode))
  }
  const activeRoute=sim.route
  for(const b of nodes<HTMLButtonElement>('#ctrl-location-route [data-route]')){
    b.setAttribute('aria-pressed',String(b.dataset.route===activeRoute))
  }
  const overrideFlags=(sim.layoutBounds?1:0)|(sim.softKeyboard?2:0)|(sim.reduceMotion?4:0)|(sim.hour24===null?8:0)
  const activeOverrides=pages.has_active_overrides(overrideFlags,sim.fontScale,sim.locale,sim.appearanceMode,activeRoute)
  controlsToggle.dataset.active=String(activeOverrides)
  for(const id of ['ctrl-shake','ctrl-bio-match','ctrl-bio-fail','ctrl-soft-keyboard']){
    button(id).disabled=!live||sim.paused
  }
  button('ctrl-layout-bounds').disabled=!live
}
controlsToggle.onclick=e=>{e.stopPropagation();showControls(!controlsOpen)}
button('close-controls').onclick=()=>showControls(false)
document.addEventListener('pointerdown',e=>{
  if(!controlsOpen)return
  const target=e.target as Node|null
  if(target&&(controlsPopover.contains(target)||controlsToggle.contains(target)))return
  showControls(false)
})
for(const b of nodes<HTMLButtonElement>('#ctrl-appearance [data-appearance]'))b.onclick=()=>{
  const mode=b.dataset.appearance as AppearanceMode
  sim.setAppearance(mode,systemColorScheme.matches)
}
systemColorScheme.addEventListener?.('change',e=>sim.applySystemDark(e.matches))
for(const b of nodes<HTMLButtonElement>('#ctrl-font-scale [data-scale]'))b.onclick=()=>{
  try{sim.setFontScale(Number(b.dataset.scale))}catch(error){notice(message(error))}
}
button('ctrl-reduce-motion').onclick=()=>sim.setReduceMotion(!sim.reduceMotion)
button('ctrl-layout-bounds').onclick=()=>sim.setLayoutBounds(!sim.layoutBounds)
button('ctrl-soft-keyboard').onclick=()=>sim.toggleSoftKeyboard()
locationPreset.onchange=()=>{
  const id=locationPreset.value
  if(id==='custom')return
  try{
    const loc=sim.setLocation(id)
    notice(pages.format_location_name(loc.name))
  }catch(error){notice(message(error))}
}
function applyCustomLocation() {
  const lat=Number(latInput.value.trim()), lon=Number(lonInput.value.trim())
  if(!Number.isFinite(lat)||!Number.isFinite(lon)||lat<-90||lat>90||lon<-180||lon>180){
    notice('Enter latitude (-90 to 90) and longitude (-180 to 180).')
    return
  }
  try{
    const loc=sim.setLocation({latitude:lat,longitude:lon,name:'Custom',preset:'custom'})
    notice(pages.format_location_coordinates(loc.latitude,loc.longitude))
  }catch(error){notice(message(error))}
}
button('ctrl-location-apply').onclick=applyCustomLocation
for(const field of [latInput,lonInput])field.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();applyCustomLocation()}}
for(const b of nodes<HTMLButtonElement>('#ctrl-location-route [data-route]'))b.onclick=()=>{
  try{
    const route=sim.setRoute(b.dataset.route as LocationRouteId)
    notice(pages.format_route_notice(route,b.textContent||''))
  }catch(error){notice(message(error))}
}
localeSelect.onchange=()=>{
  sim.setLocale(localeSelect.value)
}
for(const b of nodes<HTMLButtonElement>('#ctrl-hour24 [data-hour24]'))b.onclick=()=>{
  const mode=b.dataset.hour24
  sim.setHour24(mode==='24'?true:mode==='12'?false:null)
}
button('ctrl-shake').onclick=()=>{
  if(!sim.running||sim.paused)return
  sim.shake('ui')
  notice('Shake gesture sent')
}
button('ctrl-bio-match').onclick=()=>{
  if(!sim.running||sim.paused)return
  const outcome=sim.biometrics(true)
  notice(pages.format_biometric(outcome.kind,true))
}
button('ctrl-bio-fail').onclick=()=>{
  if(!sim.running||sim.paused)return
  const outcome=sim.biometrics(false)
  notice(pages.format_biometric(outcome.kind,false))
}
for(const name of ['rotate','fold','appearance','sound','pause','back','restart']) {
  button(name).onclick=()=>{
    editor.cancel()
    try{action(name)}catch(error){notice(message(error))}
  }
}
button('resume').onclick=()=>sim.pause(false)
button('screenshot').onclick=async()=>{
  try{
    const app=sim.app
    const image=await sim.snapshot()
    if(app && app===sim.app)download('web-sim-'+sim.device.id+'.png',image)
  }catch(e){notice(message(e))}
}
button('copy-screenshot').onclick=async()=>{
  try{
    const app=sim.app
    const blob=await sim.snapshotBlob()
    if(!app || app!==sim.app)return
    if(typeof ClipboardItem==='undefined'||!navigator.clipboard?.write){
      throw new Error('Clipboard image copy is unavailable in this browser.')
    }
    await navigator.clipboard.write([new ClipboardItem({'image/png':blob})])
    notice('Copied screenshot PNG')
    logEvent('console',{level:'info',message:'Copied screenshot PNG'})
  }catch(e){notice(message(e))}
}

function renderAppInfo() {
  const meta=byId('app-meta'), entitlements=byId('app-entitlements')
  if(!meta||!entitlements)return
  meta.replaceChildren()
  entitlements.replaceChildren()
  const app=sim.app
  if(!app||!sim.running){
    meta.append(tag('p','Open a build to inspect its metadata and entitlements.','hint'))
    return
  }
  const source=current.source
  const archive=sim.archive ?? (source instanceof File
    ? {name:source.name,size:source.size,sha256:app.revision??''}
    : {name:source.file,size:Number.NaN,sha256:source.sha256??''})
  const metadata=buildAppMetadata(app,{archive,platform:sim.device.os,device:sim.device})
  for(const row of metadata.rows)meta.append(entry(row.key,row.value))
  for(const row of metadata.entitlements)entitlements.append(entry(row.key,row.value))
}
button('refresh-info').onclick=()=>renderAppInfo()

async function copyShareableLink() {
  const target=pages.sync_url_state(location.href,
    sim.device.id,
    document.documentElement.dataset.theme==='dark'?'dark':'light',
    sim.display.landscape?'landscape':'portrait',
    tab,
    current.source instanceof File?'':current.source.key,
    drawer==='tools')
  try{
    if(!navigator.clipboard?.writeText)throw new Error('Clipboard unavailable')
    await navigator.clipboard.writeText(target)
    notice('Copied shareable state link')
    logEvent('console',{level:'info',message:'Copied shareable state link'})
  }catch{
    notice(target)
    logEvent('console',{level:'warn',message:'Shareable link: '+target})
  }
}
button('share-link').onclick=()=>void copyShareableLink()

button('quick-rotate').onclick=()=>button('rotate').click()
button('quick-appearance').onclick=()=>button('appearance').click()
button('quick-bounds').onclick=()=>{
  if(!sim.running||loading||failed)return
  sim.setLayoutBounds(!sim.layoutBounds)
}
button('quick-safe-grid').onclick=()=>toggleSafeGrid()
button('quick-console').onclick=()=>setMini(!miniOpen)
button('mini-close').onclick=()=>setMini(false)
button('mini-clear').onclick=()=>{
  logEntries=[]
  renderLog()
  logEvent('console',{level:'info',message:'Console cleared'})
}
for(const b of nodes<HTMLButtonElement>('#mini-tabs [data-log-channel]'))b.onclick=()=>{
  logFilter=b.dataset.logChannel??'all'
  for(const tabButton of nodes<HTMLButtonElement>('#mini-tabs [data-log-channel]')){
    tabButton.setAttribute('aria-pressed',String(tabButton.dataset.logChannel===logFilter))
  }
  renderLog()
}

const palette=byId<HTMLDialogElement>('palette')
const paletteInput=byId<HTMLInputElement>('palette-input')
const paletteList=byId('palette-list')
const paletteEmpty=byId('palette-empty')
function paletteCommands() {
  return buildPaletteCommands({
    devices:models,currentDeviceId:sim.device.id,rotated:sim.rotated,appearance:sim.appearanceMode,
    layoutBounds:sim.layoutBounds,safeGrid,consoleOpen:miniOpen,hasApp:!!sim.app,samples,
  })
}
function syncPaletteSelection() {
  const buttons=Array.from(paletteList.querySelectorAll<HTMLButtonElement>('.palette-item'))
  buttons.forEach((item,index)=>{
    item.setAttribute('aria-selected',String(index===paletteIndex))
    if(index===paletteIndex)item.scrollIntoView?.({block:'nearest'})
  })
}
function renderPalette() {
  paletteItems=filterCommands(paletteCommands(),paletteInput.value).slice(0,80)
  paletteIndex=Number(pages.clamp_palette_index(paletteIndex,paletteItems.length))
  const fragment=document.createDocumentFragment()
  paletteItems.forEach((item,index)=>{
    const row=tag('li')
    row.setAttribute('role','presentation')
    const option=tag('button',undefined,'palette-item')
    option.type='button'
    option.setAttribute('role','option')
    option.setAttribute('aria-selected',String(index===paletteIndex))
    option.append(
      tag('span',item.label,'palette-label'),
      tag('span',item.detail??item.group??'','palette-detail'),
    )
    option.onpointermove=()=>{
      if(paletteIndex===index)return
      paletteIndex=index
      syncPaletteSelection()
    }
    option.onclick=()=>runPaletteItem(item)
    row.append(option)
    fragment.append(row)
  })
  paletteList.replaceChildren(fragment)
  paletteEmpty.hidden=paletteItems.length>0
  syncPaletteSelection()
}
function openPalette() {
  if(palette.open)return
  paletteInput.value=''
  paletteIndex=0
  renderPalette()
  palette.showModal()
  paletteInput.focus({preventScroll:true})
}
function runPaletteItem(item:ReturnType<typeof buildPaletteCommands>[number]) {
  palette.close()
  const route=JSON.parse(pages.route_palette_action(item.action)) as {kind:string,value:string}
  const action=route.value
  if(route.kind==='rotate')button('rotate').click()
  else if(route.kind==='appearance'){
    try{sim.setAppearance(action as AppearanceMode,systemColorScheme.matches)}
    catch(error){notice(message(error))}
  }else if(route.kind==='safe-grid')toggleSafeGrid()
  else if(route.kind==='layout-bounds'){
    if(sim.running&&!loading&&!failed)sim.setLayoutBounds(!sim.layoutBounds)
  }else if(route.kind==='panel'){
    if(!wide.matches){expand(false);showDrawer('tools')}
    selectTab(action)
  }else if(route.kind==='console')setMini(!miniOpen)
  else if(route.kind==='snapshot-export')button('export-data').click()
  else if(route.kind==='snapshot-import')button('import-data').click()
  else if(route.kind==='data-clear')button('clear-data').click()
  else if(route.kind==='share')void copyShareableLink()
  else if(route.kind==='app'){
    const sample=samples.find(entry=>entry.key===action)
    if(sample){
      showDrawer()
      void launch(sample)
    }
  }else if(route.kind==='device'){
    const model=models.find(entry=>entry.id===action)
    if(model){
      editor.cancel()
      if(model.os!==sim.device.os)sim.setOS(model.os)
      sim.choose(model)
      notice(pages.format_device_switch(model.name))
      logEvent('console',{level:'info',message:'Device switched to '+model.name})
    }
  }
}
button('quick-palette').onclick=openPalette
paletteInput.oninput=()=>{paletteIndex=0;renderPalette()}
palette.onkeydown=e=>{
  if(e.key==='ArrowDown'){
    e.preventDefault()
    if(paletteItems.length){paletteIndex=Number(pages.step_palette_index(paletteIndex,paletteItems.length,1));syncPaletteSelection()}
  }else if(e.key==='ArrowUp'){
    e.preventDefault()
    if(paletteItems.length){paletteIndex=Number(pages.step_palette_index(paletteIndex,paletteItems.length,-1));syncPaletteSelection()}
  }else if(e.key==='Enter'&&paletteItems.length){
    e.preventDefault()
    runPaletteItem(paletteItems[paletteIndex])
  }else if(e.key==='Escape'){
    e.preventDefault()
    palette.close()
  }
}
palette.addEventListener('close',()=>{
  paletteInput.value=''
  paletteList.replaceChildren()
})
palette.addEventListener('click',e=>{if(e.target===palette)palette.close()})

let opener:HTMLElement|undefined
function showDrawer(which='') {
  if(which&&controlsOpen)showControls(false)
  if(which&&!drawer && document.activeElement instanceof HTMLElement)opener=document.activeElement
  drawer=which
  const geometry=JSON.parse(pages.drawer_geometry(window.innerWidth,drawer)) as {
    open:boolean,apps:boolean,tools:boolean,scrimHidden:boolean,previewInert:boolean,
    libraryInert:boolean,toolsInert:boolean,focus:string,pressed:string,
  }
  document.body.dataset.drawer=drawer
  byId('scrim').hidden=geometry.scrimHidden
  button('apps-toggle').setAttribute('aria-expanded',String(geometry.apps))
  button('tools-toggle').setAttribute('aria-expanded',String(geometry.tools))
  byId('preview').inert=geometry.previewInert
  for(const el of nodes<HTMLElement>('header,.mobile'))el.inert=geometry.previewInert
  byId('library').inert=geometry.libraryInert
  byId('tools').inert=geometry.toolsInert
  for(const el of nodes('[data-drawer]:is(button)'))el.setAttribute('aria-pressed',
    String(el.dataset.drawer===geometry.pressed))
  if(geometry.tools)scan(true)
  if(geometry.open)button(geometry.focus).focus({preventScroll:true})
  else if(opener){
    opener.focus({preventScroll:true})
    opener=undefined
  }
}
function expand(enabled:boolean) {
  showDrawer()
  document.body.classList.toggle('expanded',enabled)
  titled(button('expand'),enabled?'Restore panels':'Expand preview')
}
button('expand').onclick=()=>expand(!document.body.classList.contains('expanded'))
button('close-library').onclick=button('close-tools').onclick=byId('scrim').onclick=()=>showDrawer()
button('apps-toggle').onclick=()=>{expand(false);showDrawer('apps')}
button('tools-toggle').onclick=()=>{expand(false);showDrawer('tools')}
active.onclick=()=>{
  expand(false)
  if(!wide.matches)showDrawer('apps')
  byId('library').querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus()
}
for(const b of nodes<HTMLButtonElement>('.mobile button'))b.onclick=()=>{
  expand(false)
  showDrawer(pages.mobile_drawer_target(b.dataset.drawer??''))
}
for(const size of [wide,small])size.onchange=()=>showDrawer()
window.addEventListener('keydown',e=>{
  const modifiers=(e.ctrlKey?1:0)|(e.metaKey?2:0)|(e.altKey?4:0)|(e.shiftKey?8:0)|
    (e.isComposing?16:0)|(e.defaultPrevented?32:0)
  const live=sim.running&&!loading&&!failed
  const target=e.target as HTMLElement|null
  const plane=byId('plane')
  const targetBlocked=!!target&&(target===plane||plane.contains(target)||target.isContentEditable||
    /^(?:INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
  const runBtn=button('run')
  const context=(palette.open?1:0)|(dialog.open?2:0)|(guide.open?4:0)|(miniOpen?8:0)|
    (controlsOpen?16:0)|(drawer?32:0)|(document.body.classList.contains('expanded')?64:0)|
    (live?128:0)|(sim.paused?256:0)|(runBtn.disabled?512:0)|(runBtn.hidden?1024:0)|
    (button('fold').hidden?2048:0)|(targetBlocked?4096:0)
  const routed=JSON.parse(pages.route_shortcut(e.key,modifiers,context)) as {action:string,preventDefault:boolean}
  if(routed.preventDefault)e.preventDefault()
  const routedAction=routed.action
  if(routedAction==='open-palette')openPalette()
  else if(routedAction==='close-palette')palette.close()
  else if(routedAction==='close-guide')guide.close()
  else if(routedAction==='close-mini')setMini(false)
  else if(routedAction==='close-controls')showControls(false)
  else if(routedAction==='close-drawer')showDrawer()
  else if(routedAction==='collapse-expanded')expand(false)
  else if(routedAction==='toggle-soft-keyboard'){
    if(live&&!sim.paused)sim.toggleSoftKeyboard()
  }else if(routedAction==='run-tests')button('run').click()
  else if(routedAction==='show-guide')showGuide()
  else if(routedAction==='rotate')button('rotate').click()
  else if(routedAction==='fold')button('fold').click()
  else if(routedAction==='fold-unavailable')notice('Select a foldable device first.')
  else if(routedAction==='toggle-controls')showControls(!controlsOpen)
  else if(routedAction==='toggle-layout-bounds'){
    if(live){
      sim.setLayoutBounds(!sim.layoutBounds)
      notice(sim.layoutBounds?'Layout bounds shown':'Layout bounds hidden')
    }
  }
})
function drawLibrary() {
  function row(item:Entry) {
    const source=item.source
    const local=source instanceof File
    const android=/\.apk$/i.test(local?source.name:source.file)
    const holder=tag('div',undefined,'app-row')
    const b=tag('button',undefined,'app'), tile=tag('span',undefined,'tile '+(local?'':source.color))
    const name=tag('span',undefined,'name')
    b.setAttribute('aria-pressed',String(item===current))
    const os=android?'Android':'iOS'
    name.append(tag('strong',item.title),tag('span',local?source.name:os))
    if(item.icon?.startsWith('data:image/png;base64,')) {
      const image=tag('img')
      image.alt=''
      image.src=item.icon
      tile.append(image)
    } else tile.append(icon(local?'FileArchive':source.icon))
    b.append(tile,name)
    if(!local)b.append(icon(android?'Android':'Apple'))
    b.title=(local?source.name:item.title)+' · '+os
    b.onclick=()=>{
      showDrawer()
      if(item!==current||!sim.running)void launch(item)
      else if(sim.paused)sim.pause(false)
    }
    holder.append(b)
    if(local){
      const remove=tag('button',undefined,'square small')
      titled(remove,'Close '+item.title)
      remove.append(icon('X'))
      remove.onclick=()=>{
        const i=files.indexOf(item)
        if(i<0)return
        files.splice(i,1)
        editor.forget(item.key)
        if(item===current)void launch(files[0]??samples[0])
        else drawLibrary()
      }
      holder.append(remove)
    }
    return holder
  }
  byId('examples').replaceChildren(...samples.map(row))
  byId('count').textContent=String(samples.length)
  byId('local').hidden=!files.length
  byId('local').querySelector('.rows')!.replaceChildren(...files.map(row))
}

function problem(text:string) {
  failed=true
  editor.cancel()
  byId('failure').textContent=pages.format_failure(text)
  logEvent('console',{level:'error',message:text})
  if(sim.session)pendingSave=sim.stop().catch(e=>notice(message(e)))
  sync()
}
async function launch(item:Entry) {
  loading?.abort()
  if(dialog.open)dialog.close('cancel')
  const job=loading=new AbortController()
  current=item
  failed=false
  editor.select(item.key,item.source instanceof File?'# Add steps with + under On screen':item.source.test)
  filter.value=''
  previousScan=''
  byId('toast').hidden=true
  byId('opening').textContent=pages.format_opening(item.title)
  items.replaceChildren()
  drawLibrary()
  sync()
  try {
    if(sim.session || sim.app)pendingSave=sim.stop()
    await pendingSave
    job.signal.throwIfAborted()
    if(item.source instanceof File){
      logEvent('network',{method:'OPEN',url:item.source.name,status:200,source:'local file'})
    }else{
      logEvent('network',{method:'GET',url:'./examples/'+item.source.file,status:200,source:'bundled example'})
    }
    const app=await sim.run(item.source,job.signal)
    job.signal.throwIfAborted()
    if(item.source instanceof File){
      item.title=app.title||item.title
      item.icon=app.icon
      drawLibrary()
    }
    logEvent('console',{level:'info',message:'Launched '+current.title+' · '+(sim.device.os==='ios'?'iOS':'Android')})
    if(tab==='data')void showData()
    if(tab==='info')renderAppInfo()
  } catch(e){
    if(!job.signal.aborted)problem(message(e))
  } finally {
    if(loading===job) {
      loading=undefined
      sync()
    }
  }
}
button('retry').onclick=()=>void launch(current)
button('sample').onclick=()=>void launch(samples[0])
function importBuild(selected:File) {
  showDrawer()
  const check=inspectBuildFile(selected)
  if(!check.ok)return notice(check.error??'Unsupported build.')
  const item={key:crypto.randomUUID(),source:selected,title:selected.name.replace(/(?:\.app)?\.(?:apk|ipa|zip)$/i,'')}
  files.unshift(item)
  void launch(item)
}
button('add').onclick=button('another').onclick=button('choose').onclick=()=>file.click()
file.onchange=()=>{
  const build=file.files?.[0]
  file.value=''
  if(build)importBuild(build)
}
let dragging=0, dropTimer=0
const drop=byId('drop')
function setDropCard(selected?:File|null) {
  const preflight=byId('drop-preflight')
  if(!selected){
    preflight.hidden=true
    drop.dataset.state='idle'
    return
  }
  const check=inspectBuildFile(selected)
  preflight.hidden=false
  const platform=byId('drop-platform')
  platform.textContent=check.platformLabel
  platform.dataset.platform=check.platform??'unknown'
  byId('drop-file').textContent=check.name
  byId('drop-size').textContent=check.humanSize
  const status=byId('drop-status')
  status.textContent=check.ok
    ?check.formatLabel+' · '+check.humanSize+' of '+check.limitLabel+' limit'
    :check.error??'Unsupported build.'
  drop.dataset.state=check.ok?'valid':'invalid'
}
function fileFromDropEvent(e:DragEvent):File|null {
  try{
    const item=e.dataTransfer?.items?.[0]
    if(item?.kind==='file'&&typeof item.getAsFile==='function')return item.getAsFile()
  }catch{}
  return null
}
function clearDrag(){dragging=0;clearTimeout(dropTimer);drop.hidden=true;setDropCard(null)}
window.addEventListener('dragenter',e=>{
  if(e.dataTransfer?.types.includes('Files')){
    e.preventDefault();dragging++;drop.hidden=false
    setDropCard(fileFromDropEvent(e))
  }
})
window.addEventListener('dragover',e=>{
  if(e.dataTransfer?.types.includes('Files')){
    e.preventDefault()
    const candidate=fileFromDropEvent(e)
    if(candidate)setDropCard(candidate)
  }
})
window.addEventListener('dragleave',()=>{if(--dragging<=0)clearDrag()})
window.addEventListener('drop',e=>{
  e.preventDefault()
  const list=e.dataTransfer?.files
  if(list?.length===1){
    const check=inspectBuildFile(list[0])
    if(!check.ok){
      dragging=0
      clearTimeout(dropTimer)
      drop.hidden=false
      setDropCard(list[0])
      notice(check.error??'Unsupported build.')
      if(guide.open)guide.close()
      dropTimer=window.setTimeout(clearDrag,2600)
      return
    }
  }
  clearDrag()
  if(!list?.length)return
  if(list.length!==1)return notice('Open one build at a time.')
  if(guide.open)guide.close()
  importBuild(list[0])
})
window.addEventListener('blur',clearDrag)

device.onchange=()=>{
  const model=models.find(m=>m.id===device.value&&m.os===sim.device.os)
  if(!model)return
  editor.cancel()
  sim.choose(model)
}
function sync(){
  const live=sim.running&&!loading&&!failed
  const {os,inner}=sim.device
  document.body.dataset.state=pages.activity_state(live,failed,sim.paused)
  byId('loading').hidden=!loading||failed
  byId('issue').hidden=!failed
  byId('shell').hidden=!live
  byId('resume').hidden=!live||!sim.paused
  byId('app-name').textContent=current.title
  byId('size').textContent=pages.format_display_size(sim.display.px,sim.display.py,live)
  if(device.dataset.os!==os){
    device.dataset.os=os
    device.replaceChildren(...models.filter(d=>d.os===os).map(d=>new Option(d.name,d.id)))
  }
  device.value=sim.device.id
  device.disabled=!!loading
  button('back').hidden=os!=='android'
  button('fold').hidden=!inner
  const controls:[string,boolean,string,string][]=[
    ['appearance',sim.dark,'Use dark app appearance','Use light app appearance'],
    ['sound',!sim.muted,'Unmute app','Mute app'],
    ['pause',sim.paused,'Pause app','Resume app'],
    ['fold',sim.unfolded,'Unfold device','Fold device'],
  ]
  for(const [id,value,on,off] of controls) {
    const b=button(id)
    titled(b,value?off:on)
    b.setAttribute('aria-pressed',String(value))
  }
  for(const b of nodes<HTMLButtonElement>('.dock button'))b.disabled=b.id==='controls-toggle'?false:(!live || (sim.paused&&b.id==='back'))
  syncControls()
  button('rescan').disabled=!live
  button('refresh-info').disabled=!live
  button('clear-data').disabled=button('refresh-data').disabled=
    button('export-data').disabled=button('import-data').disabled=!live
  button('quick-rotate').disabled=button('quick-appearance').disabled=!live
  button('quick-bounds').disabled=button('quick-safe-grid').disabled=!live
  button('quick-rotate').setAttribute('aria-pressed',String(sim.rotated))
  button('quick-appearance').setAttribute('aria-pressed',String(sim.dark))
  button('quick-bounds').setAttribute('aria-pressed',String(sim.layoutBounds))
  button('quick-safe-grid').setAttribute('aria-pressed',String(safeGrid))
  renderSafeArea()
  if(tab==='info')renderAppInfo()
  byId('live').hidden=!live||sim.paused
  if(!live)items.replaceChildren()
  editor.sync()
  clearTimeout(refreshTimer)
  if(live)refreshTimer=window.setTimeout(()=>scan(false),85)
}

function selectTab(name:string) {
  const panels=JSON.parse(pages.tab_panels(name)) as {
    name:string,tests:boolean,elements:boolean,data:boolean,info:boolean,
    filter:boolean,view:string,
  }
  tab=panels.name
  for(const item of nodes<HTMLButtonElement>('[data-tab]'))item.setAttribute('aria-pressed',String(item.dataset.tab===panels.name))
  byId('tests').hidden=!panels.tests
  byId('elements').hidden=!panels.elements
  byId('data').hidden=!panels.data
  byId('info').hidden=!panels.info
  byId('tools').dataset.view=panels.view
  document.querySelector<HTMLElement>('.filter')!.hidden=!panels.filter
  document.querySelector<HTMLElement>('.tool-body')!.scrollTop=0
  sim.highlight()
  if(panels.name==='data')void showData()
  else if(panels.name==='info')renderAppInfo()
  else scan(true)
}
for(const b of nodes<HTMLButtonElement>('[data-tab]'))b.onclick=()=>selectTab(b.dataset.tab!)

function scan(force:boolean) {
  if(!sim.running||failed||loading||tab==='data'||tab==='info'||document.hidden)return
  // Don't replace a target while a pointer is down. Hovering an inspector
  // row must not freeze the list when the guest changes screens.
  if(!force&&items.querySelector('button:active'))return
  const {px,py}=sim.display
  let inspection
  try{inspection=sim.inspect()}catch{items.replaceChildren(tag('p','Inspection is unavailable for this screen.','hint'));return}
  if(sim.layoutBounds)sim.renderLayoutBounds(inspection.controls)
  const controls=inspection.controls.filter(c=>c.label?.trim()&&c.width>0&&c.height>0&&c.x<px&&c.y<py&&c.x+c.width>0&&c.y+c.height>0)
  const labels=new Set(controls.map(c=>c.label))
  const texts=[...new Set(inspection.text)].filter(s=>s?.trim()&&!labels.has(s))
  const query=tab==='inspect'?filter.value.trim().toLowerCase():''
  const match=(s:string)=>s.toLowerCase().includes(query)
  const list=controls.filter(c=>match(c.label)).slice(0,120)
  const visible=texts.filter(match).slice(0,100)
  const fingerprint=JSON.stringify([list,visible])
  if(!force&&fingerprint===previousScan)return
  previousScan=fingerprint
  const focused=items.querySelector<HTMLButtonElement>('button:focus-visible')?.title
  sim.highlight()
  const fragment=document.createDocumentFragment()
  function add(label:string,control?:Control){
    const container=tag('div',undefined,'control')
    const name=tag('span',undefined,'name')
    name.append(tag('strong',label))
    const role=control?.role?.split('.').at(-1) || (control?'Control':'Text')
    name.append(tag('span',control?.disabled?role+' · Disabled':role))
    const el=control?tag('button'):tag('div')
    el.className='element'
    el.title=label
    el.append(icon(control?'MousePointerClick':'Eye'),name)
    const use=control&&!control.disabled
    if(el instanceof HTMLButtonElement && control){
      el.disabled=!!control.disabled
      el.onpointerenter=el.onfocus=()=>sim.highlight(control)
      el.onpointerleave=el.onblur=()=>sim.highlight()
      el.onclick=async()=>{
        editor.cancel()
        sim.highlight()
        if(small.matches)showDrawer()
        try{
          const current=sim.inspect().controls.find(c=>!c.disabled&&c.label===label&&
            c.x===control.x&&c.y===control.y&&c.width===control.width&&c.height===control.height)
          if(current)await sim.tap(current)
          else notice('The screen changed. Choose a control again.')
          scan(true)
        }catch(e){notice(message(e))}
      }
    }
    const insert=tag('button',undefined,'square small')
    titled(insert,'Add '+(use?'tap':'expect')+' step for '+label.slice(0,100))
    insert.append(icon('Plus'))
    insert.onclick=()=>{
      selectTab('tests')
      editor.insert(use?stepFor(control,controls,px,py):'expect '+JSON.stringify(label))
    }
    container.append(el,insert)
    fragment.append(container)
  }
  for(const control of list)add(control.label,control)
  for(const label of visible)add(label)
  if(!list.length&&!visible.length)fragment.append(tag('p',query?'No matches on this screen.':'This screen has no readable controls or text yet.','hint'))
  items.replaceChildren(fragment)
  if(focused){
    const target=Array.from(items.querySelectorAll('button')).find(el=>el.title===focused)??button('rescan')
    target.focus({preventScroll:true})
  }
}
filter.oninput=()=>scan(true)
button('rescan').onclick=()=>scan(true)
window.setInterval(()=>{
  if(sim.running&&!sim.paused&&!document.hidden){
    if(sim.layoutBounds)sim.renderLayoutBounds()
    if(!byId('tools').inert&&(!small.matches||drawer==='tools')&&!document.body.classList.contains('expanded'))scan(false)
  }
},900)

function entry(key:string,value:string) {
  const row=tag('div')
  row.append(tag('dt',key),tag('dd',value))
  return row
}
async function showData(){
  const id=++sequence
  const app=sim.app
  const saved=byId('saved')
  const metadata=byId('metadata')
  metadata.replaceChildren()
  saved.replaceChildren()
  if(!app||!sim.running){saved.append(tag('p','Open a build to inspect its saved data.','hint'));return}
  metadata.append(entry('Bundle',app.bundle),entry('Version',app.version||'Unknown'),
    entry('Platform',sim.device.os==='ios'?'iOS':'Android'))
  saved.append(tag('p','Reading browser storage…','hint'))
  try{
    const {rows,notes}=await inspectStorage(app)
    if(id!==sequence||sim.app!==app)return
    const dl=tag('dl')
    for(const row of rows)dl.append(entry(row.key,row.value))
    saved.replaceChildren(dl,...notes.map(note=>tag('p',note,'hint')))
  }catch{if(id===sequence)saved.replaceChildren(tag('p','Browser storage is unavailable.','hint'))}
}
button('refresh-data').onclick=()=>void showData()
const snapshotFile=byId<HTMLInputElement>('snapshot-file')
button('export-data').onclick=async()=>{
  const app=sim.app
  if(!app)return
  try{
    const snapshot=await sim.exportStorageSnapshot()
    if(app!==sim.app)return
    const url=URL.createObjectURL(new Blob([JSON.stringify(snapshot,null,2)],{type:'application/json'}))
    const slug=(app.bundle||'app').replace(/[^a-z0-9._-]+/gi,'-')
    download(slug+'-snapshot.json',url)
    setTimeout(()=>URL.revokeObjectURL(url),30000)
    const exported=pages.format_snapshot_export(current.title)
    notice(exported)
    logEvent('console',{level:'info',message:exported})
  }catch(e){notice(message(e))}
}
button('import-data').onclick=()=>{if(sim.app)snapshotFile.click()}
snapshotFile.onchange=async()=>{
  const selected=snapshotFile.files?.[0]
  snapshotFile.value=''
  const app=sim.app, item=current
  if(!selected||!app)return
  try{
    if(selected.size>32*1024*1024)throw new Error('State snapshot file is too large.')
    const raw=await selected.text()
    editor.cancel()
    const job=sim.importStorageSnapshot(raw)
    pendingSave=job.then(()=>{},()=>{})
    const res=await job
    notice(pages.format_restored_fields(res.fieldCount,current.title))
    logEvent('console',{level:'info',message:pages.format_imported_snapshot(res.fieldCount)})
    if(current===item)await launch(item)
  }catch(e){
    pendingSave=Promise.resolve()
    notice(pages.format_snapshot_import_failed(message(e)))
  }
}
button('clear-data').onclick=async()=>{
  const app=sim.app
  if(!app||!await ask('Clear app data?','Delete saved state for this build of '+current.title+' in this tab and restart it. Your original file will stay unchanged.','Clear and restart')||app!==sim.app)return
  editor.cancel()
  const item=current
  try{
    pendingSave=sim.clearStorage()
    sync()
    await pendingSave
    logEvent('console',{level:'warn',message:'Cleared saved app data'})
    if(current===item)await launch(item)
  }catch(e){pendingSave=Promise.resolve();if(current===item)problem(message(e))}
}
if(bootQuery.theme){
  const bootTheme=pages.effective_theme(bootQuery.theme,systemColorScheme.matches)
  if(bootTheme)document.documentElement.dataset.theme=bootTheme
}
if(bootQuery.device){
  const requestedModel=models.find(item=>item.id===bootQuery.device)
  if(requestedModel&&sim.device.id!==requestedModel.id){
    if(requestedModel.os!==sim.device.os)sim.setOS(requestedModel.os)
    sim.choose(requestedModel)
  }
}
if(bootQuery.orientation)sim.setOrientation(bootQuery.orientation as 'portrait'|'landscape')
if(bootQuery.inspector===true){
  selectTab(pages.boot_tab(true,bootQuery.tab??''))
  showDrawer(pages.boot_drawer(true,wide.matches))
}else{
  selectTab(pages.boot_tab(false,bootQuery.tab??'tests'))
}
const requested=bootQuery.app
void launch(samples.find(item=>item.key===requested)??samples[0])
