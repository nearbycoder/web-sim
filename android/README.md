# Android Compose source builds

Web Sim compiles selected Kotlin source from [Thumb Potato](https://github.com/nearbycoder/thumb-potato/tree/20a74ab242110db7e7b2490bda43c37664836ec1/android) and [Couch Potato](https://github.com/nearbycoder/couch-potato/tree/decbb4baa44bbaa015375285c21a78ed440fa526/android) with Compose Multiplatform for Wasm. Both appear under Android profiles. The browser draws each activity through Skia and WebGL. These examples require neither an Android SDK nor an emulator. Launching an APK goes through Web Sim’s separate DEX runtime.

## Build locally

Use Python 3, Git, Node.js with npm, and a Java 21 JDK. Run these commands from the repository root. The preparation script prints the path to the pinned app’s Gradle wrapper. Gradle 9.8.2 also works directly. The initial build needs access to GitHub and the dependency registries.

```sh
app=couch
wrapper=$(python3 scripts/prepare-compose.py --app "$app")
"$wrapper" -p android -PcomposeApp="$app" wasmJsBrowserDistribution
python3 scripts/prepare-compose.py --app "$app" --publish
```

Set `app=thumb` to build Thumb Potato. Thumb remains the default when the selectors are omitted. For development, pair `wasmJsBrowserDevelopmentExecutableDistribution` with `--publish --dev`. Publishing only copies the selected distribution into the ignored local `public/builds/<app>` directory. Refresh Web Sim to see new catalog entries.

Each source checkout is pinned under `.work/`. Set `THUMB_POTATO_SOURCE` or `COUCH_POTATO_SOURCE` to use an existing checkout of the corresponding revision. Source selection and platform adaptations operate on copies under `.work/compose/<app>/`. Each app has its own build output, package identity and [browser storage](../docs/storage.md).

## Test the builds

The Node tests run Kotlin/Wasm with a private in-memory activity store. They send text through the real activity bridge, check upstream layout predicates at three densities, and reload saved state. Couch tests also read the packaged TVmaze data from disk and wait for the upstream search debounce. The test runner supplies Skiko with its adjacent Wasm file. It does not open a browser, start a server or load remote artwork.

```sh
for app in thumb couch; do
  wrapper=$(python3 scripts/prepare-compose.py --app "$app")
  "$wrapper" -p android -PcomposeApp="$app" -PcomposeTests wasmJsNodeTest
done
node --test tests/storage-compose.test.mjs
```

Use a running Web Sim tab for layout checks. With [the CLI](../docs/agent-platforms.md), try the following steps.

```sh
node agent/cli.mjs launch couch galaxy-z-fold8 --fold closed
node agent/cli.mjs wait --runtime compose
node agent/cli.mjs inspect
node agent/cli.mjs fold open
node agent/cli.mjs configure '{"dark":true}'
node agent/cli.mjs inspect
```

- In **Couch Potato**, open Browse, type `Severance`, open the title and select Add to Watchlist. Try planning a night or changing the title’s status, then reopen the app in the same browser profile. The app's navigation bar changes at 600 dp and becomes a side rail at 840 dp. The original app also changes grid and detail layouts.
- In **Thumb Potato**, choose Get Started, pick a platform, continue and select Not Now. Search for `Hot Mitts` and open Settings. Check platform selections after folding or relaunching. The original Browse screen uses a wider grid at 600 dp.

## Scope

Couch Potato retains the upstream navigation scaffold, Tonight, Browse, provider and mood grids, detail, watchlist, planner, shuffle, and parts of Settings. Its upstream view models, entities, filters and Library run against browser adapters. The [source selection](couch_source.py) omits unsupported platform controls. A snapshot of 13 upstream feeds supplies 5,505 distinct series. Data comes from [TVmaze](https://www.tvmaze.com/) under [CC BY-SA](https://creativecommons.org/licenses/by-sa/4.0/). Poster URLs use the app’s guest HTTP transport. An offline session keeps the original artwork placeholders. Feed order and release dates approximate the live home rows. Movie charts, episode data, background alarms, system calendar, backup sharing, on-device AI, and TMDB sign-in are unavailable.

Thumb Potato uses the upstream welcome and browse screens with a two-game local library, simplified details and settings, preference storage and simulated notification controls. Neither source build changes an upstream checkout or a signed app.
