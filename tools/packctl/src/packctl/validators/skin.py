"""UI Skin / Theme Pack semantic, contrast, wet-hand target, and protected-zone validator."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Dict, Optional, Set

from ..color import contrast_ratio, parse_color
from ..constants import (
    SKIN_MAX_SEMANTIC_KEYS,
    SKIN_MIN_ANDROID_TARGET_DP,
    SKIN_MIN_DESKTOP_TARGET_PX,
    SKIN_MIN_IPADOS_TARGET_PT,
    SKIN_MIN_NONTEXT_CONTRAST,
    SKIN_MIN_PAUSE_END_SPACING_DP,
    SKIN_MIN_TEXT_CONTRAST,
    SKIN_PROTECTED_PREFIXES,
)
from ..report import ValidationContext
from ..schema_engine import load_schema_validator
from .common import CommonValidationResult

_CSS_INJECTION_RE = re.compile(r"(?i)(url\s*\(|@import\b|@font-face\b|position\s*:\s*absolute|pointer-events|[{}])")
_PROTECTED_TOKEN_RE = re.compile(
    r"(?i)(emergency|unload|safety|pause|longpress|legal|privacy|terms|brand|logo|login|consent|payment|billing|permission|alert|hud|ble)"
)


def _check_protected_keys_recursive(node: Any, ctx: ValidationContext, pointer: str = "") -> None:
    if isinstance(node, dict):
        for k, v in node.items():
            esc = k.replace("~", "~0").replace("/", "~1")
            ptr = f"{pointer}/{esc}"
            # Exclude our legitimate protectedSurfaces & touchTargets compliance fields
            if not ptr.startswith("/protectedSurfaces") and not ptr.startswith("/touchTargets") and not ptr.startswith("/designReference"):
                low = k.lower()
                if any(low.startswith(pref) for pref in SKIN_PROTECTED_PREFIXES) or (
                    pointer.startswith("/modes/") and _PROTECTED_TOKEN_RE.search(k)
                ):
                    ctx.add_error(
                        "SKIN_PROTECTED_SURFACE_OVERRIDE_FORBIDDEN",
                        "security",
                        f"Skin pack cannot style, hide, or override protected surface key: {k}",
                        path="skin.json",
                        json_pointer=ptr,
                    )
            _check_protected_keys_recursive(v, ctx, ptr)
    elif isinstance(node, list):
        for idx, item in enumerate(node):
            _check_protected_keys_recursive(item, ctx, f"{pointer}/{idx}")
    elif isinstance(node, str):
        if _CSS_INJECTION_RE.search(node):
            ctx.add_error(
                "SKIN_CSS_OR_FONT_INJECTION_FORBIDDEN",
                "inert",
                f"Forbidden CSS rule, selector, font-face, or url() detected at {pointer or '/'}",
                path="skin.json",
                json_pointer=pointer or "/",
            )


def _check_mode_contrast(mode_name: str, tokens: Dict[str, Any], ctx: ValidationContext) -> None:
    surface_color = parse_color(tokens.get("surface.primary", ""))
    window_color = parse_color(tokens.get("window.background", ""))
    text_primary = parse_color(tokens.get("text.primary", ""))
    text_secondary = parse_color(tokens.get("text.secondary", ""))
    accent_primary = parse_color(tokens.get("accent.primary", ""))

    if surface_color and text_primary:
        ratio = contrast_ratio(text_primary, surface_color)
        if ratio < SKIN_MIN_TEXT_CONTRAST:
            ctx.add_error(
                "SKIN_TEXT_CONTRAST_TOO_LOW",
                "accessibility",
                f"{mode_name}: text.primary vs surface.primary contrast ({ratio:.2f}:1) < {SKIN_MIN_TEXT_CONTRAST}:1",
                path="skin.json",
                json_pointer=f"/modes/{mode_name}/text.primary",
                unit="contrastRatio",
                measured=round(ratio, 2),
                limit=SKIN_MIN_TEXT_CONTRAST,
            )

    if window_color and text_primary:
        ratio = contrast_ratio(text_primary, window_color)
        if ratio < SKIN_MIN_TEXT_CONTRAST:
            ctx.add_error(
                "SKIN_TEXT_CONTRAST_TOO_LOW",
                "accessibility",
                f"{mode_name}: text.primary vs window.background contrast ({ratio:.2f}:1) < {SKIN_MIN_TEXT_CONTRAST}:1",
                path="skin.json",
                json_pointer=f"/modes/{mode_name}/text.primary",
                unit="contrastRatio",
                measured=round(ratio, 2),
                limit=SKIN_MIN_TEXT_CONTRAST,
            )

    if surface_color and text_secondary:
        ratio = contrast_ratio(text_secondary, surface_color)
        if ratio < SKIN_MIN_TEXT_CONTRAST:
            ctx.add_error(
                "SKIN_TEXT_CONTRAST_TOO_LOW",
                "accessibility",
                f"{mode_name}: text.secondary vs surface.primary contrast ({ratio:.2f}:1) < {SKIN_MIN_TEXT_CONTRAST}:1",
                path="skin.json",
                json_pointer=f"/modes/{mode_name}/text.secondary",
                unit="contrastRatio",
                measured=round(ratio, 2),
                limit=SKIN_MIN_TEXT_CONTRAST,
            )

    if surface_color and accent_primary:
        ratio = contrast_ratio(accent_primary, surface_color)
        if ratio < SKIN_MIN_NONTEXT_CONTRAST:
            ctx.add_error(
                "SKIN_NONTEXT_CONTRAST_TOO_LOW",
                "accessibility",
                f"{mode_name}: accent.primary vs surface.primary contrast ({ratio:.2f}:1) < {SKIN_MIN_NONTEXT_CONTRAST}:1",
                path="skin.json",
                json_pointer=f"/modes/{mode_name}/accent.primary",
                unit="contrastRatio",
                measured=round(ratio, 2),
                limit=SKIN_MIN_NONTEXT_CONTRAST,
            )


def validate_skin(
    common: CommonValidationResult,
    spec_dir: Optional[Path],
    ctx: ValidationContext,
) -> None:
    skin = common.entry_data

    # Reject protected surface override attempts explicitly before/alongside schema checks
    _check_protected_keys_recursive(skin, ctx)

    # Skin packs must not bundle images, models, or font assets (pure semantic tokens only)
    for rel in common.file_digests:
        if rel == "skin.json" or rel.endswith(".txt") or rel.endswith(".md"):
            continue
        ctx.add_error(
            "SKIN_BINARY_OR_MEDIA_ASSET_FORBIDDEN",
            "inert",
            f"Skin pack must be pure semantic tokens (only skin.json and license text allowed): {rel}",
            path=rel,
        )

    schema = load_schema_validator("skin.schema.json", spec_dir=spec_dir)
    for viol in schema.validate(skin):
        ctx.add_error(viol.rule_id, "schema", viol.message, path="skin.json", json_pointer=viol.json_pointer)

    # Count semantic keys across modes (<= 128)
    modes = skin.get("modes")
    unique_keys: Set[str] = set()
    total_mode_keys = 0
    if isinstance(modes, dict):
        for mode_name, token_map in modes.items():
            if not isinstance(token_map, dict):
                continue
            unique_keys.update(token_map.keys())
            total_mode_keys += len(token_map)
            if len(token_map) > SKIN_MAX_SEMANTIC_KEYS:
                ctx.add_error(
                    "BUDGET_SKIN_SEMANTIC_KEYS_EXCEEDED",
                    "budget",
                    f"Skin mode {mode_name} defines {len(token_map)} semantic keys (max {SKIN_MAX_SEMANTIC_KEYS})",
                    path="skin.json",
                    json_pointer=f"/modes/{mode_name}",
                    unit="keys",
                    measured=len(token_map),
                    limit=SKIN_MAX_SEMANTIC_KEYS,
                )
            _check_mode_contrast(mode_name, token_map, ctx)

    if len(unique_keys) > SKIN_MAX_SEMANTIC_KEYS:
        ctx.add_error(
            "BUDGET_SKIN_SEMANTIC_KEYS_EXCEEDED",
            "budget",
            f"Skin defines {len(unique_keys)} unique semantic keys across modes (max {SKIN_MAX_SEMANTIC_KEYS})",
            path="skin.json",
            json_pointer="/modes",
            unit="keys",
            measured=len(unique_keys),
            limit=SKIN_MAX_SEMANTIC_KEYS,
        )

    ctx.metrics["uniqueSemanticKeys"] = len(unique_keys)
    ctx.metrics["totalModeTokenEntries"] = total_mode_keys

    # Wet-hand touch target & pause/long-press-end safety spacing explicit checks
    targets = skin.get("touchTargets")
    if isinstance(targets, dict):
        checks = [
            ("desktopMinPx", SKIN_MIN_DESKTOP_TARGET_PX, "px", "desktop"),
            ("ipadosMinPt", SKIN_MIN_IPADOS_TARGET_PT, "pt", "ipados"),
            ("androidMinDp", SKIN_MIN_ANDROID_TARGET_DP, "dp", "android"),
            ("pauseEndSpacingDp", SKIN_MIN_PAUSE_END_SPACING_DP, "dp", "all"),
        ]
        for key, minimum, unit, plat in checks:
            val = targets.get(key)
            if isinstance(val, (int, float)) and not isinstance(val, bool) and val < minimum:
                ctx.add_error(
                    "SKIN_TOUCH_TARGET_OR_SPACING_TOO_SMALL",
                    "safety",
                    f"touchTargets.{key} ({val}{unit}) violates wet-hand safety minimum ({minimum}{unit})",
                    path="skin.json",
                    json_pointer=f"/touchTargets/{key}",
                    platform=plat,
                    unit=unit,
                    measured=val,
                    limit=minimum,
                )
