# Blood DEX Foundation — Shard Guide

This package is the core of the Android DEX VM, translated from
`oil/dex/00-memory.oil`, `00-paging.oil`, `01-strings.oil`, `02-reader.oil`,
`02-linker.oil`, `03-types.oil`, `04-objects.oil`, `05-code.oil` and
`06-numbers.oil`. The remaining `oil/dex/` files are translated by parallel
shards into sibling `blood/dex/src/*.blood` files.

## 1. Files, namespace and imports

- **Blood has no `mod` / `use` / `super::` imports.** Every file in this
  package starts with:

  ```blood
  namespace dex
  ```

- All files in the same package and namespace share their top-level symbols.
  Sibling files can call every function and constant by its bare name. Do not
  create `mod` declarations, module files or import statements.
- `src/lib.blood` is **not** a module list. It holds the shared constants owned
  by downstream subsystems plus temporary cross-shard stubs. Every core module
  is a normal `src/*.blood` file in `namespace dex`.
- The core files are:

  | File | Oil source | Contents |
  |---|---|---|
  | `src/host.blood` | `extern` declarations | All 74 `Host` imports (fixed by ABI) |
  | `src/mem.blood` | `00-memory.oil`, `00-paging.oil` | Layout constants, cell/packed helpers, DEX byte/page access, `check`/`charge` |
  | `src/strings.blood` | `01-strings.oil` | String heap, UTF-16 spans, MUTF-8, interning helpers |
  | `src/reader.blood` | `02-reader.oil` | DEX header/tables/class reader, `read_dex` export |
  | `src/linker.blood` | `02-linker.oil` | Multi-DEX class path, linker tables, `plan_dex`/`reserve_dex`/`link_dex` |
  | `src/types.blood` | `03-types.oil` | Framework type kinds, inheritance, methods/fields, encoded values |
  | `src/objects.blood` | `04-objects.oil` | Object heap, properties, instance fields, arrays |
  | `src/code.blood` | `05-code.oil` | Code verification marks, frames, registers, calls, returns |
  | `src/numbers.blood` | `06-numbers.oil` | f32 bit ops, comparison, arithmetic, shifts, errors |
  | `src/lib.blood` | cross-shard shared | 282 owner constants + 70 temporary stubs |

## 2. Workspace layout and ABI

- `blood/dex/abi.json` declares `ws = { "kind": "bytes", "count": 134217728 }`
  (128 MiB). `bloodModule` allocates this workspace and passes it to every
  stateful export. `dex.bytes` is a `Uint8Array(134217728)`; `dex.cells` is a
  `BigUint64Array` view of the same buffer (16,777,216 u64 cells).
- **Cell indexing vs byte addressing** (same as Oil):
  - `cell(ws, index)` / `save(mut ws, index, value)` address **u64 cell index**
    at byte offset `index * 8`.
  - `packed_get(ws, at)` / `packed_set(mut ws, at, v)` / `packed_word(ws, at)`
    address a **byte offset** directly in the workspace.
  - Strings use packed spans `(length << 32) | byte_offset`,
    `STRING = 8589934592` (`2 << 32`), `OBJECT = 4294967296` (`1 << 32`).
- `image_start_value()` is `IMAGE = 33554432` (32 MiB byte offset).
  `image_limit_value()` is `16777208` (16 MiB `- 8`).
  `LINK = IMAGE / 8 = 4194304` cell index; direct multi-DEX images start at
  `IMAGE + LINK_BYTES = 41943040`. Paged images use `DEX_CACHE` at
  `(IMAGE + DEX_SPLIT + 8) / 8` cells.
- **Never call `@export` roots internally** (`image_start()`, `image_limit()`,
  `read_dex`, `plan_dex`, ...). Use `IMAGE`, `image_start_value()`,
  `image_limit_value()` or plain helpers instead.
- `abi.json` has **74 host imports** (all `env.*` from `runtime/wasm/dex.mjs`)
  and **126 function exports**; the 127th Wasm export is the implicit
  `memory` export. Every export except `image_start` and `image_limit` has
  `"ws": true`.

## 3. Translation conventions (Oil → Blood)

1. **Workspace first parameter.** Every stateful/runtime function takes
   `mut ws: [u8]` as its first parameter, even if the Oil version had no ws
   parameter. Call it with `mut ws` at every call site. Pure low-level readers
   (`cell`, `get`, `packed_get`, `packed_word`, `packed_u32`, `read_u64`,
   `read_u32`) take `ws: [u8]` instead. Pure math/constant helpers
   (`sat_add`, `sat_sub`, `wrap_*`, `min`, `max`, `bit`, `extend`, `negative`,
   `magnitude`, `less`, `string_index`, `text_ceiling`, `group_type`,
   `array_header`, `byte_cells`, `code_mark`) take no workspace.
2. **Host capability.** Use `Host.<op>(...)` for the 74 imports from
   `src/host.blood`. Any function that calls `Host.*` or any helper that
   `needs { Host }` must declare `needs { Host }`. Nearly all reader/linker/
   types/objects/code/strings functions need `Host` because `check`/`charge`/
   `bytes_at`/`dword` do.
3. **Oil mapping cheatsheet:**

   | Oil | Blood |
   |---|---|
   | `fn f(...) -> unit` | omit `-> ...` (Blood has no `unit` type name) |
   | `let mut x` | `let x` (bindings are mutable) |
   | `for i in range(n)` | `for i in 0..n` |
   | `fold i in range(n) with acc = init { ... }` | `let acc = init; for i in 0..n { acc = ... }` |
   | `len(x)` | `x.len()` |
   | `bytes` parameter | `[u8]` slice (byte string literal `b"..."`) |
   | `cell(i)` | `cell(ws, i)` |
   | `save(i,v)` / `put_cell(i,v)` | `save(mut ws, i, v)` / `put_cell(mut ws, i, v)` |
   | `get(b,i)` / `put(b,i,v)` / `bump(i,n)` | `get(ws, b, i)` / `put(mut ws, b, i, v)` / `bump(mut ws, i, n)` |
   | `packed_get(at)` / `packed_word(at)` | `packed_get(ws, at)` / `packed_word(ws, at)` |
   | `packed_set(at,v)` / `packed_copy(d,s,n)` | `packed_set(mut ws, at, v)` / `packed_copy(mut ws, d, s, n)` |
   | `byte_or(data,i,fb)` | `byte_or(data, i, fb)` (`fb: u64`, write `0u64`) |
   | `word(v)` / `extend(v,s)` | `word(v)` (`needs Host`) / `extend(v, s)` |
   | `min`/`max`/`bit`/`negative`/`magnitude`/`less` | same signatures in `mem.blood` |
   | `check(cond,msg,detail)` | `check(cond, b"...", detail)` (`needs Host`) |
   | `charge(n)` | `charge(mut ws, n)` (`needs Host`) |
   | `stop(msg,detail)` / `failure(msg,detail)` | `stop(b"...", detail)` / `failure(b"...", detail)` |
   | `unsupported(kind,owner,name)` | `unsupported(kind, owner, name)` |
   | `@overflow(wrap)` arithmetic | use `wrap_add`/`wrap_sub`/`wrap_mul` or put `@overflow(wrap)` on the helper |
4. **Literals and bit ops.** Suffix numeric literals with `u64` (e.g. `4u64`,
   `WORD`, `0u64`). Use `wrap_add`/`wrap_sub`/`wrap_mul` for Oil `wrap_*`
   calls. No `static` globals; keep mutable state in workspace cells or locals.
5. **Exports.** Add `@export("name")` to a `pub fn` with the exact ABI shape:
   `pub fn name(mut ws: [u8], ...) needs { Host }` for stateful exports.
   `abi.json` `params` do **not** include `ws`; `"ws": true` adds it in
   `blood-host.mjs`. `bytes` params become `[u8]`. Return `unit` exports omit
   the return type. No DEX export returns bytes (all are `u64`, `bool`, or
   void). Do not add new host imports or change existing signatures.
6. **Borrow-checker idiom.** Do not nest a mutating helper that borrows
   `mut ws` inside another call that already borrows `ws`, e.g.
   `packed_word(ws, image_address(mut ws, at))` is rejected. Split it:

   ```blood
   let addr = image_address(mut ws, at)
   let word = packed_word(ws, addr)
   ```

## 4. Host imports (`src/host.blood`)

Declared once as `pub extern service Host { ... }` with exactly the 74 ABI
imports. Call as `Host.failure(msg, detail)`, `Host.dex_page(offset, dest, n)`,
`Host.float_extra(op, x, y)`, etc. `bytes` parameters are typed `[u8]`.
Do not declare another `extern service Host` in shard files.

- `fn failure(a0: [u8], a1: u64) = "failure"`
- `fn unsupported(a0: [u8], a1: u64, a2: u64) = "unsupported"`
- `fn dex_page(a0: u64, a1: u64, a2: u64) = "dex_page"`
- `fn float_extra(a0: u64, a1: u64, a2: u64) -> u64 = "float_extra"`
- `fn resource_text(a0: u64) -> u64 = "resource_text"`
- `fn host_clipboard_changed(a0: u64) = "host_clipboard_changed"`
- `fn monotonic_ms() -> u64 = "monotonic_ms"`
- `fn resource_xml(a0: u64, a1: u64) -> bool = "resource_xml"`
- `fn bitmap_resource(a0: u64, a1: u64, a2: u64) -> u64 = "bitmap_resource"`
- `fn font_resource(a0: u64, a1: u64, a2: u64, a3: u64) -> u64 = "font_resource"`
- `fn select_resources(a0: u64, a1: bool) -> bool = "select_resources"`
- `fn raster_io(a0: u64, a1: u64, a2: u64, a3: u64, a4: u64, a5: u64, a6: u64) = "raster_io"`
- `fn segment_units(a0: u64, a1: u64, a2: u64) = "segment_units"`
- `fn font_metric(a0: u64, a1: bool, a2: u64, a3: u64) -> u64 = "font_metric"`
- `fn measure_paint(a0: u64, a1: u64, a2: bool, a3: u64) -> u64 = "measure_paint"`
- `fn measure_text(a0: u64, a1: u64, a2: bool, a3: bool, a4: u64) -> u64 = "measure_text"`
- `fn draw_box(a0: u64, a1: u64, a2: u64, a3: u64, a4: u64, a5: u64) = "draw_box"`
- `fn draw_text(a0: u64, a1: u64, a2: u64, a3: u64, a4: u64, a5: bool, a6: bool, a7: u64, a8: u64, a9: u64) = "draw_text"`
- `fn draw_control(a0: u64, a1: u64, a2: u64, a3: u64, a4: u64, a5: u64, a6: bool) = "draw_control"`
- `fn view_feedback(a0: bool, a1: u64) -> bool = "view_feedback"`
- `fn webkit_cookie(a0: u64, a1: u64, a2: u64) -> u64 = "webkit_cookie"`
- `fn webview_load(a0: u64, a1: u64, a2: u64, a3: u64, a4: u64) -> bool = "webview_load"`
- `fn webview_eval(a0: u64, a1: u64, a2: u64) -> bool = "webview_eval"`
- `fn webview_js_iface(a0: u64, a1: bool, a2: u64) = "webview_js_iface"`
- `fn accessibility_node(a0: u64, a1: u64, a2: u64, a3: u64, a4: u64, a5: u64, a6: u64, a7: u64, a8: bool, a9: u64) = "accessibility_node"`
- `fn request_key(a0: u64, a1: u64, a2: u64, a3: u64, a4: u64, a5: u64) = "request_key"`
- `fn request_digest(a0: u64, a1: u64, a2: u64, a3: u64, a4: u64) -> u64 = "request_digest"`
- `fn request_certificate(a0: u64, a1: u64, a2: u64) = "request_certificate"`
- `fn sqlite_open(a0: u64, a1: u64, a2: u64, a3: u64, a4: u64, a5: u64) -> u64 = "sqlite_open"`
- `fn sqlite_prepare(a0: u64, a1: u64, a2: u64) -> u64 = "sqlite_prepare"`
- `fn sqlite_bind(a0: u64, a1: u64, a2: u64, a3: u64, a4: u64) -> u64 = "sqlite_bind"`
- `fn sqlite_column(a0: u64, a1: u64, a2: [u8], a3: u64, a4: u64) -> u64 = "sqlite_column"`
- `fn sqlite_control(a0: u64, a1: [u8], a2: u64, a3: u64) -> u64 = "sqlite_control"`
- `fn double_extra(a0: u64, a1: u64, a2: u64, a3: u64, a4: u64) -> u64 = "double_extra"`
- `fn class_resource(a0: u64) -> u64 = "class_resource"`
- `fn asset_file(a0: u64) -> u64 = "asset_file"`
- `fn asset_list(a0: u64, a1: u64) -> u64 = "asset_list"`
- `fn decode_raster(a0: u64, a1: u64, a2: u64, a3: u64, a4: u64, a5: u64) -> u64 = "decode_raster"`
- `fn cache_resize(a0: u64, a1: u64) -> bool = "cache_resize"`
- `fn cache_read(a0: u64, a1: u64, a2: u64, a3: u64) = "cache_read"`
- `fn cache_write(a0: u64, a1: u64, a2: u64, a3: u64) = "cache_write"`
- `fn keystore_entry(a0: u64, a1: u64) -> u64 = "keystore_entry"`
- `fn keystore_init(a0: u64, a1: u64, a2: u64) -> u64 = "keystore_init"`
- `fn keystore_gcm(a0: u64, a1: u64, a2: u64, a3: u64, a4: u64, a5: u64) -> u64 = "keystore_gcm"`
- `fn unicode_compare(a0: u64, a1: u64, a2: u64) -> u64 = "unicode_compare"`
- `fn picker_status(a0: u64, a1: [u8]) = "picker_status"`
- `fn picker_read(a0: u64, a1: u64, a2: u64) = "picker_read"`
- `fn offer_url(a0: u64) -> bool = "offer_url"`
- `fn ws_open(a0: u64, a1: u64, a2: u64) -> bool = "ws_open"`
- `fn ws_send(a0: u64, a1: u64, a2: u64, a3: u64) -> bool = "ws_send"`
- `fn ws_close(a0: u64, a1: u64, a2: u64, a3: bool) = "ws_close"`
- `fn media_vibrate(a0: u64, a1: u64) = "media_vibrate"`
- `fn media_audio(a0: u64, a1: u64, a2: u64, a3: u64, a4: u64) -> u64 = "media_audio"`
- `fn host_share(a0: u64, a1: u64, a2: u64) = "host_share"`
- `fn tz_offset_ms(a0: u64, a1: u64) -> u64 = "tz_offset_ms"`
- `fn request_https(a0: u64, a1: u64, a2: u64, a3: u64, a4: u64, a5: u64, a6: bool) = "request_https"`
- `fn cancel_https(a0: u64) = "cancel_https"`
- `fn https_url(a0: u64, a1: u64) -> u64 = "https_url"`
- `fn save_preferences(a0: u64, a1: u64) -> bool = "save_preferences"`
- `fn save_file(a0: u64, a1: u64, a2: u64) -> bool = "save_file"`
- `fn restore_file(a0: u64, a1: u64, a2: u64) = "restore_file"`
- `fn issuer_bytes(a0: u64, a1: u64) -> u64 = "issuer_bytes"`
- `fn prompt_permission(a0: u64, a1: [u8]) = "prompt_permission"`
- `fn publish_notification(a0: u64, a1: u64, a2: u64, a3: u64, a4: u64, a5: u64, a6: u64, a7: bool, a8: bool, a9: bool) -> bool = "publish_notification"`
- `fn cancel_notification(a0: bool, a1: u64, a2: u64) = "cancel_notification"`
- `fn unicode_transform(a0: u64, a1: u64) -> u64 = "unicode_transform"`
- `fn unicode_property(a0: u64) -> u64 = "unicode_property"`
- `fn wall_time_ms() -> u64 = "wall_time_ms"`
- `fn random_word() -> u64 = "random_word"`
- `fn resource_id(a0: u64, a1: u64) -> u64 = "resource_id"`
- `fn resource_component(a0: u64, a1: u64) -> u64 = "resource_component"`
- `fn canvas_op(a0: u64, a1: u64, a2: u64, a3: u64) = "canvas_op"`
- `fn refresh_rate() -> u64 = "refresh_rate"`
- `fn resource_value(a0: u64, a1: u64) -> u64 = "resource_value"`

## 5. Core module API

Signatures below are canonical. `needs { Host }` is shown where required.
Functions not listed are package-visible internal helpers (Blood sibling files
may still call them by bare name); open the module file for their signatures.


### `mem` (src/mem.blood)

```blood
pub fn sat_add(a: u64, b: u64) -> u64
pub fn sat_sub(a: u64, b: u64) -> u64
pub fn wrap_add(a: u64, b: u64) -> u64
pub fn wrap_sub(a: u64, b: u64) -> u64
pub fn wrap_mul(a: u64, b: u64) -> u64
pub fn min(a: u64, b: u64) -> u64
pub fn max(a: u64, b: u64) -> u64
pub fn bit(value: bool) -> u64
pub fn word(value: u64) -> u64 needs { Host }
pub fn extend(n: u64, sign_bit: u64) -> u64
pub fn negative(n: u64) -> bool
pub fn magnitude(n: u64) -> u64
pub fn less(a: u64, b: u64) -> bool
pub fn read_u64(ws: [u8], p: u64) -> u64
pub fn write_u64(mut ws: [u8], p: u64, value: u64)
pub fn read_u32(ws: [u8], p: u64) -> u64
pub fn write_u32(mut ws: [u8], p: u64, value: u64)
pub fn cell(ws: [u8], index: u64) -> u64
pub fn put_cell(mut ws: [u8], index: u64, value: u64) -> u64
pub fn save(mut ws: [u8], index: u64, value: u64)
pub fn get(ws: [u8], base: u64, index: u64) -> u64
pub fn put(mut ws: [u8], base: u64, index: u64, value: u64)
pub fn bump(mut ws: [u8], index: u64, n: u64)
pub fn packed_get(ws: [u8], at: u64) -> u64
pub fn packed_word(ws: [u8], at: u64) -> u64
pub fn packed_u32(ws: [u8], at: u64) -> u64
pub fn packed_set(mut ws: [u8], at: u64, value: u64) -> u64
pub fn packed_put_word(mut ws: [u8], at: u64, value: u64) -> u64
pub fn packed_copy(mut ws: [u8], dest: u64, start: u64, count: u64) -> u64
pub fn byte_or(data: [u8], index: u64, fallback: u64) -> u64
pub fn bytes_equal(a: [u8], b: [u8]) -> bool
pub fn failure(message: [u8], detail: u64) needs { Host }
pub fn unsupported(kind: [u8], owner: u64, name: u64) needs { Host }
pub fn stop(message: [u8], detail: u64) needs { Host }
pub fn check(condition: bool, message: [u8], detail: u64) needs { Host }
pub fn charge(mut ws: [u8], n: u64) needs { Host }
pub fn event_budget(mut ws: [u8]) needs { Host }
pub fn bytes_at(mut ws: [u8], offset: u64, count: u64) needs { Host }
pub fn octet(mut ws: [u8], offset: u64) -> u64 needs { Host }
pub fn half(mut ws: [u8], offset: u64) -> u64 needs { Host }
pub fn dword(mut ws: [u8], offset: u64) -> u64 needs { Host }
pub fn data_at(mut ws: [u8], offset: u64, count: u64, alignment: u64) needs { Host }
pub fn begin_cursor(mut ws: [u8], at: u64) needs { Host }
pub fn next_byte(mut ws: [u8]) -> u64 needs { Host }
pub fn uleb(mut ws: [u8]) -> u64 needs { Host }
pub fn physical_image_size(mut ws: [u8]) -> u64 needs { Host }
pub fn image_address(mut ws: [u8], offset: u64) -> u64 needs { Host }
pub fn image_start_value() -> u64
pub fn image_limit_value() -> u64
pub fn image_start() -> u64
pub fn image_limit() -> u64
```

### `strings` (src/strings.blood)

```blood
pub fn string_index(id: u64) -> u64
pub fn text_ceiling(count: u64) -> u64
pub fn next_text_ceiling(mut ws: [u8]) -> u64
pub fn string_slot(mut ws: [u8], ref: u64) -> u64 needs { Host }
pub fn span(mut ws: [u8], ref: u64) -> u64 needs { Host }
pub fn length(mut ws: [u8], ref: u64) -> u64 needs { Host }
pub fn address(mut ws: [u8], ref: u64) -> u64 needs { Host }
pub fn allocate_text(mut ws: [u8], count: u64) -> u64 needs { Host }
pub fn allocate_java_text(mut ws: [u8], count: u64) -> u64 needs { Host }
pub fn unit_at(mut ws: [u8], start: u64, i: u64) -> u64
pub fn write_unit(mut ws: [u8], start: u64, i: u64, c: u64)
pub fn decode_text(mut ws: [u8], offset: u64) needs { Host }
pub fn verify_text(mut ws: [u8], offset: u64) needs { Host }
pub fn literal(mut ws: [u8], id: u64) -> u64 needs { Host }
pub fn matches_at(mut ws: [u8], ref: u64, other: [u8], offset: u64) -> bool needs { Host }
pub fn matches(mut ws: [u8], ref: u64, other: [u8]) -> bool needs { Host }
pub fn equals(mut ws: [u8], a: u64, b: u64) -> bool needs { Host }
pub fn text(mut ws: [u8], value: [u8]) -> u64 needs { Host }
pub fn manifest_text(mut ws: [u8], value: [u8]) -> u64 needs { Host }
pub fn join(mut ws: [u8], a: u64, b: u64) -> u64 needs { Host }
pub fn decimal(mut ws: [u8], value: u64) -> u64 needs { Host }
pub fn long_decimal(mut ws: [u8], value: u64) -> u64 needs { Host }
pub fn unhandled(mut ws: [u8], kind: [u8], owner: u64, name: u64) needs { Host }
```

### `reader` (src/reader.blood)

```blood
pub fn validate_header(mut ws: [u8], offset: u64, size: u64, linked: bool) needs { Host }
pub fn read_map_sections(mut ws: [u8], base: u64, size: u64, file_idx: u64, linked: bool) needs { Host }
pub fn class_slot(mut ws: [u8], t: u64) -> u64 needs { Host }
pub fn method_slot(mut ws: [u8], m: u64) -> u64 needs { Host }
pub fn field_slot(mut ws: [u8], f: u64) -> u64 needs { Host }
pub fn descriptor(mut ws: [u8], t: u64) -> u64 needs { Host }
pub fn definition(mut ws: [u8], t: u64) -> u64 needs { Host }
pub fn superclass(mut ws: [u8], t: u64) -> u64 needs { Host }
pub fn field_at(mut ws: [u8], f: u64) -> u64 needs { Host }
pub fn method_at(mut ws: [u8], m: u64) -> u64 needs { Host }
pub fn method_name(mut ws: [u8], m: u64) -> u64 needs { Host }
pub fn method_type(mut ws: [u8], m: u64) -> u64 needs { Host }
pub fn method_proto(mut ws: [u8], m: u64) -> u64 needs { Host }
pub fn proto_at(mut ws: [u8], p: u64) -> u64 needs { Host }
pub fn parameters(mut ws: [u8], p: u64) -> u64 needs { Host }
pub fn count_types(mut ws: [u8], at: u64) -> u64 needs { Host }
pub fn type_at(mut ws: [u8], at: u64, i: u64) -> u64 needs { Host }
pub fn return_type(mut ws: [u8], p: u64) -> u64 needs { Host }
pub fn type_letter(mut ws: [u8], t: u64) -> u64 needs { Host }
pub fn type_second_letter(mut ws: [u8], t: u64) -> u64 needs { Host }
pub fn object_type(mut ws: [u8], t: u64) -> bool needs { Host }
pub fn wide_type(mut ws: [u8], t: u64) -> bool needs { Host }
pub fn result_kind(mut ws: [u8], p: u64) -> u64 needs { Host }
pub fn signature(mut ws: [u8], p: u64, sig: [u8]) -> bool needs { Host }
pub fn read_dex(mut ws: [u8], size: u64, launcher: [u8]) needs { Host }
```

### `linker` (src/linker.blood)

```blood
pub fn plan_dex(mut ws: [u8], total: u64, files: u64) -> u64 needs { Host }
pub fn reserve_dex(mut ws: [u8], size: u64) -> u64 needs { Host }
pub fn dex_file(mut ws: [u8], at: u64) -> u64 needs { Host }
pub fn referenced_data(mut ws: [u8], pos: u64) -> u64 needs { Host }
pub fn referenced_text(mut ws: [u8], position: u64, index: u64) -> u64 needs { Host }
pub fn referenced_type(mut ws: [u8], position: u64, id: u64) -> u64 needs { Host }
pub fn linked_type_named(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn referenced_member(mut ws: [u8], position: u64, id: u64, method: bool) -> u64 needs { Host }
pub fn referenced_proto(mut ws: [u8], position: u64, index: u64) -> u64 needs { Host }
pub fn linked_operand(mut ws: [u8], at: u64, op: u64, id: u64) -> u64 needs { Host }
pub fn link_declarations(mut ws: [u8], active: u64, def: u64) needs { Host }
pub fn link_dex(mut ws: [u8], launcher: [u8]) needs { Host }
pub fn link_sdk_methods(mut ws: [u8], t: u64) needs { Host }
```

### `types` (src/types.blood)

```blood
pub fn framework(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn platform(mut ws: [u8], t: u64) -> u64 needs { Host }
pub fn group_type(k: u64) -> bool
pub fn view_type(mut ws: [u8], k: u64) -> bool needs { Host }
pub fn text_type(mut ws: [u8], k: u64) -> bool needs { Host }
pub fn framework_is(mut ws: [u8], k: u64, target: u64) -> bool needs { Host }
pub fn inherits(mut ws: [u8], t: u64, target: u64) -> bool needs { Host }
pub fn named_method(mut ws: [u8], t: u64, name: [u8], sig: [u8], parents: bool) -> u64 needs { Host }
pub fn lookup_string_method(mut ws: [u8], start: u64, name: u64, sig: [u8]) -> u64 needs { Host }
pub fn virtual_method(mut ws: [u8], t: u64, m: u64) -> u64 needs { Host }
pub fn resolve_static(mut ws: [u8], id: u64) -> u64 needs { Host }
pub fn method_flags(mut ws: [u8], m: u64) -> u64 needs { Host }
pub fn reject_method(mut ws: [u8], m: u64) needs { Host }
pub fn encoded_value(mut ws: [u8], type: u64) -> u64 needs { Host }
pub fn initializer(mut ws: [u8], t: u64) -> u64 needs { Host }
pub fn resolve_field(mut ws: [u8], id: u64) -> u64 needs { Host }
```

### `objects` (src/objects.blood)

```blood
pub fn array_header(slot: u64) -> u64
pub fn object_slot(mut ws: [u8], ref: u64) -> u64 needs { Host }
pub fn prop(mut ws: [u8], ref: u64, key: u64) -> u64 needs { Host }
pub fn set(mut ws: [u8], ref: u64, key: u64, value: u64) needs { Host }
pub fn new_object(mut ws: [u8], kind: u64, t: u64) -> u64 needs { Host }
pub fn kind_of(mut ws: [u8], ref: u64) -> u64 needs { Host }
pub fn type_of(mut ws: [u8], ref: u64) -> u64 needs { Host }
pub fn assignable(mut ws: [u8], ref: u64, t: u64) -> bool needs { Host }
pub fn checked_value(mut ws: [u8], value: u64, t: u64) -> u64 needs { Host }
pub fn reserve(mut ws: [u8], count: u64) -> u64 needs { Host }
pub fn member_get(mut ws: [u8], ref: u64, key: u64, fallback: u64) -> u64 needs { Host }
pub fn member_set(mut ws: [u8], ref: u64, key: u64, value: u64) needs { Host }
pub fn layout_class(mut ws: [u8], t: u64) -> u64 needs { Host }
pub fn instance_get(mut ws: [u8], ref: u64, id: u64) -> u64 needs { Host }
pub fn instance_set(mut ws: [u8], ref: u64, id: u64, value: u64) needs { Host }
pub fn byte_cells(n: u64) -> u64
pub fn array_create(mut ws: [u8], t: u64, n: u64) -> u64 needs { Host }
pub fn array_size(mut ws: [u8], ref: u64) -> u64 needs { Host }
pub fn array_byte_address(mut ws: [u8], ref: u64, offset: u64, n: u64) -> u64 needs { Host }
pub fn array_entry(mut ws: [u8], ref: u64, i: u64) -> u64 needs { Host }
pub fn array_value(mut ws: [u8], ref: u64, i: u64) -> u64 needs { Host }
pub fn array_set_value(mut ws: [u8], ref: u64, i: u64, value: u64) needs { Host }
pub fn member_remove(mut ws: [u8], ref: u64, key: u64) needs { Host }
```

### `code` (src/code.blood)

```blood
pub fn code_mark(ws: [u8], index: u64) -> u64
pub fn mark_at(mut ws: [u8], f: u64, pc: u64) -> u64 needs { Host }
pub fn width_at(mut ws: [u8], f: u64, pc: u64) -> u64 needs { Host }
pub fn jump(mut ws: [u8], f: u64, pc: u64, delta: u64) needs { Host }
pub fn payload_at(mut ws: [u8], f: u64, pc: u64, delta: u64, tag: u64) -> u64 needs { Host }
pub fn reg_at(ws: [u8], f: u64, index: u64) -> u64 needs { Host }
pub fn reg(mut ws: [u8], f: u64, index: u64) -> u64 needs { Host }
pub fn write_reg(mut ws: [u8], f: u64, index: u64, value: u64) needs { Host }
pub fn arg(ws: [u8], index: u64) -> u64
pub fn frame_at(ws: [u8], depth: u64) -> u64
pub fn frame(ws: [u8]) -> u64
pub fn stack_words(ws: [u8]) -> u64
pub fn collect_args(mut ws: [u8], f: u64, ranged: bool, a: u64, registers: u64) -> u64 needs { Host }
pub fn check_arg_slot(mut ws: [u8], v: u64, k: u64, t: u64) needs { Host }
pub fn validate_call(mut ws: [u8], m: u64, shared: bool, n: u64) needs { Host }
pub fn enter_method(mut ws: [u8], m: u64, n: u64, shared: bool) needs { Host }
pub fn deliver(mut ws: [u8], m: u64, value: u64) needs { Host }
pub fn leave_method(mut ws: [u8], f: u64, op: u64, index: u64) needs { Host }
```

### `numbers` (src/numbers.blood)

```blood
pub fn f32_from_i32_bits(n: u64) -> u64
pub fn i32_trunc_sat_f32_bits(n: u64) -> u64
pub fn f32_add_bits(a: u64, b: u64) -> u64
pub fn f32_sub_bits(a: u64, b: u64) -> u64
pub fn f32_mul_bits(a: u64, b: u64) -> u64
pub fn f32_div_bits(a: u64, b: u64) -> u64
pub fn f32_trunc_bits(x: u64) -> u64
pub fn f32_ceil_bits(x: u64) -> u64
pub fn f32_floor_bits(x: u64) -> u64
pub fn f32_sqrt_bits(x: u64) -> u64
pub fn f32_eq_bits(a: u64, b: u64) -> bool
pub fn f32_ne_bits(a: u64, b: u64) -> bool
pub fn f32_lt_bits(a: u64, b: u64) -> bool
pub fn f32_le_bits(a: u64, b: u64) -> bool
pub fn f32_gt_bits(a: u64, b: u64) -> bool
pub fn f32_ge_bits(a: u64, b: u64) -> bool
pub fn f32_max_bits(a: u64, b: u64) -> u64
pub fn f32_min_bits(a: u64, b: u64) -> u64
pub fn as_float(n: u64) -> u64 needs { Host }
pub fn as_int(n: u64) -> u64 needs { Host }
pub fn float_product(a: u64, b: u64) -> u64 needs { Host }
pub fn float_ratio(a: u64, b: u64) -> u64 needs { Host }
pub fn rounded(x: u64) -> u64 needs { Host }
pub fn float_op(op: u64, x: u64, y: u64) -> u64 needs { Host }
pub fn compare(condition: u64, a: u64, b: u64) -> bool needs { Host }
pub fn arithmetic_error(mut ws: [u8]) -> u64 needs { Host }
pub fn binary(mut ws: [u8], op: u64, a: u64, b: u64) -> u64 needs { Host }
pub fn unary(op: u64, source: u64) -> u64 needs { Host }
pub fn literal_binary(mut ws: [u8], op: u64, value: u64, constant: u64) -> u64 needs { Host }
```

## 6. `src/lib.blood`: shared owner constants and temporary stubs

- `lib.blood` declares 282 constants copied verbatim from downstream Oil
  subsystems (UI kind ids, heap slots, error kinds, etc.) because the core
  `framework`/`objects`/`code`/`strings` tables reference them.
  **Do not redeclare these constants** in shard files; use the bare names.
  Additional constants needed by your shard go in your own `src/*.blood` file.
- `lib.blood` also contains 70 temporary stubs. Each stub has the exact
  workspace-first signature expected by the core and `needs { Host }`.
  When your shard translates the owning subsystem, **replace the stub body in
  `lib.blood`** with the real translation (prefer moving the body to your own
  file and deleting the matching stub from `lib.blood` if you coordinate the
  deletion). Do not create a second function with the same name in `namespace
  dex`: duplicate symbols fail `blood check`.
- Stub signatures currently in `lib.blood`:

```blood
pub fn access_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn animation_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn animator_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn biometric_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn bundle_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn classifier_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn dialog_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn extension_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn format_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn fragment_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn graphics_effect_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn invoke_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn keystore_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn lists_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn material_ui_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn motion_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn nio_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn random_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn reader_class(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn shader_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn sidecar_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn span_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn sqlite_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn webkit_kind(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn graphics_enum(mut ws: [u8], name: u64) -> bool needs { Host }
pub fn byte_stream(mut ws: [u8], k: u64) -> bool needs { Host }
pub fn checkable(mut ws: [u8], k: u64) -> bool needs { Host }
pub fn comparable_kind(mut ws: [u8], k: u64) -> bool needs { Host }
pub fn data_stream(mut ws: [u8], k: u64) -> bool needs { Host }
pub fn drawable_kind(mut ws: [u8], k: u64) -> bool needs { Host }
pub fn executor_pool(mut ws: [u8], k: u64) -> bool needs { Host }
pub fn file_stream(mut ws: [u8], k: u64) -> bool needs { Host }
pub fn is_random(mut ws: [u8], k: u64) -> bool needs { Host }
pub fn is_shader(mut ws: [u8], k: u64) -> bool needs { Host }
pub fn numeric(mut ws: [u8], k: u64) -> bool needs { Host }
pub fn params_assignable(mut ws: [u8], params: u64, t: u64) -> bool needs { Host }
pub fn reader_kind(mut ws: [u8], k: u64) -> bool needs { Host }
pub fn stream_kind(mut ws: [u8], k: u64) -> bool needs { Host }
pub fn temporal_value(mut ws: [u8], k: u64) -> bool needs { Host }
pub fn throwable(mut ws: [u8], k: u64) -> bool needs { Host }
pub fn animator_is(mut ws: [u8], k: u64, target: u64) -> bool needs { Host }
pub fn bundle_is(mut ws: [u8], k: u64, target: u64) -> bool needs { Host }
pub fn exception_parent(mut ws: [u8], k: u64, target: u64) -> bool needs { Host }
pub fn invoke_is(mut ws: [u8], k: u64, target: u64) -> bool needs { Host }
pub fn keystore_is(mut ws: [u8], k: u64, target: u64) -> bool needs { Host }
pub fn local_net_is(mut ws: [u8], k: u64, target: u64) -> bool needs { Host }
pub fn lock_assignable(mut ws: [u8], k: u64, target: u64) -> bool needs { Host }
pub fn proxy_implements(mut ws: [u8], k: u64, target: u64) -> bool needs { Host }
pub fn span_assignable(mut ws: [u8], k: u64, target: u64) -> bool needs { Host }
pub fn sqlite_is(mut ws: [u8], k: u64, target: u64) -> bool needs { Host }
pub fn x509_manager(mut ws: [u8], manager: u64) -> bool needs { Host }
pub fn array_element(mut ws: [u8], ref: u64) -> u64 needs { Host }
pub fn array_subtype(mut ws: [u8], source: u64, target: u64) -> bool needs { Host }
pub fn component_type(mut ws: [u8], t: u64) -> u64 needs { Host }
pub fn storage_kind(mut ws: [u8], c: u64) -> u64 needs { Host }
pub fn type_named(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn add_slots(mut ws: [u8], pool: u64, small: bool) needs { Host }
pub fn size_heap(mut ws: [u8], size: u64) needs { Host }
pub fn grouped_heap(mut ws: [u8]) -> bool needs { Host }
pub fn object_index(mut ws: [u8], ref: u64) -> u64 needs { Host }
pub fn hash_units(mut ws: [u8], name: u64) -> u64 needs { Host }
pub fn collect_if_needed(mut ws: [u8]) needs { Host }
pub fn start_worker_event(mut ws: [u8]) needs { Host }
pub fn standard_copy_option(mut ws: [u8], ref: u64) -> bool needs { Host }
pub fn verify_handlers(mut ws: [u8], f: u64) needs { Host }
pub fn raise(mut ws: [u8], exception: u64) needs { Host }
pub fn pop_change(mut ws: [u8]) needs { Host }
pub fn long_magnitude(n: u64) -> u64
pub fn pair(low: u64, high: u64) -> u64 needs { Host }
pub fn wide_reg(mut ws: [u8], f: u64, i: u64) -> u64 needs { Host }
```

- Higher-value stub bodies to replace first: `size_heap`, `object_index`,
  `grouped_heap`, `add_slots`, `hash_units`, `type_named`, `component_type`,
  `storage_kind`, `array_element`, `array_subtype`, `standard_copy_option`,
  `x509_manager`, `params_assignable`, `proxy_implements`, `verify_handlers`,
  `raise`, `pop_change`, `start_worker_event`, `collect_if_needed`, and the
  `*_kind`/`*_is`/`*_assignable` framework predicates used by `types.blood`.

## 7. Verification for every shard

From `blood/dex/`:

```sh
~/.blood/bin/blood check
~/.blood/bin/blood build dex --target wasm32-unknown-unknown --emit cdylib --release -o /tmp/opencode/dex-check.wasm
```

Do **not** run `node scripts/compile-blood.mjs dex` until all shards are
integrated: it would overwrite `runtime/wasm/dex.mjs`. Do not edit `oil/`,
`runtime/`, or any other package.
