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
| Cosmos development demo | Open a session, load older messages, check that the progress indicator disappears, inspect the Workers menu and switch between Preview, Changes and Terminal. The [details test](../tests/details.test.mjs) selects diff layouts, toggles wrapping and checks the next and previous change targets. The [Mermaid tests](../tests/cosmos-mermaid-e2e.test.mjs) verify live `sequenceDiagram` rendering via offscreen `WKWebView` + `callAsyncJavaScript` into `SVGView` (and on Android via `readAsset` / `file:///android_asset/mermaid/` and `CosmosMermaid.done`). Other checks send a follow-up, switch appearance and unfold the Duo. The app's own `URLProtocol` supplies the demo. |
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

When you switch apps, the [worker](../blood/) pauses display updates, view tasks and timers. A short sleep or dispatch already scheduled outside a view can finish once, allowing a pending save to complete. New waits stay parked until the app returns to the foreground. The worker resumes eligible overdue waits once and ignores stale browser callbacks. See the [pause and autosave tests](../tests/guestworker.test.mjs).

| Subsystem | Implementation | Exercised behavior and limits |
| --- | --- | --- |
| Mach-O and ARM64 | [Loader](../blood/), [JIT](../blood/), [machine](../blood/), [CPU adapter](../runtime/ios/cpu.mjs) | Plain ARM64 device slices with `LC_MAIN` and supported chained fixups. JIT lowerings include scalar bit operations (`CLZ`/`CLS`/`RBIT`/`REV`/`REV16`/`REV32`/`EXTR`), all `CSEL`/`CSINC`/`CSINV`/`CSNEG` conditions and unscaled signed-offset `LDUR`/`STUR` loads/stores; telemetry exposes dispatch hits, cache evictions, adaptive hotness gating above 80% occupancy and a bailout opcode histogram, and budget errors carry a structured `EXECUTION_BUDGET` diagnostic with recovery on the next begin. [Differential tests](../tests/ios-jit-oil-differential.test.mjs) compare guest registers and memory with Unicorn; [Wave 8 JIT/performance tests](../tests/ios-jit-perf-wave8.test.mjs) cover the new lowerings, telemetry and worker coalescing; [budget tests](../tests/ios-cpu-oil.test.mjs) include a branch to itself. |
| Swift | [Swift runtime](../blood/), [adapter](../runtime/ios/swift.mjs), [Codable](../runtime/ios/codable.mjs) | Metadata, value witnesses, tuples, collections, JSON containers, continuations and task groups. [Runtime regressions](../tests/ios-dabble-interactions-runtime.test.mjs) cover optionals, dictionary collisions and delayed captures. |
| SwiftUI and Observation | [Views](../blood/), [body replay](../blood/), [adapter](../runtime/ios/swiftui.mjs) | State, bindings, environment, focus, observation, navigation, lists, tasks, sheets, menus, controls, structured containers (`HStack` + `Spacer`, `ZStack`, `LazyVGrid`, `Grid`/`GridRow` spans and column alignment, `ViewThatFits`), `PageTabViewStyle`, `withAnimation` interpolation (snapping when `reduceMotion` is enabled), `ColorPicker`, `TimelineView`, and Swift Charts (`BarMark`, `LineMark`, `PointMark`, `AreaMark`). Wave 7–8 adds `AsyncImage` phase closures with transaction fade-in, RTL split-view/stepper/directional-SF-symbol mirroring, `.badge` count pills, `.searchable` clear/cancel, `.redacted` skeletons, nine-point `.overlay`/`.background` builders, grouped `.confirmationDialog` action sheets and `DismissAction` routing. [Replay tests](../tests/ios-swiftui-oil.test.mjs) check dependency invalidation, action identity and cancellation; [Wave 7 controls](../tests/ios-swiftui-controls-wave7.test.mjs) and [Wave 8 SwiftUI tests](../tests/ios-swiftui-wave8.test.mjs) cover the additions. |
| SwiftUI picker and scroll controls | [Tagged choices](../blood/), [reader IDs](../blood/) | [Target tests](../tests/ios-scroll-targets.test.mjs) check string-tagged labels, 64-bit integer row IDs, anchors and isolation between readers. A replaced reader cannot scroll its successor. |
| UIKit and text input | [UIKit](../blood/), [view messages](../blood/), [representables](../blood/), [Canvas adapter](../web/ios-uikit.ts) | Guest controllers (`UINavigationController` with `prefersLargeTitles`, `UITabBarController` with `UITabBarItem` badges, `UIAlertController`, `UIActivityViewController` Share Sheet), `UICollectionView` (flow layout, horizontal/vertical scroll, item selection), `UITableView` (sections, swipe actions, refresh, editing minus/confirm delete and reorder handle), controls (`UISegmentedControl`, `UISlider`, `UITextField`, `UITextView`, `UISearchBar`, `UIDatePicker`, `UIPickerView`, `UIStepper`, `UIPageControl`, `UISwitch`, `UIStackView` custom spacing/margins, `UIColorWell`/`UIColorPickerViewController`, `UIScrollView` interactive scrolling, `UIVisualEffectView` + `UIBlurEffect`), `UIContextMenuInteraction` (`UIMenu`/`UIAction`), `UIView.drawRect:`, Auto Layout constraints, `UITapGestureRecognizer`, `UIPinchGestureRecognizer` / `UIRotationGestureRecognizer` multi-touch delivery, RTL mirroring via `semanticContentAttribute` for horizontal stacks, table cells and navigation items, and `UIView.animateWithDuration:`. SwiftUI can host supported `UIViewRepresentable` text views. [Editor tests](../tests/ios-split-presentation.test.mjs) use UTF-16 ranges for caret placement, selection and accessory taps; [table tests](../tests/ios-uikit-table-wave7.test.mjs) and [UIKit Wave 8 tests](../tests/ios-uikit-wave8.test.mjs) cover the added controllers and controls. |
| Layout and presentation | [Drawing](../blood/), [input](../blood/), [glass modifiers](../blood/), [paint](../web/paint.ts) | Split columns (including RTL `NavigationSplitView` mirroring and directional SF symbols), scroll ownership, edge gestures, [keyboard-aware sheets](../tests/ios-editable-sheet.test.mjs), menu sections, grouped confirmation/action sheets (`confirmationDialog` with separate glass cards and cancel pinned below actions), visual modifiers (padding, frame, foregroundStyle/tint, background, overlay/background nine-point alignment, cornerRadius, clipShape, fontWeight, opacity), `.redacted` skeletons and simulated glass effects. Some [presentation modifiers](../tests/ios26-swiftui-glass.test.mjs) preserve their content without reproducing the native effect. |
| Core Graphics and text | [Graphics](../blood/), [attributed strings](../blood/), [text layout](../web/ios-text.ts) | Paths, transforms, clipping, `CGBlendMode` compositing, line caps/joins/miter limits/dashes, multi-stop `CGGradient` locations and before/after draw options (plus PDF `/Extend`), shadows across gstate save/restore, `CGPathCreateCopyByStrokingPath` outlines with caps/joins/miter fallback, Type 2 & Type 3 PDF `/Shading` dictionaries, rendering, image codecs and [attributed text edits](../tests/ios-foundation-oil.test.mjs). The browser supplies fonts and text metrics; [Wave 8 graphics tests](../tests/ios-media-graphics-wave8.test.mjs) cover the additions. |
| Inline attachments and drawing | [Text attachments](../blood/), [PencilKit](../blood/), [browser input](../web/ios-pencil.ts) | Image previews occupy one UTF-16 position each. [PencilKit tests](../tests/ios-pencilkit-graphics-parity.test.mjs) cover `PKInkingTool` (color, width, `inkType`), `PKEraserTool` (vector and bitmap erasing), `PKToolPicker` syncing, `PKCanvasView` undo/redo, `PKDrawing` serialization, and [drawing limits](ios-runtime.md#attachments-and-sketches). Wave 8 adds pen/marker/pencil ink styles, Catmull-Rom smoothing, translucent square marker and pencil grain metadata ([tests](../tests/ios-media-graphics-wave8.test.mjs)). The simulator does not reproduce Apple Pencil hardware. |
| Core Animation and SpriteKit | [QuartzCore](../blood/), [UIKit layers](../blood/), [SpriteKit](../blood/), [motion](../blood/), [worker clock](../blood/) | `CALayer`, `CAGradientLayer`, `CAShapeLayer`, `CATextLayer`, layer interpolation, display links, `CAKeyframeAnimation` values/keyTimes/calculation modes, `CAAnimationGroup`, damped `CASpringAnimation`, `CAReplicatorLayer`, `SKSpriteNode` textures/`colorBlendFactor`, `SKShapeNode`, `SKLabelNode` (stroke/fill/glow/multiline alignment), `SKEmitterNode` particle simulation, `SKCameraNode`, `SKAction` (`customActionWithDuration:actionBlock:`, `animateWithTextures:`, `setTexture:`, `colorizeWithColor:`), `SKPhysicsWorld` queries (`bodyAtPoint:`, `bodyAlongRayStart:end:`), `SKPhysicsContactDelegate` contact-test bit masks, `SKPhysicsJointPin`/`Spring`, and projected touches. [ARM64 worker tests](../tests/ios-motion-integration.test.mjs) cover scene replacement, pause and idle behavior; [Wave 8 media tests](../tests/ios-media-graphics-wave8.test.mjs) cover the new animation and SpriteKit paths. |
| Audio and haptics | [Guest audio](../blood/), [host policy](../blood/), [browser adapter](../web/ios-audio.ts) | `AVAudioPlayer` (rate, loops, `currentTime`, PCM metering, `pan` routed through Web Audio `StereoPannerNode`), `AVAudioFile.readIntoBuffer:error:` WAV decoding, `AVAudioPlayerNode`, `AVAudioSession` route/output-volume/secondary-audio-hint queries, `AVSpeechSynthesisVoice.speechVoices()` callbacks, and haptic requests. [Host tests](../tests/ios-audio-oil-host.test.mjs) use substitutes for Web Audio and optional browser feedback; [Wave 8 media tests](../tests/ios-media-graphics-wave8.test.mjs) cover pan and audio session queries. |

## Frameworks and storage

| Subsystem | Implementation | Exercised behavior and limits |
| --- | --- | --- |
| Foundation | [Foundation](../blood/), [calendar and numbers](../blood/), [host bridge](../runtime/ios/foundation.mjs) | Guest files, URLs, `NSBundle.bundleWithPath:` / `bundleWithURL:`, `NSURLCache` / `NSCachedURLResponse` capacity eviction, preferences, Unicode, notifications, timers, Keychain `SecItem*` (`SecItemAdd`/`CopyMatching`/`Update`/`Delete` with extended attributes and restart snapshots), Gregorian calendar arithmetic and localized formatting, `NSRegularExpression` capture groups and `$n`/`\n` replacement templates, `NSISO8601DateFormatter` fractional seconds, and `DateComponentsFormatter` positional/abbreviated durations. [DatePicker](../tests/ios-swiftui-oil-calendar.test.mjs) uses the guest time zone for date-only input; [Wave 8 framework tests](../tests/ios-frameworks-wave8.test.mjs) cover the regex and formatter additions. |
| UserNotifications | [Local requests](../blood/), [calendar scheduling](../blood/) | [Tests](../tests/local-notifications.test.mjs) check permission, immediate delivery, up to 64 pending `UNTimeIntervalNotificationTrigger` and `UNCalendarNotificationTrigger` (one-shot, repeating, and partial `NSDateComponents`) reminders, replacement and cancellation. APNs remote registration and delivery while the simulator is closed are unavailable. |
| SQLite C API | [SQL engine](../blood/), [guest adapter](../runtime/ios/sqlite3.mjs) | Prepared statements, binds, predicates, joins, ordering, aggregates, transactions, savepoints, `FOREIGN KEY` (`ON DELETE`/`ON UPDATE` `CASCADE`/`SET NULL`/`SET DEFAULT`/`RESTRICT`, `MATCH SIMPLE`), and `CHECK` constraints with `SQLITE_CONSTRAINT_CHECK` / `SQLITE_CONSTRAINT_FOREIGNKEY` extended codes. Wave 8 adds `UPSERT` (`ON CONFLICT` targets, `excluded.*`, `DO UPDATE … WHERE`), `ALTER TABLE RENAME COLUMN` / `DROP COLUMN`, `CREATE [UNIQUE] INDEX` / `DROP INDEX` (including partial and expression indexes), and `CASE` / `COALESCE` / `IFNULL` / `NULLIF` / `IIF`; unique violations report `SQLITE_CONSTRAINT_UNIQUE`. [Persistence tests](../tests/ios-sqlite-oil.test.mjs) cover rollback and stable version 1 records; [Wave 8 framework tests](../tests/ios-frameworks-wave8.test.mjs) cover the new SQL forms. SQL is a subset. Native SQLite disk images are unsupported. |
| Combine, SwiftData and Core Data | [Combine](../blood/), [model stores](../blood/), [worker state](../web/ios-state.mjs) | [ARM64 fixtures](../tests/ios-data-oil-guest.test.mjs) and [parity tests](../tests/ios-data-combine-parity.test.mjs) exercise `Future`, `Deferred`, `flatMap` (`maxPublishers`), `switchToLatest`, `catch`, `replaceError`, `mapError`, `handleEvents`, scheduler-backed `throttle`, `debounce`, `delay`, `merge`/`MergeMany`, `zip`, `prepend`/`append`, `retry`, and `timeout`; [Wave 8 framework tests](../tests/ios-frameworks-wave8.test.mjs) cover the timed/composition operators. SwiftData `@Attribute(.unique)` upserts, `@Relationship` delete rules (`cascade`, `nullify`, `deny`), predicates, fetches and cross-context saves. [Worker tests](../tests/ios-data-oil-persistence.test.mjs) check restoration before launch, read-only handling, in-memory isolation and retries. The seven public IPAs exercise other persistence paths. |
| File types and photo selection | [File types](../blood/), [Image codecs](../runtime/ios/image-codecs.mjs), [browser picker](../web/file-picker.ts) | Type conformance and tags, filters, provider callbacks, cancellation, JPEG EXIF orientations 1–8, Virtual Camera sample photos, and [byte ownership](../tests/ios-filetypes-oil-guest.test.mjs). The picker returns only files the user or `picker_respond` supplies. |
| Network | [Network](../blood/), [URLSession](../blood/), [transport](transport.md) | `URLSession` supports `URLProtocol` handlers, upload/download tasks, `bytes(for:)` / `bytes(from:)` async streaming, WebSockets, and the gateway (including Network Link Conditioner profiles). [WebSocket tests](../tests/ios-services-websocket.test.mjs) cover message order and cancellation. [Network.framework](../tests/ios-network-oil.test.mjs) supports path changes, guest-local Bonjour, listeners and connections or an explicitly supplied transport. |
| CryptoKit | [Oil dispatch](../blood/), [host adapter](../runtime/ios/cryptokit.mjs) | Selected Swift and Objective-C calls use the Noble libraries for hashes (including SHA-384/512), HMAC, HKDF, AES-GCM, ChaCha20-Poly1305, `P256` ECDSA/ECDH, `P384` and `P521` ECDSA/ECDH (raw and DER signatures), Ed25519 and X25519. [Provider tests](../tests/ios-cryptokit-provider.test.mjs) check interoperability and byte ownership; [Wave 8 framework tests](../tests/ios-frameworks-wave8.test.mjs) cover P384/P521 and SHA-384/512. Random bytes require a secure platform source. |
| WebKit and SafariServices | [WebView](../blood/), [iframe adapter](../web/ios-webview.ts) | `WKWebView`, SwiftUI `WebView(page)`, `callAsyncJavaScript`, offscreen WebViews, navigation policy, history, script messages and callbacks (desktop Web Sim). [ARM64 checks](../tests/ios-webview-oil-guest.test.mjs) cover retained objects. [Frame tests](../tests/ios-webview-oil.test.mjs) use DOM substitutes. |
| Location, StoreKit and device services | [Service modules](../blood/) | [Tests](../tests/ios-services-oil.test.mjs) cover simulated location fixes, geocoding, motion samples, sandbox transactions, local authentication prompts and GameKit callbacks. No physical sensors, biometrics or purchases are required. |
| AppIntents, Speech, EventKit, Quick Look and availability | [Views](../blood/), [framework tests](../tests/ios26-swiftui-glass.test.mjs), [capability tests](../tests/ios-visionkit.test.mjs) | Supported intent metadata and registration, a guest-local calendar and a preview of the current item. The system Shortcuts destination, speech recognition, Foundation Models inference and VisionKit scanning report unavailable. [Vision text requests](../tests/ios-representable.test.mjs) return no observations and leave camera permission unchanged. |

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
| `UserNotifications` | 5 | 5 | Simulated inbox, immediate notifications, calendar (including repeating/partial) and time-interval reminders |
| `ImageIO` | 5 | 7 | Supported image decoders and JPEG EXIF orientations 1–8 |
| `SwiftData` | 4 | 64 | Local models, unique constraints, delete rules and durable saves |
| `CoreGraphics` | 4 | 16 | Paths, blend modes, dashes, PDF shading, bitmap contexts and drawing |
| `Security` | 4 | 4 | Simulated Keychain `SecItem*` operations |
| `Network` | 4 | 6 | Simulated paths, peer discovery and local connections |
| `PhotosUI` | 4 | 4 | Picker filters and item providers |
| `CryptoKit` / `Crypto` | 4 | 12 | Selected CryptoKit primitives including `P256` ECDSA/ECDH |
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
| `WebKit` & `SafariServices` | 1 | 4 | `WKWebView`, SwiftUI `WebView(page)`, `callAsyncJavaScript`, offscreen views, navigation delegates and iframe state |
| `LocalAuthentication` | 1 | 1 | Simulated authentication prompts |
| `AuthenticationServices` | 1 | 2 | Browser sign-in with confirmation |
| `CommonCrypto` | 1 | 1 | Selected hash, HMAC and key derivation functions |
| `SQLite3` | 1 | 1 | SQL subset, `FOREIGN KEY` / `CHECK` constraints and typed records |
| `BackgroundTasks` | 1 | 1 | No system background scheduler |
| `CoreSpotlight` | 1 | 2 | No system search index |
| `CoreTransferable` | 1 | 1 | Selected picker transfers only |
| `Metal` / `MetalKit` | 1 | 2 | No native Metal pipeline |
| `Vision` / `VisionKit` / `PencilKit` / `CoreImage` | 1 | 4 | PencilKit inking/eraser tools, undo/redo, `PKDrawing` serialization and snapshots. Vision recognition and VisionKit scanning are unavailable. |
