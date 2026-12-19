# Offline Swift source examples

LiliPad Math and LiliPad Reading run as locally compiled Swift/WASI applications. Select an iPhone, iPhone Duo or iPad in Web Sim, then open **LiliPad Math** or **LiliPad Reading**. Both start at their own dashboard with an anonymous first-grade profile. No account, microphone or connection to an app service is needed.

- In **Math**, start **Count & Hop**. Tap the digits and the checkmark. A correct answer earns a star and advances after the game's delay. Two incorrect attempts reveal the answer. You can also use the keyboard's number keys.
- In **Reading**, start **Word Hop**. Read the displayed word and use **My grown-up heard it** to mark it read. The preview uses the app's assisted mode. For **Sentence Scramble**, open **Games**, scroll to **Let's build a sentence**, place the tiles and check the sentence. On a small screen, scroll the middle panel to reach the remaining tiles and buttons.

The Games tab lists all seven Math activities and six Reading activities. Progress, Rewards, Parents, profile switching, name entry and grade selection come from the original views. The first activities have end-to-end scoring tests. The remaining games have launch, hint, skip and dismissal coverage. Some short displays use a scrollable keypad or a proportionally reduced layout.

## Build from local checkouts

Use Bash, Python 3, Node with the repository's dependencies installed, a Swift compiler with a matching WebAssembly SDK, and `wasm-ld`. This checkout was tested with Swift 6.4.4 and its `wasm32-unknown-wasip1` SDK on Linux. Place the existing repositories under the ignored `.work/` directory.

| Example | Project settings | App source |
| --- | --- | --- |
| Math | `.work/LiliPad-Math/project.yml` | `.work/LiliPad-Math/LiliPadMath/` |
| Reading | `.work/LiliPad-Reading/project.yml` | `.work/LiliPad-Reading/LiliPad/` |

The build script uses `.work/swiftenv` when present. This optional shell file can set the compiler environment and the Bash arrays `args` and `link` for a local SDK installation. Otherwise put `swiftc` and `wasm-ld` on `PATH` and set `SWIFT_WASI_SDK` to the directory containing `WASI.sdk` and `swift.xctoolchain`. The script also recognizes one unpacked SDK under `.work/swift/*.artifactbundle/*/wasm32-unknown-wasip1`.

```sh
npm run build:swift
npm run build
```

To rebuild one example, run `bash scripts/build-swift.sh math` or `bash scripts/build-swift.sh reading`. The source build does no fetching. It stages inputs in a temporary directory under `.work/` and removes that directory on exit. The original checkouts stay untouched. The local server discovers each build by its manifest. Reload the app catalog after rebuilding.

Keep `public/builds/math/` and `public/builds/reading/` local and ignored. They contain private compiled code, image assets and the Reading practice library. Each manifest lists files and hashes. The browser only loads the resources for the selected build from the simulator's origin. A changed resource requires reloading the catalog.

## Runtime boundaries

1. `scripts/prepare-swift.py` stages the original Model and Views directories and the Swift chime generator. It redirects unavailable Apple imports to the compatibility module, replaces protected atomic file writes with WASI writes, and points the reading library at the virtual bundle.
2. `ios/LiliPad/Preview.swift` supplies a local entry point, profile environment and offline speech adapters. The projects' own Swift views, problem generation, library selection, answer checks, scoring, progress and asynchronous tasks execute in their Wasm reactors.
3. `ios/SwiftUI/` binds Swift's result builders, types, closures, observable objects and task executor. Numeric C ABI imports call `oil/swiftsource/` directly. Oil tracks state identities, resolves display and appearance preferences, measures and places view trees, wraps text, clips paint and inspection bounds, and handles focus, touch, drag and wheel input. A guest's custom Swift Layout or Canvas callback still runs in Swift.
4. `web/swiftsource*.ts` connects WASI, Web Sim task events, local fonts and images, Canvas 2D, Web Audio, timer wake-ups and [guest storage](storage.md). The two virtual directories expose the bundle and a private writable `/data` tree. Saved data follows the simulator tab, bundle and build revision. Restarting discards in-flight jobs and view state. Reopening the same build restores saved profile data when browser storage is available. Storage failures fall back to in-memory files for that session.

Both projects request light appearance. System dark mode still reaches Oil. The session reports the effective appearance to the simulator's status indicators. Resizing, rotating and folding update the safe area, layout and hit targets.

## Limits and checks

This compatibility layer covers the SwiftUI APIs used in these source examples. Tabs and menus use a simplified presentation. Local fonts and Lucide symbols approximate Apple typography and SF Symbols. Animations show their settled state. Photos, haptics, external links, Apple Settings, speech recognition and synthesized speech are unavailable. Speaker actions display text locally. Microphone-dependent settings stay in tap or assisted mode. Chimes use the app's generated audio when sound is enabled.

```sh
node --test tests/swiftsource*.test.mjs
node scripts/compile-oil.mjs --check swiftsource
```

Framework tests run without private inputs. App tests use the actual local builds in a Node VM with a simulated browser clock, a Canvas test double and temporary IndexedDB storage. They skip an example if its manifest is missing. After editing Oil, regenerate the checked-in module with `node scripts/compile-oil.mjs swiftsource`. If an import signature changes, rebuild both Swift reactors too.
