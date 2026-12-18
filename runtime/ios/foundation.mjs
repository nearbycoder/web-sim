import { GuestCookies } from '../guest-cookies.mjs'
import { cookieMessage } from './cookies.mjs'
import { Calendar } from './calendar.mjs'
import { formattedString, parseDouble } from './numbers.mjs'
import { BundleResources } from './resources.mjs'
import { graphicsMessage } from './graphics.mjs'
import { hex } from './image.mjs'
const encoder = new TextEncoder(), decoder = new TextDecoder()
const mask = 0xffffffffffffn
const objcNames = /^_OBJC_(?:META)?CLASS_\$_/

function zoneFormatter(timeZone) {
  return new Intl.DateTimeFormat('en-US',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',
    hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit',timeZoneName:'longOffset'})
}

function isoDate(seconds,format,flags) {
  const date=new Date(Math.round((seconds+978307200)*1000))
  const parts=Object.fromEntries(format.formatToParts(date).map(({type,value})=>[type,value]))
  let output=[flags&1&&parts.year,flags&2&&parts.month,flags&16&&parts.day]
    .filter(Boolean).join(flags&256?'-':'')
  if(flags&32) {
    if(output)output+=flags&128?' ':'T'
    output+=[parts.hour,parts.minute,parts.second].join(flags&512?':':'')
    if(flags&2048)output+='.'+String(date.getUTCMilliseconds()).padStart(3,'0')
  }
  if(flags&64) {
    const zone=parts.timeZoneName.slice(3).replace(/^[+-]00:00$/,'')||'Z'
    output+=flags&1024?zone:zone.replace(':','')
  }
  return output
}

// Local, in-memory objects. No selectors are forwarded to a host Objective-C
// runtime. Preferences, notifications and input belong to one simulation.
export class Foundation extends Calendar {
  constructor(uc,bytes,options={}) {
    super(uc,bytes,options)
    this.files=new Map(options.storage?.files||[])
    this.fileDates=new Map((options.storage?.files||[]).map(([k,,stamp])=>[k,stamp]))
    this.bundleResources=new BundleResources(options.resources)
    const app=options.app||{}
    this.bundleInfo=Object.fromEntries(Object.entries({
      CFBundleIdentifier:options.bundle||app.bundle||'local.app',
      CFBundleDisplayName:app.title,CFBundleName:app.title,
      CFBundleShortVersionString:app.version,CFBundleVersion:app.build,
      MinimumOSVersion:app.minimum
    }).filter(([,value])=>typeof value==='string'&&value.length))
    this.keychain=new Map(options.storage?.keychain||[])
    this.cookies=options.cookieStore??new GuestCookies(options.storage?.cookies)
    this.objects=new Map()
    this.shared=new Map()
    this.activeDataTasks=new Set()
    this.protocolTasks=new Map()
    this.prefs=new Map(options.storage?.preferences||Object.entries(options.preferences||{}))
    this.emptyArray=this.symbol('__swiftEmptyArrayStorage')
    this.emptyDict=this.symbol('__swiftEmptyDictionarySingleton')
    this.put(this.emptyArray,this.symbol('_$ss20__StaticArrayStorageCN'),-1,0,1)
    this.put(this.emptyDict,0,-1,0,0,0,0,0,0)
    this.objcCalls=new Set()
    for (const [key,addr] of [...this.symbols]) {
      if (objcNames.test(key)) {
        this.put(addr-8,this.symbol('_$sBoWV'))
        this.typesByAddress.set(addr,{name:key.replace(objcNames,''),key:key.replace(objcNames,''),size:8})
      }
      if (/^_(?:k[A-Z]\w+|NS.*(?:AttributeName|Key|Mode)|UI.*Notification|UIFont(?:TextStyle|Feature|Descriptor)\w+)$/.test(key))
        this.put(addr,this.object('NSString',key.slice(1)))
    }
    this.mainActor=this.object('MainActor')
    this.mainExecutor=this.object('MainExecutor')
    this.put(this.symbol('___stack_chk_guard'),0x6a5eed41n)
  }
  swiftString(a,b) {
    const first=BigInt(a), last=BigInt(b)
    if (!first&&!last) return ''
    const tag=Number(last>>56n)&255
    if ((tag&0xa0)===0xa0) {
      const raw=new Uint8Array(new BigUint64Array([first,last]).buffer)
      return decoder.decode(raw.subarray(0,tag&15))
    }
    const length=Number(first&mask)
    const ptr=Number(last&0x0000ffffffffffffn)
    if (length>1048576 || !ptr) throw new Error('Unsupported Swift string storage '+hex(last))
    if(this.objects.get(ptr)?.name==='NSString') return this.objects.get(ptr).value
    return this.string(ptr+32,length)
  }
  str(i=0) {return this.swiftString(this.reg(i),this.reg(i+1))}
  strAt(p) {return this.swiftString(this.word(p),this.word(p+8))}
  stringProtocol(p,type) {
    if(this.describe(type)!=='Ss')return this.strAt(p)
    const start=Number(this.word(p)>>16n),end=Number(this.word(p+8)>>16n)
    return decoder.decode(encoder.encode(this.strAt(p+16)).subarray(start,end))
  }
  pair(s) {
    if (s==null) return [0n,0n]
    const data=encoder.encode(String(s))
    if (data.length<=15) {
      const bytes=new Uint8Array(16)
      bytes.set(data)
      bytes[15]=(data.every(b=>b<128)?0xe0:0xa0)|data.length
      return [...new BigUint64Array(bytes.buffer)]
    }
    const addr=this.alloc(33+data.length)
    const count=BigInt(data.length) | (data.every(b=>b<128)?0xd000000000000000n:0x1000000000000000n)
    this.put(addr,0,-1,data.length+1,count)
    this.write(addr+32,data)
    return [count,BigInt(addr)|0x8000000000000000n]
  }
  // Native Swift String.Index values store the UTF-8 byte offset above
  // bit 15. Preserve grapheme boundaries for emoji and composed accents.
  stringIndices(s) {
    if(this.lastString?.s===s)return this.lastString
    const ascii=/^[\x00-\x7f]*$/.test(s)&&!s.includes('\r\n')
    if(!ascii)this.segmenter??=new Intl.Segmenter(undefined,{granularity:'grapheme'})
    const chars=ascii?s:[...this.segmenter.segment(s)].map(x=>x.segment)
    const offsets=[0]
    if(!ascii) for(const ch of chars)offsets.push(offsets.at(-1)+encoder.encode(ch).length)
    return this.lastString={s,chars,index:i=>ascii?Number(i>>16n):offsets.indexOf(Number(i>>16n)),
      at:i=>BigInt((ascii?i:offsets[i])*65536+(i===0?15:7))}
  }
  object(name,value,cls=0) {
    const addr=this.alloc(256)
    this.put(addr,cls||this.symbol('_OBJC_CLASS_$_'+name),3)
    this.objects.set(addr,{name,value})
    return addr
  }
  sharedObject(name,value) {
    if (!this.shared.has(name)) this.shared.set(name,this.object(name,value))
    return this.shared.get(name)
  }
  objName(addr) {
    const name=this.objects.get(addr)?.name || this.names.get(addr)?.replace(objcNames,'') || this.typesByAddress.get(addr)?.name
    if (name) return name
    if (!addr) return 'nil'
    if (addr>=this.image.base && addr<this.image.base+this.image.image.length-72) {
      const desc=this.ptr(addr+64)
      const t=this.descriptors.get(desc)
      if (t) {
        this.typesByAddress.set(addr,t)
        t.meta=addr;t.key=t.name
        return t.name
      }
    }
    return hex(addr)
  }
  message(superclass=false) {
    const obj=superclass?this.ptr(this.x(0)):this.x(0)
    const selector=this.string(this.x(1))
    const name=this.objName(obj)
    const key=name+'.'+selector
    if(this.options.objc)this.options.objc(key,this)
    this.objcCalls.add(key)
    if (!obj) return this.ret(0,0)
    if(name==='UIPasteboard')return this.pasteboardMessage(selector)
    const id=(i)=>this.objects.get(this.x(i))?.value
    const value=this.objects.get(obj)?.value
    if(name==='NSAttributedString') {
      if(selector==='initWithString:attributes:') {
        this.objects.get(obj).value={text:id(2)??'',attributes:id(3)}
        return this.ret(obj)
      }
      if(selector==='string')return this.ret(this.object('NSString',value?.text??''))
      if(selector==='length')return this.ret(value?.text?.length||0)
    }
    if((name==='NSHTTPCookieStorage'||name==='NSHTTPCookie')&&cookieMessage(this,name,selector,value,id)!==false)return
    if((name==='NSString'||name==='UIImage'||name==='UIBezierPath'||name.startsWith('UIColor')||name.startsWith('UIGraphics'))&&
      graphicsMessage(this,name,obj,selector,value)!==false)return
    if(name==='NSCache'&&this.objects.has(obj)) {
      // Cached values are retained guest objects, never preferences. Keep
      // references as such so the arena can trace them and reclaim evictions.
      const cache=this.objects.get(obj)
      cache.entries??=new Map()
      const entries=cache.entries,key=i=>id(i)??this.x(i)
      switch(selector) {
        case 'setCountLimit:':cache.limit=this.x(2);return
        case 'setTotalCostLimit:':cache.maxCost=this.x(2);return
        case 'objectForKey:':return this.ret(entries.get(key(2))?.ref||0)
        case 'removeObjectForKey:':entries.delete(key(2));return
        case 'removeAllObjects':entries.clear();return
        case 'setObject:forKey:':case 'setObject:forKey:cost:':{
          entries.delete(key(3))
          entries.set(key(3),{ref:this.x(2),cost:selector.endsWith('cost:')?this.x(4):0})
          let total=0
          if(cache.maxCost)for(const v of entries.values())total+=v.cost
          for(const [k,v] of entries) {
            if((!cache.limit||entries.size<=cache.limit)&&(!cache.maxCost||total<=cache.maxCost))break
            total-=v.cost;entries.delete(k)
          }
          return
        }
      }
    }
    // There is no on-device recognition service in this runtime. A failed
    // failable initializer allows the app to hide voice input gracefully.
    if(key==='SFSpeechRecognizer.initWithLocale:')return this.ret(0)
    if(key==='UIImagePickerController.isSourceTypeAvailable:')
      return this.ret(+!!this.options.mediaSources?.includes(this.x(2)))
    switch(selector) {
      case 'temporaryDirectory':return this.ret(this.object('NSURL','file:///guest/tmp/'))
      case 'stringFromByteCount:countStyle:':{
        const count=Number(BigInt.asIntN(64,this.reg(2))),style=this.x(3)
        const base=style===1||style===3?1024:1000
        const pow=Math.min(6,Math.max(0,Math.floor(Math.log(Math.abs(count)||1)/Math.log(base))))
        const unit=['bytes','KB','MB','GB','TB','PB','EB'][pow]
        const number=new Intl.NumberFormat(this.options.locale||'en-US',{maximumFractionDigits:Math.max(0,Math.min(pow-1,2))})
        return this.ret(this.object('NSString',count===0?'Zero bytes':number.format(count/(base**pow))+' '+(Math.abs(count)===1?'byte':unit)))
      }
      case 'substringFromIndex:':case 'substringToIndex:':case 'substringWithRange:':{
        // Both NSString and JavaScript string offsets count UTF-16 units.
        const start=selector==='substringToIndex:'?0:this.x(2)
        const end=selector==='substringToIndex:'?this.x(2):selector==='substringWithRange:'?start+this.x(3):value.length
        if(start>end||end>value.length)throw new Error('Invalid NSString substring range')
        return this.ret(this.object('NSString',value.slice(start,end)))
      }
      case 'initWithPattern:options:error:':{
        const options=this.x(3)
        let pattern=id(2)
        try {
          if(typeof pattern!=='string'||pattern.length>4096)throw new Error('Invalid expression')
          if(options&4)pattern=pattern.replace(/[.*+?^{}$()|[\]\\]/g,'\\$&')
          const flags='dgu'+(options&1?'i':'')+(options&8?'s':'')+(options&16?'m':'')
          this.objects.get(obj).value=new RegExp(pattern,flags)
          return this.ret(obj)
        }catch {
          if(this.x(4))this.put(this.x(4),this.object('NSError',{domain:'NSCocoaErrorDomain',code:2048}))
          return this.ret(0)
        }
      }
      case 'matchesInString:options:range:':case 'firstMatchInString:options:range:':{
        const text=id(2),start=this.x(4),length=this.x(5)
        if(typeof text!=='string'||start+length>text.length||length>1048576)throw new Error('Invalid regular expression range')
        const first=selector.startsWith('first'),matches=[]
        for(const match of text.slice(start,start+length).matchAll(value)) {
          if(this.x(3)&4&&match.index!==0)break
          if(matches.length>=4096)throw new Error('Too many regular expression matches')
          const result=this.object('NSTextCheckingResult',{indices:match.indices,start})
          if(first)return this.ret(result)
          matches.push(result)
        }
        return this.ret(first?0:this.object('NSArray',matches))
      }
      case 'numberOfRanges':return this.ret(value.indices.length)
      case 'range':case 'rangeAtIndex:':{
        const range=value.indices[selector==='range'?0:this.x(2)]
        return range?this.ret(value.start+range[0],range[1]-range[0]):this.ret(0x7fffffffffffffffn,0)
      }
      case 'URLForResource:withExtension:':
      case 'URLForResource:withExtension:subdirectory:':
      case 'pathForResource:ofType:':
      case 'pathForResource:ofType:inDirectory:':{
        const folder=selector.endsWith('subdirectory:')||selector.endsWith('inDirectory:')?id(4):undefined
        const file=this.bundleResources.resource(id(2),id(3),folder,this.options.locale)
        if(!file)return this.ret(0)
        return this.ret(selector.startsWith('URL')?this.object('NSURL',file.url):this.object('NSString',file.path))
      }
      case 'sleepForTimeInterval:':
        // Guest URLProtocol handlers can pace a sequence of local chunks.
        // Never block the browser worker with a synchronous host sleep.
        this.virtualDelay=(this.virtualDelay||0)+Math.max(0,this.double(0))
        return
      case 'contentsOfDirectoryAtURL:includingPropertiesForKeys:options:error:':{
        const dir=String(id(2)).replace(/\/?$/,'/')
        const entries=[]
        for(const file of this.files.keys()) {
          if(!file.startsWith(dir))continue
          const tail=file.slice(dir.length).replace(/\/$/,'')
          if(!tail||tail.includes('/')||(this.x(4)&4&&tail.startsWith('.')))continue
          entries.push(this.object('NSURL',file))
        }
        return this.ret(this.object('NSArray',entries))
      }
      case 'removeDeliveredNotificationsWithIdentifiers:':
      case 'removePendingNotificationRequestsWithIdentifiers:':
        return this.info('notification.clear',{delivered:selector.startsWith('removeDelivered'),count:id(2)?.length||0})
      case 'fontDescriptor':return this.ret(this.object('UIFontDescriptor',value))
      case 'fontDescriptorByAddingAttributes:':return this.ret(this.object('UIFontDescriptor',{...value,attrs:id(2)}))
      case 'fontDescriptorWithSymbolicTraits:':return this.ret(this.object('UIFontDescriptor',{...value,traits:this.x(2)}))
      case 'fontWithDescriptor:size:':return this.ret(this.object('UIFont',{...id(2),size:this.double(0)||id(2)?.size}))
      case 'monospacedSystemFontOfSize:weight:':
      case 'systemFontOfSize:weight:':
        return this.ret(this.object('UIFont',{family:selector.startsWith('mono')?'monospace':'system',size:this.double(0)}))
      case 'sizeWithAttributes:':{
        const size=id(2)?.NSFontAttributeName?.size||16
        this.double(0,String(value).length*size*0.56)
        this.double(1,size*1.2)
        return
      }
      case 'scaledValueForValue:':return this.double(0,this.double(0)*(this.options.fontScale||1))
      case 'callbackWithCustomScheme:':case 'callbackWithHTTPSHost:path:':
        return this.authCallback(selector,id(2),id(3))
      case 'doubleForKey:':return this.double(0,Number(this.prefs.get(id(2))||0))
      case 'setDouble:forKey:':this.prefs.set(id(2),this.double(0));return
      case 'requestAuthorizationWithOptions:completionHandler:':{
        const block=this.x(3),permission='notifications'
        const decision=this.options.permissions?.[permission]
        this.info('permission.request',{permission})
        if((!decision||decision==='ask')&&this.options.permission) {
          this.currentTask.permission={permission,block}
          this.options.permission(permission)
          return
        }
        this.call(this.ptr(block+16),{0:block,1:+(decision==='granted'),2:0,21:0})
        return
      }
      case 'registerForRemoteNotifications':this.info('notification.registered',{});return
      case 'isRegisteredForRemoteNotifications':return this.ret(+(this.options.permissions?.notifications==='granted'))
      case 'getNotificationSettingsWithCompletionHandler:':{
        const block=this.x(2)
        this.call(this.ptr(block+16),{0:block,1:this.object('UNNotificationSettings'),21:0})
        return
      }
      case 'authorizationStatus':return this.ret(({granted:2,denied:1})[this.options.permissions?.notifications]||0)
      case 'soundSetting':case 'alertSetting':case 'badgeSetting':return this.ret(this.options.permissions?.notifications==='granted'?2:1)
      case 'lastPathComponent':return this.ret(this.object('NSString',value.split('/').filter(Boolean).at(-1)||''))
      case 'stringByDeletingLastPathComponent':return this.ret(this.object('NSString',value.replace(/\/?[^/]+\/?$/,'')))
      case 'pathExtension':return this.ret(this.object('NSString',value.split('/').at(-1)?.match(/\.([^.]+)$/)?.[1]||''))
      case 'stringByDeletingPathExtension':return this.ret(this.object('NSString',value.replace(/\.[^./]+$/,'')))
      case 'stringByAppendingPathComponent:':return this.ret(this.object('NSString',value.replace(/\/?$/,'/')+id(2)))
      case 'setFormatOptions:':this.objects.get(obj).flags=this.x(2);return
      case 'stringFromDate:timeZone:formatOptions:':{
        const format=zoneFormatter(id(3)||'UTC')
        return this.ret(this.object('NSString',isoDate(id(2),format,this.x(4))))
      }
      case 'stringFromDate:':{
        const iso=new Date((id(2)+978307200)*1000).toISOString()
        return this.ret(this.object('NSString',this.objects.get(obj).flags&2048?iso:iso.replace(/\.\d+Z$/,'Z')))
      }
      case 'dateFromString:':{
        const time=Date.parse(id(2))
        return this.ret(Number.isFinite(time)?this.object('NSDate',time/1000-978307200):0)
      }
      case 'lock':case 'unlock':return // callbacks run serially on the guest worker
      case 'tryLock':return this.ret(1)
      case 'JSONObjectWithData:options:error:':{
        try {
          const json=JSON.parse(decoder.decode(id(2)))
          return this.ret(this.object(Array.isArray(json)?'NSArray':'NSDictionary',json))
        } catch {
          if(this.x(4))this.put(this.x(4),this.object('NSError',{code:3840}))
          return this.ret(0)
        }
      }
      case 'dataWithJSONObject:options:error:':
        return this.ret(this.object('NSData',encoder.encode(JSON.stringify(id(2)))))
      case 'isValidJSONObject:':return this.ret(+(typeof id(2)==='object'))
      case 'initWithRequest:cachedResponse:client:':
        this.objects.get(obj).value={request:this.x(2),client:this.x(4)}
        return this.ret(obj)
      case 'request':case 'client':return this.ret(value[selector])
      case 'initWithURL:statusCode:HTTPVersion:headerFields:':
        this.objects.get(obj).value={url:id(2),status:this.x(3),headers:id(5)}
        return this.ret(obj)
      case 'URLProtocol:didReceiveResponse:cacheStoragePolicy:':
      case 'URLProtocol:didLoadData:':
      case 'URLProtocol:didFailWithError:':
      case 'URLProtocolDidFinishLoading:':return this.protocolEvent(value,selector,this.x(3))
      case 'URL':return this.ret(typeof value.url==='string'?this.object('NSURL',value.url):value.url||0)
      case 'statusCode':return this.ret(value.status)
      case 'allHeaderFields':return this.ret(this.object('NSDictionary',value.headers))
      case 'valueForHTTPHeaderField:':{
        const key=id(2)?.toLowerCase()
        const field=Object.keys(value.headers||{}).find(name=>name.toLowerCase()===key)
        return this.ret(field==null?0:this.object('NSString',String(value.headers[field])))
      }
      case 'defaultDataStore':return this.ret(this.sharedObject(name))
      case 'allWebsiteDataTypes':return this.ret(this.object('NSSet',[]))
      case 'removeDataOfTypes:modifiedSince:completionHandler:':
        if(this.x(4))this.workQueue.push(this.x(4))
        return
      case 'sharedURLCache':return this.ret(this.sharedObject(name))
      case 'invalidateAndCancel':
        for(const task of this.activeDataTasks) {
          const value=this.objects.get(task).value
          if(value.session===obj)this.cancelDataTask(task,value)
        }
        return
      case 'removeAllCachedResponses':case 'finishTasksAndInvalidate':return
      case 'URLsForDirectory:inDomains:':{
        const directory=({9:'Documents',13:'Library/Caches',14:'Library/Application Support'})[this.x(2)]
        return this.ret(this.object('NSArray',directory?[this.object('NSURL','file:///guest/'+directory+'/')]:[]))
      }
      case 'fileExistsAtPath:':return this.ret(+(this.files.has(id(2))||!!this.bundleResources.key(id(2))))
      case 'removeItemAtURL:error:':case 'removeItemAtPath:error:':
        this.fileDates.delete(id(2))
        return this.ret(+(!this.bundleResources.contains(id(2))&&this.files.delete(id(2))))
      case 'createDirectoryAtURL:withIntermediateDirectories:attributes:error:':
      case 'createDirectoryAtPath:withIntermediateDirectories:attributes:error:':
        if(this.bundleResources.contains(id(2)))return this.ret(0)
        this.files.set(id(2),null)
        this.fileDates.set(id(2),Date.now())
        return this.ret(1)
      case 'dictionaryRepresentation':return this.ret(this.object('NSDictionary',Object.fromEntries(this.prefs)))
      case 'initWithType:localizedTitle:localizedSubtitle:icon:userInfo:':
        this.objects.get(obj).value={type:id(2),title:id(3),subtitle:id(4),icon:id(5)}
        return this.ret(obj)
      case 'setShortcutItems:':this.shortcuts=id(2)||[];return this.info('shortcut.items',{count:this.shortcuts.length})
      case 'removeAllDeliveredNotifications':case 'removeAllPendingNotificationRequests':
        return this.info('notification.clear',{delivered:selector.includes('Delivered')})
      case 'setBadgeCount:withCompletionHandler:':case 'setApplicationIconBadgeNumber:':
        return this.info('notification.badge',{count:this.x(2)})
      case 'defaultSearchableIndex':return this.ret(this.sharedObject(name,[]))
      case 'deleteAllSearchableItemsWithCompletionHandler:':
      case 'deleteSearchableItemsWithDomainIdentifiers:completionHandler:':
      case 'deleteSearchableItemsWithIdentifiers:completionHandler:':
        this.objects.get(obj).value=[]
        return
      case 'accessibilityContrast':return this.ret(this.options.highContrast?1:0)
      case 'isProtectedDataAvailable': return this.ret(this.options.locked?0:1)
      case 'applicationState':return this.ret(this.options.background?2:0)
      case 'initWithDynamicProvider:':{
        const block=this.x(2),invoke=this.ptr(block+16)
        const [target]=this.call(invoke,{0:block,1:this.sharedObject('UITraitCollection')})
        this.objects.get(obj).value=this.objects.get(Number(target))?.value
        return this.ret(obj)
      }
      case 'userInterfaceStyle':return this.ret(this.options.dark?2:1)
      case 'colorWithRed:green:blue:alpha:':
      case 'initWithRed:green:blue:alpha:':
      case 'initWithDisplayP3Red:green:blue:alpha:':{
        const rgb=[0,1,2].map(i=>Math.max(0,Math.min(255,Math.round(this.double(i)*255))))
        const css='rgba('+rgb.join(',')+','+this.double(3)+')'
        return this.ret(this.object('UIColor',css))
      }
      case 'initWithWhite:alpha:':{
        const n=Math.round(this.double(0)*255)
        return this.ret(this.object('UIColor','rgba('+[n,n,n,this.double(1)].join(',')+')'))
      }
      case 'setHTTPCookieStorage:':case 'setHTTPShouldSetCookies:':case 'setHTTPCookieAcceptPolicy:':
      case 'setTimeoutIntervalForRequest:':case 'setWaitsForConnectivity:':case 'setTimeoutIntervalForResource:':
      case 'setRequestCachePolicy:':case 'setHTTPMaximumConnectionsPerHost:':case 'setName:':
      case 'setMaxConcurrentOperationCount:':case 'setQualityOfService:':case 'setProtocolClasses:':
        if(this.objects.has(obj))this.objects.get(obj)[selector]=this.reg(2)
        return
      case 'sessionWithConfiguration:':case 'sessionWithConfiguration:delegate:delegateQueue:':
        return this.ret(this.object('NSURLSession',{configuration:this.x(2),delegate:selector.includes('delegate')?this.x(3):0}))
      case 'dataTaskWithRequest:':case 'dataTaskWithRequest:completionHandler:':{
        const task={session:obj,request:id(2),originalRequest:this.x(2),completion:selector.includes('completionHandler')?this.x(3):0,state:1}
        return this.ret(this.object('NSURLSessionDataTask',task))
      }
      case 'resume':{
        if(!value?.request||value.state!==1)return
        value.state=0
        this.activeDataTasks.add(obj)
        this.workQueue.push(()=>this.startDataTask(obj,value))
        return
      }
      case 'cancel':if(name==='NSURLSessionDataTask')this.cancelDataTask(obj,value);return
      case 'response':case 'error':return this.ret(value?.[selector]||0)
      case 'currentRequest':case 'originalRequest':return this.ret(value.originalRequest||0)
      case 'taskIdentifier':return this.ret(obj)
      case 'state':return this.ret(value?.state||0)
      case 'alloc': case 'new':return this.ret(this.object(name,undefined,obj))
      case 'initWithSuiteName:':case 'init':case 'copy':case 'retain':case 'autorelease':case 'self':return this.ret(obj)
      case 'release':case 'dealloc':return
      case 'class':return this.ret(this.objects.has(obj)?this.ptr(obj):obj)
      case 'appearance':case 'mainQueue':case 'sharedManager':
      case 'standardUserDefaults':case 'defaultCenter':case 'mainBundle':
      case 'processInfo':case 'currentDevice':case 'mainScreen':case 'sharedApplication':
      case 'defaultManager':case 'currentNotificationCenter':case 'sharedInstance':case 'shared':
      return this.ret(this.sharedObject(name))
      case 'ephemeralSessionConfiguration':case 'defaultSessionConfiguration':return this.ret(this.object(name,{ephemeral:selector==='ephemeralSessionConfiguration'}))
      case 'preferredContentSizeCategory':return this.ret(this.object('NSString','UICTContentSizeCategoryL'))
      case 'traitCollectionWithPreferredContentSizeCategory:':return this.ret(this.object('UITraitCollection',id(2)))
      case 'initForTextStyle:':return this.ret(obj)
      case 'fontWithName:size:':case 'systemFontOfSize:':return this.ret(this.object('UIFont',{family:id(2)||'system',size:this.double(0)}))
      case 'scaledFontForFont:maximumPointSize:compatibleWithTraitCollection:':return this.ret(this.x(2))
      case 'setTitleTextAttributes:':case 'setLargeTitleTextAttributes:':case 'addSubscriber:':return
      case 'setDelegate:':this.objects.get(obj).delegate=this.x(2);return
      case 'iconWithSystemImageName:':return this.ret(this.object(name,id(2)))
      case 'actionWithIdentifier:title:options:icon:':
      case 'actionWithIdentifier:title:options:icon:textInputButtonTitle:textInputPlaceholder:':{
        const action={id:id(2),title:id(3),icon:id(5)}
        this.info('notification.action',action)
        return this.ret(this.object(name,action))
      }
      case 'categoryWithIdentifier:actions:intentIdentifiers:options:':return this.ret(this.object(name,{id:id(2),actions:id(3)}))
      case 'setNotificationCategories:':this.info('notification.categories',{count:id(2)?.length||0});return
      case 'pastDiagnosticPayloads':
      case 'arguments':case 'allValues':return this.ret(this.object('NSArray',[]))
      case 'environment':return this.ret(this.object('NSDictionary',{}))
      case 'infoDictionary':return this.ret(this.object('NSDictionary',this.bundleInfo))
      case 'bundleIdentifier':return this.ret(this.object('NSString',this.bundleInfo.CFBundleIdentifier))
      case 'addObserverForName:object:queue:usingBlock:':return this.ret(this.object('Observer'))
      case 'addObserver:selector:name:object:':case 'removeObserver:':case 'setSharedURLCache:':return
      case 'stringArrayForKey:':{
        const value=this.prefs.get(id(2))
        return this.ret(Array.isArray(value)&&value.every(s=>typeof s==='string')?this.object('NSArray',value):0)
      }
      case 'objectForKeyedSubscript:':case 'objectForInfoDictionaryKey:':
      case 'dataForKey:':case 'objectForKey:':case 'stringForKey:':{
        const key=id(2)
        const dictionary=selector==='objectForInfoDictionaryKey:'?this.bundleInfo:
          selector==='objectForKeyedSubscript:'||name==='NSDictionary'?value:null
        const v=dictionary?Object.hasOwn(dictionary,key)?dictionary[key]:null:this.prefs.get(key)
        const type=typeof v==='string'?'NSString':v instanceof Uint8Array?'NSData':
          Array.isArray(v)?'NSArray':typeof v==='object'?'NSDictionary':'NSNumber'
        return this.ret(v==null?0:this.object(type,v))
      }
      case 'integerForKey:':case 'boolForKey:':return this.ret(Number(this.prefs.get(id(2))||0))
      case 'setBool:forKey:':case 'setInteger:forKey:':case 'setObject:forKey:':
        this.prefs.set(id(3),selector.startsWith('setObject')?id(2):this.x(2));return
      case 'removeObjectForKey:':this.prefs.delete(id(2));return
      case 'count':case 'length':return this.ret(value?.length||0)
      case 'isEqualToString:':return this.ret(+(value===id(2)))
      case 'respondsToSelector:':return this.ret(0)
      case 'userInterfaceIdiom':return this.ret(this.options.tablet?1:0)
    }
    throw new Error('Unsupported Objective-C message '+key)
  }
  dispatchAfter(block,item) {
    if(this.bufferingProtocol)return void this.workQueue.push(block)
    const until=Number(this.word(this.x(0)))/1e6
    if(until<=performance.now())return void this.workQueue.push(block)
    this.waiters.push({reason:'dispatch',until,block,item})
  }
  resume(waiter,registers={}) {
    if(waiter?.reason!=='dispatch')return super.resume(waiter,registers)
    const index=this.waiters.indexOf(waiter)
    if(index<0)return false
    this.waiters.splice(index,1)
    if(waiter.item && this.objects.get(waiter.item)?.value.cancelled)return false
    this.workQueue.push(waiter.block)
    return true
  }
  protocolEvent(stream,selector,ref) {
    if(stream.done)return
    const value=this.objects.get(ref)?.value
    switch(selector) {
      case 'URLProtocol:didReceiveResponse:cacheStoragePolicy:':
        stream.response=value
        stream.responseRef=ref
        break
      case 'URLProtocol:didLoadData:':
        if(!(value instanceof Uint8Array))throw new Error('Invalid URLProtocol data')
        if(stream.length+value.length>0x400000||stream.chunks.length>=16384)
          throw new Error('URLProtocol response too large')
        stream.length+=value.length
        stream.chunks.push(value)
        break
      case 'URLProtocol:didFailWithError:':
        stream.error=value?.code||-1
        stream.errorRef=ref
        stream.done=true
        break
      case 'URLProtocolDidFinishLoading:':stream.done=true;break
    }
    // Never re-enter a delegate from inside its URLProtocolClient callback.
    // Coalesce queued work, preserving the app's individual data boundaries.
    if(stream.task&&!stream.queued) {
      stream.queued=true
      this.workQueue.push(()=>this.flushProtocol(stream))
    }
  }
  flushProtocol(stream) {
    const {task}=stream
    stream.queued=false
    if(this.protocolTasks.get(task)!==stream)return
    const value=this.objects.get(task).value
    if(stream.responseRef)value.response=stream.responseRef
    if(!value.completion) {
      if(value.response&&!this.acceptResponse(task,value))return
      const chunks=stream.chunks
      stream.chunks=[]
      stream.length=0
      for(const chunk of chunks) {
        if(value.state!==0)return
        this.taskDelegate(task,value,'URLSession:dataTask:didReceiveData:',this.object('NSData',chunk))
      }
    }
    if(!stream.done||value.state!==0)return
    this.protocolTasks.delete(task)
    const reply=value.completion?this.protocolReply(stream):{error:stream.error}
    stream.chunks=[]
    this.finishDataTask(task,value,reply,stream.errorRef)
  }
  deliverDataTask(task,value,reply) {
    if(value.state!==0)return
    let stream=this.protocolTasks.get(task)
    // Older gateways and non-streaming fixtures supply one complete reply.
    if(!stream&&!reply?.partial)return this.finishDataTask(task,value,reply)
    if(!stream) {
      if(!reply.status||value.completion)throw new Error('Invalid data task response')
      stream={task,chunks:[],length:0,responseRef:this.httpResponse(reply)}
      this.protocolTasks.set(task,stream)
    }
    if(reply.body?.length) {
      if(!(reply.body instanceof Uint8Array)||stream.length+reply.body.length>0x400000||stream.chunks.length>=16384)
        throw new Error('Invalid data task chunk')
      stream.length+=reply.body.length
      stream.chunks.push(reply.body)
    }
    if(!reply.partial){stream.done=true;stream.error=reply.error}
    // Share the disposition, byte queue and completion contract with local
    // URLProtocol. A deferred decision can hold data until the guest accepts.
    this.flushProtocol(stream)
  }
  cancelDataTask(task,value) {
    if(value.state>=2)return
    value.state=2
    delete value.responseBlock
    delete value.pendingReply
    value.controller?.abort()
    const i=this.waiters.findIndex(waiter=>waiter.dataTask===task)
    if(i>=0)this.waiters.splice(i,1)
    const stream=this.protocolTasks.get(task)
    if(stream) {
      this.protocolTasks.delete(task)
      stream.done=true
      stream.chunks=[]
      if(stream.protocol) {
        const cls=this.ptr(stream.protocol)
        if(this.method(cls,'stopLoading'))this.invoke(stream.protocol,cls,'stopLoading')
      }
    }
    this.workQueue.push(()=>this.finishDataTask(task,value,{error:-999}))
  }
  // A data delegate must decide the disposition before the first body
  // callback. The handler can run immediately or after a guest suspension.
  acceptResponse(task,value,reply) {
    if(value.disposition!==undefined)return value.disposition===1
    const selector='URLSession:dataTask:didReceiveResponse:completionHandler:'
    const delegate=this.objects.get(task).delegate||this.objects.get(value.session).value.delegate
    if(!delegate||!this.method(this.ptr(delegate),selector))return true
    value.disposition=-1
    if(reply)value.pendingReply=reply
    const block=this.alloc(40)
    this.put(block,this.symbol('__NSConcreteGlobalBlock'),0x10000000,this.symbol('URLSession.disposition'),0,task)
    value.responseBlock=block
    this.invoke(delegate,this.ptr(delegate),selector,value.session,task,value.response,block)
    return false
  }
  responseDisposition(block,decision) {
    const task=this.ptr(block+32),value=this.objects.get(task)?.value
    if(value?.responseBlock!==block||value.state!==0)return
    delete value.responseBlock
    value.disposition=decision
    const stream=this.protocolTasks.get(task),reply=value.pendingReply
    delete value.pendingReply
    if(decision!==1)this.cancelDataTask(task,value)
    else if(stream)this.workQueue.push(()=>this.flushProtocol(stream))
    else if(reply)this.workQueue.push(()=>this.finishDataTask(task,value,reply))
  }
  taskDelegate(task,value,selector,arg) {
    const delegate=this.objects.get(task).delegate||this.objects.get(value.session).value.delegate
    if(!delegate)return
    const cls=this.ptr(delegate)
    if(this.method(cls,selector))this.invoke(delegate,cls,selector,value.session,task,arg)
  }
  httpResponse(reply) {
    const headers={...reply.headers}
    if(reply.cookies?.length)headers['set-cookie']=reply.cookies.join(', ')
    return this.object('NSHTTPURLResponse',{status:reply.status,url:reply.url?.href||reply.url,headers})
  }
  finishDataTask(task,value,reply,errorRef=0) {
    if(value.state===3||value.state===2&&reply?.error!==-999)return
    const error=errorRef||(!reply||reply.error?this.object('NSError',{domain:'NSURLErrorDomain',code:reply?.error||-1009}):0)
    const response=value.response||(error?0:this.httpResponse(reply))
    value.response=response
    if(!value.completion&&!error&&!this.acceptResponse(task,value,reply))return
    const data=error||reply.body==null?0:this.object('NSData',reply.body)
    Object.assign(value,{response,error,state:3})
    delete value.controller
    this.activeDataTasks.delete(task)
    const {completion}=value
    if(completion)return this.call(this.ptr(completion+16),{0:completion,1:data,2:response,3:error,21:0})
    if(data)this.taskDelegate(task,value,'URLSession:dataTask:didReceiveData:',data)
    this.taskDelegate(task,value,'URLSession:task:didCompleteWithError:',error)
  }
  startDataTask(task,value) {
    if(value.state!==0)return
    const {request,session,completion}=value
    const local=this.protocolResponse(request,session,true)
    const method=request.method||'GET'
    const url=new URL(this.objects.get(request.url).value)
    if(!local)value.controller=new AbortController()
    const delegate=this.objects.get(task).delegate||this.objects.get(session).value.delegate
    const reply=local??this.options.request?.({url,method,headers:request.headers,body:request.body,timeout:request.timeout,
      stream:!completion&&!!delegate,signal:value.controller.signal})
    this.info('network.request',{method,transport:local?'app':reply?.pending?'pending':reply?'fixture':'offline'})
    if(local?.pendingProtocol) {
      const stream=local.pendingProtocol
      stream.task=task
      this.protocolTasks.set(task,stream)
      return this.flushProtocol(stream)
    }
    const complete=reply=>this.deliverDataTask(task,value,reply)
    if(reply?.pending!=null)this.waiters.push({reason:'network',request:reply.pending,dataTask:task,complete,roots:[task,value,session,completion]})
    else complete(reply)
  }
  allocateTable(dict,capacity=this.x(0),original=0) {
    if (capacity>65536) throw new Error('Large collections are unsupported')
    const scale=original ? this.byte(original+32) : Math.max(1,Math.ceil(Math.log2(Math.max(1,capacity)*4/3)))
    if(scale>18)throw new Error('Invalid Swift collection scale')
    const buckets=2**scale
    const obj=this.alloc(64+Math.ceil(buckets/64)*8)
    const ref=this.typesByAddress.get(this.x(20))?.typeref
    // The capacity is measured in buckets, not bytes. A user-defined
    // struct may be much larger than an existential box.
    const stride=ref?.parts.slice(1).reduce((max,p)=>{
      const type=this.descriptors.get(p.ref)
      if(!type||type.flags&0x80||type.kind===16)return max
      const meta=this.resolveType(type)
      return Math.max(max,this.ptr(this.ptr(meta-8)+72)+8)
    },0)||0
    const keyBytes=ref?.key.match(/\]ySS/)?16:Math.max(64,stride)
    const keys=this.alloc(buckets*keyBytes)
    this.put(obj,this.x(20),3,0,Math.trunc(buckets*.75),scale,0,keys)
    if (dict)this.put(obj+56,this.alloc(buckets*Math.max(96,stride)))
    this.freshCollections.add(obj)
    return this.ret(obj)
  }
  // Hashes are private to this guest heap. Stable hashes keep runs reproducible.
  hash(seed,value) {
    return this.oil.hash(seed,value)
  }
  // A transaction may publish an observable model change and then clear a
  // local loading flag. Neither write should narrow a pending root refresh.
  invalidateView(owner=0) {
    this.dirtyFrom=this.dirty?Math.min(this.dirtyFrom??0,owner):owner
    this.dirty=true
  }
  // Swift may emit different key-path descriptors for the same computed
  // property in different compilation units. Track the shared registrar,
  // so aliases always invalidate the earliest mounted reader of the model.
  invalidateObservation() {
    if(!this.views?.length||this.uiKit||this.dirty&&this.dirtyFrom===0)return this.invalidateView()
    const self=this.x(20),registrar=self&&this.ptr(self)
    const owner=registrar?this.views.findIndex(view=>view.observed?.has(registrar)):-1
    this.invalidateView(Math.max(owner,0))
  }
  dispatch(name) {
    if(name==='URLSession.disposition')return this.responseDisposition(this.x(0),this.x(1))
    if(name.startsWith('_$s10Foundation4DateV11FormatStyleV')) {
      const field=name.match(/V\d+(hour|minute|month|day|year)yA2E6SymbolV/)?.[1]
      if(field) {
        const format={...this.objects.get(this.ptr(this.x(20)))?.value}
        format[field]=field==='month'?'short':field==='minute'?'2-digit':'numeric'
        return this.put(this.x(8),this.object('DateFormat',format))
      }
      if(name.endsWith('vgZ')||name.endsWith('FZ'))return this.put8(this.x(8),name.includes('omitted')?0:name.includes('standard')?2:1)
    }
    if (name.includes('HasherV8_combine')) return this.put(this.x(20),this.hash(this.word(this.x(20)),this.reg(0)))
    if (name.includes('HasherV5_hash')) return this.ret(this.hash(this.reg(0),this.reg(1)))
    switch(name) {
      case '__swift_stdlib_strtod_clocale':return this.ret(parseDouble(this,this.x(0),this.x(1)))
      case '_$sSS10FoundationE6format_S2Sh_s7CVarArg_pdtcfC':
        return this.ret(...this.pair(formattedString(this,this.str(),this.x(2))))
      case '_$sSS18_uncheckedFromUTF8ySSSRys5UInt8VGFZ':{
        const count=this.x(1)
        if(count>0x100000)throw new Error('String exceeds size limit')
        return this.ret(...this.pair(count?this.string(this.x(0),count):''))
      }
      case '_$sSS17UnicodeScalarViewV6appendyys0A0O0B0VF':{
        const cp=this.x(0)>>>0
        if(cp>0x10ffff||cp>=0xd800&&cp<=0xdfff)throw new Error('Invalid Unicode scalar')
        return this.put(this.x(20),...this.pair(this.strAt(this.x(20))+String.fromCodePoint(cp)))
      }
      case '_$sSsySsSnySS5IndexVGcig':return this.ret(this.reg(0),this.reg(1),this.reg(4),this.reg(5))
      case '_$sSsySJSS5IndexVcig':{
        const t=this.stringIndices(this.str(3))
        return this.ret(...this.pair(t.chars[t.index(this.reg(0))]))
      }
      case '_$sSsySsSScfC':return this.ret(15,(BigInt(encoder.encode(this.str()).length)<<16n)|7n,this.reg(0),this.reg(1))
      case '_$sSs8UTF8ViewV8distance4from2toSiSS5IndexV_AGtF':return this.ret((this.reg(1)>>16n)-(this.reg(0)>>16n))
      case '_$sSs8distance4from2toSiSS5IndexV_AEtF':{
        const t=this.stringIndices(this.str(4))
        return this.ret(t.index(this.reg(1))-t.index(this.reg(0)))
      }
      case '_$sSs5index5afterSS5IndexVAD_tF':
      case '_$sSs5index_8offsetBy07limitedC0SS5IndexVSgAE_SiAEtF':{
        const limited=name.includes('limited'),t=this.stringIndices(this.str(limited?5:3))
        const i=t.index(this.reg(0)),n=limited?Number(BigInt.asIntN(64,this.reg(1))):1
        const end=limited?t.index(this.reg(2)):0
        if(i+n<0||i+n>t.chars.length||(limited&&(n>0?end>=i&&i+n>end:end<=i&&i+n<end)))return this.ret(0,1)
        return this.ret(t.at(i+n),0)
      }
      case '_$s17_StringProcessing5RegexV10firstMatch2inAC0E0Vyx_GSgSs_tKF':
      case '_$s17_StringProcessing5RegexV10wholeMatch2inAC0E0Vyx_GSgSs_tKF':{
        const {source,flags}=this.objects.get(this.ptr(this.x(20))).value
        const input=encoder.encode(this.str(2)).subarray(Number(this.reg(0)>>16n),Number(this.reg(1)>>16n))
        const s=decoder.decode(input)
        const match=new RegExp(name.includes('wholeMatch')?'^(?:'+source+')$':source,flags+'d').exec(s)
        const out=this.x(8)
        const value=match?this.object('RegexMatch',{match,offset:this.reg(0),a:this.reg(2),b:this.reg(3)}):0
        this.put(out,value,0,0,0)
        this.put8(out+32,+!value)
        return
      }
      case '_$s17_StringProcessing14RegexComponentP5regexAA0C0Vy0C6OutputQzGvgTj':return this.put(this.x(8),this.ptr(this.x(20)))
      case '_$sSS8IteratorV4nextSJSgyF':{
        const p=this.x(20),offset=this.ptr(p+16),end=this.ptr(p+24)
        if(offset>=end)return this.ret(0,0)
        const string=this.stringIndices(this.strAt(p))
        const index=string.index(BigInt(offset)<<16n)
        if(index<0||index>=string.chars.length)return this.ret(0,0)
        this.put(p+16,string.at(index+1)>>16n)
        return this.ret(...this.pair(string.chars[index]))
      }
      case '_$s10Foundation3URLV14resourceValues7forKeysAA011URLResourceD0VShySo16NSURLResourceKeyaG_tKF':{
        const url=this.objects.get(this.ptr(this.x(20)))?.value
        const data=this.bundleResources.contains(url)?this.bundleResources.read(url):this.files.get(url)
        if(data===undefined){
          this.reg(21,this.object('NSError',{domain:'NSCocoaErrorDomain',code:260}))
          return
        }
        return this.put(this.x(8),this.object('URLResourceValues',{size:data?.byteLength,date:this.fileDates.get(url)}))
      }
      case '_$s10Foundation17URLResourceValuesV8fileSizeSiSgvg':{
        const {size}=this.objects.get(this.ptr(this.x(20))).value
        return this.ret(size??0,+(size==null))
      }
      case '_$s10Foundation17URLResourceValuesV23contentModificationDateAA0F0VSgvg':{
        const {date}=this.objects.get(this.ptr(this.x(20))).value
        this.write(this.x(8),new Uint8Array(new Float64Array([date==null?0:date/1000-978307200]).buffer))
        return this.put8(this.x(8)+8,+(date==null))
      }
      case '_$s10Foundation4DataV10contentsOf7optionsAcA3URLVh_So20NSDataReadingOptionsVtKcfC':{
        const url=this.objects.get(this.ptr(this.x(0)))?.value
        const data=this.bundleResources.contains(url)?this.bundleResources.read(url):this.files.get(url)
        if(!(data instanceof Uint8Array)){
          this.reg(21,this.object('NSError',{domain:'NSCocoaErrorDomain',code:260}))
          return this.ret(0,0)
        }
        return this.ret(...this.dataPair(data))
      }
      case '_$s10Foundation4DataV5write2to7optionsyAA3URLV_So20NSDataWritingOptionsVtKF':{
        const url=this.objects.get(this.ptr(this.x(0)))?.value
        if(typeof url!=='string'||!url.startsWith('file:///')||this.bundleResources.contains(url) || this.x(1)&2 && this.files.has(url)) {
          this.reg(21,this.object('NSError',{domain:'NSCocoaErrorDomain',code:this.files.has(url)?516:513}))
          return
        }
        this.files.set(url,this.data(this.reg(2),this.reg(3)).slice())
        this.fileDates.set(url,Date.now())
        return
      }
      case '_UIAccessibilityIsReduceMotionEnabled':return this.ret(+!!this.options.reduceMotion)
      case '_UIAccessibilityIsVoiceOverRunning':return this.ret(+!!this.options.voiceOver)
      case '_$sSS6append10contentsOfyx_tSTRzSJ7ElementRtzlF':{
        const p=this.x(0)
        const value=this.describe(this.x(1))==='Ss'?decoder.decode(encoder.encode(this.strAt(p+16)).subarray(Number(this.word(p)>>16n),Number(this.word(p+8)>>16n))):this.strAt(p)
        return this.put(this.x(20),...this.pair(this.strAt(this.x(20))+value))
      }
      case '_$sSm17_StringProcessingSs11SubSequenceRtzrlE9replacing_4with15maxReplacementsxqd_0__qd__SitSlRd__AA14RegexComponentRd_0_SJ7ElementRtd__r0_lF':{
        const {source,flags}=this.objects.get(this.ptr(this.x(0))).value
        const input=this.strAt(this.x(20)),replacement=this.strAt(this.x(1))
        let count=this.x(2)
        const result=input.replace(new RegExp(source,flags+'g'),m=>count-->0?replacement:m)
        return this.put(this.x(8),...this.pair(result))
      }
      case '_$s17_StringProcessing5RegexV06_regexA07versionACyxGSS_SitcfC':{
        const literal=this.str()
        if(literal.length>4096)throw new Error('Regular expression exceeds size limit')
        const source=literal.replace(/^#*\/|\/#*$/g,'')
        return this.put(this.x(8),this.object('Regex',{source,flags:'u'}))
      }
      case '_$s17_StringProcessing5RegexV11ignoresCaseyACyxGSbF':{
        const {source}=this.objects.get(this.ptr(this.x(20))).value
        return this.put(this.x(8),this.object('Regex',{source,flags:this.x(0)?'iu':'u'}))
      }
      case '_$sSO9hashValueSivg':return this.ret(this.hash(0,this.reg(0)))
      case '_$s10Foundation4DateV19RelativeFormatStyleV05UnitsE0V4wideAGvgZ':
      case '_$s10Foundation4DateV19RelativeFormatStyleV12PresentationV5namedAGvgZ':
        return this.put8(this.x(8),1)
      case '_$s10Foundation11FormatStylePA2A4DateV08RelativebC0VRszrlE8relative12presentation05unitsC0A2G12PresentationV_AG05UnitsC0VtFZ':
        return this.put(this.x(8),this.object('DateFormat',{relative:true,named:!!this.byte(this.x(0)),wide:!!this.byte(this.x(1))}))
      case '_$s10Foundation11FormatStylePA2A4DateVABVRszrlE8dateTimeAFvgZ':
        return this.put(this.x(8),this.object('DateFormat',{}))
      case '_$s10Foundation11FormatStylePA2A4DateV07ISO8601bC0VRszrlE7iso8601AGvgZ':
        return this.put(this.x(8),this.object('DateFormat',{iso8601:true}))
      case '_$s10Foundation4DateV18ISO8601FormatStyleV3dayAEyF':
      case '_$s10Foundation4DateV18ISO8601FormatStyleV4yearAEyF':
      case '_$s10Foundation4DateV18ISO8601FormatStyleV5monthAEyF':{
        const field=name.match(/V\d+(day|month|year)AEyF$/)[1]
        const format=this.objects.get(this.ptr(this.x(20)))?.value
        return this.put(this.x(8),this.object('DateFormat',{...format,iso8601:true,[field]:true}))
      }
      case '_$s10Foundation4DateV9formattedy12FormatOutputQzxAA0D5StyleRzAC0D5InputRtzlF':
      case '_$s10Foundation4DateV9formatted4date4timeSSAC11FormatStyleV0bG0V_AH04TimeG0VtF':{
        const date=new Date((this.view(this.x(20),8).getFloat64(0,true)+978307200)*1000)
        const generic=name.includes('FormatOutput')
        const options=generic?this.objects.get(this.ptr(this.x(0)))?.value:{
          dateStyle:this.byte(this.x(0))?'medium':undefined,timeStyle:[undefined,'short','medium'][this.byte(this.x(1))]}
        let result
        if(options?.relative) {
          const delta=(date.getTime()-Date.now())/1000
          const units=[['year',31557600],['month',2629800],['week',604800],['day',86400],['hour',3600],['minute',60],['second',1]]
          const [unit,seconds]=units.find(([,seconds])=>seconds<=Math.abs(delta))||units.at(-1)
          const format=new Intl.RelativeTimeFormat(this.options.locale,{numeric:options.named?'auto':'always',style:options.wide?'long':'short'})
          result=this.pair(format.format(Math.round(delta/seconds),unit))
        }else if(options?.iso8601) {
          const iso=date.toISOString(),datePart=iso.slice(0,10).split('-')
          const parts=datePart.filter((_,i)=>options[['year','month','day'][i]])
          result=this.pair(parts.length?parts.join('-'):iso.replace(/\.\d+Z$/,'Z'))
        }else result=this.pair(new Intl.DateTimeFormat(this.options.locale,options).format(date))
        return generic?this.put(this.x(8),...result):this.ret(...result)
      }
      case '_$sSy10FoundationE32localizedCaseInsensitiveContainsySbqd__SyRd__lF':{
        const canonical=s=>s.normalize('NFC').toLocaleLowerCase()
        return this.ret(+canonical(this.strAt(this.x(20))).includes(canonical(this.strAt(this.x(0)))))
      }
      case '_$sSH13_rawHashValue4seedS2i_tFTj':{
        const p=this.x(20),meta=this.x(1)
        if(this.describe(meta)==='SS')return this.ret(this.hash(this.reg(0),this.strAt(p)))
        if(this.describe(meta)==='AnyHashable') {
          const key=this.anyValue(p)
          if(typeof key==='string')return this.ret(this.hash(this.reg(0),key))
        }
        return this.ret(this.hash(this.reg(0),this.read(p,this.sizeOf(meta)).join(',')))
      }
      case '_$s11Observation0A9RegistrarV7willSet_7keyPathyx_s03KeyF0Cyxq_GtAA10ObservableRzr0_lF':return
      case '_$s11Observation0A9RegistrarV6didSet_7keyPathyx_s03KeyF0Cyxq_GtAA10ObservableRzr0_lF':
        return this.invalidateObservation()
      case '_$sSKsSS7ElementRtzrlE6joined9separatorS2S_tF':
      case '_$sSTsSy7ElementRpzrlE6joined9separatorS2S_tF':{
        const a=this.ptr(this.x(20)),type=this.describe(this.x(2))
        const slice=type.startsWith('ArraySlice'),sub=type==='SaySsG'||type.endsWith(']ySsG>')
        const first=slice?this.ptr(this.x(20)+16):0,n=slice?Number(this.word(this.x(20)+24)>>1n):this.ptr(a+16)
        const base=slice?this.ptr(this.x(20)+8):a+32
        if(n>65536 || first>n)throw new Error('String collection exceeds limit')
        const strings=[]
        for(let i=first;i<n;i++){
          const p=base+i*(sub?32:16)
          strings.push(sub?decoder.decode(encoder.encode(this.strAt(p+16)).subarray(Number(this.word(p)>>16n),Number(this.word(p+8)>>16n))):this.strAt(p))
        }
        return this.ret(...this.pair(strings.join(this.str())))
      }
      case '_$sSS14removeSubrangeyySnySS5IndexVGF':{
        const dest=this.x(20),t=this.stringIndices(this.strAt(dest))
        const a=t.index(this.reg(0)),b=t.index(this.reg(1))
        if(a<0||b<a||b>t.chars.length)throw new Error('Invalid Swift string range')
        const result=t.chars.slice(0,a).concat(t.chars.slice(b))
        return this.put(dest,...this.pair(typeof result==='string'?result:result.join('')))
      }
      case '_$sSSySJSS5IndexVcig':{
        const t=this.stringIndices(this.str(1))
        return this.ret(...this.pair(t.chars[t.index(this.reg(0))]))
      }
      case '_$sSS5index5afterSS5IndexVAD_tF':
      case '_$sSS5index6beforeSS5IndexVAD_tF':
      case '_$sSS5index_8offsetBySS5IndexVAD_SitF':
      case '_$sSS5index_8offsetBy07limitedC0SS5IndexVSgAE_SiAEtF':{
        const limit=name.includes('limited'),offset=name.includes('offset')
        const t=this.stringIndices(this.str(limit?3:offset?2:1))
        const i=t.index(this.reg(0)),n=offset?Number(BigInt.asIntN(64,this.reg(1))):name.includes('before')?-1:1
        const end=limit?t.index(this.reg(2)):0
        if(i+n<0||i+n>t.chars.length||(limit&&((n>0&&end>=i&&i+n>end)||(n<0&&end<=i&&i+n<end))))return this.ret(0,1)
        return this.ret(t.at(i+n),0)
      }
      case '_$sSS8distance4from2toSiSS5IndexV_AEtF':{
        const t=this.stringIndices(this.str(2))
        return this.ret(t.index(this.reg(1))-t.index(this.reg(0)))
      }
      case '_$sSSySsSnySS5IndexVGcig':return this.ret(this.reg(0),this.reg(1),this.reg(2),this.reg(3))
      case '_$sSS14_fromSubstringySSSshFZ':
      case '_$sSs10lowercasedSSyF':case '_$sSs10uppercasedSSyF':{
        const range=encoder.encode(this.str(2)).subarray(Number(this.reg(0)>>16n),Number(this.reg(1)>>16n))
        const str=decoder.decode(range)
        return this.ret(...this.pair(name.includes('uppercased')?str.toUpperCase():name.includes('lowercased')?str.toLowerCase():str))
      }
      case '_$sSJ10asciiValues5UInt8VSgvg':return this.ret(this.str().charCodeAt(0)<128?this.str().charCodeAt(0):256)
      case '_$sSJ13hexDigitValueSiSgvg':{
        const text=this.str()
        return /^\p{Hex_Digit}$/u.test(text)?this.ret(parseInt(text.normalize('NFKC'),16),0):this.ret(0,1)
      }
      case '_$sSJ11isUppercaseSbvg':return this.ret(+/^\p{Uppercase}/u.test(this.str()))
      case '_$sSJ12isWhitespaceSbvg':return this.ret(+/^\s/u.test(this.str()))
      case '_$sSJ8isLetterSbvg':return this.ret(+/^\p{L}/u.test(this.str()))
      case '_$sSJ8isNumberSbvg':return this.ret(+/^\p{N}/u.test(this.str()))
      case '_$sSJ10uppercasedSSyF':return this.ret(...this.pair(this.str().toUpperCase()))
      case '_objc_getClass':case '_objc_lookUpClass':{
        const name=this.string(this.x(0))
        return this.ret(this.symbol('_OBJC_CLASS_$_'+name))
      }
      case '_$sSh15minimumCapacityShyxGSi_tcfC':return this.x(0)?this.allocateTable(false):this.ret(this.emptyDict)
      case '_$s10Foundation4DateV36_unconditionallyBridgeFromObjectiveCyACSo6NSDateCSgFZ':
        return this.write(this.x(8),new Uint8Array(new Float64Array([this.objects.get(this.x(0))?.value??0]).buffer))
      case '_$sSy10FoundationE31localizedCaseInsensitiveCompareySo18NSComparisonResultVqd__SyRd__lF':
      case '_$sSy10FoundationE24localizedStandardCompareySo18NSComparisonResultVqd__SyRd__lF':
      case '_$sSy10FoundationE22caseInsensitiveCompareySo18NSComparisonResultVqd__SyRd__lF':
        return this.ret(Math.sign(this.strAt(this.x(20)).localeCompare(this.strAt(this.x(0)),undefined,{sensitivity:'accent',numeric:name.includes('Standard')})))
      case '_$s11Observation04withA8Tracking_8onChangexxyXE_yyYbcyXKtlF':{
        const result=this.call(this.x(0),{8:this.reg(8),20:this.reg(1),21:0})
        return this.ret(...result.slice(0,4))
      }
      case '_$s10Foundation11JSONDecoderC19keyDecodingStrategyAC03KeydE0OvsTj':{
        this.objects.set(this.x(20),{name:'JSONDecoder',snake:true})
        return
      }
      case '_$s10Foundation12CharacterSetV12charactersInACSSh_tcfC':return this.put(this.x(8),this.object('NSCharacterSet',this.str()))
      case '_$s10Foundation12CharacterSetV11whitespacesACvgZ':
      case '_$s10Foundation12CharacterSetV22whitespacesAndNewlinesACvgZ':return this.put(this.x(8),this.object('NSCharacterSet'))
      case '_$s10Foundation12CharacterSetV8containsySbs7UnicodeO6ScalarVF':{
        const set=this.objects.get(this.ptr(this.x(20)))?.value
        const char=String.fromCodePoint(this.x(0))
        return this.ret(+(set?set.includes(char):/\s/.test(char)))
      }
      case '_$sSy10FoundationE7folding7options6localeSSSo22NSStringCompareOptionsV_AA6LocaleVSgtF':{
        let s=this.strAt(this.x(20))
        const flags=this.x(0)
        if(flags&256)s=s.normalize('NFKC')
        if(flags&128)s=s.normalize('NFD').replace(/\p{M}/gu,'')
        if(flags&1)s=s.toLowerCase()
        return this.ret(...this.pair(s))
      }
      case '_$s10Foundation3URLV14pathComponentsSaySSGvg':
      case '_$sSy10FoundationE10components11separatedBySaySSGqd___tSyRd__lF':{
        let parts
        if(name.includes('pathComponents')) {
          const url=this.objects.get(this.ptr(this.x(20))).value
          const path=new URL(url,'https://local.invalid/').pathname
          parts=path.split('/').filter(Boolean).map(s=>{
            try{return decodeURIComponent(s)}catch{return s}
          })
          if(path.startsWith('/')&&/^(?:\w+:)?\//.test(url))parts.unshift('/')
        }else parts=this.strAt(this.x(20)).split(this.strAt(this.x(0)))
        const array=this.alloc(32+parts.length*16)
        this.put(array,this.frameworkType('Array<SS>'),3,parts.length,parts.length*2+1)
        parts.forEach((s,i)=>this.put(array+32+i*16,...this.pair(s)))
        return this.ret(array)
      }
      case '_$sSy10FoundationE11capitalizedSSvg':
        return this.ret(...this.pair(this.strAt(this.x(20)).replace(/\b\w/g,c=>c.toUpperCase())))
      case '_$sSy10FoundationE18trimmingCharacters2inSSAA12CharacterSetV_tF':
      {
        const set=this.objects.get(this.ptr(this.x(0)))?.value
        const s=this.stringProtocol(this.x(20),this.x(1))
        if(typeof set!=='string')return this.ret(...this.pair(s.trim()))
        let a=0,b=s.length
        while(a<b&&set.includes(s[a]))a++
        while(b>a&&set.includes(s[b-1]))b--
        return this.ret(...this.pair(s.slice(a,b)))
      }
      case '_$sSy10FoundationE8containsySbqd__SyRd__lF':
        return this.ret(+this.stringProtocol(this.x(20),this.x(1)).includes(this.stringProtocol(this.x(0),this.x(2))))
      case '_$sSy10FoundationE20replacingOccurrences2of4with7options5rangeSSqd___qd_0_So22NSStringCompareOptionsVSnySS5IndexVGSgtSyRd__SyRd_0_r0_lF':
      {
        const s=this.strAt(this.x(20)),match=this.strAt(this.x(0)),replacement=this.strAt(this.x(1))
        const pattern=this.x(2)&1024?new RegExp(match,'gu'):match
        return this.ret(...this.pair(s.replaceAll(pattern,replacement)))
      }
      case '_$sSS5countSivg':return this.ret([...new Intl.Segmenter().segment(this.str())].length)
      case '_$sSS9UTF16ViewV5countSivg':return this.ret(this.str().length)
      case '_$sSS10FoundationE8EncodingV4utf8ACvgZ':return this.put(this.x(8),4)
      case '_$sSS10FoundationE8EncodingV5asciiACvgZ':return this.put(this.x(8),1)
      case '_$sSS10FoundationE4data8encodingSSSgAA4DataVh_SSAAE8EncodingVtcfC':
        return this.ret(...this.pair(decoder.decode(this.data())))
      case '_$sSS10FoundationE4data5using20allowLossyConversionAA4DataVSgSSAAE8EncodingV_SbtF':
        return this.ret(...this.dataPair(encoder.encode(this.str(2))))
      case '_$ss27_bridgeAnythingToObjectiveCyyXlxlF':{
        const type=this.describe(this.x(1))
        if(type.startsWith('SDy')||type.startsWith('Say'))return this.ret(this.object(type.startsWith('Say')?'NSArray':'NSDictionary',this.collection(this.ptr(this.x(0)),type)))
        if(type==='SS')return this.ret(this.object('NSString',this.strAt(this.x(0))))
        return this.ret(this.ptr(this.x(0)))
      }
      case '_$sSo17OS_dispatch_queueC8DispatchE10AttributesV10concurrentAEvgZ':return this.put(this.x(8),1)
      case '_$sSo17OS_dispatch_queueC8DispatchE4sync7executexxyKXE_tKlF':{
        const result=this.call(this.x(0),{8:this.reg(8),20:this.reg(1),21:0})
        this.reg(21,result[8])
        return this.ret(...result.slice(0,4))
      }
      case '_$s8Dispatch0A8WorkItemC5flags5blockAcA0abC5FlagsV_yyXBtcfc':
        return this.ret(this.object('WorkItem',{block:this.x(1)}))
      case '_$s8Dispatch0A8WorkItemC6cancelyyFTj':
        this.objects.get(this.x(20)).value.cancelled=true
        return
      case '_$sSo17OS_dispatch_queueC8DispatchE10asyncAfter8deadline7executeyAC0D4TimeV_AC0D8WorkItemCtF':{
        const item=this.objects.get(this.x(1)).value
        if(!item.cancelled)this.dispatchAfter(item.block,this.x(1))
        return
      }
      case '_$ss18_DictionaryStorageC6resize8original8capacity4moveAByxq_Gs05__RawaB0C_SiSbtFZ':
      case '_$ss11_SetStorageC6resize8original8capacity4moveAByxGs05__RawaB0C_SiSbtFZ':
      case '_$ss18_DictionaryStorageC4copy8originalAByxq_Gs05__RawaB0C_tFZ':
      case '_$ss11_SetStorageC4copy8originalAByxGs05__RawaB0C_tFZ':
        return this.allocateTable(name.includes('Dictionary'),name.includes('copy')?this.ptr(this.x(0)+24):this.x(1),name.includes('copy')?this.x(0):0)
      case '_$s10Foundation3URLV25deletingLastPathComponentACyF':{
        const url=new URL(this.objects.get(this.ptr(this.x(20))).value)
        url.pathname=url.pathname.replace(/[^/]+\/?$/,'')
        return this.put(this.x(8),this.object('NSURL',url.href))
      }
      case '_$s8Dispatch0A4TimeV3nowACyFZ':return this.put(this.x(8),Math.round(performance.now()*1e6))
      case '_$s8Dispatch0A4TimeV17uptimeNanosecondss6UInt64Vvg':return this.ret(this.word(this.x(20)))
      case '_$s8Dispatch0A4TimeV17uptimeNanosecondsACs6UInt64V_tcfC':return this.put(this.x(8),this.reg(0))
      case '_$s8Dispatch1poiyAA0A4TimeVAD_SdtF':return this.put(this.x(8),this.word(this.x(0))+BigInt(Math.round(this.double(0)*1e9)))
      case '_$sSo17OS_dispatch_queueC8DispatchE6global3qosAbC0D3QoSV0G6SClassO_tFZ':return this.ret(this.sharedObject('OS_dispatch_queue.global'))
      case '_$sSo17OS_dispatch_queueC8DispatchE10asyncAfter8deadline3qos5flags7executeyAC0D4TimeV_AC0D3QoSVAC0D13WorkItemFlagsVyyXBtF':
        return this.dispatchAfter(this.x(3))
      case '_$ss018_bridgeAnyObjectToB0yypyXlSgF':
        return this.put(this.x(8),this.reg(0),0,0,this.x(0)?this.ptr(this.x(0)):this.frameworkType('yXl'))
      case '_$s10Foundation3URLV17lastPathComponentSSvg':{
        const u=new URL(this.objects.get(this.ptr(this.x(20))).value)
        return this.ret(...this.pair(decodeURIComponent(u.pathname.split('/').filter(Boolean).at(-1)||'')))
      }
      case '_$s10Foundation22_convertNSErrorToErrorys0E0_pSo0C0CSgF':
        return this.ret(this.x(0)||this.object('NSError',{code:-1}))
      case '_swift_errorRetain':case '_swift_errorRelease':return
      case '_$sSS10lowercasedSSyF':return this.ret(...this.pair(this.str().toLowerCase()))
      case '_$sSS10uppercasedSSyF':return this.ret(...this.pair(this.str().toUpperCase()))
      case '_$sSS9hasPrefixySbSSF':return this.ret(+this.str(2).startsWith(this.str()))
      case '_$sSS9hasSuffixySbSSF':return this.ret(+this.str(2).endsWith(this.str()))
      case '_$s11ActivityKit0A17UIDismissalPolicyV9immediateACvgZ':return this.put(this.x(8),0)
      case '_$s11ActivityKit0A0C10activitiesSayACyxGGvgZ':return this.ret(this.emptyArray)
      case '_$s11ActivityKit0A17AuthorizationInfoCACycfc':return this.ret(this.x(20))
      case '_$s11ActivityKit0A17AuthorizationInfoC20areActivitiesEnabledSbvg':return this.ret(0)
      case '_$s11ActivityKit0A0C3end_15dismissalPolicyyAA0A7ContentVy0F5StateQzGSg_AA0a11UIDismissalE0VtYaFTj':
        this.continuation=this.ptr(this.x(22)+8)
        return
      case '_$sSh10FoundationE36_unconditionallyBridgeFromObjectiveCyShyxGSo5NSSetCSgFZ':return this.ret(this.emptyDict)
      case '_$s10Foundation6LocaleV7currentACvgZ':
      case '_$s10Foundation6LocaleV19autoupdatingCurrentACvgZ':
        return this.put(this.x(8),this.object('NSLocale',this.options.locale||Intl.DateTimeFormat().resolvedOptions().locale))
      case '_$s10Foundation6LocaleV10identifierACSS_tcfC':
        return this.put(this.x(8),this.object('NSLocale',this.str()))
      case '_$s10Foundation6LocaleV19_bridgeToObjectiveCSo8NSLocaleCyF':
        return this.ret(this.ptr(this.x(20)))
      case '_$s10Foundation8TimeZoneV10identifierACSgSSh_tcfC':{
        const out=this.x(8),zone=this.str()
        let identifier
        try{identifier=zoneFormatter(zone).resolvedOptions().timeZone}
        catch(error){if(!(error instanceof RangeError))throw error}
        this.put(out,identifier?this.object('NSTimeZone',identifier):0)
        return this.put8(out+8,+!identifier)
      }
      case '_$s10Foundation8TimeZoneV19_bridgeToObjectiveCSo06NSTimeC0CyF':
        return this.ret(this.ptr(this.x(20)))
      case '_$s10Foundation4DateV19_bridgeToObjectiveCSo6NSDateCyF':
        return this.ret(this.object('NSDate',this.view(this.x(20),8).getFloat64(0,true)))
      case '_$s10Foundation4DateV026timeIntervalSinceReferenceB0Sdvg':
      case '_$s10Foundation4DateV21timeIntervalSince1970Sdvg':
        return this.double(0,this.view(this.x(20),8).getFloat64(0,true)+(name.includes('1970')?978307200:0))
      case '_$s10Foundation4DateV17timeIntervalSinceySdACF':
        return this.double(0,this.view(this.x(20),8).getFloat64(0,true)-this.view(this.x(0),8).getFloat64(0,true))
      case '_$s10Foundation4DateV18addingTimeIntervalyACSdF':
      case '_$s10Foundation4DateV12timeInterval5sinceACSd_ACtcfC':
      case '_$s10Foundation4DateV21timeIntervalSince1970ACSd_tcfC':{
        const base=name.includes('1970')?-978307200:this.view(this.x(name.includes('adding')?20:0),8).getFloat64(0,true)
        return this.write(this.x(8),new Uint8Array(new Float64Array([base+this.double(0)]).buffer))
      }
      case '_$sSL2leoiySbx_xtFZTj':
      case '_$sSL1loiySbx_xtFZTj':
      case '_$sSL2geoiySbx_xtFZTj':
        if(this.typeAt(this.x(2))?.name==='Date') {
          const a=this.view(this.x(0),8).getFloat64(0,true),b=this.view(this.x(1),8).getFloat64(0,true)
          return this.ret(+(name.includes('1l')?a<b:name.includes('2le')?a<=b:a>=b))
        }
        break
      case '_$s10Foundation4DateV1goiySbAC_ACtFZ':case '_$s10Foundation4DateV1loiySbAC_ACtFZ':
      case '_$s10Foundation4DateV2eeoiySbAC_ACtFZ':{
        const a=this.view(this.x(0),8).getFloat64(0,true),b=this.view(this.x(1),8).getFloat64(0,true)
        return this.ret(+(name.includes('1g')?a>b:name.includes('1l')?a<b:a===b))
      }
      case '_$sSo17OS_dispatch_queueC8DispatchE5async5group3qos5flags7executeySo0a1_b1_F0CSg_AC0D3QoSVAC0D13WorkItemFlagsVyyXBtF':
        this.workQueue.push(this.x(3))
        return
      case '_$s10Foundation3URLV9appending4path13directoryHintACx_AC09DirectoryF0OtSyRzlF':{
        const url=new URL(this.objects.get(this.ptr(this.x(20))).value)
        url.pathname=url.pathname.replace(/\/?$/,'/')+this.strAt(this.x(0))
        return this.put(this.x(8),this.object('NSURL',url.href))
      }
      case '_$s10Foundation3URLV14absoluteStringSSvg':return this.ret(...this.pair(this.objects.get(this.ptr(this.x(20)))?.value||''))
      case '_$s10Foundation3URLV19_bridgeToObjectiveCSo5NSURLCyF':
        return this.ret(this.ptr(this.x(20)))
      case '_$s10Foundation3URLV36_unconditionallyBridgeFromObjectiveCyACSo5NSURLCSgFZ':return this.put(this.x(8),this.x(0))
      case '_$s10Foundation3URLV4host14percentEncodedSSSgSb_tF':
      case '_$s10Foundation3URLV4path14percentEncodedSSSb_tF':
      case '_$s10Foundation3URLV4pathSSvg':
      case '_$s10Foundation3URLV6schemeSSSgvg':{
        const u=new URL(this.objects.get(this.ptr(this.x(20)))?.value||'','https://local.invalid/')
        const result=name.includes('host')?u.hostname:name.includes('scheme')?u.protocol.slice(0,-1):u.pathname
        return this.ret(...this.pair(result))
      }
      case '_$ss11_StringGutsV4growyySiF':return // append allocates exact storage

      case '_$s9WidgetKit0A6CenterC6sharedACvgZ':return this.ret(this.sharedObject('WidgetCenter'))
      case '_$s9WidgetKit0A6CenterC15reloadTimelines6ofKindySS_tFTj':case '_$s9WidgetKit0A6CenterC18reloadAllTimelinesyyFTj':
        return this.info('widget.reload',{all:name.includes('All')})
      case '_$s10Foundation11JSONEncoderCACycfc':
      case '_$s10Foundation11JSONDecoderCACycfc':return this.ret(this.x(20))
      case '__availability_version_check':{
        const platform=this.image.platform||2
        const version=this.options.systemVersion||this.image.minimum||0x1b0000
        for(let i=0;i<Math.min(this.x(0),64);i++) {
          const info=this.x(1)+i*8
          if(this.u32(info)===platform)return this.ret(+(this.u32(info+4)<=version))
        }
        return this.ret(0)
      }
      case '_dispatch_once_f':{
        const token=this.x(0)
        if(!this.word(token)){this.put(token,-1);this.call(this.x(2),{0:this.reg(1)})}
        return
      }
      case '_$s11Observation0A9RegistrarV12withMutation2of7keyPath_q0_x_s03KeyG0Cyxq_Gq0_yKXEtKAA10ObservableRzr1_lF':{
        const [value,,,,,,,,error]=this.call(this.x(2),{8:this.reg(8),20:this.reg(3),21:0})
        this.invalidateObservation()
        this.reg(21,error)
        return this.ret(value)
      }
      case '_SecItemAdd': case '_SecItemCopyMatching': case '_SecItemDelete':{
        // These are only app-owned simulated values. Nothing on the host
        // device or in another guest is visible through this interface.
        const query=this.objects.get(this.x(0))?.value
        if(!query?.kSecClass)return this.ret(-50)
        const id=JSON.stringify([query.kSecClass,query.kSecAttrService,query.kSecAttrAccount])
        if(name==='_SecItemDelete')return this.ret(this.keychain.delete(id)?0:-25300)
        if(name==='_SecItemAdd') {
          if(this.keychain.has(id))return this.ret(-25299)
          if(!(query.kSecValueData instanceof Uint8Array))return this.ret(-50)
          this.keychain.set(id,query.kSecValueData.slice())
          return this.ret(0)
        }
        const data=this.keychain.get(id)
        if(this.x(1))this.put(this.x(1),data?this.object('NSData',data):0)
        return this.ret(data?0:-25300)
      }
      case '_$sSo20NSNotificationCenterC10FoundationE9publisher3for6objectAbCE9PublisherVSo0A4Namea_yXlSgtF':
        return this.put(this.x(8),this.x(20),this.x(0),this.x(1))
      case '_$sSo20NSNotificationCenterC10FoundationE13notifications5named6objectAbCE13NotificationsCSo0A4Namea_yXlSgtF':
        return this.ret(this.object('Notifications',this.objects.get(this.x(0))?.value))
      case '_$sSo20NSNotificationCenterC10FoundationE13NotificationsC17makeAsyncIteratorAE0G0VyF':
        return this.put(this.x(8),this.x(20))
      case '_$sScI4next7ElementQzSgyYaKFTj':return this.suspend('notification')
      case '_swift_task_switch':this.continuation=this.x(0);return
      case '_swift_task_isCancelled':case '_swift_task_isCancelledWithFlags':return this.ret(0)
      case '_swift_task_getMainExecutor':return this.ret(this.mainExecutor,0)
      case '__Block_copy':{
        const block=this.x(0)
        if (!block || this.ptr(block)!==this.symbol('__NSConcreteStackBlock'))return
        const length=this.ptr(this.ptr(block+24)+8)
        if (length<32 || length>65536)throw new Error('Invalid Swift block size')
        const p=this.alloc(length)
        this.copy(p,block,length)
        return this.ret(p)
      }
      case '_$s10Foundation4DateV11distantPastACvgZ':
      case '_$s10Foundation4DateV3nowACvgZ':case '_$s10Foundation4DateVACycfC':{
        const seconds=name.includes('distantPast')?-63114076800:Date.now()/1000-978307200
        return this.write(this.x(8),new Uint8Array(new Float64Array([seconds]).buffer))
      }
      case '_$s2os6LoggerV9subsystem8categoryACSS_SStcfC':
        return this.put(this.x(8),this.object('Logger',{subsystem:this.str(),category:this.str(2)}))
      case '_$s2os6LoggerV9logObjectSo03OS_a1_C0Cvg':return this.ret(this.ptr(this.x(20)))
      case '_$sSo13os_log_type_ta0A0E4infoABvgZ':case '_$sSo13os_log_type_ta0A0E5errorABvgZ':
      case '_$sSo13os_log_type_ta0A0E5faultABvgZ':case '_os_log_type_enabled':return this.ret(0)
      case '__os_log_impl':return
      case '_$s10Foundation3URLV6stringACSgSSh_tcfC':{
        const value=this.str()
        const url=URL.canParse(value,'https://local.invalid/') ? this.object('NSURL',value):0
        this.put(this.x(8),url)
        return
      }
      case '_$sScM6sharedScMvgZ':return this.ret(this.mainActor)
      case '_$s8Dispatch0A3QoSV11unspecifiedACvgZ':
      case '_$s8Dispatch0A3QoSV13userInitiatedACvgZ':
      case '_$s8Dispatch0A3QoSV7utilityACvgZ':
      case '_$ss10SetAlgebraPsEyxqd__ncSTRd__7ElementQyd__ACRtzlufC':
      case '_$ss10SetAlgebraPyxqd__ncSTRd__7ElementQyd__ACRtzlufCTj':
        return this.put(this.x(8),0)
      case '_$sSo17OS_dispatch_queueC8DispatchE5label3qos10attributes20autoreleaseFrequency6targetABSS_AC0D3QoSVAbCE10AttributesVAbCE011AutoreleaseI0OABSgtcfC':
        return this.ret(this.object('OS_dispatch_queue',this.str()))
      case '_$sSo17OS_dispatch_queueC8DispatchE4mainABvgZ':return this.ret(this.sharedObject('OS_dispatch_queue'))
      case '_$s14CoreFoundation9_CFObjectPAAE4hash4intoys6HasherVz_tF':{
        const obj=this.objects.get(this.x(20))
        const key=obj?.name==='NSString'?obj.value:this.reg(20)
        return this.put(this.x(0),this.hash(this.word(this.x(0)),key))
      }
      case '_$s14CoreFoundation9_CFObjectPAAE2eeoiySbx_xtFZ':{
        const a=this.objects.get(this.x(0)),b=this.objects.get(this.x(1))
        return this.ret(+(this.x(0)===this.x(1)||a?.name==='NSString'&&b?.name==='NSString'&&a.value===b.value))
      }
      case '_$sSo8NSObjectC10ObjectiveCE13_rawHashValue4seedS2i_tF':return this.ret(this.hash(this.reg(0),this.reg(20)))
      case '_$sSo8NSObjectC10ObjectiveCE2eeoiySbAB_ABtFZ':return this.ret(+(this.reg(0)===this.reg(1)))
      case '_$sSo8NSObjectC10ObjectiveCE9hashValueSivg':return this.ret(this.hash(0,this.reg(20)))
      case '_$ss18_DictionaryStorageC8allocate8capacityAByxq_GSi_tFZ':return this.allocateTable(true)
      case '_$ss11_SetStorageC8allocate8capacityAByxGSi_tFZ':return this.allocateTable(false)
      case '_$ss6HasherV5_seedABSi_tcfC':return this.put(this.x(8),this.reg(0))
      case '_$ss6HasherVABycfC':return this.put(this.x(8),0)
      case '_$sSJ4hash4intoys6HasherVz_tF':
      case '_$sSS4hash4intoys6HasherVz_tF':return this.put(this.x(0),this.hash(this.word(this.x(0)),this.str(1)))
      case '_$ss6HasherV8finalizeSiyF':case '_$ss6HasherV9_finalizeSiyF':return this.ret(this.word(this.x(20)))
      case '_$sSS9hashValueSivg':return this.ret(this.hash(0,this.str()))
      case '_$sSd11descriptionSSvg':{
        const number=this.double(0),magnitude=Math.abs(number)
        const text=Number.isNaN(number)?'nan':!Number.isFinite(number)?(number<0?'-inf':'inf'):
          Object.is(number,-0)?'-0.0':magnitude>=1e16||magnitude>0&&magnitude<1e-4?
            number.toExponential().replace(/e([+-])(\d)$/, 'e$10$2'):String(number)+(Number.isInteger(number)?'.0':'')
        return this.ret(...this.pair(text))
      }
      case '_$ss26DefaultStringInterpolationV06appendC0yyxlF':{
        const value=this.anyValue(this.x(0),this.x(1))
        if(!['string','number','boolean'].includes(typeof value))
          throw new Error('Unsupported Swift interpolation '+this.describe(this.x(1)))
        return this.put(this.x(20),...this.pair(this.strAt(this.x(20))+String(value)))
      }
      case '_$ss26DefaultStringInterpolationV13appendLiteralyySSF':
      case '_$sSS6appendyySSF':case '_$sSS6appendyySJF':return this.put(this.x(20),...this.pair(this.strAt(this.x(20))+this.str()))
      case '_$ss22_stringCompareInternal____9expectingSbs11_StringGutsV_SnySiGAdEs01_E16ComparisonResultOtF':{
        const section=i=>decoder.decode(encoder.encode(this.str(i)).subarray(this.x(i+2),this.x(i+3))).normalize('NFC')
        const a=section(0),b=section(4)
        return this.ret(+((a===b?0:a<b?1:2)===this.byte(this.x('SP'))))
      }
      case '_$ss27_stringCompareWithSmolCheck__9expectingSbs11_StringGutsV_ADs01_G16ComparisonResultOtF':{
        const a=this.str(),b=this.str(2)
        return this.ret(+((a===b?0:a<b?1:2)===this.x(4)))
      }
      case '_objc_msgSend':return this.message()
      case '_objc_msgSendSuper2':return this.message(true)
      case '_objc_alloc':case '_objc_alloc_init':case '_objc_allocWithZone':
        return this.ret(this.object(this.objName(this.x(0)),undefined,this.x(0)))
      case '_objc_storeStrong':case '_objc_storeWeak':case '_objc_initWeak':this.put(this.x(0),this.reg(1));return this.ret(this.reg(1))
      case '_objc_loadWeakRetained':case '_objc_loadWeak':return this.ret(this.word(this.x(0)))
      case '_objc_opt_class':return this.ret(this.objects.has(this.x(0))?this.ptr(this.x(0)):this.x(0))
      case '_$sSD10FoundationE19_bridgeToObjectiveCSo12NSDictionaryCyF':{
        const keyType=this.dictionaryKeyType(this.x(1))
        const strings=this.describe(this.x(2))==='SS'
        const dict=keyType?this.dictionary(this.x(0),strings?16:32,
          strings?p=>this.strAt(p):undefined,keyType):Object.create(null)
        return this.ret(this.object('NSDictionary',dict))
      }
      case '_$sSa10FoundationE19_bridgeToObjectiveCSo7NSArrayCyF':
      case '_$sSh10FoundationE19_bridgeToObjectiveCSo5NSSetCyF':{
        const p=this.x(0), count=this.ptr(p+16)
        const type=this.describe(this.x(1))
        const list=Array.from({length:Math.min(count,2048)},(_,i)=>{
          if(type==='SS')return this.strAt(p+32+i*16)
          const addr=this.ptr(p+32+i*8)
          return this.objects.has(addr)?this.objects.get(addr).value:addr
        })
        return this.ret(this.object(name.includes('NSArray')?'NSArray':'NSSet',list))
      }
      case '_$sSo8NSStringC10FoundationE13stringLiteralABs12StaticStringV_tcfC':{
        if(this.x(1)>0x100000)throw new Error('Oversized NSString literal')
        const text=this.x(2)&1?String.fromCodePoint(this.x(0)):this.string(this.x(0),this.x(1))
        return this.ret(this.object('NSString',text))
      }
      case '_$sSS10FoundationE19_bridgeToObjectiveCSo8NSStringCyF':return this.ret(this.object('NSString',this.str()))
      case '_$sSS10FoundationE36_unconditionallyBridgeFromObjectiveCySSSo8NSStringCSgFZ':
        return this.ret(...this.pair(this.objects.get(this.x(0))?.value||''))
      case '_$sSa10FoundationE36_unconditionallyBridgeFromObjectiveCySayxGSo7NSArrayCSgFZ':{
        const values=this.objects.get(this.x(0))?.value
        if(!values?.length)return this.ret(this.emptyArray)
        if(!Array.isArray(values)||values.length>65536)throw new Error('Invalid NSArray storage')
        const strings=['SS','String'].includes(this.describe(this.x(1)))
        const array=this.alloc(32+(strings?16:8)*values.length)
        this.put(array,this.x(1),3,values.length,values.length*2+1)
        if(strings)values.forEach((v,i)=>this.put(array+32+16*i,...this.pair(v)))
        else values.forEach((v,i)=>this.put(array+32+8*i,v))
        return this.ret(array)
      }
      case '_$sSD10FoundationE36_unconditionallyBridgeFromObjectiveCySDyxq_GSo12NSDictionaryCSgFZ':{
        const dict=this.objects.get(this.x(0)),keyType=this.dictionaryKeyType(this.x(1))
        if(dict?.name!=='NSDictionary'||!keyType)return this.ret(this.emptyDict)
        const type=this.describe(this.x(2))
        if(type==='SS')return this.ret(this.bridgeDictionary(dict.value,'SS',keyType)||this.emptyDict)
        if(type==='yp'||this.names.get(this.x(2)-8)==='_$sypN')return this.ret(this.bridgeDictionary(dict.value,'yp',keyType)||this.emptyDict)
        return this.ret(this.emptyDict)
      }
      case '_$sSo10NSURLCacheC10FoundationE14memoryCapacity04diskD09directoryABSi_SiAC3URLVSgtcfC':
        return this.ret(this.object('NSURLCache'))
      case '_$s11Observation0A9RegistrarVACycfC':return this.put(this.x(8),this.object('ObservationRegistrar'))
      case '_$s7Network13NWPathMonitorCACycfc':return this.ret(this.x(20))
      case '_$s7Network13NWPathMonitorC17pathUpdateHandleryAA0B0VcSgvs':
      case '_$s7Network13NWPathMonitorC5start5queueySo012OS_dispatch_E0C_tF':return
      case '_swift_task_isCurrentExecutor':return this.ret(1)
    }
    if(name.includes('MainActorC6shared'))return this.ret(this.mainActor)
    if(name.includes('unownedExecutor'))return this.ret(this.mainExecutor,0)
    if(name.includes('RegistrarV6access')) {
      if(this.building) {
        const registrar=this.ptr(this.x(20))
        if(this.objects.get(registrar)?.name==='ObservationRegistrar')
          (this.building.observed??=new Set()).add(registrar)
      }
      return
    }
    return super.dispatch(name)
  }
}
