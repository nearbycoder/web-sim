# Control Web Sim from the CLI or MCP

This page is a task-oriented guide. For every command, option, MCP tool/resource name and exit code, see the [CLI and MCP reference](agent-reference.md).

Using a [desktop download](desktop.md)? Start `web-sim` and replace `node agent/cli.mjs` below with the path to that executable. Use `web-sim mcp --serve` as the stdio command for your MCP client.

For a source build, run `npm run dev` from the checkout. Open `http://127.0.0.1:4173/` for a visible simulator, or use `open` for headless Chrome. Use the same checkout for client and server. If you change `PORT`, set it on the server, CLI and MCP process.

## Choose a build and device

```sh
node agent/cli.mjs apps
node agent/cli.mjs devices --os ios
node agent/cli.mjs devices "Fold 8" --os android
node agent/cli.mjs devices "2448 × 1848"
node agent/cli.mjs devices --app thumb
node agent/cli.mjs sessions
```

Replace `thumb` with a server build ID from `apps`. Browser-only imports can be launched by ID in a tab that has them. Use CLI or MCP installation to make them available to `apps`, `open` and `devices --app`.

Use `platforms` for compatibility. The `targets` field lists build artifacts. Search, `--os` and `--app` filters combine. Results include layout dimensions, render pixels and scale. Foldables (such as `iphone-duo`, `pixel-fold`, `galaxy-z-fold8`, `galaxy-z-fold8-ultra` and `galaxy-z-trifold`) include inner display metrics. Android profiles also report `densityDpi`.

| Build | Compatible profiles |
| --- | --- |
| Development IPA, `.app.zip`, `-iOS-unsigned.zip`, or Swift source | iOS phones, foldables and tablets |
| APK or Compose source | Android phones, foldables and tablets, including APKs with web companions |
| Standalone Unity web build | Both platforms unless restricted by the publisher |

## Run a test

Use the ID from `sessions` or `open`. With multiple tabs, pass `--session ID` or set `WEB_SIM_SESSION` for CLI commands. A page refresh can change the ID.

```sh
export WEB_SIM_SESSION=your-session-id
node agent/cli.mjs launch thumb pixel-fold --fold open
node agent/cli.mjs wait --app thumb --fold open
node agent/cli.mjs inspect
node agent/cli.mjs swipe 0.5 0.78 0.5 0.28 --units normalized --duration 450
node agent/cli.mjs screenshot screen.png
```

- `open thumb` creates a disposable browser profile. Set `WEB_SIM_CHROME` on the server if Chrome is outside its search path. Only `open` sessions support `close`, which discards their [profile](storage.md).
- `launch thumb` reuses the selected tab and switches device if needed. Explicit incompatible pairs fail. Use `wait` to check for a live framebuffer. Device compatibility alone cannot guarantee API support.
- `inspect` reports exposed controls. `tap --label` needs one matching enabled control. For canvas games, use a screenshot. Coordinates start at the app's top left in full-resolution pixels. Use normalized coordinates from 0 to 1 for resized images.
- Pass `--framed` to `screenshot` (`framed: true` in `sim_screenshot`) to composite the framebuffer inside a device bezel with cutouts and side buttons.
- If `inspect` lists actions on a control, invoke one with its exact label, for example `node agent/cli.mjs perform "Save draft" click` (or `sim_perform` over MCP). Supported action names are `click`, `longClick`, `scrollForward` and `scrollBackward`. Missing, ambiguous and unsupported targets fail without sending a coordinate tap.
- Use `touch down`, `touch move` and `touch up` for a held finger, or `touch cancel` to release it. Durations and swipe holds use milliseconds. `fold` takes 0–180 degrees on foldables.
- Use `pinch <scale> [cx cy]` (`--rotation` optional) for two-finger zoom and rotation gestures. Gestures dispatch natively to iOS (`UIPinchGestureRecognizer` / `UIRotationGestureRecognizer`) and Android (`MotionEvent` multi-pointer / `ScaleGestureDetector`) guests when active, falling back to Unity/scroll handlers.
- Use `key <code_name>` for keyboard and hardware keys, including `VolumeUp`, `VolumeDown`, `Mute`, `Home`, `Back`, `Recents`, `Lock`, `Notifications`, `Launch`, `Enter`, `Escape`, `Space`, `Tab`, `Backspace`, arrows, `KeyA`–`KeyZ`, and `Digit0`–`Digit9`.
- Use `shake`, `biometrics` (`--enrolled`, `--match`, `--fail`, `--cancel`), `motion` (`flat`, `portrait`, `landscape-left`, `landscape-right`, `face-down`, or explicit `--ax`/`--ay`/`--az`/`--gx`/`--gy`/`--gz`/`--roll`/`--pitch`/`--yaw`, using `=` for negative numbers such as `--ax=-0.85`), `open_url <url>`, `clipboard get|set [text]`, `picker_respond` (`--sample sunset|receipt|qr|diagram|portrait`, `--file PATH`, or `--cancel`), `record start|stop|status` (`--out FILE` in CLI), `logs [all|events|network]`, and `clear_data [app]` (both iOS and Android).
- Use `configure --settings '{...}'` to adjust `battery`, `charging`, `online`, `wifi`, `airplane`, `lowPower`, `dark`, `appearance` (`light|dark|system`), `quiet`, `reduceMotion`, `boldText`, `increaseContrast`, `reduceTransparency`, `fontScale`, `networkProfile` (`normal|lte|3g|edge|lossy|offline`), `latencyMs`, `kbps`, `latitude`, `longitude`, `route` (`off|walk-sf|bike-nyc|drive-tokyo|freeway`), `locale`, `timeZone`, `hour24`, and `clockMs`.
- During `performance 5000`, send input (`tap`, `swipe`, `touch`, `perform`, `key` or `text`) from another process to the same session. Pass `--detailed` (`detailed: true` in `sim_performance`) for rolling 60-frame history, p50/p95 frame times, jank/long/dropped frame counts, and JS/guest memory telemetry. Outside active sampling, the browser probes panel refresh cadence briefly on visibility changes (`measurePanel()`) with no idle `requestAnimationFrame` loop. Check [timing fields](oil-device.md#time-interactions-during-a-sample), then verify the result with `wait --text` or a screenshot.

### Use two fingers in a Unity game

In a touch-enabled Unity game, hold one finger on a control and move the other independently. Set `WEB_SIM_SESSION` to the active session ID. This example holds a left-side control, drags on the right, then lifts each contact separately.

```sh
node agent/cli.mjs touch down .2 .84 --units normalized
node agent/cli.mjs touch down .8 .62 --units normalized --finger 2
node agent/cli.mjs touch move .65 .52 --units normalized --finger 2
node agent/cli.mjs status
node agent/cli.mjs touch up
node agent/cli.mjs touch up --finger 2
```

`touch` defaults to finger 1. `status` includes `secondTouch` while the second contact is down. Use `touch cancel --finger 2` to cancel just that contact. Taps and swipes use finger 1. Other engines accept a single contact.

## Install a local build

```sh
node agent/cli.mjs install /path/to/Example.ipa
node agent/cli.mjs install /path/to/Example.apk --launch --session "$WEB_SIM_SESSION"
```

Use an unencrypted ARM64 development build (`.ipa`, `.app.zip`, or `-iOS-unsigned.zip`) or a supported `.apk`. Installation refreshes the selected tab's library. Only `--launch` switches to the app. With no tab connected, unset `WEB_SIM_SESSION`, omit `--launch` and use `open` afterward. Check `apps` before retrying a failed tab update. The server import may already have succeeded.

Installing never starts ADB. Run `status` with the app visible to check the active runtime. An APK can report `apk` for DEX, `compose` or `unity` for a matching web companion, or `android` for the optional [reference emulator](android-reference.md). See [APK networking limits](transport.md#android-apk-limits).

## MCP and local endpoints

Start `node /absolute/path/to/web-sim/agent/mcp.mjs` over **stdio**. Use absolute paths on the MCP machine and pass session IDs explicitly. Tools use the CLI command name prefixed with `sim_`.

| Tool | Example arguments |
| --- | --- |
| `sim_sessions`, `sim_apps` | `{}` |
| `sim_devices` | `{"app":"thumb","search":"fold"}` |
| `sim_open` | `{"app":"thumb","device":"pixel-fold","fold":"open"}` |
| `sim_install` | `{"path":"/path/to/Example.ipa","launch":true,"session":"your-session-id"}` |
| `sim_wait` | `{"session":"your-session-id","screen":"app"}` |
| `sim_perform` | `{"session":"your-session-id","label":"Save draft","action":"click"}` |
| `sim_touch` | `{"session":"your-session-id","action":"down","x":0.8,"y":0.62,"units":"normalized","finger":2}` |
| `sim_pinch` | `{"session":"your-session-id","scale":1.75,"cx":0.5,"cy":0.5,"rotation":25,"units":"normalized"}` |
| `sim_key` | `{"session":"your-session-id","code":"VolumeUp"}` |
| `sim_configure` | `{"session":"your-session-id","settings":{"networkProfile":"3g","lowPower":true,"locale":"ja-JP","hour24":true,"appearance":"dark"}}` |
| `sim_shake` | `{"session":"your-session-id"}` |
| `sim_biometrics` | `{"session":"your-session-id","match":true}` |
| `sim_motion` | `{"session":"your-session-id","preset":"landscape-left"}` |
| `sim_open_url` | `{"session":"your-session-id","url":"myapp://item/42"}` |
| `sim_clipboard` | `{"session":"your-session-id","action":"set","text":"Hello"}` |
| `sim_picker_respond` | `{"session":"your-session-id","sample":"receipt"}` |
| `sim_record` | `{"session":"your-session-id","action":"start"}` |
| `sim_logs` | `{"session":"your-session-id","kind":"network","limit":50}` |
| `sim_performance` | `{"session":"your-session-id","duration":3000,"detailed":true}` |
| `sim_clear_data` | `{"session":"your-session-id"}` |
| `sim_screenshot` | `{"session":"your-session-id","maxWidth":900,"framed":true}` |

CLI and MCP send `POST /command` through a private Unix socket on Linux and macOS, or a named pipe on Windows. The control endpoint depends on the data directory and port. The browser uses the same-origin `/control` WebSocket. The HTTP listener exposes no MCP endpoint. Limit access to trusted clients. Screenshots, accessibility text and notifications can include private content.
