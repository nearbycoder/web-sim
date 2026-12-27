import { Auth } from './auth.mjs'

function ensurePasteboard(g) {
  if(!g._pasteboard) {
    g._pasteboard={strings:g.clipboard?[g.clipboard]:[],urls:[],images:[],items:[],lastSynced:g.clipboard}
  }
  // If Foundation updated g.clipboard directly (e.g. via Oil write_clipboard), resync strings.
  if(g._pasteboard.lastSynced!==g.clipboard) {
    g._pasteboard.strings=g.clipboard?[g.clipboard]:[]
    g._pasteboard.urls=[]
    g._pasteboard.images=[]
    g._pasteboard.items=g.clipboard?[{'public.utf8-plain-text':g.clipboard}]:[]
    g._pasteboard.lastSynced=g.clipboard
  }
  return g._pasteboard
}

function commitPasteboard(g,pb,primaryText='') {
  g.foundation.run('write_clipboard',{text:primaryText})
  pb.lastSynced=g.clipboard
}

function unwrapArray(g,ref) {
  const val=g.objects.get(ref)?.value
  if(!Array.isArray(val))return []
  return val.map(item=>typeof item==='number'&&g.objects.has(item)?g.objects.get(item).value:item)
}

export function pasteboardMessage(g,obj,name,selector) {
  if(name!=='UIPasteboard')return false
  if(selector==='generalPasteboard') {
    g.ret(g.sharedObject('UIPasteboard'))
    return true
  }
  const pb=ensurePasteboard(g)
  switch(selector) {
    case 'setString:': {
      const val=g.objects.get(g.x(2))?.value
      const str=typeof val==='string'?val:''
      pb.strings=str?[str]:[]
      pb.urls=[]
      pb.images=[]
      pb.items=str?[{'public.utf8-plain-text':str}]:[]
      commitPasteboard(g,pb,str)
      return true
    }
    case 'string': {
      const first=pb.strings[0]
      g.ret(first&&first.length>0?g.object('NSString',first):0)
      return true
    }
    case 'setStrings:': {
      const arr=g.x(2)?unwrapArray(g,g.x(2)).filter(v=>typeof v==='string'):[]
      pb.strings=arr
      pb.urls=[]
      pb.images=[]
      pb.items=arr.map(s=>({'public.utf8-plain-text':s}))
      commitPasteboard(g,pb,arr[0]||'')
      return true
    }
    case 'strings': {
      if(!pb.strings.length){g.ret(0);return true}
      g.ret(g.object('NSArray',pb.strings.map(s=>g.object('NSString',s))))
      return true
    }
    case 'setURL:': {
      const val=g.objects.get(g.x(2))?.value
      const url=typeof val==='string'&&val.length>0?val:null
      pb.urls=url?[url]:[]
      pb.strings=[]
      pb.images=[]
      pb.items=url?[{'public.url':url}]:[]
      commitPasteboard(g,pb,'')
      return true
    }
    case 'URL': {
      const first=pb.urls[0]
      g.ret(first?g.object('NSURL',first):0)
      return true
    }
    case 'setURLs:': {
      const arr=g.x(2)?unwrapArray(g,g.x(2)).filter(v=>typeof v==='string'&&v.length>0):[]
      pb.urls=arr
      pb.strings=[]
      pb.images=[]
      pb.items=arr.map(u=>({'public.url':u}))
      commitPasteboard(g,pb,'')
      return true
    }
    case 'URLs': {
      if(!pb.urls.length){g.ret(0);return true}
      g.ret(g.object('NSArray',pb.urls.map(u=>g.object('NSURL',u))))
      return true
    }
    case 'setImage:': {
      const val=g.objects.get(g.x(2))?.value
      pb.images=val?[val]:[]
      pb.strings=[]
      pb.urls=[]
      pb.items=val?[{'public.png':val}]:[]
      commitPasteboard(g,pb,'')
      return true
    }
    case 'image': {
      const first=pb.images[0]
      g.ret(first?g.object('UIImage',first):0)
      return true
    }
    case 'hasStrings':
      g.ret(pb.strings.some(s=>s.length>0)?1:0)
      return true
    case 'hasURLs':
      g.ret(pb.urls.length>0?1:0)
      return true
    case 'hasImages':
      g.ret(pb.images.length>0?1:0)
      return true
    case 'changeCount':
      g.ret(g.clipboardChanges)
      return true
    case 'numberOfItems':
      g.ret(Math.max(pb.items.length,pb.strings.length,pb.urls.length,pb.images.length))
      return true
    case 'items':
      g.ret(g.object('NSArray',pb.items.map(item=>g.object('NSDictionary',{...item}))))
      return true
    case 'setItems:': {
      const raw=g.x(2)?unwrapArray(g,g.x(2)):[]
      pb.items=raw.filter(v=>v&&typeof v==='object').map(v=>({...v}))
      pb.strings=pb.items.map(i=>i['public.utf8-plain-text']??i['public.text']).filter(v=>typeof v==='string')
      pb.urls=pb.items.map(i=>i['public.url']).filter(v=>typeof v==='string')
      pb.images=pb.items.map(i=>i['public.png']??i['public.image']).filter(Boolean)
      commitPasteboard(g,pb,pb.strings[0]||'')
      return true
    }
    default:
      return false
  }
}

export function getHostPasteboardText(g) {
  if(!g||typeof g!=='object')return ''
  const pb=ensurePasteboard(g)
  if(pb.strings.length>0&&typeof pb.strings[0]==='string')return pb.strings[0]
  return typeof g.clipboard==='string'?g.clipboard:''
}

export function setHostPasteboardText(g,text) {
  if(!g||typeof g!=='object')return ''
  const s=text==null?'':String(text)
  if(typeof g.writeClipboard==='function') {
    g.writeClipboard(s)
  } else {
    g.clipboard=s
    const pb=ensurePasteboard(g)
    pb.strings=s?[s]:[]
    pb.urls=[]
    pb.images=[]
    pb.items=s?[{'public.utf8-plain-text':s}]:[]
    pb.lastSynced=s
  }
  return s
}

// This private string belongs to one simulated process. Neither persistent
// app storage nor browser clipboard APIs participate in pasteboard access.
export class Clipboard extends Auth {
  clipboard=''
  get clipboardChanges() {return this.foundation.clipboard_count()}
  writeClipboard(text) {
    const s=text==null?'':String(text)
    this.foundation.run('write_clipboard',{text:s})
    if(this._pasteboard) {
      this._pasteboard.strings=s?[s]:[]
      this._pasteboard.urls=[]
      this._pasteboard.images=[]
      this._pasteboard.items=s?[{'public.utf8-plain-text':s}]:[]
      this._pasteboard.lastSynced=this.clipboard
    }
  }
  getHostPasteboardText() {return getHostPasteboardText(this)}
  setHostPasteboardText(text) {return setHostPasteboardText(this,text)}
}
