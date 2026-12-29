#!/usr/bin/env python3
"""Offline FIT/GPX segment inspection and cyclekit-route-v2 compilation."""
import argparse
from bisect import bisect_right
from datetime import datetime
from decimal import Decimal
from hashlib import sha256
from itertools import pairwise
import json
import math
from pathlib import Path
import re
from statistics import median
import struct
import sys
from typing import NamedTuple
from xml.etree import ElementTree

STEP = 5
LEAD = 200
RUN_OUT = 300
RADIUS = 6
FIT_EPOCH = 631065600


class Sample(NamedTuple):
    lat: float
    lon: float
    altitude: float
    time: float | None
    speed: float | None = None
    distance: float | None = None


class Ride(NamedTuple):
    tracks: list[list[Sample]]
    laps: list[tuple[int, int]]


class Frame(NamedTuple):
    lat: float
    lon: float

    def scales(self):
        a, e2 = 6378137, 0.0066943799901413165
        phi = math.radians(self.lat)
        w = math.sqrt(1 - e2 * math.sin(phi)**2)
        return math.radians(1) * a / w * math.cos(phi), math.radians(1) * a * (1 - e2) / w**3

    def project(self, point):
        east, north = self.scales()
        delta = (point.lon - self.lon + 180) % 360 - 180
        return east * delta, -north * (point.lat - self.lat), point.altitude

    def inverse(self, x, z):
        east, north = self.scales()
        return self.lat - z / north, (self.lon + x / east + 180) % 360 - 180


def read_fit(path, *, geometry_bounds=None):
    """Read FIT definitions per local number, including developer field sizes.

    Geometry-only mode emits no sample metadata or laps. A boundary miss
    emits a break marker so callers never bridge across a clipped portion.
    """
    data = Path(path).read_bytes()
    tracks, laps = [], []
    offset = 0
    while offset < len(data):
        header = data[offset]
        if header not in (12, 14) or data[offset + 8:offset + 12] != b'.FIT' or offset + header > len(data):
            raise ValueError('Invalid FIT header')
        size = struct.unpack_from('<I', data, offset + 4)[0]
        end = offset + header + size
        if end > len(data):
            raise ValueError('Truncated FIT data')
        cursor = offset + header
        definitions = {}
        timestamp = None
        points = []

        def take(n):
            nonlocal cursor
            if cursor + n > end:
                raise ValueError('Truncated FIT message')
            out = data[cursor:cursor + n]
            cursor += n
            return out

        while cursor < end:
            flags = take(1)[0]
            compressed = bool(flags & 0x80)
            local = (flags >> 5) & 3 if compressed else flags & 15
            if not compressed and flags & 0x40:
                _, endian = take(2)
                if endian not in (0, 1):
                    raise ValueError('Invalid FIT architecture')
                order = 'big' if endian else 'little'
                global_num = int.from_bytes(take(2), order)
                fields = [tuple(take(3)) for _ in range(take(1)[0])]
                dev_size = sum(take(3)[1] for _ in range(take(1)[0])) if flags & 0x20 else 0
                definitions[local] = global_num, order, fields, dev_size
                continue
            if local not in definitions:
                raise ValueError('FIT data without a definition')
            global_num, order, fields, dev_size = definitions[local]
            values = {}
            if compressed:
                stamp = flags & 31
                if timestamp is None:
                    raise ValueError('Compressed FIT timestamp lacks a base')
                timestamp += (stamp - timestamp) & 31
                values[253] = timestamp
                # Some writers reuse a definition with a leading timestamp,
                # while others define a compact local message without it.
                if fields and fields[0] == (253, 4, 0x86):
                    fields = fields[1:]
            for field, width, kind in fields:
                raw = take(width)
                # FIT base types used by Record and Lap. Skip unknown fields without losing sync.
                fmt = {0x84: (2, False, 65535), 0x85: (4, True, 2147483647),
                       0x86: (4, False, 4294967295)}.get(kind)
                if fmt and width == fmt[0]:
                    value = int.from_bytes(raw, order, signed=fmt[1])
                    if value != fmt[2]:
                        values[field] = value
            take(dev_size)
            if 253 in values:
                timestamp = values[253]

            def scaled(preferred, fallback, scale, shift=0):
                value = values.get(preferred, values.get(fallback))
                return None if value is None else value / scale - shift

            if global_num == 20 and 0 in values and 1 in values:
                height = scaled(78, 2, 5, 500)
                lat = values[0] * (180 / 2**31)
                lon = values[1] * (180 / 2**31)
                if geometry_bounds is not None:
                    south, north, west, east = geometry_bounds
                    points.append(Sample(lat, lon, height, None)
                                  if height is not None and south <= lat <= north and west <= lon <= east else None)
                elif height is not None and abs(lat) <= 90:
                    points.append(Sample(lat, lon, height,
                                         values[253] + FIT_EPOCH if 253 in values else None,
                                         scaled(73, 6, 1000), scaled(5, 5, 100)))
            if geometry_bounds is None and global_num == 19 and 2 in values and 253 in values and values[253] > values[2]:
                laps.append((values[2] + FIT_EPOCH, values[253] + FIT_EPOCH))
        tracks.append(points)
        # Activity CRC occupies two bytes after the declared data, if present.
        offset = end + 2
    return Ride(tracks, laps)


def read_gpx(path):
    tracks = []
    for segment in ElementTree.parse(path).findall('.//{*}trkseg'):
        points = []
        for point in segment.findall('{*}trkpt'):
            height = point.findtext('{*}ele')
            if height is None:
                continue
            stamp = point.findtext('{*}time')
            moment = datetime.fromisoformat(stamp.replace('Z', '+00:00')) if stamp else None
            if moment is not None and moment.tzinfo is None:
                raise ValueError('GPX time must have a timezone')
            lat, lon, altitude = float(point.attrib['lat']), float(point.attrib['lon']), float(height)
            if not (-90 <= lat <= 90 and -180 <= lon <= 180 and math.isfinite(altitude)):
                raise ValueError('Invalid GPX position or elevation')
            points.append(Sample(lat, lon, altitude, moment.timestamp() if moment else None))
        tracks.append(points)
    return Ride(tracks, [])


def read_ride(path):
    suffix = Path(path).suffix.lower()
    if suffix == '.fit':
        return read_fit(path)
    if suffix == '.gpx':
        return read_gpx(path)
    raise ValueError('Input must be FIT or GPX')


def horizontal(a, b):
    return math.hypot(a[0] - b[0], a[1] - b[1])


def arc(points):
    result = [0.0]
    for a, b in pairwise(points):
        result.append(result[-1] + horizontal(a, b))
    return result


def moving_indices(samples, points):
    kept = []
    last_local_time = None
    for i, (sample, point) in enumerate(zip(samples, points)):
        if kept:
            ds = horizontal(points[kept[-1]], point)
            if ds < 0.8:
                # Keep the last observed time even when removing stationary
                # geometry. Otherwise a pause can mask the speed of a jump.
                if sample.time is not None and (last_local_time is None or sample.time > last_local_time):
                    last_local_time = sample.time
                continue
            if last_local_time is not None and sample.time is not None:
                dt = sample.time - last_local_time
                if dt <= 0 or ds > 35 * dt:
                    continue
        kept.append(i)
        last_local_time = sample.time
    return kept


def gate_visits(points, center, radius):
    """One closest observed point per contiguous visit."""
    visits = []
    closest = None
    for i, point in enumerate(points):
        d = horizontal(point, center)
        if d <= radius:
            if closest is None or d < closest[0]:
                closest = d, i
        elif closest is not None:
            visits.append(closest[1])
            closest = None
    if closest is not None:
        visits.append(closest[1])
    return visits


def backtracks(points):
    """Reject a reversal along the same path, not a nearby parallel switchback."""
    # Use oriented 10 m chords and look for a sustained opposite overlap.
    distances = arc(points)
    nodes = [interpolate(distances, points, s) for s in range(0, int(distances[-1]), 10)]
    cells = {}
    strikes = 0
    for i, (a, b) in enumerate(pairwise(nodes)):
        mid = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
        vx, vz = b[0] - a[0], b[1] - a[1]
        cx, cz = (math.floor(v / 4) for v in mid)
        opposite = any(
            i - j > 1 and horizontal(mid, old) < 3 and vx * ux + vz * uz < -60
            for x in range(cx - 1, cx + 2) for z in range(cz - 1, cz + 2)
            for j, old, ux, uz in cells.get((x, z), ())
        )
        strikes = strikes + 1 if opposite else 0
        if strikes >= 3:
            return True
        cells.setdefault((cx, cz), []).append((i, mid, vx, vz))
    return False


def extract_passes(samples, frame, start_gate=None, end_gate=None):
    points = [frame.project(sample) for sample in samples]
    if not points:
        return []
    points = [points[i] for i in moving_indices(samples, points)]
    if not start_gate:
        return [points] if len(points) >= 3 else []
    end = frame.project(Sample(end_gate['lat'], end_gate['lon'], 0, None))
    events = sorted([(i, 'start') for i in gate_visits(points, (0, 0), start_gate.get('radiusMeters', 30))]
                    + [(i, 'end') for i in gate_visits(points, end, end_gate.get('radiusMeters', 30))])
    candidates = []
    start = None
    for i, kind in events:
        if kind == 'start':
            start = i
        elif start is not None:
            candidate = points[start:i + 1]
            if len(candidate) >= 3 and not backtracks(candidate):
                candidates.append(candidate)
            start = None
    return candidates


def interpolate(distances, values, s):
    i = min(len(distances) - 2, max(0, bisect_right(distances, s) - 1))
    f = min(1, max(0, (s - distances[i]) / (distances[i + 1] - distances[i])))
    return tuple(a + (b - a) * f for a, b in zip(values[i], values[i + 1]))


def repair_spikes(points):
    """Bridge a steep departure and opposite steep return to a plausible chord."""
    s = arc(points)
    out = list(points)
    i = 0
    while i < len(points) - 2:
        h = out[i][2]
        jump = out[i + 1][2] - h
        if abs(jump) > .28 * (s[i + 1] - s[i]):
            for j in range(i + 2, len(points)):
                span = s[j] - s[i]
                if span >= 300:
                    break
                change = out[j][2] - h
                ret = out[j][2] - out[j - 1][2]
                if (jump * ret < 0 and abs(ret) > .28 * (s[j] - s[j - 1])
                        and abs(change) <= .25 * span
                        and abs(out[j - 1][2] - h - change * (s[j - 1] - s[i]) / span) >= 1.5):
                    for k in range(i + 1, j):
                        out[k] = (*out[k][:2], h + change * (s[k] - s[i]) / span)
                    i = j - 1
                    break
        i += 1
    # The closest gate sample can be from the previous visit when a
    # U-turn/pause straddles a pressure baseline reset. Reject isolated
    # endpoint jumps when the next two points support a normal grade.
    for a, b, c in ((0, 1, 2), (-1, -2, -3)):
        if len(out) < 3:
            break
        span = horizontal(out[b], out[c])
        ds = horizontal(out[a], out[b])
        slope = (out[b][2] - out[c][2]) / span
        predicted = out[b][2] + ds * slope
        if abs(slope) <= .25 and abs(out[a][2] - predicted) > max(3, .28 * ds):
            out[a] = (*out[a][:2], predicted)
    return out


def fuse(passes, anchor=None):
    """Align to a median-length reference with ordered local nearest projections."""
    lengths = [arc(p) for p in passes]
    order = sorted(range(len(passes)), key=lambda k: lengths[k][-1])
    ref_idx = order[len(order) // 2]
    target = lengths[ref_idx][-1]
    steps = max(2, round(target / 2.5))
    fractions = [i / steps for i in range(steps + 1)]
    reference = [interpolate(lengths[ref_idx], passes[ref_idx], f * target) for f in fractions]
    aligned = []
    for k, points in enumerate(passes):
        s = lengths[k]
        previous = 0.0
        row = []
        for i, (f, ref) in enumerate(zip(fractions, reference)):
            nominal = f * s[-1]
            if k == ref_idx or i in (0, steps):
                match = nominal
            else:
                # Constrain alignment to a progress window so a parallel hairpin
                # cannot pull correspondence to a different arm of the climb.
                window = max(12, min(40, target * .035))
                lo, hi = max(previous, nominal - window), min(s[-1], nominal + window)
                best = (float('inf'), lo)
                for j in range(max(0, bisect_right(s, lo) - 1), min(len(s) - 1, bisect_right(s, hi))):
                    a, b = points[j:j + 2]
                    dx, dz = b[0] - a[0], b[1] - a[1]
                    u = ((ref[0] - a[0]) * dx + (ref[1] - a[1]) * dz) / (dx*dx + dz*dz)
                    pos = min(hi, s[j + 1], max(lo, s[j], s[j] + u * (s[j + 1] - s[j])))
                    p = interpolate(s, points, pos)
                    best = min(best, (horizontal(p, ref)**2 + .04 * (pos - nominal)**2, pos))
                match = best[1]
            previous = match
            row.append(interpolate(s, points, match))
        aligned.append(row)
    offsets = [median(p[2] - q[2] for p, q in zip(row, reference)) for row in aligned]
    result = []
    for i in range(steps + 1):
        stack = [(*row[i][:2], row[i][2] - bias) for row, bias in zip(aligned, offsets)]
        center = tuple(median(column) for column in zip(*stack))
        deviations = [horizontal(point, center) for point in stack]
        heights = [abs(point[2] - center[2]) for point in stack]
        good = [p for p, d, h in zip(stack, deviations, heights)
                if d <= max(3, 3 * median(deviations)) and h <= max(3, 3 * median(heights))]
        result.append(tuple(median(col) for col in zip(*(good or stack))))
    baseline = median(row[0][2] for row in aligned) if anchor is None else anchor
    bias = baseline - result[0][2]
    shifted = [(x, z, h + bias) for x, z, h in result]
    return [p for i, p in enumerate(shifted) if i == 0 or horizontal(p, shifted[i-1]) > 1e-6]


def simplify(points, tolerance=.6):
    kept = {0, len(points) - 1}
    stack = [(0, len(points) - 1)]
    while stack:
        i, j = stack.pop()
        a, b = points[i], points[j]
        dx, dz = b[0] - a[0], b[1] - a[1]
        base = dx*dx + dz*dz
        best = tolerance, i
        for k in range(i + 1, j):
            x, z = points[k][0] - a[0], points[k][1] - a[1]
            u = min(1, max(0, (x*dx + z*dz) / base)) if base else 0
            best = max(best, (math.hypot(x - u*dx, z - u*dz), k))
        if best[0] > tolerance:
            k = best[1]
            kept.add(k)
            stack.extend(((i, k), (k, j)))
    return [points[i][:2] for i in sorted(kept)]


def spline(points):
    """Centripetal Catmull-Rom, sampled densely enough to measure curvature."""
    first, last = points[0], points[-1]
    extended = [tuple(2*a - b for a, b in zip(first, points[1])),
                *points, tuple(2*a - b for a, b in zip(last, points[-2]))]

    def lerp(a, b, ta, tb, t):
        u = (t - ta) / (tb - ta)
        return tuple(x + u * (y - x) for x, y in zip(a, b))

    out = []
    for i in range(len(points) - 1):
        a, b, c, d = extended[i:i + 4]
        t1 = math.sqrt(horizontal(a, b))
        t2 = t1 + math.sqrt(horizontal(b, c))
        t3 = t2 + math.sqrt(horizontal(c, d))
        count = max(1, math.ceil(horizontal(b, c)))
        for k in range(count):
            t = t1 + (t2 - t1) * k / count
            ab, bc, cd = lerp(a, b, 0, t1, t), lerp(b, c, t1, t2, t), lerp(c, d, t2, t3, t)
            out.append(lerp(lerp(ab, bc, 0, t2, t), lerp(bc, cd, t1, t3, t), t1, t2, t))
    return [*out, last]


def curvature(a, b, c):
    dx, dz = b[0] - a[0], b[1] - a[1]
    ex, ez = c[0] - b[0], c[1] - b[1]
    base = horizontal(a, b) * horizontal(b, c) * horizontal(a, c)
    turn = dx * ez - dz * ex
    if dx * ex + dz * ez < 0 and abs(turn) <= 1e-10:
        return math.inf  # Collinear reversal is a cusp, not a straight line.
    return 2 * turn / base if base > 1e-12 else 0


def curvatures(path):
    return [0, *(curvature(a, b, c) for a, b, c in zip(path, path[1:], path[2:])), 0]


def resample(path, count):
    s = arc(path)
    return [interpolate(s, path, i / count * s[-1]) for i in range(count + 1)]


def relax(path):
    # Update neighborhoods around over-curved vertices, then reparameterize
    # before checking again. Leave endpoints fixed.
    for iteration in range(320):
        s = arc(path)
        path = resample(path, max(2, round(s[-1])))
        bad = [i for i, k in enumerate(curvatures(path)) if abs(k) > 1 / RADIUS - .002]
        grid = resample(path, max(1, round(s[-1] / STEP)))
        if not bad and max(map(abs, curvatures(grid))) <= 1 / RADIUS:
            return path
        if not bad:
            bad = [min(len(path) - 2, max(1, round(i * (len(path) - 1) / (len(grid) - 1))))
                   for i, k in enumerate(curvatures(grid)) if abs(k) > 1 / RADIUS and 0 < i < len(grid) - 1]
        # Averaging alone shrinks a narrow U-turn. Periodically widen a
        # violating neighborhood with a smooth local dilation, then continue
        # the curvature diffusion. The taper keeps distant arms unchanged.
        if iteration % 16 == 15:
            selected = []
            for i in sorted(bad, key=lambda j: -abs(curvature(*path[j-1:j+2]))):
                if all(abs(i - j) >= 35 for j in selected):
                    selected.append(i)
            for i in selected:
                k = abs(curvature(*path[i-1:i+2]))
                gain = min(.35, max(.02, k * RADIUS - .98))
                x, z = path[i]
                for j in range(max(1, i - 35), min(len(path) - 1, i + 36)):
                    t = abs(i - j) / 36
                    scale = gain * (1 - t*t)**3
                    u, v = path[j]
                    path[j] = u + (u - x) * scale, v + (v - z) * scale
        affected = {j for i in bad for j in range(max(1, i - 6), min(len(path) - 1, i + 7))}
        path = [tuple((x + 2*y + z) / 4 for x, y, z in zip(path[i-1], p, path[i+1]))
                if i in affected else p for i, p in enumerate(path)]
    raise ValueError('Cannot relax route to minimum 6 m radius')


def hysteresis(heights, threshold=1.5):
    up = down = 0.0
    low = high = heights[0]
    direction = 0
    for h in heights[1:]:
        if direction == 1 and high - h >= threshold:
            up += high - low
            direction, low = -1, h
        elif direction == -1 and h - low >= threshold:
            down += high - low
            direction, high = 1, h
        elif direction == 0 and h - low >= threshold:
            direction, high = 1, h
        elif direction == 0 and high - h >= threshold:
            direction, low = -1, h
        else:
            low, high = min(low, h), max(high, h)
    return up + (high - low if direction == 1 else 0), down + (high - low if direction == -1 else 0)


def smooth_heights(heights, target):
    weights = [math.exp(-.5 * (i / 3)**2) for i in range(-9, 10)]
    last = len(heights) - 1

    def mirror(i):
        return last - abs(last - i % (2 * last))

    h = [sum(w * heights[mirror(i + j)] for j, w in zip(range(-9, 10), weights)) / sum(weights)
         for i in range(len(heights))]
    grades = [max(-25, min(25, (b - a) * 20)) for a, b in pairwise(h)]
    # Enforce the Lipschitz bound. Clamp excess at both sides of each outlier.
    lower, upper = grades[:], grades[:]
    for indices, prev in ((range(1, len(grades)), -1), (range(len(grades)-2, -1, -1), 1)):
        for i in indices:
            lower[i] = min(lower[i], lower[i + prev] + 2)
            upper[i] = max(upper[i], upper[i + prev] - 2)
    grades = [(a + b) / 2 for a, b in zip(lower, upper)]

    def integrate(values):
        out = [heights[0]]
        for grade in values:
            out.append(out[-1] + grade / 20)
        return out

    # Mirror padding reduces rise at the two boundaries. Apply the smallest
    # uniform gain/offset correction needed before the hard drift gate.
    actual = hysteresis(integrate(grades))[0]
    if target > 0 and actual > 0:
        correction = (target - actual) * 20 / max(1, sum(g > 0 for g in grades))
        grades = [max(-25, min(25, g + correction)) for g in grades]
    h = integrate(grades)
    # Node-based slopes (average incoming and outgoing interval grades).
    return h, [grades[0], *((a + b) / 2 for a, b in pairwise(grades)), grades[-1]]


def category(ascent):
    score = 100 * ascent
    for limit, name in ((80000, 'HC'), (48000, 'CAT_1'), (32000, 'CAT_2'), (16000, 'CAT_3'), (8000, 'CAT_4')):
        if score >= limit:
            return name
    return 'ROLLING'


def rounded(value):
    return round(value, 8)


def sectors_for(spec, distance, heights, grades):
    custom = spec.get('sectors')
    if custom is not None:
        if not isinstance(custom, list) or not custom:
            raise ValueError('sectors must be a non-empty list')
        boundaries = [(s['endMeters'], s['name']) for s in custom]
    else:
        ends = list(range(1000, distance, 1000))
        if ends and distance - ends[-1] < 300:
            ends.pop()
        boundaries = [(end, f'Sector {i + 1}') for i, end in enumerate([*ends, distance])]
    start = 0
    result = []
    for end, name in boundaries:
        if not isinstance(end, (int, float)) or not start < end <= distance or not isinstance(name, str) or not name.strip():
            raise ValueError('Invalid sector boundary or name')

        def at(s):
            i = min(len(heights) - 2, int(s // STEP))
            return heights[i] + (heights[i+1] - heights[i]) * (s / STEP - i)

        samples = [at(start), *heights[int(start // STEP) + 1:math.ceil(end / STEP)], at(end)]
        result.append(dict(id=f'sector-{len(result)+1}', index=len(result), name=name,
                           startMeters=start + LEAD, endMeters=end + LEAD, distanceMeters=rounded(end-start),
                           elevationGainMeters=rounded(hysteresis(samples)[0]),
                           avgGradePercent=rounded((samples[-1]-samples[0])*100/(end-start)),
                           maxGradePercent=rounded(max(grades[int(start // STEP):math.ceil(end / STEP)+1]))))
        start = end
    if start != distance:
        raise ValueError('Sectors must cover the core distance')
    return result


def make_segment(spec, frame, points, real=True):
    s = arc(points)
    original_heights = [p[2] for p in points]
    raw_ascent, _ = hysteresis(original_heights)
    path = relax(spline(simplify(points)))
    count = max(1, round(arc(path)[-1] / STEP))
    distance = count * STEP
    core = resample(path, count)
    # Snap to the nearest representable 5 m length while preserving both ends
    # of the cleaned climb in the normalized arc-length mapping.
    h0 = [interpolate(s, points, i / count * s[-1])[2] for i in range(count + 1)]
    heights, grades = smooth_heights(h0, raw_ascent)
    ascent, descent = hysteresis(heights)
    if abs(ascent - raw_ascent) > .025 * raw_ascent + 1e-7:
        raise ValueError('Ascent smoothing drift exceeds 2.5%')
    if max(round(ascent), round(descent)) > 65534:
        raise ValueError('Ascent/descent outside FIT uint16 valid range')

    def tangent(a, b):
        length = horizontal(a, b)
        return tuple((y - x) / length for x, y in zip(a, b))

    first, last = core[0], core[-1]
    fw, bw = tangent(*core[:2]), tangent(*core[-2:])
    before = [tuple(x - k * STEP * u for x, u in zip(first, fw)) for k in range(LEAD // STEP, 0, -1)]
    after = [tuple(x + k * STEP * u for x, u in zip(last, bw)) for k in range(1, RUN_OUT // STEP + 1)]

    def hermite(t):
        t = min(1, max(0, t))
        return t*t*(3 - 2*t)

    lead_grades = [
        (5 * hermite(s / 120) + (grades[0] - 5) * hermite((s - 120) / 80))
        if grades[0] > 6 else grades[0] * hermite(s / LEAD)
        for s in range(0, LEAD, STEP)]
    end_grades = [grades[-1] * (1 - hermite(s / 60)) for s in range(STEP, RUN_OUT + 1, STEP)]
    pre_heights, post_heights = [heights[0]], [heights[-1]]
    for a, b in pairwise([grades[0], *reversed(lead_grades)]):
        pre_heights.append(pre_heights[-1] - (a + b) / 40)
    for a, b in pairwise([grades[-1], *end_grades]):
        post_heights.append(post_heights[-1] + (a + b) / 40)
    full = before + core + after
    ks = curvatures(full)
    if max(map(abs, ks)) > 1 / RADIUS:
        raise ValueError('Grid curvature exceeds 1/6 m^-1')
    grid = dict(stepMeters=STEP, pointCount=len(full),
                xMeters=[rounded(x) for x, _ in full], zMeters=[rounded(z) for _, z in full],
                yAltitudeMeters=list(map(rounded, pre_heights[:0:-1] + heights + post_heights[1:])),
                gradePercent=list(map(rounded, lead_grades + grades + end_grades)),
                curvature=list(map(rounded, ks)))
    assert all(len(v) == len(full) and all(map(math.isfinite, v)) for v in grid.values() if isinstance(v, list))
    id_, rev = spec['id'], spec.get('revision', 1)
    name = spec['name']
    rank = spec.get('catalogRank', 0)
    label = spec.get('biomeTheme', 'alpine')
    meta = [name, spec.get('nameSortKey', name), spec.get('region', '未分类'), spec.get('description', name)]
    if (not re.fullmatch(r'[a-z0-9-]{1,256}', id_) or type(rev) is not int or not 1 <= rev < 2**53
            or type(rank) is not int or not 0 <= rank < 2**53 or label not in ('alpine', 'pine', 'shore')
            or not all(isinstance(v, str) and v.strip() for v in meta) or abs(frame.lat) > 85):
        raise ValueError('Invalid segment metadata')
    return dict(schemaVersion=2, id=id_, revision=rev, name=meta[0], nameSortKey=meta[1],
                region=meta[2], description=meta[3], biomeTheme=label,
                provenance=dict(source='BUILT_IN', author='CycleStop', sourceId=f'cyclestop-cyclekit:{id_}:r{rev}'),
                geoAnchor=dict(originLatDeg=frame.lat, originLonDeg=frame.lon,
                               originAltitudeMeters=rounded(heights[0]), hasRealGeoPath=real),
                trackBounds=dict(totalTrackMeters=distance + LEAD + RUN_OUT,
                                 segmentStartMeters=LEAD, segmentEndMeters=LEAD + distance),
                metrics=dict(distanceMeters=distance, totalAscentMeters=round(ascent),
                             totalDescentMeters=round(descent),
                             avgGradePercent=rounded((heights[-1] - heights[0]) * 100 / distance),
                             maxGradePercent=rounded(max(grades)), climbCategory=category(round(ascent)),
                             catalogRank=rank),
                profileGrid=grid, sectors=sectors_for(spec, distance, heights, grades))


def canonical(value):
    """RFC 8785 UTF-16 key ordering and binary64 shortest number spelling."""
    if isinstance(value, dict):
        keys = sorted(value, key=lambda key: key.encode('utf-16-be'))
        return '{' + ','.join(canonical(k) + ':' + canonical(value[k]) for k in keys) + '}'
    if isinstance(value, list):
        return '[' + ','.join(map(canonical, value)) + ']'
    if isinstance(value, str):
        value.encode('utf-8')  # Reject isolated surrogates.
        return json.dumps(value, ensure_ascii=False)
    if value is None or isinstance(value, bool):
        return json.dumps(value)
    number = float(value)
    if not math.isfinite(number):
        raise ValueError('Non-finite JSON number')
    if number == 0:
        return '0'
    dec = Decimal(repr(number))
    if 1e-6 <= abs(number) < 1e21:
        fixed = format(dec, 'f')
        return fixed.rstrip('0').rstrip('.') if '.' in fixed else fixed
    mantissa, exponent = format(dec.normalize(), 'e').split('e')
    return f'{mantissa}e{int(exponent):+d}'


def with_hash(segment):
    digest = sha256(canonical(segment).encode('utf-8')).hexdigest()
    return {**segment, 'contentHash': f'sha256:{digest}'}


def gate_pair(spec):
    def validate(gate):
        if not isinstance(gate, dict) or not math.isfinite(gate['lat']) or abs(gate['lat']) > 85 \
                or not math.isfinite(gate['lon']) or abs(gate['lon']) > 180 \
                or not 0 < gate.get('radiusMeters', 30) < math.inf:
            raise ValueError('Invalid gate position/radius')
        return gate
    if 'startGate' not in spec and 'endGate' not in spec:
        return None, None
    start, end = validate(spec['startGate']), validate(spec['endGate'])
    frame = Frame(start['lat'], start['lon'])
    end_xy = frame.project(Sample(end['lat'], end['lon'], 0, None))
    if math.hypot(*end_xy[:2]) <= start.get('radiusMeters', 30) + end.get('radiusMeters', 30):
        raise ValueError('Start and end gate circles must not overlap')
    return start, end


def compile_rides(spec, rides):
    start, end = gate_pair(spec)
    if not rides or not any(track for ride in rides for track in ride.tracks):
        raise ValueError('No usable ride points')
    if start:
        frame = Frame(start['lat'], start['lon'])
    else:
        if len(rides) != 1 or len([t for t in rides[0].tracks if t]) != 1:
            raise ValueError('Full-track mode requires one continuous track. Supply both gates for multiple tracks.')
        frame = Frame(*next(t[0][:2] for t in rides[0].tracks if t))
    passes = [repair_spikes(p) for ride in rides for track in ride.tracks
              for p in extract_passes(track, frame, start, end)]
    if not passes:
        raise ValueError('No forward passes found')
    anchor = spec.get('originAltitudeMeters')
    if anchor is not None and not math.isfinite(anchor):
        raise ValueError('Invalid origin altitude')
    segment = make_segment(spec, frame, fuse(passes, anchor))
    return segment, len(passes)


def synthetic(preset, overrides):
    lib_dir = str(Path(__file__).resolve().parent / 'lib')
    if lib_dir not in sys.path:
        sys.path.insert(0, lib_dir)
    from synthetic_route_math import build_synthetic_points_xyz, resolve_synthetic_preset

    if preset not in ('short-climb', 'csp-synth-short-climb', 'alpine-hairpins', 'csp-synth-alpine-hairpins'):
        raise ValueError('Unknown synthetic preset')
    preset_spec = resolve_synthetic_preset(preset)
    spec = dict(
        id=preset_spec.segment_id,
        name=preset_spec.name_zh,
        catalogRank=preset_spec.catalog_rank,
        biomeTheme=preset_spec.biome_theme,
        description=preset_spec.description_zh,
        region='合成验证',
    )
    spec.update(overrides)
    if 'startGate' in spec or 'endGate' in spec:
        raise ValueError('Synthetic preset does not use geographic gates')
    anchor = spec.get('originAltitudeMeters', preset_spec.origin_altitude_m)
    points = build_synthetic_points_xyz(preset_spec.key, origin_altitude_m=anchor)
    return make_segment(spec, Frame(0, 0), points, real=False)


def inspect_ride(ride, bbox=None):
    summaries = []
    for track in ride.tracks:
        # Bbox boundaries split the track. Do not join the gaps.
        chunks = [[]]
        for p in track:
            if bbox and not (bbox[0] <= p.lat <= bbox[2] and bbox[1] <= p.lon <= bbox[3]):
                if chunks[-1]:
                    chunks.append([])
            else:
                chunks[-1].append(p)
        for samples in chunks:
            if len(samples) < 3:
                continue
            frame = Frame(*samples[0][:2])
            raw = [frame.project(p) for p in samples]
            kept = moving_indices(samples, raw)
            points = repair_spikes([raw[i] for i in kept])
            if len(points) < 3:
                continue
            s = arc(points)
            stops = []
            stopping = False
            for i in range(1, len(samples)):
                speed = samples[i].speed
                a, b = samples[i - 1:i + 1]
                step = horizontal(raw[i-1], raw[i])
                if speed is None and a.time is not None and b.time is not None and b.time > a.time:
                    speed = step / (b.time - a.time)
                stopped = step < .8 or (speed is not None and speed < .5)
                if stopped and not stopping:
                    stops.append(i)
                stopping = stopped

            def summary(i, j, kind):
                p, q = samples[kept[i]], samples[kept[j]]
                d = s[j] - s[i]
                return dict(kind=kind, start_lat=p.lat, start_lon=p.lon, end_lat=q.lat, end_lon=q.lon,
                            distance_m=round(d, 1), elevation_gain_m=round(hysteresis([h for _, _, h in points[i:j+1]])[0], 1),
                            avg_grade_pct=round(100*(points[j][2]-points[i][2])/d, 2),
                            stop_count=bisect_right(stops, kept[j]) - bisect_right(stops, kept[i]))

            ranges = []
            # Find 150 m windows that climb 3% or more and merge overlap.
            for i, si in enumerate(s):
                j = bisect_right(s, si + 150) - 1
                span = s[j] - si
                if span >= 120 and points[j][2] - points[i][2] >= .03 * span:
                    if ranges and i <= ranges[-1][1]:
                        ranges[-1] = ranges[-1][0], j
                    else:
                        ranges.append((i, j))
            for i, j in ranges:
                climb = summary(i, j, 'climb')
                # Inspect candidate corridor in both directions but count a
                # forward repeat only when its intermediate path also overlaps.
                # Compare the middle corridor. Different grades and flat
                # approaches can move the detected climb boundaries.
                target = points[i:j+1]
                target_s = arc(target)
                inner_start, inner_end = .25 * target_s[-1], .75 * target_s[-1]
                p, q = (interpolate(target_s, target, v) for v in (inner_start, inner_end))
                starts, ends = gate_visits(points, p, 20), gate_visits(points, q, 20)
                count, edge_i = 0, -1
                for edge_j, event in sorted([(n, 0) for n in starts] + [(n, 1) for n in ends]):
                    if not event:
                        edge_i = edge_j
                    elif edge_i >= 0 and edge_j > edge_i:
                        candidate = points[edge_i:edge_j+1]
                        cs = arc(candidate)
                        if .8 <= cs[-1] / (inner_end - inner_start) <= 1.2 and all(
                            horizontal(interpolate(cs, candidate, cs[-1]*k/10),
                                       interpolate(target_s, target, inner_start+(inner_end-inner_start)*k/10)) <= 25 for k in range(1, 10)
                        ):
                            count += 1
                        edge_i = -1
                summaries.append({**climb, 'corridor_pass_count': max(1, count)})
            for a, b in ride.laps:
                indices = [i for i, k in enumerate(kept) if samples[k].time is not None and a <= samples[k].time <= b]
                if len(indices) >= 2:
                    summaries.append(summary(indices[0], indices[-1], 'lap'))
    return [dict(pass_index=i, **row) for i, row in enumerate(summaries, 1)]


def bbox_arg(value):
    try:
        bbox = tuple(map(float, value.split(',')))
        a, b, c, d = bbox
        if -90 <= a <= c <= 90 and -180 <= b <= d <= 180:
            return bbox
    except ValueError:
        pass
    raise argparse.ArgumentTypeError('Expected minLat,minLon,maxLat,maxLon')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='command', required=True)
    inspect = sub.add_parser('inspect')
    inspect.add_argument('inputs', nargs='+', type=Path)
    inspect.add_argument('--bbox', type=bbox_arg)
    inspect.add_argument('--json', action='store_true')
    compile_parser = sub.add_parser('compile')
    compile_parser.add_argument('--spec', type=Path)
    compile_parser.add_argument('--out', required=True, type=Path)
    compile_parser.add_argument('inputs', nargs='*', type=Path)
    compile_parser.add_argument('--synthetic')
    argv = list(sys.argv[1:] if argv is None else argv)
    if '--bbox' in argv:
        i = argv.index('--bbox')
        if i + 1 < len(argv) and ',' in argv[i + 1]:
            # argparse treats a southern-hemisphere CSV value starting
            # with a minus sign as an option unless joined with '='.
            argv[i:i + 2] = ['--bbox=' + argv[i + 1]]
    args = parser.parse_args(argv)
    try:
        if args.command == 'inspect':
            reports = [dict(input_index=i, candidates=inspect_ride(read_ride(path), args.bbox))
                       for i, path in enumerate(args.inputs, 1)]
            if args.json:
                print(json.dumps(reports, ensure_ascii=False, allow_nan=False))
            else:
                for report in reports:
                    print(f"Input {report['input_index']}:")
                    for row in report['candidates']:
                        print(json.dumps(row, ensure_ascii=False))
        else:
            spec = json.loads(args.spec.read_text(encoding='utf-8')) if args.spec else {}
            if args.synthetic:
                if args.inputs:
                    raise ValueError('Synthetic mode does not accept ride files')
                segment = synthetic(args.synthetic, spec)
            else:
                if not args.spec or not args.inputs:
                    raise ValueError('Compilation requires --spec and input tracks')
                segment, passes = compile_rides(spec, [read_ride(path) for path in args.inputs])
                print(f'Compiled {passes} forward pass(es)')
            args.out.write_bytes(canonical(with_hash(segment)).encode('utf-8'))
    except (OSError, ValueError, KeyError, TypeError, OverflowError, ElementTree.ParseError, struct.error) as error:
        parser.exit(2, f'{error}\n')


if __name__ == '__main__':
    main()
