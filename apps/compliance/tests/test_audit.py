"""Tests for CheckResult audit records over compliance runs."""

import json
from dataclasses import asdict
from datetime import UTC, datetime

from apps.compliance.rules.acd_v1 import RULES_VERSION
from apps.compliance.rules.audit import (
    CheckResult,
    hash_document_fields,
    run_cross_field_audit,
)
from apps.compliance.rules.base import FindingCode

CHECKED_AT = datetime(2026, 8, 3, 9, 30, tzinfo=UTC)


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
    document_set = {
        "commercial_invoice": overrides.pop("commercial_invoice", _doc()),
        "packing_list": overrides.pop("packing_list", _doc()),
        "bill_of_lading": overrides.pop("bill_of_lading", _doc()),
        "airway_bill": overrides.pop("airway_bill", _doc()),
        "export_declaration": overrides.pop("export_declaration", _doc()),
        "certificate_of_origin": overrides.pop("certificate_of_origin", _doc()),
        "freight_invoice": overrides.pop(
            "freight_invoice",
            {"freight_amount": "500.00", "currency": "USD"},
        ),
    }
    document_set.update(overrides)
    return document_set


class TestCheckResultShape:
    def test_matching_run_records_pass_with_no_failures(self):
        result = run_cross_field_audit(_document_set(), checked_at=CHECKED_AT)
        assert isinstance(result, CheckResult)
        assert result.rules_version == RULES_VERSION == "acd_v1"
        assert result.checked_at == CHECKED_AT
        assert result.passed is True
        assert result.failures == []

    def test_input_documents_carry_hashes_for_every_document(self):
        result = run_cross_field_audit(_document_set(), checked_at=CHECKED_AT)
        assert set(result.input_documents) == {
            "commercial_invoice",
            "packing_list",
            "bill_of_lading",
            "airway_bill",
            "export_declaration",
            "certificate_of_origin",
            "freight_invoice",
        }
        for value in result.input_documents.values():
            assert len(value) == 64
            int(value, 16)  # hex SHA-256 digest

    def test_field_values_echo_the_extraction_inputs(self):
        document_set = _document_set()
        result = run_cross_field_audit(document_set, checked_at=CHECKED_AT)
        assert result.field_values == document_set

    def test_document_ids_override_hashes_when_supplied(self):
        document_set = _document_set()
        ids = {"commercial_invoice": "doc-inv-42", "export_declaration": "doc-pl-42"}
        result = run_cross_field_audit(document_set, checked_at=CHECKED_AT, document_ids=ids)
        assert result.input_documents["commercial_invoice"] == "doc-inv-42"
        assert result.input_documents["export_declaration"] == "doc-pl-42"
        assert result.input_documents["bill_of_lading"] == hash_document_fields(
            document_set["bill_of_lading"]
        )

    def test_serializes_to_json_for_storage(self):
        result = run_cross_field_audit(_document_set(), checked_at=CHECKED_AT)
        payload = json.loads(json.dumps(asdict(result), default=str))
        assert payload["rules_version"] == "acd_v1"
        assert payload["passed"] is True
        assert payload["input_documents"]["commercial_invoice"]
        assert payload["field_values"]["commercial_invoice"]["hs_code"] == "8471500000"


class TestAuditFailures:
    def test_mismatch_records_failure_and_passes_false(self):
        document_set = _document_set(export_declaration=_doc(hs_code="8471400000"))
        result = run_cross_field_audit(document_set, checked_at=CHECKED_AT)
        assert result.passed is False
        # HS codes span the invoice, packing list, and export declaration, so
        # the odd document is reported against both of its peers.
        assert {failure.code for failure in result.failures} == {FindingCode.MISMATCH.value}
        failure = result.failures[0]
        assert "hs_code" in failure.message
        assert "export_declaration" in failure.documents
        assert set(failure.documents) <= {
            "commercial_invoice",
            "packing_list",
            "export_declaration",
        }
        assert result.field_values["export_declaration"]["hs_code"] == "8471400000"

    def test_missing_field_is_recorded_as_failure(self):
        invoice = _doc()
        invoice.pop("currency")
        result = run_cross_field_audit(
            _document_set(commercial_invoice=invoice),
            checked_at=CHECKED_AT,
        )
        assert result.passed is False
        assert FindingCode.MISSING_FIELD.value in [failure.code for failure in result.failures]

    def test_hash_changes_when_extracted_fields_change(self):
        before = hash_document_fields(_doc())
        after = hash_document_fields(_doc(value="31000.06"))
        assert before != after
        assert hash_document_fields(_doc()) == before


class TestTimestampDefaults:
    def test_checked_at_defaults_to_aware_utc_now(self):
        before = datetime.now(UTC)
        result = run_cross_field_audit(_document_set())
        after = datetime.now(UTC)
        assert result.checked_at.tzinfo is not None
        assert before <= result.checked_at <= after
