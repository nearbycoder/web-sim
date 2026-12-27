<a href="https://nearbycoder.github.io/web-sim/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="site/art/social-dark.png">
    <img src="site/art/social.png" width="100%" alt="Web Sim running Daylight on iOS and Focus Dial on Android. Open the live site.">
  </picture>
</a>

# Web Sim

Run compatible iOS and Android builds in your browser. Drop in an IPA or APK, switch between phones and foldables, then test by hand, from a terminal or with an MCP client.

[Open Studio](https://nearbycoder.github.io/web-sim/studio/) · [Downloads](https://nearbycoder.github.io/web-sim/#downloads) · [Desktop guide](docs/desktop.md) · [CLI and MCP reference](docs/agent-reference.md) · [Android runtime](docs/android-runtime.md) · [Developer Inspector](docs/inspector.md) · [Shortcuts](docs/shortcuts.md) · [Parity matrix](docs/parity-matrix.md) · [Troubleshooting](docs/troubleshooting.md) · [Compatibility](#what-runs)

[Browser Studio](https://nearbycoder.github.io/web-sim/studio/) runs compatible APKs and unencrypted iOS device builds (`.ipa`, `.app.zip`, `-iOS-unsigned.zip`) directly in a tab. Drop in a build or pick one of six examples; preflight checks size/format, App Info shows metadata and entitlements, and Device controls cover appearance, Dynamic Type, Reduce Motion, Layout Bounds, Soft Keyboard, location/GPX routes, locale, 24-hour clock, shake and biometrics. Inspect controls, run `.websim` tests, use the `Ctrl/⌘+K` Command Palette, save snapshots, copy shareable links or capture screenshots. The file stays on your device and app networking is off. Use the [desktop download](docs/desktop.md) for the local library, supported network requests, embedded WebViews, the full Developer Inspector (Console severity chips + JSON/log export, Network filters + response preview/cURL, Layout bounds + crosshair picker + Safe-Area/8pt Grid, Performance 60-frame sparkline + jank/breakdown + CSV/JSON), Vision Deficiency filters, Multi-Device comparison presets, Dynamic Island Live Activities, Control Center / Quick Settings, predictive Soft Keyboard with long-press accents and spacebar scrubbing, Network Link Conditioner, native multi-touch pinch/rotate (`Alt+drag`), v2 state snapshots, CLI and MCP.

## Run the desktop download

Extract the ZIP for your computer and open a terminal in that folder. Run `./web-sim` on macOS or Linux, or `.\web-sim.exe` in Windows PowerShell. Keep the terminal open. Web Sim opens your browser at [127.0.0.1:4173](http://127.0.0.1:4173/).

Use a recent Chromium browser and trusted test builds. Try **Daylight.ipa** or **FocusDial.apk** from the example pack on the [releases page](https://github.com/nearbycoder/web-sim/releases). You can also pass your own app directly.

```sh
./web-sim "My App.apk"
```

In a second terminal, inspect the running tab and save its framebuffer.

```sh
./web-sim sessions
./web-sim wait --screen app
./web-sim inspect
./web-sim screenshot screen.png
```

For [MCP](docs/desktop.md#connect-an-mcp-client), configure your client to run the executable by absolute path with arguments `["mcp", "--serve"]`. It can connect to a visible tab or start an isolated Chromium session. For repeatable tests see [new app builds](docs/desktop.md#build-a-new-version-of-your-app) and [building the desktop executables](docs/desktop.md#package-and-test-a-desktop-release).

Web Sim runs guest code locally. Its default engines use WebAssembly and simulated platform APIs. They cover a subset of iOS and Android. Validate hardware behavior, platform integrations and release builds on real devices.

## Documentation

| Guide | What it covers |
| --- | --- |
| [Desktop guide](docs/desktop.md) | Download, first launch, local data, packaging and MCP setup. |
| [CLI and MCP reference](docs/agent-reference.md) | Every protocol command, options, exit codes `0`/`1`/`2`, shell completions and MCP tools/resources (`web-sim://sessions`, `web-sim://devices`, `web-sim://active/tree`). |
| [Android runtime](docs/android-runtime.md) | DEX interpreter, Material 3 controls/dialogs, lists/paging, services, Virtual Camera, WebView and DEX source headroom. |
| [iOS runtime](docs/ios-runtime.md), [UIKit](docs/uikit.md), [compatibility](docs/ios-compatibility.md) | iOS execution, SwiftUI/UIKit Wave 7–8 additions, frameworks, graphics/audio and ARM64 JIT. |
| [Developer Inspector](docs/inspector.md) | Console, Network, Layout, Performance, Vision Deficiency filters and Multi-Device presets. |
| [Shortcuts and device chrome](docs/shortcuts.md) | Keyboard shortcuts, Studio Command Palette, pinch/rotate modifiers, Soft Keyboard, Dynamic Island and Control Center / Quick Settings. |
| [Parity matrix](docs/parity-matrix.md) | Side-by-side iOS vs Android vs Host Simulator vs Browser Studio capabilities. |
| [Troubleshooting playbook](docs/troubleshooting.md) | Mach-O/DEX diagnostics, Oil size limits, gateway rules, storage quota/snapshot v2 recovery and test flags. |
| [Blood architecture](docs/architecture.md) | Pure Blood Wasm engines, native CLI binaries, build pipeline and verification. |
| [Storage](docs/storage.md), [transport](docs/transport.md), [devices](docs/devices.md), [Oil modules](docs/oil-device.md) | Persistence, networking, display profiles and build verification. |

## Run from source

Use Node.js 22.14 or newer, npm and a recent Chromium browser. The generated WebAssembly modules are included.

```sh
npm ci
npm run dev
```

Open [Web Sim](http://127.0.0.1:4173/). Drag one standalone **.apk** or unencrypted ARM64 development **.ipa**, **.app.zip** or **-iOS-unsigned.zip** onto the page, or click **+** beside **Apps**. Web Sim imports it into this browser's IndexedDB and selects a compatible device. The original file stays unchanged. A successful import confirms the package was read. Use the runtime label and the app's first screen to check execution.

To try a small offline APK, see the [Tally and Local alerts examples](examples/android/README.md). To install a build in the server library, keep the server running and use another terminal. With one tab connected, either command below installs and launches its build.

```sh
node agent/cli.mjs install /absolute/path/to/Example.apk --launch
node agent/cli.mjs install /absolute/path/to/Example.ipa --launch
```

Omit `--launch` to install without switching apps. If multiple tabs are connected, run `node agent/cli.mjs sessions` and add `--session ID`. Server installs live in the ignored `.work/` directory. The standalone `npm run ipa -- /absolute/path/to/Example.ipa` installer also works with the server stopped. Refresh the library afterward.

Use trusted test builds and accounts. Apps can make [supported network requests](docs/transport.md). To restore [saved app data](docs/storage.md), reopen the same build in the same tab and origin. A refresh creates a fresh process. Saved preferences, guest cookies and supported session records can survive, while unsaved UI state can disappear.

## Blood architecture and toolchain

The runtime is built from pure Blood packages under `blood/<package>/`, with zero C/C++ source files in `blood/`. There are 148 pure Blood Wasm engines compiled to synchronous modules in `runtime/wasm/*.mjs` and loaded through `runtime/blood-host.mjs`. They cover the core iOS and Android runtimes, the browser shell, Studio, codecs, crypto, lexers, JSON Schema and diff. Native packages build into 17 standalone Blood CLI binaries under `dist/blood/*`: `apk-prep`, `builder`, `cli`, `docs-checker`, `installer`, `ipa-prep`, `jpeg-tool`, `mcp`, `packager`, `release-notices`, `release-packager`, `release-smoke`, `scroll-bench`, `server`, `site-manifest`, `site-validator` and `studio-cli`.

Install the Blood compiler (or set `BLOOD_BIN`), then rebuild, verify or measure the generated artifacts:

```sh
npm run blood:build
npm run blood:check
npm run blood:size
npm run blood:test
npm run blood:native
npm run blood:docs
npm run blood:validate-site
```

`blood:build`, `blood:check`, `blood:size` and `blood:native` run the Blood compilation pipeline; `blood:test` executes the per-package Blood test suites; `blood:docs` and `blood:validate-site` run the native documentation and site checkers. See [Blood architecture](docs/architecture.md) for details.

## What runs

Check the toolbar or `node agent/cli.mjs status` to identify the engine.

| Runtime | Device profiles | Execution path |
| --- | --- | --- |
| `ios` · ARM64 · Wasm | iPhone, iPhone Duo, iPad | The [iOS runtime](docs/ios-runtime.md) runs the IPA's ARM64 instructions on Unicorn/Wasm in a worker with native ARM64 stubs, Oil modules and host adapters for SwiftUI (`HStack`/`ZStack`/`LazyVGrid`, `Grid`/`GridRow`, `ViewThatFits`, `PageTabViewStyle`, `withAnimation`, `ColorPicker`, `TimelineView`, Charts, `AsyncImage` phases, `.badge`, `.searchable`, `.redacted`, nine-point `.overlay`/`.background`, `.confirmationDialog`, RTL split-view/steppers/directional symbols), UIKit (`UITableView` editing/reorder, `UICollectionView`, `UITextView`, `UIPickerView`, `UISearchBar`, `UIDatePicker`, `UINavigationBar` large titles, `UITabBarItem` badges, `UIContextMenuInteraction`, `UIColorWell`/`UIColorPickerViewController`, `UIVisualEffectView`, `UIActivityViewController`, `UIView.drawRect:`, multi-touch pinch/rotate, RTL stacks/cells/nav items), Core Animation, SpriteKit, Audio (including pan/route queries), PencilKit ink styles, CoreGraphics, Keychain `SecItem*`, CryptoKit `P256`/`P384`/`P521`, `NSURLCache`, `NSBundle.bundleWithPath:`, Foundation regex/ISO8601/DateComponents, SQLite `UPSERT`/`ALTER TABLE`/`CREATE UNIQUE INDEX`/`CASE` (+ FK/`CHECK`), SwiftData delete rules, Combine (`debounce`/`delay`/`merge`/`zip`/`retry`/`timeout` etc.), ARM64 JIT bit/CSEL/LDUR lowerings + telemetry, and WebKit (`WKWebView` / `WebView(page)`, including live Cosmos Mermaid sequence diagrams). |
| `apk` · DEX · Blood/Wasm | Android phones, foldables, tablets | The [Blood DEX interpreter](blood/dex) links the APK’s DEX files and runs guest bytecode, including supported Java, Kotlin, Compose, Activity, widget, multi-pointer `MotionEvent` / `ScaleGestureDetector`, Canvas, Material 3 dialogs/sheets/lists/paging/controls (AlertDialog, Toast, ListView, RecyclerView, SwipeRefreshLayout, BottomSheetDialog with 28dp top-only corners, Snackbar, PopupMenu, ViewPager2/TabLayout/TabLayoutMediator, Chip/ChipGroup, NavigationBar/Rail badges, FloatingActionButton/ExtendedFloatingActionButton, DatePickerDialog/TimePickerDialog), ShareCompat/ACTION_SEND, ClipboardManager, ConnectivityManager, BiometricPrompt, Virtual Camera, WebView (`@JavascriptInterface` and local asset Mermaid rendering), SQLite (up to 4 MiB), guest memory telemetry, database and service calls. See the [Android runtime guide](docs/android-runtime.md) for details. |
| `swift` · Swift · Wasm | iOS | [Swift source examples](docs/swift-source.md) compile to WASI with a SwiftUI adapter. |
| `compose` · Kotlin · Wasm | Android | Selected Kotlin source compiles with Compose Multiplatform and browser adapters. |
| `unity` · Unity · Web | iOS and Android | A published Unity web release runs in the tab. |
| `android` · Android 15 reference | Android | An [optional dedicated emulator](docs/android-reference.md) runs an explicitly installed APK and streams its screen through ADB and scrcpy. |

- **IPA / iOS device ZIP** inputs (`.ipa`, `.app.zip`, `-iOS-unsigned.zip`) are limited to 128 MiB and require a supported ARM64 device slice, `LC_MAIN` and chained fixups. Encrypted apps and missing framework imports can block execution. No Apple OS image is included.
- **APK** inputs are limited to 512 MiB. Use a standalone build with a launcher Activity. The browser supports up to 32 consecutive DEX files, 64 MiB each and 128 MiB total after decompression. Split installs, JNI libraries and unsupported framework calls can block execution. An exact package and APK digest match can select an installed Unity or Compose web companion. An APK stays Android-only. For a dedicated emulator, see the [reference setup](docs/android-reference.md).
- **Source and web builds** are optional. Run `npm run games` with Python 3 to fetch and verify the 13 Unity web releases. The [Compose build instructions](android/README.md) cover Thumb Potato and Couch Potato. Portable manifests can restrict `platforms` to `["android"]` or `["ios"]`. The `targets` field lists build artifacts.

## Test a device

From Home, press **D** to search all [device profiles](docs/devices.md). The catalog includes 79 iOS and 43 Android names across 57 display configurations, including iPhone Duo, iPads, Pixel Fold, Galaxy Z Fold8 and TriFold, and Android tablets. Press **U** to switch panels or **O** to rotate. App selection filters the picker to compatible devices. Explicit incompatible CLI pairs fail before switching apps.

With a supported app running, inspect its controls, capture its framebuffer and swipe up with a hold. Coordinates default to full-resolution app pixels. Normalized coordinates run from 0 to 1. The [CLI and MCP reference](docs/agent-reference.md) documents every option; exit code `0` is success, `1` is a general error, and `2` is an assertion/wait timeout.

```sh
node agent/cli.mjs wait --screen app
node agent/cli.mjs status
node agent/cli.mjs inspect --tree --bounds --json
node agent/cli.mjs screenshot /tmp/screen.png
node agent/cli.mjs screenshot /tmp/screen.png --compare /tmp/baseline.png --diff-out /tmp/diff.png
node agent/cli.mjs assert --text "Saved" --label "Done" --timeout 5000
node agent/cli.mjs batch '[{"command":"status"},{"command":"clipboard","args":{"action":"set","text":"note"}}]'
node agent/cli.mjs audit
node agent/cli.mjs swipe 0.5 0.98 0.5 0.44 --units normalized --hold 320
node agent/cli.mjs events --limit 20
node agent/cli.mjs completion bash
```

Use `touch down`, `touch move` and `touch up` for a continuous finger, `pinch` for native multi-touch zoom/rotation (`UIPinchGestureRecognizer` / `UIRotationGestureRecognizer` on iOS, `ScaleGestureDetector` / `MotionEvent` on Android), `perform <label> <action>` (`sim_perform` over MCP; `audit` is `sim_accessibility_audit`) to invoke accessibility actions reported by `inspect`, and `key` for physical/navigation keys (including `VolumeUp`, `VolumeDown`, `Mute`, `Home`, `Back`, `Recents`, `Lock`). Use `inspect --tree --bounds` for the view tree and bounds diagnostics, `wait`/`assert` for text/label/absent/count/runtime/orientation polling with structured diff payloads, `batch` (or CLI `run file.json`) for ordered macros, `network_mock` for per-session URL rules, `location --route walk|drive|run|city-loop|FILE.gpx` for GPS playback, and `completion bash|zsh|fish` for shell completions. `screenshot --framed` adds the device bezel; `--compare`/`--diff-out` compare against a baseline and write a visual diff. `performance --detailed` reports 60-frame history, p50/p95, jank/dropped frames and JS/guest memory telemetry. `shake`, `biometrics`, `motion`, `open_url`, `clipboard`, `picker_respond` (Virtual Camera sample photos), `record`, `logs`, `configure` (network profiles, locale, timezone, 24h clock, clock time, appearance, routes, accessibility, low-power mode) and `clear_data` drive device conditions and telemetry. `permission`, `push`, `notifications` and `open_notification` exercise the simulated inbox; permission requests receive callbacks, and notifications can be posted, replaced, scheduled (calendar or time-interval triggers) and cancelled. Injected APNs/FCM-shaped payloads exercise the shell and do not register a real push token or guarantee a guest notification handler.

For [agent control](docs/agent-reference.md), start `node /absolute/path/to/web-sim/agent/mcp.mjs` over stdio. MCP exposes `sim_*` tools for all 44 commands and the resources `web-sim://sessions`, `web-sim://devices` and `web-sim://active/tree`. CLI and MCP use a private local control channel in this checkout. Match the server's `PORT` and restrict access to trusted clients. `open` creates a disposable Chromium profile. See [agent platforms](docs/agent-platforms.md) for setup examples.

## Verification

Use the [iOS release guide](docs/github-ios-releases.md) to replay seven unmodified Dabble and Axolotl IPAs. The [Android release guide](docs/github-android-releases.md) covers Thumb Potato, Couch Potato, Dex and the limits of native Unity APKs. Both guides include offline runs from verified local caches. To exercise keyboard input, local catalog searches and cold restarts with your own copies of the test builds, use the [local replay runner](docs/github-android-releases.md#replay-local-apps-offline).

```sh
npm run check
npm test
npm run oil:stats
node scripts/check-docs.mjs
node --test tests/docs-and-qa-wave8.test.mjs
WEB_SIM_TEST_IPA=/path/to/Example.ipa node --test tests/runtime.test.mjs
WEB_SIM_TEST_APK=/path/to/Example.apk node --test tests/apk.test.mjs
```

The docs check validates every relative link in `README.md` and `docs/*.md` and verifies every `agent/protocol.mjs` command is documented; the Wave 8 QA test also enforces the `oil/dex/` 95% source-headroom guard against the 3 MiB ceiling.

The optional IPA check launches a supported SwiftUI guest. The APK check verifies import and DEX extraction. Independent ARM64 tests use Clang and ld64.lld when available. See [Oil modules, rebuilds and measurement](docs/oil-device.md) for the pinned compiler patch, source inventory and frame measurements. The CPU bundle comes from `@alexaltea/unicorn-js` under GPL-2.0. Rebuild the [LZFSE decoder](docs/lzfse-license.txt) with `WASI_SYSROOT=/path/to/sdk bash scripts/build-lzfse.sh`.

## License

Web Sim's original code is available under the [MIT license](LICENSE). Included components retain their own licenses. See [third-party notices and corresponding source](docs/third-party.md) for the ARM64 provider, fonts, libraries and build tools. Optional third-party apps and game releases are separate from Web Sim.
