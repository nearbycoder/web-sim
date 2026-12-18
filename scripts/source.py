"""Materialize only the requested, pinned upstream sources in the local cache."""
import os
from pathlib import Path
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / ".work"
BUILDS = ROOT / "public" / "builds"


def checkout(repo, revision, env):
    if env in os.environ:
        return Path(os.environ[env]).expanduser().resolve(strict=True)
    folder = CACHE / repo
    CACHE.mkdir(parents=True, exist_ok=True)
    git = ["git"]
    if shutil.which("gh"):
        git += ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"]
    if not folder.exists():
        subprocess.run(git + ["init", "-q", str(folder)], check=True)
    local = git + ["-C", str(folder)]
    if subprocess.run(local + ["rev-parse", "--verify", "--quiet", "HEAD"], stdout=subprocess.DEVNULL).returncode:
        url = f"https://github.com/nearbycoder/{repo}.git"
        subprocess.run(local + ["fetch", "--depth", "1", url, revision], check=True)
        subprocess.run(local + ["checkout", "--detach", revision], check=True)
    if subprocess.check_output(local + ["rev-parse", "HEAD"], text=True).strip() != revision:
        raise RuntimeError(f"{folder} is at another revision. Set {env} to explicitly use that checkout.")
    return folder
