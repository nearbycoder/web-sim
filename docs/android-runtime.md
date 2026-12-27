# Android DEX runtime and Material 3 guide

Web Sim's built-in Android runtime executes an APK's DEX bytecode with the
[Oil DEX interpreter](../oil/dex) compiled to WebAssembly. It needs no Android
SDK, emulator, ADB or second process. Drop a standalone APK into the browser,
install it into the server library, or drive it through the
[CLI and MCP](agent-reference.md).

This guide covers the Material 3 controls, dialogs, services and WebView
features added across Waves 1–8, plus the source budget that keeps the DEX
module buildable. For file and storage limits see
[Android app-private files](android-files.md); for network rules see
[guest networking](transport.md); for the optional real emulator see
[Android reference device](android-reference.md).

## Execution model and package limits

- **Input:** a standalone `.apk` up to **512 MiB** with a launcher Activity.
  Split APK sets and apps that require unsupported native libraries fail at
  launch. The optional [reference emulator](android-reference.md) is separate.
- **DEX files:** up to 32 consecutive DEX files, 64 MiB each and 128 MiB total
  after decompression. DEX 039 instructions include `invoke-custom`,
  `invoke-polymorphic`, `const-method-handle` and `const-method-type`.
- **Runtime label:** check `status` or the toolbar. `apk` means the DEX
  interpreter; `android` means the optional reference emulator; `compose` or
  `unity` means a matching companion web build selected by package ID and
  archive SHA-256.
- **Workspace:** a fixed 128 MiB Wasm workspace holds stack frames, objects,
  strings, value banks and resident DEX bytes. Large class paths use the paged
  reader. The interpreter supports worker slicing, response callbacks,
  Activity/Fragment callbacks, multi-Activity back stack, resources and
  layouts, BroadcastReceiver, reflection proxies, Canvas/`RenderNode` display
  lists, SQLite up to 4 MiB per database, guest storage and sanitized network
  access.
- **State:** `SharedPreferences`, private files, SQLite databases, cookies and
  guest-local software keys survive reloads for the same tab profile, package
  and APK revision. See [saved state](storage.md).

## Material dialogs, menus and transient surfaces

The implementations live in
[`257-material-ui.oil`](../oil/dex/257-material-ui.oil) and
[`260-material-dialogs.oil`](../oil/dex/260-material-dialogs.oil). Wave 6–8
coverage is verified by [DEX parity Wave 6](../tests/dex-parity-wave6.test.mjs),
[Wave 7](../tests/dex-parity-wave7.test.mjs) and
[Wave 8](../tests/dex-parity-wave8.test.mjs).

- **`AlertDialog` / `AlertDialog.Builder`:** modal Material dialog with
  positive, negative and neutral buttons, single-choice item lists, custom
  views and dismissal. Buttons return their `DialogInterface` which value
  (`-1`, `-2`, `-3`) and dismiss the dialog. Back cancels cancelable dialogs;
  a non-cancelable dialog consumes Back so it never reaches the Activity.
- **`Toast`:** `Toast.makeText(...).show()` paints a Material pill overlay,
  exposes its text to `inspect`/draw output and auto-dismisses through
  cooperative timers.
- **`BottomSheetDialog` + `BottomSheetBehavior`:** rises from the bottom edge,
  meets the bottom of the screen and exposes behavior states such as
  expanded (`3`), collapsed (`4`) and hidden (`5`). `getBehavior()` supports
  `setPeekHeight`, `setHideable`, `setDraggable`, `setState` and
  `BottomSheetCallback`. A downward drag past the dismiss threshold closes the
  sheet; a short drag does not. **Its surface uses 28dp top-only corners** with
  square bottom corners and a centered 32×4dp drag handle.
- **`Snackbar`:** `Snackbar.make(view, text, duration)` renders above the
  content, supports `setAction` (runs once and dismisses), `dismiss()` and
  `isShown()`. A short duration times out on the guest clock; `INDEFINITE`
  (`-2`) stays until action or dismissal.
- **`PopupMenu`:** anchors below the target view, skips `setVisible(false)`
  items, invokes `OnMenuItemClickListener` with the selected `MenuItem`, fires
  `OnDismissListener`, and closes on Back.
- **`DatePickerDialog` / `TimePickerDialog`:** Material date calendar and
  time-wheel dialogs with stepper buttons (`Next month`, `Previous year`,
  `Next hour`, `Previous minute`), `OK`/`Cancel`, 12/24-hour formatting and
  the listener receiving the selected date or time.

## Lists, paging and tabs

- **`ListView`:** rows from `ArrayAdapter` or a custom `BaseAdapter`, row
  layout, `OnItemClickListener`, selection and
  `notifyDataSetChanged()` updates.
- **`RecyclerView`:** `LinearLayoutManager` and `GridLayoutManager` adapters
  with `ViewHolder` binding, updates and native fallback rendering.
- **`SwipeRefreshLayout`:** pull-down drag shows the refresh indicator and
  invokes `OnRefreshListener`; the app ends the refresh with
  `setRefreshing(false)`.
- **`ViewPager2`:** pages horizontally by swipe or `setCurrentItem`, clamps at
  both ends, supports orientation and `setUserInputEnabled(false)` to freeze
  paging, and dispatches `OnPageChangeCallback.onPageSelected`.
- **`TabLayout` + `TabLayoutMediator`:** `newTab`/`addTab`, selection and
  reselection listeners, `selectTab`, `getSelectedTabPosition`,
  `removeTab`/`removeAllTabs`; the mediator configures tab text from pager
  positions, keeps tab and pager selection synchronized in both directions,
  and stops syncing after `detach()`.

## Material 3 controls

The controls are implemented mainly in
[`259-material-controls.oil`](../oil/dex/259-material-controls.oil).

- **`Chip` and `ChipGroup`:** checkable chips with `setChecked`,
  `toggle`, checked-change listeners, close icons and
  `setOnCloseIconClickListener`, single-selection and selection-required modes,
  `check`/`clearCheck`, `getCheckedChipId`/`getCheckedChipIds`, plus both the
  modern `OnCheckedStateChangeListener` (checked ID list) and legacy
  `OnCheckedChangeListener` (single ID).
- **`NavigationBarView`, `BottomNavigationView`, `NavigationRailView`:**
  menu-driven destinations with selected/reselected listeners,
  `setSelectedItemId`, `getSelectedItemId`, label visibility modes
  (`LABEL_VISIBILITY_AUTO`, `SELECTED`, `LABELED`, `UNLABELED`) and badge
  support through `getOrCreateBadge` / `getBadge` / `removeBadge`. A
  **`BadgeDrawable`** exposes `setNumber`/`getNumber`, `setVisible`,
  background and text colors; `getMaxItemCount()` reports `5`.
- **`FloatingActionButton` and `ExtendedFloatingActionButton`:** click actions,
  icon resource/drawable/bitmap setters, `setSize` with `SIZE_MINI`,
  `SIZE_NORMAL` and `SIZE_AUTO`, `setExtended`, `extend`/`shrink`,
  `show`/`hide` with `isOrWillBeShown`/`isOrWillBeHidden`, alpha and background
  tint. Extended buttons paint their text next to the icon and hide it when
  shrunk.

## Biometrics, sharing, clipboard and connectivity

- **`BiometricPrompt` (AndroidX and platform):** AndroidX
  `androidx.biometric.BiometricPrompt` / `BiometricManager` and platform
  `android.hardware.biometrics.BiometricPrompt` / `CancellationSignal` are
  supported. `canAuthenticate` reports availability; `authenticate` opens the
  simulated biometric sheet and returns the result through
  `AuthenticationCallback` (`onAuthenticationSucceeded`,
  `onAuthenticationFailed`, `onAuthenticationError`). The sheet stays open
  after a mismatch until retry, success, cancel or negative button; canceled
  prompts report error `13` (with the negative-button label) or error `5`, and
  missing enrollment reports error `11`. Platform prompts support negative
  buttons, cancellation signals and `AuthenticationResult.getCryptoObject()`.
  Drive the shell with `biometrics --enrolled`, `--match`, `--fail` or
  `--cancel` and `configure`.
- **`ShareCompat` / `ACTION_SEND` / choosers:** an `ACTION_SEND` intent or
  `ShareCompat.IntentBuilder` opens a simulated share sheet showing title, MIME
  type, subject and text. **Copy** writes text to the guest clipboard and
  **Close** dismisses; the session also records an `android.share` event with
  MIME, title and text. No real external app or host share service is invoked.
- **`ClipboardManager`:** `setPrimaryClip` with `ClipData.newPlainText`,
  `getPrimaryClip`, `hasPrimaryClip`, `hasText`, `clearPrimaryClip` and
  `ClipData.Item.getText`. Writes are mirrored to the device clipboard, emit an
  `android.clipboard.write` event with text length (not text in some logs), and
  stay interoperable with the host `clipboard` command.
- **`ConnectivityManager`:** `getActiveNetwork`, `isActiveNetworkMetered`,
  `getNetworkCapabilities` with Wi-Fi/cellular transports and
  `NET_CAPABILITY_INTERNET` / `NET_CAPABILITY_VALIDATED`, plus
  `registerDefaultNetworkCallback`, `registerNetworkCallback` with
  `NetworkRequest` transport filters, and `unregisterNetworkCallback`.
  Callbacks fire on live configuration changes from `configure` (`online`,
  `wifi`, `airplane`, `networkProfile`); an offline profile reports
  `getActiveNetwork() == null`.

## Virtual Camera and WebView

- **Virtual Camera / `ACTION_IMAGE_CAPTURE`:** `startActivityForResult` with
  `MediaStore.ACTION_IMAGE_CAPTURE` opens the browser's picker prompt limited
  to one `image/*` item. Supply a built-in **Simulated Camera / Sample Photos**
  preset (`sunset`, `receipt`, `qr`, `diagram`, `portrait`) or a local file via
  `picker_respond`; the guest receives a decoded thumbnail through
  `Intent.getExtras().get("data")`. Cancel returns `RESULT_CANCELED` (`0`).
  The same sample photos serve document/photo pickers; see
  [picker limits](android-files.md#select-files-and-media).
- **`WebView` and `@JavascriptInterface`:** desktop Web Sim mounts sandboxed
  WebView iframes with `WebSettings`, `WebViewClient`, `WebChromeClient`,
  `loadUrl`, `loadDataWithBaseURL`, history (`goBack`), `evaluateJavascript`
  and JavaScript result callbacks. `addJavascriptInterface(object, name)`
  exposes `@JavascriptInterface` methods to page JavaScript with RPC back into
  the DEX VM; `removeJavascriptInterface(name)` detaches it. Local
  `file:///android_asset/` URLs resolve from the APK's assets, including the
  bundled local Mermaid renderer used by Cosmos (`readAsset` /
  `file:///android_asset/mermaid/` and `CosmosMermaid.done`). The hosted static
  browser builds disable native WebView hosts; use desktop Web Sim for this
  path. See [Android files](android-files.md) and
  [DEX parity Wave 2](../tests/dex-parity-wave2.test.mjs).

## DEX source headroom and builds

`oil/dex/` is compiled as a single Oil module. The compiler's `dex` target uses
`--workspace-pages=2048` (128 MiB) and `--wide-literals` in
[`scripts/compile-oil.mjs`](../scripts/compile-oil.mjs), raising the frontend
from the default 1 MiB source limit to:

- **3 MiB source ceiling** (`3,145,728` bytes) for the `oil/dex/` `.oil` files;
- 917,504 tokens, 4,096 source functions plus Wasm adapters;
- four 64 KiB pages (256 KiB total) of interned decoded string literals; each
  individual literal must still fit one 64 KiB page.

At Wave 8, `oil/dex/` contains 244 `.oil` files totalling about **2.76 MB**
(2.63 MiB), roughly **87.6%** of the 3 MiB ceiling, leaving about 389 KB
(12.4%) before the hard limit. The Wave 8 guard in
[`tests/docs-and-qa-wave8.test.mjs`](../tests/docs-and-qa-wave8.test.mjs)
enforces that `oil/dex/` stays **below 95% of 3 MiB** (2,988,441 bytes), while
[`tests/dex-parity-wave8.test.mjs`](../tests/dex-parity-wave8.test.mjs) checks
a looser 3,050,000-byte ceiling. Treat the 95% guard as the working budget so a
future feature does not silently push the module beyond what the compiler can
build.

Check source size and module freshness from the repository root:

```sh
wc -c oil/dex/*.oil | tail -n 1
node scripts/compile-oil.mjs --check dex
node --test tests/docs-and-qa-wave8.test.mjs tests/dex-parity-wave8.test.mjs
```

After changing `oil/dex/`, regenerate the checked-in module with
`node scripts/compile-oil.mjs dex` (or `npm run build:oil`) and run the DEX
parity tests. Compiled Java fixtures require Android SDK 35 Build Tools and a
JDK; they skip cleanly when absent. Full app replays are described in the
[Android release guide](github-android-releases.md).
