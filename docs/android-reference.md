# Android reference device

The optional reference mode runs a real Android APK on the dedicated WebSim emulator. It uses ADB and scrcpy to relay that device's display, audio and input. The normal browser runtimes remain local. Choosing a build in the browser or using the agent's library install command does not install anything on an emulator.

## Install a reference build

The local Android SDK must provide platform tools, the emulator and the Android 35 Google APIs x86_64 image under `.work/android-sdk`. The capture server is scrcpy 5.1 at `.work/downloads/scrcpy-server`. Start the simulator server and explicitly name one or more local standalone APKs in another terminal.

```sh
npm run android -- /absolute/path/to/Example.apk
```

The command checks the WebSim AVD on `emulator-5580`, imports the file into the local catalog, verifies a private copy against the archive SHA-256, then requests an Android install with `-r`. This preserves existing application data when Android accepts an update. It neither uninstalls the previous app nor grants runtime permissions automatically. Use a test device and data you can replace.

Open the path printed by the command on the simulator origin. For example, the relative path begins with `/?runtime=reference&app=apk-` and ends with the first 32 hexadecimal characters of the archive digest. Reload an already open reference tab after installing another build.

Without an APK argument, `npm run android` retains the original example game setup. Stop the emulator with `npm run android -- stop`.

## Declare an Android reference for a browser build

A server-published browser build can point to its matching standalone Android release. Use the public catalog manifest with its unique `id`, Android-compatible `engine` and `bundle` package name. Include the original release APK’s 64-character lowercase SHA-256 in `hashes["Android.apk"]` and the fully qualified launcher class or activity alias in `android.activity`. An optional `platforms` list must include `android`. The browser build revision may differ from the APK digest.

Publishing a manifest never installs a package. Use the explicit setup command to install the matching APK on the dedicated AVD. The server offers the public build ID only when the installed base APK matches that package and digest. A client cannot supply its own package, activity or filesystem path in the session URL.

Older public manifests may omit the activity. After matching the digest, Web Sim asks Android’s package manager for that package’s `MAIN` activity in the `LAUNCHER` category. A relative activity name expands under that package. Unresolved, ambiguous, unsafe or wrong-package responses exclude the build. Explicit invalid activity declarations and split APK sets are ineligible.

## What the simulator verifies

Only the designated AVD is eligible. For imported apps the catalog ID, revision, stored archive digest, on-disk program and installed Android base APK must match. An installed package name alone cannot identify a build. The launcher uses the registered fully qualified activity. A new version of the same package replaces its previous version on the emulator. The catalog may retain both versions.

Only one tab can use the reference device at a time. The reference catalog reports `device.occupied`. A second tab receives a busy message and leaves the first tab connected. To change tabs, disconnect the reference in the original tab first. Size, density, rotation and light or dark appearance apply to the virtual device. Opening a foldable uses its inner display density, which can differ from the cover density. The reference stream uses a 45 fps capture limit. Browser-native execution has its own frame scheduling.

A standalone APK must include a launchable activity and support the emulator's ABI, Android version and installed services. Split APK sets are unsupported. Android may refuse a downgrade or a differently signed update. An installation failure leaves the catalog import available for browser inspection. Running a build on this reference device does not establish that its Android APIs work in browser-only mode.

## Verification

```sh
node --test tests/android-reference.test.mjs
```

These tests use a synthetic ADB endpoint. With the local Android 35 build tools present, they also create an isolated binary Android manifest and exercise the explicit shell command through the real APK importer. The tests neither boot nor modify an emulator.
