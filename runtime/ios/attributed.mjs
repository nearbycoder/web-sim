import { views, viewCall } from './views-wasm.mjs'
import { InlineContent } from './inline-content.mjs'
import { calendarMessage } from './calendar.mjs'
import { numberMessage } from './numbers.mjs'
import { bundleMessage } from './resources.mjs'
import { pasteboardMessage } from './clipboard.mjs'
import { activityMessage } from './activity.mjs'

// Foundation's inline Markdown options preserve the input's line breaks.
// Block structure (headings, tables and code cells) belongs to the caller.
// Store formatting as spans so Text can be inspected without Markdown marks.
const encoder=new TextEncoder()
export function inlineMarkdown(input) {
  const result={},source=encoder.encode(input),start=2097152
  if(source.length>views.bytes.length-start)throw new Error('Attributed text exceeds the guest buffer')
  views.bytes.set(source,start)
  try {viewCall({result},views.inline_markdown,source.length)}
  finally {views.bytes.fill(0,start,start+source.length)}
  return result
}

// --- NSAttributedString, NSMutableAttributedString & NSParagraphStyle ---

function shallowEqualValue(a,b) {
  if(Object.is(a,b))return true
  if(!a||!b||typeof a!=='object'||typeof b!=='object')return false
  if(Array.isArray(a)||Array.isArray(b)) {
    if(!Array.isArray(a)||!Array.isArray(b)||a.length!==b.length)return false
    return a.every((v,i)=>shallowEqualValue(v,b[i]))
  }
  const ka=Object.keys(a),kb=Object.keys(b)
  if(ka.length!==kb.length)return false
  return ka.every(k=>Object.hasOwn(b,k)&&shallowEqualValue(a[k],b[k]))
}

function sameAttrs(a,b) {
  const ka=Object.keys(a),kb=Object.keys(b)
  if(ka.length!==kb.length)return false
  return ka.every(k=>Object.hasOwn(b,k)&&shallowEqualValue(a[k],b[k]))
}

function normalizeRuns(text,rawRuns) {
  const len=text.length
  if(len===0)return []
  const cleaned=[]
  for(const r of rawRuns||[]) {
    const start=Math.max(0,Math.min(len,r.start))
    const end=Math.max(start,Math.min(len,r.end))
    if(end>start)cleaned.push({start,end,attrs:{...(r.attrs||{})},refs:{...(r.refs||{})}})
  }
  cleaned.sort((a,b)=>a.start-b.start)
  const filled=[]
  let cursor=0
  for(const r of cleaned) {
    if(r.start>cursor)filled.push({start:cursor,end:r.start,attrs:{},refs:{}})
    const s=Math.max(cursor,r.start)
    if(r.end>s) {
      filled.push({start:s,end:r.end,attrs:r.attrs,refs:r.refs})
      cursor=r.end
    }
  }
  if(cursor<len)filled.push({start:cursor,end:len,attrs:{},refs:{}})
  const merged=[]
  for(const r of filled) {
    const prev=merged.at(-1)
    if(prev&&prev.end===r.start&&sameAttrs(prev.attrs,r.attrs)) {
      prev.end=r.end
    } else {
      merged.push(r)
    }
  }
  return merged
}

function extractDictAttrs(g,dictRef) {
  const attrs={},refs={}
  if(!dictRef)return {attrs,refs}
  const rec=g.objects.get(dictRef)
  const raw=rec?.value
  if(!raw||typeof raw!=='object')return {attrs,refs}
  for(const [k,v] of Object.entries(raw)) {
    if(v===undefined||v===null)continue
    if(rec._attrRefs&&rec._attrRefs[k]) {
      refs[k]=rec._attrRefs[k]
      attrs[k]=g.objects.get(rec._attrRefs[k])?.value??v
    } else if(typeof v==='number'&&g.objects.has(v)) {
      refs[k]=v
      attrs[k]=g.objects.get(v).value
    } else {
      attrs[k]=v
    }
  }
  return {attrs,refs}
}

function ensureAttributed(g,obj) {
  const rec=g.objects.get(obj)
  if(!rec)return {text:'',runs:[]}
  let val=rec.value
  if(!val||typeof val!=='object') {
    val={text:'',runs:[]}
    rec.value=val
    return val
  }
  if(typeof val.text!=='string')val.text=''
  if(!Array.isArray(val.runs)) {
    const initAttrs=val.attributes&&typeof val.attributes==='object'?{...val.attributes}:{}
    val.runs=val.text.length?[{start:0,end:val.text.length,attrs:initAttrs,refs:{}}]:[]
    val.runs=normalizeRuns(val.text,val.runs)
  }
  return val
}

function cloneAttributedState(state) {
  return {
    text:state.text,
    runs:state.runs.map(r=>({start:r.start,end:r.end,attrs:{...r.attrs},refs:{...r.refs}})),
  }
}

function validateRange(loc,len,total) {
  if(loc<0||len<0||loc+len>total)throw new RangeError(`NSRange {${loc}, ${len}} out of bounds for length ${total}`)
}

function splitAt(runs,pos) {
  const out=[]
  for(const r of runs) {
    if(pos>r.start&&pos<r.end) {
      out.push({start:r.start,end:pos,attrs:{...r.attrs},refs:{...r.refs}})
      out.push({start:pos,end:r.end,attrs:{...r.attrs},refs:{...r.refs}})
    } else {
      out.push({start:r.start,end:r.end,attrs:{...r.attrs},refs:{...r.refs}})
    }
  }
  return out
}

function applyRangeEdit(state,loc,len,mutator) {
  validateRange(loc,len,state.text.length)
  if(len===0)return
  const end=loc+len
  let runs=splitAt(splitAt(state.runs,loc),end)
  for(const r of runs) {
    if(r.start>=loc&&r.end<=end)mutator(r.attrs,r.refs)
  }
  state.runs=normalizeRuns(state.text,runs)
}

function boxAttrValue(g,key,val,ref) {
  if(ref&&g.objects.has(ref))return ref
  if(val===undefined||val===null)return 0
  if(/Font/i.test(key)&&typeof val==='object')return g.object('UIFont',{...val})
  if(/Color/i.test(key)&&typeof val==='string')return g.object('UIColor',val)
  if(/Link/i.test(key)&&typeof val==='string')return g.object('NSURL',val)
  if(/ParagraphStyle/i.test(key)&&typeof val==='object')return g.object('NSParagraphStyle',{...val})
  if(typeof val==='string')return g.object('NSString',val)
  if(typeof val==='number')return g.object('NSNumber',val)
  if(typeof val==='boolean')return g.object('NSNumber',val?1:0)
  if(Array.isArray(val))return g.object('NSArray',[...val])
  if(typeof val==='object')return g.object('NSDictionary',{...val})
  return 0
}

function makeAttrDict(g,run) {
  const ref=g.object('NSDictionary',{...run.attrs})
  const rec=g.objects.get(ref)
  rec._attrRefs={...run.refs}
  return ref
}

function writeRange(g,ptr,loc,len) {
  if(ptr)g.put(ptr,BigInt(loc),BigInt(len))
}

function findRunIndex(runs,index) {
  for(let i=0;i<runs.length;i++) {
    if(index>=runs[i].start&&index<runs[i].end)return i
  }
  return -1
}

const DEFAULT_PARAGRAPH_STYLE={
  alignment:4,
  lineBreakMode:0,
  lineSpacing:0,
  paragraphSpacing:0,
  paragraphSpacingBefore:0,
  firstLineHeadIndent:0,
  headIndent:0,
  tailIndent:0,
  lineHeightMultiple:0,
  minimumLineHeight:0,
  maximumLineHeight:0,
  baseWritingDirection:-1,
}

function paragraphStyleMessage(g,obj,name,selector) {
  if(selector==='defaultParagraphStyle') {
    g.ret(g.object('NSParagraphStyle',{...DEFAULT_PARAGRAPH_STYLE}))
    return true
  }
  if(selector==='init') {
    const rec=g.objects.get(obj)
    if(rec)rec.value={...DEFAULT_PARAGRAPH_STYLE}
    g.ret(obj)
    return true
  }
  const rec=g.objects.get(obj)
  const val=(rec?.value&&typeof rec.value==='object')?rec.value:(rec?(rec.value={...DEFAULT_PARAGRAPH_STYLE}):{...DEFAULT_PARAGRAPH_STYLE})
  if(selector==='copy'||selector==='copyWithZone:') {
    g.ret(g.object('NSParagraphStyle',{...val}))
    return true
  }
  if(selector==='mutableCopy'||selector==='mutableCopyWithZone:') {
    g.ret(g.object('NSMutableParagraphStyle',{...val}))
    return true
  }
  const intProps=['alignment','lineBreakMode','baseWritingDirection']
  const floatProps=['lineSpacing','paragraphSpacing','paragraphSpacingBefore','firstLineHeadIndent','headIndent','tailIndent','lineHeightMultiple','minimumLineHeight','maximumLineHeight']
  if(intProps.includes(selector)) {
    g.ret(BigInt.asUintN(64,BigInt(val[selector]??DEFAULT_PARAGRAPH_STYLE[selector])))
    return true
  }
  if(floatProps.includes(selector)) {
    g.double(0,val[selector]??0)
    return true
  }
  if(name==='NSMutableParagraphStyle'&&selector.startsWith('set')&&selector.endsWith(':')) {
    const prop=selector[3].toLowerCase()+selector.slice(4,-1)
    if(intProps.includes(prop)){val[prop]=Number(BigInt.asIntN(64,g.reg(2)));return true}
    if(floatProps.includes(prop)){val[prop]=g.double(0);return true}
  }
  return false
}

export function attributedStringMessage(g,obj,name,selector) {
  if(name==='NSParagraphStyle'||name==='NSMutableParagraphStyle') {
    return paragraphStyleMessage(g,obj,name,selector)
  }
  if(name==='NSDictionary') {
    const rec=g.objects.get(obj)
    if(rec?._attrRefs&&(selector==='objectForKey:'||selector==='objectForKeyedSubscript:')) {
      const key=g.objects.get(g.x(2))?.value
      if(typeof key==='string'&&Object.hasOwn(rec.value,key)) {
        g.ret(boxAttrValue(g,key,rec.value[key],rec._attrRefs[key]))
        return true
      }
      g.ret(0)
      return true
    }
    return false
  }
  if(name!=='NSAttributedString'&&name!=='NSMutableAttributedString')return false

  const isMutable=name==='NSMutableAttributedString'

  switch(selector) {
    case 'init': {
      g.objects.get(obj).value={text:'',runs:[]}
      g.ret(obj)
      return true
    }
    case 'initWithString:': {
      const text=g.objects.get(g.x(2))?.value
      const str=typeof text==='string'?text:''
      g.objects.get(obj).value={text:str,runs:normalizeRuns(str,str.length?[{start:0,end:str.length,attrs:{},refs:{}}]:[])}
      g.ret(obj)
      return true
    }
    case 'initWithString:attributes:': {
      const text=g.objects.get(g.x(2))?.value
      const str=typeof text==='string'?text:''
      const {attrs,refs}=extractDictAttrs(g,g.x(3))
      g.objects.get(obj).value={
        text:str,
        attributes:attrs,
        runs:normalizeRuns(str,str.length?[{start:0,end:str.length,attrs,refs}]:[]),
      }
      g.ret(obj)
      return true
    }
    case 'initWithAttributedString:': {
      const other=g.x(2)?ensureAttributed(g,g.x(2)):{text:'',runs:[]}
      g.objects.get(obj).value=cloneAttributedState(other)
      g.ret(obj)
      return true
    }
    case 'string':
    case 'mutableString': {
      const state=ensureAttributed(g,obj)
      g.ret(g.object('NSString',state.text))
      return true
    }
    case 'length': {
      const state=ensureAttributed(g,obj)
      g.ret(state.text.length)
      return true
    }
    case 'attributesAtIndex:effectiveRange:':
    case 'attributesAtIndex:longestEffectiveRange:inRange:': {
      const state=ensureAttributed(g,obj)
      const index=g.x(2),outRange=g.x(3)
      if(index<0||index>=state.text.length)throw new RangeError(`Index ${index} out of bounds for length ${state.text.length}`)
      const idx=findRunIndex(state.runs,index)
      const run=state.runs[idx]
      let start=run.start,end=run.end
      if(selector.includes('longestEffectiveRange:')) {
        const limitLoc=g.x(4),limitLen=g.x(5)
        validateRange(limitLoc,limitLen,state.text.length)
        start=Math.max(start,limitLoc)
        end=Math.min(end,limitLoc+limitLen)
      }
      writeRange(g,outRange,start,end-start)
      g.ret(makeAttrDict(g,run))
      return true
    }
    case 'attribute:atIndex:effectiveRange:':
    case 'attribute:atIndex:longestEffectiveRange:inRange:': {
      const state=ensureAttributed(g,obj)
      const attrName=g.objects.get(g.x(2))?.value
      const index=g.x(3),outRange=g.x(4)
      if(index<0||index>=state.text.length)throw new RangeError(`Index ${index} out of bounds for length ${state.text.length}`)
      const idx=findRunIndex(state.runs,index)
      const run=state.runs[idx]
      const has=typeof attrName==='string'&&Object.hasOwn(run.attrs,attrName)
      const targetVal=has?run.attrs[attrName]:undefined
      // Expand across adjacent runs that share the exact same value for this single attribute.
      let start=run.start,end=run.end
      for(let i=idx-1;i>=0;i--) {
        const r=state.runs[i]
        const rHas=typeof attrName==='string'&&Object.hasOwn(r.attrs,attrName)
        if(rHas!==has||(has&&!shallowEqualValue(r.attrs[attrName],targetVal)))break
        start=r.start
      }
      for(let i=idx+1;i<state.runs.length;i++) {
        const r=state.runs[i]
        const rHas=typeof attrName==='string'&&Object.hasOwn(r.attrs,attrName)
        if(rHas!==has||(has&&!shallowEqualValue(r.attrs[attrName],targetVal)))break
        end=r.end
      }
      if(selector.includes('longestEffectiveRange:')) {
        const limitLoc=g.x(5),limitLen=g.x(6)
        validateRange(limitLoc,limitLen,state.text.length)
        start=Math.max(start,limitLoc)
        end=Math.min(end,limitLoc+limitLen)
      }
      writeRange(g,outRange,start,end-start)
      g.ret(has?boxAttrValue(g,attrName,targetVal,run.refs[attrName]):0)
      return true
    }
    case 'attributedSubstringFromRange:': {
      const state=ensureAttributed(g,obj)
      const loc=g.x(2),len=g.x(3)
      validateRange(loc,len,state.text.length)
      const subText=state.text.slice(loc,loc+len)
      const end=loc+len
      const subRuns=[]
      for(const r of state.runs) {
        const s=Math.max(loc,r.start),e=Math.min(end,r.end)
        if(e>s)subRuns.push({start:s-loc,end:e-loc,attrs:{...r.attrs},refs:{...r.refs}})
      }
      g.ret(g.object('NSAttributedString',{text:subText,runs:normalizeRuns(subText,subRuns)}))
      return true
    }
    case 'isEqualToAttributedString:': {
      const a=ensureAttributed(g,obj)
      const otherRef=g.x(2)
      if(!otherRef){g.ret(0);return true}
      const b=ensureAttributed(g,otherRef)
      if(a.text!==b.text||a.runs.length!==b.runs.length){g.ret(0);return true}
      const eq=a.runs.every((r,i)=>r.start===b.runs[i].start&&r.end===b.runs[i].end&&sameAttrs(r.attrs,b.runs[i].attrs))
      g.ret(eq?1:0)
      return true
    }
    case 'copy':
    case 'copyWithZone:': {
      const state=ensureAttributed(g,obj)
      g.ret(g.object('NSAttributedString',cloneAttributedState(state)))
      return true
    }
    case 'mutableCopy':
    case 'mutableCopyWithZone:': {
      const state=ensureAttributed(g,obj)
      g.ret(g.object('NSMutableAttributedString',cloneAttributedState(state)))
      return true
    }
    // --- NSMutableAttributedString mutations ---
    case 'addAttribute:value:range:': {
      if(!isMutable)return false
      const state=ensureAttributed(g,obj)
      const attrName=g.objects.get(g.x(2))?.value
      const valRef=g.x(3),loc=g.x(4),len=g.x(5)
      if(typeof attrName!=='string')return true
      const rawVal=g.objects.get(valRef)?.value
      applyRangeEdit(state,loc,len,(attrs,refs)=>{
        attrs[attrName]=rawVal
        if(valRef&&g.objects.has(valRef))refs[attrName]=valRef
      })
      return true
    }
    case 'addAttributes:range:': {
      if(!isMutable)return false
      const state=ensureAttributed(g,obj)
      const {attrs:added,refs:addedRefs}=extractDictAttrs(g,g.x(2))
      applyRangeEdit(state,g.x(3),g.x(4),(attrs,refs)=>{
        Object.assign(attrs,added)
        Object.assign(refs,addedRefs)
      })
      return true
    }
    case 'setAttributes:range:': {
      if(!isMutable)return false
      const state=ensureAttributed(g,obj)
      const {attrs:next,refs:nextRefs}=extractDictAttrs(g,g.x(2))
      applyRangeEdit(state,g.x(3),g.x(4),(attrs,refs)=>{
        for(const k of Object.keys(attrs))delete attrs[k]
        for(const k of Object.keys(refs))delete refs[k]
        Object.assign(attrs,next)
        Object.assign(refs,nextRefs)
      })
      return true
    }
    case 'removeAttribute:range:': {
      if(!isMutable)return false
      const state=ensureAttributed(g,obj)
      const attrName=g.objects.get(g.x(2))?.value
      if(typeof attrName!=='string')return true
      applyRangeEdit(state,g.x(3),g.x(4),(attrs,refs)=>{
        delete attrs[attrName]
        delete refs[attrName]
      })
      return true
    }
    case 'appendAttributedString:': {
      if(!isMutable)return false
      const state=ensureAttributed(g,obj)
      const otherRef=g.x(2)
      if(!otherRef)return true
      const other=ensureAttributed(g,otherRef)
      const offset=state.text.length
      state.text+=other.text
      const appended=other.runs.map(r=>({
        start:r.start+offset,end:r.end+offset,attrs:{...r.attrs},refs:{...r.refs},
      }))
      state.runs=normalizeRuns(state.text,[...state.runs,...appended])
      return true
    }
    case 'insertAttributedString:atIndex:': {
      if(!isMutable)return false
      const state=ensureAttributed(g,obj)
      const other=ensureAttributed(g,g.x(2)),index=g.x(3)
      validateRange(index,0,state.text.length)
      const delta=other.text.length
      const parts=splitAt(state.runs,index)
      const shifted=parts.map(r=>r.start>=index?{...r,start:r.start+delta,end:r.end+delta}:r)
      const inserted=other.runs.map(r=>({start:r.start+index,end:r.end+index,attrs:{...r.attrs},refs:{...r.refs}}))
      state.text=state.text.slice(0,index)+other.text+state.text.slice(index)
      state.runs=normalizeRuns(state.text,[...shifted,...inserted])
      return true
    }
    case 'replaceCharactersInRange:withString:': {
      if(!isMutable)return false
      const state=ensureAttributed(g,obj)
      const loc=g.x(2),len=g.x(3),str=String(g.objects.get(g.x(4))?.value??'')
      validateRange(loc,len,state.text.length)
      const end=loc+len,delta=str.length-len
      const inheritIdx=state.runs.length?findRunIndex(state.runs,Math.min(loc,state.text.length-1)):-1
      const inherit=inheritIdx>=0?state.runs[inheritIdx]:{attrs:{},refs:{}}
      const parts=splitAt(splitAt(state.runs,loc),end)
      const kept=[]
      for(const r of parts) {
        if(r.end<=loc)kept.push(r)
        else if(r.start>=end)kept.push({...r,start:r.start+delta,end:r.end+delta})
      }
      if(str.length>0)kept.push({start:loc,end:loc+str.length,attrs:{...inherit.attrs},refs:{...inherit.refs}})
      state.text=state.text.slice(0,loc)+str+state.text.slice(end)
      state.runs=normalizeRuns(state.text,kept)
      return true
    }
    case 'replaceCharactersInRange:withAttributedString:': {
      if(!isMutable)return false
      const state=ensureAttributed(g,obj)
      const loc=g.x(2),len=g.x(3),other=ensureAttributed(g,g.x(4))
      validateRange(loc,len,state.text.length)
      const end=loc+len,delta=other.text.length-len
      const parts=splitAt(splitAt(state.runs,loc),end)
      const kept=[]
      for(const r of parts) {
        if(r.end<=loc)kept.push(r)
        else if(r.start>=end)kept.push({...r,start:r.start+delta,end:r.end+delta})
      }
      for(const r of other.runs)kept.push({start:r.start+loc,end:r.end+loc,attrs:{...r.attrs},refs:{...r.refs}})
      state.text=state.text.slice(0,loc)+other.text+state.text.slice(end)
      state.runs=normalizeRuns(state.text,kept)
      return true
    }
    case 'deleteCharactersInRange:': {
      if(!isMutable)return false
      const state=ensureAttributed(g,obj)
      const loc=g.x(2),len=g.x(3)
      validateRange(loc,len,state.text.length)
      const end=loc+len
      const parts=splitAt(splitAt(state.runs,loc),end)
      const kept=[]
      for(const r of parts) {
        if(r.end<=loc)kept.push(r)
        else if(r.start>=end)kept.push({...r,start:r.start-len,end:r.end-len})
      }
      state.text=state.text.slice(0,loc)+state.text.slice(end)
      state.runs=normalizeRuns(state.text,kept)
      return true
    }
    case 'setAttributedString:': {
      if(!isMutable)return false
      const other=g.x(2)?ensureAttributed(g,g.x(2)):{text:'',runs:[]}
      g.objects.get(obj).value=cloneAttributedState(other)
      return true
    }
    case 'beginEditing':
    case 'endEditing':
      return true
    default:
      return false
  }
}

const DYNAMIC_DATE_CLASSES=new Set([
  'NSDate','NSCalendar','NSDateFormatter','NSISO8601DateFormatter','NSRelativeDateTimeFormatter',
])

// Resilient Foundation values are indirect. A copied attributed string
// shares its immutable runs until the guest modifies a particular range.
export class Attributed extends InlineContent {
  inlineMarkdown(text) {return inlineMarkdown(text)}

  message(superclass=false) {
    const input=this.x(0),obj=superclass?this.ptr(input):input
    if(!obj||this.uiKit?.classes.has(obj))return super.message(superclass)
    const selector=this.string(this.x(1))
    const name=this.objName(obj)
    const handled=
      attributedStringMessage(this,obj,name,selector)||
      calendarMessage(this,obj,name,selector)||
      numberMessage(this,obj,name,selector)||
      bundleMessage(this,obj,name,selector)||
      pasteboardMessage(this,obj,name,selector)||
      activityMessage(this,obj,name,selector)
    if(handled) {
      if(DYNAMIC_DATE_CLASSES.has(name))this.noteBodyDynamic?.(true)
      const key=name+'.'+selector
      this.objcCalls.add(key)
      this.options.objc?.(key,this)
      return
    }
    return super.message(superclass)
  }
}
