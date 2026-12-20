import { BrowserSimulator, examples, type Sample } from './packages'
import { models } from '../ui/simulator'
import { inspectStorage } from '../ui/inspector'
import { button, byId, download, icon, message, nodes, tag, titled } from './dom'
import { stepFor } from './steps.mjs'
import { testEditor } from './editor'
import type { Control } from '../../web/types'

type Entry={key:string,source:Sample|File,title:string,icon?:string}
const samples:Entry[]=examples.map(item=>({key:item.key,source:item,title:item.label}))
const files:Entry[]=[]
const file=byId<HTMLInputElement>('file'), device=byId<HTMLSelectElement>('device')
const dialog=byId<HTMLDialogElement>('confirm'), guide=byId<HTMLDialogElement>('guide-sheet')
const wide=matchMedia('(min-width: 1041px)'), small=matchMedia('(max-width: 749px)')
const filter=byId<HTMLInputElement>('filter'),items=byId('items')
const active=button('active-app')
let current:Entry=samples[0]
let loading:AbortController|undefined
let tab='tests', drawer='', timer=0, refreshTimer=0, failed=false
let previousScan='', sequence=0, pendingSave:Promise<void>=Promise.resolve()

function notice(text:string) {
  const el=byId('toast')
  el.hidden=false
  el.textContent=text.slice(0,320)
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
  offline:true,notice,error:problem,changed:sync,event:()=>{},
  permission:name=>ask('Simulate permission?',current.title+' requested '+name+'. This only changes the simulated device.','Allow'),
})
const editor=testEditor(sim,action,notice,()=>ask('Restore steps?',
  'Replace the current test with the original steps for this app.','Restore'))

function action(command:string) {
  if(!sim.running)return
  if(command==='rotate'){sim.rotated=!sim.rotated;sim.resize()}
  if(command==='fold'){
    if(!sim.device.inner)throw Error('Select a foldable device first.')
    sim.unfolded=!sim.unfolded;sim.resize()
  }
  if(command==='appearance'){sim.dark=!sim.dark;sim.configure()}
  if(command==='sound'){sim.muted=!sim.muted;sim.syncAudio()}
  if(command==='back'){
    if(sim.device.os!=='android')throw Error('Back requires an Android device.')
    sim.session?.key('Back')
  }
  if(command==='pause')sim.pause(!sim.paused)
  if(command==='restart')sim.restart()
  sync()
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

let opener:HTMLElement|undefined
function showDrawer(which='') {
  if(which&&!drawer && document.activeElement instanceof HTMLElement)opener=document.activeElement
  drawer=which
  document.body.dataset.drawer=drawer
  byId('scrim').hidden=!drawer
  const apps=drawer==='apps', tools=drawer==='tools'
  button('apps-toggle').setAttribute('aria-expanded',String(apps))
  button('tools-toggle').setAttribute('aria-expanded',String(tools))
  byId('preview').inert=!!drawer
  for(const el of nodes<HTMLElement>('header,.mobile'))el.inert=!!drawer
  byId('library').inert=tools
  byId('tools').inert=apps
  for(const el of nodes('[data-drawer]:is(button)'))el.setAttribute('aria-pressed',
    String(el.dataset.drawer===(apps?'apps':tools?'tests':'preview')))
  if(tools)scan(true)
  if(drawer)button(apps?'close-library':'close-tools').focus({preventScroll:true})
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
  showDrawer(b.dataset.drawer==='apps'?'apps':b.dataset.drawer==='tests'?'tools':'')
}
for(const size of [wide,small])size.onchange=()=>showDrawer()
window.addEventListener('keydown',e=>{
  if(e.key!=='Escape'||dialog.open||guide.open)return
  if(drawer)showDrawer()
  else if(document.body.classList.contains('expanded'))expand(false)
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
  byId('failure').textContent=text.slice(0,1024)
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
  byId('opening').textContent='Opening '+item.title+'…'
  items.replaceChildren()
  drawLibrary()
  sync()
  try {
    if(sim.session || sim.app)pendingSave=sim.stop()
    await pendingSave
    job.signal.throwIfAborted()
    const app=await sim.run(item.source,job.signal)
    job.signal.throwIfAborted()
    if(item.source instanceof File){
      item.title=app.title||item.title
      item.icon=app.icon
      drawLibrary()
    }
    if(tab==='data')void showData()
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
  if(!/\.(apk|ipa|zip)$/i.test(selected.name))return notice('Choose an APK, IPA or iOS app ZIP.')
  const item={key:crypto.randomUUID(),source:selected,title:selected.name.replace(/\.(apk|ipa|zip)$/i,'')}
  files.unshift(item)
  void launch(item)
}
button('add').onclick=button('another').onclick=button('choose').onclick=()=>file.click()
file.onchange=()=>{
  const build=file.files?.[0]
  file.value=''
  if(build)importBuild(build)
}
let dragging=0
const drop=byId('drop')
function clearDrag(){dragging=0;drop.hidden=true}
window.addEventListener('dragenter',e=>{
  if(e.dataTransfer?.types.includes('Files')){e.preventDefault();dragging++;drop.hidden=false}
})
window.addEventListener('dragover',e=>{if(e.dataTransfer?.types.includes('Files'))e.preventDefault()})
window.addEventListener('dragleave',()=>{if(--dragging<=0)clearDrag()})
window.addEventListener('drop',e=>{
  e.preventDefault();clearDrag()
  const list=e.dataTransfer?.files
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
  document.body.dataset.state=failed?'error':!live?'starting':sim.paused?'paused':'live'
  byId('loading').hidden=!loading||failed
  byId('issue').hidden=!failed
  byId('shell').hidden=!live
  byId('resume').hidden=!live||!sim.paused
  byId('app-name').textContent=current.title
  byId('size').textContent=live?sim.display.px+' × '+sim.display.py:''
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
  for(const b of nodes<HTMLButtonElement>('.dock button'))b.disabled=!live || (sim.paused&&b.id==='back')
  button('rescan').disabled=!live
  button('clear-data').disabled=button('refresh-data').disabled=!live
  byId('live').hidden=!live||sim.paused
  if(!live)items.replaceChildren()
  editor.sync()
  clearTimeout(refreshTimer)
  if(live)refreshTimer=window.setTimeout(()=>scan(false),85)
}

function selectTab(name:string) {
  tab=name
  for(const item of nodes<HTMLButtonElement>('[data-tab]'))item.setAttribute('aria-pressed',String(item.dataset.tab===name))
  byId('tests').hidden=name!=='tests'
  byId('elements').hidden=name==='data'
  byId('data').hidden=name!=='data'
  byId('tools').dataset.view=name
  document.querySelector<HTMLElement>('.filter')!.hidden=name!=='inspect'
  document.querySelector<HTMLElement>('.tool-body')!.scrollTop=0
  sim.highlight()
  if(name==='data')void showData()
  else scan(true)
}
for(const b of nodes<HTMLButtonElement>('[data-tab]'))b.onclick=()=>selectTab(b.dataset.tab!)

function scan(force:boolean) {
  if(!sim.running||failed||loading||tab==='data'||document.hidden)return
  // Don't replace a target while a pointer is down. Hovering an inspector
  // row must not freeze the list when the guest changes screens.
  if(!force&&items.querySelector('button:active'))return
  const {px,py}=sim.display
  let inspection
  try{inspection=sim.inspect()}catch{items.replaceChildren(tag('p','Inspection is unavailable for this screen.','hint'));return}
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
  if(sim.running&&!sim.paused&&!document.hidden&&!byId('tools').inert&&(!small.matches||drawer==='tools')&&
     !document.body.classList.contains('expanded'))scan(false)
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
button('clear-data').onclick=async()=>{
  const app=sim.app
  if(!app||!await ask('Clear app data?','Delete saved state for this build of '+current.title+' in this tab and restart it. Your original file will stay unchanged.','Clear and restart')||app!==sim.app)return
  editor.cancel()
  const item=current
  try{
    pendingSave=sim.clearStorage()
    sync()
    await pendingSave
    if(current===item)await launch(item)
  }catch(e){pendingSave=Promise.resolve();if(current===item)problem(message(e))}
}
selectTab('tests')
const requested=new URL(location.href).searchParams.get('app')
void launch(samples.find(item=>item.key===requested)??samples[0])
