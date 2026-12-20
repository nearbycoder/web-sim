# Oil device and interaction runtime

Web Sim shares 52 compiled [Oil modules](../oil) across the browser, guest workers, CLI and server. Each directory builds to one generated module in `runtime/wasm/`. Four top-level Oil files also build a separate iOS helper, `public/ios.wasm`. A normal checkout includes both forms and can start without the compiler.

## Where the work runs

| Oil directories | Responsibility |
| --- | --- |
| `device`, `system`, `launcher`, `paint` | [Display profiles](devices.md), insets, fold and rotation, pointer ownership, edge gestures, Home, settings, layout and hit targets |
| `browser`, `capture` | Device picker, toolbar, inspector, preview geometry, recording formats and letterboxing |
| `session`, `tasks` | Permission prompts, hardware settings, notification delivery, task order, loading, focus and queued events |
| `library`, `catalog`, `apk`, `ipa`, `assets`, `macho` | Package limits, build selection and aliases, local imports, Android binary XML and resources, iOS bundle selection, asset catalog metadata and ARM64 image validation |
| `dex`, `dexhost` | Android bytecode interpreter (`RenderNode` display-list caching and offscreen compositing layers, batched Canvas2D flushing, multi-stop `Shader` gradients and `EdgeEffect` support, inline caches, guest heap and [app-private files](android-files.md), Java operations, Activity and Fragment callbacks, resource lookup, widget layout, preferences, notifications and supported HTTPS calls) and zero-import host helpers for Canvas2D styling, scheduling, accessibility and bridge packing |
| `machine`, `jit`, `arena`, `swift`, `foundation`, `views`, `guestworker` | ARM64 scheduling, instruction decoding and Wasm region generation, stub classification, ARM64 assembler and native stub builders, guest allocation, Swift metadata and collections, supported Foundation and SwiftUI imports, task dispatch and save policy |
| `foundation-ui`, `uikit`, `uiview`, `graphics`, `iosdraw`, `iosui`, `swiftsource` | iOS view and graphics operations, scene layout, draw commands, controls, gestures and the [Swift source](swift-source.md) layout engine |
| `combine`, `swiftdata`, `sqlite` | Publisher delivery, model queries and snapshots, iOS SQLite statements and typed records |
| `filetypes`, `iosservices`, `webview` | Type resolution, picker filtering, calendars, simulated platform services and WebKit navigation |
| `quartz`, `spritekit`, `motion`, `iosaudio`, `audiohost` | Scene traversal, display links, animation tracks, physics, guest audio and playback coordination |
| `cryptokit` | Guest CryptoKit type and symbol dispatch, argument conversion and result layout. The [host adapter](../runtime/ios/cryptokit.mjs) calls the cryptographic libraries. |
| `storage`, `records`, `auth`, `network` | [Saved records](storage.md), typed values, queue order, sign-in callback checks, cookie and request rules, WebSocket task state, transport framing and limits |
| `engines`, `performance`, `stream` | Renderer lifecycle and input, panel refresh-rate probing, frame sampling, Unity quality, and the optional [Android reference](android-reference.md) lease, packet framing and input |
| `agent`, `protocol`, `observations` | [CLI and MCP](agent-platforms.md) schemas, device search, argument parsing, command routing, wait conditions, accessibility actions and scripted gestures |

The top-level iOS helper handles chained pointer fixups, field layout, hashing and ARM64 translation scans. Unicorn/Wasm executes ARM64 instructions. Swift/WASI, Kotlin/Wasm and Unity web builds supply their own guest code.

JavaScript and TypeScript connect Oil to guest memory, framework objects, Canvas, DOM events, workers, clocks, codecs, IndexedDB, Web Crypto, HTTP, sockets and MCP. They also implement parts of guest framework behavior and rendering. The [host bindings](../runtime/oil-host.mjs) read each module's `oil.abi` type table and connect its declared imports.

## Pass values between Oil and the host

[Reference scopes](../runtime/oil-refs.mjs) let a synchronous Oil call inspect a host object without serializing an entire tree. Use `call` for a scalar result and `value` to resolve a returned handle before its scope closes. Zero means absence. The record codec opts into `preserveNull` so it can distinguish an explicit null from an undefined property.

A nested call can append references to the current stack. Returning or throwing releases only that call’s references. Before scheduling a browser event or a promise, capture the actual object or callback. Never carry a numeric handle across the asynchronous boundary. For method calls, declare the needed arity and pass a literal method name in Oil. User-supplied text stays a value.

For example, a guest can report readiness while its mount function is still running. The [task coordinator](../oil/tasks/mount.oil) holds that signal until the returned session is attached. It checks the launch ticket before delivering queued events. If the user has already replaced the app, the late session is disposed and the new task keeps its own queue. [Startup tests](../tests/task-loading.test.mjs) exercise early readiness, replacement, failure and retry.

## DEX interpreter runtime

The [APK reader](../oil/apk/dex.oil) accepts up to 32 consecutively numbered DEX files, with a 64 MiB limit per file and 128 MiB in total. It validates archive entries and checks their CRCs before execution.

The interpreter uses a fixed 128 MiB Wasm workspace (`--workspace-pages=2048`, 16,777,216 `u64` cells). It shares that space between stack frames, instruction boundaries, packed UTF-16 strings, object slots, two compacting value banks and the resident DEX image. For class paths over 32 MiB, the [pager](../oil/dex/00-paging.oil) keeps 8 MiB of image data beside the 8 MiB linker region. It reads the remaining immutable bytes through 2,048 tagged 4 KiB pages. The host also retains the nonresident bytes, so the workspace size alone cannot predict total browser memory.

The companion [`oil/dexhost/`](../oil/dexhost) module has zero host imports and provides Canvas2D style, font, blend-mode and path-rule mappings, session scheduling, keyboard and accessibility filtering, and compact bridge header packing.

- **Instruction dispatch** uses direct-mapped caches for field access, virtual and interface calls, method prototypes, type inheritance and framework calls. The [interpreter loop](../oil/dex/07-interpreter.oil) checks instruction boundaries and charges the guest for each opcode.
- **Scheduling** allows [workers](../oil/dex/205-worker-slices.oil) and [response callbacks](../oil/dex/216-response-callbacks.oil) to yield to the browser while processing large inputs. A suspended worker retains its frames, monitors and live values. Main-looper response callbacks use 65,536-instruction slices. Resuming a job does not replenish its remaining work allowance.
- **Display lists, batching and graphics.** `RenderNode` and `RecordingCanvas` cache recorded draw commands and child `RenderNode` references in the traced heap so child transforms or re-recordings replay without rebuilding parent display lists, and `RenderNode.setUseCompositingLayer` routes through bounded-AABB pooled offscreen Canvas2D layers so `BlendMode` masks (such as `DstOut` edge fades) composite accurately in both light and dark modes without clearing full-screen buffers. Canvas operations queue into a 9,600-cell buffer, flush in a single batched call (`canvas_op(255, ...)`), and execute through a zero-allocation `CanvasTracker` with lazy virtual `save`/`restore` and deferred `setTransform` coalescing. Supported Android graphics primitives include multi-stop Canvas2D `Shader` gradients (`LinearGradient`, `RadialGradient`, `SweepGradient`, `BitmapShader`, `ComposeShader`) and `EdgeEffect`.

## Measure Oil coverage

Run the [source inventory](../scripts/oil-coverage.py) from a Git checkout. It reads tracked and non-ignored untracked files by default. Use `--revision` for a reproducible commit snapshot.

```sh
npm run oil:stats
npm run oil:stats -- --revision HEAD
npm run --silent oil:stats -- --json --files
```

The core count includes Oil plus handwritten JavaScript and TypeScript in `web/`, `runtime/`, `agent/` and the Android activity adapter. A second count adds the SwiftUI and Kotlin API adapters. Example-specific guest adapters are reported separately. Generated Wasm bindings, dependencies, build scripts and tests are outside the totals. Blank lines and lines starting with `//` after whitespace are skipped. `--files` ranks the remaining JS and TS files by size. Use the inventory for the current share of source lines and the frame and interaction samples below to assess runtime performance.

## Build and verify

Oil rebuilds require Linux x86-64 or ARM64, Bash, Git, `patch`, `sha256sum` and Node. The [bootstrap script](../scripts/oil/compiler.sh) fetches Oil v0.4.2 on first use, checks the pinned revision and source hashes, then applies the [local generator patch](../scripts/oil/host-abi.patch) to a temporary copy. The patch adds typed host imports, native exports, the ABI table, checked workspace sizes up to 2,048 64-KiB pages, packed memory operations, a 1 MiB default runtime source limit (2,048 source functions plus their Wasm adapters), and `--wide-literals` mode. For `dex`, `scripts/compile-oil.mjs` passes `--workspace-pages=2048` and `--wide-literals`, which raises the frontend to a 3 MiB source limit, 917,504 tokens, 4,096 source functions plus adapters, and up to four 64 KiB pages (256 KiB) of interned decoded string literals. Each individual literal must still fit one 64 KiB page and hash collisions compare every byte. `views` and `foundation` use `--intern-literals` within their existing literal page. The resulting compiler is `.work/sim-oil-wasm`. The upstream checkout stays untouched.

Regenerate only the directories you changed. Use `--check` to compare the generated output with the checked-in modules. Either command can bootstrap the local compiler if missing or stale.

```sh
node scripts/compile-oil.mjs device apk dex
node scripts/compile-oil.mjs --check device apk dex
npm run check
node --test tests/oil-host.test.mjs tests/oil-shell.test.mjs tests/apk.test.mjs tests/dex-activity.test.mjs
```

Run `npm run build:oil` to rebuild every directory and `public/ios.wasm` after changes to the top-level files or compiler. The broader shell tests use synthetic clocks, local IPC and a substitute ADB command. Android SDK fixtures skip when their build tools are absent.

```sh
node --test tests/engines.test.mjs tests/frame-window.test.mjs tests/agent-policy.test.mjs tests/agent-platforms.test.mjs tests/android-reference.test.mjs tests/platforms.test.mjs tests/install.test.mjs
```

## Measure a game

Start a session with the [CLI or MCP](agent-platforms.md). Use the returned session ID in place of `SESSION`. Keep the same app, scene, model, display orientation and browser visibility across trials. Let the game run for several seconds after a mode change, then measure the same sequence of interactions.

```sh
node agent/cli.mjs quality auto --session SESSION
node agent/cli.mjs status --session SESSION
node agent/cli.mjs performance 5000 --session SESSION
node agent/cli.mjs quality native --session SESSION
node agent/cli.mjs performance 5000 --session SESSION
```

The simulator measures three stages of the pipeline and estimates how often a frame could reach the display. A static screen can have zero app updates on a 120 Hz browser.

| Field | Meaning |
| --- | --- |
| `sourceFps` | Guest or engine callbacks per second. Android reference video counts encoded frames, including frames dropped before decode. |
| `frames`, `deliveredFps` | Updates reported by the runtime and their rate. Unity reports game-loop ticks, Compose reports WebGL draw batches, browser-native UI adapters report canvas renders, and Android reference video reports decoded canvas draws. |
| `browserRafHz` | Browser animation callbacks per second, including callbacks with no new app frame. |
| `visibleUpdates`, `estimatedVisibleFps` | Foreground browser callbacks that follow one or more new updates. Multiple updates before the same callback count once. The live FPS indicator uses this estimate too. |
| `backgrounded`, `visible` | Whether the task or tab spent any of the sample in the background, and whether the tab was visible when the sample ended. |

Browser callbacks cannot confirm physical panel scanout or input-to-photon latency. Use samples with `backgrounded` set to false for comparisons. Outside active frame sampling, `measurePanel()` in [`web/performance.ts`](../web/performance.ts) (backed by `panel_start` and `panel_sample` in [`oil/performance/`](../oil/performance)) probes the display's refresh cadence briefly when a tab becomes visible rather than running a permanent idle `requestAnimationFrame` loop.

The median, p95 and count over 25 ms describe intervals between delivered frames. The output reports the interval count used for those percentiles as `intervals`. Above 65,535 intervals the window rolls forward and `discardedIntervals` reports how many older intervals left it. Frame rates and the count over 25 ms still use the full run. The sampler retains sub-millisecond precision using 0.01 ms units. Long stalls have separate storage for more than the maximum possible number in a 30-second run. If a background suspension stretches the measurement beyond that capacity, the window drops its oldest prefix and reports it in the same field.

Unity auto quality estimates browser cadence from up to 24 early animation intervals, independently of game callbacks. The quality object reports this as `estimatedRafHz`. The controller sets `targetFps` between 60 and 120. It can reduce the interactive pixel budget if the app is below target. If a reduction improves throughput by less than five percent and the game remains below target, the controller restores the previous budget and stops reducing it. The estimate, target and measurements have different meanings. A 120 FPS target cannot make a 60 Hz display present 120 frames per second.

Full-size Unity screenshots request a native game backbuffer. A reduced preview with `maxWidth` below panel width can reuse the current ready framebuffer without resizing the game. Exclude screenshots and device changes from a steady-state timing sample. Adaptive sizing affects the game render buffer while the simulated OS metrics and agent coordinate space stay fixed.

## Time interactions during a sample

Start `performance` in one terminal. While it runs, use the simulated finger or send input from a second terminal or MCP client to the same session. Taps, swipes, individual touch events, `perform` actions, physical app keys and text entry can overlap an observation. Inputs are ordered. Other commands wait for both the observation and preceding input to finish. A `run` file intentionally waits for each command, so use a separate caller for overlapping input.

For the same completed input groups, `inputToDraw` measures dispatch to the first subsequent engine draw. `inputToVisibleUpdate` measures dispatch to the first visible browser callback after that draw. The next draw can come from an unrelated animation. To verify that the app handled the input, follow the sample with `wait`, `inspect` or a screenshot assertion.

- `events` counts foreground app input events. A normal tap has a down and an up. A text command counts once regardless of its length. Hover, shell interactions and edge gestures consumed by the operating system are excluded.
- `groups` counts visible updates with at least one input followed by a draw. When several events share one update, its timing starts at the oldest event. `coalescedEvents` counts the other events in those groups.
- `unobservedEvents` counts events still waiting for a draw or a visible callback when the sample ended or visibility changed. A callback for an earlier draw cannot satisfy a later input.
- `minMs`, `meanMs` and `maxMs` cover completed groups. Each is `null` when no group completed. No text, coordinates or payloads are stored in the timing record.


## Compare scrolling

Open a scrollable list and let it settle. Set `WEB_SIM_SESSION` to the foreground session ID. The [scroll runner](../scripts/measure-scroll.mjs) sends real drags, so it can change the app's scroll position. Choose an x coordinate clear of buttons and system gestures.

```sh
node scripts/measure-scroll.mjs --session "$WEB_SIM_SESSION" --samples 4 --duration 3600 --rate 120 --x .53 --from .715 --to .31
```

Coordinates are normalized. Duration is in milliseconds and rate sets the requested maximum number of moves per second. The runner emits one JSON record per sample. Compare visible updates with the browser callback rate and check p95 intervals for stalls. A 60 Hz browser can only demonstrate up to 60 distinct visible updates per second, even when the game or interpreter reports more draws.
