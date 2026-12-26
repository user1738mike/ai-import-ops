"""Unit tests for cross-document reconciliation and missing-paperwork rules."""

from datetime import date, datetime
from decimal import Decimal

import pytest

from apps.compliance.rules.acd_v1 import (
    ACD_V1_EFFECTIVE_FROM,
    required_document_types,
)
from apps.compliance.rules.base import FindingCode, Severity
from apps.compliance.rules.registry import (
    CURRENT_VERSION,
    DocumentBundle,
    known_versions,
    reconcile,
    rules_for,
)
from apps.documents.schemas import (
    AirwayBill,
    BillOfLading,
    CommercialInvoice,
    CommercialInvoiceLine,
    PackingList,
    PackingListItem,
)
from apps.shipments.schemas import TransportMode

PARTY = {"name": "Acme Traders Ltd", "country": "KE"}


def _line(**overrides):
    data = {
        "line_number": 1,
        "product_name": "Solar charge controller",
        "hs_code": "8537100090",
        "quantity": Decimal("10"),
        "unit": "PCS",
        "unit_price": Decimal("2.5000"),
        "line_total": Decimal("25.00"),
    }
    data.update(overrides)
    return data


def _invoice(**overrides):
    data = {
        "invoice_number": "INV-2026-001",
        "issue_date": date(2026, 8, 1),
        "currency": "USD",
        "incoterm": "FOB",
        "seller": PARTY,
        "buyer": {"name": "Nairobi Retail Ltd", "country": "KE"},
        "lines": [CommercialInvoiceLine(**_line())],
        "subtotal": Decimal("25.00"),
        "freight": Decimal("5.00"),
        "insurance": Decimal("1.00"),
        "other_charges": Decimal("0.00"),
        "total": Decimal("31.00"),
    }
    data.update(overrides)
    return data


def _item(**overrides):
    data = {
        "package_count": 2,
        "net_weight": Decimal("100.000"),
        "gross_weight": Decimal("110.000"),
    }
    data.update(overrides)
    return data


def _full_invoice_with(raw_line):
    full = _invoice()
    full["lines"] = [raw_line]
    return full


def _packing_list(**overrides):
    data = {
        "packing_list_number": "PL-2026-001",
        "referenced_invoice_numbers": ["INV-2026-001"],
        "items": [PackingListItem(**_item())],
        "total_packages": 2,
        "total_net_weight": Decimal("100.000"),
        "total_gross_weight": Decimal("110.000"),
    }
    data.update(overrides)
    return data


def _bill_of_lading(**overrides):
    data = {
        "document_number": "BLDN00123",
        "shipper": PARTY,
        "consignee": {"name": "Nairobi Retail Ltd", "country": "KE"},
        "declared_gross_weight": Decimal("110.000"),
        "declared_package_count": 2,
        "issue_date": date(2026, 8, 2),
        "port_of_loading": "CNSHA",
        "port_of_discharge": "KEMBA",
        "vessel_name": "MV Example",
        "incoterm": "FOB",
        "containers": ["CSQU3054383"],
    }
    data.update(overrides)
    return data


def _airway_bill(**overrides):
    data = {
        "document_number": "02012345678",
        "shipper": PARTY,
        "consignee": {"name": "Nairobi Retail Ltd", "country": "KE"},
        "declared_gross_weight": Decimal("110.000"),
        "declared_package_count": 2,
        "issue_date": date(2026, 8, 2),
        "flight_number": "KQ100",
    }
    data.update(overrides)
    return data


def _shipment(**overrides):
    data = {
        "shipment_reference": "SHP-2026-0001",
        "incoterm": "FOB",
        "transport_mode": "sea",
        "port_of_loading": "CNSHA",
        "port_of_discharge": "KEMBA",
        "shipper": PARTY,
        "consignee": {"name": "Nairobi Retail Ltd", "country": "KE"},
        "declared_value": Decimal("31.00"),
        "declared_currency": "USD",
        "events": [{"milestone": "booked", "occurred_at": datetime(2026, 8, 1, 8, 0)}],
    }
    data.update(overrides)
    return data


def _sea_bundle(**overrides):
    from apps.shipments.schemas import Shipment

    data = {
        "shipment": Shipment(**_shipment()),
        "invoice": CommercialInvoice(**_invoice()),
        "packing_list": PackingList(**_packing_list()),
        "transport_documents": [BillOfLading(**_bill_of_lading())],
    }
    data.update(overrides)
    return data


class TestHappyPaths:
    def test_consistent_sea_bundle_passes(self):
        report = reconcile(DocumentBundle(**_sea_bundle()))
        assert report.ok
        assert report.findings == []

    def test_consistent_air_bundle_passes(self):
        from apps.shipments.schemas import Shipment

        bundle = DocumentBundle(
            shipment=Shipment(**_shipment(transport_mode="air")),
            invoice=CommercialInvoice(**_invoice()),
            packing_list=PackingList(**_packing_list()),
            transport_documents=[AirwayBill(**_airway_bill())],
        )
        assert reconcile(bundle).ok

    def test_invoice_without_packing_reference_is_only_a_warning(self):
        packing = PackingList(**_packing_list(referenced_invoice_numbers=[]))
        bundle = DocumentBundle(**_sea_bundle(packing_list=packing))
        report = reconcile(bundle)
        assert report.ok is True
        assert FindingCode.INVOICE_REFERENCE_MISSING in report.codes()


class TestMissingDocuments:
    def test_sea_bundle_without_bill_of_lading_fails(self):
        bundle = DocumentBundle(**_sea_bundle(transport_documents=[]))
        report = reconcile(bundle)
        assert not report.ok
        assert FindingCode.MISSING_DOCUMENT in report.codes()

    def test_air_bundle_with_bill_of_lading_instead_of_awb_fails(self):
        from apps.shipments.schemas import Shipment

        bundle = DocumentBundle(
            shipment=Shipment(**_shipment(transport_mode="air")),
            invoice=CommercialInvoice(**_invoice()),
            packing_list=PackingList(**_packing_list()),
            transport_documents=[BillOfLading(**_bill_of_lading())],
        )
        report = reconcile(bundle)
        assert FindingCode.MISSING_DOCUMENT in report.codes()

    def test_required_sets_by_mode(self):
        sea = required_document_types(TransportMode.SEA)
        air = required_document_types(TransportMode.AIR)
        road = required_document_types(TransportMode.ROAD)
        assert "bill_of_lading" in {doc.value for doc in sea}
        assert "airway_bill" in {doc.value for doc in air}
        assert {doc.value for doc in road} == {"commercial_invoice", "packing_list"}

    def test_road_bundle_without_any_transport_document_fails(self):
        from apps.shipments.schemas import Shipment

        bundle = DocumentBundle(
            shipment=Shipment(**_shipment(transport_mode="road")),
            invoice=CommercialInvoice(**_invoice()),
            packing_list=PackingList(**_packing_list()),
            transport_documents=[],
        )
        report = reconcile(bundle)
        assert FindingCode.MISSING_TRANSPORT_DOCUMENT in report.codes()
        assert not report.ok


class TestCrossDocumentConflicts:
    def test_declared_value_mismatch_flagged(self):
        from apps.shipments.schemas import Shipment

        bundle = DocumentBundle(
            **_sea_bundle(shipment=Shipment(**_shipment(declared_value=Decimal("30.00"))))
        )
        report = reconcile(bundle)
        assert FindingCode.DECLARED_VALUE_MISMATCH in report.codes()
        assert not report.ok

    def test_declared_value_difference_fails_exact_comparison(self):
        from apps.shipments.schemas import Shipment

        bundle = DocumentBundle(
            **_sea_bundle(shipment=Shipment(**_shipment(declared_value=Decimal("31.04"))))
        )
        report = reconcile(bundle)
        assert FindingCode.DECLARED_VALUE_MISMATCH in report.codes()

    def test_currency_mismatch_flagged(self):
        from apps.shipments.schemas import Shipment

        bundle = DocumentBundle(
            **_sea_bundle(shipment=Shipment(**_shipment(declared_currency="KES")))
        )
        report = reconcile(bundle)
        assert FindingCode.DECLARED_CURRENCY_MISMATCH in report.codes()

    def test_gross_weight_mismatch_flagged(self):
        bill = BillOfLading(**_bill_of_lading(declared_gross_weight=Decimal("115.000")))
        bundle = DocumentBundle(**_sea_bundle(transport_documents=[bill]))
        report = reconcile(bundle)
        assert FindingCode.GROSS_WEIGHT_MISMATCH in report.codes()

    def test_gross_weight_difference_fails_exact_comparison(self):
        bill = BillOfLading(**_bill_of_lading(declared_gross_weight=Decimal("110.004")))
        bundle = DocumentBundle(**_sea_bundle(transport_documents=[bill]))
        report = reconcile(bundle)
        assert FindingCode.GROSS_WEIGHT_MISMATCH in report.codes()

    def test_package_count_mismatch_flagged(self):
        bill = BillOfLading(**_bill_of_lading(declared_package_count=3))
        bundle = DocumentBundle(**_sea_bundle(transport_documents=[bill]))
        report = reconcile(bundle)
        assert FindingCode.PACKAGE_COUNT_MISMATCH in report.codes()

    def test_incoterm_disagreement_flagged(self):
        invoice = CommercialInvoice(**_invoice(incoterm="CIF"))
        bundle = DocumentBundle(**_sea_bundle(invoice=invoice))
        report = reconcile(bundle)
        assert FindingCode.INCOTERM_MISMATCH in report.codes()

    def test_incoterm_agreement_passes(self):
        invoice = CommercialInvoice(**_invoice(incoterm="fob"))
        bundle = DocumentBundle(**_sea_bundle(invoice=invoice))
        assert reconcile(bundle).ok

    def test_invalid_hs_code_flagged_when_validation_bypassed(self):
        raw_line = CommercialInvoiceLine.model_construct(**_line(hs_code="8537100"))
        invoice = CommercialInvoice.model_construct(**_full_invoice_with(raw_line))
        bundle = DocumentBundle(**_sea_bundle(invoice=invoice))
        report = reconcile(bundle)
        assert FindingCode.HS_CODE_INVALID in report.codes()
        assert not report.ok


class TestRuleRegistry:
    def test_current_version_is_acd_v1(self):
        assert CURRENT_VERSION == "acd_v1"
        assert "acd_v1" in known_versions()

    def test_rules_for_unknown_version_raises(self):
        with pytest.raises(ValueError, match="unknown rule version"):
            rules_for("acd_v9")

    def test_rules_for_known_version_returns_rule_objects(self):
        rules = rules_for("acd_v1")
        assert all(hasattr(rule, "check") for rule in rules)
        assert any(rule.name.startswith("acd_v1.") for rule in rules)

    def test_acd_v1_effective_date(self):
        assert ACD_V1_EFFECTIVE_FROM.isoformat() == "2026-08-03"

    def test_reconcile_accepts_explicit_version(self):
        report = reconcile(DocumentBundle(**_sea_bundle()), version="acd_v1")
        assert report.ok


class TestSeverityMetadata:
    def test_severity_metadata_on_findings(self):
        bundle = DocumentBundle(**_sea_bundle(transport_documents=[]))
        report = reconcile(bundle)
        missing = next(f for f in report.findings if f.code is FindingCode.MISSING_DOCUMENT)
        assert missing.severity is Severity.ERROR
        assert missing.documents == ["SHP-2026-0001"]
