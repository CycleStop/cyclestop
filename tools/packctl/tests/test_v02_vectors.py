"""Conformance tests for Open Asset Pack Spec v0.2 (skin heroArtworkRef/scrimStops & 5 HUD v0.2 primitives)."""

from __future__ import annotations

import hashlib
import json
import struct
import tempfile
import unittest
import zipfile
from pathlib import Path

from packctl.engine import validate_pack
from packctl.schema_engine import load_schema_validator, resolve_spec_dir


def _sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _make_vp8x_webp(width: int, height: int, pad_bytes: int = 0) -> bytes:
    w_m1 = (width - 1).to_bytes(3, "little")
    h_m1 = (height - 1).to_bytes(3, "little")
    vp8x_payload = b"\x00\x00\x00\x00" + w_m1 + h_m1
    vp8x_chunk = b"VP8X" + struct.pack("<I", len(vp8x_payload)) + vp8x_payload
    pad_chunk = b""
    if pad_bytes > 0:
        # Use a harmless VP8L-like or custom JUNK chunk for byte-budget testing
        if pad_bytes % 2 == 1:
            pad_bytes += 1
        pad_chunk = b"JUNK" + struct.pack("<I", pad_bytes) + (b"\x00" * pad_bytes)
    body = b"WEBP" + vp8x_chunk + pad_chunk
    return b"RIFF" + struct.pack("<I", len(body)) + body


class TestSpecV02Vectors(unittest.TestCase):
    def setUp(self) -> None:
        self.v01_spec_dir = resolve_spec_dir(spec_series="v0.1")
        self.v02_spec_dir = resolve_spec_dir(spec_series="v0.2")
        self.vectors_dir = self.v02_spec_dir / "vectors"
        self.report_schema = load_schema_validator("contracts/validation-report.schema.json", spec_dir=self.v01_spec_dir)
        self.index = json.loads((self.vectors_dir / "index.json").read_text(encoding="utf-8"))

    def test_all_indexed_v02_vectors(self) -> None:
        cases = self.index["cases"]
        self.assertGreaterEqual(len(cases), 14)
        for case in cases:
            with self.subTest(case_id=case["id"]):
                pack_path = self.vectors_dir / case["path"]
                exit_code, report = validate_pack(pack_path, profile=case["profile"])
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

    def test_v02_hero_artwork_oversized_bytes_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            pack_dir = Path(tmp) / "skin-huge-hero"
            src_valid = self.vectors_dir / "valid" / "skin-v2-hero-artwork"
            skin_obj = json.loads((src_valid / "skin.json").read_text(encoding="utf-8"))
            skin_bytes = (json.dumps(skin_obj, indent=2) + "\n").encode("utf-8")
            # 1.6 MiB > 1.5 MiB single-file heroArtworkRef cap
            huge_webp = _make_vp8x_webp(1440, 810, pad_bytes=1_650_000)

            manifest = json.loads((src_valid / "manifest.json").read_text(encoding="utf-8"))
            manifest["id"] = "cn.cyclestop.test.skin-v2-huge-hero"
            manifest["files"] = [
                {
                    "path": "assets/hero.webp",
                    "mediaType": "image/webp",
                    "bytes": len(huge_webp),
                    "sha256": _sha256_hex(huge_webp),
                    "rights": "r-main",
                },
                {
                    "path": "skin.json",
                    "mediaType": "application/json",
                    "bytes": len(skin_bytes),
                    "sha256": _sha256_hex(skin_bytes),
                    "rights": "r-main",
                },
            ]
            (pack_dir / "assets").mkdir(parents=True, exist_ok=True)
            (pack_dir / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
            (pack_dir / "skin.json").write_bytes(skin_bytes)
            (pack_dir / "assets" / "hero.webp").write_bytes(huge_webp)

            exit_code, report = validate_pack(pack_dir, profile="community")
            self.assertEqual(exit_code, 1)
            found = {f["ruleId"] for f in report["findings"]}
            self.assertIn("BUDGET_SKIN_HERO_ARTWORK_BYTES_EXCEEDED", found)

    def test_v02_zip_and_dir_digest_parity(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            for name in ("skin-v2-hero-artwork", "hud-v2-all-primitives"):
                src_dir = self.vectors_dir / "valid" / name
                zip_path = Path(tmp) / f"{name}.zip"
                with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
                    for fp in sorted(src_dir.rglob("*")):
                        if fp.is_file():
                            zf.write(fp, arcname=fp.relative_to(src_dir).as_posix())
                ec_dir, rep_dir = validate_pack(src_dir, profile="community")
                ec_zip, rep_zip = validate_pack(zip_path, profile="community")
                self.assertEqual(ec_dir, 0, rep_dir["findings"])
                self.assertEqual(ec_zip, 0, rep_zip["findings"])
                self.assertEqual(rep_dir["packDigest"], rep_zip["packDigest"])

    def test_v01_rejects_v02_features_and_series_mismatch(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            # Manifest declares 0.2.0 while entry declares 0.1.0 -> SPEC_VERSION_SERIES_MISMATCH
            pack_dir = Path(tmp) / "series-mismatch"
            src_valid = self.vectors_dir / "valid" / "hud-v2-all-primitives"
            hud_obj = json.loads((src_valid / "hud.json").read_text(encoding="utf-8"))
            hud_obj["schemaVersion"] = "0.1.0"
            hud_bytes = (json.dumps(hud_obj, indent=2) + "\n").encode("utf-8")
            manifest = json.loads((src_valid / "manifest.json").read_text(encoding="utf-8"))
            manifest["files"] = [
                {
                    "path": "hud.json",
                    "mediaType": "application/json",
                    "bytes": len(hud_bytes),
                    "sha256": _sha256_hex(hud_bytes),
                    "rights": "r-main",
                }
            ]
            pack_dir.mkdir(parents=True, exist_ok=True)
            (pack_dir / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
            (pack_dir / "hud.json").write_bytes(hud_bytes)

            exit_code, report = validate_pack(pack_dir, profile="community")
            self.assertEqual(exit_code, 1)
            found = {f["ruleId"] for f in report["findings"]}
            self.assertIn("SPEC_VERSION_SERIES_MISMATCH", found)

    def test_v02_jpeg_with_sos_scan_stream_and_three_hud_style_enums(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            # 1) JPEG with SOS (0xDA) + stuffed 0xFF 0x00 entropy scan bytes must PASS
            pack_dir = Path(tmp) / "skin-jpeg-sos"
            src_jpeg = self.vectors_dir / "valid" / "skin-v2-hero-jpeg"
            skin_bytes = (src_jpeg / "skin.json").read_bytes()
            sof0_payload = struct.pack(">BHHB", 8, 900, 1600, 3) + b"\x01\x11\x00\x02\x11\x01\x03\x11\x01"
            sof0 = b"\xff\xc0" + struct.pack(">H", len(sof0_payload) + 2) + sof0_payload
            sos_hdr = b"\xff\xda\x00\x0c\x03\x01\x00\x02\x11\x03\x11\x00\x3f\x00"
            scan_data = b"\x12\x34\xff\x00\xab\xcd\xff\x00\xef"
            jpeg_bytes = b"\xff\xd8" + sof0 + sos_hdr + scan_data + b"\xff\xd9"
            manifest = json.loads((src_jpeg / "manifest.json").read_text(encoding="utf-8"))
            manifest["files"] = [
                {
                    "path": "assets/hero.jpg",
                    "mediaType": "image/jpeg",
                    "bytes": len(jpeg_bytes),
                    "sha256": _sha256_hex(jpeg_bytes),
                    "rights": "r-main",
                },
                {
                    "path": "skin.json",
                    "mediaType": "application/json",
                    "bytes": len(skin_bytes),
                    "sha256": _sha256_hex(skin_bytes),
                    "rights": "r-main",
                },
            ]
            (pack_dir / "assets").mkdir(parents=True, exist_ok=True)
            (pack_dir / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
            (pack_dir / "skin.json").write_bytes(skin_bytes)
            (pack_dir / "assets" / "hero.jpg").write_bytes(jpeg_bytes)
            ec, rep = validate_pack(pack_dir, profile="community")
            self.assertEqual(ec, 0, rep["findings"])

            # 2) Valid tickStyle / powerCardStyle / inclinometerStyle enums PASS; unknown values REJECT
            hud_dir = Path(tmp) / "hud-style-enums"
            src_hud = self.vectors_dir / "valid" / "hud-v2-all-primitives"
            hud_obj = json.loads((src_hud / "hud.json").read_text(encoding="utf-8"))
            hud_obj["widgets"][1]["powerCardStyle"] = "zone-fill-block"
            hud_obj["widgets"][2]["tickStyle"] = "zone-radial"
            hud_obj["widgets"][4]["inclinometerStyle"] = "aero-horizon"
            hud_bytes = (json.dumps(hud_obj, indent=2) + "\n").encode("utf-8")
            h_manifest = json.loads((src_hud / "manifest.json").read_text(encoding="utf-8"))
            h_manifest["files"] = [
                {
                    "path": "hud.json",
                    "mediaType": "application/json",
                    "bytes": len(hud_bytes),
                    "sha256": _sha256_hex(hud_bytes),
                    "rights": "r-main",
                }
            ]
            hud_dir.mkdir(parents=True, exist_ok=True)
            (hud_dir / "manifest.json").write_text(json.dumps(h_manifest, indent=2) + "\n", encoding="utf-8")
            (hud_dir / "hud.json").write_bytes(hud_bytes)
            ec_ok, rep_ok = validate_pack(hud_dir, profile="community")
            self.assertEqual(ec_ok, 0, rep_ok["findings"])

            hud_obj["widgets"][2]["tickStyle"] = "script-injected"
            bad_bytes = (json.dumps(hud_obj, indent=2) + "\n").encode("utf-8")
            h_manifest["files"][0]["bytes"] = len(bad_bytes)
            h_manifest["files"][0]["sha256"] = _sha256_hex(bad_bytes)
            (hud_dir / "manifest.json").write_text(json.dumps(h_manifest, indent=2) + "\n", encoding="utf-8")
            (hud_dir / "hud.json").write_bytes(bad_bytes)
            ec_bad, _ = validate_pack(hud_dir, profile="community")
            self.assertEqual(ec_bad, 1)


if __name__ == "__main__":
    unittest.main()
