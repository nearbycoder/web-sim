import { Services } from './services.mjs'
import { hex } from './image.mjs'
const encoder = new TextEncoder(), decoder = new TextDecoder()
const mask = 0xffffffffffffn
const objcNames = /^_OBJC_(?:META)?CLASS_\$_/

// Local, in-memory objects. No selectors are forwarded to a host Objective-C
// runtime. Preferences, notifications and input belong to one simulation.
export class Foundation extends Services {
  constructor(uc,bytes,options={}) {
    super(uc,bytes,options)
    this.files=new Map(options.storage?.files||[])
    this.keychain=new Map(options.storage?.keychain||[])
    this.objects=new Map()
    this.shared=new Map()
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
      if (/^_(?:k[A-Z]\w+|NS.*(?:AttributeName|Key|Mode)|UI.*Notification|UIFontTextStyle\w+)$/.test(key))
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
    const id=(i)=>this.objects.get(this.x(i))?.value
    const value=this.objects.get(obj)?.value
    switch(selector) {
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
      case 'URLProtocol:didReceiveResponse:cacheStoragePolicy:':value.response=id(3);return
      case 'URLProtocol:didLoadData:':value.chunks.push(id(3));return
      case 'URLProtocol:didFailWithError:':value.error=id(3)?.code||-1;value.done=true;return
      case 'URLProtocolDidFinishLoading:':value.done=true;return
      case 'statusCode':return this.ret(value.status)
      case 'allHeaderFields':return this.ret(this.object('NSDictionary',value.headers))
      case 'valueForHTTPHeaderField:':return this.ret(value.headers?.[id(2)?.toLowerCase()]?this.object('NSString',value.headers[id(2).toLowerCase()]):0)
      case 'defaultDataStore':return this.ret(this.sharedObject(name))
      case 'allWebsiteDataTypes':return this.ret(this.object('NSSet',[]))
      case 'removeDataOfTypes:modifiedSince:completionHandler:':
        if(this.x(4))this.workQueue.push(this.x(4))
        return
      case 'sharedURLCache':return this.ret(this.sharedObject(name))
      case 'removeAllCachedResponses':case 'invalidateAndCancel':case 'finishTasksAndInvalidate':return
      case 'URLsForDirectory:inDomains:':{
        const directory=({9:'Documents',13:'Library/Caches',14:'Library/Application Support'})[this.x(2)]
        return this.ret(this.object('NSArray',directory?[this.object('NSURL','file:///guest/'+directory+'/')]:[]))
      }
      case 'fileExistsAtPath:':return this.ret(+(this.files.has(id(2))))
      case 'removeItemAtURL:error:':case 'removeItemAtPath:error:':return this.ret(+this.files.delete(id(2)))
      case 'createDirectoryAtURL:withIntermediateDirectories:attributes:error:':
      case 'createDirectoryAtPath:withIntermediateDirectories:attributes:error:':
        this.files.set(id(2),null)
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
      case 'sharedHTTPCookieStorage':return this.ret(this.sharedObject(name,[]))
      case 'cookiesForURL:':case 'cookies':return this.ret(this.object('NSArray',[]))
      case 'setHTTPCookieStorage:':case 'setHTTPShouldSetCookies:':case 'setHTTPCookieAcceptPolicy:':
      case 'setTimeoutIntervalForRequest:':case 'setWaitsForConnectivity:':case 'setTimeoutIntervalForResource:':
      case 'setRequestCachePolicy:':case 'setHTTPMaximumConnectionsPerHost:':case 'setName:':
      case 'setMaxConcurrentOperationCount:':case 'setQualityOfService:':case 'setProtocolClasses:':
        if(this.objects.has(obj))this.objects.get(obj)[selector]=this.reg(2)
        return
      case 'sessionWithConfiguration:':case 'sessionWithConfiguration:delegate:delegateQueue:':
        return this.ret(this.object('NSURLSession',{configuration:this.x(2)}))
      case 'alloc': case 'new':return this.ret(this.object(name,undefined,obj))
      case 'initWithSuiteName:':case 'init':case 'copy':case 'retain':case 'autorelease':case 'self':return this.ret(obj)
      case 'release':case 'dealloc':return
      case 'class':return this.ret(this.objects.has(obj)?this.ptr(obj):obj)
      case 'appearance':case 'mainQueue':case 'sharedManager':
      case 'standardUserDefaults':case 'defaultCenter':case 'mainBundle':
      case 'processInfo':case 'currentDevice':case 'mainScreen':case 'sharedApplication':
      case 'defaultManager':case 'currentNotificationCenter':case 'sharedInstance':case 'shared':
      return this.ret(this.sharedObject(name))
      case 'defaultSessionConfiguration':return this.ret(this.object(name))
      case 'preferredContentSizeCategory':return this.ret(this.object('NSString','UICTContentSizeCategoryL'))
      case 'traitCollectionWithPreferredContentSizeCategory:':return this.ret(this.object('UITraitCollection',id(2)))
      case 'initForTextStyle:':return this.ret(obj)
      case 'fontWithName:size:':case 'systemFontOfSize:':return this.ret(this.object('UIFont',{font:id(2),size:this.double(0)}))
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
      case 'environment':case 'infoDictionary':return this.ret(this.object('NSDictionary',{}))
      case 'bundleIdentifier':return this.ret(this.object('NSString',this.options.bundle||'local.app'))
      case 'addObserverForName:object:queue:usingBlock:':return this.ret(this.object('Observer'))
      case 'addObserver:selector:name:object:':case 'removeObserver:':case 'setSharedURLCache:':return
      case 'dataForKey:':case 'objectForKey:':case 'stringForKey:':{
        const v=this.prefs.get(id(2))
        return this.ret(v==null?0:this.object(typeof v==='string'?'NSString':'NSNumber',v))
      }
      case 'integerForKey:':case 'boolForKey:':return this.ret(Number(this.prefs.get(id(2))||0))
      case 'setBool:forKey:':case 'setInteger:forKey:':case 'setObject:forKey:':
        this.prefs.set(id(3),selector.startsWith('setObject')?id(2):this.x(2));return
      case 'removeObjectForKey:':this.prefs.delete(id(2));return
      case 'objectForKeyedSubscript:':case 'objectForInfoDictionaryKey:':return this.ret(0)
      case 'count':case 'length':return this.ret(value?.length||0)
      case 'isEqualToString:':return this.ret(+(value===id(2)))
      case 'respondsToSelector:':return this.ret(0)
      case 'userInterfaceIdiom':return this.ret(this.options.tablet?1:0)
    }
    throw new Error('Unsupported Objective-C message '+key)
  }
  allocateTable(dict,capacity=this.x(0),original=0) {
    if (capacity>65536) throw new Error('Large collections are unsupported')
    const scale=original ? this.byte(original+32) : Math.max(1,Math.ceil(Math.log2(Math.max(1,capacity)*4/3)))
    if(scale>18)throw new Error('Invalid Swift collection scale')
    const buckets=2**scale
    const obj=this.alloc(64+Math.ceil(buckets/64)*8)
    const keys=this.alloc(buckets*64)
    this.put(obj,this.x(20),3,0,Math.trunc(buckets*.75),scale,0,keys)
    if (dict)this.put(obj+56,this.alloc(buckets*96))
    return this.ret(obj)
  }
  // Hashes are private to this guest heap. Stable hashes keep runs reproducible.
  hash(seed,value) {
    return this.oil.hash(seed,value)
  }
  dispatch(name) {
    if (name.includes('HasherV8_combine')) return this.put(this.x(20),this.hash(this.word(this.x(20)),this.reg(0)))
    if (name.includes('HasherV5_hash')) return this.ret(this.hash(this.reg(0),this.reg(1)))
    switch(name) {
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
      case '_$sSy10FoundationE10components11separatedBySaySSGqd___tSyRd__lF':{
        const parts=this.strAt(this.x(20)).split(this.strAt(this.x(0)))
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
        const s=this.strAt(this.x(20))
        if(typeof set!=='string')return this.ret(...this.pair(s.trim()))
        let a=0,b=s.length
        while(a<b&&set.includes(s[a]))a++
        while(b>a&&set.includes(s[b-1]))b--
        return this.ret(...this.pair(s.slice(a,b)))
      }
      case '_$sSy10FoundationE8containsySbqd__SyRd__lF':
        return this.ret(+this.strAt(this.x(20)).includes(this.strAt(this.x(0))))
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
        if(!item.cancelled)this.workQueue.push(item.block)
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
        this.workQueue.push(this.x(3))
        return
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
        this.dirty=true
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
      case '_$sSo8NSObjectC10ObjectiveCE13_rawHashValue4seedS2i_tF':return this.ret(this.hash(this.reg(0),this.reg(20)))
      case '_$sSo8NSObjectC10ObjectiveCE2eeoiySbAB_ABtFZ':return this.ret(+(this.reg(0)===this.reg(1)))
      case '_$sSo8NSObjectC10ObjectiveCE9hashValueSivg':return this.ret(this.hash(0,this.reg(20)))
      case '_$ss18_DictionaryStorageC8allocate8capacityAByxq_GSi_tFZ':return this.allocateTable(true)
      case '_$ss11_SetStorageC8allocate8capacityAByxGSi_tFZ':return this.allocateTable(false)
      case '_$ss6HasherV5_seedABSi_tcfC':return this.put(this.x(8),this.reg(0))
      case '_$ss6HasherVABycfC':return this.put(this.x(8),0)
      case '_$sSS4hash4intoys6HasherVz_tF':return this.put(this.x(0),this.hash(this.word(this.x(0)),this.str(1)))
      case '_$ss6HasherV8finalizeSiyF':case '_$ss6HasherV9_finalizeSiyF':return this.ret(this.word(this.x(20)))
      case '_$sSS9hashValueSivg':return this.ret(this.hash(0,this.str()))
      case '_$sSS6appendyySSF':case '_$sSS6appendyySJF':return this.put(this.x(20),...this.pair(this.strAt(this.x(20))+this.str()))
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
        const dict=this.describe(this.x(1))==='SS'?this.collection(this.x(0),this.describe(this.x(2))==='SS'?'SDyS2SG':'SDySSypG'):Object.create(null)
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
      case '_$sSS10FoundationE19_bridgeToObjectiveCSo8NSStringCyF':return this.ret(this.object('NSString',this.str()))
      case '_$sSS10FoundationE36_unconditionallyBridgeFromObjectiveCySSSo8NSStringCSgFZ':
        return this.ret(...this.pair(this.objects.get(this.x(0))?.value||''))
      case '_$sSa10FoundationE36_unconditionallyBridgeFromObjectiveCySayxGSo7NSArrayCSgFZ':{
        const values=this.objects.get(this.x(0))?.value
        if(!values?.length)return this.ret(this.emptyArray)
        if(!Array.isArray(values)||values.length>65536)throw new Error('Invalid NSArray storage')
        const array=this.alloc(32+8*values.length)
        this.put(array,this.x(1),3,values.length,values.length*2+1)
        values.forEach((v,i)=>this.put(array+32+8*i,v))
        return this.ret(array)
      }
      case '_$sSD10FoundationE36_unconditionallyBridgeFromObjectiveCySDyxq_GSo12NSDictionaryCSgFZ':
        return this.ret(this.emptyDict)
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
    if(name.includes('RegistrarV6access'))return
    return super.dispatch(name)
  }
}
