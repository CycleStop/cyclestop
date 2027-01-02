"""Cockpit HUD / Instrument Pack telemetry whitelist, zero-blur, contrast, and safety-layer validator."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Dict, Optional, Set, Tuple

from ..color import RgbaColor, composite_over, contrast_ratio, parse_color, relative_luminance
from ..constants import (
    HUD_ALLOWED_TELEMETRY_FIELDS,
    HUD_MAX_LABEL_LENGTH,
    HUD_MAX_MAIN_THREAD_P95_MS,
    HUD_MAX_REFRESH_HZ,
    HUD_MAX_WIDGETS,
    HUD_MIN_NONTEXT_CONTRAST,
    HUD_MIN_TEXT_CONTRAST,
    HUD_REQUIRED_TELEMETRY_FIELD,
    HUD_V1_WIDGET_KINDS,
    HUD_V2_ALLOWED_BINDS,
    HUD_V2_ARC_MAX_TICKS,
    HUD_V2_ARC_SWEEP_DEGREES,
    HUD_V2_DIAGONAL_SEGMENTS_RANGE,
    HUD_V2_DIAGONAL_SKEW_RANGE,
    HUD_V2_DISPLAY_KEYLINE_RANGE,
    HUD_V2_FALLBACK_KINDS,
    HUD_V2_SPARKLINE_FILL_ALPHA_RANGE,
    HUD_V2_SPARKLINE_SAMPLES_RANGE,
    HUD_V2_SPARKLINE_STROKE_RANGE,
    HUD_V2_SPARKLINE_WINDOW_RANGE,
    HUD_V2_WIDGET_KINDS,
)
from ..report import ValidationContext
from ..schema_engine import load_schema_validator
from .common import CommonValidationResult

_BLE_OR_WRITE_RE = re.compile(r"(?i)(ble|write|settarget|erg\.set|sim\.set|command|control|unload|deviceId|account|location|gps)")
_FORBIDDEN_LABEL_RE = re.compile(r"(?i)(<\s*script|javascript:|https?://|data:|[\x00-\x1f])")
_SAFETY_OVERLAY_KEY_RE = re.compile(r"(?i)(hideSafety|overrideSafety|rebindSafety|coverSafety|safetyBottomBar|emergencyUnload|pauseOverride)")


def _scan_hud_security_keys(node: Any, ctx: ValidationContext, pointer: str = "") -> None:
    if isinstance(node, dict):
        for k, v in node.items():
            esc = k.replace("~", "~0").replace("/", "~1")
            ptr = f"{pointer}/{esc}"
            if _SAFETY_OVERLAY_KEY_RE.search(k):
                ctx.add_error(
                    "HUD_SAFETY_LAYER_TAMPER_FORBIDDEN",
                    "security",
                    f"HUD pack cannot hide, cover, or rebind safety controls via {k!r}",
                    path="hud.json",
                    json_pointer=ptr,
                )
            if k in ("bleWrite", "writeTargetPowerW", "ergCommand", "onClick", "onTap", "eventHandler"):
                ctx.add_error(
                    "HUD_WRITE_OR_BLE_FORBIDDEN",
                    "security",
                    f"HUD pack is strictly read-only; forbidden write/event key: {k!r}",
                    path="hud.json",
                    json_pointer=ptr,
                )
            _scan_hud_security_keys(v, ctx, ptr)
    elif isinstance(node, list):
        for idx, item in enumerate(node):
            _scan_hud_security_keys(item, ctx, f"{pointer}/{idx}")


def validate_hud(
    common: CommonValidationResult,
    spec_dir: Optional[Path],
    ctx: ValidationContext,
) -> None:
    hud = common.entry_data

    # Scan for explicit safety-layer tampering & BLE/write keys
    _scan_hud_security_keys(hud, ctx)

    # HUD packs must be pure declarative JSON (plus optional plain-text license files)
    for rel in common.file_digests:
        if rel == "hud.json" or rel.endswith(".txt") or rel.endswith(".md"):
            continue
        ctx.add_error(
            "HUD_BINARY_OR_MEDIA_ASSET_FORBIDDEN",
            "inert",
            f"HUD pack must be pure declarative JSON (only hud.json and license text allowed): {rel}",
            path=rel,
        )

    schema = load_schema_validator("hud.schema.json", spec_dir=spec_dir, spec_series=common.spec_series)
    for viol in schema.validate(hud):
        ctx.add_error(viol.rule_id, "schema", viol.message, path="hud.json", json_pointer=viol.json_pointer)

    # Telemetry contract: elapsedSec is mandatory in requiredFields
    tc = hud.get("telemetryContract")
    if isinstance(tc, dict):
        req_fields = tc.get("requiredFields", [])
        if isinstance(req_fields, list) and HUD_REQUIRED_TELEMETRY_FIELD not in req_fields:
            ctx.add_error(
                "HUD_ELAPSED_SEC_REQUIRED",
                "type_checks",
                "telemetryContract.requiredFields must include mandatory 'elapsedSec'",
                path="hud.json",
                json_pointer="/telemetryContract/requiredFields",
            )

    # Zero-blur and dark scrim contrast validation
    effects = hud.get("effects")
    if isinstance(effects, dict):
        if effects.get("blurPx") != 0 or effects.get("backdropFilter") != "none" or effects.get("shadowBlurPx") != 0 or effects.get("offscreenFilter") != "none":
            ctx.add_error(
                "HUD_ZERO_BLUR_VIOLATED",
                "budget",
                "HUD must enforce zero blur, zero backdrop-filter, zero shadow blur, and zero offscreen filter",
                path="hud.json",
                json_pointer="/effects",
            )

    scrim = hud.get("scrim")
    effective_scrim_bg: Optional[RgbaColor] = None
    if isinstance(scrim, dict):
        scrim_col = parse_color(scrim.get("color", ""))
        opacity = scrim.get("opacity", 0.0)
        if scrim.get("blurPx") != 0:
            ctx.add_error(
                "HUD_ZERO_BLUR_VIOLATED",
                "budget",
                "scrim.blurPx must be 0",
                path="hud.json",
                json_pointer="/scrim/blurPx",
            )
        if scrim_col is not None and isinstance(opacity, (int, float)) and not isinstance(opacity, bool):
            if relative_luminance(scrim_col) > 0.20:
                ctx.add_error(
                    "HUD_SCRIM_MUST_BE_DARK",
                    "accessibility",
                    "HUD scrim base color must be dark (relative luminance <= 0.20) for cockpit legibility",
                    path="hud.json",
                    json_pointer="/scrim/color",
                    measured=round(relative_luminance(scrim_col), 3),
                    limit=0.20,
                )
            # Worst-case bright 3D daylight sky/road behind semi-transparent scrim (~#808080 mid-bright test surface)
            effective_scrim_bg = composite_over(
                RgbaColor(scrim_col.r, scrim_col.g, scrim_col.b, float(opacity)),
                RgbaColor(128, 128, 128, 1.0),
            )

    typo = hud.get("typography")
    if isinstance(typo, dict) and effective_scrim_bg is not None:
        text_col = parse_color(typo.get("textColor", ""))
        accent_col = parse_color(typo.get("accentColor", ""))
        track_col = parse_color(typo.get("trackColor", ""))
        if text_col is not None:
            ratio = contrast_ratio(text_col, effective_scrim_bg)
            if ratio < HUD_MIN_TEXT_CONTRAST:
                ctx.add_error(
                    "HUD_TEXT_CONTRAST_TOO_LOW",
                    "accessibility",
                    f"HUD textColor vs dark scrim contrast ({ratio:.2f}:1) < {HUD_MIN_TEXT_CONTRAST}:1",
                    path="hud.json",
                    json_pointer="/typography/textColor",
                    unit="contrastRatio",
                    measured=round(ratio, 2),
                    limit=HUD_MIN_TEXT_CONTRAST,
                )
        for field_name, col in (("accentColor", accent_col), ("trackColor", track_col)):
            if col is not None:
                ratio = contrast_ratio(col, effective_scrim_bg)
                if ratio < HUD_MIN_NONTEXT_CONTRAST:
                    ctx.add_error(
                        "HUD_NONTEXT_CONTRAST_TOO_LOW",
                        "accessibility",
                        f"HUD {field_name} vs dark scrim contrast ({ratio:.2f}:1) < {HUD_MIN_NONTEXT_CONTRAST}:1",
                        path="hud.json",
                        json_pointer=f"/typography/{field_name}",
                        unit="contrastRatio",
                        measured=round(ratio, 2),
                        limit=HUD_MIN_NONTEXT_CONTRAST,
                    )

    # Performance caps
    perf = hud.get("performance")
    if isinstance(perf, dict):
        hz = perf.get("refreshHz")
        if isinstance(hz, (int, float)) and not isinstance(hz, bool) and hz > HUD_MAX_REFRESH_HZ:
            ctx.add_error(
                "BUDGET_HUD_REFRESH_HZ_EXCEEDED",
                "budget",
                f"HUD refreshHz ({hz}) exceeds {HUD_MAX_REFRESH_HZ} Hz throttle ceiling",
                path="hud.json",
                json_pointer="/performance/refreshHz",
                unit="Hz",
                measured=hz,
                limit=HUD_MAX_REFRESH_HZ,
            )
        p95 = perf.get("estimatedMainThreadP95Ms")
        if isinstance(p95, (int, float)) and not isinstance(p95, bool) and p95 > HUD_MAX_MAIN_THREAD_P95_MS:
            ctx.add_error(
                "BUDGET_HUD_MAIN_THREAD_EXCEEDED",
                "budget",
                f"HUD estimatedMainThreadP95Ms ({p95}ms) exceeds {HUD_MAX_MAIN_THREAD_P95_MS}ms budget",
                path="hud.json",
                json_pointer="/performance/estimatedMainThreadP95Ms",
                unit="ms",
                measured=p95,
                limit=HUD_MAX_MAIN_THREAD_P95_MS,
            )

    # Viewport & safety top layer explicit check
    vc = hud.get("viewportCoordination")
    if isinstance(vc, dict):
        stl = vc.get("safetyTopLayer")
        if isinstance(stl, dict):
            if stl.get("reserved") is not True or stl.get("allowHide") is not False or stl.get("allowRebind") is not False or stl.get("allowOverlap") is not False:
                ctx.add_error(
                    "HUD_SAFETY_LAYER_TAMPER_FORBIDDEN",
                    "safety",
                    "safetyTopLayer must stay reserved=true, allowHide=false, allowRebind=false, allowOverlap=false",
                    path="hud.json",
                    json_pointer="/viewportCoordination/safetyTopLayer",
                )

    # Widgets validation
    layout = hud.get("layout") if isinstance(hud.get("layout"), dict) else {}
    raw_cols = layout.get("columns", 12)
    raw_rows = layout.get("rows", 8)
    cols = raw_cols if isinstance(raw_cols, int) and not isinstance(raw_cols, bool) else 12
    rows = raw_rows if isinstance(raw_rows, int) and not isinstance(raw_rows, bool) else 8

    widgets = hud.get("widgets")
    ctx.metrics["widgetCount"] = len(widgets) if isinstance(widgets, list) else 0
    if isinstance(widgets, list) and len(widgets) > HUD_MAX_WIDGETS:
        ctx.add_error(
            "BUDGET_HUD_WIDGET_COUNT_EXCEEDED",
            "budget",
            f"HUD widget count ({len(widgets)}) exceeds {HUD_MAX_WIDGETS}",
            path="hud.json",
            json_pointer="/widgets",
            unit="widgets",
            measured=len(widgets),
            limit=HUD_MAX_WIDGETS,
        )

    seen_ids: Set[str] = set()
    occupied_cells: Set[Tuple[int, int]] = set()
    bound_fields: Set[str] = set()

    if isinstance(widgets, list):
        for idx, w in enumerate(widgets):
            if not isinstance(w, dict):
                continue
            wptr = f"/widgets/{idx}"
            wid = w.get("id")
            if isinstance(wid, str):
                if wid in seen_ids:
                    ctx.add_error("HUD_DUPLICATE_WIDGET_ID", "type_checks", f"Duplicate widget id: {wid}", path="hud.json", json_pointer=f"{wptr}/id")
                seen_ids.add(wid)

            kind = w.get("kind")
            bind = w.get("bind")

            if kind in ("number", "ring", "bar"):
                if not isinstance(bind, str):
                    ctx.add_error(
                        "HUD_TELEMETRY_BIND_REQUIRED",
                        "type_checks",
                        f"Telemetry widget {wid} ({kind}) must specify a read-only 'bind' field",
                        path="hud.json",
                        json_pointer=f"{wptr}/bind",
                    )
                else:
                    if _BLE_OR_WRITE_RE.search(bind):
                        ctx.add_error(
                            "HUD_WRITE_OR_BLE_FORBIDDEN",
                            "security",
                            f"HUD widget {wid} attempted forbidden BLE/write/device/account binding: {bind!r}",
                            path="hud.json",
                            json_pointer=f"{wptr}/bind",
                        )
                    elif bind not in HUD_ALLOWED_TELEMETRY_FIELDS:
                        ctx.add_error(
                            "HUD_BIND_NOT_WHITELISTED",
                            "security",
                            f"HUD widget {wid} bind {bind!r} is outside read-only telemetry whitelist",
                            path="hud.json",
                            json_pointer=f"{wptr}/bind",
                        )
                    else:
                        bound_fields.add(bind)
            elif kind in HUD_V2_WIDGET_KINDS:
                if common.spec_series != "v0.2":
                    ctx.add_error(
                        "HUD_V2_WIDGET_REQUIRES_V02_SCHEMA",
                        "schema",
                        f"Widget {wid} uses v0.2 kind {kind!r} inside {common.spec_series} pack",
                        path="hud.json",
                        json_pointer=f"{wptr}/kind",
                    )
                fb = w.get("fallbackKind")
                allowed_fb = HUD_V2_FALLBACK_KINDS[kind]
                if not isinstance(fb, str) or fb not in allowed_fb:
                    ctx.add_error(
                        "HUD_V2_FALLBACK_KIND_INVALID",
                        "type_checks",
                        f"v0.2 widget {wid} ({kind}) must declare fallbackKind in {sorted(allowed_fb)}, got {fb!r}",
                        path="hud.json",
                        json_pointer=f"{wptr}/fallbackKind",
                    )
                if not isinstance(bind, str):
                    ctx.add_error(
                        "HUD_TELEMETRY_BIND_REQUIRED",
                        "type_checks",
                        f"v0.2 widget {wid} ({kind}) must specify a read-only 'bind' field",
                        path="hud.json",
                        json_pointer=f"{wptr}/bind",
                    )
                elif _BLE_OR_WRITE_RE.search(bind):
                    ctx.add_error(
                        "HUD_WRITE_OR_BLE_FORBIDDEN",
                        "security",
                        f"HUD widget {wid} attempted forbidden BLE/write/device/account binding: {bind!r}",
                        path="hud.json",
                        json_pointer=f"{wptr}/bind",
                    )
                elif bind not in HUD_V2_ALLOWED_BINDS[kind]:
                    ctx.add_error(
                        "HUD_V2_BIND_FORBIDDEN_FOR_KIND",
                        "security",
                        f"v0.2 widget {wid} ({kind}) bind {bind!r} not in allowed binds {sorted(HUD_V2_ALLOWED_BINDS[kind])}",
                        path="hud.json",
                        json_pointer=f"{wptr}/bind",
                    )
                else:
                    bound_fields.add(bind)

                # Per-kind v0.2 parameter guardrails
                if kind == "arc-gauge":
                    sweep = w.get("sweepDeg")
                    if sweep is not None and (isinstance(sweep, bool) or sweep not in HUD_V2_ARC_SWEEP_DEGREES):
                        ctx.add_error(
                            "HUD_V2_ARC_SWEEP_INVALID",
                            "type_checks",
                            f"arc-gauge {wid} sweepDeg ({sweep!r}) must be in {sorted(HUD_V2_ARC_SWEEP_DEGREES)}",
                            path="hud.json",
                            json_pointer=f"{wptr}/sweepDeg",
                        )
                    tc_val = w.get("tickCount")
                    if tc_val is not None and (isinstance(tc_val, bool) or not isinstance(tc_val, int) or tc_val < 0 or tc_val > HUD_V2_ARC_MAX_TICKS):
                        ctx.add_error(
                            "HUD_V2_ARC_TICK_COUNT_EXCEEDED",
                            "budget",
                            f"arc-gauge {wid} tickCount ({tc_val!r}) must be 0..{HUD_V2_ARC_MAX_TICKS}",
                            path="hud.json",
                            json_pointer=f"{wptr}/tickCount",
                            measured=tc_val,
                            limit=HUD_V2_ARC_MAX_TICKS,
                        )
                elif kind == "diagonal-bar":
                    skew = w.get("skewDeg")
                    if skew is not None and (
                        isinstance(skew, bool)
                        or not isinstance(skew, (int, float))
                        or not (HUD_V2_DIAGONAL_SKEW_RANGE[0] <= float(skew) <= HUD_V2_DIAGONAL_SKEW_RANGE[1])
                    ):
                        ctx.add_error(
                            "HUD_V2_DIAGONAL_SKEW_INVALID",
                            "type_checks",
                            f"diagonal-bar {wid} skewDeg ({skew!r}) must be in [-24, 0]",
                            path="hud.json",
                            json_pointer=f"{wptr}/skewDeg",
                        )
                    segs = w.get("segments")
                    if segs is not None and (
                        isinstance(segs, bool)
                        or not isinstance(segs, int)
                        or not (HUD_V2_DIAGONAL_SEGMENTS_RANGE[0] <= segs <= HUD_V2_DIAGONAL_SEGMENTS_RANGE[1])
                    ):
                        ctx.add_error(
                            "HUD_V2_DIAGONAL_SEGMENTS_INVALID",
                            "budget",
                            f"diagonal-bar {wid} segments ({segs!r}) must be in 8..32",
                            path="hud.json",
                            json_pointer=f"{wptr}/segments",
                        )
                elif kind == "inclinometer":
                    min_g = w.get("minGrade")
                    max_g = w.get("maxGrade")
                    if (
                        isinstance(min_g, (int, float)) and not isinstance(min_g, bool)
                        and isinstance(max_g, (int, float)) and not isinstance(max_g, bool)
                        and min_g >= max_g
                    ):
                        ctx.add_error(
                            "HUD_V2_INCLINOMETER_RANGE_INVALID",
                            "type_checks",
                            f"inclinometer {wid} minGrade ({min_g}) must be < maxGrade ({max_g})",
                            path="hud.json",
                            json_pointer=f"{wptr}/minGrade",
                        )
                elif kind == "sparkline":
                    samps = w.get("samples")
                    if samps is not None and (
                        isinstance(samps, bool)
                        or not isinstance(samps, int)
                        or not (HUD_V2_SPARKLINE_SAMPLES_RANGE[0] <= samps <= HUD_V2_SPARKLINE_SAMPLES_RANGE[1])
                    ):
                        ctx.add_error(
                            "HUD_V2_SPARKLINE_SAMPLES_INVALID",
                            "budget",
                            f"sparkline {wid} samples ({samps!r}) must be in 8..32",
                            path="hud.json",
                            json_pointer=f"{wptr}/samples",
                        )
                    win = w.get("windowSec")
                    if win is not None and (
                        isinstance(win, bool)
                        or not isinstance(win, (int, float))
                        or not (HUD_V2_SPARKLINE_WINDOW_RANGE[0] <= float(win) <= HUD_V2_SPARKLINE_WINDOW_RANGE[1])
                    ):
                        ctx.add_error(
                            "HUD_V2_SPARKLINE_WINDOW_INVALID",
                            "type_checks",
                            f"sparkline {wid} windowSec ({win!r}) must be in [30, 120]",
                            path="hud.json",
                            json_pointer=f"{wptr}/windowSec",
                        )
                    sw = w.get("strokeWidthPx")
                    if sw is not None and (
                        isinstance(sw, bool)
                        or not isinstance(sw, (int, float))
                        or not (HUD_V2_SPARKLINE_STROKE_RANGE[0] <= float(sw) <= HUD_V2_SPARKLINE_STROKE_RANGE[1])
                    ):
                        ctx.add_error(
                            "HUD_V2_SPARKLINE_STROKE_INVALID",
                            "type_checks",
                            f"sparkline {wid} strokeWidthPx ({sw!r}) must be in [1.5, 3]",
                            path="hud.json",
                            json_pointer=f"{wptr}/strokeWidthPx",
                        )
                    fa = w.get("fillAlpha")
                    if fa is not None and (
                        isinstance(fa, bool)
                        or not isinstance(fa, (int, float))
                        or not (HUD_V2_SPARKLINE_FILL_ALPHA_RANGE[0] <= float(fa) <= HUD_V2_SPARKLINE_FILL_ALPHA_RANGE[1])
                    ):
                        ctx.add_error(
                            "HUD_V2_SPARKLINE_FILL_ALPHA_INVALID",
                            "type_checks",
                            f"sparkline {wid} fillAlpha ({fa!r}) must be in [0, 0.35]",
                            path="hud.json",
                            json_pointer=f"{wptr}/fillAlpha",
                        )
                elif kind == "display-number":
                    kl = w.get("keylinePx")
                    if kl is not None and (
                        isinstance(kl, bool)
                        or not isinstance(kl, (int, float))
                        or not (HUD_V2_DISPLAY_KEYLINE_RANGE[0] <= float(kl) <= HUD_V2_DISPLAY_KEYLINE_RANGE[1])
                    ):
                        ctx.add_error(
                            "HUD_V2_DISPLAY_KEYLINE_INVALID",
                            "type_checks",
                            f"display-number {wid} keylinePx ({kl!r}) must be in [0, 3]",
                            path="hud.json",
                            json_pointer=f"{wptr}/keylinePx",
                        )
            elif kind == "label":
                text = w.get("text")
                if not isinstance(text, str) or not text.strip():
                    ctx.add_error(
                        "HUD_LABEL_EMPTY_FORBIDDEN",
                        "type_checks",
                        f"Label widget {wid} text must be non-empty after trimming",
                        path="hud.json",
                        json_pointer=f"{wptr}/text",
                    )
                else:
                    if len(text) > HUD_MAX_LABEL_LENGTH:
                        ctx.add_error(
                            "HUD_LABEL_TOO_LONG",
                            "type_checks",
                            f"Label widget {wid} text length ({len(text)}) > {HUD_MAX_LABEL_LENGTH}",
                            path="hud.json",
                            json_pointer=f"{wptr}/text",
                        )
                    if _FORBIDDEN_LABEL_RE.search(text):
                        ctx.add_error(
                            "HUD_LABEL_FORBIDDEN_CONTENT",
                            "security",
                            f"Label widget {wid} contains forbidden control/script/URL content",
                            path="hud.json",
                            json_pointer=f"{wptr}/text",
                        )
                if w.get("hostTruncate") is not True:
                    ctx.add_error(
                        "HUD_LABEL_HOST_TRUNCATE_REQUIRED",
                        "type_checks",
                        f"Label widget {wid} must declare hostTruncate=true",
                        path="hud.json",
                        json_pointer=f"{wptr}/hostTruncate",
                    )
                fallback = w.get("emptyFallback")
                if not isinstance(fallback, str) or not fallback.strip():
                    ctx.add_error(
                        "HUD_LABEL_EMPTY_FALLBACK_REQUIRED",
                        "type_checks",
                        f"Label widget {wid} must declare non-empty emptyFallback",
                        path="hud.json",
                        json_pointer=f"{wptr}/emptyFallback",
                    )

            # Grid bounds and cell overlap checks
            grid = w.get("grid")
            if isinstance(grid, dict) and all(
                isinstance(grid.get(k), int) and not isinstance(grid.get(k), bool)
                for k in ("col", "row", "colSpan", "rowSpan")
            ):
                c, r, cs, rs = grid["col"], grid["row"], grid["colSpan"], grid["rowSpan"]
                if c + cs > cols or r + rs > rows:
                    ctx.add_error(
                        "HUD_WIDGET_GRID_OUT_OF_BOUNDS",
                        "safety",
                        f"Widget {wid} grid ({c}+{cs}x{r}+{rs}) overflows HUD grid ({cols}x{rows}) toward reserved safety zones",
                        path="hud.json",
                        json_pointer=f"{wptr}/grid",
                    )
                else:
                    for cx in range(c, c + cs):
                        for ry in range(r, r + rs):
                            if (cx, ry) in occupied_cells:
                                ctx.add_error(
                                    "HUD_WIDGET_GRID_OVERLAP",
                                    "type_checks",
                                    f"Widget {wid} overlaps occupied grid cell ({cx}, {ry})",
                                    path="hud.json",
                                    json_pointer=f"{wptr}/grid",
                                )
                            occupied_cells.add((cx, ry))

            # Optional per-widget foreground contrast check
            fg_raw = w.get("foregroundColor")
            if isinstance(fg_raw, str) and effective_scrim_bg is not None:
                fg_col = parse_color(fg_raw)
                if fg_col is not None:
                    min_ratio = HUD_MIN_TEXT_CONTRAST if kind == "label" else HUD_MIN_NONTEXT_CONTRAST
                    ratio = contrast_ratio(fg_col, effective_scrim_bg)
                    if ratio < min_ratio:
                        ctx.add_error(
                            "HUD_WIDGET_CONTRAST_TOO_LOW",
                            "accessibility",
                            f"Widget {wid} foregroundColor contrast ({ratio:.2f}:1) < {min_ratio}:1",
                            path="hud.json",
                            json_pointer=f"{wptr}/foregroundColor",
                            unit="contrastRatio",
                            measured=round(ratio, 2),
                            limit=min_ratio,
                        )

    if HUD_REQUIRED_TELEMETRY_FIELD not in bound_fields:
        ctx.add_error(
            "HUD_ELAPSED_SEC_WIDGET_REQUIRED",
            "type_checks",
            "HUD layout must bind mandatory read-only 'elapsedSec' telemetry field in at least one widget",
            path="hud.json",
            json_pointer="/widgets",
        )
