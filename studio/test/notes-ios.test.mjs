import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { IDBFactory } from 'fake-indexeddb'
import { strFromU8, unzipSync } from 'fflate'
import { byId, metrics } from '../../runtime/devices.mjs'
import { capabilities, compile } from '../build/runner.mjs'
import { exportProjects } from '../export/projects.mjs'
import { getTemplate, root } from '../host/project.mjs'
import { importArchive } from '../import/projects.mjs'

const { app, ios } = await getTemplate('notes')
const tools = await capabilities()
const options = { skip: !tools.sandbox || !tools.ios.swift }
let build

test('Pocket Notes exports the same SwiftUI editor to Xcode and reopens in Studio', async () => {
  assert.deepEqual(app, { id: 'dev.example.pocketnotes', name: 'Pocket Notes' })
  assert.deepEqual(Object.keys(ios), ['ContentView.swift'])
  const zip = await exportProjects({ app, ios })
  const files = unzipSync(zip)
  assert.equal(strFromU8(files['ios/Sources/ContentView.swift']), ios['ContentView.swift'])
  assert.match(ios['ContentView.swift'], /TextField\("Note", text: \$editor\.note\.text, axis: \.vertical\)/)
  assert.ok(!Object.keys(files).some(path => path.endsWith('/StudioNotes.swift')))
  assert.match(strFromU8(files['ios/Sources/PocketNotesApp.swift']), /WindowGroup\s*\{\s*ContentView\(\)/)
  assert.match(strFromU8(files['ios/PocketNotes.xcodeproj/project.pbxproj']), /dev\.example\.pocketnotes/)
  assert.deepEqual(importArchive(zip).ios, ios)
})

// The real Swift reactor and browser host use one IndexedDB across fresh sessions.
// The DOM double records actual focused input elements, including composition events.
async function preview(t) {
  build ??= await compile({ app, ios }, 'ios')
  const { bytes, manifest, format } = build
  assert.equal(format, 'wasm')
  assert.equal(manifest.bundle, app.id)
  const program = buildSync({
    entryPoints: [join(root, 'web/swiftsource.ts')], format: 'iife', globalName: 'host', bundle: true, write: false,
  }).outputFiles[0].text
  let input, session, display
  let lines = [], painted = []
  const noop = () => {}
  const context = new Proxy({
    globalAlpha: 1, measureText: text => ({ width: text.length * 9 }),
    fillText(text, x, y) {
      if (x >= 0 && x < display.width && y > 0 && y < display.height) lines.push({ text, y })
    },
  }, { get: (obj, key) => obj[key] ?? noop })
  const realm = {
    TextEncoder, TextDecoder, Uint8Array, WebAssembly, ArrayBuffer, DataView, AbortController, crypto,
    indexedDB: new IDBFactory(), sessionStorage: { getItem: () => 'notes' },
    window: { setTimeout, clearTimeout },
    document: {
      createElement(type) {
        if (type === 'input') return {
          setAttribute: noop, focus() { input = this }, remove() { input = undefined },
        }
        assert.equal(type, 'canvas')
        return { getContext: () => context, setAttribute: noop, remove: noop }
      },
    },
    async fetch(path) {
      assert.equal(path, '/builds/' + manifest.id + '/app.wasm')
      return { ok: true, arrayBuffer: () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) }
    },
  }
  const host = runInNewContext(program + ';host', realm)
  const phone = byId.get('iphone-17-pro')
  async function open() {
    session?.dispose()
    const ready = Promise.withResolvers()
    display = metrics(phone)
    session = host.swiftsource({
      app: manifest, device: phone, display, mount: { append: noop },
      ready: ready.resolve, source: noop, log: assert.fail, notice: assert.fail, home: assert.fail,
      frame() { painted = lines; lines = [] },
      error: message => ready.reject(new Error(message)),
    })
    await ready.promise
  }
  t.after(() => session?.dispose())
  await open()

  function control(name) {
    const { controls } = session.inspect()
    const result = controls.find(item => item.label === name)
    assert.ok(result, 'Missing ' + name + ' in ' + JSON.stringify(controls))
    const { x, y, width, height } = result
    assert.ok(x >= 0 && y >= 0 && x + width <= display.px && y + height <= display.py, JSON.stringify(result))
    const field = ['Title', 'Note', 'Search notes'].includes(name)
    assert.ok(height * display.height / display.py >= (field ? 42 : 44), JSON.stringify(result))
    return result
  }
  function tap(name) {
    const { x, y, width, height, disabled } = control(name)
    assert.ok(!disabled, name + ' disabled')
    const point = { x: x + width / 2, y: y + height / 2 }
    session.touch('down', point)
    session.touch('up', point)
  }
  return {
    open, tap, control,
    has(...values) {
      const { text } = session.inspect()
      for (const value of values) assert.ok(text.includes(value), 'Missing ' + value + ' in ' + JSON.stringify(text))
    },
    drawn(...values) {
      for (const value of values) assert.ok(painted.some(item => item.text === value), 'Missing ' + value + ' on ' + JSON.stringify(painted))
    },
    separateLines(...values) {
      let top = -1
      for (const value of values) {
        const item = painted.find(line => line.text === value)
        assert.ok(item && item.y > top, JSON.stringify(painted))
        top = item.y
      }
    },
    key(key) {
      assert.ok(input, 'Expected focused browser input for ' + key)
      let handled = false
      input.onkeydown({ key, isComposing: false, preventDefault() { handled = true } })
      assert.ok(handled, key)
    },
    scrollNote(amount) {
      const { x, y, width, height } = control('Note')
      session.scroll(amount, 0, { x: x + width / 2, y: y + height / 2 })
    },
    unfocused() { assert.equal(input, undefined) },
    absent(...values) {
      const { text } = session.inspect()
      for (const value of values) assert.ok(!text.includes(value), 'Unexpected ' + value)
    },
    type(value) {
      assert.ok(input, 'Tap must focus the browser input before typing')
      input.value = value
      input.oninput({ isComposing: true })
      assert.equal(input.value, value)
      input.oninput({ isComposing: false })
      assert.equal(input.value, '')
    },
    backspace() { input.onbeforeinput({ inputType: 'deleteContentBackward', preventDefault: noop }) },
    text(value) { session.text(value) },
    resize(rotated, model = phone) {
      display = metrics(model, false, rotated)
      session.resize(model, display)
    },
  }
}

test('Pocket Notes accepts Unicode typing, saves edits across launches and confirms deletion',
  options, async t => {
    const ui = await preview(t)
    ui.has('Pocket Notes', '0 notes', 'No notes yet', 'New note')
    ui.tap('New note')
    ui.has('Title', 'Note')
    assert.ok(ui.control('Save').disabled)
    ui.tap('Title')
    ui.type('Café 🪴')
    ui.tap('Note')
    ui.type('朝ごはん 🌞')
    ui.resize(true)
    ui.has('Café 🪴', '朝ごはん 🌞')
    ui.backspace()
    ui.type('🥐')
    ui.resize(false)
    ui.tap('Save')
    ui.has('1 note', 'Café 🪴', '朝ごはん 🥐')
    ui.drawn('Café 🪴', '朝ごはん 🥐')

    ui.tap('New note')
    ui.tap('Note')
    ui.type('Gifts for Zoë')
    ui.tap('Save')
    ui.has('2 notes', 'Untitled', 'Gifts for Zoë', 'Café 🪴')
    await ui.open()
    ui.has('2 notes', 'Café 🪴', '朝ごはん 🥐', 'Gifts for Zoë')
    ui.drawn('Café 🪴', '朝ごはん 🥐', 'Gifts for Zoë')
    ui.tap('Café 🪴')
    ui.tap('Note')
    ui.type(' at 9')
    ui.tap('Cancel')
    ui.absent('朝ごはん 🥐 at 9')
    ui.tap('Café 🪴')
    ui.tap('Note')
    ui.type(' at 10')
    ui.tap('Delete')
    ui.has('Delete this note?')
    ui.tap('Keep')
    ui.has('朝ごはん 🥐 at 10')
    ui.tap('Save')
    await ui.open()
    ui.has('朝ごはん 🥐 at 10', '2 notes')

    ui.tap('Untitled')
    ui.tap('Delete')
    ui.tap('Delete note')
    await ui.open()
    ui.has('1 note', 'Café 🪴', '朝ごはん 🥐 at 10')
    ui.absent('Gifts for Zoë')
    ui.tap('Café 🪴')
    ui.tap('Delete')
    ui.tap('Delete note')
    await ui.open()
    ui.has('0 notes', 'No notes yet')
  })

test('small screens retain editable drafts at both character limits', options, async t => {
  const ui = await preview(t)
  const small = byId.get('iphone-4')
  ui.resize(false, small)
  ui.tap('New note')
  ui.tap('Title')
  ui.text('   ')
  assert.ok(ui.control('Save').disabled)
  ui.tap('Cancel')
  ui.tap('New note')
  ui.tap('Title')
  ui.text('🍎'.repeat(81))
  ui.has('Use up to 80 characters for the title.')
  assert.ok(ui.control('Save').disabled)
  ui.backspace()
  assert.ok(!ui.control('Save').disabled)
  ui.resize(true, small)
  ui.tap('Note')
  ui.text('test '.repeat(200) + 'a')
  ui.has('Use up to 1,000 characters for the note.')
  assert.ok(ui.control('Save').disabled)
  ui.backspace()
  ui.tap('Save')
  ui.has('1 note')
  ui.tap('🍎'.repeat(80))
  ui.has('1000 / 1000')
  ui.tap('Delete')
  ui.tap('Keep')
  ui.tap('Cancel')
  await ui.open()
  ui.tap('🍎'.repeat(80))
  ui.has('1000 / 1000')
})

test('Return inserts body lines while title and search submit, and multiline notes survive edits', options, async t => {
  const ui = await preview(t)
  ui.tap('New note')
  ui.tap('Title')
  ui.type('Itinerary')
  ui.key('Enter')
  ui.unfocused()
  ui.tap('Note')
  ui.type('Montréal 🪴')
  ui.key('Enter')
  ui.type('東京')
  ui.key('Enter')
  ui.key('Enter')
  ui.type('Seoul')
  ui.has('Montréal 🪴\n東京\n\nSeoul')
  ui.separateLines('Montréal 🪴', '東京', 'Seoul')
  ui.resize(true)
  ui.separateLines('Montréal 🪴', '東京', 'Seoul')
  ui.key('Escape')
  ui.unfocused()
  ui.tap('Save')
  await ui.open()
  ui.separateLines('Montréal 🪴', '東京')
  ui.tap('Itinerary')
  ui.has('Montréal 🪴\n東京\n\nSeoul')
  ui.tap('Note')
  ui.text('\r\nOsaka\nUji')
  ui.has('Montréal 🪴\n東京\n\nSeoul\nOsaka\nUji')
  ui.key('Enter')
  ui.backspace()
  ui.type(' 🍵')
  ui.tap('Save')
  for (let i = 1; i <= 3; i++) {
    ui.tap('New note')
    ui.tap('Title')
    ui.type('Trip ' + i)
    ui.tap('Save')
  }
  await ui.open()
  ui.tap('Search notes')
  ui.type('Uji')
  ui.key('Enter')
  ui.unfocused()
  ui.has('Itinerary')
  ui.absent('Trip 1')
  ui.tap('Itinerary')
  ui.has('Montréal 🪴\n東京\n\nSeoul\nOsaka\nUji 🍵')
  ui.resize(true, byId.get('iphone-4'))
  ui.tap('Note')
  ui.key('Enter')
  ui.type('Final stop')
  ui.tap('Save')
  ui.resize(false)
  ui.tap('Itinerary')
  ui.separateLines('Montréal 🪴', '東京', 'Seoul', 'Osaka', 'Uji 🍵', 'Final stop')
})

test('long multiline notes scroll independently of the controls on a compact phone', options, async t => {
  const ui = await preview(t)
  ui.resize(true, byId.get('iphone-4'))
  ui.tap('New note')
  ui.tap('Note')
  const lines = Array.from({ length: 30 }, (_, index) => 'Line ' + (index + 1))
  ui.text(lines.join('\n'))
  ui.scrollNote(1500)
  ui.drawn('Line 30')
  ui.key('Enter')
  ui.type('The end')
  ui.scrollNote(1500)
  ui.drawn('The end')
  ui.scrollNote(-1500)
  ui.drawn('Line 1')
  ui.tap('Save')
  await ui.open()
  ui.tap('Untitled')
  ui.has([...lines, 'The end'].join('\n'))
  ui.scrollNote(1500)
  ui.drawn('The end')
  ui.tap('Delete')
  ui.tap('Keep')
  ui.tap('Cancel')
})

test('Pocket Notes searches titles and bodies and lets a full notebook free a slot', options, async t => {
  const ui = await preview(t)
  for (let i = 1; i <= 50; i++) {
    ui.tap('New note')
    ui.tap('Title')
    ui.text('Page ' + i)
    if (i === 1) {
      ui.tap('Note')
      ui.text('Train to Zürich')
    }
    ui.tap('Save')
  }
  await ui.open()
  ui.resize(true, byId.get('ipad-pro-13-m5'))
  ui.has('50 notes', 'Delete a note to make room.')
  assert.ok(ui.control('New note').disabled)
  ui.tap('Search notes')
  ui.type('ZÜRICH')
  ui.has('Page 1', 'Train to Zürich')
  ui.absent('Page 50')
  ui.tap('Page 1')
  ui.tap('Delete')
  ui.tap('Delete note')
  ui.has('49 notes', 'Page 50')
  assert.ok(!ui.control('New note').disabled)
  ui.tap('Search notes')
  ui.type('page 32')
  ui.has('Page 32')
  ui.absent('Page 31')
  ui.type('x')
  ui.has('No matching notes')
})
