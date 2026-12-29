"""Pure mathematical synthetic route geometry shared by compile_segment and open demo packs.

Zero real-world geographic inputs, zero external paths, zero world bindings.
All geometry uses deterministic fixed-point relative coordinates (right-handed,
Y-up, origin zeroed, hasRealGeoPath=false).
"""

from __future__ import annotations

from dataclasses import dataclass
from itertools import pairwise
import math
from typing import Any, Dict, List, Tuple


@dataclass(frozen=True)
class SyntheticPresetSpec:
    key: str
    segment_id: str
    pack_rel_path: str
    world_id: str
    distance_m: int
    grade_ratio: float
    grade_bps: int
    origin_altitude_m: float
    seed: int
    biome_theme: str
    catalog_rank: int
    name_zh: str
    name_en: str
    description_zh: str
    description_en: str
    hairpin_count: int = 0
    hairpin_radius_m: float = 0.0


SYNTHETIC_PRESETS: Dict[str, SyntheticPresetSpec] = {
    "short-climb": SyntheticPresetSpec(
        key="short-climb",
        segment_id="csp-synth-short-climb",
        pack_rel_path="scene/short-climb",
        world_id="synthetic-short-climb",
        distance_m=1500,
        grade_ratio=0.058,
        grade_bps=580,
        origin_altitude_m=300.0,
        seed=20260158,
        biome_theme="pine",
        catalog_rank=2,
        name_zh="合成 · 短坡",
        name_en="Synthetic Short Climb",
        description_zh="用于验收的 1.5 km 合成短坡。",
        description_en="Deterministic 1.5 km synthetic climb at 5.8% average grade.",
    ),
    "alpine-hairpins": SyntheticPresetSpec(
        key="alpine-hairpins",
        segment_id="csp-synth-alpine-hairpins",
        pack_rel_path="scene/hairpins",
        world_id="synthetic-alpine-hairpins",
        distance_m=4500,
        grade_ratio=0.078,
        grade_bps=780,
        origin_altitude_m=300.0,
        seed=20260458,
        biome_theme="alpine",
        catalog_rank=3,
        name_zh="合成 · 高山九道弯",
        name_en="Synthetic Alpine Hairpins",
        description_zh="用于验证连续九个 180° 发卡弯的合成爬坡。",
        description_en="Deterministic 4.5 km alpine climb with nine 180-degree hairpins at 7.8% grade.",
        hairpin_count=9,
        hairpin_radius_m=10.0,
    ),
}

_PRESET_ALIASES: Dict[str, str] = {
    "short-climb": "short-climb",
    "csp-synth-short-climb": "short-climb",
    "alpine-hairpins": "alpine-hairpins",
    "csp-synth-alpine-hairpins": "alpine-hairpins",
    "hairpins": "alpine-hairpins",
}


def resolve_synthetic_preset(preset: str) -> SyntheticPresetSpec:
    """Resolve a preset alias or reject unknown presets."""
    canonical_key = _PRESET_ALIASES.get(preset)
    if canonical_key is None:
        raise ValueError(f"Unknown synthetic preset: {preset!r}")
    return SYNTHETIC_PRESETS[canonical_key]


def horizontal_distance(a: Tuple[float, ...], b: Tuple[float, ...]) -> float:
    return math.hypot(a[0] - b[0], a[1] - b[1])


def cumulative_arc_lengths(points: List[Tuple[float, ...]]) -> List[float]:
    result = [0.0]
    for a, b in pairwise(points):
        result.append(result[-1] + horizontal_distance(a, b))
    return result


def build_synthetic_centerline_xy(preset: str) -> List[Tuple[float, float]]:
    """Pure mathematical relative (x, z) centerline in meters with origin at (0, 0).

    Preserves exact bit-for-bit parity with compile_segment.py synthetic presets.
    """
    spec = resolve_synthetic_preset(preset)
    if spec.key == "short-climb":
        return [(float(i), 0.0) for i in range(spec.distance_m + 1)]
    if spec.key == "alpine-hairpins":
        radius = spec.hairpin_radius_m
        arms = spec.hairpin_count + 1
        straight = (spec.distance_m - spec.hairpin_count * math.pi * radius) / arms
        path: List[Tuple[float, float]] = [(0.0, 0.0)]
        for arm in range(arms):
            direction = 1 if arm % 2 == 0 else -1
            x, z = path[-1]
            path.extend((x + direction * straight * i / 420, z) for i in range(1, 421))
            if arm < spec.hairpin_count:
                x, z = path[-1]
                for i in range(1, 51):
                    theta = math.pi * i / 50
                    path.append(
                        (
                            x + direction * radius * math.sin(theta),
                            z + radius * (1 - math.cos(theta)),
                        )
                    )
        return path
    raise ValueError(f"Unsupported synthetic preset: {spec.key}")


def build_synthetic_points_xyz(
    preset: str,
    *,
    origin_altitude_m: float | None = None,
) -> List[Tuple[float, float, float]]:
    """Build relative (x, z, altitude) points with zero real-world geographic anchor."""
    spec = resolve_synthetic_preset(preset)
    if origin_altitude_m is None:
        anchor = spec.origin_altitude_m
    else:
        if not math.isfinite(origin_altitude_m):
            raise ValueError("origin_altitude_m must be finite")
        anchor = float(origin_altitude_m)
    path = build_synthetic_centerline_xy(spec.key)
    arcs = cumulative_arc_lengths(path)
    return [(x, z, anchor + s * spec.grade_ratio) for (x, z), s in zip(path, arcs)]


def _interp_xy(arcs: List[float], path: List[Tuple[float, float]], target_s: float) -> Tuple[float, float]:
    total = arcs[-1]
    if target_s <= 0.0:
        return path[0]
    if target_s >= total:
        return path[-1]
    lo, hi = 0, len(arcs) - 2
    while lo <= hi:
        mid = (lo + hi) // 2
        if arcs[mid] <= target_s <= arcs[mid + 1]:
            lo = mid
            break
        if arcs[mid] < target_s:
            lo = mid + 1
        else:
            hi = mid - 1
    idx = min(len(arcs) - 2, max(0, lo))
    span = arcs[idx + 1] - arcs[idx]
    t = 0.0 if span <= 1e-12 else (target_s - arcs[idx]) / span
    return (
        path[idx][0] + (path[idx + 1][0] - path[idx][0]) * t,
        path[idx][1] + (path[idx + 1][1] - path[idx][1]) * t,
    )


def build_scene_route_geometry(preset: str, *, step_m: int = 5) -> Dict[str, Any]:
    """Generate deterministic fixed-point scene.schema.json route samples & relative bounds.

    Units strictly match scene.schema.json:
    - distanceMm: int millimeters (origin zeroed, strictly increasing)
    - elevationMm: int millimeters (relative to start=0)
    - headingUrad: int microradians in [-3141593, 3141593]
    - gradeBps: int basis points (1% = 100 bps)
    """
    if step_m <= 0:
        raise ValueError("step_m must be positive")
    spec = resolve_synthetic_preset(preset)
    if spec.distance_m % step_m != 0:
        raise ValueError(f"distance_m ({spec.distance_m}) must be divisible by step_m ({step_m})")

    path_xy = build_synthetic_centerline_xy(spec.key)
    arcs = cumulative_arc_lengths(path_xy)
    total_arc = arcs[-1]
    step_count = spec.distance_m // step_m

    sampled_xy: List[Tuple[float, float]] = [
        _interp_xy(arcs, path_xy, (i / step_count) * total_arc)
        for i in range(step_count + 1)
    ]

    samples: List[Dict[str, int]] = []
    relative_xyz: List[Tuple[float, float, float]] = []
    total_ascent_mm = 0
    max_grade_bps = 0

    for i in range(step_count + 1):
        dist_mm = i * step_m * 1000
        elev_mm = round((dist_mm * spec.grade_bps) / 10000.0)
        if i == 0:
            dx = sampled_xy[1][0] - sampled_xy[0][0]
            dz = sampled_xy[1][1] - sampled_xy[0][1]
            grade_bps = spec.grade_bps
        else:
            dx = sampled_xy[i][0] - sampled_xy[i - 1][0]
            dz = sampled_xy[i][1] - sampled_xy[i - 1][1]
            prev_dist = samples[-1]["distanceMm"]
            prev_elev = samples[-1]["elevationMm"]
            d_elev = elev_mm - prev_elev
            if d_elev > 0:
                total_ascent_mm += d_elev
            grade_bps = round((d_elev / (dist_mm - prev_dist)) * 10000.0)
            max_grade_bps = max(max_grade_bps, grade_bps)

        heading_rad = math.atan2(dz, dx)
        heading_urad = max(-6283185, min(6283185, round(heading_rad * 1_000_000)))
        samples.append(
            {
                "distanceMm": dist_mm,
                "elevationMm": elev_mm,
                "headingUrad": heading_urad,
                "gradeBps": grade_bps,
            }
        )
        relative_xyz.append((round(sampled_xy[i][0], 4), round(elev_mm / 1000.0, 4), round(sampled_xy[i][1], 4)))

    xs = [p[0] for p in relative_xyz]
    ys = [p[1] for p in relative_xyz]
    zs = [p[2] for p in relative_xyz]
    bounds_meters = {
        "width": round(max(120.0, (max(xs) - min(xs)) + 80.0), 2),
        "length": round(max(120.0, (max(zs) - min(zs)) + 80.0), 2),
        "height": round(max(60.0, (max(ys) - min(ys)) + 40.0), 2),
    }

    # Build contiguous surface sections covering [0, endDistanceMm]
    end_mm = spec.distance_m * 1000
    if spec.key == "short-climb":
        section_splits = [
            ("approach-pine", 0, 500_000, "asphalt"),
            ("mid-ramp", 500_000, 1_000_000, "asphalt"),
            ("summit-push", 1_000_000, end_mm, "asphalt"),
        ]
    else:
        section_splits = [
            ("lower-switchbacks", 0, 1_000_000, "asphalt"),
            ("pine-hairpins", 1_000_000, 2_000_000, "asphalt"),
            ("mid-ridge-turns", 2_000_000, 3_000_000, "asphalt"),
            ("upper-crag-turns", 3_000_000, 4_000_000, "asphalt"),
            ("summit-hairpin", 4_000_000, end_mm, "asphalt"),
        ]

    sections = [
        {
            "id": sec_id,
            "startDistanceMm": s_mm,
            "endDistanceMm": e_mm,
            "surface": surface,
        }
        for sec_id, s_mm, e_mm, surface in section_splits
    ]

    return {
        "spec": spec,
        "endDistanceMm": end_mm,
        "totalAscentMm": total_ascent_mm,
        "maxGradeBps": max_grade_bps,
        "samples": samples,
        "sections": sections,
        "relativeXyz": relative_xyz,
        "boundsMeters": bounds_meters,
    }
