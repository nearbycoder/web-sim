"""Cache pinned GitHub IPA releases and optionally run their offline guest tests."""
import argparse
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.request import urlopen
from zipfile import ZipFile

from source import CACHE, ROOT

# Newest first. Each entry pins version, byte count, IPA SHA-256 and executable SHA-256.
RELEASES = {
    "dabble": ("Dabble-iOS-unsigned.ipa", [
        ("1.2.0", 2_317_429,
         "c41f52033c3d7f57bee51c56547eb17e50a8fd2e79607c4be22fd0c7d7428c14",
         "6382a27008601f186a0629ba5216d686f710c501d289802328b0916b2681c7dd"),
        ("1.1.0", 2_209_673,
         "4f5b0cfbe8e9a09372fad588d6da615788a9e6f5cd7f844fde40283e3fa91336",
         "75d11f00b00725d006a3e05ecccf0f9e8c2ad8c000a30f8f47cf10d8cf95bbca"),
        ("1.0.0", 2_128_391,
         "24ec23a27cd2a0303cebbb768500e958463062b67c2c2ab079aa4435caf51b29",
         "6a64ef71eea50a1b875932ab59930deb5b1b34c3bcfd0083a9aa2be3a7a19978"),
    ]),
    "axolotl": ("Axolotl-iOS.ipa", [
        ("1.3.0", 3_105_179,
         "ce71d529d7367b8a91c6059899f74544af24c6884bec068a08deebc8c9c302aa",
         "14935f3238e391111aaa67da1ea827cfda1e2d642184148527ec1c0c5481ab15"),
        ("1.2.0", 2_956_165,
         "b9d5283cbfb2e4d2df9892ae1a6c35eee21af794c895352ae6cba35a8425e39c",
         "14fb977b74887194251231a8d5ed85105e6eea3f0c56f456bf76c3b41a2e2b6e"),
        ("1.1.0", 2_919_932,
         "47f252f337034d224e68b7d0abaa34141e2c7d30d45c72abc53de1cba2240069",
         "d92923f3f0c27ec8749f698970f364ff46c15b8b45063f6efd627ad29e117a31"),
        ("1.0.0", 1_819_949,
         "d0f58f467d93fc48cd6db525a785df1868171b4c8d58cb37930936f94ff35abf",
         "4e200198a0f92e2e046820954033778c7c0cec982f84b62aa91a2e982c49587f"),
    ]),
}


def releases(args):
    for app, (asset, builds) in RELEASES.items():
        if args.app and args.app != app:
            continue
        for index, (version, size, archive, executable) in enumerate(builds):
            if (args.latest and index) or (args.version is not None and args.version != version):
                continue
            # Other real-IPA tests already look up the latest builds by asset name.
            filename = f"{app}-v{version}.ipa" if index else asset
            yield dict(app=app, version=version, size=size, sha256=archive, executable=executable,
                       path=str(args.cache / filename),
                       url=f"https://github.com/nearbycoder/{app}/releases/download/v{version}/{asset}")


def verify(data, release):
    if len(data) != release["size"]:
        raise ValueError(f"expected {release['size']} IPA bytes, read {len(data)}")
    if sha256(data).hexdigest() != release["sha256"]:
        raise ValueError("IPA SHA-256 mismatch")
    name = release["app"].capitalize()
    with ZipFile(BytesIO(data)) as archive:
        binary = archive.read(f"Payload/{name}.app/{name}")
    if sha256(binary).hexdigest() != release["executable"]:
        raise ValueError("executable SHA-256 mismatch")


def prepare(release, offline):
    path = Path(release["path"])
    limit = release["size"] + 1
    if path.exists():
        with path.open("rb") as source:
            verify(source.read(limit), release)
        return
    if offline:
        raise ValueError("IPA missing from offline cache")
    with urlopen(release["url"], timeout=60) as source:
        if not source.url.startswith("https://"):
            raise ValueError("expected an HTTPS release asset")
        data = source.read(limit)
    verify(data, release)
    path.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=path.parent) as tmp:
        pending = Path(tmp) / path.name
        pending.write_bytes(data)
        pending.replace(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", nargs="?", choices=RELEASES, help="default: both apps")
    versions = parser.add_mutually_exclusive_group()
    versions.add_argument("--latest", action="store_true", help="only the newest pinned release per app")
    versions.add_argument("--version", help="one pinned version for the selected app, e.g. 1.1.0")
    parser.add_argument("--cache", type=Path, default=CACHE / "github-ipas")
    parser.add_argument("--offline", action="store_true", help="fail on missing files without downloading")
    actions = parser.add_mutually_exclusive_group()
    actions.add_argument("--list", action="store_true", help="print the selected pins as JSON and exit")
    actions.add_argument("--test", action="store_true", help="run every selected release in a fresh guest")
    args = parser.parse_args()
    if args.version is not None and not args.app:
        parser.error("--version requires an app")
    args.cache = args.cache.expanduser().resolve()
    selected = list(releases(args))
    if not selected:
        parser.error("no matching pinned version")
    if args.list:
        print(json.dumps(selected, indent=2))
        return
    for release in selected:
        try:
            prepare(release, args.offline)
        except (OSError, ValueError) as error:
            sys.exit(f"{release['path']}: {error}")
        print("Verified", release["app"], release["version"], release["path"], flush=True)
    if args.test:
        # Read only the runtime, dependencies, Wasm, test and selected fixtures.
        test = "tests/ios-github-releases.test.mjs"
        reads = ["package.json", "node_modules", "runtime", "public/ios.wasm", "public/lzfse.wasm", test]
        reads.extend(item["path"] for item in selected)
        cmd = ["node", "--permission", *(f"--allow-fs-read={p}" for p in reads), test]
        env = dict(os.environ, WEB_SIM_IOS_RELEASE_PLAN=json.dumps(selected))
        sys.exit(subprocess.run(cmd, cwd=ROOT, env=env).returncode)


if __name__ == "__main__":
    main()
