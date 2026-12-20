import {canvas,drawing,oilCall,oilPin,oilValue} from './ios-draw'
import {fixed} from './ios-oil'
import type {Element,Scene,SceneArgs} from './ios-scene'
import type {Hit,Paint} from './paint'
import type {Touch} from './types'

// One local draft per session. Oil owns the civil date, range, controls
// and gesture geometry. Only a confirmed edit crosses the worker bridge.
type Draft={node:Element,rebuild?:boolean,confirmed?:string}
export class DatePanel {
  private draft?:Draft
  private paint?:Paint
  private contact?:{hit?:Hit}
  constructor(private repaint:()=>void,private submit:(node:Element,text:string)=>void){}
  get active(){return !!this.draft}
  cancel(){this.contact=undefined}
  reset(){this.cancel();this.draft=this.paint=undefined}
  open(node:Element,scene:Scene){
    const draft=oilValue(canvas.date_open,node)
    if(!draft||!oilCall(canvas.date_current,draft,scene))return false
    this.draft=draft
    this.repaint()
    return true
  }
  reconfigure(){
    this.cancel()
    if(this.draft)this.draft.rebuild=true
  }
  frame(scene:Scene,motion=false){
    const draft=this.draft
    if(!draft)return
    if(!oilCall(canvas.date_current,draft,scene))return this.reset()
    if(!motion){
      draft.rebuild=false
      if(draft.confirmed)this.update(draft.confirmed)
    }
  }
  private update(text?:string){
    const draft=this.draft
    if(!draft)return
    // A resize can replace action IDs. A quick Done waits for the new
    // worker frame to identify the binding before posting exactly once.
    if(text&&draft.rebuild)draft.confirmed=text
    else if(text!==undefined){
      this.reset()
      if(text)this.submit(draft.node,text)
    }
    this.repaint()
  }
  draw({paint:p,dark}:SceneArgs){
    const draft=this.draft
    if(!draft)return
    this.paint=p
    p.controls=[];p.text=[]
    const {m}=p,texts:string[]=[]
    drawing(p,ui=>ui.paint_date(oilPin(draft),oilPin(this.contact),fixed(m.left),fixed(m.width-m.right),
      fixed(m.top),fixed(m.height-m.bottom),dark,oilPin(texts)),{texts,target:(id,r)=>{
        p.hit(texts[id],r.x,r.y,r.width,r.height,()=>{
          if(this.draft===draft)this.update(oilValue((d:number)=>canvas.date_choose(d,id),draft))
        })
      }})
  }
  touch:Touch=(action,point)=>{
    if(!this.draft||this.draft.confirmed||!this.paint)return
    const hit=this.paint.target(point)
    if(action==='down')this.contact={hit}
    if(!this.contact)return
    const route=oilCall((draft:number,contact:number)=>canvas.date_contact(draft,contact,action,fixed(point.x),fixed(point.y)),this.draft,this.contact)
    const chosen=this.contact.hit
    if(route!==1||hit?.label!==chosen?.label)this.contact.hit=undefined
    if(action==='up'){
      this.cancel()
      if(route===2)return this.update('')
      if(route===1&&chosen&&hit?.label===chosen.label)return hit.perform()
    }
    this.repaint()
  }
  scroll(dy:number,x?:number,y?:number){
    if(!this.draft||this.draft.confirmed||x===undefined||y===undefined)return
    this.cancel()
    oilCall((d:number)=>canvas.date_scroll(d,x,y,fixed(dy)),this.draft)
    this.repaint()
  }
  key(key:string,up?:boolean){
    if(!this.draft||up||this.draft.confirmed)return
    this.cancel()
    this.update(oilValue((d:number)=>canvas.date_key(d,key),this.draft))
  }
}
