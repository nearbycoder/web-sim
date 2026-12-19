#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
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
sha256sum -c "$root/scripts/oil/input.sha256"
cp source.oil binary.oil compile.oil "$out"
cd "$out"
patch --quiet --batch --fuzz=0 -p1 < "$root/scripts/oil/host-abi.patch"
"$seed" check --must-use --strict-borrows source.oil binary.oil compile.oil
"$seed" build --must-use --strict-borrows source.oil binary.oil compile.oil -o "$out/sim-oil-wasm"
mv "$out/sim-oil-wasm" "$root/.work/sim-oil-wasm"
