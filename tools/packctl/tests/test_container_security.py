"""Container security tests: symlinks, collisions, zip bombs, checksums, size limits, strict JSON."""

from __future__ import annotations

import json
import os
import tempfile
import unittest
import zipfile
from pathlib import Path

from packctl.engine import validate_pack
from tests.fixtures_gen import build_manifest, make_skin_descriptor, write_pack_dir


class TestContainerSecurity(unittest.TestCase):
    def test_os_symlink_in_directory_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "pack"
            skin_bytes = json.dumps(make_skin_descriptor()).encode("utf-8")
            manifest = build_manifest(
                pack_type="skin",
                pack_id="cn.cyclestop.test.os-symlink",
                name_zh="软链测试",
                name_en="OS Symlink Test",
                entry="skin.json",
                capabilities=["skin.tokens.v1"],
                files_bytes={"skin.json": (skin_bytes, "application/json", "original")},
            )
            write_pack_dir(root, manifest, {"skin.json": skin_bytes})
            outside = Path(tmp) / "secret.txt"
            outside.write_text("do-not-read", encoding="utf-8")
            os.symlink(outside, root / "escape.txt")

            exit_code, report = validate_pack(root, profile="community")
            self.assertEqual(exit_code, 1)
            self.assertIn("CONTAINER_SYMLINK_FORBIDDEN", {f["ruleId"] for f in report["findings"]})

    def test_case_and_unicode_nfc_nfd_collisions_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            zpath = Path(tmp) / "collision.zip"
            with zipfile.ZipFile(zpath, "w") as zf:
                zf.writestr("manifest.json", "{}")
                zf.writestr("assets/Road.png", b"a")
                zf.writestr("assets/road.png", b"b")
            exit_code, report = validate_pack(zpath, profile="community")
            self.assertEqual(exit_code, 1)
            self.assertIn("PATH_COLLISION_FORBIDDEN", {f["ruleId"] for f in report["findings"]})

            zpath2 = Path(tmp) / "unicode_collision.zip"
            with zipfile.ZipFile(zpath2, "w") as zf:
                zf.writestr("manifest.json", "{}")
                zf.writestr("assets/caf\u00e9.txt", b"a")
                zf.writestr("assets/cafe\u0301.txt", b"b")
            exit_code2, report2 = validate_pack(zpath2, profile="community")
            self.assertEqual(exit_code2, 1)
            self.assertIn("PATH_COLLISION_FORBIDDEN", {f["ruleId"] for f in report2["findings"]})

    def test_zip_bomb_high_compression_ratio_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            zpath = Path(tmp) / "bomb.zip"
            with zipfile.ZipFile(zpath, "w", compression=zipfile.ZIP_DEFLATED) as zf:
                zf.writestr("manifest.json", "{}")
                # 1 MiB of zeroes compresses to ~1 KiB (> 500x ratio)
                zf.writestr("bomb.txt", b"\x00" * (1024 * 1024))
            exit_code, report = validate_pack(zpath, profile="community")
            self.assertEqual(exit_code, 1)
            self.assertIn("CONTAINER_ZIP_BOMB_RATIO", {f["ruleId"] for f in report["findings"]})

    def test_undeclared_file_and_sha256_tampering_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "pack"
            skin_bytes = json.dumps(make_skin_descriptor()).encode("utf-8")
            manifest = build_manifest(
                pack_type="skin",
                pack_id="cn.cyclestop.test.tamper",
                name_zh="篡改测试",
                name_en="Tamper Test",
                entry="skin.json",
                capabilities=["skin.tokens.v1"],
                files_bytes={"skin.json": (skin_bytes, "application/json", "original")},
            )
            write_pack_dir(root, manifest, {"skin.json": skin_bytes})
            # Tamper file content with same length & add undeclared file
            (root / "skin.json").write_bytes(skin_bytes.replace(b"#FFFFFF", b"#FFFFFE"))
            (root / "extra.txt").write_text("undeclared", encoding="utf-8")

            exit_code, report = validate_pack(root, profile="community")
            self.assertEqual(exit_code, 1)
            rules = {f["ruleId"] for f in report["findings"]}
            self.assertIn("CHECKSUM_SHA256_MISMATCH", rules)
            self.assertIn("FILES_UNDECLARED_FILE_FORBIDDEN", rules)

    def test_non_finite_json_and_utf8_bom_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "nan_pack"
            root.mkdir()
            (root / "manifest.json").write_bytes(b'{"a": NaN}')
            ec1, rep1 = validate_pack(root, profile="community")
            self.assertEqual(ec1, 1)
            self.assertIn("JSON_NON_FINITE_NUMBER", {f["ruleId"] for f in rep1["findings"]})

            root2 = Path(tmp) / "bom_pack"
            root2.mkdir()
            (root2 / "manifest.json").write_bytes(b"\xef\xbb\xbf{}")
            ec2, rep2 = validate_pack(root2, profile="community")
            self.assertEqual(ec2, 1)
            self.assertIn("JSON_UTF8_BOM_FORBIDDEN", {f["ruleId"] for f in rep2["findings"]})

    def test_skin_uncompressed_size_cap_enforced(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "big_skin"
            skin_bytes = json.dumps(make_skin_descriptor()).encode("utf-8")
            big_txt = ("A" * (1024 * 1024 + 2048)).encode("utf-8")
            manifest = build_manifest(
                pack_type="skin",
                pack_id="cn.cyclestop.test.big-skin",
                name_zh="超限皮肤",
                name_en="Oversized Skin",
                entry="skin.json",
                capabilities=["skin.tokens.v1"],
                files_bytes={
                    "skin.json": (skin_bytes, "application/json", "original"),
                    "LICENSES/extra.txt": (big_txt, "text/plain", "original"),
                },
            )
            write_pack_dir(root, manifest, {"skin.json": skin_bytes, "LICENSES/extra.txt": big_txt})
            ec, rep = validate_pack(root, profile="community")
            self.assertEqual(ec, 1)
            self.assertIn("BUDGET_UNCOMPRESSED_SIZE_EXCEEDED", {f["ruleId"] for f in rep["findings"]})


if __name__ == "__main__":
    unittest.main()
