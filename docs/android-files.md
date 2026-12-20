# Android app-private files

Each browser DEX task owns a virtual directory tree under `/data/user/0/<package>`. Its `files`, `cache`, `code_cache` and `no_backup` directories are private to that task. The parent directories exist for path traversal. A guest cannot list them, write outside its package, or open a host file.

The Oil runtime supports `java.io.File` path and canonical name queries, access flags, timestamps, file and directory creation, temporary files, listings, moves and deletion. `Context.getDir` creates named app directories. `getDatabasePath` resolves a private database path. Apps can use `FileInputStream`, `FileOutputStream` and the corresponding `Context` methods for private and append modes. Flush, sync or close an output stream before reloading.

## Volumes and limits

| Volume | Contents | Entries | Lifetime |
| --- | --- | --- | --- |
| Package directory, including `files`, `code_cache`, `no_backup` and databases | 8 MiB total | 512 including initial directories | Saved with the app's preferences when browser storage is available |
| `getCacheDir()` and its descendants | 16 MiB total | 512 below the cache root | Survives Activity recreation and starts empty in a new VM |

To replace a file atomically, create the temporary file on the same volume and rename it over the destination. Cross-volume renames fail. Open streams keep the original file after a rename, replacement or deletion. Unlinked files still count against both limits until their last stream closes or the VM reclaims abandoned handles. The cache has no automatic eviction during a task.

Names allow 255 UTF-8 bytes and paths allow 4,096 UTF-16 units. `StatFs` reports remaining whole 4 KiB blocks. Call `restat` to refresh its snapshot or use live `File` space queries. SQLite databases retain a 256 KiB limit. `ImageDecoder` accepts private JPEG files up to 1 MiB and PNG files up to 256 KiB. `BitmapFactory.decodeByteArray` accepts encoded slices up to 256 KiB. Images are limited to 4,096 pixels per side and 1,048,576 pixels total. For single-scan, 8-bit baseline JPEGs, `ImageDecoder` can also read up to 5,242,880 source pixels and downsample directly into that output budget. Its header listener receives the original dimensions. Use bounded stream reads for larger files. A Java byte array holds at most 1 MiB and a guest string holds at most 1,048,576 UTF-16 units.

## Saved records

Directory mutations and flushed writes share one encrypted `dexPreferences` record with committed preferences, scoped to the tab profile, package and APK revision. The browser writes the latest commit asynchronously. Closing the page can interrupt a pending write.

- Version 1 holds preferences alone.
- Version 2 includes a validated directory tree and up to 256 KiB of inline file data. The entire record fits in 1 MiB. Older records are validated against these limits before discarding their old `cache` subtree.
- Version 3 stores up to 1 MiB of preferences and directory metadata followed by up to 8 MiB of file contents in directory traversal order. The runtime uses version 3 only when the file data or the combined record exceeds a version 2 limit. Unlinked files and the cache mount are excluded from both formats.

A malformed snapshot starts a temporary, empty task and leaves the saved record intact. Guest-local AndroidKeyStore software keys use a separate encrypted `dexKeystore` field. Replacing a key record or disposing of the task clears its previous in-memory key bytes.

Run `node --test tests/dex-{files,cache-files,durable-files,large-reader,preferences,sqlite}.test.mjs` in Bash with a JDK and Android SDK 35 installed. The SDK fixtures exercise compiled Java callers, offline reloads, storage limits and rejected snapshots.
