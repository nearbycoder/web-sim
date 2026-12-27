import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkgDir = resolve(root, 'blood/studio-cli')
const binary = resolve(root, 'dist/blood/studio-cli')

function run(args, options = {}) {
  return spawnSync(binary, args, {
    cwd: options.cwd ?? root,
    encoding: 'utf8',
    timeout: 30000,
  })
}

function temp(prefix = 'blood-studio-cli-') {
  return mkdtempSync(join(tmpdir(), prefix))
}

function write(dir, rel, data) {
  const path = join(dir, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, data)
}

function readJson(result) {
  assert.equal(result.stderr, '', `stderr: ${result.stderr}`)
  assert.equal(result.status, 0, result.stdout)
  return JSON.parse(result.stdout)
}

function walk(dir, base = '') {
  const out = []
  let entries = []
  try {
    entries = readdirSync(join(dir, base), { withFileTypes: true })
  } catch {
    entries = []
  }
  for (const entry of entries) {
    const rel = base ? `${base}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...walk(dir, rel))
    else if (entry.isFile()) out.push(rel)
  }
  return out.sort()
}

test('studio-cli is a zero-unsafe native Blood CLI artifact', () => {
  for (const file of ['package.blood', 'src/main.blood', 'src/lib.blood', 'src/templates_data.blood', 'src/lib_tests.blood']) {
    const path = resolve(pkgDir, file)
    assert.ok(existsSync(path), `missing ${file}`)
  }
  const manifest = readFileSync(resolve(pkgDir, 'package.blood'), 'utf8')
  assert.match(manifest, /name:\s*"studio_cli\.main"/)
  assert.match(manifest, /entry:\s*"studio_cli\.main"/)
  for (const file of ['main.blood', 'lib.blood', 'templates_data.blood', 'lib_tests.blood']) {
    const source = readFileSync(resolve(pkgDir, 'src', file), 'utf8')
    assert.doesNotMatch(source, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|std\.ffi/, file)
  }
  assert.ok(existsSync(binary), 'run node scripts/compile-blood.mjs studio-cli first')
  assert.ok(statSync(binary).isFile())
  assert.ok(statSync(binary).size > 100_000, 'native CLI binary should be substantial')
})

test('templates lists all five built-in Studio templates as JSON and text', () => {
  const report = readJson(run(['templates', '--json']))
  assert.equal(report.ok, true)
  assert.equal(report.command, 'templates')
  assert.equal(report.count, 5)
  assert.deepEqual(report.templates.map(t => t.id), ['blank', 'daymark', 'focus', 'modern', 'notes'])
  const byId = Object.fromEntries(report.templates.map(t => [t.id, t]))
  assert.deepEqual(
    { name: byId.blank.name, bundleId: byId.blank.bundleId },
    { name: 'Hello', bundleId: 'dev.websim.hello' },
  )
  assert.equal(byId.daymark.name, 'Daymark')
  assert.equal(byId.daymark.bundleId, 'dev.websim.daymark')
  assert.equal(byId.focus.bundleId, 'dev.websim.focus')
  assert.equal(byId.modern.bundleId, 'dev.websim.hello')
  assert.equal(byId.notes.name, 'Pocket Notes')
  assert.equal(byId.notes.bundleId, 'dev.example.pocketnotes')
  for (const template of report.templates) {
    assert.deepEqual(template.platforms, ['ios', 'android'])
    assert.ok(template.files.some(path => path.startsWith('ios/')))
    assert.ok(template.files.some(path => path.startsWith('android/')))
  }
  assert.deepEqual(byId.blank.files, ['ios/App.m', 'android/AndroidManifest.xml', 'android/MainActivity.java'])
  assert.ok(byId.daymark.files.includes('android/res/mipmap-anydpi/daymark.xml'))
  assert.ok(byId.daymark.files.includes('android/res/values-v27/theme.xml'))
  assert.ok(byId.focus.files.includes('ios/ContentView.swift'))
  assert.ok(byId.focus.files.includes('android/MainActivity.kt'))

  const text = run(['templates'])
  assert.equal(text.status, 0, text.stderr)
  assert.equal(text.stderr, '')
  assert.match(text.stdout, /Studio templates \(5\):/)
  assert.match(text.stdout, /pocketnotes/i)
  for (const id of ['blank', 'daymark', 'focus', 'modern', 'notes']) {
    assert.match(text.stdout, new RegExp(`\\b${id}\\b`))
  }
})

test('init scaffolds every template into a valid Studio project', () => {
  const expected = {
    blank: { ios: 'ios/App.m', android: 'android/MainActivity.java', swift: 0, kotlin: 0, java: 1, xml: 1, json: 1 },
    daymark: { ios: 'ios/Daymark.m', android: 'android/MainActivity.java', swift: 0, kotlin: 0, java: 1, xml: 4, json: 1 },
    focus: { ios: 'ios/ContentView.swift', android: 'android/MainActivity.kt', swift: 1, kotlin: 1, java: 0, xml: 1, json: 1 },
    modern: { ios: 'ios/ContentView.swift', android: 'android/MainActivity.kt', swift: 1, kotlin: 1, java: 0, xml: 1, json: 1 },
    notes: { ios: 'ios/ContentView.swift', android: 'android/MainActivity.kt', swift: 1, kotlin: 1, java: 0, xml: 1, json: 1 },
  }
  for (const [template, counts] of Object.entries(expected)) {
    const base = temp()
    const dir = join(base, 'project')
    try {
      const name = `My ${template[0].toUpperCase()}${template.slice(1)}`
      const bundleId = `com.example.${template}`
      const result = run(['init', dir, '--name', name, '--template', template, '--bundle-id', bundleId])
      assert.equal(result.status, 0, result.stderr || result.stdout)
      assert.equal(result.stderr, '')
      assert.match(result.stdout, /Initialized Studio project/)
      assert.ok(existsSync(join(dir, 'studio.json')))

      const manifest = JSON.parse(readFileSync(join(dir, 'studio.json'), 'utf8'))
      assert.equal(manifest.version, 1)
      assert.deepEqual(manifest.app, { name, id: bundleId })
      assert.ok(manifest.ios && typeof manifest.ios === 'object')
      assert.ok(manifest.android && typeof manifest.android === 'object')

      // The snapshot in studio.json matches the loose source tree.
      for (const [platform, files] of [['ios', manifest.ios], ['android', manifest.android]]) {
        assert.ok(Object.keys(files).length > 0, `${template} ${platform}`)
        for (const [rel, body] of Object.entries(files)) {
          const disk = readFileSync(join(dir, platform, rel), 'utf8')
          assert.equal(disk, body, `${template} ${platform}/${rel}`)
        }
      }
      assert.ok(readFileSync(join(dir, 'android/AndroidManifest.xml'), 'utf8').includes(`package="${bundleId}"`))
      assert.ok(readFileSync(join(dir, 'android/AndroidManifest.xml'), 'utf8').includes(`android:label="${name}"`))
      if (template !== 'focus') {
        assert.ok(readFileSync(join(dir, counts.ios), 'utf8').includes(`"${name}"`))
      } else {
        assert.ok(readFileSync(join(dir, counts.ios), 'utf8').includes('"Focus"'))
      }

      const validation = readJson(run(['validate', dir, '--json']))
      assert.equal(validation.ok, true, template)
      assert.equal(validation.valid, true)
      assert.equal(validation.name, name)
      assert.equal(validation.bundleId, bundleId)
      assert.deepEqual(validation.checks, {
        requiredFiles: true,
        safePaths: true,
        identifiers: true,
        manifestJson: true,
      })
      assert.deepEqual(validation.errors, [])
      assert.deepEqual(validation.warnings, [])

      const inspection = readJson(run(['inspect', dir, '--json']))
      assert.equal(inspection.ok, true)
      assert.equal(inspection.command, 'inspect')
      assert.equal(inspection.name, name)
      assert.equal(inspection.bundleId, bundleId)
      assert.deepEqual(inspection.platforms, ['ios', 'android'])
      assert.equal(inspection.ios, true)
      assert.equal(inspection.android, true)
      assert.equal(inspection.entryPoints.ios, counts.ios)
      assert.equal(inspection.entryPoints.android, counts.android)
      assert.equal(inspection.counts.swift, counts.swift, template)
      assert.equal(inspection.counts.kotlin, counts.kotlin, template)
      assert.equal(inspection.counts.java, counts.java, template)
      assert.equal(inspection.counts.xml, counts.xml, template)
      assert.equal(inspection.counts.json, counts.json, template)
      assert.equal(inspection.counts.files, 1 + Object.keys(manifest.ios).length + Object.keys(manifest.android).length)
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  }
})

test('init supports --json output, existing empty directories and default bundle IDs', () => {
  const base = temp()
  const dir = join(base, 'empty')
  mkdirSync(dir)
  try {
    const result = run(['init', dir, '--json', '--name', 'Pocket Demo', '--template', 'notes'])
    assert.equal(result.status, 0, result.stderr)
    const report = JSON.parse(result.stdout)
    assert.equal(report.ok, true)
    assert.equal(report.command, 'init')
    assert.equal(report.template, 'notes')
    assert.equal(report.name, 'Pocket Demo')
    assert.equal(report.bundleId, 'dev.example.pocketnotes')
    assert.equal(report.manifest, 'studio.json')
    assert.ok(report.files.includes('studio.json'))
    assert.ok(report.files.includes('ios/ContentView.swift'))
    assert.ok(report.files.includes('android/MainActivity.kt'))
    const manifest = JSON.parse(readFileSync(join(dir, 'studio.json'), 'utf8'))
    assert.equal(manifest.app.id, 'dev.example.pocketnotes')
    assert.equal(manifest.app.name, 'Pocket Demo')
    assert.equal(walk(dir).length, report.files.length)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('inspect handles manifest-only projects, loose assets and human output', () => {
  const base = temp()
  try {
    const project = join(base, 'manifest-only')
    mkdirSync(project)
    const manifest = {
      version: 1,
      app: { name: 'Mini', id: 'dev.example.mini' },
      ios: {
        'ContentView.swift': 'import SwiftUI\nstruct ContentView: View { var body: some View { Text("Hi") } }\n',
      },
      android: null,
    }
    write(project, 'studio.json', JSON.stringify(manifest, null, 2) + '\n')
    write(project, 'assets/logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02]))
    const inspection = readJson(run(['inspect', project, '--json']))
    assert.equal(inspection.platform, 'ios')
    assert.deepEqual(inspection.platforms, ['ios'])
    assert.equal(inspection.entryPoints.ios, 'ios/ContentView.swift')
    assert.equal(inspection.entryPoints.android, '')
    assert.equal(inspection.counts.swift, 1)
    assert.equal(inspection.counts.assets, 1)
    assert.equal(inspection.counts.json, 1)
    assert.equal(inspection.counts.files, 3)
    assert.ok(inspection.counts.bytes > 0)

    const text = run(['inspect', project])
    assert.equal(text.status, 0, text.stderr)
    assert.match(text.stdout, /Studio project inspection:/)
    assert.match(text.stdout, /App: Mini \(dev\.example\.mini\)/)
    assert.match(text.stdout, /iOS entry point: ios\/ContentView\.swift \(swiftui\)/)
    assert.match(text.stdout, /Assets: 1/)

    const validation = readJson(run(['validate', project, '--json']))
    assert.equal(validation.ok, true)
    assert.equal(validation.checks.requiredFiles, true)

    const initBase = join(base, 'with-asset')
    let result = run(['init', initBase, '--name', 'Asset App', '--template', 'modern'])
    assert.equal(result.status, 0, result.stderr)
    write(initBase, 'assets/icon.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const withAsset = readJson(run(['inspect', initBase, '--json']))
    assert.equal(withAsset.counts.assets, 1)
    assert.equal(withAsset.counts.swift, 1)
    assert.equal(withAsset.counts.kotlin, 1)
    assert.equal(withAsset.entryPoints.ios, 'ios/ContentView.swift')
    assert.equal(withAsset.entryPoints.android, 'android/MainActivity.kt')
    assert.equal(readJson(run(['validate', initBase, '--json'])).ok, true)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('validate reports invalid manifest JSON, identifiers, paths and required files', () => {
  const base = temp()
  try {
    const make = (name, files) => {
      const dir = join(base, name)
      mkdirSync(dir, { recursive: true })
      for (const [rel, data] of Object.entries(files)) write(dir, rel, data)
      return dir
    }
    const manifest = overrides => JSON.stringify({
      version: 1,
      app: { name: 'Demo', id: 'dev.example.demo' },
      ios: { 'ContentView.swift': 'import SwiftUI\nstruct ContentView: View {}\n' },
      android: null,
      ...overrides,
    })

    const badJson = make('bad-json', { 'studio.json': '{ not json' })
    let result = run(['validate', badJson, '--json'])
    assert.equal(result.status, 1)
    let report = JSON.parse(result.stdout)
    assert.equal(report.ok, false)
    assert.equal(report.valid, false)
    assert.equal(report.checks.manifestJson, false)
    assert.ok(report.errors.length > 0)
    assert.equal(report.errorCount, report.errors.length)
    const badHuman = run(['validate', badJson])
    assert.equal(badHuman.status, 1)
    assert.match(badHuman.stdout, /Studio project validation: FAILED/)

    const badId = make('bad-id', { 'studio.json': manifest({ app: { name: 'Demo', id: 'bad id' } }) })
    report = JSON.parse(run(['validate', badId, '--json']).stdout)
    assert.equal(report.ok, false)
    assert.equal(report.checks.identifiers, false)
    assert.ok(report.errors.some(error => error.includes('application ID')))

    const badName = make('bad-name', { 'studio.json': manifest({ app: { name: '1bad&name', id: 'dev.example.demo' } }) })
    report = JSON.parse(run(['validate', badName, '--json']).stdout)
    assert.equal(report.ok, false)
    assert.equal(report.checks.identifiers, false)
    assert.ok(report.errors.some(error => error.includes('app name')))

    const badPath = make('bad-path', {
      'studio.json': manifest({ ios: { '../App.m': 'int main() {}' } }),
    })
    report = JSON.parse(run(['validate', badPath, '--json']).stdout)
    assert.equal(report.ok, false)
    assert.equal(report.checks.safePaths, false)
    assert.ok(report.errors.some(error => error.includes('Invalid ios source path')))

    const missingAndroid = make('missing-android', {
      'studio.json': manifest({ ios: null, android: { 'MainActivity.kt': 'class MainActivity {}' } }),
    })
    report = JSON.parse(run(['validate', missingAndroid, '--json']).stdout)
    assert.equal(report.ok, false)
    assert.equal(report.checks.requiredFiles, false)
    assert.ok(report.errors.some(error => error.includes('AndroidManifest.xml')))

    const missingManifest = make('missing-manifest', { 'ios/ContentView.swift': 'import SwiftUI' })
    report = JSON.parse(run(['validate', missingManifest, '--json']).stdout)
    assert.equal(report.ok, false)
    assert.equal(report.checks.manifestJson, false)
    assert.equal(report.checks.requiredFiles, false)
    assert.ok(report.errors.some(error => error.includes('studio.json')))

    // A scaffolded project loses a declared file on disk.
    const missingSource = join(base, 'missing-source')
    result = run(['init', missingSource, '--name', 'Demo', '--template', 'blank'])
    assert.equal(result.status, 0, result.stderr)
    rmSync(join(missingSource, 'ios/App.m'))
    report = JSON.parse(run(['validate', missingSource, '--json']).stdout)
    assert.equal(report.ok, false)
    assert.equal(report.checks.requiredFiles, false)
    assert.ok(report.errors.some(error => error.includes('missing required project file: ios/App.m') || error.includes('Missing required project file: ios/App.m')))
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('CLI rejects bad arguments and directories with exit code 2', () => {
  const base = temp()
  try {
    const missing = join(base, 'does-not-exist')
    assert.equal(run([]).status, 2)
    assert.equal(run(['nope']).status, 2)
    assert.equal(run(['templates', '--bogus']).status, 2)
    assert.equal(run(['templates', 'extra']).status, 2)
    assert.equal(run(['inspect']).status, 2)
    assert.equal(run(['inspect', missing]).status, 2)
    assert.equal(run(['validate']).status, 2)
    assert.equal(run(['validate', missing]).status, 2)

    const target = join(base, 'target')
    assert.equal(run(['init']).status, 2)
    assert.equal(run(['init', target]).status, 2)
    assert.equal(run(['init', target, '--name', 'Demo']).status, 2)
    assert.equal(run(['init', target, '--template', 'blank']).status, 2)
    let result = run(['init', target, '--name', 'Demo', '--template', 'missing'])
    assert.equal(result.status, 2)
    assert.match(result.stderr, /unknown template/)
    result = run(['init', target, '--name', '1Bad', '--template', 'blank'])
    assert.equal(result.status, 2)
    assert.match(result.stderr, /app name/)
    result = run(['init', target, '--name', 'Demo', '--template', 'blank', '--bundle-id', 'nope'])
    assert.equal(result.status, 2)
    assert.match(result.stderr, /application ID/)

    result = run(['init', target, '--name', 'Demo', '--template', 'blank'])
    assert.equal(result.status, 0, result.stderr)
    const before = readFileSync(join(target, 'studio.json'), 'utf8')
    result = run(['init', target, '--name', 'Other', '--template', 'modern'])
    assert.equal(result.status, 2)
    assert.match(result.stderr, /not empty/)
    assert.equal(readFileSync(join(target, 'studio.json'), 'utf8'), before)

    const fileTarget = join(base, 'a-file')
    writeFileSync(fileTarget, 'hello')
    result = run(['init', fileTarget, '--name', 'Demo', '--template', 'blank'])
    assert.equal(result.status, 2)
    assert.match(result.stderr, /not a directory/)

    assert.equal(run(['--help']).status, 0)
    const version = run(['--version'])
    assert.equal(version.status, 0)
    assert.match(version.stdout, /studio-cli 1\.0\.0/)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})
