"""The pipeline chooses the provider from settings, and degrades cleanly."""

from pathlib import Path

from django.test import override_settings

from apps.documents.extractors.fallback_extractor import RegexExtractor
from apps.documents.services import pipeline

FIXTURE = Path(__file__).parent / "fixtures" / "commercial_invoice_good.pdf"


class _RecordingExtractor:
    """Stands in for LlmExtractor so the test observes how it was built."""

    captured: dict = {}

    def __init__(self, **kwargs):
        _RecordingExtractor.captured = kwargs
        self.name = "llm"

    def extract(self, document_type, pages, document_id):
        result = RegexExtractor().extract(document_type, pages, document_id)
        result.errors = []
        return result


@override_settings(
    AI_PROVIDER="cloudflare", CLOUDFLARE_ACCOUNT_ID="acct", CLOUDFLARE_API_TOKEN="tok"
)
def test_cloudflare_provider_is_built_from_its_own_settings(monkeypatch):
    monkeypatch.setattr(pipeline, "LlmExtractor", _RecordingExtractor)
    with override_settings(CLOUDFLARE_AI_MODEL="@cf/meta/llama-3.1-8b-instruct"):
        result = pipeline.extract_document(
            pdf_path=FIXTURE, document_type="commercial_invoice"
        )

    assert _RecordingExtractor.captured["provider"] == "cloudflare"
    assert _RecordingExtractor.captured["model"] == "@cf/meta/llama-3.1-8b-instruct"
    assert "api_key" not in _RecordingExtractor.captured
    assert result.extractor_used == "llm"


@override_settings(
    AI_PROVIDER="cloudflare", CLOUDFLARE_ACCOUNT_ID="acct", CLOUDFLARE_API_TOKEN="tok"
)
def test_cloudflare_model_falls_back_to_the_client_default(monkeypatch):
    monkeypatch.setattr(pipeline, "LlmExtractor", _RecordingExtractor)
    with override_settings(CLOUDFLARE_AI_MODEL=""):
        pipeline.extract_document(pdf_path=FIXTURE, document_type="commercial_invoice")

    assert _RecordingExtractor.captured["provider"] == "cloudflare"
    assert _RecordingExtractor.captured["model"] is None


@override_settings(
    AI_PROVIDER="cloudflare", CLOUDFLARE_ACCOUNT_ID="acct", CLOUDFLARE_API_TOKEN=""
)
def test_half_configured_cloudflare_stays_deterministic(monkeypatch):
    def _must_not_build(**kwargs):
        raise AssertionError("LlmExtractor must not be built without a token")

    monkeypatch.setattr(pipeline, "LlmExtractor", _must_not_build)
    result = pipeline.extract_document(pdf_path=FIXTURE, document_type="commercial_invoice")

    assert result.extractor_used == "fallback"
    assert result.fields["hs_code"].value == "8471500000"


@override_settings(AI_PROVIDER="", AI_API_KEY="")
def test_no_provider_keeps_the_regex_path(monkeypatch):
    monkeypatch.setattr(
        pipeline,
        "LlmExtractor",
        lambda **_kwargs: (_ for _ in ()).throw(AssertionError("no provider configured")),
    )
    result = pipeline.extract_document(pdf_path=FIXTURE, document_type="commercial_invoice")

    assert result.extractor_used == "fallback"


@override_settings(
    AI_PROVIDER="anthropic", AI_API_KEY="sk-ant-test", AI_MODEL="claude-sonnet-4-5"
)
def test_anthropic_path_is_unchanged(monkeypatch):
    monkeypatch.setattr(pipeline, "LlmExtractor", _RecordingExtractor)
    pipeline.extract_document(pdf_path=FIXTURE, document_type="commercial_invoice")

    # Anthropic stays the implicit default so injected factories keep working.
    assert "provider" not in _RecordingExtractor.captured
    assert _RecordingExtractor.captured["api_key"] == "sk-ant-test"
    assert _RecordingExtractor.captured["model"] == "claude-sonnet-4-5"


@override_settings(AI_PROVIDER="openai", AI_API_KEY="sk-openai-test")
def test_openai_provider_still_selectable(monkeypatch):
    monkeypatch.setattr(pipeline, "LlmExtractor", _RecordingExtractor)
    pipeline.extract_document(pdf_path=FIXTURE, document_type="commercial_invoice")

    assert _RecordingExtractor.captured["provider"] == "openai"
