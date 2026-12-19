# Local iOS execution

Web Sim runs supported ARM64 code from an unencrypted development IPA inside a browser worker. It requires a device executable with a plain ARM64 slice, `LC_MAIN` and supported chained fixups. Encrypted apps, simulator builds, ARM64e-only builds and legacy dyld loading are unsupported. The separate [Swift source path](swift-source.md) uses a WASI build.

## Install and launch

Run `npm run dev` and open [Web Sim](http://127.0.0.1:4173/). Drop an IPA of up to 128 MiB on the page or choose **+** beside **Apps**. To try a self-contained example, build the [UIKit Tally IPA](uikit.md). For a server installation, run the following commands with one tab connected. Use `--session ID` to select a tab when several are open.

```sh
node agent/cli.mjs install /absolute/path/to/Example.ipa --launch
node agent/cli.mjs wait --runtime ios --timeout 30000
node agent/cli.mjs inspect --json
node agent/cli.mjs screenshot /tmp/ios.png
```

The importer hashes the archive and complete executable, extracts supported assets and leaves the original files untouched. The [Oil Mach-O reader](../oil/macho) selects the slice and validates image regions. Linking writes to a separate guest memory image. Unicorn/Wasm runs the app's entry point and guest callbacks. [Oil modules](oil-device.md) and JavaScript adapters implement supported Swift, Objective-C and framework behavior. The browser paints the resulting scene and routes touch and keyboard input.

Choose an iPhone, iPhone Duo or iPad. Rotate with **O** or switch Duo panels with **U**. Layout and safe areas change in the running process. The SwiftUI bridge evaluates supported bodies, bindings, tasks, appearance handlers and navigation closures. [Sheets and pickers](ios-sheets.md) and [programmatic UIKit views](uikit.md) have separate coverage limits. Missing imports, unimplemented views and execution budgets can stop a screen even after launch. Check `status` and `events` for diagnostics.

## Callbacks and saved state

- **Networking.** Supported URLSession tasks consult registered guest URLProtocol handlers first. A data delegate can receive a response, choose a disposition and receive chunks followed by completion. Completion-handler requests and Swift `data(for:)` receive buffered data. Public network requests use the [local gateway](transport.md).
- **Sign-in.** A supported browser sign-in request opens a confirmation prompt. A matching return link or cancellation resumes the guest callback. Automatic return depends on provider registration, the simulator origin and browser storage partition. Follow the [sign-in instructions](transport.md#browser-sign-in-for-ios) and keep credentials and return links out of agent logs.
- **Notifications.** Simulated authorization and settings requests invoke guest completion blocks asynchronously. Authorized immediate local requests with a nil trigger can post a title, body, badge and supported user data. The guest receives completion or an error. Reusing an identifier replaces the delivered notice, and removal is scoped to that app. Scheduled triggers, APNs registration, real push tokens and automatic remote delegate delivery are unavailable. The agent's `push` command exercises the simulated inbox.
- **Reload.** Supported preferences, simulated keychain items, guest files and HTTP cookies can persist in [encrypted browser storage](storage.md) for the same tab profile, bundle and archive revision. Reopen that build on the same origin. Reload starts a new process and discards in-flight callbacks. A service can still expire a session.

```sh
node --test tests/local-notifications.test.mjs tests/auth-return.test.mjs tests/auth-channel.test.mjs
WEB_SIM_TEST_IPA=/path/to/Example.ipa WEB_SIM_MATRIX=1 node --test tests/runtime.test.mjs
```

The optional matrix check uses a supported SwiftUI IPA. It checks for view elements on each iOS model in both orientations and on both Duo panels. It verifies the original archive and executable bytes after execution. Pixel rendering still needs a browser check.

## Bundle data

The importer stores a separate read-only resource map alongside the decoded image catalog. Browser imports keep the executable and supported assets in IndexedDB. A CLI import places the resources behind the same local, same-origin endpoint as the image catalog. The app list omits data filenames and resource bytes. Reimport an older package to populate the resource map. Reimporting identical bytes preserves the build revision.

The supported main-bundle file types are JSON, GeoJSON, XML, CSV, plain text, Markdown, strings and stringsdict. The importer skips files over 4 MiB and limits these resources to 16 MiB total. It excludes hidden paths, nested apps, extensions, frameworks and signing folders. Data is read as bytes. No file is executed as browser code.

`Bundle.main` can resolve a resource by name and extension, including a subdirectory. Lookup tries the exact path, the language directory and then `Base.lproj`. A successful lookup returns a guest path under `/app/` or a corresponding file URL. `Data(contentsOf:)` reads that in-memory resource. Writes and deletes are rejected. The path never resolves on the host filesystem.

## Guest clipboard

Each running iOS app gets its own text pasteboard. A guest can read or replace its own text with `UIPasteboard.general.string`. The clipboard resets when that guest exits. It never reads or writes the computer's clipboard, preferences or app files.

The optional conversation tests below require a local development IPA with the matching offline demo protocol. No such app is bundled. In that demo, open the first conversation and tap **Copy code** or **Copy response**. Expand the activity summary, tap a step, copy its input or output and use **Done** or Back. The command shown in the sheet is a record of an earlier action. Viewing it does not execute a command on the host.

Long-press a message with a guest context menu or a selectable code block and choose **Copy**. A SwiftUI `ShareLink` opens a local dialog showing the web origin or text length. **Copy** writes to the guest pasteboard. **Cancel** and Back leave it unchanged. The dialog never invokes a host sharing service.

The CLI and MCP `events` command report each write as `ios.clipboard.write` with a change count and UTF-16 length. The event contains no copied text. For example, inspect recent writes to one session with the following command.

```sh
node agent/cli.mjs events --session SESSION_ID --limit 250 --json |
  jq '.events[] | select(.type == "ios.clipboard.write") | .detail'
```

The optional offline regression checks the copied values inside guest memory, verifies each step and confirms the conversation survives Back.

```sh
WEB_SIM_TEST_DEMO_IPA=/path/to/demo.ipa node --test tests/activity.test.mjs
```

## Session details

The first demo conversation provides its own workspace data through a guest `URLProtocol`. Opening Details runs the app's appearance handlers. **Preview** shows the supplied preview rows, **Changes** opens a file diff with attributed source lines, and **Terminal → Agent commands** lists recorded processes. Select a process to inspect its output. Back returns to the terminal, then closes Details and runs the guest's disappearance handlers.

The UIKit bridge can initialize supported view and scroll view subclasses, track subviews, constraints, display links and gestures, and estimate font metrics. The demo test covers the guest's command history. It does not render a custom terminal canvas, start a shell or send commands to a host.

```sh
WEB_SIM_TEST_DEMO_IPA=/path/to/demo.ipa node --test tests/details.test.mjs
```

## Conversation updates

Swift can store a message ID, its text, arrays, an optional date and a sender in one labeled tuple. The guest needs the actual offset of each field when it builds the next row. [Oil](../oil/swift/tuples.oil) parses supported fields and labels. The [tuple adapter](../runtime/ios/tuples.mjs) resolves the guest types, requests their aligned layout and installs the resulting metadata.

The offline follow-up test supplies a synthetic prompt to the real guest composer. It verifies that the app's own `URLProtocol` handles the prompt and that both messages and replies remain visible after unfolding and folding. The test refuses host network traffic.

```sh
WEB_SIM_TEST_DEMO_IPA=/path/to/demo.ipa node --test tests/tuples.test.mjs
```

## Collection performance

Swift can insert into a newly allocated array, set or dictionary in place while it has one owner. The runtime tracks new buffers, checks copied values for nested buffer references and invalidates ownership on a retain or copy. Ownership transfers on Swift takes. The runtime forgets ownership at an event boundary or heap collection and lets Swift perform its normal copy-on-write checks.

To measure one offline follow-up, use a local development fixture with the demo chat protocol. The benchmark alternates between treating all sets and dictionaries as shared and allowing fresh, unaliased storage to be reused. It verifies the visible rows, the entered message and the program hash after every run.

```sh
node --test tests/collection-ownership.test.mjs
node tests/collection-benchmark.mjs /path/to/demo.ipa 3
```

The output reports medians after one warmup pair. The timer starts at the Send gesture and stops when both replies are present in the guest view tree. Heap bytes describe the guest heap at that point. The benchmark excludes browser painting, display refresh and network latency.

## ARM64-to-WebAssembly JIT, native stubs, differential memoization and text caching

To eliminate Unicorn-to-host trap overhead, TCG emulation bottlenecks, and redundant SwiftUI/canvas work, the iOS runtime layers four fast paths over regular dyld dispatch and painting:

- **ARM64-to-WebAssembly dynamic JIT & zero-copy memory** ([`runtime/ios/unicorn.mjs`](../runtime/ios/unicorn.mjs), [`runtime/ios/arm64-jit.mjs`](../runtime/ios/arm64-jit.mjs), [`runtime/ios/cpu.mjs`](../runtime/ios/cpu.mjs)). `loadUnicorn` captures Unicorn's live `WebAssembly.Memory` during initialization so `Arm64` reads/writes guest memory directly via `Uint8Array`/`DataView` without `_uc_mem_read`/`_uc_mem_write` copies, and compiles hot Mach-O `__text` and `S_CODE` ARM64 regions directly into pure WebAssembly binary modules (no `eval`/`new Function`) sharing that same linear memory via a persistent Wasm `run_loop` and 131,072-slot 2-way dispatch hash table. Any unsupported instruction, RO write, unmapped/cross-chunk access, dyld trap, or budget exhaustion writes exact registers back to the shared state buffer and falls back seamlessly to a single-instruction (`pc + 4n`) Unicorn step.
- **Native ARM64 stub page** ([`oil/machine/stubs.oil`](../oil/machine/stubs.oil), [`oil/machine/arm64-asm.oil`](../oil/machine/arm64-asm.oil), [`oil/machine/stub-builders.oil`](../oil/machine/stub-builders.oil), [`oil/machine/stub-strings.oil`](../oil/machine/stub-strings.oil), [`runtime/ios/cpu.mjs`](../runtime/ios/cpu.mjs)). Oil classifies hot dyld and value-witness symbols and assembles their ARM64 machine code directly onto an executable stub page (`S_CODE`, 128 KiB) backed by a stub data region (`S_FILTER`..`S_FRESH_PTR`), falling back to regular trap dispatch on misses or complex cases:
  - *Bump slab allocator:* 256 KiB guest bump slabs (`SLAB_BYTES`) handle `_swift_allocObject`, `_swift_task_alloc`, `_swift_slowAlloc` and `_swift_coroFrameAlloc` calls up to 8 KiB with a 16-byte magic/size header read directly by `_malloc_size` (falling back to a 2,048-entry `S_MSIZE` cache).
  - *CoW uniqueness table (`S_FRESH_PTR`):* A 16,384-entry direct-mapped table and byte filter (`S_FILTER`) synchronize guest slab allocations and host fresh-collection tracking so `_swift_isUniquelyReferenced_*` checks and guest/host-fresh retain invalidations stay inside ARM64.
  - *64-byte SWAR scan and 128-byte unrolled copy:* Value-witness copy stubs skip scanning for provably collection-free types (`no_fresh_scan`), filter non-fresh aligned heap pointers branchlessly in 64-byte SWAR chunks (`S_FILTER`), invalidate nested fresh buffers in place, and copy payloads with 128-byte unrolled `ldp`/`stp` loops shared with `_memcpy` and `_memmove`.
  - *Direct-mapped stub caches:* Fixed-size tables cache `_swift_getKeyPath` (1,024 entries), `_swift_getOpaqueTypeConformance2` and `_swift_getWitnessTable` (1,024 entries), `_swift_getTypeByMangledNameInContext*`, `_swift_dynamicCast` fast paths, `LazyState`/`Binding` getters, `Font`/`URL`/`Date.FormatStyle` helpers, `NSString` bridging, enum tag/payload safety (`S_ENUMS`, `S_PAY_SAFE`), witness enum inject/tag offsets (`S_INJECT`, 2,048 entries), value-witness and allocation metadata (`S_META_SAFE`, `S_ALLOC`, 2,048 entries each), and a 4-slot recent-registrar fast check for `ObservationRegistrar.access`.
- **Differential SwiftUI memoization & fast Codable paths** ([`runtime/ios/swiftui.mjs`](../runtime/ios/swiftui.mjs), [`runtime/ios/codable.mjs`](../runtime/ios/codable.mjs)). `renderBody` tracks per-`@State`/`@Binding`/`@AppStorage`/`NSCache` slot generations, per-registrar observation generations, and dark-mode reads alongside raw view bytes (up to 8 KiB) across `#pureMemo` and `#subtreeMemo` (up to 512 entries each), so typing in a composer or toggling dark mode only re-evaluates views whose read dependencies actually changed. `KeyedDecodingContainer` scalar decode/contains calls use direct JS fast paths bypassing Wasm boundary overhead.
- **Canvas-scoped text, paragraph and state shadowing** ([`web/paint.ts`](../web/paint.ts), [`web/ios-draw.ts`](../web/ios-draw.ts), [`web/ios-text.ts`](../web/ios-text.ts)). `Paint` shadows `font`, `fillStyle`, `strokeStyle`, `lineWidth`, `lineCap`, `textAlign`, and `globalAlpha` across flat save/restore stacks to eliminate redundant CSS font parsing and reads. `measureCached` caches per-font string widths in a `WeakMap` keyed by canvas element (up to 64 fonts × 1,024 strings per canvas), and `measureText` caches laid-out `Paragraph` geometry per element (up to 4 widths) and by text/font key per canvas (up to 512 entries). Both invalidate on `document.fonts` `loadingdone` via `textRevision`.

## ARM64 translation

Very long straight-line SIMD copies can exhaust the browser CPU translator's workspace during translation. [The Oil scanner](../oil/arm64.oil) counts single and paired 128-bit register transfers in 4 MiB input chunks, preserving each block across chunk boundaries. A second pass finds direct branches into these blocks. The [Oil scheduler](../oil/machine/run.oil) and [CPU adapter](../runtime/ios/cpu.mjs) use the resulting stop addresses to split large blocks on entry. Execution continues from the same PC with guest registers intact. No instruction patch or per-instruction callback is required.

When an ARM64 `BL` or `BLR` precedes a long copy, a framework call can return directly to that block. The adapter keeps its translation limit across the call and restores the caller's limit after any nested guest execution.

After changing the top-level Oil files, [rebuild with the pinned generator](oil-device.md#build-and-verify) on Linux. The tests also run with the checked-in modules.

```sh
npm run build:oil
node --test tests/translation.test.mjs tests/inline-content.test.mjs tests/bundle-resources.test.mjs
```

To compare the scanner with a JS reference, pass the ARM64 executable from a local install and an optional sample count.

```sh
node tests/translation-benchmark.mjs .work/ios-apps/APP_ID/program 35
```

The benchmark checks that the scanners produce identical boundaries, alternates their order and discards three warmups. The Oil timing includes copying the code into Wasm memory and creating the returned JS map. This measures one-time preparation cost. It does not measure display refresh, frame delivery or input latency.

For the optional offline demo fixture, these tests exercise navigation, bundled resources, queued editor input, a settings sheet and Back. The login tests supply synthetic callbacks and responses and check session restoration without a live account.

```sh
WEB_SIM_TEST_DEMO_IPA=/path/to/demo.ipa node --test tests/bundle-resources.test.mjs tests/transport-worker.test.mjs
WEB_SIM_TEST_DEMO_IPA=/path/to/demo.ipa node --test tests/ios-login.test.mjs tests/login-worker.test.mjs
```
