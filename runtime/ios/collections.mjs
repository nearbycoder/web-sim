import { TaskGroups } from './task-groups.mjs'

const erasedKey=/^SDy(?:\[AnyHashable\]|s11AnyHashableV)(.+)G$/
const objectKey=/^SDy\[(?:NS)?HTTPCookiePropertyKey\](.+)G$/
const dictionaryKey=type=>erasedKey.test(type)?'AnyHashable':objectKey.test(type)?'NSString':'SS'
const dictionaryMember=type=>type==='SDyS2SG'?'SS':
  type.startsWith('SDySS')&&type.endsWith('G')?type.slice(5,-1):
    type.match(erasedKey)?.[1]||type.match(objectKey)?.[1]

// Swift native collections have an inline occupancy bitmap followed by
// separate buffers for keys and values. Keep them accessible to guest loops.
export class Collections extends TaskGroups {
  dictionaryKeyType(meta) {
    const type=this.typeAt?.(meta)?.name||this.describe(meta)
    if(type==='SS'||type==='AnyHashable')return type
    if(['CFString','Key','AttributeName','HTTPCookiePropertyKey','NSHTTPCookiePropertyKey'].includes(type))return 'NSString'
  }
  bridgeDictionary(value,member='yp',keyType='SS') {
    if(!value||typeof value!=='object'||Array.isArray(value)||ArrayBuffer.isView(value))return 0
    const nested=dictionaryMember(member)
    if(member!=='SS'&&member!=='yp'&&!nested)return 0
    const entries=Object.entries(value)
    if(!entries.length)return this.emptyDict
    if(entries.length>8192)throw new Error('Dictionary item limit reached')
    const scale=Math.max(1,Math.ceil(Math.log2(entries.length*1.5)))
    const buckets=2**scale
    const dict=this.alloc(64+Math.ceil(buckets/64)*8)
    // Swift stores a nested Dictionary in one word, a String in two,
    // and an Any existential in four. Preserve those widths at every level.
    const width=nested?8:member==='SS'?16:32
    const keyWidth=keyType==='AnyHashable'?40:keyType==='NSString'?8:16
    const keys=this.alloc(buckets*keyWidth),values=this.alloc(buckets*width)
    this.put(dict,this.symbol('_$ss18_DictionaryStorageCN'),3,entries.length,Math.trunc(buckets*.75),scale,0,keys,values)
    for(const [key,item] of entries) {
      let slot=Number(this.hash(0,key)&BigInt(buckets-1))
      while(this.byte(dict+64+(slot>>3))&(1<<(slot%8)))slot=(slot+1)%buckets
      const bitmap=dict+64+(slot>>3)
      this.put8(bitmap,this.byte(bitmap)|(1<<(slot%8)))
      const keySlot=keys+slot*keyWidth
      if(keyType==='AnyHashable') {
        // A hashable key adds a witness word to the inline existential.
        // Guest code copies the whole 40-byte key before a dynamic cast.
        this.bridgeAny(keySlot,key)
        this.put(keySlot+32,this.symbol('_$sSSSHsWP'))
      } else if(keyType==='NSString')this.put(keySlot,this.object('NSString',key))
      else this.put(keySlot,...this.pair(key))
      const dest=values+slot*width
      if(nested) {
        const dict=this.bridgeDictionary(item,nested,dictionaryKey(member))
        if(!dict)return 0
        this.put(dest,dict)
      }else if(member==='SS'){
        if(typeof item!=='string')return 0
        this.put(dest,...this.pair(item))
      }else this.bridgeAny(dest,item)
    }
    return dict
  }
  bridgeAny(dest,value) {
    if(value instanceof Date) {
      this.put(dest,0,0,0,this.frameworkType('Date'))
      return this.write(dest,new Uint8Array(new Float64Array([value.getTime()/1000-978307200]).buffer))
    }
    if(typeof value==='string')return this.put(dest,...this.pair(value),0,this.frameworkType('SS'))
    if(typeof value==='boolean')return this.put(dest,+value,0,0,this.frameworkType('Sb'))
    if(Number.isSafeInteger(value))return this.put(dest,value,0,0,this.frameworkType('Si'))
    const addr=this.object(value==null?'NSNull':Array.isArray(value)?'NSArray':typeof value==='number'?'NSNumber':'NSDictionary',value)
    this.put(dest,addr,0,0,this.ptr(addr))
  }
  anyValue(p,meta=this.ptr(p+24)) {
    const type=this.describe(meta)
    if(type==='Data')return this.data(this.word(p),this.word(p+8))
    if(type==='Date')return new Date(Math.round((this.view(p,8).getFloat64(0,true)+978307200)*1000))
    if(type==='SS'||type==='String')return this.strAt(p)
    if(type==='Si'||type==='Int')return Number(BigInt.asIntN(64,this.word(p)))
    if(type==='Sb'||type==='Bool')return !!this.byte(p)
    if(type==='Sd'||type==='Double'||type==='CGFloat')return this.view(p,8).getFloat64(0,true)
    if(type.startsWith('SDy')||type.startsWith('Say'))return this.collection(this.ptr(p),type)
    return this.objects.get(this.ptr(p))?.value
  }
  collection(p,type) {
    if(!p)return
    const array=type.startsWith('Say')
    const valueType=array?type.slice(3,-1):dictionaryMember(type)||type.slice(5,-1)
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
    return this.dictionary(p,width,read,dictionaryKey(type))
  }
  dictionary(p,width=32,read=pos=>this.anyValue(pos),keyType='SS') {
    const output=Object.create(null)
    const count=this.ptr(p+16)
    if(!count)return output
    const slots=2**this.byte(p+32)
    if(slots>65536||count>slots)throw new Error('Bad dictionary storage')
    const keys=this.ptr(p+48),values=this.ptr(p+56)
    for(let i=0;i<slots;i++) {
      if(!(this.byte(p+64+(i>>3))&(1<<(i%8))))continue
      const key=keyType==='AnyHashable'?this.anyValue(keys+i*40):
        keyType==='SS'?this.strAt(keys+i*16):this.objects.get(this.ptr(keys+i*8))?.value
      if(typeof key!=='string')continue
      output[key]=read(values+i*width)
    }
    return output
  }
  cast() {
    const dest=this.x(0),src=this.x(1),source=this.x(2),want=this.x(3)
    const spelling=meta=>{
      const key=this.typesByAddress.get(meta)?.typeref?.key
      return key?.startsWith('SDy')?key:this.describe(meta)
    }
    const to=spelling(want),sourceType=spelling(source)
    const obj=this.objects.get(this.ptr(src))
    // A native dictionary is one word. Only an erased source carries its
    // concrete type in the fourth word of an existential container.
    const from=dictionaryMember(sourceType)?source:this.ptr(src+24)
    const member=dictionaryMember(to)
    const value=obj?.value
    if(want===from)this.copy(dest,src,this.sizeOf(want))
    else if(member&&(obj?.name==='NSDictionary'||dictionaryMember(spelling(from)))) {
      const native=obj?.name!=='NSDictionary'
      const fields=native?this.collection(this.ptr(src),spelling(from)):value
      if(native&&(!fields||Object.keys(fields).length!==this.ptr(this.ptr(src)+16)))return this.ret(0)
      const result=this.bridgeDictionary(fields,member,dictionaryKey(to))
      if(!result)return this.ret(0)
      this.put(dest,result)
    } else if(to==='SS'&&typeof value==='string')this.put(dest,...this.pair(value))
    else if(to==='Si'&&Number.isSafeInteger(value))this.put(dest,value)
    else if(to==='Sb'&&typeof value==='boolean')this.put(dest,+value)
    else if((to==='SayypG'||to==='SaySSG')&&Array.isArray(value)) {
      const strings=to==='SaySSG'
      if(value.length>65536||strings&&value.some(v=>typeof v!=='string'))return this.ret(0)
      const array=this.alloc(32+value.length*(strings?16:32))
      this.put(array,want,3,value.length,value.length*2+1)
      if(strings)value.forEach((v,i)=>this.put(array+32+i*16,...this.pair(v)))
      else value.forEach((v,i)=>this.bridgeAny(array+32+i*32,v))
      this.put(dest,array)
    } else if(obj && obj.name===this.objName(want))this.put(dest,this.ptr(src))
    else return this.ret(0)
    return this.ret(1)
  }
  dispatch(name) {
    switch(name) {
      case '_$sSY8rawValue03RawB0QzvgTj':{
        // Imported typed NSString constants have a Swift String rawValue.
        const meta=this.x(0),table=this.x(1),out=this.x(8),self=this.x(20)
        if(this.dictionaryKeyType(meta)==='NSString') {
          const key=this.objects.get(this.ptr(self))
          if(key?.name==='NSString')return this.put(out,...this.pair(key.value))
        }
        const getter=table&&this.tables.get(this.ptr(table))?.requirements.get('_$sSY8rawValue03RawB0QzvgTq')
        if(getter)return this.call(getter,{0:meta,1:table,8:out,20:self,21:0})
        break
      }
      case '_$sSSySSxcSTRzSJ7ElementRtzlufC':{
        const source=this.x(0),array=this.ptr(source),count=this.ptr(array+16)
        const type=this.typesByAddress.get(this.x(1))?.typeref?.key??this.describe(this.x(1))
        const slice=/^\[ArraySlice\]y(SJ|\[Character\])G$/.test(type)
        if(!slice&&!/^Say(SJ|\[Character\])G$/.test(type))
          throw new Error('Unsupported Character sequence')
        const start=slice?this.ptr(source+16):0,end=slice?Number(this.word(source+24)>>1n):count
        if(end<start||end>count||end-start>1048576)throw new Error('Invalid Character sequence bounds')
        const base=slice?this.ptr(source+8):array+32
        const result=[]
        for(let i=start;i<end;i++)result.push(this.strAt(base+i*16))
        return this.ret(...this.pair(result.join('')))
      }
      case '_$ss10_HashTableV11startBucketAB0D0Vvg':{
        const bitmap=this.x(0),mask=this.x(1)
        if(mask>1048575)throw new Error('Oversize hash table')
        for(let slot=0;slot<=mask;slot++){
          if(this.byte(bitmap+(slot>>3))&(1<<(slot&7)))return this.ret(slot)
        }
        return this.ret(mask+1)
      }
      case '_$ss10_HashTableV8nextHole9atOrAfterAB6BucketVAF_tF':{
        const bitmap=this.x(1),mask=this.x(2)
        if(mask>1048575)throw new Error('Oversize hash table')
        for(let slot=this.x(0),i=0;i<=mask;i++,slot=(slot+1)&mask){
          if(!(this.byte(bitmap+(slot>>3))&(1<<(slot&7))))return this.ret(slot)
        }
        throw new Error('Hash table has no free slot')
      }
      case '_$ss10_HashTableV12previousHole6beforeAB6BucketVAF_tF':{
        const bitmap=this.x(1),mask=this.x(2)
        if(mask>1048575)throw new Error('Oversize hash table')
        for(let slot=this.x(0),i=0;i<=mask;i++){
          slot=(slot-1)&mask
          if(!(this.byte(bitmap+(slot>>3))&(1<<(slot&7))))return this.ret(slot)
        }
        throw new Error('Hash table has no free slot')
      }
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
