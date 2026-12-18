<img src="assets/icon.svg" width="64" height="64" alt="">

# Web Sim

Web Sim runs supported mobile apps locally in a browser with a device picker, touch input, simulated system services, a CLI and an MCP server. It is an experimental compatibility runtime. Device surfaces, framework behavior, fonts, layout and hardware are approximations.

## Run locally

Use Node.js 22.14 or newer on Linux or macOS, npm and a recent Chromium browser.

```sh
npm ci
npm run dev
```

Open [localhost on port 4173](http://localhost:4173). A fresh checkout starts with a simulated Home Screen. Drop an unencrypted ARM64 development IPA into the page or use **Apps +**. Browser imports are stored in that origin’s IndexedDB. You can also install a development build for all tabs of the local server.

```sh
npm run ipa -- /absolute/path/to/Example.ipa
```

Refresh the app library after a command-line install. The installer leaves the IPA and the complete executable unchanged. It records SHA-256 hashes and extracts local assets. The loader selects an ARM64 slice and resolves imports only in a separate memory image. Device provisioning profiles are excluded from the install. Use test builds that you trust. Keep local application files out of version control.

## App and device compatibility

The sidebar groups installed builds by platform. Selecting an app keeps a compatible device or restores the last compatible device in this tab. The device picker, quick devices, Home Screen, App Library, notifications, permissions and recent apps follow the same compatibility rules. Go Home to browse the entire device catalog.

| Build | Compatible profiles |
| --- | --- |
| ARM64 development IPA or Swift source build | iPhone, iPhone Duo and iPad |
| Android Compose build | Android phones, foldables and tablets |
| Unity web build | iOS and Android |
| Reference APK | Android only, with a local emulator |

A manifest can restrict a portable build with `"platforms": ["android"]` or `["ios"]`. The `targets` field lists available artifacts. An APK bundled alongside a Unity web build does not limit the web version to Android. A link with an incompatible model opens on a compatible one. Agent requests specifying an incompatible pair fail before changing the running app.

## Execution paths

- **ARM64 · Wasm** runs instructions from a supported iOS executable on the Unicorn WebAssembly CPU in a dedicated worker. Oil/Wasm performs chained fixups, Swift layout calculations and collection hashing. JavaScript supplies framework calls, with an approximate canvas renderer for SwiftUI values. No Apple OS image is included. Supported inputs currently need LC_MAIN, a standard arm64 slice and supported chained fixups. Encrypted binaries, other architectures, arbitrary system frameworks and arbitrary apps are unsupported. A missing framework import is a compatibility error.
- **Kotlin · Wasm** compiles selected Android sources for Compose Multiplatform. The optional Thumb Potato build uses local API adapters. Run `python3 scripts/prepare-compose.py`, then `gradle -p android wasmJsBrowserDistribution`, then `python3 scripts/prepare-compose.py --publish` with a compatible JDK and Gradle.
- **Unity · Web** uses the original WebAssembly releases. Run `npm run games` with Python 3 to download and verify the example games. The optional Android emulator reference path is separate. Loading an arbitrary APK in the browser is unsupported.

The normal browser path requires no emulator or video stream. App binaries, downloaded sources and local device data are excluded from this repository. [Native reference notes](docs/native-runtimes.md) cover platform prerequisites.

## Drive an app

Start the server, then run commands from this checkout. Use `--session ID` when more than one tab is connected. The local agent communicates over a Unix socket. `open` creates a disposable Chromium profile.

```sh
node agent/cli.mjs sessions
node agent/cli.mjs apps
node agent/cli.mjs inspect --json
node agent/cli.mjs tap --label 'Continue'
node agent/cli.mjs swipe 0.5 0.98 0.5 0.44 --units normalized --hold 320
node agent/cli.mjs screenshot /tmp/screen.png
node agent/cli.mjs --help
```

For MCP, start `node /absolute/path/to/web-sim/agent/mcp.mjs` as a stdio server. Use the same working directory and port as the local server. Keep MCP access local to trusted clients.

## Verification

```sh
npm run check
npm test
WEB_SIM_TEST_IPA=/path/to/Example.ipa npm test
```

The independent ARM64 test uses Clang and ld64.lld when available. The optional IPA test exercises a supported SwiftUI app without publishing it. To rebuild the checked-in Wasm modules use `npm run build:oil` on Linux or `WASI_SYSROOT=/path/to/sdk bash scripts/build-lzfse.sh` for the asset decoder. The CPU bundle comes from `@alexaltea/unicorn-js` under GPL-2.0. See the [LZFSE license](docs/lzfse-license.txt) for the bundled decoder.
