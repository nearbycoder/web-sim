# Troubleshooting playbook

Use this page when an import fails, an app stops, a test behaves differently
from the browser, or storage/network state looks wrong. Start with a live tab
and the diagnostic commands below; most failures leave the original error in
the app viewport with a **Retry** button.

```sh
node agent/cli.mjs sessions --json
node agent/cli.mjs status --json
node agent/cli.mjs events --limit 50 --json
node agent/cli.mjs logs --kind events --limit 50 --json
node agent/cli.mjs logs --kind network --limit 50 --json
node agent/cli.mjs inspect --tree --bounds --json
```

## Mach-O and DEX diagnostics

### iOS build (`.ipa`, `.app.zip`, `-iOS-unsigned.zip`)

The importer accepts one main app with `Info.plist` and the executable named in
the plist, under `Payload/Example.app/` or `Example.app/` for a device ZIP.
Limits: **128 MiB**, plain **ARM64** device slice, `LC_MAIN`, supported chained
fixups, package type `APPL`, and `DTPlatformName=iphoneos` or
`CFBundleSupportedPlatforms=iPhoneOS` when platform fields are present.

| Symptom | Likely cause and check |
| --- | --- |
| Rejected at import | Simulator build, encrypted/`cryptid` app, ARM64e-only slice, missing `LC_MAIN`, unsupported fixups, generic ZIP, extra wrapper directory, two main apps, or >128 MiB. Confirm the archive layout and plist fields; a simulator build cannot be renamed into a device build. |
| Imports but stops after launch | Missing/unimplemented framework import, encrypted/signed path, unsupported system control, or execution budget reached. Read `events` and the in-view error, then check [iOS compatibility](ios-compatibility.md). |
| Budget error | SwiftUI adapter defaults to 30 million instructions and 1.5 million framework calls; worker timeout is nine seconds. The structured diagnostic reports `pc`, instruction count and reason. Confirm the interaction finishes before the limit and retry; a later render recovers after cancellation ([budget tests](../tests/ios-jit-perf-wave8.test.mjs)). |
| Optionally compare JIT behavior | `node --test tests/ios-jit-oil-differential.test.mjs` compares JIT vs Unicorn when `clang`/`ld64.lld` are available. Use `WEB_SIM_TEST_IPA`/`WEB_SIM_TEST_DEMO_IPA` for optional fixture runs. |

For the detailed import rules see [Local iOS execution](ios-runtime.md); for
the release replay see [iOS release guide](github-ios-releases.md).

### Android build (`.apk`)

The built-in DEX runtime accepts a **standalone** APK up to **512 MiB** with a
launcher Activity, up to 32 consecutive DEX files (64 MiB each, 128 MiB total
after decompression, CRC validated). Split APK sets, missing launcher
Activities and native-library-dependent apps fail at launch. Check the runtime
label: `apk` is DEX, `compose`/`unity` is a matched web companion, `android`
is the optional reference emulator.

| Symptom | Likely cause and check |
| --- | --- |
| Import/launch rejected | Split APK, no launcher Activity, >512 MiB, >32 DEX files, per-file >64 MiB, total DEX >128 MiB, or archive/CRC validation failure. |
| Stops at a native call | `System.loadLibrary`, `UnityPlayerActivity`, JNI or other native methods are unsupported in DEX mode. A matching companion web build may be selected if its manifest hash matches. |
| Stops at a framework call | The Oil interpreter reports the unsupported framework method. Check `events`/`logs` and [Android runtime](android-runtime.md); `--require-ui` in the release script fails instead of recording unsupported-call skips. |
| Network fails immediately | Missing `android.permission.INTERNET`, unsupported Network Security Config, offline profile, or custom TLS/OkHttp policy. See the gateway rules below and [network limits](transport.md#android-apk-limits). |
| File/DB error | Check [Android files](android-files.md) limits (8 MiB package files, 1 MiB preferences/metadata, SQLite 4 MiB per database, 16 MiB cache) and versioned `dexPreferences` records. A malformed snapshot starts an empty task and leaves the saved record intact. |

Compile a focused Java probe with `node --test tests/dex-parity-wave8.test.mjs`
(or the relevant parity file) when SDK 35 Build Tools and a JDK are present;
those tests skip cleanly when the toolchain is missing. The
[Android release guide](github-android-releases.md) has the public replay
instructions.

## Oil module size limits (`oil/dex/` 3 MiB ceiling)

The `oil/dex/` directory is compiled as one Oil module. `scripts/compile-oil.mjs`
passes `--workspace-pages=2048` (128 MiB guest workspace) and
`--wide-literals`, which raises the `dex` frontend limit to **3 MiB**
(3,145,728 bytes), 917,504 tokens, 4,096 source functions plus Wasm adapters,
and four 64 KiB pages (256 KiB total) of interned string literals. Other Oil
modules normally keep the default 1 MiB source limit.

The Wave 8 guard in
[`tests/docs-and-qa-wave8.test.mjs`](../tests/docs-and-qa-wave8.test.mjs)
fails when `oil/dex/*.oil` reaches **95% of 3 MiB** (2,988,441.6 bytes), and
[`tests/dex-parity-wave8.test.mjs`](../tests/dex-parity-wave8.test.mjs) keeps a
looser 3,050,000-byte ceiling. At Wave 8 the source is about 2.76 MB (2.63
MiB, ~87.6% of the ceiling), leaving roughly 389 KB to the hard limit and about
232 KB to the 95% guard.

```sh
wc -c oil/dex/*.oil | tail -n 1
node scripts/compile-oil.mjs --check dex
node --test tests/docs-and-qa-wave8.test.mjs tests/dex-parity-wave8.test.mjs
```

If the check fails, reduce duplicate or generated `.oil` source before adding
features; do not raise the compiler limit without updating the compiler patch,
the size contract and these docs. After editing `oil/dex/`, regenerate with
`node scripts/compile-oil.mjs dex` (or `npm run build:oil`) so checked-in
`runtime/wasm/dex.mjs` matches the source.

## Network gateway rules

Guest traffic needs the **local Node server** and its `/api/http` gateway (or
the optional reference emulator for native Android networking). Static hosting
and hosted Browser Studio are offline by design; their guests fail immediately
with network error `-1009` and no host request is made.

| Rule | What to check |
| --- | --- |
| Gateway availability | Run `npm run dev` (or the desktop executable) and use its same origin/port. A static `dist/pages` build has no gateway. Set `WEB_SIM_HTTP_ORIGINS=http://127.0.0.1:8787` (exact origins, comma-separated, no paths/wildcards/credentials) and restart to allow private local test origins. Loopback, link-local and reserved simulator addresses stay blocked. |
| Android APK networking | Manifest must declare `android.permission.INTERNET`. A declared Network Security Config must use a supported default-trust base policy; local-device exceptions never grant host access. Use HTTPS for OkHttp/`HttpsURLConnection`; custom trust managers, client certs, pinning, custom DNS, proxies and network interceptors are unsupported. |
| Request limits | Gateway rejects HTTPS downgrades, strips sensitive guest headers on cross-origin redirects, allows 10 redirects, 4 MiB bodies before/after decompression, 64 KiB metadata, 60 s default/120 s max timeouts. `HttpsURLConnection` and OkHttp share four active slots; `HttpsURLConnection` supports GET/HEAD/POST/PUT/DELETE/OPTIONS with 32 KiB request/response bodies; default OkHttp supports HTTPS GET responses up to 1 MiB. |
| Device conditions | `configure --settings '{"online":true,"airplane":false,"networkProfile":"normal"}'`. `online=false`, `airplane=true` or `networkProfile=offline` fails HTTP and WebSockets immediately with `-1009` without touching `/api/http`. `lte`, `3g`, `edge`, `lossy` add latency/bandwidth/loss; `latencyMs` (0–10,000) and `kbps` (0 = unlimited) override. |
| WebSockets/sockets | Guest `ws:`/`wss:` uses the browser transport and honors offline/airplane state; arbitrary raw TCP/UDP sockets and guest-local sockets are not host sockets. |
| Diagnostics | `logs --kind network` shows sanitized method/origin/status/time/bytes/profile — URLs, headers and bodies are omitted from transport events. The Developer Inspector Network tab can preview recorded response details and copy cURL for supported logs; `network_mock` registers per-session mock rules for tests without contacting a server. |

See [guest networking and browser sign-in](transport.md) for the full policy
and [desktop guide](desktop.md) for local server/port setup.

## Encrypted IndexedDB quota and snapshot v2 recovery

Guest storage lives in encrypted IndexedDB (`web-sim-state`) scoped to the tab
profile, bundle ID and build revision, with a separate `dexKeystore` field for
Android software keys. Encryption uses Web Crypto AES-GCM. Browser packages
and tab settings are outside that protection.

### Quota errors

A failed save due to quota rejects with `QuotaExceededError` and exposes
`code: "STORAGE_QUOTA_EXCEEDED"`, `quotaExceeded: true`, `retryable: true`,
`actionable: true`, and a `diagnostic` object with `kind: "quota-exceeded"`.
`storageFootprint(profile, app)` reports total bytes and per-record sizes
(including IV bytes) without decrypting payloads.

Recovery steps:

1. Stop the app and close other tabs using the same origin/profile; let writes
   settle before reloading.
2. If space allows, export a snapshot for the app, then use **Clear app data**
   (`clear_data`) or clear the browser's site data for that origin to reclaim
   quota. Clearing site data also removes browser-imported packages for that
   origin; server-library builds remain.
3. Reduce saved guest data: delete unused app-private files/cache, cap SQLite
   databases (4 MiB each, 32,768 cells/opcodes), and remove old profiles or
   stale builds. The Android saved file volume allows 8 MiB of files plus 1 MiB
   of preferences/metadata; the cache volume is 16 MiB and is excluded from the
   durable snapshot.
4. Reload the same tab/profile/build revision and retry. Android commits are
   asynchronous; a page close can interrupt a pending write.

The quota/per-record helper is implemented in [`web/storage.mjs`](../web/storage.mjs)
and tested in [`tests/ios-jit-perf-wave8.test.mjs`](../tests/ios-jit-perf-wave8.test.mjs).

### Snapshot format v2 and validation

Current snapshots use the `web-sim-snapshot` integrity envelope with
`schemaVersion: 2` and `version: 2`:

- top-level `format` (`web-sim-snapshot`), `version` (`2`), `schemaVersion`
  (`2`), `platform`, `bundleId`, `createdAt`, `exportedAt`;
- `app: { bundle, revision }`; `bundleId` must equal `app.bundle`;
- `fields`: encoded encrypted record payloads (e.g. `preferences`, `files`,
  `keychain`, `cookies`, Android fields) validated against the allowed field
  list;
- `digest` and `sha256` (both present and equal) covering the canonical JSON of
  `format`, `version`, `schemaVersion`, `platform`, `bundleId`, `createdAt`,
  `app` and sorted `fields`.

`validateStateSnapshot` checks JSON structure, version, schema version,
bundle/platform metadata, digest format and canonical SHA-256 before decoding
every field. Imports are atomic: a mismatch or decode failure does not overwrite
existing records. Legacy `version: 1` snapshots remain importable when their
historical canonical SHA-256 matches; they are reported with `version: 1`.

| Snapshot error | Fix |
| --- | --- |
| `Invalid state snapshot JSON` / `Unsupported state snapshot format` | Import the exported file unchanged; do not rename or wrap it. |
| `Unsupported state snapshot version` / `schema version` | Use a snapshot from a compatible Web Sim version; v1 and v2 are supported. |
| `bundle ... does not match target app ...` | Import into the same bundle ID, or confirm you selected the intended build. |
| `Corrupted snapshot field` / `integrity check failed (SHA-256 mismatch)` | The file was edited, truncated or tampered with. Re-export from the source profile; never hand-edit `fields`, `digest` or `createdAt`. |
| Valid v2 snapshot but app starts with old state | The import may have targeted another profile/tab, or the app has not restarted. Import from **Device settings → Hardware & Actions → Import Snapshot** (or Studio Data) and relaunch. |

See [Keep app state across refreshes](storage.md) for what each runtime saves
and the snapshot/privacy model.

## Offline and permission test flags

Use these when reporting a failure so tests stay offline, read-only and
reproducible. They are test/build switches, not guest permission grants.

| Flag / variable | Purpose |
| --- | --- |
| `prepare-ios-releases.py --offline` / `prepare-android-releases.py --offline` | Fail on missing cached fixtures instead of downloading/building; combine with `--test`, `--cache DIR`, `--latest`, `--version`, `--require-ui`. |
| `WEB_SIM_OFFLINE=1` | Make release packaging/notices offline and forbid uncached downloads. |
| `--require-ui` / `WEB_SIM_ANDROID_REQUIRE_UI=1` | Fail Android release tests when a Unity APK hits an unsupported call/zero UI frames instead of skipping that display check. |
| `WEB_SIM_ANDROID_RELEASE='{...}'`, `WEB_SIM_IOS_RELEASE_PLAN='[...]'` | Internal fixture handoff used by the pinned release scripts; keep generated by the scripts. |
| `WEB_SIM_TEST_IPA`, `WEB_SIM_TEST_DEMO_IPA`, `WEB_SIM_TEST_APK`, `WEB_SIM_TEST_THUMB_APK`, `WEB_SIM_TEST_COUCH_APK`, `WEB_SIM_TEST_COSMOS_APK`, `WEB_SIM_TEST_SLIP_APK`, `WEB_SIM_TEST_THUMB_APK` (and other `WEB_SIM_TEST_*`) | Optional local fixture paths for focused Node tests; missing fixtures skip. Never commit these files. |
| `WEB_SIM_MATRIX=1` | Expand the optional iOS device/orientation matrix when a test IPA is supplied. |
| `scripts/test-replays.py` | Runs each selected replay with Node's permission model (`node --permission --allow-fs-read=...`), read-only fixture access, no inherited `NODE_OPTIONS`/account vars, and no network/write/child-process grants. Use Node 26 so the network restriction is enforced. |
| `WEB_SIM_HTTP_ORIGINS` | Not an offline flag: exact local test origins allowed through the gateway for supported guests. |

Guest permissions and device state are controlled separately:

```sh
# Query, grant, deny or request a simulated permission.
node agent/cli.mjs permission APP_ID notifications
node agent/cli.mjs permission APP_ID notifications granted
node agent/cli.mjs permission APP_ID notifications denied
node agent/cli.mjs permission --permission camera --decision request

# Configure device/network state for offline tests.
node agent/cli.mjs configure '{"online":false,"airplane":true,"networkProfile":"offline"}'
node agent/cli.mjs biometrics --enrolled --match
node agent/cli.mjs biometrics --fail
node agent/cli.mjs biometrics --cancel
```

On the hosted static Studio, guests and permission prompts are simulated
offline on a shared GitHub Pages origin; use test data and do not rely on
saved browser state surviving storage policy eviction. On desktop, keep
credentials and return links out of agent logs and use a trusted local origin.
