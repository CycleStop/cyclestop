"""Check exported Cargo inventory offline, independently of the feature resolver."""

import json
from pathlib import Path
import re
import sys
import tomllib

LOCKS = ("native/Cargo.lock", "tools/rigsim/Cargo.lock")


def check_inventory(root: Path, components: list[dict], notices: str) -> list[str]:
    expected = {}
    errors = []
    for rel in LOCKS:
        with (root / rel).open("rb") as stream:
            packages = tomllib.load(stream)["package"]
        for pkg in packages:
            if "source" not in pkg:
                continue
            key = f"{pkg['name']}@{pkg['version']}"
            checksum = pkg.get("checksum", "")
            if not re.fullmatch(r"[0-9a-f]{64}", checksum):
                errors.append(f"{key}: missing or invalid locked checksum")
            entry = (pkg["source"], checksum)
            if expected.setdefault(key, entry) != entry:
                errors.append(f"{key}: conflicting lock entries")
    if not expected:
        errors.append("No external Cargo packages found in workspace locks")

    seen = set()
    for item in components:
        purl = item.get("purl", "")
        if not purl.startswith("pkg:cargo/"):
            continue
        key = f"{item['name']}@{item['version']}"
        if purl != "pkg:cargo/" + key or key not in expected or key in seen:
            errors.append(f"{key}: duplicate, extra or inconsistent Cargo component")
            continue
        seen.add(key)
        hashes = [h["content"] for h in item.get("hashes", []) if h["alg"] == "SHA-256"]
        if hashes != [expected[key][1]]:
            errors.append(f"{key}: SBOM checksum mismatch")
    for key in sorted(expected.keys() - seen):
        errors.append(f"{key}: absent from SBOM")
    listed = set(re.findall(r"(?m)^- ([A-Za-z0-9_-]+@[^\s]+) \[", notices))
    for key in sorted(expected.keys() - listed):
        errors.append(f"{key}: absent from third-party notices")
    return errors


if __name__ == "__main__":
    root = Path(sys.argv[1])
    bom = json.loads((root / "sbom-public.cdx.json").read_text(encoding="utf-8"))
    notices = (root / "THIRD_PARTY_NOTICES.generated.txt").read_text(encoding="utf-8")
    problems = check_inventory(root, bom["components"], notices)
    for problem in problems:
        print(problem, file=sys.stderr)
    sys.exit(1 if problems else 0)
