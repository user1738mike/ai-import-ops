"""ACD rule set, version 1 (effective 2026-08-03).

Two layers live here: the declarative cross-field rules applied to
extraction dictionaries (RULES_VERSION + ACD_V1_CROSS_FIELD_RULES), and the
bundle rules applied to validated Block 1 schema objects. Comparison
semantics live in the engine, never in prompts.
"""

from __future__ import annotations

import re
from datetime import date

from apps.compliance.rules.base import (
    ComplianceRule,
    CrossFieldRule,
    DocumentBundle,
    FieldRule,
    Finding,
    FindingCode,
    RuleSet,
    Severity,
)
from apps.documents.schemas import (
    HS_CODE_PATTERN,
    INVOICE_TOTAL_TOLERANCE,
    WEIGHT_TOTAL_TOLERANCE,
    BillOfLading,
    DocumentType,
)
from apps.shipments.schemas import TransportMode

RULES_VERSION = "acd_v1"
ACD_V1_EFFECTIVE_FROM = date(2026, 8, 3)

ACD_V1_RULE_SET = RuleSet(
    version=RULES_VERSION,
    effective_from=ACD_V1_EFFECTIVE_FROM,
    rules=(
        FieldRule(
            field_name="hs_code",
            comparison="exact",
            required_in=(
                "commercial_invoice",
                "packing_list",
                "export_declaration",
            ),
            error_template="HS codes must agree exactly across every document "
            "that carries them.",
        ),
        FieldRule(
            field_name="product_name",
            comparison="normalized",
            required_in=(
                "commercial_invoice",
                "packing_list",
                "bill_of_lading",
                "airway_bill",
                "export_declaration",
            ),
            error_template="Product names must agree across every document "
            "that carries them (ignoring case and whitespace).",
        ),
        FieldRule(
            field_name="quantity",
            comparison="numeric_exact",
            required_in=("commercial_invoice", "packing_list", "export_declaration"),
            error_template="Declared quantities must agree exactly across the "
            "invoice, packing list, and export declaration.",
        ),
        FieldRule(
            field_name="value",
            comparison="numeric_exact",
            required_in=("commercial_invoice", "export_declaration"),
            error_template="Declared values must agree across all ACD documents exactly.",
        ),
        FieldRule(
            field_name="currency",
            comparison="exact",
            required_in=(
                "commercial_invoice",
                "freight_invoice",
                "export_declaration",
            ),
            error_template="Currencies must agree exactly across every document "
            "that states one.",
        ),
        FieldRule(
            field_name="weight",
            comparison="numeric_exact",
            required_in=(
                "commercial_invoice",
                "packing_list",
                "bill_of_lading",
                "airway_bill",
                "export_declaration",
            ),
            error_template="Gross weights must agree once normalized to kilograms; "
            "every document must state an explicit weight unit.",
        ),
        FieldRule(
            field_name="freight_amount",
            comparison="numeric_exact",
            required_in=("freight_invoice", "commercial_invoice"),
            error_template="Freight amounts must agree exactly across the freight "
            "invoice and commercial invoice.",
        ),
        FieldRule(
            field_name="shipper_name",
            comparison="normalized",
            required_in=("bill_of_lading", "airway_bill", "commercial_invoice"),
            error_template="Shipper names must agree across the transport document "
            "and commercial invoice.",
        ),
        FieldRule(
            field_name="consignee_name",
            comparison="normalized",
            required_in=("bill_of_lading", "airway_bill", "commercial_invoice"),
            error_template="Consignee names must agree across the transport document "
            "and commercial invoice.",
        ),
    ),
)

# Public rule-set name used by the version registry.
ACD_V1 = ACD_V1_RULE_SET

# Declarative rules over extraction dictionaries. An extractor (LLM or
# deterministic parser) produces one dictionary per document; the engine
# compares each field across the documents that carry it per
# DOCUMENT_FIELD_MAP. HS codes and quantities are zero tolerance by design.
# Compatibility adapter: the frozen RuleSet remains the published source.
ACD_V1_CROSS_FIELD_RULES: list[CrossFieldRule] = [
    rule.to_cross_field_rule() for rule in ACD_V1_RULE_SET.rules
]

# Registry-facing alias.
RULES = ACD_V1_CROSS_FIELD_RULES

# --- Bundle rules over validated schema objects (unchanged behaviour) -----

# Sea and air are the modelled ACD lanes. Road/rail shares the sea document
# set minus the bill of lading: no CMR/Rail-owned schema exists yet, so the
# rules only demand the universal pair plus some transport document.
BASE_DOCUMENTS = frozenset({DocumentType.COMMERCIAL_INVOICE, DocumentType.PACKING_LIST})

REQUIRED_DOCUMENTS: dict[TransportMode, frozenset[DocumentType]] = {
    TransportMode.SEA: BASE_DOCUMENTS | {DocumentType.BILL_OF_LADING},
    TransportMode.AIR: BASE_DOCUMENTS | {DocumentType.AIRWAY_BILL},
    TransportMode.ROAD: BASE_DOCUMENTS,
    TransportMode.RAIL: BASE_DOCUMENTS,
}


def required_document_types(mode: TransportMode) -> frozenset[DocumentType]:
    return REQUIRED_DOCUMENTS[mode]


class AcdV1Rule(ComplianceRule):
    effective_from = ACD_V1_EFFECTIVE_FROM


class MissingDocumentsRule(AcdV1Rule):
    name = "acd_v1.missing_documents"

    def check(self, bundle: DocumentBundle) -> list[Finding]:
        present: set[DocumentType] = set()
        if bundle.invoice is not None:
            present.add(DocumentType.COMMERCIAL_INVOICE)
        if bundle.packing_list is not None:
            present.add(DocumentType.PACKING_LIST)
        for document in bundle.transport_documents:
            present.add(document.document_type)

        missing = sorted(required_document_types(bundle.shipment.transport_mode) - present)
        if not missing:
            return []
        return [
            Finding(
                code=FindingCode.MISSING_DOCUMENT,
                severity=Severity.ERROR,
                message="missing mandatory documents: "
                + ", ".join(document.value for document in missing),
                documents=[bundle.shipment.shipment_reference],
            )
        ]


class TransportDocumentPresenceRule(AcdV1Rule):
    name = "acd_v1.transport_document_presence"

    def check(self, bundle: DocumentBundle) -> list[Finding]:
        mode_requires_transport_doc = bundle.shipment.transport_mode in {
            TransportMode.ROAD,
            TransportMode.RAIL,
        }
        if mode_requires_transport_doc and not bundle.transport_documents:
            return [
                Finding(
                    code=FindingCode.MISSING_TRANSPORT_DOCUMENT,
                    severity=Severity.ERROR,
                    message=(
                        "no transport document in the bundle for transport mode "
                        f"{bundle.shipment.transport_mode.value}"
                    ),
                    documents=[bundle.shipment.shipment_reference],
                )
            ]
        return []


class DeclaredValueRule(AcdV1Rule):
    name = "acd_v1.declared_value"

    def check(self, bundle: DocumentBundle) -> list[Finding]:
        shipment = bundle.shipment
        invoice = bundle.invoice
        if invoice is None or shipment.declared_value is None:
            return []
        findings: list[Finding] = []
        refs = [shipment.shipment_reference, invoice.invoice_number]
        if shipment.declared_currency is not None and (
            shipment.declared_currency != invoice.currency
        ):
            findings.append(
                Finding(
                    code=FindingCode.DECLARED_CURRENCY_MISMATCH,
                    severity=Severity.ERROR,
                    message=(
                        f"shipment currency {shipment.declared_currency} does not "
                        f"match invoice currency {invoice.currency}"
                    ),
                    documents=refs,
                )
            )
        if shipment.declared_value != invoice.total:
            findings.append(
                Finding(
                    code=FindingCode.DECLARED_VALUE_MISMATCH,
                    severity=Severity.ERROR,
                    message=(
                        f"declared value {shipment.declared_value} does not match "
                        f"invoice total {invoice.total} exactly"
                    ),
                    documents=refs,
                )
            )
        return findings


class WeightAndPackageRule(AcdV1Rule):
    name = "acd_v1.weight_and_package_counts"

    def check(self, bundle: DocumentBundle) -> list[Finding]:
        packing = bundle.packing_list
        if packing is None or not bundle.transport_documents:
            return []
        findings: list[Finding] = []
        for document in bundle.transport_documents:
            refs = [packing.packing_list_number, document.document_number]
            if packing.total_gross_weight != document.declared_gross_weight:
                findings.append(
                    Finding(
                        code=FindingCode.GROSS_WEIGHT_MISMATCH,
                        severity=Severity.ERROR,
                        message=(
                            f"gross weight {packing.total_gross_weight} on the "
                            f"packing list does not match declared gross weight "
                            f"{document.declared_gross_weight} on "
                            f"{document.document_number} exactly"
                        ),
                        documents=refs,
                    )
                )
            if packing.total_packages != document.declared_package_count:
                findings.append(
                    Finding(
                        code=FindingCode.PACKAGE_COUNT_MISMATCH,
                        severity=Severity.ERROR,
                        message=(
                            f"package count {packing.total_packages} on the packing "
                            f"list does not match declared package count "
                            f"{document.declared_package_count} on "
                            f"{document.document_number}"
                        ),
                        documents=refs,
                    )
                )
        return findings


class IncotermRule(AcdV1Rule):
    name = "acd_v1.incoterm_agreement"

    def check(self, bundle: DocumentBundle) -> list[Finding]:
        present: list[str] = [bundle.shipment.incoterm]
        if bundle.invoice is not None and bundle.invoice.incoterm is not None:
            present.append(bundle.invoice.incoterm)
        for document in bundle.transport_documents:
            if isinstance(document, BillOfLading) and document.incoterm is not None:
                present.append(document.incoterm)
        distinct = {value.upper() for value in present}
        if len(distinct) > 1:
            return [
                Finding(
                    code=FindingCode.INCOTERM_MISMATCH,
                    severity=Severity.ERROR,
                    message="incoterms disagree across documents: " + ", ".join(sorted(distinct)),
                    documents=[bundle.shipment.shipment_reference],
                )
            ]
        return []


class HsCodeRule(AcdV1Rule):
    name = "acd_v1.hs_code_format"

    def check(self, bundle: DocumentBundle) -> list[Finding]:
        invoice = bundle.invoice
        if invoice is None:
            return []
        findings: list[Finding] = []
        for line in invoice.lines:
            if not re.match(HS_CODE_PATTERN, line.hs_code):
                findings.append(
                    Finding(
                        code=FindingCode.HS_CODE_INVALID,
                        severity=Severity.ERROR,
                        message=(
                            f"invoice line {line.line_number} carries a non-ACD HS "
                            f"code: {line.hs_code!r}"
                        ),
                        documents=[invoice.invoice_number],
                    )
                )
        return findings


class InvoiceReferenceRule(AcdV1Rule):
    name = "acd_v1.invoice_reference"

    def check(self, bundle: DocumentBundle) -> list[Finding]:
        invoice = bundle.invoice
        packing = bundle.packing_list
        if invoice is None or packing is None:
            return []
        if invoice.invoice_number not in packing.referenced_invoice_numbers:
            return [
                Finding(
                    code=FindingCode.INVOICE_REFERENCE_MISSING,
                    severity=Severity.WARNING,
                    message=(
                        f"packing list {packing.packing_list_number} does not "
                        f"reference invoice {invoice.invoice_number}"
                    ),
                    documents=[packing.packing_list_number, invoice.invoice_number],
                )
            ]
        return []


ACD_V1_RULES: tuple[ComplianceRule, ...] = (
    MissingDocumentsRule(),
    TransportDocumentPresenceRule(),
    DeclaredValueRule(),
    WeightAndPackageRule(),
    IncotermRule(),
    HsCodeRule(),
    InvoiceReferenceRule(),
)

ACD_V1_TOTAL_TOLERANCE = INVOICE_TOTAL_TOLERANCE
ACD_V1_WEIGHT_TOLERANCE = WEIGHT_TOTAL_TOLERANCE
ACD_V1_HS_PATTERN = HS_CODE_PATTERN
ACD_V1_TRANSPORT_MODES = tuple(mode.value for mode in TransportMode)
