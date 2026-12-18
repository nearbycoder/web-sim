// These guest maps are mutated synchronously by Foundation. The HTTP jar has
// its own version because requests and NSHTTPCookieStorage both update it.
const maps={preferences:'prefs',keychain:'keychain',files:'files'}
export const savedFields=[...Object.keys(maps),'cookies']
class GuestMap extends Map {
  changed=false
  set(key,value) { this.changed=true;return super.set(key,value) }
  delete(key) {
    const removed=super.delete(key)
    if(removed)this.changed=true
    return removed
  }
  clear() { this.changed=true;super.clear() }
}

export class IOSState {
  constructor(guest,store,emit) {
    this.guest=guest
    this.store=store
    this.emit=emit
    this.cookieVersion=guest.cookies.version
    for(const field of Object.values(maps))guest[field]=new GuestMap(guest[field])
  }

  // Called by the serialized worker queue before publishing a frame. Leave
  // every dirty flag intact until the complete write has committed.
  async flush() {
    const runtime=this.guest,patch={}
    const dirty=[]
    for(const [name,field] of Object.entries(maps)) {
      const map=runtime[field]
      if(!map.changed)continue
      dirty.push(map)
      patch[name]=field==='files'?[...map].map(([path,value])=>[path,value,runtime.fileDates.get(path)??null]):[...map]
    }
    const version=runtime.cookies.version
    if(version!==this.cookieVersion)patch.cookies=runtime.cookies.save()
    if(!dirty.length&&!patch.cookies)return
    try {
      await this.store.save(patch)
    } catch (e) {
      // A transient browser write failure must not restart the app and
      // discard the live session. Retry the dirty state with the next frame.
      // Never retry stale handles or overwrite a reset from a different tab.
      if(!['QuotaExceededError','AbortError','UnknownError'].includes(e?.name))throw e
      if(!this.pending)this.emit({kind:'storage.pending',full:e.name==='QuotaExceededError'})
      this.pending=true
      return
    }
    this.cookieVersion=version
    for(const map of dirty)map.changed=false
    if(this.pending)this.emit({kind:'storage.saved'})
    this.pending=false
  }
}

export function workerIssue(error) {
  const message=String(error?.message||error)
  if(error instanceof SyntaxError||/(?:[a-z][\w+.-]*:\/\/|[?&=]|\b(?:authorization|bearer|cookie)\b)/i.test(message))
    return {category:'response',reason:'The app could not process a platform response.'}
  if(/^Guest storage was reset/.test(message))
    return {category:'storage',reason:'App data was cleared. Reopen the app.'}
  if(error instanceof DOMException||/guest storage/i.test(message))
    return {category:'storage',reason:'The browser could not access saved app data.'}
  const category=/^(?:Unimplemented iOS import|Unsupported Objective-C message|Unsupported (?:UIKit|SwiftUI|Foundation)\b)/.test(message)
    ?'unsupported':/\b(?:budget reached|exceeded the heap limit)\b/.test(message)?'limit':'runtime'
  return {category,reason:message.slice(0,420)}
}
