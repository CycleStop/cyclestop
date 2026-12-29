"""Unified positive and negative test-vector suite runner."""

from __future__ import annotations

import json
import unittest
from pathlib import Path

from packctl.engine import validate_pack
from packctl.schema_engine import load_schema_validator, resolve_spec_dir


class TestUnifiedVectors(unittest.TestCase):
    def setUp(self) -> None:
        self.spec_dir = resolve_spec_dir()
        self.vectors_dir = self.spec_dir / "vectors"
        self.report_schema = load_schema_validator("contracts/validation-report.schema.json", spec_dir=self.spec_dir)
        self.index = json.loads((self.vectors_dir / "index.json").read_text(encoding="utf-8"))

    def test_all_indexed_vectors(self) -> None:
        cases = self.index["cases"]
        self.assertGreaterEqual(len(cases), 25)
        for case in cases:
            with self.subTest(case_id=case["id"]):
                pack_path = self.vectors_dir / case["path"]
                ev_path = self.vectors_dir / case["evidencePath"] if case.get("evidencePath") else None
                ledger_path = self.vectors_dir / case["trustLedgerPath"] if case.get("trustLedgerPath") else None
                exit_code, report = validate_pack(
                    pack_path,
                    profile=case["profile"],
                    evidence_path=ev_path,
                    trust_ledger_path=ledger_path,
                    spec_dir=self.spec_dir,
                )
                report_viols = self.report_schema.validate(report)
                self.assertEqual(report_viols, [], f"Report schema violation on {case['id']}: {report_viols}")
                self.assertEqual(
                    exit_code,
                    case["expectedExitCode"],
                    f"{case['id']}: expected exit {case['expectedExitCode']}, got {exit_code}; findings={report['findings']}",
                )
                self.assertEqual(report["verdict"], case["expectedVerdict"])
                found_rules = {f["ruleId"] for f in report["findings"]}
                for expected_rule in case["expectedRuleIds"]:
                    self.assertIn(
                        expected_rule,
                        found_rules,
                        f"{case['id']}: expected rule {expected_rule} not in {sorted(found_rules)}",
                    )

    def test_canonical_digest_identical_between_directory_and_zip(self) -> None:
        for name in ("scene-minimal", "rider-minimal", "skin-community-creative", "hud-minimal"):
            with self.subTest(pack=name):
                ec_dir, rep_dir = validate_pack(self.vectors_dir / "valid" / name, profile="community")
                ec_zip, rep_zip = validate_pack(self.vectors_dir / "valid" / f"{name}.zip", profile="community")
                self.assertEqual(ec_dir, 0)
                self.assertEqual(ec_zip, 0)
                self.assertIsNotNone(rep_dir["packDigest"])
                self.assertEqual(rep_dir["packDigest"], rep_zip["packDigest"])


if __name__ == "__main__":
    unittest.main()
