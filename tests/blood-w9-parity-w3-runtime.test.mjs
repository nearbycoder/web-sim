import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import tls from 'node:tls'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const PACKAGES = [
  'control-core',
  'auth-return-core',
  'platforms-core',
  'android-issuers',
  'android-sqlite-core',
  'android-runtime-core',
  'ios-activity-core',
  'ios-animation-core',
  'ios-changes-core',
  'ios-continuations-core',
  'ios-environment-core',
  'ios-location-core',
  'ios-numbers-core',
  'ios-pickers-core',
  'ios-sheets-core',
  'ios-storekit-core',
  'ios-hosted-core',
  'ios-oil-bridge',
  'ios-swiftui-bridge',
  'ios-uttype-bridge',
]

const encoder = new TextEncoder()

function listFiles(directory) {
  const files = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...listFiles(path))
    else files.push(path)
  }
  return files
}

function packRanges(ranges) {
  const bytes = new Uint8Array(ranges.length * 16)
  const view = new DataView(bytes.buffer)
  ranges.forEach(([start, end], index) => {
    view.setBigUint64(index * 16, BigInt(start), true)
    view.setBigUint64(index * 16 + 8, BigInt(end), true)
  })
  return bytes
}

function packRecords(records) {
  const bytes = new Uint8Array(records.length * 16)
  const view = new DataView(bytes.buffer)
  records.forEach(([size, mask], index) => {
    view.setBigUint64(index * 16, BigInt(size), true)
    view.setBigUint64(index * 16 + 8, BigInt(mask), true)
  })
  return bytes
}

// Package-specific state mutations used to prove two instances never share
// workspace or persisted engine state.
const STATE_PROBES = {
  'android-sqlite-core': {
    mutate(api) {
      assert.equal(api.cursor_reset(), 0)
      assert.equal(api.cursor_set_columns(3), 0)
      assert.equal(api.cursor_add_row(3), 1)
      assert.equal(api.cursor_put_int(0, 1, 1234), true)
      assert.equal(api.cursor_put_text(0, 2, 'hi'), true)
    },
    read(api) {
      return {
        rows: api.cursor_rows(),
        columns: api.cursor_columns(),
        cellInt: api.cursor_cell_int(0, 1),
        cellText: api.cursor_cell_text(0, 2),
        window: api.cursor_window_bytes(),
      }
    },
  },
  'ios-animation-core': {
    mutate(api) {
      api.interpolate_point(0, 0, 10, 20, 0.5)
    },
    read(api) {
      return Array.from(api.cells.slice(0, 4))
    },
  },
  'ios-changes-core': {
    mutate(api) {
      assert.equal(api.coalesce_ranges(packRanges([[0, 3], [2, 5], [8, 9]])), 2)
    },
    read(api) {
      return Array.from(api.cells.slice(0, 4))
    },
  },
  'ios-continuations-core': {
    mutate(api) {
      assert.equal(api.engine_reset(), true)
      assert.equal(api.continuation_open(11), true)
      assert.equal(api.continuation_resume(11), true)
      assert.equal(api.group_create(2, 0, 3), true)
    },
    read(api) {
      return {
        state: api.continuation_state(11),
        exists: api.continuation_exists(11),
        resumed: api.continuation_resume_count(),
        cancelled: api.continuation_cancel_count(),
        double: api.continuation_double_resume_count(),
        group: api.group_exists(2),
        groups: api.group_count(),
      }
    },
  },
  'ios-environment-core': {
    mutate(api) {
      const written = api.tuple_layout_records(
        packRecords([[1, 0], [16, 7], [4, 3]]),
        false,
      )
      assert.ok(written > 0)
    },
    read(api) {
      return Array.from(api.bytes.slice(0, 56))
    },
  },
  'ios-location-core': {
    mutate(api) {
      assert.ok(api.parse_inline_markdown('Hello **world** [link](https://example.test/a)') > 0)
    },
    read(api) {
      return {
        runs: api.markdown_run_count(),
        link: api.markdown_link_found(),
        style: api.markdown_run_style(1),
        start: api.markdown_run_start(1),
        end: api.markdown_run_end(1),
      }
    },
  },
  'ios-numbers-core': {
    mutate(api) {
      assert.equal(api.copy_bounded_slice(Uint8Array.of(9, 8, 7, 6), 1, 3), 3)
    },
    read(api) {
      return Array.from(api.bytes.slice(0, 4))
    },
  },
  'ios-sheets-core': {
    mutate(api) {
      api.sheet_begin_geometry(
        393000, 852000, 0, 0, 59000, 34000,
        0, 0, 10, false, 0, 12345, 24000,
      )
    },
    read(api) {
      return Array.from(api.cells.slice(0, 23))
    },
  },
  'ios-storekit-core': {
    mutate(api) {
      assert.equal(api.base64url_decode('aGVsbG8'), 5)
    },
    read(api) {
      return Array.from(api.bytes.slice(0, 5))
    },
  },
  'ios-oil-bridge': {
    mutate(api) {
      api.slots_reset()
      api.scalar_reset()
      api.string_pool_reset()
      const handle = api.slot_acquire(111)
      assert.ok(handle)
      assert.equal(api.slot_set(handle, 222), true)
      assert.equal(api.scalar_set(0, 42), true)
      api.string_pool_intern('alpha')
    },
    read(api) {
      return {
        slotTop: api.slot_top(),
        slotFree: api.slot_free_count(),
        scalarCount: api.scalar_count(),
        scalar0: api.scalar_get(0),
        poolCount: api.string_pool_count(),
        poolBytes: api.string_pool_bytes(),
      }
    },
  },
}

// Deterministic exports sampled on both instances to verify cross-instance
// parity for every package, including stateless packages.
const PARITY_SAMPLES = {
  'control-core': api => [
    api.chrome_path_folders('/usr/bin:/bin', false, false, false),
    api.chrome_absolute_paths('/a\0\0rel\0/b', false),
    api.path_is_absolute('/a', false),
    api.accepts_command('POST', '/command'),
    api.is_batch_command('batch'),
    api.uses_session('tap'),
    api.inherit_session(false, true, true),
    api.next_session('open', 'old', '', 'new'),
    api.clamp_u64(5, 10, 20),
    api.command_timeout(0, 1000, 0, 0),
    api.mock_id(7),
    api.authorize(true, 1, 'Bearer secret', 'Bearer secret'),
    api.auth_error_json(),
    api.error_json('bad'),
  ],
  'auth-return-core': api => {
    const url = 'https://example.test/cb?code=fixture%2Bok&state=attempt-1&error=denied#state=hash-state'
    return [
      api.parse_url(url),
      api.param_value(url, 'code'),
      api.param_count(url, 'state'),
      api.param_values(url, 'state'),
      api.auth_state(url),
      api.auth_code(url),
      api.auth_error(url),
      api.extract_fields(url),
      api.clean_return_link(`  ${url}  `),
      api.can_open_url('https://example.test/', true, 'sample'),
    ]
  },
  'platforms-core': api => [
    api.engine_class('IPA'),
    api.engine_class('Unity'),
    api.platform_mask('Unity', true, true),
    api.supported_platforms(3),
    api.platform_allowed(3, 'android'),
    api.validate_platform('Unity', true, false, 'ios'),
    api.normalize_os('ios'),
    api.default_model(1),
    api.store_root('ios'),
    api.manifest_file(),
    api.compare_ids('a', 'b'),
  ],
  'android-issuers': api => [
    api.base64_encode('hello'),
    api.sha256_hex('abc'),
    api.der_valid(''),
    api.android_target(encoder.encode('HTTPS://Example.COM:443/a/../b'), new Uint8Array()),
    api.browser_target(encoder.encode('https://example.com/a b')),
    api.browser_intent(encoder.encode('https://example.invalid/page'), new Uint8Array(4)),
  ],
  'android-sqlite-core': api => [
    api.sql_limit(3),
    api.sql_has_nul('SELECT 1'),
    api.classify_statement('SELECT * FROM main."Users"'),
    api.statement_table('INSERT INTO main.notes VALUES(1)'),
    api.normalize_identifier('  "Main"  '),
    api.bind_parameter_count('SELECT ?, ?2, ?'),
    api.column_operation('android_type'),
    api.control_operation('serialize_chunk'),
    api.error_class(25),
    api.error_message(25, ''),
  ],
  'android-runtime-core': api => [
    api.density_from_dpi(420),
    api.dp_to_px(16, 420),
    api.px_to_dp(112, 420),
    api.reference_width(2448, 420),
    api.reference_height(1848, 420),
    api.display_profile(2448, 1848, 420),
    api.wm_commands(2448, 1848, 420),
    api.orientation_name(1),
    api.screen_layout_for(1000, 500),
    api.package_state_name(2),
    api.activity_state_name(3),
    api.back_stack_limit(),
    api.intent_flags_mask(),
  ],
  'ios-activity-core': api => [
    api.classify_activity_item('NSString', 'hello'),
    api.classify_activity_items(JSON.stringify([{ kind: 'NSString', value: 'a' }])),
    api.normalize_excluded_activity_types(JSON.stringify([' A ', 'a', '', 'B'])),
    api.filter_excluded_activity_types(JSON.stringify(['Print', 'Mail', 'Mail']), JSON.stringify(['mail'])),
    api.normalize_share_payload(JSON.stringify({ value: 'Example', link: false })),
    api.format_share_presentation(JSON.stringify({ value: 'Example', link: false })),
    api.order_alert_actions(JSON.stringify([
      { role: 'cancel', title: 'Cancel' },
      { role: 'default', title: 'Save' },
      { role: 'destructive', title: 'Delete' },
    ])),
    api.format_alert_presentation(JSON.stringify({
      kind: 'dialog', title: 'T', message: 'M',
      elements: [{ role: 'cancel', title: 'Cancel' }, { role: 'destructive', title: 'Delete' }],
    })),
  ],
  'ios-animation-core': api => [
    api.cubic_bezier(0.5, 0.42, 0, 1, 1),
    api.ease(3, 0.25),
    api.linear(0.25),
    api.ease_in(0.5),
    api.ease_out(0.5),
    api.ease_in_out(0.5),
    api.spring_response(1, 0.5, 0.5, 0.01, 1),
    api.spring_duration(1, 0.5, 0.5, 0.01),
    api.interpolate_number(0, 10, 0.25),
    api.lerp(0, 10, 0.25),
    api.parse_color_rgba('rebeccapurple'),
  ],
  'ios-changes-core': api => [
    api.coalesce_range_count(packRanges([[0, 3], [2, 5], [8, 9]])),
    api.range_total_count(packRanges([[0, 3], [2, 5], [8, 9]])),
    api.range_contains(packRanges([[0, 3], [2, 5]]), 4),
    api.diff_distance(packRanges([[1, 0], [2, 0], [3, 0]]), packRanges([[1, 0], [4, 0], [3, 0]])),
    api.lower_bound(packRanges([[1, 0], [2, 0], [3, 0]]), 3),
    api.is_sorted(packRanges([[1, 0], [2, 0], [3, 0]])),
    api.is_strictly_sorted(packRanges([[1, 0], [2, 0], [2, 0]])),
  ],
  'ios-continuations-core': api => [
    api.engine_version(),
    api.workspace_cells(),
    api.continuation_capacity(),
    api.group_capacity(),
    api.child_capacity(),
    api.completion_sequence(),
  ],
  'ios-environment-core': api => [
    api.environment_spelling_kind('Sb'),
    api.environment_is_boolean('Sb'),
    api.environment_getter_kind('_$s7SwiftUI17EnvironmentValuesV23supportsMultipleWindowsSbvg'),
    api.dynamic_type_code(1.05),
    api.dynamic_type_name(3),
    api.scene_phase_name(2),
    api.layout_direction_name(1),
    api.tuple_size(packRecords([[1, 0], [16, 7], [4, 3]])),
    api.tuple_alignment(packRecords([[1, 0], [16, 7], [4, 3]])),
    api.tuple_base_key('SS4name_SS4agetSg', true),
  ],
  'ios-location-core': api => [
    api.earth_radius_meters(),
    api.valid_latitude(45),
    api.clamp_latitude(120),
    api.wrap_longitude(370),
    api.haversine_meters(0, 0, 0, 1),
    api.bearing_degrees(0, 0, 1, 1),
    api.normalize_course(370),
    api.heading_difference(350, 10),
    api.circular_region_contains(0, 0, 1000, 0, 0),
    api.passes_speed_filter(10, 5, 20),
    api.link_origin_offset(),
  ],
  'ios-numbers-core': api => [
    api.is_finite(1.5),
    api.double_bits(1.5),
    api.double_from_bits(0x3ff8000000000000n),
    api.clamp_f64(3, 0, 1),
    api.round_decimal(1.2349, 2, 6),
    api.format_fixed(1.234, 2),
    api.format_grouped(1234567, 3, 44),
    api.parse_f64_decimal(' -1.25e2 '),
    api.read_u16_le(Uint8Array.of(0x12, 0x34), 0),
    api.zigzag_decode(api.zigzag_encode(-2)),
    api.cstring_length(encoder.encode('abc\0def'), 0),
  ],
  'ios-pickers-core': api => [
    api.selection_limit(3),
    api.selection_multiple(1),
    api.picker_count_ok(2, 3),
    api.thumbnail_target(200, 100, 192),
    api.picker_class_kind('UIDocumentPickerViewController'),
    api.default_accept(0),
    api.normalize_uti('  public.png '),
    api.normalize_extension(' ..PNG '),
    api.normalize_mime(' IMAGE/PNG ; charset=utf-8'),
    api.extension_uti('png'),
    api.mime_uti('image/png'),
    api.uti_conforms('public.png', 'public.image'),
    api.accept_matches('public.png', 'image/png', 'image/*'),
    api.representation_plan('public.image\npublic.png\n', 'public.png'),
    api.representation_index('public.image\npublic.png\n', 'public.png'),
  ],
  'ios-sheets-core': api => [
    api.sheet_medium_height(852000),
    api.sheet_ideal_height(852000, false),
    api.sheet_room(852000, 59000),
    api.sheet_span(393000, 0, 0),
    api.sheet_width(393000, false, false, false, 0),
    api.sheet_padding(349999),
    api.sheet_padding(350000),
    api.sheet_tool_height(),
    api.resolve_sheet_detent(0, -500, true, false),
    api.sheet_release_name(2),
    api.sheet_drag_action(0, 72000, true, true, false),
    api.rubber_band(120, 852),
    api.rubber_band_fixed(120000, 852000, 550),
    api.split_proportional(1000, 36),
    api.navigation_column_width(1000, 3, 2, 2),
    api.split_width_usable(800, false),
  ],
  'ios-storekit-core': api => [
    api.product_identifier_valid('com.example.pro'),
    api.default_product_title('com.example.pro'),
    api.format_price(999, 'USD'),
    api.format_price_cents(-1250),
    api.product_summary_json('com.example.pro', 'Pro', 999, 'USD'),
    api.transaction_status_name(1),
    api.format_price(500, 'JPY'),
    api.base64url_encode('hello'),
    api.jws_compact_valid('a.e30.c2ln'),
    api.url_encode_component('a b'),
    api.scope_normalize(' email  name email '),
    api.nonce_strong('nonce-1234567890'),
    api.auth_error_code('sample://app/callback?error=denied'),
  ],
  'ios-hosted-core': api => [
    api.is_finite(1.5),
    api.finite_or_zero(Number.NaN),
    api.clamp_finite(3, 0, 1),
    api.float_bits(1),
    api.block_size_valid(64),
    api.class_role_mask('UIView'),
    api.permission_next(0, 1),
    api.permission_name(2),
    api.status_next(1, 1),
    api.status_name(3),
    api.notification_next(0, 1),
    api.notification_badge_value(120),
    api.biometric_kind('FaceID'),
    api.keychain_class_valid(1),
  ],
  'ios-oil-bridge': api => [
    api.full_word(0x89abcdef, 0x01234567),
    api.low_word(0x0123456789abcdefn),
    api.high_word(0x0123456789abcdefn),
    api.double_bits(1.5),
    api.bits_double(0x3ff8000000000000n),
    api.pack_handle(17, 9),
    api.ref_handle(0, 0, 0, 1),
    api.tagged_encode(6, 0x123456789abcdef0n),
    api.tagged_tag(0x623456789abcdef0n),
    api.workspace_size(),
    api.slot_capacity(),
    api.pool_capacity_limit(),
  ],
  'ios-swiftui-bridge': api => [
    api.normalize_view_kind('  BUTTON '),
    api.normalize_modifier_name('foregroundColor'),
    api.modifier_flags('padding'),
    api.resolve_modifier_value('opacity', 2, 10, 10),
    api.resolve_color('rebeccapurple'),
    api.color_opacity('#ff0000', 0.5),
    api.edge_insets_uniform(1),
    api.resolve_edge_insets(1, -2, 3, 4),
    api.parse_edge_insets('1, 2, 3'),
    api.resolve_frame(393, 852, 0, 0, 44, 44, 320, 600),
    api.frame_origin(300, 100, 1),
    api.structural_hash_hex('hello'),
    api.view_identity('Row', 'item', 7),
    api.accessibility_role('secure_text_field'),
    api.accessibility_label('button', ' Save ', ' Save changes ', 'save'),
    api.accessibility_traits('button', 2),
  ],
  'ios-uttype-bridge': api => [
    api.uttype_normalize_identifier('  public.png \t'),
    api.uttype_normalize_extension(' ..PNG '),
    api.uttype_normalize_mime(' IMAGE/PNG ; charset=utf-8'),
    api.uttype_conforms('public.png', 'public.image'),
    api.uttype_resolve_extension('png', ''),
    api.uttype_is_builtin('public.png'),
    api.cookie_canonical_domain(' .Example.Test '),
    api.cookie_domain_match('a.example.test', '.example.test'),
    api.cookie_path_match('/app/x', '/app'),
    api.cookie_default_path('/app/current'),
    api.cookie_secure_url('https://example.test/'),
    api.cookie_same_site(' Lax '),
    api.cookie_enabled('YES'),
    api.cookie_expiry_seconds(0),
    api.cookie_compare('/app', 100, 3, '/app', 100, 3),
  ],
}

for (const pkg of PACKAGES) {
  test(`${pkg}: zero-host contract, two isolated instances, and cross-instance parity`, async () => {
    const pkgDir = resolve(root, 'blood', pkg)
    const abiPath = resolve(pkgDir, 'abi.json')
    const srcDir = resolve(pkgDir, 'src')
    const generatedPath = resolve(root, 'runtime/wasm', `${pkg}.mjs`)

    assert.ok(existsSync(abiPath), `${pkg}: abi.json missing`)
    assert.ok(existsSync(srcDir), `${pkg}: src directory missing`)
    assert.ok(existsSync(generatedPath), `${pkg}: generated Wasm module missing`)

    const abi = JSON.parse(readFileSync(abiPath, 'utf8'))
    assert.equal(abi.name, pkg)
    assert.deepEqual(abi.imports, [], `${pkg}: ABI must declare zero host imports`)
    assert.ok(Array.isArray(abi.exports) && abi.exports.length > 0, `${pkg}: no exports declared`)

    const sourceFiles = listFiles(srcDir)
    assert.ok(sourceFiles.length > 0, `${pkg}: src is empty`)
    const cFiles = sourceFiles.filter(file => /\.(?:c|cpp)$/i.test(file))
    assert.equal(cFiles.length, 0, `${pkg}: C/C++ source files found: ${cFiles.join(', ')}`)
    let unsafeUses = 0
    for (const file of sourceFiles) {
      const source = readFileSync(file, 'utf8')
      unsafeUses += (source.match(/std\.Unsafe/g) ?? []).length
    }
    assert.equal(unsafeUses, 0, `${pkg}: src contains ${unsafeUses} std.Unsafe uses`)

    const generated = readFileSync(generatedPath, 'utf8')
    assert.match(generated, new RegExp(`^// Generated from blood/${pkg}/`))
    const factory = (await import(pathToFileURL(generatedPath).href)).default
    assert.equal(typeof factory, 'function', `${pkg}: runtime module lacks default factory`)

    const a = factory({})
    const b = factory({})
    assert.notEqual(a, b)

    for (const [label, api] of [['a', a], ['b', b]]) {
      assert.equal(api.blood, true, `${pkg}: instance ${label}.blood is not true`)
      assert.ok(api.raw && typeof api.raw === 'object', `${pkg}: instance ${label} raw missing`)
      assert.ok(api.raw.memory instanceof WebAssembly.Memory, `${pkg}: instance ${label} memory missing`)
      for (const spec of abi.exports) {
        assert.equal(
          typeof api[spec.name],
          'function',
          `${pkg}: instance ${label} missing export ${spec.name}`,
        )
      }
    }

    assert.notEqual(a.raw.memory, b.raw.memory, `${pkg}: instances share WebAssembly.Memory`)
    assert.notEqual(a.raw.memory.buffer, b.raw.memory.buffer, `${pkg}: instances share memory buffer`)

    if (abi.ws && abi.ws.count > 0) {
      const workspaceBytes = abi.ws.kind === 'cells' ? abi.ws.count * 8 : abi.ws.count
      for (const [label, api] of [['a', a], ['b', b]]) {
        assert.ok(api.bytes instanceof Uint8Array, `${pkg}: instance ${label} bytes view missing`)
        assert.ok(api.cells instanceof BigUint64Array, `${pkg}: instance ${label} cells view missing`)
        assert.equal(api.bytes.byteLength, workspaceBytes, `${pkg}: instance ${label} workspace size`)
        assert.equal(api.cells.length, workspaceBytes / 8, `${pkg}: instance ${label} cells size`)
      }
      assert.notEqual(a.bytes.buffer, b.bytes.buffer, `${pkg}: instances share workspace buffer`)
      assert.notEqual(a.cells, b.cells)
      assert.equal(a.bytes.buffer, a.raw.memory.buffer)
      assert.equal(b.bytes.buffer, b.raw.memory.buffer)

      const bWorkspaceBefore = b.bytes.slice()
      for (let i = 0; i < a.bytes.length; i++) a.bytes[i] = (i * 131 + 17) & 0xff
      assert.equal(a.bytes[0], 17)
      assert.deepEqual(b.bytes, bWorkspaceBefore, `${pkg}: workspace mutation leaked from a to b`)
    } else {
      assert.equal(a.bytes, undefined)
      assert.equal(a.cells, undefined)
      assert.equal(b.bytes, undefined)
      assert.equal(b.cells, undefined)
    }

    const stateProbe = STATE_PROBES[pkg]
    if (stateProbe) {
      const sa = factory({})
      const sb = factory({})
      const baselineB = stateProbe.read(sb)
      const bBefore = sb.bytes.slice()
      stateProbe.mutate(sa)
      assert.deepEqual(
        stateProbe.read(sb),
        baselineB,
        `${pkg}: engine state leaked from a to b`,
      )
      assert.deepEqual(sb.bytes, bBefore, `${pkg}: workspace state leaked from a to b`)
      const stateA = stateProbe.read(sa)
      stateProbe.mutate(sb)
      assert.deepEqual(stateProbe.read(sa), stateA, `${pkg}: state changed when mutating b`)
      assert.deepEqual(stateProbe.read(sb), stateA, `${pkg}: a and b state diverged`)
    }

    const sample = PARITY_SAMPLES[pkg]
    assert.equal(typeof sample, 'function', `${pkg}: missing parity sample`)
    const pa = factory({})
    const pb = factory({})
    assert.deepEqual(sample(pa), sample(pb), `${pkg}: instances a and b returned different results`)
    assert.deepEqual(sample(pa), sample(pa), `${pkg}: repeated calls on instance a diverged`)
  })
}

// Deterministic probes for every live runtime adapter wired to a Wave 3
// Blood wasm engine. Each function is invoked twice and must match.
const sqliteAdapterProbe = async () => {
  const { androidSQLite } = await import(pathToFileURL(resolve(root, 'runtime/android/sqlite.mjs')).href)
  const bytes = new Uint8Array(512 * 1024)
  const text = new Uint16Array(bytes.buffer)
  let length = 0
  const task = androidSQLite(() => ({
    bytes,
    sqlite_progress: () => 0,
    allocate_utf16(n) { length = n; return 1 },
    utf16_start: () => 65536,
  }))
  try {
    const host = task.imports
    assert.equal(host.sqlite_open(1, 0, 0, 262144, 256, 128), 0)
    const control = (op, a = 0, b = 0) => host.sqlite_control(1, op, a, b)
    const putSql = sql => {
      for (let i = 0; i < sql.length; i++) text[i] = sql.charCodeAt(i)
      return host.sqlite_prepare(1, 0, sql.length)
    }
    const readText = () => String.fromCharCode(...text.subarray(32768, 32768 + length))
    const columnText = (op, limit = 1024) => {
      const ref = host.sqlite_column(1, 0, op, 0, limit)
      return ref ? readText() : ''
    }
    const out = {}
    assert.equal(putSql('CREATE TABLE "Users"(id INTEGER PRIMARY KEY, name TEXT)'), 0)
    out.ddlKind = host.sqlite_column(1, 0, 'statement_kind', 0, 0)
    out.ddlTable = columnText('statement_table')
    out.ddlStep = control('step')
    assert.equal(control('finish', 8, 1), 0)
    assert.equal(putSql('SELECT * FROM main."Users"'), 0)
    out.selectKind = host.sqlite_column(1, 0, 'statement_kind', 0, 0)
    out.selectTable = columnText('statement_table')
    assert.equal(control('finish', 8, 1), 0)
    assert.equal(putSql('SELECT 1, 1.5, \'x\', x\'00\', NULL'), 0)
    assert.equal(control('step'), 100)
    out.types = Array.from({ length: 5 }, (_, i) => host.sqlite_column(1, i, 'type', 0, 0))
    out.androidTypes = Array.from({ length: 5 }, (_, i) => host.sqlite_column(1, i, 'android_type', 0, 0))
    assert.equal(control('finish', 8, 1), 0)
    return out
  } finally {
    task.close()
  }
}

const ADAPTER_PROBES = {
  'runtime/control.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/control.mjs')).href)
    const chrome = m.chromePaths('linux', { PATH: '/bin::.:/bin' }, '/home/test')
    return { chrome, exports: Object.keys(m).sort() }
  },
  'runtime/auth-return.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/auth-return.mjs')).href)
    const callback = { scheme: 'sample', host: 'app', path: '/callback' }
    const start = new URL('https://login.example/authorize')
    start.search = new URLSearchParams({
      response_type: 'code',
      redirect_uri: 'sample://app/callback',
      state: 'attempt-1',
      code_challenge: 'fixture',
    })
    const url = 'https://example.test/cb?code=fixture%2Bok&state=attempt-1&error=denied#state=hash-state'
    return {
      expectation: m.authExpectation(start, callback),
      returnAddress: m.returnAddress({ redirect: 'https://example.test/cb', callback }),
      clean: m.cleanReturnLink(`  ${url}  `),
      read: m.readAuthReturn({
        redirect: 'https://example.test/cb', state: 'attempt-1', client: 'sample', callback,
      }, url),
      matches: m.matchesAuthCallback({
        redirect: 'https://example.test/cb', state: 'attempt-1', client: 'sample', callback,
      }, url),
      canOpen: m.canOpen('https://example.test/x', true, callback),
    }
  },
  'runtime/install.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/install.mjs')).href)
    return {
      iosRoot: m.iosRoot,
      androidRoot: m.androidRoot,
      types: [
        typeof m.installBuild, typeof m.installedBuilds, typeof m.webBuilds,
        typeof m.refreshInstalledIcons,
      ],
    }
  },
  'runtime/platforms.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/platforms.mjs')).href)
    return {
      masks: [
        m.platformMask({ engine: 'Unity' }),
        m.platformMask({ engine: 'Unity', platforms: ['android'] }),
      ],
      supported: [
        m.supportedPlatforms({ engine: 'IPA' }),
        m.supportedPlatforms({ engine: 'Compose', platforms: ['ios'] }),
      ],
      defaultDevice: m.defaultDeviceId({ engine: 'IPA' }),
      supports: [
        m.supportsPlatform({ engine: 'Unity' }, 'android'),
        m.supportsPlatform({ engine: 'IPA' }, 'android'),
      ],
      preferred: m.preferredDevice(
        { engine: 'Unity' },
        { id: 'pixel-7', os: 'android' },
        { getItem: () => null },
      ),
    }
  },
  'runtime/android/browser.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/android/browser.mjs')).href)
    const route = { scheme: 'sample', host: 'callback', path: '/result', activity: 'Probe$Receive' }
    const target = 'sample://callback/result'
    const authRequest = 'https://example.invalid/start?' + new URLSearchParams({
      redirect_uri: target,
      client_id: 'sample',
      response_type: 'code',
      state: 'test-state',
      code_challenge: 'a'.repeat(43),
      code_challenge_method: 'S256',
    })
    const denial = target + '?state=test-state&error=access_denied'
    const external = m.browserIntent('https://example.invalid/page')
    const pending = m.browserIntent(authRequest, [route])
    return {
      external: external?.request,
      request: pending?.request,
      accepted: pending?.accept(denial),
      rejected: pending?.accept(denial.replace('test-state', 'stale')) ?? null,
    }
  },
  'runtime/android/issuers.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/android/issuers.mjs')).href)
    const bundled = [...tls.rootCertificates]
    const list = m.publicIssuers()
    return {
      count: list?.length,
      frozen: Object.isFrozen(list),
      reversed: m.publicIssuers([...bundled].reverse())?.length,
      empty: m.publicIssuers([]) ?? null,
      mismatched: m.publicIssuers([...bundled, 'custom']) ?? null,
    }
  },
  'runtime/android/sqlite.mjs': sqliteAdapterProbe,
  'runtime/android.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/android.mjs')).href)
    return [
      m.referenceDisplay({ px: 2448, py: 1848, dpi: 420 }),
      m.referenceDisplay({ px: 1848, py: 2448, dpi: 420 }),
    ]
  },
  'runtime/ios/activity.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/activity.mjs')).href)
    return {
      item: m.classifyActivityItem('NSURL', ''),
      items: m.classifyActivityItems([{ kind: 'NSString', value: 'a' }]),
      excluded: m.normalizeExcludedActivityTypes([' A ', 'a', '', 'B']),
      filtered: m.filterExcludedActivityTypes(['Print', 'Mail', 'Mail'], ['mail']),
    }
  },
  'runtime/ios/alerts.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/alerts.mjs')).href)
    const cancel = { kind: 'button', role: 'cancel', text: 'Cancel', action: 3 }
    const save = { kind: 'button', role: 'default', text: 'Save', action: 2 }
    const remove = { kind: 'button', role: 'destructive', text: 'Delete', action: 1 }
    return {
      share: m.normalizeSharePayload({ share: 'Example' }),
      sharePresentation: m.formatSharePresentation({ share: 'Example' }),
      ordered: m.orderAlertActions([cancel, save, remove]),
      preferred: m.validatePreferredAction([save, cancel], 0),
      refused: m.validatePreferredAction([save, cancel], 1),
      alert: m.formatAlertPresentation({
        kind: 'dialog', title: 'T', message: 'M', elements: [cancel, remove],
      }),
    }
  },
  'runtime/ios/animation.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/animation.mjs')).href)
    const matrix = m.composeAffine({ sx: 2, sy: 3, rot: 0.5, tx: 10, ty: 20 })
    return { matrix, decomposed: m.decomposeAffine(matrix), identity: m.composeAffine({}) }
  },
  'runtime/ios/changes.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/changes.mjs')).href)
    return {
      coalesced: m.coalesceRanges([[0, 3], [2, 5], [8, 9]]),
      total: m.rangeTotalCount([[0, 3], [2, 5], [8, 9]]),
      diff: m.diffSequences([1, 2, 3], [1, 4, 3]),
      distance: m.diffDistance([1, 2, 3], [1, 4, 3]),
      union: m.indexSetUnion([0, 3], [5, 7]),
      sorted: m.sortValues([3, 1, 2]),
      moved: m.moveCollection(4, [1], 2),
    }
  },
  'runtime/ios/collections.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/collections.mjs')).href)
    return {
      coalesced: m.coalesceRanges([[1, 2], [2, 4]]),
      inserted: m.indexSetInsert([0, 3], 4),
      desc: m.sortValuesDesc([3, 1, 2]),
      stable: m.stableOrderIndicesDesc([5, 1, 5]),
      moved: m.moveValues([1, 2, 3, 4], [0, 2], 3),
    }
  },
  'runtime/ios/continuations.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/continuations.mjs')).href)
    const guest = Object.create(m.Continuations.prototype)
    guest._continuationIds = new WeakMap()
    guest._continuationPending = new Map()
    guest._continuationDone = new WeakSet()
    guest._continuationSerial = 1
    const core = guest.continuationCore()
    return {
      exports: Object.keys(m).sort(),
      methods: Object.getOwnPropertyNames(m.Continuations.prototype).sort(),
      version: core.engine_version(),
      state: guest.continuationState({}),
    }
  },
  'runtime/ios/task-groups.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/task-groups.mjs')).href)
    const guest = Object.create(m.TaskGroups.prototype)
    guest.taskGroups = new Map()
    guest._taskGroupIds = new WeakMap()
    guest._taskChildIds = new WeakMap()
    guest._taskGroupChildren = new Map()
    guest._knownTaskGroups = new Set()
    guest._taskGroupSerial = 1
    guest._taskChildSerial = 1
    const core = guest.taskGroupsCore()
    guest.syncTaskGroups()
    return {
      exports: Object.keys(m).sort(),
      methods: Object.getOwnPropertyNames(m.TaskGroups.prototype).sort(),
      version: core.engine_version(),
      groups: core.group_count(),
      ready: guest.groupReady({ group: { children: [] }, mode: 1 }),
    }
  },
  'runtime/ios/environment.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/environment.mjs')).href)
    const guest = Object.create(m.Environment.prototype)
    return {
      exports: Object.keys(m).sort(),
      methods: Object.getOwnPropertyNames(m.Environment.prototype).sort(),
      scalarKey: typeof guest.scalarKey,
      captureEnvironment: typeof guest.captureEnvironment,
    }
  },
  'runtime/ios/tuples.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/tuples.mjs')).href)
    const records = [{ size: 1, mask: 0 }, { size: 16, mask: 7 }, { size: 4, mask: 3 }]
    return {
      base: m.tupleBaseKey('SS4name_SS4agetSg', true),
      classLayout: m.tupleLayout(records, true),
      structLayout: m.tupleLayout(records),
      numericLayout: m.tupleLayout([1, 16, 4]),
    }
  },
  'runtime/ios/inline-content.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/inline-content.mjs')).href)
    return {
      markdown: m.parseInlineMarkdown('**bold** *em* ~~gone~~ `code`'),
      link: m.parseInlineLink('x [Apple](https://apple.com) y'),
      links: m.parseInlineLinks('x [Apple](https://apple.com) y [**B**](u)'),
      tokens: m.parseInlineTokens('[**A**](u)'),
      origin: m.linkOrigin('https://Example.COM/path?q=1'),
    }
  },
  'runtime/ios/location.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/location.mjs')).href)
    return {
      radius: m.earthRadiusMeters(),
      valid: [m.isValidLatitude(45), m.isValidLongitude(180), m.isValidCoordinate(0, 0)],
      clamped: m.clampCoordinate(120, 370),
      wrapped: m.wrapLongitude(370),
      distance: m.haversineMeters(0, 0, 0, 1),
      bearing: m.bearingDegrees(0, 0, 1, 1),
      course: m.normalizeCourse(370),
      heading: m.headingDifference(350, 10),
      region: m.circularRegionContains(0, 0, 1000, 0, 0),
      deliver: m.shouldDeliverLocation(0, 0, 0.01, 0, { distanceFilter: 100 }),
    }
  },
  'runtime/ios/numbers.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/numbers.mjs')).href)
    return {
      rounded: m.roundDecimal(1.2349, 2, 6),
      fixed: m.formatFixed(1.234, 2),
      ordinal: m.formatOrdinal(21),
      grouped: m.formatGrouped(1234567),
      hex: m.formatHex(255, true),
      scientific: m.formatScientific(1234.5, 2),
      parsed: m.parseNumberText(' -1.25e2 '),
      invalid: m.parseNumberText('1e'),
    }
  },
  'runtime/ios/readers.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/readers.mjs')).href)
    const data = new Uint8Array([0x12, 0x34, 0x78, 0x56, 0x00, 0x9a, 0xbc])
    return {
      bounds: m.inBounds(data, 0, data.length),
      remaining: m.remainingBytes(data, 2),
      end: m.sliceEnd(data, 2, 3),
      bounded: Array.from(m.boundedSlice(data, 1, 3)),
      tooLong: m.boundedSlice(data, 4, 5),
      u16le: m.readU16LE(data, 0),
      u32le: m.readU32LE(data, 1),
      cstring: m.cstringLength(data, 0),
      varint: m.readVarintU64(Uint8Array.of(0xac, 0x02), 0),
      zigzag: [m.zigzagEncode(-2), m.zigzagDecode(3)],
    }
  },
  'runtime/ios/photosui.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/photosui.mjs')).href)
    const images = { kind: 'images' }
    const video = { kind: 'slomoVideos' }
    const negate = subfilter => ({ kind: 'not', subfilter })
    const any = (...subfilters) => ({ kind: 'any', subfilters })
    return {
      filter: m.filterToAccept(any(video, '.raw', images, video, '.raw')),
      negated: m.filterToAccept(negate(images)),
      matches: m.pickerAcceptMatches('public.png', 'image/png', 'image/*'),
      classes: [m.pickerClassKind('UIDocumentPickerViewController'), m.pickerClassKind('UIDatePicker')],
      hostNames: [...m.photosUIHostNames].sort(),
    }
  },
  'runtime/ios/pickers.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/pickers.mjs')).href)
    const picker = Object.create(m.Pickers.prototype)
    picker.objects = new Map([[9, {
      name: 'UIImage',
      value: { width: 64, height: 64, thumbnail: 'data:image/png;base64,fixture' },
    }]])
    return {
      exports: Object.keys(m).sort(),
      methods: Object.getOwnPropertyNames(m.Pickers.prototype).sort(),
      thumbnail: picker.pickerThumbnail(9, 192),
    }
  },
  'runtime/ios/sheets.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/sheets.mjs')).href)
    const args = [393000, 852000, 0, 0, 59000, 34000, 0, 0, 10, false, 0, 12345, 24000]
    return {
      geometry: m.sheetGeometry(...args),
      detent: [m.resolveSheetDetent(0, -500, true, false), m.resolveSheetDetent(72, 0, false, false)],
      release: [m.sheetReleaseCode(0, -500, true, false), m.sheetReleaseName(2)],
      rubber: [m.rubberBand(120, 852), m.rubberBandFixed(120000, 852000, 550)],
      drag: m.sheetDragAction(0, 72000, true, true, false),
      lift: m.sheetKeyboardLift(398880, 240000, 393000, 852000, 0, 0, 59000, 34000, 10, false),
    }
  },
  'runtime/ios/split.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/split.mjs')).href)
    return {
      proportional: m.splitProportional(1000, 36),
      navigationWidth: m.navigationWidth(1000, 3, 2, 2),
      acceptsInline: m.acceptsInline(3, [1, 2], 800, 0),
      count: m.splitColumnCount(3, [1, 2], 800, 0),
      sizeClass: m.splitSizeClass(800),
      mask: m.splitVisibilityMask(true, 0, 0, 3, 2),
      collapsed: m.splitCollapsed(true, 1, 0, 3),
      active: m.splitActiveColumn(true, 1, 0, 3, 2),
      widths: [
        m.splitPrimaryWidth(1000),
        m.splitSupplementaryWidth(1000),
        m.splitSecondaryWidth(1000, 360, 340),
        m.splitWidthUsable(800, false),
      ],
    }
  },
  'runtime/ios/auth.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/auth.mjs')).href)
    return {
      scope: [
        m.authScopeValid('openid profile'),
        m.normalizeAuthScope(' email  name email '),
        m.siwaScopeValid('name email'),
      ],
      callback: m.formatAuthCallbackUrl('myapp', 'app', '/callback'),
      nonce: [m.authNonceValid('nonce-1234567890'), m.authNonceStrong('nonce-1234567890')],
      bearer: [m.bearerTokenValid('abc.def'), m.formatBearerToken('abc.def')],
      response: m.validAuthResponse('sample://app/callback?code=abc&state=attempt-1', 'attempt-1'),
      error: m.authErrorCode('sample://app/callback?error=denied'),
      decoded: Buffer.from(m.decodeBase64Url('aGVsbG8')).toString('utf8'),
    }
  },
  'runtime/ios/storekit.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/storekit.mjs')).href)
    const header = '{"alg":"ES256","kid":"KEY123","typ":"JWT"}'
    const payload = '{"iss":"APPSTORE","transactionId":"20000001","exp":2000}'
    const signature = 'signature-bytes'
    const token = m.composeJws(header, payload, signature)
    return {
      product: m.storeKitProductSummary({
        productIdentifier: 'com.example.pro',
        localizedTitle: 'Pro',
        priceMinorUnits: 999,
        currency: 'USD',
      }),
      price: m.formatProductPrice(999, 'USD'),
      transaction: m.formatStoreKitTransaction({
        transactionIdentifier: 'sim-tx-1',
        productIdentifier: 'com.example.pro',
        status: 1,
        quantity: 2,
      }),
      token,
      valid: m.validJwsCompact(token),
      decoded: Buffer.from(m.decodeJwsSignature(token)).toString('utf8'),
      entitlement: m.isEntitlementActive({
        productIdentifier: 'com.example.pro', status: 1, expiresAt: 2000,
      }, 1000),
    }
  },
  'runtime/ios/hosted.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/hosted.mjs')).href)
    const values = [Number.NaN, -2.5]
    const registers = []
    let doubleValue
    const fakeGuest = {
      objName: () => 'UIView',
      double: (_index, value) => { doubleValue = value },
      reg: (name, value) => registers.push([name, value]),
    }
    const host = m.hostedHost(fakeGuest, value => value, i => values[i])
    return {
      receivers: ['UITapGestureRecognizer', 'UIWindow', 'NSString'].map(m.hostedReceiver),
      viewClass: host.view_class(0),
      finite: host.return_double_ref(0),
      floatReturn: host.return_float_ref(1),
      doubleValue,
      registers,
    }
  },
  'runtime/ios/services.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/services.mjs')).href)
    const stream = {
      chunks: [encoder.encode('one\r\ntwo\nthree')],
      offset: 0,
      lineBytes: null,
    }
    const service = m.serviceHost({}, value => value, () => stream)
    return {
      lines: [
        service.stream_take_line(0, false),
        service.stream_take_line(0, false),
        service.stream_take_line(0, false),
        service.stream_take_line(0, true),
      ],
      lineBytes: stream.lineBytes,
      methods: [typeof m.retainGuestBlock, typeof m.invokeGuestBlock, typeof m.serviceHost],
    }
  },
  'runtime/ios/oil.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/oil.mjs')).href)
    const scope = m.recordScope()
    const mark = scope.host.scope_mark()
    const id = scope.pin({ id: 7 })
    const field = scope.host.get_ref(id, 'id')
    const value = scope.refs[field]
    scope.host.scope_release(mark)
    return {
      words: [
        m.fullWord(0x89abcdef, 0x01234567),
        m.doubleBits(1),
        m.doubleBits(-0),
        m.doubleBits(Number.NaN),
        m.doubleBits(Infinity),
        m.doubleBits(undefined),
      ],
      scope: [mark, id, field, value, scope.refs.length],
    }
  },
  'runtime/oil-refs.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/oil-refs.mjs')).href)
    const refs = m.oilRefs()
    const pinned = [
      refs.pin(undefined),
      refs.pin(null),
      refs.pin(false),
      refs.pin('ok'),
    ]
    const value = refs.value(i => refs.access.prop(i, 'title'), { title: 'x' })
    const preserved = m.oilRefs({ preserveNull: true })
    return {
      refs: refs.refs.length,
      pinned,
      value,
      after: refs.refs.length,
      preserveNull: [preserved.pin(null), preserved.pin(undefined)],
      invocation: refs.call((a, b) => refs.refs[a] + refs.refs[b], 'a', 'b'),
    }
  },
  'runtime/ios/swiftui.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/swiftui.mjs')).href)
    const swift = Object.create(m.SwiftUI.prototype)
    return {
      exports: Object.keys(m).sort(),
      identity: swift.viewIdentity('  Row ', ' item ', 7),
      identityHash: swift.viewIdentityHash('Row', 'item', 7),
      structuralHash: swift.structuralHash('hello'),
      node: swift.normalizeViewNode(' Button ', ' Retry ', ' go '),
      color: [swift.resolveColorCSS('rebeccapurple'), swift.resolveColorCSS('#ff0000', 0.5)],
      modifier: swift.resolveModifierDescriptor('opacity', false, 2, 10, 10),
      frame: swift.resolveFrameGeometry(393, 852, 120, 480, 44, 44, 320, 600),
      insets: swift.resolveInsets(1, -2, 3, 4),
      role: swift.accessibilityRole('secure_text_field'),
    }
  },
  'runtime/ios/views.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/views.mjs')).href)
    const view = Object.create(m.Views.prototype)
    return {
      exports: Object.keys(m).sort(),
      color: view.resolveColorValue('rebeccapurple'),
      kind: view.normalizeViewKind('secure_text_field'),
      node: view.normalizeViewNode(' Button ', ' Retry ', ' go '),
      identity: view.structuralIdentity('  Row ', ' item ', 7),
      hash: view.structuralHash('hello'),
      modifierName: view.modifierName('foregroundColor'),
      modifierFlags: view.modifierFlags('foregroundColor'),
      modifierValue: view.resolveModifierValue('opacity', 2, 10, 10),
      descriptor: view.modifierDescriptor('opacity', false, 2, 10, 10),
      opacity: view.colorOpacity('#ff0000', 0.5),
      insets: [view.resolveEdgeInsets(1, -2, 3, 4), view.parseEdgeInsets('1, 2, 3')],
      insetRect: view.insetRect(10, 20, 100, 50, 5, 10, 5, 20),
      frame: view.resolveFrame(393, 852, 0, 0, 44, 44, 320, 600),
      origin: view.frameOrigin(300, 100, 1),
      access: [
        view.accessibilityRole('secure_text_field'),
        view.accessibilityLabel('button', ' Save ', ' Save changes ', 'save'),
        view.accessibilityTraits('button', true, false, false),
        view.accessibilityIsElement('button', false, true),
        view.accessibilityOrder('group'),
        view.accessibilityToken('button', ' Retry ', '', 'retry', false),
      ],
    }
  },
  'runtime/ios/cookies.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/cookies.mjs')).href)
    const now = 1800000000000
    const base = {
      key: 'a', value: '1', domain: 'example.test', path: '/',
      creation: new Date(now - 1000),
    }
    return {
      domain: [
        m.cookieCanonicalDomain(' .Example.Test '),
        m.cookieDomainMatch('a.example.test', '.example.test'),
        m.cookieDomainMatch('badexample.test', 'example.test'),
      ],
      path: [
        m.cookiePathMatch('/app/x', '/app'),
        m.cookiePathMatch('/application', '/app'),
        m.cookieDefaultPath('/app/current'),
      ],
      secure: [m.cookieSecureURL('https://example.test/'), m.cookieSecureURL('http://example.test/')],
      sameSite: [m.normalizeCookieSameSite(' Lax '), m.normalizeCookieSameSite('other')],
      flags: [m.cookieFlagEnabled('YES'), m.cookieFlagEnabled('no')],
      expiry: [
        m.cookieExpirySeconds(0),
        m.cookieCreatedSince(1800000000000, 1800000000 - 978307200),
        m.cookieExpired({ ...base, maxAge: 60, lastAccessed: new Date(now) }, now),
        m.cookieExpired({ ...base, maxAge: 60, lastAccessed: new Date(now - 61000) }, now),
        m.cookieExpired({ ...base, expires: new Date(now + 1000) }, now),
      ],
      compare: m.compareCookies(
        { path: '/app', creation: new Date(100), creationIndex: 1 },
        { path: '/app', creation: new Date(100), creationIndex: 2 },
      ),
    }
  },
  'runtime/ios/uttype.mjs': async () => {
    const m = await import(pathToFileURL(resolve(root, 'runtime/ios/uttype.mjs')).href)
    const png = m.resolveUTType({ filenameExtension: 'PNG' })
    const json = m.resolveUTType({ mimeType: 'application/json; charset=utf-8' })
    const dyn = m.resolveUTType({ ext: '..É📷' })
    return {
      png: png?.identifier,
      json: json?.identifier,
      trimmed: m.resolveUTType(' public.png ')?.identifier,
      proto: m.resolveUTType('__proto__'),
      dynamic: dyn?.identifier,
      conforms: [
        m.uttypeConforms('public.png', 'public.image'),
        m.uttypeConforms('dyn.opaque', 'public.item'),
        m.uttypeConforms(dyn, 'public.data'),
      ],
      classFlag: m.isUTTypeClass('UTType'),
      catalogSize: Object.keys(m.UTTYPE_CATALOG).length,
    }
  },
}

const discoveredAdapters = (() => {
  const runtimeDir = resolve(root, 'runtime')
  const found = new Set()
  const patterns = PACKAGES.map(pkg => ({
    pkg,
    pattern: new RegExp(`from ['"](?:\\./|\\.\\./)+wasm/${pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.mjs['"]`),
  }))
  for (const file of listFiles(runtimeDir)) {
    if (!file.endsWith('.mjs') || file.includes(`${join('runtime', 'wasm')}`)) continue
    const source = readFileSync(file, 'utf8')
    if (patterns.some(({ pattern }) => pattern.test(source))) {
      found.add(file.slice(root.length + 1).replaceAll('\\', '/'))
    }
  }
  return [...found].sort()
})()

test('adapter inventory covers every live wired runtime adapter for the 20 packages', () => {
  assert.deepEqual(
    discoveredAdapters,
    Object.keys(ADAPTER_PROBES).sort(),
    'A runtime adapter wired to a Wave 3 Wasm engine is missing from ADAPTER_PROBES',
  )
  assert.equal(PACKAGES.length, 20)
  assert.equal(new Set(PACKAGES).size, 20)
})

for (const [relativePath, probe] of Object.entries(ADAPTER_PROBES)) {
  test(`${relativePath}: imports cleanly and responds identically across repeated calls`, async () => {
    const file = resolve(root, relativePath)
    assert.ok(existsSync(file), `${relativePath}: missing`)
    const module = await import(pathToFileURL(file).href)
    assert.ok(module && Object.keys(module).length > 0, `${relativePath}: module has no exports`)
    const first = await probe(module)
    const second = await probe(module)
    assert.deepEqual(second, first, `${relativePath}: repeated calls diverged`)
  })
}
