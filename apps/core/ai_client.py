"""The one place that knows how to reach the configured AI provider.

Everything provider-specific lives here — URL shape, credential lookup, request
timeout, error classification — so the extractors and management commands never
construct an SDK client themselves.

Nothing in this module touches Django settings or imports an SDK at module
import time. That matters for two reasons: importing an extractor must not
require configured settings, and a missing credential must surface at the call
that needs it rather than at startup (the deterministic fallback is a supported
production mode, not an error state).
"""

from __future__ import annotations

import os
from typing import Any

# Cloudflare Workers AI exposes an OpenAI-compatible surface under the
# account-scoped path. The account id is interpolated, never defaulted.
CLOUDFLARE_BASE_URL_TEMPLATE = (
    "https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1"
)

# Structured extraction needs a model that can hold a strict JSON contract with
# a citation per field. The 120B reasoner is the default; the 8B instruct model
# is the cheaper, lighter option when quota is the binding constraint.
DEFAULT_CLOUDFLARE_MODEL = "@cf/openai/gpt-oss-120b"
LIGHTER_CLOUDFLARE_MODEL = "@cf/meta/llama-3.1-8b-instruct"

DEFAULT_TIMEOUT_SECONDS = 30.0


class AiConfigurationError(RuntimeError):
    """The selected provider cannot be built from the current configuration."""


def _setting(name: str, default: str = "") -> str:
    """Read a Django setting, falling back to the environment outside Django.

    The management command and tests both run with settings configured; the
    environment fallback keeps one-off scripts working without bootstrapping
    Django just to read a credential.
    """
    from django.conf import settings

    if settings.configured:
        return getattr(settings, name, default) or default
    return os.environ.get(name, default)


def cloudflare_base_url(account_id: str) -> str:
    """The OpenAI-compatible base URL for one Cloudflare account."""
    return CLOUDFLARE_BASE_URL_TEMPLATE.format(account_id=account_id.strip())


def cloudflare_model() -> str:
    """The configured Workers AI model, never an empty string."""
    return _setting("CLOUDFLARE_AI_MODEL", DEFAULT_CLOUDFLARE_MODEL).strip() or (
        DEFAULT_CLOUDFLARE_MODEL
    )


def build_ai_client(
    *,
    account_id: str | None = None,
    api_token: str | None = None,
    timeout: float | None = None,
) -> Any:
    """Return an OpenAI SDK client pointed at Cloudflare Workers AI.

    Raises :class:`AiConfigurationError` naming the exact variable that is
    missing, so a misconfigured deploy says which value to set instead of
    failing later with an opaque 401.
    """
    resolved_account = (
        account_id if account_id is not None else _setting("CLOUDFLARE_ACCOUNT_ID")
    ).strip()
    resolved_token = (
        api_token if api_token is not None else _setting("CLOUDFLARE_API_TOKEN")
    ).strip()

    missing = [
        name
        for name, value in (
            ("CLOUDFLARE_ACCOUNT_ID", resolved_account),
            ("CLOUDFLARE_API_TOKEN", resolved_token),
        )
        if not value
    ]
    if missing:
        raise AiConfigurationError(
            f"{' and '.join(missing)} {'is' if len(missing) == 1 else 'are'} not set; "
            "cannot build the Cloudflare Workers AI client. Set "
            f"{'it' if len(missing) == 1 else 'them'} in the environment, or leave "
            "AI_PROVIDER unset to stay on deterministic extraction."
        )

    try:
        from openai import OpenAI
    except ImportError as exc:  # pragma: no cover - import guard
        raise AiConfigurationError(
            "the openai SDK is not installed; add openai==2.3.0 to requirements/base.txt"
        ) from exc

    return OpenAI(
        base_url=cloudflare_base_url(resolved_account),
        api_key=resolved_token,
        timeout=DEFAULT_TIMEOUT_SECONDS if timeout is None else timeout,
        max_retries=0,  # retries are the caller's decision; quarantine is not free
    )


def describe_provider_error(exc: BaseException) -> tuple[int | None, str | None]:
    """Extract the HTTP status and Cloudflare ``cf-ray`` from any SDK error.

    Duck-typed on purpose: the OpenAI SDK raises ``APIStatusError`` with
    ``status_code``/``response.headers``, but tests and future SDK versions
    surface the same facts differently, and an error path must never raise a
    new error while trying to describe the first one.
    """
    status = getattr(exc, "status_code", None)
    response = getattr(exc, "response", None)
    if status is None and response is not None:
        status = getattr(response, "status_code", None)

    headers = getattr(response, "headers", None)
    cf_ray = None
    if headers is not None:
        try:
            cf_ray = headers.get("cf-ray") or headers.get("CF-RAY")
        except (AttributeError, TypeError):
            cf_ray = None

    return (
        status if isinstance(status, int) else None,
        str(cf_ray) if cf_ray else None,
    )


def is_quota_exhausted(status: int | None) -> bool:
    """Cloudflare signals Neuron/rate exhaustion with 429."""
    return status == 429


def is_upstream_failure(status: int | None) -> bool:
    """5xx means Cloudflare or the model behind it failed, not the payload."""
    return status is not None and 500 <= status <= 599
