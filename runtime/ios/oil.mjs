const workspace = 131072
const data = 1048576
const encoder = new TextEncoder()
const errors = [
  '', 'pointer outside its page', 'invalid import ordinal', 'overlapping chained pointer',
  'too many pages or imports', 'too many pointers', 'too many Swift fields', 'invalid Swift field layout',
  'oversized ARM64 text chunk',
]

// One Oil instance per browser worker. Batch whole chains and TypeLayout
// vectors. Crossing the JS/Wasm boundary per pointer costs more than the work.
export class Oil {
  constructor(instance) {
    this.api=instance.exports
    this.words=new BigUint64Array(this.api.memory.buffer,workspace)
    this.bytes=new Uint8Array(this.api.memory.buffer,workspace)
    this.text=new Uint8Array(this.api.memory.buffer,0,65536)
    this.operations={link:0,layout:0,hash:0}
  }
  run(op) {
    this.words[0]=op
    this.api.main()
    const status=Number(this.words[1])
    if(status)throw new Error('Oil runtime rejected '+(errors[status]||'an invalid operation'))
  }
  link(image,pages,imports,resolve) {
    const words=this.words
    let binds=0,rebases=0
    if (imports.length>65536) throw new Error('Too many imports')
    imports.forEach(({name,addend},i)=>{words[64+i]=BigInt(resolve(name))+BigInt(addend)})
    words[2]=BigInt(imports.length)
    let i=0
    while(i<pages.length) {
      const first=i
      let cursor=data
      while (i<pages.length && i-first<16384 && cursor+pages[i].length<=this.bytes.length) {
        const {offset,start,length,bias}=pages[i]
        if(length<=0 || start>=length || offset<0 || offset+length>image.length) throw new Error('Invalid page extent')
        this.bytes.set(image.subarray(offset,offset+length),cursor)
        const index=66000+(i-first)*3
        words[index]=BigInt(cursor+start)
        words[index+1]=BigInt(cursor+length)
        words[index+2]=BigInt(bias)
        cursor+=length
        i++
      }
      if (i===first)throw new Error('Oversized dyld page')
      words[3]=BigInt(i-first)
      this.run(1n)
      this.operations.link++
      binds+=Number(words[4])
      rebases+=Number(words[5])
      if (binds+rebases>1000000) throw new Error('Too many chained pointers')
      cursor=data
      for(let j=first;j<i;j++) {
        const {offset,length}=pages[j]
        image.set(this.bytes.subarray(cursor,cursor+length),offset)
        cursor+=length
      }
    }
    return {binds,rebases}
  }
  layout(records,isClass) {
    if(records.length>4096)throw new Error('Too many Swift fields')
    const words=this.words
    words[2]=BigInt(records.length)
    words[3]=isClass?16n:0n
    words[4]=isClass?8n:1n
    records.forEach(({size,mask},i)=>{words[64+i*2]=BigInt(size);words[65+i*2]=BigInt(mask)})
    this.run(2n)
    this.operations.layout++
    return {size:Number(words[3]),alignment:Number(words[4]),offsets:records.map((_,i)=>Number(words[64+i*2]))}
  }
  translationStops(code,address) {
    // A chunk boundary is not a branch. Preserve the block start and
    // transfer count in cells 3 and 4 across copies into Oil's workspace.
    const stops=new Map(),words=this.words,chunk=4*1024*1024
    words[3]=words[4]=0n
    for(let start=0;start<code.length;start+=chunk) {
      const bytes=code.subarray(start,start+chunk)
      this.bytes.set(bytes,data)
      words[2]=BigInt(bytes.length>>>2)
      words[6]=BigInt(start>>>2)
      this.run(3n)
      const count=Number(words[5])
      for(let i=0;i<count;i++)stops.set(address+Number(words[64+i*2])*4,address+Number(words[65+i*2])*4)
    }
    return stops
  }
  translationBranches(code,address,stops) {
    const branches=new Map()
    if(!stops.size)return branches
    // Oil filters direct branches against 64-instruction pages. Keep the
    // exact intervals in a sparse index to reject adjacent or aliased PCs.
    const pages=new Map(),words=this.words
    words.fill(0n,64,65600)
    for(const [start,end] of stops) {
      const first=(start-address)>>>8,last=(end-address-1)>>>8
      for(let page=first;page<=last;page++) {
        const ranges=pages.get(page)||[]
        ranges.push({start,end})
        pages.set(page,ranges)
        words[64+(page&65535)]=1n
      }
    }
    const chunk=32768*4
    for(let offset=0;offset<code.length;offset+=chunk) {
      const bytes=code.subarray(offset,offset+chunk)
      this.bytes.set(bytes,data)
      words[2]=BigInt(bytes.length>>>2)
      words[3]=BigInt(offset>>>2)
      this.run(4n)
      const count=Number(words[5])
      for(let i=0;i<count;i++){
        const pair=words[65600+i],target=Number(pair&0xffffffffn)
        const pc=address+target*4
        const interval=pages.get(target>>>6)?.find(r=>pc>=r.start&&pc<r.end)
        if(interval)branches.set(address+Number(pair>>32n)*4,interval.end)
      }
    }
    return branches
  }
  hash(seed,s) {
    const data=encoder.encode(String(s))
    // bytes handles refer to the first 64 KiB of the Oil module.
    let result=BigInt(seed)
    for(let i=0;i<data.length || i===0;i+=65536) {
      const part=data.subarray(i,i+65536)
      this.text.set(part)
      result=this.api.guest_hash(result,BigInt(part.length)<<32n)
      if(i+65536<data.length) result^=0xcbf29ce484222325n
    }
    this.operations.hash++
    return BigInt.asUintN(64,result)
  }
}
export async function loadOil(bytes) {
  const result=await WebAssembly.instantiate(bytes)
  return new Oil(result.instance || result)
}
