import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeSwiftSourceCore from '../runtime/wasm/web-swiftsource-core.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = resolve(root, 'blood/web-swiftsource-core')
const core = makeSwiftSourceCore({})
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const generated = readFileSync(resolve(root, 'runtime/wasm/web-swiftsource-core.mjs'), 'utf8')
const canvasSource = readFileSync(resolve(root, 'web/swiftsource-canvas.ts'), 'utf8')
const wasiSource = readFileSync(resolve(root, 'web/swiftsource-wasi.ts'), 'utf8')
const swiftsourceSource = readFileSync(resolve(root, 'web/swiftsource.ts'), 'utf8')

const close = (actual, expected, epsilon = 1e-9) => {
  assert.ok(Math.abs(actual - expected) <= epsilon, `expected ${expected}, got ${actual}`)
}

test('web-swiftsource-core is a pure zero-unsafe zero-import --opt s Blood package', t => {
  assert.ok(existsSync(resolve(pkg, 'src/lib.blood')))
  assert.ok(existsSync(resolve(pkg, 'src/lib_tests.blood')))
  assert.ok(existsSync(resolve(pkg, 'blood-lint.json')))
  assert.match(manifest, /name:\s*"web-swiftsource-core"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  const all = source + '\n' + nativeTests
  assert.doesNotMatch(all, /std\.Unsafe|@unsafe|\bextern\b|\bstatic\b/)
  assert.doesNotMatch(all, /\blet\s+mut\b/)
  assert.doesNotMatch(all, /needs\s*\{/)
  assert.equal(abi.name, 'web-swiftsource-core')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.exports.length >= 80)
  for (const name of source.matchAll(/@export\("([^"]+)"\)/g)) {
    assert.ok(abi.exports.some(spec => spec.name === name[1]), `ABI missing ${name[1]}`)
  }
  assert.ok((nativeTests.match(/^test "/gm) ?? []).length >= 8)

  assert.match(generated, /^\/\/ Generated from blood\/web-swiftsource-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module should embed base64 Wasm')
  const binary = Buffer.from(encoded[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  assert.ok(binary.length > 0 && binary.length < 128 * 1024, `unexpected Wasm size ${binary.length}`)
  assert.equal(core.blood, true)
  assert.equal(core.raw.memory instanceof WebAssembly.Memory, true)
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing export ${spec.name}`)
  }
  t.diagnostic(`web-swiftsource-core.wasm ${binary.length} bytes, ${abi.exports.length} exports, ${(nativeTests.match(/^test "/gm) ?? []).length} native tests`)
})

test('WASI errno names, codes, fds, write hooks and dirty tracking', () => {
  assert.equal(core.wasi_errno_name(0), 'success')
  assert.equal(core.wasi_errno_name(8), 'badf')
  assert.equal(core.wasi_errno_name(28), 'inval')
  assert.equal(core.wasi_errno_name(52), 'nosys')
  assert.equal(core.wasi_errno_name(58), 'notsup')
  assert.equal(core.wasi_errno_name(76), 'notcapable')
  assert.equal(core.wasi_errno_name(999), 'unknown')
  assert.equal(core.wasi_errno_code('success'), 0)
  assert.equal(core.wasi_errno_code('BAdF'), 8)
  assert.equal(core.wasi_errno_code('INVAL'), 28)
  assert.equal(core.wasi_errno_code('notcapable'), 76)
  assert.ok(core.wasi_errno_code('missing') > Number.MAX_SAFE_INTEGER)

  assert.equal(core.wasi_errno_success(0), true)
  assert.equal(core.wasi_errno_ok(0), true)
  assert.equal(core.wasi_errno_ok(8), false)
  assert.equal(core.wasi_errno_is_error(0), false)
  assert.equal(core.wasi_errno_is_error(8), true)

  assert.equal(core.wasi_fd_is_std(0), true)
  assert.equal(core.wasi_fd_is_std(1), true)
  assert.equal(core.wasi_fd_is_std(2), true)
  assert.equal(core.wasi_fd_is_std(3), false)
  assert.equal(core.wasi_fd_is_preopen(2), false)
  assert.equal(core.wasi_fd_is_preopen(3), true)
  assert.equal(core.wasi_fd_kind(0), 'stdin')
  assert.equal(core.wasi_fd_kind(1), 'stdout')
  assert.equal(core.wasi_fd_kind(2), 'stderr')
  assert.equal(core.wasi_fd_name(7), 'preopen')

  assert.equal(core.wasi_marks_dirty(0, 1), false)
  assert.equal(core.wasi_marks_dirty(8, 3), false)
  assert.equal(core.wasi_marks_dirty(0, 3), true)
  assert.equal(core.wasi_dirty_fd(0, 42), true)
  assert.equal(core.wasi_dirty_fd(29, 42), false)

  const hooks = 'fd_write,fd_pwrite,fd_filestat_set_size,path_create_directory,path_unlink_file,path_remove_directory,path_rename'
  assert.equal(core.wasi_write_hooks(), hooks)
  assert.equal(core.wasi_write_hook_count(), 7)
  for (const name of hooks.split(',')) assert.equal(core.wasi_write_hook_is(name), true)
  assert.equal(core.wasi_write_hook_is('fd_read'), false)
  assert.equal(core.wasi_write_hook_is(''), false)
})

test('WASI argv and env lists encode NUL-terminated bytes and sizes', () => {
  assert.equal(core.wasi_argv_count(''), 0)
  assert.equal(core.wasi_argv_count('preview'), 1)
  assert.equal(core.wasi_argv_count('a\0bb'), 2)
  assert.equal(core.wasi_argv_count('a\0'), 1)
  assert.equal(core.wasi_argv_bytes(''), 0)
  assert.equal(core.wasi_argv_bytes('preview'), 8)
  assert.equal(core.wasi_argv_bytes('a\0bb'), 5)
  assert.equal(core.wasi_argv_ptr_bytes(''), 0)
  assert.equal(core.wasi_argv_ptr_bytes('preview'), 4)
  assert.equal(core.wasi_argv_ptr_bytes('a\0bb'), 8)
  assert.equal(core.wasi_argv_encode('preview'), 'preview\0')
  assert.equal(core.wasi_argv_encode('a\0bb'), 'a\0bb\0')
  assert.equal(core.wasi_argv_encode(''), '')
  assert.equal(core.wasi_argv_sizes('a\0bb'), '2\x005')
  assert.equal(core.wasi_argv_sizes(''), '0\x000')
  assert.equal(core.wasi_argv_valid(''), true)
  assert.equal(core.wasi_argv_valid('preview'), true)
  assert.equal(core.wasi_argv_valid('a\0bb'), true)
  assert.equal(core.wasi_argv_valid('\0'), false)
  assert.equal(core.wasi_argv_valid('a\0'), false)
  assert.equal(core.wasi_argv_valid('a\0\0b'), false)
  assert.equal(core.wasi_default_args(), 'preview')
  assert.equal(core.wasi_default_env(), '')

  assert.equal(core.wasi_env_count('PATH=/bin\0LANG=C'), 2)
  assert.equal(core.wasi_env_bytes('PATH=/bin\0LANG=C'), 17)
  assert.equal(core.wasi_env_ptr_bytes('PATH=/bin\0LANG=C'), 8)
  assert.equal(core.wasi_env_encode('PATH=/bin\0LANG=C'), 'PATH=/bin\0LANG=C\0')
  assert.equal(core.wasi_env_sizes('PATH=/bin\0LANG=C'), '2\x0017')
  assert.equal(core.wasi_env_valid(''), true)
  assert.equal(core.wasi_env_valid('PATH=/bin\0LANG=C'), true)
  assert.equal(core.wasi_env_valid('EMPTY='), true)
  assert.equal(core.wasi_env_valid('NOEQUALS'), false)
  assert.equal(core.wasi_env_valid('=value'), false)
  assert.equal(core.wasi_env_valid('PATH=/bin\0'), false)
  assert.equal(core.wasi_env_key('PATH=/bin'), 'PATH')
  assert.equal(core.wasi_env_value('PATH=/bin'), '/bin')
  assert.equal(core.wasi_env_value('NONE'), '')
})

test('canvas CSS colors, fonts, tracking, grayscale and icon strokes match SwiftSource', () => {
  assert.equal(core.color_css(0xff8ce6c5), '#ff8ce6c5')
  assert.equal(core.canvas_color_css(0xffffff), '#00ffffff')
  assert.equal(core.color_css(0), '#00000000')
  assert.equal(core.canvas_hex_digit(0), 48)
  assert.equal(core.canvas_hex_digit(10), 97)
  assert.equal(core.canvas_hex_digit(15), 102)

  assert.equal(core.font_css(17000, 600, 0), '600 17px Inter, sans-serif')
  assert.equal(core.canvas_font_css(17000, 500, 1), '500 17px Nunito, sans-serif')
  assert.equal(core.font_css(17500, 600, 2), 'italic 600 17.5px Inter, sans-serif')
  assert.equal(core.font_css(17050, 400, 0), '400 17.05px Inter, sans-serif')
  assert.equal(core.font_css(-500, 400, 0), '400 -0.5px Inter, sans-serif')
  assert.equal(core.font_css(0, 400, 0), '400 0px Inter, sans-serif')

  assert.equal(core.tracking_css(1500), '1.5px')
  assert.equal(core.canvas_tracking_css(-500), '-0.5px')
  assert.equal(core.tracking_css(17050), '17.05px')
  assert.equal(core.grayscale_css(1000), 'grayscale(1)')
  assert.equal(core.canvas_grayscale_css(-500), 'grayscale(-0.5)')
  assert.equal(core.grayscale_css(0), 'grayscale(0)')

  assert.equal(core.icon_stroke(600), 2000)
  assert.equal(core.canvas_icon_stroke(400), 1666)
  assert.equal(core.icon_stroke(0), 1000)
  assert.equal(core.icon_stroke(-600), 0)
})

test('canvas text split and token packing preserve SwiftSource layout semantics', () => {
  assert.equal(core.text_split(100000, 0, 0, 10, 0), -1)
  assert.equal(core.text_split(100000, 3, 0, 10, 0), 3)
  assert.equal(core.canvas_text_split(100000, 5, 0, 10, 0), 5)
  assert.equal(core.canvas_text_split(100000, 10, 0, 10, 0), 0)
  assert.equal(core.text_split(100000, 3000, 0, 10, -1), 0)
  assert.equal(core.text_split(100000, 1000, 0, 0, 0), -2)
  assert.equal(core.text_split(0, 1000, 0, 10, 0), -2)

  let packed = core.pack_tokens(0, 0, 3, 2, false)
  assert.equal(packed, 3145730)
  assert.equal(core.token_label(packed), 1)
  assert.equal(core.token_count(packed), 2)
  assert.equal(core.token_multiline(packed), false)

  packed = core.canvas_pack_tokens(0, 0, 3, 2, true)
  assert.equal(packed, 2097154)
  assert.equal(core.token_label(packed), 1)
  assert.equal(core.token_multiline(packed), true)

  packed = core.pack_tokens(7, 100, 3, 9, true)
  assert.equal(packed, 14680073)
  assert.equal(core.token_label(packed), 7)
  assert.equal(core.token_count(packed), 9)

  packed = core.pack_tokens(0, 0, 4097, 2, false)
  assert.equal(packed, 2)
  assert.equal(core.token_label(packed), 0)
  packed = core.pack_tokens(0, 4294967295, 3, 2, true)
  assert.equal(packed, 2)
  assert.equal(core.token_label(packed), 0)
})

test('canvas command metadata, packing and bounds helpers', () => {
  for (const op of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11]) {
    assert.equal(core.canvas_command_valid(op), true, `op ${op}`)
  }
  assert.equal(core.canvas_command_valid(10), false)
  assert.equal(core.canvas_command_valid(12), false)

  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(op => core.canvas_command_argc(op)),
    [0, 5, 4, 2, 2, 4, 6, 0, 1, 2, 0, 6])
  assert.equal(core.canvas_command_name(0), 'beginPath')
  assert.equal(core.canvas_command_name(1), 'roundRect')
  assert.equal(core.canvas_command_name(5), 'quadraticCurveTo')
  assert.equal(core.canvas_command_name(6), 'arc')
  assert.equal(core.canvas_command_name(9), 'stroke')
  assert.equal(core.canvas_command_name(11), 'fillText')
  assert.equal(core.canvas_command_name(10), '')
  assert.equal(core.canvas_command_is_paint(8), true)
  assert.equal(core.canvas_command_is_paint(9), true)
  assert.equal(core.canvas_command_is_paint(11), true)
  assert.equal(core.canvas_command_is_paint(6), false)

  const packed = core.canvas_command_pack(1, 5, 3)
  assert.equal(packed, 197889)
  assert.equal(core.canvas_command_unpack_op(packed), 1)
  assert.equal(core.canvas_command_unpack_argc(packed), 5)
  assert.equal(core.canvas_command_unpack_flags(packed), 3)
  const auto = core.canvas_pack_command(6, 2)
  assert.equal(auto, 132614)
  assert.equal(core.canvas_command_unpack_argc(auto), 6)

  assert.equal(core.canvas_bounds_valid(0, 0, 10, 10), true)
  assert.equal(core.canvas_bounds_valid(0, 0, 0, 0), true)
  assert.equal(core.canvas_bounds_valid(0, 0, -1, 10), false)
  assert.equal(core.canvas_finite(Number.NaN), false)
  assert.equal(core.canvas_finite(Number.POSITIVE_INFINITY), false)
  assert.equal(core.canvas_finite(1.5), true)
  assert.equal(core.canvas_rect_contains(5, 5, 0, 0, 10, 10), true)
  assert.equal(core.canvas_point_in_bounds(0, 0, 0, 0, 10, 10), true)
  assert.equal(core.canvas_rect_contains(10, 5, 0, 0, 10, 10), false)
  assert.equal(core.canvas_rect_contains_inclusive(10, 10, 0, 0, 10, 10), true)
  assert.equal(core.canvas_rect_contains(5, 5, 0, 0, 0, 10), false)
  assert.equal(core.canvas_rect_intersects(0, 0, 10, 10, 5, 5, 10, 10), true)
  assert.equal(core.canvas_rect_intersects(0, 0, 10, 10, 10, 0, 10, 10), false)
  close(core.canvas_clamp_radius(80, 100, 40), 20)
  close(core.canvas_clamp_radius(10, 100, 100), 10)
  assert.equal(core.canvas_clamp_radius(-5, 100, 100), 0)
  assert.equal(core.canvas_clamp_radius(10, 0, 100), 0)

  assert.equal(core.canvas_command_bounds(0, 0, 0, 0, 0, 0, 0), true)
  assert.equal(core.canvas_command_bounds(1, 0, 0, 10, 10, 5, 0), true)
  assert.equal(core.canvas_command_bounds(1, 0, 0, -10, 10, 5, 0), true)
  assert.equal(core.canvas_command_bounds(1, 0, 0, 10, 10, -1, 0), false)
  assert.equal(core.canvas_command_bounds(2, 0, 0, 5, 5, 0, 0), true)
  assert.equal(core.canvas_command_bounds(2, 0, 0, -5, 5, 0, 0), false)
  assert.equal(core.canvas_command_bounds(6, 0, 0, 5, 0, 6.28, 1), true)
  assert.equal(core.canvas_command_bounds(6, 0, 0, -5, 0, 6.28, 1), false)
  assert.equal(core.canvas_command_bounds(8, 0, 0, 0, 0, 0, 0), true)
  assert.equal(core.canvas_command_bounds(9, 0, 2, 0, 0, 0, 0), true)
  assert.equal(core.canvas_command_bounds(9, 0, -2, 0, 0, 0, 0), false)
  assert.equal(core.canvas_command_bounds(11, 0, 10, 20, 17, 600, 0), true)
  assert.equal(core.canvas_command_bounds(11, 0, 10, 20, -1, 600, 0), false)
  assert.equal(core.canvas_command_bounds(10, 0, 0, 0, 0, 0, 0), false)
  assert.equal(core.canvas_command_safe(4, 1, 2, 0, 0, 0, 0), true)
  assert.equal(core.canvas_command_safe(10, 1, 2, 0, 0, 0, 0), false)
})

test('source app ids, bundle entries, asset kinds, paths and reload validation', () => {
  assert.equal(core.valid_app_id('app-1'), true)
  assert.equal(core.valid_app_id('App_1'), true)
  assert.equal(core.valid_app_id(''), false)
  assert.equal(core.valid_app_id('../outside'), false)
  assert.equal(core.valid_app_id('a/b'), false)
  assert.equal(core.valid_app_id('app.png'), false)

  assert.equal(core.bundle_entry_kind('app.wasm'), 1)
  assert.equal(core.bundle_entry_kind('data.json'), 2)
  assert.equal(core.bundle_entry_kind('icon.png'), 3)
  assert.equal(core.bundle_entry_kind('notes.txt'), 0)
  assert.equal(core.bundle_entry_kind('noext'), 0)
  assert.equal(core.bundle_entry_kind('../app.wasm'), 0)
  assert.equal(core.bundle_entry_kind('dir/app.wasm'), 0)
  assert.equal(core.bundle_entry_kind('app.WASM'), 0)
  assert.equal(core.bundle_entry_kind('a.b.json'), 0)
  assert.equal(core.bundle_entry_kind(''), 0)

  assert.equal(core.bundle_asset_kind('app.wasm'), 0)
  assert.equal(core.bundle_asset_kind('icon.png'), 0)
  assert.equal(core.bundle_asset_kind('photo.png'), 2)
  assert.equal(core.bundle_asset_kind('data.json'), 1)
  assert.equal(core.bundle_asset_kind('notes.txt'), 1)
  assert.equal(core.bundle_asset_kind('bad/path.png'), 1)

  assert.equal(core.bundle_path('app-1', 'app.wasm'), '/builds/app-1/app.wasm')
  assert.equal(core.bundle_path('app-1', 'icon.png'), '/builds/app-1/icon.png')
  assert.equal(core.bundle_path('../outside', 'app.wasm'), '')
  assert.equal(core.bundle_path('app-1', 'bad.txt'), '')
  assert.equal(core.bundle_path_valid('app-1', 'app.wasm'), true)
  assert.equal(core.bundle_path_valid('app-1', 'bad.txt'), false)
  assert.equal(core.source_wasm_entry('app.wasm'), true)
  assert.equal(core.source_wasm_entry('icon.png'), false)
  assert.equal(core.source_asset_is_image('photo.png'), true)
  assert.equal(core.source_asset_is_image('photo.json'), false)
  assert.equal(core.source_asset_is_image('icon.png'), false)

  assert.equal(core.source_entry_kind_name('app.wasm'), 'wasm')
  assert.equal(core.source_entry_kind_name('data.json'), 'json')
  assert.equal(core.source_entry_kind_name('icon.png'), 'png')
  assert.equal(core.source_entry_kind_name('notes.txt'), '')

  assert.equal(core.source_build_valid('app-1', true), true)
  assert.equal(core.source_build_valid('app-1', false), false)
  assert.equal(core.source_build_valid('../outside', true), false)
  assert.equal(core.source_build_error('app-1', true), '')
  assert.equal(core.source_build_error('app-1', false), 'Missing Swift source build.')
  assert.equal(core.source_build_error('../outside', true), 'Missing Swift source build.')

  assert.equal(core.source_entry_valid('app-1', 'app.wasm'), true)
  assert.equal(core.source_entry_valid('app-1', 'notes.txt'), false)
  assert.equal(core.source_entry_error('app-1', 'app.wasm'), '')
  assert.equal(core.source_entry_error('app-1', 'notes.txt'), 'Invalid Swift bundle entry.')
  assert.equal(core.source_entry_error('../outside', 'app.wasm'), 'Missing Swift source build.')

  assert.equal(core.source_hash_matches('', 'anything'), true)
  assert.equal(core.source_hash_matches('abc', 'abc'), true)
  assert.equal(core.source_hash_matches('abc', 'abd'), false)
  assert.equal(core.source_reload_required('', 'anything'), false)
  assert.equal(core.source_reload_required('abc', 'abc'), false)
  assert.equal(core.source_reload_required('abc', 'abd'), true)
  assert.equal(core.source_reload_decision('abc', 'abc'), 0)
  assert.equal(core.source_reload_decision('abc', 'abd'), 1)
  assert.equal(core.source_reload_error('abc', 'abc'), '')
  assert.equal(core.source_reload_error('abc', 'abd'), 'Swift build changed. Reload Web Sim.')
  assert.equal(core.source_resource_error('icon.png'), 'Missing local Swift resource icon.png')

  assert.equal(core.source_bundle_valid('app-1', true, 'app.wasm', 'abc', 'abc'), true)
  assert.equal(core.source_bundle_valid('app-1', true, 'app.wasm', 'abc', 'abd'), false)
  assert.equal(core.source_bundle_valid('app-1', false, 'app.wasm', 'abc', 'abc'), false)
  assert.equal(core.source_bundle_valid('app-1', true, 'notes.txt', 'abc', 'abc'), false)

  assert.equal(core.source_reload_status('app-1', true, 'app.wasm', 'abc', 'abc'), '')
  assert.equal(core.source_reload_status('../outside', true, 'app.wasm', 'abc', 'abc'), 'Missing Swift source build.')
  assert.equal(core.source_reload_status('app-1', false, 'app.wasm', 'abc', 'abc'), 'Missing Swift source build.')
  assert.equal(core.source_reload_status('app-1', true, 'notes.txt', 'abc', 'abc'), 'Invalid Swift bundle entry.')
  assert.equal(core.source_reload_status('app-1', true, 'app.wasm', 'abc', 'abd'), 'Swift build changed. Reload Web Sim.')
})

test('SwiftSource web modules delegate pure helpers to the generated Blood core', () => {
  assert.match(canvasSource, /from '\.\.\/runtime\/wasm\/web-swiftsource-core\.mjs'/)
  for (const name of [
    'color_css', 'font_css', 'tracking_css', 'grayscale_css', 'icon_stroke',
    'text_split', 'pack_tokens', 'token_label', 'canvas_command_valid',
  ]) {
    assert.match(canvasSource, new RegExp('\\.' + name + '\\('), `swiftsource-canvas should call ${name}`)
  }
  assert.doesNotMatch(canvasSource, /oil\.(color_css|font_css|tracking_css|grayscale_css|icon_stroke|text_split|pack_tokens|new_label)\(/)

  assert.match(wasiSource, /from '\.\.\/runtime\/wasm\/web-swiftsource-core\.mjs'/)
  for (const name of [
    'wasi_argv_encode', 'wasi_env_encode', 'wasi_write_hooks', 'wasi_errno_success',
    'wasi_fd_is_preopen',
  ]) {
    assert.match(wasiSource, new RegExp('\\.' + name + '\\('), `swiftsource-wasi should call ${name}`)
  }
  for (const name of [
    'source_entry_error', 'source_resource_error', 'source_reload_required',
    'source_reload_error', 'source_build_error', 'bundle_path', 'bundle_asset_kind',
  ]) {
    assert.match(wasiSource, new RegExp('\\.' + name + '\\('), `swiftsource-wasi should call ${name}`)
  }
  assert.doesNotMatch(wasiSource, /oil\.(wasi_write_hooks|wasi_marks_dirty|valid_app_id|bundle_path|bundle_asset_kind)\(/)

  assert.match(swiftsourceSource, /from '\.\.\/runtime\/wasm\/web-swiftsource-core\.mjs'/)
  assert.match(swiftsourceSource, /\.source_build_error\(/)
})
