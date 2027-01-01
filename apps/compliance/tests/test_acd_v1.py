"""Unit tests for the deterministic ACD compliance service."""

import pytest

from apps.compliance.rules.acd_v1 import ACD_V1_RULE_SET
from apps.compliance.rules.base import FindingCode
from apps.compliance.rules.registry import (
    current_version,
    get_ruleset,
)
from apps.compliance.services.checker import run_check


def _base_fields(**overrides):
    fields = {
        "hs_code": "8471500000",
        "product_name": "ETIMS INCOTEX 171",
        "quantity": "10",
        "value": "15000.00",
        "weight": "1200.00",
        "weight_unit": "KG",
        "currency": "USD",
        "freight_amount": "500.00",
        "shipper_name": "ACME TRADERS LTD",
        "consignee_name": "NAIROBI RETAIL LTD",
    }
    fields.update(overrides)
    return fields


def _documents(**overrides):
    """A complete nine-document packet; every rule has its documents present."""
    documents = {
        "commercial_invoice": _base_fields(),
        "packing_list": _base_fields(),
        "bill_of_lading": _base_fields(),
        "airway_bill": _base_fields(),
        "export_declaration": _base_fields(),
        "certificate_of_origin": _base_fields(),
        "insurance_certificate": _base_fields(insured_value="15000.00"),
        "idf_permit": _base_fields(
            idf_number="IDF-2026-000123",
            importer_name="NAIROBI RETAIL LTD",
        ),
        "freight_invoice": _base_fields(),
    }
    documents.update(overrides)
    return documents


def _passing_documents():
    return _documents()


def test_known_good_document_set_passes():
    result = run_check(_passing_documents())

    assert result.passed is True
    assert result.failures == []
    assert result.missing_documents == []
    assert all(field_result.passed for field_result in result.field_results)
    assert result.rules_version == "acd_v1"


def test_hs_code_mismatch_returns_field_level_failure():
    documents = _documents()
    documents["export_declaration"]["hs_code"] = "847150000"

    result = run_check(documents)

    assert result.passed is False
    # HS codes are compared across the invoice and export declaration (the
    # packing list is a KRA document, not part of the ACD set): the odd
    # document is reported against each document it disagrees with.
    assert {finding.code for finding in result.failures} == {FindingCode.MISMATCH.value}
    hs_failures = [finding for finding in result.failures if "hs_code" in finding.message]
    assert len(hs_failures) == 1
    assert all("export_declaration" in finding.documents for finding in hs_failures)
    first = hs_failures[0]
    assert first.values["export_declaration"] == "847150000"
    assert "8471500000" in first.values.values()


def test_missing_field_returns_field_level_failure():
    documents = _documents()
    documents["freight_invoice"].pop("freight_amount")

    result = run_check(documents)

    assert result.passed is False
    assert result.failures[0].code == FindingCode.MISSING_FIELD.value
    assert tuple(result.failures[0].documents) == ("freight_invoice",)
    assert "freight_amount" in result.failures[0].message


def test_missing_export_declaration_is_reported():
    documents = _documents()
    documents.pop("export_declaration")

    result = run_check(documents)

    assert result.passed is False
    assert result.missing_documents == ["export_declaration"]
    assert any(
        finding.code == FindingCode.MISSING_DOCUMENT.value
        and finding.documents == ("export_declaration",)
        for finding in result.failures
    )


def test_normalization_collapses_whitespace_and_uppercases_but_preserves_punctuation():
    documents = _documents()
    documents["export_declaration"]["product_name"] = "  etims   incotex 171 "

    result = run_check(documents)
    assert result.passed is True


def test_normalized_product_name_must_not_fuzzy_match():
    documents = _documents()
    documents["export_declaration"]["product_name"] = "ETIMS INCOTEX 172"

    result = run_check(documents)

    assert result.passed is False
    normalized_failure = next(
        finding for finding in result.failures if "product_name" in finding.message
    )
    assert normalized_failure.values["commercial_invoice"] == "ETIMS INCOTEX 171"
    assert normalized_failure.values["export_declaration"] == "ETIMS INCOTEX 172"


def test_value_comparison_is_zero_tolerance():
    documents = _documents()
    documents["export_declaration"]["value"] = "15000.01"

    result = run_check(documents)

    assert result.passed is False
    value_failure = next(finding for finding in result.failures if "value" in finding.message)
    assert value_failure.values["commercial_invoice"] == "15000.00"
    assert value_failure.values["export_declaration"] == "15000.01"


def test_bill_of_lading_does_not_require_hs_code_or_value():
    documents = _documents()
    documents["bill_of_lading"] = {
        "product_name": "ETIMS INCOTEX 171",
        "weight": "1200.00",
        "weight_unit": "KG",
        "shipper_name": "ACME TRADERS LTD",
        "consignee_name": "NAIROBI RETAIL LTD",
    }

    result = run_check(documents)
    assert result.passed is True


def test_freight_amount_must_match_exactly():
    documents = _documents()
    documents["freight_invoice"]["freight_amount"] = "500.01"

    result = run_check(documents)
    assert result.passed is False
    freight_failure = next(
        finding for finding in result.failures if "freight_amount" in finding.message
    )
    assert tuple(freight_failure.documents) == (
        "freight_invoice",
        "commercial_invoice",
    )


def test_missing_required_document_is_separate_from_missing_field():
    documents = _documents()
    documents.pop("bill_of_lading")
    documents.pop("airway_bill")

    result = run_check(documents)

    missing_document_failures = [
        finding for finding in result.failures if finding.code == FindingCode.MISSING_DOCUMENT.value
    ]
    assert missing_document_failures
    assert all("bill_of_lading" in finding.documents for finding in missing_document_failures)


def test_mismatch_names_both_documents_and_values():
    documents = _documents()
    documents["commercial_invoice"]["currency"] = "EUR"

    result = run_check(documents)

    mismatch = next(
        finding
        for finding in result.failures
        if finding.code == FindingCode.MISMATCH.value and "currency" in finding.message
    )
    # The invoice is the odd one out; every other currency document is USD.
    assert "commercial_invoice=EUR" in mismatch.message
    assert "=USD" in mismatch.message
    assert "commercial_invoice" in mismatch.documents
    assert "export_declaration" not in mismatch.documents


def test_shipper_name_uses_normalized_comparison():
    documents = _documents()
    documents["commercial_invoice"]["shipper_name"] = "  acme   traders ltd "

    result = run_check(documents)
    assert result.passed is True


def test_published_rule_set_is_frozen_and_versioned():
    assert ACD_V1_RULE_SET.version == "acd_v1"
    assert ACD_V1_RULE_SET.effective_from.isoformat() == "2026-08-03"
    assert isinstance(ACD_V1_RULE_SET.rules, tuple)

    hs_code_rule = ACD_V1_RULE_SET.rules[0]
    with pytest.raises(AttributeError):
        hs_code_rule.field_name = "changed"


def test_ruleset_registry_returns_published_version():
    assert current_version() == "acd_v1"
    assert get_ruleset("acd_v1") is ACD_V1_RULE_SET


def test_ruleset_registry_rejects_unknown_version():
    with pytest.raises(ValueError, match="Unknown rules version"):
        get_ruleset("acd_v2")
