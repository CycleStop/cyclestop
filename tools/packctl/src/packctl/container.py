"""Safe bounded container reader for directory and ZIP asset packs."""

from __future__ import annotations

import os
import re
import stat
import unicodedata
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, Optional

from .constants import (
    FORBIDDEN_ARCHIVE_EXTENSIONS,
    MAX_ARCHIVE_COMPRESSED_BYTES,
    MAX_ARCHIVE_FILES,
    MAX_ARCHIVE_UNCOMPRESSED_BYTES,
    MAX_COMPRESSION_RATIO,
)
from .report import ValidationContext

_DRIVE_RE = re.compile(r"^[A-Za-z]:")
_READ_CHUNK_SIZE = 65536


@dataclass
class PackContainer:
    source_path: Path
    input_format: str  # "directory" | "zip"
    compressed_bytes: int
    uncompressed_bytes: int
    files: Dict[str, bytes] = field(default_factory=dict)


def _validate_rel_path(raw_path: str, ctx: ValidationContext, stage: str = "container") -> Optional[str]:
    if not raw_path:
        ctx.add_error("PATH_EMPTY", stage, "Empty entry path is forbidden")
        return None
    if "\x00" in raw_path or any(ord(ch) < 32 for ch in raw_path):
        ctx.add_error("PATH_CONTROL_CHAR", stage, f"Control character in path: {raw_path!r}", path=raw_path)
        return None
    if "\\" in raw_path:
        ctx.add_error("PATH_BACKSLASH_FORBIDDEN", stage, f"Backslash is forbidden in pack path: {raw_path}", path=raw_path)
        return None
    if raw_path.startswith("/") or _DRIVE_RE.match(raw_path):
        ctx.add_error("PATH_ABSOLUTE_FORBIDDEN", stage, f"Absolute path is forbidden: {raw_path}", path=raw_path)
        return None

    parts = raw_path.split("/")
    for part in parts:
        if part in ("", ".", ".."):
            ctx.add_error(
                "PATH_TRAVERSAL_FORBIDDEN",
                stage,
                f"Path traversal or non-normalized segment forbidden: {raw_path}",
                path=raw_path,
            )
            return None

    normalized = "/".join(parts)
    ext = Path(normalized).suffix.lower()
    if ext in FORBIDDEN_ARCHIVE_EXTENSIONS:
        ctx.add_error(
            "CONTAINER_NESTED_ARCHIVE_FORBIDDEN",
            stage,
            f"Nested archive extension is forbidden: {normalized}",
            path=normalized,
        )
    return normalized


def _register_collision_check(
    path: str,
    seen_canonical: Dict[str, str],
    ctx: ValidationContext,
    stage: str = "container",
) -> bool:
    canonical = unicodedata.normalize("NFC", path).casefold()
    if canonical in seen_canonical:
        other = seen_canonical[canonical]
        ctx.add_error(
            "PATH_COLLISION_FORBIDDEN",
            stage,
            f"Case or Unicode normalization collision between {other!r} and {path!r}",
            path=path,
        )
        return False
    seen_canonical[canonical] = path
    return True


def _load_directory(pack_dir: Path, ctx: ValidationContext) -> Optional[PackContainer]:
    ctx.input_format = "directory"
    files: Dict[str, bytes] = {}
    seen_canonical: Dict[str, str] = {}
    total_bytes = 0
    file_count = 0

    try:
        root_stat = os.lstat(pack_dir)
    except OSError as exc:
        ctx.add_error("CONTAINER_READ_ERROR", "preflight", f"Cannot stat pack directory: {exc}")
        return None

    if stat.S_ISLNK(root_stat.st_mode):
        ctx.add_error("CONTAINER_SYMLINK_FORBIDDEN", "preflight", "Pack root directory itself cannot be a symlink")
        return None

    root_resolved = pack_dir.resolve()

    for dirpath, dirnames, filenames in os.walk(pack_dir, topdown=True, followlinks=False):
        current = Path(dirpath)
        # Inspect subdirectories for symlinks before recursing
        safe_dirnames = []
        for dname in sorted(dirnames):
            dpath = current / dname
            rel_dir = dpath.relative_to(pack_dir).as_posix()
            st = os.lstat(dpath)
            if stat.S_ISLNK(st.st_mode):
                ctx.add_error(
                    "CONTAINER_SYMLINK_FORBIDDEN",
                    "container",
                    f"Symbolic link directory is forbidden: {rel_dir}",
                    path=rel_dir,
                )
                continue
            if not stat.S_ISDIR(st.st_mode):
                ctx.add_error(
                    "CONTAINER_SPECIAL_FILE_FORBIDDEN",
                    "container",
                    f"Non-directory entry is forbidden: {rel_dir}",
                    path=rel_dir,
                )
                continue
            _validate_rel_path(rel_dir, ctx)
            safe_dirnames.append(dname)
        dirnames[:] = safe_dirnames

        for fname in sorted(filenames):
            fpath = current / fname
            rel_raw = fpath.relative_to(pack_dir).as_posix()
            try:
                st = os.lstat(fpath)
            except OSError as exc:
                ctx.add_error("CONTAINER_READ_ERROR", "container", f"Cannot stat {rel_raw}: {exc}", path=rel_raw)
                continue

            if stat.S_ISLNK(st.st_mode):
                ctx.add_error(
                    "CONTAINER_SYMLINK_FORBIDDEN",
                    "container",
                    f"Symbolic link file is forbidden: {rel_raw}",
                    path=rel_raw,
                )
                continue
            if not stat.S_ISREG(st.st_mode):
                ctx.add_error(
                    "CONTAINER_SPECIAL_FILE_FORBIDDEN",
                    "container",
                    f"Special non-regular file is forbidden: {rel_raw}",
                    path=rel_raw,
                )
                continue

            # Extra safety check: resolved path must remain under root
            try:
                fpath.resolve().relative_to(root_resolved)
            except ValueError:
                ctx.add_error(
                    "PATH_TRAVERSAL_FORBIDDEN",
                    "container",
                    f"Resolved path escapes pack root: {rel_raw}",
                    path=rel_raw,
                )
                continue

            rel = _validate_rel_path(rel_raw, ctx)
            if rel is None:
                continue
            if not _register_collision_check(rel, seen_canonical, ctx):
                continue

            file_count += 1
            if file_count > MAX_ARCHIVE_FILES:
                ctx.add_error(
                    "CONTAINER_FILE_COUNT_EXCEEDED",
                    "container",
                    f"Pack exceeds maximum allowed file count ({MAX_ARCHIVE_FILES})",
                    measured=file_count,
                    limit=MAX_ARCHIVE_FILES,
                    unit="files",
                )
                return None

            if st.st_size > MAX_ARCHIVE_UNCOMPRESSED_BYTES:
                ctx.add_error(
                    "BUDGET_UNCOMPRESSED_SIZE_EXCEEDED",
                    "container",
                    f"File exceeds global uncompressed ceiling: {rel}",
                    path=rel,
                    measured=st.st_size,
                    limit=MAX_ARCHIVE_UNCOMPRESSED_BYTES,
                    unit="bytes",
                )
                continue

            total_bytes += st.st_size
            if total_bytes > MAX_ARCHIVE_UNCOMPRESSED_BYTES:
                ctx.add_error(
                    "BUDGET_UNCOMPRESSED_SIZE_EXCEEDED",
                    "container",
                    "Total uncompressed pack size exceeds global ceiling",
                    measured=total_bytes,
                    limit=MAX_ARCHIVE_UNCOMPRESSED_BYTES,
                    unit="bytes",
                )
                return None

            try:
                files[rel] = fpath.read_bytes()
            except OSError as exc:
                ctx.add_error("CONTAINER_READ_ERROR", "container", f"Failed to read {rel}: {exc}", path=rel)

    return PackContainer(
        source_path=pack_dir,
        input_format="directory",
        compressed_bytes=total_bytes,
        uncompressed_bytes=total_bytes,
        files=files,
    )


def _load_zip(zip_path: Path, ctx: ValidationContext) -> Optional[PackContainer]:
    ctx.input_format = "zip"
    try:
        st = os.lstat(zip_path)
    except OSError as exc:
        ctx.add_error("CONTAINER_READ_ERROR", "preflight", f"Cannot stat ZIP file: {exc}")
        return None
    if stat.S_ISLNK(st.st_mode):
        ctx.add_error("CONTAINER_SYMLINK_FORBIDDEN", "preflight", "Pack archive path cannot be a symlink")
        return None

    compressed_total = st.st_size
    if compressed_total > MAX_ARCHIVE_COMPRESSED_BYTES:
        ctx.add_error(
            "BUDGET_COMPRESSED_SIZE_EXCEEDED",
            "preflight",
            "ZIP archive exceeds global compressed size ceiling",
            measured=compressed_total,
            limit=MAX_ARCHIVE_COMPRESSED_BYTES,
            unit="bytes",
        )
        return None

    if not zipfile.is_zipfile(zip_path):
        ctx.add_error("CONTAINER_INVALID_ZIP", "preflight", "Input file is not a valid ZIP archive")
        return None

    files: Dict[str, bytes] = {}
    seen_exact: set[str] = set()
    seen_canonical: Dict[str, str] = {}
    total_uncompressed = 0
    file_count = 0

    try:
        with zipfile.ZipFile(zip_path, "r") as zf:
            for info in zf.infolist():
                raw_name = info.filename
                unix_mode = (info.external_attr >> 16) & 0o170000

                if unix_mode == stat.S_IFLNK:
                    ctx.add_error(
                        "CONTAINER_SYMLINK_FORBIDDEN",
                        "container",
                        f"Symbolic link entry inside ZIP is forbidden: {raw_name}",
                        path=raw_name,
                    )
                    continue
                if unix_mode not in (0, stat.S_IFREG, stat.S_IFDIR):
                    ctx.add_error(
                        "CONTAINER_SPECIAL_FILE_FORBIDDEN",
                        "container",
                        f"Special non-regular file mode in ZIP is forbidden: {raw_name}",
                        path=raw_name,
                    )
                    continue

                if info.is_dir() or raw_name.endswith("/"):
                    trimmed = raw_name.rstrip("/")
                    if trimmed:
                        _validate_rel_path(trimmed, ctx)
                    continue

                if raw_name in seen_exact:
                    ctx.add_error(
                        "CONTAINER_DUPLICATE_ENTRY",
                        "container",
                        f"Duplicate ZIP entry is forbidden: {raw_name}",
                        path=raw_name,
                    )
                    continue
                seen_exact.add(raw_name)

                rel = _validate_rel_path(raw_name, ctx)
                if rel is None:
                    continue
                if not _register_collision_check(rel, seen_canonical, ctx):
                    continue

                if info.flag_bits & 0x1:
                    ctx.add_error(
                        "CONTAINER_ENCRYPTED_ENTRY_FORBIDDEN",
                        "container",
                        f"Encrypted ZIP entry is forbidden: {rel}",
                        path=rel,
                    )
                    continue

                file_count += 1
                if file_count > MAX_ARCHIVE_FILES:
                    ctx.add_error(
                        "CONTAINER_FILE_COUNT_EXCEEDED",
                        "container",
                        f"ZIP exceeds maximum allowed file count ({MAX_ARCHIVE_FILES})",
                        measured=file_count,
                        limit=MAX_ARCHIVE_FILES,
                        unit="files",
                    )
                    return None

                # Bounded streaming decompression to prevent ZIP bombs regardless of spoofed header size
                chunks = []
                entry_bytes = 0
                try:
                    with zf.open(info, "r") as stream:
                        while True:
                            chunk = stream.read(_READ_CHUNK_SIZE)
                            if not chunk:
                                break
                            entry_bytes += len(chunk)
                            total_uncompressed += len(chunk)
                            if total_uncompressed > MAX_ARCHIVE_UNCOMPRESSED_BYTES:
                                ctx.add_error(
                                    "BUDGET_UNCOMPRESSED_SIZE_EXCEEDED",
                                    "container",
                                    "Decompressed ZIP bytes exceed global uncompressed ceiling (zip-bomb guard)",
                                    path=rel,
                                    measured=total_uncompressed,
                                    limit=MAX_ARCHIVE_UNCOMPRESSED_BYTES,
                                    unit="bytes",
                                )
                                return None
                            chunks.append(chunk)
                except (zipfile.BadZipFile, RuntimeError, OSError) as exc:
                    ctx.add_error(
                        "CONTAINER_DECOMPRESS_ERROR",
                        "container",
                        f"Failed to decompress ZIP entry {rel}: {exc}",
                        path=rel,
                    )
                    continue

                # Check compression ratio for large entries (zip-bomb heuristic)
                if entry_bytes >= 65536:
                    comp = max(1, info.compress_size)
                    ratio = entry_bytes / comp
                    if ratio > MAX_COMPRESSION_RATIO:
                        ctx.add_error(
                            "CONTAINER_ZIP_BOMB_RATIO",
                            "container",
                            f"Suspicious compression ratio ({ratio:.1f}x > {MAX_COMPRESSION_RATIO:.0f}x) in {rel}",
                            path=rel,
                            measured=round(ratio, 2),
                            limit=MAX_COMPRESSION_RATIO,
                            unit="ratio",
                        )
                        continue

                files[rel] = b"".join(chunks)
    except zipfile.BadZipFile as exc:
        ctx.add_error("CONTAINER_INVALID_ZIP", "preflight", f"Corrupt ZIP archive: {exc}")
        return None

    return PackContainer(
        source_path=zip_path,
        input_format="zip",
        compressed_bytes=compressed_total,
        uncompressed_bytes=total_uncompressed,
        files=files,
    )


def load_pack_container(pack_path: Path, ctx: ValidationContext) -> Optional[PackContainer]:
    if not pack_path.exists():
        ctx.add_error("CONTAINER_NOT_FOUND", "preflight", f"Pack path does not exist: {pack_path}")
        return None
    if pack_path.is_dir():
        return _load_directory(pack_path, ctx)
    if pack_path.is_file():
        return _load_zip(pack_path, ctx)
    ctx.add_error("CONTAINER_UNSUPPORTED_TYPE", "preflight", f"Unsupported pack input: {pack_path}")
    return None
