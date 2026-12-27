import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { commands } from '../agent/protocol.mjs'
import { byId, deviceRules, devices, metrics, profileIndex } from '../runtime/devices.mjs'
import {
  assertCompatible,
  defaultDeviceId,
  platformMask,
  preferredDevice,
  supportedPlatforms,
  supportsPlatform,
} from '../runtime/platforms.mjs'
import makeDevicesCatalog from '../runtime/wasm/devices-catalog.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const binary = resolve(root, 'dist/blood/docs-checker')
const wasmModuleFile = resolve(root, 'runtime/wasm/devices-catalog.mjs')
const catalog = makeDevicesCatalog({})
const metricFields = [
  'width', 'height', 'px', 'py', 'panelWidth', 'panelHeight',
  'top', 'right', 'bottom', 'left', 'radius', 'density',
  'pad', 'landscape', 'panel',
]

test('native Blood docs-checker matches scripts/check-docs.mjs on the repository', () => {
  assert.ok(existsSync(binary), 'run node scripts/compile-blood.mjs docs-checker first')
  assert.ok(statSync(binary).isFile() && statSync(binary).size > 0, 'native binary must be non-empty')
  const native = spawnSync(binary, [], { cwd: root, encoding: 'utf8', timeout: 30000 })
  const script = spawnSync(process.execPath, [resolve(root, 'scripts/check-docs.mjs')], {
    cwd: root,
    encoding: 'utf8',
    timeout: 30000,
  })
  assert.equal(script.status, 0, script.stderr || script.stdout)
  assert.equal(native.status, 0, native.stderr || native.stdout)
  assert.equal(native.stderr, '')
  assert.equal(native.stdout, script.stdout)
  assert.match(native.stdout, /Checked \d+ Markdown files and \d+ relative links\./)
  assert.match(native.stdout, new RegExp(`Verified ${Object.keys(commands).length} agent/protocol\\.mjs commands in docs/agent-reference\\.md\\.`))
})

test('native Blood docs-checker rejects broken links and missing command sections', () => {
  const dir = mkdtempSync(join(tmpdir(), 'blood-docs-checker-'))
  try {
    mkdirSync(join(dir, 'docs'), { recursive: true })
    mkdirSync(join(dir, 'blood', 'protocol', 'src'), { recursive: true })
    writeFileSync(join(dir, 'README.md'), [
      '# Fixture',
      '[Guide](docs/guide.md)',
      '```sh',
      '[ignored](docs/not-a-link.md)',
      '```',
      '',
    ].join('\n'))
    writeFileSync(join(dir, 'docs', 'guide.md'), '[Home](../README.md)\n')
    writeFileSync(join(dir, 'blood', 'protocol', 'src', 'lib.blood'),
      'Host.action(commands, "first", "desc", Host.object(), true)\nHost.action(commands, "second", "desc", Host.object(), true)\n')
    writeFileSync(join(dir, 'docs', 'agent-reference.md'), '### `first`\n### `second`\n')

    const ok = spawnSync(binary, [], { cwd: dir, encoding: 'utf8', timeout: 30000 })
    assert.equal(ok.status, 0, ok.stderr || ok.stdout)
    assert.equal(ok.stderr, '')
    assert.match(ok.stdout, /Checked 3 Markdown files and 2 relative links\./)
    assert.match(ok.stdout, /Verified 2 agent\/protocol\.mjs commands in docs\/agent-reference\.md\./)

    writeFileSync(join(dir, 'README.md'), '# Fixture\n[Guide](docs/guide.md)\n[Missing](docs/missing.md)\n')
    const broken = spawnSync(binary, [], { cwd: dir, encoding: 'utf8', timeout: 30000 })
    assert.equal(broken.status, 1)
    assert.match(broken.stderr, /Documentation check failed with 1 issue:/)
    assert.match(broken.stderr, /README\.md:3 broken relative link "docs\/missing\.md"/)
    assert.equal(broken.stdout, '')

    writeFileSync(join(dir, 'README.md'), '# Fixture\n[Guide](docs/guide.md)\n')
    writeFileSync(join(dir, 'docs', 'agent-reference.md'), '### `first`\n')
    const missing = spawnSync(binary, [], { cwd: dir, encoding: 'utf8', timeout: 30000 })
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /Documentation check failed with 1 issue:/)
    assert.match(missing.stderr, /missing command section "### `second`" for agent\/protocol\.mjs command "second"/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('devices-catalog is a zero-import pure Blood Wasm package', () => {
  const source = readFileSync(resolve(root, 'blood/devices-catalog/src/lib.blood'), 'utf8')
  const abi = JSON.parse(readFileSync(resolve(root, 'blood/devices-catalog/abi.json'), 'utf8'))
  assert.equal(abi.imports.length, 0)
  assert.ok(!/std\.Unsafe|\bextern\b/.test(source), 'Blood catalog must stay zero-unsafe with no externs')
  const generated = readFileSync(wasmModuleFile, 'utf8')
  assert.match(generated, /"imports":\[\]/)
  assert.equal(catalog.blood, true)
  assert.equal(catalog.model_count(), 57)
})

test('devices-catalog model metadata and lookup match runtime/devices.mjs', () => {
  for (const d of devices) {
    const index = profileIndex(d)
    assert.equal(catalog.find_model(d.id), index + 1, `find_model(${d.id})`)
    assert.equal(catalog.slugify(d.name), d.id, `slugify(${d.name})`)
    assert.equal(catalog.model_platform(index), d.os)
    assert.equal(catalog.model_family(index), d.family)
    assert.equal(catalog.model_shell(index), d.shell)
    assert.equal(catalog.model_brand(index), d.brand)
    assert.equal(catalog.model_hinges(index), d.hinges)
    assert.equal(catalog.model_folds(index), !!d.inner)
    assert.equal(catalog.is_foldable(index), !!d.inner)
    assert.equal(catalog.is_duo(index), d.shell === 'duo')
  }
  assert.equal(catalog.find_model('not-a-real-device'), 0)
  assert.equal(byId.has('iphone-duo'), true)
  assert.equal(catalog.is_duo(profileIndex(byId.get('iphone-duo'))), true)
  assert.equal(catalog.is_foldable(profileIndex(byId.get('iphone-duo'))), true)
})

test('devices-catalog display metrics, panels, fold/duo and measured bounds match 100%', () => {
  let checks = 0
  for (const d of devices) {
    const index = profileIndex(d)
    const folding = !!d.inner
    const duo = d.shell === 'duo'
    for (const open of [false, true]) {
      assert.equal(catalog.active_panel(index, open), open && folding ? 'inner' : 'outer')
      const naturalExact = metrics(d, open, false).exact
      for (const rotated of [false, true]) {
        const expected = metrics(d, open, rotated)
        for (const field of metricFields) {
          let want
          if (field === 'density') want = deviceRules.metric(index, open, rotated, 'density')
          else if (field === 'landscape') want = expected.landscape ? 1 : 0
          else if (field === 'panel') want = Number(deviceRules.metric(index, open, false, 'panel'))
          else if (field === 'pad') want = expected.pad ? 1 : 0
          else want = expected[field]
          assert.equal(catalog.metric(index, open, rotated, field), want, `${d.id} open=${open} rotated=${rotated} ${field}`)
          checks++
        }
        assert.equal(catalog.metric(index, open, rotated, 'fold'), folding ? 1 : 0)
        assert.equal(catalog.metric(index, open, rotated, 'duo'), duo ? 1 : 0)
        assert.equal(catalog.metric(index, open, rotated, 'hinges'), d.hinges)
        assert.equal(catalog.metric(index, open, rotated, 'open'), expected.open ? 1 : 0)
        assert.equal(catalog.metric(index, open, rotated, 'rotated'), expected.rotated ? 1 : 0)
        assert.equal(catalog.scale(index, open, rotated), expected.scale, `${d.id} scale`)
        assert.equal(
          catalog.orientation(index, open, rotated),
          expected.landscape ? 'landscape' : 'portrait',
          `${d.id} orientation`,
        )
        if (expected.dpi !== undefined) assert.equal(expected.dpi, catalog.metric(index, open, rotated, 'density'))
        checks += 7

        const exactKeys = ['top', 'bottom', 'gestureTop', 'gestureBottom', 'gestureSide', 'cutoutWidth', 'cutoutHeight']
        for (const key of exactKeys) {
          const want = naturalExact ? naturalExact[key] : 0
          assert.equal(catalog.measured(index, open, false, key), want, `${d.id} measured ${key}`)
          assert.equal(catalog.measured(index, open, true, key), 0)
          checks += 2
        }

        assert.equal(catalog.fill_variant(index, open, rotated), 96)
        const cells = Array.from(catalog.cells.slice(96, 123)).map(Number)
        const wantCells = [
          deviceRules.metric(index, open, rotated, 'density'),
          expected.width,
          expected.height,
          expected.px,
          expected.py,
          expected.panelWidth,
          expected.panelHeight,
          expected.top,
          expected.right,
          expected.bottom,
          expected.left,
          expected.radius,
          expected.pad ? 1 : 0,
          folding ? 1 : 0,
          duo ? 1 : 0,
          d.hinges,
          expected.landscape ? 1 : 0,
          Number(deviceRules.metric(index, open, false, 'panel')),
          expected.open ? 1 : 0,
          expected.rotated ? 1 : 0,
          expected.exact?.top ?? 0,
          expected.exact?.bottom ?? 0,
          expected.exact?.gestureTop ?? 0,
          expected.exact?.gestureBottom ?? 0,
          expected.exact?.gestureSide ?? 0,
          expected.exact?.cutoutWidth ?? 0,
          expected.exact?.cutoutHeight ?? 0,
        ]
        assert.deepEqual(cells, wantCells, `${d.id} workspace cells open=${open} rotated=${rotated}`)
        checks++
      }
    }
  }
  assert.ok(checks > 5000, `expected broad parity coverage, got ${checks} checks`)
})

test('devices-catalog platform validation and catalog rules match runtime/platforms.mjs', () => {
  const engines = ['IPA', 'Swift', 'Compose', 'APK', 'Unity', 'Unsupported', '']
  const platformPolicies = [undefined, [], ['ios'], ['android'], ['ios', 'android'], ['android', 'ios']]
  const policySets = [[], ['ios'], ['android'], ['ios', 'android']]
  const savedMap = new Map([
    ['web-sim.last.ios', 'iphone-duo'],
    ['web-sim.last.android', 'galaxy-z-fold8'],
  ])
  const store = { getItem: key => savedMap.get(key) }
  for (const engine of engines) {
    for (const ios of [false, true]) for (const android of [false, true]) {
      const mask = deviceRules.platforms(engine, ios, android)
      assert.equal(catalog.platforms(engine, ios, android), mask)
      for (const os of ['ios', 'android', 'unknown']) {
        assert.equal(catalog.platform_allowed(mask, os), deviceRules.platform_allowed(mask, os))
        assert.equal(catalog.validate_platform(engine, ios, android, os), deviceRules.platform_allowed(mask, os))
        assert.equal(catalog.platform_issue(mask, os), deviceRules.platform_issue(mask, os))
      }
      assert.equal(catalog.default_model(mask), deviceRules.default_model(mask))
    }
  }
  for (const engine of engines) {
    for (const platforms of platformPolicies) {
      const app = { engine, title: 'Example', ...(platforms ? { platforms } : {}) }
      const policy = Array.isArray(app.platforms) ? app.platforms : null
      const mask = platformMask(app)
      assert.equal(
        catalog.platforms(engine, !policy || policy.includes('ios'), !policy || policy.includes('android')),
        mask,
      )
      assert.deepEqual(supportedPlatforms(app), policySets[mask])
      for (const os of ['ios', 'android', 'other']) {
        assert.equal(supportsPlatform(app, os), catalog.platform_allowed(mask, os))
      }
      if (mask === 0) {
        assert.throws(() => defaultDeviceId(app), /No compatible device/)
        assert.equal(catalog.default_model(mask), '')
      } else {
        assert.equal(defaultDeviceId(app), catalog.default_model(mask))
      }
      for (const os of ['ios', 'android']) {
        const issue = catalog.platform_issue(mask, os)
        assert.equal(deviceRules.platform_issue(mask, os), issue)
        for (const d of devices.slice(0, 4)) {
          if (d.os === os && (mask & (os === 'ios' ? 1 : 2)) !== 0) {
            assert.doesNotThrow(() => assertCompatible(app, d))
          } else if (d.os === os) {
            assert.throws(() => assertCompatible(app, d), error => error.message === `Example${issue}`)
          }
        }
      }
      for (const current of devices.slice(0, 6)) {
        const restore = catalog.restore_platform(mask, current.os)
        assert.equal(restore, deviceRules.restore_platform(mask, current.os))
        if (mask === 0) {
          assert.throws(() => preferredDevice(app, current, store), /No compatible device/)
          continue
        }
        const expected = preferredDevice(app, current, store)
        const saved = restore ? byId.get(savedMap.get(deviceRules.last_device_key(restore))) : current
        const preferred = catalog.preferred_model(mask, saved?.id ?? '', saved?.os ?? '')
        assert.equal(preferred, expected.id)
      }
    }
  }
  assert.equal(catalog.missing_device(), 'No compatible device for this build.')
  assert.equal(catalog.fallback_app(), 'This app')
  assert.equal(catalog.last_device_key('ios'), 'web-sim.last.ios')
  assert.equal(catalog.last_device_key('android'), 'web-sim.last.android')

  for (const mask of [0, 1, 2, 3]) {
    assert.equal(catalog.catalog_tabs(mask), deviceRules.catalog_tabs(mask))
    assert.equal(catalog.catalog_heading(mask), deviceRules.catalog_heading(mask))
    for (const os of ['ios', 'android']) {
      for (const family of ['iPhone', 'iPad', 'Phones', 'Tablets']) {
        for (const folding of [false, true]) {
          assert.equal(
            catalog.catalog_section(os, family, folding),
            deviceRules.catalog_section(os, family, folding),
          )
        }
      }
    }
    for (const filter of ['All', 'iPhone', 'iPad', 'Phones', 'Foldables', 'Tablets', 'Android']) {
      for (let index = 0; index < deviceRules.model_count(); index++) {
        assert.equal(
          catalog.catalog_result(index, mask, filter),
          deviceRules.catalog_result(index, mask, filter),
          `catalog_result ${index} ${mask} ${filter}`,
        )
      }
    }
  }
  assert.equal(catalog.catalog_sections(), deviceRules.catalog_sections())
  assert.equal(catalog.pinned_models(), deviceRules.pinned_models())
  for (const title of deviceRules.catalog_sections().split('|')) {
    assert.equal(catalog.catalog_title(title), deviceRules.catalog_title(title))
  }
})
