import { Environment } from './environment.mjs'

const geometry='[_GeometryActionModifier]y[CGFloat]GG'

// A modifier is attached to a mounted view and a stable call site. Its input
// is borrowed for the duration of the call, often from a reused stack slot.
// Keep the value, never the borrowed pointer or the previous closure context.
export class Changes extends Environment {
  lookup(p,n) {
    const meta=super.lookup(p,n)
    const entry=this.typesByAddress.get(meta),key=entry?.typeref?.key
    if(!key?.startsWith('[ModifiedContent]y')||!key.includes(geometry)||entry.geometryOffset!==undefined)return meta
    if(!key.endsWith(geometry)&&!/^\[ModifiedContent\]y(?:AAy)*(?:\[initial\]y)?\[NavigationStack\]y/.test(key))return meta
    // A scalar geometry modifier is a pair of escaping closures. Place
    // them just before the inline environment slot of an opaque wrapper.
    if(entry.size!==512)return meta
    entry.geometryOffset=entry.size-16-32
    if(key.endsWith(geometry))this.put32(meta+36,entry.geometryOffset)
    return meta
  }
  captureGeometry(meta,source) {
    const offset=this.typesByAddress.get(meta)?.geometryOffset
    if(offset===undefined)return
    const slot=source+offset
    const transform=this.ptr(slot),action=this.ptr(slot+16),code=this.image.sections.get('__text')
    if(!code||![transform,action].every(fn=>fn>=code.addr&&fn<code.addr+code.size&&!(fn%4)))return
    const measurement={transform,context:this.ptr(slot+8),action,write:this.ptr(slot+24)}
    const pane=this.splitLayout?.at(-1)
    if(pane)pane.measurement??=measurement
    else this.measureGeometry(measurement)
  }
  measureGeometry({transform,context,action,write,type},width) {
    const view=this.building
    if(!view||type&&this.typeAt(type)?.name!=='CGFloat')return
    const proxy=this.alloc(64),value=this.alloc(8),previous=this.measuringWidth
    this.measuringWidth=width
    try {
      this.call(transform,{0:proxy,8:value,20:context,21:0})
    } finally {this.measuringWidth=previous}
    this.recordChange(view,{site:transform,action,context:write,initial:true,args:type?2:1,
      meta:type||this.frameworkType('CGFloat'),value,size:8})
  }
  observeChange(name) {
    const view=this.building,action=this.x(2),meta=this.x(5)
    if(!view||!action||!meta)return
    const size=this.sizeOf(meta)
    if(size>0x10000)return
    const value=this.alloc(Math.max(8,size))
    this.copy(value,this.x(0),size)
    this.recordChange(view,{
      site:this.x(30),action,context:this.x(3),initial:!!this.x(1),
      args:name.includes('Sbyyct')?0:2,meta,witness:this.x(7),value,size,
    })
  }
  recordChange(view,change) {
    const {site,action,meta,value,initial}=change
    const key=site+'/'+action+'/'+meta
    const next=view.nextChanges??=new Map()
    if(!next.has(key))next.set(key,[])
    const slot=next.get(key)
    const old=view.changes?.get(key)?.[slot.length]
    slot.push({meta,value,size:change.size})
    if(old?this.equalChange(old,change):!initial)return
    ;(view.pendingChanges??=[]).push({...change,old:old?.value??value})
  }
  equalChange(old,next) {
    const {meta,value,witness}=next
    const type=this.typeAt(meta)?.name
    if(type==='SSSg') {
      const a=this.word(old.value+8),b=this.word(value+8)
      if(!a||!b)return a===b
      return this.strAt(old.value).normalize()===this.strAt(value).normalize()
    }
    // Opaque framework values without an Equatable implementation can
    // contain fresh handles each pass. Do not treat those as user changes.
    if(!['Sb','Bool','Si','Su','SO','SS','String','ScenePhase','CGFloat','Sd','Sf'].includes(type)
        &&!(witness&&this.tables.get(this.ptr(witness))?.requirements.has('_$sSQ2eeoiySbx_xtFZTq')))return true
    return this.sameTaskID(old,next)
  }
  deliverChanges(view) {
    const events=view.pendingChanges
    view.changes=view.nextChanges
    view.pendingChanges=view.nextChanges=undefined
    if(!events)return
    for(const {action,context,args,old,value} of events) {
      // The two-argument overload receives the new value twice on mount.
      // A geometry modifier's one-argument overload takes just the new value.
      const inputs=args===2?{0:old,1:value}:args===1?{0:value}:{}
      this.call(action,{...inputs,20:context,21:0})
    }
  }
}
