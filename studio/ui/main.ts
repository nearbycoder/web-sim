import './style.css'
import { createEditor } from './editor'
import { parseDiagnostics } from './diagnostics.mjs'
import { Preview, models } from './preview'
import { library, fileName, glyph } from './library'
import { createPanels } from './panels'
import { agentAccess } from './agent'
import { sdkView } from './emulator'
import { $, btn, click, setup, el, icon, button, tool, changeIcon, menu, open, close, ask, notice, alertError, message,
  option, detail, dialog, prettySize, input, submit } from './view'
import { ApiError, contents, request, template, draft, persist, listWorkspaces, paths, osOf, relative, source, label,
  download, type Workspace, type Tools, type Platform, type Build } from './project'
import makeStudioUiMain from '../../runtime/wasm/studio-ui-main.mjs'

const core=makeStudioUiMain({})
setup()
const platforms:Platform[]=['ios','android']
const model=$<HTMLSelectElement>('model')
const small=matchMedia('(max-width:800px)')
let project:Workspace
let editor:ReturnType<typeof createEditor>
let tools:Tools
let target:Platform='ios'
let pending:AbortController|undefined
let last:Build|undefined
let auto=localStorage.getItem('studio-auto')!=='off'
let error='',progress='',generation=0,saveTimer=0,buildTimer=0
const collapsed=new Set<Platform>()
const preview=new Preview($('stage'),$('shell'),$('mount'),$('plane'),{
  event:(kind,data)=>panels.event(kind,data),
  notice:text=>{notice(text);panels.log(text)},
  error:text=>{error=text;panels.log(text,'error');panels.show('log');refresh()},
  changed:()=>{refresh();panels.schedule()},
  permission:name=>ask('Allow '+name+'?',project.app.name+' requested this permission in the Web Sim preview.','Allow'),
})
const workspace=()=>project
const getTarget=()=>target
const panels=createPanels({workspace,preview,go:(path,line,column)=>{
  focus(path)
  editor.goto(line,column)
},deploy:()=>lib.deploy()})
const sdk=sdkView({
  log:panels.log,ready:grant=>{panels.installed(grant);refresh()},
  closed:()=>{panels.detach(true);panels.log('Temporary Android emulator stopped.','muted');refresh()},
  changed:refresh,
})
const lib=library({current:workspace,openProject,save:flush,target:getTarget,last:()=>last,
  selectFile:path=>focus(path,false),change:edited,rebuild:()=>build(target,false),deployed:panels.installed,log:panels.log,
  canBundle:()=>tools.sandbox&&tools.android.bundle,building:()=>!!pending,
  hasEmulator:sdk.active,emulate:async build=>{
    agent.close()
    cancel()
    await preview.stop()
    if(last!==build)throw new Error('Rebuild the Android app before installing it.')
    sdk.install(build)
    if(small.matches)page('preview')
  },
})
const agent=agentAccess({workspace,target:getTarget,preview,events:panels.recent,
  async run(os){
    const built=await build(os)
    return {platform:os,format:built.format,bytes:built.size,elapsed:built.elapsed,sha256:built.hash,running:preview.running}
  },
  async write(path,text){
    project[osOf(path)]![relative(path)]=text
    if(project.focus===path)editor.open(path,text)
    edited(osOf(path))
    await flush()
  },
})

// Serialize per-tab writes. Persist checks the previous version in the same
// IndexedDB transaction to avoid clobbering a newer save from another tab.
let dirty=0,written=0,writing:Promise<void>|undefined,switching=false
function saved(text:string,failed=false){
  $('save').querySelector('span')!.textContent=text
  $('save').classList.toggle('error',failed)
}
async function flush(){
  clearTimeout(saveTimer)
  if(writing)return writing
  if(dirty===written)return
  const work=async()=>{
    while(written<dirty){
      const revision=dirty
      await persist(project)
      written=revision
    }
    saved('Saved locally')
  }
  writing=work()
  try{await writing}catch(e){saved('Save failed',true);throw e}finally{writing=undefined}
}
function saveSoon(){
  dirty++
  saved('Saving…')
  clearTimeout(saveTimer)
  saveTimer=window.setTimeout(()=>void flush().catch(alertError),220)
}
function cancel(){
  clearTimeout(buildTimer)
  pending?.abort()
  pending=undefined
  progress=''
}
function edited(os:Platform=target){
  saveSoon()
  if(os==='android')panels.detach(true)
  panels.clearPlatform(os)
  if(os!==target)return
  editor.diagnostics([])
  cancel()
  last=undefined
  error=''
  refresh()
  if(project.trusted&&auto&&!sdk.active())buildTimer=window.setTimeout(()=>void launch(),1100)
}
function makeEditor(){
  editor?.dispose()
  editor=createEditor($('editor'),{
    change:text=>{project[osOf(project.focus)]![relative(project.focus)]=text;edited()},
    cursor:(line,column)=>$('cursor').textContent='Ln '+line+'   Col '+column,
    run:()=>void launch(),
    save:()=>void flush().then(()=>notice('Saved in this browser.')).catch(alertError),
    breakpoint:(line,enabled)=>{
      const file=project.focus
      if(!core.valid_breakpoint_path(file)){
        queueMicrotask(()=>editor.breakpoints([]))
        notice('Source breakpoints require a Java or Kotlin file and an Android device.')
        return
      }
      const points=core.breakpoint_toggle((project.breakpoints[file]||[]).join(','),line,enabled)
      project.breakpoints[file]=points?points.split(',').map(Number):[]
      saveSoon();panels.breakpointsChanged()
    }
  })
}
function page(name:'files'|'code'|'preview'){
  document.body.dataset.page=name
  const buttonId=core.mobile_button_id(name)
  for(const item of $('mobile').querySelectorAll('button'))item.classList.toggle('active',item.id.toLowerCase()===buttonId)
}
function displayFiles(){
  const tree=$('tree'),tabs=$('tabs')
  const scroll=tree.scrollTop
  tree.replaceChildren()
  tabs.replaceChildren()
  for(const os of platforms){
    btn(os).disabled=!project[os]
    btn(os).ariaPressed=String(os===target)
    if(!project[os])continue
    const shut=collapsed.has(os)
    const head=button(label(os),()=>{
      if(shut)collapsed.delete(os);else collapsed.add(os)
      displayFiles()
    },shut?'Folder':'FolderOpen','group')
    head.prepend(icon(shut?'ChevronRight':'ChevronDown'))
    head.ariaExpanded=String(!shut)
    tree.append(head)
    if(shut)continue
    for(const path of paths(project,os)){
      const file=button('',()=>focus(path),undefined,'file')
      file.title=path
      file.ariaLabel=path
      const fileLabel=el('span','file-label',fileName(path))
      const dirLabel=core.file_dir_label(path)
      if(dirLabel)fileLabel.append(el('small','',dirLabel))
      file.append(glyph(path),fileLabel)
      file.classList.toggle('active',path===project.focus)
      file.oncontextmenu=e=>{e.preventDefault();lib.fileActions(file,path)}
      tree.append(file)
    }
  }
  tree.scrollTop=scroll
  for(const path of project.open){
    const tab=el('div','tab'+(project.focus===path?' active':''))
    const title=button('',()=>focus(path))
    title.title=path
    title.append(glyph(path),el('span','',fileName(path)))
    title.ariaLabel='Open '+path
    title.oncontextmenu=e=>{e.preventDefault();lib.fileActions(title,path)}
    tab.append(title)
    if(project.open.length>1)tab.append(tool('Close '+fileName(path),'X',()=>{
      const nextFocus=core.tab_close_focus(project.open.join('\0'),project.focus,path)
      const index=project.open.indexOf(path)
      project.open.splice(index,1)
      if(project.focus===path)focus(nextFocus)
      else {displayFiles();saveSoon()}
    }))
    tabs.append(tab)
  }
  tabs.querySelector('.active')?.scrollIntoView({block:'nearest',inline:'nearest'})
  const crumb=$('breadcrumb')
  crumb.replaceChildren()
  for(const s of [project.app.name,label(target),...relative(project.focus).split('/')]){
    if(crumb.childElementCount)crumb.append(icon('ChevronRight'))
    crumb.append(el('span','',s))
  }
  $('language').textContent=core.language_for_path(project.focus)
}
function focus(path:string,runOnSwitch=true){
  const text=source(project,path)
  if(typeof text!=='string')throw new Error('The file is no longer available.')
  const plan=JSON.parse(core.focus_plan(project.open.join('\0'),project.focus,path))
  const next=plan.target as Platform,different=target!==next
  const changed=plan.changed as boolean
  project.focus=path
  if(plan.added)project.open.push(path)
  collapsed.delete(next)
  if(different){
    cancel()
    sdk.end()
    last=undefined;error=''
    target=next
    void preview.stop().catch(alertError)
    preview.setOS(target)
  }
  displayFiles()
  editor.open(path,text)
  editor.diagnostics(panels.forPath(path))
  editor.breakpoints(project.breakpoints[path]||[])
  if(changed)saveSoon()
  page('code')
  refresh()
  if(different&&runOnSwitch&&project.trusted)void launch()
}
function choose(os:Platform,runOnSwitch=true){
  if(!project[os])throw new Error('No '+label(os)+' files in this project.')
  if(target!==os){
    const path=core.choose_path(project.open.join('\0'),paths(project,os).join('\0'),os)
    if(!path)throw new Error('No '+label(os)+' files in this project.')
    focus(path,runOnSwitch)
  }
}
async function openProject(next:Workspace,notes:string[]=[]){
  if(switching)throw new Error('A project is already opening.')
  switching=true
  const main=document.querySelector('main')!
  main.inert=true
  agent.close()
  try{
    if(project)await flush()
    if(!next.updated)await persist(next)
    generation++
    cancel()
    sdk.end()
    await preview.stop()
    if(project)await flush()
    project=next
    localStorage.setItem('studio-project',next.key)
    saved('Saved locally')
    last=undefined;error=''
    target=osOf(next.focus)
    preview.setOS(target)
    $('projectName').textContent=project.app.name
    document.title=core.document_title(project.app.name)
    panels.reset();collapsed.clear()
    makeEditor()
    focus(project.focus,false)
    if(dialog.open)close()
    for(const note of notes)panels.log(note,'warn')
    if(!project.trusted)panels.log('Review imported files before clicking Run. Auto-run is paused.','warn')
    else void launch()
  }finally{main.inert=false;switching=false}
}
function recover(){
  open('Keep your edits','A newer version may exist in another tab. Save a separate copy here, or download your current files before reloading.')
  option('Save as a new project','Keep this tab’s source without overwriting another version.','Copy',async()=>{
    const copy=draft(structuredClone(contents(project)),project.trusted)
    copy.app.name=core.copy_app_name(copy.app.name)
    copy.focus=project.focus
    copy.open=project.open.slice()
    copy.breakpoints=structuredClone(project.breakpoints)
    await persist(copy)
    written=dirty
    await openProject(copy)
  })
  option('Download source backup','Save all files in a local ZIP.','Download',lib.backup)
}
function refresh(){
  if(!project)return
  lib.updateDownload()
  const {device,display,paused,running}=preview
  if(model.dataset.platform!==target){
    model.replaceChildren()
    for(const item of models)if(item.os===target)model.add(new Option(item.name,item.id))
    model.dataset.platform=target
  }
  model.value=device.id
  $('deviceName').textContent=device.name
  $('geometry').textContent=sdk.active()?sdk.resolution():core.device_dimensions(display.width,display.height,target)
  const visible=running&&preview.build?.platform===target
  $('shell').hidden=!visible
  $('empty').hidden=visible
  $('progress').hidden=!visible||(!progress&&!paused)
  $('progress').querySelector('span')!.textContent=progress||'Paused'
  $('progress').querySelector('svg')!.style.display=progress?'':'none'
  const launchable=project.trusted
  $('hint').textContent=core.preview_hint(progress,error,launchable)
  $('reason').textContent=core.preview_reason(progress,error,launchable)
  $('try').hidden=!!pending
  const state=core.preview_state(progress,error,visible,paused,!!preview.build?.external,
    preview.build?.format??'',!!last)
  $('toolStatus').querySelector('span:last-child')!.textContent=
    core.tool_state(progress,sdk.active(),error,!!last,sdk.state(),state)
  $('toolStatus').querySelector('.dot')!.className=
    core.tool_dot_class(error,visible,paused,sdk.ready())
  const run=btn('run')
  run.disabled=sdk.active()&&!sdk.ready()&&!pending
  btn('agent').disabled=sdk.active()
  if(run.dataset.busy!==String(!!pending)){
    run.dataset.busy=String(!!pending)
    run.replaceChildren(icon(pending?'Square':'Play'),core.run_button_label(!!pending))
    run.title=core.run_button_title(!!pending)
  }
  for(const id of ['pause','restart','sound','capture'])btn(id).disabled=!visible
  btn('fold').hidden=!device.inner
  btn('fold').ariaPressed=String(preview.unfolded)
  btn('dark').ariaPressed=String(preview.dark)
  changeIcon('pause',paused?'Play':'Pause',paused?'Resume app':'Pause app')
  changeIcon('sound',preview.muted?'VolumeX':'Volume2',preview.muted?'Unmute app':'Mute app')
}
function diagnostics(os:Platform,text:string){
  const problems=parseDiagnostics(text,Object.keys(project[os]!)).map(issue=>({...issue,path:os+'/'+issue.path}))
  panels.setProblems(problems)
  editor.diagnostics(panels.forPath(project.focus))
  return problems
}
async function build(os:Platform,show=true){
  choose(os,false)
  if(!project.trusted){
    const current=project
    if(!await ask('Run imported code?','Studio compiles the selected target locally. Running this app may use the simulator’s network access and save data in your browser. Continue only after reviewing the source.','Trust and run')||project!==current)
      throw new DOMException('Run cancelled','AbortError')
    project.trusted=true
    saveSoon()
  }
  cancel()
  const job=pending=new AbortController()
  const {signal}=job
  const stamp=generation
  error='';progress=core.build_progress_label(os)
  refresh()
  panels.log(core.build_log_label(project.app.name,os),'muted')
  const started=performance.now()
  let launching=false
  try{
    await flush()
    signal.throwIfAborted()
    const compiled=await request<Build>('/studio/build',{project:contents(project),platform:os},signal)
    signal.throwIfAborted()
    const warnings=compiled.warnings||[]
    diagnostics(os,warnings.join('\n'))
    for(const note of warnings)panels.log(note,'warn')
    panels.log(core.build_done_log(compiled.filename,prettySize(compiled.size),compiled.elapsed),'ok')
    last=compiled
    if(!show)return compiled
    launching=true
    progress=core.opening_label(project.app.name)
    refresh()
    await preview.run(compiled,project.key,signal)
    signal.throwIfAborted()
    panels.log(core.running_log(preview.device.name,((performance.now()-started)/1000).toFixed(2)),'ok')
    return compiled
  }catch(e){
    if(signal.aborted||generation!==stamp)throw new DOMException('Build cancelled','AbortError')
    const text=e instanceof ApiError?e.diagnostics||e.message:message(e)
    const items=diagnostics(os,text)
    error=core.truncate_error(message(e))
    panels.log(core.build_failed_log(launching,error),'error')
    if(text!==message(e))panels.log(text,'error')
    if(preview.running)panels.log('The preview is still showing the previous build.','warn')
    panels.show(items.length?'problems':'log')
    if(small.matches)page('code')
    throw e
  }finally{
    if(pending===job){pending=undefined;progress='';refresh()}
  }
}
async function launch(explicit=false){
  try{
    const native=sdk.active()
    if(native&&!sdk.ready())return
    const compiled=await build(target,!native)
    if(native&&sdk.active()&&last===compiled)sdk.install(compiled)
    if(explicit&&small.matches)page('preview')
  }catch(e){
    if(e instanceof Error&&e.name==='AbortError')return
    if(!error||small.matches)alertError(e)
  }
}
function toggleAgent(){
  if(sdk.active())throw new Error('Stop the SDK emulator before enabling agent access.')
  return agent.toggle()
}

function testPackage(){
  const w=project
  open('Test a compiled app','Choose a development IPA or APK for '+w.app.id+'. The file runs locally with separate app data. Only open builds you trust.')
  const file=input('App package')
  file.type='file'
  file.accept=core.package_accept(!!w.ios,!!w.android)
  submit('Open build',async()=>{
    const selected=file.files?.[0]
    if(!selected)throw new Error('Choose an .ipa or .apk file.')
    const packageError=core.package_error(selected.name)
    if(packageError)throw new Error(packageError)
    const format=core.package_format(selected.name) as 'ipa'|'apk'
    const os=core.package_platform(selected.name) as Platform
    if(!w[os])throw new Error(core.missing_target_error(os))
    await flush()
    choose(os,false)
    cancel()
    const job=pending=new AbortController()
    progress=core.opening_package_label(format)
    error=''
    refresh()
    dialog.addEventListener('close',()=>job.abort(),{once:true})
    try{
      await preview.run({app:w.app,id:crypto.randomUUID(),format,filename:selected.name,external:true,
        size:selected.size,elapsed:0,hash:'',warnings:[],platform:os},w.key,job.signal,selected)
      job.signal.throwIfAborted()
      panels.log('Opened '+selected.name+' · '+prettySize(selected.size)+' · '+preview.device.name,'ok')
      if(small.matches)page('preview')
    }catch(e){
      if(!job.signal.aborted){error=message(e);panels.log(error,'error')}
      throw e
    }finally{
      if(pending===job){pending=undefined;progress='';refresh()}
    }
  })
}

async function resetStorage(){
  const source=preview.build
  if(!source||!await ask('Clear preview data?','Remove the saved settings and files for this '+label(target)+' preview. The project’s source and other previews stay intact.','Clear data','danger'))return
  if(preview.build!==source||pending)return
  await preview.clearStorage()
  panels.log('Cleared saved data for '+source.filename+'.','muted')
  refresh()
  if(!source.external&&project.trusted)await launch()
}

function status(){
  open('Build environment','Source files are stored in this browser. The local Studio server compiles each preview in a separate Linux sandbox.')
  for(const [title,description] of [['Host',tools.detail],['iOS',tools.ios.detail],['Android',tools.android.detail],
    ['Android App Bundles',tools.android.bundle?'bundletool available':'Set STUDIO_BUNDLETOOL to the standalone JAR and restart.']]){
    detail.append(el('strong','',title),el('p','',description))
  }
  option('Connected devices','Install an Android debug build or use a configured Mac.','SmartphoneCharging',lib.deploy)
  option('Agent access',agent.enabled()?'Enabled for this tab. Click to disconnect.':'Allow local MCP and command-line tools to control this project.','Waypoints',()=>{
    dialog.addEventListener('close',()=>void Promise.resolve().then(toggleAgent).catch(alertError),{once:true})
    close()
  })
}
function help(){
  open('Studio shortcuts','Use Ctrl on Windows or Linux and ⌘ on macOS.')
  for(const [text,key] of [['Build and run','Ctrl Enter'],['Save project','Ctrl S'],['Find and replace','Ctrl F'],
    ['Suggest code','Ctrl Space'],['Toggle comment','Ctrl /'],['Android breakpoint','F9'],['Toggle explorer','Ctrl B'],['Close file','Alt W']]){
    const row=el('div','entry');row.append(el('span','',text),el('kbd','',key));detail.append(row)
  }
  detail.append(el('hr'))
  option('Build environment','Local toolchains and device connections','Settings2',status)
  option('Save a backup','Download a ZIP with source and native projects','Download',lib.exports)
}
function setFull(full:boolean){
  document.body.classList.toggle('full',full)
  changeIcon('expand',full?'Minimize':'Maximize',full?'Restore editor':'Expand preview')
}
function toggleFiles(){
  if(small.matches)page(core.toggle_page(document.body.dataset.page??''))
  else document.body.classList.toggle('noFiles')
}
function adjust(id:'resizePreview'|'resizeConsole'){
  const node=$(id),vertical=id==='resizePreview',area=vertical?$('preview'):$('console')
  const variable=vertical?'--preview':'--console'
  function set(value:number){
    if(!vertical)panels.fold(false)
    const main=document.querySelector('main')!
    const max=vertical?main.clientWidth-$('explorer').offsetWidth-325:main.clientHeight-200
    const min=vertical?320:92
    document.body.style.setProperty(variable,Math.min(max,Math.max(min,value))+'px')
  }
  node.ondblclick=()=>document.body.style.removeProperty(variable)
  node.onpointerdown=e=>{
    if(!e.isPrimary||e.button!==0)return
    e.preventDefault()
    const start=(vertical?area.offsetWidth+e.clientX:area.offsetHeight+e.clientY)
    node.setPointerCapture(e.pointerId)
    node.onpointermove=next=>set(start-(vertical?next.clientX:next.clientY))
    node.onlostpointercapture=()=>node.onpointermove=null
  }
  node.onkeydown=e=>{
    const sign=e.key===(vertical?'ArrowLeft':'ArrowUp')?1:e.key===(vertical?'ArrowRight':'ArrowDown')?-1:0
    if(sign){set((vertical?area.offsetWidth:area.offsetHeight)+sign*25);e.preventDefault()}
  }
}
function controls(){
  $('dismiss').onclick=close
  click('projects',lib.projects)
  click('newProject',lib.create)
  click('newFile',()=>lib.file())
  click('import',lib.importProject)
  click('export',lib.exports)
  click('deploy',lib.deploy)
  click('agent',toggleAgent)
  click('toolStatus',status)
  click('help',help)
  click('save',async()=>{
    if($('save').classList.contains('error'))return recover()
    try{await flush();notice('Saved in this browser.')}catch{recover()}
  })
  click('run',()=>{
    if(!pending)return launch(true)
    cancel();refresh();panels.log('Build cancelled.','warn')
  })
  click('try',()=>launch(true))
  for(const os of platforms)click(os,()=>{
    const visible=document.body.dataset.page==='preview'
    choose(os)
    if(visible)page('preview')
  })
  click('runOptions',()=>menu($('runOptions'),sdk.active()?[
    ['Build and reinstall','Play',()=>launch(true),!sdk.ready()],
    ['Stop emulator','Power',sdk.end],
  ]:[
    ['Build and run','Play',()=>launch(true)],
    ['Test an IPA or APK','Package',testPackage],
    [auto?'Disable auto-run':'Run after edits',auto?'Check':'RefreshCw',()=>{
      auto=!auto;localStorage.setItem('studio-auto',auto?'on':'off')
      if(!auto)clearTimeout(buildTimer)
      notice(auto?'Auto-run is on. Studio will rebuild after edits.':'Auto-run is off.')
    }],
    ['Stop preview','Square',async()=>{cancel();await preview.stop();refresh();panels.log('Preview stopped.','muted')},!preview.running&&!pending],
    null,['Build environment','Settings2',status]
  ]))
  click('more',()=>menu($('more'),[
    ['New project','Plus',lib.create],['Import project','FolderGit2',lib.importProject],
    ['Export','Download',lib.exports],['Deploy','SmartphoneCharging',lib.deploy],
    null,['Toggle explorer','PanelLeft',toggleFiles],['Agent access · '+(agent.enabled()?'On':'Off'),'Waypoints',toggleAgent,sdk.active()],
    ['Build environment','Settings2',status],['Keyboard shortcuts','Keyboard',help]
  ]))
  click('showFiles',toggleFiles)
  click('hideFiles',toggleFiles)
  click('mobileFiles',()=>page('files'))
  click('mobileCode',()=>page('code'))
  click('mobilePreview',()=>page('preview'))
  click('find',()=>editor.command('find'))
  click('editMenu',()=>menu($('editMenu'),[
    ['New file','FilePlus2',()=>lib.file()],['File actions','PenLine',()=>lib.fileActions($('editMenu'),project.focus)],
    null,['Undo','Undo2',()=>editor.command('undo')],['Redo','Redo2',()=>editor.command('redo')],
    ['Indent code','ListRestart',()=>editor.command('format')],['Toggle comment','MessageSquareCode',()=>editor.command('toggleComment')],
    ['Suggest code','Braces',()=>editor.command('complete')],['Find and replace','Search',()=>editor.command('find')]
  ]))
  model.onchange=()=>{
    const device=models.find(d=>d.os===target&&d.id===model.value)
    if(device){preview.choose(device);panels.log('Display changed to '+device.name+'.','muted')}
  }
  click('restart',()=>{preview.restart();panels.log('Restarted '+project.app.name+'.','muted')})
  click('pause',()=>preview.pause(!preview.paused))
  click('rotate',()=>{preview.rotated=!preview.rotated;preview.resize()})
  click('fold',()=>{preview.unfolded=!preview.unfolded;preview.resize()})
  click('dark',()=>{preview.dark=!preview.dark;preview.configure();refresh()})
  click('sound',()=>{preview.muted=!preview.muted;preview.syncAudio();refresh()})
  click('capture',async()=>download(await preview.snapshot(),project.app.name+'-'+preview.device.id+'.png'))
  click('expand',()=>setFull(!document.body.classList.contains('full')))
  click('previewMenu',()=>menu($('previewMenu'),[
    ['Test an IPA or APK','Package',testPackage],
    ['Inspect controls','Crosshair',()=>{panels.show('inspect');setFull(false);page('code')}],
    ['View storage','Database',()=>{panels.show('storage');setFull(false);page('code')}],
    ['Network activity','Globe',()=>{panels.show('network');setFull(false);page('code')}],
    ['Clear preview data','Trash2',resetStorage,!preview.running||!!pending],
    null,['Fit display','Maximize',()=>{preview.zoom=1;preview.layout()}],
    ['Zoom out','Minimize',()=>{preview.zoom=Math.max(.5,preview.zoom-.1);preview.layout()}],
    ['Zoom in','Plus',()=>{preview.zoom=Math.min(1.5,preview.zoom+.1);preview.layout()}]
  ]))
  adjust('resizeConsole')
  adjust('resizePreview')
  window.addEventListener('hashchange',()=>{
    const name=core.route_page(location.hash)
    if(core.page_valid(name))page(name)
  })
  window.addEventListener('resize',()=>{
    if(small.matches)setFull(false)
    if($('work').offsetWidth<305)document.body.style.removeProperty('--preview')
    if(small.matches)document.body.style.removeProperty('--console')
  })
  window.addEventListener('keydown',e=>{
    if(dialog.open||e.defaultPrevented)return
    if(e.key==='Escape')setFull(false)
    const mod=e.ctrlKey||e.metaKey
    if(mod&&e.key==='Enter'){e.preventDefault();void launch(true)}
    if(mod&&e.key.toLowerCase()==='s'){e.preventDefault();btn('save').click()}
    if(mod&&e.key.toLowerCase()==='b'){e.preventDefault();toggleFiles()}
    if(e.altKey&&e.key.toLowerCase()==='w'){e.preventDefault();$('tabs').querySelector<HTMLButtonElement>('.active .icon')?.click()}
  })
  document.addEventListener('visibilitychange',()=>{if(document.hidden)void flush().catch(alertError)})
  window.addEventListener('pagehide',()=>{agent.close();panels.detach(true);void flush().catch(alertError)})
  window.addEventListener('beforeunload',event=>{
    if(written!==dirty){event.preventDefault();event.returnValue=true}
  })
}
async function start(){
  if(innerWidth<995&&!small.matches)document.body.classList.add('noFiles')
  const route=JSON.parse(core.parse_hash_route(location.hash))
  const initialPage=core.page_valid(route.page)?route.page:'code'
  page(initialPage)
  const [info,all]=await Promise.all([request<Tools>('/studio/tools'),listWorkspaces()])
  tools=info
  controls()
  const selected=route.project||localStorage.getItem('studio-project')
  const next=all.find(w=>w.key===selected)??all[0]??draft(await template('daymark'))
  if(route.file&&source(next,route.file)!==undefined){
    next.focus=route.file
    if(!next.open.includes(route.file))next.open.push(route.file)
  }
  await openProject(next)
  if(initialPage!=='code')page(initialPage)
}
void start().catch(e=>{
  $('hint').textContent='Studio could not open'
  $('reason').textContent=message(e)
  panels.log(message(e),'error')
  notice(message(e),true)
})
