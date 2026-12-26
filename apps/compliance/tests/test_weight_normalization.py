"""Unit tests for Decimal kilogram normalization of declared weights."""

from decimal import Decimal

import pytest

from apps.compliance.rules.weights import (
    WEIGHT_KG_TOLERANCE,
    MissingWeightUnitError,
    UnparseableWeightError,
    document_weight_kg,
    format_kg,
    normalize_weight_kg,
    weight_unit_for,
    weights_match,
)


class TestExactConversionFactors:
    def test_kilograms_are_identity(self):
        assert normalize_weight_kg("100", "KG") == Decimal("100")
        assert normalize_weight_kg("100", "KG") == normalize_weight_kg("100", "KGS")

    def test_one_pound_is_exactly_0_45359237_kg(self):
        assert normalize_weight_kg("1", "LB") == Decimal("0.45359237")
        assert normalize_weight_kg("100", "LBS") == Decimal("45.359237")

    def test_tonne_and_metric_ton_are_1000_kg(self):
        for unit in ("MT", "T", "TON", "TONS", "TONNE", "TONNES"):
            assert normalize_weight_kg("1", unit) == Decimal("1000")

    def test_gram_is_one_thousandth_of_a_kilogram(self):
        for unit in ("G", "GM", "GR", "GRAM", "GRAMS"):
            assert normalize_weight_kg("1000", unit) == Decimal("1")

    def test_no_float_rounding_leaks_into_the_result(self):
        # A float implementation would produce 45.359237000000004 elsewhere.
        assert normalize_weight_kg("242.508", "LBS") == Decimal("242.508") * Decimal("0.45359237")


class TestUnitResolution:
    def test_explicit_unit_field_is_used(self):
        fields = {"weight": "110.000", "weight_unit": "KG"}
        assert document_weight_kg(fields) == Decimal("110.000")

    def test_unit_embedded_in_the_value_is_used(self):
        assert normalize_weight_kg("110 KGS") == Decimal("110")
        assert normalize_weight_kg("1,200.50 kg") == Decimal("1200.50")

    def test_unit_field_wins_over_an_embedded_unit(self):
        fields = {"weight": "110 LBS", "weight_unit": "KG"}
        assert document_weight_kg(fields) == Decimal("110")

    def test_lowercase_and_punctuated_units_are_accepted(self):
        assert normalize_weight_kg("110", "kgs.") == Decimal("110")

    def test_weight_unit_for_reports_the_declared_unit(self):
        assert weight_unit_for({"weight": "110", "weight_unit": "lbs"}) == "LBS"
        assert weight_unit_for({"weight": "110 KG"}) == "KG"
        assert weight_unit_for({"weight": "110"}) is None


class TestRejectedWeights:
    def test_weight_without_a_unit_is_rejected(self):
        with pytest.raises(MissingWeightUnitError, match="states a unit|no unit"):
            normalize_weight_kg("110")

    def test_unknown_unit_is_rejected(self):
        with pytest.raises(MissingWeightUnitError, match="not understood"):
            normalize_weight_kg("110", "STONE")

    def test_non_numeric_weight_is_rejected(self):
        with pytest.raises(UnparseableWeightError):
            normalize_weight_kg("about 110 kg")

    def test_missing_weight_field_is_rejected(self):
        with pytest.raises(UnparseableWeightError):
            document_weight_kg({"weight_unit": "KG"})


class TestComparisonTolerance:
    def test_one_gram_of_conversion_noise_is_tolerated(self):
        assert weights_match(Decimal("110.000"), Decimal("110.001"))
        assert WEIGHT_KG_TOLERANCE == Decimal("0.001")

    def test_a_real_difference_is_not_tolerated(self):
        # 100 LBS is 45.359237 KG: same number, very different mass.
        assert not weights_match(Decimal("100"), normalize_weight_kg("100", "LBS"))

    def test_format_kg_is_stable_for_findings(self):
        assert format_kg(Decimal("45.359237")) == "45.359237 KG"
        assert format_kg(Decimal("110.000")) == "110 KG"
        assert format_kg(Decimal("1000.00")) == "1000 KG"
