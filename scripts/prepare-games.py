"""Fetch pinned Nearbycoder releases, check their hashes, and package local previews."""
from hashlib import sha256
import json
from pathlib import Path
import plistlib
import shutil
import struct
import subprocess
from urllib.request import urlopen
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / ".work"
BUILDS = ROOT / "public" / "builds"
GAMES = [
    ("traffic", "there-was-traffic", "ThereWasTraffic", "v1.0.1", {
        "Android.apk": "39569f7a9f13e5b836e1db187aba6c1d265d5680ff011c638574542cdd9bb43a",
        "Web.zip": "9b51b1128e889447cadef22da1204b7de1a9ebb7fd57f73cec41f132146f983f",
        "iOS-Simulator.zip": "884f18162acfc85133440b2fa438ffe0a62ebbbefe2f8abb84b56505c7a1a20c",
    }),
    ("mitts", "hot-mitts", "HotMitts", "v1.0.0", {
        "Android.apk": "51e78efd8d3b65e3e579d220a618f67145a5bda738637849192e7568089621a1",
        "Web.zip": "039cfdf3c30c188481bc1c33a3852fc47d6277ba4b406f16f6678c96d770da9a",
        "iOS-Simulator.zip": "2e1689665c033ba9b93d26c485d27aeccf509aa1ae5b8d7b5e03b5e309a7f147",
    }),
]


def fetch(folder, url, checksum):
    path = folder / url.split("/")[-1]
    if not path.exists():
        temp = path.with_suffix(".part")
        with urlopen(url, timeout=120) as source, temp.open("wb") as out:
            shutil.copyfileobj(source, out)
        if sha256(temp.read_bytes()).hexdigest() != checksum:
            raise RuntimeError(f"Download failed verification: {url}")
        temp.replace(path)
    if sha256(path.read_bytes()).hexdigest() != checksum:
        raise RuntimeError(f"Unexpected cached file: {path}")
    return path


def prepare(key, repo, prefix, tag, hashes):
    release = f"https://github.com/nearbycoder/{repo}/releases"
    cache, out = CACHE / repo, BUILDS / key
    cache.mkdir(exist_ok=True, parents=True)
    out.mkdir(exist_ok=True, parents=True)
    paths = {kind: fetch(cache, f"{release}/download/{tag}/{prefix}-{kind}", sha) for kind, sha in hashes.items()}
    # iOS bundles are metadata sources on Linux. The only executable in the
    # Unity browser path is the developer's corresponding WebAssembly release.
    with ZipFile(paths["iOS-Simulator.zip"]) as app:
        bundle = prefix + ".app/"
        info = plistlib.loads(app.read(bundle + "Info.plist"))
        header = app.read(bundle + info["CFBundleExecutable"])[:8]
        assert info["DTPlatformName"] == "iphonesimulator"
        assert struct.unpack("<II", header) == (0xFEEDFACF, 0x0100000C)
        assert info["CFBundleShortVersionString"] == tag[1:]
        manifest = {
            "id": key, "title": info["CFBundleDisplayName"], "version": tag[1:],
            "bundle": info["CFBundleIdentifier"], "iosMin": info["MinimumOSVersion"],
            "landscapeOnly": "UIInterfaceOrientationPortrait" not in info["UISupportedInterfaceOrientations"],
            "source": f"{release}/tag/{tag}", "engine": "Unity",
            "targets": ["android", "web"], "hashes": hashes,
        }
    with ZipFile(paths["Android.apk"]) as app:
        assert "lib/arm64-v8a/libil2cpp.so" in app.namelist()
    # Read the launcher from the verified binary using the same Oil parser
    # as browser imports. Preparing a web build never starts an emulator.
    package = json.loads(subprocess.check_output(
        ["node", "scripts/prepare-apk.mjs", "--describe", paths["Android.apk"]], cwd=ROOT
    ))
    if package["bundle"] != manifest["bundle"] or package["revision"] != hashes["Android.apk"]:
        raise ValueError("The web and Android builds do not match")
    manifest["android"] = package["android"]
    with ZipFile(paths["Web.zip"]) as app:
        for member in app.namelist():
            if member.endswith("/"):
                continue
            relative = member.removeprefix(prefix + "-Web/")
            target = out / "web" / relative
            if not target.resolve().is_relative_to(out.resolve()):
                raise ValueError(member)
            target.parent.mkdir(exist_ok=True, parents=True)
            target.write_bytes(app.read(member))
    shutil.copyfile(out / "web/icons/icon-192.png", out / "icon.png")
    # Adapt only the release's HTML host. Keep the loader, engine, WASM and
    # data intact. The game's own Insets bridge reads the padding on #probe.
    script = out / "web/page.js"
    host = script.read_text()
    host = """
window.simAudio = []
window.simMuted = new URLSearchParams(location.search).get('muted') === '1'
const AudioBase = window.AudioContext || window.webkitAudioContext
if (AudioBase) window.AudioContext = class extends AudioBase {
  constructor(...args) {
    super(...args)
    window.simAudio.push(this)
    if (window.simMuted) this.suspend().catch(() => {})
  }
  resume() { return window.simMuted ? Promise.resolve() : super.resume() }
}
window.simSound = muted => {
  window.simMuted = muted
  for (const audio of window.simAudio) {
    if (audio.state !== 'closed') (muted ? audio.suspend() : audio.resume()).catch(() => {})
  }
}
""" + host
    assert host.count('const sharp = () => ') == 1
    host = host.replace('const sharp = () => ', 'const sharp = () => window.simScale || ')
    host = host.replace('createUnityInstance(canvas, { ...build.config,',
                        'createUnityInstance(canvas, { ...build.config, matchWebGLToCanvasSize: false, postMainLoop: () => window.simFrame?.(),')
    # Surface the actual context as soon as the host opens it. This lets
    # the simulator set an initial rendering budget before Unity loads.
    context = "const gl = canvas.getContext('webgl2', {"
    assert host.count(context) == 1
    host = host.replace(context, "const gl = window.simGL = canvas.getContext('webgl2', { preserveDrawingBuffer: true,")
    host = host.replace('start().catch(failed)', '''
window.simResize = (scale, padding, width, height) => {
  window.simScale = scale
  if (width && width !== canvas.width) canvas.width = width
  if (height && height !== canvas.height) canvas.height = height
  $('probe').style.padding = padding
  insets()
}
window.simSave = save
const simOptions = new URLSearchParams(location.search)
window.simResize(+simOptions.get('scale') || 1, '0', +simOptions.get('w'), +simOptions.get('h'))
start().catch(failed)''')
    script.write_text(host)
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"{manifest['title']} {tag} verified and prepared")


if __name__ == "__main__":
    for spec in GAMES:
        prepare(*spec)
