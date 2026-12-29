"""Authoritative SPDX license expression & engineApi SemVer range validation (stdlib only)."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import FrozenSet, Optional, Tuple

# Curated SPDX 3.x standard license identifiers (open-source, Creative Commons, media/assets, public domain)
SPDX_KNOWN_LICENSES: FrozenSet[str] = frozenset(
    {
        "0BSD",
        "AGPL-3.0-only",
        "AGPL-3.0-or-later",
        "Apache-2.0",
        "Artistic-2.0",
        "BSD-2-Clause",
        "BSD-3-Clause",
        "BSL-1.0",
        "CC-BY-3.0",
        "CC-BY-4.0",
        "CC-BY-NC-3.0",
        "CC-BY-NC-4.0",
        "CC-BY-NC-ND-3.0",
        "CC-BY-NC-ND-4.0",
        "CC-BY-NC-SA-3.0",
        "CC-BY-NC-SA-4.0",
        "CC-BY-ND-3.0",
        "CC-BY-ND-4.0",
        "CC-BY-SA-3.0",
        "CC-BY-SA-4.0",
        "CC0-1.0",
        "CDDL-1.0",
        "CDDL-1.1",
        "EPL-1.0",
        "EPL-2.0",
        "EUPL-1.2",
        "GPL-2.0-only",
        "GPL-2.0-or-later",
        "GPL-3.0-only",
        "GPL-3.0-or-later",
        "ISC",
        "LGPL-2.1-only",
        "LGPL-2.1-or-later",
        "LGPL-3.0-only",
        "LGPL-3.0-or-later",
        "MIT",
        "MIT-0",
        "MPL-2.0",
        "MS-PL",
        "NCSA",
        "OFL-1.1",
        "PostgreSQL",
        "PSF-2.0",
        "Python-2.0",
        "Unlicense",
        "WTFPL",
        "Zlib",
    }
)

SPDX_KNOWN_EXCEPTIONS: FrozenSet[str] = frozenset(
    {
        "Classpath-exception-2.0",
        "Font-exception-2.0",
        "GCC-exception-3.1",
        "LLVM-exception",
    }
)

_LICENSE_REF_RE = re.compile(r"^LicenseRef-[A-Za-z0-9][A-Za-z0-9.-]{0,62}$")
_ENGINE_API_RE = re.compile(
    r"^>=(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\s+<(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$"
)


@dataclass(frozen=True)
class SpdxCheckResult:
    valid: bool
    uses_license_ref: bool
    reason: Optional[str] = None


def validate_spdx_expression(expr: str) -> SpdxCheckResult:
    """Validate an SPDX license expression against known SPDX IDs + LicenseRef-* custom IDs."""
    if not isinstance(expr, str) or not expr.strip():
        return SpdxCheckResult(False, False, "License expression must be a non-empty string")
    if expr != expr.strip():
        return SpdxCheckResult(False, False, "License expression must not have leading or trailing whitespace")

    tokens = expr.split()
    if not tokens:
        return SpdxCheckResult(False, False, "Empty license expression")

    uses_ref = False
    idx = 0
    expect_operand = True

    while idx < len(tokens):
        tok = tokens[idx]
        if expect_operand:
            if tok in ("OR", "AND", "WITH"):
                return SpdxCheckResult(False, uses_ref, f"Unexpected operator {tok!r} in SPDX expression")
            if tok in SPDX_KNOWN_LICENSES:
                pass
            elif _LICENSE_REF_RE.match(tok):
                uses_ref = True
            else:
                return SpdxCheckResult(
                    False,
                    uses_ref,
                    f"Unrecognized SPDX license identifier {tok!r}; use a standard SPDX ID or LicenseRef-<name> with bundled license text",
                )
            idx += 1
            if idx < len(tokens) and tokens[idx] == "WITH":
                idx += 1
                if idx >= len(tokens):
                    return SpdxCheckResult(False, uses_ref, "Dangling 'WITH' operator in SPDX expression")
                exc = tokens[idx]
                if exc not in SPDX_KNOWN_EXCEPTIONS:
                    return SpdxCheckResult(False, uses_ref, f"Unrecognized SPDX exception {exc!r}")
                idx += 1
            expect_operand = False
        else:
            if tok not in ("OR", "AND"):
                return SpdxCheckResult(False, uses_ref, f"Expected 'OR' or 'AND' between SPDX licenses, got {tok!r}")
            idx += 1
            expect_operand = True

    if expect_operand:
        return SpdxCheckResult(False, uses_ref, "SPDX expression cannot end with an operator")

    return SpdxCheckResult(True, uses_ref, None)


def parse_engine_api_range(expr: str) -> Optional[Tuple[Tuple[int, int, int], Tuple[int, int, int]]]:
    """Parse '>=X.Y.Z <A.B.C' into ((X,Y,Z), (A,B,C)) or None if malformed."""
    if not isinstance(expr, str):
        return None
    m = _ENGINE_API_RE.match(expr)
    if not m:
        return None
    low = (int(m.group(1)), int(m.group(2)), int(m.group(3)))
    high = (int(m.group(4)), int(m.group(5)), int(m.group(6)))
    return low, high
