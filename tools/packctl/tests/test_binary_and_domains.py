"""Domain semantic and binary anti-bypass unit tests across scene, rider, skin, and hud."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from packctl.engine import validate_pack
from tests.fixtures_gen import (
    build_manifest,
    make_glb,
    make_hud_descriptor,
    make_png,
    make_rider_descriptor,
    make_scene_descriptor,
    make_skin_descriptor,
    write_pack_dir,
)


class TestBinaryAndDomains(unittest.TestCase):
    def test_glb_external_uri_and_unapproved_extension_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "scene_bad_glb"
            png64 = make_png(64, 64)
            bad_glb = make_glb(
                triangles=10,
                primitives=1,
                external_uri="https://evil.example/mesh.bin",
                extensions_used=["EXT_arbitrary_script"],
            )
            scene_bytes = json.dumps(make_scene_descriptor()).encode("utf-8")
            manifest = build_manifest(
                pack_type="scene",
                pack_id="cn.cyclestop.test.bad-glb",
                name_zh="非法GLB测试",
                name_en="Bad GLB Test",
                entry="scene.json",
                capabilities=["scene.render.v1"],
                files_bytes={
                    "scene.json": (scene_bytes, "application/json", "original"),
                    "assets/preview.png": (png64, "image/png", "original"),
                    "assets/road.png": (png64, "image/png", "original"),
                    "assets/arch.glb": (bad_glb, "model/gltf-binary", "original"),
                },
            )
            write_pack_dir(
                root,
                manifest,
                {"scene.json": scene_bytes, "assets/preview.png": png64, "assets/road.png": png64, "assets/arch.glb": bad_glb},
            )
            ec, rep = validate_pack(root, profile="community")
            self.assertEqual(ec, 1)
            rules = {f["ruleId"] for f in rep["findings"]}
            self.assertIn("BINARY_GLB_EXTERNAL_URI_FORBIDDEN", rules)
            self.assertIn("BINARY_GLB_UNAPPROVED_EXTENSION", rules)

    def test_scene_glb_triangle_self_report_bypass_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "scene_tri_bypass"
            png64 = make_png(64, 64)
            heavy_glb = make_glb(triangles=120, primitives=3)
            # Lies in JSON: claims only 12 triangles and 1 draw call
            scene_bytes = json.dumps(make_scene_descriptor(draw_calls=1, triangles=12)).encode("utf-8")
            manifest = build_manifest(
                pack_type="scene",
                pack_id="cn.cyclestop.test.tri-bypass",
                name_zh="三角面自报绕过测试",
                name_en="Triangle Bypass Test",
                entry="scene.json",
                capabilities=["scene.render.v1"],
                files_bytes={
                    "scene.json": (scene_bytes, "application/json", "original"),
                    "assets/preview.png": (png64, "image/png", "original"),
                    "assets/road.png": (png64, "image/png", "original"),
                    "assets/arch.glb": (heavy_glb, "model/gltf-binary", "original"),
                },
            )
            write_pack_dir(
                root,
                manifest,
                {"scene.json": scene_bytes, "assets/preview.png": png64, "assets/road.png": png64, "assets/arch.glb": heavy_glb},
            )
            ec, rep = validate_pack(root, profile="community")
            self.assertEqual(ec, 1)
            self.assertIn("BUDGET_SELF_REPORT_BYPASS_DETECTED", {f["ruleId"] for f in rep["findings"]})

    def test_scene_route_math_inconsistency_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "scene_bad_route"
            png64 = make_png(64, 64)
            glb = make_glb(triangles=12, primitives=1)
            scene = make_scene_descriptor()
            scene["segments"][0]["topology"] = "loop"
            scene["segments"][0]["loopClosureToleranceMm"] = 500
            # End elevation is 6000mm vs start 0mm -> loop closure error, plus wrong gradeBps
            scene["segments"][0]["samples"][1]["gradeBps"] = 1200
            scene_bytes = json.dumps(scene).encode("utf-8")
            manifest = build_manifest(
                pack_type="scene",
                pack_id="cn.cyclestop.test.bad-route",
                name_zh="路线数学校验测试",
                name_en="Route Math Test",
                entry="scene.json",
                capabilities=["scene.route.v1"],
                files_bytes={
                    "scene.json": (scene_bytes, "application/json", "original"),
                    "assets/preview.png": (png64, "image/png", "original"),
                    "assets/road.png": (png64, "image/png", "original"),
                    "assets/arch.glb": (glb, "model/gltf-binary", "original"),
                },
            )
            write_pack_dir(
                root,
                manifest,
                {"scene.json": scene_bytes, "assets/preview.png": png64, "assets/road.png": png64, "assets/arch.glb": glb},
            )
            ec, rep = validate_pack(root, profile="community")
            self.assertEqual(ec, 1)
            rules = {f["ruleId"] for f in rep["findings"]}
            self.assertIn("SCENE_ROUTE_GRADE_INCONSISTENT", rules)
            self.assertIn("SCENE_LOOP_CLOSURE_EXCEEDED", rules)

    def test_rider_bone_tier_limit_and_downgrade_pass(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            png64 = make_png(64, 64)
            lod0 = make_glb(triangles=24, primitives=2, joint_count=11)
            # Case A: 0 LODs WITH allowHostNonSelfDowngrade=True should PASS
            rider = make_rider_descriptor()
            rider["lods"] = []
            rider["concurrency"]["lodCount"] = 0
            rider["concurrency"]["allowHostNonSelfDowngrade"] = True
            rbytes = json.dumps(rider).encode("utf-8")
            manifest = build_manifest(
                pack_type="rider",
                pack_id="cn.cyclestop.test.rider-downgrade",
                name_zh="非自身降级允许测试",
                name_en="Rider Non-Self Downgrade Test",
                entry="rider.json",
                capabilities=["rider.render.v1"],
                files_bytes={
                    "rider.json": (rbytes, "application/json", "original"),
                    "assets/preview.png": (png64, "image/png", "original"),
                    "assets/kit.png": (png64, "image/png", "original"),
                    "assets/rider_lod0.glb": (lod0, "model/gltf-binary", "original"),
                },
            )
            root = Path(tmp) / "rider_ok"
            write_pack_dir(root, manifest, {"rider.json": rbytes, "assets/preview.png": png64, "assets/kit.png": png64, "assets/rider_lod0.glb": lod0})
            ec, rep = validate_pack(root, profile="community")
            self.assertEqual(ec, 0, rep["findings"])

            # Case B: 85 bones in standard tier (limit 80) -> REJECT
            for i in range(74):
                rider["bones"].append(
                    {"id": f"extraBone{i}", "parentIndex": 1, "localPositionM": [0.0, 0.01, 0.0], "localRotationQuat": [0.0, 0.0, 0.0, 1.0]}
                )
            rider["budget"]["boneCount"] = len(rider["bones"])
            rbytes2 = json.dumps(rider).encode("utf-8")
            manifest2 = build_manifest(
                pack_type="rider",
                pack_id="cn.cyclestop.test.rider-bones",
                name_zh="骨骼超限测试",
                name_en="Rider Bones Limit Test",
                entry="rider.json",
                capabilities=["rider.render.v1"],
                files_bytes={
                    "rider.json": (rbytes2, "application/json", "original"),
                    "assets/preview.png": (png64, "image/png", "original"),
                    "assets/kit.png": (png64, "image/png", "original"),
                    "assets/rider_lod0.glb": (lod0, "model/gltf-binary", "original"),
                },
            )
            root2 = Path(tmp) / "rider_over_bones"
            write_pack_dir(root2, manifest2, {"rider.json": rbytes2, "assets/preview.png": png64, "assets/kit.png": png64, "assets/rider_lod0.glb": lod0})
            ec2, rep2 = validate_pack(root2, profile="community")
            self.assertEqual(ec2, 1)
            self.assertIn("BUDGET_RIDER_BONES_EXCEEDED", {f["ruleId"] for f in rep2["findings"]})

    def test_skin_contrast_and_key_limit_and_font_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            skin = make_skin_descriptor()
            skin["modes"]["light"]["text.primary"] = "#AAAAAA"  # Low contrast on #FFFFFF
            for i in range(125):
                skin["modes"]["light"][f"chart.series{i}"] = "#112233"
            sbytes = json.dumps(skin).encode("utf-8")
            manifest = build_manifest(
                pack_type="skin",
                pack_id="cn.cyclestop.test.skin-limits",
                name_zh="皮肤对比度与键数超限测试",
                name_en="Skin Contrast and Key Limit Test",
                entry="skin.json",
                capabilities=["skin.tokens.v1"],
                files_bytes={
                    "skin.json": (sbytes, "application/json", "original"),
                    "assets/custom.ttf": (b"not-allowed-font", "text/plain", "original"),
                },
            )
            root = Path(tmp) / "skin_bad"
            write_pack_dir(root, manifest, {"skin.json": sbytes, "assets/custom.ttf": b"not-allowed-font"})
            ec, rep = validate_pack(root, profile="community")
            self.assertEqual(ec, 1)
            rules = {f["ruleId"] for f in rep["findings"]}
            self.assertIn("SKIN_TEXT_CONTRAST_TOO_LOW", rules)
            self.assertIn("BUDGET_SKIN_SEMANTIC_KEYS_EXCEEDED", rules)
            self.assertIn("INERT_FORBIDDEN_EXTENSION", rules)

    def test_hud_optional_speed_allowed_and_widget_cap_enforced(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            # Valid HUD WITHOUT optional speedKmh should PASS
            hud = make_hud_descriptor()
            hud["telemetryContract"]["optionalFields"] = []
            hud["widgets"] = [w for w in hud["widgets"] if w.get("bind") != "speedKmh"]
            hbytes = json.dumps(hud).encode("utf-8")
            manifest = build_manifest(
                pack_type="hud",
                pack_id="cn.cyclestop.test.hud-no-speed",
                name_zh="无可选速度HUD测试",
                name_en="HUD Without Optional Speed Test",
                entry="hud.json",
                capabilities=["hud.read.v1"],
                files_bytes={"hud.json": (hbytes, "application/json", "original")},
            )
            root = Path(tmp) / "hud_ok"
            write_pack_dir(root, manifest, {"hud.json": hbytes})
            ec, rep = validate_pack(root, profile="community")
            self.assertEqual(ec, 0, rep["findings"])

            # HUD with 17 widgets and >1ms main thread -> REJECT
            hud2 = make_hud_descriptor()
            hud2["performance"]["estimatedMainThreadP95Ms"] = 1.5
            hud2["widgets"] = [
                {"id": f"w-{i}", "kind": "number", "bind": "elapsedSec" if i == 0 else "powerW", "slot": "aux", "grid": {"col": i % 12, "row": i // 12, "colSpan": 1, "rowSpan": 1}}
                for i in range(17)
            ]
            hbytes2 = json.dumps(hud2).encode("utf-8")
            manifest2 = build_manifest(
                pack_type="hud",
                pack_id="cn.cyclestop.test.hud-17",
                name_zh="超16图元HUD测试",
                name_en="HUD Over 16 Widgets Test",
                entry="hud.json",
                capabilities=["hud.read.v1"],
                files_bytes={"hud.json": (hbytes2, "application/json", "original")},
            )
            root2 = Path(tmp) / "hud_bad"
            write_pack_dir(root2, manifest2, {"hud.json": hbytes2})
            ec2, rep2 = validate_pack(root2, profile="community")
            self.assertEqual(ec2, 1)
            rules2 = {f["ruleId"] for f in rep2["findings"]}
            self.assertIn("BUDGET_HUD_WIDGET_COUNT_EXCEEDED", rules2)
            self.assertIn("BUDGET_HUD_MAIN_THREAD_EXCEEDED", rules2)


if __name__ == "__main__":
    unittest.main()
