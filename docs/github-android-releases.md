# Test Web Sim with public Android apps

These checks exercise the APK import worker and the Oil/Wasm DEX runtime directly. They leave the browser session, installed app library, Android emulator and connected devices alone.

## Start with published APKs

Install the [usual dependencies](../README.md#run-from-source) and use Python 3 from the project root. These two downloads total about 108 MB and need no GitHub login, JDK or Android SDK.

```sh
python3 scripts/prepare-android-releases.py --list
python3 scripts/prepare-android-releases.py --test midnight-scratch one-billion-tokens
```

The two Unity APKs exercise import and the boundary between Java code and unsupported native code. A Unity web release uses a separate execution path.

## Try a standalone APK in the browser

Run `npm run dev` and open [Web Sim](http://127.0.0.1:4173/). Use a trusted test build with a launcher Activity. A standalone APK can be up to 512 MiB. Split packages and apps that need native libraries can fail at launch.

| Where to install | How to install | Where the build is available |
| --- | --- | --- |
| Browser library | Drop the APK onto the page or choose **+** beside **Apps**. | The import worker reads the archive in the browser. Tabs sharing the same origin and storage partition can see the IndexedDB entry after reloading. |
| Server library | With one tab connected, run `node agent/cli.mjs install /path/to/Example.apk --launch`. | The server reads the local file. Other tabs connected to that server can refresh their libraries to see it. |
| [Android reference device](android-reference.md) | With the Android SDK and reference tools set up, run `npm run android -- /path/to/Example.apk`. | This command imports the APK into the server library and explicitly installs it on the dedicated emulator. |

Check the runtime label after selecting the app. **DEX · Oil/Wasm** runs the APK's supported bytecode. A prepared Unity or Compose web build can take over when its manifest supports Android, names the same package and records the full APK's SHA-256 under `Android.apk`. The browser then runs that web build, and the APK stays Android-only. Rebuilding or re-signing the APK can change the digest. The browser and CLI install paths leave the emulator untouched.

For a cold restart, let the app finish saving and reload the same tab with the same build. [DEX guest state](storage.md) belongs to the tab profile, package and archive revision. Separate profiles keep independent preferences and [private files](android-files.md) even when they use the same server installation.

## Build the original Android projects

Thumb Potato, Couch Potato and Dex have pinned Android source trees. This preparation runs their Gradle wrappers and obtains build dependencies. Use JDK 21 and set `ANDROID_HOME` to an Android SDK with the SDK license already accepted. The script also recognizes the local `.work/jdk` and `.work/android-sdk` installations. Allow several GB for an isolated SDK and Gradle cache.

```sh
# Build missing source APKs, check the published APKs and run the default diagnostics.
python3 scripts/prepare-android-releases.py --build --test

# Require cached artifacts and run without any downloads or builds.
python3 scripts/prepare-android-releases.py --offline --test

# Require all 12 UI checks, including the app-specific interactions.
python3 scripts/prepare-android-releases.py --offline --require-ui thumb couch dex

# Opt in to the larger, unoptimized Dex build. Run the first command once.
python3 scripts/prepare-android-releases.py --build --require-ui dex-debug
python3 scripts/prepare-android-releases.py --offline --require-ui dex-debug

# Run all 16 UI checks using both Dex variants and both Potato apps.
python3 scripts/prepare-android-releases.py --offline --require-ui dex-debug dex thumb couch
```

The [preparation script](../scripts/prepare-android-releases.py) uses the ignored `.work/next/android-matrix/` directory. Use `--cache DIR` for a separate cache. It checks release APK sizes and SHA-256 digests and verifies the selected source files before executing Gradle. Each source digest covers sorted relative paths, a zero byte after each path and the raw SHA-256 of each file. Dex also uses the model assets and OpenUI specification from its web project.

Gradle runs in a temporary project and user home. Debug builds use disposable debug keys. The default Dex target uses the project's unsigned release configuration to exercise its optimized, single-image build. The script records a SHA-256 receipt for each local APK and fails if a cached file changes.

### Dex debug class path

`dex-debug` builds the same Dex revision with `:app:assembleDebug`. Its 20 DEX images total 94,082,576 bytes, exercising the runtime's paged class path. Both `DexApplication` and `MainActivity` are defined in `classes8.dex`. The local run used the following hashes.

| Input | SHA-256 |
| --- | --- |
| `.work/next/android-matrix/dex-383caf463e59-debug.apk` | `d8293dd48a9c1ec47ee817c2ad08ac604954768ecc64e1d65ec46a5cf45592cb` |
| Uncompressed `classes.dex` through `classes20.dex` in numeric order | `b867bea18adcd17c3f06b11ee282282868fab5480f122e0b1fc946a5fd585bde` |

The APK hash varies with the debug signature. The replay pins the ordered DEX hash independently and compares the bytes returned by the worker to Python's ZIP reader. Keep both the APK and its receipt under the ignored cache directory.

## Fixture coverage

| Selector | Original build | DEX files | What the test exercises |
| --- | --- | ---: | --- |
| `thumb` | [Thumb Potato at 20a74ab](https://github.com/nearbycoder/thumb-potato/tree/20a74ab242110db7e7b2490bda43c37664836ec1/android), debug | 13 | Compose onboarding, DataStore restore, adaptive layout, Backlog and Planner |
| `couch` | [Couch Potato at decbb4b](https://github.com/nearbycoder/couch-potato/tree/decbb4baa44bbaa015375285c21a78ed440fa526/android), debug | 16 | Compose Watchlist, keyboard input in Browse, Planner date and time |
| `dex` | [Dex at 383caf4](https://github.com/nearbycoder/dex/tree/383caf463e595e84922c1356a2ffacbd3cfa05ae/apps/android), unsigned release | 1 | Java class resource lookup, 33,552 fields, 8,611 classes and the sign-in screen |
| `dex-debug` | [Dex at 383caf4](https://github.com/nearbycoder/dex/tree/383caf463e595e84922c1356a2ffacbd3cfa05ae/apps/android), debug | 20 | Paged class path, sign-in screen, fold transitions and offline demo chats, Library and Settings |
| `midnight-scratch` | [Midnight Scratch v1.0.0](https://github.com/nearbycoder/midnight-scratch/releases/tag/v1.0.0) | 1 | Landscape launcher. Stops at `UnityPlayerActivity.requestWindowFeature` |
| `one-billion-tokens` | [One Billion Tokens v0.1.0](https://github.com/nearbycoder/one-billion-tokens/releases/tag/v0.1.0) | 1 | Landscape launcher. Stops at `System.loadLibrary` |

Clean Dex release builds can differ in R8 metadata. Python reads each verified archive independently and hashes its decompressed DEX files in numeric order. The worker's returned images must match that digest. All three debug builds and both published releases also have pinned DEX checksums.

## What the replays verify

The tests use both coordinate taps and Android accessibility actions. Every profile must draw text or a control with positive dimensions. The phone and fold cover must place navigation along the bottom. The unfolded display and tablet must use the side rail.

- **Thumb Potato** selects two platforms and opens a new VM from the guest's own saved bytes. It checks both selections, removes one, declines the notification offer, opens Backlog, returns to Tonight and confirms onboarding stays complete on another cold launch. One VM changes from phone to cover to inner display to tablet and back. It must preserve the selection while switching between one and two columns.
- **Couch Potato** opens Watchlist and checks that the active and inactive text colors exchange when tapping Watched and switch back after activating Want to Watch. It selects two streaming services in Settings and verifies that both stay selected after a cold launch while a third stays unselected. A tablet replay opens Browse, focuses its search field, enters a short query and changes the selection. It also opens the 12-hour clock and cancels without changing the time.
- **Both Potato apps** open Planner on the phone and choose a day. In the scheduling sheet, the test opens the calendar, moves two years ahead and checks the month heading and each day in the new year. It chooses a late date, confirms the new value on the sheet and leaves the schedule unsaved. Couch Potato repeats the date change on the tablet after dismissing the clock.
- **Thumb Potato on Pixel Tablet** taps outside the calendar to close it, checks the original date, then reopens the picker in text mode. It raises a 482-pixel keyboard and enters December 24. The test checks the OK button moves above the keyboard and Cancel restores the original sheet. Both apps must draw exactly one 60% black layer between the sheet and the date picker, then remove it when the picker closes.
- **Dex** reads its packaged model catalog through its Java class loader. Both builds show the editable server address and the browser sign-in action. Neither starts authentication. The debug replay unfolds and refolds a Galaxy Z Fold8 in one VM. It checks that the button moves with the display and returns to its original position.
- **Dex debug on Pixel 7** opens the app's offline demo and visits four conversations. It checks the weekly dashboard's chart and controls, the vector database example's SQL, and the before-and-after test counts in the CI table. From the database chat, it opens the model picker, sorts by release date, and checks the time filters. It dismisses the Thinking level menu with an outside tap and again with Android Back, keeping the conversation open each time. In the Lisbon chat, it types a draft, checks that Send appears, then clears the draft and checks that the voice action returns. It never sends a message.
- **Dex debug settings** run in the same session. The replay opens Library → Skills → About auto. Returning to Settings while the tooltip is open exercises guest field reflection and immediate popup detachment. The test selects Dark, Light and System under Appearance and checks the available actions after each selection. It then visits Usage → Models and checks the Notifications screen with simulated permission denied. It leaves the Android settings link untouched. All data stays in the disposable VM.

The [heap tests](../tests/dex-heap.test.mjs) use an 80 MiB synthetic DEX class path inside the 128 MiB workspace. One activity keeps 54,000 linked records alive. Another retains 160 buffers of 8 KiB each, an 866,003-byte response and atomic values while copying into a fresh 1 MiB byte array on every tap. The runtime packs Java byte arrays into contiguous bytes and caps each one at 1 MiB. Other Java arrays retain their 32,768-element cap. The [accessibility tests](../tests/dex-accessibility-provider.test.mjs) cover nested dialogs, repeated collections and runaway provider callbacks.

The [DEX validation tests](../tests/dex-validation.test.mjs) exercise both halves of the 1 MiB instruction map. One four-bit marker per 16-bit code unit gives each VM room for 2,097,152 verified units across the methods it enters. Individual methods still have a 65,536-unit ceiling. The tests check the last valid unit, rejection of one extra unit and a branch targeting a switch operand.

The [reflection tests](../tests/dex-field-values.test.mjs) compare boxed and primitive field access against the JDK. These operations read and write guest fields only. Access checks can be suppressed by the guest for its own fields, but reflective writes to final fields are always rejected. Stack trace elements hold values provided by the guest and expose no host stack.

The [window tests](../tests/dex-window-layers.test.mjs) compile Android fixtures to check multiple dim layers, copied layout parameters, signed offsets, gravity and dismissal. AAPT2 packages inherited themes and a night override. The tests cover modal touch isolation, pass-through panels, canceled gestures, custom dialog callbacks and keyboard traversal. They verify that agent actions cannot reach buttons covered by a focusable dialog. They also check that `removeViewImmediate` finishes guest detachment before returning and delivers callback exceptions to the caller.

The runtime reads the packaged dialog theme, floating-window policy, soft input mode, dim settings and outside-touch policy. A floating dialog defaults to Android's Material dim amount of 60%. A full-screen sheet can draw its own scrim. Each window's [layout flags](https://developer.android.com/reference/android/view/WindowManager.LayoutParams#FLAG_DIM_BEHIND) and explicit attributes govern its placement and dimming. These checks cover the supported window properties and do not validate system decorations, transition animations or all platform theme styles.

## Replay local apps offline

The [local replay runner](../scripts/test-replays.py) runs each test file in a separate Node process with read access to the selected fixtures and the files needed to run that test. It uses local builds and does not request network, filesystem write or child process permissions for the guests. Use Node 26 for the network restriction. Preparing the APKs is a separate step.

```sh
thumb=.work/next/android-matrix/thumb-potato-20a74ab24211-debug.apk
couch=.work/next/android-matrix/couch-potato-decbb4baa44b-debug.apk
python3 scripts/test-replays.py --thumb "$thumb" --couch "$couch"
```

You can pass either build alone. Cases for an omitted app are marked skipped. The [keyboard tests](../tests/dex-ime-apk.test.mjs) drive Search and Planner, enter dates one digit at a time and verify the formatted values. The [OkHttp and Room replay](../tests/dex-okhttp-apk.test.mjs) uses synthetic catalog and cover responses. The reported local GETs go to the fixture.

On Pixel Tablet the Thumb Potato test adds a game and checks that Tonight and Backlog update in the same VM, then pauses and resumes it. It schedules that game for Saturday at 2 PM on PC with a typed note, checks the displayed session and deletes it. A fresh VM opens the same storage offline, removes the game and verifies both tabs again. A second cold launch confirms the removal.

### Edit and restore a library

The same command runs the [library replay](../tests/dex-library-apk.test.mjs) on Pixel Tablet. Each app opens **Details** with fixture responses, saves an item and changes its status. In **Notes** the test long-presses a word, checks the range returned by the guest's `InputConnection` and replaces only that word. It waits for the app's delayed Room write. Two fresh VMs then use the saved records with connectivity disabled and zero transport requests.

- **Thumb Potato** adds a game to Backlog, sets it to Playing on PC, adds an hour and moves the progress slider to 50%. After restart the test searches the cached catalog, checks the edited note and progress, then long-presses the saved row to remove it.
- **Couch Potato** adds a series to Watchlist, marks progress through the second episode and plans a 75-minute evening with a note. The test marks the plan done, verifies it after restart, deletes it and filters Watchlist by Movies and Series. It removes the series and checks both removals on the last launch. Browse and full show details still need a service response.

The [selection tests](../tests/dex-text-selection.test.mjs) check Unicode blocks and UTF-16 ranges. The simulated Android text classifier preserves the requested range and returns no entities or suggested actions. It uses no host dictionary or clipboard.

Room registers its database observers using a Kotlin set. The [collection checks](../tests/dex-guest-collections.test.mjs) compare the guest's inherited Java collection methods with the JDK, including typed arrays, null elements, partially advanced iterators and failures during traversal.

The [startup tests](../tests/dex-process-lifecycle.test.mjs) check that a single enabled, in-process AndroidX startup provider declaring WorkManager runs once before `Application.onCreate`. Its component queries see only the app's own metadata. The [budget checks](../tests/dex-component-budget.test.mjs) cover fresh and restored launches, including parked workers that resume during startup. Infinite loops and excessive work still stop the launch.

### Replay a full catalog and restart offline

The [large catalog test](../tests/dex-catalog-apk.test.mjs) uses the unmodified Thumb Potato APK and [the PS5 catalog from the same commit](https://github.com/nearbycoder/thumb-potato/blob/20a74ab242110db7e7b2490bda43c37664836ec1/docs/catalog/v1/ps5.json). Set `catalog` to the absolute path of that local JSON file. The test checks both the catalog hash and the linked DEX hash.

```sh
catalog=/path/to/thumb-potato/docs/catalog/v1/ps5.json
python3 scripts/test-replays.py --thumb "$thumb" --catalog "$catalog"
```

On fresh install a local transport returns the 865,727-byte catalog and fixture artwork. The guest parses all 1,152 records and searches for the last game, `qomp2`. The test checks the complete saved file, absence of a temporary file and draining of all pending worker jobs. A fresh VM repeats the search from encrypted browser records with connectivity disabled and zero transport requests. IndexedDB is emulated in Node.

### Other local fixtures

The runner accepts these additional switches in any combination.

| Switch | What runs |
| --- | --- |
| `--okhttp` with `--thumb` | Compiles the [test Activity](../tests/dex-okhttp/Probe.java) in a temporary directory and links it to the APK's original library in a new VM. This covers cancellation, queueing, response limits and rejected client policies. Install a JDK, Android platform 35 and Build Tools 35.0.0 for this option. |
| `--cosmos-apk PATH` | Starts [Try demo](../tests/dex-cosmos-apk.test.mjs), inspects a conversation after restart, edits its title and restores a queued message on a second restart. |
| `--auth-ipa PATH` | Uses the [offline callback fixture](../tests/transport-auth.test.mjs) with an IPA whose first action starts web authentication. It tests cancellation, a mismatched state, denial and a mock reply. No user account or browser is involved. |
| `--slip PATH` | Exercises [Slip's four tabs](../tests/dex-slip-apk.test.mjs) on the pinned debug APK. Edit the alias, add and remove a text draft, cancel a picker, add two test files and a photo, then clear the selection. A cold launch checks the saved alias. No transfer takes place. |

In the conversation replay, drag **Session details → Changes** up to expand it. The app populates its changed files as the simulated stream progresses. Open a diff, go Back and use **Files** to filter the workspace and open a folder. Back first collapses the expanded sheet, then dismisses it. The replay also cycles through **Files**, **Overview** and **Changes** after the second cold launch and reopens the diff.

**Queue message** clears the composer and leaves the item marked **Waiting**, including after restart. This checks the app's own saved queue. It does not establish delivery. Android [job descriptions](../tests/dex-job-info.test.mjs) can carry constraints, but the simulated `JobScheduler.schedule` returns `RESULT_FAILURE` and starts no background service.

Slip can prepare its local identity and report that TLS sockets are unavailable while its other tabs remain usable. [Offline tests](../tests/dex-slip-offline.test.mjs) check that configuring the guest's TLS objects opens no sockets, grants no trust and exposes no host network interfaces. Folder access is unavailable. See [temporary file selections](android-files.md#select-files-and-media) for supported grants.

For example, the following command exercises both Potato apps, the entire local catalog and the OkHttp library. It leaves both APKs unchanged.

```sh
python3 scripts/test-replays.py --thumb "$thumb" --couch "$couch" --catalog "$catalog" --okhttp
```

## Interpret the results

The [test](../tests/android-github-releases.test.mjs) runs each selected APK in a separate Node process with a 75-second timeout and read access restricted to the fixture and runtime dependencies. It verifies the archive hash, manifest launcher, ordered DEX bytes and resource counts. It creates a fresh guest on Pixel 7, Galaxy Z Fold8 cover, Fold8 inner display and Pixel Tablet. Each launch uses offline connectivity, no permissions granted by the test, disposable preferences and a fetcher that fails on any request. Only public CA metadata from Node's bundled roots is available when requested by the APK reader.

The preparation script's `--test` option requires the interactions in [fixture coverage](#fixture-coverage). It reports unsupported framework calls for the two Unity APKs as skipped display checks. Both Unity launches currently produce zero UI frames. `--require-ui` also fails on those unsupported calls. Unexpected runtime errors and empty frames always fail. Canvas command counts describe guest drawing activity. The tests do not compare browser pixels, measure frame rate or verify an online account. The regular `node --test tests/android-github-releases.test.mjs` command runs only local preparation checks.
