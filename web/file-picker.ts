import {button,el,icon} from './dom'
import makePrompt from '../runtime/wasm/fileprompt.mjs'
import makeFilePickerCore from '../runtime/wasm/web-file-picker-core.mjs'

export type Picker={id:number,kind:'photo'|'file',accept:string[],multiple:boolean,limit:number}
type AndroidPicker=Omit<Picker,'kind'>&{kind:'media'|'document',maxBytes:number,maxTotalBytes:number}
export type Selection={name:string,type:string,bytes:Uint8Array}
export type SamplePhotoId='sunset'|'receipt'|'qr'|'diagram'|'portrait'
export type SamplePhotoSpec={
  id:SamplePhotoId
  label:string
  filename:string
  mimeType:'image/png'
  description:string
}
export const SAMPLE_PHOTOS:readonly SamplePhotoSpec[]=Object.freeze([
  Object.freeze({id:'sunset',label:'Sunset Landscape',filename:'sunset-landscape.png',mimeType:'image/png',description:'Golden horizon over mountains and water'}),
  Object.freeze({id:'receipt',label:'Document Receipt',filename:'document-receipt.png',mimeType:'image/png',description:'Itemized cafe receipt with barcode'}),
  Object.freeze({id:'qr',label:'QR Test Card',filename:'qr-test-card.png',mimeType:'image/png',description:'High-contrast QR calibration target'}),
  Object.freeze({id:'diagram',label:'Architecture Diagram',filename:'architecture-diagram.png',mimeType:'image/png',description:'Client-gateway-service block diagram'}),
  Object.freeze({id:'portrait',label:'Portrait',filename:'portrait.png',mimeType:'image/png',description:'Studio portrait silhouette with bokeh'}),
])
const sampleById=new Map<SamplePhotoId,SamplePhotoSpec>(SAMPLE_PHOTOS.map(s=>[s.id,s]))
const core=makeFilePickerCore({})
const bytes=(n:number):string=>core.format_size(n)

// Pure-JS valid PNG encoder (uncompressed zlib stored blocks + CRC32/Adler32)
// so procedural sample generation produces real, verifiable PNG bytes even in
// headless/mock DOM environments without native canvas PNG encoding.
const crcTable=new Uint32Array(256)
for (let i=0;i<256;i++) {
  let c=i
  for (let k=0;k<8;k++) c=(c&1)?(0xedb88320^(c>>>1)):(c>>>1)
  crcTable[i]=c>>>0
}
function crc32(data:Uint8Array):number {
  let c=0xffffffff
  for (let i=0;i<data.length;i++) c=crcTable[(c^data[i])&0xff]^(c>>>8)
  return (c^0xffffffff)>>>0
}
function adler32(data:Uint8Array):number {
  let a=1,b=0
  for (let i=0;i<data.length;i++) {
    a=(a+data[i])%65521
    b=(b+a)%65521
  }
  return ((b<<16)|a)>>>0
}
function pngChunk(type:string,payload:Uint8Array):Uint8Array {
  const out=new Uint8Array(12+payload.length)
  const view=new DataView(out.buffer)
  view.setUint32(0,payload.length)
  for (let i=0;i<4;i++) out[4+i]=type.charCodeAt(i)
  out.set(payload,8)
  view.setUint32(8+payload.length,crc32(out.subarray(4,8+payload.length)))
  return out
}
function encodeRgbaPng(width:number,height:number,rgba:Uint8Array):Uint8Array {
  const rowBytes=width*4+1
  const raw=new Uint8Array(rowBytes*height)
  for (let y=0;y<height;y++) {
    raw[y*rowBytes]=0 // filter type None
    raw.set(rgba.subarray(y*width*4,(y+1)*width*4),y*rowBytes+1)
  }
  const blockMax=65535
  const blocks=Math.max(1,Math.ceil(raw.length/blockMax))
  const zlib=new Uint8Array(2+raw.length+blocks*5+4)
  zlib[0]=0x78; zlib[1]=0x01
  let offset=2
  for (let i=0;i<blocks;i++) {
    const start=i*blockMax
    const len=Math.min(blockMax,raw.length-start)
    const last=i===blocks-1?1:0
    zlib[offset++]=last
    zlib[offset++]=len&0xff
    zlib[offset++]=(len>>>8)&0xff
    const nlen=(~len)&0xffff
    zlib[offset++]=nlen&0xff
    zlib[offset++]=(nlen>>>8)&0xff
    zlib.set(raw.subarray(start,start+len),offset)
    offset+=len
  }
  new DataView(zlib.buffer).setUint32(offset,adler32(raw))
  const ihdr=new Uint8Array(13)
  const ihdrView=new DataView(ihdr.buffer)
  ihdrView.setUint32(0,width)
  ihdrView.setUint32(4,height)
  ihdr[8]=8; ihdr[9]=6; ihdr[10]=0; ihdr[11]=0; ihdr[12]=0
  const sig=new Uint8Array([137,80,78,71,13,10,26,10])
  const c1=pngChunk('IHDR',ihdr),c2=pngChunk('IDAT',zlib),c3=pngChunk('IEND',new Uint8Array(0))
  const out=new Uint8Array(sig.length+c1.length+c2.length+c3.length)
  out.set(sig,0)
  out.set(c1,sig.length)
  out.set(c2,sig.length+c1.length)
  out.set(c3,sig.length+c1.length+c2.length)
  return out
}

function renderSamplePixels(id:SamplePhotoId,w:number,h:number):Uint8Array {
  const rgba=new Uint8Array(w*h*4)
  const setPx=(x:number,y:number,r:number,g:number,b:number,a=255)=>{
    if (x<0||y<0||x>=w||y>=h) return
    const i=(y*w+x)*4
    rgba[i]=r; rgba[i+1]=g; rgba[i+2]=b; rgba[i+3]=a
  }
  const fillRect=(x0:number,y0:number,rw:number,rh:number,r:number,g:number,b:number)=>{
    const x1=Math.min(w,Math.round(x0+rw)),y1=Math.min(h,Math.round(y0+rh))
    for (let y=Math.max(0,Math.round(y0));y<y1;y++)
      for (let x=Math.max(0,Math.round(x0));x<x1;x++) setPx(x,y,r,g,b)
  }
  if (id==='sunset') {
    const horizon=Math.round(h*0.62),sunX=w*0.52,sunY=h*0.42,sunR=Math.min(w,h)*0.16
    for (let y=0;y<h;y++) {
      for (let x=0;x<w;x++) {
        if (y<horizon) {
          const t=y/horizon
          let r=Math.round(32+t*215),g=Math.round(40+t*105),b=Math.round(108-t*32)
          const d=Math.hypot(x-sunX,y-sunY)
          if (d<sunR) { r=255; g=236; b=168 }
          else if (d<sunR*1.6) {
            const k=1-(d-sunR)/(sunR*0.6)
            r=Math.min(255,Math.round(r+k*65)); g=Math.min(255,Math.round(g+k*50))
          }
          const m1=horizon-Math.max(0,Math.round((Math.sin(x/w*6.2)*0.18+0.14)*h))
          const m2=horizon-Math.max(0,Math.round((Math.cos(x/w*9.5+1.1)*0.10+0.08)*h))
          if (y>=m2) { r=34; g=28; b=56 }
          else if (y>=m1) { r=64; g=46; b=88 }
          setPx(x,y,r,g,b)
        } else {
          const t=(y-horizon)/(h-horizon)
          let r=Math.round(92-t*54),g=Math.round(62-t*32),b=Math.round(112-t*40)
          if (Math.abs(x-sunX)<sunR*(0.8-t*0.35)&&((y%4)<2)) { r=248; g=196; b=118 }
          setPx(x,y,r,g,b)
        }
      }
    }
  } else if (id==='receipt') {
    fillRect(0,0,w,h,232,235,241)
    const mx=Math.round(w*0.16),my=Math.round(h*0.08),rw=w-mx*2,rh=h-my*2
    fillRect(mx,my,rw,rh,252,252,250)
    fillRect(mx+rw*0.24,my+rh*0.08,rw*0.52,Math.max(3,rh*0.045),34,38,48)
    fillRect(mx+rw*0.12,my+rh*0.2,rw*0.76,2,188,192,200)
    for (let row=0;row<5;row++) {
      const ry=my+rh*(0.28+row*0.09)
      fillRect(mx+rw*0.12,ry,rw*0.42,Math.max(2,rh*0.03),72,78,92)
      fillRect(mx+rw*0.7,ry,rw*0.18,Math.max(2,rh*0.03),52,58,72)
    }
    fillRect(mx+rw*0.12,my+rh*0.74,rw*0.76,2,42,46,56)
    fillRect(mx+rw*0.55,my+rh*0.78,rw*0.33,Math.max(3,rh*0.04),24,28,38)
    for (let bx=0;bx<28;bx++) {
      if ((bx*7+3)%3!==0) fillRect(mx+rw*(0.16+bx*0.024),my+rh*0.86,Math.max(1,rw*0.014),rh*0.09,28,30,36)
    }
  } else if (id==='qr') {
    fillRect(0,0,w,h,248,250,252)
    const cells=21,pad=Math.round(Math.min(w,h)*0.12),size=Math.min(w,h)-pad*2
    const cell=Math.max(1,Math.floor(size/cells))
    const ox=Math.floor((w-cell*cells)/2),oy=Math.floor((h-cell*cells)/2)
    const finder=(cx:number,cy:number)=>{
      for (let dy=0;dy<7;dy++) for (let dx=0;dx<7;dx++) {
        const dark=dx===0||dx===6||dy===0||dy===6||(dx>=2&&dx<=4&&dy>=2&&dy<=4)
        if (dark) fillRect(ox+(cx+dx)*cell,oy+(cy+dy)*cell,cell,cell,18,22,32)
      }
    }
    finder(0,0); finder(14,0); finder(0,14)
    for (let cy=0;cy<cells;cy++) {
      for (let cx=0;cx<cells;cx++) {
        const inFinder=(cx<8&&cy<8)||(cx>12&&cy<8)||(cx<8&&cy>12)
        if (inFinder) continue
        const bit=((cx*17+cy*31+(cx^cy)*13)&7)<4
        if (bit) fillRect(ox+cx*cell,oy+cy*cell,cell,cell,18,22,32)
      }
    }
  } else if (id==='diagram') {
    fillRect(0,0,w,h,245,247,252)
    for (let y=0;y<h;y+=Math.max(8,Math.round(h/12))) fillRect(0,y,w,1,230,235,244)
    for (let x=0;x<w;x+=Math.max(8,Math.round(w/16))) fillRect(x,0,1,h,230,235,244)
    fillRect(w*0.08,h*0.36,w*0.22,h*0.28,37,99,235)
    fillRect(w*0.39,h*0.18,w*0.22,h*0.26,124,58,237)
    fillRect(w*0.39,h*0.56,w*0.22,h*0.26,14,165,233)
    fillRect(w*0.72,h*0.36,w*0.2,h*0.28,16,185,129)
    fillRect(w*0.30,h*0.49,w*0.09,Math.max(2,h*0.02),71,85,105)
    fillRect(w*0.61,h*0.49,w*0.11,Math.max(2,h*0.02),71,85,105)
  } else {
    // portrait
    for (let y=0;y<h;y++) {
      const t=y/h
      const r=Math.round(28+t*36),g=Math.round(52+t*44),b=Math.round(96+t*56)
      for (let x=0;x<w;x++) setPx(x,y,r,g,b)
    }
    const cx=w*0.5,headY=h*0.34,headR=Math.min(w,h)*0.17
    const shY=h*0.84,shRx=w*0.30,shRy=h*0.28
    for (let y=0;y<h;y++) {
      for (let x=0;x<w;x++) {
        const dh=Math.hypot(x-cx,y-headY)
        const ds=Math.hypot((x-cx)/shRx,(y-shY)/shRy)
        if (dh<headR) setPx(x,y,236,196,168)
        else if (ds<1&&y>h*0.54) setPx(x,y,54,72,118)
      }
    }
  }
  return rgba
}

function drawSampleOnCanvas(ctx:CanvasRenderingContext2D,id:SamplePhotoId,w:number,h:number) {
  ctx.save?.()
  if (id==='sunset') {
    const sky=ctx.createLinearGradient?.(0,0,0,h*0.65)
    if (sky?.addColorStop) {
      sky.addColorStop(0,'#1e2952'); sky.addColorStop(0.55,'#c95b6b'); sky.addColorStop(1,'#f8b367')
      ctx.fillStyle=sky
    } else ctx.fillStyle='#c95b6b'
    ctx.fillRect(0,0,w,h*0.65)
    ctx.fillStyle='#ffec9e'
    ctx.beginPath?.(); ctx.arc?.(w*0.52,h*0.42,Math.min(w,h)*0.15,0,Math.PI*2); ctx.fill?.()
    ctx.fillStyle='#3c2a54'
    ctx.beginPath?.(); ctx.moveTo?.(0,h*0.65); ctx.lineTo?.(w*0.24,h*0.44); ctx.lineTo?.(w*0.48,h*0.60)
    ctx.lineTo?.(w*0.76,h*0.41); ctx.lineTo?.(w,h*0.65); ctx.closePath?.(); ctx.fill?.()
    ctx.fillStyle='#241c38'
    ctx.fillRect(0,h*0.65,w,h*0.35)
    ctx.fillStyle='rgba(255,210,130,0.65)'
    for (let i=0;i<6;i++) ctx.fillRect(w*(0.42+i*0.012),h*(0.69+i*0.045),w*(0.20-i*0.024),Math.max(2,h*0.014))
  } else if (id==='receipt') {
    ctx.fillStyle='#e8ebf2'; ctx.fillRect(0,0,w,h)
    ctx.fillStyle='#fcfcfa'; ctx.fillRect(w*0.16,h*0.07,w*0.68,h*0.86)
    ctx.fillStyle='#1f2430'; ctx.font=`700 ${Math.max(10,Math.round(h*0.06))}px sans-serif`
    ctx.fillText?.('WEB SIM CAFE',w*0.25,h*0.18)
    ctx.fillStyle='#94a3b8'; ctx.fillRect(w*0.22,h*0.23,w*0.56,1.5)
    ctx.fillStyle='#334155'; ctx.font=`500 ${Math.max(9,Math.round(h*0.048))}px monospace`
    const items:[string,string][]=[['Espresso','$4.50'],['Croissant','$3.75'],['Matcha','$5.25'],['Tax','$1.15']]
    items.forEach(([k,v],idx)=>{
      const y=h*(0.33+idx*0.095)
      ctx.fillText?.(k,w*0.22,y); ctx.fillText?.(v,w*0.62,y)
    })
    ctx.fillStyle='#1e293b'; ctx.fillRect(w*0.22,h*0.71,w*0.56,2)
    ctx.fillText?.('TOTAL  $14.65',w*0.22,h*0.79)
    for (let i=0;i<24;i++) if (i%3!==1) ctx.fillRect(w*(0.24+i*0.021),h*0.83,Math.max(1,w*0.012),h*0.07)
  } else if (id==='qr') {
    ctx.fillStyle='#f8fafc'; ctx.fillRect(0,0,w,h)
    const cells=21,pad=Math.min(w,h)*0.12,size=Math.min(w,h)-pad*2,cell=size/cells
    const ox=(w-size)/2,oy=(h-size)/2
    ctx.fillStyle='#111827'
    const drawFinder=(cx:number,cy:number)=>{
      ctx.fillRect(ox+cx*cell,oy+cy*cell,7*cell,7*cell)
      ctx.fillStyle='#f8fafc'; ctx.fillRect(ox+(cx+1)*cell,oy+(cy+1)*cell,5*cell,5*cell)
      ctx.fillStyle='#111827'; ctx.fillRect(ox+(cx+2)*cell,oy+(cy+2)*cell,3*cell,3*cell)
    }
    drawFinder(0,0); drawFinder(14,0); drawFinder(0,14)
    for (let y=0;y<cells;y++) for (let x=0;x<cells;x++) {
      if ((x<8&&y<8)||(x>12&&y<8)||(x<8&&y>12)) continue
      if (((x*17+y*31+(x^y)*13)&7)<4) ctx.fillRect(ox+x*cell,oy+y*cell,Math.ceil(cell),Math.ceil(cell))
    }
  } else if (id==='diagram') {
    ctx.fillStyle='#f4f7fc'; ctx.fillRect(0,0,w,h)
    ctx.fillStyle='#dbe4f2'
    for (let x=0;x<w;x+=24) ctx.fillRect(x,0,1,h)
    for (let y=0;y<h;y+=24) ctx.fillRect(0,y,w,1)
    const box=(x:number,y:number,bw:number,bh:number,bg:string,title:string)=>{
      ctx.fillStyle=bg; ctx.fillRect(x,y,bw,bh)
      ctx.fillStyle='#ffffff'; ctx.font=`600 ${Math.max(9,Math.round(h*0.055))}px sans-serif`
      ctx.fillText?.(title,x+8,y+bh*0.62)
    }
    box(w*0.06,h*0.36,w*0.23,h*0.28,'#2563eb','Client')
    box(w*0.38,h*0.16,w*0.24,h*0.26,'#7c3aed','API GW')
    box(w*0.38,h*0.58,w*0.24,h*0.26,'#0284c7','Cache')
    box(w*0.72,h*0.36,w*0.22,h*0.28,'#059669','Store')
    ctx.fillStyle='#475569'
    ctx.fillRect(w*0.29,h*0.49,w*0.09,2)
    ctx.fillRect(w*0.62,h*0.49,w*0.10,2)
  } else {
    const bg=ctx.createLinearGradient?.(0,0,w,h)
    if (bg?.addColorStop) {
      bg.addColorStop(0,'#1e3a5f'); bg.addColorStop(1,'#4f6d9a')
      ctx.fillStyle=bg
    } else ctx.fillStyle='#2f4e78'
    ctx.fillRect(0,0,w,h)
    ctx.fillStyle='rgba(255,255,255,0.14)'
    ctx.beginPath?.(); ctx.arc?.(w*0.22,h*0.24,w*0.12,0,Math.PI*2); ctx.fill?.()
    ctx.beginPath?.(); ctx.arc?.(w*0.80,h*0.22,w*0.09,0,Math.PI*2); ctx.fill?.()
    ctx.fillStyle='#ecc4a8'
    ctx.beginPath?.(); ctx.arc?.(w*0.5,h*0.35,Math.min(w,h)*0.17,0,Math.PI*2); ctx.fill?.()
    ctx.fillStyle='#334155'
    ctx.beginPath?.(); ctx.arc?.(w*0.5,h*0.92,Math.min(w,h)*0.36,Math.PI,0); ctx.fill?.()
  }
  ctx.restore?.()
}

function decodeBase64(b64:string):Uint8Array {
  const bin=atob(b64)
  const out=new Uint8Array(bin.length)
  for (let i=0;i<bin.length;i++) out[i]=bin.charCodeAt(i)
  return out
}

function isPngSignature(bytes:Uint8Array):boolean {
  return bytes.length>=24&&bytes[0]===0x89&&bytes[1]===0x50&&bytes[2]===0x4e&&bytes[3]===0x47
}

export async function generateSampleImage(id:SamplePhotoId,width=320,height=240):Promise<Selection> {
  const spec=sampleById.get(id)
  if (!spec) throw new Error('Unknown sample photo preset: '+id)
  const w=Math.max(16,Math.min(1024,Math.round(width)))
  const h=Math.max(16,Math.min(1024,Math.round(height)))
  let pngBytes:Uint8Array|undefined
  if (typeof document!=='undefined'&&typeof document.createElement==='function') {
    try {
      const canvas=document.createElement('canvas') as HTMLCanvasElement
      canvas.width=w; canvas.height=h
      const ctx=canvas.getContext?.('2d')
      if (ctx) {
        drawSampleOnCanvas(ctx,id,w,h)
        if (typeof canvas.toBlob==='function') {
          const blob=await new Promise<Blob|null>(resolve=>{
            try { canvas.toBlob(b=>resolve(b),'image/png') } catch { resolve(null) }
          })
          if (blob&&typeof blob.arrayBuffer==='function') {
            const candidate=new Uint8Array(await blob.arrayBuffer())
            if (isPngSignature(candidate)) pngBytes=candidate
          }
        }
        if (!pngBytes&&typeof canvas.toDataURL==='function') {
          const dataUrl=canvas.toDataURL('image/png')
          if (typeof dataUrl==='string'&&dataUrl.startsWith('data:image/png;base64,')) {
            const candidate=decodeBase64(dataUrl.slice('data:image/png;base64,'.length))
            if (isPngSignature(candidate)) pngBytes=candidate
          }
        }
      }
    } catch {}
  }
  if (!pngBytes) {
    const fw=Math.min(w,96),fh=Math.min(h,72)
    pngBytes=encodeRgbaPng(fw,fh,renderSamplePixels(id,fw,fh))
  }
  return {name:core.safe_filename(spec.filename),type:spec.mimeType,bytes:pngBytes}
}

type ActivePicker={
  app:string
  kind:Picker['kind']|AndroidPicker['kind']
  multiple:boolean
  limit:number
  accept:string[]
  dialog:HTMLDialogElement
  validate:(files:Selection[])=>string
  respond:(files:Selection[])=>void
}
let activePicker:ActivePicker|undefined

export function hasActivePicker():boolean { return !!activePicker?.dialog.open }
export function getActivePickerInfo() {
  if (!activePicker?.dialog.open) return null
  return {
    app:activePicker.app,
    kind:activePicker.kind,
    multiple:activePicker.multiple,
    limit:activePicker.limit,
    accept:[...activePicker.accept],
  }
}

export type PickerRespondInput={
  sample?:SamplePhotoId
  file?:Selection
  files?:Selection[]
  cancel?:boolean
}
export type PickerRespondResult={
  ok:boolean
  cancelled:boolean
  sample?:SamplePhotoId
  count:number
  files:{name:string,type:string,size:number}[]
}

export async function respondToActivePicker(input:PickerRespondInput):Promise<PickerRespondResult> {
  const current=activePicker
  if (!current||!current.dialog.open) {
    activePicker=undefined
    throw new Error('No active file or photo picker is open.')
  }
  if (input.cancel) {
    current.respond([])
    return {ok:true,cancelled:true,count:0,files:[]}
  }
  let selections:Selection[]=[]
  if (input.sample) {
    selections=[await generateSampleImage(input.sample)]
  } else if (input.files&&input.files.length) {
    selections=input.files.map(f=>({...f,name:core.safe_filename(f.name)}))
  } else if (input.file) {
    selections=[{...input.file,name:core.safe_filename(input.file.name)}]
  } else {
    throw new Error('picker_respond requires sample, file, or cancel.')
  }
  const error=current.validate(selections)
  if (error) throw new Error(error)
  current.respond(selections)
  return {
    ok:true,
    cancelled:false,
    ...(input.sample?{sample:input.sample}:{}),
    count:selections.length,
    files:selections.map(f=>({name:f.name,type:f.type,size:f.bytes.byteLength})),
  }
}

export function filePrompt(app:string,picker:Picker|AndroidPicker,reply:(files:Selection[])=>void) {
  const ui=makePrompt(),android='maxBytes' in picker
  const dialog=el('dialog',undefined,'guest-browser guest-file '+(android?'android-sheet':'ios-glass-sheet'))
  if(!android){
    dialog.setAttribute('data-ios-sheet',picker.kind)
    if(dialog.dataset) dialog.dataset.iosSheet=picker.kind
  }
  const heading=el('h1',ui.picker_setup(picker.kind,picker.multiple,picker.limit))
  if(android)ui.android_limits(picker.maxBytes,picker.maxTotalBytes)
  const limit=ui.picker_limit(),accept=picker.accept.map((rule:string)=>core.normalize_mime(rule)).join(',')
  const perFile=bytes(ui.picker_per_file()),total=bytes(ui.picker_total())
  const fmt=(s:string)=>s.replace('%n',String(limit)).replace('%s',perFile).replace('%t',total)
  heading.id='guest-picker-title'
  const summary=el('p',app+fmt(ui.picker_summary()))
  summary.id='guest-picker-summary'
  dialog.setAttribute('aria-labelledby',heading.id)
  dialog.setAttribute('aria-describedby',summary.id)

  const computerSection=el('div',undefined,'guest-file-section')
  const computerLabel=el('label','Choose file from computer','guest-file-label')
  const field=el('input')
  Object.assign(field,{type:'file',multiple:ui.picker_multiple(),accept:accept==='*/*'?'':accept})
  field.setAttribute('aria-label',heading.textContent!)
  computerSection.append(computerLabel,field)

  const selectedSamples=new Set<SamplePhotoId>()
  const sampleButtons=new Map<SamplePhotoId,HTMLButtonElement>()
  const sampleSection=el('div',undefined,'guest-file-samples')
  sampleSection.setAttribute('role','group')
  sampleSection.setAttribute('aria-label','Simulated Camera / Sample Photos')
  const sampleTitle=el('span','Simulated Camera / Sample Photos','guest-file-label')
  const sampleStrip=el('div',undefined,'guest-file-sample-strip')
  sampleSection.append(sampleTitle,sampleStrip)

  const status=el('p',undefined,'return-status')
  status.setAttribute('role','status')

  let closed=false
  let reading=false
  const close=(files:Selection[])=>{
    if (closed||!dialog.open) return
    closed=true
    if (activePicker?.dialog===dialog) activePicker=undefined
    field.value=''
    dialog.close()
    dialog.remove()
    reply(files)
  }

  const validateEntries=(entries:{name:string,size:number,type:string}[],open:boolean)=>{
    const ordered=[...entries].sort((a,b)=>core.compare_names(a.name,b.name))
    let total=0,item=0
    for (const entry of ordered) {
      total+=entry.size
      if (entry.size>item) item=entry.size
    }
    const typesOk=ordered.every(entry=>core.accept_matches(entry.name,entry.type,accept))
    const result=core.selection_status(ordered.length,limit,total,ui.picker_total(),item,android?ui.picker_per_file():0,typesOk,reading) as string
    if (result==='ready'&&open) reading=true
    return {result,error:fmt(ui.picker_error(result))}
  }

  const syncSampleButtons=()=>{
    for (const [id,btn] of sampleButtons) {
      const on=selectedSamples.has(id)
      btn.setAttribute('aria-pressed',String(on))
      btn.classList.toggle('selected',on)
    }
  }

  const validateCurrent=(open:boolean)=>{
    if (closed||!dialog.open||field.disabled) return null
    if (selectedSamples.size>0) {
      const ids=[...selectedSamples]
      const {result,error}=validateEntries(ids.map(id=>{const sample=sampleById.get(id)!;return {name:sample.filename,size:4096,type:sample.mimeType}}),open)
      status.textContent=error || (ids.length===1
        ? 'Selected sample: '+sampleById.get(ids[0])!.label
        : `Selected ${ids.length} simulated photos`)
      field.setAttribute('aria-invalid',String(!!error))
      done.disabled=result!=='ready'
      return result==='ready'?{kind:'samples' as const,ids}:null
    }
    const selected=Array.from(field.files||[])
    const {result,error}=validateEntries(selected.map(f=>({name:f.name,size:f.size,type:f.type})),open)
    status.textContent=error
    field.setAttribute('aria-invalid',String(!!error))
    done.disabled=result!=='ready'
    return result==='ready'?{kind:'files' as const,selected}:null
  }

  for (const spec of SAMPLE_PHOTOS) {
    const card=document.createElement('button')
    card.type='button'
    card.className='guest-file-sample'
    card.setAttribute('data-sample',spec.id)
    card.setAttribute('aria-pressed','false')
    card.title=spec.label+' — '+spec.description
    const thumb=document.createElement('canvas')
    thumb.width=96; thumb.height=72
    thumb.className='guest-file-thumb'
    thumb.setAttribute('aria-hidden','true')
    const tctx=thumb.getContext?.('2d')
    if (tctx) drawSampleOnCanvas(tctx,spec.id,thumb.width,thumb.height)
    const caption=el('span',spec.label,'guest-file-caption')
    card.append(thumb,caption)
    card.onclick=()=>{
      if (closed||field.disabled) return
      field.value=''
      if (ui.picker_multiple()) {
        if (selectedSamples.has(spec.id)) selectedSamples.delete(spec.id)
        else selectedSamples.add(spec.id)
      } else {
        if (selectedSamples.has(spec.id)) selectedSamples.clear()
        else { selectedSamples.clear(); selectedSamples.add(spec.id) }
      }
      syncSampleButtons()
      validateCurrent(false)
    }
    sampleButtons.set(spec.id,card)
    sampleStrip.append(card)
  }

  const done=button('Open',async()=>{
    const choice=validateCurrent(true)
    if (!choice) return
    done.disabled=field.disabled=true
    let values:Selection[]
    try {
      if (choice.kind==='samples') {
        values=await Promise.all(choice.ids.map(id=>generateSampleImage(id)))
      } else {
        values=await Promise.all(choice.selected.map(async f=>({name:core.safe_filename(f.name),type:f.type,bytes:new Uint8Array(await f.arrayBuffer())})))
      }
    } catch {
      if (closed||!dialog.open) return
      reading=false
      field.disabled=false
      field.setAttribute('aria-invalid','true')
      status.textContent=ui.picker_error('read')
      return
    }
    close(values)
  },'primary')
  done.disabled=true

  field.onchange=()=>{
    if (selectedSamples.size) { selectedSamples.clear(); syncSampleButtons() }
    validateCurrent(false)
  }
  dialog.oncancel=e=>{e.preventDefault();close([])}
  dialog.ondrop=dialog.ondragover=e=>e.stopPropagation()

  const buttons=el('footer')
  buttons.append(button('Cancel',()=>close([])),done)
  dialog.append(icon(ui.picker_icon(),24),heading,summary,computerSection,sampleSection,status,buttons)
  document.body.append(dialog)
  activePicker={
    app,
    kind:picker.kind,
    multiple:ui.picker_multiple(),
    limit,
    accept:[...picker.accept],
    dialog,
    validate:(items:Selection[])=>validateEntries(items.map(i=>({name:i.name,size:i.bytes.byteLength,type:i.type})),false).error,
    respond:close,
  }
  dialog.showModal()
  return dialog
}
