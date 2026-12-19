#!/usr/bin/env bash
# Keep app installs and input confined to the dedicated WebSim virtual device.
set -euo pipefail
base=${INIT_CWD:-$PWD}
cd "$(dirname "$0")/.."
export ANDROID_HOME="$PWD/.work/android-sdk" ANDROID_USER_HOME="$PWD/.work/android-home"
export ANDROID_AVD_HOME="$PWD/.work/android-avd" ANDROID_EMULATOR_HOME="$PWD/.work/android-home"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
if [ -x .work/jdk/bin/java ]; then export JAVA_HOME="$PWD/.work/jdk"; fi
export PATH="${JAVA_HOME:-/usr}/bin:$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
port=5580
serial=emulator-$port
device() { adb -s "$serial" "$@"; }
is_ours() {
  local name
  name=$(device emu avd name 2>/dev/null | tr -d '\r') || return 1
  [[ ${name%%$'\n'*} == WebSim ]]
}

if [ "${1:-}" = stop ]; then
  if is_ours; then device emu kill; else echo 'No WebSim emulator running.'; fi
  exit
fi

apks=()
for file in "$@"; do
  if [[ $file != /* ]]; then file="$base/$file"; fi
  if [[ ! $file =~ \.[aA][pP][kK]$ || ! -f $file ]]; then
    echo 'Supply readable local .apk files or use stop.' >&2
    exit 1
  fi
  apks+=("$file")
done

if [ ! -x "$ANDROID_HOME/emulator/emulator" ] || [ ! -f .work/downloads/scrcpy-server ]; then
  echo 'Install the local Android tools and scrcpy-server first. See docs/android-reference.md.' >&2
  exit 1
fi
if [ ! -f "$ANDROID_AVD_HOME/WebSim.ini" ]; then
  printf 'no\n' | avdmanager create avd -n WebSim -k 'system-images;android-35;google_apis;x86_64' -d pixel_7
  sed -i -e 's/^hw.lcd.width=.*/hw.lcd.width=720/' -e 's/^hw.lcd.height=.*/hw.lcd.height=1600/' \
    -e 's/^hw.lcd.density=.*/hw.lcd.density=280/' -e 's/^hw.gpu.enabled=.*/hw.gpu.enabled=yes/' \
    -e 's/^hw.keyboard=.*/hw.keyboard=yes/' -e 's/^hw.ramSize=.*/hw.ramSize=4G/' \
    -e 's/^showDeviceFrame=.*/showDeviceFrame=no/' "$ANDROID_AVD_HOME/WebSim.avd/config.ini"
fi
if ! is_ours; then
  if adb devices | grep -q "^$serial[[:space:]]"; then echo "Port $port is occupied by another emulator." >&2; exit 1; fi
  cmd=(emulator @WebSim -port "$port" -no-window -no-boot-anim -no-audio -no-snapshot -no-metrics -gpu host -camera-front none -camera-back none)
  if [ -z "${DISPLAY:-}" ]; then
    cmd=(xvfb-run -a -s '-screen 0 1280x800x24 -nolisten tcp' "${cmd[@]}")
  fi
  echo 'Booting WebSim with the host GPU…'
  nohup setsid "${cmd[@]}" </dev/null >.work/emulator.log 2>&1 &
  pid=$!
  for _ in $(seq 1 120); do
    if [ "$(device shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' || true)" = 1 ]; then break; fi
    if ! kill -0 "$pid" 2>/dev/null; then tail -20 .work/emulator.log; exit 1; fi
    sleep 1
  done
fi
if ! is_ours || [ "$(device shell getprop sys.boot_completed | tr -d '\r')" != 1 ]; then
  echo 'Emulator unavailable. See .work/emulator.log.' >&2
  exit 1
fi
device shell settings put system screen_off_timeout 2147483647
device shell settings put secure immersive_mode_confirmations confirmed
device shell input keyevent KEYCODE_WAKEUP
device shell wm dismiss-keyguard
if (( ${#apks[@]} )); then
  node scripts/prepare-apk.mjs "${apks[@]}"
  echo "WebSim is ready on $serial."
  exit
fi
for spec in 'there-was-traffic/ThereWasTraffic:therewastraffic:1.0.1' 'hot-mitts/HotMitts:hotmitts:1.0.0'; do
  IFS=: read -r path app version <<<"$spec"
  package="com.nearbycoder.$app"
  if ! device shell dumpsys package "$package" | tr -d '\r' | grep -F "versionName=$version" >/dev/null; then
    device install -r ".work/$path-Android.apk"
  fi
done
echo "WebSim is ready on $serial."
