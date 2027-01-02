"""Binary asset inspection: magic numbers, image headers, VRAM, GLB geometry/bones, and inert scans."""

from __future__ import annotations

import re
import struct
import zlib
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

from .constants import AUDITED_GLTF_EXTENSIONS
from .json_strict import StrictJsonError, loads_strict
from .report import ValidationContext

_PNG_SIG = b"\x89PNG\r\n\x1a\n"
_KTX2_SIG = b"\xabKTX 20\xbb\r\n\x1a\n"
_GLB_MAGIC = b"glTF"

_NESTED_ARCHIVE_MAGICS: Tuple[Tuple[bytes, str], ...] = (
    (b"PK\x03\x04", "ZIP"),
    (b"PK\x05\x06", "ZIP"),
    (b"PK\x07\x08", "ZIP"),
    (b"\x1f\x8b", "GZIP"),
    (b"BZh", "BZIP2"),
    (b"\xfd7zXZ\x00", "XZ"),
    (b"7z\xbc\xaf\x27\x1c", "7Z"),
    (b"Rar!\x1a\x07", "RAR"),
    (b"\x28\xb5\x2f\xfd", "ZSTD"),
)

_EXECUTABLE_MAGICS: Tuple[Tuple[bytes, str], ...] = (
    (b"\x7fELF", "ELF executable"),
    (b"\xcf\xfa\xed\xfe", "Mach-O binary"),
    (b"\xfe\xed\xfa\xcf", "Mach-O binary"),
    (b"\xce\xfa\xed\xfe", "Mach-O binary"),
    (b"\xca\xfe\xba\xbe", "Mach-O universal/Java binary"),
    (b"\x00asm", "WebAssembly binary"),
    (b"MZ", "PE/Windows executable"),
    (b"#!", "Shell/interpreter script"),
)

_SCRIPT_TEXT_RE = re.compile(
    rb"(?i)(<\s*script\b|<\s*svg\b|<!doctype\s+html|<\s*html\b|javascript\s*:|\bonload\s*=|\bonerror\s*=|\beval\s*\(|<\?php)"
)

_GEO_META_RE = re.compile(
    rb"(?i)(gpslatitude|gpslongitude|wgs84|epsg\s*:\s*4326|epsg\s*:\s*3857|geotiff|modeltiepoint|geokeys)"
)


@dataclass
class ImageInspection:
    path: str
    media_type: str
    width: int
    height: int
    decoded_vram_bytes: int
    has_geo_metadata: bool = False


@dataclass
class GlbInspection:
    path: str
    draw_calls: int
    triangles: int
    bone_count: int
    buffer_bytes: int
    embedded_images: List[ImageInspection] = field(default_factory=list)


def detect_nested_archive_magic(data: bytes) -> Optional[str]:
    for sig, label in _NESTED_ARCHIVE_MAGICS:
        if data.startswith(sig):
            return label
    if len(data) > 265 and data[257:262] == b"ustar":
        return "TAR"
    return None


def detect_executable_or_script_magic(data: bytes) -> Optional[str]:
    for sig, label in _EXECUTABLE_MAGICS:
        if data.startswith(sig):
            return label
    head = data[:4096]
    if _SCRIPT_TEXT_RE.search(head):
        return "Embedded script/HTML/SVG payload"
    return None


def _estimate_texture_vram_bytes(width: int, height: int, mipmaps: bool = True) -> int:
    # RGBA8 = 4 bytes/pixel; full mip chain ~= 4/3 factor
    base = width * height * 4
    return int(round(base * (4.0 / 3.0))) if mipmaps else base


def _parse_png(data: bytes, path: str, ctx: ValidationContext) -> Optional[ImageInspection]:
    if len(data) < 24 or not data.startswith(_PNG_SIG):
        ctx.add_error(
            "BINARY_MAGIC_MISMATCH",
            "binary",
            f"File declared as image/png does not have a valid PNG signature: {path}",
            path=path,
        )
        return None

    offset = 8
    width: Optional[int] = None
    height: Optional[int] = None
    has_iend = False
    has_geo_meta = False

    while offset + 8 <= len(data):
        chunk_len, chunk_type = struct.unpack(">I4s", data[offset : offset + 8])
        chunk_start = offset + 8
        chunk_end = chunk_start + chunk_len
        if chunk_end + 4 > len(data):
            ctx.add_error("BINARY_PNG_TRUNCATED", "binary", f"Truncated PNG chunk in {path}", path=path)
            return None
        chunk_data = data[chunk_start:chunk_end]
        expected_crc = struct.unpack(">I", data[chunk_end : chunk_end + 4])[0]
        actual_crc = zlib.crc32(chunk_type + chunk_data) & 0xFFFFFFFF
        if expected_crc != actual_crc:
            ctx.add_error(
                "BINARY_PNG_CORRUPT_CRC",
                "binary",
                f"Invalid PNG CRC in chunk {chunk_type.decode('latin1', errors='replace')} of {path}",
                path=path,
            )
            return None

        if chunk_type == b"IHDR":
            if chunk_len != 13:
                ctx.add_error("BINARY_PNG_INVALID_IHDR", "binary", f"Invalid PNG IHDR length in {path}", path=path)
                return None
            width, height = struct.unpack(">II", chunk_data[:8])
        elif chunk_type in (b"tEXt", b"iTXt", b"eXIf"):
            if _GEO_META_RE.search(chunk_data):
                has_geo_meta = True
                ctx.add_error(
                    "GEO_IMAGE_METADATA_FORBIDDEN",
                    "geo",
                    f"Image contains forbidden GPS/CRS georeferencing metadata: {path}",
                    path=path,
                )
            if _SCRIPT_TEXT_RE.search(chunk_data):
                ctx.add_error(
                    "INERT_SCRIPT_IN_IMAGE_METADATA",
                    "inert",
                    f"Image metadata chunk contains script/HTML/SVG payload: {path}",
                    path=path,
                )
        elif chunk_type == b"zTXt":
            null_pos = chunk_data.find(b"\x00")
            if null_pos != -1 and null_pos + 2 <= len(chunk_data):
                try:
                    decompressed = zlib.decompress(chunk_data[null_pos + 2 :], max_length=65536)
                except zlib.error:
                    decompressed = b""
                if _GEO_META_RE.search(chunk_data[:null_pos] + b" " + decompressed):
                    has_geo_meta = True
                    ctx.add_error(
                        "GEO_IMAGE_METADATA_FORBIDDEN",
                        "geo",
                        f"Compressed PNG metadata contains forbidden GPS/CRS metadata: {path}",
                        path=path,
                    )
        elif chunk_type == b"IEND":
            has_iend = True
            break

        offset = chunk_end + 4

    if width is None or height is None or width <= 0 or height <= 0 or not has_iend:
        ctx.add_error("BINARY_PNG_INVALID", "binary", f"PNG missing valid IHDR or IEND chunk: {path}", path=path)
        return None

    return ImageInspection(
        path=path,
        media_type="image/png",
        width=width,
        height=height,
        decoded_vram_bytes=_estimate_texture_vram_bytes(width, height, mipmaps=True),
        has_geo_metadata=has_geo_meta,
    )


def _parse_jpeg(data: bytes, path: str, ctx: ValidationContext) -> Optional[ImageInspection]:
    if len(data) < 4 or data[:2] != b"\xff\xd8":
        ctx.add_error(
            "BINARY_MAGIC_MISMATCH",
            "binary",
            f"File declared as image/jpeg does not have a valid JPEG signature: {path}",
            path=path,
        )
        return None

    offset = 2
    width: Optional[int] = None
    height: Optional[int] = None
    has_geo_meta = False

    while offset + 2 <= len(data):
        if data[offset] != 0xFF:
            offset += 1
            continue
        while offset < len(data) and data[offset] == 0xFF:
            offset += 1
        if offset >= len(data):
            break
        marker = data[offset]
        offset += 1
        if marker in (0xD8, 0xD9, 0x01) or (0xD0 <= marker <= 0xD7):
            if marker == 0xD9:
                break
            continue
        if marker == 0xDA:
            # Start of Scan (SOS): entropy-coded image payload follows until EOI (0xFFD9).
            # Standard EXIF/XMP/COM metadata segments and SOF dimensions precede SOS.
            break
        if offset + 2 > len(data):
            break
        seg_len = struct.unpack(">H", data[offset : offset + 2])[0]
        if seg_len < 2 or offset + seg_len > len(data):
            ctx.add_error("BINARY_JPEG_TRUNCATED", "binary", f"Truncated JPEG segment in {path}", path=path)
            return None
        seg_data = data[offset + 2 : offset + seg_len]

        if marker in (0xC0, 0xC1, 0xC2, 0xC3) and len(seg_data) >= 5:
            height, width = struct.unpack(">HH", seg_data[1:5])
        elif marker in (0xE1, 0xFE):
            if _GEO_META_RE.search(seg_data) or (b"Exif\x00\x00" in seg_data and b"GPS" in seg_data):
                has_geo_meta = True
                ctx.add_error(
                    "GEO_IMAGE_METADATA_FORBIDDEN",
                    "geo",
                    f"JPEG EXIF/XMP contains forbidden GPS/CRS metadata: {path}",
                    path=path,
                )
            if _SCRIPT_TEXT_RE.search(seg_data):
                ctx.add_error(
                    "INERT_SCRIPT_IN_IMAGE_METADATA",
                    "inert",
                    f"JPEG comment/metadata contains script/HTML/SVG payload: {path}",
                    path=path,
                )
        offset += seg_len

    if width is None or height is None or width <= 0 or height <= 0:
        ctx.add_error("BINARY_JPEG_INVALID", "binary", f"JPEG missing valid SOF dimensions: {path}", path=path)
        return None

    return ImageInspection(
        path=path,
        media_type="image/jpeg",
        width=width,
        height=height,
        decoded_vram_bytes=_estimate_texture_vram_bytes(width, height, mipmaps=True),
        has_geo_metadata=has_geo_meta,
    )


def _parse_webp(data: bytes, path: str, ctx: ValidationContext) -> Optional[ImageInspection]:
    if len(data) < 30 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        ctx.add_error(
            "BINARY_MAGIC_MISMATCH",
            "binary",
            f"File declared as image/webp does not have a valid RIFF/WEBP signature: {path}",
            path=path,
        )
        return None

    offset = 12
    width: Optional[int] = None
    height: Optional[int] = None
    has_geo_meta = False

    while offset + 8 <= len(data):
        fourcc = data[offset : offset + 4]
        chunk_size = struct.unpack("<I", data[offset + 4 : offset + 8])[0]
        chunk_data = data[offset + 8 : offset + 8 + chunk_size]
        if fourcc == b"VP8X" and len(chunk_data) >= 10:
            width = 1 + int.from_bytes(chunk_data[4:7], "little")
            height = 1 + int.from_bytes(chunk_data[7:10], "little")
        elif fourcc == b"VP8L" and len(chunk_data) >= 5 and chunk_data[0] == 0x2F:
            bits = struct.unpack("<I", chunk_data[1:5])[0]
            width = (bits & 0x3FFF) + 1
            height = ((bits >> 14) & 0x3FFF) + 1
        elif fourcc == b"VP8 " and len(chunk_data) >= 10 and chunk_data[3:6] == b"\x9d\x01\x2a":
            w_raw, h_raw = struct.unpack("<HH", chunk_data[6:10])
            width = w_raw & 0x3FFF
            height = h_raw & 0x3FFF
        elif fourcc in (b"EXIF", b"XMP "):
            if _GEO_META_RE.search(chunk_data):
                has_geo_meta = True
                ctx.add_error(
                    "GEO_IMAGE_METADATA_FORBIDDEN",
                    "geo",
                    f"WebP EXIF/XMP contains forbidden GPS/CRS metadata: {path}",
                    path=path,
                )
        offset += 8 + chunk_size + (chunk_size % 2)

    if width is None or height is None or width <= 0 or height <= 0:
        ctx.add_error("BINARY_WEBP_INVALID", "binary", f"WebP missing valid frame dimensions: {path}", path=path)
        return None

    return ImageInspection(
        path=path,
        media_type="image/webp",
        width=width,
        height=height,
        decoded_vram_bytes=_estimate_texture_vram_bytes(width, height, mipmaps=True),
        has_geo_metadata=has_geo_meta,
    )


def _parse_ktx2(data: bytes, path: str, ctx: ValidationContext) -> Optional[ImageInspection]:
    if len(data) < 48 or not data.startswith(_KTX2_SIG):
        ctx.add_error(
            "BINARY_MAGIC_MISMATCH",
            "binary",
            f"File declared as image/ktx2 does not have a valid KTX2 signature: {path}",
            path=path,
        )
        return None
    width, height = struct.unpack("<II", data[20:28])
    if width <= 0 or height <= 0:
        ctx.add_error("BINARY_KTX2_INVALID", "binary", f"Invalid KTX2 dimensions in {path}", path=path)
        return None
    return ImageInspection(
        path=path,
        media_type="image/ktx2",
        width=width,
        height=height,
        decoded_vram_bytes=_estimate_texture_vram_bytes(width, height, mipmaps=True),
    )


def inspect_image_bytes(data: bytes, media_type: str, path: str, ctx: ValidationContext) -> Optional[ImageInspection]:
    if media_type == "image/png":
        return _parse_png(data, path, ctx)
    if media_type == "image/jpeg":
        return _parse_jpeg(data, path, ctx)
    if media_type == "image/webp":
        return _parse_webp(data, path, ctx)
    if media_type == "image/ktx2":
        return _parse_ktx2(data, path, ctx)
    return None


def inspect_audio_bytes(data: bytes, media_type: str, path: str, ctx: ValidationContext) -> bool:
    if media_type == "audio/ogg":
        if not data.startswith(b"OggS"):
            ctx.add_error("BINARY_MAGIC_MISMATCH", "binary", f"Invalid OGG magic in {path}", path=path)
            return False
        return True
    if media_type == "audio/wav":
        if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
            ctx.add_error("BINARY_MAGIC_MISMATCH", "binary", f"Invalid WAV magic in {path}", path=path)
            return False
        return True
    return False


def _is_int(val: Any) -> bool:
    return isinstance(val, int) and not isinstance(val, bool)


def _mesh_primitive_triangles(prim: Dict[str, Any], accessors: List[Any]) -> int:
    raw_mode = prim.get("mode", 4)
    mode = raw_mode if _is_int(raw_mode) else 4  # 4 = TRIANGLES, 5 = TRIANGLE_STRIP, 6 = TRIANGLE_FAN
    count = 0
    raw_indices = prim.get("indices")
    if _is_int(raw_indices) and 0 <= raw_indices < len(accessors):
        acc = accessors[raw_indices]
        if isinstance(acc, dict) and _is_int(acc.get("count")):
            count = acc["count"]
    else:
        attrs = prim.get("attributes", {})
        pos_idx = attrs.get("POSITION") if isinstance(attrs, dict) else None
        if _is_int(pos_idx) and 0 <= pos_idx < len(accessors):
            acc = accessors[pos_idx]
            if isinstance(acc, dict) and _is_int(acc.get("count")):
                count = acc["count"]

    if mode == 4:
        return count // 3
    if mode in (5, 6):
        return max(0, count - 2)
    return 0


def inspect_glb_bytes(data: bytes, path: str, ctx: ValidationContext) -> Optional[GlbInspection]:
    if len(data) < 20 or data[:4] != _GLB_MAGIC:
        ctx.add_error(
            "BINARY_MAGIC_MISMATCH",
            "binary",
            f"File declared as model/gltf-binary does not have a valid GLB header: {path}",
            path=path,
        )
        return None

    version, total_length = struct.unpack("<II", data[4:12])
    if version != 2:
        ctx.add_error("BINARY_GLB_UNSUPPORTED_VERSION", "binary", f"Only glTF 2.0 GLB is supported: {path}", path=path)
        return None
    if total_length != len(data):
        ctx.add_error(
            "BINARY_GLB_LENGTH_MISMATCH",
            "binary",
            f"GLB header length ({total_length}) != actual file length ({len(data)}): {path}",
            path=path,
        )
        return None

    chunk0_len, chunk0_type = struct.unpack("<II", data[12:20])
    if chunk0_type != 0x4E4F534A or 20 + chunk0_len > len(data):  # "JSON"
        ctx.add_error("BINARY_GLB_INVALID_JSON_CHUNK", "binary", f"GLB missing valid JSON chunk: {path}", path=path)
        return None

    json_bytes = data[20 : 20 + chunk0_len].rstrip(b" \x00")
    try:
        gltf = loads_strict(json_bytes, source_label=f"{path}#JSON")
    except StrictJsonError as exc:
        ctx.add_error(exc.rule_id, "binary", f"Invalid JSON inside GLB {path}: {exc.message}", path=path)
        return None

    if not isinstance(gltf, dict):
        ctx.add_error("BINARY_GLB_INVALID_JSON_CHUNK", "binary", f"GLB JSON root must be object: {path}", path=path)
        return None

    bin_data = b""
    next_offset = 20 + chunk0_len
    if next_offset < len(data):
        if next_offset + 8 > len(data):
            ctx.add_error("BINARY_GLB_INVALID_BIN_CHUNK", "binary", f"Truncated GLB BIN chunk header: {path}", path=path)
            return None
        bin_len, bin_type = struct.unpack("<II", data[next_offset : next_offset + 8])
        if bin_type != 0x004E4942 or next_offset + 8 + bin_len > len(data):  # "BIN\0"
            ctx.add_error("BINARY_GLB_INVALID_BIN_CHUNK", "binary", f"Invalid GLB BIN chunk: {path}", path=path)
            return None
        bin_data = data[next_offset + 8 : next_offset + 8 + bin_len]

    # Enforce audited extensions whitelist
    for ext_field in ("extensionsUsed", "extensionsRequired"):
        ext_list = gltf.get(ext_field)
        if not isinstance(ext_list, list):
            continue
        for ext_name in ext_list:
            if not isinstance(ext_name, str) or ext_name not in AUDITED_GLTF_EXTENSIONS:
                ctx.add_error(
                    "BINARY_GLB_UNAPPROVED_EXTENSION",
                    "binary",
                    f"Unapproved glTF extension {ext_name!r} in {path}",
                    path=path,
                    json_pointer=f"/{ext_field}",
                )

    # Forbid external or data URIs in buffers & images
    raw_buffers = gltf.get("buffers")
    buffers = raw_buffers if isinstance(raw_buffers, list) else []
    for idx, buf in enumerate(buffers):
        if isinstance(buf, dict) and "uri" in buf:
            ctx.add_error(
                "BINARY_GLB_EXTERNAL_URI_FORBIDDEN",
                "binary",
                f"GLB buffers[{idx}] must embed data in BIN chunk; URI is forbidden: {path}",
                path=path,
                json_pointer=f"/buffers/{idx}/uri",
            )

    embedded_images: List[ImageInspection] = []
    raw_bvs = gltf.get("bufferViews")
    buffer_views = raw_bvs if isinstance(raw_bvs, list) else []
    raw_images = gltf.get("images")
    images_list = raw_images if isinstance(raw_images, list) else []
    for idx, img in enumerate(images_list):
        if not isinstance(img, dict):
            continue
        if "uri" in img:
            ctx.add_error(
                "BINARY_GLB_EXTERNAL_URI_FORBIDDEN",
                "binary",
                f"GLB images[{idx}] URI is forbidden; use embedded bufferView only: {path}",
                path=path,
                json_pointer=f"/images/{idx}/uri",
            )
            continue
        bv_idx = img.get("bufferView")
        mime = img.get("mimeType")
        if _is_int(bv_idx) and 0 <= bv_idx < len(buffer_views) and isinstance(mime, str):
            bv = buffer_views[bv_idx]
            if isinstance(bv, dict):
                raw_off = bv.get("byteOffset", 0)
                raw_len = bv.get("byteLength", 0)
                if _is_int(raw_off) and _is_int(raw_len) and raw_off >= 0 and raw_off + raw_len <= len(bin_data):
                    sub_bytes = bin_data[raw_off : raw_off + raw_len]
                    insp = inspect_image_bytes(sub_bytes, mime, f"{path}#image[{idx}]", ctx)
                    if insp is not None:
                        embedded_images.append(insp)

    # Compute actual rendered draw calls and triangles
    raw_accessors = gltf.get("accessors")
    accessors = raw_accessors if isinstance(raw_accessors, list) else []
    raw_meshes = gltf.get("meshes")
    meshes = raw_meshes if isinstance(raw_meshes, list) else []
    raw_nodes = gltf.get("nodes")
    nodes = raw_nodes if isinstance(raw_nodes, list) else []

    mesh_stats: List[Tuple[int, int]] = []
    for mesh in meshes:
        raw_prims = mesh.get("primitives") if isinstance(mesh, dict) else None
        prims = raw_prims if isinstance(raw_prims, list) else []
        dcs = len(prims)
        tris = sum(_mesh_primitive_triangles(p, accessors) for p in prims if isinstance(p, dict))
        mesh_stats.append((dcs, tris))

    # Count mesh references from nodes; fallback to all meshes if no nodes reference meshes
    node_mesh_refs = [n["mesh"] for n in nodes if isinstance(n, dict) and _is_int(n.get("mesh"))]
    if node_mesh_refs:
        total_draw_calls = 0
        total_triangles = 0
        for m_idx in node_mesh_refs:
            if 0 <= m_idx < len(mesh_stats):
                dcs, tris = mesh_stats[m_idx]
                total_draw_calls += dcs
                total_triangles += tris
    else:
        total_draw_calls = sum(d for d, _ in mesh_stats)
        total_triangles = sum(t for _, t in mesh_stats)

    raw_skins = gltf.get("skins")
    skins = raw_skins if isinstance(raw_skins, list) else []
    max_bones = 0
    for skin in skins:
        if isinstance(skin, dict) and isinstance(skin.get("joints"), list):
            max_bones = max(max_bones, len(skin["joints"]))

    buffer_bytes = len(bin_data)
    if buffer_bytes == 0:
        for buf in buffers:
            if isinstance(buf, dict) and _is_int(buf.get("byteLength")):
                buffer_bytes += buf["byteLength"]

    return GlbInspection(
        path=path,
        draw_calls=total_draw_calls,
        triangles=total_triangles,
        bone_count=max_bones,
        buffer_bytes=buffer_bytes,
        embedded_images=embedded_images,
    )
