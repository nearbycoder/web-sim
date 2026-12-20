# Keep app state across refreshes

Reopen **the same build in the same tab**. Keep the protocol, hostname and port unchanged. Even `localhost` and `127.0.0.1` are separate origins. Changing models, folding, rotating or restarting the app preserves its saved data.

Reloading starts a new app process. It can stay signed in if it saved the session through a supported API and the service still accepts it. Unsaved edits, pending requests and the current screen can disappear.

## What is shared

| Scope | What it holds |
| --- | --- |
| Browser origin and storage partition | Browser imports in IndexedDB (`web-sim-packages`). Other tabs in the same partition can see these builds after reloading. |
| Tab | Simulator profile ID, device settings, permission decisions, notifications, badges and library selections in `sessionStorage`. |
| Profile, bundle ID and build revision | Guest records in IndexedDB (`web-sim-state`). Changing the IPA or APK archive changes the revision and starts fresh. |
| Local server | [CLI and MCP installations](agent-platforms.md). These survive clearing browser data. |

Open a new tab manually for a separate simulator profile. A duplicated or restored tab may inherit session data. Private windows and embedded browsers can use different storage partitions.

An agent connection ID can change on refresh. Run `node agent/cli.mjs sessions` to reconnect. Closing a managed `open` session discards its temporary browser profile.

## What each runtime saves

| Runtime | Saved state |
| --- | --- |
| iOS development IPA | Preferences, simulated keychain entries, supported guest files, saved SwiftData and Core Data models, and [guest HTTP cookies](transport.md). |
| Swift source | Files in the virtual `/data` directory. The build supplies `/bundle`. |
| Compose source or companion | Adapter preferences and guest HTTP cookies. |
| Android APK using DEX | Named `SharedPreferences` and [app-private files](android-files.md) restored before `Application.onCreate()`, guest HTTPS cookies and guest-local software keys. A saved volume allows 8 MiB of file contents plus 1 MiB of preferences and metadata. The separate 16 MiB `getCacheDir()` volume starts empty on cold launch. |
| Unity web build | The game's own storage rules apply. Per-tab save isolation depends on the game. |
| Android reference | The [dedicated emulator](android-reference.md) keeps its own app data. |

Writes are asynchronous. Android `commit()` reports local acceptance before the browser finishes writing. Closing the page can interrupt a save. If the iOS runtime reports unsaved changes, keep the tab open and check available space while it retries. Temporary data can disappear on reload.

The [iOS worker](../web/ios-state.mjs) restores durable model stores before guest launch. It takes one version 1 snapshot per pending model revision, reuses it on retries and skips in-memory stores. An older record without a `swiftData` field opens with no saved models. The iOS SQLite adapter stores typed simulator records in the guest file tree. Native SQLite tools cannot read these records as database images.

The Android file tree and preferences share a single encrypted `dexPreferences` record. The software AndroidKeyStore uses an independent encrypted `dexKeystore` field. Its previous in-memory key bytes are wiped on record replacement or task disposal.

## Reset and privacy

For a running IPA, choose **Device settings → WebAssembly → Clear app data**. Confirm to erase this profile's saved data for that build, including cookies, and restart it. The package stays installed.

Closing a regular tab can leave records on disk. Clearing site data can erase all profiles and browser imports for that origin and partition. Web Sim encrypts guest fields with Web Crypto AES-GCM. Same-origin code can use the key stored in IndexedDB. Browser packages and tab settings, including notification text, are outside that protection. Use a trusted origin and test accounts.
