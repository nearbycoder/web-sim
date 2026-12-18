import { Swift } from './swift.mjs'
import { hex } from './image.mjs'

// Each Swift suspension leaves its async context in guest memory. A resume
// enters the saved function with a fresh CPU call, never the original entry.
export class Continuations extends Swift {
  resume(waiter,registers={}) {
    if(!waiter?.task || !this.waiters.includes(waiter))return false
    this.begin()
    if(!this.resumeOne(waiter,registers))return false
    this.resumeReady()
    return true
  }
  resumeOne(waiter,registers={}) {
    const {task,frame,reason,dependency}=waiter
    const index=this.waiters.indexOf(waiter)
    if(index<0 || task?.status!=='waiting')return false
    if(reason==='task' && dependency?.status!=='complete')return false
    const state=reason==='continuation'?this.continuations.get(frame):undefined
    if(reason==='continuation' && !state?.done)return false
    const address=waiter.resume??this.ptr(frame+8)
    this.waiters.splice(index,1)
    if(state)this.continuations.delete(frame)
    const parent=this.currentTask
    this.currentTask=task
    task.status='running'
    try {
      if(waiter.resultSize)this.copy(waiter.out,dependency.result,waiter.resultSize)
      // async let provides the resume function directly. Other operations
      // store it in the second word of the context. Swift async errors use
      // x20, while x21 must be clear for ordinary throwing functions.
      this.call(address,{0:waiter.out??0,20:state?.error??0,21:0,...registers,22:frame})
      if(task.status==='running')task.status='complete'
    } catch(error) {
      task.status='failed'
      throw error
    } finally {
      this.currentTask=parent
    }
    this.info('task.'+task.status,{address:hex(task.address)})
    return true
  }
  // A callback can finish a checked continuation, which in turn finishes a
  // task awaited by multiple parents. Process this chain without recursing.
  resumeReady() {
    let count=0
    for(;;) {
      const waiter=this.waiters.find(w=>w.task?.status==='waiting' && (
        w.reason==='task' && w.dependency?.status==='complete' ||
        w.reason==='continuation' && this.continuations.get(w.frame)?.done))
      if(!waiter || !this.resumeOne(waiter))return count
      count++
    }
  }
  permissionResult(permission,granted) {
    const pending=this.waiters.filter(w=>w.reason==='continuation' && w.task?.permission?.permission===permission)
    if(!pending.length)return 0
    this.begin()
    this.options.permissions={...this.options.permissions,[permission]:granted?'granted':'denied'}
    const parent=this.currentTask
    for(const {task} of pending) {
      const {block}=task.permission
      delete task.permission
      this.currentTask=task
      try {
        // Let the app's completion block perform its own checked resume and
        // write the correctly typed result into the continuation output.
        this.call(this.ptr(block+16),{0:block,1:+granted,2:0,21:0})
      } finally {
        this.currentTask=parent
      }
    }
    return this.resumeReady()
  }
}
