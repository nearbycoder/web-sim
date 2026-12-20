import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { rootCertificates } from 'node:tls'
import { openDex } from '../runtime/android/dex.mjs'
import { publicIssuers } from '../runtime/android/issuers.mjs'
import { dexProgram, readClassResource, readResourceFile, readResourceFont, readResourceXML,
  refreshResources, unpackAPK } from '../runtime/android/package.mjs'
import { byId, metrics } from '../runtime/devices.mjs'
import { digest } from '../runtime/digest.mjs'

// Set WEB_SIM_TEST_COUCH_APK or WEB_SIM_TEST_THUMB_APK to a pinned local
// debug build from prepare-android-releases.py.
// Run with node --permission and grant read-only access to this test,
// package.json, node_modules, runtime, web and the selected APK files.
const fixtures = [
  ['COUCH','com.nearbycoder.couchpotato','593a9ac9e774159c9252ecbe905d3f4afb23537e9f35d47edd9539295bd18870'],
  ['THUMB','com.nearbycoder.thumbpotato','8b04d77f5018e03e3d31e6f4228fdc639566d55d78ea2b45416adb8de8b379c4'],
]
for (const [name,bundle,code] of fixtures) {
  const variable = 'WEB_SIM_TEST_' + name + '_APK'
  const path = process.env[variable]
  test(bundle + ' · Compose Search, Planner notes and date entry in the unchanged APK', {
    skip:path ? false : 'Set ' + variable + ' to the local debug APK',
    timeout:90000,
  }, async t => {
    assert.equal(process.permission?.has('net'),false,'Run this fixture under Node offline permissions')
    let requests = 0
    t.mock.method(globalThis,'fetch',()=>{ requests++; throw new Error('Unexpected network request') })
    // Choreographer, event timestamps and delayed work share one clock.
    // This keeps successive taps distinct even on a fast test machine.
    let clock = 10000
    t.mock.method(performance,'now',()=>clock)
    const {app,binary} = await unpackAPK(new Uint8Array(await readFile(path)))
    assert.equal(app.bundle,bundle)
    const display = metrics(byId.get('pixel-tablet'))
    const resources = {density:display.dpi,dark:false,strings:new Map()}
    const dex = dexProgram(binary,resources)
    const hash = createHash('sha256')
    for (const image of dex) hash.update(image)
    assert.equal(hash.digest('hex'),code)
    const {strings,resourceNames,resourceValues,resourceConfiguration,density,dark,...verified} = resources
    Object.assign(app.android,verified)
    const actions = [], update = action => actions.push(action)
    const labels = []
    const guest = openDex(dex,app,{
      measure:(s,size)=>s.length*size/2, box(){}, control(){},
      label:s=>labels.push(s),
      operation(op,_words,_floats,label,target) {
        if (op === 12 && !target) labels.push(label)
      },
      batch(words,_floats,start,end,read) {
        for (let i=start; i<end; i+=2+(words[i]>>>8&255)*2) {
          assert.ok(i+2+(words[i]>>>8&255)*2 <= end,'Truncated Canvas operation')
          if ((words[i]&255) === 12 && !words[i+1]) labels.push(read(words[i+2],words[i+3]))
        }
      },
    },strings,{
      profile:'offline', update, fetcher:globalThis.fetch,
      issuers:publicIssuers(rootCertificates).map(value=>Buffer.from(value,'base64')),
      store:{async load(){return {cookies:[]}},async save(){}},
    },undefined,{
      resourceNames,resourceValues,update,request:(_name,answer)=>answer(false),
      classResource:file=>readClassResource(binary,file),
      resourceFile:id=>readResourceFile(binary,resources,id),
      resourceFont:(id,index)=>readResourceFont(binary,resources,id,index),
      resourceXML:id=>readResourceXML(binary,resources,id),
      selectResources:(dpi,dark)=>refreshResources(binary,resources,dpi,dark),
    })
    t.after(guest.close)
    guest.connectivity(false,false)
    guest.configure(display,false)
    async function advance() {
      for (let i=0; i<8; i++) {
        clock += 80
        await Promise.resolve()
        for (const run of actions.splice(0,8)) run()
        if (guest.wakeDelay() === 1) guest.wake()
        guest.frame(clock)
        labels.length = 0
        guest.render()
        guest.editor()
      }
    }
    const targets = () => guest.accessibility().filter(n=>!n.disabled && (n.actions & 16))
    const field = () => targets().find(n=>n.role === 'android.widget.EditText')
    async function tap(item) {
      let node = typeof item === 'string' ? targets().find(n=>n.label===item) : item
      // A newly drawn modal can acquire its accessibility nodes on a
      // subsequent frame. Wait for the requested control before tapping.
      if (!node && typeof item === 'string') {
        await advance()
        node = targets().find(n=>n.label===item)
      }
      assert.ok(node && node.width > 0 && node.height > 0,'Missing enabled guest control')
      const x = node.x+node.width/2, y = node.y+node.height/2
      assert.ok(guest.pointer(0,x,y))
      clock += 32
      assert.ok(guest.pointer(1,x,y))
      await advance()
    }
    async function exercise(action,text) {
      const original = field()
      await tap(original)
      const initial = guest.editor()
      assert.ok(initial?.id > 0)
      const {id} = initial
      assert.deepEqual(initial,{id,value:'',start:0,end:0,action,secure:false,multiline:false})
      assert.equal(guest.editorInputType(id) & 15,1,'Search and notes request a text keyboard')
      assert.equal(guest.keyboardHeight(560),true)
      await advance()
      if (action === 6) assert.ok(field().y < original.y,'The Planner sheet should respond to IME insets')
      // More than one input can arrive before a display frame.
      assert.ok(guest.edit('draft',5,5,id))
      assert.ok(guest.edit(text,text.length,text.length,id))
      assert.ok(guest.edit(text,1,4,id))
      await advance()
      assert.ok(labels.join('').includes(text),'Expected guest Canvas to draw the replacement')
      assert.deepEqual(guest.editor(),{...initial,value:text,start:1,end:4})
      assert.ok(guest.submitEditor(id))
      await advance()
      assert.equal(guest.editor(),undefined)
      await tap(field())
      const reopened = guest.editor()
      assert.ok(reopened && reopened.id !== id)
      assert.equal(reopened.value,text)
      assert.equal(guest.edit('stale',5,5,id),false)
      assert.ok(guest.hideEditor(reopened.id))
      await advance()
      assert.equal(guest.editor(),undefined)
    }
    await advance()
    if (name === 'THUMB') await tap('Skip')
    await tap('Browse Browse')
    await exercise(3,'Puzzle')
    await tap('Planner Planner')
    const days = targets().filter(n=>/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d{1,2}$/.test(n.label))
    await tap(days[5])
    await tap(targets().filter(n=>/^Plan a (night|Session)$/.test(n.label)).sort((a,b)=>b.width-a.width)[0])
    // The date picker opens its own auto-focused wrapper connection. Its
    // guest-side input transformation inserts separators and moves the caret.
    await tap(targets().find(n=>/^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}$/.test(n.label)))
    await tap('Switch to text input mode')
    const date = guest.editor()
    assert.equal(date?.action,6)
    assert.equal(date.secure,false)
    assert.equal(guest.editorInputType(date.id) & 0x300f,2,'The date transformation requests plain digits')
    assert.ok(guest.keyboardHeight(560))
    await advance()
    const original = date.value.replace(/\D/g,'')
    assert.equal(original.length,8)
    const digits = (original.startsWith('1224') ? '1225' : '1224') + original.slice(-4)
    assert.ok(guest.edit(digits,8,8,date.id))
    await advance()
    assert.deepEqual(guest.editor(),{...date,value:'12/' + digits.slice(2,4) + '/' + digits.slice(4),start:10,end:10})
    // Drive one keystroke from each fresh, guest-formatted snapshot. The
    // visible separators belong to the app and must never be reinserted.
    assert.ok(guest.edit('',0,0,date.id))
    await advance()
    for (const [index,digit] of [...digits].entries()) {
      const {value,start,end} = guest.editor()
      const input = value.slice(0,start) + digit + value.slice(end)
      assert.ok(guest.edit(input,start+1,start+1,date.id))
      await advance()
      assert.equal(guest.editor().value.replace(/\D/g,''),digits.slice(0,index+1))
    }
    const formatted = guest.editor()
    assert.equal(formatted.value.replace(/\D/g,''),digits)
    assert.deepEqual([formatted.value.length,formatted.start,formatted.end],[10,10,10])
    assert.ok(labels.join('').includes(formatted.value),'Expected the date drawn by the guest')
    // Replacing one selected day digit must leave the following slash
    // and year in place, with the caret beside the changed digit.
    assert.ok(guest.edit(formatted.value,4,5,date.id))
    await advance()
    const revised = formatted.value.slice(0,4) + (digits[3] === '4' ? '5' : '4') + formatted.value.slice(5)
    assert.ok(guest.edit(revised,5,5,date.id))
    await advance()
    assert.deepEqual(guest.editor(),{...date,value:revised,start:5,end:5})
    assert.ok(guest.submitEditor(formatted.id))
    await advance()
    assert.equal(guest.editor(),undefined)
    await tap('Cancel')
    await exercise(6,'Movie 🍿')
    assert.equal(requests,0)
    assert.equal(await digest(binary),app.revision)
  })
}
