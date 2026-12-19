// Keep native text codecs and full-width CPU registers at the host boundary.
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
  }
}

export function parseDouble(g,source,dest) {return g.foundation.parse_number(source,dest)}
export function formattedString(g,format,args) {return g.foundation.value('formatted_argument',{format},args)}
export function doubleDescription(g) {return g.foundation.value('describe_numeric')}
