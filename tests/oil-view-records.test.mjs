import assert from 'node:assert/strict'
import test from 'node:test'
import { Views } from '../runtime/ios/views.mjs'
import { fileType, views, viewCall } from '../runtime/ios/views-wasm.mjs'

// Keep CPU operations observable while exercising the real view module,
// including nested synchronous callbacks into a second guest.
function runtime() {
  let next=1024
  return Object.assign(Object.create(Views.prototype),{
    activeView:0,views:[],tree:[],modifiers:[],sheets:[],actions:new Map(),
    tasks:[],startedModifiers:new Map(),waiters:[],objects:new Map(),options:{},
    typesByAddress:new Map(),page:{type:'Body',elements:[]},
    alloc:size=>next+=size,rel:p=>p+8,u32:()=>24,resultBuffer:()=>128,
    read:p=>Uint8Array.of(p),typeAt:()=>({name:'Si'}),
    object(name,value) {
      const id=next++
      this.objects.set(id,{name,value})
      return id
    },
  })
}

test('each keyed occurrence consumes one prior task, while an unkeyed slot launches once',()=>{
  const guest=runtime()
  function render(...keys) {
    guest.modifiers=keys.map(value=>({name:'task',desc:16,context:value,slot:value?'row':'body',
      id:value?{meta:1,size:1,value}:undefined}))
    guest.tasksChanged=true
    guest.reconcileTasks()
  }
  render(1,1,2,0,0)
  assert.equal(guest.tasks.length,4)
  const [first,second,other,unkeyed]=guest.tasks
  render(2,1,1,0)
  assert.deepEqual(guest.startedModifiers.get('row').map(entry=>entry.task),[other,first,second])
  assert.equal(guest.startedModifiers.get('body')[0].task,unkeyed)
  assert.equal(guest.tasks.length,4)
  guest.dirty=true
  render(1)
  assert.equal(second.cancelled,true)
  assert.equal(other.cancelled,true)
  assert.equal(first.cancelled,undefined)
  assert.equal(unkeyed.cancelled,undefined)
  guest.dirty=false
  render(1)
  assert.equal(unkeyed.cancelled,true)
  assert.equal(guest.startedModifiers.has('body'),false)
})

test('resuming cancelled sleepers may mutate the waiter list without skipping its next entry',()=>{
  const guest=runtime(),resumed=[]
  const stopped=[{viewTask:true},{viewTask:true}],detached={cancelled:true}
  guest.tasks=[...stopped,detached]
  guest.startedModifiers.set('gone',stopped.map(task=>({task})))
  guest.waiters=guest.tasks.map(task=>({task,reason:'sleep'}))
  guest.resumeOne=(waiter,registers)=>{
    assert.equal(guest.objects.get(registers[20]).value.code,3072)
    guest.waiters.splice(guest.waiters.indexOf(waiter),1)
    waiter.task.status='complete'
    resumed.push(waiter.task)
  }
  guest.tasksChanged=true
  guest.reconcileTasks()
  assert.deepEqual(resumed,stopped)
  assert.deepEqual(guest.tasks,[detached])
  assert.equal(guest.waiters[0].task,detached)
})

test('refresh skips stale IDs, hidden columns, absent owners and lower sheets',()=>{
  const guest=runtime()
  guest.sheets.push({})
  guest.tree=[{refreshID:1},{refreshID:2,columnWidth:0},{refreshID:3}]
  function refresh(owner,refreshID,level=1) {
    return {name:'refresh',level,refreshID,owner,desc:64,context:refreshID}
  }
  guest.modifiers=[refresh(0,1),refresh(1,2),refresh(2,3,0),refresh(2,4),refresh(undefined,1)]
  let advances=0
  guest.advance=()=>advances++
  for(const id of [2,3,4,-1,NaN,0.5])guest.pullRefresh(id)
  assert.equal(advances,0)
  guest.modifiers[4].context=999
  guest.pullRefresh()
  assert.equal(advances,1)
  assert.equal(guest.tasks[0].context,1)
  guest.menu={}
  guest.pullRefresh(1)
  assert.equal(advances,1)
})

test('a change callback can queue the next pass against committed occurrences at a repeated site',()=>{
  const guest=runtime(),view={},calls=[]
  function record(value) {
    guest.recordChange(view,{site:1,action:21,context:77,initial:true,args:2,meta:3,value,size:1})
  }
  guest.call=(action,regs)=>{
    assert.equal(action,21)
    calls.push([regs[0],regs[1],regs[20]])
    if(calls.length===1) {
      record(4)
      record(6)
    }
  }
  record(4)
  record(5)
  guest.deliverChanges(view)
  assert.deepEqual(calls,[[4,4,77],[5,5,77]])
  guest.deliverChanges(view)
  assert.deepEqual(calls.at(-1),[5,6,77])
  assert.equal(calls.length,3)
  assert.deepEqual([...view.changes.values()][0],[{meta:3,value:4,size:1},{meta:3,value:6,size:1}])
})

test('a nested menu failure cannot consume outer commands or reuse retired action IDs',()=>{
  const outer=runtime(),inner=runtime()
  const text='🙂 λ'.repeat(20000)
  outer.field('field',7,'Existing','')
  const page=outer.page
  outer.activeView=5
  inner.call=()=>{
    inner.field('field',9,'Temporary','')
    throw new Error('guest error')
  }
  outer.call=()=>{
    assert.equal(outer.activeView,0)
    outer.field('field',11,text,'')
    assert.throws(()=>inner.openMenu({action:50}),/guest error/)
    outer.field('field',12,'Last',text)
  }
  outer.openMenu({action:30,owner:0})
  assert.equal(outer.activeView,5)
  assert.equal(outer.page,page)
  assert.equal(outer.menu.elements[0].text,text)
  assert.equal(outer.menu.elements[1].value,text)
  const ids=outer.menu.elements.map(node=>node.action)
  assert.ok(ids[0]>2**32)
  assert.equal(ids[1],ids[0]+1)
  assert.equal(inner.actions.size,0)
  outer.closeMenu()
  assert.deepEqual([...outer.actions.keys()],[1])
  outer.openMenu({action:30,owner:0})
  assert.equal(outer.menu.elements[0].action,ids[1]+1)
})

test('conditional payloads deduplicate only within the current row and owner',()=>{
  const guest=runtime(),type={desc:12,name:'Card'}
  guest.descriptors=new Map([[12,type]])
  guest.conformances=new Map([[12,new Map([['_$s7SwiftUI4ViewMp',100]])]])
  const ref={key:'[Storage]y[Card][Text]_G',parts:[{name:'Storage'},{name:'Card',ref:12},{name:'Text'}]}
  guest.typeAt=()=>({typeref:ref,identityOffset:0})
  guest.resolveType=()=>18
  guest.captureView=(meta,value)=>!!guest.views.push({type,meta,value,parent:guest.activeView})
  guest.strAt=p=>'row-'+p
  guest.splitLayout=[]
  guest.payload(101,9,0)
  guest.payload(102,9,0)
  guest.payloadStart=1
  guest.payload(103,9,0)
  guest.activeView=8
  guest.payload(104,9,0)
  guest.payload(105,9,1)
  assert.deepEqual(guest.views.map(v=>v.navigationKey),['row-101','row-103','row-104'])
  assert.equal(ref.payloadChoices.get(1),0)
})

test('share previews retain large Unicode text privately and expose only HTTP origins',()=>{
  const guest=runtime(),text='👋'.repeat(40000)
  guest.presentShare({share:text})
  assert.equal(guest.alert.message,'Text (80000 characters)')
  assert.equal(guest.pendingShare.value,text)
  const key=guest.alert.elements[0].action
  guest.presentShare({share:'mailto:person@example.invalid?body=private',link:true})
  assert.equal(guest.alert.message,'Link')
  assert.equal(guest.alert.elements[0].action,key+2)
  guest.presentShare({share:'https://example.invalid/a/private/path?q=123',link:true})
  assert.equal(guest.alert.message,'https://example.invalid')
})

test('a file picker validates the whole request and retains an independent byte snapshot',()=>{
  const guest=runtime(),words=new Map()
  const picker={name:'picker',level:0,id:4,kind:'file',binding:32,accept:['text/plain'],
    limit:1,shown:true,callback:600,context:700}
  guest.modifiers.push(picker)
  guest.states=new Map([[32,{value:64,view:0}]])
  guest.begin=()=>{}
  guest.invalidateView=()=>{}
  guest.copy=(p,q)=>words.set(p,words.get(q))
  guest.put=(p,n)=>words.set(p,Number(n))
  let selected
  guest.call=(fn,args)=>{
    assert.equal(fn,600)
    assert.equal(args[20],700)
    selected=guest.objects.get(words.get(args[0]))
  }
  const file={name:'C:\\fixtures\\note 📝.TXT',bytes:Uint8Array.of(1,2)}
  assert.throws(()=>guest.pickerResult(4,{length:'invalid'}),/selection count/)
  assert.throws(()=>guest.pickerResult(4,[{...file,bytes:[1,2]}]),/8 MiB/)
  assert.equal(picker.shown,true)
  assert.equal(guest.pickerResult(4,[file]),true)
  file.bytes.fill(9)
  assert.equal(selected.value,'file:///guest/Imports/4/0/note%20%F0%9F%93%9D.TXT')
  assert.equal(selected.selection.type.mime,'text/plain')
  assert.deepEqual(selected.selection.bytes,Uint8Array.of(1,2))
  assert.equal(words.get(64),0)
})

test('uniform types canonicalize known extensions, preserve unknown labels and enforce the parent',()=>{
  const guest=runtime()
  assert.deepEqual(fileType('markdown','image/png'),{id:'net.daringfireball.markdown',mime:'text/markdown',ext:'md'})
  assert.deepEqual(fileType('data'),{id:'public.data',mime:undefined,ext:undefined})
  const long='𐍈'.repeat(40_000)
  assert.deepEqual(fileType(long,'application/example'),{id:'public.data',mime:'application/example',ext:long})
  const named=(key,parent=0,getter=false)=>viewCall(guest,views.named_type,key,parent,getter)
  const image=named('image',0,true),text=named('text',0,true)
  assert.deepEqual(guest.property(named('jpeg',image)),{id:'public.jpeg',mime:'image/jpeg',ext:'jpg'})
  assert.equal(named('jpeg',text),0)
  assert.equal(named('custom',0,true),0)
  assert.equal(named('a/b'),0)
  assert.deepEqual(guest.property(named('custom')),{id:'public.data',ext:'custom',mime:''})
})

test('a picker snapshot isolates the original filters and rejects a stale ID before validation',()=>{
  const guest=runtime()
  const picker={name:'picker',shown:true,id:4,level:0,kind:'photo',accept:['image/*'],multiple:false,limit:1,callback:900}
  guest.modifiers.push(picker)
  const snapshot=guest.picker
  assert.deepEqual(snapshot,{id:4,kind:'photo',accept:['image/*'],multiple:false,limit:1})
  snapshot.accept.push('text/plain')
  assert.deepEqual(guest.picker.accept,['image/*'])
  assert.equal(guest.pickerResult('4',null),false)
  assert.equal(picker.shown,true)
  assert.throws(()=>guest.pickerResult(4,[{name:'a.txt',bytes:new Uint8Array()}]),/not accepted/)
})

test('reader specialization publishes native offsets and shares an existing parameter typeref',()=>{
  const guest=runtime(),writes=[]
  const type={name:'Shelf',desc:36,kind:17,flags:128,offsets:48}
  const key='[Shelf]y[_ConditionalContent]y[Tile][Text]GG'
  const parts=[{ref:36},{name:'_ConditionalContent'},{name:'Tile'},{name:'Text'}]
  const argument={},meta=128
  guest.typesByAddress.set(96,argument)
  Object.assign(guest,{
    descriptors:new Map([[36,type]]),conformances:new Map([[36,new Map([['_$s7SwiftUI4ViewMp',1]])]]),
    fields:()=>[{type:0},{type:1}],typeName:i=>({key:i?'[Binding]ySiSgG':'xSic'}),
    oil:{layout(fields,isClass){
      assert.equal(isClass,false)
      assert.deepEqual(fields,[{size:16,mask:7},{size:25,mask:7}])
      return {size:41,offsets:[0,16]}
    }},
    frameworkType(name,base,size) {
      assert.equal(name,'_ConditionalContent<[_ConditionalContent]y[Tile][Text]G>')
      assert.deepEqual([base,size],[0,512])
      return 96
    },
    makeVWT:(...args)=>writes.push(['witness',...args]),ptr:p=>p+1000,
    put:(...args)=>writes.push(['put',...args]),put32:(...args)=>writes.push(['put32',...args]),
  })
  const resolve=()=>{
    const ref={key,parts},entry={typeref:ref,key:'stable'}
    viewCall({guest,entry,ref},views.view_layout,meta,key,type.name,0)
    assert.deepEqual([entry.key,entry.readerParameter,entry.size],['stable',96,41])
  }
  resolve()
  assert.deepEqual(writes,[['witness',41,1120],['put',144,96,0],['put32',176,0,16]])
  assert.equal(guest.readerSpecializations.get('36/96'),meta)
  const original=argument.typeref
  assert.deepEqual(original,{key:'[_ConditionalContent]y[Tile][Text]G',parts:parts.slice(1)})
  resolve()
  assert.equal(argument.typeref,original)
})
