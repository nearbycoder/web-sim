// Keep the device's clock, locale data and IEEE arithmetic at the host
// boundary. Oil selects date fields, time zones, units and comparisons.
const APPLE_EPOCH_SEC=978307200
const NS_DATE_COMPONENT_UNDEFINED=0x7fffffffffffffffn
const DEFAULT_ISO_OPTIONS=1|2|16|32|64|256|512|1024 // withInternetDateTime (1907)

function zoneFormatter(timeZone) {
  return new Intl.DateTimeFormat('en-US',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',
    hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit',timeZoneName:'longOffset'})
}
export function calendarHost(g,pin,get) {
  return {
    real_integer:pin,
    real_product:(a,b)=>pin(get(a)*get(b)),real_min:(a,b)=>pin(Math.min(get(a),get(b))),
    set_double:(index,i)=>g.double(index,get(i)),
    real_add:(a,b)=>pin(get(a)+get(b)),real_sub:(a,b)=>pin(get(a)-get(b)),
    real_scale:(a,n,d)=>pin(get(a)*n/d),real_round:i=>pin(Math.round(get(i))),
    write_real:(p,i)=>g.write(p,new Uint8Array(new Float64Array([get(i)]).buffer)),
    return_real:i=>g.double(0,get(i)),
    now_ms:()=>pin(Date.now()),clipped_time:i=>pin(new Date(get(i)).getTime()),
    parse_date:i=>{
      const value=Date.parse(get(i))
      return Number.isFinite(value)?pin(value):0
    },
    iso_utc:i=>pin(new Date(get(i)).toISOString()),
    local_setting:key=>pin(g.options[key]||Intl.DateTimeFormat().resolvedOptions()[key]),
    resolve_zone:i=>{
      try {return pin(zoneFormatter(get(i)).resolvedOptions().timeZone)}
      catch(error){if(!(error instanceof RangeError))throw error;return 0}
    },
    date_metadata:meta=>g.typeAt(meta)?.name==='Date',
    calendar_day:(i,zone)=>pin(new Intl.DateTimeFormat('en-US-u-ca-gregory',{timeZone:get(zone)}).format(new Date(get(i)))),
    zoned_parts:(i,zone)=>{
      const date=new Date(get(i))
      if(!Number.isFinite(date.getTime()))return 0
      const parts=zoneFormatter(get(zone)).formatToParts(date)
      return pin({...Object.fromEntries(parts.map(({type,value})=>[type,value])),ms:date.getUTCMilliseconds()})
    },
    localized_date:(i,style)=>pin(new Intl.DateTimeFormat(g.options.locale,get(style)).format(new Date(get(i)))),
    localized_relative:(i,unit,numeric,style)=>pin(new Intl.RelativeTimeFormat(g.options.locale,{numeric,style}).format(get(i),unit)),
    localized_number:(value,scale,places)=>pin(new Intl.NumberFormat(g.options.locale||'en-US',{maximumFractionDigits:places}).format(value/scale)),
    formatted_floating:(value,styleRef)=>{
      const style=get(styleRef)||{},opts={}
      if(style.currency){opts.style='currency';opts.currency=style.currency}
      if(style.places!==undefined){opts.minimumFractionDigits=opts.maximumFractionDigits=style.places}
      return pin(new Intl.NumberFormat(g.options.locale||'en-US',opts).format(get(value)))
    },
  }
}

// --- Shared Date, TimeZone & Calendar Helpers ---

const TZ_ABBREVS={
  UTC:'UTC',GMT:'UTC',EST:'America/New_York',EDT:'America/New_York',
  CST:'America/Chicago',CDT:'America/Chicago',MST:'America/Denver',MDT:'America/Denver',
  PST:'America/Los_Angeles',PDT:'America/Los_Angeles',JST:'Asia/Tokyo',CET:'Europe/Paris',
  IST:'Asia/Kolkata',BST:'Europe/London',
}

function normalizeLocaleTag(raw,fallback='en-US') {
  if(!raw||typeof raw!=='string')return fallback
  const tag=raw.replace(/_/g,'-')
  const low=tag.toLowerCase()
  if(low==='en-us-posix'||low==='posix'||low==='c')return 'en-US'
  try {return Intl.DateTimeFormat.supportedLocalesOf([tag])[0]||tag}
  catch {return fallback}
}
function defaultLocale(g) {return normalizeLocaleTag(g.options.locale||Intl.DateTimeFormat().resolvedOptions().locale,'en-US')}
function defaultTimeZone(g) {return g.options.timeZone||Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC'}
function toUnixMs(refSec) {return (Number(refSec)+APPLE_EPOCH_SEC)*1000}
function toRefSec(unixMs) {return unixMs/1000-APPLE_EPOCH_SEC}

function normalizeTimeZone(tz,fallback='UTC') {
  if(!tz)return {iana:fallback,offsetSec:null}
  if(typeof tz==='object') {
    if(typeof tz.offsetSec==='number')return {iana:null,offsetSec:tz.offsetSec,name:tz.name||formatFixedZoneName(tz.offsetSec)}
    if(typeof tz.name==='string')return normalizeTimeZone(tz.name,fallback)
  }
  if(typeof tz==='string') {
    const mapped=TZ_ABBREVS[tz]||tz
    const m=/^(?:GMT|UTC)([+-])(\d{2}):?(\d{2})$/.exec(mapped)
    if(m) {
      const sign=m[1]==='-'?-1:1
      const offsetSec=sign*(Number(m[2])*3600+Number(m[3])*60)
      return {iana:null,offsetSec,name:formatFixedZoneName(offsetSec)}
    }
    try {
      const resolved=zoneFormatter(mapped).resolvedOptions().timeZone
      return {iana:resolved,offsetSec:null,name:resolved}
    } catch {return null}
  }
  return {iana:fallback,offsetSec:null}
}

function formatFixedZoneName(offsetSec) {
  if(offsetSec===0)return 'GMT'
  const sign=offsetSec<0?'-':'+'
  const abs=Math.abs(Math.trunc(offsetSec))
  const hh=String(Math.floor(abs/3600)).padStart(2,'0')
  const mm=String(Math.floor((abs%3600)/60)).padStart(2,'0')
  return 'GMT'+sign+hh+':'+mm
}

function parseGmtOffsetMinutes(str) {
  if(!str||str==='GMT'||str==='UTC')return 0
  const m=/(?:GMT|UTC)([+-])(\d{1,2})(?::?(\d{2}))?/.exec(str)
  if(!m)return 0
  const sign=m[1]==='-'?-1:1
  return sign*(Number(m[2])*60+Number(m[3]||0))
}

function getZonedFields(unixMs,tzSpec) {
  const date=new Date(unixMs)
  if(!Number.isFinite(date.getTime()))return null
  const spec=tzSpec||{iana:'UTC',offsetSec:null}
  if(spec.offsetSec!==null&&spec.offsetSec!==undefined) {
    const shifted=new Date(unixMs+spec.offsetSec*1000)
    return {
      year:shifted.getUTCFullYear(),
      month:shifted.getUTCMonth()+1,
      day:shifted.getUTCDate(),
      hour:shifted.getUTCHours(),
      minute:shifted.getUTCMinutes(),
      second:shifted.getUTCSeconds(),
      ms:shifted.getUTCMilliseconds(),
      weekday:shifted.getUTCDay()+1,
      offsetMinutes:Math.trunc(spec.offsetSec/60),
    }
  }
  const parts=zoneFormatter(spec.iana||'UTC').formatToParts(date)
  const map=Object.fromEntries(parts.map(({type,value})=>[type,value]))
  const year=Number(map.year),month=Number(map.month),day=Number(map.day)
  const hour=Number(map.hour)%24,minute=Number(map.minute),second=Number(map.second)
  const weekday=new Date(Date.UTC(year,month-1,day)).getUTCDay()+1
  const offsetMinutes=parseGmtOffsetMinutes(map.timeZoneName)
  return {year,month,day,hour,minute,second,ms:date.getUTCMilliseconds(),weekday,offsetMinutes}
}

function localToUnixMs(year,month,day,hour=0,minute=0,second=0,ms=0,tzSpec) {
  const target=Date.UTC(year,month-1,day,hour,minute,second,ms)
  const spec=tzSpec||{iana:'UTC',offsetSec:null}
  if(spec.offsetSec!==null&&spec.offsetSec!==undefined) {
    return target-spec.offsetSec*1000
  }
  const adjust=guess=>{
    const f=getZonedFields(guess,spec)
    if(!f)return guess
    const seen=Date.UTC(f.year,f.month-1,f.day,f.hour,f.minute,f.second,f.ms)
    return guess-(seen-target)
  }
  const g1=adjust(target)
  return g1===target?target:adjust(g1)
}

function daysInMonth(year,month) {
  return new Date(Date.UTC(year,month,0)).getUTCDate()
}

function weekOfYear(year,month,day) {
  const start=Date.UTC(year,0,1)
  const cur=Date.UTC(year,month-1,day)
  const doy=Math.floor((cur-start)/86400000)
  const jan1Weekday=new Date(start).getUTCDay()
  return Math.floor((doy+jan1Weekday)/7)+1
}

function formatOffset(offsetMinutes,colon,useZ=true) {
  if(useZ&&offsetMinutes===0)return 'Z'
  const sign=offsetMinutes<0?'-':'+'
  const abs=Math.abs(offsetMinutes)
  const hh=String(Math.floor(abs/60)).padStart(2,'0')
  const mm=String(abs%60).padStart(2,'0')
  return sign+hh+(colon?':':'')+mm
}

// --- Unicode TR35 DateFormatter ---

const STYLE_MAP=['none','short','medium','long','full']

function localeNames(locale,kind,style) {
  const fmt=new Intl.DateTimeFormat(locale,kind==='month'?{month:style,timeZone:'UTC'}:{weekday:style,timeZone:'UTC'})
  if(kind==='month')return Array.from({length:12},(_,i)=>fmt.format(new Date(Date.UTC(2024,i,15))))
  // Sunday=0..Saturday=6 (2024-01-07 is Sunday)
  return Array.from({length:7},(_,i)=>fmt.format(new Date(Date.UTC(2024,0,7+i))))
}

function tokenizeDateFormat(pattern) {
  const tokens=[]
  let i=0
  while(i<pattern.length) {
    const ch=pattern[i]
    if(ch==="'") {
      if(pattern[i+1]==="'"){tokens.push({lit:"'"});i+=2;continue}
      let end=i+1,lit=''
      while(end<pattern.length) {
        if(pattern[end]==="'") {
          if(pattern[end+1]==="'"){lit+="'";end+=2;continue}
          end++;break
        }
        lit+=pattern[end++]
      }
      tokens.push({lit})
      i=end
      continue
    }
    if(/[A-Za-z]/.test(ch)) {
      let end=i+1
      while(end<pattern.length&&pattern[end]===ch)end++
      tokens.push({sym:ch,len:end-i,raw:pattern.slice(i,end)})
      i=end
      continue
    }
    let end=i+1
    while(end<pattern.length&&pattern[end]!=="'"&&!/[A-Za-z]/.test(pattern[end]))end++
    tokens.push({lit:pattern.slice(i,end)})
    i=end
  }
  return tokens
}

function formatWithPattern(unixMs,pattern,locale,tzSpec) {
  const f=getZonedFields(unixMs,tzSpec)
  if(!f)return ''
  const tokens=tokenizeDateFormat(pattern)
  let out=''
  for(const tok of tokens) {
    if(tok.lit!==undefined){out+=tok.lit;continue}
    const {sym,len}=tok
    if(sym==='y'||sym==='Y') {
      out+=len===2?String(f.year%100).padStart(2,'0'):String(f.year).padStart(len,'0')
    } else if(sym==='M'||sym==='L') {
      if(len===1)out+=String(f.month)
      else if(len===2)out+=String(f.month).padStart(2,'0')
      else if(len===3)out+=localeNames(locale,'month','short')[f.month-1]
      else if(len>=4)out+=localeNames(locale,'month',len===5?'narrow':'long')[f.month-1]
    } else if(sym==='d') {
      out+=len>=2?String(f.day).padStart(len,'0'):String(f.day)
    } else if(sym==='E'||sym==='e'||sym==='c') {
      const idx=f.weekday-1
      if(len<=3)out+=localeNames(locale,'weekday','short')[idx]
      else out+=localeNames(locale,'weekday',len===5?'narrow':'long')[idx]
    } else if(sym==='H') {
      out+=len>=2?String(f.hour).padStart(2,'0'):String(f.hour)
    } else if(sym==='h') {
      const h12=f.hour%12||12
      out+=len>=2?String(h12).padStart(2,'0'):String(h12)
    } else if(sym==='K') {
      const k12=f.hour%12
      out+=len>=2?String(k12).padStart(2,'0'):String(k12)
    } else if(sym==='m') {
      out+=len>=2?String(f.minute).padStart(2,'0'):String(f.minute)
    } else if(sym==='s') {
      out+=len>=2?String(f.second).padStart(2,'0'):String(f.second)
    } else if(sym==='S') {
      const frac=String(f.ms).padStart(3,'0')
      out+=len<=3?frac.slice(0,len):frac.padEnd(len,'0')
    } else if(sym==='a') {
      out+=f.hour<12?'AM':'PM'
    } else if(sym==='X'||sym==='x') {
      const useZ=sym==='X'
      out+=formatOffset(f.offsetMinutes,len>=3,useZ)
    } else if(sym==='Z') {
      if(len<=3)out+=formatOffset(f.offsetMinutes,false,false)
      else if(len===4)out+='GMT'+formatOffset(f.offsetMinutes,true,false)
      else out+=formatOffset(f.offsetMinutes,true,true)
    } else if(sym==='z') {
      if(tzSpec?.iana) {
        const p=new Intl.DateTimeFormat(locale,{timeZone:tzSpec.iana,timeZoneName:len>=4?'long':'short'})
          .formatToParts(new Date(unixMs)).find(x=>x.type==='timeZoneName')
        out+=p?.value||tzSpec.iana
      } else {
        out+=formatFixedZoneName((f.offsetMinutes||0)*60)
      }
    } else {
      out+=tok.raw
    }
  }
  return out
}

function escapeRegex(s) {return s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}

function parseWithPattern(input,pattern,locale,tzSpec) {
  if(typeof input!=='string'||!input)return null
  const tokens=tokenizeDateFormat(pattern)
  let regex='^'
  const groups=[]
  const shortMonths=localeNames(locale,'month','short').map(s=>s.toLowerCase().replace(/\.$/,''))
  const longMonths=localeNames(locale,'month','long').map(s=>s.toLowerCase())
  for(const tok of tokens) {
    if(tok.lit!==undefined){regex+=escapeRegex(tok.lit);continue}
    const {sym,len}=tok
    if(sym==='y'||sym==='Y') {
      regex+=len===2?'(\\d{2})':'(\\d{1,4})'
      groups.push({sym:'y',len})
    } else if(sym==='M'||sym==='L') {
      if(len<=2){regex+=len===2?'(\\d{2})':'(\\d{1,2})';groups.push({sym:'M'})}
      else {
        const names=len===3?shortMonths:longMonths
        regex+='('+names.map(escapeRegex).join('|')+'\\.?)'
        groups.push({sym:len===3?'MMM':'MMMM'})
      }
    } else if(sym==='d') {
      regex+=len>=2?'(\\d{2})':'(\\d{1,2})'
      groups.push({sym:'d'})
    } else if(sym==='E'||sym==='e'||sym==='c') {
      regex+='([\\p{L}.]+)'
      groups.push({sym:'E'})
    } else if(sym==='H'||sym==='h'||sym==='K') {
      regex+=len>=2?'(\\d{2})':'(\\d{1,2})'
      groups.push({sym})
    } else if(sym==='m') {
      regex+=len>=2?'(\\d{2})':'(\\d{1,2})'
      groups.push({sym:'m'})
    } else if(sym==='s') {
      regex+=len>=2?'(\\d{2})':'(\\d{1,2})'
      groups.push({sym:'s'})
    } else if(sym==='S') {
      regex+='(\\d{1,9})'
      groups.push({sym:'S'})
    } else if(sym==='a') {
      regex+='(AM|PM|am|pm)'
      groups.push({sym:'a'})
    } else if(sym==='Z'||sym==='X'||sym==='x') {
      regex+='(Z|GMT[+-]\\d{2}:?\\d{2}|[+-]\\d{2}:?\\d{2})'
      groups.push({sym:'Z'})
    } else if(sym==='z') {
      regex+='([A-Za-z0-9_/+:-]+)'
      groups.push({sym:'z'})
    } else {
      regex+=escapeRegex(tok.raw)
    }
  }
  regex+='$'
  const match=new RegExp(regex,'iu').exec(input)
  if(!match)return null
  let year=2000,month=1,day=1,hour=0,minute=0,second=0,ms=0,ampm=null,parsedOffset=null
  let is12h=false
  for(let i=0;i<groups.length;i++) {
    const g=groups[i],val=match[i+1]
    if(g.sym==='y')year=g.len===2?(Number(val)>=70?1900+Number(val):2000+Number(val)):Number(val)
    else if(g.sym==='M')month=Number(val)
    else if(g.sym==='MMM') {
      const idx=shortMonths.indexOf(val.toLowerCase().replace(/\.$/,''))
      if(idx<0)return null
      month=idx+1
    } else if(g.sym==='MMMM') {
      const idx=longMonths.indexOf(val.toLowerCase())
      if(idx<0)return null
      month=idx+1
    } else if(g.sym==='d')day=Number(val)
    else if(g.sym==='H')hour=Number(val)
    else if(g.sym==='h'){hour=Number(val);is12h=true}
    else if(g.sym==='K'){hour=Number(val);is12h=true}
    else if(g.sym==='m')minute=Number(val)
    else if(g.sym==='s')second=Number(val)
    else if(g.sym==='S')ms=Math.round(Number('0.'+val)*1000)
    else if(g.sym==='a')ampm=val.toUpperCase()
    else if(g.sym==='Z') {
      if(val==='Z'||val==='z')parsedOffset=0
      else {
        const m=/([+-])(\d{2}):?(\d{2})/.exec(val)
        if(m)parsedOffset=(m[1]==='-'?-1:1)*(Number(m[2])*60+Number(m[3]))
      }
    }
  }
  if(is12h&&ampm) {
    if(ampm==='AM'&&hour===12)hour=0
    else if(ampm==='PM'&&hour<12)hour+=12
  }
  if(month<1||month>12||day<1||day>daysInMonth(year,month)||hour<0||hour>23||minute<0||minute>59||second<0||second>59) {
    return null
  }
  if(parsedOffset!==null) {
    return Date.UTC(year,month-1,day,hour,minute,second,ms)-parsedOffset*60000
  }
  return localToUnixMs(year,month,day,hour,minute,second,ms,tzSpec)
}

function formatISO8601(refSec,tzSpec,flags) {
  const unixMs=Math.round(toUnixMs(refSec))
  const f=getZonedFields(unixMs,tzSpec)
  if(!f)return ''
  const parts=[],dateParts=[]
  if(flags&1)dateParts.push(String(f.year).padStart(4,'0'))
  if(flags&2)dateParts.push(String(f.month).padStart(2,'0'))
  if(flags&16)dateParts.push(String(f.day).padStart(2,'0'))
  parts.push(dateParts.join(flags&256?'-':''))
  if(flags&32) {
    if(dateParts.length)parts.push(flags&128?' ':'T')
    const timeParts=[
      String(f.hour).padStart(2,'0'),
      String(f.minute).padStart(2,'0'),
      String(f.second).padStart(2,'0'),
    ]
    parts.push(timeParts.join(flags&512?':':''))
    if(flags&2048)parts.push('.'+String(f.ms).padStart(3,'0'))
  }
  if(flags&64)parts.push(formatOffset(f.offsetMinutes,!!(flags&1024),true))
  return parts.join('')
}

function parseISO8601(str) {
  if(typeof str!=='string'||!str.trim())return null
  const s=str.trim()
  // Support compact basic ISO-8601 e.g. 20250315T103045Z or 20250315T103045+0530
  const compact=/^(\d{4})(\d{2})(\d{2})(?:[T ](\d{2})(\d{2})(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(s)
  if(compact) {
    const [,y,mo,d,h='0',mi='0',se='0',frac='',z='Z']=compact
    const ms=frac?Math.round(Number('0.'+frac)*1000):0
    let off=0
    if(z&&z!=='Z') {
      const m=/([+-])(\d{2}):?(\d{2})/.exec(z)
      if(m)off=(m[1]==='-'?-1:1)*(Number(m[2])*60+Number(m[3]))
    }
    const year=Number(y),month=Number(mo),day=Number(d)
    if(month<1||month>12||day<1||day>daysInMonth(year,month))return null
    return Date.UTC(year,month-1,day,Number(h),Number(mi),Number(se),ms)-off*60000
  }
  const normalized=s.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})/, '$1T$2')
  const t=Date.parse(normalized)
  return Number.isFinite(t)?t:null
}

function formatRelativeSeconds(deltaSec,locale,unitsStyle,dateTimeStyle) {
  const style=unitsStyle===3?'narrow':unitsStyle===2?'short':'long'
  const numeric=dateTimeStyle===1?'auto':'always'
  const abs=Math.abs(deltaSec)
  let unit='second',divisor=1
  if(abs>=31557600){unit='year';divisor=31557600}
  else if(abs>=2629800){unit='month';divisor=2629800}
  else if(abs>=604800){unit='week';divisor=604800}
  else if(abs>=86400){unit='day';divisor=86400}
  else if(abs>=3600){unit='hour';divisor=3600}
  else if(abs>=60){unit='minute';divisor=60}
  const value=Math.round(deltaSec/divisor)
  return new Intl.RelativeTimeFormat(locale,{numeric,style}).format(value,unit)
}

// --- NSCalendar Unit Calculations ---

const UNIT_ERA=2,UNIT_YEAR=4,UNIT_MONTH=8,UNIT_DAY=16,UNIT_HOUR=32,UNIT_MINUTE=64,UNIT_SECOND=128
const UNIT_WEEKDAY=512,UNIT_WEEKDAY_ORDINAL=1024,UNIT_QUARTER=2048,UNIT_WEEK_OF_MONTH=4096
const UNIT_WEEK_OF_YEAR=8192,UNIT_YEAR_FOR_WEEK=16384,UNIT_NANOSECOND=32768

function extractCalendarComponents(unitMask,unixMs,tzSpec) {
  const f=getZonedFields(unixMs,tzSpec)
  const out={}
  if(!f)return out
  const mask=unitMask||(UNIT_YEAR|UNIT_MONTH|UNIT_DAY|UNIT_HOUR|UNIT_MINUTE|UNIT_SECOND|UNIT_WEEKDAY)
  if(mask&UNIT_ERA)out.era=f.year>0?1:0
  if(mask&UNIT_YEAR)out.year=f.year
  if(mask&UNIT_MONTH)out.month=f.month
  if(mask&UNIT_DAY)out.day=f.day
  if(mask&UNIT_HOUR)out.hour=f.hour
  if(mask&UNIT_MINUTE)out.minute=f.minute
  if(mask&UNIT_SECOND)out.second=f.second
  if(mask&UNIT_NANOSECOND)out.nanosecond=f.ms*1000000
  if(mask&UNIT_WEEKDAY)out.weekday=f.weekday
  if(mask&UNIT_WEEKDAY_ORDINAL)out.weekdayOrdinal=Math.floor((f.day-1)/7)+1
  if(mask&UNIT_QUARTER)out.quarter=Math.floor((f.month-1)/3)+1
  if(mask&UNIT_WEEK_OF_MONTH)out.weekOfMonth=Math.floor((f.day-1)/7)+1
  if(mask&UNIT_WEEK_OF_YEAR)out.weekOfYear=weekOfYear(f.year,f.month,f.day)
  if(mask&UNIT_YEAR_FOR_WEEK)out.yearForWeekOfYear=f.year
  return out
}

function addComponentsToDate(comps,unixMs,tzSpec) {
  const f=getZonedFields(unixMs,tzSpec)
  if(!f)return NaN
  let y=f.year+(comps.year||0)
  let m=f.month+(comps.month||0)
  let d=f.day
  if(comps.year||comps.month) {
    // Normalize month into 1..12 and clamp day to end of resulting month (Apple NSCalendar semantics).
    const totalMonths=(y*12)+(m-1)
    y=Math.floor(totalMonths/12)
    m=((totalMonths%12)+12)%12+1
    d=Math.min(d,daysInMonth(y,m))
  }
  d+=(comps.day||0)+(comps.weekOfYear||0)*7+(comps.weekOfMonth||0)*7
  const baseMs=localToUnixMs(y,m,d,f.hour,f.minute,f.second,f.ms,tzSpec)
  const deltaSubDay=((comps.hour||0)*3600+(comps.minute||0)*60+(comps.second||0))*1000+
    Math.round((comps.nanosecond||0)/1e6)
  return baseMs+deltaSubDay
}

function diffCalendarComponents(unitMask,fromMs,toMs,tzSpec) {
  const out={}
  const sign=toMs<fromMs?-1:1
  let curMs=fromMs
  const step=(unit,n)=>addComponentsToDate({[unit]:n},curMs,tzSpec)
  const ahead=ms=>sign>0?ms<=toMs:ms>=toMs

  if(unitMask&UNIT_YEAR) {
    const a=getZonedFields(curMs,tzSpec),b=getZonedFields(toMs,tzSpec)
    let years=b.year-a.year
    while(years!==0&&!ahead(step('year',years)))years-=sign
    while(ahead(step('year',years+sign)))years+=sign
    out.year=years
    curMs=step('year',years)
  }
  if(unitMask&UNIT_MONTH) {
    const a=getZonedFields(curMs,tzSpec),b=getZonedFields(toMs,tzSpec)
    let months=(b.year-a.year)*12+(b.month-a.month)
    while(months!==0&&!ahead(step('month',months)))months-=sign
    while(ahead(step('month',months+sign)))months+=sign
    out.month=months
    curMs=step('month',months)
  }
  if(unitMask&UNIT_WEEK_OF_YEAR) {
    const weeks=Math.trunc((toMs-curMs)/(7*86400000))
    out.weekOfYear=weeks
    curMs=step('weekOfYear',weeks)
  }
  if(unitMask&UNIT_DAY) {
    let days=Math.trunc((toMs-curMs)/86400000)
    while(days!==0&&!ahead(step('day',days)))days-=sign
    while(ahead(step('day',days+sign)))days+=sign
    out.day=days
    curMs=step('day',days)
  }
  let remMs=toMs-curMs
  if(unitMask&UNIT_HOUR) {
    const h=Math.trunc(remMs/3600000)
    out.hour=h
    remMs-=h*3600000
  }
  if(unitMask&UNIT_MINUTE) {
    const m=Math.trunc(remMs/60000)
    out.minute=m
    remMs-=m*60000
  }
  if(unitMask&UNIT_SECOND) {
    const s=Math.trunc(remMs/1000)
    out.second=s
    remMs-=s*1000
  }
  if(unitMask&UNIT_NANOSECOND) {
    out.nanosecond=Math.round(remMs*1e6)
  }
  return out
}

function sameCalendarDay(msA,msB,tzSpec) {
  const a=getZonedFields(msA,tzSpec),b=getZonedFields(msB,tzSpec)
  return !!(a&&b&&a.year===b.year&&a.month===b.month&&a.day===b.day)
}

function startOfDayMs(unixMs,tzSpec) {
  const f=getZonedFields(unixMs,tzSpec)
  if(!f)return NaN
  return localToUnixMs(f.year,f.month,f.day,0,0,0,0,tzSpec)
}

function unitFromMask(mask) {
  if(mask===UNIT_YEAR)return 'year'
  if(mask===UNIT_MONTH)return 'month'
  if(mask===UNIT_DAY)return 'day'
  if(mask===UNIT_HOUR)return 'hour'
  if(mask===UNIT_MINUTE)return 'minute'
  if(mask===UNIT_SECOND)return 'second'
  if(mask===UNIT_WEEK_OF_YEAR)return 'weekOfYear'
  if(mask===UNIT_WEEKDAY)return 'weekday'
  if(mask===UNIT_ERA)return 'era'
  if(mask===UNIT_QUARTER)return 'quarter'
  if(mask===UNIT_NANOSECOND)return 'nanosecond'
  return 'day'
}

// --- Objective-C Message Dispatcher for Calendar & Date Formatters ---

function ensureRecord(g,obj,defaults) {
  const rec=g.objects.get(obj)
  if(!rec)return defaults
  if(!rec.value||typeof rec.value!=='object')rec.value={...defaults}
  return rec.value
}

export function calendarMessage(g,obj,name,selector) {
  // --- NSDateFormatter ---
  if(name==='NSDateFormatter') {
    if(selector==='init') {
      const rec=g.objects.get(obj)
      if(rec)rec.value={dateStyle:0,timeStyle:0,dateFormat:null,locale:null,timeZone:null}
      g.ret(obj)
      return true
    }
    if(selector==='localizedStringFromDate:dateStyle:timeStyle:') {
      const refSec=g.objects.get(g.x(2))?.value
      const dStyle=g.x(3),tStyle=g.x(4)
      if(typeof refSec!=='number'){g.ret(0);return true}
      const opts={timeZone:defaultTimeZone(g)}
      if(dStyle>=1&&dStyle<=4)opts.dateStyle=STYLE_MAP[dStyle]
      if(tStyle>=1&&tStyle<=4)opts.timeStyle=STYLE_MAP[tStyle]
      const text=(dStyle||tStyle)?new Intl.DateTimeFormat(defaultLocale(g),opts).format(new Date(toUnixMs(refSec))):''
      g.ret(g.object('NSString',text))
      return true
    }
    const fmt=ensureRecord(g,obj,{dateStyle:0,timeStyle:0,dateFormat:null,locale:null,timeZone:null})
    switch(selector) {
      case 'dateStyle': g.ret(fmt.dateStyle||0); return true
      case 'setDateStyle:': fmt.dateStyle=g.x(2); fmt.dateFormat=null; return true
      case 'timeStyle': g.ret(fmt.timeStyle||0); return true
      case 'setTimeStyle:': fmt.timeStyle=g.x(2); fmt.dateFormat=null; return true
      case 'dateFormat': g.ret(fmt.dateFormat!==null?g.object('NSString',fmt.dateFormat):0); return true
      case 'setDateFormat:': fmt.dateFormat=g.objects.get(g.x(2))?.value??null; return true
      case 'locale': g.ret(g.object('NSLocale',fmt.locale||defaultLocale(g))); return true
      case 'setLocale:': fmt.locale=g.objects.get(g.x(2))?.value??null; return true
      case 'timeZone': {
        const tz=fmt.timeZone||defaultTimeZone(g)
        g.ret(g.object('NSTimeZone',typeof tz==='object'?tz.name:tz))
        return true
      }
      case 'setTimeZone:': fmt.timeZone=g.objects.get(g.x(2))?.value??null; return true
      case 'calendar': g.ret(g.object('NSCalendar',{timeZone:fmt.timeZone||defaultTimeZone(g)})); return true
      case 'setCalendar:': {
        const cal=g.objects.get(g.x(2))?.value
        if(cal?.timeZone)fmt.timeZone=cal.timeZone
        return true
      }
      case 'stringFromDate:': {
        const refSec=g.objects.get(g.x(2))?.value
        if(typeof refSec!=='number'||!Number.isFinite(refSec)){g.ret(0);return true}
        const unixMs=toUnixMs(refSec)
        const loc=normalizeLocaleTag(fmt.locale,defaultLocale(g))
        const tzSpec=normalizeTimeZone(fmt.timeZone,defaultTimeZone(g))
        if(fmt.dateFormat) {
          g.ret(g.object('NSString',formatWithPattern(unixMs,fmt.dateFormat,loc,tzSpec)))
          return true
        }
        if(!fmt.dateStyle&&!fmt.timeStyle){g.ret(g.object('NSString',''));return true}
        const opts={}
        if(fmt.dateStyle>=1&&fmt.dateStyle<=4)opts.dateStyle=STYLE_MAP[fmt.dateStyle]
        if(fmt.timeStyle>=1&&fmt.timeStyle<=4)opts.timeStyle=STYLE_MAP[fmt.timeStyle]
        if(tzSpec?.iana)opts.timeZone=tzSpec.iana
        else if(tzSpec?.offsetSec!==null) {
          // Format shifted date in UTC for fixed-offset timezones
          opts.timeZone='UTC'
          g.ret(g.object('NSString',new Intl.DateTimeFormat(loc,opts).format(new Date(unixMs+tzSpec.offsetSec*1000))))
          return true
        }
        g.ret(g.object('NSString',new Intl.DateTimeFormat(loc,opts).format(new Date(unixMs))))
        return true
      }
      case 'dateFromString:': {
        const str=g.objects.get(g.x(2))?.value
        if(typeof str!=='string'){g.ret(0);return true}
        const loc=normalizeLocaleTag(fmt.locale,defaultLocale(g))
        const tzSpec=normalizeTimeZone(fmt.timeZone,defaultTimeZone(g))
        const ms=fmt.dateFormat?parseWithPattern(str,fmt.dateFormat,loc,tzSpec):parseISO8601(str)
        g.ret(ms!==null&&Number.isFinite(ms)?g.object('NSDate',toRefSec(ms)):0)
        return true
      }
      default: return false
    }
  }

  // --- NSISO8601DateFormatter ---
  if(name==='NSISO8601DateFormatter') {
    if(selector==='init') {
      const rec=g.objects.get(obj)
      if(rec)rec.value={flags:DEFAULT_ISO_OPTIONS,timeZone:'UTC'}
      g.ret(obj)
      return true
    }
    if(selector==='stringFromDate:timeZone:formatOptions:') {
      const refSec=g.objects.get(g.x(2))?.value
      const tzVal=g.objects.get(g.x(3))?.value
      const flags=g.x(4)
      if(typeof refSec!=='number'||!Number.isFinite(refSec)){g.ret(0);return true}
      const tzSpec=normalizeTimeZone(tzVal,'UTC')
      g.ret(g.object('NSString',formatISO8601(refSec,tzSpec,flags)))
      return true
    }
    const rec=g.objects.get(obj)
    const fmt=ensureRecord(g,obj,{flags:DEFAULT_ISO_OPTIONS,timeZone:'UTC'})
    if(typeof rec?.flags==='number'&&fmt.flags===DEFAULT_ISO_OPTIONS)fmt.flags=rec.flags
    switch(selector) {
      case 'formatOptions': g.ret(fmt.flags??DEFAULT_ISO_OPTIONS); return true
      case 'setFormatOptions:': fmt.flags=g.x(2); if(rec)rec.flags=g.x(2); return true
      case 'timeZone': {
        const tz=fmt.timeZone||'UTC'
        g.ret(g.object('NSTimeZone',typeof tz==='object'?tz.name:tz))
        return true
      }
      case 'setTimeZone:': fmt.timeZone=g.objects.get(g.x(2))?.value||'UTC'; return true
      case 'stringFromDate:': {
        const refSec=g.objects.get(g.x(2))?.value
        if(typeof refSec!=='number'||!Number.isFinite(refSec)){g.ret(0);return true}
        const tzSpec=normalizeTimeZone(fmt.timeZone,'UTC')
        g.ret(g.object('NSString',formatISO8601(refSec,tzSpec,fmt.flags??DEFAULT_ISO_OPTIONS)))
        return true
      }
      case 'dateFromString:': {
        const str=g.objects.get(g.x(2))?.value
        const ms=parseISO8601(str)
        g.ret(ms!==null?g.object('NSDate',toRefSec(ms)):0)
        return true
      }
      default: return false
    }
  }

  // --- NSRelativeDateTimeFormatter ---
  if(name==='NSRelativeDateTimeFormatter') {
    if(selector==='init') {
      const rec=g.objects.get(obj)
      if(rec)rec.value={unitsStyle:0,dateTimeStyle:0,formattingContext:0,locale:null}
      g.ret(obj)
      return true
    }
    const fmt=ensureRecord(g,obj,{unitsStyle:0,dateTimeStyle:0,formattingContext:0,locale:null})
    switch(selector) {
      case 'unitsStyle': g.ret(fmt.unitsStyle||0); return true
      case 'setUnitsStyle:': fmt.unitsStyle=g.x(2); return true
      case 'dateTimeStyle': g.ret(fmt.dateTimeStyle||0); return true
      case 'setDateTimeStyle:': fmt.dateTimeStyle=g.x(2); return true
      case 'formattingContext': g.ret(fmt.formattingContext||0); return true
      case 'setFormattingContext:': fmt.formattingContext=g.x(2); return true
      case 'locale': g.ret(g.object('NSLocale',fmt.locale||defaultLocale(g))); return true
      case 'setLocale:': fmt.locale=g.objects.get(g.x(2))?.value??null; return true
      case 'localizedStringForDate:relativeToDate:': {
        const d1=g.objects.get(g.x(2))?.value,d2=g.objects.get(g.x(3))?.value
        if(typeof d1!=='number'||typeof d2!=='number'){g.ret(0);return true}
        const text=formatRelativeSeconds(d1-d2,normalizeLocaleTag(fmt.locale,defaultLocale(g)),fmt.unitsStyle,fmt.dateTimeStyle)
        g.ret(g.object('NSString',text))
        return true
      }
      case 'localizedStringFromTimeInterval:': {
        const text=formatRelativeSeconds(g.double(0),normalizeLocaleTag(fmt.locale,defaultLocale(g)),fmt.unitsStyle,fmt.dateTimeStyle)
        g.ret(g.object('NSString',text))
        return true
      }
      default: return false
    }
  }

  // --- NSCalendar ---
  if(name==='NSCalendar') {
    if(selector==='currentCalendar'||selector==='autoupdatingCurrentCalendar') {
      g.ret(g.object('NSCalendar',{identifier:'gregorian',timeZone:defaultTimeZone(g),locale:defaultLocale(g),firstWeekday:1}))
      return true
    }
    if(selector==='calendarWithIdentifier:'||selector==='initWithCalendarIdentifier:') {
      const id=g.objects.get(g.x(2))?.value||'gregorian'
      const val={identifier:id,timeZone:defaultTimeZone(g),locale:defaultLocale(g),firstWeekday:1}
      if(selector.startsWith('init')){g.objects.get(obj).value=val;g.ret(obj)}
      else g.ret(g.object('NSCalendar',val))
      return true
    }
    const cal=ensureRecord(g,obj,{identifier:'gregorian',timeZone:defaultTimeZone(g),locale:defaultLocale(g),firstWeekday:1})
    const tzSpec=normalizeTimeZone(cal.timeZone,defaultTimeZone(g))
    switch(selector) {
      case 'calendarIdentifier': g.ret(g.object('NSString',cal.identifier||'gregorian')); return true
      case 'timeZone': g.ret(g.object('NSTimeZone',typeof cal.timeZone==='object'?cal.timeZone.name:(cal.timeZone||defaultTimeZone(g)))); return true
      case 'setTimeZone:': cal.timeZone=g.objects.get(g.x(2))?.value||defaultTimeZone(g); return true
      case 'locale': g.ret(g.object('NSLocale',cal.locale||defaultLocale(g))); return true
      case 'setLocale:': cal.locale=g.objects.get(g.x(2))?.value||defaultLocale(g); return true
      case 'firstWeekday': g.ret(cal.firstWeekday||1); return true
      case 'setFirstWeekday:': cal.firstWeekday=g.x(2)||1; return true
      case 'components:fromDate:': {
        const unitMask=g.x(2),refSec=g.objects.get(g.x(3))?.value
        if(typeof refSec!=='number'){g.ret(0);return true}
        g.ret(g.object('NSDateComponents',extractCalendarComponents(unitMask,toUnixMs(refSec),tzSpec)))
        return true
      }
      case 'components:fromDate:toDate:options:': {
        const unitMask=g.x(2),fromSec=g.objects.get(g.x(3))?.value,toSec=g.objects.get(g.x(4))?.value
        if(typeof fromSec!=='number'||typeof toSec!=='number'){g.ret(0);return true}
        g.ret(g.object('NSDateComponents',diffCalendarComponents(unitMask,toUnixMs(fromSec),toUnixMs(toSec),tzSpec)))
        return true
      }
      case 'component:fromDate:': {
        const unitMask=g.x(2),refSec=g.objects.get(g.x(3))?.value
        if(typeof refSec!=='number'){g.ret(0);return true}
        const comps=extractCalendarComponents(unitMask,toUnixMs(refSec),tzSpec)
        const key=unitFromMask(unitMask)
        g.ret(comps[key]??0)
        return true
      }
      case 'dateFromComponents:': {
        const comps=g.objects.get(g.x(2))?.value||{}
        const spec=comps.timeZone?normalizeTimeZone(comps.timeZone,defaultTimeZone(g)):tzSpec
        const y=comps.year??2001,m=comps.month??1,d=comps.day??1
        const hr=comps.hour??0,mi=comps.minute??0,sc=comps.second??0
        const ms=Math.round((comps.nanosecond??0)/1e6)
        const unixMs=localToUnixMs(y,m,d,hr,mi,sc,ms,spec)
        g.ret(Number.isFinite(unixMs)?g.object('NSDate',toRefSec(unixMs)):0)
        return true
      }
      case 'dateByAddingComponents:toDate:options:': {
        const comps=g.objects.get(g.x(2))?.value||{},refSec=g.objects.get(g.x(3))?.value
        if(typeof refSec!=='number'){g.ret(0);return true}
        const res=addComponentsToDate(comps,toUnixMs(refSec),tzSpec)
        g.ret(Number.isFinite(res)?g.object('NSDate',toRefSec(res)):0)
        return true
      }
      case 'dateByAddingUnit:value:toDate:options:': {
        const unitMask=g.x(2),delta=Number(BigInt.asIntN(64,g.reg(3))),refSec=g.objects.get(g.x(4))?.value
        if(typeof refSec!=='number'){g.ret(0);return true}
        const res=addComponentsToDate({[unitFromMask(unitMask)]:delta},toUnixMs(refSec),tzSpec)
        g.ret(Number.isFinite(res)?g.object('NSDate',toRefSec(res)):0)
        return true
      }
      case 'startOfDayForDate:': {
        const refSec=g.objects.get(g.x(2))?.value
        if(typeof refSec!=='number'){g.ret(0);return true}
        g.ret(g.object('NSDate',toRefSec(startOfDayMs(toUnixMs(refSec),tzSpec))))
        return true
      }
      case 'isDateInToday:': {
        const refSec=g.objects.get(g.x(2))?.value
        g.ret(typeof refSec==='number'&&sameCalendarDay(toUnixMs(refSec),Date.now(),tzSpec)?1:0)
        return true
      }
      case 'isDateInYesterday:': {
        const refSec=g.objects.get(g.x(2))?.value
        const yest=addComponentsToDate({day:-1},Date.now(),tzSpec)
        g.ret(typeof refSec==='number'&&sameCalendarDay(toUnixMs(refSec),yest,tzSpec)?1:0)
        return true
      }
      case 'isDateInTomorrow:': {
        const refSec=g.objects.get(g.x(2))?.value
        const tom=addComponentsToDate({day:1},Date.now(),tzSpec)
        g.ret(typeof refSec==='number'&&sameCalendarDay(toUnixMs(refSec),tom,tzSpec)?1:0)
        return true
      }
      case 'isDateInWeekend:': {
        const refSec=g.objects.get(g.x(2))?.value
        const f=typeof refSec==='number'?getZonedFields(toUnixMs(refSec),tzSpec):null
        g.ret(f&&(f.weekday===1||f.weekday===7)?1:0)
        return true
      }
      case 'isDate:inSameDayAsDate:': {
        const a=g.objects.get(g.x(2))?.value,b=g.objects.get(g.x(3))?.value
        g.ret(typeof a==='number'&&typeof b==='number'&&sameCalendarDay(toUnixMs(a),toUnixMs(b),tzSpec)?1:0)
        return true
      }
      case 'compareDate:toDate:toUnitGranularity:': {
        const a=g.objects.get(g.x(2))?.value,b=g.objects.get(g.x(3))?.value,unit=g.x(4)
        if(typeof a!=='number'||typeof b!=='number'){g.ret(0);return true}
        const fa=getZonedFields(toUnixMs(a),tzSpec),fb=getZonedFields(toUnixMs(b),tzSpec)
        const order=[
          [UNIT_YEAR,'year'],[UNIT_MONTH,'month'],[UNIT_DAY,'day'],
          [UNIT_HOUR,'hour'],[UNIT_MINUTE,'minute'],[UNIT_SECOND,'second'],[UNIT_NANOSECOND,'ms'],
        ]
        let cmp=0
        for(const [u,k] of order) {
          if(fa[k]!==fb[k]){cmp=fa[k]<fb[k]?-1:1;break}
          if(u===unit)break
        }
        g.ret(BigInt.asUintN(64,BigInt(cmp)))
        return true
      }
      default: return false
    }
  }

  // --- NSDateComponents ---
  if(name==='NSDateComponents') {
    if(selector==='init'){g.objects.get(obj).value={};g.ret(obj);return true}
    const comps=ensureRecord(g,obj,{})
    const fields=['era','year','month','day','hour','minute','second','nanosecond','weekday','weekdayOrdinal','quarter','weekOfMonth','weekOfYear','yearForWeekOfYear']
    if(fields.includes(selector)) {
      const v=comps[selector]
      g.ret(typeof v==='number'?BigInt.asUintN(64,BigInt(Math.trunc(v))):NS_DATE_COMPONENT_UNDEFINED)
      return true
    }
    if(selector.startsWith('set')&&selector.endsWith(':')) {
      const prop=selector[3].toLowerCase()+selector.slice(4,-1)
      if(fields.includes(prop)) {
        const raw=g.reg(2)
        if(raw===NS_DATE_COMPONENT_UNDEFINED)delete comps[prop]
        else comps[prop]=Number(BigInt.asIntN(64,raw))
        return true
      }
      if(prop==='timeZone'){comps.timeZone=g.objects.get(g.x(2))?.value;return true}
      if(prop==='calendar'){comps.calendar=g.objects.get(g.x(2))?.value;return true}
    }
    if(selector==='timeZone'){g.ret(comps.timeZone?g.object('NSTimeZone',comps.timeZone):0);return true}
    return false
  }

  // --- NSDate ---
  if(name==='NSDate') {
    switch(selector) {
      case 'date': g.ret(g.object('NSDate',toRefSec(Date.now()))); return true
      case 'distantPast': g.ret(g.object('NSDate',-63114076800)); return true
      case 'distantFuture': g.ret(g.object('NSDate',63113904000)); return true
      case 'dateWithTimeIntervalSince1970:': g.ret(g.object('NSDate',g.double(0)-APPLE_EPOCH_SEC)); return true
      case 'dateWithTimeIntervalSinceReferenceDate:': g.ret(g.object('NSDate',g.double(0))); return true
      case 'dateWithTimeIntervalSinceNow:': g.ret(g.object('NSDate',toRefSec(Date.now())+g.double(0))); return true
      case 'initWithTimeIntervalSince1970:': g.objects.get(obj).value=g.double(0)-APPLE_EPOCH_SEC; g.ret(obj); return true
      case 'initWithTimeIntervalSinceReferenceDate:': g.objects.get(obj).value=g.double(0); g.ret(obj); return true
      case 'initWithTimeIntervalSinceNow:': g.objects.get(obj).value=toRefSec(Date.now())+g.double(0); g.ret(obj); return true
      case 'initWithTimeInterval:sinceDate:': {
        const base=g.objects.get(g.x(2))?.value||0
        g.objects.get(obj).value=base+g.double(0); g.ret(obj); return true
      }
      case 'timeIntervalSinceReferenceDate': g.double(0,Number(g.objects.get(obj)?.value||0)); return true
      case 'timeIntervalSince1970': g.double(0,Number(g.objects.get(obj)?.value||0)+APPLE_EPOCH_SEC); return true
      case 'timeIntervalSinceDate:': {
        const a=Number(g.objects.get(obj)?.value||0),b=Number(g.objects.get(g.x(2))?.value||0)
        g.double(0,a-b); return true
      }
      case 'timeIntervalSinceNow': g.double(0,Number(g.objects.get(obj)?.value||0)-toRefSec(Date.now())); return true
      case 'dateByAddingTimeInterval:': g.ret(g.object('NSDate',Number(g.objects.get(obj)?.value||0)+g.double(0))); return true
      case 'compare:': {
        const a=Number(g.objects.get(obj)?.value||0),b=Number(g.objects.get(g.x(2))?.value||0)
        g.ret(BigInt.asUintN(64,BigInt(a<b?-1:a>b?1:0))); return true
      }
      case 'earlierDate:': {
        const a=Number(g.objects.get(obj)?.value||0),other=g.x(2),b=Number(g.objects.get(other)?.value||0)
        g.ret(a<=b?obj:other); return true
      }
      case 'laterDate:': {
        const a=Number(g.objects.get(obj)?.value||0),other=g.x(2),b=Number(g.objects.get(other)?.value||0)
        g.ret(a>=b?obj:other); return true
      }
      case 'isEqualToDate:': {
        const a=g.objects.get(obj)?.value,b=g.objects.get(g.x(2))?.value
        g.ret(typeof a==='number'&&typeof b==='number'&&a===b?1:0); return true
      }
      default: return false
    }
  }

  // --- NSTimeZone ---
  if(name==='NSTimeZone') {
    switch(selector) {
      case 'timeZoneWithName:':
      case 'initWithName:': {
        const tzName=g.objects.get(g.x(2))?.value
        const spec=normalizeTimeZone(tzName,null)
        if(!spec){g.ret(0);return true}
        const val=spec.iana||spec
        if(selector.startsWith('init')){g.objects.get(obj).value=val;g.ret(obj)}
        else g.ret(g.object('NSTimeZone',val))
        return true
      }
      case 'timeZoneForSecondsFromGMT:': {
        const offsetSec=Number(BigInt.asIntN(64,g.reg(2)))
        g.ret(g.object('NSTimeZone',{offsetSec,name:formatFixedZoneName(offsetSec)}))
        return true
      }
      case 'timeZoneWithAbbreviation:': {
        const abbr=g.objects.get(g.x(2))?.value
        const spec=normalizeTimeZone(abbr,null)
        g.ret(spec?g.object('NSTimeZone',spec.iana||spec):0)
        return true
      }
      case 'localTimeZone':
      case 'systemTimeZone':
      case 'defaultTimeZone':
        g.ret(g.object('NSTimeZone',defaultTimeZone(g)))
        return true
      case 'name': {
        const val=g.objects.get(obj)?.value
        g.ret(g.object('NSString',typeof val==='object'?val.name:String(val||defaultTimeZone(g))))
        return true
      }
      case 'secondsFromGMT':
      case 'secondsFromGMTForDate:': {
        const val=g.objects.get(obj)?.value
        const spec=normalizeTimeZone(val,defaultTimeZone(g))
        const refSec=selector==='secondsFromGMTForDate:'?g.objects.get(g.x(2))?.value:toRefSec(Date.now())
        const f=getZonedFields(toUnixMs(typeof refSec==='number'?refSec:toRefSec(Date.now())),spec)
        g.ret(BigInt.asUintN(64,BigInt((f?.offsetMinutes||0)*60)))
        return true
      }
      default: return false
    }
  }

  // --- NSLocale ---
  if(name==='NSLocale') {
    switch(selector) {
      case 'currentLocale':
      case 'autoupdatingCurrentLocale':
        g.ret(g.object('NSLocale',defaultLocale(g)))
        return true
      case 'systemLocale':
        g.ret(g.object('NSLocale','en_US_POSIX'))
        return true
      case 'localeWithLocaleIdentifier:':
      case 'initWithLocaleIdentifier:': {
        const id=g.objects.get(g.x(2))?.value||'en_US'
        if(selector.startsWith('init')){g.objects.get(obj).value=id;g.ret(obj)}
        else g.ret(g.object('NSLocale',id))
        return true
      }
      case 'localeIdentifier':
        g.ret(g.object('NSString',String(g.objects.get(obj)?.value||defaultLocale(g))))
        return true
      case 'languageCode': {
        const id=String(g.objects.get(obj)?.value||defaultLocale(g))
        g.ret(g.object('NSString',id.split(/[-_]/)[0]))
        return true
      }
      case 'countryCode':
      case 'regionCode': {
        const id=String(g.objects.get(obj)?.value||defaultLocale(g))
        const parts=id.split(/[-_]/)
        const region=parts.find((p,i)=>i>0&&/^[A-Z]{2}$|^\d{3}$/i.test(p))
        g.ret(region?g.object('NSString',region.toUpperCase()):0)
        return true
      }
      default: return false
    }
  }

  return false
}

// --- Swift Calendar Extensions ---

export function calendarDispatch(g,name) {
  const calZone=()=>{
    const cal=g.objects.get(g.ptr(g.x(20)))?.value
    return normalizeTimeZone(cal?.timeZone,defaultTimeZone(g))
  }
  const guestDateMs=regIdx=>{
    const refSec=g.view(g.x(regIdx),8).getFloat64(0,true)
    return toUnixMs(refSec)
  }
  switch(name) {
    case '_$s10Foundation8CalendarV17isDateInYesterdayySbAA0D0VF': {
      const tz=calZone()
      const yest=addComponentsToDate({day:-1},Date.now(),tz)
      g.ret(sameCalendarDay(guestDateMs(0),yest,tz)?1:0)
      return true
    }
    case '_$s10Foundation8CalendarV16isDateInTomorrowySbAA0D0VF': {
      const tz=calZone()
      const tom=addComponentsToDate({day:1},Date.now(),tz)
      g.ret(sameCalendarDay(guestDateMs(0),tom,tz)?1:0)
      return true
    }
    case '_$s10Foundation8CalendarV15isDateInWeekend_ySbAA0D0VF':
    case '_$s10Foundation8CalendarV15isDateInWeekendySbAA0D0VF': {
      const f=getZonedFields(guestDateMs(0),calZone())
      g.ret(f&&(f.weekday===1||f.weekday===7)?1:0)
      return true
    }
    case '_$s10Foundation8CalendarV4date8byAdding2to18wrappingComponentsAA4DateVSgAA0hG0V_AISbtF': {
      const tz=calZone()
      const comps=g.objects.get(g.ptr(g.x(0)))?.value||{}
      const ms=addComponentsToDate(comps,guestDateMs(1),tz)
      const out=g.x(8)
      if(Number.isFinite(ms)) {
        g.write(out,new Uint8Array(new Float64Array([toRefSec(ms)]).buffer))
        g.put8(out+8,0)
      } else {
        g.put8(out+8,1)
      }
      return true
    }
    default: return false
  }
}
