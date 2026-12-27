import { PLAYGROUND_DEVICES, resolvePlaygroundDevice, playgroundView, toggleFold, parsePlaygroundQuery, capabilityMatches } from './site-tools.js'

const one = selector => document.querySelector(selector)
const all = selector => [...document.querySelectorAll(selector)]
const nav=one('#nav'), toggle=one('.nav-toggle')
function menu(open) {
  nav.classList.toggle('open',open)
  toggle.setAttribute('aria-expanded',String(open))
  if (open) nav.querySelector('a').focus({preventScroll:true})
}
toggle.addEventListener('click',()=>menu(!nav.classList.contains('open')))
document.addEventListener('click',e=>{ if (!toggle.contains(e.target)) menu(false) })
document.addEventListener('keydown',e=>{
  if (e.key==='Escape' && nav.classList.contains('open')) { menu(false); toggle.focus() }
})
document.addEventListener('focusin',e=>{
  if (!toggle.contains(e.target) && !nav.contains(e.target)) menu(false)
})
const notice = one('.notice')
let noticeTimer
function announce(message) {
  clearTimeout(noticeTimer)
  notice.textContent=message
  noticeTimer=setTimeout(()=>notice.textContent='',2600)
}
async function copy(value) {
  try {
    await navigator.clipboard.writeText(value)
    announce('Copied to clipboard')
  } catch { announce('Select the command and copy it manually.') }
}
for (const button of all('.run button')) {
  button.onclick=()=>copy(button.parentNode.querySelector('code').textContent)
}
function choose(key,value) {
  for (const button of all('button[data-'+key+']'))
    button.setAttribute('aria-pressed',String(button.dataset[key]===value))
}
function updateLink(key,value) {
  const url=new URL(location.href)
  url.searchParams.set(key,value)
  history.replaceState(null,'',url)
}
const profiles={
  iphone:'iPhone 18 Pro · 402 × 874 pt',
  duo:'iPhone Duo · Unfolded · 951 × 669 pt',
  ipad:'iPad Pro 11″ · 834 × 1210 pt',
}
function profile(key) {
  choose('profile',key)
  one('.size-view').dataset.active=key
  one('.size-view figcaption').textContent=profiles[key]
}
for (const button of all('[data-profile]')) {
  button.onclick=()=>{ profile(button.dataset.profile); updateLink('profile',button.dataset.profile) }
}

const stage=one('.stage'), phone=one('#demo-device'), poster=one('#poster'), mount=one('#guest')
const trigger=one('#start-guest'), response=one('#response'), reset=one('#reset'), photo=one('#capture')
const appearanceBtn=one('#demo-appearance'), rotateBtn=one('#demo-rotate')
const foldBtn=one('#demo-fold'), deviceButtons=all('[data-playground-device]')
const touch=one('.touch-zone'), marker=one('.feedback'), list=one('#commands'), clipboard=one('#copy')
const modes={
  ios:{image:'iphone',file:'Daylight',platform:'iOS · ARM64',labels:['Switch to Celsius','Alpine Lake, next location']},
  android:{image:'dial',file:'FocusDial',platform:'Android · DEX',labels:['Start','Reset']},
}
let active, player, pending, commands=[], kind, format, pointer, redraw, flash, dark=false, rotated=false
let deviceKey='iphone', folded=false

function currentView() {
  return playgroundView(deviceKey,{folded,rotated,dark})
}
function refreshDeviceChrome() {
  const view=currentView()
  choose('playground-device',deviceKey)
  phone.className=view.frameClass
  one('#engine').textContent=view.engineLabel
  if (foldBtn) {
    foldBtn.hidden=!view.showFold
    foldBtn.setAttribute('aria-pressed',String(view.folded))
    foldBtn.setAttribute('aria-label',view.foldButtonLabel+' iPhone Duo')
    const label=foldBtn.querySelector('span')
    if (label) label.textContent=view.foldButtonLabel
  }
}
function syncPoster() {
  const view=currentView()
  if (!player) {
    poster.src=view.posterSrc
    poster.alt=view.posterAlt
  }
}
const respond=value=>{ response.textContent=value }
function describe() {
  const words=player.inspect().text
  const line=words.slice(0,kind==='ios'?4:5).join(' · ')
  return line.length>160 ? line.slice(0,158)+'…' : line
}
function options() {
  if (!player) return modes[kind].labels
  const labels=player.inspect().controls.filter(item=>!item.disabled).map(item=>item.label)
  const matchers = kind==='ios' ? [/^Switch to /,/next location$/] : [/^(Start|Pause|Resume)$/, /^Reset$/]
  return matchers.map((pattern,i)=>labels.find(value=>pattern.test(value))||modes[kind].labels[i])
}
function refresh() {
  const actions=[...options(),null]
  const rows=actions.map(label=>{
    const name=label?'tap':'inspect'
    const text=format==='cli' ? 'web-sim '+name : 'sim_'+name
    const argument=format==='cli' ? label?' --label '+JSON.stringify(label):'' :
      ' '+JSON.stringify(label ? {label}:{})
    return {text,argument,label}
  })
  rows.forEach(({text,argument,label},i)=>{
    if (commands[i]===text+argument) return
    let b=list.children[i]
    if (!b) {
      b=document.createElement('button')
      b.type='button'
      b.className='action'
      const prompt=document.createElement('span')
      prompt.className='prompt'
      prompt.setAttribute('aria-hidden','true')
      const code=document.createElement('span')
      code.translate=false
      const name=document.createElement('strong'), arg=document.createElement('span')
      arg.className='arg'
      code.append(name,arg)
      b.append(prompt,code,one('#run-icon').content.cloneNode(true))
      list.append(b)
    }
    b.querySelector('.prompt').textContent=format==='cli'?'$':'›'
    b.querySelector('strong').textContent=text
    b.querySelector('.arg').textContent=argument
    b.setAttribute('aria-label',label?'Tap '+label:'Inspect the app')
    b.onclick=()=>execute(label)
  })
  commands=rows.map(r=>r.text+r.argument)
}
function showFormat(value) {
  format=value
  choose('format',format)
  refresh()
}
for (const b of all('[data-format]')) b.onclick=()=>{
  showFormat(b.dataset.format)
  updateLink('format',format)
}
clipboard.onclick=()=>copy(commands.join('\n'))

function syncDemoControls() {
  appearanceBtn.setAttribute('aria-pressed',String(dark))
  const appLabel=dark?'Switch app to light mode':'Switch app to dark mode'
  appearanceBtn.setAttribute('aria-label',appLabel)
  appearanceBtn.title=appLabel
  rotateBtn.setAttribute('aria-pressed',String(rotated))
  const rotLabel=rotated?'Rotate to portrait':'Rotate to landscape'
  rotateBtn.setAttribute('aria-label',rotLabel)
  rotateBtn.title=rotLabel
  refreshDeviceChrome()
}
function dispose() {
  active?.abort()
  player?.dispose()
  player=pending=active=pointer=undefined
  cancelAnimationFrame(redraw)
  redraw=0
  rotated=false
  marker.hidden=true
  stage.classList.remove('is-ready')
  mount.replaceChildren()
  photo.disabled=reset.disabled=rotateBtn.disabled=true
  poster.hidden=false
  syncDemoControls()
}
function idle(next) {
  dispose()
  kind=next
  const {file}=modes[kind]
  if (PLAYGROUND_DEVICES[deviceKey]?.sample!==kind) {
    deviceKey=kind==='android'?'pixel':'iphone'
    folded=false
  }
  choose('sample',kind)
  syncDemoControls()
  syncPoster()
  trigger.hidden=trigger.disabled=false
  trigger.querySelector('span').textContent='Run demo'
  respond(kind==='ios'?'Run Daylight to change the forecast.':'Run Focus Dial to set the timer.')
  refresh()
}
function load() {
  if (player) return Promise.resolve(player)
  if (pending) return pending
  const controller=active=new AbortController(), {signal}=controller
  const id=kind, name=modes[id].file
  const frame=document.createElement('div')
  mount.replaceChildren(frame)
  trigger.disabled=true
  trigger.querySelector('span').textContent='Starting…'
  respond('Loading '+name+' in your browser…')
  function fail() {
    if (signal.aborted) return
    idle(id)
    trigger.querySelector('span').textContent='Try again'
    respond('Unable to start the example. Retry in a current Chromium browser or download the desktop version.')
  }
  const timer=setTimeout(fail,40000)
  pending=(async()=>{
    try {
      const [{start}]=await Promise.all([import('./guest/player.js'),document.fonts.load('500 16px Inter')])
      if (signal.aborted) return
      const live=await start(id,frame,{signal,dark,rotated:false,onError:fail,onFrame(){
        if (!player || signal.aborted || redraw) return
        redraw=requestAnimationFrame(()=>{
          redraw=0
          if (player && !signal.aborted) refresh()
        })
      }})
      if (signal.aborted) { live.dispose(); return }
      player=live
      stage.classList.add('is-ready')
      poster.hidden=trigger.hidden=true
      photo.disabled=reset.disabled=rotateBtn.disabled=false
      syncDemoControls()
      refresh()
      respond(id==='ios'?'Running. Tap the location or °F to change the forecast.':'Running. Drag the dial to set a duration, then press Start.')
      return live
    } catch { fail() }
    finally {
      clearTimeout(timer)
      if (active===controller) pending=undefined
    }
  })()
  return pending
}
function run(next) {
  if (PLAYGROUND_DEVICES[deviceKey]?.sample!==next) {
    deviceKey=next==='android'?'pixel':'iphone'
    folded=false
    refreshDeviceChrome()
    syncPoster()
    updateLink('device',deviceKey)
  }
  if (kind!==next) idle(next)
  updateLink('app',next)
  return load()
}
for (const link of all('[data-try]')) link.onclick=e=>{
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
  e.preventDefault()
  run(link.dataset.try)
  location.hash='playground'
}
for (const button of all('[data-sample]')) button.onclick=()=>{ run(button.dataset.sample) }
for (const button of deviceButtons) button.onclick=()=>{
  const key=resolvePlaygroundDevice(button.dataset.playgroundDevice)
  const info=PLAYGROUND_DEVICES[key]
  deviceKey=key
  if (!info.foldable) folded=false
  updateLink('device',deviceKey)
  if (info.foldable) updateLink('fold',folded?'folded':'unfolded')
  else {
    const url=new URL(location.href)
    url.searchParams.delete('fold')
    history.replaceState(null,'',url)
  }
  refreshDeviceChrome()
  syncPoster()
  if (kind!==info.sample) {
    run(info.sample)
  } else {
    refresh()
    respond('Previewing on '+info.fullLabel+(info.foldable?(folded?' (folded)':''):'')+'.')
  }
}
if (foldBtn) foldBtn.onclick=()=>{
  if (deviceKey!=='duo') return
  folded=toggleFold(folded)
  updateLink('fold',folded?'folded':'unfolded')
  refreshDeviceChrome()
  if (!player) syncPoster()
  respond(folded?'iPhone Duo folded. Choose Unfold to open it again.':'iPhone Duo unfolded.')
}
one('nav a[href="#playground"]').addEventListener('click',()=>run(kind))
trigger.onclick=()=>run(kind)
reset.onclick=()=>{ idle(kind); load() }
appearanceBtn.onclick=()=>{
  dark=!dark
  syncDemoControls()
  if (player) {
    player.setDark(dark)
    respond(dark?'Switched app to dark appearance.':'Switched app to light appearance.')
  } else {
    respond(dark?'Dark appearance selected. Choose Run demo to start.':'Light appearance selected. Choose Run demo to start.')
  }
}
rotateBtn.onclick=()=>{
  if (!player) return
  rotated=!rotated
  player.setRotated(rotated)
  syncDemoControls()
  respond(rotated?'Rotated to landscape.':'Rotated to portrait.')
}
photo.onclick=()=>{
  const frame=player?.capture()
  if (!frame) return
  const file=modes[kind].file+'.png'
  frame.toBlob(data=>{
    if (!data) { announce('Could not save this frame.'); return }
    const link=document.createElement('a')
    link.href=URL.createObjectURL(data)
    link.download=file
    link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),30000)
  })
}
function pulse(x,y) {
  marker.hidden=true
  clearTimeout(flash)
  marker.style.left=(100*x)+'%'
  marker.style.top=(100*y)+'%'
  requestAnimationFrame(()=>{ marker.hidden=false })
  flash=setTimeout(()=>{ marker.hidden=true },460)
}
async function execute(label) {
  const live=await load()
  if (!live || live!==player) return
  if (!label) return respond(describe())
  const control=live.inspect().controls.find(item=>item.label===label && !item.disabled)
  if (!control) { refresh(); respond('That control changed. Try the updated command.'); return }
  const point={x:control.x+control.width/2,y:control.y+control.height/2}
  pulse(point.x/live.width,point.y/live.height)
  live.touch('down',point)
  live.touch('up',point)
  respond('Tapped “'+label+'”')
}
function point(e,live) {
  const box=touch.getBoundingClientRect()
  return {x:(e.clientX-box.left)*live.width/box.width,y:(e.clientY-box.top)*live.height/box.height}
}
touch.onpointerdown=e=>{
  if (!player||pointer!==undefined||e.button!==0) return
  pointer=e.pointerId
  touch.setPointerCapture(pointer)
  const p=point(e,player)
  pulse(p.x/player.width,p.y/player.height)
  player.touch('down',p)
}
touch.onpointermove=e=>{
  if (e.pointerId===pointer && player) player.touch('move',point(e,player))
}
touch.onpointerup=touch.onpointercancel=touch.onlostpointercapture=e=>{
  if (e.pointerId!==pointer||!player) return
  pointer=undefined
  player.touch(e.type==='pointerup'?'up':'cancel',point(e,player))
}
const capabilityRows=all('[data-capability]')
const capabilitySearch=one('#capability-search')
const capabilityStatus=one('#capability-status')
const capabilityEmpty=one('#capability-empty')
let capabilityFilter='all'
function capabilityItem(row) {
  const cells=[...row.querySelectorAll('td')]
  return {
    name:row.querySelector('th')?.textContent?.trim()??'',
    category:row.dataset.category??'',
    ios:row.dataset.ios==='true',
    android:row.dataset.android==='true',
    tags:(row.dataset.tags??'').split(/\s+/).filter(Boolean),
    summary:[cells[1]?.textContent,cells[4]?.textContent].filter(Boolean).join(' '),
    coverage:[cells[2]?.textContent,cells[3]?.textContent].filter(Boolean).join(' '),
  }
}
function applyCapabilities() {
  if (!capabilityRows.length) return
  let shown=0
  for (const row of capabilityRows) {
    const match=capabilityMatches(capabilityItem(row),{query:capabilitySearch?.value??'',filter:capabilityFilter})
    row.hidden=!match
    if (match) shown++
  }
  if (capabilityStatus) capabilityStatus.textContent='Showing '+shown+' of '+capabilityRows.length+' capabilities'
  if (capabilityEmpty) capabilityEmpty.hidden=shown>0
}
if (capabilitySearch) capabilitySearch.addEventListener('input',applyCapabilities)
for (const button of all('[data-cap-filter]')) button.onclick=()=>{
  capabilityFilter=button.dataset.capFilter
  choose('cap-filter',capabilityFilter)
  applyCapabilities()
}
applyCapabilities()

function setup() {
  const query=parsePlaygroundQuery(location.search)
  profile(query.profile??'duo')
  format=query.format
  deviceKey=resolvePlaygroundDevice(query.device)
  folded=!!PLAYGROUND_DEVICES[deviceKey].foldable && !!query.folded
  idle(PLAYGROUND_DEVICES[deviceKey].sample)
  showFormat(format)
  if (location.hash==='#playground') load()
}
window.addEventListener('pagehide',dispose)
window.addEventListener('pageshow',e=>{ if (e.persisted) setup() })
setup()
