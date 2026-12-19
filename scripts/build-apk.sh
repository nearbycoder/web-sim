#!/usr/bin/env bash
# Build an unsigned, reproducible APK using the standard Android SDK and JDK.
set -euo pipefail
cd "$(dirname "$0")/.."
example=examples/android
package=example/tally
default=.work/Tally.apk
if [[ "${1:-}" == --notifications ]]; then
  example=examples/android/notifications
  package=example/notices
  default=.work/LocalAlerts.apk
  shift
elif [[ "${1:-}" == --dial ]]; then
  example=examples/android/dial
  package=example/dial
  default=.work/FocusDial.apk
  shift
elif [[ "${1:-}" == --touch ]]; then
  example=examples/android/touch
  package=example/touch
  default=.work/TouchLab.apk
  shift
fi
if [[ "$#" -gt 1 || "${1:-}" == -* ]]; then
  echo 'Usage: bash scripts/build-apk.sh [--notifications|--dial|--touch] [output.apk]' >&2
  exit 2
fi
output="${1:-$default}"
if [[ -z "${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}" && -f .work/androidenv ]]; then
  source .work/androidenv
fi
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:?Set ANDROID_HOME to your Android SDK directory}}"
tools="$sdk/build-tools/35.0.0"
platform="$sdk/platforms/android-35/android.jar"
mkdir -p .work
tmp="$(mktemp -d .work/example-apk.XXXXXXXX)"
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/classes" "$tmp/dex"
javac -encoding UTF-8 -Xlint:-options -g:none -source 8 -target 8 -bootclasspath "$platform" \
  -d "$tmp/classes" "$example"/*.java
"$tools/d8" --release --min-api 23 --lib "$platform" --output "$tmp/dex" \
  "$tmp/classes/$package"/*.class
"$tools/aapt2" link -I "$platform" --manifest "$example/AndroidManifest.xml" \
  -o "$tmp/base.apk"
python3 - "$tmp" <<'PY'
from pathlib import Path
from sys import argv
from zipfile import ZipFile, ZipInfo

root = Path(argv[1])
with ZipFile(root / 'base.apk') as base, ZipFile(root / 'plain.apk', 'w') as apk:
    for name in base.namelist():
        apk.writestr(ZipInfo(name), base.read(name))
    apk.writestr(ZipInfo('classes.dex'), (root / 'dex/classes.dex').read_bytes())
PY
"$tools/zipalign" 4 "$tmp/plain.apk" "$tmp/example.apk"
mv "$tmp/example.apk" "$output"
echo "Built $output (unsigned)"
