import { services, serviceFamily, serviceValue, zoneFormatter } from './iosservices.mjs'

const calendar = serviceFamily(services.calendar_registry, services.calendar_message, services.calendar_import)
export const calendarMessage = calendar.message
export const calendarDispatch = calendar.dispatch
export const calendarInput = (g, text) => serviceValue(g, services.calendar_input, text)
export const calendarWallValue = (g, milliseconds) => serviceValue(g, services.calendar_wall_value, milliseconds)
export const calendarNextDay = (g, seconds) => serviceValue(g, services.calendar_next_day, seconds)

// The main Foundation module also uses these scalar, clock and Intl adapters.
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
    localized_date:(i,style)=>pin(new Intl.DateTimeFormat(g.options.locale,{timeZone:g.options.timeZone,...get(style)}).format(new Date(get(i)))),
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
