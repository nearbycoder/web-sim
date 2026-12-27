import assert from 'node:assert/strict'
import test from 'node:test'
import { strFromU8, unzipSync } from 'fflate'
import { openDex } from '../../runtime/android/dex.mjs'
import { primaryDex, unpackAPK } from '../../runtime/android/package.mjs'
import { byId, devices, metrics } from '../../runtime/devices.mjs'
import { capabilities, compile } from '../build/runner.mjs'
import { getTemplate } from '../host/project.mjs'
import { exportProjects } from '../export/projects.mjs'
import { importArchive } from '../import/projects.mjs'

const project = await getTemplate('notes')
const tools = await capabilities()

test('Pocket Notes exports and restores both native Android sources', async () => {
  assert.deepEqual(project.app, { id: 'dev.example.pocketnotes', name: 'Pocket Notes' })
  assert.deepEqual(Object.keys(project.android), ['AndroidManifest.xml', 'MainActivity.kt'])
  const zip = await exportProjects({ app: project.app, android: project.android })
  assert.deepEqual(importArchive(zip).android, project.android)
  const files = unzipSync(zip)
  const source = files['android/app/src/main/java/dev/example/pocketnotes/MainActivity.kt']
  assert.equal(strFromU8(source), project.android['MainActivity.kt'])
  assert.match(strFromU8(files['android/app/build.gradle.kts']), /applicationId = "dev\.example\.pocketnotes"/)
})

test('Pocket Notes Kotlin APK edits Unicode text, rotates, persists and confirms deletion', {
  skip: !tools.sandbox || !tools.android.kotlin, timeout: 120000,
}, async t => {
  const { bytes } = await compile(project, 'android', t.signal)
  const { app } = await unpackAPK(bytes)
  assert.equal(app.bundle, project.app.id)
  assert.equal(app.title, project.app.name)
  const dex = primaryDex(bytes)
  const device = byId.get('pixel-7')
  let guest, snapshot, display
  const text = [], controls = []
  const canvas = {
    measure: (value, size) => value.length * size / 2,
    box() {},
    label: value => text.push(value),
    operation(code, raw, points, value) { if (code === 12) text.push(value) },
    control: (id, label, x, y, w, h, disabled) => controls.push({ label, x, y, w, h, disabled }),
  }
  function draw() {
    text.length = controls.length = 0
    guest.render()
  }
  function rotate(landscape) {
    display = metrics(device, false, landscape)
    guest.configure(display, false)
    draw()
  }
  function launch() {
    guest?.destroy()
    guest = openDex(dex, app, canvas, undefined, undefined, {
      snapshot, save: value => { snapshot = value.slice() }, invalid: () => assert.fail('Invalid notes storage'),
    })
    rotate(false)
  }
  t.after(() => guest?.destroy())
  function check(...expected) {
    for (const value of expected) assert.ok(text.includes(value), 'Expected ' + value + ' in ' + JSON.stringify(text))
  }
  function tap(label) {
    const target = controls.find(c => c.label === label && !c.disabled)
    assert.ok(target, 'Missing ' + label + ' in ' + JSON.stringify(controls))
    const { x, y, w, h } = target
    assert.ok(w > 0 && h > 0 && x >= 0 && y >= 0 && x + w <= display.px && y + h <= display.py, 'Clipped ' + label)
    guest.pointer(0, x + w / 2, y + h / 2)
    guest.pointer(1, x + w / 2, y + h / 2)
    draw()
  }
  function type(value, cursor = value.length) {
    const { id } = guest.editor()
    assert.equal(guest.edit(value, cursor, cursor, id), true)
    assert.equal(guest.editor().value, value)
    assert.equal(guest.editor().start, cursor)
    draw()
  }
  const title = 'Café 🌿', note = 'Start here\n午後の予定 🪴'
  launch()
  check('Pocket Notes', '0 notes', 'No notes yet', 'New note')
  tap('New note')
  check('Title', 'Note', 'Save', 'Cancel')
  tap('Save')
  check('Enter a title or a note.')
  tap('Title')
  assert.equal(guest.editor().multiline, false)
  type('Caf')
  type(title)
  assert.equal(guest.submitEditor(), true)
  assert.equal(guest.editor().multiline, true)
  type(note)
  rotate(true)
  tap('Note')
  assert.equal(guest.editor().value, note)
  tap('Title')
  assert.equal(guest.editor().value, title)
  tap('Save')
  assert.equal(guest.editor(), undefined)
  check('1 note', title, 'Start here')
  launch()
  check('1 note', title)
  tap(title)
  tap('Note')
  assert.equal(guest.editor().value, note)
  type('Do not save')
  tap('Cancel')
  tap(title)
  tap('Note')
  assert.equal(guest.editor().value, note)
  const edited = note.replace('here', 'there')
  type(edited, 11)
  tap('Save')
  tap('New note')
  tap('Note')
  type('A second note')
  tap('Save')
  check('2 notes', 'Untitled', title)
  launch()
  tap(title)
  tap('Note')
  assert.equal(guest.editor().value, edited)
  tap('Delete')
  check('Delete this note?', 'Keep', 'Delete note')
  tap('Keep')
  check('Save', 'Delete')
  tap('Delete')
  rotate(true)
  tap('Delete note')
  check('1 note', 'Untitled')
  launch()
  tap('Untitled')
  tap('Note')
  assert.equal(guest.editor().value, 'A second note')
  tap('Delete')
  tap('Delete note')
  launch()
  check('0 notes', 'No notes yet')

  // Exercise the native InputConnection's offset handling at the document
  // limits, including selection and replacement next to a surrogate pair.
  tap('New note')
  tap('Title')
  type('🌿'.repeat(80))
  const before = guest.editor()
  assert.equal(guest.edit(before.value + 'x', 161, 161, before.id), false)
  assert.equal(guest.editor().value, before.value)
  type('Long note')
  tap('Note')
  const full = '文🌿tests\n'.repeat(125)
  assert.equal(Array.from(full).length, 1000)
  type(full, 3)
  check('1000 / 1000')
  assert.equal(guest.edit(full, 3, 1), true)
  draw()
  const replacement = '文🍊' + full.slice(3)
  type(replacement, 3)
  assert.equal(guest.edit(replacement + 'x', replacement.length + 1, replacement.length + 1), false)
  tap('Save')
  launch()
  tap('Long note')
  tap('Note')
  assert.equal(guest.editor().value, replacement)
  const field = controls.find(c => c.label === 'Note')
  const anchor = guest.editor().start
  for (const [action, fraction] of [[0, 0.8], [2, 0.2], [1, 0.2]]) {
    guest.pointer(action, field.x + field.w / 2, field.y + field.h * fraction)
  }
  draw()
  assert.equal(guest.editor().start, anchor, 'Scrolling must not move the selection')
  tap('Note')
  assert.ok(guest.editor().start > anchor, 'Dragging reveals later lines at the same tap location')
  guest.back()
  draw()
  check('1 note')

  // The oldest item must still be reachable on a short landscape screen.
  for (let i = 0; i < 8; i++) {
    tap('New note')
    tap('Title')
    type('Page ' + i)
    tap('Save')
  }
  rotate(true)
  check('9 notes', 'Page 7')
  for (let page = 0; page < 8 && !text.includes('Long note'); page++) tap('Next')
  tap('Long note')
  tap('Note')
  assert.equal(guest.editor().value, replacement)
  tap('Delete')
  guest.back()
  draw()
  check('Edit note', 'Save', 'Delete')
  tap('Cancel')
  tap('Previous')
  launch()
  check('9 notes', 'Page 7')
  tap('Page 7')
  let profiles = 0
  for (const model of devices.filter(d => d.os === 'android')) {
    for (const open of model.hinges ? [false, true] : [false]) for (const landscape of [false, true]) {
      display = metrics(model, open, landscape)
      guest.configure(display, false)
      draw()
      for (const name of ['Title', 'Note', 'Cancel', 'Save', 'Delete']) {
        const item = controls.find(c => c.label === name)
        assert.ok(item && item.w >= 44 * display.scale && item.h >= 44 * display.scale && item.x >= 0 && item.y >= 0 &&
          item.x + item.w <= display.px && item.y + item.h <= display.py,
          model.id + ' undersized or clipped ' + name + ' ' + JSON.stringify(item))
      }
      profiles++
    }
  }
  assert.ok(profiles > 0)
  t.diagnostic(profiles + ' Android display, fold and rotation configurations checked')

  // Fill all remaining slots. Repeated titles must not overwrite a note.
  launch()
  for (let i = 9; i < 50; i++) {
    tap('New note')
    tap('Title')
    type('Notebook')
    tap('Note')
    type('Entry ' + i)
    tap('Save')
  }
  launch()
  check('50 notes', 'Notebook full')
  assert.ok(!controls.some(c => c.label === 'New note'))
  tap('Notebook')
  tap('Note')
  assert.equal(guest.editor().value, 'Entry 49')
  tap('Delete')
  tap('Delete note')
  check('49 notes', 'New note')
  tap('Notebook')
  tap('Note')
  assert.equal(guest.editor().value, 'Entry 48')
})
