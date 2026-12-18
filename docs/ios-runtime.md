# Local iOS execution

Web Sim reads an unencrypted development IPA and runs supported ARM64 code in the browser. It preserves the input archive and its executable. Oil links a private guest-memory image, computes Swift field layouts and scans ARM64 code for long vector-copy blocks. The framework adapters evaluate supported SwiftUI bodies, bindings and actions in that guest. Unsupported framework calls can still prevent an app or an individual screen from running.

## Bundle data

The importer stores a separate read-only resource map alongside the decoded image catalog. On a browser import, the package stays in the local browser database. A CLI import places the resources behind the same local, same-origin endpoint as the image catalog. The app list omits data filenames and resource bytes. Reimport an older package to populate the resource map. Existing preferences and credentials keep the same app revision.

The supported main-bundle file types are JSON, GeoJSON, XML, CSV, plain text, Markdown, strings and stringsdict. The importer skips files over 4 MiB and limits these resources to 16 MiB total. It excludes hidden paths, nested apps, extensions, frameworks and signing folders. Data is read as bytes. No file is executed as browser code.

`Bundle.main` can resolve a resource by name and extension, including a subdirectory. Lookup tries the exact path, the language directory and then `Base.lproj`. A successful lookup returns a guest path under `/app/` or a corresponding file URL. `Data(contentsOf:)` reads that in-memory resource. Writes and deletes are rejected. The path never resolves on the host filesystem.

## Guest clipboard

Each running iOS app gets its own text pasteboard. A guest can read or replace its own text with `UIPasteboard.general.string`. The clipboard resets when that guest exits. It never reads or writes the computer's clipboard, preferences or app files.

In the local demo, open the first conversation and tap **Copy code** or **Copy response**. Expand the activity summary, tap a step, copy its input or output and use **Done** or Back. The command shown in the sheet is a record of an earlier action. Viewing it does not execute a command on the host.

Long-press a message with a guest context menu or a selectable code block and choose **Copy**. A SwiftUI `ShareLink` opens a local dialog showing the web origin or text length. **Copy** writes to the guest pasteboard. **Cancel** and Back leave it unchanged. The dialog never invokes a host sharing service.

The CLI and MCP `events` command report each write as `ios.clipboard.write` with a change count and UTF-16 length. The event contains no copied text. For example, inspect recent writes to one session with the following command.

```sh
node agent/cli.mjs events --session SESSION_ID --limit 250 --json |
  jq '.events[] | select(.type == "ios.clipboard.write") | .detail'
```

The optional offline regression checks the copied values inside guest memory, verifies each step and confirms the conversation survives Back.

```sh
WEB_SIM_TEST_DEMO_IPA=/path/to/demo.ipa node --test tests/activity.test.mjs
```

## Session details

The first demo conversation provides its own workspace data through a guest `URLProtocol`. Opening Details runs the app's appearance handlers. **Preview** shows the supplied preview rows, **Changes** opens a file diff with attributed source lines, and **Terminal → Agent commands** lists recorded processes. Select a process to inspect its output. Back returns to the terminal, then closes Details and runs the guest's disappearance handlers.

The UIKit bridge can initialize supported view and scroll view subclasses, track subviews, constraints, display links and gestures, and estimate font metrics. The demo test covers the guest's command history. It does not render a custom terminal canvas, start a shell or send commands to a host.

```sh
WEB_SIM_TEST_DEMO_IPA=/path/to/demo.ipa node --test tests/details.test.mjs
```

## Conversation updates

Swift can store a message ID, its text, arrays, an optional date and a sender in one labeled tuple. The guest needs the actual offset of each field when it builds the next row. The [tuple reader](../runtime/ios/tuples.mjs) decodes supported member types and labels, then asks Oil to align the fields. A write to the last field now leaves the original ID intact, so the app can distinguish successive messages.

The offline follow-up test supplies a synthetic prompt to the real guest composer. It verifies that the app's own `URLProtocol` handles the prompt and that both messages and replies remain visible after unfolding and folding. The test refuses host network traffic.

```sh
WEB_SIM_TEST_DEMO_IPA=/path/to/demo.ipa node --test tests/tuples.test.mjs
```

## Collection performance

Swift can insert into a newly allocated array, set or dictionary in place while it has one owner. The runtime tracks new buffers, checks copied values for nested buffer references and invalidates ownership on a retain or copy. Ownership transfers on Swift takes. The runtime forgets ownership at an event boundary or heap collection and lets Swift perform its normal copy-on-write checks.

To measure one offline follow-up, use a local development fixture with the demo chat protocol. The benchmark alternates between treating all sets and dictionaries as shared and allowing fresh, unaliased storage to be reused. It verifies the visible rows, the entered message and the program hash after every run.

```sh
node --test tests/collection-ownership.test.mjs
node tests/collection-benchmark.mjs /path/to/demo.ipa 3
```

The output reports medians after one warmup pair. The timer starts at the Send gesture and stops when both replies are present in the guest view tree. Heap bytes describe the guest heap at that point. The benchmark excludes browser painting, display refresh and network latency.

## ARM64 translation

Very long straight-line SIMD copies can exhaust the browser CPU translator's workspace during translation. [The Oil scanner](../oil/arm64.oil) counts single and paired 128-bit register transfers in 4 MiB input chunks, preserving each block across chunk boundaries. The [CPU adapter](../runtime/ios/cpu.mjs) uses the resulting stop addresses to split large blocks on entry. Execution continues from the same PC with guest registers intact. No instruction patch or per-instruction callback is required.

When an ARM64 `BL` or `BLR` precedes a long copy, a framework call can return directly to that block. The adapter keeps its translation limit across the call and restores the caller's limit after any nested guest execution.

Rebuild the modules using the pinned Oil compiler and run the synthetic tests from the repository root.

```sh
npm run build:oil
node --test tests/translation.test.mjs tests/inline-content.test.mjs tests/bundle-resources.test.mjs
```

To compare the scanner with a JS reference, pass the ARM64 executable from a local install and an optional sample count.

```sh
node tests/translation-benchmark.mjs .work/ios-apps/APP_ID/program 35
```

The benchmark checks that the scanners produce identical boundaries, alternates their order and discards three warmups. The Oil timing includes copying the code into Wasm memory and creating the returned JS map. This measures one-time preparation cost. It does not measure display refresh, frame delivery or input latency.

For the private development fixture, the following optional checks run the worker against offline network responses. They exercise local demo navigation, a bundled catalog, a transient menu, queued editor input, a settings sheet and Back without sending a message, selecting a file or changing a model.

```sh
WEB_SIM_TEST_DEMO_IPA=/path/to/demo.ipa node --test tests/bundle-resources.test.mjs tests/transport-worker.test.mjs
```
