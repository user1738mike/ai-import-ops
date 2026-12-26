"""Field definitions for supported document types."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable


@dataclass(frozen=True)
class FieldSchema:
    name: str
    field_type: str
    required: bool


@dataclass(frozen=True)
class DocumentFieldSchema:
    document_key: str
    fields: tuple[FieldSchema, ...]

    @property
    def required_fields(self) -> tuple[str, ...]:
        return tuple(field.name for field in self.fields if field.required)

    @property
    def field_map(self) -> dict[str, dict[str, object]]:
        return {
            field.name: {"type": field.field_type, "required": field.required}
            for field in self.fields
        }


DOCUMENT_SCHEMAS: dict[str, DocumentFieldSchema] = {
    "commercial_invoice": DocumentFieldSchema(
        document_key="commercial_invoice",
        fields=(
            FieldSchema("hs_code", "str", True),
            FieldSchema("product_name", "str", True),
            FieldSchema("quantity", "float", True),
            FieldSchema("unit_price", "float", True),
            FieldSchema("value", "float", True),
            FieldSchema("currency", "str", True),
            FieldSchema("incoterms", "str", False),
            FieldSchema("shipper_name", "str", True),
            FieldSchema("consignee_name", "str", True),
            FieldSchema("weight", "float", True),
            FieldSchema("freight_amount", "float", True),
        ),
    ),
    "export_declaration": DocumentFieldSchema(
        document_key="export_declaration",
        fields=(
            FieldSchema("hs_code", "str", True),
            FieldSchema("product_name", "str", True),
            FieldSchema("quantity", "float", True),
            FieldSchema("weight", "float", True),
            FieldSchema("value", "float", True),
            FieldSchema("currency", "str", True),
        ),
    ),
    "draft_bl": DocumentFieldSchema(
        document_key="draft_bl",
        fields=(
            FieldSchema("hs_code", "str", False),
            FieldSchema("product_name", "str", True),
            FieldSchema("weight", "float", True),
            FieldSchema("weight_unit", "str", True),
            FieldSchema("shipper_name", "str", True),
            FieldSchema("consignee_name", "str", True),
            FieldSchema("container_number", "str", False),
        ),
    ),
    "freight_invoice": DocumentFieldSchema(
        document_key="freight_invoice",
        fields=(
            FieldSchema("freight_amount", "float", True),
            FieldSchema("currency", "str", True),
            FieldSchema("prepaid_or_collect", "str", False),
        ),
    ),
}


def schema_for(document_key: str) -> DocumentFieldSchema:
    try:
        return DOCUMENT_SCHEMAS[document_key]
    except KeyError as exc:
        raise ValueError(f"unknown document type: {document_key!r}") from exc


def validate_rule_schema_alignment(rules: Iterable[object]) -> tuple[str, ...]:
    """Return contradictions where a rule requires a field absent from a document schema."""
    contradictions: list[str] = []
    for rule in rules:
        field_name = getattr(rule, "field_name")
        for document_key in getattr(rule, "required_in"):
            document_schema = DOCUMENT_SCHEMAS.get(document_key)
            if document_schema is None:
                contradictions.append(
                    f"{rule.field_name}: unknown document type {document_key}"
                )
            elif field_name not in document_schema.field_map:
                contradictions.append(
                    f"{field_name}: {document_key} schema does not define this field"
                )
    return tuple(contradictions)
