"""Tests for the standardized extractor stack and its contract split."""

import json
from decimal import Decimal
from io import StringIO
from pathlib import Path

import pytest
from django.core.management import call_command
from django.test import override_settings

from apps.compliance.rules.acd_v1 import ACD_V1_RULE_SET
from apps.compliance.rules.base import FindingCode
from apps.compliance.rules.registry import reconcile_document_dicts
from apps.compliance.services.checker import run_check
from apps.documents.extractors.base import (
    ExtractedField,
    ExtractionResult,
    ExtractionResultDataclass,
    FieldExtraction,
)
from apps.documents.extractors.fallback_extractor import RegexExtractor
from apps.documents.extractors.llm_extractor import (
    DEFAULT_PROMPT,
    FORBIDDEN_PROMPT_TERMS,
    MALFORMED_JSON_FALLBACK_ERROR,
    LlmExtractor,
    build_prompt,
)
from apps.documents.extractors.schema import (
    DOCUMENT_SCHEMAS,
    schema_for,
    validate_rule_schema_alignment,
)
from apps.documents.services.pipeline import (
    PdfFallbackExtractor,
    extract_document,
    extract_documents,
    mark_for_manual_entry,
)
from apps.documents.services.validation import compare_extraction
from apps.documents.tests.test_extraction import _pdf_bytes

FIXTURE_DIR = Path(__file__).parent / "fixtures"

INVOICE_PAGES = [
    "\n".join(
        [
            "Invoice Number: INV-2026-001",
            "Product: ETIMS INCOTEX 171",
            "HS Code: 8471500000",
            "Quantity: 10",
            "Unit Price: 2.5000",
            "Incoterm: FOB",
            "Currency: USD",
        ]
    ),
    "\n".join(
        [
            "Total: 31000.00",
            "Gross Weight: 110.000 kg",
            "Freight Amount: 500.00",
            "Shipper Name: ACME TRADERS LTD",
            "Consignee Name: NAIROBI RETAIL LTD",
        ]
    ),
]


def _llm_payload(**field_overrides):
    payload = {
        "hs_code": {
            "value": "8471500000",
            "confidence": 0.98,
            "page_number": 1,
            "source_snippet": "HS Code: 8471500000",
        },
        "product_name": {
            "value": "ETIMS INCOTEX 171",
            "confidence": 0.95,
            "page_number": 1,
            "source_snippet": "Product: ETIMS INCOTEX 171",
        },
        "value": {
            "value": "31000.00",
            "confidence": 0.93,
            "page_number": 2,
            "source_snippet": "Total: 31000.00",
        },
        "weight": {
            "value": "110.000",
            "confidence": 0.91,
            "page_number": 2,
            "source_snippet": "Gross Weight: 110.000 kg",
        },
        "currency": {
            "value": "USD",
            "confidence": 0.99,
            "page_number": 1,
            "source_snippet": "Currency: USD",
        },
        "quantity": {
            "value": "10",
            "confidence": 0.94,
            "page_number": 1,
            "source_snippet": "Quantity: 10",
        },
        "unit_price": {
            "value": "2.5000",
            "confidence": 0.93,
            "page_number": 1,
            "source_snippet": "Unit Price: 2.5000",
        },
        "incoterms": {
            "value": "FOB",
            "confidence": 0.92,
            "page_number": 1,
            "source_snippet": "Incoterm: FOB",
        },
        "freight_amount": {
            "value": "500.00",
            "confidence": 0.90,
            "page_number": 2,
            "source_snippet": "Freight Amount: 500.00",
        },
        "shipper_name": {
            "value": "ACME TRADERS LTD",
            "confidence": 0.95,
            "page_number": 2,
            "source_snippet": "Shipper Name: ACME TRADERS LTD",
        },
        "consignee_name": {
            "value": "NAIROBI RETAIL LTD",
            "confidence": 0.95,
            "page_number": 2,
            "source_snippet": "Consignee Name: NAIROBI RETAIL LTD",
        },
        "weight_unit": {
            "value": "KG",
            "confidence": 0.95,
            "page_number": 2,
            "source_snippet": "Gross Weight: 110.000 kg",
        },
    }
    payload.update(field_overrides)
    return json.dumps(payload)


class TestRegexFallback:
    def test_extracts_fields_with_page_and_review_confidence(self):
        result = RegexExtractor().extract("commercial_invoice", INVOICE_PAGES, "doc-inv-1")
        assert result.document_key == "commercial_invoice"
        assert result.document_id == "doc-inv-1"
        values = result.to_field_values()
        assert values == {
            "hs_code": "8471500000",
            "product_name": "ETIMS INCOTEX 171",
            "quantity": "10",
            "unit_price": "2.5000",
            "value": "31000.00",
            "weight": "110.000",
            "weight_unit": "KG",
            "currency": "USD",
            "freight_amount": "500.00",
            "shipper_name": "ACME TRADERS LTD",
            "consignee_name": "NAIROBI RETAIL LTD",
            "incoterms": "FOB",
        }
        assert result.fields["hs_code"].page_number == 1
        assert result.fields["value"].page_number == 2
        assert result.fields["weight"].confidence == Decimal("0.5")
        assert result.fields["hs_code"].source_snippet == "HS Code: 8471500000"
        assert result.needs_review() == [
            "consignee_name",
            "currency",
            "freight_amount",
            "hs_code",
            "incoterms",
            "product_name",
            "quantity",
            "shipper_name",
            "unit_price",
            "value",
            "weight",
            "weight_unit",
        ]

    def test_absent_fields_are_simply_missing(self):
        pages = ["Invoice Number: INV-2026-002", "Currency: USD"]
        result = RegexExtractor().extract("commercial_invoice", pages, "doc-inv-2")
        assert set(result.fields) == {"currency"}
        assert result.missing_fields(
            ("hs_code", "product_name", "value", "weight", "currency")
        ) == ["hs_code", "product_name", "value", "weight"]

    def test_unknown_match_page_is_discarded_and_reported(self, monkeypatch):
        def unknown_page(_pattern, _pages):
            return "8471500000", 0, "HS Code: 8471500000"

        monkeypatch.setattr(RegexExtractor, "_first_match", staticmethod(unknown_page))
        result = RegexExtractor().extract(
            "commercial_invoice",
            ["HS Code: 8471500000"],
            "doc-inv-page-unknown",
        )

        assert result.fields["hs_code"] is None
        assert "page_number unknown for hs_code" in result.errors

    def test_empty_source_snippet_is_discarded_and_logged(self, monkeypatch, caplog):
        def empty_snippet(_pattern, _pages):
            return "8471500000", 1, " "

        monkeypatch.setattr(RegexExtractor, "_first_match", staticmethod(empty_snippet))
        result = RegexExtractor().extract(
            "commercial_invoice",
            ["HS Code: 8471500000"],
            "doc-inv-empty-snippet",
        )

        assert result.fields["hs_code"] is None
        assert "field hs_code discarded: empty source_snippet" in result.errors
        assert "field hs_code discarded: empty source_snippet" in caplog.text

    def test_declared_value_label_wins_over_generic_value(self):
        pages = ["Declared Value: 29999.00", "Value: 1.00"]
        result = RegexExtractor().extract("bill_of_lading", pages, "doc-bl-1")
        assert result.to_field_values()["value"] == "29999.00"

    @pytest.mark.parametrize(
        ("text", "field_name", "expected"),
        [
            ("Tariff Code: 8471500000", "hs_code", "8471500000"),
            ("Commodity: Industrial controller", "product_name", "Industrial controller"),
            ("Total amount: EUR 15,000.00", "value", "15,000.00"),
            ("Gross weight: 1,200.00 kg", "weight", "1,200.00"),
            ("Currency: KES", "currency", "KES"),
            ("Freight Amount: $500.00", "freight_amount", "$500.00"),
        ],
    )
    def test_labeled_heuristics_capture_value_and_source(self, text, field_name, expected):
        result = RegexExtractor().extract("commercial_invoice", [text], "doc-regex")

        assert result.fields[field_name].value == expected
        assert result.fields[field_name].confidence == Decimal("0.5")
        assert result.fields[field_name].source_snippet == text


class TestLlmExtractor:
    def test_parses_provider_payload_with_confidences_and_pages(self):
        extractor = LlmExtractor(transport=lambda _text: _llm_payload())
        result = extractor.extract("commercial_invoice", INVOICE_PAGES, "doc-inv-3")
        assert result.to_field_values()["hs_code"] == "8471500000"
        assert result.fields["value"].page_number == 2
        assert result.fields["hs_code"].confidence == Decimal("0.98")
        assert result.fields["hs_code"].source_snippet == "HS Code: 8471500000"
        assert result.fields["hs_code"].page_number == 1

    def test_missing_source_snippet_discards_field_and_records_error(self):
        payload = _llm_payload(
            hs_code={
                "value": "8471500000",
                "confidence": 0.98,
                "page_number": 1,
                "source_snippet": "",
            }
        )
        result = LlmExtractor(transport=lambda _text: payload).extract(
            "commercial_invoice",
            INVOICE_PAGES,
            "doc-inv-no-snippet",
        )

        assert result.fields["hs_code"] is None
        assert "Field hs_code discarded: missing source_snippet or page_number" in result.errors
        assert result.to_field_values()["hs_code"] is None

    def test_invalid_page_number_discards_field_and_records_error(self):
        payload = _llm_payload(
            hs_code={
                "value": "8471500000",
                "confidence": 0.98,
                "page_number": 0,
                "source_snippet": "HS Code: 8471500000",
            }
        )
        result = LlmExtractor(transport=lambda _text: payload).extract(
            "commercial_invoice",
            INVOICE_PAGES,
            "doc-inv-no-page",
        )

        assert result.fields["hs_code"] is None
        assert "Field hs_code discarded: missing source_snippet or page_number" in result.errors
        assert result.to_field_values()["hs_code"] is None

    def test_prompt_is_document_specific_and_extraction_only(self):
        prompt = build_prompt("bill_of_lading")
        assert "bill_of_lading" in prompt
        assert "weight_unit" in prompt
        assert "Do not guess or infer" in prompt
        assert "Do not evaluate" in prompt
        for term in FORBIDDEN_PROMPT_TERMS:
            assert term not in prompt.lower()

    def test_low_confidence_fields_are_flagged_for_review_only(self):
        payload = _llm_payload(
            hs_code={
                "value": "8471500000",
                "confidence": 0.42,
                "page_number": 1,
                "source_snippet": "HS Code: 8471500000",
            }
        )
        extractor = LlmExtractor(transport=lambda _text: payload)
        result = extractor.extract("commercial_invoice", INVOICE_PAGES, "doc-inv-4")
        assert result.needs_review() == ["hs_code"]
        # Confidence never removes the value from the engine-facing mapping.
        assert result.to_field_values()["hs_code"] == "8471500000"

    def test_transport_failure_falls_back_to_regex(self):
        def broken(_text):
            raise RuntimeError("provider unavailable")

        extractor = LlmExtractor(transport=broken, fallback=RegexExtractor())
        result = extractor.extract("commercial_invoice", INVOICE_PAGES, "doc-inv-5")
        assert result.fields["weight"].confidence == Decimal("0.5")

    def test_missing_api_key_uses_default_regex_fallback(self):
        extractor = LlmExtractor()
        result = extractor.extract("commercial_invoice", INVOICE_PAGES, "doc-inv-6")

        assert result.fields["hs_code"].confidence == Decimal("0.5")
        assert any("no API key configured" in error for error in result.errors)

    def test_prompt_carries_no_comparison_vocabulary(self):
        lowered = DEFAULT_PROMPT.lower()
        for term in FORBIDDEN_PROMPT_TERMS:
            assert term not in lowered
        with pytest.raises(ValueError, match="comparison vocabulary"):
            LlmExtractor(
                transport=lambda _text: "{}",
                prompt="Compare the fields and flag any mismatch.",
            )

    def test_empty_values_are_dropped_from_payload(self):
        payload = _llm_payload(
            value={"value": "", "confidence": 0.9, "page_number": 2, "source_snippet": ""}
        )
        extractor = LlmExtractor(transport=lambda _text: payload)
        result = extractor.extract("commercial_invoice", ["Currency: USD"], "doc-inv-7")
        assert result.fields["value"] is None
        assert result.to_field_values()["value"] is None


class TestEngineContract:
    def test_rule_engine_is_confidence_blind(self):
        full = {
            "hs_code": "8471500000",
            "product_name": "ETIMS INCOTEX 171",
            "value": "31000.00",
            "weight": "110.000",
            "weight_unit": "KG",
            "currency": "USD",
            "shipper_name": "ACME TRADERS LTD",
            "consignee_name": "NAIROBI RETAIL LTD",
        }

        def result_for(document_key, document_id, hs_confidence):
            fields = {
                name: FieldExtraction(
                    value=value,
                    confidence=Decimal("0.99"),
                    page_number=1,
                    document_id=document_id,
                    source_snippet=f"{name}: {value}",
                )
                for name, value in full.items()
            }
            fields["hs_code"] = FieldExtraction(
                value=full["hs_code"],
                confidence=hs_confidence,
                page_number=1,
                document_id=document_id,
                source_snippet=f"HS Code: {full['hs_code']}",
            )
            return ExtractionResult(
                document_key=document_key,
                document_id=document_id,
                fields=fields,
            )

        low = result_for("commercial_invoice", "doc-inv-low", Decimal("0.10"))
        high = result_for("bill_of_lading", "doc-bl-high", Decimal("0.99"))
        assert low.needs_review() == ["hs_code"]
        document_set = {
            low.document_key: low.to_field_values(),
            high.document_key: high.to_field_values(),
        }
        report = reconcile_document_dicts(document_set)
        assert report.ok

    def test_engine_runs_on_low_confidence_mismatch(self):
        document_set = {
            "commercial_invoice": {"hs_code": "8471500000"},
            "export_declaration": {"hs_code": "8471400000"},
        }
        report = reconcile_document_dicts(document_set)
        assert FindingCode.FIELD_MISMATCH in report.codes()


class TestLlmBoundaries:
    def _doc_values(self):
        return {
            "hs_code": "8471500000",
            "product_name": "ETIMS INCOTEX 171",
            "quantity": "10",
            "value": "31000.00",
            "weight": "110.000",
            "weight_unit": "KG",
            "currency": "USD",
            "shipper_name": "ACME TRADERS LTD",
            "consignee_name": "NAIROBI RETAIL LTD",
        }

    def test_prompt_never_asks_for_consistency_or_verdicts(self):
        lowered = DEFAULT_PROMPT.lower()
        for term in FORBIDDEN_PROMPT_TERMS:
            assert term not in lowered

    def test_prompt_guard_rejects_decision_vocabulary(self):
        with pytest.raises(ValueError, match="comparison vocabulary"):
            LlmExtractor(
                transport=lambda _text: "{}",
                prompt="Decide whether the documents are consistent.",
            )

    def test_malformed_json_runs_fallback(self, caplog):
        extractor = LlmExtractor(
            transport=lambda _text: "{not json",
            fallback=RegexExtractor(),
        )
        result = extractor.extract("commercial_invoice", INVOICE_PAGES, "doc-b-1")
        assert result.fields["hs_code"].confidence == Decimal("0.5")
        assert result.review_label() == "needs human review"
        assert MALFORMED_JSON_FALLBACK_ERROR in result.errors
        assert "LLM returned malformed JSON" in caplog.text

    def test_missing_expected_fields_run_fallback(self):
        payload = _llm_payload()
        payload = json.loads(payload)
        payload.pop("currency")
        extractor = LlmExtractor(
            transport=lambda _text: json.dumps(payload),
            fallback=RegexExtractor(),
        )
        result = extractor.extract("commercial_invoice", INVOICE_PAGES, "doc-b-2")
        assert result.fields["currency"].value == "USD"
        assert result.fields["currency"].confidence == Decimal("0.5")

    def test_incomplete_llm_result_uses_fallback(self):
        payload = _llm_payload()
        payload = json.loads(payload)
        for name in ("quantity", "unit_price", "incoterms"):
            payload.pop(name, None)
        extractor = LlmExtractor(transport=lambda _text: json.dumps(payload))
        result = extractor.extract(
            "commercial_invoice",
            ["HS Code: 8471500000", "Currency: USD"],
            "doc-b-3",
        )
        assert result.is_complete() is False
        assert result.review_label() == ("extraction incomplete — manual review required")
        assert result.fields["hs_code"].confidence == Decimal("0.5")
        assert "LLM extraction incomplete; fallback used." in result.errors

    def test_incomplete_low_confidence_llm_result_uses_fallback(self):
        payload = _llm_payload(
            hs_code={
                "value": "8471500000",
                "confidence": 0.30,
                "page_number": 1,
                "source_snippet": "HS Code: 8471500000",
            }
        )
        payload = json.loads(payload)
        for name in ("quantity", "unit_price", "incoterms"):
            payload.pop(name, None)
        extractor = LlmExtractor(transport=lambda _text: json.dumps(payload))
        result = extractor.extract(
            "commercial_invoice",
            ["HS Code: 8471500000", "Currency: USD"],
            "doc-b-4",
        )
        assert result.is_complete() is False
        assert result.review_label() == "extraction incomplete — manual review required"
        assert result.fields["hs_code"].confidence == Decimal("0.5")

    def test_non_canonical_payload_keys_are_ignored(self):
        payload = json.loads(_llm_payload())
        payload["consistent"] = True
        payload["verdict"] = "pass"
        extractor = LlmExtractor(transport=lambda _text: json.dumps(payload))
        result = extractor.extract("commercial_invoice", INVOICE_PAGES, "doc-b-5")
        assert "consistent" not in result.fields
        assert "verdict" not in result.fields
        assert result.to_field_values()["hs_code"] == "8471500000"

    def test_pass_fail_comes_from_rules_not_the_model(self):
        agreeing = {
            "commercial_invoice": self._doc_values(),
            "export_declaration": self._doc_values(),
            "bill_of_lading": self._doc_values(),
        }
        disagreeing = {
            **agreeing,
            "export_declaration": {**self._doc_values(), "hs_code": "8471400000"},
        }
        assert reconcile_document_dicts(agreeing).ok is True
        report = reconcile_document_dicts(disagreeing)
        assert report.ok is False


def test_missing_fields_defaults_to_document_field_map():
    pages = ["Currency: USD"]
    result = RegexExtractor().extract("commercial_invoice", pages, "doc-inv-map")
    assert result.missing_fields() == [
        "hs_code",
        "product_name",
        "quantity",
        "unit_price",
        "value",
        "shipper_name",
        "consignee_name",
        "weight",
        "weight_unit",
        "freight_amount",
    ]
    assert result.missing_fields(("currency",)) == []


def test_document_schema_definitions():
    invoice = schema_for("commercial_invoice")
    assert "hs_code" in invoice.required_fields
    assert "shipper_name" in invoice.required_fields
    assert invoice.field_map["hs_code"] == {"type": "str", "required": True}
    assert invoice.field_map["value"]["type"] == "float"
    assert invoice.field_map["incoterms"] == {"type": "str", "required": False}

    bill_of_lading = schema_for("bill_of_lading")
    assert "hs_code" not in bill_of_lading.field_map
    assert "value" not in bill_of_lading.field_map
    assert bill_of_lading.field_map["weight_unit"] == {"type": "str", "required": True}

    freight = schema_for("freight_invoice")
    assert freight.field_map["freight_amount"] == {"type": "float", "required": True}


def test_acd_rule_fields_align_with_extraction_schemas():
    contradictions = validate_rule_schema_alignment(ACD_V1_RULE_SET.rules)
    assert contradictions == ()

    from apps.documents.taxonomy import CANONICAL_DOCUMENT_TYPES

    assert tuple(DOCUMENT_SCHEMAS) == CANONICAL_DOCUMENT_TYPES
    assert "hs_code" not in DOCUMENT_SCHEMAS["bill_of_lading"].required_fields


def test_pdf_pipeline_returns_field_dictionary(tmp_path):
    pdf = tmp_path / "invoice.pdf"
    pdf.write_bytes(
        _pdf_bytes(
            [
                INVOICE_PAGES[0].split("\n"),
                INVOICE_PAGES[1].split("\n"),
            ]
        )
    )

    result = extract_document(
        pdf,
        "commercial_invoice",
        "doc-inv-pipeline",
        extractor=RegexExtractor(),
    )

    assert result.document_type == "commercial_invoice"
    assert result.extractor_used == "fallback"
    assert result.raw_text is not None
    assert result.to_field_values()["hs_code"] == "8471500000"
    assert result.to_field_values()["currency"] == "USD"


def test_pdf_pipeline_uses_llm_when_api_key_is_configured(tmp_path, monkeypatch):
    pdf = tmp_path / "invoice.pdf"
    pdf.write_bytes(_pdf_bytes([INVOICE_PAGES[0].split("\n"), INVOICE_PAGES[1].split("\n")]))
    calls = []

    def llm_factory(api_key, model, fallback):
        assert api_key == "test-key"
        assert model == "test-model"
        return LlmExtractor(
            api_key=api_key,
            model=model,
            transport=lambda text: calls.append(text) or _llm_payload(),
            fallback=fallback,
        )

    monkeypatch.setattr("apps.documents.services.pipeline.LlmExtractor", llm_factory)
    with override_settings(AI_API_KEY="test-key", AI_MODEL="test-model"):
        result = extract_document(pdf, "commercial_invoice")

    assert result.extractor_used == "llm"
    assert result.fields["hs_code"].method == "llm"
    assert result.fields["hs_code"].source_snippet == "HS Code: 8471500000"
    assert len(calls) == 1


def test_good_invoice_fixture_has_high_confidence_llm_extraction(monkeypatch):
    def llm_factory(api_key, model, fallback):
        return LlmExtractor(
            api_key=api_key,
            model=model,
            transport=lambda _text: _llm_payload(),
            fallback=fallback,
        )

    monkeypatch.setattr("apps.documents.services.pipeline.LlmExtractor", llm_factory)
    with override_settings(AI_API_KEY="test-key", AI_MODEL="test-model"):
        result = extract_document(FIXTURE_DIR / "commercial_invoice_good.pdf", "commercial_invoice")

    assert result.fields["hs_code"].value == "8471500000"
    assert result.fields["hs_code"].confidence > 0.8
    assert result.extractor_used == "llm"


def test_pdf_without_text_layer_returns_manual_review_error(tmp_path):
    pdf = tmp_path / "scanned.pdf"
    pdf.write_bytes(_pdf_bytes([[]]))

    result = extract_document(pdf, "commercial_invoice", allow_manual_fallback=False)

    assert result.fields == {}
    assert result.raw_text is None
    assert result.extractor_used == "none"
    assert result.errors == ["PDF text extraction failed; may be scanned image"]


@override_settings(AI_API_KEY=None)
def test_scanned_invoice_fixture_skips_extraction():
    result = extract_document(
        FIXTURE_DIR / "commercial_invoice_scanned.pdf",
        "commercial_invoice",
        allow_manual_fallback=False,
    )

    assert result.extractor_used == "none"
    assert "scanned" in result.errors[0]


def test_scanned_invoice_can_be_routed_to_manual_entry():
    result = extract_document(
        FIXTURE_DIR / "commercial_invoice_scanned.pdf",
        "commercial_invoice",
    )

    assert result.extractor_used == "manual"
    assert result.errors == ["PDF text extraction failed; may be scanned image"]
    assert result.fields
    assert all(field.value is None and field.confidence == 0.0 for field in result.fields.values())


def test_mark_for_manual_entry_creates_null_fields_with_reason():
    result = mark_for_manual_entry("freight_invoice", "supplier document unreadable")

    assert result.extractor_used == "manual"
    assert result.errors == ["supplier document unreadable"]
    assert set(result.fields) == set(schema_for("freight_invoice").field_map)
    assert all(field.value is None and field.confidence == 0.0 for field in result.fields.values())


def test_empty_text_layer_can_disable_manual_fallback():
    result = extract_document(
        FIXTURE_DIR / "commercial_invoice_scanned.pdf",
        "commercial_invoice",
        allow_manual_fallback=False,
    )

    assert result.extractor_used == "none"
    assert result.fields == {}
    assert "scanned" in result.errors[0]


@override_settings(AI_API_KEY=None)
def test_freight_invoice_missing_amount_is_not_guessed():
    result = extract_document(
        FIXTURE_DIR / "freight_invoice_missing_amount.pdf",
        "freight_invoice",
    )

    assert result.extractor_used == "fallback"
    assert result.fields.get("freight_amount") is None
    assert result.to_field_values().get("freight_amount") is None


@override_settings(AI_API_KEY=None)
def test_fallback_fixtures_use_regex_confidence():
    invoice = extract_document(
        FIXTURE_DIR / "commercial_invoice_good.pdf",
        "commercial_invoice",
    )
    freight = extract_document(
        FIXTURE_DIR / "freight_invoice_good.pdf",
        "freight_invoice",
    )

    assert invoice.extractor_used == freight.extractor_used == "fallback"
    assert invoice.fields["hs_code"].confidence == 0.5
    assert freight.fields["freight_amount"].confidence == 0.5


def test_four_fixture_documents_feed_the_checker(monkeypatch):
    documents = {
        "commercial_invoice": FIXTURE_DIR / "commercial_invoice_good.pdf",
        "export_declaration": FIXTURE_DIR / "export_declaration_good.pdf",
        "bill_of_lading": FIXTURE_DIR / "draft_bl_good.pdf",
        "packing_list": FIXTURE_DIR / "packing_list_good.pdf",
        "freight_invoice": FIXTURE_DIR / "freight_invoice_good.pdf",
    }
    expected_fields = {
        "commercial_invoice": {
            "hs_code": "8471500000",
            "product_name": "ETIMS INCOTEX 171",
            "quantity": "10",
            "unit_price": "1500.00",
            "value": "15000.00",
            "currency": "USD",
            "weight": "1200.00",
            "weight_unit": "KG",
            "freight_amount": "500.00",
            "shipper_name": "ACME TRADERS LTD",
            "consignee_name": "NAIROBI RETAIL LTD",
        },
        "export_declaration": {
            "hs_code": "8471500000",
            "product_name": "ETIMS INCOTEX 171",
            "quantity": "10",
            "weight": "1200.00",
            "weight_unit": "KG",
            "value": "15000.00",
            "currency": "USD",
        },
        "packing_list": {
            "hs_code": "8471500000",
            "product_name": "ETIMS INCOTEX 171",
            "quantity": "10",
            "weight": "1200.00",
            "weight_unit": "KG",
        },
        "bill_of_lading": {
            "product_name": "ETIMS INCOTEX 171",
            "weight": "1200.00",
            "weight_unit": "KG",
            "shipper_name": "ACME TRADERS LTD",
            "consignee_name": "NAIROBI RETAIL LTD",
        },
        "freight_invoice": {
            "freight_amount": "500.00",
            "currency": "USD",
        },
    }
    payloads = {
        document_type: json.dumps(
            {
                name: {
                    "value": value,
                    "confidence": 0.96,
                    "page_number": 1,
                    "source_snippet": f"{name}: {value}",
                }
                for name, value in fields.items()
            }
        )
        for document_type, fields in expected_fields.items()
    }
    calls = []

    class FixtureLlmExtractor(LlmExtractor):
        def extract(self, document_key, pages, document_id):
            calls.append(document_key)
            self.transport = lambda _text: payloads[document_key]
            return super().extract(document_key, pages, document_id)

    monkeypatch.setattr(
        "apps.documents.services.pipeline.LlmExtractor",
        lambda api_key, model, fallback: FixtureLlmExtractor(
            api_key=api_key,
            model=model,
            fallback=fallback,
        ),
    )

    def extract_bundle():
        return {
            document_type: extract_document(pdf_path, document_type).to_field_values()
            for document_type, pdf_path in documents.items()
        }

    with override_settings(AI_API_KEY="test-key", AI_MODEL="test-model"):
        passing_documents = extract_bundle()
        assert run_check(passing_documents).passed is True

        mismatched_export = dict(expected_fields["export_declaration"])
        mismatched_export["hs_code"] = "847150000"
        payloads["export_declaration"] = json.dumps(
            {
                name: {
                    "value": value,
                    "confidence": 0.96,
                    "page_number": 1,
                    "source_snippet": f"{name}: {value}",
                }
                for name, value in mismatched_export.items()
            }
        )
        failing_documents = extract_bundle()

    assert run_check(failing_documents).passed is False
    assert calls == list(documents) * 2


def test_extract_documents_maps_multiple_pdfs(tmp_path):
    pdf = tmp_path / "invoice.pdf"
    pdf.write_bytes(_pdf_bytes([INVOICE_PAGES[0].split("\n"), INVOICE_PAGES[1].split("\n")]))

    extracted = extract_documents(
        {"commercial_invoice": pdf},
        {"commercial_invoice": "doc-inv-42"},
        extractor=RegexExtractor(),
    )

    assert extracted["commercial_invoice"]["hs_code"] == "8471500000"


def test_field_confidence_is_per_field_and_not_a_checker_gate():
    fields = {
        "hs_code": ExtractedField(
            value="8471500000",
            confidence=0.95,
            source_snippet="HS Code: 8471500000",
            page_number=1,
            method="llm",
        ),
        "weight": ExtractedField(
            value="1200.00",
            confidence=0.40,
            source_snippet="Gross Weight: 1200.00",
            page_number=1,
            method="llm",
        ),
    }
    result = ExtractionResultDataclass(
        document_type="commercial_invoice",
        fields=fields,
        extractor_used="llm",
    )

    assert result.needs_review() == ["weight"]
    assert result.fields["hs_code"].source_snippet == "HS Code: 8471500000"
    assert result.fields["hs_code"].page_number == 1
    assert result.to_field_values() == {
        "hs_code": "8471500000",
        "weight": "1200.00",
    }


@override_settings(AI_API_KEY=None)
def test_compare_extraction_reports_known_fixture_counts():
    actual = extract_document(
        FIXTURE_DIR / "commercial_invoice_good.pdf",
        "commercial_invoice",
    )

    report = compare_extraction(
        {"hs_code": "8471500000", "freight_amount": "500.00"},
        actual,
    )

    assert report.total_fields == 2
    assert report.passed_fields == 2
    assert report.failed_fields == 0
    assert report.failures == []
    assert report.missing_snippets == []
    assert report.missing_pages == []


def test_compare_extraction_counts_missing_audit_metadata():
    actual = mark_for_manual_entry("commercial_invoice", "no fields found")

    report = compare_extraction({"hs_code": "8471500000"}, actual)

    assert report.total_fields == 1
    assert report.passed_fields == 0
    assert report.failed_fields == 1
    assert report.missing_snippets == ["hs_code"]
    assert report.missing_pages == ["hs_code"]


@override_settings(AI_API_KEY=None)
def test_zero_regex_fields_can_be_routed_to_manual_or_left_empty(tmp_path):
    pdf = tmp_path / "unrecognized.pdf"
    pdf.write_bytes(_pdf_bytes([["Supplier-specific layout with no labeled fields"]]))

    manual = extract_document(pdf, "commercial_invoice")
    empty = extract_document(
        pdf,
        "commercial_invoice",
        allow_manual_fallback=False,
    )

    assert manual.extractor_used == "manual"
    assert manual.errors == ["Automated extraction failed; manual entry required"]
    assert empty.extractor_used == "fallback"
    assert empty.fields == {}
    assert empty.errors == []


@override_settings(AI_API_KEY=None)
def test_validate_extraction_management_command_prints_report(tmp_path):
    pdf_path = tmp_path / "commercial_invoice_sample.pdf"
    pdf_path.write_bytes((FIXTURE_DIR / "commercial_invoice_good.pdf").read_bytes())
    pdf_path.with_suffix(".expected.json").write_text(
        json.dumps(
            {
                "document_type": "commercial_invoice",
                "fields": {
                    "hs_code": "8471500000",
                    "freight_amount": "500.00",
                },
            }
        ),
        encoding="utf-8",
    )
    output = StringIO()

    call_command("validate_extraction", directory=tmp_path, stdout=output)

    assert "source_snippet_present" in output.getvalue()
    assert "page_number_present" in output.getvalue()
    assert "Summary: total fields=2, passed=2, failed=0" in output.getvalue()


def test_extracted_field_requires_a_non_empty_snippet_and_valid_page():
    with pytest.raises(ValueError, match="source_snippet is required"):
        ExtractedField(
            value="8471500000",
            confidence=0.95,
            source_snippet="  ",
            page_number=1,
        )
    with pytest.raises(ValueError, match="page_number must be at least 1"):
        ExtractedField(
            value="8471500000",
            confidence=0.95,
            source_snippet="HS Code: 8471500000",
            page_number=0,
        )


def test_pdf_fallback_implements_base_extractor_interface(tmp_path):
    pdf = tmp_path / "invoice.pdf"
    pdf.write_bytes(_pdf_bytes([INVOICE_PAGES[0].split("\n"), INVOICE_PAGES[1].split("\n")]))

    result = PdfFallbackExtractor().extract(str(pdf), "commercial_invoice")

    assert isinstance(result, ExtractionResultDataclass)
    assert result.extractor_used == "fallback"
    assert result.fields["hs_code"].confidence == 0.5
    assert result.fields["hs_code"].method == "regex"
    assert result.fields["hs_code"].source_snippet is not None
