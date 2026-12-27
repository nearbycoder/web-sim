# Web Sim Studio

Write a small native app, run it beside the editor and download editable Xcode and Gradle projects. Each platform has its own source files. Studio keeps the editor, project list and Web Sim previews in the browser. A local Linux service runs the compilers. A Mac with Xcode is needed for Apple SDK builds.

## Start here

In an existing Web Sim checkout with the [Linux tools](SETUP.md) and both sets of npm dependencies installed, run

```sh
npm --prefix studio start
```

Open [Studio](http://localhost:4180/). The service listens on loopback. Use the same browser profile, hostname and port to see saved projects. The bottom status indicator opens **Build environment**, where you can check the compilers. A separate simulator server is unnecessary.

1. Open **Daymark**, check a habit and restart the preview. That day’s progress should return.
2. Edit the label in `Daymark.m` and press Ctrl+Enter or ⌘+Enter. Switch to Android and edit `MainActivity.java` to make the same change there. Use **Problems** to jump to compiler errors. A failed compilation leaves the previous preview visible.
3. Use **New project** for a blank app, a Focus timer or Pocket Notes. Choose one or both platforms for a blank app. The project selector also lets you duplicate a sample. A duplicate keeps its application ID.
4. Use **Export → Source and native projects** to keep an editable ZIP. It includes the source snapshot, native projects, instructions for signing, and a sample CI workflow. Exporting does not publish or dispatch a build.

The [public Daymark sample](https://github.com/nearbycoder/daymark) contains the two native projects. Its [verified build](https://github.com/nearbycoder/daymark/actions/runs/50591560075) compiled a device IPA, launched Daymark in Apple’s iPhone simulator and built the Android APK and App Bundle. Only the sample lives in that repository. Studio is part of this Web Sim checkout.

## Choose a build

| Target | Run in Studio | Other outputs |
| --- | --- | --- |
| UIKit, Objective-C | Clang and LLD build an unsigned ARM64 preview IPA against Web Sim declarations. | Export Xcode sources or use a [configured Mac](device/apple/README.md) to build against the Apple SDK. |
| SwiftUI, Swift | The Linux Swift compiler builds WebAssembly against Web Sim’s SwiftUI implementation. The entry view is `ContentView`. | Export for Xcode or use the Mac runner. The Wasm download only runs with the Web Sim runtime. |
| Android, Java or Kotlin | AAPT2, the language compilers and D8 produce a debug-signed APK. | Install the APK using **Deploy**, or download an [unsigned release AAB](build/BUNDLE.md) from **Export → Android App Bundle**. |

**Run options → Test an IPA or APK** opens a trusted development build with the current project’s app ID. Its preview data is separate from source builds. Encrypted store IPAs and AAB files cannot be opened this way. **Export** offers the current successful preview artifact. Release signing, account enrollment, store submissions and provisioning remain separate.

Web Sim implements a subset of the platform frameworks. A successful preview does not prove that every API, device service, permission, gesture or layout behaves the same on a phone. Test the native project on a representative device before release. SwiftUI text input in the preview appends and deletes at the end of the field. Long notes scroll manually. The Focus timer computes elapsed time on return and does not schedule a background alarm.

## Work with source

- **Import project** accepts a public GitHub repository and optional revision or a local ZIP up to 16 MiB. Choose a subfolder for a monorepo. Review warnings, then click **Run** to trust a source project. An import creates a new workspace. No browser edit writes back to GitHub.
- Imports select supported source code and Android XML. They do not execute build scripts or restore arbitrary resources, plugins, third-party packages, generated code or complete multi-module project settings. An Android import can restore SDK declarations from literal Gradle settings and reports this change.
- Per target, use up to 96 source files. The project limit is 1 MiB of UTF-8 text and the per-file limit is 256 KiB. Supported extensions are `.swift`, `.m`, `.h`, `.java`, `.kt` and Android manifest or resource XML. Use the same base language as your chosen iOS starter.
- Workspaces autosave in IndexedDB. Concurrent writes check the previous version. If saving fails, click the save indicator to recover a copy. **Export → Source backup** works even when your code does not compile. Clearing site data also clears the local project list. Keep backups outside the browser.
- **Inspect** lists controls exposed by the preview. **Storage** shows selected saved preferences, file sizes and SQLite table names. **Network** shows request summaries when the runtime provides them. Some entries have no destination. These panels are for Web Sim previews. **Clear preview data** resets the current preview without deleting your code.
- Use Ctrl or ⌘ with S to save, F to search, Space for completions, / to toggle comments and B to toggle the explorer. Alt+W closes a tab. F9 or a click on an Android line number toggles a breakpoint. Completions include symbols from files opened in this editor.
- [Agent access](agent/README.md) lets local CLI and MCP clients read and update this tab’s source and interact with its Web Sim preview. Access starts off. A write requires the last-read file digest. Switching projects, entering the SDK emulator or closing the tab disconnects access. Agents cannot deploy apps through this interface.

## Use the Android debugger

1. With the [Android SDK and KVM configured](SETUP.md#optional-native-android-runs), switch Daymark to Android and click line 97 in `MainActivity.java` on the statement that reads `marks[selected]`.
2. Choose **Deploy → Start SDK emulator → Start emulator**. Wait for the installed app to appear. You can also select your own authorized device under **Deploy**, then interact with that device directly.
3. Click **Attach debugger**, then tap **Drink water**. The debugger should stop on the main thread. **Step over** shows the previous habit mask. **Resume** lets the app update its screen. **Detach** ends the connection. Reattach after changing breakpoints.
4. On the temporary emulator, use **Run** to reinstall the current code. **Android app logs** reads a snapshot for that app’s Android UID. Search by text or tag and refresh as needed. App output may contain sensitive data. Snapshots are limited to 120 lines or 64 KiB and do not enter the agent console.
5. **Stop emulator** discards the temporary data. The emulator also shuts down when you leave the project or close the tab. The view uses periodic PNG frames while the app is in front. It supports taps, swipes, Back and simple keyboard input. Use the standard preview for fast editing and layout changes.

## Verify an installation

Run from the Web Sim repository root. Keep the root development dependencies installed.

```sh
npm --prefix studio run check
node --test --test-concurrency=2 studio/test/*.test.mjs
```

The suite skips integrations whose tools or test artifacts are missing. To check the exact Daymark packages you built with Xcode and Gradle, provide both paths.

```sh
STUDIO_XCODE_IPA=/path/to/Daymark-unsigned.ipa \
STUDIO_GRADLE_APK=/path/to/app-debug.apk \
node --test studio/test/native-artifacts.test.mjs
```

For a full local run, configure the SDK, JDK, Swift and Kotlin tools, bundletool, the Android 35 AVD and KVM. Set `GRADLE_USER_HOME` to an offline cache warmed with the versions from the exported project. Supply the two Daymark files as above or place them in `.work/studio/release/`. The opt-in emulator tests start isolated Android virtual devices.

```sh
WEB_SIM_STUDIO_EMULATOR=1 WEB_SIM_STUDIO_ANDROID_EMULATOR=1 \
WEB_SIM_STUDIO_DEPLOY=1 STUDIO_EXPORT_GRADLE=1 \
node --test --test-concurrency=2 studio/test/*.test.mjs
```
