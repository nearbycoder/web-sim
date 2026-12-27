import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeWebDexUiCore from '../runtime/wasm/web-dex-ui-core.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const read = path => readFileSync(resolve(root, path), 'utf8')
const core = makeWebDexUiCore({})
const pkgDir = 'blood/web-dex-ui-core/'
const source = read(pkgDir + 'src/lib.blood')
const tests = read(pkgDir + 'src/lib_tests.blood')
const manifest = read(pkgDir + 'package.blood')
const abi = JSON.parse(read(pkgDir + 'abi.json'))
const generatedPath = resolve(root, 'runtime/wasm/web-dex-ui-core.mjs')
const generated = readFileSync(generatedPath, 'utf8')

function hexBytes(hex) {
  return Uint8Array.from(hex.match(/../g) ?? [], pair => parseInt(pair, 16))
}

test('web-dex-ui-core is a standalone zero-unsafe, zero-import Blood Wasm package', () => {
  assert.ok(existsSync(generatedPath))
  for (const file of ['package.blood', 'abi.json', 'src/lib.blood', 'src/lib_tests.blood']) {
    assert.ok(existsSync(resolve(root, pkgDir + file)), pkgDir + file)
  }
  assert.equal(abi.name, 'web-dex-ui-core')
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.ws, null)
  assert.ok(!/std\.Unsafe|\bUnsafe\b|\bextern\b/.test(source + '\n' + tests))
  assert.ok(!/\blet\s+mut\b/.test(source + '\n' + tests))
  assert.ok(!/^\s*static\b/m.test(source + '\n' + tests))
  assert.ok(!/ld_flags|Link\s*\{/.test(manifest + '\n' + JSON.stringify(abi)))
  assert.match(tests, /test "/)
  assert.ok((tests.match(/^test "/gm) ?? []).length >= 6)
  assert.match(generated, /^\/\/ Generated from blood\/web-dex-ui-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)

  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module should contain base64 Wasm bytes')
  const binary = Buffer.from(encoded[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  assert.ok(binary.length > 0 && binary.length < 1024 * 1024)
  const exported = new Set(
    WebAssembly.Module.exports(module).filter(spec => spec.kind === 'function').map(spec => spec.name),
  )
  for (const spec of abi.exports) {
    assert.ok(exported.has(spec.wasm ?? spec.name), `missing Wasm export ${spec.name}`)
    assert.equal(typeof core[spec.name], 'function', `missing JS export ${spec.name}`)
  }
  assert.equal(core.blood, true)
  assert.ok((abi.exports ?? []).length >= 60)
})

test('editor policy, selection, cursor, word-boundary and line-clamp math matches Android IME rules', () => {
  assert.equal(core.editor_kind(true, true), 'password')
  assert.equal(core.editor_kind(false, true), 'textarea')
  assert.equal(core.editor_kind(false, false), 'text')
  assert.equal(core.editor_hint(2, false), 'go')
  assert.equal(core.editor_hint(3, true), 'search')
  assert.equal(core.editor_hint(4, false), 'send')
  assert.equal(core.editor_hint(5, false), 'next')
  assert.equal(core.editor_hint(6, false), 'done')
  assert.equal(core.editor_hint(7, false), 'previous')
  assert.equal(core.editor_hint(0, true), 'enter')
  assert.equal(core.editor_hint(0, false), 'done')
  assert.equal(core.editor_key('Escape', 0, false, false), 1)
  assert.equal(core.editor_key('Enter', 0, true, false), 3)
  assert.equal(core.editor_key('Enter', 2, true, false), 2)
  assert.equal(core.editor_key('Enter', 0, false, false), 2)
  assert.equal(core.editor_key('Other', 0, false, false), 0)
  assert.equal(core.editor_height(100, 320, 1000), 3)
  assert.equal(core.editor_height(100, 320, 2), 2)
  assert.equal(core.editor_error(true), 'Tap an Android text field first.')
  assert.equal(core.editor_error(false), 'The Android app did not accept this edit.')

  assert.equal(core.selection_backward(3, 1), true)
  assert.equal(core.selection_backward(1, 3), false)
  assert.equal(core.selection_left(3, 1), 1)
  assert.equal(core.selection_right(3, 1), 3)
  assert.equal(core.selection_dom_start(1, 3, true), 3)
  assert.equal(core.selection_dom_end(1, 3, true), 1)
  assert.equal(core.selection_dom_start(1, 3, false), 1)
  assert.equal(core.selection_dom_end(1, 3, false), 3)
  assert.equal(core.selection_valid(0, 3, 4), true)
  assert.equal(core.selection_valid(-1, 3, 4), false)
  assert.equal(core.selection_ready(-1, 0, false, false), false)
  assert.equal(core.selection_ready(0, 0, true, true), false)
  assert.equal(core.selection_ready(0, 0, true, false), true)
  assert.equal(core.selection_needs_send(true, false, 0, 0, 0, 0), true)
  assert.equal(core.selection_needs_send(false, true, 1, 1, 1, 1), true)
  assert.equal(core.selection_needs_send(false, false, 3, 1, 3, 1), false)
  assert.equal(core.selection_needs_send(false, false, 1, 1, 3, 1), true)

  assert.equal(core.cursor_clamp(-5, 9), 0)
  assert.equal(core.cursor_clamp(15, 9), 9)
  assert.equal(core.cursor_prev('aé', 3), 1)
  assert.equal(core.cursor_next('a🪐b', 1), 5)
  assert.equal(core.word_next('one two_three', 0), 3)
  assert.equal(core.word_next('one two_three', 3), 13)
  assert.equal(core.word_prev('one two_three', 13), 4)
  assert.equal(core.word_prev('one two_three', 7), 4)
  assert.equal(core.word_prev('one two_three', 0), 0)

  assert.equal(core.line_count('', 0), 1)
  assert.equal(core.line_count('abc', 2), 2)
  assert.equal(core.line_count('a\r\nb', 0), 2)
  assert.equal(core.line_count('🪐🪐', 2), 1)
  assert.equal(core.line_clamp(0, 5), 5)
  assert.equal(core.line_clamp(2, 5), 2)
  assert.equal(core.line_clamped_count('one two', 3, 2), 2)
  assert.equal(core.line_overflow('one two', 3, 1), true)
  assert.equal(core.line_overflow('one two', 3, 3), false)
})

test('Material picker item grid, date calendar and filter-chip layout math is deterministic', () => {
  assert.match(core.picker_notice('directory'), /Folder access is unavailable/)
  assert.match(core.picker_notice('capacity'), /reached its file limit/)
  assert.equal(core.picker_notice('busy'), 'Finish the current file selection first.')
  assert.match(core.picker_notice('invalid'), /different files/)
  assert.match(core.picker_notice('other'), /unavailable/)

  assert.equal(core.picker_request_key(8, 'document'), '8:document')
  assert.equal(core.picker_request_key(0, 'media'), '0:media')
  assert.equal(core.picker_request_valid('document', true, 16, 1048576, 4194304), true)
  assert.equal(core.picker_request_valid('media', false, 1, 4096, 4096), true)
  assert.equal(core.picker_request_valid('document', false, 2, 4096, 4096), false)
  assert.equal(core.picker_request_valid('folder', true, 2, 4096, 4096), false)
  assert.equal(core.picker_request_valid('document', true, 2, 1048577, 4096), false)
  assert.equal(core.picker_item_limit(), 16)
  assert.equal(core.picker_file_limit(), 1048576)
  assert.equal(core.picker_total_limit(), 4194304)

  assert.equal(core.picker_grid_columns(400, 100, 8), 3)
  assert.equal(core.picker_grid_columns(99, 100, 8), 0)
  assert.equal(core.picker_grid_rows(10, 3), 4)
  assert.equal(core.picker_item_column(4, 3), 1)
  assert.equal(core.picker_item_row(4, 3), 1)
  assert.equal(core.picker_item_x(4, 3, 100, 8), 108)
  assert.equal(core.picker_item_y(4, 3, 80, 8), 88)
  assert.equal(core.picker_item_at(108, 88, 400, 3, 100, 80, 8, 10), 4)
  assert.equal(core.picker_item_at(102, 0, 400, 3, 100, 80, 8, 10), -1)
  assert.equal(core.picker_item_at(0, 0, 400, 3, 100, 80, 8, 0), -1)

  assert.equal(core.date_is_leap(2000), true)
  assert.equal(core.date_is_leap(1900), false)
  assert.equal(core.date_is_leap(2024), true)
  assert.equal(core.date_month_days(2024, 2), 29)
  assert.equal(core.date_month_days(2023, 2), 28)
  assert.equal(core.date_month_days(2023, 4), 30)
  assert.equal(core.date_month_days(2023, 13), 0)
  assert.equal(core.date_valid(2026, 12, 19), true)
  assert.equal(core.date_valid(2026, 2, 29), false)
  assert.equal(core.date_weekday(1970, 1, 1), 4)
  assert.equal(core.date_weekday(2026, 12, 19), 6)
  assert.equal(core.date_weekday(2026, 2, 30), 7)
  assert.equal(core.date_grid_offset(2026, 12, 0), 2)
  assert.equal(core.date_grid_offset(2026, 12, 1), 1)
  assert.equal(core.date_day_cell(2026, 12, 19, 0), 20)
  assert.equal(core.date_day_cell(2026, 12, 19, 1), 19)
  assert.equal(core.date_grid_rows(2026, 12, 0), 5)
  assert.equal(core.date_clamp_day(2024, 2, 31), 29)
  assert.equal(core.date_clamp_day(2023, 2, 0), 1)
  assert.equal(core.date_clamp_month(-3), 1)
  assert.equal(core.date_clamp_month(99), 12)
  const next = core.date_add_months(2026, 12, 1)
  assert.equal(core.date_packed_year(next), 2027)
  assert.equal(core.date_packed_month(next), 1)
  assert.equal(core.date_add_months(9999, 12, 1), 0)
  assert.equal(core.date_add_months(1, 1, -1), 0)

  assert.equal(core.filter_matches('  AL ', 'alpha'), true)
  assert.equal(core.filter_matches('be', 'Beta'), true)
  assert.equal(core.filter_matches('zz', 'alpha'), false)
  assert.equal(core.filter_matches('', 'anything'), true)
  assert.equal(core.filter_visible_items('a', '\0Alpha\0Beta\0Gamma\0'), 'Alpha\0Beta\0Gamma')
  assert.equal(core.filter_visible_items('be', '\0Alpha\0Beta\0Gamma'), 'Beta')
  assert.equal(core.filter_visible_items('zz', '\0Alpha\0Beta\0Gamma'), '')
  assert.equal(core.filter_chip_columns(300, 90, 10), 3)
  assert.equal(core.filter_chip_rows(7, 300, 90, 10), 3)
  assert.equal(core.filter_chip_x(4, 300, 90, 10), 100)
  assert.equal(core.filter_chip_y(4, 300, 90, 10, 40), 50)
})

test('SharedPreferences load, key/value sizing, text/value encoding and snapshot helpers are lossless', () => {
  assert.match(core.prefs_notice(), /preferences are temporary/)
  assert.equal(core.prefs_load_mode(true, 4, false, 0), 1)
  assert.equal(core.prefs_load_mode(false, 0, true, 0), 0)
  assert.equal(core.prefs_load_mode(false, 0, true, 1), 2)
  assert.equal(core.prefs_key_limit(), 9282)
  assert.equal(core.prefs_snapshot_limit(), 9437184)
  assert.equal(core.prefs_key_valid(0), false)
  assert.equal(core.prefs_key_valid(9282), true)
  assert.equal(core.prefs_key_valid(9283), false)
  assert.equal(core.prefs_snapshot_fits(9437184, 9437184), true)
  assert.equal(core.prefs_snapshot_fits(9437185, 9437184), false)

  assert.equal(core.prefs_type_code('INTEGER'), 1)
  assert.equal(core.prefs_type_code('long'), 2)
  assert.equal(core.prefs_type_code('float'), 3)
  assert.equal(core.prefs_type_code('boolean'), 4)
  assert.equal(core.prefs_type_code('text'), 5)
  assert.equal(core.prefs_type_code('set'), 6)
  assert.equal(core.prefs_type_code('object'), 0)
  assert.equal(core.prefs_type_name(1), 'int')
  assert.equal(core.prefs_type_name(6), 'string_set')
  assert.equal(core.prefs_type_name(9), '')
  assert.equal(core.prefs_value_fits(1, 4294967295), true)
  assert.equal(core.prefs_value_fits(1, 4294967296), false)
  assert.equal(core.prefs_value_fits(2, 18446744073709551615n), true)
  assert.equal(core.prefs_value_fits(4, 1), true)
  assert.equal(core.prefs_value_fits(4, 2), false)
  assert.equal(core.prefs_value_fits(5, 65535), true)
  assert.equal(core.prefs_value_fits(5, 65536), false)
  assert.equal(core.prefs_value_fits(6, 4096), true)
  assert.equal(core.prefs_value_fits(6, 4097), false)

  assert.equal(core.prefs_utf16_units('abc'), 3)
  assert.equal(core.prefs_utf16_units('é'), 1)
  assert.equal(core.prefs_utf16_units('🪐'), 2)
  assert.equal(core.prefs_utf16_units('a🪐b'), 4)
  assert.equal(core.prefs_key_name_valid('key'), true)
  assert.equal(core.prefs_key_name_valid(''), false)
  assert.equal(core.prefs_key_name_valid('a'.repeat(128)), true)
  assert.equal(core.prefs_key_name_valid('a'.repeat(129)), false)
  assert.equal(core.prefs_set_count_valid(4096), true)
  assert.equal(core.prefs_set_count_valid(4097), false)
  assert.equal(core.prefs_words_needed(5), 2)
  assert.equal(core.prefs_text_bytes(5), 24)
  assert.equal(core.prefs_snapshot_align(9), 16)

  assert.equal(core.prefs_encode_text('hi'), '02000000000000006800690000000000')
  assert.equal(core.prefs_encode_text('🪐'), '02000000000000003ed890de00000000')
  assert.equal(core.prefs_encode_text(''), '0000000000000000')
  assert.equal(core.prefs_encode_value(4, 1, ''), '04000000000000000100000000000000')
  assert.equal(core.prefs_encode_value(1, 4294967295, ''), '0100000000000000ffffffff00000000')
  assert.equal(core.prefs_encode_value(2, 18446744073709551615n, ''),
    '0200000000000000ffffffffffffffff')
  assert.equal(core.prefs_encode_value(5, 0, 'hi'),
    '050000000000000002000000000000006800690000000000')
  assert.equal(core.prefs_encode_value(4, 2, ''), '')
  assert.equal(core.prefs_encode_header(1, 0), '0100000000000000')
  assert.equal(core.prefs_encode_header(2, 0), '0200000000000000')
  assert.equal(core.prefs_encode_header(3, 1000), '0300000000000000e803000000000000')
  assert.equal(core.prefs_encode_header(3, 0), '')

  assert.equal(core.prefs_snapshot_valid(''), 1)
  assert.equal(core.prefs_snapshot_valid(Uint8Array.of(0, 0, 0, 0)), 1)
  assert.equal(core.prefs_snapshot_valid(new Uint8Array(9)), 2)
  const snapshot = hexBytes('01000000000000000200000000000000')
  assert.equal(core.prefs_snapshot_valid(snapshot), 0)
  assert.equal(core.prefs_snapshot_stores(snapshot), 2)
  assert.equal(core.prefs_snapshot_valid(hexBytes('63000000000000000000000000000000')), 7)
  assert.equal(core.prefs_snapshot_valid(hexBytes('02000000000000000010000000000000')), 6)
  assert.equal(core.prefs_snapshot_valid(hexBytes('030000000000000008000000000000000100000000000000')), 5)
  const bulk = hexBytes('030000000000000008000000000000000100000000000000' + '0000000000000000')
  assert.equal(core.prefs_snapshot_valid(bulk), 0)
  assert.equal(core.prefs_snapshot_stores(bulk), 1)
})

test('web dex editor, picker and preferences adapters route pure helpers through Blood', () => {
  const editor = read('web/dex-editor.ts')
  const picker = read('web/dex-picker.ts')
  const preferences = read('web/dex-preferences.mjs')
  const coreImport = /from '\.\.\/runtime\/wasm\/web-dex-ui-core\.mjs'/

  assert.match(editor, coreImport)
  for (const name of [
    'uiCore.editor_height',
    'uiCore.editor_key',
    'uiCore.editor_kind',
    'uiCore.editor_hint',
    'uiCore.editor_error',
    'uiCore.selection_ready',
    'uiCore.selection_dom_start',
    'uiCore.selection_dom_end',
    'uiCore.selection_needs_send',
    'uiCore.selection_backward',
    'uiCore.selection_left',
    'uiCore.selection_right',
  ]) assert.ok(editor.includes(name), `dex-editor.ts should use ${name}`)
  assert.ok(!/rules\.editor_/.test(editor), 'dex-editor.ts editor rules should come from Blood core')

  assert.match(picker, coreImport)
  assert.ok(picker.includes('uiCore.picker_request_key'))
  assert.ok(picker.includes('current.key===key'))

  assert.match(preferences, coreImport)
  for (const name of [
    'uiCore.prefs_key_limit',
    'uiCore.prefs_snapshot_limit',
    'uiCore.prefs_load_mode',
    'uiCore.prefs_snapshot_fits',
    'uiCore.prefs_key_valid',
    'uiCore.prefs_notice',
  ]) assert.ok(preferences.includes(name), `dex-preferences.mjs should use ${name}`)
  assert.ok(!preferences.includes('dexhost.mjs'), 'dex-preferences.mjs should not depend on dexhost')
})
