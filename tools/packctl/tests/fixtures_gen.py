"""Deterministic binary fixture and unified test-vector generator for packctl (Apache-2.0)."""

from __future__ import annotations

import hashlib
import json
import stat
import struct
import zipfile
import zlib
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from packctl.digest import compute_pack_digest, sha256_hex


def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def make_png(
    width: int,
    height: int,
    *,
    rgb: Tuple[int, int, int] = (32, 64, 96),
    text_chunks: Optional[List[Tuple[str, str]]] = None,
) -> bytes:
    """Create a minimal spec-valid RGB PNG of exact width x height (tiny on disk via zlib)."""
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    # Build scanlines efficiently using zlib streaming so even 4096x4096 takes milliseconds
    row = b"\x00" + bytes(rgb) * width
    compressor = zlib.compressobj(level=9)
    idat_parts = []
    for _ in range(height):
        idat_parts.append(compressor.compress(row))
    idat_parts.append(compressor.flush())
    idat = b"".join(idat_parts)

    parts = [b"\x89PNG\r\n\x1a\n", _png_chunk(b"IHDR", ihdr)]
    for k, v in text_chunks or []:
        parts.append(_png_chunk(b"tEXt", k.encode("latin1") + b"\x00" + v.encode("latin1")))
    parts.append(_png_chunk(b"IDAT", idat))
    parts.append(_png_chunk(b"IEND", b""))
    return b"".join(parts)


def make_glb(
    *,
    triangles: int = 4,
    primitives: int = 1,
    joint_count: int = 0,
    external_uri: Optional[str] = None,
    extensions_used: Optional[List[str]] = None,
) -> bytes:
    """Create a minimal valid glTF 2.0 binary (.glb) with exact primitive/triangle/joint counts."""
    tris_per_prim = max(1, triangles // max(1, primitives))
    remainder = max(0, triangles - tris_per_prim * primitives)

    # Build a simple valid binary buffer containing 3 vertices (9 floats = 36 bytes) + indices
    vert_bytes = struct.pack("<9f", 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0)
    accessors: List[Dict[str, Any]] = [
        {
            "bufferView": 0,
            "componentType": 5126,
            "count": 3,
            "type": "VEC3",
            "min": [0.0, 0.0, 0.0],
            "max": [1.0, 1.0, 0.0],
        }
    ]
    buffer_views: List[Dict[str, Any]] = [
        {"buffer": 0, "byteOffset": 0, "byteLength": len(vert_bytes)}
    ]
    bin_chunks = [vert_bytes]
    offset = len(vert_bytes)

    prim_defs = []
    for p_idx in range(primitives):
        t_cnt = tris_per_prim + (remainder if p_idx == 0 else 0)
        idx_count = t_cnt * 3
        # Repeat triangle (0, 1, 2) t_cnt times as uint16
        idx_bytes = struct.pack("<3H", 0, 1, 2) * t_cnt
        # Pad to 4-byte boundary
        pad = (4 - (len(idx_bytes) % 4)) % 4
        bv_idx = len(buffer_views)
        buffer_views.append({"buffer": 0, "byteOffset": offset, "byteLength": len(idx_bytes)})
        acc_idx = len(accessors)
        accessors.append(
            {
                "bufferView": bv_idx,
                "componentType": 5123,
                "count": idx_count,
                "type": "SCALAR",
            }
        )
        bin_chunks.append(idx_bytes + b"\x00" * pad)
        offset += len(idx_bytes) + pad
        prim_defs.append({"attributes": {"POSITION": 0}, "indices": acc_idx, "mode": 4})

    bin_blob = b"".join(bin_chunks)
    bin_pad = (4 - (len(bin_blob) % 4)) % 4
    bin_blob += b"\x00" * bin_pad

    buffer_obj: Dict[str, Any] = {"byteLength": len(bin_blob)}
    if external_uri is not None:
        buffer_obj["uri"] = external_uri

    nodes: List[Dict[str, Any]] = [{"mesh": 0}]
    gltf: Dict[str, Any] = {
        "asset": {"version": "2.0", "generator": "cyclestop-packctl-fixture-gen"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": nodes,
        "meshes": [{"primitives": prim_defs}],
        "buffers": [buffer_obj],
        "bufferViews": buffer_views,
        "accessors": accessors,
    }
    if joint_count > 0:
        joints = []
        for j in range(joint_count):
            joints.append(len(nodes))
            nodes.append({"name": f"joint_{j}"})
        gltf["skins"] = [{"joints": joints}]
    if extensions_used:
        gltf["extensionsUsed"] = list(extensions_used)

    json_bytes = json.dumps(gltf, separators=(",", ":"), ensure_ascii=True).encode("utf-8")
    json_pad = (4 - (len(json_bytes) % 4)) % 4
    json_bytes += b" " * json_pad

    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_blob)
    header = struct.pack("<4sII", b"glTF", 2, total_len)
    chunk0 = struct.pack("<II", len(json_bytes), 0x4E4F534A) + json_bytes
    chunk1 = struct.pack("<II", len(bin_blob), 0x004E4942) + bin_blob
    return header + chunk0 + chunk1


def _default_attribution() -> Dict[str, Any]:
    return {
        "author": {
            "name": "CycleStop Open Contributors",
            "id": "cyclestop-open-contributors",
            "role": "creator",
            "homepage": "https://cyclestop.cn",
            "repository": "https://github.com/CycleStop/cyclestop",
        },
        "contributors": [
            {
                "name": "Demo Contributor (Fictional)",
                "id": "demo-contributor-fictional",
                "role": "spec-author",
                "homepage": "https://example.invalid/demo-contributor-fictional",
                "contributionNote": "Fictional demo contributor entry for synthetic validation vectors.",
            }
        ],
        "homepage": "https://cyclestop.cn",
        "repository": "https://github.com/CycleStop/cyclestop",
        "contributionNote": "Original synthetic open-source reference vector under Apache-2.0.",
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


def build_manifest(
    *,
    pack_type: str,
    pack_id: str,
    name_zh: str,
    name_en: str,
    entry: str,
    capabilities: List[str],
    files_bytes: Dict[str, Tuple[bytes, str, str]],
    target_zone: str = "community",
) -> Dict[str, Any]:
    attr = _default_attribution()
    file_entries = []
    for rel in sorted(files_bytes.keys()):
        raw, media_type, rights_id = files_bytes[rel]
        file_entries.append(
            {
                "path": rel,
                "mediaType": media_type,
                "bytes": len(raw),
                "sha256": sha256_hex(raw),
                "rights": rights_id,
            }
        )
    return {
        "schemaVersion": "0.1.0",
        "type": pack_type,
        "id": pack_id,
        "version": "1.0.0",
        "engineApi": ">=1.0.0 <2.0.0",
        "name": {"zh-CN": name_zh, "en": name_en},
        "entry": entry,
        "targetZone": target_zone,
        "capabilities": capabilities,
        "license": attr["license"],
        "author": attr["author"],
        "contributors": attr["contributors"],
        "homepage": attr["homepage"],
        "repository": attr["repository"],
        "contributionNote": attr["contributionNote"],
        "files": file_entries,
        "rights": attr["rights"],
    }


def write_pack_dir(target_dir: Path, manifest: Dict[str, Any], files_map: Dict[str, bytes]) -> str:
    target_dir.mkdir(parents=True, exist_ok=True)
    mbytes = (json.dumps(manifest, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    (target_dir / "manifest.json").write_bytes(mbytes)
    digests: Dict[str, str] = {}
    for rel, raw in sorted(files_map.items()):
        dest = target_dir / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(raw)
        digests[rel] = sha256_hex(raw)
    return compute_pack_digest(manifest, digests)


def zip_pack_dir(src_dir: Path, zip_path: Path) -> None:
    zip_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for p in sorted(src_dir.rglob("*")):
            if p.is_file():
                arc = p.relative_to(src_dir).as_posix()
                info = zipfile.ZipInfo(arc, date_time=(2026, 12, 28, 0, 0, 0))
                info.compress_type = zipfile.ZIP_DEFLATED
                info.external_attr = (stat.S_IFREG | 0o644) << 16
                zf.writestr(info, p.read_bytes())


def make_scene_descriptor(
    *,
    max_texture_edge: int = 64,
    vram_mib: float = 0.2,
    draw_calls: int = 1,
    triangles: int = 12,
) -> Dict[str, Any]:
    return {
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
            "id": "synthetic-ridge-01",
            "name": {"zh-CN": "合成坡道示范", "en": "Synthetic Ridge Demo"},
            "boundsMeters": {"width": 1200.0, "length": 2400.0, "height": 220.0},
            "defaultWeatherId": "clear-morning",
            "syntheticDemoOnly": True,
        },
        "segments": [
            {
                "id": "short-climb-01",
                "name": {"zh-CN": "短坡测试赛段", "en": "Short Climb Segment"},
                "topology": "one-way",
                "startDistanceMm": 0,
                "endDistanceMm": 200000,
                "totalAscentMm": 6000,
                "maxGradeBps": 400,
                "interpolation": "linear",
                "allowReverse": True,
                "reverseGateOrder": ["finish", "mid", "start"],
                "sections": [
                    {"id": "sec-1", "startDistanceMm": 0, "endDistanceMm": 100000, "surface": "asphalt"},
                    {"id": "sec-2", "startDistanceMm": 100000, "endDistanceMm": 200000, "surface": "asphalt"},
                ],
                "samples": [
                    {"distanceMm": 0, "elevationMm": 0, "headingUrad": 0, "gradeBps": 0},
                    {"distanceMm": 100000, "elevationMm": 2000, "headingUrad": 0, "gradeBps": 200},
                    {"distanceMm": 200000, "elevationMm": 6000, "headingUrad": 15000, "gradeBps": 400},
                ],
            }
        ],
        "weatherVariants": [
            {"id": "clear-morning", "preset": "clear-day", "modifiesPhysics": False, "sunElevationDeg": 35.0, "fogDensity": 0.002}
        ],
        "landmarks": [
            {"id": "start-gate", "segmentId": "short-climb-01", "distanceMm": 0, "lateralOffsetMm": 0, "kind": "start-arch"}
        ],
        "materials": [
            {"id": "road-mat", "baseColorTexture": "assets/road.png", "roughnessFactor": 0.85, "metallicFactor": 0.0}
        ],
        "instances": [
            {
                "id": "arch-01",
                "meshPath": "assets/arch.glb",
                "materialId": "road-mat",
                "positionM": [0.0, 0.0, 0.0],
                "rotationDeg": [0.0, 0.0, 0.0],
                "scale": [1.0, 1.0, 1.0],
            }
        ],
        "budget": {
            "budgetTier": "mobile-standard",
            "maxTextureEdgePx": max_texture_edge,
            "mobileVisibleDrawCalls": draw_calls,
            "decodedVramMiB": vram_mib,
            "mobileVisibleTriangles": triangles,
            "obeysHostCanvasPixelBudget": True,
        },
        "preview": {
            "thumbnailPath": "assets/preview.png",
            "cameraPositionM": [0.0, 2.5, -6.0],
            "cameraLookAtM": [0.0, 1.2, 8.0],
        },
    }


def make_rider_descriptor() -> Dict[str, Any]:
    bones = [
        {"id": "pelvis", "parentIndex": -1, "localPositionM": [0.0, 0.95, 0.0], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        {"id": "spine", "parentIndex": 0, "localPositionM": [0.0, 0.25, 0.05], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        {"id": "head", "parentIndex": 1, "localPositionM": [0.0, 0.35, 0.08], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        {"id": "leftArm", "parentIndex": 1, "localPositionM": [-0.18, 0.22, 0.06], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        {"id": "leftHand", "parentIndex": 3, "localPositionM": [0.0, -0.25, 0.32], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        {"id": "rightArm", "parentIndex": 1, "localPositionM": [0.18, 0.22, 0.06], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        {"id": "rightHand", "parentIndex": 5, "localPositionM": [0.0, -0.25, 0.32], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        {"id": "leftLeg", "parentIndex": 0, "localPositionM": [-0.11, -0.05, 0.0], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        {"id": "leftFoot", "parentIndex": 7, "localPositionM": [0.0, -0.62, 0.05], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        {"id": "rightLeg", "parentIndex": 0, "localPositionM": [0.11, -0.05, 0.0], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
        {"id": "rightFoot", "parentIndex": 9, "localPositionM": [0.0, -0.62, 0.05], "localRotationQuat": [0.0, 0.0, 0.0, 1.0], "maxInfluenceWeight": 1.0},
    ]
    return {
        "schemaVersion": "0.1.0",
        "units": {"lengthUnit": "meter", "upAxis": "Y", "forwardAxis": "+Z"},
        "skeletonVersion": "rider-skel-v1",
        "skeletonTier": "standard",
        "restPose": "neutral-seated",
        "bones": bones,
        "bodyProfiles": [
            {"id": "neutral-adult", "heightRangeM": [1.55, 1.95], "shoulderWidthRangeM": [0.36, 0.52]}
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
        "meshes": [
            {"id": "rider-body", "meshPath": "assets/rider_lod0.glb", "slot": "body", "triangles": 24, "drawCalls": 2}
        ],
        "lods": [
            {"level": 1, "meshPath": "assets/rider_lod1.glb", "maxTriangles": 8, "maxDrawCalls": 1, "switchDistanceM": 18.0}
        ],
        "materials": [
            {"id": "kit-base", "baseColorTexture": "assets/kit.png", "tintable": True}
        ],
        "slots": [
            {"slot": "body", "anchor": "pelvis", "compatibleBodyProfiles": ["neutral-adult"], "allowColorTint": True},
            {"slot": "frame", "anchor": "crank", "compatibleBodyProfiles": ["neutral-adult"], "allowColorTint": True},
        ],
        "concurrency": {
            "sixRiderSupported": True,
            "lodCount": 1,
            "allowHostNonSelfDowngrade": True,
        },
        "budget": {
            "singleRiderDrawCalls": 2,
            "boneCount": 11,
            "maxTextureEdgePx": 64,
        },
        "preview": {
            "thumbnailPath": "assets/preview.png",
            "cameraPositionM": [1.8, 1.2, 2.2],
            "cameraLookAtM": [0.0, 0.9, 0.0],
        },
    }


def make_skin_descriptor() -> Dict[str, Any]:
    # Deliberately creative community palette (non-official) demonstrating no aesthetic lock
    return {
        "schemaVersion": "0.1.0",
        "designReference": {
            "followsOfficialWorkbenchLightDark": False,
            "followsOfficialCockpitDarkBase": False,
            "followsOfficialZoneSemantics": False,
        },
        "modes": {
            "light": {
                "window.background": "#FFF8EC",
                "surface.primary": "#FFFFFF",
                "text.primary": "#1A1815",
                "text.secondary": "#4D463D",
                "accent.primary": "#006B5E",
                "border.subtle": "#D9CEBE",
                "zone.endurance": "#0B6E4F",
                "zone.threshold": "#B45309",
            },
            "dark": {
                "window.background": "#14111A",
                "surface.primary": "#1E1928",
                "text.primary": "#F7F3FF",
                "text.secondary": "#CBBFE0",
                "accent.primary": "#4CE0B3",
                "border.subtle": "#3A314D",
                "zone.endurance": "#34D399",
                "zone.threshold": "#FBBF24",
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
            "radiusMdPx": 12,
            "radiusLgPx": 18,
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


def make_hud_descriptor() -> Dict[str, Any]:
    return {
        "schemaVersion": "0.1.0",
        "layout": {"name": "minimal-cockpit", "columns": 12, "rows": 4},
        "telemetryContract": {
            "readOnly": True,
            "requiredFields": ["elapsedSec", "powerW", "heartRateBpm", "cadenceRpm", "gradePct", "progress01"],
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
            "opacity": 0.78,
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
            "estimatedMainThreadP95Ms": 0.45,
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
            {"id": "w-power", "kind": "number", "bind": "powerW", "slot": "primary", "grid": {"col": 0, "row": 0, "colSpan": 3, "rowSpan": 2}},
            {"id": "w-hr", "kind": "number", "bind": "heartRateBpm", "slot": "left", "grid": {"col": 3, "row": 0, "colSpan": 2, "rowSpan": 1}},
            {"id": "w-cadence", "kind": "number", "bind": "cadenceRpm", "slot": "right", "grid": {"col": 5, "row": 0, "colSpan": 2, "rowSpan": 1}},
            {"id": "w-grade", "kind": "number", "bind": "gradePct", "slot": "lower", "grid": {"col": 3, "row": 1, "colSpan": 2, "rowSpan": 1}},
            {"id": "w-elapsed", "kind": "number", "bind": "elapsedSec", "slot": "upper", "grid": {"col": 5, "row": 1, "colSpan": 2, "rowSpan": 1}},
            {"id": "w-speed", "kind": "number", "bind": "speedKmh", "slot": "aux", "grid": {"col": 7, "row": 0, "colSpan": 2, "rowSpan": 1}},
            {"id": "w-progress", "kind": "bar", "bind": "progress01", "slot": "track", "grid": {"col": 0, "row": 2, "colSpan": 9, "rowSpan": 1}},
            {
                "id": "w-label",
                "kind": "label",
                "text": "训练负荷 · ERG",
                "hostTruncate": True,
                "emptyFallback": "--",
                "slot": "secondary",
                "grid": {"col": 7, "row": 1, "colSpan": 2, "rowSpan": 1},
            },
        ],
    }


def make_official_evidence(
    *,
    pack_id: str,
    pack_version: str,
    pack_type: str,
    pack_digest: str,
    platforms: Optional[List[str]] = None,
    software_renderer: bool = False,
) -> Dict[str, Any]:
    target_platforms = platforms or ["macos", "windows", "ipados", "android"]
    specs = {
        "macos": ("Apple Silicon MacBook Pro", "2560x1600", "Metal", "desktop-60", 11.4, 12.8, 14.1),
        "windows": ("Windows 11 x64 Mid-GPU", "1920x1080", "Direct3D12", "desktop-60", 12.0, 14.2, 15.8),
        "ipados": ("iPad 4GB Baseline", "2360x1640", "Metal", "tablet-steady-30", 21.5, 26.8, 29.9),
        "android": ("Android Tablet Baseline", "2560x1600", "Vulkan", "tablet-auto-60", 12.5, 15.2, 16.4),
    }
    bms = []
    for plat in target_platforms:
        model, res, backend, mode, p50, p95, p99 = specs[plat]
        ev_hash = "sha256:" + hashlib.sha256(f"{pack_digest}:{plat}".encode("utf-8")).hexdigest()
        bms.append(
            {
                "platform": plat,
                "deviceModel": model,
                "resolution": res,
                "thermalState": "nominal",
                "graphicsBackend": backend,
                "appVersion": "1.0.0-rc1",
                "tierMode": mode,
                "warmupSec": 60,
                "routeRuns": 3,
                "isRealDevice": not software_renderer,
                "isSoftwareRenderer": software_renderer,
                "isStaticScreenshotOnly": False,
                "staticP95FrameMs": round(p50 - 1.0, 2),
                "dynamicP50FrameMs": p50,
                "dynamicP95FrameMs": p95,
                "dynamicP99FrameMs": p99,
                "peakMemoryMiB": 280.0,
                "peakDrawCalls": 42,
                "frameDrops": 0,
                "disconnectRecoveryPassed": True,
                "safetyUiVerified": True,
                "evidenceDigest": ev_hash,
            }
        )
    sig = "sha256:" + hashlib.sha256(f"trusted-ledger:{pack_digest}".encode("utf-8")).hexdigest()
    return {
        "schemaVersion": "0.1.0",
        "packId": pack_id,
        "packVersion": pack_version,
        "packType": pack_type,
        "packDigest": pack_digest,
        "trustSource": {
            "origin": "official-curation-registry",
            "issuerId": "cyclestop-curation-bot",
            "recordId": f"curate-{pack_type}-001",
            "issuedAt": "2026-12-28T08:00:00Z",
            "signatureDigest": sig,
            "externalOnly": True,
        },
        "deviceBenchmarks": bms,
        "reviews": {
            "geo": {"status": "approved", "reviewer": "demo-geo-reviewer-fictional", "reviewedAt": "2026-12-28T08:05:00Z", "recordDigest": sig},
            "rights": {"status": "approved", "reviewer": "demo-rights-reviewer-fictional", "reviewedAt": "2026-12-28T08:06:00Z", "recordDigest": sig},
            "safety": {"status": "approved", "reviewer": "demo-safety-reviewer-fictional", "reviewedAt": "2026-12-28T08:07:00Z", "recordDigest": sig},
            "design": {"status": "approved", "reviewer": "demo-design-reviewer-fictional", "reviewedAt": "2026-12-28T08:08:00Z", "recordDigest": sig},
        },
    }


def generate_all_vectors(vectors_root: Path) -> Dict[str, Any]:
    """Generate the complete unified positive and negative vector suite in spec/asset-packs/v0.1/vectors/."""
    valid_dir = vectors_root / "valid"
    invalid_dir = vectors_root / "invalid"
    evidence_dir = vectors_root / "evidence"
    for d in (valid_dir, invalid_dir, evidence_dir):
        d.mkdir(parents=True, exist_ok=True)

    index_cases: List[Dict[str, Any]] = []

    # ------------------------------------------------------------------
    # POSITIVE VECTORS (4 domains, directory + ZIP + external official evidence)
    # ------------------------------------------------------------------
    png64 = make_png(64, 64)
    arch_glb = make_glb(triangles=12, primitives=1)
    scene_json = (json.dumps(make_scene_descriptor(), indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    scene_manifest = build_manifest(
        pack_type="scene",
        pack_id="cn.cyclestop.vector.scene-minimal",
        name_zh="最小场景向量",
        name_en="Minimal Scene Vector",
        entry="scene.json",
        capabilities=["scene.render.v1", "scene.route.v1"],
        target_zone="official-candidate",
        files_bytes={
            "scene.json": (scene_json, "application/json", "original"),
            "assets/preview.png": (png64, "image/png", "original"),
            "assets/road.png": (png64, "image/png", "original"),
            "assets/arch.glb": (arch_glb, "model/gltf-binary", "original"),
        },
    )
    scene_digest = write_pack_dir(
        valid_dir / "scene-minimal",
        scene_manifest,
        {"scene.json": scene_json, "assets/preview.png": png64, "assets/road.png": png64, "assets/arch.glb": arch_glb},
    )
    zip_pack_dir(valid_dir / "scene-minimal", valid_dir / "scene-minimal.zip")

    scene_ev = make_official_evidence(
        pack_id=scene_manifest["id"],
        pack_version=scene_manifest["version"],
        pack_type="scene",
        pack_digest=scene_digest,
    )
    scene_ev_bytes = (json.dumps(scene_ev, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    (evidence_dir / "scene-minimal.official-evidence.json").write_bytes(scene_ev_bytes)

    # Rider positive
    rider_lod0 = make_glb(triangles=24, primitives=2, joint_count=11)
    rider_lod1 = make_glb(triangles=8, primitives=1, joint_count=11)
    rider_json = (json.dumps(make_rider_descriptor(), indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    rider_manifest = build_manifest(
        pack_type="rider",
        pack_id="cn.cyclestop.vector.rider-minimal",
        name_zh="最小车手向量",
        name_en="Minimal Rider Vector",
        entry="rider.json",
        capabilities=["rider.render.v1", "rider.avatar.v1"],
        target_zone="official-candidate",
        files_bytes={
            "rider.json": (rider_json, "application/json", "original"),
            "assets/preview.png": (png64, "image/png", "original"),
            "assets/kit.png": (png64, "image/png", "original"),
            "assets/rider_lod0.glb": (rider_lod0, "model/gltf-binary", "original"),
            "assets/rider_lod1.glb": (rider_lod1, "model/gltf-binary", "original"),
        },
    )
    rider_digest = write_pack_dir(
        valid_dir / "rider-minimal",
        rider_manifest,
        {
            "rider.json": rider_json,
            "assets/preview.png": png64,
            "assets/kit.png": png64,
            "assets/rider_lod0.glb": rider_lod0,
            "assets/rider_lod1.glb": rider_lod1,
        },
    )
    zip_pack_dir(valid_dir / "rider-minimal", valid_dir / "rider-minimal.zip")
    rider_ev = make_official_evidence(
        pack_id=rider_manifest["id"],
        pack_version=rider_manifest["version"],
        pack_type="rider",
        pack_digest=rider_digest,
    )
    rider_ev_bytes = (json.dumps(rider_ev, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    (evidence_dir / "rider-minimal.official-evidence.json").write_bytes(rider_ev_bytes)

    # Skin positive (creative community palette)
    skin_json = (json.dumps(make_skin_descriptor(), indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    skin_manifest = build_manifest(
        pack_type="skin",
        pack_id="cn.cyclestop.vector.skin-creative",
        name_zh="社区创意皮肤向量",
        name_en="Community Creative Skin Vector",
        entry="skin.json",
        capabilities=["skin.tokens.v1"],
        target_zone="community",
        files_bytes={"skin.json": (skin_json, "application/json", "original")},
    )
    write_pack_dir(valid_dir / "skin-community-creative", skin_manifest, {"skin.json": skin_json})
    zip_pack_dir(valid_dir / "skin-community-creative", valid_dir / "skin-community-creative.zip")

    # HUD positive
    hud_json = (json.dumps(make_hud_descriptor(), indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    hud_manifest = build_manifest(
        pack_type="hud",
        pack_id="cn.cyclestop.vector.hud-minimal",
        name_zh="最小座舱仪表向量",
        name_en="Minimal Cockpit HUD Vector",
        entry="hud.json",
        capabilities=["hud.read.v1"],
        target_zone="official-candidate",
        files_bytes={"hud.json": (hud_json, "application/json", "original")},
    )
    hud_digest = write_pack_dir(valid_dir / "hud-minimal", hud_manifest, {"hud.json": hud_json})
    zip_pack_dir(valid_dir / "hud-minimal", valid_dir / "hud-minimal.zip")
    hud_ev = make_official_evidence(
        pack_id=hud_manifest["id"],
        pack_version=hud_manifest["version"],
        pack_type="hud",
        pack_digest=hud_digest,
    )
    hud_ev_bytes = (json.dumps(hud_ev, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    (evidence_dir / "hud-minimal.official-evidence.json").write_bytes(hud_ev_bytes)

    # Out-of-band host/maintainer-pinned trust ledger anchoring raw SHA-256 of official evidence files
    trusted_ledger = {
        "schemaVersion": "0.1.0",
        "ledgerId": "cyclestop-vector-test-trust-ledger-v0.1",
        "trustRootType": "host-pinned-registry",
        "entries": [
            {
                "recordId": scene_ev["trustSource"]["recordId"],
                "issuerId": scene_ev["trustSource"]["issuerId"],
                "packDigest": scene_digest,
                "evidenceSha256": f"sha256:{sha256_hex(scene_ev_bytes)}",
                "issuedAt": scene_ev["trustSource"]["issuedAt"],
            },
            {
                "recordId": rider_ev["trustSource"]["recordId"],
                "issuerId": rider_ev["trustSource"]["issuerId"],
                "packDigest": rider_digest,
                "evidenceSha256": f"sha256:{sha256_hex(rider_ev_bytes)}",
                "issuedAt": rider_ev["trustSource"]["issuedAt"],
            },
            {
                "recordId": hud_ev["trustSource"]["recordId"],
                "issuerId": hud_ev["trustSource"]["issuerId"],
                "packDigest": hud_digest,
                "evidenceSha256": f"sha256:{sha256_hex(hud_ev_bytes)}",
                "issuedAt": hud_ev["trustSource"]["issuedAt"],
            },
        ],
    }
    (evidence_dir / "trusted-ledger.json").write_text(
        json.dumps(trusted_ledger, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    # Official evidence negative / missing fixtures
    bad_digest_ev = make_official_evidence(
        pack_id=scene_manifest["id"],
        pack_version=scene_manifest["version"],
        pack_type="scene",
        pack_digest="sha256:" + ("0" * 64),
    )
    (evidence_dir / "mismatched-digest.official-evidence.json").write_text(
        json.dumps(bad_digest_ev, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    missing_plat_ev = make_official_evidence(
        pack_id=scene_manifest["id"],
        pack_version=scene_manifest["version"],
        pack_type="scene",
        pack_digest=scene_digest,
        platforms=["macos", "windows", "ipados"],  # android omitted
    )
    (evidence_dir / "missing-android.official-evidence.json").write_text(
        json.dumps(missing_plat_ev, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    sw_render_ev = make_official_evidence(
        pack_id=scene_manifest["id"],
        pack_version=scene_manifest["version"],
        pack_type="scene",
        pack_digest=scene_digest,
        software_renderer=True,
    )
    (evidence_dir / "software-renderer.official-evidence.json").write_text(
        json.dumps(sw_render_ev, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    index_cases.extend(
        [
            {"id": "valid-scene-dir-community", "path": "valid/scene-minimal", "format": "directory", "profile": "community", "expectedExitCode": 0, "expectedVerdict": "PASS", "expectedRuleIds": []},
            {"id": "valid-scene-zip-community", "path": "valid/scene-minimal.zip", "format": "zip", "profile": "community", "expectedExitCode": 0, "expectedVerdict": "PASS", "expectedRuleIds": []},
            {"id": "valid-scene-official-missing-evidence", "path": "valid/scene-minimal", "format": "directory", "profile": "official", "expectedExitCode": 2, "expectedVerdict": "MISSING_EVIDENCE", "expectedRuleIds": ["OFFICIAL_EVIDENCE_MISSING"]},
            {"id": "valid-scene-official-local-only-no-trust-anchor", "path": "valid/scene-minimal.zip", "format": "zip", "profile": "official", "evidencePath": "evidence/scene-minimal.official-evidence.json", "expectedExitCode": 2, "expectedVerdict": "MISSING_EVIDENCE", "expectedRuleIds": ["OFFICIAL_TRUST_ANCHOR_MISSING"]},
            {"id": "valid-scene-official-with-trusted-ledger", "path": "valid/scene-minimal.zip", "format": "zip", "profile": "official", "evidencePath": "evidence/scene-minimal.official-evidence.json", "trustLedgerPath": "evidence/trusted-ledger.json", "expectedExitCode": 0, "expectedVerdict": "PASS", "expectedRuleIds": []},
            {"id": "valid-rider-dir-community", "path": "valid/rider-minimal", "format": "directory", "profile": "community", "expectedExitCode": 0, "expectedVerdict": "PASS", "expectedRuleIds": []},
            {"id": "valid-rider-zip-official", "path": "valid/rider-minimal.zip", "format": "zip", "profile": "official", "evidencePath": "evidence/rider-minimal.official-evidence.json", "trustLedgerPath": "evidence/trusted-ledger.json", "expectedExitCode": 0, "expectedVerdict": "PASS", "expectedRuleIds": []},
            {"id": "valid-skin-creative-community", "path": "valid/skin-community-creative", "format": "directory", "profile": "community", "expectedExitCode": 0, "expectedVerdict": "PASS", "expectedRuleIds": []},
            {"id": "valid-hud-dir-community", "path": "valid/hud-minimal", "format": "directory", "profile": "community", "expectedExitCode": 0, "expectedVerdict": "PASS", "expectedRuleIds": []},
            {"id": "valid-hud-zip-official", "path": "valid/hud-minimal.zip", "format": "zip", "profile": "official", "evidencePath": "evidence/hud-minimal.official-evidence.json", "trustLedgerPath": "evidence/trusted-ledger.json", "expectedExitCode": 0, "expectedVerdict": "PASS", "expectedRuleIds": []},
            {"id": "invalid-official-digest-mismatch", "path": "valid/scene-minimal", "format": "directory", "profile": "official", "evidencePath": "evidence/mismatched-digest.official-evidence.json", "trustLedgerPath": "evidence/trusted-ledger.json", "expectedExitCode": 1, "expectedVerdict": "REJECT", "expectedRuleIds": ["OFFICIAL_EVIDENCE_DIGEST_MISMATCH"]},
            {"id": "missing-official-platform-android", "path": "valid/scene-minimal", "format": "directory", "profile": "official", "evidencePath": "evidence/missing-android.official-evidence.json", "expectedExitCode": 2, "expectedVerdict": "MISSING_EVIDENCE", "expectedRuleIds": ["OFFICIAL_DEVICE_PLATFORM_MISSING"]},
            {"id": "invalid-official-software-renderer", "path": "valid/scene-minimal", "format": "directory", "profile": "official", "evidencePath": "evidence/software-renderer.official-evidence.json", "trustLedgerPath": "evidence/trusted-ledger.json", "expectedExitCode": 1, "expectedVerdict": "REJECT", "expectedRuleIds": ["DEVICE_SOFTWARE_RENDERER_FORBIDDEN"]},
        ]
    )

    # ------------------------------------------------------------------
    # NEGATIVE VECTORS
    # ------------------------------------------------------------------

    # 1. Path traversal inside ZIP
    pt_zip = invalid_dir / "path-traversal.zip"
    with zipfile.ZipFile(pt_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("manifest.json", json.dumps(skin_manifest))
        zf.writestr("../escape.txt", b"escaped")
    index_cases.append(
        {"id": "invalid-path-traversal-zip", "path": "invalid/path-traversal.zip", "format": "zip", "profile": "community", "expectedExitCode": 1, "expectedVerdict": "REJECT", "expectedRuleIds": ["PATH_TRAVERSAL_FORBIDDEN"]}
    )

    # 2. Symlink entry inside ZIP (Unix S_IFLNK mode)
    sym_zip = invalid_dir / "symlink-entry.zip"
    with zipfile.ZipFile(sym_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("manifest.json", json.dumps(skin_manifest))
        sym_info = zipfile.ZipInfo("assets/link.png", date_time=(2026, 12, 28, 0, 0, 0))
        sym_info.external_attr = (stat.S_IFLNK | 0o777) << 16
        zf.writestr(sym_info, b"/etc/passwd")
    index_cases.append(
        {"id": "invalid-symlink-zip", "path": "invalid/symlink-entry.zip", "format": "zip", "profile": "community", "expectedExitCode": 1, "expectedVerdict": "REJECT", "expectedRuleIds": ["CONTAINER_SYMLINK_FORBIDDEN"]}
    )

    # 3. Nested archive (disguised as .png inside pack)
    inner_zip_path = invalid_dir / "_tmp_inner.zip"
    with zipfile.ZipFile(inner_zip_path, "w") as inner:
        inner_info = zipfile.ZipInfo("payload.txt", date_time=(2026, 12, 28, 0, 0, 0))
        inner.writestr(inner_info, b"nested-payload-fixture")
    inner_zip_bytes = inner_zip_path.read_bytes()
    inner_zip_path.unlink()
    nested_dir = invalid_dir / "nested-archive"
    nested_manifest = build_manifest(
        pack_type="scene",
        pack_id="cn.cyclestop.vector.invalid-nested",
        name_zh="嵌套压缩拒绝样例",
        name_en="Nested Archive Reject",
        entry="scene.json",
        capabilities=["scene.render.v1"],
        files_bytes={
            "scene.json": (scene_json, "application/json", "original"),
            "assets/preview.png": (inner_zip_bytes, "image/png", "original"),
            "assets/road.png": (png64, "image/png", "original"),
            "assets/arch.glb": (arch_glb, "model/gltf-binary", "original"),
        },
    )
    write_pack_dir(
        nested_dir,
        nested_manifest,
        {"scene.json": scene_json, "assets/preview.png": inner_zip_bytes, "assets/road.png": png64, "assets/arch.glb": arch_glb},
    )
    index_cases.append(
        {"id": "invalid-nested-archive", "path": "invalid/nested-archive", "format": "directory", "profile": "community", "expectedExitCode": 1, "expectedVerdict": "REJECT", "expectedRuleIds": ["CONTAINER_NESTED_ARCHIVE_FORBIDDEN"]}
    )

    # 4. Unknown field in manifest
    unk_manifest = dict(skin_manifest)
    unk_manifest["unexpectedExtraField"] = "forbidden"
    write_pack_dir(invalid_dir / "unknown-field", unk_manifest, {"skin.json": skin_json})
    index_cases.append(
        {"id": "invalid-unknown-field", "path": "invalid/unknown-field", "format": "directory", "profile": "community", "expectedExitCode": 1, "expectedVerdict": "REJECT", "expectedRuleIds": ["SCHEMA_UNKNOWN_FIELD"]}
    )

    # 5. Duplicate JSON key
    dup_dir = invalid_dir / "duplicate-key"
    dup_dir.mkdir(parents=True, exist_ok=True)
    raw_manifest = json.dumps(skin_manifest, indent=2)
    raw_dup = raw_manifest.replace('"type": "skin",', '"type": "skin",\n  "type": "skin",', 1)
    (dup_dir / "manifest.json").write_text(raw_dup + "\n", encoding="utf-8")
    (dup_dir / "skin.json").write_bytes(skin_json)
    index_cases.append(
        {"id": "invalid-duplicate-key", "path": "invalid/duplicate-key", "format": "directory", "profile": "community", "expectedExitCode": 1, "expectedVerdict": "REJECT", "expectedRuleIds": ["JSON_DUPLICATE_KEY"]}
    )

    # 6. Base64 / Data URI in skin
    bad_skin = make_skin_descriptor()
    bad_skin["modes"]["light"]["surface.primary"] = "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="
    bad_skin_bytes = (json.dumps(bad_skin, indent=2) + "\n").encode("utf-8")
    bad_skin_manifest = build_manifest(
        pack_type="skin",
        pack_id="cn.cyclestop.vector.invalid-skin-base64",
        name_zh="内嵌DataURI拒绝样例",
        name_en="Skin Base64 Data URI Reject",
        entry="skin.json",
        capabilities=["skin.tokens.v1"],
        files_bytes={"skin.json": (bad_skin_bytes, "application/json", "original")},
    )
    write_pack_dir(invalid_dir / "skin-base64-data-uri", bad_skin_manifest, {"skin.json": bad_skin_bytes})
    index_cases.append(
        {"id": "invalid-skin-base64-data-uri", "path": "invalid/skin-base64-data-uri", "format": "directory", "profile": "community", "expectedExitCode": 1, "expectedVerdict": "REJECT", "expectedRuleIds": ["INERT_DATA_URI_OR_BASE64_FORBIDDEN"]}
    )

    # 7. Script disguised as PNG image
    script_payload = b"<script>alert('xss')</script>\n"
    disguised_manifest = build_manifest(
        pack_type="scene",
        pack_id="cn.cyclestop.vector.invalid-script-image",
        name_zh="脚本伪装图片拒绝样例",
        name_en="Script Disguised Image Reject",
        entry="scene.json",
        capabilities=["scene.render.v1"],
        files_bytes={
            "scene.json": (scene_json, "application/json", "original"),
            "assets/preview.png": (script_payload, "image/png", "original"),
            "assets/road.png": (png64, "image/png", "original"),
            "assets/arch.glb": (arch_glb, "model/gltf-binary", "original"),
        },
    )
    write_pack_dir(
        invalid_dir / "script-disguised-as-image",
        disguised_manifest,
        {"scene.json": scene_json, "assets/preview.png": script_payload, "assets/road.png": png64, "assets/arch.glb": arch_glb},
    )
    index_cases.append(
        {"id": "invalid-script-disguised-image", "path": "invalid/script-disguised-as-image", "format": "directory", "profile": "community", "expectedExitCode": 1, "expectedVerdict": "REJECT", "expectedRuleIds": ["INERT_SCRIPT_OR_EXECUTABLE_DETECTED", "BINARY_MAGIC_MISMATCH"]}
    )

    # 8. Oversized texture (4096x4096) + VRAM (> 128 MiB) + self-reported budget bypass!
    big_png_1 = make_png(4096, 4096, rgb=(10, 20, 30))
    big_png_2 = make_png(4096, 4096, rgb=(20, 30, 40))
    lying_scene = make_scene_descriptor(max_texture_edge=1024, vram_mib=8.0, draw_calls=1, triangles=12)
    lying_scene_bytes = (json.dumps(lying_scene, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    big_manifest = build_manifest(
        pack_type="scene",
        pack_id="cn.cyclestop.vector.invalid-oversized-vram",
        name_zh="超大贴图与显存自报绕过拒绝样例",
        name_en="Oversized Texture and VRAM Bypass Reject",
        entry="scene.json",
        capabilities=["scene.render.v1"],
        files_bytes={
            "scene.json": (lying_scene_bytes, "application/json", "original"),
            "assets/preview.png": (big_png_1, "image/png", "original"),
            "assets/road.png": (big_png_2, "image/png", "original"),
            "assets/arch.glb": (arch_glb, "model/gltf-binary", "original"),
        },
    )
    write_pack_dir(
        invalid_dir / "scene-oversized-texture-vram-bypass",
        big_manifest,
        {"scene.json": lying_scene_bytes, "assets/preview.png": big_png_1, "assets/road.png": big_png_2, "assets/arch.glb": arch_glb},
    )
    index_cases.append(
        {
            "id": "invalid-oversized-texture-vram-bypass",
            "path": "invalid/scene-oversized-texture-vram-bypass",
            "format": "directory",
            "profile": "community",
            "expectedExitCode": 1,
            "expectedVerdict": "REJECT",
            "expectedRuleIds": ["BUDGET_SCENE_TEXTURE_EDGE_EXCEEDED", "BUDGET_SCENE_VRAM_EXCEEDED", "BUDGET_SELF_REPORT_BYPASS_DETECTED"],
        }
    )

    # 9. Missing rights & author attribution
    no_rights_manifest = dict(skin_manifest)
    no_rights_manifest.pop("author", None)
    no_rights_manifest["rights"] = []
    write_pack_dir(invalid_dir / "missing-rights-and-attribution", no_rights_manifest, {"skin.json": skin_json})
    index_cases.append(
        {"id": "invalid-missing-rights-attribution", "path": "invalid/missing-rights-and-attribution", "format": "directory", "profile": "community", "expectedExitCode": 1, "expectedVerdict": "REJECT", "expectedRuleIds": ["SCHEMA_REQUIRED_FIELD_MISSING", "RIGHTS_UNRESOLVED_REFERENCE"]}
    )

    # 10. HUD requesting BLE write
    ble_hud = make_hud_descriptor()
    ble_hud["widgets"].append(
        {"id": "w-ble", "kind": "number", "bind": "ble.writeTargetPowerW", "slot": "aux", "grid": {"col": 9, "row": 0, "colSpan": 2, "rowSpan": 1}}
    )
    ble_hud_bytes = (json.dumps(ble_hud, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    ble_manifest = build_manifest(
        pack_type="hud",
        pack_id="cn.cyclestop.vector.invalid-hud-ble",
        name_zh="HUD写BLE拒绝样例",
        name_en="HUD BLE Write Reject",
        entry="hud.json",
        capabilities=["hud.read.v1", "ble.write.v1"],
        files_bytes={"hud.json": (ble_hud_bytes, "application/json", "original")},
    )
    write_pack_dir(invalid_dir / "hud-ble-write", ble_manifest, {"hud.json": ble_hud_bytes})
    index_cases.append(
        {"id": "invalid-hud-ble-write", "path": "invalid/hud-ble-write", "format": "directory", "profile": "community", "expectedExitCode": 1, "expectedVerdict": "REJECT", "expectedRuleIds": ["CAPABILITY_FORBIDDEN_FOR_TYPE", "HUD_WRITE_OR_BLE_FORBIDDEN"]}
    )

    # 11. HUD covering safety bottom bar + blur + missing elapsedSec + >10Hz
    unsafe_hud = make_hud_descriptor()
    unsafe_hud["telemetryContract"]["requiredFields"] = ["powerW"]
    unsafe_hud["widgets"] = [w for w in unsafe_hud["widgets"] if w.get("bind") != "elapsedSec"]
    unsafe_hud["effects"]["blurPx"] = 8
    unsafe_hud["performance"]["refreshHz"] = 30
    unsafe_hud["viewportCoordination"]["safetyTopLayer"]["allowHide"] = True
    unsafe_hud["viewportCoordination"]["safetyTopLayer"]["allowOverlap"] = True
    unsafe_hud_bytes = (json.dumps(unsafe_hud, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    unsafe_hud_manifest = build_manifest(
        pack_type="hud",
        pack_id="cn.cyclestop.vector.invalid-hud-safety",
        name_zh="HUD覆盖安全底栏拒绝样例",
        name_en="HUD Cover Safety Bar Reject",
        entry="hud.json",
        capabilities=["hud.read.v1"],
        files_bytes={"hud.json": (unsafe_hud_bytes, "application/json", "original")},
    )
    write_pack_dir(invalid_dir / "hud-cover-safety-bar", unsafe_hud_manifest, {"hud.json": unsafe_hud_bytes})
    index_cases.append(
        {
            "id": "invalid-hud-cover-safety-bar",
            "path": "invalid/hud-cover-safety-bar",
            "format": "directory",
            "profile": "community",
            "expectedExitCode": 1,
            "expectedVerdict": "REJECT",
            "expectedRuleIds": ["HUD_SAFETY_LAYER_TAMPER_FORBIDDEN", "HUD_ZERO_BLUR_VIOLATED", "BUDGET_HUD_REFRESH_HZ_EXCEEDED", "HUD_ELAPSED_SEC_REQUIRED"],
        }
    )

    # 12. Skin overriding emergency unload / legal zones + small wet-hand touch targets
    unsafe_skin = make_skin_descriptor()
    unsafe_skin["modes"]["dark"]["emergencyUnload.background"] = "#000000"
    unsafe_skin["modes"]["dark"]["legal.footer.text"] = "#000000"
    unsafe_skin["touchTargets"]["desktopMinPx"] = 24
    unsafe_skin["touchTargets"]["pauseEndSpacingDp"] = 6
    unsafe_skin_bytes = (json.dumps(unsafe_skin, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    unsafe_skin_manifest = build_manifest(
        pack_type="skin",
        pack_id="cn.cyclestop.vector.invalid-skin-safety",
        name_zh="皮肤覆盖急卸与法律区拒绝样例",
        name_en="Skin Emergency and Legal Override Reject",
        entry="skin.json",
        capabilities=["skin.tokens.v1"],
        files_bytes={"skin.json": (unsafe_skin_bytes, "application/json", "original")},
    )
    write_pack_dir(invalid_dir / "skin-override-emergency-legal", unsafe_skin_manifest, {"skin.json": unsafe_skin_bytes})
    index_cases.append(
        {
            "id": "invalid-skin-override-emergency-legal",
            "path": "invalid/skin-override-emergency-legal",
            "format": "directory",
            "profile": "community",
            "expectedExitCode": 1,
            "expectedVerdict": "REJECT",
            "expectedRuleIds": ["SKIN_PROTECTED_SURFACE_OVERRIDE_FORBIDDEN", "SKIN_TOUCH_TARGET_OR_SPACING_TOO_SMALL"],
        }
    )

    # 13. Scene geographic redline (WGS84/border text + PNG GPS metadata)
    geo_scene = make_scene_descriptor()
    geo_scene["world"]["name"]["en"] = "National Border EPSG:4326 Unredacted Aerial"
    geo_scene_bytes = (json.dumps(geo_scene, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    gps_png = make_png(64, 64, text_chunks=[("GPSLatitude", "39.9042N"), ("CRS", "EPSG:4326")])
    geo_manifest = build_manifest(
        pack_type="scene",
        pack_id="cn.cyclestop.vector.invalid-scene-geo",
        name_zh="地理红线拒绝样例",
        name_en="Scene Geo Redline Reject",
        entry="scene.json",
        capabilities=["scene.render.v1"],
        files_bytes={
            "scene.json": (geo_scene_bytes, "application/json", "original"),
            "assets/preview.png": (gps_png, "image/png", "original"),
            "assets/road.png": (png64, "image/png", "original"),
            "assets/arch.glb": (arch_glb, "model/gltf-binary", "original"),
        },
    )
    write_pack_dir(
        invalid_dir / "scene-geo-redline",
        geo_manifest,
        {"scene.json": geo_scene_bytes, "assets/preview.png": gps_png, "assets/road.png": png64, "assets/arch.glb": arch_glb},
    )
    index_cases.append(
        {
            "id": "invalid-scene-geo-redline",
            "path": "invalid/scene-geo-redline",
            "format": "directory",
            "profile": "community",
            "expectedExitCode": 1,
            "expectedVerdict": "REJECT",
            "expectedRuleIds": ["GEO_REDLINE_CONTENT_FORBIDDEN", "GEO_IMAGE_METADATA_FORBIDDEN"],
        }
    )

    # 14. Rider skeleton cycle + no LOD / no downgrade
    bad_rider = make_rider_descriptor()
    bad_rider["bones"][1]["parentIndex"] = 2
    bad_rider["bones"][2]["parentIndex"] = 1
    bad_rider["lods"] = []
    bad_rider["concurrency"]["lodCount"] = 0
    bad_rider["concurrency"]["allowHostNonSelfDowngrade"] = False
    bad_rider_bytes = (json.dumps(bad_rider, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    bad_rider_manifest = build_manifest(
        pack_type="rider",
        pack_id="cn.cyclestop.vector.invalid-rider-cycle",
        name_zh="骨架环与缺LOD拒绝样例",
        name_en="Rider Skeleton Cycle and Missing LOD Reject",
        entry="rider.json",
        capabilities=["rider.render.v1"],
        files_bytes={
            "rider.json": (bad_rider_bytes, "application/json", "original"),
            "assets/preview.png": (png64, "image/png", "original"),
            "assets/kit.png": (png64, "image/png", "original"),
            "assets/rider_lod0.glb": (rider_lod0, "model/gltf-binary", "original"),
        },
    )
    write_pack_dir(
        invalid_dir / "rider-skeleton-cycle-no-lod",
        bad_rider_manifest,
        {"rider.json": bad_rider_bytes, "assets/preview.png": png64, "assets/kit.png": png64, "assets/rider_lod0.glb": rider_lod0},
    )
    index_cases.append(
        {
            "id": "invalid-rider-cycle-no-lod",
            "path": "invalid/rider-skeleton-cycle-no-lod",
            "format": "directory",
            "profile": "community",
            "expectedExitCode": 1,
            "expectedVerdict": "REJECT",
            "expectedRuleIds": ["RIDER_SKELETON_CYCLE_FORBIDDEN", "RIDER_CONCURRENCY_LOD_OR_DOWNGRADE_REQUIRED"],
        }
    )

    # 15. Self-attested official evidence inside pack
    self_ev_bytes = b'{"selfCertified": true}\n'
    self_manifest = build_manifest(
        pack_type="skin",
        pack_id="cn.cyclestop.vector.invalid-self-attest",
        name_zh="包自证官方身份拒绝样例",
        name_en="Self Attested Official Reject",
        entry="skin.json",
        capabilities=["skin.tokens.v1"],
        files_bytes={
            "skin.json": (skin_json, "application/json", "original"),
            "official-evidence.json": (self_ev_bytes, "application/json", "original"),
        },
    )
    self_manifest["officialApproved"] = True
    write_pack_dir(
        invalid_dir / "self-attested-official",
        self_manifest,
        {"skin.json": skin_json, "official-evidence.json": self_ev_bytes},
    )
    index_cases.append(
        {
            "id": "invalid-self-attested-official",
            "path": "invalid/self-attested-official",
            "format": "directory",
            "profile": "official",
            "expectedExitCode": 1,
            "expectedVerdict": "REJECT",
            "expectedRuleIds": ["TRUST_SELF_ATTESTATION_FORBIDDEN"],
        }
    )

    index_doc = {
        "schemaVersion": "0.1.0",
        "description": "Unified positive and negative test vectors for CycleStop Open Asset Pack Spec v0.1 (shared across CLI, desktop, and mobile).",
        "caseCount": len(index_cases),
        "cases": index_cases,
    }
    (vectors_root / "index.json").write_text(
        json.dumps(index_doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    return index_doc


if __name__ == "__main__":
    repo_root = Path(__file__).resolve().parents[3]
    out = generate_all_vectors(repo_root / "spec" / "asset-packs" / "v0.1" / "vectors")
    print(f"Generated {out['caseCount']} unified test vector cases.")
