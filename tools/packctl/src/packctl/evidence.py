"""External official evidence verification separating local structural checks from release trust."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, Optional

from .constants import (
    DESKTOP_MAX_P95_FRAME_MS,
    DESKTOP_PLATFORMS,
    MIN_ROUTE_RUNS,
    MIN_WARMUP_SEC,
    REQUIRED_OFFICIAL_PLATFORMS,
    REQUIRED_OFFICIAL_REVIEWS,
    TABLET_AUTO_MAX_P95_FRAME_MS,
    TABLET_PLATFORMS,
    TABLET_STEADY_MAX_P95_FRAME_MS,
    TRUSTED_EVIDENCE_ORIGINS,
)
from .digest import sha256_hex
from .json_strict import StrictJsonError, loads_strict
from .report import ValidationContext
from .schema_engine import load_schema_validator


def _is_path_inside_pack(candidate_path: Path, pack_path: Path) -> bool:
    if not pack_path.is_dir():
        return False
    try:
        candidate_path.resolve().relative_to(pack_path.resolve())
        return True
    except ValueError:
        return False


def _verify_trust_ledger(
    *,
    pack_path: Path,
    evidence_path: Path,
    evidence_raw_bytes: bytes,
    evidence: Dict[str, Any],
    pack_digest: str,
    trust_ledger_path: Optional[Path],
    spec_dir: Optional[Path],
    ctx: ValidationContext,
) -> None:
    """Verify release-grade trust against an out-of-band host/maintainer-pinned trust ledger.

    A JSON evidence file cannot establish release trust solely by declaring trustSource inside
    itself. Without an external trust ledger pinning evidenceSha256 + packDigest + issuerId +
    recordId, official validation stops at local structural check and returns MISSING_EVIDENCE (2).
    """
    if trust_ledger_path is None:
        ctx.evidence_summary["releaseTrustVerified"] = False
        if not ctx.has_errors() and not ctx.has_missing_evidence():
            ctx.evidence_summary["trustMode"] = "local-structural-only"
        ctx.add_missing_evidence(
            "OFFICIAL_TRUST_ANCHOR_MISSING",
            "trust_verification",
            "Official release trust requires an independent --trust-ledger anchor.",
            path=str(evidence_path),
        )
        return

    if _is_path_inside_pack(trust_ledger_path, pack_path):
        ctx.evidence_summary["releaseTrustVerified"] = False
        ctx.evidence_summary["trustMode"] = "rejected"
        ctx.add_error(
            "TRUST_LEDGER_INSIDE_PACK_FORBIDDEN",
            "trust_verification",
            "Trust ledger must reside outside the asset pack.",
            path=str(trust_ledger_path),
        )
        return

    if trust_ledger_path.resolve() == evidence_path.resolve():
        ctx.evidence_summary["releaseTrustVerified"] = False
        ctx.evidence_summary["trustMode"] = "rejected"
        ctx.add_error(
            "TRUST_LEDGER_SEPARATION_REQUIRED",
            "trust_verification",
            "Trust ledger must be independent from the evidence JSON file.",
            path=str(trust_ledger_path),
        )
        return

    if not trust_ledger_path.is_file():
        ctx.evidence_summary["releaseTrustVerified"] = False
        ctx.evidence_summary["trustMode"] = "missing"
        ctx.add_missing_evidence(
            "OFFICIAL_TRUST_ANCHOR_MISSING",
            "trust_verification",
            f"External trust ledger file not found: {trust_ledger_path}",
            path=str(trust_ledger_path),
        )
        return

    try:
        ledger = loads_strict(trust_ledger_path.read_bytes(), source_label=str(trust_ledger_path))
    except StrictJsonError as exc:
        ctx.evidence_summary["releaseTrustVerified"] = False
        ctx.evidence_summary["trustMode"] = "rejected"
        ctx.add_error(
            exc.rule_id,
            "trust_verification",
            f"Trust ledger JSON error: {exc.message}",
            path=str(trust_ledger_path),
            json_pointer=exc.json_pointer or None,
        )
        return

    ledger_schema = load_schema_validator("contracts/trust-ledger.schema.json", spec_dir=spec_dir)
    ledger_viols = ledger_schema.validate(ledger)
    for viol in ledger_viols:
        ctx.add_error(
            f"LEDGER_{viol.rule_id}",
            "trust_verification",
            viol.message,
            path=str(trust_ledger_path),
            json_pointer=viol.json_pointer,
        )
    if not isinstance(ledger, dict) or ledger_viols:
        ctx.evidence_summary["releaseTrustVerified"] = False
        ctx.evidence_summary["trustMode"] = "rejected"
        return

    ctx.evidence_summary["trustLedgerId"] = ledger.get("ledgerId")
    evidence_sha256 = f"sha256:{sha256_hex(evidence_raw_bytes)}"
    trust = evidence.get("trustSource", {})
    rec_id = trust.get("recordId")
    issuer_id = trust.get("issuerId")

    matched = False
    for entry in ledger.get("entries", []):
        if (
            entry.get("recordId") == rec_id
            and entry.get("issuerId") == issuer_id
            and entry.get("packDigest") == pack_digest
            and entry.get("evidenceSha256") == evidence_sha256
        ):
            matched = True
            break

    if not matched:
        ctx.evidence_summary["releaseTrustVerified"] = False
        ctx.evidence_summary["trustMode"] = "rejected"
        ctx.add_error(
            "OFFICIAL_TRUST_LEDGER_MISMATCH",
            "trust_verification",
            f"External evidence (recordId={rec_id!r}, evidenceSha256={evidence_sha256}) does not match any pinned entry in trust ledger {ledger.get('ledgerId')!r}.",
            path=str(trust_ledger_path),
            measured=evidence_sha256,
        )
        return

    if not ctx.has_errors() and not ctx.has_missing_evidence():
        ctx.evidence_summary["releaseTrustVerified"] = True
        ctx.evidence_summary["trustMode"] = "trusted-ledger-verified"


def verify_official_evidence(
    *,
    pack_path: Path,
    manifest: Dict[str, Any],
    pack_digest: str,
    evidence_path: Optional[Path],
    trust_ledger_path: Optional[Path],
    spec_dir: Optional[Path],
    ctx: ValidationContext,
) -> None:
    ctx.evidence_summary["required"] = True
    ctx.evidence_summary["trustMode"] = "missing"

    if trust_ledger_path is not None and _is_path_inside_pack(trust_ledger_path, pack_path):
        ctx.evidence_summary["releaseTrustVerified"] = False
        ctx.evidence_summary["trustMode"] = "rejected"
        ctx.add_error(
            "TRUST_LEDGER_INSIDE_PACK_FORBIDDEN",
            "trust_verification",
            "Trust ledger must reside outside the asset pack.",
            path=str(trust_ledger_path),
        )
        return

    if evidence_path is None:
        ctx.evidence_summary["provided"] = False
        ctx.evidence_summary["trustMode"] = "missing"
        ctx.evidence_summary["platformsMissing"] = list(REQUIRED_OFFICIAL_PLATFORMS)
        ctx.evidence_summary["reviewsPending"] = list(REQUIRED_OFFICIAL_REVIEWS)
        ctx.add_missing_evidence(
            "OFFICIAL_EVIDENCE_MISSING",
            "evidence",
            "Official profile requires an external evidence bundle (--evidence) and an independent trust anchor (--trust-ledger) bound to packDigest.",
        )
        return

    if _is_path_inside_pack(evidence_path, pack_path):
        ctx.evidence_summary["trustMode"] = "rejected"
        ctx.add_error(
            "TRUST_EVIDENCE_INSIDE_PACK_FORBIDDEN",
            "evidence",
            "Official evidence must originate from an external source outside the asset pack.",
            path=str(evidence_path),
        )
        return

    if not evidence_path.is_file():
        ctx.evidence_summary["provided"] = False
        ctx.evidence_summary["trustMode"] = "missing"
        ctx.add_missing_evidence(
            "OFFICIAL_EVIDENCE_FILE_NOT_FOUND",
            "evidence",
            f"External official evidence file not found: {evidence_path}",
            path=str(evidence_path),
        )
        return

    ctx.evidence_summary["provided"] = True
    evidence_raw_bytes = evidence_path.read_bytes()

    try:
        evidence = loads_strict(evidence_raw_bytes, source_label=str(evidence_path))
    except StrictJsonError as exc:
        ctx.evidence_summary["trustMode"] = "rejected"
        ctx.add_error(
            exc.rule_id,
            "evidence",
            f"Official evidence JSON error: {exc.message}",
            path=str(evidence_path),
            json_pointer=exc.json_pointer or None,
        )
        return

    schema_validator = load_schema_validator("contracts/official-evidence.schema.json", spec_dir=spec_dir)
    ev_viols = schema_validator.validate(evidence)
    for viol in ev_viols:
        ctx.add_error(
            f"EVIDENCE_{viol.rule_id}",
            "evidence",
            viol.message,
            path=str(evidence_path),
            json_pointer=viol.json_pointer,
        )
    if not isinstance(evidence, dict) or ev_viols:
        ctx.evidence_summary["trustMode"] = "rejected"
        return

    trust = evidence.get("trustSource", {})
    origin = trust.get("origin") if isinstance(trust, dict) else None
    ctx.evidence_summary["trustOrigin"] = origin if isinstance(origin, str) else None
    if not isinstance(origin, str) or origin not in TRUSTED_EVIDENCE_ORIGINS or trust.get("externalOnly") is not True:
        ctx.evidence_summary["trustMode"] = "rejected"
        ctx.add_error(
            "TRUST_UNTRUSTED_EVIDENCE_ORIGIN",
            "evidence",
            f"Official evidence trustSource.origin is not an allowed external origin: {origin!r}",
            path=str(evidence_path),
            json_pointer="/trustSource/origin",
        )
        return

    # Cryptographic digest binding + pack identity binding
    ev_digest = evidence.get("packDigest")
    if ev_digest != pack_digest:
        ctx.evidence_summary["digestBound"] = False
        ctx.evidence_summary["trustMode"] = "rejected"
        ctx.add_error(
            "OFFICIAL_EVIDENCE_DIGEST_MISMATCH",
            "evidence",
            f"Evidence packDigest ({ev_digest}) does not match computed packDigest ({pack_digest}).",
            path=str(evidence_path),
            json_pointer="/packDigest",
            measured=ev_digest,
            limit=pack_digest,
        )
        return

    if (
        evidence.get("packId") != manifest.get("id")
        or evidence.get("packVersion") != manifest.get("version")
        or evidence.get("packType") != manifest.get("type")
    ):
        ctx.evidence_summary["digestBound"] = False
        ctx.evidence_summary["trustMode"] = "rejected"
        ctx.add_error(
            "OFFICIAL_EVIDENCE_IDENTITY_MISMATCH",
            "evidence",
            "Evidence packId/packVersion/packType does not match manifest.",
            path=str(evidence_path),
        )
        return

    ctx.evidence_summary["digestBound"] = True

    # Four-platform real-device benchmark gates (local structural & threshold verification)
    benchmarks_by_platform: Dict[str, list[Dict[str, Any]]] = {}
    for idx, bm in enumerate(evidence.get("deviceBenchmarks", [])):
        plat = bm["platform"]
        benchmarks_by_platform.setdefault(plat, []).append(bm)
        ptr = f"/deviceBenchmarks/{idx}"

        if bm["isRealDevice"] is not True:
            ctx.add_error(
                "DEVICE_REAL_HARDWARE_REQUIRED",
                "device_evidence",
                f"Benchmark for {plat} must be executed on real hardware.",
                platform=plat,
                json_pointer=f"{ptr}/isRealDevice",
            )
        if bm["isSoftwareRenderer"] is True:
            ctx.add_error(
                "DEVICE_SOFTWARE_RENDERER_FORBIDDEN",
                "device_evidence",
                f"CI software rendering cannot substitute for real-device benchmark on {plat}.",
                platform=plat,
                json_pointer=f"{ptr}/isSoftwareRenderer",
            )
        if bm["isStaticScreenshotOnly"] is True:
            ctx.add_error(
                "DEVICE_STATIC_SCREENSHOT_FORBIDDEN",
                "device_evidence",
                f"Static screenshots cannot substitute for real-riding benchmark on {plat}.",
                platform=plat,
                json_pointer=f"{ptr}/isStaticScreenshotOnly",
            )
        if bm["warmupSec"] < MIN_WARMUP_SEC:
            ctx.add_error(
                "DEVICE_WARMUP_INSUFFICIENT",
                "device_evidence",
                f"Warmup duration on {plat} below required {MIN_WARMUP_SEC}s.",
                platform=plat,
                unit="seconds",
                measured=bm["warmupSec"],
                limit=MIN_WARMUP_SEC,
                json_pointer=f"{ptr}/warmupSec",
            )
        if bm["routeRuns"] < MIN_ROUTE_RUNS:
            ctx.add_error(
                "DEVICE_ROUTE_RUNS_INSUFFICIENT",
                "device_evidence",
                f"Full route runs on {plat} below required {MIN_ROUTE_RUNS}.",
                platform=plat,
                unit="runs",
                measured=bm["routeRuns"],
                limit=MIN_ROUTE_RUNS,
                json_pointer=f"{ptr}/routeRuns",
            )
        if bm["disconnectRecoveryPassed"] is not True:
            ctx.add_error(
                "DEVICE_DISCONNECT_RECOVERY_FAILED",
                "device_evidence",
                f"Disconnect/recovery verification failed on {plat}.",
                platform=plat,
                json_pointer=f"{ptr}/disconnectRecoveryPassed",
            )
        if bm["safetyUiVerified"] is not True:
            ctx.add_error(
                "DEVICE_SAFETY_UI_UNVERIFIED",
                "device_evidence",
                f"Emergency unload / pause / end safety UI verification failed on {plat}.",
                platform=plat,
                json_pointer=f"{ptr}/safetyUiVerified",
            )

        tier_mode = bm["tierMode"]
        p95 = bm["dynamicP95FrameMs"]
        if plat in DESKTOP_PLATFORMS:
            if tier_mode != "desktop-60":
                ctx.add_error(
                    "DEVICE_TIER_MODE_MISMATCH",
                    "device_evidence",
                    f"Desktop platform {plat} must report desktop-60 tierMode.",
                    platform=plat,
                    json_pointer=f"{ptr}/tierMode",
                )
            if p95 > DESKTOP_MAX_P95_FRAME_MS:
                ctx.add_error(
                    "DEVICE_FRAME_TIME_EXCEEDED",
                    "device_evidence",
                    f"Desktop dynamic p95 frame time exceeds 60fps ceiling ({DESKTOP_MAX_P95_FRAME_MS}ms) on {plat}.",
                    platform=plat,
                    unit="ms",
                    measured=p95,
                    limit=DESKTOP_MAX_P95_FRAME_MS,
                    json_pointer=f"{ptr}/dynamicP95FrameMs",
                )
        elif plat in TABLET_PLATFORMS:
            if tier_mode == "tablet-steady-30":
                if p95 > TABLET_STEADY_MAX_P95_FRAME_MS:
                    ctx.add_error(
                        "DEVICE_FRAME_TIME_EXCEEDED",
                        "device_evidence",
                        f"Tablet steady 30fps dynamic p95 frame time exceeds {TABLET_STEADY_MAX_P95_FRAME_MS}ms on {plat}.",
                        platform=plat,
                        unit="ms",
                        measured=p95,
                        limit=TABLET_STEADY_MAX_P95_FRAME_MS,
                        json_pointer=f"{ptr}/dynamicP95FrameMs",
                    )
            elif tier_mode == "tablet-auto-60":
                if p95 > TABLET_AUTO_MAX_P95_FRAME_MS:
                    ctx.add_error(
                        "DEVICE_FRAME_TIME_EXCEEDED",
                        "device_evidence",
                        f"Tablet auto 60fps dynamic p95 frame time exceeds {TABLET_AUTO_MAX_P95_FRAME_MS}ms on {plat}.",
                        platform=plat,
                        unit="ms",
                        measured=p95,
                        limit=TABLET_AUTO_MAX_P95_FRAME_MS,
                        json_pointer=f"{ptr}/dynamicP95FrameMs",
                    )
            else:
                ctx.add_error(
                    "DEVICE_TIER_MODE_MISMATCH",
                    "device_evidence",
                    f"Tablet platform {plat} must report tablet-steady-30 or tablet-auto-60.",
                    platform=plat,
                    json_pointer=f"{ptr}/tierMode",
                )

    verified_platforms = []
    missing_platforms = []
    for req_plat in REQUIRED_OFFICIAL_PLATFORMS:
        if req_plat in benchmarks_by_platform:
            verified_platforms.append(req_plat)
        else:
            missing_platforms.append(req_plat)
            ctx.add_missing_evidence(
                "OFFICIAL_DEVICE_PLATFORM_MISSING",
                "device_evidence",
                f"Missing real-device benchmark evidence for platform: {req_plat}",
                platform=req_plat,
            )
    ctx.evidence_summary["platformsVerified"] = verified_platforms
    ctx.evidence_summary["platformsMissing"] = missing_platforms

    # Human review sign-offs
    reviews = evidence.get("reviews", {})
    approved_reviews = []
    pending_reviews = []
    for rev_key in REQUIRED_OFFICIAL_REVIEWS:
        rec = reviews.get(rev_key)
        if not isinstance(rec, dict):
            pending_reviews.append(rev_key)
            ctx.add_missing_evidence(
                "OFFICIAL_REVIEW_MISSING",
                "review_decision",
                f"Missing human review sign-off for {rev_key}.",
                json_pointer=f"/reviews/{rev_key}",
            )
            continue
        status = rec.get("status")
        if status == "approved":
            approved_reviews.append(rev_key)
        elif status == "pending":
            pending_reviews.append(rev_key)
            ctx.add_missing_evidence(
                "OFFICIAL_REVIEW_PENDING",
                "review_decision",
                f"Human review sign-off for {rev_key} is still pending.",
                json_pointer=f"/reviews/{rev_key}/status",
            )
        else:
            ctx.add_error(
                "OFFICIAL_REVIEW_REJECTED",
                "review_decision",
                f"Human review for {rev_key} was rejected.",
                json_pointer=f"/reviews/{rev_key}/status",
            )
    ctx.evidence_summary["reviewsApproved"] = approved_reviews
    ctx.evidence_summary["reviewsPending"] = pending_reviews

    local_ok = (not ctx.has_errors()) and (not ctx.has_missing_evidence())
    ctx.evidence_summary["localStructuralCheckPassed"] = local_ok
    if ctx.has_errors():
        ctx.evidence_summary["trustMode"] = "rejected"
        return

    # Always run out-of-band release-trust verification so self-declared JSON never yields PASS
    _verify_trust_ledger(
        pack_path=pack_path,
        evidence_path=evidence_path,
        evidence_raw_bytes=evidence_raw_bytes,
        evidence=evidence,
        pack_digest=pack_digest,
        trust_ledger_path=trust_ledger_path,
        spec_dir=spec_dir,
        ctx=ctx,
    )
