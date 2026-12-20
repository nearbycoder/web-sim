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
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await loadUnicorn(MUnicorn)
const oil = await loadOil(await readFile('public/ios.wasm'))
const fixture = arm64Fixture(words => words(0x200, 0xd65f03c0))
const scanner = '_$s9VisionKit25DataScannerViewControllerC'

function guest(t, binary = fixture, options = {}) {
  const blocked = () => assert.fail('Capability queries must stay local')
  const g = new Views(uc, binary, {
    oil, request: blocked, webSocket: blocked, authenticate: blocked, openURL: blocked,
    ...options,
  })
  t.after(() => g.close())
  return g
}

test('VisionKit capability reads return false without requesting or changing camera permission', t => {
  const permissions = { camera: 'granted' }
  const g = guest(t, fixture, { permissions, mediaSources: [1] })
  for (const property of ['isSupported', 'isAvailable']) {
    for (const thunk of ['', 'Tj']) {
      const getter = g.symbol(scanner + '11' + property + 'SbvgZ' + thunk)
      for (const priorReturn of [1, 42]) {
        assert.equal(g.call(getter, { 0: priorReturn })[0], 0n)
      }
    }
  }
  const send = g.symbol('_objc_msgSend')
  const documentCamera = g.symbol('_OBJC_CLASS_$_VNDocumentCameraViewController')
  assert.equal(g.call(send, { 0: documentCamera, 1: g.cstring('isSupported') })[0], 0n)
  assert.deepEqual(permissions, { camera: 'granted' })
  assert.equal(g.waiters.length, 0)
})

test('VisionKit support probes do not claim camera operations or other receivers', t => {
  const g = guest(t)
  assert.throws(() => g.dispatch(scanner + '13startScanningyyKF'), /Unimplemented iOS import/)
  assert.throws(() => g.dispatch(scanner + '11isSupportedSbvgZTj_extra'), /Unimplemented iOS import/)
  assert.throws(() => g.call(g.symbol('_objc_msgSend'), {
    0: g.symbol('_OBJC_CLASS_$_NSObject'), 1: g.cstring('isSupported'),
  }),
    /Unsupported Objective-C message/)
})

test('ShortcutsLink calls the guest tap closure and reports the missing system destination', t => {
  const binary = arm64Fixture(words => {
    // Increment the counter in the Swift closure context (x20).
    words(0x200, 0xf9400289, 0x91000529, 0xf9000289, 0xd65f03c0)
  })
  const g = guest(t, binary)
  const out = g.alloc(32), counter = g.alloc(16)
  g.put(counter, 0)
  const link = g.symbol('_$s19_AppIntents_SwiftUI13ShortcutsLinkV6actionACyyc_tcfC')
  g.call(link, { 0: g.image.base + 0x200, 1: counter, 8: out })
  const button = g.property(g.ptr(out))
  assert.equal(button.kind, 'button')
  assert.equal(button.text, 'Open in Shortcuts')
  assert.equal(g.word(counter), 0n)
  g.activate(button.action)
  assert.equal(g.word(counter), 1n)
  assert.equal(g.alert.title, 'Shortcuts unavailable')
  const stale = g.alert.elements[0].action
  g.activate(stale)
  assert.equal(g.alert, undefined)
  g.presentShare({ share: 'Example' })
  g.activate(stale)
  assert.equal(g.alert.title, 'Share')
  g.back()
  g.activate(button.action)
  assert.equal(g.word(counter), 2n)
  g.back()
  assert.equal(g.alert, undefined)
})

const ipa = '.work/github-ipas/Axolotl-iOS.ipa'
test('Axolotl Settings keeps its export preference through folding, rotation and tablet layout', {
  skip: !existsSync(ipa) && 'Axolotl development IPA is unavailable',
  timeout: 90_000,
}, async t => {
  const { app, binary, resources, images } = await unpackIPA(await readFile(ipa))
  const display = metrics(byId.get('iphone-duo'))
  const g = guest(t, binary, { app, bundle: app.bundle, resources, images, display })
  g.launch(app.bundle)
  const elements = type => g.tree.find(p => p.type === type)?.elements ?? []
  const settings = elements('SidebarView').find(e =>
    e.kind === 'button' && e.children?.some(c => c.system === 'gearshape'))
  assert.ok(settings?.action)
  g.activate(settings.action)
  const picker = title => elements('AppearanceSettings').find(e =>
    e.kind === 'picker' && e.text === title)
  const choices = title => picker(title)?.children ?? []
  const choose = (title, value) => {
    const row = picker(title)
    if (title === 'Font') {
      assert.equal(row.style, 'menu')
      g.activate(row.action)
      assert.deepEqual(g.menu.elements.map(e => [e.text, e.selected]), row.children.map(e => [e.text, e.selected]))
    } else assert.equal(row.action, undefined)
    const option = (g.menu?.elements ?? row.children).find(e => e.text === value)
    assert.ok(option?.action, title + ' – ' + value)
    g.activate(option.action)
    assert.equal(g.menu, undefined)
    assert.deepEqual(choices(title).filter(e => e.selected).map(e => e.text), [value])
  }
  choose('Appearance', 'Dark')
  choose('Font', 'New York')
  const option = () => elements('DataSettings').find(e =>
    e.kind === 'toggle' && e.text === 'Keep tags when exporting')
  const original = option()?.selected
  assert.equal(typeof original, 'boolean')
  g.activate(option().action)
  assert.equal(option().selected, !original)
  if (g.symbols.has('_$s19_AppIntents_SwiftUI13ShortcutsLinkV6actionACyyc_tcfC')) {
    const link = elements('AgentSettings').find(e => e.text === 'Open in Shortcuts')
    assert.ok(link?.action)
    g.activate(link.action)
    assert.equal(g.alert.title, 'Shortcuts unavailable')
    g.activate(g.alert.elements[0].action)
    assert.equal(g.alert, undefined)
  }
  for (const [id, open, rotated] of [
    ['iphone-duo', true, false], ['ipad-pro-13-m5', false, true],
    ['ipad-pro-13-m5', false, false], ['iphone-duo', false, false],
  ]) {
    const display = metrics(byId.get(id), open, rotated)
    Object.assign(g.options, { display, tablet: display.pad })
    g.begin()
    g.refresh()
    g.advance()
    assert.equal(option()?.selected, !original)
    assert.equal(choices('Appearance').find(e => e.selected)?.text, 'Dark')
    assert.equal(choices('Font').find(e => e.selected)?.text, 'New York')
  }
  choose('Appearance', 'System')
  choose('Font', 'System')
  g.back()
  assert.equal(elements('SettingsView').length, 0)
  assert.ok(elements('SidebarView').length)
  assert.equal(await digest(binary), app.hashes.executable)
  assert.equal(await digest(await readFile(ipa)), app.hashes.ipa)
})
