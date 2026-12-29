"""Tests for Draft 2020-12 JSON Schema engine and all five independent schemas."""

from __future__ import annotations

import unittest
from pathlib import Path

from packctl.json_strict import loads_strict
from packctl.schema_engine import SchemaValidator, resolve_spec_dir


class TestSchemaEngine(unittest.TestCase):
    def setUp(self) -> None:
        self.spec_dir = resolve_spec_dir()

    def test_all_spec_and_contract_schemas_load_strictly(self) -> None:
        required_schemas = [
            "manifest.schema.json",
            "scene.schema.json",
            "rider.schema.json",
            "skin.schema.json",
            "hud.schema.json",
            "contracts/official-evidence.schema.json",
            "contracts/trust-ledger.schema.json",
            "contracts/validation-report.schema.json",
        ]
        for rel in required_schemas:
            path = self.spec_dir / rel
            self.assertTrue(path.is_file(), f"Missing schema file: {rel}")
            doc = loads_strict(path.read_bytes(), source_label=rel)
            self.assertEqual(doc.get("$schema"), "https://json-schema.org/draft/2020-12/schema")
            self.assertIn("$id", doc)
            self.assertEqual(doc.get("additionalProperties"), False)

    def test_bool_not_accepted_as_integer_or_number(self) -> None:
        validator = SchemaValidator(
            {
                "type": "object",
                "additionalProperties": False,
                "required": ["count", "ratio"],
                "properties": {
                    "count": {"type": "integer"},
                    "ratio": {"type": "number"},
                },
            }
        )
        viols = validator.validate({"count": True, "ratio": False})
        self.assertEqual(len(viols), 2)
        self.assertTrue(all(v.rule_id == "SCHEMA_TYPE_MISMATCH" for v in viols))

    def test_unknown_field_and_unique_items(self) -> None:
        validator = SchemaValidator(
            {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "tags": {"type": "array", "uniqueItems": True, "items": {"type": "string"}}
                },
            }
        )
        viols = validator.validate({"tags": ["a", "a"], "extra": 1})
        rule_ids = {v.rule_id for v in viols}
        self.assertIn("SCHEMA_UNIQUE_ITEMS", rule_ids)
        self.assertIn("SCHEMA_UNKNOWN_FIELD", rule_ids)


if __name__ == "__main__":
    unittest.main()
