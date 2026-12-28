"""Cloudflare Workers AI provider path, driven through fakes (no network)."""

import json
from decimal import Decimal
from types import SimpleNamespace

import pytest
from django.test import override_settings

from apps.documents.extractors.base import EXPECTED_EXTRACTION_FIELDS
from apps.documents.extractors.fallback_extractor import RegexExtractor
from apps.documents.extractors.llm_extractor import (
    FORBIDDEN_PROMPT_TERMS,
    MALFORMED_JSON_FALLBACK_ERROR,
    LlmExtractor,
    build_prompt,
)
from apps.documents.extractors.schema import schema_for

INVOICE_PAGES = [
    "\n".join(
        [
            "Invoice Number: INV-2026-001",
            "Product: ETIMS INCOTEX 171",
            "HS Code: 8471500000",
            "Quantity: 10",
            "Unit Price: 2.5000",
            "Currency: USD",
        ]
    ),
    "Currency: USD\nTotal: 31000.00\nNet Weight: 110.000 KG",
]


class _StatusError(Exception):
    """Stand-in for openai.APIStatusError as the SDK raises it."""

    def __init__(self, message: str, status: int, headers: dict[str, str] | None = None) -> None:
        super().__init__(message)
        self.status_code = status
        self.response = SimpleNamespace(status_code=status, headers=headers or {})


def _completion_payload() -> str:
    """A complete extraction payload for the commercial-invoice schema."""
    schema = schema_for("commercial_invoice")
    body = {
        field.name: {
            "value": "8471500000" if field.name == "hs_code" else "31000.00",
            "confidence": 0.96,
            "page_number": 1,
            "source_snippet": "HS Code: 8471500000",
        }
        for field in schema.fields
    }
    for name in schema.required_fields:
        body.setdefault(
            name,
            {
                "value": "31000.00",
                "confidence": 0.96,
                "page_number": 1,
                "source_snippet": "HS Code: 8471500000",
            },
        )
    return json.dumps(body)


class _FakeCompletions:
    def __init__(self, outcome):
        self.outcome = outcome
        self.calls: list[dict] = []

    def create(self, **kwargs):
        self.calls.append(kwargs)
        if isinstance(self.outcome, BaseException):
            raise self.outcome
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content=self.outcome))]
        )


def _fake_client(outcome) -> tuple[SimpleNamespace, _FakeCompletions]:
    completions = _FakeCompletions(outcome)
    client = SimpleNamespace(chat=SimpleNamespace(completions=completions))
    return client, completions


def _patch_client(monkeypatch, outcome):
    client, completions = _fake_client(outcome)
    monkeypatch.setattr(
        "apps.documents.extractors.llm_extractor.build_ai_client",
        lambda **_kwargs: client,
    )
    return completions


def test_cloudflare_returns_parsed_fields_with_citations(monkeypatch):
    completions = _patch_client(monkeypatch, _completion_payload())

    extractor = LlmExtractor(provider="cloudflare", fallback=RegexExtractor())
    result = extractor.extract("commercial_invoice", INVOICE_PAGES, "doc-cf-1")

    assert result.errors == []
    assert result.fields["hs_code"].value == "8471500000"
    assert result.fields["hs_code"].source_snippet == "HS Code: 8471500000"
    assert result.fields["hs_code"].confidence == Decimal("0.96")
    assert result.fields["hs_code"].page_number == 1

    call = completions.calls[0]
    assert call["model"] == "@cf/openai/gpt-oss-120b"
    content = call["messages"][0]["content"]
    # The extraction contract travels intact: schema fields, page markers, and
    # none of the comparison vocabulary the rule engine owns.
    assert "structured fields from a commercial_invoice" in content
    assert "--- page 1 ---" in content
    assert "--- page 2 ---" in content
    lowered = content.lower()
    for term in FORBIDDEN_PROMPT_TERMS:
        assert term not in lowered
    assert build_prompt("commercial_invoice") in content


@override_settings(CLOUDFLARE_AI_MODEL="@cf/meta/llama-3.1-8b-instruct")
def test_configured_model_overrides_the_default(monkeypatch):
    completions = _patch_client(monkeypatch, _completion_payload())

    LlmExtractor(provider="cloudflare").extract(
        "commercial_invoice", INVOICE_PAGES, "doc-cf-2"
    )

    assert completions.calls[0]["model"] == "@cf/meta/llama-3.1-8b-instruct"


def test_explicit_model_argument_wins_over_settings(monkeypatch):
    completions = _patch_client(monkeypatch, _completion_payload())

    LlmExtractor(provider="cloudflare", model="custom-model").extract(
        "commercial_invoice", INVOICE_PAGES, "doc-cf-3"
    )

    assert completions.calls[0]["model"] == "custom-model"


def test_429_quota_exhaustion_degrades_to_the_deterministic_fallback(monkeypatch, caplog):
    _patch_client(
        monkeypatch,
        _StatusError(
            "Neuron quota exceeded",
            status=429,
            headers={"cf-ray": "8c1f2e3d4e5f-NBO"},
        ),
    )

    extractor = LlmExtractor(provider="cloudflare", fallback=RegexExtractor())
    with caplog.at_level("WARNING"):
        result = extractor.extract("commercial_invoice", INVOICE_PAGES, "doc-cf-4")

    # The packet keeps moving: the fallback extracted the HS code itself.
    assert result.fields["hs_code"].value == "8471500000"
    assert any("quota exhausted" in error for error in result.errors)
    assert any("429" in error for error in result.errors)

    record = next(r for r in caplog.records if "Cloudflare Workers AI failure" in r.getMessage())
    message = record.getMessage()
    assert "document_type=commercial_invoice" in message
    assert "status=429" in message
    assert "cf-ray=8c1f2e3d4e5f-NBO" in message


def test_5xx_upstream_failure_degrades_to_the_deterministic_fallback(monkeypatch, caplog):
    _patch_client(
        monkeypatch,
        _StatusError("model cluster unavailable", status=503, headers={"cf-ray": "9d2a-NBO"}),
    )

    extractor = LlmExtractor(provider="cloudflare", fallback=RegexExtractor())
    with caplog.at_level("WARNING"):
        result = extractor.extract("commercial_invoice", INVOICE_PAGES, "doc-cf-5")

    assert result.fields["hs_code"].value == "8471500000"
    assert any("upstream error" in error and "503" in error for error in result.errors)
    message = next(
        r.getMessage() for r in caplog.records if "Cloudflare Workers AI failure" in r.getMessage()
    )
    assert "status=503" in message
    assert "cf-ray=9d2a-NBO" in message


def test_malformed_json_uses_the_named_fallback_error(monkeypatch):
    _patch_client(monkeypatch, "Sure! Here are the fields you asked for:")

    extractor = LlmExtractor(provider="cloudflare", fallback=RegexExtractor())
    result = extractor.extract("commercial_invoice", INVOICE_PAGES, "doc-cf-6")

    assert MALFORMED_JSON_FALLBACK_ERROR in result.errors
    assert result.fields["hs_code"].value == "8471500000"


@override_settings(CLOUDFLARE_ACCOUNT_ID="", CLOUDFLARE_API_TOKEN="")
def test_missing_credentials_name_the_variable_and_fall_back():
    extractor = LlmExtractor(provider="cloudflare", fallback=RegexExtractor())
    result = extractor.extract("commercial_invoice", INVOICE_PAGES, "doc-cf-7")

    assert result.fields["hs_code"].value == "8471500000"
    assert any("CLOUDFLARE_ACCOUNT_ID" in error for error in result.errors)


@override_settings(CLOUDFLARE_ACCOUNT_ID="acct-123", CLOUDFLARE_API_TOKEN="")
def test_missing_token_alone_is_reported_precisely():
    extractor = LlmExtractor(provider="cloudflare", fallback=RegexExtractor())
    result = extractor.extract("commercial_invoice", INVOICE_PAGES, "doc-cf-8")

    joined = " ".join(result.errors)
    assert "CLOUDFLARE_API_TOKEN is not set" in joined
    assert "CLOUDFLARE_ACCOUNT_ID" not in joined


def test_transport_seam_still_wins_over_the_provider(monkeypatch):
    """The injectable transport used by the rest of the suite stays first."""

    def _forbidden(**_kwargs):
        raise AssertionError("build_ai_client must not be called when a transport is set")

    monkeypatch.setattr(
        "apps.documents.extractors.llm_extractor.build_ai_client", _forbidden
    )

    extractor = LlmExtractor(provider="cloudflare", transport=lambda _text: _completion_payload())
    result = extractor.extract("commercial_invoice", INVOICE_PAGES, "doc-cf-9")

    assert result.fields["hs_code"].value == "8471500000"


def test_payload_keys_outside_the_acd_field_map_are_ignored(monkeypatch):
    payload = json.loads(_completion_payload())
    payload["verdict"] = {"value": "pass", "confidence": 1, "page_number": 1, "source_snippet": "x"}
    _patch_client(monkeypatch, json.dumps(payload))

    result = LlmExtractor(provider="cloudflare").extract(
        "commercial_invoice", INVOICE_PAGES, "doc-cf-10"
    )

    assert "verdict" not in result.fields
    assert set(result.fields).issubset(set(EXPECTED_EXTRACTION_FIELDS))


@pytest.mark.parametrize("status", [400, 401, 404])
def test_other_client_errors_are_reported_and_fall_back(monkeypatch, status):
    _patch_client(monkeypatch, _StatusError("bad request", status=status))

    result = LlmExtractor(provider="cloudflare", fallback=RegexExtractor()).extract(
        "commercial_invoice", INVOICE_PAGES, f"doc-cf-{status}"
    )

    assert any("request failed" in error for error in result.errors)
