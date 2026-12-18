"""Choose Android source sets for the browser build without changing the checkout."""
import json
import shutil
import sys

from source import BUILDS, CACHE, ROOT, checkout

REVISION = "20a74ab242110db7e7b2490bda43c37664836ec1"
repo = checkout("thumb-potato", REVISION, "THUMB_POTATO_SOURCE")
main = repo / "android/app/src/main"
package = main / "java/com/nearbycoder/thumbpotato"
sources = CACHE / "compose/src"
out = BUILDS / "thumb"
resources = ROOT / "android/src/wasmJsMain/composeResources/drawable"

if "--publish" in sys.argv:
    product = ROOT / "android/build/dist/wasmJs/productionExecutable"
    if "--dev" in sys.argv:
        product = ROOT / "android/build/dist/wasmJs/developmentExecutable"
    if not (product / "app.js").is_file():
        raise RuntimeError("Build the browser distribution first.")
    (out / "web").mkdir(parents=True, exist_ok=True)
    shutil.copytree(product, out / "web", dirs_exist_ok=True, ignore=shutil.ignore_patterns("*.map"))
    shutil.copyfile(main / "ic_launcher-playstore.png", out / "icon.png")
    (out / "manifest.json").write_text(json.dumps({
        "id": "thumb", "title": "Thumb Potato", "version": "1.0",
        "bundle": "com.nearbycoder.thumbpotato", "engine": "Compose", "targets": ["compose"],
        "source": f"https://github.com/nearbycoder/thumb-potato/tree/{REVISION}/android", "revision": REVISION,
    }, indent=2) + "\n")
    sys.exit(0)

sources.mkdir(parents=True, exist_ok=True)
resources.mkdir(parents=True, exist_ok=True)
for path in sources.glob("*.kt"):
    path.unlink()
for name in [
    "domain/Genre", "domain/Mood", "domain/BacklogStatus", "domain/Platform",
    "ui/components/Common", "ui/components/Tiles", "ui/theme/Theme", "ui/navigation/AppState",
    "ui/onboarding/OnboardingScreen",
]:
    src = (package / name).with_suffix(".kt")
    shutil.copyfile(src, sources / src.name)
# BrowseScreen and IdleBrowse share their source file with a paged, network-only
# GridScreen. Compile the first two functions, using a browser-backed view model.
browse = (package / "ui/browse/BrowseScreen.kt").read_text()
browse, separator, _ = browse.partition("/** Paged grid")
assert separator
browse = "\n".join(line for line in browse.splitlines()
                   if not line.endswith((".domain.GameList", ".domain.GameFilter")))
(sources / "BrowseScreen.kt").write_text(browse + "\n")
shutil.copyfile(main / "res/mipmap-xxxhdpi/ic_launcher_foreground.png", resources / "mascot.png")
print(repo / "android/gradlew")
