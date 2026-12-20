import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSync } from 'esbuild'
import { runInNewContext } from 'node:vm'
import makeDexHost from '../runtime/wasm/dexhost.mjs'

const source = buildSync({entryPoints:['web/dex-editor.ts'],bundle:true,format:'iife',globalName:'ui',write:false}).outputFiles[0].text
const rules = makeDexHost()
function harness(initial = {}) {
  const panel={hidden:false,offsetHeight:212}, observers=[], mounted=[], calls=[]
  const document = {
    getElementById(id) { assert.equal(id,'ios-soft-keyboard');return panel },
    createElement(tag){
      const listeners = new Map()
      return {
        tagName:tag.toUpperCase(),value:'',selectionStart:0,selectionEnd:0,
        attributes:{},addEventListener(name,cb){listeners.set(name,cb)},
        setAttribute(name,value){this.attributes[name]=String(value)},
        focus(options){document.activeElement=this;assert.ok(options.preventScroll)},
        blur(){if(document.activeElement===this)document.activeElement=undefined},
        remove(){mounted.splice(mounted.indexOf(this),1)},
        setSelectionRange(a,b,direction='none'){
          this.selectionStart=a;this.selectionEnd=b;this.selectionDirection=direction
          this.fire('select')
        },
        setRangeText(text,start,end){
          this.value=this.value.slice(0,start)+text+this.value.slice(end)
          this.selectionStart=this.selectionEnd=start+text.length
        },
        fire(name,detail){
          const event={preventDefault(){this.defaultPrevented=true},stopPropagation(){},...detail}
          listeners.get(name)?.(event)
          return !!event.defaultPrevented
        },
      }
    },
  }
  class ResizeObserver {
    constructor(cb){this.invoke=height=>cb([{borderBoxSize:[{blockSize:height}]}]);observers.push(this)}
    observe(target){assert.equal(target,panel)}
    disconnect(){this.off=true}
  }
  const {dexEditor} = runInNewContext(source+';ui',{document,ResizeObserver})
  const guest = {
    current:{id:23,value:'Book',start:0,end:4,multiline:false,secure:false,action:6,...initial},
    editor(){ return this.current },
    inputType:1,
    editorInputType(id){assert.equal(id,this.current.id);return this.inputType},
    edit(value,start,end,id){
      calls.push(['edit',value,start,end,id])
      if (!this.accept || id!==this.current?.id) return false
      if (!this.current.secure) Object.assign(this.current,{value,start,end})
      return true
    },
    accept:true,
    submitEditor(id){calls.push(['submit',id]);this.current=undefined;return true},
    hideEditor(id){calls.push(['hide',id]);this.current=undefined;return true},
    keyboardHeight(height){calls.push(['height',height]);return true},
  }
  const editor=dexEditor({append:e=>mounted.push(e)},rules,()=>guest,()=>({dpi:420,py:1972}),action=>{
    action()
    editor.sync()
  })
  return {editor,guest,document,mounted,panel,observers,calls}
}

test('a connection publishes its guest keyboard hint once and keeps DOM text editing enabled',()=>{
  const {editor,guest,mounted}=harness()
  guest.inputType=0x3002
  editor.sync()
  const [input]=mounted
  assert.equal(input.attributes['data-android-input-type'],'12290')
  assert.equal(input.type,'text')
  assert.equal(input.inputMode,'none')
  guest.inputType=0x12
  editor.sync()
  assert.equal(input.attributes['data-android-input-type'],'12290')
  guest.current={...guest.current,id:24,secure:true}
  editor.sync()
  assert.equal(mounted[0].attributes['data-android-input-type'],'18')
  assert.equal(mounted[0].type,'password')
  assert.equal(mounted[0].value,'')
})

test('an Android connection mirrors guest selections without echo and handles composition once',()=>{
  const {editor,document,guest,mounted,calls}=harness({start:3,end:1})
  editor.sync()
  const [input]=mounted
  assert.equal(document.activeElement,input)
  assert.equal(input.className,'guest-text-input android-text-input')
  assert.equal(input.enterKeyHint,'done')
  assert.deepEqual([input.value,input.selectionStart,input.selectionEnd,input.selectionDirection],['Book',1,3,'backward'])
  input.fire('selectionchange')
  input.fire('compositionstart')
  input.value='読書 📝'
  input.setSelectionRange(5,5)
  input.fire('input',{isComposing:true})
  editor.sync()
  assert.equal(input.value,'読書 📝')
  assert.equal(calls.length,0)
  input.fire('compositionend')
  input.fire('input')
  input.setSelectionRange(2,5,'backward')
  assert.deepEqual(calls,[['edit','読書 📝',5,5,23],['edit','読書 📝',5,2,23]])
  input.blur()
  editor.sync()
  assert.equal(document.activeElement,undefined)
  editor.sync(true)
  assert.equal(document.activeElement,input)
  guest.accept=false
  assert.throws(()=>editor.text('rejected'),/did not accept/)
  assert.equal(input.value,'読書 📝')
})

test('password inputs never hydrate or retain guest text and retired updates cannot reach a new session',()=>{
  const {editor,guest,mounted,calls,observers}=harness({secure:true,value:'private',multiline:true})
  editor.sync()
  const [input]=mounted
  assert.equal(input.type,'password')
  assert.equal(input.value,'')
  editor.text('example')
  assert.equal(input.value,'example')
  input.fire('selectionchange')
  guest.current={...guest.current,id:24,value:'',end:0}
  editor.sync()
  assert.equal(input.value,'')
  assert.equal(observers[0].off,true)
  assert.equal(mounted.length,1)
  assert.notEqual(mounted[0],input)
  input.fire('input')
  input.fire('keydown',{key:'Escape'})
  observers[0].invoke(210)
  assert.deepEqual(calls,[['edit','example',7,7,23]])
  editor.close()
  assert.equal(mounted.length,0)
  assert.throws(()=>editor.text('stale'),/Tap an Android/)
})

test('one logical keyboard resize sends one physical inset and Back closes the connection first',()=>{
  const {editor,calls,observers,panel}=harness()
  editor.sync()
  const [observer]=observers
  observer.invoke(241)
  observer.invoke(241)
  observer.invoke(241.02)
  panel.hidden=true
  observer.invoke(241)
  panel.hidden=false
  observer.invoke(9999)
  assert.equal(editor.command('Back'),true)
  assert.equal(editor.command('Back'),false)
  observer.invoke(200)
  assert.deepEqual(calls,[['height',633],['height',0],['height',1972],['hide',23]])
})

test('Search uses performEditorAction, multiline Enter inserts only once and Escape dismisses',()=>{
  const {editor,guest,mounted,calls}=harness({action:3})
  editor.sync()
  const [input]=mounted
  assert.equal(input.enterKeyHint,'search')
  assert.equal(input.fire('keydown',{key:'Enter',isComposing:true}),false)
  assert.equal(input.fire('keydown',{key:'Enter'}),true)
  assert.equal(mounted.length,0)
  guest.current={id:25,value:'A B',start:1,end:2,multiline:true,secure:false,action:1}
  editor.sync()
  assert.equal(mounted[0].tagName,'TEXTAREA')
  assert.equal(mounted[0].fire('keydown',{key:'Enter'}),false)
  assert.equal(editor.command('Enter'),true)
  assert.equal(mounted[0].fire('keydown',{key:'Escape'}),true)
  assert.deepEqual(calls,[['submit',23],['edit','A\nB',2,2,25],['hide',25]])
})
