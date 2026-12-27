# Blood architecture

Web Sim is implemented in [Blood](https://blood-lang.org/). The `blood/` tree contains pure Blood source packages with package manifests at `blood/<package>/package.blood` and source under `blood/<package>/src/`. There are no C or C++ files in `blood/`.

## Pure Blood Wasm engines

Packages with an `abi.json` compile to synchronous WebAssembly modules in `runtime/wasm/<name>.mjs`. These 148 engines are loaded through `runtime/blood-host.mjs` and share the same zero-C pipeline as the native binaries. They cover:

- the core iOS and Android runtimes, including DEX execution, UIKit/SwiftUI bridging, graphics, audio, SQLite, networking and devices
- the browser shell and Studio front end and server
- codecs, crypto, lexers, JSON Schema and diff helpers

Device profiles, display metrics, platform policy and catalog rules live in pure Blood modules such as `blood/device` and `blood/devices-catalog`.

## Native CLI binaries

Native packages build into 17 standalone executables under `dist/blood/*`:

`apk-prep`, `builder`, `cli`, `docs-checker`, `installer`, `ipa-prep`, `jpeg-tool`, `mcp`, `packager`, `release-notices`, `release-packager`, `release-smoke`, `scroll-bench`, `server`, `site-manifest`, `site-validator` and `studio-cli`.

These binaries implement packaging, release preparation and checks, MCP and control server endpoints, documentation and site validation, and the Studio CLI.

## Build and verification

Install the Blood compiler from [blood-lang.org](https://blood-lang.org/) or point `BLOOD_BIN` at it. Run the toolchain from the project root:

```sh
npm run blood:build     # compile Blood packages into runtime/wasm/*.mjs and dist/blood/*
npm run blood:check     # verify generated artifacts match the Blood sources
npm run blood:size      # report generated module and binary sizes
npm run blood:test      # run per-package lib_tests.blood suites
npm run blood:native    # rebuild only the native dist/blood/* binaries
```

Documentation and site checks:

```sh
npm run blood:docs
npm run blood:validate-site
./dist/blood/docs-checker --check-anchors --check-blood
```

The documentation checker validates relative links, Markdown anchors, protocol command coverage and the Blood package manifests. See the [README](../README.md) for the full toolchain and [Oil modules](oil-device.md) for the remaining Wasm runtime modules.

## Generated artifacts

Generated files in `runtime/wasm/*.mjs` and `dist/blood/*` are checked in and must stay in sync with their Blood sources. Rebuild them with `npm run blood:build` or `npm run blood:native` after changing a package, and use `npm run blood:check` to confirm they are current.
