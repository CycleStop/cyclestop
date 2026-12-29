"""Strict UTF-8 JSON parser rejecting duplicate keys and non-finite numbers."""

from __future__ import annotations

import json
import math
from typing import Any, List, Tuple


class StrictJsonError(ValueError):
    """Raised when JSON violates UTF-8, duplicate-key, or finite-number rules."""

    def __init__(self, rule_id: str, message: str, json_pointer: str = "") -> None:
        super().__init__(message)
        self.rule_id = rule_id
        self.message = message
        self.json_pointer = json_pointer


def _reject_constant(token: str) -> Any:
    raise StrictJsonError(
        "JSON_NON_FINITE_NUMBER",
        f"Non-finite JSON numeric constant is forbidden: {token}",
    )


def _reject_duplicate_keys(pairs: List[Tuple[str, Any]]) -> dict[str, Any]:
    obj: dict[str, Any] = {}
    for key, value in pairs:
        if key in obj:
            raise StrictJsonError(
                "JSON_DUPLICATE_KEY",
                f"Duplicate JSON object key detected: {key!r}",
                json_pointer=f"/{key.replace('~', '~0').replace('/', '~1')}",
            )
        obj[key] = value
    return obj


def _verify_finite_numbers(value: Any, pointer: str = "") -> None:
    if isinstance(value, float):
        if not math.isfinite(value):
            raise StrictJsonError(
                "JSON_NON_FINITE_NUMBER",
                f"Non-finite number at {pointer or '/'}",
                json_pointer=pointer or "/",
            )
    elif isinstance(value, dict):
        for k, v in value.items():
            esc = k.replace("~", "~0").replace("/", "~1")
            _verify_finite_numbers(v, f"{pointer}/{esc}")
    elif isinstance(value, list):
        for idx, item in enumerate(value):
            _verify_finite_numbers(item, f"{pointer}/{idx}")


def loads_strict(raw_bytes: bytes, source_label: str = "") -> Any:
    """Decode strict UTF-8 JSON with duplicate-key and non-finite rejection."""
    if raw_bytes.startswith(b"\xef\xbb\xbf"):
        raise StrictJsonError(
            "JSON_UTF8_BOM_FORBIDDEN",
            f"UTF-8 BOM is forbidden in {source_label or 'JSON file'}",
        )
    try:
        text = raw_bytes.decode("utf-8", errors="strict")
    except UnicodeDecodeError as exc:
        raise StrictJsonError(
            "JSON_INVALID_UTF8",
            f"Invalid UTF-8 encoding in {source_label or 'JSON file'}: {exc}",
        ) from exc

    try:
        parsed = json.loads(
            text,
            object_pairs_hook=_reject_duplicate_keys,
            parse_constant=_reject_constant,
        )
    except StrictJsonError:
        raise
    except json.JSONDecodeError as exc:
        raise StrictJsonError(
            "JSON_SYNTAX_ERROR",
            f"Invalid JSON syntax in {source_label or 'JSON file'} at line {exc.lineno} col {exc.colno}: {exc.msg}",
        ) from exc

    _verify_finite_numbers(parsed)
    return parsed
