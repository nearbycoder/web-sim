import test from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {buildSync} from 'esbuild'
import makePrompt from '../runtime/wasm/fileprompt.mjs'
import makeHost from '../runtime/wasm/dexhost.mjs'

const bundle=buildSync({entryPoints:['web/dex-picker.ts'],bundle:true,format:'iife',globalName:'ui',write:false}).outputFiles[0].text
const MiB=1048576
const request={id:8,kind:'document',multiple:true,limit:16,accept:['*/*'],maxBytes:MiB,maxTotalBytes:4*MiB}

function start(initial=request) {
  const queue=[],replies=[],dialogs=[],notices=[]
  function createElement(tag) {
    return {tag,children:[],attrs:{},open:false,dataset:{},value:'',
      setAttribute(k,v){this.attrs[k]=v},
      append(...nodes){this.children.push(...nodes)},
      appendChild(child){this.children.push(child)},
      showModal(){this.open=true},
      close(){this.open=false},
      remove(){this.removed=true}}
  }
  const ctx={document:{createElement,createElementNS:(ns,tag)=>createElement(tag),body:{append:d=>dialogs.push(d)}}}
  runInNewContext(bundle,ctx)
  let req=initial,accept=true,owner={pendingPicker:()=>req,pickerResult(id,files){
    if(!accept||id!==req?.id)return false
    replies.push([id,Array.from(files,f=>[f.name,f.type,...f.bytes])])
    req=undefined
    return true
  }}
  const host=makeHost()
  const picker=ctx.ui.dexPicker('Example',()=>owner,work=>queue.push(work),()=>notices.push(host.picker_notice('invalid')))
  const show=()=>{
    assert.ok(picker.sync())
    const dialog=dialogs.at(-1)
    assert.ok(dialog.open)
    const [,heading,summary,computerSection,sampleSection,status,footer]=dialog.children
    const field=computerSection.children.find(c=>c.tag==='input')
    assert.ok(sampleSection&&field)
    const [cancel,open]=footer.children
    const select=(...files)=>{field.files=files;field.onchange();return status.textContent}
    return {dialog,heading,summary,field,status,open,cancel,select}
  }
  return {picker,show,replies,queue,dialogs,notices,
    request:r=>{req=r},accept:value=>{accept=value},restart(){owner={...owner}}}
}
const file=(name,type,size=5,read=async()=>Uint8Array.of(3,1,4).buffer)=>({name,type,size,arrayBuffer:read})

test('Android documents use separate per-file and total limits before reading, with one reply per selection',async()=>{
  const {show,picker,queue,replies,dialogs}=start()
  const {dialog,field,summary,select,open,cancel}=show()
  assert.equal(show().dialog,dialog)
  assert.equal(dialogs.length,1)
  assert.ok(dialog.className.includes('android-sheet'))
  assert.ok(!dialog.className.includes('ios-glass-sheet'))
  assert.equal(field.accept,'')
  assert.equal(field.multiple,true)
  assert.match(summary.textContent,/16 files.*1 MiB.*4 MiB/)
  const huge=file('payload','',MiB+1,()=>assert.fail('unexpected read'))
  const full=file('blob','',MiB,()=>assert.fail('unexpected read'))
  assert.match(select(...Array(17).fill(full)),/at most 16/)
  assert.match(select(huge),/1 MiB/)
  assert.match(select(...Array(5).fill(full)),/4 MiB/)
  assert.ok(open.disabled)
  await open.onclick()
  assert.equal(queue.length,0)
  assert.equal(select(...Array(4).fill(full)),'')
  const seen=[]
  const ok=file('π📗.txt','text/plain',3,async()=>{seen.push(1);return Uint8Array.of(0,255,42).buffer})
  select(ok,file('readme.md',''))
  await Promise.all([open.onclick(),open.onclick()])
  cancel.onclick()
  picker.cancel()
  assert.equal(seen.length,1)
  assert.equal(queue.length,1)
  assert.ok(!dialog.open&&dialog.removed)
  assert.ok(queue.shift()())
  assert.deepEqual(replies,[[8,[['π📗.txt','text/plain',0,255,42],['readme.md','',3,1,4]]]])
  assert.equal(picker.sync(),false)
})

test('media validation respects reduced quota, and a failed read or rejected grant can retry',async()=>{
  const {picker,show,queue,accept,notices,replies}=start({...request,kind:'media',limit:1,multiple:false,
    accept:['image/*','video/*'],maxBytes:4096,maxTotalBytes:4096})
  const {field,open,heading,summary,select,status}=show()
  assert.equal(field.multiple,false)
  assert.equal(heading.textContent,'Choose photos or videos')
  assert.match(summary.textContent,/4 KiB/)
  assert.equal(field.accept,'image/*,video/*')
  assert.match(select(file('a.png','image/png',4097)),/4 KiB/)
  for(const mime of ['','text/plain','video','imagex/png'])assert.match(select(file('x',mime)),/file type/)
  assert.equal(select(file('x','IMAGE/PNG',4,async()=>{throw new Error('read')})),'')
  await open.onclick()
  assert.match(status.textContent,/could not read/)
  assert.ok(!field.disabled)
  assert.equal(queue.length,0)
  const picture=file('picked.png','image/png')
  select(picture)
  accept(false)
  await open.onclick()
  assert.equal(queue.shift()(),false)
  assert.match(notices[0],/different files/)
  accept(true)
  const again=show()
  again.select(picture)
  await again.open.onclick()
  assert.ok(queue.shift()())
  assert.equal(replies.length,1)
  assert.equal(picker.sync(),false)
})

test('cancel during a pending read delivers only cancellation, never a late buffer',async()=>{
  const {show,picker,queue,replies}=start()
  const read=Promise.withResolvers(),sheet=show()
  sheet.select(file('long','',10,()=>read.promise))
  const pending=sheet.open.onclick()
  picker.cancel()
  sheet.cancel.onclick()
  read.resolve(new ArrayBuffer(10))
  await pending
  assert.equal(queue.length,1)
  assert.ok(queue.shift()())
  assert.deepEqual(replies,[[8,[]]])
})

test('replacement, suspension and activity restart discard outstanding reads and queued replies',async()=>{
  for(const mode of ['read','queued']) for(const change of ['switch','restart','pause']) {
    const {show,picker,queue,replies,request:next,restart}=start()
    const read=Promise.withResolvers(),old=show()
    old.select(file('pending','',10,()=>read.promise))
    const pending=old.open.onclick()
    if(mode==='queued'){read.resolve(new ArrayBuffer(10));await pending}
    if(change==='switch')next({...request,id:9})
    if(change==='restart')restart()
    if(change==='pause')picker.close()
    const current=show()
    assert.notEqual(current.dialog,old.dialog)
    assert.ok(old.dialog.removed)
    read.resolve(new ArrayBuffer(10))
    await pending
    while(queue.length)queue.shift()()
    assert.deepEqual(replies,[])
    current.dialog.oncancel({preventDefault(){}})
    assert.ok(queue.shift()())
    assert.deepEqual(replies,[[change==='switch'?9:8,[]]])
  }
})

test('Oil picker caps are per prompt, with unchanged iOS file limits',()=>{
  const apple=makePrompt(),droid=makePrompt()
  apple.picker_setup('file',false,1)
  droid.picker_setup('media',true,2)
  droid.android_limits(8*MiB,12*MiB)
  assert.equal(apple.picker_per_file(),8*MiB)
  assert.equal(apple.picker_total(),8*MiB)
  assert.equal(droid.picker_per_file(),MiB)
  assert.equal(droid.picker_total(),4*MiB)
})
