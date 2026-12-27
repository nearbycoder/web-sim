// Wave 7 native Blood Studio UI panel parity and wiring tests.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeStudioUiPanels from '../runtime/wasm/studio-ui-panels.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = resolve(root, 'blood/studio-ui-panels')
const core = makeStudioUiPanels({})
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const tests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const generatedPath = resolve(root, 'runtime/wasm/studio-ui-panels.mjs')
const generated = readFileSync(generatedPath, 'utf8')
const panels = readFileSync(resolve(root, 'studio/ui/panels.ts'), 'utf8')
const library = readFileSync(resolve(root, 'studio/ui/library.ts'), 'utf8')
const view = readFileSync(resolve(root, 'studio/ui/view.ts'), 'utf8')

test('studio-ui-panels is a pure zero-unsafe zero-import --opt s Blood Wasm package', () => {
  assert.ok(existsSync(resolve(pkg, 'src/lib.blood')))
  assert.ok(existsSync(resolve(pkg, 'src/lib_tests.blood')))
  assert.ok(existsSync(resolve(pkg, 'abi.json')))
  assert.ok(existsSync(resolve(pkg, 'blood-lint.json')))
  assert.ok(existsSync(generatedPath))
  assert.match(manifest, /name:\s*"studio-ui-panels"/)
  assert.doesNotMatch(manifest, /ld_flags/)

  const combined = source + '\n' + tests
  assert.doesNotMatch(combined, /std\.Unsafe|\bUnsafe\b/)
  assert.doesNotMatch(combined, /\bextern\b/)
  assert.doesNotMatch(combined, /\bstatic\b/)
  assert.doesNotMatch(combined, /\blet\s+mut\b/)
  assert.doesNotMatch(combined, /needs\s*\{/)
  assert.doesNotMatch(combined, /Host\./)

  assert.equal(abi.name, 'studio-ui-panels')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.scratchBytes >= 64 * 1024)
  assert.ok(abi.outBytes >= 64 * 1024)
  assert.equal(abi.exports.length, 50)
  const exported = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(exported.length, abi.exports.length)
  assert.equal(new Set(exported).size, exported.length)
  for (const name of exported) assert.ok(abi.exports.some(spec => spec.name === name), `ABI missing ${name}`)
  assert.equal((tests.match(/^test "/gm) ?? []).length, 6)

  assert.match(generated, /^\/\/ Generated from blood\/studio-ui-panels\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module should embed base64 Wasm')
  const binary = Buffer.from(encoded[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  assert.ok(binary.length > 0 && binary.length < 128 * 1024, `unexpected Wasm size ${binary.length}`)

  assert.equal(core.blood, true)
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing export ${spec.name}`)
  }
})

test('split-pane clamping, collapse height and keyboard resizing match the Studio contract', () => {
  assert.equal(core.pane_clamp(500, 320, 400), 400)
  assert.equal(core.pane_clamp(100, 320, 400), 320)
  assert.equal(core.pane_clamp(350, 320, 400), 350)
  assert.equal(core.pane_clamp(0, 320, 100), 100)

  assert.equal(core.preview_min_width(), 320)
  assert.equal(core.preview_reserved_width(), 325)
  assert.equal(core.console_min_height(), 92)
  assert.equal(core.console_reserved_height(), 200)
  assert.equal(core.console_folded_height(), 39)
  assert.equal(core.pane_key_step(), 25)
  assert.equal(core.work_collapse_threshold(), 305)

  assert.equal(core.preview_max_width(1400, 218), 857)
  assert.equal(core.console_max_height(900), 700)
  assert.equal(core.clamp_preview_width(100, 1400, 218), 320)
  assert.equal(core.clamp_preview_width(1000, 1400, 218), 857)
  assert.equal(core.clamp_preview_width(500, 1400, 218), 500)
  assert.equal(core.clamp_pane_width(1000, 1400, 218), 857)
  assert.equal(core.clamp_console_height(50, 900), 92)
  assert.equal(core.clamp_console_height(800, 900), 700)
  assert.equal(core.clamp_pane_height(450, 900), 450)
  assert.equal(core.console_height(500, 900, true), 39)
  assert.equal(core.console_height(500, 900, false), 500)
  assert.equal(core.console_height(50, 900, false), 92)

  assert.equal(core.should_clear_preview(304), true)
  assert.equal(core.should_clear_preview(305), false)
  assert.equal(core.should_clear_console(true), true)
  assert.equal(core.should_clear_console(false), false)
  assert.equal(core.preview_default_percent(1100), 36)
  assert.equal(core.preview_default_percent(1400), 38)
  assert.equal(core.console_default_height(900, 1000), 216)
  assert.equal(core.console_default_height(400, 1000), 150)
  assert.equal(core.console_default_height(2000, 1000), 315)
  assert.equal(core.console_default_height(900, 700), 225)

  assert.equal(core.pane_key_delta('ArrowLeft', true), 25)
  assert.equal(core.pane_key_delta('ArrowRight', true), -25)
  assert.equal(core.pane_key_delta('ArrowUp', false), 25)
  assert.equal(core.pane_key_delta('ArrowDown', false), -25)
  assert.equal(core.pane_key_delta('Enter', true), 0)
  assert.equal(core.preview_resize_by_key(500, 'ArrowLeft', 1400, 218), 525)
  assert.equal(core.preview_resize_by_key(500, 'ArrowRight', 1400, 218), 475)
  assert.equal(core.preview_resize_by_key(500, 'Enter', 1400, 218), 500)
  assert.equal(core.preview_resize_by_key(320, 'ArrowRight', 1400, 218), 320)
  assert.equal(core.preview_resize_by_key(857, 'ArrowLeft', 1400, 218), 857)
  assert.equal(core.console_resize_by_key(200, 'ArrowUp', 900), 225)
  assert.equal(core.console_resize_by_key(200, 'ArrowDown', 900), 175)
  assert.equal(core.console_resize_by_key(200, 'Enter', 900), 200)
  assert.equal(core.console_resize_by_key(92, 'ArrowDown', 900), 92)
  assert.equal(core.console_resize_by_key(700, 'ArrowUp', 900), 700)
})

test('project library summary, search, filter, sort and badge helpers match', () => {
  assert.equal(core.library_summary(true, true, true, false), 'SwiftUI + Java')
  assert.equal(core.library_summary(true, true, false, true), 'UIKit + Kotlin')
  assert.equal(core.library_summary(false, true, false, true), 'Kotlin')
  assert.equal(core.library_summary(true, false, true, false), 'SwiftUI')
  assert.equal(core.library_summary(false, false, false, false), '')

  assert.equal(core.library_match('', 'Daymark', 'UIKit + Java'), true)
  assert.equal(core.library_match('  day  ', 'Daymark', 'UIKit + Java'), true)
  assert.equal(core.library_match('DAY swift', 'Daymark', 'SwiftUI + Kotlin'), true)
  assert.equal(core.library_match('day kotl', 'Daymark', 'SwiftUI + Kotlin'), true)
  assert.equal(core.library_match('day java', 'Daymark', 'SwiftUI + Kotlin'), false)
  assert.equal(core.library_match('zzz', 'Daymark', 'SwiftUI + Kotlin'), false)

  const record = 'k1\tDaymark\tSwiftUI + Kotlin\t100\t7'
  assert.equal(core.library_match_record('', record), true)
  assert.equal(core.library_match_record('day kotlin', record), true)
  assert.equal(core.library_match_record('KOTL', record), true)
  assert.equal(core.library_match_record('java', record), false)
  assert.equal(core.library_match_record('k1', record), false)

  const records = [
    'k1\tBeta\tKotlin\t100\t0',
    'k2\talpha\tJava\t300\t0',
    'k3\tGamma\tKotlin\t200\t0',
  ].join('\0')
  assert.equal(core.library_filter_records(records, 'kotlin'),
    'k1\tBeta\tKotlin\t100\t0\0k3\tGamma\tKotlin\t200\t0')
  assert.equal(core.library_filter_records(records, 'swift'), '')
  assert.equal(core.library_filter_records(records, ''), records)
  assert.equal(core.library_count_records(records, 'kotlin'), 2)
  assert.equal(core.library_count_records(records, ''), 3)
  assert.equal(core.library_count_records(records, 'zzz'), 0)

  assert.equal(core.library_sort_mode('recent'), 0)
  assert.equal(core.library_sort_mode('name'), 1)
  assert.equal(core.library_sort_mode('LANGUAGE'), 2)
  assert.equal(core.library_sort_mode('other'), 0)
  assert.equal(core.library_sort_compare(0, 300, 'beta', 'Kotlin', 100, 'alpha', 'Java') < 0, true)
  assert.equal(core.library_sort_compare(0, 100, 'alpha', 'Kotlin', 300, 'beta', 'Java') > 0, true)
  assert.equal(core.library_sort_compare(0, 100, 'Alpha', 'Kotlin', 100, 'beta', 'Kotlin') < 0, true)
  assert.equal(core.library_sort_compare(1, 100, 'Beta', 'Kotlin', 300, 'alpha', 'Java') > 0, true)
  assert.equal(core.library_sort_compare(2, 100, 'Beta', 'Java', 300, 'alpha', 'Kotlin') < 0, true)

  assert.equal(core.library_sort_records(records, 'recent'), [
    'k2\talpha\tJava\t300\t0',
    'k3\tGamma\tKotlin\t200\t0',
    'k1\tBeta\tKotlin\t100\t0',
  ].join('\0'))
  assert.equal(core.library_sort_records(records, 'name'), [
    'k2\talpha\tJava\t300\t0',
    'k1\tBeta\tKotlin\t100\t0',
    'k3\tGamma\tKotlin\t200\t0',
  ].join('\0'))
  assert.equal(core.library_sort_records(records, 'language'), [
    'k2\talpha\tJava\t300\t0',
    'k1\tBeta\tKotlin\t100\t0',
    'k3\tGamma\tKotlin\t200\t0',
  ].join('\0'))
  assert.equal(core.library_filter_sort_records(records, 'kotlin', 'name'), [
    'k1\tBeta\tKotlin\t100\t0',
    'k3\tGamma\tKotlin\t200\t0',
  ].join('\0'))

  assert.equal(core.library_platform_label(true, true), 'iOS + Android')
  assert.equal(core.library_platform_label(true, false), 'iOS')
  assert.equal(core.library_platform_label(false, true), 'Android')
  assert.equal(core.library_platform_label(false, false), 'No targets')
  assert.equal(core.library_badge_code(true, true, true, false), 7)
  assert.equal(core.library_badge_code(false, false, true, true), 12)
  assert.equal(core.library_badge_code(true, false, false, false), 1)
  assert.equal(core.library_badge_code(false, true, false, false), 2)
  assert.equal(core.library_badge(true, true, true, true), 'Current · iOS + Android')
  assert.equal(core.library_badge(false, false, false, false), 'Untrusted · No targets')
  assert.equal(core.library_badge(false, true, false, true), 'Trusted · Android')
})

test('view-mode breakpoints, layouts, menu placement and preview geometry match', () => {
  assert.equal(core.view_mode(500), 0)
  assert.equal(core.view_mode(575), 0)
  assert.equal(core.view_mode(576), 1)
  assert.equal(core.view_mode(800), 1)
  assert.equal(core.view_mode(801), 2)
  assert.equal(core.view_mode(995), 2)
  assert.equal(core.view_mode(996), 3)
  assert.equal(core.view_mode(1160), 3)
  assert.equal(core.view_mode(1161), 4)
  assert.equal(core.view_mode_name(500), 'phone')
  assert.equal(core.view_mode_name(700), 'mobile')
  assert.equal(core.view_mode_name(900), 'compact')
  assert.equal(core.view_mode_name(1100), 'medium')
  assert.equal(core.view_mode_name(1400), 'wide')

  assert.equal(core.view_files_width(700), 0)
  assert.equal(core.view_files_width(900), 173)
  assert.equal(core.view_files_width(1100), 186)
  assert.equal(core.view_files_width(1400), 218)
  assert.equal(core.view_preview_percent(1160), 36)
  assert.equal(core.view_preview_percent(1161), 38)
  assert.equal(core.view_console_height(900, 1000), 216)
  assert.equal(core.view_console_height(2000, 1000), 315)
  assert.equal(core.view_console_height(400, 1000), 150)
  assert.equal(core.view_console_height(900, 700), 225)
  assert.equal(core.view_console_height(900, 800), 225)
  assert.equal(core.view_top_height(800), 51)
  assert.equal(core.view_top_height(801), 58)
  assert.equal(core.view_mobile(800), true)
  assert.equal(core.view_mobile(801), false)
  assert.equal(core.view_compact(995), true)
  assert.equal(core.view_compact(996), false)
  assert.equal(core.view_medium(1160), true)
  assert.equal(core.view_medium(1161), false)

  assert.equal(core.view_page_code('files'), 0)
  assert.equal(core.view_page_code('code'), 1)
  assert.equal(core.view_page_code('preview'), 2)
  assert.equal(core.view_page_code('unknown'), 1)
  assert.equal(core.view_visible_panel(900, 0), 0)
  assert.equal(core.view_visible_panel(800, 0), 1)
  assert.equal(core.view_visible_panel(800, 1), 2)
  assert.equal(core.view_visible_panel(800, 2), 3)
  assert.equal(core.view_visible_panel(800, 9), 2)
  assert.equal(core.view_layout(700, 900), '1\tmobile\t0\t36\t225\t51\t1\t1')
  assert.equal(core.view_layout(1400, 900), '4\twide\t218\t38\t216\t58\t0\t0')

  assert.equal(core.menu_left(50, 100, 500), 50)
  assert.equal(core.menu_left(-20, 100, 500), 8)
  assert.equal(core.menu_left(480, 100, 500), 392)
  assert.equal(core.menu_left(50, 700, 500), 8)
  assert.equal(core.menu_top(100, 80, 600), 104)
  assert.equal(core.menu_top(-100, 80, 600), 8)
  assert.equal(core.menu_top(590, 80, 600), 512)
  assert.equal(core.menu_top(100, 800, 600), 8)

  assert.equal(core.view_preview_scale(800, 900, 390, 844, 1), 1)
  assert.equal(core.view_preview_scale(800, 900, 390, 844, 0.5), 0.5)
  assert.equal(core.view_preview_scale(100, 100, 390, 844, 1), 0.1)
  assert.equal(core.view_preview_scale(2000, 2000, 100, 100, 1), 1.25)
  assert.equal(core.view_preview_scale(800, 900, 0, 844, 1), 0.1)
  assert.equal(core.view_preview_radius(10, 2), 20)
  assert.equal(core.view_preview_radius(2, 0.5), 2)
  assert.equal(core.view_preview_radius(20, 0.5), 10)
})

test('Studio panels, library and view modules wire the generated Blood engine', () => {
  const importPath = /from '\.\.\/\.\.\/runtime\/wasm\/studio-ui-panels\.mjs'/
  for (const [name, text] of [['panels.ts', panels], ['library.ts', library], ['view.ts', view]]) {
    assert.match(text, importPath, `${name} should import the generated module`)
    assert.match(text, /makeStudioUiPanels\(\{\}\)/, `${name} should instantiate the Blood module`)
  }
  for (const name of [
    'clamp_preview_width', 'clamp_console_height', 'console_height',
    'preview_resize_by_key', 'console_resize_by_key', 'preview_default_percent',
    'console_default_height', 'should_clear_preview', 'console_folded_height',
  ]) {
    assert.ok(panels.includes('uiPanels.' + name + '('), `panels.ts should call uiPanels.${name}`)
  }
  assert.match(panels, /function fold\(collapse:boolean\)\{[\s\S]*?uiPanels\.console_folded_height\(\)/)

  for (const name of [
    'library_summary', 'library_sort_mode', 'library_badge', 'library_filter_sort_records',
  ]) {
    assert.ok(library.includes('uiPanels.' + name + '('), `library.ts should call uiPanels.${name}`)
  }
  assert.match(library, /export function arrangeProjects\(/)
  assert.match(library, /Search projects/)
  assert.match(library, /Sort projects/)

  for (const name of [
    'view_mode', 'view_mode_name', 'view_layout', 'view_files_width', 'view_preview_percent',
    'view_console_height', 'view_mobile', 'view_compact', 'view_page_code', 'view_visible_panel',
    'menu_left', 'menu_top', 'view_preview_scale', 'view_preview_radius',
  ]) {
    assert.ok(view.includes('uiPanels.' + name + '('), `view.ts should call uiPanels.${name}`)
  }
  assert.match(view, /box\.style\.left=menuLeft\(target\.left,box\.offsetWidth,innerWidth\)\+'px'/)
  assert.match(view, /box\.style\.top=menuTop\(target\.bottom,box\.offsetHeight,innerHeight\)\+'px'/)
  assert.match(view, /parent:HTMLElement=detail/)
  assert.doesNotMatch(library, /export const summary=\(w:Project\)=>\[/)
})
