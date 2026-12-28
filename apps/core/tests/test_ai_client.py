"""Tests for the centralized provider client (no network, no Django DB)."""

import pytest
from django.test import override_settings

from apps.core import ai_client
from apps.core.ai_client import (
    CLOUDFLARE_BASE_URL_TEMPLATE,
    DEFAULT_CLOUDFLARE_MODEL,
    AiConfigurationError,
    build_ai_client,
    cloudflare_base_url,
    cloudflare_model,
    describe_provider_error,
    is_quota_exhausted,
    is_upstream_failure,
)


class _Response:
    def __init__(self, status: int, headers: dict[str, str] | None = None) -> None:
        self.status_code = status
        self.headers = headers or {}


class _ProviderError(Exception):
    """Stand-in for openai.APIStatusError, which carries status + headers."""

    def __init__(self, message: str, status: int | None = None, headers=None) -> None:
        super().__init__(message)
        if status is not None:
            self.status_code = status
            self.response = _Response(status, headers)


def test_base_url_is_account_scoped_and_openai_compatible():
    assert CLOUDFLARE_BASE_URL_TEMPLATE.endswith("/accounts/{account_id}/ai/v1")
    assert (
        cloudflare_base_url("abc123def")
        == "https://api.cloudflare.com/client/v4/accounts/abc123def/ai/v1"
    )


@override_settings(CLOUDFLARE_ACCOUNT_ID="", CLOUDFLARE_API_TOKEN="")
def test_missing_account_id_names_the_variable():
    with pytest.raises(AiConfigurationError, match="CLOUDFLARE_ACCOUNT_ID"):
        build_ai_client()


@override_settings(CLOUDFLARE_ACCOUNT_ID="acct-123", CLOUDFLARE_API_TOKEN="")
def test_missing_token_names_only_the_token():
    with pytest.raises(AiConfigurationError) as excinfo:
        build_ai_client()

    message = str(excinfo.value)
    assert "CLOUDFLARE_API_TOKEN is not set" in message
    assert "CLOUDFLARE_ACCOUNT_ID" not in message


@override_settings(CLOUDFLARE_ACCOUNT_ID="acct-123", CLOUDFLARE_API_TOKEN="tok-abc")
def test_builds_client_with_timeout_and_no_silent_retries(monkeypatch):
    captured: dict[str, object] = {}

    class Recorder:
        def __init__(self, **kwargs):
            captured.update(kwargs)

    import openai

    monkeypatch.setattr(openai, "OpenAI", Recorder)
    build_ai_client(timeout=7.5)

    assert captured["base_url"] == (
        "https://api.cloudflare.com/client/v4/accounts/acct-123/ai/v1"
    )
    assert captured["api_key"] == "tok-abc"
    assert captured["timeout"] == 7.5
    # Retries are a caller decision: a quota error must surface, not be re-spent.
    assert captured["max_retries"] == 0


@override_settings(CLOUDFLARE_ACCOUNT_ID="acct-123", CLOUDFLARE_API_TOKEN="tok-abc")
def test_real_sdk_accepts_the_configuration():
    client = build_ai_client()
    assert str(client.base_url).rstrip("/").endswith("/accounts/acct-123/ai/v1")
    assert client.max_retries == 0


def test_explicit_arguments_win_over_settings():
    captured: dict[str, object] = {}

    import openai

    class Recorder:
        def __init__(self, **kwargs):
            captured.update(kwargs)

    original = openai.OpenAI
    openai.OpenAI = Recorder
    try:
        with override_settings(CLOUDFLARE_ACCOUNT_ID="", CLOUDFLARE_API_TOKEN=""):
            build_ai_client(account_id="explicit", api_token="explicit-token")
    finally:
        openai.OpenAI = original

    assert captured["base_url"].endswith("/accounts/explicit/ai/v1")
    assert captured["api_key"] == "explicit-token"


def test_model_setting_defaults_to_the_reasoner():
    with override_settings(CLOUDFLARE_AI_MODEL=""):
        assert cloudflare_model() == DEFAULT_CLOUDFLARE_MODEL
    with override_settings(CLOUDFLARE_AI_MODEL="  @cf/meta/llama-3.1-8b-instruct "):
        assert cloudflare_model() == "@cf/meta/llama-3.1-8b-instruct"


def test_describe_provider_error_reads_status_and_cf_ray():
    exc = _ProviderError("rate limited", status=429, headers={"cf-ray": "8c1f-NBO"})
    assert describe_provider_error(exc) == (429, "8c1f-NBO")


def test_describe_provider_error_survives_a_plain_exception():
    assert describe_provider_error(RuntimeError("socket closed")) == (None, None)


def test_describe_provider_error_falls_back_to_response_status():
    exc = RuntimeError("bad gateway")
    exc.response = _Response(502, {"CF-RAY": "9a2b-NBO"})
    assert describe_provider_error(exc) == (502, "9a2b-NBO")


def test_status_classification_boundaries():
    assert is_quota_exhausted(429) is True
    assert is_quota_exhausted(500) is False
    assert is_quota_exhausted(None) is False

    assert is_upstream_failure(500) is True
    assert is_upstream_failure(599) is True
    assert is_upstream_failure(499) is False
    assert is_upstream_failure(600) is False
    assert is_upstream_failure(None) is False


def test_module_never_imports_an_sdk_eagerly():
    """A missing SDK must not break importing the extractor or the app."""
    source = (ai_client.__file__ and open(ai_client.__file__).read()) or ""
    assert "from openai import OpenAI\n" not in source.split("def build_ai_client")[0]
