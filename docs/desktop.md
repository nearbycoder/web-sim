# Web Sim on your computer

One executable starts a local simulator, controls it from the terminal and serves a Model Context Protocol (MCP) client over standard I/O. You need a recent Chromium browser. The executable includes its own runtime and web assets. You can leave Node, ADB and Xcode off the machine that runs Web Sim.

You can [try the two sample apps](https://nearbycoder.github.io/web-sim/#playground) before downloading. Use the local executable to open your own builds.

## Choose a download

| Computer | x64 | ARM64 |
| --- | --- | --- |
| Windows | [Intel or AMD](https://github.com/nearbycoder/web-sim/releases/latest/download/web-sim-windows-x64.zip) | [Windows on Arm](https://github.com/nearbycoder/web-sim/releases/latest/download/web-sim-windows-arm64.zip) |
| macOS | [Intel](https://github.com/nearbycoder/web-sim/releases/latest/download/web-sim-macos-x64.zip) | [Apple silicon](https://github.com/nearbycoder/web-sim/releases/latest/download/web-sim-macos-arm64.zip) |
| Linux | [Intel or AMD](https://github.com/nearbycoder/web-sim/releases/latest/download/web-sim-linux-x64.zip) | [AArch64](https://github.com/nearbycoder/web-sim/releases/latest/download/web-sim-linux-arm64.zip) |

Download the [example apps](https://github.com/nearbycoder/web-sim/releases/latest/download/web-sim-examples.zip) and [SHA256SUMS](https://github.com/nearbycoder/web-sim/releases/latest/download/SHA256SUMS) from the same [release](https://github.com/nearbycoder/web-sim/releases). Check your ZIP's digest before opening it. For example, run `Get-FileHash .\web-sim-windows-x64.zip -Algorithm SHA256` in PowerShell, `shasum -a 256 web-sim-macos-arm64.zip` on a Mac, or `sha256sum web-sim-linux-x64.zip` on Linux.

The Windows executables are unsigned. The Mac executables have ad hoc signatures and are not notarized. Your OS may warn or block launch. If your policy requires signed software, [build from source](#build-web-sim-from-source) in your usual development environment.

## First launch

1. Extract the ZIP for your computer. Open a terminal in that folder.
2. In Windows PowerShell, run `.\web-sim.exe`. On macOS or Linux run `./web-sim`. If your unzip utility dropped the executable bit, use `chmod +x ./web-sim` first.
3. Keep the terminal open. If the simulator does not appear, open the printed address in Chrome, Chromium or Edge. The default is [127.0.0.1:4173](http://127.0.0.1:4173/).
4. Extract the example pack separately. Drag **Daylight.ipa** onto the simulator and tap the place name to change the landscape. Drop **FocusDial.apk** and drag the dial, then tap **Start**. Try the two **Tally** builds to compare iPhone and Pixel layouts.
5. Press `Ctrl+C` in the first terminal to stop Web Sim.

You can also start directly with a build (`.apk`, `.ipa`, `.app.zip`, or `-iOS-unsigned.zip`). From here on, `web-sim` means the executable on your PATH. Substitute `./web-sim` or `.\web-sim.exe` when running from the extracted folder.

```sh
web-sim "/path/to/My App.apk"
```

Use trusted test builds and test accounts. A supported app can issue [network requests](transport.md) and render embedded WebViews (`WKWebView`, SwiftUI `WebView(page)`, or Android `WebView` with `@JavascriptInterface`). A successful import confirms that Web Sim read the package. Some builds will still stop at an unsupported framework call. [Check compatibility](../README.md#what-runs) before depending on an app for automated testing.

Desktop Web Sim includes a collapsible **Developer Inspector** drawer (**Console**, **Network**, **Layout**, and **Performance** tabs — featuring a live 60-frame SVG sparkline, FPS/Avg/P95/Jank KPIs, JS/guest memory telemetry, Reset, and JSON report export), **Dynamic Island** Live Activities, a **`?` Keyboard Shortcuts** modal, a **Network Link Conditioner** (`Normal`, `LTE`, `3G`, `Edge`, `Lossy`, `Offline`), native multi-touch pinch and rotate (`Alt+drag` / `Alt+Shift+drag`) delivered to iOS and Android guests, motion sensors, **Simulated Camera / Sample Photos** in file pickers, bezel-framed screenshots (`screenshot --framed`), detailed profiling (`performance --detailed`), screen recording (`record`), **Clear App Data** for both iOS and Android, and portable **Export Snapshot** / **Import Snapshot** [storage controls](storage.md#reset-state-snapshots-and-privacy).

**APK execution is built in.** A normal desktop launch needs no Android SDK, emulator or second process. If an app stops, Web Sim keeps its original error visible and offers **Retry**. Only an explicitly configured, matching [reference device](android-reference.md) offers a separate launch target. [Browser sign-in](transport.md#browser-sign-in) asks for confirmation before opening a provider.

## Repeat a test from the terminal

Start with one simulator tab and drop **Tally.ipa** onto it. In a second terminal use the label that the app exposes, including the full-width plus sign.

```sh
web-sim sessions
web-sim wait --screen app --text "Taps recorded"
web-sim inspect
web-sim tap --label "＋ Add one"
web-sim wait --text "Tap recorded"
web-sim screenshot first-tap.png
```

For multiple tabs, add `--session ID` to each command. For scripts, add `--json`. When testing a new build, `web-sim install "/absolute/path/MyApp.ipa" --launch` installs it into the running server and switches the selected tab. A browser drop stays in browser storage. A CLI installation is available to other tabs connected to this server.

For unattended runs, start `web-sim serve --no-open`. In a second terminal run `web-sim install Tally.ipa`, then `web-sim open tally iphone-18-pro`. The `open` command launches a disposable Chromium profile. Use the returned session ID for the test and `web-sim close ID` to discard it. If auto-discovery fails, point `WEB_SIM_CHROME` at your Chrome or Chromium executable **before starting the server**. See [CLI commands and input examples](agent-platforms.md) and `web-sim --help`.

## Connect an MCP client

Use the executable as a local **stdio** server. Replace the path in this example with the absolute path on your machine. On Windows, a JSON path such as `"C:/Tools/WebSim/web-sim.exe"` also works.

```json
{
  "mcpServers": {
    "web-sim": {
      "command": "/absolute/path/to/web-sim",
      "args": ["mcp", "--serve"]
    }
  }
}
```

`mcp --serve` attaches to your existing instance or starts a server in the background of the MCP process. It leaves an existing server alone when the client exits. Use just `mcp` to require an already running server. Use `sim_sessions` to find your tab. With no tab open, ask the client to install an absolute build path using `sim_install`, then start the returned app ID with `sim_open`.

Try this prompt with the counter open.

> Find the Web Sim tab running Tally. Wait for the app, inspect its buttons, tap Add one exactly once using the accessible label, verify the count changed and show me the screenshot.

The [tool reference](agent-platforms.md#mcp-and-local-endpoints) includes examples. Only grant access to trusted clients. Tools can install local builds, read app text, send input and capture the screen.

## Local data and multiple instances

Web Sim binds to loopback. Use `web-sim --port 4400 serve` to choose another port and `web-sim --port 4400 sessions` to target it. For MCP set `"args": ["--port", "4400", "mcp", "--serve"]`. The server and clients must agree on the data folder and port.

| Platform | Default desktop data folder |
| --- | --- |
| Windows | `%LOCALAPPDATA%\Web Sim` |
| macOS | `~/Library/Application Support/Web Sim` |
| Linux | `$XDG_DATA_HOME/web-sim` or `~/.local/share/web-sim` |

Set `WEB_SIM_HOME` to an absolute local directory to isolate a library. Use a different port for each simultaneous server. Browser data follows the browser origin, tab profile and build revision. To keep app state, return to the same build in the same tab at the same address. Read the [storage guide](storage.md) for reset and persistence behavior.

## Build a new version of your app

- **Android** — In a standard Gradle project, run `./gradlew :app:assembleDebug` or `.\gradlew.bat :app:assembleDebug` on Windows. Look for a standalone APK under `app/build/outputs/apk/debug/`. Use the appropriate module and variant if they differ. [Android's command-line build guide](https://developer.android.com/build/building-cmdline) covers other configurations.
- **iOS** — In Xcode, choose an iOS device destination and archive your app. Export an unencrypted development IPA, `.app.zip`, or `-iOS-unsigned.zip` from Organizer or your build output. A device build contains an ARM64 Mach-O for iOS. A Simulator build uses a different target even on an Apple silicon Mac. See [Apple's distribution guide](https://developer.apple.com/documentation/xcode/distributing-your-app-for-beta-testing-and-releases).
- **Examples** — With the [example toolchains](#package-and-test-a-desktop-release) installed, use `npm run build:apk` or `npm run build:ipa` for Tally. Use `npm run build:apk -- --dial` for Focus Dial and `npm run build:daylight` for Daylight. Look in `.work/`.

Drop the rebuilt file into your tab or run `web-sim install PATH --launch` again. Use `web-sim status` to check the active runtime and `web-sim wait --screen app` to wait for a live screen.

## Build Web Sim from source

Use a clean checkout with Git, Node.js 22.14 or newer and npm. The native release workflow pins Node 26.15.1. The generated Oil modules are included.

```sh
git clone https://github.com/nearbycoder/web-sim.git
cd web-sim
npm ci
npm run check
npm run build
npm start
```

Use `node agent/cli.mjs sessions` from that checkout. The source server and desktop server keep distinct control endpoints and libraries. Stop one or change ports before starting the other. Run `npm test` for the regression suite. Optional fixtures require their respective toolchains or archives. Changes under `oil/` need [a compiler rebuild](oil-device.md) and regenerated modules.

## Package and test a desktop release

Run `npm run package` to build just the current OS and architecture. It needs `curl` and `tar` and downloads pinned, hash-checked runtime and license inputs on the first run. Use `npm run test:package` to check the resulting ZIP in a temporary library. For a single cross-target, for example, use `npm run package -- --target win-arm64` on Linux. `npm run package -- --help` lists every target.

The complete release uses Linux with Bash, Python 3, GNU tar, Clang, `ld64.lld`, a JDK, Android SDK platform 35 and build-tools 35.0.0. Set `ANDROID_HOME` to the SDK directory. The browser test needs Chromium. From the repository root, run

```sh
npm ci
npm run check
npm run build
npm run package -- --all --examples
npm run test:package -- --browser
(cd "dist/v$(node -p "require('./package.json').version")" && sha256sum -c SHA256SUMS)
```

`--all` on Linux builds six executables and collects the matching Unicorn.js source. `--examples` creates the separate example ZIP. Add `--offline` after the inputs have been cached. `--out DIR` overrides the default `dist/v<version>/`. The output includes the [license notices and corresponding source](third-party.md), along with one checksum file. No locally installed customer apps, private profiles or optional game downloads belong in a release.

For a new version, use `npm version patch --no-git-tag-version` (or choose another version), review the package files, rerun the checks and commit the changes. The [manual desktop workflow](../.github/workflows/binaries.yml) builds the archives once and runs those files on the six native runner targets. Download the `web-sim-downloads` workflow artifact, verify the checksums and include all its files when publishing a release tagged `v<version>` from the tested commit.

After publishing, [rebuild the GitHub Pages site](site.md) to point the download buttons at the new archives and load that release’s examples.
