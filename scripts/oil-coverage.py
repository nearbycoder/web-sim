"""Reproducible inventory of human-written simulator source, not a performance metric."""
import argparse
import collections
import json
import os
from pathlib import Path
import subprocess

os.chdir(Path(__file__).resolve().parent.parent)
args = argparse.ArgumentParser(description=__doc__)
args.add_argument("--revision", help="Compare a prior commit instead of the working tree")
args.add_argument("--json", action="store_true")
args.add_argument("--files", action="store_true", help="List remaining JS and TS files by size")
opts = args.parse_args()


def git(*args):
    return subprocess.check_output(["git", *args]).decode()


def scope(path):
    if path.startswith("oil/") and path.endswith(".oil"):
        return "Oil"
    if path.startswith("runtime/wasm/"):
        return None  # generated Wasm bindings
    if path.startswith(("web/", "runtime/", "agent/")) or path == "android/src/wasmJsMain/resources/activity.js":
        return {".js": "JavaScript", ".mjs": "JavaScript", ".ts": "TypeScript"}.get(Path(path).suffix)
    if path.startswith(("android/src/wasmJsMain/kotlin/api/", "ios/SwiftUI/")):
        return {".swift": "Swift", ".kt": "Kotlin"}.get(Path(path).suffix)
    return None


def guest_adapter(path):
    return ((path.startswith("ios/LiliPad/") and path.endswith(".swift"))
            or (path.startswith(("android/src/wasmJsMain/kotlin/thumb/",
                                 "android/src/wasmJsMain/kotlin/couch/")) and path.endswith(".kt")))


revision = git("rev-parse", "--verify", opts.revision + "^{commit}").strip() if opts.revision else None
paths = git("ls-tree", "-rz", "--name-only", revision) if revision else git("ls-files", "-coz", "--exclude-standard")
lines = collections.Counter()
files = {}
guests = collections.Counter()
for path in sorted(set(paths.split("\0"))):
    language = scope(path)
    if not (language or guest_adapter(path)) or (not revision and not Path(path).is_file()):
        continue
    source = git("show", revision + ":" + path) if revision else Path(path).read_text()
    count = sum(1 for line in source.splitlines() if line.strip() and not line.lstrip().startswith("//"))
    if guest_adapter(path):
        guests["Swift" if path.endswith(".swift") else "Kotlin"] += count
        continue
    lines[language] += count
    if language in ("JavaScript", "TypeScript"):
        files[path] = count

core = lines["Oil"] + lines["JavaScript"] + lines["TypeScript"]
total = sum(lines.values())
ratio = lambda n: round(100 * lines["Oil"] / n, 2) if n else 0
remaining = dict(sorted(files.items(), key=lambda entry: -entry[1]))
if opts.json:
    print(json.dumps(dict(lines=lines, core=core, total=total, coreOilPercent=ratio(core),
                          totalOilPercent=ratio(total), exampleAdapters=guests,
                          files=remaining if opts.files else None)))
else:
    print("Source lines excluding blanks and // comment lines")
    for name, count in lines.most_common():
        print(f"{name:<16} {count:>7,}")
    print(f"Oil share of core runtime, UI and agent code: {ratio(core):.2f}% of {core:,}")
    print(f"Including guest SDK adapters (Swift and Kotlin): {ratio(total):.2f}% of {total:,}")
    if guests:
        print("Excluded app-specific adapters:", ", ".join(f"{lang} {k:,}" for lang, k in guests.most_common()))
    if opts.files:
        for path, count in remaining.items():
            print(f"{count:>6}  {path}")

