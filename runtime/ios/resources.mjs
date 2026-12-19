import { oilRefs } from '../oil-refs.mjs'
import makeIPA from '../wasm/ipa.mjs'

const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{ignoreBOM:true})
const {refs,pin,access,value,call}=oilRefs()
export {value as ipaValue}
const decoded=(start,length)=>decoder.decode(ipaRules.bytes.subarray(start,start+length))
let selection
export const ipaRules=makeIPA({
  ...access,add:access.append,lowercase:access.lower,
  concat:(i,j)=>pin(refs[i]+refs[j]),decoded:(p,n)=>pin(decoded(p,n)),staged:i=>stageName(refs[i]),
  put_file:(map,key,data)=>{refs[map][refs[key]]=refs[data]},
  scope_mark:()=>refs.length,scope_release:i=>{refs.length=i},
  own_file:(i,key)=>Object.hasOwn(refs[i],refs[key]),
  selected_path:encode=>pin(encode?selection.entry.split('/').map(encodeURIComponent).join('/'):selection.entry),
  decoded_uri:i=>{try{return pin(decodeURIComponent(refs[i]))}catch{return 0}},
  read_entries:(reader,i,info)=>pin(refs[reader].read(refs[i],info?ipaRules.select_info:ipaRules.select_file)),
  parse_info:(reader,i)=>pin(refs[reader].parse(refs[i].buffer)),
  // A shortened view must not expose adjacent ZIP entries to plist or the worker.
  exact_bytes:i=>refs[i].byteLength===refs[i].buffer.byteLength?i:pin(new Uint8Array(refs[i])),
  inspect:(reader,i)=>pin(refs[reader].inspectImage(refs[i])),
  hex_address:i=>pin('0x'+refs[i].toString(16)),
  decode_icon:(reader,i)=>{try{return pin(refs[reader].decodeIcon(refs[i]))}catch{return 0}},
  encode_resource:i=>pin(encodedResource(refs[i])),
  reject:message=>{throw new Error(message)},
  has_resource:(start,length)=>{
    selection.entry=decoded(start,length)
    return Object.hasOwn(selection.files,selection.entry)
  },
})

// A ZIP file name can occupy the entire 64 KiB Oil argument area before
// UTF-8 conversion. Stage names directly in the larger packed workspace.
const start=ipaRules.input_start()
const input=ipaRules.bytes.subarray(start,start+ipaRules.input_limit())
export function stageName(text) {
  if(typeof text!=='string')return 0
  const {read,written}=encoder.encodeInto(text,input)
  return read===text.length?written:input.length+1
}

const fileRoot=ipaRules.file_root(),limit=ipaRules.path_limit()
export function resourcePath(path) {return call(ipaRules.valid_key,path)}

export function encodedResource(bytes,width=0,newline='') {
  let value=bytes.toBase64?.()
  if(value===undefined) {
    value=''
    // Whole triples avoid padding until the final chunk.
    for(let i=0;i<bytes.length;i+=12288)value+=btoa(String.fromCharCode(...bytes.subarray(i,i+12288)))
  }
  return width?value.match(new RegExp('.{1,'+width+'}','g'))?.join(newline)??'':value
}
export function decodedResource(text) {
  return Uint8Array.fromBase64?Uint8Array.fromBase64(text):Uint8Array.from(atob(text),c=>c.charCodeAt(0))
}

export class BundleResources {
  constructor(files={}) {this.files=files}
  resource(name,ext,folder='',locale='en') {
    const language=String(locale).slice(0,limit+1)
    const prior=selection
    selection={files:this.files}
    try {return value((...args)=>ipaRules.find_resource(...args,language),name,ext,folder)}
    finally {selection=prior}
  }
  contains(path) {return typeof path==='string'&&!!ipaRules.root_length(path.slice(0,fileRoot.length))}
  key(path) {return value(ipaRules.resource_key,this.files,path)}
  read(path) {
    const key=this.key(path)
    if(!key)return
    return decodedResource(this.files[key])
  }
}
