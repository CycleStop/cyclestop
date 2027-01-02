"""CycleStop Open Asset Pack v0.1 / v0.2 validator CLI (Apache-2.0)."""

from __future__ import annotations

from typing import Dict, Tuple

__all__ = [
    "VALIDATOR_VERSION",
    "POLICY_VERSION",
    "SPEC_VERSION_PREFIX",
    "SUPPORTED_SPEC_MAX_PATCH",
    "SUPPORTED_SPEC_SERIES",
]

VALIDATOR_VERSION = "0.2.0"
POLICY_VERSION = "2026-12-31.v0.2"
SPEC_VERSION_PREFIX = "0.1."
SUPPORTED_SPEC_MAX_PATCH = 0
# Mapping of (major, minor) -> max supported patch
SUPPORTED_SPEC_SERIES: Dict[Tuple[int, int], int] = {
    (0, 1): 0,
    (0, 2): 0,
}
