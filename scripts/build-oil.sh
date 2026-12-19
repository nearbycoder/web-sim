#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
bash scripts/oil/compiler.sh
out=$(mktemp -d "$PWD/.work/oil-build.XXXXXXXX")
trap 'rm -rf -- "$out"' EXIT
.work/sim-oil-wasm --locations --runtime oil/runtime.oil oil/linker.oil oil/swift.oil oil/arm64.oil -o "$out/ios.wasm"
node scripts/compile-oil.mjs
mv "$out/ios.wasm" "public/ios.wasm"
sha256sum "public/ios.wasm"
