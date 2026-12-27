"""Tests for the WCO lookup, the CET rate policy, and the landed-cost engine."""

from datetime import date
from decimal import Decimal

import pytest

from apps.landed_cost.calculators.cet_rates import (
    EAC_CET_DUTY_BANDS,
    TariffRateError,
    resolve_duty_rate,
    resolve_excise_rate,
)
from apps.landed_cost.calculators.hs_lookup import (
    HsLookupError,
    entry_count,
    hs6_prefix,
    lookup_hs6,
    lookup_hs6_or_none,
    search_hs6,
)
from apps.landed_cost.calculators.landed_cost import (
    IMPORT_DECLARATION_FEE_MIN_KES,
    IMPORT_DECLARATION_FEE_RATE,
    RAILWAY_DEVELOPMENT_LEVY_RATE,
    VAT_RATE,
    ClearingCharge,
    ValuationError,
    ValuationLine,
    ValuationRequest,
    calculate_valuation,
    cif_value_for,
)


def _request(**overrides) -> ValuationRequest:
    data = {
        "currency": "USD",
        "incoterm": "FOB",
        "freight": Decimal("5.00"),
        "insurance": Decimal("1.00"),
        "lines": [
            ValuationLine(
                description="Solar charge controller",
                quantity=Decimal("10"),
                unit="PCS",
                unit_price=Decimal("2.50"),
                hs_code="8537100090",
                non_excisable=True,
            )
        ],
    }
    data.update(overrides)
    return ValuationRequest(**data)


class TestStatutoryRates:
    def test_finance_act_2023_rates(self):
        assert IMPORT_DECLARATION_FEE_RATE == Decimal("0.025")
        assert IMPORT_DECLARATION_FEE_MIN_KES == Decimal("5000")
        assert RAILWAY_DEVELOPMENT_LEVY_RATE == Decimal("0.020")
        assert VAT_RATE == Decimal("0.16")

    def test_cet_bands_are_the_four_eac_bands(self):
        assert EAC_CET_DUTY_BANDS == (
            Decimal("0"),
            Decimal("0.10"),
            Decimal("0.25"),
            Decimal("0.35"),
        )


class TestHsLookup:
    def test_dataset_is_the_full_nomenclature(self):
        # The vendored WCO file carries roughly five thousand HS6 subheadings.
        assert entry_count() > 4000

    def test_prefix_of_ten_digit_acd_code(self):
        assert hs6_prefix("8537100090") == "853710"

    def test_prefix_rejects_short_codes(self):
        with pytest.raises(HsLookupError, match="shorter than six digits"):
            hs6_prefix("8537")

    def test_lookup_resolves_ten_digit_code(self):
        entry = lookup_hs6("8471300000")
        assert entry.code == "847130"
        assert "automatic data processing machines" in entry.description.lower()

    def test_lookup_raises_for_unknown_code(self):
        with pytest.raises(HsLookupError, match="unknown HS code"):
            lookup_hs6("123456")
        assert lookup_hs6_or_none("123456") is None

    def test_configured_rates_ride_along_with_the_nomenclature(self):
        entry = lookup_hs6("870323")
        assert entry.duty_rate == Decimal("0.25")
        assert entry.excise_rate == Decimal("0.20")
        assert entry.duty_rate_configured is True

    def test_unconfigured_line_reports_no_rate(self):
        # 010121 (live pure-bred horses) carries nomenclature but no CET config.
        entry = lookup_hs6("010121")
        assert entry.duty_rate is None
        assert entry.duty_rate_configured is False

    def test_search_by_code_prefix(self):
        results = search_hs6("8471", limit=10)
        assert results
        assert all(result.code.startswith("8471") for result in results)

    def test_search_by_description(self):
        results = search_hs6("lithium-ion", limit=10)
        assert any(result.code == "850760" for result in results)

    def test_search_requires_something_to_match(self):
        assert search_hs6("") == []
        assert search_hs6("zzzz-no-such-good") == []


class TestRateResolution:
    def test_configured_rate_is_used_when_the_line_is_silent(self):
        assert resolve_duty_rate("853710", None) == Decimal("0.25")

    def test_unconfigured_line_demands_an_explicit_band(self):
        with pytest.raises(TariffRateError, match="no configured CET duty rate"):
            resolve_duty_rate("010121", None)

    def test_explicit_rate_must_be_a_cet_band(self):
        assert resolve_duty_rate("010121", Decimal("0.10")) == Decimal("0.10")
        with pytest.raises(TariffRateError, match="not an EAC CET band"):
            resolve_duty_rate("010121", Decimal("0.15"))

    def test_excise_is_never_assumed_to_be_zero(self):
        with pytest.raises(TariffRateError, match="not configured as excisable"):
            resolve_excise_rate("853710", None, non_excisable=False)

    def test_non_excisable_marker_allows_zero(self):
        assert resolve_excise_rate("853710", None, non_excisable=True) == Decimal("0")

    def test_configured_excise_beats_the_marker(self):
        assert resolve_excise_rate("870323", None) == Decimal("0.20")

    def test_excise_must_be_a_fraction(self):
        with pytest.raises(TariffRateError, match="between 0 and 1"):
            resolve_excise_rate("853710", Decimal("1.5"))


class TestCifValue:
    def test_fob_adds_freight_and_insurance(self):
        assert cif_value_for(Decimal("25.00"), Decimal("5.00"), Decimal("1.00"), "FOB") == (
            Decimal("31.00")
        )

    def test_cif_family_does_not_double_count_freight(self):
        assert cif_value_for(Decimal("31.00"), Decimal("5.00"), Decimal("1.00"), "CIF") == (
            Decimal("31.00")
        )

    def test_incoterm_is_case_insensitive(self):
        assert cif_value_for(Decimal("31.00"), Decimal("5.00"), Decimal("1.00"), "cif") == (
            Decimal("31.00")
        )


class TestValuationWithoutExchangeRate:
    def test_invoice_currency_chain(self):
        result = calculate_valuation(_request())
        # FOB 25.00 + freight 5.00 + insurance 1.00
        assert result.fob == Decimal("25.00")
        assert result.cif == Decimal("31.00")
        # 25% CET band on the single line, apportioned over CIF.
        assert result.import_duty == Decimal("7.75")
        assert result.excise == Decimal("0.00")
        assert result.idf == Decimal("0.78")
        assert result.rdl == Decimal("0.62")
        assert result.vat == Decimal("6.42")
        assert result.clearing_total == Decimal("0")
        assert result.total == Decimal("46.57")
        assert result.per_unit == Decimal("4.66")

    def test_kes_is_unavailable_without_a_rate(self):
        result = calculate_valuation(_request())
        assert result.kes is None
        assert result.idf_floor_applied is False
        assert any("No exchange rate supplied" in warning for warning in result.warnings)

    def test_rate_without_provenance_is_refused(self):
        with pytest.raises(ValuationError, match="requires its source and date"):
            calculate_valuation(_request(exchange_rate=Decimal("129.50")))
        with pytest.raises(ValuationError, match="requires its source and date"):
            calculate_valuation(
                _request(exchange_rate=Decimal("129.50"), rate_source="CBK / KRA Customs")
            )

    def test_clearing_charges_are_user_entered_only(self):
        result = calculate_valuation(
            _request(
                clearing_charges=[
                    ClearingCharge(
                        description="Freight forwarder agency fee",
                        currency="USD",
                        amount=Decimal("120.00"),
                    )
                ]
            )
        )
        assert result.clearing_total == Decimal("120.00")
        assert result.total == Decimal("166.57")
        assert result.clearing_charges[0].description == "Freight forwarder agency fee"

    def test_clearing_charge_in_another_currency_is_refused(self):
        with pytest.raises(ValuationError, match="single currency"):
            calculate_valuation(
                _request(
                    clearing_charges=[
                        ClearingCharge(
                            description="Port charges",
                            currency="KES",
                            amount=Decimal("1000.00"),
                        )
                    ]
                )
            )

    def test_unknown_hs_code_is_refused(self):
        with pytest.raises(ValuationError, match="unknown HS code"):
            calculate_valuation(
                _request(
                    lines=[
                        ValuationLine(
                            description="Mystery goods",
                            quantity=Decimal("1"),
                            unit_price=Decimal("10.00"),
                            hs_code="123456",
                            duty_rate=Decimal("0.25"),
                            non_excisable=True,
                        )
                    ]
                )
            )

    def test_unconfigured_duty_rate_is_refused(self):
        with pytest.raises(ValuationError, match="no configured CET duty rate"):
            calculate_valuation(
                _request(
                    lines=[
                        ValuationLine(
                            description="Live horses",
                            quantity=Decimal("1"),
                            unit_price=Decimal("10.00"),
                            hs_code="010121",
                            non_excisable=True,
                        )
                    ]
                )
            )

    def test_unconfigured_excise_is_refused(self):
        with pytest.raises(ValuationError, match="not configured as excisable"):
            calculate_valuation(
                _request(
                    lines=[
                        ValuationLine(
                            description="Solar charge controller",
                            quantity=Decimal("10"),
                            unit="PCS",
                            unit_price=Decimal("2.50"),
                            hs_code="853710",
                        )
                    ]
                )
            )

    def test_zero_cif_is_refused(self):
        with pytest.raises(ValueError):
            _request(lines=[], freight=Decimal("0"), insurance=Decimal("0"))


class TestValuationWithExchangeRate:
    def _rated(self, **overrides) -> ValuationRequest:
        data = {
            "exchange_rate": Decimal("129.500000"),
            "rate_source": "CBK / KRA Customs",
            "rate_date": date(2026, 12, 24),
            "lines": [
                ValuationLine(
                    description="Solar charge controller",
                    quantity=Decimal("10"),
                    unit="PCS",
                    unit_price=Decimal("2.50"),
                    hs_code="853710",
                    non_excisable=True,
                )
            ],
        }
        data.update(overrides)
        return _request(**data)

    def test_kes_column_is_the_same_chain(self):
        result = calculate_valuation(self._rated())
        assert result.kes is not None
        assert result.kes.exchange_rate == Decimal("129.500000")
        assert result.kes.rate_source == "CBK / KRA Customs"
        assert result.kes.cif == Decimal("4014.50")  # 31.00 x 129.50
        assert result.kes.import_duty == Decimal("1003.63")
        assert result.kes.idf == Decimal("5000.00")  # floor: 2.5% of 4014.50 = 100.36
        assert result.idf_floor_applied is True
        assert any("statutory minimum" in warning for warning in result.warnings)

    def test_idf_floor_raises_the_invoice_currency_amount(self):
        result = calculate_valuation(self._rated())
        # KES 5,000 at 129.50 is USD 38.61, not 2.5% of USD 31.00.
        assert result.idf == Decimal("38.61")
        assert result.rdl == Decimal("0.62")

    def test_floor_does_not_bind_on_a_large_shipment(self):
        result = calculate_valuation(
            self._rated(
                lines=[
                    ValuationLine(
                        description="Motor cars",
                        quantity=Decimal("2"),
                        unit="PCS",
                        unit_price=Decimal("9000.00"),
                        hs_code="870323",
                    )
                ]
            )
        )
        assert result.idf_floor_applied is False
        # 2.5% of KES 2,331,777 (CIF 18,006.00 x 129.50), back in dollars.
        assert result.kes.idf == Decimal("58294.43")
        assert result.idf == Decimal("450.15")

    def test_vat_applies_to_cif_plus_duty_excise_idf_rdl(self):
        result = calculate_valuation(self._rated())
        base = result.cif + result.import_duty + result.excise + result.idf + result.rdl
        assert result.vat == (base * VAT_RATE).quantize(Decimal("0.01"))

    def test_quantization_is_decimal_only(self):
        result = calculate_valuation(self._rated())
        for value in (result.cif, result.import_duty, result.idf, result.vat, result.total):
            assert isinstance(value, Decimal)
            assert value.as_tuple().exponent == -2
