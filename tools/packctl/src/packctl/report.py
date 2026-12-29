"""Structured validation findings and report model."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

from . import POLICY_VERSION, VALIDATOR_VERSION
from .constants import EXIT_MISSING_EVIDENCE, EXIT_PASS, EXIT_REJECT


@dataclass
class Finding:
    rule_id: str
    severity: str  # "error" | "missing_evidence" | "warning" | "info"
    stage: str
    message: str
    path: Optional[str] = None
    json_pointer: Optional[str] = None
    platform: Optional[str] = None
    unit: Optional[str] = None
    measured: Any = None
    limit: Any = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "ruleId": self.rule_id,
            "severity": self.severity,
            "stage": self.stage,
            "path": self.path,
            "jsonPointer": self.json_pointer,
            "platform": self.platform,
            "unit": self.unit,
            "measured": self.measured,
            "limit": self.limit,
            "message": self.message,
        }


@dataclass
class ValidationContext:
    profile: str
    input_format: str = "unknown"
    pack_digest: Optional[str] = None
    pack_meta: Optional[Dict[str, Any]] = None
    attribution: Optional[Dict[str, Any]] = None
    metrics: Dict[str, Any] = field(default_factory=dict)
    evidence_summary: Dict[str, Any] = field(
        default_factory=lambda: {
            "required": False,
            "provided": False,
            "digestBound": False,
            "localStructuralCheckPassed": False,
            "releaseTrustVerified": False,
            "trustMode": "not-required",
            "trustOrigin": None,
            "trustLedgerId": None,
            "platformsVerified": [],
            "platformsMissing": [],
            "reviewsApproved": [],
            "reviewsPending": [],
        }
    )
    findings: List[Finding] = field(default_factory=list)

    def add_error(
        self,
        rule_id: str,
        stage: str,
        message: str,
        *,
        path: Optional[str] = None,
        json_pointer: Optional[str] = None,
        platform: Optional[str] = None,
        unit: Optional[str] = None,
        measured: Any = None,
        limit: Any = None,
    ) -> None:
        self.findings.append(
            Finding(
                rule_id=rule_id,
                severity="error",
                stage=stage,
                message=message,
                path=path,
                json_pointer=json_pointer,
                platform=platform,
                unit=unit,
                measured=measured,
                limit=limit,
            )
        )

    def add_missing_evidence(
        self,
        rule_id: str,
        stage: str,
        message: str,
        *,
        path: Optional[str] = None,
        json_pointer: Optional[str] = None,
        platform: Optional[str] = None,
    ) -> None:
        self.findings.append(
            Finding(
                rule_id=rule_id,
                severity="missing_evidence",
                stage=stage,
                message=message,
                path=path,
                json_pointer=json_pointer,
                platform=platform,
            )
        )

    def add_info(self, rule_id: str, stage: str, message: str, *, path: Optional[str] = None) -> None:
        self.findings.append(
            Finding(
                rule_id=rule_id,
                severity="info",
                stage=stage,
                message=message,
                path=path,
            )
        )

    def has_errors(self) -> bool:
        return any(f.severity == "error" for f in self.findings)

    def has_missing_evidence(self) -> bool:
        return any(f.severity == "missing_evidence" for f in self.findings)

    def compute_verdict(self) -> tuple[str, int]:
        if self.has_errors():
            return ("REJECT", EXIT_REJECT)
        if self.has_missing_evidence():
            return ("MISSING_EVIDENCE", EXIT_MISSING_EVIDENCE)
        return ("PASS", EXIT_PASS)

    def to_report_dict(self) -> Dict[str, Any]:
        verdict, exit_code = self.compute_verdict()
        return {
            "reportSchemaVersion": "0.1.0",
            "validatorVersion": VALIDATOR_VERSION,
            "policyVersion": POLICY_VERSION,
            "profile": self.profile,
            "inputFormat": self.input_format,
            "packDigest": self.pack_digest,
            "verdict": verdict,
            "exitCode": exit_code,
            "pack": self.pack_meta,
            "attribution": self.attribution,
            "metrics": self.metrics,
            "evidenceSummary": self.evidence_summary,
            "findings": [f.to_dict() for f in self.findings],
        }
