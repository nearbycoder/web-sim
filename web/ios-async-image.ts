// Remote pictures for SwiftUI AsyncImage. The worker performs each request
// through the guest transport, so offline mode, the network profile and the
// request log apply here too. The canvas only sees decoded local blobs.
export type AsyncPicture={state:'loading'|'ready'|'failed',image?:HTMLImageElement}
export type PictureReply={body?:ArrayBuffer|Uint8Array,mime?:string}
type Entry=AsyncPicture & {source?:string,seen:number}

const LIMIT=64
// A failed view that leaves the screen may try again when it comes back.
const RETRY_MS=5000

export function asyncPictures(load:(url:string)=>Promise<PictureReply>,repaint:()=>void,now:()=>number=Date.now) {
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
  async function start(url:string,entry:Entry) {
    try {
      if(/^data:image\//i.test(url)){decode(url,entry,url);return}
      if(!/^https?:/i.test(url)){settle(url,entry);return}
      const {body,mime}=await load(url)
      if(entries.get(url)!==entry)return
      if(!body?.byteLength){settle(url,entry);return}
      entry.source=URL.createObjectURL(new Blob([body as BlobPart],{type:mime||''}))
      decode(url,entry,entry.source)
    } catch { settle(url,entry) }
  }
  return {
    get(url:string):AsyncPicture {
      const time=now()
      let entry=entries.get(url)
      if(entry?.state==='failed'&&time-entry.seen>RETRY_MS){release(url,entry);entry=undefined}
      if(!entry){
        entry={state:'loading',seen:time}
        entries.set(url,entry)
        void start(url,entry)
      } else {
        // Keep the pictures on screen at the young end of the cache.
        entry.seen=time
        entries.delete(url);entries.set(url,entry)
      }
      for(const [key,old] of entries){
        if(entries.size<=LIMIT)break
        if(old!==entry)release(key,old)
      }
      return entry
    },
    clear(){for(const [url,entry] of [...entries])release(url,entry)},
  }
}
