"""Stage pinned Android sources or publish their Kotlin/Wasm browser distribution."""
import argparse
import json
from pathlib import Path
import re
import shutil
import sys
from tempfile import TemporaryDirectory

from source import BUILDS, CACHE, ROOT, checkout

sys.path.insert(0, str(ROOT / "android"))
from couch_source import prepare_couch

REVISIONS = {
    "thumb": "20a74ab242110db7e7b2490bda43c37664836ec1",
    "couch": "decbb4baa44bbaa015375285c21a78ed440fa526",
}


def prepare_thumb(repo, package, sources, resources):
    for name in [
        "domain/Genre", "domain/Mood", "domain/BacklogStatus", "domain/Platform",
        "ui/components/Common", "ui/components/Tiles", "ui/theme/Theme", "ui/navigation/AppState",
        "ui/onboarding/OnboardingScreen",
    ]:
        src = (package / name).with_suffix(".kt")
        shutil.copyfile(src, sources / src.name)
    # The paged GridScreen shares a source file with BrowseScreen and IdleBrowse.
    browse = (package / "ui/browse/BrowseScreen.kt").read_text()
    browse, separator, _ = browse.partition("/** Paged grid")
    if not separator:
        raise ValueError("Thumb Potato changed its BrowseScreen layout.")
    browse = "\n".join(line for line in browse.splitlines()
                       if not line.endswith((".domain.GameList", ".domain.GameFilter")))
    (sources / "BrowseScreen.kt").write_text(browse + "\n")
    (resources / "drawable").mkdir(parents=True, exist_ok=True)
    icon = repo / "android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png"
    shutil.copyfile(icon, resources / "drawable/mascot.png")


def manifest(app):
    revision = REVISIONS[app]
    return {
        "id": app, "title": f"{app.title()} Potato", "version": "1.0",
        "bundle": f"com.nearbycoder.{app}potato", "engine": "Compose", "targets": ["compose"],
        "platforms": ["android"],
        "source": f"https://github.com/nearbycoder/{app}-potato/tree/{revision}/android", "revision": revision,
    }


def publish(repo, app, product, output):
    identity = manifest(app)
    resource = "files/catalog.jsonl" if app == "couch" else "drawable/mascot.png"
    for path in ["app.js", "activity.js", "index.html", f"composeResources/sim.resources/{resource}"]:
        if not (product / path).is_file():
            raise RuntimeError(f"Build {app} first. Missing {product / path}")
    modules = set(re.findall(r"[0-9a-f]{20}\.wasm", (product / "app.js").read_text()))
    if len(modules) < 2 or not all((product / name).is_file() for name in modules):
        raise RuntimeError(f"Missing app or Skia Wasm in {product}")
    output.mkdir(parents=True, exist_ok=True)
    # Publish content-hashed dependencies before replacing the loader. Existing
    # pages keep running and the catalog never sees a partially written file.
    with TemporaryDirectory(dir=output) as tmp:
        staged = Path(tmp) / "web"
        shutil.copytree(product, staged, ignore=shutil.ignore_patterns("*.map"))
        html = staged / "index.html"
        html.write_text(html.read_text().replace("<title>Web Sim</title>", f"<title>{identity['title']}</title>"))
        if (repo / "LICENSE").is_file():
            shutil.copyfile(repo / "LICENSE", staged / "LICENSE")
        icon, info = Path(tmp) / "icon.png", Path(tmp) / "manifest.json"
        shutil.copyfile(repo / "android/app/src/main/ic_launcher-playstore.png", icon)
        info.write_text(json.dumps(identity, indent=2) + "\n")
        web = output / "web"
        for src in sorted(staged.rglob("*"), key=lambda p: p.name in ("app.js", "index.html")):
            if src.is_file():
                dest = web / src.relative_to(staged)
                dest.parent.mkdir(parents=True, exist_ok=True)
                src.replace(dest)
        for old in web.glob("*.wasm"):
            if re.fullmatch(r"[0-9a-f]{20}\.wasm", old.name) and old.name not in modules:
                old.unlink()
        icon.replace(output / icon.name)
        info.replace(output / info.name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", choices=REVISIONS, default="thumb")
    parser.add_argument("--publish", action="store_true", help="Install a built distribution in public/builds")
    parser.add_argument("--dev", action="store_true", help="Publish the development distribution")
    args = parser.parse_args()
    app = args.app
    repo = checkout(f"{app}-potato", REVISIONS[app], f"{app.upper()}_POTATO_SOURCE")
    prepared = CACHE / "compose" / app
    if args.publish:
        build = (ROOT / "android" if app == "thumb" else prepared) / "build"
        mode = "developmentExecutable" if args.dev else "productionExecutable"
        publish(repo, app, build / "dist/wasmJs" / mode, BUILDS / app)
        return

    package = repo / f"android/app/src/main/java/com/nearbycoder/{app}potato"
    sources = prepared / "src"
    resources = prepared / "composeResources"
    sources.mkdir(parents=True, exist_ok=True)
    for path in sources.glob("*.kt"):
        path.unlink()
    prepare = prepare_thumb if app == "thumb" else prepare_couch
    prepare(repo, package, sources, resources)
    print(repo / "android/gradlew")


if __name__ == "__main__":
    main()
