"""Stage local Swift input and emit only the local Wasm build products."""
from hashlib import sha256
import json
from pathlib import Path
import re
import shutil
import sys

ROOT = Path(__file__).resolve().parents[1]
APPS = {
    "math": ("LiliPad-Math", "LiliPadMath", "LiliPad Math"),
    "reading": ("LiliPad-Reading", "LiliPad", "LiliPad Reading"),
}


def stage(checkout, target, folder):
    source = checkout / target
    if not (source / "Model").is_dir():
        raise SystemExit(f"Missing local checkout at {checkout}. See docs/swift-source.md.")
    src, out = folder / "src", folder / "out"
    src.mkdir(parents=True)
    out.mkdir()
    for path in sorted([*source.glob("Model/*.swift"), *source.glob("Views/*.swift"), source / "Speech/Chime.swift"]):
        # UIKit, PhotosUI and audio declarations come from the compatibility module.
        # Neither an Apple bundle nor temporary files for .atomic exist on WASI.
        text, imports = re.subn(r"^import (UIKit|AVFoundation|Speech|PhotosUI)\n", "",
                                path.read_text(), flags=re.MULTILINE)
        text = text.replace("options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]", "options: []")
        if imports or "bundle: Bundle = .main" in text:
            text = text.replace("bundle: Bundle = .main", "bundle: AppBundle = .main")
            if "import SwiftUI" not in text.splitlines():
                text = "import SwiftUI\n" + text
        (src / path.name).write_text(text)
    assets = source / "Resources/Assets.xcassets"
    shutil.copyfile(assets / "AppIcon.appiconset/AppIcon.png", out / "icon.png")
    for item in assets.glob("*.imageset"):
        if item.stem != "LaunchLogo":
            image, = item.glob("*.png")
            shutil.copyfile(image, out / (item.stem + ".png"))
    library = source / "Resources/library.json"
    if library.exists():
        if not all(json.loads(library.read_text())["activities"].values()):
            raise ValueError("Empty practice library")
        shutil.copyfile(library, out / library.name)


def package(key, checkout, title, folder):
    project = (checkout / "project.yml").read_text()

    def setting(name):
        return re.search(rf"^\s*{name}:\s*(.+)$", project, re.MULTILINE)[1].strip('"')

    out = folder / "out"
    files = sorted(p.name for p in out.iterdir())
    hashes = {name: sha256((out / name).read_bytes()).hexdigest() for name in files}
    manifest = {
        "id": key, "title": title, "version": setting("MARKETING_VERSION"),
        "bundle": setting("PRODUCT_BUNDLE_IDENTIFIER"), "source": "Local Swift source",
        "engine": "Swift", "platforms": ["ios"], "targets": ["ios"],
        "icon": f"/builds/{key}/icon.png", "files": files, "hashes": hashes,
        "revision": sha256(json.dumps(hashes, sort_keys=True).encode()).hexdigest(),
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    dest = ROOT / "public/builds" / key
    dest.mkdir(parents=True, exist_ok=True)
    for name in [*files, "manifest.json"]:
        (out / name).replace(dest / name)
    print(f"Built {title} in {dest.relative_to(ROOT)}")


if __name__ == "__main__":
    mode, key, work = sys.argv[1:]
    repo, target, title = APPS[key]
    checkout = ROOT / ".work" / repo
    if mode == "prepare":
        stage(checkout, target, Path(work) / key)
    elif mode == "package":
        package(key, checkout, title, Path(work) / key)
    else:
        raise SystemExit("Expected prepare or package")
