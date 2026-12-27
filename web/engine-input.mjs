import { makeEngine } from '../runtime/engines.mjs'
import makeWebWorkersCore from '../runtime/wasm/web-workers-core.mjs'

const core=makeWebWorkersCore({})
const firstFrameLimit=Number(core.first_frame_limit()), sampleLimit=Number(core.sample_limit())

// Dispatch in the engine's own DOM realm and keep a press attached to the
// canvas which received it even if a component remounts before release.
/**
 * @param {() => HTMLCanvasElement | null | undefined} canvas
 * @param {() => import('./types').Display} display
 * @param {boolean} game
 */
export function browserInput(canvas,display,game) {
  /** @type {HTMLCanvasElement | null | undefined} */
  let target
  const oil=makeEngine({
    dispatch(name,pointerType,pointerId,x,y,button,buttons,movementX,movementY,isPrimary) {
      const view=target?.ownerDocument.defaultView
      if (!target || !view) return
      const init={view,bubbles:true,cancelable:true,button,buttons,clientX:x/1e6,clientY:y/1e6,movementX,movementY}
      target.dispatchEvent(pointerType ? new view.PointerEvent(name,{...init,pointerType,pointerId,isPrimary}) :
        new view.MouseEvent(name,init))
    },
    dispatch_touch(name,identifier,x,y,pressed,other,otherX,otherY) {
      const view=target?.ownerDocument.defaultView
      if (!target || !view) return
      const contact=(identifier,x,y,held)=>{
        const clientX=x/1e6,clientY=y/1e6
        return new view.Touch({identifier,target,clientX,clientY,pageX:clientX+view.scrollX,pageY:clientY+view.scrollY,
          screenX:clientX+view.screenX,screenY:clientY+view.screenY,radiusX:8,radiusY:8,force:held?0.5:0})
      }
      const finger=contact(identifier,x,y,pressed)
      const touches=pressed?[finger]:[]
      // Keep the list in slot order even when only the second stick moves.
      if (other) {
        const held=contact(other,otherX,otherY,true)
        if (other<identifier) touches.unshift(held)
        else touches.push(held)
      }
      target.dispatchEvent(new view.TouchEvent(name,{view,bubbles:true,cancelable:true,
        touches,targetTouches:touches,changedTouches:[finger]}))
    },
  })
  const multiTouch=()=>oil.browser_multi_touch(game)
  const releaseTarget=()=>{if (!oil.browser_held()) target=undefined}

  // Unity can overwrite Began with a move or lift before the game samples
  // input. Keep each simulated down visible for one game frame on hosts
  // without touch hardware. Only the outer host reports the real capability.
  const desktop=game && globalThis.navigator?.maxTouchPoints===0
  const presses=new Map()
  let batch
  const clearBatch=()=>{
    if (batch) clearTimeout(batch.timer)
    batch=undefined
  }
  const deliver=(action,point,second)=>{
    if (action==='up') presses.delete(second)
    const m=display()
    const b=game?target.getBoundingClientRect():{top:0,left:0,width:m.width,height:m.height}
    oil.browser_input(core.touch_action(action),game,
      core.normalize_coordinate(point.x),core.normalize_coordinate(point.y),
      core.normalize_pixel(m.px),core.normalize_pixel(m.py),
      core.normalize_offset(b.left),core.normalize_offset(b.top),
      core.normalize_dimension(b.width),core.normalize_dimension(b.height),second)
    if (action==='up') releaseTarget()
  }
  const inputFrame=()=>{
    if (!batch) return
    const {events}=batch
    clearBatch()
    for (const press of presses.values()) press.wait=false
    for (const {action,point,second,press} of events) {
      // A listener may cancel or replace either contact during dispatch.
      if (presses.get(second)===press) deliver(action,point,second)
    }
  }
  const cancelContact=second=>{
    presses.delete(second)
    if (!core.cancel_keeps_batch(!!presses.get(!second)?.wait)) clearBatch()
    oil.cancel_browser_contact(game,second)
    releaseTarget()
  }
  const send=(rawAction,point,second)=>{
    const action=core.normalize_action(rawAction)
    if (action==='cancel') return cancelContact(second)
    if (action==='down') {
      // A new gesture must not overlap a lift waiting for its first frame.
      if (core.press_should_flush(!!presses.get(second)?.ended,!!presses.get(!second)?.ended)) inputFrame()
      if (presses.has(second)) return
      if (!target) {
        if (second && !multiTouch()) return
        target=canvas()
        if (game) target?.focus({preventScroll:true})
      }
      if (core.batch_allowed(game,desktop,multiTouch(),oil.surface_active(),!!target)) {
        if (!batch) {
          const next=batch={events:[],deadline:performance.now()+firstFrameLimit}
          next.timer=setTimeout(()=>{if (batch===next) inputFrame()},firstFrameLimit)
        }
        presses.set(second,{wait:true})
      }
    } else {
      const press=presses.get(second)
      if (press?.wait) {
        const step=core.wait_step(!!press.ended,core.touch_action(action))
        if (step===0) return
        if (step===2) press.ended=true
        batch.events.push({action,point:{x:point.x,y:point.y},second,press})
        if (core.batch_should_flush(batch.events.length,performance.now(),batch.deadline)) inputFrame()
        return
      }
    }
    if (target) deliver(action,point,second)
  }
  /** @type {import('./types').Touch} */
  const touch=(action,point)=>send(action,point,false)
  /** @type {(action:'down'|'move'|'up'|'cancel',point:import('./types').Point)=>void} */
  const secondTouch=(action,point)=>send(action,point,true)
  return {oil,inputFrame,touch,multiTouch,secondTouch,cancelFirst:()=>cancelContact(false),
    cancel(){clearBatch();presses.clear();oil.cancel_browser_input(game);releaseTarget()}}
}
