import { swift, swiftCall } from './swift-wasm.mjs'
import { Swift } from './swift.mjs'
import makeIosContinuationsCore from '../wasm/ios-continuations-core.mjs'

// Each Swift suspension leaves its async context in guest memory. A resume
// enters the saved function with a fresh CPU call, never the original entry.
// The pure-Blood ios-continuations-core engine validates pending/resumed/
// cancelled transitions and rejects double resumes before the guest runs.
export class Continuations extends Swift {
  constructor(uc, bytes, options) {
    super(uc, bytes, options)
    this._continuationIds = new WeakMap()
    this._continuationPending = new Map()
    this._continuationDone = new WeakSet()
    this._continuationSerial = 1
  }

  continuationCore() {
    if (!this._iosContinuationsCore) {
      this._iosContinuationsCore = makeIosContinuationsCore({})
      this._iosContinuationsCore.engine_reset()
    }
    return this._iosContinuationsCore
  }

  _continuationId(waiter) {
    let id = this._continuationIds.get(waiter)
    if (id !== undefined) return id
    const core = this.continuationCore()
    for (let attempt = 0; attempt < 512; attempt++) {
      id = this._continuationSerial++
      if (this._continuationSerial > 0x7fffffff) this._continuationSerial = 1
      if (core.continuation_open(id)) {
        this._continuationIds.set(waiter, id)
        this._continuationPending.set(waiter, id)
        return id
      }
    }
    return 0
  }

  _finishContinuation(waiter) {
    const id = this._continuationPending.get(waiter) ?? this._continuationIds.get(waiter)
    this._continuationPending.delete(waiter)
    if (id !== undefined) {
      const core = this.continuationCore()
      if (core.continuation_can_resume(id)) core.continuation_resume(id)
      this._continuationDone.add(waiter)
    }
  }

  _resume(waiter, registers, action) {
    const core = this.continuationCore()
    if (waiter && typeof waiter === 'object') {
      if (this._continuationDone.has(waiter)) {
        const id = this._continuationIds.get(waiter)
        if (id !== undefined) core.continuation_resume(id)
        return false
      }
      const id = this._continuationId(waiter)
      if (id !== 0 && !core.continuation_can_resume(id)) return false
      const result = swiftCall({ guest: this, waiter, registers }, action)
      if (result && id !== 0) this._finishContinuation(waiter)
      else if (id !== 0 && !this.waiters?.includes(waiter)) {
        // The waiter was discarded before completion; retire its pending slot.
        if (core.continuation_can_resume(id)) core.continuation_cancel(id)
        this._continuationPending.delete(waiter)
      }
      return result
    }
    return swiftCall({ guest: this, waiter, registers }, action)
  }

  resume(waiter, registers = {}) {
    return this._resume(waiter, registers, swift.resume_guest)
  }

  resumeOne(waiter, registers = {}) {
    return this._resume(waiter, registers, swift.resume_one)
  }

  resumeReady() {
    const result = swiftCall({ guest: this }, swift.resume_ready)
    if (this._continuationPending?.size) {
      const active = this.waiters
      for (const waiter of [...this._continuationPending.keys()]) {
        if (!active?.includes(waiter)) this._finishContinuation(waiter)
      }
    }
    return result
  }

  // Cancelling a waiter makes its continuation terminal. Pending entries are
  // removed from the scheduler queue; completed ones cannot be resumed again.
  cancelWaiter(waiter) {
    if (!waiter || typeof waiter !== 'object') return false
    if (this._continuationDone.has(waiter)) return false
    const id = this._continuationId(waiter)
    if (!id) return false
    const core = this.continuationCore()
    if (!core.continuation_cancel(id)) return false
    this._continuationPending.delete(waiter)
    const index = this.waiters?.indexOf(waiter) ?? -1
    if (index >= 0) this.waiters.splice(index, 1)
    return true
  }

  continuationState(waiter) {
    const id = waiter && typeof waiter === 'object' ? this._continuationIds.get(waiter) : undefined
    return id === undefined ? 0 : this.continuationCore().continuation_state(id)
  }
}
