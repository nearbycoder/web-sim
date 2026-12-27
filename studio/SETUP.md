# Run Web Sim Studio on Linux

Use Bash, Node.js **22.14 or newer**, npm and a recent Chromium browser. Run commands from a writable repository root. Studio compiles locally and runs supported apps in the browser.

## Install the editor

Both lockfiles are required. Keep development dependencies enabled for esbuild and TypeScript.

```sh
node --version
npm --version
npm ci
npm --prefix studio ci
npm --prefix studio run check
```

Studio bundles its editor and workers in memory. The standalone simulator's `npm run build` is optional here. Check for missing runtime files with this loop.

```sh
for file in public/ios.wasm public/lzfse.wasm; do
  test -s "$file" || echo "Missing $file"
done
for dir in oil/*/; do
  file="runtime/wasm/$(basename "$dir").mjs"
  test -s "$file" || echo "Missing $file"
done
```

Restore missing files from the matching revision. If regeneration is necessary, `npm run build:oil` rebuilds `runtime/wasm/*.mjs` and `public/ios.wasm` on Linux x86-64 or ARM64 with Git, Bash, `patch` and `sha256sum`. The [bootstrap](../scripts/oil/compiler.sh) fetches pinned sources. For `public/lzfse.wasm`, [`bash scripts/build-lzfse.sh`](../scripts/build-lzfse.sh) downloads a package and requires Clang, `wasm-ld` and `WASI_SYSROOT` pointing to `WASI.sdk`.

## Configure preview builds

All preview builds need **Bubblewrap** at `/usr/bin/bwrap`, **util-linux** at `/usr/bin/prlimit` and unprivileged user namespaces. The [runner](build/runner.mjs) blocks builds if sandbox isolation fails. The editor can still open.

These reference versions worked on Linux x86-64 with Node 26.10, Bubblewrap 0.13 and util-linux 2.42.4. Studio has no SDK installer. Use your distribution or vendor packages for your chosen languages. Export absolute paths before starting Studio.

| Preview | Install and configure |
| --- | --- |
| Daymark iOS · Objective-C | LLVM Clang and LLD 22.1.8 with ARM64 Mach-O support. Put `clang` and `ld64.lld` on `PATH` under `/usr`, or set `CLANG` and `LD64_LLD` to those executables. The runner checks their exact basenames. |
| Daymark Android · Java | A full JDK 21 with `java`, `javac` and `keytool`. Set `JAVA_HOME` or unpack at `.work/jdk`. Install Android SDK packages `platforms;android-35` and `build-tools;36.0.0` with SDK Manager. Set `ANDROID_HOME` to the SDK root or use `.work/android-sdk`. |
| Focus Android · Kotlin | Start with the Java setup. Add Kotlin with compiler and standard library in `$KOTLIN_HOME/lib`, or use cached Gradle as below. Install `cmdline-tools;latest` for the newer D8 used with Kotlin. |
| Focus iOS · SwiftUI | Install Swift 6.4.4 for Linux, its matching WebAssembly SDK and LLVM `wasm-ld`. Set `SWIFTC` and `WASM_LD` to the executables or use `PATH`. Set `SWIFT_WASI_SDK` to the `wasm32-unknown-wasip1` directory containing `WASI.sdk` and `swift.xctoolchain/usr/lib/swift_static`. |

The [Android driver](build/android.mjs) tries `ANDROID_SDK_ROOT` before the local SDK and selects the highest numbered platform and stable Build Tools. Without `KOTLIN_HOME`, it looks for `kotlinc` on `PATH`, then cached distributions under `$GRADLE_USER_HOME/wrapper/dists` (default `.work/gradle/wrapper/dists`) and `~/.gradle/wrapper/dists`. This setup used cached Gradle 9.8.2 with Kotlin 2.4.10. Studio creates a private debug key in `.work/studio/signing/android` on first build. Browser previews need neither an emulator nor ADB.

The [iOS driver](build/ios.mjs) also detects a Linux Swift release and matching WebAssembly artifact bundle unpacked under `.work/swift/`. It ignores `.work/swiftenv`. Linux produces a UIKit preview IPA or SwiftUI Wasm module. Device IPAs require Xcode on a Mac and signing for installation.

## Verify and start

```sh
node --input-type=module -e "import {capabilities} from './studio/build/runner.mjs'; console.log(await capabilities())"
node --test studio/test/starter.test.mjs
npm --prefix studio start
```

Check for `sandbox: true`, then `ios.available`, `android.available`, `ios.swift` and `android.kotlin` for your chosen languages. The starter tests compile and render each available language. A skipped build leaves that compiler unverified.

Open [Studio](http://localhost:4180/) and run Daymark or Focus. Change the port with `STUDIO_PORT`. Restart after changing tools or environment variables. [Tool status](http://localhost:4180/studio/tools) reflects startup detection. Keep the same hostname and port when reopening your workspace. The browser stores a separate project list for each origin.

- **Sandbox unavailable** — read `detail` from the probe. Check both executable paths and your host or container's user namespace policy.
- **Detected compiler fails to launch** — the sandbox sees `/usr` and selected SDK directories. Set `JAVA_HOME`, `KOTLIN_HOME` or `SWIFTC` for external installs. Check Swift's shared library requirements. The runner adds `.work/swift/compat` to the Swift library search path if present.
- **Kotlin metadata or Swift linker errors** — check `cmdline-tools/latest/lib/r8-classpath.jar` in the Android SDK, or verify the Swift compiler and WASI SDK releases match and `wasm-ld` is visible under `/usr`.

## Optional native Android runs

Use an authorized Android USB device or an emulator visible in `"$ANDROID_HOME/platform-tools/adb" devices -l`. Building, installing and debugging require the JDK, platform-tools and Build Tools. Use **Deploy** to choose the device and confirm the app ID. An update may replace a matching development build. Studio leaves installed data in place when the signing key differs.

**Deploy → Start SDK emulator** uses a fresh Android Virtual Device (AVD) on the Studio host. This path was tested on Linux x86-64 with writable `/dev/kvm`, Android Emulator, platform-tools and the Android 35 Google APIs x86-64 system image. Install the SDK packages for your host and accept the vendor licenses. For example, with the command-line tools on your path, run

```sh
sdkmanager 'platform-tools' 'emulator' 'system-images;android-35;google_apis;x86_64'
avdmanager create avd -n WebSim -k 'system-images;android-35;google_apis;x86_64'
export STUDIO_AVD_PROFILE="$HOME/.android/avd/WebSim.avd/config.ini"
"$ANDROID_HOME/emulator/emulator" -accel-check
npm --prefix studio start
```

If you already have an AVD, point `STUDIO_AVD_PROFILE` to the real configuration file. The default is `.work/android-avd/WebSim.avd/config.ini`. Studio reads the relative SDK system image path and selected numeric hardware settings. It creates a private data directory, disables the virtual cameras and audio, and checks the emulator identity before sending commands. Allow a free loopback port pair between 5554 and 5585. Only one temporary session is allowed per Studio process. The emulator can make network requests. Run only code you trust.

For release exports, [install bundletool](build/BUNDLE.md). For native iOS builds, [connect a trusted Mac with Xcode](device/apple/README.md). These tools are optional for browser previews.
