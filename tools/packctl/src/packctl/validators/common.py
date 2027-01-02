"""Common manifest, checksum, rights, attribution, engineApi, SPDX, inertness, and binary checks."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

from .. import SUPPORTED_SPEC_SERIES
from ..binary_inspect import (
    GlbInspection,
    ImageInspection,
    detect_executable_or_script_magic,
    detect_nested_archive_magic,
    inspect_audio_bytes,
    inspect_glb_bytes,
    inspect_image_bytes,
)
from ..constants import (
    ALLOWED_EXTENSIONS_BY_MEDIA_TYPE,
    FORBIDDEN_EXECUTABLE_OR_FONT_EXTENSIONS,
    PACK_SIZE_LIMITS_BYTES,
    SKIN_V2_HERO_MEDIA_TYPES,
    SKIN_V2_WITH_ARTWORK_SIZE_LIMITS,
    SUPPORTED_HOST_ENGINE_API,
    SUPPORTED_HOST_ENGINE_API_STR,
    TYPE_CAPABILITIES_WHITELIST,
    TYPE_CAPABILITIES_WHITELIST_V2,
    TYPE_ENTRY_MAP,
)
from ..container import PackContainer
from ..digest import compute_pack_digest, sha256_hex
from ..json_strict import StrictJsonError, loads_strict
from ..report import ValidationContext
from ..schema_engine import load_schema_validator
from ..spdx import parse_engine_api_range, validate_spdx_expression

_DATA_URI_RE = re.compile(r"(?i)(?:data\s*:[a-z0-9.+-]+/[a-z0-9.+-]+|;\s*base64\s*,)")
_EXTERNAL_URL_RE = re.compile(r"(?i)\b(?:https?|ftp|ws|wss|file|javascript|vbscript)://|\bjavascript:")
_SVG_OR_SCRIPT_RE = re.compile(r"(?i)(<\s*svg\b|<\s*script\b|\bonload\s*=|\bonerror\s*=|@import\b|\burl\s*\()")
_PLACEHOLDER_RE = re.compile(r"(?i)(^<[^>]+>$|\bTODO\b|\bFIXME\b|\bTBD\b)")
_SELF_ATTEST_FILE_RE = re.compile(r"(?i)(?:official[-_]?evidence|self[-_]?attest|official[-_]?cert|official[-_]?sig)")

_ALLOWED_URL_MANIFEST_POINTERS = {
    "/homepage",
    "/repository",
    "/author/homepage",
    "/author/repository",
}
_ALLOWED_URL_MANIFEST_PATTERN = re.compile(
    r"^/(?:contributors/\d+/(?:homepage|repository)|rights/\d+/sourceUrl)$"
)


@dataclass
class CommonValidationResult:
    manifest: Dict[str, Any]
    entry_data: Dict[str, Any]
    pack_digest: str
    file_digests: Dict[str, str]
    images: Dict[str, ImageInspection] = field(default_factory=dict)
    glbs: Dict[str, GlbInspection] = field(default_factory=dict)
    spec_series: str = "v0.1"
    file_bytes: Dict[str, int] = field(default_factory=dict)
    file_media_types: Dict[str, str] = field(default_factory=dict)


def _is_int(val: Any) -> bool:
    return isinstance(val, int) and not isinstance(val, bool)


def _check_non_blank_str(
    value: Any,
    rule_id: str,
    stage: str,
    rel_path: str,
    pointer: str,
    label: str,
    ctx: ValidationContext,
) -> bool:
    if not isinstance(value, str):
        return False
    if not value.strip():
        ctx.add_error(
            rule_id,
            stage,
            f"{label} must not be empty or whitespace-only.",
            path=rel_path,
            json_pointer=pointer,
        )
        return False
    return True


def _scan_json_for_forbidden_strings(
    node: Any,
    rel_path: str,
    ctx: ValidationContext,
    *,
    is_manifest: bool,
    pointer: str = "",
) -> None:
    if isinstance(node, str):
        ptr = pointer or "/"
        if _DATA_URI_RE.search(node):
            ctx.add_error(
                "INERT_DATA_URI_OR_BASE64_FORBIDDEN",
                "inert",
                f"Embedded Data URI or Base64 payload is forbidden in {rel_path} at {ptr}",
                path=rel_path,
                json_pointer=ptr,
            )
        if _SVG_OR_SCRIPT_RE.search(node):
            ctx.add_error(
                "INERT_SCRIPT_OR_SVG_FORBIDDEN",
                "inert",
                f"Embedded script, SVG, or CSS url/@import payload is forbidden in {rel_path} at {ptr}",
                path=rel_path,
                json_pointer=ptr,
            )
        if _EXTERNAL_URL_RE.search(node):
            allowed_url = is_manifest and (
                ptr in _ALLOWED_URL_MANIFEST_POINTERS or _ALLOWED_URL_MANIFEST_PATTERN.match(ptr) is not None
            )
            if not allowed_url:
                ctx.add_error(
                    "INERT_EXTERNAL_URL_FORBIDDEN",
                    "inert",
                    f"External link or protocol URI is forbidden in {rel_path} at {ptr}",
                    path=rel_path,
                    json_pointer=ptr,
                )
    elif isinstance(node, dict):
        for k, v in node.items():
            esc = k.replace("~", "~0").replace("/", "~1")
            _scan_json_for_forbidden_strings(v, rel_path, ctx, is_manifest=is_manifest, pointer=f"{pointer}/{esc}")
    elif isinstance(node, list):
        for idx, item in enumerate(node):
            _scan_json_for_forbidden_strings(item, rel_path, ctx, is_manifest=is_manifest, pointer=f"{pointer}/{idx}")


def _detect_spec_series(version_str: Any) -> Optional[str]:
    if not isinstance(version_str, str):
        return None
    parts = version_str.split(".")
    if len(parts) != 3 or not all(p.isdigit() for p in parts):
        return None
    major, minor = int(parts[0]), int(parts[1])
    if (major, minor) in SUPPORTED_SPEC_SERIES:
        return f"v{major}.{minor}"
    return None


def _check_spec_version(version_str: Any, rel_path: str, ctx: ValidationContext) -> Optional[str]:
    if not isinstance(version_str, str):
        return None
    parts = version_str.split(".")
    if len(parts) != 3 or not all(p.isdigit() for p in parts):
        ctx.add_error(
            "SPEC_VERSION_UNSUPPORTED",
            "schema",
            f"Invalid schemaVersion {version_str!r}; expected 0.1.x or 0.2.x",
            path=rel_path,
            json_pointer="/schemaVersion",
        )
        return None
    major, minor, patch = int(parts[0]), int(parts[1]), int(parts[2])
    if (major, minor) not in SUPPORTED_SPEC_SERIES:
        ctx.add_error(
            "SPEC_VERSION_UNSUPPORTED",
            "schema",
            f"Unsupported schemaVersion {version_str!r}; expected 0.1.x or 0.2.x",
            path=rel_path,
            json_pointer="/schemaVersion",
        )
        return None
    max_patch = SUPPORTED_SPEC_SERIES[(major, minor)]
    if patch > max_patch:
        ctx.add_error(
            "SPEC_VERSION_PATCH_TOO_NEW",
            "schema",
            f"schemaVersion {version_str} exceeds validator max supported patch {major}.{minor}.{max_patch}",
            path=rel_path,
            json_pointer="/schemaVersion",
            measured=patch,
            limit=max_patch,
        )
        return None
    return f"v{major}.{minor}"


def _check_engine_api(engine_api: Any, ctx: ValidationContext) -> None:
    if not isinstance(engine_api, str):
        return
    parsed = parse_engine_api_range(engine_api)
    if parsed is None:
        return  # Pattern error already reported by manifest.schema.json
    low, high = parsed
    if low >= high:
        ctx.add_error(
            "ENGINE_API_RANGE_INVALID",
            "compatibility",
            f"manifest.engineApi lower bound {low} must be strictly less than upper bound {high} ({engine_api!r}).",
            path="manifest.json",
            json_pointer="/engineApi",
            measured=engine_api,
            limit=f"contains {SUPPORTED_HOST_ENGINE_API_STR}",
        )
        return
    if not (low <= SUPPORTED_HOST_ENGINE_API < high):
        ctx.add_error(
            "ENGINE_API_INCOMPATIBLE",
            "compatibility",
            f"manifest.engineApi {engine_api!r} is incompatible with supported host engine API {SUPPORTED_HOST_ENGINE_API_STR}.",
            path="manifest.json",
            json_pointer="/engineApi",
            measured=engine_api,
            limit=SUPPORTED_HOST_ENGINE_API_STR,
        )


def validate_common(
    container: PackContainer,
    spec_dir: Optional[Path],
    ctx: ValidationContext,
) -> Optional[CommonValidationResult]:
    # 1. Self-attestation & forbidden extension pre-scan across all container files
    for rel, raw in sorted(container.files.items()):
        if _SELF_ATTEST_FILE_RE.search(rel):
            ctx.add_error(
                "TRUST_SELF_ATTESTATION_FORBIDDEN",
                "trust",
                f"Self-attested official evidence or signature file inside pack is forbidden: {rel}",
                path=rel,
            )
        ext = Path(rel).suffix.lower()
        if ext in FORBIDDEN_EXECUTABLE_OR_FONT_EXTENSIONS:
            ctx.add_error(
                "INERT_FORBIDDEN_EXTENSION",
                "inert",
                f"Forbidden executable, script, font, shader, or raw geo file extension: {rel}",
                path=rel,
            )
        nested = detect_nested_archive_magic(raw)
        if nested is not None:
            ctx.add_error(
                "CONTAINER_NESTED_ARCHIVE_FORBIDDEN",
                "inert",
                f"Nested compressed archive ({nested}) detected by magic bytes in {rel}",
                path=rel,
            )

    # 2. Require and parse manifest.json strictly
    if "manifest.json" not in container.files:
        ctx.add_error("MANIFEST_MISSING", "schema", "Root manifest.json is required", path="manifest.json")
        return None

    try:
        manifest = loads_strict(container.files["manifest.json"], source_label="manifest.json")
    except StrictJsonError as exc:
        ctx.add_error(
            exc.rule_id,
            "schema",
            exc.message,
            path="manifest.json",
            json_pointer=exc.json_pointer or None,
        )
        return None

    if not isinstance(manifest, dict):
        ctx.add_error("MANIFEST_NOT_OBJECT", "schema", "manifest.json root must be a JSON object", path="manifest.json")
        return None

    # Early check for explicit self-attestation keys inside manifest before generic unknown-field error
    for self_key in ("officialEvidence", "officialStatus", "officialApproved", "officialSignature", "isOfficial"):
        if self_key in manifest:
            ctx.add_error(
                "TRUST_SELF_ATTESTATION_FORBIDDEN",
                "trust",
                f"Pack manifest cannot self-assert official status via key {self_key!r}",
                path="manifest.json",
                json_pointer=f"/{self_key}",
            )

    # 3. Detect spec series (v0.1 or v0.2) and validate manifest against matching manifest.schema.json
    detected_series = _detect_spec_series(manifest.get("schemaVersion")) or "v0.1"
    manifest_schema = load_schema_validator("manifest.schema.json", spec_dir=spec_dir, spec_series=detected_series)
    for viol in manifest_schema.validate(manifest):
        ctx.add_error(
            viol.rule_id,
            "schema",
            viol.message,
            path="manifest.json",
            json_pointer=viol.json_pointer,
        )

    # Populate pack metadata & attribution snapshot safely (always conforms to validation-report.schema.json)
    pack_type = manifest.get("type")
    safe_pack_type = pack_type if isinstance(pack_type, str) else None
    raw_target_zone = manifest.get("targetZone", "community")
    ctx.pack_meta = {
        "id": manifest.get("id") if isinstance(manifest.get("id"), str) else None,
        "version": manifest.get("version") if isinstance(manifest.get("version"), str) else None,
        "type": safe_pack_type,
        "schemaVersion": manifest.get("schemaVersion") if isinstance(manifest.get("schemaVersion"), str) else None,
        "engineApi": manifest.get("engineApi") if isinstance(manifest.get("engineApi"), str) else None,
        "targetZone": raw_target_zone if isinstance(raw_target_zone, str) else None,
        "license": manifest.get("license") if isinstance(manifest.get("license"), str) else None,
    }
    ctx.attribution = {
        "author": manifest.get("author") if isinstance(manifest.get("author"), dict) else None,
        "contributors": manifest.get("contributors") if isinstance(manifest.get("contributors"), list) else [],
        "homepage": manifest.get("homepage") if isinstance(manifest.get("homepage"), str) else None,
        "repository": manifest.get("repository") if isinstance(manifest.get("repository"), str) else None,
        "contributionNote": manifest.get("contributionNote") if isinstance(manifest.get("contributionNote"), str) else None,
        "license": manifest.get("license") if isinstance(manifest.get("license"), str) else None,
        "rights": manifest.get("rights") if isinstance(manifest.get("rights"), list) else [],
    }

    manifest_series = _check_spec_version(manifest.get("schemaVersion"), "manifest.json", ctx) or detected_series
    _check_engine_api(manifest.get("engineApi"), ctx)

    # Scan manifest strings for forbidden payloads
    _scan_json_for_forbidden_strings(manifest, "manifest.json", ctx, is_manifest=True)

    # 4. Non-blank text checks, structured attribution, and SPDX + LicenseRef rights integrity
    for loc_field in ("name", "description"):
        loc_obj = manifest.get(loc_field)
        if isinstance(loc_obj, dict):
            for lang_key, lang_val in loc_obj.items():
                if isinstance(lang_val, str):
                    _check_non_blank_str(
                        lang_val,
                        "MANIFEST_BLANK_TEXT_FORBIDDEN",
                        "schema",
                        "manifest.json",
                        f"/{loc_field}/{lang_key}",
                        f"manifest.{loc_field}.{lang_key}",
                        ctx,
                    )

    if "contributionNote" in manifest and isinstance(manifest.get("contributionNote"), str):
        _check_non_blank_str(
            manifest["contributionNote"],
            "ATTRIBUTION_BLANK_FIELD_FORBIDDEN",
            "rights",
            "manifest.json",
            "/contributionNote",
            "manifest.contributionNote",
            ctx,
        )

    author = manifest.get("author")
    if isinstance(author, dict):
        author_name = author.get("name")
        if isinstance(author_name, str):
            if not author_name.strip() or _PLACEHOLDER_RE.search(author_name.strip()):
                ctx.add_error(
                    "ATTRIBUTION_INVALID_AUTHOR",
                    "rights",
                    "manifest.author.name must be a concrete non-empty creator name (no blanks or placeholders).",
                    path="manifest.json",
                    json_pointer="/author/name",
                )
        if "role" in author and isinstance(author.get("role"), str):
            _check_non_blank_str(
                author["role"],
                "ATTRIBUTION_BLANK_FIELD_FORBIDDEN",
                "rights",
                "manifest.json",
                "/author/role",
                "manifest.author.role",
                ctx,
            )
    elif "author" in manifest:
        ctx.add_error(
            "ATTRIBUTION_STRUCTURED_AUTHOR_REQUIRED",
            "rights",
            "manifest.author must be a structured object with required 'name'.",
            path="manifest.json",
            json_pointer="/author",
        )

    contributors = manifest.get("contributors")
    if isinstance(contributors, list):
        for idx, contrib in enumerate(contributors):
            if not isinstance(contrib, dict):
                continue
            cname = contrib.get("name")
            if isinstance(cname, str):
                if not cname.strip() or _PLACEHOLDER_RE.search(cname.strip()):
                    ctx.add_error(
                        "ATTRIBUTION_BLANK_FIELD_FORBIDDEN",
                        "rights",
                        f"contributors[{idx}].name must be a concrete non-empty string.",
                        path="manifest.json",
                        json_pointer=f"/contributors/{idx}/name",
                    )
            crole = contrib.get("role")
            if isinstance(crole, str):
                _check_non_blank_str(
                    crole,
                    "ATTRIBUTION_BLANK_FIELD_FORBIDDEN",
                    "rights",
                    "manifest.json",
                    f"/contributors/{idx}/role",
                    f"contributors[{idx}].role",
                    ctx,
                )
            cnote = contrib.get("contributionNote")
            if isinstance(cnote, str):
                _check_non_blank_str(
                    cnote,
                    "ATTRIBUTION_BLANK_FIELD_FORBIDDEN",
                    "rights",
                    "manifest.json",
                    f"/contributors/{idx}/contributionNote",
                    f"contributors[{idx}].contributionNote",
                    ctx,
                )

    top_lic = manifest.get("license")
    top_uses_license_ref = False
    if isinstance(top_lic, str):
        spdx_res = validate_spdx_expression(top_lic)
        if not spdx_res.valid:
            ctx.add_error(
                "RIGHTS_INVALID_SPDX_LICENSE",
                "rights",
                f"manifest.license {top_lic!r}: {spdx_res.reason}",
                path="manifest.json",
                json_pointer="/license",
            )
        else:
            top_uses_license_ref = spdx_res.uses_license_ref

    rights_map: Dict[str, Dict[str, Any]] = {}
    rights_requiring_license_text: List[tuple[int, Dict[str, Any]]] = []
    if isinstance(manifest.get("rights"), list):
        for idx, rec in enumerate(manifest["rights"]):
            if not isinstance(rec, dict):
                continue
            rid = rec.get("id")
            if isinstance(rid, str):
                if rid in rights_map:
                    ctx.add_error(
                        "RIGHTS_DUPLICATE_ID",
                        "rights",
                        f"Duplicate rights id: {rid}",
                        path="manifest.json",
                        json_pointer=f"/rights/{idx}/id",
                    )
                else:
                    rights_map[rid] = rec
            holder = rec.get("holder")
            if isinstance(holder, str) and (not holder.strip() or _PLACEHOLDER_RE.search(holder.strip())):
                ctx.add_error(
                    "RIGHTS_PLACEHOLDER_HOLDER",
                    "rights",
                    f"rights[{idx}].holder cannot be blank or a placeholder.",
                    path="manifest.json",
                    json_pointer=f"/rights/{idx}/holder",
                )
            for opt_str_field in ("modifications", "attributionText", "sourceVersion", "proofRef"):
                if opt_str_field in rec and isinstance(rec.get(opt_str_field), str):
                    _check_non_blank_str(
                        rec[opt_str_field],
                        "RIGHTS_BLANK_FIELD_FORBIDDEN",
                        "rights",
                        "manifest.json",
                        f"/rights/{idx}/{opt_str_field}",
                        f"rights[{idx}].{opt_str_field}",
                        ctx,
                    )
            if rec.get("source") == "adapted":
                mods = rec.get("modifications")
                if not isinstance(mods, str) or not mods.strip():
                    ctx.add_error(
                        "RIGHTS_ADAPTED_MODIFICATIONS_REQUIRED",
                        "rights",
                        f"rights[{idx}] with source='adapted' must describe modifications.",
                        path="manifest.json",
                        json_pointer=f"/rights/{idx}/modifications",
                    )
            lic = rec.get("license")
            if isinstance(lic, str):
                spdx_res = validate_spdx_expression(lic)
                if not spdx_res.valid:
                    ctx.add_error(
                        "RIGHTS_INVALID_SPDX_LICENSE",
                        "rights",
                        f"rights[{idx}].license {lic!r}: {spdx_res.reason}",
                        path="manifest.json",
                        json_pointer=f"/rights/{idx}/license",
                    )
                elif spdx_res.uses_license_ref:
                    rights_requiring_license_text.append((idx, rec))

    # 5. Per-pack-type size limits, entry matching, and capability whitelist (type-safe!)
    if isinstance(safe_pack_type, str) and safe_pack_type in PACK_SIZE_LIMITS_BYTES:
        max_comp, max_uncomp = PACK_SIZE_LIMITS_BYTES[safe_pack_type]
        if safe_pack_type == "skin" and manifest_series == "v0.2":
            raw_files = manifest.get("files")
            has_hero_media = isinstance(raw_files, list) and any(
                isinstance(f, dict) and f.get("mediaType") in SKIN_V2_HERO_MEDIA_TYPES
                for f in raw_files
            )
            if has_hero_media:
                max_comp, max_uncomp = SKIN_V2_WITH_ARTWORK_SIZE_LIMITS
        ctx.metrics["compressedBytes"] = container.compressed_bytes
        ctx.metrics["uncompressedBytes"] = container.uncompressed_bytes
        ctx.metrics["compressedLimitBytes"] = max_comp
        ctx.metrics["uncompressedLimitBytes"] = max_uncomp

        if container.input_format == "zip" and container.compressed_bytes > max_comp:
            ctx.add_error(
                "BUDGET_COMPRESSED_SIZE_EXCEEDED",
                "budget",
                f"{safe_pack_type} pack compressed size exceeds limit",
                unit="bytes",
                measured=container.compressed_bytes,
                limit=max_comp,
            )
        if container.uncompressed_bytes > max_uncomp:
            ctx.add_error(
                "BUDGET_UNCOMPRESSED_SIZE_EXCEEDED",
                "budget",
                f"{safe_pack_type} pack uncompressed size exceeds limit",
                unit="bytes",
                measured=container.uncompressed_bytes,
                limit=max_uncomp,
            )

        expected_entry = TYPE_ENTRY_MAP[safe_pack_type]
        if isinstance(manifest.get("entry"), str) and manifest.get("entry") != expected_entry:
            ctx.add_error(
                "MANIFEST_ENTRY_TYPE_MISMATCH",
                "schema",
                f"Pack type {safe_pack_type!r} requires entry {expected_entry!r}, got {manifest.get('entry')!r}",
                path="manifest.json",
                json_pointer="/entry",
            )

        cap_table = TYPE_CAPABILITIES_WHITELIST_V2 if manifest_series == "v0.2" else TYPE_CAPABILITIES_WHITELIST
        allowed_caps = cap_table[safe_pack_type]
        caps = manifest.get("capabilities")
        if isinstance(caps, list):
            for idx, cap in enumerate(caps):
                if isinstance(cap, str) and cap not in allowed_caps:
                    ctx.add_error(
                        "CAPABILITY_FORBIDDEN_FOR_TYPE",
                        "security",
                        f"Capability {cap!r} is not permitted for pack type {safe_pack_type!r}",
                        path="manifest.json",
                        json_pointer=f"/capabilities/{idx}",
                    )

    # 6. Inventory completeness, byte-exact checksums, mediaType/magic/binary inspection
    declared_files: Dict[str, Dict[str, Any]] = {}
    file_digests: Dict[str, str] = {}
    file_bytes: Dict[str, int] = {}
    file_media_types: Dict[str, str] = {}
    images: Dict[str, ImageInspection] = {}
    glbs: Dict[str, GlbInspection] = {}
    valid_text_files: Set[str] = set()

    if isinstance(manifest.get("files"), list):
        for idx, frec in enumerate(manifest["files"]):
            if not isinstance(frec, dict):
                continue
            fpath = frec.get("path")
            if not isinstance(fpath, str):
                continue
            if fpath == "manifest.json":
                ctx.add_error(
                    "FILES_MANIFEST_SELF_LISTED",
                    "checksums",
                    "manifest.json must not be listed in manifest.files[]",
                    path="manifest.json",
                    json_pointer=f"/files/{idx}/path",
                )
                continue
            if fpath in declared_files:
                ctx.add_error(
                    "FILES_DUPLICATE_ENTRY",
                    "checksums",
                    f"Duplicate file path in manifest.files[]: {fpath}",
                    path=fpath,
                    json_pointer=f"/files/{idx}/path",
                )
                continue
            declared_files[fpath] = frec

            rights_ref = frec.get("rights")
            if isinstance(rights_ref, str):
                if rights_ref not in rights_map:
                    ctx.add_error(
                        "RIGHTS_UNRESOLVED_REFERENCE",
                        "rights",
                        f"File {fpath} references unknown rights id {rights_ref!r}",
                        path=fpath,
                        json_pointer=f"/files/{idx}/rights",
                    )

            if fpath not in container.files:
                ctx.add_error(
                    "FILES_DECLARED_MISSING",
                    "checksums",
                    f"File declared in manifest.files[] is missing from pack: {fpath}",
                    path=fpath,
                    json_pointer=f"/files/{idx}/path",
                )
                continue

            raw = container.files[fpath]
            actual_bytes = len(raw)
            actual_sha = sha256_hex(raw)
            file_digests[fpath] = actual_sha
            file_bytes[fpath] = actual_bytes
            if isinstance(frec.get("mediaType"), str):
                file_media_types[fpath] = frec["mediaType"]

            declared_bytes = frec.get("bytes")
            if _is_int(declared_bytes) and declared_bytes != actual_bytes:
                ctx.add_error(
                    "CHECKSUM_BYTE_SIZE_MISMATCH",
                    "checksums",
                    f"Byte size mismatch for {fpath}: manifest={declared_bytes}, actual={actual_bytes}",
                    path=fpath,
                    json_pointer=f"/files/{idx}/bytes",
                    unit="bytes",
                    measured=actual_bytes,
                    limit=declared_bytes,
                )
            declared_sha = frec.get("sha256")
            if isinstance(declared_sha, str) and declared_sha != actual_sha:
                ctx.add_error(
                    "CHECKSUM_SHA256_MISMATCH",
                    "checksums",
                    f"SHA-256 digest mismatch for {fpath}",
                    path=fpath,
                    json_pointer=f"/files/{idx}/sha256",
                    measured=actual_sha,
                    limit=declared_sha,
                )

            # Extension vs mediaType check (strict isinstance guard)
            media_type = frec.get("mediaType")
            if not isinstance(media_type, str):
                continue

            ext = Path(fpath).suffix.lower()
            allowed_exts = ALLOWED_EXTENSIONS_BY_MEDIA_TYPE.get(media_type)
            if allowed_exts is None or ext not in allowed_exts:
                ctx.add_error(
                    "MEDIA_TYPE_EXTENSION_MISMATCH",
                    "binary",
                    f"File extension {ext!r} does not match declared mediaType {media_type!r}: {fpath}",
                    path=fpath,
                    json_pointer=f"/files/{idx}/mediaType",
                )

            # Executable / script disguise scan across ALL files
            exec_hit = detect_executable_or_script_magic(raw)
            if exec_hit is not None:
                ctx.add_error(
                    "INERT_SCRIPT_OR_EXECUTABLE_DETECTED",
                    "inert",
                    f"Forbidden active/executable content ({exec_hit}) detected in {fpath}",
                    path=fpath,
                )

            # Format-specific magic & binary parsing
            if media_type.startswith("image/"):
                insp = inspect_image_bytes(raw, media_type, fpath, ctx)
                if insp is not None:
                    images[fpath] = insp
            elif media_type == "model/gltf-binary":
                glb = inspect_glb_bytes(raw, fpath, ctx)
                if glb is not None:
                    glbs[fpath] = glb
            elif media_type.startswith("audio/"):
                inspect_audio_bytes(raw, media_type, fpath, ctx)
            elif media_type == "text/plain":
                try:
                    decoded = raw.decode("utf-8", errors="strict")
                    if decoded.strip():
                        valid_text_files.add(fpath)
                except UnicodeDecodeError:
                    ctx.add_error("TEXT_INVALID_UTF8", "binary", f"Non-UTF-8 text file: {fpath}", path=fpath)
            elif media_type == "application/json":
                try:
                    sub_json = loads_strict(raw, source_label=fpath)
                    _scan_json_for_forbidden_strings(sub_json, fpath, ctx, is_manifest=False)
                except StrictJsonError as exc:
                    ctx.add_error(
                        exc.rule_id,
                        "schema",
                        exc.message,
                        path=fpath,
                        json_pointer=exc.json_pointer or None,
                    )

    # Check undeclared files in pack container
    for rel in sorted(container.files.keys()):
        if rel == "manifest.json":
            continue
        if rel not in declared_files:
            ctx.add_error(
                "FILES_UNDECLARED_FILE_FORBIDDEN",
                "checksums",
                f"File present in pack is not declared in manifest.files[]: {rel}",
                path=rel,
            )

    # Check licenseTextPath references & enforce bundled declaration text for LicenseRef-* custom licenses
    valid_license_texts_present = 0
    for idx, rec in enumerate(manifest.get("rights", []) if isinstance(manifest.get("rights"), list) else []):
        if not isinstance(rec, dict):
            continue
        ltp = rec.get("licenseTextPath")
        if isinstance(ltp, str):
            if ltp not in declared_files:
                ctx.add_error(
                    "RIGHTS_LICENSE_TEXT_MISSING",
                    "rights",
                    f"rights[{idx}].licenseTextPath not found in manifest.files[]: {ltp}",
                    path=ltp,
                    json_pointer=f"/rights/{idx}/licenseTextPath",
                )
            elif ltp not in valid_text_files:
                ctx.add_error(
                    "RIGHTS_CUSTOM_LICENSE_TEXT_INVALID",
                    "rights",
                    f"rights[{idx}].licenseTextPath must reference a non-empty UTF-8 text/plain file: {ltp}",
                    path=ltp,
                    json_pointer=f"/rights/{idx}/licenseTextPath",
                )
            else:
                valid_license_texts_present += 1

    for idx, rec in rights_requiring_license_text:
        ltp = rec.get("licenseTextPath")
        if not isinstance(ltp, str) or ltp not in valid_text_files:
            ctx.add_error(
                "RIGHTS_CUSTOM_LICENSE_TEXT_REQUIRED",
                "rights",
                f"rights[{idx}] uses custom LicenseRef-* license {rec.get('license')!r} and must bundle a non-empty text/plain declaration via licenseTextPath.",
                path="manifest.json",
                json_pointer=f"/rights/{idx}/licenseTextPath",
            )

    if top_uses_license_ref and valid_license_texts_present == 0:
        ctx.add_error(
            "RIGHTS_CUSTOM_LICENSE_TEXT_REQUIRED",
            "rights",
            f"manifest.license uses custom LicenseRef-* ({top_lic!r}) and requires at least one rights[].licenseTextPath pointing to a bundled non-empty text/plain license declaration.",
            path="manifest.json",
            json_pointer="/license",
        )

    # 7. Compute canonical packDigest
    pack_digest = compute_pack_digest(manifest, file_digests)
    ctx.pack_digest = pack_digest

    # 8. Load entry JSON descriptor
    entry_path = manifest.get("entry")
    if not isinstance(entry_path, str) or entry_path not in declared_files or entry_path not in container.files:
        ctx.add_error(
            "ENTRY_FILE_MISSING",
            "schema",
            f"Declared entry descriptor is missing from pack or manifest.files[]: {entry_path!r}",
            path=entry_path if isinstance(entry_path, str) else None,
        )
        return None

    try:
        entry_data = loads_strict(container.files[entry_path], source_label=entry_path)
    except StrictJsonError as exc:
        ctx.add_error(
            exc.rule_id,
            "schema",
            exc.message,
            path=entry_path,
            json_pointer=exc.json_pointer or None,
        )
        return None

    if not isinstance(entry_data, dict):
        ctx.add_error("ENTRY_NOT_OBJECT", "schema", f"Entry descriptor {entry_path} must be a JSON object", path=entry_path)
        return None

    entry_series = _check_spec_version(entry_data.get("schemaVersion"), entry_path, ctx)
    if entry_series is not None and entry_series != manifest_series:
        ctx.add_error(
            "SPEC_VERSION_SERIES_MISMATCH",
            "schema",
            f"Entry {entry_path} schemaVersion series ({entry_series}) does not match manifest ({manifest_series})",
            path=entry_path,
            json_pointer="/schemaVersion",
        )

    return CommonValidationResult(
        manifest=manifest,
        entry_data=entry_data,
        pack_digest=pack_digest,
        file_digests=file_digests,
        images=images,
        glbs=glbs,
        spec_series=manifest_series,
        file_bytes=file_bytes,
        file_media_types=file_media_types,
    )
