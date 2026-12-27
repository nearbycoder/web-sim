import {createElement,Smartphone,Bot,Play,ChevronDown,ChevronsUpDown,Download,SmartphoneCharging,Ellipsis,
  Folder,FolderOpen,CodeXml,FilePlus2,PanelLeftClose,PanelLeft,Plus,FolderGit2,Waypoints,Search,
  Trash2,Maximize,Minimize,LoaderCircle,RotateCcw,Pause,RotateCw,UnfoldHorizontal,Moon,Sun,VolumeX,Volume2,
  Camera,CheckCheck,CircleQuestionMark,X,ChevronRight,ChevronUp,FileCode,Braces,File,Square,Check,CircleCheck,
  Settings2,ArrowUpRight,TriangleAlert,Copy,PenLine,Upload,Package,ArrowRight,FileArchive,SquareTerminal,
  Crosshair,Database,GitBranch,RefreshCw,Undo2,Redo2,TextCursorInput,ListRestart,Keyboard,MessageSquareCode,
  CircleAlert,Clock,ArrowDownToLine,FolderPlus,Globe,CloudOff,HardDrive,MonitorSmartphone,Timer,CalendarCheck2,
  PanelBottom,MessageSquare,BookOpen,MousePointerClick,Tablets,Info,MoveRight,FileText,FileJson,Save,LockKeyhole,
  Bug,StepForward,Power,SlidersHorizontal,FilePenLine,ShieldCheck,CalendarDays} from 'lucide'
import makeStudioUiPanels from '../../runtime/wasm/studio-ui-panels.mjs'

const uiPanels = makeStudioUiPanels({})

const icons={Smartphone,Bot,Play,ChevronDown,ChevronsUpDown,Download,SmartphoneCharging,Ellipsis,
  Folder,FolderOpen,CodeXml,FilePlus2,PanelLeftClose,PanelLeft,Plus,FolderGit2,Waypoints,Search,
  Trash2,Maximize,Minimize,LoaderCircle,RotateCcw,Pause,RotateCw,UnfoldHorizontal,Moon,Sun,VolumeX,Volume2,
  Camera,CheckCheck,CircleQuestionMark,X,ChevronRight,ChevronUp,FileCode,Braces,File,Square,Check,CircleCheck,
  Settings2,ArrowUpRight,TriangleAlert,Copy,PenLine,Upload,Package,ArrowRight,FileArchive,SquareTerminal,
  Crosshair,Database,GitBranch,RefreshCw,Undo2,Redo2,TextCursorInput,ListRestart,Keyboard,MessageSquareCode,
  CircleAlert,Clock,ArrowDownToLine,FolderPlus,Globe,CloudOff,HardDrive,MonitorSmartphone,Timer,CalendarCheck2,
  PanelBottom,MessageSquare,BookOpen,MousePointerClick,Tablets,Info,MoveRight,FileText,FileJson,Save,LockKeyhole,
  Bug,StepForward,Power,SlidersHorizontal,FilePenLine,ShieldCheck,CalendarDays}
export type Icon=keyof typeof icons
export type ViewModeName='phone'|'mobile'|'compact'|'medium'|'wide'
export type ViewLayout={mode:number,modeName:ViewModeName,filesWidth:number,previewPercent:number,
  consoleHeight:number,topHeight:number,mobile:boolean,compact:boolean}
export const $=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T
export const btn=(id:string)=>$<HTMLButtonElement>(id)
export const viewMode=(width:number)=>uiPanels.view_mode(width)
export const viewModeName=(width:number)=>uiPanels.view_mode_name(width) as ViewModeName
export function viewLayout(width:number,height:number):ViewLayout {
  const short=uiPanels.view_layout(width,height)
  const fields=short.split('\t')
  return {mode:Number(fields[0]),modeName:fields[1] as ViewModeName,filesWidth:Number(fields[2]),
    previewPercent:Number(fields[3]),consoleHeight:Number(fields[4]),topHeight:Number(fields[5]),
    mobile:fields[6]==='1',compact:fields[7]==='1'}
}
export const filesWidth=(width:number)=>uiPanels.view_files_width(width)
export const previewPercent=(width:number)=>uiPanels.view_preview_percent(width)
export const consoleHeight=(height:number,width:number)=>uiPanels.view_console_height(height,width)
export const mobileLayout=(width:number)=>uiPanels.view_mobile(width)
export const compactLayout=(width:number)=>uiPanels.view_compact(width)
export const viewPage=(page:string)=>uiPanels.view_page_code(page)
export const visiblePanel=(width:number,page:number)=>uiPanels.view_visible_panel(width,page)
export const menuLeft=(anchorLeft:number,menuWidth:number,viewportWidth:number)=>
  uiPanels.menu_left(anchorLeft,menuWidth,viewportWidth)
export const menuTop=(anchorBottom:number,menuHeight:number,viewportHeight:number)=>
  uiPanels.menu_top(anchorBottom,menuHeight,viewportHeight)
export const previewScale=(stageWidth:number,stageHeight:number,displayWidth:number,displayHeight:number,zoom=1)=>
  uiPanels.view_preview_scale(stageWidth,stageHeight,displayWidth,displayHeight,zoom)
export const previewRadius=(radius:number,scale:number)=>uiPanels.view_preview_radius(radius,scale)
export function el<K extends keyof HTMLElementTagNameMap>(tag:K,cls='',text='') {
  const item=document.createElement(tag)
  if(cls)item.className=cls
  if(text)item.textContent=text
  return item
}
export function icon(name:Icon){
  const svg=createElement(icons[name])
  svg.setAttribute('aria-hidden','true')
  return svg
}
export function setup(){
  if(document.documentElement&&typeof innerWidth==='number')document.documentElement.dataset.viewMode=viewModeName(innerWidth)
  for(const mark of document.querySelectorAll<HTMLElement>('[data-icon]'))mark.replaceWith(icon(mark.dataset.icon as Icon))
  for(const button of document.querySelectorAll<HTMLButtonElement>('.icon[title]'))button.ariaLabel=button.title
}
export const message=(error:unknown)=>error instanceof Error?error.message:String(error)
let timer=0
export function notice(text:string,error=false) {
  const box=$('notice')
  clearTimeout(timer)
  box.classList.toggle('error',error)
  box.textContent=text
  box.hidden=false
  timer=window.setTimeout(()=>box.hidden=true,error?7200:3200)
}
export function alertError(e:unknown) {
  if(e instanceof Error&&e.name==='AbortError')return
  notice(message(e),true)
}
type Task=()=>unknown
export function click(element:HTMLElement|string,action:Task){
  const target=typeof element==='string'?$(element):element
  target.onclick=()=>{void Promise.resolve().then(action).catch(alertError)}
}
export function button(text:string,action:Task,glyph?:Icon,cls=''){
  const b=el('button',cls,text)
  b.type='button'
  if(glyph)b.prepend(icon(glyph))
  click(b,action)
  return b
}
export function tool(title:string,glyph:Icon,action:Task){
  const b=button('',action,glyph,'icon')
  b.title=b.ariaLabel=title
  return b
}
export function changeIcon(id:string,glyph:Icon,title:string) {
  const b=btn(id)
  if(b.title===title&&b.childElementCount)return
  b.replaceChildren(icon(glyph))
  b.title=b.ariaLabel=title
}
export const prettySize=(n:number)=>n>=1048576?(n/1048576).toFixed(1)+' MB':Math.max(1,Math.round(n/1024))+' KB'
export const dialog=$<HTMLDialogElement>('dialog')
export const detail=$('detail')
export const actions=$('actions')
export const close=()=>dialog.close()
let generation=0
export function open(title:string,description?:string) {
  generation++
  $('title').textContent=title
  $('failure').hidden=true
  actions.replaceChildren()
  detail.replaceChildren()
  if(description)detail.append(el('p','',description))
  if(!dialog.open)dialog.showModal()
  detail.scrollTop=0
  return detail
}
export function submit(title:string,task:Task,style='primary'){
  const version=generation
  const cancel=button('Cancel',close,undefined,'outlined')
  const ok=button(title,async()=>{
    if(ok.disabled)return
    const failure=$('failure')
    failure.hidden=true
    ok.disabled=true
    ok.replaceChildren(icon('LoaderCircle'),'Working…')
    try{
      await task()
      if(generation===version)close()
    }catch(e){
      if(generation===version&&dialog.open){failure.textContent=message(e);failure.hidden=false}
      else alertError(e)
    }finally{ok.textContent=title;ok.disabled=false}
  },undefined,style)
  actions.append(cancel,ok)
  return ok
}
export function ask(title:string,description:string,yes:string,style='primary') {
  if(dialog.open)return Promise.resolve(false)
  open(title,description)
  return new Promise<boolean>(resolve=>{
    const onclose=()=>resolve(false)
    dialog.addEventListener('close',onclose,{once:true})
    submit(yes,()=>{dialog.removeEventListener('close',onclose);resolve(true)},style)
  })
}
export function option(title:string,description:string,glyph:Icon,task:Task,parent:HTMLElement=detail) {
  const b=button('',task,glyph,'option')
  const label=el('span')
  label.append(el('strong','',title))
  if(description)label.append(el('small','',description))
  b.append(label,icon('ChevronRight'))
  parent.append(b)
  return b
}
export function input(title:string,value='',placeholder='') {
  const row=el('label','field',title)
  const field=el('input')
  field.value=value
  field.placeholder=placeholder
  field.autocomplete='off'
  field.spellcheck=false
  row.append(field);detail.append(row)
  field.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)actions.querySelector<HTMLButtonElement>('button:last-child')?.click()}
  return field
}
export function select(title:string,items:[string,string][],value?:string) {
  const row=el('label','field',title)
  const field=el('select')
  for(const [id,label] of items)field.add(new Option(label,id))
  if(value!=null)field.value=value
  row.append(field);detail.append(row)
  return field
}
export function menu(anchor:HTMLElement,items:([string,Icon,Task,boolean?]|null)[]) {
  const box=el('div','menu')
  box.popover='auto'
  box.setAttribute('role','menu')
  for(const item of items){
    if(!item){box.append(el('hr'));continue}
    const [text,glyph,exec,disabled]=item
    const b=button(text,()=>{box.hidePopover();return exec()},glyph)
    b.disabled=!!disabled;b.setAttribute('role','menuitem');box.append(b)
  }
  document.body.append(box)
  box.addEventListener('toggle',()=>{if(!box.matches(':popover-open'))box.remove()})
  const target=anchor.getBoundingClientRect()
  box.showPopover()
  box.style.left=menuLeft(target.left,box.offsetWidth,innerWidth)+'px'
  box.style.top=menuTop(target.bottom,box.offsetHeight,innerHeight)+'px'
  box.querySelector<HTMLButtonElement>('button:enabled')?.focus({preventScroll:true})
  box.onkeydown=e=>{
    if(e.key!=='ArrowDown'&&e.key!=='ArrowUp')return
    const choices=Array.from(box.querySelectorAll('button:enabled'))
    e.preventDefault()
    const next=(choices.indexOf(document.activeElement!)+(e.key==='ArrowDown'?1:-1)+choices.length)%choices.length
    ;(choices[next] as HTMLButtonElement)?.focus()
  }
}
