// Keep native text codecs, Intl and full-width numeric conversions at the host boundary.
const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{ignoreBOM:true})
export function numberHost(g,pin,get) {
  return {
    format_utf8:(i,start,end)=>{
      const text=get(i),{read,written}=encoder.encodeInto(text,g.foundation.bytes.subarray(start,end))
      if(read!==text.length)throw new Error('Formatted string exceeds limit')
      return written
    },
    format_result:(start,n)=>pin(decoder.decode(g.foundation.bytes.subarray(start,start+n))),
    parse_text_at:p=>g.foundation.parse_double(g.string(p)),
    intl_number_locale:i=>{
      const tag=get(i)
      try {return pin(Intl.NumberFormat.supportedLocalesOf([tag])[0]||tag)}
      catch {return 0}
    },
    intl_number:(locale,opts,value,parts)=>{
      const nf=new Intl.NumberFormat(get(locale),get(opts))
      return pin(parts?nf.formatToParts(get(value)):nf.format(get(value)))
    },
    real_divide:(a,b)=>pin(get(a)/get(b)),
    real_remainder:(a,n)=>pin(get(a)%n),
    // Preserve all 64 bits when displaying exact counts or unboxing integers.
    signed_word:i=>pin(BigInt.asIntN(64,g.foundation.cells[i])),
    integer_bits:i=>BigInt.asUintN(64,BigInt(Math.trunc(get(i)))),
  }
}

export function parseDouble(g,source,dest) {return g.foundation.parse_number(source,dest)}
export function formattedString(g,format,args) {return g.foundation.value('formatted_argument',{format},args)}
export function doubleDescription(g) {return g.foundation.value('describe_numeric')}
export function numberMessage(g,obj,name,selector) {return g.foundation.run('number_message',obj,name,selector)}
