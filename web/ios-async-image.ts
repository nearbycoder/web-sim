// Remote pictures for SwiftUI AsyncImage. The worker performs each request
// through the guest transport, so offline mode, the network profile and the
// request log apply here too. The canvas only sees decoded local blobs.
import makeWebUnityCore from '../runtime/wasm/web-unity-core.mjs'

export type AsyncPicture={state:'loading'|'ready'|'failed',image?:HTMLImageElement}
export type PictureReply={body?:ArrayBuffer|Uint8Array,mime?:string}
type Entry=AsyncPicture & {source?:string,seen:number}

export function asyncPictures(load:(url:string)=>Promise<PictureReply>,repaint:()=>void,now:()=>number=Date.now) {
  const unityCore=makeWebUnityCore({})
  const limit=Number(unityCore.image_cache_limit())
  const entries=new Map<string,Entry>()
  function release(url:string,entry:Entry) {
    entries.delete(url)
    if(entry.source)URL.revokeObjectURL(entry.source)
  }
  function settle(url:string,entry:Entry,image?:HTMLImageElement) {
    if(entries.get(url)!==entry)return
    entry.state=image?'ready':'failed'
    entry.image=image
    repaint()
  }
  function decode(url:string,entry:Entry,source:string) {
    const image=new Image()
    image.onload=()=>settle(url,entry,image.naturalWidth>0?image:undefined)
    image.onerror=()=>settle(url,entry)
    image.src=source
  }
  async function start(key:string,url:string,entry:Entry) {
    try {
      const kind=Number(unityCore.image_url_kind(url))
      if(kind===1){decode(key,entry,url);return}
      if(kind!==2){settle(key,entry);return}
      const {body,mime}=await load(url)
      if(entries.get(key)!==entry)return
      if(!body?.byteLength){settle(key,entry);return}
      entry.source=URL.createObjectURL(new Blob([body as BlobPart],{type:mime||''}))
      decode(key,entry,entry.source)
    } catch { settle(key,entry) }
  }
  return {
    get(url:string):AsyncPicture {
      const time=now()
      const key=String(unityCore.image_cache_key(url))
      let entry=entries.get(key)
      const action=Number(unityCore.image_cache_action(
        !!entry,entry?.state==='failed',entry?.seen??0,time,
      ))
      if(action===2&&entry)release(key,entry)
      if(action!==1||!entry){
        entry={state:'loading',seen:time}
        entries.set(key,entry)
        void start(key,url,entry)
      } else {
        // Keep the pictures on screen at the young end of the cache.
        entry.seen=time
        entries.delete(key);entries.set(key,entry)
      }
      for(const [cached,old] of entries){
        if(!unityCore.image_lru_over_capacity(entries.size,limit))break
        if(old!==entry)release(cached,old)
      }
      return entry
    },
    clear(){for(const [url,entry] of [...entries])release(url,entry)},
  }
}
