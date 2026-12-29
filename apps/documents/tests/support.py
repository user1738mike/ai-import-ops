"""Helpers that build persisted documents and extraction runs for API tests.

The fixtures in ``fixtures/`` cover extraction; these helpers cover the layer
above it, where a shipment already has documents with extracted values and the
checker has something to reconcile.
"""

from __future__ import annotations

from apps.documents.models import Document, ExtractionRun

# A complete ACD packet: every rule finds its field on every carrier, so the
# only findings are the ones a test deliberately introduces.
BUNDLE_FIELDS: dict[str, dict[str, object]] = {
    "commercial_invoice": {
        "hs_code": "8471500000",
        "product_name": "Laptops",
        "quantity": "10",
        "value": "100.00",
        "currency": "USD",
        "weight": "100",
        "weight_unit": "KG",
        "freight_amount": "250.00",
        "shipper_name": "Shenzhen Exports Ltd",
        "consignee_name": "Nairobi Retail Ltd",
    },
    "packing_list": {
        "hs_code": "8471500000",
        "product_name": "Laptops",
        "quantity": "10",
        "weight": "100",
        "weight_unit": "KG",
    },
    "export_declaration": {
        "hs_code": "8471500000",
        "product_name": "Laptops",
        "quantity": "10",
        "value": "100.00",
        "currency": "USD",
        "weight": "100",
        "weight_unit": "KG",
    },
    "bill_of_lading": {
        "product_name": "Laptops",
        "weight": "100",
        "weight_unit": "KG",
        "shipper_name": "Shenzhen Exports Ltd",
        "consignee_name": "Nairobi Retail Ltd",
    },
    "freight_invoice": {
        "freight_amount": "250.00",
        "currency": "USD",
    },
}


def field(value: object, page: int = 1) -> dict[str, object]:
    """One extracted field with the provenance the pipeline requires."""
    return {
        "value": value,
        "confidence": 1.0,
        "page_number": page,
        "source_snippet": f"line: {value}",
    }


def create_document(
    shipment,
    document_type: str,
    values: dict[str, object],
    *,
    extractor_used: str = "fallback",
) -> Document:
    """Persist one document and its extraction snapshot."""
    document = Document.objects.create(
        shipment=shipment,
        document_type=document_type,
        file=f"documents/tests/{document_type}.pdf",
        original_filename=f"{document_type}.pdf",
        file_hash="0" * 64,
    )
    ExtractionRun.objects.create(
        document=document,
        extractor_used=extractor_used,
        fields={name: field(value) for name, value in values.items()},
    )
    return document


def build_bundle(
    shipment,
    overrides: dict[str, dict[str, object]] | None = None,
) -> dict[str, Document]:
    """Create the five-document ACD packet, with per-document overrides."""
    overrides = overrides or {}
    documents: dict[str, Document] = {}
    # An override may introduce a document type the default packet does not carry
    # (an IDF/permit, for instance), so the override keys are walked too.
    document_types = list(BUNDLE_FIELDS) + [key for key in overrides if key not in BUNDLE_FIELDS]
    for document_type in document_types:
        defaults = BUNDLE_FIELDS.get(document_type, {})
        if document_type in overrides and overrides[document_type] is None:
            # Explicitly omit this document from the packet.
            continue
        values = {**defaults, **overrides.get(document_type, {})}
        values = {name: value for name, value in values.items() if value is not None}
        documents[document_type] = create_document(shipment, document_type, values)
    return documents
