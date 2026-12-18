#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
revision=19422db59d8602dc89de0fc9cdcff7ef168e0325
mkdir -p .work
if [ ! -d .work/oil ]; then
  git clone --branch v0.4.2 --depth 1 https://github.com/nearbycoder/oil.git .work/oil
fi
[ "$(git -C .work/oil rev-parse HEAD)" = "$revision" ] || { echo "Expected Oil v0.4.2 at $revision" >&2; exit 1; }
out=$(mktemp -d "$root/.work/oil-build.XXXXXXXX")
trap 'rm -rf -- "$out"' EXIT
case "$(uname -m)" in
  x86_64) arch=x64 ;;
  arm64|aarch64) arch=arm64 ;;
  *) echo 'Oil Wasm generator needs Linux x86-64 or ARM64.' >&2; exit 1 ;;
esac
cd .work/oil/bootstrap
sha256sum -c SHA256SUMS
seed="$PWD/seeds/oil-linux-$arch"
cd targets/wasm
"$seed" check --must-use --strict-borrows source.oil binary.oil compile.oil
"$seed" build --must-use --strict-borrows source.oil binary.oil compile.oil -o "$out/oil-wasm"
"$out/oil-wasm" --locations "$root/oil/display.oil" -o "$out/display.wasm"
cp "$out/display.wasm" "$root/public/display.wasm"
sha256sum "$root/public/display.wasm"
"$out/oil-wasm" --locations --runtime "$root/oil/runtime.oil" "$root/oil/linker.oil" "$root/oil/swift.oil" "$root/oil/arm64.oil" -o "$out/ios.wasm"
cp "$out/ios.wasm" "$root/public/ios.wasm"
sha256sum "$root/public/ios.wasm"
