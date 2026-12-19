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
| iOS development IPA | Preferences, simulated keychain entries, supported guest files and [guest HTTP cookies](transport.md). |
| Swift source | Files in the virtual `/data` directory. The build supplies `/bundle`. |
| Compose source or companion | Adapter preferences and guest HTTP cookies. |
| Android APK using DEX | Named `SharedPreferences` restored before `Application.onCreate()`, [app-private files](android-files.md) under `/data/user/0/<package>` and guest HTTPS cookies. The combined preference and file snapshot limit is 1 MiB. Room, DataStore and Android account services have no restore adapter. |
| Unity web build | The game's own storage rules apply. Per-tab save isolation depends on the game. |
| Android reference | The [dedicated emulator](android-reference.md) keeps its own app data. |

Writes are asynchronous. Android `commit()` reports local acceptance before the browser finishes writing. Closing the page can interrupt a save. If the iOS runtime reports unsaved changes, keep the tab open and check available space while it retries. Temporary data can disappear on reload.

## Reset and privacy

For a running IPA, choose **Device settings → WebAssembly → Clear app data**. Confirm to erase this profile's saved data for that build, including cookies, and restart it. The package stays installed.

Closing a regular tab can leave records on disk. Clearing site data can erase all profiles and browser imports for that origin and partition. Web Sim encrypts guest fields with Web Crypto AES-GCM. Same-origin code can use the key stored in IndexedDB. Browser packages and tab settings, including notification text, are outside that protection. Use a trusted origin and test accounts.
