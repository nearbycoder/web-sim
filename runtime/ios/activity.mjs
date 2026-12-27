import { Alerts } from './alerts.mjs'
import { textSizes } from './sheets.mjs'
import { uiClasses } from './hosted.mjs'
import { graphicsDispatch } from './graphics.mjs'
import { imageDispatch } from './image-codecs.mjs'
import { calendarDispatch } from './calendar.mjs'
import makeActivityCore from '../wasm/ios-activity-core.mjs'

// Pure classification, exclusion filtering and presentation rules live in the
// zero-import Blood core. Instantiate lazily so ordinary guests do not pay for
// the Wasm module until they use activities or alerts.
let activityCoreInstance
const activityCore=()=>activityCoreInstance??=makeActivityCore({})
const parseCoreJSON=text=>{try{return JSON.parse(text)}catch{return null}}
const defaultActivityTypes=[
  'com.apple.UIKit.activity.PostToFacebook',
  'com.apple.UIKit.activity.PostToTwitter',
  'com.apple.UIKit.activity.Message',
  'com.apple.UIKit.activity.Mail',
  'com.apple.UIKit.activity.Print',
  'com.apple.UIKit.activity.CopyToPasteboard',
  'com.apple.UIKit.activity.SaveToCameraRoll',
  'com.apple.UIKit.activity.AddToReadingList',
]

export function classifyActivityItem(kind,value) {
  return Number(activityCore().classify_activity_item(String(kind??''),String(value??'')))
}
export function classifyActivityItems(items) {
  const result=parseCoreJSON(activityCore().classify_activity_items(JSON.stringify(items??[])))
  return Array.isArray(result)?result:[]
}
export function normalizeExcludedActivityTypes(types) {
  const result=parseCoreJSON(activityCore().normalize_excluded_activity_types(JSON.stringify(types??[])))
  return Array.isArray(result)?result:[]
}
export function filterExcludedActivityTypes(candidates,excluded) {
  const result=parseCoreJSON(activityCore().filter_excluded_activities(
    JSON.stringify(candidates??[]),JSON.stringify(excluded??[])))
  return Array.isArray(result)?result:[]
}

function activityString(g,item) {
  if(typeof item==='string')return item
  if(typeof item==='number') {
    const value=g.objects.get(item)?.value
    return typeof value==='string'?value:String(value??'')
  }
  return String(item??'')
}

function activityItemDescriptor(g,item) {
  if(typeof item==='string')return {kind:'NSString',value:item}
  if(typeof item==='number') {
    const object=g.objects.get(item),value=object?.value
    if(typeof value==='string')return {kind:object?.name||'NSString',value}
    if(typeof value==='number'||typeof value==='boolean')
      return {kind:object?.name||'NSNumber',value:String(value)}
    return {kind:object?.name||'',value:''}
  }
  if(item&&typeof item==='object') {
    return {kind:item.name||item.kind||'',value:typeof item.value==='string'?item.value:''}
  }
  return {kind:'',value:item==null?'':String(item)}
}

function classifyGuestActivityItems(g,items) {
  try {
    const descriptors=items.map(item=>activityItemDescriptor(g,item))
    return classifyActivityItems(descriptors)
  } catch {return []}
}

export function activityMessage(g,obj,name,selector) {
  if(name==='UIActivityViewController') {
    const rec=g.objects.get(obj)
    if(selector==='initWithActivityItems:applicationActivities:') {
      const items=g.objects.get(g.x(2))?.value
      const activities=g.objects.get(g.x(3))?.value
      if(rec)rec.value={
        activityItems:Array.isArray(items)?[...items]:[],
        applicationActivities:Array.isArray(activities)?[...activities]:[],
        excludedActivityTypes:[],
        completionWithItemsHandler:0,
      }
      if(rec) {
        rec.value.activityItemKinds=classifyGuestActivityItems(g,rec.value.activityItems)
        rec.value.availableActivityTypes=filterExcludedActivityTypes(defaultActivityTypes,[])
      }
      g.ret(obj)
      return true
    }
    const val=(rec?.value&&typeof rec.value==='object')?rec.value:(rec?(rec.value={activityItems:[],excludedActivityTypes:[],completionWithItemsHandler:0}):{})
    switch(selector) {
      case 'activityItems':
        g.ret(g.object('NSArray',val.activityItems||[]))
        return true
      case 'excludedActivityTypes':
        g.ret(g.object('NSArray',val.excludedActivityTypes||[]))
        return true
      case 'setExcludedActivityTypes:': {
        const list=g.objects.get(g.x(2))?.value
        const entries=Array.isArray(list)?list:[]
        const names=entries.map(item=>activityString(g,item))
        let normalized=normalizeExcludedActivityTypes(names)
        const refs=[],used=new Set()
        for(const name of normalized) {
          let index=entries.findIndex((item,i)=>!used.has(i)&&activityString(g,item)===name)
          if(index<0)index=entries.findIndex((item,i)=>!used.has(i)&&activityString(g,item).trim()===name)
          if(index>=0) {
            used.add(index)
            refs.push(entries[index])
          } else {
            refs.push(g.object('NSString',name))
          }
        }
        val.excludedActivityTypes=refs
        val.excludedActivityNames=normalized
        val.availableActivityTypes=filterExcludedActivityTypes(defaultActivityTypes,normalized)
        return true
      }
      case 'completionWithItemsHandler':
        g.ret(val.completionWithItemsHandler||0)
        return true
      case 'setCompletionWithItemsHandler:':
        val.completionWithItemsHandler=g.x(2)
        return true
      case 'popoverPresentationController':
        val.popover??=g.object('UIPopoverPresentationController',{})
        g.ret(val.popover)
        return true
      default:
        return false
    }
  }
  if(name==='UIPopoverPresentationController') {
    const rec=g.objects.get(obj)
    const val=(rec?.value&&typeof rec.value==='object')?rec.value:(rec?(rec.value={}):{})
    switch(selector) {
      case 'setSourceView:': val.sourceView=g.x(2); return true
      case 'setSourceRect:': val.sourceRect=[g.double(0),g.double(1),g.double(2),g.double(3)]; return true
      case 'setBarButtonItem:': val.barButtonItem=g.x(2); return true
      case 'setPermittedArrowDirections:': val.permittedArrowDirections=g.x(2); return true
      default: return false
    }
  }
  if(name==='NSUserActivity') {
    const rec=g.objects.get(obj)
    if(selector==='initWithActivityType:') {
      const type=g.objects.get(g.x(2))?.value||''
      if(rec)rec.value={activityType:type,title:'',userInfo:{},webpageURL:null,eligibleForSearch:false,eligibleForHandoff:true,current:false}
      g.ret(obj)
      return true
    }
    const val=(rec?.value&&typeof rec.value==='object')?rec.value:(rec?(rec.value={activityType:'',title:'',userInfo:{}}):{})
    switch(selector) {
      case 'activityType': g.ret(g.object('NSString',val.activityType||'')); return true
      case 'title': g.ret(val.title?g.object('NSString',val.title):0); return true
      case 'setTitle:': val.title=g.objects.get(g.x(2))?.value??''; return true
      case 'userInfo': g.ret(g.object('NSDictionary',{...(val.userInfo||{})})); return true
      case 'setUserInfo:': {
        const info=g.objects.get(g.x(2))?.value
        val.userInfo=info&&typeof info==='object'?{...info}:{}
        return true
      }
      case 'webpageURL': g.ret(val.webpageURL?g.object('NSURL',val.webpageURL):0); return true
      case 'setWebpageURL:': val.webpageURL=g.objects.get(g.x(2))?.value??null; return true
      case 'isEligibleForSearch': g.ret(val.eligibleForSearch?1:0); return true
      case 'setEligibleForSearch:': val.eligibleForSearch=!!g.x(2); return true
      case 'isEligibleForHandoff': g.ret(val.eligibleForHandoff!==false?1:0); return true
      case 'setEligibleForHandoff:': val.eligibleForHandoff=!!g.x(2); return true
      case 'becomeCurrent': val.current=true; return true
      case 'invalidate': val.current=false; return true
      default: return false
    }
  }
  return false
}

export class Activity extends Alerts {
  constructor(...args) {
    super(...args)
    for(const [name,address] of this.symbols) {
      if(!name.startsWith('_$s7SwiftUI4FontV'))continue
      const tag=uiClasses.font_tag(name)
      if(tag)this.put32(address,tag)
    }
  }

  dispatch(name) {
    if(name==='_$s7SwiftUI4FontV6system_6design6weightA2C9TextStyleO_AC6DesignOSgAC6WeightVSgtFZ') {
      const style=this.byte(this.x(0)),design=this.byte(this.x(1))
      return this.ret(this.object('Font',{family:uiClasses.font_family(style,design),size:textSizes[uiClasses.font_style(style)]}))
    }
    if(graphicsDispatch(this,name))return
    if(imageDispatch(this,name))return
    if(calendarDispatch(this,name))return
    return super.dispatch(name)
  }
}
