import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId, metrics } from '../runtime/devices.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { digest, unpackIPA } from '../runtime/ios/package.mjs'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { Views } from '../runtime/ios/views.mjs'

const path = '.work/github-ipas/Axolotl-iOS.ipa'
const fixture = {
  skip: !existsSync(path) && 'Axolotl development IPA is unavailable',
  timeout: 90_000,
}
const welcome = 'Welcome to Axolotl'
const cheatsheet = 'Markdown Cheatsheet'

async function launch(t, model) {
  const { app, binary, resources, images } = await unpackIPA(await readFile(path), await readFile('public/lzfse.wasm'))
  const oil = await loadOil(await readFile('public/ios.wasm'))
  const device = byId.get(model)
  const display = metrics(device)
  const blocked = t.mock.fn(() => assert.fail('Unexpected external request'))
  const guest = new Views(await loadUnicorn(MUnicorn), binary, {
    oil, app, bundle: app.bundle, resources, images, display, tablet: display.pad,
    storage: {}, timeZone: 'UTC', online: false, airplane: true,
    request: blocked, nwTransport: blocked, webSocket: blocked, openURL: blocked, authenticate: blocked,
  })
  t.after(async () => {
    guest.close()
    assert.equal(blocked.mock.callCount(), 0)
    assert.equal(await digest(binary), app.hashes.executable)
    assert.equal(await digest(await readFile(path)), app.hashes.ipa)
  })
  guest.launch(app.bundle)
  guest.advance()

  // Each rebuild can give a different control the previous action number.
  // Resolve both the title and its current guest List selection every time.
  function row(title) {
    const type = title === 'Notes' ? 'SidebarView' : 'NoteRow'
    const matches = guest.tree.filter(p => p.type === type).flatMap(p =>
      p.elements.filter(e => e.text === title && e.action))
    assert.equal(matches.length, 1, title)
    const [element] = matches
    const command = guest.actions.get(element.action)
    assert.ok(command?.selection && command.item, title)
    assert.equal(command.selected, element.selected, title)
    return { element, command }
  }
  const bodies = new Map()
  function expect(layout, selected) {
    const visible = guest.tree.filter(p => p.columnWidth > 0)
    const columns = {
      sidebar: ['sidebar'], list: ['detail'], editor: ['supplementary'],
      wide: ['sidebar', 'detail', 'supplementary'],
    }[layout]
    assert.deepEqual(new Set(visible.map(p => p.column)), new Set(columns))
    assert.equal(guest.canGoBack, layout === 'list' || layout === 'editor')
    const notes = row('Notes')
    assert.equal(notes.element.selected, true)
    assert.equal(!!notes.command.collapsed, !columns.includes('sidebar'))
    const rows = [row(welcome), row(cheatsheet)]
    assert.equal(rows[0].command.selection, rows[1].command.selection)
    for (const { element, command } of rows) {
      assert.equal(!!command.collapsed, !columns.includes('detail'), element.text)
      assert.equal(element.selected, element.text === selected, element.text)
    }
    const editors = visible.filter(p => p.type === 'MarkdownEditor')
      .flatMap(p => p.elements.filter(e => e.kind === 'field' && e.multiline))
    const editing = columns.includes('supplementary') && !!selected
    assert.equal(editors.length, editing ? 1 : 0)
    if (editing) {
      const [field] = editors
      assert.ok(field.action && guest.actions.has(field.action))
      assert.equal(field.value.split('\n', 1)[0], '# ' + selected)
      if (bodies.has(selected)) assert.equal(field.value, bodies.get(selected))
      else bodies.set(selected, field.value)
    }
  }
  return {
    expect,
    tap(title) { guest.activate(row(title).element.action) },
    back() { guest.back() },
    setOpen(open) {
      const display = metrics(device, open)
      Object.assign(guest.options, { display, tablet: display.pad })
      guest.begin()
      guest.refresh()
      guest.advance()
    },
  }
}

for (const model of ['iphone-18-pro', 'iphone-duo']) {
  test(`Axolotl reopens the selected tagged row after Back on ${model}`, fixture, async t => {
    const { expect, tap, back, setOpen } = await launch(t, model)
    expect('sidebar')
    tap('Notes')
    expect('list')
    tap(welcome)
    expect('editor', welcome)
    // A registered command from the collapsed list cannot change the editor.
    tap(cheatsheet)
    expect('editor', welcome)
    back()
    expect('list', welcome)
    if (model === 'iphone-duo') {
      // Unfolding shows the selected note. Folding again should remember
      // that Back had moved the compact layout to the list.
      setOpen(true)
      expect('wide', welcome)
      setOpen(false)
      expect('list', welcome)
    }
    tap(welcome)
    expect('editor', welcome)
    back()
    tap(cheatsheet)
    expect('editor', cheatsheet)
    if (model === 'iphone-duo') {
      setOpen(true)
      expect('wide', cheatsheet)
      tap(welcome)
      expect('wide', welcome)
      tap(cheatsheet)
      setOpen(false)
      expect('editor', cheatsheet)
    }
    back()
    expect('list', cheatsheet)
    back()
    expect('sidebar', cheatsheet)
    tap('Notes')
    expect('list', cheatsheet)
    tap(cheatsheet)
    expect('editor', cheatsheet)
  })
}

test('Axolotl changes tagged notes in place across the three iPad columns', fixture, async t => {
  const { expect, tap } = await launch(t, 'ipad-pro-13-m5')
  // RootView restores the first available note on regular-width launch.
  expect('wide', welcome)
  for (const title of [welcome, cheatsheet, cheatsheet, welcome]) {
    tap(title)
    expect('wide', title)
  }
})
