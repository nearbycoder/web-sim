import { supportsPlatform } from '../runtime/platforms.mjs'
import { appArt, glyph, launcher, pageNames, status, time, type SystemPage } from './launcher'
import { Paint, inside, wallpaper } from './paint'
import { Services, type Notification, type Permission } from './services'
import type { App, Device, Display, Point, Session, Touch } from './types'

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
const accent='#0876f6'
const clamp=(v:number,max:number)=>Math.max(0,Math.min(max,v))

export class Phone {
  page:SystemPage='app'
  services = new Services(sessionStorage)
  canvas=document.createElement('canvas')
  private bg?:HTMLCanvasElement
  private bgKey=''
  private paint?:Paint
  private banner?:Notification
  private timer=0
  private updateTimer=0
  private scroll=0
  private max=0
  private query=''
  private start?:Point
  private startOffset=0
  private summary?:string
  private pendingFrame=0
  private lockedPage:SystemPage='home'
  private taskIndex=0
  private clockStart=0
  private elapsed=0
  private hits=document.createElement('div')
  constructor(private host:Host,root:HTMLElement) {
    const c=this.canvas
    c.id='system'
    c.hidden=true
    c.tabIndex=0
    c.setAttribute('aria-label','Simulated operating system')
    this.hits.id='system-actions'
    root.append(c,this.hits)
    this.services.active=app=>supportsPlatform(app,host.get().device.os)
    this.services.changed=()=>{ this.draw(); host.update() }
    this.services.receive=message=>{
      host.receive(message)
      if (!host.get().apps.some(a=>a.id===message.app)) return
      if (!this.services.state.hardware.quiet && !['lock','notifications'].includes(this.page) && !this.services.prompt) {
        this.banner=message
        clearTimeout(this.timer)
        this.timer=window.setTimeout(()=>this.dismissBanner(),4800)
      }
      this.draw()
    }
    const gesture=(e:PointerEvent)=>{
      if (e.type==='pointerdown') c.setPointerCapture(e.pointerId)
      const r=c.getBoundingClientRect()
      this.touch(e.type==='pointerdown' ? 'down' : e.type==='pointermove'?'move':'up',
        {x:(e.clientX-r.left)*c.width/r.width,y:(e.clientY-r.top)*c.height/r.height})
    }
    c.addEventListener('pointerdown',gesture)
    c.addEventListener('pointermove',gesture)
    c.addEventListener('pointerup',gesture)
    c.onpointercancel=()=>{this.start=undefined}
    c.onwheel=e=>{e.preventDefault();this.scroll=clamp(this.scroll+e.deltaY,this.max);this.refresh()}
    window.addEventListener('keydown',e=>{
      if (this.page!=='library' || e.metaKey || e.ctrlKey || e.altKey || e.target instanceof HTMLInputElement) return
      if (e.key.length===1 || ['Backspace','Enter'].includes(e.key)) {
        e.stopImmediatePropagation();e.preventDefault()
        if (e.key==='Enter') return this.paint?.controls.find(c=>c.label.startsWith('Open '))?.perform()
        this.search(e.key==='Backspace'?this.query.slice(0,-1):this.query+e.key)
      }
    },true)
  }
  get notifications() {
    const ids=new Set(this.host.get().apps.map(app=>app.id))
    return this.services.state.notifications.filter(n=>ids.has(n.app))
  }
  deviceChanged() {
    this.services.updatePrompts()
    if (this.banner && !this.host.get().apps.some(a=>a.id===this.banner?.app)) this.banner=undefined
    this.taskIndex=0
    this.scroll=0
  }
  get view():View { return this.services.prompt ? 'permission':this.page }
  get active() { return this.view!=='app' || !!this.banner }
  private dismissBanner() { this.banner=undefined; clearTimeout(this.timer);this.draw() }
  refresh=()=>{
    if (this.pendingFrame) return
    this.pendingFrame=requestAnimationFrame(()=>{this.pendingFrame=0; this.draw()})
  }
  go=(requested:SystemPage)=>{
    if (this.services.prompt) {
      if (requested==='app') return
      this.answer(false)
    }
    let next=requested
    const last=this.page
    if (next==='app' && !this.host.get().session) next='home'
    if (next==='lock' && last!=='lock') this.lockedPage=last
    this.banner=undefined
    this.page=next
    this.query=''
    this.scroll=0
    this.taskIndex=0
    this.services.log('system','screen',next)
    this.host.screen(next,last)
    this.draw()
  }
  unlock() { if (this.page==='lock') this.go(this.lockedPage) }
  answer(granted:boolean) {
    const prompt=this.services.prompt
    if (!prompt) throw new Error('No permission prompt is open.')
    this.services.decide(prompt.app,prompt.permission,granted?'granted':'denied')
  }
  private open=(item:Notification)=>{
    const app=this.host.get().apps.find(a=>a.id===item.app)
    if (!app) throw new Error('App is no longer installed.')
    this.banner=undefined
    this.host.launch(app,this.services.open(item.id))
  }
  openNotification(id?:string) {
    const item=this.notifications.find(n=>!id||n.id===id)
    if (!item) throw new Error('Notification not found.')
    this.open(item)
  }
  key=(code:string,up=false)=>{
    if (up) return
    if (this.view==='permission') {
      if (code==='Back'||code==='Escape') this.answer(false)
      return
    }
    if (code==='Lock') return this.page==='lock'?this.unlock():this.go('lock')
    if (this.page==='lock') { if (code==='Enter') this.unlock();return }
    if (code==='Home') return this.go('home')
    if (code==='Recents') return this.go(this.page==='recents'?'app':'recents')
    if (code==='Notifications') return this.go('notifications')
    if (code==='Launch') return this.go('app')
    if (code==='Back'||code==='Escape') {
      if (this.banner) return this.dismissBanner()
      if (this.page!=='app') this.go(this.page==='recents'?'app':'home')
    }
    if (this.page==='recents' && ['ArrowLeft','ArrowRight'].includes(code)) {
      this.taskIndex=clamp(this.taskIndex+(code==='ArrowRight'?1:-1),this.host.get().tasks.length-1)
      this.draw()
    }
  }
  private search(value:string) {
    if (this.page!=='library') throw new Error('Open Apps to search.')
    this.query=value.slice(0,80)
    this.scroll=0
    this.draw()
  }
  private touch:Touch=(action,point)=>{
    const m=this.host.get().display
    const pt={x:point.x*m.width/m.px,y:point.y*m.height/m.py}
    if (action==='down') {this.start=pt;this.startOffset=this.scroll;return}
    const start=this.start
    if (!start) return
    const dx=pt.x-start.x,dy=pt.y-start.y
    if (action==='move') {
      if (this.max>0 && Math.abs(dy)>6) {this.scroll=clamp(this.startOffset-dy,this.max);this.refresh()}
      return
    }
    this.start=undefined
    if (Math.hypot(dx,dy)<13) {
      const target=this.paint?.controls.slice().reverse().find(hit=>inside(pt,hit))
      if (target) target.perform()
      else if (this.banner) this.dismissBanner()
      return
    }
    if (this.view==='permission') return
    if (this.banner) return this.dismissBanner()
    if (dx>48 && Math.abs(dx)>Math.abs(dy) && !['recents','home','lock'].includes(this.page)) this.go('home')
    else if (this.page==='home' && dx< -50 && -dx>Math.abs(dy)) this.go('library')
    else if (this.page==='recents' && Math.abs(dx)>45) {
      this.taskIndex=clamp(this.taskIndex+(dx<0?1:-1),this.host.get().tasks.length-1)
      this.draw()
    } else if (dy< -36 && this.page==='lock') this.unlock()
    else if (dy< -46 && this.page==='recents' && start.y<m.height-50) {
      const task=this.host.get().tasks[this.taskIndex]
      if (task) this.host.close(task)
      this.draw()
    } else if (dy>45 && this.page==='notifications') this.go('quick')
    else if (dy>45 && (start.y<65||this.page==='home')&&this.page!=='lock') this.go(this.host.get().device.os==='ios'&&start.x>m.width*.56?'quick':'notifications')
    else if (dy< -44 && ['notifications','quick'].includes(this.page) && !this.max) this.go('home')
    else if (dy< -44 && this.page==='home' && this.max===0) this.go('library')
    else if (dy< -44 && start.y>m.height-45) this.go('home')
  }
  private source() { return this.host.get().session?.capture() }
  private capture=()=>{
    if (this.page!=='app' || this.view==='permission') return this.canvas
    if (!this.banner) return this.source() || null
    const current=this.source()
    if (!current) return this.canvas
    const result=document.createElement('canvas')
    result.width=this.canvas.width; result.height=this.canvas.height
    const c=result.getContext('2d')!
    c.drawImage(current,0,0,result.width,result.height);c.drawImage(this.canvas,0,0)
    return result
  }
  readonly session:Session={
    cancel:()=>{this.start=undefined},
    scroll:dy=>{this.scroll=clamp(this.scroll+dy,this.max);this.refresh()},
    restart:()=>this.go('home'),resize:()=>this.draw(),capture:this.capture,
    inspect:()=>({...this.paint!.inspect(),description:this.summary}),
    key:this.key,touch:this.touch,sound:()=>{},dispose:()=>{},text:v=>this.search(v),
  }
  draw() {
    const c=this.canvas
    clearTimeout(this.updateTimer)
    c.hidden=!this.active
    this.hits.hidden=!this.active
    this.hits.replaceChildren()
    this.max=0
    if (!this.active) { this.paint=undefined; return }
    const {device,display:m,apps}=this.host.get()
    const w=m.width,h=m.height,apple=device.os==='ios'
    const p=this.paint=new Paint(c,m), hw=this.services.state.hardware
    this.summary=this.view==='permission'?'Permission':pageNames[this.page]
    c.setAttribute('aria-label',this.summary)
    c.style.clipPath=''
    const overlay=this.view==='app'
    if (this.page==='home'||this.page==='lock'||this.page==='recents') {
      const key=device.os+w+'x'+h+'_'+m.scale
      if (!this.bg||this.bgKey!==key) {this.bg=wallpaper(m,apple);this.bgKey=key}
      p.image(this.bg,0,0,w,h)
      if (hw.dark) p.box(0,0,w,h,0,'#02041139')
    }
    if (this.page==='home') this.max=launcher(p,{
      apps,apple,hw,badges:this.services.state.badges,go:this.go,
      launch:app=>this.host.launch(app),refresh:this.refresh,
    },this.scroll)
    else if (this.page==='lock') this.lockScreen(p,apple)
    else if (this.page==='recents') this.recents(p,apple)
    else if (this.page!=='app') this.subpage(p,apple)
    if (this.page!=='app') {
      const light=['home','recents','lock'].includes(this.page) || hw.dark
      status(p,m,apple,hw,light?'#fff':'#16161a',this.page==='lock')
      if (this.page!=='lock') {
        p.hit('Home',w*.28,h-19,w*.44,19,()=>this.go('home'))
        if (this.page!=='notifications') p.hit('Notification Center',0,0,w,Math.max(13,m.top-4),()=>this.go('notifications'))
      }
    }
    if (this.view==='permission') this.dialog(p,apple)
    else if (this.banner) {
      const top=Math.max(12,m.top)
      this.message(p,this.banner,top,apple)
      if (overlay) c.style.clipPath='inset(0 0 calc(100% - '+(top+85)+'px) 0)'
    }
    for (const control of p.controls) {
      const button=document.createElement('button')
      button.setAttribute('aria-label',control.label)
      Object.assign(button.style,{left:control.x+'px',top:control.y+'px',width:control.width+'px',height:control.height+'px'})
      button.onclick=control.perform
      this.hits.append(button)
    }
    if (this.page==='home'||this.page==='clock'||this.page==='lock') {
      this.updateTimer=window.setTimeout(this.refresh,this.page==='clock'&&this.clockStart?100:1000-Date.now()%1000)
    }
  }

  private dialog(p:Paint,apple:boolean) {
    const prompt=this.services.prompt!, {width:w,height:h}=p.m
    if (this.page==='app') {
      const screen=this.source()
      if (screen) p.image(screen,0,0,w,h)
    }
    p.controls=[];p.text=[]
    p.box(0,0,w,h,0,'#03051376')
    const width=Math.min(w-32,apple?285:340), height=apple?182:215
    const x=(w-width)/2,y=(h-height)/2,cx=w/2
    const copy:Record<Permission,string>={notifications:'send you notifications',location:'access your location',
      camera:'use your camera',microphone:'use your microphone',contacts:'access your contacts'}
    p.box(x,y,width,height,apple?16:28,apple?'#fafafbf9':'#f4f0fa')
    appArt(p,prompt.app,cx-17,y+15,34,apple,this.refresh)
    p.wrap('Allow '+prompt.app.title+' to '+copy[prompt.permission]+'?',cx,y+72,width-36,apple?16:17,650,'#19191e')
    if (apple) {
      p.label('You can change this in Settings.',cx,y+116,12,430,'#45454a','center',width-20)
      p.line(x,y+136,x+width,y+136,'#c5c5c8',.7)
      p.line(cx,y+136,cx,y+182,'#c5c5c8',.7)
    }
    const options=apple?['Don’t Allow','Allow']:['Allow','Don’t allow']
    options.forEach((label,i)=>{
      const bx=apple?x+i*width/2:x+18,by=y+(apple?137:111+i*47),bw=apple?width/2:width-36
      if (!apple) p.box(bx,by,bw,42,22,i?'#e7e2f4':'#e0dbff')
      const yes=label==='Allow'
      p.label(label,bx+bw/2,by+22,apple?16:14,yes?610:480,apple?accent:'#3e3369','center')
      p.hit(yes?'Allow':'Deny',bx,by,bw,44,()=>this.answer(yes))
    })
  }

  private message(p:Paint,item:Notification,y:number,apple:boolean) {
    const {display:m,apps}=this.host.get()
    const app=apps.find(a=>a.id===item.app)
    if (!app) return
    const width=Math.min(520,m.width-m.left-m.right-26),x=m.left+(m.width-m.left-m.right-width)/2
    p.box(x,y,width,78,apple?22:18,item.read?'#e6e9f0ea':'#fffffff4','#ffffff9a')
    appArt(p,app,x+14,y+19,40,apple,this.refresh)
    p.label(item.title,x+65,y+26,14,680,'#17181f','left',width-125)
    p.label(time(new Date(item.time)),x+width-14,y+26,11,500,'#737780','right')
    p.label(item.body||app.title,x+65,y+50,13,430,'#444550','left',width-82)
    p.hit('Open '+item.title,x,y,width,78,()=>this.open(item))
  }

  private lockScreen(p:Paint,apple:boolean) {
    const {width:w,height:h,top}=p.m,now=new Date()
    p.box(0,0,w,h,0,'#00072028')
    const y=Math.max(28,top+18)
    glyph(p,'lock',w/2,y,18,'white',this.refresh)
    p.label(now.toLocaleDateString('en-US',{weekday:'long',month:'long',day:'numeric'}),w/2,y+36,17,520,'white','center',w-38)
    const size=Math.min(h*.135,120,w*.238)
    p.label(time(),w/2,y+53+size*.48,size,apple?650:430,'white','center',w*.88)
    const notifications=this.notifications.filter(n=>!n.read)
    const firstY=Math.max(y+size+80,h-62-88*notifications.length)
    for (const [i,item] of notifications.entries()) {
      if (firstY+88*i+78>h-58) break
      this.message(p,item,firstY+88*i,apple)
    }
    p.label('Swipe up to unlock',w/2,h-35,14,530,'#fff','center')
    p.hit('Unlock',w/2-105,h-58,210,58,()=>this.unlock())
  }

  private recents(p:Paint,apple:boolean) {
    const {tasks,display:m}=this.host.get()
    const w=m.width,h=m.height
    p.box(0,0,w,h,0,'#12162899')
    if (!tasks.length) {p.label('No recent apps',w/2,h/2,19,560,'white','center');return}
    this.taskIndex=clamp(this.taskIndex,tasks.length-1)
    const cardW=Math.min(w*.72,(h-134)*w/h),cardH=cardW*h/w
    const top=(h-cardH)/2+8
    tasks.forEach((app,i)=>{
      const x=(w-cardW)/2+(i-this.taskIndex)*(cardW+18)
      if (x>=w||x+cardW<=0) return
      appArt(p,app,x+5,top-38,28,apple,this.refresh)
      p.label(app.title,x+42,top-24,14,590,'white','left',cardW-65)
      p.box(x,top,cardW,cardH,20,'#f8f8fa')
      const preview=this.host.preview(app.id)
      if (preview) {
        const f=Math.min(cardW/preview.width,cardH/preview.height)
        const cw=preview.width*f,ch=preview.height*f
        p.image(preview,x+(cardW-cw)/2,top+(cardH-ch)/2,cw,ch,19)
      } else appArt(p,app,x+cardW/2-26,top+cardH/2-26,52,apple,this.refresh)
      if (i===this.taskIndex) {
        p.hit('Resume '+app.title,x,top,cardW,cardH,()=>this.host.launch(app))
        p.label('×',x+cardW-8,top-25,24,460,'white','right')
        p.hit('Close '+app.title,x+cardW-35,top-44,39,44,()=>{this.host.close(app);this.draw()})
      } else p.hit('Switch to '+app.title,Math.max(0,x),top,Math.min(w,x+cardW)-Math.max(0,x),cardH,()=>{this.taskIndex=i;this.draw()})
    })
    p.label((this.taskIndex+1)+' of '+tasks.length,w/2,h-34,13,530,'white','center')
  }


  private subpage(p:Paint,apple:boolean) {
    const {display:m,apps,available}=this.host.get()
    const hw=this.services.state.hardware, dark=hw.dark
    const w=m.width,h=m.height,x=m.left+(w-m.left-m.right)/2
    const width=Math.min(580,w-m.left-m.right-32),left=x-width/2,right=x+width/2
    const ink=dark?'#f4f5f9':'#191a20',muted=dark?'#b0b2bc':'#686b77',card=dark?'#24242b':'#fff'
    const tint=apple?(dark?'#579fff':accent):(dark?'#a4c5ff':'#225fa5')
    p.box(0,0,w,h,0,dark?'#111115':apple?'#f2f2f7':'#edf1f7')
    const titleY=Math.max(24,m.top+22)
    p.label('‹ Home',left,titleY,16,540,tint)
    p.hit('Back to Home',left-8,titleY-20,98,42,()=>this.go('home'))
    const title=this.page==='library'?(apple?'App Library':'All apps'):pageNames[this.page]
    p.label(title,left,titleY+47,apple?30:29,apple?715:520,ink)
    const first=titleY+78, last=h-Math.max(18,m.bottom)
    p.ctx.save();p.ctx.beginPath();p.ctx.rect(0,first,w,last-first);p.ctx.clip()
    let y=first-this.scroll
    const visible=(height:number)=>y+height/2>=first&&y+height/2<last
    const row=(label:string,value:string|boolean,perform:()=>void,app?:App,customLabel?:string)=>{
      const body=app?66:55
      p.box(left,y,width,body,apple?14:19,card)
      if (app) appArt(p,app,left+13,y+12,42,apple,this.refresh)
      const xText=left+(app?68:17)
      p.label(label,xText,y+body/2,15,520,ink,'left',right-xText-116)
      if (typeof value==='boolean') {
        p.box(right-65,y+13,49,29,15,value?apple?'#31bd63':'#1559aa':'#a1a3ad')
        p.box(right-(value?43:62),y+16,23,23,12,'#fff')
      } else p.label(value,right-17,y+body/2,14,580,tint,'right',99)
      if (visible(body)) p.hit(customLabel||label,left,Math.max(first,y),width,Math.min(last,y+body)-Math.max(first,y),perform)
      y+=body+6
    }
    const section=(title:string)=>{
      p.label(title.toUpperCase(),left+6,y+20,11.5,630,muted,'left',width-12)
      y+=38
    }
    if (this.page==='settings' || this.page==='quick') {
      section('Device')
      for (const [key,title] of [['airplane','Airplane mode'],['wifi','Wi-Fi'],['online','Network available'],['dark','Dark appearance'],['quiet','Do not disturb'],['reduceMotion','Reduce motion']] as const) {
        row(title,hw[key],()=>this.services.configure({[key]:!hw[key]}))
      }
      if(this.page==='quick') row('All settings','›',()=>this.go('settings'))
      if(this.page==='settings') section('Notifications')
      if(this.page==='settings') for (const app of apps) {
        const granted=this.services.decision(app.id,'notifications')==='granted'
        row(app.title,granted,()=>this.services.decide(app,'notifications',granted?'denied':'granted'),app,app.title+' notifications')
      }
    }
    if (this.page==='notifications') {
      const list=this.notifications
      if (!list.length) p.label('No notifications',x,h*.54,17,530,muted,'center')
      else {
        p.label('Clear all',right-4,titleY,15,530,tint,'right')
        p.hit('Clear all',right-84,titleY-20,88,42,()=>this.services.clear(new Set(apps.map(app=>app.id))))
      }
      for (const item of list) {
        if (visible(78)) this.message(p,item,y,apple)
        y+=86
      }
    }
    if (this.page==='library') {
      p.box(left,y,width,44,apple?13:23,dark?'#2a2c36':'#dde3ee')
      p.label(this.query||'Search apps',left+17,y+22,15,490,this.query?ink:muted)
      if (this.query) {
        p.label('×',right-22,y+22,19,520,muted,'center')
        p.hit('Clear search',right-48,y,48,44,()=>this.search(''))
      }
      y+=52
      const filter=(a:App)=>a.title.toLowerCase().includes(this.query.toLowerCase())
      section('Installed')
      for (const a of apps.filter(filter)) row(a.title,'Open',()=>this.host.launch(a),a,'Open '+a.title)
      const more=available.filter(a=>!apps.some(b=>b.id===a.id)&&filter(a))
      if (more.length) {
        section('Available')
        for (const a of more) row(a.title,'Install',()=>this.host.install(a),a,'Install '+a.title)
      }
      if(apple) {
        section('Local builds')
        row('Install app','Choose file',this.host.importBuild)
      }
    }
    if (this.page==='clock') {
      p.label(new Date().toLocaleDateString('en-US',{dateStyle:'full'}),x,y+30,16,570,ink,'center',width-16)
      p.label(time(),x,y+93,59,530,ink,'center')
      y+=146
      section('Stopwatch')
      const duration=this.elapsed+(this.clockStart?performance.now()-this.clockStart:0)
      const format=(n:number)=>String(Math.floor(n)).padStart(2,'0')
      p.label(format(duration/60000)+':'+format(duration/1000%60)+'.'+Math.floor(duration/100%10),x,y+45,46,420,ink,'center')
      y+=90
      row(this.clockStart?'Stop':'Start','',()=>{
        if (this.clockStart) {this.elapsed=duration;this.clockStart=0} else this.clockStart=performance.now()
        this.draw()
      })
      row('Reset','',()=>{this.clockStart=0;this.elapsed=0;this.draw()})
    }
    this.max=Math.max(0,y+this.scroll-last+5)
    if (this.scroll>this.max) {this.scroll=this.max;this.refresh()}
    p.ctx.restore()
  }
}
