# Third-party software in Web Sim

Run `web-sim licenses` to read the [project license](../LICENSE) and the third-party notices embedded in the executable. Each third-party component retains its own terms. Download **`unicorn-js-2.1.4-source.tar.gz`** from the same [release](https://github.com/nearbycoder/web-sim/releases) as the executable for the source of the iOS CPU provider.

## Release procedure

Run `npm ci` in the repository. The executable builder calls [the notices generator](../scripts/release/notices.mjs) with the target Node version. To generate the files independently, use these commands.

```sh
node scripts/release/notices.mjs --out dist --node-version v26.15.1
node scripts/release/notices.mjs --out dist --node-version v26.15.1 --source
```

- The first command writes `THIRD-PARTY-NOTICES.txt`. Keep it with the executable and embed it as a readable asset. Use the version of Node **inside the executable**. The standalone command defaults to the running Node version and rejects unverified versions.
- The second command also writes `unicorn-js-2.1.4-source.tar.gz`. Run it once on Linux with GNU tar. Publish the source archive as a distinct, freely downloadable asset alongside every release containing the provider. The same file serves all operating systems and architectures. Include both files in release checksums. GitHub’s automatic repository snapshots omit dependency sources.
- Ordinary generation uses Node, the installed packages and `tar`. The first run fetches missing texts and upstream source archives over HTTPS. Verified inputs are cached in the ignored `.work/oss-notices/cache/` directory. Add `--offline` to prohibit downloads. Prime the cache with `--source` if the offline build also needs the documentation submodule.

Generation stops on missing license texts, mismatched package versions, changed upstream bytes or an unrecognized provider build. The archive starts from verified public source trees in a fresh temporary directory. It never walks the Web Sim checkout or local app library. File order, ownership, times and gzip metadata are normalized.

## What ships

| Component | Origin and terms |
| --- | --- |
| Node.js | The complete [v26.15.1 LICENSE](https://github.com/nodejs/node/blob/v26.15.1/LICENSE), including the notices for Node’s bundled libraries, matches the official distribution. |
| Browser, server, CLI and MCP dependencies | The generator reads every production entry in [package-lock.json](../package-lock.json), including nested versions and packages that bundling may remove. It retains original license texts, both licenses for the WASI shim and additional source notices for JPEG and cookies. The five `@plist` archives omit their BSD-3-Clause-Clear text, so the generator fetches it from the [1.1.0](https://github.com/mat-sz/plist/blob/c300f9fa63b3bba2f9ec3e246ef03b9c06b10027/LICENSE) and [1.1.1](https://github.com/mat-sz/plist/blob/373d357c55e6f60d5ff87f68c3270eb2db359c9e/LICENSE) publishing commits. |
| Browser assets | Inter, JetBrains Mono and Nunito use the Latin variable WOFF2 files from Fontsource under SIL OFL 1.1. The Lucide notice includes its ISC terms and the MIT terms for Feather-derived icons. |
| SQLite | The unmodified `sqlite3.wasm` comes from `@sqlite.org/sqlite-wasm`. [SQLite itself is public domain](https://sqlite.org/copyright.html). The package gives its wrapper and type definitions separate Apache-2.0 terms. The notices include those terms and the WebAssembly bindings’ credits. |
| LZFSE and WebAssembly support | The [decoder build](../scripts/build-lzfse.sh) uses Apple’s LZFSE code from `node-lzfse@1.0.2` under [BSD-3-Clause](lzfse-license.txt). The notices also cover WASI libc, Emscripten and musl. |
| Oil | The [host ABI patch](../scripts/compile-blood.mjs) against [Oil v0.4.2](https://github.com/nearbycoder/oil/tree/19422db59d8602dc89de0fc9cdcff7ef168e0325) retains the [Oil MIT license](../scripts/compile-blood.mjs). |
| Public Suffix List | The generated data in `tldts@7.6.9` comes from the [pinned list](https://github.com/publicsuffix/list/blob/52389f110536e0a394bb64e93ed532183506f2da/public_suffix_list.dat) under MPL 2.0. The [generator and trie](https://github.com/remusao/tldts/tree/597457f250c01dbc8781b73a5802402139433b28) are available at the package’s source revision. |

Platform API names describe compatibility. Web Sim supplies its own implementations. The executables do not include Android or iOS system images, Apple or Android SDKs, the Oil compiler, build toolchains, installed apps, game packages or private captures. The notices cover the JavaScript helpers that esbuild emits. Web Sim’s own example apps are a separate download.

The checked-in LZFSE decoder reproduced byte for byte using Clang 21 from Swift 6.4.4, its WebAssembly SDK for `wasm32-unknown-wasip1` and `wasm-ld` 22.1.8 on Linux. The [build script](../scripts/build-lzfse.sh) checks the input tarball’s SHA-256. The generator checks Apple’s license and the Oil license after normalizing line endings and trailing whitespace.

## Rebuild the iOS ARM64 provider

The iOS worker loads `dist/unicorn_aarch64.js` from `@alexaltea/unicorn-js@2.1.4` as a separate, unmodified UMD file containing WebAssembly. Its [GPL version 2 license](https://github.com/AlexAltea/unicorn.js/blob/v2.1.4/LICENSE) and the underlying engine’s notices are included. The source archive contains the wrapper, QEMU TCI sources, patches, engine, headers, upstream build scripts, licenses, documentation submodule and `BUILD-WEB-SIM.txt`. It excludes unrelated web demos, a VB screenshot and two compiled x86 test fixtures.

Use Git, Bash, Python 3, CMake, Make and an activated [Emscripten SDK](https://emscripten.org/docs/getting_started/downloads.html) **5.0.7** on Linux. Start from a fresh extraction in a path without spaces. The upstream build modifies its local source tree. No submodule checkout or npm install is needed.

```sh
tar xzf unicorn-js-2.1.4-source.tar.gz
cd unicorn-js-2.1.4
GIT_CEILING_DIRECTORIES="$PWD" \
CFLAGS="-ffile-prefix-map=$PWD=/home/alexandro/Projects/unicorn.js" \
python3 build.py aarch64
sha256sum dist/unicorn_aarch64.js
```

The compiler flag reproduces the source paths in the upstream Wasm’s `__FILE__` strings without creating or accessing that directory. This build reproduced the 1,522,535-byte [upstream ARM64 release file](https://github.com/AlexAltea/unicorn.js/releases/tag/v2.1.4) and the npm artifact byte for byte. Their SHA-256 is `b497aa99d973f0a5eb27fe7e14e8d32f76298bf6cc6008f9035c4a8d8b91cb37`.

## Verify or update the pins

The [npm registry record](https://registry.npmjs.org/@alexaltea%2funicorn-js/2.1.4) specifies `gitHead` [560284c](https://github.com/AlexAltea/unicorn.js/commit/560284c59c11c8d6c94d537f4354339f069ddcdf). The [release commit](https://github.com/AlexAltea/unicorn.js/commit/fdfcc4fd5e7d4ceeebe6b4d65b19eea4aa655e5d) is a different commit with the **same Git tree** `a228bab5cf114db215c5474c3792542fd7d107a3`. The generator uses the reachable release commit. Its `unicorn` gitlink pins [8028ec4](https://github.com/unicorn-engine/unicorn/tree/8028ec436f2d9376525352dd38ed9ed6b9f6be10), whose `docs/Unicorn_Engine_Documentation` gitlink pins [db5434a](https://github.com/kabeor/Unicorn-Engine-Documentation/tree/db5434ad4e40c6657766aa6a54eafd92af38192e).

For an upgrade, check the registry’s tarball integrity against the lockfile, compare the installed ARM64 file with the upstream release, and verify both commit trees with `git rev-parse 'COMMIT^{tree}'` after fetching them. Inspect all gitlinks with `git ls-tree -r COMMIT` in each upstream repository. Recompute each [source pin](../scripts/release/notices-unicorn.mjs) in a clean clone using the exact repository name, capitalization and full commit ID.

```sh
git archive --format=tar --prefix="$repository-$commit/" "$commit" | sha256sum
```

The digest covers the uncompressed archive, including file names, permissions and Git metadata in the tar header. Verify the emitted archive by rebuilding from it before publishing. For a Node upgrade, compare the target release’s official `LICENSE` with the exact tagged file and update the SHA-256 pin. Review any new production dependency or changed asset for file-specific terms beyond its package license.

Run `node --test tests/release-notices.test.mjs` for the offline checks. On Linux, `WEB_SIM_VERIFY_NOTICES=1 node --test tests/release-notices.test.mjs` also exercises the complete release and offline rerun.
