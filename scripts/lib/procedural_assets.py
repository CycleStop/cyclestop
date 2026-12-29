"""Original procedural 3D GLB and 2D PNG generators (pure Python stdlib, Apache-2.0).

Generates deterministic, license-clean geometric meshes and procedural textures/previews
with zero third-party binary assets, zero EXIF/GPS metadata, and zero external URIs.
"""

from __future__ import annotations

import json
import math
import random
import struct
import zlib
from dataclasses import dataclass, field
from typing import Any, Dict, List, Sequence, Tuple

Vec3 = Tuple[float, float, float]
RGB = Tuple[int, int, int]


# ---------------------------------------------------------------------------
# Pure-stdlib PNG writer (no EXIF, no GPS, no external dependencies)
# ---------------------------------------------------------------------------

def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def encode_rgb_png(width: int, height: int, rows: Sequence[bytes]) -> bytes:
    if len(rows) != height:
        raise ValueError("Row count mismatch")
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    compressor = zlib.compressobj(level=6)
    parts: List[bytes] = []
    for row in rows:
        if len(row) != width * 3:
            raise ValueError("Row byte length mismatch")
        parts.append(compressor.compress(b"\x00" + row))
    parts.append(compressor.flush())
    idat = b"".join(parts)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", idat)
        + _png_chunk(b"IEND", b"")
    )


def _clamp_u8(v: float) -> int:
    return max(0, min(255, int(round(v))))


def _lerp_rgb(a: RGB, b: RGB, t: float) -> RGB:
    t = max(0.0, min(1.0, t))
    return (
        _clamp_u8(a[0] + (b[0] - a[0]) * t),
        _clamp_u8(a[1] + (b[1] - a[1]) * t),
        _clamp_u8(a[2] + (b[2] - a[2]) * t),
    )


def render_road_albedo_png(
    width: int = 256,
    height: int = 256,
    *,
    asphalt_rgb: RGB = (58, 66, 78),
    edge_rgb: RGB = (228, 234, 240),
    center_rgb: RGB = (212, 184, 102),
    seed: int = 101,
) -> bytes:
    """Procedural asphalt road texture with shoulder lines and dashed center stripe."""
    rng = random.Random(seed)
    rows: List[bytes] = []
    edge_band = max(4, width // 28)
    center_half = max(2, width // 64)
    cx = width // 2
    for y in range(height):
        dash_on = (y % 48) < 26
        buf = bytearray(width * 3)
        for x in range(width):
            grain = rng.randint(-7, 7)
            if edge_band <= x < edge_band + 4 or (width - edge_band - 4) <= x < (width - edge_band):
                r, g, b = edge_rgb
            elif dash_on and (cx - center_half) <= x < (cx + center_half):
                r, g, b = center_rgb
            else:
                # Subtle crown shading across road width
                u = abs((x - cx) / max(1, cx))
                shade = int(round((1.0 - u) * 6.0)) + grain
                r = _clamp_u8(asphalt_rgb[0] + shade)
                g = _clamp_u8(asphalt_rgb[1] + shade)
                b = _clamp_u8(asphalt_rgb[2] + shade)
            i = x * 3
            buf[i] = r
            buf[i + 1] = g
            buf[i + 2] = b
        rows.append(bytes(buf))
    return encode_rgb_png(width, height, rows)


def render_sky_gradient_png(
    width: int = 256,
    height: int = 128,
    *,
    zenith_rgb: RGB = (46, 98, 168),
    horizon_rgb: RGB = (182, 214, 238),
    ground_rgb: RGB = (76, 94, 84),
) -> bytes:
    """Procedural sky dome vertical gradient texture."""
    rows: List[bytes] = []
    horizon_y = int(height * 0.68)
    for y in range(height):
        if y <= horizon_y:
            t = y / max(1, horizon_y)
            c = _lerp_rgb(zenith_rgb, horizon_rgb, t ** 1.35)
        else:
            t = (y - horizon_y) / max(1, height - horizon_y - 1)
            c = _lerp_rgb(horizon_rgb, ground_rgb, min(1.0, t * 1.4))
        rows.append(bytes(c) * width)
    return encode_rgb_png(width, height, rows)


def render_tint_texture_png(
    width: int = 128,
    height: int = 128,
    *,
    base_rgb: RGB = (232, 236, 242),
    stripe_rgb: RGB = (184, 194, 208),
) -> bytes:
    """Neutral light tintable fabric/equipment texture for runtime color tinting."""
    rows: List[bytes] = []
    for y in range(height):
        is_band = (height // 3) <= y < (height // 3 + height // 10)
        row = bytearray(width * 3)
        for x in range(width):
            weave = ((x + y) & 1) * 4 - 2
            c = stripe_rgb if is_band else base_rgb
            i = x * 3
            row[i] = _clamp_u8(c[0] + weave)
            row[i + 1] = _clamp_u8(c[1] + weave)
            row[i + 2] = _clamp_u8(c[2] + weave)
        rows.append(bytes(row))
    return encode_rgb_png(width, height, rows)


def _draw_line(
    canvas: List[bytearray],
    width: int,
    height: int,
    x0: int,
    y0: int,
    x1: int,
    y1: int,
    color: RGB,
    thickness: int = 1,
) -> None:
    steps = max(1, abs(x1 - x0), abs(y1 - y0))
    for s in range(steps + 1):
        px = int(round(x0 + (x1 - x0) * s / steps))
        py = int(round(y0 + (y1 - y0) * s / steps))
        for dy in range(-thickness // 2, thickness // 2 + 1):
            for dx in range(-thickness // 2, thickness // 2 + 1):
                xx, yy = px + dx, py + dy
                if 0 <= xx < width and 0 <= yy < height:
                    i = xx * 3
                    canvas[yy][i] = color[0]
                    canvas[yy][i + 1] = color[1]
                    canvas[yy][i + 2] = color[2]


def _fill_circle(
    canvas: List[bytearray],
    width: int,
    height: int,
    cx: int,
    cy: int,
    radius: int,
    color: RGB,
    ring_only: bool = False,
    ring_width: int = 3,
) -> None:
    r2 = radius * radius
    inner_r2 = max(0, radius - ring_width) ** 2
    for y in range(max(0, cy - radius), min(height, cy + radius + 1)):
        for x in range(max(0, cx - radius), min(width, cx + radius + 1)):
            d2 = (x - cx) ** 2 + (y - cy) ** 2
            if d2 <= r2 and (not ring_only or d2 >= inner_r2):
                i = x * 3
                canvas[y][i] = color[0]
                canvas[y][i + 1] = color[1]
                canvas[y][i + 2] = color[2]


def render_scene_preview_png(
    route_samples: Sequence[Dict[str, int]],
    *,
    width: int = 512,
    height: int = 288,
    zenith_rgb: RGB = (38, 88, 152),
    horizon_rgb: RGB = (176, 206, 228),
    ridge_far_rgb: RGB = (74, 102, 126),
    ridge_near_rgb: RGB = (52, 86, 74),
    ground_rgb: RGB = (62, 88, 66),
    road_rgb: RGB = (54, 62, 74),
    accent_rgb: RGB = (56, 189, 248),
    hairpin_motif: bool = False,
    seed: int = 7,
) -> bytes:
    """Procedural 16:9 scenic card with geometric terrain, roadway, and route elevation profile."""
    horizon_y = int(height * 0.48)
    chart_top = int(height * 0.76)
    canvas = [bytearray(width * 3) for _ in range(height)]

    for y in range(height):
        for x in range(width):
            if y < horizon_y:
                t = y / max(1, horizon_y)
                c = _lerp_rgb(zenith_rgb, horizon_rgb, t ** 1.3)
            elif y < chart_top:
                t = (y - horizon_y) / max(1, chart_top - horizon_y)
                c = _lerp_rgb(ridge_near_rgb, ground_rgb, t)
            else:
                c = (15, 23, 42)
            i = x * 3
            canvas[y][i] = c[0]
            canvas[y][i + 1] = c[1]
            canvas[y][i + 2] = c[2]

    # Far & near geometric mountain silhouettes
    for x in range(width):
        nx = x / width
        far_h = int(
            horizon_y
            - (28 + 26 * math.sin(nx * math.pi * 2.4 + seed) + 14 * math.cos(nx * math.pi * 6.0))
        )
        near_h = int(
            horizon_y
            - (12 + 18 * math.sin(nx * math.pi * 3.1 + seed * 0.7) + 8 * math.sin(nx * math.pi * 9.0))
        )
        for y in range(max(0, far_h), horizon_y):
            i = x * 3
            canvas[y][i : i + 3] = bytes(ridge_far_rgb)
        for y in range(max(0, near_h), horizon_y + 10):
            i = x * 3
            canvas[y][i : i + 3] = bytes(ridge_near_rgb)

    # Perspective road ribbon
    for y in range(horizon_y, chart_top):
        t = (y - horizon_y) / max(1, chart_top - horizon_y)
        center_x = width * 0.5 + (
            math.sin(t * math.pi * 4.0) * width * 0.14 * (1.0 - 0.35 * t) if hairpin_motif else 0.0
        )
        half_w = 4.0 + (t ** 1.55) * (width * 0.22)
        left_x = max(0, int(center_x - half_w))
        right_x = min(width - 1, int(center_x + half_w))
        dash_on = int(t * 14) % 2 == 0
        for x in range(left_x, right_x + 1):
            dist_edge = min(x - left_x, right_x - x)
            if dist_edge <= max(1, int(half_w * 0.06)):
                c = (232, 238, 245)
            elif dash_on and abs(x - int(center_x)) <= max(1, int(half_w * 0.03)):
                c = (224, 194, 108)
            else:
                c = road_rgb
            i = x * 3
            canvas[y][i : i + 3] = bytes(c)

    # Geometric pine/spruce silhouettes along roadside
    rng = random.Random(seed + 19)
    for k in range(12):
        t = 0.18 + 0.76 * (k / 11.0)
        py = int(horizon_y + t * (chart_top - horizon_y - 4))
        side = -1 if k % 2 == 0 else 1
        road_hw = 4.0 + (t ** 1.55) * (width * 0.22)
        px = int(width * 0.5 + side * (road_hw + 14 + rng.randint(6, 52) * t))
        tree_h = int(10 + 26 * t)
        tree_w = max(4, int(tree_h * 0.42))
        for dy in range(tree_h):
            yy = py - dy
            if 0 <= yy < chart_top:
                span = max(1, int(tree_w * (1.0 - dy / max(1, tree_h))))
                for xx in range(max(0, px - span), min(width, px + span + 1)):
                    i = xx * 3
                    canvas[yy][i : i + 3] = bytes((32, 64, 52))

    # Bottom geometric elevation profile chart computed directly from route_samples
    if len(route_samples) >= 2:
        max_dist = max(1, route_samples[-1]["distanceMm"])
        elevs = [s["elevationMm"] for s in route_samples]
        min_e, max_e = min(elevs), max(elevs)
        span_e = max(1, max_e - min_e)
        pad_x = 18
        chart_w = width - 2 * pad_x
        chart_bottom = height - 10
        chart_h = max(12, chart_bottom - chart_top - 10)

        prev_pt: Tuple[int, int] | None = None
        for x_off in range(chart_w):
            target_dist = (x_off / max(1, chart_w - 1)) * max_dist
            idx = min(len(route_samples) - 1, int(target_dist / max_dist * (len(route_samples) - 1)))
            e_norm = (route_samples[idx]["elevationMm"] - min_e) / span_e
            px = pad_x + x_off
            py = int(chart_bottom - e_norm * chart_h)
            for fill_y in range(py, chart_bottom + 1):
                i = px * 3
                canvas[fill_y][i : i + 3] = bytes((28, 72, 102))
            if prev_pt is not None:
                _draw_line(canvas, width, height, prev_pt[0], prev_pt[1], px, py, accent_rgb, thickness=2)
            prev_pt = (px, py)

    return encode_rgb_png(width, height, [bytes(row) for row in canvas])


def render_rider_preview_png(width: int = 512, height: int = 288) -> bytes:
    """Procedural 16:9 card depicting the basic geometric cyclist, bike, and pacer silhouette."""
    canvas = [bytearray(width * 3) for _ in range(height)]
    for y in range(height):
        t = y / max(1, height - 1)
        c = _lerp_rgb((22, 30, 44), (36, 48, 66), t)
        row = bytes(c) * width
        canvas[y][:] = row

    # Ground baseline
    ground_y = int(height * 0.78)
    _draw_line(canvas, width, height, 40, ground_y, width - 40, ground_y, (71, 85, 105), thickness=2)

    # Subtle pacer silhouette behind/ahead on the right
    pacer_col = (56, 189, 248)
    _fill_circle(canvas, width, height, 392, ground_y - 26, 24, pacer_col, ring_only=True, ring_width=2)
    _fill_circle(canvas, width, height, 452, ground_y - 26, 24, pacer_col, ring_only=True, ring_width=2)
    _draw_line(canvas, width, height, 392, ground_y - 26, 422, ground_y - 54, pacer_col, thickness=2)
    _draw_line(canvas, width, height, 422, ground_y - 54, 452, ground_y - 26, pacer_col, thickness=2)
    _fill_circle(canvas, width, height, 424, ground_y - 84, 10, pacer_col)

    # Primary cyclist + road bike (geometric primitives)
    rear_x, front_x, wheel_y, wheel_r = 156, 276, ground_y - 44, 42
    _fill_circle(canvas, width, height, rear_x, wheel_y, wheel_r, (203, 213, 225), ring_only=True, ring_width=4)
    _fill_circle(canvas, width, height, front_x, wheel_y, wheel_r, (203, 213, 225), ring_only=True, ring_width=4)

    # Diamond frame
    bb = (208, wheel_y + 4)
    saddle = (182, wheel_y - 72)
    stem = (256, wheel_y - 68)
    frame_col = (148, 163, 184)
    _draw_line(canvas, width, height, rear_x, wheel_y, bb[0], bb[1], frame_col, thickness=4)
    _draw_line(canvas, width, height, rear_x, wheel_y, saddle[0], saddle[1], frame_col, thickness=4)
    _draw_line(canvas, width, height, bb[0], bb[1], saddle[0], saddle[1], frame_col, thickness=4)
    _draw_line(canvas, width, height, bb[0], bb[1], stem[0], stem[1], frame_col, thickness=4)
    _draw_line(canvas, width, height, saddle[0], saddle[1], stem[0], stem[1], frame_col, thickness=4)
    _draw_line(canvas, width, height, stem[0], stem[1], front_x, wheel_y, frame_col, thickness=4)

    # Geometric mannequin rider (tintable jersey + shorts + helmet)
    hip = (184, wheel_y - 82)
    shoulder = (232, wheel_y - 122)
    head = (248, wheel_y - 138)
    knee = (224, wheel_y - 40)
    _draw_line(canvas, width, height, hip[0], hip[1], knee[0], knee[1], (51, 65, 85), thickness=10)
    _draw_line(canvas, width, height, knee[0], knee[1], bb[0], bb[1], (203, 213, 225), thickness=7)
    _draw_line(canvas, width, height, hip[0], hip[1], shoulder[0], shoulder[1], (14, 165, 233), thickness=14)
    _draw_line(canvas, width, height, shoulder[0], shoulder[1], stem[0] + 6, stem[1] - 4, (203, 213, 225), thickness=7)
    _fill_circle(canvas, width, height, head[0], head[1], 14, (241, 245, 249))
    _fill_circle(canvas, width, height, head[0] + 2, head[1] - 4, 14, (56, 189, 248), ring_only=True, ring_width=4)

    return encode_rgb_png(width, height, [bytes(row) for row in canvas])


# ---------------------------------------------------------------------------
# Pure-stdlib glTF 2.0 binary (.glb) procedural 3D mesh builder
# ---------------------------------------------------------------------------

@dataclass
class MeshBuilder:
    positions: List[Vec3] = field(default_factory=list)
    normals: List[Vec3] = field(default_factory=list)
    indices: List[int] = field(default_factory=list)

    def _norm(self, v: Vec3) -> Vec3:
        length = math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
        if length <= 1e-9:
            return (0.0, 1.0, 0.0)
        return (v[0] / length, v[1] / length, v[2] / length)

    def add_triangle(self, a: Vec3, b: Vec3, c: Vec3) -> None:
        ux, uy, uz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
        vx, vy, vz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
        n = self._norm((uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx))
        base = len(self.positions)
        self.positions.extend((a, b, c))
        self.normals.extend((n, n, n))
        self.indices.extend((base, base + 1, base + 2))

    def add_quad(self, a: Vec3, b: Vec3, c: Vec3, d: Vec3) -> None:
        self.add_triangle(a, b, c)
        self.add_triangle(a, c, d)

    def add_box(self, center: Vec3, size: Vec3) -> None:
        cx, cy, cz = center
        hx, hy, hz = size[0] * 0.5, size[1] * 0.5, size[2] * 0.5
        p = [
            (cx - hx, cy - hy, cz - hz),
            (cx + hx, cy - hy, cz - hz),
            (cx + hx, cy + hy, cz - hz),
            (cx - hx, cy + hy, cz - hz),
            (cx - hx, cy - hy, cz + hz),
            (cx + hx, cy - hy, cz + hz),
            (cx + hx, cy + hy, cz + hz),
            (cx - hx, cy + hy, cz + hz),
        ]
        self.add_quad(p[4], p[5], p[6], p[7])  # +Z
        self.add_quad(p[1], p[0], p[3], p[2])  # -Z
        self.add_quad(p[5], p[1], p[2], p[6])  # +X
        self.add_quad(p[0], p[4], p[7], p[3])  # -X
        self.add_quad(p[3], p[7], p[6], p[2])  # +Y
        self.add_quad(p[0], p[1], p[5], p[4])  # -Y

    def add_frustum_y(
        self,
        center_bottom: Vec3,
        r_bottom: float,
        r_top: float,
        height: float,
        segments: int = 8,
    ) -> None:
        cx, y0, cz = center_bottom
        y1 = y0 + height
        for i in range(segments):
            a0 = 2.0 * math.pi * i / segments
            a1 = 2.0 * math.pi * (i + 1) / segments
            b0 = (cx + r_bottom * math.cos(a0), y0, cz + r_bottom * math.sin(a0))
            b1 = (cx + r_bottom * math.cos(a1), y0, cz + r_bottom * math.sin(a1))
            t0 = (cx + r_top * math.cos(a0), y1, cz + r_top * math.sin(a0))
            t1 = (cx + r_top * math.cos(a1), y1, cz + r_top * math.sin(a1))
            if r_top > 1e-5:
                self.add_quad(b0, b1, t1, t0)
                self.add_triangle((cx, y1, cz), t0, t1)
            else:
                self.add_triangle(b0, b1, (cx, y1, cz))
            if r_bottom > 1e-5:
                self.add_triangle((cx, y0, cz), b1, b0)

    def add_tube(self, p0: Vec3, p1: Vec3, radius: float, segments: int = 6) -> None:
        dx, dy, dz = p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]
        length = math.sqrt(dx * dx + dy * dy + dz * dz)
        if length <= 1e-6:
            return
        axis = (dx / length, dy / length, dz / length)
        ref = (0.0, 1.0, 0.0) if abs(axis[1]) < 0.9 else (1.0, 0.0, 0.0)
        # Orthonormal basis (u, v) perpendicular to axis
        u = self._norm(
            (
                axis[1] * ref[2] - axis[2] * ref[1],
                axis[2] * ref[0] - axis[0] * ref[2],
                axis[0] * ref[1] - axis[1] * ref[0],
            )
        )
        v = self._norm(
            (
                axis[1] * u[2] - axis[2] * u[1],
                axis[2] * u[0] - axis[0] * u[2],
                axis[0] * u[1] - axis[1] * u[0],
            )
        )
        ring0: List[Vec3] = []
        ring1: List[Vec3] = []
        for i in range(segments):
            ang = 2.0 * math.pi * i / segments
            ca, sa = math.cos(ang) * radius, math.sin(ang) * radius
            ox = u[0] * ca + v[0] * sa
            oy = u[1] * ca + v[1] * sa
            oz = u[2] * ca + v[2] * sa
            ring0.append((p0[0] + ox, p0[1] + oy, p0[2] + oz))
            ring1.append((p1[0] + ox, p1[1] + oy, p1[2] + oz))
        for i in range(segments):
            j = (i + 1) % segments
            self.add_quad(ring0[i], ring0[j], ring1[j], ring1[i])

    def add_wheel_yz(self, center: Vec3, major_r: float = 0.34, tube_r: float = 0.025, major_seg: int = 16, minor_seg: int = 6) -> None:
        cx, cy, cz = center
        rings: List[List[Vec3]] = []
        for i in range(major_seg):
            theta = 2.0 * math.pi * i / major_seg
            ct, st = math.cos(theta), math.sin(theta)
            ring: List[Vec3] = []
            for j in range(minor_seg):
                phi = 2.0 * math.pi * j / minor_seg
                cp, sp = math.cos(phi), math.sin(phi)
                r = major_r + tube_r * cp
                ring.append((cx + tube_r * sp, cy + r * st, cz + r * ct))
            rings.append(ring)
        for i in range(major_seg):
            ni = (i + 1) % major_seg
            for j in range(minor_seg):
                nj = (j + 1) % minor_seg
                self.add_quad(rings[i][j], rings[ni][j], rings[ni][nj], rings[i][nj])

    def add_faceted_rock(self, center: Vec3, radius: float, seed: int) -> None:
        rng = random.Random(seed)
        phi = (1.0 + math.sqrt(5.0)) * 0.5
        raw_verts = [
            (-1, phi, 0), (1, phi, 0), (-1, -phi, 0), (1, -phi, 0),
            (0, -1, phi), (0, 1, phi), (0, -1, -phi), (0, 1, -phi),
            (phi, 0, -1), (phi, 0, 1), (-phi, 0, -1), (-phi, 0, 1),
        ]
        verts: List[Vec3] = []
        for vx, vy, vz in raw_verts:
            nx, ny, nz = self._norm((float(vx), float(vy), float(vz)))
            scale = radius * rng.uniform(0.75, 1.22)
            verts.append((center[0] + nx * scale, center[1] + max(-radius * 0.3, ny * scale * 0.72), center[2] + nz * scale))
        faces = [
            (0, 11, 5), (0, 5, 1), (0, 1, 7), (0, 7, 10), (0, 10, 11),
            (1, 5, 9), (5, 11, 4), (11, 10, 2), (10, 7, 6), (7, 1, 8),
            (3, 9, 4), (3, 4, 2), (3, 2, 6), (3, 6, 8), (3, 8, 9),
            (4, 9, 5), (2, 4, 11), (6, 2, 10), (8, 6, 7), (9, 8, 1),
        ]
        for ia, ib, ic in faces:
            self.add_triangle(verts[ia], verts[ib], verts[ic])


def build_glb_from_mesh(
    mesh: MeshBuilder,
    *,
    name: str,
    base_color_rgba: Tuple[float, float, float, float] = (0.75, 0.78, 0.82, 1.0),
    roughness: float = 0.75,
    metallic: float = 0.05,
    joint_names: Sequence[str] | None = None,
) -> Tuple[bytes, int, int]:
    """Encode a MeshBuilder into a valid glTF 2.0 binary (.glb). Returns (glb_bytes, triangles, draw_calls)."""
    if not mesh.indices or len(mesh.indices) % 3 != 0:
        raise ValueError(f"Mesh {name} has invalid triangle indices")

    pos_bytes = b"".join(struct.pack("<3f", *p) for p in mesh.positions)
    norm_bytes = b"".join(struct.pack("<3f", *n) for n in mesh.normals)
    use_u32 = len(mesh.positions) > 65535
    idx_fmt = "<I" if use_u32 else "<H"
    idx_comp = 5125 if use_u32 else 5123
    idx_bytes = b"".join(struct.pack(idx_fmt, i) for i in mesh.indices)

    def pad4(blob: bytes) -> bytes:
        rem = len(blob) % 4
        return blob if rem == 0 else blob + b"\x00" * (4 - rem)

    pos_off = 0
    pos_padded = pad4(pos_bytes)
    norm_off = len(pos_padded)
    norm_padded = pad4(norm_bytes)
    idx_off = norm_off + len(norm_padded)
    idx_padded = pad4(idx_bytes)
    bin_blob = pos_padded + norm_padded + idx_padded

    xs = [p[0] for p in mesh.positions]
    ys = [p[1] for p in mesh.positions]
    zs = [p[2] for p in mesh.positions]

    nodes: List[Dict[str, Any]] = [{"name": name, "mesh": 0}]
    gltf: Dict[str, Any] = {
        "asset": {"version": "2.0", "generator": "CycleStop-Open-Procedural-Assets-v0.1"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": nodes,
        "materials": [
            {
                "name": f"{name}_mat",
                "pbrMetallicRoughness": {
                    "baseColorFactor": list(base_color_rgba),
                    "roughnessFactor": roughness,
                    "metallicFactor": metallic,
                },
            }
        ],
        "meshes": [
            {
                "name": name,
                "primitives": [
                    {
                        "attributes": {"POSITION": 0, "NORMAL": 1},
                        "indices": 2,
                        "material": 0,
                        "mode": 4,
                    }
                ],
            }
        ],
        "buffers": [{"byteLength": len(bin_blob)}],
        "bufferViews": [
            {"buffer": 0, "byteOffset": pos_off, "byteLength": len(pos_bytes), "target": 34962},
            {"buffer": 0, "byteOffset": norm_off, "byteLength": len(norm_bytes), "target": 34962},
            {"buffer": 0, "byteOffset": idx_off, "byteLength": len(idx_bytes), "target": 34963},
        ],
        "accessors": [
            {
                "bufferView": 0,
                "componentType": 5126,
                "count": len(mesh.positions),
                "type": "VEC3",
                "min": [min(xs), min(ys), min(zs)],
                "max": [max(xs), max(ys), max(zs)],
            },
            {
                "bufferView": 1,
                "componentType": 5126,
                "count": len(mesh.normals),
                "type": "VEC3",
            },
            {
                "bufferView": 2,
                "componentType": idx_comp,
                "count": len(mesh.indices),
                "type": "SCALAR",
            },
        ],
    }

    if joint_names:
        joint_indices: List[int] = []
        for jname in joint_names:
            joint_indices.append(len(nodes))
            nodes.append({"name": jname})
        gltf["skins"] = [{"name": f"{name}_skin", "joints": joint_indices}]

    json_bytes = json.dumps(gltf, separators=(",", ":"), ensure_ascii=True).encode("utf-8")
    json_pad = (4 - (len(json_bytes) % 4)) % 4
    json_bytes += b" " * json_pad

    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_blob)
    header = struct.pack("<4sII", b"glTF", 2, total_len)
    chunk0 = struct.pack("<II", len(json_bytes), 0x4E4F534A) + json_bytes
    chunk1 = struct.pack("<II", len(bin_blob), 0x004E4942) + bin_blob
    return header + chunk0 + chunk1, len(mesh.indices) // 3, 1
