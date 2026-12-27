import { ask, open, option, close, detail, dialog, input, select, submit, el, button, menu, notice, prettySize, type Icon } from './view'
import { paths, contents, template, newProject, draft, listWorkspaces, removeProject, label, relative, osOf,
  request, download, sourceArchive, type Workspace, type Project, type Build, type Platform } from './project'
import makeStudioUiPanels from '../../runtime/wasm/studio-ui-panels.mjs'

const uiPanels = makeStudioUiPanels({})

type Hooks={
  current:()=>Workspace,openProject:(workspace:Workspace,notes?:string[])=>Promise<void>,
  save:()=>Promise<void>, rebuild:()=>Promise<Build>, last:()=>Build|undefined,
  canBundle:()=>boolean, building:()=>boolean,
  selectFile:(path:string)=>void, change:()=>void, deployed:(grant:string)=>void,
  emulate:(build:Build)=>Promise<void>,hasEmulator:()=>boolean,
  log:(text:string,level?:'ok'|'error'|'muted')=>void, target:()=>Platform,
}
export type DeviceList={
  android:{devices:{id:string,name:string,emulator:boolean}[],detail:string},
  apple:{devices:{id:string,name:string,emulator:boolean}[],detail:string,available:boolean}
}
export const fileName=(path:string)=>path.split('/').pop()!
export function glyph(path:string){
  const ext=path.split('.').pop()!
  return el('span','glyph '+ext,({kt:'K',swift:'S',m:'M',h:'H',xml:'‹›',java:'J'} as Record<string,string>)[ext]||'•')
}
export type LibrarySort='recent'|'name'|'language'
export const sortMode=(mode:string)=>uiPanels.library_sort_mode(mode)
export const projectBadge=(w:Workspace,current=false)=>
  uiPanels.library_badge(current,Boolean(w.trusted),Boolean(w.ios),Boolean(w.android))
export const projectSummary=(w:Project)=>uiPanels.library_summary(Boolean(w.ios),Boolean(w.android),
  Boolean(w.ios&&paths(w,'ios').some(p=>p.endsWith('.swift'))),
  Boolean(w.android&&paths(w,'android').some(p=>p.endsWith('.kt'))))
const summary=projectSummary
const projectFlags=(w:Workspace,currentKey:string)=>
  (w.key===currentKey?1:0)|(w.trusted?2:0)|(w.ios?4:0)|(w.android?8:0)
const projectRecord=(w:Workspace,currentKey:string)=>
  [w.key,w.app.name,summary(w),w.updated,projectFlags(w,currentKey)].join('\t')
export function arrangeProjects(projects:Workspace[],query='',sort:LibrarySort|string='recent',currentKey=''){
  const byKey=new Map(projects.map(w=>[w.key,w]))
  const records=projects.map(w=>projectRecord(w,currentKey)).join('\0')
  const arranged=uiPanels.library_filter_sort_records(records,query,sort)
  if(!arranged)return []
  return arranged.split('\0')
    .map(record=>byKey.get(record.slice(0,record.indexOf('\t'))))
    .filter((w):w is Workspace=>!!w)
}
export const filterProjects=(projects:Workspace[],query:string,currentKey='')=>
  arrangeProjects(projects,query,'recent',currentKey)
export const searchProjects=(projects:Workspace[],query:string,sort:LibrarySort|string='recent',currentKey='')=>
  arrangeProjects(projects,query,sort,currentKey)
export function library(h:Hooks){
  const project=h.current
  async function projects(){
    await h.save()
    const all=await listWorkspaces()
    open('Your projects','Saved in this browser. Export a ZIP to keep a copy outside this device.')
    option('New project','Start fresh or try a sample','Plus',create)
    option('Import project','Public GitHub repository or local ZIP','FolderGit2',importProject)
    detail.append(el('hr'))
    const search=input('Search projects','','Name or language')
    const sort=select('Sort projects',[['recent','Recently updated'],['name','Name'],['language','Language']],'recent')
    const list=el('div')
    detail.append(list)
    const renderProjects=()=>{
      list.replaceChildren()
      const currentKey=project().key
      const matches=arrangeProjects(all,search.value,sort.value,currentKey)
      if(!matches.length){
        list.append(el('p','','No projects match this search.'))
        return
      }
      for(const w of matches){
        const current=currentKey===w.key
        option(w.app.name,
          summary(w)+'  ·  '+projectBadge(w,current)+'  ·  '+new Date(w.updated).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}),
          current?'Check':'Folder',async()=>{if(current)close();else await h.openProject(w)},list)
      }
    }
    search.oninput=renderProjects
    sort.onchange=renderProjects
    renderProjects()
    detail.append(el('hr'))
    option('Duplicate '+project().app.name,'Keep the app ID and start with fresh data','Copy',()=>duplicate())
    option('Delete current project','Remove its local source files','Trash2',()=>{
      const w=project()
      open('Delete '+w.app.name+'?','This deletes the local source files for this project. Export a copy first if you want to recover it.')
      submit('Delete project',async()=>{
        await h.save()
        const next=all.find(item=>item.key!==w.key)??draft(await template('daymark'))
        await h.openProject(next)
        await removeProject(w)
      },'danger')
    })
  }
  function duplicate(){
    const original=project()
    open('Duplicate project','The copy keeps its bundle ID. A device install may update the original app.')
    const name=input('Project name',original.app.name.slice(0,43)+' copy')
    name.select()
    submit('Duplicate',async()=>{
      if(!/^[A-Za-z][A-Za-z0-9 _-]{0,47}$/.test(name.value.trim()))throw new Error('Use up to 48 characters starting with a letter.')
      const copy=draft(structuredClone(contents(original)),original.trusted)
      copy.app.name=name.value.trim()
      await h.openProject(copy)
    })
  }
  function create(){
    open('New project')
    option('Blank app','Choose your languages and platforms','FilePlus2',blank)
    option('Daymark','Daily habit tracker · UIKit and Java','CalendarCheck2',async()=>h.openProject(draft(await template('daymark'))))
    option('Focus','Focus and break timer · SwiftUI and Kotlin','Timer',async()=>h.openProject(draft(await template('focus'))))
    option('Pocket Notes','Write and edit saved notes · SwiftUI and Kotlin','FilePenLine',async()=>h.openProject(draft(await template('notes'))))
  }
  function blank(){
    open('Create a blank app','Choose one or both platforms. Each has its own native source files.')
    const name=input('App name','','My Notes')
    const id=input('Bundle and application ID','','dev.example.mynotes')
    let manual=false
    id.oninput=()=>manual=!!id.value
    name.oninput=()=>{if(!manual)id.value='dev.example.'+name.value.toLowerCase().replace(/[^a-z0-9]/g,'')}
    const ios=select('iOS',[['swift','SwiftUI · Swift'],['objc','UIKit · Objective-C'],['none','Skip iOS']])
    const android=select('Android',[['kotlin','Kotlin'],['java','Java'],['none','Skip Android']])
    submit('Create project',async()=>{
      if(ios.value==='none'&&android.value==='none')throw new Error('Choose a platform.')
      if(id.value.length>150)throw new Error('Use an application ID under 151 characters.')
      await h.openProject(await newProject(name.value,id.value,ios.value,android.value))
    })
    name.focus()
  }
  function importProject(){
    open('Import project','Studio imports supported source files and Android XML. Build scripts, external dependencies and custom assets may need additional work. You can review the files before running them.')
    option('GitHub','Clone a public project into this browser','GitBranch',()=>from(true))
    option('ZIP archive','Open a Studio export or native sources','FileArchive',()=>from(false))
  }
  function from(github:boolean){
    open(github?'Import from GitHub':'Import a ZIP',github?'Enter a public repository. Leave the branch empty to use the default revision.':'Choose a source archive up to 16 MB.')
    const path=input(github?'Owner / repository':'ZIP file','',github?'nearbycoder/daymark':'')
    if(!github){path.type='file';path.accept='.zip,application/zip'}
    else path.focus()
    const ref=github?input('Branch, tag or revision (optional)','','main'):undefined
    const folder=input('Project subfolder (optional)','','apps/mobile')
    if(github)detail.append(button('Use Daymark example',()=>{path.value='nearbycoder/daymark';path.focus()},'CalendarDays'))
    const controller=new AbortController()
    dialog.addEventListener('close',()=>controller.abort(),{once:true})
    submit('Import',async()=>{
      const file=path.files?.[0]
      if(!github&&(!file||file.size>16*1024*1024))throw new Error('Choose a ZIP up to 16 MB.')
      const dir=folder.value.trim()
      const imported=await request<Project&{warnings:string[]}>(github?'/studio/import/github':'/studio/import/zip?folder='+encodeURIComponent(dir),
        github?{repo:path.value.trim(),ref:ref?.value.trim()||undefined,folder:dir}:file,controller.signal)
      controller.signal.throwIfAborted()
      const {app,ios,android,warnings}=imported
      await h.openProject(draft({version:1,app,ios,android},false),warnings)
    })
  }
  function file(edit?:string){
    const w=project()
    const os=edit?osOf(edit):h.target()
    open(edit?'Rename file':'New source file')
    const options=(['ios','android'] as Platform[]).filter(target=>w[target]).map(target=>[target,label(target)] as [string,string])
    const dest=select('Platform',options,os)
    dest.disabled=!!edit
    const name=input('Relative path',edit?relative(edit):'')
    const suggest=()=>name.placeholder=dest.value==='ios'?(paths(w,'ios').some(p=>p.endsWith('.swift'))?'Profile.swift':'Profile.m'):'res/values/strings.xml'
    suggest();dest.onchange=suggest
    detail.append(el('small','','Use .m, .h or .swift for iOS, and .java, .kt or res/…/*.xml for Android. Renaming a file keeps its code unchanged.'))
    name.focus()
    submit(edit?'Rename':'Create file',()=>{
      const platform=dest.value as Platform
      const files=w[platform]!
      const value=name.value.trim()
      if(!value||value.length>128||!value.split('/').every(s=>/^[a-zA-Z_][\w.-]*$/.test(s)&&!s.endsWith('.')&&!['constructor','prototype','__proto__'].includes(s))||
        (platform==='ios'?!/\.(m|h|swift)$/.test(value):!(/\.(java|kt)$/.test(value)||/^res\/[\w-]+\/\w+\.xml$/.test(value)||value==='AndroidManifest.xml')))
        throw new Error('Choose a supported source path.')
      const old=edit&&relative(edit)
      if(old===value)return
      if(Object.keys(files).some(k=>k!==old&&k.toLowerCase()===value.toLowerCase()))throw new Error('There is already a file with this name.')
      if(!edit&&Object.keys(files).length>=96)throw new Error('This target already contains 96 source files.')
      const path=platform+'/'+value
      files[value]=old?files[old]:(value.endsWith('.swift')?'import SwiftUI\n\n':value.endsWith('.m')?'#import <UIKit/UIKit.h>\n\n':'')
      if(edit&&old){
        delete files[old]
        w.open=w.open.map(p=>p===edit?path:p)
        if(w.breakpoints[edit]){w.breakpoints[path]=w.breakpoints[edit];delete w.breakpoints[edit]}
      }
      h.selectFile(path)
      h.change()
    })
  }
  function fileActions(anchor:HTMLElement,path:string){
    const w=project(), os=osOf(path)
    menu(anchor,[
      ['Rename file','PenLine',()=>file(path)],
      ['Delete file','Trash2',async()=>{
        if(!await ask('Delete '+fileName(path)+'?','Remove this source file from your browser project?','Delete file','danger'))return
        delete w[os]![relative(path)]
        delete w.breakpoints[path]
        w.open=w.open.filter(p=>p!==path)
        h.selectFile(w.focus===path?paths(w,os)[0]:w.focus)
        h.change()
      },paths(w,os).length<=1||path==='android/AndroidManifest.xml']
    ])
  }
  function backup(){
    const w=project()
    download(sourceArchive(w),w.app.name+'-sources.zip')
    close()
  }
  // A developer can open Export while a slower Kotlin build is in progress.
  // Keep this row current without rebuilding the rest of the open dialog.
  function updateDownload(){
    if(!dialog.open)return
    const slot=detail.querySelector<HTMLElement>('[data-preview-download]')
    if(!slot)return
    const build=h.last()
    const key=build?.id??(h.building()?'building':'empty')
    if(slot.dataset.previewDownload===key)return
    slot.dataset.previewDownload=key
    if(!build){
      slot.replaceChildren(el('p','',h.building()?'Building the preview… Your download will appear here.':'Run the current code to download a preview build.'))
      return
    }
    const title={apk:'Signed debug APK',wasm:'Web Sim Swift preview',ipa:'Unsigned Web Sim preview IPA'}[build.format]
    slot.replaceChildren(option(build.filename,title+' · '+prettySize(build.size),'Download',async()=>{
      const blob=await request<Blob>('/studio/output/'+build.id)
      if(!dialog.open||!slot.isConnected||h.last()!==build)return
      download(blob,build.filename)
      close()
    }))
  }
  function exports(){
    const w=project()
    open('Export '+w.app.name,'Download your work directly. Studio keeps your project in this browser.')
    option('Source and native projects','ZIP with editable source, '+[w.ios&&'Xcode',w.android&&'Gradle'].filter(Boolean).join(' and ')+' build files, and signing instructions.','FileArchive',async()=>{
      open('Export native projects','The archive contains the current source for '+w.app.name+'. Review the included guide before signing a release.')
      submit('Download ZIP',async()=>{
        const data=await request<Blob>('/studio/export',{project:contents(w)})
        download(data,w.app.name+'.zip')
        h.log('Exported '+w.app.name+'.zip · '+prettySize(data.size),'ok')
      })
    })
    option('Source backup','Save every file in a ZIP, including unfinished edits. Works offline.','Save',backup)
    if(w.android)option('Android App Bundle','Build and validate an unsigned release .aab from your Android source.','Package',()=>{
      if(!h.canBundle()){
        open('Set up App Bundles','Install the Android build tools and standalone bundletool JAR. Set STUDIO_BUNDLETOOL to its path and restart Studio. You can also export the Gradle project to build it elsewhere.')
        option('Back to export','','ArrowRight',exports)
        return
      }
      open('Build Android App Bundle?','Studio will compile '+w.app.id+' locally without debug mode. Sign the .aab with your upload key before distribution. No keys or store credentials are needed here.')
      const controller=new AbortController()
      dialog.addEventListener('close',()=>controller.abort(),{once:true})
      submit('Build and download',async()=>{
        const {signal}=controller
        const artifact=await request<Omit<Build,'format'>&{format:'aab'}>('/studio/bundle',{project:contents(w),confirm:true},signal)
        if(artifact.format!=='aab')throw new Error('No App Bundle returned.')
        const blob=await request<Blob>('/studio/output/'+artifact.id,undefined,signal)
        signal.throwIfAborted()
        download(blob,artifact.filename)
        for(const warning of artifact.warnings)h.log(warning,'muted')
        h.log('Validated '+artifact.filename+' · '+prettySize(blob.size)+' · unsigned','ok')
        notice('Downloaded '+artifact.filename)
      })
    })
    const slot=el('div')
    slot.dataset.previewDownload=''
    detail.append(slot)
    updateDownload()
    detail.append(el('hr'))
    option('Native builds and devices','Use an Android device or a configured Xcode host','SmartphoneCharging',deploy)
  }
  async function deploy(){
    const os=h.target(),w=project()
    if(!w.trusted){notice('Review and run this project first.',true);return}
    if(h.hasEmulator()){
      open('Android SDK emulator','Use Run to reinstall the current source on the active emulator. Stop the emulator to deploy to a different device.')
      return
    }
    open('Deploy to '+label(os),'Checking available devices…')
    const sentinel=detail.firstChild
    const controller=new AbortController()
    dialog.addEventListener('close',()=>controller.abort(),{once:true})
    const info=await request<DeviceList>('/studio/devices',{},controller.signal).catch(e=>{
      if(dialog.open&&sentinel===detail.firstChild)open('Device check failed',e.message)
      return null
    })
    if(!info||!dialog.open||sentinel!==detail.firstChild)return
    const list=os==='ios'?info.apple:info.android
    const help=os==='ios'?(info.apple.detail||'Connect a paired iPhone to a Mac with Xcode.'):(list.devices.length?
      'Select an authorized device. Studio will install and open a debug APK.':(list.detail||'Connect an Android device with USB debugging enabled or start an Android emulator, then refresh.'))
    open('Deploy to '+label(os),help)
    if(os==='android'){
      option('Start SDK emulator','Open a temporary Android device here. Requires the local WebSim AVD and KVM.','MonitorSmartphone',()=>{
        open('Run on a temporary device?','Studio will boot a fresh Android emulator, install '+w.app.id+' and show the device here. Closing the tab, changing projects or stopping the emulator removes its data. Local agent access disconnects.')
        const controller=new AbortController()
        dialog.addEventListener('close',()=>controller.abort(),{once:true})
        submit('Start emulator',async()=>{
          const result=h.last()??await h.rebuild()
          controller.signal.throwIfAborted()
          if(result!==h.last())throw new Error('The source changed. Build again before launching.')
          await h.emulate(result)
        })
      })
    }
    const choose=(name:string,device?:string)=>{
      const installing=device!=null
      const caption=installing?'Install on '+name:'Build with Xcode'
      open(caption,installing?'This installs '+w.app.id+' and may update an existing app with that ID. Only install code you trust.':
        'The configured Mac will receive this app’s iOS sources and build an unsigned IPA. Only send code you trust.')
      const signal=new AbortController()
      dialog.addEventListener('close',()=>signal.abort(),{once:true})
      const done=submit(installing?(os==='ios'?'Install on iPhone':'Install and open'):'Build IPA',async()=>{
        if(os==='android'){
          const build=h.last()??await h.rebuild()
          signal.signal.throwIfAborted()
          if(build.platform!=='android'||h.last()!==build)throw new Error('The build has changed. Try again.')
          const result=await request<{detail:string,grant:string}>('/studio/install',{device,id:build.id,confirm:true},signal.signal)
          if(h.last()===build)h.deployed(result.grant)
          h.log(result.detail,'ok')
          notice(result.detail)
        }else{
          const result=await request<{detail:string,build?:Build}>('/studio/xcode',{project:contents(w),device,confirm:true},signal.signal)
          if(result.build)download('/studio/output/'+result.build.id,result.build.filename)
          h.log(result.detail,'ok')
          notice(result.detail)
        }
      })
      done.title=w.app.id
    }
    if(os==='ios'&&info.apple.available)option('Build unsigned IPA','Use the connected Mac and Xcode','Package',()=>choose('Xcode'))
    for(const d of list.devices)option(d.name,(d.emulator?'Emulator':'Device')+' · '+d.id,'Smartphone',()=>choose(d.name,d.id))
    if(os==='ios'&&!info.apple.available)detail.append(el('p','','Set STUDIO_MAC_HOST to a trusted Mac SSH alias, or export and open the project in Xcode. A physical iPhone requires a development team and signing.'))
    const action=(text:string,task:()=>unknown,glyph:Icon)=>button(text,task,glyph,'outlined')
    detail.append(action('Refresh',deploy,'RefreshCw'),action('Export project',exports,'Download'))
  }
  return {projects,create,importProject,file,fileActions,exports,deploy,duplicate,backup,updateDownload}
}
