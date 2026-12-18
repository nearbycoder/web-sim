import { Swift } from './swift.mjs'

// Swift native collections have an inline occupancy bitmap followed by
// separate buffers for keys and values. Keep them accessible to guest loops.
export class Collections extends Swift {
  bridgeDictionary(value,strings=false) {
    const entries=Object.entries(value||{})
    if(!entries.length)return this.emptyDict
    if(entries.length>8192)throw new Error('Dictionary item limit reached')
    const scale=Math.max(1,Math.ceil(Math.log2(entries.length*1.5)))
    const buckets=2**scale
    const dict=this.alloc(64+Math.ceil(buckets/64)*8)
    const keys=this.alloc(buckets*16),values=this.alloc(buckets*(strings?16:32))
    this.put(dict,this.symbol('_$ss18_DictionaryStorageCN'),3,entries.length,Math.trunc(buckets*.75),scale,0,keys,values)
    for(const [key,item] of entries) {
      let slot=Number(this.hash(0,key)&BigInt(buckets-1))
      while(this.byte(dict+64+(slot>>3))&(1<<(slot%8)))slot=(slot+1)%buckets
      const bitmap=dict+64+(slot>>3)
      this.put8(bitmap,this.byte(bitmap)|(1<<(slot%8)))
      this.put(keys+slot*16,...this.pair(key))
      if(strings)this.put(values+slot*16,...this.pair(String(item)))
      else this.bridgeAny(values+slot*32,item)
    }
    return dict
  }
  bridgeAny(dest,value) {
    if(typeof value==='string')return this.put(dest,...this.pair(value),0,this.frameworkType('SS'))
    if(typeof value==='boolean')return this.put(dest,+value,0,0,this.frameworkType('Sb'))
    if(Number.isSafeInteger(value))return this.put(dest,value,0,0,this.frameworkType('Si'))
    const addr=this.object(value==null?'NSNull':Array.isArray(value)?'NSArray':typeof value==='number'?'NSNumber':'NSDictionary',value)
    this.put(dest,addr,0,0,this.ptr(addr))
  }
  anyValue(p) {
    const meta=this.ptr(p+24)
    const type=this.describe(meta)
    if(type==='Data')return this.data(this.word(p),this.word(p+8))
    if(type==='SS'||type==='String')return this.strAt(p)
    if(type==='Si'||type==='Int')return Number(BigInt.asIntN(64,this.word(p)))
    if(type==='Sb'||type==='Bool')return !!this.byte(p)
    if(type==='Sd'||type==='Double')return this.view(p,8).getFloat64(0,true)
    if(type.startsWith('SDy')||type.startsWith('Say'))return this.collection(this.ptr(p),type)
    return this.objects.get(this.ptr(p))?.value
  }
  collection(p,type) {
    if(!p)return
    const array=type.startsWith('Say')
    let valueType=type==='SDyS2SG'?'SS':type.slice(array?3:5,-1)
    const width=valueType==='yp'?32:valueType==='SS'?16:8
    const read=pos=>{
      if(valueType==='yp')return this.anyValue(pos)
      if(valueType==='SS')return this.strAt(pos)
      if(valueType==='Si')return Number(BigInt.asIntN(64,this.word(pos)))
      if(valueType.startsWith('SDy')||valueType.startsWith('Say'))return this.collection(this.ptr(pos),valueType)
      return this.objects.get(this.ptr(pos))?.value
    }
    if(array) {
      const count=this.ptr(p+16)
      if(count>65536)throw new Error('Array exceeds bridge limit')
      return Array.from({length:count},(_,i)=>read(p+32+i*width))
    }
    return this.dictionary(p,width,read)
  }
  dictionary(p,width=32,read=pos=>this.anyValue(pos)) {
    const output=Object.create(null)
    const count=this.ptr(p+16)
    if(!count)return output
    const slots=2**this.byte(p+32)
    if(slots>65536||count>slots)throw new Error('Bad dictionary storage')
    const keys=this.ptr(p+48),values=this.ptr(p+56)
    for(let i=0;i<slots;i++) {
      if(!(this.byte(p+64+(i>>3))&(1<<(i%8))))continue
      const key=this.strAt(keys+i*16)
      output[key]=read(values+i*width)
    }
    return output
  }
  cast() {
    const dest=this.x(0),src=this.x(1),want=this.x(3),to=this.describe(want)
    const obj=this.objects.get(this.ptr(src))
    const from=this.ptr(src+24),value=obj?.value
    if(to==='SDySSypG'||to==='SDyS2SG'||to==='SDySSSSG') {
      if(obj?.name!=='NSDictionary')return this.ret(0)
      this.put(dest,this.bridgeDictionary(value,to!=='SDySSypG'))
    } else if(want===from) this.copy(dest,src,this.sizeOf(want))
    else if(to==='SS'&&typeof value==='string')this.put(dest,...this.pair(value))
    else if(to==='Si'&&Number.isSafeInteger(value))this.put(dest,value)
    else if(to==='Sb'&&typeof value==='boolean')this.put(dest,+value)
    else if(to==='SayypG'&&Array.isArray(value)) {
      const array=this.alloc(32+value.length*32)
      this.put(array,want,3,value.length,value.length*2+1)
      value.forEach((v,i)=>this.bridgeAny(array+32+i*32,v))
      this.put(dest,array)
    } else if(obj && obj.name===this.objName(want))this.put(dest,this.ptr(src))
    else return this.ret(0)
    return this.ret(1)
  }
  dispatch(name) {
    switch(name) {
      case '_swift_dynamicCast':return this.cast()
      case '_swift_dynamicCastObjCClass':case '_swift_dynamicCastClass':case '_swift_dynamicCastUnknownClass':{
        const p=this.x(0)
        if(!p)return this.ret(0)
        const cls=this.ptr(p),want=this.x(1)
        const match=cls===want || this.objName(want)==='NSObject' || this.objName(want)==='NSURLResponse'&&this.objName(cls)==='NSHTTPURLResponse'
        return this.ret(match?p:0)
      }
    }
    return super.dispatch(name)
  }
}
