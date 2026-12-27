import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeWebWorkersCore from '../runtime/wasm/web-workers-core.mjs'
import * as client from '../blood/web-workers-core/client.mjs'
import { deviceRules } from '../runtime/devices.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = resolve(root, 'blood/web-workers-core')
const core = makeWebWorkersCore({})
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const lint = readFileSync(resolve(pkg, 'blood-lint.json'), 'utf8')
const clientSource = readFileSync(resolve(pkg, 'client.mjs'), 'utf8')
const generatedPath = resolve(root, 'runtime/wasm/web-workers-core.mjs')
const generated = readFileSync(generatedPath, 'utf8')
const authDelivery = readFileSync(resolve(root, 'web/auth-delivery.mjs'), 'utf8')
const authChannel = readFileSync(resolve(root, 'web/auth-channel.mjs'), 'utf8')
const engineInput = readFileSync(resolve(root, 'web/engine-input.mjs'), 'utf8')
const importWorker = readFileSync(resolve(root, 'web/import-worker.mjs'), 'utf8')
const binary = Buffer.from(generated.match(/bloodModule\('([^']+)'/)[1], 'base64')

const clamp = (value, low, high) => Math.min(high, Math.max(low, value))
const refMilli = value => {
  if (!Number.isFinite(value)) return 0
  const rounded = Math.round(value * 1000)
  return rounded === 0 ? 0 : rounded
}
const refCoord = value => clamp(refMilli(value), 0, 65535000)
const refOffset = value => clamp(refMilli(value), -65535000, 65535000)
const refPixel = value => clamp(Number.isFinite(value) ? Math.trunc(value) : 0, 1, 65535)

test('web-workers-core is a pure zero-unsafe zero-import --opt s Blood Wasm engine', () => {
  assert.ok(existsSync(resolve(pkg, 'src/lib.blood')))
  assert.ok(existsSync(resolve(pkg, 'src/lib_tests.blood')))
  assert.ok(existsSync(resolve(pkg, 'abi.json')))
  assert.ok(existsSync(resolve(pkg, 'blood-lint.json')))
  assert.ok(existsSync(resolve(pkg, 'client.mjs')))
  assert.ok(existsSync(generatedPath))
  assert.match(manifest, /name:\s*"web-workers-core"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  const combined = source + '\n' + nativeTests
  assert.doesNotMatch(combined, /std\.Unsafe|@unsafe|\bUnsafe\b/)
  assert.doesNotMatch(combined, /\bextern\b/)
  assert.doesNotMatch(combined, /\bstatic\b/)
  assert.doesNotMatch(combined, /\blet\s+mut\b/)
  assert.doesNotMatch(combined, /needs\s*\{/)
  assert.doesNotMatch(combined, /Host\./)
  assert.match(lint, /bool_param_flag/)

  assert.equal(abi.name, 'web-workers-core')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.scratchBytes >= 1024)
  assert.ok(abi.outBytes >= 64 * 1024)
  assert.ok(abi.exports.length >= 45)
  assert.equal((source.match(/@export\("/g) ?? []).length, abi.exports.length)
  assert.ok((nativeTests.match(/^test "/gm) ?? []).length >= 6)

  assert.match(generated, /^\/\/ Generated from blood\/web-workers-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  assert.match(generated, /"ws":null/)
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  const wasmExports = new Set(WebAssembly.Module.exports(module).filter(e => e.kind === 'function').map(e => e.name))
  for (const spec of abi.exports) {
    assert.ok(wasmExports.has(spec.wasm ?? spec.name), `missing Wasm export ${spec.name}`)
    assert.equal(typeof core[spec.name], 'function', `missing JS export ${spec.name}`)
  }
  assert.equal(core.blood, true)
  assert.equal(core.raw.memory instanceof WebAssembly.Memory, true)
  assert.ok(binary.length > 0 && binary.length < 128 * 1024, `unexpected Wasm size ${binary.length}`)
})

test('web files wire the pure core while the static callback mirror stays CSP-safe', () => {
  assert.match(authDelivery, /from '\.\.\/blood\/web-workers-core\/client\.mjs'/)
  for (const name of ['state_of', 'channel_name', 'delivery_allowed', 'ack_matches', 'return_timeout']) {
    assert.match(authDelivery, new RegExp(`core\\.${name}\\(`), `auth-delivery should call core.${name}`)
  }
  // The auth-return document is bundled as a classic script under a CSP that
  // forbids WebAssembly, so auth-delivery must not pull in runtime/wasm.
  assert.doesNotMatch(authDelivery, /runtime\/wasm|WebAssembly|\.wasm\b/)
  assert.doesNotMatch(clientSource, /^\s*import\s/m)
  assert.doesNotMatch(clientSource, /WebAssembly\.|\/runtime\/wasm\/|from ['"].*\.wasm['"]/)

  assert.match(authChannel, /from '\.\.\/runtime\/wasm\/web-workers-core\.mjs'/)
  assert.match(authChannel, /matchesAuthCallback/)
  for (const name of ['receive_allowed', 'result_envelope']) {
    assert.match(authChannel, new RegExp(`core\\.${name}\\(`), `auth-channel should call core.${name}`)
  }
  assert.doesNotMatch(authChannel, /authRules|authCall|authValue/)

  assert.match(engineInput, /from '\.\.\/runtime\/wasm\/web-workers-core\.mjs'/)
  for (const name of [
    'first_frame_limit', 'sample_limit', 'touch_action', 'normalize_action',
    'normalize_coordinate', 'normalize_pixel', 'normalize_offset', 'normalize_dimension',
    'batch_allowed', 'batch_should_flush', 'cancel_keeps_batch', 'press_should_flush', 'wait_step',
  ]) {
    assert.match(engineInput, new RegExp(`core\\.${name}\\(`), `engine-input should call core.${name}`)
  }
  assert.doesNotMatch(engineInput, /from '\.\.\/runtime\/devices\.mjs'/)
  assert.doesNotMatch(engineInput, /Math\.round\(value\*1000\)/)

  assert.match(importWorker, /from '\.\.\/runtime\/wasm\/web-workers-core\.mjs'/)
  for (const name of [
    'job_kind', 'png_chunk_size', 'png_chunk_count', 'png_chunk_start', 'png_chunk_end',
    'progress_frame', 'error_frame',
  ]) {
    assert.match(importWorker, new RegExp(`core\\.${name}\\(`), `import-worker should call core.${name}`)
  }
  assert.doesNotMatch(importWorker, /library\.png_chunk_size|library\.error_limit|\.slice\(0,\s*library\.error_limit/)
})

test('auth state validation, extraction and envelope matching agree with the client mirror', () => {
  assert.equal(core.return_path(), '/auth/return.html')
  assert.equal(core.return_timeout(), 4500)
  assert.equal(core.channel_prefix(), 'web-sim.auth.v1.')
  assert.equal(client.return_path(), '/auth/return.html')
  assert.equal(client.return_timeout(), 4500)
  assert.equal(client.channel_prefix(), 'web-sim.auth.v1.')

  const states = [
    '', 'short', '0123456789abcde', '0123456789abcdef', 'x'.repeat(2048), 'x'.repeat(2049),
    '😀'.repeat(8), '😀'.repeat(7), 'é'.repeat(16), 'é'.repeat(15),
  ]
  for (const state of states) {
    assert.equal(core.state_length(state), state.length, `length ${state.slice(0, 8)}`)
    assert.equal(core.state_valid(state), client.state_valid(state), `state_valid ${state.slice(0, 8)}`)
    assert.equal(core.channel_valid(state), client.channel_valid(state))
    assert.equal(core.channel_name(state), client.channel_name(state), `channel_name ${state.slice(0, 8)}`)
  }
  assert.equal(core.channel_name('0123456789abcdef'), 'web-sim.auth.v1.0123456789abcdef')

  const queries = [
    ['', ''], ['code=local&state=0123456789abcdef', ''], ['?state=abcdefghijklmnop&code=x', ''],
    ['code=x', '#state=fedcba9876543210'], ['state=one%20two%2Bthree+four', ''],
    ['%73tate=encoded-key-0000', ''], ['state=a%2fb', ''], ['state=bad%zz%2', ''],
    ['STATES=upper&state=lowercase-state', ''], ['state=0123456789abcdef&state=second', ''],
    ['state=0123456789abcdef', '#state=second'], ['state=empty', '#state='],
    ['state', ''], ['code=only', ''], ['state=z%c3%a9', ''], ['state=😀😀😀😀😀😀😀😀', ''],
  ]
  for (const [query, hash] of queries) {
    assert.equal(core.state_of(query, hash), client.state_of(query, hash), `state_of ${query} ${hash}`)
  }
  assert.equal(core.state_of('code=local&state=0123456789abcdef', ''), '0123456789abcdef')
  assert.equal(core.state_of('state=one%20two%2Bthree+four', ''), 'one two+three four')
  assert.equal(core.state_of('state=0123456789abcdef&state=second', ''), '')
  assert.equal(core.state_of('state=0123456789abcdef', '#state=second'), '')

  const redirectCases = [
    ['https://sim.example/auth/return.html', '0123456789abcdef', 'https://sim.example', '/auth/return.html', true],
    ['https://sim.example/auth/return.html', '0123456789abcdef', 'https://sim.example', '/auth/return.html', false],
    ['https://example.org/auth/return.html', '0123456789abcdef', 'https://sim.example', '/auth/return.html', true],
    ['https://sim.example/auth/return.html', 'short', 'https://sim.example', '/auth/return.html', true],
    ['', '', '', '', true], ['sample://return', '0123456789abcdef', 'sample', '://return', true],
  ]
  for (const args of redirectCases) {
    assert.equal(core.receive_allowed(...args), client.receive_allowed(...args), `receive_allowed ${args}`)
    assert.equal(core.can_receive(...args), core.receive_allowed(...args))
  }

  const deliveryCases = [
    ['https://sim.example', '/auth/return.html', '', '', '0123456789abcdef', 'https://sim.example', '/auth/return.html'],
    ['https://example.org', '/auth/return.html', '', '', '0123456789abcdef', 'https://sim.example', '/auth/return.html'],
    ['https://sim.example', '/auth/return.html/other', '', '', '0123456789abcdef', 'https://sim.example', '/auth/return.html'],
    ['https://sim.example', '/auth/return.html', 'user', '', '0123456789abcdef', 'https://sim.example', '/auth/return.html'],
    ['https://sim.example', '/auth/return.html', '', 'pass', '0123456789abcdef', 'https://sim.example', '/auth/return.html'],
    ['https://sim.example', '/auth/return.html', '', '', 'short', 'https://sim.example', '/auth/return.html'],
    ['https://sim.example', '/auth/return.html', '', '', 'x'.repeat(2048), 'https://sim.example', '/auth/return.html'],
  ]
  for (const args of deliveryCases) {
    assert.equal(core.delivery_allowed(...args), client.delivery_allowed(...args), `delivery_allowed ${args}`)
  }

  for (const kind of ['result', 'received', 'other', '']) {
    for (const idString of [true, false]) {
      for (const linkString of [true, false]) {
        assert.equal(core.result_envelope(kind, idString, linkString),
          client.result_envelope(kind, idString, linkString))
        assert.equal(core.delivery_envelope_valid(kind, idString, linkString),
          core.result_envelope(kind, idString, linkString))
      }
    }
  }
  for (const [kind, id, expected] of [
    ['received', 'id-1', 'id-1'], ['received', 'id-1', 'id-2'], ['result', 'id-1', 'id-1'],
    ['received', '', ''], ['', 'id-1', 'id-1'],
  ]) {
    assert.equal(core.ack_matches(kind, id, expected), client.ack_matches(kind, id, expected))
    assert.equal(core.delivery_ack_matches(kind, id, expected), core.ack_matches(kind, id, expected))
  }
})

test('engine input normalization matches JS rounding, clamping and engine action rules', () => {
  const numbers = [
    0, -0, 0.0004, 0.0005, -0.0004, -0.0005, 1.2344, 1.2345, -1.2345, 393.0004, -393.0004,
    100, 200, 150.5, -8.75, 65534.999, 65535, 65535.001, 70000, 100000, -100000,
  ]
  for (const value of numbers) {
    assert.equal(core.milli(value), refMilli(value), `milli ${value}`)
    assert.equal(core.normalize_coordinate(value), refCoord(value), `coordinate ${value}`)
    assert.equal(core.normalize_offset(value), refOffset(value), `offset ${value}`)
    assert.equal(core.normalize_dimension(value), refCoord(value), `dimension ${value}`)
    assert.equal(core.normalize_pixel(value), refPixel(value), `pixel ${value}`)
  }
  for (const value of [NaN, Infinity, -Infinity]) {
    assert.equal(core.milli(value), 0)
    assert.equal(core.normalize_coordinate(value), 0)
    assert.equal(core.normalize_offset(value), 0)
    assert.equal(core.normalize_dimension(value), 0)
    assert.equal(core.normalize_pixel(value), 1)
  }
  assert.equal(core.clamp_position(-1), 0)
  assert.equal(core.clamp_position(65535001), 65535000)
  assert.equal(core.clamp_signed(-999999999), -65535000)
  assert.equal(core.clamp_signed(999999999), 65535000)
  assert.equal(core.clamp_size(0), 1)
  assert.equal(core.clamp_size(70000), 65535)

  const actions = ['down', 'up', 'move', 'cancel', 'pointerdown', 'pointermove', 'pointerup',
    'pointercancel', 'lostpointercapture', 'other', '']
  for (const action of actions) {
    assert.equal(core.touch_action(action), deviceRules.touch_action(action), `touch_action ${action}`)
    assert.equal(core.action_code(action), deviceRules.touch_action(action), `action_code ${action}`)
  }
  for (const [name, expected] of [
    ['down', 'down'], ['pointerdown', 'down'], ['move', 'move'], ['pointermove', 'move'],
    ['cancel', 'cancel'], ['pointercancel', 'cancel'], ['lostpointercapture', 'cancel'],
    ['up', 'up'], ['pointerup', 'up'], ['other', 'up'], ['', 'up'],
  ]) {
    assert.equal(core.normalize_action(name), expected, `normalize_action ${name}`)
  }

  assert.equal(core.first_frame_limit(), 250)
  assert.equal(core.sample_limit(), 64)
  assert.equal(core.batch_allowed(true, true, true, true, true), true)
  assert.equal(core.batch_allowed(false, true, true, true, true), false)
  assert.equal(core.batch_allowed(true, false, true, true, true), false)
  assert.equal(core.batch_allowed(true, true, false, true, true), false)
  assert.equal(core.batch_allowed(true, true, true, false, true), false)
  assert.equal(core.batch_allowed(true, true, true, true, false), false)
  assert.equal(core.batch_expired(100, 100), true)
  assert.equal(core.batch_expired(99.9, 100), false)
  assert.equal(core.batch_expired(NaN, 100), false)
  assert.equal(core.batch_should_flush(63, 249.9, 250), false)
  assert.equal(core.batch_should_flush(63, 250, 250), true)
  assert.equal(core.batch_should_flush(64, 0, 250), true)
  assert.equal(core.cancel_keeps_batch(true), true)
  assert.equal(core.cancel_keeps_batch(false), false)
  assert.equal(core.press_should_flush(true, false), true)
  assert.equal(core.press_should_flush(false, true), true)
  assert.equal(core.press_should_flush(false, false), false)
  assert.equal(core.wait_step(false, 2), 1)
  assert.equal(core.wait_step(false, 1), 2)
  assert.equal(core.wait_step(true, 1), 0)
  assert.equal(core.wait_step(true, 2), 0)
})

test('import-worker job, progress and error framing match JavaScript references', () => {
  assert.equal(core.job_kind(false, false), 'package')
  assert.equal(core.job_kind(false, true), 'dex')
  assert.equal(core.job_kind(true, false), 'icon')
  assert.equal(core.job_kind(true, true), 'icon')
  assert.equal(core.worker_job(false, true), 'dex')
  assert.equal(core.job_code(false, false), 3)
  assert.equal(core.job_code(false, true), 2)
  assert.equal(core.job_code(true, true), 1)
  assert.equal(core.transfer_count('icon', 0), 0)
  assert.equal(core.transfer_count('dex', 0), 2)
  assert.equal(core.transfer_count('dex', 3), 4)
  assert.equal(core.transfer_count('package', 9), 1)
  assert.equal(core.transfer_count('unknown', 9), 0)

  assert.equal(core.png_chunk_size(), 32768)
  for (const length of [0, 1, 32767, 32768, 32769, 65536, 100000]) {
    assert.equal(core.png_chunk_count(length), Math.ceil(length / 32768), `count ${length}`)
    const total = core.png_chunk_count(length)
    let covered = 0
    for (let index = 0; index < total; index++) {
      const start = core.png_chunk_start(index)
      const end = core.png_chunk_end(index, length)
      assert.equal(start, index * 32768)
      assert.ok(end >= start && end <= length)
      if (index === total - 1) assert.equal(end, length)
      covered += end - start
    }
    assert.equal(covered, length, `covered ${length}`)
  }
  assert.equal(core.png_chunk_end(0, 50000), 32768)
  assert.equal(core.png_chunk_end(1, 50000), 50000)

  const percent = (done, total) => total === 0 || done >= total ? 100 : Math.floor(done * 100 / total)
  for (const [done, total] of [[0, 0], [0, 4], [1, 4], [1, 3], [4, 4], [9, 4], [5, 13]]) {
    assert.equal(core.progress_percent(done, total), percent(done, total), `percent ${done}/${total}`)
  }
  for (const [job, done, total] of [['dex', 1, 4], ['package', 0, 0], ['icon', 3, 3], ['a"b\\c', 2, 8]]) {
    const expected = JSON.stringify({ type: 'progress', job, done, total, percent: percent(done, total) })
    assert.equal(core.progress_frame(job, done, total), expected, `progress_frame ${job}`)
    assert.equal(core.worker_progress(job, done, total), expected)
  }

  assert.equal(core.error_limit(), 256)
  const errorCases = [
    '', 'boom', 'changed_apk', 'x'.repeat(255), 'x'.repeat(256), 'x'.repeat(300),
    'line\n\t"quote"\\slash', 'é'.repeat(200), '😀'.repeat(129), 'a😀'.repeat(128),
  ]
  for (const message of errorCases) {
    const expected = message.slice(0, 256)
    assert.equal(core.error_message(message), expected, `error_message ${message.slice(0, 12)}`)
    assert.equal(core.worker_error(message), expected)
    assert.equal(core.error_frame(message), JSON.stringify({ error: expected }), `error_frame ${message.slice(0, 12)}`)
    assert.equal(core.worker_error_frame(message), core.error_frame(message))
  }
  assert.equal(core.error_frame('boom'), '{"error":"boom"}')
  assert.equal(core.error_frame('x'.repeat(300)).length, 268)
})
