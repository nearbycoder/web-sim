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

// --- NSNumberFormatter, NSByteCountFormatter & Extended NSNumber ---

const LOCALE_CURRENCY={
  US:'USD',GB:'GBP',UK:'GBP',EU:'EUR',DE:'EUR',FR:'EUR',IT:'EUR',ES:'EUR',NL:'EUR',
  JP:'JPY',CN:'CNY',KR:'KRW',CA:'CAD',AU:'AUD',CH:'CHF',IN:'INR',BR:'BRL',MX:'MXN',
  SE:'SEK',NO:'NOK',DK:'DKK',PL:'PLN',RU:'RUB',TR:'TRY',ZA:'ZAR',SG:'SGD',HK:'HKD',
}

function normalizeLocaleTag(raw,fallback='en-US') {
  if(!raw||typeof raw!=='string')return fallback
  let tag=raw.replace(/_/g,'-')
  if(tag.toLowerCase()==='en-us-posix'||tag.toLowerCase()==='posix'||tag.toLowerCase()==='c')return 'en-US'
  try {return Intl.NumberFormat.supportedLocalesOf([tag])[0]||tag}
  catch {return fallback}
}

function defaultCurrencyForLocale(localeTag) {
  const parts=localeTag.split('-')
  const region=parts.find((p,i)=>i>0&&/^[A-Z]{2}$/i.test(p))?.toUpperCase()
  return (region&&LOCALE_CURRENCY[region])||'USD'
}

function formatOrdinal(n) {
  const rounded=Math.round(n),abs=Math.abs(rounded)
  const mod100=abs%100,mod10=abs%10
  const suffix=(mod100>=11&&mod100<=13)?'th':mod10===1?'st':mod10===2?'nd':mod10===3?'rd':'th'
  return String(rounded)+suffix
}

const ONES=['zero','one','two','three','four','five','six','seven','eight','nine','ten',
  'eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen']
const TENS=['','','twenty','thirty','forty','fifty','sixty','seventeen','eighty','ninety']
TENS[7]='seventy'
function spellInt(n) {
  if(n<0)return 'minus '+spellInt(-n)
  if(n<20)return ONES[n]
  if(n<100)return TENS[Math.floor(n/10)]+(n%10?'-'+ONES[n%10]:'')
  if(n<1000)return ONES[Math.floor(n/100)]+' hundred'+(n%100?' '+spellInt(n%100):'')
  if(n<1e6)return spellInt(Math.floor(n/1000))+' thousand'+(n%1000?' '+spellInt(n%1000):'')
  if(n<1e9)return spellInt(Math.floor(n/1e6))+' million'+(n%1e6?' '+spellInt(n%1e6):'')
  return String(n)
}

const ROUNDING_MODES=['ceil','floor','trunc','expand','halfEven','halfTrunc','halfExpand']

function formatNumberValue(num,cfg,defaultLocale) {
  if(typeof num!=='number'||!Number.isFinite(num))return String(num)
  const style=cfg.numberStyle??0
  const locale=normalizeLocaleTag(cfg.locale||defaultLocale,'en-US')
  let value=cfg.multiplier!==undefined&&cfg.multiplier!==null?num*cfg.multiplier:num

  if(style===6)return formatOrdinal(value)
  if(style===5&&Number.isInteger(value)&&Math.abs(value)<1e9)return spellInt(value)

  const opts={}
  if(style===1) {
    opts.style='decimal'
    opts.useGrouping=cfg.usesGroupingSeparator??true
    opts.maximumFractionDigits=cfg.maximumFractionDigits??3
  } else if(style===2) {
    opts.style='currency'
    opts.currency=cfg.currencyCode||defaultCurrencyForLocale(locale)
    opts.useGrouping=cfg.usesGroupingSeparator??true
  } else if(style===3) {
    opts.style='percent'
    opts.useGrouping=cfg.usesGroupingSeparator??true
    opts.maximumFractionDigits=cfg.maximumFractionDigits??0
  } else if(style===4) {
    opts.notation='scientific'
    opts.useGrouping=false
    if(cfg.maximumFractionDigits!==undefined)opts.maximumFractionDigits=cfg.maximumFractionDigits
  } else {
    opts.style='decimal'
    opts.useGrouping=cfg.usesGroupingSeparator??false
    opts.maximumFractionDigits=cfg.maximumFractionDigits??0
  }

  if(cfg.minimumFractionDigits!==undefined)opts.minimumFractionDigits=Math.max(0,Math.min(20,cfg.minimumFractionDigits))
  if(cfg.maximumFractionDigits!==undefined)opts.maximumFractionDigits=Math.max(0,Math.min(20,cfg.maximumFractionDigits))
  if(opts.minimumFractionDigits!==undefined&&opts.maximumFractionDigits!==undefined&&
      opts.minimumFractionDigits>opts.maximumFractionDigits) {
    opts.maximumFractionDigits=opts.minimumFractionDigits
  }
  if(cfg.minimumIntegerDigits!==undefined)opts.minimumIntegerDigits=Math.max(1,Math.min(21,cfg.minimumIntegerDigits))
  if(cfg.roundingMode!==undefined&&ROUNDING_MODES[cfg.roundingMode]) {
    opts.roundingMode=ROUNDING_MODES[cfg.roundingMode]
  }

  const nf=new Intl.NumberFormat(locale,opts)
  const parts=nf.formatToParts(value)
  let out=''
  for(const part of parts) {
    if(part.type==='group'&&cfg.groupingSeparator!==undefined)out+=cfg.groupingSeparator
    else if(part.type==='decimal'&&cfg.decimalSeparator!==undefined)out+=cfg.decimalSeparator
    else if(part.type==='currency'&&cfg.currencySymbol!==undefined)out+=cfg.currencySymbol
    else out+=part.value
  }
  if(value<0) {
    if(cfg.negativePrefix!==undefined)out=cfg.negativePrefix+out.replace(/^-|\u2212/,'')
    if(cfg.negativeSuffix!==undefined)out+=cfg.negativeSuffix
  } else {
    if(cfg.positivePrefix!==undefined)out=cfg.positivePrefix+out
    if(cfg.positiveSuffix!==undefined)out+=cfg.positiveSuffix
  }
  return out
}

function parseNumberString(input,cfg,defaultLocale) {
  if(typeof input!=='string')return null
  let s=input.trim()
  if(!s)return null
  const style=cfg.numberStyle??0
  const locale=normalizeLocaleTag(cfg.locale||defaultLocale,'en-US')
  const sampleParts=new Intl.NumberFormat(locale,{useGrouping:true}).formatToParts(1234.5)
  const decSep=cfg.decimalSeparator??sampleParts.find(p=>p.type==='decimal')?.value??'.'
  const grpSep=cfg.groupingSeparator??sampleParts.find(p=>p.type==='group')?.value??','
  if(cfg.positivePrefix&&s.startsWith(cfg.positivePrefix))s=s.slice(cfg.positivePrefix.length)
  if(cfg.positiveSuffix&&s.endsWith(cfg.positiveSuffix))s=s.slice(0,-cfg.positiveSuffix.length)
  let neg=false
  if(cfg.negativePrefix&&s.startsWith(cfg.negativePrefix)){neg=true;s=s.slice(cfg.negativePrefix.length)}
  if(cfg.negativeSuffix&&s.endsWith(cfg.negativeSuffix)){neg=true;s=s.slice(0,-cfg.negativeSuffix.length)}
  if(style===2) {
    const sym=cfg.currencySymbol||new Intl.NumberFormat(locale,{style:'currency',currency:cfg.currencyCode||defaultCurrencyForLocale(locale)})
      .formatToParts(1).find(p=>p.type==='currency')?.value||'$'
    s=s.replaceAll(sym,'').trim()
  }
  let isPercent=false
  if(style===3&&s.endsWith('%')){isPercent=true;s=s.slice(0,-1).trim()}
  s=s.replace(/\u2212/g,'-').replace(/\u00a0|\u202f/g,' ')
  if(grpSep)s=s.replaceAll(grpSep,'')
  if(decSep&&decSep!=='.')s=s.replaceAll(decSep,'.')
  s=s.replace(/\s+/g,'')
  if(!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s))return null
  let num=Number(s)
  if(!Number.isFinite(num))return null
  if(neg&&num>0)num=-num
  if(isPercent)num/=100
  if(cfg.multiplier&&cfg.multiplier!==0)num/=cfg.multiplier
  return num
}

// --- ByteCountFormatter ---

const BYTE_UNITS=['bytes','KB','MB','GB','TB','PB','EB']
const BYTE_UNIT_BITS=[1,2,4,8,16,32,64]

function formatByteCount(signedBigInt,cfg,locale) {
  const style=cfg.countStyle??0
  const allowedUnits=cfg.allowedUnits??0
  const allowsNonnumeric=cfg.allowsNonnumericFormatting??true
  const includesUnit=cfg.includesUnit??true
  const includesCount=cfg.includesCount??true
  const includesActual=cfg.includesActualByteCount??false
  const zeroPads=cfg.zeroPadsFractionDigits??false
  const loc=normalizeLocaleTag(locale,'en-US')

  if(signedBigInt===0n) {
    if(allowsNonnumeric&&includesCount&&includesUnit&&!allowedUnits)return 'Zero bytes'
    const unitIdx=allowedUnits?Math.max(0,BYTE_UNIT_BITS.findIndex(b=>(allowedUnits&b)!==0)):0
    const unitStr=BYTE_UNITS[unitIdx]
    if(!includesCount)return includesUnit?unitStr:''
    if(!includesUnit)return '0'
    return '0 '+unitStr
  }

  const neg=signedBigInt<0n
  const abs=neg?-signedBigInt:signedBigInt
  const base=BigInt(style===1||style===3?1024:1000)

  let unitIdx=0
  if(allowedUnits) {
    let best=0
    for(let i=0;i<BYTE_UNITS.length;i++) {
      if((allowedUnits&BYTE_UNIT_BITS[i])!==0) {
        best=i
        if(abs>=base**BigInt(i))unitIdx=i
      }
    }
    if((allowedUnits&BYTE_UNIT_BITS[unitIdx])===0)unitIdx=best
  } else {
    for(let i=1;i<BYTE_UNITS.length;i++) {
      if(abs>=base**BigInt(i))unitIdx=i
      else break
    }
  }

  const divisor=base**BigInt(unitIdx)
  const whole=Number(signedBigInt/divisor)
  const rem=Number(signedBigInt%divisor)/Number(divisor)
  const val=whole+rem
  const maxFrac=Math.min(2,Math.max(0,unitIdx-1))
  const nfOpts={maximumFractionDigits:maxFrac}
  if(zeroPads&&maxFrac>0)nfOpts.minimumFractionDigits=maxFrac
  const numStr=new Intl.NumberFormat(loc,nfOpts).format(val)
  const unitStr=(unitIdx===0&&abs===1n)?'byte':BYTE_UNITS[unitIdx]
  let out=''
  if(includesCount&&includesUnit)out=numStr+' '+unitStr
  else if(includesCount)out=numStr
  else if(includesUnit)out=unitStr
  if(includesActual&&unitIdx>0) {
    const actual=new Intl.NumberFormat(loc).format(signedBigInt)
    out+=` (${actual} bytes)`
  }
  return out
}

function ensureConfig(g,obj,defaults) {
  const rec=g.objects.get(obj)
  if(!rec)return defaults
  if(!rec.value||typeof rec.value!=='object')rec.value={...defaults}
  return rec.value
}

export function numberMessage(g,obj,name,selector) {
  // --- NSNumberFormatter ---
  if(name==='NSNumberFormatter') {
    if(selector==='init') {
      const rec=g.objects.get(obj)
      if(rec)rec.value={numberStyle:0}
      g.ret(obj)
      return true
    }
    if(selector==='localizedStringFromNumber:numberStyle:') {
      const num=g.objects.get(g.x(2))?.value
      const style=g.x(3)
      const text=typeof num==='number'?formatNumberValue(num,{numberStyle:style},g.options.locale):''
      g.ret(g.object('NSString',text))
      return true
    }
    const cfg=ensureConfig(g,obj,{numberStyle:0})
    switch(selector) {
      case 'numberStyle': g.ret(cfg.numberStyle??0); return true
      case 'setNumberStyle:': cfg.numberStyle=g.x(2); return true
      case 'locale': g.ret(g.object('NSLocale',cfg.locale||g.options.locale||'en-US')); return true
      case 'setLocale:': cfg.locale=g.objects.get(g.x(2))?.value??null; return true
      case 'currencyCode': g.ret(cfg.currencyCode?g.object('NSString',cfg.currencyCode):0); return true
      case 'setCurrencyCode:': cfg.currencyCode=g.objects.get(g.x(2))?.value??undefined; return true
      case 'currencySymbol': g.ret(cfg.currencySymbol?g.object('NSString',cfg.currencySymbol):0); return true
      case 'setCurrencySymbol:': cfg.currencySymbol=g.objects.get(g.x(2))?.value??undefined; return true
      case 'usesGroupingSeparator': g.ret((cfg.usesGroupingSeparator??(cfg.numberStyle>=1&&cfg.numberStyle<=3))?1:0); return true
      case 'setUsesGroupingSeparator:': cfg.usesGroupingSeparator=!!g.x(2); return true
      case 'groupingSeparator': g.ret(g.object('NSString',cfg.groupingSeparator??',')); return true
      case 'setGroupingSeparator:': cfg.groupingSeparator=g.objects.get(g.x(2))?.value??undefined; return true
      case 'groupingSize': g.ret(cfg.groupingSize??3); return true
      case 'setGroupingSize:': cfg.groupingSize=g.x(2); return true
      case 'decimalSeparator': g.ret(g.object('NSString',cfg.decimalSeparator??'.')); return true
      case 'setDecimalSeparator:': cfg.decimalSeparator=g.objects.get(g.x(2))?.value??undefined; return true
      case 'minimumFractionDigits': g.ret(cfg.minimumFractionDigits??0); return true
      case 'setMinimumFractionDigits:': cfg.minimumFractionDigits=g.x(2); return true
      case 'maximumFractionDigits': g.ret(cfg.maximumFractionDigits??0); return true
      case 'setMaximumFractionDigits:': cfg.maximumFractionDigits=g.x(2); return true
      case 'minimumIntegerDigits': g.ret(cfg.minimumIntegerDigits??1); return true
      case 'setMinimumIntegerDigits:': cfg.minimumIntegerDigits=g.x(2); return true
      case 'maximumIntegerDigits': g.ret(cfg.maximumIntegerDigits??42); return true
      case 'setMaximumIntegerDigits:': cfg.maximumIntegerDigits=g.x(2); return true
      case 'positivePrefix': g.ret(g.object('NSString',cfg.positivePrefix??'')); return true
      case 'setPositivePrefix:': cfg.positivePrefix=g.objects.get(g.x(2))?.value??undefined; return true
      case 'negativePrefix': g.ret(g.object('NSString',cfg.negativePrefix??'-')); return true
      case 'setNegativePrefix:': cfg.negativePrefix=g.objects.get(g.x(2))?.value??undefined; return true
      case 'positiveSuffix': g.ret(g.object('NSString',cfg.positiveSuffix??'')); return true
      case 'setPositiveSuffix:': cfg.positiveSuffix=g.objects.get(g.x(2))?.value??undefined; return true
      case 'negativeSuffix': g.ret(g.object('NSString',cfg.negativeSuffix??'')); return true
      case 'setNegativeSuffix:': cfg.negativeSuffix=g.objects.get(g.x(2))?.value??undefined; return true
      case 'multiplier': g.ret(cfg.multiplier!==undefined?g.object('NSNumber',cfg.multiplier):0); return true
      case 'setMultiplier:': cfg.multiplier=g.objects.get(g.x(2))?.value; return true
      case 'roundingMode': g.ret(cfg.roundingMode??4); return true
      case 'setRoundingMode:': cfg.roundingMode=g.x(2); return true
      case 'stringFromNumber:': {
        const val=g.objects.get(g.x(2))?.value
        if(val===undefined||val===null){g.ret(0);return true}
        const num=typeof val==='boolean'?Number(val):Number(val)
        g.ret(g.object('NSString',formatNumberValue(num,cfg,g.options.locale)))
        return true
      }
      case 'numberFromString:': {
        const str=g.objects.get(g.x(2))?.value
        const parsed=parseNumberString(str,cfg,g.options.locale)
        g.ret(parsed!==null?g.object('NSNumber',parsed):0)
        return true
      }
      default: return false
    }
  }

  // --- NSByteCountFormatter ---
  if(name==='NSByteCountFormatter') {
    if(selector==='init') {
      const rec=g.objects.get(obj)
      if(rec)rec.value={countStyle:0,allowedUnits:0,allowsNonnumericFormatting:true,includesUnit:true,includesCount:true,includesActualByteCount:false,zeroPadsFractionDigits:false}
      g.ret(obj)
      return true
    }
    if(selector==='stringFromByteCount:countStyle:') {
      const count=BigInt.asIntN(64,g.reg(2))
      const style=g.x(3)
      g.ret(g.object('NSString',formatByteCount(count,{countStyle:style},g.options.locale)))
      return true
    }
    const cfg=ensureConfig(g,obj,{countStyle:0,allowedUnits:0,allowsNonnumericFormatting:true,includesUnit:true,includesCount:true,includesActualByteCount:false,zeroPadsFractionDigits:false})
    switch(selector) {
      case 'countStyle': g.ret(cfg.countStyle??0); return true
      case 'setCountStyle:': cfg.countStyle=g.x(2); return true
      case 'allowedUnits': g.ret(cfg.allowedUnits??0); return true
      case 'setAllowedUnits:': cfg.allowedUnits=g.x(2); return true
      case 'allowsNonnumericFormatting': g.ret(cfg.allowsNonnumericFormatting?1:0); return true
      case 'setAllowsNonnumericFormatting:': cfg.allowsNonnumericFormatting=!!g.x(2); return true
      case 'includesUnit': g.ret(cfg.includesUnit?1:0); return true
      case 'setIncludesUnit:': cfg.includesUnit=!!g.x(2); return true
      case 'includesCount': g.ret(cfg.includesCount?1:0); return true
      case 'setIncludesCount:': cfg.includesCount=!!g.x(2); return true
      case 'includesActualByteCount': g.ret(cfg.includesActualByteCount?1:0); return true
      case 'setIncludesActualByteCount:': cfg.includesActualByteCount=!!g.x(2); return true
      case 'zeroPadsFractionDigits': g.ret(cfg.zeroPadsFractionDigits?1:0); return true
      case 'setZeroPadsFractionDigits:': cfg.zeroPadsFractionDigits=!!g.x(2); return true
      case 'stringFromByteCount:': {
        const count=BigInt.asIntN(64,g.reg(2))
        g.ret(g.object('NSString',formatByteCount(count,cfg,g.options.locale)))
        return true
      }
      default: return false
    }
  }

  // --- Extended NSNumber boxing/unboxing ---
  if(name==='NSNumber') {
    switch(selector) {
      case 'numberWithDouble:':
        g.ret(g.object('NSNumber',g.double(0)))
        return true
      case 'numberWithFloat:': {
        const dv=new DataView(new ArrayBuffer(8))
        dv.setBigUint64(0,g.reg('D0'),true)
        g.ret(g.object('NSNumber',dv.getFloat32(0,true)))
        return true
      }
      case 'numberWithBool:':
        g.ret(g.object('NSNumber',g.x(2)?1:0))
        return true
      case 'numberWithUnsignedInt:':
        g.ret(g.object('NSNumber',Number(g.reg(2)&0xffffffffn)))
        return true
      case 'numberWithUnsignedInteger:':
      case 'numberWithUnsignedLong:':
      case 'numberWithUnsignedLongLong:':
        g.ret(g.object('NSNumber',Number(g.reg(2))))
        return true
      case 'doubleValue':
        g.double(0,Number(g.objects.get(obj)?.value||0))
        return true
      case 'floatValue': {
        const dv=new DataView(new ArrayBuffer(8))
        dv.setFloat32(0,Number(g.objects.get(obj)?.value||0),true)
        g.reg('D0',dv.getBigUint64(0,true))
        return true
      }
      case 'boolValue':
        g.ret(g.objects.get(obj)?.value?1:0)
        return true
      case 'longValue':
      case 'longLongValue':
        g.ret(BigInt.asUintN(64,BigInt(Math.trunc(Number(g.objects.get(obj)?.value||0)))))
        return true
      case 'unsignedIntValue':
      case 'unsignedIntegerValue':
      case 'unsignedLongValue':
      case 'unsignedLongLongValue':
        g.ret(BigInt.asUintN(64,BigInt(Math.trunc(Number(g.objects.get(obj)?.value||0)))))
        return true
      case 'stringValue':
        g.ret(g.object('NSString',String(g.objects.get(obj)?.value??0)))
        return true
      default: return false
    }
  }

  return false
}
