# Web Sim iOS Simulator Compatibility Matrix

This document records Web Sim's measured iOS Simulator compatibility across runtime subsystems, Wave-3 native frameworks, live unmodified IPA stress tests, and a read-only dependency audit of 11 real native Swift iOS apps (plus Unity-for-iOS games).

## 1. Live Unmodified IPA Stress Results

Verified via [`tests/ios-real-app-stress.test.mjs`](../tests/ios-real-app-stress.test.mjs) against two real unmodified ARM64 IPAs (byte-identical SHA-256 verified before and after execution, 0 host network requests, 0 unhandled symbol traps, 0 crashes).

```sh
WEB_SIM_TEST_IPA=.work/Tally.ipa \
WEB_SIM_TEST_DEMO_IPA=.work/side-render/demo.ipa \
  node --test tests/ios-real-app-stress.test.mjs
```

### Cosmos iOS (`demo.ipa` — Complex SwiftUI + Observation + URLProtocol + Sheets + Split View)

| Stress Phase | Measured Time | Verification |
| --- | ---: | --- |
| Cold boot (`iphone-18-pro`) | **120.3 ms** | Initial SwiftUI tree rendered, **0 JIT bailouts**, `Try demo` exposed |
| Tap `Try demo` | **517.2 ms** | 48 `SessionRow` items rendered, 0 opcode bailouts |
| Open session | **270.6 ms** | `ChatTranscript` reports `defaultScrollAnchor: 'bottom'`, `scrollGeometry` (≥3) & `scrollPhase` (≥1) registered |
| `ScrollGeometry` pagination | **15.6 ms** | Scrolling to top fires `GetMessages(beforeTimestamp:)`, clears top `ProgressView` |
| `•••` Toolbar menu | **6.8 ms** | Leads with `Workers` section heading, normalized dividers (no leading/trailing/duplicate), `Archive` (`archivebox`) present, clean dismiss |
| `Details` sheet + tabs + dismiss | **344.6 ms** | Sheet presented, switched `Preview` → `Changes` → `Terminal`, dismissed cleanly back to conversation |
| Composer typing + follow-up send | **1,141.5 ms** | Typed prompt reflected in composer field, sent via `arrow.up`, rendered as `UserBubble` |
| Dark ↔ Light mode (4 toggles) | **23.2 ms** | ~5.8 ms/toggle via differential SwiftUI memoization |
| Device switching (4 layouts) | **269.9 ms** | `iPhone 18 Pro` ↔ `iPhone Duo` Open (split sidebar column) ↔ `iPhone Duo` Cover ↔ `iPhone 18 Pro` |
| **Total stress flow** | **2,957.1 ms** | **57,147,743 ARM64 instructions**, **15,186,556 blocks**, **5,027 regions**, **420.8 ms JIT compile**, **0 opcode bailouts**, **0 chunk-boundary fallbacks** (**100.000000% JIT coverage**), **34.0 MiB** live heap |

### Dabble iOS (`Dabble-iOS-unsigned.ipa` v1.2.0 — Things-Style Task Manager, 69 Swift files, iOS 18)

| Stress Phase | Measured Result | Verification |
| --- | ---: | --- |
| Cold boot (`iphone-18-pro`) | **122.1 ms** | `HomeView` mounted (`Inbox`, `Today`, `Upcoming`, `Anytime`, `Someday`, `Logbook`, `Trash`, `Quick Find`, `New To-Do`, `New Project`, `New Area`), **0 JIT bailouts (100.000000% JIT)**, 56,084 instructions |
| Navigation & Settings sheet | **Verified live** | Tap `Today` → `ListScreen`, `Back` → `HomeView`, tap `Settings` gear → `SettingsView` sheet (10+ controls), iPad/Duo `NavigationSplitView` (sidebar + detail) |
| Symbol coverage | **100%** | 424/424 SwiftUI symbols, 100% Foundation/URL/File I/O, `CryptoKit`, `Network`, `UniformTypeIdentifiers`, `AppIntents` |

### Axolotl iOS (`Axolotl-iOS.ipa` v1.3.0 — SQLite3 + Markdown Notes, 36 Swift files, iOS 17)

| Stress Phase | Measured Result | Verification |
| --- | ---: | --- |
| Cold boot (`iphone-18-pro` & `iphone-duo`) | **229.4 ms** | `RootView` → `SidebarView` (`Notes`, `Todo`, `Today`, `Locked`, `Tags`, `Untagged`, `Archive`, `Trash`), `NoteListView` (`Search notes`, `New Note`, `Sort`), `NoteDetailView` (`No Note Selected`), **0 JIT bailouts (100.000000% JIT)**, 884,231 instructions |
| Embedded SQLite3 database | **Verified live** | Pure-JS browser-safe `runtime/ios/sqlite3.mjs` creates and queries all 6 real Axolotl tables (`notes`, `note_tags`, `note_links`, `todos`, `attachments`, `schema_meta`) with live sidebar badge counts |
| Symbol coverage | **100%** | 354/354 SwiftUI symbols, 100% Foundation/`NSRegularExpression`, `SQLite3`, `CryptoKit`, `LocalAuthentication`, `UniformTypeIdentifiers`, `QuickLook` |

### Big Tangle (`nearbycoder/big-tangle` v1.1.0 — 3D Unity WebGL Game)

| Verification | Measured Result | Verification |
| --- | ---: | --- |
| Browser WebGL launch (`iphone-18-pro`) | **Ready (`2622×1206`)** | Packaged via `python3 scripts/prepare-games.py` (`id: tangle`); full 3D Unity scene renders natively inside Web Sim's Unity host |

### Tally iOS (`Tally.ipa` — Programmatic UIKit + Auto Layout + Dynamic Colors + UserDefaults)

| Stress Phase | Measured Time | Verification |
| --- | ---: | --- |
| Cold boot (`iphone-18-pro`) | **8.8 ms** | `TallyController` UIKit tree rendered (`count=0`), **0 bailouts (100.0% JIT)**, 3.2 ms compile |
| Rapid 20-tap `+ Add one` burst (`0 → 20`) | **6.4 ms** | **0.32 ms/tap**, exact counter & `prefs.get('total')` verified on every tap `1..20` |
| Tap `Reset` (`20 → 0`) | **0.3 ms** | Counter & preference reset to `0` |
| 5 taps + encrypted `IOSState` flush + fresh relaunch | **4.6 ms** | Encrypted `openAppStorage` persists `total=5`; fresh guest restores `'5'` and increments to `'6'`, **0 bailouts (100.0% JIT)** |
| 8-state Device × Theme matrix | **1.8 ms** | `iPhone 18 Pro`, `iPhone Duo` Cover/Open, `iPad Air 13` × Light (`#ffffff`/`#000000`) & Dark (`#000000`/`#ffffff`), centered 360pt column on wide displays, valid viewport bounds, **0 bailouts (100.0% JIT)** |

---

## 2. Web Sim iOS Subsystem Compatibility Matrix

Status key: **Supported** (verified in unit + real-IPA tests) · **Wave 3** (implemented in Wave-3 parallel framework modules) · **Partial** (core APIs covered; advanced subsets remain) · **Not Yet Supported** (tracked in Section 4).

| Subsystem | Primary Modules | Status | Verified Coverage |
| --- | --- | --- | --- |
| **ARM64-to-Wasm JIT & Mach-O Loader** | `runtime/ios/arm64-jit.mjs`, `cpu.mjs`, `unicorn.mjs`, `oil/macho`, `oil/machine/stubs.oil` | **Supported** | Unencrypted ARM64 device IPAs (`LC_MAIN`, chained fixups), zero-copy Unicorn linear memory, 131,072-slot 2-way Wasm JIT dispatch, SIMD/FP/atomic instruction coverage (**0 opcode bailouts** across 57M Cosmos instructions), 128 KiB native ARM64 stub page (bump slab allocator, CoW uniqueness filter, SWAR copy, witness/metadata caches), automatic cross-1 MiB chunk fallback. |
| **Swift Runtime & Concurrency** | `runtime/ios/swift.mjs`, `swift-wasm.mjs`, `collections.mjs`, `continuations.mjs`, `task-groups.mjs`, `tuples.mjs`, `codable.mjs` | **Supported** | Value witness tables, generic metadata & protocol conformances, existential boxes, labeled tuples, CoW fresh-collection ownership tracking, `async`/`await` tasks, continuations, `TaskGroup`, fast `Codable` (`KeyedDecodingContainer`/`EncodingContainer`). |
| **SwiftUI & Observation** | `runtime/ios/swiftui.mjs`, `views.mjs`, `views-wasm.mjs`, `pickers.mjs`, `sheets.mjs`, `split.mjs`, `environment.mjs`, `alerts.mjs`, `changes.mjs` | **Supported** | `@State`, `@Binding`, `@AppStorage`, `@SceneStorage`, `@FocusState`, `@Environment`, `ObservationRegistrar` (`@Observable`, `withObservationTracking`), `NavigationStack` / `NavigationPath`, `NavigationSplitView`, `TabView` / iOS 18 `Tab`, `List` / `Form` / `ScrollView` (`defaultScrollAnchor`, `ScrollGeometry`, `ScrollPhase`, pull-to-refresh, swipe & context menus), `sheet` / `fullScreenCover` / `popover` / `confirmationDialog` / `alert`, `Menu` (section & divider normalization, `ButtonRole.destructive`), `Toggle`, `Slider`, `Stepper`, `Picker` (segmented/menu/wheel), `DatePicker`, `ColorPicker`, `DisclosureGroup`, `Gauge`, `ProgressView`, `ContentUnavailableView`, `Grid`, `onChange`, `task` (v1 & v2), `opacity`, `hidden`, `redacted`, `badge`, differential pure/subtree memoization. |
| **UIKit & CALayer** | `runtime/ios/uikit.mjs`, `hosted.mjs`, `web/ios-uikit.ts` | **Supported** | Hosted `UIView` / `UIViewController` / `UIScrollView` subclasses with guest ivars & ObjC msgSend, `CALayer` visual properties & sublayers (`cornerRadius`, `borderWidth`, `shadow*`, `opacity`, `masksToBounds`, `backgroundColor`), `UIStackView`, `UINavigationController`, `UITabBarController`, `UITableView` & `NSIndexPath`, `UIButton`, `UILabel`, `UITextField`, `UISwitch`, `UISlider`, `UISegmentedControl`, `UIProgressView`, `UIActivityIndicatorView`, Auto Layout constraints, `UIView.animate`, `UITapGestureRecognizer`, `UIImpactFeedbackGenerator` / `UISelectionFeedbackGenerator` / `UINotificationFeedbackGenerator`, dynamic `UIColor`. |
| **CoreGraphics, ImageIO & Text** | `runtime/ios/graphics.mjs`, `image-codecs.mjs`, `image.mjs`, `attributed.mjs`, `web/ios-text.ts` | **Supported** | `CGContext` GState stack, affine CTM transforms, clipping, nonzero/even-odd paths, shadows, alpha, `UIGraphicsImageRenderer`, `UIImage` (`pngData`, `jpegData`, `renderingMode`, `tintColor`, `capInsets`, `CGImage` cropping), PNG/JPEG codecs, `NSAttributedString` / `NSMutableAttributedString`, Markdown rendering, canvas-scoped text/paragraph caching. |
| **Foundation, Security, CommonCrypto & Networking** | `runtime/ios/foundation.mjs`, `services.mjs`, `calendar.mjs`, `numbers.mjs`, `resources.mjs`, `clipboard.mjs`, `activity.mjs`, `cookies.mjs`, `auth.mjs`, `web/storage.mjs` | **Supported** | `UserDefaults`, encrypted browser storage (`IOSState` + `openAppStorage`), `FileManager` sandbox, `Bundle.main` resources & `.lproj`/`.strings`, `DateFormatter` / `ISO8601DateFormatter` / `RelativeDateTimeFormatter` / `Calendar`, `NumberFormatter` / `ByteCountFormatter`, `NotificationCenter`, `Timer`, `UIPasteboard`, `UIActivityViewController` / `NSUserActivity`, `OSLog` / `NSLog`, Keychain Services (`SecItem*`), CommonCrypto (SHA/HMAC/PBKDF2), `URLSession` (`URLProtocol`, data/stream tasks, `NSURLSessionWebSocketTask`), `ASWebAuthenticationSession`, local `UNUserNotificationCenter`. |
| **iOS 26 Liquid Glass, Physics & Simulator Host** | `web/ios-draw.ts`, `ios-gestures.ts`, `ios-scroll.ts`, `ios-menu.ts`, `ios-modal.ts`, `system.ts`, `style.css` | **Supported** | iOS 26 Liquid Glass chrome (floating pill TabBar, menus with leading icons & 28pt radius, SpringBoard/Dock/App Switcher, software keyboard, Face ID / Touch ID overlay), `UIScrollView` momentum deceleration & rubber-band overscroll, interactive left-edge swipe-back, velocity-driven sheet detents, Reduce Motion, Dynamic Type presets, Shake gesture, Quick Push Tester, 74+ iOS profiles (`iPhone 18 Pro`, `iPhone Duo` Cover/Open, `iPad Pro 13″ M5`, `iPad Air 13″`). |
| **CoreAnimation (QuartzCore) & CADisplayLink** | `runtime/ios/animation.mjs` | **Wave 3** | `CABasicAnimation`, `CAKeyframeAnimation`, `CASpringAnimation`, `CAAnimationGroup`, `CATransition`, `CAMediaTimingFunction`, `CATransform3D`, `CALayer` animation keys & presentation interpolation, `CADisplayLink` frame loop. |
| **AVFoundation & CoreHaptics** | `runtime/ios/audio.mjs`, `web/ios-audio.ts` | **Wave 3** | `AVAudioSession`, `AVAudioPlayer`, `AVAudioEngine`, `AVAudioNode` / `AVAudioPlayerNode` / `AVAudioMixerNode` / `AVAudioPCMBuffer` / `AVAudioFormat` / `AVAudioFile`, `AVSpeechSynthesizer` / `AVSpeechUtterance` / `AVSpeechSynthesisVoice`, `CHHapticEngine` / `CHHapticPattern` / `CHHapticEvent` bridged to Web Audio & browser feedback. |
| **CoreLocation** | `runtime/ios/location.mjs` | **Wave 3** | `CLLocationManager`, `CLLocation`, `CLGeocoder`, `CLPlacemark`, `CLHeading`, `CLRegion` / `CLCircularRegion`, `MKPlacemark`, simulated presets (Cupertino, etc.) and authorization states. |
| **StoreKit, LocalAuthentication, CoreMotion & GameKit** | `runtime/ios/storekit.mjs` | **Wave 3** | `SKPaymentQueue`, `SKProductsRequest`, `SKProduct`, `SKPaymentTransaction`, `SKStoreReviewController`, `LAContext` (Face ID / Touch ID / Optic ID simulation), `CMMotionManager` (`CMAccelerometerData`, `CMGyroData`, `CMDeviceMotion`, `CMAttitude`, `CMMagnetometerData`), `GameKit` error/auth scaffolding. |
| **WebKit & SafariServices** | `runtime/ios/webview.mjs`, `web/ios-webview.ts` | **Wave 3** | `WKWebView`, `WKWebViewConfiguration`, `WKPreferences`, `WKUserContentController`, `WKUserScript`, `WKScriptMessage`, `WKNavigationDelegate` policy decisions, `WKBackForwardList`, `SFSafariViewController`. |
| **UniformTypeIdentifiers & PhotosUI** | `runtime/ios/uttype.mjs`, `photosui.mjs` | **Wave 4** | 75-type `UTType` conformance DAG, extension/MIME lookups, `PhotosPicker` / `PhotosPickerItem` / `PHPickerViewController` wired to browser picker. |
| **CryptoKit & Network.framework** | `runtime/ios/cryptokit.mjs`, `network.mjs` | **Wave 4** | Pure-JS browser-safe AES-GCM, ChaChaPoly, HKDF, Curve25519 (X25519/Ed25519), SHA-256/384/512, HMAC, plus `NWPathMonitor`, `NWBrowser`, `NWListener`, `NWConnection`. |
| **iOS 26 Liquid Glass & Modern Fallbacks** | `runtime/ios/swiftui.mjs`, `oil/iosdraw/glass.oil`, `oil/views/*` | **Wave 4** | `.glassEffect(_:in:)`, `GlassEffectContainer`, `.glassEffectID`, `.buttonStyle(.glass/.glassProminent)`, tinted/clear Liquid Glass, plus `FoundationModels`, `Speech`, `AppIntents`, `EventKit`, `QuickLook`. |
| **Browser-Safe SQLite3 & Foundation URL/File I/O** | `runtime/ios/sqlite3.mjs`, `runtime/ios/foundation.mjs`, `oil/foundation/*` | **Wave 5** | Zero-`node:*` pure-JS `libsqlite3.dylib` C-API engine (DDL, DML, JOINs, `GROUP BY`, `ORDER BY`, `LIKE`, transactions, aggregates) plus complete `Foundation.URL`, `NSRegularExpression`, `CharacterSet`, `Date.FormatStyle`, `NSUndoManager`, and `@frozen SwiftUI.State<T>` + 2/3-column `NavigationSplitView`. |

---

## 3. Audit of Real GitHub iOS Apps & Games

A read-only audit of `nearbycoder`'s GitHub repositories identified **11 native Swift iOS apps** (360+ scanned `.swift` source files) plus multiple cross-platform **Unity-for-iOS games** (`big-tangle`, `moonwick`, `midnight-scratch`, `silt-and-steel`, `ebbfall`, etc.).

### Per-App Inventory & Framework Profile

| Repository | Visibility | Min iOS | Swift Files | Core Apple Frameworks Imported | Info.plist / Capabilities | Web Sim Readiness |
| --- | --- | :---: | ---: | --- | --- | --- |
| **`shattter`** | Public | 26.0 | 20 | `UIKit`, `Foundation`, `CoreGraphics`, `SwiftUI`, `AVFoundation`, `CoreHaptics`, `CoreMotion` | `UIApplicationSceneManifest` | **Ready with Wave 3** — 100% of imported iOS frameworks are covered by Core + Wave 3 (`audio.mjs` + `storekit.mjs` CoreMotion). |
| **`LiliPad-Reading`** | Private | 18.0 | 25 | `SwiftUI`, `Foundation`, `AVFoundation`, `Observation`, `UIKit`, `Speech`, `PhotosUI` | Audio/Speech | **Near-ready** — needs `Speech` recognizer stub/Web Speech bridge & `PhotosUI`. |
| **`LiliPad-Math`** | Private | 18.0 | 23 | `SwiftUI`, `Foundation`, `Observation`, `AVFoundation`, `UIKit`, `Speech`, `PhotosUI` | Audio/Speech | **Near-ready** — same two gaps (`Speech`, `PhotosUI`) as `LiliPad-Reading`. |
| **`dabble`** | Public | 18.0 | 69 | `SwiftUI`, `Foundation`, `Observation`, `CryptoKit`, `Network`, `UniformTypeIdentifiers`, `AppIntents`, `UserNotifications`, `UIKit` | Local Network | **Near-ready (offline UI)** — needs `UniformTypeIdentifiers`, `CryptoKit`, `Network` (Bonjour/P2P), `AppIntents`. |
| **`slip`** | Public | 17.0 | 36 | `SwiftUI`, `Foundation`, `UIKit`, `Observation`, `UniformTypeIdentifiers`, `QuickLook`, `QuickLookThumbnailing`, `PhotosUI`, `UserNotifications`, `Network`, SwiftNIO/Crypto | Local Network | **Partial** — needs `UniformTypeIdentifiers`, `Network`, `PhotosUI`, `QuickLook`, POSIX sockets for SwiftNIO. |
| **`axolotl`** | Public | 17.0 | 36 | `Foundation`, `SwiftUI`, `UIKit`, `UniformTypeIdentifiers`, `AppIntents`, `CryptoKit`, `LocalAuthentication`, `Security`, `CommonCrypto`, `ImageIO`, `CoreGraphics`, `Observation`, `PhotosUI`, `QuickLook`, `CoreImage`, `PencilKit`, `Vision`, `VisionKit`, `Network`, `SQLite3` | Camera, Face ID, Local Network | **Partial** — core editor/auth/crypto covered (`LocalAuthentication`, `Security`, `CommonCrypto`), needs `SQLite3`, `CryptoKit`, `UniformTypeIdentifiers`, `PencilKit`/`Vision`/`CoreImage` stubs. |
| **`couch-potato`** | Public | 26.0 | 39 | `SwiftUI`, `Foundation`, `SwiftData`, `Observation`, `AppIntents`, `CoreSpotlight`, `FoundationModels`, `UIKit`, `UniformTypeIdentifiers`, `ImageIO`, `UserNotifications`, `EventKit`, `CloudKit`, `CoreData`, `Security` | Calendars, Background Modes, URL Schemes | **Partial** — Wave-3 SwiftData/CoreData unblocks data layer; needs `UniformTypeIdentifiers`, `EventKit`, `CloudKit`, `AppIntents`, `CoreSpotlight`, `FoundationModels` fallback. |
| **`thumb-potato`** | Public | 26.0 | 33 | `SwiftUI`, `SwiftData`, `Foundation`, `Observation`, `UIKit`, `UniformTypeIdentifiers`, `ImageIO`, `UserNotifications`, `EventKit`, `CloudKit`, `CoreData`, `Security` | Calendars, Background Modes, URL Schemes | **Partial** — shares the exact same framework stack as `couch-potato`. |
| **`ColorMagic`** | Private | 26.0 | 27 | `CoreGraphics`, `SwiftUI`, `UIKit`, `Foundation`, `SwiftData`, `Observation`, `UniformTypeIdentifiers`, `ImageIO`, `CoreTransferable`, `FoundationModels`, `AVFoundation`, `Speech` | — | **Partial** — CoreGraphics + Wave-3 SwiftData/AVFoundation cover drawing/state; needs `UniformTypeIdentifiers`, `CoreTransferable`, `Speech`, `FoundationModels`. |
| **`jarvis`** | Public | 26.0 | 91 | `Foundation`, `SwiftData`, `SwiftUI`, `UIKit`, `Observation`, `AVFoundation`, `Accelerate`, `OSLog`, `WebKit`, `UniformTypeIdentifiers`, `CryptoKit`, `AuthenticationServices`, `SafariServices`, `Security`, `Network`, `UserNotifications`, `BackgroundTasks`, `ExecuTorch`, `WhisperKit` | Microphone, Background Modes | **Partial** — Wave-3 `SwiftData` + `WebKit` + `SafariServices` + `AVFoundation` cover UI/data/web; needs `CryptoKit`, `UniformTypeIdentifiers`, `Accelerate`, `BackgroundTasks`, `Network`, on-device ML stubs. |
| **`music-starr`** | Private | 27.0 | 53 | `Foundation`, `SwiftUI`, `QuartzCore`, `Observation`, `AVFoundation`, `simd`, `UIKit`, `UniformTypeIdentifiers`, `Accelerate`, `MusicUnderstanding`, `CoreHaptics`, `CoreMotion`, `Metal`, `MetalKit`, `CoreGraphics`, `ImageIO` | Background Modes | **Blocked on Metal** — Wave-3 `QuartzCore`/`AVFoundation`/`CoreHaptics`/`CoreMotion` cover gameplay/audio; requires `Metal` / `MetalKit` GPU pipeline. |
| **Unity iOS Games** (`big-tangle`, `moonwick`, etc.) | Public | — | — | Unity C# / IL2CPP + `UnityFramework` + `Metal` + `AVFoundation` + `GameController` | — | **Use WebGL build path** — Web Sim's dedicated Unity host (`web/unity.ts`) runs browser/WebGL exports directly rather than emulating `UnityFramework` + Metal ARM64 binaries. |

### Aggregated Framework Coverage Across All 11 Native Swift iOS Apps

| Apple Framework | Apps Importing (of 11) | Total Swift Files Importing | Web Sim Status |
| --- | :---: | :---: | --- |
| `Foundation` | **11 / 11** | 205 | **Supported** |
| `SwiftUI` | **11 / 11** | 198 | **Supported** |
| `UIKit` | **11 / 11** | 42 | **Supported** |
| `Observation` | **10 / 11** | 46 | **Supported** |
| `UniformTypeIdentifiers` | **8 / 11** | 20 | **Wave 4** (`runtime/ios/uttype.mjs`) |
| `AVFoundation` | **6 / 11** | 24 | **Wave 3** (`runtime/ios/audio.mjs`) |
| `UserNotifications` | **5 / 11** | 5 | **Supported** (immediate local + simulated inbox) |
| `ImageIO` | **5 / 11** | 7 | **Supported** (`runtime/ios/image-codecs.mjs`) |
| `SwiftData` | **4 / 11** | 64 | **Wave 3** (`runtime/ios/combine.mjs`) |
| `CoreGraphics` | **4 / 11** | 16 | **Supported** (`runtime/ios/graphics.mjs`) |
| `Security` | **4 / 11** | 4 | **Supported** (Keychain Services `SecItem*`) |
| `Network` | **4 / 11** | 6 | **Wave 4** (`runtime/ios/network.mjs`) |
| `PhotosUI` | **4 / 11** | 4 | **Wave 4** (`runtime/ios/photosui.mjs`) |
| `CryptoKit` / `Crypto` | **4 / 11** | 12 | **Wave 4** (`runtime/ios/cryptokit.mjs`) |
| `Speech` | **3 / 11** | 4 | **Wave 4** (`runtime/ios/swiftui.mjs` fallback) |
| `AppIntents` | **3 / 11** | 7 | **Wave 4–5** (`runtime/ios/swiftui.mjs`) |
| `CoreHaptics` | **2 / 11** | 2 | **Wave 3** (`runtime/ios/audio.mjs`) |
| `CoreMotion` | **2 / 11** | 2 | **Wave 3** (`runtime/ios/storekit.mjs`) |
| `CoreData` | **2 / 11** | 2 | **Wave 3** (`runtime/ios/combine.mjs`) |
| `OSLog` / `os` | **2 / 11** | 6 | **Supported** (`runtime/ios/foundation.mjs`) |
| `QuickLook` / `QuickLookThumbnailing` | **2 / 11** | 4 | **Wave 4–5** (`runtime/ios/swiftui.mjs` + `oil/iosdraw`) |
| `EventKit` | **2 / 11** | 2 | **Wave 4** (`runtime/ios/swiftui.mjs`) |
| `CloudKit` | **2 / 11** | 2 | **Not Yet Supported** *(Remaining gap)* |
| `Accelerate` | **2 / 11** | 6 | **Not Yet Supported** *(Remaining gap)* |
| `FoundationModels` | **2 / 11** | 3 | **Wave 4** (`runtime/ios/swiftui.mjs` graceful `.unavailable`) |
| `QuartzCore` (`CALayer`/CA) | **1 / 11** | 8 | **Wave 3** (`runtime/ios/animation.mjs`) |
| `WebKit` & `SafariServices` | **1 / 11** | 4 | **Wave 3** (`runtime/ios/webview.mjs`) |
| `LocalAuthentication` | **1 / 11** | 1 | **Wave 3** (`runtime/ios/storekit.mjs`) |
| `AuthenticationServices` | **1 / 11** | 2 | **Supported** (`runtime/ios/auth.mjs`) |
| `CommonCrypto` | **1 / 11** | 1 | **Supported** (`runtime/ios/services.mjs`) |
| `SQLite3` | **1 / 11** | 1 | **Wave 5** (`runtime/ios/sqlite3.mjs`) |
| `BackgroundTasks` | **1 / 11** | 1 | **Not Yet Supported** *(Priority 2 gap)* |
| `CoreSpotlight` | **1 / 11** | 2 | **Not Yet Supported** *(Priority 2 gap)* |
| `CoreTransferable` | **1 / 11** | 1 | **Not Yet Supported** *(Priority 2 gap)* |
| `Metal` / `MetalKit` | **1 / 11** | 2 | **Not Yet Supported** *(Priority 3 gap)* |
| `Vision` / `VisionKit` / `PencilKit` / `CoreImage` | **1 / 11** | 4 | **Not Yet Supported** *(Priority 3 gap)* |

---

## 4. Concrete Next Compatibility Gaps (Prioritized)

### Priority 1 — Highest App Unblock Leverage
1. **`UniformTypeIdentifiers` (`UTType`)** *(used by 8/11 apps)*: Lightweight value type (`identifier`, `preferredFilenameExtension`, `conforms(to:)`, standard constants `.plainText`, `.json`, `.png`, `.jpeg`, `.pdf`, `.markdown`, `.folder`, `.item`, `.data`). Very small surface area; implementing it prevents immediate missing-import failures across almost every modern SwiftUI app.
2. **`CryptoKit` Swift wrappers** *(used by 4/11 apps)*: `SHA256`, `SHA384`, `SHA512`, `HMAC`, `SymmetricKey`, `AES.GCM`, `ChaChaPoly`, and `Curve25519`. Web Sim already has NIST-verified `CommonCrypto` + WebCrypto; exposing Swift `CryptoKit` mangled entry points unlocks encrypted sync (`axolotl`, `dabble`, `jarvis`, `slip`).
3. **`Network.framework` (`NWPathMonitor`, `NWBrowser`, `NWListener`, `NWConnection`)** *(used by 4/11 apps)*: `NWPathMonitor` online/offline simulation (wired to simulator network controls) plus safe local/loopback stubs for Bonjour discovery prevent P2P sync apps (`dabble`, `axolotl`, `slip`) from stalling at boot.
4. **`PhotosUI` (`PhotosPicker`, `PhotosPickerItem`, `PHPickerViewController`)** *(used by 4/11 apps)*: Wire to Web Sim's existing browser file picker pipeline so image-picking flows in `LiliPad-Reading`, `LiliPad-Math`, `axolotl`, and `slip` work interactively.
5. **iOS 26 SwiftUI Liquid Glass Symbol Coverage**: Six of the user's repos target `iOS 26.0+` (and `music-starr` targets `27.0`). Ensuring `.glassEffect(_:in:)`, `GlassEffectContainer`, and iOS 26 `Tab` / `TabSection` mangled symbols map cleanly onto Web Sim's Liquid Glass renderer prevents boot-time unimplemented-import traps on iOS 26 IPAs.

### Priority 2 — Broad Feature Completeness
6. **`Speech` (`SFSpeechRecognizer`, `SFSpeechRecognitionRequest`)** *(3/11 apps)*: Simulated recognition callback / Web Speech API adapter to unblock `LiliPad-Reading`, `LiliPad-Math`, and `ColorMagic`.
7. **`AppIntents` (`AppIntent`, `AppEntity`, `AppShortcutsProvider`)** *(3/11 apps)*: Safe no-op registration / invocation stubs so apps declaring Siri Shortcuts (`dabble`, `axolotl`, `couch-potato`) link and boot cleanly.
8. **`EventKit` & `CloudKit`** *(2/11 apps)*: In-memory `EKEventStore` and local-container `CKContainer`/`CKDatabase` stubs for `couch-potato` and `thumb-potato`.
9. **`SQLite3`, `Accelerate` (`vDSP`), `QuickLook`, `BackgroundTasks`, `CoreSpotlight`, `CoreTransferable`**: Standard C/ObjC shims (e.g., Wasm `sqlite3` for `libsqlite3.dylib`, JS `Float32Array`/`Float64Array` implementations for `vDSP_*`, safe registration stubs for `BGTaskScheduler` and `CSSearchableIndex`).

### Priority 3 — Specialized GPU & On-Device ML
10. **`Metal` / `MetalKit`** (`music-starr`, native Unity/Godot ARM64 IPAs): Requires a Metal-to-WebGPU/WebGL2 command-buffer translator and AIR/MSL shader transpilation.
11. **On-Device ML & Vision (`FoundationModels`, `Vision`, `VisionKit`, `PencilKit`, `CoreImage`, `WhisperKit`, `ExecuTorch`)**: Return graceful availability flags (`SystemLanguageModel.default.availability == .unavailable(...)`) so apps fall back cleanly to offline/cloud modes instead of trapping on missing symbols.

### JIT Coverage Milestone (Wave 4–5)
- **100.000000% zero-bailout ARM64-to-Wasm JIT** across all 4 live unmodified IPAs: **Cosmos** (57.1M insns, 0 opcode bailouts, 0 cross-chunk fallbacks), **Tally** (10.7K insns, 0 bailouts), **Dabble** (56.1K insns, 0 bailouts), and **Axolotl** (884.2K insns, 0 bailouts).
