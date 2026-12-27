import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { strFromU8, unzipSync } from 'fflate'
import makeStudioExportGuide from '../runtime/wasm/studio-export-guide.mjs'
import { instructions, workflow } from '../studio/export/native/guide.mjs'
import { exportProjects } from '../studio/export/projects.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const core = makeStudioExportGuide({})
const pkg = resolve(root, 'blood/studio-export-guide')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const generated = readFileSync(resolve(root, 'runtime/wasm/studio-export-guide.mjs'), 'utf8')

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

test('studio-export-guide is a pure zero-unsafe zero-import --opt s Blood Wasm package', () => {
  assert.ok(existsSync(resolve(pkg, 'src/lib.blood')))
  assert.ok(existsSync(resolve(pkg, 'src/lib_tests.blood')))
  assert.ok(existsSync(resolve(pkg, 'blood-lint.json')))
  assert.match(manifest, /name:\s*"studio-export-guide"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.doesNotMatch(source + '\n' + nativeTests, /std\.Unsafe|\bUnsafe\b/)
  assert.doesNotMatch(source + '\n' + nativeTests, /\bextern\b/)
  assert.doesNotMatch(source + '\n' + nativeTests, /\bstatic\b/)
  assert.doesNotMatch(source + '\n' + nativeTests, /\blet\s+mut\b/)
  assert.doesNotMatch(source + '\n' + nativeTests, /needs\s*\{/)

  assert.equal(abi.name, 'studio-export-guide')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.exports.length, 13)
  assert.ok((nativeTests.match(/^test "/gm) ?? []).length >= 6)

  assert.match(generated, /^\/\/ Generated from blood\/studio-export-guide\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module should embed base64 Wasm')
  const binary = Buffer.from(encoded[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  assert.ok(binary.length > 0 && binary.length < 128 * 1024)
  assert.equal(core.blood, true)
  assert.equal(core.raw.memory instanceof WebAssembly.Memory, true)
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing export ${spec.name}`)
  }
})

test('guide, checklist, signing and workflow text match the original export templates', () => {
  assert.equal(sha256(core.guide_android()), '08d0ada3a0ca47ab6e582d92bd42b753cf0a5caa48c158d44fb3e68570f17fda')
  assert.equal(sha256(core.guide_iphone('Daymark')), 'd75ebd70213f1bd996889c520aafd3b1ae2063da682e7ec65132d87ec0a0e43d')
  assert.equal(sha256(core.guide_instructions('Daymark', 'dev.websim.daymark', true, true)),
    '2c33c30f71c7d4d9beaa07e0ba0e9feb72f729cd90a558a00f6cfe0dc2590195')
  assert.equal(sha256(core.guide_instructions('RainCheck', 'org.example.raincheck', false, true)),
    'fe576ccb5d4ea67cf6719a2a0838ae304ad5f3246be8f82cc1bfa421408a8fa0')
  assert.equal(sha256(core.guide_instructions('Daymark', 'dev.websim.daymark', true, false)),
    '2d2f2397c259819e53538deb0569d8aea749122dc8c5e6fbc9e3cf572d7c9eca')
  const androidOnly = core.guide_instructions('RainCheck', 'org.example.raincheck', false, true)
  assert.ok(androidOnly.startsWith('# RainCheck native project\n\n'))
  assert.ok(androidOnly.includes('## Android'))
  assert.ok(!androidOnly.includes('## iPhone'))
  const iosOnly = core.guide_instructions('Daymark', 'dev.websim.daymark', true, false)
  assert.ok(iosOnly.startsWith('# Daymark native project\n\n'))
  assert.ok(iosOnly.includes('## iPhone'))
  assert.ok(!iosOnly.includes('## Android'))
  assert.equal(sha256(core.guide_workflow('Daymark', true, true)),
    '3bc61b19897c47261e444529b25be064a307811637e3494a447144e080b017c7')
  assert.equal(sha256(core.guide_workflow('Daymark', true, false)),
    'ce7103472357cb72d43867eaa011a2965fe2e1cd2440d3b0b286242a790eed92')
  assert.equal(sha256(core.guide_workflow('RainCheck', false, true)),
    'f24efd06a881c38719abcb25164887eb1c470e2aad49bb9264fd8b7dd08cb59d')

  assert.ok(core.guide_iphone('Daymark').includes('devicectl device install app'))
  assert.ok(core.guide_iphone('Daymark').includes('-exportArchive -archivePath build/Daymark.xcarchive'))
  assert.ok(core.guide_android().includes('jarsigner -verify app-upload.aab'))
  assert.ok(core.guide_workflow('Daymark', true, true).includes('CODE_SIGNING_REQUIRED=NO CODE_SIGNING_ALLOWED=NO archive'))
  assert.ok(core.guide_workflow('Daymark', true, true).includes('sh ./gradlew --no-daemon :app:assembleDebug :app:bundleRelease'))
  assert.doesNotMatch(core.guide_workflow('Daymark', true, true), /secrets\.|push:|pull_request:/)

  assert.equal(instructions({ app: { id: 'dev.websim.daymark' }, ios: {}, android: {} }, 'Daymark'),
    core.guide_instructions('Daymark', 'dev.websim.daymark', true, true))
  assert.equal(workflow({ ios: {}, android: {} }, 'Daymark'),
    core.guide_workflow('Daymark', true, true))
})

test('source path filtering rejects traversal, unsafe names and overlong paths', () => {
  for (const path of ['MainActivity.kt', 'UI/Title.h', 'res/layout/main.xml', 'foo-bar_1.txt', '_private/file', 'contrast/console/file']) {
    assert.equal(core.source_path_valid(path), true, path)
  }
  for (const path of ['', '../File.h', '/File.h', 'C:/File.h', 'foo\\bar.h', 'a//b.h', './File.h',
    'a/../b.h', 'name\0.h', 'aux.h', 'CON/file', 'com1.txt', 'LPT9.log', 'folder./File.h',
    '__proto__/File.h', 'constructor/File.h', 'prototype/File.h', 'a'.repeat(129)]) {
    assert.equal(core.source_path_valid(path), false, path)
  }
})

test('app name, identifier, stem and lowercase archive keys are filtered by the Wasm engine', () => {
  for (const name of ['Daymark', 'Rain Check', 'Hello 🌞']) assert.equal(core.app_name_valid(name), true, name)
  for (const name of ['', '   ', 'bad/name', 'bad\\name', 'line\nname', 'del\x7fname', 'a'.repeat(97)]) {
    assert.equal(core.app_name_valid(name), false, name)
  }

  assert.equal(core.app_id_valid('dev.websim.daymark', true, true), true)
  assert.equal(core.app_id_valid('com.example.app', false, true), true)
  assert.equal(core.app_id_valid('org.example.my-app', true, false), true)
  assert.equal(core.app_id_valid('com.example.app', true, false), true)
  for (const [id, ios, android] of [
    ['org.example.my-app', true, true],
    ['com.example.my-app', false, true],
    ['com.1example.app', false, true],
    ['single', true, true],
    ['com..app', true, true],
    ['com.example.', true, true],
    ['com.example/app', true, true],
    ['', false, false],
    ['', true, true],
    ['a'.repeat(256), true, false],
  ]) assert.equal(core.app_id_valid(id, ios, android), false, id)

  assert.equal(core.project_stem('Rain Check'), 'RainCheck')
  assert.equal(core.project_stem('123abc'), 'App123abc')
  assert.equal(core.project_stem('con'), 'Appcon')
  assert.equal(core.project_stem('com10'), 'com10')
  assert.equal(core.project_stem('Aux.txt'), 'Auxtxt')
  assert.equal(core.project_stem('AOU'), 'AOU')
  assert.equal(core.project_stem('    '), 'App')
  assert.equal(core.project_stem('a'.repeat(100)), 'a'.repeat(64))
  assert.equal(core.export_key('android/GradleW/Lib.H'), 'android/gradlew/lib.h')
  assert.equal(core.export_key('Studio.JSON'), 'studio.json')
})

test('exportProjects uses the Blood guide and path filter end to end', async () => {
  const app = { name: 'Rain Check', id: 'org.example.raincheck' }
  const ios = { 'ContentView.swift': 'import SwiftUI\nstruct ContentView: View { var body: some View { Text("Hi") } }\n' }
  const bytes = await exportProjects({ app, ios, android: null })
  const files = unzipSync(bytes)
  assert.equal(strFromU8(files['README.md']), core.guide_instructions('RainCheck', app.id, true, false))
  assert.equal(strFromU8(files['ci/native-builds.yml']), core.guide_workflow('RainCheck', true, false))
  assert.match(strFromU8(files['README.md']), /## iPhone/)
  assert.doesNotMatch(strFromU8(files['ci/native-builds.yml']), /gradlew|android:/)

  await assert.rejects(exportProjects({ app, ios: { ...ios, '../File.h': 'bad' }, android: null }),
    /Invalid iOS source path/)
  await assert.rejects(exportProjects({ app: { ...app, id: 'org.example.my-app' }, ios, android: {} }),
    /application identifier/)
  await assert.rejects(exportProjects({ app: { ...app, name: 'bad/name' }, ios, android: null }),
    /valid app name/)
})
