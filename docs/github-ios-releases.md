# Test Web Sim with seven public iOS releases

From the project root, install the [usual dependencies](../README.md#run-from-source) and use Python 3 to prepare the test set. No Apple SDK, GitHub login or running server is required.

```sh
python3 scripts/prepare-ios-releases.py --test
```

The first run downloads about 17.5 MB from [Dabble releases](https://github.com/nearbycoder/dabble/releases) and [Axolotl releases](https://github.com/nearbycoder/axolotl/releases). The [preparation script](../scripts/prepare-ios-releases.py) checks each IPA’s byte count, archive SHA-256 and ARM64 executable SHA-256. It keeps verified files in the ignored `.work/github-ipas/` cache. An unexpected file stops preparation and stays untouched. Use a fresh directory with `--cache DIR` to keep an existing cache intact.

## Choose a release or work offline

```sh
# Show the pinned URLs, checksums, versions and cache paths without downloading.
python3 scripts/prepare-ios-releases.py --list

# Download only the newest pinned IPA for each app.
python3 scripts/prepare-ios-releases.py --latest

# Exercise one older release.
python3 scripts/prepare-ios-releases.py dabble --version 1.1.0 --test

# Require the full cache and run all seven tests without downloading.
python3 scripts/prepare-ios-releases.py --offline --test
```

For CI, use `--test` to require every selected release. A missing file in offline mode, invalid checksum, guest failure or empty selection fails the command. The regular `node --test tests/ios-github-releases.test.mjs` command runs the preparation checks and any cached releases in the default directory. It skips absent fixtures and never downloads an IPA.

## What the checks exercise

The [release test](../tests/ios-github-releases.test.mjs) gives each unchanged binary a fresh Web Sim guest. The preparation script starts Node with read access to the selected IPAs and runtime files. The test rejects external requests. Every run starts on iPhone 18 Pro, switches to a closed iPhone Duo, opens Settings, unfolds the Duo, switches to an iPad Pro in landscape, dismisses Settings and returns through portrait and folded layouts to the phone. The test checks the archive and executable hashes again after the guest actions.

| App | Pinned versions | Additional checks |
| --- | --- | --- |
| Dabble | 1.0.0, 1.1.0, 1.2.0 | Open Today, scroll until its title appears, scroll back, return home and use Done to dismiss Settings. |
| Axolotl | 1.0.0, 1.1.0, 1.2.0, 1.3.0 | Check Appearance in Settings. Tap New Note on iPad and verify the Notes badge changes from 2 to 3 and stays at 3 on the phone. |

## Check editing, attachments and reminders

Run these additional Node tests after preparing the default cache. They look in `.work/github-ipas/` and skip cases whose IPA is missing. A custom `--cache` directory applies only to the preparation script and the release test it starts. Use the full set to exercise attachment handling on all four Axolotl versions.

```sh
node --test tests/ios-dabble-interactions.test.mjs tests/ios-services-oil-dabble.test.mjs \
  tests/ios-dabble-worker-reminders.test.mjs tests/ios-editable-sheet.test.mjs

node --test tests/ios-axolotl-navigation.test.mjs tests/ios-axolotl-attachments.test.mjs \
  tests/ios-axolotl-persistence.test.mjs tests/ios-representable-axolotl.test.mjs \
  tests/ios-split-presentation.test.mjs tests/ios-visionkit.test.mjs
```

### Dabble 1.2.0

The [interaction tests](../tests/ios-dabble-interactions.test.mjs) create, find and edit to-dos with multiline notes and checklists. They exercise swipe and context actions after redraws, undo completion, duplicate a task and trash only the edited copy. Further checks move a task under a project heading, rename a nested project, convert a scheduled task to a project and verify the Logbook. On iPad, switching columns commits the project's title and notes. Dates and tags survive a cold launch.

The reminder tests grant or deny simulated notification permission, edit a reminder's time, relaunch the app and complete a task to cancel its pending reminder. With permission denied, the scheduled task remains in Upcoming. Completing a daily task creates its next occurrence through Dabble's own logic. Web Sim supports [calendar (one-shot, repeating, and partial `NSDateComponents`) and time-interval notification triggers](ios-runtime.md#local-reminders).

The [date test](../tests/ios-services-oil-dabble.test.mjs) advances through a 23-hour local day in Los Angeles. The [worker test](../tests/ios-dabble-worker-reminders.test.mjs) moves a simulated clock across that transition, restarts before the reminder is due and suspends the guest through the due time. Dabble restores the task and resubmits the reminder. The worker posts it once on resume, with no external request.

### Axolotl 1.0.0 through 1.3.0

The [worker tests](../tests/ios-representable-axolotl.test.mjs) apply bold and quote formatting to a selected range, dismiss the keyboard, restart the guest and compare the reopened Markdown. The [attachment tests](../tests/ios-axolotl-attachments.test.mjs) use generated PNG, JPEG and text files. They cancel a selection, insert multiple items, edit around inline images and restore a removed photo through Version History. The tests compare attachment links, stored bytes and thumbnails after fresh launches. They also draw a sketch on iPhone and verify the saved image after editing and reopening its note.

On **1.3.0**, the [navigation tests](../tests/ios-axolotl-navigation.test.mjs) reopen a selected note after Back, unfold and refold the Duo, and switch notes in a three-column iPad layout. The [persistence test](../tests/ios-axolotl-persistence.test.mjs) checks note IDs, Unicode text and revisions across two fresh guests. An additional iPad sketch check cancels one drawing, tries an empty insert and saves a larger drawing.

The [Settings and availability tests](../tests/ios-visionkit.test.mjs) check that Appearance, Font and **Keep tags when exporting** survive device changes. The system Shortcuts destination and VisionKit scanning are unavailable. The tests exercise the preference without performing an export.

The persistence checks use encrypted app storage with an isolated IndexedDB implementation in Node. The [sheet tests](../tests/ios-editable-sheet.test.mjs) check field and button bounds, keyboard clearance and scrolling. The [split-view tests](../tests/ios-split-presentation.test.mjs) verify tap targets, selected ranges and scroll positions across columns. Check final pixels and physical input separately in the browser.

## Try a build in the browser

Preparation leaves the simulator library and browser data alone. To try either latest build, start Web Sim with `npm run dev`, then drag its cached IPA (or `.app.zip` / `-iOS-unsigned.zip`) onto the page or use **Apps → +**. This stores the import in the browser's IndexedDB. For a server installation, run the corresponding command and refresh the tab.

```sh
npm run ipa -- .work/github-ipas/Dabble-iOS-unsigned.ipa
npm run ipa -- .work/github-ipas/Axolotl-iOS.ipa
```

The server installer can replace the build already installed for that app. Other tabs connected to the same server can see the install after refreshing. Use the isolated test command to compare versions without changing your library. For other device archives, see [accepted iOS formats and matching web builds](ios-runtime.md#install-and-launch).

For a manual persistence check, use the same build, tab and origin. Allow time for the app's delayed save before refreshing.

- In Dabble, allow simulated notifications, choose **New To-Do**, enter a title and tap the calendar button. Turn on **Add Reminder**, choose a future local date and time, then tap **Done** in the picker and editor. Reopen **Upcoming** after reload. Keep the app running to check delivery in the simulator.
- In Axolotl, open a note and choose **More → Attach → Photo**, **File** or **Sketch**. For a photo or document, select a small test file and press **Open**. For a sketch, draw a line and tap **Insert**. Edit next to the attachment, wait for autosave, reload and select the note by title. A sketch becomes a static PNG. See [picker and drawing limits](ios-runtime.md#attachments-and-sketches).
