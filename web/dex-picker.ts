import type {openDex} from '../runtime/android/dex.mjs'
import makeWebDexUiCore from '../runtime/wasm/web-dex-ui-core.mjs'
import {filePrompt,type Selection} from './file-picker'

type Guest = Pick<ReturnType<typeof openDex>,'pendingPicker'|'pickerResult'>

const uiCore = makeWebDexUiCore()

// Keep the dialog tied to its exact activity request, including while
// selected files are being read or their callback waits on the main looper.
export function dexPicker(title:string,guest:()=>Guest,update:(work:()=>boolean)=>void,rejected:()=>void) {
  let current:{id:number,key:string,owner:Guest,dialog:HTMLDialogElement,reply:(files:Selection[])=>void}|undefined
  function close() {
    const item=current
    current=undefined
    if(!item)return
    if(item.dialog.open)item.dialog.close()
    item.dialog.remove()
  }
  function sync() {
    const owner=guest(),request=owner.pendingPicker()
    if(!request){if(current)close();return false}
    const {id,kind}=request
    const key=uiCore.picker_request_key(id,kind ?? '')
    if(current?.owner===owner&&current.id===id&&current.key===key)return true
    close()
    const reply=(files:Selection[])=>{
      if(current?.dialog!==dialog)return
      if(dialog.open){dialog.close();dialog.remove()}
      update(()=>{
        if(current?.dialog!==dialog||guest()!==owner)return false
        current=undefined
        const sent=owner.pickerResult(id,files)
        if(!sent&&owner.pendingPicker()?.id===id)rejected()
        return sent
      })
    }
    const dialog=filePrompt(title,request,reply)
    current={id,key,owner,dialog,reply}
    return true
  }
  return {sync,close,visible:()=>!!current,cancel(){if(current?.dialog.open)current.reply([])}}
}
