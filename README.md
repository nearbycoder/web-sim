<a href="https://nearbycoder.github.io/web-sim/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="site/art/social-dark.png">
    <img src="site/art/social.png" width="100%" alt="Web Sim running Daylight on iOS and Focus Dial on Android. Open the live site.">
  </picture>
</a>

# Web Sim

Run compatible iOS and Android builds in your browser. Drop in an IPA or APK, switch between phones and foldables, then test by hand, from a terminal or with an MCP client.

[Open Studio](https://nearbycoder.github.io/web-sim/studio/) · [Downloads](https://nearbycoder.github.io/web-sim/#downloads) · [Desktop guide](docs/desktop.md) · [CLI and MCP](docs/agent-platforms.md) · [Compatibility](#what-runs)

[Browser Studio](https://nearbycoder.github.io/web-sim/studio/) runs compatible APKs and unencrypted iOS device IPAs directly in a tab. Drop in a build or pick one of six examples, inspect the controls and run a test. The file stays on your device. App networking is off. Use the [desktop download](docs/desktop.md) for the local library, supported network requests, CLI and MCP.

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

## Run from source

Use Node.js 22.14 or newer, npm and a recent Chromium browser. The generated WebAssembly modules are included.

```sh
npm ci
npm run dev
```

Open [Web Sim](http://127.0.0.1:4173/). Drag one standalone **.apk** or unencrypted ARM64 development **.ipa** onto the page, or click **+** beside **Apps**. Web Sim imports it into this browser's IndexedDB and selects a compatible device. The original file stays unchanged. A successful import confirms the package was read. Use the runtime label and the app's first screen to check execution.

To try a small offline APK, see the [Tally and Local alerts examples](examples/android/README.md). To install a build in the server library, keep the server running and use another terminal. With one tab connected, either command below installs and launches its build.

```sh
node agent/cli.mjs install /absolute/path/to/Example.apk --launch
node agent/cli.mjs install /absolute/path/to/Example.ipa --launch
```

Omit `--launch` to install without switching apps. If multiple tabs are connected, run `node agent/cli.mjs sessions` and add `--session ID`. Server installs live in the ignored `.work/` directory. The standalone `npm run ipa -- /absolute/path/to/Example.ipa` installer also works with the server stopped. Refresh the library afterward.

Use trusted test builds and accounts. Apps can make [supported network requests](docs/transport.md). To restore [saved app data](docs/storage.md), reopen the same build in the same tab and origin. A refresh creates a fresh process. Saved preferences, guest cookies and supported session records can survive, while unsaved UI state can disappear.

## What runs

Check the toolbar or `node agent/cli.mjs status` to identify the engine.

| Runtime | Device profiles | Execution path |
| --- | --- | --- |
| `ios` · ARM64 · Wasm | iPhone, iPhone Duo, iPad | The [iOS runtime](docs/ios-runtime.md) runs the IPA's ARM64 instructions on Unicorn/Wasm in a worker with native ARM64 stubs, Oil modules and host adapters for selected SwiftUI, UIKit and Foundation APIs. |
| `apk` · DEX · Oil/Wasm | Android phones, foldables, tablets | The [Oil DEX interpreter](oil/dex) links the APK’s DEX files and runs guest bytecode, including supported Java, Kotlin, Compose, Activity, widget, Canvas, database and service calls. |
| `swift` · Swift · Wasm | iOS | [Swift source examples](docs/swift-source.md) compile to WASI with a SwiftUI adapter. |
| `compose` · Kotlin · Wasm | Android | Selected Kotlin source compiles with Compose Multiplatform and browser adapters. |
| `unity` · Unity · Web | iOS and Android | A published Unity web release runs in the tab. |
| `android` · Android 15 reference | Android | An [optional dedicated emulator](docs/android-reference.md) runs an explicitly installed APK and streams its screen through ADB and scrcpy. |

- **IPA** inputs are limited to 128 MiB and require a supported ARM64 device slice, `LC_MAIN` and chained fixups. Encrypted apps and missing framework imports can block execution. No Apple OS image is included.
- **APK** inputs are limited to 512 MiB. Use a standalone build with a launcher Activity. The browser supports up to 32 consecutive DEX files, 64 MiB each and 128 MiB total after decompression. Split installs, JNI libraries and unsupported framework calls can block execution. An exact package and APK digest match can select an installed Unity or Compose web companion. An APK stays Android-only. For a dedicated emulator, see the [reference setup](docs/android-reference.md).
- **Source and web builds** are optional. Run `npm run games` with Python 3 to fetch and verify the 13 Unity web releases. The [Compose build instructions](android/README.md) cover Thumb Potato and Couch Potato. Portable manifests can restrict `platforms` to `["android"]` or `["ios"]`. The `targets` field lists build artifacts.

## Test a device

From Home, press **D** to search all [device profiles](docs/devices.md). The catalog includes 79 iOS and 43 Android names across 57 display configurations, including iPhone Duo, iPads, Pixel Fold, Galaxy Z Fold8 and TriFold, and Android tablets. Press **U** to switch panels or **O** to rotate. App selection filters the picker to compatible devices. Explicit incompatible CLI pairs fail before switching apps.

With a supported app running, inspect its controls, capture its framebuffer and swipe up with a hold. Coordinates default to full-resolution app pixels. Normalized coordinates run from 0 to 1.

```sh
node agent/cli.mjs wait --screen app
node agent/cli.mjs status
node agent/cli.mjs inspect --json
node agent/cli.mjs screenshot /tmp/screen.png
node agent/cli.mjs swipe 0.5 0.98 0.5 0.44 --units normalized --hold 320
node agent/cli.mjs events --limit 20
```

Use `touch down`, `touch move` and `touch up` for a continuous finger, and `perform <label> <action>` (`sim_perform` over MCP) to invoke accessibility actions reported by `inspect`. Use `permission`, `push`, `notifications` and `open_notification` to exercise the simulated inbox. Supported guest permission requests receive callbacks, and local notifications can be posted, replaced and cancelled. Injected APNs- or FCM-shaped payloads exercise the shell. They do not register a real push token or guarantee a guest notification handler.

For [agent control](docs/agent-platforms.md), start `node /absolute/path/to/web-sim/agent/mcp.mjs` over stdio. CLI and MCP use a private local control channel in this checkout. Match the server's `PORT` and restrict access to trusted clients. `open` creates a disposable Chromium profile.

## Verification

Use the [iOS release guide](docs/github-ios-releases.md) to replay seven unmodified Dabble and Axolotl IPAs. The [Android release guide](docs/github-android-releases.md) covers Thumb Potato, Couch Potato, Dex and the limits of native Unity APKs. Both guides include offline runs from verified local caches. To exercise keyboard input, local catalog searches and cold restarts with your own copies of the test builds, use the [local replay runner](docs/github-android-releases.md#replay-local-apps-offline).

```sh
npm run check
npm test
npm run oil:stats
WEB_SIM_TEST_IPA=/path/to/Example.ipa node --test tests/runtime.test.mjs
WEB_SIM_TEST_APK=/path/to/Example.apk node --test tests/apk.test.mjs
```

The optional IPA check launches a supported SwiftUI guest. The APK check verifies import and DEX extraction. Independent ARM64 tests use Clang and ld64.lld when available. See [Oil modules, rebuilds and measurement](docs/oil-device.md) for the pinned compiler patch, source inventory and frame measurements. The CPU bundle comes from `@alexaltea/unicorn-js` under GPL-2.0. Rebuild the [LZFSE decoder](docs/lzfse-license.txt) with `WASI_SYSROOT=/path/to/sdk bash scripts/build-lzfse.sh`.

## License

Web Sim's original code is available under the [MIT license](LICENSE). Included components retain their own licenses. See [third-party notices and corresponding source](docs/third-party.md) for the ARM64 provider, fonts, libraries and build tools. Optional third-party apps and game releases are separate from Web Sim.
