import { views, viewCall } from './views-wasm.mjs'
import { SwiftUI } from './swiftui.mjs'
import makeActivityCore from '../wasm/ios-activity-core.mjs'

// Pure share normalization, button role ordering, preferred-action validation
// and presentation formatting live in the zero-import Blood core. Instantiate
// lazily so guests that never present an alert avoid loading the module.
let activityCoreInstance
const activityCore=()=>activityCoreInstance??=makeActivityCore({})
const parseCoreJSON=text=>{try{return JSON.parse(text)}catch{return null}}

function shareText(value) {
  if(typeof value==='string')return value
  if(value==null)return ''
  if(typeof value==='bigint')return value.toString()
  if(typeof value==='number'||typeof value==='boolean')return String(value)
  try{return JSON.stringify(value)}catch{return String(value)}
}

function actionDescriptors(actions) {
  return (Array.isArray(actions)?actions:[]).map(action=>{
    if(action&&typeof action==='object') {
      const descriptor={
        role:action.role??action.buttonRole??'',
        title:action.title??action.text??action.label??'',
        disabled:!!action.disabled,
      }
      if(typeof action.action==='number')descriptor.action=action.action
      if(action.id!==undefined)descriptor.id=action.id
      if(typeof action.alertStyle==='number')descriptor.alertStyle=action.alertStyle
      return descriptor
    }
    return {role:String(action??''),title:''}
  })
}

export function normalizeSharePayload(payload) {
  let input=payload
  if(payload&&typeof payload==='object') {
    if(Object.hasOwn(payload,'share')&&!Object.hasOwn(payload,'value'))
      input={value:payload.share,link:!!payload.link}
    else
      input={value:payload.value,link:!!payload.link}
  } else {
    input={value:payload,link:false}
  }
  const value=shareText(input.value)
  const link=!!input.link
  const normalized=parseCoreJSON(activityCore().normalize_share_payload(JSON.stringify({value,link})))
  if(normalized&&typeof normalized==='object')return normalized
  const length=value.length
  return {value,link,kind:link?'link':'text',message:link?'Link':`Text (${length} characters)`,length,origin:''}
}

export function formatSharePresentation(payload) {
  const normalized=normalizeSharePayload(payload)
  const formatted=parseCoreJSON(activityCore().format_share_presentation(
    JSON.stringify({value:normalized.value,link:normalized.link})))
  return formatted&&typeof formatted==='object'
    ? formatted
    : {title:'Share',...normalized,copyLabel:'Copy',cancelLabel:'Cancel'}
}

export function orderAlertActions(actions) {
  const list=Array.isArray(actions)?actions:[]
  if(list.length<2)return [...list]
  const ordered=parseCoreJSON(activityCore().order_alert_actions(
    JSON.stringify(actionDescriptors(list))))
  if(!Array.isArray(ordered)||ordered.length!==list.length)return [...list]
  const result=[]
  for(const entry of ordered) {
    const index=Number(entry?.index)
    if(Number.isInteger(index)&&index>=0&&index<list.length)result.push(list[index])
  }
  return result.length===list.length?result:[...list]
}

export function validatePreferredAction(actions, preferred) {
  const list=Array.isArray(actions)?actions:[]
  const json=JSON.stringify(actionDescriptors(list))
  let result
  if(typeof preferred==='number'&&Number.isInteger(preferred)) {
    result=parseCoreJSON(activityCore().validate_preferred_action(json,preferred))
  } else {
    const reference=typeof preferred==='string'?preferred:(preferred??null)
    result=parseCoreJSON(activityCore().validate_preferred_action_ref(json,JSON.stringify(reference)))
  }
  return result&&typeof result==='object'
    ? result
    : {valid:false,index:-1,requested:typeof preferred==='number'?preferred:-1,role:'',title:'',
       reason:'invalid_actions',hasPreferred:preferred!=null}
}

export function formatAlertPresentation(alert) {
  if(!alert||typeof alert!=='object')alert={kind:'alert',title:'',message:'',elements:[]}
  const elements=(Array.isArray(alert.elements)?alert.elements:[])
    .filter(element=>!element?.kind||element.kind==='button')
  const input={
    kind:alert.kind??'alert',
    title:alert.title??'',
    message:alert.message??'',
    dialog:alert.kind==='dialog'||!!alert.dialog,
    elements:actionDescriptors(elements),
  }
  const formatted=parseCoreJSON(activityCore().format_alert_presentation(JSON.stringify(input)))
  return formatted&&typeof formatted==='object'
    ? formatted
    : {kind:alert.kind??'alert',dialog:alert.kind==='dialog',title:alert.title??'',
       message:alert.message??'',elements:[],buttons:[],buttonCount:0}
}

// Alerts have their own control surface. Evaluate nonescaping Swift builders
// during the modifier call, before their temporary stack captures disappear.
export class Alerts extends SwiftUI {
  get activeAlert() {
    return this.pendingNotice||this.pendingShare||this.modifiers.findLast(m=>m.alert&&m.shown&&m.level===this.sheets.length)
  }
  get alert() {return this.activeAlert?.alert}
  get alertPresentation() {return formatAlertPresentation(this.alert)}

  presentShare(action) {
    const normalized=normalizeSharePayload(action)
    const target=action&&typeof action==='object'
      ? {...action,share:normalized.value,link:!!normalized.link}
      : {share:normalized.value,link:!!normalized.link}
    viewCall({guest:this,action:target},views.present_share)
    // The Blood modal builder allocates action IDs and the clipboard command.
    // Keep its presentation title/actions but use the core's normalized value
    // and private preview formatting.
    const pending=this.pendingShare
    if(pending&&typeof pending==='object') {
      if(pending.alert&&typeof normalized.message==='string')pending.alert.message=normalized.message
      pending.value=normalized.value
    }
  }

  orderAlertButtons(elements) {return orderAlertActions(elements)}
  preferredActionValidation(elements,preferred) {return validatePreferredAction(elements,preferred)}
  formatPresentation(alert=this.alert) {return formatAlertPresentation(alert)}

  alertBuilder(fn,context,item) {
    const page=this.page
    const output={type:'Alert',elements:[]}
    this.page=output
    try {
      this.call(fn,{0:item,8:this.resultBuffer(),20:context,21:0})
      const buttonSlots=[]
      output.elements.forEach((element,index)=>{
        if(element?.kind==='button')buttonSlots.push(index)
      })
      if(buttonSlots.length>1) {
        const ordered=orderAlertActions(buttonSlots.map(index=>output.elements[index]))
        buttonSlots.forEach((slot,index)=>{
          if(ordered[index])output.elements[slot]=ordered[index]
        })
      }
      return output.elements
    } finally {this.page=page}
  }
}
