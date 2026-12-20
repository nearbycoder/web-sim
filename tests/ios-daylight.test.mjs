import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { buildDaylight } from '../scripts/build-daylight.mjs'
import { byId, devices, metrics } from '../runtime/devices.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { unpackIPA, digest } from '../runtime/ios/package.mjs'
import { Views } from '../runtime/ios/views.mjs'

const compiler = ['clang', 'ld64.lld'].every(tool => spawnSync(tool, ['--version']).status === 0)

test('Daylight runs offline, switches forecasts and units, and restores its UIKit controls', {
  skip: !compiler,
}, async t => {
  const bytes = await buildDaylight()
  const { app, binary, icon, resources } = await unpackIPA(bytes)
  assert.equal(app.title, 'Daylight')
  assert.ok(icon?.length > 0)
  assert.equal(await digest(await buildDaylight()), app.hashes.ipa, 'reproducible artwork and IPA')
  const oil = await loadOil(await readFile('public/ios.wasm'))
  const uc = await MUnicorn()
  const display = metrics(byId.get('iphone-18-pro'))
  function launch(storage) {
    const guest = new Views(uc, binary, { oil, display, resources, bundle: app.bundle, storage })
    t.after(() => guest.close())
    assert.equal(guest.launch(app.bundle)[0], 0n)
    guest.advance()
    assert.equal(guest.tree[0].framework, 'UIKit')
    return guest
  }
  let guest = launch()
  const element = id => guest.tree[0].elements.find(n => n.identifier === id)
  const tap = id => guest.activate(element(id).action)
  const text = id => element(id).text
  const hours = prefix => Array.from({ length: 6 }, (_, i) => text(prefix + i))
  function forecast(name, picture, condition, temperatures) {
    assert.ok(element('location').children[0].text.includes(name))
    assert.equal(element('landscape').texture, picture)
    assert.equal(text('conditions'), condition)
    assert.deepEqual([text('temperature'), text('high'), text('low')], temperatures)
    assert.equal(text('degrees0'), text('temperature'))
    const images = guest.tree[0].elements.filter(node => node.kind === 'image')
    assert.ok(images.length >= 7, 'landscape and six hourly symbols')
    for (const node of images) {
      assert.ok(node.bundleImage && resources[node.texture], node.texture)
      assert.ok(node.imageWidth * node.imageHeight <= 1048576, node.texture)
    }
  }

  forecast('Alpine Lake', 'Alpine.png', 'Mostly sunny', ['68°', '74°', '53°'])
  assert.deepEqual(hours('hour'), ['Now', '6PM', '7PM', '8PM', '9PM', '10PM'])
  assert.deepEqual(hours('degrees'), ['68°', '66°', '64°', '61°', '59°', '57°'])
  tap('units')
  assert.equal(element('units').children[0].text, '°C')
  assert.deepEqual(hours('degrees'), ['20°', '19°', '18°', '16°', '15°', '14°'])
  tap('location')
  forecast('Cedar Bay', 'Harbor.png', 'Clear night', ['14°', '18°', '8°'])
  assert.deepEqual(hours('hour'), ['Now', '11PM', '12AM', '1AM', '2AM', '3AM'])
  tap('location')
  forecast('Silver Pass', 'Summit.png', 'Light snow', ['-2°', '1°', '-6°'])
  assert.deepEqual(hours('degrees'), ['-2°', '-1°', '-1°', '-1°', '0°', '1°'])
  const preferences = [...guest.prefs]
  guest.close()
  guest = launch({ preferences })
  forecast('Silver Pass', 'Summit.png', 'Light snow', ['-2°', '1°', '-6°'])
  tap('location')
  forecast('Alpine Lake', 'Alpine.png', 'Mostly sunny', ['20°', '23°', '12°'])
  tap('units')
  assert.equal(element('units').children[0].text, '°F')
  assert.equal(text('temperature'), '68°')

  let count = 0
  for (const device of devices.filter(d => d.os === 'ios')) {
    for (const open of device.inner ? [false, true] : [false]) for (const rotated of [false, true]) {
      const screen = metrics(device, open, rotated)
      Object.assign(guest.options, { display: screen, tablet: screen.pad })
      guest.begin()
      guest.refresh()
      const { width, height, top, right, bottom, left } = screen
      const background = element('landscape').bounds
      assert.ok(background.x <= 0 && background.x + background.width >= width)
      assert.ok(background.y <= 0 && background.y + background.height >= height)
      const sun = element('light')
      assert.equal(sun.bounds.width, sun.bounds.height)
      assert.equal(sun.cornerRadius, sun.bounds.width / 2)
      for (const node of guest.tree[0].elements) {
        if (node.identifier === 'landscape' || node.texture === 'Shade.png') continue
        const b = node.bounds
        const detail = device.id + ' ' + (node.identifier || node.texture || node.kind)
        assert.ok(b.x >= left && b.x + b.width <= width - right, detail)
        assert.ok(b.y >= top && b.y + b.height <= height - bottom, detail)
        if (node.action) assert.ok(b.width >= 44 && b.height >= 44, detail)
      }
      count++
    }
  }
  t.diagnostic('Verified full-bleed art and safe-area layout on ' + count + ' iOS display configurations')
})
