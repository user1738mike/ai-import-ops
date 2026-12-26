"""Single source of truth for the canonical document taxonomy.

The same nine document types drive the Django model choices, the upload and
ingestion API, the extraction field schemas, the frontend selectors, and the
compliance rule sets. Code that needs a document type must import it from here
instead of repeating string literals, so the layers cannot drift apart again.
"""

from __future__ import annotations

# Order matters: it is the presentation order in selectors and the tie-break
# order when the engine attributes a mismatch to "the odd document out".
CANONICAL_DOCUMENT_TYPES: tuple[str, ...] = (
    "commercial_invoice",
    "packing_list",
    "bill_of_lading",
    "airway_bill",
    "export_declaration",
    "certificate_of_origin",
    "insurance_certificate",
    "idf_permit",
    "freight_invoice",
)

DOCUMENT_TYPE_LABELS: dict[str, str] = {
    "commercial_invoice": "Commercial invoice",
    "packing_list": "Packing list",
    "bill_of_lading": "Bill of lading",
    "airway_bill": "Airway bill",
    "export_declaration": "Export declaration",
    "certificate_of_origin": "Certificate of origin",
    "insurance_certificate": "Insurance certificate",
    "idf_permit": "IDF / permit",
    "freight_invoice": "Freight invoice",
}

# Legacy spellings accepted at the ingestion and engine boundaries. Each
# legacy key maps to exactly one canonical type; no two documents are ever
# merged into one another (a packing list is not an export declaration).
LEGACY_DOCUMENT_ALIASES: dict[str, str] = {
    "invoice": "commercial_invoice",
    "draft_bl": "bill_of_lading",
    "awb": "airway_bill",
    "air_waybill": "airway_bill",
    "coo": "certificate_of_origin",
    "insurance": "insurance_certificate",
}

# Documents whose declared gross weight is reconciled across the packet.
# Every one of them must state an explicit unit before comparison.
WEIGHT_BEARING_DOCUMENT_TYPES: tuple[str, ...] = (
    "commercial_invoice",
    "packing_list",
    "bill_of_lading",
    "airway_bill",
    "export_declaration",
)


# A sea shipment carries a bill of lading, an air shipment an airway bill.
# They are distinct document types that satisfy the same rule slot.
TRANSPORT_DOCUMENT_FAMILY: frozenset[str] = frozenset({"bill_of_lading", "airway_bill"})
TRANSPORT_DOCUMENT_BY_MODE: dict[str, str] = {
    "sea": "bill_of_lading",
    "air": "airway_bill",
}


def transport_document_for_mode(transport_mode: str | None) -> str | None:
    """The transport document a shipment of this mode is expected to carry."""
    if not transport_mode:
        return None
    return TRANSPORT_DOCUMENT_BY_MODE.get(str(transport_mode).strip().lower())


def family_is_satisfied(document_type: str, present: set[str]) -> bool:
    """True when a document type, or a member of its family, is present.

    Used so a rule that names both the bill of lading and the airway bill does
    not demand both: either transport document satisfies the slot.
    """
    if document_type in present:
        return True
    if document_type in TRANSPORT_DOCUMENT_FAMILY:
        return bool(TRANSPORT_DOCUMENT_FAMILY & present)
    return False


def resolve_required_documents(
    required: list[str],
    present: set[str],
    transport_mode: str | None = None,
) -> list[str]:
    """Collapse a required-document list to the types this shipment must carry.

    Transport documents collapse to the one actually present, or to the mode's
    expected type when none is uploaded yet.
    """
    resolved: list[str] = []
    for document_type in required:
        if document_type in TRANSPORT_DOCUMENT_FAMILY:
            uploaded = TRANSPORT_DOCUMENT_FAMILY & present
            if uploaded:
                for member in CANONICAL_DOCUMENT_TYPES:
                    if member in uploaded and member not in resolved:
                        resolved.append(member)
                continue
            expected = transport_document_for_mode(transport_mode) or "bill_of_lading"
            if expected not in resolved:
                resolved.append(expected)
            continue
        if document_type not in resolved:
            resolved.append(document_type)
    return resolved


def canonical_document_type(value: str) -> str:
    """Resolve a legacy or canonical spelling to its canonical document type."""
    key = str(value).strip().lower()
    key = LEGACY_DOCUMENT_ALIASES.get(key, key)
    if key not in CANONICAL_DOCUMENT_TYPES:
        raise ValueError(f"unknown document type: {value!r}")
    return key


def document_type_label(value: str) -> str:
    """Human label for a canonical or legacy document type."""
    try:
        return DOCUMENT_TYPE_LABELS[canonical_document_type(value)]
    except ValueError:
        return str(value)
