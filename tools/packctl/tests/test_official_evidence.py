"""Official external evidence binding, 4-platform frame gates, and attribution preservation tests."""

from __future__ import annotations

import copy
import hashlib
import json
import shutil
import tempfile
import unittest
from pathlib import Path

from packctl.engine import validate_pack
from packctl.preview import build_preview_contract
from packctl.schema_engine import resolve_spec_dir


class TestOfficialEvidenceAndAttribution(unittest.TestCase):
    def setUp(self) -> None:
        self.spec_dir = resolve_spec_dir()
        self.vectors = self.spec_dir / "vectors"
        self.scene_dir = self.vectors / "valid" / "scene-minimal"
        self.base_evidence = json.loads(
            (self.vectors / "evidence" / "scene-minimal.official-evidence.json").read_text(encoding="utf-8")
        )
        self.ledger_path = self.vectors / "evidence" / "trusted-ledger.json"

    def test_self_declared_json_without_trust_ledger_does_not_grant_release_trust(self) -> None:
        ev_path = self.vectors / "evidence" / "scene-minimal.official-evidence.json"
        ec, rep = validate_pack(self.scene_dir, profile="official", evidence_path=ev_path)
        self.assertEqual(ec, 2)
        self.assertEqual(rep["verdict"], "MISSING_EVIDENCE")
        self.assertTrue(rep["evidenceSummary"]["localStructuralCheckPassed"])
        self.assertFalse(rep["evidenceSummary"]["releaseTrustVerified"])
        self.assertEqual(rep["evidenceSummary"]["trustMode"], "local-structural-only")
        self.assertIn("OFFICIAL_TRUST_ANCHOR_MISSING", {f["ruleId"] for f in rep["findings"]})

    def test_incomplete_platform_evidence_cannot_gain_release_trust(self) -> None:
        ev = self.vectors / "evidence" / "missing-android.official-evidence.json"
        ledger = json.loads(self.ledger_path.read_text(encoding="utf-8"))
        ledger["entries"][0]["evidenceSha256"] = "sha256:" + hashlib.sha256(ev.read_bytes()).hexdigest()
        with tempfile.TemporaryDirectory() as tmp:
            pinned = Path(tmp) / "ledger.json"
            pinned.write_text(json.dumps(ledger), encoding="utf-8")
            for anchor in (None, pinned, Path(tmp) / "absent.json"):
                with self.subTest(anchor=anchor):
                    code, report = validate_pack(
                        self.scene_dir, profile="official", evidence_path=ev, trust_ledger_path=anchor
                    )
                    self.assertEqual(code, 2)
                    summary = report["evidenceSummary"]
                    self.assertEqual(summary["trustMode"], "missing")
                    self.assertFalse(summary["releaseTrustVerified"])
                    self.assertIn("android", summary["platformsMissing"])

    def test_tampered_evidence_rejected_by_trust_ledger(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tampered = copy.deepcopy(self.base_evidence)
            tampered["reviews"]["design"]["note"] = "forged-after-ledger"
            p = Path(tmp) / "tampered.json"
            p.write_text(json.dumps(tampered, indent=2), encoding="utf-8")
            ec, rep = validate_pack(
                self.scene_dir,
                profile="official",
                evidence_path=p,
                trust_ledger_path=self.ledger_path,
            )
            self.assertEqual(ec, 1)
            self.assertFalse(rep["evidenceSummary"]["releaseTrustVerified"])
            self.assertIn("OFFICIAL_TRUST_LEDGER_MISMATCH", {f["ruleId"] for f in rep["findings"]})

    def test_trust_ledger_inside_pack_or_same_as_evidence_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            copied = Path(tmp) / "scene-copy"
            shutil.copytree(self.scene_dir, copied)
            ev_path = self.vectors / "evidence" / "scene-minimal.official-evidence.json"
            inside_ledger = copied / "ledger.json"
            inside_ledger.write_bytes(self.ledger_path.read_bytes())

            ec1, rep1 = validate_pack(
                copied,
                profile="official",
                evidence_path=ev_path,
                trust_ledger_path=inside_ledger,
            )
            self.assertEqual(ec1, 1)
            self.assertIn("TRUST_LEDGER_INSIDE_PACK_FORBIDDEN", {f["ruleId"] for f in rep1["findings"]})

            ec2, rep2 = validate_pack(
                self.scene_dir,
                profile="official",
                evidence_path=ev_path,
                trust_ledger_path=ev_path,
            )
            self.assertEqual(ec2, 1)
            self.assertIn("TRUST_LEDGER_SEPARATION_REQUIRED", {f["ruleId"] for f in rep2["findings"]})

    def test_evidence_file_inside_pack_directory_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            copied = Path(tmp) / "scene-copy"
            shutil.copytree(self.scene_dir, copied)
            inside_ev = copied / "external_copy.json"
            inside_ev.write_text(json.dumps(self.base_evidence), encoding="utf-8")

            ec, rep = validate_pack(copied, profile="official", evidence_path=inside_ev)
            self.assertEqual(ec, 1)
            self.assertIn("TRUST_EVIDENCE_INSIDE_PACK_FORBIDDEN", {f["ruleId"] for f in rep["findings"]})

    def test_frame_time_budgets_and_review_states(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            # 1. Desktop p95 > 16.7ms -> REJECT (1)
            ev1 = copy.deepcopy(self.base_evidence)
            ev1["deviceBenchmarks"][0]["dynamicP95FrameMs"] = 18.2
            p1 = Path(tmp) / "ev1.json"
            p1.write_text(json.dumps(ev1), encoding="utf-8")
            ec1, rep1 = validate_pack(self.scene_dir, profile="official", evidence_path=p1)
            self.assertEqual(ec1, 1)
            self.assertIn("DEVICE_FRAME_TIME_EXCEEDED", {f["ruleId"] for f in rep1["findings"]})

            # 2. Tablet steady 30fps p95 > 33.3ms -> REJECT (1)
            ev2 = copy.deepcopy(self.base_evidence)
            ev2["deviceBenchmarks"][2]["dynamicP95FrameMs"] = 35.0
            p2 = Path(tmp) / "ev2.json"
            p2.write_text(json.dumps(ev2), encoding="utf-8")
            ec2, rep2 = validate_pack(self.scene_dir, profile="official", evidence_path=p2)
            self.assertEqual(ec2, 1)
            self.assertIn("DEVICE_FRAME_TIME_EXCEEDED", {f["ruleId"] for f in rep2["findings"]})

            # 3. Tablet auto-60 p95 > 16.7ms -> REJECT (1)
            ev3 = copy.deepcopy(self.base_evidence)
            ev3["deviceBenchmarks"][3]["dynamicP95FrameMs"] = 19.0
            p3 = Path(tmp) / "ev3.json"
            p3.write_text(json.dumps(ev3), encoding="utf-8")
            ec3, rep3 = validate_pack(self.scene_dir, profile="official", evidence_path=p3)
            self.assertEqual(ec3, 1)
            self.assertIn("DEVICE_FRAME_TIME_EXCEEDED", {f["ruleId"] for f in rep3["findings"]})

            # 4. Pending human review -> MISSING_EVIDENCE (2)
            ev4 = copy.deepcopy(self.base_evidence)
            ev4["reviews"]["rights"]["status"] = "pending"
            p4 = Path(tmp) / "ev4.json"
            p4.write_text(json.dumps(ev4), encoding="utf-8")
            ec4, rep4 = validate_pack(self.scene_dir, profile="official", evidence_path=p4)
            self.assertEqual(ec4, 2)
            self.assertIn("OFFICIAL_REVIEW_PENDING", {f["ruleId"] for f in rep4["findings"]})

            # 5. Rejected human review -> REJECT (1)
            ev5 = copy.deepcopy(self.base_evidence)
            ev5["reviews"]["geo"]["status"] = "rejected"
            p5 = Path(tmp) / "ev5.json"
            p5.write_text(json.dumps(ev5), encoding="utf-8")
            ec5, rep5 = validate_pack(self.scene_dir, profile="official", evidence_path=p5)
            self.assertEqual(ec5, 1)
            self.assertIn("OFFICIAL_REVIEW_REJECTED", {f["ruleId"] for f in rep5["findings"]})

    def test_attribution_preserved_verbatim_across_report_and_preview_surfaces(self) -> None:
        manifest = json.loads((self.scene_dir / "manifest.json").read_text(encoding="utf-8"))
        ec, rep = validate_pack(
            self.scene_dir,
            profile="official",
            evidence_path=self.vectors / "evidence" / "scene-minimal.official-evidence.json",
            trust_ledger_path=self.ledger_path,
        )
        self.assertEqual(ec, 0)
        self.assertTrue(rep["evidenceSummary"]["localStructuralCheckPassed"])
        self.assertTrue(rep["evidenceSummary"]["releaseTrustVerified"])
        self.assertEqual(rep["evidenceSummary"]["trustMode"], "trusted-ledger-verified")
        attr = rep["attribution"]
        self.assertEqual(attr["author"], manifest["author"])
        self.assertEqual(attr["contributors"], manifest["contributors"])
        self.assertEqual(attr["homepage"], manifest["homepage"])
        self.assertEqual(attr["repository"], manifest["repository"])
        self.assertEqual(attr["contributionNote"], manifest["contributionNote"])
        self.assertEqual(attr["license"], manifest["license"])
        self.assertEqual(attr["rights"], manifest["rights"])

        p_ec, preview = build_preview_contract(self.scene_dir)
        self.assertEqual(p_ec, 0)
        surfaces = preview["attributionSurfaces"]
        self.assertIn("detailView", surfaces)
        self.assertIn("selectorCard", surfaces)
        self.assertIn("aboutAcknowledgmentsPage", surfaces)
        self.assertIn("releaseNotesEntry", surfaces)
        self.assertEqual(surfaces["detailView"]["author"], manifest["author"])
        self.assertEqual(surfaces["selectorCard"]["zoneSource"], "host-install-index-only")
        self.assertEqual(surfaces["releaseNotesEntry"]["authorName"], manifest["author"]["name"])


if __name__ == "__main__":
    unittest.main()
