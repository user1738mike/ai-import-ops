"""LLM extractor: one provider call returning parsed fields, with fallback.

The provider is chosen by the caller (Anthropic Claude, OpenAI, or Cloudflare
Workers AI through its OpenAI-compatible endpoint). Cloudflare credentials and
URL shaping live in apps.core.ai_client.

The prompt asks for extraction only. It never states rules, tolerances, or
comparisons: those live in the deterministic rule engine, and a unit test
asserts the prompt stays free of comparison vocabulary.
"""

from __future__ import annotations

import json
import logging
from collections.abc import Callable
from decimal import Decimal

from pydantic import ValidationError as PydanticValidationError

from apps.core.ai_client import (
    build_ai_client,
    cloudflare_model,
    describe_provider_error,
    is_quota_exhausted,
    is_upstream_failure,
)
from apps.documents.extractors.base import (
    EXPECTED_EXTRACTION_FIELDS,
    ExtractionResult,
    Extractor,
    ExtractorError,
    FieldExtraction,
)
from apps.documents.extractors.schema import schema_for
from apps.documents.schemas import BoundingBox

logger = logging.getLogger(__name__)

MALFORMED_JSON_FALLBACK_ERROR = "LLM returned malformed JSON; fallback used."
_FIELD_ALIASES = {
    "incoterm": "incoterms",
    "prepaid_collect": "prepaid_or_collect",
}

DEFAULT_PROMPT = (
    "You are extracting structured fields from a {document_type} for Kenyan "
    "customs compliance. Return ONLY a JSON object with these fields:\n"
    "{schema_fields}\n\n"
    "Rules:\n"
    "- If a field is not present in the document, return null for that field.\n"
    "- Do not guess or infer values that are not explicitly written.\n"
    "- For each field, include a confidence between 0 and 1.\n"
    "- For each field, include 'source_snippet' (the exact text from the document) "
    "and 'page_number' (the 1-based page number where the text appears). "
    "If you cannot find the exact text, return null for the field — do NOT return "
    "a value without its source snippet and page number.\n"
    "- Do not evaluate whether values are correct or whether documents agree.\n"
    "- Do not return any text outside the JSON object."
)

# Vocabulary that must never appear in an extraction prompt: comparison
# semantics and pass/fail decisions belong to the deterministic rule engine.
FORBIDDEN_PROMPT_TERMS = (
    "compare",
    "comparison",
    "match",
    "mismatch",
    "tolerance",
    "consistent",
    "consistency",
    "acceptable",
    "pass",
    "fail",
    "verdict",
    "decide",
)


def build_prompt(document_type: str) -> str:
    """Build a document-specific extraction-only prompt."""
    schema = schema_for(document_type)
    schema_fields = ", ".join(f"{field.name} ({field.field_type})" for field in schema.fields)
    return DEFAULT_PROMPT.format(
        document_type=document_type,
        schema_fields=schema_fields,
    )


def build_layout_prompt(document_type: str, layout_hints: dict) -> str:
    """Build the prompt for a supplier whose layout has been learned.

    The generic prompt already lists every field; what a learned layout
    adds is *where* this supplier prints them — the heading labels from its
    stored fingerprint — so the model reads each field under its own
    heading instead of hunting the page. The appended text is extraction
    guidance only and carries none of the forbidden comparison vocabulary
    (a test asserts that over the generated prompt).
    """
    anchors = [a for a in layout_hints.get("anchors") or [] if not a.startswith("header:")]
    supplier = layout_hints.get("supplier_name") or "this supplier"
    guidance = (
        f"\n\nKnown layout: documents issued by {supplier} use the same "
        f"headings on every {document_type}. Headings in this layout: "
        f"{', '.join(anchors)}. Read each field from the text printed "
        "under its heading, after the heading label."
    )
    return build_prompt(document_type) + guidance


class LlmExtractor(Extractor):
    """Calls a provider API, or falls back to a deterministic extractor."""

    name = "llm"

    def __init__(
        self,
        api_key: str | None = None,
        model: str | None = None,
        provider: str = "anthropic",
        transport: Callable[[str], str] | None = None,
        fallback: Extractor | None = None,
        prompt: str = DEFAULT_PROMPT,
        layout_hints: dict | None = None,
    ) -> None:
        if fallback is None:
            from apps.documents.extractors.fallback_extractor import RegexExtractor

            fallback = RegexExtractor()
        self.api_key = api_key
        self.model = model
        self.provider = provider
        self.transport = transport
        self.fallback: Extractor = fallback
        self.prompt = prompt
        # A learned supplier layout (see services/layouts.py). When set, the
        # generic prompt gains the supplier's own headings; see
        # build_layout_prompt. Plain dict so the extractor stays DB-free.
        self.layout_hints = layout_hints
        lowered = self.prompt.lower()
        for term in FORBIDDEN_PROMPT_TERMS:
            if term in lowered:
                raise ValueError(
                    f"extraction prompt must not contain comparison vocabulary: {term!r}"
                )

    def extract(self, document_key: str, pages: list[str], document_id: str) -> ExtractionResult:
        if self.prompt == DEFAULT_PROMPT and self.layout_hints:
            prompt = build_layout_prompt(document_key, self.layout_hints)
        elif self.prompt == DEFAULT_PROMPT:
            prompt = build_prompt(document_key)
        else:
            prompt = self.prompt
        try:
            raw = self._call(self._marked_pages(pages), prompt, document_key)
            payload = json.loads(raw)
            if not isinstance(payload, dict):
                raise ValueError("LLM payload is not a JSON object")
            fields, field_errors, invalid_metadata_fields = self._parse_payload(
                payload,
                document_id,
            )
        except json.JSONDecodeError as exc:
            logger.warning(
                "LLM returned malformed JSON for %s: %s",
                document_key,
                exc,
            )
            fallback_result = self.fallback.extract(document_key, pages, document_id)
            fallback_result.errors = [
                MALFORMED_JSON_FALLBACK_ERROR,
                *fallback_result.errors,
            ]
            return fallback_result
        except Exception as exc:
            logger.warning("LLM extraction failed for %s: %s", document_key, exc)
            fallback_result = self.fallback.extract(document_key, pages, document_id)
            fallback_result.errors = [
                f"LLM extraction failed; fallback used: {exc}",
                *fallback_result.errors,
            ]
            return fallback_result
        result = ExtractionResult(
            document_key=document_key,
            document_id=document_id,
            fields=fields,
            errors=field_errors,
        )
        # Well-formed JSON with missing expected fields is also an
        # extraction failure: run the deterministic fallback when one is
        # wired; otherwise keep the partial result so the UI marks the
        # document incomplete for manual review.
        if result.missing_fields():
            logger.warning(
                "LLM extraction for %s omitted expected fields: %s",
                document_key,
                ", ".join(result.missing_fields()),
            )
            fallback_result = self.fallback.extract(document_key, pages, document_id)
            for field_name, parsed_field in fields.items():
                if parsed_field is None and field_name not in invalid_metadata_fields:
                    fallback_result.fields.setdefault(field_name, None)
            for field_name in invalid_metadata_fields:
                fallback_result.fields[field_name] = None
            fallback_result.errors = [
                "LLM extraction incomplete; fallback used.",
                *field_errors,
                *fallback_result.errors,
            ]
            return fallback_result
        return result

    def mark_pages(self, pages: list[str]) -> str:
        """Public page marker: the inbox classifier sends pages the same way."""
        return self._marked_pages(pages)

    def complete(self, marked_text: str, prompt: str) -> str:
        """One provider call, raw text back.

        Extraction parses the reply into fields; classification only needs the
        JSON object, so it asks for the completion directly instead of pretending
        a document type is an extraction schema.
        """
        return self._call(marked_text, prompt)

    def _marked_pages(self, pages: list[str]) -> str:
        return "\n\n".join(
            f"--- page {number} ---\n{text}" for number, text in enumerate(pages, start=1)
        )

    def _parse_payload(
        self,
        payload: dict,
        document_id: str,
    ) -> tuple[dict[str, FieldExtraction | None], list[str], set[str]]:
        fields: dict[str, FieldExtraction | None] = {}
        errors: list[str] = []
        invalid_metadata_fields: set[str] = set()
        for raw_name, entry in payload.items():
            name = _FIELD_ALIASES.get(str(raw_name), str(raw_name))
            if name not in EXPECTED_EXTRACTION_FIELDS:
                # Payload keys outside the ACD field map (for example a
                # stray "consistent" flag) are ignored, never stored and
                # never handed to the rule engine.
                continue
            if entry is None:
                fields[name] = None
                continue
            if not isinstance(entry, dict):
                fields[name] = None
                invalid_metadata_fields.add(name)
                errors.append(f"Field {name} discarded: missing source_snippet or page_number")
                continue

            raw_value = entry.get("value")
            if raw_value is None or str(raw_value).strip() == "":
                fields[name] = None
                continue

            source_snippet = entry.get("source_snippet")
            page_number = entry.get("page_number")
            if (
                not isinstance(source_snippet, str)
                or not source_snippet.strip()
                or not isinstance(page_number, int)
                or isinstance(page_number, bool)
                or page_number < 1
            ):
                fields[name] = None
                invalid_metadata_fields.add(name)
                errors.append(f"Field {name} discarded: missing source_snippet or page_number")
                continue

            value = str(raw_value).strip()
            confidence = Decimal(str(entry.get("confidence", 1)))
            if confidence < 0 or confidence > 1:
                raise ValueError(f"confidence for field {name!r} must be between 0 and 1")
            bounding_box = None
            if entry.get("bounding_box") is not None:
                try:
                    bounding_box = BoundingBox.model_validate(entry["bounding_box"])
                except PydanticValidationError as exc:
                    errors.append(f"Field {name} bounding box discarded: {exc}")
            fields[name] = FieldExtraction(
                value=value,
                confidence=confidence,
                page_number=page_number,
                document_id=document_id,
                source_snippet=source_snippet,
                bounding_box=bounding_box,
            )
        return fields, errors, invalid_metadata_fields

    def _call(self, marked_text: str, prompt: str, document_key: str = "") -> str:
        if self.transport is not None:
            return self.transport(f"{prompt}\n\n{marked_text}")
        # Cloudflare credentials come from settings, not the constructor, so
        # this branch is checked before the api_key guard below.
        if self.provider == "cloudflare":
            return self._call_cloudflare(marked_text, prompt, document_key)
        if not self.api_key:
            raise ExtractorError("no API key configured for LLM extraction")
        if self.provider == "anthropic":
            return self._call_anthropic(marked_text, prompt)
        if self.provider == "openai":
            return self._call_openai(marked_text, prompt)
        raise ExtractorError(f"unsupported provider: {self.provider!r}")

    def _call_anthropic(self, marked_text: str, prompt: str) -> str:
        try:
            from anthropic import Anthropic
        except ImportError as exc:
            raise ExtractorError("anthropic SDK not installed") from exc
        client = Anthropic(api_key=self.api_key)
        response = client.messages.create(
            model=self.model or "claude-sonnet-4-5",
            max_tokens=1024,
            messages=[{"role": "user", "content": f"{prompt}\n\n{marked_text}"}],
        )
        return "".join(block.text for block in response.content)

    def _call_openai(self, marked_text: str, prompt: str) -> str:
        try:
            from openai import OpenAI
        except ImportError as exc:
            raise ExtractorError("openai SDK not installed") from exc
        client = OpenAI(api_key=self.api_key)
        response = client.chat.completions.create(
            model=self.model or "gpt-4o-mini",
            messages=[{"role": "user", "content": f"{prompt}\n\n{marked_text}"}],
        )
        return response.choices[0].message.content or ""

    def _call_cloudflare(self, marked_text: str, prompt: str, document_key: str = "") -> str:
        """Call Workers AI and translate every failure into the fallback contract.

        A 429 means the Neuron quota or rate limit is exhausted and a 5xx means
        the upstream model failed. Neither is a reason for the packet to fail:
        both raise ExtractorError, which extract() converts into a deterministic
        fallback result carrying the reason, so the audit continues and the
        document is marked for review with an honest error string.
        """
        model = self.model or cloudflare_model()
        # An explicit token (tests, one-off scripts) wins over settings.
        client = build_ai_client(api_token=self.api_key or None)
        try:
            response = client.chat.completions.create(
                model=model,
                messages=[{"role": "user", "content": f"{prompt}\n\n{marked_text}"}],
            )
        except Exception as exc:
            status, cf_ray = describe_provider_error(exc)
            logger.warning(
                "Cloudflare Workers AI failure: document_type=%s model=%s status=%s "
                "cf-ray=%s error=%s",
                document_key or "unknown",
                model,
                status if status is not None else "none",
                cf_ray or "none",
                exc,
            )
            if is_quota_exhausted(status):
                raise ExtractorError(
                    "Cloudflare Workers AI rate or Neuron quota exhausted "
                    f"(status 429, cf-ray {cf_ray or 'none'}); deterministic fallback used."
                ) from exc
            if is_upstream_failure(status):
                raise ExtractorError(
                    f"Cloudflare Workers AI upstream error (status {status}, "
                    f"cf-ray {cf_ray or 'none'}); deterministic fallback used."
                ) from exc
            raise ExtractorError(f"Cloudflare Workers AI request failed: {exc}") from exc
        return response.choices[0].message.content or ""
