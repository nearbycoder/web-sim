import makeNumbersCore from '../wasm/ios-numbers-core.mjs'

// Keep native text codecs, Intl and full-width numeric conversions at the host boundary.
// Pure numeric boxing, rounding, decimal parsing and formatting live in Blood.
const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{ignoreBOM:true})
const core=makeNumbersCore({})

function u64(value) {
  if (typeof value === 'bigint') return BigInt.asUintN(64, value)
  return BigInt.asUintN(64, BigInt(Math.trunc(Number(value) || 0)))
}

export function roundDecimal(value, places = 0, mode = 6) {
  return core.round_places(Number(value), places, mode)
}

export function formatFixed(value, places = 0) {
  return core.format_fixed(Number(value), places)
}

export function formatOrdinal(value) {
  return core.format_ordinal(Number(value))
}

export function formatGrouped(value, separator = ',', groupSize = 3) {
  const sep = typeof separator === 'string' ? separator.charCodeAt(0) : Number(separator)
  return core.format_grouped(u64(value), groupSize, Number.isFinite(sep) ? sep : 44)
}

export function formatHex(value, upper = false) {
  return core.format_hex(u64(value), !!upper)
}

export function formatScientific(value, places = 6) {
  return core.format_scientific(Number(value), places)
}

export function parseNumberText(text) {
  const bytes = encoder.encode(String(text ?? ''))
  return core.valid_f64_decimal(bytes) ? core.parse_f64_decimal(bytes) : null
}

export function numberHost(g,pin,get) {
  return {
    format_utf8:(i,start,end)=>{
      const text=get(i),{read,written}=encoder.encodeInto(text,g.foundation.bytes.subarray(start,end))
      if(read!==text.length)throw new Error('Formatted string exceeds limit')
      return written
    },
    format_result:(start,n)=>pin(decoder.decode(g.foundation.bytes.subarray(start,start+n))),
    parse_text_at:p=>{
      const text=g.string(p)
      if(g.foundation?.parse_double)return g.foundation.parse_double(text)
      const bytes=encoder.encode(text)
      return core.valid_f64_decimal(bytes)?core.parse_f64_decimal(bytes):0
    },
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
    integer_bits:i=>{
      const value=get(i)
      if(typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=Number.MAX_SAFE_INTEGER)
        return BigInt(core.u64_from_f64(value))
      return BigInt.asUintN(64,BigInt(Math.trunc(value)))
    },
  }
}

export function parseDouble(g,source,dest) {
  if(g.foundation?.parse_number)return g.foundation.parse_number(source,dest)
  const text=g.string(source),bytes=encoder.encode(text)
  if(!core.valid_f64_decimal(bytes))return 0
  const value=core.parse_f64_decimal(bytes)
  g.write(dest,new Uint8Array(new Float64Array([value]).buffer))
  return source+text.length
}
export function formattedString(g,format,args) {return g.foundation.value('formatted_argument',{format},args)}
export function doubleDescription(g) {return g.foundation.value('describe_numeric')}
export function numberMessage(g,obj,name,selector) {return g.foundation.run('number_message',obj,name,selector)}
