// Wave 7 pure-Blood studio-ui-bridge engine tests.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeStudioUiBridge from '../runtime/wasm/studio-ui-bridge.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = resolve(root, 'blood/studio-ui-bridge')
const core = makeStudioUiBridge({})
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const lint = JSON.parse(readFileSync(resolve(pkg, 'blood-lint.json'), 'utf8'))
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const generatedPath = resolve(root, 'runtime/wasm/studio-ui-bridge.mjs')
const generated = readFileSync(generatedPath, 'utf8')
const agentSource = readFileSync(resolve(root, 'studio/ui/agent.ts'), 'utf8')
const stagingSource = readFileSync(resolve(root, 'studio/ui/staging.ts'), 'utf8')
const previewSource = readFileSync(resolve(root, 'studio/ui/preview.ts'), 'utf8')

test('studio-ui-bridge is a pure zero-unsafe zero-import Blood Wasm engine', t => {
  for (const file of ['package.blood', 'abi.json', 'blood-lint.json', 'src/lib.blood', 'src/lib_tests.blood']) {
    assert.ok(existsSync(resolve(pkg, file)), `missing ${file}`)
  }
  assert.match(manifest, /name:\s*"studio-ui-bridge"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  const combined = source + '\n' + nativeTests
  assert.doesNotMatch(combined, /std\.Unsafe|\bUnsafe\b|@unsafe/)
  assert.doesNotMatch(combined, /\bextern\b|\blet\s+mut\b|\bstatic\b|needs\s*\{/)
  assert.deepEqual(lint.allow, ['bool_param_flag'])

  assert.equal(abi.name, 'studio-ui-bridge')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.scratchBytes >= 1024 * 1024)
  assert.ok(abi.outBytes >= 1024 * 1024)
  const exported = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(exported.length, abi.exports.length)
  assert.equal(exported.length, 34)
  for (const name of exported) {
    assert.ok(abi.exports.some(spec => spec.name === name), `ABI missing ${name}`)
  }
  const nativeCount = (nativeTests.match(/^test "/gm) ?? []).length
  assert.equal(nativeCount, 9)

  assert.match(generated, /^\/\/ Generated from blood\/studio-ui-bridge\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)[1]
  const binary = Buffer.from(encoded, 'base64')
  const module = new WebAssembly.Module(binary)
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
  assert.equal(core.blood, true)
  assert.ok(core.raw && typeof core.raw === 'object')
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing Wasm export ${spec.name}`)
  }
  t.diagnostic(`studio-ui-bridge.wasm ${binary.length} bytes, ${abi.exports.length} exports, ${nativeCount} native tests`)
})

test('agent badge, socket, ready and status framing are formatted by the engine', () => {
  assert.equal(core.agent_badge(0), 'Off')
  assert.equal(core.agent_badge(1), '…')
  assert.equal(core.agent_badge(2), 'On')
  assert.equal(core.agent_badge(9), 'Off')
  assert.equal(core.agent_pressed(0), 'false')
  assert.equal(core.agent_pressed(1), 'false')
  assert.equal(core.agent_pressed(2), 'true')

  assert.equal(core.agent_socket_url('localhost:4173'), 'ws://localhost:4173/studio/agent/browser')
  assert.equal(core.agent_socket_url(''), 'ws:///studio/agent/browser')

  const ready = core.agent_ready('Notes "Pro"\nCafé')
  assert.equal(ready, '{"type":"ready","name":"Notes \\"Pro\\"\\nCafé"}')
  assert.deepEqual(JSON.parse(ready), { type: 'ready', name: 'Notes "Pro"\nCafé' })

  const status = core.agent_status(
    'dev.websim.notes', 'Notes', 'ios', 'ios/ContentView.swift',
    true, 'ios', 'iPhone 18 Pro', true, false,
  )
  assert.equal(status, '{"app":{"id":"dev.websim.notes","name":"Notes"},"platform":"ios","file":"ios/ContentView.swift","preview":"ios","device":"iPhone 18 Pro","running":true,"paused":false}')
  assert.deepEqual(JSON.parse(status), {
    app: { id: 'dev.websim.notes', name: 'Notes' },
    platform: 'ios',
    file: 'ios/ContentView.swift',
    preview: 'ios',
    device: 'iPhone 18 Pro',
    running: true,
    paused: false,
  })

  const noPreview = core.agent_status(
    'dev.websim.notes', 'A "B"', 'android', 'android/Main.kt',
    false, '', 'Pixel 7', false, true,
  )
  assert.equal(noPreview, '{"app":{"id":"dev.websim.notes","name":"A \\"B\\""},"platform":"android","file":"android/Main.kt","device":"Pixel 7","running":false,"paused":true}')
  assert.equal('preview' in JSON.parse(noPreview), false)
})

test('agent command routing, replies and error replies cover every message shape', () => {
  for (const method of [
    'status', 'files', 'events', 'run', 'write', 'read',
    'inspect', 'screenshot', 'restart', 'tap', 'type',
  ]) {
    assert.equal(core.agent_command(method), method)
  }
  for (const unknown of ['', 'shell', 'status ', 'STATUS', 'constructor', '__proto__']) {
    assert.equal(core.agent_command(unknown), 'unknown', unknown)
  }

  assert.equal(core.agent_reply('7', '{"ok":true}'), '{"id":7,"result":{"ok":true}}')
  assert.deepEqual(JSON.parse(core.agent_reply('"abc"', '{"text":"hi"}')), {
    id: 'abc', result: { text: 'hi' },
  })
  assert.equal(core.agent_reply('', '{"ok":true}'), '{"result":{"ok":true}}')
  assert.equal(core.agent_reply('0', ''), '{"id":0}')

  assert.equal(core.agent_error_reply('3', 'Unknown command.'), '{"id":3,"error":"Unknown command."}')
  assert.deepEqual(JSON.parse(core.agent_error_reply('null', 'Bad "quote"\n\\next')), {
    id: null, error: 'Bad "quote"\n\\next',
  })
  assert.equal(core.agent_error_reply('', 'boom'), '{"error":"boom"}')
})

test('agent notices, confirmation copy and error messages match Studio behavior', () => {
  assert.equal(core.agent_notice_off(), 'Agent access is off.')
  assert.equal(core.agent_notice_on('Notes'), 'Local agents can now use Notes.')
  assert.equal(core.agent_notice_disconnected(), 'The local agent disconnected. Access is off.')
  assert.equal(core.agent_confirm_title(), 'Enable local agent access?')
  assert.equal(
    core.agent_confirm_description(),
    'Local tools running under your account can read and edit this project, build it, and interact with its preview. This tab disconnects when you switch projects or close it. Agents cannot deploy to a device or publish an app.',
  )
  assert.equal(core.agent_confirm_yes(), 'Enable access')

  assert.equal(core.agent_error_trusted(), 'Review and run the imported project before enabling access.')
  assert.equal(core.agent_error_disconnected(), 'Tab disconnected.')
  assert.equal(core.agent_error_missing_file(), 'File not found.')
  assert.equal(core.agent_error_file_changed(), 'The file changed. Read it again.')
  assert.equal(core.agent_error_stale_digest(), 'Stale source digest. Read the latest file.')
  assert.equal(core.agent_error_not_running(), 'Build and run the app first.')
  assert.equal(core.agent_error_text_unavailable(), 'This session cannot accept text right now.')
  assert.equal(core.agent_error_unknown_command(), 'Unknown command.')
})

test('staging change detection, discardability and new package checks are pure and exact', () => {
  assert.equal(core.staging_lock_name(), 'web-sim-studio-import')
  assert.equal(core.staging_same_package('rev1', 'dev.app', 'rev1', 'dev.app'), true)
  assert.equal(core.staging_same_package('rev1', 'dev.app', 'rev2', 'dev.app'), false)
  assert.equal(core.staging_same_package('rev1', 'dev.app', 'rev1', 'dev.other'), false)
  assert.equal(core.staging_changed('rev1', 'dev.app', 'rev2', 'dev.app'), true)
  assert.equal(core.staging_changed('rev1', 'dev.app', 'rev1', 'dev.other'), true)
  assert.equal(core.staging_changed('rev1', 'dev.app', 'rev1', 'dev.app'), false)
  assert.equal(core.staging_discardable(true, 'rev1', 'dev.app', 'rev1', 'dev.app'), true)
  assert.equal(core.staging_discardable(false, 'rev1', 'dev.app', 'rev1', 'dev.app'), false)
  assert.equal(core.staging_discardable(true, 'rev1', 'dev.app', 'rev2', 'dev.app'), false)
  assert.equal(core.staging_discardable(true, 'rev1', 'dev.app', 'rev1', 'dev.other'), false)

  assert.equal(core.staging_new_package('', 'dev.app'), true)
  assert.equal(core.staging_new_package('dev.one\ndev.two', 'dev.three'), true)
  assert.equal(core.staging_new_package('dev.app', 'dev.app'), false)
  assert.equal(core.staging_new_package('dev.one\ndev.app\ndev.two', 'dev.app'), false)
  assert.equal(core.staging_new_package('dev.one\ndev.two', 'dev.ap'), true)
  assert.equal(core.staging_new_package('dev.one\ndev.two\n', 'dev.three'), true)
  assert.equal(core.staging_new_package('dev.one\ndev.two', 'dev.one\n'), true)
})

test('preview URLs, package keys, format checks and errors are formatted by the engine', () => {
  assert.equal(core.preview_uses_wasm('wasm'), true)
  assert.equal(core.preview_uses_wasm('apk'), false)
  assert.equal(core.preview_uses_wasm('ipa'), false)
  assert.equal(core.preview_uses_wasm(''), false)
  assert.equal(core.preview_has_wasm_manifest('wasm', true), true)
  assert.equal(core.preview_has_wasm_manifest('wasm', false), false)
  assert.equal(core.preview_has_wasm_manifest('apk', true), false)

  assert.equal(core.preview_output_url('studio-abc123'), '/studio/output/studio-abc123')
  assert.equal(core.preview_output_url(''), '/studio/output/')
  assert.equal(core.preview_package_key('preview-key', 'rev9'), 'preview-key/package/rev9')
  assert.equal(core.preview_package_key('', ''), '/package/')

  assert.equal(core.preview_bundle_matches('dev.websim.app', 'dev.websim.app'), true)
  assert.equal(core.preview_bundle_matches('dev.websim.app', 'dev.websim.other'), false)
  assert.equal(core.preview_bundle_matches('dev.websim.app', ''), false)
  assert.equal(core.preview_bundle_error('dev.websim.app', 'dev.websim.other'),
    'Expected dev.websim.app but this package contains dev.websim.other.')
  assert.equal(core.preview_bundle_error('dev.websim.app', ''),
    'Expected dev.websim.app but this package contains .')
  assert.equal(core.preview_expired_error(), 'Build expired. Run again to recompile.')
})

test('studio/ui agent, staging and preview are wired through the Wasm bridge', () => {
  const importPath = /import makeStudioUiBridge from '\.\.\/\.\.\/runtime\/wasm\/studio-ui-bridge\.mjs'/
  assert.match(agentSource, importPath)
  assert.match(stagingSource, importPath)
  assert.match(previewSource, importPath)
  assert.match(agentSource, /makeStudioUiBridge\(\{\}\)/)

  for (const call of [
    'agent_badge', 'agent_pressed', 'agent_socket_url', 'agent_ready', 'agent_status',
    'agent_command', 'agent_reply', 'agent_error_reply', 'agent_notice_off',
    'agent_notice_on', 'agent_notice_disconnected', 'agent_confirm_title',
    'agent_confirm_description', 'agent_confirm_yes', 'agent_error_trusted',
    'agent_error_disconnected', 'agent_error_missing_file', 'agent_error_file_changed',
    'agent_error_stale_digest', 'agent_error_not_running', 'agent_error_text_unavailable',
    'agent_error_unknown_command',
  ]) {
    assert.ok(agentSource.includes('core.' + call), `agent.ts should call core.${call}`)
  }
  assert.doesNotMatch(agentSource, /'Tab disconnected\.'|'Unknown command\.'|'File not found\.'/)
  assert.doesNotMatch(agentSource, /'ws:\/\/'|'Enable local agent access\?'/)

  for (const call of ['staging_lock_name', 'staging_changed', 'staging_new_package']) {
    assert.ok(stagingSource.includes('core.' + call), `staging.ts should call core.${call}`)
  }
  assert.doesNotMatch(stagingSource, /'web-sim-studio-import'/)

  for (const call of [
    'preview_uses_wasm', 'preview_has_wasm_manifest', 'preview_output_url',
    'preview_package_key', 'preview_bundle_matches', 'preview_bundle_error',
    'preview_expired_error',
  ]) {
    assert.ok(previewSource.includes('core.' + call), `preview.ts should call core.${call}`)
  }
  assert.doesNotMatch(previewSource, /'\/studio\/output\/'|'\/package\/'|'Build expired\./)
})
