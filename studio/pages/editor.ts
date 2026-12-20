import type { Simulator } from '../ui/simulator'
import { byId, button, download, icon, message, tag } from './dom'
import { maxScript, parseSteps } from './steps.mjs'

type Step=ReturnType<typeof parseSteps>[number]
const editor=byId<HTMLTextAreaElement>('script')
const results=byId('results')
const status=byId('test-state')
const file=byId<HTMLInputElement>('test-file')
const run=button('run'), stop=button('stop')
const pause=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))
const inside=(n:number,extent:number)=>n===1?extent-.5:n*extent

export function testEditor(sim:Simulator, change:(action:string)=>void, notice:(text:string)=>void,
    confirmReset:()=>Promise<boolean>) {
  const scripts=new Map<string,string>()
  let key='', original='', controller:AbortController|undefined
  if(/Mac|iPhone|iPad/.test(navigator.platform))run.querySelector('kbd')!.textContent='⌘ ↵'

  function highlight() {
    const lines=editor.value.split('\n')
    const numbers=byId('numbers'),syntax=byId('syntax')
    numbers.textContent=lines.map((_,i)=>i+1).join('\n')
    const fragment=document.createDocumentFragment()
    for(const line of lines) {
      const [,start,end]=line.match(/^(\s*\S*)(.*)$/s)!
      if(start.trim().startsWith('#'))fragment.append(tag('span',line,'comment'))
      else fragment.append(tag('b',start),tag('span',end,end.trim().startsWith('"')?'quoted':'number'))
      fragment.append('\n')
    }
    syntax.replaceChildren(fragment)
    syncScroll()
  }
  function syncScroll() {
    byId('syntax').scrollTop=byId('numbers').scrollTop=editor.scrollTop
    byId('syntax').scrollLeft=editor.scrollLeft
  }
  function summary(text='',state='') {
    status.hidden=!text
    status.textContent=text
    status.dataset.state=state
  }
  function sync() {
    run.disabled=!sim.running || sim.paused || !editor.value.trim()
    run.hidden=!!controller
    stop.hidden=!controller
    editor.readOnly=!!controller
    button('import-script').disabled=button('reset-script').disabled=!!controller
    button('export-script').disabled=!editor.value
  }
  function update() {
    scripts.set(key,editor.value)
    highlight()
    results.hidden=true
    results.replaceChildren()
    summary()
    sync()
  }
  function changeScript(text:string) {
    if(controller)return
    editor.value=text
    editor.setSelectionRange(0,0)
    editor.scrollTop=editor.scrollLeft=0
    update()
  }
  editor.oninput=update
  editor.onscroll=syncScroll
  editor.onkeydown=e=>{
    if((e.metaKey||e.ctrlKey)&&e.key==='Enter') {
      e.preventDefault()
      if(!run.disabled&&!controller)void start()
    }
  }
  button('reset-script').onclick=async()=>{
    const current=key
    if(original!==editor.value && await confirmReset() && current===key)changeScript(original)
  }
  button('import-script').onclick=()=>file.click()
  file.onchange=async()=>{
    const selected=file.files?.[0], current=key
    file.value=''
    if(!selected)return
    try {
      if(selected.size>maxScript*4)throw Error('Choose a shorter test file.')
      const text=new TextDecoder('utf-8',{fatal:true}).decode(await selected.arrayBuffer())
      if(text.length>maxScript || text.includes('\0'))throw Error('Choose a plain-text test with at most 16,384 characters.')
      if(!controller && current===key)changeScript(text)
    } catch(error){notice(message(error))}
  }
  button('export-script').onclick=()=>{
    const url=URL.createObjectURL(new Blob([editor.value],{type:'text/plain'}))
    download('web-sim-test.websim',url)
    setTimeout(()=>URL.revokeObjectURL(url),1000)
  }

  async function perform(step:Step, signal:AbortSignal, deadline:number) {
    const session=sim.session!
    const {command,value,numbers}=step
    const {width,height,px,py}=sim.display
    const check=()=>{
      signal.throwIfAborted()
      if(performance.now()>deadline)throw Error('Test reached the one-minute limit.')
      if(!sim.running || sim.session!==session || sim.paused)throw Error('The app stopped or paused.')
    }
    // A script must never answer a permission request. Let the visitor
    // choose, then give the guest its full assertion window to respond.
    const waitForChoice=async()=>{
      const prompt=byId<HTMLDialogElement>('confirm')
      while(prompt.open){check(); await pause(75)}
    }
    check()
    await waitForChoice()
    if(command==='tap' && !value) {
      await sim.tap({x:inside(numbers[0],width),y:inside(numbers[1],height)})
    } else if(command==='tap'||command==='expect') {
      let end=performance.now()+4000
      for(;;) {
        check()
        if(byId<HTMLDialogElement>('confirm').open){
          await waitForChoice()
          end=performance.now()+4000
        }
        const {controls,text}=sim.inspect()
        const query=value.toLowerCase()
        const match=(label:string)=>label.toLowerCase().includes(query)
        if(command==='expect') {
          if(text.some(match)||controls.some(c=>match(c.label)))break
        } else if(controls.some(c=>!c.disabled&&match(c.label))) {
          await sim.tap(value)
          break
        }
        if(performance.now()>=end)throw Error(command==='tap'?'No matching control appeared.':'Text did not appear within four seconds.')
        await pause(125)
      }
    } else if(command==='swipe') {
      const point=(i:number)=>({x:inside(numbers[i],px),y:inside(numbers[i+1],py)})
      const a=point(0),b=point(2)
      session.touch('down',a)
      try {
        for(let i=1;i<=16;i++) {
          await pause(18)
          check()
          session.touch('move',{x:a.x+(b.x-a.x)*i/16,y:a.y+(b.y-a.y)*i/16})
        }
        session.touch('up',b)
      } catch(e) {if(session===sim.session)session.cancel?.();throw e}
    } else if(command==='type') {
      if(!session.text)throw Error('This app does not support text input.')
      session.text(value)
    } else if(command==='wait') {
      const end=performance.now()+numbers[0]
      while(performance.now()<end) {check();await pause(Math.min(75,end-performance.now()))}
    } else change(command)
    check()
    if(command!=='wait'&&command!=='expect'){
      // During a screen transition Compose can expose the outgoing controls
      // alongside the new ones. Avoid racing Back against that animation.
      // Never wait indefinitely on a continuously animating guest.
      const started=performance.now()
      let lastPaint=started, frames=sim.frameCount
      const minimum=command==='restart'?500:140
      // A Compose back transition can keep both destinations in the
      // accessibility tree for 16 or more paints on a slower device.
      const limit=command==='back'?1500:650
      do {
        await pause(50)
        check()
        const now=performance.now()
        if(frames!==sim.frameCount){lastPaint=now;frames=sim.frameCount}
        if(now-started>=minimum && now-lastPaint>=100)break
      } while(performance.now()-started<limit)
      await waitForChoice()
    }
    check()
  }

  function cancel() {
    if(!controller)return
    controller.abort()
    controller=undefined
    summary('Test stopped')
    const row=results.querySelector('[data-state=running]')
    row?.setAttribute('data-state','stopped')
    sync()
  }
  async function start() {
    if(controller||!sim.running||sim.paused)return
    results.replaceChildren()
    results.hidden=true
    let steps:Step[]
    try{steps=parseSteps(editor.value)}
    catch(e){summary(message(e),'failed');return}
    const job=controller=new AbortController()
    const deadline=performance.now()+60000
    sync()
    results.hidden=false
    try {
      for(const [i,step] of steps.entries()) {
        if(job.signal.aborted)return
        const row=tag('li')
        row.dataset.state='running'
        row.append(tag('i',String(step.line)),tag('span',step.command==='type'?'type ••••':step.text))
        results.append(row)
        results.scrollTop=results.scrollHeight
        summary('Running '+(i+1)+' of '+steps.length)
        try{
          await perform(step,job.signal,deadline)
        }catch(e){
          if(job.signal.aborted)return
          summary('Line '+step.line+' · '+message(e),'failed')
          row.append(icon('X'))
          row.dataset.state='failed'
          return
        }
        row.append(icon('Check'))
        row.dataset.state='passed'
      }
      summary(steps.length+(steps.length===1?' step passed':' steps passed'),'passed')
    }finally{
      if(job===controller){controller=undefined;sync()}
    }
  }
  run.onclick=start
  stop.onclick=cancel
  return {
    sync, cancel,
    select(id:string,initial:string) {
      cancel()
      key=id
      original=initial
      changeScript(scripts.get(key)??original)
    },
    insert(step:string) {
      if(controller)return notice('Stop the test to add steps.')
      const next=[editor.value.trimEnd(),step].filter(Boolean).join('\n')
      if(next.length>maxScript)return notice('The test is full.')
      editor.value=next
      editor.setSelectionRange(next.length,next.length)
      editor.scrollTop=editor.scrollHeight
      update()
      editor.focus({preventScroll:true})
    },
    forget(id:string){scripts.delete(id)},
  }
}
