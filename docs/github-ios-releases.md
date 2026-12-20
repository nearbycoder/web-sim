# Test Web Sim with seven public iOS releases

From the project root, install the [usual dependencies](../README.md#run-locally) and use Python 3 to prepare the test set. No Apple SDK, GitHub login or running server is required.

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

## Check editing and persistence

Run these additional Node tests after preparing the default cache. They look in `.work/github-ipas/` and skip cases whose IPA is missing. A custom `--cache` directory applies only to the preparation script and the release test it starts.

```sh
node --test tests/ios-dabble-interactions.test.mjs tests/ios-services-oil-dabble.test.mjs \
  tests/ios-editable-sheet.test.mjs tests/ios-axolotl-navigation.test.mjs \
  tests/ios-axolotl-persistence.test.mjs tests/ios-representable-axolotl.test.mjs \
  tests/ios-split-presentation.test.mjs
```

- **Dabble 1.2.0** — [Create, find and edit a to-do](../tests/ios-dabble-interactions.test.mjs), including multiline notes and checklist rows. Complete and undo it, duplicate it, and move just the copy to Trash. On iPad, change tags and dates across launches. A [separate date test](../tests/ios-services-oil-dabble.test.mjs) advances one local day through a 23-hour daylight-saving transition in Los Angeles.
- **Axolotl 1.3.0** — [Select notes](../tests/ios-axolotl-navigation.test.mjs) in compact and three-column layouts. [Create and edit a note](../tests/ios-axolotl-persistence.test.mjs), fold and unfold the Duo, reopen the note by title, then edit and reopen it again. The test checks note IDs, Unicode text and revision history across two fresh guests.
- **All four Axolotl versions** — The [worker tests](../tests/ios-representable-axolotl.test.mjs) apply bold and quote formatting to a selected range, dismiss the keyboard, restart the guest and compare the reopened Markdown.

The persistence checks use encrypted app storage with an isolated IndexedDB implementation in Node. The [sheet tests](../tests/ios-editable-sheet.test.mjs) check field and button bounds, keyboard clearance and scrolling. The [split-view tests](../tests/ios-split-presentation.test.mjs) verify tap targets, selected ranges and scroll positions across columns. Check final pixels and physical input separately in the browser.

## Try a build in the browser

Preparation leaves the simulator library and browser data alone. To try either latest build, start Web Sim with `npm run dev`, then drag its cached IPA onto the page or use **Apps → +**. To install it in the local server library, run the corresponding command and refresh the tab.

```sh
npm run ipa -- .work/github-ipas/Dabble-iOS-unsigned.ipa
npm run ipa -- .work/github-ipas/Axolotl-iOS.ipa
```

The server installer can replace the build already installed for that app. Use the isolated test command to compare versions without changing your library.

For a manual persistence check, reopen the same IPA revision in the same browser profile. In Dabble, leave the editor with **Done** or **Back** to commit local drafts and allow the delayed save to finish. In Axolotl, pause after editing for the app’s autosave, then select the note by its rendered title after reopening.
