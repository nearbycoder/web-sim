# Android App Bundles in Studio

Studio builds a single base module from the current Java, Kotlin and Android XML files. The download is an unsigned release bundle named `<app>-unsigned.aab`. Use the regular debug APK to run or debug an app on a device. Keep the upload key outside Studio and sign the bundle separately before uploading it.

## Local tools

The bundle build uses the same isolated JDK, Android SDK and optional Kotlin compiler as an APK preview. Add the standalone [Google bundletool 1.18.3 release](https://github.com/google/bundletool/releases/tag/1.18.3) asset `bundletool-all-1.18.3.jar` at `.work/studio/tools/bundletool.jar` or set `STUDIO_BUNDLETOOL` to its path before starting Studio. The SHA-256 digest for this version is `a099cfa1543f55593bc2ed16a70a7c67fe54b1747bb7301f37fdfd6d91028e29`.

The compiler runs offline. It never downloads dependencies, executes Gradle scripts, loads project JARs, or requests signing credentials. Without the standalone JAR, normal APK builds remain available.

## Release checks

Set the package, version code and version name in `AndroidManifest.xml` before distribution. Studio uses version code 1 and version name 1.0 when omitted. Remove test instrumentation. Omit `android:debuggable`, `android:testOnly` and `<profileable android:shell="true">` or set the switches to literal `false`. A resource reference for one of these flags can vary by device and is rejected.

The build links protobuf resources using AAPT2, compiles release DEX with D8, and runs `bundletool build-bundle` followed by `bundletool validate`. Validation checks the bundle structure. It does not check store eligibility, upload signing, or an existing app's version history.

Run the integration tests with `node --test studio/test/android-bundle.test.mjs`. They use the isolated tools to generate universal APKs and run the edited Java and Kotlin activities in Web Sim. They require no emulator or connected device.
