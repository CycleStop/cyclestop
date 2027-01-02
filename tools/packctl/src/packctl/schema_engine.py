"""Self-contained JSON Schema Draft 2020-12 validator engine (stdlib only)."""

from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional

from .json_strict import loads_strict


@dataclass(frozen=True)
class SchemaViolation:
    rule_id: str
    json_pointer: str
    message: str


def _escape_ptr(segment: str) -> str:
    return segment.replace("~", "~0").replace("/", "~1")


def _join_ptr(base: str, segment: Any) -> str:
    part = _escape_ptr(str(segment))
    return f"{base}/{part}" if base else f"/{part}"


def _json_equal(a: Any, b: Any) -> bool:
    if type(a) is bool or type(b) is bool:
        return type(a) is type(b) and a == b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return a == b
    if type(a) is not type(b):
        return False
    if isinstance(a, list):
        return len(a) == len(b) and all(_json_equal(x, y) for x, y in zip(a, b))
    if isinstance(a, dict):
        if a.keys() != b.keys():
            return False
        return all(_json_equal(a[k], b[k]) for k in a)
    return a == b


def _check_type(value: Any, expected: str) -> bool:
    if expected == "object":
        return isinstance(value, dict)
    if expected == "array":
        return isinstance(value, list)
    if expected == "string":
        return isinstance(value, str)
    if expected == "boolean":
        return isinstance(value, bool)
    if expected == "null":
        return value is None
    if expected == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if expected == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))
    return False


def _resolve_ref(root_schema: Dict[str, Any], ref: str) -> Dict[str, Any]:
    if not ref.startswith("#/"):
        raise ValueError(f"Unsupported external or relative $ref: {ref}")
    target: Any = root_schema
    for raw_part in ref[2:].split("/"):
        part = raw_part.replace("~1", "/").replace("~0", "~")
        if not isinstance(target, dict) or part not in target:
            raise ValueError(f"Unresolvable $ref: {ref}")
        target = target[part]
    if not isinstance(target, dict):
        raise ValueError(f"$ref target is not a schema object: {ref}")
    return target


class SchemaValidator:
    """Validates JSON instances against a JSON Schema Draft 2020-12 document."""

    def __init__(self, schema: Dict[str, Any]) -> None:
        self.root_schema = schema

    @classmethod
    def from_file(cls, path: Path) -> "SchemaValidator":
        schema = loads_strict(path.read_bytes(), source_label=str(path))
        if not isinstance(schema, dict):
            raise ValueError(f"Schema root must be an object: {path}")
        return cls(schema)

    def validate(self, instance: Any) -> List[SchemaViolation]:
        violations: List[SchemaViolation] = []
        self._validate_node(instance, self.root_schema, "", violations)
        return violations

    def _validate_node(
        self,
        instance: Any,
        schema: Dict[str, Any],
        pointer: str,
        out: List[SchemaViolation],
    ) -> None:
        if "$ref" in schema:
            target = _resolve_ref(self.root_schema, schema["$ref"])
            self._validate_node(instance, target, pointer, out)

        if "type" in schema:
            expected_types = schema["type"] if isinstance(schema["type"], list) else [schema["type"]]
            if not any(_check_type(instance, t) for t in expected_types):
                out.append(
                    SchemaViolation(
                        rule_id="SCHEMA_TYPE_MISMATCH",
                        json_pointer=pointer or "/",
                        message=f"Expected type {expected_types}, got {type(instance).__name__}",
                    )
                )
                return

        if "const" in schema:
            if not _json_equal(instance, schema["const"]):
                out.append(
                    SchemaViolation(
                        rule_id="SCHEMA_CONST_MISMATCH",
                        json_pointer=pointer or "/",
                        message=f"Value {instance!r} must equal const {schema['const']!r}",
                    )
                )

        if "enum" in schema:
            if not any(_json_equal(instance, item) for item in schema["enum"]):
                out.append(
                    SchemaViolation(
                        rule_id="SCHEMA_ENUM_MISMATCH",
                        json_pointer=pointer or "/",
                        message=f"Value {instance!r} is not in allowed enum {schema['enum']!r}",
                    )
                )

        if isinstance(instance, str):
            if "minLength" in schema and len(instance) < schema["minLength"]:
                out.append(
                    SchemaViolation(
                        rule_id="SCHEMA_MIN_LENGTH",
                        json_pointer=pointer or "/",
                        message=f"String length {len(instance)} < minLength {schema['minLength']}",
                    )
                )
            if "maxLength" in schema and len(instance) > schema["maxLength"]:
                out.append(
                    SchemaViolation(
                        rule_id="SCHEMA_MAX_LENGTH",
                        json_pointer=pointer or "/",
                        message=f"String length {len(instance)} > maxLength {schema['maxLength']}",
                    )
                )
            if "pattern" in schema:
                if re.search(schema["pattern"], instance) is None:
                    out.append(
                        SchemaViolation(
                            rule_id="SCHEMA_PATTERN_MISMATCH",
                            json_pointer=pointer or "/",
                            message=f"String {instance!r} does not match pattern {schema['pattern']!r}",
                        )
                    )

        if isinstance(instance, (int, float)) and not isinstance(instance, bool):
            if "minimum" in schema and instance < schema["minimum"]:
                out.append(
                    SchemaViolation(
                        rule_id="SCHEMA_MINIMUM",
                        json_pointer=pointer or "/",
                        message=f"Value {instance} < minimum {schema['minimum']}",
                    )
                )
            if "maximum" in schema and instance > schema["maximum"]:
                out.append(
                    SchemaViolation(
                        rule_id="SCHEMA_MAXIMUM",
                        json_pointer=pointer or "/",
                        message=f"Value {instance} > maximum {schema['maximum']}",
                    )
                )
            if "exclusiveMinimum" in schema and instance <= schema["exclusiveMinimum"]:
                out.append(
                    SchemaViolation(
                        rule_id="SCHEMA_EXCLUSIVE_MINIMUM",
                        json_pointer=pointer or "/",
                        message=f"Value {instance} <= exclusiveMinimum {schema['exclusiveMinimum']}",
                    )
                )
            if "exclusiveMaximum" in schema and instance >= schema["exclusiveMaximum"]:
                out.append(
                    SchemaViolation(
                        rule_id="SCHEMA_EXCLUSIVE_MAXIMUM",
                        json_pointer=pointer or "/",
                        message=f"Value {instance} >= exclusiveMaximum {schema['exclusiveMaximum']}",
                    )
                )
            if "multipleOf" in schema:
                step = schema["multipleOf"]
                rem = abs(instance / step - round(instance / step))
                if rem > 1e-9:
                    out.append(
                        SchemaViolation(
                            rule_id="SCHEMA_MULTIPLE_OF",
                            json_pointer=pointer or "/",
                            message=f"Value {instance} is not a multiple of {step}",
                        )
                    )

        if isinstance(instance, list):
            if "minItems" in schema and len(instance) < schema["minItems"]:
                out.append(
                    SchemaViolation(
                        rule_id="SCHEMA_MIN_ITEMS",
                        json_pointer=pointer or "/",
                        message=f"Array length {len(instance)} < minItems {schema['minItems']}",
                    )
                )
            if "maxItems" in schema and len(instance) > schema["maxItems"]:
                out.append(
                    SchemaViolation(
                        rule_id="SCHEMA_MAX_ITEMS",
                        json_pointer=pointer or "/",
                        message=f"Array length {len(instance)} > maxItems {schema['maxItems']}",
                    )
                )
            if schema.get("uniqueItems") is True:
                seen: List[Any] = []
                for idx, item in enumerate(instance):
                    if any(_json_equal(item, prev) for prev in seen):
                        out.append(
                            SchemaViolation(
                                rule_id="SCHEMA_UNIQUE_ITEMS",
                                json_pointer=_join_ptr(pointer, idx),
                                message=f"Duplicate array item: {item!r}",
                            )
                        )
                    else:
                        seen.append(item)
            if "items" in schema and isinstance(schema["items"], dict):
                item_schema = schema["items"]
                for idx, item in enumerate(instance):
                    self._validate_node(item, item_schema, _join_ptr(pointer, idx), out)

        if isinstance(instance, dict):
            if "minProperties" in schema and len(instance) < schema["minProperties"]:
                out.append(
                    SchemaViolation(
                        rule_id="SCHEMA_MIN_PROPERTIES",
                        json_pointer=pointer or "/",
                        message=f"Object has {len(instance)} properties < minProperties {schema['minProperties']}",
                    )
                )
            if "maxProperties" in schema and len(instance) > schema["maxProperties"]:
                out.append(
                    SchemaViolation(
                        rule_id="SCHEMA_MAX_PROPERTIES",
                        json_pointer=pointer or "/",
                        message=f"Object has {len(instance)} properties > maxProperties {schema['maxProperties']}",
                    )
                )
            for req in schema.get("required", []):
                if req not in instance:
                    out.append(
                        SchemaViolation(
                            rule_id="SCHEMA_REQUIRED_FIELD_MISSING",
                            json_pointer=_join_ptr(pointer, req),
                            message=f"Required property missing: {req}",
                        )
                    )

            props = schema.get("properties", {})
            pattern_props = schema.get("patternProperties", {})
            additional = schema.get("additionalProperties", True)

            for key, val in instance.items():
                key_ptr = _join_ptr(pointer, key)
                matched = False
                if key in props:
                    matched = True
                    self._validate_node(val, props[key], key_ptr, out)
                for pat, pat_schema in pattern_props.items():
                    if re.search(pat, key) is not None:
                        matched = True
                        self._validate_node(val, pat_schema, key_ptr, out)
                if not matched:
                    if additional is False:
                        out.append(
                            SchemaViolation(
                                rule_id="SCHEMA_UNKNOWN_FIELD",
                                json_pointer=key_ptr,
                                message=f"Unknown property is forbidden: {key}",
                            )
                        )
                    elif isinstance(additional, dict):
                        self._validate_node(val, additional, key_ptr, out)

        if "allOf" in schema:
            for sub in schema["allOf"]:
                self._validate_node(instance, sub, pointer, out)

        if "anyOf" in schema:
            passed = False
            for sub in schema["anyOf"]:
                sub_errors: List[SchemaViolation] = []
                self._validate_node(instance, sub, pointer, sub_errors)
                if not sub_errors:
                    passed = True
                    break
            if not passed:
                out.append(
                    SchemaViolation(
                        rule_id="SCHEMA_ANY_OF_FAILED",
                        json_pointer=pointer or "/",
                        message="Value failed all branches of anyOf",
                    )
                )

        if "oneOf" in schema:
            match_count = 0
            for sub in schema["oneOf"]:
                sub_errors = []
                self._validate_node(instance, sub, pointer, sub_errors)
                if not sub_errors:
                    match_count += 1
            if match_count != 1:
                out.append(
                    SchemaViolation(
                        rule_id="SCHEMA_ONE_OF_FAILED",
                        json_pointer=pointer or "/",
                        message=f"Value matched {match_count} branches of oneOf (expected exactly 1)",
                    )
                )

        if "not" in schema:
            sub_errors = []
            self._validate_node(instance, schema["not"], pointer, sub_errors)
            if not sub_errors:
                out.append(
                    SchemaViolation(
                        rule_id="SCHEMA_NOT_FAILED",
                        json_pointer=pointer or "/",
                        message="Value unexpectedly matched forbidden 'not' schema",
                    )
                )

        if "if" in schema:
            cond_errors: List[SchemaViolation] = []
            self._validate_node(instance, schema["if"], pointer, cond_errors)
            if not cond_errors and "then" in schema:
                self._validate_node(instance, schema["then"], pointer, out)
            elif cond_errors and "else" in schema:
                self._validate_node(instance, schema["else"], pointer, out)


def resolve_spec_dir(override: Optional[Path] = None, spec_series: str = "v0.1") -> Path:
    """Locate spec/asset-packs/<spec_series> either from explicit flag, repo tree, or wheel bundle."""
    if override is not None:
        resolved = override.resolve()
        if spec_series != "v0.1" and resolved.name == "v0.1":
            sibling = resolved.parent / spec_series
            if sibling.is_dir():
                return sibling
        return resolved

    here = Path(__file__).resolve()
    # Repo tree: tools/packctl/src/packctl/schema_engine.py -> repo root is parents[4]
    if len(here.parents) >= 5:
        repo_spec = here.parents[4] / "spec" / "asset-packs" / spec_series
        if (repo_spec / "manifest.schema.json").is_file():
            return repo_spec

    bundled = here.parent / ("_bundled_schemas" if spec_series == "v0.1" else f"_bundled_schemas_{spec_series}")
    if (bundled / "manifest.schema.json").is_file():
        return bundled

    raise FileNotFoundError(
        f"Unable to locate spec/asset-packs/{spec_series}/*.schema.json; pass --spec-dir explicitly."
    )


def load_schema_validator(
    name: str,
    spec_dir: Optional[Path] = None,
    spec_series: str = "v0.1",
) -> SchemaValidator:
    base = resolve_spec_dir(spec_dir, spec_series=spec_series)
    schema_path = base / name
    if not schema_path.is_file() and spec_series != "v0.1":
        # Shared contracts & scene/rider schemas fall back to v0.1 when unchanged in v0.2
        fallback_base = resolve_spec_dir(spec_dir, spec_series="v0.1")
        fallback_path = fallback_base / name
        if fallback_path.is_file():
            schema_path = fallback_path
    if not schema_path.is_file():
        raise FileNotFoundError(f"Schema file not found: {schema_path}")
    return SchemaValidator.from_file(schema_path)
