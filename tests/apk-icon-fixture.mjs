import {zipSync} from 'fflate'
import {chunk,primary,stringPool,words} from './apk-fixture.mjs'

// Small AAPT-style fixtures, including obfuscated filenames. Tests don't
// need the Android SDK, a browser, a guest package, or an image service.
const NS='http://schemas.android.com/apk/res/android'
const mipmap=0x7f010000, drawable=0x7f020000, color=0x7f030000
const ref=data=>[1,data], argb=data=>[28,data]
const float=value=>[4,new Uint32Array(new Float32Array([value]).buffer)[0]]
const xml=(tree,wide=false)=>{
  const strings=[],parts=[]
  const id=s=>strings.includes(s)?strings.indexOf(s):strings.push(s)-1
  function add([tag,attrs={},...children]) {
    const node=words(1,-1,-1,id(tag))
    const fields=Object.entries(attrs).map(([key,value])=>{
      const [type,data]=Array.isArray(value)?value:[3,id(value)]
      return words(key==='package'?-1:id(NS),id(key),type===3?data:-1,8|type<<24,data)
    })
    parts.push(chunk(258,16,node,words(20|20<<16,fields.length,0),...fields))
    for(const child of children)add(child)
    parts.push(chunk(259,16,node))
  }
  add(tree)
  return chunk(3,8,stringPool(strings,wide),...parts)
}
function table(entries,{flags=0,wide=false,compact=false}={}) {
  const strings=[],types=stringPool(['mipmap','drawable','color','string'],!wide)
  const keys=stringPool(['logo'],wide)
  const chunks=entries.map(([id,value,dpi=0,sdk=0,night=0])=>{
    const [kind,data]=Array.isArray(value)?value:[3,strings.push(value)-1]
    const item=compact?words(8<<16|kind<<24,data):words(8,0,8|kind<<24,data)
    const index=id&65535, count=flags===1?1:index+1
    const stride=flags===2?2:4
    const offsets=Buffer.alloc((count*stride+3)&~3,255)
    if(flags===1)offsets.writeUInt32LE(index)
    else offsets.writeUIntLE(0,index*stride,stride)
    const config=Buffer.alloc(64)
    config.writeUInt32LE(64)
    config.writeUInt16LE(dpi,14)
    config.writeUInt16LE(sdk,24)
    config[29]=night
    return chunk(513,84,words((id>>>16&255)|flags<<8,count,84+offsets.length),config,offsets,item)
  })
  const pkg=Buffer.alloc(280)
  pkg.writeUInt32LE(127)
  pkg.writeUInt32LE(288,260)
  pkg.writeUInt32LE(288+types.length,268)
  return chunk(2,12,words(1),stringPool(strings,wide),chunk(512,288,pkg,types,keys,...chunks))
}
function fixture(entries,files={},options={}) {
  const {application={icon:ref(mipmap)},activity={},wide=false}=options
  const manifest=xml(['manifest',{package:'example.icons'},
    ['application',{label:'Icon sample',...application},
      ['activity',{name:'.Other',icon:ref(mipmap+9)}],
      ['activity-alias',{name:'.Alias',targetActivity:'.Main',...activity},
        ['intent-filter',{},['action',{name:'android.intent.action.MAIN'}],
          ['category',{name:'android.intent.category.LAUNCHER'}]]]]],wide)
  return zipSync({'AndroidManifest.xml':manifest,'classes.dex':primary,'resources.arsc':table(entries,options),...files},{level:1})
}
const adaptive=(bg,fg)=>xml(['adaptive-icon',{},['foreground',{drawable:fg}],
  ['monochrome',{drawable:ref(drawable+11)}],['background',{drawable:bg}]])

export {mipmap,drawable,color,ref,argb,float,xml,fixture,adaptive}
