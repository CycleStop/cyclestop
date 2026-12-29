"""Canonical packDigest computation identical across directory and ZIP formats."""

from __future__ import annotations

import hashlib
import json
from typing import Any, Dict, Mapping


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def compute_pack_digest(manifest: Dict[str, Any], file_digests: Mapping[str, str]) -> str:
    """Compute canonical sha256 digest from normalized manifest + sorted file digests."""
    canonical_manifest = json.dumps(
        manifest,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    ).encode("utf-8")

    hasher = hashlib.sha256()
    hasher.update(b"cyclestop-asset-pack-v0.1\n")
    hasher.update(b"manifest:")
    hasher.update(hashlib.sha256(canonical_manifest).hexdigest().encode("ascii"))
    hasher.update(b"\n")
    for rel_path in sorted(file_digests.keys()):
        hasher.update(f"file:{rel_path}:{file_digests[rel_path]}\n".encode("utf-8"))
    return f"sha256:{hasher.hexdigest()}"
