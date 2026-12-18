import { Clipboard } from './clipboard.mjs'

const epoch=978307200

// A Calendar is a value. A time zone change replaces this copy's handle,
// leaving any other Calendar made from the same value untouched.
export class Calendar extends Clipboard {
  calendarDate(p) {
    return new Date((this.view(p,8).getFloat64(0,true)+epoch)*1000)
  }
  calendarZone() {
    return this.objects.get(this.ptr(this.x(20)))?.value?.timeZone
  }
  dispatch(name) {
    switch(name) {
      case '_$s10Foundation8CalendarV7currentACvgZ':
      case '_$s10Foundation8CalendarV10identifierA2C10IdentifierOh_tcfC':{
        const timeZone=this.options.timeZone||Intl.DateTimeFormat().resolvedOptions().timeZone
        return this.put(this.x(8),this.object('NSCalendar',{timeZone}))
      }
      case '_$s10Foundation8CalendarV8timeZoneAA04TimeD0Vvg':
        return this.put(this.x(8),this.object('NSTimeZone',this.calendarZone()))
      case '_$s10Foundation8CalendarV8timeZoneAA04TimeD0Vvs':{
        const timeZone=this.objects.get(this.ptr(this.x(0)))?.value
        return this.put(this.x(20),this.object('NSCalendar',{timeZone}))
      }
      case '_$s10Foundation8CalendarV13isDateInTodayySbAA0D0VF':
      case '_$s10Foundation8CalendarV6isDate_11inSameDayAsSbAA0D0V_AGtF':{
        const day=new Intl.DateTimeFormat('en-US-u-ca-gregory',{timeZone:this.calendarZone()})
        const other=name.includes('Today')?new Date():this.calendarDate(this.x(1))
        return this.ret(+(day.format(this.calendarDate(this.x(0)))===day.format(other)))
      }
    }
    return super.dispatch(name)
  }
}
