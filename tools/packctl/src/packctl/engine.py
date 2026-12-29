"""Validation pipeline orchestrator for packctl."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, Optional, Tuple

from .container import load_pack_container
from .evidence import verify_official_evidence
from .report import ValidationContext
from .validators.common import validate_common
from .validators.hud import validate_hud
from .validators.rider import validate_rider
from .validators.scene import validate_scene
from .validators.skin import validate_skin


def validate_pack(
    pack_path: Path,
    *,
    profile: str = "community",
    evidence_path: Optional[Path] = None,
    trust_ledger_path: Optional[Path] = None,
    spec_dir: Optional[Path] = None,
) -> Tuple[int, Dict[str, Any]]:
    """Run full asset pack validation and return (exit_code, report_dict)."""
    if profile not in ("community", "official"):
        raise ValueError(f"Unsupported profile: {profile!r}")

    ctx = ValidationContext(profile=profile)
    container = load_pack_container(pack_path, ctx)
    if container is None:
        report = ctx.to_report_dict()
        return report["exitCode"], report

    common = validate_common(container, spec_dir, ctx)
    if common is not None:
        pack_type = common.manifest.get("type")
        if pack_type == "scene":
            validate_scene(common, spec_dir, ctx)
        elif pack_type == "rider":
            validate_rider(common, spec_dir, ctx)
        elif pack_type == "skin":
            validate_skin(common, spec_dir, ctx)
        elif pack_type == "hud":
            validate_hud(common, spec_dir, ctx)

        if profile == "official":
            # Static errors always take precedence (exit 1) over missing evidence (exit 2).
            verify_official_evidence(
                pack_path=pack_path,
                manifest=common.manifest,
                pack_digest=common.pack_digest,
                evidence_path=evidence_path,
                trust_ledger_path=trust_ledger_path,
                spec_dir=spec_dir,
                ctx=ctx,
            )

    report = ctx.to_report_dict()
    return report["exitCode"], report
