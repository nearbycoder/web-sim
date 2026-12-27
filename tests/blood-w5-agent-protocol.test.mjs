import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeAgentProtocolCore from '../runtime/wasm/agent-protocol-core.mjs'
import {
  cliArguments,
  cliConfig,
  cliHelp,
  cliInvocation,
  commands,
  parseCommand,
} from '../agent/protocol.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const core = makeAgentProtocolCore({})
const source = readFileSync(resolve(root, 'blood/agent-protocol-core/src/lib.blood'), 'utf8')
const tests = readFileSync(resolve(root, 'blood/agent-protocol-core/src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(root, 'blood/agent-protocol-core/package.blood'), 'utf8')
const abi = JSON.parse(readFileSync(resolve(root, 'blood/agent-protocol-core/abi.json'), 'utf8'))
const generatedPath = resolve(root, 'runtime/wasm/agent-protocol-core.mjs')
const generated = readFileSync(generatedPath, 'utf8')
const protocolSource = readFileSync(resolve(root, 'agent/protocol.mjs'), 'utf8')

test('agent-protocol-core is a pure zero-unsafe zero-import Blood Wasm engine', () => {
  assert.ok(existsSync(generatedPath))
  assert.match(manifest, /name:\s*"agent-protocol-core"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.doesNotMatch(source, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.doesNotMatch(tests, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.equal(abi.name, 'agent-protocol-core')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.ws, null)
  assert.equal((tests.match(/^test "/gm) ?? []).length, 7)
  const exported = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(exported.length, abi.exports.length)
  for (const name of exported) assert.ok(abi.exports.some(spec => spec.name === name), `ABI missing ${name}`)
  assert.match(generated, /^\/\/ Generated from blood\/agent-protocol-core\/ by scripts\/compile-blood\.mjs\./)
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
  for (const spec of abi.exports) assert.equal(typeof core[spec.name], 'function', spec.name)
})

test('command lookup, syntax, options and help formatting match the protocol', () => {
  assert.equal(core.command_count(), 44)
  assert.equal(core.command_known('tap'), true)
  assert.equal(core.known_command('network_mock'), true)
  assert.equal(core.command_known('unknown'), false)
  assert.equal(core.command_known('run'), false)
  assert.deepEqual(core.command_names().split('\n'), Object.keys(commands))
  for (const name of Object.keys(commands)) assert.equal(core.command_known(name), true, name)
  assert.equal(core.command_name(0), 'sessions')
  assert.equal(core.command_name(43), 'performance')
  assert.equal(core.command_name(44), '')
  assert.equal(core.command_error('bogus'), 'Unknown Web Sim command: bogus')
  assert.equal(core.command_error('tap'), '')

  assert.equal(core.kebab('maxWidth'), 'max-width')
  assert.equal(core.to_kebab('stopOnError'), 'stop-on-error')
  assert.equal(core.padded('tap', 8), 'tap     ')
  assert.equal(core.padded('longer-than-width', 4), 'longer-than-width')
  assert.equal(core.pad_end('x', 3), 'x  ')
  assert.equal(core.flag_alias('session'), 's')
  assert.equal(core.flag_alias('help'), 'h')
  assert.equal(core.flag_alias('path'), '')
  assert.equal(core.flag_type('launch'), 'boolean')
  assert.equal(core.flag_type('enrolled'), 'boolean')
  assert.equal(core.flag_type('path'), 'string')
  assert.equal(core.is_boolean_flag('detailed'), true)
  assert.equal(core.is_boolean_flag('duration'), false)
  assert.equal(core.field_type('angle'), 'angle')
  assert.equal(core.field_type('x'), 'number')
  assert.equal(core.field_type('rotation'), 'number')
  assert.equal(core.field_type('settings'), 'json')
  assert.equal(core.field_type('label'), 'text')
  assert.equal(core.argument_type('headers'), 'json')
  assert.equal(core.is_number_field('scale'), true)
  assert.equal(core.is_number_field('url'), false)
  assert.equal(core.is_json_field('payload'), true)
  assert.equal(core.syntax('tap'), 'x y')
  assert.equal(core.syntax('open_url'), 'url')
  assert.equal(core.syntax('clipboard'), 'action text')
  assert.equal(core.syntax('batch'), 'steps')
  assert.equal(core.syntax('run'), 'file')
  assert.equal(core.positionals('picker_respond'), 'sample')
  assert.equal(core.positional_count('status'), 0)
  assert.equal(core.positional_count('permission'), 3)
  assert.equal(core.option_use('json', true), 'format')
  assert.equal(core.option_use('x', true), 'duplicate')
  assert.equal(core.option_use('x', false), 'argument')
  assert.equal(core.uses_session('tap'), true)
  assert.equal(core.uses_session('open'), false)
  assert.equal(core.inherit_session('tap', false, true), true)
  assert.equal(core.inherit_session('tap', true, true), false)
  assert.equal(core.cli_angle('open'), '180')
  assert.equal(core.cli_angle('closed'), '0')
  assert.equal(core.cli_angle('45'), '45')
  assert.equal(core.invocation('tap', false, 2), 'command')
  assert.equal(core.invocation('tap', false, 3), 'unexpected')
  assert.equal(core.invocation('run', false, 1), 'batch')
  assert.equal(core.invocation('', false, 0), 'help')
  assert.equal(core.invocation('tap', true, 0), 'help')
  assert.equal(core.help_usage('tap'), 'tap x y')
  assert.equal(core.help_line('tap', 'Tap the screen.', 12), '  tap x y     Tap the screen.')
  assert.equal(core.options_line('toX words session'), '  Options: --to-x --words --session')
  assert.equal(core.schema_field_line('maxWidth', 'number'), '--max-width number')
  assert.equal(core.schema_type_label('number'), 'a number')

  const { flags, options } = cliConfig()
  assert.equal(options.enrolled.type, 'boolean')
  assert.equal(cliInvocation('open_url', false, 1), 'command')
  assert.equal(cliInvocation('open_url', false, 2), 'unexpected')
  assert.equal(cliInvocation('run', false, 1), 'batch')
  assert.equal(cliInvocation('help', false, 0), 'help')
  assert.match(cliHelp('pinch'), /pinch scale cx cy/)
  assert.deepEqual(cliArguments('pinch', ['2.0', '180', '320'], { rotation: '45', duration: '400' }, flags, 'tab-w5'), {
    scale: 2, cx: 180, cy: 320, rotation: 45, duration: 400, session: 'tab-w5',
  })
  assert.deepEqual(cliArguments('motion', ['face-down'], { ax: '0', az: '1', roll: '180' }, flags, 'tab-w5'), {
    preset: 'face-down', ax: 0, az: 1, roll: 180, session: 'tab-w5',
  })
})

test('argument coercion, range checks and protocol validators are pure Blood', () => {
  assert.equal(core.number_value(' 42 '), 42)
  assert.equal(core.number_value(' -3.5 '), -3.5)
  assert.equal(core.number_value('1e3'), 1000)
  assert.ok(Number.isNaN(core.number_value('abc')))
  assert.equal(core.number_valid('42'), true)
  assert.equal(core.number_valid('-0.5'), true)
  assert.equal(core.number_valid(''), false)
  assert.equal(core.number_valid('abc'), false)
  assert.equal(core.number_valid('NaN'), false)
  assert.equal(core.number_valid('Infinity'), false)
  assert.equal(core.coerce_number('2.0'), '2')
  assert.equal(core.coerce_number(' 0.50 '), '0.5')
  assert.equal(core.coerce_number('-12'), '-12')
  assert.equal(core.coerce_number('abc'), '')
  assert.equal(core.coerce_angle('open'), '180')
  assert.equal(core.coerce_angle('closed'), '0')
  assert.equal(core.coerce_angle('90'), '90')
  assert.equal(core.coerce_argument('x', '12.0'), '12')
  assert.equal(core.coerce_argument('angle', 'open'), '180')
  assert.equal(core.coerce_argument('label', 'Hello'), 'Hello')
  assert.equal(core.coerce_argument('settings', '{"dark":true}'), '{"dark":true}')
  assert.equal(core.coerce_value('number', '15'), '15')

  assert.equal(core.number_in_range(5, 0, 10), true)
  assert.equal(core.number_in_range(11, 0, 10), false)
  assert.equal(core.number_in_range(Number.NaN, 0, 10), false)
  assert.equal(core.range_valid(0, 0, 0), true)
  assert.equal(core.integer_in_range(5, 1, 5), true)
  assert.equal(core.integer_in_range(5.5, 1, 6), false)
  assert.equal(core.integer_field_ok(-2, -10, 10), true)
  assert.equal(core.decimal_in_range(0.5, -1000, 1000, 100), true)
  assert.equal(core.decimal_in_range(20, 10, 1000, 100), false)
  assert.equal(core.decimal_field_ok(0.25, 10, 100, 100), true)
  assert.equal(core.valid_integer('5', 1, 5), true)
  assert.equal(core.valid_integer('5.5', 1, 6), false)
  assert.equal(core.valid_decimal('2.0', 10, 1000, 100), true)
  assert.equal(core.valid_decimal('0.01', 10, 1000, 100), false)
  assert.equal(core.string_length_valid(5, 1, 5), true)
  assert.equal(core.string_length_valid(0, 1, 5), false)
  assert.equal(core.string_field_ok('hello', 1, 5), true)
  assert.equal(core.string_field_ok('hello', 1, 4), false)
  assert.equal(core.choice_valid('landscape', 'portrait|landscape'), true)
  assert.equal(core.choice_valid('other', 'portrait|landscape'), false)

  assert.equal(core.valid_id('pixel-9-pro'), true)
  assert.equal(core.valid_id('Upper'), false)
  assert.equal(core.valid_archive('Example.ipa'), true)
  assert.equal(core.valid_archive('Example-iOS-unsigned.zip'), true)
  assert.equal(core.valid_archive('Example.apk.zip'), false)
  assert.equal(core.valid_key('ArrowLeft'), true)
  assert.equal(core.valid_key('UnknownHardwareKey'), false)
  assert.equal(core.has_url_scheme('myapp://settings/profile'), true)
  assert.equal(core.has_url_scheme('not a url'), false)
  assert.equal(core.valid_regex('^https://regex\\.test/'), true)
  assert.equal(core.valid_regex('['), false)
})

test('batch-step normalization and command diagnostics are enforced through parseCommand', () => {
  assert.equal(core.batch_error(true, 2), '')
  assert.equal(core.batch_error(false, 2), 'batch requires a nonempty steps array.')
  assert.equal(core.batch_error(true, 0), 'batch requires a nonempty steps array.')
  assert.equal(core.batch_step_issue(1, false, true, 'tap', false, true),
    'batch step 1 must be an object with a command.')
  assert.equal(core.batch_step_issue(2, true, false, '', false, true),
    'batch step 2 is missing a command.')
  assert.equal(core.batch_step_issue(3, true, true, 'bogus', false, true),
    'batch step 3 has unknown command: bogus')
  assert.equal(core.batch_step_issue(4, true, true, 'batch', false, true),
    'batch step 4 cannot nest another batch.')
  assert.equal(core.batch_step_issue(5, true, true, 'tap', true, false),
    'batch step 5 args must be an object.')
  assert.equal(core.batch_step_issue(6, true, true, 'tap', true, true), '')
  assert.equal(core.normalize_batch_step(6, true, true, 'tap', true, true), '')
  assert.equal(core.batch_step_valid(true, true, 'tap', false, true), true)

  assert.deepEqual(parseCommand('batch', { steps: [{ command: 'tap', args: { x: 0, y: 0 } }] }).steps,
    [{ command: 'tap', args: { x: 0, y: 0 } }])
  assert.throws(() => parseCommand('batch', { steps: [{ command: 'batch' }] }), /cannot nest another batch/)
  assert.throws(() => parseCommand('batch', { steps: [{ command: 'bogus' }] }), /unknown command: bogus/)
  assert.throws(() => parseCommand('batch', { steps: [{ args: {} }] }), /missing a command/)
  assert.throws(() => parseCommand('batch', { steps: [{ command: 'tap', args: [] }] }), /args must be an object/)

  assert.equal(core.clipboard_error('set', false), 'clipboard set requires text.')
  assert.equal(core.open_url_error('not a url', false), 'Invalid URL for open_url.')
  assert.equal(core.biometrics_error(true, true, false),
    'Specify at most one biometric action (match, fail, or cancel).')
  assert.equal(core.pinch_error(true, false), 'pinch requires both cx and cy when specifying a center.')
  assert.equal(core.picker_respond_error(false, false, false),
    'picker_respond requires exactly one of sample, file, or cancel.')
  assert.equal(core.screenshot_error(true, false), 'screenshot diffOut requires compare.')
  assert.equal(core.assert_error(0),
    'assert requires at least one condition: text, label, absent, count, runtime, or orientation.')
  assert.equal(core.network_mock_error('add', '', 'substring', false), 'network_mock add requires url.')
  assert.equal(core.network_mock_error('add', '[', 'regex', false),
    'network_mock url is not a valid regular expression.')
  assert.equal(core.location_error(false, '  ', '  '), 'location requires route or stop.')

  assert.throws(() => parseCommand('clipboard', { action: 'set' }), /requires text/)
  assert.throws(() => parseCommand('biometrics', { match: true, fail: true }), /at most one/)
  assert.throws(() => parseCommand('pinch', { scale: 2, cx: 10 }), /both cx and cy/)
  assert.throws(() => parseCommand('picker_respond', {}), /exactly one/)
  assert.throws(() => parseCommand('screenshot', { diffOut: 'diff.png' }), /requires compare/)
  assert.throws(() => parseCommand('assert', {}), /at least one condition/)
  assert.throws(() => parseCommand('network_mock', { action: 'add', url: '[', matchMode: 'regex' }), /valid regular expression/)
  assert.throws(() => parseCommand('location', {}), /requires route or stop/)
  assert.throws(() => parseCommand('bogus', {}), /Unknown Web Sim command/)
})

test('agent/protocol.mjs wires the generated Blood protocol engine', () => {
  assert.match(protocolSource, /from '\.\.\/runtime\/wasm\/agent-protocol-core\.mjs'/)
  assert.match(protocolSource, /makeAgentProtocolCore/)
  for (const name of [
    'command_known', 'kebab', 'padded', 'flag_alias', 'flag_type', 'syntax', 'positionals',
    'option_use', 'field_type', 'inherit_session', 'number_value', 'cli_angle', 'invocation',
    'string_length_valid', 'integer_in_range', 'decimal_in_range', 'batch_error',
    'batch_step_issue', 'network_mock_error', 'location_error',
  ]) assert.ok(protocolSource.includes('.' + name + '('), `protocol.mjs should call ${name}`)
  assert.doesNotMatch(protocolSource, /extraSyntax|extraBoolFlags|extraNumberFields/)
  assert.doesNotMatch(protocolSource, /\.padEnd\(/)
  assert.doesNotMatch(protocolSource, /Number\(refs\[/)
  assert.doesNotMatch(protocolSource, /new RegExp\(/)
  assert.equal(typeof commands.batch, 'object')
  assert.equal(commands.batch.schema.shape.steps.safeParse([{ command: 'tap' }]).success, true)
})
