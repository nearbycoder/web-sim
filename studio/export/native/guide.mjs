function iphoneGuide(stem) {
  return `## iPhone

Open \`ios/${stem}.xcodeproj\` in Xcode 16 or newer on a Mac. The shared
\`${stem}\` scheme builds for iPhone and iOS Simulator, starting at iOS 16.
Edit files in \`ios/Sources\`. Select an iPhone simulator and press Run, or
build for the simulator from the export root with the following command.

\`\`\`sh
cd ios
xcodebuild -project ${stem}.xcodeproj -scheme ${stem} -configuration Debug \\
  -destination 'generic/platform=iOS Simulator' -derivedDataPath build/DerivedData \\
  CODE_SIGNING_ALLOWED=NO build
\`\`\`

### Run on your iPhone

In Xcode, sign in with your Apple Account, select your team under Signing &
Capabilities and confirm that the bundle ID is available to your team.
Connect and trust the phone, enable Developer Mode, select it and press Run.
For the command line, stay in \`ios\` and set \`APPLE_TEAM_ID\` and
\`DEVICE_UDID\` to your team ID and connected iPhone identifier.

\`\`\`sh
xcrun devicectl list devices
xcodebuild -project ${stem}.xcodeproj -scheme ${stem} -configuration Debug \\
  -destination "id=$DEVICE_UDID" -derivedDataPath build/DerivedData \\
  DEVELOPMENT_TEAM="$APPLE_TEAM_ID" -allowProvisioningUpdates build
xcrun devicectl device install app --device "$DEVICE_UDID" \\
  build/DerivedData/Build/Products/Debug-iphoneos/${stem}.app
\`\`\`

### TestFlight and the App Store

Use a team enrolled in the Apple Developer Program. Replace the placeholder
icon in \`Assets.xcassets\`, check capabilities and privacy descriptions, and
set the version and build number in the target. With distribution signing
configured, create a Release archive and export a local IPA.

\`\`\`sh
xcodebuild -project ${stem}.xcodeproj -scheme ${stem} -configuration Release \\
  -destination 'generic/platform=iOS' -archivePath build/${stem}.xcarchive \\
  DEVELOPMENT_TEAM="$APPLE_TEAM_ID" -allowProvisioningUpdates archive
xcodebuild -exportArchive -archivePath build/${stem}.xcarchive \\
  -exportOptionsPlist ExportOptions.plist -exportPath build/export \\
  -allowProvisioningUpdates
\`\`\`

The supplied export options save the IPA locally. Review your signed archive
in Xcode Organizer before choosing Distribute App to submit it.

`
}

const androidGuide = `## Android

Open \`android\` in Android Studio or use the included [Gradle 9.8.2 wrapper](https://docs.gradle.org/9.8.2/userguide/gradle_wrapper.html)
with JDK 21 and an Android SDK. Set \`ANDROID_HOME\` to the SDK directory.
Android Gradle Plugin 9.4.1 uses [built-in Kotlin](https://developer.android.com/build/migrate-to-built-in-kotlin). The first build needs
network access to download tools and dependencies. Windows users can run
\`gradlew.bat\` in place of \`./gradlew\`.

From the export root, install missing SDK packages with SDK Manager or run
these commands with the SDK command-line tools on your PATH.

\`\`\`sh
cd android
sdkmanager "platform-tools" "platforms;android-35" "build-tools;36.0.0"
chmod +x gradlew
./gradlew :app:assembleDebug
\`\`\`

The debug APK is \`app/build/outputs/apk/debug/app-debug.apk\`. To install
it, start an emulator or authorize a USB debugging device and run the
following commands from \`android\`.

\`\`\`sh
adb devices
adb install -r app/build/outputs/apk/debug/app-debug.apk
\`\`\`

Source files and resources live under \`app/src/main\`. To work with Android
Gradle Plugin 9, the export moves the manifest package, SDK levels and
version numbers to \`app/build.gradle.kts\`. It compiles against Android 35
and keeps explicit minimum and target levels. The defaults are 23 and 35.
The original manifest remains in \`studio.json\`. Keep the namespace aligned
with your source package when changing the application ID. A renamed literal label
uses \`app/src/display/AndroidManifest.xml\` when present. Localized labels
continue to use your resources.

### Google Play

Confirm the current Play target API requirement, set the launcher icon,
review permissions and increment \`versionCode\` for each update. Build the
unsigned Android App Bundle from \`android\`.

\`\`\`sh
./gradlew :app:bundleRelease
\`\`\`

To [sign your own copy](https://developer.android.com/build/building-cmdline), use Android Studio's Generate Signed Bundle or APK,
or set \`UPLOAD_KEYSTORE\` and \`UPLOAD_ALIAS\` to your upload keystore path and
alias. The following command prompts for passwords. Keep the keystore and
passwords outside the project.

\`\`\`sh
cd app/build/outputs/bundle/release
jarsigner -keystore "$UPLOAD_KEYSTORE" -signedjar app-upload.aab app-release.aab "$UPLOAD_ALIAS"
jarsigner -verify app-upload.aab
\`\`\`

Use the verified \`app-upload.aab\` for Play Console. The debug APK uses a
local development key and is only for testing.

`

export function instructions({ app, ios, android }, stem) {
  return `# ${stem} native project${ios && android ? 's' : ''}

The application ID is \`${app.id}\`. Each platform builds independently.
The root \`studio.json\` keeps a snapshot of the editable sources for import
into Studio. Later edits to the native projects do not update that snapshot.
Review the source and any third-party dependencies before building.

${ios ? iphoneGuide(stem) : ''}${android ? androidGuide : ''}## Optional GitHub Actions builds

The example in \`ci/native-builds.yml\` is inactive. To opt in, use the
export root as the repository root, review the workflow and copy it to
\`.github/workflows/native-builds.yml\` on your default branch. In Actions,
select **Native builds** and choose [**Run workflow**](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow). Download the artifacts
from the run. Hosted runners may incur charges.

${ios ? 'The unsigned iPhone archive checks a device build. It requires signing before installation or distribution.\n' : ''}${android ? 'The Android job produces an installable debug APK and an unsigned release bundle.\n' : ''}The workflow has no release credentials or publishing steps.
`
}

const checkout = `      - uses: actions/checkout@v7
        with:
          persist-credentials: false`

export function workflow({ ios, android }, stem) {
  return `name: Native builds
on:
  workflow_dispatch:
permissions:
  contents: read

jobs:
${ios ? `  ios:
    runs-on: macos-latest
    timeout-minutes: 30
    steps:
${checkout}
      - name: Archive for iPhone without a signing identity
        working-directory: ios
        run: |
          xcodebuild -project ${stem}.xcodeproj -scheme ${stem} -configuration Release \\
            -destination 'generic/platform=iOS' -archivePath "$PWD/build/${stem}.xcarchive" \\
            CODE_SIGNING_REQUIRED=NO CODE_SIGNING_ALLOWED=NO archive
          ditto -c -k --keepParent build/${stem}.xcarchive build/${stem}.xcarchive.zip
      - uses: actions/upload-artifact@v7
        with:
          name: iphone-unsigned
          path: ios/build/${stem}.xcarchive.zip
          if-no-files-found: error
` : ''}${android ? `  android:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
${checkout}
      - uses: actions/setup-java@v6
        with:
          distribution: temurin
          java-version: '21'
      - name: Build the debug APK and unsigned release bundle
        working-directory: android
        run: |
          "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" "platforms;android-35" "build-tools;36.0.0"
          sh ./gradlew --no-daemon :app:assembleDebug :app:bundleRelease
      - uses: actions/upload-artifact@v7
        with:
          name: android-builds
          path: |
            android/app/build/outputs/apk/debug/app-debug.apk
            android/app/build/outputs/bundle/release/app-release.aab
          if-no-files-found: error
` : ''}`
}
