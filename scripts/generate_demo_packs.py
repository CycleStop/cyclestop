#!/usr/bin/env python3.12
"""Generate the five original CycleStop Open Asset Pack v0.1 demo packs into content/demo/.

All geometry, textures, tokens, and HUD descriptors are procedurally created from scratch
under Apache-2.0 with attribution to "CycleStop Contributors" (no fabricated personal names,
no copied proprietary assets, no real-world geo coordinates).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import random
import sys
from pathlib import Path
from typing import Any, Dict, List, Tuple

REPO_ROOT = Path(__file__).resolve().parents[1]
SCRIPTS_LIB = REPO_ROOT / "scripts" / "lib"
if str(SCRIPTS_LIB) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_LIB))

from procedural_assets import (  # noqa: E402
    MeshBuilder,
    build_glb_from_mesh,
    render_rider_preview_png,
    render_road_albedo_png,
    render_scene_preview_png,
    render_sky_gradient_png,
    render_tint_texture_png,
)
from synthetic_route_math import build_scene_route_geometry  # noqa: E402


def _sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _json_bytes(obj: Dict[str, Any]) -> bytes:
    return (json.dumps(obj, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def _base_attribution(contribution_note: str) -> Dict[str, Any]:
    return {
        "author": {
            "name": "CycleStop Contributors",
            "id": "cyclestop-contributors",
            "role": "maintainer",
            "homepage": "https://cyclestop.cn",
            "repository": "https://github.com/CycleStop/cyclestop",
        },
        "contributors": [],
        "homepage": "https://cyclestop.cn",
        "repository": "https://github.com/CycleStop/cyclestop",
        "contributionNote": contribution_note,
        "license": "Apache-2.0",
        "rights": [
            {
                "id": "original",
                "source": "original",
                "holder": "CycleStop Contributors",
                "license": "Apache-2.0",
                "redistributionScope": "open-source-tree",
                "attributionText": "Copyright 2026 CycleStop Contributors (Apache-2.0)",
            }
        ],
    }


def _build_manifest(
    *,
    pack_type: str,
    pack_id: str,
    name_zh: str,
    name_en: str,
    desc_zh: str,
    desc_en: str,
    entry: str,
    capabilities: List[str],
    contribution_note: str,
    files: Dict[str, Tuple[bytes, str]],
) -> Dict[str, Any]:
    attr = _base_attribution(contribution_note)
    file_entries = []
    for rel_path in sorted(files.keys()):
        raw, media_type = files[rel_path]
        file_entries.append(
            {
                "path": rel_path,
                "mediaType": media_type,
                "bytes": len(raw),
                "sha256": _sha256_hex(raw),
                "rights": "original",
            }
        )
    return {
        "schemaVersion": "0.1.0",
        "type": pack_type,
        "id": pack_id,
        "version": "0.1.0",
        "engineApi": ">=1.0.0 <2.0.0",
        "name": {"zh-CN": name_zh, "en": name_en},
        "description": {"zh-CN": desc_zh, "en": desc_en},
        "entry": entry,
        "targetZone": "community",
        "capabilities": capabilities,
        "files": file_entries,
        **attr,
    }


def _write_pack(target_dir: Path, manifest: Dict[str, Any], files: Dict[str, Tuple[bytes, str]]) -> None:
    target_dir.mkdir(parents=True, exist_ok=True)
    # Remove only stale files inside this pack directory before writing exact inventory
    expected = {"manifest.json", *files.keys()}
    for existing in sorted(target_dir.rglob("*"), reverse=True):
        if existing.is_file():
            rel = existing.relative_to(target_dir).as_posix()
            if rel not in expected:
                existing.unlink()
    for rel_path, (raw, _) in files.items():
        dst = target_dir / rel_path
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(raw)
    (target_dir / "manifest.json").write_bytes(_json_bytes(manifest))


# ---------------------------------------------------------------------------
# 1 & 2. Procedural Scene Packs (short-climb & hairpins)
# ---------------------------------------------------------------------------

def _make_road_strip_glb(name: str, length_m: float = 20.0, width_m: float = 6.2) -> Tuple[bytes, int, int]:
    mb = MeshBuilder()
    # Flat crowned asphalt slab with raised subtle curb shoulders
    mb.add_box((0.0, -0.06, 0.0), (width_m, 0.12, length_m))
    mb.add_box((-width_m * 0.5 - 0.18, 0.02, 0.0), (0.36, 0.14, length_m))
    mb.add_box((width_m * 0.5 + 0.18, 0.02, 0.0), (0.36, 0.14, length_m))
    return build_glb_from_mesh(mb, name=name, base_color_rgba=(0.24, 0.27, 0.31, 1.0), roughness=0.88, metallic=0.0)


def _make_conifer_glb(name: str, *, tall: bool = False) -> Tuple[bytes, int, int]:
    mb = MeshBuilder()
    trunk_h = 2.4 if tall else 1.8
    mb.add_frustum_y((0.0, 0.0, 0.0), 0.22, 0.14, trunk_h, segments=6)
    tiers = [(trunk_h - 0.3, 1.65, 2.8), (trunk_h + 1.4, 1.25, 2.5), (trunk_h + 2.9, 0.82, 2.1)] if tall else [
        (trunk_h - 0.2, 1.85, 2.2), (trunk_h + 1.1, 1.35, 1.9), (trunk_h + 2.2, 0.85, 1.6)
    ]
    for base_y, rad, h in tiers:
        mb.add_frustum_y((0.0, base_y, 0.0), rad, 0.0, h, segments=7)
    color = (0.15, 0.31, 0.25, 1.0) if tall else (0.18, 0.36, 0.24, 1.0)
    return build_glb_from_mesh(mb, name=name, base_color_rgba=color, roughness=0.9, metallic=0.0)


def _make_boulder_glb(name: str, radius: float, seed: int) -> Tuple[bytes, int, int]:
    mb = MeshBuilder()
    mb.add_faceted_rock((0.0, radius * 0.35, 0.0), radius, seed)
    return build_glb_from_mesh(mb, name=name, base_color_rgba=(0.44, 0.48, 0.52, 1.0), roughness=0.92, metallic=0.02)


def _make_arch_glb(name: str, span_m: float = 7.4, height_m: float = 4.6) -> Tuple[bytes, int, int]:
    mb = MeshBuilder()
    half = span_m * 0.5
    mb.add_box((-half, height_m * 0.5, 0.0), (0.42, height_m, 0.42))
    mb.add_box((half, height_m * 0.5, 0.0), (0.42, height_m, 0.42))
    mb.add_box((0.0, height_m - 0.32, 0.0), (span_m + 0.5, 0.64, 0.48))
    return build_glb_from_mesh(mb, name=name, base_color_rgba=(0.12, 0.58, 0.82, 1.0), roughness=0.45, metallic=0.18)


def _estimate_png_vram(width: int, height: int) -> int:
    return int(round(width * height * 4 * (4.0 / 3.0)))


def generate_scene_pack(root_dir: Path, preset_key: str) -> None:
    geom = build_scene_route_geometry(preset_key, step_m=5)
    spec = geom["spec"]
    is_hairpins = preset_key == "alpine-hairpins"
    pack_dir = root_dir / spec.pack_rel_path
    rng = random.Random(spec.seed)

    # Procedural GLBs
    road_name = "assets/alpine_road.glb" if is_hairpins else "assets/road_strip.glb"
    tree_name = "assets/alpine_spruce.glb" if is_hairpins else "assets/pine_tree.glb"
    rock_name = "assets/granite_crag.glb" if is_hairpins else "assets/boulder.glb"
    arch_name = "assets/hairpin_marker.glb" if is_hairpins else "assets/start_arch.glb"

    road_glb, road_tris, road_dcs = _make_road_strip_glb("alpine_road" if is_hairpins else "road_strip")
    tree_glb, tree_tris, tree_dcs = _make_conifer_glb("alpine_spruce" if is_hairpins else "pine_tree", tall=is_hairpins)
    rock_glb, rock_tris, rock_dcs = _make_boulder_glb("granite_crag" if is_hairpins else "boulder", 1.35 if is_hairpins else 1.05, spec.seed)
    arch_glb, arch_tris, arch_dcs = _make_arch_glb("hairpin_marker" if is_hairpins else "start_arch")

    mesh_stats = {
        road_name: (road_tris, road_dcs, len(road_glb)),
        tree_name: (tree_tris, tree_dcs, len(tree_glb)),
        rock_name: (rock_tris, rock_dcs, len(rock_glb)),
        arch_name: (arch_tris, arch_dcs, len(arch_glb)),
    }

    # Procedural textures & preview card (no EXIF/GPS)
    road_tex_name = "assets/alpine_road_albedo.png" if is_hairpins else "assets/road_albedo.png"
    sky_tex_name = "assets/alpine_sky.png" if is_hairpins else "assets/sky_gradient.png"

    road_png = render_road_albedo_png(
        256,
        256,
        asphalt_rgb=(64, 70, 82) if is_hairpins else (56, 64, 76),
        seed=spec.seed + 1,
    )
    sky_png = render_sky_gradient_png(
        256,
        128,
        zenith_rgb=(32, 72, 146) if is_hairpins else (48, 102, 168),
        horizon_rgb=(196, 218, 240) if is_hairpins else (182, 214, 236),
        ground_rgb=(82, 92, 100) if is_hairpins else (70, 92, 74),
    )
    preview_png = render_scene_preview_png(
        geom["samples"],
        width=512,
        height=288,
        zenith_rgb=(28, 66, 138) if is_hairpins else (40, 92, 156),
        horizon_rgb=(194, 216, 238) if is_hairpins else (180, 212, 234),
        ridge_far_rgb=(82, 102, 128) if is_hairpins else (72, 104, 120),
        ridge_near_rgb=(64, 78, 92) if is_hairpins else (52, 86, 72),
        ground_rgb=(74, 84, 92) if is_hairpins else (62, 88, 66),
        hairpin_motif=is_hairpins,
        seed=spec.seed,
    )

    # Deterministic relative instances along the route centerline
    rel_xyz = geom["relativeXyz"]
    instances: List[Dict[str, Any]] = []
    start_p = rel_xyz[0]
    end_p = rel_xyz[-1]
    instances.append(
        {
            "id": "arch-start",
            "meshPath": arch_name,
            "materialId": "road-surface",
            "positionM": [start_p[0], start_p[1], start_p[2]],
            "rotationDeg": [0.0, 90.0, 0.0],
            "scale": [1.0, 1.0, 1.0],
        }
    )
    instances.append(
        {
            "id": "arch-finish",
            "meshPath": arch_name,
            "materialId": "road-surface",
            "positionM": [end_p[0], end_p[1], end_p[2]],
            "rotationDeg": [0.0, 90.0, 0.0],
            "scale": [1.0, 1.0, 1.0],
        }
    )

    # Place deterministic procedural road, tree, and rock props within mobile budget
    sample_stride = max(1, (len(rel_xyz) - 1) // 18)
    for k in range(18):
        idx = min(len(rel_xyz) - 1, k * sample_stride + 2)
        px, py, pz = rel_xyz[idx]
        heading_deg = round(geom["samples"][idx]["headingUrad"] / 1_000_000.0 * 180.0 / math.pi, 2)
        if k % 3 == 0:
            instances.append(
                {
                    "id": f"road-seg-{k:02d}",
                    "meshPath": road_name,
                    "materialId": "road-surface",
                    "positionM": [px, py, pz],
                    "rotationDeg": [0.0, heading_deg, 0.0],
                    "scale": [1.0, 1.0, 1.0],
                }
            )
        side = -1.0 if k % 2 == 0 else 1.0
        lateral = side * (6.2 + rng.uniform(0.6, 3.8))
        sc = round(rng.uniform(0.85, 1.25), 2)
        instances.append(
            {
                "id": f"tree-{k:02d}",
                "meshPath": tree_name,
                "positionM": [round(px, 2), round(py, 2), round(pz + lateral, 2)],
                "rotationDeg": [0.0, round(rng.uniform(0.0, 360.0), 1), 0.0],
                "scale": [sc, sc, sc],
            }
        )
        if k % 2 == 0:
            rock_lat = -side * (5.2 + rng.uniform(0.8, 3.0))
            rsc = round(rng.uniform(0.75, 1.35), 2)
            instances.append(
                {
                    "id": f"rock-{k:02d}",
                    "meshPath": rock_name,
                    "positionM": [round(px, 2), round(py, 2), round(pz + rock_lat, 2)],
                    "rotationDeg": [0.0, round(rng.uniform(0.0, 360.0), 1), 0.0],
                    "scale": [rsc, rsc, rsc],
                }
            )

    # Landmarks along the route
    landmarks: List[Dict[str, Any]] = [
        {
            "id": "start-gate",
            "segmentId": spec.segment_id,
            "distanceMm": 0,
            "lateralOffsetMm": 0,
            "kind": "start-arch",
            "meshPath": arch_name,
        },
        {
            "id": "finish-gate",
            "segmentId": spec.segment_id,
            "distanceMm": geom["endDistanceMm"],
            "lateralOffsetMm": 0,
            "kind": "finish-arch",
            "meshPath": arch_name,
        },
    ]
    if is_hairpins:
        for hp in range(1, 10):
            landmarks.append(
                {
                    "id": f"hairpin-{hp:02d}",
                    "segmentId": spec.segment_id,
                    "distanceMm": hp * 450_000,
                    "lateralOffsetMm": 4200 if hp % 2 == 1 else -4200,
                    "kind": "climb-marker",
                }
            )
    else:
        for idx_m, dist_mm in enumerate((500_000, 1_000_000), start=1):
            landmarks.append(
                {
                    "id": f"climb-marker-{idx_m:02d}",
                    "segmentId": spec.segment_id,
                    "distanceMm": dist_mm,
                    "lateralOffsetMm": 3800,
                    "kind": "climb-marker",
                }
            )

    total_dcs = sum(mesh_stats[inst["meshPath"]][1] for inst in instances)
    total_tris = sum(mesh_stats[inst["meshPath"]][0] for inst in instances)
    total_glb_bytes = sum(s[2] for s in mesh_stats.values())
    total_tex_vram = _estimate_png_vram(256, 256) + _estimate_png_vram(256, 128) + _estimate_png_vram(512, 288)
    decoded_vram_mib = round((total_tex_vram + total_glb_bytes) / (1024 * 1024) + 0.25, 2)

    weather_variants = [
        {
            "id": "clear-morning",
            "preset": "clear-day",
            "modifiesPhysics": False,
            "sunElevationDeg": 38.0 if not is_hairpins else 44.0,
            "fogDensity": 0.0015,
        },
        {
            "id": "overcast-cool" if not is_hairpins else "alpine-mist",
            "preset": "overcast" if not is_hairpins else "mist",
            "modifiesPhysics": False,
            "sunElevationDeg": 24.0,
            "fogDensity": 0.006 if is_hairpins else 0.003,
        },
    ]
    if is_hairpins:
        weather_variants.append(
            {
                "id": "alpine-golden",
                "preset": "golden-hour",
                "modifiesPhysics": False,
                "sunElevationDeg": 14.0,
                "fogDensity": 0.0025,
            }
        )

    scene_doc: Dict[str, Any] = {
        "schemaVersion": "0.1.0",
        "coordinateSystem": {
            "mode": "local-relative",
            "handedness": "right-handed",
            "upAxis": "Y",
            "originZeroed": True,
            "distanceUnit": "mm",
            "elevationUnit": "mm",
            "headingUnit": "urad",
            "gradeUnit": "bps",
        },
        "geoCompliance": {
            "relativeCoordinatesOnly": True,
            "containsNoBordersOrAdminDivisions": True,
            "containsNoSensitiveLocations": True,
            "containsNoUnredactedAerialImagery": True,
            "fitPositionlessOutput": True,
        },
        "world": {
            "id": spec.world_id,
            "name": {"zh-CN": spec.name_zh, "en": spec.name_en},
            "boundsMeters": geom["boundsMeters"],
            "defaultWeatherId": "clear-morning",
            "syntheticDemoOnly": True,
        },
        "segments": [
            {
                "id": spec.segment_id,
                "name": {"zh-CN": spec.name_zh, "en": spec.name_en},
                "topology": "one-way",
                "startDistanceMm": 0,
                "endDistanceMm": geom["endDistanceMm"],
                "totalAscentMm": geom["totalAscentMm"],
                "maxGradeBps": geom["maxGradeBps"],
                "interpolation": "linear",
                "allowReverse": True,
                "reverseGateOrder": ["finish-gate", "start-gate"],
                "sections": geom["sections"],
                "samples": geom["samples"],
            }
        ],
        "weatherVariants": weather_variants,
        "landmarks": landmarks,
        "materials": [
            {
                "id": "road-surface",
                "baseColorTexture": road_tex_name,
                "roughnessFactor": 0.86,
                "metallicFactor": 0.0,
            },
            {
                "id": "sky-backdrop",
                "baseColorTexture": sky_tex_name,
                "roughnessFactor": 1.0,
                "metallicFactor": 0.0,
            },
        ],
        "instances": instances,
        "budget": {
            "budgetTier": "mobile-standard",
            "maxTextureEdgePx": 512,
            "mobileVisibleDrawCalls": total_dcs,
            "decodedVramMiB": decoded_vram_mib,
            "mobileVisibleTriangles": total_tris,
            "obeysHostCanvasPixelBudget": True,
        },
        "preview": {
            "thumbnailPath": "assets/preview.png",
            "cameraPositionM": [-6.5, 3.2, -5.0],
            "cameraLookAtM": [18.0, 1.8, 0.0],
        },
    }

    files: Dict[str, Tuple[bytes, str]] = {
        "scene.json": (_json_bytes(scene_doc), "application/json"),
        road_name: (road_glb, "model/gltf-binary"),
        tree_name: (tree_glb, "model/gltf-binary"),
        rock_name: (rock_glb, "model/gltf-binary"),
        arch_name: (arch_glb, "model/gltf-binary"),
        road_tex_name: (road_png, "image/png"),
        sky_tex_name: (sky_png, "image/png"),
        "assets/preview.png": (preview_png, "image/png"),
    }

    manifest = _build_manifest(
        pack_type="scene",
        pack_id=f"cn.cyclestop.demo.scene.{'hairpins' if is_hairpins else 'short-climb'}",
        name_zh=spec.name_zh,
        name_en=spec.name_en,
        desc_zh=spec.description_zh,
        desc_en=spec.description_en,
        entry="scene.json",
        capabilities=["scene.render.v1", "scene.route.v1"],
        contribution_note=(
            "CycleStop Contributors 原创纯数学合成路线与程序化场景资产包（相对坐标、无真实地理锚点，Apache-2.0）。"
        ),
        files=files,
    )
    _write_pack(pack_dir, manifest, files)


# ---------------------------------------------------------------------------
# 3. Procedural Basic Rider & Gear Pack (rider/basic)
# ---------------------------------------------------------------------------

def generate_rider_pack(root_dir: Path) -> None:
    pack_dir = root_dir / "rider" / "basic"

    # Single skeleton with all 11 required bones + cadence/lean/camera mounts
    bones = [
        {"id": "pelvis", "parentIndex": -1, "localPositionM": [0.0, 0.96, -0.18], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        {"id": "spine", "parentIndex": 0, "localPositionM": [0.0, 0.24, 0.14], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        {"id": "head", "parentIndex": 1, "localPositionM": [0.0, 0.28, 0.14], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        {"id": "leftArm", "parentIndex": 1, "localPositionM": [-0.19, 0.18, 0.10], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        {"id": "leftHand", "parentIndex": 3, "localPositionM": [-0.02, -0.28, 0.30], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        {"id": "rightArm", "parentIndex": 1, "localPositionM": [0.19, 0.18, 0.10], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        {"id": "rightHand", "parentIndex": 5, "localPositionM": [0.02, -0.28, 0.30], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        {"id": "leftLeg", "parentIndex": 0, "localPositionM": [-0.11, -0.04, 0.02], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        {"id": "leftKnee", "parentIndex": 7, "localPositionM": [-0.01, -0.34, 0.18], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        {"id": "leftFoot", "parentIndex": 8, "localPositionM": [-0.02, -0.44, -0.04], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        {"id": "rightLeg", "parentIndex": 0, "localPositionM": [0.11, -0.04, 0.02], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        {"id": "rightKnee", "parentIndex": 10, "localPositionM": [0.01, -0.30, 0.16], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        {"id": "rightFoot", "parentIndex": 11, "localPositionM": [0.02, -0.40, -0.08], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        # Cadence, bike lean/tilt, wheel spin, and camera mounts anchored cleanly under root DAG
        {"id": "bikeRoot", "parentIndex": 0, "localPositionM": [0.0, -0.96, 0.18], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 0.0},
        {"id": "bikeLeanPivot", "parentIndex": 13, "localPositionM": [0.0, 0.0, 0.0], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 0.0},
        {"id": "crankPivot", "parentIndex": 14, "localPositionM": [0.0, 0.28, 0.0], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 0.0},
        {"id": "frontWheelPivot", "parentIndex": 14, "localPositionM": [0.0, 0.34, 0.58], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 0.0},
        {"id": "rearWheelPivot", "parentIndex": 14, "localPositionM": [0.0, 0.34, -0.44], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 0.0},
        {"id": "cameraChaseMount", "parentIndex": 0, "localPositionM": [0.0, 0.85, -3.2], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 0.0},
        {"id": "cameraFirstPersonMount", "parentIndex": 2, "localPositionM": [0.0, 0.08, 0.18], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 0.0},
    ]
    joint_names = [b["id"] for b in bones]

    # 1. Geometric mannequin body GLB
    body_mb = MeshBuilder()
    body_mb.add_tube((0.0, 0.96, -0.18), (0.0, 1.24, 0.02), 0.12, segments=8)  # torso
    body_mb.add_box((0.0, 1.46, 0.14), (0.18, 0.20, 0.20))  # head
    body_mb.add_tube((-0.18, 1.20, 0.02), (-0.20, 0.92, 0.42), 0.045, segments=6)  # L arm
    body_mb.add_tube((0.18, 1.20, 0.02), (0.20, 0.92, 0.42), 0.045, segments=6)  # R arm
    body_mb.add_tube((-0.11, 0.92, -0.16), (-0.12, 0.58, 0.02), 0.065, segments=6)  # L thigh
    body_mb.add_tube((-0.12, 0.58, 0.02), (-0.14, 0.14, 0.08), 0.048, segments=6)  # L calf
    body_mb.add_tube((0.11, 0.92, -0.16), (0.12, 0.62, 0.0), 0.065, segments=6)  # R thigh
    body_mb.add_tube((0.12, 0.62, 0.0), (0.14, 0.42, -0.08), 0.048, segments=6)  # R calf
    body_glb, body_tris, body_dcs = build_glb_from_mesh(
        body_mb, name="rider_body", base_color_rgba=(0.76, 0.79, 0.84, 1.0), roughness=0.65, joint_names=joint_names
    )

    # 2. Geometric diamond road bike frame + handlebar + saddle
    frame_mb = MeshBuilder()
    saddle = (0.0, 0.96, -0.18)
    stem = (0.0, 0.92, 0.42)
    crank = (0.0, 0.28, 0.0)
    rear_axle = (0.0, 0.34, -0.44)
    front_axle = (0.0, 0.34, 0.58)
    seat_cluster = (0.0, 0.84, -0.15)
    head_top = (0.0, 0.86, 0.38)
    frame_mb.add_tube(crank, seat_cluster, 0.022, segments=6)
    frame_mb.add_tube(seat_cluster, saddle, 0.016, segments=6)
    frame_mb.add_tube(crank, head_top, 0.026, segments=6)
    frame_mb.add_tube(seat_cluster, head_top, 0.020, segments=6)
    frame_mb.add_tube(rear_axle, crank, 0.016, segments=6)
    frame_mb.add_tube(rear_axle, seat_cluster, 0.014, segments=6)
    frame_mb.add_tube(head_top, front_axle, 0.020, segments=6)
    frame_mb.add_tube(head_top, stem, 0.018, segments=6)
    frame_mb.add_tube((-0.21, 0.92, 0.44), (0.21, 0.92, 0.44), 0.015, segments=6)  # handlebar
    frame_mb.add_box((0.0, 0.97, -0.18), (0.14, 0.04, 0.26))  # saddle
    frame_glb, frame_tris, frame_dcs = build_glb_from_mesh(
        frame_mb, name="road_frame", base_color_rgba=(0.30, 0.38, 0.48, 1.0), roughness=0.35, metallic=0.45
    )

    # 3. Wheelset (front & rear wheels)
    wheel_mb = MeshBuilder()
    wheel_mb.add_wheel_yz(front_axle, major_r=0.34, tube_r=0.024, major_seg=18, minor_seg=6)
    wheel_mb.add_wheel_yz(rear_axle, major_r=0.34, tube_r=0.024, major_seg=18, minor_seg=6)
    wheel_glb, wheel_tris, wheel_dcs = build_glb_from_mesh(
        wheel_mb, name="wheelset", base_color_rgba=(0.14, 0.16, 0.20, 1.0), roughness=0.75, metallic=0.1
    )

    # 4. Tintable jersey shell
    jersey_mb = MeshBuilder()
    jersey_mb.add_tube((0.0, 1.00, -0.14), (0.0, 1.26, 0.04), 0.135, segments=8)
    jersey_mb.add_tube((-0.18, 1.22, 0.02), (-0.19, 1.08, 0.18), 0.055, segments=6)
    jersey_mb.add_tube((0.18, 1.22, 0.02), (0.19, 1.08, 0.18), 0.055, segments=6)
    jersey_glb, jersey_tris, jersey_dcs = build_glb_from_mesh(
        jersey_mb, name="kit_jersey", base_color_rgba=(0.90, 0.92, 0.95, 1.0), roughness=0.82
    )

    # 5. Tintable shorts shell
    shorts_mb = MeshBuilder()
    shorts_mb.add_box((0.0, 0.94, -0.16), (0.30, 0.16, 0.22))
    shorts_mb.add_tube((-0.11, 0.92, -0.16), (-0.12, 0.72, -0.06), 0.072, segments=6)
    shorts_mb.add_tube((0.11, 0.92, -0.16), (0.12, 0.74, -0.07), 0.072, segments=6)
    shorts_glb, shorts_tris, shorts_dcs = build_glb_from_mesh(
        shorts_mb, name="kit_shorts", base_color_rgba=(0.20, 0.24, 0.30, 1.0), roughness=0.85
    )

    # 6. Tintable aero helmet
    helmet_mb = MeshBuilder()
    helmet_mb.add_box((0.0, 1.52, 0.12), (0.21, 0.14, 0.28))
    helmet_mb.add_frustum_y((0.0, 1.54, 0.10), 0.12, 0.05, 0.08, segments=6)
    helmet_glb, helmet_tris, helmet_dcs = build_glb_from_mesh(
        helmet_mb, name="kit_helmet", base_color_rgba=(0.92, 0.94, 0.96, 1.0), roughness=0.35
    )

    # 7. Pacer rabbit geometric silhouette / pace companion marker
    pacer_mb = MeshBuilder()
    pacer_mb.add_box((0.0, 1.05, 0.0), (0.26, 0.42, 0.56))  # compact aerodynamic silhouette
    pacer_mb.add_frustum_y((-0.06, 1.32, 0.12), 0.035, 0.015, 0.24, segments=5)  # left ear motif
    pacer_mb.add_frustum_y((0.06, 1.32, 0.12), 0.035, 0.015, 0.24, segments=5)  # right ear motif
    pacer_mb.add_wheel_yz((0.0, 0.34, 0.48), major_r=0.30, tube_r=0.02, major_seg=10, minor_seg=4)
    pacer_mb.add_wheel_yz((0.0, 0.34, -0.40), major_r=0.30, tube_r=0.02, major_seg=10, minor_seg=4)
    pacer_glb, pacer_tris, pacer_dcs = build_glb_from_mesh(
        pacer_mb, name="pacer_rabbit", base_color_rgba=(0.22, 0.74, 0.97, 0.85), roughness=0.30, metallic=0.10
    )

    # LOD 1 (mid distance, strictly fewer triangles & draw calls than base sum)
    lod1_mb = MeshBuilder()
    lod1_mb.add_box((0.0, 1.12, -0.04), (0.34, 0.58, 0.52))
    lod1_mb.add_box((0.0, 1.50, 0.12), (0.20, 0.20, 0.24))
    lod1_mb.add_box((0.0, 0.62, 0.08), (0.14, 0.54, 0.98))
    lod1_mb.add_wheel_yz(front_axle, major_r=0.34, tube_r=0.024, major_seg=10, minor_seg=4)
    lod1_mb.add_wheel_yz(rear_axle, major_r=0.34, tube_r=0.024, major_seg=10, minor_seg=4)
    lod1_glb, lod1_tris, lod1_dcs = build_glb_from_mesh(
        lod1_mb, name="rider_lod1", base_color_rgba=(0.58, 0.66, 0.76, 1.0), roughness=0.7
    )

    # LOD 2 (far distance for 6-rider concurrency, ultra-low poly)
    lod2_mb = MeshBuilder()
    lod2_mb.add_box((0.0, 1.10, 0.0), (0.36, 0.78, 0.56))
    lod2_mb.add_box((0.0, 0.45, 0.06), (0.16, 0.64, 1.25))
    lod2_glb, lod2_tris, lod2_dcs = build_glb_from_mesh(
        lod2_mb, name="rider_lod2", base_color_rgba=(0.52, 0.60, 0.70, 1.0), roughness=0.75
    )

    kit_png = render_tint_texture_png(128, 128, base_rgb=(234, 238, 244), stripe_rgb=(194, 204, 218))
    pacer_png = render_tint_texture_png(128, 128, base_rgb=(196, 236, 252), stripe_rgb=(56, 189, 248))
    preview_png = render_rider_preview_png(512, 288)

    meshes = [
        {"id": "rider-body", "meshPath": "assets/rider_body.glb", "slot": "body", "triangles": body_tris, "drawCalls": body_dcs},
        {"id": "road-frame", "meshPath": "assets/road_frame.glb", "slot": "frame", "triangles": frame_tris, "drawCalls": frame_dcs},
        {"id": "road-wheelset", "meshPath": "assets/wheelset.glb", "slot": "wheelset", "triangles": wheel_tris, "drawCalls": wheel_dcs},
        {"id": "kit-jersey", "meshPath": "assets/kit_jersey.glb", "slot": "jersey", "triangles": jersey_tris, "drawCalls": jersey_dcs},
        {"id": "kit-shorts", "meshPath": "assets/kit_shorts.glb", "slot": "shorts", "triangles": shorts_tris, "drawCalls": shorts_dcs},
        {"id": "kit-helmet", "meshPath": "assets/kit_helmet.glb", "slot": "helmet", "triangles": helmet_tris, "drawCalls": helmet_dcs},
        {"id": "pacer-rabbit", "meshPath": "assets/pacer_rabbit.glb", "slot": "accessory", "triangles": pacer_tris, "drawCalls": pacer_dcs},
    ]
    total_base_dcs = sum(m["drawCalls"] for m in meshes)
    all_profiles = ["neutral-compact", "neutral-standard", "neutral-tall"]

    rider_doc: Dict[str, Any] = {
        "schemaVersion": "0.1.0",
        "units": {"lengthUnit": "meter", "upAxis": "Y", "forwardAxis": "+Z"},
        "skeletonVersion": "rider-skel-v1",
        "skeletonTier": "standard",
        "restPose": "neutral-seated",
        "bones": bones,
        "bodyProfiles": [
            {"id": "neutral-compact", "heightRangeM": [1.52, 1.68], "shoulderWidthRangeM": [0.35, 0.43]},
            {"id": "neutral-standard", "heightRangeM": [1.65, 1.84], "shoulderWidthRangeM": [0.39, 0.48]},
            {"id": "neutral-tall", "heightRangeM": [1.80, 2.02], "shoulderWidthRangeM": [0.43, 0.54]},
        ],
        "frameAnchors": {
            "saddle": [0.0, 0.96, -0.18],
            "stem": [0.0, 0.92, 0.42],
            "frontAxle": [0.0, 0.34, 0.58],
            "rearAxle": [0.0, 0.34, -0.44],
            "crank": [0.0, 0.28, 0.0],
            "leftPedal": [-0.14, 0.14, 0.08],
            "rightPedal": [0.14, 0.42, -0.08],
            "visualWheelRadiusM": 0.34,
            "drivetrainOwnedByHost": True,
        },
        "meshes": meshes,
        "lods": [
            {
                "level": 1,
                "meshPath": "assets/rider_lod1.glb",
                "maxTriangles": lod1_tris,
                "maxDrawCalls": lod1_dcs,
                "switchDistanceM": 16.0,
            },
            {
                "level": 2,
                "meshPath": "assets/rider_lod2.glb",
                "maxTriangles": lod2_tris,
                "maxDrawCalls": lod2_dcs,
                "switchDistanceM": 40.0,
            },
        ],
        "materials": [
            {"id": "kit-jersey-mat", "baseColorTexture": "assets/kit_neutral.png", "tintable": True},
            {"id": "kit-shorts-mat", "tintable": True},
            {"id": "kit-helmet-mat", "tintable": True},
            {"id": "frame-paint-mat", "tintable": True},
            {"id": "pacer-rabbit-mat", "baseColorTexture": "assets/pacer_tint.png", "tintable": True},
        ],
        "slots": [
            {"slot": "body", "anchor": "pelvis", "compatibleBodyProfiles": all_profiles, "allowColorTint": False},
            {"slot": "frame", "anchor": "bikeLeanPivot", "compatibleBodyProfiles": all_profiles, "allowColorTint": True},
            {"slot": "wheelset", "anchor": "frontWheelPivot", "compatibleBodyProfiles": all_profiles, "allowColorTint": False},
            {"slot": "jersey", "anchor": "spine", "compatibleBodyProfiles": all_profiles, "allowColorTint": True},
            {"slot": "shorts", "anchor": "pelvis", "compatibleBodyProfiles": all_profiles, "allowColorTint": True},
            {"slot": "helmet", "anchor": "head", "compatibleBodyProfiles": all_profiles, "allowColorTint": True},
            {"slot": "accessory", "anchor": "cameraChaseMount", "compatibleBodyProfiles": all_profiles, "allowColorTint": True},
        ],
        "concurrency": {
            "sixRiderSupported": True,
            "lodCount": 2,
            "allowHostNonSelfDowngrade": True,
        },
        "budget": {
            "singleRiderDrawCalls": total_base_dcs,
            "boneCount": len(bones),
            "maxTextureEdgePx": 512,
        },
        "preview": {
            "thumbnailPath": "assets/preview.png",
            "cameraPositionM": [1.85, 1.25, 2.25],
            "cameraLookAtM": [0.0, 0.92, 0.05],
        },
    }

    files: Dict[str, Tuple[bytes, str]] = {
        "rider.json": (_json_bytes(rider_doc), "application/json"),
        "assets/rider_body.glb": (body_glb, "model/gltf-binary"),
        "assets/road_frame.glb": (frame_glb, "model/gltf-binary"),
        "assets/wheelset.glb": (wheel_glb, "model/gltf-binary"),
        "assets/kit_jersey.glb": (jersey_glb, "model/gltf-binary"),
        "assets/kit_shorts.glb": (shorts_glb, "model/gltf-binary"),
        "assets/kit_helmet.glb": (helmet_glb, "model/gltf-binary"),
        "assets/pacer_rabbit.glb": (pacer_glb, "model/gltf-binary"),
        "assets/rider_lod1.glb": (lod1_glb, "model/gltf-binary"),
        "assets/rider_lod2.glb": (lod2_glb, "model/gltf-binary"),
        "assets/kit_neutral.png": (kit_png, "image/png"),
        "assets/pacer_tint.png": (pacer_png, "image/png"),
        "assets/preview.png": (preview_png, "image/png"),
    }

    manifest = _build_manifest(
        pack_type="rider",
        pack_id="cn.cyclestop.demo.rider.basic",
        name_zh="基础几何骑手",
        name_en="Basic Geometric Rider",
        desc_zh="单骨架几何素模，含身体、公路车架两轮、可换色骑行服、踏频/倾斜/相机挂点、配速兔子与两级 LOD。",
        desc_en="Single-skeleton geometric rider mannequin with road frame, wheelset, tintable apparel, cadence/lean/camera mounts, pacer rabbit, and 2 LODs.",
        entry="rider.json",
        capabilities=["rider.render.v1", "rider.avatar.v1"],
        contribution_note="CycleStop Contributors 原创程序化几何骑手与配速兔子示范资产包（Apache-2.0）。",
        files=files,
    )
    _write_pack(pack_dir, manifest, files)


# ---------------------------------------------------------------------------
# 4. Cool Neutral Slate UI Skin Pack (skin/slate)
# ---------------------------------------------------------------------------

def generate_skin_pack(root_dir: Path) -> None:
    pack_dir = root_dir / "skin" / "slate"

    skin_doc: Dict[str, Any] = {
        "schemaVersion": "0.1.0",
        "designReference": {
            "followsOfficialWorkbenchLightDark": True,
            "followsOfficialCockpitDarkBase": True,
            "followsOfficialZoneSemantics": True,
        },
        "modes": {
            "light": {
                "window.background": "#EEF2F6",
                "surface.primary": "#F8FAFC",
                "surface.secondary": "#E2E8F0",
                "surface.elevated": "#FFFFFF",
                "text.primary": "#0F172A",
                "text.secondary": "#334155",
                "text.muted": "#475569",
                "accent.primary": "#0369A1",
                "accent.secondary": "#0E7490",
                "border.subtle": "#CBD5E1",
                "border.strong": "#64748B",
                "status.ok": "#15803D",
                "status.warn": "#B45309",
                "status.error": "#B91C1C",
                "status.info": "#0369A1",
                "zone.z1": "#475569",
                "zone.z2": "#0369A1",
                "zone.z3": "#15803D",
                "zone.z4": "#B45309",
                "zone.z5": "#C2410C",
                "zone.z6": "#B91C1C",
                "chart.grid": "#CBD5E1",
                "chart.power": "#0369A1",
                "chart.heartRate": "#B91C1C",
                "chart.cadence": "#0E7490",
                "control.surface": "#E2E8F0",
                "control.border": "#94A3B8",
            },
            "dark": {
                "window.background": "#0B111B",
                "surface.primary": "#111827",
                "surface.secondary": "#1E293B",
                "surface.elevated": "#273449",
                "text.primary": "#F1F5F9",
                "text.secondary": "#CBD5E1",
                "text.muted": "#94A3B8",
                "accent.primary": "#38BDF8",
                "accent.secondary": "#22D3EE",
                "border.subtle": "#334155",
                "border.strong": "#64748B",
                "status.ok": "#4ADE80",
                "status.warn": "#FBBF24",
                "status.error": "#F87171",
                "status.info": "#38BDF8",
                "zone.z1": "#94A3B8",
                "zone.z2": "#38BDF8",
                "zone.z3": "#4ADE80",
                "zone.z4": "#FBBF24",
                "zone.z5": "#FB923C",
                "zone.z6": "#F87171",
                "chart.grid": "#334155",
                "chart.power": "#38BDF8",
                "chart.heartRate": "#F87171",
                "chart.cadence": "#22D3EE",
                "control.surface": "#1E293B",
                "control.border": "#475569",
            },
        },
        "typography": {
            "systemFontRole": "system-sans",
            "bodyFontSizePx": 15,
            "headingFontSizePx": 22,
            "captionFontSizePx": 12,
            "supportsTextScale": True,
        },
        "metrics": {
            "radiusSmPx": 6,
            "radiusMdPx": 10,
            "radiusLgPx": 16,
            "spacingUnitPx": 8,
        },
        "touchTargets": {
            "desktopMinPx": 36,
            "ipadosMinPt": 44,
            "androidMinDp": 48,
            "pauseEndSpacingDp": 16,
        },
        "protectedSurfaces": {
            "respectEmergencyUnloadZone": True,
            "respectLegalAndConsentZones": True,
            "respectBrandAndSystemAlerts": True,
            "respectRidingHudIsolation": True,
        },
    }

    files: Dict[str, Tuple[bytes, str]] = {
        "skin.json": (_json_bytes(skin_doc), "application/json"),
    }
    manifest = _build_manifest(
        pack_type="skin",
        pack_id="cn.cyclestop.demo.skin.slate",
        name_zh="冷岩灰主题",
        name_en="Cool Neutral Slate",
        desc_zh="冷中性明暗语义 Token 主题包，使用系统字体角色并满足湿手触控与 WCAG 对比度基线。",
        desc_en="Cool neutral light/dark semantic token skin using system font roles with WCAG contrast and wet-hand target compliance.",
        entry="skin.json",
        capabilities=["skin.tokens.v1"],
        contribution_note="CycleStop Contributors 原创冷中性明暗语义皮肤示范包（纯声明式 Token，Apache-2.0）。",
        files=files,
    )
    _write_pack(pack_dir, manifest, files)


# ---------------------------------------------------------------------------
# 5. Minimal Cockpit HUD Pack (hud/minimal)
# ---------------------------------------------------------------------------

def generate_hud_pack(root_dir: Path) -> None:
    pack_dir = root_dir / "hud" / "minimal"

    hud_doc: Dict[str, Any] = {
        "schemaVersion": "0.1.0",
        "layout": {
            "name": "minimal-cockpit-v1",
            "columns": 12,
            "rows": 3,
        },
        "telemetryContract": {
            "readOnly": True,
            "requiredFields": [
                "elapsedSec",
                "powerW",
                "heartRateBpm",
                "cadenceRpm",
                "gradePct",
                "progress01",
            ],
            "optionalFields": ["speedKmh"],
            "staleValuePolicy": "show-missing-placeholder",
            "zeroValueDisplay": "show-zero",
        },
        "typography": {
            "tabularNums": True,
            "textColor": "#F8FAFC",
            "accentColor": "#38BDF8",
            "trackColor": "#94A3B8",
        },
        "scrim": {
            "enabled": True,
            "color": "#0F172A",
            "opacity": 0.80,
            "blurPx": 0,
        },
        "effects": {
            "blurPx": 0,
            "backdropFilter": "none",
            "shadowBlurPx": 0,
            "offscreenFilter": "none",
        },
        "performance": {
            "refreshHz": 10,
            "estimatedMainThreadP95Ms": 0.42,
        },
        "viewportCoordination": {
            "inputPassthrough": True,
            "respectsTopRightToolbar": True,
            "settingsDrawerMode": "A2+A1",
            "respectsFpsCapsule": True,
            "fpsCapsuleBlurPx": 0,
            "safetyTopLayer": {
                "reserved": True,
                "allowHide": False,
                "allowRebind": False,
                "allowOverlap": False,
            },
        },
        "widgets": [
            {
                "id": "power-ring",
                "kind": "ring",
                "bind": "powerW",
                "slot": "primary",
                "grid": {"col": 0, "row": 0, "colSpan": 3, "rowSpan": 2},
                "foregroundColor": "#38BDF8",
            },
            {
                "id": "power-num",
                "kind": "number",
                "bind": "powerW",
                "slot": "primary",
                "grid": {"col": 3, "row": 0, "colSpan": 3, "rowSpan": 2},
                "foregroundColor": "#F8FAFC",
            },
            {
                "id": "hr-num",
                "kind": "number",
                "bind": "heartRateBpm",
                "slot": "left",
                "grid": {"col": 6, "row": 0, "colSpan": 2, "rowSpan": 1},
                "foregroundColor": "#F87171",
            },
            {
                "id": "cadence-num",
                "kind": "number",
                "bind": "cadenceRpm",
                "slot": "right",
                "grid": {"col": 8, "row": 0, "colSpan": 2, "rowSpan": 1},
                "foregroundColor": "#22D3EE",
            },
            {
                "id": "speed-num",
                "kind": "number",
                "bind": "speedKmh",
                "slot": "aux",
                "grid": {"col": 10, "row": 0, "colSpan": 2, "rowSpan": 1},
                "foregroundColor": "#CBD5E1",
            },
            {
                "id": "grade-num",
                "kind": "number",
                "bind": "gradePct",
                "slot": "lower",
                "grid": {"col": 6, "row": 1, "colSpan": 2, "rowSpan": 1},
                "foregroundColor": "#FBBF24",
            },
            {
                "id": "elapsed-num",
                "kind": "number",
                "bind": "elapsedSec",
                "slot": "upper",
                "grid": {"col": 8, "row": 1, "colSpan": 2, "rowSpan": 1},
                "foregroundColor": "#F8FAFC",
            },
            {
                "id": "mode-label",
                "kind": "label",
                "text": "DEMO",
                "hostTruncate": True,
                "emptyFallback": "--",
                "slot": "secondary",
                "grid": {"col": 10, "row": 1, "colSpan": 2, "rowSpan": 1},
                "foregroundColor": "#E2E8F0",
            },
            {
                "id": "route-progress",
                "kind": "bar",
                "bind": "progress01",
                "slot": "track",
                "grid": {"col": 0, "row": 2, "colSpan": 12, "rowSpan": 1},
                "foregroundColor": "#38BDF8",
            },
        ],
    }

    files: Dict[str, Tuple[bytes, str]] = {
        "hud.json": (_json_bytes(hud_doc), "application/json"),
    }
    manifest = _build_manifest(
        pack_type="hud",
        pack_id="cn.cyclestop.demo.hud.minimal",
        name_zh="极简座舱仪表",
        name_en="Minimal Cockpit HUD",
        desc_zh="纯声明式只读仪表，覆盖数字/环形/进度条/标签全部图元及功率、心率、踏频、坡度、进度、用时与速度。",
        desc_en="Pure declarative read-only HUD with number, ring, bar, and label primitives across all 7 whitelisted telemetry fields.",
        entry="hud.json",
        capabilities=["hud.read.v1"],
        contribution_note="CycleStop Contributors 原创极简零模糊座舱 HUD 示范包（Apache-2.0）。",
        files=files,
    )
    _write_pack(pack_dir, manifest, files)


def generate_all(root_dir: Path) -> None:
    generate_scene_pack(root_dir, "short-climb")
    generate_scene_pack(root_dir, "alpine-hairpins")
    generate_rider_pack(root_dir)
    generate_skin_pack(root_dir)
    generate_hud_pack(root_dir)


def main(argv: List[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--root",
        type=Path,
        default=REPO_ROOT / "content" / "demo",
        help="Destination directory for generated demo packs (default: content/demo)",
    )
    args = parser.parse_args(argv)
    generate_all(args.root)
    print(f"Generated 5 CycleStop Open Asset Pack v0.1 demo packs in {args.root}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
