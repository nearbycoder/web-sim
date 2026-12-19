import { observations } from '../runtime/agent.mjs'
import { supportsPlatform } from '../runtime/platforms.mjs'
import { readShell, runShell, shell, compose, pageNames, type SystemPage } from './launcher'
import { Paint } from './paint'
import { Services, type Notification } from './services'
import type { App, Device, Display, Session, Touch } from './types'

type Host = {
  get:()=>{device:Device,display:Display,apps:App[],available:App[],app?:App,session?:Session,tasks:App[]}
  screen:(page:SystemPage,old:SystemPage)=>void
  launch:(app:App,message?:Notification)=>void
  install:(app:App)=>void
  close:(app:App)=>void
  preview:(id:string)=>HTMLCanvasElement|null
  update:()=>void
  receive:(message:Notification)=>void
  importBuild:()=>void
}
type View = SystemPage|'permission'
const milli=(value:number)=>Math.round(value*1000)

export class Phone {
  services = new Services(sessionStorage)
  private oil=this.services.oil
  get page():SystemPage { return this.oil.page() }
  canvas=document.createElement('canvas')
  private background={}
  private paint?:Paint
  private timer=0
  private updateTimer=0
  private query=''
  private summary?:string
  private pendingFrame=0
  private hits=document.createElement('div')
  constructor(private host:Host,root:HTMLElement) {
    const c=this.canvas
    c.id='system'; c.hidden=true; c.tabIndex=0; c.setAttribute('aria-label','Simulated operating system')
    this.hits.id='system-actions'
    root.append(c,this.hits)
    this.services.active=app=>supportsPlatform(app,host.get().device.os)
    this.services.changed=()=>{ this.draw(); host.update() }
    this.services.receive=(message,alert,token)=>{
      const duration=runShell(shell.receive_message,this,message,alert,token)
      if (!duration) return
      clearTimeout(this.timer)
      this.timer=window.setTimeout(()=>this.dismissBanner(token),duration)
      this.draw()
    }
    window.addEventListener('keydown',e=>runShell(shell.search_keydown,this,e,e.target instanceof HTMLInputElement),true)
  }
  get notifications():Notification[] {
    return observations.notifications(this.host.get().apps,this.services.state.notifications)
  }
  deviceChanged() { runShell(shell.reset_display,this) }
  get view():View { return this.oil.shell_view() }
  get active():boolean { return this.oil.shell_active() }
  private dismissBanner(token=this.oil.banner_id()) {
    if (this.oil.dismiss_banner(token)) { clearTimeout(this.timer); this.draw() }
  }
  refresh=()=>{
    if (!this.pendingFrame) this.pendingFrame=requestAnimationFrame(()=>{this.pendingFrame=0; this.draw()})
  }
  go=(page:SystemPage)=>runShell(shell.change_page,this,page)
  unlock() { runShell(shell.unlock_phone,this) }
  answer(granted:boolean) { runShell(shell.answer_prompt,this,granted) }
  openNotification(id?:string) { runShell(shell.open_notification,this,id) }
  key=(code:string,up=false)=>runShell(shell.dispatch,this,this.oil.shell_key(code,up),undefined)
  private search(value:string) { runShell(shell.search_apps,this,value) }
  private touch:Touch=(action,point)=>{
    const {display:m,device}=this.host.get(),pt={x:point.x*m.width/m.px,y:point.y*m.height/m.py}
    runShell(shell.dispatch,this,this.oil.shell_touch(action,milli(pt.x),milli(pt.y),milli(m.width),milli(m.height),device.os==='ios'),pt)
  }
  readonly session:Session={
    cancel:()=>this.oil.cancel_touch(),
    scroll:dy=>{this.oil.scroll_by(milli(dy));this.refresh()},
    restart:()=>this.go('home'),resize:()=>this.draw(),framebuffer:()=>this.canvas,
    capture:()=>readShell(shell.capture_phone,this)??null,
    inspect:()=>({...this.paint!.inspect(),description:this.summary}),
    key:this.key,touch:this.touch,sound:()=>{},dispose:()=>{},text:v=>this.search(v),
  }
  draw() {
    const c=this.canvas
    clearTimeout(this.updateTimer)
    c.hidden=this.hits.hidden=!this.active
    this.hits.replaceChildren()
    this.oil.set_max(0)
    if (c.hidden) { this.paint=undefined; return }
    const {device,display,apps}=this.host.get(),{hardware:hw,badges,notifications}=this.services.state
    const p=this.paint=new Paint(c,display)
    const summary=this.summary=shell.view_summary(this.view,this.page)
    c.setAttribute('aria-label',summary)
    c.style.clipPath=''
    compose(p,this,this.background,{
      apps,apple:device.os==='ios',hw,badges,go:this.go,launch:app=>this.host.launch(app),refresh:this.refresh,
    },page=>{
      const data=observations.panel(page,this.host.get(),this.query,notifications,this.services.banner)
      return {rows:{...data,phone:this,hw,prompt:this.services.prompt,names:pageNames},preview:i=>this.host.preview(data.tasks[i].id)}
    })
    for (const control of p.controls) {
      const button=document.createElement('button')
      button.setAttribute('aria-label',control.label)
      Object.assign(button.style,{left:control.x+'px',top:control.y+'px',width:control.width+'px',height:control.height+'px'})
      button.onclick=control.perform
      this.hits.append(button)
    }
    const tick=this.oil.refresh_delay(Date.now())
    if (tick) this.updateTimer=window.setTimeout(this.refresh,tick)
  }
}
