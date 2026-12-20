import { zipSync } from 'fflate'

// Small compiled XML fixture independent of the SDK. The manifest is a
// string pool and typed node chunks, just like the output of aapt2.
export function words(...values) {
  const data=Buffer.alloc(4*values.length)
  values.forEach((n,i)=>data.writeUInt32LE(n>>>0,4*i))
  return data
}
export function chunk(type,header,...data) {
  const body=Buffer.concat(data)
  return Buffer.concat([words(type|header<<16,8+body.length),body])
}
export function androidXML({packageName='example.folds',application,wide=false,launch=true,split=false,required=false,enabled=true,
  internet,permissionTag='uses-permission',networkConfig=false,renamed=false,namespace=true,appAttributes={},activities=[],widgets=[],targetSdkVersion=35}={}) {
  const strings=[],chunks=[],ids=[]
  function ref(value) {
    let i=strings.indexOf(value)
    if(i===-1)i=strings.push(value)-1
    return i
  }
  function tag(name,attributes={},children=()=>{}) {
    const list=Object.entries(attributes).map(([key,value])=>{
      const string=typeof value==='string',type=string?3:key==='networkSecurityConfig'||key==='resource'?1:16
      const android=namespace&&(['name','enabled','exported','scheme','host','path','process','permission','maxSdkVersion','networkSecurityConfig','resource'].includes(key)||Object.hasOwn(appAttributes,key))
      const name=ref(renamed&&key==='networkSecurityConfig'?'resource_attribute':key)
      if((renamed||networkConfig==='android')&&key==='networkSecurityConfig')ids[name]=16844071
      return words(android?ref('http://schemas.android.com/apk/res/android'):-1,name,
        string?ref(value):-1,8|type<<24,string?ref(value):value)
    })
    const node=words(1,-1,-1,ref(name))
    chunks.push(chunk(258,16,node,words(20|20<<16,list.length,0),...list))
    children()
    chunks.push(chunk(259,16,node))
  }
  const main=()=>tag('action',{name:'android.intent.action.MAIN'})
  const launcher=()=>tag('category',{name:'android.intent.category.LAUNCHER'})
  tag('manifest',{package:packageName,versionName:'1.2.3',versionCode:10,...(split?{split:'config.en'}:{})},()=>{
    tag('uses-sdk',{minSdkVersion:23,targetSdkVersion})
    tag('uses-permission',{name:'android.permission.POST_NOTIFICATIONS'})
    if(internet)tag(permissionTag,{name:'android.permission.INTERNET',...internet})
    tag('application',{label:'Hello ✓',...appAttributes,isSplitRequired:+required,...(application?{name:application}:{}),
      ...(networkConfig?{networkSecurityConfig:0x7f010004}:{})},()=>{
      for(const {name,enabled=true,action=true,metadata=true,resource=0x7f010005} of widgets) {
        tag('receiver',{name,enabled:+enabled},()=>{
          if(action)tag('intent-filter',{},()=>tag('action',{name:'android.appwidget.action.APPWIDGET_UPDATE'}))
          if(metadata)tag('meta-data',{name:'android.appwidget.provider',resource})
        })
      }
      for(const {attrs,filters} of activities) tag('activity',attrs,()=>{
        for(const filter of filters) tag('intent-filter',{},()=>{
          for(const [key,data] of filter) tag(key,data)
        })
      })
      // Two disjoint intent filters must never combine to form a launcher.
      tag('activity',{name:'.Detail'},()=>{
        tag('intent-filter',{},main)
        tag('intent-filter',{},launcher)
      })
      if(launch)tag('activity-alias',{name:'Alias',targetActivity:'.Start',screenOrientation:6,enabled:+enabled},()=>{
        tag('intent-filter',{},()=>{main();launcher()})
      })
    })
  })
  return chunk(3,8,stringPool(strings,wide),...(ids.length?[chunk(384,8,words(...ids))]:[]),...chunks)
}

export function stringPool(strings,wide) {
  let size=0
  const offsets=[]
  const bytes=strings.map(text=>{
    const payload=Buffer.from(text,wide?'utf16le':'utf8')
    const value=Buffer.concat([Buffer.from([text.length,wide?0:payload.length]),payload,Buffer.alloc(wide?2:1)])
    offsets.push(size)
    size+=value.length
    return value
  })
  return chunk(1,28,words(strings.length,0,wide?0:256,28+4*strings.length,0),words(...offsets),
    ...bytes,Buffer.alloc((4-size%4)%4))
}

export const primary=new Uint8Array([100,101,120,10,48,51,53,0])
export function apkFixture(options={},extras={}) {
  return zipSync({'AndroidManifest.xml':androidXML(options),'classes.dex':primary,...extras},{level:1})
}

// A ResTable_package with separate type/key pools, a type offset, a
// translated overlay, a forward alias, a gap, a cycle, and a complex bag.
export function stringTable(flags=0,wide=false,hasKeys=true) {
  const prefix=0x7f030000
  const values=stringPool(['Hello ✓','Fold 🌱','Alternative',''],wide)
  const names=stringPool(['string','mipmap','style','color'],!wide)
  const keys=stringPool(['alias','greeting','leaf','cycle_a','cycle_b','blank','logo','localized','App.Theme','accent'],wide)
  const normal=(type,value,key)=>words(8,key,8|type<<24,value)
  const entries=[normal(1,prefix+2,0),null,normal(3,0,1),words(0x03080002,1),
    normal(1,prefix+5,3),normal(1,prefix+4,4),normal(3,3,5)]
  function type(id,entries,lang=0) {
    let pos=0
    const offsets=[]
    entries.forEach((e,i)=>{
      if(flags===1) {
        if(e)offsets.push(i|(pos/4)<<16)
      } else if(flags===2) offsets.push(e?pos/4:65535)
      else offsets.push(e?pos:-1)
      if(e)pos+=e.length
    })
    const array=flags===2?Buffer.alloc((offsets.length+1)&~1,0):undefined
    const table=array?Buffer.alloc(array.length*2):words(...offsets)
    if(array)offsets.forEach((x,i)=>table.writeUInt16LE(x,i*2))
    return chunk(513,32,words(id|flags<<8,offsets.length,32+table.length,12,0,lang),table,...entries.filter(Boolean))
  }
  const record=Buffer.alloc(280)
  record.writeUInt32LE(0x7f,0)
  record.writeUInt32LE(288,260)
  if(hasKeys)record.writeUInt32LE(288+names.length,268)
  record.writeUInt32LE(2,276)
  const translated=[normal(3,2,0),null,null,null,null,null,null,normal(3,2,7)]
  const bag=words(16|1<<16,8,0,1,0x01010000,8|16<<24,12)
  const group=chunk(512,288,record,names,...(hasKeys?[keys]:[]),
    type(1,translated,0x7365),type(1,entries),type(2,[normal(3,2,6)]),
    type(3,[bag]),type(4,[words(0x1c080009,0xff3344cc)]))
  return chunk(2,12,words(1),values,group)
}
