"""Scene & Segment Pack semantic, geo-compliance, route math, and anti-bypass budget validator."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Dict, Optional

from ..constants import (
    MIB,
    SCENE_MAX_DECODED_VRAM_BYTES,
    SCENE_MAX_MOBILE_DRAW_CALLS,
    SCENE_MAX_TEXTURE_EDGE_PX,
    SCENE_TRIANGLE_LIMITS,
)
from ..report import ValidationContext
from ..schema_engine import load_schema_validator
from .common import CommonValidationResult

_GEO_REDLINE_KEY_RE = re.compile(
    r"(?i)^(lat|lon|lng|latitude|longitude|wgs84|crs|epsg|srid|gps|georeference|geotransform|adminDivision|nationalBorder)$"
)
_GEO_REDLINE_TEXT_RE = re.compile(
    r"(?i)(\bwgs84\b|\bepsg\s*:\s*\d+\b|\blatitude\b|\blongitude\b|\bgeotiff\b|unredacted\s+aerial|national\s+border|admin(?:istrative)?\s+division|military\s+base|国界|行政区划|涉密|敏感点位|未脱敏航拍|真实经纬)"
)


def _is_int(val: Any) -> bool:
    return isinstance(val, int) and not isinstance(val, bool)


def _is_num(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool)


def _scan_scene_geo(node: Any, ctx: ValidationContext, pointer: str = "") -> None:
    if isinstance(node, dict):
        for k, v in node.items():
            esc = k.replace("~", "~0").replace("/", "~1")
            ptr = f"{pointer}/{esc}"
            if _GEO_REDLINE_KEY_RE.match(k):
                ctx.add_error(
                    "GEO_FORBIDDEN_COORDINATE_OR_CRS_KEY",
                    "geo",
                    f"Forbidden real-world geographic key detected in scene.json: {k}",
                    path="scene.json",
                    json_pointer=ptr,
                )
            _scan_scene_geo(v, ctx, ptr)
    elif isinstance(node, list):
        for idx, item in enumerate(node):
            _scan_scene_geo(item, ctx, f"{pointer}/{idx}")
    elif isinstance(node, str):
        if _GEO_REDLINE_TEXT_RE.search(node):
            ctx.add_error(
                "GEO_REDLINE_CONTENT_FORBIDDEN",
                "geo",
                f"Forbidden geographic, border, administrative, or aerial reference detected at {pointer or '/'}",
                path="scene.json",
                json_pointer=pointer or "/",
            )


def _check_localized_non_blank(obj: Any, pointer: str, ctx: ValidationContext) -> None:
    if not isinstance(obj, dict):
        return
    for lang, val in obj.items():
        if isinstance(val, str) and not val.strip():
            ctx.add_error(
                "SCENE_BLANK_TEXT_FORBIDDEN",
                "schema",
                f"scene.json localized text at {pointer}/{lang} cannot be whitespace-only",
                path="scene.json",
                json_pointer=f"{pointer}/{lang}",
            )


def _validate_segments(scene: Dict[str, Any], ctx: ValidationContext) -> set[str]:
    segment_ids: set[str] = set()
    segments = scene.get("segments")
    if not isinstance(segments, list):
        return segment_ids

    for s_idx, seg in enumerate(segments):
        if not isinstance(seg, dict):
            continue
        s_ptr = f"/segments/{s_idx}"
        _check_localized_non_blank(seg.get("name"), f"{s_ptr}/name", ctx)

        sid = seg.get("id")
        if isinstance(sid, str):
            if sid in segment_ids:
                ctx.add_error(
                    "SCENE_DUPLICATE_SEGMENT_ID",
                    "type_checks",
                    f"Duplicate segment id: {sid}",
                    path="scene.json",
                    json_pointer=f"{s_ptr}/id",
                )
            segment_ids.add(sid)

        samples = seg.get("samples")
        if not isinstance(samples, list) or len(samples) < 2:
            continue

        valid_samples = [
            s
            for s in samples
            if isinstance(s, dict)
            and _is_int(s.get("distanceMm"))
            and _is_int(s.get("elevationMm"))
            and _is_int(s.get("gradeBps"))
        ]
        if len(valid_samples) != len(samples):
            continue

        first_dist = samples[0]["distanceMm"]
        if first_dist != 0:
            ctx.add_error(
                "SCENE_ROUTE_START_NOT_ZERO",
                "type_checks",
                f"Segment {sid} first sample distanceMm must be 0, got {first_dist}",
                path="scene.json",
                json_pointer=f"{s_ptr}/samples/0/distanceMm",
            )

        recomputed_ascent = 0
        recomputed_max_grade = -10000
        prev = samples[0]
        for p_idx in range(1, len(samples)):
            cur = samples[p_idx]
            d_dist = cur["distanceMm"] - prev["distanceMm"]
            if d_dist <= 0:
                ctx.add_error(
                    "SCENE_ROUTE_NON_MONOTONIC_DISTANCE",
                    "type_checks",
                    f"Segment {sid} sample {p_idx} distanceMm must strictly increase (delta={d_dist})",
                    path="scene.json",
                    json_pointer=f"{s_ptr}/samples/{p_idx}/distanceMm",
                )
                prev = cur
                continue
            d_elev = cur["elevationMm"] - prev["elevationMm"]
            if d_elev > 0:
                recomputed_ascent += d_elev

            expected_grade_bps = round((d_elev / d_dist) * 10000.0)
            declared_grade_bps = cur["gradeBps"]
            if abs(declared_grade_bps - expected_grade_bps) > 25:
                ctx.add_error(
                    "SCENE_ROUTE_GRADE_INCONSISTENT",
                    "type_checks",
                    f"Segment {sid} sample {p_idx} gradeBps={declared_grade_bps} contradicts recomputed {expected_grade_bps} bps",
                    path="scene.json",
                    json_pointer=f"{s_ptr}/samples/{p_idx}/gradeBps",
                    unit="bps",
                    measured=declared_grade_bps,
                    limit=expected_grade_bps,
                )
            recomputed_max_grade = max(recomputed_max_grade, declared_grade_bps)
            prev = cur

        end_dist = seg.get("endDistanceMm")
        if _is_int(end_dist) and samples[-1]["distanceMm"] != end_dist:
            ctx.add_error(
                "SCENE_ROUTE_END_DISTANCE_MISMATCH",
                "type_checks",
                f"Segment {sid} last sample distanceMm ({samples[-1]['distanceMm']}) != endDistanceMm ({end_dist})",
                path="scene.json",
                json_pointer=f"{s_ptr}/endDistanceMm",
            )

        declared_ascent = seg.get("totalAscentMm")
        if _is_int(declared_ascent) and abs(declared_ascent - recomputed_ascent) > 50:
            ctx.add_error(
                "SCENE_ROUTE_ASCENT_MISMATCH",
                "type_checks",
                f"Segment {sid} totalAscentMm ({declared_ascent}) != recomputed ({recomputed_ascent})",
                path="scene.json",
                json_pointer=f"{s_ptr}/totalAscentMm",
                unit="mm",
                measured=recomputed_ascent,
                limit=declared_ascent,
            )

        declared_max_grade = seg.get("maxGradeBps")
        if recomputed_max_grade != -10000 and _is_int(declared_max_grade) and abs(declared_max_grade - recomputed_max_grade) > 25:
            ctx.add_error(
                "SCENE_ROUTE_MAX_GRADE_MISMATCH",
                "type_checks",
                f"Segment {sid} maxGradeBps ({declared_max_grade}) != recomputed ({recomputed_max_grade})",
                path="scene.json",
                json_pointer=f"{s_ptr}/maxGradeBps",
            )

        # Loop closure check
        if seg.get("topology") == "loop":
            raw_tol = seg.get("loopClosureToleranceMm", 500)
            if _is_int(raw_tol):
                elev_gap = abs(samples[-1]["elevationMm"] - samples[0]["elevationMm"])
                if elev_gap > raw_tol:
                    ctx.add_error(
                        "SCENE_LOOP_CLOSURE_EXCEEDED",
                        "type_checks",
                        f"Loop segment {sid} elevation closure gap {elev_gap}mm exceeds tolerance {raw_tol}mm",
                        path="scene.json",
                        json_pointer=f"{s_ptr}/loopClosureToleranceMm",
                        unit="mm",
                        measured=elev_gap,
                        limit=raw_tol,
                    )

        # Section contiguity check
        sections = seg.get("sections")
        if isinstance(sections, list) and sections:
            expected_start = 0
            sections_valid_types = True
            for sec_idx, sec in enumerate(sections):
                if not isinstance(sec, dict) or not _is_int(sec.get("startDistanceMm")) or not _is_int(sec.get("endDistanceMm")):
                    sections_valid_types = False
                    continue
                if sec["startDistanceMm"] != expected_start or sec["endDistanceMm"] <= sec["startDistanceMm"]:
                    ctx.add_error(
                        "SCENE_SECTION_RANGE_INVALID",
                        "type_checks",
                        f"Segment {sid} section {sec_idx} has invalid or non-contiguous distance range",
                        path="scene.json",
                        json_pointer=f"{s_ptr}/sections/{sec_idx}",
                    )
                expected_start = sec["endDistanceMm"]
            if sections_valid_types and _is_int(end_dist) and expected_start != end_dist:
                ctx.add_error(
                    "SCENE_SECTION_COVERAGE_MISMATCH",
                    "type_checks",
                    f"Segment {sid} sections end at {expected_start}mm != endDistanceMm {end_dist}mm",
                    path="scene.json",
                    json_pointer=f"{s_ptr}/sections",
                )

        # Reverse route consistency check
        if seg.get("allowReverse") is True and "reverseGateOrder" in seg:
            gates = seg.get("reverseGateOrder")
            if isinstance(gates, list) and all(isinstance(g, str) for g in gates):
                if len(gates) != len(set(gates)):
                    ctx.add_error(
                        "SCENE_REVERSE_GATE_DUPLICATE",
                        "type_checks",
                        f"Segment {sid} reverseGateOrder contains duplicate gate IDs",
                        path="scene.json",
                        json_pointer=f"{s_ptr}/reverseGateOrder",
                    )

    return segment_ids


def validate_scene(
    common: CommonValidationResult,
    spec_dir: Optional[Path],
    ctx: ValidationContext,
) -> None:
    scene = common.entry_data
    schema = load_schema_validator("scene.schema.json", spec_dir=spec_dir)
    for viol in schema.validate(scene):
        ctx.add_error(viol.rule_id, "schema", viol.message, path="scene.json", json_pointer=viol.json_pointer)

    _scan_scene_geo(scene, ctx)

    # Scan filenames for forbidden geo keywords
    for rel in common.file_digests:
        if _GEO_REDLINE_TEXT_RE.search(rel):
            ctx.add_error(
                "GEO_REDLINE_FILENAME_FORBIDDEN",
                "geo",
                f"Filename implies forbidden geographic or unredacted aerial data: {rel}",
                path=rel,
            )

    world = scene.get("world")
    if isinstance(world, dict):
        _check_localized_non_blank(world.get("name"), "/world/name", ctx)

    segment_ids = _validate_segments(scene, ctx)

    # Cross-reference checks (weather, landmarks, materials, instances, preview)
    weather_variants = scene.get("weatherVariants")
    weather_ids = {
        w["id"]
        for w in (weather_variants if isinstance(weather_variants, list) else [])
        if isinstance(w, dict) and isinstance(w.get("id"), str)
    }
    default_weather = world.get("defaultWeatherId") if isinstance(world, dict) else None
    if isinstance(default_weather, str) and default_weather and default_weather not in weather_ids:
        ctx.add_error(
            "SCENE_UNKNOWN_WEATHER_REF",
            "type_checks",
            f"world.defaultWeatherId {default_weather!r} not found in weatherVariants",
            path="scene.json",
            json_pointer="/world/defaultWeatherId",
        )

    landmarks = scene.get("landmarks")
    if isinstance(landmarks, list):
        for idx, lm in enumerate(landmarks):
            if not isinstance(lm, dict):
                continue
            lm_seg = lm.get("segmentId")
            if isinstance(lm_seg, str) and lm_seg not in segment_ids:
                ctx.add_error(
                    "SCENE_LANDMARK_UNKNOWN_SEGMENT",
                    "type_checks",
                    f"Landmark {lm.get('id')} references unknown segmentId {lm_seg!r}",
                    path="scene.json",
                    json_pointer=f"/landmarks/{idx}/segmentId",
                )
            mpath = lm.get("meshPath")
            if isinstance(mpath, str) and mpath not in common.file_digests:
                ctx.add_error(
                    "SCENE_MISSING_ASSET_REF",
                    "type_checks",
                    f"Landmark meshPath not in manifest.files[]: {mpath}",
                    path=mpath,
                    json_pointer=f"/landmarks/{idx}/meshPath",
                )

    preview = scene.get("preview")
    if isinstance(preview, dict):
        thumb = preview.get("thumbnailPath")
        if isinstance(thumb, str) and thumb not in common.file_digests:
            ctx.add_error(
                "SCENE_MISSING_ASSET_REF",
                "type_checks",
                f"preview.thumbnailPath not in manifest.files[]: {thumb}",
                path=thumb,
                json_pointer="/preview/thumbnailPath",
            )

    materials = scene.get("materials")
    if isinstance(materials, list):
        for idx, mat in enumerate(materials):
            if not isinstance(mat, dict):
                continue
            for tex_field in ("baseColorTexture", "normalTexture"):
                tpath = mat.get(tex_field)
                if isinstance(tpath, str) and tpath not in common.file_digests:
                    ctx.add_error(
                        "SCENE_MISSING_ASSET_REF",
                        "type_checks",
                        f"Material {tex_field} not in manifest.files[]: {tpath}",
                        path=tpath,
                        json_pointer=f"/materials/{idx}/{tex_field}",
                    )

    # Anti-self-reported budget verification from ACTUAL parsed textures and GLBs
    all_images = list(common.images.values())
    for glb in common.glbs.values():
        all_images.extend(glb.embedded_images)

    actual_max_edge = 0
    actual_texture_vram = 0
    for img in all_images:
        edge = max(img.width, img.height)
        actual_max_edge = max(actual_max_edge, edge)
        actual_texture_vram += img.decoded_vram_bytes
        if edge > SCENE_MAX_TEXTURE_EDGE_PX:
            ctx.add_error(
                "BUDGET_SCENE_TEXTURE_EDGE_EXCEEDED",
                "budget",
                f"Actual decoded texture edge {edge}px exceeds {SCENE_MAX_TEXTURE_EDGE_PX}px limit: {img.path}",
                path=img.path,
                unit="px",
                measured=edge,
                limit=SCENE_MAX_TEXTURE_EDGE_PX,
            )

    instances = scene.get("instances")
    actual_draw_calls = 0
    actual_triangles = 0
    actual_glb_buffer_bytes = sum(g.buffer_bytes for g in common.glbs.values())

    if isinstance(instances, list) and instances:
        for idx, inst in enumerate(instances):
            if not isinstance(inst, dict):
                continue
            mpath = inst.get("meshPath")
            if isinstance(mpath, str) and mpath not in common.file_digests:
                ctx.add_error(
                    "SCENE_MISSING_ASSET_REF",
                    "type_checks",
                    f"Instance meshPath not in manifest.files[]: {mpath}",
                    path=mpath,
                    json_pointer=f"/instances/{idx}/meshPath",
                )
            if isinstance(mpath, str) and mpath in common.glbs:
                actual_draw_calls += common.glbs[mpath].draw_calls
                actual_triangles += common.glbs[mpath].triangles
    else:
        for glb in common.glbs.values():
            actual_draw_calls += glb.draw_calls
            actual_triangles += glb.triangles

    actual_total_vram = actual_texture_vram + actual_glb_buffer_bytes
    actual_vram_mib = round(actual_total_vram / MIB, 4)

    ctx.metrics.update(
        {
            "actualMaxTextureEdgePx": actual_max_edge,
            "actualDecodedVramBytes": actual_total_vram,
            "actualDecodedVramMiB": actual_vram_mib,
            "actualMobileDrawCalls": actual_draw_calls,
            "actualMobileTriangles": actual_triangles,
        }
    )

    if actual_total_vram > SCENE_MAX_DECODED_VRAM_BYTES:
        ctx.add_error(
            "BUDGET_SCENE_VRAM_EXCEEDED",
            "budget",
            f"Actual decoded VRAM ({actual_vram_mib:.2f} MiB) exceeds 128 MiB limit",
            path="scene.json",
            unit="MiB",
            measured=actual_vram_mib,
            limit=128.0,
        )

    if actual_draw_calls > SCENE_MAX_MOBILE_DRAW_CALLS:
        ctx.add_error(
            "BUDGET_SCENE_DRAW_CALLS_EXCEEDED",
            "budget",
            f"Actual parsed GLB draw calls ({actual_draw_calls}) exceed {SCENE_MAX_MOBILE_DRAW_CALLS}",
            path="scene.json",
            unit="drawCalls",
            measured=actual_draw_calls,
            limit=SCENE_MAX_MOBILE_DRAW_CALLS,
        )

    budget = scene.get("budget")
    if isinstance(budget, dict):
        raw_tier = budget.get("budgetTier", "mobile-standard")
        tier = raw_tier if isinstance(raw_tier, str) else "mobile-standard"
        tri_limit = SCENE_TRIANGLE_LIMITS.get(tier, SCENE_TRIANGLE_LIMITS["mobile-standard"])
        ctx.metrics["triangleTierLimit"] = tri_limit

        if actual_triangles > tri_limit:
            ctx.add_error(
                "BUDGET_SCENE_TRIANGLES_EXCEEDED",
                "budget",
                f"Actual parsed GLB triangles ({actual_triangles}) exceed {tier} limit ({tri_limit})",
                path="scene.json",
                unit="triangles",
                measured=actual_triangles,
                limit=tri_limit,
            )

        declared_tri = budget.get("mobileVisibleTriangles")
        if _is_int(declared_tri) and declared_tri > tri_limit:
            ctx.add_error(
                "BUDGET_SCENE_TRIANGLES_EXCEEDED",
                "budget",
                f"Declared mobileVisibleTriangles ({declared_tri}) exceeds {tier} limit ({tri_limit})",
                path="scene.json",
                json_pointer="/budget/mobileVisibleTriangles",
                unit="triangles",
                measured=declared_tri,
                limit=tri_limit,
            )

        decl_edge = budget.get("maxTextureEdgePx")
        if _is_int(decl_edge) and actual_max_edge > decl_edge:
            ctx.add_error(
                "BUDGET_SELF_REPORT_BYPASS_DETECTED",
                "budget",
                f"Actual texture edge ({actual_max_edge}px) exceeds self-reported budget.maxTextureEdgePx ({decl_edge}px)",
                path="scene.json",
                json_pointer="/budget/maxTextureEdgePx",
                unit="px",
                measured=actual_max_edge,
                limit=decl_edge,
            )

        decl_vram = budget.get("decodedVramMiB")
        if _is_num(decl_vram) and actual_vram_mib > float(decl_vram) + 0.05:
            ctx.add_error(
                "BUDGET_SELF_REPORT_BYPASS_DETECTED",
                "budget",
                f"Actual decoded VRAM ({actual_vram_mib:.2f} MiB) exceeds self-reported budget.decodedVramMiB ({decl_vram} MiB)",
                path="scene.json",
                json_pointer="/budget/decodedVramMiB",
                unit="MiB",
                measured=actual_vram_mib,
                limit=decl_vram,
            )

        decl_dcs = budget.get("mobileVisibleDrawCalls")
        if _is_int(decl_dcs) and actual_draw_calls > decl_dcs:
            ctx.add_error(
                "BUDGET_SELF_REPORT_BYPASS_DETECTED",
                "budget",
                f"Actual parsed draw calls ({actual_draw_calls}) exceed self-reported budget.mobileVisibleDrawCalls ({decl_dcs})",
                path="scene.json",
                json_pointer="/budget/mobileVisibleDrawCalls",
                unit="drawCalls",
                measured=actual_draw_calls,
                limit=decl_dcs,
            )

        if _is_int(declared_tri) and actual_triangles > declared_tri:
            ctx.add_error(
                "BUDGET_SELF_REPORT_BYPASS_DETECTED",
                "budget",
                f"Actual parsed triangles ({actual_triangles}) exceed self-reported budget.mobileVisibleTriangles ({declared_tri})",
                path="scene.json",
                json_pointer="/budget/mobileVisibleTriangles",
                unit="triangles",
                measured=actual_triangles,
                limit=declared_tri,
            )
