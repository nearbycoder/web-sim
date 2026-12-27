# Web Sim on GitHub Pages

## Test a build in Studio

[Open Studio](https://nearbycoder.github.io/web-sim/studio/) in a recent Chromium browser. Choose a trusted standalone APK (up to 512 MiB), an unencrypted device IPA or a device build named `.app.zip` or `-iOS-unsigned.zip` (up to 128 MiB). Studio reads the file in a browser worker. It does not upload your archive or save a copy of it. Choose the file again after a reload.

Try [Daylight](https://nearbycoder.github.io/web-sim/studio/?app=daylight), [Focus Dial](https://nearbycoder.github.io/web-sim/studio/?app=focus), [iOS Tally](https://nearbycoder.github.io/web-sim/studio/?app=ios-tally), [Android Tally](https://nearbycoder.github.io/web-sim/studio/?app=android-tally), [Touch Lab](https://nearbycoder.github.io/web-sim/studio/?app=touch) or [Local alerts](https://nearbycoder.github.io/web-sim/studio/?app=alerts). Pick a device for the current platform, rotate it, unfold foldables, scroll with the mouse wheel, or open **Device controls** from the dock to adjust appearance (`Light`/`Dark`/`System`), Dynamic Type, Reduce Motion, Layout Bounds Overlay, Soft Keyboard, simulated location presets or custom coordinates, locale, 24-hour clock, shake, and biometric match/fail. **Inspect** shows the controls and visible text that the guest exposes. Select a control to tap it, or use **+** to append a step. In **Tests**, type with step autocomplete hints and press **Run test** or Ctrl/Command + Enter. Here is a short test for either Tally app.

```text
tap "Reset"
tap "Add one"
expect "Tap recorded"
```

Tests are plain text with one command per line across 15 commands (`tap`, `longpress`, `expect`, `expect-absent`, `type`, `swipe`, `wait`, `rotate`, `fold`, `appearance`, `shake`, `location`, `key` with `Back`, `Enter`, `Escape`, `VolumeUp`, `VolumeDown`, `Mute`, `Home`, `Recents`, `Lock`, plus `back` and `restart`). Use the book button to see the available commands. The editor supports at most 80 steps and 16,384 characters. Save tests as files to reuse them. Studio never executes a test as JavaScript.

The Local alerts example asks you to allow notifications on the simulated device. Choose **Allow** to exercise posting, updating and removing an alert. Studio waits for your choice within the test's one-minute limit. It never requests permission to show notifications on your computer.

The hosted guest runs offline. The browser fetches the site, runtimes and selected examples from GitHub Pages. Embedded WebViews (`WKWebView` / Android `WebView`), sign-in, an app web gateway, external pickers, CLI and MCP require the desktop version. The **Data** panel reads selected settings and file metadata. The browser keeps app state in IndexedDB under a tab profile and build digest. Use **Clear app data** to reset the running build. Use test data on this shared GitHub Pages origin. Browser storage policies may remove saved state.

## Try the home page playground

The [public site](https://nearbycoder.github.io/web-sim/) runs two offline examples directly in the browser. Select [Daylight](https://nearbycoder.github.io/web-sim/?app=ios#playground) to change the temperature units or location. In [Focus Dial](https://nearbycoder.github.io/web-sim/?app=android#playground), drag the dial and start the timer. The command buttons send input directly to the running example and show the equivalent CLI or MCP calls. To use a real CLI or MCP client, follow the [desktop guide](desktop.md).

The header switch changes the page theme without restarting the app. The three footer buttons select the system setting, light mode or dark mode. A [dark](https://nearbycoder.github.io/web-sim/?theme=dark) or [light](https://nearbycoder.github.io/web-sim/?theme=light) link previews the chosen theme without saving it. A visitor’s explicit choice stays in the browser when local storage is available.

## Build the site

Run these commands at the repository root with Node.js 22.14 or newer.

```sh
npm ci
npm run check
npm run build:site -- --fetch
```

The build reads the version in [package.json](../package.json) and downloads that GitHub release’s `SHA256SUMS`, `web-sim-examples.zip` and `THIRD-PARTY-NOTICES.txt`. It checks both files against the manifest and checks for all six desktop entries and the provider source archive. The static site goes to `dist/pages/`. Each build replaces the previous Pages output. Keep personal files outside this directory.

To test an unreleased version, [package all targets with examples](desktop.md#package-and-test-a-desktop-release), then run `npm run build:site`. The default input is `dist/v<version>/`. Use `npm run build:site -- --downloads PATH` to select another directory containing the three release files. Download links always point at the published version.

## Check the result

```sh
node --test tests/site*.test.mjs
```

The tests check the download targets, local links, theme behavior, content security policy and example selection. The two-engine test also runs if the example ZIP is present in `dist/v<version>/`. To include it on a fresh checkout, download the inputs with the GitHub CLI and run the build to verify them.

```sh
tag="v$(node -p "require('./package.json').version")"
gh release download "$tag" --repo nearbycoder/web-sim --dir "dist/$tag" \
  --pattern SHA256SUMS --pattern web-sim-examples.zip --pattern THIRD-PARTY-NOTICES.txt
npm run build:site
node --test tests/site*.test.mjs
```

The [player build](../scripts/release/site-guest.mjs) uses the desktop iOS worker and Android DEX runtime. It checks the bundled examples’ identities, emits their original bytes and loads each engine on demand. The [static host](../site/guest-offline.ts) uses temporary memory and disables guest transport, file pickers and web views. It has no desktop control endpoint. The phone, tablet and foldable images under Device profiles are captures of Daylight. The separate [Studio build](../scripts/release/site-studio.mjs) includes the import worker, local storage and six original release examples. It uses an offline transport and a static allowlist of runtime assets.

## Publish a new version

GitHub Pages serves the root of the `gh-pages` branch. After the release files are public, run `npm run build:site -- --fetch` from the matching source revision. Use a temporary clone of the Pages branch and stage only the generated site. These commands use a POSIX shell.

```sh
set -eu
tag="v$(node -p "require('./package.json').version")"
out="$PWD/dist/pages"
test -f "$out/.nojekyll"
test -f "$out/index.html"
test -f "$out/guest/player.js"
test -f "$out/studio/index.html"
pages=$(mktemp -d)
git clone --branch gh-pages --single-branch --depth 1 "$(git remote get-url origin)" "$pages"
git -C "$pages" --work-tree="$out" add --all --force
if test -f "$pages/studio/modules.txt"; then
  git -C "$pages" --literal-pathspecs restore --staged --pathspec-from-file=studio/modules.txt
fi
git -C "$pages" diff --cached --stat
```

Review the staged paths before pushing. The site includes two playground apps, six Studio examples, their engines, static assets and license notices. Studio lists its current JavaScript modules in `studio/modules.txt`. The restore step keeps one previous set of modules available for cached pages and open tabs that switch engines. Skip that step if you need to withdraw a module immediately. Keep all local app libraries, credentials, desktop ZIPs and private fixtures out of the branch.

```sh
git -C "$pages" commit -m "Publish Web Sim site for $tag"
git -C "$pages" push origin HEAD:gh-pages
```

When Pages finishes, open the [playground](https://nearbycoder.github.io/web-sim/#playground), exercise both apps, switch themes and check the six [download links](https://nearbycoder.github.io/web-sim/#downloads). If a tab still has an older HTML document cached, reload it.
