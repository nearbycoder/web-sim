import { makeEngine } from '../runtime/engines.mjs'
import { deviceRules } from '../runtime/devices.mjs'

const milli=(value)=>Math.round(value*1000)

// Dispatch in the engine's own DOM realm and keep a press attached to the
// canvas which received it even if a component remounts before release.
/**
 * @param {() => HTMLCanvasElement | null | undefined} canvas
 * @param {() => import('./types').Display} display
 * @param {boolean} mouse
 */
export function browserInput(canvas,display,mouse) {
  /** @type {HTMLCanvasElement | null | undefined} */
  let target
  const oil=makeEngine({
    dispatch(name,pointerType,pointerId,x,y,button,buttons) {
      const view=target?.ownerDocument.defaultView
      if (!target || !view) return
      const init={view,bubbles:true,cancelable:true,button,buttons,clientX:x/1e6,clientY:y/1e6}
      target.dispatchEvent(pointerType ? new view.PointerEvent(name,{...init,pointerType,pointerId,isPrimary:true}) :
        new view.MouseEvent(name,init))
    },
  })
  /** @type {import('./types').Touch} */
  const touch=(action,point)=>{
    if (action==='down') {
      target=canvas()
      if (mouse) target?.focus({preventScroll:true})
    }
    if (!target) return
    const m=display()
    const b=mouse?target.getBoundingClientRect():{top:0,left:0,width:m.width,height:m.height}
    oil.browser_input(deviceRules.touch_action(action),mouse,milli(point.x),milli(point.y),m.px,m.py,
      milli(b.left),milli(b.top),milli(b.width),milli(b.height))
    if (action==='up') target=undefined
  }
  return {oil,touch,cancel(){oil.cancel_browser_input(mouse);target=undefined}}
}
