"""Zero-dependency PEP 517 build backend for cyclestop-packctl (Apache-2.0)."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import tarfile
import zipfile
from pathlib import Path
from typing import Dict, List, Optional

DIST_NAME = "cyclestop_packctl"
PKG_NAME = "cyclestop-packctl"
VERSION = "0.1.0"
WHEEL_TAG = "py3-none-any"
_BASE_DEMO_PACK_REL_PATHS = (
    "scene/short-climb",
    "rider/basic",
    "skin/slate",
    "hud/minimal",
)


def _root_dir() -> Path:
    return Path(__file__).resolve().parent.parent


def _metadata_text() -> str:
    return "\n".join(
        [
            "Metadata-Version: 2.1",
            f"Name: {PKG_NAME}",
            f"Version: {VERSION}",
            "Summary: CycleStop Open Asset Pack v0.1 validator and preview contract CLI",
            "License: Apache-2.0",
            "Requires-Python: >=3.12",
            "",
        ]
    )


def _wheel_text() -> str:
    return "\n".join(
        [
            "Wheel-Version: 1.0",
            "Generator: cyclestop-packctl-in-tree-backend",
            "Root-Is-Purelib: true",
            f"Tag: {WHEEL_TAG}",
            "",
        ]
    )


def _entry_points_text() -> str:
    return "[console_scripts]\npackctl = packctl.cli:main\n"


def _record_line(arcname: str, data: bytes) -> str:
    digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode("ascii")
    return f"{arcname},sha256={digest},{len(data)}"


def _collect_spec_schemas(root: Path) -> List[tuple[str, Path]]:
    spec_root = root.parent.parent / "spec" / "asset-packs"
    result: List[tuple[str, Path]] = []
    for series, dest_prefix in (("v0.1", "packctl/_bundled_schemas"), ("v0.2", "packctl/_bundled_schemas_v0.2")):
        spec_dir = spec_root / series
        if not spec_dir.is_dir():
            continue
        for p in sorted(spec_dir.glob("*.schema.json")):
            result.append((f"{dest_prefix}/{p.name}", p))
        contracts_dir = spec_dir / "contracts"
        if contracts_dir.is_dir():
            for p in sorted(contracts_dir.glob("*.schema.json")):
                result.append((f"{dest_prefix}/contracts/{p.name}", p))
    return result


def _collect_base_demo_packs(root: Path) -> List[tuple[str, Path]]:
    """Collect ONLY the 4 verified base demo packs (manifest + declared files) for offline wheel preview.

    Intentionally excludes optional second scenes (hairpins), official assets, and any undeclared files.
    """
    demo_root = root.parent.parent / "content" / "demo"
    if not demo_root.is_dir():
        raise FileNotFoundError(f"Missing content/demo required to bundle offline preview companions: {demo_root}")

    result: List[tuple[str, Path]] = []
    for rel_pack in _BASE_DEMO_PACK_REL_PATHS:
        pack_dir = demo_root / rel_pack
        manifest_path = pack_dir / "manifest.json"
        if not manifest_path.is_file():
            raise FileNotFoundError(f"Missing base demo pack manifest for wheel bundle: {manifest_path}")
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        files = manifest.get("files")
        if not isinstance(files, list) or not files:
            raise ValueError(f"Invalid manifest.files[] in {manifest_path}")

        result.append((f"packctl/_bundled_demo_packs/{rel_pack}/manifest.json", manifest_path))
        for frec in sorted(files, key=lambda item: str(item.get("path", ""))):
            rel_file = frec.get("path")
            expected_sha = frec.get("sha256")
            if not isinstance(rel_file, str) or not isinstance(expected_sha, str):
                raise ValueError(f"Invalid file record in {manifest_path}: {frec!r}")
            src_file = pack_dir / rel_file
            if not src_file.is_file():
                raise FileNotFoundError(f"Declared file missing in base demo pack {rel_pack}: {rel_file}")
            actual_sha = hashlib.sha256(src_file.read_bytes()).hexdigest()
            if actual_sha != expected_sha:
                raise ValueError(
                    f"Checksum mismatch while bundling {rel_pack}/{rel_file}: expected {expected_sha}, got {actual_sha}"
                )
            result.append((f"packctl/_bundled_demo_packs/{rel_pack}/{rel_file}", src_file))
    return result


def get_requires_for_build_wheel(config_settings: Optional[Dict[str, str]] = None) -> List[str]:
    return []


def get_requires_for_build_editable(config_settings: Optional[Dict[str, str]] = None) -> List[str]:
    return []


def get_requires_for_build_sdist(config_settings: Optional[Dict[str, str]] = None) -> List[str]:
    return []


def build_wheel(
    wheel_directory: str,
    config_settings: Optional[Dict[str, str]] = None,
    metadata_directory: Optional[str] = None,
) -> str:
    root = _root_dir()
    src_dir = root / "src"
    wheel_name = f"{DIST_NAME}-{VERSION}-{WHEEL_TAG}.whl"
    wheel_path = Path(wheel_directory) / wheel_name
    dist_info = f"{DIST_NAME}-{VERSION}.dist-info"
    records: List[str] = []

    with zipfile.ZipFile(wheel_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for file_path in sorted(src_dir.rglob("*")):
            if not file_path.is_file() or "__pycache__" in file_path.parts or file_path.suffix == ".pyc":
                continue
            arcname = file_path.relative_to(src_dir).as_posix()
            data = file_path.read_bytes()
            zf.writestr(arcname, data)
            records.append(_record_line(arcname, data))

        for arcname, schema_path in _collect_spec_schemas(root):
            data = schema_path.read_bytes()
            zf.writestr(arcname, data)
            records.append(_record_line(arcname, data))

        for arcname, pack_file in _collect_base_demo_packs(root):
            data = pack_file.read_bytes()
            zf.writestr(arcname, data)
            records.append(_record_line(arcname, data))

        for rel, content in [
            (f"{dist_info}/METADATA", _metadata_text().encode("utf-8")),
            (f"{dist_info}/WHEEL", _wheel_text().encode("utf-8")),
            (f"{dist_info}/entry_points.txt", _entry_points_text().encode("utf-8")),
        ]:
            zf.writestr(rel, content)
            records.append(_record_line(rel, content))

        record_name = f"{dist_info}/RECORD"
        records.append(f"{record_name},,")
        zf.writestr(record_name, ("\n".join(records) + "\n").encode("utf-8"))

    return wheel_name


def build_editable(
    wheel_directory: str,
    config_settings: Optional[Dict[str, str]] = None,
    metadata_directory: Optional[str] = None,
) -> str:
    root = _root_dir()
    src_dir = (root / "src").resolve()
    wheel_name = f"{DIST_NAME}-{VERSION}-{WHEEL_TAG}.whl"
    wheel_path = Path(wheel_directory) / wheel_name
    dist_info = f"{DIST_NAME}-{VERSION}.dist-info"
    records: List[str] = []

    pth_name = f"{DIST_NAME}.pth"
    pth_data = (str(src_dir) + "\n").encode("utf-8")

    with zipfile.ZipFile(wheel_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(pth_name, pth_data)
        records.append(_record_line(pth_name, pth_data))

        for rel, content in [
            (f"{dist_info}/METADATA", _metadata_text().encode("utf-8")),
            (f"{dist_info}/WHEEL", _wheel_text().encode("utf-8")),
            (f"{dist_info}/entry_points.txt", _entry_points_text().encode("utf-8")),
        ]:
            zf.writestr(rel, content)
            records.append(_record_line(rel, content))

        record_name = f"{dist_info}/RECORD"
        records.append(f"{record_name},,")
        zf.writestr(record_name, ("\n".join(records) + "\n").encode("utf-8"))

    return wheel_name


def build_sdist(
    sdist_directory: str,
    config_settings: Optional[Dict[str, str]] = None,
) -> str:
    root = _root_dir()
    sdist_name = f"{DIST_NAME}-{VERSION}.tar.gz"
    sdist_path = Path(sdist_directory) / sdist_name
    prefix = f"{DIST_NAME}-{VERSION}"
    with tarfile.open(sdist_path, "w:gz") as tf:
        for file_path in sorted(root.rglob("*")):
            if not file_path.is_file() or "__pycache__" in file_path.parts or file_path.suffix == ".pyc":
                continue
            rel = file_path.relative_to(root).as_posix()
            tf.add(file_path, arcname=f"{prefix}/{rel}")
    return sdist_name
