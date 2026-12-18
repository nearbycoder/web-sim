// Swift passes a NUL-terminated string, an output Double and receives the
// first unparsed byte. The caller decides if a partial parse is acceptable.
export function parseDouble(guest,source,dest) {
  const match=guest.string(source).match(/^[\t-\r ]*([+-]?)(inf(?:inity)?|nan(?:\(\w*\))?|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/i)
  if(!match)return 0
  const magnitude=/^inf/i.test(match[2])?Infinity:Number(match[2])
  const value=match[1]==='-'?-magnitude:magnitude
  guest.write(dest,new Uint8Array(new Float64Array([value]).buffer))
  return source+match[0].length
}

// String(format:) receives an array of Swift CVarArg existentials. Each
// element has three payload words, type metadata and a witness pointer.
// Read typed scalars directly in the guest, never a host printf argument.
export function formattedString(guest,format,args) {
  const count=guest.ptr(args+16)
  if(count>1024||format.length>65536)throw new Error('Formatting input exceeds limit')
  let index=0,total=0
  return format.replace(/%%|%(?:(\d{1,4})\$)?([-+ 0]{0,4})(\d{0,5})(?:\.(\d{1,3}))?(hh|ll|[hlz])?([diuoxXfFeE@])|%/g,
    (match,position,flags,width,precision,length,kind)=>{
      if(match==='%%')return '%'
      if(match==='%')throw new Error('Unsupported format conversion')
      const i=position===undefined?index++:Number(position)-1
      if(i<0||i>=count||Number(width)>4096||Number(precision)>100)
        throw new Error('Invalid format argument')
      const p=args+32+i*40,type=guest.typesByAddress.get(guest.ptr(p+24))?.name
      let value,sign=''
      if(kind==='@') {
        if(type==='String'||type==='SS')value=guest.strAt(p)
        else {
          const object=guest.objects.get(guest.ptr(p))
          if(!object||!['string','boolean','number'].includes(typeof object.value))
            throw new Error('Unsupported object format')
          value=String(object.value)
        }
      }else if(/[fFeE]/.test(kind)) {
        const number=type==='Float'||type==='Sf'?guest.view(p,4).getFloat32(0,true):guest.view(p,8).getFloat64(0,true)
        const abs=Math.abs(number),digits=Number(precision??6)
        if(Number.isNaN(number))value='nan'
        else if(!Number.isFinite(number))value='inf'
        else if(kind.toLowerCase()==='e')value=abs.toExponential(digits).replace(/e([+-])(\d)$/,(_,sign,digit)=>'e'+sign+'0'+digit)
        else value=abs.toFixed(digits)
        if(kind===kind.toUpperCase())value=value.toUpperCase()
        sign=number<0||Object.is(number,-0)?'-':flags.includes('+')?'+':flags.includes(' ')?' ':''
      }else {
        const signed=kind==='d'||kind==='i',bits=length==='hh'?8:length==='h'?16:length?64:32
        const number=(signed?BigInt.asIntN:BigInt.asUintN)(bits,guest.word(p))
        sign=number<0n?'-':signed&&flags.includes('+')?'+':signed&&flags.includes(' ')?' ':''
        const base=kind==='o'?8:kind.toLowerCase()==='x'?16:10
        value=(number<0n?-number:number).toString(base).padStart(Number(precision||0),'0')
        if(kind==='X')value=value.toUpperCase()
      }
      total+=Math.max(value.length+sign.length,Number(width))
      if(total>1048576)throw new Error('Formatted string exceeds limit')
      if(flags.includes('-'))return (sign+value).padEnd(Number(width))
      return flags.includes('0')?sign+value.padStart(Number(width)-sign.length,'0'):(sign+value).padStart(Number(width))
    })
}
