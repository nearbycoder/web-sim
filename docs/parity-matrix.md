# Capability parity matrix

This matrix compares the four ways to use Web Sim at a glance:

- **iOS runtime** — the ARM64 · Wasm guest engine (`.ipa`, `.app.zip`,
  `-iOS-unsigned.zip`). It can run inside either Host Simulator or Browser
  Studio; cells here describe the guest platform.
- **Android runtime** — the DEX · Oil/Wasm guest engine (standalone `.apk`).
- **Host Simulator** — the desktop executable or `npm run dev` browser tab:
  local Node server, server/CLI library, gateway, CLI/MCP, full Inspector and
  desktop-only host features.
- **Browser Studio** — the hosted static Studio in `studio/` on GitHub Pages:
  browser-only import and execution, offline guest transport, IndexedDB state
  and six built-in examples.

Legend: **Yes** = supported, **Partial** = supported with the stated limit,
**No** = not available. Always verify final pixels, hardware behavior and
platform integrations on real devices. See the [iOS runtime](ios-runtime.md),
[Android runtime](android-runtime.md), [inspector](inspector.md),
[shortcuts](shortcuts.md), [troubleshooting](troubleshooting.md) and
[site guide](site.md) for detail.

## Execution, packaging and libraries

| Capability | iOS runtime | Android runtime | Host Simulator | Browser Studio |
| --- | --- | --- | --- | --- |
| Import iOS `.ipa` / `.app.zip` / `-iOS-unsigned.zip` | **Yes** — ARM64, `LC_MAIN`, chained fixups, ≤128 MiB | No | **Yes** — browser drop, server library, CLI/MCP install | **Yes** — local file read in browser worker; six examples included |
| Import Android `.apk` | No | **Yes** — standalone launcher, ≤512 MiB, ≤32 DEX / 128 MiB total | **Yes** — browser drop, server library, CLI/MCP install | **Yes** — local file read in browser worker; examples included |
| Local/server build library | Guest | Guest | **Yes** — server library persists in `WEB_SIM_HOME`/data folder | **Partial** — current-tab imports only; rechoose after reload, no server library |
| Source/web runtimes | Swift/WASI source | Compose Kotlin/Wasm, Unity web companion | **Yes** — Swift, Compose, Unity plus optional Android reference emulator | **No** for custom source builds; packaged/runtime allowlist only |
| Split APK / native library apps | No | No — fails at unsupported native calls | **Partial** — optional reference emulator can install public standalone APKs | No |
| Guest network gateway | **Yes** — `URLSession`/`URLProtocol` + gateway (Host) | **Yes** — `HttpsURLConnection`, OkHttp GET (Host) | **Yes** — local `/api/http` gateway with optional `WEB_SIM_HTTP_ORIGINS` | **No** — offline transport; requests fail `-1009` |
| Offline static hosting | **Partial** — examples bundled with installed engines | **Partial** — examples bundled with installed engines | **No** — requires local server/browser | **Yes** — guests, runtime assets and examples load from static host |

## Devices, display and visual testing

| Capability | iOS runtime | Android runtime | Host Simulator | Browser Studio |
| --- | --- | --- | --- | --- |
| Device profile catalog | **Yes** — iPhone, iPhone Duo, iPad profiles | **Yes** — phones, foldables, tablets, Android DPI | **Yes** — both catalogs and search (`D`, `devices`) | **Yes** — profile per selected platform |
| Rotate, fold and hinge panels | **Yes** — safe areas/layout update live | **Yes** — foldable panels and hinge angle | **Yes** — `O`/`U`, CLI/MCP `rotate`/`fold` | **Yes** — quick controls, dock, `O`/`U`; test steps and simulator expose fold state and hinge angle |
| Dynamic Island, Control Center / Quick Settings | **Yes** — island devices + Control Center | **Yes** — Quick Settings | **Yes** — interactive island, notifications, system pages | **No** — no simulated system shell/island chrome |
| Safe-area overlay and 8pt/8dp grid | **Yes** — generated from display insets | **Yes** — dp units and fold creases | **Yes** — bands, 8/32 grid, axes, creases, physical unit labels | **Partial** — safe-area percentage bands only |
| Vision deficiency filters | Guest-independent | Guest-independent | **Yes** — six modes, screen-only filter, persisted | **No** |
| Multi-device comparison presets | Guest-independent | Guest-independent | **Yes** — compact/large/tablet/Android switcher with delta summary | **Partial** — device picker, palette and shareable URL; no comparison presets/delta strip |
| Device controls (appearance, Dynamic Type, motion, location, locale, 24h, shake, biometrics) | **Yes** — guest receives configuration | **Yes** — guest receives configuration | **Yes** — full controls, custom locations/GPX routes, clock time, accessibility, biometric update events | **Partial** — appearance, font presets, Reduce Motion, location presets/custom and routes, locale, 24h, shake, biometric match/fail; network fixed offline |
| Screenshots | Framebuffer source | Framebuffer source | **Yes** — raw, framed bezel, copy, CLI `--compare`/`--diff-out` | **Partial** — save/copy raw PNG; no framed compare |
| Screen recording | Framebuffer source | Framebuffer source | **Yes** — WebM/PNG strip, pause/resume, island indicator, CLI `record` | **No** |

## Input, automation and testing

| Capability | iOS runtime | Android runtime | Host Simulator | Browser Studio |
| --- | --- | --- | --- | --- |
| Tap, long-press, swipe, drag, wheel, keys, text | **Yes** | **Yes** | **Yes** — CLI/MCP and pointer/wheel/keyboard | **Yes** — pointer/wheel/keyboard + test runner |
| Native pinch/rotate and multi-touch | **Yes** — pinch/rotation recognizers, multi-touch | **Yes** — `MotionEvent`, `ScaleGestureDetector` | **Yes** — Alt+drag, Alt+Shift+drag, CLI `pinch`/`touch --finger 2` | **Partial** — touch pointer input; no Alt+drag native pinch gesture |
| Soft Keyboard | **Yes** — full predictive bar, emoji, accents, scrub, hold-repeat | **Yes** — when a guest field is focused; same full keyboard | **Yes** — toolbar/`Ctrl+Shift+K`; Studio-hosted desktop path | **Partial** — basic letters/symbols, shift, backspace, space, return; no predictive/accents/scrub |
| CLI and MCP agent (44 commands) | Available when run in Host Simulator | Available when run in Host Simulator | **Yes** — `agent/cli.mjs`, `agent/mcp.mjs`, desktop `web-sim mcp --serve`; MCP resources | **No** |
| Assertions, waits, batch, audit, network mock, route playback | Available when run in Host Simulator | Available when run in Host Simulator | **Yes** — `wait`, `assert`, `batch`/`run`, `audit`, `network_mock`, `location` | **Partial** — `.websim` test editor (`expect`, waits, tap/type/swipe/rotate/fold/etc.); no CLI/MCP batch/audit/mock/GPX playback |
| Exit codes and shell completions | — | — | **Yes** — 0/1/2, `completion bash\|zsh\|fish` | — |
| Repeatable test editor | — | — | **No dedicated editor**; CLI `run`, batch, MCP | **Yes** — up to 80 steps/16,384 characters, save/load `.websim`, Ctrl/⌘+Enter |
| App info, metadata and build preflight | Import metadata | Import metadata | **Yes** — library build info, runtime/platform labels | **Yes** — preflight platform/size/format, App Info/entitlements |

## Developer tools

| Capability | iOS runtime | Android runtime | Host Simulator | Browser Studio |
| --- | --- | --- | --- | --- |
| Developer Inspector · Console | Events via agent | Events via agent | **Yes** — filter/category, severity chips, Copy JSON, Export JSON/.log | **Partial** — mini drawer All/Console/Network, clear, limited event list |
| Developer Inspector · Network | Traffic via agent | Traffic via agent | **Yes** — method/status/URL filters, detail drawer, headers, response preview, Copy as cURL | **Partial** — mini Network log channel only; guests offline |
| Developer Inspector · Layout | Accessible controls | Accessible controls | **Yes** — bounds overlay, control list, crosshair picker, safe-area/8pt grid | **Partial** — Inspect controls list and tap-to-insert steps, layout bounds overlay |
| Developer Inspector · Performance | Frame/memory telemetry | Frame/guest memory telemetry | **Yes** — 60-frame sparkline, jank >16.7/33.3 ms, guest/paint/idle breakdown, CSV/JSON, `performance --detailed` | **No** — no profiler drawer or frame metrics UI |
| Accessibility audit | Host tooling | Host tooling | **Yes** — `audit`/`sim_accessibility_audit` | **Partial** — Inspect list; no audit report |
| Saved data inspection | Encrypted record fields | Encrypted record fields | **Yes** — selected settings/file metadata, clear app data, Snapshot export/import | **Yes** — Data panel metadata, clear, Snapshot export/import (v2 envelope, same validation) |
| Shareable workspace links | — | — | **Partial** — workspace preferences in localStorage; no URL state copy | **Yes** — device/theme/orientation/tab/app/inspector query round-trip |
| Vision/profiler workspace persistence | — | — | **Yes** — workspace preferences store inspector, safe area and vision filter | **Partial** — URL/device preferences; Data/step state tab-scoped |

## Guest platform capabilities

| Capability | iOS runtime | Android runtime | Host Simulator | Browser Studio |
| --- | --- | --- | --- | --- |
| UI framework breadth | **Yes** — SwiftUI (incl. Grid/ViewThatFits/AsyncImage phases, RTL, searchable/redacted/badges/dialog) + UIKit (tables editing, text views, pickers, context menus, color well, large titles, tab badges, RTL) | **Yes** — Material 3 dialogs/sheets, Snackbar/PopupMenu, lists/RecyclerView, ViewPager2/TabLayout, Chip/Group, nav badges, FABs, date/time pickers | Same guest engines | Same guest engines with listed host limits |
| System/framework services | **Yes** — SQLite, Combine, CryptoKit P384/P521, Foundation regex/ISO8601/DateComponents, CoreAnimation/SpriteKit/PencilKit/Audio, ARM64 JIT | **Yes** — DEX 039, SQLite, files/preferences, Keystore, Activity/Fragment, connectivity, clipboard, share, biometrics, WebView (desktop host) | Same guest engines + host adapters | Same guest engines, offline transport |
| Guest persistence/restart | **Yes** — prefs, keychain, files, cookies, SwiftData/Core Data, SQLite records | **Yes** — SharedPreferences, private files/cache, SQLite, cookies, software Keystore | **Yes** — encrypted IndexedDB + Snapshot v2 (v1 import) | **Yes** — same IndexedDB/snapshot code in the tab origin; browser policy may evict |
| Notifications and local reminders | **Yes** — permission, inbox, immediate, calendar/time-interval (≤64 pending) | **Yes** — permission, notification channel/inbox, scheduled work (Alarm/JobScheduler support) | **Yes** — inbox UI, `push`, `permission`, `notifications`, `open_notification` | **Partial** — permission prompt simulation; no push injection or full inbox UI |
| Clipboard | **Yes** — per-guest pasteboard, copy/ShareLink | **Yes** — `ClipboardManager`/`ClipData` | **Yes** — shared simulated clipboard + `clipboard` command/events | **Partial** — guest clipboard in session; no host CLI bridge |
| Biometrics | **Yes** — Face ID/Touch ID prompt (match/fail/cancel) | **Yes** — AndroidX/platform BioPrompt, enrollment state | **Yes** — `biometrics --enrolled/--match/--fail/--cancel`, control tiles | **Partial** — match/fail buttons; enrollment/cancel state not exposed in controls |
| File/photo pickers + Virtual Camera | **Yes** — picker limits, sample photos, EXIF 1–8 | **Yes** — documents/media/images, same sample photos | **Yes** — browser prompt + `picker_respond` samples/files/cancel | **No** — external picker host disabled on hosted build |
| Embedded WebView | **Yes** — WKWebView/WebView(page), JS bridge (Host desktop) | **Yes** — WebView, `@JavascriptInterface`, local assets (Host desktop) | **Yes** — sandboxed iframes, script messages, Mermaid assets | **No** — no native WebView host on static build |
| Browser sign-in | **Yes** — confirmation + return link/PKCE (Host) | **Yes** — implicit HTTPS VIEW intent/PKCE return (Host) | **Yes** — browser sign-in flow and return handling | **No** — offline and no external auth flow |
| Screenshot/compare, recording, framed bezel | Source only | Source only | **Yes** — CLI/MCP `screenshot --framed/--compare/--diff-out`, `record` | **Partial** — raw screenshot/copy only |
| Android reference emulator | — | **Yes** — optional explicit reference mode (`npm run android`) | **Yes** — Host only; one tab at a time, 45 fps stream | **No** |
| Desktop-only OS integration | — | — | **Yes** — private control socket, server library, gateway, Desktop download packaging | **No** — static browser-only |
