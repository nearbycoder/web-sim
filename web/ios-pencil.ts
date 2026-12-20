import {fixed,points} from './ios-oil'
import type {IOSScroll} from './ios-scroll'
import type {Element} from './ios-scene'
import type {Hit,Paint,Rect} from './paint'
import type {Point,Touch} from './types'

export type InkStroke={points:number[],color:string,width:number}
type Surface={node:Element,box:Rect}
type Submission={id:number,serial:number,points:number[]}

// Points stay in the canvas's logical coordinate space, independent of
// the device pixel ratio. A tap with no displacement is a single dot.
function trace(ctx:CanvasRenderingContext2D,{points:curve,color,width}:InkStroke) {
  if(curve.length<2||!(width>0))return
  ctx.beginPath()
  if(curve.length===2){
    ctx.fillStyle=color
    ctx.arc(curve[0],curve[1],width/2,0,Math.PI*2)
    ctx.fill()
  }else{
    ctx.strokeStyle=color
    ctx.lineWidth=width
    ctx.moveTo(curve[0],curve[1])
    for(let i=2;i<curve.length;i+=2)ctx.lineTo(curve[i],curve[i+1])
    ctx.stroke()
  }
}

export function paintDrawing(p:Paint,node:Element,box:Rect,top:number,bottom:number,interactive:boolean,input?:PencilInput) {
  const ctx=p.ctx
  ctx.save()
  try{
    ctx.translate(box.x,box.y)
    ctx.lineCap=ctx.lineJoin='round'
    for(const stroke of node.strokes??[])trace(ctx,stroke)
    if(interactive&&input&&node.action){
      p.hit(node.accessibility||'Drawing area',box.x,top,box.width,bottom-top,()=>input.dot(node,box.width/2,(top+bottom)/2-box.y))
      input.surface(ctx,p.controls.at(-1)!,node,box)
    }
  }finally{ctx.restore()}
}

// Only the live Paint controls can receive input. Rebuilding a sheet or
// placing a dialog over it removes its drawing targets from that set.
export class PencilInput {
  private surfaces=new Map<Hit,Surface>()
  private pending=new Map<number,Submission>()
  private serial=0
  private tracking=false
  constructor(private ui:IOSScroll['ui'],private commit:(s:Submission)=>void,private repaint:()=>void){}
  begin(){this.surfaces.clear()}
  cancel(){if(this.tracking){this.tracking=false;this.ui.ink_cancel()}}
  reset(){this.cancel();this.begin();this.pending.clear()}
  acknowledge(serial:number){this.pending.delete(serial)}
  private matches({node,box}:Surface){
    return this.ui.ink_matches(node.action,fixed(box.x),fixed(box.y),fixed(box.width),fixed(box.height))
  }
  private curve(){
    const start=this.ui.ink_start()
    return Array.from(this.ui.cells.subarray(start,start+2*this.ui.ink_count()),n=>points(Number(n)))
  }
  private submit(id:number,curve:number[]){
    const message={id,serial:++this.serial,points:curve}
    // Only previews are bounded. A blocked frame must not retain an
    // unbounded history, and each completed stroke still reaches the guest.
    if(this.pending.size>=32)this.pending.delete(this.pending.keys().next().value!)
    this.pending.set(message.serial,message)
    this.commit(message)
  }
  dot(node:Element,x:number,y:number){
    if(node.action&&[...this.surfaces.values()].some(s=>s.node===node))this.submit(node.action,[x,y])
  }
  surface(ctx:CanvasRenderingContext2D,hit:Hit,node:Element,box:Rect){
    const surface={node,box}
    this.surfaces.set(hit,surface)
    const draw=(curve:number[])=>trace(ctx,{points:curve,width:node.lineWidth??3,color:node.color??'#111111'})
    for(const stroke of this.pending.values())if(stroke.id===node.action)draw(stroke.points)
    if(this.tracking&&this.matches(surface))draw(this.curve())
  }
  end(p:Paint){
    if(!this.tracking)return
    for(const [hit,surface] of this.surfaces)if(p.controls.includes(hit)&&this.matches(surface))return
    this.cancel()
  }
  touch(p:Paint,action:Parameters<Touch>[0],pos:Point){
    if(action==='down'){
      this.cancel()
      if(!this.surfaces.size)return false
      const hit=p.target(pos),s=hit&&this.surfaces.get(hit)
      if(!s)return false
      const {x,y,width,height}=s.box
      if(!this.ui.ink_begin(s.node.action,fixed(x),fixed(y),fixed(width),fixed(height),fixed(pos.x),fixed(pos.y)))return false
      this.tracking=true
    }else{
      if(!this.tracking)return false
      const id=this.ui.ink_owner()
      if(!id){this.tracking=false;return false}
      this.ui.ink_sample(fixed(pos.x),fixed(pos.y))
      if(action==='up'){
        const curve=this.curve()
        this.cancel()
        this.submit(id,curve)
      }
    }
    this.repaint()
    return true
  }
}
