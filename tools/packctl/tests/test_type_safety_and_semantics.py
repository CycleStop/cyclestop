"""Adversarial type-safety, engineApi, whitespace, and SPDX/LicenseRef unit tests."""

from __future__ import annotations

import copy
import json
import shutil
import tempfile
import unittest
from pathlib import Path
from typing import Any, Dict

from packctl.digest import sha256_hex
from packctl.engine import validate_pack
from packctl.preview import build_preview_contract
from packctl.schema_engine import load_schema_validator, resolve_spec_dir
from tests.fixtures_gen import build_manifest, make_skin_descriptor, write_pack_dir


class TestTypeSafetyAndSemantics(unittest.TestCase):
    def setUp(self) -> None:
        self.spec_dir = resolve_spec_dir()
        self.vectors = self.spec_dir / "vectors"
        self.report_schema = load_schema_validator("contracts/validation-report.schema.json", spec_dir=self.spec_dir)

    def _assert_valid_report(self, report: Dict[str, Any]) -> None:
        viols = self.report_schema.validate(report)
        self.assertEqual(viols, [], f"Report failed validation-report.schema.json: {viols}")

    def _mutate_hud_manifest(self, mutator) -> tuple[int, Dict[str, Any], int]:
        with tempfile.TemporaryDirectory() as tmp:
            dst = Path(tmp) / "hud"
            shutil.copytree(self.vectors / "valid" / "hud-minimal", dst)
            manifest = json.loads((dst / "manifest.json").read_text(encoding="utf-8"))
            mutator(manifest)
            (dst / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
            ec, rep = validate_pack(dst, profile="community")
            p_ec, _ = build_preview_contract(dst)
            return ec, rep, p_ec

    def test_controller_repro_unhashable_manifest_types_never_crash(self) -> None:
        cases = [
            ("type=[]", lambda m: m.__setitem__("type", [])),
            ("capabilities=[{}]", lambda m: m.__setitem__("capabilities", [{}])),
            ("files[0].mediaType=[]", lambda m: m["files"][0].__setitem__("mediaType", [])),
            ("files[0].rights=[]", lambda m: m["files"][0].__setitem__("rights", [])),
            ("files[0].bytes=True", lambda m: m["files"][0].__setitem__("bytes", True)),
            ("author=[]", lambda m: m.__setitem__("author", [])),
            ("contributors=[123]", lambda m: m.__setitem__("contributors", [123])),
            ("rights=['bad']", lambda m: m.__setitem__("rights", ["bad"])),
        ]
        for label, fn in cases:
            with self.subTest(case=label):
                ec, rep, p_ec = self._mutate_hud_manifest(fn)
                self.assertEqual(ec, 1)
                self.assertEqual(p_ec, 1)
                self.assertEqual(rep["verdict"], "REJECT")
                self._assert_valid_report(rep)

    def test_engine_api_inverted_empty_and_unsupported_rejected(self) -> None:
        ec1, rep1, _ = self._mutate_hud_manifest(lambda m: m.__setitem__("engineApi", ">=3.0.0 <2.0.0"))
        self.assertEqual(ec1, 1)
        self._assert_valid_report(rep1)
        self.assertIn("ENGINE_API_RANGE_INVALID", {f["ruleId"] for f in rep1["findings"]})

        ec2, rep2, _ = self._mutate_hud_manifest(lambda m: m.__setitem__("engineApi", ">=2.0.0 <2.0.0"))
        self.assertEqual(ec2, 1)
        self._assert_valid_report(rep2)
        self.assertIn("ENGINE_API_RANGE_INVALID", {f["ruleId"] for f in rep2["findings"]})

        ec3, rep3, _ = self._mutate_hud_manifest(lambda m: m.__setitem__("engineApi", ">=9.0.0 <10.0.0"))
        self.assertEqual(ec3, 1)
        self._assert_valid_report(rep3)
        self.assertIn("ENGINE_API_INCOMPATIBLE", {f["ruleId"] for f in rep3["findings"]})

        ec4, rep4, _ = self._mutate_hud_manifest(lambda m: m.__setitem__("engineApi", ">=0.5.0 <1.0.0"))
        self.assertEqual(ec4, 1)
        self._assert_valid_report(rep4)
        self.assertIn("ENGINE_API_INCOMPATIBLE", {f["ruleId"] for f in rep4["findings"]})

    def test_whitespace_only_fields_rejected_everywhere(self) -> None:
        cases = [
            ("contributionNote", lambda m: m.__setitem__("contributionNote", "   \t\n  ")),
            ("author.name", lambda m: m["author"].__setitem__("name", "   ")),
            ("author.role", lambda m: m["author"].__setitem__("role", "\t ")),
            ("contributors[0].name", lambda m: m["contributors"][0].__setitem__("name", "   ")),
            ("contributors[0].role", lambda m: m["contributors"][0].__setitem__("role", "  ")),
            ("contributors[0].contributionNote", lambda m: m["contributors"][0].__setitem__("contributionNote", "  ")),
            ("rights[0].holder", lambda m: m["rights"][0].__setitem__("holder", "   ")),
            ("rights[0].attributionText", lambda m: m["rights"][0].__setitem__("attributionText", "  ")),
            ("name.en", lambda m: m["name"].__setitem__("en", "   ")),
        ]
        for label, fn in cases:
            with self.subTest(field=label):
                ec, rep, _ = self._mutate_hud_manifest(fn)
                self.assertEqual(ec, 1, f"{label} should be rejected")
                self._assert_valid_report(rep)

    def test_spdx_license_validation_and_community_licenseref_support(self) -> None:
        # 1. Bogus SPDX license rejected
        ec_bad, rep_bad, _ = self._mutate_hud_manifest(lambda m: m.__setitem__("license", "bogus"))
        self.assertEqual(ec_bad, 1)
        self._assert_valid_report(rep_bad)
        self.assertIn("RIGHTS_INVALID_SPDX_LICENSE", {f["ruleId"] for f in rep_bad["findings"]})

        ec_bad2, rep_bad2, _ = self._mutate_hud_manifest(lambda m: m.__setitem__("license", "MIT OR bogus"))
        self.assertEqual(ec_bad2, 1)
        self.assertIn("RIGHTS_INVALID_SPDX_LICENSE", {f["ruleId"] for f in rep_bad2["findings"]})

        # 2. Community non-Apache standard SPDX license (CC-BY-NC-4.0) PASSES!
        with tempfile.TemporaryDirectory() as tmp:
            skin_bytes = json.dumps(make_skin_descriptor()).encode("utf-8")
            m = build_manifest(
                pack_type="skin",
                pack_id="cn.cyclestop.test.community-cc-by-nc",
                name_zh="社区CC许可皮肤",
                name_en="Community CC Skin",
                entry="skin.json",
                capabilities=["skin.tokens.v1"],
                files_bytes={"skin.json": (skin_bytes, "application/json", "original")},
            )
            m["license"] = "CC-BY-NC-4.0"
            m["rights"][0]["license"] = "CC-BY-NC-4.0"
            m["rights"][0]["redistributionScope"] = "community-distribution"
            d = Path(tmp) / "cc_skin"
            write_pack_dir(d, m, {"skin.json": skin_bytes})
            ec, rep = validate_pack(d, profile="community")
            self.assertEqual(ec, 0, rep["findings"])
            self._assert_valid_report(rep)

        # 3. LicenseRef-* WITHOUT bundled declaration text -> REJECT
        with tempfile.TemporaryDirectory() as tmp:
            skin_bytes = json.dumps(make_skin_descriptor()).encode("utf-8")
            m = build_manifest(
                pack_type="skin",
                pack_id="cn.cyclestop.test.licenseref-missing-text",
                name_zh="缺文本自定义许可",
                name_en="LicenseRef Missing Text",
                entry="skin.json",
                capabilities=["skin.tokens.v1"],
                files_bytes={"skin.json": (skin_bytes, "application/json", "original")},
            )
            m["license"] = "LicenseRef-Creator-Custom-1.0"
            m["rights"][0]["license"] = "LicenseRef-Creator-Custom-1.0"
            m["rights"][0]["redistributionScope"] = "community-distribution"
            d = Path(tmp) / "ref_missing"
            write_pack_dir(d, m, {"skin.json": skin_bytes})
            ec, rep = validate_pack(d, profile="community")
            self.assertEqual(ec, 1)
            self._assert_valid_report(rep)
            self.assertIn("RIGHTS_CUSTOM_LICENSE_TEXT_REQUIRED", {f["ruleId"] for f in rep["findings"]})

        # 4. LicenseRef-* WITH bundled declaration text -> PASS
        with tempfile.TemporaryDirectory() as tmp:
            skin_bytes = json.dumps(make_skin_descriptor()).encode("utf-8")
            lic_bytes = b"Custom community license text allowing non-commercial redistribution.\n"
            m = build_manifest(
                pack_type="skin",
                pack_id="cn.cyclestop.test.licenseref-valid",
                name_zh="有效自定义许可",
                name_en="LicenseRef Valid",
                entry="skin.json",
                capabilities=["skin.tokens.v1"],
                files_bytes={
                    "skin.json": (skin_bytes, "application/json", "original"),
                    "LICENSES/CUSTOM.txt": (lic_bytes, "text/plain", "original"),
                },
            )
            m["license"] = "LicenseRef-Creator-Custom-1.0"
            m["rights"][0]["license"] = "LicenseRef-Creator-Custom-1.0"
            m["rights"][0]["redistributionScope"] = "community-distribution"
            m["rights"][0]["licenseTextPath"] = "LICENSES/CUSTOM.txt"
            d = Path(tmp) / "ref_ok"
            write_pack_dir(d, m, {"skin.json": skin_bytes, "LICENSES/CUSTOM.txt": lic_bytes})
            ec, rep = validate_pack(d, profile="community")
            self.assertEqual(ec, 0, rep["findings"])
            self._assert_valid_report(rep)

    def test_malformed_types_across_all_four_domains_and_evidence_ledger_never_crash(self) -> None:
        # Scene malformed types
        with tempfile.TemporaryDirectory() as tmp:
            dst = Path(tmp) / "scene"
            shutil.copytree(self.vectors / "valid" / "scene-minimal", dst)
            bad_scene = {
                "schemaVersion": "0.1.0",
                "world": {"name": {"en": "   "}, "defaultWeatherId": []},
                "segments": [
                    {
                        "id": "s1",
                        "name": {"en": "   "},
                        "topology": "loop",
                        "endDistanceMm": True,
                        "totalAscentMm": "bad",
                        "maxGradeBps": [],
                        "loopClosureToleranceMm": {},
                        "allowReverse": True,
                        "reverseGateOrder": [{}],
                        "sections": [{"startDistanceMm": [], "endDistanceMm": True}],
                        "samples": [
                            {"distanceMm": [], "elevationMm": 0, "gradeBps": 0},
                            {"distanceMm": True, "elevationMm": "1", "gradeBps": {}},
                        ],
                    }
                ],
                "landmarks": [{"segmentId": []}],
                "budget": {"budgetTier": [], "maxTextureEdgePx": True, "decodedVramMiB": "x", "mobileVisibleDrawCalls": True, "mobileVisibleTriangles": True},
            }
            raw = json.dumps(bad_scene).encode("utf-8")
            (dst / "scene.json").write_bytes(raw)
            manifest = json.loads((dst / "manifest.json").read_text(encoding="utf-8"))
            for f in manifest["files"]:
                if f["path"] == "scene.json":
                    f["bytes"] = len(raw)
                    f["sha256"] = sha256_hex(raw)
            (dst / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            ec, rep = validate_pack(dst, profile="community")
            self.assertEqual(ec, 1)
            self._assert_valid_report(rep)

        # Rider malformed types
        with tempfile.TemporaryDirectory() as tmp:
            dst = Path(tmp) / "rider"
            shutil.copytree(self.vectors / "valid" / "rider-minimal", dst)
            bad_rider = {
                "schemaVersion": "0.1.0",
                "skeletonTier": [],
                "bones": [{"id": [], "parentIndex": True, "localRotationQuat": ["a", "b", "c", "d"]}],
                "bodyProfiles": [{"id": "p", "heightRangeM": ["bad", 2.0]}],
                "slots": [{"slot": "body", "compatibleBodyProfiles": [{}]}],
                "lods": {"not": "a-list"},
                "concurrency": {"lodCount": True, "allowHostNonSelfDowngrade": "no"},
                "budget": {"singleRiderDrawCalls": True, "boneCount": [], "maxTextureEdgePx": {}},
            }
            raw = json.dumps(bad_rider).encode("utf-8")
            (dst / "rider.json").write_bytes(raw)
            manifest = json.loads((dst / "manifest.json").read_text(encoding="utf-8"))
            for f in manifest["files"]:
                if f["path"] == "rider.json":
                    f["bytes"] = len(raw)
                    f["sha256"] = sha256_hex(raw)
            (dst / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            ec, rep = validate_pack(dst, profile="community")
            self.assertEqual(ec, 1)
            self._assert_valid_report(rep)

        # Skin malformed types
        with tempfile.TemporaryDirectory() as tmp:
            dst = Path(tmp) / "skin"
            shutil.copytree(self.vectors / "valid" / "skin-community-creative", dst)
            bad_skin = {
                "schemaVersion": "0.1.0",
                "modes": {"light": {"surface.primary": [], "text.primary": 123}},
                "touchTargets": {"desktopMinPx": True, "pauseEndSpacingDp": []},
            }
            raw = json.dumps(bad_skin).encode("utf-8")
            (dst / "skin.json").write_bytes(raw)
            manifest = json.loads((dst / "manifest.json").read_text(encoding="utf-8"))
            for f in manifest["files"]:
                if f["path"] == "skin.json":
                    f["bytes"] = len(raw)
                    f["sha256"] = sha256_hex(raw)
            (dst / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            ec, rep = validate_pack(dst, profile="community")
            self.assertEqual(ec, 1)
            self._assert_valid_report(rep)

        # HUD malformed types
        with tempfile.TemporaryDirectory() as tmp:
            dst = Path(tmp) / "hud"
            shutil.copytree(self.vectors / "valid" / "hud-minimal", dst)
            bad_hud = {
                "schemaVersion": "0.1.0",
                "layout": {"columns": True, "rows": []},
                "telemetryContract": {"requiredFields": [{}]},
                "widgets": [
                    {"id": [], "kind": "number", "bind": {}, "grid": {"col": True, "row": "0", "colSpan": [], "rowSpan": 1}},
                    {"id": "lbl", "kind": "label", "text": "   ", "hostTruncate": True, "emptyFallback": "  ", "slot": "aux", "grid": {"col": 0, "row": 0, "colSpan": 1, "rowSpan": 1}},
                ],
            }
            raw = json.dumps(bad_hud).encode("utf-8")
            (dst / "hud.json").write_bytes(raw)
            manifest = json.loads((dst / "manifest.json").read_text(encoding="utf-8"))
            for f in manifest["files"]:
                if f["path"] == "hud.json":
                    f["bytes"] = len(raw)
                    f["sha256"] = sha256_hex(raw)
            (dst / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            ec, rep = validate_pack(dst, profile="community")
            self.assertEqual(ec, 1)
            self._assert_valid_report(rep)

        # Official evidence & trust ledger malformed types
        with tempfile.TemporaryDirectory() as tmp:
            bad_ev = Path(tmp) / "bad_ev.json"
            bad_ev.write_text(json.dumps({"trustSource": {"origin": []}, "deviceBenchmarks": [{"platform": []}], "reviews": []}), encoding="utf-8")
            ec_ev, rep_ev = validate_pack(self.vectors / "valid" / "scene-minimal", profile="official", evidence_path=bad_ev)
            self.assertEqual(ec_ev, 1)
            self._assert_valid_report(rep_ev)

            bad_ledger = Path(tmp) / "bad_ledger.json"
            bad_ledger.write_text(json.dumps({"schemaVersion": "0.1.0", "ledgerId": [], "entries": [{"recordId": {}, "packDigest": []}]}), encoding="utf-8")
            ec_lg, rep_lg = validate_pack(
                self.vectors / "valid" / "scene-minimal",
                profile="official",
                evidence_path=self.vectors / "evidence" / "scene-minimal.official-evidence.json",
                trust_ledger_path=bad_ledger,
            )
            self.assertEqual(ec_lg, 1)
            self._assert_valid_report(rep_lg)


if __name__ == "__main__":
    unittest.main()
