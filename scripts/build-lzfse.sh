#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .work/lzfse
if [ -f .work/swiftenv ]; then source .work/swiftenv; fi
sdk=${WASI_SYSROOT:-${SDK:-}/WASI.sdk}
test -f "$sdk/lib/wasm32-wasip1/libc.a" || { echo 'Set WASI_SYSROOT to a wasm32-wasip1 WASI SDK.' >&2; exit 1; }
(
  cd .work/lzfse
  npm pack node-lzfse@1.0.2 --silent --ignore-scripts
  echo '18b2dd77830b59936fc5471ee49e49cbc93b07eb6204de9428893924fa0816eb  node-lzfse-1.0.2.tgz' | sha256sum -c
  tar xf node-lzfse-1.0.2.tgz
)
clang --target=wasm32-unknown-wasip1 --sysroot="$sdk" -isystem "$sdk/include/wasm32-wasip1" \
  -DNDEBUG -O3 -mbulk-memory -fno-stack-protector -nostdlib -fuse-ld="$(command -v wasm-ld)" \
  -Wl,--no-entry,--strip-all,--export=lzfse_decode_buffer_with_scratch,--export=lzfse_decode_scratch_size,--export=__heap_base \
  .work/lzfse/package/lzfse/src/{lzfse_decode,lzfse_decode_base,lzfse_fse,lzvn_decode_base}.c \
  "$sdk/lib/wasm32-wasip1/libc.a" -o public/lzfse.wasm
cp .work/lzfse/package/lzfse/LICENSE docs/lzfse-license.txt
