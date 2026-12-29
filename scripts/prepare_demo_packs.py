#!/usr/bin/env python3.12
"""Validate and stage CycleStop Open Asset Pack v0.1 demo packs for cross-platform hosts.

Usage:
    python3.12 scripts/prepare_demo_packs.py --out <dedicated-output-dir> [--root content/demo]

Produces inside --out (without touching unrelated files or writing to --root):
  - index.json
  - packs/<path>/...                   (verbatim validated manifest + declared files)
  - segments/<segmentId>.json          (non-geographic v2 route data compatible with Rust/TS JCS hash)
  - THIRD_PARTY_NOTICES.generated.txt  (byte-for-byte verbatim copy of repo root notice file)
  - PACK_ATTRIBUTIONS.generated.txt    (4-domain demo pack attribution & rights summary)
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import importlib.util
import json
import shutil
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

REPO_ROOT = Path(__file__).resolve().parents[1]
PACKCTL_SRC = REPO_ROOT / "tools" / "packctl" / "src"
SCRIPTS_LIB = REPO_ROOT / "scripts" / "lib"
for _p in (str(PACKCTL_SRC), str(SCRIPTS_LIB)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from packctl.constants import EXIT_PASS  # noqa: E402
from packctl.engine import validate_pack  # noqa: E402
from synthetic_route_math import build_scene_route_geometry  # noqa: E402


@dataclass(frozen=True)
class DemoPackSlot:
    rel_path: str
    expected_type: str
    required: bool
    expected_segment_id: Optional[str] = None
    synthetic_preset: Optional[str] = None


DEMO_PACK_SLOTS: Tuple[DemoPackSlot, ...] = (
    DemoPackSlot(
        rel_path="scene/short-climb",
        expected_type="scene",
        required=True,
        expected_segment_id="csp-synth-short-climb",
        synthetic_preset="short-climb",
    ),
    DemoPackSlot(
        rel_path="scene/hairpins",
        expected_type="scene",
        required=False,
        expected_segment_id="csp-synth-alpine-hairpins",
        synthetic_preset="alpine-hairpins",
    ),
    DemoPackSlot(
        rel_path="rider/basic",
        expected_type="rider",
        required=True,
    ),
    DemoPackSlot(
        rel_path="skin/slate",
        expected_type="skin",
        required=True,
    ),
    DemoPackSlot(
        rel_path="hud/minimal",
        expected_type="hud",
        required=True,
    ),
)


def _load_compile_segment_module():
    script_path = REPO_ROOT / "scripts" / "compile_segment.py"
    spec = importlib.util.spec_from_file_location("cyclestop_compile_segment", script_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Unable to load {script_path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _verify_scene_matches_synthetic_preset(
    rel_path: str,
    scene_seg: Dict[str, Any],
    preset: str,
    v2_doc: Dict[str, Any],
) -> None:
    """Ensure scene.json fixed-point samples, grade, elevation, and heading match the compiled v2 preset."""
    expected_geom = build_scene_route_geometry(preset, step_m=5)
    if scene_seg.get("endDistanceMm") != expected_geom["endDistanceMm"]:
        raise ValueError(
            f"Scene {rel_path} endDistanceMm ({scene_seg.get('endDistanceMm')}) != preset {preset} ({expected_geom['endDistanceMm']})"
        )
    if scene_seg.get("totalAscentMm") != expected_geom["totalAscentMm"]:
        raise ValueError(
            f"Scene {rel_path} totalAscentMm ({scene_seg.get('totalAscentMm')}) != preset {preset} ({expected_geom['totalAscentMm']})"
        )
    if scene_seg.get("maxGradeBps") != expected_geom["maxGradeBps"]:
        raise ValueError(
            f"Scene {rel_path} maxGradeBps ({scene_seg.get('maxGradeBps')}) != preset {preset} ({expected_geom['maxGradeBps']})"
        )

    actual_samples = scene_seg.get("samples")
    expected_samples = expected_geom["samples"]
    if not isinstance(actual_samples, list) or len(actual_samples) != len(expected_samples):
        raise ValueError(
            f"Scene {rel_path} sample count ({len(actual_samples) if isinstance(actual_samples, list) else 'invalid'}) != preset {preset} ({len(expected_samples)})"
        )
    for idx, (act, exp) in enumerate(zip(actual_samples, expected_samples)):
        for field in ("distanceMm", "elevationMm", "headingUrad", "gradeBps"):
            if act.get(field) != exp[field]:
                raise ValueError(
                    f"Scene {rel_path} sample[{idx}].{field} ({act.get(field)}) != preset {preset} ({exp[field]}); refusing divergent v2 route data"
                )

    # Cross-check compiled v2 metrics & core profile grid against scene.json
    if round(v2_doc["metrics"]["distanceMeters"] * 1000) != scene_seg["endDistanceMm"]:
        raise ValueError(
            f"Distance mismatch between scene.json ({scene_seg['endDistanceMm']}mm) and v2 segment ({v2_doc['metrics']['distanceMeters']}m)"
        )
    expected_ascent_m = round(scene_seg["totalAscentMm"] / 1000.0)
    if abs(v2_doc["metrics"]["totalAscentMeters"] - expected_ascent_m) > 1:
        raise ValueError(
            f"Ascent mismatch between scene.json ({expected_ascent_m}m) and v2 segment ({v2_doc['metrics']['totalAscentMeters']}m)"
        )
    expected_avg_grade_pct = expected_geom["spec"].grade_bps / 100.0
    if abs(v2_doc["metrics"]["avgGradePercent"] - expected_avg_grade_pct) > 0.05:
        raise ValueError(
            f"Grade mismatch between scene.json ({expected_avg_grade_pct}%) and v2 segment ({v2_doc['metrics']['avgGradePercent']}%)"
        )


def _build_v2_segment_bytes(compile_mod: Any, preset: str, expected_segment_id: str) -> bytes:
    """Compile non-geographic v2 segment JSON purely from shared synthetic math (no resources/)."""
    segment = compile_mod.synthetic(preset, {})
    if segment.get("id") != expected_segment_id:
        raise ValueError(
            f"Compiled synthetic segment id mismatch: got {segment.get('id')!r}, expected {expected_segment_id!r}"
        )
    if segment.get("geoAnchor", {}).get("hasRealGeoPath") is not False:
        raise ValueError(f"Synthetic v2 segment {expected_segment_id} must have hasRealGeoPath=false")
    if "worldBinding" in segment:
        raise ValueError(f"Synthetic v2 segment {expected_segment_id} must not have worldBinding")
    signed = compile_mod.with_hash(segment)
    return compile_mod.canonical(signed).encode("utf-8")


def _format_notices(entries: List[Dict[str, Any]]) -> str:
    lines: List[str] = [
        "CycleStop Open Asset Packs — Generated Attribution & Third-Party Notices",
        "========================================================================",
        "",
        "This file is deterministically generated from validated asset pack manifests.",
        "All bundled demo asset packs are original procedural works under Apache-2.0",
        "with zero proprietary binaries, fonts, or real-world geographic data.",
        "",
    ]
    for item in entries:
        manifest = item["manifest"]
        author = manifest.get("author", {})
        contributors = manifest.get("contributors", [])
        rights = manifest.get("rights", [])
        lines.append(f"Pack: {item['path']} ({manifest.get('id')}@{manifest.get('version')})")
        lines.append(f"  Type: {manifest.get('type')} | Source: {item['source']}")
        lines.append(f"  Digest: {item['digest']}")
        lines.append(f"  License: {manifest.get('license')}")
        lines.append(f"  Author: {author.get('name', '')}")
        if contributors:
            c_names = ", ".join(
                f"{c.get('name', '')} ({c.get('role', '')})" for c in contributors if isinstance(c, dict)
            )
            lines.append(f"  Contributors: {c_names}")
        if manifest.get("homepage"):
            lines.append(f"  Homepage: {manifest['homepage']}")
        if manifest.get("repository"):
            lines.append(f"  Repository: {manifest['repository']}")
        if manifest.get("contributionNote"):
            lines.append(f"  Note: {manifest['contributionNote']}")
        for r in rights:
            if not isinstance(r, dict):
                continue
            attr_text = r.get("attributionText") or f"{r.get('holder', '')} ({r.get('license', '')})"
            lines.append(f"  Rights [{r.get('id', '')}]: source={r.get('source', '')} | {attr_text}")
        lines.append("")
    return "\n".join(lines)


def _sync_managed_pack_dir(src_pack: Path, dst_pack: Path, manifest: Dict[str, Any]) -> None:
    """Copy manifest.json and exact declared files into dst_pack without touching sibling dirs."""
    declared_rel_paths = {"manifest.json"}
    for frec in manifest.get("files", []):
        if isinstance(frec, dict) and isinstance(frec.get("path"), str):
            declared_rel_paths.add(frec["path"])

    if dst_pack.exists():
        shutil.rmtree(dst_pack)
    dst_pack.mkdir(parents=True, exist_ok=True)
    for rel in sorted(declared_rel_paths):
        src_file = src_pack / rel
        dst_file = dst_pack / rel
        dst_file.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src_file, dst_file)


def prepare_demo_packs(
    *,
    root_dir: Path,
    out_dir: Path,
    spec_dir: Optional[Path] = None,
    notices_source: Optional[Path] = None,
) -> Dict[str, Any]:
    root_resolved = root_dir.resolve()
    out_resolved = out_dir.resolve()
    if out_resolved == root_resolved or root_resolved in out_resolved.parents:
        raise ValueError("Refusing to write output inside --root demo source directory")

    if not root_resolved.is_dir():
        raise FileNotFoundError(f"Demo pack root directory does not exist: {root_dir}")

    effective_spec_dir = spec_dir if spec_dir is not None else (REPO_ROOT / "spec" / "asset-packs" / "v0.1")
    effective_notices_src = (
        notices_source if notices_source is not None else (REPO_ROOT / "THIRD_PARTY_NOTICES.generated.txt")
    )
    if not effective_notices_src.is_file():
        raise FileNotFoundError(
            f"Missing required root third-party notices file: {effective_notices_src}"
        )
    root_notices_bytes = effective_notices_src.read_bytes()
    if not root_notices_bytes.strip():
        raise ValueError(f"Root third-party notices file is empty: {effective_notices_src}")
    try:
        root_notices_bytes.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ValueError(f"Root third-party notices file is not valid UTF-8: {effective_notices_src}") from exc

    # Stage 1: Discover and validate ALL present packs before mutating --out
    validated_slots: List[Tuple[DemoPackSlot, Path, Dict[str, Any], Dict[str, Any], str]] = []
    absent_optional_slots: List[DemoPackSlot] = []

    for slot in DEMO_PACK_SLOTS:
        pack_dir = root_resolved / slot.rel_path
        if not pack_dir.exists():
            if slot.required:
                raise FileNotFoundError(f"Missing required base demo pack: {slot.rel_path}")
            absent_optional_slots.append(slot)
            continue

        if not pack_dir.is_dir():
            raise ValueError(f"Expected directory for demo pack {slot.rel_path}, got file")

        exit_code, report = validate_pack(
            pack_dir,
            profile="community",
            spec_dir=effective_spec_dir,
        )
        if exit_code != EXIT_PASS:
            findings = report.get("findings", [])
            summary = "; ".join(
                f"{f.get('ruleId', 'ERROR')}: {f.get('message', '')}" for f in findings[:5]
            )
            raise ValueError(
                f"packctl validation failed for {slot.rel_path} (verdict={report.get('verdict')}): {summary}"
            )

        manifest = json.loads((pack_dir / "manifest.json").read_text(encoding="utf-8"))
        if manifest.get("type") != slot.expected_type:
            raise ValueError(
                f"Pack {slot.rel_path} declared type {manifest.get('type')!r}, expected {slot.expected_type!r}"
            )

        entry_filename = manifest["entry"]
        entry_data = json.loads((pack_dir / entry_filename).read_text(encoding="utf-8"))
        pack_digest = report.get("packDigest")
        if not isinstance(pack_digest, str) or not pack_digest.startswith("sha256:"):
            raise ValueError(f"Invalid packDigest returned for {slot.rel_path}: {pack_digest!r}")

        if slot.expected_type == "scene":
            segments = entry_data.get("segments")
            if not isinstance(segments, list) or not segments:
                raise ValueError(f"Scene pack {slot.rel_path} has no segments")
            seg_id = segments[0].get("id")
            if seg_id != slot.expected_segment_id:
                raise ValueError(
                    f"Scene pack {slot.rel_path} primary segment id {seg_id!r} != expected {slot.expected_segment_id!r}"
                )

        validated_slots.append((slot, pack_dir, manifest, entry_data, pack_digest))

    # Stage 2: Compile compatible v2 segments purely from shared synthetic math & verify strict parity
    compile_mod = _load_compile_segment_module()
    compiled_segments: Dict[str, bytes] = {}
    for slot, _pack_dir, _manifest, entry_data, _digest in validated_slots:
        if slot.expected_type == "scene" and slot.expected_segment_id and slot.synthetic_preset:
            segments_list = entry_data.get("segments")
            if not isinstance(segments_list, list) or len(segments_list) != 1:
                raise ValueError(
                    f"Demo scene pack {slot.rel_path} must declare exactly 1 segment, got {len(segments_list) if isinstance(segments_list, list) else 'invalid'}"
                )
            v2_bytes = _build_v2_segment_bytes(compile_mod, slot.synthetic_preset, slot.expected_segment_id)
            v2_doc = json.loads(v2_bytes.decode("utf-8"))
            _verify_scene_matches_synthetic_preset(
                slot.rel_path,
                segments_list[0],
                slot.synthetic_preset,
                v2_doc,
            )
            compiled_segments[slot.expected_segment_id] = v2_bytes

    # Stage 3: Write only managed outputs inside --out (never deleting unrelated files)
    out_resolved.mkdir(parents=True, exist_ok=True)
    packs_out = out_resolved / "packs"
    segments_out = out_resolved / "segments"
    packs_out.mkdir(parents=True, exist_ok=True)
    segments_out.mkdir(parents=True, exist_ok=True)

    # Remove stale managed optional outputs if optional pack was intentionally removed
    for slot in absent_optional_slots:
        stale_pack = packs_out / slot.rel_path
        if stale_pack.exists():
            shutil.rmtree(stale_pack)
        if slot.expected_segment_id:
            stale_seg = segments_out / f"{slot.expected_segment_id}.json"
            if stale_seg.is_file():
                stale_seg.unlink()

    index_packs: List[Dict[str, Any]] = []
    for slot, pack_dir, manifest, entry_data, pack_digest in validated_slots:
        dst_pack = packs_out / slot.rel_path
        _sync_managed_pack_dir(pack_dir, dst_pack, manifest)

        # Re-verify staged copy digest matches source digest
        staged_code, staged_report = validate_pack(
            dst_pack,
            profile="community",
            spec_dir=effective_spec_dir,
        )
        if staged_code != EXIT_PASS or staged_report.get("packDigest") != pack_digest:
            raise RuntimeError(f"Staged pack verification failed for {slot.rel_path}")

        record: Dict[str, Any] = {
            "source": "demo",
            "path": slot.rel_path,
            "digest": pack_digest,
            "manifest": manifest,
            "entry": entry_data,
        }
        if slot.expected_type == "scene" and slot.expected_segment_id:
            record["segmentId"] = slot.expected_segment_id
            seg_path = segments_out / f"{slot.expected_segment_id}.json"
            seg_path.write_bytes(compiled_segments[slot.expected_segment_id])

        index_packs.append(record)

    index_doc: Dict[str, Any] = {
        "schemaVersion": "0.1.0",
        "packs": index_packs,
    }
    (out_resolved / "index.json").write_text(
        json.dumps(index_doc, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    # Preserve byte-for-byte verbatim root third-party notices (UniFFI/Chromium/JNA/etc.)
    (out_resolved / "THIRD_PARTY_NOTICES.generated.txt").write_bytes(root_notices_bytes)
    # Preserve 4-domain demo pack attribution & rights summary separately
    (out_resolved / "PACK_ATTRIBUTIONS.generated.txt").write_text(
        _format_notices(index_packs),
        encoding="utf-8",
    )
    return index_doc


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--out",
        required=True,
        type=Path,
        help="Dedicated output directory for staged open packs, index.json, and v2 segments",
    )
    parser.add_argument(
        "--root",
        type=Path,
        default=REPO_ROOT / "content" / "demo",
        help="Source demo packs root directory (default: content/demo)",
    )
    parser.add_argument(
        "--spec-dir",
        type=Path,
        default=None,
        help="Optional override for spec/asset-packs/v0.1 schema directory",
    )
    parser.add_argument(
        "--notices-source",
        type=Path,
        default=None,
        help="Path to root THIRD_PARTY_NOTICES.generated.txt (default: repo root THIRD_PARTY_NOTICES.generated.txt)",
    )
    args = parser.parse_args(argv)
    try:
        index_doc = prepare_demo_packs(
            root_dir=args.root,
            out_dir=args.out,
            spec_dir=args.spec_dir,
            notices_source=args.notices_source,
        )
    except Exception as exc:  # noqa: BLE001
        print(f"prepare_demo_packs error: {exc}", file=sys.stderr)
        return 1

    paths = [p["path"] for p in index_doc["packs"]]
    print(f"Prepared {len(paths)} demo pack(s) into {args.out}: {', '.join(paths)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
