# Optional Xcode builds and iPhone installs

Use a trusted Mac with Node.js 22.14 or newer, full Xcode and the iOS SDK. Finish Xcode’s first launch and select its command line tools in Locations settings. Use a dedicated account and review the app sources. Xcode compiles with that account’s filesystem access, including for Objective-C includes.

## On a local Mac

Install the repository’s npm dependencies as usual. Leave `STUDIO_MAC_HOST` unset. Studio starts the bundled runner only when asked to check devices, build or install.

## On a separate Mac

Put the same Web Sim checkout on the Mac. From its root, install the runner for the account that will build the apps.

```sh
npm ci
mkdir -p "$HOME/.web-sim-studio"
ln -s "$PWD/studio/device/apple/runner.mjs" "$HOME/.web-sim-studio/apple-runner.mjs"
```

Keep the checkout in place and ensure `node` is on the noninteractive SSH path. The runner uses the checkout’s project generator, app icon and Node dependencies. No service or listening port is needed.

On the Studio host, configure a trusted SSH profile such as `studio-mac` with a verified host key and noninteractive public-key authentication. Set `STUDIO_MAC_HOST=studio-mac` in the Studio server environment. Use a single alias containing letters, digits, underscores or dashes. Set the host, user and port in the SSH profile. Keep shell startup messages off stdout. Studio sends only the validated iOS sources and build metadata over stdin to the fixed runner command.

## Build or install

The Studio server calls `appleStatus()` to check Xcode and list paired, connected iPhones. Pass the ZIP from `exportProjects({ app, ios })` to `buildApple({ archive, app, signal })` for packaging. To install, include the selected phone’s `id` as `device`. The adapter checks the iOS files against a fresh Studio export and discovers the project and shared scheme in the ZIP. The ZIP limit is 4 MiB.

- **Build for Web Sim** omits the device ID. Xcode builds an unsigned ARM64 iOS app and Studio returns a `Payload/*.app` IPA, limited to 128 MiB. This path never invokes `devicectl`. Web Sim’s usual runtime compatibility limits apply.
- **Install on an iPhone** requires Xcode with `devicectl`. Pair and unlock the phone, enable Developer Mode, and prepare development signing for the app ID and device in Xcode. Set `STUDIO_APPLE_TEAM` in the Studio server environment to supply a ten-character team ID. If omitted, Xcode must resolve the team itself. Select the connected phone explicitly. Studio checks its ID again, builds with development signing and installs the app without launching it.

The runner regenerates the project and shared scheme from Studio sources in a private temporary directory. It never imports signing credentials, requests provisioning updates, archives for distribution or uploads an app. No signed IPA is returned from a device install.
