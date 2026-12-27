import { swift, swiftCall } from './swift-wasm.mjs'
import { Continuations } from './continuations.mjs'
import makeIosContinuationsCore from '../wasm/ios-continuations-core.mjs'

const READY_NEXT = 1
const READY_DRAIN = 2

// A Swift task group owns its children until both the async body and the last
// child have finished. Only scheduling state lives here. The guest supplies
// the closure code, typed result buffers and all async continuation frames.
// The pure-Blood ios-continuations-core engine mirrors child slots, priority
// queues, completion-ready order and cancellation trees.
export class TaskGroups extends Continuations {
  taskGroups = new Map()
  completionOrder = 0

  constructor(uc, bytes, options) {
    super(uc, bytes, options)
    this._taskGroupIds = new WeakMap()
    this._taskChildIds = new WeakMap()
    this._taskGroupChildren = new Map()
    this._knownTaskGroups = new Set()
    this._taskGroupSerial = 1
    this._taskChildSerial = 1
  }

  taskGroupsCore() {
    if (this.continuationCore) return this.continuationCore()
    if (!this._taskGroupsCore) {
      this._taskGroupsCore = makeIosContinuationsCore({})
      this._taskGroupsCore.engine_reset()
    }
    return this._taskGroupsCore
  }

  _taskGroupId(group) {
    if (!group || typeof group !== 'object') return 0
    let id = this._taskGroupIds.get(group)
    if (id === undefined) {
      id = this._taskGroupSerial++
      this._taskGroupIds.set(group, id)
    }
    return id
  }

  _taskChildId(task) {
    if (!task || typeof task !== 'object') return 0
    let id = this._taskChildIds.get(task)
    if (id === undefined) {
      id = this._taskChildSerial++
      this._taskChildIds.set(task, id)
    }
    return id
  }

  _taskPriority(entry) {
    const priority = entry?.priority
    return Number.isSafeInteger(priority) && priority > 0 ? priority : 0
  }

  _ensureTaskGroup(group, liveGroups, depth = 0) {
    if (!group || typeof group !== 'object' || depth > 64) return 0
    const core = this.taskGroupsCore()
    const id = this._taskGroupId(group)
    if (core.group_exists(id)) return id
    let parentId = 0
    const parent = group.parent
    if (parent && typeof parent === 'object' && liveGroups?.has(parent)) {
      parentId = this._ensureTaskGroup(parent, liveGroups, depth + 1)
    }
    if (core.group_create(id, parentId, this._taskPriority(group))) return id
    if (parentId !== 0 && core.group_create(id, 0, this._taskPriority(group))) return id
    return 0
  }

  _syncTaskGroup(group, liveGroups) {
    if (!group || typeof group !== 'object') return 0
    const core = this.taskGroupsCore()
    const gid = this._ensureTaskGroup(group, liveGroups)
    if (!gid || !core.group_exists(gid)) return 0
    this._knownTaskGroups.add(gid)
    if (group.cancelled && !core.group_is_cancelled(gid)) core.group_cancel(gid)
    const children = Array.isArray(group.children) ? group.children : []
    const current = new Set()
    for (const task of children) {
      if (!task || typeof task !== 'object') continue
      const cid = this._taskChildId(task)
      if (!cid) continue
      current.add(cid)
      if (!core.child_exists(cid)) {
        if (!core.group_attach(gid, cid, this._taskPriority(task))) continue
      }
      if (task.cancelled && !core.child_cancelled(cid)) core.child_cancel(cid)
      const state = core.child_state(cid)
      const completion = Number.isSafeInteger(task.completion) && task.completion > 0 ? task.completion : 0
      if (state !== 3 && (completion > 0 || task.status === 'complete' || task.status === 'failed')) {
        if (completion > 0) core.child_complete_at(cid, completion)
        else core.child_complete(cid)
      }
    }
    const previous = this._taskGroupChildren.get(gid)
    if (previous) {
      for (const cid of previous) {
        if (!current.has(cid) && core.child_exists(cid)) core.child_consume(cid)
      }
    }
    this._taskGroupChildren.set(gid, current)
    return gid
  }

  syncTaskGroups() {
    if (!this.taskGroups) return
    const core = this.taskGroupsCore()
    const live = []
    const liveGroups = new Set()
    for (const group of this.taskGroups.values()) {
      if (!group || typeof group !== 'object') continue
      live.push(group)
      liveGroups.add(group)
    }
    const currentIds = new Set()
    for (const group of live) {
      const gid = this._syncTaskGroup(group, liveGroups)
      if (gid) currentIds.add(gid)
    }
    let progress = true
    while (progress) {
      progress = false
      for (const gid of [...this._knownTaskGroups]) {
        if (currentIds.has(gid)) continue
        const previous = this._taskGroupChildren.get(gid)
        if (previous) {
          for (const cid of previous) if (core.child_exists(cid)) core.child_consume(cid)
          this._taskGroupChildren.delete(gid)
        }
        if (core.group_exists(gid)) core.group_consume_all(gid)
        if (core.group_destroy(gid)) {
          this._knownTaskGroups.delete(gid)
          progress = true
        }
      }
    }
  }

  executeTask(task, enter) {
    try {
      return super.executeTask(task, enter)
    } finally {
      this.syncTaskGroups()
    }
  }

  groupReady({ group, mode }) {
    const core = this.taskGroupsCore()
    const liveGroups = new Set(this.taskGroups?.values?.() ?? [])
    if (group) liveGroups.add(group)
    const gid = this._syncTaskGroup(group, liveGroups)
    if (gid && core.group_exists(gid)) {
      return core.group_ready(gid, mode === 1 ? READY_NEXT : READY_DRAIN)
    }
    return swiftCall(group.children, swift.group_ready, group.children?.length ?? 0, mode === 1)
  }
}
