# Run Android APKs in Web Sim

Build two small unsigned Android apps and run their original D8 bytecode in a browser. **Tally** exercises display changes, touch and persistent counters. **Local alerts** requests a simulated permission, then posts, updates and cancels notifications. Both work offline after installation. Neither requires ADB, an emulator, a video stream or a device account.

## Build

Run from the repository root with Bash, Python 3, a JDK with `javac` on `PATH`, Android SDK Platform 35 and Build Tools 35.0.0. Set `ANDROID_HOME` or `ANDROID_SDK_ROOT` to the SDK directory. The script can also load an existing `.work/androidenv` when neither variable is set.

```sh
bash scripts/build-apk.sh
bash scripts/build-apk.sh --notifications
```

The outputs are `.work/Tally.apk` and `.work/LocalAlerts.apk`. To choose another path, append it to either command. The [build script](../../scripts/build-apk.sh) compiles Java, runs D8, links the manifest with AAPT2, gives the archive entries fixed timestamps and aligns the APK. Repeated builds with the same tools and sources produce identical bytes. Web Sim accepts unsigned APKs.

## Try both apps

On an Android device profile in Web Sim, choose each APK in the installer. Use the browser APK runtime.

### Tally

Tap **＋ Add one** twice. Rotate the device, change the theme or unfold a Pixel Fold. The [Activity](TallyActivity.java) saves the count in its Android `Bundle` during recreation. Restart the app or reload the same tab and reopen the same build. The count should still be 2 because the Activity also writes `SharedPreferences`. Tap **Reset** and restart to verify 0.

### Local alerts

[Probe.java](notifications/Probe.java) and its [manifest](notifications/AndroidManifest.xml) are the same sources used by the SDK integration tests. The single button displays the result of each tap. Start with notifications set to **Ask** and the app in the foreground.

| Tap | Expected result |
| --- | --- |
| **Enable alerts**, then **Allow** | The app receives `onRequestPermissionsResult`, shows **Alert posted** and posts **New alert** on the high-importance Events channel. An existing grant gives you **Post alert** instead. |
| **Alert posted** | **Updated alert** replaces the original under the same tag and signed ID. Only the first post raises a banner. |
| **Alert updated** | The app cancels that notification. |
| **Alert removed** | Two ongoing alerts appear. Both use ID −7. One has no tag and the other has an empty tag. The simulator also filters three invalid or muted posts. |
| **Ongoing alerts** | Cancelling the untagged ID leaves the empty-tag alert. |
| **One remaining** | `cancelAll()` removes the app's remaining local alerts. |

For the denial path choose **Don’t allow** at the initial prompt. The button shows **Permission denied** and the attempted post leaves the inbox unchanged. The app includes `CAMERA` in its request to check result ordering. Its manifest omits that permission, so the second result is always denied without a camera prompt. The simulator never asks the host OS for access.

## Drive a tab from the CLI

Use a running local Web Sim server and an open simulator tab. Run `node agent/cli.mjs sessions` and set `WEB_SIM_SESSION` to that tab's ID. Each install selects a compatible Android profile and returns the build ID in `app`. Use a test tab because these commands change the active app and notification permission.

```sh
export WEB_SIM_SESSION="your-session-id"
node agent/cli.mjs install .work/Tally.apk --launch
node agent/cli.mjs wait --runtime apk --text Tally
node agent/cli.mjs tap --label Reset
node agent/cli.mjs tap --label "＋ Add one"
node agent/cli.mjs restart
node agent/cli.mjs wait --text "Tap recorded"
node agent/cli.mjs inspect
node agent/cli.mjs install .work/LocalAlerts.apk --launch
node agent/cli.mjs wait --runtime apk
```

Set `ALERTS` below to the `app` ID from the second install. Resetting the simulated decision to `ask` and restarting makes this sequence repeatable.

```sh
ALERTS="your-local-alerts-app-id"
node agent/cli.mjs permission "$ALERTS" notifications ask
node agent/cli.mjs restart
node agent/cli.mjs wait --text "Enable alerts"
node agent/cli.mjs tap --label "Enable alerts"
node agent/cli.mjs wait --screen permission
node agent/cli.mjs tap --label Allow
node agent/cli.mjs wait --text "Alert posted"
node agent/cli.mjs notifications
node agent/cli.mjs tap --label "Alert posted"
node agent/cli.mjs wait --text "Alert updated"
node agent/cli.mjs notifications
node agent/cli.mjs tap --label "Alert updated"
node agent/cli.mjs wait --text "Alert removed"
node agent/cli.mjs notifications
node agent/cli.mjs events --app "$ALERTS"
```

Use `inspect` to read accessible labels and control bounds. Coordinates default to full framebuffer pixels with the origin at the top left. `--units normalized` uses 0–1 fractions. The CLI and MCP share the [same session controls](../../docs/agent-platforms.md).

## What runs in the browser

Each task gets a private [Oil/Wasm DEX interpreter](../../oil/dex). It executes the primary `classes.dex` of a standalone APK, supporting a subset of standard little-endian DEX 035, 037, 038, 039 and 040. Unsupported classes, operations or resource dependencies stop execution with a diagnostic.

- **Views and lifecycle.** Manifest Application and Activity constructors, lifecycle callbacks, programmatic layouts, labels, buttons, checkboxes, switches and packaged text resources are supported. Layout, drawing, touch and screenshots use the selected display's native Android pixels. Theme, density and display changes can recreate the Activity. The tests exercise phone, tablet, fold and rotation combinations.
- **Storage.** The browser restores named preferences before `Application.onCreate()`. Booleans, integers, floats, longs, UTF-16 strings and string sets survive `apply()` or `commit()`, including remove and clear operations. The encrypted IndexedDB snapshot is scoped to the tab profile, package and APK digest. A new profile or changed archive starts fresh. The combined snapshot limit is 1 MiB. A successful commit acknowledges local acceptance. Disk writes finish asynchronously, so closing the page immediately can lose the last change. An unavailable store triggers a warning and temporary in-memory storage. See [guest storage](../../docs/storage.md).
- **Permissions and alerts.** Manifest declarations and simulated grants gate access. Requests deliver ordered Java arrays and wait for an active Activity. Channels belong to the guest process and should be registered at startup. Delivery requires a grant, a small icon and a registered channel with nonzero importance. A channel of importance 4 or 5 can raise a banner. The simulator supports tagged replacement, cancellation, ongoing alerts, auto-cancel and alert-once behavior. Remote push registration, FCM delivery and `PendingIntent` execution are outside this example's runtime.
- **HTTPS.** The verified manifest must declare `INTERNET` and omit a custom network security configuration. Supported `URL`, `URLConnection`, `HttpURLConnection` and `HttpsURLConnection` paths use the [Web Sim gateway](../../docs/transport.md) and a private app cookie jar. Use a guest worker thread. A main-thread request raises `NetworkOnMainThreadException`. Supported paths include default PKIX/TLS setup, buffered uploads, status and header queries, input and error streams, timeouts and cancellation. The tighter nonzero connect/read timeout applies to the whole operation. The gateway owns redirects and rejects HTTPS downgrades. A task can suspend four workers, with 3,064 saved frame words per worker. Each request or response body is limited to 32 KiB, with at most 32 request headers and 128 response headers. Explicit authorization and cookie headers, custom trust managers, hostname verifiers, raw sockets and arbitrary TLS sessions are unsupported. The tests substitute in-memory responses without contacting a service.

The runtime does not cover general Android XML layout inflation, native libraries, Jetpack Compose APK rendering, secondary DEX files, Android databases or the full Android framework. The 32 MiB workspace reserves just under 16 MiB for the executable. Limits include 50,000 instructions per event, a separate work budget, 64 guest frames, 4,096 live objects, 32,768 elements per array and 65,535 UTF-16 units per string. Each display pass allows 512 views and 65,536 UTF-16 units of labels and descriptions.

## Verify locally

With the project's Node dependencies and the Android build tools installed, run the focused examples or the complete DEX suite. SDK-backed tests report a skip when the SDK is unavailable.

```sh
node --test tests/dex-activity.test.mjs tests/dex-notifications.test.mjs
node --test --test-concurrency=2 tests/dex-*.test.mjs
```

The tests build temporary APKs, verify reproducibility and run the original DEX in isolated sessions. They leave the live simulator library untouched.
