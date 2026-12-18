import { Collections } from './collections.mjs'

const encoder = new TextEncoder()
const dataMask = 0x3fffffffffffffffn

// Model the two words of Foundation.Data. Out-of-line slices keep their
// storage in this simulated process only. This also supports inline literals.
export class Codable extends Collections {
  dataPair(bytes) {
    if (bytes.length<=14) {
      const inline=new Uint8Array(16)
      inline.set(bytes)
      inline[14]=bytes.length
      return [...new BigUint64Array(inline.buffer)]
    }
    const storage=this.object('__DataStorage',bytes)
    const base=this.alloc(bytes.length)
    this.write(base,bytes)
    this.put(storage+16,base,bytes.length,bytes.length,0)
    return [BigInt(bytes.length)<<32n,BigInt(storage)|0x4000000000000000n]
  }
  data(a=this.reg(0),b=this.reg(1)) {
    if(!(b>>62n)) {
      const bytes=new Uint8Array(new BigUint64Array([a,b]).buffer)
      if(bytes[14]<=14)return bytes.slice(0,bytes[14])
    } else if(b>>62n===1n) {
      const bytes=this.objects.get(Number(b&dataMask))?.value
      if(bytes instanceof Uint8Array)return bytes.subarray(Number(a&0xffffffffn),Number(a>>32n))
    } else if(b>>62n===3n)return new Uint8Array()
    throw new Error('Unsupported Foundation.Data storage')
  }
  encodable(value,meta,witness) {
    const type=this.typeAt(meta)
    if(type?.name==='Date' || type?.name==='Sd')return this.view(value,8).getFloat64(0,true)
    if(type?.name==='SS')return this.strAt(value)
    if(type?.name==='Si')return Number(BigInt.asIntN(64,this.word(value)))
    if(type?.name==='Sb')return !!this.byte(value)
    if(type?.key.startsWith('Say')||type?.key.startsWith('SDy'))return this.collection(this.ptr(value),type.key)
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
  encodeKey(name) {
    const container=this.objects.get(this.ptr(this.x(20)))?.value
    const isString=name.includes('ySS'),optional=name.includes('IfPresent')
    const index=container?.keys.length===1?0:this.byte(this.x(isString||name.includes('SiSg')?2:1))
    const key=container?.keys[index]
    if(!key)throw new Error('Unsupported Swift coding key '+index)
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
    if(ref?.key.startsWith('Say')||type?.key.startsWith('Say')) {
      if(!Array.isArray(value))return this.decodingError()
      if(!value.length)return this.put(out,this.emptyArray)
      if(value.length>2048)throw new Error('Decoded array exceeds limit')
      const elem=this.descriptors.get(ref?.parts[0]?.ref)
      const wrapper=this.genericWrapper(elem,this.descriptors.get(ref?.parts[1]?.ref))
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
  decodeKey(name) {
    const container=this.objects.get(this.ptr(this.x(20)))?.value
    const generic=name.includes('qd__m')
    const source=this.x(generic?1:0)
    const key=container.stringKey ? this.strAt(source) : container.keys[container.keys.length===1?0:this.byte(source)]
    const value=container.input[key]
    if(name.includes('contains'))return this.ret(+Object.hasOwn(container.input,key))
    if(value==null&&!name.includes('IfPresent'))return this.decodingError()
    if(generic) {
      const meta=this.x(0)
      if(value==null)return this.write(this.x(8),new Uint8Array(this.sizeOf(meta)))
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
    if(name.startsWith('_$ss22KeyedDecodingContainerV')&&(name.includes('decode')||name.includes('contains')))return this.decodeKey(name)
    if(name.startsWith('_$ss22KeyedEncodingContainerV')&&name.includes('encode'))return this.encodeKey(name)
    switch(name) {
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
        const keyType=this.typeAt(this.x(0))
        const keys=this.fields(keyType).map(f=>f.name)
        if(!input||typeof input!=='object')return this.decodingError()
        const content=Object.create(null)
        for(const [key,value] of Object.entries(input))content[snake?key.replace(/_([a-z])/g,(_,c)=>c.toUpperCase()):key]=value
        const target={keys,input:content,snake,stringKey:keyType?.kind===17&&keys[0]==='stringValue'}
        return this.put(this.x(8),this.object('KeyedDecodingContainer',target))
      }
      case '_$s10Foundation11JSONEncoderC6encodeyAA4DataVxKSERzlFTj':{
        const value=this.encodable(this.x(0),this.x(1),this.x(2))
        return this.ret(...this.dataPair(encoder.encode(JSON.stringify(value))))
      }
      case '_$ss7EncoderP9container7keyedBys22KeyedEncodingContainerVyqd__Gqd__m_ts9CodingKeyRd__lFTj':{
        const output=this.objects.get(this.ptr(this.x(20)))?.value
        const keys=this.fields(this.typeAt(this.x(0))).map(f=>f.name)
        return this.put(this.x(8),this.object('KeyedEncodingContainer',{output,keys}))
      }
      case '_$s10Foundation4DataV19_bridgeToObjectiveCSo6NSDataCyF':return this.ret(this.object('NSData',this.data()))
      case '_$s10Foundation4DataV36_unconditionallyBridgeFromObjectiveCyACSo6NSDataCSgFZ':
        return this.ret(...this.dataPair(this.objects.get(this.x(0))?.value||new Uint8Array()))
      case '_$s10Foundation4DataV5countSivg':return this.ret(this.data().length)
    }
    return super.dispatch(name)
  }
}
