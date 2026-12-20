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

The importer hashes the archive and complete executable, extracts supported assets and leaves the original files untouched. The [Oil Mach-O reader](../oil/macho) selects the slice and validates image regions. Linking writes to a separate guest memory image. The [Oil JIT](../oil/jit) and Unicorn share the guest’s memory and execute the app’s entry point and callbacks. [Oil modules](oil-device.md) and JavaScript adapters implement supported Swift, Objective-C and framework behavior. The browser paints the resulting scene and routes touch and keyboard input.

Choose an iPhone, iPhone Duo or iPad. Rotate with **O** or switch Duo panels with **U**. Layout and safe areas change in the running process. The SwiftUI bridge evaluates supported bodies, bindings, tasks, appearance handlers and navigation closures. [Sheets and pickers](ios-sheets.md) and [programmatic UIKit views](uikit.md) have separate coverage limits. Missing imports, unimplemented views and execution budgets can stop a screen even after launch. Check `status` and `events` for diagnostics.

For repeatable tests with public IPAs, follow the [Dabble and Axolotl release guide](github-ios-releases.md). The [compatibility matrix](ios-compatibility.md) links each subsystem to its implementation and describes the limits of the tested paths.

## Callbacks and saved state

- **Networking.** Supported URLSession tasks consult registered guest URLProtocol handlers first. A data delegate can receive a response, choose a disposition and receive chunks followed by completion. Completion-handler requests and Swift `data(for:)` receive buffered data. Public network requests use the [local gateway](transport.md).
- **Sign-in.** A supported browser sign-in request opens a confirmation prompt. A matching return link or cancellation resumes the guest callback. Automatic return depends on provider registration, the simulator origin and browser storage partition. Follow the [sign-in instructions](transport.md#browser-sign-in-for-ios) and keep credentials and return links out of agent logs.
- **Notifications.** Simulated authorization and settings requests invoke guest completion blocks asynchronously. Authorized immediate local requests with a nil trigger can post a title, body, badge and supported user data. The guest receives completion or an error. Reusing an identifier replaces the delivered notice, and removal is scoped to that app. Scheduled triggers, APNs registration, real push tokens and automatic remote delegate delivery are unavailable. The agent's `push` command exercises the simulated inbox.
- **Reload.** The [worker](../web/ios-worker.mjs) restores supported preferences, simulated keychain items, guest files, HTTP cookies and durable model stores from [encrypted browser storage](storage.md) before launching the guest. Reopen the same origin, profile, bundle and archive revision. Reload starts a new process and discards in-flight callbacks. A service can still expire a session.

```sh
node --test tests/local-notifications.test.mjs tests/auth-return.test.mjs tests/auth-channel.test.mjs
WEB_SIM_TEST_IPA=/path/to/Example.ipa WEB_SIM_MATRIX=1 node --test tests/runtime.test.mjs
```

The optional matrix check uses a supported development IPA. It checks for view elements on each iOS model in both orientations and on both Duo panels. It verifies the original archive and executable bytes after execution. Pixel rendering still needs a browser check.

### Records and model stores

The [iOS SQL engine](../oil/sqlite) implements a subset of SQLite’s C API and SQL dialect. Durable databases live in the guest file map as versioned typed records. The format cannot open or export native SQLite disk images. Axolotl exercises this path when it saves Markdown and revision history.

[SwiftData and Core Data](../oil/swiftdata) use a separate version 1 snapshot in the `swiftData` field. A successful durable save marks the field for the next flush. [IOSState](../web/ios-state.mjs) reuses a pending snapshot on retry and skips unchanged stores on idle frames. A changed field still requires a full model snapshot. In-memory stores stay local to the process. The [worker persistence tests](../tests/ios-data-oil-persistence.test.mjs) cover restarts, failed writes and isolation between profiles and revisions.

### Animation and touch

[Core Animation](../oil/quartz), `CADisplayLink` and [SpriteKit](../oil/spritekit) share a [foreground clock](../oil/guestworker/motion.oil). The worker schedules a single wake for the next media deadline. It skips missed updates after stalls and pauses media time while suspended. The [motion module](../oil/motion) handles interpolation, timed actions and physics. Visible SpriteKit scenes receive projected touches unless a UIKit control takes the contact first. Detaching a scene cancels its contact.

The [integration tests](../tests/ios-motion-integration.test.mjs) exercise the worker, session and drawing adapters with browser I/O substitutes. The compiled ARM64 fixtures need `clang` and `ld64.lld`. The SwiftUI interaction case needs the cached Dabble IPA.

```sh
node --test tests/ios-motion-integration.test.mjs tests/ios-data-oil-persistence.test.mjs \
  tests/ios-sqlite-oil.test.mjs
```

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

## ARM64-to-WebAssembly JIT

[`loadUnicorn`](../runtime/ios/unicorn.mjs) captures the provider’s live `WebAssembly.Memory`. When that memory is available and the JIT is enabled, [Oil](../oil/jit) decodes ARM64 instructions, plans regions, emits Wasm and generates the dispatcher and address helpers. The [JIT adapter](../runtime/ios/arm64-jit.mjs) allocates CPU state, instantiates modules and maps program counters to Wasm table entries. Compiled regions share guest memory and use a 131,072-slot, two-way dispatch table. Both scalar and SIMD lowerings are available. Floating-point multiply-add still rounds twice, which can differ from a fused device instruction.

The [Oil scheduler](../oil/machine/bursts.oil) charges instructions and checks deadlines across compiled regions. An unsupported instruction can run as a single Unicorn step. Framework traps return control to the guest runtime. Invalid memory accesses and exhausted budgets can end the operation. Unrestricted Unicorn execution also uses a block counter so a branch to itself cannot run forever between framework calls.

The [SwiftUI adapter](../runtime/ios/swiftui.mjs) defaults to 30 million instructions and 1.5 million framework calls per execution budget. The browser worker also supplies a nine-second timeout. Tests cover both default and caller-supplied limits and verify that a later render can recover from cancellation.

```sh
node --test tests/ios-cpu-oil.test.mjs tests/ios-jit-oil.test.mjs \
  tests/ios-jit-oil-differential.test.mjs tests/ios-swiftui-oil.test.mjs
```

## Native ARM64 stubs, memoization and text caching

- **Framework calls.** [Oil](../oil/machine/stubs.oil) classifies common dyld and value-witness symbols and [assembles](../oil/machine/arm64-asm.oil) a 128 KiB ARM64 stub page. Small allocations use [256 KiB slabs](../oil/machine/stub-results.oil). A [fresh pointer table](../oil/machine/stub-ownership.oil) tracks collection ownership across guest and host calls. [Copy and retain stubs](../oil/machine/stub-builders.oil) invalidate nested buffers when they gain another owner. Lookup tables cache metadata, key paths, witnesses and allocation sizes. Misses return to ordinary trap dispatch.
- **SwiftUI bodies.** [Oil](../oil/views/memo.oil) caches pure and dependency-tracked results separately, up to 512 entries in each cache. For eligible view values up to 8 KiB, it checks the bytes, environment and recorded reads before replaying nodes and rebasing action IDs. Changes to display metrics, locale, observed state and appearance can invalidate a result. The [JavaScript adapter](../runtime/ios/swiftui.mjs) retains the maps and clears them after heap collection.
- **Canvas text.** [Paint](../web/paint.ts) tracks drawing state across saves and restores. It caches measured widths for up to 64 fonts and 512 strings per font. [Paragraph layout](../web/ios-text.ts) caches up to four width and base-size combinations per element and up to 512 simple paragraphs per canvas. Both caches reset when browser fonts finish loading.

## ARM64 translation

A long block of vector transfers can exhaust Unicorn’s translation workspace. [The Oil scanner](../oil/arm64.oil) counts single and paired 128-bit transfers, carrying block state across [1 MiB input chunks](../oil/machine/scanner.oil). The default JIT path checks that all [split trampolines](../oil/machine/translation.oil) are in branch range before changing the mapped guest image. Each trampoline runs the displaced transfer and branches back. The input IPA and executable bytes remain unchanged.

When a trampoline is out of range or Unicorn requires a global block hook, a second scan identifies direct branches into long blocks. The [Oil scheduler](../oil/machine/run.oil) and [CPU adapter](../runtime/ios/cpu.mjs) split translation at the recorded stop addresses. A framework call can return directly to a split block after a `BL` or `BLR` instruction. The adapter preserves the caller’s translation limit across nested guest calls.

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
