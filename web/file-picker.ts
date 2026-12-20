import {button,el,icon} from './dom'
import makePrompt from '../runtime/wasm/fileprompt.mjs'

export type Picker={id:number,kind:'photo'|'file',accept:string[],multiple:boolean,limit:number}
type AndroidPicker=Omit<Picker,'kind'>&{kind:'media'|'document',maxBytes:number,maxTotalBytes:number}
export type Selection={name:string,type:string,bytes:Uint8Array}
const bytes=(n:number)=>n%1048576===0?n/1048576+' MiB':n%1024===0?n/1024+' KiB':n.toLocaleString()+' bytes'

export function filePrompt(app:string,picker:Picker|AndroidPicker,reply:(files:Selection[])=>void) {
  const ui=makePrompt(),android='maxBytes' in picker
  const dialog=el('dialog',undefined,'guest-browser guest-file '+(android?'android-sheet':'ios-glass-sheet'))
  if(!android){
    dialog.setAttribute('data-ios-sheet',picker.kind)
    if(dialog.dataset) dialog.dataset.iosSheet=picker.kind
  }
  const heading=el('h1',ui.picker_setup(picker.kind,picker.multiple,picker.limit))
  if(android)ui.android_limits(picker.maxBytes,picker.maxTotalBytes)
  const limit=ui.picker_limit(),accept=picker.accept.join(',')
  const perFile=bytes(ui.picker_per_file()),total=bytes(ui.picker_total())
  const fmt=(s:string)=>s.replace('%n',String(limit)).replace('%s',perFile).replace('%t',total)
  heading.id='guest-picker-title'
  const summary=el('p',app+fmt(ui.picker_summary()))
  summary.id='guest-picker-summary'
  dialog.setAttribute('aria-labelledby',heading.id)
  dialog.setAttribute('aria-describedby',summary.id)
  const field=el('input')
  Object.assign(field,{type:'file',multiple:ui.picker_multiple(),accept:accept==='*/*'?'':accept})
  field.setAttribute('aria-label',heading.textContent!)
  const status=el('p',undefined,'return-status')
  status.setAttribute('role','status')
  const close=(files:Selection[])=>{if(!dialog.open)return;field.value='';dialog.close();dialog.remove();reply(files)}
  const files=(open:boolean)=>{
    if(!dialog.open||field.disabled)return
    const selected=Array.from(field.files||[])
    ui.selection_begin(selected.length)
    for(const file of selected)ui.selection_add(file.size,file.type,accept)
    const result=ui.selection_result(open),error=fmt(ui.picker_error(result))
    status.textContent=error
    field.setAttribute('aria-invalid',String(!!error))
    done.disabled=result!=='ready'
    if(!done.disabled)return selected
  }
  const done=button('Open',async()=>{
    const selected=files(true)
    if(!selected)return
    done.disabled=field.disabled=true
    let values:Selection[]
    try{values=await Promise.all(selected.map(async f=>({name:f.name,type:f.type,bytes:new Uint8Array(await f.arrayBuffer())})))}
    catch{if(!dialog.open)return;ui.selection_retry();field.disabled=false;field.setAttribute('aria-invalid','true');status.textContent=ui.picker_error('read');return}
    close(values)
  },'primary')
  done.disabled=true
  field.onchange=()=>files(false)
  dialog.oncancel=e=>{e.preventDefault();close([])}
  dialog.ondrop=dialog.ondragover=e=>e.stopPropagation()
  const buttons=el('footer')
  buttons.append(button('Cancel',()=>close([])),done)
  dialog.append(icon(ui.picker_icon(),24),heading,summary,field,status,buttons)
  document.body.append(dialog)
  dialog.showModal()
  return dialog
}
