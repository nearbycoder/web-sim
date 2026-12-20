"""Fetch pinned Nearbycoder releases, check their hashes, and package local previews."""
import gzip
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
import zlib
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
    ("bumbershooter", "bumbershooter", "Bumbershooter", "v1.0.0", {
        "Android.apk": "e23f6fd751c91732e0389d280ccc5ae9b7b2c789fdf4485744d89ae51f3e819f",
        "Web.zip": "cfe15f3194c1565036f2e48ea7fefb1852d5a2ba6e78cad92344e641c95c2164",
        "iOS-unsigned.ipa": "92b69af120826b168bed308ac09b9f1677787bdfb8e76018f82c81d27504ae59",
    }),
    ("tabby", "tabby", "GizmosNightShift", "v1.0.1", {
        "Android.apk": "a8c1d2162f96beb0ab1d23a923a2c41089d7ac952b7ab44cd7d8093e0110973a",
        "Web.zip": "ea26a0adf9db501c887590ad73d32031bfb62b24c1e765b400d7cf2526ee2acc",
        "iOS-unsigned.ipa": "ac8b9ae4039ec4cfd21f0f510bcfe14ee20dba8775000c0cdd7152886ffad24d",
    }),
    ("tokens", "one-billion-tokens", "OneBillionTokens", "v0.1.0", {
        "Android.apk": "5eafe30dea96fcacba2f528f6ebaff8adda219895aa7849e5084294a290201a1",
        "Web.zip": "d16f7c7422179f0282fa095ed86e0c876e218d6dd7d3576843cbfd4db4801691",
    }),
    ("silt", "silt-and-steel", "Silt-and-Steel", "v0.9.0", {
        "Android.apk": "db10f31d53df429ffab1880d4f50138abc5a0811875ebe80b2309d3b69c85b12",
    }),
    ("ebbfall", "ebbfall", "Ebbfall", "v1.0.1", {
        "Android.apk": "a672b7806fda60942548469da6efbf531badb687331d268d4f5fc7fad5fe4a2a",
        "iOS-unsigned.ipa": "e685fc42be5a0777fe6f553fd344e4dc9d3269d93508670124e265c6a5e585f2",
        "Web.zip": "c8bd407383ba242f33e8ce8cb64718aa3d9cb4940e74443d18a626705eb2c9c1",
    }),
    ("hills", "the-hills-are-snoring", "The-Hills-Are-Snoring", "v1.0.1", {
        "Android.apk": "b06b6df0b64042b430f30222ae1fbb14cfbc7e1804cab089b6fc25c4b049be27",
        "iOS-unsigned.ipa": "c66236132d621f4d2c99413299a9848f8e4a7485276846fc214c947e6e8c15b4",
        "Web.zip": "e48cdb5f87b8d04f82ea3dcb88ead4b295699624c0a6d4f206581121f84221c6",
    }),
]

# The GitHub tag can differ from the product version in Unity and the APK.
PRODUCT_TAGS = {("tabby", "v1.0.1"): "v1.0.0", ("one-billion-tokens", "v0.1.0"): "v1.0"}
RELEASE_NAMES = {
    ("tokens", "Web.zip"): "web.zip",
    ("silt", "Android.apk"): "Silt-and-Steel-Android-arm64.apk",
    ("ebbfall", "Android.apk"): "ebbfall-1.0.1-android.apk",
    ("ebbfall", "iOS-unsigned.ipa"): "ebbfall-1.0.1-ios-unsigned.ipa",
}
# These releases publish a complete static player only on gh-pages. Web.zip
# pins the corresponding codeload archive. Extract only its play/ subtree.
PAGES_COMMITS = {
    "ebbfall": "38bc65a240273f6abdd84d779b7fa94cabbdc920",
    "hills": "18d132e3c6a2e371501f04ff68113d57115302ba",
}
# These two players pair directly with the APK. Pin their project IDs in
# place of the independent bundle identifier normally read from Info.plist.
WEB_BUNDLES = {
    "tokens": "com.nearbycoder.onebilliontokens",
    "silt": "com.nearbycoder.siltandsteel",
}

# Silt publishes its Web player in docs/play, with shared loading art and
# fonts one directory above. These blobs also match the v0.9.0 release tree.
SILT_COMMIT = "5a414e2d7de7610afd192f8756feaa350b588d68"
SILT_FILES = {
    "Game/Assets/Icon.png": "6c9ebdfb4f3fb1078b59173f882503a1fd6e8855893ea232aefac80da43130be",
    "docs/fonts/Anton-Regular.ttf": "a4ba3a92350ebb031da0cb47630ac49eb265082ca1bc0450442f4a83ab947cab",
    "docs/fonts/IBMPlexMono-Medium.ttf": "a9b4c49bb299e05b5f6c481e7fb5e78943d2793249a0c8874ab574a2d1ea6755",
    "docs/fonts/IBMPlexSansCondensed-Medium.ttf": "426350c298277f7f9d1a93956572799ca3d16e2d43e7f60eec8382bcd795ec30",
    "docs/fonts/anton-OFL.txt": "ee67e6ee22790b7929f1a3769ca2801d565c64b5a9096942c1adf5596de9c9e4",
    "docs/fonts/ibmplexmono-OFL.txt": "7e6b2818edbd8f6a01ae80641cc8f16a51080d08fb4e532be3a0b6f74adb07da",
    "docs/fonts/ibmplexsanscondensed-OFL.txt": "7e6b2818edbd8f6a01ae80641cc8f16a51080d08fb4e532be3a0b6f74adb07da",
    "docs/media/Contours.webp": "2c999808896b3c9903de891857f3b62441a22bb9dfce4ae3b23e6e28a580a1c9",
    "docs/media/Machine.webp": "bbd74fee15c30e5f133387bf404aa3a3300eedc5ee0313f463fb74e1dd86c0bf",
    "docs/media/Ochre.webp": "c800194826d7fe596e3034a06d25536ad1ea7c0f6939355d36bafbd232b82eb2",
    "docs/media/Wordmark.webp": "ddff732abad67968d5388f7d0629026315cce09f1cc84f47da1a46c5f2c50ef2",
    "docs/media/mark.svg": "d86cb4d2046e5b4d6d8a946e8f08bbf4cfb0de6612d154ba5a4dd4e90560d728",
    "docs/play/Build/Web.data.unityweb": "978d1818aae6cae79e50858c58e304e1c6be861e73b5a02f0afc5af0864e5694",
    "docs/play/Build/Web.framework.js.unityweb": "b400d0c25f784b42b14795c91a8665aa7e25767e65ca89ba7e75c4249a91d79f",
    "docs/play/Build/Web.loader.js": "07a0cfbd16544e44621ea584a1591ea706efa79ee4f5cb27ccf775c65457f23b",
    "docs/play/Build/Web.wasm.unityweb": "aa82f7dbd34bf5f438cb805928f4c4722964536f783c5b4b5f011ad43ec9a33c",
    "docs/play/StreamingAssets/Notices.txt": "2b5628fd862de9dec21089ec4195df915d9fb5ba090e840245c59a6e4b31f8be",
    "docs/play/index.html": "bdf517b4b406deed1198969bef38a35a722d162d5d5d11de160693529ba34e88",
    "docs/play/start.js": "b9a72e9969dabd7660e0594234c74a509283c38cb41ae56a5da67dcc7a0c74c5",
    "docs/play/yard.css": "08b5b6fe4ce9c2ac23162d2fdf87090f56bbc98a6a674c28773218593e092db9",
}

SIM_PREAMBLE = """
const simOptions = new URLSearchParams(location.search)
// Unity reads touch support during startup. Probe before loading the game,
// without dispatching an event or changing the outer browser's navigator.
if (window.top !== window && simOptions.get('touch') === '1' &&
    typeof window.Touch === 'function' && typeof window.TouchEvent === 'function') {
  try {
    const contacts = [0, 1].map(identifier => new window.Touch({ identifier, target: document.documentElement }))
    const event = new window.TouchEvent('touchstart', {
      touches: contacts, targetTouches: contacts, changedTouches: contacts
    })
    if (event.touches.length === 2 && event.changedTouches.length === 2) {
      if (navigator.maxTouchPoints < 2)
        Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 2 })
      window.simTouch = true
    }
  } catch { /* The host can still send mouse input. */ }
}
window.simAudio = []
window.simMuted = simOptions.get('muted') === '1'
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


def hash_stream(source, copy_to=None):
    """Verify large archives while streaming a download or reading a cached file."""
    digest = sha256()
    while chunk := source.read(1024 * 1024):
        digest.update(chunk)
        if copy_to is not None:
            copy_to.write(chunk)
    return digest.hexdigest()


def fetch(folder, url, checksum, filename=None):
    path = folder / (filename or url.split("/")[-1])
    if path.exists():
        with path.open("rb") as source:
            if hash_stream(source) != checksum:
                raise RuntimeError(f"Unexpected cached file: {path}")
        return path
    temp = path.with_suffix(".part")
    try:
        with urlopen(url, timeout=120) as source, temp.open("wb") as out:
            digest = hash_stream(source, out)
        if digest != checksum:
            raise RuntimeError(f"Download failed verification: {url}")
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)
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
        with app.open(bundle + executable) as binary:
            header = binary.read(8)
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


def ios_icon(archive_path, prefix):
    """An inline SVG favicon can accompany an actual iOS launcher icon."""
    with ZipFile(archive_path) as app:
        bundle = _find_ios_bundle(app, prefix, archive_path.suffix.lower() == ".ipa")
        for name in ("AppIcon76x76@2x~ipad.png", "AppIcon60x60@2x.png"):
            if bundle + name in app.namelist():
                # Reuse the browser's Oil decoder for Apple's premultiplied CgBI format.
                return subprocess.check_output([
                    "node", "--input-type=module", "-e",
                    'import { decodeIcon } from "./runtime/assets.mjs"; '
                    'import { readFileSync } from "node:fs"; process.stdout.write(decodeIcon(readFileSync(0)))',
                ], input=app.read(bundle + name), cwd=ROOT)
    raise ValueError("Missing launcher icon in Web and iOS builds")


def find_ios_asset(hashes):
    for kind in hashes:
        if kind == "iOS-Simulator.zip" or kind.lower().endswith(".ipa"):
            return kind
    return None


def extract_web_bundle(web_zip, prefix, out_dir, commit=None):
    """Safely extract a Unity WebGL archive strictly inside out_dir/web."""
    out_dir = Path(out_dir)
    web_root = (out_dir / "web").resolve()
    web_root.mkdir(exist_ok=True, parents=True)
    with ZipFile(web_zip) as app:
        if commit and app.comment != commit.encode("ascii"):
            raise ValueError("Unexpected commit in GitHub Pages archive")
        source = f"{prefix}-{commit}/play/" if commit else prefix + "-Web/"
        if commit and source + "index.html" not in app.namelist():
            raise ValueError("Missing play/index.html in GitHub Pages archive")
        for zi in app.infolist():
            member = zi.filename
            if stat.S_ISLNK(zi.external_attr >> 16):
                raise ValueError(f"Symlink not allowed in web archive: {member}")
            stripped = member.rstrip("/")
            if not _is_safe_zip_path(stripped):
                raise ValueError(f"Unsafe path in web archive: {member}")
            if member.endswith("/") or (commit and not member.startswith(source)):
                continue
            relative = member.removeprefix(source)
            if not _is_safe_zip_path(relative):
                raise ValueError(f"Unsafe relative path in web archive: {member}")
            target = (web_root / relative).resolve()
            if not target.is_relative_to(web_root) or target == web_root:
                raise ValueError(f"Path escapes web root: {member}")
            target.parent.mkdir(exist_ok=True, parents=True)
            with app.open(zi) as stream, target.open("wb") as output:
                shutil.copyfileobj(stream, output)
    return web_root


def fetch_silt_web(cache, out):
    """Preserve docs/play's relative URLs without fetching the rest of the site."""
    base = f"https://raw.githubusercontent.com/nearbycoder/silt-and-steel/{SILT_COMMIT}"
    verified = {}
    for name, checksum in SILT_FILES.items():
        if not _is_safe_zip_path(name):
            raise ValueError(f"Unsafe WebGL source path: {name}")
        if name == "Game/Assets/Icon.png":
            target = out / "icon.png"
        elif name.startswith("docs/play/"):
            target = out / "web" / name.removeprefix("docs/play/")
        elif name.startswith(("docs/media/", "docs/fonts/")):
            target = out / name.removeprefix("docs/")
        else:
            raise ValueError(f"Unexpected WebGL source path: {name}")
        folder = cache / SILT_COMMIT / Path(name).parent
        folder.mkdir(parents=True, exist_ok=True)
        verified[target] = fetch(folder, f"{base}/{name}", checksum)
    # A failed download must leave any previously prepared player untouched.
    for target, source in verified.items():
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
    return out / "web"


UNITY_CALL = re.compile(r"""\bcreateUnityInstance\((canvas|document\.getElementById\(['"]unity-canvas['"]\)),""")


def web_host(web_root):
    index = web_root / "index.html"
    if not index.is_file():
        raise ValueError("Missing required WebGL file: index.html")
    text = index.read_text(encoding="utf-8")
    script = re.search(r'<script\b[^>]*\bsrc=["\'](?:\./)?((?:runtime|start|boot)\.js)(?:\?[\da-f]+)?["\']', text)
    if script:
        return web_root / script[1]
    if UNITY_CALL.search(text):
        return index
    return web_root / "page.js"


def web_asset(web_root, name, size=None):
    if not _is_safe_zip_path(name) or not re.fullmatch(r"[\w./-]+", name):
        raise ValueError(f"Unsafe WebGL asset reference: {name}")
    asset = (web_root / name).resolve()
    if not asset.is_relative_to(web_root) or not asset.is_file():
        raise ValueError(f"Missing WebGL artifact: {name}")
    if size is not None and asset.stat().st_size != size:
        raise ValueError(f"Unexpected WebGL asset size: {name}")
    return asset


def verify_gzip(asset, role, raw_size=None):
    expected = {
        "codeUrl": b"\x00asm", "frameworkUrl": b"var unityFramework",
        "dataUrl": b"UnityWebData1.0\x00", "phoneDataUrl": b"UnityWebData1.0\x00",
        "continuation": b"",
    }[role]
    try:
        with gzip.open(asset) as stream:
            header = stream.read(64)
            if role == "frameworkUrl":
                header = header.lstrip()
            if not header.startswith(expected):
                raise ValueError(f"Invalid Unity WebGL {role} header in {asset.name}")
            # Read the trailer to check the CRC and detect truncation.
            while stream.read(1024 * 1024):
                pass
            if raw_size is not None and stream.tell() != raw_size:
                raise ValueError(f"Unexpected unpacked size: {asset.name}")
    except (gzip.BadGzipFile, EOFError, zlib.error) as exc:
        raise ValueError(f"Invalid gzip data in {asset.name}") from exc


def verify_page_assets(web_root, host, version):
    """Validate both desktop and phone payloads before the browser selects a GPU texture format."""
    if "productVersion: all.version" in host:
        catalog = json.loads(web_asset(web_root, "builds.json").read_text(encoding="utf-8"))
        if version and catalog["version"] != version:
            raise ValueError("Unexpected Unity product version in builds.json")
        web_asset(web_root, catalog["audio"] + "index.json")
        for target in ("desktop", "phone"):
            build = catalog["builds"][target]
            web_asset(web_root, *build["loader"])
            for key in ("code", "data", "framework"):
                verify_gzip(web_asset(web_root, *build[key]), key + "Url")
        return catalog["builds"]

    # The split player writes a literal JSON table into its index. Each
    # texture set consists of individually gzipped, content-addressed chunks.
    match = re.search(r"\bvar PACK = (\{[^\n]*?\});", host)
    if not match:
        raise ValueError("Missing Unity asset table")
    table = json.loads(match[1])
    for key in ("data", "phone", "code"):
        if not table.get(key):
            raise ValueError(f"Missing Unity {key} chunks")
        for i, (name, size, raw) in enumerate(table[key]):
            asset = web_asset(web_root, "Build/" + name, size)
            with asset.open("rb") as stream:
                if name != hash_stream(stream)[:16] + ".gzp":
                    raise ValueError(f"Unexpected Unity chunk hash: {name}")
            role = "codeUrl" if key == "code" else "dataUrl"
            verify_gzip(asset, "continuation" if i else role, raw)
    for kind in ("framework", "loader"):
        ref = re.search(rf'["\'](Build/[\w.-]+\.{kind}\.js)\?([a-f\d]{{8}})["\']', host)
        if not ref or not sha256(web_asset(web_root, ref[1]).read_bytes()).hexdigest().startswith(ref[2]):
            raise ValueError(f"Missing or unexpected Unity {kind} script")
    return table


def verify_unityweb(web_root, host):
    # Only accept the literal forms used by the release hosts. Never evaluate
    # downloaded JavaScript to discover paths. Unity unwraps the gzip at runtime.
    base = re.search(r'\bconst\s+build\s*=\s*["\']([^"\']+)["\']', host)
    refs = {}
    for key in ("loader", "dataUrl", "frameworkUrl", "codeUrl"):
        prop = r"\.src\s*=" if key == "loader" else rf"\b{key}\s*:"
        match = re.search(prop + r'\s*(build\s*\+\s*)?["\']([^"\']+)["\'](?:\s*\+\s*v)?[ \t]*[,;\n]', host)
        if not match and key == "loader":
            script = re.search(r'<script\s+src=["\']([^"\']+\.loader\.js)["\']\s*>', host)
            if script:
                refs[key] = script[1]
                continue
        if not match or (match[1] and not base):
            raise ValueError(f"Missing Unity WebGL reference for {key}")
        refs[key] = (base[1] if match[1] else "") + match[2]
    if ".phone.data" in host:
        refs["phoneDataUrl"] = refs["dataUrl"].replace(".data.", ".phone.data.")
    for key, rel in refs.items():
        asset = web_asset(web_root, rel)
        if key == "loader":
            if not rel.endswith(".loader.js"):
                raise ValueError(f"Invalid WebGL loader: {rel}")
            continue
        verify_gzip(asset, key)
    return refs


def verify_web_build(web_root, product_version=None, product_name=None):
    """Verify the extracted Unity WebGL host and loader/WASM/data artifacts are intact."""
    web_root = Path(web_root).resolve()
    page_js = web_host(web_root)
    if not page_js.is_file():
        raise ValueError(f"Missing required WebGL file: {page_js.name}")
    config = web_root / "index.html" if page_js.name == "page.js" else page_js
    html = config.read_text(encoding="utf-8")
    if product_version is not None and "productVersion: all.version" not in html:
        version = re.search(r'\bproductVersion\s*:\s*["\']([^"\']+)["\']', html)
        if not version or version[1] != product_version:
            raise ValueError(f"Expected Unity product version {product_version!r} in {config.name}")
    if product_name is not None:
        name = re.search(r"""\bproductName\s*:\s*(['"])(.*?)\1""", html)
        if not name or name[2] != product_name:
            raise ValueError(f"Expected Unity product name {product_name!r} in {config.name}")
    if "productVersion: all.version" in html or "var PACK = {" in html:
        return verify_page_assets(web_root, html, product_version)
    if page_js.name != "page.js":
        return verify_unityweb(web_root, html)
    icon_path = web_root / "icons/icon-192.png"
    if not icon_path.is_file():
        raise ValueError("Missing required WebGL file: icons/icon-192.png")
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
    with wasm_path.open("rb") as code:
        if code.read(4) != b"\x00asm":
            raise ValueError(f"Invalid WebAssembly magic in {refs['codeUrl']}")
    data_raw = (web_root / refs["dataUrl"]).resolve()
    data_pack = (web_root / (refs["dataUrl"] + ".pack")).resolve()
    if data_pack.is_relative_to(web_root) and data_pack.is_file():
        with data_pack.open("rb") as packed:
            if packed.read(2) != b"\x1f\x8b":
                raise ValueError(f"Invalid gzip magic in {refs['dataUrl']}.pack")
    elif not (data_raw.is_relative_to(web_root) and data_raw.is_file()):
        raise ValueError(f"Missing WebGL data artifact: {refs['dataUrl']}[.pack]")
    return refs


SIM_CONTEXT = """
const simGetContext = canvas.getContext.bind(canvas)
canvas.getContext = (type, attrs) => {
  const gl = simGetContext(type, type === 'webgl2' ? { ...attrs, preserveDrawingBuffer: true } : attrs)
  if (type === 'webgl2' && gl) window.simGL = gl
  return gl
}
"""

SIM_RESIZE = """
window.simResize = (scale, padding, width, height) => {
  window.simScale = scale
  if (width && width !== canvas.width) canvas.width = width
  if (height && height !== canvas.height) canvas.height = height
  const probe = document.getElementById('probe')
  if (probe) probe.style.padding = padding
  if (typeof insets === 'function') insets()
  else if (window.game?.Module) window.game.Module.devicePixelRatio = scale
}
if (typeof save === 'function') window.simSave = save
window.simResize(+simOptions.get('scale') || 1, '0', +simOptions.get('w'), +simOptions.get('h'))
"""


SIM_HANDHELD = """\
    config = { ...config, preRun: [...(config.preRun || []), module => { module.SystemInfo.mobile = true }] }
"""

SIM_MOBILE = """
  if (window.top !== window) {
    for (const el of document.querySelectorAll('#loader a[href="../"], #basin .turn a, #basin .expand, #basin .keys'))
      el.remove()
    const logo = document.querySelector('#loader .logo')
    if (logo) logo.style.maxWidth = '72vh'
  }
  if (window.simTouch) {
    const hint = document.querySelector('#loader .hint')
    if (hint) hint.textContent = 'Drag on the left to move and on the right to look. Tap the hand to scoop.'
    // Tokens chooses the initial input device and Silt the handheld layout
    // from Unity's mobile flag, independently of touch event support.
""" + SIM_HANDHELD + """\
  }
"""

SIM_START = """\
  const instance = await createUnityInstance(canvas, {
    ...config, devicePixelRatio: window.simScale, matchWebGLToCanvasSize: false,
    postMainLoop: () => window.simFrame?.()
  }, progress)
  // A fold or renderer change may have rescaled the canvas during loading.
  instance.Module.devicePixelRatio = window.simScale
  window.game = instance
  return instance
"""


def embed_page_player(html):
    """Insert one bridge before the original scripts, leaving their contents untouched."""
    at = html.find("<script")
    if at < 0 or "<canvas" not in html[:at]:
        raise ValueError("Expected a Unity canvas before the player scripts")
    bridge = """<script>
;(() => {
""" + SIM_PREAMBLE + """
const canvas = document.querySelector('canvas')
// A canvas named 'game' is also exposed as window.game until shadowed.
window.game = null
""" + SIM_CONTEXT + SIM_RESIZE + """
// The original players choose phone textures only when both the pointer
// and GPU support them. Keep their extension checks and desktop fallback.
if (window.top !== window) {
  const media = window.matchMedia
  if (window.simTouch) window.matchMedia = query => media.call(window,
    query === '(pointer: coarse)' ? 'all' :
    query === '(any-pointer: fine)' || query === '(any-hover: hover)' ? 'not all' : query)
  // The parent shell controls full screen for the simulated device.
  document.documentElement.requestFullscreen = undefined
  document.addEventListener('DOMContentLoaded', () => {
    window.matchMedia = media
    // The local player needs no second confirmation for a cellular download.
    const start = document.getElementById('go')
    if (start && !start.hidden && start.textContent === 'Set sail') start.click()
    // Surface failures that occur before Unity returns an instance, such as
    // the browser refusing a second tab access to an active save.
    const error = document.getElementById('oopsText')
    const message = error || document.getElementById('more')
    if (message && (error || start)) {
      const watch = new MutationObserver(check)
      function check() {
        if (message.textContent && (error || !start.hidden || (window.simTouch && !start.onclick))) {
          message.classList.add('failed')
          watch.disconnect()
        }
      }
      watch.observe(error || start, { childList: true, attributeFilter: ['hidden'] })
      check()
    }
  }, { once: true })
}
// Both publishers create a loader script dynamically. Capture its load
// before their onload callback so their own config and progress UI survive.
document.addEventListener('load', function loaded(event) {
  if (event.target.tagName !== 'SCRIPT' || typeof window.createUnityInstance !== 'function') return
  document.removeEventListener('load', loaded, true)
  const createUnityInstance = window.createUnityInstance
  window.createUnityInstance = async (canvas, config, progress) => {
  if (window.simTouch) {
""" + SIM_HANDHELD + """\
  }
""" + SIM_START + """\
  }
}, true)
})()
</script>
"""
    return html[:at] + bridge + html[at:]


def adapt_unityweb_host(host, inline=False, mobile=False):
    """Keep the publisher's loading UI, texture selection and persistent saves."""
    host, count = UNITY_CALL.subn(r"simCreateUnityInstance(\1,", host)
    if count != 1:
        raise ValueError("Expected one Unity WebGL launcher")
    # Don't let a standalone site's service worker, navigation or automatic
    # full screen take over a simulated device embedded in the shell.
    host = host.replace("if ('serviceWorker' in navigator", "if (window.top === window && 'serviceWorker' in navigator")
    host = host.replace("nav.hidden = !ready", "nav.hidden = window.top !== window || !ready")
    host = host.replace("if (matchMedia('(pointer: coarse)')", "if (window.top === window && matchMedia('(pointer: coarse)')")
    host = host.replace("const fullscreen = async () => {", "const fullscreen = async () => { if (window.top !== window) return;")
    host = host.replace("function failed(reason) {", "function failed(reason) { message.classList.add('failed');")
    host = host.replace("const fail = (why, words) => {", "const fail = (why, words) => { note.classList.add('failed');")
    host = host.replace("function fail(msg) {", "function fail(msg) { document.getElementById('error').classList.add('failed');")
    host = host.replace("function problem(info) {", "function problem(info) { stage.classList.add('failed');")
    bridge = SIM_PREAMBLE + """
;(() => {
const canvas = document.querySelector('canvas')
""" + SIM_CONTEXT + SIM_RESIZE + """
})()
async function simCreateUnityInstance(canvas, config, progress) {
""" + (SIM_MOBILE if mobile else "") + SIM_START + """\
}
"""
    if inline:
        if host.count("<script>") != 1:
            raise ValueError("Expected one inline Unity host script")
        return host.replace("<script>", "<script>" + bridge)
    return "'use strict'\n" + bridge + host


def adapt_web_host(host):
    """Adapt a Nearbycoder Unity WebGL page.js host for Web Sim without touching the engine."""
    if host.count("const sharp = () => ") != 1:
        raise ValueError("Expected single sharp() definition in page.js")
    if host.count("createUnityInstance(canvas, { ...build.config,") != 1:
        raise ValueError("Expected single createUnityInstance() call in page.js")
    if host.count("start().catch(failed)") != 1:
        raise ValueError("Expected single start().catch(failed) entry in page.js")

    host = SIM_PREAMBLE + host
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
        context_hook = SIM_CONTEXT
    else:
        raise ValueError("Unsupported Unity WebGL host script: missing WebGL2 context hook")

    host = host.replace("start().catch(failed)", context_hook + SIM_RESIZE + "start().catch(failed)")
    return host


def prepare(key, repo, prefix, tag, hashes):
    release = f"https://github.com/nearbycoder/{repo}/releases"
    cache, out = CACHE / repo, BUILDS / key
    cache.mkdir(exist_ok=True, parents=True)
    out.mkdir(exist_ok=True, parents=True)
    paths = {}
    commit = PAGES_COMMITS.get(key)
    for kind, sha in hashes.items():
        if kind == "Web.zip" and commit:
            url = f"https://codeload.github.com/nearbycoder/{repo}/zip/{commit}"
            paths[kind] = fetch(cache, url, sha, commit + ".zip")
            continue
        filename = RELEASE_NAMES.get((key, kind), f"{prefix}-{kind}")
        paths[kind] = fetch(cache, f"{release}/download/{tag}/{filename}", sha)
    with ZipFile(paths["Android.apk"]) as app:
        if "lib/arm64-v8a/libil2cpp.so" not in app.namelist():
            raise ValueError("Android APK is missing lib/arm64-v8a/libil2cpp.so")
    # Read the launcher from the verified binary using the same Oil parser
    # as browser imports. Preparing a web build never starts an emulator.
    package = json.loads(subprocess.check_output(
        ["node", "scripts/prepare-apk.mjs", "--describe", paths["Android.apk"]], cwd=ROOT
    ))
    # The APK supplies the launch metadata when there is no iOS archive.
    # Only the matching WebAssembly build runs in the browser.
    ios_kind = find_ios_asset(hashes)
    product_tag = PRODUCT_TAGS.get((repo, tag), tag)
    ios = read_ios_metadata(paths[ios_kind], prefix, product_tag) if ios_kind else None
    bundle = ios["bundle"] if ios else WEB_BUNDLES.get(key)
    if (package["bundle"] != bundle or package["revision"] != hashes["Android.apk"]
            or package["version"] != product_tag.removeprefix("v")):
        raise ValueError("The web and Android builds do not match")
    metadata = ios or package
    manifest = {
        "id": key, "title": "1 Billion Tokens" if key == "tokens" else metadata["title"],
        "version": metadata["version"], "bundle": bundle,
        "landscapeOnly": metadata["landscapeOnly"],
        "source": f"{release}/tag/{tag}", "engine": "Unity",
        "targets": ["android", "web"], "hashes": hashes, "android": package["android"],
    }
    if ios_kind:
        manifest["iosMin"] = metadata["iosMin"]
    if product_tag != tag:
        manifest["releaseVersion"] = tag.removeprefix("v")
    if commit:
        web_root = extract_web_bundle(paths["Web.zip"], repo, out, commit)
        manifest["source"] = f"https://github.com/nearbycoder/{repo}/tree/{commit}/play"
        manifest["revision"] = commit
        icon = "icon-192.png" if (web_root / "icon-192.png").is_file() else "TemplateData/app-icon.png"
        shutil.copyfile(web_asset(web_root, icon), out / "icon.png")
    elif key == "silt":
        web_root = fetch_silt_web(cache, out)
        manifest["source"] = f"https://github.com/nearbycoder/{repo}/tree/{SILT_COMMIT}/docs/play"
        manifest["hashes"] = {**hashes, **SILT_FILES}
        manifest["revision"] = SILT_COMMIT
    else:
        web_root = extract_web_bundle(paths["Web.zip"], prefix, out)
        for icon in ("icons/icon-192.png", "assets/app-192.png", "TemplateData/icon.png"):
            if (web_root / icon).is_file():
                shutil.copyfile(web_root / icon, out / "icon.png")
                break
        else:
            if not ios_kind:
                raise ValueError("Missing launcher icon in Web build")
            (out / "icon.png").write_bytes(ios_icon(paths[ios_kind], prefix))
    verify_web_build(web_root, manifest["version"], metadata["title"])
    # Adapt only the release's HTML host. Keep the loader, engine, WASM and
    # data intact. The game's own Insets bridge reads the padding on #probe.
    script = web_root / "index.html" if commit else web_host(web_root)
    host = script.read_text(encoding="utf-8")
    if commit:
        adapted = embed_page_player(host)
    elif script.name == "page.js":
        adapted = adapt_web_host(host)
    else:
        adapted = adapt_unityweb_host(host, inline=script.name == "index.html", mobile=key in WEB_BUNDLES)
    script.write_text(adapted, encoding="utf-8")
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"{manifest['title']} {tag} verified and prepared")


if __name__ == "__main__":
    selected = set(sys.argv[1:])
    for spec in GAMES:
        if selected and spec[0] not in selected and spec[1] not in selected:
            continue
        prepare(*spec)
