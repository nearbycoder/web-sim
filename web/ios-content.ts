import type {Element,SceneArgs} from './ios-scene'
import {Frame,prepared,project} from './ios-handles'
import {fixed} from './ios-oil'
import makeSymbolsCore from '../runtime/wasm/web-ios-symbols-core.mjs'

export type ContentImageRect={mode:'fit'|'fill',x:number,y:number,width:number,height:number,scale:number,cx:number,cy:number}
export type ContentClipRect={x:number,y:number,width:number,height:number,radius:number,enabled:boolean}
export type ContentSize={mode:'fit'|'fill',width:number,height:number,scale:number}
export type ContentSurfaceGeometry={
  mode:'fit'|'fill',imageX:number,imageY:number,imageWidth:number,imageHeight:number,
  scale:number,centerX:number,centerY:number,clipX:number,clipY:number,clipWidth:number,
  clipHeight:number,radius:number,clip:boolean
}
export type ContentInnerBox={x:number,y:number,width:number,height:number}
export type ContentPhaseLayout={startY:number,availHeight:number,centered:boolean}
export type ContentViewportGeometry={
  x:number,y:number,width:number,height:number,panelWidth:number,contentWidth:number,landingWidth:number
}

let core
const symbols=()=>core??=makeSymbolsCore({})

const viewKinds:Record<string,number>={
  text:1,image:2,button:3,title:4,subtitle:5,search:6,field:7,link:8,label:9,
  progress:10,secure:11,picker:12,divider:13,toggle:14,
}

function bulletMarker(text:string):boolean {
  if(text.length===1){
    const code=text.charCodeAt(0)
    return code===8226||code===45
  }
  if(text.length<2||!text.endsWith('.'))return false
  for(let i=0;i<text.length-1;i++){
    const code=text.charCodeAt(i)
    if(code<48||code>57)return false
  }
  return true
}

export const contentTraits=(n:Element):number=>{
  const placement=typeof n.placement==='string'?n.placement:''
  const family=typeof n.font?.family==='string'?n.font.family:''
  const lower=family.toLowerCase()
  const text=typeof n.text==='string'?n.text:''
  const icon=n.system??n.children?.find(child=>!child.hidden&&child.system)?.system??''
  return symbols().content_trait_bits(
    viewKinds[n.kind]??0,
    placement.length>0,
    placement==='bottomBar',
    placement==='principal',
    placement.includes('Leading'),
    text.length>0,
    !!n.width,
    lower.includes('mono')||lower.includes('courier'),
    family.includes('Bold'),
    text.length>0&&bulletMarker(text),
    !!n.thumbnail,
    icon==='xmark',
  )
}

const thumbnails=new WeakMap<Pick<Element,'thumbnail'>,HTMLImageElement>()
export function preview(item:Pick<Element,'thumbnail'>,ready:()=>void) {
  let value=thumbnails.get(item)
  if(!value&&item.thumbnail&&symbols().content_preview_url(item.thumbnail)){
    value=new Image()
    value.onload=ready
    value.src=item.thumbnail
    thumbnails.set(item,value)
  }
  return value?.complete&&value.naturalWidth?value:undefined
}

export const contentScale=(imageWidth:number,imageHeight:number,boxWidth:number,boxHeight:number,fill=false):number=>
  symbols().content_scale(imageWidth,imageHeight,boxWidth,boxHeight,fill)
export const contentFitScale=(imageWidth:number,imageHeight:number,boxWidth:number,boxHeight:number):number=>
  symbols().content_fit_scale(imageWidth,imageHeight,boxWidth,boxHeight)
export const contentFillScale=(imageWidth:number,imageHeight:number,boxWidth:number,boxHeight:number):number=>
  symbols().content_fill_scale(imageWidth,imageHeight,boxWidth,boxHeight)
export const contentFitSize=(imageWidth:number,imageHeight:number,boxWidth:number,boxHeight:number):ContentSize=>
  JSON.parse(symbols().content_fit_size(imageWidth,imageHeight,boxWidth,boxHeight))
export const contentFillSize=(imageWidth:number,imageHeight:number,boxWidth:number,boxHeight:number):ContentSize=>
  JSON.parse(symbols().content_fill_size(imageWidth,imageHeight,boxWidth,boxHeight))
export const contentDrawWidth=(imageWidth:number,imageHeight:number,boxWidth:number,boxHeight:number,fill=false):number=>
  symbols().content_draw_width(imageWidth,imageHeight,boxWidth,boxHeight,fill)
export const contentDrawHeight=(imageWidth:number,imageHeight:number,boxWidth:number,boxHeight:number,fill=false):number=>
  symbols().content_draw_height(imageWidth,imageHeight,boxWidth,boxHeight,fill)
export const contentDrawX=(imageWidth:number,imageHeight:number,boxX:number,boxY:number,boxWidth:number,boxHeight:number,fill=false):number=>
  symbols().content_draw_x(imageWidth,imageHeight,boxX,boxY,boxWidth,boxHeight,fill)
export const contentDrawY=(imageWidth:number,imageHeight:number,boxX:number,boxY:number,boxWidth:number,boxHeight:number,fill=false):number=>
  symbols().content_draw_y(imageWidth,imageHeight,boxX,boxY,boxWidth,boxHeight,fill)
export const contentImageRect=(imageWidth:number,imageHeight:number,boxX:number,boxY:number,boxWidth:number,boxHeight:number,fill=false):ContentImageRect=>
  JSON.parse(symbols().content_image_rect(imageWidth,imageHeight,boxX,boxY,boxWidth,boxHeight,fill))
export const contentClipRadius=(width:number,height:number,radius:number):number=>
  symbols().content_clip_radius(width,height,radius)
export const contentClipRect=(x:number,y:number,width:number,height:number,radius:number):ContentClipRect=>
  JSON.parse(symbols().content_clip_rect(x,y,width,height,radius))
export const contentSurfaceGeometry=(imageWidth:number,imageHeight:number,boxX:number,boxY:number,boxWidth:number,boxHeight:number,fill=false,radius=0):ContentSurfaceGeometry=>
  JSON.parse(symbols().content_surface_geometry(imageWidth,imageHeight,boxX,boxY,boxWidth,boxHeight,fill,radius))
export const contentInnerBox=(boxX:number,boxY:number,boxWidth:number,boxHeight:number,padTop:number,padLeading:number,padBottom:number,padTrailing:number,minWidth=24,minHeight=24):ContentInnerBox=>
  JSON.parse(symbols().content_inner_box(boxX,boxY,boxWidth,boxHeight,padTop,padLeading,padBottom,padTrailing,minWidth,minHeight))
export const contentPhaseLayout=(totalHeight:number,boxY:number,boxHeight:number):ContentPhaseLayout=>
  JSON.parse(symbols().content_phase_layout(totalHeight,boxY,boxHeight))
export const contentViewportGeometry=(viewportWidth:number,viewportHeight:number,left:number,right:number,top:number,bottom:number,panelWidth=0):ContentViewportGeometry=>
  JSON.parse(symbols().content_viewport_geometry(viewportWidth,viewportHeight,left,right,top,bottom,panelWidth))

export function panelRail(args:SceneArgs) {
  return prepared(args,panelRail,()=>{
    const {m}=args.paint,f=new Frame(args)
    const enabled=f.run(a=>a.can_rail(fixed(m.right),fixed(m.height))&&a.prepare_pane(args.scene.tree.length,true))
    return enabled?f.plan.sections[0].map(id=>f.plan.refs[id]):[]
  })
}

export function iosActionRail(args:SceneArgs,trailing:Element[]) {
  const f=new Frame(args),{m}=args.paint
  f.run(a=>a.paint_rail(f.plan.append(trailing),fixed(m.width),fixed(m.height),args.dark))
}
export function iosContentBar(args:SceneArgs) {
  const {tree,canGoBack}=args.scene
  return project(args,tree,(a,f)=>a.prepare_document(tree.length,f.plan.append(args.panelWidth?panelRail(args):[])),
    a=>a.paint_document(!!canGoBack))
}
