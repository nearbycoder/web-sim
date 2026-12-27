# Android app-private files

Each browser DEX task owns a virtual directory tree under `/data/user/0/<package>`. Its `files`, `cache`, `code_cache` and `no_backup` directories are private to that task. The parent directories exist for path traversal. A guest cannot list them, write outside its package, or open a host file.

The Oil runtime supports `java.io.File` path and canonical name queries, access flags, timestamps, file and directory creation, temporary files, listings, moves and deletion. `Context.getDir` creates named app directories. `getDatabasePath` resolves a private database path. Apps can use `FileInputStream`, `FileOutputStream` and the corresponding `Context` methods for private and append modes. Flush, sync or close an output stream before reloading.

## Volumes and limits

| Volume | Contents | Entries | Lifetime |
| --- | --- | --- | --- |
| Package directory, including `files`, `code_cache`, `no_backup` and databases | 8 MiB total | 512 including initial directories | Saved with the app's preferences when browser storage is available |
| `getCacheDir()` and its descendants | 16 MiB total | 512 below the cache root | Survives Activity recreation and starts empty in a new VM |

To replace a file atomically, create the temporary file on the same volume and rename it over the destination. Cross-volume renames fail. Open streams keep the original file after a rename, replacement or deletion. Unlinked files still count against both limits until their last stream closes or the VM reclaims abandoned handles. The cache has no automatic eviction during a task.

Names allow 255 UTF-8 bytes and paths allow 4,096 UTF-16 units. `StatFs` reports remaining whole 4 KiB blocks. Call `restat` to refresh its snapshot or use live `File` space queries. SQLite databases support up to 4 MiB per database (`SQL_MAX_BYTES`), 256 KiB per blob (`SQL_MAX_BLOB`), 32,768 cells/VM opcodes (`SQL_MAX_CELLS`), 1 MiB cursor window (`SQL_MAX_CURSOR_BYTES`), 256 columns, 999 bindings, 65,535-byte text values, and up to 16 open connections. `ImageDecoder` accepts private JPEG files up to 1 MiB and PNG files up to 256 KiB. `BitmapFactory.decodeByteArray` accepts encoded slices up to 256 KiB. Images are limited to 4,096 pixels per side and 1,048,576 pixels total. For single-scan, 8-bit baseline JPEGs, `ImageDecoder` can also read up to 5,242,880 source pixels and downsample directly into that output budget. Its header listener receives the original dimensions. Use bounded stream reads for larger files. A Java byte array holds at most 1 MiB and a guest string holds at most 1,048,576 UTF-16 units.

Android `WebView` instances in desktop Web Sim support `WebSettings`, `WebViewClient`, `WebChromeClient`, `evaluateJavascript`, and `@JavascriptInterface` (`addJavascriptInterface` / `removeJavascriptInterface`).

## Select files and media

An app can request documents with `ACTION_OPEN_DOCUMENT` or `ACTION_GET_CONTENT` and photos or videos with `MediaStore.ACTION_PICK_IMAGES`. The [browser prompt](../web/file-picker.ts) shows the requesting app and its limits, with both a computer file input and **Simulated Camera / Sample Photos** presets (`sunset`, `receipt`, `qr`, `diagram`, `portrait`). Choose files or sample photos and press **Open** (or respond via CLI/MCP `picker_respond`) to pass copies to the guest, or **Cancel** to return an empty result. Folder requests are canceled. The app cannot browse the host filesystem or photo library. Use test files because an app can retain or transmit the data you give it.

Each prompt accepts up to 16 items, subject to the app's MIME types, selection count and remaining quota. Each item can be at most 1 MiB. A task can retain up to 4 MiB across all selections and up to 256 temporary read grants. Only one prompt can be pending. A conflicting request is canceled without replacing the first.

The guest receives read-only content URIs, with multiple selections in `ClipData` order. Through [ContentResolver](../oil/dex/224-picker-content.oil) it can query the display name, size and MIME type and open independent input streams. The grants expose no host path. They survive Activity recreation in the same task and expire when the VM closes. Persistable URI permission is unavailable. To keep a selected attachment after a cold launch, the app must save its own copy in durable storage.

## Saved records

Directory mutations and flushed writes share one encrypted `dexPreferences` record with committed preferences, scoped to the tab profile, package and APK revision. The browser writes the latest commit asynchronously. Closing the page can interrupt a pending write.

- Version 1 holds preferences alone.
- Version 2 includes a validated directory tree and up to 256 KiB of inline file data. The entire record fits in 1 MiB. Older records are validated against these limits before discarding their old `cache` subtree.
- Version 3 stores up to 1 MiB of preferences and directory metadata followed by up to 8 MiB of file contents in directory traversal order. The runtime uses version 3 only when the file data or the combined record exceeds a version 2 limit. Unlinked files and the cache mount are excluded from both formats.

A malformed snapshot starts a temporary, empty task and leaves the saved record intact. Guest-local AndroidKeyStore software keys use a separate encrypted `dexKeystore` field. Replacing a key record or disposing of the task clears its previous in-memory key bytes.

## Verification

Run the compiled Java fixtures in Bash with a JDK, Android platform 35 and Build Tools 35.0.0. They check offline reloads, storage limits, rejected snapshots, selection order and read grants. The [browser prompt tests](../tests/dex-picker-browser.test.mjs) use a simulated file input to check validation before reading, cancellation during reads and stale replies.

```sh
node --test tests/dex-{files,cache-files,durable-files,large-reader,preferences,sqlite}.test.mjs
node --test tests/dex-{picker,picker-browser,text-selection}.test.mjs
```

For an end-to-end app replay with local file and media selections, see [the optional Slip fixture](github-android-releases.md#other-local-fixtures).
