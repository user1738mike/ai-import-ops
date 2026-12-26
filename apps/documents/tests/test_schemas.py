"""Unit tests for document schemas: parsing, Decimal precision, validation."""

from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from pydantic import ValidationError

from apps.documents.schemas import (
    AirwayBill,
    BillOfLading,
    BoundingBox,
    CommercialInvoice,
    CommercialInvoiceLine,
    PackingList,
    PackingListItem,
    ShipmentDocument,
    ShipmentDocumentField,
    SourceCitation,
    VerificationStatus,
    container_check_digit,
    validate_container_number,
)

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
        "marks_and_numbers": "1-20",
        "package_count": 2,
        "net_weight": Decimal("100.000"),
        "gross_weight": Decimal("110.000"),
        "dimensions": {
            "length": Decimal("100.000"),
            "width": Decimal("50.000"),
            "height": Decimal("40.000"),
        },
        "cbm": Decimal("0.200"),
    }
    data.update(overrides)
    return data


def _packing_list(**overrides):
    data = {
        "packing_list_number": "PL-2026-001",
        "referenced_invoice_numbers": ["INV-2026-001"],
        "items": [PackingListItem(**_item())],
        "total_packages": 2,
        "total_net_weight": Decimal("100.000"),
        "total_gross_weight": Decimal("110.000"),
        "total_cbm": Decimal("0.200"),
    }
    data.update(overrides)
    return data


def _transport_doc(**overrides):
    data = {
        "document_number": "BLDN00123",
        "shipper": PARTY,
        "consignee": {"name": "Nairobi Retail Ltd", "country": "KE"},
        "declared_gross_weight": Decimal("110.000"),
        "declared_package_count": 2,
        "issue_date": date(2026, 8, 2),
    }
    data.update(overrides)
    return data


class TestCommercialInvoice:
    def test_valid_invoice_parses(self):
        invoice = CommercialInvoice(**_invoice())
        assert invoice.currency == "USD"
        assert invoice.lines[0].hs_code == "8537100090"

    def test_line_arithmetic_mismatch_rejected(self):
        line = _line(line_total=Decimal("26.00"))
        with pytest.raises(ValidationError):
            CommercialInvoiceLine(**line)

    def test_hs_code_requires_ten_digits(self):
        with pytest.raises(ValidationError):
            CommercialInvoiceLine(**_line(hs_code="85371000"))

    def test_currency_requires_three_letters(self):
        with pytest.raises(ValidationError):
            CommercialInvoice(**_invoice(currency="usd"))

    def test_quantity_rejects_extra_precision(self):
        with pytest.raises(ValidationError):
            CommercialInvoiceLine(**_line(quantity=Decimal("1.2345")))

    def test_totals_must_reconcile(self):
        with pytest.raises(ValidationError):
            CommercialInvoice(**_invoice(total=Decimal("30.00")))

    def test_subtotal_must_match_lines(self):
        with pytest.raises(ValidationError):
            CommercialInvoice(**_invoice(subtotal=Decimal("20.00")))

    def test_duplicate_line_numbers_rejected(self):
        second = CommercialInvoiceLine(**_line())
        with pytest.raises(ValidationError):
            CommercialInvoice(**_invoice(lines=[second, second]))


class TestPackingList:
    def test_valid_packing_list_parses(self):
        packing = PackingList(**_packing_list())
        assert packing.total_packages == 2

    def test_gross_below_net_rejected(self):
        with pytest.raises(ValidationError):
            PackingListItem(**_item(net_weight=Decimal("120.000"), gross_weight=Decimal("110.000")))

    def test_totals_must_match_items(self):
        with pytest.raises(ValidationError):
            PackingList(**_packing_list(total_packages=3))

    def test_cbm_must_match_dimensions(self):
        with pytest.raises(ValidationError):
            PackingListItem(**_item(cbm=Decimal("0.500")))

    def test_weight_precision_enforced(self):
        with pytest.raises(ValidationError):
            PackingListItem(**_item(net_weight=Decimal("100.0001")))


class TestTransportDocuments:
    def test_container_checksum_accepted(self):
        assert validate_container_number("CSQU3054383") == "CSQU3054383"

    def test_container_check_digit_matches_reference_number(self):
        assert container_check_digit("CSQU305438") == 3

    def test_container_checksum_rejected(self):
        with pytest.raises(ValueError, match="checksum"):
            validate_container_number("CSQU3054384")

    def test_container_format_rejected(self):
        with pytest.raises(ValueError, match="format"):
            validate_container_number("CSQ30543834")

    def test_bill_of_lading_requires_consignee(self):
        data = _transport_doc(containers=["CSQU3054383"])
        data.pop("consignee")
        with pytest.raises(ValidationError):
            BillOfLading(**data)

    def test_bill_of_lading_rejects_bad_container(self):
        with pytest.raises(ValidationError):
            BillOfLading(**_transport_doc(containers=["CSQU3054384"]))

    def test_airway_bill_number_formats(self):
        doc = {**_transport_doc(), "document_number": "02012345678"}
        assert AirwayBill(**doc).document_number == "02012345678"
        doc["document_number"] = "020-12345678"
        assert AirwayBill(**doc).document_number == "020-12345678"

    def test_airway_bill_number_rejected(self):
        doc = {**_transport_doc(), "document_number": "0201-2345678"}
        with pytest.raises(ValidationError):
            AirwayBill(**doc)


class TestCitations:
    def test_citation_bounds_enforced(self):
        with pytest.raises(ValidationError):
            SourceCitation(document_id="doc-1", page=1, confidence=Decimal("1.5"))
        with pytest.raises(ValidationError):
            SourceCitation(document_id="doc-1", page=0, confidence=Decimal("0.5"))

    def test_citation_attached_to_field(self):
        line = CommercialInvoiceLine(
            **_line(),
            citations={
                "hs_code": SourceCitation(document_id="doc-1", page=2, confidence=Decimal("0.97"))
            },
        )
        assert line.citation_for("hs_code").document_id == "doc-1"
        assert line.citation_for("product_name") is None


class TestShipmentDocumentSchema:
    def test_document_fields_keep_citations_and_unconfirmed_status(self):
        document = ShipmentDocument(
            document_id="doc-1",
            document_type="commercial_invoice",
            original_filename="invoice.pdf",
            uploaded_at=datetime(2026, 8, 1, tzinfo=UTC),
            extracted_fields={
                "invoice_number": ShipmentDocumentField(
                    value="INV-001",
                    page_number=1,
                    confidence_score=Decimal("0.98"),
                    bounding_box=BoundingBox(
                        x0=Decimal("10"),
                        y0=Decimal("20"),
                        x1=Decimal("100"),
                        y1=Decimal("40"),
                    ),
                ),
            },
        )

        field = document.extracted_fields["invoice_number"]
        assert field.verification_status is VerificationStatus.UNCONFIRMED
        assert field.bounding_box is not None
        assert field.confidence_score == Decimal("0.98")

    def test_confirmed_and_overridden_fields_require_audit_metadata(self):
        with pytest.raises(ValidationError, match="user and timestamp"):
            ShipmentDocumentField(
                value="INV-001",
                verification_status="confirmed",
            )
        with pytest.raises(ValidationError, match="require a reason"):
            ShipmentDocumentField(
                value="INV-001",
                verification_status="overridden",
                verified_by="reviewer",
                verified_at=datetime(2026, 8, 1, tzinfo=UTC),
            )

    def test_bounding_box_rejects_non_positive_dimensions(self):
        with pytest.raises(ValidationError, match="positive width and height"):
            BoundingBox(x0=1, y0=0, x1=1, y1=10)
