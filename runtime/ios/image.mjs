import { oilRefs } from '../oil-refs.mjs'
import makeMachO from '../wasm/macho.mjs'

export const align = (n, by = 16) => Math.ceil(n / by) * by
export const hex = n => '0x' + n.toString(16)

// Oil owns slice selection and every range check. The synchronous reader
// borrows the file only for this call, including when it rejects an image.
const decoder = new TextDecoder()
let file, result
const text = (start,length) => decoder.decode(file.subarray(start,start+length))
const {pin,refs,access,value}=oilRefs()
const macho = makeMachO({
  ...access,
  new_image:n=>pin(new Uint8Array(n)),image_input:()=>pin(file),
  copy_bytes:(dst,to,src,from,n)=>refs[dst].set(refs[src].subarray(from,from+n),to),
  link_field:(pages,i,key)=>{
    const field=refs[pages][i][key]
    return Number.isSafeInteger(field)?field:-1
  },
  bind_symbols:(engine,imports,resolve)=>{
    const {words}=refs[engine]
    // A resolver can synchronously link a dependency in the same worker.
    const addresses=refs[imports].map(({name,addend})=>BigInt(refs[resolve](name))+BigInt(addend))
    words.set(addresses,64)
    words[2]=BigInt(addresses.length)
  },
  page_words:(engine,index,start,end,pages,i)=>{
    refs[engine].words.set([BigInt(start),BigInt(end),BigInt(refs[pages][i].bias)],index)
  },
  apply_pages:(engine,count)=>{
    const oil=refs[engine]
    oil.words[3]=BigInt(count)
    oil.run(1n)
    oil.operations.link++
  },
  link_count:(engine,index)=>refs[engine].words[index],
  read_input:(offset,length,dest)=>macho.bytes.set(file.subarray(offset,offset+length),dest),
  select_input:(offset,length)=>{file=file.subarray(offset,offset+length)},
  reject:message=>{throw new Error(message)},
  segment:(p,n,addr,size,offset,length,protection)=>
    result.segments.push({name:text(p,n),addr,size,offset,length,protection}),
  section:(p,n,addr,size,offset,flags,stride)=>{
    const name=text(p,n)
    result.sections.set(name,{name,addr,size,offset,flags,stride})
  },
  library:(p,n)=>result.libraries.push(text(p,n)),
  symbol:(p,n,slot)=>{
    const signed=BigInt.asIntN(64,macho.cells[slot]),value=Number(signed)
    result.imports.push({name:text(p,n),addend:Number.isSafeInteger(value)?value:signed})
  },
  chain:(offset,start,length,bias)=>result.chains.push({offset,start,length,bias}),
  extent:(key,offset,length)=>{result[key]={offset,length}},
  version:(platform,minimum)=>{result.platform=platform;result.minimum=minimum},
})

export function linkImage(oil,image,pages,imports,resolve) {
  return value(macho.link_segments,oil,image,pages,imports,resolve)
}

export function selectArm64(bytes) {
  file=bytes
  try {
    macho.select_arm64(bytes.length)
    return file
  } finally {file=undefined}
}

// Installation needs the validated entry and counts, without an additional
// copy of the virtual image or thousands of temporary JS import records.
export function inspectImage(input) {
  file=input
  try {
    macho.read_image(input.length,false)
    return {entry:macho.entry_point(),libraries:macho.library_count(),imports:macho.import_count()}
  } finally {file=undefined}
}

export function parseImage(input) {
  file=input
  result={segments:[],sections:new Map(),libraries:[],imports:[],chains:[]}
  try {
    const image=value(()=>macho.materialize(input.length))
    const base=macho.image_base(),entry=macho.entry_point()
    const {platform,minimum,segments,sections,libraries,imports,signature,functions,chains}=result
    let linked=false
    return {
      entry,base,platform,minimum,segments,sections,libraries,imports,signature,functions,image,chains,
      rebaseCount:0,bindCount:0,
      link(resolve,oil) {
        if(linked)throw new Error('Mach-O image already linked.')
        linked=true
        const {binds,rebases}=oil.link(image,chains,imports,resolve)
        this.rebaseCount=rebases
        this.bindCount=binds
        return image
      },
    }
  } finally {file=result=undefined}
}
