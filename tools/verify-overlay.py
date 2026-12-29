"""Validate an optional distribution tree against a separately pinned digest.

Build tooling invokes this before loading any distribution modules. The digest
must come from the trusted build orchestrator, never from the mounted directory.
The only successful stdout value is the canonical directory (empty for vanilla).
"""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys

DIRECTORY = "CYCLESTOP_OFFICIAL_OVERLAY_DIR"
PIN = "CYCLESTOP_OFFICIAL_OVERLAY_SHA256"


def inventory(root: Path) -> dict[str, str]:
    if not root.is_absolute() or root.resolve(strict=True) != root or not root.is_dir():
        raise ValueError("Expected a canonical absolute directory without symlinks")
    entries = {}
    folded = set()
    for parent, dirs, files in root.walk(on_error=fail_walk):
        for name in sorted(dirs + files):
            path = parent / name
            key = path.relative_to(root).as_posix()
            info = path.lstat()
            if (key.casefold() in folded or "\\" in name or ":" in name or
                    any(ord(c) < 32 for c in name) or name.endswith((" ", "."))):
                raise ValueError("Invalid or ambiguous distribution path")
            folded.add(key.casefold())
            if stat.S_ISDIR(info.st_mode):
                continue
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError("Distribution entries must be regular files")
            with path.open("rb") as stream:
                entries[key] = hashlib.file_digest(stream, "sha256").hexdigest()
    if not entries:
        raise ValueError("Empty distribution")
    return entries


def fail_walk(error: OSError) -> None:
    raise error


def fingerprint(entries: dict[str, str]) -> str:
    data = json.dumps(entries, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(data).hexdigest()


def verified(env) -> str:
    if DIRECTORY not in env and PIN not in env and env.get("CYCLESTOP_PACK_MODE") != "official":
        return ""
    raw = env.get(DIRECTORY, "")
    pin = env.get(PIN, "")
    if not raw or not re.fullmatch("[a-f0-9]{64}", pin):
        raise ValueError("Distribution directory and independent SHA-256 pin are required")
    root = Path(raw)
    if fingerprint(inventory(root)) != pin:
        raise ValueError("Distribution contents differ from the trusted manifest")
    return str(root)


if __name__ == "__main__":
    try:
        print(verified(os.environ))
    except (ValueError, OSError) as error:
        sys.exit(str(error))
