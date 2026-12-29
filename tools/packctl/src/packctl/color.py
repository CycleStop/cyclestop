"""Color parsing and WCAG 2.1 contrast ratio utilities."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Optional

_HEX_RE = re.compile(r"^#([0-9A-Fa-f]{6})([0-9A-Fa-f]{2})?$")
_RGBA_RE = re.compile(
    r"^rgba\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(0|1|0\.\d{1,4})\s*\)$"
)


@dataclass(frozen=True)
class RgbaColor:
    r: int
    g: int
    b: int
    a: float = 1.0


def parse_color(value: str) -> Optional[RgbaColor]:
    if not isinstance(value, str):
        return None
    m_hex = _HEX_RE.match(value.strip())
    if m_hex:
        rgb_hex = m_hex.group(1)
        alpha_hex = m_hex.group(2)
        r = int(rgb_hex[0:2], 16)
        g = int(rgb_hex[2:4], 16)
        b = int(rgb_hex[4:6], 16)
        a = int(alpha_hex, 16) / 255.0 if alpha_hex else 1.0
        return RgbaColor(r, g, b, a)
    m_rgba = _RGBA_RE.match(value.strip())
    if m_rgba:
        r, g, b = int(m_rgba.group(1)), int(m_rgba.group(2)), int(m_rgba.group(3))
        if r > 255 or g > 255 or b > 255:
            return None
        a = float(m_rgba.group(4))
        return RgbaColor(r, g, b, a)
    return None


def composite_over(fg: RgbaColor, bg: RgbaColor) -> RgbaColor:
    """Alpha-composite foreground over opaque background."""
    alpha = fg.a
    r = round(fg.r * alpha + bg.r * (1.0 - alpha))
    g = round(fg.g * alpha + bg.g * (1.0 - alpha))
    b = round(fg.b * alpha + bg.b * (1.0 - alpha))
    return RgbaColor(r, g, b, 1.0)


def _linearize(channel_255: int) -> float:
    c = channel_255 / 255.0
    return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4


def relative_luminance(color: RgbaColor) -> float:
    return 0.2126 * _linearize(color.r) + 0.7152 * _linearize(color.g) + 0.0722 * _linearize(color.b)


def contrast_ratio(fg: RgbaColor, bg: RgbaColor) -> float:
    eff_bg = bg if bg.a >= 0.999 else composite_over(bg, RgbaColor(18, 20, 24, 1.0))
    eff_fg = fg if fg.a >= 0.999 else composite_over(fg, eff_bg)
    l1 = relative_luminance(eff_fg)
    l2 = relative_luminance(eff_bg)
    lighter = max(l1, l2)
    darker = min(l1, l2)
    return (lighter + 0.05) / (darker + 0.05)
