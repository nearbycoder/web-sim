# SwiftUI sheets and file previews

A sheet is driven by the app’s Swift code. The runtime reads the Bool binding or the optional item passed to the SwiftUI sheet modifier, runs the supplied content closure and renders the returned view. An optional item can reuse spare bits in its payload. The adapter consults the value witness for its nil representation. It keeps the presenting navigation stack while the sheet owns a separate stack.

Back, a downward pull on the grabber, and a guest dismissal action all return through the same binding. A disabled interactive dismissal blocks the grabber. The parent view’s controls remain unavailable through the pointer and agent until the child disappears. The renderer lays out the guest’s toolbar, form sections, title, labels and editor controls with the available safe area and current appearance.

The supported SwiftUI subset includes nested presentation up to eight levels, inline optional sheet roots, navigation destinations, labeled sections, text and secure fields, toggles, pickers and a selection of scrollable builder layouts. A presentation containing an unsupported view or modifier can be blank or report an unsupported import. This is a compatibility layer with its own layout engine. It does not reproduce every platform animation, detent, font or modifier.

## Files generated in the app

Some apps create example documents dynamically. The runtime runs the original image and PDF drawing closures with a scoped graphics context. The supported operations include fills, rounded rectangles, straight line paths and plain text. Browser workers use OffscreenCanvas and a PNG encoder. Headless Node falls back to rectangular fills and straight strokes without font rendering. The PDF writer supports simple pages, paths and a built-in Helvetica font with printable ASCII text. It approximates rounded corners as rectangles in PDF output. An image can contain up to 4,194,304 pixels. Each drawing block allows up to 65,536 operations including drawn characters or path points, and a PDF may have up to 64 pages.

Foundation adapters handle Data base64 decoding, including the ignore-unknown-characters option, indexed byte iteration, ISO date formatting, nested dictionaries and UTF-16 substring ranges. NSRegularExpression uses JavaScript’s Unicode regular expressions. It supports case-insensitive, literal, dot-matches-newline and multiline options. ICU-specific expressions and matching options may differ. File URLs and temporary directories resolve inside the simulated process.

## Selecting documents and photos

An app can present SwiftUI fileImporter or PhotosPicker, directly or through a supported ViewModifier. The browser prompt offers a computer file input alongside five **Simulated Camera / Sample Photos** presets (`sunset`, `receipt`, `qr`, `diagram`, `portrait`), and can also be driven by CLI/MCP `picker_respond`. It sends the selected bytes, MIME type and filename to the iOS worker. A selection can include up to 32 files totaling 8 MiB, subject to a smaller guest limit. Cancel or Back clears the guest presentation binding. The runtime rejects a stale picker ID and ignores input to controls behind the active picker.

A redraw can construct a new Swift Binding for the same visible request. The browser keeps its selection when the presenter, callback and accepted types still match. When a unique presenter moves from a sheet to a split column on the same model, the worker restores its pending presentation and uses the newly mounted view’s callbacks. The tests unfold and refold a Duo with the dialog open before importing the selection.

The runtime exposes the active request as `guest.picker` with `id`, `kind`, `accept`, `multiple` and `limit`. The browser adapter returns `guest.pickerResult(id, [{name, type, bytes}])`, followed by `guest.advance()`. An empty array cancels. The picker creates in-memory URLs scoped to that guest and implements Swift URL access, file size, Data reads, uniform type identifiers and PhotosPickerItem data transfer. An app can subsequently upload a selected file using its own network code. Choose synthetic files when testing a live service.

The worker can decode JPEG (including EXIF orientations 1–8) and noninterlaced 8-bit grayscale or RGB PNG images, with or without alpha. Image import accepts up to 1,048,576 pixels, at most 4,096 pixels on either side, and 8 MiB of encoded input. The JPEG decoder has an additional 32 MiB allocation cap. Larger images and HEIC/camera hardware capture are unsupported. The display receives a re-encoded PNG thumbnail at most 96 pixels on either side, with source metadata removed.

## Reproduce the checks

Run the synthetic fixtures without an Apple SDK. The renderer tests check device sizes, appearance, hit regions and interactive dismissal. The continuation tests include both immediate and suspended Task.value results.

```sh
node --test tests/ios-bridges.test.mjs tests/continuations.test.mjs tests/sheets.test.mjs tests/pickers.test.mjs tests/ios-modal.test.mjs tests/ios-gestures.test.mjs
```

An optional private development fixture exercises the actual app’s own local demo responses. It denies external requests and checks hashes of the original archive and executable after each run.

```sh
WEB_SIM_TEST_DEMO_IPA=/absolute/path/to/development.ipa node --test tests/sheets.test.mjs tests/pickers.test.mjs
```

The optional scenarios open Other server and return, change a model while editing a draft, fold and unfold, create a session, and exercise settings navigation. The Inbox scenario opens the file from View comment, switches between formatted text and numbered source rows, posts a comment in the local demo, and checks the badge and preserved sheet on a wider layout. The tests use a fresh process state and do not sign in or reach a live workspace.

The Files scenario opens My files, imports a synthetic document and photo, and opens outputs → reconnect-review.md. The app’s local demo acknowledges both uploads but continues to serve its original directory listing. The test checks the actual request contents and responses. A separate composer scenario verifies selecting, canceling, removing and submitting attachments, including the filename, bytes, MIME type, checksum and resulting user message in the guest.

## Translation checks

The first Oil pass locates oversized straight-line ARM64 vector copies. The second identifies direct branches targeting the interior of these blocks, including negative displacements and branches crossing chunk boundaries. It screens potential target pages in Wasm and confirms the exact interval before recording a stop. The translator can then resume safely inside a block without rewriting the executable. To compare both passes with independent JavaScript references, run the following command with an extracted local ARM64 executable.

```sh
node tests/translation-benchmark.mjs /absolute/path/to/program 15
```

The benchmark compares every address, alternates execution order, and reports median and p95 milliseconds after three warmups. This measures startup scanning only. It does not estimate display refresh rate or frame pacing.
