import {button,el,icon} from './dom'

export type Picker={id:number,kind:'photo'|'file',accept:string[],multiple:boolean,limit:number}
export type Selection={name:string,type:string,bytes:Uint8Array}
const limitBytes=8*1024*1024

export function filePrompt(app:string,picker:Picker,reply:(files:Selection[])=>void) {
  const dialog=el('dialog',undefined,'guest-browser guest-file')
  const photo=picker.kind==='photo'
  const heading=el('h1',photo?'Choose photos':picker.multiple?'Choose files':'Choose a file')
  heading.id='guest-picker-title'
  dialog.setAttribute('aria-labelledby',heading.id)
  const info=el('p',app+' will receive only the files you select. You can share '+
    (picker.multiple?'up to '+picker.limit+' files':'one file')+' with a total size of up to 8 MiB.')
  const field=el('input')
  field.type='file'
  field.multiple=picker.multiple
  field.accept=picker.accept.join(',')
  field.setAttribute('aria-label',heading.textContent!)
  const status=el('p',undefined,'return-status')
  status.setAttribute('role','status')
  const close=(files:Selection[])=>{
    if(!dialog.open)return
    field.value=''
    dialog.close()
    dialog.remove()
    reply(files)
  }
  const cancel=button('Cancel',()=>close([]))
  const done=button('Open',async()=>{
    const selected=files()
    if(!selected)return
    done.disabled=field.disabled=true
    try{
      const items=await Promise.all(selected.map(async file=>({
        name:file.name,type:file.type,bytes:new Uint8Array(await file.arrayBuffer()),
      })))
      close(items)
    }catch{
      field.disabled=false
      field.setAttribute('aria-invalid','true')
      status.textContent='The browser could not read this selection. Choose again.'
    }
  },'primary')
  function files() {
    const selected=Array.from(field.files||[])
    const wrong=picker.accept.length&&selected.find(file=>file.type&&!picker.accept.some(mime=>
      mime.endsWith('/*')?file.type.startsWith(mime.slice(0,-1)):file.type===mime))
    const error=selected.length>picker.limit?'Choose at most '+picker.limit+' files.':
      selected.reduce((n,f)=>n+f.size,0)>limitBytes?'Choose files totaling 8 MiB or less.':
      wrong?'Choose a file type that this app supports.':''
    status.textContent=error
    field.setAttribute('aria-invalid',String(!!error))
    done.disabled=!!error||!selected.length
    if(!done.disabled)return selected
  }
  done.disabled=true
  field.onchange=files
  dialog.oncancel=e=>{e.preventDefault();close([])}
  dialog.ondrop=e=>e.stopPropagation()
  dialog.ondragover=e=>e.stopPropagation()
  const buttons=el('footer')
  buttons.append(cancel,done)
  dialog.append(icon(photo?'Camera':'PlusSquare',24),heading,info,field,status,buttons)
  document.body.append(dialog)
  dialog.showModal()
  return dialog
}
