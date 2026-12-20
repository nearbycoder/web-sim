"""Fetch pinned Nearbycoder releases, check their hashes, and package local previews."""
from hashlib import sha256
import json
from pathlib import Path, PurePosixPath
import plistlib
import re
import shutil
import stat
import struct
import subprocess
import sys
from urllib.request import urlopen
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / ".work"
BUILDS = ROOT / "public" / "builds"
MACHO_ARM64 = (0xFEEDFACF, 0x0100000C)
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
    ("tangle", "big-tangle", "BigTangle", "v1.1.0", {
        "Android.apk": "c866ccb619e6de3b6d18ab471ee1d566c0fb6fc2381a26162ec4393678788679",
        "Web.zip": "7698ab9659455c1a26a3b3ff17aead1ffc6318ea8567b33b7af4aa0ec40b2d01",
        "iOS-unsigned.ipa": "d0dfc7101bee0577fb5a4396fa71e20879dbce74a4d5248e625c827d23b87eef",
    }),
]

SIM_AUDIO_PREAMBLE = """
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
"""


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


def _is_safe_zip_path(member):
    if not member or "\\" in member or member.startswith("/"):
        return False
    parts = PurePosixPath(member).parts
    return bool(parts) and all(part not in ("", ".", "..", "/") for part in parts)


def _find_ios_bundle(app, prefix, is_ipa):
    expected = f"Payload/{prefix}.app/" if is_ipa else f"{prefix}.app/"
    if expected + "Info.plist" in app.namelist():
        return expected
    matches = []
    for member in app.namelist():
        if not _is_safe_zip_path(member):
            continue
        parts = PurePosixPath(member).parts
        if is_ipa:
            if len(parts) == 3 and parts[0] == "Payload" and parts[1].endswith(".app") and parts[2] == "Info.plist":
                matches.append(f"Payload/{parts[1]}/")
        else:
            if len(parts) == 2 and parts[0].endswith(".app") and parts[1] == "Info.plist":
                matches.append(f"{parts[0]}/")
    if len(matches) != 1:
        raise ValueError(f"Expected a single iOS .app Info.plist, found {matches!r}")
    return matches[0]


def read_ios_metadata(archive_path, prefix, tag):
    """Verify and extract iOS app metadata from either an .ipa or iOS-Simulator.zip."""
    archive_path = Path(archive_path)
    is_ipa = archive_path.suffix.lower() == ".ipa"
    expected_platform = "iphoneos" if is_ipa else "iphonesimulator"
    expected_version = tag.removeprefix("v")
    with ZipFile(archive_path) as app:
        for zi in app.infolist():
            if not _is_safe_zip_path(zi.filename.rstrip("/")):
                raise ValueError(f"Unsafe path in iOS archive: {zi.filename}")
            if stat.S_ISLNK(zi.external_attr >> 16):
                raise ValueError(f"Symlink not allowed in iOS archive: {zi.filename}")
        bundle = _find_ios_bundle(app, prefix, is_ipa)
        info = plistlib.loads(app.read(bundle + "Info.plist"))
        executable = info.get("CFBundleExecutable", "")
        if not isinstance(executable, str) or not _is_safe_zip_path(executable) or "/" in executable:
            raise ValueError(f"Unsafe CFBundleExecutable: {executable!r}")
        header = app.read(bundle + executable)[:8]
        if len(header) < 8 or struct.unpack("<II", header) != MACHO_ARM64:
            raise ValueError(f"Unsupported Mach-O header in {bundle + executable}")
        platform = info.get("DTPlatformName")
        if platform != expected_platform:
            raise ValueError(f"Expected DTPlatformName={expected_platform!r}, got {platform!r}")
        short_version = info.get("CFBundleShortVersionString")
        if short_version != expected_version:
            raise ValueError(f"Expected version {expected_version!r}, got {short_version!r}")
        orientations = list(info.get("UISupportedInterfaceOrientations", []))
        title = info.get("CFBundleDisplayName") or info.get("CFBundleName")
        if not title or not info.get("CFBundleIdentifier") or not info.get("MinimumOSVersion"):
            raise ValueError("Missing required Info.plist metadata keys")
        return {
            "title": title,
            "version": expected_version,
            "bundle": info["CFBundleIdentifier"],
            "iosMin": info["MinimumOSVersion"],
            "landscapeOnly": "UIInterfaceOrientationPortrait" not in orientations,
            "platform": platform,
            "orientations": orientations,
        }


def find_ios_asset(hashes):
    for kind in hashes:
        if kind == "iOS-Simulator.zip" or kind.lower().endswith(".ipa"):
            return kind
    raise ValueError("No iOS Simulator zip or .ipa artifact declared in release hashes")


def extract_web_bundle(web_zip, prefix, out_dir):
    """Safely extract a Unity WebGL archive strictly inside out_dir/web."""
    out_dir = Path(out_dir)
    web_root = (out_dir / "web").resolve()
    web_root.mkdir(exist_ok=True, parents=True)
    with ZipFile(web_zip) as app:
        for zi in app.infolist():
            member = zi.filename
            if stat.S_ISLNK(zi.external_attr >> 16):
                raise ValueError(f"Symlink not allowed in web archive: {member}")
            stripped = member.rstrip("/")
            if not _is_safe_zip_path(stripped):
                raise ValueError(f"Unsafe path in web archive: {member}")
            if member.endswith("/"):
                continue
            relative = member.removeprefix(prefix + "-Web/")
            if not _is_safe_zip_path(relative):
                raise ValueError(f"Unsafe relative path in web archive: {member}")
            target = (web_root / relative).resolve()
            if not target.is_relative_to(web_root) or target == web_root:
                raise ValueError(f"Path escapes web root: {member}")
            target.parent.mkdir(exist_ok=True, parents=True)
            target.write_bytes(app.read(member))
    return web_root


def verify_web_build(web_root):
    """Verify the extracted Unity WebGL host and loader/WASM/data artifacts are intact."""
    web_root = Path(web_root).resolve()
    index_path = web_root / "index.html"
    page_js = web_root / "page.js"
    icon_path = web_root / "icons/icon-192.png"
    for required in (index_path, page_js, icon_path):
        if not required.is_file():
            raise ValueError(f"Missing required WebGL file: {required.relative_to(web_root)}")
    html = index_path.read_text(encoding="utf-8")
    refs = {}
    for key in ("loader", "dataUrl", "frameworkUrl", "codeUrl"):
        match = re.search(rf'\b{key}\s*:\s*["\']([^"\']+)["\']', html)
        if not match:
            raise ValueError(f"Missing build.{key} reference in index.html")
        rel = match.group(1)
        if not _is_safe_zip_path(rel):
            raise ValueError(f"Unsafe WebGL asset reference for {key}: {rel}")
        refs[key] = rel
    for key in ("loader", "frameworkUrl", "codeUrl"):
        asset = (web_root / refs[key]).resolve()
        if not asset.is_relative_to(web_root) or not asset.is_file():
            raise ValueError(f"Missing WebGL artifact for {key}: {refs[key]}")
    wasm_path = (web_root / refs["codeUrl"]).resolve()
    if wasm_path.read_bytes()[:4] != b"\x00asm":
        raise ValueError(f"Invalid WebAssembly magic in {refs['codeUrl']}")
    data_raw = (web_root / refs["dataUrl"]).resolve()
    data_pack = (web_root / (refs["dataUrl"] + ".pack")).resolve()
    if data_pack.is_relative_to(web_root) and data_pack.is_file():
        if data_pack.read_bytes()[:2] != b"\x1f\x8b":
            raise ValueError(f"Invalid gzip magic in {refs['dataUrl']}.pack")
    elif not (data_raw.is_relative_to(web_root) and data_raw.is_file()):
        raise ValueError(f"Missing WebGL data artifact: {refs['dataUrl']}[.pack]")
    return refs


def adapt_web_host(host):
    """Adapt a Nearbycoder Unity WebGL page.js host for Web Sim without touching the engine."""
    if host.count("const sharp = () => ") != 1:
        raise ValueError("Expected single sharp() definition in page.js")
    if host.count("createUnityInstance(canvas, { ...build.config,") != 1:
        raise ValueError("Expected single createUnityInstance() call in page.js")
    if host.count("start().catch(failed)") != 1:
        raise ValueError("Expected single start().catch(failed) entry in page.js")

    host = SIM_AUDIO_PREAMBLE + host
    host = host.replace("const sharp = () => ", "const sharp = () => window.simScale || ")
    host = host.replace(
        "createUnityInstance(canvas, { ...build.config,",
        "createUnityInstance(canvas, { ...build.config, matchWebGLToCanvasSize: false, postMainLoop: () => window.simFrame?.(),",
    )

    # Surface the actual context as soon as the host opens it. This lets
    # the simulator set an initial rendering budget before Unity loads.
    context = "const gl = canvas.getContext('webgl2', {"
    webgl_attrs = "webglContextAttributes: {"
    context_hook = ""
    if host.count(context) == 1:
        host = host.replace(
            context,
            "const gl = window.simGL = canvas.getContext('webgl2', { preserveDrawingBuffer: true,",
        )
    elif host.count(webgl_attrs) == 1:
        host = host.replace(
            webgl_attrs,
            "webglContextAttributes: { preserveDrawingBuffer: true,",
        )
        context_hook = """
const simGetContext = canvas.getContext.bind(canvas)
canvas.getContext = (type, attrs) => {
  const gl = simGetContext(type, type === 'webgl2' ? { ...attrs, preserveDrawingBuffer: true } : attrs)
  if (type === 'webgl2' && gl) window.simGL = gl
  return gl
}"""
    else:
        raise ValueError("Unsupported Unity WebGL host script: missing WebGL2 context hook")

    host = host.replace(
        "start().catch(failed)",
        context_hook + """
window.simResize = (scale, padding, width, height) => {
  window.simScale = scale
  if (width && width !== canvas.width) canvas.width = width
  if (height && height !== canvas.height) canvas.height = height
  const probe = $('probe')
  if (probe) probe.style.padding = padding
  if (typeof insets === 'function') insets()
  else if (window.game?.Module) window.game.Module.devicePixelRatio = sharp()
}
if (typeof save === 'function') window.simSave = save
const simOptions = new URLSearchParams(location.search)
window.simResize(+simOptions.get('scale') || 1, '0', +simOptions.get('w'), +simOptions.get('h'))
start().catch(failed)""",
    )
    return host


def prepare(key, repo, prefix, tag, hashes):
    release = f"https://github.com/nearbycoder/{repo}/releases"
    cache, out = CACHE / repo, BUILDS / key
    cache.mkdir(exist_ok=True, parents=True)
    out.mkdir(exist_ok=True, parents=True)
    paths = {kind: fetch(cache, f"{release}/download/{tag}/{prefix}-{kind}", sha) for kind, sha in hashes.items()}
    # iOS bundles (.ipa or iOS-Simulator.zip) are metadata sources on Linux.
    # The only executable in the Unity browser path is the corresponding WebAssembly release.
    ios_kind = find_ios_asset(hashes)
    ios = read_ios_metadata(paths[ios_kind], prefix, tag)
    manifest = {
        "id": key, "title": ios["title"], "version": ios["version"],
        "bundle": ios["bundle"], "iosMin": ios["iosMin"],
        "landscapeOnly": ios["landscapeOnly"],
        "source": f"{release}/tag/{tag}", "engine": "Unity",
        "targets": ["android", "web"], "hashes": hashes,
    }
    with ZipFile(paths["Android.apk"]) as app:
        if "lib/arm64-v8a/libil2cpp.so" not in app.namelist():
            raise ValueError("Android APK is missing lib/arm64-v8a/libil2cpp.so")
    # Read the launcher from the verified binary using the same Oil parser
    # as browser imports. Preparing a web build never starts an emulator.
    package = json.loads(subprocess.check_output(
        ["node", "scripts/prepare-apk.mjs", "--describe", paths["Android.apk"]], cwd=ROOT
    ))
    if package["bundle"] != manifest["bundle"] or package["revision"] != hashes["Android.apk"]:
        raise ValueError("The web and Android builds do not match")
    manifest["android"] = package["android"]
    web_root = extract_web_bundle(paths["Web.zip"], prefix, out)
    verify_web_build(web_root)
    shutil.copyfile(web_root / "icons/icon-192.png", out / "icon.png")
    # Adapt only the release's HTML host. Keep the loader, engine, WASM and
    # data intact. The game's own Insets bridge reads the padding on #probe.
    script = web_root / "page.js"
    script.write_text(adapt_web_host(script.read_text(encoding="utf-8")), encoding="utf-8")
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"{manifest['title']} {tag} verified and prepared")


if __name__ == "__main__":
    selected = set(sys.argv[1:])
    for spec in GAMES:
        if selected and spec[0] not in selected and spec[1] not in selected:
            continue
        prepare(*spec)
