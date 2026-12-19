import { swift, swiftCall } from './swift-wasm.mjs'
import { Swift } from './swift.mjs'

// Each Swift suspension leaves its async context in guest memory. A resume
// enters the saved function with a fresh CPU call, never the original entry.
export class Continuations extends Swift {
  resume(waiter,registers={}) {
    return swiftCall({guest:this,waiter,registers},swift.resume_guest)
  }
  resumeOne(waiter,registers={}) {
    return swiftCall({guest:this,waiter,registers},swift.resume_one)
  }
  resumeReady() {return swiftCall({guest:this},swift.resume_ready)}
}
