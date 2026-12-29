"""Rider & Gear Pack skeleton DAG, anchors, LOD concurrency, and anti-bypass budget validator."""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any, Dict, List, Optional

from ..constants import (
    RIDER_BONE_LIMITS,
    RIDER_MAX_DRAW_CALLS,
    RIDER_MAX_TEXTURE_EDGE_PX,
    RIDER_REQUIRED_BONES,
)
from ..report import ValidationContext
from ..schema_engine import load_schema_validator
from .common import CommonValidationResult


def _is_int(val: Any) -> bool:
    return isinstance(val, int) and not isinstance(val, bool)


def _is_num(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool)


def _validate_skeleton(rider: Dict[str, Any], ctx: ValidationContext) -> int:
    bones = rider.get("bones")
    if not isinstance(bones, list):
        return 0

    bone_count = len(bones)
    raw_tier = rider.get("skeletonTier", "standard")
    tier = raw_tier if isinstance(raw_tier, str) else "standard"
    bone_limit = RIDER_BONE_LIMITS.get(tier, RIDER_BONE_LIMITS["standard"])
    ctx.metrics["boneCount"] = bone_count
    ctx.metrics["boneTierLimit"] = bone_limit

    if bone_count > bone_limit:
        ctx.add_error(
            "BUDGET_RIDER_BONES_EXCEEDED",
            "budget",
            f"Rider skeleton has {bone_count} bones, exceeding {tier} tier ceiling ({bone_limit})",
            path="rider.json",
            json_pointer="/bones",
            unit="bones",
            measured=bone_count,
            limit=bone_limit,
        )

    ids: set[str] = set()
    root_count = 0
    parents: List[int] = []

    for idx, bone in enumerate(bones):
        if not isinstance(bone, dict):
            parents.append(-2)
            continue
        bid = bone.get("id")
        if isinstance(bid, str):
            if bid in ids:
                ctx.add_error(
                    "RIDER_DUPLICATE_BONE_ID",
                    "type_checks",
                    f"Duplicate bone id: {bid}",
                    path="rider.json",
                    json_pointer=f"/bones/{idx}/id",
                )
            ids.add(bid)

        pidx = bone.get("parentIndex", -2)
        if _is_int(pidx):
            parents.append(pidx)
            if pidx == -1:
                root_count += 1
            elif pidx < 0 or pidx >= bone_count:
                ctx.add_error(
                    "RIDER_BONE_PARENT_OUT_OF_RANGE",
                    "type_checks",
                    f"Bone {bid} has out-of-range parentIndex {pidx}",
                    path="rider.json",
                    json_pointer=f"/bones/{idx}/parentIndex",
                )
            elif pidx == idx:
                ctx.add_error(
                    "RIDER_SKELETON_CYCLE_FORBIDDEN",
                    "type_checks",
                    f"Bone {bid} references itself as parent",
                    path="rider.json",
                    json_pointer=f"/bones/{idx}/parentIndex",
                )
        else:
            parents.append(-2)

        quat = bone.get("localRotationQuat")
        if isinstance(quat, list) and len(quat) == 4 and all(_is_num(x) for x in quat):
            norm = math.sqrt(sum(float(x) * float(x) for x in quat))
            if abs(norm - 1.0) > 0.05:
                ctx.add_error(
                    "RIDER_BONE_QUATERNION_UNNORMALIZED",
                    "type_checks",
                    f"Bone {bid} localRotationQuat norm ({norm:.4f}) must be unit length (~1.0)",
                    path="rider.json",
                    json_pointer=f"/bones/{idx}/localRotationQuat",
                )

    missing_bones = sorted(RIDER_REQUIRED_BONES - ids)
    if missing_bones:
        ctx.add_error(
            "RIDER_REQUIRED_BONES_MISSING",
            "type_checks",
            f"Rider skeleton is missing required bones: {', '.join(missing_bones)}",
            path="rider.json",
            json_pointer="/bones",
        )

    if root_count != 1:
        ctx.add_error(
            "RIDER_SKELETON_ROOT_COUNT_INVALID",
            "type_checks",
            f"Rider skeleton must have exactly 1 root bone (parentIndex == -1), found {root_count}",
            path="rider.json",
            json_pointer="/bones",
        )

    # Cycle detection along parent chain
    for start in range(bone_count):
        visited: set[int] = set()
        curr = start
        while 0 <= curr < bone_count:
            if curr in visited:
                ctx.add_error(
                    "RIDER_SKELETON_CYCLE_FORBIDDEN",
                    "type_checks",
                    f"Cycle detected in rider skeleton parent chain involving bone index {curr}",
                    path="rider.json",
                    json_pointer=f"/bones/{curr}/parentIndex",
                )
                return bone_count
            visited.add(curr)
            curr = parents[curr]

    return bone_count


def validate_rider(
    common: CommonValidationResult,
    spec_dir: Optional[Path],
    ctx: ValidationContext,
) -> None:
    rider = common.entry_data
    schema = load_schema_validator("rider.schema.json", spec_dir=spec_dir)
    for viol in schema.validate(rider):
        ctx.add_error(viol.rule_id, "schema", viol.message, path="rider.json", json_pointer=viol.json_pointer)

    bone_count = _validate_skeleton(rider, ctx)

    # Validate bodyProfiles min <= max
    profile_ids: set[str] = set()
    body_profiles = rider.get("bodyProfiles")
    if isinstance(body_profiles, list):
        for idx, bp in enumerate(body_profiles):
            if not isinstance(bp, dict):
                continue
            if isinstance(bp.get("id"), str):
                profile_ids.add(bp["id"])
            for rkey in ("heightRangeM", "shoulderWidthRangeM"):
                rng = bp.get(rkey)
                if isinstance(rng, list) and len(rng) == 2 and _is_num(rng[0]) and _is_num(rng[1]) and rng[0] > rng[1]:
                    ctx.add_error(
                        "RIDER_BODY_PROFILE_RANGE_INVALID",
                        "type_checks",
                        f"bodyProfiles[{idx}].{rkey} min ({rng[0]}) > max ({rng[1]})",
                        path="rider.json",
                        json_pointer=f"/bodyProfiles/{idx}/{rkey}",
                    )

    # Validate slots reference declared body profiles
    slots = rider.get("slots")
    if isinstance(slots, list):
        for idx, slot in enumerate(slots):
            if not isinstance(slot, dict):
                continue
            compat = slot.get("compatibleBodyProfiles")
            if isinstance(compat, list):
                for pid in compat:
                    if isinstance(pid, str) and pid not in profile_ids:
                        ctx.add_error(
                            "RIDER_SLOT_UNKNOWN_BODY_PROFILE",
                            "type_checks",
                            f"Slot {slot.get('slot')} references unknown bodyProfile {pid!r}",
                            path="rider.json",
                            json_pointer=f"/slots/{idx}/compatibleBodyProfiles",
                        )

    # Validate frame anchors distinctness
    anchors = rider.get("frameAnchors")
    if isinstance(anchors, dict):
        fa, ra = anchors.get("frontAxle"), anchors.get("rearAxle")
        if isinstance(fa, list) and isinstance(ra, list) and fa == ra:
            ctx.add_error(
                "RIDER_FRAME_ANCHOR_DEGENERATE",
                "type_checks",
                "frontAxle and rearAxle anchors must be distinct positions",
                path="rider.json",
                json_pointer="/frameAnchors",
            )
        left_pedal, right_pedal = anchors.get("leftPedal"), anchors.get("rightPedal")
        if isinstance(left_pedal, list) and isinstance(right_pedal, list) and left_pedal == right_pedal:
            ctx.add_error(
                "RIDER_FRAME_ANCHOR_DEGENERATE",
                "type_checks",
                "leftPedal and rightPedal anchors must be distinct positions",
                path="rider.json",
                json_pointer="/frameAnchors",
            )

    # Validate meshes & actual GLB parsing (anti-self-reported budget bypass)
    actual_base_draw_calls = 0
    actual_base_triangles = 0
    actual_glb_max_bones = 0

    meshes = rider.get("meshes")
    if isinstance(meshes, list):
        for idx, mesh in enumerate(meshes):
            if not isinstance(mesh, dict):
                continue
            mpath = mesh.get("meshPath")
            if not isinstance(mpath, str) or mpath not in common.file_digests:
                ctx.add_error(
                    "RIDER_MISSING_MESH_REF",
                    "type_checks",
                    f"Rider meshPath not in manifest.files[]: {mpath!r}",
                    path=mpath if isinstance(mpath, str) else None,
                    json_pointer=f"/meshes/{idx}/meshPath",
                )
                continue
            glb = common.glbs.get(mpath)
            if glb is not None:
                actual_base_draw_calls += glb.draw_calls
                actual_base_triangles += glb.triangles
                actual_glb_max_bones = max(actual_glb_max_bones, glb.bone_count)
                if _is_int(mesh.get("drawCalls")) and glb.draw_calls > mesh["drawCalls"]:
                    ctx.add_error(
                        "BUDGET_SELF_REPORT_BYPASS_DETECTED",
                        "budget",
                        f"Actual GLB drawCalls ({glb.draw_calls}) exceed declared meshes[{idx}].drawCalls ({mesh['drawCalls']})",
                        path=mpath,
                        json_pointer=f"/meshes/{idx}/drawCalls",
                        measured=glb.draw_calls,
                        limit=mesh["drawCalls"],
                    )
                if _is_int(mesh.get("triangles")) and glb.triangles > mesh["triangles"]:
                    ctx.add_error(
                        "BUDGET_SELF_REPORT_BYPASS_DETECTED",
                        "budget",
                        f"Actual GLB triangles ({glb.triangles}) exceed declared meshes[{idx}].triangles ({mesh['triangles']})",
                        path=mpath,
                        json_pointer=f"/meshes/{idx}/triangles",
                        measured=glb.triangles,
                        limit=mesh["triangles"],
                    )

    # Validate LODs and 6-rider concurrency requirement
    raw_lods = rider.get("lods")
    lods = raw_lods if isinstance(raw_lods, list) else []
    concurrency = rider.get("concurrency")
    if isinstance(concurrency, dict):
        declared_lod_count = concurrency.get("lodCount")
        if _is_int(declared_lod_count) and declared_lod_count != len(lods):
            ctx.add_error(
                "RIDER_CONCURRENCY_LOD_COUNT_MISMATCH",
                "type_checks",
                f"concurrency.lodCount ({declared_lod_count}) != len(lods) ({len(lods)})",
                path="rider.json",
                json_pointer="/concurrency/lodCount",
            )
        if len(lods) < 1 and concurrency.get("allowHostNonSelfDowngrade") is not True:
            ctx.add_error(
                "RIDER_CONCURRENCY_LOD_OR_DOWNGRADE_REQUIRED",
                "budget",
                "6-rider concurrency requires at least 1 LOD level OR allowHostNonSelfDowngrade=true",
                path="rider.json",
                json_pointer="/concurrency",
            )

    seen_lod_levels: set[int] = set()
    for idx, lod in enumerate(lods):
        if not isinstance(lod, dict):
            continue
        lvl = lod.get("level")
        if _is_int(lvl):
            if lvl in seen_lod_levels:
                ctx.add_error(
                    "RIDER_DUPLICATE_LOD_LEVEL",
                    "type_checks",
                    f"Duplicate LOD level {lvl}",
                    path="rider.json",
                    json_pointer=f"/lods/{idx}/level",
                )
            seen_lod_levels.add(lvl)
        lpath = lod.get("meshPath")
        if not isinstance(lpath, str) or lpath not in common.file_digests:
            ctx.add_error(
                "RIDER_MISSING_LOD_MESH_REF",
                "type_checks",
                f"LOD meshPath not in manifest.files[]: {lpath!r}",
                path=lpath if isinstance(lpath, str) else None,
                json_pointer=f"/lods/{idx}/meshPath",
            )
            continue
        glb = common.glbs.get(lpath)
        if glb is not None:
            if _is_int(lod.get("maxTriangles")) and glb.triangles > lod["maxTriangles"]:
                ctx.add_error(
                    "BUDGET_SELF_REPORT_BYPASS_DETECTED",
                    "budget",
                    f"Actual LOD GLB triangles ({glb.triangles}) exceed lods[{idx}].maxTriangles ({lod['maxTriangles']})",
                    path=lpath,
                    json_pointer=f"/lods/{idx}/maxTriangles",
                )
            if _is_int(lod.get("maxDrawCalls")) and glb.draw_calls > lod["maxDrawCalls"]:
                ctx.add_error(
                    "BUDGET_SELF_REPORT_BYPASS_DETECTED",
                    "budget",
                    f"Actual LOD GLB drawCalls ({glb.draw_calls}) exceed lods[{idx}].maxDrawCalls ({lod['maxDrawCalls']})",
                    path=lpath,
                    json_pointer=f"/lods/{idx}/maxDrawCalls",
                )
            if actual_base_triangles > 0 and glb.triangles >= actual_base_triangles:
                ctx.add_error(
                    "RIDER_LOD_NOT_REDUCED",
                    "budget",
                    f"LOD {lvl} triangles ({glb.triangles}) must be strictly lower than base triangles ({actual_base_triangles})",
                    path=lpath,
                    json_pointer=f"/lods/{idx}/maxTriangles",
                )

    # Check textures
    all_images = list(common.images.values())
    for glb in common.glbs.values():
        all_images.extend(glb.embedded_images)
    actual_max_edge = 0
    for img in all_images:
        edge = max(img.width, img.height)
        actual_max_edge = max(actual_max_edge, edge)
        if edge > RIDER_MAX_TEXTURE_EDGE_PX:
            ctx.add_error(
                "BUDGET_RIDER_TEXTURE_EDGE_EXCEEDED",
                "budget",
                f"Rider texture edge ({edge}px) exceeds {RIDER_MAX_TEXTURE_EDGE_PX}px limit: {img.path}",
                path=img.path,
                unit="px",
                measured=edge,
                limit=RIDER_MAX_TEXTURE_EDGE_PX,
            )

    preview = rider.get("preview")
    if isinstance(preview, dict):
        thumb = preview.get("thumbnailPath")
        if isinstance(thumb, str) and thumb not in common.file_digests:
            ctx.add_error(
                "RIDER_MISSING_ASSET_REF",
                "type_checks",
                f"preview.thumbnailPath not in manifest.files[]: {thumb}",
                path=thumb,
                json_pointer="/preview/thumbnailPath",
            )

    ctx.metrics.update(
        {
            "actualSingleRiderDrawCalls": actual_base_draw_calls,
            "actualSingleRiderTriangles": actual_base_triangles,
            "actualGlbMaxBones": actual_glb_max_bones,
            "actualMaxTextureEdgePx": actual_max_edge,
            "lodLevels": len(lods),
        }
    )

    if actual_base_draw_calls > RIDER_MAX_DRAW_CALLS:
        ctx.add_error(
            "BUDGET_RIDER_DRAW_CALLS_EXCEEDED",
            "budget",
            f"Single rider actual draw calls ({actual_base_draw_calls}) exceed {RIDER_MAX_DRAW_CALLS}",
            path="rider.json",
            unit="drawCalls",
            measured=actual_base_draw_calls,
            limit=RIDER_MAX_DRAW_CALLS,
        )

    raw_tier = rider.get("skeletonTier", "standard")
    tier = raw_tier if isinstance(raw_tier, str) else "standard"
    bone_limit = RIDER_BONE_LIMITS.get(tier, RIDER_BONE_LIMITS["standard"])
    if actual_glb_max_bones > bone_limit:
        ctx.add_error(
            "BUDGET_RIDER_BONES_EXCEEDED",
            "budget",
            f"Actual GLB skin joint count ({actual_glb_max_bones}) exceeds {tier} limit ({bone_limit})",
            path="rider.json",
            unit="bones",
            measured=actual_glb_max_bones,
            limit=bone_limit,
        )

    budget = rider.get("budget")
    if isinstance(budget, dict):
        if _is_int(budget.get("singleRiderDrawCalls")) and actual_base_draw_calls > budget["singleRiderDrawCalls"]:
            ctx.add_error(
                "BUDGET_SELF_REPORT_BYPASS_DETECTED",
                "budget",
                f"Actual rider draw calls ({actual_base_draw_calls}) exceed self-reported budget.singleRiderDrawCalls ({budget['singleRiderDrawCalls']})",
                path="rider.json",
                json_pointer="/budget/singleRiderDrawCalls",
            )
        if _is_int(budget.get("boneCount")) and max(bone_count, actual_glb_max_bones) > budget["boneCount"]:
            ctx.add_error(
                "BUDGET_SELF_REPORT_BYPASS_DETECTED",
                "budget",
                f"Actual bone count ({max(bone_count, actual_glb_max_bones)}) exceeds self-reported budget.boneCount ({budget['boneCount']})",
                path="rider.json",
                json_pointer="/budget/boneCount",
            )
        if _is_int(budget.get("maxTextureEdgePx")) and actual_max_edge > budget["maxTextureEdgePx"]:
            ctx.add_error(
                "BUDGET_SELF_REPORT_BYPASS_DETECTED",
                "budget",
                f"Actual texture edge ({actual_max_edge}px) exceeds self-reported budget.maxTextureEdgePx ({budget['maxTextureEdgePx']}px)",
                path="rider.json",
                json_pointer="/budget/maxTextureEdgePx",
            )
