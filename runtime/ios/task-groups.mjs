import { Continuations } from './continuations.mjs'

// A Swift task group owns its children until both the async body and the last
// child have finished. Only scheduling state lives here. The guest supplies
// the closure code, typed result buffers and all async continuation frames.
export class TaskGroups extends Continuations {
  taskGroups=new Map()
  completionOrder=0

  createGroup(handle,type) {
    if(this.taskGroups.has(handle))throw new Error('Duplicate Swift task group')
    if(this.names.get(type-8)==='_$sytN')type=this.frameworkType('yt')
    const group={handle,type,children:[],cancelled:!!this.currentTask?.cancelled}
    this.taskGroups.set(handle,group)
    return group
  }
  withTaskGroup(name) {
    const arg=name.includes('9isolation')?5:3
    const desc=this.x(arg),context=this.x(arg+1)
    const group=this.createGroup(this.alloc(8),this.x(1))
    group.parent=this.x(22)
    group.frame=this.alloc(Math.max(16,this.u32(desc+4)))
    group.throwing=name.includes('Throwing')
    const slot=this.alloc(8)
    this.put(slot,group.handle)
    this.put(group.frame,group.parent,this.symbol('task.group.finish'))
    // Pass through x0, the original return buffer. x1 holds inout TaskGroup.
    this.reg(1,slot)
    this.reg(20,context)
    this.reg(21,0)
    this.reg(22,group.frame)
    this.continuation=this.rel(desc)
  }
  groupForTask() {
    // Swift passes TaskGroupTaskOptionRecord in the linked options list.
    for(let p=this.x(1),i=0;p&&i<32;p=this.ptr(p+8),i++) {
      if(this.u32(p)===1)return this.taskGroups.get(this.ptr(p+16))
    }
  }
  cancelGroup(group) {
    group.cancelled=true
    for(const task of group.children)task.cancelled=true
  }
  // Optional<T> has a separate tag only when T has no spare representations.
  // For a tuple Swift uses the member with the most extra inhabitants. Use
  // that member's actual value witness to produce the nil bit pattern.
  optionalLayout(meta) {
    const fields=this.ptr(meta)===0x301?this.ptr(meta+8):0
    if(fields>1024)throw new Error('Swift tuple exceeds the element limit')
    const layout={size:this.sizeOf(meta),extra:0}
    for(let i=0;i<Math.max(1,fields);i++) {
      const type=fields?this.ptr(meta+24+i*16):meta
      const vwt=this.ptr(type-8),info=this.typesByAddress.get(type)
      const bool=info?.name==='Sb'||info?.name==='Bool'
      const ref=info?.kind===16||/^(?:SS|String|Array|Set|Dictionary)$|^(?:Say|SDy|Shy)/.test(info?.name)
      const extra=bool?254:ref?1:this.u32(vwt+84)
      if(extra>layout.extra)Object.assign(layout,{type,extra,bool,ref,
        offset:fields?this.ptr(meta+32+i*16):0,witness:this.ptr(vwt+56)})
    }
    return layout
  }
  groupResult(group,out,task) {
    this.writeOptional(group.layout??=this.optionalLayout(group.type),out,task?.result)
  }
  writeOptional({size,extra,type,offset,witness,bool,ref},out,source) {
    if(source)this.copy(out,source,size)
    else this.write(out,new Uint8Array(size))
    if(!extra)this.put8(out+size,+!source)
    else if(!source&&!ref) {
      if(bool)this.put8(out+offset,2)
      else this.call(witness,{0:out+offset,1:1,2:1,3:type})
    }
  }
  groupReady({group,mode}) {
    return group.children.every(t=>t.status==='complete') ||
      mode==='next'&&group.children.some(t=>t.status==='complete')
  }
  groupReply({group,mode,out,iterator,throwing}) {
    if(mode==='next') {
      const child=group.children.reduce((first,t)=>t.status==='complete'&&
        (!first||t.completion<first.completion)?t:first,undefined)
      if(child)group.children.splice(group.children.indexOf(child),1)
      const error=throwing&&child?.error||0
      if(!error)this.groupResult(group,out,child)
      if((!child||error)&&iterator)this.put8(iterator+8,1)
      return {20:error}
    }
    const error=group.error||throwing&&group.children.find(t=>t.error)?.error||0
    group.children.length=0
    if(mode==='finish')this.taskGroups.delete(group.handle)
    return {20:error}
  }
  groupWait(group,mode,iterator=0,throwing=false) {
    if(!group)throw new Error('No active Swift task group')
    const state={group,mode,iterator,throwing,out:this.x(0)}
    if(iterator&&this.byte(iterator+8)) {
      this.groupResult(group,state.out)
      this.reg(20,0)
    } else {
      for(const task of group.children)if(!task.status)this.runTask(task)
      if(!this.groupReady(state)) {
        this.suspend('group')
        Object.assign(this.waiters.at(-1),state)
        return
      }
      this.reg(20,this.groupReply(state)[20])
    }
    this.reg(21,0)
    this.continuation=this.ptr(this.x(22)+8)
  }
  resumeOne(waiter,registers) {
    if(waiter.reason==='group') {
      if(!this.waiters.includes(waiter)||!this.groupReady(waiter))return false
      registers=this.groupReply(waiter)
    }
    return super.resumeOne(waiter,registers)
  }
  resumeReady() {
    let count=0
    for(;;) {
      count+=super.resumeReady()
      const next=this.waiters.find(w=>w.reason==='group'&&this.groupReady(w))
      if(!next||!this.resumeOne(next))return count
      count++
    }
  }

  dispatch(name) {
    if(/^_\$ss(?:13with|21withThrowing)TaskGroup2of9returning/.test(name))return this.withTaskGroup(name)
    switch(name) {
      case 'task.group.finish':{
        const group=[...this.taskGroups.values()].find(g=>g.frame===this.x(22))
        if(!group)throw new Error('Invalid Swift task group return')
        if(group.throwing&&this.x(20)) {
          group.error=this.x(20)
          this.cancelGroup(group)
        }
        this.reg(22,group.parent)
        return this.groupWait(group,'finish')
      }
      case 'task.group.complete':
        this.currentTask.error=this.x(20)
        this.currentTask.completion=++this.completionOrder
        this.continuation=this.returnAddress
        return
      case '_swift_task_create':{
        const group=this.taskGroups.size&&this.groupForTask()
        super.dispatch(name)
        if(group) {
          const task=this.tasks.at(-1)
          task.result=this.alloc(Math.max(8,this.sizeOf(group.type)))
          task.returnAddress=this.symbol('task.group.complete')
          task.cancelled=group.cancelled
          group.children.push(task)
        }
        return
      }
      // Optimized Swift inlines withTaskGroup and allocates group storage
      // directly in the parent frame, bypassing the standard library body.
      case '_swift_taskGroup_initialize':this.createGroup(this.x(0),this.x(1));return
      case '_swift_taskGroup_initializeWithFlags':this.createGroup(this.x(1),this.x(2));return
      case '_swift_taskGroup_destroy':this.taskGroups.delete(this.x(0));return
      case '_swift_taskGroup_wait_next_throwing':return this.groupWait(this.taskGroups.get(this.x(1)),'next',0,true)
      case '_swift_taskGroup_addPending':return this.ret(+(!!this.x(1)||!this.taskGroups.get(this.x(0))?.cancelled))
      case '_swift_taskGroup_isEmpty':case '_$sScG7isEmptySbvg':case '_$sScg7isEmptySbvg':
        return this.ret(+!this.taskGroups.get(this.x(0))?.children.length)
      case '_swift_taskGroup_isCancelled':case '_$sScG11isCancelledSbvg':case '_$sScg11isCancelledSbvg':
        return this.ret(+!!this.taskGroups.get(this.x(0))?.cancelled)
      case '_swift_taskGroup_cancelAll':case '_$sScG9cancelAllyyF':case '_$sScg9cancelAllyyF':
        return this.cancelGroup(this.taskGroups.get(this.x(0)))
    }
    if(/^_\$sSc[Gg]17makeAsyncIterator/.test(name)) {
      this.put(this.x(8),this.x(0))
      this.put8(this.x(8)+8,0)
      return
    }
    if(/^_\$sSc[Gg](?:8IteratorV)?4next/.test(name)) {
      const self=this.x(20)
      return this.groupWait(this.taskGroups.get(this.ptr(self)),'next',name.includes('Iterator')?self:0,name.startsWith('_$sScg'))
    }
    if(/^_\$sSc[Gg](?:22awaitAllRemainingTasks|11_waitForAll)/.test(name))
      return this.groupWait(this.taskGroups.get(this.ptr(this.x(20))),'drain',0,name.includes('_waitForAll'))
    return super.dispatch(name)
  }
}
