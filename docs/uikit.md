# Running a UIKit development IPA

Tally is a small, original Objective-C app that uses a programmatic window, a view controller, labels, two buttons and `NSUserDefaults`. Its controller computes the layout in device points and handles the taps. Its only inputs are standard iOS APIs.

## Build and run

Install the project dependencies and make sure `clang` with the Apple ARM64 target and `ld64.lld` are on your path. From the project root, run these commands.

```sh
node scripts/build-uikit.mjs
npm run ipa -- .work/Tally.ipa
npm run dev
```

If a simulator is already running the current build, refresh its app library after importing. Alternatively, drop the generated IPA into the browser's installer. Select an iPhone or iPad, launch **Tally** and tap **＋ Add one** twice. The count should read **2**. Change the display or orientation, then return to the app. Tap **Reset** to clear the counter.

The build script compiles [Tally.m](../examples/uikit/Tally.m) with ARC using a [small set of declarations](../examples/uikit/Declarations.h). It links an iOS ARM64 executable with chained fixups, dynamic symbol lookup and an ad-hoc code signature, then packages the executable, icon and property list in an IPA. It requires no Apple SDK or signing credentials. This archive targets the local runtime. Installing on an actual iOS device requires a normal SDK build and provisioning. The source imports UIKit directly when an SDK is available.

## What runs

The iOS loader preserves the archive and executable bytes. Oil links a separate memory image. The ARM64 CPU in WebAssembly executes the app's entry point, delegate, controller, layout calculations and target/action methods. The [UIKit adapter](../runtime/ios/uikit.mjs) reads Objective-C class and method metadata and supplies the supported system selectors. The [canvas renderer](../web/ios-uikit.ts) uses the resulting frame rectangles for drawing and hit testing. Accessibility labels and button titles identify controls for the existing inspection and input APIs.

This first UIKit subset covers a programmatic application delegate, a key window and root controller, manual layout, labels, normal-state button titles, common colors and fonts, and touch-up-inside or primary button actions. It uses the same guest preferences as the rest of the iOS runtime. Auto Layout, nibs, storyboards, scene-delegate startup, full navigation stacks and most other system controls still require additional adapters. Encrypted executables are unsupported.

## Verify

```sh
node --test tests/uikit.test.mjs
```

With the compiler tools installed, the test builds a fresh IPA in a temporary directory and loads it through the same runtime as the browser worker. It checks the ad-hoc signature flag, executes both button actions, checks the guest's frames across every iOS display and orientation, and restores saved preferences in a fresh CPU. It compares the archive and executable digests again after execution. Canvas primitives are replaced with recording functions in this Node test. Run the app in the browser to check actual font and pixel rendering.
