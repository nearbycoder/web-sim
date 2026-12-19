// The browser, Node and worker use the same synchronous Oil bindings. A
// generated module contains the Wasm bytes and its own checked type table.
const text=typeof TextEncoder==='function'?new TextEncoder():null
const decoder=typeof TextDecoder==='function'?new TextDecoder():null
function unpack(encoded) {
  if(Uint8Array.fromBase64)return Uint8Array.fromBase64(encoded)
  if(typeof atob==='function')return Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))
  // Bare Node VM contexts need no injected globals.
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const out=new Uint8Array(encoded.replace(/=+$/,'').length*3>>2)
  let n=0,bits=0,offset=0
  for(const c of encoded) {
    if(c==='=')break
    n=n<<6|alphabet.indexOf(c)
    bits+=6
    if(bits>=8)out[offset++]=n>>(bits-=8)
  }
  return out
}

function signatures(module) {
  const data=new Uint8Array(WebAssembly.Module.customSections(module,'oil.abi')[0])
  if(data[0]!==1)throw new Error('Unsupported Oil interface')
  let pos=1
  const read=({name})=>{
    const arity=data[pos++],output=data[pos++],inputs=data.subarray(pos,pos+=arity)
    return {name,inputs,output}
  }
  const imports=WebAssembly.Module.imports(module).map(read)
  const exports=WebAssembly.Module.exports(module).filter(item=>item.kind==='function').map(read)
  if(pos!==data.length)throw new Error('Inconsistent Oil interface')
  // Older modules have a single literal page. Expanded pools move the
  // workspace while preserving page zero for transient input.
  const sections=WebAssembly.Module.customSections(module,'oil.literal-pages')
  const pages=sections.length ? new Uint8Array(sections[0])[0] : 1
  if(sections.length>1 || sections.length && sections[0].byteLength!==1 || !(pages>=1 && pages<=4))
    throw new Error('Invalid Oil literal page count')
  const bounds=WebAssembly.Module.customSections(module,'oil.workspace-pages')
  const capacity=bounds.length && bounds[0].byteLength===2 ? new DataView(bounds[0]).getUint16(0,true) : 512
  if(bounds.length && (bounds.length!==1 || capacity<=512 || capacity>2048))
    throw new Error('Invalid Oil workspace page count')
  return {imports,exports,workspace:(pages+1)*65536,capacity:capacity*8192}
}

// Type codes are emitted by the pinned Wasm generator. The raw exports
// preserve all 64 bits. Normal calls use JS numbers for safe integers.
const span=3,word=4,signed=8,unit=64,unsigned=126,boolean=127

const spanLen=Array.from({length:129},(_,i)=>BigInt(i)<<32n)
const hostUnit=()=>{}, hostBool=n=>!!n, hostSigned=Number
const hostUnsigned=n=>n<0n?Number(BigInt.asUintN(64,n)):Number(n)
const hostUnknown=()=>{throw new TypeError('Unknown Oil result type')}
const oilUnit=()=>{}, oilBool=v=>v?1:0, oilWord=v=>v>>>0, oilInt=BigInt
const oilUnknown=()=>{throw new TypeError('Unknown Oil parameter type')}

function isInt(t) { return t===unsigned||t===signed }
function allInt(inputs) {
  for(let i=0;i<inputs.length;i++)if(!isInt(inputs[i]))return false
  return true
}
function hasSpan(inputs) {
  for(let i=0;i<inputs.length;i++)if(inputs[i]===span)return true
  return false
}

/** @returns {(host?:Record<string,Function>)=>any} */
export function oilModule(encoded) {
  let module,abi
  return (host={})=>{
    module??=new WebAssembly.Module(unpack(encoded))
    abi??=signatures(module)
    let memory,page0,cursor=0
    const {workspace}=abi
    // Only the compiler's immutable literal pages are shared between calls.
    // Do not retain any application input, returned state or guest payloads.
    const literals=new Map()
    function readSpan(n) {
      const cached=literals.get(n)
      if(cached!==undefined)return cached
      if(n>=0n&&n<0x100000000n) {
        const first=Number(n)
        if(first>memory.length)throw new RangeError('Invalid Oil string')
        if(first>=65536&&first<=workspace)literals.set(n,'')
        return ''
      }
      const first=Number(n&0xffffffffn),size=Number(n>>32n)
      if(size<0||first+size>memory.length)throw new RangeError('Invalid Oil string')
      const part=memory.subarray(first,first+size)
      const result=decoder?decoder.decode(part):
        decodeURIComponent(Array.from(part,v=>'%'+v.toString(16).padStart(2,'0')).join(''))
      if(first>=65536&&first+size<=workspace)literals.set(n,result)
      return result
    }
    function writeSpan(value) {
      const start=cursor
      if(typeof value==='string') {
        const len=value.length
        if(len===0)return start===0?0n:BigInt(start)
        if(len<=128&&start+len<=65536) {
          let i=0
          for(;i<len;i++) {
            const c=value.charCodeAt(i)
            if(c>127)break
            memory[start+i]=c
          }
          if(i===len) {
            cursor=start+len
            return start===0?spanLen[len]:spanLen[len]|BigInt(start)
          }
        }
        if(text?.encodeInto) {
          const {read,written}=text.encodeInto(value,start===0?page0:memory.subarray(start,65536))
          if(read!==len)throw new RangeError('Oil input spans exceed 64 KiB')
          cursor=start+written
          return written<=128&&start===0?spanLen[written]:BigInt(written)<<32n|BigInt(start)
        }
        const bytes=Uint8Array.from(unescape(encodeURIComponent(value)),c=>c.charCodeAt(0))
        if(start+bytes.length>65536)throw new RangeError('Oil input spans exceed 64 KiB')
        memory.set(bytes,start)
        cursor=start+bytes.length
        return BigInt(bytes.length)<<32n|BigInt(start)
      }
      if(!ArrayBuffer.isView(value)||value.BYTES_PER_ELEMENT!==1)throw new TypeError('Oil expects a string or byte view')
      const len=value.length
      if(start+len>65536)throw new RangeError('Oil input spans exceed 64 KiB')
      memory.set(value,start)
      cursor=start+len
      return len<=128&&start===0?spanLen[len]:BigInt(len)<<32n|BigInt(start)
    }
    function hostConv(t) {
      if(t===unsigned)return hostUnsigned
      if(t===signed)return hostSigned
      if(t===boolean)return hostBool
      if(t===span)return readSpan
      if(t===unit)return hostUnit
      return hostUnknown
    }
    function oilConv(t) {
      if(t===unsigned||t===signed)return oilInt
      if(t===boolean)return oilBool
      if(t===word)return oilWord
      if(t===span)return writeSpan
      if(t===unit)return oilUnit
      return oilUnknown
    }
    function wrapImport(invoke,inputs,output) {
      const n=inputs.length
      const out=oilConv(output)
      if(n===0) {
        if(output===unit)return ()=>{invoke()}
        if(isInt(output))return ()=>BigInt(invoke())
        if(output===boolean)return ()=>invoke()?1:0
        return ()=>out(invoke())
      }
      if(n===1&&inputs[0]===unsigned) {
        if(output===unsigned||output===signed)return a=>BigInt(invoke(a<0n?Number(BigInt.asUintN(64,a)):Number(a)))
        if(output===unit)return a=>{invoke(a<0n?Number(BigInt.asUintN(64,a)):Number(a))}
        if(output===boolean)return a=>invoke(a<0n?Number(BigInt.asUintN(64,a)):Number(a))?1:0
        return a=>out(invoke(a<0n?Number(BigInt.asUintN(64,a)):Number(a)))
      }
      if(n===2&&inputs[0]===unsigned&&inputs[1]===unsigned) {
        if(output===unsigned||output===signed)return (a,b)=>BigInt(invoke(a<0n?Number(BigInt.asUintN(64,a)):Number(a),b<0n?Number(BigInt.asUintN(64,b)):Number(b)))
        if(output===unit)return (a,b)=>{invoke(a<0n?Number(BigInt.asUintN(64,a)):Number(a),b<0n?Number(BigInt.asUintN(64,b)):Number(b))}
        if(output===boolean)return (a,b)=>invoke(a<0n?Number(BigInt.asUintN(64,a)):Number(a),b<0n?Number(BigInt.asUintN(64,b)):Number(b))?1:0
      }
      const c=Array.from(inputs,hostConv)
      if(output===unit) {
        if(n===1){const c0=c[0];return a=>{invoke(c0(a))}}
        if(n===2){const c0=c[0],c1=c[1];return (a,b)=>{invoke(c0(a),c1(b))}}
        if(n===3){const c0=c[0],c1=c[1],c2=c[2];return (a,b,d)=>{invoke(c0(a),c1(b),c2(d))}}
        if(n===4){const c0=c[0],c1=c[1],c2=c[2],c3=c[3];return (a,b,d,e)=>{invoke(c0(a),c1(b),c2(d),c3(e))}}
        if(n===5){const c0=c[0],c1=c[1],c2=c[2],c3=c[3],c4=c[4];return (a,b,d,e,f)=>{invoke(c0(a),c1(b),c2(d),c3(e),c4(f))}}
        if(n===6){const c0=c[0],c1=c[1],c2=c[2],c3=c[3],c4=c[4],c5=c[5];return (a,b,d,e,f,g)=>{invoke(c0(a),c1(b),c2(d),c3(e),c4(f),c5(g))}}
        return (...args)=>{for(let i=0;i<n;i++)args[i]=c[i](args[i]);invoke(...args)}
      }
      if(n===1){const c0=c[0];return a=>out(invoke(c0(a)))}
      if(n===2){const c0=c[0],c1=c[1];return (a,b)=>out(invoke(c0(a),c1(b)))}
      if(n===3){const c0=c[0],c1=c[1],c2=c[2];return (a,b,d)=>out(invoke(c0(a),c1(b),c2(d)))}
      if(n===4){const c0=c[0],c1=c[1],c2=c[2],c3=c[3];return (a,b,d,e)=>out(invoke(c0(a),c1(b),c2(d),c3(e)))}
      if(n===5){const c0=c[0],c1=c[1],c2=c[2],c3=c[3],c4=c[4];return (a,b,d,e,f)=>out(invoke(c0(a),c1(b),c2(d),c3(e),c4(f)))}
      if(n===6){const c0=c[0],c1=c[1],c2=c[2],c3=c[3],c4=c[4],c5=c[5];return (a,b,d,e,f,g)=>out(invoke(c0(a),c1(b),c2(d),c3(e),c4(f),c5(g)))}
      return (...args)=>{for(let i=0;i<n;i++)args[i]=c[i](args[i]);return out(invoke(...args))}
    }
    function wrapExport(call,inputs,output) {
      const n=inputs.length
      const out=hostConv(output)
      if(n===0) {
        if(output===unit)return ()=>{call()}
        if(output===boolean)return ()=>!!call()
        if(output===signed)return ()=>Number(call())
        if(output===unsigned)return ()=>{const r=call();return r<0n?Number(BigInt.asUintN(64,r)):Number(r)}
        if(output===span)return ()=>readSpan(call())
        return ()=>out(call())
      }
      if(!hasSpan(inputs)) {
        if(allInt(inputs)) {
          if(n===1) {
            if(output===unsigned)return a=>{const r=call(BigInt(a));return r<0n?Number(BigInt.asUintN(64,r)):Number(r)}
            if(output===signed)return a=>Number(call(BigInt(a)))
            if(output===unit)return a=>{call(BigInt(a))}
            if(output===boolean)return a=>!!call(BigInt(a))
            if(output===span)return a=>readSpan(call(BigInt(a)))
          }
          if(n===2) {
            if(output===unsigned)return (a,b)=>{const r=call(BigInt(a),BigInt(b));return r<0n?Number(BigInt.asUintN(64,r)):Number(r)}
            if(output===signed)return (a,b)=>Number(call(BigInt(a),BigInt(b)))
            if(output===unit)return (a,b)=>{call(BigInt(a),BigInt(b))}
            if(output===boolean)return (a,b)=>!!call(BigInt(a),BigInt(b))
            if(output===span)return (a,b)=>readSpan(call(BigInt(a),BigInt(b)))
          }
          if(n===3) {
            if(output===unsigned)return (a,b,d)=>{const r=call(BigInt(a),BigInt(b),BigInt(d));return r<0n?Number(BigInt.asUintN(64,r)):Number(r)}
            if(output===unit)return (a,b,d)=>{call(BigInt(a),BigInt(b),BigInt(d))}
            if(output===boolean)return (a,b,d)=>!!call(BigInt(a),BigInt(b),BigInt(d))
          }
        }
        const c=Array.from(inputs,oilConv)
        if(output===unit) {
          if(n===1){const c0=c[0];return a=>{call(c0(a))}}
          if(n===2){const c0=c[0],c1=c[1];return (a,b)=>{call(c0(a),c1(b))}}
          if(n===3){const c0=c[0],c1=c[1],c2=c[2];return (a,b,d)=>{call(c0(a),c1(b),c2(d))}}
          if(n===4){const c0=c[0],c1=c[1],c2=c[2],c3=c[3];return (a,b,d,e)=>{call(c0(a),c1(b),c2(d),c3(e))}}
          if(n===5){const c0=c[0],c1=c[1],c2=c[2],c3=c[3],c4=c[4];return (a,b,d,e,f)=>{call(c0(a),c1(b),c2(d),c3(e),c4(f))}}
          if(n===6){const c0=c[0],c1=c[1],c2=c[2],c3=c[3],c4=c[4],c5=c[5];return (a,b,d,e,f,g)=>{call(c0(a),c1(b),c2(d),c3(e),c4(f),c5(g))}}
          return (...args)=>{for(let i=0;i<n;i++)args[i]=c[i](args[i]);call(...args)}
        }
        if(n===1){const c0=c[0];return a=>out(call(c0(a)))}
        if(n===2){const c0=c[0],c1=c[1];return (a,b)=>out(call(c0(a),c1(b)))}
        if(n===3){const c0=c[0],c1=c[1],c2=c[2];return (a,b,d)=>out(call(c0(a),c1(b),c2(d)))}
        if(n===4){const c0=c[0],c1=c[1],c2=c[2],c3=c[3];return (a,b,d,e)=>out(call(c0(a),c1(b),c2(d),c3(e)))}
        if(n===5){const c0=c[0],c1=c[1],c2=c[2],c3=c[3],c4=c[4];return (a,b,d,e,f)=>out(call(c0(a),c1(b),c2(d),c3(e),c4(f)))}
        if(n===6){const c0=c[0],c1=c[1],c2=c[2],c3=c[3],c4=c[4],c5=c[5];return (a,b,d,e,f,g)=>out(call(c0(a),c1(b),c2(d),c3(e),c4(f),c5(g)))}
        return (...args)=>{for(let i=0;i<n;i++)args[i]=c[i](args[i]);return out(call(...args))}
      }
      const c=Array.from(inputs,oilConv)
      if(n===1){const c0=c[0];return a=>{const m=cursor;try{return out(call(c0(a)))}finally{cursor=m}}}
      if(n===2){const c0=c[0],c1=c[1];return (a,b)=>{const m=cursor;try{return out(call(c0(a),c1(b)))}finally{cursor=m}}}
      if(n===3){const c0=c[0],c1=c[1],c2=c[2];return (a,b,d)=>{const m=cursor;try{return out(call(c0(a),c1(b),c2(d)))}finally{cursor=m}}}
      if(n===4){const c0=c[0],c1=c[1],c2=c[2],c3=c[3];return (a,b,d,e)=>{const m=cursor;try{return out(call(c0(a),c1(b),c2(d),c3(e)))}finally{cursor=m}}}
      if(n===5){const c0=c[0],c1=c[1],c2=c[2],c3=c[3],c4=c[4];return (a,b,d,e,f)=>{const m=cursor;try{return out(call(c0(a),c1(b),c2(d),c3(e),c4(f)))}finally{cursor=m}}}
      if(n===6){const c0=c[0],c1=c[1],c2=c[2],c3=c[3],c4=c[4],c5=c[5];return (a,b,d,e,f,g)=>{const m=cursor;try{return out(call(c0(a),c1(b),c2(d),c3(e),c4(f),c5(g)))}finally{cursor=m}}}
      return (...args)=>{
        const m=cursor
        try {
          for(let i=0;i<n;i++)args[i]=c[i](args[i])
          return out(call(...args))
        } finally {cursor=m}
      }
    }
    const bindings=Object.create(null)
    for(const {name,inputs,output} of abi.imports) {
      const invoke=host[name]
      if(typeof invoke!=='function')throw new TypeError('Missing Oil host service '+name)
      bindings[name]=wrapImport(invoke,inputs,output)
    }
    const {exports:raw}=new WebAssembly.Instance(module,{host:bindings})
    memory=raw.memory&&new Uint8Array(raw.memory.buffer)
    page0=memory&&memory.subarray(0,65536)
    if(abi.capacity>4194304 && memory?.length!==workspace+abi.capacity*8)
      throw new Error('Invalid Oil workspace capacity')
    const cells=memory?.length>workspace?new BigUint64Array(memory.buffer,workspace,Math.min(abi.capacity,(memory.length-workspace)/8)):undefined
    const api={raw,cells,bytes:cells&&new Uint8Array(memory.buffer,workspace,cells.byteLength)}
    for(const {name,inputs,output} of abi.exports) {
      if(name in api)throw new Error('Reserved Oil binding '+name)
      api[name]=wrapExport(raw[name],inputs,output)
    }
    return api
  }
}
