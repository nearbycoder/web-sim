import { swift, swiftCall } from './swift-wasm.mjs'
import { Continuations } from './continuations.mjs'

// A Swift task group owns its children until both the async body and the last
// child have finished. Only scheduling state lives here. The guest supplies
// the closure code, typed result buffers and all async continuation frames.
export class TaskGroups extends Continuations {
  taskGroups=new Map()
  completionOrder=0

  groupReady({group,mode}) {
    return swiftCall(group.children,swift.group_ready,group.children.length,mode===1)
  }
}
