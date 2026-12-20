"""Replay selected local app fixtures with read-only Node permissions and no live services."""
import argparse
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from source import CACHE, ROOT


def fixture(argument):
    path = Path(argument).expanduser().resolve()
    if not path.is_file() or "*" in str(path):
        raise argparse.ArgumentTypeError(f"expected a single local file: {path}")
    return path


def replay(name, files, *, pattern=None, extra=()):
    test = f"tests/{name}.test.mjs"
    reads = ["package.json", "node_modules", "runtime", "web", test, *extra, *files.values()]
    cmd = ["node", "--permission", *(f"--allow-fs-read={p}" for p in reads)]
    if pattern:
        cmd.append(f"--test-name-pattern={pattern}")
    # Do not inherit unrelated fixture paths, NODE_OPTIONS or account settings.
    env = {"PATH": os.environ["PATH"], **{key: str(path) for key, path in files.items()}}
    print(f"Running {test}", flush=True)
    subprocess.run([*cmd, test], cwd=ROOT, env=env, check=True, timeout=240)


def okhttp_probe(folder):
    sdk = Path(os.getenv("ANDROID_HOME") or os.getenv("ANDROID_SDK_ROOT") or CACHE / "android-sdk")
    tools = sdk.resolve() / "build-tools/35.0.0"
    jar = sdk.resolve() / "platforms/android-35/android.jar"
    home = Path(os.getenv("JAVA_HOME") or CACHE / "jdk").resolve()
    env = {"PATH": os.environ["PATH"]}
    if (home / "bin/javac").is_file():
        env.update(JAVA_HOME=str(home), PATH=str(home / "bin") + os.pathsep + env["PATH"])
    boot = os.pathsep.join([str(tools / "core-lambda-stubs.jar"), str(jar)])
    subprocess.run(["javac", "-encoding", "UTF-8", "-Xlint:-options", "-g:none", "-source", "8",
                    "-target", "8", "-bootclasspath", boot, "-d", folder, "tests/dex-okhttp/Probe.java"],
                   cwd=ROOT, env=env, check=True, timeout=60)
    # The rest of Probe.java only supplies compile-time declarations. Resolve
    # every OkHttp implementation from the actual APK when the test runs.
    classes = sorted((folder / "okhttp3").glob("Probe*.class"))
    subprocess.run([tools / "d8", "--release", "--min-api", "28", "--lib", jar,
                    "--classpath", folder, "--output", folder, *classes],
                   cwd=ROOT, env=env, check=True, timeout=60)
    return folder / "classes.dex"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--thumb", type=fixture, metavar="APK", help="pinned Thumb Potato debug build")
    parser.add_argument("--couch", type=fixture, metavar="APK", help="pinned Couch Potato debug build")
    parser.add_argument("--catalog", type=fixture, metavar="JSON", help="replay the full PS5 catalog with --thumb")
    parser.add_argument("--okhttp", action="store_true", help="compile the SDK probe against --thumb's OkHttp library")
    parser.add_argument("--cosmos-apk", type=fixture, metavar="APK", help="restore the local Cosmos demo")
    parser.add_argument("--slip", type=fixture, metavar="APK", help="exercise Slip tabs, drafts, file selection and settings offline")
    parser.add_argument("--auth-ipa", type=fixture, metavar="IPA", help="replay the offline sign-in callback fixture")
    args = parser.parse_args()
    if (args.catalog or args.okhttp) and not args.thumb:
        parser.error("--catalog and --okhttp each require --thumb")
    if not any(vars(args).values()):
        parser.error("choose at least one local build")
    apps = {}
    if args.thumb:
        apps["WEB_SIM_TEST_THUMB_APK"] = args.thumb
    if args.couch:
        apps["WEB_SIM_TEST_COUCH_APK"] = args.couch
    try:
        if args.auth_ipa:
            replay("transport-auth", {"WEB_SIM_AUTH_IPA": args.auth_ipa},
                   pattern="an unmodified IPA", extra=("public/ios.wasm", "scripts/build-uikit.mjs"))
        if args.cosmos_apk:
            replay("dex-cosmos-apk", {"WEB_SIM_TEST_COSMOS_APK": args.cosmos_apk})
        if args.slip:
            replay("dex-slip-apk", {"WEB_SIM_TEST_SLIP_APK": args.slip})
        if apps:
            replay("dex-ime-apk", apps)
            replay("dex-okhttp-apk", apps)
            replay("dex-library-apk", apps)
        if args.catalog:
            replay("dex-catalog-apk", {"WEB_SIM_TEST_THUMB_APK": args.thumb,
                                       "WEB_SIM_TEST_PS5_CATALOG": args.catalog})
        if args.okhttp:
            with TemporaryDirectory() as tmp:
                replay("dex-okhttp", {"WEB_SIM_TEST_THUMB_APK": args.thumb,
                                       "WEB_SIM_TEST_OKHTTP_DEX": okhttp_probe(Path(tmp).resolve())})
    except (OSError, subprocess.SubprocessError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
