import { assertCompatible } from '../runtime/platforms.mjs'
import { ios } from './ios'
import { android } from './android'
import { compose } from './compose'
import { unity } from './unity'
import { FrameMeter } from './performance'
import { el,notice } from './dom'
import type { Services } from './services'
import type { App, Device, Display, Launch, Session } from './types'

export const engines = {android,compose,unity,ios}
export type Runtime = keyof typeof engines|'swift'
export type Task = {
  app:App, mount:HTMLElement, engine:Runtime, meter:FrameMeter, session?:Session,
  state:'loading'|'live'|'error', message:string, foreground:boolean, pending:Array<[string,string]>,
}

// Keep a mounted view and an independent execution context for each app. A
// paused task keeps its model, page and scroll offset across home / resume.
export class TaskList {
  private tasks=new Map<string,Task>()
  current?:Task
  constructor(private root:HTMLElement,private services:Services,private changed:()=>void,private home:()=>void) {}
  get recent() { return Array.from(this.tasks.values(),t=>t.app).reverse() }
  get(id:string) { return this.tasks.get(id) }
  event(id:string,name:string,value='') {
    const task=this.get(id)
    if (task?.state==='live') task.session?.event?.(name,value)
    else if (task?.state==='loading') task.pending.push([name,value])
  }
  broadcast() {
    for (const [id,task] of this.tasks) {
      if (task.state!=='live') continue
      this.event(id,'configuration',JSON.stringify(this.services.describe(id)))
    }
  }
  close(app:App) {
    const task=this.get(app.id)
    if (!task) return
    if (task===this.current) this.current=undefined
    this.tasks.delete(app.id)
    task.session?.dispose()
    task.mount.remove()
    this.services.log(app.id,'terminate')
  }
  shutdown() { for (const app of this.recent) this.close(app) }

  focus(foreground:boolean,muted:boolean) {
    const task=this.current
    if (!task || foreground===task.foreground) return
    task.foreground=foreground
    task.mount.inert=!foreground
    task.mount.classList.toggle('suspended',!foreground)
    task.session?.sound(!foreground||muted)
    if (task.state==='live') task.session?.event?.(foreground?'resume':'pause')
    this.services.log(task.app.id,foreground?'resume':'pause')
  }
  open(app:App,device:Device,display:Display,engine:Runtime,muted:boolean,force=false) {
    assertCompatible(app,device)
    let task=this.tasks.get(app.id)
    if (this.current && task!==this.current) {
      this.focus(false,muted)
      if (this.current.engine==='android') this.close(this.current.app)
    }
    if (task && (force || task.state==='error' || task.engine!==engine)) { this.close(app);task=undefined }
    if (task) {
      this.current=task
      this.tasks.delete(app.id)
      this.tasks.set(app.id,task)
      this.focus(true,muted)
      task.session?.resize(device,display)
      task.session?.key('Launch')
      this.changed()
      return
    }
    const mount=el('div',undefined,'app-slot')
    this.root.append(mount)
    const slot:Task={app,mount,engine,meter:new FrameMeter(),foreground:true,state:'loading',pending:[],
      message:engine==='android'?'Connecting to Android…':'Opening app…'}
    this.current=slot
    this.tasks.set(app.id,slot)
    const current=()=>this.get(app.id)===slot
    this.services.log(app.id,'launch',{engine,device:device.id})
    const launch:Launch={
      app,mount,device,display,muted,notice,home:()=>{ if (slot.foreground) this.home() },
      request:(key,reply)=>{if (current()) this.services.request(app,key,result=>{if(current())reply(result)})},
      post:(title,body,data)=>{if (current()) this.services.deliver(app,{title,body,data})},
      log:(kind,data)=>this.services.log(app.id,kind,data),
      source:()=>slot.meter.source(), frame:()=>slot.meter.frame(),
      ready:()=>{
        if (!current()) return
        slot.state='live'
        this.services.log(app.id,'ready')
        this.broadcast()
        for (const [name,value] of slot.pending.splice(0)) this.event(app.id,name,value)
        if (!slot.foreground) slot.session?.event?.('pause')
        if (slot===this.current) this.changed()
      },
      error:message=>{
        if (!current()) return
        slot.message=message
        slot.state='error'
        this.services.log(app.id,'error',message)
        if (slot===this.current) this.changed()
      },
    }
    try {
      if (engine==='swift') throw new Error('Rebuild the Swift runtime to load this app.')
      slot.session=engines[engine](launch)
    } catch(error) { launch.error(String(error)) }
    this.changed()
  }
}
