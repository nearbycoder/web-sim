import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId, metrics } from '../runtime/devices.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { digest, unpackIPA } from '../runtime/ios/package.mjs'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { Views } from '../runtime/ios/views.mjs'

// The preparation script passes its exact selection to a read-only process.
// Plain node --test can use any cached subset and never fetches releases.
const prepare = (...args) => execFileSync('python3', ['scripts/prepare-ios-releases.py', ...args],
  { encoding: 'utf8', stdio: 'pipe' })
const plan = process.env.WEB_SIM_IOS_RELEASE_PLAN
const releases = JSON.parse(plan ?? prepare('--list'))
assert.ok(Array.isArray(releases) && releases.length > 0, 'Expected a nonempty release selection')

if (plan === undefined) {
  test('release selection pins each version to a distinct archive and rejects unknown versions', () => {
    assert.equal(releases.length, 7)
    assert.equal(new Set(releases.map(r => r.path)).size, releases.length)
    for (const item of releases) {
      assert.match(item.url, /^https:\/\/github\.com\/nearbycoder\/(dabble|axolotl)\/releases\/download\//)
      assert.match(item.sha256, /^[a-f0-9]{64}$/)
      assert.match(item.executable, /^[a-f0-9]{64}$/)
    }
    const latest = JSON.parse(prepare('--list', '--latest'))
    assert.deepEqual(latest.map(r => r.version), ['1.2.0', '1.3.0'])
    assert.deepEqual(JSON.parse(prepare('--list', 'dabble', '--version', '1.1.0')),
      releases.filter(r => r.app === 'dabble' && r.version === '1.1.0'))
    assert.throws(() => prepare('--list', 'dabble', '--version', '9.9.9'), /no matching pinned version/)
  })

  test('offline preparation fails closed on missing, incomplete or changed archives', async t => {
    const cache = await mkdtemp(join(tmpdir(), 'web-sim-ipa-'))
    t.after(() => rm(cache, { recursive: true, force: true }))
    const args = ['dabble', '--latest', '--cache', cache, '--offline']
    const [release] = JSON.parse(prepare(...args, '--list'))
    const file = join(await realpath(cache), 'Dabble-iOS-unsigned.ipa')
    assert.equal(release.path, file)
    assert.throws(() => prepare(...args, '--test'), /IPA missing from offline cache/)
    await writeFile(file, 'partial')
    assert.throws(() => prepare(...args), /expected .* IPA bytes/)
    await writeFile(file, Buffer.alloc(release.size))
    assert.throws(() => prepare(...args), /IPA SHA-256 mismatch/)
    assert.deepEqual(await readFile(file), Buffer.alloc(release.size))
  })
}

function exercise(g, app) {
  const page = type => g.tree.find(p => p.type === type)
  const hasTitle = (type, title) => page(type)?.elements.some(e => e.kind === 'title' && e.text === title)
  function activate(type, label) {
    const button = page(type)?.elements.find(e => e.action &&
      (e.text === label || e.children?.some(c => c.text === label || c.system === label)))
    assert.ok(button, type + ' has no action for ' + label)
    g.activate(button.action)
  }
  function resize(device, open = false, rotated = false) {
    const display = metrics(byId.get(device), open, rotated)
    Object.assign(g.options, { display, tablet: display.pad })
    g.begin()
    g.refresh()
    g.advance()
  }

  const dabble = app.id === 'dabble'
  const home = dabble ? 'HomeView' : 'SidebarView'
  assert.ok(hasTitle(home, app.title))
  resize('iphone-duo')
  if (dabble) {
    activate(home, 'Today')
    // Dabble reveals its collapsed navigation title as the list scrolls.
    assert.equal(hasTitle('ListScreen', 'Today'), false)
    g.updateScrollGeometry({ offsetY: 120, phase: 'idle' })
    assert.ok(hasTitle('ListScreen', 'Today'))
    g.updateScrollGeometry({ offsetY: 0, phase: 'idle' })
    assert.equal(hasTitle('ListScreen', 'Today'), false)
    g.back()
    assert.ok(page(home))
  }
  activate(home, 'gearshape')
  const checkSheet = () => {
    assert.ok(hasTitle('SettingsView', 'Settings'))
    assert.ok(page('SettingsView').elements.some(e => e.text === (dabble ? 'Backup' : 'Appearance')))
  }
  checkSheet()
  resize('iphone-duo', true)
  checkSheet()
  assert.equal(page(home).column, 'sidebar')
  resize('ipad-pro-13-m5', false, true)
  checkSheet()
  if (dabble) activate('SettingsView', 'Done')
  else g.back()
  assert.equal(page('SettingsView'), undefined)
  assert.equal(page(home).column, 'sidebar')

  const notes = () => page(home).elements.find(e => e.text === 'Notes')?.badge
  if (!dabble) {
    assert.equal(notes(), 2)
    activate('NoteListView', 'New Note')
    assert.equal(notes(), 3)
  }
  resize('ipad-pro-13-m5')
  resize('iphone-duo')
  resize('iphone-18-pro')
  assert.ok(hasTitle(home, app.title))
  if (!dabble) assert.equal(notes(), 3)
}

for (const release of releases) {
  const { app: id, version, path, sha256, executable } = release
  test(id + ' ' + version + ' · original ARM64 guest, Settings, fold and tablet transitions', {
    skip: plan === undefined && !existsSync(path) && 'Run python3 scripts/prepare-ios-releases.py to cache this IPA',
    timeout: 60_000,
  }, async t => {
    const ipa = await readFile(path)
    assert.equal(ipa.length, release.size)
    assert.equal(await digest(ipa), sha256)
    const { app, binary, resources, images } = await unpackIPA(ipa, await readFile('public/lzfse.wasm'))
    assert.equal(app.id, id)
    assert.equal(app.bundle, 'com.nearbycoder.' + id)
    assert.equal(app.version, version)
    assert.equal(app.hashes.executable, executable)
    const oil = await loadOil(await readFile('public/ios.wasm'))
    const display = metrics(byId.get('iphone-18-pro'))
    const blocked = t.mock.fn(() => assert.fail('Unexpected external request in offline fixture'))
    const g = new Views(await loadUnicorn(MUnicorn), binary, {
      oil, app, bundle: app.bundle, resources, images, display, tablet: display.pad, timeZone: 'UTC',
      request: blocked, webSocket: blocked, openURL: blocked, authenticate: blocked,
    })
    t.after(() => g.close())
    g.launch(app.bundle)
    g.advance()
    exercise(g, app)
    assert.equal(blocked.mock.callCount(), 0)
    assert.ok(g.stats().translatedInstructions > 0)
    assert.equal(await digest(binary), executable)
    assert.equal(await digest(ipa), sha256)
  })
}
