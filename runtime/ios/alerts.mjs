import { SwiftUI } from './swiftui.mjs'

// Alerts have their own control surface. Evaluate nonescaping Swift builders
// during the modifier call, before their temporary stack captures disappear.
export class Alerts extends SwiftUI {
  get activeAlert() {
    return this.pendingShare||this.modifiers.findLast(m=>m.alert&&m.shown&&m.level===this.sheets.length)
  }
  get alert() {return this.activeAlert?.alert}

  presentShare({share,link}) {
    const value=String(share)
    let message=link?'Link':'Text ('+value.length+' characters)'
    if(link) {
      const address=URL.canParse(value)?new URL(value):null
      if(address&&['https:','http:'].includes(address.protocol))message=address.origin
    }
    // Use a separate action range so a background redraw cannot replace a
    // presented Copy or Cancel button with an unrelated guest control.
    const copy=this.nextShareAction??0x40000000
    this.nextShareAction=copy+2
    this.pendingShare={value,copy,alert:{kind:'dialog',title:'Share',message,elements:[
      {kind:'button',text:'Copy',action:copy},
      {kind:'button',text:'Cancel',role:'cancel',action:copy+1},
    ]}}
  }

  alertBuilder(fn,context,item) {
    const page=this.page
    const output={type:'Alert',elements:[]}
    this.page=output
    try {
      this.call(fn,{0:item,8:this.resultBuffer(),20:context,21:0})
      return output.elements
    } finally {this.page=page}
  }
  registerAlert(name) {
    const localized=name.includes('QrAA18LocalizedStringKey')
    const dialog=name.includes('confirmationDialog'),message=name.includes('7message')
    const base=localized?4:1
    const arg=i=>i<8?this.x(i):this.ptr(this.x('SP')+(i-8)*8)
    const mod={name:dialog?'dialog':'alert',binding:arg(base+1),owner:this.activeView,
      level:this.sheets.length,shown:!!(arg(base+2)&1)}
    this.modifiers.push(mod)
    this.put(this.x(8),this.x(20))
    if(!mod.shown)return
    let cursor=base+3+(dialog?1:0)
    let item=0
    if(name.includes('10presenting')) {
      // The presenting overload passes Optional<Data> indirectly. Its generic
      // metadata follows the closure pairs and the other generic arguments.
      item=arg(cursor++)
      const type=arg(cursor+2+(message?2:0)+2+(!localized?1:0)+(message?1:0))
      if(!this.hasPresentedItem(item,type)) {
        mod.shown=false
        return
      }
    }
    const hidden=dialog&&arg(base+3)===2
    const title=hidden?'':localized?this.str():this.strAt(this.x(0))
    const elements=this.alertBuilder(arg(cursor),arg(cursor+1),item)
    const body=message?this.alertBuilder(arg(cursor+2),arg(cursor+3),item):[]
    const buttons=elements.filter(e=>e.kind==='button')
    const needsCancel=(dialog||buttons.some(b=>b.role==='destructive'))&&!buttons.some(b=>b.role==='cancel')
    if(needsCancel||!buttons.length) {
      const action=this.actions.size+1
      this.actions.set(action,{dismiss:true})
      elements.push({kind:'button',action,text:needsCancel?'Cancel':'OK',role:needsCancel?'cancel':undefined})
    }
    mod.alert={kind:mod.name,title,message:body.map(e=>e.text).filter(Boolean).join('\n'),elements}
  }

  dismissAlert(id) {
    const mod=this.activeAlert
    if(!mod)return
    const button=mod.alert.elements.find(e=>e.kind==='button'&&(id===undefined?e.role==='cancel':e.action===id))
    if((id!==undefined&&!button)||button?.disabled)return
    if(mod===this.pendingShare) {
      this.pendingShare=undefined
      if(id===mod.copy)this.writeClipboard(mod.value)
      return
    }
    const action=button&&this.actions.get(button.action)
    this.begin()
    if(action?.action)this.call(action.action,{0:0,8:this.alloc(32),20:action.context,21:0})
    const value=this.alloc(1)
    this.put8(value,0)
    this.setBinding(mod.binding,value,1)
    mod.shown=false
    this.dirty=true
    this.dirtyFrom=mod.owner
    this.advance()
  }
  buttonRole(address) {
    if(!address)return
    const role=this.byte(address)
    return role===1?'destructive':role===2?'cancel':undefined
  }
  titledButton(name) {
    const localized=name.includes('AA18LocalizedStringKey')
    let cursor=localized?4:1
    const role=name.includes('_4role')?this.buttonRole(this.x(cursor++)):undefined
    const text=localized?this.str():this.strAt(this.x(0))
    const action=this.x(cursor),context=this.savedContext(this.x(cursor+1))
    const index=this.actions.size+1
    this.actions.set(index,{action,context})
    const ref=this.element('button',{action:index,role,children:[{kind:'text',text}]})
    this.put(this.x(8),ref,action,context)
  }
  textField(name) {
    const localized=name.includes('AA18LocalizedStringKey')
    const cursor=localized?4:1
    const label=localized?this.str():this.strAt(this.x(0))
    const kind=name.includes('SecureField')?'secure':'field'
    const ref=this.field(kind,this.x(cursor+1),label,this.str(cursor+2))
    this.put(this.x(8),ref)
  }
  dispatch(name) {
    if(/^_\$s7SwiftUI4ViewPAAE(?:5alert|18confirmationDialog)_11isPresented/.test(name))
      return this.registerAlert(name)
    if(/^_\$s7SwiftUI6ButtonVA2A4TextVRszrlE_(?:4role)?6action/.test(name))
      return this.titledButton(name)
    if(/^_\$s7SwiftUI(?:9TextField|11SecureField)VA2A\w+rlE_4text/.test(name))
      return this.textField(name)
    if(name==='_$s7SwiftUI6ButtonV4role6action5labelACyxGAA0C4RoleVSg_yycxyXEtcfC') {
      const role=this.buttonRole(this.x(0)),out=this.x(8)
      this.button(this.x(1),this.savedContext(this.x(2)),this.x(3),this.x(4),out)
      this.property(this.ptr(out)).role=role
      return
    }
    return super.dispatch(name)
  }
}
