"""Isolated offline preview builder & backward-compatible preview handoff contract."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, Optional, Tuple

from . import POLICY_VERSION, VALIDATOR_VERSION
from .constants import EXIT_PASS, EXIT_REJECT
from .preview_renderer import (
    CompanionDemoError,
    REPLAY_CLOCK_SCENARIOS,
    compose_four_domain_bundle,
    load_validated_pack_snapshot,
    render_offline_preview_html,
)


def _build_attribution_surfaces(attribution: Optional[Dict[str, Any]], pack_meta: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    attr = attribution if isinstance(attribution, dict) else {}
    meta = pack_meta if isinstance(pack_meta, dict) else {}
    author = attr.get("author") if isinstance(attr.get("author"), dict) else {}
    contributors = attr.get("contributors") if isinstance(attr.get("contributors"), list) else []
    rights = attr.get("rights") if isinstance(attr.get("rights"), list) else []
    raw_author_name = author.get("name", "")
    author_name = raw_author_name if isinstance(raw_author_name, str) else ""
    extra_count = len(contributors)
    compact_credit = f"{author_name} +{extra_count}" if extra_count > 0 else author_name
    return {
        "detailView": {
            "author": author,
            "contributors": contributors,
            "homepage": attr.get("homepage"),
            "repository": attr.get("repository"),
            "contributionNote": attr.get("contributionNote"),
            "license": attr.get("license"),
            "rightsCount": len(rights),
        },
        "selectorCard": {
            "authorDisplay": compact_credit,
            "license": attr.get("license"),
            "zoneSource": "host-install-index-only",
        },
        "aboutAcknowledgmentsPage": {
            "packId": meta.get("id"),
            "author": author,
            "contributors": contributors,
            "license": attr.get("license"),
            "rights": rights,
        },
        "releaseNotesEntry": {
            "packId": meta.get("id"),
            "packVersion": meta.get("version"),
            "authorName": author_name,
            "contributorNames": [
                c.get("name") for c in contributors if isinstance(c, dict) and isinstance(c.get("name"), str)
            ],
            "contributionNote": attr.get("contributionNote"),
            "repository": attr.get("repository"),
        },
    }


def build_offline_preview(
    pack_path: Path,
    *,
    spec_dir: Optional[Path] = None,
    demo_root: Optional[Path] = None,
    html_out: Optional[Path] = None,
    serve: bool = False,
) -> Tuple[int, Dict[str, Any], Optional[str]]:
    """Validate pack (dir or zip), compose 4-domain offline preview, and emit contract + HTML.

    When html_out or serve is requested, status reports "offline-preview-ready".
    When only JSON contract output is requested, preserves M1-A status
    "stub-contract-ready-for-host-renderer".
    """
    exit_code, report, snapshot = load_validated_pack_snapshot(
        pack_path,
        source_label="target",
        spec_dir=spec_dir,
    )
    if exit_code != EXIT_PASS or snapshot is None:
        return (
            EXIT_REJECT,
            {
                "previewContractVersion": "0.1.0",
                "status": "rejected-before-preview",
                "validatorVersion": VALIDATOR_VERSION,
                "policyVersion": POLICY_VERSION,
                "packDigest": report.get("packDigest"),
                "verdict": report.get("verdict"),
                "exitCode": EXIT_REJECT,
                "findings": report.get("findings", []),
            },
            None,
        )

    try:
        bundle = compose_four_domain_bundle(
            snapshot,
            spec_dir=spec_dir,
            demo_root=demo_root,
        )
    except CompanionDemoError as exc:
        return (
            EXIT_REJECT,
            {
                "previewContractVersion": "0.1.0",
                "status": "rejected-before-preview",
                "validatorVersion": VALIDATOR_VERSION,
                "policyVersion": POLICY_VERSION,
                "packDigest": report.get("packDigest"),
                "verdict": "REJECT",
                "exitCode": EXIT_REJECT,
                "findings": exc.findings,
            },
            None,
        )

    html = render_offline_preview_html(bundle)
    if html_out is not None:
        html_out.parent.mkdir(parents=True, exist_ok=True)
        html_out.write_text(html, encoding="utf-8")

    pack_meta = report.get("pack") or {}
    pack_type = pack_meta.get("type")
    composed_summary = {
        domain: {
            "id": dom_snap["manifest"].get("id"),
            "source": dom_snap.get("source"),
            "digest": dom_snap.get("digest"),
        }
        for domain, dom_snap in bundle["domains"].items()
    }

    status_value = (
        "offline-preview-ready"
        if (html_out is not None or serve)
        else "stub-contract-ready-for-host-renderer"
    )

    contract = {
        "previewContractVersion": "0.1.0",
        "status": status_value,
        "validatorVersion": VALIDATOR_VERSION,
        "policyVersion": POLICY_VERSION,
        "packDigest": report.get("packDigest"),
        "pack": pack_meta,
        "attributionSurfaces": _build_attribution_surfaces(report.get("attribution"), pack_meta),
        "metrics": report.get("metrics", {}),
        "hostPreviewSandbox": {
            "mode": "isolated-declarative-read-only",
            "networkAccess": False,
            "bleWriteAccess": False,
            "scriptExecution": False,
            "safetyTopLayerProtected": True,
            "domain": pack_type,
        },
        "offlinePreview": {
            "renderer": "trusted-host-offline-html",
            "htmlWritten": str(html_out) if html_out is not None else None,
            "inputFormat": snapshot.get("inputFormat"),
            "demoRootSource": bundle.get("demoRootSource"),
            "composedDomains": composed_summary,
            "replayClockScenarios": [s["id"] for s in REPLAY_CLOCK_SCENARIOS],
            "packCodeExecutionAllowed": False,
        },
    }
    return EXIT_PASS, contract, html


def build_preview_contract(
    pack_path: Path,
    *,
    spec_dir: Optional[Path] = None,
    demo_root: Optional[Path] = None,
) -> Tuple[int, Dict[str, Any]]:
    """Backward-compatible preview contract API returning (exit_code, contract_dict)."""
    exit_code, contract, _html = build_offline_preview(
        pack_path,
        spec_dir=spec_dir,
        demo_root=demo_root,
    )
    return exit_code, contract
