import type { Simulator, AppearanceMode } from '../ui/simulator'
import { byId, button, download, icon, message, tag } from './dom'
import { maxScript, parseSteps, STEP_COMMANDS } from './steps.mjs'

type Step=ReturnType<typeof parseSteps>[number]
const editor=byId<HTMLTextAreaElement>('script')
const results=byId('results')
const status=byId('test-state')
const hints=byId('step-hints')
const file=byId<HTMLInputElement>('test-file')
const run=button('run'), stop=button('stop')
const pause=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))
const inside=(n:number,extent:number)=>n===1?extent-.5:n*extent
const KNOWN_COMMANDS=new Set<string>(STEP_COMMANDS.map(c=>c.command))

export function testEditor(sim:Simulator, change:(action:string)=>void, notice:(text:string)=>void,
    confirmReset:()=>Promise<boolean>) {
  const scripts=new Map<string,string>()
  let key='', original='', controller:AbortController|undefined
  let activeMatches:(typeof STEP_COMMANDS)[number][]=[]
  if(/Mac|iPhone|iPad/.test(navigator.platform))run.querySelector('kbd')!.textContent='⌘ ↵'

  function highlight() {
    const lines=editor.value.split('\n')
    const numbers=byId('numbers'),syntax=byId('syntax')
    numbers.textContent=lines.map((_,i)=>i+1).join('\n')
    const fragment=document.createDocumentFragment()
    for(const line of lines) {
      const [,start,end]=line.match(/^(\s*\S*)(.*)$/s)!
      if(start.trim().startsWith('#'))fragment.append(tag('span',line,'comment'))
      else {
        const arg=end.trim()
        const cls=arg.startsWith('"')?'quoted':/^(?:portrait|landscape|open|closed|light|dark|system|[A-Za-z][A-Za-z0-9]*)$/.test(arg)?'keyword':'number'
        fragment.append(tag('b',start),tag('span',end,cls))
      }
      fragment.append('\n')
    }
    syntax.replaceChildren(fragment)
    syncScroll()
  }
  function syncScroll() {
    byId('syntax').scrollTop=byId('numbers').scrollTop=editor.scrollTop
    byId('syntax').scrollLeft=editor.scrollLeft
  }
  function currentLineBounds() {
    const pos=typeof editor.selectionStart==='number'?editor.selectionStart:editor.value.length
    const start=editor.value.lastIndexOf('\n',pos-1)+1
    const next=editor.value.indexOf('\n',pos)
    const end=next<0?editor.value.length:next
    return {pos,start,end,line:editor.value.slice(start,end)}
  }
  function applyHint(item:(typeof STEP_COMMANDS)[number]) {
    if(controller)return
    const {start,end}=currentLineBounds()
    const before=editor.value.slice(0,start)
    const after=editor.value.slice(end)
    const snippet=item.insert
    editor.value=before+snippet+after
    const quoteAt=snippet.indexOf('""')
    const caret=start+(quoteAt>=0?quoteAt+1:snippet.length)
    editor.setSelectionRange(caret,caret)
    update()
    editor.focus?.({preventScroll:true})
  }
  function updateHints() {
    if(!hints)return
    if(controller){hints.hidden=true;activeMatches=[];return}
    const {pos,start,line}=currentLineBounds()
    const typed=line.slice(0,Math.max(0,pos-start))
    const trimmed=typed.trimStart()
    if(!trimmed||trimmed.startsWith('#')||/\s/.test(trimmed)){
      hints.hidden=true
      activeMatches=[]
      return
    }
    const prefix=trimmed.toLowerCase()
    const matches=STEP_COMMANDS.filter(item=>item.command.startsWith(prefix)&&(!KNOWN_COMMANDS.has(prefix)||item.command!==prefix||line.trim()===prefix)).slice(0,5)
    if(!matches.length){hints.hidden=true;activeMatches=[];return}
    activeMatches=matches
    const frag=document.createDocumentFragment()
    for(const item of matches){
      const chip=tag('button',undefined,'hint-chip')
      chip.type='button'
      chip.title=item.description
      chip.append(tag('code',item.syntax))
      chip.onpointerdown=e=>e.preventDefault()
      chip.onclick=()=>applyHint(item)
      frag.append(chip)
    }
    hints.replaceChildren(frag)
    hints.hidden=false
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
    updateHints()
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
  editor.onclick=editor.onkeyup=updateHints
  editor.onblur=()=>{if(hints)hints.hidden=true}
  editor.onkeydown=e=>{
    if((e.metaKey||e.ctrlKey)&&e.key==='Enter') {
      e.preventDefault()
      if(!run.disabled&&!controller)void start()
    } else if(e.key==='Tab'&&activeMatches.length&&!controller) {
      e.preventDefault()
      applyHint(activeMatches[0])
    } else if(e.key==='Escape'&&hints&&!hints.hidden) {
      hints.hidden=true
      activeMatches=[]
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
    const holdTouch=async(point:{x:number,y:number})=>{
      session.touch('down',point)
      try{
        const end=performance.now()+600
        while(performance.now()<end){
          await pause(Math.min(50,Math.max(1,end-performance.now())))
          check()
        }
        session.touch('up',point)
      }catch(e){if(session===sim.session)session.cancel?.();throw e}
    }
    check()
    await waitForChoice()
    if(command==='tap' && !value) {
      await sim.tap({x:inside(numbers[0],width),y:inside(numbers[1],height)})
    } else if(command==='longpress' && !value) {
      if(typeof sim.longPress==='function') {
        await sim.longPress({x:inside(numbers[0],width),y:inside(numbers[1],height)},600,signal)
      } else {
        await holdTouch({x:inside(numbers[0],px),y:inside(numbers[1],py)})
      }
    } else if(command==='tap'||command==='longpress'||command==='expect'||command==='expect-absent') {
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
        const visible=text.some(match)||controls.some(c=>match(c.label))
        if(command==='expect') {
          if(visible)break
        } else if(command==='expect-absent') {
          if(!visible)break
        } else {
          const active=controls.filter(c=>!c.disabled&&match(c.label))
          if(active.length) {
            if(command==='tap') await sim.tap(value)
            else if(typeof sim.longPress==='function') await sim.longPress(value,600,signal)
            else {
              const exact=active.filter(c=>c.label===value)
              const found=exact.length?exact:active
              if(found.length!==1)throw Error('Several controls match. Use a full label.')
              const c=found[0]
              await holdTouch({x:c.x+c.width/2,y:c.y+c.height/2})
            }
            break
          }
        }
        if(performance.now()>=end){
          if(command==='expect')throw Error('Text did not appear within four seconds.')
          if(command==='expect-absent')throw Error('Text was still visible after four seconds.')
          throw Error('No matching control appeared.')
        }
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
    } else if(command==='key') {
      if(!session.key)throw Error('This app does not support key input.')
      session.key(value,false)
      session.key(value,true)
    } else if(command==='wait') {
      const end=performance.now()+numbers[0]
      while(performance.now()<end) {check();await pause(Math.min(75,end-performance.now()))}
    } else if(command==='rotate' && value) {
      if(typeof sim.setOrientation==='function') sim.setOrientation(value as 'portrait'|'landscape')
      else change('rotate '+value)
    } else if(command==='fold' && value) {
      if(value==='angle') {
        if(typeof sim.setHinge==='function') sim.setHinge(numbers[0])
        else change('fold '+numbers[0])
      } else {
        if(typeof sim.setFold==='function') sim.setFold(value as 'open'|'closed')
        else change('fold '+value)
      }
    } else if(command==='appearance') {
      if(typeof sim.setAppearance==='function') sim.setAppearance(value as AppearanceMode)
      else change('appearance '+value)
    } else if(command==='shake') {
      if(typeof sim.shake==='function') sim.shake('ui')
      else { session.shake?.(); change('shake') }
    } else if(command==='location') {
      if(typeof sim.setLocation==='function') sim.setLocation({latitude:numbers[0],longitude:numbers[1]})
      else {
        session.event?.('location',JSON.stringify({latitude:numbers[0],longitude:numbers[1]}))
        change('location '+numbers[0]+','+numbers[1])
      }
    } else change(command)
    check()
    if(command!=='wait'&&command!=='expect'&&command!=='expect-absent'){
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
