"""Field definitions for supported document types."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass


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
            FieldSchema("weight_unit", "str", True),
            FieldSchema("freight_amount", "float", True),
        ),
    ),
    "packing_list": DocumentFieldSchema(
        document_key="packing_list",
        fields=(
            FieldSchema("hs_code", "str", False),
            FieldSchema("product_name", "str", True),
            FieldSchema("quantity", "float", True),
            FieldSchema("package_count", "int", False),
            FieldSchema("weight", "float", True),
            FieldSchema("weight_unit", "str", True),
        ),
    ),
    "bill_of_lading": DocumentFieldSchema(
        document_key="bill_of_lading",
        fields=(
            FieldSchema("product_name", "str", True),
            FieldSchema("weight", "float", True),
            FieldSchema("weight_unit", "str", True),
            FieldSchema("container_number", "str", False),
            FieldSchema("shipper_name", "str", True),
            FieldSchema("consignee_name", "str", True),
        ),
    ),
    "airway_bill": DocumentFieldSchema(
        document_key="airway_bill",
        fields=(
            FieldSchema("product_name", "str", True),
            FieldSchema("weight", "float", True),
            FieldSchema("weight_unit", "str", True),
            FieldSchema("shipper_name", "str", True),
            FieldSchema("consignee_name", "str", True),
        ),
    ),
    "export_declaration": DocumentFieldSchema(
        document_key="export_declaration",
        fields=(
            FieldSchema("hs_code", "str", True),
            FieldSchema("product_name", "str", True),
            FieldSchema("quantity", "float", True),
            FieldSchema("weight", "float", True),
            FieldSchema("weight_unit", "str", True),
            FieldSchema("value", "float", True),
            FieldSchema("currency", "str", True),
        ),
    ),
    "certificate_of_origin": DocumentFieldSchema(
        document_key="certificate_of_origin",
        fields=(
            FieldSchema("hs_code", "str", True),
            FieldSchema("product_name", "str", True),
            FieldSchema("origin_country", "str", True),
        ),
    ),
    "insurance_certificate": DocumentFieldSchema(
        document_key="insurance_certificate",
        fields=(
            FieldSchema("insured_value", "float", True),
            FieldSchema("currency", "str", True),
            FieldSchema("product_name", "str", False),
        ),
    ),
    "idf_permit": DocumentFieldSchema(
        document_key="idf_permit",
        fields=(
            FieldSchema("idf_number", "str", True),
            FieldSchema("importer_name", "str", True),
            FieldSchema("hs_code", "str", False),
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
        field_name = rule.field_name
        for document_key in rule.required_in:
            document_schema = DOCUMENT_SCHEMAS.get(document_key)
            if document_schema is None:
                contradictions.append(f"{rule.field_name}: unknown document type {document_key}")
            elif field_name not in document_schema.field_map:
                contradictions.append(
                    f"{field_name}: {document_key} schema does not define this field"
                )
    return tuple(contradictions)
