"""`manage.py check_ai_provider` — the live round-trip probe, driven with fakes."""

from io import StringIO
from types import SimpleNamespace

import pytest
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import override_settings

from apps.core.management.commands import check_ai_provider


class _StatusError(Exception):
    def __init__(self, message: str, status: int, headers=None) -> None:
        super().__init__(message)
        self.status_code = status
        self.response = SimpleNamespace(status_code=status, headers=headers or {})


def _client(outcome):
    calls: list[dict] = []

    def create(**kwargs):
        calls.append(kwargs)
        if isinstance(outcome, BaseException):
            raise outcome
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content=outcome))]
        )

    client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
    return client, calls


def _run(monkeypatch, client, **options):
    monkeypatch.setattr(check_ai_provider, "build_ai_client", lambda **_kwargs: client)
    out = StringIO()
    call_command("check_ai_provider", stdout=out, stderr=StringIO(), **options)
    return out.getvalue()


@override_settings(AI_PROVIDER="cloudflare")
def test_reports_the_completion_and_the_model(monkeypatch):
    client, calls = _client("ready")

    output = _run(monkeypatch, client)

    assert "provider reachable" in output
    assert "cloudflare" in output
    assert "@cf/openai/gpt-oss-120b" in output
    assert "ready" in output
    assert calls[0]["model"] == "@cf/openai/gpt-oss-120b"
    assert calls[0]["messages"][0]["role"] == "user"


@override_settings(AI_PROVIDER="cloudflare", CLOUDFLARE_AI_MODEL="@cf/meta/llama-3.1-8b-instruct")
def test_uses_the_configured_model(monkeypatch):
    client, calls = _client("ready")

    _run(monkeypatch, client)

    assert calls[0]["model"] == "@cf/meta/llama-3.1-8b-instruct"


@override_settings(AI_PROVIDER="cloudflare")
def test_model_flag_overrides_the_setting(monkeypatch):
    client, calls = _client("ready")

    _run(monkeypatch, client, model="@cf/meta/llama-3.1-8b-instruct")

    assert calls[0]["model"] == "@cf/meta/llama-3.1-8b-instruct"


@override_settings(AI_PROVIDER="cloudflare")
def test_quota_exhaustion_exits_with_a_clear_message(monkeypatch):
    client, _ = _client(_StatusError("quota", status=429, headers={"cf-ray": "8c1f-NBO"}))

    with pytest.raises(CommandError) as excinfo:
        _run(monkeypatch, client)

    message = str(excinfo.value)
    assert "quota exhausted" in message
    assert "429" in message
    assert "8c1f-NBO" in message


@override_settings(AI_PROVIDER="cloudflare")
def test_upstream_failure_exits_with_a_clear_message(monkeypatch):
    client, _ = _client(_StatusError("bad gateway", status=502))

    with pytest.raises(CommandError, match="upstream error"):
        _run(monkeypatch, client)


@override_settings(AI_PROVIDER="cloudflare", CLOUDFLARE_ACCOUNT_ID="", CLOUDFLARE_API_TOKEN="")
def test_missing_credentials_name_the_variable(monkeypatch):
    out = StringIO()
    with pytest.raises(CommandError, match="CLOUDFLARE_ACCOUNT_ID"):
        call_command("check_ai_provider", stdout=out, stderr=StringIO())


@override_settings(AI_PROVIDER="")
def test_no_provider_selected_is_an_error_not_a_crash():
    with pytest.raises(CommandError, match="No provider selected"):
        call_command("check_ai_provider", stdout=StringIO(), stderr=StringIO())


@override_settings(AI_PROVIDER="cloudflare")
def test_unsupported_provider_names_the_options():
    with pytest.raises(CommandError, match="Unsupported provider"):
        call_command(
            "check_ai_provider",
            provider="mystery",
            stdout=StringIO(),
            stderr=StringIO(),
        )
