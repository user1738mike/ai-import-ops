"""Unit tests for the HS lookup and landed-cost calculator."""

from datetime import date, datetime
from decimal import Decimal

import pytest
from pydantic import ValidationError

from apps.documents.schemas import (
    CommercialInvoice,
    CommercialInvoiceLine,
)
from apps.landed_cost.calculators.hs_lookup import (
    HS6_ENTRIES,
    hs6_prefix,
    lookup_hs6,
)
from apps.landed_cost.calculators.landed_cost import (
    IMPORT_DECLARATION_FEE_RATE,
    RAILWAY_DEVELOPMENT_LEVY_RATE,
    VAT_RATE,
    FeeSchedule,
    calculate_landed_cost,
    cif_value_for,
)
from apps.shipments.schemas import Shipment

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


def _invoice(lines=None, **overrides):
    if lines is None:
        lines = [CommercialInvoiceLine(**_line())]
    subtotal = sum((line.line_total for line in lines), Decimal("0"))
    data = {
        "invoice_number": "INV-2026-001",
        "issue_date": date(2026, 8, 1),
        "currency": "USD",
        "incoterm": "FOB",
        "seller": PARTY,
        "buyer": {"name": "Nairobi Retail Ltd", "country": "KE"},
        "lines": lines,
        "subtotal": subtotal,
        "freight": Decimal("5.00"),
        "insurance": Decimal("1.00"),
        "other_charges": Decimal("0.00"),
        "total": subtotal + Decimal("6.00"),
    }
    data.update(overrides)
    return CommercialInvoice(**data)


def _shipment(**overrides):
    data = {
        "shipment_reference": "SHP-2026-0001",
        "incoterm": "FOB",
        "transport_mode": "sea",
        "shipper": PARTY,
        "consignee": {"name": "Nairobi Retail Ltd", "country": "KE"},
        "declared_value": Decimal("31.00"),
        "declared_currency": "USD",
        "events": [{"milestone": "booked", "occurred_at": datetime(2026, 8, 1, 8, 0)}],
    }
    data.update(overrides)
    return Shipment(**data)


class TestHsLookup:
    def test_prefix_of_ten_digit_acd_code(self):
        assert hs6_prefix("8537100090") == "853710"

    def test_prefix_rejects_short_codes(self):
        with pytest.raises(ValueError, match="shorter than six digits"):
            hs6_prefix("8537")

    def test_lookup_resolves_ten_digit_code(self):
        entry = lookup_hs6("8471300000")
        assert entry.description.startswith("Automatic data-processing")

    def test_lookup_raises_for_unknown_code(self):
        with pytest.raises(ValueError, match="unknown HS code"):
            lookup_hs6("9999999999")

    def test_entry_rates_are_fractions(self):
        assert HS6_ENTRIES["870323"].duty_rate == Decimal("0.25")
        assert HS6_ENTRIES["870323"].excise_rate == Decimal("0.20")
        assert HS6_ENTRIES["847130"].duty_rate == Decimal("0")

    def test_entry_code_pattern_enforced(self):
        from apps.landed_cost.calculators.hs_lookup import Hs6Entry

        with pytest.raises(ValidationError):
            Hs6Entry(code="85371", description="bad", duty_rate=Decimal("0.25"))


class TestCifValue:
    def test_fob_adds_freight_and_insurance_to_subtotal(self):
        invoice = _invoice(other_charges=Decimal("2.00"), total=Decimal("33.00"))
        # subtotal 25 + freight 5 + insurance 1; other charges excluded.
        assert cif_value_for(invoice, "FOB") == Decimal("31.00")

    def test_cif_family_uses_invoice_total(self):
        invoice = _invoice(other_charges=Decimal("2.00"), total=Decimal("33.00"))
        assert cif_value_for(invoice, "CIF") == invoice.total

    def test_incoterm_is_case_insensitive(self):
        invoice = _invoice()
        assert cif_value_for(invoice, "cif") == invoice.total


class TestLandedCostHappyPaths:
    def test_fob_single_line_breakdown(self):
        breakdown = calculate_landed_cost(_invoice(), _shipment(), transport_document_count=1)
        assert breakdown.cif_value == Decimal("31.00")
        assert breakdown.import_duty == Decimal("7.75")
        assert breakdown.excise == Decimal("0")
        assert breakdown.idf == Decimal("0.78")
        assert breakdown.rdl == Decimal("0.47")
        assert breakdown.vat == Decimal("6.40")
        assert breakdown.clearing_fees == Decimal("295.00")
        assert breakdown.total == Decimal("341.40")

    def test_cif_family_does_not_double_count_freight(self):
        invoice = _invoice()
        shipment = _shipment(incoterm="CIF")
        breakdown = calculate_landed_cost(invoice, shipment)
        assert breakdown.cif_value == invoice.total

    def test_zero_duty_hs_pays_no_duty(self):
        lines = [
            CommercialInvoiceLine(**_line(hs_code="8471300000")),
        ]
        breakdown = calculate_landed_cost(_invoice(lines=lines), _shipment())
        assert breakdown.import_duty == Decimal("0")

    def test_excise_code_charged_on_duty_inclusive_base(self):
        lines = [
            CommercialInvoiceLine(**_line(hs_code="8703230000")),
        ]
        breakdown = calculate_landed_cost(_invoice(lines=lines), _shipment())
        # cif 31.00, duty 7.75, excise on 38.75 at 20% -> 7.75.
        assert breakdown.import_duty == Decimal("7.75")
        assert breakdown.excise == Decimal("7.75")

    def test_multi_line_duty_splits_by_line_share(self):
        lines = [
            CommercialInvoiceLine(
                **_line(
                    line_number=1,
                    quantity=Decimal("5"),
                    line_total=Decimal("12.50"),
                )
            ),
            CommercialInvoiceLine(
                **_line(
                    line_number=2,
                    quantity=Decimal("5"),
                    hs_code="8471300000",
                    line_total=Decimal("12.50"),
                )
            ),
        ]
        breakdown = calculate_landed_cost(
            _invoice(
                lines=lines,
                freight=Decimal("0"),
                insurance=Decimal("0"),
                total=Decimal("25.00"),
            ),
            _shipment(),
        )
        assert breakdown.cif_value == Decimal("25.00")
        assert breakdown.import_duty == Decimal("3.13")
        assert len([line for line in breakdown.lines if line.name == "import_duty"]) == 2

    def test_fee_schedule_overrides_defaults(self):
        schedule = FeeSchedule(agency_fee=Decimal("100.00"), per_document_fee=Decimal("10.00"))
        breakdown = calculate_landed_cost(
            _invoice(), _shipment(), transport_document_count=1, fee_schedule=schedule
        )
        assert breakdown.clearing_fees == Decimal("130.00")

    def test_total_equals_component_sum(self):
        breakdown = calculate_landed_cost(_invoice(), _shipment(), transport_document_count=1)
        component_sum = (
            breakdown.cif_value
            + breakdown.import_duty
            + breakdown.excise
            + breakdown.idf
            + breakdown.rdl
            + breakdown.vat
            + breakdown.clearing_fees
        )
        assert breakdown.total == component_sum


class TestRoundingAndErrors:
    def test_amounts_quantized_to_two_places(self):
        lines = [
            CommercialInvoiceLine(
                **_line(
                    quantity=Decimal("33.33"),
                    unit_price=Decimal("1.0000"),
                    line_total=Decimal("33.33"),
                )
            ),
        ]
        invoice = _invoice(
            lines=lines,
            freight=Decimal("0"),
            insurance=Decimal("0"),
            subtotal=Decimal("33.33"),
            total=Decimal("33.33"),
        )
        breakdown = calculate_landed_cost(invoice, _shipment())
        # duty = 33.33 * 0.25 = 8.3325 -> 8.33; idf = 0.83325 -> 0.83.
        assert breakdown.import_duty == Decimal("8.33")
        assert breakdown.idf == Decimal("0.83")
        for field in (
            "cif_value",
            "import_duty",
            "excise",
            "idf",
            "rdl",
            "vat",
            "clearing_fees",
            "total",
        ):
            value = getattr(breakdown, field)
            assert value == value.quantize(Decimal("0.01"))

    def test_unknown_hs_code_raises(self):
        lines = [
            CommercialInvoiceLine(**_line(hs_code="9999999999")),
        ]
        with pytest.raises(ValueError, match="unknown HS code"):
            calculate_landed_cost(_invoice(lines=lines), _shipment())

    def test_levy_rate_constants_are_fractions(self):
        assert IMPORT_DECLARATION_FEE_RATE == Decimal("0.025")
        assert RAILWAY_DEVELOPMENT_LEVY_RATE == Decimal("0.015")
        assert VAT_RATE == Decimal("0.16")
