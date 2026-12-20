# Web Sim iOS compatibility matrix

This guide separates behavior exercised by an unchanged IPA from API checks in small ARM64 fixtures. The [runtime guide](ios-runtime.md) explains the supported executable format, installation and execution limits. Resolving an import alone gives no guarantee that every method or screen works.

The iOS library accepts unencrypted development `.ipa` files and [device application ZIPs](ios-runtime.md#install-and-launch) ending in `.app.zip` or `-iOS-unsigned.zip`. Check the runtime label when reporting a result. The checks below exercise **ARM64 · Wasm**. An exact archive match can select **Unity · Web**, which runs a separately prepared web release. [Companion tests](../tests/ipa-unity.test.mjs) check the distinction for browser and server installs.

## Unmodified IPA checks

For the public builds, run `python3 scripts/prepare-ios-releases.py --test` from the project root. Add `--offline` to require the existing cache. The [release guide](github-ios-releases.md) also gives the separate editing, persistence and keyboard test commands.

| Guest | Checks |
| --- | --- |
| Dabble 1.0.0 through 1.2.0 | All three versions open Today, reveal and hide its title on scroll and keep Settings open while unfolding the Duo and switching to a landscape iPad. |
| Dabble 1.2.0 | [Edit and restore](../tests/ios-dabble-interactions.test.mjs) to-dos, checklists, tags, areas and project headings. Exercise swipe and context actions, daily recurrence and the Logbook. Check [date handling across daylight saving](../tests/ios-services-oil-dabble.test.mjs) and [one reminder after restart and suspension](../tests/ios-dabble-worker-reminders.test.mjs). |
| Axolotl 1.0.0 through 1.3.0 | All four versions change the Notes badge from 2 to 3 and retain it after resizing. The [worker tests](../tests/ios-representable-axolotl.test.mjs) format a selected range and reopen saved Markdown. The [attachment tests](../tests/ios-axolotl-attachments.test.mjs) verify inline photos, documents, an inserted iPhone sketch and Version History across encrypted restarts. |
| Axolotl 1.3.0 | [Select and reopen notes](../tests/ios-axolotl-navigation.test.mjs) on iPhone, Duo and iPad. [Check edits, note IDs and revisions](../tests/ios-axolotl-persistence.test.mjs) after folding and two fresh launches. Cancel and reopen Sketch on iPad, then insert and restore a large drawing. |
| Cosmos development demo | Open a session, load older messages, check that the progress indicator disappears, inspect the Workers menu and switch between Preview, Changes and Terminal. The [details test](../tests/details.test.mjs) selects diff layouts, toggles wrapping and checks the next and previous change targets. Other checks send a follow-up, switch appearance and unfold the Duo. The app's own `URLProtocol` supplies the demo. |
| Tally development IPA | Tap Add one 20 times, check the label and preference at each step, reset, save five increments and launch a fresh guest. Check count, colors and viewport bounds on iPhone, both Duo panels and iPad in both appearances. |

Cosmos and [Tally](uikit.md) use optional local fixtures. Set the paths to the matching development builds before running the [stress checks](../tests/ios-real-app-stress.test.mjs) and [JIT comparisons](../tests/ios-jit-zero-bailout.test.mjs).

```sh
WEB_SIM_TEST_IPA=/path/to/Tally.ipa \
WEB_SIM_TEST_DEMO_IPA=/path/to/demo.ipa \
  node --test tests/ios-real-app-stress.test.mjs tests/ios-jit-zero-bailout.test.mjs
```

The stress checks report guest timings and verify archive and executable hashes. The JIT tests require zero fallbacks along specific paths. Other inputs can take a Unicorn step or reach an unsupported API. Node checks use simulated browser services, including IndexedDB for encrypted restarts. Measure [browser frame delivery and input latency](oil-device.md#time-interactions-during-a-sample) separately.

## Runtime and UI coverage

The module links point to handwritten code. The [build guide](oil-device.md#build-and-verify) explains how to regenerate the corresponding Wasm bindings.

When you switch apps, the [worker](../oil/guestworker/00-session.oil) pauses display updates, view tasks and timers. A short sleep or dispatch already scheduled outside a view can finish once, allowing a pending save to complete. New waits stay parked until the app returns to the foreground. The worker resumes eligible overdue waits once and ignores stale browser callbacks. See the [pause and autosave tests](../tests/guestworker.test.mjs).

| Subsystem | Implementation | Exercised behavior and limits |
| --- | --- | --- |
| Mach-O and ARM64 | [Loader](../oil/macho), [JIT](../oil/jit), [machine](../oil/machine), [CPU adapter](../runtime/ios/cpu.mjs) | Plain ARM64 device slices with `LC_MAIN` and supported chained fixups. [Differential tests](../tests/ios-jit-oil-differential.test.mjs) compare guest registers and memory with Unicorn. [Budget tests](../tests/ios-cpu-oil.test.mjs) include a branch to itself. |
| Swift | [Swift runtime](../oil/swift), [adapter](../runtime/ios/swift.mjs), [Codable](../runtime/ios/codable.mjs) | Metadata, value witnesses, tuples, collections, JSON containers, continuations and task groups. [Runtime regressions](../tests/ios-dabble-interactions-runtime.test.mjs) cover optionals, dictionary collisions and delayed captures. |
| SwiftUI and Observation | [Views](../oil/views), [body replay](../oil/views/memo.oil), [adapter](../runtime/ios/swiftui.mjs) | State, bindings, environment, focus, observation, navigation, lists, tasks, sheets, menus and controls. [Replay tests](../tests/ios-swiftui-oil.test.mjs) check dependency invalidation, action identity and cancellation. |
| SwiftUI picker and scroll controls | [Tagged choices](../oil/views/controls.oil), [reader IDs](../oil/views/scroll-ids.oil) | [Target tests](../tests/ios-scroll-targets.test.mjs) check string-tagged labels, 64-bit integer row IDs, anchors and isolation between readers. A replaced reader cannot scroll its successor. |
| UIKit and text input | [UIKit](../oil/uikit), [view messages](../oil/uiview), [representables](../oil/views/representable.oil), [Canvas adapter](../web/ios-uikit.ts) | Guest controllers, common controls, constraints and gestures. SwiftUI can host supported `UIViewRepresentable` text views. [Editor tests](../tests/ios-split-presentation.test.mjs) use UTF-16 ranges for caret placement, selection and accessory taps. |
| Layout and presentation | [Drawing](../oil/iosdraw), [input](../oil/iosui), [glass modifiers](../oil/views/glass.oil), [paint](../web/paint.ts) | Split columns, scroll ownership, edge gestures, [keyboard-aware sheets](../tests/ios-editable-sheet.test.mjs), menu sections and simulated glass effects. Some [presentation modifiers](../tests/ios26-swiftui-glass.test.mjs) preserve their content without reproducing the native effect. |
| Core Graphics and text | [Graphics](../oil/graphics), [attributed strings](../oil/foundation), [text layout](../web/ios-text.ts) | Paths, transforms, clipping, rendering, image codecs and [attributed text edits](../tests/ios-foundation-oil.test.mjs). The browser supplies fonts and text metrics. |
| Inline attachments and drawing | [Text attachments](../oil/foundation/text-attachments.oil), [PencilKit](../oil/pencilkit), [browser input](../web/ios-pencil.ts) | Image previews occupy one UTF-16 position each. [Canvas tests](../tests/ios-pencilkit.test.mjs) cover monochrome strokes, cropped snapshots and [drawing limits](ios-runtime.md#attachments-and-sketches). The simulator does not reproduce Apple Pencil hardware or the full tool palette. |
| Core Animation and SpriteKit | [QuartzCore](../oil/quartz), [SpriteKit](../oil/spritekit), [motion](../oil/motion), [worker clock](../oil/guestworker/motion.oil) | Layer interpolation, display links, visible scene updates, action groups, physics and projected touches. [ARM64 worker tests](../tests/ios-motion-integration.test.mjs) cover scene replacement, pause and idle behavior. |
| Audio and haptics | [Guest audio](../oil/iosaudio), [host policy](../oil/audiohost), [browser adapter](../web/ios-audio.ts) | Player and node state, completion callbacks, speech synthesis and haptic requests. [Host tests](../tests/ios-audio-oil-host.test.mjs) use substitutes for Web Audio and optional browser feedback. |

## Frameworks and storage

| Subsystem | Implementation | Exercised behavior and limits |
| --- | --- | --- |
| Foundation | [Foundation](../oil/foundation), [calendar and numbers](../oil/iosservices), [host bridge](../runtime/ios/foundation.mjs) | Guest files, URLs, preferences, Unicode, notifications, timers, simulated keychain, Gregorian calendar arithmetic and localized formatting. [DatePicker](../tests/ios-swiftui-oil-calendar.test.mjs) uses the guest time zone for date-only input. |
| UserNotifications | [Local requests](../oil/foundation/local-notices.oil), [calendar scheduling](../oil/foundation/calendar-notices.oil) | [Tests](../tests/local-notifications.test.mjs) check permission, immediate delivery, up to 64 pending one-time calendar reminders, replacement and cancellation. Timers belong to the running guest. Repeating triggers, time-interval triggers and APNs are unavailable. |
| SQLite C API | [SQL engine](../oil/sqlite), [guest adapter](../runtime/ios/sqlite3.mjs) | Prepared statements, binds, predicates, joins, ordering, aggregates, transactions and savepoints. [Persistence tests](../tests/ios-sqlite-oil.test.mjs) cover rollback and stable version 1 records. SQL is a subset. Native SQLite disk images are unsupported. |
| Combine, SwiftData and Core Data | [Combine](../oil/combine), [model stores](../oil/swiftdata), [worker state](../web/ios-state.mjs) | [ARM64 fixtures](../tests/ios-data-oil-guest.test.mjs) exercise publishers, operators, predicates, fetches and cross-context saves. [Worker tests](../tests/ios-data-oil-persistence.test.mjs) check restoration before launch, read-only handling, in-memory isolation and retries. The seven public IPAs exercise other persistence paths. |
| File types and photo selection | [File types](../oil/filetypes), [browser picker](../web/file-picker.ts) | Type conformance and tags, filters, provider callbacks, cancellation and [byte ownership](../tests/ios-filetypes-oil-guest.test.mjs). The picker only returns files the user supplies. |
| Network | [Network](../oil/network), [transport](transport.md) | URLSession can use guest URLProtocol handlers or the gateway. [WebSocket tests](../tests/ios-services-websocket.test.mjs) cover message order and cancellation. [Network.framework](../tests/ios-network-oil.test.mjs) supports path changes, guest-local Bonjour, listeners and connections or an explicitly supplied transport. |
| CryptoKit | [Oil dispatch](../oil/cryptokit), [host adapter](../runtime/ios/cryptokit.mjs) | Selected Swift and Objective-C calls use the Noble libraries for hashes, HMAC, HKDF, AES-GCM, ChaCha20-Poly1305, Ed25519 and X25519. [Provider tests](../tests/ios-cryptokit-provider.test.mjs) check interoperability and byte ownership. Random bytes require a secure platform source. |
| WebKit and SafariServices | [WebView](../oil/webview), [iframe adapter](../web/ios-webview.ts) | Navigation policy, history, script messages and callbacks. [ARM64 checks](../tests/ios-webview-oil-guest.test.mjs) cover retained objects. [Frame tests](../tests/ios-webview-oil.test.mjs) use DOM substitutes. |
| Location, StoreKit and device services | [Service modules](../oil/iosservices) | [Tests](../tests/ios-services-oil.test.mjs) cover simulated location fixes, geocoding, motion samples, sandbox transactions, local authentication prompts and GameKit callbacks. No physical sensors, biometrics or purchases are required. |
| AppIntents, Speech, EventKit, Quick Look and availability | [Views](../oil/views), [framework tests](../tests/ios26-swiftui-glass.test.mjs), [capability tests](../tests/ios-visionkit.test.mjs) | Supported intent metadata and registration, a guest-local calendar and a preview of the current item. The system Shortcuts destination, speech recognition, Foundation Models inference and VisionKit scanning report unavailable. [Vision text requests](../tests/ios-representable.test.mjs) return no observations and leave camera permission unchanged. |

## Historical framework audit

A source audit counted imports across 11 native Swift apps. The counts describe the repositories at the time of the audit and do not track subsequent releases. Use them to prioritize API tests. The table below lists the public apps from that sample. The original target versions and file counts are retained for context.

| Public repository | Minimum iOS | Swift files | What to check |
| --- | :---: | ---: | --- |
| `shattter` | 26.0 | 20 | Exercise the UIKit scene, audio and motion input together on a release build. |
| `dabble` | 18.0 | 69 | Repeat the offline task flows above. Check synchronization separately. |
| `slip` | 17.0 | 36 | Verify the SwiftNIO socket requirements. Guest-local Network.framework listeners alone cannot demonstrate peer transfers. |
| `axolotl` | 17.0 | 36 | Repeat the Markdown flows above. Check attachments, scanning and sync separately. |
| `couch-potato` | 26.0 | 39 | Check a native SwiftData store and fallback behavior when CloudKit or Spotlight is unavailable. |
| `thumb-potato` | 26.0 | 33 | Check the native SwiftData model, calendar permissions and cloud fallback. |
| `jarvis` | 26.0 | 91 | Check background execution, Accelerate and on-device inference requirements. |

The [Android guide](github-android-releases.md) covers separate APK builds of Thumb Potato and Couch Potato. Native Swift builds have different runtime dependencies. Unity games such as `big-tangle`, `moonwick`, `silt-and-steel` and `ebbfall` use their [Web exports](../scripts/prepare-games.py) in the [Unity host](../web/unity.ts). Running those exports provides no evidence of native `UnityFramework` or Metal support.

### Import frequency across all 11 apps

| Framework | Apps | Swift files | Current scope |
| --- | ---: | ---: | --- |
| `Foundation` | 11 | 205 | Selected Foundation symbols and classes |
| `SwiftUI` | 11 | 198 | Body evaluation, layout and controls |
| `UIKit` | 11 | 42 | Programmatic views and controllers |
| `Observation` | 10 | 46 | Tracked reads and invalidation |
| `UniformTypeIdentifiers` | 8 | 20 | Type lookup, conformance and tag resolution |
| `AVFoundation` | 6 | 24 | Selected playback and audio engine calls |
| `UserNotifications` | 5 | 5 | Simulated inbox, immediate notifications and one-time local calendar reminders |
| `ImageIO` | 5 | 7 | Supported image decoders |
| `SwiftData` | 4 | 64 | Local models and durable saves |
| `CoreGraphics` | 4 | 16 | Paths, bitmap contexts and drawing |
| `Security` | 4 | 4 | Simulated keychain operations |
| `Network` | 4 | 6 | Simulated paths, peer discovery and local connections |
| `PhotosUI` | 4 | 4 | Picker filters and item providers |
| `CryptoKit` / `Crypto` | 4 | 12 | Selected CryptoKit primitives |
| `Speech` | 3 | 4 | Simulated authorization and an unavailable recognizer |
| `AppIntents` | 3 | 7 | Metadata, registration and local callbacks |
| `CoreHaptics` | 2 | 2 | Optional browser feedback |
| `CoreMotion` | 2 | 2 | Synthetic sensor samples |
| `CoreData` | 2 | 2 | Local contexts, fetches and store descriptions |
| `OSLog` / `os` | 2 | 6 | Guest logging |
| `QuickLook` / `QuickLookThumbnailing` | 2 | 4 | Current preview item and dismissal |
| `EventKit` | 2 | 2 | Per-guest calendars and events |
| `CloudKit` | 2 | 2 | Cloud sync unavailable |
| `Accelerate` | 2 | 6 | No general vector or DSP implementation |
| `FoundationModels` | 2 | 3 | Model reports unavailable |
| `QuartzCore` (`CALayer`/CA) | 1 | 8 | Layer animation and display links |
| `WebKit` & `SafariServices` | 1 | 4 | Navigation delegates and iframe state |
| `LocalAuthentication` | 1 | 1 | Simulated authentication prompts |
| `AuthenticationServices` | 1 | 2 | Browser sign-in with confirmation |
| `CommonCrypto` | 1 | 1 | Selected hash, HMAC and key derivation functions |
| `SQLite3` | 1 | 1 | SQL subset and typed records |
| `BackgroundTasks` | 1 | 1 | No system background scheduler |
| `CoreSpotlight` | 1 | 2 | No system search index |
| `CoreTransferable` | 1 | 1 | Selected picker transfers only |
| `Metal` / `MetalKit` | 1 | 2 | No native Metal pipeline |
| `Vision` / `VisionKit` / `PencilKit` / `CoreImage` | 1 | 4 | Bounded PencilKit strokes and image snapshots. Vision recognition and VisionKit scanning are unavailable. |
