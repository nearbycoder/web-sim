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
const touch=one('.touch-zone'), marker=one('.feedback'), list=one('#commands'), clipboard=one('#copy')
const modes={
  ios:{image:'iphone',file:'Daylight',platform:'iOS · ARM64',labels:['Switch to Celsius','Alpine Lake, next location']},
  android:{image:'dial',file:'FocusDial',platform:'Android · DEX',labels:['Start','Reset']},
}
let active, player, pending, commands=[], kind, format, pointer, redraw, flash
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

function dispose() {
  active?.abort()
  player?.dispose()
  player=pending=active=pointer=undefined
  cancelAnimationFrame(redraw)
  redraw=0
  marker.hidden=true
  stage.classList.remove('is-ready')
  mount.replaceChildren()
  photo.disabled=reset.disabled=true
  poster.hidden=false
}
function idle(next) {
  dispose()
  kind=next
  const {image,file,platform}=modes[kind]
  choose('sample',kind)
  phone.className='live-device phone '+image
  poster.src='./art/'+image+'.webp'
  poster.alt=file+' example screen'
  one('#engine').textContent=platform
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
      const live=await start(id,frame,{signal,onError:fail,onFrame(){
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
      photo.disabled=reset.disabled=false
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
one('nav a[href="#playground"]').addEventListener('click',()=>run(kind))
trigger.onclick=()=>run(kind)
reset.onclick=()=>{ idle(kind); load() }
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
function setup() {
  const query=new URLSearchParams(location.search)
  const key=query.get('profile')
  profile(Object.hasOwn(profiles,key)?key:'duo')
  format=query.get('format')==='mcp'?'mcp':'cli'
  idle(query.get('app')==='android'?'android':'ios')
  showFormat(format)
  if (location.hash==='#playground') load()
}
window.addEventListener('pagehide',dispose)
window.addEventListener('pageshow',e=>{ if (e.persisted) setup() })
setup()
