import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { decode } from 'fast-png'
import { byId, devices, metrics } from '../../runtime/devices.mjs'
import { loadOil } from '../../runtime/ios/oil.mjs'
import { unpackIPA } from '../../runtime/ios/package.mjs'
import { Views } from '../../runtime/ios/views.mjs'
import { openDex } from '../../runtime/android/dex.mjs'
import { primaryDex, unpackAPK } from '../../runtime/android/package.mjs'
import { capabilities, compile } from '../build/runner.mjs'
import { getTemplate } from '../host/project.mjs'

const project = await getTemplate('daymark')
const tools = await capabilities()

function exercise(t, platform, launch) {
  let now = Date.UTC(2026, 11, 31, 12)
  t.mock.method(Date, 'now', () => now)
  let screen = launch()
  t.after(() => screen?.close())
  const check = (date, count) => {
    const { labels, controls } = screen.read()
    for (const label of ['Daymark', date, count + ' of 4 complete', count * 25 + '%',
      'Drink water', 'Take a walk', 'Read a book', 'Wind down']) {
      assert.ok(labels.includes(label), 'missing ' + label + ' in ' + JSON.stringify(labels))
    }
    assert.equal(controls.filter(c => c.label.endsWith(', complete')).length, count)
    assert.equal(controls.filter(c => c.label.endsWith(', incomplete')).length, 4 - count)
    assert.equal(controls.filter(c => c.label.endsWith(', selected')).length, 1)
  }
  function tap(prefix) {
    const button = screen.read().controls.find(c => c.label.startsWith(prefix))
    assert.ok(button, 'missing control ' + prefix)
    screen.tap(button)
  }

  check('Dec 31, 2026', 0)
  tap('Drink water')
  check('Dec 31, 2026', 1)
  tap('Drink water')
  check('Dec 31, 2026', 0)
  for (const name of ['Take a walk', 'Wind down', 'Read a book', 'Drink water']) tap(name)
  check('Dec 31, 2026', 4)
  tap('Reset day')
  check('Dec 31, 2026', 0)
  tap('Undo reset')
  check('Dec 31, 2026', 4)
  tap('Wednesday, Dec 30')
  check('Dec 30, 2026', 0)
  tap('Read a book')
  check('Dec 30, 2026', 1)
  tap('Today, ')
  check('Dec 31, 2026', 4)

  const saved = screen.close()
  screen = launch(saved)
  check('Dec 31, 2026', 4)
  tap('Wednesday, Dec 30')
  check('Dec 30, 2026', 1)
  tap('Today, ')

  // A stale reset must never clear another day's checks.
  now += 86_400_000
  tap('Reset day')
  check('Jan 1, 2027', 0)
  tap('Thursday, Dec 31')
  check('Dec 31, 2026', 4)
  tap('Today, ')
  tap('Wind down')
  check('Jan 1, 2027', 1)

  let profiles = 0
  for (const device of devices.filter(d => d.os === platform)) {
    for (const open of device.inner ? [false, true] : [false]) for (const rotated of [false, true]) {
      const next = metrics(device, open, rotated)
      screen.resize(next)
      check('Jan 1, 2027', 1)
      const { controls } = screen.read()
      assert.equal(controls.length, 12, device.id)
      const scale = platform === 'android' ? next.scale : 1
      for (const { label, x, y, w, h } of controls) {
        assert.ok(x / scale >= next.left - 1 && y / scale >= next.top - 1 && w > 0 && h > 0 &&
          (x + w) / scale <= next.width - next.right + 1 && (y + h) / scale <= next.height - next.bottom + 1,
          device.id + ' clipped ' + label)
      }
      profiles++
    }
  }
  t.diagnostic(profiles + ' display, fold and orientation combinations checked')

  if (platform === 'ios') {
    // Local midnight in Chicago arrives six hours after midnight UTC.
    now = Date.UTC(2027, 0, 2, 5, 59, 59)
    screen.timeChanged()
    check('Jan 1, 2027', 1)
    now += 1_000
    screen.timeChanged()
    check('Jan 2, 2027', 0)
    tap('Friday, Jan 1')
    check('Jan 1, 2027', 1)
    tap('Today, ')

    // If the system callback is delayed, a fresh check on Today still counts.
    now += 86_400_000
    tap('Take a walk')
    check('Jan 3, 2027', 1)
    tap('Saturday, Jan 2')
    check('Jan 2, 2027', 0)
    now += 86_400_000
    tap('Read a book')
    check('Jan 4, 2027', 0)
    tap('Sunday, Jan 3')
    check('Jan 3, 2027', 1)
    tap('Saturday, Jan 2')
    check('Jan 2, 2027', 0)

    // At 00:05 after the spring clock change, seven local dates must
    // still be consecutive even though one of those days had 23 hours.
    now = Date.UTC(2027, 2, 15, 5, 5)
    screen.timeChanged()
    check('Mar 15, 2027', 0)
    assert.deepEqual(screen.read().controls.filter(c => c.label.includes('Mar ')).map(c => c.label), [
      'Tuesday, Mar 9, 2027', 'Wednesday, Mar 10, 2027', 'Thursday, Mar 11, 2027',
      'Friday, Mar 12, 2027', 'Saturday, Mar 13, 2027', 'Sunday, Mar 14, 2027',
      'Today, Mar 15, 2027, selected',
    ])
    tap('Sunday, Mar 14')
    check('Mar 14, 2027', 0)
  }
}

test('Daymark ARM64 IPA saves independent days and responds to native UIKit actions',
  { skip: !tools.sandbox || !tools.ios.available }, async t => {
    const { bytes } = await compile(project, 'ios')
    const { app: info, binary } = await unpackIPA(bytes)
    assert.equal(info.bundle, project.app.id)
    const oil = await loadOil(await readFile(new URL('../../public/ios.wasm', import.meta.url)))
    const cpu = await MUnicorn()
    exercise(t, 'ios', storage => {
      const display = metrics(byId.get('iphone-18-pro'))
      const guest = new Views(cpu, binary, { oil, display, storage, bundle: info.bundle, timeZone: 'America/Chicago' })
      guest.launch(info.bundle)
      guest.advance()
      return {
        read() {
          const nodes = guest.tree[0].elements
          return {
            labels: nodes.map(n => n.text),
            controls: nodes.filter(n => n.action).map(n => ({
              id: n.action, label: n.accessibility || n.text || n.children?.[0]?.text,
              x: n.bounds.x, y: n.bounds.y, w: n.bounds.width, h: n.bounds.height,
            })),
          }
        },
        tap: button => guest.activate(button.id),
        timeChanged() {
          // Invoke the real delegate entry point just as UIKit does at midnight.
          const find = name => [...guest.objects].find(([, obj]) => obj.name === name)[0]
          const delegate = find('DaymarkDelegate')
          const method = guest.method(guest.ptr(delegate), 'applicationSignificantTimeChange:')
          assert.ok(method?.imp, 'missing time change handler')
          guest.begin()
          guest.call(method.imp, { 0: delegate, 1: method.sel, 2: find('UIApplication'), 21: 0 })
          guest.refresh()
        },
        resize(next) {
          Object.assign(guest.options, { display: next, tablet: next.pad })
          guest.begin()
          guest.refresh()
        },
        close() {
          const preferences = [...guest.prefs]
          guest.close()
          return { preferences }
        },
      }
    })
  })

test('Daymark APK saves independent days and responds to touch on Android phones, foldables and tablets',
  { skip: !tools.sandbox || !tools.android.available }, async t => {
    const { bytes } = await compile(project, 'android')
    const { app: info, icon } = await unpackAPK(bytes)
    assert.equal(info.bundle, project.app.id)
    assert.equal(info.android.target, 35)
    assert.ok(icon, 'the adaptive launcher icon must also load in Web Sim')
    const { width, height } = decode(icon)
    assert.ok(width === height && width >= 108)
    const dex = primaryDex(bytes)
    exercise(t, 'android', snapshot => {
      const labels = [], controls = []
      const guest = openDex(dex, info, {
        measure: (text, size) => text.length * size / 2,
        box() {},
        label: text => labels.push(text),
        control: (id, label, x, y, w, h) => controls.push({ id, label, x, y, w, h }),
      }, undefined, undefined, {
        snapshot,
        save: bytes => { snapshot = bytes.slice() },
        invalid: () => assert.fail('invalid Android save'),
      })
      guest.configure(metrics(byId.get('pixel-7')), false)
      return {
        read() {
          labels.length = controls.length = 0
          guest.render()
          return { labels, controls }
        },
        tap({ x, y, w, h }) {
          guest.pointer(0, x + w / 2, y + h / 2)
          guest.pointer(1, x + w / 2, y + h / 2)
        },
        resize(next) {
          guest.configure(next, false)
        },
        close() {
          guest.destroy()
          return snapshot
        },
      }
    })
  })
