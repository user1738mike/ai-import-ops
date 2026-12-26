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
from apps.documents.taxonomy import canonical_document_type


def _doc(**overrides):
    data = {
        "hs_code": "8471500000",
        "product_name": "ETIMS INCOTEX 171",
        "quantity": "10",
        "value": "31000.00",
        "weight": "110.000",
        "weight_unit": "KG",
        "currency": "USD",
        "shipper_name": "ACME TRADERS LTD",
        "consignee_name": "NAIROBI RETAIL LTD",
        "freight_amount": "500.00",
    }
    data.update(overrides)
    return data


def _document_set(**overrides):
    """A complete packet: invoice, packing list, bill of lading, declaration."""
    documents = {
        "commercial_invoice": overrides.pop("commercial_invoice", _doc()),
        "packing_list": overrides.pop("packing_list", _doc()),
        "bill_of_lading": overrides.pop("bill_of_lading", _doc()),
        "export_declaration": overrides.pop("export_declaration", _doc()),
    }
    documents.update(overrides)
    return documents


class TestRuleSetShape:
    def test_rules_version_constant(self):
        assert RULES_VERSION == "acd_v1"
        assert CURRENT_VERSION == RULES_VERSION

    def test_rule_objects_carry_configuration_only(self):
        expected_fields = {
            "hs_code",
            "product_name",
            "quantity",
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
        document_set = _document_set(packing_list=_doc(hs_code="8471400000"))
        report = reconcile_document_dicts(document_set)
        assert FindingCode.FIELD_MISMATCH in report.codes()
        mismatch = next(f for f in report.findings if f.code is FindingCode.FIELD_MISMATCH)
        assert "HS code" in mismatch.message
        assert mismatch.documents == ["packing_list"]

    def test_product_name_ignores_case_and_whitespace(self):
        document_set = _document_set(packing_list=_doc(product_name="  etims   Incotex 171 "))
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

    def test_quantity_any_difference_fails(self):
        document_set = _document_set(packing_list=_doc(quantity="11"))
        report = reconcile_document_dicts(document_set)
        assert FindingCode.FIELD_MISMATCH in report.codes()
        mismatch = next(f for f in report.findings if f.code is FindingCode.FIELD_MISMATCH)
        assert mismatch.documents == ["packing_list"]

    def test_weight_must_match_once_normalized(self):
        matching = _document_set(bill_of_lading=_doc(weight="110.000"))
        assert reconcile_document_dicts(matching).ok
        differing = _document_set(bill_of_lading=_doc(weight="110.5"))
        assert FindingCode.FIELD_MISMATCH in reconcile_document_dicts(differing).codes()

    def test_currency_must_match_exactly(self):
        document_set = _document_set(export_declaration=_doc(currency="KES"))
        report = reconcile_document_dicts(document_set)
        assert FindingCode.FIELD_MISMATCH in report.codes()

    def test_missing_field_in_one_document_is_flagged(self):
        invoice = _doc()
        invoice.pop("currency")
        document_set = _document_set(commercial_invoice=invoice)
        report = reconcile_document_dicts(document_set)
        assert FindingCode.FIELD_MISSING in report.codes()
        missing = next(f for f in report.findings if f.code is FindingCode.FIELD_MISSING)
        assert missing.documents == ["commercial_invoice"]

    def test_absent_documents_are_skipped(self):
        document_set = _document_set(
            freight_invoice={"freight_amount": "500.00", "currency": "USD"},
        )
        assert reconcile_document_dicts(document_set).ok

    def test_unparseable_value_is_a_mismatch(self):
        document_set = _document_set(export_declaration=_doc(value="N/A"))
        report = reconcile_document_dicts(document_set)
        assert FindingCode.FIELD_MISMATCH in report.codes()

    def test_all_documents_absent_skips_rules(self):
        assert reconcile_document_dicts({}).ok


class TestWeightUnits:
    def test_identical_mass_in_different_units_passes(self):
        document_set = _document_set(
            bill_of_lading=_doc(weight="110", weight_unit="KG"),
            airway_bill=_doc(weight="242.508", weight_unit="LBS"),
        )
        assert reconcile_document_dicts(document_set).ok

    def test_same_number_in_different_units_fails(self):
        document_set = _document_set(
            commercial_invoice=_doc(weight="100", weight_unit="KGS"),
            packing_list=_doc(weight="100", weight_unit="LBS"),
        )
        report = reconcile_document_dicts(document_set)
        assert FindingCode.FIELD_MISMATCH in report.codes()
        mismatch = next(f for f in report.findings if f.code is FindingCode.FIELD_MISMATCH)
        assert "KG" in mismatch.message

    def test_tonnes_and_grams_convert(self):
        document_set = _document_set(
            commercial_invoice=_doc(weight="1", weight_unit="MT"),
            packing_list=_doc(weight="1000", weight_unit="KG"),
            bill_of_lading=_doc(weight="1000000", weight_unit="G"),
            export_declaration=_doc(weight="1", weight_unit="TONNE"),
        )
        assert reconcile_document_dicts(document_set).ok

    def test_unit_embedded_in_the_value_is_accepted(self):
        document_set = _document_set(
            commercial_invoice=_doc(weight="110 KGS", weight_unit=None),
            packing_list=_doc(weight="110 KG", weight_unit=None),
        )
        assert reconcile_document_dicts(document_set).ok

    def test_weight_without_a_unit_is_flagged(self):
        document_set = _document_set(
            bill_of_lading=_doc(weight="110.000", weight_unit=None),
        )
        report = reconcile_document_dicts(document_set)
        assert FindingCode.MISSING_WEIGHT_UNIT in report.codes()
        finding = next(
            finding
            for finding in report.findings
            if finding.code is FindingCode.MISSING_WEIGHT_UNIT
        )
        assert finding.documents == ["bill_of_lading"]

    def test_unknown_unit_is_flagged(self):
        document_set = _document_set(packing_list=_doc(weight="110", weight_unit="STONE"))
        report = reconcile_document_dicts(document_set)
        assert FindingCode.MISSING_WEIGHT_UNIT in report.codes()


class TestDocumentTaxonomy:
    def test_field_map_covers_the_nine_canonical_documents(self):
        from apps.compliance.rules.base import DOCUMENT_FIELD_MAP, DOCUMENT_KEYS
        from apps.documents.taxonomy import CANONICAL_DOCUMENT_TYPES

        assert DOCUMENT_KEYS == CANONICAL_DOCUMENT_TYPES
        assert len(DOCUMENT_KEYS) == 9
        assert DOCUMENT_FIELD_MAP["commercial_invoice"] == (
            "hs_code",
            "product_name",
            "quantity",
            "unit_price",
            "value",
            "currency",
            "weight",
            "weight_unit",
            "freight_amount",
            "shipper_name",
            "consignee_name",
        )
        assert DOCUMENT_FIELD_MAP["packing_list"] == (
            "hs_code",
            "product_name",
            "quantity",
            "weight",
            "weight_unit",
            "package_count",
        )
        assert DOCUMENT_FIELD_MAP["bill_of_lading"] == (
            "product_name",
            "weight",
            "weight_unit",
            "container_number",
            "shipper_name",
            "consignee_name",
        )
        assert DOCUMENT_FIELD_MAP["airway_bill"] == (
            "product_name",
            "weight",
            "weight_unit",
            "shipper_name",
            "consignee_name",
        )
        assert DOCUMENT_FIELD_MAP["export_declaration"] == (
            "hs_code",
            "product_name",
            "quantity",
            "weight",
            "weight_unit",
            "value",
            "currency",
        )
        assert DOCUMENT_FIELD_MAP["freight_invoice"] == (
            "freight_amount",
            "currency",
            "prepaid_or_collect",
        )

    def test_packing_list_is_never_aliased_to_export_declaration(self):
        from apps.compliance.rules.base import DOCUMENT_KEY_ALIASES

        assert "packing_list" not in DOCUMENT_KEY_ALIASES
        assert canonical_document_type("packing_list") == "packing_list"
        assert canonical_document_type("export_declaration") == "export_declaration"

        # A packing list and an export declaration are compared as two
        # documents, so a disagreement between them is reported, not merged.
        document_set = {
            "commercial_invoice": _doc(),
            "packing_list": _doc(weight="90", weight_unit="KG"),
            "export_declaration": _doc(weight="110", weight_unit="KG"),
        }
        report = reconcile_document_dicts(document_set)
        assert FindingCode.FIELD_MISMATCH in report.codes()

    def test_hs_code_length_difference_is_a_hard_fail(self):
        document_set = _document_set(export_declaration=_doc(hs_code="847150000"))
        report = reconcile_document_dicts(document_set)
        assert FindingCode.FIELD_MISMATCH in report.codes()
        mismatch = next(f for f in report.findings if f.code is FindingCode.FIELD_MISMATCH)
        assert "agree exactly" in mismatch.message

    def test_single_document_fields_are_never_cross_checked(self):
        document_set = _document_set(
            commercial_invoice=_doc(unit_price="2.5000", incoterms="FOB"),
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
        )
        report = reconcile_document_dicts(document_set)
        assert report.ok
        assert FindingCode.FIELD_MISSING not in report.codes()

    def test_legacy_document_keys_are_aliased(self):
        document_set = {
            "invoice": _doc(),
            "airway_bill": _doc(),
            "draft_bl": _doc(),
        }
        assert reconcile_document_dicts(document_set).ok
        assert canonical_document_type("draft_bl") == "bill_of_lading"
        assert canonical_document_type("invoice") == "commercial_invoice"
