import type { openDex } from '../runtime/android/dex.mjs'
import type makeDexHost from '../runtime/wasm/dexhost.mjs'
import makeWebDexUiCore from '../runtime/wasm/web-dex-ui-core.mjs'
import type { Display } from './types'

type Editor = HTMLInputElement | HTMLTextAreaElement
type Guest = ReturnType<typeof openDex>
type Snapshot = NonNullable<ReturnType<Guest['editor']>>

const uiCore = makeWebDexUiCore()

// Only the current InputConnection owns a DOM field. Replacing the element
// on restart also drops delayed composition and selection events from it.
export function dexEditor(mount:HTMLElement, _rules:ReturnType<typeof makeDexHost>,
                          guest:()=>Guest, display:()=>Display, update:(act:()=>unknown)=>void) {
  let field:Editor|undefined, snapshot:Snapshot|undefined
  let observer:ResizeObserver|undefined, height = 0
  let composing = false, applying = false
  function close() {
    const old = field
    field = snapshot = undefined
    observer?.disconnect()
    observer = undefined
    composing = false
    height = 0
    if (old) { old.value = ''; old.blur(); old.remove() }
  }
  function observe(input:Editor) {
    if (typeof ResizeObserver === 'undefined') return
    const panel = document.getElementById?.('ios-soft-keyboard')
    if (!panel) return
    observer = new ResizeObserver(([entry])=>{
      if (!entry || input !== field) return
      const dp = panel.hidden ? 0 : entry.borderBoxSize?.[0]?.blockSize ?? panel.offsetHeight
      const d = display()
      const px = uiCore.editor_height(Math.round(dp*64), d.dpi, d.py)
      if (height === px) return
      height = px
      update(()=>guest().keyboardHeight(px))
    })
    observer.observe(panel,{box:'border-box'})
  }
  function command(key:string,shift=false,fromDOM=false) {
    if (!snapshot || !field || composing) return false
    const {id,action,multiline} = snapshot
    const route = uiCore.editor_key(key,action,multiline,shift)
    if (route === 0 || (route === 3 && fromDOM)) return false
    if (route === 3) {
      const input = field
      input.setRangeText('\n',input.selectionStart!,input.selectionEnd!,'end')
      const {value,selectionStart,selectionEnd} = input
      update(()=>guest().edit(value,selectionStart,selectionEnd,id))
      return true
    }
    update(()=>route === 1 ? guest().hideEditor(id) : guest().submitEditor(id))
    return true
  }
  function connect(data:Snapshot) {
    const kind = uiCore.editor_kind(data.secure,data.multiline)
    const input = kind === 'textarea' ? document.createElement('textarea') : document.createElement('input')
    field = input
    if (input.tagName === 'INPUT') (input as HTMLInputElement).type = kind
    input.className = 'guest-text-input android-text-input'
    input.setAttribute('aria-label', 'Android text input')
    // Only the simulated IME uses this hint. DOM number/date inputs would
    // filter intermediate edits and lose the guest's UTF-16 selection.
    input.setAttribute('data-android-input-type',String(guest().editorInputType(data.id)))
    input.inputMode = 'none'
    input.autocomplete = 'off'
    input.spellcheck = false
    input.maxLength = 65535
    input.enterKeyHint = uiCore.editor_hint(data.action,data.multiline)
    const send = (selectionOnly:boolean)=>{
      if (input !== field || !snapshot || composing || applying || document.activeElement !== input) return
      const {value,selectionStart:left,selectionEnd:right} = input
      const backward = input.selectionDirection === 'backward'
      const from = left ?? -1, to = right ?? -1
      if (!uiCore.selection_ready(from,to,selectionOnly,snapshot.secure)) return
      const start = uiCore.selection_dom_start(from,to,backward)
      const end = uiCore.selection_dom_end(from,to,backward)
      if (!uiCore.selection_needs_send(snapshot.secure,value !== snapshot.value,start,end,snapshot.start,snapshot.end)) return
      update(()=>guest().edit(value,start,end,data.id))
    }
    input.addEventListener('compositionstart',()=>{ if (field === input) composing = true })
    input.addEventListener('compositionend',()=>{
      if (input !== field) return
      composing = false
      send(false)
    })
    input.addEventListener('input',e=>{ if (!(e as InputEvent).isComposing) send(false) })
    input.addEventListener('selectionchange',()=>send(true))
    input.addEventListener('select',()=>send(true))
    input.addEventListener('keydown',event=>{
      const e = event as KeyboardEvent
      if (input === field && !e.isComposing && command(e.key,e.shiftKey,true)) {
        e.preventDefault()
        e.stopPropagation()
      }
    })
    mount.append(input)
    observe(input)
    return input
  }
  function sync(refocus=false) {
    const data = guest().editor()
    if (!data) { if (field) close(); return }
    if (data.id !== snapshot?.id) close()
    const fresh = !field
    snapshot = data
    const input = field ?? connect(data)
    if (composing) return
    applying = true
    try {
      if (!data.secure) {
        if (input.value !== data.value) input.value = data.value
        const back = uiCore.selection_backward(data.start, data.end)
        const left = uiCore.selection_left(data.start, data.end)
        const right = uiCore.selection_right(data.start, data.end)
        if (input.selectionStart !== left || input.selectionEnd !== right ||
            (left !== right && back !== (input.selectionDirection === 'backward'))) {
          input.setSelectionRange(left,right,back?'backward':'forward')
        }
      }
      if (fresh || (refocus && document.activeElement !== input)) input.focus({preventScroll:true})
    } finally { applying = false }
  }
  function text(value:string) {
    if (!field || !snapshot) throw new Error(uiCore.editor_error(true))
    const {id,secure} = snapshot
    let accepted = false
    update(()=>accepted = guest().edit(value,value.length,value.length,id))
    if (!accepted) throw new Error(uiCore.editor_error(false))
    if (secure && snapshot?.id === id && field) field.value = value
  }
  return { sync, close, command, text }
}
