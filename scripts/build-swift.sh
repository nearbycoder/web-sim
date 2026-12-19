#!/usr/bin/env bash
# Build the two local examples. No git, Xcode project writes or downloads.
set -euo pipefail
cd "$(dirname "$0")/.."
case ${1:-both} in
  both) apps=(math reading) ;;
  math|reading) apps=("$1") ;;
  *) echo "usage: bash scripts/build-swift.sh [math|reading]" >&2; exit 2 ;;
esac
if [[ -f .work/swiftenv ]]; then
  # The local SDK installation can supply its own compatibility libraries and linker.
  source .work/swiftenv
else
  sdk=${SWIFT_WASI_SDK:-$(echo "$PWD"/.work/swift/*artifactbundle/*/wasm32-unknown-wasip1)}
  if [[ ! -d "$sdk/WASI.sdk" ]]; then
    echo "Set SWIFT_WASI_SDK to the SDK's wasm32-unknown-wasip1 directory. See docs/swift-source.md." >&2
    exit 1
  fi
  args=(-target wasm32-unknown-wasip1 -sdk "$sdk/WASI.sdk" -resource-dir "$sdk/swift.xctoolchain/usr/lib/swift_static"
        -static-stdlib -module-cache-path "$PWD/.work/swift-cache")
  link=(-Xclang-linker "-resource-dir=$sdk/swift.xctoolchain/usr/lib/clang" -Xclang-linker "-fuse-ld=$(command -v wasm-ld)"
        -Xlinker --no-stack-first -Xlinker --strip-all -Xlinker -z -Xlinker stack-size=2097152)
fi
mkdir -p .work public/builds
work=$(mktemp -d "$PWD/.work/swiftsource.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
for app in "${apps[@]}"; do python3 scripts/prepare-swift.py prepare "$app" "$work"; done
# Incremental LLVM emits a .swift_modhash containing the temporary path for
# each module. Whole-module builds can omit it and keep stable storage keys.
flags=("${args[@]}" -Xfrontend -disable-incremental-llvm-codegen -I ios/SwiftUI -swift-version 5 -parse-as-library -whole-module-optimization -enable-bare-slash-regex
       -enable-experimental-feature Extern "${SWIFT_OPT:--Osize}")
swiftc "${flags[@]}" -module-name SwiftUI -emit-module -emit-module-path "$work/SwiftUI.swiftmodule" \
  -emit-object ios/SwiftUI/*.swift -o "$work/SwiftUI.o"
for name in uiInstall uiResume uiRender uiAction uiPaint uiLayout uiBack uiText; do
  link+=(-Xlinker "--export=$name")
done
for app in "${apps[@]}"; do
  echo "Compiling the $app source example…"
  swiftc "${flags[@]}" -module-name "Preview_$app" -I "$work" -D "${app^^}" \
    "$work/SwiftUI.o" "$work/$app"/src/*.swift ios/LiliPad/*.swift -Xclang-linker -mexec-model=reactor \
    "${link[@]}" -o "$work/$app/out/app.wasm"
  python3 scripts/prepare-swift.py package "$app" "$work"
done
