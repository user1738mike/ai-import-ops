"""Classification: keyword verdicts, confidence bands, and no invention."""

from __future__ import annotations

import pytest

from apps.inbox.services import classification
from apps.inbox.services.classification import (
    CLASSIFY_PROMPT,
    Classification,
    classify_path,
    classify_text,
    confidence_from_scores,
    score_text,
)
from apps.inbox.tests.pdf_builder import build_pdf


def test_a_bill_of_lading_names_itself_and_is_confident(tmp_path):
    path = tmp_path / "bill-of-lading.pdf"
    path.write_bytes(
        build_pdf(
            [
                "BILL OF LADING",
                "B/L No: MSCU9048210",
                "Port of Loading: CNSHA",
                "Port of Discharge: KEMBA",
                "Vessel: MSC ISABELLA",
            ]
        )
    )

    verdict = classify_path(path, "bill-of-lading.pdf")

    assert verdict.document_type == "bill_of_lading"
    assert verdict.confidence is not None
    assert verdict.confidence >= 0.8
    assert verdict.method == "heuristic"


def test_a_packing_list_scores_above_a_commercial_invoice():
    text = "PACKING LIST\nCartons: 40\nGross Weight: 1200 KG\nPackages: 40"

    verdict = classify_text(text, "packing.pdf")

    assert verdict.document_type == "packing_list"
    assert verdict.confidence is not None and 0.5 <= verdict.confidence <= 1.0


def test_a_document_with_no_signal_is_unclassified_not_guessed():
    verdict = classify_text("Lorem ipsum dolor sit amet", "scan0001.pdf")

    assert verdict.document_type == ""
    assert verdict.confidence is None
    assert verdict.method == "none"
    assert verdict.is_confident is False


def test_one_strong_hit_is_amber_and_two_clear_the_draft_threshold():
    single = confidence_from_scores({"bill_of_lading": 2.0})
    corroborated = confidence_from_scores({"bill_of_lading": 4.0})

    assert single == ("bill_of_lading", 0.75)
    assert corroborated is not None and corroborated[1] > 0.8


def test_a_runner_up_lowers_the_score():
    confident = confidence_from_scores({"packing_list": 3.0})
    contested = confidence_from_scores({"packing_list": 3.0, "commercial_invoice": 2.0})

    assert confident is not None and contested is not None
    assert contested[1] < confident[1]


def test_keyword_scoring_reads_the_file_name_too():
    scores = score_text("", "freight_invoice_scan.pdf")

    assert "freight_invoice" in scores


def test_the_classification_prompt_keeps_out_of_judgement(monkeypatch):
    lowered = CLASSIFY_PROMPT.lower()

    for term in ("compare", "mismatch", "tolerance", "verdict", "consistent"):
        assert term not in lowered


def test_model_verdict_is_used_when_a_provider_is_configured(monkeypatch, tmp_path):
    path = tmp_path / "unknown.pdf"
    path.write_bytes(build_pdf(["Some trade paperwork"]))

    monkeypatch.setattr(
        classification,
        "llm_kwargs",
        lambda: {"api_key": "test-key", "model": "test-model"},
    )

    class StubExtractor:
        def __init__(self, **_kwargs):
            pass

        def mark_pages(self, pages):
            return "\n".join(pages)

        def complete(self, _marked, _prompt):
            return '{"document_type": "certificate_of_origin", "confidence": 0.91}'

    monkeypatch.setattr(classification, "LlmExtractor", StubExtractor)

    verdict = classify_path(path, "unknown.pdf")

    assert verdict.document_type == "certificate_of_origin"
    assert verdict.confidence == pytest.approx(0.91)
    assert verdict.method == "model"


def test_a_broken_provider_falls_back_to_keywords(monkeypatch, tmp_path):
    path = tmp_path / "bill.pdf"
    path.write_bytes(build_pdf(["BILL OF LADING", "B/L No: MSCU9048210"]))
    monkeypatch.setattr(classification, "llm_kwargs", lambda: {"api_key": "test-key", "model": "m"})

    class ExplodingExtractor:
        def __init__(self, **_kwargs):
            pass

        def mark_pages(self, pages):
            return ""

        def complete(self, _marked, _prompt):
            raise RuntimeError("provider is down")

    monkeypatch.setattr(classification, "LlmExtractor", ExplodingExtractor)

    verdict = classify_path(path, "bill.pdf")

    assert verdict.method == "heuristic"
    assert verdict.document_type == "bill_of_lading"


def test_an_unreadable_file_is_unclassified_rather_than_fatal(tmp_path):
    path = tmp_path / "broken.pdf"
    path.write_bytes(b"not a pdf at all")

    verdict = classify_path(path, "broken.pdf")

    assert isinstance(verdict, Classification)
    assert verdict.document_type == ""
    assert verdict.confidence is None
