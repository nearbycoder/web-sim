// Swift puts one separator after a tuple's first member. Remaining members
// follow each other directly. The decimal prefix on a label is its byte
// length, so a label can itself contain an underscore or a type abbreviation.
function members(key,parts) {
  if(!key.endsWith('t')||!key.includes('_'))return
  // Swift's AA names the first nominal substitution. Array equality can
  // copy both elements into this tuple before comparing either of them.
  if(parts.length===1&&key==='['+parts[0].name+']_AAt') {
    const field={start:0,size:5,ref:parts[0],label:''}
    return [field,field]
  }
  const result=[]
  let at=0,part=0,delta=0
  const end=key.length-1
  const token=/\[(\w+)\]|S[bidfuJSs]|S[ahD]y|S2S|yp|yXl|G/y
  for(;;) {
    const start=at+delta
    let depth=0,ref
    do {
      token.lastIndex=at
      const match=token.exec(key)
      if(!match)return
      at=token.lastIndex
      const word=match[0]
      if(match[1]) {
        const nominal=parts[part++]
        if(!nominal||nominal.name!==match[1])return
        // typeName expands each five-byte symbolic reference to [Name].
        delta+=5-word.length
        if(!depth)ref=nominal
      }else if(word==='G') {
        if(!depth)return
        depth--
      }else if(word.endsWith('y'))depth++
      else if(word==='S2S'&&!depth)return
      if(key.startsWith('Sg',at))at+=2
    }while(depth)
    const size=at+delta-start
    let label=''
    if(/[1-9]/.test(key[at])) {
      const length=key.slice(at).match(/^\d+/)[0]
      at+=length.length
      label=key.slice(at,at+Number(length))
      if(label.length!==Number(length)||!/^\w+$/.test(label))return
      at+=label.length
    }
    result.push({start,size,ref,label})
    if(result.length===1&&key[at++]!=='_')return
    if(at===end)break
    // The metadata allocation reserves up to 64 element/offset pairs.
    if(at>end||result.length>=64)return
  }
  if(result.length>1&&part===parts.length)return result
}

export function tupleMetadata(guest,p,key,parts,sizes) {
  const optional=key.endsWith('tSg')
  const tupleKey=optional?key.slice(0,-2):key
  const fields=members(tupleKey,parts)
  if(!fields)return
  // Leave generic view-builder substitutions to their framework adapter.
  for(const {ref} of fields)if(ref) {
    const type=guest.descriptors.get(ref.ref)
    if(type?type.flags&0x80:!Object.hasOwn(sizes,ref.name))return
  }
  const items=fields.map(({start,size})=>guest.lookup(p+start,size))
  const layout=guest.oil.layout(items.map(meta=>({
    size:guest.sizeOf(meta),mask:guest.byte(guest.ptr(meta-8)+80),
  })),false)
  const meta=guest.frameworkType('Tuple<'+tupleKey+'>',0,layout.size)
  const labels=fields.some(f=>f.label)?guest.cstring(fields.map(f=>f.label+' ').join('')):0
  guest.makeVWT(layout.size,guest.ptr(meta-8),layout.alignment)
  guest.put(meta,0x301,items.length,labels,...items.flatMap((m,i)=>[m,layout.offsets[i]]))
  guest.metadata.set(tupleKey,meta)
  if(!optional)return meta
  // A member with spare representations can encode nil without a new tag.
  const extra=items.some(m=>guest.u32(guest.ptr(m-8)+84)||['SS','Sb','String','Bool'].includes(guest.typesByAddress.get(m)?.name))
  return guest.frameworkType('Optional<'+tupleKey+'>',0,layout.size+Number(!extra))
}
