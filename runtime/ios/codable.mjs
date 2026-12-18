import { Collections } from './collections.mjs'

const encoder = new TextEncoder()
const dataMask = 0x3fffffffffffffffn

// Model the two words of Foundation.Data. Out-of-line slices keep their
// storage in this simulated process only. This also supports inline literals.
export class Codable extends Collections {
  dataPair(bytes,capacity=bytes.length) {
    if (bytes.length<=14) {
      const inline=new Uint8Array(16)
      inline.set(bytes)
      inline[14]=bytes.length
      return [...new BigUint64Array(inline.buffer)]
    }
    const storage=this.object('__DataStorage',bytes)
    const base=this.alloc(capacity)
    this.write(base,bytes)
    this.put(storage+16,base,capacity,bytes.length,0)
    return [BigInt(bytes.length)<<32n,BigInt(storage)|0x4000000000000000n]
  }
  data(a=this.reg(0),b=this.reg(1)) {
    if(!(b>>62n)) {
      const bytes=new Uint8Array(new BigUint64Array([a,b]).buffer)
      if(bytes[14]<=14)return bytes.slice(0,bytes[14])
    } else if(b>>62n===1n) {
      const storage=Number(b&dataMask)
      if(this.objects.get(storage)?.name==='__DataStorage') {
        const start=Number(a&0xffffffffn)-this.ptr(storage+40),length=Number(a>>32n)-Number(a&0xffffffffn)
        if(start>=0 && length>=0 && start+length<=this.ptr(storage+32))return this.read(this.ptr(storage+16)+start,length)
      }
    } else if(b>>62n===3n)return new Uint8Array()
    throw new Error('Unsupported Foundation.Data storage')
  }
  nextDataByte() {
    // A slice keeps the original Data indices. Read just the current byte,
    // including inline values, rather than copying the entire slice per step.
    const state=this.x(20),index=this.ptr(state+16),a=this.word(state),b=this.word(state+8)
    let byte
    if(!(b>>62n)) {
      const count=this.byte(state+14)
      if(count>14)throw new Error('Invalid inline Data iterator')
      if(index<count)byte=this.byte(state+index)
    } else if((b>>62n)===1n && index<Number(a>>32n)) {
      const storage=Number(b&dataMask)
      if(this.objects.get(storage)?.name!=='__DataStorage')throw new Error('Invalid Data iterator storage')
      const offset=index-this.ptr(storage+40)
      if(index<Number(a&0xffffffffn)||offset<0||offset>=this.ptr(storage+32))throw new Error('Invalid Data iterator index')
      byte=this.byte(this.ptr(storage+16)+offset)
    }
    if(byte!==undefined)this.put(state+16,index+1)
    return byte
  }
  encodable(value,meta,witness) {
    const type=this.typeAt(meta)
    if(type?.name==='Date' || type?.name==='Sd')return this.view(value,8).getFloat64(0,true)
    if(type?.name==='SS')return this.strAt(value)
    if(type?.name==='Si')return Number(BigInt.asIntN(64,this.word(value)))
    if(type?.name==='Sb')return !!this.byte(value)
    if(type?.key.startsWith('Say')||type?.key.startsWith('SDy'))return this.collection(this.ptr(value),type.key)
    if(type?.typeref?.key.startsWith('SDySS[')){
      const t=this.descriptors.get(type.typeref.parts[0]?.ref)
      const conformance=this.conformances.get(t?.desc)?.get('_$sSEMp')
      if(conformance) {
        const meta=this.resolveType(t),stride=this.ptr(this.ptr(meta-8)+72)
        const table=this.witness(conformance,meta)
        return this.dictionary(this.ptr(value),stride,p=>this.encodable(p,meta,table))
      }
    }
    if(type?.name==='Array') {
      const array=this.ptr(value),count=this.ptr(array+16)
      if(!count)return []
      if(count>2048)throw new Error('JSON array limit reached')
      const elem=this.descriptors.get(type.typeref?.parts[0]?.ref)
      if(elem) {
        const element=this.resolveType(elem)
        const stride=this.ptr(this.ptr(element-8)+72)
        const conformance=this.conformances.get(elem.desc)?.get('_$sSEMp')
        if(conformance) {
          const table=this.witness(conformance,element)
          return Array.from({length:count},(_,i)=>this.encodable(array+32+i*stride,element,table))
        }
      }
    }
    const table=this.tables.get(this.ptr(witness))
    const fn=table?.requirements.get('_$sSE6encode2toys7Encoder_p_tKFTq')
    if(!fn)throw new Error('Unsupported JSON encoding for '+this.describe(meta))
    const output=Object.create(null)
    const ref=this.object('Encoder',output)
    const box=this.alloc(40)
    this.put(box,ref,0,0,this.frameworkType('Encoder',0,8),this.symbol('swift.Encoder'))
    const result=this.call(fn,{0:box,1:meta,2:witness,20:value,21:0})
    if(result[8])throw new Error('Swift Encodable failed for '+this.describe(meta))
    return output
  }
  encodingContainer(output,meta) {
    const type=this.typeAt(meta),keys=this.fields(type).map(f=>f.name)
    const stringKey=type?.kind===17&&keys[0]==='stringValue'
    return this.put(this.x(8),this.object('KeyedEncodingContainer',{output,keys,stringKey}))
  }
  encodeKey(name) {
    const container=this.objects.get(this.ptr(this.x(20)))?.value
    const isString=name.includes('ySS'),optional=name.includes('IfPresent')
    const source=this.x(isString||name.includes('SiSg')?2:1)
    const key=container?.stringKey?this.strAt(source):container?.keys[container.keys.length===1?0:this.byte(source)]
    if(key===undefined)throw new Error('Unsupported Swift coding key')
    if(name.includes('nestedC0')) {
      const child=Object.create(null)
      container.output[key]=child
      return this.encodingContainer(child,this.x(0))
    }
    let value
    if(isString) {
      if(optional&&!this.reg(1))return
      value=this.str()
    } else if(name.includes('ySb')) {
      if(optional&&this.x(0)>1)return
      value=!!this.x(0)
    } else if(name.includes('ySi')) {
      if(optional&&this.x(1))return
      value=Number(BigInt.asIntN(64,this.reg(0)))
    } else {
      if(optional && !this.word(this.x(0)))return
      value=this.encodable(this.x(0),this.x(3),this.x(4))
    }
    container.output[key]=value
  }
  decodingError() {
    this.reg(21,this.object('DecodingError'))
  }
  decode(value,meta,witness,out,snake=false) {
    const type=this.typeAt(meta)
    const ref=type?.typeref
    if(type?.name==='SS')return this.put(out,...this.pair(value))
    if(type?.name==='Si')return this.put(out,Number(value))
    if(type?.name==='Sb')return this.put8(out,+value)
    if(type?.name==='Date'||type?.name==='Sd')return this.write(out,new Uint8Array(new Float64Array([Number(value)]).buffer))
    if(ref?.key.startsWith('SDySS[')) {
      if(!value||Array.isArray(value)||typeof value!=='object')return this.decodingError()
      const entries=Object.entries(value)
      if(entries.length>4096)throw new Error('Decoded dictionary exceeds limit')
      if(!entries.length)return this.put(out,this.emptyDict)
      const t=this.descriptors.get(ref.parts[0]?.ref)
      const conformance=this.conformances.get(t?.desc)?.get('_$sSeMp')
      if(!conformance)return this.decodingError()
      const target=this.genericWrapper(t,this.descriptors.get(ref.parts[1]?.ref),ref.key)||this.resolveType(t)
      const table=this.witness(conformance,target)
      const stride=this.ptr(this.ptr(target-8)+72)
      const scale=Math.max(1,Math.ceil(Math.log2(entries.length*1.5))),buckets=2**scale
      const dict=this.alloc(64+Math.ceil(buckets/64)*8)
      const keys=this.alloc(buckets*16),values=this.alloc(buckets*stride)
      this.put(dict,meta,3,entries.length,Math.trunc(buckets*.75),scale,0,keys,values)
      for(const [key,element] of entries){
        let slot=Number(this.hash(0,key)&BigInt(buckets-1))
        while(this.byte(dict+64+(slot>>3))&(1<<(slot&7)))slot=(slot+1)&(buckets-1)
        const mask=dict+64+(slot>>3)
        this.put8(mask,this.byte(mask)|1<<(slot&7))
        this.put(keys+slot*16,...this.pair(key))
        this.decode(element,target,table,values+slot*stride,snake)
        if(this.reg(21))return
      }
      return this.put(out,dict)
    }
    if(ref?.key.startsWith('Say')||type?.key.startsWith('Say')) {
      if(!Array.isArray(value))return this.decodingError()
      if(!value.length)return this.put(out,this.emptyArray)
      if(value.length>2048)throw new Error('Decoded array exceeds limit')
      const elem=this.descriptors.get(ref?.parts[0]?.ref)
      const wrapper=this.genericWrapper(elem,this.descriptors.get(ref?.parts[1]?.ref),ref?.key)
      const target=wrapper||(elem?this.resolveType(elem):this.frameworkType(type.key.slice(3,-1)))
      const conformance=this.conformances.get(elem?.desc)?.get('_$sSeMp')
      const table=conformance?this.witness(conformance,target):0
      const stride=this.ptr(this.ptr(target-8)+72)
      const array=this.alloc(32+value.length*stride)
      this.put(array,meta,3,value.length,value.length*2+1)
      for(let i=0;i<value.length;i++)this.decode(value[i],target,table,array+32+i*stride,snake)
      return this.put(out,array)
    }
    const table=witness?this.tables.get(this.ptr(witness)):null
    const fn=table?.requirements.get('_$sSe4fromxs7Decoder_p_tKcfCTq')
    if(!fn)throw new Error('Unsupported JSON decoding for '+this.describe(meta))
    const refId=this.object('Decoder',{input:value,snake})
    const box=this.alloc(40)
    this.put(box,refId,0,0,this.frameworkType('Decoder',0,8),this.symbol('swift.Decoder'))
    const result=this.call(fn,{0:box,1:meta,2:witness,8:out,20:meta,21:0})
    this.reg(21,result[8])
  }
  decodingContainer(input,snake,meta) {
    const keyType=this.typeAt(meta)
    const keys=this.fields(keyType).map(f=>f.name)
    if(!input||typeof input!=='object')return this.decodingError()
    const content=Object.create(null)
    for(const [key,value] of Object.entries(input))content[snake?key.replace(/_([a-z])/g,(_,c)=>c.toUpperCase()):key]=value
    const target={keys,input:content,snake,stringKey:keyType?.kind===17&&keys[0]==='stringValue'}
    return this.put(this.x(8),this.object('KeyedDecodingContainer',target))
  }
  decodeKey(name) {
    const container=this.objects.get(this.ptr(this.x(20)))?.value
    const generic=name.includes('qd__m')
    const source=this.x(generic?1:0)
    const key=container.stringKey ? this.strAt(source) : container.keys[container.keys.length===1?0:this.byte(source)]
    const value=container.input[key]
    if(name.includes('contains'))return this.ret(+Object.hasOwn(container.input,key))
    if(value==null&&!name.includes('IfPresent'))return this.decodingError()
    if(name.includes('nestedC0'))return this.decodingContainer(value,container.snake,this.x(0))
    if(generic) {
      const meta=this.x(0),dest=this.x(8),type=this.typeAt(meta)
      // A concrete struct that uses every bit pattern has a trailing
      // Optional tag. Clearing just its payload would turn nil into a valid
      // zero value. When the guest supplies spare inhabitants, let its
      // value witness place the tag in the correct field instead.
      if(name.includes('IfPresent')&&type?.kind===17&&!(type.flags&0x80)) {
        const witness=this.ptr(meta-8),size=this.sizeOf(meta)
        if(!this.u32(witness+84))this.put8(dest+size,+(value==null))
        else if(value==null) {
          const store=this.ptr(witness+56)
          if(store&&!this.names.has(store)) {
            this.write(dest,new Uint8Array(size))
            this.call(store,{0:dest,1:1,2:1,3:meta,21:0})
            return
          }
        }
      }
      if(value==null)return this.write(dest,new Uint8Array(this.sizeOf(meta)))
      return this.decode(value,meta,this.x(4),this.x(8),container.snake)
    }
    if(name.includes('SSSg')||name.includes('S2S')) {
      if(value!=null&&typeof value!=='string')return this.decodingError()
      return this.ret(...this.pair(value))
    }
    if(name.includes('SbSg')||name.includes('S2b'))return this.ret(value==null?2:+!!value)
    if(name.includes('SdSg')||name.includes('S2d')) {
      this.double(0,value??0)
      return this.ret(+(value==null))
    }
    if(value!=null&&!Number.isSafeInteger(value))return this.decodingError()
    return this.ret(value??0,+(value==null))
  }
  dispatch(name) {
    if(name.startsWith('_$ss22KeyedDecodingContainerV')&&(name.includes('decode')||name.includes('contains')||name.includes('nestedC0')))return this.decodeKey(name)
    if(name.startsWith('_$ss22KeyedEncodingContainerV')&&(name.includes('encode')||name.includes('nestedC0')))return this.encodeKey(name)
    switch(name) {
      case '_$s10Foundation4DataV13base64Encoded7optionsACSgSSh_So27NSDataBase64DecodingOptionsVtcfC':{
        let text=this.str()
        if(this.x(2)&1)text=text.replace(/[^a-zA-Z0-9+/=]/g,'')
        if(text.length>0x1000000)throw new Error('Base64 input exceeds the Data limit')
        if(text.length%4 || /[^a-zA-Z0-9+/=]/.test(text))return this.ret(0,0xf000000000000000n)
        let bytes
        try {
          bytes=Uint8Array.fromBase64?Uint8Array.fromBase64(text):Uint8Array.from(atob(text),c=>c.charCodeAt(0))
        } catch {return this.ret(0,0xf000000000000000n)}
        return this.ret(...this.dataPair(bytes))
      }
      case '_$sST19underestimatedCountSivgTj':
      case '_$sST12makeIterator0B0QzyFTj':{
        // CryptoKit exposes its finalized digest as a Sequence of UInt8.
        // Optimized Swift iterates the array and current index directly.
        const meta=this.x(0)
        if(this.typesByAddress.get(meta)?.name!=='SHA256Digest')break
        const count=this.sizeOf(meta)
        if(name.includes('underestimatedCount'))return this.ret(count)
        const buffer=this.alloc(32+count)
        this.put(buffer,this.frameworkType('Array<UInt8>'),3,count,count*2+1)
        this.copy(buffer+32,this.x(20),count)
        return this.put(this.x(8),buffer,0)
      }
      case '_$s10Foundation4DataV8IteratorVMa':
        return this.ret(this.dataIterator??=this.frameworkType('Data.Iterator',0,32),0)
      case '_$s10Foundation4DataV8IteratorV_2atAeC_SitcfC':
        return this.put(this.x(8),this.reg(0),this.reg(1),this.reg(2))
      case '_$s10Foundation4DataV8IteratorV4nexts5UInt8VSgyF':return this.ret(this.nextDataByte()??256)
      case '_$sSt4next7ElementQzSgyFTj':{
        if(this.x(0)!==this.dataIterator)break
        const output=this.x(8),byte=this.nextDataByte()
        if(byte!==undefined)this.put8(output,byte)
        return this.put8(output+1,+(byte===undefined))
      }
      case '_$s10Foundation4DataV15_RepresentationO15replaceSubrange_4with5countySnySiG_SVSgSitF':{
        const dest=this.x(20),a=this.word(dest),b=this.word(dest+8),bytes=this.data(a,b)
        const origin=b>>62n===1n?Number(a&0xffffffffn):0
        const start=this.x(0)-origin,end=this.x(1)-origin,count=this.x(3)
        if(start<0||end<start||end>bytes.length||count>0x1000000)throw new Error('Invalid Data replacement')
        const next=new Uint8Array(bytes.length-(end-start)+count)
        next.set(bytes.subarray(0,start))
        if(count&&this.x(2))next.set(this.read(this.x(2),count),start)
        next.set(bytes.subarray(end),start+count)
        return this.put(dest,...this.dataPair(next))
      }
      case '_$s10Foundation4DataV7subdata2inACSnySiG_tF':{
        const a=this.reg(2),b=this.reg(3),origin=b>>62n===1n?Number(a&0xffffffffn):0
        const start=this.x(0)-origin,end=this.x(1)-origin
        if(b>>62n===1n) {
          const storage=Number(b&dataMask),index=this.x(0)-this.ptr(storage+40)
          if(this.objects.get(storage)?.name!=='__DataStorage'||start<0||end<start||
            this.x(1)>Number(a>>32n)||index<0||index+end-start>this.ptr(storage+32))throw new Error('Data range out of bounds')
          return this.ret(...this.dataPair(this.read(this.ptr(storage+16)+index,end-start)))
        }
        const bytes=this.data(a,b)
        if(start<0||end<start||end>bytes.length)throw new Error('Data range out of bounds')
        return this.ret(...this.dataPair(bytes.subarray(start,end)))
      }
      case '_$s10Foundation4DataV15_RepresentationOyACSnySiGcig':{
        const a=this.reg(2),b=this.reg(3)
        const start=this.x(0),end=this.x(1),offset=b>>62n===1n?Number(a&0xffffffffn):0
        if(b>>62n===1n){
          if(start<offset||end<start||end>Number(a>>32n))throw new Error('Data slice out of range')
          return this.ret(BigInt(start)|(BigInt(end)<<32n),b)
        }
        const bytes=this.data(a,b)
        if(start<offset||end<start||end-offset>bytes.length)throw new Error('Data slice out of range')
        return this.ret(...this.dataPair(bytes.slice(start,end)))
      }
      case '_$s10Foundation4DataV6appendyyACF':
      case '_$s10Foundation4DataV15_RepresentationO6append10contentsOfySW_tF':{
        const dest=this.x(20),a=this.word(dest),b=this.word(dest+8)
        const chunk=name.includes('6appendyyACF')?this.data():null
        const length=chunk?.length??(this.x(1)-this.x(0)),storage=Number(b&dataMask)
        if(b>>62n===1n&&this.objects.get(storage)?.name==='__DataStorage') {
          const offset=Number(a>>32n)-this.ptr(storage+40),end=offset+length
          // Append in place only beyond the last initialized byte. A
          // sibling slice may still reference the rest of the allocation.
          if(offset===this.ptr(storage+32) && length>=0 && end<=this.ptr(storage+24)) {
            if(chunk)this.write(this.ptr(storage+16)+offset,chunk)
            else this.copy(this.ptr(storage+16)+offset,this.x(0),length)
            this.put(storage+32,end)
            return this.put(dest,a+(BigInt(length)<<32n))
          }
        }
        const bytes=this.data(a,b),extra=chunk||this.read(this.x(0),length)
        const next=new Uint8Array(bytes.length+extra.length)
        next.set(bytes);next.set(extra,bytes.length)
        // Repeated small callbacks must take linear total space. Grow
        // geometrically, leaving uninitialized capacity out of the length.
        const capacity=Math.max(64,next.length,Math.min(0x1000000,bytes.length*2))
        return this.put(dest,...this.dataPair(next,capacity))
      }
      case '_$s10Foundation13__DataStorageC6lengthACSi_tcfc':
      case '_$s10Foundation13__DataStorageC8capacityACSi_tcfc':
      case '_$s10Foundation13__DataStorageC5bytes6length4copy11deallocator6offsetACSvSg_SiSbySv_SitcSgSitcfc':
      case '_$s10Foundation13__DataStorageC5bytes6lengthACSVSg_Sitcfc':{
        const from=name.includes('5bytes'),length=this.x(from?1:0)
        const dest=this.x(20),base=this.alloc(length||1),offset=name.includes('6offset')?this.x(5):0
        if(from && this.x(0))this.copy(base,this.x(0),length)
        const count=name.includes('8capacity')?0:length
        this.objects.set(dest,{name:'__DataStorage',value:this.read(base,count)})
        this.put(dest+16,base,length,count,offset)
        return this.ret(dest)
      }
      case '_$s10Foundation13__DataStorageC12_deallocatorySv_SitcSgvg':return this.ret(0,0)
      case '_$s10Foundation13__DataStorageC6_bytesSvSgvg':return this.ret(this.ptr(this.x(20)+16))
      case '_$s10Foundation13__DataStorageC7_lengthSivg':return this.ret(this.ptr(this.x(20)+32))
      case '_$s10Foundation13__DataStorageC7_offsetSivg':return this.ret(this.ptr(this.x(20)+40))
      case '_$sSe4fromxs7Decoder_p_tKcfCTj':{
        const {input,snake}=this.objects.get(this.ptr(this.x(0))).value
        return this.decode(input,this.x(1),this.x(2),this.x(8),snake)
      }
      case '_$s10Foundation11JSONDecoderC6decode_4fromxxm_AA4DataVtKSeRzlFTj':{
        let json
        try{json=JSON.parse(new TextDecoder().decode(this.data(this.reg(1),this.reg(2))))}
        catch{return this.decodingError()}
        return this.decode(json,this.x(0),this.x(4),this.x(8),this.objects.get(this.x(20))?.snake)
      }
      case '_$ss7DecoderP9container7keyedBys22KeyedDecodingContainerVyqd__Gqd__m_tKs9CodingKeyRd__lFTj':{
        const {input,snake}=this.objects.get(this.ptr(this.x(20))).value
        return this.decodingContainer(input,snake,this.x(0))
      }
      case '_$s10Foundation11JSONEncoderC6encodeyAA4DataVxKSERzlFTj':{
        const value=this.encodable(this.x(0),this.x(1),this.x(2))
        return this.ret(...this.dataPair(encoder.encode(JSON.stringify(value))))
      }
      case '_$ss7EncoderP9container7keyedBys22KeyedEncodingContainerVyqd__Gqd__m_ts9CodingKeyRd__lFTj':{
        const output=this.objects.get(this.ptr(this.x(20)))?.value
        return this.encodingContainer(output,this.x(0))
      }
      case '_$s10Foundation4DataV19_bridgeToObjectiveCSo6NSDataCyF':return this.ret(this.object('NSData',this.data()))
      case '_$s10Foundation4DataV36_unconditionallyBridgeFromObjectiveCyACSo6NSDataCSgFZ':
        return this.ret(...this.dataPair(this.objects.get(this.x(0))?.value||new Uint8Array()))
      case '_$s10Foundation4DataV5countSivg':return this.ret(this.data().length)
    }
    return super.dispatch(name)
  }
}
