"""Tests for the declarative cross-field rules over extraction dictionaries."""

import pytest
from pydantic import ValidationError

from apps.compliance.rules.acd_v1 import (
    ACD_V1_CROSS_FIELD_RULES,
    RULES_VERSION,
)
from apps.compliance.rules.base import (
    ComparisonType,
    CrossFieldRule,
    FindingCode,
)
from apps.compliance.rules.registry import (
    CURRENT_VERSION,
    reconcile_document_dicts,
)


def _doc(**overrides):
    data = {
        "hs_code": "8471500000",
        "product_name": "ETIMS INCOTEX 171",
        "quantity": "10",
        "value": "31000.00",
        "weight": "110.000",
        "currency": "USD",
        "shipper_name": "ACME TRADERS LTD",
        "consignee_name": "NAIROBI RETAIL LTD",
        "freight_amount": "500.00",
    }
    data.update(overrides)
    return data


def _document_set(**overrides):
    invoice = overrides.pop("commercial_invoice", _doc())
    packing_list = overrides.pop("export_declaration", _doc())
    bill_of_lading = overrides.pop("bill_of_lading", _doc())
    airway_bill = overrides.pop("freight_invoice", None)
    document_set = {
        "commercial_invoice": invoice,
        "export_declaration": packing_list,
        "bill_of_lading": bill_of_lading,
    }
    if airway_bill is not None:
        document_set["freight_invoice"] = airway_bill
    document_set.update(overrides)
    return document_set


class TestRuleSetShape:
    def test_rules_version_constant(self):
        assert RULES_VERSION == "acd_v1"
        assert CURRENT_VERSION == RULES_VERSION

    def test_rule_objects_carry_configuration_only(self):
        expected_fields = {
            "hs_code",
            "product_name",
            "value",
            "currency",
            "weight",
            "freight_amount",
            "shipper_name",
            "consignee_name",
        }
        assert {rule.field_name for rule in ACD_V1_CROSS_FIELD_RULES} == expected_fields
        for rule in ACD_V1_CROSS_FIELD_RULES:
            assert rule.error_message
            assert not hasattr(rule, "check")

    def test_default_comparison_is_exact(self):
        rule = CrossFieldRule(
            field_name="currency",
            documents_required=["commercial_invoice"],
            error_message="x",
        )
        assert rule.comparison_type is ComparisonType.EXACT

    def test_tolerance_requires_explicit_opt_in(self):
        with pytest.raises(ValidationError, match="explicit tolerance"):
            CrossFieldRule(
                field_name="value",
                comparison_type=ComparisonType.NUMERIC_TOLERANCE,
                documents_required=["commercial_invoice"],
                error_message="x",
            )
        with pytest.raises(ValidationError, match="only valid"):
            CrossFieldRule(
                field_name="currency",
                tolerance="0.05",
                documents_required=["commercial_invoice"],
                error_message="x",
            )


class TestCrossFieldEvaluation:
    def test_matching_documents_pass(self):
        report = reconcile_document_dicts(_document_set())
        assert report.ok
        assert report.findings == []

    def test_hs_code_mismatch_is_flagged(self):
        document_set = _document_set(export_declaration=_doc(hs_code="8471400000"))
        report = reconcile_document_dicts(document_set)
        assert FindingCode.FIELD_MISMATCH in report.codes()
        mismatch = next(f for f in report.findings if f.code is FindingCode.FIELD_MISMATCH)
        assert "HS code" in mismatch.message
        assert mismatch.documents == ["export_declaration"]

    def test_product_name_ignores_case_and_whitespace(self):
        document_set = _document_set(export_declaration=_doc(product_name="  etims   Incotex 171 "))
        assert reconcile_document_dicts(document_set).ok

    def test_value_exact_comparison_accepts_equal_values(self):
        document_set = _document_set(
            commercial_invoice=_doc(value="31000.00"),
            export_declaration=_doc(value="31,000.00"),
        )
        assert reconcile_document_dicts(document_set).ok

    def test_value_any_difference_fails(self):
        document_set = _document_set(commercial_invoice=_doc(value="31000.06"))
        report = reconcile_document_dicts(document_set)
        assert FindingCode.FIELD_MISMATCH in report.codes()

    def test_weight_must_match_exactly(self):
        matching = _document_set(bill_of_lading=_doc(weight="110.000"))
        assert reconcile_document_dicts(matching).ok
        differing = _document_set(bill_of_lading=_doc(weight="110.001"))
        assert FindingCode.FIELD_MISMATCH in reconcile_document_dicts(differing).codes()

    def test_currency_must_match_exactly(self):
        document_set = _document_set(export_declaration=_doc(currency="KES"))
        report = reconcile_document_dicts(document_set)
        assert FindingCode.FIELD_MISMATCH in report.codes()

    def test_missing_field_in_one_document_is_flagged(self):
        invoice = _doc()
        invoice.pop("currency")
        document_set = _document_set(invoice=invoice)
        report = reconcile_document_dicts(document_set)
        assert FindingCode.FIELD_MISSING in report.codes()
        missing = next(f for f in report.findings if f.code is FindingCode.FIELD_MISSING)
        assert missing.documents == ["commercial_invoice"]

    def test_absent_documents_are_skipped(self):
        document_set = _document_set(freight_invoice=_doc())
        report = reconcile_document_dicts(document_set)
        assert report.ok

    def test_unparseable_number_is_a_mismatch(self):
        document_set = _document_set(export_declaration=_doc(weight="N/A"))
        report = reconcile_document_dicts(document_set)
        assert FindingCode.FIELD_MISMATCH in report.codes()

    def test_all_documents_absent_skips_rules(self):
        assert reconcile_document_dicts({}).ok


class TestAcdFieldMapSemantics:
    def test_document_field_map_covers_four_acd_documents(self):
        from apps.compliance.rules.base import DOCUMENT_FIELD_MAP, DOCUMENT_KEYS

        assert DOCUMENT_KEYS == (
            "draft_bl",
            "commercial_invoice",
            "freight_invoice",
            "export_declaration",
        )
        assert DOCUMENT_FIELD_MAP["draft_bl"] == (
            "product_name",
            "weight",
            "weight_unit",
            "container_number",
            "shipper_name",
            "consignee_name",
        )
        assert DOCUMENT_FIELD_MAP["commercial_invoice"] == (
            "hs_code",
            "product_name",
            "quantity",
            "unit_price",
            "value",
            "currency",
            "weight",
            "freight_amount",
            "shipper_name",
            "consignee_name",
        )
        assert DOCUMENT_FIELD_MAP["freight_invoice"] == (
            "freight_amount",
            "currency",
            "prepaid_or_collect",
        )
        assert DOCUMENT_FIELD_MAP["export_declaration"] == (
            "hs_code",
            "product_name",
            "quantity",
            "weight",
            "value",
            "currency",
        )

    def test_hs_code_length_difference_is_a_hard_fail(self):
        document_set = _document_set(export_declaration=_doc(hs_code="847150000"))
        report = reconcile_document_dicts(document_set)
        assert FindingCode.FIELD_MISMATCH in report.codes()
        mismatch = next(f for f in report.findings if f.code is FindingCode.FIELD_MISMATCH)
        assert "agree exactly" in mismatch.message

    def test_quantity_is_not_a_v1_cross_field(self):
        differing = _document_set(export_declaration=_doc(quantity="10"))
        differing["commercial_invoice"]["quantity"] = "10.001"
        assert reconcile_document_dicts(differing).ok

    def test_quantity_is_not_a_v1_cross_field_when_equal(self):
        agreeing = _document_set(export_declaration=_doc(quantity="10"))
        agreeing["commercial_invoice"]["quantity"] = "10"
        assert reconcile_document_dicts(agreeing).ok

    def test_single_document_fields_are_never_cross_checked(self):
        document_set = _document_set(
            commercial_invoice=_doc(unit_price="2.5000", incoterm="FOB"),
            freight_invoice={
                "freight_amount": "500.00",
                "currency": "USD",
                "prepaid_or_collect": "prepaid",
            },
            bill_of_lading=_doc(
                container_number="CSQU3054383",
                shipper="Acme Traders Ltd",
                consignee="Nairobi Retail Ltd",
            ),
            export_declaration=_doc(),
        )
        report = reconcile_document_dicts(document_set)
        assert report.ok
        assert FindingCode.FIELD_MISSING not in report.codes()

    def test_legacy_document_keys_are_aliased(self):
        document_set = {
            "invoice": _doc(),
            "airway_bill": _doc(),
            "bill_of_lading": _doc(),
        }
        assert reconcile_document_dicts(document_set).ok
