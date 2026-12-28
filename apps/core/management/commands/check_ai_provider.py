"""Live provider probe: `manage.py check_ai_provider`.

Sends one minimal prompt through the same client the extraction pipeline uses
and prints the completion, so an operator can prove the credentials and model
work before trusting a packet to them. This is deliberately not part of the test
suite: the tests stub the transport, this command is the only thing that spends
a real Neuron.
"""

from __future__ import annotations

import time

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError

from apps.core.ai_client import (
    DEFAULT_CLOUDFLARE_MODEL,
    DEFAULT_TIMEOUT_SECONDS,
    AiConfigurationError,
    build_ai_client,
    cloudflare_model,
    describe_provider_error,
    is_quota_exhausted,
    is_upstream_failure,
)

DEFAULT_PROMPT = "Reply with exactly the word: ready"


class Command(BaseCommand):
    help = (
        "Send one minimal prompt to the configured AI provider "
        "(cloudflare or anthropic) and print the completion."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--provider",
            default="",
            help='Override AI_PROVIDER, e.g. "cloudflare" or "anthropic".',
        )
        parser.add_argument(
            "--model",
            default="",
            help=(
                "Override the model id. Cloudflare defaults to "
                f"{DEFAULT_CLOUDFLARE_MODEL}."
            ),
        )
        parser.add_argument("--prompt", default=DEFAULT_PROMPT, help="Prompt to send.")
        parser.add_argument(
            "--timeout",
            type=float,
            default=DEFAULT_TIMEOUT_SECONDS,
            help="Request timeout in seconds.",
        )

    def handle(self, *args, **options):
        provider = (
            options["provider"] or getattr(settings, "AI_PROVIDER", "") or ""
        ).strip().lower()
        if not provider:
            raise CommandError(
                "No provider selected: set AI_PROVIDER=cloudflare (or pass --provider), "
                "or leave the app on deterministic extraction."
            )

        prompt = options["prompt"]
        timeout = options["timeout"]

        if provider == "cloudflare":
            model = (options["model"] or cloudflare_model()).strip()
            text = self._probe_cloudflare(model, prompt, timeout)
        elif provider == "anthropic":
            model = (
                options["model"] or getattr(settings, "AI_MODEL", "") or "claude-sonnet-4-5"
            ).strip()
            text = self._probe_anthropic(model, prompt, timeout)
        else:
            raise CommandError(
                f'Unsupported provider {provider!r}; expected "cloudflare" or "anthropic".'
            )

        self.stdout.write(self.style.SUCCESS("provider reachable"))
        self.stdout.write(f"  provider: {provider}")
        self.stdout.write(f"  model:    {model}")
        self.stdout.write(f"  reply:    {text.strip() or '(empty completion)'}")

    # -- providers ---------------------------------------------------------

    def _probe_cloudflare(self, model: str, prompt: str, timeout: float) -> str:
        try:
            client = build_ai_client(timeout=timeout)
        except AiConfigurationError as exc:
            raise CommandError(str(exc)) from exc

        started = time.perf_counter()
        try:
            response = client.chat.completions.create(
                model=model,
                messages=[{"role": "user", "content": prompt}],
                max_tokens=64,
            )
        except Exception as exc:
            raise CommandError(self._failure_message(exc, model)) from exc
        elapsed_ms = (time.perf_counter() - started) * 1000
        self.stdout.write(f"  latency:  {elapsed_ms:.0f} ms")
        return response.choices[0].message.content or ""

    def _probe_anthropic(self, model: str, prompt: str, timeout: float) -> str:
        api_key = getattr(settings, "AI_API_KEY", "") or ""
        if not api_key:
            raise CommandError(
                "AI_API_KEY is not set; cannot call Anthropic. Set it, or use "
                "--provider cloudflare."
            )
        try:
            from anthropic import Anthropic
        except ImportError as exc:  # pragma: no cover - dependency guard
            raise CommandError(
                "the anthropic SDK is not installed; "
                "add anthropic==0.60.0 to requirements/base.txt"
            ) from exc

        client = Anthropic(api_key=api_key, timeout=timeout, max_retries=0)
        started = time.perf_counter()
        try:
            response = client.messages.create(
                model=model,
                max_tokens=64,
                messages=[{"role": "user", "content": prompt}],
            )
        except Exception as exc:
            raise CommandError(self._failure_message(exc, model)) from exc
        elapsed_ms = (time.perf_counter() - started) * 1000
        self.stdout.write(f"  latency:  {elapsed_ms:.0f} ms")
        return "".join(block.text for block in response.content)

    @staticmethod
    def _failure_message(exc: BaseException, model: str) -> str:
        status, cf_ray = describe_provider_error(exc)
        ray = f", cf-ray {cf_ray}" if cf_ray else ""
        if is_quota_exhausted(status):
            return (
                f"quota exhausted (status 429{ray}) for {model}: the app will keep "
                "using deterministic extraction until the limit resets."
            )
        if is_upstream_failure(status):
            return f"provider upstream error (status {status}{ray}) for {model}: retry later."
        return (
            f"provider call failed for {model} "
            f"(status {status if status is not None else 'none'}{ray}): {exc}"
        )
