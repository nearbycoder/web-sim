import {drawing} from './ios-draw'
import type {Paint} from './paint'
import makeSymbolsCore from '../runtime/wasm/web-ios-symbols-core.mjs'

export type SymbolWeight = 'ultraLight'|'thin'|'light'|'regular'|'medium'|'semibold'|'bold'|'heavy'|'black'|number
export type SymbolRenderingMode = 'monochrome'|'hierarchical'|'palette'|'multicolor'|number
export type SymbolVariant = 'none'|'fill'|'slash'|'circle'|'square'|'rectangle'|string|number
export type SymbolOptions = {
  rtl?:boolean
  variant?:SymbolVariant
  weight?:SymbolWeight
  renderingMode?:SymbolRenderingMode
}
export type SymbolInfo = {
  input:string
  base:string
  name:string
  mirrored:boolean
  variant:string
  variantBits:number
  weight:string
  weightCode:number
  weightValue:number
  stroke:number
  renderingMode:string
  renderingCode:number
  layers:number
  usesTint:boolean
}

let core
const symbols=()=>core??=makeSymbolsCore({})

function variantBits(variant?:SymbolVariant):number {
  if(typeof variant==='number')return Math.max(0,Math.trunc(variant))
  if(typeof variant==='string'&&variant)return symbols().symbol_variant_bits(variant)
  return 0
}

function weightCode(weight:SymbolWeight):number {
  if(typeof weight==='number'){
    if(Number.isInteger(weight)&&weight>=1&&weight<=9)return weight
    return symbols().symbol_weight_from_bits(weight)
  }
  return symbols().symbol_weight_code(weight)
}

function weightName(weight?:SymbolWeight):string {
  if(weight===undefined)return 'regular'
  return symbols().symbol_weight_name(weightCode(weight))
}

function renderingCode(mode:SymbolRenderingMode):number {
  if(typeof mode==='number')return Number.isInteger(mode)?Math.max(0,Math.min(3,Math.trunc(mode))):0
  return symbols().symbol_rendering_mode_code(mode)
}

function renderingName(mode?:SymbolRenderingMode):string {
  if(mode===undefined)return 'monochrome'
  return symbols().symbol_rendering_mode_name(renderingCode(mode))
}

export const symbolVariantBits=(variants:string):number=>symbols().symbol_variant_bits(variants)
export const symbolVariantName=(bits:number):string=>symbols().symbol_variant_name(bits)
export const symbolVariantSuffix=(bits:number):string=>symbols().symbol_variant_suffix(bits)
export const applySymbolVariant=(name:string,bits:number|string):string=>
  symbols().apply_symbol_variant(name,typeof bits==='number'?bits:variantBits(bits))
export const symbolWeightCode=weightCode
export const symbolWeightName=(code:number):string=>symbols().symbol_weight_name(code)
export const symbolWeightValue=(code:number):number=>symbols().symbol_weight_value(code)
export const symbolWeightStroke=(code:number):number=>symbols().symbol_weight_stroke(code)
export const symbolWeightFromBits=(bits:number):number=>symbols().symbol_weight_from_bits(bits)
export const symbolRenderingModeCode=renderingCode
export const symbolRenderingModeName=(code:number):string=>symbols().symbol_rendering_mode_name(code)
export const symbolRenderingLayers=(code:number):number=>symbols().symbol_rendering_layers(code)
export const symbolRenderingAlpha=(code:number,layer:number):number=>symbols().symbol_rendering_alpha(code,layer)
export const symbolRenderingUsesTint=(code:number):boolean=>symbols().symbol_rendering_uses_tint(code)
export const symbolValidName=(name:string):boolean=>symbols().symbol_valid_name(name)
export const symbolFilled=(name:string):boolean=>symbols().symbol_filled(name)
export const symbolScale=(size:number):number=>symbols().symbol_scale(size)

export const symbolAlias=(name:string):string=>symbols().symbol_alias(name)

export function resolveSymbolName(name:string,rtl=false,variant?:SymbolVariant):string {
  return symbols().resolve_symbol_name(name,!!rtl,variantBits(variant))
}

export const mirrorSymbol=(name:string,rtl=true):string=>symbols().mirror_symbol(name,!!rtl)

export function symbolInfo(name:string,options:SymbolOptions={}):SymbolInfo {
  const {rtl=false,variant,weight=undefined,renderingMode=undefined}=options
  return JSON.parse(symbols().symbol_info(name,!!rtl,variantBits(variant),weightName(weight),renderingName(renderingMode)))
}

export function iosSymbol(p:Paint,name:string,x:number,y:number,size:number,color:string,options:SymbolOptions={}):boolean {
  const c=p.ctx,api=symbols()
  const candidate=typeof name==='string'&&name.length<128?resolveSymbolName(name,!!options.rtl,options.variant):''
  const symbol=api.symbol_valid_name(candidate)?candidate:''
  if(p.save)p.save();else c.save()
  try {
    c.translate(x,y)
    const scale=api.symbol_scale(size)
    c.scale(scale,scale)
    if(p.setStroke)p.setStroke(color);else c.strokeStyle=color
    if(p.setFill)p.setFill(color);else c.fillStyle=color
    c.lineJoin='round'
    if(p.setLineCap)p.setLineCap('round');else c.lineCap='round'
    if(options.weight!==undefined){
      const lineWidth=api.symbol_weight_stroke(weightCode(options.weight))
      if(p.setLineWidth)p.setLineWidth(lineWidth);else c.lineWidth=lineWidth
    }
    if(options.renderingMode!==undefined){
      const mode=renderingCode(options.renderingMode)
      const alpha=api.symbol_rendering_alpha(mode,0)
      if(alpha!==1){if(p.setAlpha)p.setAlpha(alpha);else c.globalAlpha=alpha}
    }
    return drawing(p,api=>api.mark(symbol))
  } finally {if(p.restore)p.restore();else c.restore()}
}
