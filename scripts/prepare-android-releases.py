"""Prepare untouched Android releases or build the original pinned Gradle projects."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.request import urlopen
from zipfile import BadZipFile, ZipFile

from source import CACHE, ROOT

# Same Potato revisions as prepare-compose.py. Build Dex from one pinned
# source tree for both the optimized release and the opt-in debug replay.
DEX_SOURCE = ("383caf463e595e84922c1356a2ffacbd3cfa05ae",
              "60e52bcf76f778fdced83f0a07081e71dae55e40a021feed138f662f8f460174")
PROJECTS = {
    "thumb": ("thumb-potato", "debug", "20a74ab242110db7e7b2490bda43c37664836ec1",
              "f43235e5b0976e17a97054c034051e2e817b41b0d900d68e2d49f9884155f4a8"),
    "couch": ("couch-potato", "debug", "decbb4baa44bbaa015375285c21a78ed440fa526",
              "0d7aa7b4b3415194bc222e57a075174a1291097ec168a75bc95c976547871f2f"),
    "dex": ("dex", "release", *DEX_SOURCE),
    "dex-debug": ("dex", "debug", *DEX_SOURCE),
}
RELEASES = {
    "midnight-scratch": ("v1.0.0", "MidnightScratch-Android.apk", 33_941_523,
                         "4c14927c178f5a0327d9079085be4e9a29bb13f16aef7c0f6c2eda0038a49439"),
    "one-billion-tokens": ("v0.1.0", "OneBillionTokens-Android.apk", 74_362_574,
                           "5eafe30dea96fcacba2f528f6ebaff8adda219895aa7849e5084294a290201a1"),
}


def pin(app, cache):
    if app in PROJECTS:
        repo, variant, revision, tree = PROJECTS[app]
        suffix = "release-unsigned" if variant == "release" else variant
        return dict(app=app, repo=repo, variant=variant, revision=revision, tree=tree,
                    url=f"https://codeload.github.com/nearbycoder/{repo}/zip/{revision}",
                    path=str(cache / f"{repo}-{revision[:12]}-{suffix}.apk"))
    tag, name, size, checksum = RELEASES[app]
    return dict(app=app, repo=app, tag=tag, size=size, sha256=checksum,
                url=f"https://github.com/nearbycoder/{app}/releases/download/{tag}/{name}",
                path=str(cache / name))


def download(url, path, limit):
    with urlopen(url, timeout=90) as source, path.open("xb") as out:
        if not source.url.startswith("https://"):
            raise ValueError("expected HTTPS download")
        while chunk := source.read(1024 * 1024):
            if out.tell() + len(chunk) > limit:
                raise ValueError("download exceeds size limit")
            out.write(chunk)


def project_files(item, path):
    dex = item["repo"] == "dex"
    prefix = f"{item['repo']}-{item['revision']}/" + ("apps/" if dex else "")
    files = {}
    total = 0
    with ZipFile(path) as archive:
        for entry in archive.infolist():
            if entry.is_dir() or not entry.filename.startswith(prefix):
                continue
            name = entry.filename[len(prefix):]
            # Dex uses shared project assets in syncWebAssets and core/openui.
            if not name.startswith("android/") and not (dex and (
                    name.startswith("web/public/models/") or name == "web/src/shared/openui-spec.json")):
                continue
            total += entry.file_size
            if (total > 8 << 20 or len(files) >= 500 or name in files or "\\" in name or
                    any(part in ("", ".", "..") for part in name.split("/"))):
                raise ValueError("unexpected Android source entry")
            files[name] = archive.read(entry)
    tree = sha256()
    for name in sorted(files):
        tree.update(name.encode() + b"\0" + sha256(files[name]).digest())
    if tree.hexdigest() != item["tree"]:
        raise ValueError("Android project SHA-256 mismatch")
    return files


def build_project(item, scratch, cache):
    source = cache / f"{item['repo']}-{item['revision'][:12]}.zip"
    archive = source if source.exists() else scratch / "source.zip"
    if archive != source:
        download(item["url"], archive, 64 << 20)
    files = project_files(item, archive)
    if archive != source:
        archive.rename(source)
    project = scratch / "android"
    for name, content in files.items():
        dest = scratch / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(content)
    # Share only the test SDK and dependency cache across runs. Gradle
    # creates its own disposable debug key in a fresh Android user home.
    home = scratch / "home"
    home.mkdir()
    sdk = cache / "sdk"
    license_path = Path("licenses/android-sdk-license")
    if not (sdk / license_path).is_file():
        installed = Path(os.getenv("ANDROID_HOME") or os.getenv("ANDROID_SDK_ROOT") or CACHE / "android-sdk")
        if not (installed / license_path).is_file():
            raise ValueError("set ANDROID_HOME to an Android SDK with the accepted SDK license")
        (sdk / "licenses").mkdir(parents=True, exist_ok=True)
        shutil.copyfile(installed / license_path, sdk / license_path)
    env = dict(PATH=os.environ["PATH"], HOME=str(home), LANG="C.UTF-8",
               JAVA_TOOL_OPTIONS=f'-Duser.home="{home}"', GRADLE_USER_HOME=str(cache / "gradle"),
               ANDROID_USER_HOME=str(home / ".android"), ANDROID_HOME=str(sdk))
    java = Path(os.getenv("JAVA_HOME") or CACHE / "jdk")
    if (java / "bin/java").is_file():
        env["JAVA_HOME"] = str(java.resolve())
    variant = item["variant"]
    subprocess.run(["sh", "gradlew", "--no-daemon", "--max-workers=3", "--console=plain",
                    "-Pkotlin.compiler.execution.strategy=in-process", ":app:assemble" + variant.title()],
                   cwd=project, env=env, timeout=900, check=True)
    filename = "app-release-unsigned.apk" if variant == "release" else "app-debug.apk"
    return project / "app/build/outputs/apk" / variant / filename


def checksum(path, item):
    size = path.stat().st_size
    if not 0 < size <= 128 << 20 or size != item.get("size", size):
        raise ValueError(f"unexpected APK length ({size} bytes)")
    digest = sha256()
    with path.open("rb") as source:
        while chunk := source.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def prepare(item, args):
    path = Path(item["path"])
    receipt = path.with_suffix(".sha256")
    project = item["app"] in PROJECTS
    if path.exists():
        expected = receipt.read_text().strip() if project else item["sha256"]
        actual = checksum(path, item)
        if actual != expected:
            raise ValueError("APK SHA-256 mismatch")
    else:
        if args.offline:
            raise ValueError("APK missing from offline cache")
        if project and not args.build:
            raise ValueError("no published APK for this project, use --build to compile it")
        path.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=path.parent) as tmp:
            if project:
                apk = build_project(item, Path(tmp), path.parent)
            else:
                apk = Path(tmp) / path.name
                download(item["url"], apk, item["size"])
            actual = checksum(apk, item)
            if project:
                receipt.write_text(actual + "\n")
            elif actual != item["sha256"]:
                raise ValueError("APK SHA-256 mismatch")
            apk.rename(path)
    item["sha256"] = actual
    print("Verified", path, actual, flush=True)


def run_test(item, require_ui):
    # R8 can emit different DEX metadata on a fresh build. Compare the
    # worker's exact bytes to an independent ZIP reader for this APK.
    code = sha256()
    with ZipFile(item["path"]) as archive:
        total = 0
        for index in range(1, 33):
            name = "classes.dex" if index == 1 else f"classes{index}.dex"
            if name not in archive.namelist():
                break
            info = archive.getinfo(name)
            total += info.file_size
            if info.file_size > 64 << 20 or total > 128 << 20:
                raise ValueError("oversized DEX input")
            with archive.open(info) as source:
                while chunk := source.read(1024 * 1024):
                    code.update(chunk)
    item["orderedDexSha256"] = code.hexdigest()
    test = "tests/android-github-releases.test.mjs"
    reads = ["package.json", "node_modules", "runtime", "web", test, item["path"]]
    cmd = ["node", "--permission", *(f"--allow-fs-read={p}" for p in reads), test]
    env = dict(PATH=os.environ["PATH"], WEB_SIM_ANDROID_RELEASE=json.dumps(item),
               WEB_SIM_ANDROID_REQUIRE_UI="1" if require_ui else "0")
    result = subprocess.run(cmd, cwd=ROOT, env=env, timeout=75)
    if result.returncode:
        raise ValueError(f"diagnostic process exited with {result.returncode}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    names = [*PROJECTS, *RELEASES]
    defaults = [app for app in names if app != "dex-debug"]
    parser.add_argument("apps", nargs="*", help="default: " + " ".join(defaults) + ". Optional: dex-debug")
    parser.add_argument("--cache", type=Path, default=CACHE / "next/android-matrix")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--build", action="store_true", help="allow building missing source APKs")
    mode.add_argument("--offline", action="store_true", help="require cached APKs, never download or build")
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--list", action="store_true", help="print source and release pins without downloading")
    action.add_argument("--test", action="store_true", help="run offline import, launcher and interaction checks")
    action.add_argument("--require-ui", action="store_true", help="also fail if a Unity APK reaches an unsupported call")
    args = parser.parse_args()
    if any(app not in names for app in args.apps):
        parser.error("choose from " + ", ".join(names))
    apps = args.apps or (names if args.list else defaults)
    selected = [pin(app, args.cache.expanduser().resolve()) for app in dict.fromkeys(apps)]
    if args.list:
        print(json.dumps(selected, indent=2))
        return
    failures = 0
    for item in selected:
        try:
            prepare(item, args)
            if args.test or args.require_ui:
                run_test(item, args.require_ui)
        except (OSError, ValueError, BadZipFile, subprocess.SubprocessError) as error:
            failures += 1
            print(f"{item['path']}: {error}", file=sys.stderr)
    if failures:
        sys.exit(1)


if __name__ == "__main__":
    main()
