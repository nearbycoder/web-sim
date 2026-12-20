import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import 'fake-indexeddb/auto'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { decode } from 'fast-png'
import { byId, metrics } from '../runtime/devices.mjs'
import { GuestCookies } from '../runtime/guest-cookies.mjs'
import { renderPNG } from '../runtime/ios/graphics.mjs'
import { imageFromData, imageRepresentation } from '../runtime/ios/image-codecs.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { digest, unpackIPA } from '../runtime/ios/package.mjs'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { IOSState, savedFields } from '../web/ios-state.mjs'

function photo(width, height, color) {
  const rect = [0, 0, width, height]
  const bytes = renderPNG({ x: 0, y: 0, width, height }, [{ rect, color }])
  return { name: 'field.png', type: 'image/png', bytes, width, height }
}
const green = photo(12, 16, [40, 160, 55, 1])
const blue = photo(30, 20, [55, 90, 190, 1])
function jpegPhoto() {
  const { width, height, bytes } = photo(768, 256, [66, 130, 235, 1])
  const jpeg = imageRepresentation(imageFromData(bytes), false, 0.9)
  return { name: 'river.jpg', type: 'image/jpeg', bytes: new Uint8Array(jpeg), width, height }
}
const text = { name: 'details.txt', type: 'text/plain', bytes: new TextEncoder().encode('Attachment check 📝') }
const title = 'Field notes 📝'
const heading = '# ' + title

// Drive only the original guest's actions and the worker's user-selected file
// interface. Storage checks use a fresh VM and a fresh encrypted store handle.
async function session(t, device, path) {
  const ipa = await readFile(path)
  const { app, binary, resources, images } = await unpackIPA(ipa, await readFile('public/lzfse.wasm'))
  const profile = crypto.randomUUID(), display = metrics(byId.get(device))
  const blocked = t.mock.fn(() => assert.fail('Unexpected external request'))
  let guest, state, note
  t.after(async () => {
    guest?.close()
    assert.equal(blocked.mock.callCount(), 0)
    assert.equal(await digest(binary), app.hashes.executable)
    assert.equal(await digest(await readFile(path)), app.hashes.ipa)
  })
  function elements(type) {
    return guest.tree.filter(p => !type || p.type === type).flatMap(p => p.elements)
  }
  const editor = () => elements('MarkdownEditor').find(e => e.kind === 'field' && e.multiline)
  function rows(name) {
    const [store] = guest._sqlite.pathStores.values()
    const table = store.tables.get(name)
    return table.rows.map(r => Object.fromEntries(table.columns.map((c, i) => [c.name, r.vals[i]])))
  }
  const bodies = () => rows('records').filter(r => r.entity === 'note' && r.field === 'body')
  function tap(label, page) {
    const targets = guest.menu?.elements ?? elements(page)
    const button = targets.find(e => e.action &&
      (e.text === label || e.accessibility === label || e.children?.some(c => c.text === label)))
    assert.ok(button, 'Missing guest action ' + label)
    guest.activate(button.action)
  }
  async function launch() {
    guest?.close()
    const { openAppStorage } = await import('../web/storage.mjs?' + crypto.randomUUID())
    const store = await openAppStorage(profile, app)
    const storage = await store.load(savedFields)
    const oil = await loadOil(await readFile('public/ios.wasm'))
    guest = new Views(await loadUnicorn(MUnicorn), binary, {
      oil, app, bundle: app.bundle, resources, images, display, tablet: display.pad,
      storage, cookieStore: new GuestCookies(storage.cookies), timeZone: 'UTC',
      request: blocked, webSocket: blocked, openURL: blocked, authenticate: blocked,
    })
    state = new IOSState(guest, store, event => assert.fail(event.kind))
    guest.launch(app.bundle)
    guest.advance()
    if (!display.pad) tap('Notes', 'SidebarView')
    if (note) {
      assert.ok(bodies().some(r => r.id === note))
      tap(title, 'NoteRow')
    } else {
      const before = new Set(bodies().map(r => r.id))
      tap('New Note', 'NoteListView')
      note = bodies().find(r => !before.has(r.id)).id
    }
    await state.flush()
    assert.ok(editor()?.action)
  }
  async function autosave(prior) {
    const task = guest.waiters.find(w => !prior.has(w) && w.reason === 'sleep' &&
      state.policy.delay_ms(w.reason, Math.ceil(w.until - performance.now())) >= 0)
    assert.ok(task, 'Expected a guest autosave after the edit')
    guest.resume(task)
    guest.advance()
    await state.flush()
  }
  async function edit(value) {
    const prior = new Set(guest.waiters)
    guest.input(editor().action, value)
    await autosave(prior)
    assert.equal(editor().value, value)
  }
  async function attach(kind, files) {
    const prior = new Set(guest.waiters)
    const before = editor().value
    tap('More')
    tap('Attach')
    tap(kind)
    const picker = guest.picker
    assert.equal(picker.kind, kind.toLowerCase())
    assert.equal(picker.multiple, true)
    if (kind === 'Photo') assert.deepEqual(picker.accept, ['image/*'])
    const selected = files.map(({ name, type, bytes }) => ({ name, type, bytes: bytes.slice() }))
    assert.equal(guest.pickerResult(picker.id, selected), true)
    for (const file of selected) file.bytes.fill(0)
    guest.advance()
    assert.equal(guest.picker, undefined)
    assert.equal(guest.pickerResult(picker.id, []), false)
    if (files.length) await autosave(prior)
    else assert.equal(editor().value, before)
  }
  async function sketch(paths, cancel = false) {
    const prior = new Set(guest.waiters)
    const before = editor().value
    const canvas = () => elements().find(e => e.kind === 'canvas')
    tap('More')
    tap('Attach')
    tap('Sketch')
    const sheet = canvas()
    assert.ok(sheet?.action)
    assert.deepEqual(sheet.strokes, [])
    assert.equal(guest.canvasStroke(editor().action, [10, 20]), false)
    assert.equal(guest.canvasStroke(sheet.action, [NaN, 0]), false)
    for (const points of paths) {
      const copy = [...points]
      assert.equal(guest.canvasStroke(sheet.action, copy), true)
      copy.fill(0)
      assert.equal(canvas().action, sheet.action)
    }
    assert.deepEqual(canvas().strokes.map(s => s.points), paths)
    tap(cancel ? 'Cancel' : 'Insert', 'SketchView')
    assert.equal(canvas(), undefined)
    assert.equal(guest.canvasStroke(sheet.action, [10, 20]), false)
    if (cancel || !paths.length) {
      assert.equal(editor().value, before)
      return
    }
    await autosave(prior)
    const name = rows('records').find(r => r.entity === 'attachment' && r.field === 'name' && JSON.parse(r.value) === 'Sketch.png')
    assert.ok(name)
    const hash = rows('records').find(r => r.id === name.id && r.field === 'hash')
    const blob = [...guest.files].find(([url]) => url.endsWith('/blobs/' + JSON.parse(hash.value)))
    const bytes = blob[1].slice()
    const { width, height, data } = decode(bytes)
    // The guest crops to PencilKit bounds with 24 additional points on
    // each edge and draws the resulting image onto an opaque white canvas.
    const xs = paths.flatMap(p => p.filter((_, i) => i % 2 === 0))
    const ys = paths.flatMap(p => p.filter((_, i) => i % 2 === 1))
    const left = Math.min(...xs) - sheet.lineWidth / 2 - 24
    const top = Math.min(...ys) - sheet.lineWidth / 2 - 24
    assert.equal(width, Math.ceil(Math.max(...xs) + sheet.lineWidth / 2 + 24 - left))
    assert.equal(height, Math.ceil(Math.max(...ys) + sheet.lineWidth / 2 + 24 - top))
    assert.deepEqual([...data.slice(0, 4)], [255, 255, 255, 255])
    for (const [i, x] of xs.entries()) {
      const offset = (Math.floor(ys[i] - top) * width + Math.floor(x - left)) * 4
      assert.deepEqual([...data.slice(offset, offset + 4)], [17, 17, 17, 255])
    }
    return { width, height, bytes, type: 'image/png' }
  }
  async function restorePrevious(expected) {
    tap('More')
    tap('Version History')
    const versions = elements('HistoryView').filter(e => e.action && e.kind === 'text')
    assert.ok(versions.length >= 2)
    guest.activate(versions[1].action)
    assert.equal(elements('HistoryView').find(e => e.selectable)?.text, expected)
    tap('Restore', 'HistoryView')
    guest.advance()
    await state.flush()
    assert.equal(elements('HistoryView').length, 0)
  }
  async function verify(files) {
    const body = bodies().find(r => r.id === note)
    const markdown = JSON.parse(body.value).t
    assert.equal(rows('revisions').find(r => r.note === note && r.rev === body.hlc)?.text, markdown)
    const ids = [...markdown.matchAll(/\(attachment:([0-9A-F-]{36})\)/gi)].map(m => m[1])
    assert.equal(ids.length, files.length)
    assert.equal(new Set(ids).size, ids.length)
    const records = rows('records').filter(r => r.entity === 'attachment')
    for (const [i, id] of ids.entries()) {
      const file = files[i]
      const data = Object.fromEntries(records.filter(r => r.id === id).map(r => [r.field, JSON.parse(r.value)]))
      assert.equal(data.note, note)
      assert.equal(data.mime, file.type)
      assert.equal(data.size, file.bytes.length)
      assert.equal(data.hash, await digest(file.bytes))
      assert.ok(markdown.includes((file.width ? '!' : '') + '[' + data.name + '](attachment:' + id + ')'))
      const blob = [...guest.files].find(([url]) => url.endsWith('/blobs/' + data.hash))
      assert.deepEqual(blob?.[1], file.bytes)
    }
    assert.equal(editor().value, markdown.replace(/!\[[^\]]*\]\(attachment:[^)]+\)/g, '\uFFFC'))
    const positions = [...editor().value.matchAll(/\uFFFC/g)].map(match => match.index)
    const photos = files.filter(file => file.width)
    assert.equal(positions.length, photos.length)
    const attachments = editor().attachments ?? []
    assert.equal(attachments.length, photos.length)
    for (const [i, file] of photos.entries()) {
      const { thumbnail, ...placement } = attachments[i]
      assert.deepEqual(placement, { location: positions[i], length: 1, width: file.width, height: file.height })
      assert.match(thumbnail, /^data:image\/png;base64,/)
      if (file.type === 'image/jpeg') {
        const preview = decode(Buffer.from(thumbnail.split(',')[1], 'base64'))
        assert.deepEqual([preview.width, preview.height], [384, 128])
        for (const [channel, expected] of [66, 130, 235, 255].entries()) {
          assert.ok(Math.abs(preview.data[channel] - expected) < 4)
        }
      } else if (Math.max(file.width, file.height) > 384) {
        const preview = decode(Buffer.from(thumbnail.split(',')[1], 'base64'))
        assert.equal(Math.max(preview.width, preview.height), 384)
        assert.ok(preview.data.some(v => v === 17))
      } else assert.equal(thumbnail, 'data:image/png;base64,' + Buffer.from(file.bytes).toString('base64'))
    }
    return markdown
  }
  await launch()
  await edit(heading)
  return { launch, edit, attach, sketch, editor, verify, restorePrevious }
}

// 1.0 and 1.1 use a custom NSTextStorage. Later releases style a standard
// storage via its delegate. Both paths must invoke the original guest code.
for (const name of ['Axolotl-iOS.ipa', ...[2, 1, 0].map(v => `axolotl-v1.${v}.0.ipa`)]) {
  const path = '.work/github-ipas/' + name
  const fixture = { skip: !existsSync(path) && 'Axolotl development IPA is unavailable', timeout: 90_000 }
  test('Axolotl captures ink from its PencilKit canvas and reopens an edited note on iPhone · ' + name, fixture, async t => {
    const s = await session(t, 'iphone-18-pro', path)
    const image = await s.sketch([[10, 22, 75, 60, 120, 25], [15, 60, 85, 21, 140, 53], [125, 36]])
    await s.verify([image])
    await s.edit(heading + '\nAbove.\n\uFFFC\nBelow.')
    const original = await s.verify([image])
    await s.launch()
    assert.equal(await s.verify([image]), original)
  })
  if (name === 'Axolotl-iOS.ipa') test('Axolotl cancels and reopens Sketch, then persists a full iPad drawing', fixture, async t => {
    const s = await session(t, 'ipad-pro-13-m5', path)
    await s.sketch([[10, 20, 30, 40]], true)
    await s.sketch([])
    assert.equal(await s.verify([]), heading)
    const paths = Array.from({ length: 35 }, (_, i) =>
      Array.from({ length: 7 }, (_, j) => [i * 28 + 4 * j, i * 34 + 10 * Math.sin(j) + 10]).flat())
    const image = await s.sketch(paths)
    assert.ok(image.width * image.height > 1024 ** 2)
    const original = await s.verify([image])
    await s.launch()
    assert.equal(await s.verify([image]), original)
  })
  test('Axolotl retains two inline photos, text edits and a file across encrypted iPad restarts · ' + name, fixture, async t => {
    const s = await session(t, 'ipad-pro-13-m5', path)
    await s.attach('Photo', [green, blue])
    assert.equal(s.editor().value, heading + '\n\uFFFC\n\uFFFC\n')
    await s.verify([green, blue])
    await s.edit(heading + '\nBefore photos.\n\uFFFC\n\uFFFC\nAfter photos.')
    await s.attach('File', [text])
    const original = await s.verify([green, blue, text])
    await s.launch()
    assert.equal(await s.verify([green, blue, text]), original)
    await s.edit(s.editor().value.replace('\uFFFC\nAfter photos.', 'After photos.'))
    const edited = await s.verify([green, text])
    await s.launch()
    assert.equal(await s.verify([green, text]), edited)
  })

  test('Axolotl cancels a photo selection and accepts mixed documents on iPhone · ' + name, fixture, async t => {
    const s = await session(t, 'iphone-18-pro', path)
    await s.attach('Photo', [])
    assert.equal(await s.verify([]), heading)
    const image = jpegPhoto()
    await s.attach('File', [text, image])
    const original = await s.verify([text, image])
    await s.launch()
    assert.equal(await s.verify([text, image]), original)
  })

  test('Axolotl Version History restores a removed inline photo and its original link after restart · ' + name, fixture, async t => {
    const now = Date.now
    let offset = 0
    t.mock.method(Date, 'now', () => now() + offset)
    const s = await session(t, 'ipad-pro-13-m5', path)
    await s.attach('Photo', [green, blue])
    const original = await s.verify([green, blue])
    // Let the guest make a separate revision instead of merging recent keystrokes.
    offset += 3_600_000
    await s.edit(heading + '\n\uFFFC\n')
    assert.notEqual(await s.verify([green]), original)
    await s.restorePrevious(original)
    assert.equal(await s.verify([green, blue]), original)
    await s.launch()
    assert.equal(await s.verify([green, blue]), original)
  })
}
