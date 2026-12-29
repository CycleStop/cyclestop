"""Unit tests for shared synthetic route math, demo pack generator, and prepare_demo_packs.py."""

from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
PREPARE_SCRIPT = REPO_ROOT / "scripts" / "prepare_demo_packs.py"
GENERATE_SCRIPT = REPO_ROOT / "scripts" / "generate_demo_packs.py"
DEMO_ROOT = REPO_ROOT / "content" / "demo"


class TestDemoPacksAndPrepareScript(unittest.TestCase):
    def _run(self, script: Path, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, str(script), *args],
            capture_output=True,
            text=True,
            check=False,
        )

    def test_prepare_five_packs_index_layout_and_v2_segments(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "open-packs"
            res = self._run(PREPARE_SCRIPT, "--out", str(out_dir), "--root", str(DEMO_ROOT))
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)

            index = json.loads((out_dir / "index.json").read_text(encoding="utf-8"))
            self.assertEqual(index["schemaVersion"], "0.1.0")
            packs = index["packs"]
            self.assertEqual(len(packs), 5)
            paths = [p["path"] for p in packs]
            self.assertEqual(
                paths,
                ["scene/short-climb", "scene/hairpins", "rider/basic", "skin/slate", "hud/minimal"],
            )

            for p in packs:
                self.assertEqual(p["source"], "demo")
                self.assertTrue(p["digest"].startswith("sha256:"))
                self.assertEqual(p["manifest"]["author"]["name"], "CycleStop Contributors")
                self.assertEqual(p["manifest"]["license"], "Apache-2.0")
                self.assertEqual(p["manifest"]["contributors"], [])
                staged_pack_dir = out_dir / "packs" / p["path"]
                self.assertTrue((staged_pack_dir / "manifest.json").is_file())
                self.assertTrue((staged_pack_dir / p["manifest"]["entry"]).is_file())
                if p["manifest"]["type"] == "scene":
                    self.assertIn("segmentId", p)
                    seg_file = out_dir / "segments" / f"{p['segmentId']}.json"
                    self.assertTrue(seg_file.is_file())
                    seg_doc = json.loads(seg_file.read_text(encoding="utf-8"))
                    self.assertEqual(seg_doc["schemaVersion"], 2)
                    self.assertEqual(seg_doc["id"], p["segmentId"])
                    self.assertFalse(seg_doc["geoAnchor"]["hasRealGeoPath"])
                    self.assertNotIn("worldBinding", seg_doc)
                    self.assertTrue(seg_doc["contentHash"].startswith("sha256:"))
                else:
                    self.assertNotIn("segmentId", p)

            self.assertEqual(packs[0]["segmentId"], "csp-synth-short-climb")
            self.assertEqual(packs[1]["segmentId"], "csp-synth-alpine-hairpins")

            # Verify byte-for-byte verbatim root THIRD_PARTY_NOTICES.generated.txt + key notices
            root_notices_path = REPO_ROOT / "THIRD_PARTY_NOTICES.generated.txt"
            root_notices_bytes = root_notices_path.read_bytes()
            out_notices_bytes = (out_dir / "THIRD_PARTY_NOTICES.generated.txt").read_bytes()
            self.assertEqual(out_notices_bytes, root_notices_bytes)
            self.assertIn(b"Public SBOM: sbom-public.cdx.json", out_notices_bytes)
            out_notices_text = out_notices_bytes.decode("utf-8")
            self.assertIn("UniFFI", out_notices_text)
            self.assertIn("Chromium", out_notices_text)
            self.assertIn("JNA", out_notices_text)

            # Verify 4-domain demo pack attribution file is preserved separately
            pack_attr_text = (out_dir / "PACK_ATTRIBUTIONS.generated.txt").read_text(encoding="utf-8")
            self.assertIn("CycleStop Contributors", pack_attr_text)
            self.assertIn("Apache-2.0", pack_attr_text)
            for rel_path in ("scene/short-climb", "scene/hairpins", "rider/basic", "skin/slate", "hud/minimal"):
                self.assertIn(rel_path, pack_attr_text)

    def test_optional_hairpins_removable_and_unrelated_files_preserved(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root_copy = Path(tmp) / "demo-root"
            shutil.copytree(DEMO_ROOT, root_copy)
            out_dir = Path(tmp) / "out"
            out_dir.mkdir(parents=True)
            unrelated = out_dir / "unrelated-host-file.txt"
            unrelated.write_text("keep-me-intact\n", encoding="utf-8")

            # First stage all 5
            res5 = self._run(PREPARE_SCRIPT, "--out", str(out_dir), "--root", str(root_copy))
            self.assertEqual(res5.returncode, 0, res5.stdout + res5.stderr)
            self.assertTrue((out_dir / "packs" / "scene" / "hairpins").is_dir())
            self.assertTrue((out_dir / "segments" / "csp-synth-alpine-hairpins.json").is_file())

            # Remove optional second scene and re-run
            shutil.rmtree(root_copy / "scene" / "hairpins")
            res4 = self._run(PREPARE_SCRIPT, "--out", str(out_dir), "--root", str(root_copy))
            self.assertEqual(res4.returncode, 0, res4.stdout + res4.stderr)

            index = json.loads((out_dir / "index.json").read_text(encoding="utf-8"))
            self.assertEqual(
                [p["path"] for p in index["packs"]],
                ["scene/short-climb", "rider/basic", "skin/slate", "hud/minimal"],
            )
            self.assertFalse((out_dir / "packs" / "scene" / "hairpins").exists())
            self.assertFalse((out_dir / "segments" / "csp-synth-alpine-hairpins.json").exists())
            # Unrelated file MUST survive untouched
            self.assertEqual(unrelated.read_text(encoding="utf-8"), "keep-me-intact\n")

    def test_missing_required_base_pack_is_rejected(self) -> None:
        for required_rel in ("scene/short-climb", "rider/basic", "skin/slate", "hud/minimal"):
            with self.subTest(missing=required_rel):
                with tempfile.TemporaryDirectory() as tmp:
                    root_copy = Path(tmp) / "demo-root"
                    shutil.copytree(DEMO_ROOT, root_copy)
                    shutil.rmtree(root_copy / required_rel)
                    out_dir = Path(tmp) / "out"
                    res = self._run(PREPARE_SCRIPT, "--out", str(out_dir), "--root", str(root_copy))
                    self.assertNotEqual(res.returncode, 0)
                    self.assertFalse((out_dir / "index.json").exists())

    def test_missing_root_notices_fails_explicitly(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "out"
            missing_notices = Path(tmp) / "does-not-exist-notices.txt"
            res = self._run(
                PREPARE_SCRIPT,
                "--out",
                str(out_dir),
                "--root",
                str(DEMO_ROOT),
                "--notices-source",
                str(missing_notices),
            )
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("Missing required root third-party notices file", res.stderr)
            self.assertFalse((out_dir / "THIRD_PARTY_NOTICES.generated.txt").exists())
            self.assertFalse((out_dir / "index.json").exists())

    def test_divergent_scene_grade_elevation_or_heading_same_distance_is_rejected(self) -> None:
        def _resign_scene(pack_dir: Path, scene_doc: dict) -> None:
            scene_bytes = (json.dumps(scene_doc, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
            (pack_dir / "scene.json").write_bytes(scene_bytes)
            manifest = json.loads((pack_dir / "manifest.json").read_text(encoding="utf-8"))
            for frec in manifest["files"]:
                if frec["path"] == "scene.json":
                    frec["bytes"] = len(scene_bytes)
                    frec["sha256"] = hashlib.sha256(scene_bytes).hexdigest()
            (pack_dir / "manifest.json").write_text(
                json.dumps(manifest, indent=2, ensure_ascii=False) + "\n",
                encoding="utf-8",
            )

        # Case 1: Same 1500m total distance, but grade/elevation changed from 5.8% to 8.0%
        with tempfile.TemporaryDirectory() as tmp:
            root_copy = Path(tmp) / "demo-root"
            shutil.copytree(DEMO_ROOT, root_copy)
            sc_dir = root_copy / "scene" / "short-climb"
            scene_doc = json.loads((sc_dir / "scene.json").read_text(encoding="utf-8"))
            seg = scene_doc["segments"][0]
            for s in seg["samples"]:
                s["elevationMm"] = round((s["distanceMm"] * 800) / 10000.0)
                s["gradeBps"] = 800
            seg["totalAscentMm"] = seg["samples"][-1]["elevationMm"]
            seg["maxGradeBps"] = 800
            _resign_scene(sc_dir, scene_doc)

            out_dir = Path(tmp) / "out"
            res = self._run(PREPARE_SCRIPT, "--out", str(out_dir), "--root", str(root_copy))
            self.assertNotEqual(res.returncode, 0, "Expected mismatch rejection for altered grade/elevation")
            self.assertFalse((out_dir / "index.json").exists())

        # Case 2: Same 1500m distance/elevation/grade, but altered headingUrad
        with tempfile.TemporaryDirectory() as tmp:
            root_copy = Path(tmp) / "demo-root"
            shutil.copytree(DEMO_ROOT, root_copy)
            sc_dir = root_copy / "scene" / "short-climb"
            scene_doc = json.loads((sc_dir / "scene.json").read_text(encoding="utf-8"))
            scene_doc["segments"][0]["samples"][10]["headingUrad"] = 250_000
            _resign_scene(sc_dir, scene_doc)

            out_dir = Path(tmp) / "out"
            res = self._run(PREPARE_SCRIPT, "--out", str(out_dir), "--root", str(root_copy))
            self.assertNotEqual(res.returncode, 0, "Expected mismatch rejection for altered headingUrad")
            self.assertIn("headingUrad", res.stderr)
            self.assertFalse((out_dir / "index.json").exists())

    def test_refuses_writing_inside_root(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root_copy = Path(tmp) / "demo-root"
            shutil.copytree(DEMO_ROOT, root_copy)
            res = self._run(PREPARE_SCRIPT, "--out", str(root_copy / "nested-out"), "--root", str(root_copy))
            self.assertNotEqual(res.returncode, 0)

    def test_deterministic_regeneration_and_zero_copied_binary_hashes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            regen = Path(tmp) / "regen"
            res = self._run(GENERATE_SCRIPT, "--root", str(regen))
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)

            # Byte-for-byte deterministic against checked-in content/demo
            demo_files = sorted(p.relative_to(DEMO_ROOT).as_posix() for p in DEMO_ROOT.rglob("*") if p.is_file())
            regen_files = sorted(p.relative_to(regen).as_posix() for p in regen.rglob("*") if p.is_file())
            self.assertEqual(demo_files, regen_files)
            for rel in demo_files:
                self.assertEqual(
                    (DEMO_ROOT / rel).read_bytes(),
                    (regen / rel).read_bytes(),
                    f"Non-deterministic output in {rel}",
                )

            # Ensure zero binary asset hash overlap with test vectors or desktop resources
            demo_bin_hashes = {
                hashlib.sha256((DEMO_ROOT / rel).read_bytes()).hexdigest()
                for rel in demo_files
                if rel.endswith((".glb", ".png", ".jpg", ".jpeg", ".webp"))
            }
            vectors_dir = REPO_ROOT / "spec" / "asset-packs" / "v0.1" / "vectors"
            for vec_file in vectors_dir.rglob("*"):
                if vec_file.is_file() and vec_file.suffix.lower() in {".glb", ".png", ".jpg", ".jpeg", ".webp"}:
                    h = hashlib.sha256(vec_file.read_bytes()).hexdigest()
                    self.assertNotIn(h, demo_bin_hashes, f"Copied vector binary detected: {vec_file}")

    def test_compile_segment_shared_pure_math_parity_and_guards(self) -> None:
        import importlib.util

        spec = importlib.util.spec_from_file_location("compile_segment", REPO_ROOT / "scripts" / "compile_segment.py")
        assert spec is not None and spec.loader is not None
        cs = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cs)

        expected_hashes = {
            "short-climb": "sha256:1d31a3f392f01a2896f42ba748a49c2a5c44e7222771ee36f9d40728bb4f9912",
            "alpine-hairpins": "sha256:1e44ac4759536eb1c3d8e40a769a4e2cb806d7607db665f53fbed3af1073a3e1",
        }
        for preset, expected_hash in expected_hashes.items():
            signed = cs.with_hash(cs.synthetic(preset, {}))
            self.assertEqual(signed["contentHash"], expected_hash)
            self.assertFalse(signed["geoAnchor"]["hasRealGeoPath"])
            self.assertEqual(signed["geoAnchor"]["originLatDeg"], 0)
            self.assertEqual(signed["geoAnchor"]["originLonDeg"], 0)
            self.assertNotIn("worldBinding", signed)

        with self.assertRaises(ValueError):
            cs.synthetic("short-climb", {"startGate": {"lat": 30.0, "lon": 120.0}})
        with self.assertRaises(ValueError):
            cs.synthetic("unknown-preset", {})


if __name__ == "__main__":
    unittest.main()
