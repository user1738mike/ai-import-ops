"""Recommendations come from checks, not hunches — and say how sure they are."""

from __future__ import annotations

from decimal import Decimal

import pytest

from apps.compliance.services.recommendations import (
    BULK_ACCEPT_THRESHOLD,
    container_number_confirmed,
    iso6346_check_digit,
    recommend,
    recommend_for_finding,
)


def test_the_bulk_threshold_is_the_documented_eighty_percent():
    assert BULK_ACCEPT_THRESHOLD == Decimal("0.80")


def test_a_ten_digit_hs_code_wins_against_a_short_one():
    recommendation = recommend(
        "hs_code",
        {"commercial_invoice": "8471500000", "packing_list": "84715000"},
    )

    assert recommendation is not None
    assert recommendation.document == "commercial_invoice"
    assert recommendation.confidence == Decimal("0.95")
    assert "ten-digit" in recommendation.reason


def test_two_well_formed_hs_codes_are_not_guessed_between():
    assert (
        recommend("hs_code", {"commercial_invoice": "8471500000", "packing_list": "8471300000"})
        is None
    )
    # Garbage against a real code *is* decidable — that is what the rule is for.
    assert (
        recommend("hs_code", {"commercial_invoice": "8471500000", "packing_list": "n/a"})
        is not None
    )


def test_a_container_number_is_settled_by_its_iso_6346_check_digit():
    assert iso6346_check_digit("CSQU3054383") == 3
    assert container_number_confirmed("CSQU3054383")
    assert container_number_confirmed("csqu 305438 3")
    assert not container_number_confirmed("CSQU3054384")
    assert iso6346_check_digit("CSQU3054") is None

    recommendation = recommend(
        "container_number",
        {"bill_of_lading": "CSQU3054384", "commercial_invoice": "CSQU3054383"},
    )

    assert recommendation is not None
    assert recommendation.document == "commercial_invoice"
    assert recommendation.confidence == Decimal("0.97")


def test_known_codes_beat_unknown_ones():
    currency = recommend("currency", {"commercial_invoice": "USD", "packing_list": "US$"})
    assert currency is not None and currency.document == "commercial_invoice"

    incoterm = recommend("incoterm", {"commercial_invoice": "FOB", "packing_list": "FOB-ish"})
    assert incoterm is not None and incoterm.document == "commercial_invoice"


def test_a_positive_number_beats_unreadable_text():
    recommendation = recommend("quantity", {"commercial_invoice": "10", "packing_list": "ten"})

    assert recommendation is not None
    assert recommendation.document == "commercial_invoice"
    assert recommendation.confidence == Decimal("0.85")


def test_values_that_differ_only_in_noise_are_offered_but_not_decided():
    recommendation = recommend(
        "consignee_name",
        {"commercial_invoice": "NAIROBI RETAIL LTD", "packing_list": "nairobi retail ltd"},
    )

    assert recommendation is not None
    assert recommendation.confidence == Decimal("0.75")
    # Under the bulk gate on purpose: a spelling is not a check digit.
    assert recommendation.confidence < BULK_ACCEPT_THRESHOLD


def test_one_value_or_no_values_has_nothing_to_recommend():
    assert recommend("hs_code", {"commercial_invoice": "8471500000"}) is None
    assert recommend("hs_code", {}) is None


def test_the_payload_carries_confidence_as_a_string():
    recommendation = recommend("hs_code", {"a": "8471500000", "b": "84715000"})
    assert recommendation is not None
    assert recommendation.as_payload() == {
        "kind": "accept_source",
        "document": "a",
        "reason": "Only a carries a ten-digit HS code (8471500000)",
        "confidence": "0.95",
    }


@pytest.mark.parametrize(
    "finding",
    [
        {},
        {"field_name": "hs_code"},
        {"field_name": "hs_code", "values": "not-a-dict"},
        {"field_name": "hs_code", "values": {"a": None, "b": None}},
    ],
)
def test_a_finding_without_usable_values_gets_no_recommendation(finding):
    assert recommend_for_finding(finding) is None
